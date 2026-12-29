# Plan: what this run builds, in a few words

Slug: your-slug

The slug names the run: the branch `run/your-slug`, and in this folder `your-slug.md`,
`your-slug.progress.md` and `your-slug.report.md`. Lower-case letters, digits and single
dashes, 40 characters at most. Replace everything in this file but the headings; `README.md`
beside it says what each part is for.

## Goal

What is true when the run is done, and why it is wanted. Two or three sentences.

## Out of scope

What this run must not build, even where it looks close. A run builds only what an acceptance
item needs.

## Hard stops for this run

What ends the run at once if a phase would need it, beyond the hard constraints of
`CLAUDE.md`, which always hold. Write "none" if there is nothing to add.

- No change to `src/ui/`.

## Phase p1: title of the first phase

Type: feature

What the phase is for and where it lives.

### Acceptance

1. What a person or a caller does -> what can be observed afterwards.
2. One item per behaviour, each with an arrow -> each gets a failing test before any code.

### Edge cases

- A condition at the edge -> what can be observed then.

### Notes

Files to read first, decisions already taken, traps. Leave the section out if there are none.

## Phase p2: title of a fix

Type: fix

### Acceptance

1. What is done that went wrong before -> what happens now.

### Edge cases

none

## Phase p3: title of a phase that only touches tests

Type: test-maintenance

### Acceptance

1. What is done to the tests -> what a run of them shows.

## What Kita tests

1. One step at a time: what to open, click or type.
2. What should be seen.
