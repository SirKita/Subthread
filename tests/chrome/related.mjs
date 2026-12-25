// Real-Chrome checks for "Whole document" on a document that is too large to send whole
// (Phase 9): the text of the whole document is read in the background, a question finds pages
// elsewhere that mention the selection, and those go after the nearby pages so the nearby
// block keeps reading from the prompt cache. The Anthropic API is answered by this script.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { launch } from './cdp.mjs';
import {
  createSuite,
  expect,
  extDir,
  findChrome,
  freshDir,
  optionalSamples,
  projectDir,
  shots,
  sleep,
  workDir,
} from './harness.mjs';
import { clickText, goToPage, longLines, mounted, openByDrop, rendered } from './reader-page.mjs';
import {
  ANSWER,
  answerEvents,
  firstMessage,
  FOLLOW_UP,
  pageTags,
  SHADOW,
  uiDriver,
} from './reader-ui.mjs';

const PHRASE = 'quasar lattice drift observed nightly';
const INTRO = '[Pages from elsewhere in the document that mention the selection.]';

/** The page numbers of a `<related_pages>` block, in the order they stand there. */
const relatedPages = (text) => pageTags(text ?? '');

/** A request body with page text shortened and image data elided: fit to be read. */
function readable(body) {
  const shorten = (text) =>
    text.replace(
      /(<page number="\d+">)([^<]{70})[^<]*(<\/page>)/g,
      (_all, open, start, close) => `${open}${start.replace(/\n/g, ' ')} […]${close}`,
    );
  return {
    ...body,
    messages: body.messages.map((message) =>
      typeof message.content === 'string'
        ? message
        : {
            ...message,
            content: message.content.map((block) =>
              block.type === 'image'
                ? {
                    ...block,
                    source: {
                      ...block.source,
                      data: `[${block.source.data.length} base64 characters]`,
                    },
                  }
                : { ...block, text: shorten(block.text) },
            ),
          },
    ),
  };
}

export async function run() {
  const suite = createSuite('related');
  const report = suite.facts;
  mkdirSync(shots, { recursive: true });

  // 600 pages of filler; one phrase stands on page 300 and, far from it, on page 41. Page 555
  // has one word of it. The file is generated once and kept between runs.
  const generated = resolve(workDir, 'samples');
  mkdirSync(generated, { recursive: true });
  const bigPdf = resolve(generated, 'big-600-related.pdf');
  if (!existsSync(bigPdf)) {
    execFileSync(process.execPath, [
      resolve(projectDir, 'scripts/fixtures.mjs'),
      '--pages',
      '600',
      bigPdf,
      '--plant',
      `300:${PHRASE}`,
      '--plant',
      `41:${PHRASE}`,
      '--plant',
      '555:one quasar among reader page margin thread words',
    ]);
  }

  const chrome = await launch({
    chromePath: findChrome(),
    extDir,
    profileDir: freshDir('profile-related'),
  });
  report.browser = chrome.version;

  let reader = null;
  const check = async (title, fn) => {
    await suite.check(title, fn);
    await reader?.front().catch(() => {});
  };

  try {
    const worker = await chrome.attachServiceWorker();
    // "PDF context" at its top stop, before the reader opens: it reads ahead from the start.
    await worker.evaluate(
      `chrome.storage.local.set({ settings: { apiKey: 'sk-ant-not-a-real-key', readerContext: 5 } })`,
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
    await reader.evaluate(
      `(() => { window.__debug = []; const original = console.debug.bind(console); console.debug = (...args) => { window.__debug.push(args); original(...args); }; return true; })()`,
    );
    const { shown, uiText, clickIn, tidy, select, answered, ask, explain, dragBox, storedThreads } =
      uiDriver(reader, calls);

    const cachedPages = () =>
      reader.evaluate(
        `new Promise((resolve, reject) => { const open = indexedDB.open('subthread-reader'); open.onerror = () => reject(open.error); open.onsuccess = () => { const db = open.result; const get = db.transaction('pageText').objectStore('pageText').getAll(); get.onsuccess = () => { db.close(); const doc = location.hash.replace('#doc=', ''); const own = get.result.filter((r) => r.docId === doc); resolve({ pages: own.length, chars: own.reduce((sum, r) => sum + r.text.length, 0), scanned: own.filter((r) => !r.hasText).length }); }; }; })`,
      );
    /**
     * The index, among the long lines of a page, of the line that has `word`. Waits for the
     * line: the text layer of a page comes after its canvas (see dragSelect).
     */
    const lineWith = async (pageNumber, word) => {
      const index = `${longLines(pageNumber)}.findIndex((s) => s.textContent.includes(${JSON.stringify(word)}))`;
      await reader.waitFor(`${index} >= 0`, {
        timeout: 20000,
        label: `a line with "${word}" in the text layer of page ${pageNumber}`,
      });
      return reader.evaluate(index);
    };
    const toPage = async (n) => {
      await goToPage(reader, n);
      await reader.waitFor(
        `document.querySelector('.rd-page-input')?.value === '${n}' && ${rendered(n)}`,
        { label: `page ${n} painted`, timeout: 30000 },
      );
      await sleep(600);
    };

    // ---------- asked before the document has been read ----------
    await check(
      'a question asked before the document is read waits for it; the popover says how far it is',
      async () => {
        await openByDrop(reader, bigPdf, { timeout: 90000 });
        const opened = Date.now();
        // What the popover says while it waits, sampled from inside the page.
        await reader.evaluate(`(() => {
          window.__said = [];
          window.__saidTimer = setInterval(() => {
            const text = ${SHADOW}?.querySelector('.st-preparing')?.textContent;
            if (text && window.__said.at(-1) !== text) window.__said.push(text);
          }, 15);
          return true;
        })()`);
        const before = await cachedPages();
        const selection = await select(3);
        const asked = Date.now();
        await clickIn('.st-toolbar button', 'Explain');
        await answered(1, 120000);
        const ms = Date.now() - asked;
        const said = await reader.evaluate(`(clearInterval(window.__saidTimer), window.__said)`);
        const numbers = said.map((text) => Number(/(\d+) of 600$/.exec(text)?.[1]));
        const after = await cachedPages();
        const message = firstMessage(calls.at(-1).body);
        await reader.screenshot(resolve(shots, '70-related-first.png'));
        expect(
          before.pages < 600,
          `the question came before the reading was over: ${before.pages}`,
        );
        expect(
          said.length > 1 && said.every((text) => /^Reading the document… \d+ of 600$/.test(text)),
          'the popover says "Reading the document… n of 600": ' + said.slice(0, 3),
        );
        expect(
          numbers.every((n, i) => i === 0 || n > numbers[i - 1]) && numbers[0] >= before.pages,
          `the count only grows: ${numbers[0]} to ${numbers.at(-1)}`,
        );
        expect(calls.length === 1, 'one request, sent when the reading was done');
        expect(after.pages === 600, `the whole document is in the page cache: ${after.pages}`);
        expect(
          message.selection.startsWith(`<highlight page="1">${selection.highlight}</highlight>`),
          'the question is the one that was asked',
        );
        report.reading = {
          pagesReadWhenAsked: before.pages,
          askedMsAfterOpen: asked - opened,
          answerMs: ms,
          chars: after.chars,
        };
        return { ...report.reading, said: said.length };
      },
    );

    // ---------- related pages ----------
    let first = null; // the Explain of the planted phrase on page 300
    await check(
      'a far page with the same phrase is in <related_pages>; nearby pages, related pages, highlight',
      async () => {
        await tidy();
        await toPage(300);
        const at = await lineWith(300, 'quasar');
        const { body, highlight } = await explain(at, 300, 60000);
        const message = firstMessage(body);
        const tags = pageTags(message.text);
        const [from, to] = [tags[0], tags.at(-1)];
        const related = relatedPages(message.related);
        const notice = await uiText('.st-request-notice');
        const counters = (await reader.evaluate(`window.__debug`)).at(-1)[1];
        first = { body, message, from, to, related };
        await reader.screenshot(resolve(shots, '71-related-notice.png'));
        writeFileSync(
          resolve(workDir, 'related-request.json'),
          JSON.stringify(readable(body), null, 2),
        );
        expect(highlight === PHRASE, 'the planted line is the highlight: ' + highlight);
        expect(
          JSON.stringify(message.kinds) === '["text","image","text","text","text"]',
          'page image, document block, related pages, highlight: ' + message.kinds,
        );
        expect(
          message.text.startsWith(
            `<document name="big-600-related.pdf" pages="600">\n[Pages ${from}–${to} of 600 are included in full. Related pages from elsewhere follow the document.]\n<page number="${from}">`,
          ),
          'the document block says that related pages follow: ' + message.text.slice(0, 160),
        );
        expect(
          tags.length === to - from + 1 && from < 300 && to > 300 && tags.length > 40,
          `the nearby window is one unbroken range around page 300: ${from} to ${to}`,
        );
        const [before, after] = [300 - from, to - 300];
        expect(
          before >= 2 * after - 1 && before <= 2 * after + 2,
          `about two pages before for each page after: ${before} before, ${after} after`,
        );
        expect(
          message.related.startsWith(`${INTRO}\n<related_pages>\n<page number="1">`) &&
            message.related.endsWith('</page>\n</related_pages>'),
          'the related block opens with its line and the first page of the document',
        );
        expect(
          related[0] === 1 && related[1] === 2 && related.includes(41) && related.includes(555),
          'pages 1 and 2, the page with the phrase and the page with the word: ' + related,
        );
        expect(
          related.every((n, i) => i === 0 || n > related[i - 1]) &&
            related.every((n) => n < from || n > to),
          'in page order, none of them from the nearby window',
        );
        expect(
          new RegExp(`<page number="41">[^<]*${PHRASE}`).test(message.related),
          'page 41 is there with its text',
        );
        expect(
          JSON.stringify(message.breakpoints) === '[2,4]',
          'breakpoints on the document block and on the last block: ' + message.breakpoints,
        );
        expect(
          message.selection ===
            `<highlight page="300">${PHRASE}</highlight>\n\nExplain the highlight as used in this document.`,
          'the highlight and the instruction end the message',
        );
        expect(
          notice.length === 1 &&
            notice[0] ===
              `Document too large to send whole. Used pages ${from}–${to} and ${related.length} related pages.`,
          'the popover says what was used: ' + notice,
        );
        expect(
          counters.pages === tags.length + related.length && counters.images === 1,
          'the counters count both kinds of pages: ' + JSON.stringify(counters),
        );
        report.related = {
          nearby: [from, to],
          nearbyPages: tags.length,
          related,
          bodyBytes: calls.at(-1).bodyBytes,
        };
        return report.related;
      },
    );

    await check(
      'a follow-up resends the first message, related pages included, byte for byte',
      async () => {
        await ask('And at other times?');
        await answered(2);
        const body = calls.at(-1).body;
        expect(
          JSON.stringify(body.messages[0]) === JSON.stringify(first.body.messages[0]),
          'the first message is identical',
        );
        expect(
          body.messages.length === 3 && body.messages[2].content === 'And at other times?',
          'the follow-up is a plain question turn',
        );
        expect(body.system === first.body.system, 'the same system prompt');
        return { messages: body.messages.length };
      },
    );

    let second = null;
    await check(
      'a second question on the same page: the nearby block is byte-identical, the related pages are its own',
      async () => {
        await tidy();
        const other = (await lineWith(300, 'quasar')) + 3;
        const selection = await select(other, 300);
        await clickIn('.st-toolbar button', 'Ask');
        await ask('Which zoom is meant?');
        await answered(1);
        const body = calls.at(-1).body;
        const message = firstMessage(body);
        const related = relatedPages(message.related);
        second = { message, related };
        expect(
          JSON.stringify(message.stable) === JSON.stringify(first.message.stable),
          'everything through the document block is byte-identical to the first question',
        );
        expect(
          message.stable.at(-1).cache_control?.type === 'ephemeral',
          'and ends in the first cache breakpoint',
        );
        expect(
          related[0] === 1 && related[1] === 2 && related.length > 4,
          'this selection has related pages too: ' + related.slice(0, 8),
        );
        expect(
          JSON.stringify(related) !== JSON.stringify(first.related) && !related.includes(41),
          'they are chosen for this selection, not carried over',
        );
        expect(
          message.selection ===
            `<highlight page="300">${selection.highlight}</highlight>\n\nWhich zoom is meant?`,
          'the question ends the message',
        );
        return { related: related.length };
      },
    );

    await check(
      'a region that is only explained: the opening pages go along, the nearby window is wider',
      async () => {
        await tidy();
        const page = await reader.rect('.pdfViewer .page[data-page-number="300"]');
        const from = { x: page.x + 80, y: Math.max(page.y + 90, 140) };
        await clickText(reader, '.rd-toolbar button', 'Select region');
        await dragBox(from, { x: from.x + 260, y: from.y + 140 });
        await reader.waitFor(shown('.st-toolbar'), { label: 'region toolbar', timeout: 5000 });
        await clickIn('.st-toolbar button', 'Explain');
        await answered(1, 60000);
        const message = firstMessage(calls.at(-1).body);
        const tags = pageTags(message.text);
        const related = relatedPages(message.related);
        const notice = await uiText('.st-request-notice');
        expect(
          JSON.stringify(related) === '[1,2]',
          'nothing to look for: only the first two pages of the document: ' + related,
        );
        expect(
          tags.length > report.related.nearbyPages + 15,
          `the unused share went back to the nearby window: ${tags.length} pages, not ${report.related.nearbyPages}`,
        );
        expect(
          notice[0] ===
            `Document too large to send whole. Used pages ${tags[0]}–${tags.at(-1)} and 2 related pages.`,
          'the notice counts the two: ' + notice,
        );
        expect(
          JSON.stringify(message.kinds) === '["text","image","text","text","text","image","text"]',
          'related pages stand before the region label and the crop: ' + message.kinds,
        );
        return { nearbyPages: tags.length, related };
      },
    );

    await check(
      'a reopened thread looks again, for its stored quote and the new question',
      async () => {
        await tidy();
        const threads = await storedThreads();
        const saved = threads.find((thread) => thread.quote === PHRASE);
        expect(
          !!saved && saved.exchanges.length === 2,
          'the first thread is stored with its quote',
        );
        // The toolbar icon opens the history of this document; the row reopens the thread.
        const tabId = await reader.evaluate(`chrome.tabs.getCurrent().then((tab) => tab.id)`);
        await worker.evaluate(
          `chrome.tabs.get(${tabId}).then((tab) => (chrome.action.onClicked.dispatch(tab), true))`,
        );
        await reader.waitFor(`${SHADOW}.querySelectorAll('.st-history-item').length >= 3`, {
          label: 'history rows',
          timeout: 5000,
        });
        const row = await reader.evaluate(`(() => {
          const e = [...${SHADOW}.querySelectorAll('.st-history-row')].find((n) => n.textContent.includes('quasar lattice'));
          const b = e.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        })()`);
        await reader.clickAt(row.x, row.y);
        await reader.waitFor(`${SHADOW}.querySelectorAll('.st-answer').length === 2`, {
          label: 'the saved thread',
          timeout: 5000,
        });
        const before = calls.length;
        await ask('Is the popover involved?');
        await answered(3);
        const body = calls.at(-1).body;
        const message = firstMessage(body);
        const related = relatedPages(message.related);
        expect(calls.length === before + 1, 'reopening sent nothing; the follow-up did');
        expect(
          JSON.stringify(message.stable) === JSON.stringify(first.message.stable),
          'the nearby pages were built again, identical to the first request',
        );
        expect(
          related.includes(41) && related.includes(555),
          'the pages that share the quote are related again: ' + related.slice(0, 8),
        );
        expect(
          JSON.stringify(related) !== JSON.stringify(first.related),
          'and the new question brought pages of its own',
        );
        expect(
          body.messages.length === 5 && body.messages.at(-1).content === 'Is the popover involved?',
          'the stored exchanges and the new question follow',
        );
        void second;
        return { related: related.length };
      },
    );

    // ---------- what is left of a document that leaves the recent files ----------
    await check(
      'removing a recent file empties its cached page text; its side question stays; the file is read anew',
      async () => {
        await tidy();
        const textPdf = resolve(projectDir, 'tests/fixtures/text.pdf');
        /** What the reader's database holds of one document, read from `page`. */
        const held = (page, docId) =>
          page.evaluate(
            `new Promise((resolve, reject) => { const id = ${JSON.stringify(docId)}; const open = indexedDB.open('subthread-reader'); open.onerror = () => reject(open.error); open.onsuccess = () => { const db = open.result; const tx = db.transaction(['documents', 'pageText', 'threads']); const record = tx.objectStore('documents').get(id); const text = tx.objectStore('pageText').getAll(); const threads = tx.objectStore('threads').getAll(); tx.oncomplete = () => { db.close(); const rows = text.result.filter((r) => r.docId === id); resolve({ record: !!record.result, pages: rows.length, chars: rows.reduce((sum, r) => sum + r.text.length, 0), threads: threads.result.filter((t) => t.docId === id).length, otherPages: text.result.length - rows.length }); }; }; })`,
          );
        const waitPages = async (page, docId, count) => {
          let now = await held(page, docId);
          for (let i = 0; i < 100 && now.pages !== count; i++) {
            await sleep(100);
            now = await held(page, docId);
          }
          expect(now.pages === count, `${count} pages of text in the cache: ${now.pages}`);
          return now;
        };

        await openByDrop(reader, textPdf);
        const docId = await reader.evaluate(`location.hash.replace('#doc=', '')`);
        // "Whole document" is on: the three pages are read in the background.
        const cached = await waitPages(reader, docId, 3);
        await explain(1);
        await tidy();
        const before = await held(reader, docId);

        // The recent files are on the empty state, so a second tab shows them.
        const second = await chrome.openPage('reader.html');
        try {
          await mounted(second);
          const recent = `[...document.querySelectorAll('.rd-recent')].find((li) => li.querySelector('.rd-recent-name')?.textContent === 'text.pdf')`;
          await second.waitFor(`!!${recent}`, {
            label: 'text.pdf among the recent files',
            timeout: 10000,
          });
          const remove = await second.evaluate(
            `(() => { const button = ${recent}.querySelector('.rd-recent-remove'); const b = button.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, title: button.title }; })()`,
          );
          await second.clickAt(remove.x, remove.y);
          await second.waitFor(`!${recent}`, {
            label: 'text.pdf gone from the recent files',
            timeout: 5000,
          });
          const removed = await held(second, docId);

          // The first tab still shows the document. A question there reads its pages again
          // and must not put their text back.
          await reader.front();
          const requests = calls.length;
          const asked = await explain(3);
          await tidy();
          const stillOpen = await held(reader, docId);
          const sentPages = pageTags(firstMessage(asked.body).text);

          // The same file, opened again, is a new file to the cache.
          await second.front();
          await openByDrop(second, textPdf);
          const again = await waitPages(second, docId, 3);

          expect(cached.chars > 1000, 'the background reading cached the text: ' + cached.chars);
          expect(before.record && before.threads === 1, 'a record and one side question');
          expect(remove.title === 'Remove from recent files', 'the control: ' + remove.title);
          expect(!removed.record, 'the document record is gone');
          expect(
            removed.pages === 0 && removed.chars === 0,
            'every page of its cached text went with it: ' + removed.pages,
          );
          expect(removed.threads === 1, 'its side question stays: ' + removed.threads);
          expect(
            removed.otherPages === before.otherPages && removed.otherPages >= 600,
            'the text of the other document is untouched: ' + removed.otherPages,
          );
          expect(
            calls.length === requests + 1 && sentPages.join() === '1,2,3',
            'the tab that still shows it can ask, with the pages read again: ' + sentPages,
          );
          expect(
            stillOpen.pages === 0 && !stillOpen.record,
            'and puts no text back: ' + stillOpen.pages,
          );
          expect(stillOpen.threads === 2, 'that question is saved too: ' + stillOpen.threads);
          expect(
            again.record && again.pages === 3 && again.chars === cached.chars,
            'opened again, the text is read anew: ' + again.pages,
          );
          return { cached, removed, stillOpen, again };
        } finally {
          await second.close().catch(() => {});
        }
      },
    );

    // ---------- a real document ----------
    const specPdf = resolve(optionalSamples, 'spec-756.pdf');
    if (!existsSync(specPdf)) {
      suite.skip(
        'reading a real 756-page document in the background: time and memory',
        'tests/chrome/samples/spec-756.pdf missing',
      );
    } else {
      await check(
        'reading a real 756-page document in the background: time and memory',
        async () => {
          await tidy();
          const heap = async () => {
            await reader.send('HeapProfiler.collectGarbage', {});
            await sleep(300);
            return (await reader.send('Runtime.getHeapUsage', {})).usedSize;
          };
          // Close the big fixture first, so its text is not counted: open a small file.
          await openByDrop(reader, resolve(projectDir, 'tests/fixtures/text.pdf'));
          await sleep(1500);
          const heapBefore = await heap();
          const started = Date.now();
          await openByDrop(reader, specPdf, { timeout: 120000 });
          const openMs = Date.now() - started;
          await reader.waitFor(
            `new Promise((resolve) => { const open = indexedDB.open('subthread-reader'); open.onsuccess = () => { const db = open.result; const doc = location.hash.replace('#doc=', ''); const count = db.transaction('pageText').objectStore('pageText').count(IDBKeyRange.bound([doc, 0], [doc, 1e9])); count.onsuccess = () => { db.close(); resolve(count.result >= 756); }; }; })`,
            { label: 'all 756 pages in the cache', timeout: 300000, interval: 250 },
          );
          const readMs = Date.now() - started;
          const cached = await cachedPages();
          await sleep(500);
          const heapAfter = await heap();
          expect(cached.pages === 756, 'every page is in the cache: ' + cached.pages);
          report.spec = {
            pages: cached.pages,
            pagesWithoutText: cached.scanned,
            characters: cached.chars,
            openMs,
            backgroundReadMs: readMs,
            heapBeforeMB: Math.round(heapBefore / 1e4) / 100,
            heapAfterMB: Math.round(heapAfter / 1e4) / 100,
            heapGrowthMB: Math.round((heapAfter - heapBefore) / 1e4) / 100,
          };
          return report.spec;
        },
      );

      await check(
        'the same 756 pages with a question asked right away: how long the question waits',
        async () => {
          await tidy();
          // Forget the text that was read, then open the document anew: nothing is cached.
          await reader.evaluate(
            `new Promise((resolve, reject) => { const open = indexedDB.open('subthread-reader'); open.onerror = () => reject(open.error); open.onsuccess = () => { const db = open.result; const tx = db.transaction('pageText', 'readwrite'); tx.objectStore('pageText').clear(); tx.oncomplete = () => { db.close(); resolve(true); }; }; })`,
          );
          await openByDrop(reader, resolve(projectDir, 'tests/fixtures/text.pdf'));
          await sleep(500);
          await reader.evaluate(`(() => {
            window.__said = [];
            window.__saidTimer = setInterval(() => {
              const text = ${SHADOW}?.querySelector('.st-preparing')?.textContent;
              if (text && window.__said.at(-1) !== text) window.__said.push(text);
            }, 15);
            return true;
          })()`);
          const requests = calls.length;
          await openByDrop(reader, specPdf, { timeout: 120000 });
          const opened = Date.now();
          // A page of running text, a few pages in.
          await toPage(12);
          // A real file wraps some lines in marked-content spans: take a plain line on screen.
          const line = await reader.evaluate(`(() => {
            const view = document.querySelector('.rd-viewer').getBoundingClientRect();
            const span = [...document.querySelectorAll('.pdfViewer .page[data-page-number="12"] .textLayer span')].find((s) => {
              const b = s.getBoundingClientRect();
              return s.children.length === 0 && s.textContent.trim().length > 30 && b.top > view.top + 60 && b.bottom < view.bottom - 60;
            });
            const b = span.getBoundingClientRect();
            return { x1: b.left + 2, x2: b.right - 2, y: b.top + b.height / 2 };
          })()`);
          await reader.evaluate(`(getSelection().removeAllRanges(), true)`);
          await dragBox({ x: line.x1, y: line.y }, { x: line.x2, y: line.y });
          await reader.waitFor(shown('.st-toolbar'), { label: 'selection toolbar', timeout: 5000 });
          const asked = Date.now();
          await clickIn('.st-toolbar button', 'Explain');
          await answered(1, 180000);
          const waitedMs = Date.now() - asked;
          const said = await reader.evaluate(`(clearInterval(window.__saidTimer), window.__said)`);
          const first = Number(/(\d+) of 756$/.exec(said[0] ?? '')?.[1] ?? 756);
          const message = firstMessage(calls.at(-1).body);
          const related = relatedPages(message.related);
          const tags = pageTags(message.text);
          expect(calls.length === requests + 1, 'one request, after the reading');
          expect(
            said.length > 0 &&
              said.every((text) => /^Reading the document… \d+ of 756$/.test(text)),
            'the popover counted the pages of this document: ' + said.slice(0, 2),
          );
          expect(tags.includes(12) && tags.length > 10, 'the nearby pages are around page 12');
          expect(
            related.every((n) => n < tags[0] || n > tags.at(-1)),
            'related pages come from outside them: ' + related.slice(0, 6),
          );
          report.specAsked = {
            askedMsAfterOpen: asked - opened,
            pagesReadWhenAsked: first,
            waitedMs,
            nearby: [tags[0], tags.at(-1)],
            related: related.length,
            bodyBytes: calls.at(-1).bodyBytes,
          };
          return report.specAsked;
        },
      );
    }
  } catch (error) {
    report.fatal = String(error?.stack ?? error).slice(0, 1500);
  } finally {
    await chrome.close().catch(() => {});
  }
  return suite;
}
