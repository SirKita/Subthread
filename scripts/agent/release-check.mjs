// Whether HEAD can go to the store: the cheap checks first, then a full verify run, the zip,
// and the inspection of the zip that docs/RELEASING.md describes.
//
//   node scripts/agent/release-check.mjs
//
// On success it writes `.agent/release-check.json` and prints one PASS line. Anything wrong
// prints a FAIL line with every problem under it and ends with exit code 1. It never tags,
// pushes or uploads anything: those steps stay with a person (docs/RELEASING.md).
//
// Node built-ins only, the zip reader included. Decisions: docs/architecture/agent.md.
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, inflateRawSync } from 'node:zlib';
import { agentDir, excerpt, projectDir, runStep } from './verify.mjs';

/** What CLAUDE.md allows the manifest to ask for, and nothing else. */
export const ALLOWED_PERMISSIONS = {
  permissions: ['storage'],
  host_permissions: ['https://api.anthropic.com/*'],
};
/** Manifest keys that grant something; the last two must stay empty. */
const PERMISSION_KEYS = [
  'permissions',
  'host_permissions',
  'optional_permissions',
  'optional_host_permissions',
];
/** RELEASING.md: "the top level holds only" these. */
export const TOP_LEVEL = [
  '_locales',
  'assets',
  'chunks',
  'content-scripts',
  'icon',
  'pdfjs',
  'background.js',
  'manifest.json',
  'options.html',
  'reader.html',
];
/** The only `sk-ant-` string a build may hold: the placeholder of the key field. */
export const KEY_PLACEHOLDER = 'sk-ant-...';
/** pdf.js's license files: three named, and so many in each of two folders. */
const LICENSES = {
  named: ['pdfjs/LICENSE', 'pdfjs/cmaps/LICENSE', 'pdfjs/iccs/LICENSE'],
  folders: { 'pdfjs/standard_fonts/': 2, 'pdfjs/wasm/': 6 },
};
const ZIP_TIMEOUT_MS = 15 * 60_000;

// ---------- the pure parts (release-check.test.mjs) ----------

export const releaseTag = (version) => `v${version}`;
export const zipName = (version) => `subthread-${version}-chrome.zip`;

/**
 * The version and tag rule: a version of three numbers whose tag `v<version>` exists neither
 * here nor on the remote. A tag that exists means that version went out already.
 */
export function versionProblems(version, { localTags = [], remoteTags = [] } = {}) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    return [`package.json version "${version}" is not three numbers like 2.0.1`];
  }
  const tag = releaseTag(version);
  const where = [
    ...(localTags.includes(tag) ? ['in this repository'] : []),
    ...(remoteTags.includes(tag) ? ['on origin'] : []),
  ];
  if (where.length === 0) return [];
  return [
    `tag ${tag} already exists ${where.join(' and ')}: version ${version} has been released; raise "version" in package.json`,
  ];
}

/** The checks that cost nothing, from what git and package.json say. Every problem is listed. */
export function preflightProblems(facts) {
  const problems = [];
  const changed = facts.status.split('\n').filter((line) => line.trim() !== '');
  if (changed.length > 0) {
    const shown = changed.slice(0, 5).map((line) => line.trim());
    problems.push(
      `working tree is not clean: ${changed.length} changed path${changed.length === 1 ? '' : 's'} (${shown.join(', ')}${changed.length > shown.length ? ', …' : ''})`,
    );
  }
  if (facts.branch !== 'main') problems.push(`branch is ${facts.branch}, not main`);
  if (facts.fetchError) {
    problems.push(`git fetch origin failed: ${facts.fetchError}`);
  } else if (!facts.originMain) {
    problems.push('origin/main does not exist');
  } else if (facts.head !== facts.originMain) {
    problems.push(
      `HEAD ${String(facts.head).slice(0, 7)} is not origin/main ${facts.originMain.slice(0, 7)}: push, or pull, first`,
    );
  }
  problems.push(...versionProblems(facts.version, facts));
  return problems;
}

const sameList = (a, b) =>
  Array.isArray(a) && a.length === b.length && a.every((value, index) => value === b[index]);

/** The manifest has `version` and asks for exactly what `ALLOWED_PERMISSIONS` holds. */
export function manifestProblems(manifest, version) {
  const problems = [];
  if (manifest.version !== version) {
    problems.push(`manifest version is ${JSON.stringify(manifest.version)}, not "${version}"`);
  }
  for (const key of PERMISSION_KEYS) {
    const allowed = ALLOWED_PERMISSIONS[key] ?? [];
    const actual = manifest[key];
    if (actual === undefined && allowed.length === 0) continue;
    if (!sameList(actual, allowed)) {
      problems.push(
        `manifest ${key} is ${JSON.stringify(actual)}, must be exactly ${JSON.stringify(allowed)}`,
      );
    }
  }
  return problems;
}

/**
 * The files of a zip archive, `{ path, data }` each, read from its central directory. Stored
 * and deflated entries only, no zip64, no encryption: what `wxt zip` writes. Each file's
 * checksum is verified.
 */
export function readZip(buffer) {
  // The end record is the last thing in the file, before an optional comment.
  let end = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 22 - 0xffff); at--) {
    if (buffer.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip archive: no end record');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('zip64 archives are not supported');
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('zip: bad directory entry');
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const checksum = buffer.readUInt32LE(at + 16);
    const packedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const path = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (path.endsWith('/')) continue; // a folder
    if (flags & 1) throw new Error(`zip: ${path} is encrypted`);
    if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error(`zip: bad header of ${path}`);
    // The local header has its own name and extra lengths; the sizes come from the directory.
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const packed = buffer.subarray(start, start + packedSize);
    let data;
    if (method === 0) data = Buffer.from(packed);
    else if (method === 8) data = inflateRawSync(packed);
    else throw new Error(`zip: ${path} uses compression method ${method}`);
    if (data.length !== size || crc32(data) !== checksum) {
      throw new Error(`zip: ${path} is damaged (size or checksum)`);
    }
    entries.push({ path, data });
  }
  return entries;
}

/**
 * The zip inspection of docs/RELEASING.md, on the files of the zip. Each block is one of the
 * commands there; `facts` are the numbers a person would have read off.
 */
export function inspectZip(entries, version) {
  const problems = [];
  const paths = entries.map((entry) => entry.path).sort();

  // cat manifest.json
  const manifestEntry = entries.find((entry) => entry.path === 'manifest.json');
  if (!manifestEntry) problems.push('no manifest.json in the zip');
  else {
    try {
      problems.push(...manifestProblems(JSON.parse(manifestEntry.data.toString('utf8')), version));
    } catch {
      problems.push('manifest.json is not JSON');
    }
  }

  // find . -iname '*.map'; grep -rl sourceMappingURL .
  for (const path of paths) if (/\.map$/i.test(path)) problems.push(`source map: ${path}`);
  for (const { path, data } of entries) {
    if (data.includes('sourceMappingURL')) problems.push(`sourceMappingURL in ${path}`);
  }

  // find . -iname '*.pdf' -o -iname '*.md' -o -iname '*.mjs' -o -iname '*.ts' -o -iname '*.tsx'
  for (const path of paths) {
    if (/\.(pdf|md|ts|tsx)$/i.test(path)) problems.push(`not for the store: ${path}`);
    // The only .mjs files are pdf.js's own worker and renderer.
    if (/\.mjs$/i.test(path) && !/^assets\/pdf\.(worker|renderer)\.min-[^/]+\.mjs$/.test(path)) {
      problems.push(`an .mjs file that is not pdf.js's worker or renderer: ${path}`);
    }
  }

  // find . -type f | grep -iE 'fixture|/tests?/|/docs?/|/scripts?/|readme'
  for (const path of paths) {
    if (/fixture|\/tests?\/|\/docs?\/|\/scripts?\/|readme/i.test(`./${path}`)) {
      problems.push(`test, doc or script file: ${path}`);
    }
  }
  const top = [...new Set(paths.map((path) => path.split('/')[0]))];
  for (const name of top) {
    if (!TOP_LEVEL.includes(name)) problems.push(`unexpected at the top level: ${name}`);
  }

  // grep -rhoE 'sk-ant-[A-Za-z0-9._-]*' . | sort | uniq -c
  let placeholders = 0;
  for (const { path, data } of entries) {
    for (const match of data.toString('latin1').match(/sk-ant-[A-Za-z0-9._-]*/g) ?? []) {
      if (match === KEY_PLACEHOLDER) placeholders++;
      // Its length, never the string: it may be a real key.
      else problems.push(`${path} holds an sk-ant- string of ${match.length} characters: a key?`);
    }
  }

  // find . -iname '*licen*' | sort
  const licenses = paths.filter((path) => /licen/i.test(path.split('/').at(-1)));
  const expected =
    LICENSES.named.length + Object.values(LICENSES.folders).reduce((sum, n) => sum + n, 0);
  for (const path of LICENSES.named) {
    if (!licenses.includes(path)) problems.push(`license file missing: ${path}`);
  }
  for (const [folder, wanted] of Object.entries(LICENSES.folders)) {
    const found = licenses.filter(
      (path) => path.startsWith(folder) && !path.slice(folder.length).includes('/'),
    ).length;
    if (found !== wanted) problems.push(`${folder} has ${found} license files, not ${wanted}`);
  }
  if (licenses.length !== expected) {
    problems.push(`${licenses.length} license files in the zip, not ${expected}`);
  }

  // find . -type f | wc -l
  return { problems, facts: { files: entries.length, placeholders, licenses: licenses.length } };
}

/**
 * What the verify run must show for a release: it passed, at this commit, on a clean tree,
 * with Chrome, and it skipped nothing but checks whose optional sample is missing.
 */
export function verifyProblems(summary, chromeRun, head) {
  if (!summary) return ['verify left no summary.json'];
  const problems = [];
  if (summary.result !== 'pass') problems.push('verify did not pass');
  if (summary.sha !== head) problems.push(`verify ran at ${summary.sha}, not at HEAD ${head}`);
  if (summary.dirty) problems.push('verify ran on a tree with uncommitted changes');
  if (!summary.chrome?.ran) problems.push('verify did not run the Chrome checks');
  for (const title of summary.chrome?.failed ?? []) problems.push(`Chrome check failed: ${title}`);
  for (const suite of chromeRun?.suites ?? []) {
    for (const check of suite.checks ?? []) {
      if (check.status !== 'skip' || /tests\/chrome\/samples\//.test(check.reason ?? '')) continue;
      problems.push(`Chrome check skipped (${check.reason}): ${suite.name}: ${check.title}`);
    }
  }
  return problems;
}

// ---------- running it ----------

function git(...args) {
  const run = spawnSync('git', args, {
    cwd: projectDir,
    encoding: 'utf8',
    timeout: 120_000,
    // A fetch that needs a password must fail, not wait for someone to type it.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return {
    ok: run.status === 0,
    out: (run.stdout ?? '').trim(),
    error: (run.stderr ?? '').trim() || run.error?.message || `exit code ${run.status}`,
  };
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

function fail(version, problems, note = '') {
  console.log(
    `release-check FAIL ${version}: ${problems.length} problem${problems.length === 1 ? '' : 's'}${note}`,
  );
  for (const problem of problems) console.log(`  - ${problem}`);
  return 1;
}

export async function main() {
  const version = readJson(resolve(projectDir, 'package.json'))?.version;
  const tag = releaseTag(String(version));
  const say = (text) => console.error(`release-check: ${text}`);
  const recordFile = resolve(agentDir, 'release-check.json');
  // The record exists only while the last run passed: a pass of some earlier commit must not
  // be read as this one's.
  rmSync(recordFile, { force: true });

  // 1. The cheap checks, all of them, before anything that takes minutes.
  const fetched = git('fetch', 'origin');
  const remoteTag = git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`);
  const head = git('rev-parse', 'HEAD').out;
  const preflight = preflightProblems({
    status: git('status', '--porcelain').out,
    branch: git('rev-parse', '--abbrev-ref', 'HEAD').out,
    head,
    originMain: git('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main').out,
    fetchError: fetched.ok ? null : excerpt(fetched.error, 2).join(' '),
    version,
    localTags: git('tag', '--list', tag).out.split('\n').filter(Boolean),
    remoteTags: remoteTag.ok && remoteTag.out !== '' ? [tag] : [],
  });
  if (preflight.length > 0) return fail(version, preflight, '; verify and zip were not run');

  // 2. The whole verification at this commit. Its digest is shown only when it fails.
  const label = `release-${version}`;
  const dir = resolve(agentDir, 'verify', label);
  say(`running verify --label ${label} (several minutes)`);
  const verify = spawnSync(
    process.execPath,
    [resolve(projectDir, 'scripts/agent/verify.mjs'), '--label', label],
    { cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const summary = readJson(resolve(dir, 'summary.json'));
  const verified = verifyProblems(summary, readJson(resolve(dir, 'chrome-run.json')), head);
  if (verify.status !== 0 && verified.length === 0) verified.push('verify.mjs did not end well');
  if (verified.length > 0) {
    const status = fail(version, verified, '; the zip was not built');
    console.log(`\n${(verify.stdout ?? '').trimEnd()}`);
    return status;
  }

  // 3. The zip, built from this commit, and what is in it.
  say('running pnpm zip');
  const zipFile = resolve(projectDir, '.output', zipName(version));
  const zipStarted = Date.now();
  mkdirSync(dir, { recursive: true });
  const zipped = await runStep('zip', 'pnpm zip', dir, ZIP_TIMEOUT_MS);
  const problems = [];
  let facts = null;
  let zipSha256 = null;
  if (zipped.exitCode !== 0) problems.push('pnpm zip failed (see zip.log)');
  else if (!existsSync(zipFile) || statSync(zipFile).mtimeMs < zipStarted - 2000) {
    problems.push(`pnpm zip did not write .output/${zipName(version)}`);
  } else {
    const bytes = readFileSync(zipFile);
    zipSha256 = createHash('sha256').update(bytes).digest('hex');
    try {
      const inspected = inspectZip(readZip(bytes), version);
      problems.push(...inspected.problems);
      facts = inspected.facts;
    } catch (error) {
      problems.push(String(error?.message ?? error));
    }
  }
  // Nothing may have moved while the checks ran: the zip is of the commit that was verified.
  if (git('rev-parse', 'HEAD').out !== head) problems.push('HEAD moved during the check');
  if (git('status', '--porcelain').out !== '') {
    problems.push('the working tree changed during the check');
  }
  if (problems.length > 0) return fail(version, problems);

  const record = {
    sha: head,
    version,
    zipSha256,
    chromeVersion: summary.chrome.chromeVersion,
    passedAt: new Date().toISOString(),
  };
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(recordFile, JSON.stringify(record, null, 2) + '\n');
  const flaky = summary.chrome.flaky.length;
  console.log(
    `release-check PASS ${version} at ${head.slice(0, 7)}: .output/${zipName(version)}, ${facts.files} files, sha256 ${zipSha256}, ${record.chromeVersion}${flaky > 0 ? `, ${flaky} flaky check${flaky === 1 ? '' : 's'} passed when run again` : ''}`,
  );
  return 0;
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : '';
if (invoked.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exit(await main());
}
