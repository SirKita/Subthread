# Real-Chrome checks

These scripts load the unpacked build in a real, headless Chrome with a throwaway profile and
drive it like a user: file drops, clicks, keys, wheel, reloads. They cover what unit tests on
happy-dom cannot: pdf.js rendering, file handles, the extension's own network traffic, the
toolbar icon.

```sh
pnpm check:chrome          # builds, then runs every suite
node tests/chrome/run.mjs reader   # one suite against the existing build
```

They are not part of `pnpm check`: they need Chrome, take a few minutes and open real windows
off screen. Run them before tagging a phase that touches the reader or the shared UI.

## What you need

- Google Chrome. The scripts look in the usual install locations; set `CHROME_PATH` to use
  another one. Checked with Chrome 157.
- Nothing else. No API key is used and no network access is needed: the checks open only pages
  of the extension itself, plus a stand-in for claude.ai that the script answers locally.
  Requests to the Anthropic API are intercepted in the service worker and answered by the
  script with a canned stream.

## Files

| File              | What it is                                                                   |
| ----------------- | ---------------------------------------------------------------------------- |
| `run.mjs`         | Entry point. Runs the suites, prints one line per check, writes the report   |
| `harness.mjs`     | Paths, Chrome lookup, the `check` / `skip` / `expect` runner                 |
| `cdp.mjs`         | Chrome DevTools Protocol driver over a pipe: launch, pages, input, network   |
| `reader-page.mjs` | Driving the reader page: open by drop, select a line, click by text or title |
| `reader-ui.mjs`   | Driving the shared toolbar and popover in the reader; the fake API stream    |
| `reader.mjs`      | The PDF reader as a plain reader                                             |
| `claude.mjs`      | The claude.ai UI on a stand-in page: its colours against a stored baseline   |
| `ask.mjs`         | Side questions in the reader: request body, follow-ups, regions, theme       |
| `threads.mjs`     | Saved threads in the reader: history, marks, reload, toolbar icon, options   |

The `ask` and `threads` suites answer every call to `api.anthropic.com` themselves
(`interceptApi` in `cdp.mjs`) and assert on the request bodies they captured. `ask` writes two
of them, with image data elided and page text shortened, to `.output/chrome-check/`:
`ask-request.json` (a text Explain) and `ask-region-request.json` (a region Explain).

`claude-colours.json` is that baseline: the computed colours of every part of the toolbar and
popover, in light and in dark, including hover states. A change to `src/ui/styles.css` that is
not meant to alter claude.ai must leave it passing. When a colour change on claude.ai is
intended, record a new baseline with `node tests/chrome/run.mjs claude --record` and review the
diff of the JSON file.

Output goes to `.output/chrome-check/` (git-ignored): `report.json` with the facts each check
recorded, `shots/` with screenshots, the browser profiles and a generated 600-page PDF.

## Optional samples

Three checks need PDFs that are not ours to commit. Put them in `tests/chrome/samples/`
(git-ignored) and the checks run; without them they are reported as skipped.

| File                    | Used for                    | Source                                                                             |
| ----------------------- | --------------------------- | ---------------------------------------------------------------------------------- |
| `perf_codecs_jpx.pdf`   | JPEG 2000 through wasm      | `test/pdfs/perf_codecs_jpx.pdf` in the mozilla/pdf.js repository                   |
| `perf_codecs_jbig2.pdf` | JBIG2 through wasm          | `test/pdfs/perf_codecs_jbig2.pdf` in the mozilla/pdf.js repository                 |
| `spec-756.pdf`          | A real 756-page, 22 MB file | `PDF32000_2008.pdf` from Adobe's PDF standards page, saved under this shorter name |

## Things that cost a debugging round

- **Sample files must not live under AppData.** Chrome refuses to read through a stored file
  handle in the folders it protects, and on Windows the system temp folder is one of them. That
  is why the work directory is inside the project.
- **Bring a tab to the front before judging what it painted.** A background tab gets no
  animation frames, so pdf.js draws nothing there. `page.front()` and `page.reload()` do this.
- **`data-loaded="true"` on a pdf.js page means drawing has started.** Finished is: that
  attribute, no `loadingIcon` class, and a canvas inside `.canvasWrapper`.
- **After a plain reload a stored file handle reports `prompt`.** To test "access still
  granted", keep the same file open in a second reader tab.
- **A permission prompt cannot be answered in headless Chrome.** It stays pending. The click
  that would trigger one is covered by unit tests with fake handles (`files.test.ts`).
- **pdf.js answers `copy` on the text layer and stops the event there.** Listen on the
  `.textLayer` element itself to see what was put on the clipboard.
- **Files are opened with a simulated drop** (`Input.dispatchDragEvent`), which yields real file
  handles. The file picker cannot be driven.
- **The toolbar icon is clicked with `chrome.action.onClicked.dispatch(tab)`** in the service
  worker.
- **claude.ai is never contacted.** `openFakeSite` answers every request for that origin with
  local HTML, so the content script runs on its real origin without the network.
- **Pressing the mouse on text that is already selected drags that text** instead of starting a
  new selection. Clear the selection before selecting the same line again.
- **Chrome reports an intercepted request twice** in the network log (as sent, then as answered
  by the script). Count request ids, not events.
- **The shared UI looks at the selection 100 ms after every mouse release**, including the
  release of a click on a toolbar button. A check that acts faster than a person does can run
  into that timer; it is how the race with a quickly drawn region was found.
- **A click lands where the element is, also when that is below the fold.** `clickText` scrolls
  its target into view first; the options page grew past the window once.
- If a run seems to hang for hours, check the timestamps: a laptop that went to sleep looks
  exactly like that.
