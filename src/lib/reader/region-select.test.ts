// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  boxBetween,
  isRegion,
  REGION_BAND_CLASS,
  REGION_MODE_CLASS,
  RegionSelect,
  type RegionPick,
} from './region-select';

/** A viewer with pages 600 x 800, stacked 1000 pixels apart, the first at (100, 50). */
function buildViewer(pageNumbers: number[]) {
  const container = document.body.appendChild(document.createElement('div'));
  container.className = 'rd-viewer';
  const pages = new Map<number, HTMLElement>();
  pageNumbers.forEach((number, index) => {
    const page = container.appendChild(document.createElement('div'));
    page.className = 'page';
    page.setAttribute('data-page-number', String(number));
    const top = 50 + index * 1000;
    page.getBoundingClientRect = () =>
      ({ left: 100, top, right: 700, bottom: top + 800, width: 600, height: 800 }) as DOMRect;
    for (const [key, value] of Object.entries({ clientWidth: 600, clientHeight: 800 })) {
      Object.defineProperty(page, key, { value });
    }
    // The canvas is what the mouse lands on while the text layer stands back.
    page.appendChild(document.createElement('canvas'));
    pages.set(number, page);
  });
  return { container, canvas: (number: number) => pages.get(number)!.firstElementChild!, pages };
}

const mouse = (target: EventTarget, type: string, x: number, y: number, button = 0): MouseEvent => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button,
  });
  target.dispatchEvent(event);
  return event;
};

describe('RegionSelect', () => {
  let viewer: ReturnType<typeof buildViewer>;
  let picks: RegionPick[];
  let modes: boolean[];
  let region: RegionSelect;
  /** What the rest of the page gets to see of the mouse: listeners below the window. */
  let seen: string[];
  const spy = (event: Event): void => void seen.push(event.type);

  beforeEach(() => {
    viewer = buildViewer([3, 4]);
    picks = [];
    modes = [];
    seen = [];
    region = new RegionSelect(viewer.container, {
      onPick: (pick) => picks.push(pick),
      onModeChange: (active) => modes.push(active),
    });
    for (const type of ['mousedown', 'mousemove', 'mouseup']) {
      document.addEventListener(type, spy, true);
    }
  });

  afterEach(() => {
    region.destroy();
    for (const type of ['mousedown', 'mousemove', 'mouseup']) {
      document.removeEventListener(type, spy, true);
    }
    document.body.innerHTML = '';
  });

  const drag = (page: number, from: [number, number], to: [number, number]): void => {
    mouse(viewer.canvas(page), 'mousedown', from[0], from[1]);
    mouse(viewer.canvas(page), 'mousemove', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
    mouse(viewer.canvas(page), 'mouseup', to[0], to[1]);
  };

  it('start switches the mode on, cancel off again', () => {
    expect(region.active).toBe(false);
    region.start();
    expect(region.active).toBe(true);
    expect(viewer.container.classList.contains(REGION_MODE_CLASS)).toBe(true);
    region.cancel();
    expect(region.active).toBe(false);
    expect(viewer.container.classList.contains(REGION_MODE_CLASS)).toBe(false);
    expect(modes).toEqual([true, false]);
  });

  it('a drag on a page picks that box on that page, and the mode ends', () => {
    region.start();
    drag(3, [200, 300], [450, 420]);
    expect(picks).toEqual([{ page: 3, box: { left: 200, top: 300, right: 450, bottom: 420 } }]);
    expect(region.active).toBe(false);
    expect(modes).toEqual([true, false]);
    expect(document.querySelector(`.${REGION_BAND_CLASS}`)).toBeNull();
  });

  it('works in every direction of the drag', () => {
    region.start();
    drag(3, [450, 420], [200, 300]);
    expect(picks[0]!.box).toEqual({ left: 200, top: 300, right: 450, bottom: 420 });
  });

  it('shows a band on the page while dragging, placed relative to the page', () => {
    region.start();
    mouse(viewer.canvas(4), 'mousedown', 200, 1300);
    mouse(viewer.canvas(4), 'mousemove', 320, 1390);
    const band = viewer.pages.get(4)!.querySelector<HTMLElement>(`.${REGION_BAND_CLASS}`)!;
    // Page 4 starts at (100, 1050).
    expect([band.style.left, band.style.top]).toEqual(['100px', '250px']);
    expect([band.style.width, band.style.height]).toEqual(['120px', '90px']);
    mouse(viewer.canvas(4), 'mouseup', 320, 1390);
    expect(picks[0]!.page).toBe(4);
  });

  it('keeps the drag from the rest of the page: no selection, no click-away', () => {
    region.start();
    const down = mouse(viewer.canvas(3), 'mousedown', 200, 300);
    mouse(viewer.canvas(3), 'mousemove', 300, 400);
    mouse(viewer.canvas(3), 'mouseup', 300, 400);
    expect(seen).toEqual([]);
    expect(down.defaultPrevented).toBe(true);
  });

  it('clips the box to the page the drag started on', () => {
    region.start();
    drag(3, [650, 800], [900, 1500]); // released far below and to the right, over page 4
    expect(picks).toEqual([{ page: 3, box: { left: 650, top: 800, right: 700, bottom: 850 } }]);
  });

  it('ignores a box smaller than 12 x 12 pixels and stays in the mode', () => {
    region.start();
    drag(3, [200, 300], [211, 400]); // 11 wide
    drag(3, [200, 300], [400, 311]); // 11 high
    expect(picks).toEqual([]);
    expect(region.active).toBe(true);
    drag(3, [200, 300], [212, 312]);
    expect(picks).toHaveLength(1);
  });

  it('Escape cancels, also in the middle of a drag', () => {
    region.start();
    mouse(viewer.canvas(3), 'mousedown', 200, 300);
    mouse(viewer.canvas(3), 'mousemove', 300, 400);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(region.active).toBe(false);
    expect(document.querySelector(`.${REGION_BAND_CLASS}`)).toBeNull();
    mouse(viewer.canvas(3), 'mouseup', 300, 400);
    expect(picks).toEqual([]);
  });

  it('a press between pages draws nothing, and the mode stays on', () => {
    region.start();
    const down = mouse(viewer.container, 'mousedown', 50, 900);
    mouse(viewer.container, 'mouseup', 400, 990);
    expect(picks).toEqual([]);
    expect(down.defaultPrevented).toBe(true);
    expect(region.active).toBe(true);
  });

  it('leaves a press outside the pages alone (the toolbar, a menu)', () => {
    const toolbar = document.body.appendChild(document.createElement('header'));
    region.start();
    const down = mouse(toolbar, 'mousedown', 10, 10);
    expect(down.defaultPrevented).toBe(false);
    expect(seen).toEqual(['mousedown']);
  });

  it('ignores the right mouse button', () => {
    region.start();
    mouse(viewer.canvas(3), 'mousedown', 200, 300, 2);
    mouse(viewer.canvas(3), 'mouseup', 400, 500, 2);
    expect(picks).toEqual([]);
  });

  it('does nothing while the mode is off', () => {
    drag(3, [200, 300], [450, 420]);
    expect(picks).toEqual([]);
    expect(seen).toEqual(['mousedown', 'mousemove', 'mouseup']);
  });

  it('toggle switches it on and off', () => {
    const onPick = vi.fn();
    const other = new RegionSelect(viewer.container, { onPick });
    other.toggle();
    expect(other.active).toBe(true);
    other.toggle();
    expect(other.active).toBe(false);
  });
});

describe('boxBetween and isRegion', () => {
  const bounds = { left: 0, top: 0, right: 100, bottom: 100 };

  it('orders the corners and clips to the bounds', () => {
    expect(boxBetween({ x: 80, y: 90 }, { x: 20, y: 10 }, bounds)).toEqual({
      left: 20,
      top: 10,
      right: 80,
      bottom: 90,
    });
    expect(boxBetween({ x: -30, y: 50 }, { x: 300, y: 500 }, bounds)).toEqual({
      left: 0,
      top: 50,
      right: 100,
      bottom: 100,
    });
  });

  it('a region is at least 12 pixels in both directions', () => {
    expect(isRegion({ left: 0, top: 0, right: 12, bottom: 12 })).toBe(true);
    expect(isRegion({ left: 0, top: 0, right: 11.9, bottom: 40 })).toBe(false);
    expect(isRegion({ left: 0, top: 0, right: 40, bottom: 11.9 })).toBe(false);
  });
});

describe('RegionSelect and the Escape order of the page', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('Escape leaves the mode on while the page says something else is to close first', () => {
    const viewer = buildViewer([1]);
    let popoverOpen = true;
    const region = new RegionSelect(viewer.container, {
      onPick: () => {},
      mayCancel: () => !popoverOpen,
    });
    region.start();
    const first = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(first);
    expect(region.active).toBe(true);
    // Not claimed either: the press belongs to whatever closes first.
    expect(first.defaultPrevented).toBe(false);

    popoverOpen = false;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(region.active).toBe(false);
    region.destroy();
  });
});
