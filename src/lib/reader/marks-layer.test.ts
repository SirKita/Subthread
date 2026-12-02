// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageGeometry } from './marks';
import { MarksLayer, OVERLAY_CLASS, PIN_CLASS, type Mark, type MarksHost } from './marks-layer';

const A4: PageGeometry = { viewBox: [0, 0, 595, 842], rotation: 0 };

/** Page elements as pdf.js keeps them, and a way to announce that one was drawn. */
function fakeViewer(pages: number[]) {
  const elements = new Map<number, HTMLElement>();
  const add = (page: number): void => {
    const element = document.body.appendChild(document.createElement('div'));
    element.className = 'page';
    element.appendChild(document.createElement('canvas'));
    elements.set(page, element);
  };
  pages.forEach(add);
  const listeners = new Set<(page: number) => void>();
  const host: MarksHost = {
    pageElement: (page) => elements.get(page) ?? null,
    pageGeometry: (page) => (elements.has(page) ? A4 : null),
    onPageRendered: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    host,
    add,
    element: (page: number) => elements.get(page)!,
    rendered: (page: number) => listeners.forEach((listener) => listener(page)),
    listeners,
  };
}

const overlayOf = (element: HTMLElement): HTMLElement | null =>
  element.querySelector(`.${OVERLAY_CLASS}`);
const tintsOf = (element: HTMLElement): HTMLElement[] => [
  ...element.querySelectorAll<HTMLElement>('.rd-mark-tint'),
];
const pinsOf = (element: HTMLElement): HTMLButtonElement[] => [
  ...element.querySelectorAll<HTMLButtonElement>(`.${PIN_CLASS}`),
];
/** A two-line text mark whose first line has its top `top` points above the page bottom. */
const textMark = (id: string, page: number, top = 800): Mark => ({
  id,
  page,
  kind: 'text',
  rects: [
    [59.5, top - 20, 159.5, top],
    [59.5, top - 44, 119, top - 24],
  ],
  label: `label of ${id}`,
});
const regionMark = (id: string, page: number): Mark => ({
  id,
  page,
  kind: 'region',
  rects: [[100, 300, 400, 600]],
  label: `label of ${id}`,
});
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('MarksLayer: tints and outlines', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('draws one tint per rect in an overlay on the page, placed in percentages', () => {
    const viewer = fakeViewer([1, 2]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 2)]);

    expect(overlayOf(viewer.element(1))).toBeNull();
    const overlay = overlayOf(viewer.element(2))!;
    expect(overlay.parentElement!.lastElementChild).toBe(overlay);
    const tints = tintsOf(viewer.element(2));
    expect(tints).toHaveLength(2);
    expect(tints[0]!.dataset.mark).toBe('a');
    expect(tints[0]!.getAttribute('aria-hidden')).toBe('true');
    expect([tints[0]!.style.left, tints[0]!.style.top]).toEqual(['10%', '4.988%']);
    expect([tints[0]!.style.width, tints[0]!.style.height]).toEqual(['16.807%', '2.375%']);
    layer.destroy();
  });

  it('draws a region as one outline, not a tint', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([regionMark('r', 1)]);
    const page = viewer.element(1);
    expect(tintsOf(page)).toHaveLength(0);
    const outline = page.querySelector<HTMLElement>('.rd-mark-outline')!;
    expect(outline.dataset.mark).toBe('r');
    expect([outline.style.left, outline.style.width]).toEqual(['16.807%', '50.42%']);
    layer.destroy();
  });

  it('marks a selection that is only being asked about as pending, without a marker', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([{ ...textMark('pending', 1), pending: true }]);
    expect(tintsOf(viewer.element(1))[0]!.dataset.pending).toBe('true');
    expect(pinsOf(viewer.element(1))).toHaveLength(0);
    layer.destroy();
  });

  it('replaces what was drawn, and removes the overlay of a page left without marks', () => {
    const viewer = fakeViewer([1, 2]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1), textMark('b', 2)]);
    layer.set([textMark('c', 2)]);
    expect(overlayOf(viewer.element(1))).toBeNull();
    expect(tintsOf(viewer.element(2)).map((tint) => tint.dataset.mark)).toEqual(['c', 'c']);
    expect(pinsOf(viewer.element(2)).map((pin) => pin.dataset.mark)).toEqual(['c']);
    layer.set([]);
    expect(overlayOf(viewer.element(2))).toBeNull();
    layer.destroy();
  });

  it('puts the overlay straight back when pdf.js empties the page to redraw it', async () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1)]);
    const page = viewer.element(1);
    // What PDFPageView.reset does: every child goes, then new layers are added.
    page.replaceChildren(document.createElement('canvas'));
    expect(overlayOf(page)).toBeNull();
    await flush();
    expect(tintsOf(page)).toHaveLength(2);
    expect(pinsOf(page)).toHaveLength(1);
    expect(page.lastElementChild).toBe(overlayOf(page));
    layer.destroy();
  });

  it('draws again when a page is rendered, and stays the last child', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1)]);
    const page = viewer.element(1);
    page.appendChild(document.createElement('div')).className = 'textLayer';
    viewer.rendered(1);
    expect(page.querySelectorAll(`.${OVERLAY_CLASS}`)).toHaveLength(1);
    expect(page.lastElementChild).toBe(overlayOf(page));
    layer.destroy();
  });

  it('keeps marks for a page that has no element yet and draws them when it is rendered', () => {
    const viewer = fakeViewer([]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 7)]);
    viewer.add(7);
    viewer.rendered(7);
    expect(tintsOf(viewer.element(7))).toHaveLength(2);
    layer.destroy();
  });

  it('destroy removes every overlay and stops listening', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1)]);
    layer.destroy();
    expect(overlayOf(viewer.element(1))).toBeNull();
    expect(viewer.listeners.size).toBe(0);
  });
});

describe('MarksLayer: margin markers', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('gives each saved thread one marker at the height of its first rect', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1, 800), regionMark('r', 1)]);
    const pins = pinsOf(viewer.element(1));
    expect(pins.map((pin) => pin.dataset.mark)).toEqual(['a', 'r']);
    // The text mark's first line is 42 points under the top of an 842-point page.
    expect(pins[0]!.style.top).toBe('4.988%');
    // The region's upper edge is at y = 600: 242 points down.
    expect(pins[1]!.style.top).toBe('28.741%');
    expect(pins.map((pin) => pin.dataset.kind)).toEqual(['text', 'region']);
    expect(pins.every((pin) => pin.tagName === 'BUTTON' && pin.type === 'button')).toBe(true);
    layer.destroy();
  });

  it('says on hover what the thread is, also to assistive technology', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([{ ...textMark('a', 1), label: 'Why is it scaled?' }]);
    const pin = pinsOf(viewer.element(1))[0]!;
    expect(pin.title).toBe('Why is it scaled?');
    expect(pin.getAttribute('aria-label')).toBe('Why is it scaled?');
    // The overlay itself is not hidden from assistive technology: its markers are buttons.
    expect(overlayOf(viewer.element(1))!.hasAttribute('aria-hidden')).toBe(false);
    layer.destroy();
  });

  it('puts markers at the same height side by side, in columns', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([
      textMark('a', 1, 800),
      textMark('b', 1, 800), // the same line
      textMark('c', 1, 790), // 10 points lower: still the same height
      textMark('d', 1, 400), // far below
    ]);
    const column = (id: string): string =>
      pinsOf(viewer.element(1))
        .find((pin) => pin.dataset.mark === id)!
        .style.getPropertyValue('--rd-pin-column');
    expect(['a', 'b', 'c', 'd'].map(column)).toEqual(['0', '1', '2', '0']);
    layer.destroy();
  });

  it('a click opens the thread, with the place of the marker on screen', () => {
    const viewer = fakeViewer([1]);
    const onOpen = vi.fn();
    const layer = new MarksLayer(viewer.host, { onOpen });
    layer.set([textMark('a', 1), textMark('b', 1, 300)]);
    const pin = pinsOf(viewer.element(1))[1]!;
    const place = { left: 700, top: 400, right: 714, bottom: 414, width: 14, height: 14 };
    pin.getBoundingClientRect = () => place as DOMRect;
    pin.click();
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('b', place);
    layer.destroy();
  });

  it('a press on a marker neither starts nor clears a selection on the page', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1)]);
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    pinsOf(viewer.element(1))[0]!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    layer.destroy();
  });

  it('only markers are buttons: tints and outlines are plain, inert elements', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1), regionMark('r', 1)]);
    const overlay = overlayOf(viewer.element(1))!;
    const interactive = [...overlay.querySelectorAll('button, a, [tabindex]')];
    expect(interactive.every((element) => element.classList.contains(PIN_CLASS))).toBe(true);
    expect(interactive).toHaveLength(2);
    layer.destroy();
  });

  it('a deleted thread loses its tint and its marker at once', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1), textMark('b', 1, 300)]);
    layer.set([textMark('b', 1, 300)]);
    const page = viewer.element(1);
    expect(page.querySelectorAll('[data-mark="a"]')).toHaveLength(0);
    expect(page.querySelectorAll('[data-mark="b"]')).toHaveLength(3);
    layer.destroy();
  });
});

describe('MarksLayer: where a marker is', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('gives the place of the marker of a saved thread, on whichever page it is', () => {
    const viewer = fakeViewer([1, 2]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1), regionMark('b', 2)]);
    const pin = pinsOf(viewer.element(2))[0]!;
    const box = { left: 560, top: 310, right: 574, bottom: 324, width: 14, height: 14 };
    pin.getBoundingClientRect = () => box as DOMRect;
    expect(layer.pinRect('b')).toBe(box);
    expect(layer.pinRect('a')).not.toBeNull();
    layer.destroy();
  });

  it('has none for a thread without a marker: unknown, still pending, or marks not shown', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1), { ...textMark('p', 1, 400), pending: true }]);
    expect(layer.pinRect('nobody')).toBeNull();
    expect(layer.pinRect('p')).toBeNull();
    layer.set([]);
    expect(layer.pinRect('a')).toBeNull();
    layer.destroy();
  });
});
