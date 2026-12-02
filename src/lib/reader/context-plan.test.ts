import { describe, expect, it } from 'vitest';
import {
  MAX_IMAGES,
  planContext,
  TOKEN_CEILING,
  contextBudget,
  nearestFirst,
  pageDistance,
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
    // A page after the current one counts twice as far: 13 before and 6 after make the 20.
    expect(sent).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
    expect(omitted).toEqual([1, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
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
    // Farthest first, a page after counting twice: what stays is five before and two after.
    expect(numbers(plan.pages)).toEqual([9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('drops in exact order of distance, a page after counting twice, the later first on a tie', () => {
    const order: number[][] = [];
    for (let ceiling = 7 * 1000 + IMAGE; ceiling >= IMAGE + 1000; ceiling -= 1000) {
      order.push(numbers(planContext(4, pages(1, 7, 1000), { ceiling }).pages));
    }
    expect(order).toEqual([
      [1, 2, 3, 4, 5, 6, 7],
      [1, 2, 3, 4, 5, 6], // 7 counts as 6 away
      [1, 2, 3, 4, 5], // 6 counts as 4 away, page 1 is only 3 away
      [2, 3, 4, 5],
      [2, 3, 4], // 2 and 5 both count as 2 away: the later page goes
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

  it('counts the base (the selection) against the ceiling', () => {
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
    // Dropped: 5 (counts as 4 away), then 4, which ties with 1 and is the later page.
    expect(numbers(plan.pages)).toEqual([1, 2, 3]);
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

describe('pageDistance and nearestFirst', () => {
  it('a page after the current one counts as twice as far as a page before it', () => {
    expect([10, 9, 8, 7].map((page) => pageDistance(10, page))).toEqual([0, 1, 2, 3]);
    expect([11, 12, 13].map((page) => pageDistance(10, page))).toEqual([2, 4, 6]);
  });

  it('orders pages outward, two before for each one after, the earlier first on a tie', () => {
    expect(nearestFirst(10, 1, 20).slice(0, 10)).toEqual([10, 9, 8, 11, 7, 6, 12, 5, 4, 13]);
  });

  it('goes on with the side that is left at an edge of the document', () => {
    expect(nearestFirst(2, 1, 6)).toEqual([2, 1, 3, 4, 5, 6]);
    expect(nearestFirst(6, 1, 6)).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it('every leading part of the order is one unbroken range around the current page', () => {
    const order = nearestFirst(14, 1, 40);
    for (let count = 1; count <= order.length; count++) {
      const taken = order.slice(0, count).sort((a, b) => a - b);
      expect(taken.at(-1)! - taken[0]! + 1).toBe(count);
      expect(taken).toContain(14);
    }
  });

  it('the ceiling drops pages in exactly the reverse of that order', () => {
    const order = nearestFirst(8, 1, 15);
    for (let keep = 15; keep >= 1; keep--) {
      const plan = planContext(8, pages(1, 15, 1000), { ceiling: keep * 1000 + IMAGE });
      expect(numbers(plan.pages)).toEqual(order.slice(0, keep).sort((a, b) => a - b));
    }
  });
});

describe('contextBudget: taking pages while they fit', () => {
  it('takes pages until the ceiling would be passed, and counts nothing for a refusal', () => {
    const budget = contextBudget(3, { ceiling: 2 * 1000 + IMAGE });
    const [p1, p2, p3] = pages(1, 3, 1000);
    expect(budget.take(p3!)).toBe(true); // the current page: text and image
    expect(budget.take(p2!)).toBe(true);
    expect(budget.take(p1!)).toBe(false);
    expect(budget.tokens).toBe(2 * 1000 + IMAGE);
    expect(budget.images).toBe(1);
  });

  it('counts the base and the image limit', () => {
    const scanned = pages(1, 5, 0, [1, 2, 3, 4, 5]);
    const budget = contextBudget(3, { baseTokens: 500, maxImages: 3, ceiling: 1_000_000 });
    expect(scanned.slice(2).map((facts) => budget.take(facts))).toEqual([true, true, true]);
    expect(budget.take(scanned[1]!)).toBe(false); // a fourth image
    expect(budget.images).toBe(3);
    expect(budget.tokens).toBe(500 + 3 * IMAGE);
  });

  it('a text page costs its text only, a scanned page its image only', () => {
    const budget = contextBudget(1, { ceiling: 1_000_000 });
    const [current, text, scan] = pages(1, 3, 700, [3]);
    budget.take(current!);
    budget.take(text!);
    budget.take(scan!);
    expect(budget.tokens).toBe(700 + IMAGE + 700 + IMAGE);
    expect(budget.images).toBe(2);
  });

  it('always takes the current page, even when it alone is over the ceiling', () => {
    const budget = contextBudget(1, { ceiling: 100 });
    expect(budget.take(pages(1, 1, 5000)[0]!)).toBe(true);
    expect(budget.take(pages(2, 2, 1)[0]!)).toBe(false);
  });

  it('what it takes in nearestFirst order is what planContext keeps', () => {
    const facts = pages(1, 30, 3000);
    const limits = { ceiling: 40_000 };
    const budget = contextBudget(12, limits);
    const taken: number[] = [];
    for (const page of nearestFirst(12, 1, 30)) {
      if (!budget.take(facts[page - 1]!)) break;
      taken.push(page);
    }
    expect(taken.sort((a, b) => a - b)).toEqual(numbers(planContext(12, facts, limits).pages));
  });
});
