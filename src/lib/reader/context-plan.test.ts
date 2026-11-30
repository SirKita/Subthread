import { describe, expect, it } from 'vitest';
import {
  MAX_IMAGES,
  planContext,
  TOKEN_CEILING,
  wholeDocumentFits,
  type PageFacts,
  type PlannedPage,
} from './context-plan';

const IMAGE = 2240; // an A4 page at long edge 1568

/** Text pages `first`..`last` with `textTokens` each; `scanned` lists pages without text. */
function pages(first: number, last: number, textTokens = 800, scanned: number[] = []): PageFacts[] {
  const out: PageFacts[] = [];
  for (let page = first; page <= last; page++) {
    const hasText = !scanned.includes(page);
    out.push({ page, hasText, textTokens: hasText ? textTokens : 0, imageTokens: IMAGE });
  }
  return out;
}

const numbers = (planned: PlannedPage[]): number[] => planned.map((p) => p.page);
const of = (planned: PlannedPage[], page: number): PlannedPage =>
  planned.find((p) => p.page === page)!;

describe('limits', () => {
  it('are 20 images and 90,000 estimated tokens', () => {
    expect(MAX_IMAGES).toBe(20);
    expect(TOKEN_CEILING).toBe(90_000);
  });
});

describe('planContext: what each page is sent as', () => {
  it('sends the current page as image and text, the others as text', () => {
    const plan = planContext(14, pages(12, 15));
    expect(plan.pages).toEqual([
      { page: 12, text: true, image: false, scanned: false, omitted: false },
      { page: 13, text: true, image: false, scanned: false, omitted: false },
      { page: 14, text: true, image: true, scanned: false, omitted: false },
      { page: 15, text: true, image: false, scanned: false, omitted: false },
    ]);
    expect([plan.first, plan.last, plan.imageCount]).toEqual([12, 15, 1]);
  });

  it('sends a scanned current page as an image only', () => {
    const plan = planContext(14, pages(13, 15, 800, [14]));
    expect(of(plan.pages, 14)).toEqual({
      page: 14,
      text: false,
      image: true,
      scanned: true,
      omitted: false,
    });
  });

  it('sends a scanned context page as an image instead of text', () => {
    const plan = planContext(14, pages(12, 15, 800, [13]));
    expect(of(plan.pages, 13)).toEqual({
      page: 13,
      text: false,
      image: true,
      scanned: true,
      omitted: false,
    });
    expect(plan.imageCount).toBe(2);
  });

  it('estimates tokens as base plus page text plus image tokens', () => {
    const plan = planContext(14, pages(12, 15, 800, [13]), { baseTokens: 50 });
    // Text of 12, 14, 15; images of 13 and 14.
    expect(plan.estimatedTokens).toBe(50 + 3 * 800 + 2 * IMAGE);
    expect(plan.droppedForCeiling).toBe(0);
  });

  it('needs the current page among the candidates', () => {
    expect(() => planContext(40, pages(12, 15))).toThrow(/current page/);
  });
});

describe('planContext: at most 20 images, nearest pages first', () => {
  it('keeps the 20 nearest images and lists the rest as omitted', () => {
    // 30 scanned pages, current in the middle: 1 current + 19 others fit.
    const all = pages(
      1,
      30,
      0,
      Array.from({ length: 30 }, (_, i) => i + 1),
    );
    const plan = planContext(15, all, { ceiling: Number.MAX_SAFE_INTEGER });
    const sent = plan.pages.filter((p) => p.image).map((p) => p.page);
    const omitted = plan.pages.filter((p) => p.omitted).map((p) => p.page);

    expect(plan.imageCount).toBe(20);
    // Distances 0..9 on both sides is 19 pages (6..24); the 20th is the nearer-first tie at
    // distance 10, which goes to the earlier page.
    expect(sent).toEqual([
      5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
    ]);
    expect(omitted).toEqual([1, 2, 3, 4, 25, 26, 27, 28, 29, 30]);
    // Omitted pages stay in the plan, so the model is told they exist.
    expect(numbers(plan.pages)).toHaveLength(30);
    expect(of(plan.pages, 30)).toEqual({
      page: 30,
      text: false,
      image: false,
      scanned: true,
      omitted: true,
    });
  });

  it('counts the current page image toward the limit even when it has text', () => {
    const scanned = Array.from({ length: 25 }, (_, i) => i + 2); // pages 2..26
    const plan = planContext(1, pages(1, 26, 500, scanned), { ceiling: Number.MAX_SAFE_INTEGER });
    expect(plan.imageCount).toBe(20);
    expect(of(plan.pages, 1).image).toBe(true);
    expect(plan.pages.filter((p) => p.image).map((p) => p.page)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });

  it('omitted pages cost nothing', () => {
    const all = pages(
      1,
      30,
      0,
      Array.from({ length: 30 }, (_, i) => i + 1),
    );
    expect(planContext(15, all, { ceiling: Number.MAX_SAFE_INTEGER }).estimatedTokens).toBe(
      20 * IMAGE,
    );
  });

  it('text pages are never omitted by the image limit', () => {
    const plan = planContext(10, pages(1, 20, 100, [2, 4, 6]), { maxImages: 2 });
    expect(plan.pages.filter((p) => p.text)).toHaveLength(17);
    // Current page 10 and the nearest scanned page (6) get the two image slots.
    expect(plan.pages.filter((p) => p.image).map((p) => p.page)).toEqual([6, 10]);
    expect(plan.pages.filter((p) => p.omitted).map((p) => p.page)).toEqual([2, 4]);
  });
});

describe('planContext: the token ceiling', () => {
  it('keeps everything when it fits', () => {
    const plan = planContext(14, pages(1, 20, 800));
    expect(numbers(plan.pages)).toHaveLength(20);
    expect(plan.estimatedTokens).toBe(20 * 800 + IMAGE);
  });

  it('drops the farthest pages first until the request fits', () => {
    // 20 pages of 10,000 tokens: 200,000 + image. Ceiling 90,000 leaves room for 8 pages.
    const plan = planContext(14, pages(1, 20, 10_000));
    expect(plan.estimatedTokens).toBeLessThanOrEqual(TOKEN_CEILING);
    expect(plan.estimatedTokens).toBe(8 * 10_000 + IMAGE);
    expect(plan.droppedForCeiling).toBe(12);
    // Farthest first: pages 1..7 (distance 13..7) go before anything after the current page;
    // from distance 6 on, both sides shrink, the later page first on a tie.
    expect(numbers(plan.pages)).toEqual([10, 11, 12, 13, 14, 15, 16, 17]);
  });

  it('drops in exact order of distance, the later page first on a tie', () => {
    const order: number[][] = [];
    for (let ceiling = 7 * 1000 + IMAGE; ceiling >= IMAGE + 1000; ceiling -= 1000) {
      order.push(numbers(planContext(4, pages(1, 7, 1000), { ceiling }).pages));
    }
    expect(order).toEqual([
      [1, 2, 3, 4, 5, 6, 7],
      [1, 2, 3, 4, 5, 6], // 1 and 7 are both 3 away: the later page goes
      [2, 3, 4, 5, 6],
      [2, 3, 4, 5],
      [3, 4, 5],
      [3, 4],
      [4],
    ]);
  });

  it('never drops the current page, even when it alone is over the ceiling', () => {
    const plan = planContext(3, pages(1, 5, 200_000));
    expect(numbers(plan.pages)).toEqual([3]);
    expect(plan.estimatedTokens).toBe(200_000 + IMAGE);
    expect(of(plan.pages, 3)).toMatchObject({ text: true, image: true });
  });

  it('keeps the current page when it sits at the start or the end of the window', () => {
    expect(numbers(planContext(1, pages(1, 6, 40_000)).pages)).toEqual([1, 2]);
    expect(numbers(planContext(6, pages(1, 6, 40_000)).pages)).toEqual([5, 6]);
  });

  it('counts the base (highlight and question) against the ceiling', () => {
    const without = planContext(3, pages(1, 5, 1000), { ceiling: 5 * 1000 + IMAGE });
    const withBase = planContext(3, pages(1, 5, 1000), {
      ceiling: 5 * 1000 + IMAGE,
      baseTokens: 1,
    });
    expect(numbers(without.pages)).toEqual([1, 2, 3, 4, 5]);
    expect(numbers(withBase.pages)).toEqual([1, 2, 3, 4]);
  });

  it('counts scanned pages by their image tokens', () => {
    // Four scanned neighbours at 2,240 each plus the current page image.
    const plan = planContext(3, pages(1, 5, 0, [1, 2, 4, 5]), { ceiling: 3 * IMAGE + 500 });
    expect(numbers(plan.pages)).toEqual([2, 3, 4]);
    expect(plan.imageCount).toBe(3);
  });

  it('stays one unbroken range around the current page', () => {
    for (const current of [1, 5, 9, 14, 20]) {
      const plan = planContext(current, pages(1, 20, 9000));
      const list = numbers(plan.pages);
      expect(list).toEqual(Array.from({ length: list.length }, (_, i) => plan.first + i));
      expect(list).toContain(current);
    }
  });
});

describe('wholeDocumentFits', () => {
  it('allows a document whose full text and images fit', () => {
    expect(wholeDocumentFits(14, pages(1, 68, 1000))).toBe(true); // 68,000 + one image
    expect(wholeDocumentFits(3, pages(1, 10, 500, [5, 6]))).toBe(true);
  });

  it('refuses a document whose text passes the ceiling', () => {
    expect(wholeDocumentFits(14, pages(1, 120, 800))).toBe(false); // 96,000
    expect(wholeDocumentFits(14, pages(1, 109, 800))).toBe(true); // 87,200 + 2,240
    expect(wholeDocumentFits(14, pages(1, 110, 800))).toBe(false); // 88,000 + 2,240 = 90,240
  });

  it('refuses a document that needs more than 20 images', () => {
    const scanned = (count: number) => Array.from({ length: count }, (_, i) => i + 2);
    // The current page (1, with text) is one image; 19 scanned pages make 20: allowed.
    expect(wholeDocumentFits(1, pages(1, 30, 100, scanned(19)))).toBe(true);
    expect(wholeDocumentFits(1, pages(1, 30, 100, scanned(20)))).toBe(false);
  });

  it('counts a scanned current page once', () => {
    const scanned = Array.from({ length: 20 }, (_, i) => i + 1); // pages 1..20 all scanned
    expect(wholeDocumentFits(5, pages(1, 20, 0, scanned), { ceiling: 1_000_000 })).toBe(true);
    expect(wholeDocumentFits(5, pages(1, 21, 0, [...scanned, 21]), { ceiling: 1_000_000 })).toBe(
      false,
    );
  });

  it('includes image tokens and the base in the total', () => {
    const tight = { ceiling: 10 * 1000 + IMAGE };
    expect(wholeDocumentFits(1, pages(1, 10, 1000), tight)).toBe(true);
    expect(wholeDocumentFits(1, pages(1, 10, 1000), { ...tight, baseTokens: 1 })).toBe(false);
  });

  it('a prefix that does not fit settles the answer for the whole document', () => {
    const all = pages(1, 500, 800);
    expect(wholeDocumentFits(14, all.slice(0, 120))).toBe(false);
    expect(wholeDocumentFits(14, all)).toBe(false);
  });
});
