// @vitest-environment happy-dom
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { CTX, fakeSurface, RECT } from '../../tests/ui-harness';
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

  it('reset closes the toolbar and popover and leaves the UI ready for a new selection', async () => {
    const surface = fakeSurface();
    await act(() => {
      ui = mountUi(surface);
    });
    const paragraph = document.body.appendChild(document.createElement('p'));
    paragraph.textContent = 'some text with a needle';
    const getSelection = window.getSelection;
    window.getSelection = () =>
      ({
        anchorNode: paragraph.firstChild,
        isCollapsed: false,
        rangeCount: 1,
        toString: () => 'needle',
        getRangeAt: () => ({
          getBoundingClientRect: () => ({
            top: 10,
            bottom: 28,
            left: 10,
            right: 90,
            width: 80,
            height: 18,
          }),
        }),
      }) as unknown as Selection;
    try {
      const toolbar = () => ui!.host.shadowRoot!.querySelector('.st-toolbar');
      const show = async () => {
        await act(
          () => void document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })),
        );
        await new Promise((resolve) => setTimeout(resolve, 150));
        await act(() => {});
      };
      await show();
      expect(toolbar()).not.toBeNull();

      await act(() => ui!.reset());
      expect(toolbar()).toBeNull();

      await show();
      expect(toolbar()).not.toBeNull();
      expect(ui!.host.isConnected).toBe(true);
    } finally {
      window.getSelection = getSelection;
      paragraph.remove();
    }
  });

  it('unmount removes the host', async () => {
    await act(() => {
      ui = mountUi(fakeSurface());
    });
    await act(() => ui!.unmount());
    expect(document.querySelector(HOST_TAG)).toBeNull();
  });
});

describe('mountUi: isOpen', () => {
  let ui: MountedUi<typeof CTX> | undefined;

  afterEach(async () => {
    await act(() => ui?.unmount());
    ui = undefined;
  });

  it('says whether the toolbar or a popover is on screen', async () => {
    await act(() => {
      ui = mountUi(fakeSurface());
    });
    expect(ui!.isOpen()).toBe(false);
    await act(() => ui!.select(CTX, RECT));
    expect(ui!.host.shadowRoot!.querySelector('.st-toolbar')).not.toBeNull();
    expect(ui!.isOpen()).toBe(true);
    await act(() => ui!.reset());
    expect(ui!.isOpen()).toBe(false);
  });
});
