// Driving the shared toolbar and popover inside the reader page, for the suites that ask side
// questions there: the fake API stream, reading a request body, and the clicks and waits.
import sharp from 'sharp';
import { expect, sleep } from './harness.mjs';
import { dragSelect } from './reader-page.mjs';

export const UI = `document.querySelector('subthread-ui')`;
export const SHADOW = `${UI}.shadowRoot`;

export const ANSWER = ['A first side answer ', 'about the page.'];
export const FOLLOW_UP = ['A follow-up ', 'answer.'];

/** A Messages API stream that answers with `pieces`, one text delta each. */
export function answerEvents(pieces, usage) {
  return [
    { type: 'message_start', message: { usage: { input_tokens: 40, output_tokens: 1, ...usage } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...pieces.map((text) => ({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    })),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 6 } },
    { type: 'message_stop' },
  ];
}

export const normalize = (text) => text.replace(/\s+/g, ' ').trim();
export const pageTags = (text) =>
  [...text.matchAll(/<page number="(\d+)"/g)].map((m) => Number(m[1]));
/**
 * The blocks of a request's first message, in a form that is easy to assert on. The message is
 * the document part (labelled page images, then the document block, which carries the first
 * cache breakpoint) followed by the selection part (which ends with the second).
 */
export function firstMessage(body) {
  const content = body.messages[0].content;
  const documentAt = content.findIndex((block) => block.cache_control);
  const stable = content.slice(0, documentAt + 1);
  const last = content.at(-1);
  return {
    content,
    /** Everything up to and including the document block. */
    stable,
    /** The page images (not a region's crop). */
    images: stable.filter((block) => block.type === 'image'),
    kinds: content.map((block) => block.type),
    /** The text of the document block. */
    text: content[documentAt].text,
    /**
     * The text of the block with pages from elsewhere in the document, which follows the
     * document block when there are any; null otherwise.
     */
    related: content[documentAt + 1]?.text?.startsWith('[Pages from elsewhere')
      ? content[documentAt + 1].text
      : null,
    /** The text of the last block: the selection and what is asked. */
    selection: last.text,
    breakpoints: content.flatMap((block, index) => (block.cache_control ? [index] : [])),
    last,
  };
}

/**
 * Helpers bound to one reader page. `calls` is the list of intercepted API requests (see
 * interceptApi in cdp.mjs).
 */
export function uiDriver(reader, calls) {
  const shown = (selector) => `!!${SHADOW}.querySelector(${JSON.stringify(selector)})`;
  const uiText = (selector) =>
    reader.evaluate(
      `[...${SHADOW}.querySelectorAll(${JSON.stringify(selector)})].map((n) => n.textContent)`,
    );
  const uiRect = (selector) =>
    reader.evaluate(`(() => {
      const el = ${SHADOW}.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
    })()`);
  const clickIn = async (selector, text) => {
    const at = await reader.evaluate(`(() => {
      const el = [...${SHADOW}.querySelectorAll(${JSON.stringify(selector)})].find((n) => n.textContent.trim() === ${JSON.stringify(text)} || n.title === ${JSON.stringify(text)});
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    })()`);
    if (!at) throw new Error(`no ${selector} "${text}" in the popover UI`);
    await reader.clickAt(at.x, at.y);
  };
  const colours = (selector) =>
    reader.evaluate(`(() => {
      const style = getComputedStyle(${SHADOW}.querySelector(${JSON.stringify(selector)}));
      return { background: style.backgroundColor, color: style.color };
    })()`);
  const viewer = () =>
    reader.evaluate(`({
      scrollTop: Math.round(document.querySelector('.rd-viewer').scrollTop),
      zoom: document.querySelector('.rd-zoom-value')?.textContent ?? '',
      page: document.querySelector('.rd-page-input')?.value ?? '',
      theme: document.documentElement.dataset.theme,
      hostTheme: ${UI}?.getAttribute('data-theme') ?? null,
    })`);
  /** Close whatever is open and drop the selection, so a check starts from a quiet page. */
  const tidy = async () => {
    await reader.front();
    await reader.key('Escape', { code: 'Escape', keyCode: 27 });
    await reader.evaluate(`(getSelection().removeAllRanges(), true)`);
    await reader.waitFor(`!${shown('.st-popover')} && !${shown('.st-toolbar')}`, {
      label: 'no popover and no toolbar',
      timeout: 5000,
    });
  };
  /** Drag over one line of page text and wait for the Explain / Ask toolbar. */
  const select = async (spanIndex, pageNumber = 1) => {
    // Pressing the mouse on text that is already selected would drag that text instead.
    await reader.evaluate(`(getSelection().removeAllRanges(), true)`);
    const line = await dragSelect(reader, spanIndex, pageNumber);
    await reader.waitFor(shown('.st-toolbar'), { label: 'selection toolbar', timeout: 5000 });
    const highlight = normalize(await reader.evaluate(`getSelection().toString()`));
    const rect = await reader.evaluate(
      `(() => { const b = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: b.left, y: b.top, right: b.right, bottom: b.bottom }; })()`,
    );
    return { line, highlight, rect };
  };
  /** Wait until `count` answers are on screen and the popover is ready for a follow-up. */
  const answered = (count, timeout = 30000) =>
    reader.waitFor(
      `${SHADOW}.querySelectorAll('.st-answer').length === ${count} && ${shown('.st-footer button')}`,
      { label: `answer ${count}`, timeout },
    );
  const inputFocused = () =>
    reader.waitFor(`${SHADOW}.activeElement?.classList.contains('st-question') === true`, {
      label: 'question input focused',
      timeout: 5000,
    });
  const ask = async (question) => {
    await inputFocused();
    await reader.type(question);
    await reader.key('Enter', { code: 'Enter', keyCode: 13 });
  };
  /** Select, press Explain and return the request it made once the answer is shown. */
  const explain = async (spanIndex, pageNumber = 1, timeout = 30000) => {
    const before = calls.length;
    const selection = await select(spanIndex, pageNumber);
    await clickIn('.st-toolbar button', 'Explain');
    await answered(1, timeout);
    expect(calls.length === before + 1, 'one request for one Explain');
    return { ...selection, call: calls.at(-1), body: calls.at(-1).body };
  };
  const pageTexts = () =>
    reader.evaluate(
      `new Promise((resolve, reject) => { const open = indexedDB.open('subthread-reader'); open.onerror = () => reject(open.error); open.onsuccess = () => { const db = open.result; const get = db.transaction('pageText').objectStore('pageText').getAll(); get.onsuccess = () => { db.close(); resolve(get.result.map((r) => ({ docId: r.docId, page: r.page, hasText: r.hasText, chars: r.text.length }))); }; }; })`,
    );
  /** Every saved thread in the reader's database, most recently updated first. */
  const storedThreads = () =>
    reader.evaluate(
      `new Promise((resolve, reject) => { const open = indexedDB.open('subthread-reader'); open.onerror = () => reject(open.error); open.onsuccess = () => { const db = open.result; const get = db.transaction('threads').objectStore('threads').getAll(); get.onsuccess = () => { db.close(); resolve(get.result.sort((a, b) => b.updatedAt - a.updatedAt)); }; }; })`,
    );
  const decode = async (block) => {
    const bytes = Buffer.from(block.source.data, 'base64');
    const meta = await sharp(bytes).metadata();
    const stats = await sharp(bytes).greyscale().stats();
    return {
      format: meta.format,
      width: meta.width,
      height: meta.height,
      bytes: bytes.length,
      mean: Math.round(stats.channels[0].mean),
      min: stats.channels[0].min,
      tokens: Math.ceil(meta.width / 28) * Math.ceil(meta.height / 28),
    };
  };
  const regionMode = () =>
    reader.evaluate(`({
      on: document.querySelector('.rd-viewer').classList.contains('rd-region-mode'),
      pressed: [...document.querySelectorAll('.rd-toolbar button')].find((b) => b.title === 'Select region')?.getAttribute('aria-pressed'),
      band: !!document.querySelector('.rd-region-band'),
    })`);
  /** Drag a rectangle with the real mouse; `during` runs while the button is still down. */
  const dragBox = async (from, to, during) => {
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
        x: from.x + ((to.x - from.x) * i) / 6,
        y: from.y + ((to.y - from.y) * i) / 6,
        button: 'left',
        buttons: 1,
      });
    }
    const seen = during ? await during() : null;
    await reader.mouse('mouseReleased', to.x, to.y);
    await sleep(250);
    return seen;
  };
  return {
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
  };
}
