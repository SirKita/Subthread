// The parts of scripts/agent/verify.mjs that decide something without running anything: the
// arguments, the flake rule, the digest and the shape of summary.json.
import { describe, expect, it } from 'vitest';
import {
  chromeFailures,
  classify,
  digest,
  excerpt,
  EXCERPT_LINES,
  flakyRecord,
  logName,
  newSummary,
  parseArgs,
  rerunPlan,
  resultOf,
  STEPS,
  suiteTitle,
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
