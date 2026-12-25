// The guard as a Claude Code hook: .claude/settings.json runs this before every shell command,
// file edit and web call (PreToolUse), with the call as JSON on stdin.
//
// It finds out what the rules need to know (the branch and commit from .git, the last release
// check from .agent/release-check.json, the folders of this machine), asks
// scripts/agent/guard-rules.mjs, and answers a call that is against a rule with a deny and the
// reason. A call no rule is against gets no answer at all: the guard never approves anything,
// it leaves that to the permission rules. Every deny is appended to .agent/guard.log.
//
// Whatever goes wrong in here is a deny too ("guard error: ..."): a guard that cannot judge
// must not wave things through. A crash of Node itself is caught by `onFailure: "block"` in
// the settings. The way out when it blocks everything: docs/architecture/agent.md.
//
// Node built-ins only.
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The repository this file is in: the guard judges calls for that one, wherever it is run from. */
const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const logFile = resolve(projectDir, '.agent/guard.log');

/** Said after the reason of a rule, to whoever was about to do the thing. */
const AFTER_A_RULE =
  'This is a rule of the repository, not a fault to get around: do not try the same thing another way. If it is really needed, stop and say so; a person does it by hand.';
const AFTER_AN_ERROR =
  'The guard could not judge this call, so it is blocked. If every call is blocked: docs/architecture/agent.md, "If the guard blocks everything".';

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** The commit a ref points to, from the loose ref or from packed-refs; null when it has none yet. */
function commitOf(ref, gitDir) {
  // A linked worktree keeps its HEAD in its own folder and the branches in the common one.
  const common = readText(resolve(gitDir, 'commondir'));
  const dirs = common === null ? [gitDir] : [gitDir, resolve(gitDir, common.trim())];
  for (const dir of dirs) {
    const loose = readText(resolve(dir, ref))?.trim();
    if (loose) return loose;
  }
  for (const dir of dirs) {
    const line = (readText(resolve(dir, 'packed-refs')) ?? '')
      .split('\n')
      .find((entry) => entry.trim().endsWith(` ${ref}`));
    if (line) return line.trim().split(' ')[0];
  }
  return null;
}

/**
 * `{ branch, head }` of the checkout, read from the files of .git without starting git:
 * `branch` is null when HEAD is detached. Throws when there is no HEAD to read.
 */
function readHead() {
  const dotGit = resolve(projectDir, '.git');
  // In a linked worktree .git is a file that names the folder.
  const gitDir = statSync(dotGit).isFile()
    ? resolve(
        projectDir,
        readFileSync(dotGit, 'utf8')
          .replace(/^gitdir:\s*/, '')
          .trim(),
      )
    : dotGit;
  const head = readFileSync(resolve(gitDir, 'HEAD'), 'utf8').trim();
  const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
  if (ref === undefined)
    return { branch: null, head: /^[0-9a-f]{40,64}$/.test(head) ? head : null };
  const branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
  return { branch, head: commitOf(ref, gitDir) };
}

/** The last release check that passed, or null: a file that is missing or broken is no stamp. */
function readStamp() {
  try {
    return JSON.parse(readFileSync(resolve(projectDir, '.agent/release-check.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function readStdin() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text.replace(/^\uFEFF/, '');
}

/** One line of .agent/guard.log: the time, the tool, the rule and the reason. Never content. */
function log(tool, rule, reason) {
  mkdirSync(dirname(logFile), { recursive: true });
  const entry = { at: new Date().toISOString(), tool: tool ?? null, rule, reason };
  appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
}

/** Answers the call with a deny. */
function block(call, rule, reason, after) {
  let noted = '';
  try {
    log(call?.tool_name, rule, reason);
  } catch (error) {
    noted = ` (The guard could not write .agent/guard.log: ${error?.message ?? error}.)`;
  }
  const answer = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `${reason} ${after}${noted}`,
    },
  };
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}

let call = null;
try {
  call = JSON.parse(await readStdin());
  if (call === null || typeof call !== 'object' || typeof call.tool_name !== 'string') {
    throw new Error('the hook input names no tool');
  }
  const rules = pathToFileURL(resolve(projectDir, 'scripts/agent/guard-rules.mjs')).href;
  const { decide } = await import(rules);
  const answer = decide({
    tool: call.tool_name,
    input: call.tool_input,
    ...readHead(),
    projectDir,
    tmpDir: tmpdir(),
    homeDir: homedir(),
    cwd: typeof call.cwd === 'string' && call.cwd !== '' ? call.cwd : projectDir,
    releaseStamp: readStamp(),
  });
  if (answer.decision !== 'allow') block(call, answer.rule, answer.reason, AFTER_A_RULE);
} catch (error) {
  block(call, 'guard-error', `guard error: ${error?.message ?? error}.`, AFTER_AN_ERROR);
}
// The answer goes out with exit code 0: Claude Code reads a decision only from a hook that
// ended well, and takes any other exit code for a hook that broke.
process.exitCode = 0;
