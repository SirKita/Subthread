// What a question about a PDF carries: which pages go as text, which as images, and what is
// left out to stay inside the limits. Pure decisions over per-page facts; nothing here touches
// pdf.js, so every rule is unit-tested.

/** The API accepts many images per request; we keep to 20 so a request stays predictable. */
export const MAX_IMAGES = 20;
/**
 * Estimated input tokens a request may carry. Haiku 5.5 input costs five times more once the
 * whole prompt passes 100,000 tokens; 90,000 leaves room for the estimate being rough, the
 * system prompt, follow-ups and web search results.
 */
export const TOKEN_CEILING = 90_000;

/** What planning needs to know about one page. */
export interface PageFacts {
  page: number;
  /** The page has a text layer worth sending. */
  hasText: boolean;
  /** Estimated tokens of the page's text (0 without a text layer). */
  textTokens: number;
  /** Tokens the page costs as an image. Only read for the current page and scanned pages. */
  imageTokens: number;
}

export interface PlannedPage {
  page: number;
  /** The page's text is sent. */
  text: boolean;
  /** The page is sent as an image. */
  image: boolean;
  /** The page has no text layer. */
  scanned: boolean;
  /** Scanned, but not sent: the request already carries as many images as allowed. */
  omitted: boolean;
}

export interface ContextPlan {
  /** The pages of the request in page order: one unbroken range around the current page. */
  pages: PlannedPage[];
  first: number;
  last: number;
  imageCount: number;
  /** Estimated input tokens: the base (the selection) plus page text and images. */
  estimatedTokens: number;
  /** Pages cut from the far ends to get under the ceiling. */
  droppedForCeiling: number;
}

export interface PlanLimits {
  /** Tokens that are sent whatever the pages: the selection. */
  baseTokens?: number;
  maxImages?: number;
  ceiling?: number;
}

/**
 * How far `page` is from the current one whenever something has to give. A page after the
 * current one counts as twice as far as a page before it: what a passage means is mostly
 * settled by what came earlier. Every rule in this file that prefers "nearer" pages uses this.
 */
export function pageDistance(current: number, page: number): number {
  return page <= current ? current - page : 2 * (page - current);
}

/**
 * The pages `first`..`last` from nearest to farthest (see pageDistance), the earlier page first
 * when two are equally far. Any leading part of this order is one unbroken range around the
 * current page, which is why pages are added in this order and dropped in the reverse of it.
 */
export function nearestFirst(current: number, first: number, last: number): number[] {
  const pages: number[] = [];
  for (let page = first; page <= last; page++) pages.push(page);
  return pages.sort((a, b) => pageDistance(current, a) - pageDistance(current, b) || a - b);
}

const wantsImage = (facts: PageFacts, current: number): boolean =>
  facts.page === current || !facts.hasText;

const tokensOf = (facts: PageFacts, current: number): number =>
  (facts.hasText ? facts.textTokens : 0) + (wantsImage(facts, current) ? facts.imageTokens : 0);

/**
 * Plan a request for the pages in `facts` (the window around `current`, which must be among
 * them).
 *
 * - The current page always goes as an image, and as text too when it has a text layer.
 * - Any other page goes as text when it has a text layer, otherwise as an image.
 * - At most `maxImages` images, nearest pages first. A scanned page beyond that stays in the
 *   plan marked `omitted`, so the model is told the page exists.
 * - Over the ceiling, whole pages are dropped from the far ends, farthest first. The current
 *   page is never dropped.
 *
 * "Nearest" and "farthest" are by pageDistance in both rules.
 */
export function planContext(
  current: number,
  facts: PageFacts[],
  limits: PlanLimits = {},
): ContextPlan {
  const { baseTokens = 0, maxImages = MAX_IMAGES, ceiling = TOKEN_CEILING } = limits;
  const sorted = [...facts].sort((a, b) => a.page - b.page);
  if (!sorted.some((f) => f.page === current)) {
    throw new Error('context plan: the current page is not among the candidate pages');
  }
  const distance = (page: number): number => pageDistance(current, page);

  const withImage = new Set(
    sorted
      .filter((f) => wantsImage(f, current))
      .sort((a, b) => distance(a.page) - distance(b.page) || a.page - b.page)
      .slice(0, Math.max(1, maxImages))
      .map((f) => f.page),
  );

  let pages = sorted.map((f) => {
    const planned: PlannedPage = {
      page: f.page,
      text: f.hasText,
      image: withImage.has(f.page),
      scanned: !f.hasText,
      omitted: !f.hasText && !withImage.has(f.page),
    };
    return {
      planned,
      cost: (planned.text ? f.textTokens : 0) + (planned.image ? f.imageTokens : 0),
    };
  });

  let total = baseTokens + pages.reduce((sum, p) => sum + p.cost, 0);
  let dropped = 0;
  while (total > ceiling && pages.length > 1) {
    const head = pages[0]!;
    const tail = pages[pages.length - 1]!;
    // The reverse of nearestFirst: on a tie the later page goes first.
    const dropTail =
      head.planned.page === current ||
      (tail.planned.page !== current && distance(tail.planned.page) >= distance(head.planned.page));
    const gone = dropTail ? tail : head;
    pages = dropTail ? pages.slice(0, -1) : pages.slice(1);
    total -= gone.cost;
    dropped++;
  }

  return {
    pages: pages.map((p) => p.planned),
    first: pages[0]!.planned.page,
    last: pages[pages.length - 1]!.planned.page,
    imageCount: pages.filter((p) => p.planned.image).length,
    estimatedTokens: total,
    droppedForCeiling: dropped,
  };
}

/** A running count of what the pages taken so far cost. */
export interface ContextBudget {
  /**
   * Count the page in if it still fits under the ceiling and the image limit. False means it
   * does not fit and nothing was counted. The current page always fits: it is never left out.
   */
  take(facts: PageFacts): boolean;
  readonly tokens: number;
  readonly images: number;
}

/**
 * For sending as much of a document as fits: hand pages to `take` in nearestFirst order and
 * stop at the first one that is refused. What was taken then needs no trimming, and no page
 * further out ever has to be looked at.
 */
export function contextBudget(current: number, limits: PlanLimits = {}): ContextBudget {
  const { baseTokens = 0, maxImages = MAX_IMAGES, ceiling = TOKEN_CEILING } = limits;
  let tokens = baseTokens;
  let images = 0;
  return {
    take(facts) {
      const cost = tokensOf(facts, current);
      const image = wantsImage(facts, current) ? 1 : 0;
      const fits = tokens + cost <= ceiling && images + image <= Math.max(1, maxImages);
      if (!fits && facts.page !== current) return false;
      tokens += cost;
      images += image;
      return true;
    },
    get tokens() {
      return tokens;
    },
    get images() {
      return images;
    },
  };
}
