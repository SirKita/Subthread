// What the shared popover needs from a place that keeps finished side threads. Generic over the
// surface's context type, so the popover never learns how a surface files its threads.
import type { Mode } from '../api/prompts';
import type { SideExchange } from '../context/budget';
import type { AnchorRect } from '../../ui/types';

/** A side thread as the popover hands it over to be saved, and gets it back to be reopened. */
export interface ThreadRecord<C> {
  id: string;
  createdAt: number;
  updatedAt: number;
  mode: Mode;
  /** The highlighted text, as the label of the thread in a list. */
  highlight: string;
  ctx: C;
  exchanges: SideExchange[];
}

export interface SurfaceHistory<C> {
  /** The list a thread about `ctx` belongs to, when the context itself says so. */
  sourceIdOf(ctx: C): string | undefined;
  /** Store or update a thread. Resolves false when it could not be stored; never rejects. */
  save(thread: ThreadRecord<C>): Promise<boolean>;
  /** The threads of one list, newest first. */
  list(sourceId: string): Promise<Array<ThreadRecord<C>>>;
  remove(sourceId: string, threadId: string): Promise<void>;
  clear(sourceId: string): Promise<void>;
  /** A short tag for a row of the list (the reader: the page number). Absent: no tag. */
  rowLabel?(thread: ThreadRecord<C>): string | undefined;
  /** The wording of the button that clears the list. Absent: the claude.ai one. */
  clearLabel?: string;
  /** What an empty list says. Absent: the claude.ai wording. */
  emptyLabel?: string;
  /**
   * Called when a saved thread is opened from the list: bring what it is about into view (the
   * reader scrolls to its mark). It may answer with where that now is on screen: the popover
   * then opens the thread anchored there, as it would after a click on the mark itself.
   * Without an answer the popover goes to the edge of the window.
   */
  reveal?(thread: ThreadRecord<C>): AnchorRect | void;
}
