import { describe, expect, it, vi } from 'vitest';
import {
  buildOutline,
  currentOutlineId,
  destinationPage,
  flattenOutline,
  initiallyCollapsed,
  isUnder,
  MAX_OUTLINE_DEPTH,
  MAX_OUTLINE_ENTRIES,
  readOutlineOpen,
  resolveDestination,
  resolveOutlinePages,
  UNTITLED,
  writeOutlineOpen,
  type OutlineSource,
  type RawOutlineItem,
} from './outline';

const ref = (num: number) => ({ num, gen: 0 });

/** The shape pdf.js returns: three top entries, one with a closed branch inside an open one. */
const RAW: RawOutlineItem[] = [
  {
    title: '1 Introduction',
    dest: [ref(10), { name: 'XYZ' }, 72, 782, null],
    url: null,
    items: [],
  },
  {
    title: '2 Methods',
    dest: 'methods',
    url: null,
    count: 2,
    items: [
      { title: '2.1 Sampling', dest: [ref(30), { name: 'Fit' }], items: [] },
      {
        title: '2.2 Analysis',
        dest: [ref(40), { name: 'Fit' }],
        count: -1,
        items: [{ title: '2.2.1 Models', dest: [4, { name: 'Fit' }], items: [] }],
      },
    ],
  },
  { title: 'Publisher', dest: null, url: 'https://example.com/book', items: [] },
];

/** A document of 8 pages whose page objects are numbered 10, 20, … 80. */
function source(overrides: Partial<OutlineSource> = {}): OutlineSource {
  return {
    getDestination: vi.fn(async (name: string) =>
      name === 'methods' ? [ref(20), { name: 'XYZ' }, 0, 700, null] : null,
    ),
    getPageIndex: vi.fn(async (target: { num: number }) => {
      if (target.num % 10 !== 0 || target.num > 80) throw new Error('not a page');
      return target.num / 10 - 1;
    }),
    ...overrides,
  };
}

describe('buildOutline', () => {
  it('keeps the tree, its order and its titles, and names every node by its position', () => {
    const nodes = buildOutline(RAW);
    expect(flattenOutline(nodes).map((node) => [node.id, node.title])).toEqual([
      ['0', '1 Introduction'],
      ['1', '2 Methods'],
      ['1.0', '2.1 Sampling'],
      ['1.1', '2.2 Analysis'],
      ['1.1.0', '2.2.1 Models'],
      ['2', 'Publisher'],
    ]);
    expect(nodes[1]!.children.map((child) => child.id)).toEqual(['1.0', '1.1']);
  });

  it('a branch starts closed only when the document says so', () => {
    const nodes = buildOutline(RAW);
    expect([...initiallyCollapsed(nodes)]).toEqual(['1.1']);
    expect(nodes[1]!.collapsed).toBe(false);
    // A negative count on an entry without children means nothing.
    expect(buildOutline([{ title: 'leaf', count: -3, items: [] }])[0]!.collapsed).toBe(false);
  });

  it('keeps a destination as pdf.js gave it, named or explicit', () => {
    const nodes = buildOutline(RAW);
    expect(nodes[1]!.dest).toBe('methods');
    expect(nodes[0]!.dest).toEqual([ref(10), { name: 'XYZ' }, 72, 782, null]);
  });

  it('an entry that leaves the document keeps its web address; any other scheme is dropped', () => {
    const nodes = buildOutline([
      { title: 'web', url: 'https://example.com/a', items: [] },
      { title: 'script', url: 'javascript:alert(1)', items: [] },
      { title: 'file', url: 'file:///C:/secret.txt', items: [] },
      { title: 'both', dest: 'here', url: 'https://example.com/b', items: [] },
    ]);
    expect(nodes.map((node) => node.url)).toEqual(['https://example.com/a', null, null, null]);
    expect(nodes[3]!.dest).toBe('here');
  });

  it('cleans titles: no NUL characters, one line, and a dash for an empty one', () => {
    const nul = String.fromCharCode(0);
    const nodes = buildOutline([
      { title: `Chap${nul}ter\n  one `, items: [] },
      { title: '   ', items: [] },
      { items: [] },
    ]);
    expect(nodes.map((node) => node.title)).toEqual(['Chapter one', UNTITLED, UNTITLED]);
  });

  it('has nothing for a document without an outline', () => {
    expect(buildOutline(null)).toEqual([]);
    expect(buildOutline(undefined)).toEqual([]);
    expect(buildOutline([])).toEqual([]);
  });

  it('skips what is not an entry and survives a missing items list', () => {
    const odd = [null, 'text', { title: 'real' }] as unknown as RawOutlineItem[];
    const nodes = buildOutline(odd);
    expect(nodes.map((node) => [node.id, node.title])).toEqual([['2', 'real']]);
    expect(nodes[0]!.children).toEqual([]);
  });

  it('cuts an outline that is too large or nested too deep', () => {
    const wide = Array.from({ length: MAX_OUTLINE_ENTRIES + 25 }, (_, i) => ({
      title: `Entry ${i}`,
      items: [],
    }));
    expect(buildOutline(wide)).toHaveLength(MAX_OUTLINE_ENTRIES);

    let deep: RawOutlineItem = { title: 'bottom', items: [] };
    for (let level = 0; level < MAX_OUTLINE_DEPTH + 5; level++)
      deep = { title: 'level', items: [deep] };
    expect(flattenOutline(buildOutline([deep]))).toHaveLength(MAX_OUTLINE_DEPTH);
  });
});

describe('destinationPage', () => {
  it('resolves an explicit destination through its page reference', async () => {
    expect(await destinationPage(source(), [ref(30), { name: 'Fit' }], 8)).toBe(3);
  });

  it('resolves a named destination first', async () => {
    const pdf = source();
    expect(await destinationPage(pdf, 'methods', 8)).toBe(2);
    expect(pdf.getDestination).toHaveBeenCalledExactlyOnceWith('methods');
  });

  it('takes a page index when the destination carries one instead of a reference', async () => {
    expect(await destinationPage(source(), [4, { name: 'Fit' }], 8)).toBe(5);
  });

  it('leads nowhere for an unknown name, a bad reference, a page outside the document', async () => {
    expect(await destinationPage(source(), 'nowhere', 8)).toBeNull();
    expect(await destinationPage(source(), [ref(33), { name: 'Fit' }], 8)).toBeNull();
    expect(await destinationPage(source(), [ref(80), { name: 'Fit' }], 5)).toBeNull();
    expect(await destinationPage(source(), [-1], 8)).toBeNull();
    expect(await destinationPage(source(), [], 8)).toBeNull();
    expect(await destinationPage(source(), null, 8)).toBeNull();
  });
});

describe('resolveDestination', () => {
  it('gives the page together with the explicit destination to scroll to', async () => {
    expect(await resolveDestination(source(), 'methods', 8)).toEqual({
      page: 2,
      explicit: [ref(20), { name: 'XYZ' }, 0, 700, null],
    });
    const explicit = [ref(60), { name: 'Fit' }];
    expect(await resolveDestination(source(), explicit, 8)).toEqual({ page: 6, explicit });
    expect(await resolveDestination(source(), 'nowhere', 8)).toBeNull();
  });
});

describe('resolveOutlinePages', () => {
  it('gives the page of every entry that leads into the document', async () => {
    const nodes = buildOutline(RAW);
    const pages = await resolveOutlinePages(source(), nodes, 8);
    expect([...pages]).toEqual([
      ['0', 1],
      ['1', 2],
      ['1.0', 3],
      ['1.1', 4],
      ['1.1.0', 5],
    ]);
  });

  it('leaves out an entry whose destination fails, and keeps the others', async () => {
    const nodes = buildOutline(RAW);
    const pdf = source({
      getDestination: vi.fn(async () => Promise.reject(new Error('worker gone'))),
    });
    const pages = await resolveOutlinePages(pdf, nodes, 8);
    expect(pages.has('1')).toBe(false);
    expect(pages.get('1.0')).toBe(3);
  });
});

describe('currentOutlineId', () => {
  const nodes = buildOutline(RAW);
  const pages = new Map([
    ['0', 1],
    ['1', 2],
    ['1.0', 3],
    ['1.1', 4],
    ['1.1.0', 5],
  ]);

  it('is the entry that starts on the page being read', () => {
    expect(currentOutlineId(nodes, pages, 1)).toBe('0');
    expect(currentOutlineId(nodes, pages, 3)).toBe('1.0');
  });

  it('is the last entry before the page when none starts on it', () => {
    expect(currentOutlineId(nodes, pages, 8)).toBe('1.1.0');
  });

  it('is nothing before the first entry and without known pages', () => {
    expect(currentOutlineId(nodes, new Map([['0', 3]]), 2)).toBeNull();
    expect(currentOutlineId(nodes, new Map(), 4)).toBeNull();
  });

  it('prefers the deepest of several entries that start on the same page', () => {
    const same = new Map([
      ['1', 2],
      ['1.0', 2],
    ]);
    expect(currentOutlineId(nodes, same, 2)).toBe('1.0');
  });

  it('follows the pages, not the order, when an outline jumps back', () => {
    const jumbled = new Map([
      ['0', 6],
      ['1', 2],
      ['2', 4],
    ]);
    expect(currentOutlineId(nodes, jumbled, 5)).toBe('2');
    expect(currentOutlineId(nodes, jumbled, 7)).toBe('0');
  });
});

describe('isUnder', () => {
  it('knows a node and everything below it, and is not fooled by a longer number', () => {
    expect(isUnder('1.1.0', '1.1')).toBe(true);
    expect(isUnder('1.1', '1.1')).toBe(true);
    expect(isUnder('1.10', '1.1')).toBe(false);
    expect(isUnder('1', '1.1')).toBe(false);
  });
});

describe('the remembered state of the sidebar', () => {
  it('is closed until the user opens it, and remembered after that', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    expect(readOutlineOpen(storage)).toBe(false);
    writeOutlineOpen(true, storage);
    expect(store.get('subthread.reader.outline')).toBe('open');
    expect(readOutlineOpen(storage)).toBe(true);
    writeOutlineOpen(false, storage);
    expect(readOutlineOpen(storage)).toBe(false);
  });

  it('survives storage that throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(readOutlineOpen(broken)).toBe(false);
    expect(() => writeOutlineOpen(true, broken)).not.toThrow();
  });
});
