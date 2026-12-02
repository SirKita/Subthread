// @vitest-environment happy-dom
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountLight, pressKey, unmountAll } from '../../../tests/ui-harness';
import { IDLE_FIND, type FindStatus } from '../../lib/reader/find-state';
import type { ViewerStatus } from '../../lib/reader/viewer';
import { FindBar } from './FindBar';
import { Toolbar } from './Toolbar';

// Toolbar.tsx only needs the ViewerStatus type; keep pdf.js itself out of this test.
vi.mock('../../lib/reader/viewer', () => ({}));

const FOUND: FindStatus = {
  query: 'margin',
  outcome: 'found',
  current: 3,
  total: 41,
  searched: 600,
  pageCount: 600,
  scanned: 0,
  wrapped: false,
};

type BarProps = Parameters<typeof FindBar>[0];

function barProps(
  overrides: Partial<
    Pick<BarProps, 'query' | 'matchCase' | 'status' | 'scannedNote' | 'focusToken'>
  > = {},
) {
  return {
    query: 'margin',
    matchCase: false,
    status: FOUND,
    scannedNote: null,
    focusToken: 1,
    onQuery: vi.fn(),
    onStep: vi.fn(),
    onMatchCase: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

const click = (element: Element) => act(() => (element as HTMLElement).click());
const button = (root: ParentNode, title: string) =>
  root.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;

afterEach(async () => {
  await unmountAll();
});

describe('reader FindBar', () => {
  it('has an input, the count, previous and next, Match case and close, all labelled', async () => {
    const ui = await mountLight(h(FindBar, barProps()));
    const controls = [...ui.root.querySelectorAll<HTMLElement>('button, input')];
    expect(controls.map((control) => control.title)).toEqual([
      'Find in document',
      'Previous match',
      'Next match',
      'Match case',
      'Close find',
    ]);
    for (const control of controls) {
      expect(control.getAttribute('aria-label'), control.title).toBe(control.title);
    }
    expect(ui.query('.rd-find-count')?.textContent).toBe('3 of 41');
    expect(ui.query<HTMLInputElement>('.rd-find-input')?.value).toBe('margin');
  });

  it('takes the focus when it opens and again when it is asked for, with the text selected', async () => {
    const select = vi.spyOn(HTMLInputElement.prototype, 'select');
    const ui = await mountLight(h(FindBar, barProps()));
    const input = ui.query<HTMLInputElement>('.rd-find-input')!;
    expect(document.activeElement).toBe(input);
    expect(select).toHaveBeenCalledTimes(1);
    input.blur();
    const again = await mountLight(h(FindBar, barProps({ focusToken: 2 })));
    expect(document.activeElement).toBe(again.query('.rd-find-input'));
    select.mockRestore();
  });

  it('reports every change of the text', async () => {
    const props = barProps({ query: '' });
    const ui = await mountLight(h(FindBar, props));
    const input = ui.query<HTMLInputElement>('.rd-find-input')!;
    await act(() => {
      input.value = 'thr';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(props.onQuery).toHaveBeenCalledExactlyOnceWith('thr');
  });

  it('Enter is next and Shift+Enter previous', async () => {
    const props = barProps();
    const ui = await mountLight(h(FindBar, props));
    const input = ui.query<HTMLInputElement>('.rd-find-input')!;
    const enter = await pressKey(input, 'Enter');
    await act(
      () =>
        void input.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
    );
    expect(props.onStep.mock.calls).toEqual([[false], [true]]);
    expect(enter.defaultPrevented).toBe(true);
  });

  it('the arrows step too, and are off while there is nothing to step through', async () => {
    const props = barProps();
    const ui = await mountLight(h(FindBar, props));
    await click(button(ui.root, 'Previous match'));
    await click(button(ui.root, 'Next match'));
    expect(props.onStep.mock.calls).toEqual([[true], [false]]);

    const empty = await mountLight(h(FindBar, barProps({ query: '', status: IDLE_FIND })));
    expect(button(empty.root, 'Previous match').disabled).toBe(true);
    expect(button(empty.root, 'Next match').disabled).toBe(true);
  });

  it('Match case is a switch, and close closes', async () => {
    const props = barProps();
    const ui = await mountLight(h(FindBar, props));
    expect(button(ui.root, 'Match case').getAttribute('aria-pressed')).toBe('false');
    await click(button(ui.root, 'Match case'));
    await click(button(ui.root, 'Close find'));
    expect(props.onMatchCase).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);

    const on = await mountLight(h(FindBar, barProps({ matchCase: true })));
    expect(button(on.root, 'Match case').getAttribute('aria-pressed')).toBe('true');
    expect(button(on.root, 'Match case').classList.contains('rd-pressed')).toBe(true);
  });

  it('says "No matches" and marks the input when the document has none', async () => {
    const status: FindStatus = { ...FOUND, outcome: 'not-found', current: 0, total: 0 };
    const ui = await mountLight(h(FindBar, barProps({ status })));
    expect(ui.query('.rd-find-count')?.textContent).toBe('No matches');
    expect(ui.query('.rd-find-input')?.classList.contains('rd-find-missing')).toBe(true);
  });

  it('counts the matches found so far while the view is not on one yet', async () => {
    const pending: FindStatus = { ...FOUND, outcome: 'pending', current: 0, searched: 200 };
    const many = await mountLight(h(FindBar, barProps({ status: { ...pending, total: 12 } })));
    expect(many.query('.rd-find-count')?.textContent).toBe('12 matches');
    const one = await mountLight(h(FindBar, barProps({ status: { ...pending, total: 1 } })));
    expect(one.query('.rd-find-count')?.textContent).toBe('1 match');
    const none = await mountLight(h(FindBar, barProps({ status: { ...pending, total: 0 } })));
    expect(none.query('.rd-find-count')?.textContent).toBe('');
  });

  it('shows how far the first search has read, and nothing once it has read it all', async () => {
    const reading: FindStatus = { ...FOUND, searched: 312, pageCount: 756 };
    const ui = await mountLight(h(FindBar, barProps({ status: reading })));
    expect(ui.query('.rd-find-progress')?.textContent).toBe('Searching… page 312 of 756');
    // Matches that have arrived are shown meanwhile.
    expect(ui.query('.rd-find-count')?.textContent).toBe('3 of 41');
    const done = await mountLight(h(FindBar, barProps()));
    expect(done.query('.rd-find-progress')).toBeNull();
  });

  it('says how many scanned pages cannot be searched, when it is told to', async () => {
    const none = await mountLight(h(FindBar, barProps()));
    expect(none.query('.rd-find-scanned')).toBeNull();
    const two = await mountLight(h(FindBar, barProps({ scannedNote: 2 })));
    expect(two.query('.rd-find-scanned')?.textContent).toBe("2 scanned pages can't be searched.");
    const one = await mountLight(h(FindBar, barProps({ scannedNote: 1 })));
    expect(one.query('.rd-find-scanned')?.textContent).toBe("1 scanned page can't be searched.");
  });

  it('a mouse press on a button leaves the focus in the input', async () => {
    const ui = await mountLight(h(FindBar, barProps()));
    const press = (target: Element) => {
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(press(button(ui.root, 'Next match'))).toBe(true);
    expect(press(ui.query('.rd-find-input')!)).toBe(false);
  });
});

describe('reader Toolbar: Find', () => {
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

  it('sits at the start of the right group, toggles the bar and shows as pressed while it is open', async () => {
    const onToggle = vi.fn();
    const ui = await mountLight(h(Toolbar, toolbarProps({ find: { on: false, onToggle } })));
    const titles = [...ui.root.querySelectorAll<HTMLElement>('.rd-end button')].map(
      (control) => control.title,
    );
    expect(titles.slice(0, 2)).toEqual(['Find', 'Select region']);
    const find = button(ui.root, 'Find');
    expect(find.getAttribute('aria-label')).toBe('Find');
    expect(find.getAttribute('aria-pressed')).toBe('false');
    await click(find);
    expect(onToggle).toHaveBeenCalledTimes(1);

    const open = await mountLight(h(Toolbar, toolbarProps({ find: { on: true, onToggle } })));
    expect(button(open.root, 'Find').getAttribute('aria-pressed')).toBe('true');
  });

  it('is off while no document is open', async () => {
    const ui = await mountLight(
      h(
        Toolbar,
        toolbarProps({ docName: null, status: null, find: { on: false, onToggle: vi.fn() } }),
      ),
    );
    expect(button(ui.root, 'Find').disabled).toBe(true);
  });
});
