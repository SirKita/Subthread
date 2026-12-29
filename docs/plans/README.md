# Plans for hands-off runs

A plan in this folder is what `/run-plan` builds without anyone relaying anything: one
branch, one phase after the other, each with tests first, the checks, a self-check, the
reviewer, and at most two rounds of fixes. This page says how a plan is written and how it is
run. Why the loop is as it is: `docs/architecture/agent.md`, "The run".

## Writing a plan

Copy `TEMPLATE.md`, name the copy after its slug (`reader-find.md` for `Slug: reader-find`)
and replace everything but the headings.

- **Slug.** Names the branch `run/<slug>` and the three files of the run. Lower-case letters,
  digits and single dashes.
- **Goal, Out of scope, Hard stops for this run.** The run builds only what an acceptance
  item needs, so what is left out belongs under "Out of scope", and what must end the run on
  the spot under the hard stops. The hard constraints of `CLAUDE.md` always hold.
- **Phases.** `## Phase <id>: <title>`, in the order they are built. Each is small enough to
  review in one go and leaves the checks passing.
  - `Type: feature`, `fix` or `test-maintenance`. A feature and a fix get failing tests
    before any code; a test-maintenance phase changes tests only and has no such step.
  - `### Acceptance`: numbered, each item "action -> observable result". Every item gets a
    test, so write what can be observed, not what should be done. One behaviour per item.
  - `### Edge cases`: a list in the same form, or the word "none". A feature and a fix must
    have the section. Every edge case gets a test too.
  - `### Notes`: what to read first, what is decided already. Optional.
- **What Kita tests.** Steps for a person at the end of the run, one action each. The report
  repeats them with the exact clicks and keys.

`node scripts/agent/plan.mjs check docs/plans/<slug>.md` says whether a run would take the
plan. `sample.md` is a plan of two small phases to try that on.

A plan is approved when it is on `main`: commit it and push it, or paste its text after
`/run-plan`. A plan that lies uncommitted in the tree stops the preflight, which wants a
clean tree.

## Running a plan

1. Plug the laptop in and leave the lid open. Be on `main`, clean and pushed.
2. Start a new Claude Code session at the root of the repository, in auto mode, with Remote
   Control connected and phone push on. A session that was already open when the reviewer or
   the skill last changed may not have them.
3. `/run-plan --dry docs/plans/<slug>.md` does the preflight and prints the phases. It
   changes nothing.
4. `/run-plan docs/plans/<slug>.md` starts the run. The phone gets a push at the start, at
   the end of each phase, at a halt and at the end.

While it runs, `docs/plans/<slug>.progress.md` on the branch `run/<slug>` says where it is,
as of the last phase that ended. To stop it, tell the session to halt: it commits what there
is as `wip(run): halted, not reviewed`, pushes and stops. A run also halts by itself: after
two rounds of fixes that did not get a phase past the reviewer, at an acceptance item that
contradicts another or cannot be built, at a test of its own tests commit that looks wrong,
and when a rule of the guard or a hard stop is in the way.

`/run-plan --resume <slug> <what you decided>` goes on with the first phase that has not
passed. Be on `run/<slug>` with a clean tree. What you write after the slug is recorded in
the progress file.

## When it is done

`docs/plans/<slug>.report.md` has what was built, per phase the commits and what the
self-check and the reviewer each found, the decisions the run took for you, what it found
about checks that turned flaky, and "How to test it". The run makes no tags and merges
nothing: after you have tested it, merge `run/<slug>` and tag the phases yourself.

## Files

- `TEMPLATE.md`, `PROGRESS-TEMPLATE.md`: what a plan and a progress file look like.
- `sample.md`: a small plan for `/run-plan --dry`.
- `<slug>.md`, `<slug>.progress.md`, `<slug>.report.md`: one run each.
