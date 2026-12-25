// Minimal Chrome DevTools Protocol driver over --remote-debugging-pipe, for checking the
// unpacked extension build in a real (headless) Chrome with a throwaway profile.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({
  chromePath,
  extDir,
  profileDir,
  windowSize = [1280, 900],
  extraArgs = [],
}) {
  const child = spawn(
    chromePath,
    [
      '--headless=new',
      `--user-data-dir=${profileDir}`,
      '--remote-debugging-pipe',
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      `--window-size=${windowSize.join(',')}`,
      ...extraArgs,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] },
  );
  const toBrowser = child.stdio[3];
  const fromBrowser = child.stdio[4];
  /** Resolves when the browser process has ended. */
  const exited = new Promise((resolve) => child.once('exit', resolve));
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));

  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  let buf = Buffer.alloc(0);
  const send = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      const msg = { id: ++nextId, method, params };
      if (sessionId) msg.sessionId = sessionId;
      pending.set(msg.id, { res, rej, method });
      toBrowser.write(JSON.stringify(msg) + '\0');
    });
  fromBrowser.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    let i;
    while ((i = buf.indexOf(0)) >= 0) {
      const msg = JSON.parse(buf.subarray(0, i).toString('utf8'));
      buf = buf.subarray(i + 1);
      const p = msg.id ? pending.get(msg.id) : undefined;
      if (p) {
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(`${p.method}: ${JSON.stringify(msg.error)}`));
        else p.res(msg.result);
      } else {
        for (const l of listeners) l(msg);
      }
    }
  });

  const version = await send('Browser.getVersion');
  const loaded = await send('Extensions.loadUnpacked', { path: extDir });
  const extensionId = loaded.id;

  // ---- network + console log across every target we attach to ----
  const requests = []; // { url, target, type, id }
  const logs = [];
  const sessions = new Map(); // sessionId -> { type, url }
  const text = (args) =>
    (args || [])
      .map((a) => a.value ?? a.description ?? a.unserializableValue ?? a.type)
      .join(' ')
      .slice(0, 500);
  listeners.add((msg) => {
    const p = msg.params || {};
    const who = sessions.get(msg.sessionId)?.type ?? 'browser';
    if (msg.method === 'Target.attachedToTarget') {
      const info = p.targetInfo || {};
      sessions.set(p.sessionId, { type: info.type, url: info.url });
      // Child targets (workers) start paused: switch on logging, then let them run.
      send('Network.enable', {}, p.sessionId).catch(() => {});
      send('Runtime.enable', {}, p.sessionId).catch(() => {});
      send(
        'Target.setAutoAttach',
        { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
        p.sessionId,
      ).catch(() => {});
      send('Runtime.runIfWaitingForDebugger', {}, p.sessionId).catch(() => {});
    } else if (msg.method === 'Network.requestWillBeSent') {
      requests.push({ url: p.request.url, target: who, type: p.type, id: p.requestId });
    } else if (msg.method === 'Network.webSocketCreated') {
      requests.push({ url: p.url, target: who, type: 'WebSocket' });
    } else if (msg.method === 'Runtime.consoleAPICalled') {
      logs.push(`[${who} console.${p.type}] ${text(p.args)}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails || {};
      logs.push(`[${who} exception] ${(d.exception?.description || d.text || '').slice(0, 500)}`);
    } else if (msg.method === 'Log.entryAdded') {
      logs.push(
        `[${who} log.${p.entry?.level}] ${String(p.entry?.text).slice(0, 400)} ${p.entry?.url ?? ''}`,
      );
    }
  });

  async function attach(targetId) {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    return sessionId;
  }

  /** Attach to the extension's service worker so its requests are logged too. */
  async function attachServiceWorker() {
    for (let i = 0; i < 50; i++) {
      const { targetInfos } = await send('Target.getTargets');
      const sw = targetInfos.find(
        (t) => t.type === 'service_worker' && t.url.includes(extensionId),
      );
      if (sw) {
        const sessionId = await attach(sw.targetId);
        sessions.set(sessionId, { type: 'service_worker', url: sw.url });
        await send('Network.enable', {}, sessionId);
        await send('Runtime.enable', {}, sessionId);
        return page(sessionId, sw.targetId);
      }
      await sleep(100);
    }
    return null;
  }

  /**
   * Answer every request the extension makes to the Anthropic API ourselves, so the checks need
   * no key and no network. `respond(request)` returns `{ status?, events }`: `events` are the
   * server-sent events of a Messages API stream. Each intercepted request is recorded with its
   * parsed JSON body. Call with the service worker page from attachServiceWorker().
   */
  async function interceptApi(worker, respond) {
    const calls = [];
    await send(
      'Fetch.enable',
      { patterns: [{ urlPattern: 'https://api.anthropic.com/*' }] },
      worker.sessionId,
    );
    listeners.add((msg) => {
      if (msg.method !== 'Fetch.requestPaused' || msg.sessionId !== worker.sessionId) return;
      const { requestId, request } = msg.params;
      void (async () => {
        let text = request.postData;
        if (text === undefined && request.hasPostData) {
          // Large bodies (page images) are not inlined in the event.
          const got = await send(
            'Network.getRequestPostData',
            { requestId: msg.params.networkId },
            worker.sessionId,
          ).catch(() => null);
          text = got?.postData;
        }
        let body;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = null;
        }
        const call = {
          url: request.url,
          method: request.method,
          headers: request.headers,
          body,
          bodyBytes: text?.length ?? 0,
        };
        calls.push(call);
        const { status = 200, events = [], json } = (await respond(call, calls.length)) ?? {};
        const payload = json
          ? JSON.stringify(json)
          : events
              .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
              .join('');
        await send(
          'Fetch.fulfillRequest',
          {
            requestId,
            responseCode: status,
            responseHeaders: [
              { name: 'content-type', value: json ? 'application/json' : 'text/event-stream' },
            ],
            body: Buffer.from(payload, 'utf8').toString('base64'),
          },
          worker.sessionId,
        ).catch(() => {});
      })();
    });
    return calls;
  }

  function page(sessionId, targetId) {
    const s = (method, params) => send(method, params, sessionId);
    const api = {
      sessionId,
      targetId,
      send: s,
      async evaluate(expression, { awaitPromise = true } = {}) {
        const r = await s('Runtime.evaluate', {
          expression,
          awaitPromise,
          returnByValue: true,
          userGesture: true,
        });
        if (r.exceptionDetails) {
          throw new Error(
            'evaluate failed: ' +
              (r.exceptionDetails.exception?.description || r.exceptionDetails.text) +
              '\n  in: ' +
              expression.slice(0, 200),
          );
        }
        return r.result?.value;
      },
      /** Poll `expression` until it is truthy; returns its value. */
      async waitFor(expression, { timeout = 15000, interval = 50, label } = {}) {
        const t0 = Date.now();
        for (;;) {
          const value = await api.evaluate(expression);
          if (value) return value;
          if (Date.now() - t0 > timeout)
            throw new Error('timeout waiting for: ' + (label || expression.slice(0, 160)));
          await sleep(interval);
        }
      },
      async rect(selector) {
        const r = await api.evaluate(
          `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`,
        );
        if (!r) throw new Error('no element: ' + selector);
        return r;
      },
      async mouse(type, x, y, extra = {}) {
        await s('Input.dispatchMouseEvent', {
          type,
          x,
          y,
          button: 'left',
          buttons: type === 'mouseReleased' ? 0 : 1,
          clickCount: 1,
          ...extra,
        });
      },
      async clickAt(x, y) {
        await s('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x,
          y,
          button: 'none',
          buttons: 0,
        });
        await api.mouse('mousePressed', x, y);
        await api.mouse('mouseReleased', x, y);
      },
      async click(selector) {
        const r = await api.rect(selector);
        await api.clickAt(r.x + r.w / 2, r.y + r.h / 2);
      },
      /** A real key press. modifiers: 1 alt, 2 ctrl, 4 meta, 8 shift. */
      async key(key, { code = '', keyCode = 0, modifiers = 0, text } = {}) {
        const base = {
          key,
          code,
          windowsVirtualKeyCode: keyCode,
          nativeVirtualKeyCode: keyCode,
          modifiers,
        };
        await s('Input.dispatchKeyEvent', {
          type: text ? 'keyDown' : 'rawKeyDown',
          ...base,
          ...(text ? { text } : {}),
        });
        await s('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      },
      async type(str) {
        for (const ch of str)
          await api.key(ch, { text: ch, keyCode: ch.toUpperCase().charCodeAt(0) });
      },
      async wheel(x, y, deltaY, modifiers = 0, deltaX = 0) {
        await s('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x,
          y,
          deltaX,
          deltaY,
          modifiers,
          button: 'none',
          buttons: 0,
        });
      },
      /** Drop real files from disk at (x, y), as a user dragging from the file manager. */
      async dropFiles(files, x = 640, y = 450) {
        const data = { items: [], files, dragOperationsMask: 1 };
        await s('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data });
        await s('Input.dispatchDragEvent', { type: 'dragOver', x, y, data });
        await s('Input.dispatchDragEvent', { type: 'drop', x, y, data });
      },
      async screenshot(file) {
        const { data } = await s('Page.captureScreenshot', { format: 'png' });
        writeFileSync(file, Buffer.from(data, 'base64'));
        return file;
      },
      /**
       * Run `fn` while the element `elementExpression` evaluates to is forced into a pseudo
       * state such as "hover", so its computed style can be read without moving the mouse.
       */
      async withPseudo(elementExpression, pseudo, fn) {
        await s('DOM.enable', {});
        await s('CSS.enable', {});
        await s('DOM.getDocument', { depth: 0 });
        const { result } = await s('Runtime.evaluate', { expression: elementExpression });
        if (!result?.objectId) throw new Error('no element for ' + elementExpression);
        const { nodeId } = await s('DOM.requestNode', { objectId: result.objectId });
        await s('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [pseudo] });
        try {
          return await fn();
        } finally {
          await s('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] }).catch(() => {});
        }
      },
      /** Make this the visible tab: a background tab gets no animation frames, so pdf.js does not paint. */
      async front() {
        await s('Page.bringToFront', {});
      },
      async reload() {
        await s('Page.bringToFront', {});
        await s('Page.reload', {});
      },
      async close() {
        await send('Target.closeTarget', { targetId });
      },
    };
    return api;
  }

  /** Open an extension page in a new tab with network, console and worker logging on. */
  async function openPage(path) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const sessionId = await attach(targetId);
    sessions.set(sessionId, { type: 'page', url: path });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Log.enable', {}, sessionId);
    await send('Network.enable', {}, sessionId);
    await send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
      sessionId,
    );
    const p = page(sessionId, targetId);
    await send('Page.navigate', { url: `chrome-extension://${extensionId}/${path}` }, sessionId);
    return p;
  }

  /**
   * End Chrome and wait until its process is gone, so that the profile folder is free again
   * when this returns. Chrome is asked to close first, which also ends the processes it
   * started; it is killed only if that takes too long. On a machine under heavy load even a
   * killed Chrome can outlive both waits: `freshDir` in harness.mjs copes with the profile
   * that is then still held.
   */
  async function close() {
    const gone = (ms) => Promise.race([exited.then(() => true), sleep(ms).then(() => false)]);
    // The answer may never come: Chrome can be gone before it has sent it.
    send('Browser.close').catch(() => {});
    if (await gone(5000)) return;
    child.kill();
    await gone(10000);
  }

  /**
   * Open `url` in a new tab, answering every request that matches `pattern` with `html`
   * ourselves, so a content script can be exercised on its real origin without the network.
   */
  async function openFakeSite(url, pattern, html) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const sessionId = await attach(targetId);
    sessions.set(sessionId, { type: 'site', url });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Network.enable', {}, sessionId);
    await send('Fetch.enable', { patterns: [{ urlPattern: pattern }] }, sessionId);
    const body = Buffer.from(html, 'utf8').toString('base64');
    listeners.add((msg) => {
      if (msg.method !== 'Fetch.requestPaused' || msg.sessionId !== sessionId) return;
      const isDocument = msg.params.resourceType === 'Document';
      send(
        'Fetch.fulfillRequest',
        {
          requestId: msg.params.requestId,
          responseCode: isDocument ? 200 : 404,
          responseHeaders: [
            { name: 'content-type', value: isDocument ? 'text/html; charset=utf-8' : 'text/plain' },
          ],
          body: isDocument ? body : '',
        },
        sessionId,
      ).catch(() => {});
    });
    const p = page(sessionId, targetId);
    await send('Page.navigate', { url }, sessionId);
    return p;
  }

  return {
    send,
    version: version.product,
    extensionId,
    openPage,
    openFakeSite,
    attachServiceWorker,
    interceptApi,
    requests,
    logs,
    close,
    stderr: () => stderr,
    sessions,
  };
}
