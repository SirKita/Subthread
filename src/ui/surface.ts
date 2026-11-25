import type { Mode } from '../lib/api/prompts';
import type { ConversationAdapter, ExtractedContext } from '../lib/context/adapter';
import type { SideExchange } from '../lib/context/budget';
import type { AskRequest, ExtensionConfig } from '../lib/messaging/protocol';

/**
 * Everything the shared UI (App, Popover) needs to know about the page it runs on. The
 * entrypoint builds one and passes it down, so the UI imports no page-specific module:
 * claude.ai supplies its DOM adapter and chat prompts, another surface supplies its own.
 */
export interface Surface {
  /** Turns the page's current selection into context; null when the selection is not usable. */
  adapter: ConversationAdapter;
  /**
   * Builds the request for one answer. `question` is undefined for Explain; `sideThread` holds
   * the exchanges already completed in this popover (empty for the first one).
   */
  buildRequest(
    ctx: ExtractedContext,
    mode: Mode,
    question: string | undefined,
    config: ExtensionConfig,
    sideThread: SideExchange[],
  ): AskRequest;
  /**
   * Id of the history list the current view belongs to (on claude.ai: the conversation id), or
   * undefined when there is none. Read at render time, so it follows in-page navigation.
   */
  historySourceId(): string | undefined;
  /**
   * True when the page redirects keyboard input and the window-capture input guard must own
   * Enter and Escape (claude.ai). False: the popover handles both on its own elements.
   */
  inputGuard: boolean;
}
