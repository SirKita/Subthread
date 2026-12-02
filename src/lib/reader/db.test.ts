import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearDocuments,
  DB_NAME,
  DB_VERSION,
  deleteDocument,
  DOCUMENTS_STORE,
  getDocument,
  listDocuments,
  MAX_DOCUMENTS,
  PAGE_TEXT_STORE,
  putDocument,
  saveView,
  type DocRecord,
} from './db';
import { DEFAULT_VIEW, type ViewState } from './view-state';

/** A record whose docId and lastOpened both follow `n`, so order is easy to read in a test. */
function record(n: number, overrides: Partial<DocRecord> = {}): DocRecord {
  return {
    docId: `doc-${String(n).padStart(3, '0')}`,
    name: `file-${n}.pdf`,
    size: 1000 + n,
    pageCount: 10 + n,
    lastOpened: 1_000_000 + n,
    view: { ...DEFAULT_VIEW },
    ...overrides,
  };
}

const ids = (records: DocRecord[]): string[] => records.map((r) => r.docId);

beforeEach(async () => {
  await clearDocuments();
});

describe('reader document store', () => {
  it('keeps documents in a store keyed by docId, and page text in a store of its own', async () => {
    await putDocument(record(1));
    const names = await new Promise<string[]>((resolve, reject) => {
      const open = indexedDB.open(DB_NAME);
      open.onsuccess = () => {
        resolve([...open.result.objectStoreNames]);
        open.result.close();
      };
      open.onerror = () => reject(open.error);
    });
    // The threads store (db-threads.test.ts) lives in the same database since version 3.
    expect(names.sort()).toEqual([DOCUMENTS_STORE, PAGE_TEXT_STORE, 'threads']);
    expect(DB_VERSION).toBe(3);
  });

  it('upgrades a version 1 database in place, keeping its documents', async () => {
    // What 1.2.0 created: one store, no pageText.
    const name = 'subthread-reader-upgrade-test';
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(name, 1);
      open.onupgradeneeded = () => {
        const store = open.result.createObjectStore(DOCUMENTS_STORE, { keyPath: 'docId' });
        store.createIndex('lastOpened', 'lastOpened');
        store.put(record(7));
      };
      open.onsuccess = () => {
        open.result.close();
        resolve();
      };
      open.onerror = () => reject(open.error);
    });
    // The same upgrade steps db.ts runs for DB_VERSION 2.
    const upgraded = await new Promise<{ stores: string[]; docs: number }>((resolve, reject) => {
      const open = indexedDB.open(name, 2);
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains(DOCUMENTS_STORE)) db.createObjectStore(DOCUMENTS_STORE);
        if (!db.objectStoreNames.contains(PAGE_TEXT_STORE)) {
          db.createObjectStore(PAGE_TEXT_STORE, { keyPath: ['docId', 'page'] });
        }
      };
      open.onsuccess = () => {
        const db = open.result;
        const count = db.transaction(DOCUMENTS_STORE).objectStore(DOCUMENTS_STORE).count();
        count.onsuccess = () => {
          resolve({ stores: [...db.objectStoreNames].sort(), docs: count.result });
          db.close();
        };
      };
      open.onerror = () => reject(open.error);
    });
    expect(upgraded).toEqual({ stores: [DOCUMENTS_STORE, PAGE_TEXT_STORE], docs: 1 });
  });

  it('round-trips a full record', async () => {
    const view: ViewState = { page: 12, top: 640.5, left: -3, scale: 1.25, spread: 'cover' };
    const stored = record(7, { view });
    await putDocument(stored);
    expect(await getDocument(stored.docId)).toEqual(stored);
    expect(await getDocument('doc-missing')).toBeUndefined();
  });

  it('lists documents most recently opened first, whatever the insertion order', async () => {
    for (const n of [3, 1, 5, 2, 4]) await putDocument(record(n));
    expect(ids(await listDocuments())).toEqual([
      'doc-005',
      'doc-004',
      'doc-003',
      'doc-002',
      'doc-001',
    ]);
  });

  it('replaces a document stored again instead of duplicating it', async () => {
    await putDocument(record(1));
    await putDocument(record(2));
    await putDocument(record(1, { lastOpened: 2_000_000, name: 'renamed.pdf' }));
    const all = await listDocuments();
    expect(ids(all)).toEqual(['doc-001', 'doc-002']);
    expect(all[0]!.name).toBe('renamed.pdf');
  });

  it(`keeps at most ${MAX_DOCUMENTS} documents, evicting the oldest lastOpened`, async () => {
    for (let n = 1; n <= MAX_DOCUMENTS; n++) await putDocument(record(n));
    expect(await listDocuments()).toHaveLength(MAX_DOCUMENTS);

    await putDocument(record(MAX_DOCUMENTS + 1));
    const afterOne = await listDocuments();
    expect(afterOne).toHaveLength(MAX_DOCUMENTS);
    expect(afterOne[0]!.docId).toBe(`doc-0${MAX_DOCUMENTS + 1}`);
    expect(await getDocument('doc-001')).toBeUndefined();
    expect(await getDocument('doc-002')).toBeDefined();

    await putDocument(record(MAX_DOCUMENTS + 2));
    expect(await getDocument('doc-002')).toBeUndefined();
    expect(await listDocuments()).toHaveLength(MAX_DOCUMENTS);
  });

  it('eviction follows lastOpened, not insertion order', async () => {
    // Stored first but opened most recently: it must survive.
    await putDocument(record(1, { lastOpened: 9_000_000 }));
    for (let n = 2; n <= MAX_DOCUMENTS + 1; n++) await putDocument(record(n));
    expect(await getDocument('doc-001')).toBeDefined();
    expect(await getDocument('doc-002')).toBeUndefined();
    expect(await listDocuments()).toHaveLength(MAX_DOCUMENTS);
  });

  it('reopening an old document moves it to the front and spares it from eviction', async () => {
    for (let n = 1; n <= MAX_DOCUMENTS; n++) await putDocument(record(n));
    await putDocument(record(1, { lastOpened: 5_000_000 })); // reopened: no eviction, still 20
    expect(await listDocuments()).toHaveLength(MAX_DOCUMENTS);
    await putDocument(record(99, { lastOpened: 6_000_000 }));
    expect(ids(await listDocuments()).slice(0, 2)).toEqual(['doc-099', 'doc-001']);
    expect(await getDocument('doc-002')).toBeUndefined();
  });

  it('never evicts the document being stored, even when it is the oldest', async () => {
    for (let n = 1; n <= MAX_DOCUMENTS; n++) await putDocument(record(n));
    await putDocument(record(50, { lastOpened: 1 }));
    expect(await getDocument('doc-050')).toBeDefined();
    expect(await getDocument('doc-001')).toBeUndefined();
    expect(await listDocuments()).toHaveLength(MAX_DOCUMENTS);
  });

  it('saveView updates the view only and keeps the list order', async () => {
    await putDocument(record(1));
    await putDocument(record(2));
    const view: ViewState = { page: 4, top: 100, left: 0, scale: 'page-width', spread: 'double' };

    expect(await saveView('doc-001', view)).toBe(true);

    const saved = await getDocument('doc-001');
    expect(saved).toEqual({ ...record(1), view });
    expect(ids(await listDocuments())).toEqual(['doc-002', 'doc-001']);
  });

  it('saveView does not bring back a removed document', async () => {
    await putDocument(record(1));
    await deleteDocument('doc-001');
    expect(await saveView('doc-001', { ...DEFAULT_VIEW, page: 9 })).toBe(false);
    expect(await listDocuments()).toEqual([]);
  });

  it('deletes one document and clears all', async () => {
    for (const n of [1, 2, 3]) await putDocument(record(n));
    await deleteDocument('doc-002');
    expect(ids(await listDocuments())).toEqual(['doc-003', 'doc-001']);
    await clearDocuments();
    expect(await listDocuments()).toEqual([]);
  });
});
