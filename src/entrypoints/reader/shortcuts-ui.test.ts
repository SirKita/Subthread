// @vitest-environment happy-dom
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountLight, unmountAll } from '../../../tests/ui-harness';
import { SHORTCUT_LIST } from '../../lib/reader/shortcuts';
import type { ViewerStatus } from '../../lib/reader/viewer';
import { keyCaps, ShortcutsDialog } from './ShortcutsDialog';
import { Toolbar } from './Toolbar';

// Toolbar.tsx only needs the ViewerStatus type; keep pdf.js itself out of this test.
vi.mock('../../lib/reader/viewer', () => ({}));

const click = (element: Element) => act(() => (element as HTMLElement).click());

afterEach(async () => {
  await unmountAll();
});

describe('keyCaps', () => {
  it('names the modifier of the platform', () => {
    expect(keyCaps({ mod: true, key: 'F' }, false)).toEqual(['Ctrl', 'F']);
    expect(keyCaps({ mod: true, key: 'F' }, true)).toEqual(['Cmd', 'F']);
    expect(keyCaps({ shift: true, mod: true, key: 'G' }, false)).toEqual(['Shift', 'Ctrl', 'G']);
  });

  it('spells out the keys that are not a single character', () => {
    expect(keyCaps({ key: 'Enter' }, false)).toEqual(['Enter']);
    expect(keyCaps({ shift: true, key: 'Enter' }, false)).toEqual(['Shift', 'Enter']);
    expect(keyCaps({ key: 'Escape' }, false)).toEqual(['Esc']);
    expect(keyCaps({ mod: true, key: 'wheel' }, false)).toEqual(['Ctrl', 'scroll wheel']);
    expect(keyCaps({ mod: true, key: '-' }, false)).toEqual(['Ctrl', '−']);
    expect(keyCaps({ key: 'F3' }, false)).toEqual(['F3']);
  });
});

describe('reader ShortcutsDialog', () => {
  const rows = (root: ParentNode) =>
    [...root.querySelectorAll('.rd-help-row')].map((row) => [
      row.querySelector('dt')?.textContent,
      [...row.querySelectorAll('.rd-help-combo')].map((combo) =>
        [...combo.querySelectorAll('kbd')].map((cap) => cap.textContent).join('+'),
      ),
    ]);

  it('lists every shortcut of the reader with its keys', async () => {
    const ui = await mountLight(h(ShortcutsDialog, { mac: false, onClose: vi.fn() }));
    expect(ui.query('[role="dialog"]')?.getAttribute('aria-label')).toBe('Keyboard shortcuts');
    expect(ui.query('.rd-help-title')?.textContent).toBe('Keyboard shortcuts');
    expect(rows(ui.root)).toEqual([
      ['Open PDF', ['Ctrl+O']],
      ['Zoom in', ['Ctrl++']],
      ['Zoom out', ['Ctrl+−']],
      ['Automatic zoom', ['Ctrl+0']],
      ['Zoom at the pointer', ['Ctrl+scroll wheel']],
      ['Find in document', ['Ctrl+F']],
      ['Next match', ['F3', 'Ctrl+G']],
      ['Previous match', ['Shift+F3', 'Shift+Ctrl+G']],
      ['Next or previous match, in the find bar', ['Enter', 'Shift+Enter']],
      ['Select region', ['R']],
      ['Show or hide the outline', ['O']],
      ['Close the popover, then region select, then the find bar', ['Esc']],
    ]);
    expect(rows(ui.root)).toHaveLength(SHORTCUT_LIST.length);
  });

  it('says Cmd on a Mac', async () => {
    const ui = await mountLight(h(ShortcutsDialog, { mac: true, onClose: vi.fn() }));
    expect(rows(ui.root)[0]).toEqual(['Open PDF', ['Cmd+O']]);
    expect(ui.root.textContent).not.toContain('Ctrl');
  });

  it('puts "or" between two ways to press the same shortcut', async () => {
    const ui = await mountLight(h(ShortcutsDialog, { mac: false, onClose: vi.fn() }));
    const next = [...ui.root.querySelectorAll('.rd-help-row')][6]!;
    expect([...next.querySelectorAll('.rd-help-or')].map((or) => or.textContent)).toEqual(['or']);
  });

  it('takes the focus, and closes with its button or a press beside it', async () => {
    const onClose = vi.fn();
    const ui = await mountLight(h(ShortcutsDialog, { mac: false, onClose }));
    const close = ui.query<HTMLButtonElement>('button[title="Close"]')!;
    expect(close.getAttribute('aria-label')).toBe('Close');
    expect(document.activeElement).toBe(close);
    await click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    const press = (target: Element) =>
      act(() => void target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    await press(ui.query('.rd-help')!);
    expect(onClose).toHaveBeenCalledTimes(1);
    await press(ui.query('.rd-help-backdrop')!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('reader Toolbar: Keyboard shortcuts', () => {
  const STATUS: ViewerStatus = {
    page: 12,
    pageCount: 68,
    zoom: 1.25,
    zoomFactor: 1.25,
    spread: 'single',
  };
  type ToolbarProps = Parameters<typeof Toolbar>[0];
  const toolbarProps = (overrides: Partial<ToolbarProps> = {}): ToolbarProps => ({
    docName: 'paper.pdf',
    status: STATUS,
    theme: 'system',
    onPage: vi.fn(),
    onPreviousPage: vi.fn(),
    onNextPage: vi.fn(),
    onZoomStep: vi.fn(),
    onZoom: vi.fn(),
    onSpread: vi.fn(),
    onTheme: vi.fn(),
    regionMode: false,
    onRegion: vi.fn(),
    showMarks: true,
    onShowMarks: vi.fn(),
    onOpen: vi.fn(),
    onSettings: vi.fn(),
    onDone: vi.fn(),
    ...overrides,
  });
  const layoutMenu = (root: ParentNode) =>
    root.querySelector<HTMLButtonElement>('button[title="Page layout"]')!;

  it('is the last item of the layout menu, after the layouts and Show marks', async () => {
    const onShortcuts = vi.fn();
    const props = toolbarProps({ onShortcuts });
    const ui = await mountLight(h(Toolbar, props));
    await click(layoutMenu(ui.root));
    const items = [...ui.root.querySelectorAll<HTMLElement>('.rd-menu-item')];
    expect(items.map((item) => item.textContent?.replace('✓', '').trim())).toEqual([
      'Single page',
      'Two pages',
      'Two pages with cover alone',
      'Show marks',
      'Keyboard shortcuts',
    ]);
    const action = items.at(-1)!;
    expect(action.getAttribute('role')).toBe('menuitem');
    expect(action.classList.contains('rd-separated')).toBe(true);
    await click(action);
    expect(onShortcuts).toHaveBeenCalledTimes(1);
    // Choosing closes the menu and changes neither the layout nor the marks.
    expect(ui.root.querySelector('.rd-menu-list')).toBeNull();
    expect(props.onSpread).not.toHaveBeenCalled();
    expect(props.onShowMarks).not.toHaveBeenCalled();
  });

  it('is not in the zoom menu', async () => {
    const ui = await mountLight(h(Toolbar, toolbarProps({ onShortcuts: vi.fn() })));
    await click(ui.root.querySelector<HTMLButtonElement>('button[title="Zoom"]')!);
    expect(ui.root.querySelector('[role="menuitem"]')).toBeNull();
  });
});
