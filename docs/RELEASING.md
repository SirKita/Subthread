# Releasing

The steps of a store release, in order. Do not skip ahead: each step assumes the ones before it.
The texts for the dashboard are in `docs/STORE_LISTING.md`; the policy the listing links to is
`docs/PRIVACY.md`.

## 1. Version

- [ ] `version` in `package.json` is the new version. The manifest takes it from there.
- [ ] `docs/PRIVACY.md` is true of this version: every statement checked against the code, and
      "Last updated" is the day it last changed.
- [ ] `docs/STORE_LISTING.md` names this version, and its test instructions use the labels of
      this build.
- [ ] `README.md`, `CLAUDE.md` and `docs/architecture/` say what this version changed.
- [ ] `DEBUG` is `false` in `src/entrypoints/claude.content.ts` and `src/ui/input-guard.ts`.

## 2. `pnpm check`

- [ ] `pnpm check` passes: typecheck, lint and every unit test.

## 3. `pnpm check:chrome`

- [ ] `pnpm check:chrome` ends with no failed check. It builds this version and drives it in a
      real Chrome. A skipped check is acceptable only when it names an optional sample that is
      missing from `tests/chrome/samples/`.
- [ ] Everything is committed and the working tree is clean.

## 4. Zip

- [ ] `pnpm zip` writes `.output/subthread-<version>-chrome.zip`. Note its size.

## 5. Zip inspection

Unpack the zip into an empty folder outside the repository and look at what the store will get,
not at the build folder:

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

- [ ] `manifest.json` has the new `version`.
- [ ] `permissions` is exactly `["storage"]` and `host_permissions` is exactly
      `["https://api.anthropic.com/*"]`, as in the version the store has now. Compare the whole
      manifest with that version's and be able to explain every difference: it is what the
      reviewer compares.
- [ ] No source maps: no `.map` file and no `sourceMappingURL`.
- [ ] No test fixtures, docs or scripts: the top level holds only `_locales`, `assets`,
      `chunks`, `content-scripts`, `icon`, `pdfjs`, `background.js`, `manifest.json`,
      `options.html` and `reader.html`. There is no `.pdf`, `.md` or TypeScript file, and the
      only `.mjs` files are pdf.js's own worker and renderer in `assets/`
      (`pdf.worker.min-*.mjs`, `pdf.renderer.min-*.mjs`). The second `find` prints nothing.
- [ ] No API key. The only `sk-ant-` strings are `sk-ant-...`, the placeholder of the key field
      in Settings (once per locale catalog and once per bundle that carries the English
      fallback). Anything longer after `sk-ant-` is a key: stop and find out how it got there.
- [ ] The pdf.js license files are present, eleven of them: `pdfjs/LICENSE`,
      `pdfjs/cmaps/LICENSE`, `pdfjs/iccs/LICENSE`, two in `pdfjs/standard_fonts/` and six in
      `pdfjs/wasm/`.

## 6. Tag and push

- [ ] Tag the release commit with `v<version>` (and the phase tag, when the release ends a phase).
- [ ] `git push origin main --tags`.

## 7. Live privacy check

- [ ] Open the privacy policy URL from `docs/STORE_LISTING.md` in a private window. It shows
      the new policy with its "Last updated" date. The store listing links to this page, so the
      zip is not uploaded before it is right.

## 8. Dashboard upload

- [ ] Captures are in `docs/store/raw/`; `pnpm screenshots` wrote `docs/store/screenshot-N.png`
      without a warning about a small input.
- [ ] Upload the zip in the developer dashboard, then go through `docs/STORE_LISTING.md` field
      by field, and through its checklist.
- [ ] Submit for review. After approval, install from the store and try one side question on
      claude.ai and one in the PDF reader.
