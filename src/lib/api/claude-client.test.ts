import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  streamMessage,
  type Block,
  type ChatMessage,
  type StreamEvent,
  type StreamParams,
} from './claude-client';
import { ApiError } from './errors';

const encoder = new TextEncoder();

function sseBody(events: Array<{ event: string; data: unknown }>): ReadableStream<Uint8Array> {
  const text = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

const happyEvents = [
  {
    event: 'message_start',
    data: { type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 1 } } },
  },
  {
    event: 'content_block_start',
    data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  },
  {
    event: 'content_block_delta',
    data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } },
  },
  {
    event: 'content_block_delta',
    data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } },
  },
  { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
  {
    event: 'message_delta',
    data: {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 5 },
    },
  },
  { event: 'message_stop', data: { type: 'message_stop' } },
];

function baseParams(): StreamParams {
  return {
    apiKey: 'sk-ant-test',
    model: 'claude-haiku-5-5',
    system: 'You are a test.',
    messages: [{ role: 'user', content: 'Say hello.' }],
    maxTokens: 64,
  };
}

async function collect(params: StreamParams = baseParams()): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of streamMessage(params)) events.push(event);
  return events;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('streamMessage', () => {
  it('sends the expected headers and body shape', async () => {
    const fetchMock = vi.fn(async () => new Response(sseBody(happyEvents), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await collect();

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'x-api-key': 'sk-ant-test',
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
      'anthropic-dangerous-direct-browser-access': 'true',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'claude-haiku-5-5',
      system: 'You are a test.',
      messages: [{ role: 'user', content: 'Say hello.' }],
      max_tokens: 64,
      stream: true,
      output_config: { effort: 'low' },
    });
  });

  it('yields text deltas in order, then done with usage', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(sseBody(happyEvents), { status: 200 })),
    );

    const events = await collect();
    expect(events).toEqual([
      { type: 'text', text: 'Hel' },
      { type: 'text', text: 'lo' },
      { type: 'done', usage: { input_tokens: 12, output_tokens: 5 }, sources: [] },
    ]);
  });

  it('ignores thinking and signature deltas, yielding only text', async () => {
    const thinkingEvents = [
      {
        event: 'message_start',
        data: { type: 'message_start', message: { usage: { input_tokens: 20, output_tokens: 1 } } },
      },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'hmm…' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'signature_delta', signature: 'sig==' },
        },
      },
      { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
      {
        event: 'content_block_start',
        data: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: 'Answer.' },
        },
      },
      { event: 'content_block_stop', data: { type: 'content_block_stop', index: 1 } },
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: 11 },
        },
      },
      { event: 'message_stop', data: { type: 'message_stop' } },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(sseBody(thinkingEvents), { status: 200 })),
    );

    const events = await collect();
    expect(events).toEqual([
      { type: 'text', text: 'Answer.' },
      { type: 'done', usage: { input_tokens: 20, output_tokens: 11 }, sources: [] },
    ]);
  });

  it('maps 401 to an ApiError with kind "auth"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'invalid x-api-key' } }), {
            status: 401,
          }),
      ),
    );

    const error = await collect().then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).kind).toBe('auth');
    expect((error as ApiError).status).toBe(401);
    expect((error as ApiError).message).toBe('invalid x-api-key');
  });

  it('maps 429 to an ApiError with kind "rate_limit"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 }),
      ),
    );

    const error = await collect().then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).kind).toBe('rate_limit');
    expect((error as ApiError).status).toBe(429);
  });

  it('stops iteration when aborted mid-stream', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'event: content_block_delta\n' +
                'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}\n\n',
            ),
          );
          // Stream stays open until the request is aborted, like a real fetch.
          init?.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('The operation was aborted.', 'AbortError'));
          });
        },
      });
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    const received: string[] = [];
    for await (const event of streamMessage({ ...baseParams(), signal: controller.signal })) {
      if (event.type === 'text') {
        received.push(event.text);
        controller.abort();
      }
    }

    expect(received).toEqual(['Hel']); // no further events, no throw
  });
});

describe('streamMessage message content', () => {
  function stubOk(events: Array<{ event: string; data: unknown }> = happyEvents) {
    const fetchMock = vi.fn(async () => new Response(sseBody(events), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  function sentBody(fetchMock: ReturnType<typeof vi.fn>): string {
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    return init.body as string;
  }

  it('serializes string content byte for byte as 1.1.0 did', async () => {
    const fetchMock = stubOk();

    await collect({
      ...baseParams(),
      messages: [
        { role: 'user', content: 'Say hello.' },
        { role: 'assistant', content: 'Hello.' },
        { role: 'user', content: 'Again — "quoted" ünïcode\n' },
      ],
      webSearch: true,
    });

    // Pinned against the 1.1.0 client (tag v1.1.0) before content blocks were added.
    expect(sentBody(fetchMock)).toBe(
      '{"model":"claude-haiku-5-5","messages":[{"role":"user","content":"Say hello."},' +
        '{"role":"assistant","content":"Hello."},' +
        '{"role":"user","content":"Again — \\"quoted\\" ünïcode\\n"}],' +
        '"max_tokens":64,"stream":true,"output_config":{"effort":"low"},' +
        '"system":"You are a test.",' +
        '"tools":[{"type":"web_search_20250305","name":"web_search","max_uses":3}]}',
    );
  });

  it('passes content blocks through to the request body unchanged', async () => {
    const fetchMock = stubOk();
    const context: Block[] = [
      { type: 'text', text: 'Page 3 of the document.', cache_control: { type: 'ephemeral' } },
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/webp', data: 'UklGRiQAAABXRUJQ' },
      },
      { type: 'text', text: 'What does the figure show?' },
    ];
    const messages: ChatMessage[] = [
      { role: 'user', content: context },
      { role: 'assistant', content: 'An earlier answer.' },
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
            cache_control: { type: 'ephemeral' },
          },
          { type: 'text', text: 'And this one?' },
        ],
      },
    ];

    await collect({ ...baseParams(), messages });

    const body = sentBody(fetchMock);
    expect((JSON.parse(body) as { messages: unknown }).messages).toEqual(messages);
    // Same bytes in the same key order: nothing is rewritten on the way out.
    expect(body).toContain(`"messages":${JSON.stringify(messages)},`);
  });

  it('carries cache usage on done when the API returns it', async () => {
    stubOk([
      {
        event: 'message_start',
        data: {
          type: 'message_start',
          message: {
            usage: {
              input_tokens: 30,
              output_tokens: 1,
              cache_creation_input_tokens: 1200,
              cache_read_input_tokens: 0,
            },
          },
        },
      },
      ...happyEvents.slice(1),
    ]);

    const events = await collect();
    expect(events.at(-1)).toEqual({
      type: 'done',
      usage: {
        input_tokens: 30,
        output_tokens: 5,
        cache_creation_input_tokens: 1200,
        cache_read_input_tokens: 0,
      },
      sources: [],
    });
  });

  it('takes cache usage from message_delta when it is reported there', async () => {
    stubOk([
      ...happyEvents.slice(0, 5),
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: 7, cache_read_input_tokens: 900 },
        },
      },
      { event: 'message_stop', data: { type: 'message_stop' } },
    ]);

    const events = await collect();
    expect(events.at(-1)).toEqual({
      type: 'done',
      usage: { input_tokens: 12, output_tokens: 7, cache_read_input_tokens: 900 },
      sources: [],
    });
  });

  it('leaves the cache fields off when the API omits them or sends null', async () => {
    stubOk([
      {
        event: 'message_start',
        data: {
          type: 'message_start',
          message: {
            usage: { input_tokens: 12, output_tokens: 1, cache_creation_input_tokens: null },
          },
        },
      },
      ...happyEvents.slice(1),
    ]);

    const done = (await collect()).at(-1);
    expect(done?.type).toBe('done');
    expect(Object.keys((done as { usage: object }).usage).sort()).toEqual([
      'input_tokens',
      'output_tokens',
    ]);
  });
});
