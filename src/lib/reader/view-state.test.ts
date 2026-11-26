import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDocuments, getDocument, putDocument, saveView, type DocRecord } from './db';
import {
  clampZoom,
  createViewSaver,
  DEFAULT_VIEW,
  MAX_ZOOM,
  MIN_ZOOM,
  normalizeView,
  sameView,
  type ViewState,
} from './view-state';

const VIEW: ViewState = { page: 12, top: 512.25, left: 36, scale: 1.5, spread: 'double' };

describe('normalizeView', () => {
  it('returns a valid stored view unchanged', () => {
    expect(normalizeView(VIEW, 68)).toEqual(VIEW);
    expect(normalizeView({ ...VIEW, scale: 'page-width', spread: 'cover' }, 68)).toEqual({
      ...VIEW,
      scale: 'page-width',
      spread: 'cover',
    });
  });

  it('keeps a position above or left of the page (negative or beyond the page box)', () => {
    const view = { ...VIEW, top: 900, left: -20 };
    expect(normalizeView(view, 68)).toEqual(view);
  });

  it('falls back to the default view for nothing or garbage', () => {
    for (const raw of [undefined, null, 'page 3', 42, []]) {
      expect(normalizeView(raw, 10)).toEqual(DEFAULT_VIEW);
    }
  });

  it('repairs each damaged field on its own and keeps the good ones', () => {
    expect(normalizeView({ ...VIEW, scale: 'huge' }, 68)).toEqual({ ...VIEW, scale: 'auto' });
    expect(normalizeView({ ...VIEW, scale: 0 }, 68)).toEqual({ ...VIEW, scale: 'auto' });
    expect(normalizeView({ ...VIEW, scale: NaN }, 68)).toEqual({ ...VIEW, scale: 'auto' });
    expect(normalizeView({ ...VIEW, spread: 3 }, 68)).toEqual({ ...VIEW, spread: 'single' });
    expect(normalizeView({ ...VIEW, top: '12' }, 68)).toEqual({ ...VIEW, top: null });
    expect(normalizeView({ ...VIEW, left: Infinity }, 68)).toEqual({ ...VIEW, left: null });
  });

  it('clamps the zoom factor to the supported range', () => {
    expect(normalizeView({ ...VIEW, scale: 40 }, 68).scale).toBe(MAX_ZOOM);
    expect(normalizeView({ ...VIEW, scale: 0.01 }, 68).scale).toBe(MIN_ZOOM);
    expect(clampZoom(1.25)).toBe(1.25);
  });

  it('clamps the page to the document and drops a position measured on another page', () => {
    // The file now has fewer pages than when the view was saved.
    expect(normalizeView(VIEW, 5)).toEqual({ ...VIEW, page: 5, top: null, left: null });
    expect(normalizeView({ ...VIEW, page: 0 }, 68)).toEqual({
      ...VIEW,
      page: 1,
      top: null,
      left: null,
    });
    expect(normalizeView({ ...VIEW, page: 'twelve' }, 68)).toEqual({
      ...VIEW,
      page: 1,
      top: null,
      left: null,
    });
  });

  it('treats an unknown page count as a one-page document', () => {
    expect(normalizeView(VIEW, 0).page).toBe(1);
    expect(normalizeView(VIEW, NaN).page).toBe(1);
  });
});

describe('sameView', () => {
  it('compares every field', () => {
    expect(sameView(VIEW, { ...VIEW })).toBe(true);
    for (const change of [
      { page: 13 },
      { top: 0 },
      { left: null },
      { scale: 'auto' as const },
      { spread: 'single' as const },
    ]) {
      expect(sameView(VIEW, { ...VIEW, ...change })).toBe(false);
    }
  });
});

describe('createViewSaver (debounced saving)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('saves once, with the latest view, after the reader has been still', () => {
    const save = vi.fn();
    const saver = createViewSaver(save, 400);

    for (let page = 1; page <= 5; page++) {
      saver.schedule({ ...VIEW, page });
      vi.advanceTimersByTime(399);
    }
    expect(save).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ ...VIEW, page: 5 });

    vi.advanceTimersByTime(5000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('flush saves a pending view at once and nothing when idle', () => {
    const save = vi.fn();
    const saver = createViewSaver(save, 400);
    saver.flush();
    expect(save).not.toHaveBeenCalled();

    saver.schedule(VIEW);
    saver.flush();
    expect(save).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('cancel drops a pending view', () => {
    const save = vi.fn();
    const saver = createViewSaver(save, 400);
    saver.schedule(VIEW);
    saver.cancel();
    vi.advanceTimersByTime(1000);
    saver.flush();
    expect(save).not.toHaveBeenCalled();
  });
});

describe('view state save and restore through the store', () => {
  const stored: DocRecord = {
    docId: 'a'.repeat(64),
    name: 'paper.pdf',
    size: 123_456,
    pageCount: 68,
    lastOpened: 1_700_000_000_000,
    view: { ...DEFAULT_VIEW },
  };

  beforeEach(async () => {
    await clearDocuments();
    await putDocument(stored);
  });

  it('restores exactly the view that was saved', async () => {
    await saveView(stored.docId, VIEW);
    const reopened = await getDocument(stored.docId);
    expect(normalizeView(reopened!.view, reopened!.pageCount)).toEqual(VIEW);
  });

  it('a debounced burst of changes ends as one stored view, the last one', async () => {
    vi.useFakeTimers();
    const writes: Promise<boolean>[] = [];
    const saver = createViewSaver((view) => writes.push(saveView(stored.docId, view)), 400);
    for (let page = 2; page <= 30; page++) saver.schedule({ ...VIEW, page });
    vi.advanceTimersByTime(400);
    vi.useRealTimers();

    expect(writes).toHaveLength(1);
    await Promise.all(writes);
    expect((await getDocument(stored.docId))!.view).toEqual({ ...VIEW, page: 30 });
  });

  it('a first open has no saved view and starts at the default', async () => {
    expect(normalizeView((await getDocument('b'.repeat(64)))?.view, 10)).toEqual(DEFAULT_VIEW);
  });
});
