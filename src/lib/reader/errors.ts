// Why a PDF could not be opened, in the reader's own terms. The UI maps each kind to one plain
// message; nothing here carries file names or document text.

export type OpenErrorKind =
  /** Not a PDF, or damaged beyond what pdf.js can recover. */
  | 'invalid'
  /** Password-protected: not supported yet. */
  | 'password'
  /** A remembered file handle no longer leads to a file (moved, renamed or deleted). */
  | 'missing'
  /** The user did not grant read access to a remembered file. */
  | 'permission'
  | 'unknown';

export class ReaderError extends Error {
  constructor(
    readonly kind: OpenErrorKind,
    options?: ErrorOptions,
  ) {
    super(`reader: ${kind}`, options);
    this.name = 'ReaderError';
  }
}

const errorName = (error: unknown): string =>
  error && typeof error === 'object' && 'name' in error ? String(error.name) : '';

/** Classify a rejection from pdf.js's getDocument (matched by name: the classes cross a worker). */
export function classifyPdfError(error: unknown): OpenErrorKind {
  switch (errorName(error)) {
    case 'PasswordException':
      return 'password';
    case 'InvalidPDFException':
    case 'FormatError':
    case 'UnknownErrorException':
      return 'invalid';
    default:
      return 'unknown';
  }
}

/** Classify a rejection from a file handle (getFile, queryPermission, requestPermission). */
export function classifyHandleError(error: unknown): OpenErrorKind {
  switch (errorName(error)) {
    case 'NotFoundError':
      return 'missing';
    case 'NotAllowedError':
    case 'SecurityError':
      return 'permission';
    default:
      return 'unknown';
  }
}

export function toReaderError(error: unknown, classify: (error: unknown) => OpenErrorKind) {
  return error instanceof ReaderError ? error : new ReaderError(classify(error), { cause: error });
}
