import { describe, expect, it } from 'vitest';
import { relativeTime } from './relative-time';

const NOW = 1_800_000_000_000;
const ago = (ms: number): string => relativeTime(NOW - ms, NOW);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('relativeTime', () => {
  it('says "just now" under a minute, and for a clock that runs slightly ahead', () => {
    expect(ago(0)).toBe('just now');
    expect(ago(59_000)).toBe('just now');
    expect(ago(-5_000)).toBe('just now');
  });

  it('counts minutes, then hours', () => {
    expect(ago(MINUTE)).toBe('1m ago');
    expect(ago(59 * MINUTE)).toBe('59m ago');
    expect(ago(HOUR)).toBe('1h ago');
    expect(ago(23 * HOUR)).toBe('23h ago');
  });

  it('says "yesterday" for about a day and counts days from two', () => {
    expect(ago(DAY)).toBe('yesterday');
    expect(ago(35 * HOUR)).toBe('yesterday');
    expect(ago(2 * DAY)).toBe('2d ago');
    expect(ago(30 * DAY)).toBe('30d ago');
  });
});
