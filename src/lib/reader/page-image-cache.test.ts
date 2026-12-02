import { describe, expect, it, vi } from 'vitest';
import type { PageImage } from './page-image';
import { createPageImageCache, PAGE_IMAGE_CACHE_SIZE } from './page-image-cache';

const image = (page: number, data = `bytes-${page}`): PageImage => ({
  page,
  mediaType: 'image/webp',
  data,
  width: 1108,
  height: 1568,
  tokens: 2240,
});

describe('createPageImageCache', () => {
  it('renders a page once and hands the very same image back', async () => {
    const cache = createPageImageCache();
    const render = vi.fn(async () => image(3));
    const first = await cache.get('doc', 3, render);
    const again = await cache.get('doc', 3, render);
    expect(render).toHaveBeenCalledTimes(1);
    expect(again).toBe(first);
  });

  it('two requests for a page that is still rendering share one rendering', async () => {
    const cache = createPageImageCache();
    const render = vi.fn(async () => image(3));
    const [a, b] = await Promise.all([cache.get('doc', 3, render), cache.get('doc', 3, render)]);
    expect(render).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it('keeps pages and documents apart', async () => {
    const cache = createPageImageCache();
    const a = await cache.get('doc-a', 1, async () => image(1, 'a1'));
    const b = await cache.get('doc-b', 1, async () => image(1, 'b1'));
    const c = await cache.get('doc-a', 2, async () => image(2, 'a2'));
    expect([a.data, b.data, c.data]).toEqual(['a1', 'b1', 'a2']);
    expect(cache.size).toBe(3);
  });

  it('holds the images of one full request and a few more', () => {
    expect(PAGE_IMAGE_CACHE_SIZE).toBeGreaterThan(20);
  });

  it('drops the page used longest ago when it is full', async () => {
    const cache = createPageImageCache(3);
    const renders: number[] = [];
    const get = (page: number) =>
      cache.get('doc', page, async () => {
        renders.push(page);
        return image(page);
      });
    await get(1);
    await get(2);
    await get(3);
    await get(1); // page 1 was just used: page 2 is now the oldest
    await get(4);
    expect(cache.size).toBe(3);
    await get(1);
    await get(3);
    expect(renders).toEqual([1, 2, 3, 4]);
    await get(2);
    expect(renders).toEqual([1, 2, 3, 4, 2]);
  });

  it('does not keep a rendering that failed', async () => {
    const cache = createPageImageCache();
    await expect(cache.get('doc', 5, () => Promise.reject(new Error('no canvas')))).rejects.toThrow(
      'no canvas',
    );
    expect(cache.size).toBe(0);
    expect((await cache.get('doc', 5, async () => image(5))).page).toBe(5);
  });

  it('clear empties it', async () => {
    const cache = createPageImageCache();
    await cache.get('doc', 1, async () => image(1));
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
