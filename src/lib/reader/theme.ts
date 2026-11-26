// Reader theme: the stored choice ('system', 'light' or 'dark') resolved against the OS setting.
import type { ReaderTheme } from '../storage/settings';

export type ResolvedTheme = 'light' | 'dark';

/** The theme to paint: an explicit choice wins, 'system' follows prefers-color-scheme. */
export function resolveTheme(setting: ReaderTheme, systemDark: boolean): ResolvedTheme {
  if (setting === 'system') return systemDark ? 'dark' : 'light';
  return setting;
}

/**
 * The toolbar's theme button: the first press flips what is on screen, the second pins the
 * theme the OS currently has, the third returns to following the OS. All three stored values
 * stay reachable from one button, and the first press always has a visible effect.
 */
export function nextTheme(setting: ReaderTheme, systemDark: boolean): ReaderTheme {
  const system: ResolvedTheme = systemDark ? 'dark' : 'light';
  const opposite: ResolvedTheme = systemDark ? 'light' : 'dark';
  if (setting === 'system') return opposite;
  return setting === opposite ? system : 'system';
}
