# Architecture: verification tooling

The scripts an agent, or a person, runs to find out whether the working tree is sound and
whether a commit can be released, and the folder they leave their evidence in. They are
deterministic: they run the same commands in the same order every time, keep the raw output,
and say pass or fail. Nothing here configures Claude Code (there is no `.claude/` folder in
the repository). No line cap: a decision is written down in full.

## Files

- `scripts/agent/verify.mjs` — one verification run: `pnpm typecheck`, `pnpm lint`,
  `pnpm format:check`, `pnpm test`, then `pnpm check:chrome`, with the flake rule for the
  Chrome checks. Writes `.agent/verify/<label>/`. `verify.test.mjs` covers its pure parts.
- `scripts/agent/release-check.mjs` — whether HEAD can go to the store: the cheap checks, a
  verify run, `pnpm zip`, the zip inspection of `docs/RELEASING.md`. Writes
  `.agent/release-check.json`. `release-check.test.mjs` covers its pure parts.
- `tests/chrome/run.mjs` — the Chrome runner the two build on: `--suite`, `--grep`, and
  `.agent/chrome/last-run.json` (`tests/chrome/README.md` has the format).
- `.agent/` (git-ignored) — what the runs leave behind:
  - `chrome/last-run.json` — the result of the last Chrome run, rewritten by each run.
  - `verify/<label>/` — per verify run: `<step>.log` for each step (`typecheck.log`,
    `lint.log`, `format-check.log`, `test.log`, `check-chrome.log`, `rerun-<suite>.log`),
    `summary.json`, `chrome-run.json` (the `last-run.json` of the first Chrome run) and
    `chrome-rerun-<suite>.json` (that of each rerun). A release check adds `zip.log`.
  - `flaky-log.jsonl` — one line per flaky check, appended, never rewritten.
  - `release-check.json` — the release check that passed last, removed again by the next run
    that does not.

## What each script does

**`node scripts/agent/verify.mjs --label <name> [--skip-chrome]`** runs the five steps one
after the other and stops at the first of the first four that fails; the Chrome step runs only
when they all passed, and not at all with `--skip-chrome`. Exit code 0 on pass, 1 on fail, 2
for wrong arguments. `summary.json`:

```json
{
  "label": "kit-a",
  "sha": "…",
  "branch": "main",
  "dirty": false,
  "startedAt": "…",
  "endedAt": "…",
  "steps": [{ "name": "typecheck", "exitCode": 0, "ms": 6120 }],
  "chrome": {
    "ran": true,
    "chromeVersion": "Chrome/159.0.8154.60",
    "reruns": 0,
    "flaky": [],
    "failed": []
  },
  "result": "pass"
}
```

`dirty` says whether there were uncommitted changes when the run began. `chrome.reruns` is
the number of failures that were run again; `flaky` and `failed` hold check titles, or
`<suite>: the suite broke outside a check`. A rerun is a step of its own in `steps`
(`rerun reader`), and a step that was killed for running too long has `timedOut: true`. If
the script itself broke, `error` holds why. Stdout gets the digest and nothing else: one line
per step with pass or fail and seconds, the flaky checks by title, the first 30 lines of each
failure, and a `RESULT:` line.

**`node scripts/agent/release-check.mjs`** takes no arguments. It reads the version from
`package.json` and then:

1. The cheap checks, all of them, each problem listed: `git status --porcelain` is empty; the
   branch is `main`; after `git fetch origin`, HEAD is `origin/main`; the tag `v<version>`
   exists neither here (`git tag --list`) nor on origin (`git ls-remote --tags`). Any problem
   ends the run there: verify and the zip are not started.
2. `verify.mjs --label release-<version>`. It must pass at HEAD on a clean tree with Chrome
   and no check that failed twice; a skipped check is accepted only for an optional sample
   missing from `tests/chrome/samples/`, which is the rule of `RELEASING.md`.
3. `pnpm zip`, which must write `.output/subthread-<version>-chrome.zip` anew.
4. The zip inspection (below), and once more that HEAD and the tree did not move meanwhile.

On success it writes `.agent/release-check.json` (`sha`, `version`, `zipSha256`,
`chromeVersion`, `passedAt`) and prints one line starting `release-check PASS`. On failure it
prints `release-check FAIL <version>: n problems` with one line per problem, and the digest of
the verify run when that is what failed. Progress goes to stderr, so stdout on success is the
one line. It never tags, pushes or uploads.

## The flake rule, and why

A Chrome check that fails is run once more, alone among the judged: `run.mjs --suite <its
suite> --grep <its full title>`, one such run per suite that had a failure, against the same
build. If the check passes this second time it is **flaky**: named in the digest and in
`summary.json`, appended to `.agent/flaky-log.jsonl` with date, commit, label, suite, title
and the error of the first run, and the result stays pass. If it fails again, or the rerun
has no answer for it, it has **failed** and so has the run.

- **Why rerun at all.** The Chrome suites drive a real browser by the clock: a click lands
  when a layer has been drawn, a list is read when a write has landed. On a busy machine a
  check sometimes loses such a race though the product is right. An unattended run that stops
  for each of those stops for nothing; a run that ignores failures is worthless. One rerun
  separates the two cases well enough: a real defect fails twice.
- **Why only once.** Every further rerun makes it likelier that a defect which shows half the
  time is waved through as flaky. Once is the least that tells a race from a defect.
- **Why flaky is recorded and not forgiven.** A flaky check is a defect of the check (or a
  rare one of the product) that has not been found yet. The log is where the next person
  looks for which checks to harden first; three lines with the same title are a work order.
- **Why the rerun judges by the result file and not by the exit code.** `--grep` selects by
  "title contains", so the full title of one check can also select a second whose title is
  longer. The classification looks the failed check up by its exact title in
  `last-run.json`; what else ran beside it does not matter.
- **A suite that broke outside a check** (Chrome did not start, the service worker never
  attached) has no check to select: the whole suite is run again and counts as flaky only if
  that run is clean.
- **Nothing to rerun is a failure.** If `check:chrome` fails without a single judged check
  (the build failed, the run was killed), there is no rerun and the result is fail.

## Decisions

- **`--grep` judges; it does not skip (`tests/chrome/run.mjs`).** The brief for this tooling
  asked to rerun only the failed checks. The checks of a suite build on each other: "recent
  files" in the reader suite expects the documents twenty earlier checks opened. A check
  started alone would fail for want of that, and the flake rule would turn every flaky check
  that is not the first of its suite into a failure. So with `--grep` every check of the
  suite still runs and only the selected ones are printed, counted and written to
  `last-run.json`. The cost is time (a rerun takes as long as its suite, one to two minutes),
  paid only when something failed.
- **pnpm is started through the shell, as one fixed command line.** On Windows `pnpm` is
  `pnpm.cmd`, and since the fix for CVE-2024-27980 Node refuses to start a `.cmd` or `.bat`
  file without `shell: true` (`spawn EINVAL`). `spawn('pnpm typecheck', { shell: true })`
  runs `cmd.exe /d /s /c "pnpm typecheck"` there and `/bin/sh -c` elsewhere, so the same
  line works on every platform and `pnpm.cmd` need not be named. The risk of a shell is that
  it reinterprets arguments; there are none to reinterpret: each command line is a constant
  of the script (`pnpm typecheck`, …, `pnpm zip`), the label never reaches it, and passing
  the command as one string avoids Node's warning about unescaped arguments (DEP0190).
  Programs that are real executables are started directly, without a shell: `git`, and
  `node tests/chrome/run.mjs` for a rerun, whose `--grep` titles contain quotes and
  semicolons that a shell would have to be protected from.
- **The steps are the `package.json` scripts, not the tools behind them.** `verify.mjs` runs
  `pnpm typecheck`, not `tsc`: what a step means is defined in one place, and a change to a
  script changes what is verified. A script that is missing fails its step.
- **The child writes its own log.** Each step gets the log file as its stdout and stderr
  (one file handle for both), so the log is what the tools wrote, in the order they wrote it,
  with nothing of the script in between. The one exception is a last line `[verify] …` when
  a step could not be started or was killed.
- **`NO_COLOR=1` for every step.** Several of the tools colour their output on Windows even
  into a file (they go by the platform, not by whether there is a terminal). The logs are
  read as text, by people and by agents, so the tools are asked for none. `FORCE_COLOR` is
  removed from the environment for the same reason: it overrules `NO_COLOR`.
- **`summary.json` is written before the first step and after every step,** with
  `result: "fail"` until the run has earned a pass. A run that is killed half-way therefore
  leaves a summary that says fail and shows how far it got; "always write summary.json" does
  not depend on the script reaching its last line.
- **A label names a folder, and the folder is emptied first.** Logs of an earlier run under
  the same label must not pass for this run's. A label is letters, digits, dot, dash and
  underscore.
- **A stale `last-run.json` is deleted before each Chrome run.** If the build fails, the
  runner never starts and writes nothing; the result of some earlier run must not be read as
  this one's.
- **Steps have a time limit** (15 minutes; 45 for Chrome): an unattended run must end. A
  step that exceeds it is killed with everything it started (`taskkill /T /F` on Windows, the
  process group elsewhere) and counts as failed.
- **Stdout is a digest.** The reader of a verify run is often an agent with a limited
  context: it gets a line per step and the first 30 non-empty lines of each failure, and the
  path of the summary. For a failed Chrome check the excerpt is its error from
  `last-run.json`, not the head of the log, which is the build's output.
- **The release check reads the zip itself, with Node only.** `readZip` parses the central
  directory and inflates each file with `node:zlib`, checking size and CRC-32: no `unzip` on
  the PATH is assumed (Windows has none outside Git Bash) and no dependency is added. It
  reads what `wxt zip` writes, stored and deflated entries, and refuses zip64 and encryption
  loudly. Checked against the 2.0.0 zip: 230 files, 5,425,514 bytes, as `unzip -l` says.
- **The zip inspection is the commands of `RELEASING.md`, one block each** (`inspectZip`):

  | Command in `RELEASING.md`                                    | In the script                                                                                   |
  | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
  | `unzip -q … -d /tmp/subthread-zip`                           | `readZip`: the files in memory, nothing unpacked to disk                                        |
  | `cat manifest.json`                                          | `manifestProblems`: the version, and the four permission keys against `ALLOWED_PERMISSIONS`     |
  | `find . -type f \| wc -l`                                    | `facts.files`, printed in the PASS line                                                         |
  | `find . -iname '*.map'; grep -rl sourceMappingURL .`         | no path ending in `.map`; no file containing `sourceMappingURL`                                 |
  | `find . -iname '*.pdf' -o -iname '*.md' -o -iname '*.mjs' …` | no `.pdf`, `.md`, `.ts`, `.tsx`; `.mjs` only `assets/pdf.worker.min-*` and `pdf.renderer.min-*` |
  | `find . -type f \| grep -iE 'fixture\|/tests?/\|…\|readme'`  | the same expression on `./<path>`; and the top level holds only the ten known names             |
  | `grep -rhoE 'sk-ant-[A-Za-z0-9._-]*' . \| sort \| uniq -c`   | the same expression on every file; each match must be exactly `sk-ant-...`                      |
  | `find . -iname '*licen*' \| sort`                            | the three named files, two in `pdfjs/standard_fonts/`, six in `pdfjs/wasm/`, eleven in all      |

  A string that looks like a key is reported by file and length, never printed: the log of a
  release check must not be the second place a key leaks to.

- **Permissions are compared as lists, all four keys.** `permissions` and `host_permissions`
  must equal what `CLAUDE.md` allows; `optional_permissions` and `optional_host_permissions`
  must be absent or empty, since an optional permission is still one the extension can get.
- **The remote is asked about the tag as well.** `git fetch origin` only brings tags that
  point into what it fetched, so a tag pushed from elsewhere onto an unrelated commit would
  be missed; `git ls-remote --tags origin refs/tags/v<version>` asks directly and creates no
  local tag. Git runs with `GIT_TERMINAL_PROMPT=0`: a fetch that wants a password fails
  instead of waiting for one.
- **The release check ends by looking at HEAD and the tree again.** The zip is evidence for a
  commit only if nothing moved while it was built.
- **`release-check.json` exists only while the last run passed.** Each run deletes it first
  and writes it at the very end. `RELEASING.md` tags the commit named in it, so a record of
  some earlier pass must not survive a run that failed.
- **Tests sit beside the scripts** (`scripts/agent/*.test.mjs`), as `shared.md` says for
  `scripts/`. Everything that decides is a pure function with a test: the arguments, the
  flake classification, the rerun plan, the digest, the summary's shape and result, the
  version and tag rule, the permission comparison, the zip reader (on archives the test
  builds byte by byte) and each line of the inspection. What runs processes is not unit
  tested; the phase's final runs are its test.

## The flaky checks: what is known

What Kit A found by running the suites beside a CPU burner: a Node process with N worker
threads in a tight loop, on a machine with 12 logical processors (N = 12 fills it, N = 36
overcommits it three times), and by three full runs on the idle machine afterwards. The
text layer and the lingering Chrome are in `tests/chrome/README.md` as well. Kit A.1 came
back to five of the entries; what it did and found stands at the end of each.

- **related, "a question asked before the document is read waits for it…": reproduced and
  fixed.** `TypeError: Cannot read properties of undefined (reading 'getBoundingClientRect')`
  came from `dragSelect`: the drag started before page 1 had a text layer. `openByDrop`
  waits for the canvas; pdf.js attaches the text layer afterwards, 25 to 53 ms later on a
  quiet machine. The check won that race only because three unrelated round trips stand
  between the two. The check alone, 10 times at each load: 0 failures with N = 12, 1 with
  N = 36. A drag started the instant the page is painted failed 2 times in 3 with no load at
  all. `dragSelect` now waits for the line it is to select (20 s, "line 4 in the text layer
  of page 1"), and so does `lineWith` in `related.mjs`. After that: 0 failures in 10 with
  N = 36, and the immediate drag passes 5 times in 5.
- **reader, "recent files: name, page reached, time; one click reopens" (expected
  "mixed-sizes shows p. 6 of 8"): not reproduced, not changed.** Tried: the steps the suite
  takes with `mixed-sizes.pdf`, alone, 10 times with N = 12 and 10 with N = 36, reading the
  stored view after each step: it was page 6 at every step of every run. Then the whole
  reader suite, 4 times with N = 12 and 4 with N = 36: that check passed each time. The
  assertion now says what the list showed, so the next occurrence names the page. What the
  code allows, unproven: the entry is the stored `view.page`, written only by the reader
  itself; the check before it leaves it at 6 unless a view is stored while a restored
  position is still settling. `viewer.ts` drops its hold on a restored view when the scroll
  position moves more than 48 px, and in a document with mixed page sizes the position does
  move that far when the real page sizes arrive (the viewer has scroll anchoring on). If a
  frame falls between the first size and the last, the view of that moment is stored and the
  screen is put right afterwards without another save. That would be a defect of the reader
  (a document reopening on another page than it was left on), not of the check, and it is
  why the check was left as it is. Kit A.1 saw it once more, in a run of the suite on the
  idle machine: the list said `p. 7 of 8`, the page next to the right one, which is what the
  above would produce. It was not looked into (not in that brief). One thing that may
  matter: the check before it opens the document in a second tab too, to keep access to the
  file alive, so for a while two tabs store a view of the same document.
- **related, "removing a recent file empties its cached page text; its side question stays;
  the file is read anew" (expected "that question is saved too: 1"): a defect of the product,
  not of the check; left alone.** It failed in one of the three full runs on the idle
  machine. The check asks a question, closes the popover as soon as the answer is shown and
  reads the database. Run alone 12 times, with the read repeated for 5 s where the check
  reads once: in 4 runs a side question was missing, and it was still missing 5 s later.
  With 300 ms between the answer and the closing, none was missing in 12 runs.
  `Popover.tsx` saves a thread in an effect that runs once the answer's last render has been
  painted; a popover that is closed before then never runs it, and the thread is never
  saved. The check presses Escape a few milliseconds after it sees the answer, which a
  person rarely does and a script does one time in three. Waiting longer in the check
  cannot help, and a pause before the Escape would hide the defect, so the check stands and
  the flake rule reports it until the popover saves what it has when it closes (`src/ui/`,
  outside Kit A). Kit A.1 fixed it in the product: a thread is saved where its stream ends,
  not in an effect (`shared.md`, History). Closed from inside the page in the very frame
  that shows the answer as finished, 10 times each: the thread was lost 10 times of 10
  before, for first answers and for follow-ups, in the reader and on claude.ai, and never
  after. The check alone, 12 times as above: a side question missing in 1 run with the old
  build that day, in none with the fix.
- **find, "R starts region select and O toggles the outline…": a drop the reader did not
  take; a weakness of the product, left alone.** In one full run on the idle machine
  `openByDrop` of `text.pdf` timed out after 60 s at the start of that check, and the check
  after it failed for want of the document; both passed when the flake rule ran them again.
  Kit A.1: the suite alone passed 10 times of 10 on the idle machine. The steps around that
  drop (the document opened beside the sidebar, a reload, `outline.pdf`, a narrow window and
  back, the sidebar closed, the drop), repeated in one Chrome, failed in the third round, in
  each of two tries, and the wait that ran out said what the page showed: the document from
  before, in a tab that was hidden. Chrome had a third tab, showing the dropped file in its
  own viewer. Why: when a file is dropped, Chrome looks once more at what is under the
  pointer, and if that is not the element of the last `dragover` it fires `dragenter` on the
  new one where `dragover` would have been. The reader cancels `dragover` and `drop` but not
  `dragenter` (`onDragEnter`, `src/entrypoints/reader/App.tsx`), so the drop counts as
  refused: no `drop` event, and Chrome opens the file itself in a new foreground tab. The
  element changes when a page gets its text layer or is drawn again after a zoom or a change
  of width, which is just when a check drops the next file. Made to happen on purpose (an
  element put under the pointer between `dragOver` and the drop): the events were
  `dragenter`, `dragover`, `dragenter` on the new element, `dragleave`, and no `drop`; the
  file opened in Chrome's tab. The same with `dragenter` cancelled by a listener of the
  probe: `drop` arrived and the reader opened the file. An element that changes between
  `dragEnter` and `dragOver` does no harm, so sending `dragOver` twice would not help. A
  person rarely drops within milliseconds of the page changing; the weakness is real all the
  same (the HTML drag-and-drop model wants both events cancelled), and aiming the drops of
  the checks at something that never changes would stop the suite from ever meeting it, so
  the checks stand. It is very likely what failed "errors: not a PDF…" in Kit A too: that
  check drops a file the moment the one before it is painted, and in 108 drops beside the
  burner the error itself was never later than 1.4 s. In the 8 loaded runs of Kit A.1 it
  struck once, at the first drop of "mixed page sizes…", right after a zoom change.
- **Three more checks of the reader suite fail under that load, and were left alone** (the
  brief for Kit A limited changes to the two checks above): "toolbar icon on a non-claude.ai
  tab opens the reader in a new tab" and "claude.ai popover header: PDF reader button at
  440px" count the tabs after a fixed `sleep` (6 and 7 of the 8 loaded runs), and "errors: not
  a PDF, damaged, password-protected…" timed out once waiting for the message. The flake rule
  catches them; waiting for the tab count instead of sleeping would harden them. Kit A.1 did
  that (`waitTargets`, `framePainted`, and for what must not open `noSoonerThan`: see the
  README), also in the two other checks that counted tabs after a sleep. After, 8 runs
  beside 36 threads: none of the five failed. The check with the toolbar icon took up to 17 s in
  those runs; it used to give the tab 1.2 s. The timeout of "errors…" was not a
  sleep; see the entry on `find` above.
- **A Chrome that was told to end can outlive the run by minutes.** The harness used to ask
  Chrome to close, wait at most 3 s and kill it. Beside twelve busy threads on a twelve-thread
  machine, `kill()` returns true and the browser and its processes are still there 8 s later;
  the profile folder stayed locked for 205 s in one measurement. The next run of the same
  suite, which a rerun always is, then died on `EPERM` emptying the profile. Two changes:
  `close()` (`cdp.mjs`) waits for the process to be gone (5 s after asking, 10 s after
  killing), and `freshDir` (`harness.mjs`) does not wait for a folder it cannot empty: it
  leaves it, uses a sibling `name.<time>` for this run, and a later run removes what was
  left. Waiting instead would stall every rerun for as long as the machine is busy. Since
  Kit A.1 "a later run" is the next one of any suite: `run.mjs` starts with
  `sweepLeftovers()`, which removes every such sibling that is no longer held. Before,
  `freshDir` removed only those of the name it was asked for, and two were lying there from
  the loaded runs of that day.
