import { describe, expect, it } from 'vitest';
import { imageTokens, PAGE_IMAGE_LONG_EDGE } from './page-image';
import {
  MIN_REGION_PX,
  REGION_MAX_SCALE,
  regionContext,
  regionImageSize,
  regionLabel,
} from './region';

describe('regionImageSize: how large a region is rendered', () => {
  it('brings the long edge to 1568 pixels when the region is large enough', () => {
    expect(PAGE_IMAGE_LONG_EDGE).toBe(1568);
    // Half an A4 page: 595 x 421 points.
    const size = regionImageSize(595, 421);
    expect(size.width).toBe(1568);
    expect(size.height).toBe(Math.round((421 * 1568) / 595));
    expect(size.scale).toBeCloseTo(1568 / 595, 6);
  });

  it('follows the long edge whichever way the region lies', () => {
    expect(regionImageSize(421, 595).height).toBe(1568);
    expect(regionImageSize(421, 595).width).toBe(regionImageSize(595, 421).height);
  });

  it('never renders above 4x the natural size of the page', () => {
    expect(REGION_MAX_SCALE).toBe(4);
    // A 100 x 50 point detail would need 15.68x to reach 1568 pixels: it gets 4x.
    expect(regionImageSize(100, 50)).toMatchObject({ width: 400, height: 200, scale: 4 });
    // 392 points is exactly where both limits meet.
    expect(regionImageSize(392, 100).scale).toBe(4);
    expect(regionImageSize(393, 100).scale).toBeLessThan(4);
    expect(regionImageSize(393, 100).width).toBe(1568);
  });

  it('a whole page as a region is the same picture as the page image', () => {
    expect(regionImageSize(595, 842)).toMatchObject({ width: 1108, height: 1568 });
  });

  it('prices the picture in 28-pixel patches', () => {
    const size = regionImageSize(100, 50);
    expect(size.tokens).toBe(imageTokens(400, 200));
    expect(size.tokens).toBe(15 * 8);
    // The largest possible region picture: 1568 x 1568.
    expect(regionImageSize(500, 500).tokens).toBe(56 * 56);
  });

  it('never comes out empty', () => {
    expect(regionImageSize(0.01, 300)).toMatchObject({ width: 1, height: 1200 });
    expect(regionImageSize(0, 0)).toMatchObject({ width: 1, height: 1 });
  });

  it('takes other limits when given', () => {
    expect(regionImageSize(200, 100, 800, 2)).toMatchObject({ width: 400, height: 200, scale: 2 });
    expect(regionImageSize(800, 100, 800, 2)).toMatchObject({ width: 800, height: 100, scale: 1 });
  });
});

describe('regionContext', () => {
  it('is a region on one page with one rectangle, labelled instead of quoted', () => {
    expect(regionContext('doc-1', 14, [72, 500, 300, 640])).toEqual({
      kind: 'region',
      highlight: 'Region, page 14',
      page: 14,
      rects: [[72, 500, 300, 640]],
      docId: 'doc-1',
    });
    expect(regionLabel(3)).toBe('Region, page 3');
  });

  it('ignores boxes under 12 CSS pixels', () => {
    expect(MIN_REGION_PX).toBe(12);
  });
});
