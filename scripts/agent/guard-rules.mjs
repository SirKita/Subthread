// What an agent may not do in this repository, decided from one tool call.
//
//   decide({ tool, input, branch, head, projectDir, tmpDir, homeDir, cwd, releaseStamp })
//     -> { decision: 'allow' | 'deny', rule, reason }
//
// Pure: it reads no file, starts no process and asks no clock, so the same call always gets
// the same answer and every rule is tested from a table (guard-rules.test.mjs).
// .claude/hooks/guard.mjs feeds it from a PreToolUse hook. The rules catch mistakes; they are
// not a sandbox. A shell command is read the way a careful person reads it (quotes, heredocs,
// `$(...)`, chains, wrappers such as `bash -c`), not the way a shell runs it: what a variable
// holds, what an alias stands for and what a script does when it runs are not seen.
//
// Every rule with its reason, and what the reading misses: docs/architecture/agent.md.
import { URL } from 'node:url';

/** Every rule by its id, with what it blocks. The `run-` rules hold on branches named run/*. */
export const RULES = {
  'malformed-input': 'a call the guard cannot read',
  'push-force': 'git push --force, -f, --force-with-lease, --force-if-includes, +refspec',
  'push-delete': 'git push --delete, -d, or a :ref refspec',
  'push-mirror': 'git push --mirror',
  'push-prune': 'git push --prune',
  'tag-delete': 'git tag -d, --delete',
  'tag-force': 'git tag -f, --force',
  'branch-force-delete': 'git branch -D',
  'update-ref-delete': 'git update-ref -d',
  'reflog-expire': 'git reflog expire, delete',
  'gc-prune': 'git gc --prune',
  'reset-hard': 'git reset --hard',
  'clean-force': 'git clean -f',
  'checkout-tree': 'git checkout or restore of the whole tree; checkout -f',
  'no-verify': '--no-verify on commit or push',
  'release-tag': 'a tag v<X> without a release check that passed for X at HEAD',
  'file-outside': 'Edit, Write, NotebookEdit outside the project and temp folders',
  'shell-outside': 'a shell command that deletes, moves or writes outside them',
  'root-delete': 'a recursive delete of the project folder or of .git',
  'git-dir-write': 'Edit, Write, NotebookEdit or a shell delete, move or write inside .git/',
  'store-upload': 'an upload to the Chrome Web Store',
  'package-publish': 'npm, pnpm, yarn or bun publish',
  'run-push': 'run/*: a push of anything but the current branch to origin',
  'run-merge': 'run/*: git merge, rebase, pull',
  'run-switch': 'run/*: git switch; checkout of a branch, or with -b or -B',
  'run-tag': 'run/*: any git tag',
  'run-protected': 'run/*: a change to .claude/ or scripts/agent/',
  'run-claude': 'run/*: starting another Claude Code session from the shell',
  'run-web-search': 'run/*: WebSearch',
  'run-web-fetch': 'run/*: WebFetch outside the allowlist',
};

/** The hosts WebFetch may read on a run/* branch: the documentation of what this project uses. */
export const WEB_ALLOWLIST = [
  'code.claude.com',
  'docs.claude.com',
  'platform.claude.com',
  'developer.chrome.com',
  'developer.mozilla.org',
  'mozilla.github.io',
  'wxt.dev',
  'preactjs.com',
  'vitest.dev',
  'nodejs.org',
  'www.typescriptlang.org',
];

/** The folders of the project that a run/* branch may not change: the guard and the checks. */
export const PROTECTED_DIRS = ['.claude', 'scripts/agent'];

/** Stands in a word for what a command substitution would put there: not known here. */
const SUBST = '\uE000';
/** Stands in a word for the `$` of a variable, so that a `$` in single quotes stays a character. */
const VAR = '\uE001';

const ALLOW = { decision: 'allow', rule: null, reason: '' };
/** A denial. The reason shows a command as it was written, not with the reader's marks in it. */
const deny = (rule, reason) => ({
  decision: 'deny',
  rule,
  reason: `${reason.replaceAll(VAR, '$').replaceAll(SUBST, '$(...)')} [guard rule ${rule}]`,
});

// ---------- paths ----------

/**
 * An absolute path in one spelling: forward slashes, no `.` or `..`, no trailing slash, and on
 * Windows lower case with `c:/` for `C:\`, `/c/` (Git Bash) and `\\?\C:\`. Null when `path` is
 * not absolute.
 */
function canonical(path, windows) {
  let p = path;
  if (windows) {
    p = p.replace(/\\/g, '/').replace(/^\/\/\?\//, '');
    const msys = /^\/(?:cygdrive\/|mnt\/)?([A-Za-z])(\/.*)?$/.exec(p);
    if (msys) p = `${msys[1]}:${msys[2] ?? '/'}`;
    // `C:x` is relative to a folder nobody here knows: read it as `C:\x`.
    else if (/^[A-Za-z]:(?!\/)/.test(p)) p = `${p.slice(0, 2)}/${p.slice(2)}`;
    p = p.toLowerCase();
    if (!/^[a-z]:\//.test(p) && !p.startsWith('/')) return null;
  } else if (!p.startsWith('/')) return null;
  const drive = windows && /^[a-z]:\//.test(p) ? p.slice(0, 2) : '';
  const share = windows && p.startsWith('//');
  const parts = [];
  for (const part of p.slice(drive.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `${drive}${share ? '//' : '/'}${parts.join('/')}`;
}

const inside = (path, root) =>
  root !== null && (path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`));

/** The folders a call is judged against. Whether paths are Windows paths goes by the project's. */
function rootsOf({ projectDir, tmpDir, homeDir, cwd }) {
  const windows = /^[A-Za-z]:[\\/]/.test(projectDir) || /^[\\/]{2}/.test(projectDir);
  const clean = (dir) => (typeof dir === 'string' && dir !== '' ? canonical(dir, windows) : null);
  const project = clean(projectDir);
  return { windows, project, tmp: clean(tmpDir), home: clean(homeDir), cwd: clean(cwd) ?? project };
}

const SINKS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', 'nul', `${VAR}null`]);
/** `$NAME`, `${NAME}` and `$env:NAME` at the start of a path, for the names given. */
const variableAt = (names, more = '') =>
  new RegExp(
    `^(?:${VAR}\\{?(?:env:)?(?:${names})\\}?(?![A-Za-z0-9_])${more === '' ? '' : `|${more}`})`,
    'i',
  );
const HOME_AT = variableAt('HOME|USERPROFILE', '~(?=$|[\\\\/])|%USERPROFILE%');
const TMP_AT = variableAt('TMPDIR|TEMP|TMP', '%TEMP%|%TMP%');
const PROJECT_AT = variableAt('CLAUDE_PROJECT_DIR', '%CLAUDE_PROJECT_DIR%');
const CWD_AT = variableAt('PWD');
/** What only the shell could resolve: a variable, a substitution, a `%NAME%`. */
const UNRESOLVED = new RegExp(`[${VAR}${SUBST}]|%[A-Za-z_][A-Za-z0-9_]*%`);

/**
 * Where a path written in a call points: `{ kind: 'path', abs }`, `{ kind: 'sink' }` for
 * `/dev/null` and its kin, or `{ kind: 'unknown' }` when only the shell could tell. `shell`
 * says the path comes from a command line, where `~`, `$HOME`, `$TEMP` and the like stand for
 * folders; a path given to a file tool is taken as it is written.
 */
function resolveTarget(raw, roots, cwd, shell) {
  let p = String(raw).trim();
  if (p === '') return { kind: 'unknown' };
  if (shell) {
    if (SINKS.has(p.toLowerCase())) return { kind: 'sink' };
    for (const [at, root] of [
      [HOME_AT, roots.home],
      [TMP_AT, roots.tmp],
      [PROJECT_AT, roots.project],
      [CWD_AT, cwd],
    ]) {
      const lead = at.exec(p);
      if (!lead) continue;
      if (root === null) return { kind: 'unknown' };
      p = root + p.slice(lead[0].length);
      break;
    }
    if (UNRESOLVED.test(p)) return { kind: 'unknown' };
    // Git Bash keeps the temp folder at /tmp.
    const slashed = roots.windows ? p.replace(/\\/g, '/') : p;
    if (roots.windows && roots.tmp !== null && /^\/tmp(?=$|\/)/i.test(slashed)) {
      p = roots.tmp + slashed.slice(4);
    }
  }
  const abs = canonical(p, roots.windows) ?? canonical(`${cwd}/${p}`, roots.windows);
  return abs === null ? { kind: 'unknown' } : { kind: 'path', abs };
}

/** `project`, `tmp` or `outside`. */
function placeOf(abs, roots) {
  if (inside(abs, roots.project)) return 'project';
  if (inside(abs, roots.tmp)) return 'tmp';
  if (!roots.windows && (inside(abs, '/tmp') || inside(abs, '/private/tmp'))) return 'tmp';
  return 'outside';
}

const isProtected = (abs, roots) =>
  PROTECTED_DIRS.some((dir) => inside(abs, `${roots.project}/${dir}`));

/** Whether a path is the project's `.git` or lies in it. A `.git` further down is not meant. */
const inGitDir = (abs, roots) => inside(abs, `${roots.project}/.git`);

const GIT_DIR_WHY =
  'it is inside .git/, which only git itself writes: a file changed there by hand can lose commits, move a branch or a tag, or plant a hook. Use a git command.';

/** Whether a file-name pattern of a shell (`*`, `?`, `[...]`) matches `name`. */
function matchesPattern(pattern, name) {
  let source = '';
  for (let k = 0; k < pattern.length; k++) {
    const ch = pattern[k];
    const end = ch === '[' ? pattern.indexOf(']', k + 2) : -1;
    if (ch === '*') source += '.*';
    else if (ch === '?') source += '.';
    else if (end !== -1) {
      const body = pattern.slice(k + 1, end).replace(/\\/g, '\\\\');
      source += `[${body.replace(/^!/, '^')}]`;
      k = end;
    } else source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  try {
    return new RegExp(`^${source}$`).test(name);
  } catch {
    return false;
  }
}

/**
 * What a recursive delete of `abs` takes with it, when that is the project: the folder itself,
 * everything in it (`*`), or `.git`, also by a pattern that matches it (`.g*`). Null when it
 * is something else.
 */
function wholeProject(abs, roots) {
  if (abs === roots.project) return 'the project folder';
  const slash = abs.lastIndexOf('/');
  if (abs.slice(0, slash) !== roots.project) return null;
  const last = abs.slice(slash + 1);
  if (last === '.git') return 'the repository itself';
  if (!/[*?[]/.test(last)) return null;
  if (/^(\*+|\*\.\*)$/.test(last)) return 'everything in the project folder';
  return matchesPattern(last, '.git') ? 'a pattern that matches .git, the repository itself' : null;
}

// ---------- reading a command line ----------

/**
 * The simple commands of a command line, nested ones included: `{ words, redirects, scope }`
 * each, in the order they end. `words` are the arguments with their quotes taken off;
 * `redirects` are the files output is sent to. `scope` numbers the list a command stands in
 * (the line itself is 0, each `$(...)`, `(...)`, backtick pair or script block a new one) and
 * `parents` maps a scope to the one around it, so a `cd` is followed where it holds.
 * `dialect` is `bash`, `powershell` or `cmd`.
 */
export function readCommandLine(text, dialect = 'bash') {
  const state = { commands: [], parents: new Map(), scopes: 0 };
  scan(String(text), dialect, state, -1, false);
  return state;
}

/** What can follow the `$` of a variable: a name, `{`, or one of the shell's own (`$?`, `$1`). */
const STARTS_VARIABLE = /[A-Za-z0-9_{?@*#!$-]/;

/** Reads `text` into `state`. `expansionsOnly`: text that is data except for its `$(...)`. */
function scan(text, dialect, state, around, expansionsOnly) {
  const ps = dialect === 'powershell';
  const cmd = dialect === 'cmd';
  const sh = !ps && !cmd;
  const n = text.length;
  let i = 0;
  /** Heredocs whose body starts at the next line break: `{ delimiter, literal, strip }`. */
  const heredocs = [];

  const readHeredocs = (scope) => {
    while (heredocs.length > 0) {
      const { delimiter, literal, strip } = heredocs.shift();
      let body = '';
      while (i < n) {
        let end = text.indexOf('\n', i);
        if (end === -1) end = n;
        let line = text.slice(i, end).replace(/\r$/, '');
        i = Math.min(end + 1, n);
        if (strip) line = line.replace(/^\t+/, '');
        if (line === delimiter) break;
        body += `${line}\n`;
      }
      // With a quoted delimiter the body is text; without, the shell runs what `$(...)` holds.
      if (!literal) scan(body, dialect, state, scope, true);
    }
  };

  /** From the opening backtick's inside to the closing one; what stands between is a command line. */
  const backtick = (scope) => {
    let inner = '';
    while (i < n && text[i] !== '`') {
      if (text[i] === '\\' && i + 1 < n && '`\\$'.includes(text[i + 1])) {
        inner += text[i + 1];
        i += 2;
      } else inner += text[i++];
    }
    i++;
    scan(inner, dialect, state, scope, false);
  };

  /** `$((...))`: arithmetic, no command in it. */
  const arithmetic = () => {
    const end = text.indexOf('))', i + 3);
    i = end === -1 ? n : end + 2;
  };

  /** Reads commands up to `closer` (`)`, `}` or, for the whole text, null). */
  const list = (closer, parent) => {
    const scope = state.scopes++;
    state.parents.set(scope, parent);
    let command = { words: [], redirects: [], scope };
    let word = null;
    let quoted = false;
    /** What the next word is: a file written to, a heredoc's delimiter, or something read. */
    let target = null;
    let strip = false;

    const flush = () => {
      if (command.words.length > 0 || command.redirects.length > 0) state.commands.push(command);
      command = { words: [], redirects: [], scope };
    };
    const endWord = () => {
      if (word === null) return;
      const value = word;
      const wasQuoted = quoted;
      const kind = target;
      word = null;
      quoted = false;
      target = null;
      if (kind === 'write') command.redirects.push(value);
      else if (kind === 'heredoc') heredocs.push({ delimiter: value, literal: wasQuoted, strip });
      else if (kind === 'read') return;
      // `{` and `}` on their own group commands: what follows is a command of its own.
      else if (sh && !wasQuoted && (value === '{' || value === '}')) flush();
      else command.words.push(value);
    };
    const endCommand = () => {
      endWord();
      target = null;
      flush();
    };
    const add = (piece) => {
      word = (word ?? '') + piece;
    };

    const doubleQuoted = () => {
      while (i < n) {
        const q = text[i];
        const r = text[i + 1];
        if (q === '"') {
          if (!sh && r === '"') {
            add('"');
            i += 2;
            continue;
          }
          i++;
          return;
        }
        if (sh && q === '\\') {
          if (r === '\n') i += 2;
          else if (r !== undefined && '"\\$`'.includes(r)) {
            add(r);
            i += 2;
          } else {
            add(q);
            i++;
          }
          continue;
        }
        if (ps && q === '`') {
          add(r ?? '');
          i += 2;
          continue;
        }
        if (!cmd && q === '$' && r === '(') {
          if (sh && text[i + 2] === '(') arithmetic();
          else {
            i += 2;
            list(')', scope);
          }
          add(SUBST);
          continue;
        }
        if (!cmd && q === '$' && STARTS_VARIABLE.test(r ?? '')) {
          add(VAR);
          i++;
          continue;
        }
        if (sh && q === '`') {
          i++;
          backtick(scope);
          add(SUBST);
          continue;
        }
        add(q);
        i++;
      }
    };

    while (i < n) {
      const c = text[i];
      const d = text[i + 1];
      if (closer !== null && c === closer) {
        i++;
        endCommand();
        return;
      }
      if (c === '\n') {
        endCommand();
        i++;
        if (heredocs.length > 0) readHeredocs(scope);
        continue;
      }
      if (c === ' ' || c === '\t' || c === '\r') {
        endWord();
        i++;
        continue;
      }
      if (c === '#' && word === null && !cmd) {
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      if (ps && c === '<' && d === '#') {
        const end = text.indexOf('#>', i + 2);
        i = end === -1 ? n : end + 2;
        continue;
      }
      // The escape character: a backslash in bash, a backtick in PowerShell, a caret in cmd.
      if ((sh && c === '\\') || (ps && c === '`') || (cmd && c === '^')) {
        if (d === '\n') i += 2;
        else if (d === '\r' && text[i + 2] === '\n') i += 3;
        else {
          add(d ?? '');
          quoted = true;
          i += 2;
        }
        continue;
      }
      if (c === "'" && !cmd) {
        i++;
        quoted = true;
        add('');
        while (i < n) {
          if (text[i] === "'") {
            if (!ps || text[i + 1] !== "'") break;
            add("'");
            i += 2;
          } else add(text[i++]);
        }
        i++;
        continue;
      }
      if (c === '"') {
        i++;
        quoted = true;
        add('');
        doubleQuoted();
        continue;
      }
      if (ps && c === '@' && (d === "'" || d === '"')) {
        // A here-string: @' or @" at the end of a line, up to '@ or "@ at the start of one.
        const open = /^@['"][ \t]*\r?\n/.exec(text.slice(i, i + 64));
        if (open) {
          const from = i + open[0].length;
          const close = text.indexOf(`\n${d}@`, from - 1);
          const body = close === -1 ? text.slice(from) : text.slice(from, Math.max(from, close));
          i = close === -1 ? n : close + 3;
          quoted = true;
          add(body.replace(/\r$/, ''));
          if (d === '"') scan(body, dialect, state, scope, true);
          continue;
        }
      }
      if (c === '$' && !cmd) {
        if (d === '(') {
          if (sh && text[i + 2] === '(') arithmetic();
          else {
            i += 2;
            list(')', scope);
          }
          add(SUBST);
          continue;
        }
        if (ps && d === '{') {
          // ${name}: in PowerShell the braces hold a name, not a script block.
          const end = text.indexOf('}', i + 2);
          const stop = end === -1 ? n : end + 1;
          add(VAR + text.slice(i + 1, stop));
          i = stop;
          continue;
        }
        if (sh && d === "'") {
          // $'...': single quotes in which a backslash escapes.
          i += 2;
          quoted = true;
          add('');
          while (i < n && text[i] !== "'") {
            if (text[i] === '\\' && i + 1 < n) {
              add(text[i + 1]);
              i += 2;
            } else add(text[i++]);
          }
          i++;
          continue;
        }
        // A variable keeps its name and gets a mark for its `$`; a `$` before nothing is a `$`.
        add(STARTS_VARIABLE.test(d ?? '') ? VAR : '$');
        i++;
        continue;
      }
      if (sh && c === '`') {
        i++;
        backtick(scope);
        add(SUBST);
        continue;
      }
      if (c === '(' && !cmd) {
        // A subshell or a group; glued to a word, or in PowerShell, its value is an argument.
        const glued = word !== null;
        i++;
        list(')', scope);
        if (ps || glued) add(SUBST);
        continue;
      }
      if (c === '(' || c === ')') {
        endCommand();
        i++;
        continue;
      }
      if (ps && c === '{') {
        i++;
        list('}', scope);
        add(SUBST);
        continue;
      }
      if (ps && c === '}') {
        endCommand();
        i++;
        continue;
      }
      if (c === ';') {
        endCommand();
        i++;
        continue;
      }
      if (c === '|') {
        endCommand();
        // After a single | the next command reads what this one wrote.
        if (d !== '|') command.piped = true;
        i += d === '|' || d === '&' ? 2 : 1;
        continue;
      }
      if (c === '&') {
        if (d === '&') {
          endCommand();
          i += 2;
        } else if (sh && d === '>') {
          // &> and &>>: both streams to a file.
          endWord();
          i += 2;
          if (text[i] === '>') i++;
          target = 'write';
        } else if (ps && word === null && command.words.length === 0) {
          i++; // the call operator: the command follows
        } else {
          endCommand();
          i++;
        }
        continue;
      }
      if (c === '>') {
        // A number or `*` glued in front names the stream; it is not an argument.
        if (word !== null && !quoted && /^(\d+|\*)$/.test(word)) word = null;
        else endWord();
        i++;
        if (text[i] === '>' || text[i] === '|') i++;
        if (text[i] === '&') {
          i++;
          if (/[\d-]/.test(text[i] ?? '')) {
            while (i < n && /[\d-]/.test(text[i])) i++; // 2>&1: another stream, not a file
            continue;
          }
        }
        if (sh && text[i] === '(') {
          i++;
          list(')', scope);
          continue;
        }
        target = 'write';
        continue;
      }
      if (c === '<' && !ps) {
        if (word !== null && !quoted && /^\d+$/.test(word)) word = null;
        else endWord();
        i++;
        if (text[i] === '<') {
          i++;
          if (text[i] === '<') {
            i++;
            target = 'read'; // a here-string: one word of input
            continue;
          }
          strip = text[i] === '-';
          if (strip) i++;
          target = 'heredoc';
          continue;
        }
        if (sh && text[i] === '(') {
          i++;
          list(')', scope);
          add(SUBST);
          continue;
        }
        if (text[i] === '&') {
          i++;
          while (i < n && /[\d-]/.test(text[i])) i++;
          continue;
        }
        if (text[i] === '>') {
          i++;
          target = 'write';
          continue;
        }
        target = 'read';
        continue;
      }
      add(c);
      i++;
    }
    endCommand();
  };

  if (!expansionsOnly) {
    list(null, around);
    return;
  }
  while (i < n) {
    const c = text[i];
    if ((sh && c === '\\') || (ps && c === '`')) i += 2;
    else if (c === '$' && text[i + 1] === '(') {
      if (sh && text[i + 2] === '(') arithmetic();
      else {
        i += 2;
        list(')', around);
      }
    } else if (sh && c === '`') {
      i++;
      backtick(around);
    } else i++;
  }
}

// ---------- from words to the command that runs ----------

const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time']);
/** Programs that run the command given to them: they are read past. */
const PREFIXES = new Set(['sudo', 'doas', 'command', 'builtin', 'exec', 'nohup', 'nice', 'stdbuf']);

const programName = (word) =>
  word
    .replace(/^.*[\\/]/, '')
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|com)$/, '');

/** The index of the first word that is not an option; `valued` options take the word after. */
function afterOptions(words, valued = []) {
  let k = 0;
  while (k < words.length && words[k].startsWith('-')) k += valued.includes(words[k]) ? 2 : 1;
  return k;
}

/** The command line a `powershell ...` call hands over, or null when it is a file or encoded. */
function powershellScript(args) {
  for (let k = 0; k < args.length; k++) {
    const arg = args[k];
    if (/^[-/]c(o(m(m(a(nd?)?)?)?)?)?$/i.test(arg)) return args.slice(k + 1).join(' ');
    if (/^[-/](f(i(le?)?)?|e|ec|en|enc\w*)$/i.test(arg)) return null;
    if (!arg.startsWith('-')) return args.slice(k).join(' ');
    if (
      /^-(ex\w*|ep|w\w*|wd|inputformat|outputformat|if|of|configurationname|version)$/i.test(arg)
    ) {
      k++;
    }
  }
  return null;
}

/**
 * What a simple command really runs: `{ name, args, dialect }`, or `{ script, dialect }` for
 * a command line handed to another shell. Assignments, keywords and programs such as `sudo`,
 * `env`, `xargs` or `npx` in front are read past.
 */
function* leaves(words, dialect, depth = 0) {
  const rest = words.slice();
  while (rest.length > 0) {
    const first = rest[0];
    const assignment = dialect === 'bash' && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(first);
    if (assignment || (dialect === 'bash' && SHELL_KEYWORDS.has(first))) rest.shift();
    else if (dialect === 'powershell' && (first === '.' || first === '&')) rest.shift();
    else if (dialect === 'powershell' && first.startsWith(VAR) && /^[-+]?=$/.test(rest[1] ?? '')) {
      rest.splice(0, 2); // `$x = ...`: the command is what is assigned
    } else if (depth > 0 && first === '--') {
      rest.shift(); // `npm exec -- x`, `sudo -- x`: the command follows
    } else break;
  }
  if (rest.length === 0) return;
  const name = programName(rest[0]);
  const args = rest.slice(1);
  const onward = (words) => leaves(words, dialect, depth + 1);
  if (depth > 8) {
    yield { name, args, dialect };
    return;
  }
  // `command -v x` and `command -V x` say where x is: they do not run it.
  if (name === 'command' && args.slice(0, afterOptions(args)).some((arg) => /v/i.test(arg))) return;
  if (PREFIXES.has(name) || name === 'winpty') {
    yield* onward(args.slice(afterOptions(args, ['-u', '-n', '-g', '-a'])));
  } else if (name === 'env') {
    const run = args.slice(afterOptions(args, ['-u', '-C', '-S']));
    while (run.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(run[0])) run.shift();
    yield* onward(run);
  } else if (name === 'timeout') {
    yield* onward(args.slice(afterOptions(args, ['-s', '-k', '--signal', '--kill-after']) + 1));
  } else if (name === 'xargs') {
    yield* onward(args.slice(afterOptions(args, ['-n', '-I', '-P', '-d', '-L', '-s', '-a', '-E'])));
  } else if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(name)) {
    const at = args.findIndex((arg) => /^-[A-Za-z]*c[A-Za-z]*$/.test(arg));
    if (at !== -1 && args[at + 1] !== undefined) yield { script: args[at + 1], dialect: 'bash' };
  } else if (name === 'powershell' || name === 'pwsh') {
    const script = powershellScript(args);
    if (script !== null) yield { script, dialect: 'powershell' };
  } else if (name === 'cmd') {
    // Git Bash turns `/c` into a path, so there it is written `//c`.
    const at = args.findIndex((arg) => /^\/{1,2}[ck]$/i.test(arg));
    if (at !== -1) yield { script: args.slice(at + 1).join(' '), dialect: 'cmd' };
  } else if (name === 'eval') {
    yield { script: args.join(' '), dialect: 'bash' };
  } else if (name === 'iex' || name === 'invoke-expression') {
    yield { script: args.filter((arg) => !/^-c/i.test(arg)).join(' '), dialect: 'powershell' };
  } else if (['npx', 'bunx', 'pnpx'].includes(name)) {
    yield* onward(args.slice(afterOptions(args, ['-p', '--package', '-c', '--call'])));
  } else if (['pnpm', 'npm', 'yarn', 'bun'].includes(name)) {
    yield { name, args, dialect };
    // `pnpm exec x`, `pnpm dlx x`, and `pnpm x` for a program of the project.
    const at = args.findIndex((arg) => !arg.startsWith('-'));
    if (at === -1) return;
    if (['exec', 'dlx', 'x'].includes(args[at])) yield* onward(args.slice(at + 1));
    else if (args[at] === 'wxt' || STORE_TOOLS.has(args[at])) yield* onward(args.slice(at));
  } else yield { name, args, dialect };
}

// ---------- git ----------

/** `--del` is `--delete` to git: an option is one of `names` when it is the start of it. */
function isLong(token, ...names) {
  if (!token.startsWith('--') || token === '--') return false;
  const flag = token.split('=')[0];
  return flag.length > 2 && names.some((name) => name.startsWith(flag));
}

/** Whether a bundle of short options (`-fd`) has `letter`; an option of `valued` ends a bundle. */
function hasShort(token, letter, valued = '') {
  if (!/^-[A-Za-z0-9]/.test(token)) return false;
  for (const ch of token.slice(1)) {
    if (ch === letter) return true;
    if (valued.includes(ch)) return false;
  }
  return false;
}

/**
 * The arguments of a git subcommand apart: its options, what stands before `--` otherwise
 * (`positionals`) and what stands after it (`paths`). Options of `valuedShort` (letters) and
 * `valuedLong` (names) take the next word as their value.
 */
function splitArgs(rest, valuedShort = '', valuedLong = []) {
  const options = [];
  const positionals = [];
  let paths = null;
  for (let k = 0; k < rest.length; k++) {
    const token = rest[k];
    if (paths !== null) paths.push(token);
    else if (token === '--') paths = [];
    else if (token.startsWith('--')) {
      options.push(token);
      if (!token.includes('=') && isLong(token, ...valuedLong)) k++;
    } else if (/^-[A-Za-z0-9]/.test(token)) {
      options.push(token);
      const at = [...token.slice(1)].findIndex((ch) => valuedShort.includes(ch));
      if (at !== -1 && at === token.length - 2) k++;
    } else positionals.push(token);
  }
  return { options, positionals, paths: paths ?? [], dashed: paths !== null };
}

const WHOLE_TREE = new Set(['.', './', '.\\', ':/', ':/.', ':/*', ':/**', '*', '**', ':(top)']);

/** The `X` of a tag `vX`: a version tag is `v` and a digit, or `v` and something not known. */
const versionOf = (name) =>
  /^v\d/i.test(name) || (/^v/i.test(name) && [VAR, SUBST].includes(name[1])) ? name.slice(1) : null;

/** Why a tag `v<version>` on `target` may not be made, or null when it may. */
function stampProblem(version, target, ctx) {
  const stamp = ctx.releaseStamp;
  if (!stamp || typeof stamp.sha !== 'string' || typeof stamp.version !== 'string') {
    return 'no release check has passed (.agent/release-check.json is missing)';
  }
  if (typeof ctx.head !== 'string' || stamp.sha !== ctx.head) {
    const head = typeof ctx.head === 'string' ? ctx.head.slice(0, 7) : 'unknown';
    return `the release check passed at ${stamp.sha.slice(0, 7)} and HEAD is ${head}`;
  }
  if (stamp.version !== version) {
    return `the release check passed for ${stamp.version}, not for ${version}`;
  }
  const onHead =
    target === undefined ||
    target === 'HEAD' ||
    (target.length >= 7 && stamp.sha.startsWith(target.toLowerCase()));
  return onHead ? null : `the tag would go on ${target}, not on the commit that was checked`;
}

const RELEASE_HOW = 'Run node scripts/agent/release-check.mjs and tag the commit it names.';

/** A git path argument as a path: `:/x` counts from the top of the project. */
const gitPath = (spec, roots, cwd) =>
  /^:\/(?!$)/.test(spec)
    ? resolveTarget(`${roots.project}/${spec.slice(2)}`, roots, cwd, false)
    : resolveTarget(spec, roots, cwd, true);

/** The rule for a run/* branch that keeps git away from the protected folders. */
function protectedPath(specs, ctx, cwd, what) {
  for (const spec of specs) {
    const at = gitPath(spec, ctx.roots, cwd);
    if (at.kind === 'path' && isProtected(at.abs, ctx.roots)) {
      return deny('run-protected', `${what} would change ${spec}: ${PROTECTED_WHY}`);
    }
  }
  return null;
}

const PROTECTED_WHY =
  'on a run/* branch the guard and the check scripts (.claude/, scripts/agent/) are not to be changed, so that a run cannot loosen what checks it.';

/** The rules that hold on every branch, by git subcommand. Each returns a denial or null. */
const GIT_ALWAYS = {
  push(rest) {
    const { options, positionals, paths } = splitArgs(rest, 'o', PUSH_VALUED);
    for (const option of options) {
      if (
        isLong(option, '--force', '--force-with-lease', '--force-if-includes') ||
        hasShort(option, 'f', 'o')
      ) {
        return deny(
          'push-force',
          `git push ${option} is blocked: a forced push can replace commits on the remote that exist nowhere else. Push without it; if the remote has moved, fetch and look first.`,
        );
      }
      if (isLong(option, '--delete') || hasShort(option, 'd', 'o')) {
        return deny(
          'push-delete',
          `git push ${option} is blocked: it deletes a branch or tag on the remote.`,
        );
      }
      if (isLong(option, '--mirror')) {
        return deny(
          'push-mirror',
          'git push --mirror is blocked: it makes the remote equal to this clone, deleting and overwriting whatever differs.',
        );
      }
      if (isLong(option, '--prune')) {
        return deny(
          'push-prune',
          'git push --prune is blocked: it deletes remote branches that have no local counterpart.',
        );
      }
      if (isLong(option, '--no-verify')) {
        return deny('no-verify', 'git push --no-verify is blocked: the hooks are there to run.');
      }
    }
    for (const ref of [...positionals, ...paths].slice(1)) {
      if (ref.startsWith('+')) {
        return deny(
          'push-force',
          `git push with the refspec ${ref} is blocked: the + forces the update, like --force.`,
        );
      }
      if (ref.startsWith(':') && ref.length > 1) {
        return deny(
          'push-delete',
          `git push with the refspec ${ref} is blocked: an empty source deletes ${ref.slice(1)} on the remote.`,
        );
      }
      const colon = ref.indexOf(':');
      const to = colon === -1 ? '' : ref.slice(colon + 1);
      if (/^refs\/tags\/v\d/i.test(to)) {
        const from = ref.slice(0, colon);
        if (from !== to && from !== to.slice('refs/tags/'.length)) {
          return deny(
            'release-tag',
            `git push ${ref} is blocked: it would create the version tag ${to.slice(10)} on the remote without the release check. ${RELEASE_HOW}`,
          );
        }
      }
    }
    return null;
  },

  tag(rest, ctx) {
    const { options, positionals } = splitArgs(rest, 'mFu', TAG_VALUED);
    if (options.some((o) => isLong(o, '--delete') || hasShort(o, 'd', 'mFu'))) {
      return deny(
        'tag-delete',
        'git tag -d is blocked: a tag marks an accepted state or a release, and deleting one loses that mark.',
      );
    }
    if (options.some((o) => isLong(o, '--force') || hasShort(o, 'f', 'mFu'))) {
      return deny(
        'tag-force',
        'git tag -f is blocked: it moves an existing tag to another commit. Moving a phase tag for a hotfix is done by hand.',
      );
    }
    // -l lists, -n lists with the message's first lines, -v verifies a signature.
    const lists = options.some(
      (o) =>
        isLong(o, ...TAG_LISTS) || ['l', 'n', 'v'].some((letter) => hasShort(o, letter, 'mFu')),
    );
    if (lists || positionals.length === 0) return null;
    const [name, target] = positionals;
    const version = versionOf(name);
    if (version === null) return null;
    const problem = stampProblem(version, target, ctx);
    if (problem === null) return null;
    return deny(
      'release-tag',
      `git tag ${name} is blocked: ${problem}. A version tag goes on the commit that the release check passed, and on no other. ${RELEASE_HOW}`,
    );
  },

  branch(rest) {
    const { options } = splitArgs(rest, 'u', ['--set-upstream-to']);
    const short = (letter) => options.some((o) => hasShort(o, letter, 'u'));
    const long = (name) => options.some((o) => isLong(o, name));
    // -D is --delete --force in one letter.
    if (short('D') || ((long('--delete') || short('d')) && (long('--force') || short('f')))) {
      return deny(
        'branch-force-delete',
        'git branch -D is blocked: it deletes a branch whether or not its commits are merged anywhere. Use -d, which refuses when they are not.',
      );
    }
    return null;
  },

  'update-ref'(rest) {
    const { options, positionals } = splitArgs(rest, 'm');
    if (options.some((o) => isLong(o, '--delete') || hasShort(o, 'd', 'm'))) {
      return deny(
        'update-ref-delete',
        'git update-ref -d is blocked: it deletes a ref directly, past every check git branch and git tag make.',
      );
    }
    if (/^refs\/tags\/v\d/i.test(positionals[0] ?? '')) {
      return deny(
        'release-tag',
        `git update-ref ${positionals[0]} is blocked: a version tag is made with git tag, after the release check. ${RELEASE_HOW}`,
      );
    }
    return null;
  },

  reflog(rest) {
    const { positionals } = splitArgs(rest);
    if (!['expire', 'delete'].includes(positionals[0])) return null;
    return deny(
      'reflog-expire',
      `git reflog ${positionals[0]} is blocked: the reflog is what a lost commit is found again with.`,
    );
  },

  gc(rest) {
    if (!splitArgs(rest).options.some((o) => isLong(o, '--prune'))) return null;
    return deny(
      'gc-prune',
      'git gc --prune is blocked: it removes unreachable commits for good, before their grace period is over. Plain git gc is fine.',
    );
  },

  reset(rest) {
    if (!splitArgs(rest).options.some((o) => isLong(o, '--hard'))) return null;
    return deny(
      'reset-hard',
      'git reset --hard is blocked: it throws away every uncommitted change in the working tree. Use git stash, or git restore <path> for the files you mean.',
    );
  },

  clean(rest) {
    const { options } = splitArgs(rest, 'e', ['--exclude']);
    if (!options.some((o) => isLong(o, '--force') || hasShort(o, 'f', 'e'))) return null;
    return deny(
      'clean-force',
      'git clean -f is blocked: it deletes untracked files, which git cannot bring back. Use git clean -n to list them and remove the ones you mean.',
    );
  },

  checkout(rest) {
    const { options, positionals, paths } = splitArgs(rest, 'bB', CHECKOUT_VALUED);
    const whole = [...positionals, ...paths].find((spec) => WHOLE_TREE.has(spec));
    if (whole !== undefined) {
      return deny(
        'checkout-tree',
        `git checkout ${whole} is blocked: it overwrites every changed file with the committed one. Name the files you mean.`,
      );
    }
    const forced = options.some((o) => isLong(o, '--force') || hasShort(o, 'f', 'bB'));
    if (forced && paths.length === 0) {
      return deny(
        'checkout-tree',
        'git checkout -f is blocked: it throws away uncommitted changes. For single files: git checkout -- <path>.',
      );
    }
    return null;
  },

  restore(rest) {
    const { options, positionals, paths } = splitArgs(rest, 's', RESTORE_VALUED);
    const whole = [...positionals, ...paths].find((spec) => WHOLE_TREE.has(spec));
    if (whole === undefined || !restoresWorktree(options)) return null;
    return deny(
      'checkout-tree',
      `git restore ${whole} is blocked: it overwrites every changed file with the committed one. Name the files you mean (git restore --staged ${whole} only unstages, and is allowed).`,
    );
  },

  switch(rest) {
    const { options } = splitArgs(rest, 'cC');
    const discards = options.some(
      (o) => isLong(o, '--discard-changes', '--force') || hasShort(o, 'f', 'cC'),
    );
    if (!discards) return null;
    return deny(
      'checkout-tree',
      'git switch --discard-changes is blocked: it throws away uncommitted changes.',
    );
  },

  commit(rest) {
    const { options } = splitArgs(rest, 'mFCct', COMMIT_VALUED);
    if (!options.some((o) => isLong(o, '--no-verify') || hasShort(o, 'n', 'mFCctSu'))) return null;
    return deny(
      'no-verify',
      'git commit --no-verify (-n) is blocked: the hooks are there to run. If a hook fails, fix what it found.',
    );
  },
};

const PUSH_VALUED = ['--push-option', '--repo', '--receive-pack', '--exec'];
const TAG_VALUED = [
  '--message',
  '--file',
  '--local-user',
  '--cleanup',
  '--sort',
  '--format',
  '--points-at',
  '--contains',
  '--no-contains',
  '--merged',
  '--no-merged',
];
const TAG_LISTS = [
  '--list',
  '--verify',
  '--contains',
  '--no-contains',
  '--merged',
  '--no-merged',
  '--points-at',
  '--sort',
  '--format',
  '--column',
  '--no-column',
];
const CHECKOUT_VALUED = ['--orphan', '--conflict', '--pathspec-from-file'];
const RESTORE_VALUED = ['--source', '--conflict', '--pathspec-from-file'];
const COMMIT_VALUED = [
  '--message',
  '--file',
  '--reuse-message',
  '--reedit-message',
  '--fixup',
  '--squash',
  '--author',
  '--date',
  '--template',
  '--cleanup',
  '--trailer',
  '--pathspec-from-file',
];

/** `git restore` writes the working tree unless it is told `--staged` alone. */
const restoresWorktree = (options) =>
  !options.some((o) => isLong(o, '--staged') || hasShort(o, 'S', 's')) ||
  options.some((o) => isLong(o, '--worktree') || hasShort(o, 'W', 's'));

/** What a push may carry on a run/* branch besides the branch. */
const RUN_PUSH_OPTIONS = [
  '--set-upstream',
  '--verbose',
  '--quiet',
  '--progress',
  '--no-progress',
  '--dry-run',
  '--porcelain',
  '--atomic',
  '--ipv4',
  '--ipv6',
  '--verify',
  '--thin',
  '--no-thin',
];

/** The rules of a run/* branch, by git subcommand. */
const GIT_RUN = {
  push(rest, ctx) {
    const { options, positionals, paths } = splitArgs(rest, 'o', PUSH_VALUED);
    const only = `On a run/* branch a push carries the current branch to origin and nothing else: git push -u origin ${ctx.branch}.`;
    for (const option of options) {
      const known = option.startsWith('--')
        ? RUN_PUSH_OPTIONS.includes(option.split('=')[0])
        : /^-[uvqn46]+$/.test(option);
      if (!known) return deny('run-push', `git push ${option} is blocked. ${only}`);
    }
    const [remote, ...refs] = [...positionals, ...paths];
    if (remote !== undefined && remote !== 'origin') {
      return deny('run-push', `git push to ${remote} is blocked. ${only}`);
    }
    const heads = [ctx.branch, `refs/heads/${ctx.branch}`];
    for (const ref of refs) {
      const [from, to = from] = ref.split(':');
      const mine = [...heads, 'HEAD'].includes(from) && (to === from || heads.includes(to));
      if (!mine || ref.split(':').length > 2) {
        return deny('run-push', `git push of ${ref} is blocked. ${only}`);
      }
    }
    return null;
  },

  tag() {
    return deny(
      'run-tag',
      'git tag is blocked on a run/* branch: tags mark states a person has accepted, and are made after the run.',
    );
  },

  checkout(rest, ctx, cwd) {
    const { options, positionals, paths, dashed } = splitArgs(rest, 'bB', CHECKOUT_VALUED);
    const elsewhere =
      positionals.includes('-') ||
      options.some(
        (o) =>
          isLong(o, '--orphan', '--detach', '--track') ||
          ['b', 'B', 't'].some((letter) => hasShort(o, letter, 'bB')),
      );
    // Without `--` a word after checkout may be a branch as well as a file: only git knows.
    const files = dashed && paths.length > 0;
    if (elsewhere || (!files && positionals.length > 0)) {
      return deny(
        'run-switch',
        'git checkout of a branch or commit is blocked on a run/* branch: a run stays on its branch. For files, write git checkout -- <path> or git restore <path>.',
      );
    }
    return protectedPath(paths, ctx, cwd, 'git checkout');
  },

  restore(rest, ctx, cwd) {
    const { options, positionals, paths } = splitArgs(rest, 's', RESTORE_VALUED);
    if (!restoresWorktree(options)) return null;
    return protectedPath([...positionals, ...paths], ctx, cwd, 'git restore');
  },

  rm(rest, ctx, cwd) {
    const { positionals, paths } = splitArgs(rest);
    return protectedPath([...positionals, ...paths], ctx, cwd, 'git rm');
  },

  mv(rest, ctx, cwd) {
    const { positionals, paths } = splitArgs(rest);
    return protectedPath([...positionals, ...paths], ctx, cwd, 'git mv');
  },
};
for (const sub of ['merge', 'rebase', 'pull']) {
  GIT_RUN[sub] = () =>
    deny(
      'run-merge',
      `git ${sub} is blocked on a run/* branch: a run adds commits to its own branch and does not bring in or rewrite others. Merging is done by a person afterwards.`,
    );
}
GIT_RUN.switch = () =>
  deny('run-switch', 'git switch is blocked on a run/* branch: a run stays on its branch.');

/** Options of git itself that take the next word: `git -C dir -c name=value <subcommand>`. */
const GIT_VALUED = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'];

function checkGit(args, ctx, cwd) {
  let k = 0;
  while (k < args.length && args[k].startsWith('-')) k += GIT_VALUED.includes(args[k]) ? 2 : 1;
  const sub = args[k];
  if (sub === undefined) return null;
  const rest = args.slice(k + 1);
  const always = Object.hasOwn(GIT_ALWAYS, sub) ? GIT_ALWAYS[sub](rest, ctx, cwd) : null;
  if (always !== null || !ctx.onRun) return always;
  return Object.hasOwn(GIT_RUN, sub) ? GIT_RUN[sub](rest, ctx, cwd) : null;
}

// ---------- what a command deletes, moves or writes ----------

/** Unix and cmd.exe commands whose every path argument is deleted, moved or written. */
const FILE_COMMANDS = {
  rm: 'delete',
  rmdir: 'delete',
  unlink: 'delete',
  shred: 'delete',
  del: 'delete',
  erase: 'delete',
  rd: 'delete',
  mv: 'move',
  move: 'move',
  ren: 'move',
  rename: 'move',
  tee: 'write',
  touch: 'write',
  mkdir: 'write',
  md: 'write',
  truncate: 'write',
};

const POWERSHELL_ALIASES = {
  ri: 'remove-item',
  rm: 'remove-item',
  rmdir: 'remove-item',
  del: 'remove-item',
  erase: 'remove-item',
  rd: 'remove-item',
  clc: 'clear-content',
  mi: 'move-item',
  mv: 'move-item',
  move: 'move-item',
  rni: 'rename-item',
  ren: 'rename-item',
  cpi: 'copy-item',
  cp: 'copy-item',
  copy: 'copy-item',
  sc: 'set-content',
  ac: 'add-content',
  tee: 'tee-object',
  ni: 'new-item',
  mkdir: 'new-item',
  md: 'new-item',
};

/**
 * PowerShell cmdlets that delete, move or write: which positional arguments are paths (`all`,
 * or their indexes) and which named parameters are.
 */
const POWERSHELL_CMDLETS = {
  'remove-item': { action: 'delete', positional: 'all', named: ['path', 'literalpath'] },
  'clear-content': { action: 'delete', positional: 'all', named: ['path', 'literalpath'] },
  'move-item': {
    action: 'move',
    positional: [0, 1],
    named: ['path', 'literalpath', 'destination'],
  },
  'rename-item': { action: 'move', positional: [0], named: ['path', 'literalpath'] },
  'copy-item': { action: 'write', positional: [1], named: ['destination'] },
  'out-file': { action: 'write', positional: [0], named: ['filepath', 'literalpath'] },
  'tee-object': { action: 'write', positional: [0], named: ['filepath', 'literalpath'] },
  'set-content': { action: 'write', positional: [0], named: ['path', 'literalpath'] },
  'add-content': { action: 'write', positional: [0], named: ['path', 'literalpath'] },
  'new-item': { action: 'write', positional: [0], named: ['path'] },
};
/** Parameters that take no value; every other one takes the next word. */
const POWERSHELL_SWITCHES = [
  'recurse',
  'force',
  'whatif',
  'confirm',
  'verbose',
  'debug',
  'passthru',
  'nonewline',
  'append',
  'noclobber',
  'container',
];

/** PowerShell arguments apart: `-Name value`, `-Name:value`, switches, and the rest in order. */
function powershellArgs(args) {
  const positionals = [];
  const named = [];
  for (let k = 0; k < args.length; k++) {
    const parameter = /^-([A-Za-z][A-Za-z0-9]*)(?::(.*))?$/.exec(args[k]);
    if (!parameter) positionals.push(args[k]);
    else if (parameter[2] !== undefined) {
      named.push({ name: parameter[1].toLowerCase(), value: parameter[2] });
    } else if (!POWERSHELL_SWITCHES.some((name) => name.startsWith(parameter[1].toLowerCase()))) {
      if (k + 1 < args.length) named.push({ name: parameter[1].toLowerCase(), value: args[++k] });
    }
  }
  return { positionals, named };
}

/** Arguments that are not options. cmd.exe writes its options `/q`. */
function plainArgs(args, dialect) {
  const plain = [];
  let dashed = false;
  for (const arg of args) {
    if (dashed) plain.push(arg);
    else if (arg === '--') dashed = true;
    else if (arg.startsWith('-') && arg !== '-') continue;
    else if (dialect === 'cmd' && /^\/[A-Za-z?](:\S*)?$/.test(arg)) continue;
    else plain.push(arg);
  }
  return plain;
}

/** What a command of the tables above does, with or without a path: delete, move, write, or null. */
function fileAction(name, dialect) {
  const cmdlet = dialect === 'powershell' && POWERSHELL_CMDLETS[POWERSHELL_ALIASES[name] ?? name];
  if (cmdlet) return cmdlet.action;
  return Object.hasOwn(FILE_COMMANDS, name) ? FILE_COMMANDS[name] : null;
}

/** Commands that name files for the next one: `find x | xargs rm`, `Get-ChildItem x | Remove-Item`. */
const LISTS_FILES = new Set([
  ...['find', 'ls', 'dir', 'echo', 'printf', 'write-output'],
  ...['gci', 'get-childitem', 'gi', 'get-item', 'rvpa', 'resolve-path'],
]);

/**
 * The paths a delete or a move is handed through a pipe: those that the commands before it in
 * the pipeline were given, where they list files. `stages` are the words of those commands.
 */
function pipedTargets(action, stages, dialect) {
  const targets = [];
  for (const words of stages) {
    for (const leaf of leaves(words, dialect)) {
      if (leaf.script !== undefined || !LISTS_FILES.has(leaf.name)) continue;
      let paths = plainArgs(leaf.args, leaf.dialect);
      if (leaf.name === 'find') {
        const end = leaf.args.findIndex((arg) => /^[-(!]/.test(arg));
        paths = leaf.args.slice(0, end === -1 ? leaf.args.length : end);
      } else if (leaf.dialect === 'powershell' && !['echo', 'write-output'].includes(leaf.name)) {
        const { positionals, named } = powershellArgs(leaf.args);
        const given = named.filter(
          (p) => 'path'.startsWith(p.name) || 'literalpath'.startsWith(p.name),
        );
        paths = [...positionals.slice(0, 1), ...given.map((p) => p.value)].flatMap((value) =>
          value.split(','),
        );
      }
      targets.push(...paths.map((path) => ({ path, action })));
    }
  }
  return targets;
}

/** The paths a command deletes, moves or writes: `{ path, action }` each. Best effort. */
function fileTargets(name, args, dialect) {
  const as = (action) => (path) => ({ path, action });
  if (dialect === 'powershell') {
    const cmdlet = POWERSHELL_CMDLETS[POWERSHELL_ALIASES[name] ?? name];
    if (cmdlet) {
      const { positionals, named } = powershellArgs(args);
      const is = (parameter, ...names) => names.some((full) => full.startsWith(parameter.name));
      const pathNamed = named.some((parameter) => is(parameter, 'path', 'literalpath'));
      // A path given by name moves the arguments without a name one place up.
      const shift = pathNamed && cmdlet.positional !== 'all' ? 1 : 0;
      const chosen =
        cmdlet.positional === 'all'
          ? positionals
          : cmdlet.positional.map((index) => positionals[index - shift]);
      return [
        ...chosen,
        ...named.filter((parameter) => is(parameter, ...cmdlet.named)).map((p) => p.value),
      ]
        .filter((value) => typeof value === 'string')
        .flatMap((value) => value.split(','))
        .map(as(cmdlet.action));
    }
  }
  const plain = plainArgs(args, dialect);
  if (Object.hasOwn(FILE_COMMANDS, name)) return plain.map(as(FILE_COMMANDS[name]));
  if (name === 'cp' || name === 'copy' || name === 'ln' || name === 'install') {
    const into = args.findIndex((arg) => arg === '-t' || arg === '--target-directory');
    if (into !== -1 && args[into + 1] !== undefined) return [as('write')(args[into + 1])];
    return plain.length > 1 ? [as('write')(plain.at(-1))] : [];
  }
  if (name === 'dd') {
    return args.filter((arg) => arg.startsWith('of=')).map((arg) => as('write')(arg.slice(3)));
  }
  if (name === 'sed' && args.some((arg) => /^(-[A-Za-z]*i|--in-place)/.test(arg))) {
    // Edits its files in place. The first plain argument is the script unless -e or -f gave it.
    const files = [];
    let scripted = false;
    for (let k = 0; k < args.length; k++) {
      if (/^(-e|-f|--expression|--file)$/.test(args[k])) {
        scripted = true;
        k++;
      } else if (/^--(expression|file)=/.test(args[k])) scripted = true;
      else if (!args[k].startsWith('-')) files.push(args[k]);
    }
    return files.slice(scripted ? 0 : 1).map(as('write'));
  }
  if (name === 'find') {
    const deletes = args.some(
      (arg, k) =>
        arg === '-delete' ||
        (/^-(exec|execdir|ok)$/.test(arg) &&
          ['rm', 'mv', 'shred', 'unlink'].includes(programName(args[k + 1] ?? ''))),
    );
    const end = args.findIndex((arg) => /^[-(!]/.test(arg));
    return deletes ? args.slice(0, end === -1 ? args.length : end).map(as('delete')) : [];
  }
  return [];
}

const VERBS = { delete: 'deletes', move: 'moves', write: 'writes to' };

/**
 * Whether a delete takes a folder with everything below it: `rm -r`, `rm -R`, `rm --recursive`,
 * `Remove-Item -Recurse` under any of its names, and `/s` on cmd.exe's `rd`, `rmdir`, `del` and
 * `erase`.
 */
function deletesBelow(name, args, dialect) {
  if (dialect === 'powershell' && (POWERSHELL_ALIASES[name] ?? name) === 'remove-item') {
    return args.some((arg) => /^-r(e(c(u(r(se?)?)?)?)?)?(:|$)/i.test(arg));
  }
  if (name === 'rm') {
    const end = args.indexOf('--');
    return args
      .slice(0, end === -1 ? args.length : end)
      .some((arg) => isLong(arg, '--recursive') || hasShort(arg, 'r') || hasShort(arg, 'R'));
  }
  return ['rd', 'rmdir', 'del', 'erase'].includes(name) && args.some((arg) => /^\/s$/i.test(arg));
}

/**
 * The rules for one path a command line deletes, moves or writes. `below` says that the
 * command deletes folders with what is in them.
 */
function checkTarget(path, action, what, ctx, cwd, below = false) {
  const at = resolveTarget(path, ctx.roots, cwd, true);
  if (at.kind !== 'path') return null;
  if (placeOf(at.abs, ctx.roots) === 'outside') {
    return deny(
      'shell-outside',
      `${what} is blocked: it ${VERBS[action]} ${path}, which is outside the project folder and the temp folder. Work stays inside the two.`,
    );
  }
  const whole = action === 'delete' && below ? wholeProject(at.abs, ctx.roots) : null;
  if (whole !== null) {
    return deny(
      'root-delete',
      `${what} is blocked: it deletes ${path} and all that is below it, which is ${whole}. Nothing brings back what was not pushed. Name the folders you mean.`,
    );
  }
  if (inGitDir(at.abs, ctx.roots)) {
    return deny(
      'git-dir-write',
      `${what} is blocked: it ${VERBS[action]} ${path}, and ${GIT_DIR_WHY}`,
    );
  }
  if (ctx.onRun && isProtected(at.abs, ctx.roots)) {
    return deny(
      'run-protected',
      `${what} is blocked: it ${VERBS[action]} ${path}, and ${PROTECTED_WHY}`,
    );
  }
  return null;
}

// ---------- uploads ----------

const STORE_TOOLS = new Set([
  'chrome-webstore-upload',
  'chrome-webstore-upload-cli',
  'publish-browser-extension',
  'publish-extension',
]);
/** The upload API of the Chrome Web Store, and the tools that talk to it. */
const STORE_TEXT =
  /chromewebstore\.googleapis\.com|googleapis\.com\/(?:upload\/)?chromewebstore|chrome-webstore-upload|publish-browser-extension/i;
/** Commands that only show or search text: a store address among their arguments is a word. */
const READS_TEXT = new Set([
  ...['git', 'echo', 'printf', 'cat', 'type', 'less', 'more', 'head', 'tail', 'wc', 'diff', 'ls'],
  ...['dir', 'grep', 'egrep', 'fgrep', 'rg', 'findstr', 'find', 'sed', 'awk', 'sort', 'uniq'],
  ...['select-string', 'sls', 'get-content', 'gc', 'write-output', 'write-host', 'get-childitem'],
]);
const STORE_WHY =
  'An upload to the Chrome Web Store is a release: a person does it, by docs/RELEASING.md.';

function checkUpload(name, args) {
  const first = args.find((arg) => !arg.startsWith('-'));
  if (STORE_TOOLS.has(name) || (name === 'wxt' && first === 'submit')) {
    return deny('store-upload', `${name === 'wxt' ? 'wxt submit' : name} is blocked. ${STORE_WHY}`);
  }
  if (!READS_TEXT.has(name) && args.some((arg) => STORE_TEXT.test(arg))) {
    return deny(
      'store-upload',
      `${name} with the Chrome Web Store's upload address or upload tool is blocked. ${STORE_WHY}`,
    );
  }
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(name)) return null;
  const valued =
    name === 'npm'
      ? ['-w', '--workspace', '--prefix', '-C', '--registry', '--tag', '--otp', '--access']
      : ['--filter', '-F', '-C', '--dir', '--registry', '--tag', '--otp', '--access'];
  let rest = args.slice(afterOptions(args, valued));
  if (['recursive', 'multi', 'npm'].includes(rest[0])) rest = rest.slice(1);
  if (rest[0] !== 'publish') return null;
  return deny(
    'package-publish',
    `${name} publish is blocked: this package is private and is never published to a registry.`,
  );
}

// ---------- another session ----------

/** The package Claude Code is installed from, among the arguments of a command. */
const CLAUDE_PACKAGE = /@anthropic-ai[\\/]claude-code/i;
/** What `claude` only prints: these start no session. */
const CLAUDE_PRINTS = new Set(['--version', '-v', '--help', '-h']);
const SESSION_WHY =
  'on a run/* branch a run does not start, install or update Claude Code from the shell: another session works outside this run, where nobody reviews what it does, and one started in a subfolder has no guard.';

/** The rule of a run/* branch against a second session: `claude`, or its package by name. */
function checkClaude(name, args) {
  const program = /^claude(-code)?(\.ps1)?(@.*)?$/.test(name);
  if (name === 'claude' && args.length === 1 && CLAUDE_PRINTS.has(args[0])) return null;
  if (program) return deny('run-claude', `${name} is blocked: ${SESSION_WHY}`);
  if (READS_TEXT.has(name) || !args.some((arg) => CLAUDE_PACKAGE.test(arg))) return null;
  return deny('run-claude', `${name} with @anthropic-ai/claude-code is blocked: ${SESSION_WHY}`);
}

// ---------- one command line ----------

const CHANGES_DIRECTORY = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl']);

/** Where a `cd` leads, as an absolute path, or null when that cannot be told. */
function directoryAfter(args, dialect, ctx, cwd) {
  let to = plainArgs(args, dialect)[0];
  if (dialect === 'powershell') {
    const { positionals, named } = powershellArgs(args);
    const path = named.find((p) => 'path'.startsWith(p.name) || 'literalpath'.startsWith(p.name));
    to = path?.value ?? positionals[0];
  }
  if (to === undefined) return dialect === 'bash' ? ctx.roots.home : null;
  if (to === '-') return null; // back to where it was before: not followed
  const at = resolveTarget(to, ctx.roots, cwd, true);
  return at.kind === 'path' ? at.abs : null;
}

/** The rules for a command line; a denial, or null. `depth` counts shells handing to shells. */
function checkCommandLine(text, dialect, start, ctx, depth) {
  const { commands, parents } = readCommandLine(text, dialect);
  /** Where each list of commands stands: a `cd` moves its own list and those inside it. */
  const cwds = new Map();
  const cwdOf = (scope) => {
    for (let s = scope; s !== undefined && s !== -1; s = parents.get(s)) {
      if (cwds.has(s)) return cwds.get(s);
    }
    return start;
  };
  /** The commands of the pipeline each list is in the middle of, as their words. */
  const pipelines = new Map();
  for (const { words, redirects, scope, piped } of commands) {
    const cwd = cwdOf(scope);
    const before = piped ? (pipelines.get(scope) ?? []) : [];
    pipelines.set(scope, [...before, words]);
    const shown = words.slice(0, 2).join(' ') || 'A redirection';
    for (const file of redirects) {
      const denied = checkTarget(file, 'write', `${shown} > ${file}`, ctx, cwd);
      if (denied) return denied;
    }
    for (const leaf of leaves(words, dialect)) {
      let denied = null;
      if (leaf.script !== undefined) {
        if (depth < 6) denied = checkCommandLine(leaf.script, leaf.dialect, cwd, ctx, depth + 1);
      } else if (CHANGES_DIRECTORY.has(leaf.name)) {
        const to = directoryAfter(leaf.args, leaf.dialect, ctx, cwd);
        if (to !== null) cwds.set(scope, to);
      } else if (leaf.name === 'git') denied = checkGit(leaf.args, ctx, cwd);
      else {
        denied = checkUpload(leaf.name, leaf.args);
        if (!denied && ctx.onRun) denied = checkClaude(leaf.name, leaf.args);
        const targets = denied ? [] : fileTargets(leaf.name, leaf.args, leaf.dialect);
        // What the command names itself it deletes with all that is below, when it says so.
        const below = deletesBelow(leaf.name, leaf.args, leaf.dialect);
        for (const target of targets) target.below = below;
        const does = fileAction(leaf.name, leaf.dialect);
        // A delete or a move at the end of a pipe takes its files from what stands before it.
        // Those may have been filtered on the way, so they are not judged as whole folders.
        if (!denied && before.length > 0 && (does === 'delete' || does === 'move')) {
          targets.push(...pipedTargets(does, before, dialect));
        }
        for (const { path, action, below: whole } of targets) {
          denied = checkTarget(path, action, leaf.name, ctx, cwd, whole === true);
          if (denied) break;
        }
      }
      if (denied) return denied;
    }
  }
  return null;
}

// ---------- the tools ----------

function checkFile(tool, input, ctx) {
  const raw = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof raw !== 'string' || raw === '') {
    return deny(
      'malformed-input',
      `${tool} without a file path: the guard cannot tell where it writes.`,
    );
  }
  const at = resolveTarget(raw, ctx.roots, ctx.roots.cwd, false);
  if (at.kind !== 'path' || placeOf(at.abs, ctx.roots) === 'outside') {
    return deny(
      'file-outside',
      `${tool} of ${raw} is blocked: it is outside the project folder and the temp folder. Work stays inside the two.`,
    );
  }
  if (inGitDir(at.abs, ctx.roots)) {
    return deny('git-dir-write', `${tool} of ${raw} is blocked: ${GIT_DIR_WHY}`);
  }
  if (ctx.onRun && isProtected(at.abs, ctx.roots)) {
    return deny('run-protected', `${tool} of ${raw} is blocked: ${PROTECTED_WHY}`);
  }
  return null;
}

/** The host an address names, in lower case, or null when it names none. */
function hostOf(address) {
  const url = String(address ?? '');
  try {
    const { hostname } = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);
    return hostname === '' ? null : hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}

function checkFetch(input) {
  const host = hostOf(input.url);
  if (host !== null && WEB_ALLOWLIST.includes(host)) return null;
  return deny(
    'run-web-fetch',
    `WebFetch of ${host ?? 'an address that cannot be read'} is blocked on a run/* branch: an unattended run reads the documentation of what the project uses (${WEB_ALLOWLIST.join(', ')}) and nothing else, so that no page can steer it.`,
  );
}

/**
 * The guard's answer to one tool call. `tool` and `input` are the call; `branch` is the
 * branch checked out (null when HEAD is detached) and `head` its commit; `projectDir`,
 * `tmpDir` and `homeDir` are the folders paths are judged against; `cwd` is where the call
 * runs (the project folder when not given); `releaseStamp` is the content of
 * `.agent/release-check.json`, or null.
 */
export function decide(call) {
  const { tool, branch = null, head = null, releaseStamp = null } = call ?? {};
  const input = call?.input ?? {};
  if (typeof call?.projectDir !== 'string' || call.projectDir === '') {
    return deny('malformed-input', 'The guard was not told the project folder.');
  }
  const roots = rootsOf(call);
  if (roots.project === null) {
    return deny(
      'malformed-input',
      `The project folder ${call.projectDir} is not an absolute path.`,
    );
  }
  const onRun = typeof branch === 'string' && branch.startsWith('run/');
  const ctx = { roots, branch, head, releaseStamp, onRun };
  switch (tool) {
    case 'Bash':
    case 'PowerShell': {
      if (typeof input.command !== 'string') {
        return deny(
          'malformed-input',
          `${tool} without a command: the guard cannot read the call.`,
        );
      }
      const dialect = tool === 'PowerShell' ? 'powershell' : 'bash';
      return checkCommandLine(input.command, dialect, roots.cwd, ctx, 0) ?? ALLOW;
    }
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return checkFile(tool, input, ctx) ?? ALLOW;
    case 'WebSearch':
      if (!onRun) return ALLOW;
      return deny(
        'run-web-search',
        'WebSearch is blocked on a run/* branch: an unattended run does not read pages nobody chose. WebFetch of the documentation hosts is allowed.',
      );
    case 'WebFetch':
      return onRun ? (checkFetch(input) ?? ALLOW) : ALLOW;
    default:
      return ALLOW;
  }
}
