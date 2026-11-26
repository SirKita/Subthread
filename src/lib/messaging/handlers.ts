import { streamMessage } from '../api/claude-client';
import { toApiError } from '../api/errors';
import { t } from '../i18n';
import { getSettings, isReaderTheme, setSettings } from '../storage/settings';
import type {
  AskMessage,
  BackgroundToContent,
  ExtensionConfig,
  TestConnectionResponse,
} from './protocol';

/** Stream an answer for an "ask" message, forwarding deltas via `post`. */
export async function handleAsk(
  msg: AskMessage,
  post: (out: BackgroundToContent) => void,
  inFlight: Map<string, AbortController>,
): Promise<void> {
  const controller = new AbortController();
  inFlight.set(msg.requestId, controller);
  try {
    const settings = await getSettings();
    if (!settings.apiKey) {
      post({
        type: 'error',
        requestId: msg.requestId,
        error: { kind: 'auth', message: t('errorNoApiKey') },
      });
      return;
    }
    const stream = streamMessage({
      apiKey: settings.apiKey,
      model: settings.model,
      system: msg.system,
      messages: msg.messages,
      maxTokens: msg.maxTokens,
      webSearch: settings.webSearch,
      signal: controller.signal,
    });
    for await (const event of stream) {
      if (event.type === 'text') {
        post({ type: 'delta', requestId: msg.requestId, text: event.text });
      } else if (event.type === 'searching') {
        post({ type: 'searching', requestId: msg.requestId });
      } else {
        post({
          type: 'done',
          requestId: msg.requestId,
          usage: event.usage,
          sources: event.sources,
        });
      }
    }
  } catch (err) {
    const apiError = toApiError(err);
    post({
      type: 'error',
      requestId: msg.requestId,
      error: { kind: apiError.kind, message: apiError.message, status: apiError.status },
    });
  } finally {
    inFlight.delete(msg.requestId);
  }
}

/**
 * Return the non-secret settings the content script and the reader page need. Never includes
 * the API key: `hasApiKey` only says whether one is stored.
 */
export async function handleGetConfig(): Promise<ExtensionConfig> {
  const settings = await getSettings();
  return {
    model: settings.model,
    maxContextTokens: settings.maxContextTokens,
    webSearch: settings.webSearch,
    readerTheme: isReaderTheme(settings.readerTheme) ? settings.readerTheme : 'system',
    hasApiKey: settings.apiKey.trim() !== '',
  };
}

/** Store the reader theme chosen on the reader page. Anything but a known theme is ignored. */
export async function handleSetReaderTheme(theme: unknown): Promise<void> {
  if (isReaderTheme(theme)) await setSettings({ readerTheme: theme });
}

/** Run the options-page "Test connection" round trip against the API. */
export async function handleTestConnection(): Promise<TestConnectionResponse> {
  try {
    const settings = await getSettings();
    if (!settings.apiKey) {
      return {
        ok: false,
        error: { kind: 'auth', message: t('errorNoApiKey') },
      };
    }
    let sample = '';
    // Deliberately no webSearch here: a connection test must never spend a search.
    const stream = streamMessage({
      apiKey: settings.apiKey,
      model: settings.model,
      system: '',
      messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
      maxTokens: 10,
    });
    for await (const event of stream) {
      if (event.type === 'text') sample += event.text;
    }
    return { ok: true, model: settings.model, sample: sample.trim() };
  } catch (err) {
    const apiError = toApiError(err);
    return {
      ok: false,
      error: { kind: apiError.kind, message: apiError.message, status: apiError.status },
    };
  }
}
