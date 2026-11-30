// A page as an image for the API. We bound the cost by the size we send: the long edge is fixed,
// so a page costs the same number of tokens whatever zoom the reader is at.
import type { PDFDocumentProxy } from 'pdfjs-dist';

/** Long edge of a page image in pixels. An A4 page comes to 1108 x 1568, 2,240 tokens. */
export const PAGE_IMAGE_LONG_EDGE = 1568;
export const PAGE_IMAGE_TYPE = 'image/webp';
export const PAGE_IMAGE_QUALITY = 0.8;

/** The API prices an image in 28-pixel patches: ceil(width / 28) x ceil(height / 28) tokens. */
const PATCH = 28;

export function imageTokens(width: number, height: number): number {
  return Math.ceil(width / PATCH) * Math.ceil(height / PATCH);
}

export interface PageImageSize {
  width: number;
  height: number;
  /** Pixels per PDF point. */
  scale: number;
  tokens: number;
}

/** The pixel size a page of `pageWidth` x `pageHeight` points is rendered at. */
export function pageImageSize(
  pageWidth: number,
  pageHeight: number,
  longEdge: number = PAGE_IMAGE_LONG_EDGE,
): PageImageSize {
  const scale = longEdge / Math.max(pageWidth, pageHeight);
  const width = Math.max(1, Math.round(pageWidth * scale));
  const height = Math.max(1, Math.round(pageHeight * scale));
  return { width, height, scale, tokens: imageTokens(width, height) };
}

export interface PageImage {
  page: number;
  mediaType: typeof PAGE_IMAGE_TYPE;
  /** Base64, no data: prefix. */
  data: string;
  width: number;
  height: number;
  tokens: number;
}

/** What a page would cost as an image, without rendering it. */
export async function measurePageImage(
  doc: PDFDocumentProxy,
  page: number,
): Promise<PageImageSize> {
  const viewport = (await doc.getPage(page)).getViewport({ scale: 1 });
  return pageImageSize(viewport.width, viewport.height);
}

/** Render a page offscreen and encode it. Runs in the reader page: it needs a canvas. */
export async function renderPageImage(doc: PDFDocumentProxy, page: number): Promise<PageImage> {
  const pdfPage = await doc.getPage(page);
  const base = pdfPage.getViewport({ scale: 1 });
  const size = pageImageSize(base.width, base.height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  await pdfPage.render({ canvas, viewport: pdfPage.getViewport({ scale: size.scale }) }).promise;
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, PAGE_IMAGE_TYPE, PAGE_IMAGE_QUALITY),
  );
  if (!blob) throw new Error('reader: page image could not be encoded');
  return {
    page,
    mediaType: PAGE_IMAGE_TYPE,
    data: toBase64(new Uint8Array(await blob.arrayBuffer())),
    width: size.width,
    height: size.height,
    tokens: size.tokens,
  };
}

/** Base64 of raw bytes, in chunks: one String.fromCharCode call cannot take a whole image. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}
