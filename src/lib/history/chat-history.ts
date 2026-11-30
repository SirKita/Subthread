// claude.ai's history as a SurfaceHistory: threads are filed under the conversation id that the
// context carries, in chrome.storage.local (store.ts).
import type { ExtractedContext } from '../context/adapter';
import { clearConversation, deleteThread, listThreads, saveThread } from './store';
import type { SurfaceHistory } from './surface-history';

export const chatHistory: SurfaceHistory<ExtractedContext> = {
  sourceIdOf: (ctx) => ctx.conversationId,
  save(thread) {
    const conversationId = thread.ctx.conversationId;
    // Outside a conversation there is no list to file the thread under: nothing to do.
    if (!conversationId) return Promise.resolve(true);
    return saveThread({
      id: thread.id,
      conversationId,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      mode: thread.mode,
      highlight: thread.highlight,
      ctx: thread.ctx,
      exchanges: thread.exchanges,
    });
  },
  list: listThreads,
  remove: deleteThread,
  clear: clearConversation,
};
