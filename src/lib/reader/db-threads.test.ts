import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAllDocThreads,
  clearDocThreads,
  clearDocuments,
  countDocThreads,
  DB_NAME,
  DB_VERSION,
  deleteDocThread,
  deleteDocument,
  DOCUMENTS_STORE,
  getDocument,
  listDocThreads,
  MAX_DOCUMENTS,
  MAX_THREADS_PER_DOCUMENT,
  PAGE_TEXT_STORE,
  putDocThread,
  putDocument,
  THREADS_STORE,
  type DocRecord,
  type ThreadRefRecord,
} from './db';
import { DEFAULT_VIEW } from './view-state';

const thread = (n: number, overrides: Partial<ThreadRefRecord> = {}): ThreadRefRecord => ({
  id: `thread-${String(n).padStart(4, '0')}`,
  docId: 'doc-a',
  page: 1 + (n % 9),
  kind: 'text',
  rects: [[72, 700, 300, 714]],
  quote: `passage ${n}`,
  mode: 'explain',
  createdAt: 2_000_000 + n,
  updatedAt: 2_000_000 + n,
  exchanges: [{ answer: `answer ${n}` }],
  ...overrides,
});
const document = (docId: string, n = 0): DocRecord => ({
  docId,
  name: `${docId}.pdf`,
  size: 1000,
  pageCount: 10,
  lastOpened: 1_000_000 + n,
  view: { ...DEFAULT_VIEW },
});
const ids = (records: ThreadRefRecord[]): string[] => records.map((r) => r.id);

beforeEach(async () => {
  await clearAllDocThreads();
  await clearDocuments();
});

describe('reader thread store', () => {
  it('is a third store, added in version 3 of the database', async () => {
    await putDocThread(thread(1));
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(DB_NAME);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    expect(DB_VERSION).toBe(3);
    expect([...db.objectStoreNames].sort()).toEqual(
      [DOCUMENTS_STORE, PAGE_TEXT_STORE, THREADS_STORE].sort(),
    );
    const store = db.transaction(THREADS_STORE).objectStore(THREADS_STORE);
    expect(store.keyPath).toBe('id');
    expect(store.index('byDocument').keyPath).toEqual(['docId', 'updatedAt']);
    db.close();
  });

  it('lists the threads of one document, most recently updated first', async () => {
    await putDocThread(thread(1));
    await putDocThread(thread(3));
    await putDocThread(thread(2));
    await putDocThread(thread(9, { docId: 'doc-b' }));
    expect(ids(await listDocThreads('doc-a'))).toEqual([
      'thread-0003',
      'thread-0002',
      'thread-0001',
    ]);
    expect(ids(await listDocThreads('doc-b'))).toEqual(['thread-0009']);
    expect(await listDocThreads('doc-none')).toEqual([]);
  });

  it('keeps the whole reference: page, kind, rects, exchanges with their sources', async () => {
    const { quote: _quote, ...withoutQuote } = thread(5);
    const full: ThreadRefRecord = {
      ...withoutQuote,
      kind: 'region',
      rects: [[10, 20, 300, 400]],
      mode: 'ask',
      exchanges: [
        {
          question: 'What does it show?',
          answer: 'A chart.',
          sources: [{ url: 'https://example.com/a', title: 'A' }],
        },
        { question: 'And the axis?', answer: 'Time.' },
      ],
    };
    await putDocThread(full);
    expect(await listDocThreads('doc-a')).toEqual([full]);
  });

  it('an update replaces the thread and moves it to the front', async () => {
    await putDocThread(thread(1));
    await putDocThread(thread(2));
    await putDocThread(thread(1, { updatedAt: 2_000_100, exchanges: [{ answer: 'longer' }] }));
    const stored = await listDocThreads('doc-a');
    expect(ids(stored)).toEqual(['thread-0001', 'thread-0002']);
    expect(stored[0]!.exchanges).toEqual([{ answer: 'longer' }]);
    expect(await countDocThreads('doc-a')).toBe(2);
  });

  it('keeps at most 500 threads per document and evicts the oldest first', async () => {
    expect(MAX_THREADS_PER_DOCUMENT).toBe(500);
    for (let n = 1; n <= 6; n++) await putDocThread(thread(n), 4);
    expect(ids(await listDocThreads('doc-a'))).toEqual([
      'thread-0006',
      'thread-0005',
      'thread-0004',
      'thread-0003',
    ]);
  });

  it('"oldest" is by last update, not by creation', async () => {
    for (let n = 1; n <= 4; n++) await putDocThread(thread(n), 4);
    // Thread 1 gets a follow-up: it is now the most recent.
    await putDocThread(thread(1, { updatedAt: 2_000_900 }), 4);
    await putDocThread(thread(5), 4);
    expect(ids(await listDocThreads('doc-a'))).toEqual([
      'thread-0001',
      'thread-0005',
      'thread-0004',
      'thread-0003',
    ]);
  });

  it('holds the real cap: the 501st thread pushes out the first', async () => {
    for (let n = 1; n <= MAX_THREADS_PER_DOCUMENT + 1; n++) await putDocThread(thread(n));
    const stored = ids(await listDocThreads('doc-a'));
    expect(stored).toHaveLength(500);
    expect(stored[0]).toBe('thread-0501');
    expect(stored.at(-1)).toBe('thread-0002');
  });

  it('the cap is per document: another document does not count', async () => {
    for (let n = 1; n <= 4; n++) await putDocThread(thread(n), 4);
    await putDocThread(thread(50, { docId: 'doc-b' }), 4);
    expect(await countDocThreads('doc-a')).toBe(4);
    expect(await countDocThreads('doc-b')).toBe(1);
    expect(await countDocThreads()).toBe(5);
  });

  it('never evicts the thread being stored, even when it is the oldest', async () => {
    for (let n = 10; n <= 13; n++) await putDocThread(thread(n), 4);
    await putDocThread(thread(1), 4); // older than everything there
    const stored = ids(await listDocThreads('doc-a'));
    expect(stored).toHaveLength(4);
    expect(stored).toContain('thread-0001');
    expect(stored).not.toContain('thread-0010');
  });

  it('deletes one thread, clears one document, clears everything', async () => {
    await putDocThread(thread(1));
    await putDocThread(thread(2));
    await putDocThread(thread(9, { docId: 'doc-b' }));
    await deleteDocThread('thread-0001');
    expect(ids(await listDocThreads('doc-a'))).toEqual(['thread-0002']);
    await clearDocThreads('doc-a');
    expect(await countDocThreads('doc-a')).toBe(0);
    expect(await countDocThreads('doc-b')).toBe(1);
    await clearAllDocThreads();
    expect(await countDocThreads()).toBe(0);
  });

  it('threads outlive the document record: removed from recent files, back with the file', async () => {
    await putDocument(document('doc-a'));
    await putDocThread(thread(1));
    await putDocThread(thread(2));
    await deleteDocument('doc-a');
    expect(await getDocument('doc-a')).toBeUndefined();
    expect(await countDocThreads('doc-a')).toBe(2);
    await putDocument(document('doc-a')); // the same file opened again
    expect(ids(await listDocThreads('doc-a'))).toEqual(['thread-0002', 'thread-0001']);
    await clearDocuments(); // "Clear" under the recent files
    expect(await countDocThreads('doc-a')).toBe(2);
  });

  it('a document evicted from the recent files keeps its threads too', async () => {
    await putDocument(document('doc-a', 0));
    await putDocThread(thread(1));
    for (let n = 1; n <= MAX_DOCUMENTS; n++) await putDocument(document(`doc-${n}`, n));
    expect(await getDocument('doc-a')).toBeUndefined();
    expect(await countDocThreads('doc-a')).toBe(1);
  });
});
