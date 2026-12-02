import { useEffect, useRef, useState } from 'preact/hooks';
import { BRAND } from '../../lib/brand';
import { t, type MessageKey } from '../../lib/i18n';
import { sendGetConfig, sendOpenOptions, sendSetReaderTheme } from '../../lib/messaging/protocol';
import {
  clearDocuments,
  deleteDocument,
  getDocument,
  listDocuments,
  putDocument,
  saveView,
  type DocRecord,
} from '../../lib/reader/db';
import { docIdFor, isDocId } from '../../lib/reader/doc-id';
import {
  classifyHandleError,
  ReaderError,
  toReaderError,
  type OpenErrorKind,
} from '../../lib/reader/errors';
import {
  canReadWithoutAsking,
  dragHasFiles,
  fileFromDrop,
  fileFromHandle,
  PDF_ACCEPT,
  pickPdf,
  supportsFilePicker,
  type PickedFile,
} from '../../lib/reader/files';
import {
  IDLE_FIND,
  initialFindQuery,
  unsearchablePages,
  type FindStatus,
} from '../../lib/reader/find-state';
import { createFullText, type FullText } from '../../lib/reader/full-text';
import { MarksLayer } from '../../lib/reader/marks-layer';
import {
  currentOutlineId,
  readOutlineOpen,
  writeOutlineOpen,
  type OutlineNode,
} from '../../lib/reader/outline';
import { loadPdf, type LoadedPdf } from '../../lib/reader/pdf';
import { regionContext } from '../../lib/reader/region';
import { RegionSelect } from '../../lib/reader/region-select';
import type { DocumentContext } from '../../lib/reader/selection';
import {
  escapeTarget,
  isMacPlatform,
  readerKey,
  type EscapeState,
} from '../../lib/reader/shortcuts';
import { marksOf, readShowMarks, writeShowMarks } from '../../lib/reader/thread-marks';
import { nextTheme, resolveTheme } from '../../lib/reader/theme';
import { createDocumentHistory, type DocumentThread } from '../../lib/reader/document-history';
import { createDocumentSurface } from '../../lib/reader/document-surface';
import { createViewSaver, normalizeView, type ViewSaver } from '../../lib/reader/view-state';
import { ReaderViewer, type ViewerStatus } from '../../lib/reader/viewer';
import { DEFAULT_ZOOM, wheelZoomFactor } from '../../lib/reader/zoom';
import { readerContextStop, type ReaderTheme } from '../../lib/storage/settings';
import { isOwnUiEvent } from '../../ui/dom';
import { mountUi, type MountedUi } from '../../ui/mount';
import { snapshotRect } from '../../ui/types';
import { EmptyState } from './EmptyState';
import { FindBar } from './FindBar';
import { Close } from './icons';
import { Outline } from './Outline';
import { ShortcutsDialog } from './ShortcutsDialog';
import { applyTheme, systemDarkQuery } from './theme-dom';
import { Toolbar } from './Toolbar';

interface OpenDocument {
  docId: string;
  name: string;
}

interface OpenFailure {
  kind: OpenErrorKind;
  /** The recent file that failed, when the failure came from the recent files list. */
  docId?: string;
}

const ERROR_MESSAGES: Record<OpenErrorKind, MessageKey> = {
  invalid: 'readerErrorInvalid',
  password: 'readerErrorPassword',
  missing: 'readerErrorMissing',
  permission: 'readerErrorPermission',
  unknown: 'readerErrorUnknown',
};

/** The tab remembers its document in the URL fragment, so a reload can reopen it. */
const HASH_PREFIX = '#doc=';

function docIdFromHash(): string | null {
  const value = location.hash.startsWith(HASH_PREFIX)
    ? location.hash.slice(HASH_PREFIX.length)
    : '';
  return isDocId(value) ? value : null;
}

function rememberInHash(docId: string | null): void {
  history.replaceState(null, '', docId ? HASH_PREFIX + docId : location.pathname);
}

/** The find bar as the page keeps it. */
interface FindBarState {
  open: boolean;
  query: string;
  matchCase: boolean;
  /** Bumped each time the bar is asked for, so its input takes the focus again. */
  focusToken: number;
}

/** The key was pressed in a text field: a letter is a letter there, not a shortcut. */
function isTyping(event: KeyboardEvent): boolean {
  const target = event.target;
  return target instanceof Element && target.closest('input, textarea, select') !== null;
}

/** Focus is in a text field of the reader's own chrome other than the find bar's. */
function inOtherField(): boolean {
  const active = document.activeElement;
  return (
    active instanceof HTMLElement &&
    active.matches('input, textarea') &&
    active.closest('.rd-find') === null
  );
}

export function App({ initialTheme }: { initialTheme: ReaderTheme }) {
  const [doc, setDoc] = useState<OpenDocument | null>(null);
  const [status, setStatus] = useState<ViewerStatus | null>(null);
  /** True until the page has decided whether a reload can reopen its document. */
  const [starting, setStarting] = useState(true);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<OpenFailure | null>(null);
  const [recents, setRecents] = useState<DocRecord[]>([]);
  /** A document a reload could not reopen: shown first in the recent files. */
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null);
  const [theme, setTheme] = useState<ReaderTheme>(initialTheme);
  const [systemDark, setSystemDark] = useState(() => systemDarkQuery().matches);
  const [dragging, setDragging] = useState(false);
  /** The crosshair mode of "Select region" is on. */
  const [regionMode, setRegionMode] = useState(false);
  const [find, setFind] = useState<FindBarState>({
    open: false,
    query: '',
    matchCase: false,
    focusToken: 0,
  });
  /** The same, for the handlers that are registered once. */
  const findRef = useRef(find);
  const [findStatus, setFindStatus] = useState<FindStatus>(IDLE_FIND);
  /** The outline sidebar is wanted (remembered); it shows while a document is open. */
  const [outlineOpen, setOutlineOpen] = useState(() => readOutlineOpen());
  const outlineOpenRef = useRef(outlineOpen);
  /** The outline of one document, and the page of each entry once those are known. */
  const [outline, setOutline] = useState<{
    docId: string;
    nodes: OutlineNode[];
    pages: Map<string, number> | null;
  } | null>(null);
  /** The list of keyboard shortcuts is open. */
  const [helpOpen, setHelpOpen] = useState(false);
  const helpOpenRef = useRef(false);
  /** "N scanned pages can't be searched", said once per document. */
  const [scannedNote, setScannedNote] = useState<number | null>(null);
  const scannedSaidRef = useRef(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const viewerRef = useRef<ReaderViewer | null>(null);
  const loadedRef = useRef<LoadedPdf | null>(null);
  const saverRef = useRef<ViewSaver | null>(null);
  const docIdRef = useRef<string | null>(null);
  const docNameRef = useRef<string | null>(null);
  /** The shared Explain / Ask toolbar and popover, mounted over the reader. */
  const uiRef = useRef<MountedUi<DocumentContext> | null>(null);
  const regionRef = useRef<RegionSelect | null>(null);
  /** Saved side questions are marked on the pages ("Show marks"). */
  const [showMarks, setShowMarks] = useState(() => readShowMarks());
  const showMarksRef = useRef(showMarks);
  const marksRef = useRef<{ redraw(): void; reload(): Promise<void>; clear(): void } | null>(null);
  /**
   * The open document's file handle. Chrome keeps read access to a file only while some page
   * still holds a handle to it, so holding it here keeps access alive for as long as the
   * document is on screen (for example for a second reader tab that reopens the same file).
   */
  const handleRef = useRef<FileSystemFileHandle | null>(null);
  /** The text of every page of the open document, read in the background (full-text.ts). */
  const fullTextRef = useRef<FullText | null>(null);
  /** "PDF context" is set to the whole document. */
  const topStopRef = useRef(false);
  /** Counts open attempts so a slow one cannot replace a newer one. */
  const attemptRef = useRef(0);

  // ---- theme: the stored choice against the OS, live ----
  useEffect(() => {
    const query = systemDarkQuery();
    const onChange = (): void => setSystemDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const resolved = resolveTheme(theme, systemDark);
    applyTheme(theme, resolved);
    // The popover follows the reader's theme, not the OS.
    uiRef.current?.setTheme(resolved);
  }, [theme, systemDark]);

  // ---- settings the reader may see (never the key), refreshed when the tab comes back ----
  useEffect(() => {
    const refresh = (): void => {
      void sendGetConfig()
        .then((config) => {
          if (!config) return;
          setHasApiKey(config.hasApiKey);
          setTheme(config.readerTheme);
          topStopRef.current = readerContextStop(config.readerContext) === 'all';
          readAhead();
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
    const saver = createViewSaver((view) => {
      const docId = docIdRef.current;
      if (docId) void saveView(docId, view).catch(() => {});
    });
    saverRef.current = saver;
    const viewer = new ReaderViewer(containerRef.current!, {
      onStatus: setStatus,
      onView: (view) => saver.schedule(view),
    });
    viewerRef.current = viewer;

    viewer.onFind((status) => {
      setFindStatus(status);
      // Known once the first search has read every page; said once, while the bar is open.
      const unsearchable = unsearchablePages(status);
      if (unsearchable !== null && !scannedSaidRef.current && findRef.current.open) {
        scannedSaidRef.current = true;
        setScannedNote(unsearchable);
      }
    });

    // Saved side questions of the open document. Opening one from the list scrolls to it.
    const history = createDocumentHistory({
      reveal: (thread) => {
        const rect = thread.ctx.rects[0];
        if (!rect) return;
        viewer.revealRect(thread.ctx.page, rect);
        // The popover opens at the thread's marker, as after a click on it; while marks are
        // hidden there is none, and the passage itself is where it goes.
        const at = marks.pinRect(thread.id) ?? viewer.rectOnScreen(thread.ctx.page, rect);
        return at ? snapshotRect(at) : undefined;
      },
    });

    // What is drawn over the pages: the saved threads of the open document (there is no other
    // store of marks) and the selection a question is being asked about.
    let threads: DocumentThread[] = [];
    let pending: DocumentContext | null = null;
    const marks = new MarksLayer(viewer, {
      // A margin marker: its thread opens in the popover, anchored at the marker.
      onOpen: (id, rect) => {
        const thread = threads.find((entry) => entry.id === id);
        if (thread) ui.openThread(thread, snapshotRect(rect));
      },
    });
    const redraw = (): void => marks.set(marksOf(threads, pending, showMarksRef.current));
    const reload = async (): Promise<void> => {
      const docId = docIdRef.current;
      const listed = docId ? await history.list(docId).catch(() => []) : [];
      if (docId !== docIdRef.current) return; // another document was opened meanwhile
      threads = listed;
      redraw();
    };
    // Saved, deleted or cleared: the marks follow at once.
    history.onChange((docId) => {
      if (docId === docIdRef.current) void reload();
    });
    marksRef.current = {
      redraw,
      reload,
      clear: () => {
        threads = [];
        redraw();
      },
    };

    // The whole text of the open document, for "Whole document" questions (related pages).
    const fullText = createFullText();
    fullTextRef.current = fullText;

    // Side questions: a text selection on a page gets the shared toolbar and popover.
    const ui = mountUi(
      createDocumentSurface(
        {
          container: containerRef.current!,
          current: () => {
            const doc = loadedRef.current?.doc;
            const docId = docIdRef.current;
            const name = docNameRef.current;
            return doc && docId && name !== null ? { docId, name, doc } : null;
          },
          toPdfRects: (page, rects) => viewer.toPdfRects(page, rects),
          onViewChange: (listener) => viewer.onViewChange(listener),
          showPending: (ctx) => {
            pending = ctx;
            redraw();
          },
        },
        { history, fullText },
      ),
      { theme: resolveTheme(theme, systemDark) },
    );
    uiRef.current = ui;

    // "Select region": a rectangle dragged on a page gets the same toolbar a text selection gets.
    const region = new RegionSelect(containerRef.current!, {
      onModeChange: setRegionMode,
      // Escape closes the innermost thing first: a popover goes before the crosshair mode.
      mayCancel: () => escapeTarget(escapeState()) === 'region',
      onPick: ({ page, box }) => {
        const docId = docIdRef.current;
        const [rect] = viewer.toPdfRects(page, [box]);
        if (!docId || !rect) return;
        ui.select(regionContext(docId, page, rect), {
          ...box,
          width: box.right - box.left,
          height: box.bottom - box.top,
        });
      },
    });
    regionRef.current = region;

    const flush = (): void => {
      if (document.visibilityState === 'hidden') saver.flush();
    };
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', saver.flush);

    void start();

    return () => {
      document.removeEventListener('visibilitychange', flush);
      window.removeEventListener('pagehide', saver.flush);
      saver.flush();
      region.destroy();
      ui.unmount();
      marks.destroy();
      fullText.close();
      viewer.destroy();
      void loadedRef.current?.destroy();
    };
    // eslint note: runs once; start() reads only refs and the URL.
  }, []);

  /**
   * With "Whole document" selected, read the text of the open document in the background, so a
   * question about a document too large to send whole finds its related pages without a wait.
   */
  function readAhead(): void {
    const doc = loadedRef.current?.doc;
    const docId = docIdRef.current;
    if (topStopRef.current && doc && docId) fullTextRef.current?.start({ docId, doc });
  }

  /** After a load or reload: reopen this tab's document if access is still granted. */
  async function start(): Promise<void> {
    const wanted = docIdFromHash();
    try {
      const stored = await listDocuments();
      setRecents(stored);
      const record = wanted ? stored.find((entry) => entry.docId === wanted) : undefined;
      if (record?.handle && (await canReadWithoutAsking(record.handle))) {
        const file = await fileFromHandle(record.handle, false);
        if (await open({ file, handle: record.handle }, { quiet: true })) return;
      }
      // Not reopened: the empty state, with that document first in the recent files.
      setPinnedId(record ? record.docId : null);
      if (!record) rememberInHash(null);
    } catch {
      // The store or the file is unavailable: start empty, the user can open a file.
    } finally {
      setStarting(false);
    }
  }

  async function refreshRecents(): Promise<void> {
    setRecents(await listDocuments().catch(() => []));
  }

  /**
   * Open a PDF in this tab, replacing the current document. Resolves true when it is on screen.
   * `quiet` suppresses the error message (a reload falls back to the empty state instead).
   */
  async function open(
    picked: PickedFile,
    options: { quiet?: boolean; fromRecent?: string } = {},
  ): Promise<boolean> {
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
      // Identity first: pdf.js takes the buffer away when it starts parsing.
      const docId = await docIdFor(bytes);
      const loaded = await loadPdf(bytes);
      if (!current()) {
        void loaded.destroy();
        return false;
      }
      const stored = await getDocument(docId).catch(() => undefined);

      // Replace what is on screen. The old position is saved before its document goes, and a
      // popover about the old document closes with it.
      saverRef.current?.flush();
      regionRef.current?.cancel();
      uiRef.current?.reset();
      // A search belongs to the document it ran in.
      updateFind({ ...findRef.current, open: false, query: '' });
      scannedSaidRef.current = false;
      setScannedNote(null);
      viewer.close();
      fullTextRef.current?.close();
      void loadedRef.current?.destroy();
      loadedRef.current = loaded;
      docIdRef.current = docId;
      docNameRef.current = picked.file.name;
      viewer.open(loaded.doc, stored?.view);
      // The marks of the old document go; those of this one come with its threads.
      marksRef.current?.clear();
      void marksRef.current?.reload();

      const pageCount = loaded.doc.numPages;
      const handle = picked.handle ?? stored?.handle;
      handleRef.current = handle ?? null;
      const record: DocRecord = {
        docId,
        name: picked.file.name,
        size: picked.file.size,
        pageCount,
        lastOpened: Date.now(),
        view: normalizeView(stored?.view, pageCount),
        ...(handle ? { handle } : {}),
      };
      // Reading must work even if the store does not: a failed write only loses "recent".
      await putDocument(record).catch(() => {});
      // The file behind a recent entry has changed on disk: its old entry describes bytes
      // that no longer exist.
      if (options.fromRecent && options.fromRecent !== docId) {
        await deleteDocument(options.fromRecent).catch(() => {});
      }

      // After the record is stored: the text that is read goes to that document's cache.
      readAhead();
      setDoc({ docId, name: record.name });
      setStatus(viewer.status());
      setPinnedId(null);
      rememberInHash(docId);
      document.title = t('readerTitleDocument', [record.name, BRAND.name]);
      viewer.focus();
      return true;
    } catch (error) {
      if (current() && !options.quiet) {
        setFailure({
          kind: error instanceof ReaderError ? error.kind : 'unknown',
          docId: options.fromRecent,
        });
      }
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

  /** A click on a recent file. Runs inside the click, so the browser may ask for access. */
  async function openRecent(record: DocRecord): Promise<void> {
    if (!record.handle) {
      // No handle was ever offered for this file: the user has to point at it again.
      await chooseFile();
      return;
    }
    try {
      const file = await fileFromHandle(record.handle, true);
      await open({ file, handle: record.handle }, { fromRecent: record.docId });
    } catch (error) {
      setFailure({
        kind: error instanceof ReaderError ? error.kind : 'unknown',
        docId: record.docId,
      });
    } finally {
      await refreshRecents();
    }
  }

  async function removeRecent(docId: string): Promise<void> {
    await deleteDocument(docId).catch(() => {});
    if (failure?.docId === docId) setFailure(null);
    if (pinnedId === docId) {
      setPinnedId(null);
      rememberInHash(null);
    }
    await refreshRecents();
  }

  async function clearRecents(): Promise<void> {
    await clearDocuments().catch(() => {});
    setPinnedId(null);
    setFailure(null);
    rememberInHash(null);
    await refreshRecents();
  }

  // ---- outline ----

  // Read when the sidebar is first shown for a document, not before: most documents are read
  // without it.
  useEffect(() => {
    if (!doc || !outlineOpen || outline?.docId === doc.docId) return;
    const viewer = viewerRef.current;
    if (!viewer) return;
    const docId = doc.docId;
    let stale = false;
    void viewer
      .outline()
      .then(async (nodes) => {
        if (stale) return;
        setOutline({ docId, nodes, pages: null });
        // Where each entry leads, so the section being read can be marked.
        const pages = await viewer.outlinePages(nodes);
        if (!stale) setOutline({ docId, nodes, pages });
      })
      .catch(() => {
        if (!stale) setOutline({ docId, nodes: [], pages: null });
      });
    return () => {
      stale = true;
    };
    // eslint note: the outline itself is what this effect loads; it must not rerun for it.
  }, [doc?.docId, outlineOpen]);

  /** The toolbar button or O: show or hide the sidebar, remembered for the next visit. */
  function toggleOutline(): void {
    const next = !outlineOpenRef.current;
    outlineOpenRef.current = next;
    setOutlineOpen(next);
    writeOutlineOpen(next);
  }

  // ---- find ----

  function updateFind(next: FindBarState): void {
    findRef.current = next;
    setFind(next);
  }

  /**
   * Ctrl/Cmd+F or the toolbar button. A short selection becomes the query; otherwise the bar
   * comes back with what was searched for last.
   */
  function openFind(): void {
    const viewer = viewerRef.current;
    if (!viewer?.hasDocument) return;
    const current = findRef.current;
    const selected = initialFindQuery(window.getSelection()?.toString() ?? '');
    const query = selected ?? current.query;
    updateFind({ ...current, open: true, query, focusToken: current.focusToken + 1 });
    // A bar that was already open and gets no new query keeps its search as it is.
    if (query !== '' && (selected !== null || !current.open)) {
      viewer.find(query, { matchCase: current.matchCase });
    }
  }

  /** Close the bar and clear the highlights. What was typed is kept for the next time. */
  function closeFind(): void {
    const current = findRef.current;
    if (!current.open) return;
    updateFind({ ...current, open: false });
    setScannedNote(null);
    viewerRef.current?.closeFind();
    viewerRef.current?.focus();
  }

  function typeFind(query: string): void {
    const current = findRef.current;
    updateFind({ ...current, query });
    viewerRef.current?.find(query, { matchCase: current.matchCase, typing: true });
  }

  /** Enter, F3 or the arrows of the bar. From a closed bar, F3 first brings the bar back. */
  function stepFind(previous: boolean): void {
    if (!findRef.current.open) openFind();
    else viewerRef.current?.findAgain(previous);
  }

  function toggleMatchCase(): void {
    const current = findRef.current;
    const next = { ...current, matchCase: !current.matchCase };
    updateFind(next);
    if (next.query !== '') viewerRef.current?.find(next.query, { matchCase: next.matchCase });
  }

  /** What is open that Escape could close, innermost first (see escapeTarget). */
  function showHelp(open: boolean): void {
    helpOpenRef.current = open;
    setHelpOpen(open);
    if (!open) viewerRef.current?.focus();
  }

  function escapeState(): EscapeState {
    return {
      help: helpOpenRef.current,
      menu: document.querySelector('.rd-menu-list') !== null,
      field: inOtherField(),
      popover: uiRef.current?.isOpen() ?? false,
      region: regionRef.current?.active ?? false,
      find: findRef.current.open,
    };
  }

  // ---- keyboard, wheel, pinch, drop: page-wide ----
  useEffect(() => {
    // Escape closes one thing per press. The menus, the popover and the crosshair mode hear
    // the key themselves; this handler runs before them (window, capture) and only acts when
    // none of them is what the press is for.
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      const target = escapeTarget(escapeState());
      if (target === 'help') {
        event.preventDefault();
        showHelp(false);
      } else if (target === 'find') {
        event.preventDefault();
        closeFind();
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      // A single letter is a shortcut only while nothing is being typed: not in a text field of
      // the reader, and not anywhere in the popover.
      const key = readerKey(event, isTyping(event) || isOwnUiEvent(event));
      if (!key) return;
      const viewer = viewerRef.current;
      const finding = key === 'find' || key === 'find-next' || key === 'find-previous';
      const letter = key === 'region' || key === 'outline';
      // Without a document there is nothing of ours to search, draw on or outline: the browser
      // keeps its keys.
      if ((finding || letter) && !viewer?.hasDocument) return;
      // Claimed in every state, so Ctrl with + and - never zoom the browser on this page.
      event.preventDefault();
      // While the popover has the keyboard the reader does nothing with it.
      if (isOwnUiEvent(event)) return;
      // Nor while the list of shortcuts is in front of everything.
      if (helpOpenRef.current) return;
      if (key === 'region') {
        // R starts the mode; leaving it is Escape or the toolbar button.
        if (!event.repeat && !regionRef.current?.active) toggleRegionMode();
      } else if (key === 'outline') {
        if (!event.repeat) toggleOutline();
      } else if (key === 'find') openFind();
      else if (finding) stepFind(key === 'find-previous');
      // Nor while the find bar has it, except for the find keys themselves.
      else if ((event.target as Element | null)?.closest?.('.rd-find')) return;
      else if (key === 'open') void chooseFile();
      else if (key === 'zoom-in') viewer?.zoomStep(1);
      else if (key === 'zoom-out') viewer?.zoomStep(-1);
      else viewer?.setZoom(DEFAULT_ZOOM);
    };
    const onWheel = (event: WheelEvent): void => {
      const factor = wheelZoomFactor(event);
      if (factor === null) return;
      event.preventDefault();
      if (isOwnUiEvent(event)) return; // a pinch over the popover does not zoom the document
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

    window.addEventListener('keydown', onEscape, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('keydown', onEscape, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
    // eslint note: the handlers reach state through refs, so one registration is enough.
  }, []);

  /** The toolbar button: into the crosshair mode, or out of it again. */
  function toggleRegionMode(): void {
    const region = regionRef.current;
    if (!region || !viewerRef.current?.hasDocument) return;
    // A text selection left on the page would only confuse what is being asked about.
    if (!region.active) window.getSelection()?.removeAllRanges();
    region.toggle();
  }

  /** "Show marks" in the layout menu: remembered for the next visit. */
  function toggleMarks(): void {
    const next = !showMarksRef.current;
    showMarksRef.current = next;
    setShowMarks(next);
    writeShowMarks(next);
    marksRef.current?.redraw();
  }

  function cycleTheme(): void {
    const next = nextTheme(theme, systemDark);
    setTheme(next);
    sendSetReaderTheme(next);
  }

  const orderedRecents = pinnedId
    ? [...recents].sort((a, b) => Number(b.docId === pinnedId) - Number(a.docId === pinnedId))
    : recents;
  const showEmpty = !doc && !starting;
  const shownOutline = doc && outline?.docId === doc.docId ? outline : null;

  return (
    <div class="rd-app">
      <Toolbar
        docName={doc?.name ?? null}
        status={doc ? status : null}
        theme={theme}
        onPage={(page) => viewerRef.current?.goToPage(page)}
        onPreviousPage={() => viewerRef.current?.previousPage()}
        onNextPage={() => viewerRef.current?.nextPage()}
        onZoomStep={(direction) => viewerRef.current?.zoomStep(direction)}
        onZoom={(zoom) => viewerRef.current?.setZoom(zoom)}
        onSpread={(spread) => viewerRef.current?.setSpread(spread)}
        onTheme={cycleTheme}
        regionMode={regionMode}
        onRegion={toggleRegionMode}
        showMarks={showMarks}
        onShowMarks={toggleMarks}
        find={{ on: find.open, onToggle: () => (findRef.current.open ? closeFind() : openFind()) }}
        outline={{ on: outlineOpen, onToggle: toggleOutline }}
        onShortcuts={() => showHelp(true)}
        onOpen={() => void chooseFile()}
        onSettings={sendOpenOptions}
        onDone={() => viewerRef.current?.focus()}
      />

      <div class="rd-body">
        {doc && outlineOpen && (
          <Outline
            nodes={shownOutline?.nodes ?? null}
            currentId={
              shownOutline?.pages && status
                ? currentOutlineId(shownOutline.nodes, shownOutline.pages, status.page)
                : null
            }
            onGo={(node) => {
              void viewerRef.current?.goToOutline(node);
              viewerRef.current?.focus();
            }}
          />
        )}
        <main class="rd-stage">
          {/* pdf.js needs an absolutely positioned container with one child; both stay mounted. */}
          <div class="rd-viewer" ref={containerRef} tabIndex={0}>
            <div class="pdfViewer" />
          </div>

          {find.open && doc && (
            <FindBar
              query={find.query}
              matchCase={find.matchCase}
              status={findStatus}
              scannedNote={scannedNote}
              focusToken={find.focusToken}
              onQuery={typeFind}
              onStep={stepFind}
              onMatchCase={toggleMatchCase}
              onClose={closeFind}
            />
          )}

          {showEmpty && (
            <EmptyState
              recents={orderedRecents}
              hasApiKey={hasApiKey}
              onOpen={() => void chooseFile()}
              onOpenRecent={(record) => void openRecent(record)}
              onRemoveRecent={(docId) => void removeRecent(docId)}
              onClearRecents={() => void clearRecents()}
              onSettings={sendOpenOptions}
            />
          )}

          {failure && (
            <div class="rd-error" role="alert">
              <span class="rd-error-text">{t(ERROR_MESSAGES[failure.kind])}</span>
              {failure.kind === 'missing' && failure.docId && (
                <button
                  type="button"
                  class="rd-secondary"
                  onClick={() => void removeRecent(failure.docId!)}
                >
                  {t('readerRecentRemove')}
                </button>
              )}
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
      </div>

      {helpOpen && (
        <ShortcutsDialog mac={isMacPlatform(navigator.platform)} onClose={() => showHelp(false)} />
      )}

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
