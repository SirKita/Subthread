// Shared helpers for the component tests (happy-dom + Preact's own render, no extra packages):
// a fake surface, a fake stream behind the real port client, and mount helpers.
import { render, type ComponentChild } from 'preact';
import { act } from 'preact/test-utils';
import { vi } from 'vitest';
import type { ExtractedContext } from '../src/lib/context/adapter';
import { chatHistory } from '../src/lib/history/chat-history';
import type {
  AskMessage,
  BackgroundToContent,
  ExtensionConfig,
} from '../src/lib/messaging/protocol';
import { HOST_TAG } from '../src/ui/dom';
import type { Surface } from '../src/ui/surface';
import type { AnchorRect } from '../src/ui/types';

export const CTX: ExtractedContext = {
  highlight: 'needle',
  containingMessage: { role: 'assistant', text: 'a message with a needle in it' },
  priorTurns: [],
  conversationId: 'conv-test',
  strategy: 'structured',
};

export const CONFIG: ExtensionConfig = {
  model: 'claude-haiku-5-5',
  maxContextTokens: 8000,
  webSearch: false,
  readerTheme: 'system',
  readerContext: 2,
  hasApiKey: true,
};

export const RECT: AnchorRect = {
  top: 100,
  bottom: 118,
  left: 120,
  right: 220,
  width: 100,
  height: 18,
};

/** A surface that records every call; the request it builds echoes the mode and question. */
export function fakeSurface(overrides: Partial<Surface> = {}) {
  return {
    adapter: { extract: vi.fn((): ExtractedContext | null => CTX) },
    buildRequest: vi.fn<Surface['buildRequest']>((_ctx, mode, question) => ({
      system: `fake system (${mode})`,
      messages: [{ role: 'user', content: question ?? 'explain the highlight' }],
      maxTokens: 256,
    })),
    historySourceId: vi.fn((): string | undefined => 'conv-test'),
    // claude.ai's own history over the in-memory chrome.storage fake.
    history: chatHistory,
    inputGuard: false,
    ...overrides,
  } satisfies Surface;
}

type Unstamped<T> = T extends unknown ? Omit<T, 'requestId'> : never;

export interface FakePort {
  posted: unknown[];
  disconnected: boolean;
  /** The ask message this port carried. */
  ask(): AskMessage;
  /** True once the UI posted an abort for the ask. */
  aborted(): boolean;
  /** Deliver a background message for this port's request, inside act(). */
  emit(message: Unstamped<BackgroundToContent>): Promise<void>;
  /**
   * The same without act(): when it returns the UI has heard the message and has neither
   * rendered nor run an effect, so a test can put something between the two.
   */
  deliver(message: Unstamped<BackgroundToContent>): void;
}

/**
 * Replace chrome.runtime.connect and sendMessage so the real port client (port.ts) talks to
 * fake ports and "get-config" resolves to CONFIG. Call restore() after each test.
 */
export function installFakeStream() {
  const original = { connect: chrome.runtime.connect, sendMessage: chrome.runtime.sendMessage };
  const ports: FakePort[] = [];

  chrome.runtime.connect = (() => {
    const listeners: Array<(message: unknown) => void> = [];
    const port: FakePort & Record<string, unknown> = {
      posted: [],
      disconnected: false,
      postMessage: (message: unknown) => void port.posted.push(message),
      disconnect: () => void (port.disconnected = true),
      onMessage: { addListener: (l: (message: unknown) => void) => void listeners.push(l) },
      onDisconnect: { addListener: () => {} },
      ask: () => port.posted[0] as AskMessage,
      aborted: () => port.posted.some((message) => (message as { type?: string }).type === 'abort'),
      deliver: (message) => {
        const stamped = { ...message, requestId: port.ask().requestId };
        for (const listener of listeners) listener(stamped);
      },
      emit: (message) => act(() => port.deliver(message)),
    };
    ports.push(port);
    return port;
  }) as unknown as typeof chrome.runtime.connect;

  chrome.runtime.sendMessage = (async (message: { type?: string }) =>
    message?.type === 'get-config' ? CONFIG : undefined) as typeof chrome.runtime.sendMessage;

  return {
    ports,
    /** Resolves with port number `count` (1-based) once the UI has opened it. */
    async port(count = 1): Promise<FakePort> {
      await vi.waitFor(() => {
        if (ports.length < count) throw new Error(`waiting for stream ${count}`);
      });
      return ports[count - 1]!;
    },
    restore() {
      chrome.runtime.connect = original.connect;
      chrome.runtime.sendMessage = original.sendMessage;
    },
  };
}

export interface Mounted {
  /** Where the UI lives: the shadow root in guard-style mounts, the container otherwise. */
  root: ShadowRoot | HTMLElement;
  query<T extends Element = HTMLElement>(selector: string): T | null;
  unmount(): Promise<void>;
  /** The same at once and without act(): what a close does to a popover, for a test to time. */
  unmountNow(): void;
}

const mounted: Mounted[] = [];

async function mount(vnode: ComponentChild, inShadowHost: boolean): Promise<Mounted> {
  const outer = document.createElement(inShadowHost ? HOST_TAG : 'div');
  document.body.appendChild(outer);
  const shadow = inShadowHost ? outer.attachShadow({ mode: 'open' }) : null;
  const container = shadow ? shadow.appendChild(document.createElement('div')) : outer;
  await act(() => render(vnode, container));

  let live = true;
  const handle: Mounted = {
    root: shadow ?? container,
    query: (selector) => container.querySelector(selector),
    unmountNow() {
      if (!live) return;
      live = false;
      render(null, container);
      outer.remove();
    },
    async unmount() {
      await act(() => handle.unmountNow());
    },
  };
  mounted.push(handle);
  return handle;
}

/** Mount in the light DOM: the shape of a page we own (no shadow root, no input guard). */
export const mountLight = (vnode: ComponentChild) => mount(vnode, false);

/** Mount inside a real <subthread-ui> shadow host, as the claude.ai content script does. */
export const mountInShadowHost = (vnode: ComponentChild) => mount(vnode, true);

/** Unmount everything a test mounted (call from afterEach). */
export async function unmountAll(): Promise<void> {
  for (const handle of mounted.splice(0)) await handle.unmount();
}

/** Dispatch a composed, cancelable keydown on `target` inside act() and return the event. */
export async function pressKey(target: EventTarget, key: string): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  await act(() => void target.dispatchEvent(event));
  return event;
}
