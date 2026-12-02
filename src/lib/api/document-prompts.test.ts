import { describe, expect, it } from 'vitest';
import type { ContextPage, DocumentContextParts } from '../reader/document-context';
import type { PageImage } from '../reader/page-image';
import type { Block } from './claude-client';
import {
  buildDocumentBlocks,
  buildDocumentMessage,
  buildDocumentRequest,
  buildDocumentSystemPrompt,
  buildRelatedBlocks,
  DOCUMENT_EXPLAIN_INSTRUCTION,
  REGION_EXPLAIN_INSTRUCTION,
  RELATED_PAGES_INTRO,
  type DocumentSelection,
} from './document-prompts';
import { buildSystemPrompt, GROUNDING_SEARCH, MAX_ANSWER_TOKENS } from './prompts';

// The one document prompt of the Phase 8b brief, verbatim, in both variants.
const SEARCH_ON =
  'You are a helper for quick side questions, built into a PDF reader. The user is reading a document and has highlighted a passage or selected a region of a page; they want a quick side answer without leaving the page. When they ask for an explanation, explain the passage or region as it is used in this document, in 2–3 plain sentences. If it is a term, define it as it is used here. If it is a claim, say what it means and why it matters here. If it is a figure, table or equation, say what it shows and how to read it. When they ask a question, answer it concisely: at most 5 sentences, unless the question clearly needs more. Write plain prose only: no headers, no bullet points, no markdown, no LaTeX, no preamble, and do not restate the passage or refer to it as "the highlighted passage"; just answer directly. Use the document pages you are given to interpret the selection and the question. If they do not settle the meaning, answer from your own knowledge: do not hedge, and do not tell the user to verify something you already know. Use web search only when the answer depends on current, recent, or verifiable specifics (news, prices, versions, named people or organizations, dates, or claims you would otherwise be guessing at). When you search, keep the answer as short as before and cite sources. Answer in the language of the user\'s question. When there is no question, answer in the language of the document.';
const SEARCH_OFF =
  'You are a helper for quick side questions, built into a PDF reader. The user is reading a document and has highlighted a passage or selected a region of a page; they want a quick side answer without leaving the page. When they ask for an explanation, explain the passage or region as it is used in this document, in 2–3 plain sentences. If it is a term, define it as it is used here. If it is a claim, say what it means and why it matters here. If it is a figure, table or equation, say what it shows and how to read it. When they ask a question, answer it concisely: at most 5 sentences, unless the question clearly needs more. Write plain prose only: no headers, no bullet points, no markdown, no LaTeX, no preamble, and do not restate the passage or refer to it as "the highlighted passage"; just answer directly. Use the document pages you are given to interpret the selection and the question. If they do not settle the meaning, answer from your own knowledge: do not hedge, and do not tell the user to verify something you already know. Answer in the language of the user\'s question. When there is no question, answer in the language of the document.';

const image = (page: number, data = `IMAGE${page}`): PageImage => ({
  page,
  mediaType: 'image/webp',
  data,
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
  pages: [textPage(12), scannedPage(13), { ...textPage(14), image: image(14) }, textPage(15)],
  first: 12,
  last: 15,
  partial: false,
  imageCount: 2,
  estimatedTokens: 5000,
};
const TEXT: DocumentSelection = {
  kind: 'text',
  page: 14,
  highlight: 'scaled dot-product attention',
};
const REGION: DocumentSelection = { kind: 'region', page: 14, image: image(14, 'CROP') };

const DOCUMENT_BLOCK = [
  '<document name="paper.pdf" pages="68">',
  '[Only pages 12–15 of 68 are included.]',
  '<page number="12">Text of page 12.</page>',
  '<page number="13" scanned="true">[sent as an image above]</page>',
  '<page number="14">Text of page 14.</page>',
  '<page number="15">Text of page 15.</page>',
  '</document>',
].join('\n');

const blocksOf = (
  parts: DocumentContextParts,
  selection: DocumentSelection = TEXT,
  instruction?: string,
): Block[] => buildDocumentMessage(parts, selection, instruction).content as Block[];
const textOf = (block: Block | undefined): string => {
  if (block?.type !== 'text') throw new Error('not a text block');
  return block.text;
};
/** The text of the document block: the last block of the document part. */
const documentText = (parts: DocumentContextParts): string =>
  textOf(buildDocumentBlocks(parts).at(-1));
const breakpoints = (blocks: Block[]): number[] =>
  blocks.flatMap((block, index) => ('cache_control' in block ? [index] : []));

describe('buildDocumentSystemPrompt', () => {
  it('with web search on, verbatim', () => {
    expect(buildDocumentSystemPrompt(true)).toBe(SEARCH_ON);
  });

  it('with web search off, verbatim: the two search sentences are gone, nothing else', () => {
    expect(buildDocumentSystemPrompt(false)).toBe(SEARCH_OFF);
    expect(SEARCH_ON.replace(` ${GROUNDING_SEARCH}`, '')).toBe(SEARCH_OFF);
  });

  it('uses the very same search sentences as the chat prompts, under the same rule', () => {
    for (const mode of ['explain', 'ask'] as const) {
      expect(buildSystemPrompt(mode, true)).toContain(GROUNDING_SEARCH);
      expect(buildSystemPrompt(mode, false)).not.toContain(GROUNDING_SEARCH);
    }
    expect(buildDocumentSystemPrompt(true)).toContain(GROUNDING_SEARCH);
    expect(buildDocumentSystemPrompt(false)).not.toContain('web search');
  });

  it('never talks about a conversation, and the chat prompt never about a document', () => {
    expect(buildDocumentSystemPrompt(true)).not.toMatch(/conversation|Claude web app/);
    expect(buildSystemPrompt('explain', true)).not.toMatch(/PDF|document/);
  });
});

describe('the first user message for a highlight', () => {
  it('is labelled images, the document block, then the highlight with the instruction', () => {
    const message = buildDocumentMessage(PARTS, TEXT);
    const blocks = message.content as Block[];
    expect(message.role).toBe('user');
    expect(blocks.map((b) => b.type)).toEqual(['text', 'image', 'text', 'image', 'text', 'text']);
    expect(blocks[0]).toEqual({ type: 'text', text: 'Page 14 (the page the user is reading):' });
    expect(blocks[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/webp', data: 'IMAGE14' },
    });
    expect(blocks[2]).toEqual({ type: 'text', text: 'Page 13:' });
    expect(blocks[3]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/webp', data: 'IMAGE13' },
    });
    expect(blocks[4]).toEqual({
      type: 'text',
      text: DOCUMENT_BLOCK,
      cache_control: { type: 'ephemeral' },
    });
    expect(blocks[5]).toEqual({
      type: 'text',
      text: '<highlight page="14">scaled dot-product attention</highlight>\n\nExplain the highlight as used in this document.',
      cache_control: { type: 'ephemeral' },
    });
    expect(DOCUMENT_EXPLAIN_INSTRUCTION).toBe('Explain the highlight as used in this document.');
  });

  it('has two cache breakpoints: the document block and the last block', () => {
    expect(breakpoints(blocksOf(PARTS))).toEqual([4, 5]);
  });

  it('ends with the user question instead of the Explain instruction when one is given', () => {
    const text = textOf(blocksOf(PARTS, TEXT, 'Why is it scaled?').at(-1));
    expect(text).toBe(
      '<highlight page="14">scaled dot-product attention</highlight>\n\nWhy is it scaled?',
    );
  });

  it('keeps the highlight as it is', () => {
    const text = textOf(blocksOf(PARTS, { ...TEXT, highlight: 'a < b & c' }).at(-1));
    expect(text).toContain('<highlight page="14">a < b & c</highlight>');
  });
});

describe('the first user message for a region', () => {
  it('ends with the region label, the crop and the selection tag with the instruction', () => {
    const blocks = blocksOf(PARTS, REGION);
    expect(blocks.map((b) => b.type)).toEqual([
      'text',
      'image',
      'text',
      'image',
      'text',
      'text',
      'image',
      'text',
    ]);
    expect(blocks[4]).toEqual({
      type: 'text',
      text: DOCUMENT_BLOCK,
      cache_control: { type: 'ephemeral' },
    });
    expect(blocks[5]).toEqual({ type: 'text', text: 'Selected region (from page 14):' });
    expect(blocks[6]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/webp', data: 'CROP' },
    });
    expect(blocks[7]).toEqual({
      type: 'text',
      text: '<selection page="14" kind="region">[sent as the image above]</selection>\n\nExplain the selected region as used in this document.',
      cache_control: { type: 'ephemeral' },
    });
    expect(REGION_EXPLAIN_INSTRUCTION).toBe(
      'Explain the selected region as used in this document.',
    );
  });

  it('has the same two breakpoints: the document block and the last block', () => {
    expect(breakpoints(blocksOf(PARTS, REGION))).toEqual([4, 7]);
  });

  it('a question about a region takes the place of the instruction', () => {
    expect(textOf(blocksOf(PARTS, REGION, 'What does the y axis show?').at(-1))).toBe(
      '<selection page="14" kind="region">[sent as the image above]</selection>\n\nWhat does the y axis show?',
    );
  });
});

describe('the document part of the message', () => {
  it('is the same bytes whatever was selected or asked on that page', () => {
    const stable = JSON.stringify(buildDocumentBlocks(PARTS));
    const variants: Block[][] = [
      blocksOf(PARTS, TEXT),
      blocksOf(PARTS, { ...TEXT, highlight: 'another passage, much longer than the first' }),
      blocksOf(PARTS, TEXT, 'A question?'),
      blocksOf(PARTS, REGION),
    ];
    for (const blocks of variants) {
      expect(JSON.stringify(blocks.slice(0, 5))).toBe(stable);
    }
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
    const labels = buildDocumentBlocks(parts)
      .filter((b, i, all) => b.type === 'text' && all[i + 1]?.type === 'image')
      .map(textOf);
    expect(labels).toEqual([
      'Page 14 (the page the user is reading):',
      'Page 11:',
      'Page 13:',
      'Page 16:',
    ]);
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
    expect(documentText(whole).split('\n').slice(0, 2)).toEqual([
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
    expect(documentText(one)).toContain('[Only page 14 of 68 is included.]');
  });

  it('marks a scanned current page as sent above and gives it no text', () => {
    const parts: DocumentContextParts = {
      ...PARTS,
      pages: [textPage(13), scannedPage(14), textPage(15)],
      first: 13,
      last: 15,
    };
    expect(buildDocumentBlocks(parts).map((b) => b.type)).toEqual(['text', 'image', 'text']);
    expect(documentText(parts)).toContain(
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
    expect(buildDocumentBlocks(parts).filter((b) => b.type === 'image')).toHaveLength(1);
    expect(documentText(parts)).toContain('<page number="13" scanned="true">[omitted]</page>');
  });

  it('escapes a file name that would break the name attribute', () => {
    expect(documentText({ ...PARTS, name: 'A "quoted" <b>&co.pdf' }).split('\n')[0]).toBe(
      '<document name="A &quot;quoted&quot; &lt;b&gt;&amp;co.pdf" pages="68">',
    );
  });

  it('keeps page text as it is, line breaks included', () => {
    const parts: DocumentContextParts = {
      ...PARTS,
      pages: [{ ...textPage(14, 'line one\nline two'), image: image(14) }],
      first: 14,
      last: 14,
    };
    expect(documentText(parts)).toContain('<page number="14">line one\nline two</page>');
  });
});

describe('buildDocumentRequest', () => {
  it('Explain: the system prompt, one user message, the shared answer budget', () => {
    const request = buildDocumentRequest(PARTS, TEXT, 'explain', undefined, true);
    expect(request.system).toBe(SEARCH_ON);
    expect(request.messages).toEqual([buildDocumentMessage(PARTS, TEXT)]);
    expect(request.maxTokens).toBe(MAX_ANSWER_TOKENS);
  });

  it('Ask: the trimmed question ends the first message', () => {
    const request = buildDocumentRequest(PARTS, TEXT, 'ask', '  Why is it scaled?  ', false);
    expect(request.system).toBe(SEARCH_OFF);
    expect(request.messages).toEqual([buildDocumentMessage(PARTS, TEXT, 'Why is it scaled?')]);
  });

  it('Ask without a question falls back to the Explain instruction of that selection', () => {
    expect(buildDocumentRequest(PARTS, TEXT, 'ask', '   ', true).messages).toEqual([
      buildDocumentMessage(PARTS, TEXT),
    ]);
    expect(buildDocumentRequest(PARTS, REGION, 'ask', undefined, true).messages).toEqual([
      buildDocumentMessage(PARTS, REGION, REGION_EXPLAIN_INSTRUCTION),
    ]);
  });

  it('a follow-up resends the identical first message, then plain question turns', () => {
    const first = buildDocumentRequest(PARTS, TEXT, 'explain', undefined, true);
    const followUp = buildDocumentRequest(PARTS, TEXT, 'explain', 'And why scaled?', true, [
      { answer: 'It is attention with a scaling factor.' },
    ]);
    expect(JSON.stringify(followUp.messages[0])).toBe(JSON.stringify(first.messages[0]));
    expect(followUp.messages.slice(1)).toEqual([
      { role: 'assistant', content: 'It is attention with a scaling factor.' },
      { role: 'user', content: 'And why scaled?' },
    ]);
  });

  it('a follow-up after Ask keeps the first question in the first message', () => {
    const request = buildDocumentRequest(PARTS, REGION, 'ask', 'Third?', true, [
      { question: 'First?', answer: 'One.' },
      { question: 'Second?', answer: 'Two.' },
    ]);
    expect(request.messages[0]).toEqual(buildDocumentMessage(PARTS, REGION, 'First?'));
    expect(request.messages.slice(1)).toEqual([
      { role: 'assistant', content: 'One.' },
      { role: 'user', content: 'Second?' },
      { role: 'assistant', content: 'Two.' },
      { role: 'user', content: 'Third?' },
    ]);
  });

  it('uses one system prompt for Explain, Ask and every follow-up', () => {
    const thread = [{ answer: 'An answer.' }];
    const systems = [
      buildDocumentRequest(PARTS, TEXT, 'explain', undefined, true).system,
      buildDocumentRequest(PARTS, TEXT, 'ask', 'Why?', true).system,
      buildDocumentRequest(PARTS, TEXT, 'explain', 'Why?', true, thread).system,
      buildDocumentRequest(PARTS, REGION, 'explain', undefined, true).system,
      buildDocumentRequest(PARTS, REGION, 'ask', 'Why?', true, thread).system,
    ];
    expect(new Set(systems)).toEqual(new Set([SEARCH_ON]));
  });

  it('only the first message carries blocks and cache breakpoints', () => {
    const request = buildDocumentRequest(PARTS, TEXT, 'explain', 'More?', true, [
      { answer: 'An answer.' },
      { question: 'Again?', answer: 'Another.' },
    ]);
    expect(Array.isArray(request.messages[0]!.content)).toBe(true);
    for (const message of request.messages.slice(1)) {
      expect(typeof message.content).toBe('string');
    }
    expect(JSON.stringify(request).split('cache_control')).toHaveLength(3);
  });

  it('sends the web search setting through the system prompt only', () => {
    const on = buildDocumentRequest(PARTS, TEXT, 'explain', undefined, true);
    const off = buildDocumentRequest(PARTS, TEXT, 'explain', undefined, false);
    expect(on.messages).toEqual(off.messages);
    expect(on.system).not.toBe(off.system);
  });
});

describe('related pages from elsewhere in the document', () => {
  /** Pages 320 to 322 of 450 around page 321, with pages 1, 12 and 400 from elsewhere. */
  const RELATED: DocumentContextParts = {
    name: 'book.pdf',
    pageCount: 450,
    currentPage: 321,
    pages: [textPage(320), { ...textPage(321), image: image(321) }, textPage(322)],
    first: 320,
    last: 322,
    partial: true,
    imageCount: 1,
    estimatedTokens: 9000,
    related: [
      { page: 1, text: 'Title page.' },
      { page: 12, text: 'Attention is first\nmentioned here.' },
      { page: 400, text: 'Attention again.' },
    ],
  };
  const texts = (blocks: Block[]): string[] =>
    blocks.map((block) => (block.type === 'text' ? block.text : `<${block.type}>`));

  it('go in the final part, before the selection: an intro line and one tag per page', () => {
    expect(buildRelatedBlocks(RELATED)).toEqual([
      {
        type: 'text',
        text:
          '[Pages from elsewhere in the document that mention the selection.]\n' +
          '<related_pages>\n' +
          '<page number="1">Title page.</page>\n' +
          '<page number="12">Attention is first\nmentioned here.</page>\n' +
          '<page number="400">Attention again.</page>\n' +
          '</related_pages>',
      },
    ]);
    expect(RELATED_PAGES_INTRO).toBe(
      '[Pages from elsewhere in the document that mention the selection.]',
    );
  });

  it('the message is: page image, the document block, the related pages, then the highlight', () => {
    const content = buildDocumentMessage(RELATED, { ...TEXT, page: 321 }).content as Block[];
    expect(content.map((block) => block.type)).toEqual(['text', 'image', 'text', 'text', 'text']);
    expect(texts(content)[0]).toBe('Page 321 (the page the user is reading):');
    expect(texts(content)[2]!.startsWith('<document name="book.pdf" pages="450">')).toBe(true);
    expect(texts(content)[3]!.startsWith(RELATED_PAGES_INTRO + '\n<related_pages>\n')).toBe(true);
    expect(texts(content)[4]).toBe(
      `<highlight page="321">scaled dot-product attention</highlight>\n\n${DOCUMENT_EXPLAIN_INSTRUCTION}`,
    );
  });

  it('keeps the two cache breakpoints where they were: the document block and the last block', () => {
    const content = buildDocumentMessage(RELATED, { ...TEXT, page: 321 }).content as Block[];
    expect(content.flatMap((block, index) => (block.cache_control ? [index] : []))).toEqual([2, 4]);
    // The related pages change with the selection: they carry no breakpoint of their own.
    expect(buildRelatedBlocks(RELATED)[0]!.cache_control).toBeUndefined();
  });

  it('for a region they stand before the label, the crop and the selection tag', () => {
    const content = buildDocumentMessage(RELATED, { ...REGION, page: 321 }).content as Block[];
    expect(content.map((block) => block.type)).toEqual([
      'text',
      'image',
      'text',
      'text',
      'text',
      'image',
      'text',
    ]);
    expect(texts(content)[3]!.startsWith(RELATED_PAGES_INTRO)).toBe(true);
    expect(texts(content)[4]).toBe('Selected region (from page 321):');
    expect(content.flatMap((block, index) => (block.cache_control ? [index] : []))).toEqual([2, 6]);
  });

  it('the document block opens with a line that says related pages follow', () => {
    const lines = (buildDocumentBlocks(RELATED).at(-1) as { text: string }).text.split('\n');
    expect(lines.slice(0, 3)).toEqual([
      '<document name="book.pdf" pages="450">',
      '[Pages 320–322 of 450 are included in full. Related pages from elsewhere follow the document.]',
      '<page number="320">Text of page 320.</page>',
    ]);
    const single = { ...RELATED, pages: [RELATED.pages[1]!], first: 321, last: 321 };
    expect((buildDocumentBlocks(single).at(-1) as { text: string }).text.split('\n')[1]).toBe(
      '[Page 321 of 450 is included in full. Related pages from elsewhere follow the document.]',
    );
  });

  it('the document block is the same bytes whichever related pages follow', () => {
    const other = { ...RELATED, related: [{ page: 77, text: 'Something else.' }] };
    expect(buildDocumentBlocks(other)).toEqual(buildDocumentBlocks(RELATED));
  });

  it('without related pages nothing is added and the opening line is the earlier one', () => {
    for (const none of [
      { ...RELATED, related: [] },
      { ...RELATED, related: undefined },
    ]) {
      expect(buildRelatedBlocks(none)).toEqual([]);
      const content = buildDocumentMessage(none, { ...TEXT, page: 321 }).content as Block[];
      expect(content.map((block) => block.type)).toEqual(['text', 'image', 'text', 'text']);
      expect(texts(content)[2]!.split('\n')[1]).toBe('[Only pages 320–322 of 450 are included.]');
    }
  });

  it('a follow-up resends the first message with its related pages unchanged', () => {
    const first = buildDocumentRequest(RELATED, { ...TEXT, page: 321 }, 'explain', undefined, true);
    const followUp = buildDocumentRequest(
      RELATED,
      { ...TEXT, page: 321 },
      'explain',
      'And then?',
      true,
      [{ answer: 'An answer.' }],
    );
    expect(followUp.messages[0]).toEqual(first.messages[0]);
    expect(JSON.stringify(followUp).split('cache_control')).toHaveLength(3);
  });
});
