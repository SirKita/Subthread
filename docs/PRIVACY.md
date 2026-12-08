# Subthread — Privacy

Last updated: 2026-12-08

## What Subthread is

Subthread lets you ask quick side questions about text you highlight on claude.ai and in PDFs
you open in its built-in reader. Answers come from Anthropic's API, using your own API key.

Subthread is not affiliated with Anthropic.

## What leaves your browser, and when

Something is sent only when you click Explain or submit a question, and only to Anthropic's API
(`api.anthropic.com`), authenticated with your key:

- **On claude.ai:** the text you highlighted, the message it is in and the messages before it
  (up to your "Conversation context" setting), and your question.
- **In the PDF reader:** the text you highlighted, or an image of the region you selected; the
  text of the pages around it, up to your "PDF context" setting; an image of the page you are
  on; images of scanned pages in that range; the file name; and your question. At "Whole
  document", when a document is too long to send whole: also the text of its first two pages
  and of other pages matching the words of your selection or question.
- **Follow-up questions** resend the same context, plus the earlier questions and answers.
- **With web search on**, Anthropic's web search tool may search the web using your question
  and context. You can turn it off in Settings.

One exception: "Test connection" in Settings sends a fixed test message with your key.

Nothing is sent to us. We run no servers and collect no analytics.

## What is read on your device without being sent

PDFs are opened and drawn locally and are never uploaded as files. Page text is read locally
for search and to prepare context. On claude.ai, the conversation around your selection is read
when you select text. None of it leaves your device until you ask a question.

## What is stored on your device

- Your API key and settings.
- Your side questions from claude.ai: the highlighted text, the conversation text they used,
  the conversation's ID, your questions, the answers and their sources.
- For the PDF reader:
  - a list of recent files: name, size, page count, when you last opened it, where you stopped
    reading (with zoom and layout), a fingerprint of the file, and a file handle that lets
    Chrome reopen the file with your permission, not a copy of the file.
  - cached page text of documents you opened.
  - your side questions, with the quoted text, page position, answers and sources. A selected
    region is stored as a position, not an image.
  - a few display preferences.

Kept at most: 20 recent files, 300 claude.ai side questions (50 per conversation), 500 per PDF.
Older entries are removed automatically.

## How to delete it

- **Side questions:** in History, delete one with the × next to it, or use "Clear history for
  this conversation" or "Clear history for this document". "Clear all history" in Settings
  removes them all.
- **Document records and their cached text:** on the reader's start page, the × next to a
  recent file ("Remove from recent files"), or "Clear recent files". Side questions about a
  document stay until you delete them.
- **Your API key:** empty the field in Settings and save.
- **Everything:** removing the extension deletes everything.

## How Anthropic handles what you send

Anthropic handles what you send under its own terms and privacy policy.

## Why the extension asks for each permission

- **storage:** keeps your API key, settings and claude.ai side questions on your device.
- **api.anthropic.com:** sends your questions to Anthropic's API, the only site the extension
  contacts.
- **Access to claude.ai pages:** notices the text you select, reads the conversation around it
  and shows the toolbar and answer popover. It never types into or changes your conversation.

The PDF reader needs no extra permission and opens only files you choose.

## Contact

Contact: nikitayentus@berkeley.edu
