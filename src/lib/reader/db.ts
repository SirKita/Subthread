// Reader data on the extension origin: one IndexedDB store of document records. A small promise
// wrapper over the IndexedDB API, no runtime dependency. Extension-page IndexedDB needs no
// permission (and no unlimitedStorage): a record is a few hundred bytes plus a file handle.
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

export const DB_NAME = 'subthread-reader';
export const DB_VERSION = 1;
export const DOCUMENTS_STORE = 'documents';
/** The store keeps this many documents; the one opened longest ago goes first. */
export const MAX_DOCUMENTS = 20;

const BY_LAST_OPENED = 'lastOpened';

let connection: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(DOCUMENTS_STORE, { keyPath: 'docId' });
      store.createIndex(BY_LAST_OPENED, 'lastOpened');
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

async function withStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => Promise<T> | T,
): Promise<T> {
  const db = await openDb();
  const tx = db.transaction(DOCUMENTS_STORE, mode);
  const done = finished(tx);
  try {
    const value = await work(tx.objectStore(DOCUMENTS_STORE));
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

export function getDocument(docId: string): Promise<DocRecord | undefined> {
  return withStore('readonly', (store) => result<DocRecord | undefined>(store.get(docId)));
}

/** Every stored document, most recently opened first. */
export function listDocuments(): Promise<DocRecord[]> {
  return withStore('readonly', async (store) => {
    const oldestFirst = await result<DocRecord[]>(store.index(BY_LAST_OPENED).getAll());
    return oldestFirst.reverse();
  });
}

/**
 * Store (or replace) a document, then drop the documents opened longest ago until at most
 * MAX_DOCUMENTS remain. One transaction: the store is never seen above its cap.
 */
export function putDocument(record: DocRecord): Promise<void> {
  return withStore('readwrite', async (store) => {
    await result(store.put(record));
    const index = store.index(BY_LAST_OPENED);
    let excess = (await result(store.count())) - MAX_DOCUMENTS;
    if (excess <= 0) return;
    const oldestKeys = await result(index.getAllKeys(null, excess + 1));
    for (const key of oldestKeys) {
      if (excess <= 0) break;
      if (key === record.docId) continue; // never the document being stored
      await result(store.delete(key));
      excess--;
    }
  });
}

/**
 * Update the remembered view of a stored document. Resolves false, and writes nothing, when the
 * document is no longer stored: a late save must not bring back a removed recent file.
 */
export function saveView(docId: string, view: ViewState): Promise<boolean> {
  return withStore('readwrite', async (store) => {
    const record = await result<DocRecord | undefined>(store.get(docId));
    if (!record) return false;
    await result(store.put({ ...record, view }));
    return true;
  });
}

export function deleteDocument(docId: string): Promise<void> {
  return withStore('readwrite', async (store) => {
    await result(store.delete(docId));
  });
}

export function clearDocuments(): Promise<void> {
  return withStore('readwrite', async (store) => {
    await result(store.clear());
  });
}
