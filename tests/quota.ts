// chrome.storage.local failures for tests. These wrap the in-memory fake from tests/setup.ts:
// a quota that rejects writes the way Chrome does, and writes that fail for other reasons.

/** The error Chrome 157 produced at the real 10 MB quota. */
export const CHROME_QUOTA_ERROR = 'Resource::kQuotaBytes quota exceeded';

export interface StorageFault {
  /** How many set() calls were refused. */
  rejected(): number;
  /** Undo the fault. */
  restore(): void;
}

type Items = Record<string, unknown>;

/** Bytes as chrome.storage counts them: each key's length plus the JSON form of its value. */
export function storedBytes(items: Items): number {
  let total = 0;
  for (const [key, value] of Object.entries(items)) {
    total += key.length + JSON.stringify(value).length;
  }
  return total;
}

/** Make chrome.storage.local.QUOTA_BYTES report `quotaBytes`. Returns the undo function. */
export function setQuota(quotaBytes: number): () => void {
  const local = chrome.storage.local as unknown as { QUOTA_BYTES: number };
  const original = local.QUOTA_BYTES;
  local.QUOTA_BYTES = quotaBytes;
  return () => {
    local.QUOTA_BYTES = original;
  };
}

/** Refuse a set() whenever `refusal` returns an error message; a refused write stores nothing. */
function interceptSet(refusal: (items: Items) => Promise<string | null>): StorageFault {
  const local = chrome.storage.local;
  const originalSet = local.set as (items: Items) => Promise<void>;
  let rejected = 0;

  local.set = (async (items: Items) => {
    const message = await refusal(items);
    if (message !== null) {
      rejected++;
      throw new Error(message);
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

/**
 * Give the fake a quota of `quotaBytes` (QUOTA_BYTES reports it). A set() that would end above
 * it rejects with `message` (Chrome's own text by default); writes that fit, and removes, work.
 */
export function limitStorage(quotaBytes: number, message = CHROME_QUOTA_ERROR): StorageFault {
  const restoreQuota = setQuota(quotaBytes);
  const fault = interceptSet(async (items) => {
    const current = (await chrome.storage.local.get(null)) as Items;
    return storedBytes({ ...current, ...items }) > quotaBytes ? message : null;
  });
  return {
    rejected: fault.rejected,
    restore: () => {
      fault.restore();
      restoreQuota();
    },
  };
}

/** Make the next `times` set() calls fail with `message`, whatever their size. */
export function rejectWrites(message: string, times = Infinity): StorageFault {
  let left = times;
  return interceptSet(async () => (left-- > 0 ? message : null));
}
