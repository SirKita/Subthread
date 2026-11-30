import { describe, expect, it } from 'vitest';
import {
  contextLevelForTokens,
  DEFAULT_READER_CONTEXT,
  DEFAULT_SETTINGS,
  getSettings,
  isReaderTheme,
  normalizeReaderContext,
  onSettingsChanged,
  READER_CONTEXT_STOPS,
  READER_THEMES,
  readerContextStop,
  setSettings,
  tokensForContextLevel,
  type Settings,
} from './settings';

describe('settings', () => {
  it('returns defaults when storage is empty', async () => {
    const settings = await getSettings();
    expect(settings).toEqual({
      apiKey: '',
      model: 'claude-haiku-5-5',
      maxContextTokens: 8000,
      webSearch: true,
      readerTheme: 'system',
      readerContext: 2,
    });
  });

  it('merges partial updates with existing values', async () => {
    await setSettings({ apiKey: 'sk-ant-test' });
    await setSettings({ maxContextTokens: 4000 });

    const settings = await getSettings();
    expect(settings).toEqual({
      apiKey: 'sk-ant-test',
      model: DEFAULT_SETTINGS.model,
      maxContextTokens: 4000,
      webSearch: true,
      readerTheme: 'system',
      readerContext: 2,
    });
  });

  it('fires onSettingsChanged and supports unsubscribe', async () => {
    const seen: Settings[] = [];
    const unsubscribe = onSettingsChanged((s) => seen.push(s));

    await setSettings({ apiKey: 'sk-ant-live' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({
      apiKey: 'sk-ant-live',
      model: DEFAULT_SETTINGS.model,
      maxContextTokens: DEFAULT_SETTINGS.maxContextTokens,
      webSearch: true,
      readerTheme: 'system',
      readerContext: 2,
    });

    unsubscribe();
    await setSettings({ apiKey: 'sk-ant-later' });
    expect(seen).toHaveLength(1);
  });
});

describe('reader theme setting', () => {
  it('stores a chosen theme and keeps the other settings', async () => {
    await setSettings({ apiKey: 'sk-ant-test' });
    await setSettings({ readerTheme: 'dark' });
    const settings = await getSettings();
    expect(settings.readerTheme).toBe('dark');
    expect(settings.apiKey).toBe('sk-ant-test');
  });

  it('recognises exactly the three theme values', () => {
    expect(READER_THEMES).toEqual(['system', 'light', 'dark']);
    for (const theme of READER_THEMES) expect(isReaderTheme(theme)).toBe(true);
    for (const other of ['auto', 'Dark', '', null, undefined, 1]) {
      expect(isReaderTheme(other)).toBe(false);
    }
  });
});

describe('reader context setting (PDF context slider)', () => {
  it('has six stops: 1, 3, 5, 10 and 20 pages, and the whole document', () => {
    expect(READER_CONTEXT_STOPS).toEqual([1, 3, 5, 10, 20, 'all']);
  });

  it('defaults to five pages', async () => {
    expect(DEFAULT_READER_CONTEXT).toBe(2);
    expect(DEFAULT_SETTINGS.readerContext).toBe(2);
    expect(readerContextStop((await getSettings()).readerContext)).toBe(5);
  });

  it('maps each index to its stop', () => {
    expect([0, 1, 2, 3, 4, 5].map(readerContextStop)).toEqual([1, 3, 5, 10, 20, 'all']);
  });

  it('stores an index and keeps the other settings', async () => {
    await setSettings({ apiKey: 'sk-ant-test' });
    await setSettings({ readerContext: 5 });
    const settings = await getSettings();
    expect(readerContextStop(settings.readerContext)).toBe('all');
    expect(settings.apiKey).toBe('sk-ant-test');
  });

  it('falls back to the default for anything that is not one of the six indexes', () => {
    for (const bad of [-1, 6, 2.5, Number.NaN, '3', null, undefined, {}]) {
      expect(normalizeReaderContext(bad), String(bad)).toBe(2);
      expect(readerContextStop(bad)).toBe(5);
    }
    for (const good of [0, 1, 2, 3, 4, 5]) expect(normalizeReaderContext(good)).toBe(good);
  });
});

describe('context levels (five slider stops)', () => {
  it('maps exact token counts to their level index', () => {
    expect(contextLevelForTokens(2000)).toBe(0);
    expect(contextLevelForTokens(4000)).toBe(1);
    expect(contextLevelForTokens(8000)).toBe(2);
    expect(contextLevelForTokens(16000)).toBe(3);
    expect(contextLevelForTokens(32000)).toBe(4);
  });

  it('maps any stored number to the nearest level, rounding ties up', () => {
    expect(contextLevelForTokens(0)).toBe(0);
    expect(contextLevelForTokens(3000)).toBe(1); // tie 2000/4000 -> larger
    expect(contextLevelForTokens(5000)).toBe(1);
    expect(contextLevelForTokens(6000)).toBe(2); // tie 4000/8000 -> larger
    expect(contextLevelForTokens(10_000)).toBe(2);
    expect(contextLevelForTokens(12_000)).toBe(3); // tie 8000/16000 -> larger
    expect(contextLevelForTokens(24_000)).toBe(4); // tie 16000/32000 -> larger
    expect(contextLevelForTokens(20_000)).toBe(3);
    expect(contextLevelForTokens(100_000)).toBe(4);
  });

  it('round-trips level indexes to token counts, defaulting out-of-range', () => {
    expect(tokensForContextLevel(0)).toBe(2000);
    expect(tokensForContextLevel(1)).toBe(4000);
    expect(tokensForContextLevel(2)).toBe(8000);
    expect(tokensForContextLevel(3)).toBe(16000);
    expect(tokensForContextLevel(4)).toBe(32000);
    expect(tokensForContextLevel(99)).toBe(DEFAULT_SETTINGS.maxContextTokens);
  });
});
