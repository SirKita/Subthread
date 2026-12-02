// Every key the reader page answers, as one map, and the same keys as the list the page shows
// under "Keyboard shortcuts". Pure: the page asks what a keydown means and does it. The zoom
// and open-file shortcuts of Phase 7 stay where they were (zoom.ts) and are passed through
// unchanged.
import type { MessageKey } from '../i18n';
import { shortcutFor, type KeyLike, type ReaderShortcut } from './zoom';

export type ReaderKey =
  ReaderShortcut | 'find' | 'find-next' | 'find-previous' | 'region' | 'outline';

export interface ReaderKeyEvent extends KeyLike {
  shiftKey: boolean;
}

/**
 * What a keydown means to the reader, or null to leave the key to the browser.
 *
 * - Ctrl/Cmd with +, -, 0 and O: zoom and open, as before.
 * - Ctrl/Cmd+F opens the find bar. F3 and Ctrl/Cmd+G step to the next match, with Shift to the
 *   previous one (Cmd+G is what a Mac keyboard has in place of F3).
 * - R starts "Select region" and O shows or hides the outline: single letters, so only while
 *   `typing` is false, that is while the focus is not in a text field. With Ctrl or Cmd held
 *   they are the browser's (reload) or the reader's own Ctrl+O.
 */
export function readerKey(event: ReaderKeyEvent, typing = false): ReaderKey | null {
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
  if (!plain) return null;
  if (event.key === 'F3') return event.shiftKey ? 'find-previous' : 'find-next';
  if (typing) return null;
  switch (event.key) {
    case 'r':
    case 'R':
      return 'region';
    case 'o':
    case 'O':
      return 'outline';
    default:
      return null;
  }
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

// ---- the list under "Keyboard shortcuts" ----

/** One way to press a shortcut. `mod` is Ctrl, or Cmd on a Mac. */
export interface KeyCombo {
  mod?: boolean;
  shift?: boolean;
  /**
   * The key as `KeyboardEvent.key` reports it. Three are not single characters and are named
   * by the list in the user's language: Enter, Escape and "wheel" (the scroll wheel).
   */
  key: string;
}

export interface ShortcutEntry {
  /** What it does. */
  label: MessageKey;
  /** Every way to press it. */
  combos: readonly KeyCombo[];
  /**
   * What `readerKey` makes of each of these combinations. Absent for the three that are not
   * decided there: Enter in the find bar, the wheel, and Escape.
   */
  action?: ReaderKey;
}

/** Every shortcut the reader has, in the order the list shows them. */
export const SHORTCUT_LIST: readonly ShortcutEntry[] = [
  { label: 'readerOpenPdf', action: 'open', combos: [{ mod: true, key: 'O' }] },
  { label: 'readerZoomIn', action: 'zoom-in', combos: [{ mod: true, key: '+' }] },
  { label: 'readerZoomOut', action: 'zoom-out', combos: [{ mod: true, key: '-' }] },
  { label: 'readerShortcutZoomReset', action: 'zoom-reset', combos: [{ mod: true, key: '0' }] },
  { label: 'readerShortcutZoomPointer', combos: [{ mod: true, key: 'wheel' }] },
  { label: 'readerFindInput', action: 'find', combos: [{ mod: true, key: 'F' }] },
  {
    label: 'readerFindNext',
    action: 'find-next',
    combos: [{ key: 'F3' }, { mod: true, key: 'G' }],
  },
  {
    label: 'readerFindPrevious',
    action: 'find-previous',
    combos: [
      { shift: true, key: 'F3' },
      { shift: true, mod: true, key: 'G' },
    ],
  },
  { label: 'readerShortcutFindEnter', combos: [{ key: 'Enter' }, { shift: true, key: 'Enter' }] },
  { label: 'readerSelectRegion', action: 'region', combos: [{ key: 'R' }] },
  { label: 'readerShortcutOutline', action: 'outline', combos: [{ key: 'O' }] },
  { label: 'readerShortcutEscape', combos: [{ key: 'Escape' }] },
];

/** The keydown a combination stands for, to ask `readerKey` about it. */
export function comboEvent(combo: KeyCombo, mac = false): ReaderKeyEvent {
  return {
    key: combo.key,
    ctrlKey: !!combo.mod && !mac,
    metaKey: !!combo.mod && mac,
    altKey: false,
    shiftKey: !!combo.shift,
  };
}

/** Whether the platform string of the browser names a Mac (Cmd in place of Ctrl). */
export function isMacPlatform(platform: string | undefined): boolean {
  return /mac|iphone|ipad/i.test(platform ?? '');
}
