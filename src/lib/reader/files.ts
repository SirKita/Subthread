// Getting a PDF from the user: the file picker, a drop, or a remembered file handle. The reader
// keeps handles, never copies of files, so reopening a recent file may need one click to grant
// read access again.
import { classifyHandleError, ReaderError, toReaderError } from './errors';

export interface PickedFile {
  file: File;
  /** Present when the browser offered one (file picker, drop); absent for <input type="file">. */
  handle?: FileSystemFileHandle;
}

// File System Access API members that TypeScript's DOM library does not declare yet.
type ReadPermission = { mode: 'read' };
type PermissionedHandle = FileSystemFileHandle & {
  queryPermission(descriptor: ReadPermission): Promise<PermissionState>;
  requestPermission(descriptor: ReadPermission): Promise<PermissionState>;
};
type PickerWindow = Window & {
  showOpenFilePicker?(options: {
    multiple: boolean;
    excludeAcceptAllOption: boolean;
    types: Array<{ description: string; accept: Record<string, string[]> }>;
  }): Promise<FileSystemFileHandle[]>;
};
type HandleDropItem = DataTransferItem & {
  getAsFileSystemHandle?(): Promise<FileSystemHandle | null>;
};

export const PDF_MIME = 'application/pdf';
export const PDF_ACCEPT = `${PDF_MIME},.pdf`;

export function supportsFilePicker(): boolean {
  return typeof (window as PickerWindow).showOpenFilePicker === 'function';
}

/**
 * Ask for one PDF with the browser's file picker. Resolves null when the user cancels. Must be
 * called from a user gesture. `description` labels the file type in the dialog.
 */
export async function pickPdf(description: string): Promise<PickedFile | null> {
  const picker = (window as PickerWindow).showOpenFilePicker;
  if (!picker) return null;
  let handles: FileSystemFileHandle[];
  try {
    handles = await picker.call(window, {
      multiple: false,
      excludeAcceptAllOption: false,
      types: [{ description, accept: { [PDF_MIME]: ['.pdf'] } }],
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw toReaderError(error, classifyHandleError);
  }
  const handle = handles[0];
  if (!handle) return null;
  return { file: await readHandle(handle), handle };
}

/** True while a drag carries files (as opposed to text or links). */
export function dragHasFiles(transfer: DataTransfer | null): boolean {
  return !!transfer && Array.from(transfer.types).includes('Files');
}

/**
 * The first file of a drop, with its handle when the browser offers one that works. Read the
 * items synchronously inside the drop handler: the DataTransfer is emptied once the handler
 * returns.
 *
 * Chrome hands out a handle for any dropped file, but refuses to read through it later when
 * the file sits in a folder it protects (AppData and the temp folder inside it, system
 * folders). Such a handle is dropped here: remembering it would leave a recent file that can
 * never be reopened with a click.
 */
export function fileFromDrop(transfer: DataTransfer | null): Promise<PickedFile | null> {
  const item = Array.from(transfer?.items ?? []).find((entry) => entry.kind === 'file') as
    HandleDropItem | undefined;
  if (!item) return Promise.resolve(null);
  const file = item.getAsFile();
  const handlePromise = item.getAsFileSystemHandle?.().catch(() => null) ?? Promise.resolve(null);
  return handlePromise.then(async (handle) => {
    if (!file) return null;
    if (!handle || handle.kind !== 'file') return { file };
    const fileHandle = handle as FileSystemFileHandle;
    const readable = await fileHandle.getFile().then(
      () => true,
      () => false,
    );
    return readable ? { file, handle: fileHandle } : { file };
  });
}

async function readHandle(handle: FileSystemFileHandle): Promise<File> {
  try {
    return await handle.getFile();
  } catch (error) {
    throw toReaderError(error, classifyHandleError);
  }
}

/** Whether a remembered file can be read right now without asking the user. */
export async function canReadWithoutAsking(handle: FileSystemFileHandle): Promise<boolean> {
  try {
    return (await (handle as PermissionedHandle).queryPermission({ mode: 'read' })) === 'granted';
  } catch {
    return false;
  }
}

/**
 * Read a remembered file. With `ask`, a missing permission is requested (call from a click: the
 * browser shows its prompt only during a user gesture); without it, a missing permission
 * rejects with 'permission'. A file that moved or was deleted rejects with 'missing'.
 */
export async function fileFromHandle(handle: FileSystemFileHandle, ask: boolean): Promise<File> {
  const permissioned = handle as PermissionedHandle;
  try {
    let state = await permissioned.queryPermission({ mode: 'read' });
    if (state !== 'granted' && ask) state = await permissioned.requestPermission({ mode: 'read' });
    if (state !== 'granted') throw new ReaderError('permission');
  } catch (error) {
    throw toReaderError(error, classifyHandleError);
  }
  return readHandle(handle);
}
