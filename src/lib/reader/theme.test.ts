import { describe, expect, it } from 'vitest';
import type { ReaderTheme } from '../storage/settings';
import { nextTheme, resolveTheme } from './theme';

describe('resolveTheme', () => {
  it('follows the OS for "system"', () => {
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
  });

  it('lets an explicit choice win over the OS', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('dark', true)).toBe('dark');
  });
});

describe('nextTheme (the toolbar button)', () => {
  it.each([false, true])('first press flips what is on screen (OS dark: %s)', (systemDark) => {
    const before = resolveTheme('system', systemDark);
    const after = resolveTheme(nextTheme('system', systemDark), systemDark);
    expect(after).not.toBe(before);
  });

  it('cycles system, opposite of the OS, same as the OS, system on a light OS', () => {
    const seen: ReaderTheme[] = ['system'];
    for (let i = 0; i < 3; i++) seen.push(nextTheme(seen.at(-1)!, false));
    expect(seen).toEqual(['system', 'dark', 'light', 'system']);
  });

  it('cycles system, opposite of the OS, same as the OS, system on a dark OS', () => {
    const seen: ReaderTheme[] = ['system'];
    for (let i = 0; i < 3; i++) seen.push(nextTheme(seen.at(-1)!, true));
    expect(seen).toEqual(['system', 'light', 'dark', 'system']);
  });

  it('reaches every stored value from every other one', () => {
    for (const systemDark of [false, true]) {
      for (const start of ['system', 'light', 'dark'] as const) {
        const reached = new Set<ReaderTheme>();
        let theme: ReaderTheme = start;
        for (let i = 0; i < 3; i++) reached.add((theme = nextTheme(theme, systemDark)));
        expect([...reached].sort()).toEqual(['dark', 'light', 'system']);
      }
    }
  });
});
