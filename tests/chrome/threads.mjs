// Real-Chrome checks for saved side questions in the PDF reader (Phase 8b): a thread is stored
// as a reference to a place in the document, listed in the popover's history, reopened with its
// context built again from the open PDF, and kept when the document leaves the recent files.
// The Anthropic API is answered by this script.
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { launch } from './cdp.mjs';
import {
  createSuite,
  expect,
  extDir,
  findChrome,
  fixtures,
  freshDir,
  near,
  shots,
  sleep,
} from './harness.mjs';
import { clickText, goToPage, mounted, openByDrop, rendered } from './reader-page.mjs';
import { ANSWER, answerEvents, firstMessage, FOLLOW_UP, SHADOW, uiDriver } from './reader-ui.mjs';

const REGION_KEYS = 'createdAt,docId,exchanges,id,kind,mode,page,rects,updatedAt';

export async function run() {
  const suite = createSuite('threads');
  const report = suite.facts;
  mkdirSync(shots, { recursive: true });
  const scannedPdf = resolve(fixtures, 'scanned.pdf');

  const chrome = await launch({
    chromePath: findChrome(),
    extDir,
    profileDir: freshDir('profile-threads'),
  });
  report.browser = chrome.version;
  const EXT = `chrome-extension://${chrome.extensionId}/`;

  let reader = null;
  const check = async (title, fn) => {
    await suite.check(title, fn);
    await reader?.front().catch(() => {});
  };

  try {
    const worker = await chrome.attachServiceWorker();
    await worker.evaluate(
      `chrome.storage.local.set({ settings: { apiKey: 'sk-ant-not-a-real-key' } })`,
    );
    const calls = await chrome.interceptApi(worker, (call) => {
      const followUp = (call.body?.messages?.length ?? 1) > 1;
      return { events: answerEvents(followUp ? FOLLOW_UP : ANSWER, {}) };
    });

    reader = await chrome.openPage('reader.html');
    await mounted(reader);
    await reader.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    });
    const {
      shown,
      uiText,
      clickIn,
      viewer,
      tidy,
      select,
      answered,
      ask,
      storedThreads,
      decode,
      dragBox,
      regionMode,
      uiRect,
    } = uiDriver(reader, calls);

    const readerTabs = async () =>
      (await chrome.send('Target.getTargets')).targetInfos.filter(
        (t) => t.type === 'page' && t.url.startsWith(EXT + 'reader.html'),
      ).length;
    /** Click the extension's toolbar icon while `page` is the tab it is clicked on. */
    const clickIcon = async (page) => {
      const tabId = await page.evaluate(`chrome.tabs.getCurrent().then((tab) => tab.id)`);
      const result = await worker.evaluate(
        `chrome.tabs.get(${tabId}).then((tab) => { chrome.action.onClicked.dispatch(tab); return { url: tab.url ?? null }; })`,
      );
      await sleep(700);
      return result;
    };
    const historyRows = () =>
      reader.evaluate(`[...${SHADOW}.querySelectorAll('.st-history-item')].map((item) => ({
        tag: item.querySelector('.st-history-tag')?.textContent ?? null,
        title: item.querySelector('.st-history-highlight')?.textContent ?? '',
        snippet: item.querySelector('.st-history-snippet')?.textContent ?? '',
      }))`);
    const clickRow = async (containing) => {
      const at = await reader.evaluate(`(() => {
        const row = [...${SHADOW}.querySelectorAll('.st-history-row')].find((r) => r.textContent.includes(${JSON.stringify(containing)}));
        if (!row) return null;
        const b = row.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      })()`);
      if (!at) throw new Error('no history row with: ' + containing);
      await reader.clickAt(at.x, at.y);
    };
    /** What is drawn over one page, in client coordinates, plus where the page itself is. */
    const marksOn = (pageNumber) =>
      reader.evaluate(`(() => {
        const page = document.querySelector('.pdfViewer .page[data-page-number="${pageNumber}"]');
        if (!page) return null;
        const box = (e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom }; };
        const overlay = page.querySelector('.rd-marks');
        return {
          page: box(page),
          overlayEvents: overlay ? getComputedStyle(overlay).pointerEvents : null,
          tints: [...page.querySelectorAll('.rd-mark-tint')].map((e) => ({ ...box(e), id: e.dataset.mark, pending: e.dataset.pending === 'true', colour: getComputedStyle(e).backgroundColor })),
          outlines: [...page.querySelectorAll('.rd-mark-outline')].map((e) => ({ ...box(e), id: e.dataset.mark, pending: e.dataset.pending === 'true', colour: getComputedStyle(e).borderTopColor })),
          pins: [...page.querySelectorAll('.rd-mark-pin')].map((e) => ({ ...box(e), id: e.dataset.mark, title: e.title, column: e.style.getPropertyValue('--rd-pin-column'), events: getComputedStyle(e).pointerEvents })),
        };
      })()`);
    /** Where the text line that starts with `quote` is on screen. */
    const lineBox = (pageNumber, quote) =>
      reader.evaluate(`(() => {
        const start = ${JSON.stringify(quote.slice(0, 24))};
        const span = [...document.querySelectorAll('.pdfViewer .page[data-page-number="${pageNumber}"] .textLayer span')].find((s) => s.textContent.trim().startsWith(start));
        if (!span) return null;
        const b = span.getBoundingClientRect();
        return { x: b.left, y: b.top, w: b.width, h: b.height };
      })()`);
    /** What the page hands the mouse at a point: never one of our tints or outlines. */
    const hitAt = (x, y) =>
      reader.evaluate(
        `(() => { const e = document.elementFromPoint(${x}, ${y}); return { tag: e?.tagName ?? null, inMarks: !!e?.closest('.rd-marks'), layer: e?.closest('.textLayer, .annotationLayer, .canvasWrapper')?.className ?? null }; })()`,
      );
    /** Choose an item of a reader toolbar menu; the item may carry a check mark. */
    const menuChoose = async (menuTitle, item) => {
      await clickText(reader, '.rd-toolbar button', menuTitle);
      await reader.waitFor(`!!document.querySelector('.rd-menu-list')`, { label: 'menu open' });
      const at = await reader.evaluate(`(() => {
        const e = [...document.querySelectorAll('.rd-menu-item')].find((n) => n.textContent.includes(${JSON.stringify(item)}));
        if (!e) return null;
        const b = e.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2, checked: e.getAttribute('aria-checked') };
      })()`);
      if (!at) throw new Error(`no menu item "${item}"`);
      await reader.clickAt(at.x, at.y);
      await reader.waitFor(`!document.querySelector('.rd-menu-list')`, { label: 'menu closed' });
      await sleep(400);
      return at.checked;
    };
    const waitRows = (count) =>
      reader.waitFor(`${SHADOW}.querySelectorAll('.st-history-item').length === ${count}`, {
        label: `${count} history rows`,
        timeout: 5000,
      });
    /** Draw a region on the page that is on screen and press Explain. */
    const explainRegion = async (pageNumber) => {
      const page = await reader.rect(
        `.pdfViewer .page[data-page-number="${pageNumber}"] .canvasWrapper`,
      );
      const from = { x: page.x + 120, y: Math.max(page.y, 50) + 60 };
      const to = { x: from.x + 300, y: from.y + 160 };
      await clickText(reader, '.rd-toolbar button', 'Select region');
      const modeOn = await regionMode();
      await dragBox(from, to);
      try {
        await reader.waitFor(shown('.st-toolbar'), { label: 'toolbar after drag', timeout: 5000 });
      } catch (error) {
        const state = { modeOn, after: await regionMode(), from, to, page };
        throw new Error(error.message + ' | ' + JSON.stringify(state), { cause: error });
      }
      await clickIn('.st-toolbar button', 'Explain');
      await answered(1);
      return { from, to, call: calls.at(-1) };
    };

    let regionCall = null;
    let regionThread = null;

    // ---------- saving ----------
    await check('a region question on a scanned page is saved as a reference', async () => {
      await openByDrop(reader, scannedPdf);
      await goToPage(reader, 2);
      await reader.waitFor(rendered(2), { label: 'page 2 painted', timeout: 15000 });
      await sleep(500);
      const before = (await storedThreads()).length;
      const { call } = await explainRegion(2);
      regionCall = call;
      await sleep(300);
      const threads = await storedThreads();
      const thread = threads[0];
      regionThread = thread;
      const header = await reader.evaluate(
        `[...${SHADOW}.querySelectorAll('.st-header button')].map((b) => b.title)`,
      );
      expect(before === 0 && threads.length === 1, 'one thread saved: ' + threads.length);
      expect(
        Object.keys(thread).sort().join(',') === REGION_KEYS,
        'a region thread has no quote: ' + Object.keys(thread).sort(),
      );
      expect(
        thread.kind === 'region' && thread.page === 2 && thread.rects.length === 1,
        'kind, page and one rectangle',
      );
      expect(
        thread.rects[0].every((n) => typeof n === 'number') &&
          near(thread.rects[0][2] - thread.rects[0][0], 180, 3),
        'the rectangle is in PDF points (300 CSS px at 125% is 180 pt): ' + thread.rects[0],
      );
      expect(
        thread.exchanges.length === 1 && thread.exchanges[0].answer === ANSWER.join(''),
        'the exchange',
      );
      expect(
        JSON.stringify(thread).length < 600,
        'no image bytes: ' + JSON.stringify(thread).length,
      );
      expect(header.includes('History'), 'the popover has a History button: ' + header);
      // Saved: the region is marked on the page, no longer as a pending selection.
      const marks = await marksOn(2);
      expect(
        marks.outlines.length === 1 &&
          !marks.outlines[0].pending &&
          marks.outlines[0].id === thread.id &&
          near(marks.outlines[0].w, 300, 4),
        'the saved region keeps a thin outline: ' + JSON.stringify(marks.outlines),
      );
      expect(
        marks.pins.length === 1 && marks.pins[0].id === thread.id,
        'and gets a marker: ' + JSON.stringify(marks.pins),
      );
      report.storedThread = thread;
      return { thread };
    });

    await check('history lists the document threads, newest first, with page tags', async () => {
      await tidy();
      await goToPage(reader, 1);
      await reader.waitFor(rendered(1), { label: 'page 1 painted', timeout: 15000 });
      await sleep(400);
      const selection = await select(3);
      await clickIn('.st-toolbar button', 'Ask');
      await ask('What is this line about');
      await answered(1);
      await sleep(300);
      await clickIn('.st-header button', 'History');
      await waitRows(2);
      const rows = await historyRows();
      const footer = (await uiText('.st-history-footer button'))[0];
      await reader.screenshot(resolve(shots, '50-threads-history.png'));
      expect(
        rows[0].tag === 'p. 1' && rows[1].tag === 'p. 2',
        'rows show the page, newest first: ' + JSON.stringify(rows.map((r) => r.tag)),
      );
      expect(
        rows[0].title === 'p. 1' + selection.highlight.slice(0, 60) + '…' ||
          rows[0].title === 'p. 1' + selection.highlight,
        'a text thread shows its quote: ' + rows[0].title,
      );
      expect(rows[1].title === 'p. 2Region, page 2', 'a region shows as "Region, page 2"');
      expect(rows[0].snippet === ANSWER.join(''), 'with the start of the answer');
      expect(footer === 'Clear history for this document', 'clear wording: ' + footer);
      expect((await storedThreads()).length === 2, 'two threads stored');
      return { rows };
    });

    // ---------- toolbar icon, reopening, follow-up ----------
    await check(
      'the toolbar icon on a reader tab opens that document history and no new tab',
      async () => {
        await tidy();
        const tabs0 = await readerTabs();
        const seen = await clickIcon(reader);
        await waitRows(2);
        const tabs1 = await readerTabs();
        const title = (await uiText('.st-highlight'))[0];
        // A second reader tab with no document: the icon does nothing there, and opens nothing.
        const empty = await chrome.openPage('reader.html');
        await mounted(empty);
        const tabs2 = await readerTabs();
        await clickIcon(empty);
        const emptyPopover = await empty.evaluate(
          `!!document.querySelector('subthread-ui')?.shadowRoot.querySelector('.st-popover')`,
        );
        const tabs3 = await readerTabs();
        await empty.close();
        expect(seen.url?.startsWith(EXT + 'reader.html'), 'the worker sees its own page URL');
        expect(title === 'History', 'the popover opened on the history view: ' + title);
        expect(tabs1 === tabs0, `no reader tab was opened: ${tabs0} then ${tabs1}`);
        expect(!emptyPopover, 'with no document open the icon does nothing');
        expect(tabs3 === tabs2, `and still opens no tab: ${tabs2} then ${tabs3}`);
        return { readerTabs: [tabs0, tabs1, tabs2, tabs3] };
      },
    );

    await check(
      'opening a thread from history scrolls to it; a follow-up sends a rebuilt context',
      async () => {
        await reader.front();
        // History is open (the icon). The region of page 2 is off screen: page 1 is on top.
        const before = await viewer();
        await clickRow('Region, page 2');
        await reader.waitFor(`${SHADOW}.querySelectorAll('.st-answer').length === 1`, {
          label: 'the saved thread is shown',
          timeout: 5000,
        });
        await sleep(600);
        const after = await viewer();
        const header = (await uiText('.st-highlight'))[0];
        const savedAnswer = (await uiText('.st-answer'))[0];
        const requestsBefore = calls.length;
        await ask('And the axis');
        await answered(2);
        const body = calls.at(-1).body;
        const message = firstMessage(body);
        const original = firstMessage(regionCall.body);
        const [cropNow, cropThen] = [
          await decode(message.content.at(-2)),
          await decode(original.content.at(-2)),
        ];
        await sleep(300);
        const stored = (await storedThreads()).find((t) => t.id === regionThread.id);
        expect(
          before.page === '1' && after.page === '2' && after.scrollTop > before.scrollTop + 300,
          `the view scrolled to the region on page 2: ${before.scrollTop} then ${after.scrollTop}`,
        );
        expect(header === 'Region, page 2' && savedAnswer === ANSWER.join(''), 'the thread opened');
        expect(calls.length === requestsBefore + 1, 'reopening sent nothing; the follow-up did');
        expect(
          JSON.stringify(body.messages.map((m) => m.role)) === '["user","assistant","user"]' &&
            body.messages[1].content === ANSWER.join('') &&
            body.messages[2].content === 'And the axis',
          'the stored exchange and the new question follow the first message',
        );
        expect(
          JSON.stringify(message.stable) === JSON.stringify(original.stable),
          'the pages were built again from the open PDF, identical to the first request',
        );
        expect(
          message.selection === original.selection &&
            cropNow.width === cropThen.width &&
            cropNow.height === cropThen.height,
          'the region was rendered again from the stored rectangle',
        );
        expect(body.system === regionCall.body.system, 'the same system prompt');
        expect(
          stored.exchanges.length === 2 &&
            stored.exchanges[1].question === 'And the axis' &&
            stored.updatedAt > regionThread.updatedAt &&
            stored.createdAt === regionThread.createdAt,
          'the follow-up was added to the same stored thread',
        );
        return {
          scrolledBy: after.scrollTop - before.scrollTop,
          cropBytesIdentical:
            message.content.at(-2).source.data === original.content.at(-2).source.data,
        };
      },
    );

    // ---------- marks ----------
    let textThread = null;

    await check(
      'marks: a tint over the passage, an outline around the region, a marker in the right margin',
      async () => {
        await tidy();
        textThread = (await storedThreads()).find((t) => t.kind === 'text');
        await goToPage(reader, 1);
        await sleep(600);
        const one = await marksOn(1);
        const line = await lineBox(1, textThread.quote);
        const tint = one.tints[0];
        const pin = one.pins[0];
        const under = await hitAt(tint.x + tint.w / 2, tint.y + tint.h / 2);
        await goToPage(reader, 2);
        await sleep(600);
        const two = await marksOn(2);
        const outline = two.outlines[0];
        const regionPin = two.pins[0];
        const inside = await hitAt(outline.x + outline.w / 2, outline.y + outline.h / 2);
        await reader.screenshot(resolve(shots, '51-threads-marks.png'));
        expect(
          one.tints.length === 1 && !tint.pending && tint.id === textThread.id,
          'one tint for the one-line text thread: ' + JSON.stringify(one.tints),
        );
        expect(
          near(tint.x, line.x, 3) && near(tint.y, line.y, 3) && near(tint.w, line.w, 5),
          `the tint lies on the quoted line: ${JSON.stringify(tint)} against ${JSON.stringify(line)}`,
        );
        expect(/rgba\(255, 196, 0, 0\.3\)/.test(tint.colour), 'a translucent tint: ' + tint.colour);
        expect(
          one.overlayEvents === 'none' && !under.inMarks,
          'the tint takes no pointer events: the text under it gets the mouse: ' +
            JSON.stringify(under),
        );
        expect(!inside.inMarks, 'nor does the region outline');
        expect(
          pin.events === 'auto' && near(pin.w, 14, 1) && near(pin.h, 14, 1),
          'the marker is the one clickable part',
        );
        expect(
          one.page.right - pin.right < 30 && pin.right <= one.page.right,
          `the marker is in the right margin of the page: ${pin.right} of ${one.page.right}`,
        );
        expect(near(pin.y, tint.y, 2), 'at the height of the first rect');
        expect(
          pin.title === 'What is this line about',
          'hovering shows the first question: ' + pin.title,
        );
        expect(
          regionPin.title === 'Explain: A first side answer about the page.',
          'or "Explain" and how the answer begins: ' + regionPin.title,
        );
        expect(near(regionPin.y, outline.y, 2), 'the region marker is level with its outline');
        return { tint, pin, outline, regionPin };
      },
    );

    await check(
      'marks stay on their text through zoom, a two-page layout and the theme',
      async () => {
        await tidy();
        await goToPage(reader, 1);
        await sleep(500);
        const aligned = async (label) => {
          const marks = await marksOn(1);
          const line = await lineBox(1, textThread.quote);
          const tint = marks.tints[0];
          const pin = marks.pins[0];
          if (!tint || !line || !pin) return { label, ok: false, why: 'missing' };
          return {
            label,
            ok: near(tint.x, line.x, 3) && near(tint.y, line.y, 3) && near(tint.w, line.w, 6),
            pinInMargin: marks.page.right - pin.right < 30 && pin.right <= marks.page.right,
            width: Math.round(tint.w),
            colour: tint.colour,
          };
        };
        const start = await aligned('start');
        await reader.key('=', { code: 'Equal', keyCode: 187, modifiers: 2 });
        await sleep(900);
        const zoomed = await aligned('zoomed in');
        await reader.key('0', { code: 'Digit0', keyCode: 48, modifiers: 2 });
        await sleep(900);
        await menuChoose('Page layout', 'Two pages');
        await sleep(600);
        const spread = await aligned('two pages');
        await menuChoose('Page layout', 'Single page');
        await sleep(600);
        await reader.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value: 'dark' }],
        });
        await sleep(600);
        const dark = await aligned('dark');
        await reader.screenshot(resolve(shots, '52-threads-marks-dark.png'));
        await reader.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value: 'light' }],
        });
        await sleep(400);
        const states = [start, zoomed, spread, dark];
        expect(
          states.every((s) => s.ok && s.pinInMargin),
          'tint on its line and marker in the margin in every state: ' + JSON.stringify(states),
        );
        expect(zoomed.width > start.width, 'the tint grew with the zoom');
        expect(spread.width < start.width, 'and shrank with the two-page layout');
        expect(dark.colour !== start.colour, 'the tint has a colour of its own in dark');
        return { states };
      },
    );

    await check(
      'a tint does not block selecting the text under it; markers at the same height stand side by side',
      async () => {
        await tidy();
        await goToPage(reader, 1);
        await sleep(500);
        // The very line that is already tinted (line 3), selected again with the mouse.
        const selection = await select(3);
        await clickIn('.st-toolbar button', 'Explain');
        await answered(1);
        await sleep(300);
        await tidy();
        const marks = await marksOn(1);
        const [a, b] = marks.pins;
        expect(
          selection.highlight === textThread.quote,
          'the tinted line could be selected through its tint',
        );
        expect(marks.pins.length === 2, 'two threads on the line, two markers');
        expect(
          near(a.y, b.y, 1) && Math.abs(a.x - b.x) >= 14,
          `side by side, not on top of each other: ${a.x} and ${b.x}`,
        );
        expect(
          [a.column, b.column].sort().join(',') === '0,1',
          'in neighbouring columns: ' + a.column + ', ' + b.column,
        );
        // Remove the second thread again so the later checks count two.
        const extra = (await storedThreads()).find(
          (t) => t.kind === 'text' && t.id !== textThread.id,
        );
        await clickIcon(reader);
        await waitRows(3);
        const del = await reader.evaluate(`(() => {
          const button = ${SHADOW}.querySelector('.st-history-item .st-close');
          const r = button.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await reader.clickAt(del.x, del.y);
        await waitRows(2);
        const after = await marksOn(1);
        expect(
          after.pins.length === 1 && after.pins[0].id !== extra.id && after.tints.length === 1,
          'deleting a thread removes its tint and its marker at once',
        );
        return { pins: marks.pins.map((p) => ({ x: p.x, y: p.y, column: p.column })) };
      },
    );

    // ---------- persistence ----------
    await check(
      'threads survive a reload and the document leaving the recent files; the file brings them back',
      async () => {
        await tidy();
        await reader.reload();
        await mounted(reader);
        // Headless Chrome cannot grant file access again: the reader starts empty.
        await reader.waitFor(`!!document.querySelector('.rd-recent-remove')`, {
          label: 'empty state with the recent file',
          timeout: 15000,
        });
        const recents = await reader.evaluate(
          `[...document.querySelectorAll('.rd-recent-name')].map((n) => n.textContent)`,
        );
        const noDocument = await clickIcon(reader);
        const popoverWithoutDocument = await reader.evaluate(shown('.st-popover'));
        await reader.click('.rd-recent-remove');
        await reader.waitFor(`!document.querySelector('.rd-recent')`, {
          label: 'recent files empty',
          timeout: 5000,
        });
        const kept = await storedThreads();
        await openByDrop(reader, scannedPdf);
        await sleep(400);
        await clickIcon(reader);
        await waitRows(2);
        const rows = await historyRows();
        expect(recents.includes('scanned.pdf'), 'the document was in the recent files');
        expect(!!noDocument && !popoverWithoutDocument, 'no document open: the icon does nothing');
        expect(kept.length === 2, 'removing it from the recent files kept its threads');
        expect(
          rows.length === 2 && rows[0].tag === 'p. 2' && rows[1].tag === 'p. 1',
          'opening the same file again brings them back: ' + JSON.stringify(rows.map((r) => r.tag)),
        );
        return { recents, threadsKept: kept.length };
      },
    );

    await check(
      'after the reload the marks are there; a marker reopens its thread there; a follow-up sends a rebuilt context',
      async () => {
        await tidy();
        await goToPage(reader, 2);
        await reader.waitFor(rendered(2), { label: 'page 2 painted', timeout: 15000 });
        await sleep(600);
        const marks = await marksOn(2);
        const pin = marks.pins[0];
        expect(
          marks.outlines.length === 1 && marks.pins.length === 1 && pin.id === regionThread.id,
          'the region is marked again after the reload: ' + JSON.stringify(marks.pins),
        );
        const before = calls.length;
        await reader.clickAt(pin.x + pin.w / 2, pin.y + pin.h / 2);
        await reader.waitFor(shown('.st-popover'), { label: 'popover from marker', timeout: 5000 });
        await sleep(300);
        const popover = await uiRect('.st-popover');
        const header = (await uiText('.st-highlight'))[0];
        const answers = await uiText('.st-answer');
        const sentByOpening = calls.length - before;
        await ask('Once more');
        await answered(3);
        const body = calls.at(-1).body;
        const message = firstMessage(body);
        const original = firstMessage(regionCall.body);
        const [pageNow, pageThen, cropNow, cropThen] = [
          await decode(message.images[0]),
          await decode(original.images[0]),
          await decode(message.content.at(-2)),
          await decode(original.content.at(-2)),
        ];
        await sleep(300);
        const stored = (await storedThreads()).find((t) => t.id === regionThread.id);
        const below = popover.y - pin.bottom;
        const above = pin.y - popover.bottom;
        expect(
          ((below >= 0 && below < 24) || (above >= 0 && above < 24)) &&
            pin.x >= popover.x - 1 &&
            pin.x <= popover.right,
          `the popover is anchored at the marker: ${JSON.stringify(popover)} for ${JSON.stringify(pin)}`,
        );
        expect(
          header === 'Region, page 2' && answers.length === 2 && sentByOpening === 0,
          'the saved thread is shown as it was, and opening it sent nothing',
        );
        expect(
          body.messages.length === 5 &&
            body.messages[3].content === FOLLOW_UP.join('') &&
            body.messages[4].content === 'Once more',
          'the stored exchanges and the new question',
        );
        expect(
          JSON.stringify(message.kinds) === JSON.stringify(original.kinds) &&
            message.text === original.text &&
            message.content[0].text === original.content[0].text &&
            message.selection === original.selection,
          'the context was built again from the open PDF: same layout, same document block',
        );
        expect(
          pageNow.width === pageThen.width &&
            pageNow.height === pageThen.height &&
            cropNow.width === cropThen.width &&
            cropNow.height === cropThen.height,
          'page image and crop were rendered again at the same size',
        );
        expect(body.system === regionCall.body.system, 'the same system prompt');
        expect(stored.exchanges.length === 3, 'the follow-up was saved to the same thread');
        return {
          popover,
          pin: { x: pin.x, y: pin.y },
          pageImageBytesIdentical: message.images[0].source.data === original.images[0].source.data,
        };
      },
    );

    await check(
      'a History row scrolls to its mark and opens the thread there, as a click on the mark does',
      async () => {
        await tidy();
        await goToPage(reader, 1);
        await sleep(500);
        const before = await viewer();
        await clickIcon(reader);
        await waitRows(2);
        const requests = calls.length;
        await clickRow('Region, page 2');
        await reader.waitFor(`${SHADOW}.querySelectorAll('.st-answer').length === 3`, {
          label: 'the saved thread is shown',
          timeout: 5000,
        });
        await sleep(600);
        const after = await viewer();
        const popover = await uiRect('.st-popover');
        const pin = (await marksOn(2)).pins.find((p) => p.id === regionThread.id);
        const size = await reader.evaluate(`({ w: innerWidth, h: innerHeight })`);
        await reader.screenshot(resolve(shots, '54-threads-history-anchor.png'));
        const below = popover.y - pin.bottom;
        const above = pin.y - popover.bottom;
        expect(
          before.page === '1' && after.page === '2',
          `the view scrolled to the mark on page 2: ${before.scrollTop} then ${after.scrollTop}`,
        );
        expect(pin.y > 0 && pin.bottom < size.h, 'the marker is on screen: ' + JSON.stringify(pin));
        expect(
          ((below >= 0 && below < 24) || (above >= 0 && above < 24)) &&
            pin.x >= popover.x - 1 &&
            pin.x <= popover.right,
          `the popover is anchored at the marker: ${JSON.stringify(popover)} for ${JSON.stringify(pin)}`,
        );
        expect(calls.length === requests, 'opening it sent nothing');

        // With marks hidden there is no marker: the popover goes to the passage itself.
        await tidy();
        await goToPage(reader, 1);
        await sleep(400);
        await menuChoose('Page layout', 'Show marks');
        await clickIcon(reader);
        await waitRows(2);
        await clickRow('Region, page 2');
        await reader.waitFor(`${SHADOW}.querySelectorAll('.st-answer').length === 3`, {
          label: 'the saved thread again',
          timeout: 5000,
        });
        await sleep(600);
        const hidden = await marksOn(2);
        const atPassage = await uiRect('.st-popover');
        const region = hidden.outlines.find((o) => o.id === regionThread.id);
        await tidy();
        await menuChoose('Page layout', 'Show marks');
        const shownAgain = await marksOn(2);
        expect(hidden.pins.length === 0, 'no markers while marks are hidden');
        expect(
          near(atPassage.x, region?.x ?? hidden.page.x + 72 * (hidden.page.w / 595), 30),
          `the popover starts at the left edge of the region: ${atPassage.x}`,
        );
        expect(shownAgain.pins.length === 1, 'marks are shown again for the checks that follow');
        return { popover: { x: popover.x, y: popover.y }, pin: { x: pin.x, y: pin.y } };
      },
    );

    await check(
      'Show marks: off hides the saved marks, not the selection being asked about; remembered',
      async () => {
        await tidy();
        await goToPage(reader, 1);
        await sleep(600);
        const on = await marksOn(1);
        const wasChecked = await menuChoose('Page layout', 'Show marks');
        const off = await marksOn(1);
        const stored = await reader.evaluate(`localStorage.getItem('subthread.reader.showMarks')`);
        await select(5);
        const pending = await marksOn(1);
        await tidy();
        await reader.reload();
        await mounted(reader);
        await reader.waitFor(`!!document.querySelector('.rd-recent')`, {
          label: 'empty state',
          timeout: 15000,
        });
        await openByDrop(reader, scannedPdf);
        await sleep(700);
        const afterReload = await marksOn(1);
        const checkedAfterReload = await menuChoose('Page layout', 'Show marks');
        const back = await marksOn(1);
        expect(on.tints.length === 1 && on.pins.length === 1, 'marks are shown by default');
        expect(wasChecked === 'true', 'the menu item is checked while they are');
        expect(
          off.tints.length === 0 && off.pins.length === 0,
          'switched off: no tint and no marker',
        );
        expect(stored === 'off', 'the choice is stored: ' + stored);
        expect(
          pending.tints.length === 1 && pending.tints[0].pending && pending.pins.length === 0,
          'the selection being asked about is still tinted',
        );
        expect(
          afterReload.tints.length === 0 && checkedAfterReload === 'false',
          'still off after a reload',
        );
        expect(
          back.tints.length === 1 && back.pins.length === 1,
          'switched on: the marks are back',
        );
        return { stored };
      },
    );

    await check(
      'Delete removes one thread, "Clear history for this document" the rest',
      async () => {
        await tidy();
        await goToPage(reader, 2);
        await reader.waitFor(rendered(2), { label: 'page 2 painted', timeout: 15000 });
        await sleep(600);
        const marked = await marksOn(2);
        await clickIcon(reader);
        await waitRows(2);
        const first = await reader.evaluate(`(() => {
          const button = ${SHADOW}.querySelector('.st-history-item .st-close');
          const b = button.getBoundingClientRect();
          return { title: button.title, x: b.left + b.width / 2, y: b.top + b.height / 2 };
        })()`);
        await reader.clickAt(first.x, first.y);
        await waitRows(1);
        // No wait beyond the row going: the mark goes with the thread.
        const unmarked = await marksOn(2);
        const afterDelete = await storedThreads();
        expect(
          marked.outlines.length === 1 && marked.pins.length === 1,
          'the region was marked before',
        );
        expect(
          unmarked.outlines.length === 0 && unmarked.pins.length === 0,
          'deleting the thread removed its outline and its marker at once',
        );
        await clickIn('.st-history-footer button', 'Clear history for this document');
        await reader.waitFor(shown('.st-empty'), { label: 'empty history', timeout: 5000 });
        const empty = (await uiText('.st-empty'))[0];
        const afterClear = await storedThreads();
        expect(first.title === 'Delete', 'each row has a Delete control');
        expect(
          afterDelete.length === 1 && afterDelete[0].kind === 'text',
          'the newest thread (the region) was deleted',
        );
        expect(afterClear.length === 0, 'the document has no threads left');
        expect(
          empty === 'No side questions about this document yet.',
          'the empty list says so: ' + empty,
        );
        return { afterDelete: afterDelete.length, afterClear: afterClear.length };
      },
    );

    // ---------- options ----------
    await check('options page: the history count and Clear all cover reader threads', async () => {
      await tidy();
      await goToPage(reader, 1);
      await sleep(600);
      for (const line of [3, 5]) {
        await select(line);
        await clickIn('.st-toolbar button', 'Explain');
        await answered(1);
        await sleep(200);
        await tidy();
      }
      const options = await chrome.openPage('options.html');
      try {
        const hint = () =>
          options.evaluate(`document.querySelector('.history-section .hint')?.textContent ?? ''`);
        await options.waitFor(
          `/^[0-9]+ saved/.test(document.querySelector('.history-section .hint')?.textContent ?? '')`,
          { label: 'history count', timeout: 5000 },
        );
        const before = await hint();
        await clickText(options, 'button', 'Clear all history');
        await options.waitFor(
          `[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Yes, clear everything')`,
          { label: 'confirmation', timeout: 5000 },
        );
        await clickText(options, 'button', 'Yes, clear everything');
        await options.waitFor(
          `(document.querySelector('.history-section .hint')?.textContent ?? '').startsWith('0 saved')`,
          { label: 'count back to zero', timeout: 5000 },
        );
        const after = await hint();
        await reader.front();
        const stored = await storedThreads();
        expect(
          before.startsWith('2 saved side questions.'),
          'the count includes the two reader threads: ' + before,
        );
        expect(after.startsWith('0 saved side questions.'), 'cleared: ' + after);
        expect(stored.length === 0, 'the reader threads are gone from its database');
        return { before, after };
      } finally {
        await options.close().catch(() => {});
      }
    });
  } catch (error) {
    report.fatal = String(error?.stack ?? error);
  }

  report.logs = chrome.logs.slice(-30);
  await chrome.close();
  return suite;
}
