# Store listing

Paste-ready source for the Chrome Web Store dashboard, version 2.0.0: the first release with
the PDF reader (the store has 1.1.0). One fenced block per dashboard field, in the order the
dashboard shows them; paste what is inside the fence. Text outside a fence is for us.

The zip to upload comes from `pnpm zip` (`.output/subthread-2.0.0-chrome.zip`). The release
steps are in `docs/RELEASING.md`.

## Store listing tab

### Title (comes from the package, cannot be edited)

```text
Subthread
```

### Summary (comes from the package, cannot be edited)

`appDescription` in `public/_locales/en/messages.json`; at most 132 characters, held by a test.
The German summary comes from `public/_locales/de/messages.json` the same way.

```text
Highlight any phrase in a claude.ai conversation or a PDF and ask a quick side question about it, without losing your place.
```

### Description

```text
Subthread lets you ask a quick side question about anything you highlight, without losing your place.

ON CLAUDE.AI
Claude mentions a term you don't know halfway through an answer. Asking about it costs a full reply and derails the conversation. With Subthread, highlight the phrase and click Explain, or type your own question. A short answer appears in a small popover next to the text. Your main chat is untouched.

IN PDFS
Click the Subthread icon to open the built-in PDF reader, then open or drag in a file. Highlight a passage to get the same Explain and Ask buttons. Drag a box around a figure, table, equation or scanned page to ask about that. Answers use the pages around your selection as context and, on long documents, pages elsewhere that mention it.

• Follow-up questions stay in the popover
• Your questions are saved and marked in the margin, so you can reopen them later
• Search, outline, two-page view and dark mode in the reader
• Optional web search when a question needs current information

YOUR KEY, YOUR DATA
Subthread uses your own Anthropic API key. Nothing goes through our servers and there are no analytics. Text and page images are sent to Anthropic only when you ask a question. Your history stays on your device.

Requires an Anthropic API key from platform.claude.com. Not affiliated with Anthropic.
```

### Category

```text
Productivity → Tools
```

### Language

The UI also ships in German and follows the browser language.

```text
English
```

### Store icon (128×128)

96×96 artwork centred on a transparent 128×128 canvas, as the dashboard requires. Dashboard
upload only; the manifest keeps the full-bleed `128.png`. Made by `pnpm icons`.

```text
public/icon/store-128.png
```

### Screenshots (five, 1280×800)

Made by `pnpm screenshots` from the captures in `docs/store/raw/`, in name order. Both folders
are gitignored. The subjects below are a suggestion; name the raw files so they sort this way.

```text
docs/store/screenshot-1.png   claude.ai: a highlighted phrase, the Explain / Ask toolbar and the answer popover
docs/store/screenshot-2.png   PDF reader: a highlighted passage and its answer in the popover
docs/store/screenshot-3.png   PDF reader: a box drawn around a figure, with the answer about it
docs/store/screenshot-4.png   PDF reader: History, with the marks of saved questions in the margin
docs/store/screenshot-5.png   PDF reader: search and outline, in dark mode
```

### Small promo tile (440×280)

Warm background, cat mark, no text. Marquee (1400×560): optional, not made.

```text
public/icon/promo-440x280.png
```

### Support email

```text
nikitayentus@berkeley.edu
```

## Privacy tab

### Single purpose description

```text
Subthread lets a user ask a quick side question about something they have highlighted, without leaving what they are reading. It works in two places: in claude.ai conversations, and in PDFs the user opens in the extension's built-in reader. In both, the user highlights a passage (or, in a PDF, drags a box around a figure), clicks Explain or types a question, and the answer appears in a small popover next to the selection. Answers come from the Anthropic API using the user's own API key. The built-in reader exists only to make this possible for PDFs, because an extension cannot read the user's selection inside Chrome's built-in PDF viewer. The extension has no other features, collects no analytics, and contacts no remote server other than api.anthropic.com.
```

### storage justification

```text
chrome.storage.local holds the user's own Anthropic API key, their settings, and their saved side questions from claude.ai. Everything stays on the user's device. Nothing is synced or sent to the developer.
```

### Host permission justification

```text
(1) https://api.anthropic.com/* : when the user clicks Explain or submits a question, the extension sends the selected text or image region, the surrounding context (nearby conversation text on claude.ai, or page text and page images from the open PDF) and the question to the Anthropic Messages API, authenticated with the user's own API key. This is the only remote host the extension contacts. (2) https://claude.ai/* content script: detects the user's text selection, reads the conversation text around it for context, and shows the toolbar and answer popover on the page. The PDF reader is an extension page and needs no host permission. PDFs are opened from local files the user picks and are never fetched from a URL.
```

### Are you using remote code?

For our own reference: all JavaScript and WebAssembly ships in the package, and
`'wasm-unsafe-eval'` in the CSP lets pdf.js run its bundled image decoders.

```text
No, I am not using remote code
```

### Data usage

Tick these three and no others. Why, for our own reference: the conversation text and the
typed questions (personal communications), the user's API key (authentication information),
and the highlighted text, page text and page images (website content) go to the Anthropic API
when the user asks a question. None of it goes to us.

```text
Personal communications
Authentication information
Website content
```

### Certifications

Tick all three.

```text
I do not sell or transfer user data to third parties, outside of the approved use cases
I do not use or transfer user data for purposes that are unrelated to my item's single purpose
I do not use or transfer user data to determine creditworthiness or for lending purposes
```

### Privacy policy URL

```text
https://github.com/SirKita/Subthread/blob/main/docs/PRIVACY.md
```

## Test instructions tab

Username and password stay empty. The wording follows the labels of the 2.0.0 build: "Find" is
the name of the search control, "Two pages" is in the "Page layout" menu, the theme button
cycles through system, light and dark, and without a key the popover says "API key missing or
invalid" with an "Open settings" button.

### Additional instructions

```text
No login is needed.
1. PDF reader: click the Subthread toolbar icon on any tab other than claude.ai. The reader opens. Open any PDF with "Open PDF" or by dragging it in. Find (Ctrl+F), Outline, zoom, "Two pages" in the "Page layout" menu and the Theme button (dark mode) work with no setup.
2. Side questions need the user's own Anthropic API key, entered in Settings (gear icon). With a key: select text in the PDF and click Explain or Ask, or click "Select region" and drag a box. Without a key the popover says "API key missing or invalid" and shows an "Open settings" button.
3. claude.ai (needs a claude.ai account): highlight text in any message of a conversation. The same Explain / Ask toolbar appears.
```

## Human checklist (before submission)

- [ ] Every step of `docs/RELEASING.md` is done and the zip is `.output/subthread-2.0.0-chrome.zip`
- [ ] Five captures are in `docs/store/raw/`, `pnpm screenshots` ran without a size warning, and
      `docs/store/screenshot-1.png` to `screenshot-5.png` are uploaded in that order
- [ ] Store listing tab: the Description block is pasted; the Summary shows the new sentence
      (it comes from the package, so only after the zip is uploaded)
- [ ] Privacy tab: single purpose, both justifications, remote code "No", exactly three data
      usage boxes, all three certifications, the privacy policy URL
- [ ] The privacy policy URL, opened in a private window, shows "Last updated: 2026-12-08" and
      covers the PDF reader
- [ ] Test instructions tab: the block is pasted; username and password are empty
- [ ] One pass through the test instructions on the uploaded zip, loaded unpacked, including a
      logged-in claude.ai pass (Explain, Ask with Enter, a follow-up, Escape, History from the
      toolbar icon)
- [ ] German listing: the Summary is German from the package; decide whether the Description
      stays English there (there is no German description text yet)
- [ ] Expect a longer review than for 1.1.0: the package grows from 47 KB to about 2.6 MB
      (pdf.js), gains a new extension page and `'wasm-unsafe-eval'` in the CSP; the permissions
      are unchanged
- [ ] If the product name ever changes: update `src/lib/brand.ts`, `appName`/`appDescription` in
      every `public/_locales/*/messages.json`, and `docs/PRIVACY.md`
