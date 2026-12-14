import { describe, expect, it } from 'vitest';
import { correctPixels, gapMask } from './correctionMath';

function poster(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  const index = (x: number, y: number) => y * width + x;
  const put = (x: number, y: number, color: number[]) => data.set(color, 4 * index(x, y));
  const read = (x: number, y: number) => Array.from(data.slice(4 * index(x, y), 4 * index(x, y) + 4));
  for (let i = 0; i < width * height; i++) data.set([232, 235, 240, 255], i * 4);
  return { data, index, put, read };
}

describe('Correction', () => {
  it('repairs the clicked gap and the fringe without erasing the adjacent banner or drawing color from it', () => {
    const { data, put, read } = poster(120, 80);
    const blue = [0, 32, 160, 255];
    for (let y = 11; y < 60; y++) {
      for (let x = 20; x < 100; x++) {
        const rim = x === 20 || x === 99 || y === 11 || y === 59;
        put(x, y, rim ? [165, 100, 50, 255] : [0, 0, 0, 0]);
      }
    }
    for (let y = 60; y < 80; y++) for (let x = 0; x < 120; x++) put(x, y, blue);
    put(111, 38, [0, 0, 0, 0]);
    correctPixels(data, 120, 80, gapMask(data, 120, 80, 72, 44, 3));
    expect(read(72, 44)).toEqual([232, 235, 240, 255]);
    expect(read(20, 39)).toEqual([232, 235, 240, 255]);
    expect(read(50, 59)).toEqual([232, 235, 240, 255]);
    expect(read(50, 60)).toEqual(blue);
    expect(read(111, 38)).toEqual([0, 0, 0, 0]);
  });

  it('bridges a gradient, restoring opacity only inside the brush', () => {
    const { data, put, read, index } = poster(81, 43);
    const mask = new Uint8Array(81 * 43);
    for (let y = 0; y < 43; y++) {
      for (let x = 0; x < 81; x++) {
        put(x, y, [x * 2, 50, 150, 255]);
        if (x >= 37 && x <= 43 && y > 10 && y < 32) {
          put(x, y, [255, 0, 0, x === 40 ? 0 : 255]);
          mask[index(x, y)] = 255;
        }
      }
    }
    put(2, 2, [0, 0, 0, 0]);
    correctPixels(data, 81, 43, { mask });
    expect(Math.abs(read(40, 20)[0] - 80)).toBeLessThan(5);
    expect(read(40, 20).slice(1)).toEqual([50, 150, 255]);
    expect(read(36, 23)).toEqual([72, 50, 150, 255]);
    expect(read(2, 2)).toEqual([0, 0, 0, 0]);
  });

  it('can repair just the opening and leave the outer edge untouched', () => {
    const { data, put, read } = poster(21, 31);
    put(10, 20, [82, 90, 91, 30]);
    put(11, 20, [80, 90, 91, 255]);
    correctPixels(data, 21, 31, gapMask(data, 21, 31, 10, 20, 0));
    expect(read(10, 20)).toEqual([232, 235, 240, 255]);
    expect(read(11, 20)).toEqual([80, 90, 91, 255]);
  });

  it('rejects the outside of a cutout, opaque clicks and areas with no samples', () => {
    const { data, put } = poster(20, 30);
    put(0, 8, [0, 0, 0, 0]);
    const before = data.slice();
    expect(() => gapMask(data, 20, 30, 0, 8, 3)).toThrow('boundary');
    expect(() => gapMask(data, 20, 30, 12, 8, 3)).toThrow('transparent opening');
    expect(() => correctPixels(data, 20, 30, { mask: new Uint8Array(600).fill(255) })).toThrow('sample');
    expect(data).toEqual(before);
  });

  it('does not spread into a separate opening within the cleanup margin', () => {
    const { data, put, read } = poster(31, 31);
    put(15, 15, [0, 0, 0, 0]);
    put(17, 15, [0, 0, 0, 0]);
    correctPixels(data, 31, 31, gapMask(data, 31, 31, 15, 15, 4));
    expect(read(15, 15)).toEqual([232, 235, 240, 255]);
    expect(read(17, 15)).toEqual([0, 0, 0, 0]);
  });
});
