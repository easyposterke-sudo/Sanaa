import { describe, expect, it } from 'vitest';
import { prepareInpainting, repairOverlay } from './inpaintingMath';

function fixture(w: number, h: number, selected: (x: number, y: number) => boolean) {
  const source = new Uint8ClampedArray(w * h * 4);
  const selection = new Uint8ClampedArray(source.length);
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = Math.floor(i / w);
    source.set([x + 1, y + 1, 70, 255], 4 * i);
    if (selected(x, y)) selection[4 * i + 3] = 255;
  }
  return { source, selection };
}

describe('background inpainting', () => {
  it('masks the subject, fringe and transparency without baking a black silhouette into RGB', () => {
    const { source, selection } = fixture(60, 40, (x, y) => x === 25 && y === 15);
    source[3] = 0;
    const { width, height, rgb, mask } = prepareInpainting(source, selection, 60, 40);
    expect([width, height]).toEqual([60, 40]);
    const n = width * height;
    expect([rgb[65], rgb[n + 65], rgb[n * 2 + 65], mask[65]]).toEqual([6, 2, 70, 255]);
    for (const i of [0, 15 * 60 + 25, 15 * 60 + 26]) {
      expect(mask[i]).toBe(0);
      expect([rgb[i], rgb[n + i], rgb[n * 2 + i]]).toEqual(Array.from(source.slice(4 * i, 4 * i + 3)));
    }
  });

  it.each([[41, 60], [60, 41], [20, 151]])('reflects the mask with the scene and crops back to %i × %i', (w, h) => {
    const { source, selection } = fixture(w, h, (x, y) => x < w / 2 && y < h * 0.8);
    const input = prepareInpainting(source, selection, w, h);
    expect(input.width).toBeLessThanOrEqual(2 * w);
    expect(input.height).toBeLessThanOrEqual(2 * h);
    expect(input.mask[0]).toBe(0);
    expect(input.mask.at(-1)).toBe(255);

    const rgb = new Uint8Array(input.rgb.length).fill(200);
    const p = input.top * input.width + input.left;
    rgb[p] = 123;
    const overlay = repairOverlay(input, rgb);
    expect(overlay).toHaveLength(w * h * 4);
    expect(Array.from(overlay.subarray(0, 4))).toEqual([123, 200, 200, 255]);
    expect(overlay.at(-1)).toBe(0);
  });

  it('does not expose the original silhouette or replace distant pixels when feathering', () => {
    const { source, selection } = fixture(320, 220, (x, y) => x < 120 && y > 60);
    const input = prepareInpainting(source, selection, 320, 220);
    const alpha = input.alpha.subarray(100 * 320);
    expect(alpha[119]).toBe(255);
    expect(alpha[120]).toBe(255);
    expect(alpha[124]).toBeGreaterThan(0);
    expect(alpha[124]).toBeLessThan(255);
    expect(alpha[125]).toBe(0);
  });

  it('rejects an empty or completely covered frame', () => {
    for (const selected of [false, true]) {
      const { source, selection } = fixture(32, 32, () => selected);
      expect(() => prepareInpainting(source, selection, 32, 32)).toThrow();
    }
  });
});
