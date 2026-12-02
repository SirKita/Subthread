// Real-Chrome checks for finding one's way in the PDF reader (Phase 9): the find bar on pdf.js's
// find controller, the outline sidebar and the keyboard shortcuts. Nothing here asks a question,
// so the Anthropic API is never called.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { launch } from './cdp.mjs';
import {
  createSuite,
  expect,
  extDir,
  findChrome,
  fixtures,
  freshDir,
  optionalSamples,
  projectDir,
  shots,
  sleep,
  workDir,
} from './harness.mjs';
import { clickTitle, goToPage, mounted, openByDrop, rendered } from './reader-page.mjs';
import { SHADOW, uiDriver } from './reader-ui.mjs';

const CTRL = 2;
const SHIFT = 8;

/** How often `pattern` occurs on each page of a PDF, read with pdf.js in Node. */
async function matchesPerPage(file, pattern) {
  const task = getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 });
  try {
    const doc = await task.promise;
    const counts = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      const text = content.items.map((item) => item.str ?? '').join('\n');
      counts.push([...text.matchAll(pattern)].length);
    }
    return counts;
  } finally {
    await task.destroy();
  }
}
const sum = (numbers) => numbers.reduce((a, b) => a + b, 0);

export async function run() {
  const suite = createSuite('find');
  const report = suite.facts;
  mkdirSync(shots, { recursive: true });

  const generated = resolve(workDir, 'samples');
  mkdirSync(generated, { recursive: true });
  const bigPdf = resolve(generated, 'big-600.pdf');
  if (!existsSync(bigPdf)) {
    execFileSync(process.execPath, [
      resolve(projectDir, 'scripts/fixtures.mjs'),
      '--pages',
      '600',
      bigPdf,
    ]);
  }
  const textPdf = resolve(fixtures, 'text.pdf');
  const scannedPdf = resolve(fixtures, 'scanned.pdf');

  const chrome = await launch({
    chromePath: findChrome(),
    extDir,
    profileDir: freshDir('profile-find'),
  });
  report.browser = chrome.version;

  let reader = null;
  const check = async (title, fn) => {
    await suite.check(title, fn);
    await reader?.front().catch(() => {});
  };

  try {
    reader = await chrome.openPage('reader.html');
    await mounted(reader);
    await reader.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    });
    const { shown, clickIn, viewer, tidy, select, inputFocused } = uiDriver(reader, []);

    // ---------- the find bar ----------
    const bar = () =>
      reader.evaluate(`(() => {
        const root = document.querySelector('.rd-find');
        if (!root) return null;
        const input = root.querySelector('.rd-find-input');
        const b = root.getBoundingClientRect();
        const toolbar = document.querySelector('.rd-toolbar').getBoundingClientRect();
        return {
          query: input.value,
          focused: document.activeElement === input,
          selected: input.selectionStart === 0 && input.selectionEnd === input.value.length,
          count: root.querySelector('.rd-find-count').textContent,
          progress: root.querySelector('.rd-find-progress')?.textContent ?? null,
          scanned: root.querySelector('.rd-find-scanned')?.textContent ?? null,
          matchCase: root.querySelector('button[title="Match case"]').getAttribute('aria-pressed'),
          missing: input.classList.contains('rd-find-missing'),
          controls: [...root.querySelectorAll('button, input')].map((c) => c.title),
          belowToolbar: b.top >= toolbar.bottom && b.top - toolbar.bottom < 24,
          pressed: [...document.querySelectorAll('.rd-toolbar button')].find((x) => x.title === 'Find')?.getAttribute('aria-pressed'),
        };
      })()`);
    const count = (text, timeout = 15000) =>
      reader.waitFor(
        `document.querySelector('.rd-find-count')?.textContent === ${JSON.stringify(text)}`,
        { label: `count "${text}"`, timeout },
      );
    /** The highlights pdf.js has drawn on the pages that are rendered. */
    const highlights = () =>
      reader.evaluate(`(() => {
        const all = [...document.querySelectorAll('.pdfViewer .textLayer .highlight')];
        const current = all.filter((h) => h.classList.contains('selected'));
        const view = document.querySelector('.rd-viewer').getBoundingClientRect();
        const box = current[0]?.getBoundingClientRect();
        const perPage = {};
        for (const h of all) {
          const n = h.closest('.page').dataset.pageNumber;
          perPage[n] = (perPage[n] ?? 0) + 1;
        }
        return {
          total: all.length,
          perPage,
          current: current.length,
          currentPage: current[0] ? Number(current[0].closest('.page').dataset.pageNumber) : null,
          currentText: current[0]?.textContent ?? null,
          inView: !!box && box.top >= view.top && box.bottom <= view.bottom,
          colour: all[0] ? getComputedStyle(all.find((h) => !h.classList.contains('selected')) ?? all[0]).backgroundColor : null,
          currentColour: current[0] ? getComputedStyle(current[0]).backgroundColor : null,
        };
      })()`);
    const openFind = async () => {
      await reader.key('f', { code: 'KeyF', keyCode: 70, modifiers: CTRL });
      await reader.waitFor(`document.activeElement?.classList.contains('rd-find-input')`, {
        label: 'find input focused',
        timeout: 5000,
      });
    };
    const clearInput = async () => {
      await reader.key('a', { code: 'KeyA', keyCode: 65, modifiers: CTRL });
      await reader.key('Backspace', { code: 'Backspace', keyCode: 8 });
    };
    const findButton = (title) =>
      reader.evaluate(`(() => {
        const e = document.querySelector('.rd-find button[title=${JSON.stringify(title)}]');
        const b = e.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      })()`);
    const clickFind = async (title) => {
      const at = await findButton(title);
      await reader.clickAt(at.x, at.y);
    };
    const enter = (modifiers = 0) => reader.key('Enter', { code: 'Enter', keyCode: 13, modifiers });
    const f3 = (modifiers = 0) => reader.key('F3', { code: 'F3', keyCode: 114, modifiers });
    const escape = () => reader.key('Escape', { code: 'Escape', keyCode: 27 });

    const margin = await matchesPerPage(textPdf, /margin/g);
    const total = sum(margin);

    await check(
      'Ctrl+F opens the find bar under the toolbar; typing finds across the pages, with a count',
      async () => {
        await openByDrop(reader, textPdf);
        await sleep(400);
        expect((await bar()) === null, 'no bar before it is asked for');
        await openFind();
        const empty = await bar();
        await reader.type('margin');
        await count(`1 of ${total}`);
        await sleep(300);
        const found = await bar();
        const marks = await highlights();
        await reader.screenshot(resolve(shots, '60-find-bar.png'));
        expect(
          JSON.stringify(empty.controls) ===
            '["Find in document","Previous match","Next match","Match case","Close find"]',
          'input, previous, next, Match case and close: ' + empty.controls,
        );
        expect(empty.belowToolbar && empty.pressed === 'true', 'under the toolbar, button pressed');
        expect(empty.query === '' && empty.count === '', 'empty to begin with');
        expect(total > 3 && margin.every((n) => n > 0), 'the word is on every page: ' + margin);
        expect(found.count === `1 of ${total}`, 'the count covers all three pages: ' + found.count);
        expect(
          marks.perPage['1'] === margin[0] && marks.current === 1 && marks.currentPage === 1,
          `every match on the page is highlighted, one of them as current: ${JSON.stringify(marks)}`,
        );
        expect(marks.currentText === 'margin' && marks.inView, 'the current match is in view');
        expect(
          marks.colour !== marks.currentColour && marks.colour !== 'rgba(0, 0, 0, 0)',
          `the current match has its own colour: ${marks.colour} and ${marks.currentColour}`,
        );
        return { total, perPage: margin, colours: [marks.colour, marks.currentColour] };
      },
    );

    await check(
      'Enter and F3 go to the next match, Shift to the previous; the view follows; the end wraps',
      async () => {
        const seen = [];
        const step = async (press, expected) => {
          await press();
          await count(`${expected} of ${total}`);
          await sleep(350);
          const marks = await highlights();
          seen.push({ at: expected, page: marks.currentPage, inView: marks.inView });
        };
        await step(() => enter(), 2);
        await step(() => f3(), 3);
        await step(() => enter(SHIFT), 2);
        await step(() => f3(SHIFT), 1);
        await step(() => clickFind('Next match'), 2);
        await step(() => clickFind('Previous match'), 1);
        // To the first match on page 2, then on to the last one of the document.
        for (let n = 2; n <= margin[0] + 1; n++) await step(() => enter(), n);
        const onPageTwo = seen.at(-1);
        const page = (await viewer()).page;
        await step(() => enter(SHIFT), margin[0]);
        await step(() => f3(SHIFT), margin[0] - 1);
        // Backwards from the first match wraps to the last.
        for (let n = margin[0] - 2; n >= 1; n--) await step(() => enter(SHIFT), n);
        await step(() => enter(SHIFT), total);
        const wrapped = seen.at(-1);
        await step(() => enter(), 1);
        expect(
          seen.every((s) => s.inView),
          'the current match is on screen after every step: ' + JSON.stringify(seen),
        );
        expect(
          onPageTwo.page === 2 && page === '2',
          `stepping past the last match of page 1 scrolls to page 2: ${JSON.stringify(onPageTwo)}, page field ${page}`,
        );
        expect(wrapped.page === 3, 'before the first match comes the last, on page 3');
        expect(seen.at(-1).page === 1, 'and after the last the first again');
        const focused = (await bar()).focused;
        expect(focused, 'the focus stays in the find input through buttons and keys');
        return { steps: seen.length };
      },
    );

    await check('Match case narrows the search to the same letters', async () => {
      const any = await matchesPerPage(textPdf, /page/gi);
      const exact = await matchesPerPage(textPdf, /Page/g);
      await clearInput();
      await reader.type('Page');
      await count(`1 of ${sum(any)}`);
      const before = await bar();
      await clickFind('Match case');
      await count(`1 of ${sum(exact)}`);
      await sleep(300);
      const on = await bar();
      const marks = await highlights();
      await clickFind('Match case');
      await count(`1 of ${sum(any)}`);
      expect(sum(exact) === 3 && sum(any) > sum(exact), `fewer with the case: ${any} and ${exact}`);
      expect(before.matchCase === 'false' && on.matchCase === 'true', 'the switch shows its state');
      expect(
        marks.perPage['1'] === exact[0] && marks.currentText === 'Page',
        'only the capitalised word is highlighted: ' + JSON.stringify(marks),
      );
      // Something that is not in the document.
      await clearInput();
      await reader.type('zzyzx');
      await count('No matches');
      const none = await bar();
      const noMarks = await highlights();
      expect(none.missing && noMarks.total === 0, 'no matches: said so, nothing highlighted');
      return { any: sum(any), exact: sum(exact) };
    });

    await check('Escape closes the bar and clears the highlights; the query is kept', async () => {
      await clearInput();
      await reader.type('margin');
      await count(`1 of ${total}`);
      await sleep(300);
      const before = await highlights();
      await escape();
      await reader.waitFor(`!document.querySelector('.rd-find')`, { label: 'bar closed' });
      await sleep(300);
      const after = await highlights();
      const focus = await reader.evaluate(`document.activeElement?.className`);
      const pressed = await reader.evaluate(
        `[...document.querySelectorAll('.rd-toolbar button')].find((x) => x.title === 'Find').getAttribute('aria-pressed')`,
      );
      // F3 with the bar closed brings it back with what was searched for.
      await f3();
      await count(`1 of ${total}`);
      await sleep(300);
      const again = await bar();
      const marks = await highlights();
      await clickFind('Close find');
      await reader.waitFor(`!document.querySelector('.rd-find')`, { label: 'bar closed again' });
      await sleep(300);
      const closed = await highlights();
      // The toolbar button opens and closes it too.
      await clickTitle(reader, 'Find');
      await reader.waitFor(`!!document.querySelector('.rd-find')`, { label: 'bar by button' });
      const byButton = await bar();
      await clickTitle(reader, 'Find');
      await reader.waitFor(`!document.querySelector('.rd-find')`, { label: 'closed by button' });
      expect(before.total > 0 && after.total === 0, 'the highlights went with the bar');
      expect(focus === 'rd-viewer' && pressed === 'false', 'the keyboard is back in the document');
      expect(
        again.query === 'margin' && again.selected && marks.total === before.total,
        'F3 reopens the bar with the last query, selected, and searches again',
      );
      expect(closed.total === 0, 'the close button clears them as well');
      expect(byButton.query === 'margin' && byButton.focused, 'the toolbar button opens the bar');
      return { highlights: before.total };
    });

    await check('a short selection starts the bar; a long one does not', async () => {
      await tidy();
      await goToPage(reader, 1);
      await sleep(400);
      const { highlight } = await select(4);
      await openFind();
      const short = await bar();
      await sleep(600);
      const marks = await highlights();
      await escape();
      await reader.waitFor(`!document.querySelector('.rd-find')`, { label: 'bar closed' });
      // The whole text of page 1: far more than 100 characters.
      const long = await reader.evaluate(`(() => {
        const layer = document.querySelector('.pdfViewer .page[data-page-number="1"] .textLayer');
        getSelection().selectAllChildren(layer);
        return getSelection().toString().length;
      })()`);
      await openFind();
      const kept = await bar();
      await escape();
      await reader.evaluate(`(getSelection().removeAllRanges(), true)`);
      expect(
        highlight.length > 30 && highlight.length < 100 && short.query === highlight,
        `the selected line is the query: "${short.query}"`,
      );
      expect(short.count === '1 of 1' && marks.current === 1, 'and it is searched for at once');
      expect(long >= 100 && kept.query === highlight, 'a long selection leaves the bar as it was');
      return { selected: highlight.length, long };
    });

    await check(
      'reader shortcuts and scrolling keys do nothing while the find input has focus',
      async () => {
        await tidy();
        await reader.evaluate(
          `(() => { window.__picker = 0; window.__realPicker = window.showOpenFilePicker; window.showOpenFilePicker = () => { window.__picker++; return Promise.reject(new DOMException('cancelled', 'AbortError')); }; window.__keys = []; window.__onKey = (e) => window.__keys.push([e.key, e.ctrlKey, e.defaultPrevented]); window.addEventListener('keydown', window.__onKey); return true; })()`,
        );
        await openFind();
        await clearInput();
        const before = await viewer();
        await reader.key('PageDown', { code: 'PageDown', keyCode: 34 });
        await reader.key('ArrowDown', { code: 'ArrowDown', keyCode: 40 });
        await reader.key('End', { code: 'End', keyCode: 35 });
        await reader.key(' ', { code: 'Space', keyCode: 32, text: ' ' });
        await reader.key('=', { code: 'Equal', keyCode: 187, modifiers: CTRL });
        await reader.key('-', { code: 'Minus', keyCode: 189, modifiers: CTRL });
        await reader.key('0', { code: 'Digit0', keyCode: 48, modifiers: CTRL });
        await reader.key('o', { code: 'KeyO', keyCode: 79, modifiers: CTRL });
        await reader.type('ro');
        await sleep(500);
        const during = await viewer();
        const typed = await bar();
        const picker = await reader.evaluate(`window.__picker`);
        const keys = await reader.evaluate(`window.__keys`);
        const sidebar = await reader.evaluate(`!!document.querySelector('.rd-outline')`);
        const region = await reader.evaluate(
          `document.querySelector('.rd-viewer').classList.contains('rd-region-mode')`,
        );
        await escape();
        await reader.waitFor(`!document.querySelector('.rd-find')`, { label: 'bar closed' });
        await reader.key('=', { code: 'Equal', keyCode: 187, modifiers: CTRL });
        await sleep(400);
        const zoomed = await viewer();
        await reader.key('0', { code: 'Digit0', keyCode: 48, modifiers: CTRL });
        await sleep(400);
        await reader.evaluate(
          `(() => { window.showOpenFilePicker = window.__realPicker; window.removeEventListener('keydown', window.__onKey); return true; })()`,
        );
        expect(
          during.scrollTop === before.scrollTop && during.page === before.page,
          `PageDown, ArrowDown, End and Space do not scroll: ${before.scrollTop} then ${during.scrollTop}`,
        );
        expect(during.zoom === before.zoom, 'Ctrl with =, - and 0 do not zoom: ' + during.zoom);
        expect(picker === 0, 'Ctrl+O does not open the file picker');
        const claimed = keys.filter((k) => k[1] && ['=', '-', '0', 'o'].includes(k[0]));
        expect(
          claimed.length === 4 && claimed.every((k) => k[2] === true),
          'the Ctrl shortcuts are still claimed, so the browser does not zoom the page',
        );
        expect(
          typed.query === ' ro' && typed.focused,
          'letters and Space are typed: ' + typed.query,
        );
        expect(!sidebar && !region, 'R and O are letters here, not shortcuts');
        expect(
          parseInt(zoomed.zoom) > parseInt(before.zoom),
          `with the bar closed the shortcuts act again: ${zoomed.zoom}`,
        );
        return { zoom: [before.zoom, during.zoom, zoomed.zoom] };
      },
    );

    await check('match colours differ from thread tints and between the themes', async () => {
      await openFind();
      await clearInput();
      await reader.type('margin');
      await count(`1 of ${total}`);
      await sleep(300);
      const light = await highlights();
      const tints = await reader.evaluate(`(() => {
        const probe = document.body.appendChild(document.createElement('div'));
        const read = (name) => { probe.style.background = 'var(' + name + ')'; return getComputedStyle(probe).backgroundColor; };
        const out = { mark: read('--rd-mark-tint'), selection: read('--rd-selection') };
        probe.remove();
        return out;
      })()`);
      await reader.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      });
      await sleep(500);
      const dark = await highlights();
      await reader.screenshot(resolve(shots, '61-find-dark.png'));
      await reader.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'light' }],
      });
      await sleep(300);
      await escape();
      const all = [light.colour, light.currentColour, tints.mark, tints.selection];
      expect(new Set(all).size === 4, 'match, current match, thread tint, selection: ' + all);
      expect(
        dark.colour !== light.colour && dark.currentColour !== light.currentColour,
        `each theme has its own pair: ${dark.colour}, ${dark.currentColour}`,
      );
      expect(dark.colour !== dark.currentColour, 'and the current match stands out in dark too');
      return {
        light: [light.colour, light.currentColour],
        dark: [dark.colour, dark.currentColour],
        tints,
      };
    });

    await check('a scanned page: the bar says once that it cannot be searched', async () => {
      await openByDrop(reader, scannedPdf);
      await sleep(400);
      const expected = sum(await matchesPerPage(scannedPdf, /margin/g));
      await openFind();
      await reader.type('margin');
      await count(`1 of ${expected}`);
      await reader.waitFor(`!!document.querySelector('.rd-find-scanned')`, {
        label: 'the scanned-pages note',
        timeout: 5000,
      });
      const first = await bar();
      await reader.screenshot(resolve(shots, '62-find-scanned.png'));
      // Another search in the same bar: the note stays, and is not said a second time.
      await clearInput();
      await reader.type('page');
      await sleep(900);
      const notes = await reader.evaluate(`document.querySelectorAll('.rd-find-scanned').length`);
      await escape();
      await reader.waitFor(`!document.querySelector('.rd-find')`, { label: 'bar closed' });
      await openFind();
      await sleep(900);
      const reopened = await bar();
      await escape();
      expect(
        first.scanned === "1 scanned page can't be searched.",
        'one page of the three has no text: ' + first.scanned,
      );
      expect(notes === 1, 'one note, however many searches');
      expect(
        reopened.scanned === null && reopened.count !== '',
        'not said again for this document',
      );
      return { note: first.scanned, matches: expected };
    });

    await check(
      'a large document: progress while the first search reads it, matches as they arrive',
      async () => {
        await openByDrop(reader, bigPdf, { timeout: 90000 });
        await sleep(500);
        const perPage = await matchesPerPage(bigPdf, /margin/g);
        const expected = sum(perPage);
        // Watch the bar from inside the page: what it said while the search ran.
        await reader.evaluate(`(() => {
          window.__find = [];
          window.__findTimer = setInterval(() => {
            const root = document.querySelector('.rd-find');
            if (!root) return;
            window.__find.push([
              root.querySelector('.rd-find-progress')?.textContent ?? null,
              root.querySelector('.rd-find-count').textContent,
            ]);
          }, 30);
          return true;
        })()`);
        await openFind();
        const started = Date.now();
        await reader.type('margin');
        await count(`1 of ${expected}`, 120000);
        await reader.waitFor(`!document.querySelector('.rd-find-progress')`, {
          label: 'progress gone',
          timeout: 120000,
        });
        const ms = Date.now() - started;
        // One last look, so the final count is in the log whatever the timer caught.
        const log = await reader.evaluate(
          `(clearInterval(window.__findTimer), window.__find.push([null, document.querySelector('.rd-find-count').textContent]), window.__find)`,
        );
        const progress = log.map((entry) => entry[0]).filter(Boolean);
        const pages = progress.map((text) => Number(/page (\d+) of 600/.exec(text)?.[1]));
        const counts = [...new Set(log.map((entry) => entry[1]).filter(Boolean))];
        const totals = counts.map((text) => Number(/of (\d+)$/.exec(text)?.[1])).filter(Boolean);
        // A second search has the text already: no progress line at all.
        await reader.evaluate(
          `(window.__find = [], window.__findTimer = setInterval(() => { const p = document.querySelector('.rd-find-progress'); if (p) window.__find.push(p.textContent); }, 20), true)`,
        );
        await clearInput();
        await reader.type('thread');
        const threads = sum(await matchesPerPage(bigPdf, /thread/g));
        const second = Date.now();
        await count(`1 of ${threads}`, 30000);
        const secondMs = Date.now() - second;
        const again = await reader.evaluate(`(clearInterval(window.__findTimer), window.__find)`);
        await escape();
        expect(
          progress.length > 2 &&
            progress.every((text) => /^Searching… page \d+ of 600$/.test(text)),
          'the bar says how far the search has read: ' + progress.slice(0, 3),
        );
        expect(
          pages.every((n, i) => i === 0 || n >= pages[i - 1]) && pages.at(-1) > pages[0],
          `the page count only grows: ${pages[0]} to ${pages.at(-1)}`,
        );
        expect(
          totals.length > 2 && totals.every((n, i) => i === 0 || n >= totals[i - 1]),
          'matches are counted as they arrive: ' + totals.slice(0, 6),
        );
        expect(
          totals.at(-1) === expected,
          `in the end all ${expected} are counted: ${totals.slice(-4)}`,
        );
        expect(again.length === 0, 'a later search shows no progress: the text is already read');
        report.timings = { firstSearchMs: ms, secondSearchMs: secondMs, matches: expected };
        return { ms, secondMs, matches: expected, progressSamples: progress.length };
      },
    );

    // ---------- the outline sidebar ----------
    const outlinePdf = resolve(fixtures, 'outline.pdf');
    const sidebar = () =>
      reader.evaluate(`(() => {
        const root = document.querySelector('.rd-outline');
        if (!root) return null;
        const b = root.getBoundingClientRect();
        const stage = document.querySelector('.rd-stage').getBoundingClientRect();
        const view = document.querySelector('.rd-viewer');
        return {
          title: root.querySelector('.rd-outline-title')?.textContent,
          entries: [...root.querySelectorAll('.rd-outline-entry')].map((e) => e.textContent),
          current: [...root.querySelectorAll('.rd-outline-row.rd-current .rd-outline-entry')].map((e) => e.textContent),
          empty: root.querySelector('.rd-outline-empty')?.textContent ?? null,
          position: getComputedStyle(root).position,
          left: b.left,
          width: b.width,
          stageLeft: stage.left,
          viewerWidth: view.clientWidth,
          viewerBox: view.getBoundingClientRect().width,
          fits: view.scrollWidth <= view.clientWidth,
          pressed: [...document.querySelectorAll('.rd-toolbar button')].find((x) => x.title === 'Outline')?.getAttribute('aria-pressed'),
          stored: localStorage.getItem('subthread.reader.outline'),
        };
      })()`);
    const clickEntry = async (title, control = '.rd-outline-entry') => {
      const at = await reader.evaluate(`(() => {
        const row = [...document.querySelectorAll('.rd-outline-row')].find((r) => r.querySelector('.rd-outline-entry').textContent === ${JSON.stringify(title)});
        const e = row?.querySelector(${JSON.stringify(control)});
        if (!e) return null;
        e.scrollIntoView({ block: 'nearest' });
        const b = e.getBoundingClientRect();
        return { x: b.left + Math.min(b.width / 2, 40), y: b.top + b.height / 2 };
      })()`);
      if (!at) throw new Error(`no outline entry "${title}" with ${control}`);
      await reader.clickAt(at.x, at.y);
    };
    const pageIs = (n) =>
      reader.waitFor(`document.querySelector('.rd-page-input')?.value === '${n}'`, {
        label: 'page ' + n,
        timeout: 8000,
      });
    const currentIs = (title) =>
      reader.waitFor(
        `document.querySelector('.rd-outline-row.rd-current .rd-outline-entry')?.textContent === ${JSON.stringify(title)}`,
        { label: `"${title}" marked`, timeout: 8000 },
      );

    await check(
      'outline: a tree from the document; a click goes there; the section being read is marked',
      async () => {
        await openByDrop(reader, outlinePdf);
        await sleep(400);
        const widthBefore =
          (await viewer()) &&
          (await reader.evaluate(`document.querySelector('.rd-viewer').clientWidth`));
        expect((await sidebar()) === null, 'closed until it is asked for');
        await clickTitle(reader, 'Outline');
        await reader.waitFor(`document.querySelectorAll('.rd-outline-entry').length > 0`, {
          label: 'outline entries',
          timeout: 8000,
        });
        await currentIs('1 Introduction');
        const open = await sidebar();
        await reader.screenshot(resolve(shots, '63-outline.png'));
        await clickEntry('3 Results');
        await pageIs(6);
        await currentIs('3 Results');
        // A branch the document keeps closed: open it, then go to the entry inside.
        await clickEntry('2.2 Analysis', 'button[title="Expand"]');
        await reader.waitFor(
          `[...document.querySelectorAll('.rd-outline-entry')].some((e) => e.textContent === '2.2.1 Models')`,
          { label: 'branch open' },
        );
        const unmoved = (await viewer()).page;
        await clickEntry('2.2.1 Models');
        await pageIs(5);
        await currentIs('2.2.1 Models');
        const focus = await reader.evaluate(`document.activeElement?.className`);
        // Reading on moves the mark: page 3 is "2.1 Sampling", page 7 still "3 Results".
        await goToPage(reader, 3);
        await currentIs('2.1 Sampling');
        await goToPage(reader, 7);
        await currentIs('3 Results');
        const wide = await sidebar();
        await goToPage(reader, 1);
        await currentIs('1 Introduction');
        expect(
          JSON.stringify(open.entries) ===
            '["1 Introduction","2 Methods","2.1 Sampling","2.2 Analysis","3 Results","Appendix (tables)"]',
          'the entries, with the closed branch closed: ' + open.entries,
        );
        expect(open.title === 'Outline' && open.pressed === 'true', 'titled, button pressed');
        expect(unmoved === '6', 'opening a branch does not move the document');
        expect(focus === 'rd-viewer', 'after a click the keyboard is back in the document');
        expect(
          open.position === 'static' &&
            Math.abs(open.width - 264) < 1 &&
            Math.abs(open.stageLeft - 264) < 1 &&
            open.viewerWidth < widthBefore - 200,
          `on a wide window the sidebar takes its width from the pages: ${open.viewerWidth} of ${widthBefore}`,
        );
        expect(wide.fits, 'the page was fitted to the width that is left');
        return { entries: open.entries.length, viewerWidth: [widthBefore, open.viewerWidth] };
      },
    );

    await check('outline: a document without one says so', async () => {
      await openByDrop(reader, textPdf);
      await reader.waitFor(`!!document.querySelector('.rd-outline-empty')`, {
        label: 'the empty outline',
        timeout: 8000,
      });
      const state = await sidebar();
      expect(
        state.empty === 'This document has no outline.' && state.entries.length === 0,
        'the sidebar says the document has none: ' + state.empty,
      );
      return { empty: state.empty };
    });

    await check(
      'outline: open or closed is remembered; on a narrow window it lies over the page',
      async () => {
        const before = await sidebar();
        await reader.reload();
        await mounted(reader);
        await reader.waitFor(`!!document.querySelector('.rd-recent')`, {
          label: 'empty state',
          timeout: 15000,
        });
        const withoutDocument = await sidebar();
        await openByDrop(reader, outlinePdf);
        await reader.waitFor(`document.querySelectorAll('.rd-outline-entry').length > 0`, {
          label: 'outline back after the reload',
          timeout: 8000,
        });
        const remembered = await sidebar();
        await reader.send('Emulation.setDeviceMetricsOverride', {
          width: 700,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await sleep(600);
        const narrow = await sidebar();
        await reader.screenshot(resolve(shots, '64-outline-narrow.png'));
        await reader.send('Emulation.clearDeviceMetricsOverride', {});
        await sleep(500);
        await clickTitle(reader, 'Outline');
        await reader.waitFor(`!document.querySelector('.rd-outline')`, { label: 'sidebar closed' });
        const stored = await reader.evaluate(`localStorage.getItem('subthread.reader.outline')`);
        expect(before.stored === 'open', 'the choice is stored: ' + before.stored);
        expect(withoutDocument === null, 'no sidebar while no document is open');
        expect(
          remembered.entries.length === 6 && remembered.pressed === 'true',
          'after a reload the sidebar is open again without a click',
        );
        expect(
          narrow.position === 'absolute' &&
            narrow.stageLeft === 0 &&
            narrow.viewerBox === 700 &&
            narrow.left === 0,
          `at 700 pixels the sidebar overlays the page: ${JSON.stringify(narrow)}`,
        );
        expect(stored === 'closed', 'closing is remembered too');
        return { narrow: { position: narrow.position, viewerWidth: narrow.viewerWidth } };
      },
    );

    // ---------- shortcuts ----------
    const modes = () =>
      reader.evaluate(`({
        region: document.querySelector('.rd-viewer').classList.contains('rd-region-mode'),
        outline: !!document.querySelector('.rd-outline'),
        find: !!document.querySelector('.rd-find'),
        popover: ${shown('.st-popover')},
        help: !!document.querySelector('.rd-help'),
        highlights: document.querySelectorAll('.pdfViewer .textLayer .highlight').length,
      })`);
    const letter = (ch) =>
      reader.key(ch, {
        code: 'Key' + ch.toUpperCase(),
        keyCode: ch.toUpperCase().charCodeAt(0),
        text: ch,
      });

    await check(
      'R starts region select and O toggles the outline; in a text field they are letters',
      async () => {
        await openByDrop(reader, textPdf);
        await sleep(400);
        await tidy();
        await reader.evaluate(`(document.querySelector('.rd-viewer').focus(), true)`);
        const before = await modes();
        await letter('r');
        await sleep(200);
        const afterR = await modes();
        const pressed = await reader.evaluate(
          `[...document.querySelectorAll('.rd-toolbar button')].find((x) => x.title === 'Select region').getAttribute('aria-pressed')`,
        );
        // R starts the mode; a second R does not end it. Escape does.
        await letter('r');
        await sleep(200);
        const afterSecondR = await modes();
        await escape();
        await sleep(200);
        const afterEscape = await modes();
        await letter('o');
        await reader.waitFor(`!!document.querySelector('.rd-outline')`, { label: 'outline by O' });
        const afterO = await modes();
        await letter('o');
        await reader.waitFor(`!document.querySelector('.rd-outline')`, { label: 'outline closed' });
        // The page field of the toolbar: the letters are not shortcuts there.
        await reader.click('.rd-page-input');
        await letter('r');
        await letter('o');
        await sleep(300);
        const inField = await modes();
        await escape();
        // The question input of the popover: the letters are typed.
        await select(3);
        await clickIn('.st-toolbar button', 'Ask');
        await inputFocused();
        await reader.type('ro');
        await sleep(300);
        const typed = await reader.evaluate(`${SHADOW}.querySelector('.st-question').value`);
        const inPopover = await modes();
        await tidy();
        expect(!before.region && !before.outline, 'nothing is on to begin with');
        expect(afterR.region && pressed === 'true', 'R turns the crosshair mode on');
        expect(afterSecondR.region, 'a second R leaves it on');
        expect(!afterEscape.region, 'Escape ends it');
        expect(afterO.outline, 'O shows the outline, and O again hides it');
        expect(!inField.region && !inField.outline, 'in the page field R and O do nothing');
        expect(
          typed === 'ro' && !inPopover.region && !inPopover.outline,
          'in the popover they are typed: ' + typed,
        );
        return { typed };
      },
    );

    await check(
      'Escape closes the innermost thing first: the popover, then region select, then the find bar',
      async () => {
        await openFind();
        await clearInput();
        await reader.type('margin');
        await count(`1 of ${total}`);
        await select(5);
        await clickIn('.st-toolbar button', 'Ask');
        await inputFocused();
        // Out of the question input, so that R is a shortcut again; the popover stays open.
        await reader.evaluate(`(${SHADOW}.activeElement.blur(), true)`);
        await letter('r');
        await sleep(300);
        const all = await modes();
        const states = [];
        for (let press = 1; press <= 4; press++) {
          await escape();
          await sleep(400);
          states.push(await modes());
        }
        const open = (m) => [m.popover, m.region, m.find].map(Number).join('');
        expect(open(all) === '111' && all.highlights > 0, 'all three are open: ' + open(all));
        expect(open(states[0]) === '011', 'the first Escape closes the popover only');
        expect(open(states[1]) === '001', 'the second ends region select only');
        expect(
          open(states[2]) === '000' && states[2].highlights === 0,
          'the third closes the find bar and clears the highlights',
        );
        expect(open(states[3]) === '000', 'a fourth has nothing to close');
        return { order: states.map(open) };
      },
    );

    await check('the layout menu opens the list of keyboard shortcuts', async () => {
      await clickTitle(reader, 'Page layout');
      await reader.waitFor(`!!document.querySelector('.rd-menu-list')`, { label: 'menu open' });
      const item = await reader.evaluate(`(() => {
        const items = [...document.querySelectorAll('.rd-menu-item')];
        const e = items.find((n) => n.textContent.includes('Keyboard shortcuts'));
        const b = e.getBoundingClientRect();
        return { last: items.at(-1) === e, x: b.left + b.width / 2, y: b.top + b.height / 2 };
      })()`);
      await reader.clickAt(item.x, item.y);
      await reader.waitFor(`!!document.querySelector('.rd-help')`, { label: 'the list' });
      await sleep(200);
      const list = await reader.evaluate(`({
        title: document.querySelector('.rd-help-title').textContent,
        rows: [...document.querySelectorAll('.rd-help-row')].map((row) => [
          row.querySelector('dt').textContent,
          [...row.querySelectorAll('.rd-help-combo')].map((c) => [...c.querySelectorAll('kbd')].map((k) => k.textContent).join('+')).join(' | '),
        ]),
        focus: document.activeElement?.title,
      })`);
      await reader.screenshot(resolve(shots, '65-shortcuts.png'));
      // Behind the list nothing reacts; Escape closes the list and only the list.
      await letter('r');
      await letter('o');
      await sleep(300);
      const behind = await modes();
      await escape();
      await reader.waitFor(`!document.querySelector('.rd-help')`, { label: 'list closed' });
      const focus = await reader.evaluate(`document.activeElement?.className`);
      const keys = Object.fromEntries(list.rows);
      expect(item.last, 'it is the last item of the menu');
      expect(list.title === 'Keyboard shortcuts' && list.rows.length === 12, 'twelve rows');
      expect(
        keys['Open PDF'] === 'Ctrl+O' &&
          keys['Zoom in'] === 'Ctrl++' &&
          keys['Zoom out'] === 'Ctrl+−' &&
          keys['Automatic zoom'] === 'Ctrl+0',
        'the zoom and open-file shortcuts of Phase 7 are listed: ' +
          JSON.stringify(list.rows.slice(0, 4)),
      );
      expect(
        keys['Find in document'] === 'Ctrl+F' &&
          keys['Next match'] === 'F3 | Ctrl+G' &&
          keys['Select region'] === 'R' &&
          keys['Show or hide the outline'] === 'O',
        'and those of this phase',
      );
      expect(list.focus === 'Close', 'the list takes the focus');
      expect(!behind.region && !behind.outline && behind.help, 'R and O do nothing behind it');
      expect(focus === 'rd-viewer', 'Escape gives the keyboard back to the document');
      return { rows: list.rows.length };
    });

    // A real outline: how long the list and the "section being read" mark take to appear.
    const specPdf = resolve(optionalSamples, 'spec-756.pdf');
    if (!existsSync(specPdf)) {
      suite.skip(
        'outline of a real 756-page document',
        'tests/chrome/samples/spec-756.pdf missing',
      );
    } else {
      await check('outline of a real 756-page document', async () => {
        await openByDrop(reader, specPdf, { timeout: 120000 });
        await sleep(1500);
        const started = Date.now();
        await clickTitle(reader, 'Outline');
        await reader.waitFor(`document.querySelectorAll('.rd-outline-entry').length > 0`, {
          label: 'outline entries',
          timeout: 30000,
        });
        const listMs = Date.now() - started;
        await reader.waitFor(`!!document.querySelector('.rd-outline-row.rd-current')`, {
          label: 'the section being read is marked',
          timeout: 60000,
        });
        const markMs = Date.now() - started;
        const shown = await reader.evaluate(
          `document.querySelectorAll('.rd-outline-entry').length`,
        );
        await clickTitle(reader, 'Outline');
        expect(shown > 10, 'the outline is listed: ' + shown);
        expect(markMs < 5000, `marking the current section is cheap: ${markMs} ms`);
        report.outline = { listMs, markMs, entriesShown: shown };
        return report.outline;
      });
    }

    void rendered;
  } catch (error) {
    report.fatal = String(error?.stack ?? error).slice(0, 1500);
  } finally {
    await chrome.close().catch(() => {});
  }
  return suite;
}
