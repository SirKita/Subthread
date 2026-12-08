# Subthread

Chrome extension (MV3) for claude.ai: highlight a phrase in a Claude response, get a mini-toolbar
with **Explain** / **Ask**, and stream the answer into a small popover — a subthread beside the
main conversation, without touching it. Follow-ups continue in the same popover, and threads are
saved to a local history per conversation. Answers use your own Anthropic API key (BYOK).

It also carries a PDF reader page of its own. The same Explain / Ask works there on text you
select in a PDF and, since 1.4.0, on a region you draw on a page (a figure, a table, a scan), with
the pages around it as context. Side questions about a PDF are saved per document and marked on
its pages. Since 1.5.0 the reader has search, an outline sidebar and keyboard shortcuts. 2.0.0 is
the first release for the Chrome Web Store that contains the reader.

## Prerequisites

- Node 18+ and [pnpm](https://pnpm.io)

## Commands

| Command            | What it does                                                           |
| ------------------ | ---------------------------------------------------------------------- |
| `pnpm install`     | Install dependencies (runs `wxt prepare` to generate `.wxt/` types)    |
| `pnpm dev`         | Dev mode — builds and opens a browser with the extension loaded        |
| `pnpm build`       | Production build to `.output/chrome-mv3`                               |
| `pnpm zip`         | Store-uploadable zip in `.output/`                                     |
| `pnpm icons`       | Re-render `public/icon/source.svg` to the manifest PNG sizes           |
| `pnpm fixtures`    | Regenerate the PDF test fixtures in `tests/fixtures/`                  |
| `pnpm screenshots` | Turn the captures in `docs/store/raw/` into 1280×800 store screenshots |
| `pnpm test`        | Run the unit tests once (Vitest)                                       |
| `pnpm typecheck`   | `tsc --noEmit`                                                         |
| `pnpm lint`        | ESLint                                                                 |
| `pnpm check`       | typecheck + lint + test                                                |

`pnpm check:chrome` builds and then drives the unpacked extension in a real, headless Chrome
(the reader, a stand-in claude.ai page, side questions in the reader with the API answered
locally). It needs Chrome, takes a few minutes and is not part of `pnpm check`; see
[tests/chrome/README.md](tests/chrome/README.md).

## Load the unpacked extension

1. `pnpm build`
2. Open `chrome://extensions` and enable **Developer mode** (top right)
3. Click **Load unpacked** and select the `.output/chrome-mv3` directory

(`pnpm dev` does this automatically in a temporary browser profile, with hot reload.)

## Configure the API key & test the connection

1. On `chrome://extensions`, find **Subthread** → **Details** → **Extension options**
   (or right-click the extension icon → Options)
2. Paste your Anthropic API key — create one at
   <https://platform.claude.com/settings/keys> — pick a model, and click **Save**
3. Click **Test connection**. On success you'll see `OK — <model>` with the model's reply;
   on failure you'll see the error kind (`auth`, `rate_limit`, `credit`, `server`, `network`,
   `unknown`) and message.

The key lives only in `chrome.storage.local` and is read only by the background service worker.
The extension's sole network destination is `https://api.anthropic.com`.

## Using it

Select text in a Claude response on claude.ai → **Explain** streams immediately, **Ask** takes a
question first. Ask follow-ups in the same popover. On a claude.ai tab the toolbar icon (or the ☰
button in the popover) opens the saved history for the current conversation. On a PDF reader tab
it opens the history of the open document.

Answers may search the web when the question needs current or verifiable specifics (Anthropic's
server-side web search, at most three searches per answer, about a cent each on your key); the
popover shows "Searching the web…" meanwhile and a **Sources** line of cited domains under the
answer. Turn it off with "Allow web search for side questions" in the settings.

Dev helpers: `Ctrl/Cmd+Shift+D` with a selection copies a structure-only DOM dump (lengths, never
text) for selector calibration; set `DEBUG = true` in `src/entrypoints/claude.content.ts` or
`src/ui/input-guard.ts` for verbose logging with a `[subthread]` prefix.

## PDF reader

Open it with the toolbar icon on any tab that is neither claude.ai nor the reader itself, with
**Open PDF reader** on the settings page, or with the page button in the popover header on
claude.ai. It opens in a new tab.

- **Opening:** drop a PDF anywhere on the page, or use **Open PDF** (`Ctrl/Cmd+O`). The file is read
  from your disk: pdf.js and everything it needs (fonts, character maps, image decoders) ship
  inside the extension. Opening and reading a PDF sends nothing anywhere.
- **Side questions:** select text on a page and choose **Explain** or **Ask**, as on claude.ai.
  The answer streams into a popover next to the selection, follow-ups stay in it, and the popover
  follows the reader's theme. The passage stays tinted while you ask.
- **Regions (1.4.0):** for a figure, a table, an equation or a scanned page, press **Select
  region** in the toolbar and drag a rectangle on a page; Explain / Ask appear next to the box.
  Escape leaves the mode. The region is sent as a picture rendered from the PDF itself, so it is
  sharp whatever the zoom.
- **What is sent, and when:** only when you click Explain or submit a question, the extension
  sends this to the Anthropic API with your key: your highlight (or the picture of your region),
  a picture of the page you are on, and the text of the pages around it. A page without a text
  layer (a scan) is sent as a picture instead, at most 20 pictures per question. **PDF context**
  in the settings sets how many pages go along: 1, 3, 5 (default), 10, 20, or the whole document.
  A document too large to send whole goes as many nearby pages as fit, more of them before your
  page than after it, and the popover says which pages were used. A page picture costs about
  2,200 to 2,500 input tokens. Follow-ups, and further questions on the same page, resend the
  same pages unchanged, so the API can serve them from its prompt cache at a reduced price.
- **Related pages (1.5.0):** with **PDF context** set to the whole document, a document too large
  to send whole no longer sends nearby pages only. About two thirds of the room go to the pages
  around yours as before; the rest goes to the first two pages of the document and to the pages
  elsewhere that best match the words of your highlight and your question. The popover says so:
  "Used pages 264–318 and 4 related pages." To find those pages the reader reads the text of the
  whole document in the background while that setting is on; this happens on your device, and
  nothing is sent before you ask. A question asked before it is done waits and shows "Reading the
  document… 312 of 756".
- **History and marks (1.4.0):** side questions are saved per document, on this device. What is
  stored is a reference (the page, the place on it, your quote, the questions and answers), never
  page text or pictures. The ☰ button in the popover, or the toolbar icon on a reader tab, lists
  the threads of the open document with their page; opening one scrolls to it, and a follow-up
  builds its context again from the PDF. Saved passages are tinted on the page, saved regions
  outlined, and each thread has a small marker in the right margin: hover for the question,
  click to reopen. **Show marks** in the layout menu hides them. Threads stay when a file leaves
  the recent files and come back when the same file is opened again. The history count and
  **Clear all history** on the settings page cover these threads too.
- **Reading:** continuous scroll, selectable text, working links (links that leave the document
  open in a new tab). Page field with previous and next, zoom buttons and a zoom menu (Automatic,
  Fit width, Fit page, 50% to 300%), and a layout menu (single page, two pages, two pages with the
  cover alone).
- **Search (1.5.0):** `Ctrl/Cmd+F` or the magnifier opens a find bar under the toolbar. It
  searches as you type, highlights every match and shows the count ("3 of 41"); Enter or `F3`
  goes to the next match, with Shift to the previous one, and **Aa** matches case. Selected text
  under 100 characters starts the bar. Escape closes it and clears the highlights. Pages that
  are pictures without text cannot be searched; the bar says how many there are.
- **Outline (1.5.0):** the button at the left of the toolbar, or `O`, shows the document's
  outline as a tree in a sidebar. Click an entry to go there; the entry for the section you are
  reading is marked. Whether the sidebar is open is remembered. On a narrow window it lies over
  the page.
- **Keyboard and mouse:** `Ctrl/Cmd` with `+`, `-` and `0` zoom the document instead of the
  browser. `Ctrl/Cmd` + wheel and a trackpad pinch zoom around the pointer. Arrow keys, Page
  Up/Down, Space, Home and End scroll as usual. `R` starts **Select region** and `O` toggles the
  outline while you are not typing. Escape closes one thing per press: the popover first, then
  region select, then the find bar. **Keyboard shortcuts** in the layout menu lists them all.
- **Remembering:** page, position, zoom and layout are saved per document and restored when it is
  opened again. The empty reader lists up to 20 recent files with the page reached. The reader keeps
  a handle to each file, not a copy, so Chrome may ask once for access when a recent file is
  reopened, or after the tab is reloaded. Removing a file from the recent files, or **Clear
  recent files**, also deletes the page text the reader cached for it; side questions about it
  stay until you clear them.
- **Theme:** the toolbar button switches between following the system, light and dark.

Known limitations in 2.0.0:

- A region is drawn with the mouse; there is no keyboard or touch way to draw one yet.
- Threads are tied to the exact file: an edited or re-saved copy of a PDF is a different document
  and starts with an empty history.
- Dark mode darkens a page by inverting it, so photos and figures are inverted too, and text edges
  can show faint colour fringes on some displays.
- Password-protected PDFs are not supported yet. Forms cannot be filled in and annotations cannot
  be edited.
- Search has no whole-word option and ignores accents. The outline tree is reached with Tab,
  not with arrow keys.
- Related pages are found by matching words, with an English list of filler words: a question
  in another language still works, but small words of that language count as search terms.
- A file dropped from a folder Chrome protects (for example the temp folder, where mail programs
  often put attachments) opens normally but cannot be reopened from the recent files with one
  click: Chrome refuses the stored handle there, so the reader asks you to pick the file again.

## Testing a locale

The UI follows the browser's UI language (`chrome.i18n`). English and German ship today, in
`public/_locales/<lang>/messages.json`; answers themselves follow the conversation's language, not
the browser's. English is the reference catalog and German may lag behind it: the PDF reader is
English only for now. To check a locale, start Chrome in that language and load the unpacked build:

- Windows: `chrome.exe --lang=de --user-data-dir=%TEMP%\chrome-de` (a fresh profile, so the
  language is not cached from an earlier run)
- Linux: `google-chrome --lang=de --user-data-dir=/tmp/chrome-de`
- macOS ignores `--lang`: set the system language under System Settings → General → Language &
  Region and restart Chrome
- `pnpm dev`: add `webExt: { chromiumArgs: ['--lang=de'] }` to `wxt.config.ts` (or to a local
  `web-ext.config.ts`) for the temporary profile it launches

Both surfaces must switch: the options page (tab title, labels, help text, buttons) and the content
UI on claude.ai (toolbar, popover placeholders and tooltips, history list, error messages). A key
missing from the active locale falls back to English and, in dev builds, logs one
`[subthread] i18n` warning per key in the console.

## Releasing

[docs/RELEASING.md](docs/RELEASING.md) is the checklist for a store release: version, checks,
the zip and its inspection, tags, the live privacy policy, the dashboard. The texts to paste into
the dashboard are in [docs/STORE_LISTING.md](docs/STORE_LISTING.md) and the privacy policy is
[docs/PRIVACY.md](docs/PRIVACY.md). `pnpm screenshots` turns the captures in `docs/store/raw/`
(gitignored) into the five 1280×800 screenshots the store asks for.
