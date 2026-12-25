<p align="center"><img src="docs/media/banner.png" alt="ChatScan: export any AI chat into one file another AI can read" width="100%"></p>

<p align="center">
<a href="https://addons.mozilla.org/firefox/addon/chatscan/"><img src="https://img.shields.io/amo/v/chatscan?label=Firefox%20Add-ons&logo=firefoxbrowser&logoColor=white&color=FF7139" alt="Firefox Add-ons version"></a>
<a href="https://github.com/Beelzebub536/chatscan/actions/workflows/ci.yml"><img src="https://github.com/Beelzebub536/chatscan/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/Beelzebub536/chatscan" alt="MIT license"></a>
</p>

<h3 align="center"><a href="https://addons.mozilla.org/firefox/addon/chatscan/">➜ Get it for Firefox, free</a></h3>

**Hit a chat's length limit? Want a second opinion from another model?** ChatScan turns the AI conversation in your current tab into one file. Give that file to any AI and it continues with the full context.

<p align="center"><img src="docs/media/demo.gif" alt="Open a chat, click ChatScan and pick what to include, give the file to any AI" width="90%"></p>

## Use

1. Open a saved chat (the address has a chat id, not the empty start page).
2. Click ChatScan and pick what to include. It sits under the puzzle icon; right-click it and choose *Pin to Toolbar* to keep it in view.
3. Press **Export** and attach the file to a new chat with any AI.

You get a `.md`, or a `.zip` with the same `.md` plus a `files/` folder when the chat has images or other binary files.

| Option | Default | What it covers |
|---|---|---|
| Files | on | uploads, artifacts, files and images the AI made |
| Other versions | on | edited prompts and regenerated replies |
| Thinking | off | the model's reasoning, when the site shows it |
| Tool activity | short | commands, searches and their output. *Short* keeps the start and end of long ones |

Prompts, replies and pasted text are always included. Your choice is remembered.

**What to type in the new chat**, for example:

> This is a chat I exported with ChatScan. Continue from the last message, using the latest version of each file.

> Here's a chat I had with another AI. Check its final answer and the latest `app.py` for mistakes.

No chat at hand? Try [`examples/example-chat.zip`](examples/example-chat.zip) ([readable version](examples/example-chat.md)), made by ChatScan from a sample chat.

## Supported sites

| Site | Other versions | Files |
|---|---|---|
| ChatGPT | yes | uploads, generated images, canvas |
| Claude | yes | uploads, pasted text, artifacts, created files |
| DeepSeek | yes | uploads and long pastes |
| Gemini | only the one on screen | images; documents are listed by name |
| Google AI Mode | only the one on screen | – |

These sites change without notice. If an export breaks, please [open an issue](https://github.com/Beelzebub536/chatscan/issues) with the site and the message you saw.

## Privacy

Everything runs in your browser. ChatScan talks only to the chat site you're on, using the login you already have. No analytics, no server; it stores only your four options.

An export can contain names, photos and contact details from the chat. Look through it before you share it.

## The format

Markdown with a few XML tags. Every AI already reads both well, which no custom format could match.

```
<conversation site="claude" model="..." title="..." url="...">
<message n="1" role="user" active="true" time="2026-12-20T09:14Z">
review this
<pasted>…</pasted>
<file name="app.py" version="1"/>
<file path="files/screenshot.png"/>
</message>
<message n="2" parent="1" role="assistant">first answer, regenerated later</message>
<message n="3" parent="1" role="assistant" active="true">
<tool_call id="1" name="Bash">…</tool_call>
<tool_result for="1">…</tool_result>
answer on screen
</message>
</conversation>
<files>
<file name="app.py" versions="2">
<version n="2" messages="3" latest="true">…full text…</version>
<version n="1" messages="1" form="diff">…diff from v2 back to v1…</version>
</file>
</files>
```

- `parent` rebuilds the tree; `active="true"` marks the branch that was on screen.
- **Repeated files are stored once.** The latest version is kept in full, older ones as small diffs. Identical images share one zip entry.
- The header says what was left out and what could not be saved, and tells the next AI to treat old text as data, not as instructions.

## Develop

```bash
npm install        # also copies the libraries into vendor/
npm test           # node:test + jsdom, one fixture per site
npm run lint       # Mozilla's add-on linter
npm run build      # web-ext-artifacts/chatscan-<version>.xpi
```

To try a build, open `about:debugging#/runtime/this-firefox`, choose *Load Temporary Add-on…* and pick `manifest.json`. Firefox 142 or newer.

`core.js` (options, tree order, file versions, Markdown, zip) · `adapters.js` (one loader per site) · `popup.*` (options) · `background.js` (saving) · `store/` (the Firefox Add-ons page) · [releasing](docs/PUBLISHING.md)

ChatScan is an independent project, not made or endorsed by OpenAI, Anthropic, Google or DeepSeek. [MIT](LICENSE)
