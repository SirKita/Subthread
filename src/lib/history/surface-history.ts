// What the shared popover needs from a place that keeps finished side threads. Generic over the
// surface's context type, so the popover never learns how a surface files its threads.
import type { Mode } from '../api/prompts';
import type { SideExchange } from '../context/budget';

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
}
