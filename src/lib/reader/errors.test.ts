import { describe, expect, it } from 'vitest';
import { classifyHandleError, classifyPdfError, ReaderError, toReaderError } from './errors';

const named = (name: string) => Object.assign(new Error('x'), { name });

describe('classifyPdfError', () => {
  it('recognises a password-protected file', () => {
    expect(classifyPdfError(named('PasswordException'))).toBe('password');
  });

  it('treats unreadable bytes as not a PDF or damaged', () => {
    expect(classifyPdfError(named('InvalidPDFException'))).toBe('invalid');
    expect(classifyPdfError(named('FormatError'))).toBe('invalid');
    expect(classifyPdfError(named('UnknownErrorException'))).toBe('invalid');
  });

  it('does not blame the file for anything else', () => {
    expect(classifyPdfError(new Error('Worker was destroyed'))).toBe('unknown');
    expect(classifyPdfError(named('AbortException'))).toBe('unknown');
    expect(classifyPdfError(undefined)).toBe('unknown');
    expect(classifyPdfError('boom')).toBe('unknown');
  });
});

describe('classifyHandleError', () => {
  it('recognises a file that moved or was deleted', () => {
    expect(classifyHandleError(new DOMException('gone', 'NotFoundError'))).toBe('missing');
  });

  it('recognises refused access', () => {
    expect(classifyHandleError(new DOMException('no', 'NotAllowedError'))).toBe('permission');
    expect(classifyHandleError(new DOMException('no', 'SecurityError'))).toBe('permission');
  });

  it('falls back to unknown', () => {
    expect(classifyHandleError(new DOMException('io', 'NotReadableError'))).toBe('unknown');
    expect(classifyHandleError(null)).toBe('unknown');
  });
});

describe('toReaderError', () => {
  it('wraps a foreign error with its kind and keeps the cause', () => {
    const cause = named('PasswordException');
    const error = toReaderError(cause, classifyPdfError);
    expect(error).toBeInstanceOf(ReaderError);
    expect(error.kind).toBe('password');
    expect(error.cause).toBe(cause);
  });

  it('passes a ReaderError through unchanged', () => {
    const original = new ReaderError('missing');
    expect(toReaderError(original, classifyPdfError)).toBe(original);
  });

  it('never puts a file name or document text in the message', () => {
    expect(new ReaderError('invalid').message).toBe('reader: invalid');
  });
});
