import { describe, expect, it } from 'vitest';
import { refineObjectMask, sameSubject } from './objectSelectionRefinement';

const width = 100;
const height = 80;
function rgba(value: (x: number, y: number) => number) {
  const result = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) result.fill(value(i % width, Math.floor(i / width)), i * 4, i * 4 + 4);
  return result;
}
const alpha = (image: Uint8ClampedArray, x: number, y: number) => image[(y * width + x) * 4 + 3];

describe('selection accuracy', () => {
  it('clears low-confidence scenery and keeps the interior opaque without a second model', () => {
    const mask = rgba(x => x < 50 ? 126 : 150);
    refineObjectMask(mask, rgba(() => 80), width, height);
    expect(alpha(mask, 20, 0)).toBe(0);
    expect(alpha(mask, 75, 79)).toBe(255);
    expect(alpha(mask, 49, 30)).toBeLessThan(128);
    expect(alpha(mask, 50, 30)).toBeGreaterThanOrEqual(128);
  });

  it('aligns a slightly misplaced edge to the colour transition in the photo', () => {
    const mask = rgba(x => x < 50 ? 0 : 255);
    refineObjectMask(mask, rgba(x => x < 52 ? 30 : 240), width, height);
    expect(alpha(mask, 51, 40)).toBeLessThan(128);
    expect(alpha(mask, 52, 40)).toBeGreaterThan(128);
  });

  it('corrects a branch and a missing patch of hair without importing a separate object', () => {
    const mask = rgba((x, y) => (x >= 40 || (x >= 15 && y < 10)) && !(x > 55 && x < 65 && y < 15) ? 255 : 0);
    const salient = rgba((x, y) => x >= 40 || (x < 10 && y > 60) ? 255 : 0);
    expect(sameSubject(mask, salient)).toBe(true);
    refineObjectMask(mask, rgba(x => x >= 40 ? 200 : 55), width, height, salient);
    expect(alpha(mask, 20, 5)).toBe(0);
    expect(alpha(mask, 60, 4)).toBe(255);
    expect(alpha(mask, 5, 75)).toBe(0);
  });

  it('keeps a specifically boxed object when saliency prefers another subject', () => {
    const mask = rgba(x => x <= 15 ? 255 : 0);
    const salient = rgba(x => x > 30 ? 255 : 0);
    expect(sameSubject(mask, salient)).toBe(false);
    refineObjectMask(mask, rgba(() => 100), width, height, salient);
    expect(alpha(mask, 5, 10)).toBe(255);
    expect(alpha(mask, 75, 10)).toBe(0);
  });

  it('removes isolated noise and preserves a hole and a substantial separate part', () => {
    const mask = rgba((x, y) => x === 3 && y === 0 || x < 9 && y > 50 || x >= 30 && !(x > 40 && x < 60 && y > 20 && y < 50) ? 255 : 0);
    refineObjectMask(mask, rgba(() => 60), width, height);
    expect(alpha(mask, 3, 0)).toBe(0);
    expect(alpha(mask, 5, 65)).toBe(255);
    expect(alpha(mask, 50, 35)).toBe(0);
  });
});
