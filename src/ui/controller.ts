// How the page that hosts the shared UI asks it to do something that does not start from a
// text selection. The reader uses it: a region drawn on a page has no DOM selection for the UI
// to find. The claude.ai content script passes no controller.
import type { ThreadRecord } from '../lib/history/surface-history';
import type { SurfaceContext } from './surface';
import type { AnchorRect } from './types';

export type UiCommand<C extends SurfaceContext> =
  | {
      /** Offer Explain / Ask for a context the page made itself, anchored at `rect`. */
      type: 'select';
      ctx: C;
      rect: AnchorRect;
    }
  | {
      /** Open a saved thread in the popover, anchored at `rect` (the mark that was clicked). */
      type: 'open-thread';
      thread: ThreadRecord<C>;
      rect: AnchorRect;
    };

export interface UiController<C extends SurfaceContext> {
  /** Hand a command to the mounted UI. Dropped when no UI is listening. */
  send(command: UiCommand<C>): void;
  /** The UI's side: receive commands. Returns an unsubscribe function. */
  subscribe(listener: (command: UiCommand<C>) => void): () => void;
}

export function createUiController<C extends SurfaceContext>(): UiController<C> {
  const listeners = new Set<(command: UiCommand<C>) => void>();
  return {
    send: (command) => listeners.forEach((listener) => listener(command)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
