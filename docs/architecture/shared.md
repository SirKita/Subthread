# Architecture: shared code

What both surfaces use: the API client, the messaging between pages and the background
worker, the shared toolbar and popover (`src/ui/`) with the `Surface` they are mounted on,
saved threads, settings, i18n, the build and the tests. Read `chat.md` for the claude.ai
surface and `reader.md` for the PDF reader. No line cap: a decision is written down in full.

## Files

- `wxt.config.ts` — manifest: name/description via `__MSG_appName__`/`__MSG_appDescription__`
  (`default_locale` en), permissions, the extension-page CSP, icons; a Vite `load` hook slims the
  bundled English fallback; a `build:publicAssets` hook copies pdf.js's runtime assets to `pdfjs/`.
- `public/_locales/<lang>/messages.json` — every user-visible string (en, de). `src/lib/i18n.ts` —
  `t(key, substitutions?)` over `chrome.i18n` with typed keys and an English fallback.
- `package.json` — scripts: `dev`, `build`, `zip`, `check` (typecheck + lint + `format:check` +
  test), `icons`, `fixtures` (`scripts/fixtures.mjs` writes the PDFs in `tests/fixtures/`),
  `check:chrome`, `screenshots` (`scripts/screenshots.mjs`, store screenshots from
  `docs/store/raw/`). `scripts/agent/` (verification tooling) has its own file, `agent.md`.
  `pnpm-workspace.yaml` — `allowBuilds` (esbuild, sharp): pnpm 12 ignores the `pnpm` field of
  `package.json`.
- `src/entrypoints/background.ts` — service worker: streaming port, one-shot messages, action click.
- `src/entrypoints/options/` — settings page: key, model, context slider, PDF context slider, web
  search, clear history.
- `src/lib/api/` — `claude-client.ts` (fetch + SSE stream, `Block` content, web search tool,
  citations → sources), `sse.ts` (parser), `errors.ts` (`ApiError` kinds), `prompts.ts` (chat
  system/user prompts, `buildRequest`), `document-prompts.ts` (PDF prompts and request layout).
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
- `tests/chrome/` — real-Chrome suites over CDP (`reader`, `claude`, `ask`, `threads`, and since
  Phase 9 `find` and `related`), run by
  `pnpm check:chrome`, not part of `pnpm check`. Its `README.md` lists what cost a debugging round.
  `run.mjs` takes `--suite` and `--grep` and writes `.agent/chrome/last-run.json` for scripts.
- `docs/PRIVACY.md`, `docs/STORE_LISTING.md` — store-facing docs; `scripts/icons.mjs` renders the PNGs.
  `docs/RELEASING.md` — the release checklist. `docs/store/` (gitignored) — raw captures and the
  screenshots made from them.

## API client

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

## Surfaces and the shared UI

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
- **A surface may speak while it prepares a request (`Surface.onPreparing`, Phase 9).** The
  popover subscribes for as long as `buildRequest` is pending and shows what it hears next to
  its waiting dots (the reader: "Reading the document… 312 of 756"); null says nothing. A
  subscription and not a sixth argument of `buildRequest`, so the calls the claude.ai tests pin
  did not change. A surface without it shows the dots alone, as claude.ai does.
- **`SurfaceHistory.reveal` may answer with a place on screen (Phase 9).** When a thread is
  opened from the History list, the popover used to go to the edge of the window on every
  surface. A surface that brings the thread into view can now return where that is (an
  `AnchorRect`), and the popover anchors there; the reader returns the thread's margin marker,
  so a History row and a click on the marker open the thread in the same place. With no answer,
  and on claude.ai, which has no `reveal`, the popover goes to the edge as before.
- **The hosting page can command the UI (`controller.ts`, through `mountUi`).** `select` shows the
  toolbar for a context no text selection produced (a drawn region), `openThread` opens a saved
  thread at its mark. Such a toolbar is `fromSelection: false`: the selection check that follows
  every mouse release by 100 ms (also the click that started the drawing) must not clear it.
  Since Phase 9 the page can also ask `isOpen()`, whether the toolbar or a popover is on screen:
  the reader needs it to close one thing per press of Escape (`reader.md`, "One key map, one
  Escape order"). It reads the shadow root, so it is true for exactly as long as the UI shows.
- **Mousedown guards decide via `composedPath()[0]`.** Inside a shadow root `event.target` is
  retargeted to the host, so `eventTargetElement` in `dom.ts` reads the real target. Popover
  and toolbar `preventDefault` on mousedown to keep the page selection alive, but never on
  editable targets or on text selection inside the thread body (where the source links live).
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

## History

- **A thread is saved where its stream ends, not in an effect (Kit A.1).** `start` in
  `Popover.tsx` saves from `onDone`, the callback that `streamAsk` (`port.ts`) fires once when an
  answer is complete. The record is built from what was fixed when the question was asked (thread
  id, creation time, context, mode, the exchanges finished before it) and the answer text that
  `start` collects from the deltas itself, so nothing in it is read from the component's state.
  Until Kit A.1 the save sat in a `useEffect` on `status`. Preact runs an effect after the next
  frame (`requestAnimationFrame`, or 35 ms when no frame comes) and drops the pending effects of
  a component that unmounts first, so a popover closed in that gap never saved its thread:
  Escape, or a click on the page, just as the answer ends. In real Chrome a close in the frame
  that shows the answer as finished lost the thread 10 times of 10, first answers and follow-ups,
  on claude.ai and in the reader; the `related` check that closes right after an answer lost one
  in 1 to 4 of 12 runs. The other mechanism considered was to flush on close or unmount. It was
  rejected because it keeps the save tied to the life of the component: a tab that is closed or
  reloaded runs no cleanup, the cleanup closes over the first render and would need the latest
  thread in a ref, and a flag would have to keep the effect and the flush from both saving.
  `onDone` depends on no render, and one call per answer is one save. What is saved did not
  change: the same record at the same point of the stream. A popover closed before its answer
  ends still aborts the request and saves nothing, a failed stream and an answer without text
  save nothing, and a surface without a history saves nothing. The outcome of the save reaches
  the "not saved" notice only in a popover that is still there (Preact ignores a state change on
  an unmounted component).
- **History quota.** `chrome.storage.local` holds 10 MB and rejects a write above it (Chrome 157:
  "Resource::kQuotaBytes quota exceeded"). `saveThread` never rejects: when storage is full it
  evicts the oldest 10% of all threads through the index, retries once, then resolves `false`; the
  popover shows a small non-blocking notice and keeps the answer. "Full" means the error text
  matches `/quota/i` or `getBytesInUse(null)` is at least 90% of `QUOTA_BYTES`; any other failed
  write (an invalidated context, an I/O error) resolves `false` and evicts nothing, because it must
  not cost the user history. No eviction either for a thread larger than 25% of the quota (dropping
  a tenth of history could not make room), and the thread being saved is never a victim, so a failed
  update keeps its previous version.

## i18n

- **`MessageKey` is `keyof` a typed JSON import** of `_locales/en/messages.json`: a typo fails
  typecheck, no generator. `t()` falls back to English when `chrome.i18n` lacks the key or is absent.

- **The store summary is `appDescription`, at most 132 characters (Phase 10).** The store takes
  the summary of a listing from the manifest description, per locale, and a manifest
  description may have at most 132 characters. `i18n.test.ts` holds every locale to that; a
  locale without the key shows the English one, so that is the one measured for it.

## Tests

- **Real-Chrome checks (`tests/chrome/`).** `pnpm check:chrome` builds, then drives the unpacked
  build over CDP, with `api.anthropic.com` intercepted in the service worker and answered by a
  canned stream (no key, no network). Not in `pnpm check`: it needs Chrome and takes minutes.
- **A component test can put something between a message and the render (`tests/ui-harness.ts`,
  Kit A.1).** `emit` and `unmount` wrap `act()`, which renders and runs every effect before it
  returns, so a test written with them alone cannot see a defect that lives between the two:
  the save lost on a fast close passed every such test. `deliver` and `unmountNow` do the same
  without `act()`. Called together inside one `act()` they are "the stream ends and the popover
  closes in one tick"; called outside it, Preact renders in a microtask and runs effects after
  a frame, as in a browser (`App.test.ts` closes with Escape in that gap).
- **Formatting is checked, not only fixed (`pnpm format:check`, Kit A).** `prettier --check .`
  runs in `pnpm check` after lint, so a commit cannot leave a file that `pnpm format` would
  change. Prettier follows `.gitignore`, so `.output/` and `.agent/` are not read.
- **A script's test sits beside the script (`scripts/*.test.mjs`, Phase 10).** Vitest includes
  `scripts/**/*.test.mjs` besides `src/**/*.test.ts`. The scripts are plain Node modules outside
  the TypeScript project, so their tests are plain modules too; a `.ts` test importing an `.mjs`
  script would need `allowJs` or a declaration file for one helper.

## Release

- **The store documents are held to the code (Phase 10).** `docs/PRIVACY.md` was written from
  the source, statement by statement: the one `fetch` (`claude-client.ts`), what the two request
  builders put into a request, what `settings.ts`, `store.ts` and `db.ts` keep, which controls
  delete what. Two things the plain summary "only when you ask a question" would get wrong are
  in it on purpose: "Test connection" on the settings page also calls the API (a fixed message,
  the key, nothing of the user's), and on claude.ai the conversation around a selection is read
  when the text is selected, before anything is asked. The policy has no links and names
  Anthropic's terms without one. `docs/STORE_LISTING.md` is one fenced block per dashboard
  field so a field is pasted, not retyped; its test instructions quote the labels of the build.
- **The zip is inspected, not the build folder (`docs/RELEASING.md`).** The store reviewer gets
  the zip and compares its manifest with the published version's. The inspection looks for an
  API key by the string `sk-ant-`: the zip has that string five times and all five are
  `sk-ant-...`, the placeholder of the key field (two locale catalogs, three bundles with the
  English fallback), as 1.1.0 had. So the rule is "nothing longer than the placeholder", not
  "no match". Since Kit A the inspection is a script, `scripts/agent/release-check.mjs`
  (`agent.md`); `RELEASING.md` keeps the commands it stands for.
- **Store screenshots are cut by maths of our own (`scripts/screenshots.mjs`).** The script
  works out the largest centred part of a capture with the proportions of 1280×800
  (`coverRegion`), extracts it and scales it to exactly that size, instead of leaving the cut to
  sharp's `fit: 'cover'`: the function that decides what is kept is the one the unit test
  covers. Transparency is flattened onto white and the output is forced to sRGB, so a greyscale,
  palette or 16-bit capture also comes out as 24-bit RGB; the script reads the PNG header of
  each file it wrote (bit depth 8, colour type 2) and stops if it is anything else. Inputs are
  taken in name order with numbers compared as numbers ("2" before "10"). A screenshot left
  over from a run with more captures is reported, not deleted. The captures show real
  conversations and documents, so `docs/store/` is gitignored.
