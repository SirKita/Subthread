import { useEffect, useRef } from 'preact/hooks';
import { t } from '../../lib/i18n';
import {
  findCount,
  findProgress,
  type FindCount,
  type FindStatus,
} from '../../lib/reader/find-state';
import { ChevronDown, ChevronUp, Close } from './icons';

interface Props {
  query: string;
  matchCase: boolean;
  /** What the search has found so far (see find-state.ts). */
  status: FindStatus;
  /** Pages without a text layer, to be said once per document; null says nothing. */
  scannedNote: number | null;
  /** Bumped each time the bar is asked for (Ctrl+F again): the input takes focus, text selected. */
  focusToken: number;
  onQuery: (query: string) => void;
  /** Enter, F3 or the arrows: to the next match, or to the previous one. */
  onStep: (previous: boolean) => void;
  onMatchCase: () => void;
  onClose: () => void;
}

function countText(count: FindCount): string {
  switch (count.kind) {
    case 'position':
      return t('readerFindCount', [String(count.current), String(count.total)]);
    case 'total':
      return count.total === 1
        ? t('readerFindOneMatch')
        : t('readerFindMatches', String(count.total));
    case 'no-matches':
      return t('readerFindNone');
    default:
      return '';
  }
}

/**
 * The reader's own find bar, under the toolbar. It only shows and asks: searching, highlighting
 * and scrolling are the viewer's (pdf.js's find controller).
 */
export function FindBar(props: Props) {
  const { query, matchCase, status, scannedNote } = props;
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [props.focusToken]);

  const count = findCount(status);
  const progress = findProgress(status);
  const none = count.kind === 'no-matches';
  const canStep = status.total > 0;

  return (
    <div
      class="rd-find"
      role="search"
      aria-label={t('readerFind')}
      // A click on a button of the bar keeps the focus in the input, so Enter goes on stepping.
      onMouseDown={(event) => {
        if (!(event.target as Element).closest('input')) event.preventDefault();
      }}
    >
      <div class="rd-find-row">
        <input
          ref={inputRef}
          class={`rd-find-input${none ? ' rd-find-missing' : ''}`}
          type="text"
          autocomplete="off"
          spellcheck={false}
          placeholder={t('readerFindInput')}
          title={t('readerFindInput')}
          aria-label={t('readerFindInput')}
          value={query}
          onInput={(event) => props.onQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.isComposing) {
              event.preventDefault();
              props.onStep(event.shiftKey);
            }
          }}
        />
        <span class="rd-find-count" role="status" aria-live="polite">
          {countText(count)}
        </span>
        <button
          type="button"
          class="rd-button"
          title={t('readerFindPrevious')}
          aria-label={t('readerFindPrevious')}
          disabled={!canStep}
          onClick={() => props.onStep(true)}
        >
          <ChevronUp />
        </button>
        <button
          type="button"
          class="rd-button"
          title={t('readerFindNext')}
          aria-label={t('readerFindNext')}
          disabled={!canStep}
          onClick={() => props.onStep(false)}
        >
          <ChevronDown />
        </button>
        <button
          type="button"
          class={`rd-button rd-find-case${matchCase ? ' rd-pressed' : ''}`}
          title={t('readerFindMatchCase')}
          aria-label={t('readerFindMatchCase')}
          aria-pressed={matchCase}
          onClick={props.onMatchCase}
        >
          {t('readerFindMatchCaseShort')}
        </button>
        <button
          type="button"
          class="rd-button"
          title={t('readerFindClose')}
          aria-label={t('readerFindClose')}
          onClick={props.onClose}
        >
          <Close />
        </button>
      </div>
      {progress && (
        <div class="rd-find-note rd-find-progress" role="status">
          {t('readerFindProgress', [String(progress.searched), String(progress.pageCount)])}
        </div>
      )}
      {scannedNote !== null && (
        <div class="rd-find-note rd-find-scanned" role="status">
          {scannedNote === 1
            ? t('readerFindScannedOne')
            : t('readerFindScanned', String(scannedNote))}
        </div>
      )}
    </div>
  );
}
