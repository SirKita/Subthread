# CLAUDE.md — Subthread

Orientation for Claude Code sessions in this repo. Read this before touching code.

## What this is

Subthread is a Chrome MV3 extension for claude.ai: highlight a phrase in a message, get an
Explain/Ask toolbar, and stream a side answer into a small popover without touching the main
conversation. Answers come from the Anthropic Messages API with the user's own key (BYOK);
follow-ups stay in the popover and threads are saved to a local, per-conversation history.

Since 1.2.0 it also has a PDF reader page (`reader.html`, pdf.js): open, render, navigate, zoom,
remember, recents, dark mode, two-page. No popover, selection toolbar or API call there yet.

## Hard constraints (never change these)

- Manifest permissions are exactly `storage` plus the host permission
  `https://api.anthropic.com/*` (`wxt.config.ts`). No new permissions.
- The API key never reaches the content script. It lives in `chrome.storage.local`, is read only
  by the background worker, and `get-config` returns non-secret settings only (`handlers.ts`).
- The only remote origin the extension ever contacts is `api.anthropic.com`. pdf.js loads its own
  bundled files from the extension origin, and PDFs are loaded from bytes only: never pass a URL
  to `getDocument`.
- No telemetry, analytics, or logging of user text. Dev dumps and logs carry lengths, never content.
- No new dependencies without flagging it first. Runtime dependencies today: `preact` and
  `pdfjs-dist`, pinned to exactly 6.5.438 (no caret).

## Repo map

- `wxt.config.ts` — manifest: name/description via `__MSG_appName__`/`__MSG_appDescription__`
  (`default_locale` en), permissions, the extension-page CSP, icons; a Vite `load` hook slims the
  bundled English fallback; a `build:publicAssets` hook copies pdf.js's runtime assets to `pdfjs/`.
- `public/_locales/<lang>/messages.json` — every user-visible string (en, de). `src/lib/i18n.ts` —
  `t(key, substitutions?)` over `chrome.i18n` with typed keys and an English fallback.
- `package.json` — scripts: `dev`, `build`, `zip`, `check` (typecheck + lint + test), `icons`,
  `fixtures` (`scripts/fixtures.mjs` writes the PDFs in `tests/fixtures/`).
- `src/entrypoints/background.ts` — service worker: streaming port, one-shot messages, action click.
- `src/entrypoints/claude.content.ts` — content script on `https://claude.ai/*`: builds the chat
  `Surface`, mounts the shadow-root UI; Ctrl/Cmd+Shift+D structure dump hotkey.
- `src/entrypoints/options/` — settings page: key, model, context slider, web search, clear history.
- `src/entrypoints/reader/` — PDF reader page (unlisted `reader.html`): `App.tsx` (open flows,
  recents, theme, page-wide keys, wheel and drop), `Toolbar.tsx`, `Menu.tsx`, `EmptyState.tsx`.
- `src/lib/reader/` — `pdf.ts` (the only `getDocument`), `viewer.ts` (`ReaderViewer` over pdf.js),
  `db.ts` (IndexedDB records), `doc-id.ts`, `view-state.ts`, `zoom.ts`, `theme.ts`, `files.ts`
  (picker, drop, handles), `errors.ts`, `relative-time.ts`.
- `src/lib/api/` — `claude-client.ts` (fetch + SSE stream, `Block` content, web search tool,
  citations → sources), `sse.ts` (parser), `errors.ts` (`ApiError` kinds), `prompts.ts` (system/user
  prompts, `buildRequest`).
- `src/lib/context/` — `adapter.ts` (types), `claude-ai.ts` (DOM adapter, `CLAUDE_AI_SELECTORS`),
  `naive.ts` (fallback), `budget.ts` (token estimate, trimming order), `dump.ts` (structure dump).
- `src/lib/messaging/` — `protocol.ts` (message types, port name), `port.ts` (content-side
  stream client), `handlers.ts` (background-side handlers).
- `src/lib/storage/settings.ts` — settings (key, model, context level, `webSearch`, `readerTheme`)
  and context levels. `src/lib/history/store.ts` — saved threads, 50 per conversation, 300 total, eviction when
  storage is full.
- `src/lib/brand.ts` — product name; `_locales/en` `appName`/`appDescription` must match (tested).
- `src/ui/` — `surface.ts` (`Surface`, the one page-specific input), `App.tsx` (selection → toolbar
  → popover orchestration), `Toolbar.tsx`, `Popover.tsx` (streaming, follow-ups, sources line, drag,
  history view), `HistoryList.tsx`, `sources.ts`, `input-guard.ts`, `dom.ts` (shadow-DOM event
  helpers), `position.ts`, `styles.css`.
- `tests/` — `setup.ts` (in-memory `chrome` fake for Vitest), `quota.ts` (storage quota and
  failed-write fakes), `ui-harness.ts` (fake surface and fake stream for the component tests, which
  run on happy-dom with `preact/test-utils`); `*.test.ts` files sit beside modules.
- `docs/dom-docs/` — real claude.ai DOM structure dumps (2026-10-21). Ground truth for every
  selector in `claude-ai.ts`: recalibrate from a fresh dump, never from guesses.
- `docs/PRIVACY.md`, `docs/STORE_LISTING.md` — store-facing docs; `scripts/icons.mjs` renders the PNGs.

## Non-obvious decisions (and why)

- **No Anthropic SDK.** `claude-client.ts` is a hand-rolled `fetch` plus SSE parser: one streaming
  endpoint is all we need, and the SDK would add bundle weight inside a service worker for no gain.
- **`anthropic-dangerous-direct-browser-access: true` header.** The service worker sends a
  `chrome-extension://` Origin, which the API treats as a browser request and rejects without it.
  Safe here: BYOK, the user's own key, stored only in `chrome.storage.local`, sent only to
  `api.anthropic.com`; there is no shared or embedded key.
- **`output_config: { effort: 'low' }`, no sampling params, no `thinking` field.** Side answers
  must be fast and cheap; current models reject `temperature`/`top_p`/`top_k`.
- **Model IDs `claude-haiku-5-5` (default) and `claude-sonnet-5-5` are real.** They were
  released after most training data. Do not "correct" them to older names. Current as of
  2026-10; if Test connection returns a model-not-found error, updating them is correct.
- **Web search is prompt-governed; no code gate per mode (deliberate).** With `webSearch` on
  (default), every side question offers `WEB_SEARCH_TOOL` (`web_search_20250305`, `max_uses: 3`),
  Explain included; Test connection never does. The `GROUNDING` block in `prompts.ts` (verbatim,
  Phase 5 brief) decides: search only for current, recent or verifiable specifics, so Explain
  searches only when the phrase needs it (a code gate would have to guess); "not in the
  conversation" is answered from the model's own knowledge, no hedging. Setting off:
  `buildSystemPrompt(mode, false)` drops the two search sentences (`get-config` carries the flag),
  so the model is never told to use a tool it lacks. Basic tool version on purpose:
  `_20260209`/`_20260318` route searches through code execution (slower, needs programmatic tool
  calling, no ZDR).
- **Stream events (`claude-client.ts`).** `text_delta` → `text`; `content_block_start` of a
  `server_tool_use` → `searching`; `citations_delta` (or `citations` on a text block start) →
  `{ url, title }`, unique by URL, as `sources` on `done`. `web_search_tool_result` (results or an
  error such as `max_uses_exceeded`), `input_json_delta`, thinking and unknown event/block/delta
  types are ignored, never thrown on; EOF without `message_stop` still yields `done`. Sources are
  display-only: follow-ups send plain-text assistant turns, never the search blocks back.
- **Content blocks.** `messages[].content` is `string | Block[]`: a `Block` is text or a base64
  image (png/jpeg/webp), each with optional `cache_control: { type: 'ephemeral' }`. No document
  block on purpose: we send extracted text and images, never PDF files. Client, port and handler
  never rewrite content, so a string body is byte-identical to 1.1.0 (pinned by a test in
  `claude-client.test.ts`). `usage` on `done` also carries `cache_creation_input_tokens` and
  `cache_read_input_tokens` when the API returns them. HTTP 413 maps to kind `unknown` with the
  localized "too large to send" message.
- **Window-capture input guard (`input-guard.ts`).** claude.ai's document-level key/clipboard
  handlers redirect input to its composer when `document.activeElement` is our shadow host. The
  guard listens at window capture and calls `stopPropagation` (not `preventDefault`) while focus
  is inside our shadow root: the page never sees the event, default actions still happen. Only
  Enter (submit) and Escape (close) are owned; the Ask input is uncontrolled, read through a ref.
- **`Surface` (`src/ui/surface.ts`) is the UI's only page-specific input.** The entrypoint builds
  one object and passes it down: `adapter`, `buildRequest(ctx, mode, question, config, sideThread)`,
  `historySourceId()` and `inputGuard`. `App` and `Popover` import nothing from
  `claude-ai.ts`/`naive.ts`, never call `buildRequest` from `prompts.ts` directly and never read
  `location`, so a second surface (the planned PDF reader page) can mount them unchanged.
  `claude.content.ts` builds the chat surface from the existing adapter, `buildRequest` and
  `conversationIdFromPathname`. With `inputGuard: false` no guard is installed and the popover
  handles Enter (submit) and Escape (close) on its own elements. The `open-history` listener stays
  in `App.tsx`, so every surface that mounts `App` receives it.
- **`closest()` order in `findRow`.** `[data-transcript-row]` is an inner wrapper nested inside
  the real `[data-testid="transcript-row"]`. Try the primary selector on the whole ancestor chain
  before any fallback; interleaving per ancestor matches the inner wrapper and loses `data-index`.
- **The transcript is virtualized.** Only rows near the viewport exist in the DOM, by design.
  `position.earliestRenderedIndex` records the gap and the prompt adds "[earlier turns exist
  but are not shown]". Do not scroll or force-render rows to get more context.
- **Mousedown guards decide via `composedPath()[0]`.** Inside a shadow root `event.target` is
  retargeted to the host, so `eventTargetElement` in `dom.ts` reads the real target. Popover
  and toolbar `preventDefault` on mousedown to keep the page selection alive, but never on
  editable targets or on text selection inside the thread body (where the source links live).
- **Follow-ups switch to the ask prompt.** `buildRequest` uses the `ask` system prompt whenever
  the side thread is non-empty, even if the popover opened in Explain mode. The first exchange
  is embedded in the context message; later exchanges alternate as user/assistant turns.
- **History quota.** `chrome.storage.local` holds 10 MB and rejects a write above it (Chrome 157:
  "Resource::kQuotaBytes quota exceeded"). `saveThread` never rejects: when storage is full it
  evicts the oldest 10% of all threads through the index, retries once, then resolves `false`; the
  popover shows a small non-blocking notice and keeps the answer. "Full" means the error text
  matches `/quota/i` or `getBytesInUse(null)` is at least 90% of `QUOTA_BYTES`; any other failed
  write (an invalidated context, an I/O error) resolves `false` and evicts nothing, because it must
  not cost the user history. No eviction either for a thread larger than 25% of the quota (dropping
  a tenth of history could not make room), and the thread being saved is never a victim, so a failed
  update keeps its previous version.
- **`MessageKey` is `keyof` a typed JSON import** of `_locales/en/messages.json`: a typo fails
  typecheck, no generator. `t()` falls back to English when `chrome.i18n` lacks the key or is absent.
- **The reader keeps pdf.js behind two files.** `pdf.ts` and `viewer.ts` use pdf.js core plus its
  viewer components (`PDFViewer`, `EventBus`, `PDFLinkService`), not the prebuilt viewer, a whole app
  we would have to patch. The Preact UI speaks `ViewState`, `Zoom` and `Spread` only. pdf.js 6
  postdates most training data: read the installed types and source, not memory.
- **Bytes only.** A PDF is opened from bytes the user picked or dropped. Never pass a `url` to
  `getDocument`: pdf.js would fetch it. Its own workers, cMaps, standard fonts, wasm decoders, ICC
  profile and license files ship in the zip and load from the extension's own origin. No CDN.
- **CSP `'wasm-unsafe-eval'` on extension pages.** pdf.js decodes JPEG 2000, JBIG2 and ICC colour
  with bundled WebAssembly; the default CSP forces its JavaScript decoders (a JPEG 2000 page: 10.3 s
  instead of 1.5 s). Not a permission, no remote code; no other manifest key changes for the reader.
- **Reader data is one IndexedDB store (`db.ts`), no `unlimitedStorage`.** At most 20 records, oldest
  `lastOpened` evicted: `{ docId, name, size, pageCount, lastOpened, view, handle? }`. `docId` is the
  SHA-256 of the file bytes, because pdf.js's fingerprint can repeat across edited copies. The tab
  keeps its `docId` in the URL fragment so a reload finds its document.
- **File handles, never copies; access is Chrome's to give.** Measured in Chrome 157: after a reload
  a stored handle reports `prompt` unless another open tab still holds that file, so a reload usually
  shows the empty state with that document first in recents, and one click asks again. Chrome refuses
  stored handles in protected folders (AppData, so temp): `fileFromDrop` keeps only readable ones.
- **A restored position is held while pages draw (`#settle` in `viewer.ts`).** pdf.js rounds a page
  box down to device pixels when it first draws it, so a position restored before that lands a few
  pixels off and would creep with every reopen. For 3 s each `pagerendered` puts the view back, until
  the user acts or something else scrolls; nothing is saved meanwhile. `view.page` is the toolbar's
  page, `top`/`left` are PDF points relative to it.
- **Reader and key.** The reader never reads `settings`: `get-config` carries `hasApiKey` and
  `readerTheme`, `set-reader-theme` stores the theme, so no second page handles the key.
- **Reader chrome.** The toolbar `preventDefault`s mousedown (not on the page field) so focus and
  selection stay in the document and scrolling keys work after a click. `.rd-stage` and `.rd-viewer`
  are stacking contexts: pdf.js's loading overlay has its own z-index and otherwise covers the menus.
  Dark pages are `invert(0.9) hue-rotate(180deg)` on the page canvas, images included (by decision).

## Workflow

- `pnpm check` (typecheck + lint + test) must pass before every commit.
- One commit per brief item. Prefixes as in history: `feat(popover):`, `fix:`, `docs:`, `chore:`.
- `DEBUG` flags in `claude.content.ts` and `input-guard.ts` stay `false` in commits.
- Line endings are LF on every platform (`.gitattributes`: `* text=auto eol=lf`; png, zip and pdf
  binary). A CRLF checkout changes the bytes of `public/_locales/*/messages.json` in the zip and
  trips Prettier.
- No user-visible string literals in `src/`: add the string to `public/_locales/en/messages.json`
  (with a translator description) and use `t()`. English is the reference catalog: another locale
  may lag behind it (missing keys fall back to English; the reader is English only) but must not
  carry a key English lacks; `i18n.test.ts` checks that and placeholders. Prompts in `prompts.ts`
  are not UI strings and stay English.
- Git tags `phase-0` … `phase-7` mark accepted states. A tag may be moved only for a hotfix to that
  same phase before the next phase starts; after that it is frozen.
- Status reports go to the CTO, sections in order: files changed (one line each); new/changed
  exported signatures; test results; deviations from the brief and why; unsure/guessed (be
  specific); dependencies wanted but not added; plus anything the brief asked to see verbatim.
- `CLAUDE.md` stays under 300 lines. Never shorten a rationale to fit the cap; ask instead.
- Dev loop: `pnpm dev` (temp profile, hot reload), or `pnpm build` and load `.output/chrome-mv3` unpacked.

## Known deferred items

- `zod` at the message boundary (`protocol.ts` messages are cast, not validated).
- `@floating-ui/dom` for placement (hand-rolled today in `Popover.tsx`, `Toolbar.tsx`, `position.ts`).
- Passive row cache for the virtualized transcript: backlog, not planned.
- storage.local is readable by content scripts; key isolation is by code path. Hardening: route
  history through the background and set the access level to trusted contexts.
- Reader: password-protected PDFs, search and outline (Phase 9), the popover (Phase 8), touch pinch;
  `docs/PRIVACY.md` and `docs/STORE_LISTING.md` do not cover it yet (1.2.0 is not for the store).
