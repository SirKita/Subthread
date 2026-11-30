// Which pages go with a question: a window of N pages around the page being read. Pure maths,
// no pdf.js.

/** An inclusive range of 1-based page numbers. */
export interface PageRange {
  first: number;
  last: number;
}

/**
 * The window of `size` pages around `current` in a document of `total` pages. More of the
 * window lies before the current page than after it, because what a passage means is mostly
 * settled by what came earlier: after = max(1, floor((size - 1) / 3)), before = the rest, and a
 * window of one is the current page alone. At either end of the document the pages that do
 * not exist there are taken from the other side, so the window keeps its size whenever the
 * document is long enough.
 */
export function pageWindow(current: number, total: number, size: number): PageRange {
  const pages = Math.max(1, Math.floor(total) || 1);
  const page = Math.min(pages, Math.max(1, Math.round(current) || 1));
  const wanted = Math.max(1, Math.floor(size) || 1);
  if (wanted >= pages) return { first: 1, last: pages };

  const after = wanted === 1 ? 0 : Math.max(1, Math.floor((wanted - 1) / 3));
  const before = wanted - 1 - after;
  let first = page - before;
  let last = page + after;
  if (first < 1) {
    last += 1 - first;
    first = 1;
  }
  if (last > pages) {
    first -= last - pages;
    last = pages;
  }
  return { first: Math.max(1, first), last };
}

export function pagesIn(range: PageRange): number[] {
  const pages: number[] = [];
  for (let page = range.first; page <= range.last; page++) pages.push(page);
  return pages;
}
