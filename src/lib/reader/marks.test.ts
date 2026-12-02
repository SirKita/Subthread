import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { percent, pointToFraction, rectToBox, type PageBox, type PageGeometry } from './marks';
import type { PdfRect } from './selection';

const A4: PageGeometry = { viewBox: [0, 0, 595, 842], rotation: 0 };
const near = (box: PageBox, want: Partial<PageBox>): void => {
  for (const key of Object.keys(want) as Array<keyof PageBox>) {
    expect(box[key]).toBeCloseTo(want[key]!, 6);
  }
};

describe('rectToBox', () => {
  it('measures from the top-left corner of the page, in fractions of its size', () => {
    // 100 points wide, 20 high, its top 42 points under the top edge of the page.
    near(rectToBox([59.5, 780, 159.5, 800], A4), {
      left: 0.1,
      top: 42 / 842,
      width: 100 / 595,
      height: 20 / 842,
    });
  });

  it('does not care which corners the rectangle is given by', () => {
    expect(rectToBox([159.5, 800, 59.5, 780], A4)).toEqual(rectToBox([59.5, 780, 159.5, 800], A4));
  });

  it('respects a view box that does not start at the origin', () => {
    const shifted: PageGeometry = { viewBox: [100, 50, 695, 892], rotation: 0 };
    near(rectToBox([159.5, 830, 259.5, 850], shifted), rectToBox([59.5, 780, 159.5, 800], A4));
  });

  it('clips a rectangle that reaches past the page', () => {
    near(rectToBox([-50, 800, 100, 900], A4), { left: 0, top: 0, width: 100 / 595 });
    expect(rectToBox([700, 100, 800, 200], A4).width).toBe(0);
  });

  it('turns with a rotated page', () => {
    const rect: PdfRect = [0, 742, 100, 842]; // the top-left corner of the unrotated page
    const at = (rotation: number): PageBox => rectToBox(rect, { ...A4, rotation });
    near(at(0), { left: 0, top: 0 });
    near(at(90), { left: 1 - 100 / 842, top: 0 }); // now the top-right corner
    near(at(180), { left: 1 - 100 / 595, top: 1 - 100 / 842 }); // bottom right
    near(at(270), { left: 0, top: 1 - 100 / 595 }); // bottom left
    near(at(-90), at(270));
    near(at(450), at(90));
  });

  it('agrees with pdf.js about where a rectangle lands, in every rotation', async () => {
    const file = fileURLToPath(new URL('../../../tests/fixtures/mixed-sizes.pdf', import.meta.url));
    const task = getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 });
    try {
      const doc = await task.promise;
      const rect: PdfRect = [72, 400, 300, 440];
      for (const pageNumber of [1, 2, 3]) {
        const page = await doc.getPage(pageNumber);
        for (const rotation of [0, 90, 180, 270]) {
          const viewport = page.getViewport({ scale: 1.7, rotation });
          const [x1 = 0, y1 = 0] = viewport.convertToViewportPoint(rect[0], rect[1]) as number[];
          const [x2 = 0, y2 = 0] = viewport.convertToViewportPoint(rect[2], rect[3]) as number[];
          const [vx0 = 0, vy0 = 0, vx1 = 0, vy1 = 0] = viewport.viewBox;
          near(rectToBox(rect, { viewBox: [vx0, vy0, vx1, vy1], rotation }), {
            left: Math.min(x1, x2) / viewport.width,
            top: Math.min(y1, y2) / viewport.height,
            width: Math.abs(x2 - x1) / viewport.width,
            height: Math.abs(y2 - y1) / viewport.height,
          });
        }
      }
    } finally {
      await task.destroy();
    }
  });
});

describe('pointToFraction and percent', () => {
  it('maps the corners of the page', () => {
    expect(pointToFraction(0, 842, A4)).toEqual([0, 0]);
    expect(pointToFraction(595, 0, A4)).toEqual([1, 1]);
  });

  it('writes a fraction as a short percentage', () => {
    expect(percent(0.1)).toBe('10%');
    expect(percent(1 / 3)).toBe('33.333%');
    expect(percent(0)).toBe('0%');
  });
});
