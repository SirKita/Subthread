// The PDF reader as a Surface for the shared toolbar and popover: a selection in a page's text
// layer becomes the context, and a request carries a window of pages around it. No history in
// this phase: nothing is saved, and the popover shows no History button.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Usage } from '../api/claude-client';
import { buildDocumentRequest } from '../api/document-prompts';
import { t } from '../i18n';
import { readerContextStop } from '../storage/settings';
import type { Surface } from '../../ui/surface';
import { assembleContext, type ContextDeps, type DocumentContextParts } from './document-context';
import { measurePageImage, renderPageImage } from './page-image';
import { readPageText } from './page-text';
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
}

export function pdfContextDeps(source: OpenDocumentSource): ContextDeps {
  return {
    readText: (page) => readPageText(source.docId, source.doc, page),
    measureImage: (page) => measurePageImage(source.doc, page),
    renderImage: (page) => renderPageImage(source.doc, page),
  };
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
  } = {},
): Surface<DocumentContext> {
  const assemble = options.assemble ?? assembleContext;
  const debug = options.debug ?? ((label, counters) => console.debug(label, counters));

  // The pages that go with a selection are put together once and reused for every follow-up
  // in the same popover. That is what keeps the first message byte-identical, which is what
  // lets a follow-up read it from the prompt cache; it also means a page is rendered once.
  const assembled = new WeakMap<DocumentContext, Promise<DocumentContextParts>>();
  const sent = new WeakMap<DocumentContext, { images: number; pages: number }>();

  function partsFor(ctx: DocumentContext, stop: number | 'all'): Promise<DocumentContextParts> {
    let pending = assembled.get(ctx);
    if (pending) return pending;
    const source = host.current();
    if (!source || source.docId !== ctx.docId) {
      return Promise.reject(new Error('reader: the document of this selection is no longer open'));
    }
    pending = assemble(
      {
        name: source.name,
        pageCount: source.doc.numPages,
        currentPage: ctx.page,
        highlight: ctx.highlight,
        stop,
      },
      pdfContextDeps(source),
    );
    assembled.set(ctx, pending);
    // A failed attempt is not remembered: asking again tries again.
    pending.catch(() => assembled.delete(ctx));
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
      const parts = await partsFor(ctx, readerContextStop(config.readerContext));
      sent.set(ctx, { images: parts.imageCount, pages: parts.pages.length });
      const request = buildDocumentRequest(parts, mode, question, config.webSearch, sideThread);
      return parts.fellBack
        ? { ...request, notice: t('readerContextFallback', String(parts.pages.length)) }
        : request;
    },
    historySourceId: () => undefined,
    inputGuard: false,
    onViewChange: (listener) => host.onViewChange(listener),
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
