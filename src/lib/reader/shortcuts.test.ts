import { describe, expect, it } from 'vitest';
import {
  comboEvent,
  ESCAPE_ORDER,
  escapeTarget,
  isMacPlatform,
  readerKey,
  SHORTCUT_LIST,
  type ReaderKeyEvent,
} from './shortcuts';

const key = (name: string, modifiers: Partial<ReaderKeyEvent> = {}): ReaderKeyEvent => ({
  key: name,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...modifiers,
});
const ctrl = { ctrlKey: true };
const cmd = { metaKey: true };

describe('readerKey', () => {
  it('passes the zoom and open-file shortcuts of Phase 7 through unchanged', () => {
    expect(readerKey(key('+', ctrl))).toBe('zoom-in');
    expect(readerKey(key('=', cmd))).toBe('zoom-in');
    expect(readerKey(key('-', ctrl))).toBe('zoom-out');
    expect(readerKey(key('0', ctrl))).toBe('zoom-reset');
    expect(readerKey(key('o', ctrl))).toBe('open');
    expect(readerKey(key('O', cmd))).toBe('open');
    expect(readerKey({ ...key('', ctrl), code: 'NumpadAdd' })).toBe('zoom-in');
  });

  it('Ctrl or Cmd with F opens the find bar', () => {
    expect(readerKey(key('f', ctrl))).toBe('find');
    expect(readerKey(key('F', cmd))).toBe('find');
  });

  it('F3 is next and Shift+F3 previous', () => {
    expect(readerKey(key('F3'))).toBe('find-next');
    expect(readerKey(key('F3', { shiftKey: true }))).toBe('find-previous');
  });

  it('Ctrl or Cmd with G steps as F3 does', () => {
    expect(readerKey(key('g', cmd))).toBe('find-next');
    expect(readerKey(key('G', { ...cmd, shiftKey: true }))).toBe('find-previous');
    expect(readerKey(key('g', ctrl))).toBe('find-next');
  });

  it('leaves the plain letters, AltGr combinations and everything else to the browser', () => {
    expect(readerKey(key('f'))).toBeNull();
    expect(readerKey(key('g'))).toBeNull();
    expect(readerKey(key('f', { ctrlKey: true, altKey: true }))).toBeNull();
    expect(readerKey(key('F3', ctrl))).toBeNull();
    expect(readerKey(key('F', { ...ctrl, shiftKey: true }))).toBeNull();
    expect(readerKey(key('ArrowDown'))).toBeNull();
    expect(readerKey(key('Enter'))).toBeNull();
    expect(readerKey(key('p', ctrl))).toBeNull();
  });
});

describe('escapeTarget', () => {
  const none = {
    help: false,
    menu: false,
    field: false,
    popover: false,
    region: false,
    find: false,
  };

  it('closes nothing when nothing is open', () => {
    expect(escapeTarget(none)).toBeNull();
    expect(escapeTarget({})).toBeNull();
  });

  it('closes the popover first, then the region mode, then the find bar', () => {
    expect(escapeTarget({ ...none, popover: true, region: true, find: true })).toBe('popover');
    expect(escapeTarget({ ...none, region: true, find: true })).toBe('region');
    expect(escapeTarget({ ...none, find: true })).toBe('find');
  });

  it('one press closes one thing: the find bar waits for the popover', () => {
    expect(escapeTarget({ ...none, popover: true, find: true })).toBe('popover');
  });

  it('a menu, the list of shortcuts and a toolbar field being edited come before all three', () => {
    const all = { help: true, menu: true, field: true, popover: true, region: true, find: true };
    expect(escapeTarget(all)).toBe('help');
    expect(escapeTarget({ ...all, help: false })).toBe('menu');
    expect(escapeTarget({ ...all, help: false, menu: false })).toBe('field');
  });

  it('names its order in full', () => {
    expect(ESCAPE_ORDER).toEqual(['help', 'menu', 'field', 'popover', 'region', 'find']);
  });
});

describe('readerKey: single letters', () => {
  it('R starts region select and O toggles the outline', () => {
    expect(readerKey(key('r'))).toBe('region');
    expect(readerKey(key('R', { shiftKey: true }))).toBe('region');
    expect(readerKey(key('o'))).toBe('outline');
    expect(readerKey(key('O', { shiftKey: true }))).toBe('outline');
  });

  it('they are letters while the focus is in a text field', () => {
    expect(readerKey(key('r'), true)).toBeNull();
    expect(readerKey(key('o'), true)).toBeNull();
  });

  it('typing does not switch off the shortcuts that need Ctrl, Cmd or a function key', () => {
    expect(readerKey(key('f', ctrl), true)).toBe('find');
    expect(readerKey(key('o', ctrl), true)).toBe('open');
    expect(readerKey(key('+', ctrl), true)).toBe('zoom-in');
    expect(readerKey(key('F3'), true)).toBe('find-next');
  });

  it('with Ctrl or Cmd, R is the browser reloading and O is Open PDF; Alt is left alone', () => {
    expect(readerKey(key('r', ctrl))).toBeNull();
    expect(readerKey(key('r', cmd))).toBeNull();
    expect(readerKey(key('o', ctrl))).toBe('open');
    expect(readerKey(key('r', { altKey: true }))).toBeNull();
    expect(readerKey(key('o', { altKey: true }))).toBeNull();
  });
});

describe('SHORTCUT_LIST: what the page lists is what the keys do', () => {
  const actions = SHORTCUT_LIST.flatMap((entry) => (entry.action ? [entry.action] : []));

  it('lists every action the key map knows, each once', () => {
    expect([...actions].sort()).toEqual(
      [
        'find',
        'find-next',
        'find-previous',
        'open',
        'outline',
        'region',
        'zoom-in',
        'zoom-out',
        'zoom-reset',
      ].sort(),
    );
  });

  it('every listed combination does what its row says, with Ctrl and with Cmd', () => {
    for (const entry of SHORTCUT_LIST) {
      if (!entry.action) continue;
      for (const combo of entry.combos) {
        expect(readerKey(comboEvent(combo)), JSON.stringify(combo)).toBe(entry.action);
        expect(readerKey(comboEvent(combo, true)), JSON.stringify(combo)).toBe(entry.action);
      }
    }
  });

  it('also lists what is not decided in the key map: the wheel, Enter in the find bar, Escape', () => {
    const others = SHORTCUT_LIST.filter((entry) => !entry.action);
    expect(others.map((entry) => entry.combos.map((combo) => combo.key))).toEqual([
      ['wheel'],
      ['Enter', 'Enter'],
      ['Escape'],
    ]);
  });

  it('includes the zoom and open-file shortcuts of Phase 7', () => {
    const phase7 = SHORTCUT_LIST.filter((entry) =>
      ['open', 'zoom-in', 'zoom-out', 'zoom-reset'].includes(entry.action ?? ''),
    );
    expect(phase7.map((entry) => entry.combos[0])).toEqual([
      { mod: true, key: 'O' },
      { mod: true, key: '+' },
      { mod: true, key: '-' },
      { mod: true, key: '0' },
    ]);
  });

  it('gives every row its own description', () => {
    const labels = SHORTCUT_LIST.map((entry) => entry.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe('comboEvent and isMacPlatform', () => {
  it('presses Ctrl on a PC and Cmd on a Mac', () => {
    expect(comboEvent({ mod: true, shift: true, key: 'G' })).toEqual({
      key: 'G',
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: true,
    });
    expect(comboEvent({ mod: true, key: 'G' }, true)).toMatchObject({
      ctrlKey: false,
      metaKey: true,
    });
    expect(comboEvent({ key: 'R' })).toMatchObject({ ctrlKey: false, metaKey: false });
  });

  it('knows a Mac by its platform name', () => {
    expect(isMacPlatform('MacIntel')).toBe(true);
    expect(isMacPlatform('macOS')).toBe(true);
    expect(isMacPlatform('Win32')).toBe(false);
    expect(isMacPlatform('Linux x86_64')).toBe(false);
    expect(isMacPlatform(undefined)).toBe(false);
  });
});
