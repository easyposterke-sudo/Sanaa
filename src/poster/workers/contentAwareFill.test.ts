import { describe, expect, it } from 'vitest';
import { contentAwareFill } from './contentAwareFill';

function fixture(w: number, h: number, selected: (x: number, y: number) => boolean) {
  const source = new Uint8ClampedArray(w * h * 4);
  const mask = new Uint8ClampedArray(source.length);
  for (let i = 0; i < w * h; i++) {
    const hidden = selected(i % w, Math.floor(i / w));
    mask[4 * i + 3] = hidden ? 255 : 0;
    source.set(hidden ? [255, 0, 0, 255] : [0, 90, 160, 255], i * 4);
  }
  return { source, mask };
}

describe('local background repair', () => {
  it('removes the subject and its fringe without repainting unrelated pixels', () => {
    const { source, mask } = fixture(81, 65, (x, y) => x >= 15 && x <= 50 && y >= 12);
    source.set([255, 0, 0, 255], (35 * 81 + 14) * 4);
    const copy = source.slice();
    const patch = contentAwareFill(source, mask, 81, 65);
    expect(source).toEqual(copy);
    expect(patch[3]).toBe(0);
    for (const [x, y] of [[14, 35], [15, 12], [40, 30], [50, 64]]) {
      const i = (y * 81 + x) * 4;
      expect(Array.from(patch.slice(i, i + 4))).toEqual([0, 90, 160, 255]);
    }
  });

  it('uses only visible donors and repeats the same result on textured scenes', () => {
    const { source, mask } = fixture(95, 80, (x, y) => x < 45 && y < 60);
    for (let i = 0; i < source.length; i += 4) {
      if (!mask[i + 3]) source[i + 1] = (i / 4 % 95) % 8 < 4 ? 30 : 210;
    }
    const first = contentAwareFill(source, mask, 95, 80);
    expect(first).toEqual(contentAwareFill(source, mask, 95, 80));
    expect(first[3]).toBe(255);
    for (let i = 0; i < first.length; i += 4) {
      if (first[i + 3]) expect(first[i]).toBe(0);
    }
  });

  it('fails without changing the photo when there is no usable background', () => {
    const { source, mask } = fixture(20, 20, () => true);
    expect(() => contentAwareFill(source, mask, 20, 20)).toThrow('Too little visible background');
    mask[3] = 0;
    source[3] = 0;
    expect(() => contentAwareFill(source, mask, 20, 20)).toThrow('Too little visible background');
  });
});
