import { describe, expect, it } from 'vitest';
import { docIdFor, isDocId } from './doc-id';

const bytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

describe('docIdFor', () => {
  // FIPS 180-4 example vectors for SHA-256.
  it('matches the published SHA-256 vector for "abc"', async () => {
    expect(await docIdFor(bytes('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('matches the published SHA-256 vector for the empty input', async () => {
    expect(await docIdFor(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('matches the published two-block vector', async () => {
    expect(await docIdFor(bytes('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('accepts an ArrayBuffer and gives the same id as the typed array over it', async () => {
    const data = bytes('%PDF-1.7 same bytes, same document');
    expect(await docIdFor(data.buffer)).toBe(await docIdFor(data));
  });

  it('changes when a single byte changes', async () => {
    const a = bytes('%PDF-1.7 document');
    const b = bytes('%PDF-1.7 documenT');
    expect(await docIdFor(a)).not.toBe(await docIdFor(b));
  });
});

describe('isDocId', () => {
  it('accepts 64 lowercase hex characters only', async () => {
    expect(isDocId(await docIdFor(bytes('abc')))).toBe(true);
    expect(isDocId('BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD')).toBe(false);
    expect(isDocId('ba7816bf')).toBe(false);
    expect(isDocId('z'.repeat(64))).toBe(false);
    expect(isDocId(undefined)).toBe(false);
  });
});
