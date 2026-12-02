// Real-Chrome checks for side questions in the PDF reader (Phase 8a): a text highlight gets
// Explain / Ask, the request carries the page window as images and text, follow-ups reuse the
// first message, and nothing leaves the extension except calls to the Messages endpoint. The
// Anthropic API is answered by this script, so no key and no network are needed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';
import {
  createSuite,
  expect,
  extDir,
  findChrome,
  fixtures,
  freshDir,
  near,
  projectDir,
  shots,
  sleep,
  workDir,
} from './harness.mjs';
import { clickText, goToPage, mounted, openByDrop, rendered } from './reader-page.mjs';
import {
  ANSWER,
  answerEvents,
  firstMessage,
  FOLLOW_UP,
  pageTags,
  SHADOW,
  uiDriver,
} from './reader-ui.mjs';

const CTRL = 2;
const API = 'https://api.anthropic.com/v1/messages';
const COLOURS = resolve(dirname(fileURLToPath(import.meta.url)), 'claude-colours.json');

// The one document prompt, verbatim from the Phase 8b brief, with web search on.
const SYSTEM =
  'You are a helper for quick side questions, built into a PDF reader. The user is reading a document and has highlighted a passage or selected a region of a page; they want a quick side answer without leaving the page. When they ask for an explanation, explain the passage or region as it is used in this document, in 2–3 plain sentences. If it is a term, define it as it is used here. If it is a claim, say what it means and why it matters here. If it is a figure, table or equation, say what it shows and how to read it. When they ask a question, answer it concisely: at most 5 sentences, unless the question clearly needs more. Write plain prose only: no headers, no bullet points, no markdown, no LaTeX, no preamble, and do not restate the passage or refer to it as "the highlighted passage"; just answer directly. Use the document pages you are given to interpret the selection and the question. If they do not settle the meaning, answer from your own knowledge: do not hedge, and do not tell the user to verify something you already know. Use web search only when the answer depends on current, recent, or verifiable specifics (news, prices, versions, named people or organizations, dates, or claims you would otherwise be guessing at). When you search, keep the answer as short as before and cite sources. Answer in the language of the user\'s question. When there is no question, answer in the language of the document.';
const EXPLAIN_INSTRUCTION = 'Explain the highlight as used in this document.';

export async function run() {
  const suite = createSuite('ask');
  const report = suite.facts;
  mkdirSync(shots, { recursive: true });

  // The 600-page sample is generated once and kept between runs (the reader suite uses it too).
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
  const mixedPdf = resolve(fixtures, 'mixed-sizes.pdf');

  const chrome = await launch({
    chromePath: findChrome(),
    extDir,
    profileDir: freshDir('profile-ask'),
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
    const setSettings = (patch) =>
      worker.evaluate(
        `chrome.storage.local.get('settings').then((r) => chrome.storage.local.set({ settings: { ...(r.settings ?? {}), ...${JSON.stringify(patch)} } }))`,
      );
    await setSettings({ apiKey: 'sk-ant-not-a-real-key' });

    // Every call to the API is answered here. `gate`, when set, holds the answer back so the
    // waiting state can be looked at.
    let gate = null;
    const calls = await chrome.interceptApi(worker, async (call) => {
      if (gate) await gate;
      const followUp = (call.body?.messages?.length ?? 1) > 1;
      return followUp
        ? { events: answerEvents(FOLLOW_UP, { cache_read_input_tokens: 2100 }) }
        : { events: answerEvents(ANSWER, { cache_creation_input_tokens: 2100 }) };
    });

    reader = await chrome.openPage('reader.html');
    await mounted(reader);
    await reader.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    });
    // Keep what the page hands to console.debug, exactly as it was given.
    await reader.evaluate(
      `(() => { window.__debug = []; const original = console.debug.bind(console); console.debug = (...args) => { window.__debug.push(args); original(...args); }; return true; })()`,
    );

    const {
      shown,
      uiText,
      uiRect,
      clickIn,
      colours,
      viewer,
      tidy,
      select,
      answered,
      inputFocused,
      ask,
      explain,
      pageTexts,
      storedThreads,
      decode,
      regionMode,
      dragBox,
    } = uiDriver(reader, calls);
    const tabs = async (path) =>
      (await chrome.send('Target.getTargets')).targetInfos.filter(
        (t) => t.type === 'page' && t.url.startsWith(EXT + path),
      );

    // ---------- selection, and nothing sent before the user asks ----------
    let first = null; // the Explain request of the text fixture, reused by later checks
    let firstHighlight = '';

    await check(
      'a text selection shows Explain / Ask; nothing is read or sent before a click',
      async () => {
        await openByDrop(reader, textPdf);
        await sleep(400);
        const selection = await select(3);
        const toolbar = await uiRect('.st-toolbar');
        const s = await viewer();
        const texts = await pageTexts();
        expect(
          JSON.stringify(await uiText('.st-toolbar button')) === '["Explain","Ask"]',
          'toolbar offers Explain and Ask',
        );
        expect(selection.highlight.length > 20, 'the highlight is the dragged line');
        expect(
          toolbar.y >= selection.rect.bottom && toolbar.y - selection.rect.bottom < 20,
          `the toolbar sits right under the selection: ${toolbar.y} vs ${selection.rect.bottom}`,
        );
        expect(s.hostTheme === s.theme, 'the UI host carries the reader theme: ' + s.hostTheme);
        expect(calls.length === 0, 'no API request before Explain or a question');
        expect(texts.length === 0, 'no page text is extracted before a request needs it');
        firstHighlight = selection.highlight;
        return { highlightChars: selection.highlight.length, hostTheme: s.hostTheme };
      },
    );

    // ---------- Explain ----------
    await check('Explain: waiting state, then the fake stream arrives in the popover', async () => {
      let release;
      gate = new Promise((r) => (release = r));
      const selectionRect = await reader.evaluate(
        `(() => { const b = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: b.left, y: b.top, right: b.right, bottom: b.bottom }; })()`,
      );
      await clickIn('.st-toolbar button', 'Explain');
      await reader.waitFor(shown('.st-popover'), { label: 'popover', timeout: 5000 });
      // The request is on its way but unanswered: the popover waits.
      for (let i = 0; i < 200 && calls.length === 0; i++) await sleep(50);
      expect(calls.length === 1, 'Explain made one request');
      const waiting = await reader.evaluate(
        `({ pending: ${shown('.st-pending')}, answers: ${SHADOW}.querySelectorAll('.st-answer').length, toolbar: ${shown('.st-toolbar')} })`,
      );
      const popover = await uiRect('.st-popover');
      release();
      gate = null;
      await answered(1);
      const answer = (await uiText('.st-answer'))[0];
      const header = await reader.evaluate(
        `[...${SHADOW}.querySelectorAll('.st-header button')].map((b) => b.title)`,
      );
      const headerText = (await uiText('.st-highlight'))[0];
      const view = await reader.evaluate(`({ w: innerWidth, h: innerHeight })`);
      await reader.screenshot(resolve(shots, '40-ask-explain-light.png'));
      expect(waiting.pending && waiting.answers === 0, 'the waiting dots show until the answer');
      expect(!waiting.toolbar, 'the toolbar is gone once the popover is open');
      expect(answer === ANSWER.join(''), 'the streamed pieces form the answer: ' + answer);
      expect(
        JSON.stringify(header) === '["History","Settings","Close"]',
        'History, Settings and Close; no PDF reader button in the reader: ' + header,
      );
      expect(
        firstHighlight.startsWith(headerText.replace(/…$/, '').trim().slice(0, 20)),
        'the header shows the highlight',
      );
      const gapBelow = popover.y - selectionRect.bottom;
      const gapAbove = selectionRect.y - popover.bottom;
      expect(
        (gapBelow >= 0 && gapBelow < 24) || (gapAbove >= 0 && gapAbove < 24),
        `the popover is anchored to the selection: below by ${gapBelow}, above by ${gapAbove}`,
      );
      expect(
        popover.x >= 0 && popover.right <= view.w && popover.y >= 0 && popover.bottom <= view.h,
        'the popover is inside the window',
      );
      first = calls[0];
      return { answer, headerButtons: header, popover };
    });

    await check(
      'Explain request: current page image first, document block with page tags, the highlight',
      async () => {
        expect(first, 'the Explain request was captured');
        const body = first.body;
        const message = firstMessage(body);
        const image = await decode(message.images[0]);
        expect(first.url === API && first.method === 'POST', 'POST to the Messages endpoint');
        expect(
          body.model === 'claude-haiku-5-5' && body.stream === true,
          'default model, streaming',
        );
        expect(body.messages.length === 1 && body.messages[0].role === 'user', 'one user message');
        expect(
          JSON.stringify(message.kinds) === '["text","image","text","text"]',
          'label, image, document, selection: ' + message.kinds,
        );
        expect(
          message.content[0].text === 'Page 1 (the page the user is reading):',
          'the image is announced as the page being read: ' + message.content[0].text,
        );
        expect(
          message.images[0].source.type === 'base64' &&
            message.images[0].source.media_type === 'image/webp' &&
            image.format === 'webp',
          'the page image is base64 WebP',
        );
        expect(
          Math.max(image.width, image.height) === 1568 &&
            near(image.width / image.height, 595 / 842, 0.002),
          `long edge 1568 px, A4 proportions: ${image.width} x ${image.height}`,
        );
        expect(image.mean > 200 && image.min < 100, 'the image is a light page with ink on it');
        const text = message.text;
        expect(
          text.startsWith('<document name="text.pdf" pages="3">\n<page number="1">Page 1 of 3'),
          'the document block opens with name, page count and page 1: ' + text.slice(0, 70),
        );
        expect(JSON.stringify(pageTags(text)) === '[1,2,3]', 'pages 1 to 3, each in a page tag');
        expect(
          text.includes('</page>\n<page number="2">Page 2 of 3') &&
            text.includes('</page>\n<page number="3">Page 3 of 3'),
          'each page tag holds that page text',
        );
        expect(!text.includes('[Only page'), 'no range line when every page is included');
        expect(text.endsWith('</page>\n</document>'), 'the document block ends with the document');
        expect(
          message.selection ===
            `<highlight page="1">${firstHighlight}</highlight>\n\n${EXPLAIN_INSTRUCTION}`,
          'the last block is the highlight with its page, then the instruction: ' +
            message.selection.slice(-140),
        );
        expect(
          JSON.stringify(message.breakpoints) === '[2,3]' &&
            JSON.stringify(message.last.cache_control) === '{"type":"ephemeral"}' &&
            JSON.stringify(body).split('cache_control').length === 3,
          'two cache breakpoints: the document block and the last block: ' + message.breakpoints,
        );
        expect(body.system === SYSTEM, 'the one document prompt, verbatim');
        expect(
          JSON.stringify(body.tools) ===
            '[{"type":"web_search_20250305","name":"web_search","max_uses":3}]',
          'web search follows the setting (on by default): ' + JSON.stringify(body.tools),
        );
        expect(
          first.headers['x-api-key'] === 'sk-ant-not-a-real-key' ||
            first.headers['X-Api-Key'] === 'sk-ant-not-a-real-key',
          'the key travels only in the request header',
        );
        // A copy for the status report: text shortened, image data elided.
        const sample = JSON.parse(JSON.stringify(body));
        for (const block of sample.messages[0].content) {
          if (block.type === 'image')
            block.source.data = `[${block.source.data.length} base64 characters]`;
          else block.text = block.text.replace(/(<page number="\d+">[^<]{60})[^<]*/g, '$1 […]');
        }
        writeFileSync(resolve(workDir, 'ask-request.json'), JSON.stringify(sample, null, 2));
        report.firstRequest = { bytes: first.bodyBytes, image };
        return { bodyBytes: first.bodyBytes, image, bodyKeys: Object.keys(body) };
      },
    );

    // ---------- follow-ups ----------
    await check(
      'a follow-up resends the identical first message and uses the Ask prompt',
      async () => {
        await ask('Why does it matter');
        await answered(2);
        await ask('And in one word');
        await answered(3);
        expect(calls.length === 3, 'two more requests: ' + calls.length);
        const [one, two, three] = calls.map((call) => call.body);
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        expect(same(two.messages[0], one.messages[0]), 'follow-up 1 resends message 1 unchanged');
        expect(same(three.messages[0], one.messages[0]), 'follow-up 2 resends message 1 unchanged');
        expect(
          JSON.stringify(two.messages.map((m) => m.role)) === '["user","assistant","user"]' &&
            two.messages[1].content === ANSWER.join('') &&
            two.messages[2].content === 'Why does it matter',
          'the thread follows as plain turns',
        );
        expect(
          three.messages.length === 5 &&
            three.messages[3].content === FOLLOW_UP.join('') &&
            three.messages[4].content === 'And in one word',
          'the second follow-up extends the thread',
        );
        expect(
          one.system === SYSTEM && two.system === SYSTEM,
          'a follow-up after an Explain uses the same system prompt',
        );
        expect(
          three.system === two.system && same(three.tools, two.tools),
          'tools and system stay the same between follow-ups, so the cached prefix is read',
        );
        expect(
          same(three.messages.slice(0, 3), two.messages),
          'each request is the previous one plus the new turns',
        );
        const shownThread = {
          questions: await uiText('.st-q'),
          answers: await uiText('.st-answer'),
        };
        expect(
          same(shownThread.answers, [ANSWER.join(''), FOLLOW_UP.join(''), FOLLOW_UP.join('')]),
          'three answers in the popover',
        );
        expect(shownThread.questions.includes('Why does it matter'), 'the questions are shown');
        return {
          requests: calls.length,
          firstMessageBytes: JSON.stringify(one.messages[0]).length,
        };
      },
    );

    await check(
      'after each answer the console gets usage counters only; the thread is saved as a reference',
      async () => {
        const debug = await reader.evaluate(`window.__debug`);
        const stored = await worker.evaluate(
          `chrome.storage.local.get(null).then((all) => Object.keys(all))`,
        );
        const texts = await pageTexts();
        expect(debug.length === 3, 'one console.debug per answer: ' + debug.length);
        const keys = 'cacheRead,cacheWrite,images,input,output,pages';
        for (const [label, counters, ...rest] of debug) {
          expect(label === '[subthread] reader answer' && rest.length === 0, 'label and counters');
          expect(Object.keys(counters).sort().join(',') === keys, 'only the six counters');
          expect(
            Object.values(counters).every((value) => typeof value === 'number'),
            'every counter is a number',
          );
        }
        expect(
          JSON.stringify(debug[0][1]) ===
            '{"input":40,"output":6,"cacheRead":0,"cacheWrite":2100,"images":1,"pages":3}',
          'first answer: ' + JSON.stringify(debug[0][1]),
        );
        expect(
          debug[1][1].cacheRead === 2100 && debug[1][1].cacheWrite === 0,
          'the follow-up reports the cache read: ' + JSON.stringify(debug[1][1]),
        );
        const leaked = chrome.logs.filter(
          (line) =>
            line.includes(firstHighlight.slice(0, 24)) ||
            line.includes(ANSWER[0]) ||
            line.includes('Why does it matter') ||
            line.includes('Page 1 of 3'),
        );
        expect(leaked.length === 0, 'no console line carries user or document text: ' + leaked);
        expect(
          JSON.stringify(stored) === '["settings"]',
          'reader threads do not go to chrome.storage: ' + stored,
        );
        // The thread of this popover is in the reader's own database, as a reference only.
        const threads = await storedThreads();
        const thread = threads[0];
        expect(threads.length === 1, 'one thread for one popover: ' + threads.length);
        expect(
          Object.keys(thread).sort().join(',') ===
            'createdAt,docId,exchanges,id,kind,mode,page,quote,rects,updatedAt',
          'a reference: ' + Object.keys(thread).sort(),
        );
        expect(
          thread.kind === 'text' &&
            thread.page === 1 &&
            thread.quote === firstHighlight &&
            /^[0-9a-f]{64}$/.test(thread.docId) &&
            thread.rects.length >= 1 &&
            thread.rects.every((r) => r.length === 4 && r.every((n) => typeof n === 'number')),
          'page, kind, quote and rects in PDF points',
        );
        expect(
          thread.exchanges.length === 3 &&
            thread.exchanges[0].answer === ANSWER.join('') &&
            thread.exchanges[1].question === 'Why does it matter',
          'the exchanges of the popover',
        );
        const serialized = JSON.stringify(thread);
        expect(
          !serialized.includes('Page 1 of 3') && serialized.length < 2000,
          'no page text and no image bytes in the stored thread: ' + serialized.length + ' chars',
        );
        report.storedThread = thread;
        expect(
          texts.length === 3 && texts.every((t) => t.hasText && t.chars > 500),
          'the text of the three pages the request used is cached',
        );
        return { counters: debug.map((entry) => entry[1]), storageKeys: stored };
      },
    );

    // ---------- popover behaviour ----------
    await check('the popover drags, and closes on Escape and on an outside click', async () => {
      const before = await uiRect('.st-popover');
      const grip = await uiRect('.st-highlight');
      const from = { x: grip.x + grip.w / 2, y: grip.y + grip.h / 2 };
      const delta = { x: before.x > 240 ? -120 : 120, y: before.y > 200 ? -60 : 60 };
      await reader.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: from.x,
        y: from.y,
        button: 'none',
        buttons: 0,
      });
      await reader.mouse('mousePressed', from.x, from.y);
      for (let i = 1; i <= 6; i++) {
        await reader.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: from.x + (delta.x * i) / 6,
          y: from.y + (delta.y * i) / 6,
          button: 'left',
          buttons: 1,
        });
      }
      await reader.mouse('mouseReleased', from.x + delta.x, from.y + delta.y);
      await sleep(200);
      const after = await uiRect('.st-popover');
      const stillOpen = await reader.evaluate(shown('.st-popover'));
      await reader.key('Escape', { code: 'Escape', keyCode: 27 });
      await sleep(300);
      const afterEscape = await reader.evaluate(shown('.st-popover'));

      await select(4);
      await clickIn('.st-toolbar button', 'Ask');
      await reader.waitFor(shown('.st-popover'), { label: 'popover', timeout: 5000 });
      const open = await uiRect('.st-popover');
      const view = await reader.evaluate(`({ w: innerWidth, h: innerHeight })`);
      const outside = [
        { x: 30, y: view.h - 30 },
        { x: view.w - 40, y: view.h - 30 },
        { x: 30, y: 140 },
      ].find((p) => p.x < open.x || p.x > open.right || p.y < open.y || p.y > open.bottom);
      await reader.clickAt(outside.x, outside.y);
      await sleep(300);
      const afterOutside = await reader.evaluate(shown('.st-popover'));
      expect(
        near(after.x - before.x, delta.x, 2) && near(after.y - before.y, delta.y, 2),
        `dragging the header moves the popover by the drag: ${after.x - before.x}, ${after.y - before.y}`,
      );
      expect(stillOpen && !afterEscape, 'Escape closes the popover');
      expect(!afterOutside, 'a click outside closes the popover');
      expect(calls.length === 3, 'opening Ask and closing sent nothing');
      return { movedBy: [after.x - before.x, after.y - before.y], outsideClickAt: outside };
    });

    await check(
      'reader shortcuts and scrolling keys do nothing while the popover input has focus',
      async () => {
        await tidy();
        await reader.evaluate(
          `(() => { window.__picker = 0; window.__realPicker = window.showOpenFilePicker; window.showOpenFilePicker = () => { window.__picker++; return Promise.reject(new DOMException('cancelled', 'AbortError')); }; window.__keys = []; window.__onKey = (e) => window.__keys.push([e.key, e.ctrlKey, e.defaultPrevented]); window.addEventListener('keydown', window.__onKey); return true; })()`,
        );
        await select(5);
        await clickIn('.st-toolbar button', 'Ask');
        await inputFocused();
        const before = await viewer();
        await reader.key('PageDown', { code: 'PageDown', keyCode: 34 });
        await reader.key('ArrowDown', { code: 'ArrowDown', keyCode: 40 });
        await reader.key('End', { code: 'End', keyCode: 35 });
        await reader.key('=', { code: 'Equal', keyCode: 187, modifiers: CTRL });
        await reader.key('-', { code: 'Minus', keyCode: 189, modifiers: CTRL });
        await reader.key('0', { code: 'Digit0', keyCode: 48, modifiers: CTRL });
        await reader.key('o', { code: 'KeyO', keyCode: 79, modifiers: CTRL });
        await sleep(500);
        const during = await viewer();
        const picker = await reader.evaluate(`window.__picker`);
        const keys = await reader.evaluate(`window.__keys`);
        const stillFocused = await reader.evaluate(
          `${SHADOW}.activeElement?.classList.contains('st-question') === true`,
        );
        // The same keys work again once the popover is closed.
        await reader.key('Escape', { code: 'Escape', keyCode: 27 });
        await reader.waitFor(`!${shown('.st-popover')}`, {
          label: 'popover closed',
          timeout: 5000,
        });
        await reader.key('=', { code: 'Equal', keyCode: 187, modifiers: CTRL });
        await sleep(400);
        const zoomed = await viewer();
        await reader.key('o', { code: 'KeyO', keyCode: 79, modifiers: CTRL });
        await sleep(300);
        const pickerAfter = await reader.evaluate(`window.__picker`);
        await reader.key('0', { code: 'Digit0', keyCode: 48, modifiers: CTRL });
        await sleep(400);
        const reset = await viewer();
        await reader.evaluate(
          `(() => { window.showOpenFilePicker = window.__realPicker; window.removeEventListener('keydown', window.__onKey); return true; })()`,
        );
        expect(
          during.scrollTop === before.scrollTop && during.page === before.page,
          `PageDown, ArrowDown and End do not scroll the document: ${before.scrollTop} then ${during.scrollTop}`,
        );
        expect(during.zoom === before.zoom, 'Ctrl with =, - and 0 do not zoom: ' + during.zoom);
        expect(picker === 0, 'Ctrl+O does not open the file picker');
        const ctrl = keys.filter((k) => k[1]);
        expect(
          ctrl.length === 4 && ctrl.every((k) => k[2] === true),
          'the Ctrl shortcuts are still claimed, so the browser does not zoom the page',
        );
        expect(stillFocused, 'focus stays in the question input');
        expect(
          parseInt(zoomed.zoom) > parseInt(before.zoom) && pickerAfter === 1,
          `with the popover closed the shortcuts act again: ${zoomed.zoom}, picker ${pickerAfter}`,
        );
        expect(reset.zoom === before.zoom, 'zoom is back to where it was');
        return { zoom: [before.zoom, during.zoom, zoomed.zoom], scrollTop: during.scrollTop };
      },
    );

    await check('Ask: the typed question is what the first message asks', async () => {
      await tidy();
      const selection = await select(6);
      await clickIn('.st-toolbar button', 'Ask');
      const idle = calls.length;
      await sleep(600);
      expect(calls.length === idle, 'opening Ask sends nothing until a question is submitted');
      await ask('What is this line about');
      await answered(1);
      const body = calls.at(-1).body;
      const message = firstMessage(body);
      expect(body.system === SYSTEM, 'the same document prompt for Ask');
      expect(
        message.selection ===
          `<highlight page="1">${selection.highlight}</highlight>\n\nWhat is this line about`,
        'the question takes the place of the Explain instruction: ' + message.selection.slice(-120),
      );
      const before = firstMessage(first.body);
      expect(
        JSON.stringify(message.stable) === JSON.stringify(before.stable) &&
          message.selection !== before.selection,
        'a second question on the same page: byte-identical through the document block',
      );
      expect(message.content[0].text === 'Page 1 (the page the user is reading):', 'page label');
      expect((await uiText('.st-q'))[0] === 'What is this line about', 'the question is shown');
      return { requests: calls.length };
    });

    await check(
      'the selection stays tinted from the toolbar on, and the tint goes when the popover closes unsaved',
      async () => {
        await tidy();
        const tints = () =>
          reader.evaluate(`[...document.querySelectorAll('.rd-marks .rd-mark-tint[data-pending="true"]')].map((e) => {
            const b = e.getBoundingClientRect();
            const style = getComputedStyle(e);
            return { pending: e.dataset.pending === 'true', page: Number(e.closest('.page').dataset.pageNumber), x: b.left, y: b.top, w: b.width, h: b.height, colour: style.backgroundColor, events: getComputedStyle(e.parentElement).pointerEvents };
          })`);
        const before = await tints();
        const selection = await select(4);
        const atToolbar = await tints();
        await clickIn('.st-toolbar button', 'Ask');
        await inputFocused();
        const nativeSelection = await reader.evaluate(`getSelection().toString().length`);
        const atPopover = await tints();
        await reader.key('=', { code: 'Equal', keyCode: 187, modifiers: CTRL });
        await sleep(700);
        const zoomed = await tints();
        await reader.key('0', { code: 'Digit0', keyCode: 48, modifiers: CTRL });
        await sleep(500);
        // Focus is in the popover, so the zoom keys are not the reader's: nothing moved.
        await reader.key('Escape', { code: 'Escape', keyCode: 27 });
        await reader.waitFor(`!${shown('.st-popover')}`, {
          label: 'popover closed',
          timeout: 5000,
        });
        await sleep(200);
        const after = await tints();
        // Saved threads keep their own tints; this is about the selection being asked about.
        expect(before.length === 0, 'no pending tint before anything is selected');
        expect(
          atToolbar.length === 1 && atToolbar[0].pending && atToolbar[0].page === 1,
          'one pending tint on the page once the toolbar shows: ' + JSON.stringify(atToolbar),
        );
        const tint = atToolbar[0];
        const width = selection.rect.right - selection.rect.x;
        expect(
          near(tint.x, selection.rect.x, 3) &&
            near(tint.y, selection.rect.y, 3) &&
            near(tint.w, width, 4),
          `the tint lies on the selected line: ${JSON.stringify(tint)} against ${JSON.stringify(selection.rect)}`,
        );
        expect(tint.events === 'none', 'the overlay takes no pointer events');
        expect(
          /rgba?\(/.test(tint.colour) && tint.colour !== 'rgba(0, 0, 0, 0)',
          'it has a colour',
        );
        expect(
          atPopover.length === 1 && near(atPopover[0].y, tint.y, 1),
          'the tint stays when focus moves to the popover',
        );
        expect(zoomed.length === 1, 'and through key presses in the popover');
        expect(after.length === 0, 'closing the popover without an answer removes it');
        return { tint, nativeSelectionCharsWhilePopoverOpen: nativeSelection };
      },
    );

    await check('scrolling or zooming removes the toolbar', async () => {
      await tidy();
      await select(3);
      const view = await reader.evaluate(`({ w: innerWidth, h: innerHeight })`);
      await reader.wheel(view.w / 2, view.h / 2, 160, 0);
      await sleep(400);
      const afterScroll = await reader.evaluate(shown('.st-toolbar'));
      const selectionKept = (await reader.evaluate(`getSelection().toString().length`)) > 0;
      await reader.evaluate(`(document.querySelector('.rd-viewer').scrollTo(0, 0), true)`);
      await sleep(400);
      await select(3);
      const zoom0 = (await viewer()).zoom;
      await reader.key('=', { code: 'Equal', keyCode: 187, modifiers: CTRL });
      await sleep(500);
      const zoom1 = (await viewer()).zoom;
      const afterZoom = await reader.evaluate(shown('.st-toolbar'));
      await reader.key('0', { code: 'Digit0', keyCode: 48, modifiers: CTRL });
      await sleep(500);
      expect(!afterScroll, 'the toolbar goes when the page scrolls under it');
      expect(zoom1 !== zoom0 && !afterZoom, 'the toolbar goes when the zoom changes');
      return { selectionKeptAfterScroll: selectionKept, zoom: [zoom0, zoom1] };
    });

    // ---------- theme ----------
    await check('the popover follows the reader theme, not the OS', async () => {
      await tidy();
      await reader.evaluate(`(document.querySelector('.rd-viewer').scrollTo(0, 0), true)`);
      const themeButton = () =>
        reader.evaluate(
          `[...document.querySelectorAll('.rd-toolbar button')].find((b) => b.title.startsWith('Theme'))?.title`,
        );
      const openAsk = async () => {
        await select(3);
        await clickIn('.st-toolbar button', 'Ask');
        await reader.waitFor(shown('.st-popover'), { label: 'popover', timeout: 5000 });
        await sleep(200);
      };
      const snap = async () => ({
        ...(await viewer()),
        popover: await colours('.st-popover'),
        input: await colours('.st-question'),
      });
      // 1. Reader theme "system", OS light.
      await openAsk();
      const light = await snap();
      // 2. The OS turns dark while the popover is open: reader and popover follow together.
      await reader.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      });
      await sleep(500);
      const osDark = await snap();
      await reader.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'light' }],
      });
      await sleep(400);
      // 3. The reader's own toggle pins dark while the OS stays light.
      await clickText(reader, '.rd-toolbar button', await themeButton());
      await sleep(400);
      await openAsk();
      const pinnedDark = await snap();
      const osIsDark = await reader.evaluate(`matchMedia('(prefers-color-scheme: dark)').matches`);
      await reader.screenshot(resolve(shots, '41-ask-popover-dark.png'));
      // Back to "system": two more presses.
      await clickText(reader, '.rd-toolbar button', await themeButton());
      await sleep(300);
      await clickText(reader, '.rd-toolbar button', await themeButton());
      await sleep(300);
      const end = { ...(await viewer()), title: await themeButton() };

      expect(light.theme === 'light' && light.hostTheme === 'light', 'light reader, light host');
      expect(
        osDark.theme === 'dark' && osDark.hostTheme === 'dark',
        'the host attribute follows the reader theme live: ' + osDark.hostTheme,
      );
      expect(
        osDark.popover.background !== light.popover.background &&
          osDark.popover.color !== light.popover.color,
        'the open popover turns dark with the reader',
      );
      expect(
        osIsDark === false && pinnedDark.theme === 'dark' && pinnedDark.hostTheme === 'dark',
        'reader pinned dark on a light OS',
      );
      expect(
        JSON.stringify(pinnedDark.popover) === JSON.stringify(osDark.popover) &&
          JSON.stringify(pinnedDark.input) === JSON.stringify(osDark.input),
        'the popover is dark because the reader is, whatever the OS says',
      );
      if (existsSync(COLOURS)) {
        const baseline = JSON.parse(readFileSync(COLOURS, 'utf8'));
        const want = (scheme) => baseline[scheme]['ask | .st-popover']['background-color'];
        expect(
          pinnedDark.popover.background === want('dark') &&
            light.popover.background === want('light'),
          'same colours as the popover on claude.ai in each theme',
        );
      }
      expect(end.title === 'Theme: follows system' && end.theme === 'light', 'theme reset');
      return { light: light.popover, dark: pinnedDark.popover };
    });

    // ---------- context: scanned pages, windows, whole document ----------
    await check('opening another document closes the popover', async () => {
      await tidy();
      await select(3);
      await clickIn('.st-toolbar button', 'Ask');
      await reader.waitFor(shown('.st-popover'), { label: 'popover', timeout: 5000 });
      await openByDrop(reader, scannedPdf);
      await sleep(300);
      const open = await reader.evaluate(`${shown('.st-popover')} || ${shown('.st-toolbar')}`);
      expect(!open, 'the popover about the old document is gone');
      return { document: 'scanned.pdf' };
    });

    await check(
      'a scanned page is sent as an image, in page order after the current page',
      async () => {
        await tidy();
        const { body } = await explain(3);
        const message = firstMessage(body);
        const scan = await decode(message.images[1]);
        expect(
          JSON.stringify(message.kinds) === '["text","image","text","image","text","text"]',
          'two labelled images, the document, the selection: ' + message.kinds,
        );
        expect(
          message.content[0].text === 'Page 1 (the page the user is reading):' &&
            message.content[2].text === 'Page 2:',
          'the current page leads, the scanned page follows with its own label',
        );
        expect(
          message.text.includes('<page number="2" scanned="true">[sent as an image above]</page>'),
          'the scanned page is marked in the document block',
        );
        expect(
          message.text.includes('<page number="1">Page 1 of 3') &&
            message.text.includes('<page number="3">Page 3 of 3'),
          'the text pages are sent as text',
        );
        expect(
          scan.format === 'webp' && Math.max(scan.width, scan.height) === 1568,
          `the scanned page is a WebP with a 1568 px long edge: ${scan.width} x ${scan.height}`,
        );
        expect(scan.min < 120 && scan.mean > 120, 'the scan shows its dark lines on paper');
        const counters = (await reader.evaluate(`window.__debug`)).at(-1)[1];
        expect(counters.images === 2 && counters.pages === 3, 'counters: 2 images, 3 pages');
        const cached = (await pageTexts()).filter((t) => !t.hasText);
        expect(
          cached.length === 1 && cached[0].page === 2,
          'page 2 is remembered as having no text',
        );
        return { scan, images: message.images.length };
      },
    );

    // ---------- region select ----------
    /** A copy of a request body for the status report: text shortened, image data elided. */
    const writeSample = (name, body) => {
      const sample = JSON.parse(JSON.stringify(body));
      for (const block of sample.messages[0].content) {
        if (block.type === 'image')
          block.source.data = `[${block.source.data.length} base64 characters]`;
        else block.text = block.text.replace(/(<page number="\d+">[^<]{60})[^<]*/g, '$1 […]');
      }
      writeFileSync(resolve(workDir, name), JSON.stringify(sample, null, 2));
    };

    await check(
      'Select region on a scanned page: crosshair, drag, Explain; stable context first, crop last',
      async () => {
        await tidy();
        await goToPage(reader, 2);
        await reader.waitFor(rendered(2), { label: 'page 2 painted', timeout: 15000 });
        await sleep(500);
        const page = await reader.rect('.pdfViewer .page[data-page-number="2"] .canvasWrapper');
        const from = { x: page.x + 120, y: Math.max(page.y, 50) + 60 };
        const to = { x: from.x + 300, y: from.y + 160 };

        // Escape leaves the mode; a slip of a few pixels is ignored and the mode stays on.
        await clickText(reader, '.rd-toolbar button', 'Select region');
        const on = await regionMode();
        const cursor = await reader.evaluate(
          `getComputedStyle(document.querySelector('.pdfViewer .page[data-page-number="2"] canvas')).cursor`,
        );
        await reader.key('Escape', { code: 'Escape', keyCode: 27 });
        const afterEscape = await regionMode();
        await clickText(reader, '.rd-toolbar button', 'Select region');
        await dragBox(from, { x: from.x + 8, y: from.y + 8 });
        const afterSlip = {
          ...(await regionMode()),
          toolbar: await reader.evaluate(shown('.st-toolbar')),
        };

        const before = calls.length;
        const mid = await dragBox(from, to, regionMode);
        await reader.waitFor(shown('.st-toolbar'), { label: 'toolbar after drag', timeout: 5000 });
        const afterPick = await regionMode();
        const toolbar = await uiRect('.st-toolbar');
        const outline = await reader.evaluate(`(() => {
          const e = document.querySelector('.pdfViewer .page[data-page-number="2"] .rd-marks .rd-mark-outline');
          if (!e) return null;
          const b = e.getBoundingClientRect();
          return { x: b.left, y: b.top, w: b.width, h: b.height, pending: e.dataset.pending };
        })()`);
        const selectedText = await reader.evaluate(`getSelection().toString().length`);
        await clickIn('.st-toolbar button', 'Explain');
        await answered(1);
        const header = (await uiText('.st-highlight'))[0];
        const answer = (await uiText('.st-answer'))[0];
        await reader.screenshot(resolve(shots, '43-ask-region.png'));

        const body = calls.at(-1).body;
        const message = firstMessage(body);
        const crop = await decode(message.content.at(-2));
        const counters = (await reader.evaluate(`window.__debug`)).at(-1)[1];
        expect(
          on.on && on.pressed === 'true' && cursor === 'crosshair',
          'the button turns on a crosshair mode: ' + JSON.stringify(on) + ' ' + cursor,
        );
        expect(!afterEscape.on && afterEscape.pressed === 'false', 'Escape cancels the mode');
        expect(afterSlip.on && !afterSlip.toolbar, 'a box under 12 px is ignored, the mode stays');
        expect(mid.band, 'a band follows the drag');
        expect(!afterPick.on && !afterPick.band, 'the mode ends when the box is released');
        expect(selectedText === 0, 'no text was selected by the drag');
        expect(
          toolbar.y >= to.y && toolbar.y - to.y < 20,
          `the toolbar is anchored under the box: ${toolbar.y} against ${to.y}`,
        );
        expect(
          outline &&
            outline.pending === 'true' &&
            near(outline.x, from.x, 3) &&
            near(outline.y, from.y, 3) &&
            near(outline.w, 300, 4) &&
            near(outline.h, 160, 4),
          'the region is outlined on the page while it is asked about: ' + JSON.stringify(outline),
        );
        expect(calls.length === before + 1 && answer === ANSWER.join(''), 'an answer streamed');
        expect(header === 'Region, page 2', 'the header names the region: ' + header);
        expect(
          JSON.stringify(message.kinds) === '["text","image","text","text","image","text"]',
          'page image, document, then label, crop and selection: ' + message.kinds,
        );
        expect(
          message.content[0].text === 'Page 2 (the page the user is reading):' &&
            message.text.startsWith('<document name="scanned.pdf" pages="3">') &&
            message.text.includes(
              '<page number="2" scanned="true">[sent as an image above]</page>',
            ),
          'the stable context comes first',
        );
        expect(
          JSON.stringify(message.breakpoints) === '[2,5]',
          'breakpoints on the document block and on the last block: ' + message.breakpoints,
        );
        expect(
          message.content.at(-3).text === 'Selected region (from page 2):' &&
            message.selection ===
              '<selection page="2" kind="region">[sent as the image above]</selection>\n\nExplain the selected region as used in this document.',
          'label, crop and the selection tag with the region instruction: ' + message.selection,
        );
        expect(
          crop.format === 'webp' && near(crop.width / crop.height, 300 / 160, 0.03),
          `the crop is a WebP with the proportions of the box: ${crop.width} x ${crop.height}`,
        );
        expect(
          Math.max(crop.width, crop.height) <= 1568 && crop.width > 600,
          'rendered from the PDF, sharper than the screen, long edge at most 1568',
        );
        expect(crop.min < 140, 'the crop shows the scanned lines, not a blank box');
        expect(body.system === SYSTEM, 'the same system prompt');
        expect(counters.images === 2 && counters.pages === 3, 'counters: page image and crop');
        report.regionRequest = { bytes: calls.at(-1).bodyBytes, crop };
        writeSample('ask-region-request.json', body);
        return { crop, outline, bodyBytes: calls.at(-1).bodyBytes };
      },
    );

    await check('a 3-page window in a long document says which pages are included', async () => {
      await tidy();
      await setSettings({ readerContext: 1 });
      await openByDrop(reader, bigPdf, { timeout: 90000 });
      await goToPage(reader, 300);
      await reader.waitFor(
        `document.querySelector('.rd-page-input')?.value === '300' && ${rendered(300)}`,
        { label: 'page 300 painted', timeout: 30000 },
      );
      await sleep(600);
      const { body, highlight } = await explain(2, 300);
      const message = firstMessage(body);
      expect(
        message.text.startsWith(
          '<document name="big-600.pdf" pages="600">\n[Only pages 299–301 of 600 are included.]\n<page number="299">',
        ),
        'the range line follows the document tag: ' + message.text.slice(0, 110),
      );
      expect(JSON.stringify(pageTags(message.text)) === '[299,300,301]', 'pages 299 to 301');
      expect(
        message.content[0].text === 'Page 300 (the page the user is reading):' &&
          message.images.length === 1,
        'one image, of page 300',
      );
      expect(
        message.selection.startsWith(`<highlight page="300">${highlight}</highlight>`),
        'the highlight names its page',
      );
      return { pages: pageTags(message.text) };
    });

    await check(
      'whole document that does not fit: as many nearby pages as fit, and the popover says which',
      async () => {
        await tidy();
        await setSettings({ readerContext: 5 });
        const started = Date.now();
        const { body } = await explain(4, 300, 90000);
        const ms = Date.now() - started;
        const message = firstMessage(body);
        const notice = await uiText('.st-request-notice');
        const tags = pageTags(message.text);
        const [from, to] = [tags[0], tags.at(-1)];
        // Phase 9: pages from elsewhere that mention the selection follow the document block.
        const related = pageTags(message.related ?? '');
        await reader.screenshot(resolve(shots, '42-ask-partial-notice.png'));
        expect(
          notice.length === 1 &&
            notice[0] ===
              `Document too large to send whole. Used pages ${from}–${to} and ${related.length} related pages.`,
          'one muted line that names the range used and counts the related pages: ' + notice,
        );
        expect(
          message.text.includes(
            `[Pages ${from}–${to} of 600 are included in full. Related pages from elsewhere follow the document.]`,
          ),
          'the request says the same range',
        );
        expect(
          related.length > 2 && related.every((n) => n < from || n > to),
          'related pages come from outside the range: ' + related.slice(0, 6),
        );
        expect(
          tags.length === to - from + 1 && tags.length > 40 && from < 300 && to > 300,
          `one unbroken range around page 300, far more than 20 pages: ${from} to ${to}`,
        );
        const [before, after] = [300 - from, to - 300];
        expect(
          before >= 2 * after - 1 && before <= 2 * after + 2,
          `about two pages before for each page after: ${before} before, ${after} after`,
        );
        expect(message.images.length === 1, 'one image, the current page');
        const counters = (await reader.evaluate(`window.__debug`)).at(-1)[1];
        expect(
          counters.pages === tags.length + related.length && counters.images === 1,
          'counters match',
        );
        // Phase 9: at this stop the text of the whole document is read, to find related pages.
        const openDoc = await reader.evaluate(`location.hash.replace('#doc=', '')`);
        const cached = (await pageTexts()).filter((t) => t.docId === openDoc).length;
        expect(cached === 600, `the text of every page is in the cache: ${cached}`);
        report.timings = { ...(report.timings ?? {}), wholeDocumentPartialMs: ms };
        report.topStop = { from, to, pages: tags.length, bodyBytes: calls.at(-1).bodyBytes };
        return { ms, from, to, pages: tags.length, pagesRead: cached };
      },
    );

    await check('whole document that fits: every page is sent and there is no notice', async () => {
      await tidy();
      await openByDrop(reader, mixedPdf);
      await sleep(400);
      const { body } = await explain(3);
      const message = firstMessage(body);
      const notice = await uiText('.st-request-notice');
      expect(
        message.text.startsWith('<document name="mixed-sizes.pdf" pages="8">\n<page number="1">'),
        'no range line: ' + message.text.slice(0, 70),
      );
      expect(JSON.stringify(pageTags(message.text)) === '[1,2,3,4,5,6,7,8]', 'all eight pages');
      expect(notice.length === 0, 'no fallback notice');
      return { pages: 8, bodyBytes: calls.at(-1).bodyBytes };
    });

    // ---------- missing key ----------
    await check('a missing API key shows the error state, and Open settings works', async () => {
      await tidy();
      await setSettings({ apiKey: '', readerContext: 2 });
      const before = calls.length;
      await select(4);
      await clickIn('.st-toolbar button', 'Explain');
      await reader.waitFor(shown('.st-error button'), { label: 'error state', timeout: 30000 });
      const error = (await uiText('.st-error p'))[0];
      const button = (await uiText('.st-error button'))[0];
      const options0 = (await tabs('options.html')).length;
      await clickIn('.st-error button', 'Open settings');
      await sleep(900);
      const optionTabs = await tabs('options.html');
      for (const tab of optionTabs) {
        await chrome.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => {});
      }
      await setSettings({ apiKey: 'sk-ant-not-a-real-key' });
      expect(error === 'API key missing or invalid', 'the existing error text: ' + error);
      expect(button === 'Open settings', 'with the Open settings button');
      expect(calls.length === before, 'no request is made without a key');
      expect(optionTabs.length === options0 + 1, 'Open settings opens the options page');
      return { error, optionsTabs: [options0, optionTabs.length] };
    });

    // ---------- options ----------
    await check('options page: the PDF context slider shows and stores its stop', async () => {
      await worker.evaluate(
        `chrome.storage.local.get('settings').then((r) => { const { readerContext, ...rest } = r.settings ?? {}; return chrome.storage.local.set({ settings: rest }); })`,
      );
      const options = await chrome.openPage('options.html');
      try {
        await options.waitFor(`document.querySelectorAll('input[type=range]').length === 2`, {
          label: 'two sliders',
        });
        const read = () =>
          options.evaluate(`(() => {
            const slider = document.querySelectorAll('input[type=range]')[1];
            const label = slider.closest('label');
            return {
              title: label.firstChild.textContent.trim(),
              stop: label.querySelector('.help.tokens').textContent,
              help: label.querySelector('.help:not(.tokens)').textContent,
              value: slider.value,
              max: slider.max,
            };
          })()`);
        const initial = await read();
        await options.evaluate(`(document.querySelectorAll('input[type=range]')[1].focus(), true)`);
        const stops = [initial.stop];
        await options.key('Home', { code: 'Home', keyCode: 36 });
        stops.unshift((await read()).stop);
        for (let i = 0; i < 5; i++) {
          await options.key('ArrowRight', { code: 'ArrowRight', keyCode: 39 });
          stops.push((await read()).stop);
        }
        await options.key('ArrowLeft', { code: 'ArrowLeft', keyCode: 37 });
        await options.key('ArrowLeft', { code: 'ArrowLeft', keyCode: 37 });
        const chosen = await read();
        await options.click('button.primary');
        await sleep(500);
        const stored = await worker.evaluate(
          `chrome.storage.local.get('settings').then((r) => r.settings?.readerContext ?? null)`,
        );
        const config = await options.evaluate(`chrome.runtime.sendMessage({ type: 'get-config' })`);
        expect(initial.title === 'PDF context', 'label: ' + initial.title);
        expect(initial.stop === '5 pages' && initial.value === '2', 'default stop: 5 pages');
        expect(
          initial.help ===
            'How many pages around your highlight are sent with each question in the PDF reader. Whole document sends everything when the document is small enough, otherwise as many nearby pages as fit.',
          'help text from the brief',
        );
        expect(
          JSON.stringify(stops) ===
            '["1 page","5 pages","3 pages","5 pages","10 pages","20 pages","Whole document"]',
          'the slider walks the six stops: ' + stops,
        );
        expect(chosen.stop === '10 pages' && stored === 3, 'Save stores the index: ' + stored);
        expect(
          config.readerContext === 3 && !('apiKey' in config),
          'get-config returns the stop and never the key',
        );
        return { stops: stops.slice(0, 1).concat(stops.slice(2)), stored };
      } finally {
        await options.close().catch(() => {});
      }
    });

    // ---------- network ----------
    await check(
      'network: only the extension itself and the Messages endpoint were contacted',
      async () => {
        const all = chrome.requests.filter(
          (r) => !r.url.startsWith('data:') && !r.url.startsWith('blob:'),
        );
        const api = all.filter((r) => r.url === API);
        const foreign = all.filter((r) => !r.url.startsWith(EXT) && r.url !== API);
        const byTarget = {};
        for (const r of all) byTarget[r.target] = (byTarget[r.target] ?? 0) + 1;
        const workers = [...chrome.sessions.values()].filter((s) => s.type === 'worker').length;
        report.network = {
          requests: all.length,
          api: api.map((r) => r.type),
          byTarget,
          pdfWorkersAttached: workers,
          files: [
            ...new Set(
              all.map((r) => r.url.replace(EXT, '').replace(/-[A-Za-z0-9_-]{8}\./, '-[hash].')),
            ),
          ],
        };
        expect(
          foreign.length === 0,
          'no request to any other origin: ' + foreign.map((r) => r.url).join(', '),
        );
        expect(
          calls.length >= 8 && calls.every((call) => call.url === API),
          'the Messages endpoint',
        );
        expect(
          api.length > 0 && api.every((r) => r.target === 'service_worker'),
          'only the background worker talks to the API',
        );
        // Chrome reports an intercepted request twice (as sent, then as answered here).
        expect(
          new Set(api.map((r) => r.id)).size === calls.length,
          `as many requests on the wire as questions asked: ${new Set(api.map((r) => r.id)).size} and ${calls.length}`,
        );
        expect(workers > 0, 'the pdf.js worker of each document was attached and observed');
        return { requests: all.length, apiCalls: calls.length, toOtherOrigins: foreign.length };
      },
    );
  } catch (error) {
    report.fatal = String(error?.stack ?? error);
  }

  report.logs = chrome.logs.slice(-30);
  await chrome.close();
  return suite;
}
