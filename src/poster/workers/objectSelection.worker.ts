import * as ort from 'onnxruntime-web/wasm';
import wasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasmBinaryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { fetchWithTimeout } from '../../lib/api';
import type { ObjectSelectionAction, ObjectSelectionRequest, ObjectSelectionResponse } from '../services/objectSelection';
import { boxForSam, projectSamMask, SAM_INPUT_SIZE, samImageTensor, sizeForSam } from './objectSelectionMath';
import { traceSelectionOutline } from './objectSelectionOutline';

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
let image: {
  source: string;
  bitmap: ImageBitmap;
  embedding?: ort.InferenceSession.ReturnType;
} | undefined;
let selection: OffscreenCanvas | undefined;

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
  return ort.InferenceSession.create(new URL(MODEL_FOLDER + file, self.location.origin).href, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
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
  const prepared = await prepareImage(source);
  const { bitmap } = prepared;
  const { width, height } = sizeForSam(bitmap.width, bitmap.height);
  if (!encoder || !decoder) send({ type: 'progress', message: 'Loading the selection model…' });
  encoder ??= await loadModel('vision_encoder_quantized.onnx');
  decoder ??= await loadModel('prompt_encoder_mask_decoder_quantized.onnx');
  send({ type: 'progress', message: 'Finding the object…' });

  if (!prepared.embedding) {
    const { context } = canvas2D(width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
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
        const outline = traceSelectionOutline(alpha, width, height);
        if (!outline.path) continue;
        const { canvas, context } = canvas2D(width, height);
        context.putImageData(new ImageData(alpha, width, height), 0, 0);
        selection = canvas;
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

async function applySelection(action: ObjectSelectionAction) {
  if (!image || !selection) throw new Error('Draw a box to select an object first.');
  const { bitmap } = image;
  const { canvas, context } = canvas2D(bitmap.width, bitmap.height);
  context.drawImage(bitmap, 0, 0);
  context.globalCompositeOperation = action === 'keep-subject' ? 'destination-in' : 'destination-out';
  context.drawImage(selection, 0, 0, bitmap.width, bitmap.height);
  return canvas.convertToBlob({ type: 'image/webp', quality: 0.96 });
}

scope.addEventListener('message', async (event: MessageEvent<ObjectSelectionRequest>) => {
  try {
    const request = event.data;
    if (request.type === 'select') {
      send({ type: 'outline', outline: await selectObject(request) });
    } else {
      send({ type: 'image', image: await applySelection(request.action) });
    }
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : 'Object selection failed.' });
  }
});
