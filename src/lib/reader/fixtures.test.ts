// The PDF fixtures (scripts/fixtures.mjs) against the real pdf.js parser, in Node through its
// legacy build. Pins two things an upgrade of pdfjs-dist could silently change: that the
// fixtures still mean what their names say, and that pdf.js still rejects with the exception
// names classifyPdfError matches on.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getDocument, version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { docIdFor } from './doc-id';
import { classifyPdfError } from './errors';
import {
  buildOutline,
  currentOutlineId,
  flattenOutline,
  initiallyCollapsed,
  resolveOutlinePages,
  type RawOutlineItem,
} from './outline';

const fixture = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    readFileSync(fileURLToPath(new URL(`../../../tests/fixtures/${name}`, import.meta.url))),
  );

async function parse(name: string, password?: string) {
  // pdf.js takes ownership of the bytes it is given.
  const task = getDocument({ data: fixture(name), password, verbosity: 0 });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const content = await page.getTextContent();
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
    const links = (await page.getAnnotations()).filter((a) => a.subtype === 'Link');
    return { pages: doc.numPages, text, links };
  } finally {
    await task.destroy();
  }
}

const rejection = (name: string): Promise<unknown> =>
  parse(name).then(
    () => {
      throw new Error(`${name} opened but must not`);
    },
    (error: unknown) => error,
  );

describe('PDF fixtures under pdf.js', () => {
  it('runs against the pinned pdf.js version', () => {
    expect(version).toBe('6.5.438');
  });

  it('text.pdf: three pages of text, an internal link and an external link', async () => {
    const { pages, text, links } = await parse('text.pdf');
    expect(pages).toBe(3);
    expect(text).toContain('Page 1 of 3');
    expect(text.length).toBeGreaterThan(1000);
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.url ?? null)).toEqual([null, 'https://example.com/']);
    expect(links[0]!.dest).toBeTruthy();
  });

  it('cjk.pdf: one page of Japanese, readable only through a bundled character map', async () => {
    const cMapUrl = fileURLToPath(
      new URL('../../../node_modules/pdfjs-dist/cmaps/', import.meta.url),
    ).replace(/\\/g, '/');
    const task = getDocument({ data: fixture('cjk.pdf'), cMapUrl, verbosity: 0 });
    try {
      const doc = await task.promise;
      const content = await (await doc.getPage(1)).getTextContent();
      const text = content.items.map((item) => ('str' in item ? item.str : '')).join('');
      expect(doc.numPages).toBe(1);
      expect(text).toBe('日本語のテスト');
    } finally {
      await task.destroy();
    }
  });

  it('mixed-sizes.pdf: eight pages', async () => {
    expect((await parse('mixed-sizes.pdf')).pages).toBe(8);
  });

  it('protected.pdf is rejected as password-protected, and opens with its password', async () => {
    expect(classifyPdfError(await rejection('protected.pdf'))).toBe('password');
    const opened = await parse('protected.pdf', 'subthread');
    expect(opened.pages).toBe(1);
    expect(opened.text).toContain('Page 1 of 1');
  });

  it('not-a-pdf.pdf and truncated.pdf are rejected as not a PDF or damaged', async () => {
    expect(classifyPdfError(await rejection('not-a-pdf.pdf'))).toBe('invalid');
    expect(classifyPdfError(await rejection('truncated.pdf'))).toBe('invalid');
  });

  it('an empty file is rejected as not a PDF or damaged', async () => {
    const task = getDocument({ data: new Uint8Array(0), verbosity: 0 });
    const error = await task.promise.then(
      () => null,
      (reason: unknown) => reason,
    );
    await task.destroy();
    expect(classifyPdfError(error)).toBe('invalid');
  });
});

describe('document identity of the fixtures', () => {
  it('is the same for the same bytes and differs between files', async () => {
    const ids = await Promise.all(
      ['text.pdf', 'mixed-sizes.pdf', 'protected.pdf'].map((name) => docIdFor(fixture(name))),
    );
    expect(new Set(ids).size).toBe(3);
    expect(await docIdFor(fixture('text.pdf'))).toBe(ids[0]);
  });
});

describe('outline.pdf: bookmarks through pdf.js into the reader tree', () => {
  it('has three levels, one branch closed, and every entry leads to its page', async () => {
    const task = getDocument({ data: fixture('outline.pdf'), verbosity: 0 });
    try {
      const doc = await task.promise;
      const nodes = buildOutline((await doc.getOutline()) as RawOutlineItem[] | null);
      const pages = await resolveOutlinePages(doc, nodes, doc.numPages);
      expect(doc.numPages).toBe(8);
      expect(
        flattenOutline(nodes).map((node) => [node.id, node.title, pages.get(node.id)]),
      ).toEqual([
        ['0', '1 Introduction', 1],
        ['1', '2 Methods', 2],
        ['1.0', '2.1 Sampling', 3],
        ['1.1', '2.2 Analysis', 4],
        ['1.1.0', '2.2.1 Models', 5],
        ['2', '3 Results', 6],
        ['3', 'Appendix (tables)', 8],
      ]);
      expect([...initiallyCollapsed(nodes)]).toEqual(['1.1']);
      expect(currentOutlineId(nodes, pages, 7)).toBe('2');
    } finally {
      await task.destroy();
    }
  });

  it('a document without bookmarks has an empty outline', async () => {
    const task = getDocument({ data: fixture('text.pdf'), verbosity: 0 });
    try {
      const doc = await task.promise;
      expect(buildOutline((await doc.getOutline()) as RawOutlineItem[] | null)).toEqual([]);
    } finally {
      await task.destroy();
    }
  });
});
