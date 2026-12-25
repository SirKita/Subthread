# Architecture: verification tooling

The scripts an agent, or a person, runs to find out whether the working tree is sound and
whether a commit can be released, and the folder they leave their evidence in. They are
deterministic: they run the same commands in the same order every time, keep the raw output,
and say pass or fail. Since Kit B there is also the guard: a Claude Code hook that blocks
destructive and out-of-bounds actions before they run, with stricter rules on branches named
`run/*`, where unattended runs work (`.claude/`, the second half of this file). No line cap: a
decision is written down in full.

## Files

- `scripts/agent/verify.mjs` — one verification run: `pnpm typecheck`, `pnpm lint`,
  `pnpm format:check`, `pnpm test`, then `pnpm check:chrome`, with the flake rule for the
  Chrome checks and the rule for a machine that went to sleep. Writes `.agent/verify/<label>/`.
  `verify.test.mjs` covers its pure parts.
- `scripts/agent/guard-rules.mjs` — the rules of the guard: one pure function from a tool call
  to allow or deny. `guard-rules.test.mjs` is its table of cases.
- `.claude/hooks/guard.mjs` — the hook: reads the call, the branch and the last release check,
  asks the rules, answers and logs. `scripts/agent/guard-hook.test.mjs` runs the file itself.
- `.claude/settings.json` — starts the hook before shell, file and web tools, and holds the
  permission rules. `.claude/settings.local.json` is git-ignored: each person's own.
- `scripts/agent/release-check.mjs` — whether HEAD can go to the store: the cheap checks, a
  verify run, `pnpm zip`, the zip inspection of `docs/RELEASING.md`. Writes
  `.agent/release-check.json`. `release-check.test.mjs` covers its pure parts.
- `tests/chrome/run.mjs` — the Chrome runner the two build on: `--suite`, `--grep`, and
  `.agent/chrome/last-run.json` (`tests/chrome/README.md` has the format).
- `.agent/` (git-ignored) — what the runs leave behind:
  - `chrome/last-run.json` — the result of the last Chrome run, rewritten by each run.
  - `verify/<label>/` — per verify run: `<step>.log` for each step (`typecheck.log`,
    `lint.log`, `format-check.log`, `test.log`, `check-chrome.log`, `rerun-<suite>.log`),
    `<step>.interrupted.log` for a run of a step that a suspend interrupted, `summary.json`,
    `chrome-run.json` (the `last-run.json` of the first Chrome run) and
    `chrome-rerun-<suite>.json` (that of each rerun). A release check adds `zip.log`.
  - `flaky-log.jsonl` — one line per flaky check, appended, never rewritten.
  - `release-check.json` — the release check that passed last, removed again by the next run
    that does not. The guard reads it: a version tag needs it.
  - `guard.log` — one JSON line per call the guard denied: `at`, `tool`, `rule`, `reason`.
    Appended, never rewritten. It holds no file content.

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
  "steps": [
    { "name": "typecheck", "exitCode": 0, "ms": 6120, "interrupted": false, "rerun": false },
    {
      "name": "lint",
      "exitCode": 0,
      "ms": 9840,
      "interrupted": true,
      "rerun": true,
      "firstRun": { "exitCode": 1, "ms": 2412121 }
    }
  ],
  "suspends": [{ "at": "2026-12-25T21:32:41.070Z", "gapMs": 2400002, "step": "lint" }],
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
(`rerun reader`), and a step that was killed for running too long has `timedOut: true`.
`suspends` lists every time the machine was found to have slept while a step ran; such a step
has `interrupted: true` and `rerun: true`, its `exitCode` and `ms` are those of the run that
was started in its place, and `firstRun` keeps what the interrupted run ended with (its `ms`
is by the wall clock and includes the sleep). If the script itself broke, `error` holds why.
Stdout gets the digest and nothing else: one line per step with pass or fail and seconds
(`interrupted by sleep, rerun` after them where that happened), the flaky checks by title,
the first 30 lines of each failure, and a `RESULT:` line.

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

## A machine that sleeps, and why it is not a failure

A laptop that closes its lid in the middle of a step used to give "failed": the step's time
limit ran out while nothing ran, or the checks woke up to timers that had all expired. Now a
running step has a heartbeat every 5 s (`HEARTBEAT_MS`). A heartbeat that arrives 60 s or
more late (`SUSPEND_LATE_MS`) means the machine was suspended in between; it is written to
`summary.json` at once as `{ at, gapMs, step }`: when it was noticed, how late the heartbeat
was (about how long the machine slept), and the step that was running. A step during which
that happened is **interrupted**, whatever its exit code: it is run once more from its start,
and that run decides. A pass is a pass, listed as interrupted; a failure is a failure like
any other.

- **Why the wall clock.** Whether a clock that only runs forwards counts the time asleep
  differs from one operating system to the next, and the script must not depend on which.
  The wall clock (`Date.now`) moves across a sleep everywhere. The price: a clock that is
  set forward by a minute or more during a step reads as a suspend and costs one rerun; a
  clock set back gives no time at all, never a negative one.
- **Why the limit has no timer of its own.** A timer set for 15 minutes fires the moment a
  machine that slept for an hour wakes up, and the step is killed for having done nothing.
  The heartbeat adds up the time a step really had (`awakeClock`): each one adds the time
  since the one before, and one that shows a suspend adds a single interval instead of the
  gap. The limits (15 minutes; 45 for Chrome) are therefore awake time, and waking up never
  ends a step. The limit is looked at with each heartbeat, so a step is killed up to 5 s
  after its time is up.
- **A heartbeat less than 60 s late is a busy machine,** not a sleep: a timer can be late
  when every processor is taken. That time counts as time the step had.
- **The end of a step counts as a heartbeat.** After a wake-up the end of the child can be
  heard before the heartbeat that was due; the clock is read once more when a step ends, so
  a suspend in its last seconds is not missed.
- **Why interrupted whatever the exit code.** After a sleep the result says nothing about
  the code either way: timeouts in the checks have run out, a browser has lost its
  connection, a watcher has missed its event. A step that failed may be sound, and one that
  passed may have passed only because the part that would have failed never ran. The brief
  for Kit B asked for exactly this.
- **Why the step is left to end, and not killed when the suspend is noticed.** Killing a
  step means killing the tree below it, and with Chrome in that tree the profile folder can
  stay locked for minutes (the last entry of "The flaky checks"). Letting it end costs a few minutes
  at most, and the awake-time limit still holds for a step that hangs after waking.
- **Why once.** As for a flaky check: every further rerun hides more. A suspend during the
  rerun is recorded too, and the rerun's result stands all the same.
- **The interrupted run keeps its log** as `<step>.interrupted.log`, with a last line
  `[verify] the machine was suspended while this ran (…); it ended with exit code … and is
run again from its start`. `<step>.log` is the run that counts.
- **The Chrome step is rerun whole**, build included, and `last-run.json` is removed before
  each run, so the result of the interrupted run is never read as that of the rerun. The
  flake rule then works on the rerun. A `rerun <suite>` step that was interrupted is run
  again the same way.
- **A suspend between two steps is not recorded.** The heartbeat belongs to a step; between
  steps nothing runs that a sleep could spoil.
- **`release-check.mjs` gets it for free**: `pnpm zip` goes through the same `runStep`, and
  the verify run it starts is this script.
- **Tried without putting a machine to sleep.** `runStep` takes its clock as an option. With
  a clock that jumps 40 minutes ahead 7 s into a step whose limit is 15 minutes: the step
  was not killed, ended with its own exit code 1 after 12 s, was recorded as interrupted and
  run again, and passed; with a limit of 6 s and a child of 60 s, the child was killed at
  the heartbeat after 10 s. `awakeClock` and the rerun rule (`sleepSafe`, `stepRecord`) have
  unit tests with a clock the test moves by hand.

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
  process group elsewhere) and counts as failed. The limit counts the time the machine was
  awake (the section above).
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
  tested; the phase's final runs are its test. The one exception is the guard's hook
  (`guard-hook.test.mjs`): it is a tenth of a second per run, and what it must never do, let
  a call through because something in it broke, cannot be seen in a final run.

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

## The guard

Kit B. Claude Code runs `.claude/hooks/guard.mjs` before every call of a shell tool (Bash,
PowerShell), a file tool (Edit, Write, NotebookEdit) and a web tool (WebFetch, WebSearch).
The hook asks `scripts/agent/guard-rules.mjs` whether the call is against a rule; if it is,
the call does not run and whoever made it is told why. The guard catches mistakes: a forced
push typed out of habit, a cleanup aimed one folder too high, a run that starts to rewrite
what checks it. It is not a sandbox. Whoever means to get past it can (Known gaps), and
nothing here is to be relied on against intent.

What happens to a call:

1. Claude Code starts `node <project>/.claude/hooks/guard.mjs` and writes the call to its
   stdin as JSON (`tool_name`, `tool_input`, `cwd` and more).
2. The hook reads the branch and its commit from the files of `.git`, the last release check
   from `.agent/release-check.json`, and the temp and home folders of the machine, and calls
   `decide({ tool, input, branch, head, projectDir, tmpDir, homeDir, cwd, releaseStamp })`.
3. `decide` answers `{ decision: 'allow' | 'deny', rule, reason }`.
4. For a deny the hook appends a line to `.agent/guard.log` and prints a PreToolUse answer
   with `permissionDecision: "deny"` and the reason, which Claude Code shows as
   `PreToolUse:Bash hook error: <reason>`. For an allow it prints nothing, and the call goes
   on to the permission rules as if there were no hook.

### Rules on every branch

Each rule has an id; a deny names it (`[guard rule push-force]`), and so does the log.

| Rule                  | Denied                                                                                                                                                                                                                                                                     | Why                                                                                                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `push-force`          | `git push` with `--force`, `-f`, `--force-with-lease`, `--force-if-includes`, or a refspec that starts with `+`                                                                                                                                                            | A forced push replaces commits on the remote, and what it replaces may exist nowhere else. `--force-with-lease` is the careful form of the same thing: whether the lease is the right one is a person's call. |
| `push-delete`         | `git push --delete`, `-d`, or a refspec with an empty source (`:branch`)                                                                                                                                                                                                   | It deletes a branch or a tag on the remote, for everyone.                                                                                                                                                     |
| `push-mirror`         | `git push --mirror`                                                                                                                                                                                                                                                        | It makes the remote equal to this clone: what the clone lacks is deleted there, what differs is overwritten.                                                                                                  |
| `push-prune`          | `git push --prune`                                                                                                                                                                                                                                                         | It deletes remote branches that have no local counterpart.                                                                                                                                                    |
| `tag-delete`          | `git tag -d`, `--delete`                                                                                                                                                                                                                                                   | Tags mark accepted states (`phase-N`, `kit-*`) and releases (`v*`), and `CLAUDE.md` freezes them.                                                                                                             |
| `tag-force`           | `git tag -f`, `--force`                                                                                                                                                                                                                                                    | It moves a tag that exists. `CLAUDE.md` allows that for one case only, a hotfix to a phase before the next one starts: a person decides that it is that case, and moves the tag by hand.                      |
| `branch-force-delete` | `git branch -D`, also written `--delete --force` or `-d -f`                                                                                                                                                                                                                | It deletes a branch whose commits may be merged nowhere. `-d` refuses in that case, and stays allowed.                                                                                                        |
| `update-ref-delete`   | `git update-ref -d`, `--delete`                                                                                                                                                                                                                                            | It deletes any ref directly, past the checks that `git branch` and `git tag` make.                                                                                                                            |
| `reflog-expire`       | `git reflog expire`, `git reflog delete`                                                                                                                                                                                                                                   | The reflog is how a commit lost by any other mistake is found again. (`delete` is not in the brief for Kit B; it removes the same entries one at a time.)                                                     |
| `gc-prune`            | `git gc --prune`, `--prune=<date>`                                                                                                                                                                                                                                         | It removes unreachable commits before their grace period is over, which is what makes another mistake final. Plain `git gc` is allowed.                                                                       |
| `reset-hard`          | `git reset --hard`                                                                                                                                                                                                                                                         | It throws away every uncommitted change, and there is no way back.                                                                                                                                            |
| `clean-force`         | `git clean` with `-f` or `--force`                                                                                                                                                                                                                                         | It deletes untracked files, of which git has no copy. `git clean -n` lists them and is allowed.                                                                                                               |
| `checkout-tree`       | `git checkout` or `git restore` of the whole tree (`.`, `:/`, `*`; with or without `--` or a commit before it); `git checkout -f` without paths; `git switch -f`, `--discard-changes`                                                                                      | Each overwrites every changed file with the committed one. `git restore --staged .` only unstages and is allowed, and so are named files. (The `-f` forms are not in the brief; they do the same thing.)      |
| `no-verify`           | `--no-verify` on `git commit` or `git push`; `-n` on `git commit`, which is its short form                                                                                                                                                                                 | Hooks are there to run. The repository has none today; the rule is for the day it has.                                                                                                                        |
| `release-tag`         | Creating a tag `v<X>`, unless `.agent/release-check.json` says the release check passed for version X at the commit that is HEAD, and the tag goes on that commit. Also `git update-ref refs/tags/v…`, and a push whose refspec makes `refs/tags/v…` out of something else | A version tag says "this commit went to the store". `RELEASING.md` tags the commit the release check names; no other commit may carry that mark, and no commit may carry it without the check.                |
| `file-outside`        | Edit, Write or NotebookEdit of a path outside the project folder. The temp folder is allowed                                                                                                                                                                               | Work on this repository stays in it. The temp folder is where scratch files and the output of background tasks go.                                                                                            |
| `shell-outside`       | A Bash or PowerShell command that deletes, moves or writes to a path outside the project and temp folders, given absolutely or by way of `..`                                                                                                                              | The same, for the shell. Best effort: "How a command line is read" and "Known gaps".                                                                                                                          |
| `store-upload`        | `chrome-webstore-upload`, `publish-browser-extension`, `wxt submit`; and any command, other than one that only shows or searches text, with the store's upload API among its arguments (`chromewebstore.googleapis.com`, `googleapis.com/upload/chromewebstore`)           | An upload is a release, and a release is done by a person, step by step, by `RELEASING.md`.                                                                                                                   |
| `package-publish`     | `npm publish`, `pnpm publish` (also with `-r` or `--filter`), `yarn publish`, `yarn npm publish`, `bun publish`                                                                                                                                                            | The package is private and never goes to a registry. What is published there stays there.                                                                                                                     |
| `malformed-input`     | A shell call without a command, a file call without a path, a call that comes without the project folder                                                                                                                                                                   | The guard does not let pass what it cannot read.                                                                                                                                                              |

A dry run is not an exception: `git push --force --dry-run` and `git clean -nf` are denied.
The rules go by what a command asks for, not by what it would end up doing, and a command
that passes with `--dry-run` is one keystroke from the one that does not.

### Rules on `run/*` branches

Branches whose name starts with `run/` are where unattended runs will work. Nobody watches
such a run, so there the guard also keeps it on its branch, away from what judges it, and
away from pages nobody chose. On every other branch, and with a detached HEAD, these do not
apply.

| Rule             | Denied                                                                                                                                                                                                                                                    | Why                                                                                                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `run-push`       | `git push` of anything but the current branch to `origin`: another remote or a URL, another branch, a tag, `--all`, `--tags`, `--follow-tags`, and any option that is not on a short list (`-u`, `-v`, `-q`, `-n`, `--dry-run`, `--progress`, `--atomic`) | A run publishes its own branch for review and touches nothing else on the remote. Allowed: `git push`, `git push -u origin <branch>`, `git push origin HEAD`.                                                                  |
| `run-merge`      | `git merge`, `git rebase`, `git pull`                                                                                                                                                                                                                     | A run adds commits to its branch. Bringing other work in, or rewriting its own, is for the person who reviews it. (`pull` is not in the brief; it is a merge or a rebase.)                                                     |
| `run-switch`     | `git switch`; `git checkout` of a branch or a commit, with `-b`, `-B`, `--orphan`, `--detach`, `-t` or `-`; and `git checkout <word>` without `--`                                                                                                        | A run stays on its branch. Without `--` only git knows whether a word is a branch or a file, so a file is written `git checkout -- <path>` or `git restore <path>`, which are allowed.                                         |
| `run-tag`        | Any `git tag`, listing included                                                                                                                                                                                                                           | Tags are made by a person once a run is accepted. Listing is denied with the rest because the brief says any; `git describe`, `git show <tag>` and `git ls-remote --tags` still read them.                                     |
| `run-protected`  | Edit, Write or NotebookEdit under `.claude/` or `scripts/agent/`; a shell command that deletes, moves or writes there; `git checkout --`, `git restore`, `git rm` and `git mv` of paths there                                                             | These are the guard and the checks. A run that can change them can loosen what judges it, by mistake as easily as on purpose.                                                                                                  |
| `run-web-search` | WebSearch                                                                                                                                                                                                                                                 | A page can carry instructions, and a search brings pages nobody chose.                                                                                                                                                         |
| `run-web-fetch`  | WebFetch of any host but `code.claude.com`, `docs.claude.com`, `platform.claude.com`, `developer.chrome.com`, `developer.mozilla.org`, `mozilla.github.io`, `wxt.dev`, `preactjs.com`, `vitest.dev`, `nodejs.org`, `www.typescriptlang.org`               | The documentation of what the project is built with, and nothing else. The host must be one of these exactly: a subdomain, a look-alike (`developer.chrome.com.evil.example`) or a host hidden behind `user@` is another host. |

### How a command line is read

`guard-rules.mjs` reads a command the way a careful person does, not the way a shell runs
it. What it sees:

- **The syntax of the tool.** Bash calls are read as bash, PowerShell calls as PowerShell,
  and what `cmd /c` is given as cmd.exe: each has its own quotes and its own escape character
  (backslash, backtick, caret).
- **Every command in the line.** The line is split at `&&`, `||`, `;`, `|`, `&` and line
  breaks, and what stands in `$(…)`, in backticks, in brackets and in a PowerShell script
  block is a command like the others. `git status && git push --force` is denied for its
  second half.
- **Quotes and heredocs.** `git commit -m "never git push --force"` is a commit, and the
  message is one argument. A heredoc whose delimiter is quoted (`<<'EOF'`) is text whatever
  it holds, and so is a PowerShell here-string in single quotes; in one whose delimiter is
  not quoted the shell runs what `$(…)` holds, so those are read as commands. Comments are
  dropped.
- **What stands in front of a command.** Assignments (`A=b git …`), keywords (`if`, `then`),
  and programs that run what they are given: `sudo`, `command`, `exec`, `env`, `nohup`,
  `nice`, `timeout`, `xargs`, `npx`, `pnpm exec`, `pnpm dlx`, the call operator `&`. A folder
  before the program's name and an `.exe` after it are dropped:
  `"C:\Program Files\Git\bin\git.exe"` is `git`.
- **A command line handed to another shell** is read in that shell's syntax: `bash -c`,
  `sh -c`, `eval`, `powershell -Command`, `Invoke-Expression`, `cmd /c`.
- **git's own grammar.** Options before the subcommand are passed over (`-C dir`,
  `-c name=value`, `--git-dir=…`). Git accepts a long option cut short (`--del`, `--force-w`),
  so an option counts as a denied one when it is the start of it. Short options written
  together are taken apart (`-uf`, `-anm`), minding which of them takes a value:
  `git tag -m "-f" x` has a message, not a force.
- **Paths.** Either slash, any case, `C:\…`, `/c/…` (Git Bash), `\\?\C:\…` and network
  shares. `.` and `..` are resolved against the folder the call runs in, which follows a `cd`
  earlier in the same line (a `cd` in brackets holds inside them). `~`, `$HOME`,
  `$USERPROFILE`, `$env:USERPROFILE` and `%USERPROFILE%` are the home folder; `$TEMP`, `$TMP`,
  `$TMPDIR`, `$env:TEMP` and, in Git Bash, `/tmp` are the temp folder; `$CLAUDE_PROJECT_DIR`
  and `$PWD` are what they say. `/dev/null`, `NUL` and `$null` are no files. A path with any
  other variable or a substitution in it is not judged at all: only the shell knows where it
  points.
- **What deletes, moves or writes.** Redirections (`>`, `>>`, `2>`, `&>`, `*>`); `rm`,
  `rmdir`, `unlink`, `shred`, `del`, `erase`, `rd`; `mv`, `move`, `ren`; `tee`, `touch`,
  `mkdir`, `truncate`, `dd of=`, the destination of `cp`, the files of `sed -i`, the start
  folders of `find … -delete`; in PowerShell `Remove-Item`, `Clear-Content`, `Move-Item`,
  `Rename-Item`, `Set-Content`, `Add-Content`, `Out-File`, `Tee-Object`, `New-Item`, the
  destination of `Copy-Item`, and their aliases. Copying into the project from outside, and
  reading anywhere, is allowed.
- **A delete at the end of a pipe** names no path of its own
  (`Get-ChildItem C:\x | Remove-Item`, `find ~/x | xargs rm`): it is judged by the paths the
  listing commands before it in the pipe were given.

### Decisions of the guard

- **The rules are a pure function; the hook does the reading.** `decide` touches no file,
  starts no process and asks no clock, so the same call gets the same answer and every rule
  is tested from a table: 392 calls that must be denied, 293 close to them that must be
  allowed, and 64 that the daily work of this repository runs. The hook is the small part
  that cannot be pure.
- **The input has three keys more than the brief's list**: `head` (the commit of HEAD: the
  version-tag rule compares it with the release check), `cwd` (where the call runs: without
  it `rm ../x` cannot be judged) and `homeDir` (what `~` stands for).
- **The hook is started as `node` with the script's path as an argument, not as a command
  line**: `"command": "node", "args": ["${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.mjs"]`.
  With `args` Claude Code starts the program itself and there is no shell. On Windows a
  command line would go through Git Bash where it is installed and through PowerShell where
  it is not, two sets of quoting rules for one line; this way there are none. Claude Code
  puts the project folder in place of `${CLAUDE_PROJECT_DIR}`, so the path is absolute and
  the hook is found from whatever folder the session has moved to (tried in `tests/chrome`:
  the block came as it does at the root). `node` must be on the PATH as a real program,
  which `node.exe` is.
- **A hook that fails blocks the call** (`"onFailure": "block"`, Claude Code 2.1.295 or
  later). Without it a hook that cannot start, crashes or runs out of time (10 s here) lets
  the call run, and a guard with a wrong path lets everything through.
- **Whatever goes wrong inside the hook is a deny as well**: stdin that is not a call, no
  `.git/HEAD` to read, rules that do not load, throw, or answer something that is not an
  answer. The reason then starts `guard error:`. The hook always ends with exit code 0,
  because Claude Code takes a decision only from a hook that ended well; `onFailure` is for
  what the hook cannot catch itself, Node not starting at all.
- **The guard never approves.** For a call no rule is against it prints nothing, and the
  permission rules and the permission mode decide as they would without it. A hook that
  answered "allow" would switch those off.
- **The branch and the commit are read from the files of `.git`**, not asked of git: a
  process more on every call would double what the hook costs. `HEAD`, then the ref as a
  file or in `packed-refs`; a detached HEAD is no branch; in a linked worktree `.git` is a
  file that names the folder, and the branch is kept in the main one (`commondir`).
- **A release check file that is missing or broken is no release check.** That is the
  stricter of the two readings, so it is not an error.
- **The log is JSON lines** (`at`, `tool`, `rule`, `reason`), like `flaky-log.jsonl`. A
  reason names a command, an option or a path. It never holds what a file was to contain.
- **The reason ends by saying what it is**: a rule of the repository, not a fault to get
  around; do not try the same thing another way; if it is needed, stop and say so. A model
  that reads only "blocked" looks for another route, which is the opposite of what a rule
  is for.
- **A version tag goes on the checked commit only.** `git tag v2.0.1` is allowed when the
  release check passed for 2.0.1 at HEAD; with a commit after the name it must be `HEAD` or
  that commit. `V2.0.1` is the same tag on a disk that ignores case. A name the shell would
  fill in (`v$VERSION`) is denied: the guard cannot tell which version it is.
- **The temp folder is the machine's** (`os.tmpdir()`), which is where Claude Code keeps its
  scratch folder and the output of background tasks.
- **Claude Code's own folders are outside.** Its memory files and plan files live under
  `~/.claude/`, which is neither the project nor the temp folder, so a Write there is denied
  like any other. That follows from the rule as the brief has it and was not decided
  separately; if memory is to stay writable, it is one more allowed folder in `decide`.
- **Permission rules stand beside the hook.** `permissions.allow` lists what the daily work
  runs, so that it does not ask: the nine `pnpm` scripts of the checks and the build,
  `node scripts/agent/*`, `node tests/chrome/run.mjs`, and `git status`, `diff`, `log`, `add`,
  `commit`, `push`, each for Bash and for PowerShell. `permissions.deny` repeats two rules,
  forced pushes and `reset --hard`. They are the weaker copy: a permission rule matches the
  text of a command, so `git -C . push --force` is not matched by `Bash(git push --force*)`,
  and Claude Code's documentation says such a rule is not a boundary. What they add is that
  they still hold when hooks are switched off. The allow entries take effect only once the
  trust dialog of this folder has been accepted (`claude doctor` says so until then).
- **Three keys stay out of the project's settings**: `autoContinueAtUsageLimit`,
  `defaultMode` and `remoteControlAtStartup`. They decide how a session behaves for whoever
  opens the repository: whether it waits and goes on by itself, in which permission mode it
  starts, whether it can be steered from elsewhere. Those are each person's own settings.
- **What it costs.** Claude Code's debug log gives 112 to 209 ms for the hook per call,
  about 195 ms as a rule; nearly all of it is Node starting. `decide` itself takes less than
  a millisecond.

### Known gaps

The guard reads; it does not run. What it cannot read, it lets pass.

- **A session started below the root has no guard.** Claude Code on Windows takes the
  project settings from the folder a session starts in. A session started in `tests/chrome`
  ran `git tag -d does-not-exist` unhindered: no hook in its debug log. Start sessions, and
  unattended runs above all, at the root of the repository. (A session that is given these
  settings by `--settings` from a subfolder is blocked on every call, because the hook's
  path then points into the subfolder: that failure is at least closed.) Moving into a
  subfolder during a session is fine.
- **Shell reading is best effort.** Not seen: what a variable holds (`rm -rf "$dir"`); what
  an alias or a shell function stands for, `git config alias.x` and `git -c alias.x=…`
  included; what a script does when it runs (`bash x.sh`, `node x.mjs`, a `pnpm` script) and
  what an interpreter is told to do (`node -e`, `python -c`); paths that reach a delete
  through a pipe from anything but a listing command; where a symbolic link or a junction
  leads (paths are compared as written); downloads (`curl -o`); commands encoded or built at
  run time. A shell syntax the reader gets wrong is read wrong.
- **Only the listed git commands.** `git stash drop`, `git branch -f`, `git checkout -B`,
  `git worktree remove`, `git filter-branch`, `git update-ref --stdin`, and
  `-c core.hooksPath=…` are not covered. Neither is `gh`, which can delete refs and create
  releases through the API.
- **The project folder itself.** `rm -rf .` and `rm -rf .git` are inside the project, so no
  rule is against them.
- **PowerShell coverage is narrower than bash.** The cmdlets listed above and their
  aliases, with parameters matched by name or by the start of it. Not seen: .NET calls
  (`[IO.File]::Delete(…)`), `Start-Process`, `Invoke-Command`, `-EncodedCommand`, splatting,
  and paths that come out of a variable or a pipeline of anything but a listing cmdlet.
  cmd.exe is read only as what `cmd /c` is given, for its common commands.
- **The network from the shell.** On `run/*` the two web tools are limited; `curl` in a
  shell is not.
- **Other tools.** The hook is on seven tools. MCP tools, and whatever else a session has,
  are not asked about.
- **The release check file can be written.** `.agent/` is not protected, so on a branch
  that is not `run/*` a forged `release-check.json` would let a version tag through.

A subagent is not a gap: its calls go through the hook like those of the session that started
it. Tried with one that was asked to run `git tag -d does-not-exist`: the call was blocked,
and the deny is in `guard.log`.

### If the guard blocks everything

It looks like this: every Bash, PowerShell, Edit and Write call comes back with
`PreToolUse:… hook error: [node ${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.mjs]: failed;
blocking because onFailure is "block"`, or with a reason that starts `guard error:`. The
usual causes: Node is not on the PATH of the process Claude Code runs in; `guard.mjs` or
`guard-rules.mjs` does not load (a syntax error, a file moved); `.git/HEAD` cannot be read.

An agent cannot repair this: the edit that would fix the file is blocked too. A person does
one of two things, in an editor or a terminal of their own:

1. Create `.claude/settings.local.json` with `{ "disableAllHooks": true }`. The file is
   git-ignored. Tried with new sessions in a folder whose hook cannot start: every call
   blocked without the file, none with it. A running session reloads its settings files when
   they change (that is how the guard came into the session that built it), so it should not
   need a restart; if it does, restart it. The two permission rules against forced pushes
   and `reset --hard` are not hooks and still hold.
2. Or delete `.claude/settings.json` (`git checkout -- .claude/settings.json` brings it
   back).

Then repair, and check before switching the guard on again: `pnpm test` runs the rules'
table and the hook's own test, and

```sh
echo '{"tool_name":"Bash","tool_input":{"command":"git status"}}' | node .claude/hooks/guard.mjs
```

prints nothing when all is well, and a deny with the error when it is not. Remove
`settings.local.json` (or restore `settings.json`) last.

### Changing the guard

The hook loads `guard.mjs` and `guard-rules.mjs` anew for every call, so a change is live
the moment the file is saved, and a file saved half-way blocks everything, the next save
included. Change a copy, run the tests against it, and put it in place in one step. On a
`run/*` branch both files and the settings are protected: a change to the guard is made on
`main`, by a session a person is watching.
