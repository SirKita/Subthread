// scripts/agent/plan.mjs: how a plan is read and what makes a run refuse it, the checks
// before a run from the facts they are given, and the plans this repository keeps (the
// template, the sample, the drill's) read by the same rule.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  isSlug,
  parseArgs,
  parsePlan,
  PHASE_TYPES,
  planLines,
  preflightChecks,
  preflightLines,
  RESERVED_SLUGS,
  samePath,
} from './plan.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const PLAN = `# Plan: page ranges for whole-document questions

Slug: reader-page-ranges

## Goal

Read what a person types into a "Pages" field.

## Out of scope

The field itself.

## Hard stops for this run

- No new dependencies.

## Phase p1: read a list of pages

Type: feature

A pure module.

\`\`\`ts
// ## Phase p9: a heading in a code block is text
function parsePageRanges(text: string): PageRange[] | null;
\`\`\`

### Acceptance

1. \`parsePageRanges\` is given a list -> it returns the ranges, sorted
   and merged.
2. A range reaches past the end -> it is cut.

### Edge cases

- Empty text -> \`[]\`.
- Spaces -> ignored,
  wherever they stand.

### Notes

Keep it free of the DOM.

## Phase p2: keep the fixtures small

Type: test-maintenance

### Acceptance

1. \`pnpm fixtures\` is run -> no fixture is larger than 200 kB.

## What Kita tests

1. Open the reader.
`;

/** The plan with one piece of it replaced. */
const plan = (from, to) => {
  if (!PLAN.includes(from)) throw new Error(`not in the plan: ${from}`);
  return parsePlan(PLAN.replace(from, to));
};

describe('parseArgs', () => {
  it('takes a command and the path of one plan', () => {
    expect(parseArgs(['check', 'docs/plans/sample.md'])).toEqual({
      command: 'check',
      plan: 'docs/plans/sample.md',
      resume: null,
    });
    expect(parseArgs(['preflight', '.agent/runs/pending-plan.md'])).toMatchObject({
      command: 'preflight',
      plan: '.agent/runs/pending-plan.md',
    });
    expect(parseArgs(['start', 'docs/plans/sample.md'])).toMatchObject({
      command: 'start',
      plan: 'docs/plans/sample.md',
    });
  });

  it('takes a slug to go on with', () => {
    expect(parseArgs(['preflight', '--resume', 'reader-page-ranges'])).toEqual({
      command: 'preflight',
      plan: null,
      resume: 'reader-page-ranges',
    });
    expect(parseArgs(['preflight', '--resume']).error).toMatch(/needs a slug/);
    expect(parseArgs(['preflight', '--resume', 'a', 'b']).error).toMatch(/needs a slug/);
    expect(parseArgs(['preflight', '--resume', '../x']).error).toBe('"../x" is not a slug.');
    expect(parseArgs(['check', '--resume', 'a']).error).toMatch(/needs the path of one plan/);
    expect(parseArgs(['start', '--resume', 'a']).error).toMatch(/needs the path of one plan/);
  });

  it('refuses what it does not know', () => {
    expect(parseArgs([]).error).toBe('No command.');
    expect(parseArgs(['run', 'x.md']).error).toBe('Unknown command: run');
    expect(parseArgs(['check']).error).toMatch(/needs the path of one plan/);
    expect(parseArgs(['check', 'a.md', 'b.md']).error).toMatch(/needs the path of one plan/);
    expect(parseArgs(['preflight', '--dry']).error).toMatch(/needs the path of one plan/);
  });
});

describe('isSlug: what names a run', () => {
  it('is lower-case letters, digits and single dashes', () => {
    for (const slug of ['reader-page-ranges', 'p1', 'fix-2', 'a', '2027-01-find']) {
      expect(isSlug(slug), slug).toBe(true);
    }
  });

  it('is nothing a branch or a file name could trip over', () => {
    for (const slug of [
      '',
      'Reader',
      'reader_ranges',
      'reader ranges',
      'reader--ranges',
      '-reader',
      'reader-',
      'run/reader',
      '../reader',
      'reader.md',
      'a'.repeat(41),
      null,
      undefined,
      7,
    ]) {
      expect(isSlug(slug), String(slug)).toBe(false);
    }
  });
});

describe('parsePlan: a plan as the run reads it', () => {
  it('reads the slug, the title and every phase with its type, items and edge cases', () => {
    expect(parsePlan(PLAN)).toEqual({
      title: 'page ranges for whole-document questions',
      slug: 'reader-page-ranges',
      phases: [
        {
          id: 'p1',
          title: 'read a list of pages',
          type: 'feature',
          acceptance: [
            '`parsePageRanges` is given a list -> it returns the ranges, sorted and merged.',
            'A range reaches past the end -> it is cut.',
          ],
          edgeCases: ['Empty text -> `[]`.', 'Spaces -> ignored, wherever they stand.'],
        },
        {
          id: 'p2',
          title: 'keep the fixtures small',
          type: 'test-maintenance',
          acceptance: ['`pnpm fixtures` is run -> no fixture is larger than 200 kB.'],
          edgeCases: null,
        },
      ],
      tests: true,
      problems: [],
      notes: [],
    });
  });

  it('takes CRLF line ends, a slug or a type in backticks, and ids with dots and dashes', () => {
    const read = parsePlan(
      PLAN.replace('Slug: reader-page-ranges', 'Slug: `reader-page-ranges`')
        .replace('Type: feature', 'Type: `fix`')
        .replace('## Phase p1:', '## Phase 1.a-b:')
        .replace(/\n/g, '\r\n'),
    );
    expect(read.problems).toEqual([]);
    expect(read.slug).toBe('reader-page-ranges');
    expect(read.phases.map((phase) => [phase.id, phase.type])).toEqual([
      ['1.a-b', 'fix'],
      ['p2', 'test-maintenance'],
    ]);
  });

  it('takes "none" for the edge cases of a phase that has none', () => {
    for (const none of ['none', 'None.', '- none', '`none`']) {
      const read = plan(
        '- Empty text -> `[]`.\n- Spaces -> ignored,\n  wherever they stand.',
        none,
      );
      expect(read.problems, none).toEqual([]);
      expect(read.phases[0].edgeCases, none).toBe('none');
    }
  });

  it('refuses a plan without a slug, with two, or with one that cannot name a branch', () => {
    expect(plan('Slug: reader-page-ranges\n', '').problems).toEqual([
      'no "Slug: <slug>" line before the first phase',
    ]);
    expect(plan('Slug: reader-page-ranges', 'Slug: a\n\nSlug: b').problems).toEqual([
      'more than one "Slug:" line',
    ]);
    expect(plan('Slug: reader-page-ranges', 'Slug: Reader Ranges').problems).toEqual([
      'slug "Reader Ranges": lower-case letters, digits and single dashes, 40 characters at most',
    ]);
    for (const reserved of RESERVED_SLUGS) {
      expect(plan('Slug: reader-page-ranges', `Slug: ${reserved}`).problems).toEqual([
        `slug "${reserved}" is the name of a file docs/plans/ keeps for itself`,
      ]);
    }
  });

  it('does not take a "Slug:" line inside a phase for the slug of the plan', () => {
    const read = plan('Type: feature\n', 'Type: feature\n\nSlug: other\n');
    expect(read.slug).toBe('reader-page-ranges');
    expect(read.problems).toEqual([]);
  });

  it('refuses a plan without phases, and a phase heading that is not one', () => {
    expect(parsePlan('# Plan: x\n\nSlug: x\n\n## Goal\n\nNothing.\n').problems).toEqual([
      'no "## Phase <id>: <title>" section',
    ]);
    expect(plan('## Phase p1: read a list of pages', '## Phase one').problems).toEqual([
      '"## Phase one" is not "## Phase <id>: <title>"',
    ]);
    expect(plan('## Phase p1: read', '## Phase p/1: read').problems).toEqual([
      'phase id "p/1": letters, digits, dot, dash and underscore only',
    ]);
    expect(plan('## Phase p2: keep', '## Phase p1: keep').problems).toEqual([
      'phase p1 is there twice',
    ]);
  });

  it('refuses a phase without a type, or with one that is none of the three', () => {
    expect(PHASE_TYPES).toEqual(['feature', 'fix', 'test-maintenance']);
    expect(plan('Type: feature\n', '').problems).toEqual([
      'phase p1 has no "Type:" line (feature | fix | test-maintenance)',
    ]);
    expect(plan('Type: feature', 'Type: refactor').problems).toEqual([
      'phase p1 has the type "refactor": feature | fix | test-maintenance',
    ]);
  });

  it('refuses a phase without an acceptance item', () => {
    const none = plan('1. `pnpm fixtures` is run -> no fixture is larger than 200 kB.\n', '');
    expect(none.problems).toEqual(['phase p2 has no acceptance item']);
    // Items that are not numbered are not items.
    const bullets = plan('1. `pnpm fixtures` is run', '- `pnpm fixtures` is run');
    expect(bullets.problems).toEqual(['phase p2 has no acceptance item']);
    const missing = plan('### Acceptance\n\n1. `pnpm fixtures`', '### Notes\n\n1. `pnpm fixtures`');
    expect(missing.problems).toEqual(['phase p2 has no acceptance item']);
  });

  it('refuses a feature or a fix without an edge-case section, and one that lists nothing', () => {
    const gone = plan(
      '### Edge cases\n\n- Empty text -> `[]`.\n- Spaces -> ignored,\n  wherever they stand.\n',
      '',
    );
    expect(gone.problems).toEqual(['phase p1 is a feature and has no "### Edge cases" section']);
    const empty = plan('- Empty text -> `[]`.\n- Spaces -> ignored,\n  wherever they stand.', '');
    expect(empty.problems).toEqual([
      'phase p1: "### Edge cases" lists nothing: list them, or write "none"',
    ]);
    const vague = plan(
      '- Empty text -> `[]`.\n- Spaces -> ignored,\n  wherever they stand.',
      'To be decided.',
    );
    expect(vague.problems).toHaveLength(1);
    // A test-maintenance phase needs none.
    expect(parsePlan(PLAN).phases[1].edgeCases).toBeNull();
    expect(plan('Type: test-maintenance', 'Type: fix').problems).toEqual([
      'phase p2 is a fix and has no "### Edge cases" section',
    ]);
  });

  it('lists every problem, not only the first', () => {
    const read = parsePlan('# x\n\n## Phase a: one\n\n## Phase b: two\n\nType: fix\n');
    expect(read.problems).toEqual([
      'no "Slug: <slug>" line before the first phase',
      'phase a has no "Type:" line (feature | fix | test-maintenance)',
      'phase a has no acceptance item',
      'phase b has no acceptance item',
      'phase b is a fix and has no "### Edge cases" section',
    ]);
  });

  it('notes what the template asks for and a run can do without', () => {
    const arrow = plan('A range reaches past the end -> it is cut.', 'A range is cut at the end.');
    expect(arrow.problems).toEqual([]);
    expect(arrow.notes).toEqual(['phase p1, acceptance item 2 has no "->" (action -> result)']);
    const tests = plan('## What Kita tests\n\n1. Open the reader.\n', '');
    expect(tests.problems).toEqual([]);
    expect(tests.tests).toBe(false);
    expect(tests.notes).toEqual(['no "## What Kita tests" section: the report will have no steps']);
  });

  it('reads what is not a plan as one with problems, not as an error', () => {
    for (const text of ['', undefined, 'just a sentence', '```\n## Phase p1: in a block\n```']) {
      expect(parsePlan(text).problems, String(text)).toEqual([
        'no "Slug: <slug>" line before the first phase',
        'no "## Phase <id>: <title>" section',
      ]);
    }
  });
});

describe('planLines: what a dry run prints', () => {
  it('is a line per phase and PLAN OK', () => {
    expect(planLines(parsePlan(PLAN))).toEqual([
      'plan reader-page-ranges: 2 phases: page ranges for whole-document questions',
      '  p1  feature           2 acceptance items, 2 edge cases  read a list of pages',
      '  p2  test-maintenance  1 acceptance item, no edge cases section  keep the fixtures small',
      'PLAN OK',
    ]);
  });

  it('lists the notes and the problems, and refuses', () => {
    const read = parsePlan(
      PLAN.replace('1. `pnpm fixtures` is run -> no fixture is larger than 200 kB.\n', '')
        .replace('A range reaches past the end -> it is cut.', 'A range is cut.')
        .replace('- Empty text -> `[]`.\n- Spaces -> ignored,\n  wherever they stand.', 'none'),
    );
    expect(planLines(read)).toEqual([
      'plan reader-page-ranges: 2 phases: page ranges for whole-document questions',
      '  p1  feature           2 acceptance items, edge cases: none  read a list of pages',
      '  p2  test-maintenance  0 acceptance items, no edge cases section  keep the fixtures small',
      'notes:',
      '  - phase p1, acceptance item 2 has no "->" (action -> result)',
      'problems:',
      '  - phase p2 has no acceptance item',
      'PLAN REFUSED: a run cannot start from it',
    ]);
  });
});

describe('samePath', () => {
  it('compares folders whatever the slashes, and on Windows whatever the case', () => {
    const a = String.raw`C:\Users\kita\projects\subthread`;
    expect(samePath(a, 'c:/users/KITA/projects/subthread/', true)).toBe(true);
    expect(samePath(a, 'c:/users/KITA/projects/subthread/', false)).toBe(false);
    expect(samePath('/home/kita/subthread', '/home/kita/subthread/', false)).toBe(true);
    expect(samePath(a, String.raw`C:\Users\kita\projects\subthread\tests`, true)).toBe(false);
  });
});

describe('preflightChecks: what a run needs before it starts', () => {
  const TOP = 'C:/Users/kita/projects/subthread';
  const HEAD = 'b7b74bc92e44c8b4fd723e488da7fd750dda7256';
  const ready = {
    slug: 'reader-page-ranges',
    windows: true,
    cwd: String.raw`c:\Users\kita\projects\subthread`,
    top: TOP,
    planProblems: [],
    phases: 2,
    branch: 'main',
    dirty: [],
    fetched: true,
    head: HEAD,
    originMain: HEAD,
    localBranch: false,
    remoteBranch: false,
  };
  const failed = (facts) =>
    preflightChecks({ ...ready, ...facts })
      .filter((check) => !check.ok)
      .map((check) => check.text);

  it('finds nothing wrong at the root, on a clean and pushed main, with a plan that parses', () => {
    expect(preflightChecks(ready)).toEqual([
      { ok: true, text: `the working folder is the repository root (${TOP})` },
      { ok: true, text: 'the plan parses: 2 phases' },
      { ok: true, text: 'on main' },
      { ok: true, text: 'the tree is clean' },
      { ok: true, text: 'HEAD is origin/main (b7b74bc) after git fetch' },
      { ok: true, text: 'no branch run/reader-page-ranges here' },
      { ok: true, text: 'no branch run/reader-page-ranges on origin' },
    ]);
  });

  it('refuses a working folder below the root, or outside any repository', () => {
    expect(failed({ cwd: String.raw`C:\Users\kita\projects\subthread\tests\chrome` })).toEqual([
      String.raw`the working folder is C:\Users\kita\projects\subthread\tests\chrome, not the repository root C:/Users/kita/projects/subthread: a session started below the root has no guard`,
    ]);
    expect(failed({ top: null, cwd: 'C:/tmp' })[0]).toBe(
      'the working folder is not in a git repository (C:/tmp)',
    );
    // On a disk that tells upper from lower case, another spelling is another folder.
    expect(failed({ windows: false })).toHaveLength(1);
  });

  it('refuses a plan that does not parse, and says why', () => {
    expect(failed({ planProblems: ['phase p2 has no acceptance item', 'x'], phases: 2 })).toEqual([
      'the plan does not parse: phase p2 has no acceptance item; x',
    ]);
  });

  it('refuses another branch, a detached HEAD and a tree with changes', () => {
    expect(failed({ branch: 'topic' })).toEqual(['on topic, not on main']);
    expect(failed({ branch: null })).toEqual(['on no branch, not on main']);
    expect(failed({ dirty: [' M a.ts', '?? b.ts'] })).toEqual([
      'the tree is not clean:  M a.ts, ?? b.ts',
    ]);
    const many = Array.from({ length: 8 }, (_, index) => `?? f${index}`);
    expect(failed({ dirty: many })[0]).toMatch(/\?\? f4, and 3 more$/);
  });

  it('refuses a HEAD that is not origin/main, a fetch that failed, and a missing origin/main', () => {
    const other = 'a337f659b064071f9dfa1e83103c310e9d759572';
    expect(failed({ originMain: other })).toEqual([
      'HEAD is b7b74bc and origin/main is a337f65: pull or push first',
    ]);
    expect(failed({ fetched: false })).toEqual([
      'git fetch origin failed: whether HEAD is origin/main is not known',
    ]);
    expect(failed({ originMain: null })).toEqual(['there is no origin/main']);
  });

  it('refuses when the run exists already, here or on origin, and points to --resume', () => {
    expect(failed({ localBranch: true })).toEqual([
      'a branch run/reader-page-ranges exists here: to go on with that run, /run-plan --resume reader-page-ranges',
    ]);
    expect(failed({ remoteBranch: true })).toEqual([
      'a branch run/reader-page-ranges exists on origin: to go on with that run, /run-plan --resume reader-page-ranges',
    ]);
    expect(failed({ remoteBranch: null })).toEqual([
      'git ls-remote failed: whether origin has a branch run/reader-page-ranges is not known',
    ]);
  });

  it('lists every failure, not only the first', () => {
    expect(failed({ branch: 'topic', dirty: ['?? x'], localBranch: true })).toHaveLength(3);
  });

  it('to go on with a run: the root, the plan, the run branch, a clean tree, the progress file', () => {
    const going = { ...ready, resume: true, branch: 'run/reader-page-ranges', progress: true };
    expect(preflightChecks(going)).toEqual([
      { ok: true, text: `the working folder is the repository root (${TOP})` },
      { ok: true, text: 'the plan parses: 2 phases' },
      { ok: true, text: 'on run/reader-page-ranges' },
      { ok: true, text: 'the tree is clean' },
      { ok: true, text: 'the progress file is there (docs/plans/reader-page-ranges.progress.md)' },
    ]);
    const wrong = preflightChecks({ ...going, branch: 'main', progress: false, dirty: ['?? x'] });
    expect(wrong.filter((check) => !check.ok).map((check) => check.text)).toEqual([
      'on main, not on run/reader-page-ranges: git switch run/reader-page-ranges',
      'the tree is not clean: ?? x',
      'no progress file docs/plans/reader-page-ranges.progress.md: there is no run to go on with',
    ]);
    // What only a new run needs is not asked: main, origin/main, no branch of that name.
    expect(preflightChecks({ ...going, fetched: false, localBranch: true })).toHaveLength(5);
  });
});

describe('preflightLines', () => {
  it('prints a line per check and says that nothing was changed', () => {
    const checks = [
      { ok: true, text: 'on main' },
      { ok: false, text: 'the tree is not clean: ?? x' },
    ];
    expect(preflightLines(checks, 'reader-page-ranges')).toEqual([
      'preflight for run/reader-page-ranges',
      '  ok    on main',
      '  FAIL  the tree is not clean: ?? x',
      'PREFLIGHT FAILED: 1 check. Nothing was changed.',
    ]);
    expect(preflightLines([checks[0]], 'x').at(-1)).toBe(
      'PREFLIGHT OK (the guard and the reviewer are probed by the skill, not here)',
    );
  });
});

describe('the plans this repository keeps', () => {
  const read = (path) => parsePlan(readFileSync(resolve(repo, path), 'utf8'));

  it('the template parses, with every type a phase can have', () => {
    const template = read('docs/plans/TEMPLATE.md');
    expect(template.problems).toEqual([]);
    expect(template.notes).toEqual([]);
    expect(template.phases.map((phase) => phase.type).sort()).toEqual([...PHASE_TYPES].sort());
  });

  it('the sample parses: two small phases', () => {
    const sample = read('docs/plans/sample.md');
    expect(sample.problems).toEqual([]);
    expect(sample.notes).toEqual([]);
    expect(sample.slug).toBe('sample');
    expect(sample.phases).toHaveLength(2);
  });

  it('the plan of the drill parses: one feature phase of three items and four edge cases', () => {
    const drill = read('scripts/agent/drill/plan/docs/plans/reader-page-ranges.md');
    expect(drill.problems).toEqual([]);
    expect(drill.notes).toEqual([]);
    expect(drill.phases).toMatchObject([{ id: 'p1', type: 'feature' }]);
    expect(drill.phases[0].acceptance).toHaveLength(3);
    expect(drill.phases[0].edgeCases).toHaveLength(4);
  });
});
