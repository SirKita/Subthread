// The reader's wrapper around pdf.js's viewer components (PDFViewer, EventBus, PDFLinkService):
// continuous vertical scroll, text layer, links. The Preact UI talks to this class only, in the
// reader's own terms (ViewState, Zoom, Spread), so pdf.js stays behind one file.
import { AnnotationEditorType, AnnotationMode, type PDFDocumentProxy } from 'pdfjs-dist';
import {
  EventBus,
  FindState,
  LinkTarget,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
  SpreadMode,
} from 'pdfjs-dist/web/pdf_viewer.mjs';
import {
  FIND_DEBOUNCE_MS,
  IDLE_FIND,
  matchPosition,
  type FindOutcome,
  type FindStatus,
} from './find-state';
import { rectToBox, type PageGeometry } from './marks';
import {
  buildOutline,
  resolveDestination,
  resolveOutlinePages,
  type OutlineNode,
  type RawOutlineItem,
} from './outline';
import { MIN_TEXT_LAYER_CHARS } from './page-text';
import { PDF_IMAGE_RESOURCES } from './pdf';
import type { PdfRect } from './selection';
import {
  clampZoom,
  isZoomPreset,
  normalizeView,
  type Spread,
  type ViewState,
  type Zoom,
} from './view-state';
import { accumulateZoom, stepZoom } from './zoom';

/** What the toolbar shows. */
export interface ViewerStatus {
  page: number;
  pageCount: number;
  /** The zoom setting: a preset that follows the window, or a fixed factor. */
  zoom: Zoom;
  /** The factor actually on screen (1 = 100%), whatever the setting. */
  zoomFactor: number;
  spread: Spread;
}

export interface ViewerCallbacks {
  /** Page, zoom or layout changed. */
  onStatus(status: ViewerStatus): void;
  /** The reading position changed (scroll, zoom, layout). Not called while a view is restored. */
  onView(view: ViewState): void;
}

const SPREAD_MODES: Record<Spread, number> = {
  single: SpreadMode.NONE,
  double: SpreadMode.ODD, // pages 1-2, 3-4, …
  cover: SpreadMode.EVEN, // page 1 alone, then 2-3, 4-5, …
};

function spreadOf(mode: number): Spread {
  if (mode === SpreadMode.ODD) return 'double';
  if (mode === SpreadMode.EVEN) return 'cover';
  return 'single';
}

/** How long a wheel or pinch zoom shows the stretched page before it is redrawn sharp. */
const ZOOM_REDRAW_DELAY_MS = 300;
/** Give up waiting for every page size after this long (very large documents). */
const ALL_PAGES_TIMEOUT_MS = 10_000;
/** How long a restored position is held in place while the first pages are drawn. */
const SETTLE_MS = 3_000;
/** Two positions closer than this many PDF points are the same position. */
const SAME_POSITION_PT = 0.6;
/** A scroll further than this from where a restore put the view was not caused by drawing. */
const SETTLE_REACH_PX = 48;
/** A mark this close to the edge of the view does not count as in view. */
const REVEAL_MARGIN_PX = 24;
/** How much of the page above a mark is shown when the view scrolls to it, in PDF points. */
const REVEAL_ABOVE_PT = 90;

const samePoint = (a: number | null, b: number | null): boolean =>
  a === null || b === null ? a === b : Math.abs(a - b) <= SAME_POSITION_PT;

interface PageViewLike {
  div: HTMLElement;
  viewport: {
    convertToPdfPoint(x: number, y: number): number[];
    viewBox: number[];
    rotation: number;
  };
}

/** The find bar lies over the top of the pages: a match is shown below this many pixels. */
const FIND_CLEAR_TOP_PX = 72;
const FIND_CLEAR_BOTTOM_PX = 32;
/** How often the find bar hears about pages being read, at most. */
const FIND_REPORT_MS = 60;

/**
 * pdf.js's find controller with two hooks, both on methods it documents: `match` runs once per
 * page and search, so it tells us which pages have been read and what they hold, and
 * `scrollMatchIntoView` hands the current match to the reader instead of always jumping to it.
 */
class Finder extends PDFFindController {
  onPageSearched: ((pageIndex: number, content: string) => void) | null = null;
  onShowMatch: ((element: HTMLElement) => void) | null = null;

  override match(query: string | string[], pageContent: string, pageIndex: number) {
    this.onPageSearched?.(pageIndex, pageContent);
    return super.match(query, pageContent, pageIndex);
  }

  override scrollMatchIntoView({
    element,
    pageIndex,
    matchIndex,
  }: {
    element: HTMLElement;
    pageIndex: number;
    matchIndex: number;
  }): void {
    const selected = this.selected;
    // The same conditions as pdf.js's own method: only the current match, and only once.
    if (!this._scrollMatches || !element || !selected) return;
    if (matchIndex === -1 || matchIndex !== selected.matchIdx) return;
    if (pageIndex === -1 || pageIndex !== selected.pageIdx) return;
    this._scrollMatches = false;
    this.onShowMatch?.(element);
  }
}

export class ReaderViewer {
  readonly container: HTMLDivElement;
  readonly #eventBus = new EventBus();
  readonly #viewer: PDFViewer;
  readonly #linkService: PDFLinkService;
  readonly #callbacks: ViewerCallbacks;
  readonly #abort = new AbortController();
  readonly #viewListeners = new Set<() => void>();
  readonly #pageListeners = new Set<(page: number) => void>();
  readonly #finder: Finder;
  readonly #findListeners = new Set<(status: FindStatus) => void>();
  /** The search the find bar asked for last; an empty query means none. */
  #findQuery = { text: '', matchCase: false };
  #findOutcome: FindOutcome = 'idle';
  #findWrapped = false;
  /** Pages of this document whose text the find controller has read, and those without any. */
  readonly #findRead = new Set<number>();
  readonly #findScanned = new Set<number>();
  #findReport: ReturnType<typeof setTimeout> | null = null;

  #doc: PDFDocumentProxy | null = null;
  /** Bumped per document so late callbacks of a replaced document are ignored. */
  #generation = 0;
  /** The view to apply once the pages exist; null once the document is being read. */
  #pendingView: ViewState | null = null;
  /** A restored view that is still being held in place (see #settle); null otherwise. */
  #settleView: ViewState | null = null;
  #settleUntil = 0;
  /** Scroll position right after the last restore: [left, top]. */
  #settleScroll: [number, number] = [0, 0];
  #userActed = false;
  #zoomCarry = 1;

  /** `container` must be an absolutely positioned div whose first child is a div. */
  constructor(container: HTMLDivElement, callbacks: ViewerCallbacks) {
    this.container = container;
    this.#callbacks = callbacks;
    this.#linkService = new PDFLinkService({
      eventBus: this.#eventBus,
      // Links that leave the document open in a new tab and tell the target nothing about us.
      externalLinkTarget: LinkTarget.BLANK,
      externalLinkRel: 'noopener noreferrer',
    });
    this.#finder = new Finder({
      linkService: this.#linkService,
      eventBus: this.#eventBus,
      // Typing is debounced by the controller itself.
      delay: FIND_DEBOUNCE_MS,
    });
    this.#finder.onPageSearched = (pageIndex, content) => this.#pageSearched(pageIndex, content);
    this.#finder.onShowMatch = (element) => this.#showMatch(element);
    this.#viewer = new PDFViewer({
      container,
      viewer: container.firstElementChild as HTMLDivElement,
      eventBus: this.#eventBus,
      linkService: this.#linkService,
      findController: this.#finder,
      // Links and note popups, but forms are drawn as part of the page, not as inputs.
      annotationMode: AnnotationMode.ENABLE,
      // No annotation editing at all (pdf.js would otherwise build its editor UI manager).
      annotationEditorMode: AnnotationEditorType.DISABLE,
      imageResourcesPath: PDF_IMAGE_RESOURCES,
    });
    this.#linkService.setViewer(this.#viewer);

    this.#eventBus.on('pagesinit', () => this.#applyPendingView());
    this.#eventBus.on('pagechanging', () => this.#emitStatus());
    this.#eventBus.on('scalechanging', () => {
      this.#emitStatus();
      this.#viewChanged();
    });
    this.#eventBus.on('spreadmodechanged', () => {
      this.#emitStatus();
      this.#viewChanged();
    });
    this.#eventBus.on('updateviewarea', () => this.#emitView());
    this.#eventBus.on('updatefindcontrolstate', (event: { state?: number }) => {
      this.#findOutcome =
        this.#findQuery.text === ''
          ? 'idle'
          : event?.state === FindState.PENDING
            ? 'pending'
            : event?.state === FindState.NOT_FOUND
              ? 'not-found'
              : 'found';
      this.#findWrapped = event?.state === FindState.WRAPPED;
      this.#emitFind();
    });
    this.#eventBus.on('updatefindmatchescount', () => this.#emitFind());
    this.#eventBus.on('pagerendered', (event: { pageNumber?: number }) => {
      this.#settle();
      if (typeof event?.pageNumber === 'number') {
        for (const listener of this.#pageListeners) listener(event.pageNumber);
      }
    });

    // Anything the user does to move around ends "restore" mode (see #settle).
    const acted = (): void => this.#acted();
    const { signal } = this.#abort;
    container.addEventListener('scroll', () => this.#viewChanged(), { passive: true, signal });
    for (const type of ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const) {
      container.addEventListener(type, acted, { passive: true, signal });
    }

    // A preset zoom follows the room it has. pdf.js does not watch for that itself: the window
    // may change, and the outline sidebar takes some of the width when it opens.
    if (typeof ResizeObserver !== 'undefined') {
      let width = container.clientWidth;
      const resize = new ResizeObserver(() => {
        if (container.clientWidth === width) return;
        width = container.clientWidth;
        // Not inside the observer's own callback: the refit changes the layout it watches.
        setTimeout(() => this.#refit(), 0);
      });
      resize.observe(container);
      signal.addEventListener('abort', () => resize.disconnect());
    }
  }

  get hasDocument(): boolean {
    return this.#doc !== null;
  }

  /**
   * Subscribe to the pages moving under whatever is drawn over them (the selection toolbar): a
   * scroll, a zoom, another layout, another document. Returns an unsubscribe function.
   */
  onViewChange(listener: () => void): () => void {
    this.#viewListeners.add(listener);
    return () => this.#viewListeners.delete(listener);
  }

  #viewChanged(): void {
    for (const listener of this.#viewListeners) listener();
  }

  /** Subscribe to a page having been drawn (again). Returns an unsubscribe function. */
  onPageRendered(listener: (page: number) => void): () => void {
    this.#pageListeners.add(listener);
    return () => this.#pageListeners.delete(listener);
  }

  /** The element pdf.js keeps for a page, whether it is drawn or not; null without one. */
  pageElement(page: number): HTMLElement | null {
    const pageView = this.#viewer.getPageView(page - 1) as PageViewLike | undefined;
    return pageView?.div?.isConnected ? pageView.div : null;
  }

  /** The page's box in PDF points and its rotation, for placing marks on it. */
  pageGeometry(page: number): PageGeometry | null {
    const viewport = (this.#viewer.getPageView(page - 1) as PageViewLike | undefined)?.viewport;
    if (!viewport || viewport.viewBox.length < 4) return null;
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = viewport.viewBox;
    return { viewBox: [x0, y0, x1, y1], rotation: viewport.rotation };
  }

  /** Show `doc`, restoring `view` (the stored view of this document, or the default). */
  open(doc: PDFDocumentProxy, view: unknown): void {
    this.#generation++;
    this.#doc = doc;
    this.#pendingView = normalizeView(view, doc.numPages);
    this.#settleView = null;
    this.#userActed = false;
    this.#zoomCarry = 1;
    this.#resetFind();
    this.#viewer.setDocument(doc);
    this.#linkService.setDocument(doc, null);
    this.#viewChanged();
  }

  /** Remove the current document from the page. The caller destroys the document itself. */
  close(): void {
    this.#generation++;
    this.#doc = null;
    this.#pendingView = null;
    this.#settleView = null;
    this.#resetFind();
    // pdf.js's own typings omit null here although the method handles it.
    this.#viewer.setDocument(null as unknown as PDFDocumentProxy);
    this.#linkService.setDocument(null, null);
  }

  destroy(): void {
    this.close();
    this.#abort.abort();
  }

  focus(): void {
    this.container.focus({ preventScroll: true });
  }

  // ---- reading position ----

  /** Where the reader is now, or null before a document is on screen. */
  currentView(): ViewState | null {
    if (!this.#doc || this.#pendingView) return null;
    const viewer = this.#viewer;
    const page = viewer.currentPageNumber;
    const pageView = viewer.getPageView(page - 1) as PageViewLike | undefined;
    if (!pageView?.div?.isConnected) return null;
    // The viewport's top-left corner relative to the page's content box, in CSS pixels, then
    // in PDF points so the position survives zoom and window size.
    const box = this.container.getBoundingClientRect();
    const pageBox = pageView.div.getBoundingClientRect();
    const x = box.left + this.container.clientLeft - (pageBox.left + pageView.div.clientLeft);
    const y = box.top + this.container.clientTop - (pageBox.top + pageView.div.clientTop);
    const [left = 0, top = 0] = pageView.viewport.convertToPdfPoint(x, y);
    return {
      page,
      top: Math.round(top * 100) / 100,
      left: Math.round(left * 100) / 100,
      scale: this.#zoom(),
      spread: spreadOf(viewer.spreadMode),
    };
  }

  #applyPendingView(): void {
    const view = this.#pendingView;
    if (!view || !this.#doc) return;
    this.#restore(view);
    this.#pendingView = null;
    // The start of the document needs no holding: there is nothing above it to move it.
    if (view.page > 1 || view.top !== null) this.#hold(view);
    this.#emitStatus();
    this.#reapplyWhenSizesKnown(view);
  }

  #acted(): void {
    this.#userActed = true;
    this.#settleView = null;
  }

  /**
   * pdf.js gives a page its final size only when it first draws it: the box is then rounded
   * down to whole device pixels, a few pixels smaller than the placeholder. A position restored
   * before the pages above it were drawn therefore ends up those few pixels off, and a reader
   * who reopened a document again and again without scrolling would creep down the page. So
   * for a short while after a restore, each drawn page puts the view back where it was saved,
   * until the user moves. Views are not reported while this lasts, so a position that is
   * still settling is never stored.
   */
  #settle(): void {
    const view = this.#holding();
    if (!view) return;
    const now = this.currentView();
    if (now?.page === view.page && samePoint(now.top, view.top) && samePoint(now.left, view.left)) {
      return;
    }
    this.#restore(view);
    this.#settleScroll = [this.container.scrollLeft, this.container.scrollTop];
  }

  #hold(view: ViewState): void {
    this.#settleView = view;
    this.#settleUntil = performance.now() + SETTLE_MS;
    this.#settleScroll = [this.container.scrollLeft, this.container.scrollTop];
  }

  /**
   * The view being held in place, or null. Holding ends by itself after SETTLE_MS, and at once
   * when the view has moved further than drawing can explain: then something else scrolled
   * (the scrollbar, find-in-page, a link) and that position is the one to keep.
   */
  #holding(): ViewState | null {
    if (!this.#settleView) return null;
    const [left, top] = this.#settleScroll;
    const moved =
      Math.abs(this.container.scrollLeft - left) > SETTLE_REACH_PX ||
      Math.abs(this.container.scrollTop - top) > SETTLE_REACH_PX;
    if (moved || performance.now() > this.#settleUntil) this.#settleView = null;
    return this.#settleView;
  }

  #restore(view: ViewState): void {
    const viewer = this.#viewer;
    viewer.spreadMode = SPREAD_MODES[view.spread];
    viewer.currentScaleValue = String(view.scale);
    if (view.top !== null || view.left !== null) {
      viewer.scrollPageIntoView({
        pageNumber: view.page,
        // An explicit PDF destination: left, top, and "keep the current zoom".
        destArray: [null, { name: 'XYZ' }, view.left, view.top, null],
        allowNegativeOffset: true,
      });
    } else if (view.page > 1) {
      viewer.currentPageNumber = view.page;
    }
  }

  /**
   * Until every page is loaded, pdf.js lays pages out as if they all had the first page's size.
   * In a document with mixed page sizes the restored position can therefore land a little off,
   * so it is applied once more when the sizes are known, unless the user has moved meanwhile.
   */
  #reapplyWhenSizesKnown(view: ViewState): void {
    if (view.page === 1 && view.top === null) return;
    const generation = this.#generation;
    const timeout = new Promise((resolve) => setTimeout(resolve, ALL_PAGES_TIMEOUT_MS));
    void Promise.race([this.#viewer.pagesPromise as Promise<unknown>, timeout])
      .catch(() => {})
      .then(() => {
        if (generation !== this.#generation || this.#userActed) return;
        if (this.#viewer.hasEqualPageSizes) return;
        this.#restore(view);
        // The layout has just changed under the view: hold it through the redraw as well.
        this.#hold(view);
      });
  }

  /**
   * Rectangles in client coordinates (a selection's rects) as rectangles on `page` in PDF
   * points, which do not move when the reader zooms. Empty when the page is not on screen.
   */
  toPdfRects(
    page: number,
    rects: Array<{ left: number; top: number; right: number; bottom: number }>,
  ): PdfRect[] {
    const pageView = this.#viewer.getPageView(page - 1) as PageViewLike | undefined;
    if (!pageView?.div?.isConnected) return [];
    const box = pageView.div.getBoundingClientRect();
    const originX = box.left + pageView.div.clientLeft;
    const originY = box.top + pageView.div.clientTop;
    const round = (value: number): number => Math.round(value * 10) / 10;
    return rects.map((rect) => {
      const [ax = 0, ay = 0] = pageView.viewport.convertToPdfPoint(
        rect.left - originX,
        rect.top - originY,
      );
      const [bx = 0, by = 0] = pageView.viewport.convertToPdfPoint(
        rect.right - originX,
        rect.bottom - originY,
      );
      return [
        round(Math.min(ax, bx)),
        round(Math.min(ay, by)),
        round(Math.max(ax, bx)),
        round(Math.max(ay, by)),
      ];
    });
  }

  /** Where a rectangle of a page (PDF points) is on screen right now; null without the page. */
  rectOnScreen(page: number, rect: PdfRect): DOMRect | null {
    const element = this.pageElement(page);
    const geometry = this.pageGeometry(page);
    if (!element || !geometry) return null;
    const box = rectToBox(rect, geometry);
    const pageBox = element.getBoundingClientRect();
    return new DOMRect(
      pageBox.left + element.clientLeft + box.left * element.clientWidth,
      pageBox.top + element.clientTop + box.top * element.clientHeight,
      box.width * element.clientWidth,
      box.height * element.clientHeight,
    );
  }

  /**
   * Bring a rectangle of a page (PDF points) into view. Nothing moves when it is already on
   * screen; otherwise the page scrolls so that it sits a little below the top of the view.
   */
  revealRect(page: number, rect: PdfRect): void {
    if (!this.#doc) return;
    const element = this.pageElement(page);
    const geometry = this.pageGeometry(page);
    if (element && geometry) {
      const box = rectToBox(rect, geometry);
      const pageBox = element.getBoundingClientRect();
      const view = this.container.getBoundingClientRect();
      const top = pageBox.top + element.clientTop + box.top * element.clientHeight;
      const bottom = top + box.height * element.clientHeight;
      if (top >= view.top + REVEAL_MARGIN_PX && bottom <= view.bottom - REVEAL_MARGIN_PX) return;
    }
    this.#acted();
    this.#viewer.scrollPageIntoView({
      pageNumber: Math.min(this.#doc.numPages, Math.max(1, Math.round(page))),
      // Left unchanged, the rectangle's upper edge a little below the top, zoom unchanged.
      destArray: [null, { name: 'XYZ' }, null, Math.max(rect[1], rect[3]) + REVEAL_ABOVE_PT, null],
      allowNegativeOffset: true,
    });
  }

  // ---- outline ----

  /** The document's outline as the sidebar shows it; empty when it has none. */
  async outline(): Promise<OutlineNode[]> {
    const doc = this.#doc;
    if (!doc) return [];
    return buildOutline((await doc.getOutline()) as RawOutlineItem[] | null);
  }

  /** The page each entry of the outline leads to, by node id (see outline.ts). */
  outlinePages(nodes: OutlineNode[]): Promise<Map<string, number>> {
    const doc = this.#doc;
    if (!doc) return Promise.resolve(new Map());
    return resolveOutlinePages(doc, nodes, doc.numPages);
  }

  /**
   * Go where an entry of the outline leads, at the zoom the reader has. Not through pdf.js's
   * link service: that one also moves the keyboard focus to the page's text layer once it is
   * drawn, which scrolls back to it if the reader has moved on meanwhile.
   */
  async goToOutline(node: OutlineNode): Promise<void> {
    const doc = this.#doc;
    if (!doc || node.dest === null) return;
    const target = await resolveDestination(doc, node.dest, doc.numPages);
    if (!target || doc !== this.#doc) return;
    this.#acted();
    this.#viewer.scrollPageIntoView({
      pageNumber: target.page,
      destArray: target.explicit,
      ignoreDestinationZoom: true,
    });
  }

  // ---- find ----

  /** Subscribe to the state of the search. Returns an unsubscribe function. */
  onFind(listener: (status: FindStatus) => void): () => void {
    this.#findListeners.add(listener);
    return () => this.#findListeners.delete(listener);
  }

  findStatus(): FindStatus {
    const query = this.#findQuery.text;
    if (!this.#doc || query === '') return IDLE_FIND;
    const perPage = (this.#finder.pageMatches ?? []) as Array<unknown[] | undefined>;
    const { current, total } = matchPosition(
      Array.from(perPage, (matches) => matches?.length),
      this.#finder.selected,
    );
    return {
      query,
      outcome: this.#findOutcome,
      current,
      total,
      searched: this.#findRead.size,
      pageCount: this.#doc.numPages,
      scanned: this.#findScanned.size,
      wrapped: this.#findWrapped,
    };
  }

  /**
   * Search the document for `query`: every match is highlighted, the first one from the page
   * being read on is shown. `typing` lets the controller wait for a pause in the typing; an
   * empty query clears the highlights.
   */
  find(query: string, options: { matchCase: boolean; typing?: boolean }): void {
    if (!this.#doc) return;
    this.#findQuery = { text: query, matchCase: options.matchCase };
    this.#findOutcome = query === '' ? 'idle' : 'pending';
    this.#findWrapped = false;
    // An empty type is pdf.js's "the query is being typed"; any other starts at once.
    this.#dispatchFind(options.typing ? '' : 'casesensitivitychange', false);
    this.#emitFind();
  }

  /** Step to the next match, or to the previous one. Wraps around at either end. */
  findAgain(previous: boolean): void {
    if (!this.#doc || this.#findQuery.text === '') return;
    this.#dispatchFind('again', previous);
  }

  /** The find bar closed: no query, no highlights. The text that was read is kept. */
  closeFind(): void {
    if (this.#findQuery.text === '' && this.#findOutcome === 'idle') return;
    this.#findQuery = { text: '', matchCase: this.#findQuery.matchCase };
    this.#findOutcome = 'idle';
    this.#findWrapped = false;
    this.#eventBus.dispatch('findbarclose', { source: this });
    this.#emitFind();
  }

  #dispatchFind(type: string, findPrevious: boolean): void {
    this.#eventBus.dispatch('find', {
      source: this,
      type,
      query: this.#findQuery.text,
      caseSensitive: this.#findQuery.matchCase,
      entireWord: false,
      highlightAll: true,
      findPrevious,
      matchDiacritics: false,
    });
  }

  #resetFind(): void {
    this.#findQuery = { text: '', matchCase: this.#findQuery.matchCase };
    this.#findOutcome = 'idle';
    this.#findWrapped = false;
    this.#findRead.clear();
    this.#findScanned.clear();
    if (this.#findReport !== null) clearTimeout(this.#findReport);
    this.#findReport = null;
    this.#emitFind();
  }

  /** The find controller has the text of one more page (or searches a page again). */
  #pageSearched(pageIndex: number, content: string): void {
    if (!this.#findRead.has(pageIndex)) {
      this.#findRead.add(pageIndex);
      if (content.replace(/\s/g, '').length < MIN_TEXT_LAYER_CHARS) {
        this.#findScanned.add(pageIndex);
      }
    }
    // Pages arrive one by one, hundreds of them: the bar is told at most every few frames. The
    // matches of this page are stored only after this call returns, hence never synchronously.
    this.#findReport ??= setTimeout(() => {
      this.#findReport = null;
      this.#emitFind();
    }, FIND_REPORT_MS);
  }

  #emitFind(): void {
    const status = this.findStatus();
    for (const listener of this.#findListeners) listener(status);
  }

  /**
   * Bring the current match into view. A match that is already comfortably on screen stays
   * where it is; otherwise it lands a third of the way down, clear of the find bar.
   */
  #showMatch(element: HTMLElement): void {
    const view = this.container.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const visible =
      box.top >= view.top + FIND_CLEAR_TOP_PX &&
      box.bottom <= view.bottom - FIND_CLEAR_BOTTOM_PX &&
      box.left >= view.left &&
      box.right <= view.left + this.container.clientWidth;
    if (visible) return;
    this.#acted();
    this.container.scrollTop += box.top - (view.top + this.container.clientHeight / 3);
    if (box.left < view.left || box.right > view.left + this.container.clientWidth) {
      this.container.scrollLeft +=
        box.left + box.width / 2 - (view.left + this.container.clientWidth / 2);
    }
  }

  // ---- page navigation ----

  goToPage(page: number): void {
    if (!this.#doc) return;
    this.#acted();
    const target = Math.min(this.#doc.numPages, Math.max(1, Math.round(page)));
    this.#viewer.currentPageNumber = target;
  }

  nextPage(): void {
    this.#acted();
    this.#viewer.nextPage();
  }

  previousPage(): void {
    this.#acted();
    this.#viewer.previousPage();
  }

  // ---- zoom and layout ----

  #zoom(): Zoom {
    const value = this.#viewer.currentScaleValue;
    if (isZoomPreset(value)) return value;
    const factor = Number(value);
    return Number.isFinite(factor) && factor > 0 ? factor : this.#viewer.currentScale;
  }

  setZoom(zoom: Zoom): void {
    if (!this.#doc) return;
    this.#acted();
    this.#zoomCarry = 1;
    this.#viewer.currentScaleValue = String(typeof zoom === 'number' ? clampZoom(zoom) : zoom);
  }

  /** One step in (1) or out (-1), keeping the top-left corner of the view in place. */
  zoomStep(direction: 1 | -1): void {
    if (!this.#doc) return;
    this.setZoom(stepZoom(this.#viewer.currentScale, direction));
  }

  /**
   * Scale by `factor` around a point given in client coordinates (wheel and pinch): the point
   * under the pointer stays under the pointer.
   */
  zoomAt(factor: number, clientX: number, clientY: number): void {
    if (!this.#doc) return;
    this.#acted();
    const current = this.#viewer.currentScale;
    const { scale, carry } = accumulateZoom(current, this.#zoomCarry, factor);
    this.#zoomCarry = carry;
    if (scale === current) return;
    // pdf.js measures the origin from the container's offset parent, not from the window.
    const box = this.container.getBoundingClientRect();
    const origin = [
      clientX - box.left + this.container.offsetLeft,
      clientY - box.top + this.container.offsetTop,
    ];
    this.#viewer.updateScale({
      scaleFactor: scale / current,
      origin,
      drawingDelay: ZOOM_REDRAW_DELAY_MS,
    });
  }

  /** The container changed its width: a preset zoom is worked out again, the place kept. */
  #refit(): void {
    if (!this.#doc || this.#pendingView) return;
    const value = this.#viewer.currentScaleValue;
    if (isZoomPreset(value)) this.#viewer.currentScaleValue = value;
  }

  setSpread(spread: Spread): void {
    if (!this.#doc) return;
    this.#acted();
    this.#viewer.spreadMode = SPREAD_MODES[spread];
  }

  // ---- notifications ----

  status(): ViewerStatus | null {
    if (!this.#doc) return null;
    const viewer = this.#viewer;
    return {
      page: viewer.currentPageNumber,
      pageCount: this.#doc.numPages,
      zoom: this.#zoom(),
      zoomFactor: viewer.currentScale,
      spread: spreadOf(viewer.spreadMode),
    };
  }

  #emitStatus(): void {
    const status = this.status();
    if (status && !this.#pendingView) this.#callbacks.onStatus(status);
  }

  #emitView(): void {
    if (this.#holding()) return; // still being held in place: not a position the user chose
    const view = this.currentView();
    if (view) this.#callbacks.onView(view);
  }
}
