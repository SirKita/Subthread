// Draws marks over the pages: one overlay element per page that has any, its children
// positioned in percentages of the page box (marks.ts). The overlay never takes a click or a
// selection away from the page underneath.
import { percent, rectToBox, type PageGeometry } from './marks';
import type { PdfRect } from './selection';

export interface Mark {
  id: string;
  /** 1-based page number. */
  page: number;
  kind: 'text' | 'region';
  /** Where on the page, in PDF points. */
  rects: PdfRect[];
  /** Being asked about right now and not saved: drawn the same, gone when the popover closes. */
  pending?: boolean;
}

/** What the layer needs from the viewer. */
export interface MarksHost {
  /** The element of a page (pdf.js keeps one per page, drawn or not), or null. */
  pageElement(page: number): HTMLElement | null;
  pageGeometry(page: number): PageGeometry | null;
  /** Subscribe to a page having been drawn. Returns an unsubscribe function. */
  onPageRendered(listener: (page: number) => void): () => void;
}

export const OVERLAY_CLASS = 'rd-marks';

export class MarksLayer {
  readonly #host: MarksHost;
  readonly #stop: () => void;
  readonly #overlays = new Map<number, HTMLElement>();
  /**
   * pdf.js empties a page element whenever it redraws the page (a zoom, a new layout), which
   * takes our overlay with it. Putting it straight back keeps the marks from flickering.
   */
  readonly #observer: MutationObserver;
  #marks = new Map<number, Mark[]>();

  constructor(host: MarksHost) {
    this.#host = host;
    this.#stop = host.onPageRendered((page) => this.#draw(page));
    this.#observer = new MutationObserver(() => {
      for (const [page, overlay] of this.#overlays) {
        if (!overlay.isConnected) this.#draw(page);
      }
    });
  }

  /** Replace every mark and redraw the pages concerned. */
  set(marks: Mark[]): void {
    const before = new Set(this.#marks.keys());
    this.#marks = new Map();
    for (const mark of marks) {
      const list = this.#marks.get(mark.page);
      if (list) list.push(mark);
      else this.#marks.set(mark.page, [mark]);
    }
    for (const page of new Set([...before, ...this.#marks.keys()])) this.#draw(page);
  }

  /** Draw again from scratch, for example after another document was opened. */
  refresh(): void {
    for (const overlay of this.#overlays.values()) overlay.remove();
    this.#overlays.clear();
    this.#observer.disconnect();
    for (const page of this.#marks.keys()) this.#draw(page);
  }

  destroy(): void {
    this.#stop();
    this.#observer.disconnect();
    for (const overlay of this.#overlays.values()) overlay.remove();
    this.#overlays.clear();
    this.#marks.clear();
  }

  #draw(page: number): void {
    const marks = this.#marks.get(page) ?? [];
    const element = this.#host.pageElement(page);
    const geometry = this.#host.pageGeometry(page);
    let overlay = this.#overlays.get(page);
    if (marks.length === 0 || !element || !geometry) {
      overlay?.remove();
      this.#overlays.delete(page);
      return;
    }
    if (!overlay || overlay.parentElement !== element) {
      overlay?.remove();
      overlay = document.createElement('div');
      overlay.className = OVERLAY_CLASS;
      overlay.setAttribute('aria-hidden', 'true');
      this.#overlays.set(page, overlay);
      this.#observer.observe(element, { childList: true });
    }
    overlay.replaceChildren(...marks.flatMap((mark) => shapesOf(mark, geometry)));
    // Last child: above the canvas, the text layer and the links, and transparent to them.
    if (element.lastElementChild !== overlay) element.append(overlay);
  }
}

function shapesOf(mark: Mark, geometry: PageGeometry): HTMLElement[] {
  return mark.rects.map((rect) => {
    const box = rectToBox(rect, geometry);
    const shape = document.createElement('div');
    shape.className = mark.kind === 'region' ? 'rd-mark-outline' : 'rd-mark-tint';
    shape.dataset.mark = mark.id;
    if (mark.pending) shape.dataset.pending = 'true';
    shape.style.left = percent(box.left);
    shape.style.top = percent(box.top);
    shape.style.width = percent(box.width);
    shape.style.height = percent(box.height);
    return shape;
  });
}
