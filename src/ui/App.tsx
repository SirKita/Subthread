import { useEffect, useRef, useState } from 'preact/hooks';
import type { Mode } from '../lib/api/prompts';
import type { ThreadRecord } from '../lib/history/surface-history';
import type { UiController } from './controller';
import { isOwnUiEvent, isSelectionInOwnUi } from './dom';
import { Popover } from './Popover';
import type { Surface, SurfaceContext } from './surface';
import { Toolbar } from './Toolbar';
import type { AnchorRect } from './types';
import { snapshotRect } from './types';

const SELECTION_DEBOUNCE_MS = 100;

interface ToolbarState<C> {
  ctx: C;
  rect: AnchorRect;
  /** Born from a text selection (and gone with it), not from a command of the page. */
  fromSelection: boolean;
}

type PopoverState<C> =
  | { id: number; kind: 'selection'; mode: Mode; ctx: C; rect: AnchorRect }
  | { id: number; kind: 'thread'; thread: ThreadRecord<C>; rect: AnchorRect }
  | { id: number; kind: 'history' };

interface Props<C extends SurfaceContext> {
  /** The page this UI runs on: selection adapter, request builder, history, guard mode. */
  surface: Surface<C>;
  /** Commands from the page (see controller.ts). Absent on claude.ai. */
  controller?: UiController<C>;
}

export function App<C extends SurfaceContext>({ surface, controller }: Props<C>) {
  const [toolbar, setToolbar] = useState<ToolbarState<C> | null>(null);
  const [popover, setPopover] = useState<PopoverState<C> | null>(null);
  // What the open popover is about; it changes when a saved thread is opened inside it.
  const [popoverCtx, setPopoverCtx] = useState<C | null>(null);
  const nextId = useRef(0);

  // Tell the surface what the UI is about: the popover's context, or else the toolbar's.
  const activeCtx = popover ? popoverCtx : (toolbar?.ctx ?? null);
  useEffect(() => {
    surface.onActiveContext?.(activeCtx);
  }, [surface, activeCtx]);
  useEffect(() => () => surface.onActiveContext?.(null), [surface]);

  useEffect(() => {
    let debounce: number | undefined;

    // No usable selection: the toolbar of a selection goes. A toolbar the page asked for (a
    // region drawn on a PDF page) never had one and stays: this runs a moment after any
    // mouse release, including the one on the page's own button that started the drawing.
    const dropSelectionToolbar = (): void =>
      setToolbar((current) => (current?.fromSelection ? null : current));

    const showToolbarForSelection = () => {
      const selection = window.getSelection();
      // Never offer Explain/Ask for text selected inside our own popover.
      if (!selection || isSelectionInOwnUi(selection)) {
        dropSelectionToolbar();
        return;
      }
      const ctx = surface.adapter.extract(selection);
      if (!ctx) {
        dropSelectionToolbar();
        return;
      }
      // Capture context and rect at show time — clicking the toolbar must not re-read them.
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        dropSelectionToolbar();
        return;
      }
      setToolbar({ ctx, rect: snapshotRect(rect), fromSelection: true });
    };

    const onMouseUp = (event: MouseEvent) => {
      if (isOwnUiEvent(event)) return;
      window.clearTimeout(debounce);
      debounce = window.setTimeout(showToolbarForSelection, SELECTION_DEBOUNCE_MS);
    };

    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) dropSelectionToolbar();
    };

    const onMouseDown = (event: MouseEvent) => {
      if (isOwnUiEvent(event)) return;
      // Click outside: hide the toolbar and close any popover.
      setToolbar(null);
      setPopover(null);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setToolbar(null);
      setPopover(null);
    };

    // Toolbar-icon click, routed from the background worker.
    const onRuntimeMessage = (raw: unknown): undefined => {
      if ((raw as { type?: string })?.type !== 'open-history') return;
      if (surface.canOpenHistory?.() === false) return;
      setToolbar(null);
      setPopoverCtx(null);
      setPopover({ id: nextId.current++, kind: 'history' });
      return;
    };

    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    // Only a surface with a history has something to show for the toolbar icon.
    const listensForHistory = !!surface.history;
    if (listensForHistory) chrome.runtime.onMessage.addListener(onRuntimeMessage);
    // The toolbar sits where the selection was: when the page moves under it, it goes.
    const stopViewChanges = surface.onViewChange?.(() => setToolbar(null));
    return () => {
      window.clearTimeout(debounce);
      document.removeEventListener('mouseup', onMouseUp, true);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      if (listensForHistory) chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      stopViewChanges?.();
    };
  }, [surface]);

  useEffect(
    () =>
      controller?.subscribe((command) => {
        if (command.type === 'select') {
          // The same toolbar a text selection gets, for a context the page made.
          setPopover(null);
          setToolbar({ ctx: command.ctx, rect: command.rect, fromSelection: false });
        } else {
          // A saved thread, opened where its mark is.
          setToolbar(null);
          setPopoverCtx(command.thread.ctx);
          setPopover({
            id: nextId.current++,
            kind: 'thread',
            thread: command.thread,
            rect: command.rect,
          });
        }
      }),
    [controller],
  );

  const openPopover = (mode: Mode) => {
    if (!toolbar) return;
    // Only one popover at a time; replacing unmounts the old one, aborting its stream.
    setPopoverCtx(toolbar.ctx);
    setPopover({
      id: nextId.current++,
      kind: 'selection',
      mode,
      ctx: toolbar.ctx,
      rect: toolbar.rect,
    });
    setToolbar(null); // toolbar hides when the popover opens
  };

  return (
    <>
      {toolbar && !popover && (
        <Toolbar
          rect={toolbar.rect}
          onExplain={() => openPopover('explain')}
          onAsk={() => openPopover('ask')}
        />
      )}
      {popover && popover.kind === 'selection' && (
        <Popover
          key={popover.id}
          surface={surface}
          mode={popover.mode}
          ctx={popover.ctx}
          rect={popover.rect}
          onClose={() => setPopover(null)}
          onContext={(ctx) => setPopoverCtx(ctx ?? null)}
        />
      )}
      {popover && popover.kind === 'thread' && (
        <Popover
          key={popover.id}
          surface={surface}
          savedThread={popover.thread}
          rect={popover.rect}
          onClose={() => setPopover(null)}
          onContext={(ctx) => setPopoverCtx(ctx ?? null)}
        />
      )}
      {popover && popover.kind === 'history' && (
        <Popover
          key={popover.id}
          surface={surface}
          rect={null}
          initialView="history"
          onClose={() => setPopover(null)}
          onContext={(ctx) => setPopoverCtx(ctx ?? null)}
        />
      )}
    </>
  );
}
