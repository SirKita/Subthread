// @vitest-environment happy-dom
// The parts of the shared UI that a second surface (the PDF reader) relies on: a request that
// is built asynchronously, a surface without history, the view-change hook and the usage hook.
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIG,
  CTX,
  RECT,
  fakeSurface,
  installFakeStream,
  mountLight,
  pressKey,
  unmountAll,
  type Mounted,
} from '../../tests/ui-harness';
import { listThreads } from '../lib/history/store';
import { App } from './App';
import { createUiController } from './controller';
import { Popover } from './Popover';
import type { Surface, SurfaceRequest } from './surface';

/** The reader's kind of context: a highlight plus fields the shared UI never looks at. */
interface DocContext {
  highlight: string;
  page: number;
  docId: string;
}

const DOC_CTX: DocContext = { highlight: 'needle', page: 14, docId: 'doc-1' };
const REQUEST: SurfaceRequest = {
  system: 'document system',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'the pages' }] }],
  maxTokens: 256,
};

/** A surface shaped like the reader's: its own context type, no history, no input guard. */
function documentSurface(overrides: Partial<Surface<DocContext>> = {}) {
  return {
    adapter: { extract: vi.fn((): DocContext | null => DOC_CTX) },
    buildRequest: vi.fn<Surface<DocContext>['buildRequest']>(() => REQUEST),
    historySourceId: vi.fn((): string | undefined => undefined),
    inputGuard: false,
    ...overrides,
  } satisfies Surface<DocContext>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const titles = (ui: Mounted): string[] =>
  [...ui.root.querySelectorAll<HTMLButtonElement>('.st-header button')].map((b) => b.title);

describe('shared UI on a second surface', () => {
  let stream: ReturnType<typeof installFakeStream>;

  beforeEach(() => {
    stream = installFakeStream();
  });

  afterEach(async () => {
    await unmountAll();
    stream.restore();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  const explain = (surface: Surface<DocContext>) =>
    mountLight(
      h(Popover<DocContext>, {
        surface,
        mode: 'explain',
        ctx: DOC_CTX,
        rect: RECT,
        onClose: () => {},
      }),
    );

  describe('a request that is built asynchronously', () => {
    it('shows the waiting state and sends nothing until the build resolves', async () => {
      const build = deferred<SurfaceRequest>();
      const surface = documentSurface({ buildRequest: vi.fn(() => build.promise) });
      const ui = await explain(surface);

      await vi.waitFor(() => expect(surface.buildRequest).toHaveBeenCalledTimes(1));
      expect(surface.buildRequest).toHaveBeenCalledWith(DOC_CTX, 'explain', undefined, CONFIG, []);
      expect(ui.query('.st-pending')).not.toBeNull();
      expect(ui.query('.st-error')).toBeNull();
      expect(stream.ports).toHaveLength(0);

      await act(() => build.resolve(REQUEST));
      const port = await stream.port();
      expect(port.ask()).toMatchObject({ type: 'ask', ...REQUEST });
      await port.emit({ type: 'delta', text: 'An answer.' });
      await port.emit({ type: 'done' });
      expect(ui.query('.st-answer')?.textContent).toBe('An answer.');
    });

    it('shows the error state, and sends nothing, when the build rejects', async () => {
      const build = deferred<SurfaceRequest>();
      const surface = documentSurface({ buildRequest: vi.fn(() => build.promise) });
      const ui = await explain(surface);
      await vi.waitFor(() => expect(surface.buildRequest).toHaveBeenCalled());

      await act(() => build.reject(new Error('page failed to render')));

      await vi.waitFor(() =>
        expect(ui.query('.st-error p')?.textContent).toBe(
          'Could not prepare the question. Try again.',
        ),
      );
      expect(ui.query('.st-pending')).toBeNull();
      expect(ui.query('.st-answer')).toBeNull();
      expect(stream.ports).toHaveLength(0);
      // The question input is back, so the user can try again.
      expect(ui.query('input.st-question')).not.toBeNull();
    });

    it('sends nothing when the popover is closed while the request is still being built', async () => {
      const build = deferred<SurfaceRequest>();
      const surface = documentSurface({ buildRequest: vi.fn(() => build.promise) });
      const ui = await explain(surface);
      await vi.waitFor(() => expect(surface.buildRequest).toHaveBeenCalled());

      await ui.unmount();
      await act(() => build.resolve(REQUEST));
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(stream.ports).toHaveLength(0);
    });

    it('a synchronous builder still works (claude.ai)', async () => {
      const ui = await explain(documentSurface());
      const port = await stream.port();
      await port.emit({ type: 'delta', text: 'Sync.' });
      expect(ui.query('.st-answer')?.textContent).toBe('Sync.');
    });

    it('shows the surface notice as one muted line and never sends it', async () => {
      const notice = 'Document too large for whole-document context. Used 20 pages.';
      const surface = documentSurface({ buildRequest: vi.fn(() => ({ ...REQUEST, notice })) });
      const ui = await explain(surface);
      const port = await stream.port();

      expect(port.ask()).not.toHaveProperty('notice');
      expect(JSON.stringify(port.posted)).not.toContain('Document too large');
      await port.emit({ type: 'delta', text: 'An answer.' });
      await port.emit({ type: 'done' });
      expect(ui.query('.st-request-notice')?.textContent).toBe(notice);
      expect(ui.query('.st-request-notice')?.classList.contains('st-notice')).toBe(true);
    });

    it('shows no notice line when the surface gives none', async () => {
      const ui = await explain(documentSurface());
      const port = await stream.port();
      await port.emit({ type: 'delta', text: 'An answer.' });
      await port.emit({ type: 'done' });
      expect(ui.query('.st-request-notice')).toBeNull();
    });
  });

  describe('a surface without history', () => {
    it('hides the History button and keeps the other header buttons', async () => {
      const ui = await explain(documentSurface());
      expect(titles(ui)).toEqual(['PDF reader', 'Settings', 'Close']);
    });

    it('readerButton: false hides the PDF reader button (the reader itself)', async () => {
      const ui = await explain(documentSurface({ readerButton: false }));
      expect(titles(ui)).toEqual(['Settings', 'Close']);
      expect(ui.query('.st-reader')).toBeNull();
    });

    it('a surface with history still shows it (claude.ai)', async () => {
      const ui = await mountLight(
        h(Popover, {
          surface: fakeSurface(),
          mode: 'ask',
          ctx: CTX,
          rect: RECT,
          onClose: () => {},
        }),
      );
      expect(titles(ui)).toEqual(['History', 'PDF reader', 'Settings', 'Close']);
    });

    it('never saves a finished thread and shows no save notice', async () => {
      const set = vi.spyOn(chrome.storage.local, 'set');
      const ui = await explain(documentSurface());
      const port = await stream.port();
      await port.emit({ type: 'delta', text: 'An answer.' });
      await port.emit({ type: 'done' });
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(ui.query('.st-footer button')?.textContent).toBe('Copy');
      expect(set).not.toHaveBeenCalled();
      expect(await listThreads('doc-1')).toEqual([]);
      expect(ui.query('.st-notice')).toBeNull();
    });

    it('follow-ups work without history: the builder gets the finished exchanges', async () => {
      const surface = documentSurface();
      const ui = await explain(surface);
      const first = await stream.port();
      await first.emit({ type: 'delta', text: 'First answer.' });
      await first.emit({ type: 'done' });

      const input = ui.query<HTMLInputElement>('input.st-question')!;
      input.value = 'And why?';
      await pressKey(input, 'Enter');
      await stream.port(2);

      expect(surface.buildRequest).toHaveBeenLastCalledWith(
        DOC_CTX,
        'explain',
        'And why?',
        CONFIG,
        [{ question: undefined, answer: 'First answer.' }],
      );
    });

    it('App does not listen for the toolbar-icon message', async () => {
      const add = vi.spyOn(chrome.runtime.onMessage, 'addListener');
      const remove = vi.spyOn(chrome.runtime.onMessage, 'removeListener');
      const ui = await mountLight(h(App<DocContext>, { surface: documentSurface() }));
      expect(add).not.toHaveBeenCalled();
      await ui.unmount();
      expect(remove).not.toHaveBeenCalled();
    });

    it('App on a surface with history does listen (claude.ai)', async () => {
      const add = vi.spyOn(chrome.runtime.onMessage, 'addListener');
      await mountLight(h(App, { surface: fakeSurface() }));
      expect(add).toHaveBeenCalledTimes(1);
    });
  });

  describe('surface hooks', () => {
    /** Make the page report a selection and release the mouse, so App shows its toolbar. */
    async function showToolbar(ui: Mounted): Promise<void> {
      const paragraph = document.body.appendChild(document.createElement('p'));
      paragraph.textContent = 'some page text with a needle';
      vi.spyOn(window, 'getSelection').mockReturnValue({
        anchorNode: paragraph.firstChild,
        isCollapsed: false,
        rangeCount: 1,
        toString: () => 'needle',
        getRangeAt: () => ({ getBoundingClientRect: () => RECT }),
      } as unknown as Selection);
      await act(
        () => void document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })),
      );
      await vi.waitFor(() => {
        if (!ui.query('.st-toolbar')) throw new Error('toolbar not shown yet');
      });
    }

    it('onViewChange hides a toolbar that the page moved away from', async () => {
      let signal: (() => void) | undefined;
      const stop = vi.fn();
      const surface = documentSurface({
        onViewChange: vi.fn((listener: () => void) => {
          signal = listener;
          return stop;
        }),
      });
      const ui = await mountLight(h(App<DocContext>, { surface }));
      await showToolbar(ui);

      await act(() => signal!());
      expect(ui.query('.st-toolbar')).toBeNull();

      await ui.unmount();
      expect(stop).toHaveBeenCalledTimes(1);
    });

    it('onViewChange leaves an open popover alone', async () => {
      let signal: (() => void) | undefined;
      const surface = documentSurface({
        onViewChange: (listener: () => void) => {
          signal = listener;
          return () => {};
        },
      });
      const ui = await mountLight(h(App<DocContext>, { surface }));
      await showToolbar(ui);
      await act(() =>
        ui.root.querySelectorAll<HTMLButtonElement>('.st-toolbar button')[1]!.click(),
      );
      expect(ui.query('.st-popover')).not.toBeNull();

      await act(() => signal!());
      expect(ui.query('.st-popover')).not.toBeNull();
    });

    it('onAnswer receives the context and the usage counters of each finished answer', async () => {
      const onAnswer = vi.fn();
      await explain(documentSurface({ onAnswer }));
      const port = await stream.port();
      const usage = { input_tokens: 9000, output_tokens: 40, cache_read_input_tokens: 8800 };
      await port.emit({ type: 'delta', text: 'An answer.' });
      expect(onAnswer).not.toHaveBeenCalled();
      await port.emit({ type: 'done', usage });

      expect(onAnswer).toHaveBeenCalledExactlyOnceWith(DOC_CTX, usage);
    });

    it('onActiveContext follows the toolbar, the popover and their closing', async () => {
      const onActiveContext = vi.fn();
      const surface = documentSurface({ onActiveContext });
      const ui = await mountLight(h(App<DocContext>, { surface }));
      const last = (): unknown => onActiveContext.mock.calls.at(-1)?.[0];
      expect(last()).toBeNull();

      await showToolbar(ui);
      // Effects run a moment after the toolbar is in the page.
      await vi.waitFor(() => expect(last()).toBe(DOC_CTX));

      await act(() =>
        ui.root.querySelectorAll<HTMLButtonElement>('.st-toolbar button')[1]!.click(),
      );
      expect(ui.query('.st-popover')).not.toBeNull();
      expect(last()).toBe(DOC_CTX);
      // From the toolbar to the popover the selection never stopped being the active one.
      const seen = onActiveContext.mock.calls.map((call) => call[0]);
      expect(seen.slice(seen.indexOf(DOC_CTX))).not.toContain(null);

      await pressKey(document, 'Escape');
      expect(ui.query('.st-popover')).toBeNull();
      expect(last()).toBeNull();
    });

    it('a select command from the page shows the toolbar for that context, without a selection', async () => {
      const controller = createUiController<DocContext>();
      const onActiveContext = vi.fn();
      const surface = documentSurface({
        adapter: { extract: vi.fn((): DocContext | null => null) },
        onActiveContext,
      });
      const ui = await mountLight(h(App<DocContext>, { surface, controller }));
      const region: DocContext = { highlight: 'Region, page 3', page: 3, docId: 'doc-1' };

      await act(() => controller.send({ type: 'select', ctx: region, rect: RECT }));
      expect(ui.query('.st-toolbar')).not.toBeNull();
      await vi.waitFor(() => expect(onActiveContext.mock.calls.at(-1)?.[0]).toBe(region));

      // No text is selected: a selectionchange must not take this toolbar away.
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: true,
        rangeCount: 0,
      } as unknown as Selection);
      await act(() => void document.dispatchEvent(new Event('selectionchange')));
      expect(ui.query('.st-toolbar')).not.toBeNull();

      await act(() =>
        ui.root.querySelectorAll<HTMLButtonElement>('.st-toolbar button')[0]!.click(),
      );
      expect(ui.query('.st-popover')).not.toBeNull();
      expect(ui.query('.st-highlight')!.textContent).toBe('Region, page 3');
      await vi.waitFor(() =>
        expect(vi.mocked(surface.buildRequest).mock.calls[0]?.[0]).toBe(region),
      );
    });

    it('a toolbar born from a text selection still goes when the selection collapses', async () => {
      const ui = await mountLight(h(App<DocContext>, { surface: documentSurface() }));
      await showToolbar(ui);
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: true,
        rangeCount: 0,
      } as unknown as Selection);
      await act(() => void document.dispatchEvent(new Event('selectionchange')));
      expect(ui.query('.st-toolbar')).toBeNull();
    });

    it('an outside click closes a toolbar the page asked for', async () => {
      const controller = createUiController<DocContext>();
      const ui = await mountLight(h(App<DocContext>, { surface: documentSurface(), controller }));
      await act(() => controller.send({ type: 'select', ctx: DOC_CTX, rect: RECT }));
      expect(ui.query('.st-toolbar')).not.toBeNull();
      await act(
        () => void document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })),
      );
      expect(ui.query('.st-toolbar')).toBeNull();
    });

    it('onActiveContext is cleared when the toolbar goes away unused, and on unmount', async () => {
      let signal: (() => void) | undefined;
      const onActiveContext = vi.fn();
      const surface = documentSurface({
        onActiveContext,
        onViewChange: (listener: () => void) => {
          signal = listener;
          return () => {};
        },
      });
      const ui = await mountLight(h(App<DocContext>, { surface }));
      const last = (): unknown => onActiveContext.mock.calls.at(-1)?.[0];
      await showToolbar(ui);
      await vi.waitFor(() => expect(last()).toBe(DOC_CTX));
      await act(() => signal!());
      expect(last()).toBeNull();

      await showToolbar(ui);
      await vi.waitFor(() => expect(last()).toBe(DOC_CTX));
      await ui.unmount();
      expect(onActiveContext.mock.calls.at(-1)?.[0]).toBeNull();
    });
  });
});
