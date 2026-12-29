// One verification run of the working tree, strictly in sequence, with the raw evidence kept.
//
//   node scripts/agent/verify.mjs --label <name> [--skip-chrome]
//
// Runs `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test` and then
// `pnpm check:chrome`, one after the other, and stops at the first of the first four that
// fails. The output of each step goes, untouched, to `.agent/verify/<label>/<step>.log`, and
// `summary.json` beside them says what happened. `unit-run.json` is Vitest's own report of the
// `test` step (which files ran, and what became of every test in them) and `chrome-run.json`
// the result file of the Chrome run. A Chrome check that fails is run once more:
// if it then passes it is flaky, which is recorded but does not fail the run. A step during
// which the machine was suspended is interrupted, not failed: it is run once more from its
// start. Stdout gets a short digest, never a log. Exit code 0 on pass, 1 on fail, 2 when
// called wrongly.
//
// Node built-ins only. The decisions and their reasons: docs/architecture/agent.md.
import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { clearInterval, setInterval } from 'node:timers';
import { fileURLToPath } from 'node:url';

export const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const agentDir = resolve(projectDir, '.agent');
/** Written by tests/chrome/run.mjs on every run. */
const lastRunFile = resolve(agentDir, 'chrome/last-run.json');
const flakyLogFile = resolve(agentDir, 'flaky-log.jsonl');
/** Where Vitest's JSON reporter writes on every run of the `test` step, from the project folder. */
export const UNIT_REPORT = '.agent/unit/last-run.json';
const unitRunFile = resolve(projectDir, UNIT_REPORT);

/** The steps before Chrome, in order. Each is a script of package.json, run as `pnpm <name>`. */
export const STEPS = ['typecheck', 'lint', 'format:check', 'test'];
export const CHROME_STEP = 'check:chrome';
/** How many lines of a failure the digest shows. */
export const EXCERPT_LINES = 30;
/** A step that runs longer than this, asleep time not counted, is killed and counts as failed. */
const STEP_TIMEOUT_MS = 15 * 60_000;
const CHROME_TIMEOUT_MS = 45 * 60_000;
/** How often a running step checks the clock. */
export const HEARTBEAT_MS = 5_000;
/** A heartbeat this late, or later, means the machine was suspended meanwhile. */
export const SUSPEND_LATE_MS = 60_000;

const USAGE = 'Usage: node scripts/agent/verify.mjs --label <name> [--skip-chrome]';

// ---------- the pure parts (verify.test.mjs) ----------

/** `{ label, skipChrome }`, or `{ error }` when the arguments make no sense. */
export function parseArgs(argv) {
  let label = null;
  let skipChrome = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--label') label = argv[++i] ?? '';
    else if (argv[i] === '--skip-chrome') skipChrome = true;
    else return { error: `Unknown argument: ${argv[i]}` };
  }
  if (label === null || label === '') return { error: '--label <name> is required.' };
  // The label names a folder.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(label)) {
    return { error: `Label "${label}": letters, digits, dot, dash and underscore only.` };
  }
  return { label, skipChrome };
}

/**
 * The command line of a step: the script of package.json. `test` is also asked for Vitest's
 * JSON report beside what it prints, at a place that is the same for every run, so that the
 * line stays a constant.
 */
export const stepCommand = (name) =>
  name === 'test'
    ? `pnpm test --reporter=default --reporter=json --outputFile.json=${UNIT_REPORT}`
    : `pnpm ${name}`;

/**
 * The unit-test files of a Vitest JSON report, by their path below `root` and in that order:
 * how many of the tests in each passed, failed and were skipped (skipped, todo and pending
 * alike). `loaded` is false for a file that broke before any of its tests could run.
 */
export function unitFiles(report, root) {
  const slashed = (path) => String(path ?? '').replace(/\\/g, '/');
  const prefix = `${slashed(root).replace(/\/+$/, '')}/`;
  const files = (report?.testResults ?? []).map((result) => {
    const path = slashed(result?.name);
    const below = path.toLowerCase().startsWith(prefix.toLowerCase());
    const tests = result?.assertionResults ?? [];
    const count = (wanted) => tests.filter((test) => wanted(test?.status)).length;
    return {
      file: below ? path.slice(prefix.length) : path,
      passed: count((status) => status === 'passed'),
      failed: count((status) => status === 'failed'),
      skipped: count((status) => status !== 'passed' && status !== 'failed'),
      loaded: !(result?.status === 'failed' && tests.length === 0),
    };
  });
  return files.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** The file a step's output goes to: `check:chrome` is `check-chrome.log`. */
export const logName = (step) => step.replace(/[^A-Za-z0-9._-]+/g, '-') + '.log';

/** Where the log of a run goes that a suspend interrupted, so the rerun does not overwrite it. */
export const interruptedLogName = (step) => logName(step).replace(/\.log$/, '.interrupted.log');

/** The summary as it stands before the first step: every key present, the result not yet earned. */
export function newSummary({ label, sha, branch, dirty, startedAt }) {
  return {
    label,
    sha,
    branch,
    dirty,
    startedAt,
    endedAt: null,
    steps: [],
    suspends: [],
    chrome: { ran: false, chromeVersion: null, reruns: 0, flaky: [], failed: [] },
    result: 'fail',
  };
}

/**
 * The time of one running step, kept from its heartbeats. `tick(now)` is called for every
 * heartbeat and once more when the step ends, with the wall clock in milliseconds; a heartbeat
 * is expected `interval` after the one before it. One that arrives `late` or more after that
 * means the machine was suspended in between: `suspend` is then `{ at, gapMs }`, the moment it
 * was noticed and how late the heartbeat was, which is about how long the machine slept.
 * `awakeMs` is the time the step has had: a suspend adds one interval to it, never the gap,
 * so `expired` (the awake time has reached `limitMs`) cannot come from sleeping.
 */
export function awakeClock({ start, limitMs, interval = HEARTBEAT_MS, late = SUSPEND_LATE_MS }) {
  let last = start;
  let awakeMs = 0;
  return {
    tick(now) {
      // A clock that was set back gives no time at all, not a negative one.
      const elapsed = Math.max(0, now - last);
      last = now;
      const gapMs = elapsed - interval;
      const suspended = gapMs >= late;
      awakeMs += suspended ? interval : elapsed;
      return {
        suspend: suspended ? { at: new Date(now).toISOString(), gapMs } : null,
        awakeMs,
        expired: awakeMs >= limitMs,
      };
    },
  };
}

/**
 * A step's entry in summary.json, from its run (`first`) and, when a suspend interrupted that
 * one, from the run that was started in its place (`again`). `exitCode` and `ms` are those of
 * the run that counts; `firstRun` keeps what the interrupted one ended with.
 */
export function stepRecord(first, again = null) {
  const counted = again ?? first;
  const outcome = (run) => ({
    exitCode: run.exitCode,
    ms: run.ms,
    ...(run.timedOut ? { timedOut: true } : {}),
  });
  return {
    name: first.name,
    ...outcome(counted),
    interrupted: (first.suspends ?? []).length > 0,
    rerun: again !== null,
    ...(again ? { firstRun: outcome(first) } : {}),
  };
}

/**
 * The rule for a suspend. `once()` runs the step and resolves `{ name, exitCode, ms, suspends }`.
 * A run during which the machine was suspended is interrupted, whatever it ended with: the
 * step is run once more from its start, and that run decides, interrupted itself or not.
 * `before()` is called ahead of each run, `interrupted(first)` between the two.
 */
export async function sleepSafe(once, { before = () => {}, interrupted = () => {} } = {}) {
  before();
  const first = await once();
  if ((first.suspends ?? []).length === 0) return stepRecord(first);
  interrupted(first);
  before();
  return stepRecord(first, await once());
}

/** What a suite is called in the lists when it broke outside any check. */
export const suiteTitle = (suite) => `${suite}: the suite broke outside a check`;

/**
 * What a Chrome run failed on, from its last-run.json: every failed check, and every suite
 * that broke outside a check (`wholeSuite`: there is no one check to run again).
 */
export function chromeFailures(lastRun) {
  const failures = [];
  for (const suite of lastRun?.suites ?? []) {
    for (const check of suite.checks ?? []) {
      if (check.status !== 'fail') continue;
      failures.push({ suite: suite.name, title: check.title, error: check.error ?? '' });
    }
    if (suite.fatal) {
      failures.push({
        suite: suite.name,
        title: suiteTitle(suite.name),
        error: suite.fatal,
        wholeSuite: true,
      });
    }
  }
  return failures;
}

/**
 * The reruns that `failures` call for: one per suite, with the arguments for
 * tests/chrome/run.mjs. A suite that broke outside a check is run whole.
 */
export function rerunPlan(failures) {
  const bySuite = new Map();
  for (const failure of failures) {
    bySuite.set(failure.suite, [...(bySuite.get(failure.suite) ?? []), failure]);
  }
  return [...bySuite].map(([suite, items]) => ({
    suite,
    args: [
      '--suite',
      suite,
      ...(items.some((item) => item.wholeSuite)
        ? []
        : items.flatMap((item) => ['--grep', item.title])),
    ],
  }));
}

/**
 * The flake rule. A failure whose check passes when it is run again is flaky; one that fails
 * again, or for which the rerun has no answer (it never got that far, or left no result), has
 * failed. `reruns` maps a suite name to the last-run.json of its rerun, or null.
 */
export function classify(failures, reruns) {
  const flaky = [];
  const failed = [];
  for (const failure of failures) {
    const again = reruns[failure.suite]?.suites?.find((suite) => suite.name === failure.suite);
    const checks = again?.checks ?? [];
    let passed;
    if (!again) passed = false;
    else if (failure.wholeSuite) {
      passed = !again.fatal && checks.length > 0 && checks.every((c) => c.status !== 'fail');
    } else {
      const same = checks.filter((check) => check.title === failure.title);
      passed = same.length > 0 && same.every((check) => check.status === 'pass');
    }
    (passed ? flaky : failed).push(failure);
  }
  return { flaky, failed };
}

/** A line of .agent/flaky-log.jsonl. */
export function flakyRecord(failure, { date, sha, label }) {
  return { date, sha, label, suite: failure.suite, title: failure.title, error: failure.error };
}

/** Pass needs every step before Chrome to pass and no Chrome check to have failed twice. */
export function resultOf(summary, { skipChrome }) {
  const before = summary.steps.filter((step) => STEPS.includes(step.name));
  if (before.length !== STEPS.length || before.some((step) => step.exitCode !== 0)) return 'fail';
  if (skipChrome) return 'pass';
  return summary.chrome.ran && summary.chrome.failed.length === 0 ? 'pass' : 'fail';
}

/** The first lines of a failure, empty lines dropped. */
export function excerpt(text, max = EXCERPT_LINES) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line !== '')
    .slice(0, max);
}

/**
 * What goes to stdout: a line per step, the flaky checks by name, the first lines of each
 * failure (`excerpts`: `{ heading, lines }`), and the result. Returns the lines.
 */
export function digest(summary, excerpts) {
  const width = Math.max(...summary.steps.map((step) => step.name.length), 0);
  const lines = [
    `verify ${summary.label}: ${summary.branch} ${String(summary.sha).slice(0, 7)}${summary.dirty ? ', uncommitted changes' : ''}`,
  ];
  for (const step of summary.steps) {
    const seconds = (step.ms / 1000).toFixed(1).padStart(6);
    const status = step.timedOut ? 'fail (timed out)' : step.exitCode === 0 ? 'pass' : 'fail';
    const note = step.interrupted ? '  interrupted by sleep, rerun' : '';
    lines.push(`  ${step.name.padEnd(width)}  ${status.padEnd(4)}  ${seconds}s${note}`.trimEnd());
  }
  for (const title of summary.chrome.flaky) lines.push(`  FLAKY (passed when run again): ${title}`);
  for (const { heading, lines: body } of excerpts) {
    lines.push('', `--- ${heading}`, ...body.map((line) => `  ${line}`));
  }
  if (excerpts.length > 0) lines.push('');
  lines.push(
    `RESULT: ${summary.result === 'pass' ? 'PASS' : 'FAIL'}  (.agent/verify/${summary.label}/summary.json)`,
  );
  return lines;
}

// ---------- running things ----------

function git(...args) {
  try {
    return execFileSync('git', args, { cwd: projectDir, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Ends a step that ran too long, with everything it started. */
function killTree(pid) {
  try {
    // Windows: the shell, pnpm, node and Chrome below it. Elsewhere: the process group.
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else process.kill(-pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}

/**
 * One run of a step: resolves `{ name, exitCode, ms, suspends }` when it has ended. `command`
 * is a command line for the shell (a pnpm script) or `[file, args]` for a program started
 * directly. Stdout and stderr go straight into the log file: the child writes to it itself.
 * A heartbeat keeps the step's time (`awakeClock`): it ends a step whose awake time has run
 * out and tells `onSuspend` of every suspend it notices. `ms` is by the wall clock, so for a
 * run that was suspended it includes the time asleep.
 */
function runOnce(name, command, dir, timeoutMs, { onSuspend, now }) {
  const logFile = resolve(dir, logName(name));
  const log = openSync(logFile, 'w');
  const started = now();
  const clock = awakeClock({ start: started, limitMs: timeoutMs });
  const suspends = [];
  // Logs are read as text: ask the tools for no colour codes. FORCE_COLOR would overrule that.
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.FORCE_COLOR;
  const options = {
    cwd: projectDir,
    env,
    stdio: ['ignore', log, log],
    windowsHide: true,
    detached: process.platform !== 'win32',
  };
  return new Promise((done) => {
    let settled = false;
    let timedOut = false;
    let heartbeat = null;
    /** Reads the clock once; true when the step's awake time has run out. */
    const beat = () => {
      const { suspend, expired } = clock.tick(now());
      if (suspend) {
        suspends.push({ ...suspend, step: name });
        onSuspend({ ...suspend, step: name });
      }
      return expired;
    };
    const finish = (exitCode, note) => {
      if (settled) return;
      settled = true;
      clearInterval(heartbeat);
      // After a wake-up the child's end can be heard before the heartbeat that was due: the
      // end of the step counts as one, so a suspend just before it is not missed.
      beat();
      closeSync(log);
      if (note) appendFileSync(logFile, `\n[verify] ${note}\n`);
      const ms = now() - started;
      done({ name, exitCode, ms, ...(timedOut ? { timedOut: true } : {}), suspends });
    };
    // pnpm is `pnpm.cmd` on Windows, and Node refuses to start a .cmd file without a shell.
    // The command line is one fixed string, so there is nothing for the shell to misread.
    const child =
      typeof command === 'string'
        ? spawn(command, { ...options, shell: true })
        : spawn(command[0], command[1], options);
    // No timer for the limit itself: one set for 15 minutes fires the moment a machine that
    // slept longer wakes up. The heartbeat adds up the time the step really had.
    heartbeat = setInterval(() => {
      if (!beat() || timedOut) return;
      timedOut = true;
      killTree(child.pid);
    }, HEARTBEAT_MS);
    child.on('error', (error) => finish(1, `could not start: ${error.message}`));
    child.on('close', (code) =>
      finish(
        timedOut ? 1 : (code ?? 1),
        timedOut
          ? `killed after ${Math.round(timeoutMs / 60_000)} minutes, time asleep not counted`
          : '',
      ),
    );
  });
}

/**
 * Runs one step and resolves its entry for summary.json (`stepRecord`) when it has ended. A
 * run that a suspend interrupted keeps its log as `<step>.interrupted.log`, and the step is
 * run once more from its start (`sleepSafe`). `before()` is called ahead of each run,
 * `onSuspend` hears of every suspend as it is noticed, and `now` is the clock (another one
 * than `Date.now` only to try this out without putting a machine to sleep).
 */
export function runStep(name, command, dir, timeoutMs, options = {}) {
  const { before, onSuspend = () => {}, now = Date.now } = options;
  return sleepSafe(() => runOnce(name, command, dir, timeoutMs, { onSuspend, now }), {
    before,
    interrupted: (first) => {
      const kept = resolve(dir, interruptedLogName(name));
      rmSync(kept, { force: true });
      renameSync(resolve(dir, logName(name)), kept);
      const asleep = first.suspends.reduce((sum, suspend) => sum + suspend.gapMs, 0);
      appendFileSync(
        kept,
        `\n[verify] the machine was suspended while this ran (${first.suspends.length} time(s), ` +
          `${Math.round(asleep / 1000)} s in all); it ended with exit code ${first.exitCode} ` +
          `and is run again from its start\n`,
      );
    },
  });
}

/** The Chrome step with the flake rule. Fills `summary.chrome`; returns nothing. */
async function runChrome(summary, dir, excerpts, save, onSuspend) {
  const chromeLog = () => readFileSync(resolve(dir, logName(CHROME_STEP)), 'utf8');
  // A result left by an earlier run, or by one that a suspend interrupted, must not be taken
  // for this one's: the file goes before every run.
  const fresh = { before: () => rmSync(lastRunFile, { force: true }), onSuspend };
  const step = await runStep(CHROME_STEP, `pnpm ${CHROME_STEP}`, dir, CHROME_TIMEOUT_MS, fresh);
  summary.steps.push(step);
  summary.chrome.ran = true;
  const first = readJson(lastRunFile);
  if (first) {
    writeFileSync(resolve(dir, 'chrome-run.json'), JSON.stringify(first, null, 1) + '\n');
    summary.chrome.chromeVersion = first.chromeVersion ?? null;
  }
  save();
  if (step.exitCode === 0) return;

  const failures = first && !first.fatal ? chromeFailures(first) : [];
  if (failures.length === 0) {
    // The build failed, Chrome was not found, the step was killed: nothing to run again.
    summary.chrome.failed.push(`${CHROME_STEP} ended without a result for any check`);
    excerpts.push({
      heading: `${CHROME_STEP} failed before any check could be judged (${logName(CHROME_STEP)})`,
      lines: excerpt(first?.fatal ?? chromeLog()),
    });
    return;
  }

  const reruns = {};
  for (const { suite, args } of rerunPlan(failures)) {
    // No rebuild: the runner itself, against the build the first run made.
    const runner = [process.execPath, [resolve(projectDir, 'tests/chrome/run.mjs'), ...args]];
    summary.steps.push(await runStep(`rerun ${suite}`, runner, dir, CHROME_TIMEOUT_MS, fresh));
    reruns[suite] = readJson(lastRunFile);
    if (reruns[suite]) {
      writeFileSync(
        resolve(dir, `chrome-rerun-${suite}.json`),
        JSON.stringify(reruns[suite], null, 1) + '\n',
      );
    }
    save();
  }

  const { flaky, failed } = classify(failures, reruns);
  summary.chrome.reruns = failures.length;
  summary.chrome.flaky = flaky.map((failure) => failure.title);
  summary.chrome.failed = failed.map((failure) => failure.title);
  const date = new Date().toISOString();
  for (const failure of flaky) {
    appendFileSync(flakyLogFile, JSON.stringify(flakyRecord(failure, { date, ...summary })) + '\n');
  }
  for (const failure of failed) {
    excerpts.push({
      heading: `${CHROME_STEP} failed twice, ${failure.suite}: ${failure.title}`,
      lines: excerpt(failure.error),
    });
  }
}

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.error) {
    console.error(`${args.error}\n${USAGE}`);
    return 2;
  }
  const dir = resolve(agentDir, 'verify', args.label);
  // Logs of an earlier run under the same label must not pass for this run's.
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const summary = newSummary({
    label: args.label,
    sha: git('rev-parse', 'HEAD'),
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    dirty: git('status', '--porcelain') !== '',
    startedAt: new Date().toISOString(),
  });
  // Written before the first step and after each one: a run that dies leaves a "fail" behind.
  const save = () =>
    writeFileSync(resolve(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  save();
  // A suspend is written down when it is noticed, not when its step has ended.
  const onSuspend = (suspend) => {
    summary.suspends.push(suspend);
    save();
  };

  const excerpts = [];
  try {
    let passed = true;
    for (const name of STEPS) {
      const unit = name === 'test';
      const step = await runStep(name, stepCommand(name), dir, STEP_TIMEOUT_MS, {
        onSuspend,
        // A report that an earlier run left must not be taken for this one's.
        before: () => unit && rmSync(unitRunFile, { force: true }),
      });
      summary.steps.push(step);
      // Kept with the run: which unit-test files ran, and what became of each test in them.
      if (unit && existsSync(unitRunFile)) copyFileSync(unitRunFile, resolve(dir, 'unit-run.json'));
      save();
      if (step.exitCode === 0) continue;
      passed = false;
      excerpts.push({
        heading: `${name} failed (${logName(name)})`,
        lines: excerpt(readFileSync(resolve(dir, logName(name)), 'utf8')),
      });
      break;
    }
    if (passed && !args.skipChrome) await runChrome(summary, dir, excerpts, save, onSuspend);
    summary.result = resultOf(summary, args);
  } catch (error) {
    summary.result = 'fail';
    summary.error = String(error?.stack ?? error);
    excerpts.push({ heading: 'verify.mjs itself broke', lines: excerpt(summary.error) });
  } finally {
    summary.endedAt = new Date().toISOString();
    save();
  }
  const lines = digest(summary, excerpts).join('\n');
  // The digest stays with the run: review-prep.mjs hands it to the reviewer of a phase.
  writeFileSync(resolve(dir, 'digest.txt'), lines + '\n');
  console.log(lines);
  return summary.result === 'pass' ? 0 : 1;
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : '';
if (invoked.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exit(await main(process.argv.slice(2)));
}
