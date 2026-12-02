// The document outline (bookmarks) as the sidebar shows it. pdf.js hands over a tree of raw
// items; this module turns it into the reader's own nodes, finds the page each one leads to and
// says which one the reader is in. Everything of pdf.js comes in through `OutlineSource`, so the
// rules are unit-tested without a document.

/** One bookmark as pdf.js's `getOutline()` returns it (the part that is read here). */
export interface RawOutlineItem {
  title?: string;
  /** A named destination, an explicit destination array, or nothing. */
  dest?: string | unknown[] | null;
  /** An external link instead of a place in the document. */
  url?: string | null;
  /** The PDF's hint: negative when the branch should start closed. */
  count?: number;
  items?: RawOutlineItem[];
}

export interface OutlineNode {
  /** The node's place in the tree ("1.0.2"): the same for every opening of a document. */
  id: string;
  title: string;
  dest: string | unknown[] | null;
  /** An http(s) address the entry opens in a new tab; null for a place in the document. */
  url: string | null;
  /** The document asks for this branch to start closed. */
  collapsed: boolean;
  children: OutlineNode[];
}

/** The part of a pdf.js document that resolving a destination needs. */
export interface OutlineSource {
  getDestination(name: string): Promise<unknown[] | null>;
  /** The 0-based index of the page a reference points at. */
  getPageIndex(ref: { num: number; gen: number }): Promise<number>;
}

/** An outline larger than this is cut: nobody browses that many entries in a sidebar. */
export const MAX_OUTLINE_ENTRIES = 5000;
/** Deeper levels than this are dropped (a malformed file can nest without end). */
export const MAX_OUTLINE_DEPTH = 12;
/** What an entry without a title shows. */
export const UNTITLED = '–';

const NUL = String.fromCharCode(0);

const cleanTitle = (title: unknown): string => {
  const text =
    typeof title === 'string' ? title.split(NUL).join('').replace(/\s+/g, ' ').trim() : '';
  return text === '' ? UNTITLED : text;
};

/** Only web addresses are offered as links; anything else an entry carries is ignored. */
const safeUrl = (url: unknown): string | null =>
  typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;

/**
 * pdf.js's outline as the reader's tree. Null or empty means the document has none. Titles are
 * cleaned, ids are positions, and the tree is cut at MAX_OUTLINE_ENTRIES entries and
 * MAX_OUTLINE_DEPTH levels.
 */
export function buildOutline(raw: RawOutlineItem[] | null | undefined): OutlineNode[] {
  let budget = MAX_OUTLINE_ENTRIES;
  const level = (
    items: RawOutlineItem[] | undefined,
    prefix: string,
    depth: number,
  ): OutlineNode[] => {
    if (!Array.isArray(items) || depth > MAX_OUTLINE_DEPTH) return [];
    const nodes: OutlineNode[] = [];
    for (const [index, item] of items.entries()) {
      if (budget <= 0) break;
      if (!item || typeof item !== 'object') continue;
      budget--;
      const id = prefix === '' ? String(index) : `${prefix}.${index}`;
      const dest = typeof item.dest === 'string' || Array.isArray(item.dest) ? item.dest : null;
      const children = level(item.items, id, depth + 1);
      nodes.push({
        id,
        title: cleanTitle(item.title),
        dest,
        url: dest === null ? safeUrl(item.url) : null,
        collapsed: children.length > 0 && typeof item.count === 'number' && item.count < 0,
        children,
      });
    }
    return nodes;
  };
  return level(raw ?? undefined, '', 1);
}

/** Every node in the order the sidebar lists them when everything is open. */
export function flattenOutline(nodes: OutlineNode[]): OutlineNode[] {
  return nodes.flatMap((node) => [node, ...flattenOutline(node.children)]);
}

/** The ids of the branches that start closed. */
export function initiallyCollapsed(nodes: OutlineNode[]): Set<string> {
  return new Set(
    flattenOutline(nodes)
      .filter((node) => node.collapsed)
      .map((node) => node.id),
  );
}

const isRef = (value: unknown): value is { num: number; gen: number } =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { num?: unknown }).num === 'number' &&
  typeof (value as { gen?: unknown }).gen === 'number';

/** A destination worked out: the 1-based page, and the explicit array pdf.js scrolls to. */
export interface ResolvedDestination {
  page: number;
  explicit: unknown[];
}

/** Where a destination leads, or null when it leads nowhere. */
export async function resolveDestination(
  source: OutlineSource,
  dest: string | unknown[] | null,
  pageCount: number,
): Promise<ResolvedDestination | null> {
  try {
    const explicit = typeof dest === 'string' ? await source.getDestination(dest) : dest;
    if (!Array.isArray(explicit)) return null;
    const target: unknown = explicit[0];
    const page = isRef(target)
      ? (await source.getPageIndex(target)) + 1
      : Number.isInteger(target)
        ? (target as number) + 1
        : null;
    return page !== null && page >= 1 && page <= pageCount ? { page, explicit } : null;
  } catch {
    return null; // a destination the document does not really have
  }
}

/** The 1-based page a destination leads to, or null when it leads nowhere. */
export async function destinationPage(
  source: OutlineSource,
  dest: string | unknown[] | null,
  pageCount: number,
): Promise<number | null> {
  return (await resolveDestination(source, dest, pageCount))?.page ?? null;
}

/**
 * The page of every entry that leads into the document, by node id. Entries that lead nowhere
 * are left out. One round trip to pdf.js's worker per entry (two for a named destination).
 */
export async function resolveOutlinePages(
  source: OutlineSource,
  nodes: OutlineNode[],
  pageCount: number,
): Promise<Map<string, number>> {
  const flat = flattenOutline(nodes);
  const pages = await Promise.all(
    flat.map((node) => (node.dest === null ? null : destinationPage(source, node.dest, pageCount))),
  );
  const byId = new Map<string, number>();
  flat.forEach((node, index) => {
    const page = pages[index];
    if (page != null) byId.set(node.id, page);
  });
  return byId;
}

/**
 * The entry for the section being read: of the entries that start on `page` or before it, the
 * one that starts last (and of several on that same page, the one listed last, which is the
 * deepest). Null before the first entry.
 */
export function currentOutlineId(
  nodes: OutlineNode[],
  pages: ReadonlyMap<string, number>,
  page: number,
): string | null {
  let best: { id: string; page: number } | null = null;
  for (const node of flattenOutline(nodes)) {
    const start = pages.get(node.id);
    if (start === undefined || start > page) continue;
    if (!best || start >= best.page) best = { id: node.id, page: start };
  }
  return best?.id ?? null;
}

/** Whether `id` is `ancestor` itself or lies under it. */
export function isUnder(id: string, ancestor: string): boolean {
  return id === ancestor || id.startsWith(`${ancestor}.`);
}

const OUTLINE_OPEN_KEY = 'subthread.reader.outline';

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Whether the sidebar was open when the reader was last used; closed until the user opens it.
 * Kept in the reader page's own localStorage, like "Show marks": a display preference of this
 * page that no other part of the extension needs to see.
 */
export function readOutlineOpen(
  storage: Pick<Storage, 'getItem'> | undefined = safeStorage(),
): boolean {
  try {
    return storage?.getItem(OUTLINE_OPEN_KEY) === 'open';
  } catch {
    return false;
  }
}

export function writeOutlineOpen(
  open: boolean,
  storage: Pick<Storage, 'setItem'> | undefined = safeStorage(),
): void {
  try {
    storage?.setItem(OUTLINE_OPEN_KEY, open ? 'open' : 'closed');
  } catch {
    // Storage is unavailable: the choice lasts until the page closes.
  }
}
