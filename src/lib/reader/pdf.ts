// The one place that hands a PDF to pdf.js.
//
// Bytes only: a document is always opened from bytes the user picked or dropped. Never pass a
// `url` to getDocument: that would make pdf.js fetch it, and api.anthropic.com is the
// extension's only network destination. Everything pdf.js loads besides the document (its two
// workers, character maps, standard fonts, wasm decoders, the ICC profile) ships inside the
// extension and is read from the extension's own origin.
import {
  getDocument,
  GlobalWorkerOptions,
  VerbosityLevel,
  type PDFDocumentProxy,
} from 'pdfjs-dist';
import rendererUrl from 'pdfjs-dist/build/pdf.renderer.min.mjs?url';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { classifyPdfError, toReaderError } from './errors';

GlobalWorkerOptions.workerSrc = workerUrl;
// pdf.js 6 paints pages in a second worker; without this it falls back to the main thread.
GlobalWorkerOptions.rendererSrc = rendererUrl;

/** Bundled pdf.js assets (see pdfjsAssets in wxt.config.ts). Trailing slashes are required. */
const ASSETS = chrome.runtime.getURL('pdfjs/');
export const PDF_IMAGE_RESOURCES = `${ASSETS}images/`;

export interface LoadedPdf {
  doc: PDFDocumentProxy;
  /** Stop the workers of this document and free its memory. */
  destroy(): Promise<void>;
}

/**
 * Parse a PDF from its bytes. pdf.js takes ownership of the buffer (it is transferred to the
 * worker), so hash or copy the bytes before calling this. Rejects with a ReaderError: 'password'
 * for a protected file (no password prompt yet), 'invalid' for anything that is not a readable
 * PDF.
 */
export async function loadPdf(bytes: Uint8Array): Promise<LoadedPdf> {
  const task = getDocument({
    data: bytes,
    cMapUrl: `${ASSETS}cmaps/`,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    wasmUrl: `${ASSETS}wasm/`,
    iccUrl: `${ASSETS}iccs/`,
    // Errors only: pdf.js warnings can quote names and strings from inside the document.
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const doc = await task.promise;
    return { doc, destroy: () => task.destroy() };
  } catch (error) {
    await task.destroy().catch(() => {});
    throw toReaderError(error, classifyPdfError);
  }
}
