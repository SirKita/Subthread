# CLAUDE.md — Subthread

Orientation for Claude Code sessions in this repo. Read this before touching code.

## What this is

Subthread is a Chrome MV3 extension for claude.ai: highlight a phrase in a message, get an
Explain/Ask toolbar, and stream a side answer into a small popover without touching the main
conversation. Answers come from the Anthropic Messages API with the user's own key (BYOK);
follow-ups stay in the popover and threads are saved to a local, per-conversation history.

Since 1.2.0 it also has a PDF reader page (`reader.html`, pdf.js): open, render, navigate, zoom,
remember, recents, dark mode, two-page. Since 1.3.0 a text selection there gets the same
Explain/Ask toolbar and popover, with pages around the highlight as context. Since 1.4.0 a region
can be drawn on a page, threads are saved per document and marked on the pages. Phase 9: search.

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
  `fixtures` (`scripts/fixtures.mjs` writes the PDFs in `tests/fixtures/`), `check:chrome`.
  `pnpm-workspace.yaml` — `allowBuilds` (esbuild, sharp): pnpm 12 ignores the `pnpm` field of
  `package.json`.
- `src/entrypoints/background.ts` — service worker: streaming port, one-shot messages, action click.
- `src/entrypoints/claude.content.ts` — content script on `https://claude.ai/*`: builds the chat
  `Surface`, mounts the shadow-root UI; Ctrl/Cmd+Shift+D structure dump hotkey.
- `src/entrypoints/options/` — settings page: key, model, context slider, PDF context slider, web
  search, clear history.
- `src/entrypoints/reader/` — PDF reader page (unlisted `reader.html`): `App.tsx` (open flows,
  recents, theme, page-wide keys, wheel and drop, mounting the shared UI), `Toolbar.tsx`,
  `Menu.tsx`, `EmptyState.tsx`.
- `src/lib/reader/` — `pdf.ts` (the only `getDocument`), `viewer.ts` (`ReaderViewer` over pdf.js),
  `db.ts` (IndexedDB: documents, page text, threads), `doc-id.ts`, `view-state.ts`, `zoom.ts`,
  `theme.ts`, `files.ts` (picker, drop, handles), `errors.ts`. Side questions: `selection.ts`,
  `region.ts`, `region-select.ts`, `page-window.ts`, `page-text.ts`, `page-image.ts`,
  `page-image-cache.ts`, `context-plan.ts`, `document-context.ts` (`assembleContext`),
  `document-surface.ts`, `document-history.ts`, `marks.ts`, `marks-layer.ts`, `thread-marks.ts`.
- `src/lib/api/` — `claude-client.ts` (fetch + SSE stream, `Block` content, web search tool,
  citations → sources), `sse.ts` (parser), `errors.ts` (`ApiError` kinds), `prompts.ts` (chat
  system/user prompts, `buildRequest`), `document-prompts.ts` (PDF prompts and request layout).
- `src/lib/context/` — `adapter.ts` (types), `claude-ai.ts` (DOM adapter, `CLAUDE_AI_SELECTORS`),
  `naive.ts` (fallback), `budget.ts` (token estimate, trimming order), `dump.ts` (structure dump).
- `src/lib/messaging/` — `protocol.ts` (message types, port name), `port.ts` (content-side
  stream client), `handlers.ts` (background-side handlers).
- `src/lib/storage/settings.ts` — settings (key, model, context level, `webSearch`, `readerTheme`,
  `readerContext`) and context levels. `src/lib/history/` — `store.ts` (saved threads, 50 per
  conversation, 300 total, eviction when storage is full), `surface-history.ts` (`SurfaceHistory`:
  what a surface with a history provides), `chat-history.ts` (the claude.ai one, over `store.ts`).
  `src/lib/relative-time.ts` — "3h ago", one wording for every list.
- `src/lib/brand.ts` — product name; `_locales/en` `appName`/`appDescription` must match (tested).
- `src/ui/` — `surface.ts` (`Surface`, the one page-specific input), `App.tsx` (selection → toolbar
  → popover orchestration), `Toolbar.tsx`, `Popover.tsx` (streaming, follow-ups, sources line, drag,
  history view), `HistoryList.tsx`, `sources.ts`, `input-guard.ts`, `dom.ts` (shadow-DOM event
  helpers), `position.ts`, `styles.css`, `mount.ts` (`mountUi`, for pages of the extension),
  `controller.ts` (commands from the hosting page).
- `tests/` — `setup.ts` (in-memory `chrome` fake for Vitest), `quota.ts` (storage quota and
  failed-write fakes), `ui-harness.ts` (fake surface and fake stream for the component tests, which
  run on happy-dom with `preact/test-utils`); `*.test.ts` files sit beside modules.
- `tests/chrome/` — real-Chrome suites over CDP (`reader`, `claude`, `ask`, `threads`), run by
  `pnpm check:chrome`, not part of `pnpm check`. Its `README.md` lists what cost a debugging round.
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
  one object and passes it down. `App` and `Popover` import nothing from `claude-ai.ts`/`naive.ts`,
  never call a request builder directly and never read `location`, so the claude.ai content script
  and the PDF reader mount them unchanged. `claude.content.ts` builds the chat surface from the
  existing adapter, `buildRequest`, `conversationIdFromPathname` and `chatHistory`.
  `Surface<C>` is generic over its context (anything with a `highlight: string`): `adapter`,
  `buildRequest(ctx, mode, question, config, sideThread)`, `historySourceId()`, `inputGuard`, and
  optionally `history`, `canOpenHistory`, `onViewChange`, `onAnswer`, `onActiveContext`,
  `readerButton`. `buildRequest` may return a Promise: the popover shows the waiting state while
  it resolves and the `errorPrepareRequest` state if it rejects, and drops a request that was
  built after the popover closed. The result may carry a `notice`, shown as one muted line.
  Without `history` (`SurfaceHistory`; `chat-history.ts` for claude.ai) there is no History
  button, nothing is saved and `App` does not listen for `open-history`; a history may add a row
  tag, its own wording and `reveal` (the reader scrolls to the thread). `onViewChange` lets a
  surface say its page moved, which removes the toolbar; `onAnswer` receives the usage of each
  answer; `onActiveContext` is told what the toolbar or popover is about. With `inputGuard: false`
  no guard is installed and the popover handles Enter (submit) and Escape (close) itself.
- **The hosting page can command the UI (`controller.ts`, through `mountUi`).** `select` shows the
  toolbar for a context no text selection produced (a drawn region), `openThread` opens a saved
  thread at its mark. Such a toolbar is `fromSelection: false`: the selection check that follows
  every mouse release by 100 ms (also the click that started the drawing) must not clear it.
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
- **Reader data is one IndexedDB database (`db.ts`), no `unlimitedStorage`.** 20 documents, oldest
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
- **Reader and key.** The reader never reads `settings`: `get-config` carries `hasApiKey`,
  `readerTheme` and `readerContext`, `set-reader-theme` stores the theme, so no second page handles
  the key.
- **Reader chrome.** The toolbar `preventDefault`s mousedown (not on the page field) so focus and
  selection stay in the document and scrolling keys work after a click. `.rd-stage` and `.rd-viewer`
  are stacking contexts: pdf.js's loading overlay has its own z-index and otherwise covers the menus.
  Dark pages are `invert(0.9) hue-rotate(180deg)` on the page canvas, images included (by decision).
- **Themes by attribute, through a container style query (`styles.css`).** `:host` sets
  `--st-theme` (light; dark under `prefers-color-scheme: dark`; `data-theme="light"` or `"dark"` on
  the host overrides both) and the dark rules sit unchanged inside
  `@container style(--st-theme: dark)`. Chosen over rewriting each dark selector because selectors,
  order and specificity stay exactly as they were, so claude.ai, which sets no attribute, looks the
  same: `tests/chrome/claude.mjs` compares 70 computed-colour snapshots with `claude-colours.json`,
  recorded before the change.
- **Extension pages mount the UI with `mountUi` (`src/ui/mount.ts`).** A plain `attachShadow` host
  with the same tag (`dom.ts` recognises our UI by it) and the stylesheet as `styles.css?inline`;
  WXT's shadow-root helper is for content scripts. `setTheme` forces the reader's theme, `reset()`
  remounts `App` when another document opens. Vitest needs `css.include` for the inline import.
- **The reader's surface (`document-surface.ts`).** Its history is that of the open document
  (`historySourceId()` is the docId) and `inputGuard` is false. The reader's page-wide key and
  wheel handlers still `preventDefault` their shortcuts but do nothing while the event comes from
  our UI, so typing a question never zooms, scrolls or opens the file picker. Nothing is read
  from the PDF or sent until Explain is clicked or a question is submitted.
- **What a PDF question carries (`page-window.ts`, `context-plan.ts`, `document-context.ts`).**
  `readerContext` indexes the stops 1, 3, 5, 10, 20 pages and whole document (default 5 pages). A
  window of N pages has `max(1, floor((N−1)/3))` pages after the current one and the rest before;
  at a document edge the unused pages go to the other side. The current page always goes as an
  image (WebP, quality 0.8, long edge 1568 px) plus its text; other pages go as text, or as an
  image when they have no text layer (under 16 characters). At most 20 images, nearest pages
  first; a scanned page beyond that is listed as omitted. Ceiling: 90,000 estimated input tokens
  (text at chars/3.5, an image at `ceil(w/28) × ceil(h/28)`), because Haiku 5.5 input costs five
  times more once the whole prompt passes 100,000 tokens; over it the farthest pages are dropped,
  never the current page. "Nearest" and "farthest" are by `pageDistance`: a page after the
  current one counts twice as far as one before it. Whole document: pages are read outward in
  that order and the first that does not fit ends it, so a long book costs the pages sent plus
  one, never its whole text; the notice names the range. The selection is budgeted as a fixed
  reserve, not its real size, so the pages chosen at the ceiling do not vary with the selection.
- **Page text is cached per `(docId, page)`** in the `pageText` store (with `hasText`), written
  only for a stored document and removed with it, and extracted only for pages a request needs.
- **Document request layout and caching (`document-prompts.ts`).** One system prompt for Explain,
  Ask and follow-ups: the system prompt precedes the messages in the cache prefix, so a prompt
  that changed with the mode made the first follow-up pay for the pages again (1.3.0). First user
  message: labelled page images (current page first, then scanned pages in page order), the
  `<document>` text block with cache breakpoint 1, then the selection part (`<highlight page>`,
  or label, crop and `<selection kind="region">`) with the instruction, ending in breakpoint 2.
  Breakpoint 1 serves a second question on the same page: the pages do not depend on the
  selection, and rendered page images are kept in a small in-memory cache because an image
  encoded again need not come out identical. Breakpoint 2 serves follow-ups: the surface prepares
  a selection once (a `WeakMap` keyed by the context object) and resends that message byte for
  byte. The chat prompts are untouched; the search sentences are the shared `GROUNDING_SEARCH`.
- **Region select (`region.ts`, `region-select.ts`).** While the crosshair mode is on, the module
  owns the mouse over the pages: it listens at window capture and stops the events, so no text
  selection starts, no link is followed and the shared UI does not take the release for the end
  of a selection. The region is one rect in PDF points, sent as a picture rendered from the PDF,
  not the screen (long edge up to 1568 px, at most 4 px per point), as one of the 20 images.
- **Threads are stored as references (`db.ts`, `document-history.ts`).** Per docId: page, kind,
  rects, the quote of a text selection (a region has only a label, never stored or sent) and the
  exchanges with sources. Never page text or image bytes: a reopened thread builds its context
  again from the open PDF. 500 per document, least recently updated evicted. Threads belong to
  the file's content, not to its recent-files record: removing or evicting the record keeps them.
- **Marks are the saved threads, drawn (`marks.ts`, `marks-layer.ts`, `thread-marks.ts`).** No
  store of their own. One overlay per page, children in percentages of the page box, so zoom,
  layout and theme need no recalculation. pdf.js empties a page element when it redraws it, so a
  `MutationObserver` puts the overlay straight back. Only the margin markers take pointer events;
  markers closer than 3% of the page height get separate columns. A selection being asked about
  is "pending" until its thread is saved. "Show marks" is in the reader page's `localStorage`, a
  display preference kept out of `settings` so `get-config` and its tests did not change.
- **Toolbar icon on a reader tab.** `tabs.sendMessage` reaches a page of ours in that tab, so the
  shared `App` gets `open-history` there; `canOpenHistory` refuses while no document is open, and
  `handleActionClick` opens no second reader for a tab with the reader's URL (visible to us).
- **Reader logging is counters only.** After each answer the reader calls `console.debug` with
  input, output, cache read, cache write, image count and pages included. Never text.
- **Real-Chrome checks (`tests/chrome/`).** `pnpm check:chrome` builds, then drives the unpacked
  build over CDP, with `api.anthropic.com` intercepted in the service worker and answered by a
  canned stream (no key, no network). Not in `pnpm check`: it needs Chrome and takes minutes.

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
  and `document-prompts.ts` are not UI strings and stay English.
- Git tags `phase-0` … `phase-8b` mark accepted states. A tag may be moved only for a hotfix to
  that same phase before the next phase starts; after that it is frozen.
- `pnpm check:chrome` must pass before tagging a phase that touches the reader or the shared UI.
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
- Reader: password-protected PDFs, search and outline (Phase 9); touch pinch; region select is
  mouse only; threads are capped per document (500), not across documents. `docs/PRIVACY.md` and
  `docs/STORE_LISTING.md` do not cover the reader yet, including that page text and page images
  go to the API with a question (1.4.0 is not for the store).
