// The parts of scripts/agent/verify.mjs that decide something without running anything: the
// arguments, the flake rule, the rule for a suspend, the digest and the shape of summary.json.
import { describe, expect, it } from 'vitest';
import {
  awakeClock,
  chromeFailures,
  classify,
  digest,
  excerpt,
  EXCERPT_LINES,
  flakyRecord,
  HEARTBEAT_MS,
  interruptedLogName,
  logName,
  newSummary,
  parseArgs,
  rerunPlan,
  resultOf,
  sleepSafe,
  stepCommand,
  stepRecord,
  STEPS,
  SUSPEND_LATE_MS,
  suiteTitle,
  UNIT_REPORT,
  unitFiles,
} from './verify.mjs';

const pass = (title, ms = 10) => ({ title, status: 'pass', ms });
const fail = (title, error = 'expected: something') => ({ title, status: 'fail', ms: 10, error });
const skip = (title) => ({ title, status: 'skip', ms: 0, reason: 'sample missing' });
const lastRun = (...suites) => ({
  startedAt: '2026-12-25T05:00:00.000Z',
  chromeVersion: 'Chrome/159.0.8154.60',
  suites,
});
const step = (name, exitCode = 0, ms = 1000) => ({ name, exitCode, ms });
const started = {
  label: 'kit-a',
  sha: '3ee7a13c0ffee0000000000000000000000000000',
  branch: 'main',
  dirty: false,
  startedAt: '2026-12-25T05:00:00.000Z',
};
const allSteps = () => STEPS.map((name) => step(name));

describe('parseArgs', () => {
  it('takes a label and the Chrome switch', () => {
    expect(parseArgs(['--label', 'kit-a'])).toEqual({ label: 'kit-a', skipChrome: false });
    expect(parseArgs(['--skip-chrome', '--label', 'release-2.0.1'])).toEqual({
      label: 'release-2.0.1',
      skipChrome: true,
    });
  });

  it('wants a label', () => {
    expect(parseArgs([]).error).toMatch(/--label/);
    expect(parseArgs(['--label']).error).toMatch(/--label/);
    expect(parseArgs(['--skip-chrome']).error).toMatch(/--label/);
  });

  it('refuses a label that is not a plain folder name', () => {
    for (const label of ['../x', 'a/b', 'a b', '.hidden', 'a\\b', 'x;y']) {
      expect(parseArgs(['--label', label]).error).toMatch(/Label/);
    }
  });

  it('refuses what it does not know', () => {
    expect(parseArgs(['--label', 'x', '--fast']).error).toMatch(/--fast/);
    expect(parseArgs(['x']).error).toMatch(/Unknown argument: x/);
  });
});

describe('logName', () => {
  it('is the step name made into a file name', () => {
    expect(STEPS.map(logName)).toEqual([
      'typecheck.log',
      'lint.log',
      'format-check.log',
      'test.log',
    ]);
    expect(logName('check:chrome')).toBe('check-chrome.log');
    expect(logName('rerun reader')).toBe('rerun-reader.log');
  });

  it('has a second name for the log of a run that a suspend interrupted', () => {
    expect(interruptedLogName('test')).toBe('test.interrupted.log');
    expect(interruptedLogName('check:chrome')).toBe('check-chrome.interrupted.log');
    expect(interruptedLogName('rerun reader')).toBe('rerun-reader.interrupted.log');
  });
});

const START = Date.parse('2026-12-25T05:00:00.000Z');
const MINUTE = 60_000;
/** A clock the test moves by hand, and the clock of a step that reads it. */
const run = (limitMs = 15 * MINUTE) => {
  let now = START;
  const clock = awakeClock({ start: START, limitMs });
  return {
    /** The next heartbeat arrives `ms` after the one before it. */
    after: (ms) => clock.tick((now += ms)),
    /** `count` heartbeats on time; the last one's answer. */
    onTime: (count) => {
      let last = null;
      for (let i = 0; i < count; i++) last = clock.tick((now += HEARTBEAT_MS));
      return last;
    },
  };
};

describe('awakeClock: a suspend, told from a late heartbeat', () => {
  it('the heartbeat is five seconds and a suspend is one that comes a minute late', () => {
    expect(HEARTBEAT_MS).toBe(5_000);
    expect(SUSPEND_LATE_MS).toBe(60_000);
  });

  it('heartbeats on time are no suspend', () => {
    const step = run();
    expect(step.onTime(100)).toEqual({ suspend: null, awakeMs: 500_000, expired: false });
  });

  it('a heartbeat 60 s late is a suspend, with the time it was noticed and how late it was', () => {
    const step = run();
    step.onTime(3);
    expect(step.after(HEARTBEAT_MS + SUSPEND_LATE_MS).suspend).toEqual({
      at: '2026-12-25T05:01:20.000Z',
      gapMs: 60_000,
    });
  });

  it('a heartbeat a millisecond short of that is a busy machine, not a suspend', () => {
    const step = run();
    expect(step.after(HEARTBEAT_MS + SUSPEND_LATE_MS - 1).suspend).toBeNull();
    // And the time it took counts as time the step had.
    expect(step.after(HEARTBEAT_MS).awakeMs).toBe(2 * HEARTBEAT_MS + SUSPEND_LATE_MS - 1);
  });

  it('a night asleep is one suspend, and the gap is the night', () => {
    const step = run();
    step.onTime(2);
    const { suspend } = step.after(HEARTBEAT_MS + 8 * 60 * MINUTE);
    expect(suspend.gapMs).toBe(8 * 60 * MINUTE);
    expect(step.onTime(1).suspend).toBeNull(); // the next one is on time again
  });

  it('every suspend of a step is reported, each once', () => {
    const step = run();
    const seen = [
      step.after(HEARTBEAT_MS + 2 * MINUTE),
      step.onTime(1),
      step.after(HEARTBEAT_MS + 5 * MINUTE),
    ].map((tick) => tick.suspend?.gapMs ?? null);
    expect(seen).toEqual([2 * MINUTE, null, 5 * MINUTE]);
  });

  it('the end of the step counts as a heartbeat: a suspend just before it is not missed', () => {
    const step = run();
    step.onTime(1);
    // The child's end is heard 3 s after the last heartbeat: nothing.
    expect(step.after(3_000).suspend).toBeNull();
    // It is heard after a sleep of ten minutes, before the heartbeat that was due.
    expect(step.after(HEARTBEAT_MS + 10 * MINUTE).suspend.gapMs).toBe(10 * MINUTE);
  });

  it('a clock that was set back is not a suspend and takes no time away', () => {
    const step = run();
    step.onTime(4);
    expect(step.after(-3 * MINUTE)).toEqual({ suspend: null, awakeMs: 20_000, expired: false });
    expect(step.onTime(1).awakeMs).toBe(25_000);
  });
});

describe('awakeClock: the time limit counts awake time only', () => {
  const LIMIT = 15 * MINUTE;
  const BEATS = LIMIT / HEARTBEAT_MS;

  it('a step that runs past its limit awake has expired, and not a heartbeat sooner', () => {
    const step = run(LIMIT);
    expect(step.onTime(BEATS - 1)).toEqual({
      suspend: null,
      awakeMs: LIMIT - HEARTBEAT_MS,
      expired: false,
    });
    expect(step.onTime(1)).toEqual({ suspend: null, awakeMs: LIMIT, expired: true });
  });

  it('waking up never ends a step: hours asleep add one heartbeat to its time', () => {
    const step = run(LIMIT);
    step.onTime(1);
    const woke = step.after(HEARTBEAT_MS + 9 * 60 * MINUTE);
    expect(woke.suspend.gapMs).toBe(9 * 60 * MINUTE);
    expect(woke.awakeMs).toBe(2 * HEARTBEAT_MS);
    expect(woke.expired).toBe(false);
  });

  it('the time before and after a suspend adds up to the limit', () => {
    const step = run(LIMIT);
    // Ten minutes awake, an hour asleep: the step has 295 s left, which is 59 heartbeats.
    step.onTime((10 * MINUTE) / HEARTBEAT_MS);
    expect(step.after(HEARTBEAT_MS + 60 * MINUTE).awakeMs).toBe(10 * MINUTE + HEARTBEAT_MS);
    expect(step.onTime(58).expired).toBe(false);
    expect(step.onTime(1)).toEqual({ suspend: null, awakeMs: LIMIT, expired: true });
  });

  it('several short sleeps do not add up to a timeout either', () => {
    const step = run(LIMIT);
    const ticks = Array.from({ length: 50 }, () => step.after(HEARTBEAT_MS + 2 * MINUTE));
    expect(ticks.every((tick) => tick.suspend !== null)).toBe(true);
    expect(ticks.at(-1)).toMatchObject({ awakeMs: 50 * HEARTBEAT_MS, expired: false });
  });

  it('takes the interval and the lateness it is given', () => {
    const clock = awakeClock({ start: 0, limitMs: 100, interval: 10, late: 30 });
    expect(clock.tick(39).suspend).toBeNull();
    expect(clock.tick(79).suspend).toEqual({ at: '1970-01-01T00:00:00.079Z', gapMs: 30 });
    expect(clock.tick(118)).toEqual({ suspend: null, awakeMs: 88, expired: false });
    expect(clock.tick(130)).toEqual({ suspend: null, awakeMs: 100, expired: true });
  });
});

describe('stepRecord and sleepSafe: the rule for a step that a suspend interrupted', () => {
  const suspend = { at: '2026-12-25T05:20:00.000Z', gapMs: 3_600_000, step: 'test' };
  const ran = (exitCode, ms, suspends = [], more = {}) => ({
    name: 'test',
    exitCode,
    ms,
    suspends,
    ...more,
  });
  /** A step whose runs end as listed, and how often it and `before` were called. */
  const scripted = (...runs) => {
    const calls = { once: 0, before: 0, interrupted: [] };
    const options = {
      before: () => calls.before++,
      interrupted: (first) => calls.interrupted.push(first),
    };
    return { calls, result: sleepSafe(async () => runs[calls.once++], options) };
  };

  it('a step no suspend touched is its one run', () => {
    expect(stepRecord(ran(0, 1200))).toEqual({
      name: 'test',
      exitCode: 0,
      ms: 1200,
      interrupted: false,
      rerun: false,
    });
    expect(stepRecord(ran(1, 900_000, [], { timedOut: true }))).toEqual({
      name: 'test',
      exitCode: 1,
      ms: 900_000,
      timedOut: true,
      interrupted: false,
      rerun: false,
    });
  });

  it('an interrupted step carries the result of its rerun, and keeps what the first run was', () => {
    expect(stepRecord(ran(1, 3_700_000, [suspend]), ran(0, 12_000))).toEqual({
      name: 'test',
      exitCode: 0,
      ms: 12_000,
      interrupted: true,
      rerun: true,
      firstRun: { exitCode: 1, ms: 3_700_000 },
    });
  });

  it('runs a step once when the machine stayed awake', async () => {
    const { calls, result } = scripted(ran(1, 500));
    expect(await result).toMatchObject({ exitCode: 1, interrupted: false, rerun: false });
    expect(calls).toEqual({ once: 1, before: 1, interrupted: [] });
  });

  it('interrupted and failed, then passes when run again: a pass, listed as interrupted', async () => {
    const first = ran(1, 3_700_000, [suspend]);
    const { calls, result } = scripted(first, ran(0, 12_000));
    expect(await result).toMatchObject({ exitCode: 0, ms: 12_000, interrupted: true, rerun: true });
    expect(calls).toEqual({ once: 2, before: 2, interrupted: [first] });
  });

  it('interrupted is interrupted whatever the exit code: a run that passed is run again too', async () => {
    const { calls, result } = scripted(ran(0, 3_700_000, [suspend]), ran(0, 12_000));
    expect(await result).toMatchObject({ exitCode: 0, interrupted: true, rerun: true });
    expect(calls.once).toBe(2);
  });

  it('fails when run again: a failure like any other', async () => {
    const { result } = scripted(ran(0, 3_700_000, [suspend]), ran(1, 9_000));
    const record = await result;
    expect(record).toMatchObject({ exitCode: 1, ms: 9_000, interrupted: true, rerun: true });
    const steps = [step('typecheck'), step('lint'), step('format:check'), record];
    const summary = { ...newSummary(started), steps, suspends: [suspend] };
    expect(resultOf(summary, { skipChrome: true })).toBe('fail');
  });

  it('is run again once, not twice: a rerun that is interrupted itself decides', async () => {
    const { calls, result } = scripted(
      ran(1, 3_700_000, [suspend]),
      ran(0, 4_000_000, [suspend]),
      ran(1, 1),
    );
    expect(await result).toMatchObject({ exitCode: 0, ms: 4_000_000, rerun: true });
    expect(calls.once).toBe(2);
  });

  it('a rerun that was killed for running too long says so', async () => {
    const { result } = scripted(ran(0, 5_000, [suspend]), ran(1, 900_000, [], { timedOut: true }));
    expect(await result).toEqual({
      name: 'test',
      exitCode: 1,
      ms: 900_000,
      timedOut: true,
      interrupted: true,
      rerun: true,
      firstRun: { exitCode: 0, ms: 5_000 },
    });
  });

  it('a pass after an interruption passes the run', async () => {
    const { result } = scripted(ran(1, 3_700_000, [suspend]), ran(0, 12_000));
    const steps = [step('typecheck'), step('lint'), step('format:check'), await result];
    const summary = { ...newSummary(started), steps, suspends: [suspend] };
    expect(resultOf(summary, { skipChrome: true })).toBe('pass');
  });
});

describe('summary shape', () => {
  it('has every key from the first moment, and starts as a fail', () => {
    const summary = newSummary(started);
    expect(Object.keys(summary)).toEqual([
      'label',
      'sha',
      'branch',
      'dirty',
      'startedAt',
      'endedAt',
      'steps',
      'suspends',
      'chrome',
      'result',
    ]);
    expect(Object.keys(summary.chrome)).toEqual([
      'ran',
      'chromeVersion',
      'reruns',
      'flaky',
      'failed',
    ]);
    expect(summary).toMatchObject({
      ...started,
      endedAt: null,
      steps: [],
      suspends: [],
      chrome: { ran: false, reruns: 0, flaky: [], failed: [] },
      result: 'fail',
    });
  });

  it('survives JSON unchanged', () => {
    const summary = newSummary(started);
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
  });
});

describe('chromeFailures', () => {
  it('lists the failed checks with their suite and error, and nothing else', () => {
    const run = lastRun(
      {
        name: 'reader',
        checks: [pass('opens'), fail('recent files', 'expected: p. 6'), skip('s')],
      },
      { name: 'find', checks: [pass('finds')] },
      { name: 'related', checks: [fail('waits', 'TypeError: x')] },
    );
    expect(chromeFailures(run)).toEqual([
      { suite: 'reader', title: 'recent files', error: 'expected: p. 6' },
      { suite: 'related', title: 'waits', error: 'TypeError: x' },
    ]);
  });

  it('counts a suite that broke outside a check as a failure of the whole suite', () => {
    const run = lastRun({ name: 'ask', checks: [pass('a')], fatal: 'Error: no worker' });
    expect(chromeFailures(run)).toEqual([
      { suite: 'ask', title: suiteTitle('ask'), error: 'Error: no worker', wholeSuite: true },
    ]);
  });

  it('finds nothing in a clean run, or in no run at all', () => {
    expect(chromeFailures(lastRun({ name: 'find', checks: [pass('a'), skip('b')] }))).toEqual([]);
    expect(chromeFailures(null)).toEqual([]);
    expect(chromeFailures({})).toEqual([]);
  });
});

describe('rerunPlan', () => {
  it('is one run per suite, selecting its failed checks by their full titles', () => {
    const failures = [
      { suite: 'reader', title: 'recent files: one', error: '' },
      { suite: 'related', title: 'waits; says how far', error: '' },
      { suite: 'reader', title: "'system' follows", error: '' },
    ];
    expect(rerunPlan(failures)).toEqual([
      {
        suite: 'reader',
        args: ['--suite', 'reader', '--grep', 'recent files: one', '--grep', "'system' follows"],
      },
      { suite: 'related', args: ['--suite', 'related', '--grep', 'waits; says how far'] },
    ]);
  });

  it('runs a suite whole when it broke outside a check', () => {
    const failures = [
      { suite: 'ask', title: 'a check', error: '' },
      { suite: 'ask', title: suiteTitle('ask'), error: 'boom', wholeSuite: true },
    ];
    expect(rerunPlan(failures)).toEqual([{ suite: 'ask', args: ['--suite', 'ask'] }]);
  });

  it('plans nothing for no failures', () => {
    expect(rerunPlan([])).toEqual([]);
  });
});

describe('classify: the flake rule', () => {
  const failure = { suite: 'reader', title: 'recent files', error: 'expected: p. 6' };

  it('a check that passes when run again is flaky', () => {
    const reruns = { reader: lastRun({ name: 'reader', checks: [pass('recent files')] }) };
    expect(classify([failure], reruns)).toEqual({ flaky: [failure], failed: [] });
  });

  it('a check that fails again has failed', () => {
    const reruns = { reader: lastRun({ name: 'reader', checks: [fail('recent files')] }) };
    expect(classify([failure], reruns)).toEqual({ flaky: [], failed: [failure] });
  });

  it('a check the rerun has no answer for has failed', () => {
    // The rerun left no file, ran another suite, never reached the check, or skipped it.
    for (const reruns of [
      {},
      { reader: null },
      { reader: lastRun({ name: 'find', checks: [pass('recent files')] }) },
      { reader: lastRun({ name: 'reader', checks: [], fatal: 'Error: no Chrome' }) },
      { reader: lastRun({ name: 'reader', checks: [skip('recent files')] }) },
    ]) {
      expect(classify([failure], reruns)).toEqual({ flaky: [], failed: [failure] });
    }
  });

  it('goes by the exact title: a longer title that contains it is another check', () => {
    const reruns = {
      reader: lastRun({
        name: 'reader',
        checks: [fail('recent files'), pass('recent files: remove one')],
      }),
    };
    expect(classify([failure], reruns).failed).toEqual([failure]);
    const other = {
      reader: lastRun({
        name: 'reader',
        checks: [pass('recent files'), fail('recent files: remove one')],
      }),
    };
    expect(classify([failure], other).flaky).toEqual([failure]);
  });

  it('judges each failure by itself', () => {
    const second = { suite: 'reader', title: 'zoom', error: 'expected: 200%' };
    const third = { suite: 'related', title: 'waits', error: 'TypeError' };
    const reruns = {
      reader: lastRun({ name: 'reader', checks: [pass('recent files'), fail('zoom')] }),
      related: lastRun({ name: 'related', checks: [pass('waits')] }),
    };
    expect(classify([failure, second, third], reruns)).toEqual({
      flaky: [failure, third],
      failed: [second],
    });
  });

  it('a suite that broke is flaky only when its whole rerun is clean', () => {
    const broke = { suite: 'ask', title: suiteTitle('ask'), error: 'boom', wholeSuite: true };
    const clean = { ask: lastRun({ name: 'ask', checks: [pass('a'), skip('b')] }) };
    const brokeAgain = { ask: lastRun({ name: 'ask', checks: [pass('a')], fatal: 'boom' }) };
    const oneFails = { ask: lastRun({ name: 'ask', checks: [pass('a'), fail('b')] }) };
    const empty = { ask: lastRun({ name: 'ask', checks: [] }) };
    expect(classify([broke], clean).flaky).toEqual([broke]);
    expect(classify([broke], brokeAgain).failed).toEqual([broke]);
    expect(classify([broke], oneFails).failed).toEqual([broke]);
    expect(classify([broke], empty).failed).toEqual([broke]);
  });
});

describe('flakyRecord', () => {
  it('is a line of the flaky log: date, sha, title and error, with label and suite', () => {
    const failure = { suite: 'reader', title: 'recent files', error: 'expected: p. 6' };
    const summary = { ...newSummary(started), steps: allSteps() };
    expect(flakyRecord(failure, { date: '2026-12-25T05:09:00.000Z', ...summary })).toEqual({
      date: '2026-12-25T05:09:00.000Z',
      sha: started.sha,
      label: 'kit-a',
      suite: 'reader',
      title: 'recent files',
      error: 'expected: p. 6',
    });
  });
});

describe('resultOf', () => {
  const withChrome = (chrome, steps = [...allSteps(), step('check:chrome', 1)]) => ({
    ...newSummary(started),
    steps,
    chrome: { ran: true, chromeVersion: 'Chrome/159', reruns: 0, flaky: [], failed: [], ...chrome },
  });

  it('passes when every step passed', () => {
    const summary = withChrome({}, [...allSteps(), step('check:chrome', 0)]);
    expect(resultOf(summary, { skipChrome: false })).toBe('pass');
  });

  it('flaky alone does not fail the result', () => {
    const summary = withChrome({ reruns: 1, flaky: ['recent files'] });
    expect(resultOf(summary, { skipChrome: false })).toBe('pass');
  });

  it('a check that failed twice fails it, flaky ones beside it or not', () => {
    const summary = withChrome({ reruns: 2, flaky: ['recent files'], failed: ['zoom'] });
    expect(resultOf(summary, { skipChrome: false })).toBe('fail');
  });

  it('a failed step before Chrome fails it', () => {
    const summary = { ...newSummary(started), steps: [step('typecheck'), step('lint', 1)] };
    expect(resultOf(summary, { skipChrome: false })).toBe('fail');
    expect(resultOf(summary, { skipChrome: true })).toBe('fail');
  });

  it('steps that never ran fail it', () => {
    const summary = { ...newSummary(started), steps: [step('typecheck')] };
    expect(resultOf(summary, { skipChrome: true })).toBe('fail');
    expect(resultOf(newSummary(started), { skipChrome: true })).toBe('fail');
  });

  it('without Chrome the four steps decide; with it, Chrome must have run', () => {
    const summary = { ...newSummary(started), steps: allSteps() };
    expect(resultOf(summary, { skipChrome: true })).toBe('pass');
    expect(resultOf(summary, { skipChrome: false })).toBe('fail');
  });
});

describe('excerpt', () => {
  it(`keeps the first ${EXCERPT_LINES} lines that are not empty`, () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i + 1}\n\n`).join('');
    const lines = excerpt(text);
    expect(lines).toHaveLength(EXCERPT_LINES);
    expect(lines[0]).toBe('line 1');
    expect(lines.at(-1)).toBe(`line ${EXCERPT_LINES}`);
  });

  it('reads Windows line ends and drops trailing blanks', () => {
    expect(excerpt('one  \r\n\r\n  two\r\n')).toEqual(['one', '  two']);
  });

  it('gives nothing for nothing', () => {
    expect(excerpt('')).toEqual([]);
    expect(excerpt(undefined)).toEqual([]);
  });
});

describe('digest', () => {
  it('is one line per step with pass or fail and seconds, then the result', () => {
    const summary = {
      ...newSummary(started),
      steps: [
        step('typecheck', 0, 6120),
        step('lint', 0, 9840),
        step('format:check', 0, 7000),
        step('test', 0, 12049),
        step('check:chrome', 0, 214500),
      ],
      result: 'pass',
    };
    expect(digest(summary, [])).toEqual([
      'verify kit-a: main 3ee7a13',
      '  typecheck     pass     6.1s',
      '  lint          pass     9.8s',
      '  format:check  pass     7.0s',
      '  test          pass    12.0s',
      '  check:chrome  pass   214.5s',
      'RESULT: PASS  (.agent/verify/kit-a/summary.json)',
    ]);
  });

  it('stops where the run stopped and shows the start of the failure', () => {
    const summary = {
      ...newSummary({ ...started, dirty: true }),
      steps: [step('typecheck', 0, 6000), step('lint', 1, 3000)],
    };
    const lines = digest(summary, [
      { heading: 'lint failed (lint.log)', lines: ['src/a.ts', '  1:1  error  no-undef'] },
    ]);
    expect(lines).toEqual([
      'verify kit-a: main 3ee7a13, uncommitted changes',
      '  typecheck  pass     6.0s',
      '  lint       fail     3.0s',
      '',
      '--- lint failed (lint.log)',
      '  src/a.ts',
      '    1:1  error  no-undef',
      '',
      'RESULT: FAIL  (.agent/verify/kit-a/summary.json)',
    ]);
  });

  it('names the flaky checks and still says PASS', () => {
    const summary = {
      ...newSummary(started),
      steps: [...allSteps(), step('check:chrome', 1, 200000), step('rerun reader', 0, 70000)],
      chrome: {
        ran: true,
        chromeVersion: 'Chrome/159',
        reruns: 1,
        flaky: ['recent files'],
        failed: [],
      },
      result: 'pass',
    };
    const lines = digest(summary, []);
    expect(lines).toContain('  check:chrome  fail   200.0s');
    expect(lines).toContain('  rerun reader  pass    70.0s');
    expect(lines).toContain('  FLAKY (passed when run again): recent files');
    expect(lines.at(-1)).toMatch(/^RESULT: PASS/);
  });

  it('says on its line that a step was interrupted by sleep and run again', () => {
    const interrupted = {
      name: 'test',
      exitCode: 0,
      ms: 12049,
      interrupted: true,
      rerun: true,
      firstRun: { exitCode: 1, ms: 3_700_000 },
    };
    const plain = (name, ms) => ({ ...step(name, 0, ms), interrupted: false, rerun: false });
    const summary = {
      ...newSummary(started),
      steps: [
        plain('typecheck', 6120),
        plain('lint', 9840),
        plain('format:check', 7000),
        interrupted,
      ],
      suspends: [{ at: '2026-12-25T06:01:40.000Z', gapMs: 3_600_000, step: 'test' }],
      result: 'pass',
    };
    expect(digest(summary, [])).toEqual([
      'verify kit-a: main 3ee7a13',
      '  typecheck     pass     6.1s',
      '  lint          pass     9.8s',
      '  format:check  pass     7.0s',
      '  test          pass    12.0s  interrupted by sleep, rerun',
      'RESULT: PASS  (.agent/verify/kit-a/summary.json)',
    ]);
    // A rerun that failed is a failure, and the line still says what came before it.
    const failed = { ...summary, steps: [{ ...interrupted, exitCode: 1 }], result: 'fail' };
    expect(digest(failed, [])[1]).toBe('  test  fail    12.0s  interrupted by sleep, rerun');
  });

  it('says when a step was killed for running too long', () => {
    const summary = {
      ...newSummary(started),
      steps: [{ name: 'typecheck', exitCode: 1, ms: 900000, timedOut: true }],
    };
    expect(digest(summary, [])[1]).toBe('  typecheck  fail (timed out)   900.0s');
  });

  it('never carries more than the excerpts it was given', () => {
    const log = Array.from({ length: 500 }, (_, i) => `noise ${i}`).join('\n');
    const summary = { ...newSummary(started), steps: [step('test', 1)] };
    const lines = digest(summary, [{ heading: 'test failed (test.log)', lines: excerpt(log) }]);
    expect(lines.filter((line) => line.startsWith('  noise'))).toHaveLength(EXCERPT_LINES);
    expect(lines.length).toBeLessThan(EXCERPT_LINES + 8);
  });
});

describe('stepCommand: what a step runs', () => {
  it('is the script of package.json, as one fixed line', () => {
    expect(STEPS.filter((name) => name !== 'test').map(stepCommand)).toEqual([
      'pnpm typecheck',
      'pnpm lint',
      'pnpm format:check',
    ]);
    expect(stepCommand('check:chrome')).toBe('pnpm check:chrome');
  });

  it('asks the test step for the JSON report too, at a place that never changes', () => {
    expect(UNIT_REPORT).toBe('.agent/unit/last-run.json');
    expect(stepCommand('test')).toBe(
      'pnpm test --reporter=default --reporter=json --outputFile.json=.agent/unit/last-run.json',
    );
  });
});

describe('unitFiles: which unit-test files ran, and how their tests ended', () => {
  const ROOT = String.raw`C:\Users\kita\projects\subthread`;
  const test = (status) => ({ title: 't', fullName: 's t', status });
  const result = (name, statuses, status = 'passed') => ({
    name,
    status,
    assertionResults: statuses.map(test),
  });

  it('counts passed, failed and skipped tests per file, by the path below the project', () => {
    const report = {
      numTotalTests: 6,
      testResults: [
        result('C:/Users/kita/projects/subthread/src/lib/reader/marks.test.ts', [
          'passed',
          'passed',
          'failed',
        ]),
        result('C:/Users/kita/projects/subthread/scripts/agent/verify.test.mjs', [
          'passed',
          'skipped',
          'todo',
        ]),
      ],
    };
    expect(unitFiles(report, ROOT)).toEqual([
      { file: 'scripts/agent/verify.test.mjs', passed: 1, failed: 0, skipped: 2, loaded: true },
      { file: 'src/lib/reader/marks.test.ts', passed: 2, failed: 1, skipped: 0, loaded: true },
    ]);
  });

  it('takes the project folder in any spelling, and leaves a path outside it whole', () => {
    const report = {
      testResults: [
        result(String.raw`c:\users\KITA\projects\subthread\src\a.test.ts`, ['passed']),
        result('/home/kita/elsewhere/b.test.ts', ['pending']),
      ],
    };
    expect(unitFiles(report, 'C:/Users/kita/projects/subthread/')).toEqual([
      { file: '/home/kita/elsewhere/b.test.ts', passed: 0, failed: 0, skipped: 1, loaded: true },
      { file: 'src/a.test.ts', passed: 1, failed: 0, skipped: 0, loaded: true },
    ]);
  });

  it('says of a file that broke before a test could run that it did not load', () => {
    const report = {
      testResults: [result('C:/Users/kita/projects/subthread/src/x.test.ts', [], 'failed')],
    };
    expect(unitFiles(report, ROOT)).toEqual([
      { file: 'src/x.test.ts', passed: 0, failed: 0, skipped: 0, loaded: false },
    ]);
    // A file whose tests were all filtered out has none either, and loaded.
    const empty = { testResults: [result('C:/Users/kita/projects/subthread/src/y.test.ts', [])] };
    expect(unitFiles(empty, ROOT)[0].loaded).toBe(true);
  });

  it('finds no files in what is not a report', () => {
    expect(unitFiles(null, ROOT)).toEqual([]);
    expect(unitFiles({}, ROOT)).toEqual([]);
    expect(unitFiles({ testResults: [{}] }, ROOT)).toEqual([
      { file: '', passed: 0, failed: 0, skipped: 0, loaded: true },
    ]);
  });
});
