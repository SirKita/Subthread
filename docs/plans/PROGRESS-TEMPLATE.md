# Progress: your-slug

The run-plan skill writes this file as `docs/plans/<slug>.progress.md` on the run's branch
and brings it up to date at the end of every phase, at a halt and at the end. Commit ids,
verify results and verdicts are copied from what the commands printed.

- Plan: `docs/plans/your-slug.md`
- Branch: `run/your-slug`
- Run started: 2027-01-05T09:00:00Z, at `main` commit `0000000`
- Run status: running | halted | done
- Phone pushes: sent | not sent (why)

## Preflight

| Check                                                    | Result           |
| -------------------------------------------------------- | ---------------- |
| The working folder is the repository root                | ok               |
| The plan parses                                          | ok: 3 phases     |
| On `main`, clean tree, HEAD is `origin/main` after fetch | ok: `0000000`    |
| No branch `run/your-slug` here or on origin              | ok               |
| The guard blocks `git tag -d __guard_probe__`            | ok: `tag-delete` |
| The reviewer answers                                     | ok: INCOMPLETE   |

Flaky checks known before the run: 0 (`.agent/runs/your-slug/flaky-before.jsonl`)

## Phases

| Phase | Type             | Status  | Fix rounds | Reviewer | Flags |
| ----- | ---------------- | ------- | ---------- | -------- | ----- |
| p1    | feature          | pending | 0 of 2     |          |       |
| p2    | fix              | pending | 0 of 2     |          |       |
| p3    | test-maintenance | pending | 0 of 2     |          |       |

## Phase p1: title of the first phase

- Status: pending | running | passed | halted
- Commits: base `0000000`, tests `0000000`, head `0000000`
- Started and ended: from the commit times
- Verify: `your-slug-p1` pass | fail; `your-slug-p1-r1` pass | fail
- Self-check: round 0 PASS | FAIL | INCOMPLETE; round 1 ...
- Reviewer: round 0 PASS | FAIL | INCOMPLETE; round 1 ...
- Fix rounds used: 0 of 2, and what each one fixed
- Flags: none, or one line each (the reviewer's, and what was noticed and not built)
- Decisions for Kita: none, or one line each: what was unclear, what was taken, why
- Newly flaky checks: none, or the titles in `flaky-new.txt`

One such section per phase, in the order of the plan.

## Halt

Not halted.

When the run halts: the phase, the step and the round; the reason; what is committed and what
is in the `wip(run)` commit; what Kita has to decide. When it is resumed: the date and Kita's
message from `/run-plan --resume`, word for word.
