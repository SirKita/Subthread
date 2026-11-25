import { t } from '../i18n';
import { ApiError, apiErrorFromResponse, toApiError } from './errors';
import { parseSse } from './sse';

/**
 * One part of a message's content. `cache_control` marks the end of a cacheable prefix. There
 * is no document block on purpose: we send extracted text and images, never PDF files.
 */
export type Block =
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
  | {
      type: 'image';
      source: {
        type: 'base64';
        media_type: 'image/png' | 'image/jpeg' | 'image/webp';
        data: string;
      };
      cache_control?: { type: 'ephemeral' };
    };

/** A plain string (serialized exactly as before blocks existed) or a list of blocks. */
export type MessageContent = string | Block[];

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: MessageContent;
}

/** Token counts for one answer. The cache fields are present only when the API reports them. */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

export interface StreamParams {
  apiKey: string;
  model: string;
  system: string;
  /** Passed into the request body as given: string content and blocks are never rewritten. */
  messages: ChatMessage[];
  maxTokens: number;
  /** Offer the server-side web search tool (at most WEB_SEARCH_MAX_USES searches per answer). */
  webSearch?: boolean;
  signal?: AbortSignal;
}

/** A web page the answer cited. Collected from citations, unique by URL, in first-seen order. */
export interface Source {
  url: string;
  title: string;
}

export type StreamEvent =
  | { type: 'text'; text: string }
  /** The model started a web search (may repeat within one answer). */
  | { type: 'searching' }
  | { type: 'done'; usage?: Usage; sources: Source[] };

const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

export const WEB_SEARCH_MAX_USES = 3;

/**
 * The server-side web search tool (docs: agents-and-tools/tool-use/web-search-tool). Three
 * versions are current; the basic one is deliberate: web_search_20260209 and _20260318 add
 * dynamic filtering, which routes each search through code execution (extra latency, requires
 * programmatic tool calling on the model, not ZDR-eligible). A side answer wants the direct,
 * fastest path. Equivalent alternative if the newest version string is ever required:
 * { type: 'web_search_20260318', name: 'web_search', max_uses, allowed_callers: ['direct'] }.
 */
export const WEB_SEARCH_TOOL = {
  type: 'web_search_20250305',
  name: 'web_search',
  max_uses: WEB_SEARCH_MAX_USES,
} as const;

interface ApiUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

interface MessagesApiSsePayload {
  type?: string;
  message?: { usage?: ApiUsage };
  content_block?: { type?: string; name?: string; citations?: unknown };
  delta?: { type?: string; text?: string; citation?: unknown; stop_reason?: string };
  usage?: ApiUsage;
  error?: { type?: string; message?: string };
}

/**
 * Stream one message from the Anthropic Messages API.
 * Yields "text" for each text delta, "searching" when a server tool call starts, and a final
 * "done" with usage (including prompt-cache counters when the API reports them) and the cited
 * sources. Stream events this code does not know are ignored
 * (the API adds event, block and delta types over time); a web search error result (for
 * example max_uses_exceeded) is just another ignored block, and the text that follows is the
 * answer. Throws ApiError on HTTP/network errors; an abort ends iteration silently.
 */
export async function* streamMessage(
  params: StreamParams,
): AsyncGenerator<StreamEvent, void, undefined> {
  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    max_tokens: params.maxTokens,
    stream: true,
    // Side answers should be fast and cheap. No temperature/top_p/top_k and no
    // thinking field — current models reject the former and default the latter.
    output_config: { effort: 'low' },
  };
  if (params.system) body.system = params.system;
  if (params.webSearch) body.tools = [WEB_SEARCH_TOOL];

  let response: Response;
  try {
    response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'x-api-key': params.apiKey,
        'anthropic-version': API_VERSION,
        'content-type': 'application/json',
        // Required because the service worker sends a chrome-extension:// Origin, which the
        // API treats as a browser request. Safe here: BYOK — the user's own key, stored only
        // in chrome.storage.local and sent only to api.anthropic.com.
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(body),
      signal: params.signal,
    });
  } catch (err) {
    if (isAbortError(err)) return;
    throw new ApiError('network', err instanceof Error ? err.message : t('errorNetwork'));
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw apiErrorFromResponse(response.status, text);
  }
  if (!response.body) {
    throw new ApiError('unknown', t('errorNoBody'));
  }

  let usage: Usage | undefined;
  const sources = new Map<string, Source>();
  const addSource = (citation: unknown): void => {
    const source = sourceFromCitation(citation);
    if (source && !sources.has(source.url)) sources.set(source.url, source);
  };
  const done = (): StreamEvent => ({ type: 'done', usage, sources: [...sources.values()] });

  try {
    for await (const sseEvent of parseSse(response.body)) {
      let payload: MessagesApiSsePayload;
      try {
        payload = JSON.parse(sseEvent.data) as MessagesApiSsePayload;
      } catch {
        continue; // ignore non-JSON data (shouldn't happen on this API)
      }

      switch (payload.type) {
        case 'message_start':
          usage = withCacheUsage(
            {
              input_tokens: payload.message?.usage?.input_tokens ?? 0,
              output_tokens: payload.message?.usage?.output_tokens ?? 0,
            },
            payload.message?.usage,
          );
          break;
        case 'content_block_start': {
          const block = payload.content_block;
          if (block?.type === 'server_tool_use') {
            yield { type: 'searching' };
          } else if (block?.type === 'text' && Array.isArray(block.citations)) {
            for (const citation of block.citations) addSource(citation);
          }
          // web_search_tool_result (results, or an error object such as max_uses_exceeded),
          // thinking, and anything newer: nothing to display.
          break;
        }
        case 'content_block_delta': {
          const delta = payload.delta;
          if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
            yield { type: 'text', text: delta.text };
          } else if (delta?.type === 'citations_delta') {
            addSource(delta.citation);
          }
          // input_json_delta (the search query), thinking/signature deltas: ignored.
          break;
        }
        case 'message_delta':
          if (typeof payload.usage?.output_tokens === 'number') {
            usage = withCacheUsage(
              {
                ...usage,
                input_tokens: usage?.input_tokens ?? 0,
                output_tokens: payload.usage.output_tokens,
              },
              payload.usage,
            );
          }
          break;
        case 'message_stop':
          yield done();
          return;
        case 'error':
          throw new ApiError(
            payload.error?.type === 'overloaded_error' ? 'server' : 'unknown',
            payload.error?.message ?? t('errorStream'),
          );
        // ping / content_block_stop / unknown event types are intentionally ignored
      }
    }
    // The connection ended without message_stop: finish with whatever arrived.
    yield done();
  } catch (err) {
    if (isAbortError(err) || params.signal?.aborted) return;
    throw toApiError(err);
  } finally {
    // Stop the download if iteration ended before the stream was fully consumed.
    await response.body.cancel().catch(() => {});
  }
}

/**
 * Copy the prompt-cache counters the API reported onto `base`. A field the API did not send
 * (or sent as null) stays absent, so usage without caching keeps its two-field shape.
 */
function withCacheUsage(base: Usage, reported: ApiUsage | undefined): Usage {
  const next: Usage = { ...base };
  if (typeof reported?.cache_creation_input_tokens === 'number') {
    next.cache_creation_input_tokens = reported.cache_creation_input_tokens;
  }
  if (typeof reported?.cache_read_input_tokens === 'number') {
    next.cache_read_input_tokens = reported.cache_read_input_tokens;
  }
  return next;
}

/** A citation with a URL (web_search_result_location today) becomes a Source; anything else is skipped. */
function sourceFromCitation(citation: unknown): Source | undefined {
  if (!citation || typeof citation !== 'object') return undefined;
  const { url, title } = citation as { url?: unknown; title?: unknown };
  if (typeof url !== 'string' || url === '') return undefined;
  return { url, title: typeof title === 'string' ? title : '' };
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}
