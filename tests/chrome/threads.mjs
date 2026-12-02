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
      'Delete removes one thread, "Clear history for this document" the rest',
      async () => {
        await reader.front();
        const first = await reader.evaluate(`(() => {
          const button = ${SHADOW}.querySelector('.st-history-item .st-close');
          const b = button.getBoundingClientRect();
          return { title: button.title, x: b.left + b.width / 2, y: b.top + b.height / 2 };
        })()`);
        await reader.clickAt(first.x, first.y);
        await waitRows(1);
        const afterDelete = await storedThreads();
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
