import { t } from '../../lib/i18n';
import { FileIcon } from './icons';

interface Props {
  /** False shows the API key hint; null (not known yet) and true do not. */
  hasApiKey: boolean | null;
  onOpen: () => void;
  onSettings: () => void;
}

/** What the reader shows with no document: a drop zone and Open PDF. */
export function EmptyState(props: Props) {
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
      </div>
    </div>
  );
}
