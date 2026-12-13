export const SAM_INPUT_SIZE = 1024;

/** Coordinates are fractions of the displayed source image. */
export type ObjectSelectionBox = [left: number, top: number, right: number, bottom: number];

export function sizeForSam(width: number, height: number) {
  const scale = SAM_INPUT_SIZE / Math.max(width, height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function boxForSam([left, top, right, bottom]: ObjectSelectionBox, width: number, height: number) {
  return Float32Array.of(left * width, top * height, right * width, bottom * height);
}

export function samImageTensor(rgba: Uint8ClampedArray, width: number, height: number) {
  const mean = [0.485, 0.456, 0.406];
  const deviation = [0.229, 0.224, 0.225];
  const planeSize = SAM_INPUT_SIZE ** 2;
  const input = new Float32Array(3 * planeSize);
  // SAM normalizes the resized RGB image before zero-padding on the right and bottom.
  for (let channel = 0; channel < 3; channel++) {
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const pixel = 4 * (row * width + col);
        const alpha = rgba[pixel + 3] / 255;
        const color = (rgba[pixel + channel] * alpha + 255 * (1 - alpha)) / 255;
        input[channel * planeSize + row * SAM_INPUT_SIZE + col] = (color - mean[channel]) / deviation[channel];
      }
    }
  }
  return input;
}

export function projectSamMask(logits: Float32Array, maskSize: number, width: number, height: number) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const scale = maskSize / SAM_INPUT_SIZE;
  let hasForeground = false;
  // Resize logits to the model input, then retain only the unpadded image area.
  for (let row = 0; row < height; row++) {
    const y = Math.max(0, (row + 0.5) * scale - 0.5);
    const y0 = Math.floor(y);
    const y1 = Math.min(y0 + 1, maskSize - 1);
    const weightY = y - y0;
    for (let col = 0; col < width; col++) {
      const x = Math.max(0, (col + 0.5) * scale - 0.5);
      const x0 = Math.floor(x);
      const x1 = Math.min(x0 + 1, maskSize - 1);
      const weightX = x - x0;
      const top = logits[y0 * maskSize + x0] * (1 - weightX) + logits[y0 * maskSize + x1] * weightX;
      const bottom = logits[y1 * maskSize + x0] * (1 - weightX) + logits[y1 * maskSize + x1] * weightX;
      const logit = top * (1 - weightY) + bottom * weightY;
      const pixel = 4 * (row * width + col);
      rgba[pixel + 3] = (logit + 1) * 127.5;
      hasForeground ||= logit > 0;
    }
  }
  return hasForeground ? rgba : null;
}
