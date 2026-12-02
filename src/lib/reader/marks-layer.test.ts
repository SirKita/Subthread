// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { PageGeometry } from './marks';
import { MarksLayer, OVERLAY_CLASS, type Mark, type MarksHost } from './marks-layer';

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
const textMark = (id: string, page: number, top = 800): Mark => ({
  id,
  page,
  kind: 'text',
  rects: [
    [59.5, top - 20, 159.5, top],
    [59.5, top - 44, 119, top - 24],
  ],
});
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('MarksLayer', () => {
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
    expect(overlay.getAttribute('aria-hidden')).toBe('true');
    const tints = [...overlay.querySelectorAll<HTMLElement>('.rd-mark-tint')];
    expect(tints).toHaveLength(2);
    expect(tints[0]!.dataset.mark).toBe('a');
    expect([tints[0]!.style.left, tints[0]!.style.top]).toEqual(['10%', '4.988%']);
    expect([tints[0]!.style.width, tints[0]!.style.height]).toEqual(['16.807%', '2.375%']);
    layer.destroy();
  });

  it('marks a selection that is only being asked about as pending', () => {
    const viewer = fakeViewer([1]);
    const layer = new MarksLayer(viewer.host);
    layer.set([{ ...textMark('pending', 1), pending: true }]);
    const tint = overlayOf(viewer.element(1))!.querySelector<HTMLElement>('.rd-mark-tint')!;
    expect(tint.dataset.pending).toBe('true');
    layer.destroy();
  });

  it('replaces what was drawn, and removes the overlay of a page left without marks', () => {
    const viewer = fakeViewer([1, 2]);
    const layer = new MarksLayer(viewer.host);
    layer.set([textMark('a', 1), textMark('b', 2)]);
    layer.set([textMark('c', 2)]);
    expect(overlayOf(viewer.element(1))).toBeNull();
    const marks = [...overlayOf(viewer.element(2))!.children].map(
      (child) => (child as HTMLElement).dataset.mark,
    );
    expect(marks).toEqual(['c', 'c']);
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
    expect(overlayOf(page)?.children).toHaveLength(2);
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
    expect(overlayOf(viewer.element(7))?.children).toHaveLength(2);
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
