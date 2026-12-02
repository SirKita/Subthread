// The crosshair mode behind "Select region": the user drags a rectangle on one page. While the
// mode is on, this module owns the mouse over the pages. It listens at window capture and stops
// the events there, so nothing else on the page reacts to the drag: no text selection starts, no
// link is followed, and the shared UI does not take the release for the end of a text selection.
import { MIN_REGION_PX } from './region';

export interface ClientBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface RegionPick {
  /** 1-based number of the page the box was drawn on. */
  page: number;
  /** The box in client coordinates, already clipped to that page. */
  box: ClientBox;
}

export interface RegionSelectCallbacks {
  onPick(pick: RegionPick): void;
  /** The mode switched on or off. */
  onModeChange?(active: boolean): void;
  /**
   * Escape was pressed: may the mode end now? Absent means yes. The reader says no while
   * something that Escape closes first is open (a popover).
   */
  mayCancel?(): boolean;
}

export const REGION_MODE_CLASS = 'rd-region-mode';
export const REGION_BAND_CLASS = 'rd-region-band';

/** The box between two points, clipped to `bounds`. */
export function boxBetween(
  a: { x: number; y: number },
  b: { x: number; y: number },
  bounds: ClientBox,
): ClientBox {
  const clampX = (x: number): number => Math.min(bounds.right, Math.max(bounds.left, x));
  const clampY = (y: number): number => Math.min(bounds.bottom, Math.max(bounds.top, y));
  return {
    left: clampX(Math.min(a.x, b.x)),
    top: clampY(Math.min(a.y, b.y)),
    right: clampX(Math.max(a.x, b.x)),
    bottom: clampY(Math.max(a.y, b.y)),
  };
}

/** Whether a drawn box is large enough to be meant. */
export function isRegion(box: ClientBox, min: number = MIN_REGION_PX): boolean {
  return box.right - box.left >= min && box.bottom - box.top >= min;
}

export class RegionSelect {
  readonly #container: HTMLElement;
  readonly #callbacks: RegionSelectCallbacks;
  #active = false;
  #drag: { page: HTMLElement; number: number; from: { x: number; y: number } } | null = null;
  #band: HTMLElement | null = null;

  /** `container` is the element pdf.js renders pages into. */
  constructor(container: HTMLElement, callbacks: RegionSelectCallbacks) {
    this.#container = container;
    this.#callbacks = callbacks;
  }

  get active(): boolean {
    return this.#active;
  }

  start(): void {
    if (this.#active) return;
    this.#active = true;
    this.#container.classList.add(REGION_MODE_CLASS);
    window.addEventListener('mousedown', this.#onDown, true);
    window.addEventListener('mousemove', this.#onMove, true);
    window.addEventListener('mouseup', this.#onUp, true);
    window.addEventListener('keydown', this.#onKey, true);
    this.#callbacks.onModeChange?.(true);
  }

  /** Leave the mode without a region (Escape, the button again, another document). */
  cancel(): void {
    if (!this.#active) return;
    this.#active = false;
    this.#drag = null;
    this.#band?.remove();
    this.#band = null;
    this.#container.classList.remove(REGION_MODE_CLASS);
    window.removeEventListener('mousedown', this.#onDown, true);
    window.removeEventListener('mousemove', this.#onMove, true);
    window.removeEventListener('mouseup', this.#onUp, true);
    window.removeEventListener('keydown', this.#onKey, true);
    this.#callbacks.onModeChange?.(false);
  }

  toggle(): void {
    if (this.#active) this.cancel();
    else this.start();
  }

  #pageAt(event: MouseEvent): { page: HTMLElement; number: number } | null {
    const target = event.target instanceof Element ? event.target : null;
    const page = target?.closest<HTMLElement>('.page');
    if (!page || !this.#container.contains(page)) return null;
    const number = Number(page.getAttribute('data-page-number'));
    return Number.isInteger(number) && number >= 1 ? { page, number } : null;
  }

  /** The page's content box in client coordinates: inside its border, like every page rect. */
  #bounds(page: HTMLElement): ClientBox {
    const box = page.getBoundingClientRect();
    const left = box.left + page.clientLeft;
    const top = box.top + page.clientTop;
    return { left, top, right: left + page.clientWidth, bottom: top + page.clientHeight };
  }

  readonly #onDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    const target = event.target instanceof Node ? event.target : null;
    // A press anywhere else (the toolbar, a menu) is that control's business.
    if (!target || !this.#container.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    const at = this.#pageAt(event);
    if (!at) return; // between pages: nothing to draw on, the mode stays on
    this.#drag = { ...at, from: { x: event.clientX, y: event.clientY } };
    const band = document.createElement('div');
    band.className = REGION_BAND_CLASS;
    band.setAttribute('aria-hidden', 'true');
    at.page.append(band);
    this.#band = band;
    this.#draw(event);
  };

  readonly #onMove = (event: MouseEvent): void => {
    if (!this.#drag) return;
    event.preventDefault();
    event.stopPropagation();
    this.#draw(event);
  };

  readonly #onUp = (event: MouseEvent): void => {
    const drag = this.#drag;
    if (!drag) return;
    event.preventDefault();
    event.stopPropagation();
    const box = boxBetween(
      drag.from,
      { x: event.clientX, y: event.clientY },
      this.#bounds(drag.page),
    );
    this.#drag = null;
    this.#band?.remove();
    this.#band = null;
    if (!isRegion(box)) return; // a slip: the mode stays on for another try
    this.cancel();
    this.#callbacks.onPick({ page: drag.number, box });
  };

  readonly #onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    if (this.#callbacks.mayCancel?.() === false) return;
    event.preventDefault();
    this.cancel();
  };

  #draw(event: MouseEvent): void {
    const drag = this.#drag;
    const band = this.#band;
    if (!drag || !band) return;
    const bounds = this.#bounds(drag.page);
    const box = boxBetween(drag.from, { x: event.clientX, y: event.clientY }, bounds);
    band.style.left = `${box.left - bounds.left}px`;
    band.style.top = `${box.top - bounds.top}px`;
    band.style.width = `${box.right - box.left}px`;
    band.style.height = `${box.bottom - box.top}px`;
  }

  destroy(): void {
    this.cancel();
  }
}
