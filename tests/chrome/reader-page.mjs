// Helpers for driving the reader page like a user, shared by the suites that open PDFs.
import { basename } from 'node:path';
import { sleep } from './harness.mjs';

/** True once pdf.js has finished painting page n (data-loaded alone only means "started"). */
export const rendered = (n) =>
  `(() => { const p = document.querySelector('.pdfViewer .page[data-page-number="${n}"]'); return !!p && p.dataset.loaded === 'true' && !p.classList.contains('loadingIcon') && !!p.querySelector('.canvasWrapper canvas'); })()`;
export const anyRendered = `[...document.querySelectorAll('.pdfViewer .page[data-loaded="true"]')].some((p) => !p.classList.contains('loadingIcon') && p.querySelector('.canvasWrapper canvas'))`;

export async function mounted(page) {
  await page.waitFor(
    `!!document.querySelector('.rd-toolbar') && !!document.querySelector('.rd-viewer') && (!!document.querySelector('.rd-empty') || !!document.querySelector('.rd-name')?.textContent)`,
    { label: 'reader mounted' },
  );
}
export const named = (name) =>
  `document.querySelector('.rd-name')?.textContent === ${JSON.stringify(name)}`;
/** Drop a file and wait until its first page is painted. Returns ms from drop to paint. */
export async function openByDrop(page, file, { timeout = 60000 } = {}) {
  const t0 = Date.now();
  await page.dropFiles([file]);
  await page.waitFor(`${named(basename(file))} && ${rendered(1)}`, {
    timeout,
    interval: 20,
    label: 'open ' + basename(file),
  });
  return Date.now() - t0;
}
/** A real click on the element with that text or title, scrolled into view first if needed. */
export async function clickText(page, selector, text) {
  const r = await page.evaluate(`(() => {
  const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((n) => n.textContent.trim() === ${JSON.stringify(text)} || n.title === ${JSON.stringify(text)});
  if (!e) return null;
  e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const b = e.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
})()`);
  if (!r) throw new Error(`no ${selector} with text/title "${text}"`);
  await page.clickAt(r.x, r.y);
}
export const clickTitle = (page, title) => clickText(page, '.rd-toolbar button', title);

/** The long lines of a page's text layer, as an expression for the page: the lines to select. */
export const longLines = (pageNumber) =>
  `[...document.querySelectorAll('.pdfViewer .page[data-page-number="${pageNumber}"] .textLayer span')].filter((s) => s.textContent.trim().length > 30)`;

export async function goToPage(page, n) {
  await page.click('.rd-page-input');
  await page.type(String(n));
  await page.key('Enter', { code: 'Enter', keyCode: 13 });
}

/**
 * Select one line of page text with a real mouse drag: the `spanIndex`-th long line of page
 * `pageNumber`, which must be on screen. Returns where the drag went and the line's text.
 *
 * Waits for that line first. A painted page (what `openByDrop` and `rendered` wait for) has no
 * text layer yet: pdf.js fetches the text after the canvas is drawn and attaches the layer
 * when all of it is there, some 30 ms later on a quiet machine and much later on a busy one.
 */
export async function dragSelect(page, spanIndex, pageNumber = 1) {
  const lines = longLines(pageNumber);
  await page.waitFor(`${lines}.length > ${spanIndex}`, {
    timeout: 20000,
    interval: 20,
    label: `line ${spanIndex + 1} in the text layer of page ${pageNumber}`,
  });
  const line = await page.evaluate(`(() => {
  const spans = ${lines};
  const b = spans[${spanIndex}].getBoundingClientRect();
  return { x1: b.left + 2, x2: b.right - 2, y: b.top + b.height / 2, text: spans[${spanIndex}].textContent };
})()`);
  await page.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: line.x1,
    y: line.y,
    button: 'none',
    buttons: 0,
  });
  await page.mouse('mousePressed', line.x1, line.y);
  for (let i = 1; i <= 8; i++) {
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: line.x1 + ((line.x2 - line.x1) * i) / 8,
      y: line.y,
      button: 'left',
      buttons: 1,
    });
  }
  await page.mouse('mouseReleased', line.x2, line.y);
  await sleep(300);
  return line;
}
