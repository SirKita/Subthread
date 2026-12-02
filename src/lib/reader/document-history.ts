// The reader's history as a SurfaceHistory: threads are filed under the document they are
// about (its docId), in IndexedDB (db.ts). What is stored is a reference to a place in the
// document plus the exchanges; the context is rebuilt from that when a thread is reopened.
import type { SurfaceHistory, ThreadRecord } from '../history/surface-history';
import { t } from '../i18n';
import type { AnchorRect } from '../../ui/types';
import {
  clearDocThreads,
  deleteDocThread,
  listDocThreads,
  putDocThread,
  type ThreadRefRecord,
} from './db';
import { regionLabel } from './region';
import type { DocumentContext } from './selection';

export type DocumentThread = ThreadRecord<DocumentContext>;

/** What goes into the store for a thread: no page text, no image, no label. */
export function toThreadRef(thread: DocumentThread): ThreadRefRecord {
  const { ctx } = thread;
  return {
    id: thread.id,
    docId: ctx.docId,
    page: ctx.page,
    kind: ctx.kind,
    rects: ctx.rects,
    ...(ctx.kind === 'text' ? { quote: ctx.highlight } : {}),
    mode: thread.mode,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    exchanges: thread.exchanges.map((exchange) => ({
      ...(exchange.question !== undefined ? { question: exchange.question } : {}),
      answer: exchange.answer,
      ...(exchange.sources ? { sources: exchange.sources } : {}),
    })),
  };
}

/** A stored reference as the thread the popover opens. */
export function fromThreadRef(record: ThreadRefRecord): DocumentThread {
  const highlight = record.kind === 'text' ? (record.quote ?? '') : regionLabel(record.page);
  return {
    id: record.id,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    mode: record.mode,
    highlight,
    ctx: {
      kind: record.kind,
      highlight,
      page: record.page,
      rects: record.rects,
      docId: record.docId,
    },
    exchanges: record.exchanges,
  };
}

export interface DocumentHistory extends SurfaceHistory<DocumentContext> {
  /** Subscribe to threads being saved, deleted or cleared. Returns an unsubscribe function. */
  onChange(listener: (docId: string) => void): () => void;
  /** Whether this context is the context of a thread that is saved. */
  isSaved(ctx: DocumentContext): boolean;
}

export function createDocumentHistory(
  options: { reveal?: (thread: DocumentThread) => AnchorRect | void } = {},
): DocumentHistory {
  const listeners = new Set<(docId: string) => void>();
  const changed = (docId: string): void => listeners.forEach((listener) => listener(docId));
  // Contexts that belong to a saved thread: the ones saved here and the ones read back.
  const saved = new WeakSet<DocumentContext>();

  return {
    sourceIdOf: (ctx) => ctx.docId,
    async save(thread) {
      try {
        await putDocThread(toThreadRef(thread));
      } catch {
        return false;
      }
      saved.add(thread.ctx);
      changed(thread.ctx.docId);
      return true;
    },
    async list(docId) {
      const threads = (await listDocThreads(docId)).map(fromThreadRef);
      for (const thread of threads) saved.add(thread.ctx);
      return threads;
    },
    async remove(docId, threadId) {
      await deleteDocThread(threadId);
      changed(docId);
    },
    async clear(docId) {
      await clearDocThreads(docId);
      changed(docId);
    },
    rowLabel: (thread) => t('readerHistoryPage', String(thread.ctx.page)),
    clearLabel: t('readerHistoryClear'),
    emptyLabel: t('readerHistoryEmpty'),
    reveal: options.reveal,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isSaved: (ctx) => saved.has(ctx),
  };
}
