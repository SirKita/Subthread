import { describe, expect, it } from 'vitest';
import { imageTokens, PAGE_IMAGE_LONG_EDGE, pageImageSize, toBase64 } from './page-image';

describe('imageTokens (ceil(width / 28) x ceil(height / 28))', () => {
  it('counts whole 28-pixel patches', () => {
    expect(imageTokens(28, 28)).toBe(1);
    expect(imageTokens(56, 28)).toBe(2);
    expect(imageTokens(280, 560)).toBe(200);
  });

  it('rounds each side up on its own', () => {
    expect(imageTokens(29, 28)).toBe(2);
    expect(imageTokens(29, 29)).toBe(4);
    expect(imageTokens(1, 1)).toBe(1);
  });

  it('matches the measured sizes from discovery', () => {
    expect(imageTokens(1108, 1568)).toBe(2240); // A4 page, long edge 1568
    expect(imageTokens(883, 1250)).toBe(1440); // same page, long edge 1250
    expect(imageTokens(1568, 938)).toBe(1904); // a wide figure
    expect(imageTokens(1212, 1568)).toBe(2464); // US letter scan
  });
});

describe('pageImageSize', () => {
  it('puts the long edge at 1568 px for a portrait page', () => {
    const a4 = pageImageSize(595, 842);
    expect(PAGE_IMAGE_LONG_EDGE).toBe(1568);
    expect([a4.width, a4.height]).toEqual([1108, 1568]);
    expect(a4.tokens).toBe(2240);
    expect(a4.scale).toBeCloseTo(1568 / 842);
  });

  it('puts the long edge at 1568 px for a landscape page', () => {
    const landscape = pageImageSize(792, 612);
    expect([landscape.width, landscape.height]).toEqual([1568, 1212]);
    expect(landscape.tokens).toBe(imageTokens(1568, 1212));
  });

  it('scales a small page up and a large page down to the same long edge', () => {
    expect(pageImageSize(200, 100).width).toBe(1568);
    expect(pageImageSize(5000, 10000).height).toBe(1568);
  });

  it('never exceeds 56 x 56 patches, so a page is at most 3,136 tokens', () => {
    for (const [w, h] of [
      [595, 842],
      [842, 595],
      [612, 792],
      [1000, 1000],
      [100, 3000],
    ] as const) {
      expect(pageImageSize(w, h).tokens).toBeLessThanOrEqual(56 * 56);
    }
    expect(pageImageSize(1000, 1000).tokens).toBe(3136);
  });

  it('accepts another long edge', () => {
    expect([pageImageSize(595, 842, 1250).width, pageImageSize(595, 842, 1250).height]).toEqual([
      883, 1250,
    ]);
  });
});

describe('toBase64', () => {
  it('encodes bytes, including a buffer larger than one chunk', () => {
    expect(toBase64(new Uint8Array([72, 105]))).toBe('SGk=');
    const big = new Uint8Array(100_000).map((_, i) => i % 251);
    expect(Buffer.from(toBase64(big), 'base64').equals(Buffer.from(big))).toBe(true);
  });
});
