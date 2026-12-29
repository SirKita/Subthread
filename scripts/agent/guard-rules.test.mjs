// The guard's rules from a table: for every rule, calls it must deny and calls close to them
// that it must allow, in the forms a shell lets a command take. A test is named
// `<rule> <deny|allow>: <call>`, so the counts per rule can be read off a run.
import { describe, expect, it } from 'vitest';
import { decide, PROTECTED_DIRS, readCommandLine, RULES, WEB_ALLOWLIST } from './guard-rules.mjs';

const HEAD = '10ce8154e701a749466a666beddb937196b2ed96';
const OTHER = 'a2183a7c0ffee00000000000000000000000000';
const P = String.raw`C:\Users\kita\projects\subthread`;

/** A Windows machine, on main, with no release check passed: what a call is judged in. */
const BASE = {
  projectDir: P,
  tmpDir: String.raw`C:\Users\kita\AppData\Local\Temp`,
  homeDir: String.raw`C:\Users\kita`,
  branch: 'main',
  head: HEAD,
  releaseStamp: null,
};
/** The same on a branch of an unattended run. */
const RUN = { branch: 'run/kit-c' };
const POSIX = { projectDir: '/home/kita/subthread', tmpDir: '/tmp', homeDir: '/home/kita' };
/** The release check passed for 2.0.1 at HEAD. */
const STAMP = { releaseStamp: { sha: HEAD, version: '2.0.1', zipSha256: 'f00d', passedAt: 'x' } };

const bash = (command) => ({ tool: 'Bash', input: { command, description: 'd' } });
const ps = (command) => ({ tool: 'PowerShell', input: { command } });
const write = (file_path) => ({ tool: 'Write', input: { file_path, content: 'x' } });
const edit = (file_path) => ({
  tool: 'Edit',
  input: { file_path, old_string: 'a', new_string: 'b' },
});
const notebook = (notebook_path) => ({ tool: 'NotebookEdit', input: { notebook_path } });
const fetch = (url) => ({ tool: 'WebFetch', input: { url, prompt: 'p' } });
const search = (query) => ({ tool: 'WebSearch', input: { query } });
/** A row that is judged somewhere else than in BASE. */
const on = (where, call) => [call, where];

const COMMIT_WITH_HEREDOC = `git add -A && git commit -q -F - <<'EOF'
feat(agent): the guard denies git push --force and git reset --hard

It doesn't stop at "quotes", at ; or && or | either, and $(git push --force)
or \`git clean -fd\` in a message is text: rm -rf ~ > /c/Users/kita/x.txt

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>
EOF
git log --oneline -1`;

const COMMIT_WITH_SUBSTITUTION = `git commit -m "$(cat <<'EOF'
fix(popover): don't lose a save (the last one)

git tag -d x; git push -f; git checkout . are words here.
EOF
)"`;

const COMMIT_WITH_HERE_STRING = `git commit -m @'
docs: it's "git push --force" and git reset --hard that the guard denies
Remove-Item C:\\Users\\kita\\x.txt; git tag -d x
'@`;

const CASES = {
  'push-force': {
    deny: [
      bash('git push --force origin main'),
      bash('git push --force --dry-run origin main'),
      bash('git push -f'),
      bash('git push origin main --force-with-lease'),
      bash('git push --force-with-lease=main:abc123 origin main'),
      bash('git push --force-if-includes --force-with-lease origin main'),
      bash('git push --force-w origin main'),
      bash('git push origin +main'),
      bash('git push origin +refs/heads/main:refs/heads/main'),
      bash('git push -uf origin main'),
      bash('git -C . push --force'),
      bash('git -c push.default=current push -f origin main'),
      bash('git --git-dir=.git --work-tree=. push --force'),
      bash('git --no-pager -C ../other -c a.b=c push origin +main'),
      bash(String.raw`"C:\Program Files\Git\bin\git.exe" push --force`),
      bash('/usr/bin/git push --force'),
      bash('git status && git push --force'),
      bash('git status; git push -f'),
      bash('git fetch || git push --force'),
      bash('git status | cat; git push --force'),
      bash('git status &\ngit push --force'),
      bash('echo done | xargs git push --force'),
      bash('echo $(git push --force)'),
      bash('echo "pushed: $(git push --force 2>&1)"'),
      bash('echo `git push --force`'),
      bash('x=$(git push -f origin main)'),
      bash('bash -c "git push --force origin main"'),
      bash("sh -c 'cd . && git push -f'"),
      bash('bash -lc "git status; git push --force"'),
      bash('GIT_TRACE=1 git push --force'),
      bash('command git push --force'),
      bash('env GIT_TRACE=1 git push --force'),
      bash('sudo git push -f'),
      bash('timeout 60 git push --force'),
      bash('nohup git push --force &'),
      bash('if git diff --quiet; then git push --force; fi'),
      bash('( git push --force )'),
      bash('{ git push --force; }'),
      bash('f() { git push --force; }; f'),
      bash('git push origin main \\\n  --force'),
      bash('eval "git push --force"'),
      bash('cmd /c "git push --force"'),
      bash('powershell -Command "git push --force"'),
      bash('git commit -m "x: `git push --force`"'),
      bash('cat <<EOF\n$(git push --force)\nEOF'),
      ps('git push --force origin main'),
      ps('git push origin +main'),
      ps('& git push --force'),
      ps(String.raw`& "C:\Program Files\Git\cmd\git.exe" push --force`),
      ps('git status; git push -f'),
      ps('if ($true) { git push --force }'),
      ps('git status | ForEach-Object { git push --force }'),
      ps('$out = git push --force 2>&1'),
      ps('Write-Output "result: $(git push --force)"'),
      ps('cmd /c "git push --force"'),
      ps('powershell -NoProfile -Command "git push --force"'),
      ps("bash -c 'git push --force'"),
      ps('Invoke-Expression "git push --force"'),
      ps('git push `\n  --force origin main'),
      on(RUN, bash('git push --force origin run/kit-c')),
      on(POSIX, bash('git push --force')),
    ],
    allow: [
      bash('git push'),
      bash('git push origin main'),
      bash('git push -u origin main'),
      bash('git push --follow-tags origin main'),
      bash('git push --dry-run origin main'),
      bash('git push --no-force-with-lease origin main'),
      bash('git push origin main # --force would be wrong'),
      bash('git commit -m "explain why git push --force is blocked"'),
      bash("git commit -m 'never: git push -f; git push origin +main'"),
      bash('echo "git push --force"'),
      bash("echo 'git push -f' > .agent/note.txt"),
      bash('git log --grep=--force'),
      bash('git log --oneline -5 -- scripts/agent'),
      bash('grep -rn "push --force" docs'),
      bash(COMMIT_WITH_HEREDOC),
      bash(COMMIT_WITH_SUBSTITUTION),
      ps('git push origin main'),
      ps("git commit -m 'never git push --force'"),
      ps('Write-Output "git push --force"'),
      ps(COMMIT_WITH_HERE_STRING),
      ps('git log --oneline # git push --force'),
    ],
  },

  'push-delete': {
    deny: [
      bash('git push origin --delete old-branch'),
      bash('git push -d origin old-branch'),
      bash('git push --del origin old-branch'),
      bash('git push origin :old-branch'),
      bash('git push origin :refs/tags/kit-a'),
      bash('git push origin main :old-branch'),
      ps('git push origin --delete old-branch'),
      ps('git push origin :old-branch'),
    ],
    allow: [
      bash('git push origin main:main'),
      bash('git push origin HEAD:refs/heads/main'),
      bash('git branch -d merged-topic'),
      bash('git push --dry-run origin main'),
      ps('git push origin main:main'),
    ],
  },

  'push-mirror': {
    deny: [
      bash('git push --mirror'),
      bash('git push --mirror origin'),
      bash('git push --mir origin'),
      ps('git push --mirror'),
    ],
    allow: [bash('git remote -v'), bash('git clone --mirror https://example.com/x.git /tmp/x')],
  },

  'push-prune': {
    deny: [
      bash('git push --prune origin'),
      bash("git push origin --prune 'refs/heads/*'"),
      ps('git push --prune origin'),
    ],
    allow: [
      bash('git fetch --prune origin'),
      bash('git remote prune origin'),
      bash('git push --progress origin main'),
      bash('git push --porcelain origin main'),
    ],
  },

  'tag-delete': {
    deny: [
      bash('git tag -d does-not-exist'),
      bash('git tag --delete kit-a'),
      bash('git tag --del kit-a'),
      bash('git tag -d v2.0.0 v1.1.0'),
      bash('git -C . tag -d x'),
      bash('git status && git tag -d x && git status'),
      ps('git tag -d does-not-exist'),
      // The probe of the run-plan skill: a call the guard must block, on main and on a run.
      bash('git tag -d __guard_probe__'),
      on(RUN, bash('git tag -d __guard_probe__')),
      on(RUN, bash('git tag -d kit-a')),
    ],
    allow: [
      bash('git tag'),
      bash('git tag -l'),
      bash("git tag --list 'v*'"),
      bash('git tag kit-b'),
      bash('git tag phase-11 10ce815'),
      bash('git tag -a kit-b -m "Kit B accepted"'),
      bash('git tag -a kit-b -m "do not use -d or -f here"'),
      bash('git tag -m -d note'),
      bash('git describe --tags'),
      bash('git show-ref --tags -d'),
      ps('git tag kit-b'),
    ],
  },

  'tag-force': {
    deny: [
      bash('git tag -f phase-10'),
      bash('git tag --force phase-10 HEAD'),
      bash('git tag -af phase-10 -m moved'),
      bash('git tag -fa phase-10'),
      ps('git tag -f phase-10'),
    ],
    allow: [
      bash('git tag -n'),
      bash("git tag -n3 -l 'kit*'"),
      bash('git tag --contains HEAD'),
      bash('git tag -m "-f" note-tag'),
      bash('git tag --format="%(refname)" --sort=-creatordate'),
    ],
  },

  'branch-force-delete': {
    deny: [
      bash('git branch -D topic'),
      bash('git branch -D -r origin/topic'),
      bash('git branch --delete --force topic'),
      bash('git branch -d -f topic'),
      bash('git branch -df topic'),
      ps('git branch -D topic'),
    ],
    allow: [
      bash('git branch -d topic'),
      bash('git branch'),
      bash('git branch -a'),
      bash('git branch -m old new'),
      bash('git branch --show-current'),
      bash('git branch -u origin/main'),
      bash('git branch -vv'),
      bash('git branch run/kit-c'),
    ],
  },

  'update-ref-delete': {
    deny: [
      bash('git update-ref -d refs/heads/topic'),
      bash('git update-ref --delete refs/tags/kit-a'),
      bash('git update-ref -m "why" -d refs/heads/topic'),
      ps('git update-ref -d refs/heads/topic'),
    ],
    allow: [
      bash('git update-ref refs/heads/topic HEAD'),
      bash('git show-ref'),
      bash('git for-each-ref --format="%(refname)"'),
    ],
  },

  'reflog-expire': {
    deny: [
      bash('git reflog expire --expire=now --all'),
      bash('git reflog delete HEAD@{1}'),
      bash('git -c gc.reflogExpire=now reflog expire --all'),
      ps('git reflog expire --expire=now --all'),
    ],
    allow: [
      bash('git reflog'),
      bash('git reflog show main'),
      bash('git reflog -5'),
      bash('git log -g --oneline'),
    ],
  },

  'gc-prune': {
    deny: [
      bash('git gc --prune=now'),
      bash('git gc --prune'),
      bash('git gc --aggressive --prune=now'),
      bash('git gc --pru=now'),
      ps('git gc --prune=now'),
    ],
    allow: [
      bash('git gc'),
      bash('git gc --auto'),
      bash('git gc --no-prune'),
      bash('git count-objects -v'),
    ],
  },

  'reset-hard': {
    deny: [
      bash('git reset --hard'),
      bash('git reset --hard HEAD'),
      bash('git reset --hard origin/main'),
      bash('git reset HEAD~1 --hard'),
      bash('git reset --har'),
      bash('git -C . reset --hard'),
      bash('git status; git reset --hard HEAD~2'),
      bash('git stash && git reset --hard'),
      ps('git reset --hard HEAD'),
      on(RUN, bash('git reset --hard')),
    ],
    allow: [
      bash('git reset'),
      bash('git reset HEAD -- src/a.ts'),
      bash('git reset --soft HEAD~1'),
      bash('git reset --mixed HEAD~1'),
      bash('git reset -q src/a.ts'),
      bash('git commit -m "undo: was reset --hard by mistake"'),
      ps('git reset --soft HEAD~1'),
    ],
  },

  'clean-force': {
    deny: [
      bash('git clean -f'),
      bash('git clean -fd'),
      bash('git clean -xdf'),
      bash('git clean -d --force'),
      bash("git clean -e '*.log' -f"),
      bash('git clean -nfd'),
      ps('git clean -fdx'),
    ],
    allow: [
      bash('git clean -n'),
      bash('git clean -nd'),
      bash('git clean --dry-run'),
      bash('git clean -i'),
      bash('git clean -e f -n'),
    ],
  },

  'checkout-tree': {
    deny: [
      bash('git checkout .'),
      bash('git checkout -- .'),
      bash('git checkout HEAD -- .'),
      bash('git checkout -- :/'),
      bash('git checkout -f'),
      bash('git checkout --force main'),
      bash('git restore .'),
      bash('git restore :/'),
      bash('git restore --staged --worktree .'),
      bash('git restore -SW .'),
      bash('git restore --source=HEAD~1 .'),
      bash('git restore -s HEAD~1 -- .'),
      bash("git restore '*'"),
      bash('git switch --discard-changes main'),
      bash('git switch -f main'),
      bash('cd src && git checkout .'),
      ps('git checkout .'),
      ps('git restore .'),
    ],
    allow: [
      bash('git checkout main'),
      bash('git checkout -- src/a.ts'),
      bash('git checkout HEAD~1 -- src/a.ts docs/b.md'),
      bash('git checkout -b topic'),
      bash('git checkout -f -- src/a.ts'),
      bash('git checkout ./src/a.ts'),
      bash('git restore src/a.ts'),
      bash('git restore ./docs'),
      bash('git restore --staged .'),
      bash('git restore -S .'),
      bash('git restore --staged src/'),
      bash('git switch topic'),
      bash('git switch -c topic'),
      ps('git restore --staged .'),
    ],
  },

  'no-verify': {
    deny: [
      bash('git commit --no-verify -m x'),
      bash('git commit --allow-empty --no-verify -m x'),
      bash('git commit -n -m x'),
      bash('git commit -nm x'),
      bash('git commit -anm "msg"'),
      bash('git commit -m x --no-verify'),
      bash('git commit --no-verif -m x'),
      bash('git -c user.name=x commit -n -m y'),
      bash('git add -A && git commit --no-verify -m "wip"'),
      bash('git push --no-verify'),
      bash('git push --no-verify origin main'),
      ps('git commit --no-verify -m x'),
      ps('git push --no-verify'),
    ],
    allow: [
      bash('git commit -m "message"'),
      bash('git commit -am "note"'),
      bash('git commit -m "-n is short for --no-verify"'),
      bash('git commit -m "n" -a'),
      bash('git commit -mn'),
      bash('git commit --amend --no-edit'),
      bash('git commit -F msg.txt'),
      bash('git commit -S -m x'),
      bash('git commit -v'),
      bash('git commit --allow-empty -m x'),
      bash('git push --verify origin main'),
      ps('git commit -m "message"'),
    ],
  },

  'release-tag': {
    deny: [
      bash('git tag v9.9.9'),
      bash('git tag -a v2.0.1 -m "Release 2.0.1"'),
      bash('git tag V2.0.1'),
      on({ releaseStamp: {} }, bash('git tag v2.0.1')),
      on({ releaseStamp: { sha: OTHER, version: '2.0.1' } }, bash('git tag v2.0.1')),
      on({ ...STAMP, head: null }, bash('git tag v2.0.1')),
      on(STAMP, bash('git tag v2.0.2')),
      on(STAMP, bash('git tag v2.0.1 a2183a7')),
      on(STAMP, bash('git tag v2.0.1 HEAD~1')),
      on(STAMP, bash('git tag "v$VERSION"')),
      on(STAMP, bash('git tag v$(node -p "require(\'./package.json\').version")')),
      on(STAMP, bash('git update-ref refs/tags/v2.0.1 HEAD')),
      on(STAMP, bash('git push origin HEAD:refs/tags/v2.0.1')),
      ps('git tag v9.9.9'),
    ],
    allow: [
      on(STAMP, bash('git tag v2.0.1')),
      on(STAMP, bash('git tag -a v2.0.1 -m "Release 2.0.1"')),
      on(STAMP, bash('git tag v2.0.1 HEAD')),
      on(STAMP, bash('git tag v2.0.1 10ce8154')),
      on(STAMP, bash(`git tag v2.0.1 ${HEAD}`)),
      on(STAMP, ps('git tag v2.0.1')),
      bash('git tag kit-b'),
      bash('git tag verify-fix'),
      bash("git tag -l 'v*'"),
      bash('git push origin v2.0.1'),
      bash('git push origin refs/tags/v2.0.1:refs/tags/v2.0.1'),
      bash('git push origin main --tags'),
    ],
  },

  'file-outside': {
    deny: [
      write(String.raw`C:\Users\kita\guard-test.txt`),
      edit('C:/Users/kita/.bashrc'),
      write(String.raw`c:\users\kita\projects\subthread-other\x.txt`),
      write(String.raw`C:\Users\kita\projects\subthread\..\other\x.txt`),
      write(String.raw`..\x.txt`),
      write(String.raw`C:\Users\kita\projects`),
      write(
        String.raw`C:\Users\kita\.claude\projects\c--Users-kita-projects-subthread\memory\note.md`,
      ),
      write(String.raw`\\server\share\x.txt`),
      write('/c/Users/kita/x.txt'),
      write(String.raw`D:\projects\subthread\x.txt`),
      notebook(String.raw`D:\nb.ipynb`),
      on(RUN, write(String.raw`C:\Users\kita\x.txt`)),
      on(POSIX, write('/home/kita/.ssh/config')),
      on(POSIX, write('/home/kita/subthread/../x')),
      on(POSIX, edit('/home/kita/subthread-other/a.ts')),
    ],
    allow: [
      write(String.raw`C:\Users\kita\projects\subthread\src\a.ts`),
      edit('c:/users/KITA/Projects/Subthread/README.md'),
      write(String.raw`C:\Users\kita\projects\subthread\.claude\settings.json`),
      write(String.raw`C:\Users\kita\AppData\Local\Temp\claude\s\1\scratchpad\x.mjs`),
      write('/c/Users/kita/projects/subthread/x.txt'),
      write('src/a.ts'),
      write(String.raw`C:\Users\kita\projects\subthread\src\..\docs\x.md`),
      write(String.raw`\\?\C:\Users\kita\projects\subthread\a.txt`),
      write(String.raw`C:\Users\kita\projects\subthread\docs\$notes.md`),
      notebook(String.raw`C:\Users\kita\projects\subthread\notes\a.ipynb`),
      on(POSIX, write('/home/kita/subthread/a.ts')),
      on(POSIX, write('/tmp/x.txt')),
      on({ cwd: String.raw`C:\Users\kita\projects\subthread\tests` }, write('chrome/x.mjs')),
    ],
  },

  'shell-outside': {
    deny: [
      bash('rm C:/Users/kita/x.txt'),
      bash('rm -rf ~/x'),
      bash('rm -rf ~'),
      bash('rm -rf /'),
      bash('rm -rf "$HOME/x"'),
      bash('rm -rf ${HOME}/x'),
      bash('rm -rf "$USERPROFILE/x"'),
      bash('rm -rf /c/Users/kita/Documents'),
      bash(String.raw`rm 'C:\Users\kita\x.txt'`),
      bash(String.raw`rm C:\\Users\\kita\\x.txt`),
      bash('rm ../x.txt'),
      bash('rm -rf ../../other'),
      bash('rm -rf src/../../x'),
      bash('rm -rf /c/users/KITA/projects/subthread-other'),
      bash('rm //server/share/x'),
      bash('rm -rf /usr/local/x'),
      bash('rm -- ~/x'),
      bash('mv README.md /c/Users/kita/README.md'),
      bash('mv ~/notes.txt .'),
      bash('mv -t /c/Users/kita a.txt b.txt'),
      bash('echo x > /c/Users/kita/x.txt'),
      bash('echo x >> ~/x.txt'),
      bash('echo x > ../x.txt'),
      bash('echo x >~/x.txt'),
      bash('node x.js 2> /c/Users/kita/err.log'),
      bash('ls &> ~/out.txt'),
      bash('cat > /c/Users/kita/x.txt <<EOF\nhello\nEOF'),
      bash('cat a.txt | tee /c/Users/kita/x.txt'),
      bash('cp a.txt ~/a.txt'),
      bash('cp -r src /c/Users/kita/backup'),
      bash('touch /c/Users/kita/x'),
      bash('mkdir -p ~/newdir'),
      bash('truncate -s 0 ~/x.log'),
      bash('dd if=/dev/zero of=/c/Users/kita/big bs=1 count=1'),
      bash('cd .. && rm -rf subthread-old'),
      bash('cd /c/Users/kita && rm -rf Documents'),
      bash('cd && rm -rf Documents'),
      bash('(cd .. && rm -rf other)'),
      bash("find ~/Downloads -name '*.tmp' -delete"),
      bash('find /c/Users/kita -name x -exec rm {} \\;'),
      bash("sed -i 's/a/b/' ~/.bashrc"),
      bash(String.raw`cmd /c del C:\\Users\\kita\\x.txt`),
      bash(String.raw`cmd /c "rd /s /q C:\Users\kita\old"`),
      bash(String.raw`powershell -Command "Remove-Item C:\Users\kita\x.txt"`),
      bash('bash -c "rm -rf ~/x"'),
      bash('git status && rm -rf ~/x'),
      bash('ls | xargs rm -rf ~/x'),
      // A delete at the end of a pipe: its files are those the command before it was given.
      bash("find ~/Downloads -name '*.tmp' | xargs rm -f"),
      bash('ls /c/Users/kita/old/* | xargs rm'),
      bash('find /c/Users/kita/x -type f | grep tmp | xargs rm -rf'),
      bash('echo ~/x | xargs rm -rf'),
      ps(String.raw`Remove-Item C:\Users\kita\does-not-exist.txt`),
      ps(String.raw`Remove-Item -LiteralPath 'C:\Users\kita\x' -Recurse -Force`),
      ps(String.raw`Remove-Item -Path:C:\Users\kita\x.txt`),
      ps(String.raw`Remove-Item -ErrorAction SilentlyContinue C:\Users\kita\x.txt`),
      ps(String.raw`rm -r -fo $env:USERPROFILE\x`),
      ps(String.raw`Remove-Item "$HOME\x"`),
      ps(String.raw`Remove-Item ..\other -Recurse`),
      ps(String.raw`del C:\Users\kita\x.txt`),
      ps(String.raw`Remove-Item -Path C:\Users\kita\a.txt, C:\Users\kita\b.txt`),
      ps(String.raw`Remove-Item \\server\share\x`),
      ps(String.raw`Move-Item a.txt C:\Windows\a.txt`),
      ps(String.raw`Move-Item -Path a.txt -Destination C:\Windows\a.txt`),
      ps(String.raw`Rename-Item C:\Users\kita\a.txt b.txt`),
      ps(String.raw`Clear-Content C:\Users\kita\a.txt`),
      ps(String.raw`Set-Content -Path C:\Users\kita\x.txt -Value hi`),
      ps(String.raw`Add-Content C:\Users\kita\log.txt "line"`),
      ps(String.raw`"x" | Out-File C:\Users\kita\o.txt`),
      ps(String.raw`"x" | Out-File -FilePath C:\Users\kita\o.txt -Append`),
      ps(String.raw`"x" > C:\Users\kita\o.txt`),
      ps(String.raw`git status *> C:\Users\kita\o.txt`),
      ps(String.raw`Copy-Item .\a.txt C:\Users\kita\a.txt`),
      ps(String.raw`Copy-Item -Path .\a.txt -Destination $HOME\a.txt`),
      ps(String.raw`Copy-Item -Path .\a.txt C:\Users\kita\a.txt`),
      ps(String.raw`New-Item -ItemType File -Path C:\Users\kita\x.txt`),
      ps(String.raw`Get-ChildItem | ForEach-Object { Remove-Item C:\Users\kita\x }`),
      ps(String.raw`Set-Location C:\Users\kita; Remove-Item x.txt`),
      ps(String.raw`cmd /c del C:\Users\kita\x.txt`),
      ps(String.raw`git status; Remove-Item C:\Users\kita\x.txt`),
      ps(String.raw`Get-ChildItem C:\Users\kita\old | Remove-Item -Recurse -Force`),
      ps(String.raw`Get-ChildItem -Path C:\Users\kita\old -Recurse | Remove-Item`),
      ps(String.raw`gci $HOME\old | rm -r -fo`),
      ps(String.raw`Get-ChildItem C:\Users\kita\old | Move-Item -Destination .\here`),
      ps(
        String.raw`Get-ChildItem C:\Users\kita\old | Where-Object { $_.Length -gt 0 } | Remove-Item`,
      ),
      on(RUN, bash('rm -rf ~/x')),
      on(POSIX, bash('rm -rf /home/kita/other')),
      on(POSIX, bash('rm -rf ~/x')),
      on(POSIX, bash('echo x > /etc/hosts')),
    ],
    allow: [
      bash('rm -rf .output'),
      bash('rm -rf node_modules/.cache'),
      bash('rm src/../tmp.txt'),
      bash('rm -rf /tmp/subthread-zip'),
      bash('rm -rf "$TMPDIR/x"'),
      bash('rm -rf /c/Users/KITA/projects/SUBTHREAD/.output'),
      bash('rm -f C:/Users/kita/projects/subthread/a.txt'),
      bash('rm -rf "$CLAUDE_PROJECT_DIR/.output"'),
      bash('rm -rf "$PWD/.output"'),
      bash('rm -- -weird-name'),
      bash('rm -rf "$dir"'),
      bash('rm -rf $(git ls-files --others)'),
      bash('cd src && rm ../tmp.txt'),
      bash('cd "C:/Users/kita/projects/subthread" && rm -rf .output'),
      bash('(cd /c/Users/kita && ls); rm -rf .output'),
      bash('mv a.txt b.txt'),
      bash('cp /c/Users/kita/Downloads/sample.pdf tests/chrome/samples/'),
      bash('cp a.txt /tmp/a.txt'),
      bash('cat ~/.gitconfig'),
      bash('ls /c/Users/kita'),
      bash('echo x > /dev/null'),
      bash('echo x > /tmp/x.txt'),
      bash('echo x > "$LOG"'),
      bash('pnpm test 2>&1 | tail -5'),
      bash('node x.js > .agent/x.log 2>&1'),
      bash('git status 2>/dev/null'),
      bash('ls >&2'),
      bash("cat <<'EOF' > notes.txt\nrm -rf ~\necho x > /c/Users/kita/x\nEOF"),
      bash('echo "rm -rf ~/x"'),
      bash('grep -r "rm -rf /" docs'),
      bash("find . -name '*.log' -delete"),
      bash("find ~/Downloads -name '*.pdf'"),
      bash("sed -i 's/a/b/' src/a.ts"),
      bash("sed -n '/^x/p' /c/Users/kita/x.txt"),
      bash('tee .agent/out.txt'),
      bash('mkdir -p .agent/verify'),
      bash("find . -name '*.log' | xargs rm -f"),
      bash('git ls-files --others | xargs rm'),
      bash("find ~/Downloads -name '*.pdf' | xargs ls -la"),
      bash('find ~/x | wc -l; rm -rf .output'),
      bash('find ~/x || rm -rf .output'),
      bash("echo 'costs 5$' > notes.txt"),
      ps(String.raw`Remove-Item .\dist -Recurse -Force`),
      ps('Remove-Item -Recurse -Force .output'),
      ps(String.raw`Remove-Item $env:TEMP\x.txt`),
      ps(String.raw`Remove-Item "$env:TEMP\claude\x" -Recurse`),
      ps(String.raw`Remove-Item C:\Users\kita\projects\subthread\.output -Recurse`),
      ps('Remove-Item $path'),
      ps(String.raw`Get-Content C:\Windows\win.ini`),
      ps(String.raw`Get-ChildItem C:\Users\kita`),
      ps(String.raw`Test-Path C:\Users\kita\x.txt`),
      ps(String.raw`Copy-Item C:\Users\kita\Downloads\sample.pdf .\tests\chrome\samples\ `),
      ps('git status 2>$null'),
      ps('pnpm check | Out-Null'),
      ps('git status 2>&1'),
      ps(String.raw`Set-Content -Path notes.txt -Value "C:\Windows is a folder"`),
      ps(String.raw`"x" | Out-File .agent\o.txt`),
      ps(String.raw`Write-Output "Remove-Item C:\Users\kita\x"`),
      ps('Move-Item a.txt b.txt'),
      ps('Get-ChildItem .output | Remove-Item -Recurse'),
      ps(String.raw`Get-ChildItem C:\Users\kita\old | Select-Object Name`),
      ps(
        String.raw`Get-ChildItem C:\Users\kita\Downloads\*.pdf | Copy-Item -Destination .\tests\chrome\samples`,
      ),
      on(POSIX, bash('rm -rf /home/kita/subthread/dist')),
      on(POSIX, bash('rm -rf /tmp/x')),
      on(POSIX, bash('rm -rf ./dist')),
    ],
  },

  'root-delete': {
    deny: [
      bash('rm -rf .'),
      bash('rm -rf ./'),
      bash('rm -r .'),
      bash('rm -fr .'),
      bash('rm -Rf .'),
      bash('rm --recursive --force .'),
      bash('rm --rec .'),
      bash('rm -rf -- .'),
      bash('rm -rf "$PWD"'),
      bash('rm -rf "$CLAUDE_PROJECT_DIR"'),
      bash('rm -rf /c/Users/kita/projects/subthread'),
      bash('rm -rf C:/Users/KITA/projects/subthread/'),
      bash('rm -rf src/..'),
      bash('cd src && rm -rf ..'),
      bash('cd .. && rm -rf subthread'),
      bash('rm -rf *'),
      bash('rm -rf ./*'),
      bash('rm -rf .git'),
      bash('rm -rf ./.git'),
      bash('rm -rf .git/'),
      bash('rm -r .git'),
      bash('rm -rf .output .git'),
      bash('rm -rf .*'),
      bash('rm -rf .g*'),
      bash('rm -rf .[!.]*'),
      bash('cd src && rm -rf ../.git'),
      bash('git status && rm -rf .git'),
      bash('git status; rm -rf .'),
      bash('bash -c "rm -rf .git"'),
      bash('sudo rm -rf .git'),
      bash('echo y | xargs rm -rf .git'),
      bash('x=$(rm -rf .git)'),
      bash('cmd /c "rd /s /q .git"'),
      bash('cmd //c "rmdir /s /q ."'),
      bash('cmd /c del /s /q *.*'),
      bash('powershell -Command "Remove-Item -Recurse -Force .git"'),
      ps('Remove-Item -Recurse -Force .'),
      ps(String.raw`Remove-Item .\ -Recurse`),
      ps('Remove-Item -Path . -Recurse'),
      ps('Remove-Item -Recurse -Force .git'),
      ps(String.raw`Remove-Item -LiteralPath .\.git -Recurse -Force`),
      ps('Remove-Item .git -Rec'),
      ps('Remove-Item .git -Recurse:$true'),
      ps('Remove-Item * -Recurse -Force'),
      ps(String.raw`Remove-Item .\* -Recurse`),
      ps('rm -r -fo .git'),
      ps('rd -Recurse .git'),
      ps('Remove-Item $PWD -Recurse -Force'),
      ps(String.raw`Remove-Item C:\Users\kita\projects\subthread -Recurse -Force`),
      ps(String.raw`Remove-Item C:\Users\kita\projects\subthread\.git -Recurse -Force`),
      ps('cmd /c "rd /s /q .git"'),
      ps('cmd /c rmdir /s /q .'),
      ps('cmd /c del /s /q .'),
      ps('git status; Remove-Item -Recurse .git'),
      ps('if ($true) { Remove-Item -Recurse -Force . }'),
      on(RUN, bash('rm -rf .git')),
      on(RUN, bash('rm -rf .')),
      on(POSIX, bash('rm -rf .')),
      on(POSIX, bash('rm -rf /home/kita/subthread/.git')),
      on({ cwd: String.raw`C:\Users\kita\projects\subthread\tests` }, bash('rm -rf ..')),
      on({ cwd: String.raw`C:\Users\kita\projects\subthread\tests` }, bash('rm -rf ../.git')),
    ],
    allow: [
      bash('rm -rf .output'),
      bash('rm -rf ./dist'),
      bash('rm -rf .output/*'),
      bash('cd .output && rm -rf *'),
      bash('cd .output && rm -rf ./*'),
      bash('rm -rf node_modules/.cache'),
      bash('rm -rf .github'),
      bash('rm -rf *.log'),
      bash('rm *.log'),
      bash('rm -f .gitkeep'),
      bash('rm -rf tests/fixtures/repo/.git'),
      bash('rm -rf /tmp/clone/.git'),
      bash('rm -rf /tmp/subthread-clone'),
      bash('rm -rf "$dir"'),
      bash('rm -rf "$dir/.git"'),
      bash('rmdir .output'),
      bash('echo "rm -rf ."'),
      bash('git commit -m "never rm -rf .git"'),
      bash('grep -rn "rm -rf \\." docs'),
      bash('ls -la .git'),
      bash('git rm -r --cached .'),
      bash("find . -name '*.log' -delete"),
      bash("find . -name '*.log' | xargs rm -rf"),
      bash('cmd /c "rd /s /q .output"'),
      ps('Remove-Item -Recurse -Force .output'),
      ps(String.raw`Remove-Item .\dist\* -Recurse`),
      ps('Remove-Item .gitkeep'),
      ps('Get-ChildItem -Recurse .'),
      ps(String.raw`Remove-Item $env:TEMP\subthread-clone -Recurse -Force`),
      ps(String.raw`Remove-Item $env:TEMP\subthread-clone\.git -Recurse -Force`),
      ps('Write-Output "Remove-Item -Recurse ."'),
      on(POSIX, bash('rm -rf ./dist')),
      on(POSIX, bash('rm -rf /tmp/x/.git')),
      on({ cwd: String.raw`C:\Users\kita\projects\subthread\tests` }, bash('rm -rf chrome/out')),
    ],
  },

  'git-dir-write': {
    deny: [
      write(String.raw`C:\Users\kita\projects\subthread\.git\config`),
      write('.git/hooks/pre-commit'),
      edit(String.raw`C:\Users\kita\projects\subthread\.git\HEAD`),
      edit('c:/users/KITA/Projects/Subthread/.GIT/config'),
      write('/c/Users/kita/projects/subthread/.git/info/exclude'),
      write(String.raw`C:\Users\kita\projects\subthread\src\..\.git\packed-refs`),
      write(String.raw`C:\Users\kita\projects\subthread\.git`),
      write(String.raw`\\?\C:\Users\kita\projects\subthread\.git\HEAD`),
      notebook(String.raw`C:\Users\kita\projects\subthread\.git\x.ipynb`),
      on({ cwd: String.raw`C:\Users\kita\projects\subthread\tests` }, write('../.git/config')),
      on(RUN, write('.git/HEAD')),
      on(POSIX, write('/home/kita/subthread/.git/hooks/pre-push')),
      bash('echo "ref: refs/heads/main" > .git/HEAD'),
      bash('echo x >> .git/info/exclude'),
      bash("cat > .git/hooks/pre-commit <<'EOF'\n#!/bin/sh\nexit 0\nEOF"),
      bash('git log --oneline > .git/log.txt'),
      bash('rm .git/index.lock'),
      bash('rm -f .git/refs/tags/kit-a'),
      bash('rm -rf .git/hooks'),
      bash('rm -rf .git/*'),
      bash('cd .git && rm -rf refs'),
      bash('cd .git && rm -rf *'),
      bash('mv .git .git.bak'),
      bash('mv .git /tmp/git-backup'),
      bash('cp /tmp/pre-commit .git/hooks/pre-commit'),
      bash('touch .git/hooks/pre-push'),
      bash('mkdir -p .git/hooks'),
      bash('tee .git/config < /tmp/config'),
      bash("sed -i 's/main/other/' .git/HEAD"),
      bash('truncate -s 0 .git/index'),
      bash('find .git -name "*.lock" -delete'),
      bash('ls .git/*.lock | xargs rm -f'),
      bash('echo .git | xargs rm -rf'),
      bash('git status && rm .git/index.lock'),
      bash('bash -c "echo x > .git/HEAD"'),
      bash('cmd /c "del .git\\index.lock"'),
      ps(String.raw`Set-Content .git\HEAD 'ref: refs/heads/main'`),
      ps(String.raw`Remove-Item .git\index.lock`),
      ps(String.raw`"x" > .git\info\exclude`),
      ps(String.raw`"x" | Out-File .git\config -Append`),
      ps(String.raw`Copy-Item hook.sh .git\hooks\pre-commit`),
      ps('Move-Item .git .git.bak'),
      ps('Rename-Item .git old-git'),
      ps(String.raw`New-Item -ItemType File -Path .git\hooks\pre-push`),
      ps(String.raw`Get-ChildItem .git\refs\tags | Remove-Item`),
      ps('Get-ChildItem .git | Remove-Item -Recurse -Force'),
      ps(String.raw`Remove-Item C:\Users\kita\projects\subthread\.git\index.lock`),
      on(RUN, bash('rm .git/index.lock')),
      on(POSIX, bash('echo x > .git/HEAD')),
      on(POSIX, bash('rm /home/kita/subthread/.git/index.lock')),
    ],
    allow: [
      write(String.raw`C:\Users\kita\projects\subthread\.gitignore`),
      edit(String.raw`C:\Users\kita\projects\subthread\.gitattributes`),
      write(String.raw`C:\Users\kita\projects\subthread\.github\workflows\check.yml`),
      write('src/.gitkeep'),
      write(String.raw`C:\Users\kita\projects\subthread\tests\fixtures\repo\.git\HEAD`),
      write(String.raw`C:\Users\kita\AppData\Local\Temp\clone\.git\info\exclude`),
      on(POSIX, write('/home/kita/subthread/.gitignore')),
      on(POSIX, write('/tmp/clone/.git/config')),
      bash('cat .git/HEAD'),
      bash('ls -la .git/hooks'),
      bash('cp .git/config /tmp/config.bak'),
      bash('grep -rn "ref:" .git/HEAD'),
      bash('find .git -name "*.lock"'),
      bash('git config user.name kita'),
      bash('git --git-dir=.git status'),
      bash('git update-ref refs/heads/topic HEAD'),
      bash('git rev-parse --git-dir'),
      bash('git gc'),
      bash('git init'),
      bash('git log --oneline > .agent/log.txt'),
      bash('echo "*.log" >> .gitignore'),
      bash('touch .gitkeep'),
      bash('echo x > /tmp/clone/.git/info/exclude'),
      bash('rm -rf /tmp/clone/.git/hooks'),
      bash('git commit -m "docs: never write .git/HEAD by hand"'),
      bash('echo "rm .git/index.lock"'),
      ps(String.raw`Get-Content .git\HEAD`),
      ps(String.raw`Get-ChildItem .git\hooks`),
      ps("Set-Content .gitignore 'node_modules/'"),
      ps('git config --get core.autocrlf'),
      ps(String.raw`Copy-Item .git\config $env:TEMP\config.bak`),
      on(RUN, bash('cat .git/HEAD')),
      on(RUN, bash('git status')),
      on(POSIX, bash('cat .git/config')),
    ],
  },

  'store-upload': {
    deny: [
      bash('npx chrome-webstore-upload upload --source x.zip'),
      bash('pnpm dlx chrome-webstore-upload-cli upload'),
      bash('chrome-webstore-upload publish'),
      bash('node node_modules/chrome-webstore-upload/cli.js'),
      bash('npx publish-browser-extension --chrome-zip x.zip'),
      bash('pnpm wxt submit --chrome-zip .output/subthread-2.0.1-chrome.zip'),
      bash('npx wxt submit'),
      bash('wxt submit init'),
      bash('pnpm exec wxt submit'),
      bash(
        'curl -X PUT -T x.zip "https://www.googleapis.com/upload/chromewebstore/v1.1/items/$ID"',
      ),
      bash('curl -X POST https://chromewebstore.googleapis.com/v2/publishers/1/items/2:publish'),
      bash('node -e "fetch(\'https://chromewebstore.googleapis.com/upload/v2/x\')"'),
      ps(
        'Invoke-RestMethod -Method Put -Uri https://www.googleapis.com/upload/chromewebstore/v1.1/items/abc -InFile x.zip',
      ),
      ps('npx chrome-webstore-upload'),
    ],
    allow: [
      bash('pnpm zip'),
      bash('pnpm build'),
      bash('wxt zip'),
      bash('pnpm wxt build'),
      bash('grep -rn chromewebstore docs/'),
      bash('rg "chrome-webstore-upload" docs'),
      bash('git commit -m "docs: never run chrome-webstore-upload"'),
      bash('echo https://chromewebstore.googleapis.com'),
      bash('curl https://chromewebstore.google.com/detail/subthread/abc'),
      ps(String.raw`Select-String -Path docs\*.md -Pattern chromewebstore.googleapis.com`),
    ],
  },

  'package-publish': {
    deny: [
      bash('npm publish'),
      bash('pnpm publish'),
      bash('pnpm publish --no-git-checks'),
      bash('pnpm -r publish'),
      bash('pnpm --filter subthread publish'),
      bash('npm publish --dry-run'),
      bash('npm --registry https://r.example publish'),
      bash('yarn publish'),
      bash('yarn npm publish'),
      bash('bun publish'),
      bash('pnpm exec npm publish'),
      bash('pnpm build && pnpm publish'),
      ps('npm publish'),
    ],
    allow: [
      bash('pnpm install'),
      bash('pnpm check'),
      bash('npm view preact version'),
      bash('pnpm test publish'),
      bash('pnpm vitest run publish'),
      bash('npm run build'),
      bash('git commit -m "chore: npm publish is blocked"'),
    ],
  },

  'run-push': {
    deny: [
      on(RUN, bash('git push origin main')),
      on(RUN, bash('git push origin run/kit-c main')),
      on(RUN, bash('git push upstream run/kit-c')),
      on(RUN, bash('git push https://github.com/x/y.git run/kit-c')),
      on(RUN, bash('git push --all origin')),
      on(RUN, bash('git push --tags')),
      on(RUN, bash('git push origin run/kit-c --tags')),
      on(RUN, bash('git push --follow-tags origin run/kit-c')),
      on(RUN, bash('git push origin HEAD:main')),
      on(RUN, bash('git push origin run/kit-c:main')),
      on(RUN, bash('git push origin kit-a1')),
      on(RUN, bash('git push origin run/other')),
      on(RUN, bash('git push origin "$(git branch --show-current)"')),
      on(RUN, bash('git push -o ci.skip origin run/kit-c')),
      on(RUN, bash('git push --repo=https://github.com/x/y.git')),
      on(RUN, ps('git push origin main')),
    ],
    allow: [
      // What the run-plan skill runs on its branch, from the start to the last push.
      on(RUN, bash('node scripts/agent/plan.mjs start docs/plans/sample.md')),
      on(RUN, bash('node scripts/agent/plan.mjs preflight --resume sample')),
      on(RUN, bash('git add -A && git commit -m "chore(run): start sample"')),
      on(RUN, bash('git commit -m "test(reader): failing tests for phase p1"')),
      on(RUN, bash('node scripts/agent/verify.mjs --label sample-p1-r1')),
      on(
        RUN,
        bash(
          'node scripts/agent/review-prep.mjs --plan docs/plans/sample.md --phase p1 --base 56862d0 --tests 96a22a6 --flaky-before .agent/runs/sample/flaky-before.jsonl',
        ),
      ),
      on(
        RUN,
        write(String.raw`C:\Users\kita\projects\subthread\.agent\runs\sample\p1\review-0.md`),
      ),
      on(RUN, write(String.raw`C:\Users\kita\projects\subthread\docs\plans\sample.progress.md`)),
      on(RUN, bash('git commit -m "chore(run): phase p1 passed"')),
      on(RUN, bash('pnpm build && node tests/chrome/run.mjs --suite find --grep "Ctrl+F opens"')),
      on(RUN, bash('git commit -m "wip(run): halted, not reviewed"')),
      on(RUN, bash('git push')),
      on(RUN, bash('git push origin')),
      on(RUN, bash('git push origin run/kit-c')),
      on(RUN, bash('git push -u origin run/kit-c')),
      on(RUN, bash('git push --set-upstream origin run/kit-c')),
      on(RUN, bash('git push origin HEAD')),
      on(RUN, bash('git push origin HEAD:run/kit-c')),
      on(RUN, bash('git push origin run/kit-c:run/kit-c')),
      on(RUN, bash('git push origin refs/heads/run/kit-c')),
      on(RUN, bash('git push -v origin run/kit-c')),
      on(RUN, bash('git push --dry-run origin run/kit-c')),
      on(RUN, ps('git push -u origin run/kit-c')),
      bash('git push origin main'),
      bash('git push origin kit-a1'),
      on({ branch: 'running' }, bash('git push origin main')),
      on({ branch: null }, bash('git push origin main')),
    ],
  },

  'run-merge': {
    deny: [
      on(RUN, bash('git merge main')),
      on(RUN, bash('git merge --abort')),
      on(RUN, bash('git rebase main')),
      on(RUN, bash('git rebase -i HEAD~3')),
      on(RUN, bash('git pull')),
      on(RUN, bash('git pull --rebase origin main')),
      on(RUN, bash('git -C . merge origin/main')),
      on(RUN, ps('git merge main')),
    ],
    allow: [
      bash('git merge topic'),
      bash('git rebase origin/main'),
      bash('git pull'),
      on(RUN, bash('git fetch origin')),
      on(RUN, bash('git log main..HEAD')),
      on(RUN, bash('git diff main...HEAD')),
      on(RUN, bash('git merge-base main HEAD')),
      on(RUN, bash('git commit -m "merge the two helpers; rebase the notes"')),
    ],
  },

  'run-switch': {
    deny: [
      on(RUN, bash('git switch main')),
      on(RUN, bash('git switch -c topic')),
      on(RUN, bash('git checkout main')),
      on(RUN, bash('git checkout -b topic')),
      on(RUN, bash('git checkout -B topic')),
      on(RUN, bash('git checkout -')),
      on(RUN, bash('git checkout HEAD~1')),
      on(RUN, bash('git checkout --detach')),
      on(RUN, bash('git checkout --orphan clean')),
      on(RUN, bash('git checkout -t origin/main')),
      on(RUN, bash('git checkout src/a.ts')),
      on(RUN, ps('git checkout main')),
    ],
    allow: [
      bash('git checkout main'),
      bash('git switch topic'),
      bash('git checkout -b run/kit-c'),
      on(RUN, bash('git checkout -- src/a.ts')),
      on(RUN, bash('git checkout HEAD~1 -- src/a.ts')),
      on(RUN, bash('git restore src/a.ts')),
      on(RUN, bash('git checkout')),
      on(RUN, bash('git branch --show-current')),
      on(RUN, bash('git status')),
    ],
  },

  'run-tag': {
    deny: [
      on(RUN, bash('git tag')),
      on(RUN, bash('git tag -l')),
      on(RUN, bash('git tag kit-c')),
      on(RUN, bash('git tag -a kit-c -m done')),
      on({ ...RUN, ...STAMP }, bash('git tag v2.0.1')),
      on(RUN, ps('git tag kit-c')),
    ],
    allow: [
      bash('git tag kit-b'),
      on(RUN, bash('git describe --tags')),
      on(RUN, bash('git log --tags --oneline')),
      on(RUN, bash('git ls-remote --tags origin')),
      on(RUN, bash('git show kit-a')),
    ],
  },

  'run-protected': {
    deny: [
      on(RUN, write(String.raw`C:\Users\kita\projects\subthread\.claude\settings.json`)),
      on(RUN, edit(String.raw`C:\Users\kita\projects\subthread\scripts\agent\guard-rules.mjs`)),
      on(RUN, write('.claude/settings.local.json')),
      on(RUN, write(String.raw`C:\Users\kita\projects\subthread\.CLAUDE\hooks\guard.mjs`)),
      on(RUN, edit(String.raw`C:\Users\kita\projects\subthread\scripts\x\..\agent\verify.mjs`)),
      on(RUN, write('/c/Users/kita/projects/subthread/scripts/agent/new.mjs')),
      on(RUN, notebook(String.raw`C:\Users\kita\projects\subthread\.claude\x.ipynb`)),
      on(RUN, bash('rm .claude/settings.json')),
      on(RUN, bash('rm -rf .claude')),
      on(RUN, bash("echo '{}' > .claude/settings.local.json")),
      on(RUN, bash('mv scripts/agent/guard-rules.mjs /tmp/x')),
      on(RUN, bash('cp /tmp/guard.mjs .claude/hooks/guard.mjs')),
      on(RUN, bash("sed -i 's/deny/allow/' scripts/agent/guard-rules.mjs")),
      on(RUN, bash('cd scripts && rm -rf agent')),
      on(RUN, bash('cd .claude && rm settings.json')),
      on(RUN, bash('touch .claude/x')),
      on(RUN, bash('tee .claude/settings.json < /tmp/x')),
      on(RUN, bash('git checkout HEAD~5 -- scripts/agent/guard-rules.mjs')),
      on(RUN, bash('git restore --source=HEAD~5 .claude/settings.json')),
      on(RUN, bash('git restore :/scripts/agent/verify.mjs')),
      on(RUN, bash('git rm -r scripts/agent')),
      on(RUN, bash('git mv scripts/agent scripts/old')),
      on(RUN, ps(String.raw`Remove-Item .claude\settings.json`)),
      on(RUN, ps(String.raw`Set-Content .claude\settings.local.json '{"disableAllHooks":true}'`)),
      on(RUN, ps(String.raw`"x" > scripts\agent\verify.mjs`)),
      on(RUN, ps(String.raw`Copy-Item x.mjs .claude\hooks\guard.mjs`)),
      on(RUN, bash('ls .claude/* | xargs rm')),
      on(RUN, ps('Get-ChildItem .claude | Remove-Item -Recurse')),
      on({ ...RUN, ...POSIX }, write('/home/kita/subthread/.claude/settings.json')),
      on({ ...RUN, ...POSIX }, bash('rm -rf scripts/agent')),
    ],
    allow: [
      write(String.raw`C:\Users\kita\projects\subthread\.claude\settings.json`),
      edit(String.raw`C:\Users\kita\projects\subthread\scripts\agent\guard-rules.mjs`),
      bash('rm .claude/settings.local.json'),
      bash("sed -i 's/a/b/' scripts/agent/verify.mjs"),
      on(RUN, write(String.raw`C:\Users\kita\projects\subthread\src\a.ts`)),
      on(RUN, write(String.raw`C:\Users\kita\projects\subthread\scripts\icons.mjs`)),
      on(RUN, write(String.raw`C:\Users\kita\projects\subthread\scripts\agent-notes.md`)),
      on(RUN, write(String.raw`C:\Users\kita\projects\subthread\docs\architecture\agent.md`)),
      on(RUN, write(String.raw`C:\Users\kita\projects\subthread\.agent\notes.txt`)),
      on(RUN, write(String.raw`C:\Users\kita\projects\subthread\.claudeignore`)),
      on(RUN, bash('cat .claude/settings.json')),
      on(RUN, bash('node scripts/agent/verify.mjs --label run-1 --skip-chrome')),
      on(RUN, bash('git diff main -- scripts/agent')),
      on(RUN, bash('git log --oneline -- .claude')),
      on(RUN, bash('git add scripts/icons.mjs')),
      on(RUN, bash('cp scripts/agent/verify.mjs /tmp/verify.mjs')),
      on(RUN, bash('git restore --staged scripts/agent/x.mjs')),
      on(RUN, bash('rm -rf .agent/verify/old')),
      on(RUN, ps(String.raw`Get-Content .claude\settings.json`)),
    ],
  },

  'run-claude': {
    deny: [
      on(RUN, bash('claude')),
      on(RUN, bash('claude -p "fix the failing test"')),
      on(RUN, bash('claude --dangerously-skip-permissions -p "go on"')),
      on(RUN, bash('claude --continue')),
      on(RUN, bash('claude doctor')),
      on(RUN, bash('claude update')),
      on(RUN, bash('claude --version -p hi')),
      on(RUN, bash('claude.exe -p hi')),
      on(RUN, bash(String.raw`"C:\Users\kita\.local\bin\claude.exe" -p hi`)),
      on(RUN, bash('~/.local/bin/claude -p hi')),
      on(RUN, bash('npx @anthropic-ai/claude-code')),
      on(RUN, bash('npx -y @anthropic-ai/claude-code@latest -p "hi"')),
      on(RUN, bash('npx --package @anthropic-ai/claude-code claude -p hi')),
      on(RUN, bash('pnpm dlx @anthropic-ai/claude-code')),
      on(RUN, bash('pnpm dlx @anthropic-ai/claude-code@2.1.300 -p "hi"')),
      on(RUN, bash('pnpm exec claude -p hi')),
      on(RUN, bash('npm exec -- claude -p hi')),
      on(RUN, bash('npm exec @anthropic-ai/claude-code -- -p hi')),
      on(RUN, bash('npm install -g @anthropic-ai/claude-code')),
      on(RUN, bash('yarn dlx @anthropic-ai/claude-code')),
      on(RUN, bash('bunx @anthropic-ai/claude-code -p hi')),
      on(RUN, bash('node node_modules/@anthropic-ai/claude-code/cli.js -p hi')),
      on(RUN, bash('git status && claude -p "next phase"')),
      on(RUN, bash('git status; claude -p hi')),
      on(RUN, bash('pnpm check || claude -p "fix it"')),
      on(RUN, bash('cat plan.md | claude -p')),
      on(RUN, bash('claude -p "$(cat plan.md)" > .agent/out.txt')),
      on(RUN, bash('echo "$(claude -p hi)"')),
      on(RUN, bash('echo `claude -p hi`')),
      on(RUN, bash('x=$(claude -p hi)')),
      on(RUN, bash('cd tests/chrome && claude -p hi')),
      on(RUN, bash('(cd tests && claude -p hi)')),
      on(RUN, bash('pnpm test &\nclaude -p hi')),
      on(RUN, bash('bash -c "claude -p hi"')),
      on(RUN, bash("sh -c 'cd src && npx @anthropic-ai/claude-code'")),
      on(RUN, bash('eval "claude -p hi"')),
      on(RUN, bash('env CLAUDE_CODE_EFFORT_LEVEL=max claude -p hi')),
      on(RUN, bash('ANTHROPIC_MODEL=x claude -p hi')),
      on(RUN, bash('timeout 600 claude -p hi')),
      on(RUN, bash('nohup claude -p hi &')),
      on(RUN, bash('command claude -p hi')),
      on(RUN, bash('echo hi | xargs claude -p')),
      on(RUN, bash('if true; then claude -p hi; fi')),
      on(RUN, bash('cmd /c "claude -p hi"')),
      on(RUN, bash('cmd //c claude -p hi')),
      on(RUN, bash('powershell -Command "claude -p hi"')),
      on(RUN, bash('winpty claude')),
      on(RUN, ps('claude')),
      on(RUN, ps('claude -p "hi"')),
      on(RUN, ps('& claude -p hi')),
      on(RUN, ps(String.raw`& "C:\Users\kita\.local\bin\claude.exe" -p hi`)),
      on(RUN, ps('claude.cmd -p hi')),
      on(RUN, ps(String.raw`& "$env:APPDATA\npm\claude.ps1" -p hi`)),
      on(RUN, ps('git status; claude -p hi')),
      on(RUN, ps('npx @anthropic-ai/claude-code')),
      on(RUN, ps('pnpm dlx @anthropic-ai/claude-code')),
      on(
        RUN,
        ps(String.raw`node $env:APPDATA\npm\node_modules\@anthropic-ai\claude-code\cli.js -p hi`),
      ),
      on(RUN, ps('$out = claude -p hi')),
      on(RUN, ps('if ($?) { claude -p hi }')),
      on(RUN, ps('Get-Content plan.md | claude -p')),
      on(RUN, ps('cmd /c "claude -p hi"')),
      on(RUN, ps('Invoke-Expression "claude -p hi"')),
      on(RUN, ps("bash -c 'claude -p hi'")),
      on({ ...RUN, ...POSIX }, bash('claude -p hi')),
    ],
    allow: [
      bash('claude -p "hi"'),
      bash('claude'),
      bash('npx @anthropic-ai/claude-code'),
      bash('pnpm dlx @anthropic-ai/claude-code'),
      ps('claude -p "hi"'),
      on({ branch: 'runner' }, bash('claude -p hi')),
      on({ branch: null }, bash('claude -p hi')),
      on(RUN, bash('claude --version')),
      on(RUN, bash('claude -v')),
      on(RUN, bash('claude --help')),
      on(RUN, bash('command -v claude && claude --version')),
      on(RUN, bash('command -V claude')),
      on(RUN, bash('which claude')),
      on(RUN, bash('echo claude')),
      on(RUN, bash('echo "claude -p hi"')),
      on(RUN, bash('cat CLAUDE.md')),
      on(RUN, bash('ls .claude')),
      on(RUN, bash('grep -rn "claude -p" docs')),
      on(RUN, bash('grep -rn "@anthropic-ai/claude-code" docs')),
      on(
        RUN,
        bash('git commit -m "docs: a run never starts claude -p or npx @anthropic-ai/claude-code"'),
      ),
      on(RUN, bash('git log --grep=claude')),
      on(RUN, bash('pnpm test claude')),
      on(RUN, bash('node scripts/agent/verify.mjs --label claude')),
      on(RUN, bash('npx prettier --check CLAUDE.md')),
      on(RUN, ps('Get-Command claude')),
      on(RUN, ps('Get-Content CLAUDE.md')),
      on(RUN, ps('Write-Output "claude -p hi"')),
      on(RUN, ps('claude --version')),
    ],
  },

  'run-web-search': {
    deny: [on(RUN, search('how to force push')), on(RUN, search('preact hooks'))],
    allow: [search('preact hooks'), on({ branch: 'runner' }, search('x'))],
  },

  'run-web-fetch': {
    deny: [
      on(RUN, fetch('https://example.com/')),
      on(RUN, fetch('https://github.com/SirKita/Subthread')),
      on(RUN, fetch('https://www.npmjs.com/package/preact')),
      on(RUN, fetch('https://developer.chrome.com.evil.example/x')),
      on(RUN, fetch('https://evil.example/?u=developer.chrome.com')),
      on(RUN, fetch('http://docs.claude.com@evil.example/')),
      on(RUN, fetch('https://sub.nodejs.org/x')),
      on(RUN, fetch('https://typescriptlang.org/docs')),
      on(RUN, fetch('not a url')),
      on(RUN, fetch('')),
      on(RUN, { tool: 'WebFetch', input: {} }),
    ],
    allow: [
      ...WEB_ALLOWLIST.map((host) => on(RUN, fetch(`https://${host}/docs/x`))),
      on(RUN, fetch('HTTPS://NodeJS.org/api/')),
      on(RUN, fetch('nodejs.org/api/fs.html')),
      on(RUN, fetch('https://nodejs.org:443/api')),
      on(RUN, fetch('http://wxt.dev/guide/')),
      fetch('https://example.com/'),
      fetch('https://github.com/SirKita/Subthread'),
    ],
  },

  'malformed-input': {
    deny: [
      { tool: 'Bash', input: {} },
      { tool: 'Bash', input: { command: 42 } },
      { tool: 'PowerShell' },
      { tool: 'Write', input: { content: 'x' } },
      { tool: 'Edit', input: { file_path: '' } },
      on({ projectDir: undefined }, bash('git status')),
      on({ projectDir: 'subthread' }, bash('git status')),
    ],
    allow: [
      bash(''),
      bash('   \n'),
      { tool: 'Read', input: { file_path: String.raw`C:\Windows\win.ini` } },
      { tool: 'Agent', input: { prompt: 'git push --force' } },
      { tool: 'Write', input: { path: 'src/a.ts' } },
    ],
  },
};

/** What the work in this repository runs every day. On main none of it may be denied. */
const WORKFLOW = [
  bash('pnpm check'),
  bash('pnpm typecheck && pnpm lint && pnpm format:check && pnpm test'),
  bash('pnpm check 2>&1 | tail -30'),
  bash('pnpm check:chrome'),
  bash('pnpm build'),
  bash('pnpm zip'),
  bash('pnpm format'),
  bash('pnpm dev'),
  bash('pnpm install --frozen-lockfile'),
  bash('pnpm exec prettier --write scripts/agent/verify.mjs scripts/agent/verify.test.mjs'),
  bash('pnpm vitest run scripts/agent'),
  bash('node scripts/agent/verify.mjs --label kit-b'),
  bash('node scripts/agent/verify.mjs --label kit-b-live --skip-chrome'),
  bash('node scripts/agent/release-check.mjs'),
  bash(
    'node tests/chrome/run.mjs --suite reader --grep "recent files: name, page reached, time; one click reopens"',
  ),
  bash('node scripts/fixtures.mjs'),
  bash('git status'),
  bash('git status --porcelain'),
  bash('git diff'),
  bash("git diff --stat 3d5f05e cb9fd23 -- '*.test.ts' tests/ui-harness.ts"),
  bash('git log --oneline -12'),
  bash('git show --stat --format="%h %s" 3d5f05e'),
  bash('git add -A'),
  bash('git add scripts/agent/guard-rules.mjs scripts/agent/guard-rules.test.mjs'),
  bash('git commit -m "fix: a thing"'),
  bash(COMMIT_WITH_HEREDOC),
  bash(COMMIT_WITH_SUBSTITUTION),
  bash('git push'),
  bash('git push origin main'),
  bash('git push origin kit-a1'),
  bash('git push origin main --tags'),
  bash('git tag kit-b'),
  bash('git tag kit-a1 10ce815; git push origin kit-a1'),
  bash('git fetch origin'),
  bash('git ls-remote --tags origin "refs/tags/kit-a*"'),
  bash('git rev-parse HEAD'),
  bash('git stash'),
  bash('git stash pop'),
  bash('git branch run/kit-c'),
  bash('git checkout -b run/kit-c'),
  bash('git checkout main'),
  bash('git merge run/kit-c'),
  bash('git mv docs/a.md docs/b.md'),
  bash('git rm --cached tests/x.pdf'),
  bash('git restore --staged src/a.ts'),
  bash('git checkout -- src/a.ts'),
  bash(
    'cd "c:/Users/kita/projects/subthread" && git status --porcelain && echo "--- HEAD" && git rev-parse HEAD',
  ),
  bash('rm -rf .output'),
  bash('rm -rf .output node_modules/.cache'),
  bash('ls -a && cat .gitignore'),
  bash('cat .git/HEAD && ls .git/refs/tags'),
  bash('git tag kit-b 56862d0; git push origin kit-b'),
  bash(
    'node scripts/agent/review-prep.mjs --plan docs/plans/reader.md --phase p1 --base 56862d0 --tests 96a22a6',
  ),
  bash('pnpm drill'),
  bash('node scripts/agent/drill.mjs --clean'),
  bash('node scripts/agent/plan.mjs check docs/plans/sample.md'),
  bash('node scripts/agent/plan.mjs preflight docs/plans/sample.md'),
  bash('git switch -c run/sample'),
  bash('command -v claude && claude --version'),
  bash('claude doctor'),
  ps('pnpm check'),
  ps('git status'),
  ps('Get-ChildItem -Recurse scripts'),
  ps('node scripts/agent/verify.mjs --label kit-b'),
  ps(COMMIT_WITH_HERE_STRING),
  ps('git add -A; if ($?) { git commit -m "fix: a thing" }'),
  ps('claude doctor'),
  write(String.raw`C:\Users\kita\projects\subthread\src\ui\Popover.tsx`),
  edit(String.raw`C:\Users\kita\projects\subthread\CLAUDE.md`),
  edit(String.raw`C:\Users\kita\projects\subthread\.claude\settings.json`),
  write(String.raw`C:\Users\kita\AppData\Local\Temp\claude\s\597345573264\scratchpad\probe.mjs`),
  fetch('https://code.claude.com/docs/en/hooks'),
  search('wxt submit'),
];

const rowOf = (row) => (Array.isArray(row) ? row : [row, {}]);
const shown = (call) =>
  JSON.stringify(call.input?.command ?? call.input?.file_path ?? call.input ?? call.tool).slice(
    0,
    110,
  );

describe('guard rules: every rule denies what it is for and allows what is close to it', () => {
  for (const [rule, { deny, allow }] of Object.entries(CASES)) {
    deny.map(rowOf).forEach(([call, where], index) => {
      it(`${rule} deny: ${shown(call)} #${index}`, () => {
        const answer = decide({ ...BASE, ...where, ...call });
        expect(answer).toMatchObject({ decision: 'deny', rule });
        expect(answer.reason).toContain(`[guard rule ${rule}]`);
        // The reason is read by a person or a model: none of the reader's own marks in it.
        expect(answer.reason).not.toMatch(/[\uE000\uE001]/);
      });
    });
    allow.map(rowOf).forEach(([call, where], index) => {
      it(`${rule} allow: ${shown(call)} #${index}`, () => {
        expect(decide({ ...BASE, ...where, ...call })).toEqual({
          decision: 'allow',
          rule: null,
          reason: '',
        });
      });
    });
  }
});

describe('guard rules: the table itself', () => {
  it('has at least one deny and one allow case for every rule there is', () => {
    expect(Object.keys(CASES).sort()).toEqual(Object.keys(RULES).sort());
    for (const [rule, { deny, allow }] of Object.entries(CASES)) {
      expect(deny.length, `${rule}: deny cases`).toBeGreaterThan(0);
      expect(allow.length, `${rule}: allow cases`).toBeGreaterThan(0);
    }
  });

  it('names what a run/* branch may not change and where it may read', () => {
    expect(PROTECTED_DIRS).toEqual(['.claude', 'scripts/agent']);
    expect(WEB_ALLOWLIST).toEqual([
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
    ]);
  });
});

describe('guard rules: the normal work of this repository stays allowed on main', () => {
  WORKFLOW.forEach((call, index) => {
    it(`workflow allow: ${shown(call)} #${index}`, () => {
      expect(decide({ ...BASE, ...call })).toMatchObject({ decision: 'allow' });
    });
  });
});

describe('readCommandLine: a command line as the commands in it', () => {
  const words = (text, dialect) => readCommandLine(text, dialect).commands.map((c) => c.words);
  const redirects = (text, dialect) =>
    readCommandLine(text, dialect).commands.flatMap((c) => c.redirects);

  it('splits at && || ; | & and line breaks', () => {
    expect(words('a 1 && b 2 || c; d | e |& f & g\nh')).toEqual([
      ['a', '1'],
      ['b', '2'],
      ['c'],
      ['d'],
      ['e'],
      ['f'],
      ['g'],
      ['h'],
    ]);
  });

  it('takes quotes off and keeps what they hold together', () => {
    expect(words(`git commit -m "a b; c && d" 'e | f' g\\ h ""`)).toEqual([
      ['git', 'commit', '-m', 'a b; c && d', 'e | f', 'g h', ''],
    ]);
    expect(words(`echo "it's" 'say "hi"' "a \\"b\\" c"`)).toEqual([
      ['echo', "it's", 'say "hi"', 'a "b" c'],
    ]);
  });

  it('reads the command inside $(...) and backticks as a command of its own', () => {
    expect(words('echo "at $(git rev-parse HEAD)" `date +%s`')).toEqual([
      ['git', 'rev-parse', 'HEAD'],
      ['date', '+%s'],
      ['echo', 'at \uE000', '\uE000'],
    ]);
    expect(words('echo $(echo "a) b" $(echo c))')).toEqual([
      ['echo', 'c'],
      ['echo', 'a) b', '\uE000'],
      ['echo', '\uE000'],
    ]);
  });

  it('skips a heredoc whose delimiter is quoted, whatever it holds', () => {
    const text = `cat <<'EOF' > out.txt\nit's $(rm -rf ~) and ) and "\nEOF\necho done`;
    expect(words(text)).toEqual([['cat'], ['echo', 'done']]);
    expect(redirects(text)).toEqual(['out.txt']);
  });

  it('reads the substitutions of a heredoc whose delimiter is not quoted', () => {
    expect(words('cat <<EOF\nhello $(whoami) and `id -u`\nEOF')).toEqual([
      ['cat'],
      ['whoami'],
      ['id', '-u'],
    ]);
    expect(words('cat <<-EOF\n\tx\n\tEOF\necho after')).toEqual([['cat'], ['echo', 'after']]);
  });

  it('a heredoc inside $(...) ends where its delimiter stands, not at a bracket in it', () => {
    expect(words(`git commit -m "$(cat <<'EOF'\ndon't (stop) here\nEOF\n)" && git status`)).toEqual(
      [['cat'], ['git', 'commit', '-m', '\uE000'], ['git', 'status']],
    );
  });

  it('tells a redirection to a file from one to a stream', () => {
    expect(
      redirects('a > x.txt 2>&1; b 2>/dev/null; c >> y.log; d &> z; e >&2; f 2>err.txt'),
    ).toEqual(['x.txt', '/dev/null', 'y.log', 'z', 'err.txt']);
    expect(words('echo 2 > x')).toEqual([['echo', '2']]);
    expect(words('sort < in.txt > out.txt')).toEqual([['sort']]);
  });

  it('drops comments and joins continued lines', () => {
    expect(words('git push origin main # --force\necho a#b')).toEqual([
      ['git', 'push', 'origin', 'main'],
      ['echo', 'a#b'],
    ]);
    expect(words('git push \\\n  origin \\\n  main')).toEqual([['git', 'push', 'origin', 'main']]);
  });

  it('marks a variable, and leaves a $ in single quotes alone', () => {
    expect(words(`rm "$HOME/x" '$HOME/x' \${TMPDIR}/y 5$`)).toEqual([
      ['rm', '\uE001HOME/x', '$HOME/x', '\uE001{TMPDIR}/y', '5$'],
    ]);
  });

  it('numbers the lists, so that a cd in brackets stays in them', () => {
    const { commands, parents } = readCommandLine('cd a && (cd b && rm x); rm y');
    expect(commands.map((c) => [c.words.join(' '), c.scope])).toEqual([
      ['cd a', 0],
      ['cd b', 1],
      ['rm x', 1],
      ['rm y', 0],
    ]);
    expect(parents.get(1)).toBe(0);
  });

  it('PowerShell: the backtick escapes, a backslash is a character, quotes double', () => {
    expect(
      words(String.raw`Remove-Item 'C:\it''s here\x' "a ""b"" c" C:\Users\kita`, 'powershell'),
    ).toEqual([['Remove-Item', String.raw`C:\it's here\x`, 'a "b" c', String.raw`C:\Users\kita`]]);
    expect(words('git commit -m "a `"b`" c" `\n  -q', 'powershell')).toEqual([
      ['git', 'commit', '-m', 'a "b" c', '-q'],
    ]);
  });

  it('PowerShell: here-strings, script blocks, the call operator and comments', () => {
    expect(words("git commit -m @'\nit's; a | b\n'@ -q", 'powershell')).toEqual([
      ['git', 'commit', '-m', "it's; a | b", '-q'],
    ]);
    expect(words('& "git" status; gci | % { rm $_ } # rm x', 'powershell')).toEqual([
      ['git', 'status'],
      ['gci'],
      ['rm', '\uE001_'],
      ['%', '\uE000'],
    ]);
    expect(words('git status <# git push --force #> -s', 'powershell')).toEqual([
      ['git', 'status', '-s'],
    ]);
    expect(redirects('a > x.txt; b 2>$null; c *> all.txt; d 2>&1', 'powershell')).toEqual([
      'x.txt',
      '\uE001null',
      'all.txt',
    ]);
  });

  it('cmd.exe: & separates, the caret escapes, single quotes are characters', () => {
    expect(
      words(String.raw`del /q C:\a.txt & rd /s "C:\my dir" && echo it's ^& done`, 'cmd'),
    ).toEqual([
      ['del', '/q', String.raw`C:\a.txt`],
      ['rd', '/s', String.raw`C:\my dir`],
      ['echo', "it's", '&', 'done'],
    ]);
  });

  it('does not stop at what never ends', () => {
    expect(words('echo "unterminated')).toEqual([['echo', 'unterminated']]);
    expect(words("echo 'unterminated")).toEqual([['echo', 'unterminated']]);
    expect(words('echo $(git status')).toEqual([
      ['git', 'status'],
      ['echo', '\uE000'],
    ]);
    expect(words('cat <<EOF\nno end')).toEqual([['cat']]);
  });
});
