// Entry point of `pnpm check:chrome`: runs the real-Chrome suites against the unpacked build
// and prints one line per check. Exit code 1 when a check fails.
//
//   node tests/chrome/run.mjs            every suite
//   node tests/chrome/run.mjs reader     only the named suites
//   node tests/chrome/run.mjs claude --record   rewrite that suite's stored baseline
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { extDir, workDir } from './harness.mjs';
import { run as ask } from './ask.mjs';
import { run as claude } from './claude.mjs';
import { run as find } from './find.mjs';
import { run as reader } from './reader.mjs';
import { run as related } from './related.mjs';
import { run as threads } from './threads.mjs';

const SUITES = { reader, claude, ask, threads, find, related };

const flags = process.argv.slice(2).filter((arg) => arg.startsWith('--'));
const wanted = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const options = { record: flags.includes('--record') };
const unknown = wanted.filter((name) => !(name in SUITES));
if (unknown.length > 0) {
  console.error(`Unknown suite: ${unknown.join(', ')}. Known: ${Object.keys(SUITES).join(', ')}.`);
  process.exit(2);
}
if (!existsSync(resolve(extDir, 'manifest.json'))) {
  console.error(
    'No build in .output/chrome-mv3. Run `pnpm build` first (`pnpm check:chrome` does).',
  );
  process.exit(2);
}
mkdirSync(workDir, { recursive: true });

const report = {};
let failures = 0;
for (const name of wanted.length > 0 ? wanted : Object.keys(SUITES)) {
  const suite = await SUITES[name](options);
  report[name] = { results: suite.results, facts: suite.facts };
  console.log(`\n${name}: ${suite.facts.browser ?? 'Chrome'}`);
  for (const result of suite.results) {
    const time = `${String(result.ms).padStart(6)}ms`;
    if (result.status === 'pass') console.log(`  PASS ${time}  ${result.title}`);
    else if (result.status === 'skip')
      console.log(`  SKIP           ${result.title} (${result.reason})`);
    else console.log(`  FAIL ${time}  ${result.title}\n         ${result.error}`);
  }
  if (suite.facts.fatal) console.log(`  FATAL ${suite.facts.fatal}`);
  failures += suite.failed.length + (suite.facts.fatal ? 1 : 0);
  const count = (status) => suite.results.filter((r) => r.status === status).length;
  console.log(`  ${count('pass')} passed, ${count('fail')} failed, ${count('skip')} skipped`);
}

const reportFile = resolve(workDir, 'report.json');
writeFileSync(reportFile, JSON.stringify(report, null, 1));
console.log(`\nDetails: ${reportFile}\nScreenshots: ${resolve(workDir, 'shots')}`);
process.exit(failures > 0 ? 1 : 0);
