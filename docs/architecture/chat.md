# Architecture: the claude.ai surface

The content script on `https://claude.ai/*`: how it reads the conversation, what it sends
and how it keeps its keyboard input from the page. The UI it mounts and the API client are
shared code (`shared.md`). No line cap: a decision is written down in full.

## Files

- `src/entrypoints/claude.content.ts` — content script on `https://claude.ai/*`: builds the chat
  `Surface`, mounts the shadow-root UI; Ctrl/Cmd+Shift+D structure dump hotkey.
- `src/lib/context/` — `adapter.ts` (types), `claude-ai.ts` (DOM adapter, `CLAUDE_AI_SELECTORS`),
  `naive.ts` (fallback), `budget.ts` (token estimate, trimming order), `dump.ts` (structure dump).
- `docs/dom-docs/` — real claude.ai DOM structure dumps (2026-10-21). Ground truth for every
  selector in `claude-ai.ts`: recalibrate from a fresh dump, never from guesses.

## Decisions (and why)

- **Window-capture input guard (`input-guard.ts`).** claude.ai's document-level key/clipboard
  handlers redirect input to its composer when `document.activeElement` is our shadow host. The
  guard listens at window capture and calls `stopPropagation` (not `preventDefault`) while focus
  is inside our shadow root: the page never sees the event, default actions still happen. Only
  Enter (submit) and Escape (close) are owned; the Ask input is uncontrolled, read through a ref.
- **`closest()` order in `findRow`.** `[data-transcript-row]` is an inner wrapper nested inside
  the real `[data-testid="transcript-row"]`. Try the primary selector on the whole ancestor chain
  before any fallback; interleaving per ancestor matches the inner wrapper and loses `data-index`.
- **The transcript is virtualized.** Only rows near the viewport exist in the DOM, by design.
  `position.earliestRenderedIndex` records the gap and the prompt adds "[earlier turns exist
  but are not shown]". Do not scroll or force-render rows to get more context.
- **Follow-ups switch to the ask prompt.** `buildRequest` uses the `ask` system prompt whenever
  the side thread is non-empty, even if the popover opened in Explain mode. The first exchange
  is embedded in the context message; later exchanges alternate as user/assistant turns.
