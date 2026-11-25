import { afterEach, describe, expect, it } from 'vitest';
import { limitStorage, rejectWrites, setQuota, storedBytes } from '../../../tests/quota';
import type { ExtractedContext } from '../context/adapter';
import {
  clearAll,
  clearConversation,
  countAll,
  deleteThread,
  listThreads,
  MAX_THREADS_PER_CONVERSATION,
  MAX_THREADS_TOTAL,
  saveThread,
  type SavedThread,
} from './store';

const CTX: ExtractedContext = {
  highlight: 'needle',
  containingMessage: { role: 'assistant', text: 'a message with a needle in it' },
  priorTurns: [],
  strategy: 'structured',
};

function makeThread(overrides: Partial<SavedThread> = {}): SavedThread {
  const id = overrides.id ?? crypto.randomUUID();
  const updatedAt = overrides.updatedAt ?? 1000;
  return {
    id,
    conversationId: 'conv-a',
    createdAt: updatedAt,
    updatedAt,
    mode: 'explain',
    highlight: 'needle',
    ctx: CTX,
    exchanges: [{ question: undefined, answer: 'an answer' }],
    ...overrides,
  };
}

// The fake chrome.storage.local from tests/setup.ts is cleared before each test.

async function indexEntries(): Promise<Array<{ conversationId: string; id: string }>> {
  const stored = await chrome.storage.local.get('history:index');
  return (stored['history:index'] ?? []) as Array<{ conversationId: string; id: string }>;
}

describe('history store', () => {
  it('upserts by id and lists newest-updated first', async () => {
    await saveThread(makeThread({ id: 't1', updatedAt: 100 }));
    await saveThread(makeThread({ id: 't2', updatedAt: 200 }));
    await saveThread(makeThread({ id: 't1', updatedAt: 300, highlight: 'updated' }));

    const threads = await listThreads('conv-a');
    expect(threads.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(threads[0]!.highlight).toBe('updated');
    expect(await countAll()).toBe(2);
  });

  it('round-trips the sources cited by an exchange', async () => {
    const sources = [{ url: 'https://example.com/a', title: 'A' }];
    await saveThread(
      makeThread({ id: 't1', exchanges: [{ question: 'q', answer: 'a', sources }] }),
    );
    const [thread] = await listThreads('conv-a');
    expect(thread!.exchanges[0]!.sources).toEqual(sources);
  });

  it('deleteThread removes the thread and its index entry', async () => {
    await saveThread(makeThread({ id: 't1', updatedAt: 100 }));
    await saveThread(makeThread({ id: 't2', updatedAt: 200 }));

    await deleteThread('conv-a', 't1');

    expect((await listThreads('conv-a')).map((t) => t.id)).toEqual(['t2']);
    expect(await countAll()).toBe(1);
    expect(await indexEntries()).toEqual([
      expect.objectContaining({ conversationId: 'conv-a', id: 't2' }),
    ]);
  });

  it('clearConversation removes only that conversation', async () => {
    await saveThread(makeThread({ id: 'a1', conversationId: 'conv-a', updatedAt: 100 }));
    await saveThread(makeThread({ id: 'b1', conversationId: 'conv-b', updatedAt: 200 }));

    await clearConversation('conv-a');

    expect(await listThreads('conv-a')).toEqual([]);
    expect((await listThreads('conv-b')).map((t) => t.id)).toEqual(['b1']);
    expect(await countAll()).toBe(1);
  });

  it('clearAll removes every history key including the index', async () => {
    await saveThread(makeThread({ id: 'a1', conversationId: 'conv-a' }));
    await saveThread(makeThread({ id: 'b1', conversationId: 'conv-b' }));

    await clearAll();

    expect(await listThreads('conv-a')).toEqual([]);
    expect(await listThreads('conv-b')).toEqual([]);
    expect(await countAll()).toBe(0);
    const all = await chrome.storage.local.get(null);
    expect(Object.keys(all).filter((k) => k.startsWith('history:'))).toEqual([]);
  });

  it('caps a conversation at MAX_THREADS_PER_CONVERSATION, evicting oldest updatedAt', async () => {
    for (let i = 0; i < MAX_THREADS_PER_CONVERSATION + 5; i++) {
      await saveThread(makeThread({ id: `t${i}`, updatedAt: i }));
    }

    const threads = await listThreads('conv-a');
    expect(threads).toHaveLength(MAX_THREADS_PER_CONVERSATION);
    // The 5 oldest (t0..t4) are gone.
    const ids = new Set(threads.map((t) => t.id));
    for (let i = 0; i < 5; i++) expect(ids.has(`t${i}`)).toBe(false);
    expect(ids.has(`t${MAX_THREADS_PER_CONVERSATION + 4}`)).toBe(true);
    // Index matches exactly.
    expect(await countAll()).toBe(MAX_THREADS_PER_CONVERSATION);
  });

  it('caps the total at MAX_THREADS_TOTAL, evicting oldest updatedAt across conversations', async () => {
    // 7 conversations x 45 threads = 315 saves; updatedAt increases globally,
    // so the oldest threads all live in the first conversation.
    const perConversation = 45;
    const conversations = 7;
    let clock = 0;
    for (let c = 0; c < conversations; c++) {
      for (let i = 0; i < perConversation; i++) {
        await saveThread(
          makeThread({ id: `c${c}-t${i}`, conversationId: `conv-${c}`, updatedAt: clock++ }),
        );
      }
    }

    expect(await countAll()).toBe(MAX_THREADS_TOTAL);

    // 315 - 300 = 15 oldest evicted, all from conv-0.
    const first = await listThreads('conv-0');
    expect(first).toHaveLength(perConversation - 15);
    const firstIds = new Set(first.map((t) => t.id));
    for (let i = 0; i < 15; i++) expect(firstIds.has(`c0-t${i}`)).toBe(false);
    expect(firstIds.has('c0-t15')).toBe(true);

    // Later conversations are untouched.
    expect(await listThreads('conv-6')).toHaveLength(perConversation);

    // Index is consistent with stored threads.
    let storedTotal = 0;
    for (let c = 0; c < conversations; c++) {
      storedTotal += (await listThreads(`conv-${c}`)).length;
    }
    expect(storedTotal).toBe(MAX_THREADS_TOTAL);
    expect(await indexEntries()).toHaveLength(MAX_THREADS_TOTAL);
  });
});

describe('history store when a write is rejected', () => {
  const undo: Array<() => void> = [];

  afterEach(() => {
    for (const restore of undo.splice(0).reverse()) restore();
  });

  async function fill(count: number, conversationOf: (i: number) => string = () => 'conv-a') {
    for (let i = 0; i < count; i++) {
      await saveThread(
        makeThread({ id: `t${i}`, conversationId: conversationOf(i), updatedAt: i }),
      );
    }
    return storedBytes(await chrome.storage.local.get(null));
  }

  /** Fill the store, then leave room for less than one more thread. */
  async function fillAndLimit(
    count: number,
    conversationOf?: (i: number) => string,
    message?: string,
  ) {
    const used = await fill(count, conversationOf);
    const fault = limitStorage(used + 50, message);
    undo.push(fault.restore);
    return fault;
  }

  async function storedIds(...conversationIds: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (const id of conversationIds) ids.push(...(await listThreads(id)).map((t) => t.id));
    return ids.sort();
  }

  const indexedIds = async () => (await indexEntries()).map((entry) => entry.id).sort();

  it('resolves true on an ordinary save', async () => {
    expect(await saveThread(makeThread({ id: 't1' }))).toBe(true);
  });

  it('a quota rejection evicts the oldest 10% of all threads and retries', async () => {
    const fault = await fillAndLimit(20, (i) => (i % 2 === 0 ? 'conv-a' : 'conv-b'));

    const stored = await saveThread(makeThread({ id: 'new', updatedAt: 100 }));

    expect(stored).toBe(true);
    expect(fault.rejected()).toBe(1);
    // ceil(10% of 20) = 2: the two oldest go, one from each conversation.
    const ids = await storedIds('conv-a', 'conv-b');
    expect(ids).toHaveLength(19);
    expect(ids).toContain('new');
    expect(ids).not.toContain('t0');
    expect(ids).not.toContain('t1');
    expect(ids).toContain('t2');
    // The index matches what is stored.
    expect(await countAll()).toBe(19);
    expect(await indexedIds()).toEqual(ids);
  });

  it('resolves false, without throwing, when the retry is rejected too', async () => {
    const fault = await fillAndLimit(20);
    // Small enough to be worth evicting for, too big for the room two evicted threads leave.
    const noRoom = makeThread({
      id: 'no-room',
      updatedAt: 100,
      exchanges: [{ question: undefined, answer: 'x'.repeat(1_000) }],
    });
    expect(JSON.stringify(noRoom).length).toBeLessThan(chrome.storage.local.QUOTA_BYTES * 0.25);

    await expect(saveThread(noRoom)).resolves.toBe(false);

    expect(fault.rejected()).toBe(2); // the first try and the single retry
    // Only the oldest 10% were given up; the rest is intact and still indexed.
    const ids = await storedIds('conv-a');
    expect(ids).toHaveLength(18);
    expect(ids).not.toContain('no-room');
    expect(ids).not.toContain('t0');
    expect(ids).not.toContain('t1');
    expect(await countAll()).toBe(18);
    expect(await indexedIds()).toEqual(ids);
  });

  it('never evicts the thread it is saving', async () => {
    const fault = await fillAndLimit(10);
    // t0 is the oldest thread; a longer version of it no longer fits.
    const longer = makeThread({
      id: 't0',
      updatedAt: 100,
      exchanges: [
        { question: undefined, answer: 'an answer' },
        { question: 'more?', answer: 'y'.repeat(200) },
      ],
    });

    expect(await saveThread(longer)).toBe(true);

    expect(fault.rejected()).toBe(1);
    const threads = await listThreads('conv-a');
    expect(threads).toHaveLength(9);
    expect(threads[0]!.id).toBe('t0');
    expect(threads[0]!.exchanges).toHaveLength(2);
    expect(threads.map((t) => t.id)).not.toContain('t1'); // the oldest other thread went
  });

  it('an oversized thread (over 25% of the quota) evicts nothing', async () => {
    const fault = await fillAndLimit(20);
    const oversized = makeThread({
      id: 'oversized',
      updatedAt: 100,
      exchanges: [{ question: undefined, answer: 'x'.repeat(100_000) }],
    });

    await expect(saveThread(oversized)).resolves.toBe(false);

    expect(fault.rejected()).toBe(1); // no retry: eviction could not have made room
    const ids = await storedIds('conv-a');
    expect(ids).toHaveLength(20);
    expect(ids).not.toContain('oversized');
    expect(await indexedIds()).toEqual(ids);
  });

  it('a rejection that is not about space evicts nothing', async () => {
    await fill(20); // far below the real 10 MB quota
    const fault = rejectWrites('Extension context invalidated.');
    undo.push(fault.restore);

    await expect(saveThread(makeThread({ id: 'new', updatedAt: 100 }))).resolves.toBe(false);

    expect(fault.rejected()).toBe(1); // no eviction, so no retry
    const ids = await storedIds('conv-a');
    expect(ids).toHaveLength(20);
    expect(ids).not.toContain('new');
    expect(await indexedIds()).toEqual(ids);
  });

  it('a quota error evicts even when the bytes in use look low', async () => {
    await fill(20); // far below the real 10 MB quota
    const fault = rejectWrites('QUOTA_BYTES quota exceeded', 1);
    undo.push(fault.restore);

    expect(await saveThread(makeThread({ id: 'new', updatedAt: 100 }))).toBe(true);

    expect(fault.rejected()).toBe(1);
    const ids = await storedIds('conv-a');
    expect(ids).toHaveLength(19);
    expect(ids).toContain('new');
    expect(ids).not.toContain('t0');
    expect(ids).not.toContain('t1');
  });

  it('counts storage as full from 90% of the quota, whatever the error says', async () => {
    const used = await fill(20);

    // Just under 90% in use: an unexplained failure costs no history.
    undo.push(setQuota(Math.floor(used / 0.89)));
    const below = rejectWrites('The operation failed', 1);
    undo.push(below.restore);
    expect(await saveThread(makeThread({ id: 'below', updatedAt: 100 }))).toBe(false);
    expect(await storedIds('conv-a')).toHaveLength(20);

    // At 90% in use: the same failure is treated as a full store.
    undo.push(setQuota(Math.floor(used / 0.9)));
    const atLimit = rejectWrites('The operation failed', 1);
    undo.push(atLimit.restore);
    expect(await saveThread(makeThread({ id: 'at-limit', updatedAt: 101 }))).toBe(true);
    const ids = await storedIds('conv-a');
    expect(ids).toHaveLength(19);
    expect(ids).toContain('at-limit');
    expect(ids).not.toContain('t0');
    expect(ids).not.toContain('t1');
  });
});
