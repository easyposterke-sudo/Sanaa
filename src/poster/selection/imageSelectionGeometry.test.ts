import { describe, expect, it } from 'vitest';
import type { FabricImage } from 'fabric';
import { getImageSelectionBox } from './imageSelectionGeometry';

describe('image object box on the poster canvas', () => {
  it('maps a scene rectangle to cropped source pixels on a scaled, rotated image', () => {
    const image = {
      width: 200,
      height: 100,
      cropX: 50,
      cropY: 25,
      getOriginalSize: () => ({ width: 400, height: 200 }),
      calcTransformMatrix: () => [0, 2, -2, 0, 300, 200],
    } as unknown as FabricImage;

    expect(getImageSelectionBox(image, [
      { x: 300, y: 50 }, { x: 380, y: 50 }, { x: 380, y: 250 }, { x: 300, y: 250 },
    ])).toEqual([75 / 400, 35 / 200, 175 / 400, 75 / 200]);

    expect(getImageSelectionBox(image, [
      { x: 40, y: 50 }, { x: 70, y: 50 }, { x: 70, y: 250 }, { x: 40, y: 250 },
    ])).toBeNull();
  });
});
