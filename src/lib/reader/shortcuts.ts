// Every key the reader page answers, as one map. Pure: the page asks what a keydown means and
// does it. The zoom and open-file shortcuts of Phase 7 stay where they were (zoom.ts) and are
// passed through unchanged.
import { shortcutFor, type KeyLike, type ReaderShortcut } from './zoom';

export type ReaderKey = ReaderShortcut | 'find' | 'find-next' | 'find-previous';

export interface ReaderKeyEvent extends KeyLike {
  shiftKey: boolean;
}

/**
 * What a keydown means to the reader, or null to leave the key to the browser.
 *
 * - Ctrl/Cmd with +, -, 0 and O: zoom and open, as before.
 * - Ctrl/Cmd+F opens the find bar. F3 and Ctrl/Cmd+G step to the next match, with Shift to the
 *   previous one (Cmd+G is what a Mac keyboard has in place of F3).
 */
export function readerKey(event: ReaderKeyEvent): ReaderKey | null {
  const earlier = shortcutFor(event);
  if (earlier) return earlier;
  const command = (event.ctrlKey || event.metaKey) && !event.altKey;
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
  if (command) {
    switch (event.key) {
      case 'f':
      case 'F':
        return event.shiftKey ? null : 'find';
      case 'g':
      case 'G':
        return event.shiftKey ? 'find-previous' : 'find-next';
    }
  }
  if (plain && event.key === 'F3') return event.shiftKey ? 'find-previous' : 'find-next';
  return null;
}

/** The things on the reader page that Escape can close. */
export type EscapeTarget = 'help' | 'menu' | 'field' | 'popover' | 'region' | 'find';

/** Which of them are open right now. */
export type EscapeState = Record<EscapeTarget, boolean>;

/**
 * Innermost first. The list of shortcuts, an open menu and a text field of the toolbar that is
 * being edited sit on top of everything; then, as the Phase 9 brief orders them, the popover
 * (with the Explain / Ask toolbar), the crosshair mode of "Select region", and the find bar.
 */
export const ESCAPE_ORDER: readonly EscapeTarget[] = [
  'help',
  'menu',
  'field',
  'popover',
  'region',
  'find',
];

/** What one press of Escape closes, or null when nothing is open. One thing per press. */
export function escapeTarget(open: Partial<EscapeState>): EscapeTarget | null {
  return ESCAPE_ORDER.find((target) => open[target]) ?? null;
}
