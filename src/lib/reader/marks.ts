// Where a selection sits on its page, as fractions of the page box. Marks are positioned in
// percentages, so they stay in place through zoom, layout and theme changes without being
// recalculated. Pure maths: no DOM, no pdf.js.
import type { PdfRect } from './selection';

/** What pdf.js knows about a page's box: its view box in PDF points and its rotation. */
export interface PageGeometry {
  /** [x0, y0, x1, y1] in PDF points; y grows upward. */
  viewBox: [number, number, number, number];
  /** Clockwise, a multiple of 90 degrees. */
  rotation: number;
}

/** A rectangle on the page as it is shown: fractions (0 to 1) of its width and height. */
export interface PageBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** A point in PDF points as a fraction of the shown page, measured from its top-left corner. */
export function pointToFraction(x: number, y: number, geometry: PageGeometry): [number, number] {
  const [x0, y0, x1, y1] = geometry.viewBox;
  const width = x1 - x0 || 1;
  const height = y1 - y0 || 1;
  // How far along the unrotated page: from its left edge, and down from its top edge.
  const across = (x - x0) / width;
  const down = (y1 - y) / height;
  switch ((((geometry.rotation % 360) + 360) % 360) as 0 | 90 | 180 | 270) {
    case 90:
      return [1 - down, across];
    case 180:
      return [1 - across, 1 - down];
    case 270:
      return [down, 1 - across];
    default:
      return [across, down];
  }
}

/** A rectangle in PDF points as a box on the shown page, clipped to the page. */
export function rectToBox(rect: PdfRect, geometry: PageGeometry): PageBox {
  const [ax, ay] = pointToFraction(rect[0], rect[1], geometry);
  const [bx, by] = pointToFraction(rect[2], rect[3], geometry);
  const left = clamp01(Math.min(ax, bx));
  const top = clamp01(Math.min(ay, by));
  const right = clamp01(Math.max(ax, bx));
  const bottom = clamp01(Math.max(ay, by));
  return { left, top, width: right - left, height: bottom - top };
}

/** A fraction as a CSS percentage, short enough to read in the DOM. */
export function percent(fraction: number): string {
  return `${Math.round(fraction * 100000) / 1000}%`;
}

// ---- margin markers ----

/**
 * Markers closer than this, as a fraction of the page height, count as being at the same
 * height and are put side by side. 3% of an A4 page is about two lines of text; a marker
 * (14 CSS pixels) is smaller than that from 50% zoom up.
 */
export const PIN_SAME_HEIGHT = 0.03;

export interface PinInput {
  id: string;
  /** Top of the thread's first rect, as a fraction of the page height. */
  top: number;
}

export interface PinPlace extends PinInput {
  /** 0 is the column next to the page edge; higher columns lie further into the page. */
  column: number;
}

/**
 * Give every marker of one page a column so that no two markers of a column are closer than
 * `tolerance`: markers at the same height end up side by side instead of on top of each other.
 * Markers keep their own height. The result is in the order of the input.
 */
export function stackPins(pins: PinInput[], tolerance: number = PIN_SAME_HEIGHT): PinPlace[] {
  const order = pins.map((pin, index) => ({ pin, index })).sort((a, b) => a.pin.top - b.pin.top);
  // For each column, the height of the marker placed in it last (the lowest so far).
  const lowest: number[] = [];
  const columns = new Array<number>(pins.length).fill(0);
  for (const { pin, index } of order) {
    let column = lowest.findIndex((top) => pin.top - top >= tolerance);
    if (column < 0) column = lowest.length;
    lowest[column] = pin.top;
    columns[index] = column;
  }
  return pins.map((pin, index) => ({ ...pin, column: columns[index]! }));
}
