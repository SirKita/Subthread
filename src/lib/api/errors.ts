import { t } from '../i18n';

export type ApiErrorKind = 'auth' | 'rate_limit' | 'credit' | 'server' | 'network' | 'unknown';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;

  constructor(kind: ApiErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
  }
}

const WEB_SEARCH_REJECTED = /web[_ ]?search|tool[^.]{0,80}not (supported|enabled|available)/i;

/** Map a non-2xx response from the Messages API to an ApiError. */
export function apiErrorFromResponse(status: number, body: string): ApiError {
  const message = extractMessage(body) ?? t('errorRequestStatus', String(status));
  if (status === 401) return new ApiError('auth', message, status);
  if (status === 429) return new ApiError('rate_limit', message, status);
  if (status === 400 && /credit balance/i.test(body))
    return new ApiError('credit', message, status);
  // The model, key or organization does not accept the web search tool (not a stream error:
  // the request is rejected up front, so nothing was streamed).
  if (status === 400 && WEB_SEARCH_REJECTED.test(body))
    return new ApiError('unknown', t('errorWebSearchUnavailable'), status);
  // The request body is over the API's size limit (a large image or a very long selection).
  if (status === 413) return new ApiError('unknown', t('errorSelectionTooLarge'), status);
  if (status >= 500) return new ApiError('server', message, status);
  return new ApiError('unknown', message, status);
}

/** Normalize any thrown value to an ApiError (fetch failures become "network"). */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof TypeError) {
    return new ApiError('network', err.message || t('errorNetwork'));
  }
  return new ApiError('unknown', err instanceof Error ? err.message : String(err));
}

function extractMessage(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    return parsed.error?.message;
  } catch {
    return body.trim() || undefined;
  }
}
