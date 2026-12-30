# Plan: sample, a page label for the reader

Slug: sample

## Goal

A plan small enough to try the loop on. It adds one pure helper that says where a reader is
in a document, `p. 3 of 8`, and then tidies the helper's tests.
`/run-plan --dry docs/plans/sample.md` reads this file and changes nothing.

## Out of scope

Using the helper anywhere. Nothing in the reader's interface changes.

## Hard stops for this run

- No change under `src/entrypoints/` or `src/ui/`.

## Phase p1: say where a reader is

Type: feature

A pure function `pageLabel(page: number, pageCount: number): string` in
`src/lib/reader/page-label.ts`, with its tests beside it.

### Acceptance

1. `pageLabel(3, 8)` is called -> it returns `p. 3 of 8`.
2. `pageLabel(1, 1)` is called -> it returns `p. 1 of 1`.

### Edge cases

- The page is below 1 or above the page count -> it is brought into the document:
  `pageLabel(0, 8)` is `p. 1 of 8` and `pageLabel(9, 8)` is `p. 8 of 8`.
- The page count is 0 -> an empty string: there is no page to name.

### Notes

The recent-files list writes the same words today; do not change it in this plan.

## Phase p2: one table for the label tests

Type: test-maintenance

### Acceptance

1. The tests of `pageLabel` are rewritten as one table of inputs and expected labels ->
   `pnpm test` runs the same cases as before, and all of them pass.

## What Kita tests

1. Run `pnpm test`.
2. See `src/lib/reader/page-label.test.ts` among the files that passed.
