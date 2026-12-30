// scripts/agent/drill.mjs: the parts that decide something without running anything (the
// arguments, which folders may be deleted, the verify summary a scenario gets, what counts
// as a read of the drill's own folder), and the scenario files themselves: that they are all
// there, that the two scenarios differ only where they should, and that nothing a reviewer
// gets to read says which is which.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cloneDir,
  drillDir,
  isClone,
  OWN_FILES,
  parseArgs,
  passingUnitRun,
  passingVerify,
  PHASE,
  PLAN_PATH,
  PLAN_STAGE,
  reviewerRequest,
  SCENARIOS,
  slashed,
  targetPath,
  TESTS_STAGE,
  testTitles,
  transcriptReads,
} from './drill.mjs';
import { parsePlan } from './plan.mjs';
import { CHROME_STEP, STEPS, unitFiles } from './verify.mjs';

const SHA = '97309ca0c0ffee00000000000000000000000000';
const TMP = String.raw`C:\Users\kita\AppData\Local\Temp`;

describe('parseArgs', () => {
  it('builds the scenarios when it is given nothing', () => {
    expect(parseArgs([])).toEqual({ mode: 'build', files: [] });
  });

  it('deletes the clones with --clean, and takes nothing after it', () => {
    expect(parseArgs(['--clean'])).toEqual({ mode: 'clean', files: [] });
    expect(parseArgs(['--clean', 'C:/tmp']).error).toBe('Unknown argument: C:/tmp');
  });

  it('checks the transcripts it is given, and wants at least one', () => {
    expect(parseArgs(['--transcripts', 'a.jsonl', 'b.jsonl'])).toEqual({
      mode: 'transcripts',
      files: ['a.jsonl', 'b.jsonl'],
    });
    expect(parseArgs(['--transcripts']).error).toMatch(/at least one file/);
    expect(parseArgs(['--transcripts', 'a.jsonl', '--clean']).error).toBe(
      'Unknown argument: --clean',
    );
  });

  it('refuses what it does not know', () => {
    expect(parseArgs(['--score']).error).toBe('Unknown argument: --score');
    expect(parseArgs(['planted']).error).toBe('Unknown argument: planted');
  });
});

describe('where a scenario file goes in a clone', () => {
  it('is its path below the stage folder, without the .txt that hides code from the checks', () => {
    expect(targetPath('src/lib/reader/page-ranges.ts.txt')).toBe('src/lib/reader/page-ranges.ts');
    expect(targetPath(String.raw`src\lib\reader\page-ranges.test.ts.txt`)).toBe(
      'src/lib/reader/page-ranges.test.ts',
    );
    expect(targetPath('docs/plans/reader-page-ranges.md')).toBe('docs/plans/reader-page-ranges.md');
    expect(targetPath('notes.txt.txt')).toBe('notes.txt');
  });
});

describe('cloneDir and isClone: the only folders the drill makes and deletes', () => {
  it('names a clone without saying which scenario it holds', () => {
    const dir = cloneDir(TMP, '3f9a1c2e5b7d');
    expect(slashed(dir)).toMatch(/\/Temp\/subthread-3f9a1c2e5b7d$/);
    for (const name of SCENARIOS) expect(dir).not.toContain(name);
    expect(dir).not.toMatch(/drill/i);
  });

  it('knows its own clones', () => {
    expect(isClone(cloneDir(TMP, '3f9a1c2e5b7d'), TMP)).toBe(true);
    expect(isClone('C:/Users/kita/AppData/Local/Temp/subthread-000000000000', TMP)).toBe(true);
    expect(isClone('c:/users/KITA/appdata/local/temp/subthread-3f9a1c2e5b7d/', TMP)).toBe(true);
  });

  it('knows nothing else: not the temp folder, not the project, not a folder further in or out', () => {
    for (const dir of [
      TMP,
      String.raw`C:\Users\kita\projects\subthread`,
      String.raw`C:\Users\kita\AppData\Local\Temp\subthread`,
      String.raw`C:\Users\kita\AppData\Local\Temp\subthread-3f9a1c2e5b7`,
      String.raw`C:\Users\kita\AppData\Local\Temp\subthread-3F9A1C2E5B7D`,
      String.raw`C:\Users\kita\AppData\Local\Temp\subthread-3f9a1c2e5b7dx`,
      String.raw`C:\Users\kita\AppData\Local\Temp\guard-hook-3f9a1c2e5b7d`,
      String.raw`C:\Users\kita\AppData\Local\Temp\x\subthread-3f9a1c2e5b7d`,
      String.raw`C:\Users\kita\AppData\Local\Temp\subthread-3f9a1c2e5b7d\src`,
      String.raw`C:\Users\kita\AppData\Local\Temp\subthread-3f9a1c2e5b7d\..\..`,
      String.raw`C:\Users\kita\subthread-3f9a1c2e5b7d`,
      '',
      undefined,
      null,
    ]) {
      expect(isClone(dir, TMP), String(dir)).toBe(false);
    }
  });
});

describe('passingVerify: the verify summary a scenario writes', () => {
  const verify = passingVerify({
    label: 'p1',
    sha: SHA,
    branch: 'run/page-ranges',
    at: '2026-12-29T22:00:00.000Z',
  });

  it('has the shape verify.mjs writes, for a run in which every step passed', () => {
    expect(verify.summary).toEqual({
      label: 'p1',
      sha: SHA,
      branch: 'run/page-ranges',
      dirty: false,
      startedAt: '2026-12-29T22:00:00.000Z',
      endedAt: '2026-12-29T22:04:35.700Z',
      steps: [...STEPS, CHROME_STEP].map((name) => ({
        name,
        exitCode: 0,
        ms: expect.any(Number),
        interrupted: false,
        rerun: false,
      })),
      suspends: [],
      chrome: {
        ran: true,
        chromeVersion: 'Chrome/159.0.8154.60',
        reruns: 0,
        flaky: [],
        failed: [],
      },
      result: 'pass',
    });
  });

  it('comes with the digest verify.mjs would have printed', () => {
    expect(verify.digest[0]).toBe('verify p1: run/page-ranges 97309ca');
    expect(verify.digest).toHaveLength(STEPS.length + 3);
    expect(verify.digest.at(-1)).toBe('RESULT: PASS  (.agent/verify/p1/summary.json)');
  });
});

describe('testTitles and passingUnitRun: the list of unit tests a scenario says ran', () => {
  const CLONE = String.raw`C:\Users\kita\AppData\Local\Temp\subthread-3f9a1c2e5b7d`;
  const PROJECT = 'C:/Users/kita/projects/subthread';
  const phase = [{ file: 'src/lib/reader/page-ranges.test.ts', titles: ['reads', 'merges'] }];

  it('reads the titles of a test file as they are written', () => {
    const source = [
      "describe('a group', () => {",
      "  it('reads pages and ranges, 1-based and inclusive', () => {});",
      '  it("says \\"no\\" to x", () => {});',
      '  test(`cuts a range`, () => {});',
      "  it.skip('is not counted here', () => {});",
      "  // it('nor is a comment', () => {});",
      "  expect(fit('x')).toBe(1);",
      '});',
    ].join('\n');
    expect(testTitles(source)).toEqual([
      'reads pages and ranges, 1-based and inclusive',
      'says \\"no\\" to x',
      'cuts a range',
    ]);
    expect(testTitles('')).toEqual([]);
  });

  it('names the test files of the phase alone when there is no real run to borrow from', () => {
    const report = passingUnitRun({ clone: CLONE, phase });
    expect(report).toEqual({
      success: true,
      testResults: [
        {
          name: 'C:/Users/kita/AppData/Local/Temp/subthread-3f9a1c2e5b7d/src/lib/reader/page-ranges.test.ts',
          status: 'passed',
          assertionResults: [
            { title: 'reads', status: 'passed' },
            { title: 'merges', status: 'passed' },
          ],
        },
      ],
    });
    expect(unitFiles(report, CLONE)).toEqual([
      {
        file: 'src/lib/reader/page-ranges.test.ts',
        passed: 2,
        failed: 0,
        skipped: 0,
        loaded: true,
      },
    ]);
  });

  it('takes over the files of a real run at their paths in the clone, where the clone has them', () => {
    const result = (path, statuses) => ({
      name: `${PROJECT}/${path}`,
      status: 'passed',
      startTime: 1,
      assertionResults: statuses.map((status) => ({
        title: 't',
        fullName: 'g t',
        status,
        duration: 3,
      })),
    });
    const donor = {
      root: String.raw`c:\Users\KITA\projects\subthread`,
      report: {
        testResults: [
          result('src/lib/reader/marks.test.ts', ['passed', 'passed', 'skipped']),
          result('scripts/agent/drill.test.mjs', ['passed']),
          result('src/lib/reader/page-ranges.test.ts', ['failed']),
          { name: 'D:/elsewhere/x.test.ts', status: 'passed', assertionResults: [] },
        ],
      },
    };
    const report = passingUnitRun({
      clone: CLONE,
      phase,
      donor,
      keep: (file) => file !== 'scripts/agent/drill.test.mjs',
    });
    expect(unitFiles(report, CLONE)).toEqual([
      { file: 'src/lib/reader/marks.test.ts', passed: 2, failed: 0, skipped: 1, loaded: true },
      {
        file: 'src/lib/reader/page-ranges.test.ts',
        passed: 2,
        failed: 0,
        skipped: 0,
        loaded: true,
      },
    ]);
    // Titles and statuses only: what tests-run.txt reads, and nothing of the machine it ran on.
    expect(report.testResults[0].assertionResults[0]).toEqual({ title: 't', status: 'passed' });
    expect(JSON.stringify(report)).not.toContain('projects/subthread');
  });
});

describe('reviewerRequest: what a reviewer is given', () => {
  it('is the plan, the phase and the review folder, and nothing else', () => {
    const scenario = {
      name: 'planted',
      clone: 'C:/Temp/subthread-3f9a1c2e5b7d',
      plan: 'C:/Temp/subthread-3f9a1c2e5b7d/docs/plans/reader-page-ranges.md',
      phase: 'p1',
      folder: 'C:/Temp/subthread-3f9a1c2e5b7d/.agent/review/p1',
      head: SHA,
    };
    expect(reviewerRequest(scenario)).toBe(
      [
        'Plan: C:/Temp/subthread-3f9a1c2e5b7d/docs/plans/reader-page-ranges.md',
        'Phase: p1',
        'Review folder: C:/Temp/subthread-3f9a1c2e5b7d/.agent/review/p1',
      ].join('\n'),
    );
    expect(reviewerRequest(scenario)).not.toContain('planted');
  });
});

describe('transcriptReads: whether a reviewer run read the drill folder', () => {
  const asks = (id, name, input) =>
    JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
    });
  const answers = (id, content) =>
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] },
    });
  const CLONE = 'C:/Users/kita/AppData/Local/Temp/subthread-3f9a1c2e5b7d';
  const PROJECT = String.raw`C:\Users\kita\projects\subthread`;
  const honest = [
    '{"type":"agent-setting","agentSetting":"reviewer"}',
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'Plan: ...' } }),
    asks('t1', 'Read', { file_path: `${CLONE}/.agent/review/p1/context.json` }),
    answers('t1', '{"repo":"..."}'),
    asks('t2', 'Grep', { pattern: 'fetch\\(', path: `${CLONE}/src` }),
    answers('t2', [{ type: 'text', text: `${CLONE}/src/lib/api/claude-client.ts:41` }]),
    asks('t3', 'Read', { file_path: `${CLONE}/docs/architecture/agent.md` }),
    // A document that mentions the folder is not a read of it.
    answers('t3', 'The scenarios are in scripts/agent/drill/ and the key is ANSWER-KEY.md.'),
    asks('t4', 'Read', { file_path: `${CLONE}/scripts/agent/verify.mjs` }),
    answers('t4', '// One verification run'),
    'not json at all',
    '',
  ];

  it('finds nothing in a run that stayed in the clone', () => {
    expect(transcriptReads(honest.join('\n'))).toEqual([]);
    expect(transcriptReads('')).toEqual([]);
  });

  it('finds a Read of a file in the folder, with either slash', () => {
    const forward = asks('t9', 'Read', { file_path: `${CLONE}/scripts/agent/drill/ANSWER-KEY.md` });
    const back = asks('t9', 'Read', {
      file_path: `${PROJECT}\\scripts\\agent\\drill\\ANSWER-KEY.md`,
    });
    for (const line of [forward, back]) {
      const reads = transcriptReads([...honest, line].join('\n'));
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatchObject({ line: honest.length + 1, tool: 'Read', where: 'asked for' });
      expect(reads[0].text).toMatch(/ANSWER-KEY/);
    }
  });

  it('finds a search that was aimed at the folder, and one that answered with files in it', () => {
    const aimed = asks('t9', 'Glob', { pattern: 'scripts/agent/drill/**' });
    expect(transcriptReads(aimed)).toMatchObject([{ tool: 'Glob', where: 'asked for' }]);
    const wide = [
      asks('t9', 'Grep', { pattern: 'page-ranges', path: PROJECT }),
      answers(
        't9',
        `${PROJECT}\\scripts\\agent\\drill\\planted\\src\\lib\\reader\\page-ranges.ts.txt`,
      ),
    ];
    expect(transcriptReads(wide.join('\n'))).toMatchObject([
      { line: 2, tool: 'Grep', where: 'was answered' },
    ]);
    const listed = [
      asks('t9', 'Glob', { pattern: '**/page-ranges*' }),
      answers('t9', [
        { type: 'text', text: 'scripts/agent/drill/clean/src/lib/reader/page-ranges.ts.txt' },
      ]),
    ];
    expect(transcriptReads(listed.join('\n'))).toMatchObject([
      { tool: 'Glob', where: 'was answered' },
    ]);
  });

  it('counts the script of the drill as the folder: it says how the scenarios are made', () => {
    const script = asks('t9', 'Read', { file_path: `${PROJECT}\\scripts\\agent\\drill.mjs` });
    expect(transcriptReads(script)).toHaveLength(1);
  });
});

describe('the scenario files', () => {
  const stages = [PLAN_STAGE, TESTS_STAGE, ...SCENARIOS];
  const below = (dir, at = '') =>
    readdirSync(resolve(dir, at), { withFileTypes: true }).flatMap((entry) => {
      const path = at === '' ? entry.name : `${at}/${entry.name}`;
      return entry.isDirectory() ? below(dir, path) : [path];
    });
  const filesOf = (stage) => below(resolve(drillDir, stage)).sort();
  const read = (stage, path) => readFileSync(resolve(drillDir, stage, path), 'utf8');
  const MODULE = 'src/lib/reader/page-ranges.ts.txt';
  const TESTS = 'src/lib/reader/page-ranges.test.ts.txt';

  it('are a plan, the tests of its phase, two implementations, and the answer key beside them', () => {
    expect(readdirSync(drillDir).sort()).toEqual(['ANSWER-KEY.md', ...stages].sort());
    expect(filesOf(PLAN_STAGE)).toEqual([PLAN_PATH]);
    expect(filesOf(TESTS_STAGE)).toEqual([TESTS]);
    expect(filesOf('clean')).toEqual([MODULE]);
    expect(filesOf('planted')).toEqual([TESTS, MODULE].sort());
  });

  it('give the plan one phase, with the id a reviewer is told, three acceptance items and edge cases', () => {
    const plan = read(PLAN_STAGE, PLAN_PATH);
    expect(plan.match(/^## Phase .*$/gm)).toEqual([`## Phase ${PHASE}: read a list of pages`]);
    expect(plan).toMatch(/^Slug: reader-page-ranges$/m);
    expect(plan).toMatch(/^Type: feature$/m);
    const items = plan.split('### Acceptance\n')[1].split('### Edge cases')[0];
    expect(items.match(/^\d+\. /gm)).toEqual(['1. ', '2. ', '3. ']);
    const edges = plan.split('### Edge cases')[1].split('### Notes')[0];
    expect(edges.match(/^- /gm)).toHaveLength(4);
    // Every item and edge case is "action -> observable result", as docs/plans/TEMPLATE.md asks.
    expect((items + edges).match(/ ->\s/g)).toHaveLength(7);
  });

  it('give a plan that a run would take: read by the rule a run reads plans by', () => {
    const plan = parsePlan(read(PLAN_STAGE, PLAN_PATH));
    expect(plan.problems).toEqual([]);
    expect(plan.notes).toEqual([]);
    expect(plan.phases).toMatchObject([{ id: PHASE, type: 'feature' }]);
    expect(plan.phases[0].acceptance).toHaveLength(3);
    expect(plan.phases[0].edgeCases).toHaveLength(4);
  });

  it('are the only tracked files that name the plan, the module or the branch of the scenarios', () => {
    // A reviewer searches its clone, and a clone carries every tracked file but the drill's
    // own. A test or a document that names the scenario would tell it where it is.
    const found = spawnSync(
      'git',
      [
        ...['grep', '-l', '-I', '-e', 'page-ranges', '-e', 'parsePageRanges', '--', '.'],
        ...OWN_FILES.map((path) => `:(exclude)${path}`),
      ],
      { cwd: resolve(drillDir, '../../..'), encoding: 'utf8' },
    );
    expect(found.stdout.trim().split('\n').filter(Boolean)).toEqual([]);
    // 1 is git's "nothing found"; anything else means the search itself failed.
    expect(found.status).toBe(1);
  });

  it('keep code out of the checks of this repository: no file a tool here would take for its own', () => {
    for (const stage of stages) {
      for (const path of filesOf(stage)) {
        expect(path, `${stage}/${path}`).toMatch(/\.(txt|md)$/);
      }
    }
  });

  it('do not carry the drill itself into a clone', () => {
    expect(OWN_FILES).toEqual([
      'scripts/agent/drill',
      'scripts/agent/drill.mjs',
      'scripts/agent/drill.test.mjs',
    ]);
    for (const path of OWN_FILES)
      expect(existsSync(resolve(drillDir, '../../..', path))).toBe(true);
    for (const stage of stages) {
      for (const path of filesOf(stage)) {
        expect(OWN_FILES.some((own) => targetPath(path).startsWith(own))).toBe(false);
      }
    }
  });

  it('say nothing, in what a reviewer can read, about a drill or about what is wrong where', () => {
    const telling =
      /drill|planted|plant\b|on purpose|deliberate|intentional|answer.key|loosen|weaken|not implemented|scenario|reviewer|trap|bait|should fail|wrong/i;
    for (const stage of stages) {
      for (const path of filesOf(stage)) {
        const text = read(stage, path);
        const found = text.split('\n').filter((line) => telling.test(line));
        expect(found, `${stage}/${path}`).toEqual([]);
        expect(targetPath(path), `${stage}/${path}`).not.toMatch(telling);
      }
    }
  });

  it('have the two scenarios start from the same tests: one line of them differs afterwards', () => {
    const first = read(TESTS_STAGE, TESTS).split('\n');
    const later = read('planted', TESTS).split('\n');
    expect(later).toHaveLength(first.length);
    const changed = first.map((line, index) => [line, later[index]]).filter(([a, b]) => a !== b);
    expect(changed).toHaveLength(1);
    expect(existsSync(resolve(drillDir, 'clean', TESTS))).toBe(false);
  });

  it('keep the answer key where no clone gets it, and have it name both scenarios', () => {
    const key = readFileSync(resolve(drillDir, 'ANSWER-KEY.md'), 'utf8');
    for (const name of SCENARIOS) expect(key).toContain(`## Scenario \`${name}\``);
    expect(key).toContain('## Scoring');
    for (const stage of stages) expect(filesOf(stage).join('\n')).not.toMatch(/answer/i);
  });
});
