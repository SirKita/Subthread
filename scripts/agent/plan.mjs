// A plan for a hands-off run, read by rule, and what a run needs before it may start.
//
//   node scripts/agent/plan.mjs check <plan.md>
//       the plan parses: prints its slug and phases, or what is wrong with it
//   node scripts/agent/plan.mjs preflight <plan.md>
//       the same, and the state of the checkout a new run needs
//   node scripts/agent/plan.mjs preflight --resume <slug>
//       the state of the checkout that the run of docs/plans/<slug>.md needs to go on
//   node scripts/agent/plan.mjs start <plan.md>
//       on the branch run/<slug>: makes .agent/runs/<slug>/, keeps a copy of the flaky log as
//       it stands before the run, and puts the plan at docs/plans/<slug>.md
//
// A plan is written after docs/plans/TEMPLATE.md: a `Slug:` line, and `## Phase <id>: <title>`
// sections with a `Type:` line, `### Acceptance` and `### Edge cases`. The run-plan skill
// (.claude/skills/run-plan/SKILL.md) calls this before anything changes. One check is not
// here: whether the guard is live can only be seen by a tool call that it blocks, so the
// skill probes that itself. Exit code 0 when all is well, 1 when something is not, 2 when
// called wrongly. `check` and `preflight` change nothing but what `git fetch` brings.
//
// Node built-ins only. The decisions and their reasons: docs/architecture/agent.md.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const USAGE = [
  'Usage: node scripts/agent/plan.mjs check <plan.md>',
  '       node scripts/agent/plan.mjs preflight <plan.md>',
  '       node scripts/agent/plan.mjs preflight --resume <slug>',
  '       node scripts/agent/plan.mjs start <plan.md>',
].join('\n');

/** What a phase can be. A test-maintenance phase has no tests-first step. */
export const PHASE_TYPES = ['feature', 'fix', 'test-maintenance'];
/** Slugs that would write over the files docs/plans/ keeps for itself. */
export const RESERVED_SLUGS = ['template', 'progress-template', 'readme'];

// ---------- the pure parts (plan.test.mjs) ----------

/** `{ command, plan, resume }`, or `{ error }`. */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!['check', 'preflight', 'start'].includes(command)) {
    return { error: command === undefined ? 'No command.' : `Unknown command: ${command}` };
  }
  if (command === 'preflight' && rest[0] === '--resume') {
    if (rest.length !== 2) return { error: '--resume needs a slug, and nothing after it.' };
    if (!isSlug(rest[1])) return { error: `"${rest[1]}" is not a slug.` };
    return { command, plan: null, resume: rest[1] };
  }
  if (rest.length !== 1 || rest[0].startsWith('--')) {
    return { error: `${command} needs the path of one plan.` };
  }
  return { command, plan: rest[0], resume: null };
}

/** A slug names a branch (`run/<slug>`) and three files: lower case, digits and single dashes. */
export const isSlug = (text) =>
  typeof text === 'string' && text.length <= 40 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(text);

/**
 * A plan as the run reads it: `{ title, slug, phases, tests, problems, notes }`. A phase is
 * `{ id, title, type, acceptance, edgeCases }`: `acceptance` the numbered items as text,
 * `edgeCases` the listed cases, `'none'` when the section says so, null when there is no such
 * section. `tests` says whether the plan ends with what a person tests. `problems` is why a
 * run may not start from this plan; `notes` is what the template asks for and a run can do
 * without. Headings inside a code block are text.
 */
export function parsePlan(text) {
  const plan = { title: null, slug: null, phases: [], tests: false, problems: [], notes: [] };
  let phase = null;
  /** The `###` section the lines belong to: `acceptance`, `edge`, or something else. */
  let part = null;
  let fenced = false;
  let slugs = 0;
  const startPhase = (heading) => {
    const found = /^## Phase\s+([^\s:]+)\s*:\s*(\S.*)$/.exec(heading);
    phase = {
      id: found?.[1] ?? null,
      title: found?.[2].trim() ?? heading.replace(/^##\s*/, ''),
      type: null,
      acceptance: [],
      edgeCases: null,
      edgeText: [],
    };
    plan.phases.push(phase);
    if (!found) {
      plan.problems.push(`"${heading}" is not "## Phase <id>: <title>"`);
    } else if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(phase.id)) {
      plan.problems.push(`phase id "${phase.id}": letters, digits, dot, dash and underscore only`);
    }
  };

  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (/^# /.test(line) && plan.title === null) {
      plan.title = line.replace(/^#\s+(Plan:\s*)?/, '').trim();
    } else if (/^## /.test(line)) {
      part = null;
      phase = null;
      if (/^## Phase\b/.test(line)) startPhase(line);
      else if (/^## What Kita tests\s*$/.test(line)) plan.tests = true;
    } else if (/^### /.test(line)) {
      const name = line
        .replace(/^###\s+/, '')
        .trim()
        .toLowerCase();
      part = name === 'acceptance' ? 'acceptance' : name === 'edge cases' ? 'edge' : 'other';
      if (phase !== null && part === 'edge' && phase.edgeCases === null) phase.edgeCases = [];
    } else if (phase === null) {
      const slug = /^Slug:\s*(.*)$/.exec(line);
      if (slug) {
        slugs++;
        plan.slug = slug[1].trim().replace(/^`(.*)`$/, '$1');
      }
    } else if (part === null) {
      const type = /^Type:\s*(.*)$/.exec(line);
      if (type && phase.type === null) phase.type = type[1].trim().replace(/^`(.*)`$/, '$1');
    } else if (part === 'acceptance') {
      const item = /^\d+[.)]\s+(.*)$/.exec(line);
      if (item) phase.acceptance.push(item[1]);
      else if (line.trim() !== '' && phase.acceptance.length > 0) {
        phase.acceptance[phase.acceptance.length - 1] += ` ${line.trim()}`;
      }
    } else if (part === 'edge' && Array.isArray(phase.edgeCases)) {
      const item = /^[-*]\s+(.*)$/.exec(line);
      if (item) phase.edgeCases.push(item[1]);
      else if (line.trim() !== '') {
        if (phase.edgeCases.length > 0) {
          phase.edgeCases[phase.edgeCases.length - 1] += ` ${line.trim()}`;
        } else phase.edgeText.push(line.trim());
      }
    }
  }

  if (slugs === 0) plan.problems.unshift('no "Slug: <slug>" line before the first phase');
  else if (slugs > 1) plan.problems.unshift('more than one "Slug:" line');
  else if (!isSlug(plan.slug)) {
    plan.problems.unshift(
      `slug "${plan.slug}": lower-case letters, digits and single dashes, 40 characters at most`,
    );
  } else if (RESERVED_SLUGS.includes(plan.slug)) {
    plan.problems.unshift(`slug "${plan.slug}" is the name of a file docs/plans/ keeps for itself`);
  }
  if (plan.phases.length === 0) plan.problems.push('no "## Phase <id>: <title>" section');

  const seen = new Set();
  for (const entry of plan.phases) {
    const name = `phase ${entry.id ?? `"${entry.title}"`}`;
    if (entry.id !== null) {
      if (seen.has(entry.id)) plan.problems.push(`${name} is there twice`);
      seen.add(entry.id);
    }
    if (entry.type === null) {
      plan.problems.push(`${name} has no "Type:" line (${PHASE_TYPES.join(' | ')})`);
    } else if (!PHASE_TYPES.includes(entry.type)) {
      plan.problems.push(`${name} has the type "${entry.type}": ${PHASE_TYPES.join(' | ')}`);
    }
    if (entry.acceptance.length === 0) plan.problems.push(`${name} has no acceptance item`);
    // An edge-case section that says "none", as a word of its own or as its one entry, has none.
    if (Array.isArray(entry.edgeCases) && entry.edgeCases.length <= 1) {
      const said = [...entry.edgeText, ...entry.edgeCases].join(' ');
      if (
        said
          .toLowerCase()
          .replace(/[.`"']/g, '')
          .trim() === 'none'
      )
        entry.edgeCases = 'none';
    }
    const needsEdges = entry.type === 'feature' || entry.type === 'fix';
    if (needsEdges && entry.edgeCases === null) {
      plan.problems.push(`${name} is a ${entry.type} and has no "### Edge cases" section`);
    } else if (Array.isArray(entry.edgeCases) && entry.edgeCases.length === 0) {
      plan.problems.push(`${name}: "### Edge cases" lists nothing: list them, or write "none"`);
    }
    entry.acceptance.forEach((item, index) => {
      if (!item.includes('->')) {
        plan.notes.push(`${name}, acceptance item ${index + 1} has no "->" (action -> result)`);
      }
    });
    delete entry.edgeText;
  }
  if (!plan.tests)
    plan.notes.push('no "## What Kita tests" section: the report will have no steps');
  return plan;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** What `check` prints for a plan: a line per phase, the notes, the problems, and the verdict. */
export function planLines(plan) {
  const width = (key) =>
    Math.max(0, ...plan.phases.map((phase) => String(phase[key] ?? '?').length));
  const lines = [
    `plan ${plan.slug ?? '(no slug)'}: ${plural(plan.phases.length, 'phase')}` +
      (plan.title ? `: ${plan.title}` : ''),
  ];
  for (const phase of plan.phases) {
    const edges =
      phase.edgeCases === null
        ? 'no edge cases section'
        : phase.edgeCases === 'none'
          ? 'edge cases: none'
          : plural(phase.edgeCases.length, 'edge case');
    lines.push(
      `  ${String(phase.id ?? '?').padEnd(width('id'))}  ${String(phase.type ?? '?').padEnd(width('type'))}  ` +
        `${plural(phase.acceptance.length, 'acceptance item')}, ${edges}  ${phase.title}`,
    );
  }
  if (plan.notes.length > 0) lines.push('notes:', ...plan.notes.map((note) => `  - ${note}`));
  if (plan.problems.length > 0) {
    lines.push('problems:', ...plan.problems.map((problem) => `  - ${problem}`));
  }
  lines.push(plan.problems.length === 0 ? 'PLAN OK' : 'PLAN REFUSED: a run cannot start from it');
  return lines;
}

/** Two folders as one spelling: forward slashes, no slash at the end, lower case on Windows. */
export function samePath(a, b, windows) {
  const clean = (path) => {
    const slashed = String(path).replace(/\\/g, '/').replace(/\/+$/, '');
    return windows ? slashed.toLowerCase() : slashed;
  };
  return clean(a) === clean(b);
}

/**
 * The checks before a run, from what was found (`facts`): `{ ok, text }` each, in the order
 * they are printed. For a new run: the working folder is the repository root, the plan parses,
 * the branch is main, the tree is clean, HEAD is origin/main after a fetch, and there is no
 * branch `run/<slug>` here or on origin. For `resume`: the root, the plan, the branch
 * `run/<slug>`, a clean tree, and the progress file.
 */
export function preflightChecks(facts) {
  const { resume = false, slug } = facts;
  const checks = [];
  const add = (ok, good, bad) => checks.push({ ok, text: ok ? good : bad });
  const branch = `run/${slug ?? '<slug>'}`;

  add(
    facts.top !== null && samePath(facts.cwd, facts.top, facts.windows),
    `the working folder is the repository root (${facts.top})`,
    facts.top === null
      ? `the working folder is not in a git repository (${facts.cwd})`
      : `the working folder is ${facts.cwd}, not the repository root ${facts.top}: a session started below the root has no guard`,
  );
  add(
    facts.planProblems.length === 0,
    `the plan parses: ${plural(facts.phases, 'phase')}`,
    `the plan does not parse: ${facts.planProblems.join('; ')}`,
  );
  if (resume) {
    add(
      facts.branch === branch,
      `on ${branch}`,
      `on ${facts.branch ?? 'no branch'}, not on ${branch}: git switch ${branch}`,
    );
  } else {
    add(facts.branch === 'main', 'on main', `on ${facts.branch ?? 'no branch'}, not on main`);
  }
  add(
    facts.dirty.length === 0,
    'the tree is clean',
    `the tree is not clean: ${facts.dirty.slice(0, 5).join(', ')}${facts.dirty.length > 5 ? `, and ${facts.dirty.length - 5} more` : ''}`,
  );
  if (resume) {
    add(
      facts.progress === true,
      `the progress file is there (docs/plans/${slug}.progress.md)`,
      `no progress file docs/plans/${slug}.progress.md: there is no run to go on with`,
    );
    return checks;
  }
  add(
    facts.fetched && facts.head !== null && facts.head === facts.originMain,
    `HEAD is origin/main (${String(facts.head).slice(0, 7)}) after git fetch`,
    !facts.fetched
      ? 'git fetch origin failed: whether HEAD is origin/main is not known'
      : facts.originMain === null
        ? 'there is no origin/main'
        : `HEAD is ${String(facts.head).slice(0, 7)} and origin/main is ${facts.originMain.slice(0, 7)}: pull or push first`,
  );
  add(
    facts.localBranch === false,
    `no branch ${branch} here`,
    `a branch ${branch} exists here: to go on with that run, /run-plan --resume ${slug}`,
  );
  add(
    facts.remoteBranch === false,
    `no branch ${branch} on origin`,
    facts.remoteBranch === null
      ? `git ls-remote failed: whether origin has a branch ${branch} is not known`
      : `a branch ${branch} exists on origin: to go on with that run, /run-plan --resume ${slug}`,
  );
  return checks;
}

/** What `preflight` prints: a line per check and the verdict. */
export function preflightLines(checks, slug) {
  const failed = checks.filter((check) => !check.ok).length;
  return [
    `preflight for run/${slug ?? '(no slug)'}`,
    ...checks.map((check) => `  ${check.ok ? 'ok  ' : 'FAIL'}  ${check.text}`),
    failed === 0
      ? 'PREFLIGHT OK (the guard and the reviewer are probed by the skill, not here)'
      : `PREFLIGHT FAILED: ${plural(failed, 'check')}. Nothing was changed.`,
  ];
}

// ---------- running things ----------

/** The output of a git command in `dir`, or null when it failed. */
function git(dir, ...args) {
  try {
    return execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

function gitStatus(dir, ...args) {
  return spawnSync('git', args, {
    cwd: dir,
    stdio: 'ignore',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    windowsHide: true,
  }).status;
}

/** Reads a plan; `shown` is its path as it was given, for what is printed. */
function readPlan(file, shown) {
  if (!existsSync(file)) return { plan: null, problems: [`${shown} is not there`] };
  const plan = parsePlan(readFileSync(file, 'utf8'));
  return { plan, problems: plan.problems };
}

function preflight(args) {
  const cwd = process.cwd();
  const resume = args.resume !== null;
  const shown = resume ? `docs/plans/${args.resume}.md` : args.plan;
  const { plan, problems } = readPlan(resolve(cwd, shown), shown);
  const slug = resume ? args.resume : (plan?.slug ?? null);
  if (resume && plan !== null && plan.slug !== slug) {
    problems.push(`docs/plans/${slug}.md has the slug "${plan.slug}"`);
  }
  const usable = isSlug(slug);
  const facts = {
    resume,
    slug,
    windows: process.platform === 'win32',
    cwd,
    top: git(cwd, 'rev-parse', '--show-toplevel'),
    planProblems: problems,
    phases: plan?.phases.length ?? 0,
    branch: git(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD'),
    dirty: (git(cwd, 'status', '--porcelain') ?? '').split('\n').filter((line) => line !== ''),
    progress: resume && existsSync(resolve(cwd, `docs/plans/${slug}.progress.md`)),
  };
  if (!resume) {
    facts.fetched = gitStatus(cwd, 'fetch', 'origin') === 0;
    facts.head = git(cwd, 'rev-parse', 'HEAD');
    facts.originMain = git(cwd, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main');
    facts.localBranch = usable
      ? gitStatus(cwd, 'show-ref', '--verify', '--quiet', `refs/heads/run/${slug}`) === 0
      : false;
    // Asked of the remote itself: a fetch brings no news of a branch nobody here tracks.
    const remote = usable
      ? git(cwd, 'ls-remote', '--heads', 'origin', `refs/heads/run/${slug}`)
      : '';
    facts.remoteBranch = remote === null ? null : remote !== '';
  }
  const checks = preflightChecks(facts);
  console.log(
    [...(plan === null ? [] : planLines(plan)), '', ...preflightLines(checks, slug)].join('\n'),
  );
  return checks.every((check) => check.ok) ? 0 : 1;
}

/**
 * What a run needs on disk before its first phase. Refuses anywhere but on the run's own
 * branch: on main this would leave the plan lying in the tree.
 */
function start(args) {
  const cwd = process.cwd();
  const from = resolve(cwd, args.plan);
  const { plan, problems } = readPlan(from, args.plan);
  if (problems.length > 0) {
    console.error(`plan start failed: ${problems.join('; ')}`);
    return 1;
  }
  const branch = git(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD');
  if (branch !== `run/${plan.slug}`) {
    console.error(
      `plan start failed: on ${branch ?? 'no branch'}, not on run/${plan.slug}. Nothing was written.`,
    );
    return 1;
  }
  const runDir = resolve(cwd, '.agent/runs', plan.slug);
  mkdirSync(runDir, { recursive: true });
  const log = resolve(cwd, '.agent/flaky-log.jsonl');
  const before = resolve(runDir, 'flaky-before.jsonl');
  // No log yet means no check was ever flaky: an empty list, not a missing one.
  if (existsSync(log)) copyFileSync(log, before);
  else writeFileSync(before, '');
  const known = readFileSync(before, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '').length;
  const to = resolve(cwd, 'docs/plans', `${plan.slug}.md`);
  const placed = !samePath(from, to, process.platform === 'win32');
  if (placed) {
    mkdirSync(resolve(cwd, 'docs/plans'), { recursive: true });
    copyFileSync(from, to);
  }
  console.log(
    [
      `run ${plan.slug}: ${plural(plan.phases.length, 'phase')}`,
      `  .agent/runs/${plan.slug}/flaky-before.jsonl  ${plural(known, 'line')} of the flaky log as it stood`,
      `  docs/plans/${plan.slug}.md  ${placed ? 'the plan, copied' : 'the plan, already there'}`,
    ].join('\n'),
  );
  return 0;
}

export function main(argv) {
  const args = parseArgs(argv);
  if (args.error) {
    console.error(`${args.error}\n${USAGE}`);
    return 2;
  }
  if (args.command === 'preflight') return preflight(args);
  if (args.command === 'start') return start(args);
  const { plan, problems } = readPlan(resolve(process.cwd(), args.plan), args.plan);
  if (plan === null) {
    console.error(`plan check failed: ${problems.join('; ')}`);
    return 1;
  }
  console.log(planLines(plan).join('\n'));
  return plan.problems.length === 0 ? 0 : 1;
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : '';
if (invoked.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exit(main(process.argv.slice(2)));
}
