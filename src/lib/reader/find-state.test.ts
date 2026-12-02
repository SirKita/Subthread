import { describe, expect, it } from 'vitest';
import {
  FIND_SELECTION_MAX_CHARS,
  findCount,
  findCovered,
  findProgress,
  IDLE_FIND,
  initialFindQuery,
  matchPosition,
  unsearchablePages,
  type FindStatus,
} from './find-state';

const status = (overrides: Partial<FindStatus> = {}): FindStatus => ({
  query: 'margin',
  outcome: 'found',
  current: 3,
  total: 41,
  searched: 600,
  pageCount: 600,
  scanned: 0,
  wrapped: false,
  ...overrides,
});

describe('initialFindQuery', () => {
  it('takes a short selection, on one line', () => {
    expect(initialFindQuery('  reader   page\n margin ')).toBe('reader page margin');
  });

  it('takes nothing when nothing is selected', () => {
    expect(initialFindQuery('')).toBeNull();
    expect(initialFindQuery(' \n\t ')).toBeNull();
  });

  it('takes a selection under 100 characters and leaves a longer one', () => {
    expect(FIND_SELECTION_MAX_CHARS).toBe(100);
    expect(initialFindQuery('x'.repeat(99))).toBe('x'.repeat(99));
    expect(initialFindQuery('x'.repeat(100))).toBeNull();
    expect(initialFindQuery('x'.repeat(4000))).toBeNull();
  });

  it('measures the selection after its whitespace is collapsed', () => {
    const spaced = Array.from({ length: 30 }, () => 'ab').join('    ');
    expect(spaced.length).toBeGreaterThan(100);
    expect(initialFindQuery(spaced)).toBe(Array.from({ length: 30 }, () => 'ab').join(' '));
  });
});

describe('findCount', () => {
  it('says nothing without a query', () => {
    expect(findCount(IDLE_FIND)).toEqual({ kind: 'none' });
    expect(findCount(status({ query: '' }))).toEqual({ kind: 'none' });
  });

  it('gives the position of the current match among all matches', () => {
    expect(findCount(status())).toEqual({ kind: 'position', current: 3, total: 41 });
  });

  it('gives the matches found so far while the view is not on one yet', () => {
    expect(findCount(status({ outcome: 'pending', current: 0, total: 12 }))).toEqual({
      kind: 'total',
      total: 12,
    });
  });

  it('says nothing while a search has found nothing yet', () => {
    expect(findCount(status({ outcome: 'pending', current: 0, total: 0 }))).toEqual({
      kind: 'none',
    });
  });

  it('says "no matches" only when the search is over', () => {
    expect(findCount(status({ outcome: 'not-found', current: 0, total: 0 }))).toEqual({
      kind: 'no-matches',
    });
  });

  it('keeps the position when the search wrapped around', () => {
    expect(findCount(status({ current: 1, wrapped: true }))).toEqual({
      kind: 'position',
      current: 1,
      total: 41,
    });
  });
});

describe('findProgress', () => {
  it('reports the pages read while the first search is still reading the document', () => {
    expect(findProgress(status({ outcome: 'pending', searched: 312, pageCount: 756 }))).toEqual({
      searched: 312,
      pageCount: 756,
    });
  });

  it('reports nothing once every page has been read', () => {
    expect(findProgress(status())).toBeNull();
    expect(findCovered(status())).toBe(true);
  });

  it('reports nothing without a query or without a document', () => {
    expect(findProgress(status({ query: '', searched: 3 }))).toBeNull();
    expect(findProgress(IDLE_FIND)).toBeNull();
    expect(findCovered(IDLE_FIND)).toBe(false);
  });
});

describe('unsearchablePages', () => {
  it('is known once the whole document has been read', () => {
    expect(unsearchablePages(status({ scanned: 2 }))).toBe(2);
    expect(unsearchablePages(status({ scanned: 2, searched: 599 }))).toBeNull();
  });

  it('is nothing to say when every page has text', () => {
    expect(unsearchablePages(status())).toBeNull();
  });

  it('does not depend on what is being searched for', () => {
    expect(unsearchablePages(status({ query: '', outcome: 'idle', scanned: 1 }))).toBe(1);
  });
});

describe('matchPosition', () => {
  it('counts the matches on the pages before the selected one', () => {
    expect(matchPosition([2, 0, 3, 1], { pageIdx: 2, matchIdx: 1 })).toEqual({
      current: 4,
      total: 6,
    });
  });

  it('skips pages that have not been searched yet', () => {
    expect(matchPosition([1, undefined, 2], { pageIdx: 2, matchIdx: 0 })).toEqual({
      current: 2,
      total: 3,
    });
  });

  it('has no position while no match is selected', () => {
    expect(matchPosition([2, 5], { pageIdx: -1, matchIdx: -1 })).toEqual({ current: 0, total: 7 });
    expect(matchPosition([2, 5], undefined)).toEqual({ current: 0, total: 7 });
    expect(matchPosition([], { pageIdx: 0, matchIdx: 0 })).toEqual({ current: 0, total: 0 });
  });

  it('has no position when the selected match is no longer among the matches', () => {
    expect(matchPosition([1], { pageIdx: 0, matchIdx: 3 })).toEqual({ current: 0, total: 1 });
  });
});
