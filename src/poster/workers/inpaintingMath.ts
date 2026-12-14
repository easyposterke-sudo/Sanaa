import { repairArea } from './contentAwareFill';

/** Reflect real context into the short dimension for large holes. The pipeline
 * works on a square internally. Reflect the mask too, so no reflected subject
 * pixels can be used as background. Bound padding for panoramic images. */
export function prepareInpainting(source: Uint8ClampedArray, selection: Uint8ClampedArray, w: number, h: number) {
  const { hole, alpha } = repairArea(source, selection, w, h);
  const count = hole.reduce((total, value) => total + value, 0);
  if (!count) throw new Error('Empty selection.');
  const padding = count > w * h * 0.2 ? Math.min(Math.abs(w - h), w, h) : 0;
  const width = w < h ? w + padding : w;
  const height = h < w ? h + padding : h;
  const left = Math.floor((width - w) / 2);
  const top = Math.floor((height - h) / 2);
  const size = width * height;
  const rgb = new Uint8Array(size * 3);
  const mask = new Uint8Array(size);

  function reflect(x: number, extent: number) {
    if (x < 0) return -1 - x;
    return x >= extent ? 2 * extent - x - 1 : x;
  }

  // MI-GAN expects planar RGB and a binary mask with white for known pixels.
  for (let y = 0; y < height; y++) {
    const row = reflect(y - top, h) * w;
    for (let x = 0; x < width; x++) {
      const src = row + reflect(x - left, w);
      const i = y * width + x;
      // The ONNX pipeline resizes the image before applying its mask. Keep
      // the original RGB intact or black pixels bleed into the repair border.
      mask[i] = hole[src] || source[src * 4 + 3] < 245 ? 0 : 255;
      rgb[i] = source[4 * src];
      rgb[i + size] = source[4 * src + 1];
      rgb[i + size * 2] = source[4 * src + 2];
    }
  }
  return { rgb, mask, width, height, left, top, w, h, alpha };
}

/** Only composite the missing area and its feathered edge onto the original. */
export function repairOverlay(input: ReturnType<typeof prepareInpainting>, rgb: Uint8Array) {
  const { width, height, left, top, w, h, alpha } = input;
  const plane = width * height;
  const overlay = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!alpha[i]) continue;
      const offset = (y + top) * width + x + left;
      overlay[4 * i] = rgb[offset];
      overlay[4 * i + 1] = rgb[offset + plane];
      overlay[4 * i + 2] = rgb[offset + 2 * plane];
      overlay[4 * i + 3] = alpha[i];
    }
  }
  return overlay;
}
