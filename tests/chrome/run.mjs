// Entry point of `pnpm check:chrome`: runs the real-Chrome suites against the unpacked build
// and prints one line per check. Exit code 1 when a check fails.
//
//   node tests/chrome/run.mjs                   every suite
//   node tests/chrome/run.mjs reader            only the named suites
//   node tests/chrome/run.mjs --suite reader    the same; --suite may be repeated
//   node tests/chrome/run.mjs --suite reader --grep "recent files"
//                                               judge only the checks whose title contains
//                                               the text; --grep may be repeated (any of them)
//   node tests/chrome/run.mjs claude --record   rewrite that suite's stored baseline
//
// With --grep the other checks of the suite still run, unjudged and unprinted: the checks of a
// suite build on each other, so a check run alone would fail for want of what came before it.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { extDir, projectDir, selectChecks, sweepLeftovers, workDir } from './harness.mjs';
import { run as ask } from './ask.mjs';
import { run as claude } from './claude.mjs';
import { run as find } from './find.mjs';
import { run as reader } from './reader.mjs';
import { run as related } from './related.mjs';
import { run as threads } from './threads.mjs';

const SUITES = { reader, claude, ask, threads, find, related };
/** What the last run found, for a script to read (README.md, "Result for scripts"). */
const lastRunFile = resolve(projectDir, '.agent/chrome/last-run.json');

const usage = (message) => {
  console.error(message);
  process.exit(2);
};

/** `--suite <name>` and `--grep <text>` take the next argument; any other `--x` is a flag. */
function parseArgs(argv) {
  const parsed = { suites: [], greps: [], flags: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--suite' || arg === '--grep') {
      const value = argv[++i];
      if (value === undefined || value === '') usage(`${arg} needs a value.`);
      (arg === '--suite' ? parsed.suites : parsed.greps).push(value);
    } else if (arg.startsWith('--')) parsed.flags.push(arg);
    else parsed.suites.push(arg);
  }
  return parsed;
}

const { suites: wanted, greps, flags } = parseArgs(process.argv.slice(2));
const options = { record: flags.includes('--record') };
const unknown = wanted.filter((name) => !(name in SUITES));
if (unknown.length > 0) {
  usage(`Unknown suite: ${unknown.join(', ')}. Known: ${Object.keys(SUITES).join(', ')}.`);
}
if (!existsSync(resolve(extDir, 'manifest.json'))) {
  usage('No build in .output/chrome-mv3. Run `pnpm build` first (`pnpm check:chrome` does).');
}
mkdirSync(workDir, { recursive: true });
// Profile folders an earlier run could not remove, because its Chrome was still ending.
const leftovers = sweepLeftovers();
if (leftovers.found > 0) {
  console.error(
    `Profile folders left by earlier runs: ${leftovers.found} found, ${leftovers.removed} removed.`,
  );
}
selectChecks(greps);

const lastRun = { startedAt: new Date().toISOString(), chromeVersion: null, suites: [] };
const writeLastRun = () => {
  mkdirSync(dirname(lastRunFile), { recursive: true });
  writeFileSync(lastRunFile, JSON.stringify(lastRun, null, 1) + '\n');
};

const report = {};
let failures = 0;
let judged = 0;
try {
  for (const name of wanted.length > 0 ? wanted : Object.keys(SUITES)) {
    const suite = await SUITES[name](options);
    report[name] = { results: suite.results, facts: suite.facts };
    lastRun.chromeVersion ??= suite.facts.browser ?? null;
    lastRun.suites.push({
      name,
      checks: suite.judged.map((result) => ({
        title: result.title,
        status: result.status,
        ms: result.ms,
        ...(result.status === 'fail' ? { error: result.error } : {}),
        ...(result.status === 'skip' ? { reason: result.reason } : {}),
      })),
      // Checks that ran without being judged (`--grep`), and a failure outside any check.
      ...(greps.length > 0 ? { unjudged: suite.results.length - suite.judged.length } : {}),
      ...(suite.facts.fatal ? { fatal: String(suite.facts.fatal) } : {}),
    });
    console.log(`\n${name}: ${suite.facts.browser ?? 'Chrome'}`);
    for (const result of suite.judged) {
      const time = `${String(result.ms).padStart(6)}ms`;
      if (result.status === 'pass') console.log(`  PASS ${time}  ${result.title}`);
      else if (result.status === 'skip')
        console.log(`  SKIP           ${result.title} (${result.reason})`);
      else console.log(`  FAIL ${time}  ${result.title}\n         ${result.error}`);
    }
    if (suite.facts.fatal) console.log(`  FATAL ${suite.facts.fatal}`);
    failures += suite.failed.length + (suite.facts.fatal ? 1 : 0);
    judged += suite.judged.length;
    const count = (status) => suite.judged.filter((r) => r.status === status).length;
    console.log(`  ${count('pass')} passed, ${count('fail')} failed, ${count('skip')} skipped`);
  }
} catch (error) {
  // A suite that could not start at all (no Chrome, say) ends the run as it always did, with
  // the error and exit code 1; the result file says so too.
  lastRun.fatal = String(error?.stack ?? error);
  writeLastRun();
  throw error;
}
writeLastRun();

const reportFile = resolve(workDir, 'report.json');
writeFileSync(reportFile, JSON.stringify(report, null, 1));
console.log(`\nDetails: ${reportFile}\nScreenshots: ${resolve(workDir, 'shots')}`);
if (greps.length > 0 && judged === 0) {
  console.error(`No check title contains: ${greps.join(' | ')}`);
  process.exit(2);
}
process.exit(failures > 0 ? 1 : 0);
