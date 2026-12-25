// The checks of scripts/agent/release-check.mjs that need no repository and no build: the
// version and tag rule, the manifest's permissions, reading a zip and inspecting its files.
import { Buffer } from 'node:buffer';
import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_PERMISSIONS,
  inspectZip,
  KEY_PLACEHOLDER,
  manifestProblems,
  preflightProblems,
  readZip,
  releaseTag,
  TOP_LEVEL,
  verifyProblems,
  versionProblems,
  zipName,
} from './release-check.mjs';

const VERSION = '2.0.1';
const manifest = (changes = {}) => ({
  manifest_version: 3,
  name: '__MSG_appName__',
  version: VERSION,
  permissions: ['storage'],
  host_permissions: ['https://api.anthropic.com/*'],
  content_scripts: [{ matches: ['https://claude.ai/*'], js: ['content-scripts/claude.js'] }],
  ...changes,
});

/** A zip archive of `files` (`{ path: text or bytes }`), deflated or stored. */
function makeZip(files, { store = false } = {}) {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const name = Buffer.from(path, 'utf8');
    const packed = store ? data : deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(store ? 0 : 8, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    directory.push(entry, name);
    offset += 30 + name.length + packed.length;
  }
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...directory, end]);
}

/** The files of a build as the store should get it, as `inspectZip` takes them. */
function goodBuild(changes = {}) {
  const files = {
    'manifest.json': JSON.stringify(manifest()),
    '_locales/en/messages.json': `{"keyPlaceholder":{"message":"${KEY_PLACEHOLDER}"}}`,
    '_locales/de/messages.json': `{"keyPlaceholder":{"message":"${KEY_PLACEHOLDER}"}}`,
    'assets/pdf.worker.min-CIqJB0yW.mjs': 'worker',
    'assets/pdf.renderer.min-BblVeTCm.mjs': 'renderer',
    'assets/reader-Bct21xyF.css': '.rd{}',
    'background.js': `var p="${KEY_PLACEHOLDER}";`,
    'chunks/reader-Ci1VLR7T.js': 'reader',
    'content-scripts/claude.js': 'content',
    'icon/128.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    'options.html': '<html></html>',
    'reader.html': '<html></html>',
    'pdfjs/LICENSE': 'Apache',
    'pdfjs/cmaps/LICENSE': 'Adobe',
    'pdfjs/iccs/LICENSE': 'icc',
    'pdfjs/standard_fonts/LICENSE_FOXIT': 'foxit',
    'pdfjs/standard_fonts/LICENSE_LIBERATION': 'liberation',
    'pdfjs/standard_fonts/LiberationSans-Regular.ttf': 'font',
    'pdfjs/wasm/LICENSE_JBIG2': 'l',
    'pdfjs/wasm/LICENSE_OPENJPEG': 'l',
    'pdfjs/wasm/LICENSE_PDFJS_JBIG2': 'l',
    'pdfjs/wasm/LICENSE_PDFJS_OPENJPEG': 'l',
    'pdfjs/wasm/LICENSE_PDFJS_QCMS': 'l',
    'pdfjs/wasm/LICENSE_QCMS': 'l',
    'pdfjs/wasm/openjpeg_nowasm_fallback.js': 'fallback',
    ...changes,
  };
  return Object.entries(files)
    .filter(([, content]) => content !== null)
    .map(([path, content]) => ({
      path,
      data: Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'),
    }));
}
const problemsOf = (changes) => inspectZip(goodBuild(changes), VERSION).problems;

describe('the version and tag rule', () => {
  it('names the tag and the zip after the version', () => {
    expect(releaseTag('2.0.1')).toBe('v2.0.1');
    expect(zipName('2.0.1')).toBe('subthread-2.0.1-chrome.zip');
  });

  it('lets a version through whose tag does not exist yet', () => {
    expect(versionProblems('2.0.1', { localTags: [], remoteTags: [] })).toEqual([]);
    expect(versionProblems('2.0.1')).toEqual([]);
    // Other tags are other versions; phase tags are not versions at all.
    expect(versionProblems('2.0.1', { localTags: ['v2.0.0', 'v2.0.10', 'phase-10'] })).toEqual([]);
  });

  it('refuses a version whose tag exists, here or on the remote', () => {
    const local = versionProblems('2.0.0', { localTags: ['v2.0.0'], remoteTags: [] });
    expect(local).toHaveLength(1);
    expect(local[0]).toMatch(/tag v2\.0\.0 already exists in this repository/);
    expect(local[0]).toMatch(/raise "version" in package\.json/);
    const remote = versionProblems('2.0.0', { localTags: [], remoteTags: ['v2.0.0'] });
    expect(remote[0]).toMatch(/tag v2\.0\.0 already exists on origin/);
    const both = versionProblems('2.0.0', { localTags: ['v2.0.0'], remoteTags: ['v2.0.0'] });
    expect(both).toHaveLength(1);
    expect(both[0]).toMatch(/in this repository and on origin/);
  });

  it('refuses a version that is not three numbers', () => {
    for (const version of ['2.0', '2.0.1-beta', 'v2.0.1', '2.0.1.4', '', undefined, 2]) {
      expect(versionProblems(version)).toHaveLength(1);
      expect(versionProblems(version)[0]).toMatch(/not three numbers/);
    }
  });
});

describe('preflightProblems: the cheap checks', () => {
  const head = 'a'.repeat(40);
  const clean = {
    status: '',
    branch: 'main',
    head,
    originMain: head,
    fetchError: null,
    version: '2.0.1',
    localTags: [],
    remoteTags: [],
  };

  it('finds nothing wrong with a clean, pushed main and a new version', () => {
    expect(preflightProblems(clean)).toEqual([]);
  });

  it('lists every problem, not only the first', () => {
    const problems = preflightProblems({
      status: 'M package.json\n?? notes.txt',
      branch: 'kit-a',
      head,
      originMain: 'b'.repeat(40),
      fetchError: null,
      version: '2.0.0',
      localTags: ['v2.0.0'],
      remoteTags: ['v2.0.0'],
    });
    expect(problems).toHaveLength(4);
    expect(problems[0]).toMatch(/not clean: 2 changed paths \(M package\.json, \?\? notes\.txt\)/);
    expect(problems[1]).toBe('branch is kit-a, not main');
    expect(problems[2]).toBe('HEAD aaaaaaa is not origin/main bbbbbbb: push, or pull, first');
    expect(problems[3]).toMatch(/tag v2\.0\.0 already exists/);
  });

  it('with the tree, branch and remote in order, an existing tag is the one problem', () => {
    const problems = preflightProblems({ ...clean, version: '2.0.0', localTags: ['v2.0.0'] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/tag v2\.0\.0 already exists in this repository/);
  });

  it('a fetch that failed is a problem of its own, whatever origin/main says', () => {
    const problems = preflightProblems({ ...clean, fetchError: 'could not resolve host' });
    expect(problems).toEqual(['git fetch origin failed: could not resolve host']);
  });

  it('says when there is no origin/main', () => {
    expect(preflightProblems({ ...clean, originMain: '' })).toEqual(['origin/main does not exist']);
  });

  it('shows at most five of many changed paths', () => {
    const status = Array.from({ length: 8 }, (_, i) => `M file${i}.ts`).join('\n');
    const [problem] = preflightProblems({ ...clean, status });
    expect(problem).toMatch(/8 changed paths \(M file0\.ts, .*M file4\.ts, …\)/);
    expect(problem).not.toMatch(/file5/);
  });
});

describe('manifestProblems: the version and exactly the allowed permissions', () => {
  it('allows what CLAUDE.md allows', () => {
    expect(ALLOWED_PERMISSIONS).toEqual({
      permissions: ['storage'],
      host_permissions: ['https://api.anthropic.com/*'],
    });
    expect(manifestProblems(manifest(), VERSION)).toEqual([]);
  });

  it('accepts empty optional lists as no permission', () => {
    const empty = manifest({ optional_permissions: [], optional_host_permissions: [] });
    expect(manifestProblems(empty, VERSION)).toEqual([]);
  });

  it('refuses another version', () => {
    expect(manifestProblems(manifest({ version: '2.0.0' }), VERSION)).toEqual([
      'manifest version is "2.0.0", not "2.0.1"',
    ]);
  });

  it('refuses one permission more', () => {
    const more = manifest({ permissions: ['storage', 'tabs'] });
    expect(manifestProblems(more, VERSION)).toEqual([
      'manifest permissions is ["storage","tabs"], must be exactly ["storage"]',
    ]);
  });

  it('refuses another or a wider host', () => {
    for (const hosts of [
      ['https://api.anthropic.com/*', 'https://claude.ai/*'],
      ['https://*.anthropic.com/*'],
      ['<all_urls>'],
      [],
    ]) {
      const problems = manifestProblems(manifest({ host_permissions: hosts }), VERSION);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^manifest host_permissions is /);
    }
  });

  it('refuses a missing list: a build without "storage" is not this extension', () => {
    const none = manifest({ permissions: undefined });
    expect(manifestProblems(none, VERSION)).toEqual([
      'manifest permissions is undefined, must be exactly ["storage"]',
    ]);
  });

  it('refuses optional permissions of either kind', () => {
    const optional = manifest({
      optional_permissions: ['tabs'],
      optional_host_permissions: ['https://example.com/*'],
    });
    expect(manifestProblems(optional, VERSION)).toEqual([
      'manifest optional_permissions is ["tabs"], must be exactly []',
      'manifest optional_host_permissions is ["https://example.com/*"], must be exactly []',
    ]);
  });

  it('compares lists, not their text', () => {
    expect(manifestProblems(manifest({ permissions: 'storage' }), VERSION)).toHaveLength(1);
  });
});

describe('readZip', () => {
  const files = {
    'manifest.json': JSON.stringify(manifest()),
    'chunks/reader.js': 'x'.repeat(5000),
    'icon/16.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]),
    'empty.txt': '',
  };

  it('reads deflated files back byte for byte', () => {
    const entries = readZip(makeZip(files));
    expect(entries.map((entry) => entry.path)).toEqual(Object.keys(files));
    expect(entries[0].data.toString('utf8')).toBe(files['manifest.json']);
    expect(entries[1].data.toString('utf8')).toBe(files['chunks/reader.js']);
    expect(entries[2].data.equals(files['icon/16.png'])).toBe(true);
    expect(entries[3].data).toHaveLength(0);
  });

  it('reads stored files', () => {
    const entries = readZip(makeZip(files, { store: true }));
    expect(entries[1].data.toString('utf8')).toBe(files['chunks/reader.js']);
  });

  it('leaves folders out', () => {
    const entries = readZip(makeZip({ 'pdfjs/': '', 'pdfjs/LICENSE': 'Apache' }, { store: true }));
    expect(entries.map((entry) => entry.path)).toEqual(['pdfjs/LICENSE']);
  });

  it('notices a damaged file', () => {
    const zip = makeZip({ 'a.txt': 'hello hello hello' }, { store: true });
    zip[30 + 'a.txt'.length] ^= 0xff; // the first byte of the content
    expect(() => readZip(zip)).toThrow(/a\.txt is damaged/);
  });

  it('refuses what is not a zip', () => {
    expect(() => readZip(Buffer.from('%PDF-1.7 not a zip at all, just some bytes'))).toThrow(
      /not a zip/,
    );
    expect(() => readZip(Buffer.alloc(0))).toThrow(/not a zip/);
  });
});

describe('inspectZip: the zip inspection of RELEASING.md', () => {
  it('passes a build as the store should get it, and counts what a person would', () => {
    const { problems, facts } = inspectZip(goodBuild(), VERSION);
    expect(problems).toEqual([]);
    expect(facts).toEqual({ files: 25, placeholders: 3, licenses: 11 });
  });

  it('works on what readZip returns', () => {
    const files = Object.fromEntries(goodBuild().map(({ path, data }) => [path, data]));
    expect(inspectZip(readZip(makeZip(files)), VERSION).problems).toEqual([]);
  });

  it('wants the manifest, with the version and the permissions', () => {
    expect(problemsOf({ 'manifest.json': null })).toEqual(['no manifest.json in the zip']);
    expect(problemsOf({ 'manifest.json': '{not json' })).toEqual(['manifest.json is not JSON']);
    const wrong = JSON.stringify(manifest({ version: '2.0.0', permissions: ['storage', 'tabs'] }));
    expect(problemsOf({ 'manifest.json': wrong })).toEqual([
      'manifest version is "2.0.0", not "2.0.1"',
      'manifest permissions is ["storage","tabs"], must be exactly ["storage"]',
    ]);
  });

  it('finds source maps, by file and by reference', () => {
    expect(problemsOf({ 'chunks/reader-Ci1VLR7T.js.map': '{}' })).toEqual([
      'source map: chunks/reader-Ci1VLR7T.js.map',
    ]);
    expect(problemsOf({ 'background.js': 'x\n//# sourceMappingURL=background.js.map' })).toEqual([
      'sourceMappingURL in background.js',
    ]);
  });

  it('finds PDFs, Markdown and TypeScript', () => {
    expect(problemsOf({ 'assets/sample.PDF': '%PDF' })).toEqual([
      'not for the store: assets/sample.PDF',
    ]);
    expect(problemsOf({ 'assets/notes.md': '# x' })).toEqual([
      'not for the store: assets/notes.md',
    ]);
    expect(problemsOf({ 'chunks/app.ts': 'x', 'chunks/App.tsx': 'x' })).toEqual([
      'not for the store: chunks/App.tsx',
      'not for the store: chunks/app.ts',
    ]);
  });

  it("allows .mjs only for pdf.js's worker and renderer in assets", () => {
    expect(problemsOf({ 'chunks/helper.mjs': 'x' })).toEqual([
      "an .mjs file that is not pdf.js's worker or renderer: chunks/helper.mjs",
    ]);
    expect(problemsOf({ 'pdfjs/pdf.worker.min-abc.mjs': 'x' })).toHaveLength(1);
    expect(problemsOf({ 'assets/pdf.sandbox.min-abc.mjs': 'x' })).toHaveLength(1);
  });

  it('finds fixtures, tests, docs, scripts and readmes, wherever they sit', () => {
    expect(problemsOf({ 'assets/fixtures-list.json': '[]' })).toEqual([
      'test, doc or script file: assets/fixtures-list.json',
    ]);
    expect(problemsOf({ 'pdfjs/README': 'x' })).toEqual(['test, doc or script file: pdfjs/README']);
    for (const path of ['tests/a.js', 'test/a.js', 'docs/a.html', 'scripts/a.js']) {
      const problems = problemsOf({ [path]: 'x' });
      expect(problems).toContain(`test, doc or script file: ${path}`);
      expect(problems).toContain(`unexpected at the top level: ${path.split('/')[0]}`);
    }
    // "content-scripts" is the extension's own folder, not a "scripts" folder.
    expect(problemsOf({ 'content-scripts/claude.css': 'x' })).toEqual([]);
  });

  it('allows nothing new at the top level', () => {
    expect(TOP_LEVEL).toHaveLength(10);
    expect(problemsOf({ 'popup.html': 'x' })).toEqual(['unexpected at the top level: popup.html']);
    expect(problemsOf({ 'src/main.js': 'x' })).toEqual(['unexpected at the top level: src']);
  });

  it('takes anything longer than the placeholder for a key, and does not print it', () => {
    const key = 'sk-ant-api03-AbCdEf0123456789_-xyz';
    const problems = problemsOf({ 'background.js': `var k="${key}";` });
    expect(problems).toEqual([
      `background.js holds an sk-ant- string of ${key.length} characters: a key?`,
    ]);
    expect(problems.join(' ')).not.toContain(key);
    // Shorter than the placeholder is not the placeholder either.
    expect(problemsOf({ 'background.js': 'var k="sk-ant-";' })).toHaveLength(1);
  });

  it('finds a key in a file that is not text', () => {
    const bytes = Buffer.concat([
      Buffer.from([0, 255, 254, 1]),
      Buffer.from('sk-ant-api03-zzzz'),
      Buffer.from([0, 7]),
    ]);
    expect(problemsOf({ 'icon/128.png': bytes })).toEqual([
      'icon/128.png holds an sk-ant- string of 17 characters: a key?',
    ]);
  });

  it("wants pdf.js's eleven license files, each where it belongs", () => {
    expect(problemsOf({ 'pdfjs/cmaps/LICENSE': null })).toEqual([
      'license file missing: pdfjs/cmaps/LICENSE',
      '10 license files in the zip, not 11',
    ]);
    expect(problemsOf({ 'pdfjs/wasm/LICENSE_QCMS': null })).toEqual([
      'pdfjs/wasm/ has 5 license files, not 6',
      '10 license files in the zip, not 11',
    ]);
    expect(problemsOf({ 'pdfjs/standard_fonts/LICENSE_EXTRA': 'x' })).toEqual([
      'pdfjs/standard_fonts/ has 3 license files, not 2',
      '12 license files in the zip, not 11',
    ]);
    // One more elsewhere changes the count, and that is noticed too.
    expect(problemsOf({ 'assets/licenses.txt': 'x' })).toEqual([
      '12 license files in the zip, not 11',
    ]);
  });

  it('reports everything that is wrong at once', () => {
    const problems = problemsOf({
      'chunks/app.js.map': '{}',
      'README.md': '# x',
      'pdfjs/LICENSE': null,
    });
    expect(problems).toEqual([
      'source map: chunks/app.js.map',
      'not for the store: README.md',
      'test, doc or script file: README.md',
      'unexpected at the top level: README.md',
      'license file missing: pdfjs/LICENSE',
      '10 license files in the zip, not 11',
    ]);
  });
});

describe('verifyProblems: what the verify run must show', () => {
  const head = 'c'.repeat(40);
  const summary = (changes = {}) => ({
    label: 'release-2.0.1',
    sha: head,
    branch: 'main',
    dirty: false,
    steps: [],
    chrome: { ran: true, chromeVersion: 'Chrome/159', reruns: 0, flaky: [], failed: [] },
    result: 'pass',
    ...changes,
  });
  const chromeRun = (...checks) => ({ suites: [{ name: 'reader', checks }] });
  const clean = chromeRun({ title: 'opens', status: 'pass', ms: 5 });

  it('accepts a pass at HEAD on a clean tree, with Chrome', () => {
    expect(verifyProblems(summary(), clean, head)).toEqual([]);
  });

  it('accepts flaky checks: they passed when run again', () => {
    const flaky = summary({
      chrome: { ran: true, chromeVersion: 'Chrome/159', reruns: 1, flaky: ['x'], failed: [] },
    });
    expect(verifyProblems(flaky, clean, head)).toEqual([]);
  });

  it('refuses a missing summary, a fail, another commit, a dirty tree, no Chrome', () => {
    expect(verifyProblems(null, null, head)).toEqual(['verify left no summary.json']);
    expect(verifyProblems(summary({ result: 'fail' }), clean, head)).toEqual([
      'verify did not pass',
    ]);
    expect(verifyProblems(summary({ sha: 'd'.repeat(40) }), clean, head)[0]).toMatch(
      /^verify ran at d+, not at HEAD c+$/,
    );
    expect(verifyProblems(summary({ dirty: true }), clean, head)).toEqual([
      'verify ran on a tree with uncommitted changes',
    ]);
    const noChrome = summary({
      chrome: { ran: false, chromeVersion: null, reruns: 0, flaky: [], failed: [] },
    });
    expect(verifyProblems(noChrome, null, head)).toEqual(['verify did not run the Chrome checks']);
  });

  it('names each Chrome check that failed twice', () => {
    const failed = summary({
      result: 'fail',
      chrome: { ran: true, chromeVersion: 'Chrome/159', reruns: 2, flaky: [], failed: ['a', 'b'] },
    });
    expect(verifyProblems(failed, clean, head)).toEqual([
      'verify did not pass',
      'Chrome check failed: a',
      'Chrome check failed: b',
    ]);
  });

  it('accepts a skip only for an optional sample that is missing', () => {
    const sample = chromeRun({
      title: 'JBIG2 page renders through wasm',
      status: 'skip',
      ms: 0,
      reason: 'tests/chrome/samples/perf_codecs_jbig2.pdf is not there',
    });
    expect(verifyProblems(summary(), sample, head)).toEqual([]);
    const other = chromeRun({
      title: 'claude.ai colours equal the baseline',
      status: 'skip',
      ms: 0,
      reason: 'no baseline file; run with --record once',
    });
    expect(verifyProblems(summary(), other, head)).toEqual([
      'Chrome check skipped (no baseline file; run with --record once): reader: claude.ai colours equal the baseline',
    ]);
  });
});
