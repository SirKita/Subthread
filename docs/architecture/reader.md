# Architecture: the PDF reader

The reader page (`reader.html`): pdf.js behind two files, search, outline and shortcuts, what
is stored in IndexedDB, and side questions about a PDF (context, related pages, request layout,
regions, saved threads, marks). The toolbar and popover it mounts and the API client are shared
code (`shared.md`). No line cap: a decision is written down in full.

## Files

- `src/entrypoints/reader/` — PDF reader page (unlisted `reader.html`): `App.tsx` (open flows,
  recents, theme, page-wide keys, wheel and drop, mounting the shared UI), `Toolbar.tsx`,
  `Menu.tsx`, `EmptyState.tsx`, `FindBar.tsx`, `Outline.tsx`, `ShortcutsDialog.tsx`.
- `src/lib/reader/` — `pdf.ts` (the only `getDocument`), `viewer.ts` (`ReaderViewer` over pdf.js),
  `db.ts` (IndexedDB: documents, page text, threads), `doc-id.ts`, `view-state.ts`, `zoom.ts`,
  `theme.ts`, `files.ts` (picker, drop, handles), `errors.ts`. Finding one's way: `find-state.ts`
  (what the find bar shows), `outline.ts` (the outline tree and its pages), `shortcuts.ts` (the
  key map, the Escape order, the list of shortcuts). Side questions: `selection.ts`,
  `region.ts`, `region-select.ts`, `page-window.ts`, `page-text.ts`, `page-image.ts`,
  `page-image-cache.ts`, `context-plan.ts`, `document-context.ts` (`assembleContext`,
  `assembleRelatedContext`), `full-text.ts` (the whole text, read in the background),
  `related.ts` (query terms, scoring, choice of related pages), `document-surface.ts`,
  `document-history.ts`, `marks.ts`, `marks-layer.ts`, `thread-marks.ts`.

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

## Search, outline, shortcuts

- **Search sits on pdf.js's find controller, with a bar of our own (`viewer.ts`, `find-state.ts`,
  `FindBar.tsx`).** The controller does the searching, the highlighting in the text layer and the
  stepping; pdf.js's own find bar belongs to its prebuilt viewer, which we do not ship. `Finder`
  in `viewer.ts` subclasses `PDFFindController` and overrides two methods pdf.js documents:
  `match`, which runs once per page and search, tells the reader which pages have been read and
  whether a page has text at all (fewer than 16 characters: a scan, as in `page-text.ts`), and
  `scrollMatchIntoView` hands the current match to the reader, which leaves a match that is
  already on screen where it is and otherwise puts it a third of the way down, clear of the bar
  (pdf.js would jump to every match). That override sets `_scrollMatches`, a field of the
  controller that its typings declare; `pdfjs-dist` is pinned, so an upgrade is where to check it
  again. The debounce is the controller's own `delay` (`FIND_DEBOUNCE_MS`): a search with an empty
  `type` waits for typing to pause, any other starts at once. The bar is told through one
  `FindStatus`; the position ("3 of 41") is counted from the controller's per-page match lists, so
  matches are counted as they arrive even before the view is on one (pdf.js reports 0 of 0 until
  then). Progress is shown only while the first search of a document still reads its pages (600
  pages: 3.5 s measured, a later search 4 ms). "N scanned pages can't be searched" is said once
  per document, when that first reading is complete and while the bar is open. Closing the bar
  clears the highlights and keeps the query, so F3 brings both back. Match colours are two
  variables per theme (`--rd-find`, `--rd-find-current`): green and magenta, neither the amber
  of a thread tint nor the blue of a selection; the text layer is not under the dark theme's
  canvas filter, hence a pair per theme.
- **The outline is read when the sidebar first shows it (`outline.ts`, `Outline.tsx`).**
  `buildOutline` turns pdf.js's items into nodes whose id is their position ("1.0.2"), cleans
  titles, keeps only `http(s)` addresses of entries that leave the document (shown as links to a
  new tab with `noopener noreferrer`), and cuts at 5,000 entries and 12 levels. A branch starts
  closed only when the document's `count` is negative. The entry for the section being read is
  marked: `resolveOutlinePages` resolves every entry's destination to a page once (one or two
  round trips to pdf.js's worker per entry), and `currentOutlineId` picks, of the entries that
  start on the current page or before it, the one that starts last. Measured on the 756-page PDF
  specification: the list is there 0.7 s after the click, the mark 0.3 s later, so this is cheap
  enough to do always. A closed branch is marked for the entry inside it. Open or closed is kept
  in the reader page's `localStorage` (`subthread.reader.outline`), like "Show marks". Above
  820 px of window width the sidebar takes its 264 px from the stage; below, it lies over the
  page.
- **Outline entries do not go through pdf.js's link service.** `PDFLinkService.goToDestination`
  also waits for the destination page's text layer and focuses it when it is drawn. If the reader
  has moved on meanwhile (the page field, another entry), that late focus scrolls back to the
  first destination: found by a Chrome check that navigated twice in quick succession.
  `goToOutline` resolves the destination itself (`resolveDestination`) and calls
  `scrollPageIntoView` with `ignoreDestinationZoom`, so an entry never changes the zoom. Links
  inside pages still use the link service, as before.
- **A preset zoom follows the width it has (`#refit` in `viewer.ts`).** pdf.js works a preset
  (Automatic, Fit width, Fit page) out when it is set and does not watch its container. The
  sidebar takes width from the pages, so a `ResizeObserver` on the container sets the preset
  again when the width changes (the place is kept by pdf.js). The refit runs after the observer's
  callback, not inside it: it changes the layout the observer watches, and Chrome reports a
  "ResizeObserver loop" otherwise. A window resize is covered by the same observer.
- **One key map, one Escape order (`shortcuts.ts`).** `readerKey` decides what a keydown means:
  the Phase 7 shortcuts pass through `shortcutFor` in `zoom.ts` unchanged, then Ctrl/Cmd+F,
  F3 and Ctrl/Cmd+G (what a Mac has in place of F3) with Shift for backwards, and the single
  letters R and O only while nothing is being typed: not in a text field of the reader and not
  anywhere inside the shared UI. Find keys and letters are not claimed while no document is open.
  `SHORTCUT_LIST` is what "Keyboard shortcuts" in the layout menu shows; a test presses every
  listed combination through `readerKey`, so the list cannot drift from the keys. Escape closes
  one thing per press, innermost first (`escapeTarget`): the list of shortcuts, an open menu, a
  toolbar field being edited, then the popover (or the Explain / Ask toolbar), then region
  select, then the find bar. Three parties hear Escape and each asks the same function: the
  page's handler at window capture closes the find bar or the list; `RegionSelect` asks
  `mayCancel` before it ends; the shared UI closes its popover itself. Reader shortcuts do
  nothing while the popover or the find bar has the keyboard, and the Ctrl ones are still
  claimed there so the browser does not zoom the page.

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
  Since Phase 9 that is every page while "PDF context" is the whole document: the text is then
  read ahead in the background (see "Related pages at the top stop"). The find bar does not use
  this cache: pdf.js's find controller keeps its own copy of the text it searches.
- **Page text goes with its document record, on every path (checked in Phase 10).** The privacy
  policy says that removing a document removes its cached text, so the three ways a record goes
  were checked: removed from the recent files (`deleteDocument`), "Clear recent files"
  (`clearDocuments`) and eviction by the cap of 20 (`putDocument`). Each deletes the page text
  in the same transaction as the record. A fourth way, a recent file whose bytes changed on
  disk, goes through `deleteDocument` as well. A tab that still shows the document cannot put
  text back: `putPageText` and `putPageTexts` write only for a stored record, and test for it
  in the transaction that writes, so no row can outlive its record. Measured in Chrome 157: a
  600-page document removed in a second tab while the first was still reading it had 48 rows
  before, none right after and none 15 s later; opened again it was read anew (600 rows in
  5.4 s). `db.ts` did not change in Phase 10. `db-removal.test.ts` goes through both writers of
  page text for each of the three ways, and the `related` Chrome suite removes a recent file
  in a second tab. What a tab holds in memory (the full text of the open document, pdf.js's own
  copy for the find bar, rendered page images) is not stored anywhere and goes when another
  document opens or the tab closes. Threads stay, as decided in Phase 8b.
- **Threads are stored as references (`db.ts`, `document-history.ts`).** Per docId: page, kind,
  rects, the quote of a text selection (a region has only a label, never stored or sent) and the
  exchanges with sources. Never page text or image bytes: a reopened thread builds its context
  again from the open PDF. 500 per document, least recently updated evicted. Threads belong to
  the file's content, not to its recent-files record: removing or evicting the record keeps them.

## Side questions

- **The reader's surface (`document-surface.ts`).** Its history is that of the open document
  (`historySourceId()` is the docId) and `inputGuard` is false. The reader's page-wide key and
  wheel handlers still `preventDefault` their shortcuts but do nothing while the event comes from
  our UI, so typing a question never zooms, scrolls or opens the file picker. Nothing is sent
  until Explain is clicked or a question is submitted. Up to Phase 8b nothing was read from the
  PDF before that either; since Phase 9 page text is read on this device earlier in two cases,
  a search and the top context stop, and it stays on this device until a question is asked.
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
  Phase 9 changes one thing here: at the whole-document stop the text of every page is read in
  the background, and a document that does not fit sends related pages besides this window (last
  section of this file). The window itself is still chosen by the rule above.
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
  Related pages, when there are any, stand between the two: after breakpoint 1, at the start of
  the selection part.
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
  input, output, cache read, cache write, image count and pages included (the nearby pages plus
  any related pages). Never text.

## Related pages at the top stop

Only for "Whole document" on a document that does not fit; smaller stops and documents that fit
are sent exactly as before. Files: `full-text.ts`, `related.ts`, `assembleRelatedContext` in
`document-context.ts`, `buildRelatedBlocks` in `document-prompts.ts`.

- **The whole text is read in the background (`full-text.ts`).** When a document opens with the
  top stop selected, or the setting changes to it, `createFullText` reads every page, one at a
  time and each only when the browser is idle (`requestIdleCallback`, at most 200 ms of
  waiting), so rendering always comes first on pdf.js's single worker. Pages go to the
  `pageText` cache in batches of 24, one transaction each; a reopened document starts from what
  is cached. A question that needs the text first calls `all`, which drops the idle waits, and
  the popover shows "Reading the document… 312 of 756" through `Surface.onPreparing`. Measured
  on the 756-page PDF specification (2.0 million characters), six runs on one machine: the
  background read took between 8 and 17 s, a question asked 1.3 s after opening waited between
  6 and 17 s, and the heap grew by about 5 MB every time. The spread is the machine, not the
  code: within one run the two times were within a second of each other in three runs of four,
  so most of the time is pdf.js extracting text and the idle waits cost little. The text is
  kept in memory while the document is open.
- **Query terms (`relatedQuery`).** The words of the highlight plus those of the question; for a
  region, which quotes nothing, the question alone. Lowercase, split at anything that is not a
  letter or a digit, without a small English stopword list and words under 3 characters. A
  highlight of two to six words is also an exact phrase (a single word is already a term).
- **Scoring is a small BM25 written here (`scorePages`).** No dependency and no stored index:
  a question tokenizes the pages it scores (756 pages, 2.2 million characters: about 130 ms,
  once per popover). The score of a page p is the sum over the query terms t of
  `idf(t) · tf · (k1 + 1) / (tf + k1 · (1 − b + b · len(p) / avglen))`, plus
  `2 · Σ idf(t)` when the page has the exact phrase, with
  `idf(t) = ln(1 + (N − df + 0.5) / (df + 0.5))`, k1 = 1.2 and b = 0.75. A page without a text
  layer scores zero and is not counted in N.
- **Budget: 65% nearby, 35% related (`NEARBY_SHARE`, `chooseRelated`).** Under the same
  90,000-token ceiling the nearby window keeps 65% and is chosen exactly as before. The rest
  goes to related pages: the first 2 pages of the document, then the best-scoring pages outside
  the window, as text, until the first one that no longer fits. With no query terms or no match
  outside the window, the share goes back to the nearby window, less what the two opening pages
  take.
- **Layout and caching.** The nearby window depends on the page and the settings only, so the
  document block stays byte-identical between two questions that both find related pages, and
  keeps cache breakpoint 1. Related pages open the final part of the first message, before the
  selection, in one text block: the line
  `[Pages from elsewhere in the document that mention the selection.]`, then
  `<related_pages>` with one `<page number="12">` tag per page, in page order. Breakpoint 2
  stays on the last block. The opening line of the document block then is
  `[Pages 320–434 of 450 are included in full. Related pages from elsewhere follow the document.]`,
  which does not change with which pages follow. The notice counts them ("… and 4
  related pages."); with none it is the earlier wording.
- **Chosen once per popover.** Related pages are chosen for the selection and the question of a
  popover's first request and kept for its follow-ups, because the first message must not
  change. A reopened thread is a new context object and chooses them again, from its stored
  quote and the new question.
- **The full text is an option of the surface.** `createDocumentSurface` takes it as `fullText`;
  without it (unit tests) the top stop sends the nearby pages only, as in Phase 8b.
