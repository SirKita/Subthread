// Puts together the pages a question about a PDF carries: decides them (page-window.ts,
// context-plan.ts), then fetches their text and renders the images. The pdf.js-touching parts
// come in through `ContextDeps`, so the whole flow runs in unit tests without a document.
//
// The result depends on the page being read and the settings only, never on what was selected
// on that page: a second question on the same page gets the very same pages, which is what lets
// the API read them from its prompt cache.
import {
  contextBudget,
  MAX_IMAGES,
  nearestFirst,
  planContext,
  TOKEN_CEILING,
  type ContextPlan,
  type PageFacts,
  type PlanLimits,
} from './context-plan';
import { imageTokens, PAGE_IMAGE_LONG_EDGE, type PageImage } from './page-image';
import type { PageText } from './page-text';
import { textTokens } from './page-text';
import { pagesIn, pageWindow } from './page-window';
import { chooseRelated, scorePages, type RelatedQuery } from './related';
import { MAX_HIGHLIGHT_CHARS } from './selection';

/** How much of the document goes with a question: a number of pages around it, or all of it. */
export type ContextStop = number | 'all';

/**
 * Tokens set aside for the selection whatever it is: the longest highlight, or the largest
 * region image. A fixed amount, not the real one, so that the pages chosen near the ceiling do
 * not change with the length of the highlight.
 */
export const SELECTION_RESERVE_TOKENS =
  textTokens('x'.repeat(MAX_HIGHLIGHT_CHARS)) +
  imageTokens(PAGE_IMAGE_LONG_EDGE, PAGE_IMAGE_LONG_EDGE);

export interface ContextInput {
  /** File name of the document, as shown in the reader. */
  name: string;
  pageCount: number;
  /** The page the selection is on. */
  currentPage: number;
  stop: ContextStop;
  /** Images the selection itself sends (a region's crop): they count toward the image limit. */
  selectionImages?: number;
}

/** How to get at the document. See `pdfContextDeps` in document-surface.ts for the real one. */
export interface ContextDeps {
  readText(page: number): Promise<PageText>;
  /** Tokens the page would cost as an image, without rendering it. */
  measureImage(page: number): Promise<{ tokens: number }>;
  renderImage(page: number): Promise<PageImage>;
}

export interface ContextPage {
  page: number;
  /** The page's text, when it is sent as text. */
  text?: string;
  /** The page as an image, when it is sent as one. */
  image?: PageImage;
  /** The page has no text layer. */
  scanned: boolean;
  /** Scanned and left out: the request already carries as many images as allowed. */
  omitted: boolean;
}

/** A page from elsewhere in the document that goes along because it mentions the selection. */
export interface RelatedPage {
  page: number;
  text: string;
}

/** The pages of a request, already fetched and rendered. */
export interface DocumentContextParts {
  name: string;
  pageCount: number;
  currentPage: number;
  /** The included pages in page order: one unbroken range. */
  pages: ContextPage[];
  first: number;
  last: number;
  /** The whole document was asked for and does not fit: `first`..`last` is what does. */
  partial: boolean;
  imageCount: number;
  /** Estimated input tokens: the reserve for the selection plus page text and images. */
  estimatedTokens: number;
  /**
   * Pages outside `first`..`last` that are sent as text after the document block, in page
   * order (see assembleRelatedContext). Absent for a window of pages and for a document that
   * fits.
   */
  related?: RelatedPage[];
}

/** Which pages a request carries and how, decided but not yet fetched. */
interface Decided {
  total: number;
  current: number;
  plan: ContextPlan;
  partial: boolean;
  readText(page: number): Promise<PageText>;
}

async function decide(
  input: ContextInput,
  deps: ContextDeps,
  limits: PlanLimits,
): Promise<Decided> {
  const total = Math.max(1, Math.floor(input.pageCount) || 1);
  const current = Math.min(total, Math.max(1, Math.round(input.currentPage) || 1));
  const planLimits: PlanLimits = {
    ...limits,
    baseTokens: limits.baseTokens ?? SELECTION_RESERVE_TOKENS,
    maxImages: (limits.maxImages ?? MAX_IMAGES) - Math.max(0, input.selectionImages ?? 0),
  };

  // Each page's text is read at most once per request, whatever asks for it.
  const texts = new Map<number, Promise<PageText>>();
  const readText = (page: number): Promise<PageText> => {
    let pending = texts.get(page);
    if (!pending) texts.set(page, (pending = deps.readText(page)));
    return pending;
  };
  const factsOf = async (page: number): Promise<PageFacts> => {
    const { text, hasText } = await readText(page);
    // Only a page that goes as an image needs measuring.
    const asImage = page === current || !hasText;
    return {
      page,
      hasText,
      textTokens: hasText ? textTokens(text) : 0,
      imageTokens: asImage ? (await deps.measureImage(page)).tokens : 0,
    };
  };

  const facts: PageFacts[] = [];
  let partial = false;
  if (input.stop === 'all') {
    // As much of the document as fits, read outward from the current page. The first page
    // that does not fit ends it: a long book costs the pages that are sent plus one, never
    // the whole text.
    const budget = contextBudget(current, planLimits);
    for (const page of nearestFirst(current, 1, total)) {
      const next = await factsOf(page);
      if (!budget.take(next)) {
        partial = true;
        break;
      }
      facts.push(next);
    }
  } else {
    for (const page of pagesIn(pageWindow(current, total, input.stop))) {
      facts.push(await factsOf(page));
    }
  }

  return { total, current, plan: planContext(current, facts, planLimits), partial, readText };
}

async function fetchPages(
  decided: Decided,
  input: ContextInput,
  deps: ContextDeps,
): Promise<DocumentContextParts> {
  const { plan, total, current, partial, readText } = decided;
  const pages: ContextPage[] = [];
  for (const planned of plan.pages) {
    const page: ContextPage = {
      page: planned.page,
      scanned: planned.scanned,
      omitted: planned.omitted,
    };
    if (planned.text) page.text = (await readText(planned.page)).text;
    if (planned.image) page.image = await deps.renderImage(planned.page);
    pages.push(page);
  }

  return {
    name: input.name,
    pageCount: total,
    currentPage: current,
    pages,
    first: plan.first,
    last: plan.last,
    partial,
    imageCount: plan.imageCount,
    estimatedTokens: plan.estimatedTokens,
  };
}

export async function assembleContext(
  input: ContextInput,
  deps: ContextDeps,
  limits: PlanLimits = {},
): Promise<DocumentContextParts> {
  return fetchPages(await decide(input, deps, limits), input, deps);
}

/** With related pages, the nearby window keeps this share of the ceiling; they get the rest. */
export const NEARBY_SHARE = 0.65;

/**
 * "Whole document" with the full text at hand (`texts`, every page in page order). A document
 * that fits is sent whole, exactly as assembleContext sends it. One that does not is split:
 *
 * - the nearby window, chosen as before but under NEARBY_SHARE of the ceiling;
 * - related pages for the rest: the opening pages of the document, then the pages elsewhere
 *   that score highest for `query` (related.ts), as text.
 *
 * When nothing elsewhere matches (or there is nothing to look for), the share goes back to the
 * nearby window, less what the opening pages take.
 *
 * The nearby window depends on the page and the settings only, so two questions that both find
 * related pages send the same document block and the second reads it from the prompt cache.
 */
export async function assembleRelatedContext(
  input: ContextInput,
  deps: Pick<ContextDeps, 'measureImage' | 'renderImage'>,
  texts: readonly PageText[],
  query: RelatedQuery,
  limits: PlanLimits = {},
): Promise<DocumentContextParts> {
  const measured = new Map<number, Promise<{ tokens: number }>>();
  const own: ContextDeps = {
    readText: async (page) => texts[page - 1] ?? { text: '', hasText: false },
    // The window is decided up to three times: a page is measured once.
    measureImage(page) {
      let pending = measured.get(page);
      if (!pending) measured.set(page, (pending = deps.measureImage(page)));
      return pending;
    },
    renderImage: deps.renderImage,
  };
  const whole = await decide(input, own, limits);
  if (!whole.partial) return fetchPages(whole, input, own);

  const ceiling = limits.ceiling ?? TOKEN_CEILING;
  const nearbyCeiling = Math.floor(ceiling * NEARBY_SHARE);
  let nearby = await decide(input, own, { ...limits, ceiling: nearbyCeiling });
  const tokens = texts.map((page) => (page.hasText ? textTokens(page.text) : 0));
  let chosen = chooseRelated({
    current: nearby.current,
    first: nearby.plan.first,
    last: nearby.plan.last,
    tokens,
    scores: scorePages(texts, query),
    share: ceiling - nearbyCeiling,
  });
  if (!chosen.matched) {
    // Nothing elsewhere mentions the selection: the nearby window takes the share back, less
    // what the opening pages need. Opening pages it now reaches are part of it.
    const outside = async (reserved: number): Promise<number[]> => {
      nearby = await decide(input, own, { ...limits, ceiling: ceiling - reserved });
      const { first, last } = nearby.plan;
      return chosen.pages.filter((page) => page < first || page > last);
    };
    const cost = (pages: number[]): number =>
      pages.reduce((sum, page) => sum + tokens[page - 1]!, 0);
    let pages = await outside(chosen.tokens);
    // The larger window reached an opening page: what was set aside for it is free again.
    if (pages.length < chosen.pages.length) pages = await outside(cost(pages));
    chosen = { pages, tokens: cost(pages), matched: false };
  }

  const parts = await fetchPages(nearby, input, own);
  return {
    ...parts,
    estimatedTokens: parts.estimatedTokens + chosen.tokens,
    related: chosen.pages.map((page) => ({ page, text: texts[page - 1]!.text })),
  };
}
