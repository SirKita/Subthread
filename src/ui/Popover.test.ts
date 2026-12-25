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
  mountLight,
  pressKey,
  unmountAll,
  type FakePort,
  type Mounted,
} from '../../tests/ui-harness';
import { limitStorage } from '../../tests/quota';
import { chatHistory } from '../lib/history/chat-history';
import { listThreads } from '../lib/history/store';
import { Popover } from './Popover';
import type { Surface } from './surface';

describe('Popover', () => {
  let stream: ReturnType<typeof installFakeStream>;
  const cleanups: Array<() => void> = [];

  /** Records every keydown the page (document, capture phase) gets to see. */
  function watchPageKeydown() {
    const seen = vi.fn();
    document.addEventListener('keydown', seen, true);
    cleanups.push(() => document.removeEventListener('keydown', seen, true));
    return seen;
  }

  beforeEach(() => {
    stream = installFakeStream();
  });

  afterEach(async () => {
    await unmountAll();
    stream.restore();
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.restoreAllMocks();
  });

  it('Explain asks through the surface and renders the streamed text', async () => {
    const surface = fakeSurface();
    const ui = await mountLight(
      h(Popover, { surface, mode: 'explain', ctx: CTX, rect: RECT, onClose: () => {} }),
    );

    const port = await stream.port();
    expect(surface.buildRequest).toHaveBeenCalledExactlyOnceWith(
      CTX,
      'explain',
      undefined,
      CONFIG,
      [],
    );
    expect(port.ask()).toMatchObject({
      type: 'ask',
      system: 'fake system (explain)',
      messages: [{ role: 'user', content: 'explain the highlight' }],
      maxTokens: 256,
    });
    expect(ui.query('.st-pending')).not.toBeNull();

    await port.emit({ type: 'delta', text: 'Hel' });
    await port.emit({ type: 'delta', text: 'lo' });
    expect(ui.query('.st-answer')?.textContent).toBe('Hello');
    expect(ui.query('.st-pending')).toBeNull();

    await port.emit({ type: 'done' });
    expect(ui.query('.st-footer button')?.textContent).toBe('Copy');
    expect(ui.query('input.st-question')).not.toBeNull();
    // The finished thread is stored under the context's conversation.
    await vi.waitFor(async () => expect(await listThreads('conv-test')).toHaveLength(1));
  });

  it('Ask submits on Enter through the input guard (guard mode, shadow host)', async () => {
    const surface = fakeSurface({ inputGuard: true });
    const ui = await mountInShadowHost(
      h(Popover, { surface, mode: 'ask', ctx: CTX, rect: RECT, onClose: () => {} }),
    );
    const pageKeydown = watchPageKeydown();

    const input = ui.query<HTMLInputElement>('input.st-question')!;
    expect((ui.root as ShadowRoot).activeElement).toBe(input);
    input.value = '  why?  ';
    const letter = await pressKey(input, 'y');
    const enter = await pressKey(input, 'Enter');

    // The guard hides both keys from the page and owns only Enter.
    expect(pageKeydown).not.toHaveBeenCalled();
    expect(letter.defaultPrevented).toBe(false);
    expect(enter.defaultPrevented).toBe(true);
    await stream.port();
    expect(surface.buildRequest).toHaveBeenCalledExactlyOnceWith(CTX, 'ask', 'why?', CONFIG, []);
    expect(ui.query('.st-q')?.textContent).toBe('why?');
  });

  it('Ask submits on Enter natively when the surface has no input guard', async () => {
    const surface = fakeSurface({ inputGuard: false });
    const ui = await mountLight(
      h(Popover, { surface, mode: 'ask', ctx: CTX, rect: RECT, onClose: () => {} }),
    );

    const input = ui.query<HTMLInputElement>('input.st-question')!;
    expect(document.activeElement).toBe(input);
    input.value = 'why?';
    const letter = await pressKey(input, 'y');
    const enter = await pressKey(input, 'Enter');

    expect(letter.defaultPrevented).toBe(false);
    expect(enter.defaultPrevented).toBe(true);
    const port = await stream.port();
    expect(surface.buildRequest).toHaveBeenCalledExactlyOnceWith(CTX, 'ask', 'why?', CONFIG, []);
    expect(ui.query('.st-q')?.textContent).toBe('why?');

    // A follow-up goes the same way and carries the completed exchange.
    await port.emit({ type: 'delta', text: 'Because.' });
    await port.emit({ type: 'done' });
    const followUp = ui.query<HTMLInputElement>('input.st-question')!;
    followUp.value = 'and then?';
    await pressKey(followUp, 'Enter');
    await stream.port(2);
    expect(surface.buildRequest).toHaveBeenLastCalledWith(CTX, 'ask', 'and then?', CONFIG, [
      { question: 'why?', answer: 'Because.' },
    ]);
  });

  it('ignores Enter on an empty question in both modes', async () => {
    const guarded = await mountInShadowHost(
      h(Popover, {
        surface: fakeSurface({ inputGuard: true }),
        mode: 'ask',
        ctx: CTX,
        rect: RECT,
        onClose: () => {},
      }),
    );
    await pressKey(guarded.query('input.st-question')!, 'Enter');
    await guarded.unmount();

    const native = await mountLight(
      h(Popover, { surface: fakeSurface(), mode: 'ask', ctx: CTX, rect: RECT, onClose: () => {} }),
    );
    await pressKey(native.query('input.st-question')!, 'Enter');

    expect(stream.ports).toHaveLength(0);
  });

  it('Escape closes through the guard, and closing aborts the stream (guard mode)', async () => {
    const onClose = vi.fn();
    const ui = await mountInShadowHost(
      h(Popover, {
        surface: fakeSurface({ inputGuard: true }),
        mode: 'explain',
        ctx: CTX,
        rect: RECT,
        onClose,
      }),
    );
    const pageKeydown = watchPageKeydown();
    const port = await stream.port();
    await port.emit({ type: 'delta', text: 'Partial' });

    const button = ui.query<HTMLButtonElement>('.st-close')!;
    button.focus(); // focus inside the shadow root engages the guard
    await pressKey(button, 'Escape');

    expect(onClose).toHaveBeenCalledOnce();
    expect(pageKeydown).not.toHaveBeenCalled();
    expect(port.aborted()).toBe(false);
    await ui.unmount(); // what App does on close
    expect(port.aborted()).toBe(true);
    expect(port.disconnected).toBe(true);
  });

  it('the header has a PDF reader button that asks the background to open the reader', async () => {
    const ui = await mountLight(
      h(Popover, { surface: fakeSurface(), mode: 'ask', ctx: CTX, rect: RECT, onClose: () => {} }),
    );
    const sendMessage = vi.spyOn(chrome.runtime, 'sendMessage');

    const button = ui.query<HTMLButtonElement>('.st-header button.st-reader')!;
    expect(button.title).toBe('PDF reader');
    expect(button.getAttribute('aria-label')).toBe('PDF reader');
    button.click();

    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ type: 'open-reader' });
    // One new button, nothing else moved: history, reader, settings, close.
    expect(
      [...ui.root.querySelectorAll<HTMLButtonElement>('.st-header button')].map((b) => b.title),
    ).toEqual(['History', 'PDF reader', 'Settings', 'Close']);
  });

  it('shows a notice when the thread cannot be saved and keeps the answer on screen', async () => {
    const quota = limitStorage(0); // storage is full: no write fits
    cleanups.push(quota.restore);
    const ui = await mountLight(
      h(Popover, {
        surface: fakeSurface(),
        mode: 'explain',
        ctx: CTX,
        rect: RECT,
        onClose: () => {},
      }),
    );
    const port = await stream.port();
    await port.emit({ type: 'delta', text: 'The answer.' });
    await port.emit({ type: 'done' });

    await vi.waitFor(() =>
      expect(ui.query('.st-notice')?.textContent).toBe("This thread wasn't saved to history"),
    );
    // Non-blocking: the answer stays, nothing turns into an error, follow-ups still work.
    expect(ui.query('.st-answer')?.textContent).toBe('The answer.');
    expect(ui.query('.st-error')).toBeNull();
    expect(await listThreads('conv-test')).toEqual([]);

    // Once there is room again the next exchange saves and the notice goes away.
    quota.restore();
    const followUp = ui.query<HTMLInputElement>('input.st-question')!;
    followUp.value = 'more?';
    await pressKey(followUp, 'Enter');
    const second = await stream.port(2);
    await second.emit({ type: 'delta', text: 'More.' });
    await second.emit({ type: 'done' });

    await vi.waitFor(() => expect(ui.query('.st-notice')).toBeNull());
    expect(ui.root.querySelectorAll('.st-answer')).toHaveLength(2);
    expect(await listThreads('conv-test')).toHaveLength(1);
  });

  it('Escape closes natively, and closing aborts the stream (no input guard)', async () => {
    const onClose = vi.fn();
    const ui = await mountLight(
      h(Popover, { surface: fakeSurface(), mode: 'explain', ctx: CTX, rect: RECT, onClose }),
    );
    const port = await stream.port();
    await port.emit({ type: 'delta', text: 'Partial' });

    const button = ui.query<HTMLButtonElement>('.st-close')!;
    button.focus();
    await pressKey(button, 'Escape');

    expect(onClose).toHaveBeenCalledOnce();
    await ui.unmount();
    expect(port.aborted()).toBe(true);
    expect(port.disconnected).toBe(true);
  });

  describe('when a thread is saved', () => {
    /** Past the frame after which effects run: a save that was still to come has come. */
    const frames = () => new Promise((resolve) => setTimeout(resolve, 120));
    const explain = () =>
      mountLight(
        h(Popover, {
          surface: fakeSurface(),
          mode: 'explain',
          ctx: CTX,
          rect: RECT,
          onClose: () => {},
        }),
      );

    it('once per finished answer while the popover stays open, never twice', async () => {
      const save = vi.spyOn(chatHistory, 'save');
      const ui = await explain();
      const first = await stream.port();
      await first.emit({ type: 'delta', text: 'The answer.' });
      expect(save).not.toHaveBeenCalled(); // not while it streams
      await first.emit({ type: 'done' });
      await frames();
      expect(save).toHaveBeenCalledTimes(1);

      const followUp = ui.query<HTMLInputElement>('input.st-question')!;
      followUp.value = 'and then?';
      await pressKey(followUp, 'Enter');
      const second = await stream.port(2);
      await second.emit({ type: 'delta', text: 'More.' });
      await second.emit({
        type: 'done',
        sources: [{ url: 'https://example.com/a', title: 'A' }],
      });
      await frames();
      expect(save).toHaveBeenCalledTimes(2);

      // What was handed over: the same thread both times; sources only where the answer
      // cited any; the context is the object the popover was given (the reader marks a
      // saved context by identity).
      const [one, two] = save.mock.calls.map(([record]) => record);
      expect(one!.exchanges).toStrictEqual([{ question: undefined, answer: 'The answer.' }]);
      expect(two!.exchanges).toStrictEqual([
        { question: undefined, answer: 'The answer.' },
        {
          question: 'and then?',
          answer: 'More.',
          sources: [{ url: 'https://example.com/a', title: 'A' }],
        },
      ]);
      expect(two!.id).toBe(one!.id);
      expect(two!.createdAt).toBe(one!.createdAt);
      expect(one).toMatchObject({ mode: 'explain', highlight: 'needle' });
      expect(one!.ctx).toBe(CTX);
      expect(await listThreads('conv-test')).toHaveLength(1);
    });

    it('not when the popover closes before the answer has ended', async () => {
      const save = vi.spyOn(chatHistory, 'save');
      const ui = await explain();
      const port = await stream.port();
      await port.emit({ type: 'delta', text: 'Partial' });

      await ui.unmount();
      await frames();

      expect(port.aborted()).toBe(true);
      expect(save).not.toHaveBeenCalled();
      expect(await listThreads('conv-test')).toEqual([]);
    });

    it('not when the stream fails, and not for an answer without text', async () => {
      const save = vi.spyOn(chatHistory, 'save');
      await explain();
      const failed = await stream.port();
      await failed.emit({ type: 'delta', text: 'Partial' });
      await failed.emit({ type: 'error', error: { kind: 'server', message: 'overloaded' } });
      await unmountAll();

      await explain();
      const empty = await stream.port(2);
      await empty.emit({ type: 'done' });
      await frames();

      expect(save).not.toHaveBeenCalled();
      expect(await listThreads('conv-test')).toEqual([]);
    });
  });

  describe('a popover that closes as its answer ends', () => {
    /**
     * The last message of the stream and the close in one tick: between the two the popover
     * neither renders nor runs an effect.
     */
    const endAndClose = (port: FakePort, ui: Mounted) =>
      act(() => {
        port.deliver({ type: 'done' });
        ui.unmountNow(); // what App does on close
      });

    it('saves the thread once when the first answer ends', async () => {
      const save = vi.spyOn(chatHistory, 'save');
      const ui = await mountLight(
        h(Popover, {
          surface: fakeSurface(),
          mode: 'explain',
          ctx: CTX,
          rect: RECT,
          onClose: () => {},
        }),
      );
      const port = await stream.port();
      await port.emit({ type: 'delta', text: 'The answer.' });

      await endAndClose(port, ui);

      expect(save).toHaveBeenCalledTimes(1);
      await vi.waitFor(async () =>
        expect(await listThreads('conv-test')).toMatchObject([
          { mode: 'explain', highlight: 'needle', exchanges: [{ answer: 'The answer.' }] },
        ]),
      );
    });

    it('saves the thread once more when a follow-up ends', async () => {
      const save = vi.spyOn(chatHistory, 'save');
      const ui = await mountLight(
        h(Popover, {
          surface: fakeSurface(),
          mode: 'explain',
          ctx: CTX,
          rect: RECT,
          onClose: () => {},
        }),
      );
      const first = await stream.port();
      await first.emit({ type: 'delta', text: 'The answer.' });
      await first.emit({ type: 'done' });
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      const followUp = ui.query<HTMLInputElement>('input.st-question')!;
      followUp.value = 'and then?';
      await pressKey(followUp, 'Enter');
      const second = await stream.port(2);
      await second.emit({ type: 'delta', text: 'More.' });

      await endAndClose(second, ui);

      expect(save).toHaveBeenCalledTimes(2);
      // One thread, saved again with the second exchange: not a second thread.
      await vi.waitFor(async () =>
        expect(await listThreads('conv-test')).toMatchObject([
          { exchanges: [{ answer: 'The answer.' }, { question: 'and then?', answer: 'More.' }] },
        ]),
      );
    });
  });
});

describe('Popover: a surface that needs time to prepare a request', () => {
  let stream: ReturnType<typeof installFakeStream>;

  beforeEach(() => {
    stream = installFakeStream();
  });

  afterEach(async () => {
    await unmountAll();
    stream.restore();
    vi.restoreAllMocks();
  });

  /** A surface whose request is ready only when `finish` is called, and that can speak meanwhile. */
  function slowSurface() {
    let say: (text: string | null) => void = () => {};
    let finish!: () => void;
    const unsubscribe = vi.fn();
    const surface = fakeSurface({
      history: undefined,
      buildRequest: vi.fn<Surface['buildRequest']>(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({ system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 256 });
          }),
      ),
      onPreparing: vi.fn((listener: (text: string | null) => void) => {
        say = listener;
        return unsubscribe;
      }),
    });
    return {
      surface,
      say: (text: string | null) => say(text),
      finish: () => finish(),
      unsubscribe,
    };
  }
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await act(async () => {});
  };

  it('shows what the surface says next to the waiting dots, until the request is ready', async () => {
    const { surface, say, finish, unsubscribe } = slowSurface();
    const ui = await mountLight(
      h(Popover, { surface, mode: 'explain', ctx: CTX, rect: RECT, onClose: () => {} }),
    );
    await settled();
    expect(ui.query('.st-pending')).not.toBeNull();
    expect(ui.query('.st-preparing')).toBeNull();
    const waiting = ui.query('.st-pending')?.getAttribute('aria-label');

    await act(() => say('Reading the document… 312 of 756'));
    expect(ui.query('.st-preparing')?.textContent).toBe('Reading the document… 312 of 756');
    expect(ui.query('.st-pending')?.getAttribute('aria-label')).toBe(
      'Reading the document… 312 of 756',
    );
    await act(() => say('Reading the document… 600 of 756'));
    expect(ui.query('.st-preparing')?.textContent).toBe('Reading the document… 600 of 756');
    await act(() => say(null));
    expect(ui.query('.st-preparing')).toBeNull();
    expect(ui.query('.st-pending')?.getAttribute('aria-label')).toBe(waiting);

    await act(() => say('Reading the document… 755 of 756'));
    await act(async () => finish());
    await settled();
    // The request went out: nothing of the preparation is left, and the surface is let go.
    expect(ui.query('.st-preparing')).toBeNull();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    const port = await stream.port();
    await port.emit({ type: 'delta', text: 'Answer.' });
    expect(ui.query('.st-answer')?.textContent).toBe('Answer.');
  });

  it('a surface that says nothing shows only the dots, as on claude.ai', async () => {
    const surface = fakeSurface();
    const ui = await mountLight(
      h(Popover, { surface, mode: 'explain', ctx: CTX, rect: RECT, onClose: () => {} }),
    );
    expect('onPreparing' in surface).toBe(false);
    expect(ui.query('.st-preparing')).toBeNull();
  });
});
