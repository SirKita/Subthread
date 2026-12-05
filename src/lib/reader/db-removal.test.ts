// What is left of a document once its record is gone (Phase 10). The privacy policy says that
// removing a document removes its cached text, so this file goes through the three ways a record
// can go and, for each, through the two writers of page text: the background reading of a whole
// document (full-text.ts) and the single pages of a question (page-text.ts).
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAllDocThreads,
  clearDocuments,
  countPageTexts,
  DB_NAME,
  deleteDocument,
  getDocument,
  getPageTexts,
  listDocThreads,
  MAX_DOCUMENTS,
  PAGE_TEXT_STORE,
  putDocThread,
  putDocument,
  putPageText,
  putPageTexts,
  type DocRecord,
  type PageTextRecord,
  type ThreadRefRecord,
} from './db';
import { createFullText, FULL_TEXT_BATCH } from './full-text';
import { readPageText, type TextItemLike, type TextSource } from './page-text';
import { DEFAULT_VIEW } from './view-state';

const DOC = 'doc-removed';
const OTHER = 'doc-other';
/** More than one batch of the background reading, so a second batch is still to come. */
const PAGES = FULL_TEXT_BATCH + 6;

const record = (docId: string, lastOpened: number): DocRecord => ({
  docId,
  name: `${docId}.pdf`,
  size: 1000,
  pageCount: PAGES,
  lastOpened,
  view: { ...DEFAULT_VIEW },
});
const thread: ThreadRefRecord = {
  id: 'thread-1',
  docId: DOC,
  page: 3,
  kind: 'text',
  rects: [[72, 700, 300, 714]],
  quote: 'a passage the user asked about',
  mode: 'explain',
  createdAt: 5_000_000,
  updatedAt: 5_000_000,
  exchanges: [{ answer: 'An answer.' }],
};
const numbers = (count: number): number[] => Array.from({ length: count }, (_, i) => i + 1);

/** The three ways a document record goes. Each leaves OTHER stored unless it says otherwise. */
const PATHS = [
  {
    name: 'removed from the recent files',
    othersStay: true,
    remove: () => deleteDocument(DOC),
  },
  {
    name: 'cleared with "Clear recent files"',
    othersStay: false,
    remove: () => clearDocuments(),
  },
  {
    name: `evicted by the cap of ${MAX_DOCUMENTS} documents`,
    othersStay: true,
    // DOC is the one opened longest ago. With OTHER the store then holds one too many.
    remove: async () => {
      for (let n = 1; n < MAX_DOCUMENTS; n++) await putDocument(record(`doc-newer-${n}`, 2000 + n));
    },
  },
];

/**
 * A background reading of a whole document, as the reader runs it, that stops when its first
 * batch is in the cache until `release` is called. `extracted` lists the pages it had to read
 * from the PDF, in order.
 */
function reading(docId: string) {
  const extracted: number[] = [];
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reached = (): void => {};
  const firstBatchStored = new Promise<void>((resolve) => (reached = resolve));
  let waits = 0;
  const fullText = createFullText({
    extract: async (_doc, page) => {
      extracted.push(page);
      return { text: `Page ${page} of ${docId}, long enough to count as text.`, hasText: true };
    },
    idle: () => {
      // The wait before page 25 comes after the first 24 pages were written.
      if (++waits !== FULL_TEXT_BATCH + 1) return Promise.resolve();
      reached();
      return gate;
    },
  });
  const source = {
    docId,
    doc: { numPages: PAGES } as unknown as TextSource & { numPages: number },
  };
  return { extracted, fullText, source, firstBatchStored, release };
}
/** Read a whole document to the end; resolves the pages that had to be read from the PDF. */
const readWhole = async (docId: string): Promise<number[]> => {
  const { extracted, fullText, source, release } = reading(docId);
  release();
  await fullText.all(source);
  return extracted;
};
/** Begin reading a document that is not cached and stop after the first batch. */
async function startReading(docId: string) {
  const { extracted, fullText, source, firstBatchStored, release } = reading(docId);
  fullText.start(source);
  await firstBatchStored;
  return {
    extracted,
    finish: () => {
      release();
      return fullText.all(source);
    },
  };
}

/** A one-page source for a question, counting how often the page is read from the PDF. */
function fakeDoc(text: string) {
  const items: TextItemLike[] = [{ str: text, hasEOL: true }];
  const getPage = vi.fn(async () => ({ getTextContent: async () => ({ items }) }));
  return { getPage } satisfies TextSource;
}

/** Every row of the page-text store, read without db.ts and its key ranges. */
function allPageTextRows(): Promise<PageTextRecord[]> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const all = db.transaction(PAGE_TEXT_STORE).objectStore(PAGE_TEXT_STORE).getAll();
      all.onerror = () => reject(all.error);
      all.onsuccess = () => {
        db.close();
        resolve(all.result as PageTextRecord[]);
      };
    };
  });
}
const rowsOf = async (docId: string): Promise<number> =>
  (await allPageTextRows()).filter((row) => row.docId === docId).length;

describe.each(PATHS)('a document $name', ({ remove, othersStay }) => {
  beforeEach(async () => {
    await clearAllDocThreads();
    await clearDocuments();
    await putDocument(record(DOC, 1000));
    await putDocument(record(OTHER, 1001));
    await putDocThread(thread);
    await readWhole(OTHER);
  });

  it('loses every page of its cached text, whichever way the text was written', async () => {
    await readWhole(DOC);
    // A question also caches the pages it reads, one at a time.
    await putPageText({ docId: DOC, page: PAGES + 1, text: 'One more page.', hasText: true });
    expect(await rowsOf(DOC)).toBe(PAGES + 1);

    await remove();

    expect(await getDocument(DOC)).toBeUndefined();
    expect(await rowsOf(DOC)).toBe(0);
    expect(await countPageTexts(DOC)).toBe(0);
    expect(await getPageTexts(DOC)).toEqual([]);
  });

  it('keeps its saved side questions', async () => {
    await readWhole(DOC);
    await remove();
    expect(await listDocThreads(DOC)).toEqual([thread]);
  });

  it(
    othersStay
      ? 'takes no text of a document that stays'
      : 'takes the text of every document, since every record goes',
    async () => {
      await readWhole(DOC);
      await remove();
      expect(await rowsOf(OTHER)).toBe(othersStay ? PAGES : 0);
      expect((await getDocument(OTHER)) !== undefined).toBe(othersStay);
      // No row is left without a document record.
      const stored = new Set<string>();
      for (const row of await allPageTextRows()) stored.add(row.docId);
      for (const docId of stored) expect(await getDocument(docId)).toBeDefined();
    },
  );

  it('a tab that is still reading the document cannot put its text back', async () => {
    const reading = await startReading(DOC);
    expect(await rowsOf(DOC)).toBe(FULL_TEXT_BATCH);

    await remove();
    expect(await rowsOf(DOC)).toBe(0);
    // The open tab reads on: it still gets the text, and none of it is kept.
    const pages = await reading.finish();
    expect(pages).toHaveLength(PAGES);
    expect(reading.extracted).toEqual(numbers(PAGES));
    expect(await rowsOf(DOC)).toBe(0);

    // Nor does a question asked there, or a late write of either kind.
    const doc = fakeDoc('Text that a question reads after the record went.');
    expect((await readPageText(DOC, doc, 2)).hasText).toBe(true);
    expect(await putPageText({ docId: DOC, page: 1, text: 'late', hasText: true })).toBe(false);
    expect(await putPageTexts(DOC, [{ docId: DOC, page: 1, text: 'late', hasText: true }])).toBe(
      false,
    );
    expect(await rowsOf(DOC)).toBe(0);
  });

  it('opened again, it is read from the PDF like a file never seen before', async () => {
    await readWhole(DOC);
    // Read again while it is stored: everything comes from the cache.
    expect(await readWhole(DOC)).toEqual([]);

    await remove();
    await putDocument(record(DOC, 9_000_000));
    await putDocument(record('doc-never-seen', 9_000_001));

    // A question first: its page is read from the PDF, not served from a leftover.
    const doc = fakeDoc('The text of page two as the file has it now.');
    expect(await readPageText(DOC, doc, 2)).toEqual({
      text: 'The text of page two as the file has it now.',
      hasText: true,
    });
    expect(doc.getPage).toHaveBeenCalledTimes(1);
    expect(await rowsOf(DOC)).toBe(1);
    await deleteDocument(DOC);
    await putDocument(record(DOC, 9_000_002));

    // Then the whole document: every page, in the same order as for the new file.
    const again = await readWhole(DOC);
    const fresh = await readWhole('doc-never-seen');
    expect(again).toEqual(numbers(PAGES));
    expect(again).toEqual(fresh);
    expect(await rowsOf(DOC)).toBe(PAGES);
  });
});
