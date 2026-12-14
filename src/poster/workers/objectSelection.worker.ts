import * as ort from 'onnxruntime-web/wasm';
import wasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasmBinaryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { fetchWithTimeout } from '../../lib/api';
import type { ObjectSelectionAction, ObjectSelectionRequest, ObjectSelectionResponse, SelectionStroke } from '../services/objectSelection';
import { boxForSam, projectSamMask, SAM_INPUT_SIZE, samImageTensor, sizeForSam } from './objectSelectionMath';
import { traceSelectionOutline } from './objectSelectionOutline';
import { refineObjectMask } from './objectSelectionRefinement';
import { contentAwareFill } from './contentAwareFill';
import { inpaintBackground } from './localInpainting';
import { localModelInputSize, normalizeModelMask, rgbaToModelTensor } from './localBackgroundRemovalMath';

const scope = self as unknown as Worker;
const MAX_IMAGE_PIXELS = 30_000_000;
const MODEL_FOLDER = '/models/object-selection/';

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.initTimeout = 30_000;
ort.env.wasm.wasmPaths = {
  mjs: new URL(wasmModuleUrl, self.location.href).href,
  wasm: new URL(wasmBinaryUrl, self.location.href).href,
};

let encoder: ort.InferenceSession | undefined;
let decoder: ort.InferenceSession | undefined;
let saliencyModel: ort.InferenceSession | undefined;
let image: {
  source: string;
  bitmap: ImageBitmap;
  pixels?: ImageData;
  salient?: Uint8ClampedArray | null;
  embedding?: ort.InferenceSession.ReturnType;
} | undefined;
let selection: OffscreenCanvas | undefined;
let initialSelection: OffscreenCanvas | undefined;

function send(response: ObjectSelectionResponse) {
  scope.postMessage(response);
}

function canvas2D(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The browser could not prepare the image canvas.');
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

function loadModel(file: string) {
  return ort.InferenceSession.create(new URL(file, self.location.origin + MODEL_FOLDER).href, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
}

async function salientMask(bitmap: ImageBitmap, width: number, height: number) {
  saliencyModel ??= await loadModel('/models/background-removal/u2netp.onnx');
  const model = saliencyModel;
  const { width: w, height: h } = localModelInputSize(bitmap.width, bitmap.height);
  const { context, canvas } = canvas2D(w, h);
  context.drawImage(bitmap, 0, 0, w, h);
  const pixels = context.getImageData(0, 0, w, h);
  const input = new ort.Tensor('float32', rgbaToModelTensor(pixels.data, w, h), [1, 3, h, w]);
  try {
    const outputs = await model.run({ [model.inputNames[0]]: input });
    try {
      const alpha = normalizeModelMask(outputs[model.outputNames[0]].data as Float32Array);
      for (let i = 0; i < alpha.length; i++) pixels.data[i * 4 + 3] = alpha[i];
      context.putImageData(pixels, 0, 0);
      const scaled = canvas2D(width, height).context;
      scaled.drawImage(canvas, 0, 0, width, height);
      return scaled.getImageData(0, 0, width, height).data;
    } finally {
      for (const tensor of Object.values(outputs)) tensor.dispose();
    }
  } finally {
    input.dispose();
  }
}

async function prepareImage(source: string) {
  if (image?.source === source) return image;
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    throw new Error('This browser does not support local object selection.');
  }

  let bitmap: ImageBitmap;
  try {
    const response = await fetchWithTimeout(new URL(source, self.location.origin).href);
    if (!response.ok) throw new Error('Image unavailable');
    bitmap = await createImageBitmap(await response.blob(), { imageOrientation: 'from-image' });
  } catch {
    throw new Error('This image could not be read for object selection. Try uploading it again.');
  }
  if (bitmap.width * bitmap.height > MAX_IMAGE_PIXELS) {
    bitmap.close();
    throw new Error('Object selection supports images up to 30 megapixels.');
  }

  image?.bitmap.close();
  for (const tensor of Object.values(image?.embedding ?? {})) tensor.dispose();
  image = { source, bitmap };
  return image;
}

async function selectObject({ source, box }: Extract<ObjectSelectionRequest, { type: 'select' }>) {
  selection = undefined;
  initialSelection = undefined;
  const prepared = await prepareImage(source);
  const { bitmap } = prepared;
  const { width, height } = sizeForSam(bitmap.width, bitmap.height);
  if (!encoder || !decoder) send({ type: 'progress', message: 'Loading the selection model…' });
  encoder ??= await loadModel('vision_encoder_quantized.onnx');
  decoder ??= await loadModel('prompt_encoder_mask_decoder_quantized.onnx');
  send({ type: 'progress', message: 'Finding the object…' });

  if (!prepared.embedding || !prepared.pixels) {
    const { context } = canvas2D(width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    prepared.pixels = pixels;
    const input = new ort.Tensor('float32', samImageTensor(pixels.data, width, height), [1, 3, SAM_INPUT_SIZE, SAM_INPUT_SIZE]);
    try {
      prepared.embedding = await encoder.run({ pixel_values: input });
    } finally {
      input.dispose();
    }
  }

  const prompt = new ort.Tensor('float32', boxForSam(box, width, height), [1, 1, 4]);
  try {
    const outputs = await decoder.run({ ...prepared.embedding, input_boxes: prompt });
    try {
      const scores = outputs.iou_scores.data as Float32Array;
      const masks = outputs.pred_masks.data as Float32Array;
      const maskSize = outputs.pred_masks.dims[4];
      const maskArea = maskSize ** 2;
      const candidates = Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]);
      for (const index of candidates) {
        const alpha = projectSamMask(masks.subarray(index * maskArea, (index + 1) * maskArea), maskSize, width, height);
        if (!alpha) continue;
        send({ type: 'progress', message: 'Refining edges…' });
        // The optional second opinion is image-wide and reusable across box redraws.
        if (prepared.salient === undefined) {
          prepared.salient = await salientMask(bitmap, width, height).catch(() => null);
        }
        refineObjectMask(alpha, prepared.pixels.data, width, height, prepared.salient ?? undefined);
        const outline = traceSelectionOutline(alpha, width, height);
        if (!outline.path) continue;
        const { canvas, context } = canvas2D(width, height);
        context.putImageData(new ImageData(alpha, width, height), 0, 0);
        initialSelection = selection = canvas;
        return outline;
      }
      throw new Error('No clear object was found. Draw a box that closely surrounds the object and try again.');
    } finally {
      for (const tensor of Object.values(outputs)) tensor.dispose();
    }
  } finally {
    prompt.dispose();
  }
}

function refineSelection(strokes: SelectionStroke[]) {
  if (!initialSelection) throw new Error('Draw a box to select an object first.');
  const { width, height } = initialSelection;
  const { canvas, context } = canvas2D(width, height);
  context.drawImage(initialSelection, 0, 0);
  context.lineCap = context.lineJoin = 'round';
  for (const { mode, size, points } of strokes) {
    context.globalCompositeOperation = mode === 'add' ? 'source-over' : 'destination-out';
    context.lineWidth = size;
    context.beginPath();
    const start = points[0];
    if (points.every(p => p.x === start.x && p.y === start.y)) {
      // Canvas can discard a zero-length line even with a round cap.
      context.arc(start.x, start.y, size / 2, 0, Math.PI * 2);
      context.fill();
    } else {
      context.moveTo(start.x, start.y);
      for (const p of points) context.lineTo(p.x, p.y);
      context.stroke();
    }
  }
  const outline = traceSelectionOutline(context.getImageData(0, 0, width, height).data, width, height);
  if (!outline.path) throw new Error('That stroke would erase the entire selection.');
  selection = canvas;
  return outline;
}

function subjectInsets(mask: ImageData, bitmap: ImageBitmap) {
  const { width, height, data } = mask;
  let left = width, top = height, right = 0, bottom = 0;
  for (let i = 0; i < width * height; i++) {
    if (!data[4 * i + 3]) continue;
    const x = i % width;
    const y = Math.floor(i / width);
    left = Math.min(x, left);
    top = Math.min(y, top);
    right = Math.max(x + 1, right);
    bottom = Math.max(y + 1, bottom);
  }
  // One mask pixel of breathing room retains the resampled edge.
  const inset = (gap: number, scale: number) => Math.max(0, Math.floor((gap - 1) * scale));
  return {
    left: inset(left, bitmap.width / width), right: inset(width - right, bitmap.width / width),
    top: inset(top, bitmap.height / height), bottom: inset(height - bottom, bitmap.height / height),
  };
}

async function applySelection(action: ObjectSelectionAction, trim: boolean) {
  if (!image || !selection) throw new Error('Draw a box to select an object first.');
  const { bitmap } = image;
  const matte = selection;
  const separate = action === 'separate' || action === 'separate-fill';
  const fill = action === 'remove-fill' || action === 'separate-fill';
  const insets = separate && trim
    ? subjectInsets(matte.getContext('2d')!.getImageData(0, 0, matte.width, matte.height), bitmap)
    : undefined;
  const output = canvas2D(bitmap.width, bitmap.height);
  const encode = () => output.canvas.convertToBlob({ type: 'image/webp', quality: 0.96 });

  output.context.drawImage(bitmap, 0, 0);
  if (fill) {
    // Bound the model input independently of the full-resolution cutout.
    // Only the synthesized overlay is scaled back onto the original photo.
    const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const repair = canvas2D(w, h);
    repair.context.drawImage(matte, 0, 0, w, h);
    const area = repair.context.getImageData(0, 0, w, h);
    repair.context.globalCompositeOperation = 'copy';
    repair.context.drawImage(bitmap, 0, 0, w, h);
    const source = repair.context.getImageData(0, 0, w, h);
    let overlay: Uint8ClampedArray<ArrayBuffer>;
    try {
      overlay = await inpaintBackground(source, area, message => send({ type: 'progress', message }));
    } catch {
      send({ type: 'progress', message: 'Using nearby textures because the repair model is unavailable…' });
      overlay = contentAwareFill(source.data, area.data, w, h);
    }
    repair.context.putImageData(new ImageData(overlay, w, h), 0, 0);
    output.context.drawImage(repair.canvas, 0, 0, bitmap.width, bitmap.height);
  } else {
    output.context.globalCompositeOperation = action === 'keep-subject' ? 'destination-in' : 'destination-out';
    output.context.drawImage(matte, 0, 0, bitmap.width, bitmap.height);
  }
  const first = await encode();
  if (!separate) return { image: first };

  // Reuse the full-size output buffer after encoding the background.
  const { left, right, top, bottom } = insets ?? { left: 0, right: 0, top: 0, bottom: 0 };
  output.canvas.width = bitmap.width - left - right;
  output.canvas.height = bitmap.height - top - bottom;
  output.context.imageSmoothingQuality = 'high';
  output.context.drawImage(bitmap, -left, -top);
  output.context.globalCompositeOperation = 'destination-in';
  output.context.drawImage(matte, -left, -top, bitmap.width, bitmap.height);
  return { image: await encode(), background: first, insets };
}

scope.addEventListener('message', async (event: MessageEvent<ObjectSelectionRequest>) => {
  try {
    const request = event.data;
    if (request.type === 'select') {
      send({ type: 'outline', outline: await selectObject(request) });
    } else if (request.type === 'refine') {
      send({ type: 'outline', outline: refineSelection(request.strokes) });
    } else {
      send({ type: 'image', ...await applySelection(request.action, request.trim) });
    }
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : 'Object selection failed.' });
  }
});
