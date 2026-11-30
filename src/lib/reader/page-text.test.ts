import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearDocuments,
  countPageTexts,
  deleteDocument,
  getPageText,
  MAX_DOCUMENTS,
  putDocument,
  putPageText,
  type DocRecord,
} from './db';
import {
  extractPageText,
  MIN_TEXT_LAYER_CHARS,
  normalizePageText,
  pageTextFrom,
  readPageText,
  textTokens,
  type TextItemLike,
  type TextSource,
} from './page-text';
import { DEFAULT_VIEW } from './view-state';

const NBSP = String.fromCharCode(0xa0);
const NUL = String.fromCharCode(0);

const record = (docId: string, lastOpened = Date.now()): DocRecord => ({
  docId,
  name: `${docId}.pdf`,
  size: 1,
  pageCount: 3,
  lastOpened,
  view: { ...DEFAULT_VIEW },
});

/** A document whose pages have the given text items, counting how often each is extracted. */
function fakeDoc(pages: Record<number, TextItemLike[]>) {
  const getPage = vi.fn(async (page: number) => ({
    getTextContent: async () => ({ items: pages[page] ?? [] }),
  }));
  return { getPage } satisfies TextSource;
}

const line = (str: string): TextItemLike => ({ str, hasEOL: true });

describe('normalizePageText', () => {
  it('joins items, breaking lines where pdf.js marks an end of line', () => {
    expect(
      normalizePageText([
        { str: 'Attention is ' },
        { str: 'all you need', hasEOL: true },
        { str: 'Second line' },
      ]),
    ).toBe('Attention is all you need\nSecond line');
  });

  it('collapses runs of blanks inside a line and trims each line', () => {
    expect(normalizePageText([line(`  a \t  b${NBSP}${NBSP}c  `), line('d')])).toBe('a b c\nd');
  });

  it('keeps at most one empty line in a row and trims the page', () => {
    const blank = line('');
    expect(normalizePageText([blank, line('one'), blank, blank, blank, line('two'), blank])).toBe(
      'one\n\ntwo',
    );
  });

  it('skips marked-content items and drops NUL characters', () => {
    const marker = { type: 'beginMarkedContent' } as TextItemLike;
    expect(normalizePageText([marker, { str: `a${NUL}b` }, marker])).toBe('ab');
  });

  it('gives an empty string for a page without items', () => {
    expect(normalizePageText([])).toBe('');
  });
});

describe('pageTextFrom (does the page have a text layer?)', () => {
  it('says yes for ordinary text', () => {
    expect(pageTextFrom([line('The quick brown fox jumps over the lazy dog.')])).toEqual({
      text: 'The quick brown fox jumps over the lazy dog.',
      hasText: true,
    });
  });

  it('says no, and keeps no text, for an image-only page', () => {
    expect(pageTextFrom([])).toEqual({ text: '', hasText: false });
  });

  it('treats a scan with only a page number or a stamp as having no text layer', () => {
    expect(pageTextFrom([line('12')])).toEqual({ text: '', hasText: false });
    expect(pageTextFrom([line('a b c d e f g')])).toEqual({ text: '', hasText: false });
  });

  it('draws the line at 16 characters, not counting whitespace', () => {
    expect(MIN_TEXT_LAYER_CHARS).toBe(16);
    expect(pageTextFrom([line('1234567 8901234 5')]).hasText).toBe(false); // 15
    expect(pageTextFrom([line('1234567 8901234 56')]).hasText).toBe(true); // 16
  });
});

describe('textTokens', () => {
  it('estimates tokens as characters / 3.5, rounded up', () => {
    expect(textTokens('')).toBe(0);
    expect(textTokens('a'.repeat(7))).toBe(2);
    expect(textTokens('a'.repeat(3500))).toBe(1000);
    expect(textTokens('a'.repeat(3501))).toBe(1001);
  });
});

describe('readPageText (cache per document and page)', () => {
  beforeEach(async () => {
    await clearDocuments();
    await putDocument(record('doc-a'));
  });

  it('extracts a page once, then serves it from the store', async () => {
    const doc = fakeDoc({ 2: [line('Some text that is long enough to count.')] });

    const first = await readPageText('doc-a', doc, 2);
    const again = await readPageText('doc-a', doc, 2);

    expect(first).toEqual({ text: 'Some text that is long enough to count.', hasText: true });
    expect(again).toEqual(first);
    expect(doc.getPage).toHaveBeenCalledTimes(1);
    expect(await getPageText('doc-a', 2)).toEqual({ docId: 'doc-a', page: 2, ...first });
  });

  it('remembers that a page has no text layer', async () => {
    const doc = fakeDoc({ 2: [] });
    expect(await readPageText('doc-a', doc, 2)).toEqual({ text: '', hasText: false });
    expect(await readPageText('doc-a', doc, 2)).toEqual({ text: '', hasText: false });
    expect(doc.getPage).toHaveBeenCalledTimes(1);
  });

  it('extracts only the pages asked for', async () => {
    const doc = fakeDoc({
      1: [line('Page one, long enough.')],
      2: [line('Page two, long enough.')],
    });
    await readPageText('doc-a', doc, 2);
    expect(doc.getPage.mock.calls).toEqual([[2]]);
    expect(await countPageTexts('doc-a')).toBe(1);
  });

  it('keeps pages of different documents apart', async () => {
    await putDocument(record('doc-b'));
    await readPageText('doc-a', fakeDoc({ 1: [line('Text of document A, page 1.')] }), 1);
    const other = await readPageText(
      'doc-b',
      fakeDoc({ 1: [line('Text of document B, page 1.')] }),
      1,
    );
    expect(other.text).toBe('Text of document B, page 1.');
  });

  it('still returns the text when the document is not stored, without keeping it', async () => {
    const doc = fakeDoc({ 1: [line('Text of a document without a record.')] });
    expect((await readPageText('doc-gone', doc, 1)).hasText).toBe(true);
    expect(await getPageText('doc-gone', 1)).toBeUndefined();
    expect(await putPageText({ docId: 'doc-gone', page: 1, text: 'x', hasText: false })).toBe(
      false,
    );
  });
});

describe('page text goes when its document goes', () => {
  beforeEach(async () => {
    await clearDocuments();
  });

  const fill = async (docId: string, pages: number): Promise<void> => {
    for (let page = 1; page <= pages; page++) {
      await putPageText({ docId, page, text: `text of page ${page}`, hasText: true });
    }
  };

  it('deleting a document removes its pages and no others', async () => {
    await putDocument(record('doc-a'));
    await putDocument(record('doc-b'));
    await fill('doc-a', 3);
    await fill('doc-b', 2);

    await deleteDocument('doc-a');

    expect(await countPageTexts('doc-a')).toBe(0);
    expect(await countPageTexts('doc-b')).toBe(2);
  });

  it('clearing recent files removes all page text', async () => {
    await putDocument(record('doc-a'));
    await fill('doc-a', 3);
    await clearDocuments();
    expect(await countPageTexts('doc-a')).toBe(0);
  });

  it('evicting the oldest document removes its pages too', async () => {
    await putDocument(record('doc-old', 1));
    await fill('doc-old', 4);
    for (let n = 1; n <= MAX_DOCUMENTS; n++) await putDocument(record(`doc-${n}`, 1000 + n));

    expect(await countPageTexts('doc-old')).toBe(0);
    expect(await getPageText('doc-old', 1)).toBeUndefined();
  });

  it('a document id that is a prefix of another does not take the other one with it', async () => {
    await putDocument(record('doc-1'));
    await putDocument(record('doc-10'));
    await fill('doc-1', 2);
    await fill('doc-10', 2);
    await deleteDocument('doc-1');
    expect(await countPageTexts('doc-10')).toBe(2);
  });
});

describe('extractPageText against the fixtures (real pdf.js)', () => {
  const open = async (name: string) => {
    const path = fileURLToPath(new URL(`../../../tests/fixtures/${name}`, import.meta.url));
    const task = getDocument({ data: new Uint8Array(readFileSync(path)), verbosity: 0 });
    return { doc: await task.promise, close: () => task.destroy() };
  };

  it('text.pdf page 1: lines in reading order, normalized', async () => {
    const { doc, close } = await open('text.pdf');
    try {
      const { text, hasText } = await extractPageText(doc, 1);
      const lines = text.split('\n');
      expect(hasText).toBe(true);
      expect(lines.slice(0, 3)).toEqual(['Page 1 of 3', 'Go to page 3', 'Open example.com']);
      expect(lines.every((l) => l === l.trim() && !/ {2}/.test(l))).toBe(true);
      expect(lines.length).toBeGreaterThan(30);
    } finally {
      await close();
    }
  });

  it('scanned.pdf: pages 1 and 3 have a text layer, page 2 has none', async () => {
    const { doc, close } = await open('scanned.pdf');
    try {
      expect((await extractPageText(doc, 1)).hasText).toBe(true);
      expect(await extractPageText(doc, 2)).toEqual({ text: '', hasText: false });
      expect((await extractPageText(doc, 3)).text.startsWith('Page 3 of 3')).toBe(true);
    } finally {
      await close();
    }
  });
});
