// The PDF reader as a Surface for the shared toolbar and popover: a selection in a page's text
// layer, or a region drawn on a page, becomes the context, and a request carries a window of
// pages around it.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Usage } from '../api/claude-client';
import { buildDocumentRequest, type DocumentSelection } from '../api/document-prompts';
import { t } from '../i18n';
import { readerContextStop } from '../storage/settings';
import type { Surface } from '../../ui/surface';
import { assembleContext, type ContextDeps, type DocumentContextParts } from './document-context';
import type { DocumentHistory } from './document-history';
import { measurePageImage, renderPageImage, type PageImage } from './page-image';
import { createPageImageCache, type PageImageCache } from './page-image-cache';
import { readPageText } from './page-text';
import { renderRegionImage } from './region';
import { extractSelection, type DocumentContext, type PdfRect } from './selection';

/** The document on screen. */
export interface OpenDocumentSource {
  docId: string;
  name: string;
  doc: PDFDocumentProxy;
}

/** What the surface needs from the reader page. */
export interface DocumentSurfaceHost {
  /** The element pdf.js renders pages into. */
  container: Element;
  /** The document on screen, or null when there is none. */
  current(): OpenDocumentSource | null;
  toPdfRects(page: number, rects: DOMRect[]): PdfRect[];
  /** Subscribe to the pages moving (scroll, zoom, layout, another document). */
  onViewChange(listener: () => void): () => void;
  /**
   * The selection the toolbar or the popover is about and that no saved thread marks yet, or
   * null. The reader draws it on the page, so it stays visible when focus moves to the popover.
   */
  showPending?(ctx: DocumentContext | null): void;
}

export function pdfContextDeps(source: OpenDocumentSource, images: PageImageCache): ContextDeps {
  return {
    readText: (page) => readPageText(source.docId, source.doc, page),
    measureImage: (page) => measurePageImage(source.doc, page),
    // One rendering per page and document: a later question sends the very same bytes.
    renderImage: (page) => images.get(source.docId, page, () => renderPageImage(source.doc, page)),
  };
}

/** Everything a request about one selection is built from. */
interface Prepared {
  parts: DocumentContextParts;
  selection: DocumentSelection;
}

/**
 * `assemble` is injectable for tests; the real one reads and renders pages of the open
 * document. `debug` receives the usage counters of each answer (numbers only).
 */
export function createDocumentSurface(
  host: DocumentSurfaceHost,
  options: {
    assemble?: typeof assembleContext;
    debug?: (label: string, counters: Record<string, number>) => void;
    images?: PageImageCache;
    renderRegion?: (doc: PDFDocumentProxy, page: number, rect: PdfRect) => Promise<PageImage>;
    /** Where finished threads are kept. Without it nothing is saved (tests). */
    history?: DocumentHistory;
  } = {},
): Surface<DocumentContext> {
  const assemble = options.assemble ?? assembleContext;
  const renderRegion = options.renderRegion ?? renderRegionImage;
  const history = options.history;

  // A selection is "pending" while the UI is about it and no saved thread marks it yet. Once
  // its thread is saved the mark of that thread takes over.
  let active: DocumentContext | null = null;
  const showPending = (): void =>
    host.showPending?.(active && !history?.isSaved(active) ? active : null);
  history?.onChange(showPending);
  const debug = options.debug ?? ((label, counters) => console.debug(label, counters));
  const images = options.images ?? createPageImageCache();

  // What goes with a selection is put together once and reused for every follow-up in the
  // same popover. That is what keeps the first message byte-identical, which is what lets a
  // follow-up read it from the prompt cache.
  const prepared = new WeakMap<DocumentContext, Promise<Prepared>>();
  const sent = new WeakMap<DocumentContext, { images: number; pages: number }>();

  async function prepare(
    ctx: DocumentContext,
    source: OpenDocumentSource,
    stop: number | 'all',
  ): Promise<Prepared> {
    const rect = ctx.kind === 'region' ? ctx.rects[0] : undefined;
    if (ctx.kind === 'region' && !rect) throw new Error('reader: a region without a rectangle');
    const parts = await assemble(
      {
        name: source.name,
        pageCount: source.doc.numPages,
        currentPage: ctx.page,
        stop,
        // The picture of the region is one of the request's 20 images.
        selectionImages: rect ? 1 : 0,
      },
      pdfContextDeps(source, images),
    );
    const selection: DocumentSelection = rect
      ? { kind: 'region', page: ctx.page, image: await renderRegion(source.doc, ctx.page, rect) }
      : { kind: 'text', page: ctx.page, highlight: ctx.highlight };
    return { parts, selection };
  }

  function preparedFor(ctx: DocumentContext, stop: number | 'all'): Promise<Prepared> {
    let pending = prepared.get(ctx);
    if (pending) return pending;
    const source = host.current();
    if (!source || source.docId !== ctx.docId) {
      return Promise.reject(new Error('reader: the document of this selection is no longer open'));
    }
    pending = prepare(ctx, source, stop);
    prepared.set(ctx, pending);
    // A failed attempt is not remembered: asking again tries again.
    pending.catch(() => prepared.delete(ctx));
    return pending;
  }

  return {
    adapter: {
      extract: (selection) =>
        extractSelection(selection, {
          container: host.container,
          docId: () => host.current()?.docId ?? null,
          toPdfRects: host.toPdfRects,
        }),
    },
    async buildRequest(ctx, mode, question, config, sideThread) {
      const { parts, selection } = await preparedFor(ctx, readerContextStop(config.readerContext));
      sent.set(ctx, {
        images: parts.imageCount + (selection.kind === 'region' ? 1 : 0),
        pages: parts.pages.length,
      });
      const request = buildDocumentRequest(
        parts,
        selection,
        mode,
        question,
        config.webSearch,
        sideThread,
      );
      return parts.partial
        ? {
            ...request,
            notice: t('readerContextPartial', [String(parts.first), String(parts.last)]),
          }
        : request;
    },
    // The history is that of the open document.
    historySourceId: () => host.current()?.docId,
    ...(history ? { history } : {}),
    canOpenHistory: () => host.current() !== null,
    inputGuard: false,
    readerButton: false,
    onViewChange: (listener) => host.onViewChange(listener),
    onActiveContext(ctx) {
      active = ctx;
      showPending();
    },
    onAnswer(ctx, usage: Usage | undefined) {
      // Counters only, never text: what the answer cost and how much context went with it.
      const context = sent.get(ctx);
      debug('[subthread] reader answer', {
        input: usage?.input_tokens ?? 0,
        output: usage?.output_tokens ?? 0,
        cacheRead: usage?.cache_read_input_tokens ?? 0,
        cacheWrite: usage?.cache_creation_input_tokens ?? 0,
        images: context?.images ?? 0,
        pages: context?.pages ?? 0,
      });
    },
  };
}
