// Which pages elsewhere in a document have to do with a selection: the words of the selection
// (and of the question) are looked up on every page and the pages are ranked. A small BM25, no
// dependency, no index kept: a question scores the pages it is asked about and forgets them.
// Pure functions; the page texts come from the caller.
import { pageDistance } from './context-plan';
import type { PageText } from './page-text';

/** Words shorter than this say too little to look for. */
export const MIN_TERM_CHARS = 3;
/** A highlight of at most this many words is also looked for as it stands. */
export const MAX_PHRASE_WORDS = 6;
/** BM25: how quickly more occurrences of a term stop adding to a page's score. */
export const BM25_K1 = 1.2;
/** BM25: how much a long page is held back for being long. */
export const BM25_B = 0.75;
/** A page that has the exact phrase gains this many times the weight of all query terms. */
export const PHRASE_BONUS = 2;

/**
 * Words that carry no topic. Small on purpose: document-frequency weighting already makes a
 * word that is on every page count for nothing, this list only keeps them out of the way.
 */
export const STOPWORDS: ReadonlySet<string> = new Set(
  (
    'the and for are but not you all any can had her was one our out has him his how its may ' +
    'new now see two way who did get use that with have this will your from they been were ' +
    'said each which their them then than what when where while why would could should there ' +
    'these those here also into over such only some more most other about after before between ' +
    'does doing done being both because through under again very just don doesn didn isn aren ' +
    'wasn weren won shall must might ' +
    'explain mean means meaning define tell say please'
  ).split(' '),
);

/** What is looked for on the pages. */
export interface RelatedQuery {
  /** Distinct lowercase words, stopwords and short words dropped. */
  terms: string[];
  /** The highlight as it stands (lowercase, one space between words), when it is short. */
  phrase: string | null;
}

/** The words of a text, lowercase. Anything that is not a letter or a digit separates words. */
export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

const isTerm = (word: string): boolean => word.length >= MIN_TERM_CHARS && !STOPWORDS.has(word);

/**
 * The query for a selection: terms from the highlighted text plus the question when there is
 * one. A region quotes nothing, so the caller passes null for it and the question stands
 * alone. A highlight of two to MAX_PHRASE_WORDS words also counts as an exact phrase (a single
 * word is already a term).
 */
export function relatedQuery(highlight: string | null, question?: string): RelatedQuery {
  const quoted = tokenize(highlight ?? '');
  const asked = tokenize(question ?? '');
  const terms = [...new Set([...quoted, ...asked].filter(isTerm))];
  const phrase =
    quoted.length >= 2 && quoted.length <= MAX_PHRASE_WORDS && quoted.some(isTerm)
      ? quoted.join(' ')
      : null;
  return { terms, phrase };
}

/**
 * A score for every page, in page order (index 0 is page 1); 0 for a page without a text layer
 * and for a page that has none of the terms.
 *
 *   score(p) = Σt idf(t) · tf(t,p)·(k1+1) / (tf(t,p) + k1·(1 − b + b·len(p)/avglen))
 *              + PHRASE_BONUS · [phrase in p] · Σt idf(t)
 *   idf(t)   = ln(1 + (N − df(t) + 0.5) / (df(t) + 0.5))
 *
 * N counts the pages that have text, df(t) those that contain t, len is a page's word count.
 */
export function scorePages(pages: readonly PageText[], query: RelatedQuery): number[] {
  const scores = pages.map(() => 0);
  if (query.terms.length === 0) return scores;
  const wanted = new Map(query.terms.map((term, index) => [term, index]));

  // One pass: how often each term is on each page, and how long each page is.
  const counts: Array<Uint32Array | null> = [];
  const lengths: number[] = [];
  const df = new Uint32Array(query.terms.length);
  let withText = 0;
  let totalLength = 0;
  for (const page of pages) {
    if (!page.hasText) {
      counts.push(null);
      lengths.push(0);
      continue;
    }
    const words = tokenize(page.text);
    const tf = new Uint32Array(query.terms.length);
    for (const word of words) {
      const index = wanted.get(word);
      if (index !== undefined) tf[index]!++;
    }
    tf.forEach((count, index) => {
      if (count > 0) df[index]!++;
    });
    counts.push(tf);
    lengths.push(words.length);
    withText++;
    totalLength += words.length;
  }
  if (withText === 0) return scores;

  const average = totalLength / withText || 1;
  const idf = Array.from(df, (n) => Math.log(1 + (withText - n + 0.5) / (n + 0.5)));
  const idfSum = idf.reduce((sum, value) => sum + value, 0);

  pages.forEach((page, at) => {
    const tf = counts[at];
    if (!tf) return;
    let score = 0;
    const norm = BM25_K1 * (1 - BM25_B + (BM25_B * lengths[at]!) / average);
    tf.forEach((count, index) => {
      if (count > 0) score += (idf[index]! * count * (BM25_K1 + 1)) / (count + norm);
    });
    if (score > 0 && query.phrase && hasPhrase(page.text, query.phrase)) {
      score += PHRASE_BONUS * idfSum;
    }
    scores[at] = score;
  });
  return scores;
}

/** Whether the words of `phrase` stand next to each other in `text`, in that order. */
export function hasPhrase(text: string, phrase: string): boolean {
  return ` ${tokenize(text).join(' ')} `.includes(` ${phrase} `);
}

/** How many pages from the start of a document go along whatever they say (title, contents). */
export const OPENING_PAGES = 2;

export interface RelatedChoice {
  /** The chosen pages, in page order. */
  pages: number[];
  /** Estimated tokens of their text. */
  tokens: number;
  /** Some page outside the nearby window has one of the terms. */
  matched: boolean;
}

/**
 * The pages from elsewhere that go with a question, within `share` tokens: first the opening
 * pages of the document, then the best-scoring pages. Pages of the nearby window
 * (`first`..`last`) are already in the request and are never chosen, nor are pages without
 * text. The first page that no longer fits ends the list. On equal scores the page nearer to
 * the one being read comes first (see pageDistance).
 */
export function chooseRelated(input: {
  current: number;
  /** The nearby window: these pages are already sent. */
  first: number;
  last: number;
  /** Estimated tokens of each page's text, in page order; 0 for a page without text. */
  tokens: readonly number[];
  /** From scorePages, in page order. */
  scores: readonly number[];
  /** Tokens the related pages may take. */
  share: number;
}): RelatedChoice {
  const { current, first, last, tokens, scores, share } = input;
  const outside = (page: number): boolean => page < first || page > last;
  const usable = (page: number): boolean => outside(page) && (tokens[page - 1] ?? 0) > 0;

  const opening: number[] = [];
  for (let page = 1; page <= Math.min(OPENING_PAGES, tokens.length); page++) {
    if (usable(page)) opening.push(page);
  }
  const ranked = scores
    .map((score, index) => ({ page: index + 1, score }))
    .filter(({ page, score }) => score > 0 && usable(page) && !opening.includes(page))
    .sort(
      (a, b) =>
        b.score - a.score ||
        pageDistance(current, a.page) - pageDistance(current, b.page) ||
        a.page - b.page,
    );

  const chosen: number[] = [];
  let used = 0;
  for (const page of [...opening, ...ranked.map((entry) => entry.page)]) {
    const cost = tokens[page - 1]!;
    if (used + cost > share) break;
    chosen.push(page);
    used += cost;
  }
  return { pages: chosen.sort((a, b) => a - b), tokens: used, matched: ranked.length > 0 };
}
