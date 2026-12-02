import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearDocuments,
  countPageTexts,
  deleteDocument,
  getPageText,
  getPageTexts,
  putDocument,
  putPageTexts,
  type DocRecord,
  type PageTextRecord,
} from './db';
import { DEFAULT_VIEW } from './view-state';

const doc = (docId: string): DocRecord => ({
  docId,
  name: `${docId}.pdf`,
  size: 1000,
  pageCount: 40,
  lastOpened: Date.now(),
  view: { ...DEFAULT_VIEW },
});
const pages = (docId: string, numbers: number[]): PageTextRecord[] =>
  numbers.map((page) => ({ docId, page, text: `Text of page ${page}.`, hasText: page !== 13 }));

beforeEach(async () => {
  await clearDocuments();
});

describe('page text of a whole document', () => {
  it('writes several pages at once and reads them back in page order', async () => {
    await putDocument(doc('a'));
    expect(await putPageTexts('a', pages('a', [12, 2, 13, 30]))).toBe(true);
    expect((await getPageTexts('a')).map((record) => record.page)).toEqual([2, 12, 13, 30]);
    expect(await getPageText('a', 13)).toEqual({
      docId: 'a',
      page: 13,
      text: 'Text of page 13.',
      hasText: false,
    });
    expect(await countPageTexts('a')).toBe(4);
  });

  it('reads only the pages of the document that is asked for', async () => {
    await putDocument(doc('a'));
    await putDocument(doc('b'));
    await putPageTexts('a', pages('a', [1, 2]));
    await putPageTexts('b', pages('b', [1, 2, 3]));
    expect(await getPageTexts('a')).toHaveLength(2);
    expect((await getPageTexts('b')).every((record) => record.docId === 'b')).toBe(true);
    expect(await getPageTexts('nobody')).toEqual([]);
  });

  it('keeps nothing for a document that is not stored, like a single page', async () => {
    expect(await putPageTexts('gone', pages('gone', [1, 2]))).toBe(false);
    expect(await getPageTexts('gone')).toEqual([]);
  });

  it('ignores a record that belongs to another document', async () => {
    await putDocument(doc('a'));
    await putDocument(doc('b'));
    await putPageTexts('a', [...pages('a', [1]), ...pages('b', [7])]);
    expect(await countPageTexts('a')).toBe(1);
    expect(await countPageTexts('b')).toBe(0);
  });

  it('a later batch replaces a page that was already there', async () => {
    await putDocument(doc('a'));
    await putPageTexts('a', pages('a', [1, 2]));
    await putPageTexts('a', [{ docId: 'a', page: 2, text: 'Read again.', hasText: true }]);
    expect((await getPageTexts('a')).map((record) => record.text)).toEqual([
      'Text of page 1.',
      'Read again.',
    ]);
  });

  it('goes with its document', async () => {
    await putDocument(doc('a'));
    await putPageTexts('a', pages('a', [1, 2, 3]));
    await deleteDocument('a');
    expect(await getPageTexts('a')).toEqual([]);
  });
});
