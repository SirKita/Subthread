import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WEB_SEARCH_TOOL } from '../api/claude-client';
import { getSettings, setSettings } from '../storage/settings';
import {
  handleActionClick,
  handleAsk,
  handleGetConfig,
  handleSetReaderTheme,
  handleTestConnection,
  openReader,
  READER_PAGE,
} from './handlers';
import type { AskMessage, BackgroundToContent } from './protocol';

const encoder = new TextEncoder();

function sseBody(events: Array<Record<string, unknown>>): ReadableStream<Uint8Array> {
  const text = events
    .map((data) => `event: ${String(data.type)}\ndata: ${JSON.stringify(data)}\n\n`)
    .join('');
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

const TEXT_ONLY = [
  { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
  { type: 'message_stop' },
];

const WITH_SEARCH = [
  { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } },
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search' },
  },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Found.' } },
  {
    type: 'content_block_delta',
    index: 1,
    delta: {
      type: 'citations_delta',
      citation: {
        type: 'web_search_result_location',
        url: 'https://example.com/page',
        title: 'Example page',
        encrypted_index: 'abc',
        cited_text: 'Found.',
      },
    },
  },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
  { type: 'message_stop' },
];

function stubFetch(events: Array<Record<string, unknown>>) {
  const fetchMock = vi.fn(async () => new Response(sseBody(events), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

const ASK: AskMessage = {
  type: 'ask',
  requestId: 'req-1',
  system: 'sys',
  messages: [{ role: 'user', content: 'What is new?' }],
  maxTokens: 256,
};

async function runAsk(): Promise<BackgroundToContent[]> {
  const posted: BackgroundToContent[] = [];
  await handleAsk(ASK, (out) => posted.push(out), new Map());
  return posted;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('handleAsk', () => {
  it('offers the web search tool when the setting is on and relays searching + sources', async () => {
    await setSettings({ apiKey: 'sk-ant-test', webSearch: true });
    const fetchMock = stubFetch(WITH_SEARCH);

    const posted = await runAsk();

    expect(requestBody(fetchMock).tools).toEqual([WEB_SEARCH_TOOL]);
    expect(posted).toEqual([
      { type: 'searching', requestId: 'req-1' },
      { type: 'delta', requestId: 'req-1', text: 'Found.' },
      {
        type: 'done',
        requestId: 'req-1',
        usage: { input_tokens: 5, output_tokens: 3 },
        sources: [{ url: 'https://example.com/page', title: 'Example page' }],
      },
    ]);
  });

  it('sends no tools when web search is off', async () => {
    await setSettings({ apiKey: 'sk-ant-test', webSearch: false });
    const fetchMock = stubFetch(TEXT_ONLY);

    const posted = await runAsk();

    expect(requestBody(fetchMock)).not.toHaveProperty('tools');
    expect(posted.at(-1)).toEqual({
      type: 'done',
      requestId: 'req-1',
      usage: { input_tokens: 5, output_tokens: 2 },
      sources: [],
    });
  });

  it('forwards content blocks to the API unchanged', async () => {
    await setSettings({ apiKey: 'sk-ant-test', webSearch: false });
    const fetchMock = stubFetch(TEXT_ONLY);
    const messages: AskMessage['messages'] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Context', cache_control: { type: 'ephemeral' } },
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
          },
          { type: 'text', text: 'Question' },
        ],
      },
    ];

    await handleAsk({ ...ASK, messages }, () => {}, new Map());

    expect(requestBody(fetchMock).messages).toEqual(messages);
  });

  it('relays cache usage on done', async () => {
    await setSettings({ apiKey: 'sk-ant-test', webSearch: false });
    stubFetch([
      {
        type: 'message_start',
        message: {
          usage: {
            input_tokens: 5,
            output_tokens: 1,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 2048,
          },
        },
      },
      ...TEXT_ONLY.slice(1),
    ]);

    const posted = await runAsk();

    expect(posted.at(-1)).toEqual({
      type: 'done',
      requestId: 'req-1',
      usage: {
        input_tokens: 5,
        output_tokens: 2,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 2048,
      },
      sources: [],
    });
  });

  it('reports a missing key without calling the API', async () => {
    const fetchMock = stubFetch(TEXT_ONLY);
    const posted = await runAsk();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(posted).toEqual([
      { type: 'error', requestId: 'req-1', error: { kind: 'auth', message: expect.any(String) } },
    ]);
  });
});

describe('handleTestConnection', () => {
  it('never includes the web search tool, even when the setting is on', async () => {
    await setSettings({ apiKey: 'sk-ant-test', webSearch: true });
    const fetchMock = stubFetch(TEXT_ONLY);

    const result = await handleTestConnection();

    expect(result).toEqual({ ok: true, model: 'claude-haiku-5-5', sample: 'OK' });
    expect(requestBody(fetchMock)).not.toHaveProperty('tools');
  });
});

describe('handleGetConfig', () => {
  it('returns non-secret settings only', async () => {
    await setSettings({ apiKey: 'sk-ant-secret', maxContextTokens: 4000, webSearch: false });
    const config = await handleGetConfig();
    expect(config).toEqual({
      model: 'claude-haiku-5-5',
      maxContextTokens: 4000,
      webSearch: false,
      readerTheme: 'system',
      readerContext: 2,
      hasApiKey: true,
    });
    expect(JSON.stringify(config)).not.toContain('sk-ant');
  });

  it('reports hasApiKey false when no key, or only whitespace, is stored', async () => {
    expect((await handleGetConfig()).hasApiKey).toBe(false);
    await setSettings({ apiKey: '   ' });
    expect((await handleGetConfig()).hasApiKey).toBe(false);
  });

  it('carries the reader theme, and falls back to system for a damaged value', async () => {
    await setSettings({ readerTheme: 'dark' });
    expect((await handleGetConfig()).readerTheme).toBe('dark');
    await setSettings({ readerTheme: 'neon' as never });
    expect((await handleGetConfig()).readerTheme).toBe('system');
  });
});

describe('handleGetConfig: reader context', () => {
  it('carries the stored stop index', async () => {
    await setSettings({ readerContext: 5 });
    expect((await handleGetConfig()).readerContext).toBe(5);
    await setSettings({ readerContext: 0 });
    expect((await handleGetConfig()).readerContext).toBe(0);
  });

  it('falls back to five pages for a damaged value', async () => {
    await setSettings({ readerContext: 99 });
    expect((await handleGetConfig()).readerContext).toBe(2);
    await setSettings({ readerContext: 'all' as never });
    expect((await handleGetConfig()).readerContext).toBe(2);
  });
});

describe('toolbar icon and the PDF reader', () => {
  const READER_URL = `chrome-extension://test-id/${READER_PAGE}`;
  type TabsFake = {
    create: ReturnType<typeof vi.fn>;
    sendMessage: ReturnType<typeof vi.fn>;
  };
  const fake = chrome as unknown as { tabs?: TabsFake; runtime: { getURL?: unknown } };
  let tabs: TabsFake;

  beforeEach(() => {
    tabs = { create: vi.fn(async () => ({})), sendMessage: vi.fn(async () => undefined) };
    fake.tabs = tabs;
    fake.runtime.getURL = (path: string) => `chrome-extension://test-id/${path}`;
  });

  afterEach(() => {
    delete fake.tabs;
    delete fake.runtime.getURL;
  });

  it('openReader opens the reader page of this extension in a new tab', async () => {
    await openReader();
    expect(tabs.create).toHaveBeenCalledExactlyOnceWith({ url: READER_URL });
  });

  it('on a claude.ai tab the icon opens history there and no reader tab', async () => {
    await handleActionClick({ id: 7 });
    expect(tabs.sendMessage).toHaveBeenCalledExactlyOnceWith(7, { type: 'open-history' });
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it('on any other tab, where nothing receives the message, the icon opens the reader', async () => {
    tabs.sendMessage.mockRejectedValue(
      new Error('Could not establish connection. Receiving end does not exist.'),
    );
    await handleActionClick({ id: 8 });
    expect(tabs.create).toHaveBeenCalledExactlyOnceWith({ url: READER_URL });
  });

  it('on a reader tab the icon asks that page for its history and opens no second reader', async () => {
    await handleActionClick({ id: 11, url: READER_URL + '#doc=' + 'a'.repeat(64) });
    expect(tabs.sendMessage).toHaveBeenCalledExactlyOnceWith(11, { type: 'open-history' });
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it('a reader tab whose page does not listen yet still gets no second reader', async () => {
    tabs.sendMessage.mockRejectedValue(new Error('Receiving end does not exist.'));
    await handleActionClick({ id: 12, url: READER_URL });
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it('another page of the extension is not a reader tab', async () => {
    tabs.sendMessage.mockRejectedValue(new Error('Receiving end does not exist.'));
    await handleActionClick({ id: 13, url: READER_URL.replace('reader.html', 'options.html') });
    expect(tabs.create).toHaveBeenCalledExactlyOnceWith({ url: READER_URL });
  });

  it('without a tab id the icon opens the reader', async () => {
    await handleActionClick({});
    expect(tabs.sendMessage).not.toHaveBeenCalled();
    expect(tabs.create).toHaveBeenCalledExactlyOnceWith({ url: READER_URL });
  });

  it('never opens the options page any more', async () => {
    const openOptionsPage = vi.fn();
    (chrome.runtime as unknown as { openOptionsPage: unknown }).openOptionsPage = openOptionsPage;
    tabs.sendMessage.mockRejectedValue(new Error('no receiver'));
    await handleActionClick({ id: 9 });
    expect(openOptionsPage).not.toHaveBeenCalled();
  });
});

describe('handleSetReaderTheme', () => {
  it('stores a valid theme without touching the key', async () => {
    await setSettings({ apiKey: 'sk-ant-secret' });
    await handleSetReaderTheme('light');
    expect(await getSettings()).toMatchObject({ readerTheme: 'light', apiKey: 'sk-ant-secret' });
  });

  it('ignores anything that is not a theme', async () => {
    await handleSetReaderTheme('dark');
    for (const bad of ['neon', '', null, undefined, 3, { theme: 'light' }]) {
      await handleSetReaderTheme(bad);
    }
    expect((await getSettings()).readerTheme).toBe('dark');
  });
});
