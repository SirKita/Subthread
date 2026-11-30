import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig } from 'wxt';
import preact from '@preact/preset-vite';

/**
 * src/lib/i18n.ts imports public/_locales/en/messages.json as the typed English fallback.
 * Serve it to the bundler without the translator "description" fields so each bundle carries
 * only the messages (types still come from the full file via tsc).
 */
const slimEnglishMessages = {
  name: 'subthread:slim-english-messages',
  enforce: 'pre' as const,
  async load(id: string) {
    if (!/[\\/]_locales[\\/]en[\\/]messages\.json$/.test(id)) return null;
    const full = JSON.parse(await readFile(id, 'utf8')) as Record<string, { message: string }>;
    const slim = Object.fromEntries(
      Object.entries(full).map(([key, entry]) => [key, { message: entry.message }]),
    );
    return JSON.stringify(slim);
  },
};

// public/ is copied into the build wholesale; these are for the Chrome Web Store dashboard
// (store icon, promo tile) or are design sources, and never ship inside the extension.
const DASHBOARD_ONLY = new Set(['icon/store-128.png', 'icon/promo-440x280.png', 'icon/source.svg']);

// pdf.js reads these at runtime from the extension's own origin (never a CDN): character maps,
// the 14 standard fonts, the wasm image decoders with their JavaScript fallbacks, the CMYK ICC
// profile, and every license file that travels with them. The QuickJS sandbox (PDF scripting)
// is left out: the reader never runs document JavaScript. From web/images only the icons of
// note and attachment annotations are needed; the rest belongs to pdf.js's own toolbar.
const PDFJS_DIR = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const PDFJS_ASSET_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
const pdfjsAssets = (): Array<{ absoluteSrc: string; relativeDest: string }> => [
  { absoluteSrc: join(PDFJS_DIR, 'LICENSE'), relativeDest: 'pdfjs/LICENSE' },
  ...PDFJS_ASSET_DIRS.flatMap((dir) =>
    readdirSync(join(PDFJS_DIR, dir))
      .filter((name) => !/quickjs/i.test(name))
      .map((name) => ({
        absoluteSrc: join(PDFJS_DIR, dir, name),
        relativeDest: `pdfjs/${dir}/${name}`,
      })),
  ),
  ...readdirSync(join(PDFJS_DIR, 'web', 'images'))
    .filter((name) => name.startsWith('annotation-'))
    .map((name) => ({
      absoluteSrc: join(PDFJS_DIR, 'web', 'images', name),
      relativeDest: `pdfjs/images/${name}`,
    })),
];

export default defineConfig({
  srcDir: 'src',
  vite: () => ({
    plugins: [preact(), slimEnglishMessages],
  }),
  hooks: {
    'build:publicAssets': (_wxt, files) => {
      for (let i = files.length - 1; i >= 0; i--) {
        const rel = files[i]!.relativeDest.replace(/\\/g, '/').replace(/^\.?\//, '');
        if (DASHBOARD_ONLY.has(rel)) files.splice(i, 1);
      }
      files.push(...pdfjsAssets());
    },
  },
  manifest: {
    // Name and description resolve from public/_locales/<lang>/messages.json; the English
    // values there must equal BRAND in src/lib/brand.ts (enforced by src/lib/i18n.test.ts).
    name: '__MSG_appName__',
    description: '__MSG_appDescription__',
    default_locale: 'en',
    permissions: ['storage'],
    host_permissions: ['https://api.anthropic.com/*'],
    // Chrome's MV3 default plus 'wasm-unsafe-eval': pdf.js decodes JPEG 2000, JBIG2 and ICC
    // colours with bundled WebAssembly. Without the key it falls back to JavaScript decoders
    // that are several times slower. This is not a permission and allows no remote code.
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    },
    action: {
      default_title: '__MSG_appName__',
    },
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
  },
});
