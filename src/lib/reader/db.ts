// Reader data on the extension origin, in IndexedDB. A small promise wrapper over the IndexedDB
// API, no runtime dependency. Extension-page IndexedDB needs no permission (and no
// unlimitedStorage). Three stores:
//
//   documents  one record per opened PDF: name, reading position, a handle to the file
//   pageText   the extracted text of single pages, kept so a question does not extract it again
//   threads    saved side questions, filed under the document they are about
//
// Page text belongs to its document record: it goes when the record goes. Threads belong to the
// file's content (docId), not to the record: removing a document from the recent files keeps
// them, and opening the same file again brings them back.
import type { Mode } from '../api/prompts';
import type { SideExchange } from '../context/budget';
import type { PdfRect } from './selection';
import type { ViewState } from './view-state';

export interface DocRecord {
  /** SHA-256 of the file bytes, hex (see doc-id.ts). */
  docId: string;
  name: string;
  /** File size in bytes. */
  size: number;
  pageCount: number;
  /** Epoch milliseconds of the last open. */
  lastOpened: number;
  view: ViewState;
  /** A handle to the user's file, never a copy of it. Absent when the browser offered none. */
  handle?: FileSystemFileHandle;
}

/** The text of one page of one document. */
export interface PageTextRecord {
  docId: string;
  /** 1-based page number. */
  page: number;
  /** Normalized text; empty for a page without a text layer. */
  text: string;
  /** Whether the page has a text layer worth sending as text. */
  hasText: boolean;
}

/**
 * A saved side question about a PDF. A reference only: where in which document, and what was
 * asked and answered. Never page text and never image bytes; the context of a follow-up is
 * built again from the open PDF.
 */
export interface ThreadRefRecord {
  id: string;
  docId: string;
  /** 1-based page the selection is on. */
  page: number;
  kind: 'text' | 'region';
  /** Where on the page, in PDF points. */
  rects: PdfRect[];
  /** The quoted passage. Text selections only: a region quotes nothing. */
  quote?: string;
  mode: Mode;
  createdAt: number;
  updatedAt: number;
  /** Questions, answers and the web sources an answer cited. */
  exchanges: SideExchange[];
}

export const DB_NAME = 'subthread-reader';
/** 1: documents. 2: adds pageText. 3: adds threads. */
export const DB_VERSION = 3;
export const DOCUMENTS_STORE = 'documents';
export const PAGE_TEXT_STORE = 'pageText';
export const THREADS_STORE = 'threads';
/** A document keeps this many threads; the one updated longest ago goes first. */
export const MAX_THREADS_PER_DOCUMENT = 500;
/** The store keeps this many documents; the one opened longest ago goes first. */
export const MAX_DOCUMENTS = 20;

const BY_LAST_OPENED = 'lastOpened';
/** Threads by document, oldest update first: [docId, updatedAt]. */
const BY_DOCUMENT = 'byDocument';

let connection: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      // Runs for a new database and for one created by an earlier version: add what is missing.
      const db = request.result;
      if (!db.objectStoreNames.contains(DOCUMENTS_STORE)) {
        const store = db.createObjectStore(DOCUMENTS_STORE, { keyPath: 'docId' });
        store.createIndex(BY_LAST_OPENED, 'lastOpened');
      }
      if (!db.objectStoreNames.contains(PAGE_TEXT_STORE)) {
        db.createObjectStore(PAGE_TEXT_STORE, { keyPath: ['docId', 'page'] });
      }
      if (!db.objectStoreNames.contains(THREADS_STORE)) {
        const store = db.createObjectStore(THREADS_STORE, { keyPath: 'id' });
        store.createIndex(BY_DOCUMENT, ['docId', 'updatedAt']);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab asked for a newer schema: let it proceed, reconnect on next use.
      db.onversionchange = () => {
        db.close();
        connection = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('The reader database is blocked by another tab'));
  });
  // A failed open must not be remembered, or every later call would fail the same way.
  connection.catch(() => {
    connection = null;
  });
  return connection;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('The reader database transaction was aborted'));
  });
}

interface Stores {
  documents: IDBObjectStore;
  pageText: IDBObjectStore;
  threads: IDBObjectStore;
}

/** Run `work` in one transaction over the stores. */
async function withStores<T>(
  mode: IDBTransactionMode,
  work: (stores: Stores) => Promise<T> | T,
): Promise<T> {
  const db = await openDb();
  const tx = db.transaction([DOCUMENTS_STORE, PAGE_TEXT_STORE, THREADS_STORE], mode);
  const done = finished(tx);
  try {
    const value = await work({
      documents: tx.objectStore(DOCUMENTS_STORE),
      pageText: tx.objectStore(PAGE_TEXT_STORE),
      threads: tx.objectStore(THREADS_STORE),
    });
    await done;
    return value;
  } catch (error) {
    // Report the first failure only; the transaction's own rejection would be a duplicate.
    done.catch(() => {});
    try {
      tx.abort();
    } catch {
      // already finished or aborted
    }
    throw error;
  }
}

/** Every page of one document in the pageText store. */
const pagesOf = (docId: string): IDBKeyRange =>
  IDBKeyRange.bound([docId, 0], [docId, Number.MAX_SAFE_INTEGER]);

export function getDocument(docId: string): Promise<DocRecord | undefined> {
  return withStores('readonly', ({ documents }) =>
    result<DocRecord | undefined>(documents.get(docId)),
  );
}

/** Every stored document, most recently opened first. */
export function listDocuments(): Promise<DocRecord[]> {
  return withStores('readonly', async ({ documents }) => {
    const oldestFirst = await result<DocRecord[]>(documents.index(BY_LAST_OPENED).getAll());
    return oldestFirst.reverse();
  });
}

/**
 * Store (or replace) a document, then drop the documents opened longest ago until at most
 * MAX_DOCUMENTS remain, each with its page text. One transaction: the store is never seen above
 * its cap.
 */
export function putDocument(record: DocRecord): Promise<void> {
  return withStores('readwrite', async ({ documents, pageText }) => {
    await result(documents.put(record));
    const index = documents.index(BY_LAST_OPENED);
    let excess = (await result(documents.count())) - MAX_DOCUMENTS;
    if (excess <= 0) return;
    const oldestKeys = await result(index.getAllKeys(null, excess + 1));
    for (const key of oldestKeys) {
      if (excess <= 0) break;
      if (key === record.docId) continue; // never the document being stored
      await result(documents.delete(key));
      await result(pageText.delete(pagesOf(String(key))));
      excess--;
    }
  });
}

/**
 * Update the remembered view of a stored document. Resolves false, and writes nothing, when the
 * document is no longer stored: a late save must not bring back a removed recent file.
 */
export function saveView(docId: string, view: ViewState): Promise<boolean> {
  return withStores('readwrite', async ({ documents }) => {
    const record = await result<DocRecord | undefined>(documents.get(docId));
    if (!record) return false;
    await result(documents.put({ ...record, view }));
    return true;
  });
}

/** Remove a document and its page text. Its threads stay (see the top of this file). */
export function deleteDocument(docId: string): Promise<void> {
  return withStores('readwrite', async ({ documents, pageText }) => {
    await result(documents.delete(docId));
    await result(pageText.delete(pagesOf(docId)));
  });
}

/** Remove every document and all page text. Threads stay. */
export function clearDocuments(): Promise<void> {
  return withStores('readwrite', async ({ documents, pageText }) => {
    await result(documents.clear());
    await result(pageText.clear());
  });
}

export function getPageText(docId: string, page: number): Promise<PageTextRecord | undefined> {
  return withStores('readonly', ({ pageText }) =>
    result<PageTextRecord | undefined>(pageText.get([docId, page])),
  );
}

/**
 * Keep the text of one page. Written only for a document that is stored: text for a document
 * that was removed meanwhile would never be cleaned up. Resolves false when it was not kept.
 */
export function putPageText(record: PageTextRecord): Promise<boolean> {
  return withStores('readwrite', async ({ documents, pageText }) => {
    if ((await result(documents.count(record.docId))) === 0) return false;
    await result(pageText.put(record));
    return true;
  });
}

/** The stored text of every page of a document that has been read so far, in page order. */
export function getPageTexts(docId: string): Promise<PageTextRecord[]> {
  return withStores('readonly', ({ pageText }) =>
    result<PageTextRecord[]>(pageText.getAll(pagesOf(docId))),
  );
}

/**
 * Keep the text of several pages of one document in one transaction (reading a whole document
 * in the background writes in batches). The same rule as putPageText: only for a document that
 * is stored. Resolves false when nothing was kept.
 */
export function putPageTexts(docId: string, records: PageTextRecord[]): Promise<boolean> {
  return withStores('readwrite', async ({ documents, pageText }) => {
    if ((await result(documents.count(docId))) === 0) return false;
    for (const record of records) {
      if (record.docId === docId) await result(pageText.put(record));
    }
    return true;
  });
}

/** How many pages of a document have their text stored. */
export function countPageTexts(docId: string): Promise<number> {
  return withStores('readonly', ({ pageText }) => result(pageText.count(pagesOf(docId))));
}

// ---- threads ----

/** Every thread of one document in the byDocument index. */
const threadsOf = (docId: string): IDBKeyRange =>
  IDBKeyRange.bound([docId, -Infinity], [docId, Infinity]);

/**
 * Store (or replace) a thread, then drop the threads of that document that were updated
 * longest ago until at most `cap` remain. The thread being stored is never the one dropped.
 */
export function putDocThread(
  record: ThreadRefRecord,
  cap: number = MAX_THREADS_PER_DOCUMENT,
): Promise<void> {
  return withStores('readwrite', async ({ threads }) => {
    await result(threads.put(record));
    const index = threads.index(BY_DOCUMENT);
    const range = threadsOf(record.docId);
    let excess = (await result(index.count(range))) - Math.max(1, cap);
    if (excess <= 0) return;
    const oldestIds = await result(index.getAllKeys(range, excess + 1));
    for (const id of oldestIds) {
      if (excess <= 0) break;
      if (id === record.id) continue;
      await result(threads.delete(id));
      excess--;
    }
  });
}

/** The threads of one document, most recently updated first. */
export function listDocThreads(docId: string): Promise<ThreadRefRecord[]> {
  return withStores('readonly', async ({ threads }) => {
    const oldestFirst = await result<ThreadRefRecord[]>(
      threads.index(BY_DOCUMENT).getAll(threadsOf(docId)),
    );
    return oldestFirst.reverse();
  });
}

export function deleteDocThread(id: string): Promise<void> {
  return withStores('readwrite', async ({ threads }) => {
    await result(threads.delete(id));
  });
}

/** Remove every thread of one document. */
export function clearDocThreads(docId: string): Promise<void> {
  return withStores('readwrite', async ({ threads }) => {
    const ids = await result(threads.index(BY_DOCUMENT).getAllKeys(threadsOf(docId)));
    for (const id of ids) await result(threads.delete(id));
  });
}

/** How many threads are stored, for one document or (without an id) for all of them. */
export function countDocThreads(docId?: string): Promise<number> {
  return withStores('readonly', ({ threads }) =>
    result(docId ? threads.index(BY_DOCUMENT).count(threadsOf(docId)) : threads.count()),
  );
}

/** Remove every thread of every document (the settings page's "Clear all history"). */
export function clearAllDocThreads(): Promise<void> {
  return withStores('readwrite', async ({ threads }) => {
    await result(threads.clear());
  });
}
