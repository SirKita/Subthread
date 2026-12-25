# Releasing

The steps of a store release, in order. Do not skip ahead: each step assumes the ones before it.
The texts for the dashboard are in `docs/STORE_LISTING.md`; the policy the listing links to is
`docs/PRIVACY.md`.

Step 3 is a script, `scripts/agent/release-check.mjs`. It checks the commit, runs every check,
builds the zip and inspects it, and it never tags, pushes or uploads anything. Every other step
stays with a person: the version and the documents (1, 2), the manifest comparison (4), the tag
(5), the privacy page (6), the screenshots and the store upload (7) and the checks after
approval (8).

## 1. Version (by hand)

- [ ] `version` in `package.json` is the new version. The manifest takes it from there.
- [ ] `docs/PRIVACY.md` is true of this version: every statement checked against the code, and
      "Last updated" is the day it last changed.
- [ ] `docs/STORE_LISTING.md` names this version, and its test instructions use the labels of
      this build.
- [ ] `README.md`, `CLAUDE.md` and `docs/architecture/` say what this version changed.
- [ ] `DEBUG` is `false` in `src/entrypoints/claude.content.ts` and `src/ui/input-guard.ts`.

## 2. Commit and push (by hand)

- [ ] Everything is committed on `main` and pushed: `git push origin main`. No tag yet: the
      release check refuses a version whose tag exists.

## 3. Release check (scripted)

- [ ] Run release-check: `node scripts/agent/release-check.mjs`. It ends with one line,
      `release-check PASS <version> at <commit>: …`. Anything else is a `FAIL` line with every
      problem listed under it: fix them and run it again.

It takes several minutes and does, in this order, what used to be four steps by hand:

1. **The cheap checks**, all of them before anything slow. The working tree is clean; the
   branch is `main`; HEAD equals `origin/main` after a `git fetch origin`; no tag `v<version>`
   exists, in this repository or on origin. If any fails, all failures are listed and nothing
   else runs.
2. **`pnpm check` and `pnpm check:chrome`**, through
   `node scripts/agent/verify.mjs --label release-<version>`: typecheck, lint, the formatting
   check and the unit tests, then the real-Chrome suites against a build of this commit. A
   Chrome check that fails is run once more. One that fails twice fails the release check; one
   that passes the second time is named as flaky and does not. A skipped check is accepted only
   when it names an optional sample that is missing from `tests/chrome/samples/`.
3. **The zip**: `pnpm zip` writes `.output/subthread-<version>-chrome.zip`.
4. **The zip inspection.** The script reads the zip itself, what the store will get, not the
   build folder, and requires:
   - `manifest.json` has the new `version`; `permissions` is exactly `["storage"]` and
     `host_permissions` is exactly `["https://api.anthropic.com/*"]`; there are no optional
     permissions of either kind.
   - No source maps: no `.map` file and no `sourceMappingURL` in any file.
   - No test fixtures, docs or scripts: the top level holds only `_locales`, `assets`,
     `chunks`, `content-scripts`, `icon`, `pdfjs`, `background.js`, `manifest.json`,
     `options.html` and `reader.html`. There is no `.pdf`, `.md` or TypeScript file, and the
     only `.mjs` files are pdf.js's own worker and renderer in `assets/`
     (`pdf.worker.min-*.mjs`, `pdf.renderer.min-*.mjs`). No path contains `fixture`, `readme`
     or a `test`, `doc` or `script` folder.
   - No API key. The only `sk-ant-` strings are `sk-ant-...`, the placeholder of the key field
     in Settings (once per locale catalog and once per bundle that carries the English
     fallback). Anything else after `sk-ant-` is taken for a key: find out how it got there.
   - The pdf.js license files are present, eleven of them: `pdfjs/LICENSE`,
     `pdfjs/cmaps/LICENSE`, `pdfjs/iccs/LICENSE`, two in `pdfjs/standard_fonts/` and six in
     `pdfjs/wasm/`.

On PASS it writes `.agent/release-check.json`: the commit, the version, the SHA-256 of the zip,
the Chrome version the checks ran in and the time. A run that fails removes that file. The evidence is in
`.agent/verify/release-<version>/`: one raw log per step, `summary.json`, and what each Chrome
check did. `docs/architecture/agent.md` says how the scripts work and why.

The inspection by hand, for when a result has to be looked at, is these commands on the
unpacked zip; the script does the same on the files in the zip:

```sh
unzip -q .output/subthread-<version>-chrome.zip -d /tmp/subthread-zip
cd /tmp/subthread-zip
cat manifest.json
find . -type f | wc -l
find . -iname '*.map'; grep -rl sourceMappingURL .
find . -iname '*.pdf' -o -iname '*.md' -o -iname '*.mjs' -o -iname '*.ts' -o -iname '*.tsx'
find . -type f | grep -iE 'fixture|/tests?/|/docs?/|/scripts?/|readme'
grep -rhoE 'sk-ant-[A-Za-z0-9._-]*' . | sort | uniq -c
find . -iname '*licen*' | sort
```

## 4. What the script cannot judge (by hand)

- [ ] Compare the whole `manifest.json` of the zip with that of the version the store has now
      and be able to explain every difference: it is what the reviewer compares. The script
      holds the permissions and the version to their values; it does not know the last
      published manifest.
- [ ] Note the size of the zip.

## 5. Tag and push (by hand)

- [ ] Tag the commit that passed (`sha` in `.agent/release-check.json`) with `v<version>` (and
      the phase tag, when the release ends a phase).
- [ ] `git push origin main --tags`.

## 6. Live privacy check (by hand)

- [ ] Open the privacy policy URL from `docs/STORE_LISTING.md` in a private window. It shows
      the new policy with its "Last updated" date. The store listing links to this page, so the
      zip is not uploaded before it is right.

## 7. Dashboard upload (by hand)

- [ ] Captures are in `docs/store/raw/`; `pnpm screenshots` wrote `docs/store/screenshot-N.png`
      without a warning about a small input.
- [ ] Upload the zip that was checked (its SHA-256 is `zipSha256` in
      `.agent/release-check.json`) in the developer dashboard, then go through
      `docs/STORE_LISTING.md` field by field, and through its checklist.
- [ ] Submit for review.

## 8. After approval (by hand)

- [ ] Install from the store and try one side question on claude.ai and one in the PDF reader.
