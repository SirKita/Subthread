// Prompts and request layout for side questions about a PDF (the reader surface). The chat
// prompts live in prompts.ts and are not touched by this file; the two share only the answer
// budget, the Mode type and the web-search sentences.
import type { SideExchange } from '../context/budget';
import type { ContextPage, DocumentContextParts } from '../reader/document-context';
import type { Block, ChatMessage } from './claude-client';
import { GROUNDING_SEARCH, MAX_ANSWER_TOKENS, type Mode } from './prompts';

// Verbatim from the Phase 8a brief.
const FRAME =
  'You are a helper for quick side questions, built into a PDF reader. The user is reading a ' +
  'document and has highlighted a passage in it; they want a quick side answer without leaving ' +
  'the page.';

const EXPLAIN_TASK =
  'Explain the highlighted passage as it is used in this document, in 2–3 plain sentences. ' +
  'If it is a term, define it as it is used here. If it is a claim, say what it means and why ' +
  'it matters here.';

const ASK_TASK =
  "Answer the user's question about the highlighted passage. Be concise: at most 5 sentences, " +
  'unless the question clearly needs more.';

const STYLE =
  'Write plain prose only: no headers, no bullet points, no markdown, no LaTeX, no preamble, ' +
  'and do not restate the passage or refer to it as "the highlighted passage"; just answer ' +
  'directly.';

const GROUNDING =
  'Use the document pages you are given to interpret the passage and the question. If they do ' +
  'not settle the meaning, answer from your own knowledge: do not hedge, and do not tell the ' +
  'user to verify something you already know.';

const EXPLAIN_LANGUAGE = 'Answer in the language of the document.';
const ASK_LANGUAGE = "Answer in the language of the user's question.";

/** What the first user message asks for when the popover opened with Explain. */
export const DOCUMENT_EXPLAIN_INSTRUCTION = 'Explain the highlight as used in this document.';

/**
 * System prompt for a question about a PDF. `webSearch` mirrors the setting: the two search
 * sentences (the same constant the chat prompts use) are included only while it is on, so a
 * model that was not offered the tool is never told to use it.
 */
export function buildDocumentSystemPrompt(mode: Mode, webSearch: boolean): string {
  const task = mode === 'explain' ? EXPLAIN_TASK : ASK_TASK;
  const grounding = webSearch ? `${GROUNDING} ${GROUNDING_SEARCH}` : GROUNDING;
  const language = mode === 'explain' ? EXPLAIN_LANGUAGE : ASK_LANGUAGE;
  return `${FRAME} ${task} ${STYLE} ${grounding} ${language}`;
}

const attribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function pageEntry(page: ContextPage): string {
  if (page.text !== undefined) return `<page number="${page.page}">${page.text}</page>`;
  const note = page.image ? '[sent as an image above]' : '[omitted]';
  return `<page number="${page.page}" scanned="true">${note}</page>`;
}

/** The line that says which part of the document follows; none when it is all of it. */
function rangeLine(parts: DocumentContextParts): string | null {
  if (parts.first === 1 && parts.last === parts.pageCount) return null;
  return parts.first === parts.last
    ? `[Only page ${parts.first} of ${parts.pageCount} is included.]`
    : `[Only pages ${parts.first}–${parts.last} of ${parts.pageCount} are included.]`;
}

/**
 * The first user message: the page images, each announced by a one-line label, then one text
 * block with the document's pages, the highlight and what is asked.
 *
 * Images come first because the API reads them best ahead of the text. The current page leads,
 * scanned context pages follow in page order.
 *
 * `cache_control` sits on the last block. That block ends the part of the request that stays
 * identical for the life of a popover (every follow-up resends this message unchanged), so a
 * follow-up reads the pages from the prompt cache instead of paying for them again.
 */
export function buildDocumentMessage(
  parts: DocumentContextParts,
  instruction: string = DOCUMENT_EXPLAIN_INSTRUCTION,
): ChatMessage {
  const blocks: Block[] = [];
  const withImage = parts.pages.filter((page) => page.image);
  const ordered = [
    ...withImage.filter((page) => page.page === parts.currentPage),
    ...withImage.filter((page) => page.page !== parts.currentPage),
  ];
  for (const page of ordered) {
    const label =
      page.page === parts.currentPage
        ? `Page ${page.page} (the page the user is reading):`
        : `Page ${page.page}:`;
    blocks.push({ type: 'text', text: label });
    blocks.push({
      type: 'image',
      source: { type: 'base64', media_type: page.image!.mediaType, data: page.image!.data },
    });
  }

  const range = rangeLine(parts);
  const text = [
    `<document name="${attribute(parts.name)}" pages="${parts.pageCount}">`,
    ...(range ? [range] : []),
    ...parts.pages.map(pageEntry),
    '</document>',
    '',
    `<highlight page="${parts.currentPage}">${parts.highlight}</highlight>`,
    '',
    instruction,
  ].join('\n');
  blocks.push({ type: 'text', text, cache_control: { type: 'ephemeral' } });

  return { role: 'user', content: blocks };
}

/**
 * The full request for one answer. `sideThread` holds the popover's completed exchanges
 * (oldest first) and `question` is what is being asked now.
 *
 * The first message never changes within a popover: it carries the pages, the highlight and
 * the first thing asked. Follow-ups are appended as plain user and assistant turns. As on
 * claude.ai, a follow-up uses the Ask system prompt even when the popover opened with Explain.
 */
export function buildDocumentRequest(
  parts: DocumentContextParts,
  mode: Mode,
  question: string | undefined,
  webSearch: boolean,
  sideThread: SideExchange[] = [],
): { system: string; messages: ChatMessage[]; maxTokens: number } {
  const asked = (text: string | undefined): string =>
    text?.trim() ? text.trim() : DOCUMENT_EXPLAIN_INSTRUCTION;

  const messages: ChatMessage[] = [];
  if (sideThread.length === 0) {
    messages.push(buildDocumentMessage(parts, mode === 'ask' ? asked(question) : undefined));
  } else {
    const [first, ...rest] = sideThread;
    messages.push(buildDocumentMessage(parts, asked(first!.question)));
    messages.push({ role: 'assistant', content: first!.answer });
    for (const exchange of rest) {
      messages.push({ role: 'user', content: exchange.question ?? '' });
      messages.push({ role: 'assistant', content: exchange.answer });
    }
    messages.push({ role: 'user', content: question ?? '' });
  }

  return {
    system: buildDocumentSystemPrompt(sideThread.length > 0 ? 'ask' : mode, webSearch),
    messages,
    maxTokens: MAX_ANSWER_TOKENS,
  };
}
