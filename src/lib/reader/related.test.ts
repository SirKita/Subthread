import { describe, expect, it } from 'vitest';
import type { PageText } from './page-text';
import {
  BM25_K1,
  chooseRelated,
  hasPhrase,
  MAX_PHRASE_WORDS,
  PHRASE_BONUS,
  relatedQuery,
  scorePages,
  STOPWORDS,
  tokenize,
} from './related';

const page = (text: string): PageText => ({ text, hasText: true });
const scan: PageText = { text: '', hasText: false };
/** `count` words that mean nothing to any query in these tests. */
const filler = (count: number): string => Array.from({ length: count }, () => 'lorem').join(' ');

describe('tokenize', () => {
  it('lowercases and splits at everything that is not a letter or a digit', () => {
    expect(tokenize('Scaled Dot-Product attention, §3.2: O(n)?')).toEqual([
      'scaled',
      'dot',
      'product',
      'attention',
      '3',
      '2',
      'o',
      'n',
    ]);
  });

  it('keeps letters of other alphabets and digits', () => {
    expect(tokenize('Übergröße 42 naïve 日本語')).toEqual(['übergröße', '42', 'naïve', '日本語']);
  });

  it('has nothing for an empty text', () => {
    expect(tokenize('')).toEqual([]);
    expect(tokenize(' \n — ')).toEqual([]);
  });
});

describe('relatedQuery', () => {
  it('takes the words of the highlight, without stopwords and words under 3 characters', () => {
    expect(relatedQuery('The attention of an LSTM is in the decoder').terms).toEqual([
      'attention',
      'lstm',
      'decoder',
    ]);
    expect(STOPWORDS.has('the')).toBe(true);
  });

  it('adds the words of the question when there is one', () => {
    expect(relatedQuery('attention head', 'How many layers does the encoder have?').terms).toEqual([
      'attention',
      'head',
      'many',
      'layers',
      'encoder',
    ]);
  });

  it('lists each word once', () => {
    expect(relatedQuery('attention Attention ATTENTION', 'attention?').terms).toEqual([
      'attention',
    ]);
  });

  it('for a region, which quotes nothing, the question stands alone', () => {
    expect(relatedQuery(null, 'What does the dashed line show?')).toEqual({
      terms: ['dashed', 'line', 'show'],
      phrase: null,
    });
    expect(relatedQuery(null)).toEqual({ terms: [], phrase: null });
  });

  it('a highlight of two to six words also counts as an exact phrase', () => {
    expect(MAX_PHRASE_WORDS).toBe(6);
    expect(relatedQuery('Scaled   dot-product\nattention').phrase).toBe(
      'scaled dot product attention',
    );
    expect(relatedQuery('one two three four five six').phrase).toBe('one two three four five six');
    expect(relatedQuery('one two three four five six seven').phrase).toBeNull();
  });

  it('a single word is a term, not a phrase; the question never makes a phrase', () => {
    expect(relatedQuery('attention').phrase).toBeNull();
    expect(relatedQuery('attention', 'what is a head').phrase).toBeNull();
    expect(relatedQuery(null, 'attention head').phrase).toBeNull();
  });

  it('keeps the small words inside a phrase, and has none when it is small words only', () => {
    expect(relatedQuery('rate of change')).toEqual({
      terms: ['rate', 'change'],
      phrase: 'rate of change',
    });
    expect(relatedQuery('of the')).toEqual({ terms: [], phrase: null });
  });
});

describe('scorePages: term weighting', () => {
  it('a page without any of the terms scores zero, a page with one scores above it', () => {
    const scores = scorePages(
      [page(`quasar ${filler(50)}`), page(filler(50))],
      relatedQuery('quasar'),
    );
    expect(scores[0]).toBeGreaterThan(0);
    expect(scores[1]).toBe(0);
  });

  it('a term on few pages weighs more than a term on most pages', () => {
    // "reader" is on every page, "quasar" on one: the page with the rare word ranks first.
    const pages = [
      page(`reader reader reader ${filler(40)}`),
      page(`reader quasar ${filler(41)}`),
      page(`reader ${filler(42)}`),
      page(`reader ${filler(42)}`),
    ];
    const scores = scorePages(pages, relatedQuery('reader quasar'));
    expect(scores[1]).toBeGreaterThan(scores[0]!);
    expect(scores[0]).toBeGreaterThan(scores[2]!);
    expect(scores[2]).toBe(scores[3]);
  });

  it('more occurrences score higher, but each one adds less', () => {
    const pages = [1, 2, 8].map((n) =>
      page(`${Array.from({ length: n }, () => 'quasar').join(' ')} ${filler(60 - n)}`),
    );
    const [one, two, eight] = scorePages([...pages, page(filler(60))], relatedQuery('quasar'));
    expect(two!).toBeGreaterThan(one!);
    expect(eight!).toBeGreaterThan(two!);
    expect(two! - one!).toBeGreaterThan((eight! - two!) / 6);
    // However often the term occurs, a page gains at most (k1 + 1) times the term's weight.
    expect(eight! / one!).toBeLessThan(BM25_K1 + 1);
  });

  it('of two pages with the term once, the shorter page scores higher', () => {
    const scores = scorePages(
      [page(`quasar ${filler(20)}`), page(`quasar ${filler(400)}`), page(filler(100))],
      relatedQuery('quasar'),
    );
    expect(scores[0]).toBeGreaterThan(scores[1]!);
    expect(scores[1]).toBeGreaterThan(0);
  });

  it('matches whole words, whatever their case', () => {
    const scores = scorePages(
      [page(`QUASAR ${filler(20)}`), page(`quasars subquasar ${filler(20)}`)],
      relatedQuery('Quasar'),
    );
    expect(scores[0]).toBeGreaterThan(0);
    expect(scores[1]).toBe(0);
  });
});

describe('scorePages: stopwords, pages without text, nothing to look for', () => {
  it('a stopword of the highlight is not looked for', () => {
    const pages = [page(`which their there ${filler(30)}`), page(`quasar ${filler(30)}`)];
    const scores = scorePages(pages, relatedQuery('which of their quasar'));
    expect(scores[0]).toBe(0);
    expect(scores[1]).toBeGreaterThan(0);
  });

  it('a page without a text layer scores zero and does not count as a page', () => {
    const withScans = scorePages(
      [scan, page(`quasar ${filler(30)}`), scan, page(filler(31))],
      relatedQuery('quasar'),
    );
    const without = scorePages(
      [page(`quasar ${filler(30)}`), page(filler(31))],
      relatedQuery('quasar'),
    );
    expect(withScans[0]).toBe(0);
    expect(withScans[2]).toBe(0);
    expect(withScans[1]).toBe(without[0]);
  });

  it('gives zeros when there are no terms, no pages, or no page has text', () => {
    expect(scorePages([page('quasar'), page('lorem')], relatedQuery(null))).toEqual([0, 0]);
    expect(scorePages([page('quasar')], relatedQuery('of the'))).toEqual([0]);
    expect(scorePages([], relatedQuery('quasar'))).toEqual([]);
    expect(scorePages([scan, scan], relatedQuery('quasar'))).toEqual([0, 0]);
  });
});

describe('scorePages: the exact phrase', () => {
  const pages = [
    page(`the lattice drift of a quasar ${filler(40)}`),
    page(`quasar lattice drift ${filler(43)}`),
    page(`quasar quasar lattice lattice drift drift quasar ${filler(39)}`),
    page(filler(46)),
    page(filler(46)),
  ];

  it('a page with the phrase as it stands outranks a page with the same words apart', () => {
    const scores = scorePages(pages, relatedQuery('quasar lattice drift'));
    expect(scores[1]).toBeGreaterThan(scores[0]!);
    // Even a page that repeats every word, but never in that order.
    expect(scores[1]).toBeGreaterThan(scores[2]!);
  });

  it('the bonus is PHRASE_BONUS times the weight of all query terms', () => {
    const query = relatedQuery('quasar lattice drift');
    const withPhrase = scorePages(pages, query);
    const termsOnly = scorePages(pages, { terms: query.terms, phrase: null });
    const perTerm = Math.log(1 + (5 - 3 + 0.5) / (3 + 0.5));
    expect(withPhrase[1]! - termsOnly[1]!).toBeCloseTo(PHRASE_BONUS * 3 * perTerm, 10);
    expect(withPhrase[0]).toBe(termsOnly[0]);
    expect(withPhrase[2]).toBe(termsOnly[2]);
  });

  it('a highlight of seven words is scored by its words only', () => {
    const long = relatedQuery('quasar lattice drift seen over several nights');
    expect(long.phrase).toBeNull();
    const scores = scorePages(pages, long);
    expect(scores[2]).toBeGreaterThan(scores[1]!);
  });
});

describe('hasPhrase', () => {
  it('finds the words next to each other across punctuation, case and line breaks', () => {
    expect(
      hasPhrase('The Scaled\nDot-Product   Attention, of course', 'scaled dot product attention'),
    ).toBe(true);
  });

  it('does not find them in another order, apart, or as parts of longer words', () => {
    expect(hasPhrase('attention scaled dot product', 'scaled dot product attention')).toBe(false);
    expect(hasPhrase('scaled dot and product attention', 'scaled dot product attention')).toBe(
      false,
    );
    expect(hasPhrase('rescaled dot product attentions', 'scaled dot product attention')).toBe(
      false,
    );
  });
});

describe('chooseRelated', () => {
  /** 100 pages of 500 tokens; the nearby window is pages 40 to 60 around page 50. */
  const base = {
    current: 50,
    first: 40,
    last: 60,
    tokens: Array.from({ length: 100 }, () => 500),
    scores: Array.from({ length: 100 }, () => 0),
    share: 5000,
  };
  const scored = (entries: Record<number, number>): number[] =>
    base.scores.map((_, index) => entries[index + 1] ?? 0);

  it('starts with the first two pages of the document, then the best-scoring pages', () => {
    const choice = chooseRelated({ ...base, scores: scored({ 80: 3, 12: 9, 70: 5 }) });
    expect(choice).toEqual({ pages: [1, 2, 12, 70, 80], tokens: 2500, matched: true });
  });

  it('lists what it chose in page order, whatever the scores', () => {
    const choice = chooseRelated({ ...base, scores: scored({ 99: 1, 3: 9 }) });
    expect(choice.pages).toEqual([1, 2, 3, 99]);
  });

  it('never chooses a page of the nearby window', () => {
    const choice = chooseRelated({ ...base, scores: scored({ 45: 9, 50: 9, 60: 9, 61: 1 }) });
    expect(choice.pages).toEqual([1, 2, 61]);
  });

  it('adds pages until the share is used: the first that does not fit ends the list', () => {
    const scores = scored({
      10: 9,
      11: 8,
      12: 7,
      13: 6,
      14: 5,
      15: 4,
      16: 3,
      17: 2,
      18: 1,
      19: 0.5,
    });
    const choice = chooseRelated({ ...base, scores, share: 3200 });
    // 3,200 tokens: the two opening pages and the four best of the rest.
    expect(choice.pages).toEqual([1, 2, 10, 11, 12, 13]);
    expect(choice.tokens).toBe(3000);
    expect(choice.matched).toBe(true);
  });

  it('does not skip a page that is too large to try a smaller one further down', () => {
    const tokens = [...base.tokens];
    tokens[9] = 4500; // page 10, the best match, does not fit after the opening pages
    const choice = chooseRelated({ ...base, tokens, scores: scored({ 10: 9, 11: 8 }) });
    expect(choice).toEqual({ pages: [1, 2], tokens: 1000, matched: true });
  });

  it('without a match the opening pages go alone, and it says so', () => {
    expect(chooseRelated(base)).toEqual({ pages: [1, 2], tokens: 1000, matched: false });
  });

  it('a match inside the nearby window only is not a match elsewhere', () => {
    expect(chooseRelated({ ...base, scores: scored({ 50: 9, 41: 3 }) }).matched).toBe(false);
  });

  it('opening pages that are in the nearby window, or have no text, are not sent twice or empty', () => {
    const near = chooseRelated({
      ...base,
      current: 3,
      first: 1,
      last: 20,
      scores: scored({ 70: 2 }),
    });
    expect(near.pages).toEqual([70]);
    const tokens = [...base.tokens];
    tokens[0] = 0; // page 1 is a scanned cover
    expect(chooseRelated({ ...base, tokens }).pages).toEqual([2]);
  });

  it('a page without text is never chosen, whatever its score', () => {
    const tokens = [...base.tokens];
    tokens[69] = 0;
    expect(chooseRelated({ ...base, tokens, scores: scored({ 70: 9 }) })).toEqual({
      pages: [1, 2],
      tokens: 1000,
      matched: false,
    });
  });

  it('on equal scores the page nearer to the one being read comes first', () => {
    // Pages 30 and 65 score the same; 30 is 20 before, 65 counts as 30 (after counts twice).
    const choice = chooseRelated({ ...base, scores: scored({ 30: 4, 65: 4 }), share: 1500 });
    expect(choice.pages).toEqual([1, 2, 30]);
  });

  it('a short document: only the pages that exist', () => {
    const one = chooseRelated({
      current: 1,
      first: 1,
      last: 1,
      tokens: [300],
      scores: [5],
      share: 1000,
    });
    expect(one).toEqual({ pages: [], tokens: 0, matched: false });
  });
});
