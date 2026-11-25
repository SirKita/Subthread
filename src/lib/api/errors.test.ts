import { describe, expect, it } from 'vitest';
import { ApiError, apiErrorFromResponse } from './errors';

describe('apiErrorFromResponse', () => {
  it('maps 413 to kind "unknown" with the localized too-large message', () => {
    const error = apiErrorFromResponse(
      413,
      JSON.stringify({
        error: {
          type: 'request_too_large',
          message: 'Request exceeds the maximum allowed number of bytes.',
        },
      }),
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error.kind).toBe('unknown');
    expect(error.status).toBe(413);
    expect(error.message).toBe('That selection is too large to send');
  });

  it('maps 413 the same way when the body is not JSON (a gateway page)', () => {
    const error = apiErrorFromResponse(413, '<html>Payload Too Large</html>');

    expect(error.kind).toBe('unknown');
    expect(error.status).toBe(413);
    expect(error.message).toBe('That selection is too large to send');
  });

  it('keeps the API message for other client errors', () => {
    const error = apiErrorFromResponse(
      400,
      JSON.stringify({ error: { message: 'messages: at least one message is required' } }),
    );

    expect(error.kind).toBe('unknown');
    expect(error.status).toBe(400);
    expect(error.message).toBe('messages: at least one message is required');
  });
});
