// From the saved threads of the open document (and the selection being asked about) to the
// marks drawn on its pages. Marks have no store of their own: they are the threads.
import { t } from '../i18n';
import type { DocumentThread } from './document-history';
import type { Mark } from './marks-layer';
import type { DocumentContext } from './selection';

/** How much of an answer a margin marker shows on hover. */
export const MARK_LABEL_WORDS = 8;
export const PENDING_MARK_ID = 'pending';

/** The first `count` words of `text`, with an ellipsis when there are more. */
export function firstWords(text: string, count: number = MARK_LABEL_WORDS): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length > count ? `${words.slice(0, count).join(' ')}…` : words.join(' ');
}

/** What a marker says on hover: the first question, or "Explain" and how the answer begins. */
export function markLabel(thread: DocumentThread): string {
  const first = thread.exchanges[0];
  const question = first?.question?.trim();
  return question ? question : t('readerMarkExplain', firstWords(first?.answer ?? ''));
}

export function threadMark(thread: DocumentThread): Mark {
  const { ctx } = thread;
  return {
    id: thread.id,
    page: ctx.page,
    kind: ctx.kind,
    rects: ctx.rects,
    label: markLabel(thread),
  };
}

/** The selection the toolbar or the popover is about, while no saved thread marks it. */
export function pendingMark(ctx: DocumentContext): Mark {
  return { id: PENDING_MARK_ID, page: ctx.page, kind: ctx.kind, rects: ctx.rects, pending: true };
}

/**
 * Everything to draw: the saved threads when marks are shown, and the pending selection in any
 * case (hiding the marks must not hide what is being asked about right now).
 */
export function marksOf(
  threads: DocumentThread[],
  pending: DocumentContext | null,
  showMarks: boolean,
): Mark[] {
  return [
    ...(showMarks ? threads.map(threadMark) : []),
    ...(pending ? [pendingMark(pending)] : []),
  ];
}

// ---- "Show marks" ----

const SHOW_MARKS_KEY = 'subthread.reader.showMarks';

/**
 * Whether marks are shown: on unless the user switched it off. Kept in the reader page's own
 * localStorage: a display preference of this page, with nothing in it that another part of the
 * extension needs to see.
 */
export function readShowMarks(
  storage: Pick<Storage, 'getItem'> | undefined = safeStorage(),
): boolean {
  try {
    return storage?.getItem(SHOW_MARKS_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function writeShowMarks(
  show: boolean,
  storage: Pick<Storage, 'setItem'> | undefined = safeStorage(),
): void {
  try {
    storage?.setItem(SHOW_MARKS_KEY, show ? 'on' : 'off');
  } catch {
    // Storage is unavailable: the choice lasts until the page closes.
  }
}

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
