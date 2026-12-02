// @vitest-environment happy-dom
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountLight, unmountAll } from '../../../tests/ui-harness';
import { buildOutline } from '../../lib/reader/outline';
import type { ViewerStatus } from '../../lib/reader/viewer';
import { Outline } from './Outline';
import { Toolbar } from './Toolbar';

// Toolbar.tsx only needs the ViewerStatus type; keep pdf.js itself out of this test.
vi.mock('../../lib/reader/viewer', () => ({}));

const NODES = buildOutline([
  { title: '1 Introduction', dest: 'intro', items: [] },
  {
    title: '2 Methods',
    dest: 'methods',
    count: 2,
    items: [
      { title: '2.1 Sampling', dest: 'sampling', items: [] },
      {
        title: '2.2 Analysis',
        dest: 'analysis',
        count: -1,
        items: [{ title: '2.2.1 Models', dest: 'models', items: [] }],
      },
    ],
  },
  { title: 'Publisher', url: 'https://example.com/book', items: [] },
  { title: 'Nowhere', items: [] },
]);

const click = (element: Element) => act(() => (element as HTMLElement).click());
const titles = (root: ParentNode) =>
  [...root.querySelectorAll('.rd-outline-entry')].map((entry) => entry.textContent);
const row = (root: ParentNode, title: string) =>
  [...root.querySelectorAll<HTMLElement>('.rd-outline-row')].find(
    (candidate) => candidate.querySelector('.rd-outline-entry')?.textContent === title,
  )!;

afterEach(async () => {
  await unmountAll();
});

describe('reader Outline', () => {
  it('shows the tree with the branches as the document wants them', async () => {
    const ui = await mountLight(h(Outline, { nodes: NODES, currentId: null, onGo: vi.fn() }));
    expect(ui.query('.rd-outline-title')?.textContent).toBe('Outline');
    expect(ui.query('[role="tree"]')).not.toBeNull();
    // "2.2 Analysis" starts closed, so its child is not listed.
    expect(titles(ui.root)).toEqual([
      '1 Introduction',
      '2 Methods',
      '2.1 Sampling',
      '2.2 Analysis',
      'Publisher',
      'Nowhere',
    ]);
    const items = [...ui.root.querySelectorAll('[role="treeitem"]')];
    expect(items.map((item) => item.getAttribute('aria-expanded'))).toEqual([
      null,
      'true',
      null,
      'false',
      null,
      null,
    ]);
  });

  it('a branch opens and closes with its small button', async () => {
    const ui = await mountLight(h(Outline, { nodes: NODES, currentId: null, onGo: vi.fn() }));
    const expand = row(ui.root, '2.2 Analysis').querySelector<HTMLElement>(
      'button[title="Expand"]',
    )!;
    expect(expand.getAttribute('aria-label')).toBe('Expand');
    await click(expand);
    expect(titles(ui.root)).toContain('2.2.1 Models');
    const collapse = row(ui.root, '2 Methods').querySelector<HTMLElement>(
      'button[title="Collapse"]',
    )!;
    await click(collapse);
    expect(titles(ui.root)).toEqual(['1 Introduction', '2 Methods', 'Publisher', 'Nowhere']);
    await click(row(ui.root, '2 Methods').querySelector<HTMLElement>('button[title="Expand"]')!);
    // What was open inside it is open again.
    expect(titles(ui.root)).toContain('2.2.1 Models');
  });

  it('a click on an entry goes there; opening a branch does not', async () => {
    const onGo = vi.fn();
    const ui = await mountLight(h(Outline, { nodes: NODES, currentId: null, onGo }));
    await click(row(ui.root, '2.1 Sampling').querySelector('.rd-outline-entry')!);
    expect(onGo).toHaveBeenCalledExactlyOnceWith(NODES[1]!.children[0]);
    await click(row(ui.root, '2.2 Analysis').querySelector('button[title="Expand"]')!);
    expect(onGo).toHaveBeenCalledTimes(1);
  });

  it('marks the entry for the section being read', async () => {
    const ui = await mountLight(h(Outline, { nodes: NODES, currentId: '1.0', onGo: vi.fn() }));
    const current = [...ui.root.querySelectorAll('.rd-outline-row.rd-current')];
    expect(current).toHaveLength(1);
    expect(current[0]!.querySelector('.rd-outline-entry')?.textContent).toBe('2.1 Sampling');
    expect(current[0]!.closest('[role="treeitem"]')?.getAttribute('aria-current')).toBe('true');
  });

  it('a closed branch is marked for the entry inside it', async () => {
    const ui = await mountLight(h(Outline, { nodes: NODES, currentId: '1.1.0', onGo: vi.fn() }));
    const marked = () =>
      [...ui.root.querySelectorAll('.rd-outline-row.rd-current')].map(
        (current) => current.querySelector('.rd-outline-entry')?.textContent,
      );
    expect(marked()).toEqual(['2.2 Analysis']);
    await click(row(ui.root, '2.2 Analysis').querySelector('button[title="Expand"]')!);
    expect(marked()).toEqual(['2.2.1 Models']);
  });

  it('an entry that leaves the document is a link to a new tab that learns nothing about us', async () => {
    const onGo = vi.fn();
    const ui = await mountLight(h(Outline, { nodes: NODES, currentId: null, onGo }));
    const link = row(ui.root, 'Publisher').querySelector<HTMLAnchorElement>('a.rd-outline-entry')!;
    expect(link.getAttribute('href')).toBe('https://example.com/book');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
  });

  it('an entry that leads nowhere cannot be chosen', async () => {
    const ui = await mountLight(h(Outline, { nodes: NODES, currentId: null, onGo: vi.fn() }));
    expect(
      row(ui.root, 'Nowhere').querySelector<HTMLButtonElement>('button.rd-outline-entry')!.disabled,
    ).toBe(true);
  });

  it('says so when the document has no outline, and nothing while it is being read', async () => {
    const empty = await mountLight(h(Outline, { nodes: [], currentId: null, onGo: vi.fn() }));
    expect(empty.query('.rd-outline-empty')?.textContent).toBe('This document has no outline.');
    expect(empty.query('[role="tree"]')).toBeNull();
    const loading = await mountLight(h(Outline, { nodes: null, currentId: null, onGo: vi.fn() }));
    expect(loading.query('.rd-outline-empty')).toBeNull();
    expect(loading.query('[role="tree"]')).toBeNull();
    expect(loading.query('.rd-outline-title')?.textContent).toBe('Outline');
  });
});

describe('reader Toolbar: Outline', () => {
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
  const button = (root: ParentNode, title: string) =>
    root.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;

  it('stands before the document name, toggles the sidebar and shows as pressed while it is open', async () => {
    const onToggle = vi.fn();
    const ui = await mountLight(h(Toolbar, toolbarProps({ outline: { on: false, onToggle } })));
    const start = ui.query('.rd-start')!;
    expect(start.firstElementChild).toBe(button(ui.root, 'Outline'));
    expect(start.lastElementChild?.classList.contains('rd-name')).toBe(true);
    expect(button(ui.root, 'Outline').getAttribute('aria-label')).toBe('Outline');
    expect(button(ui.root, 'Outline').getAttribute('aria-pressed')).toBe('false');
    await click(button(ui.root, 'Outline'));
    expect(onToggle).toHaveBeenCalledTimes(1);

    const open = await mountLight(h(Toolbar, toolbarProps({ outline: { on: true, onToggle } })));
    expect(button(open.root, 'Outline').getAttribute('aria-pressed')).toBe('true');
  });

  it('is off while no document is open', async () => {
    const ui = await mountLight(
      h(
        Toolbar,
        toolbarProps({ docName: null, status: null, outline: { on: true, onToggle: vi.fn() } }),
      ),
    );
    expect(button(ui.root, 'Outline').disabled).toBe(true);
  });

  it('with search and outline the toolbar has every control the reader page shows', async () => {
    const toggle = { on: false, onToggle: vi.fn() };
    const ui = await mountLight(h(Toolbar, toolbarProps({ outline: toggle, find: toggle })));
    const controls = [...ui.root.querySelectorAll<HTMLElement>('button, input')];
    expect(controls.map((control) => control.title)).toEqual([
      'Outline',
      'Previous page',
      'Next page',
      'Page',
      'Zoom out',
      'Zoom',
      'Zoom in',
      'Find',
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
});
