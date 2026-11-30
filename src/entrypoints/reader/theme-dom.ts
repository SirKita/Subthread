// Painting the reader theme: one attribute on <html> that the stylesheet keys off, plus a
// per-browser hint so the next load starts in the right colours before settings arrive.
import type { ResolvedTheme } from '../../lib/reader/theme';
import { isReaderTheme, type ReaderTheme } from '../../lib/storage/settings';

/** Display cache only. The setting itself lives in the extension's settings. */
const HINT_KEY = 'subthread.readerTheme';

export function systemDarkQuery(): MediaQueryList {
  return window.matchMedia('(prefers-color-scheme: dark)');
}

/** The theme the last visit ended with, or 'system' on a first visit. */
export function themeHint(): ReaderTheme {
  try {
    const stored = localStorage.getItem(HINT_KEY);
    return isReaderTheme(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(setting: ReaderTheme, resolved: ResolvedTheme): void {
  document.documentElement.dataset.theme = resolved;
  try {
    localStorage.setItem(HINT_KEY, setting);
  } catch {
    // Storage disabled: the page still works, it only starts in the OS theme next time.
  }
}
