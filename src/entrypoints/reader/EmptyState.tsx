import { t } from '../../lib/i18n';
import type { DocRecord } from '../../lib/reader/db';
import { relativeTime } from '../../lib/reader/relative-time';
import { Close, FileIcon } from './icons';

interface Props {
  /** Recent files, in the order to show them. */
  recents: DocRecord[];
  /** False shows the API key hint; null (not known yet) and true do not. */
  hasApiKey: boolean | null;
  onOpen: () => void;
  onOpenRecent: (record: DocRecord) => void;
  onRemoveRecent: (docId: string) => void;
  onClearRecents: () => void;
  onSettings: () => void;
}

/** What the reader shows with no document: a drop zone, Open PDF, and the recent files. */
export function EmptyState(props: Props) {
  const { recents } = props;
  return (
    <div class="rd-empty">
      <div class="rd-empty-card">
        <div class="rd-drop">
          <span class="rd-drop-icon">
            <FileIcon />
          </span>
          <p class="rd-drop-hint">{t('readerDropHint')}</p>
          <button type="button" class="rd-primary" onClick={props.onOpen}>
            {t('readerOpenPdf')}
          </button>
        </div>

        {props.hasApiKey === false && (
          <p class="rd-key-hint">
            {t('readerNoKeyHint')}{' '}
            <button type="button" class="rd-link" onClick={props.onSettings}>
              {t('readerNoKeyLink')}
            </button>
          </p>
        )}

        {recents.length > 0 && (
          <section class="rd-recents" aria-labelledby="rd-recents-title">
            <h2 id="rd-recents-title">{t('readerRecentTitle')}</h2>
            <ul>
              {recents.map((record) => (
                <li class="rd-recent" key={record.docId}>
                  <button
                    type="button"
                    class="rd-recent-open"
                    onClick={() => props.onOpenRecent(record)}
                  >
                    <span class="rd-recent-name" title={record.name}>
                      {record.name}
                    </span>
                    <span class="rd-recent-meta">
                      {t('readerRecentPage', [String(record.view.page), String(record.pageCount)])}
                      {' · '}
                      {relativeTime(record.lastOpened)}
                    </span>
                  </button>
                  <button
                    type="button"
                    class="rd-button rd-recent-remove"
                    title={t('readerRecentRemove')}
                    aria-label={t('readerRecentRemove')}
                    onClick={() => props.onRemoveRecent(record.docId)}
                  >
                    <Close />
                  </button>
                </li>
              ))}
            </ul>
            <div class="rd-recents-footer">
              <button type="button" class="rd-secondary" onClick={props.onClearRecents}>
                {t('readerRecentClear')}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
