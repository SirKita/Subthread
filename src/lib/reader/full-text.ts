// The text of every page of the open document, for "Whole document" questions about a document
// that is too large to send whole: related pages can only be found in text that has been read.
// Reading starts when such a document opens and runs in the background, one page at a time and
// only while the page has time to spare; a question that needs the text before it is all there
// makes the rest come at full speed. What is read goes to the per-page cache (db.ts), so the
// next opening of the same document starts with it.
import { getPageTexts, putPageTexts, type PageTextRecord } from './db';
import { extractPageText, type PageText, type TextSource } from './page-text';

/** The document to read: `OpenDocumentSource` satisfies it. */
export interface FullTextSource {
  docId: string;
  doc: TextSource & { numPages: number };
}

export type FullTextProgress = (done: number, total: number) => void;

/** What reading needs from outside; the real ones are the defaults. */
export interface FullTextDeps {
  /** The pages of a document that are already in the cache. */
  load(docId: string): Promise<PageTextRecord[]>;
  store(docId: string, records: PageTextRecord[]): Promise<unknown>;
  extract(doc: TextSource, page: number): Promise<PageText>;
  /** Resolves when the page has time to spare. */
  idle(): Promise<void>;
}

/** Pages are written to the cache this many at a time, in one transaction. */
export const FULL_TEXT_BATCH = 24;
/** The longest a background page waits for the browser to be idle. */
const IDLE_TIMEOUT_MS = 200;

const whenIdle = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS });
    } else {
      setTimeout(resolve, 16);
    }
  });

export interface FullText {
  /** Begin reading the document in the background. Asking again for the same one is free. */
  start(source: FullTextSource): void;
  /**
   * Every page in page order, once all of them are read. Starts the reading if it has not
   * begun and stops waiting for idle time. `onProgress` hears how far it is while the caller
   * waits; it is not called when the text is already complete.
   */
  all(source: FullTextSource, onProgress?: FullTextProgress): Promise<PageText[]>;
  /** How far the reading of the current document is; null when there is none. */
  progress(): { docId: string; done: number; total: number } | null;
  /** The document was closed: stop reading and forget its text. */
  close(): void;
}

interface Job {
  source: FullTextSource;
  total: number;
  done: number;
  /** Somebody waits for the text: no more waiting for idle time. */
  urgent: boolean;
  cancelled: boolean;
  listeners: Set<FullTextProgress>;
  finished: Promise<PageText[]>;
}

export function createFullText(overrides: Partial<FullTextDeps> = {}): FullText {
  const deps: FullTextDeps = {
    load: getPageTexts,
    store: putPageTexts,
    extract: extractPageText,
    idle: whenIdle,
    ...overrides,
  };
  let job: Job | null = null;

  function run(source: FullTextSource): Job {
    const { docId, doc } = source;
    const total = Math.max(0, Math.floor(doc.numPages) || 0);
    const pages = new Array<PageText | undefined>(total).fill(undefined);
    const current: Job = {
      source,
      total,
      done: 0,
      urgent: false,
      cancelled: false,
      listeners: new Set(),
      finished: Promise.resolve([]),
    };
    const report = (): void =>
      current.listeners.forEach((listener) => listener(current.done, total));
    const closed = (): Error => new Error('reader: the document was closed while it was read');

    current.finished = (async () => {
      // What an earlier visit already read. A cache that fails costs time, not the text.
      for (const record of await deps.load(docId).catch(() => [])) {
        const at = record.page - 1;
        if (Number.isInteger(at) && at >= 0 && at < total && !pages[at]) {
          pages[at] = { text: record.text, hasText: record.hasText };
          current.done++;
        }
      }
      if (current.cancelled) throw closed();
      report();

      let batch: PageTextRecord[] = [];
      const flush = async (): Promise<void> => {
        if (batch.length === 0) return;
        const records = batch;
        batch = [];
        await Promise.resolve(deps.store(docId, records)).catch(() => false);
      };
      for (let page = 1; page <= total; page++) {
        if (pages[page - 1]) continue;
        if (!current.urgent) await deps.idle();
        if (current.cancelled) throw closed();
        let text: PageText;
        try {
          text = await deps.extract(doc, page);
          batch.push({ docId, page, ...text });
        } catch {
          if (current.cancelled) throw closed();
          // A page pdf.js cannot read has no text to offer; it is not cached, so a later
          // visit tries it again.
          text = { text: '', hasText: false };
        }
        pages[page - 1] = text;
        current.done++;
        if (batch.length >= FULL_TEXT_BATCH) await flush();
        report();
      }
      await flush();
      if (current.cancelled) throw closed();
      return pages as PageText[];
    })();
    // Nobody may be waiting when a closed document ends its reading.
    current.finished.catch(() => {});
    return current;
  }

  function begin(source: FullTextSource): Job {
    // The same file opened again is a new pdf.js document: the old one cannot be read from.
    if (job && job.source.docId === source.docId && job.source.doc === source.doc) return job;
    if (job) job.cancelled = true;
    job = run(source);
    return job;
  }

  return {
    start(source) {
      begin(source);
    },
    async all(source, onProgress) {
      const current = begin(source);
      current.urgent = true;
      if (!onProgress || current.done >= current.total) return current.finished;
      current.listeners.add(onProgress);
      onProgress(current.done, current.total);
      try {
        return await current.finished;
      } finally {
        current.listeners.delete(onProgress);
      }
    },
    progress: () => (job ? { docId: job.source.docId, done: job.done, total: job.total } : null),
    close() {
      if (job) job.cancelled = true;
      job = null;
    },
  };
}
