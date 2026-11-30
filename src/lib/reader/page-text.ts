// The text of a PDF page, as sent to the API: extracted with pdf.js, whitespace normalized,
// and kept per (docId, page) in IndexedDB so a follow-up or a later question does not pay for
// the extraction again. Only the pages a request needs are ever extracted.
import { estimateTokens } from '../context/budget';
import { getPageText, putPageText } from './db';

export interface PageText {
  /** Normalized text; empty when the page has no text layer. */
  text: string;
  /** Whether the page has a text layer worth sending as text. */
  hasText: boolean;
}

/**
 * A page with fewer characters than this (not counting whitespace) is treated as having no
 * text layer: a scan with a stray page number or a stamp on it is still a scan, and is sent as
 * an image.
 */
export const MIN_TEXT_LAYER_CHARS = 16;

/**
 * The part of pdf.js's text content this module reads. Text items carry `str`; marked-content
 * markers carry only a `type` and are skipped.
 */
export interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
  type?: string;
}

/** The part of a pdf.js document this module needs (PDFDocumentProxy satisfies it). */
export interface TextSource {
  getPage(page: number): Promise<{
    getTextContent(): Promise<{ items: TextItemLike[] }>;
  }>;
}

const NUL = String.fromCharCode(0);
const NO_BREAK_SPACE = String.fromCharCode(0xa0);
/** Runs of blanks inside a line: space, tab, no-break space, form feed, vertical tab. */
const BLANKS = new RegExp(`[ \\t\\f\\v${NO_BREAK_SPACE}]+`, 'g');

/**
 * Text items in reading order, as plain text: one line per text line, runs of spaces and tabs
 * collapsed, no leading or trailing blanks on a line, at most one empty line in a row.
 */
export function normalizePageText(items: TextItemLike[]): string {
  let raw = '';
  for (const item of items) {
    if (typeof item.str !== 'string') continue; // marked-content markers carry no text
    raw += item.str;
    if (item.hasEOL) raw += '\n';
  }
  return raw
    .split(NUL)
    .join('')
    .split('\n')
    .map((line) => line.replace(BLANKS, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function pageTextFrom(items: TextItemLike[]): PageText {
  const text = normalizePageText(items);
  const hasText = text.replace(/\s/g, '').length >= MIN_TEXT_LAYER_CHARS;
  return { text: hasText ? text : '', hasText };
}

export async function extractPageText(doc: TextSource, page: number): Promise<PageText> {
  const content = await (await doc.getPage(page)).getTextContent();
  return pageTextFrom(content.items);
}

/**
 * The text of one page, from the store when it is there, otherwise extracted and stored. A
 * store that fails (private mode, quota) costs only the caching, never the text.
 */
export async function readPageText(
  docId: string,
  doc: TextSource,
  page: number,
): Promise<PageText> {
  const cached = await getPageText(docId, page).catch(() => undefined);
  if (cached) return { text: cached.text, hasText: cached.hasText };
  const extracted = await extractPageText(doc, page);
  await putPageText({ docId, page, ...extracted }).catch(() => false);
  return extracted;
}

/** Estimated tokens of a page's text: the repo-wide chars / 3.5 estimate. */
export function textTokens(text: string): number {
  return estimateTokens(text);
}
