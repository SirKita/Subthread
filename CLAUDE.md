# CLAUDE.md — Subthread

Orientation for Claude Code sessions in this repo. Read this before touching code, then the
architecture file for the area you are about to touch (table below).

## What this is

Subthread is a Chrome MV3 extension for claude.ai: highlight a phrase in a message, get an
Explain/Ask toolbar, and stream a side answer into a small popover without touching the main
conversation. Answers come from the Anthropic Messages API with the user's own key (BYOK);
follow-ups stay in the popover and threads are saved to a local, per-conversation history.

Since 1.2.0 it also has a PDF reader page (`reader.html`, pdf.js): open, render, navigate, zoom,
remember, recents, dark mode, two-page. Since 1.3.0 a text selection there gets the same
Explain/Ask toolbar and popover, with pages around the highlight as context. Since 1.4.0 a region
can be drawn on a page, threads are saved per document and marked on the pages. Since 1.5.0 the
reader has search, an outline sidebar and keyboard shortcuts, and a "Whole document" question
about a document too large to send whole also carries related pages from elsewhere in it.
2.0.0 is the first store release with the reader (the store had 1.1.0).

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

- `wxt.config.ts`, `package.json`, `pnpm-workspace.yaml` — manifest, scripts, build settings.
- `public/_locales/<lang>/messages.json` — every user-visible string (en, de).
- `src/entrypoints/` — `background.ts` (service worker), `claude.content.ts` (content script on
  claude.ai), `options/` (settings page), `reader/` (PDF reader page).
- `src/lib/api/` — Messages API client, SSE parser, chat and document prompts.
- `src/lib/messaging/` — messages and the streaming port between pages and the worker.
- `src/lib/context/` — the claude.ai DOM adapter and the token budget.
- `src/lib/storage/`, `src/lib/history/` — settings; saved threads and what a surface with a
  history provides.
- `src/lib/reader/` — everything behind the reader page: pdf.js, IndexedDB, context, marks.
- `src/ui/` — the shared toolbar and popover, mounted by both surfaces through a `Surface`.
- `tests/` — Vitest setup and fakes; `tests/chrome/` — real-Chrome suites (`pnpm check:chrome`).
- `scripts/` — `icons.mjs` (PNG icons), `fixtures.mjs` (the PDFs in `tests/fixtures/`),
  `screenshots.mjs` (store screenshots from `docs/store/raw/`, gitignored), `agent/` (`verify.mjs`,
  `release-check.mjs`: checks with evidence in `.agent/`, gitignored; `guard-rules.mjs`;
  `review-prep.mjs` and `drill.mjs` for the reviewer; `plan.mjs` for a run).
- `.claude/` — `settings.json` and `hooks/guard.mjs` (the guard), `agents/reviewer.md` (the
  reviewer subagent), `skills/run-plan/` (the hands-off run).
- `docs/plans/` — plans for hands-off runs: template, sample, and per run the plan, its
  progress file and its report.
- `docs/architecture/` — files and decisions per area (next section). `docs/dom-docs/` —
  claude.ai DOM dumps. `docs/PRIVACY.md`, `docs/STORE_LISTING.md` — store-facing docs.
  `docs/RELEASING.md` — the release checklist.

## Architecture files

Each lists the files of its area and every non-obvious decision with its reason. Read the one
for your area before changing code there; a change to `src/ui/` concerns all three.

| Before touching                                                                   | Read                          |
| --------------------------------------------------------------------------------- | ----------------------------- |
| `src/lib/api/claude-client.ts`, `sse.ts`, `errors.ts`, `src/lib/messaging/`       | `docs/architecture/shared.md` |
| `src/ui/` (toolbar, popover, `Surface`, `mountUi`, styles and themes)             | `docs/architecture/shared.md` |
| `src/lib/history/`, `src/lib/storage/`, `src/entrypoints/options/`                | `docs/architecture/shared.md` |
| `public/_locales/`, `src/lib/i18n.ts`, `wxt.config.ts`, `tests/`, `tests/chrome/` | `docs/architecture/shared.md` |
| `src/entrypoints/claude.content.ts`, `src/lib/context/`, `src/lib/api/prompts.ts` | `docs/architecture/chat.md`   |
| `src/ui/input-guard.ts`, claude.ai selectors, `docs/dom-docs/`                    | `docs/architecture/chat.md`   |
| `src/entrypoints/reader/`, `src/lib/reader/`, `src/lib/api/document-prompts.ts`   | `docs/architecture/reader.md` |
| pdf.js, the reader database, PDF context, regions, threads, marks, fixtures       | `docs/architecture/reader.md` |
| `scripts/agent/`, `.agent/`, `.claude/`                                           | `docs/architecture/agent.md`  |

## Workflow

- `pnpm check` (typecheck + lint + format check + test) must pass before every commit. Two
  exceptions, on a `run/*` branch only: a phase's tests commit (typecheck, lint and format check
  pass; only the new tests fail) and a `wip(run): halted, not reviewed` commit.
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
- Git tags `phase-0` … `phase-10` mark accepted states. A tag may be moved only for a hotfix to
  that same phase before the next phase starts; after that it is frozen. No tags during a
  hands-off run: a phase is tagged only after Kita has accepted the run.
- A store release follows `docs/RELEASING.md` step by step and its commit also gets a
  `v<version>` tag. `docs/PRIVACY.md` must stay true of the code: a change to what is sent,
  read or stored updates it in the same phase.
- `pnpm check:chrome` must pass before tagging a phase that touches the reader or the shared UI.
- The guard (`.claude/`, `scripts/agent/guard-rules.mjs`) blocks destructive and out-of-bounds
  actions, more of them on `run/*` branches. A block is a rule, not a fault to work around. Start
  sessions at the repository root. Rules, gaps, the way out: `docs/architecture/agent.md`.
- The reviewer (`.claude/agents/reviewer.md`: Read, Grep and Glob only) judges one finished
  phase of a hands-off run against its plan, from the folder that
  `node scripts/agent/review-prep.mjs` writes. `pnpm drill` builds the two phases that show
  whether it still catches problems without false alarms: run a drill whenever the reviewer
  changes. Contract, drill, scoring and the answer-key rule: `docs/architecture/agent.md`.
- A hands-off run is started by a person with `/run-plan <plan>` (`.claude/skills/run-plan/`):
  it builds an approved plan phase by phase on `run/<slug>`. How plans are written and run:
  `docs/plans/README.md`.
- Status reports go to the CTO, sections in order: files changed (one line each); new/changed
  exported signatures; test results; deviations from the brief and why; unsure/guessed (be
  specific); dependencies wanted but not added; plus anything the brief asked to see verbatim.
- `CLAUDE.md` stays under 150 lines: what the product is, hard constraints, the top-level map,
  the table of architecture files, workflow, deferred items. Detail (files, decisions and their
  reasons) lives in `docs/architecture/`, which has no line cap. Never shorten a rationale.
- A phase updates the architecture file for the area it touched.
- Dev loop: `pnpm dev` (temp profile, hot reload), or `pnpm build` and load `.output/chrome-mv3` unpacked.

## Known deferred items

- `zod` at the message boundary (`protocol.ts` messages are cast, not validated).
- `@floating-ui/dom` for placement (hand-rolled today in `Popover.tsx`, `Toolbar.tsx`, `position.ts`).
- Passive row cache for the virtualized transcript: backlog, not planned.
- storage.local is readable by content scripts; key isolation is by code path. Hardening: route
  history through the background and set the access level to trusted contexts.
- Reader: password-protected PDFs; touch pinch; region select is mouse only; threads are capped
  per document (500), not across documents.
- Reader, from Phase 9: search has no whole-word or accent-sensitive option; the outline tree
  has no arrow-key navigation (Tab reaches every entry); related pages use an English stopword
  list only; the reader's strings are English only (German lags).
- Store, from Phase 10: the detailed description is English only (the German summary comes from
  the package). The structure-dump hotkey on claude.ai (`Ctrl/Cmd+Shift+D`: tags, attributes and
  text lengths to the clipboard, never text) ships in release builds, as in 1.1.0.
- Reader, from Kit A.1: a file dropped while the page under the pointer is being redrawn is
  not taken, and Chrome opens it in a tab of its own (`onDragEnter` does not cancel the event;
  `tests/chrome/README.md`). The recent files have twice shown another page than the one
  `mixed-sizes.pdf` was left on (7 for 6 the time the check could say which); unexplained
  (`docs/architecture/agent.md`).
