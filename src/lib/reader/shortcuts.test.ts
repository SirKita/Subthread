import { describe, expect, it } from 'vitest';
import { ESCAPE_ORDER, escapeTarget, readerKey, type ReaderKeyEvent } from './shortcuts';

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
