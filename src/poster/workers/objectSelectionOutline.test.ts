import { describe, expect, it } from 'vitest';
import { traceSelectionOutline } from './objectSelectionOutline';

function mask(alpha: number[]) {
  const rgba = new Uint8ClampedArray(alpha.length * 4);
  alpha.forEach((value, index) => { rgba[index * 4 + 3] = value; });
  return rgba;
}

describe('object selection outline', () => {
  it('outlines pixels at or above half opacity and ignores pixels below it', () => {
    expect(traceSelectionOutline(mask([127]), 1, 1).path).toBe('');
    expect(traceSelectionOutline(mask([128]), 1, 1)).toEqual({
      width: 1,
      height: 1,
      path: 'M 0 0.5 L 0.5 0 L 1 0.5 L 0.5 1 Z',
    });
  });

  it('closes the outline where a thin subject touches all sides of the image', () => {
    expect(traceSelectionOutline(mask([255, 255]), 1, 2).path)
      .toBe('M 0 0.5 L 0.5 0 L 1 0.5 L 1 1.5 L 0.5 2 L 0 1.5 Z');
  });

  it('outlines the background inside the subject separately from the outside edge', () => {
    const { path } = traceSelectionOutline(mask([
      255, 255, 255,
      255, 0, 255,
      255, 255, 255,
    ]), 3, 3);
    expect(path.match(/Z/g)).toHaveLength(2);
    expect(path).toContain('M 1.5 1 L 1 1.5 L 1.5 2 L 2 1.5 Z');
  });

  it('keeps diagonally touching subjects separate', () => {
    const { path } = traceSelectionOutline(mask([255, 0, 0, 255]), 2, 2);
    expect(path.match(/Z/g)).toHaveLength(2);
  });
});
