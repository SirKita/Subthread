// Shared pieces of the real-Chrome checks: where things live, how to find Chrome, and a tiny
// check runner that records pass, fail or skip with a few facts per check.
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
/** The unpacked build under test (`pnpm build`). */
export const extDir = resolve(projectDir, '.output/chrome-mv3');
/** PDFs written by scripts/fixtures.mjs, committed. */
export const fixtures = resolve(projectDir, 'tests/fixtures');
/** Optional third-party sample PDFs, not committed (see README.md). */
export const optionalSamples = resolve(projectDir, 'tests/chrome/samples');
/**
 * Profiles, screenshots, generated samples and the report. Inside the project on purpose:
 * Chrome refuses to read through a stored file handle under AppData, which is where the system
 * temp folder lives on Windows.
 */
export const workDir = resolve(projectDir, '.output/chrome-check');
export const shots = resolve(workDir, 'shots');

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;

/**
 * Poll `probe` (it may be async) until it returns something truthy, and return that: the twin
 * of a page's `waitFor` for what is asked of Chrome itself, such as the list of open tabs. A
 * timeout names what was waited for; `label` may be a function, called then, so that the
 * message can say how far things got.
 */
export async function waitUntil(probe, { timeout = 15000, interval = 50, label }) {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - started > timeout) {
      throw new Error('timeout waiting for: ' + (typeof label === 'function' ? label() : label));
    }
    await sleep(interval);
  }
}

/**
 * A clean directory under the work dir: `name`, emptied. A folder that cannot be emptied is
 * still in use: on a busy machine the Chrome of the run before takes minutes to end after it
 * was told to, and until then it holds its profile (Windows answers EPERM). Waiting for that
 * would stall a run that follows another at once, so such a folder is left alone, a sibling
 * `name.<time>` is used for this run, and the next run that can removes what was left.
 */
export function freshDir(name) {
  mkdirSync(workDir, { recursive: true });
  const remove = (dir) => {
    try {
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES'].includes(error.code)) throw error;
      return false;
    }
  };
  // Siblings that earlier runs left behind, now free.
  for (const entry of readdirSync(workDir)) {
    if (entry.startsWith(`${name}.`) && /^\d+$/.test(entry.slice(name.length + 1))) {
      remove(resolve(workDir, entry));
    }
  }
  const dir = resolve(workDir, remove(resolve(workDir, name)) ? name : `${name}.${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Path of the Chrome to drive: CHROME_PATH, or the usual install location. */
export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
  ].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error('Chrome not found. Set CHROME_PATH to the chrome executable.');
  return found;
}

export function expect(condition, message) {
  if (!condition) throw new Error('expected: ' + message);
}

/** The texts of `--grep`: the checks a run is judged by. Empty means every check. */
let wantedTitles = [];
/** Set once by run.mjs, before the suites run. */
export function selectChecks(texts) {
  wantedTitles = [...texts];
}
const isSelected = (title) =>
  wantedTitles.length === 0 || wantedTitles.some((text) => title.includes(text));

/**
 * A named group of checks. `check` runs one and never throws: a failure is recorded and the
 * next check still runs. Progress goes to stderr so stdout stays clean for the summary.
 *
 * With `--grep` every check still runs, because the checks of a suite build on each other (one
 * opens the document the next one reads). Only the selected ones are judged: `judged` and
 * `failed` hold those, `results` holds all of them.
 */
export function createSuite(name) {
  const results = [];
  const progress = (...parts) => console.error(new Date().toISOString().slice(14, 23), ...parts);
  return {
    name,
    results,
    /** Free-form facts about the run (browser version, network summary, timings). */
    facts: {},
    progress,
    async check(title, fn) {
      const started = Date.now();
      progress('…', title);
      try {
        const detail = (await fn()) ?? {};
        results.push({ title, status: 'pass', ms: Date.now() - started, detail });
        progress('PASS', `${Date.now() - started}ms`);
      } catch (error) {
        const message = String(error?.message ?? error).slice(0, 900);
        results.push({ title, status: 'fail', ms: Date.now() - started, error: message });
        progress('FAIL', `${Date.now() - started}ms`, message.slice(0, 300));
      }
    },
    skip(title, reason) {
      results.push({ title, status: 'skip', ms: 0, reason });
      progress('SKIP', title, '|', reason);
    },
    /** The checks this run is judged by: all of them, or those `--grep` selected. */
    get judged() {
      return results.filter((r) => isSelected(r.title));
    },
    get failed() {
      return results.filter((r) => r.status === 'fail' && isSelected(r.title));
    },
  };
}
