// @vitest-environment happy-dom
// The popover on the reader's own history (IndexedDB, document-history.ts): a thread is in the
// database once its answer has ended, also when the popover closed in that very tick.
import 'fake-indexeddb/auto';
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RECT,
  installFakeStream,
  mountLight,
  pressKey,
  unmountAll,
  type FakePort,
  type Mounted,
} from '../../tests/ui-harness';
import { clearAllDocThreads, listDocThreads } from '../lib/reader/db';
import { createDocumentHistory, type DocumentThread } from '../lib/reader/document-history';
import type { DocumentContext } from '../lib/reader/selection';
import { Popover } from './Popover';
import type { Surface, SurfaceRequest } from './surface';

const DOC = 'd'.repeat(64);
const QUOTE = 'scaled dot-product attention';
const ctxOf = (page = 14): DocumentContext => ({
  kind: 'text',
  highlight: QUOTE,
  page,
  rects: [[72, 700, 300, 714]],
  docId: DOC,
});
const REQUEST: SurfaceRequest = {
  system: 'document system',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'the pages' }] }],
  maxTokens: 256,
};

/** A surface with the reader's real history; the request it builds is a fixed one. */
function readerSurface() {
  const history = createDocumentHistory();
  const surface: Surface<DocumentContext> = {
    adapter: { extract: () => null },
    buildRequest: () => REQUEST,
    historySourceId: () => DOC,
    history,
    inputGuard: false,
    readerButton: false,
  };
  return { surface, history };
}

describe('Popover on the reader history: a popover that closes as its answer ends', () => {
  let stream: ReturnType<typeof installFakeStream>;

  beforeEach(async () => {
    await clearAllDocThreads();
    stream = installFakeStream();
  });

  afterEach(async () => {
    await unmountAll();
    stream.restore();
    vi.restoreAllMocks();
  });

  /** The last message of the stream and the close in one tick: no render, no effect between. */
  const endAndClose = (port: FakePort, ui: Mounted) =>
    act(() => {
      port.deliver({ type: 'done' });
      ui.unmountNow();
    });

  it('a first answer is in the database, saved once, and its context counts as saved', async () => {
    const { surface, history } = readerSurface();
    const save = vi.spyOn(history, 'save');
    const ctx = ctxOf();
    const ui = await mountLight(
      h(Popover<DocumentContext>, { surface, mode: 'explain', ctx, rect: RECT, onClose: () => {} }),
    );
    const port = await stream.port();
    await port.emit({ type: 'delta', text: 'An answer.' });

    await endAndClose(port, ui);

    expect(save).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () =>
      expect(await listDocThreads(DOC)).toMatchObject([
        {
          page: 14,
          kind: 'text',
          quote: QUOTE,
          mode: 'explain',
          exchanges: [{ answer: 'An answer.' }],
        },
      ]),
    );
    // The reader draws the mark of a context it knows to be saved.
    expect(history.isSaved(ctx)).toBe(true);
  });

  it('a follow-up on a thread opened from its mark is saved once, to that thread', async () => {
    const { surface, history } = readerSurface();
    const ctx = ctxOf();
    const stored: DocumentThread = {
      id: 'thread-1',
      createdAt: 1000,
      updatedAt: 2000,
      mode: 'explain',
      highlight: QUOTE,
      ctx,
      exchanges: [{ answer: 'An answer.' }],
    };
    await history.save(stored);
    const save = vi.spyOn(history, 'save');
    const ui = await mountLight(
      h(Popover<DocumentContext>, { surface, savedThread: stored, rect: RECT, onClose: () => {} }),
    );
    const input = ui.query<HTMLInputElement>('.st-question')!;
    input.value = 'And why?';
    await pressKey(input, 'Enter');
    const port = await stream.port();
    await port.emit({ type: 'delta', text: 'Because.' });

    await endAndClose(port, ui);

    expect(save).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () =>
      expect(await listDocThreads(DOC)).toMatchObject([
        {
          id: 'thread-1',
          createdAt: 1000,
          exchanges: [{ answer: 'An answer.' }, { question: 'And why?', answer: 'Because.' }],
        },
      ]),
    );
  });
});
