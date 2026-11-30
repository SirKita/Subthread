import { useEffect, useRef, useState } from 'preact/hooks';
import { BRAND } from '../../lib/brand';
import { t, type MessageKey } from '../../lib/i18n';
import { sendGetConfig, sendOpenOptions } from '../../lib/messaging/protocol';
import {
  classifyHandleError,
  ReaderError,
  toReaderError,
  type OpenErrorKind,
} from '../../lib/reader/errors';
import {
  dragHasFiles,
  fileFromDrop,
  PDF_ACCEPT,
  pickPdf,
  supportsFilePicker,
  type PickedFile,
} from '../../lib/reader/files';
import { loadPdf, type LoadedPdf } from '../../lib/reader/pdf';
import { ReaderViewer, type ViewerStatus } from '../../lib/reader/viewer';
import { DEFAULT_ZOOM, shortcutFor, wheelZoomFactor } from '../../lib/reader/zoom';
import { EmptyState } from './EmptyState';
import { Close } from './icons';
import { Toolbar } from './Toolbar';

interface OpenDocument {
  name: string;
}

interface OpenFailure {
  kind: OpenErrorKind;
}

const ERROR_MESSAGES: Record<OpenErrorKind, MessageKey> = {
  invalid: 'readerErrorInvalid',
  password: 'readerErrorPassword',
  missing: 'readerErrorMissing',
  permission: 'readerErrorPermission',
  unknown: 'readerErrorUnknown',
};

export function App() {
  const [doc, setDoc] = useState<OpenDocument | null>(null);
  const [status, setStatus] = useState<ViewerStatus | null>(null);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<OpenFailure | null>(null);
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null);
  const [dragging, setDragging] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const viewerRef = useRef<ReaderViewer | null>(null);
  const loadedRef = useRef<LoadedPdf | null>(null);
  /** Counts open attempts so a slow one cannot replace a newer one. */
  const attemptRef = useRef(0);

  // ---- settings the reader may see (never the key), refreshed when the tab comes back ----
  useEffect(() => {
    const refresh = (): void => {
      void sendGetConfig()
        .then((config) => {
          if (!config) return;
          setHasApiKey(config.hasApiKey);
        })
        .catch(() => {});
    };
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // ---- the viewer, created once for the life of the page ----
  useEffect(() => {
    const viewer = new ReaderViewer(containerRef.current!, {
      onStatus: setStatus,
      onView: () => {},
    });
    viewerRef.current = viewer;

    return () => {
      viewer.destroy();
      void loadedRef.current?.destroy();
    };
  }, []);

  /** Open a PDF in this tab, replacing the current document. Resolves true when it is on screen. */
  async function open(picked: PickedFile): Promise<boolean> {
    const viewer = viewerRef.current;
    if (!viewer) return false;
    const attempt = ++attemptRef.current;
    const current = (): boolean => attempt === attemptRef.current;
    setOpening(true);
    setFailure(null);
    try {
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        bytes = new Uint8Array(await picked.file.arrayBuffer());
      } catch (error) {
        throw toReaderError(error, classifyHandleError);
      }
      const loaded = await loadPdf(bytes);
      if (!current()) {
        void loaded.destroy();
        return false;
      }

      // Replace what is on screen.
      viewer.close();
      void loadedRef.current?.destroy();
      loadedRef.current = loaded;
      viewer.open(loaded.doc, undefined);

      setDoc({ name: picked.file.name });
      setStatus(viewer.status());
      document.title = t('readerTitleDocument', [picked.file.name, BRAND.name]);
      viewer.focus();
      return true;
    } catch (error) {
      if (current()) setFailure({ kind: error instanceof ReaderError ? error.kind : 'unknown' });
      return false;
    } finally {
      if (current()) setOpening(false);
    }
  }

  // ---- ways to open ----

  /** The file picker, or the plain file input where the picker does not exist. */
  async function chooseFile(): Promise<void> {
    if (!supportsFilePicker()) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const picked = await pickPdf(t('readerFileType'));
      if (picked) await open(picked);
    } catch (error) {
      setFailure({ kind: error instanceof ReaderError ? error.kind : 'unknown' });
    }
  }

  // ---- keyboard, wheel, pinch, drop: page-wide ----
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const shortcut = shortcutFor(event);
      if (!shortcut) return;
      // Claimed in every state, so Ctrl with + and - never zoom the browser on this page.
      event.preventDefault();
      const viewer = viewerRef.current;
      if (shortcut === 'open') void chooseFile();
      else if (shortcut === 'zoom-in') viewer?.zoomStep(1);
      else if (shortcut === 'zoom-out') viewer?.zoomStep(-1);
      else viewer?.setZoom(DEFAULT_ZOOM);
    };
    const onWheel = (event: WheelEvent): void => {
      const factor = wheelZoomFactor(event);
      if (factor === null) return;
      event.preventDefault();
      viewerRef.current?.zoomAt(factor, event.clientX, event.clientY);
    };
    // A counter, because dragenter and dragleave also fire for every child element crossed.
    let depth = 0;
    const onDragEnter = (event: DragEvent): void => {
      if (!dragHasFiles(event.dataTransfer)) return;
      depth++;
      setDragging(true);
    };
    const onDragOver = (event: DragEvent): void => {
      if (!dragHasFiles(event.dataTransfer)) return;
      event.preventDefault(); // allow the drop
      event.dataTransfer!.dropEffect = 'copy';
    };
    const onDragLeave = (event: DragEvent): void => {
      if (!dragHasFiles(event.dataTransfer)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (event: DragEvent): void => {
      if (!dragHasFiles(event.dataTransfer)) return;
      event.preventDefault(); // otherwise Chrome navigates the tab to the dropped file
      depth = 0;
      setDragging(false);
      void fileFromDrop(event.dataTransfer).then((picked) => {
        if (picked) void open(picked);
      });
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
    // eslint note: the handlers reach state through refs, so one registration is enough.
  }, []);

  const showEmpty = !doc;

  return (
    <div class="rd-app">
      <Toolbar
        docName={doc?.name ?? null}
        status={doc ? status : null}
        onPage={(page) => viewerRef.current?.goToPage(page)}
        onPreviousPage={() => viewerRef.current?.previousPage()}
        onNextPage={() => viewerRef.current?.nextPage()}
        onZoomStep={(direction) => viewerRef.current?.zoomStep(direction)}
        onZoom={(zoom) => viewerRef.current?.setZoom(zoom)}
        onSpread={(spread) => viewerRef.current?.setSpread(spread)}
        onOpen={() => void chooseFile()}
        onSettings={sendOpenOptions}
        onDone={() => viewerRef.current?.focus()}
      />

      <main class="rd-stage">
        {/* pdf.js needs an absolutely positioned container with one child; both stay mounted. */}
        <div class="rd-viewer" ref={containerRef} tabIndex={0}>
          <div class="pdfViewer" />
        </div>

        {showEmpty && (
          <EmptyState
            hasApiKey={hasApiKey}
            onOpen={() => void chooseFile()}
            onSettings={sendOpenOptions}
          />
        )}

        {failure && (
          <div class="rd-error" role="alert">
            <span class="rd-error-text">{t(ERROR_MESSAGES[failure.kind])}</span>
            <button
              type="button"
              class="rd-button"
              title={t('readerErrorDismiss')}
              aria-label={t('readerErrorDismiss')}
              onClick={() => setFailure(null)}
            >
              <Close />
            </button>
          </div>
        )}

        {opening && (
          <div class="rd-opening" role="status">
            {t('readerOpening')}
          </div>
        )}

        {dragging && (
          <div class="rd-drop-overlay" aria-hidden="true">
            <span>{t('readerDropOverlay')}</span>
          </div>
        )}
      </main>

      {/* Fallback for browsers without showOpenFilePicker. */}
      <input
        ref={fileInputRef}
        type="file"
        accept={PDF_ACCEPT}
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = ''; // let the same file be chosen again
          if (file) void open({ file });
        }}
      />
    </div>
  );
}
