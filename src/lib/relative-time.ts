// "3h ago": one wording for every list that says when something happened (the history lists on
// claude.ai and in the reader, the reader's recent files).
import { t } from './i18n';

// Plural-safe: minutes and hours use unit abbreviations, one day is its own message, and the
// days message only ever receives 2 or more.
export function relativeTime(timestamp: number, now: number = Date.now()): string {
  const seconds = Math.round((now - timestamp) / 1000);
  if (seconds < 60) return t('timeJustNow');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t('timeMinutesAgo', String(minutes));
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t('timeHoursAgo', String(hours));
  const days = Math.round(hours / 24);
  return days <= 1 ? t('timeYesterday') : t('timeDaysAgo', String(days));
}
