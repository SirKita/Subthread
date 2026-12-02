// Mounts the shared UI (toolbar and popover) on a page of the extension itself, such as the PDF
// reader. The claude.ai content script gets its shadow root from WXT; a page of ours needs none
// of that isolation machinery, only the same host tag (dom.ts keys off it) and the same
// stylesheet in a plain shadow root.
import { h, render } from 'preact';
import { App } from './App';
import { createUiController } from './controller';
import { HOST_TAG } from './dom';
import styles from './styles.css?inline';
import type { ThreadRecord } from '../lib/history/surface-history';
import type { Surface, SurfaceContext } from './surface';
import type { AnchorRect } from './types';

/** A theme to force on the UI; null lets it follow the OS, as on claude.ai. */
export type ForcedTheme = 'light' | 'dark' | null;

export interface MountedUi<C extends SurfaceContext = SurfaceContext> {
  host: HTMLElement;
  /**
   * Offer Explain / Ask for a context the page made itself (a region drawn on a PDF page),
   * with the toolbar anchored at `rect`, as if `ctx` had just been selected there.
   */
  select(ctx: C, rect: AnchorRect): void;
  /** Open a saved thread in the popover, anchored at `rect` (the mark that was clicked). */
  openThread(thread: ThreadRecord<C>, rect: AnchorRect): void;
  /** Whether the toolbar or a popover is on screen right now. */
  isOpen(): boolean;
  /** Force light or dark (the reader's own theme), or pass null to follow the OS. */
  setTheme(theme: ForcedTheme): void;
  /**
   * Close the toolbar and any popover, aborting an answer in flight. For when what they refer
   * to is gone (the reader opened another document).
   */
  reset(): void;
  unmount(): void;
}

export function mountUi<C extends SurfaceContext>(
  surface: Surface<C>,
  options: { theme?: ForcedTheme; parent?: HTMLElement } = {},
): MountedUi<C> {
  const host = document.createElement(HOST_TAG);
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = styles;
  const container = document.createElement('div');
  shadow.append(style, container);

  const setTheme = (theme: ForcedTheme): void => {
    if (theme) host.setAttribute('data-theme', theme);
    else host.removeAttribute('data-theme');
  };
  setTheme(options.theme ?? null);

  (options.parent ?? document.body).appendChild(host);
  // A new key makes Preact discard the old App and its state, and mount a fresh one.
  let generation = 0;
  const controller = createUiController<C>();
  const draw = (): void => render(h(App<C>, { surface, controller, key: generation }), container);
  draw();

  return {
    host,
    select: (ctx, rect) => controller.send({ type: 'select', ctx, rect }),
    openThread: (thread, rect) => controller.send({ type: 'open-thread', thread, rect }),
    isOpen: () => shadow.querySelector('.st-popover, .st-toolbar') !== null,
    setTheme,
    reset() {
      generation++;
      draw();
    },
    unmount() {
      render(null, container);
      host.remove();
    },
  };
}
