# Real-Chrome checks

These scripts load the unpacked build in a real, headless Chrome with a throwaway profile and
drive it like a user: file drops, clicks, keys, wheel, reloads. They cover what unit tests on
happy-dom cannot: pdf.js rendering, file handles, the extension's own network traffic, the
toolbar icon.

```sh
pnpm check:chrome          # builds, then runs every suite
node tests/chrome/run.mjs reader   # one suite against the existing build
node tests/chrome/run.mjs --suite reader --suite find   # the same as a flag, repeatable
node tests/chrome/run.mjs --suite reader --grep "recent files"   # judge part of a suite
```

They are not part of `pnpm check`: they need Chrome, take a few minutes and open real windows
off screen. Run them before tagging a phase that touches the reader or the shared UI.

## Part of a run

A suite is named as a bare argument or with `--suite <name>`; both may be repeated and mixed,
and the suites run in the order given. `--grep <text>` narrows what the run is judged by to the
checks whose title contains the text (case matters); it may be repeated, and a check that
contains any of the texts counts. Only those checks are printed and only they decide the exit
code. A run in which no title matched ends with exit code 2.

`--grep` does not skip the other checks of the suite: they still run, unprinted. The checks of
a suite build on each other (one opens the document the next one scrolls, a later one expects
the recent files the earlier ones left), so a check started alone would fail for want of what
came before it, and a rerun of a flaky check would then look like a real failure. What `--grep`
saves is reading, not time: name the suite as well, or every suite runs. Progress on stderr
shows every check as it runs.

## What you need

- Google Chrome. The scripts look in the usual install locations; set `CHROME_PATH` to use
  another one. Checked with Chrome 157.
- Nothing else. No API key is used and no network access is needed: the checks open only pages
  of the extension itself, plus a stand-in for claude.ai that the script answers locally.
  Requests to the Anthropic API are intercepted in the service worker and answered by the
  script with a canned stream.

## Files

| File              | What it is                                                                    |
| ----------------- | ----------------------------------------------------------------------------- |
| `run.mjs`         | Entry point. Runs the suites, prints one line per check, writes the report    |
| `harness.mjs`     | Paths, Chrome lookup, the `check` / `skip` / `expect` runner                  |
| `cdp.mjs`         | Chrome DevTools Protocol driver over a pipe: launch, pages, input, network    |
| `reader-page.mjs` | Driving the reader page: open by drop, select a line, click by text or title  |
| `reader-ui.mjs`   | Driving the shared toolbar and popover in the reader; the fake API stream     |
| `reader.mjs`      | The PDF reader as a plain reader                                              |
| `claude.mjs`      | The claude.ai UI on a stand-in page: its colours against a stored baseline    |
| `ask.mjs`         | Side questions in the reader: request body, follow-ups, regions, theme        |
| `threads.mjs`     | Saved threads in the reader: history, marks, reload, toolbar icon, options    |
| `find.mjs`        | Finding one's way in the reader: the find bar, the outline sidebar, shortcuts |
| `related.mjs`     | "Whole document" on a long document: reading ahead, related pages, caching    |

The `ask`, `threads` and `related` suites answer every call to `api.anthropic.com` themselves
(`interceptApi` in `cdp.mjs`) and assert on the request bodies they captured. Three of those
bodies are written, with image data elided and page text shortened, to `.output/chrome-check/`:
`ask-request.json` (a text Explain), `ask-region-request.json` (a region Explain) and
`related-request.json` (an Explain with related pages). The `find` suite asks no question, so
it needs no API at all.

`find` counts what it expects with pdf.js in Node (`matchesPerPage`): the number of matches the
find bar must show is worked out from the fixture itself, not copied from a run.

`related` generates its own 600-page document (`big-600-related.pdf`, kept between runs) with
`scripts/fixtures.mjs --plant`: one phrase stands on page 300 and on page 41, one word of it on
page 555, so there is exactly one right answer to "which far pages are related".

`related` also holds the check behind a sentence of the privacy policy (Phase 10): a recent file
removed in a second tab loses every row of its cached page text, the tab that still shows it
cannot put the text back, its side questions stay, and the file opened again is read anew. It
sits there because that suite runs with "PDF context" at the whole document, where the reader
caches the text of every page without being asked.

`claude-colours.json` is that baseline: the computed colours of every part of the toolbar and
popover, in light and in dark, including hover states. A change to `src/ui/styles.css` that is
not meant to alter claude.ai must leave it passing. When a colour change on claude.ai is
intended, record a new baseline with `node tests/chrome/run.mjs claude --record` and review the
diff of the JSON file.

Output goes to `.output/chrome-check/` (git-ignored): `report.json` with the facts each check
recorded, `shots/` with screenshots, the browser profiles and a generated 600-page PDF.

## Result for scripts

Every run also writes `.agent/chrome/last-run.json` (git-ignored), which
`scripts/agent/verify.mjs` reads instead of parsing what was printed:

```json
{
  "startedAt": "2026-12-25T05:10:44.120Z",
  "chromeVersion": "Chrome/159.0.8154.60",
  "suites": [
    {
      "name": "reader",
      "checks": [
        { "title": "text PDF opens by drop and page 1 renders", "status": "pass", "ms": 932 },
        { "title": "…", "status": "fail", "ms": 2456, "error": "expected: …" },
        { "title": "…", "status": "skip", "ms": 0, "reason": "tests/chrome/samples/… missing" }
      ]
    }
  ]
}
```

`status` is `pass`, `fail` or `skip`; `error` is there for a failure and `reason` for a skip.
`checks` holds the checks the run was judged by, so with `--grep` only the selected ones, and
the suite then also has `unjudged`, the number of checks that ran beside them. A suite that
broke outside any check has `fatal` with the error; so has the file itself when a suite could
not start at all (Chrome not found). The file is rewritten by each run, a partial one
included, and is not written when the run stops before any suite: an unknown suite name, or
no build. `report.json` stays what it was, the full detail of every check that ran.

## Optional samples

Five checks need PDFs that are not ours to commit. Put them in `tests/chrome/samples/`
(git-ignored) and the checks run; without them they are reported as skipped. `spec-756.pdf`
serves three of them: opening a large real file (`reader`), its outline (`find`), and the time
and memory of reading its whole text in the background (`related`).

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
- **pdf.js's link service moves the focus to the destination page a moment later**, when that
  page's text layer is drawn, and the browser scrolls a focused element into view. A check that
  follows a link or an outline entry and navigates again at once is pulled back to the first
  place. (The outline no longer uses the link service for this reason.)
- **A document that was open before comes back where it was left.** `openByDrop` waits for
  page 1 to be painted; a file that an earlier check left on page 7 never paints page 1. Leave
  the document on page 1, or wait for the name and any painted page instead.
- **`clientWidth` of the viewer is without its scrollbar.** Compare `getBoundingClientRect()`
  with the window when the question is how much room the viewer has.
- **A sampler inside the page can miss the last state.** A check that records what the UI said
  on a timer should take one more sample when it stops the timer.
- **The page cache is written in batches.** Right after a question the count of stored pages
  may be behind what has been read; wait for the number, do not read it once.
- **A painted page has no text layer yet.** pdf.js draws the canvas first, then fetches the
  text and attaches the whole text layer at once. `openByDrop` waits for the canvas; a drag
  that follows at once finds no line to drag over (`TypeError … reading
'getBoundingClientRect'`). On a quiet machine the layer is there a few milliseconds later
  and the check wins the race; beside a CPU burner with three times as many threads as the
  machine has, it lost one time in ten. `dragSelect` waits for the line it is asked to
  select.
- **A Chrome that was told to end can outlive the run by minutes.** On a machine under heavy
  load `kill()` returns at once and the browser, with the processes it started, is still
  there seconds later, holding its profile folder: 205 s in one measurement. `close()` waits
  for the process to be gone, within limits; `freshDir` does not wait for a folder it cannot
  empty but uses a sibling (`profile-reader.<time>`) for that run. Without that, a run started
  right after another one, which every rerun of a flaky check is, died on `EPERM` before its
  first check. Every run starts by removing the siblings that earlier runs left, of whichever
  suite (`sweepLeftovers`, called by `run.mjs`; one line on stderr says how many); one that is
  still held stays for the next run. Until Kit A.1 only `freshDir` removed them, and only
  those of the name it was asked for, so a leftover of `related` outlived every run of the
  other suites.
- **A tab that a click opens is there when Chrome has made it, not after a second.** Four
  checks of `reader` click something that opens a tab and count the tabs afterwards. They
  used to sleep for a fixed time first (0.9 to 1.2 s). Beside a busy processor the tab of the
  toolbar icon and the tab of the popover's PDF reader button came later than that in most
  runs (6 and 7 of 8): the worker first asks the tab for its history and opens the reader only
  when nobody answers. `waitTargets` waits for the count, with a message that says how many
  tabs there were. What must _not_ have opened (a second tab, the options page) cannot be
  waited for, so `noSoonerThan` lets the rest of the old time pass before that is judged: no
  check decides an absence earlier than it did.
- **A UI that has just appeared has not run its effects.** Preact runs them one frame and one
  timer after the render, so the content script's UI does not listen for a selection the
  moment `<subthread-ui>` is in the page. `framePainted` waits for a frame and a timer of its
  own, asked for after the UI appeared and therefore run after the UI's; it also stands for
  "laid out", before a box is measured.
- **A wait that runs out says what the reader shows** (`waitShowing`, used by `openByDrop`):
  the name of the open document, the page, the pages that are painted, whether a file is
  still opening, the error on screen, and whether the tab is visible. A run nobody watched
  can then be read without running it again.
- **A drop the reader does not take is opened by Chrome itself, in a tab of its own.** It
  reads like this: `timeout waiting for: open text.pdf | the page shows
{"name":"outline.pdf", …, "visible":"hidden"}`: the document from before, in a tab that is
  no longer in front. At the moment of a drop Chrome looks once more at what is under the
  pointer. If that is another element than at the last `dragover` (the text layer of a page
  has arrived, a page was redrawn after a zoom or after the sidebar closed), it fires
  `dragenter` for the new element where `dragover` would have been. The reader cancels
  `dragover` and `drop` but not `dragenter`, so Chrome takes the drop as refused, never fires
  `drop`, and opens the file in a new foreground tab. A person rarely drops a file within
  milliseconds of the page changing under it; a check that opens one file right after another
  does (`find`: one full run in about ten on a quiet machine; `reader` beside a burner: see
  `docs/architecture/agent.md`). It is a weakness of the reader (`onDragEnter` in
  `src/entrypoints/reader/App.tsx`), not of the checks, and they were left as they are: with
  `dragenter` cancelled as well, the same sequence opens the file. Sending `dragOver` twice
  does not help, the change that matters is the one between the last `dragOver` and the drop.
- **Start a background load from a script that also stops it.** A burner started with `&` in
  Git Bash was not ended by `kill $!` (the shell's pid is not the Windows one) and kept the
  machine busy through the next runs.
- If a run seems to hang for hours, check the timestamps: a laptop that went to sleep looks
  exactly like that.
