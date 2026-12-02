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
  type PageFacts,
  type PlanLimits,
} from './context-plan';
import { imageTokens, PAGE_IMAGE_LONG_EDGE, type PageImage } from './page-image';
import type { PageText } from './page-text';
import { textTokens } from './page-text';
import { pagesIn, pageWindow } from './page-window';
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
}

export async function assembleContext(
  input: ContextInput,
  deps: ContextDeps,
  limits: PlanLimits = {},
): Promise<DocumentContextParts> {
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

  const plan = planContext(current, facts, planLimits);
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
