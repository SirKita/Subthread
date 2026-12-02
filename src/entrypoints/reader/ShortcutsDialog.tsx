import { useEffect, useRef } from 'preact/hooks';
import { t } from '../../lib/i18n';
import { SHORTCUT_LIST, type KeyCombo } from '../../lib/reader/shortcuts';
import { Close } from './icons';

interface Props {
  /** Cmd in place of Ctrl. */
  mac: boolean;
  onClose: () => void;
}

/** The keys of one combination as they are printed on the key caps. */
export function keyCaps(combo: KeyCombo, mac: boolean): string[] {
  const caps: string[] = [];
  if (combo.shift) caps.push(t('readerKeyShift'));
  if (combo.mod) caps.push(mac ? t('readerKeyCmd') : t('readerKeyCtrl'));
  switch (combo.key) {
    case 'Enter':
      caps.push(t('readerKeyEnter'));
      break;
    case 'Escape':
      caps.push(t('readerKeyEscape'));
      break;
    case 'wheel':
      caps.push(t('readerKeyWheel'));
      break;
    case '-':
      caps.push('−'); // a minus sign reads better on a key cap than a hyphen
      break;
    default:
      caps.push(combo.key);
  }
  return caps;
}

/**
 * "Keyboard shortcuts" from the layout menu: every shortcut the reader has, drawn from the
 * same list the key handling is tested against (shortcuts.ts).
 */
export function ShortcutsDialog({ mac, onClose }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      class="rd-help-backdrop"
      // A press beside the list closes it.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div class="rd-help" role="dialog" aria-modal="true" aria-label={t('readerShortcuts')}>
        <div class="rd-help-head">
          <span class="rd-help-title">{t('readerShortcuts')}</span>
          <button
            ref={closeRef}
            type="button"
            class="rd-button"
            title={t('readerShortcutsClose')}
            aria-label={t('readerShortcutsClose')}
            onClick={onClose}
          >
            <Close />
          </button>
        </div>
        <dl class="rd-help-list">
          {SHORTCUT_LIST.map((entry) => (
            <div class="rd-help-row" key={entry.label}>
              <dt>{t(entry.label)}</dt>
              <dd>
                {entry.combos.map((combo, index) => (
                  <span class="rd-help-combo" key={index}>
                    {index > 0 && <span class="rd-help-or">{t('readerShortcutOr')}</span>}
                    {keyCaps(combo, mac).map((cap) => (
                      <kbd key={cap}>{cap}</kbd>
                    ))}
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
