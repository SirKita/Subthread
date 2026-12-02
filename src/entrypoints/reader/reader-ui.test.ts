// @vitest-environment happy-dom
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountLight, pressKey, unmountAll } from '../../../tests/ui-harness';
import type { DocRecord } from '../../lib/reader/db';
import { DEFAULT_VIEW } from '../../lib/reader/view-state';
import type { ViewerStatus } from '../../lib/reader/viewer';
import { EmptyState } from './EmptyState';
import { Toolbar } from './Toolbar';

// Toolbar.tsx only needs the ViewerStatus type; keep pdf.js itself out of this test.
vi.mock('../../lib/reader/viewer', () => ({}));

const STATUS: ViewerStatus = {
  page: 12,
  pageCount: 68,
  zoom: 1.25,
  zoomFactor: 1.25,
  spread: 'single',
};

type ToolbarProps = Parameters<typeof Toolbar>[0];

/** Only the data props can be overridden, so every callback stays a typed mock. */
function toolbarProps(
  overrides: Partial<
    Pick<ToolbarProps, 'docName' | 'status' | 'theme' | 'regionMode' | 'showMarks'>
  > = {},
) {
  return {
    docName: 'paper.pdf',
    status: STATUS,
    theme: 'system' as const,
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
  };
}

const click = (element: Element) => act(() => (element as HTMLElement).click());
const button = (root: ParentNode, title: string) =>
  root.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;

afterEach(async () => {
  await unmountAll();
});

describe('reader Toolbar', () => {
  it('gives every control a title and a matching aria-label', async () => {
    const ui = await mountLight(h(Toolbar, toolbarProps()));
    const controls = [...ui.root.querySelectorAll<HTMLElement>('button, input')];
    expect(controls.map((control) => control.title)).toEqual([
      'Previous page',
      'Next page',
      'Page',
      'Zoom out',
      'Zoom',
      'Zoom in',
      'Select region',
      'Page layout',
      'Theme: follows system',
      'Open PDF',
      'Settings',
    ]);
    for (const control of controls) {
      expect(control.getAttribute('aria-label'), control.title).toBe(control.title);
    }
  });

  it('shows the document name, "n / total" and the zoom percentage', async () => {
    const ui = await mountLight(h(Toolbar, toolbarProps()));
    expect(ui.query('.rd-name')?.textContent).toBe('paper.pdf');
    expect(ui.query<HTMLInputElement>('.rd-page-input')?.value).toBe('12');
    expect(ui.query('.rd-page-total')?.textContent).toBe('/ 68');
    expect(ui.query('.rd-zoom-value')?.textContent).toBe('125%');
  });

  it('disables the document controls when nothing is open, but not Open, theme and Settings', async () => {
    const ui = await mountLight(h(Toolbar, toolbarProps({ docName: null, status: null })));
    const disabled = [
      ...ui.root.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input'),
    ]
      .filter((control) => control.disabled)
      .map((control) => control.title);
    expect(disabled).toEqual([
      'Previous page',
      'Next page',
      'Page',
      'Zoom out',
      'Zoom',
      'Zoom in',
      'Select region',
      'Page layout',
    ]);
  });

  it('disables previous on the first page and next on the last', async () => {
    const first = await mountLight(h(Toolbar, toolbarProps({ status: { ...STATUS, page: 1 } })));
    expect(button(first.root, 'Previous page').disabled).toBe(true);
    expect(button(first.root, 'Next page').disabled).toBe(false);
    const last = await mountLight(h(Toolbar, toolbarProps({ status: { ...STATUS, page: 68 } })));
    expect(button(last.root, 'Previous page').disabled).toBe(false);
    expect(button(last.root, 'Next page').disabled).toBe(true);
  });

  it('page field: Enter goes to the typed page, clamped to the document', async () => {
    const props = toolbarProps();
    const ui = await mountLight(h(Toolbar, props));
    const input = ui.query<HTMLInputElement>('.rd-page-input')!;
    const typeAndEnter = async (text: string) => {
      await act(() => {
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await pressKey(input, 'Enter');
    };
    await typeAndEnter('40');
    await typeAndEnter('500');
    await typeAndEnter('0');
    expect(props.onPage.mock.calls).toEqual([[40], [68], [1]]);
    expect(props.onDone).toHaveBeenCalledTimes(3);
  });

  it('page field: letters are ignored and Escape puts the current page back', async () => {
    const props = toolbarProps();
    const ui = await mountLight(h(Toolbar, props));
    const input = ui.query<HTMLInputElement>('.rd-page-input')!;
    await act(() => {
      input.value = '4x7';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe('47');
    await pressKey(input, 'Escape');
    expect(input.value).toBe('12');
    expect(props.onPage).not.toHaveBeenCalled();
  });

  it('zoom menu: three modes and seven presets from 50% to 300%, the current one checked', async () => {
    const props = toolbarProps();
    const ui = await mountLight(h(Toolbar, props));
    await click(button(ui.root, 'Zoom'));
    const items = [...ui.root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(items.map((item) => item.textContent?.replace('✓', '').trim())).toEqual([
      'Automatic',
      'Fit width',
      'Fit page',
      '50%',
      '75%',
      '100%',
      '125%',
      '150%',
      '200%',
      '300%',
    ]);
    expect(items.filter((item) => item.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    expect(items[6]!.getAttribute('aria-checked')).toBe('true');

    await click(items[1]!);
    expect(props.onZoom).toHaveBeenCalledExactlyOnceWith('page-width');
    expect(props.onDone).toHaveBeenCalledTimes(1);
    expect(ui.query('[role="menu"]')).toBeNull();
  });

  it('view menu: single page, two pages, two pages with cover alone', async () => {
    const props = toolbarProps();
    const ui = await mountLight(h(Toolbar, props));
    await click(button(ui.root, 'Page layout'));
    const items = [...ui.root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(items.map((item) => item.textContent?.replace('✓', '').trim())).toEqual([
      'Single page',
      'Two pages',
      'Two pages with cover alone',
    ]);
    await click(items[2]!);
    expect(props.onSpread).toHaveBeenCalledExactlyOnceWith('cover');
  });

  it('view menu: Show marks is a switch under the layouts, checked while marks are shown', async () => {
    const props = toolbarProps();
    const ui = await mountLight(h(Toolbar, props));
    await click(button(ui.root, 'Page layout'));
    const checks = [...ui.root.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')];
    expect(checks.map((item) => item.textContent?.replace('✓', '').trim())).toEqual(['Show marks']);
    expect(checks[0]!.getAttribute('aria-checked')).toBe('true');
    expect(checks[0]!.textContent).toContain('✓');
    expect(checks[0]!.classList.contains('rd-separated')).toBe(true);
    await click(checks[0]!);
    expect(props.onShowMarks).toHaveBeenCalledTimes(1);
    expect(props.onSpread).not.toHaveBeenCalled();
    // Choosing closes the menu, like every other item.
    expect(ui.root.querySelector('.rd-menu-list')).toBeNull();

    const off = await mountLight(h(Toolbar, toolbarProps({ showMarks: false })));
    await click(button(off.root, 'Page layout'));
    const unchecked = off.root.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
    expect(unchecked.getAttribute('aria-checked')).toBe('false');
    expect(unchecked.textContent).not.toContain('✓');
  });

  it('a menu closes on Escape wherever the focus is', async () => {
    const ui = await mountLight(h(Toolbar, toolbarProps()));
    await click(button(ui.root, 'Zoom'));
    expect(ui.query('[role="menu"]')).not.toBeNull();
    await pressKey(document.body, 'Escape');
    expect(ui.query('[role="menu"]')).toBeNull();
  });

  it('buttons call their actions; the theme button names the current setting', async () => {
    const props = toolbarProps({ theme: 'dark' });
    const ui = await mountLight(h(Toolbar, props));
    await click(button(ui.root, 'Zoom in'));
    await click(button(ui.root, 'Zoom out'));
    await click(button(ui.root, 'Previous page'));
    await click(button(ui.root, 'Next page'));
    await click(button(ui.root, 'Theme: dark'));
    await click(button(ui.root, 'Open PDF'));
    await click(button(ui.root, 'Settings'));
    expect(props.onZoomStep.mock.calls).toEqual([[1], [-1]]);
    expect(props.onPreviousPage).toHaveBeenCalledTimes(1);
    expect(props.onNextPage).toHaveBeenCalledTimes(1);
    expect(props.onTheme).toHaveBeenCalledTimes(1);
    expect(props.onOpen).toHaveBeenCalledTimes(1);
    expect(props.onSettings).toHaveBeenCalledTimes(1);
    const light = await mountLight(h(Toolbar, toolbarProps({ theme: 'light' })));
    expect(button(light.root, 'Theme: light')).not.toBeNull();
  });

  it('Select region: calls its action and shows as pressed while the mode is on', async () => {
    const props = toolbarProps();
    const ui = await mountLight(h(Toolbar, props));
    const off = button(ui.root, 'Select region');
    expect(off.getAttribute('aria-pressed')).toBe('false');
    expect(off.classList.contains('rd-pressed')).toBe(false);
    await click(off);
    expect(props.onRegion).toHaveBeenCalledTimes(1);

    const on = await mountLight(h(Toolbar, toolbarProps({ regionMode: true })));
    expect(button(on.root, 'Select region').getAttribute('aria-pressed')).toBe('true');
    expect(button(on.root, 'Select region').classList.contains('rd-pressed')).toBe(true);
  });

  it('a mouse press on a button does not take focus from the document, the page field does', async () => {
    const ui = await mountLight(h(Toolbar, toolbarProps()));
    const press = (target: Element) => {
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(press(button(ui.root, 'Zoom in'))).toBe(true);
    expect(press(ui.query('.rd-page-input')!)).toBe(false);
  });
});

describe('reader EmptyState', () => {
  const NOW = Date.now();
  const record = (name: string, page: number, pageCount: number, agoMs: number): DocRecord => ({
    docId: name.padEnd(64, '0'),
    name,
    size: 1000,
    pageCount,
    lastOpened: NOW - agoMs,
    view: { ...DEFAULT_VIEW, page },
  });
  const props = (overrides: { recents?: DocRecord[]; hasApiKey?: boolean | null } = {}) => ({
    recents: [record('paper.pdf', 12, 68, 3 * 3_600_000), record('notes.pdf', 1, 4, 30_000)],
    hasApiKey: true as boolean | null,
    onOpen: vi.fn(),
    onOpenRecent: vi.fn(),
    onRemoveRecent: vi.fn(),
    onClearRecents: vi.fn(),
    onSettings: vi.fn(),
    ...overrides,
  });

  it('shows the drop zone and the Open PDF button', async () => {
    const p = props({ recents: [] });
    const ui = await mountLight(h(EmptyState, p));
    expect(ui.query('.rd-drop-hint')?.textContent).toBe('Drop a PDF here');
    await click(ui.query('.rd-primary')!);
    expect(p.onOpen).toHaveBeenCalledTimes(1);
    expect(ui.query('.rd-recents')).toBeNull();
  });

  it('lists recent files with name, page reached and relative time, in the order given', async () => {
    const ui = await mountLight(h(EmptyState, props()));
    const rows = [...ui.root.querySelectorAll('.rd-recent')].map(
      (row) =>
        `${row.querySelector('.rd-recent-name')?.textContent} | ${row.querySelector('.rd-recent-meta')?.textContent}`,
    );
    expect(rows).toEqual(['paper.pdf | p. 12 of 68 · 3h ago', 'notes.pdf | p. 1 of 4 · just now']);
  });

  it('a click reopens that file; each entry has a labelled remove control; Clear removes all', async () => {
    const p = props();
    const ui = await mountLight(h(EmptyState, p));
    await click(ui.root.querySelectorAll('.rd-recent-open')[1]!);
    expect(p.onOpenRecent).toHaveBeenCalledExactlyOnceWith(p.recents[1]);

    const remove = ui.root.querySelectorAll<HTMLButtonElement>('.rd-recent-remove');
    expect(remove).toHaveLength(2);
    expect(remove[0]!.title).toBe('Remove from recent files');
    expect(remove[0]!.getAttribute('aria-label')).toBe('Remove from recent files');
    await click(remove[0]!);
    expect(p.onRemoveRecent).toHaveBeenCalledExactlyOnceWith(p.recents[0]!.docId);
    expect(p.onOpenRecent).toHaveBeenCalledTimes(1);

    await click(ui.query('.rd-recents-footer button')!);
    expect(p.onClearRecents).toHaveBeenCalledTimes(1);
  });

  it('shows the API key hint with a Settings link only when no key is stored', async () => {
    const without = props({ hasApiKey: false });
    const ui = await mountLight(h(EmptyState, without));
    expect(ui.query('.rd-key-hint')?.textContent).toBe(
      'Side questions need an Anthropic API key. Add one in Settings',
    );
    await click(ui.query('.rd-key-hint button')!);
    expect(without.onSettings).toHaveBeenCalledTimes(1);

    const withKey = await mountLight(h(EmptyState, props({ hasApiKey: true })));
    expect(withKey.query('.rd-key-hint')).toBeNull();
    // Not known yet (settings still loading): no hint, so it never flashes for a user with a key.
    const unknown = await mountLight(h(EmptyState, props({ hasApiKey: null })));
    expect(unknown.query('.rd-key-hint')).toBeNull();
  });
});
