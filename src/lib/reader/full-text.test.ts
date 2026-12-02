import { describe, expect, it, vi } from 'vitest';
import type { PageTextRecord } from './db';
import {
  createFullText,
  FULL_TEXT_BATCH,
  type FullTextDeps,
  type FullTextSource,
} from './full-text';
import type { PageText, TextSource } from './page-text';

const DOC_ID = 'd'.repeat(64);

/** A document of `pages` pages; the fake extraction answers "Text of page n." */
function sourceOf(pages: number, docId = DOC_ID): FullTextSource {
  return { docId, doc: { numPages: pages } as unknown as TextSource & { numPages: number } };
}

/**
 * Fake dependencies with a hand-driven idle: each `tick()` lets one background page through.
 */
function setup(cached: PageTextRecord[] = [], failing: number[] = []) {
  const waiting: Array<() => void> = [];
  const stored: PageTextRecord[][] = [];
  const deps = {
    load: vi.fn(async () => cached),
    store: vi.fn(async (_docId: string, records: PageTextRecord[]) => {
      stored.push(records);
      return true;
    }),
    extract: vi.fn(async (_doc: TextSource, page: number): Promise<PageText> => {
      if (failing.includes(page)) throw new Error('broken page');
      return { text: `Text of page ${page}.`, hasText: true };
    }),
    idle: vi.fn(() => new Promise<void>((resolve) => waiting.push(resolve))),
  } satisfies FullTextDeps;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const tick = async (count = 1): Promise<void> => {
    for (let i = 0; i < count; i++) {
      await settle();
      waiting.shift()?.();
    }
    await settle();
  };
  const extracted = (): number[] => deps.extract.mock.calls.map((call) => call[1]);
  return { fullText: createFullText(deps), deps, stored, tick, settle, extracted };
}

describe('createFullText: reading in the background', () => {
  it('reads one page each time the page has time to spare', async () => {
    const { fullText, tick, settle, extracted } = setup();
    fullText.start(sourceOf(5));
    await settle();
    expect(extracted()).toEqual([]);
    expect(fullText.progress()).toEqual({ docId: DOC_ID, done: 0, total: 5 });
    await tick();
    expect(extracted()).toEqual([1]);
    await tick(2);
    expect(extracted()).toEqual([1, 2, 3]);
    expect(fullText.progress()).toEqual({ docId: DOC_ID, done: 3, total: 5 });
  });

  it('starting again for the same document changes nothing', async () => {
    const { fullText, deps, tick } = setup();
    const source = sourceOf(3);
    fullText.start(source);
    fullText.start(source);
    await tick(3);
    expect(deps.load).toHaveBeenCalledTimes(1);
    expect(deps.extract).toHaveBeenCalledTimes(3);
  });

  it('writes what it read to the cache in batches, and the rest at the end', async () => {
    const pages = FULL_TEXT_BATCH + 5;
    const { fullText, stored, tick } = setup();
    fullText.start(sourceOf(pages));
    await tick(FULL_TEXT_BATCH);
    expect(stored.map((batch) => batch.length)).toEqual([FULL_TEXT_BATCH]);
    await tick(5);
    expect(stored.map((batch) => batch.length)).toEqual([FULL_TEXT_BATCH, 5]);
    expect(stored[0]![0]).toEqual({
      docId: DOC_ID,
      page: 1,
      text: 'Text of page 1.',
      hasText: true,
    });
    expect(stored[1]!.at(-1)!.page).toBe(pages);
  });

  it('starts from what an earlier visit already read', async () => {
    const cached: PageTextRecord[] = [1, 2, 4].map((page) => ({
      docId: DOC_ID,
      page,
      text: `Cached ${page}.`,
      hasText: true,
    }));
    const { fullText, stored, tick, extracted } = setup(cached);
    const source = sourceOf(5);
    fullText.start(source);
    await tick(2);
    expect(extracted()).toEqual([3, 5]);
    const texts = await fullText.all(source);
    expect(texts.map((page) => page.text)).toEqual([
      'Cached 1.',
      'Cached 2.',
      'Text of page 3.',
      'Cached 4.',
      'Text of page 5.',
    ]);
    // Only the pages that were read now are written.
    expect(stored.flat().map((record) => record.page)).toEqual([3, 5]);
  });

  it('a document that is in the cache already is ready without reading a page', async () => {
    const cached: PageTextRecord[] = [1, 2].map((page) => ({
      docId: DOC_ID,
      page,
      text: `Cached ${page}.`,
      hasText: page === 1,
    }));
    const { fullText, deps } = setup(cached);
    const texts = await fullText.all(sourceOf(2));
    expect(texts).toEqual([
      { text: 'Cached 1.', hasText: true },
      { text: 'Cached 2.', hasText: false },
    ]);
    expect(deps.extract).not.toHaveBeenCalled();
    expect(deps.store).not.toHaveBeenCalled();
  });
});

describe('createFullText: a question that needs the text', () => {
  it('stops waiting for idle time and resolves with every page in page order', async () => {
    const { fullText, deps, tick } = setup();
    const source = sourceOf(6);
    fullText.start(source);
    await tick(2);
    const idleCalls = deps.idle.mock.calls.length;
    const pending = fullText.all(source);
    // The page that was already waiting for idle time is let through; no later page waits.
    await tick();
    const texts = await pending;
    expect(texts.map((page) => page.text)).toEqual(
      [1, 2, 3, 4, 5, 6].map((page) => `Text of page ${page}.`),
    );
    expect(deps.idle.mock.calls.length).toBe(idleCalls);
  });

  it('starts the reading itself when nothing started it', async () => {
    const { fullText, deps } = setup();
    const texts = await fullText.all(sourceOf(3));
    expect(texts).toHaveLength(3);
    expect(deps.idle).not.toHaveBeenCalled();
  });

  it('says how far the reading is, from the moment it is asked', async () => {
    const { fullText, tick } = setup();
    const source = sourceOf(5);
    fullText.start(source);
    await tick(2);
    const seen: Array<[number, number]> = [];
    const pending = fullText.all(source, (done, total) => seen.push([done, total]));
    expect(seen).toEqual([[2, 5]]);
    await tick();
    await pending;
    expect(seen).toEqual([
      [2, 5],
      [3, 5],
      [4, 5],
      [5, 5],
    ]);
  });

  it('reports no progress when the text is complete already', async () => {
    const { fullText } = setup();
    const source = sourceOf(2);
    await fullText.all(source);
    const progress = vi.fn();
    await fullText.all(source, progress);
    expect(progress).not.toHaveBeenCalled();
  });

  it('a page that cannot be read has no text, is not cached, and does not stop the rest', async () => {
    const { fullText, stored } = setup([], [2]);
    const texts = await fullText.all(sourceOf(3));
    expect(texts[1]).toEqual({ text: '', hasText: false });
    expect(texts[2]!.text).toBe('Text of page 3.');
    expect(stored.flat().map((record) => record.page)).toEqual([1, 3]);
  });

  it('a cache that cannot be read or written costs nothing but the caching', async () => {
    const { fullText, deps } = setup();
    deps.load.mockRejectedValueOnce(new Error('no database'));
    deps.store.mockRejectedValue(new Error('quota'));
    const texts = await fullText.all(sourceOf(2));
    expect(texts.map((page) => page.hasText)).toEqual([true, true]);
  });
});

describe('createFullText: another document, or none', () => {
  it('closing stops the reading, and a waiting question is told', async () => {
    const { fullText, tick, extracted } = setup();
    const source = sourceOf(8);
    fullText.start(source);
    await tick(2);
    const outcome = fullText.all(source).then(
      () => 'resolved',
      (error: unknown) => String(error),
    );
    fullText.close();
    // The page that was waiting for idle time gets it, and finds the document closed.
    await tick();
    expect(await outcome).toMatch(/closed/);
    await tick(3);
    expect(extracted().length).toBeLessThanOrEqual(3);
    expect(fullText.progress()).toBeNull();
  });

  it('another document replaces the one being read', async () => {
    const { fullText, deps, tick, extracted } = setup();
    fullText.start(sourceOf(8));
    await tick(2);
    const other = sourceOf(2, 'e'.repeat(64));
    const texts = await fullText.all(other);
    expect(texts).toHaveLength(2);
    expect(fullText.progress()).toEqual({ docId: other.docId, done: 2, total: 2 });
    const before = extracted().length;
    await tick(4);
    // The first document is not read any further.
    expect(extracted().length).toBeLessThanOrEqual(before + 1);
    expect(deps.load).toHaveBeenCalledTimes(2);
  });

  it('the same file opened again is read through its new document object', async () => {
    const { fullText, deps } = setup();
    await fullText.all(sourceOf(2));
    await fullText.all(sourceOf(2));
    expect(deps.load).toHaveBeenCalledTimes(2);
  });
});
