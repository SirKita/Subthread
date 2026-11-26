import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM } from './view-state';
import {
  accumulateZoom,
  DEFAULT_ZOOM,
  shortcutFor,
  stepZoom,
  wheelZoomFactor,
  ZOOM_LEVELS,
  zoomPercent,
  type KeyLike,
} from './zoom';

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...mods,
});
const ctrl = (k: string, mods: Partial<KeyLike> = {}) => key(k, { ctrlKey: true, ...mods });
const cmd = (k: string, mods: Partial<KeyLike> = {}) => key(k, { metaKey: true, ...mods });

describe('shortcutFor (the zoom key map)', () => {
  it('maps Ctrl with +, = and numpad plus to zoom in', () => {
    expect(shortcutFor(ctrl('+'))).toBe('zoom-in');
    expect(shortcutFor(ctrl('='))).toBe('zoom-in'); // the + key without Shift on a US layout
    expect(shortcutFor(ctrl('+', { code: 'NumpadAdd' }))).toBe('zoom-in');
  });

  it('maps Ctrl with -, _ and numpad minus to zoom out', () => {
    expect(shortcutFor(ctrl('-'))).toBe('zoom-out');
    expect(shortcutFor(ctrl('_'))).toBe('zoom-out');
    expect(shortcutFor(ctrl('-', { code: 'NumpadSubtract' }))).toBe('zoom-out');
  });

  it('maps Ctrl with 0 and numpad 0 to zoom reset', () => {
    expect(shortcutFor(ctrl('0'))).toBe('zoom-reset');
    expect(shortcutFor(ctrl('0', { code: 'Numpad0' }))).toBe('zoom-reset');
    // Numpad 0 with NumLock off reports "Insert"; the physical key still counts.
    expect(shortcutFor(ctrl('Insert', { code: 'Numpad0' }))).toBe('zoom-reset');
  });

  it('accepts Cmd in place of Ctrl', () => {
    expect(shortcutFor(cmd('+'))).toBe('zoom-in');
    expect(shortcutFor(cmd('-'))).toBe('zoom-out');
    expect(shortcutFor(cmd('0'))).toBe('zoom-reset');
    expect(shortcutFor(cmd('o'))).toBe('open');
  });

  it('maps Ctrl+O to open, in either case', () => {
    expect(shortcutFor(ctrl('o'))).toBe('open');
    expect(shortcutFor(ctrl('O'))).toBe('open');
  });

  it('claims nothing without Ctrl or Cmd, so typing and scrolling keys stay native', () => {
    for (const k of ['+', '-', '0', '=', 'o', ' ', 'ArrowDown', 'PageDown', 'Home', 'End']) {
      expect(shortcutFor(key(k)), k).toBeNull();
    }
  });

  it('leaves scrolling keys alone even with Ctrl held', () => {
    for (const k of ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ']) {
      expect(shortcutFor(ctrl(k)), k).toBeNull();
    }
  });

  it('ignores AltGr combinations (Ctrl+Alt on Windows)', () => {
    expect(shortcutFor(ctrl('0', { altKey: true }))).toBeNull();
    expect(shortcutFor(ctrl('+', { altKey: true }))).toBeNull();
  });

  it('leaves other Ctrl shortcuts to the browser', () => {
    for (const k of ['c', 'a', 'f', 'p', 'r', '1', '9']) {
      expect(shortcutFor(ctrl(k)), k).toBeNull();
    }
  });

  it('resets to automatic zoom', () => {
    expect(DEFAULT_ZOOM).toBe('auto');
  });
});

describe('stepZoom', () => {
  it('steps in by about 10%, landing on whole tenths', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1.1, 1)).toBe(1.3);
    expect(stepZoom(1.3, 1)).toBe(1.5);
    expect(stepZoom(0.87, 1)).toBe(1);
  });

  it('steps out by about 10%, landing on whole tenths', () => {
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(0.9, -1)).toBe(0.8);
    expect(stepZoom(1.25, -1)).toBe(1.1);
  });

  it('always moves, until it stops at the limits', () => {
    for (let scale = MIN_ZOOM; scale < MAX_ZOOM; scale = stepZoom(scale, 1)) {
      expect(stepZoom(scale, 1)).toBeGreaterThan(scale);
    }
    for (let scale = MAX_ZOOM; scale > MIN_ZOOM; scale = stepZoom(scale, -1)) {
      expect(stepZoom(scale, -1)).toBeLessThan(scale);
    }
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
  });
});

describe('zoom menu levels', () => {
  it('run from 50% to 300% in ascending order', () => {
    expect(ZOOM_LEVELS.map(zoomPercent)).toEqual([50, 75, 100, 125, 150, 200, 300]);
  });
});

describe('wheelZoomFactor', () => {
  const wheel = (deltaY: number, mods: Partial<Parameters<typeof wheelZoomFactor>[0]> = {}) =>
    wheelZoomFactor({ deltaY, deltaMode: 0, ctrlKey: true, metaKey: false, ...mods });

  it('is null for an ordinary scroll', () => {
    expect(wheel(100, { ctrlKey: false })).toBeNull();
    expect(wheel(-3, { ctrlKey: false })).toBeNull();
    expect(wheel(0)).toBeNull();
  });

  it('zooms one fixed step per mouse wheel notch with Ctrl or Cmd', () => {
    expect(wheel(-100)).toBeCloseTo(1.1);
    expect(wheel(100)).toBeCloseTo(1 / 1.1);
    expect(wheel(-240)).toBeCloseTo(1.1); // one event is one step, however far the wheel moved
    expect(wheel(-100, { ctrlKey: false, metaKey: true })).toBeCloseTo(1.1);
  });

  it('treats line and page deltas as notches', () => {
    expect(wheel(-3, { deltaMode: 1 })).toBeCloseTo(1.1);
    expect(wheel(1, { deltaMode: 2 })).toBeCloseTo(1 / 1.1);
  });

  it('scales smoothly for a trackpad pinch (small pixel deltas with ctrlKey)', () => {
    expect(wheel(-10)).toBeCloseTo(Math.exp(0.1));
    expect(wheel(10)).toBeCloseTo(Math.exp(-0.1));
    expect(wheel(-0.5)).toBeGreaterThan(1);
    expect(wheel(-0.5)).toBeLessThan(1.01);
    // Pinch out then in by the same amount returns to where it started.
    expect(wheel(-7.5)! * wheel(7.5)!).toBeCloseTo(1);
  });
});

describe('accumulateZoom', () => {
  it('applies a factor that moves the scale by a whole percent or more', () => {
    const { scale, carry } = accumulateZoom(1, 1, 1.1);
    expect(scale).toBe(1.1);
    expect(carry).toBeCloseTo(1);
  });

  it('carries movements too small to show instead of losing them', () => {
    let state = { scale: 1, carry: 1 };
    let events = 0;
    while (state.scale === 1 && events < 50) {
      state = accumulateZoom(state.scale, state.carry, 1.002);
      events++;
    }
    expect(state.scale).toBe(1.01);
    expect(events).toBeGreaterThan(1);
    expect(events).toBeLessThan(6);
  });

  it('tracks the product of many small factors within one percent', () => {
    let state = { scale: 1, carry: 1 };
    let exact = 1;
    for (let i = 0; i < 200; i++) {
      state = accumulateZoom(state.scale, state.carry, 1.003);
      exact *= 1.003;
    }
    expect(Math.abs(state.scale - exact)).toBeLessThan(0.01);
  });

  it('stops at the limits and turns around at once', () => {
    const top = accumulateZoom(MAX_ZOOM, 1, 1.5);
    expect(top).toEqual({ scale: MAX_ZOOM, carry: 1 });
    expect(accumulateZoom(top.scale, top.carry, 1 / 1.1).scale).toBeLessThan(MAX_ZOOM);

    const bottom = accumulateZoom(MIN_ZOOM, 1, 0.5);
    expect(bottom).toEqual({ scale: MIN_ZOOM, carry: 1 });
    expect(accumulateZoom(bottom.scale, bottom.carry, 1.1).scale).toBeGreaterThan(MIN_ZOOM);
  });
});
