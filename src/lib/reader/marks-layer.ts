// Draws marks over the pages: one overlay element per page that has any, its children
// positioned in percentages of the page box (marks.ts), so zoom, layout and theme changes need
// no recalculation. A text thread is a translucent tint over each of its rects, a region thread
// a thin outline, and every saved thread has a small marker in the right margin of the page.
//
// The overlay and the shapes never take a click or a selection away from the page underneath:
// only the margin markers answer the mouse.
import { percent, rectToBox, stackPins, type PageGeometry } from './marks';
import type { PdfRect } from './selection';

export interface Mark {
  /** The id of the thread; the pending selection has an id of its own. */
  id: string;
  /** 1-based page number. */
  page: number;
  kind: 'text' | 'region';
  /** Where on the page, in PDF points. */
  rects: PdfRect[];
  /**
   * Being asked about right now and not saved: drawn the same, but without a margin marker,
   * and gone when the popover closes.
   */
  pending?: boolean;
  /** What the margin marker says on hover. */
  label?: string;
}

/** What the layer needs from the viewer. */
export interface MarksHost {
  /** The element of a page (pdf.js keeps one per page, drawn or not), or null. */
  pageElement(page: number): HTMLElement | null;
  pageGeometry(page: number): PageGeometry | null;
  /** Subscribe to a page having been drawn. Returns an unsubscribe function. */
  onPageRendered(listener: (page: number) => void): () => void;
}

export interface MarksCallbacks {
  /** A margin marker was clicked: `rect` is where it is on screen. */
  onOpen?(id: string, rect: DOMRect): void;
}

export const OVERLAY_CLASS = 'rd-marks';
export const PIN_CLASS = 'rd-mark-pin';

export class MarksLayer {
  readonly #host: MarksHost;
  readonly #callbacks: MarksCallbacks;
  readonly #stop: () => void;
  readonly #overlays = new Map<number, HTMLElement>();
  /**
   * pdf.js empties a page element whenever it redraws the page (a zoom, a new layout), which
   * takes our overlay with it. Putting it straight back keeps the marks from flickering.
   */
  readonly #observer: MutationObserver;
  #marks = new Map<number, Mark[]>();

  constructor(host: MarksHost, callbacks: MarksCallbacks = {}) {
    this.#host = host;
    this.#callbacks = callbacks;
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

  /** Where the margin marker of a saved thread is on screen; null while it has none. */
  pinRect(id: string): DOMRect | null {
    for (const overlay of this.#overlays.values()) {
      for (const pin of overlay.querySelectorAll<HTMLElement>(`.${PIN_CLASS}`)) {
        if (pin.dataset.mark === id) return pin.getBoundingClientRect();
      }
    }
    return null;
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
      this.#overlays.set(page, overlay);
      this.#observer.observe(element, { childList: true });
    }
    overlay.replaceChildren(
      ...marks.flatMap((mark) => shapesOf(mark, geometry)),
      ...this.#pinsOf(marks, geometry),
    );
    // Last child: above the canvas, the text layer and the links, and transparent to them.
    if (element.lastElementChild !== overlay) element.append(overlay);
  }

  /** One marker per saved thread, at the height of its first rect, in the right margin. */
  #pinsOf(marks: Mark[], geometry: PageGeometry): HTMLElement[] {
    const saved = marks.filter((mark) => !mark.pending && mark.rects.length > 0);
    const places = stackPins(
      saved.map((mark) => ({ id: mark.id, top: rectToBox(mark.rects[0]!, geometry).top })),
    );
    return places.map((place, index) => {
      const mark = saved[index]!;
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = PIN_CLASS;
      pin.dataset.mark = mark.id;
      pin.dataset.kind = mark.kind;
      if (mark.label) {
        pin.title = mark.label;
        pin.setAttribute('aria-label', mark.label);
      }
      pin.style.top = percent(place.top);
      // Markers at the same height stand side by side, away from the page edge.
      pin.style.setProperty('--rd-pin-column', String(place.column));
      // A press on a marker must not start or clear a text selection on the page.
      pin.addEventListener('mousedown', (event) => event.preventDefault());
      pin.addEventListener('click', (event) => {
        event.stopPropagation();
        this.#callbacks.onOpen?.(mark.id, pin.getBoundingClientRect());
      });
      return pin;
    });
  }
}

function shapesOf(mark: Mark, geometry: PageGeometry): HTMLElement[] {
  return mark.rects.map((rect) => {
    const box = rectToBox(rect, geometry);
    const shape = document.createElement('div');
    shape.className = mark.kind === 'region' ? 'rd-mark-outline' : 'rd-mark-tint';
    shape.setAttribute('aria-hidden', 'true');
    shape.dataset.mark = mark.id;
    if (mark.pending) shape.dataset.pending = 'true';
    shape.style.left = percent(box.left);
    shape.style.top = percent(box.top);
    shape.style.width = percent(box.width);
    shape.style.height = percent(box.height);
    return shape;
  });
}
