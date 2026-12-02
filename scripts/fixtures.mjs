// Generates the PDF fixtures used by the reader tests. Everything is written by this script
// from scratch (no third-party documents), and the output is deterministic: running it again
// produces the same bytes.
//
//   node scripts/fixtures.mjs                    rewrite tests/fixtures/*.pdf
//   node scripts/fixtures.mjs --pages 600 <out>  write a large text PDF outside the repo
//                                                (for the real-Chrome checks)
//   ... --plant "41:some words" (repeatable)     with that line as the second line of text
//                                                on that page: a rare term to search for
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures');

const A4 = [595, 842];
const LETTER_LANDSCAPE = [792, 612];
const A5 = [420, 595];

// ---- deterministic filler text ----

const WORDS =
  'reader page margin thread context answer phrase highlight document question selection window ' +
  'scroll zoom layout theme history toolbar popover follow model token budget source search';

function lcg(seed) {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

function fillerLines(page, count) {
  const next = lcg(page * 7919 + 17);
  const words = WORDS.split(' ');
  const lines = [];
  for (let i = 0; i < count; i++) {
    const line = [];
    const length = 9 + Math.floor(next() * 4);
    for (let w = 0; w < length; w++) line.push(words[Math.floor(next() * words.length)]);
    lines.push(line.join(' '));
  }
  return lines;
}

// ---- RC4 and the PDF standard security handler (revision 2, 40-bit) ----

function rc4(key, data) {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts)).digest();

const PASSWORD_PADDING = Buffer.from(
  '28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a',
  'hex',
);

const padPassword = (password) =>
  Buffer.concat([Buffer.from(password, 'latin1'), PASSWORD_PADDING]).subarray(0, 32);

function encryption(userPassword, ownerPassword, fileId) {
  const permissions = -44; // print and copy allowed; irrelevant for the tests
  const ownerKey = md5(padPassword(ownerPassword)).subarray(0, 5);
  const o = rc4(ownerKey, padPassword(userPassword));
  const p = Buffer.alloc(4);
  p.writeInt32LE(permissions);
  const key = md5(padPassword(userPassword), o, p, fileId).subarray(0, 5);
  const u = rc4(key, PASSWORD_PADDING);
  return {
    dict: `<< /Filter /Standard /V 1 /R 2 /O <${o.toString('hex')}> /U <${u.toString('hex')}> /P ${permissions} >>`,
    /** Encrypt the bytes of a string or stream that belongs to object `num`. */
    encrypt(num, data) {
      const objectKey = md5(
        key,
        Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0]),
      );
      return rc4(objectKey.subarray(0, 10), data);
    },
  };
}

// ---- a minimal PDF writer ----

const pdfString = (text) => `(${text.replace(/[\\()]/g, (c) => `\\${c}`)})`;

/**
 * pages: [{ size: [w, h], lines: string[], links?: [{ rect, page? , uri? }] }]
 *   or, for a page that is a picture with no text at all (a "scanned" page):
 *        [{ size: [w, h], scan: { width, height, gray: Buffer } }]
 * options: { title, userPassword?, outline? }
 *   outline: [{ title, page, closed?, children? }] (bookmarks; `closed` hides the children)
 */
function buildPdf(pages, options) {
  const fileId = md5(Buffer.from(`subthread fixture: ${options.title}`));
  const crypt =
    options.userPassword === undefined
      ? null
      : encryption(options.userPassword, 'subthread-owner', fileId);

  // Object numbers are fixed up front so pages can refer to each other.
  const CATALOG = 1;
  const PAGES = 2;
  const FONT = 3;
  const INFO = 4;
  const ENCRYPT = crypt ? 5 : 0;
  let next = crypt ? 6 : 5;
  const layout = pages.map((page) => {
    const pageNum = next++;
    const contentNum = next++;
    const linkNums = (page.links ?? []).map(() => next++);
    const scanNum = page.scan ? next++ : 0;
    return { pageNum, contentNum, linkNums, scanNum };
  });
  // Bookmarks, numbered after everything else so a document without them keeps its bytes.
  const OUTLINES = options.outline ? next++ : 0;
  const number = (items) =>
    items.map((item) => ({ ...item, num: next++, children: number(item.children ?? []) }));
  const outline = number(options.outline ?? []);
  const objectCount = next - 1;

  const bodies = new Map();
  const text = (num, value) => {
    if (!crypt) return pdfString(value);
    return `<${crypt.encrypt(num, Buffer.from(value, 'latin1')).toString('hex')}>`;
  };
  const set = (num, body) =>
    bodies.set(num, Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'));

  set(
    CATALOG,
    OUTLINES
      ? `<< /Type /Catalog /Pages ${PAGES} 0 R /Outlines ${OUTLINES} 0 R /PageMode /UseOutlines >>`
      : `<< /Type /Catalog /Pages ${PAGES} 0 R >>`,
  );
  if (OUTLINES) {
    /** Entries shown under an item when everything open is open (the PDF /Count). */
    const visible = (items) =>
      items.reduce((sum, item) => sum + 1 + (item.closed ? 0 : visible(item.children)), 0);
    const writeLevel = (items, parent) => {
      items.forEach((item, index) => {
        const { pageNum } = layout[item.page - 1];
        const top = pages[item.page - 1].size[1] - 60;
        const parts = [
          `/Title ${text(item.num, item.title)}`,
          `/Parent ${parent} 0 R`,
          `/Dest [${pageNum} 0 R /XYZ 72 ${top} null]`,
        ];
        if (index > 0) parts.push(`/Prev ${items[index - 1].num} 0 R`);
        if (index < items.length - 1) parts.push(`/Next ${items[index + 1].num} 0 R`);
        if (item.children.length > 0) {
          const count = visible(item.children);
          parts.push(
            `/First ${item.children[0].num} 0 R`,
            `/Last ${item.children.at(-1).num} 0 R`,
            `/Count ${item.closed ? -count : count}`,
          );
          writeLevel(item.children, item.num);
        }
        set(item.num, `<< ${parts.join(' ')} >>`);
      });
    };
    writeLevel(outline, OUTLINES);
    set(
      OUTLINES,
      `<< /Type /Outlines /First ${outline[0].num} 0 R /Last ${outline.at(-1).num} 0 R /Count ${visible(outline)} >>`,
    );
  }
  set(
    PAGES,
    `<< /Type /Pages /Count ${pages.length} /Kids [${layout.map((l) => `${l.pageNum} 0 R`).join(' ')}] >>`,
  );
  // One of the 14 standard fonts, not embedded: the reader must supply it from its own bundle.
  set(FONT, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  set(
    INFO,
    `<< /Title ${text(INFO, options.title)} /Producer ${text(INFO, 'Subthread fixtures')} >>`,
  );
  if (crypt) set(ENCRYPT, crypt.dict);

  pages.forEach((page, index) => {
    const { pageNum, contentNum, linkNums, scanNum } = layout[index];
    const [width, height] = page.size;
    const top = height - 72;
    const content = page.scan
      ? // The picture, stretched over the whole page. No text operators at all.
        `q ${width} 0 0 ${height} 0 0 cm /Im1 Do Q`
      : [
          'BT',
          '/F1 16 Tf',
          `72 ${top} Td`,
          `${pdfString(page.lines[0])} Tj`,
          '/F1 11 Tf',
          '0 -28 Td',
          '15 TL',
          ...page.lines.slice(1).map((line) => `${pdfString(line)} Tj T*`),
          'ET',
        ].join('\n');
    if (page.scan) {
      let pixels = deflateSync(page.scan.gray, { level: 9 });
      if (crypt) pixels = crypt.encrypt(scanNum, pixels);
      set(
        scanNum,
        Buffer.concat([
          Buffer.from(
            `<< /Type /XObject /Subtype /Image /Width ${page.scan.width} /Height ${page.scan.height} ` +
              `/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${pixels.length} >>\nstream\n`,
            'latin1',
          ),
          pixels,
          Buffer.from('\nendstream', 'latin1'),
        ]),
      );
    }
    let data = deflateSync(Buffer.from(content, 'latin1'), { level: 9 });
    if (crypt) data = crypt.encrypt(contentNum, data);
    set(
      contentNum,
      Buffer.concat([
        Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
        data,
        Buffer.from('\nendstream', 'latin1'),
      ]),
    );

    (page.links ?? []).forEach((link, i) => {
      const num = linkNums[i];
      const target =
        link.uri !== undefined
          ? `/A << /S /URI /URI ${text(num, link.uri)} >>`
          : `/Dest [${layout[link.page - 1].pageNum} 0 R /XYZ 72 ${pages[link.page - 1].size[1] - 60} null]`;
      set(
        num,
        `<< /Type /Annot /Subtype /Link /Rect [${link.rect.join(' ')}] /Border [0 0 0] ${target} >>`,
      );
    });

    const annots = linkNums.length ? ` /Annots [${linkNums.map((n) => `${n} 0 R`).join(' ')}]` : '';
    const resources = page.scan
      ? `<< /XObject << /Im1 ${scanNum} 0 R >> >>`
      : `<< /Font << /F1 ${FONT} 0 R >> >>`;
    set(
      pageNum,
      `<< /Type /Page /Parent ${PAGES} 0 R /MediaBox [0 0 ${width} ${height}] ` +
        `/Resources ${resources} /Contents ${contentNum} 0 R${annots} >>`,
    );
  });

  // ---- serialize with a classic cross-reference table ----
  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = chunks[0].length;
  const offsets = [];
  for (let num = 1; num <= objectCount; num++) {
    const chunk = Buffer.concat([
      Buffer.from(`${num} 0 obj\n`, 'latin1'),
      bodies.get(num),
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    offsets[num] = offset;
    offset += chunk.length;
    chunks.push(chunk);
  }
  const xref = [`xref\n0 ${objectCount + 1}\n`, '0000000000 65535 f \n'];
  for (let num = 1; num <= objectCount; num++) {
    xref.push(`${String(offsets[num]).padStart(10, '0')} 00000 n \n`);
  }
  const id = fileId.toString('hex');
  const trailer =
    `trailer\n<< /Size ${objectCount + 1} /Root ${CATALOG} 0 R /Info ${INFO} 0 R` +
    (crypt ? ` /Encrypt ${ENCRYPT} 0 R` : '') +
    ` /ID [<${id}> <${id}>] >>\nstartxref\n${offset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref.join('') + trailer, 'latin1'));
  return Buffer.concat(chunks);
}

function textPages(count, sizeOf = () => A4) {
  return Array.from({ length: count }, (_, i) => {
    const page = i + 1;
    const size = sizeOf(page);
    const lineCount = Math.max(8, Math.floor((size[1] - 190) / 15));
    return { size, lines: [`Page ${page} of ${count}`, ...fillerLines(page, lineCount)] };
  });
}

// ---- the fixtures ----

function writeFixtures() {
  mkdirSync(FIXTURES_DIR, { recursive: true });
  const write = (name, bytes) => {
    writeFileSync(join(FIXTURES_DIR, name), bytes);
    console.log(`${name}  ${bytes.length} bytes`);
  };

  // Three pages of selectable text; page 1 links to page 3 and to an external site.
  const text = textPages(3);
  text[0].lines.splice(1, 0, 'Go to page 3', 'Open example.com');
  text[0].links = [
    { rect: [70, 738, 170, 752], page: 3 },
    { rect: [70, 723, 200, 737], uri: 'https://example.com/' },
  ];
  write('text.pdf', buildPdf(text, { title: 'Subthread text fixture' }));

  // Pages of different sizes and orientations: restoring a position must survive them.
  const sizes = [A4, LETTER_LANDSCAPE, A5, A4, LETTER_LANDSCAPE, A5, A4, A5];
  write(
    'mixed-sizes.pdf',
    buildPdf(
      textPages(sizes.length, (page) => sizes[page - 1]),
      { title: 'Subthread mixed page sizes fixture' },
    ),
  );

  // Opens only with the user password "subthread": the reader must say "not supported yet".
  write(
    'protected.pdf',
    buildPdf(textPages(1), { title: 'Subthread protected fixture', userPassword: 'subthread' }),
  );

  // Carries the .pdf extension but is not a PDF.
  write('not-a-pdf.pdf', Buffer.from('This file has a .pdf extension but is plain text.\n'));

  // A real PDF cut off in the middle of its first content stream, cross-reference table gone.
  const whole = buildPdf(textPages(2), { title: 'Subthread truncated fixture' });
  write('truncated.pdf', whole.subarray(0, 420));

  // A text page, a "scanned" page (a picture of text lines, no text layer), a text page.
  const mixed = textPages(3);
  mixed[1] = { size: A4, scan: fakeScan(298, 421) };
  write('scanned.pdf', buildPdf(mixed, { title: 'Subthread scanned page fixture' }));

  // Eight pages with bookmarks: three levels, one branch closed by the document itself.
  write(
    'outline.pdf',
    buildPdf(textPages(8), {
      title: 'Subthread outline fixture',
      outline: [
        { title: '1 Introduction', page: 1 },
        {
          title: '2 Methods',
          page: 2,
          children: [
            { title: '2.1 Sampling', page: 3 },
            {
              title: '2.2 Analysis',
              page: 4,
              closed: true,
              children: [{ title: '2.2.1 Models', page: 5 }],
            },
          ],
        },
        { title: '3 Results', page: 6 },
        { title: 'Appendix (tables)', page: 8 },
      ],
    }),
  );

  // One line of Japanese in a font that is not embedded, encoded with a predefined character
  // map: pdf.js has to load UniJIS-UCS2-H from its bundled cMaps to read it.
  write('cjk.pdf', buildCjkPdf());
}

/** A grey picture that looks like a scanned page: paper, with dark bars where lines would be. */
function fakeScan(width, height) {
  const gray = Buffer.alloc(width * height, 238);
  const next = lcg(4242);
  for (let line = 0; line < 24; line++) {
    const top = 40 + line * 15;
    const length = Math.floor(width * (0.55 + next() * 0.3));
    for (let y = top; y < top + 6; y++) {
      for (let x = 34; x < 34 + length && x < width - 20; x++) {
        // Words and gaps, so it does not compress to nothing and reads as text at a glance.
        gray[y * width + x] = (x + line * 7) % 23 < 4 ? 238 : 60;
      }
    }
  }
  return { width, height, gray };
}

function buildCjkPdf() {
  const content = 'BT /F1 28 Tf 72 720 Td <65E5672C8A9E306E30C630B930C8> Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UCS2-H /DescendantFonts [5 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 6 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 6 /FontBBox [-123 -257 1001 910] /ItalicAngle 0 /Ascent 859 /Descent -140 /CapHeight 709 /StemV 69 >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const args = process.argv.slice(2);
if (args[0] === '--pages') {
  const count = Number(args[1]);
  const out = args[2];
  if (!Number.isInteger(count) || count < 1 || !out) {
    console.error('usage: node scripts/fixtures.mjs --pages <count> <out.pdf>');
    process.exit(1);
  }
  const pages = textPages(count);
  // --plant "<page>:<line>": that line replaces the second line of text on that page.
  for (let i = 3; i < args.length; i += 2) {
    const [, page, line] = /^([0-9]+):(.+)$/.exec(args[i + 1] ?? '') ?? [];
    if (args[i] !== '--plant' || !page || Number(page) > count) {
      console.error('usage: ... --plant "<page>:<line of text>"');
      process.exit(1);
    }
    pages[Number(page) - 1].lines[2] = line;
  }
  const bytes = buildPdf(pages, { title: `Subthread ${count} page fixture` });
  writeFileSync(out, bytes);
  console.log(`${out}  ${count} pages  ${bytes.length} bytes`);
} else {
  writeFixtures();
}
