# Architecture: the PDF reader

The reader page (`reader.html`): pdf.js behind two files, what is stored in IndexedDB, and
side questions about a PDF (context, request layout, regions, saved threads, marks). The
toolbar and popover it mounts and the API client are shared code (`shared.md`). No line
cap: a decision is written down in full.

## Files

- `src/entrypoints/reader/` — PDF reader page (unlisted `reader.html`): `App.tsx` (open flows,
  recents, theme, page-wide keys, wheel and drop, mounting the shared UI), `Toolbar.tsx`,
  `Menu.tsx`, `EmptyState.tsx`.
- `src/lib/reader/` — `pdf.ts` (the only `getDocument`), `viewer.ts` (`ReaderViewer` over pdf.js),
  `db.ts` (IndexedDB: documents, page text, threads), `doc-id.ts`, `view-state.ts`, `zoom.ts`,
  `theme.ts`, `files.ts` (picker, drop, handles), `errors.ts`. Side questions: `selection.ts`,
  `region.ts`, `region-select.ts`, `page-window.ts`, `page-text.ts`, `page-image.ts`,
  `page-image-cache.ts`, `context-plan.ts`, `document-context.ts` (`assembleContext`),
  `document-surface.ts`, `document-history.ts`, `marks.ts`, `marks-layer.ts`, `thread-marks.ts`.

## pdf.js and the page

- **The reader keeps pdf.js behind two files.** `pdf.ts` and `viewer.ts` use pdf.js core plus its
  viewer components (`PDFViewer`, `EventBus`, `PDFLinkService`), not the prebuilt viewer, a whole app
  we would have to patch. The Preact UI speaks `ViewState`, `Zoom` and `Spread` only. pdf.js 6
  postdates most training data: read the installed types and source, not memory.
- **Bytes only.** A PDF is opened from bytes the user picked or dropped. Never pass a `url` to
  `getDocument`: pdf.js would fetch it. Its own workers, cMaps, standard fonts, wasm decoders, ICC
  profile and license files ship in the zip and load from the extension's own origin. No CDN.
- **CSP `'wasm-unsafe-eval'` on extension pages.** pdf.js decodes JPEG 2000, JBIG2 and ICC colour
  with bundled WebAssembly; the default CSP forces its JavaScript decoders (a JPEG 2000 page: 10.3 s
  instead of 1.5 s). Not a permission, no remote code; no other manifest key changes for the reader.
- **A restored position is held while pages draw (`#settle` in `viewer.ts`).** pdf.js rounds a page
  box down to device pixels when it first draws it, so a position restored before that lands a few
  pixels off and would creep with every reopen. For 3 s each `pagerendered` puts the view back, until
  the user acts or something else scrolls; nothing is saved meanwhile. `view.page` is the toolbar's
  page, `top`/`left` are PDF points relative to it.
- **Reader chrome.** The toolbar `preventDefault`s mousedown (not on the page field) so focus and
  selection stay in the document and scrolling keys work after a click. `.rd-stage` and `.rd-viewer`
  are stacking contexts: pdf.js's loading overlay has its own z-index and otherwise covers the menus.
  Dark pages are `invert(0.9) hue-rotate(180deg)` on the page canvas, images included (by decision).

## Stored data

- **Reader data is one IndexedDB database (`db.ts`), no `unlimitedStorage`.** 20 documents, oldest
  `lastOpened` evicted: `{ docId, name, size, pageCount, lastOpened, view, handle? }`. `docId` is the
  SHA-256 of the file bytes, because pdf.js's fingerprint can repeat across edited copies. The tab
  keeps its `docId` in the URL fragment so a reload finds its document.
- **File handles, never copies; access is Chrome's to give.** Measured in Chrome 157: after a reload
  a stored handle reports `prompt` unless another open tab still holds that file, so a reload usually
  shows the empty state with that document first in recents, and one click asks again. Chrome refuses
  stored handles in protected folders (AppData, so temp): `fileFromDrop` keeps only readable ones.
- **Reader and key.** The reader never reads `settings`: `get-config` carries `hasApiKey`,
  `readerTheme` and `readerContext`, `set-reader-theme` stores the theme, so no second page handles
  the key.
- **Page text is cached per `(docId, page)`** in the `pageText` store (with `hasText`), written
  only for a stored document and removed with it, and extracted only for pages a request needs.
- **Threads are stored as references (`db.ts`, `document-history.ts`).** Per docId: page, kind,
  rects, the quote of a text selection (a region has only a label, never stored or sent) and the
  exchanges with sources. Never page text or image bytes: a reopened thread builds its context
  again from the open PDF. 500 per document, least recently updated evicted. Threads belong to
  the file's content, not to its recent-files record: removing or evicting the record keeps them.

## Side questions

- **The reader's surface (`document-surface.ts`).** Its history is that of the open document
  (`historySourceId()` is the docId) and `inputGuard` is false. The reader's page-wide key and
  wheel handlers still `preventDefault` their shortcuts but do nothing while the event comes from
  our UI, so typing a question never zooms, scrolls or opens the file picker. Nothing is read
  from the PDF or sent until Explain is clicked or a question is submitted.
- **What a PDF question carries (`page-window.ts`, `context-plan.ts`, `document-context.ts`).**
  `readerContext` indexes the stops 1, 3, 5, 10, 20 pages and whole document (default 5 pages). A
  window of N pages has `max(1, floor((N−1)/3))` pages after the current one and the rest before;
  at a document edge the unused pages go to the other side. The current page always goes as an
  image (WebP, quality 0.8, long edge 1568 px) plus its text; other pages go as text, or as an
  image when they have no text layer (under 16 characters). At most 20 images, nearest pages
  first; a scanned page beyond that is listed as omitted. Ceiling: 90,000 estimated input tokens
  (text at chars/3.5, an image at `ceil(w/28) × ceil(h/28)`), because Haiku 5.5 input costs five
  times more once the whole prompt passes 100,000 tokens; over it the farthest pages are dropped,
  never the current page. "Nearest" and "farthest" are by `pageDistance`: a page after the
  current one counts twice as far as one before it. Whole document: pages are read outward in
  that order and the first that does not fit ends it, so a long book costs the pages sent plus
  one, never its whole text; the notice names the range. The selection is budgeted as a fixed
  reserve, not its real size, so the pages chosen at the ceiling do not vary with the selection.
- **Document request layout and caching (`document-prompts.ts`).** One system prompt for Explain,
  Ask and follow-ups: the system prompt precedes the messages in the cache prefix, so a prompt
  that changed with the mode made the first follow-up pay for the pages again (1.3.0). First user
  message: labelled page images (current page first, then scanned pages in page order), the
  `<document>` text block with cache breakpoint 1, then the selection part (`<highlight page>`,
  or label, crop and `<selection kind="region">`) with the instruction, ending in breakpoint 2.
  Breakpoint 1 serves a second question on the same page: the pages do not depend on the
  selection, and rendered page images are kept in a small in-memory cache because an image
  encoded again need not come out identical. Breakpoint 2 serves follow-ups: the surface prepares
  a selection once (a `WeakMap` keyed by the context object) and resends that message byte for
  byte. The chat prompts are untouched; the search sentences are the shared `GROUNDING_SEARCH`.
- **Region select (`region.ts`, `region-select.ts`).** While the crosshair mode is on, the module
  owns the mouse over the pages: it listens at window capture and stops the events, so no text
  selection starts, no link is followed and the shared UI does not take the release for the end
  of a selection. The region is one rect in PDF points, sent as a picture rendered from the PDF,
  not the screen (long edge up to 1568 px, at most 4 px per point), as one of the 20 images.
- **Marks are the saved threads, drawn (`marks.ts`, `marks-layer.ts`, `thread-marks.ts`).** No
  store of their own. One overlay per page, children in percentages of the page box, so zoom,
  layout and theme need no recalculation. pdf.js empties a page element when it redraws it, so a
  `MutationObserver` puts the overlay straight back. Only the margin markers take pointer events;
  markers closer than 3% of the page height get separate columns. A selection being asked about
  is "pending" until its thread is saved. "Show marks" is in the reader page's `localStorage`, a
  display preference kept out of `settings` so `get-config` and its tests did not change.
- **Toolbar icon on a reader tab.** `tabs.sendMessage` reaches a page of ours in that tab, so the
  shared `App` gets `open-history` there; `canOpenHistory` refuses while no document is open, and
  `handleActionClick` opens no second reader for a tab with the reader's URL (visible to us).
- **Reader logging is counters only.** After each answer the reader calls `console.debug` with
  input, output, cache read, cache write, image count and pages included. Never text.
