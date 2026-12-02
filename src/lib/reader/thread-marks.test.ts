import { describe, expect, it } from 'vitest';
import type { DocumentThread } from './document-history';
import { PIN_SAME_HEIGHT, stackPins } from './marks';
import type { DocumentContext } from './selection';
import {
  firstWords,
  markLabel,
  marksOf,
  pendingMark,
  readShowMarks,
  threadMark,
  writeShowMarks,
} from './thread-marks';

const ctx = (overrides: Partial<DocumentContext> = {}): DocumentContext => ({
  kind: 'text',
  highlight: 'scaled dot-product attention',
  page: 14,
  rects: [[72, 700, 300, 714]],
  docId: 'doc-1',
  ...overrides,
});
const thread = (id: string, overrides: Partial<DocumentThread> = {}): DocumentThread => ({
  id,
  createdAt: 1000,
  updatedAt: 2000,
  mode: 'explain',
  highlight: 'scaled dot-product attention',
  ctx: ctx(),
  exchanges: [
    { answer: 'It is attention where the dot products are divided by a scaling factor.' },
  ],
  ...overrides,
});

describe('stackPins: markers at the same height do not overlap', () => {
  const columns = (tops: number[], tolerance?: number): number[] =>
    stackPins(
      tops.map((top, index) => ({ id: String(index), top })),
      tolerance,
    ).map((pin) => pin.column);

  it('a marker alone, and markers far apart, stay in the first column', () => {
    expect(columns([0.2])).toEqual([0]);
    expect(columns([0.1, 0.5, 0.9])).toEqual([0, 0, 0]);
    expect(columns([])).toEqual([]);
  });

  it('markers at the same height go side by side', () => {
    expect(columns([0.2, 0.2, 0.2])).toEqual([0, 1, 2]);
  });

  it('"the same height" is anything closer than 3% of the page', () => {
    expect(PIN_SAME_HEIGHT).toBe(0.03);
    expect(columns([0.2, 0.229])).toEqual([0, 1]);
    expect(columns([0.2, 0.23])).toEqual([0, 0]);
  });

  it('a column is free again once the marker in it is far enough above', () => {
    // 0.10 and 0.12 share a height; 0.14 clears the first but not the second.
    expect(columns([0.1, 0.12, 0.14])).toEqual([0, 1, 0]);
    expect(columns([0.1, 0.12, 0.14, 0.15])).toEqual([0, 1, 0, 1]);
  });

  it('no two markers of a column are closer than the tolerance, whatever the input', () => {
    const tops = [0.5, 0.11, 0.1, 0.52, 0.1, 0.13, 0.9, 0.51, 0.125, 0.1];
    const placed = stackPins(tops.map((top, index) => ({ id: String(index), top })));
    for (const a of placed) {
      for (const b of placed) {
        if (a !== b && a.column === b.column) {
          expect(Math.abs(a.top - b.top)).toBeGreaterThanOrEqual(PIN_SAME_HEIGHT);
        }
      }
    }
  });

  it('keeps every marker at its own height and answers in the order asked', () => {
    const placed = stackPins([
      { id: 'low', top: 0.8 },
      { id: 'high', top: 0.1 },
      { id: 'high-too', top: 0.1 },
    ]);
    expect(placed.map((pin) => pin.id)).toEqual(['low', 'high', 'high-too']);
    expect(placed.map((pin) => pin.top)).toEqual([0.8, 0.1, 0.1]);
    expect(placed.map((pin) => pin.column)).toEqual([0, 0, 1]);
  });

  it('takes another tolerance when given', () => {
    expect(columns([0.2, 0.25], 0.1)).toEqual([0, 1]);
    expect(columns([0.2, 0.25], 0.01)).toEqual([0, 0]);
  });
});

describe('what a marker says on hover', () => {
  it('the first question, when one was asked', () => {
    const asked = thread('t', {
      mode: 'ask',
      exchanges: [
        { question: '  Why is it scaled?  ', answer: 'To keep gradients useful.' },
        { question: 'And then?', answer: 'Softmax.' },
      ],
    });
    expect(markLabel(asked)).toBe('Why is it scaled?');
  });

  it('"Explain" plus the first words of the answer, when none was', () => {
    expect(markLabel(thread('t'))).toBe('Explain: It is attention where the dot products are…');
    expect(markLabel(thread('t', { exchanges: [{ answer: 'A short answer.' }] }))).toBe(
      'Explain: A short answer.',
    );
  });

  it('firstWords cuts at whole words and collapses whitespace', () => {
    expect(firstWords('one  two\nthree four', 3)).toBe('one two three…');
    expect(firstWords('one two', 3)).toBe('one two');
    expect(firstWords('   ', 3)).toBe('');
  });
});

describe('from threads to marks', () => {
  it('a thread is a mark with its id, page, kind, rects and hover text', () => {
    expect(threadMark(thread('t1'))).toEqual({
      id: 't1',
      page: 14,
      kind: 'text',
      rects: [[72, 700, 300, 714]],
      label: 'Explain: It is attention where the dot products are…',
    });
    const region = thread('t2', {
      ctx: ctx({ kind: 'region', highlight: 'Region, page 3', page: 3 }),
    });
    expect(threadMark(region)).toMatchObject({ id: 't2', kind: 'region', page: 3 });
  });

  it('the pending selection is drawn like a mark, flagged pending', () => {
    expect(pendingMark(ctx())).toEqual({
      id: 'pending',
      page: 14,
      kind: 'text',
      rects: [[72, 700, 300, 714]],
      pending: true,
    });
  });

  it('marksOf: saved threads when marks are shown, the pending selection always', () => {
    const threads = [thread('a'), thread('b')];
    const ids = (showMarks: boolean, pending: DocumentContext | null): string[] =>
      marksOf(threads, pending, showMarks).map((mark) => mark.id);
    expect(ids(true, null)).toEqual(['a', 'b']);
    expect(ids(true, ctx())).toEqual(['a', 'b', 'pending']);
    expect(ids(false, null)).toEqual([]);
    expect(ids(false, ctx())).toEqual(['pending']);
  });
});

describe('"Show marks" is remembered', () => {
  const memory = (): Storage => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    } as Storage;
  };

  it('is on by default', () => {
    expect(readShowMarks(memory())).toBe(true);
    expect(readShowMarks(undefined)).toBe(true);
  });

  it('keeps the choice', () => {
    const storage = memory();
    writeShowMarks(false, storage);
    expect(readShowMarks(storage)).toBe(false);
    writeShowMarks(true, storage);
    expect(readShowMarks(storage)).toBe(true);
  });

  it('a storage that throws leaves marks on and does not break the page', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    } as unknown as Storage;
    expect(readShowMarks(broken)).toBe(true);
    expect(() => writeShowMarks(false, broken)).not.toThrow();
  });
});
