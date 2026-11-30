import { describe, expect, it } from 'vitest';
import type { ContextPage, DocumentContextParts } from '../reader/document-context';
import type { PageImage } from '../reader/page-image';
import type { Block } from './claude-client';
import {
  buildDocumentMessage,
  buildDocumentRequest,
  buildDocumentSystemPrompt,
  DOCUMENT_EXPLAIN_INSTRUCTION,
} from './document-prompts';
import { buildSystemPrompt, GROUNDING_SEARCH, MAX_ANSWER_TOKENS } from './prompts';

// The six sentences of the Phase 8a brief, verbatim.
const FRAME =
  'You are a helper for quick side questions, built into a PDF reader. The user is reading a document and has highlighted a passage in it; they want a quick side answer without leaving the page.';
const EXPLAIN_TASK =
  'Explain the highlighted passage as it is used in this document, in 2–3 plain sentences. If it is a term, define it as it is used here. If it is a claim, say what it means and why it matters here.';
const ASK_TASK =
  "Answer the user's question about the highlighted passage. Be concise: at most 5 sentences, unless the question clearly needs more.";
const STYLE =
  'Write plain prose only: no headers, no bullet points, no markdown, no LaTeX, no preamble, and do not restate the passage or refer to it as "the highlighted passage"; just answer directly.';
const GROUNDING =
  'Use the document pages you are given to interpret the passage and the question. If they do not settle the meaning, answer from your own knowledge: do not hedge, and do not tell the user to verify something you already know.';
// The chat prompts' two web-search sentences, verbatim.
const SEARCH =
  'Use web search only when the answer depends on current, recent, or verifiable specifics (news, prices, versions, named people or organizations, dates, or claims you would otherwise be guessing at). When you search, keep the answer as short as before and cite sources.';

const image = (page: number): PageImage => ({
  page,
  mediaType: 'image/webp',
  data: `IMAGE${page}`,
  width: 1108,
  height: 1568,
  tokens: 2240,
});
const textPage = (page: number, text = `Text of page ${page}.`): ContextPage => ({
  page,
  text,
  scanned: false,
  omitted: false,
});
const scannedPage = (page: number, sent = true): ContextPage => ({
  page,
  ...(sent ? { image: image(page) } : {}),
  scanned: true,
  omitted: !sent,
});

/** Pages 12 to 15 of 68 around page 14; page 13 is a scan. */
const PARTS: DocumentContextParts = {
  name: 'paper.pdf',
  pageCount: 68,
  currentPage: 14,
  highlight: 'scaled dot-product attention',
  pages: [textPage(12), scannedPage(13), { ...textPage(14), image: image(14) }, textPage(15)],
  first: 12,
  last: 15,
  fellBack: false,
  imageCount: 2,
  estimatedTokens: 5000,
};

const blocksOf = (parts: DocumentContextParts, instruction?: string): Block[] =>
  buildDocumentMessage(parts, instruction).content as Block[];
const lastText = (blocks: Block[]): string => {
  const last = blocks.at(-1)!;
  if (last.type !== 'text') throw new Error('the last block is not text');
  return last.text;
};

describe('buildDocumentSystemPrompt', () => {
  it('Explain with web search on, verbatim', () => {
    expect(buildDocumentSystemPrompt('explain', true)).toBe(
      `${FRAME} ${EXPLAIN_TASK} ${STYLE} ${GROUNDING} ${SEARCH} Answer in the language of the document.`,
    );
  });

  it('Ask with web search on, verbatim', () => {
    expect(buildDocumentSystemPrompt('ask', true)).toBe(
      `${FRAME} ${ASK_TASK} ${STYLE} ${GROUNDING} ${SEARCH} Answer in the language of the user's question.`,
    );
  });

  it('with web search off the two search sentences are gone and nothing else changes', () => {
    expect(buildDocumentSystemPrompt('explain', false)).toBe(
      `${FRAME} ${EXPLAIN_TASK} ${STYLE} ${GROUNDING} Answer in the language of the document.`,
    );
    expect(buildDocumentSystemPrompt('ask', false)).toBe(
      `${FRAME} ${ASK_TASK} ${STYLE} ${GROUNDING} Answer in the language of the user's question.`,
    );
    for (const mode of ['explain', 'ask'] as const) {
      expect(buildDocumentSystemPrompt(mode, false)).not.toMatch(/search/i);
    }
  });

  it('uses the very same search sentences as the chat prompts, under the same rule', () => {
    expect(GROUNDING_SEARCH).toBe(SEARCH);
    for (const mode of ['explain', 'ask'] as const) {
      expect(buildDocumentSystemPrompt(mode, true)).toContain(GROUNDING_SEARCH);
      expect(buildSystemPrompt(mode, true)).toContain(GROUNDING_SEARCH);
      expect(buildSystemPrompt(mode, false)).not.toContain(GROUNDING_SEARCH);
    }
  });

  it('never talks about a conversation, and the chat prompt never about a document', () => {
    for (const mode of ['explain', 'ask'] as const) {
      expect(buildDocumentSystemPrompt(mode, true)).not.toMatch(/conversation|Claude web app/);
      expect(buildSystemPrompt(mode, true)).not.toMatch(/PDF|document/);
    }
  });
});

describe('buildDocumentMessage: the first user message', () => {
  it('is a user message of blocks: labelled images first, then one text block', () => {
    const message = buildDocumentMessage(PARTS);
    expect(message.role).toBe('user');
    expect((message.content as Block[]).map((b) => b.type)).toEqual([
      'text',
      'image',
      'text',
      'image',
      'text',
    ]);
  });

  it('puts the current page image first, announced as the page the user is reading', () => {
    const blocks = blocksOf(PARTS);
    expect(blocks[0]).toEqual({ type: 'text', text: 'Page 14 (the page the user is reading):' });
    expect(blocks[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/webp', data: 'IMAGE14' },
    });
  });

  it('labels a scanned context page with its page number only', () => {
    const blocks = blocksOf(PARTS);
    expect(blocks[2]).toEqual({ type: 'text', text: 'Page 13:' });
    expect(blocks[3]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/webp', data: 'IMAGE13' },
    });
  });

  it('lists scanned context pages in page order after the current page', () => {
    const parts: DocumentContextParts = {
      ...PARTS,
      pages: [
        scannedPage(11),
        scannedPage(13),
        { ...textPage(14), image: image(14) },
        scannedPage(16),
      ],
      first: 11,
      last: 16,
    };
    const labels = blocksOf(parts)
      .filter((b, i, all) => b.type === 'text' && all[i + 1]?.type === 'image')
      .map((b) => (b.type === 'text' ? b.text : ''));
    expect(labels).toEqual([
      'Page 14 (the page the user is reading):',
      'Page 11:',
      'Page 13:',
      'Page 16:',
    ]);
  });

  it('writes the document block, the highlight and the instruction, exactly', () => {
    expect(lastText(blocksOf(PARTS))).toBe(
      [
        '<document name="paper.pdf" pages="68">',
        '[Only pages 12–15 of 68 are included.]',
        '<page number="12">Text of page 12.</page>',
        '<page number="13" scanned="true">[sent as an image above]</page>',
        '<page number="14">Text of page 14.</page>',
        '<page number="15">Text of page 15.</page>',
        '</document>',
        '',
        '<highlight page="14">scaled dot-product attention</highlight>',
        '',
        'Explain the highlight as used in this document.',
      ].join('\n'),
    );
    expect(DOCUMENT_EXPLAIN_INSTRUCTION).toBe('Explain the highlight as used in this document.');
  });

  it('ends with the user question instead of the Explain instruction when one is given', () => {
    const text = lastText(blocksOf(PARTS, 'Why is it scaled?'));
    expect(text.endsWith('</highlight>\n\nWhy is it scaled?')).toBe(true);
    expect(text).not.toContain(DOCUMENT_EXPLAIN_INSTRUCTION);
  });

  it('omits the "Only pages" line when every page is included', () => {
    const whole: DocumentContextParts = {
      ...PARTS,
      pageCount: 3,
      currentPage: 2,
      pages: [textPage(1), { ...textPage(2), image: image(2) }, textPage(3)],
      first: 1,
      last: 3,
    };
    const text = lastText(blocksOf(whole));
    expect(text).not.toContain('[Only');
    expect(text.split('\n').slice(0, 2)).toEqual([
      '<document name="paper.pdf" pages="3">',
      '<page number="1">Text of page 1.</page>',
    ]);
  });

  it('names a single included page in the singular', () => {
    const one: DocumentContextParts = {
      ...PARTS,
      pages: [{ ...textPage(14), image: image(14) }],
      first: 14,
      last: 14,
    };
    expect(lastText(blocksOf(one))).toContain('[Only page 14 of 68 is included.]');
  });

  it('marks a scanned current page as sent above and gives it no text', () => {
    const parts: DocumentContextParts = {
      ...PARTS,
      pages: [textPage(13), scannedPage(14), textPage(15)],
      first: 13,
      last: 15,
    };
    const blocks = blocksOf(parts);
    expect(blocks.map((b) => b.type)).toEqual(['text', 'image', 'text']);
    expect(lastText(blocks)).toContain(
      '<page number="14" scanned="true">[sent as an image above]</page>',
    );
  });

  it('lists a scanned page that did not fit as omitted, with no image for it', () => {
    const parts: DocumentContextParts = {
      ...PARTS,
      pages: [scannedPage(13, false), { ...textPage(14), image: image(14) }],
      first: 13,
      last: 14,
    };
    const blocks = blocksOf(parts);
    expect(blocks.filter((b) => b.type === 'image')).toHaveLength(1);
    expect(lastText(blocks)).toContain('<page number="13" scanned="true">[omitted]</page>');
  });

  it('escapes a file name that would break the name attribute', () => {
    const text = lastText(blocksOf({ ...PARTS, name: 'A "quoted" <b>&co.pdf' }));
    expect(text.split('\n')[0]).toBe(
      '<document name="A &quot;quoted&quot; &lt;b&gt;&amp;co.pdf" pages="68">',
    );
  });

  it('keeps page text and highlight as they are, line breaks included', () => {
    const parts: DocumentContextParts = {
      ...PARTS,
      highlight: 'a < b & c',
      pages: [{ ...textPage(14, 'line one\nline two'), image: image(14) }],
      first: 14,
      last: 14,
    };
    const text = lastText(blocksOf(parts));
    expect(text).toContain('<page number="14">line one\nline two</page>');
    expect(text).toContain('<highlight page="14">a < b & c</highlight>');
  });

  it('puts one cache breakpoint on the last block and nowhere else', () => {
    const blocks = blocksOf(PARTS);
    expect(blocks.at(-1)).toMatchObject({ type: 'text', cache_control: { type: 'ephemeral' } });
    expect(blocks.slice(0, -1).some((b) => 'cache_control' in b)).toBe(false);
  });
});

describe('buildDocumentRequest', () => {
  it('Explain: explain system prompt, one user message, the shared answer budget', () => {
    const request = buildDocumentRequest(PARTS, 'explain', undefined, true);
    expect(request.system).toBe(buildDocumentSystemPrompt('explain', true));
    expect(request.messages).toEqual([buildDocumentMessage(PARTS)]);
    expect(request.maxTokens).toBe(MAX_ANSWER_TOKENS);
  });

  it('Ask: ask system prompt, the trimmed question ends the first message', () => {
    const request = buildDocumentRequest(PARTS, 'ask', '  Why is it scaled?  ', false);
    expect(request.system).toBe(buildDocumentSystemPrompt('ask', false));
    expect(request.messages).toEqual([buildDocumentMessage(PARTS, 'Why is it scaled?')]);
  });

  it('Ask without a question falls back to the Explain instruction rather than sending nothing', () => {
    const request = buildDocumentRequest(PARTS, 'ask', '   ', true);
    expect(request.messages).toEqual([buildDocumentMessage(PARTS)]);
  });

  it('a follow-up resends the identical first message, then alternates turns', () => {
    const first = buildDocumentRequest(PARTS, 'explain', undefined, true);
    const followUp = buildDocumentRequest(PARTS, 'explain', 'And the scaling?', true, [
      { answer: 'It is the attention function of the Transformer.' },
    ]);

    expect(JSON.stringify(followUp.messages[0])).toBe(JSON.stringify(first.messages[0]));
    expect(followUp.messages.slice(1)).toEqual([
      { role: 'assistant', content: 'It is the attention function of the Transformer.' },
      { role: 'user', content: 'And the scaling?' },
    ]);
  });

  it('a follow-up after Ask keeps the first question in the first message', () => {
    const first = buildDocumentRequest(PARTS, 'ask', 'Why is it scaled?', true);
    const second = buildDocumentRequest(PARTS, 'ask', 'By what?', true, [
      { question: 'Why is it scaled?', answer: 'To keep gradients useful.' },
    ]);
    const third = buildDocumentRequest(PARTS, 'ask', 'Who proposed it?', true, [
      { question: 'Why is it scaled?', answer: 'To keep gradients useful.' },
      { question: 'By what?', answer: 'By the square root of the key dimension.' },
    ]);

    for (const later of [second, third]) {
      expect(JSON.stringify(later.messages[0])).toBe(JSON.stringify(first.messages[0]));
    }
    expect(third.messages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ]);
    expect(third.messages.slice(1).map((m) => m.content)).toEqual([
      'To keep gradients useful.',
      'By what?',
      'By the square root of the key dimension.',
      'Who proposed it?',
    ]);
  });

  it('follow-ups use the Ask system prompt even when the popover opened with Explain', () => {
    const followUp = buildDocumentRequest(PARTS, 'explain', 'And the scaling?', true, [
      { answer: 'An answer.' },
    ]);
    expect(followUp.system).toBe(buildDocumentSystemPrompt('ask', true));
  });

  it('keeps the system prompt the same from the first Ask through its follow-ups', () => {
    const first = buildDocumentRequest(PARTS, 'ask', 'Why?', true);
    const followUp = buildDocumentRequest(PARTS, 'ask', 'How?', true, [
      { question: 'Why?', answer: 'Because.' },
    ]);
    expect(followUp.system).toBe(first.system);
  });

  it('only the first message carries blocks and a cache breakpoint', () => {
    const request = buildDocumentRequest(PARTS, 'ask', 'More?', true, [
      { question: 'Why?', answer: 'Because.' },
    ]);
    expect(Array.isArray(request.messages[0]!.content)).toBe(true);
    expect(request.messages.slice(1).every((m) => typeof m.content === 'string')).toBe(true);
    expect(JSON.stringify(request).match(/cache_control/g)).toHaveLength(1);
  });

  it('sends the web search setting through the system prompt only', () => {
    const on = buildDocumentRequest(PARTS, 'explain', undefined, true);
    const off = buildDocumentRequest(PARTS, 'explain', undefined, false);
    expect(on.messages).toEqual(off.messages);
    expect(on.system).not.toBe(off.system);
  });
});
