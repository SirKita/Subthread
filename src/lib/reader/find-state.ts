// What the find bar knows and shows. Pure: the viewer reports a `FindStatus` (it sits on
// pdf.js's find controller), the bar renders what these functions make of it.

/** Selected text starts the bar only when it is shorter than this. */
export const FIND_SELECTION_MAX_CHARS = 100;
/** How long typing has to pause before a search starts. */
export const FIND_DEBOUNCE_MS = 200;

export type FindOutcome =
  /** No query. */
  | 'idle'
  /** A search is running and has no result to show yet. */
  | 'pending'
  | 'found'
  /** The search covered the document and nothing matches. */
  | 'not-found';

export interface FindStatus {
  /** The query the numbers belong to. */
  query: string;
  outcome: FindOutcome;
  /** 1-based position of the match the view is on; 0 while there is none. */
  current: number;
  /** Matches found so far. */
  total: number;
  /** Pages whose text has been read for searching, of `pageCount`. */
  searched: number;
  pageCount: number;
  /** Pages read so far that have no text layer: a scan cannot be searched. */
  scanned: number;
  /** The last step ran past the end (or the start) and went on from the other side. */
  wrapped: boolean;
}

export const IDLE_FIND: FindStatus = {
  query: '',
  outcome: 'idle',
  current: 0,
  total: 0,
  searched: 0,
  pageCount: 0,
  scanned: 0,
  wrapped: false,
};

/**
 * What the bar starts with when it opens: the selected text, on one line, when there is some
 * and it is short. Null leaves the bar as it was.
 */
export function initialFindQuery(selected: string): string | null {
  const text = selected.replace(/\s+/g, ' ').trim();
  return text.length > 0 && text.length < FIND_SELECTION_MAX_CHARS ? text : null;
}

/** The text of every page has been read: later searches are immediate. */
export function findCovered(status: FindStatus): boolean {
  return status.pageCount > 0 && status.searched >= status.pageCount;
}

export type FindCount =
  /** Nothing to say: no query, or a search that has not found anything yet. */
  | { kind: 'none' }
  /** "3 of 41". */
  | { kind: 'position'; current: number; total: number }
  /** Matches are arriving, the view is not on one yet: "12 matches". */
  | { kind: 'total'; total: number }
  | { kind: 'no-matches' };

/** What the count next to the input says. */
export function findCount(status: FindStatus): FindCount {
  if (status.query === '' || status.outcome === 'idle') return { kind: 'none' };
  if (status.total > 0) {
    return status.current > 0
      ? { kind: 'position', current: status.current, total: status.total }
      : { kind: 'total', total: status.total };
  }
  return status.outcome === 'not-found' ? { kind: 'no-matches' } : { kind: 'none' };
}

/**
 * The pages read so far, while the first search of a document is still reading it; null once
 * every page has been read, or while there is nothing to search for.
 */
export function findProgress(status: FindStatus): { searched: number; pageCount: number } | null {
  if (status.query === '' || status.pageCount === 0 || findCovered(status)) return null;
  return { searched: status.searched, pageCount: status.pageCount };
}

/**
 * How many pages cannot be searched, known once the whole document has been read; null before
 * that and when every page has text.
 */
export function unsearchablePages(status: FindStatus): number | null {
  return findCovered(status) && status.scanned > 0 ? status.scanned : null;
}

/** The position of the selected match among all matches, from pdf.js's per-page lists. */
export function matchPosition(
  matchesPerPage: ReadonlyArray<number | undefined>,
  selected: { pageIdx: number; matchIdx: number } | undefined,
): { current: number; total: number } {
  let total = 0;
  let before = 0;
  for (let index = 0; index < matchesPerPage.length; index++) {
    const count = matchesPerPage[index] ?? 0;
    if (selected && index < selected.pageIdx) before += count;
    total += count;
  }
  const onMatch =
    !!selected &&
    selected.pageIdx >= 0 &&
    selected.matchIdx >= 0 &&
    selected.matchIdx < (matchesPerPage[selected.pageIdx] ?? 0);
  return { current: onMatch ? before + selected.matchIdx + 1 : 0, total };
}
