// Real-Chrome check that the claude.ai UI looks the same as before a change to the shared
// stylesheet: the content script runs on a stand-in page served at the claude.ai origin, the
// Anthropic API is answered by this script, and the computed colours of every part of the
// toolbar and popover are compared, in light and in dark, with a stored baseline.
//
//   node tests/chrome/run.mjs claude            compare with claude-colours.json
//   node tests/chrome/run.mjs claude --record   rewrite the baseline (only when a colour
//                                               change on claude.ai is intended)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';
import { createSuite, expect, extDir, findChrome, freshDir, shots, sleep } from './harness.mjs';

const BASELINE = resolve(dirname(fileURLToPath(import.meta.url)), 'claude-colours.json');
const SITE = 'https://claude.ai/chat/11111111-2222-3333-4444-555555555555';
const SHADOW = `document.querySelector('subthread-ui').shadowRoot`;
const PROPS = [
  'color',
  'background-color',
  'border-top-color',
  'border-bottom-color',
  'border-left-color',
  'box-shadow',
  'text-decoration-color',
  'outline-color',
  'opacity',
];

const fakeHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Stand-in chat</title><style>body{font:16px/1.6 system-ui;margin:40px;max-width:900px}</style></head><body><article><p id="text">Supercalifragilistic expialidocious antidisestablishmentarianism and a rather long highlighted phrase for the header. ${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(12)}</p></article></body></html>`;

/** A Messages API stream: one sentence of text with one cited web page. */
const ANSWER_EVENTS = [
  { type: 'message_start', message: { usage: { input_tokens: 40, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'A short side answer.' },
  },
  {
    type: 'content_block_delta',
    index: 0,
    delta: {
      type: 'citations_delta',
      citation: {
        type: 'web_search_result_location',
        url: 'https://example.com/page',
        title: 'Example',
        encrypted_index: 'x',
        cited_text: 'A short side answer.',
      },
    },
  },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 6 } },
  { type: 'message_stop' },
];

export async function run({ record = false } = {}) {
  const suite = createSuite('claude');
  const { check } = suite;
  mkdirSync(shots, { recursive: true });
  const chrome = await launch({
    chromePath: findChrome(),
    extDir,
    profileDir: freshDir('profile-claude'),
  });
  suite.facts.browser = chrome.version;

  try {
    const worker = await chrome.attachServiceWorker();
    await worker.evaluate(
      `chrome.storage.local.set({ settings: { apiKey: 'sk-ant-not-a-real-key' } })`,
    );
    const calls = await chrome.interceptApi(worker, (call) => {
      const last = call.body?.messages?.at(-1)?.content;
      if (typeof last === 'string' && last.includes('please fail')) {
        return {
          status: 401,
          json: {
            type: 'error',
            error: { type: 'authentication_error', message: 'invalid x-api-key' },
          },
        };
      }
      return { events: ANSWER_EVENTS };
    });

    /** Computed colours of the first element matching `selector` in our shadow root. */
    const colours = (site, selector) =>
      site.evaluate(`(() => {
        const el = ${SHADOW}.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const style = getComputedStyle(el);
        return Object.fromEntries(${JSON.stringify(PROPS)}.map((prop) => [prop, style.getPropertyValue(prop)]));
      })()`);

    /** Walk the UI through its states in one colour scheme and collect every part's colours. */
    async function walk(scheme) {
      const seen = {};
      const site = await chrome.openFakeSite(SITE, 'https://claude.ai/*', fakeHtml);
      try {
        await site.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value: scheme }],
        });
        await site.waitFor(`!!document.querySelector('subthread-ui')`, {
          label: 'content script mounted',
        });
        await sleep(400);
        expect(
          (await site.evaluate(
            `document.querySelector('subthread-ui').hasAttribute('data-theme')`,
          )) === false,
          'claude.ai sets no data-theme attribute on the host',
        );
        const snap = async (state, selectors) => {
          for (const entry of selectors) {
            const [selector, pseudo] = entry.split('@');
            const key = `${state} | ${entry}`;
            seen[key] = pseudo
              ? await site.withPseudo(
                  `${SHADOW}.querySelector(${JSON.stringify(selector)})`,
                  pseudo,
                  () => colours(site, selector),
                )
              : await colours(site, selector);
          }
        };
        const select = async () => {
          const r = await site.rect('#text');
          await site.mouse('mousePressed', r.x + 2, r.y + 12);
          for (let i = 1; i <= 8; i++) {
            await site.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: r.x + 2 + 70 * i,
              y: r.y + 12,
              button: 'left',
              buttons: 1,
            });
          }
          await site.mouse('mouseReleased', r.x + 562, r.y + 12);
          await site.waitFor(`!!${SHADOW}.querySelector('.st-toolbar')`, {
            label: 'selection toolbar',
          });
        };
        const clickIn = async (selector, text) => {
          const at = await site.evaluate(`(() => {
            const el = [...${SHADOW}.querySelectorAll(${JSON.stringify(selector)})].find((n) => ${JSON.stringify(text ?? null)} === null || n.textContent.trim() === ${JSON.stringify(text ?? '')} || n.title === ${JSON.stringify(text ?? '')});
            if (!el) return null;
            const b = el.getBoundingClientRect();
            return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
          })()`);
          if (!at) throw new Error(`no ${selector} "${text}"`);
          await site.clickAt(at.x, at.y);
        };
        const ask = async (question) => {
          await site.waitFor(
            `${SHADOW}.activeElement?.classList.contains('st-question') === true`,
            { label: 'question input focused' },
          );
          await site.type(question);
          await site.key('Enter', { code: 'Enter', keyCode: 13 });
        };

        await select();
        await snap('toolbar', ['.st-toolbar', '.st-toolbar button', '.st-toolbar button@hover']);

        await clickIn('.st-toolbar button', 'Ask');
        await site.waitFor(`!!${SHADOW}.querySelector('.st-popover')`, { label: 'popover' });
        await snap('ask', [
          '.st-popover',
          '.st-header',
          '.st-highlight',
          '.st-icon',
          '.st-icon@hover',
          '.st-reader',
          '.st-close',
          '.st-close@hover',
          '.st-body',
          '.st-question',
          '.st-question@focus',
        ]);

        await ask('What is this');
        await site.waitFor(`!!${SHADOW}.querySelector('.st-footer button')`, {
          label: 'first answer',
        });
        await snap('answer', [
          '.st-q',
          '.st-answer',
          '.st-sources',
          '.st-sources-label',
          '.st-sources a',
          '.st-sources a@hover',
          '.st-footer',
          '.st-footer button',
          '.st-footer button@hover',
        ]);

        await ask('And then');
        await site.waitFor(
          `${SHADOW}.querySelectorAll('.st-answer').length === 2 && !!${SHADOW}.querySelector('.st-footer button')`,
          { label: 'second answer' },
        );
        await snap('follow-up', ['.st-exchange + .st-exchange']);
        if (scheme === 'dark') await site.screenshot(resolve(shots, '30-claude-dark-answer.png'));

        await clickIn('.st-header button', 'History');
        await site.waitFor(`!!${SHADOW}.querySelector('.st-history-row')`, {
          label: 'history list',
        });
        await snap('history', [
          '.st-history-item',
          '.st-history-row',
          '.st-history-row@hover',
          '.st-history-highlight',
          '.st-history-snippet',
          '.st-history-time',
          '.st-history-footer',
          '.st-history-footer button',
        ]);

        await clickIn('.st-header button', 'Close');
        await site.waitFor(`!${SHADOW}.querySelector('.st-popover')`, { label: 'popover closed' });
        await select();
        await clickIn('.st-toolbar button', 'Ask');
        await ask('please fail');
        await site.waitFor(`!!${SHADOW}.querySelector('.st-error button')`, {
          label: 'error state',
        });
        await snap('error', ['.st-error p', '.st-error button', '.st-error button@hover']);
        if (scheme === 'light') await site.screenshot(resolve(shots, '31-claude-light-error.png'));
      } finally {
        await site.close().catch(() => {});
      }
      return seen;
    }

    const now = {};
    await check(
      'claude.ai UI walk in light: toolbar, ask, answer, follow-up, history, error',
      async () => {
        now.light = await walk('light');
        const missing = Object.entries(now.light)
          .filter(([, value]) => value === null)
          .map(([key]) => key);
        expect(missing.length === 0, 'every part was found: missing ' + missing.join(', '));
        return { parts: Object.keys(now.light).length };
      },
    );
    await check('claude.ai UI walk in dark', async () => {
      now.dark = await walk('dark');
      const missing = Object.entries(now.dark)
        .filter(([, value]) => value === null)
        .map(([key]) => key);
      expect(missing.length === 0, 'every part was found: missing ' + missing.join(', '));
      return { parts: Object.keys(now.dark).length };
    });

    await check('claude.ai requests: plain string content and no cache_control', async () => {
      const first = calls[0]?.body;
      expect(calls.length >= 4, 'the stand-in API was called: ' + calls.length);
      expect(typeof first.messages[0].content === 'string', 'chat content is still a plain string');
      expect(!JSON.stringify(first).includes('cache_control'), 'no cache_control in chat requests');
      expect(
        calls.every((call) => call.url === 'https://api.anthropic.com/v1/messages'),
        'only the Messages endpoint',
      );
      return { calls: calls.length, firstBodyKeys: Object.keys(first) };
    });

    await check(
      'a data-theme attribute on the host forces the theme, whatever the OS says',
      async () => {
        const site = await chrome.openFakeSite(SITE, 'https://claude.ai/*', fakeHtml);
        try {
          const os = (value) =>
            site.send('Emulation.setEmulatedMedia', {
              features: [{ name: 'prefers-color-scheme', value }],
            });
          const force = (theme) =>
            site.evaluate(
              theme
                ? `document.querySelector('subthread-ui').setAttribute('data-theme', '${theme}')`
                : `document.querySelector('subthread-ui').removeAttribute('data-theme')`,
            );
          const toolbar = async () => JSON.stringify(await colours(site, '.st-toolbar'));
          await os('light');
          await site.waitFor(`!!document.querySelector('subthread-ui')`, {
            label: 'content script mounted',
          });
          await sleep(400);
          const r = await site.rect('#text');
          await site.mouse('mousePressed', r.x + 2, r.y + 12);
          for (let i = 1; i <= 8; i++) {
            await site.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: r.x + 2 + 70 * i,
              y: r.y + 12,
              button: 'left',
              buttons: 1,
            });
          }
          await site.mouse('mouseReleased', r.x + 562, r.y + 12);
          await site.waitFor(`!!${SHADOW}.querySelector('.st-toolbar')`, {
            label: 'selection toolbar',
          });

          const light = JSON.stringify(now.light['toolbar | .st-toolbar']);
          const dark = JSON.stringify(now.dark['toolbar | .st-toolbar']);
          const seen = { osLight: await toolbar() };
          await force('dark');
          seen.osLightForcedDark = await toolbar();
          await os('dark');
          await force('light');
          seen.osDarkForcedLight = await toolbar();
          await force(null);
          seen.osDark = await toolbar();
          expect(light !== dark, 'the two themes differ');
          expect(seen.osLight === light && seen.osDark === dark, 'no attribute follows the OS');
          expect(seen.osLightForcedDark === dark, 'data-theme="dark" forces dark on a light OS');
          expect(seen.osDarkForcedLight === light, 'data-theme="light" forces light on a dark OS');
          return { states: Object.keys(seen) };
        } finally {
          await site.close().catch(() => {});
        }
      },
    );

    if (record) {
      await check('baseline recorded', async () => {
        expect(now.light && now.dark, 'both walks completed');
        writeFileSync(BASELINE, JSON.stringify(now, null, 2) + '\n');
        return { file: BASELINE };
      });
    } else if (!existsSync(BASELINE)) {
      suite.skip(
        'claude.ai colours equal the baseline',
        'no baseline file; run with --record once',
      );
    } else {
      await check('claude.ai colours equal the baseline in light and dark', async () => {
        const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
        const differences = [];
        for (const scheme of ['light', 'dark']) {
          const keys = new Set([
            ...Object.keys(baseline[scheme] ?? {}),
            ...Object.keys(now[scheme] ?? {}),
          ]);
          for (const key of keys) {
            const before = JSON.stringify(baseline[scheme]?.[key] ?? null);
            const after = JSON.stringify(now[scheme]?.[key] ?? null);
            if (before !== after) differences.push(`${scheme} | ${key}: ${before} became ${after}`);
          }
        }
        expect(
          differences.length === 0,
          differences.length + ' differences: ' + differences.slice(0, 6).join(' ; '),
        );
        return { compared: Object.keys(baseline.light).length + Object.keys(baseline.dark).length };
      });
    }
  } catch (error) {
    suite.facts.fatal = String(error?.stack ?? error);
  }

  suite.facts.logs = chrome.logs.slice(-20);
  await chrome.close();
  return suite;
}
