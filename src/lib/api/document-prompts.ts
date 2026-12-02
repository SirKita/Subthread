// Prompt and request layout for side questions about a PDF (the reader surface). The chat
// prompts live in prompts.ts and are not touched by this file; the two share only the answer
// budget, the Mode type and the web-search sentences.
import type { SideExchange } from '../context/budget';
import type { ContextPage, DocumentContextParts } from '../reader/document-context';
import type { PageImage } from '../reader/page-image';
import type { Block, ChatMessage } from './claude-client';
import { GROUNDING_SEARCH, MAX_ANSWER_TOKENS, type Mode } from './prompts';

// One prompt for Explain, Ask and every follow-up, verbatim from the Phase 8b brief. It must
// not vary with the mode: the system prompt comes before the messages in the API's cache
// prefix, so a prompt that changed between an Explain and its follow-up would make that
// follow-up pay for the pages again.
const FRAME =
  'You are a helper for quick side questions, built into a PDF reader. The user is reading a ' +
  'document and has highlighted a passage or selected a region of a page; they want a quick ' +
  'side answer without leaving the page.';

const EXPLAIN_TASK =
  'When they ask for an explanation, explain the passage or region as it is used in this ' +
  'document, in 2–3 plain sentences. If it is a term, define it as it is used here. If it is a ' +
  'claim, say what it means and why it matters here. If it is a figure, table or equation, say ' +
  'what it shows and how to read it.';

const ASK_TASK =
  'When they ask a question, answer it concisely: at most 5 sentences, unless the question ' +
  'clearly needs more.';

const STYLE =
  'Write plain prose only: no headers, no bullet points, no markdown, no LaTeX, no preamble, ' +
  'and do not restate the passage or refer to it as "the highlighted passage"; just answer ' +
  'directly.';

const GROUNDING =
  'Use the document pages you are given to interpret the selection and the question. If they ' +
  'do not settle the meaning, answer from your own knowledge: do not hedge, and do not tell ' +
  'the user to verify something you already know.';

const LANGUAGE =
  "Answer in the language of the user's question. When there is no question, answer in the " +
  'language of the document.';

/** What the first user message asks for when the popover opened with Explain on a highlight. */
export const DOCUMENT_EXPLAIN_INSTRUCTION = 'Explain the highlight as used in this document.';
/** The same for a region the user drew on a page. */
export const REGION_EXPLAIN_INSTRUCTION = 'Explain the selected region as used in this document.';

/**
 * The system prompt for every question about a PDF. `webSearch` mirrors the setting: the two
 * search sentences (the same constant the chat prompts use) are included only while it is on,
 * so a model that was not offered the tool is never told to use it.
 */
export function buildDocumentSystemPrompt(webSearch: boolean): string {
  const grounding = webSearch ? `${GROUNDING} ${GROUNDING_SEARCH}` : GROUNDING;
  return `${FRAME} ${EXPLAIN_TASK} ${ASK_TASK} ${STYLE} ${grounding} ${LANGUAGE}`;
}

/** What the user selected: the quoted passage, or a picture of the region they drew. */
export type DocumentSelection =
  | { kind: 'text'; page: number; highlight: string }
  | { kind: 'region'; page: number; image: PageImage };

const attribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function pageEntry(page: ContextPage): string {
  if (page.text !== undefined) return `<page number="${page.page}">${page.text}</page>`;
  const note = page.image ? '[sent as an image above]' : '[omitted]';
  return `<page number="${page.page}" scanned="true">${note}</page>`;
}

/** What announces the pages from elsewhere, verbatim from the Phase 9 brief. */
export const RELATED_PAGES_INTRO =
  '[Pages from elsewhere in the document that mention the selection.]';

/** The line that says which part of the document follows; none when it is all of it. */
function rangeLine(parts: DocumentContextParts): string | null {
  if (parts.first === 1 && parts.last === parts.pageCount) return null;
  if (parts.related && parts.related.length > 0) {
    // The window is not all the request carries: say so, in words that do not change with
    // which pages follow (this line is inside the cached document block).
    const range =
      parts.first === parts.last
        ? `Page ${parts.first} of ${parts.pageCount} is`
        : `Pages ${parts.first}–${parts.last} of ${parts.pageCount} are`;
    return `[${range} included in full. Related pages from elsewhere follow the document.]`;
  }
  return parts.first === parts.last
    ? `[Only page ${parts.first} of ${parts.pageCount} is included.]`
    : `[Only pages ${parts.first}–${parts.last} of ${parts.pageCount} are included.]`;
}

const imageBlock = (image: PageImage): Block => ({
  type: 'image',
  source: { type: 'base64', media_type: image.mediaType, data: image.data },
});

/**
 * The blocks of the document itself: the page images, each announced by a one-line label
 * (the current page first, then scanned pages in page order), then one text block with the
 * pages. Nothing here depends on the selection or the question.
 *
 * Cache breakpoint 1 sits on that text block. A second question on the same page sends these
 * blocks byte for byte and reads them from the prompt cache.
 */
export function buildDocumentBlocks(parts: DocumentContextParts): Block[] {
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
    blocks.push({ type: 'text', text: label }, imageBlock(page.image!));
  }
  const range = rangeLine(parts);
  const text = [
    `<document name="${attribute(parts.name)}" pages="${parts.pageCount}">`,
    ...(range ? [range] : []),
    ...parts.pages.map(pageEntry),
    '</document>',
  ].join('\n');
  blocks.push({ type: 'text', text, cache_control: { type: 'ephemeral' } });
  return blocks;
}

/**
 * The pages from elsewhere in the document that mention the selection, as one text block that
 * opens the final part of the message; nothing when there are none. They depend on what was
 * selected and asked, so they come after cache breakpoint 1, never inside the document block.
 */
export function buildRelatedBlocks(parts: DocumentContextParts): Block[] {
  if (!parts.related || parts.related.length === 0) return [];
  const text = [
    RELATED_PAGES_INTRO,
    '<related_pages>',
    ...parts.related.map(({ page, text: body }) => `<page number="${page}">${body}</page>`),
    '</related_pages>',
  ].join('\n');
  return [{ type: 'text', text }];
}

/**
 * The blocks of the selection and what is asked about it. Cache breakpoint 2 sits on the last
 * one: it ends the first message, which every follow-up in the popover resends unchanged.
 */
export function buildSelectionBlocks(selection: DocumentSelection, instruction: string): Block[] {
  if (selection.kind === 'text') {
    return [
      {
        type: 'text',
        text: `<highlight page="${selection.page}">${selection.highlight}</highlight>\n\n${instruction}`,
        cache_control: { type: 'ephemeral' },
      },
    ];
  }
  return [
    { type: 'text', text: `Selected region (from page ${selection.page}):` },
    imageBlock(selection.image),
    {
      type: 'text',
      text: `<selection page="${selection.page}" kind="region">[sent as the image above]</selection>\n\n${instruction}`,
      cache_control: { type: 'ephemeral' },
    },
  ];
}

/** The instruction that stands in for a question when the user pressed Explain. */
export function explainInstruction(selection: DocumentSelection): string {
  return selection.kind === 'region' ? REGION_EXPLAIN_INSTRUCTION : DOCUMENT_EXPLAIN_INSTRUCTION;
}

/**
 * The first user message: the document, then the final part with any related pages, the
 * selection and the instruction.
 */
export function buildDocumentMessage(
  parts: DocumentContextParts,
  selection: DocumentSelection,
  instruction: string = explainInstruction(selection),
): ChatMessage {
  return {
    role: 'user',
    content: [
      ...buildDocumentBlocks(parts),
      ...buildRelatedBlocks(parts),
      ...buildSelectionBlocks(selection, instruction),
    ],
  };
}

/**
 * The full request for one answer. `sideThread` holds the popover's completed exchanges
 * (oldest first) and `question` is what is being asked now.
 *
 * The first message never changes within a popover: it carries the pages, the selection and
 * the first thing asked. Follow-ups are appended as plain question and answer turns. The
 * system prompt is the same for all of them.
 */
export function buildDocumentRequest(
  parts: DocumentContextParts,
  selection: DocumentSelection,
  mode: Mode,
  question: string | undefined,
  webSearch: boolean,
  sideThread: SideExchange[] = [],
): { system: string; messages: ChatMessage[]; maxTokens: number } {
  const asked = (text: string | undefined): string =>
    text?.trim() ? text.trim() : explainInstruction(selection);

  const messages: ChatMessage[] = [];
  if (sideThread.length === 0) {
    const instruction = mode === 'ask' ? asked(question) : explainInstruction(selection);
    messages.push(buildDocumentMessage(parts, selection, instruction));
  } else {
    const [first, ...rest] = sideThread;
    messages.push(buildDocumentMessage(parts, selection, asked(first!.question)));
    messages.push({ role: 'assistant', content: first!.answer });
    for (const exchange of rest) {
      messages.push({ role: 'user', content: exchange.question ?? '' });
      messages.push({ role: 'assistant', content: exchange.answer });
    }
    messages.push({ role: 'user', content: question ?? '' });
  }

  return {
    system: buildDocumentSystemPrompt(webSearch),
    messages,
    maxTokens: MAX_ANSWER_TOKENS,
  };
}
