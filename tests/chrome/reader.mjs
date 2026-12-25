// Real-Chrome checks for the PDF reader as a plain reader (Phase 7): open, render, navigate,
// zoom, remember, recent files, dark mode, two-page, ways in, and the network rule. Drives the
// unpacked build like a user: drops, clicks, keys, wheel, reload.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import sharp from 'sharp';
import { launch } from './cdp.mjs';
import {
  createSuite,
  expect,
  extDir,
  findChrome,
  fixtures,
  freshDir,
  near,
  optionalSamples,
  projectDir,
  shots,
  sleep,
  waitUntil,
  workDir,
} from './harness.mjs';
import {
  anyRendered,
  clickText,
  clickTitle,
  dragSelect,
  goToPage,
  mounted,
  named,
  openByDrop,
  rendered,
  waitShowing,
} from './reader-page.mjs';

const CTRL = 2;

export async function run() {
  const suite = createSuite('reader');
  // Tabs a check opens are closed when it ends, pass or fail, so a failure cannot leave a
  // stray tab in front of the next check.
  const extraTabs = new Set();
  let reader = null;
  const check = async (title, fn) => {
    await suite.check(title, fn);
    for (const tab of extraTabs) await tab.close().catch(() => {});
    extraTabs.clear();
    await reader?.front().catch(() => {});
  };
  const track = (tab) => (extraTabs.add(tab), tab);
  const openTab = async (path) => track(await chrome.openPage(path));
  const report = suite.facts;
  report.timings = {};

  mkdirSync(shots, { recursive: true });
  const profileDir = freshDir('profile-reader');
  const temp = freshDir('temp');
  // A folder Chrome protects on Windows (the system temp folder is under AppData).
  const protectedDir = mkdtempSync(join(tmpdir(), 'subthread-check-'));
  // The 600-page sample is generated once and kept between runs.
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
  const optional = (name) => {
    const file = resolve(optionalSamples, name);
    return existsSync(file) ? file : null;
  };

  const chrome = await launch({ chromePath: findChrome(), extDir, profileDir });
  report.browser = chrome.version;
  report.extensionId = chrome.extensionId;
  const EXT = `chrome-extension://${chrome.extensionId}/`;

  // ---- page helpers ----
  const STATE = `(() => {
  const c = document.querySelector('.rd-viewer');
  const q = (s) => document.querySelector(s);
  return {
    name: q('.rd-name')?.textContent ?? '',
    page: q('.rd-page-input')?.value ?? '',
    total: q('.rd-page-total')?.textContent ?? '',
    zoom: q('.rd-zoom-value')?.textContent ?? '',
    theme: document.documentElement.dataset.theme,
    scrollTop: Math.round(c?.scrollTop ?? -1),
    scrollLeft: Math.round(c?.scrollLeft ?? -1),
    pages: document.querySelectorAll('.pdfViewer .page').length,
    canvases: document.querySelectorAll('.pdfViewer canvas').length,
    spreads: document.querySelectorAll('.pdfViewer .spread').length,
    firstSpreadPages: q('.pdfViewer .spread')?.childElementCount ?? 0,
    error: q('.rd-error .rd-error-text')?.textContent ?? null,
    empty: !!q('.rd-empty'),
    opening: !!q('.rd-opening'),
    menuOpen: !!q('.rd-menu-list'),
    recents: [...document.querySelectorAll('.rd-recent-name')].map((n) => n.textContent),
    hash: location.hash,
    title: document.title,
    active: document.activeElement?.className ?? '',
    innerWidth: window.innerWidth,
    dpr: devicePixelRatio,
  };
})()`;
  const state = (page) => page.evaluate(STATE);

  async function menuChoose(page, menuTitle, item) {
    if (await page.evaluate(`!!document.querySelector('.rd-menu-list')`))
      throw new Error('a menu is already open');
    await clickTitle(page, menuTitle);
    await page.waitFor(`!!document.querySelector('.rd-menu-list')`, {
      label: 'menu open',
      timeout: 5000,
    });
    await clickText(page, '.rd-menu-item', item);
    await page.waitFor(`!document.querySelector('.rd-menu-list')`, {
      label: 'menu closed',
      timeout: 5000,
    });
  }
  /** Mean luminance and share of "ink" (pixels far from the corner colour) in a screenshot region. */
  async function region(file, { left, top, width, height }) {
    const { data, info } = await sharp(file)
      .extract({
        left: Math.round(left),
        top: Math.round(top),
        width: Math.round(width),
        height: Math.round(height),
      })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const lum = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const background = lum(0);
    let sum = 0;
    let ink = 0;
    let coloured = 0;
    const n = info.width * info.height;
    for (let i = 0; i < data.length; i += 3) {
      const l = lum(i);
      sum += l;
      if (Math.abs(l - background) > 40) ink++;
      if (
        Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) >
        30
      )
        coloured++;
    }
    return {
      meanLum: Math.round(sum / n),
      inkPct: +((100 * ink) / n).toFixed(2),
      colouredPct: +((100 * coloured) / n).toFixed(2),
    };
  }
  async function pageRegion(page, file, n = 1) {
    const r = await page.rect(`.pdfViewer .page[data-page-number="${n}"] .canvasWrapper`);
    const vh = await page.evaluate('innerHeight');
    const vw = await page.evaluate('innerWidth');
    const top = Math.max(r.y, 44);
    const left = Math.max(r.x, 0);
    return region(file, {
      left: left + 4,
      top: top + 4,
      width: Math.min(r.x + r.w, vw - 20) - left - 8,
      height: Math.min(r.y + r.h, vh) - top - 8,
    });
  }
  const RECORDS = `new Promise((resolve) => { const open = indexedDB.open('subthread-reader'); open.onsuccess = () => { const get = open.result.transaction('documents').objectStore('documents').getAll(); get.onsuccess = async () => { const out = []; for (const r of get.result) out.push({ name: r.name, size: r.size, pageCount: r.pageCount, view: r.view, handle: r.handle ? r.handle.kind + ':' + r.handle.name : null, permission: r.handle ? await r.handle.queryPermission({ mode: 'read' }) : null, keys: Object.keys(r).sort() }); resolve(out); }; }; })`;
  /** Like waitFor, but a timeout reports what the page shows and what Chrome grants. */
  async function waitOpen(page, name, { timeout = 15000, label } = {}) {
    try {
      await page.waitFor(`${named(name)} && ${anyRendered}`, { timeout, label });
    } catch (error) {
      const s = await state(page);
      const perms = (await page.evaluate(RECORDS)).map((r) => r.name + ':' + r.permission);
      throw new Error(
        `${error.message} | page: ${JSON.stringify({ name: s.name, empty: s.empty, opening: s.opening, error: s.error, recents: s.recents })} | access: ${perms.join(', ')}`,
        { cause: error },
      );
    }
  }
  const targets = async (path) =>
    (await chrome.send('Target.getTargets')).targetInfos.filter(
      (t) => t.type === 'page' && t.url.startsWith(EXT + path),
    ).length;
  /**
   * Wait until exactly `count` tabs show that page of the extension. A tab that a click opens
   * is there when Chrome has made it, and beside a busy processor that takes seconds: the
   * fixed second these checks used to sleep was too short in most runs under load.
   */
  const waitTargets = (path, count, label, timeout = 30000) => {
    let now = null;
    return waitUntil(async () => (now = await targets(path)) === count, {
      timeout,
      label: () => `${label} (${now} tabs of ${path}, expected ${count})`,
    });
  };
  /**
   * What must not happen is given the time to happen that it had while these checks slept for
   * a fixed time: resolves once `ms` have passed since `since`. It only ever follows a wait
   * for what must happen, so it never decides whether that is seen; it keeps "and nothing
   * else opened" from being judged earlier than it used to be.
   */
  const noSoonerThan = async (since, ms) => {
    const left = since + ms - Date.now();
    if (left > 0) await sleep(left);
  };
  /**
   * Resolves when the page has painted a frame and run the timers due by then. A UI of ours
   * that was on the page before this call has then run its effects (Preact runs them one
   * frame and one timer after a render, and these were asked for earlier) and is laid out:
   * it listens for a selection, and its boxes can be measured.
   */
  const framePainted = (page, label) =>
    page.waitFor(
      `new Promise((resolve) => { const giveUp = setTimeout(() => resolve(false), 2000); requestAnimationFrame(() => setTimeout(() => { clearTimeout(giveUp); resolve(true); }, 0)); })`,
      { label, timeout: 30000, interval: 0 },
    );
  const ownRequests = () =>
    chrome.requests.filter((r) => !r.url.startsWith('data:') && !r.url.startsWith('blob:'));

  try {
    const worker = await chrome.attachServiceWorker();
    reader = await chrome.openPage('reader.html');
    await mounted(reader);

    // ---------- empty state ----------
    await check('empty state: drop zone, Open PDF, API key hint, no recents', async () => {
      await reader.waitFor(`!!document.querySelector('.rd-empty')`, { label: 'empty state' });
      await reader.waitFor(`!!document.querySelector('.rd-key-hint')`, { label: 'key hint' });
      const s = await reader.evaluate(`({
      drop: document.querySelector('.rd-drop-hint')?.textContent,
      open: document.querySelector('.rd-primary')?.textContent,
      hint: document.querySelector('.rd-key-hint')?.textContent,
      recents: document.querySelectorAll('.rd-recent').length,
      title: document.title,
      unlabelled: [...document.querySelectorAll('.rd-toolbar button, .rd-toolbar input')].filter((e) => !e.title || !e.getAttribute('aria-label')).length,
      buttons: [...document.querySelectorAll('.rd-toolbar button')].map((b) => b.title),
      picker: typeof window.showOpenFilePicker,
      fallbackInput: document.querySelector('input[type=file]')?.accept,
    })`);
      expect(s.drop === 'Drop a PDF here' && s.open === 'Open PDF', 'drop zone and button');
      expect(/API key/.test(s.hint) && /Settings/.test(s.hint), 'hint with a Settings link');
      expect(s.recents === 0, 'no recents on a fresh profile');
      expect(s.title === 'Subthread PDF reader', 'title from BRAND');
      expect(s.unlabelled === 0, 'every toolbar control has title and aria-label');
      expect(s.fallbackInput === 'application/pdf,.pdf', 'file input fallback present');
      return s;
    });
    await reader.screenshot(resolve(shots, '10-empty.png'));

    // ---------- open a text PDF ----------
    const textPdf = resolve(fixtures, 'text.pdf');
    await check('text PDF opens by drop and page 1 renders', async () => {
      const ms = await openByDrop(reader, textPdf);
      await sleep(500);
      const s = await state(reader);
      const shot = await reader.screenshot(resolve(shots, '11-text-open.png'));
      const paint = await pageRegion(reader, shot);
      const spans = await reader.evaluate(
        `document.querySelectorAll('.pdfViewer .page[data-page-number="1"] .textLayer span').length`,
      );
      expect(s.pages === 3 && s.total === '/ 3' && s.page === '1', 'three pages, page 1 of 3');
      expect(s.title === 'text.pdf – Subthread', 'tab title carries the file name');
      expect(/^#doc=[0-9a-f]{64}$/.test(s.hash), 'docId in the URL fragment');
      expect(paint.inkPct > 1, 'page 1 has ink on it');
      expect(spans > 20, 'text layer present');
      expect(s.active === 'rd-viewer', 'keyboard focus is in the document');
      report.timings.openTextPdfMs = ms;
      return { dropToPaintedMs: ms, zoom: s.zoom, textSpans: spans, paint };
    });

    // ---------- selection ----------
    await check('text is selectable with the mouse and copyable', async () => {
      // pdf.js answers the copy event on the text layer itself and stops it there, so listen on
      // the same element, after pdf.js, and read what was put on the clipboard.
      await reader.evaluate(
        `(() => { window.__copied = null; for (const layer of document.querySelectorAll('.textLayer')) layer.addEventListener('copy', (e) => { window.__copied = e.clipboardData.getData('text/plain'); }); return true; })()`,
      );
      const line = await dragSelect(reader, 3);
      const selected = await reader.evaluate(`getSelection().toString()`);
      const copyOk = await reader.evaluate(`document.execCommand('copy')`);
      const copied = await reader.evaluate(`window.__copied`);
      const overlay = await reader.evaluate(
        `(() => { const e = document.querySelector('.canvasWrapper .selection'); return e ? getComputedStyle(e).backgroundColor : null; })()`,
      );
      expect(
        selected.trim().length > 20,
        'a mouse drag selects text: got ' + selected.length + ' chars',
      );
      expect(line.text.includes(selected.trim().slice(0, 15)), 'the selection is the dragged line');
      expect(copyOk === true && copied === selected, 'the browser copies the selection');
      return {
        selectedChars: selected.length,
        copiedMatches: copied === selected,
        selectionOverlayColor: overlay,
      };
    });

    // ---------- zoom: buttons, menu, keys ----------
    await check('zoom buttons and zoom menu', async () => {
      const before = await state(reader);
      await clickTitle(reader, 'Zoom in');
      await sleep(400);
      const afterIn = await state(reader);
      await clickTitle(reader, 'Zoom out');
      await clickTitle(reader, 'Zoom out');
      await sleep(400);
      const afterOut = await state(reader);
      await menuChoose(reader, 'Zoom', '200%');
      await sleep(400);
      const at200 = await state(reader);
      const w200 = (await reader.rect('.pdfViewer .page[data-page-number="1"] .canvasWrapper')).w;
      await menuChoose(reader, 'Zoom', 'Fit width');
      await sleep(400);
      const fitWidth = await state(reader);
      const wFit = (await reader.rect('.pdfViewer .page[data-page-number="1"]')).w;
      const containerW = await reader.evaluate(`document.querySelector('.rd-viewer').clientWidth`);
      await menuChoose(reader, 'Zoom', 'Fit page');
      await sleep(400);
      const fitPage = await state(reader);
      const hFit = (await reader.rect('.pdfViewer .page[data-page-number="1"]')).h;
      const containerH = await reader.evaluate(`document.querySelector('.rd-viewer').clientHeight`);
      await clickTitle(reader, 'Zoom');
      await reader.waitFor(`!!document.querySelector('.rd-menu-list')`, { label: 'menu open' });
      const menu = await reader.evaluate(
        `[...document.querySelectorAll('.rd-menu-item')].map((b) => (b.getAttribute('aria-checked') === 'true' ? '[x] ' : '') + b.textContent.replace('✓', '').trim())`,
      );
      await reader.screenshot(resolve(shots, '12-zoom-menu.png'));
      await reader.key('Escape', { code: 'Escape', keyCode: 27 });
      await sleep(200);
      const closedByEscape = !(await state(reader)).menuOpen;
      await menuChoose(reader, 'Zoom', 'Automatic');
      await sleep(400);
      const auto = await state(reader);
      expect(parseInt(afterIn.zoom) > parseInt(before.zoom), 'zoom in raises the percentage');
      expect(parseInt(afterOut.zoom) < parseInt(before.zoom), 'zoom out lowers it');
      expect(
        at200.zoom === '200%' && near(w200, 595 * 2 * (96 / 72), 3),
        '200% doubles the page: ' + w200,
      );
      expect(
        near(wFit, containerW - 40 + 18, 6),
        'fit width fills the container: ' + wFit + ' of ' + containerW,
      );
      expect(
        near(hFit, containerH - 5 + 18, 6),
        'fit page fits the height: ' + hFit + ' of ' + containerH,
      );
      expect(
        menu.length === 10 && menu.includes('[x] Fit page'),
        'menu lists 3 modes and 7 presets, current one checked',
      );
      expect(closedByEscape, 'Escape closes a menu opened with the mouse');
      expect(auto.zoom === before.zoom, 'automatic returns to the first zoom');
      return {
        start: before.zoom,
        in: afterIn.zoom,
        out: afterOut.zoom,
        fitWidth: fitWidth.zoom,
        fitPage: fitPage.zoom,
        menu,
      };
    });

    await check('Ctrl with +, - and 0 zoom the document, not the browser', async () => {
      await reader.evaluate(
        `(window.__keys = [], window.addEventListener('keydown', (e) => window.__keys.push([e.key, e.ctrlKey, e.defaultPrevented])), true)`,
      );
      const before = await state(reader);
      await reader.key('=', { code: 'Equal', keyCode: 187, modifiers: CTRL });
      await sleep(400);
      const plus = await state(reader);
      await reader.key('-', { code: 'Minus', keyCode: 189, modifiers: CTRL });
      await reader.key('-', { code: 'Minus', keyCode: 189, modifiers: CTRL });
      await sleep(400);
      const minus = await state(reader);
      await reader.key('0', { code: 'Digit0', keyCode: 48, modifiers: CTRL });
      await sleep(400);
      const reset = await state(reader);
      const keys = await reader.evaluate(`window.__keys`);
      expect(parseInt(plus.zoom) > parseInt(before.zoom), 'Ctrl+= zooms in');
      expect(parseInt(minus.zoom) < parseInt(before.zoom), 'Ctrl+- zooms out');
      expect(reset.zoom === before.zoom, 'Ctrl+0 returns to automatic: ' + reset.zoom);
      expect(
        keys.length === 4 && keys.every((k) => k[2] === true),
        'every zoom key was claimed (preventDefault)',
      );
      expect(
        reset.innerWidth === before.innerWidth && reset.dpr === before.dpr,
        'browser zoom unchanged',
      );
      return {
        before: before.zoom,
        plus: plus.zoom,
        minus: minus.zoom,
        reset: reset.zoom,
        innerWidth: [before.innerWidth, reset.innerWidth],
        dpr: [before.dpr, reset.dpr],
        keysClaimed: keys.length,
      };
    });

    await check('Ctrl+wheel and pinch zoom around the pointer', async () => {
      // Start wider than the window so both axes can scroll (a centred page cannot follow in x).
      await menuChoose(reader, 'Zoom', '200%');
      await sleep(500);
      await reader.evaluate(`document.querySelector('.rd-viewer').scrollTo(160, 420)`);
      await sleep(300);
      const pointer = { x: 760, y: 520 };
      const under = `(() => {
      const b = document.querySelector('.pdfViewer .page[data-page-number="1"]').getBoundingClientRect();
      return { fx: (${pointer.x} - b.left) / b.width, fy: (${pointer.y} - b.top) / b.height };
    })()`;
      await reader.evaluate(
        `(window.__wheel = [], window.addEventListener('wheel', (e) => window.__wheel.push(e.ctrlKey + ':' + e.defaultPrevented), { passive: true }), true)`,
      );
      const p0 = await reader.evaluate(under);
      const z0 = await state(reader);
      for (let i = 0; i < 3; i++) await reader.wheel(pointer.x, pointer.y, -100, CTRL);
      await sleep(900);
      const p1 = await reader.evaluate(under);
      const z1 = await state(reader);
      // Trackpad pinch: Chrome sends wheel events with ctrlKey and small fractional deltas.
      for (let i = 0; i < 12; i++) await reader.wheel(pointer.x, pointer.y, 2.5, CTRL);
      await sleep(900);
      const p2 = await reader.evaluate(under);
      const z2 = await state(reader);
      // A plain wheel scrolls and does not zoom.
      const top0 = z2.scrollTop;
      await reader.wheel(pointer.x, pointer.y, 240, 0);
      await sleep(400);
      const z3 = await state(reader);
      const wheelLog = await reader.evaluate(`window.__wheel`);
      await menuChoose(reader, 'Zoom', 'Automatic');
      expect(parseInt(z1.zoom) > 200, 'Ctrl+wheel up zooms in: ' + z1.zoom);
      expect(
        near(p1.fx, p0.fx, 0.004) && near(p1.fy, p0.fy, 0.004),
        `the point under the pointer stays put after wheel zoom: ${JSON.stringify(p0)} ${JSON.stringify(p1)}`,
      );
      expect(parseInt(z2.zoom) < parseInt(z1.zoom), 'pinch in zooms out: ' + z2.zoom);
      expect(
        near(p2.fx, p0.fx, 0.006) && near(p2.fy, p0.fy, 0.006),
        `the point under the pointer stays put after pinch: ${JSON.stringify(p2)}`,
      );
      expect(z3.zoom === z2.zoom && z3.scrollTop > top0, 'a plain wheel scrolls without zooming');
      expect(
        wheelLog.filter((w) => w.startsWith('true')).every((w) => w === 'true:true'),
        'every Ctrl+wheel was claimed',
      );
      expect(wheelLog.at(-1) === 'false:false', 'the plain wheel was left to the browser');
      expect(z3.innerWidth === z0.innerWidth && z3.dpr === z0.dpr, 'browser zoom unchanged');
      const px = (f) => Math.round(f * 10000) / 10000;
      return {
        wheel: [z0.zoom, z1.zoom],
        pinch: z2.zoom,
        driftFractionOfPage: {
          wheel: [px(p1.fx - p0.fx), px(p1.fy - p0.fy)],
          pinch: [px(p2.fx - p0.fx), px(p2.fy - p0.fy)],
        },
        plainWheelScrolledPx: z3.scrollTop - top0,
      };
    });

    // ---------- page field, buttons, scrolling keys ----------
    await check('page field, previous and next', async () => {
      await goToPage(reader, 3);
      await sleep(500);
      const at3 = await state(reader);
      await clickTitle(reader, 'Previous page');
      await sleep(400);
      const at2 = await state(reader);
      await clickTitle(reader, 'Next page');
      await sleep(400);
      const back3 = await state(reader);
      const nextDisabled = await reader.evaluate(
        `document.querySelector('.rd-toolbar button[title="Next page"]').disabled`,
      );
      await goToPage(reader, 99);
      await sleep(300);
      const clamped = await state(reader);
      await goToPage(reader, 1);
      await sleep(400);
      const at1 = await state(reader);
      const prevDisabled = await reader.evaluate(
        `document.querySelector('.rd-toolbar button[title="Previous page"]').disabled`,
      );
      expect(
        at3.page === '3' && at3.active === 'rd-viewer',
        'Enter goes to page 3 and returns focus to the document',
      );
      expect(at2.page === '2' && back3.page === '3', 'previous and next move one page');
      expect(
        nextDisabled === true && prevDisabled === true,
        'next is disabled on the last page, previous on the first',
      );
      expect(clamped.page === '3', 'a page beyond the end is clamped');
      expect(at1.page === '1' && at1.scrollTop < 20, 'page 1 again');
      return {
        at3: at3.page,
        at2: at2.page,
        clamped: clamped.page,
        field: at3.page + ' ' + at3.total,
      };
    });

    await check('native scrolling keys work, also right after a toolbar click', async () => {
      const s0 = await state(reader);
      await reader.key('PageDown', { code: 'PageDown', keyCode: 34 });
      await sleep(400);
      const s1 = await state(reader);
      await clickTitle(reader, 'Zoom in'); // a mouse click on the toolbar
      await sleep(300);
      const focusAfterClick = (await state(reader)).active;
      await reader.key('ArrowDown', { code: 'ArrowDown', keyCode: 40 });
      await reader.key('ArrowDown', { code: 'ArrowDown', keyCode: 40 });
      await sleep(400);
      const s2 = await state(reader);
      await reader.key('End', { code: 'End', keyCode: 35 });
      await sleep(500);
      const s3 = await state(reader);
      await reader.key('Home', { code: 'Home', keyCode: 36 });
      await sleep(500);
      const s4 = await state(reader);
      await menuChoose(reader, 'Zoom', 'Automatic');
      expect(s1.scrollTop > s0.scrollTop + 200, 'PageDown scrolls a screenful');
      expect(focusAfterClick === 'rd-viewer', 'a toolbar click leaves focus in the document');
      expect(s3.page === '3' && s4.scrollTop === 0, 'End and Home reach both ends');
      return {
        pageDownPx: s1.scrollTop - s0.scrollTop,
        focusAfterToolbarClick: focusAfterClick,
        endPage: s3.page,
        arrowScrolled: s2.scrollTop,
      };
    });

    // ---------- links ----------
    await check(
      'internal link navigates in the document, external link opens a new tab safely',
      async () => {
        await sleep(800); // the zoom change just before this redraws the page and its link layer
        await reader.waitFor(
          `${rendered(1)} && document.querySelectorAll('.pdfViewer .page[data-page-number="1"] .annotationLayer a').length >= 2`,
          { label: 'link annotations' },
        );
        const links = await reader.evaluate(
          `[...document.querySelectorAll('.pdfViewer .page[data-page-number="1"] .annotationLayer a')].map((a) => ({ href: a.getAttribute('href').slice(0, 40), target: a.target, rel: a.rel }))`,
        );
        const external = links.find((l) => /^https:/.test(l.href));
        const internal = links.find((l) => !/^https:/.test(l.href));
        const r = await reader.evaluate(
          `(() => { const a = [...document.querySelectorAll('.pdfViewer .page[data-page-number="1"] .annotationLayer a')].find((a) => !/^https:/.test(a.getAttribute('href'))); const b = a.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`,
        );
        const urlBefore = await reader.evaluate('location.href');
        await reader.clickAt(r.x, r.y);
        await sleep(600);
        const s = await state(reader);
        const urlAfter = await reader.evaluate('location.href');
        await goToPage(reader, 1);
        await sleep(300);
        const forms = await reader.evaluate(
          `document.querySelectorAll('.annotationLayer input, .annotationLayer textarea, .annotationLayer select, .annotationEditorLayer').length`,
        );
        expect(external && external.href === 'https://example.com/', 'external link keeps its URL');
        expect(external.target === '_blank', 'external link opens a new tab');
        expect(
          external.rel.split(' ').sort().join(' ') === 'noopener noreferrer',
          'rel is noopener noreferrer: ' + external.rel,
        );
        expect(s.page === '3', 'the internal link went to page 3');
        expect(urlAfter === urlBefore, 'the tab did not navigate');
        expect(forms === 0, 'no form fields and no annotation editor layer');
        return {
          external,
          internalTarget: internal.target || '(same tab)',
          pageAfterClick: s.page,
        };
      },
    );

    // ---------- two-page layouts ----------
    await check('view menu: single, two pages, two pages with cover alone', async () => {
      await menuChoose(reader, 'Page layout', 'Two pages');
      await sleep(600);
      const double = await state(reader);
      await reader.screenshot(resolve(shots, '13-two-pages.png'));
      await menuChoose(reader, 'Page layout', 'Two pages with cover alone');
      await sleep(600);
      const cover = await state(reader);
      const coverSecond = await reader.evaluate(
        `document.querySelectorAll('.pdfViewer .spread')[1]?.childElementCount ?? 0`,
      );
      await menuChoose(reader, 'Page layout', 'Single page');
      await sleep(600);
      const single = await state(reader);
      expect(double.spreads === 2 && double.firstSpreadPages === 2, 'two pages: 1-2 then 3');
      expect(
        cover.spreads === 2 && cover.firstSpreadPages === 1 && coverSecond === 2,
        'cover alone: 1 then 2-3',
      );
      expect(single.spreads === 0, 'single page has no spreads');
      return {
        twoPages: 'spreads of ' + [double.firstSpreadPages, 1].join(' and '),
        coverAlone: 'spreads of ' + [cover.firstSpreadPages, coverSecond].join(' and '),
      };
    });

    // ---------- theme ----------
    await check('theme toggle: pages and chrome switch, selection stays visible', async () => {
      const seen = [];
      const snap = async (label) => {
        const s = await reader.evaluate(`({
        theme: document.documentElement.dataset.theme,
        title: [...document.querySelectorAll('.rd-toolbar button')].find((b) => b.title.startsWith('Theme'))?.title,
        filter: getComputedStyle(document.querySelector('.pdfViewer .page canvas')).filter,
        toolbarBg: getComputedStyle(document.querySelector('.rd-toolbar')).backgroundColor,
        selectionBg: getComputedStyle(document.querySelector('.canvasWrapper .selection') ?? document.body).backgroundColor,
        scheme: getComputedStyle(document.documentElement).colorScheme,
      })`);
        const shot = await reader.screenshot(resolve(shots, `14-theme-${label}.png`));
        const paint = await pageRegion(reader, shot);
        seen.push({ label, ...s, pageMeanLum: paint.meanLum });
        return s;
      };
      const systemDark = await reader.evaluate(
        `matchMedia('(prefers-color-scheme: dark)').matches`,
      );
      await dragSelect(reader, 5);
      const a = await snap('1-system');
      await clickText(reader, '.rd-toolbar button', a.title);
      await sleep(400);
      const selectionKept = (await reader.evaluate(`getSelection().toString().length`)) > 0;
      const b = await snap('2-first-press');
      await clickText(reader, '.rd-toolbar button', b.title);
      await sleep(400);
      const c = await snap('3-second-press');
      await clickText(reader, '.rd-toolbar button', c.title);
      await sleep(400);
      const d = await snap('4-third-press');
      const stored = await worker.evaluate(
        `chrome.storage.local.get('settings').then((r) => r.settings?.readerTheme ?? null)`,
      );
      expect(a.title === 'Theme: follows system', 'starts following the system');
      expect(b.theme !== a.theme, 'first press flips the theme');
      expect(
        c.theme === a.theme && d.theme === a.theme && d.title === 'Theme: follows system',
        'second press pins the OS theme, third follows the system again',
      );
      const dark = seen.find((x) => x.theme === 'dark');
      const light = seen.find((x) => x.theme === 'light');
      expect(
        /invert/.test(dark.filter) && /hue-rotate/.test(dark.filter),
        'dark pages use invert plus hue rotation: ' + dark.filter,
      );
      expect(light.filter === 'none', 'light pages are unfiltered');
      expect(
        dark.pageMeanLum < 80 && light.pageMeanLum > 180,
        'pages are dark in dark, light in light: ' + dark.pageMeanLum + ' / ' + light.pageMeanLum,
      );
      expect(dark.toolbarBg !== light.toolbarBg, 'the reader chrome switches too');
      expect(dark.selectionBg !== light.selectionBg, 'the selection colour is tuned per theme');
      expect(selectionKept, 'the toolbar click kept the text selection');
      expect(
        stored === 'system',
        'after three presses the stored theme is system again: ' + stored,
      );
      return {
        systemDark,
        states: seen.map(
          (x) => `${x.title} -> ${x.theme}, page luminance ${x.pageMeanLum}, filter ${x.filter}`,
        ),
      };
    });

    await check("'system' follows prefers-color-scheme live", async () => {
      const before = (await state(reader)).theme;
      await reader.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: before === 'dark' ? 'light' : 'dark' }],
      });
      await sleep(400);
      const flipped = (await state(reader)).theme;
      await reader.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: before }],
      });
      await sleep(400);
      const back = (await state(reader)).theme;
      await reader.send('Emulation.setEmulatedMedia', { features: [] });
      expect(
        flipped !== before && back === before,
        'the theme follows the OS setting without a reload',
      );
      return { before, afterOsSwitch: flipped, afterOsSwitchBack: back };
    });

    // ---------- remembering ----------
    await check('reload with access still granted resumes at the same place', async () => {
      await menuChoose(reader, 'Zoom', '150%');
      await menuChoose(reader, 'Page layout', 'Two pages with cover alone');
      await sleep(400);
      await reader.evaluate(`document.querySelector('.rd-viewer').scrollTo(37, 1480)`);
      await sleep(1200); // debounce (400 ms) plus the write
      const before = await state(reader);
      const records = await reader.evaluate(RECORDS);
      // A second reader tab opens the same file from Recent files: while it is open, Chrome
      // keeps read access to the file alive for the extension.
      const holder = await openTab('reader.html');
      await mounted(holder);
      await holder.waitFor(`document.querySelectorAll('.rd-recent').length === 1`, {
        label: 'recent listed in second tab',
      });
      await clickText(holder, '.rd-recent-open .rd-recent-name', 'text.pdf');
      await waitOpen(holder, 'text.pdf', { label: 'second tab opened the recent file' });
      await sleep(800);
      const second = await state(holder);
      const t0 = Date.now();
      await reader.reload(); // also brings this tab to the front: a hidden tab does not paint
      await mounted(reader);
      await reader.waitFor(`${named('text.pdf')} && ${anyRendered}`, {
        label: 'document reopened after reload',
      });
      report.timings.reloadResumeMs = Date.now() - t0;
      await sleep(900);
      const after = await state(reader);
      await holder.close();
      expect(
        records.length === 1 && records[0].handle === 'file:text.pdf',
        'the record keeps a file handle, not a copy',
      );
      expect(
        JSON.stringify(records[0].keys) ===
          JSON.stringify(['docId', 'handle', 'lastOpened', 'name', 'pageCount', 'size', 'view']),
        'record shape: ' + records[0].keys,
      );
      expect(
        second.page === before.page &&
          second.zoom === before.zoom &&
          near(second.scrollTop, before.scrollTop, 2),
        `the second tab opened at the remembered place: ${second.page} ${second.zoom} ${second.scrollTop},${second.scrollLeft} vs ${before.page} ${before.zoom} ${before.scrollTop},${before.scrollLeft}`,
      );
      expect(
        after.page === before.page && after.zoom === before.zoom,
        'same page and zoom: ' + after.page + ' ' + after.zoom,
      );
      expect(
        after.spreads === before.spreads && after.firstSpreadPages === 1,
        `same layout: spreads ${after.spreads} vs ${before.spreads}, first spread ${after.firstSpreadPages} vs ${before.firstSpreadPages}, stored ${JSON.stringify(records[0].view)}`,
      );
      expect(
        near(after.scrollTop, before.scrollTop, 2) && near(after.scrollLeft, before.scrollLeft, 2),
        `same position: ${after.scrollTop},${after.scrollLeft} vs ${before.scrollTop},${before.scrollLeft}`,
      );
      expect(after.hash === before.hash && after.empty === false, 'same docId, no empty state');
      return {
        before: {
          page: before.page,
          zoom: before.zoom,
          top: before.scrollTop,
          left: before.scrollLeft,
        },
        afterReload: {
          page: after.page,
          zoom: after.zoom,
          top: after.scrollTop,
          left: after.scrollLeft,
        },
        secondTab: { page: second.page, zoom: second.zoom, top: second.scrollTop },
        storedView: records[0].view,
        recordKeys: records[0].keys,
      };
    });

    await check(
      'reload without access shows the empty state with that document first in recents',
      async () => {
        // A second, more recent document, so "first" is not just "most recent".
        const other = await openTab('reader.html');
        await mounted(other);
        await openByDrop(other, resolve(fixtures, 'mixed-sizes.pdf'));
        await sleep(700);
        await other.close();
        await reader.front();
        await sleep(300);
        const hashBefore = (await state(reader)).hash;
        await reader.reload();
        await mounted(reader);
        await reader.waitFor(
          `!!document.querySelector('.rd-empty') && document.querySelectorAll('.rd-recent').length === 2`,
          { label: 'empty state with recents' },
        );
        const s = await state(reader);
        const records = await reader.evaluate(RECORDS);
        await reader.screenshot(resolve(shots, '15-reload-without-access.png'));
        const fresh = await openTab('reader.html');
        await mounted(fresh);
        await fresh.waitFor(`document.querySelectorAll('.rd-recent').length === 2`, {
          label: 'recents in a fresh tab',
        });
        const freshOrder = (await state(fresh)).recents;
        await fresh.close();
        expect(
          records.find((r) => r.name === 'text.pdf').permission === 'prompt',
          'Chrome no longer grants access after the reload',
        );
        expect(s.empty && s.name === '' && s.error === null, 'empty state, no error');
        expect(
          s.recents[0] === 'text.pdf' && s.recents[1] === 'mixed-sizes.pdf',
          "the tab's document is first: " + s.recents,
        );
        expect(
          freshOrder[0] === 'mixed-sizes.pdf',
          'a fresh tab lists by last opened: ' + freshOrder,
        );
        expect(s.hash === hashBefore, 'the tab still remembers its document');
        return {
          permissionAfterReload: 'prompt',
          recentsInReloadedTab: s.recents,
          recentsInFreshTab: freshOrder,
        };
      },
    );

    // ---------- errors ----------
    await check(
      'errors: not a PDF, damaged, password-protected; no crash, document stays',
      async () => {
        await reader.front();
        await openByDrop(reader, textPdf);
        const out = {};
        for (const [file, want] of [
          ['not-a-pdf.pdf', 'This file is not a PDF, or it is damaged.'],
          ['truncated.pdf', 'This file is not a PDF, or it is damaged.'],
          [
            'protected.pdf',
            'This PDF is password-protected. Protected files are not supported yet.',
          ],
        ]) {
          await reader.dropFiles([resolve(fixtures, file)]);
          await waitShowing(
            reader,
            `!!document.querySelector('.rd-error') && !document.querySelector('.rd-opening')`,
            { label: 'error for ' + file },
          );
          const s = await state(reader);
          out[file] = s.error;
          if (file === 'protected.pdf') await reader.screenshot(resolve(shots, '16-error.png'));
          expect(s.error === want, `${file}: "${s.error}"`);
          expect(s.name === 'text.pdf' && s.pages === 3, 'the open document is untouched');
          await clickText(reader, '.rd-error button', 'Dismiss');
          await reader.waitFor(`!document.querySelector('.rd-error')`, {
            label: 'error dismissed',
          });
        }
        // Still alive: a control works, and the failures left nothing in the recent files.
        const z0 = (await state(reader)).zoom;
        await clickTitle(reader, 'Zoom in');
        await reader.waitFor(
          `document.querySelector('.rd-zoom-value')?.textContent !== ${JSON.stringify(z0)}`,
          { label: 'another zoom value after Zoom in' },
        );
        const z1 = (await state(reader)).zoom;
        await menuChoose(reader, 'Zoom', 'Automatic');
        const names = (await reader.evaluate(RECORDS)).map((r) => r.name).sort();
        expect(z1 !== z0, 'the reader still responds');
        expect(
          JSON.stringify(names) === JSON.stringify(['mixed-sizes.pdf', 'text.pdf']),
          'failed files are not remembered: ' + names,
        );
        // The same errors from the empty state.
        const blank = await openTab('reader.html');
        await mounted(blank);
        await blank.dropFiles([resolve(fixtures, 'not-a-pdf.pdf')]);
        await blank.waitFor(
          `!!document.querySelector('.rd-error') && !document.querySelector('.rd-opening')`,
          { label: 'error in the empty state' },
        );
        const e = await state(blank);
        await blank.close();
        await reader.front();
        expect(
          e.empty && e.error === 'This file is not a PDF, or it is damaged.',
          'the empty state shows the message too',
        );
        return out;
      },
    );

    // ---------- mixed page sizes ----------
    const mixedPdf = resolve(fixtures, 'mixed-sizes.pdf');
    await check('mixed page sizes: position restored after reload', async () => {
      await reader.front();
      await openByDrop(reader, mixedPdf);
      await menuChoose(reader, 'Zoom', '125%');
      await goToPage(reader, 6);
      await sleep(400);
      await reader.evaluate(`document.querySelector('.rd-viewer').scrollBy(0, 230)`);
      await sleep(1200);
      const before = await state(reader);
      const holder = await openTab('reader.html');
      await mounted(holder);
      await holder.waitFor(`document.querySelectorAll('.rd-recent').length === 2`, {
        label: 'recents in holder',
      });
      await clickText(holder, '.rd-recent-open .rd-recent-name', 'mixed-sizes.pdf');
      await waitOpen(holder, 'mixed-sizes.pdf', { label: 'holder opened mixed' });
      await reader.reload();
      await mounted(reader);
      await reader.waitFor(`${named('mixed-sizes.pdf')} && ${anyRendered}`, {
        label: 'mixed reopened',
      });
      await sleep(1500);
      const after = await state(reader);
      await holder.close();
      expect(after.page === before.page, 'same page: ' + after.page + ' vs ' + before.page);
      expect(
        near(after.scrollTop, before.scrollTop, 3),
        `same position: ${after.scrollTop} vs ${before.scrollTop}`,
      );
      return { page: [before.page, after.page], scrollTop: [before.scrollTop, after.scrollTop] };
    });

    // ---------- wasm decoders ----------
    report.wasmAllowedByCsp = await reader.evaluate(
      `WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => true, (e) => String(e))`,
    );
    for (const [label, file, wasm, fallback] of [
      ['JPEG 2000', 'perf_codecs_jpx.pdf', 'pdfjs/wasm/openjpeg.wasm', 'openjpeg_nowasm_fallback'],
      ['JBIG2', 'perf_codecs_jbig2.pdf', 'pdfjs/wasm/jbig2.wasm', 'jbig2_nowasm_fallback'],
    ]) {
      const sample = optional(file);
      if (!sample) {
        suite.skip(
          `${label} page renders through wasm`,
          `tests/chrome/samples/${file} is not there`,
        );
        continue;
      }
      await check(`${label} page renders through wasm`, async () => {
        await reader.front();
        const mark = chrome.requests.length;
        const ms = await openByDrop(reader, sample, { timeout: 90000 });
        await sleep(400);
        const shot = await reader.screenshot(resolve(shots, `17-${file.replace('.pdf', '')}.png`));
        const paint = await pageRegion(reader, shot);
        const since = chrome.requests.slice(mark).map((r) => r.url.replace(EXT, ''));
        expect(report.wasmAllowedByCsp === true, 'the page CSP allows WebAssembly');
        expect(
          since.some((r) => r === wasm),
          `${wasm} was loaded: ${since.join(', ')}`,
        );
        expect(
          !since.some((r) => r.includes(fallback)),
          'the JavaScript fallback decoder was not used',
        );
        expect(
          paint.inkPct > 3 || paint.colouredPct > 20,
          `the page shows an image: ink ${paint.inkPct}%, coloured ${paint.colouredPct}%`,
        );
        report.timings[`open_${label.replace(/\s/g, '')}_Ms`] = ms;
        return { dropToPaintedMs: ms, paint, requestsWhileOpening: since };
      });
    }

    // ---------- character maps ----------
    await check('character maps load from the extension itself (CJK text)', async () => {
      await reader.front();
      const mark = chrome.requests.length;
      await openByDrop(reader, resolve(fixtures, 'cjk.pdf'));
      await sleep(500);
      const text = await reader.evaluate(
        `[...document.querySelectorAll('.textLayer span')].map((s) => s.textContent).join('')`,
      );
      const since = chrome.requests.slice(mark).map((r) => r.url.replace(EXT, ''));
      expect(
        since.includes('pdfjs/cmaps/UniJIS-UCS2-H.bcmap'),
        'the character map came from the bundle: ' + since.join(', '),
      );
      expect(text === '日本語のテスト', 'the text layer has the decoded text: ' + text);
      return { text, bundledFilesFetched: since.filter((r) => r.startsWith('pdfjs/')) };
    });

    // ---------- large documents ----------
    const largeDocuments = [['600 pages (generated)', bigPdf, 555]];
    const spec = optional('spec-756.pdf');
    if (spec) largeDocuments.push(['756 pages (PDF 32000-1 specification, 22 MB)', spec, 700]);
    else
      suite.skip(
        'large document: 756 pages (PDF 32000-1 specification)',
        'tests/chrome/samples/spec-756.pdf is not there',
      );
    // The last large document stays open in the first tab; later checks reopen it elsewhere.
    const lastLarge = basename(largeDocuments.at(-1)[1]);
    const lastLargePages = Number(/\d+/.exec(largeDocuments.at(-1)[0])[0]);
    for (const [label, file, late] of largeDocuments) {
      await check(`large document: ${label}`, async () => {
        await reader.front();
        // Measure how long the page stops responding while the file opens.
        await reader.evaluate(
          `(() => { window.__lag = 0; let last = performance.now(); clearInterval(window.__lagTimer); window.__lagTimer = setInterval(() => { const now = performance.now(); window.__lag = Math.max(window.__lag, now - last - 25); last = now; }, 25); })()`,
        );
        const openMs = await openByDrop(reader, file, { timeout: 120000 });
        const s = await state(reader);
        const t0 = Date.now();
        await goToPage(reader, late);
        await reader.waitFor(rendered(late), {
          timeout: 60000,
          interval: 20,
          label: 'late page painted',
        });
        const jumpMs = Date.now() - t0;
        await sleep(500);
        const after = await state(reader);
        // Scroll hard through the document and see that only a few canvases exist.
        for (let i = 0; i < 20; i++) await reader.wheel(700, 500, -3000, 0);
        await sleep(1500);
        const scrolled = await state(reader);
        const lag = Math.round(await reader.evaluate('window.__lag'));
        await reader.evaluate('clearInterval(window.__lagTimer)');
        await reader.screenshot(resolve(shots, `18-large-${late}.png`));
        expect(
          s.pages === Number(/\d+/.exec(label)[0]),
          'every page has a placeholder: ' + s.pages,
        );
        expect(after.page === String(late), 'jumped to page ' + late);
        expect(
          openMs < 15000 && jumpMs < 5000,
          `opens and jumps quickly: ${openMs} ms, ${jumpMs} ms`,
        );
        expect(
          scrolled.canvases <= 30,
          'pages are virtualized: ' + scrolled.canvases + ' canvases',
        );
        expect(lag < 1500, 'the page stays responsive: longest stall ' + lag + ' ms');
        return {
          pages: s.pages,
          dropToFirstPagePaintedMs: openMs,
          jumpToPage: late,
          jumpToPaintedMs: jumpMs,
          longestMainThreadStallMs: lag,
          canvasesAfterScrolling: scrolled.canvases,
          pageAfterScrolling: scrolled.page,
        };
      });
    }

    // ---------- recent files ----------
    await check('recent files: name, page reached, time; one click reopens', async () => {
      await sleep(900);
      const second = await openTab('reader.html');
      await mounted(second);
      await second.waitFor(`document.querySelectorAll('.rd-recent').length >= 4`, {
        label: 'recents listed',
      });
      const list = await second.evaluate(
        `[...document.querySelectorAll('.rd-recent')].map((li) => li.querySelector('.rd-recent-name').textContent + ' | ' + li.querySelector('.rd-recent-meta').textContent)`,
      );
      await second.screenshot(resolve(shots, '19-recents.png'));
      // The first tab still shows that document, so access to it is alive: one click reopens.
      await clickText(second, '.rd-recent-open .rd-recent-name', lastLarge);
      await waitOpen(second, lastLarge, { timeout: 20000, label: 'recent reopened' });
      await sleep(800);
      const s = await state(second);
      const first = await state(reader);
      await second.close();
      await reader.front();
      expect(
        list[0].startsWith(lastLarge + ' | p. ') &&
          list[0].endsWith(` of ${lastLargePages} · just now`),
        'most recent first with page reached: ' + list[0],
      );
      expect(
        list.some((l) => /^mixed-sizes\.pdf \| p\. 6 of 8 · /.test(l)),
        'mixed-sizes shows p. 6 of 8: ' + list.find((l) => l.startsWith('mixed-sizes.pdf')),
      );
      expect(
        list.every((l) => / · (just now|\d+m ago)$/.test(l)),
        'each entry shows a relative time',
      );
      expect(
        s.page === first.page,
        'reopened on the page the other tab reached: ' + s.page + ' vs ' + first.page,
      );
      return { list };
    });

    await check('file moved or deleted: plain message, offer to remove from recents', async () => {
      const movable = resolve(temp, 'will-move.pdf');
      // Its own bytes, so it is its own document.
      const bytes = readFileSync(resolve(fixtures, 'text.pdf'));
      writeFileSync(movable, Buffer.concat([bytes, Buffer.from('\n% a different file\n')]));
      const tab = await openTab('reader.html');
      await mounted(tab);
      await openByDrop(tab, movable);
      await goToPage(tab, 2);
      await sleep(1000);
      // A second tab keeps access alive, so only the missing file stands in the way.
      const holder = await openTab('reader.html');
      await mounted(holder);
      await holder.waitFor(`document.querySelectorAll('.rd-recent').length >= 1`, {
        label: 'recents in holder',
      });
      await clickText(holder, '.rd-recent-open .rd-recent-name', 'will-move.pdf');
      await waitOpen(holder, 'will-move.pdf', { label: 'holder opened the file' });
      unlinkSync(movable);
      await tab.reload();
      await mounted(tab);
      await tab.waitFor(
        `!!document.querySelector('.rd-empty') && document.querySelectorAll('.rd-recent').length > 0`,
        { label: 'empty state after reload without the file' },
      );
      const afterReload = await state(tab);
      await clickText(tab, '.rd-recent-open .rd-recent-name', 'will-move.pdf');
      await tab.waitFor(`!!document.querySelector('.rd-error')`, { label: 'missing-file error' });
      const s = await state(tab);
      const buttons = await tab.evaluate(
        `[...document.querySelectorAll('.rd-error button')].map((b) => b.textContent.trim() || b.title)`,
      );
      await tab.screenshot(resolve(shots, '20-missing-file.png'));
      await clickText(tab, '.rd-error button', 'Remove from recent files');
      await tab.waitFor(`!document.querySelector('.rd-error')`, {
        label: 'error gone after removal',
      });
      await sleep(300);
      const names = (await state(tab)).recents;
      const stillOpenElsewhere = (await state(holder)).name;
      await holder.close();
      await tab.close();
      expect(
        afterReload.recents[0] === 'will-move.pdf' && afterReload.error === null,
        'reload: empty state, that document first, no error yet',
      );
      expect(
        s.error === 'This file has been moved, renamed or deleted.',
        'plain message: ' + s.error,
      );
      expect(buttons.includes('Remove from recent files'), 'offers removal: ' + buttons);
      expect(
        !names.includes('will-move.pdf') && names.length === afterReload.recents.length - 1,
        'removed from recents',
      );
      expect(
        stillOpenElsewhere === 'will-move.pdf',
        'the other tab kept showing its copy in memory',
      );
      return {
        firstAfterReload: afterReload.recents[0],
        error: s.error,
        buttons,
        recentsAfterRemoval: names,
      };
    });

    await check(
      'file in the system temp folder: opens by drop; a handle Chrome will not read is not kept',
      async () => {
        const guarded = resolve(protectedDir, 'in-temp-folder.pdf');
        const bytes = readFileSync(resolve(fixtures, 'text.pdf'));
        writeFileSync(
          guarded,
          Buffer.concat([bytes, Buffer.from('\n% a copy in the temp folder\n')]),
        );
        const tab = await openTab('reader.html');
        await mounted(tab);
        await tab.evaluate(
          `(window.__handleRead = 'pending', window.addEventListener('drop', (e) => { const item = [...e.dataTransfer.items].find((i) => i.kind === 'file'); item.getAsFileSystemHandle().then((h) => h.getFile()).then(() => { window.__handleRead = 'readable'; }, (err) => { window.__handleRead = err.name; }); }, { once: true, capture: true }), true)`,
        );
        await openByDrop(tab, guarded);
        await sleep(900);
        const record = (await tab.evaluate(RECORDS)).find((r) => r.name === 'in-temp-folder.pdf');
        const handleRead = await tab.evaluate('window.__handleRead');
        const s = await state(tab);
        await tab.close();
        await reader.front();
        rmSync(protectedDir, { recursive: true, force: true });
        expect(s.name === 'in-temp-folder.pdf' && s.pages === 3, 'the dropped file opens');
        // On Windows the temp folder is under AppData and Chrome answers SecurityError. Elsewhere
        // Chrome may allow it. Either way the record keeps a handle only if it can be read.
        expect(
          record && (handleRead === 'readable') === (record.handle !== null),
          `a handle is kept exactly when Chrome reads through it: ${handleRead}, stored ${record?.handle}`,
        );
        return {
          chromeOnHandleRead: handleRead,
          storedHandle: record.handle,
          recordKeys: record.keys,
        };
      },
    );

    await check('recent files: remove one, clear all', async () => {
      const tab = await openTab('reader.html');
      await mounted(tab);
      await tab.waitFor(`document.querySelectorAll('.rd-recent').length >= 5`, {
        label: 'recents listed',
      });
      const before = (await state(tab)).recents;
      await tab.click('.rd-recent:nth-child(2) .rd-recent-remove');
      await tab.waitFor(`document.querySelectorAll('.rd-recent').length === ${before.length - 1}`, {
        label: 'one removed',
      });
      const afterRemove = (await state(tab)).recents;
      await clickText(tab, '.rd-recents-footer button', 'Clear recent files');
      await tab.waitFor(`document.querySelectorAll('.rd-recent').length === 0`, {
        label: 'all cleared',
      });
      const stored = (await tab.evaluate(RECORDS)).length;
      const samplesStillOnDisk = existsSync(bigPdf);
      await tab.close();
      expect(
        !afterRemove.includes(before[1]) && afterRemove.length === before.length - 1,
        'the removed entry is gone',
      );
      expect(stored === 0, 'the store is empty after Clear');
      expect(samplesStillOnDisk, 'clearing recents deletes no file');
      return { before, afterRemove, storedAfterClear: stored };
    });

    // ---------- ways in ----------
    await check(
      'options page: Open PDF reader button; hint disappears once a key is stored',
      async () => {
        const options = await openTab('options.html');
        await options.waitFor(
          `[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Open PDF reader')`,
          { label: 'options mounted' },
        );
        const n0 = await targets('reader.html');
        const clicked = Date.now();
        await clickText(options, 'button', 'Open PDF reader');
        await waitTargets('reader.html', n0 + 1, 'a reader tab opened by the options page');
        await noSoonerThan(clicked, 900);
        const n1 = await targets('reader.html');
        await options.evaluate(
          `chrome.storage.local.get('settings').then((r) => chrome.storage.local.set({ settings: { ...r.settings, apiKey: 'sk-ant-not-a-real-key' } }))`,
        );
        await options.evaluate(
          `document.querySelector('.history-section:last-of-type')?.scrollIntoView()`,
        );
        await options.screenshot(resolve(shots, '21-options.png'));
        await options.close();
        const tab = await openTab('reader.html');
        await mounted(tab);
        await tab.waitFor(`!!document.querySelector('.rd-empty')`, { label: 'empty state' });
        await sleep(500);
        const hint = await tab.evaluate(
          `document.querySelector('.rd-key-hint')?.textContent ?? null`,
        );
        const leaked = await tab.evaluate(`document.documentElement.outerHTML.includes('sk-ant')`);
        await tab.close();
        expect(n1 === n0 + 1, 'the button opened one reader tab');
        expect(hint === null, 'no API key hint once a key is stored');
        expect(leaked === false, 'the key is nowhere in the reader page');
        return { readerTabs: [n0, n1], hintWithKey: hint };
      },
    );

    await check('reader toolbar: Settings opens the options page', async () => {
      await reader.front();
      const o0 = await targets('options.html');
      const clicked = Date.now();
      await clickTitle(reader, 'Settings');
      await waitTargets('options.html', o0 + 1, 'an options tab opened by Settings');
      await noSoonerThan(clicked, 900);
      const o1 = await targets('options.html');
      expect(o1 === o0 + 1, 'one options tab opened');
      return { optionsTabs: [o0, o1] };
    });

    await check('toolbar icon on a non-claude.ai tab opens the reader in a new tab', async () => {
      const tabCount = () => worker.evaluate(`chrome.tabs.query({}).then((tabs) => tabs.length)`);
      const tabsBefore = await tabCount();
      const plain = await chrome.send('Target.createTarget', { url: 'about:blank' });
      try {
        // The click goes to the last tab the extension knows of: that must be the new one.
        await waitUntil(async () => (await tabCount()) === tabsBefore + 1, {
          label: 'the blank tab among the tabs the extension sees',
          timeout: 30000,
        });
        const n0 = await targets('reader.html');
        const o0 = await targets('options.html');
        const clicked = Date.now();
        const dispatched = await worker.evaluate(`(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs[tabs.length - 1];
      if (typeof chrome.action.onClicked.dispatch !== 'function') return 'no dispatch';
      chrome.action.onClicked.dispatch(tab);
      return 'dispatched for tab ' + tab.id;
    })()`);
        expect(/^dispatched/.test(dispatched), 'the click could be simulated: ' + dispatched);
        // The worker first asks the tab for its history, finds nobody there, then opens the
        // reader: beside a busy processor that took longer than the 1.2 s this used to sleep.
        await waitTargets('reader.html', n0 + 1, 'a reader tab opened by the toolbar icon');
        await noSoonerThan(clicked, 1200);
        const n1 = await targets('reader.html');
        const o1 = await targets('options.html');
        expect(n1 === n0 + 1, 'one reader tab opened: ' + n0 + ' to ' + n1);
        expect(o1 === o0, 'the options page did not open');
        return { dispatched, readerTabs: [n0, n1] };
      } finally {
        await chrome.send('Target.closeTarget', { targetId: plain.targetId }).catch(() => {});
      }
    });

    // The content script on its real origin, without the network: every request to claude.ai
    // is answered by this script.
    const fakeHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Fake chat</title><style>body{font:16px/1.6 system-ui;margin:40px;max-width:900px}</style></head><body><article><p id="text">Supercalifragilistic expialidocious antidisestablishmentarianism and a rather long highlighted phrase for the header. ${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(12)}</p></article></body></html>`;
    await check('claude.ai popover header: PDF reader button at 440px', async () => {
      const site = await chrome.openFakeSite(
        'https://claude.ai/chat/11111111-2222-3333-4444-555555555555',
        'https://claude.ai/*',
        fakeHtml,
      );
      track(site);
      await site.waitFor(`!!document.querySelector('subthread-ui')`, {
        label: 'content script mounted',
        timeout: 60000,
      });
      // The UI takes a selection once its listeners are attached: a frame after it mounted.
      await framePainted(site, 'a frame after the content script mounted');
      const r = await site.rect('#text');
      // Select about 70 characters on the first line: longer than the header shows.
      await site.mouse('mousePressed', r.x + 2, r.y + 12);
      for (let i = 1; i <= 8; i++)
        await site.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: r.x + 2 + 70 * i,
          y: r.y + 12,
          button: 'left',
          buttons: 1,
        });
      await site.mouse('mouseReleased', r.x + 562, r.y + 12);
      const shadow = `document.querySelector('subthread-ui').shadowRoot`;
      await site.waitFor(`!!${shadow}.querySelector('.st-toolbar')`, {
        label: 'selection toolbar',
      });
      const ask = await site.evaluate(
        `(() => { const b = [...${shadow}.querySelectorAll('.st-toolbar button')].find((b) => b.textContent === 'Ask'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      await site.clickAt(ask.x, ask.y);
      await site.waitFor(`!!${shadow}.querySelector('.st-popover')`, { label: 'popover' });
      // Measured once the popover has been laid out and painted.
      await framePainted(site, 'a frame after the popover opened');
      const m = await site.evaluate(`(() => {
      const root = ${shadow};
      const pop = root.querySelector('.st-popover').getBoundingClientRect();
      const header = root.querySelector('.st-header');
      const hb = header.getBoundingClientRect();
      const title = root.querySelector('.st-highlight');
      const buttons = [...header.querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); return { title: b.title, left: Math.round(r.left - hb.left), right: Math.round(r.right - hb.left), w: Math.round(r.width), h: Math.round(r.height) }; });
      return { popoverWidth: Math.round(pop.width), headerHeight: Math.round(hb.height), headerOverflows: header.scrollWidth > header.clientWidth, titleWidth: Math.round(title.getBoundingClientRect().width), titleChars: title.textContent.length, titleClipped: title.scrollWidth > title.clientWidth, buttons };
    })()`);
      await site.screenshot(resolve(shots, '22-popover-header.png'));
      const n0 = await targets('reader.html');
      const btn = await site.evaluate(
        `(() => { const r = ${shadow}.querySelector('.st-header .st-reader').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      const pressed = Date.now();
      await site.clickAt(btn.x, btn.y);
      await waitTargets('reader.html', n0 + 1, 'a reader tab opened by the PDF reader button');
      await noSoonerThan(pressed, 1000);
      const n1 = await targets('reader.html');
      // The toolbar icon on this tab: history here, no new reader tab. The reader tab that just
      // opened took the foreground, so make the chat tab the active one again first.
      await site.front();
      await site.key('Escape', { code: 'Escape', keyCode: 27 });
      await site.waitFor(`!${shadow}.querySelector('.st-popover')`, {
        label: 'the Ask popover closed by Escape',
      });
      const iconClicked = Date.now();
      const dispatched = await worker.evaluate(
        `(async () => { const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); chrome.action.onClicked.dispatch(tab); return tab.id; })()`,
      );
      await site.waitFor(
        `${shadow}.querySelector('.st-popover .st-highlight')?.textContent === 'History'`,
        { label: 'the history popover opened by the toolbar icon', timeout: 30000 },
      );
      await noSoonerThan(iconClicked, 1000);
      const n2 = await targets('reader.html');
      const history = await site.evaluate(
        `${shadow}.querySelector('.st-popover .st-highlight')?.textContent ?? null`,
      );
      await site.close();
      const noOverlap = m.buttons.every((b, i) => i === 0 || b.left >= m.buttons[i - 1].right);
      expect(m.popoverWidth === 440, 'the popover is 440px wide: ' + m.popoverWidth);
      expect(
        JSON.stringify(m.buttons.map((b) => b.title)) ===
          JSON.stringify(['History', 'PDF reader', 'Settings', 'Close']),
        'one new button: ' + m.buttons.map((b) => b.title),
      );
      expect(
        !m.headerOverflows && noOverlap && m.headerHeight < 44,
        'the header stays on one line with nothing overlapping',
      );
      expect(n1 === n0 + 1, 'the button opened the reader in a new tab');
      expect(
        n2 === n1 && history === 'History',
        'the toolbar icon on claude.ai opens history, not the reader: ' + history,
      );
      return { ...m, readerTabs: [n0, n1, n2], iconOnClaudeTab: history, tabId: dispatched };
    });

    // ---------- network ----------
    await check('network: every request of the extension stays on its own origin', async () => {
      // The fake claude.ai tab is the test's own navigation, answered locally; it is listed
      // apart and is not a request made by the extension.
      const all = ownRequests().filter((r) => r.target !== 'site');
      const site = ownRequests()
        .filter((r) => r.target === 'site')
        .map((r) => r.url);
      report.fakeSiteRequests = site;
      const foreign = all.filter((r) => !r.url.startsWith(EXT));
      const byTarget = {};
      for (const r of all) byTarget[r.target] = (byTarget[r.target] ?? 0) + 1;
      const kinds = {};
      for (const r of all) {
        const path = r.url.replace(EXT, '');
        const kind = path.startsWith('pdfjs/')
          ? path.split('/').slice(0, 2).join('/') + '/*'
          : path.replace(/-[A-Za-z0-9_-]{8}\./, '-[hash].');
        kinds[kind] = (kinds[kind] ?? 0) + 1;
      }
      report.network = {
        requests: all.length,
        foreign: foreign.map((r) => r.target + ' ' + r.url),
        byTarget,
        byFile: kinds,
        attachedTargets: [...chrome.sessions.values()].reduce(
          (acc, s) => ((acc[s.type] = (acc[s.type] ?? 0) + 1), acc),
          {},
        ),
      };
      expect(
        all.some((r) => r.url.includes('/pdfjs/cmaps/')),
        'fetches made by the pdf.js worker are being observed',
      );
      expect(
        foreign.length === 0,
        'no request left the extension origin: ' + foreign.map((r) => r.url).join(', '),
      );
      return { requests: all.length, toOtherOrigins: foreign.length };
    });
  } catch (error) {
    report.fatal = String(error?.stack ?? error);
  }

  report.logs = chrome.logs.slice(-40);
  await chrome.close();
  return suite;
}
