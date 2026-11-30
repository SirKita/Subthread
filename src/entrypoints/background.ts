import { defineBackground } from 'wxt/utils/define-background';
import {
  handleActionClick,
  handleAsk,
  handleGetConfig,
  handleSetReaderTheme,
  handleTestConnection,
  openReader,
} from '../lib/messaging/handlers';
import { PORT_NAME } from '../lib/messaging/protocol';
import type { BackgroundToContent, ContentToBackground } from '../lib/messaging/protocol';

export default defineBackground(() => {
  // Toolbar icon: history in a claude.ai tab, the PDF reader in a new tab anywhere else.
  chrome.action.onClicked.addListener((tab) => void handleActionClick(tab));

  // Streaming channel: one port per content-script page, many requests per port.
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== PORT_NAME) return;

    const inFlight = new Map<string, AbortController>();
    const post = (out: BackgroundToContent): void => {
      try {
        port.postMessage(out);
      } catch {
        // Port closed mid-stream; the abort below cleans up the request.
      }
    };

    port.onMessage.addListener((raw) => {
      const msg = raw as ContentToBackground;
      if (msg.type === 'ask') {
        void handleAsk(msg, post, inFlight);
      } else if (msg.type === 'abort') {
        inFlight.get(msg.requestId)?.abort();
      }
    });

    port.onDisconnect.addListener(() => {
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
    });
  });

  // One-shot messages (options page, content script, reader page).
  chrome.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
    const msg = raw as { type?: string; theme?: unknown };
    if (msg?.type === 'test-connection') {
      void handleTestConnection().then(sendResponse);
      return true; // keep the channel open for the async response
    }
    if (msg?.type === 'get-config') {
      void handleGetConfig().then(sendResponse);
      return true;
    }
    if (msg?.type === 'open-options') {
      void chrome.runtime.openOptionsPage();
    }
    if (msg?.type === 'set-reader-theme') {
      void handleSetReaderTheme(msg.theme);
    }
    if (msg?.type === 'open-reader') {
      void openReader();
    }
    return undefined;
  });
});
