// @vitest-environment happy-dom
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../../../tests/ui-harness';
import type { Block } from '../api/claude-client';
import { GROUNDING_SEARCH } from '../api/prompts';
import type {
  assembleContext,
  assembleRelatedContext,
  ContextInput,
  DocumentContextParts,
} from './document-context';
import type { DocumentHistory } from './document-history';
import type { FullText } from './full-text';
import type { PageImage } from './page-image';
import type { PageText } from './page-text';
import { createDocumentSurface, partialNotice, type DocumentSurfaceHost } from './document-surface';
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

/** The input the surface hands to assembling for a selection on page 14 of the fake document. */
const ctxInput = (): ContextInput => ({
  name: 'paper.pdf',
  pageCount: 68,
  currentPage: 14,
  stop: 'all',
});

describe('createDocumentSurface: whole document with the full text', () => {
  const TOP = { ...CONFIG, readerContext: 5 };
  const TEXTS: PageText[] = [
    { text: 'Title page.', hasText: true },
    { text: 'Contents.', hasText: true },
  ];

  /** What assembling with related pages would return: page 14 and `related` pages after it. */
  const relatedParts = (input: ContextInput, related: number[]): DocumentContextParts => ({
    ...partsOf(input, true),
    first: 10,
    last: 20,
    related: related.map((page) => ({ page, text: `Text of page ${page}.` })),
  });

  function setupWhole(related: number[] = [1, 2, 40]) {
    const base = setup();
    let gate: Promise<void> | null = null;
    const fullText = {
      start: vi.fn(),
      all: vi.fn<FullText['all']>(async (_source, onProgress) => {
        onProgress?.(312, 756);
        // Held back when a test wants to look at the waiting state.
        if (gate) await gate;
        return TEXTS;
      }),
      progress: () => null,
      close: vi.fn(),
    } satisfies FullText;
    const assembleRelated = vi.fn<typeof assembleRelatedContext>(async (input) =>
      relatedParts(input, related),
    );
    const surface = createDocumentSurface(base.host, {
      assemble: base.assemble,
      debug: base.debug,
      renderRegion: base.renderRegion,
      fullText,
      assembleRelated,
    });
    return {
      ...base,
      surface,
      fullText,
      assembleRelated,
      /** Make the next `all` wait until the returned function is called. */
      hold: () => {
        let open!: () => void;
        gate = new Promise<void>((resolve) => (open = resolve));
        return () => {
          gate = null;
          open();
        };
      },
    };
  }

  it('waits for the text of the whole document, then assembles with related pages', async () => {
    const { surface, fullText, assembleRelated, assemble } = setupWhole();
    await surface.buildRequest(
      ctxOf('scaled dot-product attention'),
      'explain',
      undefined,
      TOP,
      [],
    );
    expect(fullText.all).toHaveBeenCalledTimes(1);
    expect(fullText.all.mock.calls[0]![0]).toMatchObject({ docId: DOC_ID, name: 'paper.pdf' });
    expect(assembleRelated).toHaveBeenCalledTimes(1);
    const [input, , texts, query] = assembleRelated.mock.calls[0]!;
    expect(input).toEqual({
      name: 'paper.pdf',
      pageCount: 68,
      currentPage: 14,
      stop: 'all',
      selectionImages: 0,
    });
    expect(texts).toBe(TEXTS);
    expect(query).toEqual({
      terms: ['scaled', 'dot', 'product', 'attention'],
      phrase: 'scaled dot product attention',
    });
    // The path without the full text is not taken.
    expect(assemble).not.toHaveBeenCalled();
  });

  it('a smaller stop does not touch the full text', async () => {
    const { surface, fullText, assembleRelated, assemble } = setupWhole();
    await surface.buildRequest(ctxOf(), 'explain', undefined, CONFIG, []);
    expect(fullText.all).not.toHaveBeenCalled();
    expect(assembleRelated).not.toHaveBeenCalled();
    expect(assemble).toHaveBeenCalledTimes(1);
  });

  it('looks for the highlight and the question; for a region, for the question only', async () => {
    const { surface, assembleRelated } = setupWhole();
    await surface.buildRequest(ctxOf('attention'), 'ask', 'How many heads are there?', TOP, []);
    expect(assembleRelated.mock.calls[0]![3]).toEqual({
      terms: ['attention', 'many', 'heads'],
      phrase: null,
    });
    const region: DocumentContext = {
      kind: 'region',
      highlight: 'Region, page 14',
      page: 14,
      rects: [[72, 500, 300, 700]],
      docId: DOC_ID,
    };
    await surface.buildRequest(region, 'ask', 'What does the dashed line show?', TOP, []);
    expect(assembleRelated.mock.calls[1]![3]).toEqual({
      terms: ['dashed', 'line', 'show'],
      phrase: null,
    });
    await surface.buildRequest({ ...region }, 'explain', undefined, TOP, []);
    // A region that is only explained has nothing to look for: its label is not a query.
    expect(assembleRelated.mock.calls[2]![3]).toEqual({ terms: [], phrase: null });
  });

  it('the request carries the related pages after the document block, and says so', async () => {
    const { surface } = setupWhole();
    const request = await surface.buildRequest(ctxOf('attention'), 'explain', undefined, TOP, []);
    const content = request.messages[0]!.content as Block[];
    const texts = content.map((block) => (block.type === 'text' ? block.text : '<image>'));
    expect(texts[2]!.split('\n')[1]).toBe(
      '[Pages 10–20 of 68 are included in full. Related pages from elsewhere follow the document.]',
    );
    expect(texts[3]).toBe(
      '[Pages from elsewhere in the document that mention the selection.]\n<related_pages>\n' +
        '<page number="1">Text of page 1.</page>\n<page number="2">Text of page 2.</page>\n' +
        '<page number="40">Text of page 40.</page>\n</related_pages>',
    );
    expect(request.notice).toBe(
      'Document too large to send whole. Used pages 10–20 and 3 related pages.',
    );
  });

  it('the notice counts the related pages: none, one, several', async () => {
    const notice = async (related: number[]) =>
      (await setupWhole(related).surface.buildRequest(ctxOf(), 'explain', undefined, TOP, []))
        .notice;
    expect(await notice([])).toBe('Document too large to send whole. Used pages 10–20.');
    expect(await notice([1])).toBe(
      'Document too large to send whole. Used pages 10–20 and 1 related page.',
    );
    expect(await notice([1, 2])).toBe(
      'Document too large to send whole. Used pages 10–20 and 2 related pages.',
    );
    expect(partialNotice({ ...partsOf(ctxInput(), true), related: undefined })).toBe(
      'Document too large to send whole. Used pages 14–14.',
    );
  });

  it('follow-ups keep the related pages of the first request; nothing is looked up again', async () => {
    const { surface, fullText, assembleRelated } = setupWhole();
    const ctx = ctxOf('attention');
    const first = await surface.buildRequest(ctx, 'explain', undefined, TOP, []);
    const followUp = await surface.buildRequest(ctx, 'explain', 'And the decoder?', TOP, [
      { answer: 'An answer.' },
    ]);
    expect(assembleRelated).toHaveBeenCalledTimes(1);
    expect(fullText.all).toHaveBeenCalledTimes(1);
    expect(followUp.messages[0]).toEqual(first.messages[0]);
  });

  it('a reopened thread looks again, for its stored quote and the new question', async () => {
    const { surface, assembleRelated } = setupWhole();
    // What the history hands back: a new context object with the stored quote.
    const reopened = ctxOf('scaled attention');
    await surface.buildRequest(reopened, 'explain', 'Which layer normalises it?', TOP, [
      { answer: 'The stored answer.' },
    ]);
    expect(assembleRelated.mock.calls[0]![3]).toEqual({
      terms: ['scaled', 'attention', 'layer', 'normalises'],
      phrase: 'scaled attention',
    });
  });

  it('while the document is still being read, the popover is told how far it is', async () => {
    const { surface, hold } = setupWhole();
    const said: Array<string | null> = [];
    const stop = surface.onPreparing!((text) => said.push(text));
    const release = hold();
    const pending = surface.buildRequest(ctxOf(), 'explain', undefined, TOP, []);
    await Promise.resolve();
    expect(said).toEqual(['Reading the document… 312 of 756']);
    release();
    await pending;
    expect(said).toEqual(['Reading the document… 312 of 756', null]);
    stop();
    await surface.buildRequest(ctxOf(), 'explain', undefined, TOP, []);
    expect(said).toHaveLength(2);
  });

  it('progress that reports the last page says nothing more', async () => {
    const { surface, fullText } = setupWhole();
    fullText.all.mockImplementationOnce(async (_source, onProgress) => {
      onProgress?.(755, 756);
      onProgress?.(756, 756);
      return TEXTS;
    });
    const said: Array<string | null> = [];
    surface.onPreparing!((text) => said.push(text));
    await surface.buildRequest(ctxOf(), 'explain', undefined, TOP, []);
    expect(said).toEqual(['Reading the document… 755 of 756', null, null]);
  });

  it('when the document closes while it is read, the request fails and can be asked again', async () => {
    const { surface, fullText } = setupWhole();
    fullText.all.mockRejectedValueOnce(new Error('reader: the document was closed'));
    const said: Array<string | null> = [];
    surface.onPreparing!((text) => said.push(text));
    const ctx = ctxOf();
    await expect(surface.buildRequest(ctx, 'explain', undefined, TOP, [])).rejects.toThrow(
      /closed/,
    );
    expect(said).toEqual([null]);
    await expect(surface.buildRequest(ctx, 'explain', undefined, TOP, [])).resolves.toBeTruthy();
    expect(fullText.all).toHaveBeenCalledTimes(2);
  });
});
