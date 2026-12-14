import { fetchWithTimeout } from '../../lib/api';
import { drawEllipticalStroke } from '../localizedBlurBrush';
import type { CorrectionRequest, CorrectionResponse } from '../services/correction';
import { correctPixels, gapMask } from './correctionMath';

function canvas2d(w: number, h: number) {
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not prepare the correction canvas.');
  return ctx;
}

async function correct({ source, stroke, mode, margin }: CorrectionRequest) {
  const response = await fetchWithTimeout(new URL(source, self.location.origin).href);
  if (!response.ok) throw new Error('Could not open this layer. Try uploading the image again.');
  const bitmap = await createImageBitmap(await response.blob(), { imageOrientation: 'from-image' });
  const { width, height } = bitmap;
  const ctx = (() => {
    try {
      if (width * height > 30_000_000) throw new Error('Correction supports images up to 30 megapixels.');
      const context = canvas2d(width, height);
      context.drawImage(bitmap, 0, 0);
      return context;
    } finally {
      bitmap.close();
    }
  })();

  if (mode === 'gap') {
    const { x, y } = stroke.points[0];
    const image = ctx.getImageData(0, 0, width, height);
    const area = gapMask(image.data, width, height, x, y, margin);
    correctPixels(image.data, width, height, area);
    ctx.putImageData(image, 0, 0);
  } else {
    // Sample just the stroke neighborhood. Keep the rest of a large photo intact.
    let left = width, top = height, right = 0, bottom = 0;
    for (const { x, y } of stroke.points) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
    const px = Math.ceil(stroke.radiusX * 2 + 8), py = Math.ceil(stroke.radiusY * 2 + 8);
    left = Math.max(0, Math.floor(left) - px);
    top = Math.max(0, Math.floor(top) - py);
    const w = Math.min(width, Math.ceil(right) + px) - left;
    const h = Math.min(height, Math.ceil(bottom) + py) - top;
    const coverage = canvas2d(w, h);
    coverage.translate(-left, -top);
    drawEllipticalStroke(coverage, stroke);
    const rgba = coverage.getImageData(0, 0, w, h).data;
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) mask[i] = rgba[4 * i + 3];
    const image = ctx.getImageData(left, top, w, h);
    correctPixels(image.data, w, h, { mask });
    ctx.putImageData(image, left, top);
  }

  // Repeated corrections must not recompress untouched lettering and artwork.
  return ctx.canvas.convertToBlob({ type: 'image/png' });
}

const scope = self as unknown as Worker;
scope.onmessage = async (event: MessageEvent<CorrectionRequest>) => {
  let result: CorrectionResponse;
  try {
    result = { image: await correct(event.data) };
  } catch (error) {
    result = { error: error instanceof Error ? error.message : 'Correction failed.' };
  }
  scope.postMessage(result);
};
