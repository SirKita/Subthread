// The shared stylesheet's theming, read as text. Colours themselves are compared in a real
// browser (tests/chrome/claude.mjs); this pins the mechanism the reader relies on.
import { describe, expect, it } from 'vitest';
import css from './styles.css?inline';

/** The text between the braces that follow `opening`, for every place `opening` occurs. */
function blocks(opening: string): string[] {
  const found: string[] = [];
  let from = 0;
  for (;;) {
    const start = css.indexOf(opening, from);
    if (start === -1) return found;
    const open = css.indexOf('{', start);
    let depth = 0;
    let end = open;
    for (; end < css.length; end++) {
      if (css[end] === '{') depth++;
      else if (css[end] === '}' && --depth === 0) break;
    }
    found.push(css.slice(open + 1, end));
    from = end;
  }
}

const compact = (text: string): string => text.replace(/\s+/g, ' ').trim();

describe('styles.css theming', () => {
  it('follows the OS by default: light, and dark under prefers-color-scheme', () => {
    expect(css).toMatch(/:host\s*\{\s*--st-theme:\s*light;?\s*\}/);
    const media = blocks('@media (prefers-color-scheme: dark)');
    expect(media).toHaveLength(1);
    expect(compact(media[0]!)).toMatch(/^:host\s*\{\s*--st-theme:\s*dark;?\s*\}$/);
  });

  it('lets a data-theme attribute on the host force either theme', () => {
    expect(compact(blocks(":host([data-theme='light'])")[0]!)).toMatch(/^--st-theme:\s*light;?$/);
    expect(compact(blocks(":host([data-theme='dark'])")[0]!)).toMatch(/^--st-theme:\s*dark;?$/);
    // The attribute rules outrank the media query by specificity, wherever they stand.
    expect(css.indexOf(":host([data-theme='dark'])")).toBeGreaterThan(
      css.indexOf('@media (prefers-color-scheme: dark)'),
    );
  });

  it('keeps every dark rule in a container style query on the theme, none in a media query', () => {
    const dark = blocks('@container style(--st-theme: dark)');
    expect(dark).toHaveLength(2);
    expect(dark.join('\n')).toContain('.st-popover');
    expect(dark.join('\n')).toContain('.st-sources a');
    // Dark colours appear nowhere outside those blocks.
    let rest = css;
    for (const block of dark) rest = rest.replace(block, '');
    expect(rest).not.toContain('#262626');
    expect(rest).not.toContain('#ececec');
  });

  it('never keys a rule directly off the theme attribute except to set the variable', () => {
    const uses = css.match(/data-theme/g) ?? [];
    // Two rules, plus the mention in the explanatory comment.
    expect(uses.length).toBeLessThanOrEqual(3);
  });
});
