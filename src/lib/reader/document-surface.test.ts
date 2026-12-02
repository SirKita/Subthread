// @vitest-environment happy-dom
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../../../tests/ui-harness';
import type { Block } from '../api/claude-client';
import { GROUNDING_SEARCH } from '../api/prompts';
import type { assembleContext, ContextInput, DocumentContextParts } from './document-context';
import type { DocumentHistory } from './document-history';
import type { PageImage } from './page-image';
import { createDocumentSurface, type DocumentSurfaceHost } from './document-surface';
import type { DocumentContext } from './selection';

const DOC_ID = 'a'.repeat(64);
const ctxOf = (highlight = 'attention', page = 14): DocumentContext => ({
  kind: 'text',
  highlight,
  page,
  rects: [[50, 100, 250, 114]],
  docId: DOC_ID,
});

/** What assembling would return for `input`: the current page as image and text. */
const partsOf = (input: ContextInput, partial = false): DocumentContextParts => ({
  name: input.name,
  pageCount: input.pageCount,
  currentPage: input.currentPage,
  pages: [
    {
      page: input.currentPage,
      text: `Text of page ${input.currentPage}.`,
      image: {
        page: input.currentPage,
        mediaType: 'image/webp',
        data: 'IMAGE',
        width: 1108,
        height: 1568,
        tokens: 2240,
      },
      scanned: false,
      omitted: false,
    },
  ],
  first: input.currentPage,
  last: input.currentPage,
  partial,
  imageCount: 1,
  estimatedTokens: 2300,
});

/** A history that only remembers which contexts are saved and can announce a change. */
function fakeHistory() {
  const saved = new Set<DocumentContext>();
  const listeners = new Set<(docId: string) => void>();
  const history: DocumentHistory = {
    sourceIdOf: (ctx) => ctx.docId,
    save: async () => true,
    list: async () => [],
    remove: async () => {},
    clear: async () => {},
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isSaved: (ctx) => saved.has(ctx),
  };
  return Object.assign(history, {
    saved,
    emit: (docId: string) => listeners.forEach((listener) => listener(docId)),
  });
}

function setup(options: { partial?: boolean; docId?: string | null } = {}) {
  const open = { docId: options.docId === undefined ? DOC_ID : options.docId };
  const assemble = vi.fn<typeof assembleContext>(async (input) => partsOf(input, options.partial));
  const debug = vi.fn<(label: string, counters: Record<string, number>) => void>();
  const stop = vi.fn();
  const host: DocumentSurfaceHost = {
    container: document.createElement('div'),
    current: () =>
      open.docId
        ? { docId: open.docId, name: 'paper.pdf', doc: { numPages: 68 } as PDFDocumentProxy }
        : null,
    toPdfRects: () => [],
    onViewChange: vi.fn(() => stop),
    showPending: vi.fn(),
  };
  const renderRegion = vi.fn(async (_doc: PDFDocumentProxy, page: number): Promise<PageImage> => ({
    page,
    mediaType: 'image/webp',
    data: 'CROP',
    width: 400,
    height: 200,
    tokens: 120,
  }));
  return {
    surface: createDocumentSurface(host, { assemble, debug, renderRegion }),
    assemble,
    debug,
    renderRegion,
    host,
    stop,
    open,
  };
}

describe('createDocumentSurface', () => {
  it('assembles the pages of the open document with the stop from the setting', async () => {
    const { surface, assemble } = setup();
    await surface.buildRequest(ctxOf(), 'explain', undefined, CONFIG, []);
    expect(assemble.mock.calls[0]![0]).toEqual({
      name: 'paper.pdf',
      pageCount: 68,
      currentPage: 14,
      stop: 5,
      selectionImages: 0,
    });
    await surface.buildRequest(ctxOf(), 'explain', undefined, { ...CONFIG, readerContext: 5 }, []);
    expect(assemble.mock.calls[1]![0].stop).toBe('all');
  });

  it('builds the document request, with the search sentences only while search is on', async () => {
    const { surface } = setup();
    const off = await surface.buildRequest(ctxOf(), 'ask', 'Why?', CONFIG, []);
    const on = await surface.buildRequest(
      ctxOf(),
      'ask',
      'Why?',
      { ...CONFIG, webSearch: true },
      [],
    );
    const blocks = off.messages[0]!.content as Block[];
    expect(blocks.map((block) => block.type)).toEqual(['text', 'image', 'text', 'text']);
    expect((blocks[3] as { text: string }).text).toMatch(
      /<highlight page="14">attention<\/highlight>\n\nWhy\?$/,
    );
    expect(off.system).toContain('built into a PDF reader');
    expect(off.system).not.toContain(GROUNDING_SEARCH);
    expect(on.system).toContain(GROUNDING_SEARCH);
    expect('notice' in off).toBe(false);
  });

  it('assembles once per selection: a follow-up resends the identical first message', async () => {
    const { surface, assemble } = setup();
    const ctx = ctxOf();
    const first = await surface.buildRequest(ctx, 'explain', undefined, CONFIG, []);
    const followUp = await surface.buildRequest(ctx, 'explain', 'And then?', CONFIG, [
      { answer: 'An answer.' },
    ]);
    expect(assemble).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(followUp.messages[0])).toBe(JSON.stringify(first.messages[0]));
    expect(followUp.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    // Another selection is another context.
    await surface.buildRequest(ctxOf('other words', 15), 'explain', undefined, CONFIG, []);
    expect(assemble).toHaveBeenCalledTimes(2);
  });

  it('rejects, without reading anything, when the document of the selection is not open', async () => {
    const closed = setup({ docId: null });
    await expect(
      closed.surface.buildRequest(ctxOf(), 'explain', undefined, CONFIG, []),
    ).rejects.toThrow();
    const other = setup({ docId: 'b'.repeat(64) });
    await expect(
      other.surface.buildRequest(ctxOf(), 'explain', undefined, CONFIG, []),
    ).rejects.toThrow();
    expect(closed.assemble).not.toHaveBeenCalled();
    expect(other.assemble).not.toHaveBeenCalled();
  });

  it('does not remember a failed attempt: asking again tries again', async () => {
    const { surface, assemble } = setup();
    assemble.mockRejectedValueOnce(new Error('render failed'));
    const ctx = ctxOf();
    await expect(surface.buildRequest(ctx, 'explain', undefined, CONFIG, [])).rejects.toThrow(
      'render failed',
    );
    const second = await surface.buildRequest(ctx, 'explain', undefined, CONFIG, []);
    expect(assemble).toHaveBeenCalledTimes(2);
    expect(second.messages).toHaveLength(1);
  });

  it('tells the popover when the whole document did not fit', async () => {
    const { surface } = setup({ partial: true });
    const request = await surface.buildRequest(
      ctxOf(),
      'explain',
      undefined,
      { ...CONFIG, readerContext: 5 },
      [],
    );
    // The fake sends page 14 alone; the range is what was really used.
    expect(request.notice).toBe('Document too large to send whole. Used pages 14–14.');
  });

  it('logs the usage counters of an answer, and nothing else', async () => {
    const { surface, debug } = setup();
    const ctx = ctxOf('a private sentence');
    await surface.buildRequest(ctx, 'explain', undefined, CONFIG, []);
    surface.onAnswer!(ctx, {
      input_tokens: 2400,
      output_tokens: 60,
      cache_creation_input_tokens: 2300,
      cache_read_input_tokens: 0,
    });
    surface.onAnswer!(ctx, undefined);
    expect(debug.mock.calls).toEqual([
      [
        '[subthread] reader answer',
        { input: 2400, output: 60, cacheRead: 0, cacheWrite: 2300, images: 1, pages: 1 },
      ],
      [
        '[subthread] reader answer',
        { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, images: 1, pages: 1 },
      ],
    ]);
    expect(JSON.stringify(debug.mock.calls)).not.toContain('private');
  });

  it('files history under the open document, and the icon opens it only with a document', () => {
    const open = setup();
    expect(open.surface.historySourceId()).toBe(DOC_ID);
    expect(open.surface.canOpenHistory!()).toBe(true);
    const closed = setup({ docId: null });
    expect(closed.surface.historySourceId()).toBeUndefined();
    expect(closed.surface.canOpenHistory!()).toBe(false);
  });

  it('keeps threads in the history it is given, and none without one', () => {
    expect(setup().surface.history).toBeUndefined();
    const history = fakeHistory();
    const host = setup().host;
    expect(createDocumentSurface(host, { history }).history).toBe(history);
  });

  it('a selection is pending only until a saved thread marks it', () => {
    const history = fakeHistory();
    const { host } = setup();
    const surface = createDocumentSurface(host, { history });
    const shown = (): unknown => vi.mocked(host.showPending!).mock.calls.at(-1)?.[0];
    const ctx = ctxOf();

    surface.onActiveContext!(ctx);
    expect(shown()).toBe(ctx);
    // The first answer is saved: from now on the thread's own mark shows the place.
    history.saved.add(ctx);
    history.emit(DOC_ID);
    expect(shown()).toBeNull();
    // A thread reopened from the list is saved from the start.
    surface.onActiveContext!(null);
    surface.onActiveContext!(ctx);
    expect(shown()).toBeNull();
    // Deleted while its popover is open: it is an unsaved selection again.
    history.saved.delete(ctx);
    history.emit(DOC_ID);
    expect(shown()).toBe(ctx);
  });

  it('has no input guard and no PDF reader button, and passes view changes on', () => {
    const { surface, host, stop } = setup();
    expect(surface.inputGuard).toBe(false);
    expect(surface.readerButton).toBe(false);
    const listener = vi.fn();
    expect(surface.onViewChange!(listener)).toBe(stop);
    expect(host.onViewChange).toHaveBeenCalledExactlyOnceWith(listener);
  });

  it('a region is sent as a picture of it, after the pages, and takes an image place', async () => {
    const { surface, assemble, renderRegion, debug } = setup();
    const ctx: DocumentContext = {
      kind: 'region',
      highlight: 'Region, page 14',
      page: 14,
      rects: [[72, 500, 300, 640]],
      docId: DOC_ID,
    };
    const request = await surface.buildRequest(ctx, 'explain', undefined, CONFIG, []);
    expect(assemble.mock.calls[0]![0]).toMatchObject({ currentPage: 14, selectionImages: 1 });
    expect(renderRegion).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ numPages: 68 }),
      14,
      [72, 500, 300, 640],
    );
    const blocks = request.messages[0]!.content as Block[];
    expect(blocks.map((block) => block.type)).toEqual([
      'text',
      'image',
      'text',
      'text',
      'image',
      'text',
    ]);
    expect(blocks[3]).toEqual({ type: 'text', text: 'Selected region (from page 14):' });
    expect(blocks[4]).toMatchObject({ type: 'image', source: { data: 'CROP' } });
    expect((blocks[5] as { text: string }).text).toBe(
      '<selection page="14" kind="region">[sent as the image above]</selection>\n\nExplain the selected region as used in this document.',
    );
    // The label is for the popover header: it is not sent.
    expect(JSON.stringify(request)).not.toContain('Region, page 14');

    // A follow-up reuses the crop: one rendering per selection.
    await surface.buildRequest(ctx, 'explain', 'And the axis?', CONFIG, [{ answer: 'A chart.' }]);
    expect(renderRegion).toHaveBeenCalledTimes(1);

    surface.onAnswer!(ctx, undefined);
    expect(debug.mock.calls.at(-1)![1]).toMatchObject({ images: 2, pages: 1 });
  });

  it('a text selection asks for no image place and renders no region', async () => {
    const { surface, assemble, renderRegion } = setup();
    await surface.buildRequest(ctxOf(), 'explain', undefined, CONFIG, []);
    expect(assemble.mock.calls[0]![0].selectionImages).toBe(0);
    expect(renderRegion).not.toHaveBeenCalled();
  });

  it('hands the selection the UI is about to the reader, to be drawn on the page', () => {
    const { surface, host } = setup();
    const ctx = ctxOf();
    surface.onActiveContext!(ctx);
    surface.onActiveContext!(null);
    expect(vi.mocked(host.showPending!).mock.calls).toEqual([[ctx], [null]]);
  });

  it('extracts nothing from a selection outside the pages, or with no document open', () => {
    const outside = document.body.appendChild(document.createElement('p'));
    outside.textContent = 'not page text';
    const selection = {
      isCollapsed: false,
      rangeCount: 1,
      toString: () => 'not page text',
      getRangeAt: () => ({
        startContainer: outside.firstChild,
        endContainer: outside.firstChild,
        getClientRects: () => [],
      }),
    } as unknown as Selection;
    expect(setup().surface.adapter.extract(selection)).toBeNull();
    expect(setup({ docId: null }).surface.adapter.extract(selection)).toBeNull();
  });
});
