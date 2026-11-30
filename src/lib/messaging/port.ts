import type { Source, Usage } from '../api/claude-client';
import { t } from '../i18n';
import { PORT_NAME } from './protocol';
import type { AskMessage, AskRequest, BackgroundToContent, ErrorMessage } from './protocol';

export interface StreamCallbacks {
  onDelta(text: string): void;
  /** A web search started (may fire more than once); text deltas resume afterwards. */
  onSearching?(): void;
  /** The API's token counters for the finished answer; fires right before onDone. */
  onUsage?(usage: Usage | undefined): void;
  onDone(sources: Source[]): void;
  onError(error: ErrorMessage['error']): void;
}

/**
 * Stream one answer over a dedicated runtime port (one port per request).
 * Returns an abort function; aborting cancels the request in the background.
 * After done/error/abort the port is closed and no further callbacks fire.
 */
export function streamAsk(request: AskRequest, callbacks: StreamCallbacks): () => void {
  const requestId = crypto.randomUUID();
  const port = chrome.runtime.connect({ name: PORT_NAME });
  let settled = false;

  port.onMessage.addListener((raw) => {
    const msg = raw as BackgroundToContent;
    if (settled || msg.requestId !== requestId) return;
    if (msg.type === 'delta') {
      callbacks.onDelta(msg.text);
    } else if (msg.type === 'searching') {
      callbacks.onSearching?.();
    } else if (msg.type === 'done') {
      settled = true;
      port.disconnect();
      callbacks.onUsage?.(msg.usage);
      callbacks.onDone(msg.sources ?? []);
    } else {
      settled = true;
      port.disconnect();
      callbacks.onError(msg.error);
    }
  });

  // Fires when the background side goes away (not on our own disconnect()).
  port.onDisconnect.addListener(() => {
    if (settled) return;
    settled = true;
    callbacks.onError({ kind: 'network', message: t('errorLostConnection') });
  });

  const ask: AskMessage = { type: 'ask', requestId, ...request };
  port.postMessage(ask);

  return () => {
    if (settled) return;
    settled = true;
    try {
      port.postMessage({ type: 'abort', requestId });
      port.disconnect();
    } catch {
      // port already gone — background aborts via its own onDisconnect
    }
  };
}
