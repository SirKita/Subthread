// Zoom rules for the reader: the menu presets, button and keyboard steps, the shortcut map and
// the wheel and pinch maths. Pure functions; the viewer applies the results.
import { clampZoom, type Zoom } from './view-state';

/** Fixed zoom levels offered in the zoom menu (1 = 100%). */
export const ZOOM_LEVELS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/** What Ctrl/Cmd+0 returns to. */
export const DEFAULT_ZOOM: Zoom = 'auto';

const STEP = 1.1;

/**
 * The next zoom factor one step in (direction 1) or out (direction -1) from `current`: about
 * 10% per step, landing on whole tenths so repeated steps read as 110%, 130%, 150%.
 */
export function stepZoom(current: number, direction: 1 | -1): number {
  const next =
    direction > 0
      ? Math.ceil(Number((current * STEP).toFixed(2)) * 10) / 10
      : Math.floor(Number((current / STEP).toFixed(2)) * 10) / 10;
  return clampZoom(next);
}

export type ReaderShortcut = 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'open';

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * The reader shortcut for a keydown, or null to leave the key to the browser. Only Ctrl or Cmd
 * combinations are claimed, so scrolling keys (arrows, Page Up/Down, Space, Home, End) and
 * typing stay native. Alt is excluded: AltGr arrives as Ctrl+Alt on Windows.
 */
export function shortcutFor(event: KeyLike): ReaderShortcut | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  switch (event.code) {
    case 'NumpadAdd':
      return 'zoom-in';
    case 'NumpadSubtract':
      return 'zoom-out';
    case 'Numpad0':
      return 'zoom-reset';
  }
  switch (event.key) {
    case '+':
    case '=':
      return 'zoom-in';
    case '-':
    case '_':
      return 'zoom-out';
    case '0':
      return 'zoom-reset';
    case 'o':
    case 'O':
      return 'open';
    default:
      return null;
  }
}

export interface WheelLike {
  deltaY: number;
  /** WheelEvent.deltaMode: 0 pixels, 1 lines, 2 pages. */
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
}

/** Below this many pixels per event the gesture is a trackpad pinch, not a wheel notch. */
const PINCH_MAX_PIXELS = 50;

/**
 * The zoom factor for one wheel event, or null when the event is an ordinary scroll. Chrome
 * reports a trackpad pinch as a wheel event with ctrlKey set and small pixel deltas: those
 * scale smoothly. A mouse wheel notch with Ctrl or Cmd held is one fixed step.
 */
export function wheelZoomFactor(event: WheelLike): number | null {
  if (!(event.ctrlKey || event.metaKey) || event.deltaY === 0) return null;
  const isPinch = event.deltaMode === 0 && Math.abs(event.deltaY) < PINCH_MAX_PIXELS;
  if (isPinch) return Math.exp(-event.deltaY / 100);
  return event.deltaY < 0 ? STEP : 1 / STEP;
}

/**
 * Fold one zoom factor into the running gesture. The viewer works in whole percents, so a
 * small pinch movement may not change the scale yet: the unused part is carried in `carry`
 * instead of being lost. Returns the scale to apply and the carry for the next event.
 */
export function accumulateZoom(
  current: number,
  carry: number,
  factor: number,
): { scale: number; carry: number } {
  const wanted = current * carry * factor;
  const inRange = clampZoom(wanted);
  const scale = Math.round(inRange * 100) / 100;
  // At a limit there is nothing to carry: drop it so the gesture can turn around at once.
  if (inRange !== wanted) return { scale, carry: 1 };
  if (scale === current) return { scale, carry: carry * factor };
  return { scale, carry: wanted / scale };
}

/** "125%" for a factor. */
export function zoomPercent(factor: number): number {
  return Math.round(factor * 100);
}
