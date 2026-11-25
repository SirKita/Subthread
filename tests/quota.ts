// A chrome.storage.local quota for tests. It wraps the in-memory fake from tests/setup.ts so
// set() rejects the way Chrome does once the stored bytes would pass the limit (the error text
// is the one Chrome 157 produced at the real 10 MB quota).

/** Bytes as chrome.storage counts them: each key's length plus the JSON form of its value. */
export function storedBytes(items: Record<string, unknown>): number {
  let total = 0;
  for (const [key, value] of Object.entries(items)) {
    total += key.length + JSON.stringify(value).length;
  }
  return total;
}

/**
 * Limit the fake chrome.storage.local to `quotaBytes`. A set() that would end above the limit
 * rejects with Chrome's error and stores nothing; writes that fit, and removes, still work.
 * restore() lifts the limit; rejected() counts the refused writes.
 */
export function limitStorage(quotaBytes: number): { rejected(): number; restore(): void } {
  const local = chrome.storage.local;
  const originalSet = local.set as (items: Record<string, unknown>) => Promise<void>;
  let rejected = 0;

  local.set = (async (items: Record<string, unknown>) => {
    const current = (await local.get(null)) as Record<string, unknown>;
    if (storedBytes({ ...current, ...items }) > quotaBytes) {
      rejected++;
      throw new Error('Resource::kQuotaBytes quota exceeded');
    }
    return originalSet.call(local, items);
  }) as typeof local.set;

  return {
    rejected: () => rejected,
    restore: () => {
      local.set = originalSet as typeof local.set;
    },
  };
}
