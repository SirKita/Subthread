// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { ReaderError } from './errors';
import {
  canReadWithoutAsking,
  dragHasFiles,
  fileFromDrop,
  fileFromHandle,
  pickPdf,
  supportsFilePicker,
} from './files';

const FILE = new File(['%PDF-1.4'], 'paper.pdf', { type: 'application/pdf' });

/** A stand-in for FileSystemFileHandle with a scripted permission state. */
function fakeHandle(options: {
  permission: PermissionState;
  afterRequest?: PermissionState;
  getFile?: () => Promise<File>;
}) {
  const handle = {
    kind: 'file' as const,
    name: FILE.name,
    queryPermission: vi.fn(async () => options.permission),
    requestPermission: vi.fn(async () => options.afterRequest ?? options.permission),
    getFile: vi.fn(options.getFile ?? (async () => FILE)),
  };
  return handle as typeof handle & FileSystemFileHandle;
}

const kindOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof ReaderError ? error.kind : error),
  );

describe('fileFromHandle', () => {
  it('reads a file whose access is still granted, without asking', async () => {
    const handle = fakeHandle({ permission: 'granted' });
    expect(await fileFromHandle(handle, false)).toBe(FILE);
    expect(handle.requestPermission).not.toHaveBeenCalled();
  });

  it('does not ask on its own: without access it rejects with "permission"', async () => {
    const handle = fakeHandle({ permission: 'prompt', afterRequest: 'granted' });
    expect(await kindOf(fileFromHandle(handle, false))).toBe('permission');
    expect(handle.requestPermission).not.toHaveBeenCalled();
    expect(handle.getFile).not.toHaveBeenCalled();
  });

  it('asks inside a click and reads the file once access is granted', async () => {
    const handle = fakeHandle({ permission: 'prompt', afterRequest: 'granted' });
    expect(await fileFromHandle(handle, true)).toBe(FILE);
    expect(handle.requestPermission).toHaveBeenCalledExactlyOnceWith({ mode: 'read' });
  });

  it('rejects with "permission" when the user declines', async () => {
    const handle = fakeHandle({ permission: 'prompt', afterRequest: 'denied' });
    expect(await kindOf(fileFromHandle(handle, true))).toBe('permission');
    expect(handle.getFile).not.toHaveBeenCalled();
  });

  it('rejects with "missing" when the file has moved or been deleted', async () => {
    const handle = fakeHandle({
      permission: 'granted',
      getFile: async () => {
        throw new DOMException('A requested file could not be found', 'NotFoundError');
      },
    });
    expect(await kindOf(fileFromHandle(handle, true))).toBe('missing');
  });

  it('rejects with "permission" when the browser refuses to show the prompt', async () => {
    const handle = fakeHandle({ permission: 'prompt' });
    handle.requestPermission.mockRejectedValue(
      new DOMException('User activation is required', 'SecurityError'),
    );
    expect(await kindOf(fileFromHandle(handle, true))).toBe('permission');
  });
});

describe('canReadWithoutAsking', () => {
  it('is true only for granted access and never throws', async () => {
    expect(await canReadWithoutAsking(fakeHandle({ permission: 'granted' }))).toBe(true);
    expect(await canReadWithoutAsking(fakeHandle({ permission: 'prompt' }))).toBe(false);
    expect(await canReadWithoutAsking(fakeHandle({ permission: 'denied' }))).toBe(false);
    const broken = fakeHandle({ permission: 'granted' });
    broken.queryPermission.mockRejectedValue(new Error('gone'));
    expect(await canReadWithoutAsking(broken)).toBe(false);
  });
});

describe('drops', () => {
  const transfer = (types: string[], items: unknown[] = []) =>
    ({ types, items }) as unknown as DataTransfer;

  it('tells a file drag from a text or link drag', () => {
    expect(dragHasFiles(transfer(['Files']))).toBe(true);
    expect(dragHasFiles(transfer(['text/plain', 'text/uri-list']))).toBe(false);
    expect(dragHasFiles(null)).toBe(false);
  });

  it('takes the first file with its handle when the browser offers one', async () => {
    const handle = fakeHandle({ permission: 'granted' });
    const items = [
      { kind: 'string', getAsFile: () => null },
      { kind: 'file', getAsFile: () => FILE, getAsFileSystemHandle: async () => handle },
    ];
    expect(await fileFromDrop(transfer(['Files'], items))).toEqual({ file: FILE, handle });
  });

  it('falls back to the plain file when no handle is offered or it fails', async () => {
    const plain = [{ kind: 'file', getAsFile: () => FILE }];
    expect(await fileFromDrop(transfer(['Files'], plain))).toEqual({ file: FILE });
    const failing = [
      {
        kind: 'file',
        getAsFile: () => FILE,
        getAsFileSystemHandle: async () => {
          throw new Error('not supported here');
        },
      },
    ];
    expect(await fileFromDrop(transfer(['Files'], failing))).toEqual({ file: FILE });
  });

  it('drops a handle Chrome will not read through later (a file in a protected folder)', async () => {
    const blocked = fakeHandle({
      permission: 'granted',
      getFile: async () => {
        throw new DOMException(
          'An attempt was made to break through the security policy of the user agent.',
          'SecurityError',
        );
      },
    });
    const items = [
      { kind: 'file', getAsFile: () => FILE, getAsFileSystemHandle: async () => blocked },
    ];
    expect(await fileFromDrop(transfer(['Files'], items))).toEqual({ file: FILE });
  });

  it('ignores a dropped folder handle and a drop without files', async () => {
    const folder = [
      {
        kind: 'file',
        getAsFile: () => FILE,
        getAsFileSystemHandle: async () => ({ kind: 'directory' }),
      },
    ];
    expect(await fileFromDrop(transfer(['Files'], folder))).toEqual({ file: FILE });
    expect(await fileFromDrop(transfer(['text/plain'], [{ kind: 'string' }]))).toBeNull();
    expect(await fileFromDrop(null)).toBeNull();
  });
});

describe('pickPdf', () => {
  type Picker = (options: unknown) => Promise<FileSystemFileHandle[]>;
  const install = (picker: Picker | undefined) => {
    (window as unknown as { showOpenFilePicker?: Picker }).showOpenFilePicker = picker;
  };

  it('reports whether the picker exists', () => {
    install(undefined);
    expect(supportsFilePicker()).toBe(false);
    install(async () => []);
    expect(supportsFilePicker()).toBe(true);
  });

  it('asks for one PDF and returns the file with its handle', async () => {
    const handle = fakeHandle({ permission: 'granted' });
    const picker = vi.fn<Picker>(async () => [handle]);
    install(picker);
    expect(await pickPdf('PDF documents')).toEqual({ file: FILE, handle });
    expect(picker).toHaveBeenCalledExactlyOnceWith({
      multiple: false,
      excludeAcceptAllOption: false,
      types: [{ description: 'PDF documents', accept: { 'application/pdf': ['.pdf'] } }],
    });
  });

  it('resolves null when the user cancels the dialog', async () => {
    install(async () => {
      throw new DOMException('The user aborted a request.', 'AbortError');
    });
    expect(await pickPdf('PDF documents')).toBeNull();
  });
});
