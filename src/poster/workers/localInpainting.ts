import * as ort from 'onnxruntime-web/wasm';
import { fetchWithTimeout } from '../../lib/api';
import { prepareInpainting, repairOverlay } from './inpaintingMath';

let model: ort.InferenceSession | undefined;

async function loadInpaintingModel() {
  // Both parts are the original MI-GAN pipeline split to fit static asset limits.
  const parts = await Promise.all([1, 2].map(async part => {
    const url = new URL(`/models/inpainting/migan-v2-6f1f3530.${part}.bin`, self.location.origin);
    const response = await fetchWithTimeout(url.href, {}, 60_000);
    if (!response.ok) throw new Error('Background repair model unavailable.');
    return new Uint8Array(await response.arrayBuffer());
  }));
  const bytes = new Uint8Array(parts[0].length + parts[1].length);
  bytes.set(parts[0]);
  bytes.set(parts[1], parts[0].length);
  if (bytes.length !== 28_079_181) throw new Error('Incomplete background repair model.');
  return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}

export async function inpaintBackground(
  source: ImageData,
  area: ImageData,
  progress: (message: string) => void,
) {
  const input = prepareInpainting(source.data, area.data, source.width, source.height);
  if (!model) progress('Loading the background repair model (28 MB)…');
  model ??= await loadInpaintingModel();
  progress('Rebuilding the background on this device…');
  const { width, height } = input;
  const image = new ort.Tensor('uint8', input.rgb, [1, 3, height, width]);
  const mask = new ort.Tensor('uint8', input.mask, [1, 1, height, width]);
  try {
    const outputs = await model.run({ image, mask });
    try {
      const rgb = outputs.result.data;
      if (!(rgb instanceof Uint8Array) || rgb.length !== input.rgb.length) {
        throw new Error('Invalid background repair result.');
      }
      return repairOverlay(input, rgb);
    } finally {
      for (const tensor of Object.values(outputs)) tensor.dispose();
    }
  } finally {
    image.dispose();
    mask.dispose();
  }
}
