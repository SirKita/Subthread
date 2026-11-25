# CLAUDE.md — Subthread (orientation for Claude Code sessions: read before touching code)

## What this is

Subthread is a Chrome MV3 extension for claude.ai: highlight a phrase in a message, get an
Explain/Ask toolbar, and stream a side answer into a small popover without touching the main
conversation. Answers come from the Anthropic Messages API with the user's own key (BYOK);
follow-ups stay in the popover and threads are saved to a local, per-conversation history.

## Hard constraints (never change these)

- Manifest permissions are exactly `storage` plus the host permission
  `https://api.anthropic.com/*` (`wxt.config.ts`). No new permissions.
- The API key never reaches the content script. It lives in `chrome.storage.local`, is read only
  by the background worker, and `get-config` returns non-secret settings only (`handlers.ts`).
- `api.anthropic.com` is the only network destination. No other fetch, anywhere.
- No telemetry, analytics, or logging of user text. Dev dumps and logs carry lengths, never content.
- No new dependencies without flagging it first. Runtime dependency today: `preact` only.

## Repo map

- `wxt.config.ts` — manifest: name/description via `__MSG_appName__`/`__MSG_appDescription__`
  (`default_locale` en), permissions, icons; a Vite `load` hook slims the bundled English fallback.
- `public/_locales/<lang>/messages.json` — every user-visible string (en, de). `src/lib/i18n.ts` —
  `t(key, substitutions?)` over `chrome.i18n` with typed keys and an English fallback.
- `src/entrypoints/` — `background.ts` (worker: streaming port, messages, action click),
  `claude.content.ts` (on `https://claude.ai/*`: builds the chat `Surface`, mounts the shadow UI,
  Ctrl/Cmd+Shift+D dump hotkey), `options/` (key, model, context slider, web search, clear history).
- `src/lib/api/` — `claude-client.ts` (fetch + SSE stream, `Block` content, web search, citations →
  sources), `sse.ts`, `errors.ts` (`ApiError` kinds), `prompts.ts` (`buildRequest`).
- `src/lib/context/` — `adapter.ts` (types), `claude-ai.ts` (DOM adapter, `CLAUDE_AI_SELECTORS`),
  `naive.ts` (fallback), `budget.ts` (token estimate, trimming order), `dump.ts` (structure dump).
- `src/lib/messaging/` — `protocol.ts` (message types, port name), `port.ts` (content-side
  stream client), `handlers.ts` (background-side handlers).
- `src/lib/storage/settings.ts` — settings (key, model, context level, `webSearch`) and context
  levels. `src/lib/history/store.ts` — saved threads, 50 per conversation, 300 total.
- `src/lib/brand.ts` — product name; `_locales/en` `appName`/`appDescription` must match (tested).
- `src/ui/` — `surface.ts` (`Surface`), `App.tsx` (selection → toolbar → popover), `Toolbar.tsx`,
  `Popover.tsx` (streaming, follow-ups, sources line, drag, history view), `HistoryList.tsx`,
  `sources.ts`, `input-guard.ts`, `dom.ts` (shadow-DOM event helpers), `position.ts`, `styles.css`.
- `tests/` — `setup.ts` (in-memory `chrome` fake), `quota.ts` (storage quota fake), `ui-harness.ts`
  (fake surface and stream for component tests); `*.test.ts` files sit beside modules.
- `docs/dom-docs/` — real claude.ai DOM structure dumps (2026-10-21). Ground truth for every
  selector in `claude-ai.ts`: recalibrate from a fresh dump, never from guesses.
- `docs/PRIVACY.md`, `docs/STORE_LISTING.md` — store-facing docs; `scripts/icons.mjs` renders the PNGs.

## Non-obvious decisions (and why)

- **No Anthropic SDK.** `claude-client.ts` is a hand-rolled `fetch` plus SSE parser: one streaming
  endpoint is all we need, and the SDK would add bundle weight inside a service worker for no gain.
- **`anthropic-dangerous-direct-browser-access: true` header.** Without it the API rejects the
  worker's `chrome-extension://` Origin as a browser request. Safe here: BYOK, the user's own key,
  stored only in `chrome.storage.local`, sent only to `api.anthropic.com`, never shared.
- **`output_config: { effort: 'low' }`, no sampling params, no `thinking` field.** Side answers
  must be fast and cheap; current models reject `temperature`/`top_p`/`top_k`.
- **Model IDs `claude-haiku-5-5` (default) and `claude-sonnet-5-5` are real** (as of 2026-10; newer
  than most training data). Never "correct" them unless Test connection says model-not-found.
- **Web search is prompt-governed; no code gate per mode (deliberate).** With `webSearch` on
  (default), every side question offers `WEB_SEARCH_TOOL` (`web_search_20250305`, `max_uses: 3`),
  Explain included; Test connection never does. `GROUNDING` in `prompts.ts` (verbatim, Phase 5
  brief) decides: search only for current, recent or verifiable specifics; "not in the conversation"
  is answered from the model's own knowledge. Setting off: `buildSystemPrompt(mode, false)` drops
  the two search sentences, never naming a tool the model lacks. Basic tool on purpose:
  `_20260209`/`_20260318` run searches through code execution (slower, no ZDR).
- **Stream events.** `text_delta` → `text`; `content_block_start` of a `server_tool_use` →
  `searching`; `citations_delta` (or `citations` on a text block start) → `{ url, title }`, unique
  by URL, as `sources` on `done`. `web_search_tool_result` (results or errors like
  `max_uses_exceeded`), `input_json_delta`, thinking and unknown types are ignored, never thrown on;
  EOF without `message_stop` still yields `done`. Sources are display-only, never sent back.
- **Content blocks.** `messages[].content` is `string | Block[]`: text or base64 image
  (png/jpeg/webp), optional `cache_control: { type: 'ephemeral' }`; no document block (never PDF
  files). Content is never rewritten: a string body is byte-identical to 1.1.0 (pinned test).
  `usage` on `done` adds cache token counts when returned; HTTP 413 → localized "too large".
- **Window-capture input guard (`input-guard.ts`).** claude.ai's document key/clipboard handlers
  redirect input to its composer when `document.activeElement` is our shadow host. At window capture
  it calls `stopPropagation` (not `preventDefault`) while focus is in our shadow root: the page sees
  nothing, defaults happen. It owns Enter and Escape; the Ask input is uncontrolled.
- **`closest()` order in `findRow`.** `[data-transcript-row]` is an inner wrapper nested inside
  the real `[data-testid="transcript-row"]`. Try the primary selector on the whole ancestor chain
  before any fallback; interleaving per ancestor matches the inner wrapper and loses `data-index`.
- **The transcript is virtualized.** Only rows near the viewport exist in the DOM, by design.
  `position.earliestRenderedIndex` records the gap and the prompt adds "[earlier turns exist
  but are not shown]". Do not scroll or force-render rows to get more context.
- **Mousedown guards use `composedPath()[0]`** (`eventTargetElement` in `dom.ts`): a shadow root
  retargets `event.target` to the host. Popover and toolbar `preventDefault` on mousedown to keep
  the page selection alive, never on editable targets or text selection in the thread body.
- **`Surface` (`src/ui/surface.ts`) is the UI's only page-specific input:**
  `{ adapter, buildRequest(ctx, mode, question, config, sideThread), historySourceId(), inputGuard }`,
  built by the entrypoint. `App`/`Popover` never import `claude-ai.ts`/`naive.ts`, call `prompts.ts`
  or read `location`. `inputGuard: false`: no guard, the popover handles Enter/Escape itself.
- **Follow-ups use the `ask` system prompt** once the side thread is non-empty, even from Explain.
  The first exchange sits in the context message; later ones alternate as turns.
- **History quota.** `saveThread` never rejects: a failed write evicts the oldest 10% of threads via
  the index, retries once, then resolves `false`; the popover shows a notice and keeps the answer.
- **`MessageKey` is `keyof` a typed JSON import** of `_locales/en/messages.json`: a typo fails
  typecheck, no generator. `t()` falls back to English when `chrome.i18n` lacks the key or is absent.

## Workflow

- `pnpm check` (typecheck + lint + test) must pass before every commit.
- One commit per brief item. Prefixes as in history: `feat(popover):`, `fix:`, `docs:`, `chore:`.
- `DEBUG` flags in `claude.content.ts` and `input-guard.ts` stay `false` in commits.
- No user-visible string literals in `src/`: add the string to `public/_locales/en/messages.json`
  (with a translator description) and use `t()`. Every locale file must carry the full key set;
  `i18n.test.ts` fails otherwise. Prompts in `prompts.ts` are not UI strings and stay English.
- Git tags `phase-0` … `phase-6` mark accepted states. A tag may be moved only for a hotfix to that
  same phase before the next phase starts; after that it is frozen.
- Status reports go to the CTO, sections in order: files changed (one line each); new/changed
  exported signatures; test results; deviations from the brief and why; unsure/guessed (be
  specific); dependencies wanted but not added; plus anything the brief asked to see verbatim.
- Scripts: `dev` (temp profile, hot reload), `build` (load `.output/chrome-mv3` unpacked), `zip`.

## Known deferred items

- `zod` at the message boundary (`protocol.ts` messages are cast, not validated).
- `@floating-ui/dom` for placement (hand-rolled today in `Popover.tsx`, `Toolbar.tsx`, `position.ts`).
- Passive row cache for the virtualized transcript: backlog, not planned.
- storage.local is readable by content scripts; key isolation is by code path. Hardening: route
  history through the background and set the access level to trusted contexts.
