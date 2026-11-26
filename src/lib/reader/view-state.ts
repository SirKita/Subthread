// What the reader remembers per document, in terms that do not depend on pdf.js internals:
// page, position within the page, zoom and page layout.

/** Zoom presets that follow the window size. */
export type ZoomPreset = 'auto' | 'page-width' | 'page-fit';

/** A preset, or a fixed factor where 1 means 100%. */
export type Zoom = ZoomPreset | number;

/** Single page, two pages side by side, or two pages with the cover on its own. */
export type Spread = 'single' | 'double' | 'cover';

export interface ViewState {
  /** 1-based page shown in the toolbar's page field. */
  page: number;
  /**
   * Where the top-left corner of the viewport sits relative to that page, in PDF points (the
   * page's own coordinate space, so the value survives zoom and window changes). `null` means
   * the start of the page.
   */
  top: number | null;
  left: number | null;
  scale: Zoom;
  spread: Spread;
}

export const ZOOM_PRESETS: readonly ZoomPreset[] = ['auto', 'page-width', 'page-fit'];
export const SPREADS: readonly Spread[] = ['single', 'double', 'cover'];

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;

export const DEFAULT_VIEW: ViewState = {
  page: 1,
  top: null,
  left: null,
  scale: 'auto',
  spread: 'single',
};

export function clampZoom(factor: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, factor));
}

export function isZoomPreset(value: unknown): value is ZoomPreset {
  return ZOOM_PRESETS.includes(value as ZoomPreset);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * A stored view made safe to apply: anything missing, of the wrong type or out of range falls
 * back to the default for that field, and the page is clamped to the document.
 */
export function normalizeView(raw: unknown, pageCount: number): ViewState {
  const view = (raw && typeof raw === 'object' ? raw : {}) as Partial<
    Record<keyof ViewState, unknown>
  >;
  const lastPage = Math.max(1, Math.floor(pageCount) || 1);
  const wantedPage = finiteOrNull(view.page);
  const page = wantedPage === null ? 1 : Math.min(lastPage, Math.max(1, Math.round(wantedPage)));
  // A position only makes sense on the page it was measured on.
  const samePage = wantedPage !== null && page === Math.round(wantedPage);
  const factor = finiteOrNull(view.scale);
  return {
    page,
    top: samePage ? finiteOrNull(view.top) : null,
    left: samePage ? finiteOrNull(view.left) : null,
    scale: isZoomPreset(view.scale)
      ? view.scale
      : factor !== null && factor > 0
        ? clampZoom(factor)
        : DEFAULT_VIEW.scale,
    spread: SPREADS.includes(view.spread as Spread) ? (view.spread as Spread) : DEFAULT_VIEW.spread,
  };
}

export function sameView(a: ViewState, b: ViewState): boolean {
  return (
    a.page === b.page &&
    a.top === b.top &&
    a.left === b.left &&
    a.scale === b.scale &&
    a.spread === b.spread
  );
}

export interface ViewSaver {
  /** Remember `view` and save it once the reader has been still for the delay. */
  schedule(view: ViewState): void;
  /** Save a pending view now (tab hidden, document replaced). */
  flush(): void;
  /** Drop a pending view without saving it. */
  cancel(): void;
}

/** Debounced saving: many view changes while scrolling become one write. */
export function createViewSaver(save: (view: ViewState) => void, delayMs = 400): ViewSaver {
  let pending: ViewState | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const flush = (): void => {
    stop();
    if (!pending) return;
    const view = pending;
    pending = null;
    save(view);
  };
  return {
    schedule(view) {
      pending = view;
      stop();
      timer = setTimeout(flush, delayMs);
    },
    flush,
    cancel() {
      stop();
      pending = null;
    },
  };
}
