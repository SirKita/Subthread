// @vitest-environment happy-dom
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIG,
  CTX,
  RECT,
  fakeSurface,
  installFakeStream,
  mountInShadowHost,
  pressKey,
  unmountAll,
  type Mounted,
} from '../../tests/ui-harness';
import { chatHistory } from '../lib/history/chat-history';
import { listThreads, saveThread } from '../lib/history/store';
import { App } from './App';

/**
 * Put text on the page and make window.getSelection() report it as selected. happy-dom ranges
 * have a zero bounding rect, so the selection is a stand-in with the rect App needs.
 */
function selectPageText(): Selection {
  const paragraph = document.createElement('p');
  paragraph.textContent = 'a message with a needle in it';
  document.body.appendChild(paragraph);
  const selection = {
    anchorNode: paragraph.firstChild,
    isCollapsed: false,
    rangeCount: 1,
    toString: () => 'needle',
    getRangeAt: () => ({ getBoundingClientRect: () => RECT }),
  } as unknown as Selection;
  vi.spyOn(window, 'getSelection').mockReturnValue(selection);
  return selection;
}

/** Release the mouse on the page; App shows the toolbar after its selection debounce. */
async function releaseMouseOnPage(): Promise<void> {
  await act(() => void document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
}

async function toolbarButton(ui: Mounted, index: number): Promise<HTMLButtonElement> {
  await vi.waitFor(() => {
    if (!ui.query('.st-toolbar')) throw new Error('toolbar not shown yet');
  });
  return ui.root.querySelectorAll<HTMLButtonElement>('.st-toolbar button')[index]!;
}

async function mouseDown(target: EventTarget): Promise<void> {
  await act(
    () => void target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true })),
  );
}

describe('App', () => {
  let stream: ReturnType<typeof installFakeStream>;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    stream = installFakeStream();
  });

  afterEach(async () => {
    await unmountAll();
    stream.restore();
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  /** Mount App as the content script does and open an Explain popover from a selection. */
  async function openExplain() {
    const surface = fakeSurface({ inputGuard: true });
    const ui = await mountInShadowHost(h(App, { surface }));
    const selection = selectPageText();
    await releaseMouseOnPage();
    const explain = await toolbarButton(ui, 0);
    await act(() => explain.click());
    const port = await stream.port();
    return { surface, ui, selection, port };
  }

  it('offers the toolbar for a selection the surface accepts and streams Explain', async () => {
    const { surface, ui, selection, port } = await openExplain();

    expect(surface.adapter.extract).toHaveBeenCalledWith(selection);
    expect(ui.query('.st-toolbar')).toBeNull(); // the toolbar hides when the popover opens
    expect(surface.buildRequest).toHaveBeenCalledExactlyOnceWith(
      CTX,
      'explain',
      undefined,
      CONFIG,
      [],
    );

    await port.emit({ type: 'delta', text: 'Streamed.' });
    expect(ui.query('.st-answer')?.textContent).toBe('Streamed.');
  });

  it('shows no toolbar when the surface adapter rejects the selection', async () => {
    const surface = fakeSurface({ adapter: { extract: vi.fn(() => null) } });
    const ui = await mountInShadowHost(h(App, { surface }));
    selectPageText();

    await releaseMouseOnPage();
    await vi.waitFor(() => expect(surface.adapter.extract).toHaveBeenCalledOnce());

    expect(ui.query('.st-toolbar')).toBeNull();
  });

  it('Escape on the page closes the popover and aborts the stream', async () => {
    const { ui, port } = await openExplain();
    await port.emit({ type: 'delta', text: 'Partial' });

    await pressKey(document.body, 'Escape');

    expect(ui.query('.st-popover')).toBeNull();
    expect(port.aborted()).toBe(true);
    expect(port.disconnected).toBe(true);
  });

  it('a click inside the popover keeps it open; a click on the page closes and aborts', async () => {
    const { ui, port } = await openExplain();
    await port.emit({ type: 'delta', text: 'Partial' });

    await mouseDown(ui.query('.st-answer')!);
    expect(ui.query('.st-popover')).not.toBeNull();
    expect(port.aborted()).toBe(false);

    await mouseDown(document.body);
    expect(ui.query('.st-popover')).toBeNull();
    expect(port.aborted()).toBe(true);
  });

  it('keeps the thread when Escape follows the finished answer before the next frame', async () => {
    const save = vi.spyOn(chatHistory, 'save');
    const { ui, port } = await openExplain();
    await port.emit({ type: 'delta', text: 'The answer.' });
    /** Long enough for the render that a state change asks for; too short for a frame. */
    const rendered = async (): Promise<void> => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };

    // Outside act(), as in a browser: Preact renders in a microtask and runs effects only
    // after the next frame. The answer is on screen as finished; Escape comes before that.
    port.deliver({ type: 'done' });
    await rendered();
    expect(ui.query('.st-footer button')?.textContent).toBe('Copy');
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await rendered();
    expect(ui.query('.st-popover')).toBeNull();

    // Well past the 35 ms Preact waits for a frame: whatever was going to run has run.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(save).toHaveBeenCalledTimes(1);
    expect(await listThreads('conv-test')).toMatchObject([
      { exchanges: [{ answer: 'The answer.' }] },
    ]);
  });

  it('open-history from the toolbar icon lists the threads of the surface history source', async () => {
    await saveThread({
      id: 'saved-1',
      conversationId: 'conv-test',
      createdAt: 1,
      updatedAt: Date.now(),
      mode: 'explain',
      highlight: 'saved needle',
      ctx: CTX,
      exchanges: [{ answer: 'a saved answer' }],
    });
    const listeners: Array<(message: unknown) => void> = [];
    const onMessage = chrome.runtime.onMessage;
    const originalAdd = onMessage.addListener;
    onMessage.addListener = ((listener: (message: unknown) => void) =>
      void listeners.push(listener)) as unknown as typeof onMessage.addListener;
    cleanups.push(() => (onMessage.addListener = originalAdd));

    const surface = fakeSurface({ inputGuard: true });
    const ui = await mountInShadowHost(h(App, { surface }));
    await act(() => {
      for (const listener of listeners) listener({ type: 'open-history' });
    });

    expect(ui.query('.st-highlight')?.textContent).toBe('History');
    expect(surface.historySourceId).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(ui.query('.st-history-highlight')?.textContent).toBe('saved needle'),
    );
  });
});
