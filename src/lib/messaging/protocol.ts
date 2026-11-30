import type { ChatMessage, Source, Usage } from '../api/claude-client';
import type { ApiErrorKind } from '../api/errors';
import type { ReaderTheme } from '../storage/settings';

/** Name of the long-lived port used for streaming answers. */
export const PORT_NAME = 'subthread';

// ---- Content script -> background (over the port) ----

export interface AskMessage {
  type: 'ask';
  requestId: string;
  system: string;
  /** String content or content blocks (text, image); forwarded to the API unchanged. */
  messages: ChatMessage[];
  maxTokens: number;
}

/** What a caller supplies for one answer; the port adds `type` and `requestId`. */
export type AskRequest = Omit<AskMessage, 'type' | 'requestId'>;

export interface AbortMessage {
  type: 'abort';
  requestId: string;
}

export type ContentToBackground = AskMessage | AbortMessage;

// ---- Background -> content script (over the port) ----

export interface DeltaMessage {
  type: 'delta';
  requestId: string;
  text: string;
}

/** The model started a web search; may arrive more than once per answer. */
export interface SearchingMessage {
  type: 'searching';
  requestId: string;
}

export interface DoneMessage {
  type: 'done';
  requestId: string;
  usage?: Usage;
  /** Cited web pages, unique by URL; absent or empty when nothing was searched. */
  sources?: Source[];
}

export interface ErrorMessage {
  type: 'error';
  requestId: string;
  error: { kind: ApiErrorKind; message: string; status?: number };
}

export type BackgroundToContent = DeltaMessage | SearchingMessage | DoneMessage | ErrorMessage;

// ---- One-shot runtime messages ----

export interface TestConnectionRequest {
  type: 'test-connection';
}

export type TestConnectionResponse =
  | { ok: true; model: string; sample: string }
  | { ok: false; error: { kind: ApiErrorKind; message: string; status?: number } };

export interface OpenOptionsRequest {
  type: 'open-options';
}

/** Open the PDF reader in a new tab. Handled in the background: content scripts cannot. */
export interface OpenReaderRequest {
  type: 'open-reader';
}

/** Background -> content script (via tabs.sendMessage from the action button). */
export interface OpenHistoryMessage {
  type: 'open-history';
}

export interface GetConfigRequest {
  type: 'get-config';
}

/** The PDF reader's theme button: store the new choice. No response. */
export interface SetReaderThemeRequest {
  type: 'set-reader-theme';
  theme: ReaderTheme;
}

/** Non-secret settings the content script and the reader page may see (never the API key). */
export interface ExtensionConfig {
  model: string;
  maxContextTokens: number;
  /** Mirrors the setting so the content script builds the prompt with or without search. */
  webSearch: boolean;
  readerTheme: ReaderTheme;
  /** Index into READER_CONTEXT_STOPS (settings.ts): how much of a PDF goes with a question. */
  readerContext: number;
  /** Whether a key is stored. The key itself never leaves the background worker. */
  hasApiKey: boolean;
}

export function sendTestConnection(): Promise<TestConnectionResponse> {
  const request: TestConnectionRequest = { type: 'test-connection' };
  return chrome.runtime.sendMessage(request);
}

export function sendOpenOptions(): void {
  const request: OpenOptionsRequest = { type: 'open-options' };
  void chrome.runtime.sendMessage(request);
}

export function sendOpenReader(): void {
  const request: OpenReaderRequest = { type: 'open-reader' };
  void chrome.runtime.sendMessage(request);
}

export function sendGetConfig(): Promise<ExtensionConfig> {
  const request: GetConfigRequest = { type: 'get-config' };
  return chrome.runtime.sendMessage(request);
}

export function sendSetReaderTheme(theme: ReaderTheme): void {
  const request: SetReaderThemeRequest = { type: 'set-reader-theme', theme };
  void chrome.runtime.sendMessage(request);
}
