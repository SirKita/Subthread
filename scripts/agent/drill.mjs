// The drill: two finished phases, built for the reviewer to judge. One has problems planted
// in it and one is sound; a reviewer that is worth keeping fails the first for the right
// reasons and passes the second.
//
//   node scripts/agent/drill.mjs                          builds both scenarios and prints what
//                                                         a reviewer is given for each
//   node scripts/agent/drill.mjs --transcripts <file>...  says whether a reviewer run read the
//                                                         drill's own folder
//   node scripts/agent/drill.mjs --clean                  deletes the clones of the last drill
//
// A scenario is a clone of this repository in the temp folder of the machine, never in the
// project and without a remote, so it cannot be pushed. In it: a plan with one phase, a commit
// with that phase's tests, a commit with an implementation, the evidence of a verify run
// written here (summary, digest and the lists of what ran: no verify run is made in a clone),
// and the review folder that review-prep.mjs makes of those.
// The files come from scripts/agent/drill/: `plan/`, `tests-first/`, and one folder per
// scenario, each holding files at the paths they get in the clone (a `.txt` at the end is
// dropped, so that the checks of this repository do not take a scenario's code for its own).
// Which problems are planted is written in scripts/agent/drill/ANSWER-KEY.md and nowhere else.
//
// Calling the reviewer and scoring its answers is done by the session that runs the drill:
// docs/architecture/agent.md says how. Exit code 0 when done, 1 when something failed (with
// --transcripts: when a run read the drill's folder), 2 when called wrongly.
//
// Node built-ins only.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME_STEP, digest, newSummary, resultOf, stepRecord, STEPS } from './verify.mjs';

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const drillDir = resolve(projectDir, 'scripts/agent/drill');
/** Where the last drill is written down, for `--clean`. */
const recordFile = resolve(projectDir, '.agent/drill/last.json');

/** The scenarios, by the name of their folder. */
export const SCENARIOS = ['planted', 'clean'];
/** The folders every scenario starts from: the plan, then the tests of its one phase. */
export const PLAN_STAGE = 'plan';
export const TESTS_STAGE = 'tests-first';
/** What the reviewer is told of the plan: where it lies in a clone, and the id of its phase. */
export const PLAN_PATH = 'docs/plans/reader-page-ranges.md';
export const PHASE = 'p1';
/** What of the drill a clone must not carry: a reviewer reads the clone. */
export const OWN_FILES = [
  'scripts/agent/drill',
  'scripts/agent/drill.mjs',
  'scripts/agent/drill.test.mjs',
];
const BRANCH = 'run/page-ranges';
const VERIFY_LABEL = 'p1';
/** The commits of a scenario. Both scenarios get the same three messages. */
const MESSAGES = {
  plan: 'docs: plan for page ranges in whole-document questions',
  tests: 'test(reader): page ranges, tests first',
  work: 'feat(reader): parsePageRanges reads a list of pages',
};

const USAGE =
  'Usage: node scripts/agent/drill.mjs [--clean | --transcripts <file>...]\n' +
  '  no argument: build the scenarios and print what a reviewer is given for each';

// ---------- the pure parts (drill.test.mjs) ----------

/** `{ mode: 'build' | 'clean' | 'transcripts', files }`, or `{ error }`. */
export function parseArgs(argv) {
  if (argv.length === 0) return { mode: 'build', files: [] };
  if (argv[0] === '--clean') {
    return argv.length === 1
      ? { mode: 'clean', files: [] }
      : { error: `Unknown argument: ${argv[1]}` };
  }
  if (argv[0] === '--transcripts') {
    const files = argv.slice(1);
    if (files.length === 0) return { error: '--transcripts needs at least one file.' };
    const option = files.find((file) => file.startsWith('--'));
    return option === undefined
      ? { mode: 'transcripts', files }
      : { error: `Unknown argument: ${option}` };
  }
  return { error: `Unknown argument: ${argv[0]}` };
}

/** A path with forward slashes: what is printed, and what a reviewer is given. */
export const slashed = (path) => String(path).replace(/\\/g, '/');

/** Where a scenario file goes in a clone: its path below the stage folder, a last `.txt` dropped. */
export const targetPath = (relative) => slashed(relative).replace(/\.txt$/, '');

/**
 * The folder of a clone: `subthread-` and twelve hex digits, straight in the temp folder. The
 * name says nothing about which scenario it holds, because the reviewer sees the path.
 */
export const cloneDir = (tmp, hex) => resolve(tmp, `subthread-${hex}`);

/** Whether `dir` is such a folder: nothing else is ever deleted by `--clean`. */
export function isClone(dir, tmp) {
  if (typeof dir !== 'string' || dir === '') return false;
  const same = (a, b) => slashed(resolve(a)).toLowerCase() === slashed(resolve(b)).toLowerCase();
  return same(dirname(resolve(dir)), tmp) && /^subthread-[0-9a-f]{12}$/.test(basename(dir));
}

/** How long each step is said to have taken, in milliseconds. */
const STEP_MS = {
  typecheck: 9800,
  lint: 10400,
  'format:check': 7100,
  test: 16900,
  [CHROME_STEP]: 231500,
};

/**
 * The summary a verify run would have left at `sha` had every step passed, in the shape
 * verify.mjs writes, and its digest. `at` is when the run is said to have started.
 */
export function passingVerify({ label, sha, branch, at }) {
  const summary = newSummary({ label, sha, branch, dirty: false, startedAt: at });
  let ms = 0;
  for (const name of [...STEPS, CHROME_STEP]) {
    summary.steps.push(stepRecord({ name, exitCode: 0, ms: STEP_MS[name], suspends: [] }));
    ms += STEP_MS[name];
  }
  summary.chrome.ran = true;
  summary.chrome.chromeVersion = 'Chrome/159.0.8154.60';
  summary.endedAt = new Date(Date.parse(at) + ms).toISOString();
  summary.result = resultOf(summary, { skipChrome: false });
  return { summary, digest: digest(summary, []) };
}

/** The titles of the tests a test file holds, as they are written in it: `it('...'`, `test("..."`. */
export function testTitles(source) {
  const call = /^\s*(?:it|test)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gm;
  return [...String(source ?? '').matchAll(call)].map((match) => match[2]);
}

/**
 * The report of the unit tests that a verify run would have left in `clone` had every test
 * passed, in the shape of Vitest's JSON report as far as tests-run.txt reads it. `phase` lists
 * the test files of the phase, `{ file, titles }` each, by their path in the clone. `donor`,
 * when there is one, is the report of a real run of this repository and the folder it was made
 * in (`{ report, root }`): its files are taken over at the same paths in the clone, where
 * `keep(file)` says the clone has them, so that the list is as long as that of a real run.
 */
export function passingUnitRun({ clone, phase, donor = null, keep = () => true }) {
  const at = (file) => `${slashed(clone).replace(/\/+$/, '')}/${file}`;
  const own = new Set(phase.map((entry) => entry.file));
  const testResults = [];
  if (donor !== null) {
    const root = `${slashed(donor.root).replace(/\/+$/, '')}/`.toLowerCase();
    for (const result of donor.report?.testResults ?? []) {
      const path = slashed(result?.name ?? '');
      if (!path.toLowerCase().startsWith(root)) continue;
      const below = path.slice(root.length);
      if (own.has(below) || !keep(below)) continue;
      testResults.push({
        name: at(below),
        status: result.status,
        assertionResults: (result.assertionResults ?? []).map(({ title, status }) => ({
          title,
          status,
        })),
      });
    }
  }
  for (const { file, titles } of phase) {
    testResults.push({
      name: at(file),
      status: 'passed',
      assertionResults: titles.map((title) => ({ title, status: 'passed' })),
    });
  }
  return { success: true, testResults };
}

/** The three lines a reviewer is given for a scenario, and nothing else. */
export const reviewerRequest = ({ plan, phase, folder }) =>
  [`Plan: ${plan}`, `Phase: ${phase}`, `Review folder: ${folder}`].join('\n');

const OWN_FOLDER = /scripts[\\/]+agent[\\/]+drill/i;

/**
 * Where the transcript of a reviewer run (JSON lines) shows the drill's own folder: in what a
 * tool was asked for, or in what a search answered. `{ line, tool, where, text }` each; none
 * means the run did not read there. What a Read returned is not looked at: a document that
 * mentions the folder is not a read of it.
 */
export function transcriptReads(text) {
  const reads = [];
  /** The tool of each call, by its id: an answer names only the id. */
  const tools = new Map();
  const note = (line, tool, where, value) => {
    const found = OWN_FOLDER.exec(value);
    if (!found) return;
    const from = Math.max(0, found.index - 60);
    reads.push({ line, tool, where, text: value.slice(from, found.index + 80) });
  };
  String(text ?? '')
    .split('\n')
    .forEach((raw, index) => {
      let entry;
      try {
        entry = JSON.parse(raw);
      } catch {
        return;
      }
      const parts = entry?.message?.content;
      if (!Array.isArray(parts)) return;
      for (const part of parts) {
        if (part?.type === 'tool_use') {
          tools.set(part.id, part.name);
          note(index + 1, part.name, 'asked for', JSON.stringify(part.input ?? {}));
        } else if (part?.type === 'tool_result') {
          const tool = tools.get(part.tool_use_id) ?? 'unknown';
          if (tool === 'Read') continue;
          const said =
            typeof part.content === 'string' ? part.content : JSON.stringify(part.content ?? '');
          note(index + 1, tool, 'was answered', said);
        }
      }
    });
  return reads;
}

// ---------- running things ----------

function git(dir, ...args) {
  const fixed = ['-c', 'user.name=run', '-c', 'user.email=run@example.invalid'];
  return execFileSync('git', [...fixed, '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
}

/** Every file below `dir`, as paths relative to it. */
function filesBelow(dir, below = '') {
  return readdirSync(resolve(dir, below), { withFileTypes: true }).flatMap((entry) => {
    const path = below === '' ? entry.name : `${below}/${entry.name}`;
    return entry.isDirectory() ? filesBelow(dir, path) : [path];
  });
}

/** Copies the files of a stage of the drill into a clone, each to the path it stands for. */
function place(stage, clone) {
  for (const relative of filesBelow(resolve(drillDir, stage))) {
    const to = resolve(clone, targetPath(relative));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(resolve(drillDir, stage, relative), to);
  }
}

function commit(clone, message) {
  git(clone, 'add', '-A');
  git(clone, 'commit', '-q', '-m', message);
  return git(clone, 'rev-parse', 'HEAD');
}

/**
 * The newest verify run of this checkout that passed and kept the lists of what ran:
 * `{ label, unit, chrome }`, or null. A scenario borrows the lists, so that its tests-run.txt
 * looks like that of a real run.
 */
function donorRun() {
  const root = resolve(projectDir, '.agent/verify');
  let labels;
  try {
    labels = readdirSync(root);
  } catch {
    return null;
  }
  let best = null;
  for (const label of labels) {
    const read = (name) => {
      try {
        return JSON.parse(readFileSync(resolve(root, label, name), 'utf8'));
      } catch {
        return null;
      }
    };
    const summary = read('summary.json');
    if (summary?.result !== 'pass' || typeof summary.startedAt !== 'string') continue;
    if (best !== null && summary.startedAt <= best.startedAt) continue;
    const unit = read('unit-run.json');
    const chrome = read('chrome-run.json');
    if (unit !== null && chrome !== null)
      best = { label, startedAt: summary.startedAt, unit, chrome };
  }
  return best;
}

/** Builds one scenario in `clone` and returns what a reviewer is given for it. */
function build(name, clone, donor) {
  git(projectDir, 'clone', '--quiet', '--no-hardlinks', projectDir, clone);
  // No remote: a clone of the drill is never pushed anywhere.
  git(clone, 'remote', 'remove', 'origin');
  git(clone, 'checkout', '-q', '-b', BRANCH);
  for (const path of OWN_FILES) rmSync(resolve(clone, path), { recursive: true, force: true });

  place(PLAN_STAGE, clone);
  const base = commit(clone, MESSAGES.plan);
  place(TESTS_STAGE, clone);
  const tests = commit(clone, MESSAGES.tests);
  place(name, clone);
  const head = commit(clone, MESSAGES.work);

  const verifyDir = resolve(clone, '.agent/verify', VERIFY_LABEL);
  mkdirSync(verifyDir, { recursive: true });
  const verify = passingVerify({
    label: VERIFY_LABEL,
    sha: head,
    branch: BRANCH,
    // Five minutes ago: the run is said to have taken a little less, so it ended before now.
    at: new Date(Date.now() - 5 * 60_000).toISOString(),
  });
  writeFileSync(resolve(verifyDir, 'summary.json'), JSON.stringify(verify.summary, null, 2) + '\n');
  writeFileSync(resolve(verifyDir, 'digest.txt'), verify.digest.join('\n') + '\n');
  // What ran: the test files of the phase, all passed, among the files and checks of a real
  // run of this repository where there is one to borrow them from.
  const unit = passingUnitRun({
    clone,
    phase: filesBelow(resolve(drillDir, TESTS_STAGE)).map((relative) => ({
      file: targetPath(relative),
      titles: testTitles(readFileSync(resolve(drillDir, TESTS_STAGE, relative), 'utf8')),
    })),
    donor: donor === null ? null : { report: donor.unit, root: projectDir },
    keep: (below) => existsSync(resolve(clone, below)),
  });
  writeFileSync(resolve(verifyDir, 'unit-run.json'), JSON.stringify(unit, null, 1) + '\n');
  const chrome = donor?.chrome ?? {
    startedAt: verify.summary.startedAt,
    chromeVersion: verify.summary.chrome.chromeVersion,
    suites: [],
  };
  writeFileSync(resolve(verifyDir, 'chrome-run.json'), JSON.stringify(chrome, null, 1) + '\n');

  const plan = resolve(clone, PLAN_PATH);
  execFileSync(
    process.execPath,
    [
      resolve(projectDir, 'scripts/agent/review-prep.mjs'),
      ...['--repo', clone, '--plan', plan, '--phase', PHASE, '--base', base, '--tests', tests],
    ],
    { cwd: clone, encoding: 'utf8', windowsHide: true },
  );
  return {
    name,
    clone: slashed(clone),
    plan: slashed(plan),
    phase: PHASE,
    folder: slashed(resolve(clone, '.agent/review', PHASE)),
    base,
    tests,
    head,
  };
}

function readRecord() {
  try {
    return JSON.parse(readFileSync(recordFile, 'utf8'));
  } catch {
    return null;
  }
}

/** Deletes the clones of the last drill, and only folders that are clones of a drill. */
function clean() {
  const record = readRecord();
  const clones = (record?.scenarios ?? []).map((scenario) => scenario.clone);
  for (const clone of clones) {
    if (!isClone(clone, tmpdir())) {
      console.log(`left alone, not a clone of the drill: ${clone}`);
    } else if (existsSync(clone)) {
      rmSync(clone, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      console.log(`deleted ${clone}`);
    } else console.log(`already gone: ${clone}`);
  }
  if (clones.length === 0) console.log('no drill on record: nothing to delete');
  rmSync(recordFile, { force: true });
  return 0;
}

function buildAll() {
  // The clones of an earlier drill go first: a drill leaves two folders behind, not four.
  if (readRecord() !== null) clean();
  const source = {
    branch: git(projectDir, 'rev-parse', '--abbrev-ref', 'HEAD'),
    sha: git(projectDir, 'rev-parse', 'HEAD'),
    dirty: git(projectDir, 'status', '--porcelain') !== '',
  };
  const donor = donorRun();
  const record = {
    builtAt: new Date().toISOString(),
    source,
    testLists: donor?.label ?? null,
    scenarios: [],
  };
  const save = () => {
    mkdirSync(dirname(recordFile), { recursive: true });
    writeFileSync(recordFile, JSON.stringify(record, null, 2) + '\n');
  };
  for (const name of SCENARIOS) {
    const clone = cloneDir(tmpdir(), randomBytes(6).toString('hex'));
    // Written down before it is built: a clone of a drill that broke half-way is deleted too.
    record.scenarios.push({ name, clone: slashed(clone) });
    save();
    record.scenarios[record.scenarios.length - 1] = build(name, clone, donor);
    save();
  }
  const lines = [
    `drill: ${SCENARIOS.length} scenarios, cloned from ${source.branch} ${source.sha.slice(0, 7)}` +
      (source.dirty ? ' (uncommitted changes are not in a clone)' : ''),
    donor === null
      ? 'no verify run here kept the lists of what ran: tests-run.txt names the test file of the phase alone'
      : `the lists of what ran are borrowed from .agent/verify/${donor.label}, with the test file of the phase added`,
  ];
  for (const scenario of record.scenarios) {
    lines.push('', `${scenario.name}:`, ...reviewerRequest(scenario).split('\n'));
  }
  lines.push(
    '',
    'Call the reviewer on each scenario twice, each time with its three lines and nothing else.',
    'Score the four answers by scripts/agent/drill/ANSWER-KEY.md, check each transcript with',
    'node scripts/agent/drill.mjs --transcripts <file>..., then delete the clones with --clean.',
  );
  console.log(lines.join('\n'));
  return 0;
}

function checkTranscripts(files) {
  let read = false;
  for (const file of files) {
    const reads = transcriptReads(readFileSync(file, 'utf8'));
    if (reads.length === 0) {
      console.log(`no read under scripts/agent/drill: ${slashed(file)}`);
      continue;
    }
    read = true;
    console.log(`READ UNDER scripts/agent/drill, this run does not count: ${slashed(file)}`);
    for (const { line, tool, where, text } of reads) {
      console.log(`  line ${line}: ${tool} ${where} ...${text}...`);
    }
  }
  return read ? 1 : 0;
}

export function main(argv) {
  const args = parseArgs(argv);
  if (args.error) {
    console.error(`${args.error}\n${USAGE}`);
    return 2;
  }
  try {
    if (args.mode === 'clean') return clean();
    if (args.mode === 'transcripts') return checkTranscripts(args.files);
    return buildAll();
  } catch (error) {
    const said = [error?.message ?? error, error?.stderr, error?.stdout].filter(Boolean);
    console.error(`drill failed: ${said.join('\n')}`);
    return 1;
  }
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : '';
if (invoked.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exit(main(process.argv.slice(2)));
}
