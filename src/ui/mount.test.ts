// @vitest-environment happy-dom
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeSurface } from '../../tests/ui-harness';
import { HOST_TAG } from './dom';
import { mountUi, type MountedUi } from './mount';

describe('mountUi (extension pages)', () => {
  let ui: MountedUi | undefined;

  afterEach(async () => {
    await act(() => ui?.unmount());
    ui = undefined;
  });

  it('adds a plain shadow host with the content script tag and the shared stylesheet', async () => {
    await act(() => {
      ui = mountUi(fakeSurface());
    });
    const host = document.querySelector(HOST_TAG);
    expect(host).toBe(ui!.host);
    expect(host!.parentElement).toBe(document.body);
    expect(host!.shadowRoot!.mode).toBe('open');
    const css = host!.shadowRoot!.querySelector('style')!.textContent ?? '';
    expect(css).toContain('.st-popover');
    expect(css).toContain('--st-theme');
  });

  it('sets no theme attribute by default, so the UI follows the OS as on claude.ai', async () => {
    await act(() => {
      ui = mountUi(fakeSurface());
    });
    expect(ui!.host.hasAttribute('data-theme')).toBe(false);
  });

  it('forces a theme through data-theme, changes it live and can hand it back to the OS', async () => {
    await act(() => {
      ui = mountUi(fakeSurface(), { theme: 'dark' });
    });
    expect(ui!.host.getAttribute('data-theme')).toBe('dark');
    ui!.setTheme('light');
    expect(ui!.host.getAttribute('data-theme')).toBe('light');
    ui!.setTheme(null);
    expect(ui!.host.hasAttribute('data-theme')).toBe(false);
  });

  it('unmount removes the host', async () => {
    await act(() => {
      ui = mountUi(fakeSurface());
    });
    await act(() => ui!.unmount());
    expect(document.querySelector(HOST_TAG)).toBeNull();
  });
});
