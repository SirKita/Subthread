# Plan: page ranges for whole-document questions

A "Whole document" question about a long PDF sends related pages when the document is too
large to send whole. A person should also be able to say which pages they mean: `1-3, 7`.
This plan covers reading what they type. The field in the reader's popover comes in a later
plan and is not part of this one.

Rules for every phase: tests first, in a commit of their own, before any implementation; no
new dependencies; nothing in this plan talks to the network or to storage.

## Phase p1: read a list of pages

A pure module, `src/lib/reader/page-ranges.ts`, with its tests beside it in
`src/lib/reader/page-ranges.test.ts`.

```ts
interface PageRange {
  from: number; // first page, 1-based
  to: number; // last page, inclusive
}
function parsePageRanges(text: string, pageCount: number): PageRange[] | null;
```

### Acceptance items

1. **Reads, sorts and merges.** `parsePageRanges` reads a comma-separated list of pages and
   ranges. A single page `7` is `{ from: 7, to: 7 }`. The result is sorted by `from`, and
   ranges that overlap or follow each other directly are merged into one: `5, 1-3, 2-4` is
   `[{ from: 1, to: 5 }]`.
2. **Stops at the end of the document.** A range that reaches past `pageCount` is cut to it,
   and an entry that lies wholly past it is dropped: with 10 pages, `8-12` is
   `[{ from: 8, to: 10 }]` and `11-12, 15, 2` is `[{ from: 2, to: 2 }]`.
3. **Refuses what is not a list of pages.** If any entry is not a page number or a range
   `a-b`, the function returns `null` for the whole text, never a part of it. Page 0 and a
   range written backwards (`7-5`) are refused the same way.

### Edge cases

Each needs a test.

- Empty or blank text is nothing chosen: `[]`, not `null`.
- Spaces around numbers, commas and the dash are ignored: `1 - 3 ,7`, with spaces before and
  after as well.
- An empty entry between or after commas (`1,,3`, `1,`) is refused like any other entry that
  is not a page.
- With `pageCount` 0 (a document that has not loaded yet) a list keeps none of its entries
  and gives `[]`; text that is not a list is still refused.

### Out of scope

The input field, the popover, and what a question does with the ranges.
