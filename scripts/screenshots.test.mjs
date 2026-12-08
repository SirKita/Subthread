// The size maths of scripts/screenshots.mjs. The image work itself is sharp's and is checked
// by the script on every file it writes.
import { describe, expect, it } from 'vitest';
import { coverRegion, isSmaller, outputName, scaleOf, TARGET } from './screenshots.mjs';

const SIZES = [8, 9, 100, 333, 640, 799, 800, 801, 1024, 1279, 1280, 1281, 1600, 1920, 2560, 4001];

describe('coverRegion: the largest centred part with the proportions of 1280×800', () => {
  it('the store asks for 1280×800', () => {
    expect(TARGET).toEqual({ width: 1280, height: 800 });
  });

  it('keeps an image of those proportions whole', () => {
    for (const [width, height] of [
      [1280, 800],
      [2560, 1600],
      [1440, 900],
      [640, 400],
    ]) {
      expect(coverRegion(width, height)).toEqual({ left: 0, top: 0, width, height });
    }
  });

  it('cuts the sides of an image that is too wide, the same on both', () => {
    expect(coverRegion(1920, 1080)).toEqual({ left: 96, top: 0, width: 1728, height: 1080 });
    expect(coverRegion(3440, 1440)).toEqual({ left: 568, top: 0, width: 2304, height: 1440 });
  });

  it('cuts top and bottom of an image that is too tall, the same on both', () => {
    expect(coverRegion(1280, 1024)).toEqual({ left: 0, top: 112, width: 1280, height: 800 });
    expect(coverRegion(1600, 1200)).toEqual({ left: 0, top: 100, width: 1600, height: 1000 });
  });

  it('gives an odd pixel to the right or to the bottom', () => {
    expect(coverRegion(1283, 800)).toEqual({ left: 1, top: 0, width: 1280, height: 800 });
    expect(coverRegion(1280, 803)).toEqual({ left: 0, top: 1, width: 1280, height: 800 });
    expect(coverRegion(1080, 1920)).toEqual({ left: 0, top: 622, width: 1080, height: 675 });
  });

  it('stays inside the image, centred and within a pixel of the proportions, at any size', () => {
    for (const width of SIZES) {
      for (const height of SIZES) {
        const region = coverRegion(width, height);
        const label = `${width}×${height}`;
        expect(region.left, label).toBeGreaterThanOrEqual(0);
        expect(region.top, label).toBeGreaterThanOrEqual(0);
        expect(region.left + region.width, label).toBeLessThanOrEqual(width);
        expect(region.top + region.height, label).toBeLessThanOrEqual(height);
        // One side is kept whole: the part is the largest there is.
        expect(region.width === width || region.height === height, label).toBe(true);
        // Half a pixel of rounding on the cut side, at most.
        expect(
          Math.abs(region.width * TARGET.height - region.height * TARGET.width),
          label,
        ).toBeLessThanOrEqual(Math.max(TARGET.width, TARGET.height) / 2);
        const right = width - region.left - region.width;
        const bottom = height - region.top - region.height;
        expect(right - region.left === 0 || right - region.left === 1, label).toBe(true);
        expect(bottom - region.top === 0 || bottom - region.top === 1, label).toBe(true);
      }
    }
  });

  it('never returns an empty part, not even for a sliver', () => {
    expect(coverRegion(1, 1)).toEqual({ left: 0, top: 0, width: 1, height: 1 });
    expect(coverRegion(4000, 1)).toEqual({ left: 1999, top: 0, width: 2, height: 1 });
    expect(coverRegion(1, 4000)).toEqual({ left: 0, top: 1999, width: 1, height: 1 });
  });

  it('works for another target', () => {
    const square = { width: 500, height: 500 };
    expect(coverRegion(800, 600, square)).toEqual({ left: 100, top: 0, width: 600, height: 600 });
  });
});

describe('isSmaller and scaleOf: when a capture has to be enlarged', () => {
  it('is smaller when either side is short of 1280×800', () => {
    expect(isSmaller(1280, 800)).toBe(false);
    expect(isSmaller(2560, 1600)).toBe(false);
    expect(isSmaller(1279, 800)).toBe(true);
    expect(isSmaller(1280, 799)).toBe(true);
    expect(isSmaller(3000, 700)).toBe(true);
    expect(isSmaller(700, 3000)).toBe(true);
  });

  it('says by how much the kept part is scaled', () => {
    expect(scaleOf(coverRegion(1280, 800))).toBe(1);
    expect(scaleOf(coverRegion(2560, 1600))).toBe(0.5);
    expect(scaleOf(coverRegion(1920, 1080))).toBeCloseTo(1280 / 1728, 10);
    expect(scaleOf(coverRegion(800, 600))).toBe(1.6);
  });

  it('warns exactly when the kept part is enlarged', () => {
    for (const width of SIZES) {
      for (const height of SIZES) {
        const enlarged = scaleOf(coverRegion(width, height)) > 1;
        expect(isSmaller(width, height), `${width}×${height}`).toBe(enlarged);
      }
    }
  });
});

describe('outputName', () => {
  it('numbers the files from 1, without padding', () => {
    expect([1, 2, 5, 12].map(outputName)).toEqual([
      'screenshot-1.png',
      'screenshot-2.png',
      'screenshot-5.png',
      'screenshot-12.png',
    ]);
  });
});
