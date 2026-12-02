// @vitest-environment happy-dom
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CTX,
  fakeSurface,
  installFakeStream,
  mountLight,
  unmountAll,
} from '../../tests/ui-harness';
import type { ExtractedContext } from '../lib/context/adapter';
import type { SurfaceHistory, ThreadRecord } from '../lib/history/surface-history';
import { Popover } from './Popover';
import type { AnchorRect } from './types';

// Opening a saved thread from the History list: a surface that shows where the thread belongs
// may say where that is on screen, and the popover then stands there.

const THREAD: ThreadRecord<ExtractedContext> = {
  id: 'thread-1',
  createdAt: 1000,
  updatedAt: 2000,
  mode: 'explain',
  highlight: CTX.highlight,
  ctx: CTX,
  exchanges: [{ answer: 'A saved answer.' }],
};
/** Where the mark of the thread is after the page scrolled to it. */
const MARK: AnchorRect = { top: 200, bottom: 214, left: 300, right: 314, width: 14, height: 14 };

function historyWith(reveal: SurfaceHistory<ExtractedContext>['reveal']) {
  return {
    sourceIdOf: () => 'source-1',
    save: vi.fn(async () => true),
    list: vi.fn(async () => [THREAD]),
    remove: vi.fn(async () => {}),
    clear: vi.fn(async () => {}),
    ...(reveal ? { reveal } : {}),
  } satisfies SurfaceHistory<ExtractedContext>;
}

describe('Popover: a thread opened from the History list', () => {
  let stream: ReturnType<typeof installFakeStream>;

  beforeEach(() => {
    stream = installFakeStream();
  });

  afterEach(async () => {
    await unmountAll();
    stream.restore();
  });

  const place = (element: HTMLElement | null) => ({
    left: element?.style.left ?? '',
    top: element?.style.top ?? '',
    right: element?.style.right ?? '',
    transform: element?.style.transform ?? '',
  });

  async function openFromHistory(reveal: SurfaceHistory<ExtractedContext>['reveal']) {
    const history = historyWith(reveal);
    const ui = await mountLight(
      h(Popover, {
        surface: fakeSurface({ history }),
        rect: null,
        initialView: 'history',
        onClose: () => {},
      }),
    );
    await vi.waitFor(() => {
      if (!ui.query('.st-history-row')) throw new Error('history not listed yet');
    });
    const atEdge = place(ui.query('.st-popover'));
    await act(() => ui.query<HTMLButtonElement>('.st-history-row')!.click());
    expect(ui.query('.st-answer')?.textContent).toBe('A saved answer.');
    return { ui, atEdge, opened: place(ui.query('.st-popover')) };
  }

  it('stands where the surface says the thread is, as after a click on its mark', async () => {
    const reveal = vi.fn(() => MARK);
    const { atEdge, opened } = await openFromHistory(reveal);
    expect(reveal).toHaveBeenCalledExactlyOnceWith(THREAD);
    // The list itself was at the edge of the window.
    expect(atEdge).toEqual({ left: '', top: '50%', right: '12px', transform: 'translateY(-50%)' });

    // A marker click opens the same thread with the marker's place as its anchor.
    const byMarker = await mountLight(
      h(Popover, {
        surface: fakeSurface({ history: historyWith(undefined) }),
        savedThread: THREAD,
        rect: MARK,
        onClose: () => {},
      }),
    );
    expect(opened).toEqual(place(byMarker.query('.st-popover')));
    expect(opened.left).toBe('300px');
    expect(opened.top).toBe('222px');
    expect(opened.right).toBe('');
  });

  it('goes to the edge of the window when the surface brings the thread into view but says no place', async () => {
    const reveal = vi.fn(() => undefined);
    const { opened } = await openFromHistory(reveal);
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(opened).toEqual({ left: '', top: '50%', right: '12px', transform: 'translateY(-50%)' });
  });

  it('goes to the edge of the window on a surface that reveals nothing (claude.ai)', async () => {
    const { opened } = await openFromHistory(undefined);
    expect(opened).toEqual({ left: '', top: '50%', right: '12px', transform: 'translateY(-50%)' });
  });
});
