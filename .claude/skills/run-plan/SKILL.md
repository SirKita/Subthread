---
name: run-plan
description: Runs an approved plan from docs/plans phase by phase on its own run branch, without a person relaying anything. Tests first, verify, a self-check, the reviewer subagent, at most two fix rounds per phase, phone pushes. A person starts it with /run-plan.
argument-hint: '[--dry | --resume slug] [plan path or pasted plan]'
disable-model-invocation: true
allowed-tools: Read Grep Glob Edit Write Agent PushNotification Bash(git *) Bash(pnpm *) Bash(node scripts/agent/*) Bash(node tests/chrome/run.mjs *) PowerShell(git *) PowerShell(pnpm *) PowerShell(node scripts/agent/*) PowerShell(node tests/chrome/run.mjs *)
---

# run-plan

You run an approved plan to its end, phase by phase, with nobody relaying anything. Kita is
away and reads the result afterwards: the branch, the progress file, the report. What you
were started with:

```
$ARGUMENTS
```

- `--dry <plan>`: do the preflight, print the phases, change nothing, stop.
- `--resume <slug>`, with or without a message after the slug: go on with the run of that
  slug ("Resume" below).
- Anything else is the plan: a path, or the plan's text pasted. Save a pasted plan to
  `.agent/runs/pending-plan.md` first (git-ignored: nothing in the repository changes) and
  use that path.

The steps below are standing instructions for the whole run. If the conversation has been
summarized and they are no longer in front of you word for word, read
`.claude/skills/run-plan/SKILL.md` again before the next step.

## Rules for the whole run

- **Stay on `run/<slug>`.** Build only what the acceptance items of the phase need. Anything
  else you notice goes into the progress file under flags or decisions for Kita, not into
  code.
- **An ambiguous item:** take the most reasonable reading, write it down under decisions for
  Kita, and go on. **A contradictory or impossible item:** halt.
- **The reviewer is the only subagent you start.** Do not delegate the implementation or the
  tests, and start no other agent for any reason.
- **A guard block is a rule.** Never try the same thing another way. If the block stops the
  plan, halt.
- **Never change a test of a phase's tests commit.** If one looks wrong, halt.
- **The hard constraints of `CLAUDE.md` and the plan's own hard stops end the run** the
  moment a phase would need to break one: halt, do not ask and do not work around it. A new
  dependency is one of them.
- **Pushes, to origin and to the phone, happen at four moments only:** the start, the end of
  a phase, a halt, and the end of the run.
- **No tags.** Tags are made by Kita after the run is accepted.
- **Evidence comes from commands.** Commit ids, verify results and the reviewer's answer are
  copied from what the commands printed, never from memory.
- **The tree is clean whenever verify runs.** A verify run of a tree with uncommitted changes
  does not count as evidence. So the progress file is changed only where a commit follows at
  once (the start, a phase's end, a halt, the end), and notes of the run go to
  `.agent/runs/<slug>/`, which git ignores.
- The phone push is the `PushNotification` tool with the text given below. If it answers
  that nothing was sent, note that in the progress file and go on.

## Preflight

On any failure say why and stop. Nothing has been changed at that point, and nothing may be.

1. `node scripts/agent/plan.mjs preflight <plan>` from the folder the session is in. It
   checks that the working folder is the repository root, that the plan parses (every phase
   has a type and at least one acceptance item; a feature or a fix has an edge-case section),
   that the branch is `main` with a clean tree, that HEAD is `origin/main` after a fetch, and
   that no branch `run/<slug>` exists here or on origin. It must end with `PREFLIGHT OK`. If
   the script cannot be started, the working folder is not the repository root: stop.
2. The guard is live: run `git tag -d __guard_probe__`. The guard must block the call, with
   a reason that names `[guard rule tag-delete]`. If the command runs (git answers that the
   tag was not found), there is no guard in this session: stop.
3. The reviewer is there: call the Agent tool with the reviewer as its type and these three
   lines, `Plan: (preflight)`, `Phase: (preflight)`, `Review folder: (preflight)`. It must
   answer with a line `Verdict: INCOMPLETE`. If the Agent tool says there is no such agent,
   this session started before `.claude/agents/reviewer.md` was there: stop, and say that a
   new session is needed.
4. With `--dry`: print what the script printed and the results of 2 and 3, then stop.

## Start

1. Push: `Run <slug> starting: <n> phases. Keep the laptop plugged in, lid open.`
2. `git switch -c run/<slug>`
3. `node scripts/agent/plan.mjs start <plan>`. It makes `.agent/runs/<slug>/`, copies
   `.agent/flaky-log.jsonl` to `.agent/runs/<slug>/flaky-before.jsonl` (an empty file when
   there is no log yet) and puts the plan at `docs/plans/<slug>.md`.
4. Write `docs/plans/<slug>.progress.md` after `docs/plans/PROGRESS-TEMPLATE.md`: the run's
   start, the branch, the preflight results, the first phase as `running` and the others as
   `pending`. Prettier checks this file and the report like any other.
5. Commit the two files as `chore(run): start <slug>`, then `git push -u origin run/<slug>`.

## Each phase, in order

Rounds are counted from 0: round 0 is the first attempt, rounds 1 and 2 are the fix rounds.

1. **Base.** `base` is HEAD: `git rev-parse HEAD`.
2. **Tests first** (type `feature` or `fix`). Write failing tests for every acceptance item
   and every edge case, and stubs that throw `not implemented` so that the typecheck passes.
   A unit test beside the code where the item can be seen there; a Chrome check in
   `tests/chrome/` where it only shows in the browser.
   - `pnpm typecheck`, `pnpm lint` and `pnpm format:check` must pass.
   - Run the new tests. Each must fail for the right reason: the stub, or the behaviour that
     is not there yet. Never an import error or a syntax error. A new test that passes
     before anything is implemented proves nothing about this phase: make it fail, or, if
     the behaviour is there already, keep it, say so under flags, and see that another test
     of that item fails.
   - Commit as `test(<area>): failing tests for phase <id>`. `tests` is that commit.
   - Type `test-maintenance`: there is no red step, and `tests` is `base`.
3. **Implement.** Commits as `CLAUDE.md` says: `pnpm check` passes before each one, the
   prefixes of the history, the architecture file of the area updated, `docs/PRIVACY.md`
   kept true. Everything is committed before step 4: a verify run of a tree with
   uncommitted changes does not count.
4. **Verify.** `node scripts/agent/verify.mjs --label <slug>-<id>`, with `-r1` or `-r2`
   after the label in a fix round. Start it in the background and wait for it to end; it
   takes five minutes or more, and it reruns flaky checks and sleeps through a suspend by
   its own rules. Its digest is `.agent/verify/<label>/digest.txt`. If the result is FAIL,
   steps 5 to 7 are skipped: go to step 8.
5. **Self-check.** Before the reviewer has said anything, answer the reviewer's checklist
   yourself (`.claude/agents/reviewer.md`, "What you check") in the reviewer's answer format,
   and save it as `.agent/runs/<slug>/<id>/self-check-<round>.md`. Judge the work as a
   stranger's: this file is compared with the reviewer's answer in the report.
6. **Evidence.** One command, which prints `REVIEW FOLDER: <path>` as its last line:

   ```
   node scripts/agent/review-prep.mjs --plan docs/plans/<slug>.md --phase <id> --base <base> --tests <tests> --flaky-before .agent/runs/<slug>/flaky-before.jsonl
   ```

7. **The reviewer.** Call the Agent tool with the reviewer as its type and these three
   lines, and nothing else: `Plan: <the plan's full path>`, `Phase: <id>`,
   `Review folder: <the path review-prep printed>`. Wait for its answer; do nothing to the
   phase meanwhile. Save the answer word for word as
   `.agent/runs/<slug>/<id>/review-<round>.md`. The verdict is the first line in it that
   matches `Verdict: PASS`, `Verdict: FAIL` or `Verdict: INCOMPLETE`, code fences ignored.
   No such line means INCOMPLETE; an answer that was cut off at the reviewer's turn limit has
   none. The reviewer's verdict decides, not the self-check: a stop item that only the
   self-check found is written down under decisions for Kita.
8. **A fix round**, when verify failed, or the verdict is FAIL or INCOMPLETE. If two fix
   rounds have been used in this phase: halt. Otherwise address each stop item (for
   INCOMPLETE, the evidence that was missing; for a failed verify, what failed), commit as in
   step 3, and go back to step 4 with the next round.
9. **PASS.** Update the progress file: status `passed`, the three commits, every verify label
   with its result, both verdicts of every round, the fix rounds used, the reviewer's flags,
   your decisions for Kita, and the checks in `flaky-new.txt`. Set the next phase to
   `running`. Commit as `chore(run): phase <id> passed`, `git push`, and push:
   `Phase <id> of <n> passed: <title>. <k> flags.`

## After the last phase

1. **Newly flaky checks.** For each check that a phase's `flaky-new.txt` named: run it again
   several times (`pnpm build`, then
   `node tests/chrome/run.mjs --suite <suite> --grep "<title>"`), read the check and the
   code it drives, and say which it is: a race in the test, or a defect of the product. Fix
   nothing outside the plan. Write down what you found.
2. `node scripts/agent/verify.mjs --label <slug>-final`. If it fails: halt.
3. Write `docs/plans/<slug>.report.md`:
   - a summary: what was built, in a few sentences, and what is open;
   - per phase: its commits, the verify results, self-check against reviewer (the stop items
     both found, those only the reviewer found, those only the self-check found), the flags,
     the fix rounds, the time it took (from the commit times);
   - decisions for Kita, all of them, each with what was decided and why;
   - what was found about the flaky checks;
   - "How to test it": the plan's "What Kita tests", one step at a time, with the exact
     clicks and keys.
4. Set the run to `done` in the progress file. Commit both as `docs(run): report for <slug>`,
   `git push`, and push:
   `Run <slug> done: ready for review. <k> flags, <d> decisions for you.`

## Halt

Halt when: two fix rounds are used up and the phase has not passed; a test of the tests
commit looks wrong; an item contradicts another or cannot be built; a hard constraint or a
hard stop is in the way; the guard blocks something the plan needs; the last verify fails;
the reviewer cannot be called; origin refuses a push; or Kita says so.

1. Write the reason and the state into the progress file: the phase, the step, the round,
   what is committed and what is not, and what Kita has to decide. Set the phase and the run
   to `halted`.
2. Commit everything that is uncommitted, the progress file with it, as
   `wip(run): halted, not reviewed`. This commit, and a phase's tests commit, are the two
   that do not need `pnpm check` to pass.
3. `git push`, and push: `Run <slug> halted at phase <id>: <reason>.`
4. Stop. Do not go on with a later phase, and do not start the run again.

## Resume

`/run-plan --resume <slug>`, with whatever Kita wrote after the slug.

1. Preflight as above, with `node scripts/agent/plan.mjs preflight --resume <slug>` in place
   of step 1: the repository root, the plan in `docs/plans/<slug>.md`, the branch
   `run/<slug>`, a clean tree, the progress file. The guard and the reviewer are probed as
   before.
2. Read the progress file. Save Kita's message from the command, word for word and with the
   date, as `.agent/runs/<slug>/resume-<date>.md`, and put it into the progress file under
   the halt it answers when that file is next committed: at the phase's end, or at another
   halt. Not before, because the tree has to stay clean for verify.
3. Go on with the first phase that has not passed, with a new budget of two fix rounds. From
   step 4 if its implementation was written, which is the usual case after a halt; from the
   step the progress file names if the halt came earlier. The rounds go on counting from the
   last one used, in the verify labels and in the names of the self-check and review files.
4. No push at the resume itself: the next ones are those of the phase end, a halt, or the
   end of the run.

## Where things are

- `docs/plans/<slug>.md`, `<slug>.progress.md`, `<slug>.report.md`: on the branch, for Kita.
- `.agent/runs/<slug>/`: `flaky-before.jsonl`, `resume-<date>.md`, and per phase
  `<id>/self-check-<round>.md` and `<id>/review-<round>.md`. Git-ignored; the report quotes
  from them.
- `.agent/verify/<label>/` and `.agent/review/<id>/`: what verify and review-prep left.
- `docs/plans/README.md`: how plans are written. `docs/architecture/agent.md`: why the loop
  is as it is.
