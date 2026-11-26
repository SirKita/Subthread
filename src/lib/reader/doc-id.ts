// Document identity: the SHA-256 of the file's bytes, as lowercase hex. The same file is the
// same document under any name or path; an edited copy is a different one. (pdf.js's own
// fingerprint comes from the file's ID entry and can repeat across edited copies.)

export async function docIdFor(bytes: BufferSource): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let hex = '';
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** True for a string shaped like a docId (64 lowercase hex characters). */
export function isDocId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
