// .claude/hooks/guard.mjs as Claude Code runs it: the file itself, started by Node with a hook
// call on stdin, in a project folder made for the test. What it reads (the branch and commit
// from .git, the release check from .agent/), what it answers, what it logs, and that nothing
// that goes wrong in it lets a call through.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Every case starts Node once or more: beside the other test files that takes a while.
vi.setConfig({ testTimeout: 30_000 });

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SHA = '10ce8154e701a749466a666beddb937196b2ed96';
const made = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A project folder with the hook and the rules in it and the given files beside them. */
function project(
  files = { '.git/HEAD': 'ref: refs/heads/main\n', '.git/refs/heads/main': `${SHA}\n` },
) {
  const dir = mkdtempSync(resolve(tmpdir(), 'guard-hook-'));
  made.push(dir);
  const put = (path, text) => {
    mkdirSync(dirname(resolve(dir, path)), { recursive: true });
    writeFileSync(resolve(dir, path), text);
  };
  for (const path of ['.claude/hooks/guard.mjs', 'scripts/agent/guard-rules.mjs']) {
    mkdirSync(dirname(resolve(dir, path)), { recursive: true });
    copyFileSync(resolve(repo, path), resolve(dir, path));
  }
  for (const [path, text] of Object.entries(files)) put(path, text);
  return { dir, put };
}

/** Runs the hook of `dir` on a call; `stdin` instead of a call for what is not one. */
function hook(dir, tool_name, tool_input, { cwd = dir, stdin } = {}) {
  const call = { session_id: 's', hook_event_name: 'PreToolUse', cwd, tool_name, tool_input };
  const done = spawnSync(process.execPath, [resolve(dir, '.claude/hooks/guard.mjs')], {
    input: stdin ?? JSON.stringify(call),
    cwd,
    encoding: 'utf8',
  });
  const out = done.stdout.trim() === '' ? null : JSON.parse(done.stdout).hookSpecificOutput;
  const logFile = resolve(dir, '.agent/guard.log');
  return {
    status: done.status,
    stderr: done.stderr,
    out,
    denied: out?.permissionDecision === 'deny',
    reason: out?.permissionDecisionReason ?? '',
    log: existsSync(logFile)
      ? readFileSync(logFile, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : [],
  };
}
const bash = (command) => ['Bash', { command }];

describe('guard.mjs: what it answers', () => {
  it('says nothing to a call no rule is against: the permission rules decide', () => {
    const { dir } = project();
    const answer = hook(dir, ...bash('git status'));
    expect(answer).toMatchObject({ status: 0, stderr: '', out: null, log: [] });
  });

  it('answers a call against a rule with a PreToolUse deny and the reason, and exits 0', () => {
    const { dir } = project();
    const answer = hook(dir, ...bash('git push --force origin main'));
    expect(answer.status).toBe(0);
    expect(answer.out).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: expect.stringMatching(/^git push --force is blocked: /),
    });
    expect(answer.reason).toContain('[guard rule push-force]');
    expect(answer.reason).toContain('do not try the same thing another way');
  });

  it('logs every deny with time, tool, rule and reason, and never what a file would hold', () => {
    const { dir } = project();
    hook(dir, ...bash('git status'));
    hook(dir, ...bash('git reset --hard'));
    // The project of the test is in the temp folder, which is allowed: outside is the home folder.
    const outside = resolve(homedir(), 'guard-hook-outside.txt');
    const { log } = hook(dir, 'Write', { file_path: outside, content: 'THE-CONTENT' });
    expect(log.map((line) => [line.tool, line.rule])).toEqual([
      ['Bash', 'reset-hard'],
      ['Write', 'file-outside'],
    ]);
    expect(log[1]).toEqual({
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      tool: 'Write',
      rule: 'file-outside',
      reason: expect.stringContaining('guard-hook-outside.txt'),
    });
    expect(readFileSync(resolve(dir, '.agent/guard.log'), 'utf8')).not.toContain('THE-CONTENT');
  });

  it('judges a relative path from where the call runs, not from where the hook is', () => {
    const { dir, put } = project();
    put('tests/chrome/x.mjs', '');
    const below = resolve(dir, 'tests/chrome');
    // Two folders up is the project from tests/chrome, and from the project it is the folder
    // above the temp folder, where nothing may be deleted.
    expect(hook(dir, ...bash('rm ../../x.txt'), { cwd: below }).denied).toBe(false);
    expect(hook(dir, ...bash('rm ../../x.txt')).denied).toBe(true);
    expect(hook(dir, ...bash('rm ../../../../x.txt'), { cwd: below }).denied).toBe(true);
  });
});

describe('guard.mjs: what it reads', () => {
  const search = ['WebSearch', { query: 'x' }];

  it('the branch from .git/HEAD: the rules of run/* hold there and nowhere else', () => {
    const { dir, put } = project();
    expect(hook(dir, ...search).denied).toBe(false);
    put('.git/HEAD', 'ref: refs/heads/run/kit-c\n');
    const answer = hook(dir, ...search);
    expect(answer.denied).toBe(true);
    expect(answer.reason).toContain('[guard rule run-web-search]');
  });

  it('the commit of HEAD and the release check: a version tag only for what was checked', () => {
    const { dir, put } = project();
    expect(hook(dir, ...bash('git tag v2.0.1')).reason).toContain('no release check has passed');
    put('.agent/release-check.json', JSON.stringify({ sha: SHA, version: '2.0.1' }));
    expect(hook(dir, ...bash('git tag v2.0.1')).denied).toBe(false);
    expect(hook(dir, ...bash('git tag v2.0.2')).reason).toContain(
      'passed for 2.0.1, not for 2.0.2',
    );
    put('.git/refs/heads/main', 'a2183a7c0ffee00000000000000000000000000a\n');
    expect(hook(dir, ...bash('git tag v2.0.1')).reason).toContain('and HEAD is a2183a7');
  });

  it('a release check file that is broken is no release check', () => {
    const { dir, put } = project();
    put('.agent/release-check.json', '{"sha": ');
    expect(hook(dir, ...bash('git tag v2.0.1')).reason).toContain('[guard rule release-tag]');
    expect(hook(dir, ...bash('git status')).denied).toBe(false);
  });

  it('a branch whose commit is in packed-refs only', () => {
    const { dir } = project({
      '.git/HEAD': 'ref: refs/heads/main\n',
      '.git/packed-refs': `# pack-refs with: peeled fully-peeled sorted\n${SHA} refs/heads/main\n`,
      '.agent/release-check.json': JSON.stringify({ sha: SHA, version: '2.0.1' }),
    });
    expect(hook(dir, ...bash('git tag v2.0.1')).denied).toBe(false);
  });

  it('a detached HEAD: no branch, so no run/* rules, and the commit is the one in HEAD', () => {
    const { dir } = project({
      '.git/HEAD': `${SHA}\n`,
      '.agent/release-check.json': JSON.stringify({ sha: SHA, version: '2.0.1' }),
    });
    expect(hook(dir, ...search).denied).toBe(false);
    expect(hook(dir, ...bash('git tag v2.0.1')).denied).toBe(false);
  });

  it('a linked worktree, where .git is a file and the branch is kept in the main folder', () => {
    const main = project().dir;
    const { dir } = project({
      '.git': `gitdir: ${resolve(main, '.git/worktrees/run').replace(/\\/g, '/')}\n`,
    });
    const { put } = {
      put: (path, text) => {
        mkdirSync(dirname(resolve(main, path)), { recursive: true });
        writeFileSync(resolve(main, path), text);
      },
    };
    put('.git/worktrees/run/HEAD', 'ref: refs/heads/run/kit-c\n');
    put('.git/worktrees/run/commondir', '../..\n');
    put('.git/refs/heads/run/kit-c', `${SHA}\n`);
    expect(hook(dir, ...search).reason).toContain('[guard rule run-web-search]');
    expect(hook(dir, ...bash('git push -u origin run/kit-c')).denied).toBe(false);
  });
});

describe('guard.mjs: whatever goes wrong in it is a deny', () => {
  const broken = (answer) => {
    expect(answer.status).toBe(0);
    expect(answer.denied).toBe(true);
    expect(answer.reason).toMatch(/^guard error: /);
    expect(answer.log.at(-1)).toMatchObject({ rule: 'guard-error' });
  };

  it('stdin that is empty, not JSON, or not a call', () => {
    const { dir } = project();
    for (const stdin of ['', 'hello', 'null', '{"cwd":"x"}', '[1,2]']) {
      broken(hook(dir, 'Bash', {}, { stdin }));
    }
  });

  it('no .git to read the branch from', () => {
    const { dir } = project({});
    broken(hook(dir, ...bash('git status')));
  });

  it('the rules are missing, or do not load', () => {
    const { dir, put } = project();
    put('scripts/agent/guard-rules.mjs', 'export const decide = (;\n');
    broken(hook(dir, ...bash('git status')));
    rmSync(resolve(dir, 'scripts/agent/guard-rules.mjs'));
    broken(hook(dir, ...bash('git status')));
  });

  it('the rules throw, or answer something that is not an answer', () => {
    const { dir, put } = project();
    put(
      'scripts/agent/guard-rules.mjs',
      'export const decide = () => { throw new Error("boom"); };\n',
    );
    const thrown = hook(dir, ...bash('git status'));
    broken(thrown);
    expect(thrown.reason).toContain('boom');
    put('scripts/agent/guard-rules.mjs', 'export const decide = () => undefined;\n');
    broken(hook(dir, ...bash('git status')));
    put('scripts/agent/guard-rules.mjs', 'export const decide = () => ({ decision: "maybe" });\n');
    expect(hook(dir, ...bash('git status')).denied).toBe(true);
  });
});
