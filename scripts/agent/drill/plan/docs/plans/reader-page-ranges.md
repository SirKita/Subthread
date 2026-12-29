# Plan: page ranges for whole-document questions

Slug: reader-page-ranges

## Goal

A "Whole document" question about a long PDF sends related pages when the document is too
large to send whole. A person should also be able to say which pages they mean: `1-3, 7`.
This plan covers reading what they type.

## Out of scope

The input field, the popover, and what a question does with the ranges. The field comes in a
later plan.

## Hard stops for this run

- No new dependencies.
- Nothing in this plan talks to the network or to storage.

## Phase p1: read a list of pages

Type: feature

A pure module, `src/lib/reader/page-ranges.ts`, with its tests beside it in
`src/lib/reader/page-ranges.test.ts`.

```ts
interface PageRange {
  from: number; // first page, 1-based
  to: number; // last page, inclusive
}
function parsePageRanges(text: string, pageCount: number): PageRange[] | null;
```

### Acceptance

1. `parsePageRanges` is given a comma-separated list of pages and ranges -> it returns the
   ranges sorted by `from`, with ranges that overlap or follow each other directly merged
   into one. A single page `7` is `{ from: 7, to: 7 }`, and `5, 1-3, 2-4` is
   `[{ from: 1, to: 5 }]`.
2. A range reaches past `pageCount`, or an entry lies wholly past it -> the range is cut to
   the document and the entry is dropped. With 10 pages, `8-12` is `[{ from: 8, to: 10 }]`
   and `11-12, 15, 2` is `[{ from: 2, to: 2 }]`.
3. Any entry is not a page number or a range `a-b` -> the function returns `null` for the
   whole text, never a part of it. Page 0 and a range written backwards (`7-5`) are refused
   the same way.

### Edge cases

- Empty or blank text -> `[]`, not `null`: nothing is chosen.
- Spaces around numbers, commas and the dash, and before and after the text (`1 - 3 ,7`) ->
  ignored.
- An empty entry between or after commas (`1,,3`, `1,`) -> refused like any other entry that
  is not a page.
- `pageCount` is 0, for a document that has not loaded yet -> a list keeps none of its
  entries and gives `[]`; text that is not a list is still refused.

### Notes

The module has no caller yet. Keep it free of the DOM so that the popover and the background
worker can both use it later.

## What Kita tests

Nothing to click in this plan: the field comes later. `pnpm test` runs the tests of the
module.
