import { describe, expect, it } from 'vitest';
import { pagesIn, pageWindow } from './page-window';

const range = (current: number, total: number, size: number): [number, number] => {
  const { first, last } = pageWindow(current, total, size);
  return [first, last];
};

describe('pageWindow', () => {
  it('a window of one is the current page only', () => {
    expect(range(14, 68, 1)).toEqual([14, 14]);
    expect(range(1, 68, 1)).toEqual([1, 1]);
    expect(range(68, 68, 1)).toEqual([68, 68]);
  });

  it('splits the stops as before = N - 1 - after, after = max(1, floor((N - 1) / 3))', () => {
    // [before, after] for each stop, read off a page in the middle of a long document.
    const split = (size: number): [number, number] => {
      const [first, last] = range(100, 500, size);
      return [100 - first, last - 100];
    };
    expect(split(3)).toEqual([1, 1]);
    expect(split(5)).toEqual([3, 1]);
    expect(split(10)).toEqual([6, 3]);
    expect(split(20)).toEqual([13, 6]);
  });

  it('gives the brief example: 20 pages around page 14 of 68 would be 1 to 20', () => {
    // 13 before would start at page 1; nothing is lost at the start here.
    expect(range(14, 68, 20)).toEqual([1, 20]);
    expect(range(22, 68, 20)).toEqual([9, 28]);
  });

  it('at the start of the document the unused pages go after', () => {
    expect(range(1, 68, 5)).toEqual([1, 5]);
    expect(range(2, 68, 5)).toEqual([1, 5]);
    expect(range(3, 68, 10)).toEqual([1, 10]);
    expect(range(1, 68, 20)).toEqual([1, 20]);
  });

  it('at the end of the document the unused pages go before', () => {
    expect(range(68, 68, 5)).toEqual([64, 68]);
    expect(range(68, 68, 3)).toEqual([66, 68]);
    expect(range(66, 68, 10)).toEqual([59, 68]);
    expect(range(68, 68, 20)).toEqual([49, 68]);
  });

  it('always has the asked size when the document is long enough, and holds the current page', () => {
    for (const size of [1, 3, 5, 10, 20]) {
      for (const total of [20, 21, 68, 500]) {
        for (let current = 1; current <= total; current++) {
          const { first, last } = pageWindow(current, total, size);
          expect(last - first + 1, `${size} around ${current} of ${total}`).toBe(size);
          expect(first).toBeGreaterThanOrEqual(1);
          expect(last).toBeLessThanOrEqual(total);
          expect(current >= first && current <= last).toBe(true);
        }
      }
    }
  });

  it('is the whole document when it has no more pages than the window', () => {
    expect(range(2, 3, 5)).toEqual([1, 3]);
    expect(range(1, 1, 20)).toEqual([1, 1]);
    expect(range(7, 20, 20)).toEqual([1, 20]);
  });

  it('tolerates a current page outside the document', () => {
    expect(range(0, 10, 3)).toEqual([1, 3]);
    expect(range(99, 10, 3)).toEqual([8, 10]);
    expect(range(Number.NaN, 10, 1)).toEqual([1, 1]);
  });
});

describe('pagesIn', () => {
  it('lists the pages of a range in order', () => {
    expect(pagesIn({ first: 9, last: 12 })).toEqual([9, 10, 11, 12]);
    expect(pagesIn({ first: 4, last: 4 })).toEqual([4]);
  });
});
