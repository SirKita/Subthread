import { useEffect, useRef, useState } from 'preact/hooks';
import type { Source } from '../lib/api/claude-client';
import type { Mode } from '../lib/api/prompts';
import { BRAND } from '../lib/brand';
import type { SideExchange } from '../lib/context/budget';
import type { ThreadRecord } from '../lib/history/surface-history';
import { t } from '../lib/i18n';
import { streamAsk } from '../lib/messaging/port';
import type { ErrorMessage } from '../lib/messaging/protocol';
import { sendGetConfig, sendOpenOptions, sendOpenReader } from '../lib/messaging/protocol';
import { eventTargetElement, isEditableTarget, isWithin } from './dom';
import { HistoryList } from './HistoryList';
import { installInputGuard } from './input-guard';
import { clampToViewport } from './position';
import { domainOf, visibleSources } from './sources';
import type { Surface, SurfaceContext } from './surface';
import type { AnchorRect } from './types';

const MARGIN = 12;
const MAX_WIDTH = 440;
const GAP = 8;
const HEADER_HIGHLIGHT_CHARS = 60;

type Status = 'input' | 'waiting' | 'streaming' | 'done' | 'error';
type View = 'thread' | 'history';
type StreamError = ErrorMessage['error'];

interface Props<C extends SurfaceContext> {
  /** The page this popover runs on: request builder, history, guard mode. */
  surface: Surface<C>;
  /** Present for selection-born popovers; absent when opened straight into history. */
  mode?: Mode;
  ctx?: C;
  /** A saved thread to open with (a mark was clicked): shown as it was, ready for a follow-up. */
  savedThread?: ThreadRecord<C>;
  /** null → fallback position: right edge of the viewport, vertically centered. */
  rect: AnchorRect | null;
  initialView?: View;
  onClose: () => void;
  /** Told the context this popover is about, at first and when a saved thread replaces it. */
  onContext?: (ctx: C | undefined) => void;
}

export function Popover<C extends SurfaceContext>({
  surface,
  mode: givenMode,
  ctx: givenCtx,
  savedThread,
  rect,
  initialView,
  onClose,
  onContext,
}: Props<C>) {
  // A saved thread brings its own context and mode; nothing is asked when it opens.
  const initialCtx = savedThread?.ctx ?? givenCtx;
  const initialMode = savedThread ? undefined : givenMode;
  const [view, setView] = useState<View>(initialView ?? 'thread');
  const [mode, setMode] = useState<Mode>(savedThread?.mode ?? initialMode ?? 'explain');
  const [ctx, setCtx] = useState<C | undefined>(initialCtx);
  const [anchor, setAnchor] = useState<AnchorRect | null>(rect);
  const [status, setStatus] = useState<Status>(() => {
    if ((initialView ?? 'thread') === 'history' || !initialCtx || savedThread) return 'done';
    return initialMode === 'ask' ? 'input' : 'waiting';
  });
  // The side thread: completed exchanges plus (while streaming) the pending one.
  const [thread, setThread] = useState<SideExchange[]>(savedThread?.exchanges ?? []);
  const [error, setError] = useState<StreamError | null>(null);
  // True between a "searching" event and the next text delta (or done/error).
  const [searching, setSearching] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  // True while the latest save of this thread failed (storage full even after eviction).
  const [saveFailed, setSaveFailed] = useState(false);
  // One line from the surface about the latest request (see SurfaceRequest.notice).
  const [requestNotice, setRequestNotice] = useState<string | null>(null);
  // What the surface says while it prepares the request (see Surface.onPreparing).
  const [preparing, setPreparing] = useState<string | null>(null);
  const abortRef = useRef<(() => void) | null>(null);
  // Bumped on every start and on unmount: a request still being built when the popover has
  // moved on (closed, or asked again) must not be sent.
  const startTokenRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const threadIdRef = useRef<string>(savedThread?.id ?? crypto.randomUUID());
  const createdAtRef = useRef<number>(savedThread?.createdAt ?? Date.now());
  const [, bumpReposition] = useState(0);
  // Dragging: once dragged, dragPos (fixed top/left) wins over the anchor.
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragOffset = useRef({ dx: 0, dy: 0 });

  // Deliberately NOT memoized: each render's `start` closes over current state;
  // submits go through submitRef (updated every render).
  const start = async (askQuestion?: string) => {
    if (!ctx) return;
    const completed = thread; // all exchanges are complete when a submit is possible
    // The thread this answer belongs to, fixed now like ctx, mode and `completed`: it is saved
    // when the stream ends (onDone), whatever the popover shows by then and even if it is gone.
    const threadId = threadIdRef.current;
    const createdAt = createdAtRef.current;
    let answer = ''; // the text streamed so far: the state has it too, but only while mounted
    setStatus('waiting');
    setError(null);
    setSearching(false);
    setThread([...completed, { question: askQuestion, answer: '' }]);
    const token = ++startTokenRef.current;
    const fail = (message: string): void => {
      setThread((prev) => prev.slice(0, -1));
      setError({ kind: 'unknown', message });
      setStatus('error');
    };
    let config;
    try {
      config = await sendGetConfig();
    } catch {
      if (token === startTokenRef.current) fail(t('errorBackgroundWorker'));
      return;
    }
    let request;
    let notice: string | undefined;
    const stopPreparing = surface.onPreparing?.((text) => {
      if (token === startTokenRef.current) setPreparing(text);
    });
    try {
      // The waiting state stays up while a surface prepares its request (the reader renders
      // pages); nothing has been sent yet.
      ({ notice, ...request } = await surface.buildRequest(
        ctx,
        mode,
        askQuestion,
        config,
        completed,
      ));
    } catch {
      if (token === startTokenRef.current) fail(t('errorPrepareRequest'));
      return;
    } finally {
      stopPreparing?.();
      if (token === startTokenRef.current) setPreparing(null);
    }
    if (token !== startTokenRef.current) return;
    setRequestNotice(notice ?? null);
    try {
      abortRef.current = streamAsk(request, {
        onDelta: (text) => {
          answer += text;
          setSearching(false);
          setStatus('streaming');
          setThread((prev) => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last) next[next.length - 1] = { ...last, answer: last.answer + text };
            return next;
          });
        },
        onSearching: () => setSearching(true),
        onUsage: (usage) => surface.onAnswer?.(ctx, usage),
        onDone: (sources) => {
          abortRef.current = null;
          setSearching(false);
          if (sources.length > 0) {
            setThread((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last) next[next.length - 1] = { ...last, sources };
              return next;
            });
          }
          setStatus('done');
          // Persist the thread here, where the stream ends, on a surface that keeps a history.
          // Not in an effect on `status`: an effect runs after the next frame, and a popover
          // that is closed before then (Escape as the answer ends) never runs it, which lost
          // the thread. This callback fires once per answer (port.ts), so it saves once.
          const history = surface.history;
          const exchanges = [
            ...completed,
            { question: askQuestion, answer, ...(sources.length > 0 ? { sources } : {}) },
          ].filter((exchange) => exchange.answer.trim() !== '');
          if (!history || exchanges.length === 0) return;
          const saved: ThreadRecord<C> = {
            id: threadId,
            createdAt,
            updatedAt: Date.now(),
            mode,
            highlight: ctx.highlight,
            ctx,
            exchanges,
          };
          // A failed save only raises the notice (in a popover that is still there); the
          // thread on screen is never touched.
          void history.save(saved).then((stored) => setSaveFailed(!stored));
        },
        onError: (streamError) => {
          abortRef.current = null;
          setSearching(false);
          setThread((prev) => prev.slice(0, -1)); // drop the failed pending exchange
          setError(streamError);
          setStatus('error');
        },
      });
    } catch {
      fail(t('errorBackgroundWorker'));
    }
  };

  // Explain streams immediately; Ask waits for the question. Cleanup aborts in-flight.
  useEffect(() => {
    if ((initialView ?? 'thread') === 'thread' && initialMode === 'explain' && initialCtx) {
      void start();
    }
    return () => {
      startTokenRef.current++; // a request still being built is dropped, not sent
      abortRef.current?.();
      abortRef.current = null;
    };
  }, []);

  const openSavedThread = (saved: ThreadRecord<C>): void => {
    abortRef.current?.();
    abortRef.current = null;
    setCtx(saved.ctx);
    setMode(saved.mode);
    setThread(saved.exchanges);
    threadIdRef.current = saved.id;
    createdAtRef.current = saved.createdAt;
    // The original selection is gone. A surface that shows where the thread belongs (the
    // reader scrolls to its mark) says where that is; otherwise the edge fallback.
    setAnchor(surface.history?.reveal?.(saved) ?? null);
    setDragPos(null); // new position context: forget any drag
    setError(null);
    setSaveFailed(false);
    setRequestNotice(null);
    setStatus('done');
    setView('thread');
  };

  useEffect(() => {
    onContext?.(ctx);
  }, [ctx]);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, [status, view]);

  // In guard mode the window-capture input guard stops events before they reach
  // our input, so the input is uncontrolled and Enter/Escape are handled here via
  // refs (the guard is installed once; refs keep the handlers current).
  const inputVisible =
    view === 'thread' && !!ctx && (status === 'input' || status === 'done' || status === 'error');
  const submitQuestion = () => {
    const value = inputRef.current?.value.trim();
    if (!value || !inputVisible) return;
    if (inputRef.current) inputRef.current.value = '';
    void start(value);
  };
  const submitRef = useRef(submitQuestion);
  submitRef.current = submitQuestion;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!surface.inputGuard) return;
    const root = containerRef.current?.getRootNode();
    const host = root instanceof ShadowRoot ? (root.host as HTMLElement) : null;
    if (!host) return;
    return installInputGuard(host, {
      onEnter: () => submitRef.current(),
      onEscape: () => closeRef.current(),
    });
  }, []);

  // Without the guard (a page that leaves our key events alone) they reach our own
  // elements: Enter in the question input submits, Escape anywhere in the popover closes.
  const onNativeKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'Enter' && !e.isComposing && eventTargetElement(e) === inputRef.current) {
      e.preventDefault();
      submitQuestion();
    }
  };

  useEffect(() => {
    const onResize = () => {
      bumpReposition((n) => n + 1);
      // Re-clamp a dragged popover into the new viewport.
      setDragPos((prev) => {
        const el = containerRef.current;
        if (!prev || !el) return prev;
        const box = el.getBoundingClientRect();
        return clampToViewport(
          prev.x,
          prev.y,
          box.width,
          box.height,
          window.innerWidth,
          window.innerHeight,
          MARGIN,
        );
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // --- drag (pointer events on the header, excluding its buttons) ---
  const onHeaderPointerDown = (e: PointerEvent) => {
    if (eventTargetElement(e)?.closest('button')) return;
    e.preventDefault(); // don't disturb the page selection
    const el = containerRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    dragOffset.current = { dx: e.clientX - box.left, dy: e.clientY - box.top };
    // Converts a bottom-anchored (flipped-above) popover to top/left on first drag.
    setDragPos(
      clampToViewport(
        box.left,
        box.top,
        box.width,
        box.height,
        window.innerWidth,
        window.innerHeight,
        MARGIN,
      ),
    );
    setDragging(true);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onHeaderPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    const el = containerRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    setDragPos(
      clampToViewport(
        e.clientX - dragOffset.current.dx,
        e.clientY - dragOffset.current.dy,
        box.width,
        box.height,
        window.innerWidth,
        window.innerHeight,
        MARGIN,
      ),
    );
  };

  const onHeaderPointerUp = (e: PointerEvent) => {
    if (!dragging) return;
    setDragging(false);
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
  };

  const copyAnswer = () => {
    navigator.clipboard.writeText(lastAnswer).then(
      () => setCopyState('copied'),
      () => setCopyState('failed'),
    );
  };

  useEffect(() => {
    if (copyState === 'idle') return;
    const timer = window.setTimeout(() => setCopyState('idle'), 1500);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const lastAnswer = thread.length > 0 ? thread[thread.length - 1]!.answer : '';
  const history = surface.history;
  const historySourceId = (ctx && history?.sourceIdOf(ctx)) ?? surface.historySourceId();

  // --- positioning: fixed, near the selection, clamped to the viewport;
  // no anchor → right edge, vertically centered; dragged → dragPos wins ---
  const width = Math.min(MAX_WIDTH, window.innerWidth - 2 * MARGIN);
  const style: Record<string, string> = { width: `${width}px` };
  if (dragPos) {
    style.left = `${dragPos.x}px`;
    style.top = `${dragPos.y}px`;
  } else if (anchor) {
    const left = Math.min(Math.max(MARGIN, anchor.left), window.innerWidth - width - MARGIN);
    const spaceBelow = window.innerHeight - anchor.bottom;
    const placeBelow = spaceBelow >= 240 || spaceBelow >= anchor.top;
    style.left = `${left}px`;
    if (placeBelow) {
      style.top = `${Math.max(MARGIN, Math.min(anchor.bottom + GAP, window.innerHeight - MARGIN - 160))}px`;
    } else {
      style.bottom = `${Math.max(MARGIN, Math.min(window.innerHeight - anchor.top + GAP, window.innerHeight - MARGIN - 160))}px`;
    }
  } else {
    style.right = `${MARGIN}px`;
    style.top = '50%';
    style.transform = 'translateY(-50%)';
  }

  const headerText = ctx
    ? ctx.highlight.length > HEADER_HIGHLIGHT_CHARS
      ? ctx.highlight.slice(0, HEADER_HIGHLIGHT_CHARS) + '…'
      : ctx.highlight
    : BRAND.name;

  return (
    <div
      ref={containerRef}
      class={`st-popover${dragging ? ' st-dragging' : ''}`}
      style={style}
      // Keep the page selection alive, but never block editable targets or
      // text selection inside the thread body.
      onMouseDown={(e) => {
        if (!isEditableTarget(e) && !isWithin(e, '.st-thread')) e.preventDefault();
      }}
      onKeyDown={surface.inputGuard ? undefined : onNativeKeyDown}
    >
      <header
        class="st-header"
        onPointerDown={onHeaderPointerDown}
        onPointerMove={onHeaderPointerMove}
        onPointerUp={onHeaderPointerUp}
        onPointerCancel={onHeaderPointerUp}
      >
        {view === 'history' && ctx && (
          <button
            type="button"
            class="st-icon"
            title={t('popoverBack')}
            aria-label={t('popoverBack')}
            onClick={() => setView('thread')}
          >
            ←
          </button>
        )}
        <span class="st-highlight" title={headerText}>
          {view === 'history' ? t('popoverHistory') : headerText}
        </span>
        {view === 'thread' && history && (
          <button
            type="button"
            class="st-icon"
            title={t('popoverHistory')}
            aria-label={t('popoverHistory')}
            onClick={() => setView('history')}
          >
            ☰
          </button>
        )}
        {surface.readerButton !== false && (
          <button
            type="button"
            class="st-icon st-reader"
            title={t('popoverReader')}
            aria-label={t('popoverReader')}
            onClick={() => sendOpenReader()}
          >
            {/* A sheet of paper with a folded corner and two lines of text. */}
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
              <path d="M4 2.5h5l3 3V13a.5.5 0 0 1-.5.5h-7A.5.5 0 0 1 4 13V2.5ZM9 2.5v3h3M6 8.5h4M6 11h4" />
            </svg>
          </button>
        )}
        <button
          type="button"
          class="st-icon"
          title={t('popoverSettings')}
          aria-label={t('popoverSettings')}
          onClick={() => sendOpenOptions()}
        >
          ⚙
        </button>
        <button
          type="button"
          class="st-close"
          title={t('popoverClose')}
          aria-label={t('popoverClose')}
          onClick={onClose}
        >
          ×
        </button>
      </header>

      {view === 'history' && history ? (
        <div class="st-body">
          <HistoryList history={history} sourceId={historySourceId} onOpen={openSavedThread} />
        </div>
      ) : (
        <>
          <div class="st-body st-thread">
            {thread.map((exchange, i) => (
              <div class="st-exchange" key={i}>
                {exchange.question && <div class="st-q">{exchange.question}</div>}
                {exchange.answer && <div class="st-answer">{exchange.answer}</div>}
                {exchange.sources && exchange.sources.length > 0 && (
                  <SourcesLine sources={exchange.sources} />
                )}
              </div>
            ))}

            {requestNotice && status !== 'error' && (
              <div class="st-notice st-request-notice" role="status">
                {requestNotice}
              </div>
            )}

            {saveFailed && (
              <div class="st-notice" role="status">
                {t('historySaveFailed')}
              </div>
            )}

            {(status === 'waiting' || searching) && (
              <div
                class="st-pending"
                role="status"
                aria-label={searching ? t('popoverSearching') : (preparing ?? t('popoverWaiting'))}
              >
                <span class="st-dot" />
                <span class="st-dot" />
                <span class="st-dot" />
                {searching && <span class="st-searching">{t('popoverSearching')}</span>}
                {!searching && status === 'waiting' && preparing && (
                  <span class="st-searching st-preparing">{preparing}</span>
                )}
              </div>
            )}

            {status === 'error' && error && <ErrorView error={error} />}

            {inputVisible && (
              // Uncontrolled on purpose: in guard mode the input guard stops key/input
              // events at window capture, so onInput/onKeyDown here would never fire.
              // Enter comes from the guard (or, without it, from the popover's own
              // keydown handler); the value is read from the ref.
              <input
                ref={inputRef}
                class="st-question"
                type="text"
                placeholder={
                  thread.length === 0 ? t('popoverAskPlaceholder') : t('popoverFollowUpPlaceholder')
                }
              />
            )}
          </div>

          {status === 'done' && lastAnswer && (
            <footer class="st-footer">
              {/* Aborting mid-stream is Escape or ×; both unmount/close and cancel the request. */}
              <button
                type="button"
                title={t('popoverCopyAnswer')}
                aria-label={t('popoverCopyAnswer')}
                disabled={copyState !== 'idle'}
                onClick={copyAnswer}
              >
                {copyState === 'idle'
                  ? t('popoverCopy')
                  : copyState === 'copied'
                    ? t('popoverCopied')
                    : t('popoverCopyFailed')}
              </button>
            </footer>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Cited pages as domain-name links, each opening in a new tab. The first MAX_SOURCES_SHOWN are
 * listed; a "+N more" control reveals the rest.
 */
function SourcesLine({ sources }: { sources: Source[] }) {
  const [expanded, setExpanded] = useState(false);
  const { shown, hidden } = visibleSources(sources, expanded);
  return (
    <div class="st-sources">
      <span class="st-sources-label">{t('popoverSources')}</span>
      {shown.map((source) => (
        <a
          key={source.url}
          href={source.url}
          target="_blank"
          rel="noopener noreferrer"
          title={source.title || source.url}
        >
          {domainOf(source.url)}
        </a>
      ))}
      {hidden > 0 && (
        <button type="button" class="st-sources-more" onClick={() => setExpanded(true)}>
          {t('popoverSourcesMore', String(hidden))}
        </button>
      )}
    </div>
  );
}

function ErrorView({ error }: { error: StreamError }) {
  const { text, settings } = friendlyError(error);
  return (
    <div class="st-error">
      <p>{text}</p>
      {settings && (
        <button type="button" onClick={() => sendOpenOptions()}>
          {t('popoverOpenSettings')}
        </button>
      )}
    </div>
  );
}

function friendlyError(error: StreamError): { text: string; settings: boolean } {
  switch (error.kind) {
    case 'auth':
      return { text: t('errorAuth'), settings: true };
    case 'credit':
      return { text: t('errorCredit'), settings: true };
    case 'rate_limit':
      return { text: t('errorRateLimit'), settings: false };
    case 'network':
    case 'server':
      return { text: t('errorUnreachable'), settings: false };
    default:
      // The API's own message (already localized by us when it is ours, e.g. errorNoBody).
      return { text: error.message, settings: false };
  }
}
