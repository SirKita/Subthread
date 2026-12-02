// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractSelection,
  MAX_HIGHLIGHT_CHARS,
  MIN_HIGHLIGHT_CHARS,
  normalizeHighlight,
  type PdfRect,
  type SelectionHost,
} from './selection';

const DOC_ID = 'a'.repeat(64);

/** The part of pdf.js's page DOM the adapter reads: pages with a text layer of spans. */
function buildViewer(pageNumbers: number[]) {
  const container = document.createElement('div');
  container.className = 'rd-viewer';
  const viewer = container.appendChild(document.createElement('div'));
  viewer.className = 'pdfViewer';
  const spans = new Map<number, HTMLElement>();
  pageNumbers.forEach((number, index) => {
    const page = viewer.appendChild(document.createElement('div'));
    page.className = 'page';
    page.setAttribute('data-page-number', String(number));
    // Pages stacked 1000px apart, each 800px tall.
    page.getBoundingClientRect = () =>
      ({ top: index * 1000, bottom: index * 1000 + 800, left: 0, right: 600 }) as DOMRect;
    const layer = page.appendChild(document.createElement('div'));
    layer.className = 'textLayer';
    const span = layer.appendChild(document.createElement('span'));
    span.textContent = `Text of page ${number}, with the attention mechanism in it.`;
    spans.set(number, span);
  });
  document.body.appendChild(container);
  return { container, spans };
}

const rect = (top: number, left = 50, width = 200, height = 14): DOMRect =>
  ({ top, bottom: top + height, left, right: left + width, width, height }) as DOMRect;

/** A selection from `start` to `end` with the given text and client rects. */
function selectionOf(options: {
  start: Node | null;
  end?: Node | null;
  text: string;
  rects?: DOMRect[];
  collapsed?: boolean;
}): Selection {
  return {
    isCollapsed: options.collapsed ?? false,
    rangeCount: 1,
    toString: () => options.text,
    getRangeAt: () => ({
      startContainer: options.start,
      endContainer: options.end ?? options.start,
      getClientRects: () => options.rects ?? [rect(120)],
    }),
  } as unknown as Selection;
}

describe('extractSelection', () => {
  let viewer: ReturnType<typeof buildViewer>;
  let host: SelectionHost;
  let toPdfRects: ReturnType<typeof vi.fn<SelectionHost['toPdfRects']>>;

  beforeEach(() => {
    viewer = buildViewer([13, 14, 15]);
    toPdfRects = vi.fn<SelectionHost['toPdfRects']>((_page, rects) =>
      rects.map((r): PdfRect => [r.left, r.top, r.right, r.bottom]),
    );
    host = { container: viewer.container, docId: () => DOC_ID, toPdfRects };
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  const textOf = (page: number): Node => viewer.spans.get(page)!.firstChild!;

  it('turns a selection in a page text layer into highlight, page, rects and docId', () => {
    const ctx = extractSelection(
      selectionOf({ start: textOf(14), text: 'attention mechanism', rects: [rect(1120)] }),
      host,
    );
    expect(ctx).toEqual({
      kind: 'text',
      highlight: 'attention mechanism',
      page: 14,
      rects: [[50, 1120, 250, 1134]],
      docId: DOC_ID,
    });
    expect(toPdfRects).toHaveBeenCalledExactlyOnceWith(14, [rect(1120)]);
  });

  it('collapses line breaks and runs of whitespace in the highlight', () => {
    const ctx = extractSelection(
      selectionOf({ start: textOf(14), text: '  the attention\nmechanism \n\n in  it ' }),
      host,
    );
    expect(ctx?.highlight).toBe('the attention mechanism in it');
    expect(normalizeHighlight('a\t\nb')).toBe('a b');
  });

  it('a selection that runs over two pages belongs to the page it starts on', () => {
    const ctx = extractSelection(
      selectionOf({
        start: textOf(13),
        end: textOf(14),
        text: 'end of page 13 and start of page 14',
        // Two lines on page 13 (top 0..800), one on page 14 (top 1000..1800).
        rects: [rect(700), rect(760), rect(1010)],
      }),
      host,
    );
    expect(ctx?.page).toBe(13);
    expect(ctx?.highlight).toBe('end of page 13 and start of page 14');
    expect(ctx?.rects).toEqual([
      [50, 700, 250, 714],
      [50, 760, 250, 774],
    ]);
  });

  it('ignores the empty rects a browser reports between lines', () => {
    const ctx = extractSelection(
      selectionOf({
        start: textOf(13),
        text: 'two lines',
        rects: [rect(100), rect(118, 50, 0, 14), rect(120, 50, 200, 0), rect(140)],
      }),
      host,
    );
    expect(ctx?.rects).toHaveLength(2);
  });

  it('accepts a selection that ends in the page margin, outside the text layer', () => {
    const page = viewer.container.querySelector('.page[data-page-number="14"]')!;
    const ctx = extractSelection(
      selectionOf({ start: textOf(14), end: page, text: 'attention mechanism' }),
      host,
    );
    expect(ctx?.page).toBe(14);
  });

  describe('returns null', () => {
    it('for a collapsed or empty selection', () => {
      expect(
        extractSelection(selectionOf({ start: textOf(14), text: '', collapsed: true }), host),
      ).toBeNull();
      expect(extractSelection({ isCollapsed: false, rangeCount: 0 } as Selection, host)).toBeNull();
    });

    it('for a selection outside page text', () => {
      const toolbar = document.body.appendChild(document.createElement('header'));
      toolbar.textContent = 'paper.pdf';
      expect(
        extractSelection(selectionOf({ start: toolbar.firstChild, text: 'paper.pdf' }), host),
      ).toBeNull();
      // Inside a page, but not in its text layer (an annotation, the canvas wrapper).
      const page = viewer.container.querySelector('.page[data-page-number="14"]')!;
      const other = page.appendChild(document.createElement('div'));
      other.textContent = 'not page text';
      expect(
        extractSelection(selectionOf({ start: other.firstChild, text: 'not page text' }), host),
      ).toBeNull();
    });

    it('for a text layer that is not part of the reader', () => {
      const stray = document.body.appendChild(document.createElement('div'));
      stray.className = 'textLayer';
      stray.textContent = 'a look-alike elsewhere on the page';
      expect(
        extractSelection(selectionOf({ start: stray.firstChild, text: 'a look-alike' }), host),
      ).toBeNull();
    });

    it('for a selection that leaves the document', () => {
      const outside = document.body.appendChild(document.createElement('p'));
      outside.textContent = 'outside';
      expect(
        extractSelection(
          selectionOf({ start: textOf(14), end: outside.firstChild, text: 'attention outside' }),
          host,
        ),
      ).toBeNull();
    });

    it('below 2 and above 4,000 characters', () => {
      expect([MIN_HIGHLIGHT_CHARS, MAX_HIGHLIGHT_CHARS]).toEqual([2, 4000]);
      const of = (text: string) => extractSelection(selectionOf({ start: textOf(14), text }), host);
      expect(of('a')).toBeNull();
      expect(of(' a  ')).toBeNull(); // one character once trimmed
      expect(of('ab')?.highlight).toBe('ab');
      expect(of('x'.repeat(4000))?.highlight).toHaveLength(4000);
      expect(of('x'.repeat(4001))).toBeNull();
    });

    it('when no document is open', () => {
      host.docId = () => null;
      expect(
        extractSelection(selectionOf({ start: textOf(14), text: 'attention' }), host),
      ).toBeNull();
    });

    it('for a page element without a usable page number', () => {
      viewer.container
        .querySelector('.page[data-page-number="14"]')!
        .removeAttribute('data-page-number');
      expect(
        extractSelection(selectionOf({ start: textOf(14), text: 'attention' }), host),
      ).toBeNull();
    });
  });
});
