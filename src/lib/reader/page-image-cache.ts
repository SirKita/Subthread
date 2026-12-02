// Rendered page images, kept for a while in memory. Two reasons: a page asked about twice is
// rendered once, and the second request carries the very same bytes, so the API can read the
// pages from its prompt cache (an image encoded again is not guaranteed to come out identical).
import type { PageImage } from './page-image';

/** Enough for the 20 images of one request and a few neighbours; about 10 MB at the worst. */
export const PAGE_IMAGE_CACHE_SIZE = 32;

export interface PageImageCache {
  /** The cached image of that page, or the result of `render`, which is then kept. */
  get(docId: string, page: number, render: () => Promise<PageImage>): Promise<PageImage>;
  clear(): void;
  readonly size: number;
}

/** Least recently used first out. A failed render is not kept. */
export function createPageImageCache(capacity: number = PAGE_IMAGE_CACHE_SIZE): PageImageCache {
  // A Map remembers insertion order: re-inserting on use keeps the oldest entry first.
  const entries = new Map<string, Promise<PageImage>>();
  return {
    get(docId, page, render) {
      const key = `${docId}:${page}`;
      let image = entries.get(key);
      if (image) {
        entries.delete(key);
      } else {
        const pending = render();
        pending.catch(() => {
          if (entries.get(key) === pending) entries.delete(key);
        });
        image = pending;
      }
      entries.set(key, image);
      while (entries.size > Math.max(1, capacity)) {
        entries.delete(entries.keys().next().value!);
      }
      return image;
    },
    clear: () => entries.clear(),
    get size() {
      return entries.size;
    },
  };
}
