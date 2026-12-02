import { describe, expect, it, vi } from 'vitest';
import { TOKEN_CEILING } from './context-plan';
import {
  assembleContext,
  SELECTION_RESERVE_TOKENS,
  type ContextDeps,
  type ContextInput,
} from './document-context';
import type { PageImage } from './page-image';

const IMAGE_TOKENS = 2240;

/**
 * A fake document: `chars` characters of text per page, except pages in `scanned`, which have
 * no text layer. Every dependency call is recorded.
 */
function fakeDocument(pageCount: number, chars = 700, scanned: number[] = []) {
  const image = (page: number): PageImage => ({
    page,
    mediaType: 'image/webp',
    data: `image-of-page-${page}`,
    width: 1108,
    height: 1568,
    tokens: IMAGE_TOKENS,
  });
  const deps = {
    readText: vi.fn(async (page: number) =>
      scanned.includes(page)
        ? { text: '', hasText: false }
        : { text: `p${page} `.padEnd(chars, 'x'), hasText: true },
    ),
    measureImage: vi.fn(async () => ({ tokens: IMAGE_TOKENS })),
    renderImage: vi.fn(async (page: number) => image(page)),
  } satisfies ContextDeps;
  const input = (currentPage: number, stop: ContextInput['stop']): ContextInput => ({
    name: 'paper.pdf',
    pageCount,
    currentPage,
    stop,
  });
  return { deps, input };
}

const numbers = (pages: Array<{ page: number }>): number[] => pages.map((p) => p.page);
const calls = (mock: { mock: { calls: unknown[][] } }): number[] =>
  mock.mock.calls.map((call) => call[0] as number);

describe('assembleContext: a window of pages', () => {
  it('5 pages: three before, one after, the current page as image and text', async () => {
    const { deps, input } = fakeDocument(68);
    const parts = await assembleContext(input(14, 5), deps);

    expect(numbers(parts.pages)).toEqual([11, 12, 13, 14, 15]);
    expect([parts.first, parts.last, parts.currentPage, parts.pageCount]).toEqual([11, 15, 14, 68]);
    expect(parts.name).toBe('paper.pdf');
    expect(parts.partial).toBe(false);

    const current = parts.pages.find((p) => p.page === 14)!;
    expect(current.image?.data).toBe('image-of-page-14');
    expect(current.text?.startsWith('p14 ')).toBe(true);
    for (const other of parts.pages.filter((p) => p.page !== 14)) {
      expect(other.image).toBeUndefined();
      expect(other.text?.startsWith(`p${other.page} `)).toBe(true);
      expect(other).toMatchObject({ scanned: false, omitted: false });
    }
    expect(parts.imageCount).toBe(1);
  });

  it('touches only the pages of the window, each text once, and renders one image', async () => {
    const { deps, input } = fakeDocument(68);
    await assembleContext(input(14, 5), deps);
    expect(calls(deps.readText)).toEqual([11, 12, 13, 14, 15]);
    expect(calls(deps.measureImage)).toEqual([14]);
    expect(calls(deps.renderImage)).toEqual([14]);
  });

  it('1 page: the current page alone', async () => {
    const { deps, input } = fakeDocument(68);
    const parts = await assembleContext(input(14, 1), deps);
    expect(numbers(parts.pages)).toEqual([14]);
    expect(calls(deps.readText)).toEqual([14]);
  });

  it('sends a scanned page of the window as an image, without text', async () => {
    const { deps, input } = fakeDocument(68, 700, [13]);
    const parts = await assembleContext(input(14, 5), deps);
    const scan = parts.pages.find((p) => p.page === 13)!;
    expect(scan).toMatchObject({ scanned: true, omitted: false });
    expect(scan.text).toBeUndefined();
    expect(scan.image?.data).toBe('image-of-page-13');
    expect(parts.imageCount).toBe(2);
    expect(calls(deps.renderImage)).toEqual([13, 14]);
  });

  it('sends a scanned current page as an image only', async () => {
    const { deps, input } = fakeDocument(10, 700, [4]);
    const parts = await assembleContext(input(4, 3), deps);
    const current = parts.pages.find((p) => p.page === 4)!;
    expect(current.text).toBeUndefined();
    expect(current.image).toBeDefined();
    expect(current.scanned).toBe(true);
  });

  it('estimates tokens as the selection reserve plus page text plus images', async () => {
    const { deps, input } = fakeDocument(68, 700);
    const parts = await assembleContext(input(14, 3), deps);
    // The longest highlight (4,000 characters) plus the largest region image (1568 x 1568).
    expect(SELECTION_RESERVE_TOKENS).toBe(1143 + 3136);
    // Three pages of 700 characters: 200 tokens each.
    expect(parts.estimatedTokens).toBe(SELECTION_RESERVE_TOKENS + 3 * 200 + IMAGE_TOKENS);
  });

  it('trims the window from the far ends when it is over the ceiling', async () => {
    const { deps, input } = fakeDocument(68, 35_000); // 10,000 tokens a page
    const parts = await assembleContext(input(30, 20), deps);
    expect(parts.estimatedTokens).toBeLessThanOrEqual(TOKEN_CEILING);
    // Eight pages fit: five before and two after, a page after counting twice as far.
    expect(numbers(parts.pages)).toEqual([25, 26, 27, 28, 29, 30, 31, 32]);
    expect(parts.partial).toBe(false);
  });

  it('uses the whole document when it has fewer pages than the window', async () => {
    const { deps, input } = fakeDocument(3);
    const parts = await assembleContext(input(2, 20), deps);
    expect(numbers(parts.pages)).toEqual([1, 2, 3]);
  });

  it('clamps a current page outside the document', async () => {
    const { deps, input } = fakeDocument(5);
    expect((await assembleContext(input(99, 1), deps)).currentPage).toBe(5);
  });
});

describe('assembleContext: whole document', () => {
  it('sends every page when the full text fits', async () => {
    const { deps, input } = fakeDocument(40, 3500); // 40,000 tokens
    const parts = await assembleContext(input(14, 'all'), deps);
    expect(numbers(parts.pages)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(parts.partial).toBe(false);
    expect([parts.first, parts.last]).toEqual([1, 40]);
    expect(calls(deps.readText)).toHaveLength(40);
    expect(calls(deps.renderImage)).toEqual([14]);
  });

  it('too large: sends as many pages as fit, nearest first, a page after counting twice', async () => {
    const { deps, input } = fakeDocument(500, 3500); // 1,000 tokens a page
    const parts = await assembleContext(input(200, 'all'), deps);
    // 90,000 less the selection reserve and the page image leaves room for 83 pages:
    // 55 before the current page and 27 after it.
    expect(parts.partial).toBe(true);
    expect([parts.first, parts.last]).toEqual([145, 227]);
    expect(numbers(parts.pages)).toEqual(Array.from({ length: 83 }, (_, i) => 145 + i));
    expect(parts.estimatedTokens).toBeLessThanOrEqual(TOKEN_CEILING);
    expect(parts.estimatedTokens).toBe(SELECTION_RESERVE_TOKENS + 83 * 1000 + IMAGE_TOKENS);
  });

  it('reads outward from the current page and stops at the first page that does not fit', async () => {
    const { deps, input } = fakeDocument(500, 3500);
    await assembleContext(input(200, 'all'), deps);
    const read = calls(deps.readText);
    // The 83 pages that are sent and the one that was refused: never the whole document.
    expect(read).toHaveLength(84);
    expect(read.slice(0, 7)).toEqual([200, 199, 198, 201, 197, 196, 202]);
    expect(read.at(-1)).toBe(144);
    expect(Math.min(...read)).toBe(144);
    expect(Math.max(...read)).toBe(227);
    expect(calls(deps.renderImage)).toEqual([200]);
  });

  it('at the start of a long document the pages come from after the current page', async () => {
    const { deps, input } = fakeDocument(500, 3500);
    const parts = await assembleContext(input(2, 'all'), deps);
    expect(parts.partial).toBe(true);
    expect([parts.first, parts.last]).toEqual([1, 83]);
  });

  it('stops at the image limit too: a long scanned document sends its 20 nearest pages', async () => {
    const scanned = Array.from({ length: 30 }, (_, i) => i + 1);
    const { deps, input } = fakeDocument(30, 0, scanned);
    const parts = await assembleContext(input(15, 'all'), deps);
    expect(parts.partial).toBe(true);
    expect(parts.imageCount).toBe(20);
    expect(parts.pages.filter((p) => p.omitted)).toHaveLength(0);
    expect(numbers(parts.pages)).toEqual(Array.from({ length: 20 }, (_, i) => 2 + i));
    // 20 images, and the page that would have been the 21st.
    expect(calls(deps.readText)).toHaveLength(21);
  });

  it('an image of the selection itself takes one of the 20 image places', async () => {
    const scanned = Array.from({ length: 30 }, (_, i) => i + 1);
    const { deps, input } = fakeDocument(30, 0, scanned);
    const parts = await assembleContext({ ...input(15, 'all'), selectionImages: 1 }, deps);
    expect(parts.imageCount).toBe(19);
    expect(numbers(parts.pages)).toEqual(Array.from({ length: 19 }, (_, i) => 3 + i));
    const windowed = await assembleContext({ ...input(15, 20), selectionImages: 1 }, deps);
    expect(windowed.imageCount).toBe(19);
    expect(windowed.pages.filter((p) => p.omitted)).toHaveLength(1);
  });

  it('allows a short scanned document that stays within 20 images', async () => {
    const scanned = Array.from({ length: 12 }, (_, i) => i + 1);
    const { deps, input } = fakeDocument(12, 0, scanned);
    const parts = await assembleContext(input(3, 'all'), deps);
    expect(parts.partial).toBe(false);
    expect(parts.imageCount).toBe(12);
  });

  it('a short but dense document is cut to what fits', async () => {
    const { deps, input } = fakeDocument(15, 35_000); // 10,000 tokens a page, 150,000 in all
    const parts = await assembleContext(input(8, 'all'), deps);
    expect(parts.partial).toBe(true);
    expect(parts.estimatedTokens).toBeLessThanOrEqual(TOKEN_CEILING);
    expect(numbers(parts.pages)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('reads each page text once', async () => {
    const { deps, input } = fakeDocument(500, 3500);
    await assembleContext(input(30, 'all'), deps);
    const read = calls(deps.readText);
    expect(new Set(read).size).toBe(read.length);
  });

  it('gives the same pages whatever is selected on the page: nothing of it is an input', async () => {
    const first = fakeDocument(500, 3500);
    const second = fakeDocument(500, 3500);
    const a = await assembleContext(first.input(200, 'all'), first.deps);
    const b = await assembleContext(second.input(200, 'all'), second.deps);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
