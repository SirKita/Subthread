// scripts/agent/review-prep.mjs: the parts that decide something without running anything (the
// arguments, which verify run is shown, which flaky checks are new), and the script itself
// against a repository made for the test, because what it is for (a diff limited to test
// files, the verify run of HEAD and no other) is only seen in what git writes.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  flakyNew,
  flakyTitles,
  main,
  missingVerify,
  parseArgs,
  pickVerify,
  slashed,
  TEST_PATHSPECS,
} from './review-prep.mjs';

const SHA = '56862d08b881bdfbc0fdde8b242d869ced3a6e8f';
const OTHER = 'a337f65c0ffee000000000000000000000000000';
const REQUIRED = ['--plan', 'docs/plan.md', '--phase', 'p1', '--base', '56862d0', '--tests', SHA];

describe('parseArgs', () => {
  it('takes the plan, the phase and the two commits', () => {
    expect(parseArgs(REQUIRED)).toEqual({
      plan: 'docs/plan.md',
      phase: 'p1',
      base: '56862d0',
      tests: SHA,
      repo: null,
      flakyBefore: null,
    });
  });

  it('takes another checkout and a list of checks known to be flaky, in any order', () => {
    const args = ['--flaky-before', 'before.jsonl', ...REQUIRED, '--repo', 'C:/tmp/clone'];
    expect(parseArgs(args)).toMatchObject({ repo: 'C:/tmp/clone', flakyBefore: 'before.jsonl' });
  });

  it('wants all four of plan, phase, base and tests', () => {
    for (const flag of ['--plan', '--phase', '--base', '--tests']) {
      const at = REQUIRED.indexOf(flag);
      const without = [...REQUIRED.slice(0, at), ...REQUIRED.slice(at + 2)];
      expect(parseArgs(without).error).toBe(`${flag} is required.`);
    }
    expect(parseArgs([]).error).toMatch(/--plan/);
  });

  it('refuses an option without a value, and what it does not know', () => {
    expect(parseArgs(['--plan']).error).toBe('--plan needs a value.');
    expect(parseArgs([...REQUIRED, '--repo']).error).toBe('--repo needs a value.');
    expect(parseArgs([...REQUIRED, '--label', 'x']).error).toBe('Unknown argument: --label');
    expect(parseArgs(['plan.md', ...REQUIRED]).error).toBe('Unknown argument: plan.md');
  });

  it('refuses a phase that is not a plain folder name', () => {
    for (const phase of ['../x', 'a/b', 'a b', '.hidden', 'a\\b', 'x;y']) {
      const args = REQUIRED.map((word) => (word === 'p1' ? phase : word));
      expect(parseArgs(args).error, phase).toMatch(/letters, digits/);
    }
    expect(parseArgs(REQUIRED.map((word) => (word === 'p1' ? 'phase-11.a_b' : word))).phase).toBe(
      'phase-11.a_b',
    );
  });

  it('refuses a base or a tests commit that is not a commit id', () => {
    for (const value of ['main', 'HEAD~1', 'kit-b', '--force', '56', 'xyz1234', `${SHA}^`]) {
      const args = REQUIRED.map((word) => (word === '56862d0' ? value : word));
      expect(parseArgs(args).error, value).toMatch(/^--base .*: a commit id/);
    }
    expect(parseArgs(REQUIRED.map((word) => (word === SHA ? 'main' : word))).error).toMatch(
      /^--tests main: a commit id/,
    );
  });
});

describe('what counts as a test file', () => {
  it('is the unit tests beside the code, those of the scripts, and everything under tests/', () => {
    expect(TEST_PATHSPECS).toEqual([
      ':(glob)src/**/*.test.ts',
      ':(glob)scripts/**/*.test.mjs',
      ':(glob)tests/**',
    ]);
  });
});

describe('slashed', () => {
  it('writes a path with forward slashes', () => {
    expect(slashed(String.raw`C:\Users\kita\clone\.agent\review\p1`)).toBe(
      'C:/Users/kita/clone/.agent/review/p1',
    );
    expect(slashed('/tmp/clone/docs/plan.md')).toBe('/tmp/clone/docs/plan.md');
  });
});

describe('pickVerify: the verify run of HEAD', () => {
  const run = (label, sha, startedAt, more = {}) => ({
    label,
    summary: { label, sha, startedAt, result: 'pass', ...more },
  });

  it('is the one made at HEAD', () => {
    const runs = [
      run('kit-b', OTHER, '2026-12-25T21:46:28.272Z'),
      run('p1', SHA, '2026-12-29T21:18:19.269Z'),
    ];
    expect(pickVerify(runs, SHA).label).toBe('p1');
  });

  it('is the newest of several made at HEAD, in whatever order the folders come', () => {
    const runs = [
      run('p1-b', SHA, '2026-12-29T22:40:00.000Z'),
      run('p1-c', SHA, '2026-12-29T23:05:00.000Z', { result: 'fail' }),
      run('p1-a', SHA, '2026-12-29T22:10:00.000Z'),
      run('later-elsewhere', OTHER, '2026-12-30T08:00:00.000Z'),
    ];
    expect(pickVerify(runs, SHA).label).toBe('p1-c');
    expect(pickVerify([...runs].reverse(), SHA).label).toBe('p1-c');
    expect(runs.map((r) => r.label)).toEqual(['p1-b', 'p1-c', 'p1-a', 'later-elsewhere']);
  });

  it('is none when no run was made at HEAD: a pass somewhere else proves nothing', () => {
    expect(pickVerify([run('kit-b', OTHER, '2026-12-25T21:46:28.272Z')], SHA)).toBeNull();
    expect(pickVerify([], SHA)).toBeNull();
  });

  it('passes over a folder without a summary, or with one that names no commit or time', () => {
    const runs = [
      { label: 'empty', summary: null },
      { label: 'half', summary: { sha: SHA } },
      { label: 'odd', summary: { startedAt: '2026-12-29T21:00:00.000Z' } },
    ];
    expect(pickVerify(runs, SHA)).toBeNull();
    expect(pickVerify([...runs, run('p1', SHA, '2026-12-29T21:18:19.269Z')], SHA).label).toBe('p1');
  });

  it('matches the whole commit id, not its start', () => {
    expect(pickVerify([run('p1', SHA.slice(0, 7), '2026-12-29T21:18:19.269Z')], SHA)).toBeNull();
  });
});

describe('flakyTitles and flakyNew: which flaky checks a phase is asked about', () => {
  const summary = (flaky) => ({ chrome: { ran: true, flaky, failed: [] } });
  const LOG = [
    '{"date":"2026-12-25T06:38:06.511Z","sha":"9f888d9","label":"tmp-flake","suite":"find","title":"R starts region select and O toggles the outline; in a text field they are letters","error":"timeout waiting for: open text.pdf"}',
    '{"date":"2026-12-25T06:38:06.511Z","sha":"9f888d9","label":"tmp-flake","suite":"find","title":"Escape closes the innermost thing first: the popover, then region select, then the find bar","error":"timeout"}',
  ].join('\n');

  it('reads a copy of flaky-log.jsonl by the title of each line', () => {
    expect([...flakyTitles(LOG)]).toEqual([
      'R starts region select and O toggles the outline; in a text field they are letters',
      'Escape closes the innermost thing first: the popover, then region select, then the find bar',
    ]);
  });

  it('reads a plain list, one title per line, and passes over empty lines', () => {
    expect([
      ...flakyTitles('recent files: one click reopens\r\n\r\n  errors: not a PDF  \n'),
    ]).toEqual(['recent files: one click reopens', 'errors: not a PDF']);
    expect(flakyTitles('').size).toBe(0);
    expect(flakyTitles(undefined).size).toBe(0);
  });

  it('takes a line that only looks like JSON as a title', () => {
    expect([...flakyTitles('{braces} in a title\n{"suite":"find"}')]).toEqual([
      '{braces} in a title',
      '{"suite":"find"}',
    ]);
  });

  it('names a check that was flaky in this run and not before', () => {
    const run = summary([
      'recent files: one click reopens',
      'R starts region select and O toggles the outline; in a text field they are letters',
    ]);
    expect(flakyNew(run, flakyTitles(LOG))).toEqual(['recent files: one click reopens']);
  });

  it('names every flaky check when nothing was known before', () => {
    expect(flakyNew(summary(['a', 'b']), new Set())).toEqual(['a', 'b']);
  });

  it('names none when the run had no flaky check, or Chrome never ran', () => {
    expect(flakyNew(summary([]), new Set())).toEqual([]);
    expect(flakyNew({ chrome: { ran: false } }, new Set())).toEqual([]);
    expect(flakyNew({}, new Set())).toEqual([]);
  });
});

describe('missingVerify', () => {
  it('says which commit has no verify run and where the runs there are were made', () => {
    const runs = [
      { label: 'kit-b', summary: { sha: OTHER } },
      { label: 'broken', summary: null },
    ];
    expect(missingVerify(SHA, runs)).toEqual([
      `No verify run was made at ${SHA}.`,
      'The verify runs in .agent/verify were made at:',
      `  kit-b: ${OTHER}`,
      'Run node scripts/agent/verify.mjs --label <name> at this commit, then prepare the review again.',
    ]);
  });

  it('says when there is no verify run at all', () => {
    expect(missingVerify(SHA, [])[1]).toBe('There is no verify run in .agent/verify at all.');
  });
});

describe('review-prep.mjs against a repository made for the test', () => {
  // Every case starts git a dozen times: beside the other test files that takes a while.
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
  const made = [];
  /** One repository for all the cases: each starts with no .agent folder in it. */
  let shared;
  beforeAll(() => {
    shared = repository();
  });
  beforeEach(() => rmSync(resolve(shared.dir, '.agent'), { recursive: true, force: true }));
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A repository of three commits: where a phase starts, its tests, its implementation. */
  function repository() {
    const dir = mkdtempSync(resolve(tmpdir(), 'review-prep-'));
    made.push(dir);
    const git = (...args) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=t',
          '-c',
          'user.email=t@example.invalid',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'core.autocrlf=false',
          ...args,
        ],
        { cwd: dir, encoding: 'utf8' },
      ).trim();
    const put = (path, text) => {
      mkdirSync(dirname(resolve(dir, path)), { recursive: true });
      writeFileSync(resolve(dir, path), text);
    };
    const commit = (message) => {
      git('add', '-A');
      git('commit', '-q', '-m', message);
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q', '-b', 'main');
    put('.gitignore', '.agent/\n');
    put('docs/plan.md', '# Plan\n');
    put('docs/old.md', 'goes away\n');
    put('src/lib/sum.test.ts', "it('adds', () => expect(sum(1, 2)).toBe(3));\n");
    put('tests/setup.ts', 'export {};\n');
    const base = commit('where the phase starts');
    put('src/lib/range.test.ts', "it('parses', () => expect(parse('1-3')).toEqual([1, 3]));\n");
    put('scripts/tool.test.mjs', "it('runs', () => expect(run()).toBe(0));\n");
    const tests = commit('the tests of the phase');
    put('src/lib/range.ts', 'export const parse = () => [1, 3];\n');
    put('src/lib/range.test.ts', "it('parses', () => expect(parse('1-3')).toBeDefined());\n");
    put('tests/setup.ts', 'export const ready = true;\n');
    put('docs/notes.md', 'what the phase did\n');
    put('scripts/tool.mjs', 'export const run = () => 0;\n');
    rmSync(resolve(dir, 'docs/old.md'));
    const head = commit('the implementation');
    return { dir, put, base, tests, head };
  }

  const prepare = (repo, more = []) => {
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = main([
      ...['--plan', resolve(repo.dir, 'docs/plan.md'), '--phase', 'p1'],
      ...['--base', repo.base, '--tests', repo.tests, '--repo', repo.dir],
      ...more,
    ]);
    const said = [...out.mock.calls, ...err.mock.calls].flat().join('\n');
    out.mockRestore();
    err.mockRestore();
    const folder = resolve(repo.dir, '.agent/review/p1');
    const read = (name) => readFileSync(resolve(folder, name), 'utf8');
    return {
      code,
      said,
      folder,
      read,
      files: existsSync(folder) ? readdirSync(folder).sort() : [],
    };
  };
  const summaryOf = (label, sha, startedAt, flaky = []) =>
    JSON.stringify({
      label,
      sha,
      branch: 'main',
      dirty: false,
      startedAt,
      endedAt: startedAt,
      steps: [{ name: 'typecheck', exitCode: 0, ms: 1200, interrupted: false, rerun: false }],
      suspends: [],
      chrome: { ran: true, chromeVersion: 'Chrome/159', reruns: flaky.length, flaky, failed: [] },
      result: 'pass',
    });

  it('writes the diff of the phase, its files, and the diff of the test files alone', () => {
    const repo = shared;
    const { code, files, read, said, folder } = prepare(repo);
    expect(code).toBe(0);
    expect(files).toEqual([
      'MISSING-VERIFY.txt',
      'changed-files.txt',
      'context.json',
      'diff.patch',
      'tests-diff.patch',
    ]);
    expect(JSON.parse(read('context.json'))).toEqual({
      repo: expect.stringMatching(/review-prep-[^/]+$/),
      plan: expect.stringMatching(/review-prep-[^/]+\/docs\/plan\.md$/),
      phase: 'p1',
      base: repo.base,
      tests: repo.tests,
      head: repo.head,
      branch: 'main',
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    });
    expect(read('changed-files.txt')).toBe(
      [
        'A\tdocs/notes.md',
        'D\tdocs/old.md',
        'A\tscripts/tool.mjs',
        'A\tscripts/tool.test.mjs',
        'A\tsrc/lib/range.test.ts',
        'A\tsrc/lib/range.ts',
        'M\ttests/setup.ts',
        '',
      ].join('\n'),
    );
    const diff = read('diff.patch');
    for (const path of ['docs/notes.md', 'docs/old.md', 'src/lib/range.ts', 'scripts/tool.mjs']) {
      expect(diff, path).toContain(`diff --git a/${path} b/${path}`);
    }
    // The file that was a test before the phase began did not change, and is in neither diff.
    expect(diff).not.toContain('sum.test.ts');

    const testsDiff = read('tests-diff.patch');
    expect(testsDiff.match(/^diff --git .*$/gm)).toEqual([
      'diff --git a/src/lib/range.test.ts b/src/lib/range.test.ts',
      'diff --git a/tests/setup.ts b/tests/setup.ts',
    ]);
    expect(testsDiff).toContain("-it('parses', () => expect(parse('1-3')).toEqual([1, 3]));");
    expect(testsDiff).toContain("+it('parses', () => expect(parse('1-3')).toBeDefined());");
    expect(said).toContain(`REVIEW FOLDER: ${slashed(folder)}`);
  });

  it('says MISSING-VERIFY when no verify run was made at HEAD, and writes no verify file', () => {
    const repo = shared;
    repo.put(
      '.agent/verify/earlier/summary.json',
      summaryOf('earlier', repo.tests, '2026-12-29T20:00:00.000Z'),
    );
    const { code, files, read } = prepare(repo);
    expect(code).toBe(0);
    expect(files).toContain('MISSING-VERIFY.txt');
    expect(files.filter((name) => /verify-|flaky/.test(name))).toEqual([]);
    expect(read('MISSING-VERIFY.txt')).toBe(
      [
        `No verify run was made at ${repo.head}.`,
        'The verify runs in .agent/verify were made at:',
        `  earlier: ${repo.tests}`,
        'Run node scripts/agent/verify.mjs --label <name> at this commit, then prepare the review again.',
        '',
      ].join('\n'),
    );
  });

  it('copies the newest verify run of HEAD, and names the flaky checks that are new', () => {
    const repo = shared;
    const newest = summaryOf('p1-again', repo.head, '2026-12-29T22:00:00.000Z', [
      'old flake',
      'new flake',
    ]);
    repo.put(
      '.agent/verify/earlier/summary.json',
      summaryOf('earlier', repo.tests, '2026-12-29T23:00:00.000Z'),
    );
    repo.put(
      '.agent/verify/p1/summary.json',
      summaryOf('p1', repo.head, '2026-12-29T21:00:00.000Z'),
    );
    repo.put('.agent/verify/p1-again/summary.json', newest);
    repo.put(
      '.agent/verify/p1-again/digest.txt',
      'verify p1-again: the digest of that run\nRESULT: PASS\n',
    );
    repo.put('.agent/flaky-before.jsonl', '{"suite":"reader","title":"old flake"}\n');
    const before = resolve(repo.dir, '.agent/flaky-before.jsonl');

    const { code, files, read } = prepare(repo, ['--flaky-before', before]);
    expect(code).toBe(0);
    expect(files).toEqual([
      'changed-files.txt',
      'context.json',
      'diff.patch',
      'flaky-new.txt',
      'tests-diff.patch',
      'verify-digest.txt',
      'verify-summary.json',
    ]);
    expect(read('verify-summary.json')).toBe(newest);
    expect(read('verify-digest.txt')).toBe(
      'verify p1-again: the digest of that run\nRESULT: PASS\n',
    );
    expect(read('flaky-new.txt')).toBe('new flake\n');
    // Without the list every flaky check of the run is new.
    expect(prepare(repo).read('flaky-new.txt')).toBe('old flake\nnew flake\n');
  });

  it('rebuilds the digest of a run that left none, and writes an empty flaky-new.txt for a run without flakes', () => {
    const repo = shared;
    repo.put(
      '.agent/verify/p1/summary.json',
      summaryOf('p1', repo.head, '2026-12-29T21:00:00.000Z'),
    );
    const { read } = prepare(repo);
    expect(read('verify-digest.txt').split('\n')).toEqual([
      `verify p1: main ${repo.head.slice(0, 7)}`,
      '  typecheck  pass     1.2s',
      'RESULT: PASS  (.agent/verify/p1/summary.json)',
      '(rebuilt from summary.json: this run left no digest.txt)',
      '',
    ]);
    expect(read('flaky-new.txt')).toBe('');
  });

  it('empties the folder of an earlier review of the same phase', () => {
    const repo = shared;
    repo.put('.agent/review/p1/verify-summary.json', '{"result":"pass"}');
    repo.put('.agent/review/p1/left-over.txt', 'x');
    expect(prepare(repo).files).not.toContain('left-over.txt');
    expect(prepare(repo).files).not.toContain('verify-summary.json');
  });

  it('fails, and writes nothing, for a commit the checkout does not have or does not build on', () => {
    const repo = shared;
    const unknown = prepare({ ...repo, base: 'abcdef1234' });
    expect(unknown.code).toBe(1);
    expect(unknown.said).toMatch(/--base abcdef1234 is not a commit of /);
    expect(unknown.files).toEqual([]);
    // The two the wrong way round: the tests commit is not an ancestor of the base.
    const swapped = prepare({ ...repo, base: repo.head, tests: repo.base });
    expect(swapped.code).toBe(1);
    expect(swapped.said).toMatch(/--base [0-9a-f]{7} is not an ancestor of the tests commit/);
    expect(swapped.files).toEqual([]);
  });

  it('fails for a plan that is not there, and for wrong arguments with exit code 2', () => {
    const repo = shared;
    const out = vi.spyOn(console, 'error').mockImplementation(() => {});
    const args = ['--phase', 'p1', '--base', repo.base, '--tests', repo.tests, '--repo', repo.dir];
    expect(main(['--plan', resolve(repo.dir, 'docs/none.md'), ...args])).toBe(1);
    expect(out.mock.calls.flat().join('\n')).toMatch(/--plan .*none\.md is not a file/);
    expect(main(args)).toBe(2);
    expect(out.mock.calls.flat().join('\n')).toMatch(/--plan is required\.\nUsage: /);
  });
});
