import type { Usage } from '../lib/api/claude-client';
import type { Mode } from '../lib/api/prompts';
import type { ExtractedContext } from '../lib/context/adapter';
import type { SideExchange } from '../lib/context/budget';
import type { SurfaceHistory } from '../lib/history/surface-history';
import type { AskRequest, ExtensionConfig } from '../lib/messaging/protocol';

/** The least a surface's context must carry: the text the user highlighted. */
export interface SurfaceContext {
  highlight: string;
}

/** Turns the page's current selection into context; null when the selection is not usable. */
export interface SelectionAdapter<C extends SurfaceContext> {
  extract(selection: Selection): C | null;
}

/**
 * A request ready to stream. `notice` is one line the popover shows under the answer (for
 * example that less context was used than the user asked for); it is never sent anywhere.
 */
export type SurfaceRequest = AskRequest & { notice?: string };

/**
 * Everything the shared UI (App, Popover) needs to know about the page it runs on. The
 * entrypoint builds one and passes it down, so the UI imports no page-specific module:
 * claude.ai supplies its DOM adapter and chat prompts, the PDF reader supplies its own. `C` is
 * the surface's context type; the UI itself only ever reads `highlight` from it.
 */
export interface Surface<C extends SurfaceContext = ExtractedContext> {
  adapter: SelectionAdapter<C>;
  /**
   * Builds the request for one answer. `question` is undefined for Explain; `sideThread` holds
   * the exchanges already completed in this popover (empty for the first one). May be async
   * (the reader renders pages): the popover shows its waiting state until the promise settles
   * and its error state if it rejects.
   */
  buildRequest(
    ctx: C,
    mode: Mode,
    question: string | undefined,
    config: ExtensionConfig,
    sideThread: SideExchange[],
  ): SurfaceRequest | Promise<SurfaceRequest>;
  /**
   * Id of the history list the current view belongs to (on claude.ai: the conversation id), or
   * undefined when there is none. Read at render time, so it follows in-page navigation.
   */
  historySourceId(): string | undefined;
  /**
   * Where finished threads are kept. A surface without it has no history: the History button
   * is hidden, nothing is ever saved and the toolbar-icon message is not listened for.
   */
  history?: SurfaceHistory<C>;
  /**
   * Whether the toolbar icon may open the history view right now. Absent means always, as on
   * claude.ai. The reader says no while no document is open: there is nothing to list.
   */
  canOpenHistory?(): boolean;
  /**
   * True when the page redirects keyboard input and the window-capture input guard must own
   * Enter and Escape (claude.ai). False: the popover handles both on its own elements.
   */
  inputGuard: boolean;
  /**
   * Subscribe to the page moving under the UI (the reader scrolling or zooming). The selection
   * toolbar is anchored to where the selection was, so it is hidden when this fires. Returns
   * an unsubscribe function. Absent on a page where the toolbar may stay (claude.ai).
   */
  onViewChange?(listener: () => void): () => void;
  /**
   * Subscribe to what the surface has to say while it prepares a request (`buildRequest` is
   * still pending): one line the popover shows next to its waiting dots, or null for nothing.
   * The reader uses it while a large document is still being read. Returns an unsubscribe
   * function. Absent on a surface that builds its requests at once (claude.ai).
   */
  onPreparing?(listener: (text: string | null) => void): () => void;
  /** Called once per finished answer with the API's token counters, when the surface wants them. */
  onAnswer?(ctx: C, usage: Usage | undefined): void;
  /**
   * Told what the UI is about right now: the context the toolbar offers or the popover shows,
   * null when neither is open. The reader keeps that selection drawn on the page meanwhile.
   */
  onActiveContext?(ctx: C | null): void;
  /**
   * False hides the popover's "PDF reader" button: on the reader page itself it would only
   * open a second reader. Absent means shown, as on claude.ai.
   */
  readerButton?: boolean;
}
