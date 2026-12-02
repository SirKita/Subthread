// From a text selection in the reader to the context of a side question: what was highlighted,
// on which page, and where on that page. Reads pdf.js's DOM (a `.textLayer` inside a `.page`
// that carries `data-page-number`), nothing else of pdf.js.

/** A rectangle on a page in PDF points: [x1, y1, x2, y2] with x1 <= x2 and y1 <= y2. */
export type PdfRect = [number, number, number, number];

export interface DocumentContext {
  /** A passage of page text, or a rectangle the user drew on a page (region.ts). */
  kind: 'text' | 'region';
  /**
   * The selected text, whitespace collapsed. For a region, which quotes nothing, the label the
   * popover and the history show in its place ("Region, page 14").
   */
  highlight: string;
  /** 1-based page the selection starts on. */
  page: number;
  /** Where the selection lies on that page, in PDF points (independent of zoom). One for a region. */
  rects: PdfRect[];
  /** The document the selection was made in (see doc-id.ts). */
  docId: string;
}

export const MIN_HIGHLIGHT_CHARS = 2;
export const MAX_HIGHLIGHT_CHARS = 4000;

/** What the adapter needs from the reader. */
export interface SelectionHost {
  /** The element pdf.js renders pages into. */
  container: Element;
  /** The open document, or null when there is none. */
  docId(): string | null;
  /** Rectangles in client coordinates, as rectangles on `page` in PDF points. */
  toPdfRects(page: number, rects: DOMRect[]): PdfRect[];
}

const elementOf = (node: Node | null): Element | null =>
  node instanceof Element ? node : (node?.parentElement ?? null);

/** Selected text as one line: the text layer breaks lines where the page does. */
export function normalizeHighlight(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * The context for the current selection, or null when it is not a usable selection of page
 * text: nothing selected, a selection that starts outside a page's text layer (the toolbar, the
 * empty state, a margin) or leaves the document, text shorter than 2 or longer than 4,000
 * characters, or no open document. A selection that runs over several pages belongs to the
 * page it starts on.
 */
export function extractSelection(
  selection: Selection,
  host: SelectionHost,
): DocumentContext | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const layer = elementOf(range.startContainer)?.closest('.textLayer');
  if (!layer || !host.container.contains(layer)) return null;
  const end = elementOf(range.endContainer);
  if (!end || !host.container.contains(end)) return null;

  const pageElement = layer.closest('.page');
  const page = Number(pageElement?.getAttribute('data-page-number'));
  if (!pageElement || !Number.isInteger(page) || page < 1) return null;

  const highlight = normalizeHighlight(selection.toString());
  if (highlight.length < MIN_HIGHLIGHT_CHARS || highlight.length > MAX_HIGHLIGHT_CHARS) return null;

  const docId = host.docId();
  if (!docId) return null;

  // Only the part of the selection that lies on its first page.
  const pageBox = pageElement.getBoundingClientRect();
  const onPage = Array.from(range.getClientRects()).filter((rect) => {
    if (rect.width < 0.5 || rect.height < 0.5) return false;
    const middle = (rect.top + rect.bottom) / 2;
    return middle >= pageBox.top && middle <= pageBox.bottom;
  });

  return { kind: 'text', highlight, page, rects: host.toPdfRects(page, onPage), docId };
}
