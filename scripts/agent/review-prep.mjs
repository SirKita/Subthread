// The evidence a reviewer judges one finished phase by, collected by commands.
//
//   node scripts/agent/review-prep.mjs --plan <path> --phase <id> --base <sha> --tests <sha>
//                                      [--repo <dir>] [--flaky-before <file>]
//
// Writes `<repo>/.agent/review/<phase>/` (the repo is this project unless `--repo` names
// another checkout):
//
//   context.json         { repo, plan, phase, base, tests, head, branch, createdAt }
//   diff.patch           git diff <base>..HEAD: what the phase changed
//   changed-files.txt    the files of that diff, one per line, with A, M or D before a tab
//   tests-diff.patch     git diff <tests>..HEAD for test files only: what happened to the
//                        tests after the commit that wrote them first
//   commits.txt          git log --stat <base>..HEAD: the commits of the phase and the files
//                        of each, so that it can be seen what the tests commit held
//   verify-summary.json  summary.json and digest.txt of the newest verify run made at HEAD
//   verify-digest.txt    on a clean tree (.agent/verify/<label>/)
//   tests-run.txt        from that run: every unit-test file with how many of its tests
//                        passed, failed and were skipped, and every Chrome check with its
//                        status
//   flaky-new.txt        the checks that were flaky in that run and are not named in the
//                        `--flaky-before` file (lines of .agent/flaky-log.jsonl); empty when
//                        there are none
//   MISSING-VERIFY.txt   instead of the last four, when no verify run was made at HEAD or
//                        the only ones were made with uncommitted changes
//
// `<base>` is the commit the phase started from, `<tests>` the commit that added its tests
// before any implementation. Nothing in the folder is typed by hand: every file is the output
// of a command or a copy of what one left. Exit code 0 when the folder was written, 1 when it
// could not be, 2 when called wrongly.
//
// Node built-ins only. The decisions and their reasons: docs/architecture/agent.md.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, unitFiles } from './verify.mjs';

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const USAGE =
  'Usage: node scripts/agent/review-prep.mjs --plan <path> --phase <id> --base <sha> --tests <sha> [--repo <dir>] [--flaky-before <file>]';

/**
 * What counts as a test file, as git pathspecs: the unit tests beside the code, those of the
 * scripts, and everything under tests/ (setup, fakes, fixtures, the Chrome suites).
 */
export const TEST_PATHSPECS = [
  ':(glob)src/**/*.test.ts',
  ':(glob)scripts/**/*.test.mjs',
  ':(glob)tests/**',
];

// ---------- the pure parts (review-prep.test.mjs) ----------

const OPTIONS = {
  '--plan': 'plan',
  '--phase': 'phase',
  '--base': 'base',
  '--tests': 'tests',
  '--repo': 'repo',
  '--flaky-before': 'flakyBefore',
};

/** `{ plan, phase, base, tests, repo, flakyBefore }`, or `{ error }` when the arguments make no sense. */
export function parseArgs(argv) {
  const args = { plan: null, phase: null, base: null, tests: null, repo: null, flakyBefore: null };
  for (let i = 0; i < argv.length; i += 2) {
    const key = OPTIONS[argv[i]];
    if (key === undefined) return { error: `Unknown argument: ${argv[i]}` };
    const value = argv[i + 1];
    if (value === undefined || value === '') return { error: `${argv[i]} needs a value.` };
    args[key] = value;
  }
  for (const flag of ['--plan', '--phase', '--base', '--tests']) {
    if (args[OPTIONS[flag]] === null) return { error: `${flag} is required.` };
  }
  // The phase names a folder.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(args.phase)) {
    return { error: `Phase "${args.phase}": letters, digits, dot, dash and underscore only.` };
  }
  // A commit id and nothing else: a branch name moves, and a word with a dash is an option.
  for (const flag of ['--base', '--tests']) {
    const value = args[OPTIONS[flag]];
    if (!/^[0-9a-f]{4,64}$/i.test(value)) {
      return { error: `${flag} ${value}: a commit id, 4 to 64 hex digits.` };
    }
  }
  return args;
}

/** A path as it is written into the evidence: forward slashes on every platform. */
export const slashed = (path) => String(path).replace(/\\/g, '/');

/**
 * The verify run a reviewer is shown: of `runs` (`{ label, summary }` each, one per folder of
 * .agent/verify) the one made at `head` that started last, or null when none was made there.
 * A run made with uncommitted changes (`dirty`) does not count: what it verified was not the
 * commit.
 */
export function pickVerify(runs, head) {
  const made = runs.filter(
    (run) =>
      run?.summary?.sha === head &&
      run.summary.dirty !== true &&
      typeof run.summary.startedAt === 'string',
  );
  if (made.length === 0) return null;
  return made.reduce((newest, run) =>
    run.summary.startedAt > newest.summary.startedAt ? run : newest,
  );
}

/**
 * The checks a `--flaky-before` file names. Its format is that of .agent/flaky-log.jsonl: one
 * JSON object per line, with the check's `title`. A copy of that log made when a run starts is
 * such a file, and an empty file names no check. Throws for a line that is anything else: a
 * wrong file must not read as "nothing was flaky before".
 */
export function flakyTitles(text) {
  const titles = new Set();
  String(text ?? '')
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const line = raw.trim();
      if (line === '') return;
      let entry = null;
      try {
        entry = JSON.parse(line);
      } catch {
        /* not JSON: refused below */
      }
      if (entry === null || typeof entry !== 'object' || typeof entry.title !== 'string') {
        throw new Error(
          `line ${index + 1} is not a line of flaky-log.jsonl (a JSON object with a "title")`,
        );
      }
      titles.add(entry.title);
    });
  return titles;
}

/** The checks that were flaky in a verify run and are not among `before` (a set of titles). */
export function flakyNew(summary, before) {
  return (summary?.chrome?.flaky ?? []).filter((title) => !before.has(title));
}

/**
 * What MISSING-VERIFY.txt says: which commit has no verify run that counts, whether one was
 * made there with uncommitted changes, and which commits the runs there are were made at.
 */
export function missingVerify(head, runs) {
  const known = runs.filter((run) => typeof run?.summary?.sha === 'string');
  const dirty = known.filter((run) => run.summary.sha === head && run.summary.dirty === true);
  const seen = known.map(
    (run) =>
      `  ${run.label}: ${run.summary.sha}${run.summary.dirty === true ? ' (with uncommitted changes)' : ''}`,
  );
  return [
    dirty.length === 0
      ? `No verify run was made at ${head}.`
      : `No verify run of a clean tree was made at ${head}.`,
    ...(dirty.length === 0
      ? []
      : [
          `A run made there with uncommitted changes does not count, because what it verified was not this commit: ${dirty.map((run) => run.label).join(', ')}.`,
        ]),
    seen.length === 0
      ? 'There is no verify run in .agent/verify at all.'
      : 'The verify runs in .agent/verify were made at:',
    ...seen,
    'Commit, run node scripts/agent/verify.mjs --label <name> at this commit, then prepare the review again.',
  ];
}

/**
 * What tests-run.txt says of a verify run: every unit-test file that ran, with how many of
 * its tests passed, failed and were skipped, and every Chrome check with its status. `unit`
 * is the run's unit-run.json (Vitest's JSON report) and `chrome` its chrome-run.json, each
 * null where the run left none; `repo` is the checkout, for paths below it.
 */
export function testsRun({ summary, unit, chrome, repo }) {
  const from = `.agent/verify/${summary?.label ?? '?'}`;
  const lines = [];
  if (unit === null) {
    lines.push(`Unit tests: no record. This verify run left no unit-run.json (${from}).`);
  } else {
    const files = unitFiles(unit, repo);
    const sum = (key) => files.reduce((total, entry) => total + entry[key], 0);
    lines.push(
      `Unit tests: ${files.length} file(s) ran, ${sum('passed')} passed, ${sum('failed')} failed, ${sum('skipped')} skipped (${from}/unit-run.json)`,
      '  passed  failed  skipped  file',
    );
    for (const entry of files) {
      const counts = [entry.passed, entry.failed, entry.skipped]
        .map((count, index) => String(count).padStart([8, 8, 9][index]))
        .join('');
      const note = entry.loaded ? '' : '  (did not load: none of its tests ran)';
      lines.push(`${counts}  ${entry.file}${note}`);
    }
  }
  lines.push('');
  if (summary?.chrome?.ran !== true) {
    lines.push('Chrome checks: Chrome did not run in this verify run.');
  } else if (chrome === null) {
    lines.push(`Chrome checks: no record. This verify run left no chrome-run.json (${from}).`);
  } else {
    const flaky = new Set(summary.chrome.flaky ?? []);
    const again = new Set(summary.chrome.failed ?? []);
    const checks = (chrome.suites ?? []).flatMap((suite) =>
      (suite.checks ?? []).map((check) => ({ suite: suite.name, ...check })),
    );
    const count = (status) => checks.filter((check) => check.status === status).length;
    lines.push(
      `Chrome checks: ${checks.length} check(s), ${count('pass')} pass, ${count('fail')} fail, ${count('skip')} skip (${from}/chrome-run.json)`,
    );
    for (const check of checks) {
      let note = '';
      if (check.status === 'skip') note = `  (${check.reason ?? 'no reason given'})`;
      else if (check.status === 'fail' && flaky.has(check.title)) {
        note = '  (passed when run again: flaky)';
      } else if (check.status === 'fail' && again.has(check.title)) {
        note = '  (failed again when run again)';
      }
      lines.push(`  ${String(check.status).padEnd(4)}  ${check.suite}: ${check.title}${note}`);
    }
    for (const suite of chrome.suites ?? []) {
      if (suite.fatal) lines.push(`  FATAL ${suite.name}: the suite broke outside a check`);
    }
  }
  return lines;
}

// ---------- running things ----------

/** Options that keep a person's git settings out of the evidence. */
const PLAIN = ['-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '--no-pager'];
const DIFF = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];

function git(repo, ...args) {
  return execFileSync('git', [...PLAIN, ...args], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  }).trim();
}

/** Whether a git command ended well: for the questions git answers with its exit code. */
function gitOk(repo, ...args) {
  return (
    spawnSync('git', [...PLAIN, ...args], { cwd: repo, stdio: 'ignore', windowsHide: true })
      .status === 0
  );
}

/** Runs a git command with `file` as its stdout: git writes the file, nothing passes through here. */
function gitToFile(repo, file, ...args) {
  const out = openSync(file, 'w');
  try {
    const done = spawnSync('git', [...PLAIN, ...args], {
      cwd: repo,
      stdio: ['ignore', out, 'pipe'],
      encoding: 'utf8',
      windowsHide: true,
    });
    if (done.status !== 0) {
      throw new Error(
        `git ${args.join(' ')} failed: ${(done.stderr ?? '').trim() || done.error?.message}`,
      );
    }
  } finally {
    closeSync(out);
  }
}

/** Every verify run of a checkout: `{ label, dir, summary }`, the summary null when unreadable. */
function verifyRuns(repo) {
  const root = resolve(repo, '.agent/verify');
  let labels;
  try {
    labels = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  return labels.map((label) => {
    const dir = resolve(root, label);
    let summary = null;
    try {
      summary = JSON.parse(readFileSync(resolve(dir, 'summary.json'), 'utf8'));
    } catch {
      /* a folder without a summary is no run */
    }
    return { label, dir, summary };
  });
}

const lineCount = (file) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '').length;

export function main(argv) {
  const args = parseArgs(argv);
  if (args.error) {
    console.error(`${args.error}\n${USAGE}`);
    return 2;
  }
  try {
    const given = resolve(args.repo ?? projectDir);
    if (!existsSync(given)) throw new Error(`--repo ${given} does not exist.`);
    const repo = resolve(git(given, 'rev-parse', '--show-toplevel'));
    const plan = resolve(args.plan);
    if (!existsSync(plan) || !statSync(plan).isFile()) {
      throw new Error(`--plan ${plan} is not a file.`);
    }
    let before = new Set();
    if (args.flakyBefore !== null) {
      try {
        before = flakyTitles(readFileSync(args.flakyBefore, 'utf8'));
      } catch (error) {
        throw new Error(`--flaky-before ${args.flakyBefore}: ${error.message}`, { cause: error });
      }
    }

    const head = git(repo, 'rev-parse', 'HEAD');
    const branch = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
    const commit = (flag, value) => {
      try {
        return git(repo, 'rev-parse', '--verify', '--quiet', `${value}^{commit}`);
      } catch {
        throw new Error(`${flag} ${value} is not a commit of ${slashed(repo)}.`);
      }
    };
    const base = commit('--base', args.base);
    const tests = commit('--tests', args.tests);
    // A diff from a commit that HEAD does not build on would show changes the phase did not make.
    for (const [flag, older, newer, name] of [
      ['--base', base, tests, 'the tests commit'],
      ['--tests', tests, head, 'HEAD'],
    ]) {
      if (!gitOk(repo, 'merge-base', '--is-ancestor', older, newer)) {
        throw new Error(`${flag} ${older.slice(0, 7)} is not an ancestor of ${name}.`);
      }
    }

    const dir = resolve(repo, '.agent/review', args.phase);
    // What an earlier review of the same phase left must not pass for this one's.
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const written = [];
    const put = (name, text, note) => {
      writeFileSync(resolve(dir, name), text);
      written.push([name, note]);
    };

    const context = {
      repo: slashed(repo),
      plan: slashed(plan),
      phase: args.phase,
      base,
      tests,
      head,
      branch,
      createdAt: new Date().toISOString(),
    };
    put('context.json', JSON.stringify(context, null, 2) + '\n', '');

    gitToFile(repo, resolve(dir, 'diff.patch'), ...DIFF, `${base}..${head}`);
    written.push(['diff.patch', `git diff ${base.slice(0, 7)}..HEAD`]);
    gitToFile(
      repo,
      resolve(dir, 'changed-files.txt'),
      ...DIFF,
      '--name-status',
      '--no-renames',
      `${base}..${head}`,
    );
    written.push(['changed-files.txt', `${lineCount(resolve(dir, 'changed-files.txt'))} file(s)`]);
    gitToFile(
      repo,
      resolve(dir, 'tests-diff.patch'),
      ...DIFF,
      `${tests}..${head}`,
      '--',
      ...TEST_PATHSPECS,
    );
    const testFiles = git(
      repo,
      ...DIFF,
      '--name-only',
      '--no-renames',
      `${tests}..${head}`,
      '--',
      ...TEST_PATHSPECS,
    );
    written.push([
      'tests-diff.patch',
      `git diff ${tests.slice(0, 7)}..HEAD, test files only: ${testFiles === '' ? 0 : testFiles.split('\n').length} file(s)`,
    ]);

    gitToFile(
      repo,
      resolve(dir, 'commits.txt'),
      ...['log', '--stat=200,160', '--no-color', '--no-decorate', '--date=iso'],
      `${base}..${head}`,
    );
    written.push([
      'commits.txt',
      `git log --stat ${base.slice(0, 7)}..HEAD: ${git(repo, 'rev-list', '--count', `${base}..${head}`)} commit(s)`,
    ]);

    const runs = verifyRuns(repo);
    const run = pickVerify(runs, head);
    if (run === null) {
      put(
        'MISSING-VERIFY.txt',
        missingVerify(head, runs).join('\n') + '\n',
        'no verify run of a clean tree at HEAD',
      );
    } else {
      copyFileSync(resolve(run.dir, 'summary.json'), resolve(dir, 'verify-summary.json'));
      written.push([
        'verify-summary.json',
        `.agent/verify/${run.label}/summary.json, result ${run.summary.result}`,
      ]);
      const digestFile = resolve(run.dir, 'digest.txt');
      if (existsSync(digestFile)) {
        copyFileSync(digestFile, resolve(dir, 'verify-digest.txt'));
        written.push(['verify-digest.txt', `.agent/verify/${run.label}/digest.txt`]);
      } else {
        // A run made before verify.mjs kept its digest: the same lines, from the summary, without
        // the excerpts of its failures, which only that run had.
        const lines = [
          ...digest(run.summary, []),
          '(rebuilt from summary.json: this run left no digest.txt)',
        ];
        put('verify-digest.txt', lines.join('\n') + '\n', 'rebuilt from the summary');
      }
      const readJson = (name) => {
        try {
          return JSON.parse(readFileSync(resolve(run.dir, name), 'utf8'));
        } catch {
          return null;
        }
      };
      const unit = readJson('unit-run.json');
      const chrome = readJson('chrome-run.json');
      put(
        'tests-run.txt',
        testsRun({ summary: run.summary, unit, chrome, repo }).join('\n') + '\n',
        `${unit === null ? 'no record of the unit tests' : `${unitFiles(unit, repo).length} unit-test file(s)`}, ${chrome === null ? 'no record of the Chrome checks' : 'the Chrome checks'}`,
      );
      const fresh = flakyNew(run.summary, before);
      put('flaky-new.txt', fresh.map((title) => `${title}\n`).join(''), `${fresh.length} check(s)`);
    }

    const width = Math.max(...written.map(([name]) => name.length));
    console.log(
      [
        `review-prep ${args.phase}: ${branch} ${head.slice(0, 7)}, base ${base.slice(0, 7)}, tests ${tests.slice(0, 7)}`,
        ...written.map(([name, note]) => `  ${name.padEnd(width)}  ${note}`.trimEnd()),
        `REVIEW FOLDER: ${slashed(dir)}`,
      ].join('\n'),
    );
    return 0;
  } catch (error) {
    console.error(`review-prep failed: ${error?.message ?? error}`);
    return 1;
  }
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : '';
if (invoked.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exit(main(process.argv.slice(2)));
}
