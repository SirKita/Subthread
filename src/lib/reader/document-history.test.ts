import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllDocThreads, listDocThreads } from './db';
import {
  createDocumentHistory,
  fromThreadRef,
  toThreadRef,
  type DocumentThread,
} from './document-history';
import type { DocumentContext } from './selection';

const DOC = 'd'.repeat(64);
const textCtx = (page = 14): DocumentContext => ({
  kind: 'text',
  highlight: 'scaled dot-product attention',
  page,
  rects: [
    [72, 700, 300, 714],
    [72, 684, 180, 698],
  ],
  docId: DOC,
});
const regionCtx = (page = 3): DocumentContext => ({
  kind: 'region',
  highlight: `Region, page ${page}`,
  page,
  rects: [[100, 200, 400, 500]],
  docId: DOC,
});
const thread = (id: string, ctx: DocumentContext, updatedAt = 5000): DocumentThread => ({
  id,
  createdAt: 1000,
  updatedAt,
  mode: 'explain',
  highlight: ctx.highlight,
  ctx,
  exchanges: [
    { answer: 'An answer.', sources: [{ url: 'https://example.com/a', title: 'A' }] },
    { question: 'And why?', answer: 'Because.' },
  ],
});

beforeEach(async () => {
  await clearAllDocThreads();
});

describe('what is stored for a thread', () => {
  it('a text thread: docId, page, kind, rects, the quote, the exchanges and their sources', () => {
    expect(toThreadRef(thread('t1', textCtx()))).toEqual({
      id: 't1',
      docId: DOC,
      page: 14,
      kind: 'text',
      rects: [
        [72, 700, 300, 714],
        [72, 684, 180, 698],
      ],
      quote: 'scaled dot-product attention',
      mode: 'explain',
      createdAt: 1000,
      updatedAt: 5000,
      exchanges: [
        { answer: 'An answer.', sources: [{ url: 'https://example.com/a', title: 'A' }] },
        { question: 'And why?', answer: 'Because.' },
      ],
    });
  });

  it('a region thread quotes nothing: its label is made again when it is read', () => {
    const record = toThreadRef(thread('t2', regionCtx()));
    expect(record).not.toHaveProperty('quote');
    expect(JSON.stringify(record)).not.toContain('Region, page');
    expect(record).toMatchObject({ kind: 'region', page: 3, rects: [[100, 200, 400, 500]] });
    expect(fromThreadRef(record).ctx.highlight).toBe('Region, page 3');
  });

  it('holds a reference only: these keys and no others', () => {
    expect(Object.keys(toThreadRef(thread('t1', textCtx()))).sort()).toEqual([
      'createdAt',
      'docId',
      'exchanges',
      'id',
      'kind',
      'mode',
      'page',
      'quote',
      'rects',
      'updatedAt',
    ]);
    // Anything else an exchange might carry is not kept.
    const extra = thread('t3', textCtx());
    (extra.exchanges[0] as unknown as Record<string, unknown>).image = 'BASE64';
    expect(JSON.stringify(toThreadRef(extra))).not.toContain('BASE64');
  });

  it('comes back as the thread and context it was', () => {
    for (const original of [thread('t1', textCtx()), thread('t2', regionCtx())]) {
      expect(fromThreadRef(toThreadRef(original))).toEqual(original);
    }
  });
});

describe('createDocumentHistory', () => {
  it('saves under the document of the context and lists newest first', async () => {
    const history = createDocumentHistory();
    expect(history.sourceIdOf(textCtx())).toBe(DOC);
    expect(await history.save(thread('t1', textCtx(), 100))).toBe(true);
    expect(await history.save(thread('t2', regionCtx(), 300))).toBe(true);
    expect(await history.save(thread('t3', textCtx(9), 200))).toBe(true);
    const listed = await history.list(DOC);
    expect(listed.map((t) => t.id)).toEqual(['t2', 't3', 't1']);
    expect(listed[0]!.ctx).toEqual(regionCtx());
    expect(await history.list('another-document')).toEqual([]);
  });

  it('a follow-up updates the stored thread in place', async () => {
    const history = createDocumentHistory();
    const first = thread('t1', textCtx(), 100);
    await history.save({ ...first, exchanges: first.exchanges.slice(0, 1) });
    await history.save({ ...first, updatedAt: 200 });
    const stored = await listDocThreads(DOC);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.exchanges).toHaveLength(2);
  });

  it('removes one thread and clears the document', async () => {
    const history = createDocumentHistory();
    await history.save(thread('t1', textCtx(), 100));
    await history.save(thread('t2', textCtx(), 200));
    await history.remove(DOC, 't1');
    expect((await history.list(DOC)).map((t) => t.id)).toEqual(['t2']);
    await history.clear(DOC);
    expect(await history.list(DOC)).toEqual([]);
  });

  it('announces every change with the document it concerns', async () => {
    const history = createDocumentHistory();
    const changes = vi.fn();
    const stop = history.onChange(changes);
    await history.save(thread('t1', textCtx()));
    await history.remove(DOC, 't1');
    await history.clear(DOC);
    expect(changes.mock.calls).toEqual([[DOC], [DOC], [DOC]]);
    stop();
    await history.save(thread('t2', textCtx()));
    expect(changes).toHaveBeenCalledTimes(3);
  });

  it('knows which contexts belong to a saved thread: saved here, or read back', async () => {
    const history = createDocumentHistory();
    const ctx = textCtx();
    expect(history.isSaved(ctx)).toBe(false);
    await history.save(thread('t1', ctx));
    expect(history.isSaved(ctx)).toBe(true);
    const [listed] = await history.list(DOC);
    expect(history.isSaved(listed!.ctx)).toBe(true);
    expect(history.isSaved(textCtx())).toBe(false); // equal, but another selection
  });

  it('labels a row with its page and the clear button with the document', () => {
    const history = createDocumentHistory();
    expect(history.rowLabel!(thread('t1', textCtx(14)))).toBe('p. 14');
    expect(history.clearLabel).toBe('Clear history for this document');
    expect(history.emptyLabel).toBe('No side questions about this document yet.');
  });

  it('passes an opened thread on to be brought into view', () => {
    const reveal = vi.fn();
    const history = createDocumentHistory({ reveal });
    const opened = thread('t1', textCtx());
    history.reveal!(opened);
    expect(reveal).toHaveBeenCalledExactlyOnceWith(opened);
  });

  it('a save that fails resolves false and announces nothing', async () => {
    const history = createDocumentHistory();
    const changes = vi.fn();
    history.onChange(changes);
    const broken = thread('t1', textCtx());
    // IndexedDB cannot store a function: the write is rejected.
    (broken.ctx.rects as unknown[]).push(() => {});
    expect(await history.save(broken)).toBe(false);
    expect(changes).not.toHaveBeenCalled();
    expect(history.isSaved(broken.ctx)).toBe(false);
  });
});

describe('createDocumentHistory: where an opened thread is', () => {
  it('hands back what the reader answers, for the popover to stand there', () => {
    const place = { top: 200, bottom: 214, left: 300, right: 314, width: 14, height: 14 };
    const history = createDocumentHistory({ reveal: () => place });
    const opened: DocumentThread = {
      id: 't1',
      createdAt: 1,
      updatedAt: 2,
      mode: 'explain',
      highlight: 'a passage',
      ctx: { kind: 'text', highlight: 'a passage', page: 3, rects: [[1, 2, 3, 4]], docId: 'd' },
      exchanges: [{ answer: 'An answer.' }],
    };
    expect(history.reveal!(opened)).toBe(place);
    expect(createDocumentHistory({ reveal: () => {} }).reveal!(opened)).toBeUndefined();
  });
});
