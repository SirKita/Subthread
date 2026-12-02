// A region of a page as the context of a side question: for scans, figures, tables and
// equations, where there is no text to select. The region is kept as one rectangle in PDF
// points and sent as a picture rendered from the PDF itself, never from the screen, so its
// sharpness does not depend on the zoom the reader happens to be at.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { t } from '../i18n';
import {
  imageTokens,
  PAGE_IMAGE_LONG_EDGE,
  PAGE_IMAGE_QUALITY,
  PAGE_IMAGE_TYPE,
  toBase64,
  type PageImage,
  type PageImageSize,
} from './page-image';
import type { DocumentContext, PdfRect } from './selection';

/** A drawn box smaller than this in either direction (CSS pixels) is a slip, not a region. */
export const MIN_REGION_PX = 12;
/** A region is never rendered above this many pixels per PDF point: 4x the page's own size. */
export const REGION_MAX_SCALE = 4;

/** What the popover header and the history show for a region: "Region, page 14". */
export function regionLabel(page: number): string {
  return t('readerRegionLabel', String(page));
}

export function regionContext(docId: string, page: number, rect: PdfRect): DocumentContext {
  return { kind: 'region', highlight: regionLabel(page), page, rects: [rect], docId };
}

/**
 * The pixel size a region of `width` x `height` PDF points is rendered at: its long edge up to
 * PAGE_IMAGE_LONG_EDGE pixels, but never more than REGION_MAX_SCALE pixels per point, so a small
 * region is not blown up beyond what the page holds.
 */
export function regionImageSize(
  width: number,
  height: number,
  longEdge: number = PAGE_IMAGE_LONG_EDGE,
  maxScale: number = REGION_MAX_SCALE,
): PageImageSize {
  const longest = Math.max(width, height, 1e-6);
  const scale = Math.min(longEdge / longest, maxScale);
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  return {
    width: pixelWidth,
    height: pixelHeight,
    scale,
    tokens: imageTokens(pixelWidth, pixelHeight),
  };
}

/** Render the part of a page inside `rect` offscreen and encode it. Needs a canvas. */
export async function renderRegionImage(
  doc: PDFDocumentProxy,
  page: number,
  rect: PdfRect,
): Promise<PageImage> {
  const pdfPage = await doc.getPage(page);
  // Where the rectangle lands on the page as it is shown (rotation included), at scale 1.
  const base = pdfPage.getViewport({ scale: 1 });
  const [ax = 0, ay = 0] = base.convertToViewportPoint(rect[0], rect[1]) as number[];
  const [bx = 0, by = 0] = base.convertToViewportPoint(rect[2], rect[3]) as number[];
  const left = Math.max(0, Math.min(ax, bx));
  const top = Math.max(0, Math.min(ay, by));
  const right = Math.min(base.width, Math.max(ax, bx));
  const bottom = Math.min(base.height, Math.max(ay, by));
  if (right - left <= 0 || bottom - top <= 0) {
    throw new Error('reader: the region lies outside its page');
  }
  const size = regionImageSize(right - left, bottom - top);

  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  // The whole page is drawn shifted, so that the region's corner lands on the canvas corner.
  const viewport = pdfPage.getViewport({
    scale: size.scale,
    offsetX: -left * size.scale,
    offsetY: -top * size.scale,
  });
  await pdfPage.render({ canvas, viewport }).promise;
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, PAGE_IMAGE_TYPE, PAGE_IMAGE_QUALITY),
  );
  if (!blob) throw new Error('reader: region image could not be encoded');
  return {
    page,
    mediaType: PAGE_IMAGE_TYPE,
    data: toBase64(new Uint8Array(await blob.arrayBuffer())),
    width: size.width,
    height: size.height,
    tokens: size.tokens,
  };
}
