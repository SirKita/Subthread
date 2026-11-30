// Puts together what a question about a PDF carries: decides the pages (page-window.ts,
// context-plan.ts), then fetches their text and renders the images. The pdf.js-touching parts
// come in through `ContextDeps`, so the whole flow runs in unit tests without a document.
import { planContext, wholeDocumentFits, type PageFacts, type PlanLimits } from './context-plan';
import type { PageImage } from './page-image';
import type { PageText } from './page-text';
import { textTokens } from './page-text';
import { pagesIn, pageWindow } from './page-window';

/** How much of the document goes with a question: a number of pages around it, or all of it. */
export type ContextStop = number | 'all';

/** The window used when the whole document was asked for but is too large. */
export const FALLBACK_PAGES = 20;

export interface ContextInput {
  /** File name of the document, as shown in the reader. */
  name: string;
  pageCount: number;
  /** The page the highlight is on. */
  currentPage: number;
  highlight: string;
  stop: ContextStop;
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

/** Everything the request builder needs, already fetched and rendered. */
export interface DocumentContextParts {
  name: string;
  pageCount: number;
  currentPage: number;
  highlight: string;
  /** The included pages in page order: one unbroken range. */
  pages: ContextPage[];
  first: number;
  last: number;
  /** The whole document was asked for but does not fit; a window was used instead. */
  fellBack: boolean;
  imageCount: number;
  /** Estimated input tokens of the context: highlight, page text and images. */
  estimatedTokens: number;
}

export async function assembleContext(
  input: ContextInput,
  deps: ContextDeps,
  limits: PlanLimits = {},
): Promise<DocumentContextParts> {
  const total = Math.max(1, Math.floor(input.pageCount) || 1);
  const current = Math.min(total, Math.max(1, Math.round(input.currentPage) || 1));
  const planLimits: PlanLimits = { ...limits, baseTokens: textTokens(input.highlight) };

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

  let facts: PageFacts[] | null = null;
  let fellBack = false;
  if (input.stop === 'all') {
    // Read on only while the document can still fit: a long book is given up after the pages
    // that fill the ceiling, not after all of them.
    const all: PageFacts[] = [];
    for (let page = 1; page <= total; page++) {
      all.push(await factsOf(page));
      if (!wholeDocumentFits(current, all, planLimits)) break;
    }
    if (all.length === total && wholeDocumentFits(current, all, planLimits)) facts = all;
    else fellBack = true;
  }
  if (!facts) {
    const size = input.stop === 'all' ? FALLBACK_PAGES : input.stop;
    facts = [];
    for (const page of pagesIn(pageWindow(current, total, size))) facts.push(await factsOf(page));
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
    highlight: input.highlight,
    pages,
    first: plan.first,
    last: plan.last,
    fellBack,
    imageCount: plan.imageCount,
    estimatedTokens: plan.estimatedTokens,
  };
}
