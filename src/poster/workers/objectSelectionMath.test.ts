import { describe, expect, it } from 'vitest';
import { boxForSam, projectSamMask, SAM_INPUT_SIZE, samImageTensor, sizeForSam } from './objectSelectionMath';

describe('object selection coordinates', () => {
  it('maps the displayed rectangle to the unpadded portion of portrait and landscape images', () => {
    const portrait = sizeForSam(600, 1200);
    const landscape = sizeForSam(1200, 600);
    expect(Array.from(boxForSam([0.25, 0.25, 0.75, 0.75], portrait.width, portrait.height)))
      .toEqual([128, 256, 384, 768]);
    expect(Array.from(boxForSam([0.25, 0.25, 0.75, 0.75], landscape.width, landscape.height)))
      .toEqual([256, 128, 768, 384]);
  });

  it('normalizes RGB before padding each channel with zeros', () => {
    const rgba = new Uint8ClampedArray([255, 127, 0, 255]);
    const input = samImageTensor(rgba, 1, 1);
    const plane = SAM_INPUT_SIZE ** 2;
    expect(input[0]).toBeCloseTo((1 - 0.485) / 0.229);
    expect(input[plane]).toBeCloseTo((127 / 255 - 0.456) / 0.224);
    expect(input[plane * 2]).toBeCloseTo(-0.406 / 0.225);
    expect(input[1]).toBe(0);
    expect(input[SAM_INPUT_SIZE]).toBe(0);
  });

  it('retains the model edge and discards mask pixels in the right padding', () => {
    const mask = projectSamMask(Float32Array.of(4, -4, 4, -4), 2, 256, 1024);
    expect(mask?.length).toBe(256 * 1024 * 4);
    expect(mask?.[255 * 4 + 3]).toBe(255);
    expect(mask?.at(-1)).toBe(255);
    expect(projectSamMask(Float32Array.of(-4, 4, -4, 4), 2, 256, 1024)).toBeNull();
  });
});
