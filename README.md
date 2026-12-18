<p align="center"><img src="docs/media/banner.png" alt="ChatScan: export any AI chat into one file another AI can read" width="100%"></p>

<p align="center">
<a href="https://github.com/Beelzebub536/chatscan/actions/workflows/ci.yml"><img src="https://github.com/Beelzebub536/chatscan/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
<a href="https://github.com/Beelzebub536/chatscan/releases/latest"><img src="https://img.shields.io/github/v/release/Beelzebub536/chatscan" alt="Latest release"></a>
<img src="https://img.shields.io/badge/Firefox-142%2B-FF7139?logo=firefoxbrowser&logoColor=white" alt="Firefox 142+">
<a href="LICENSE"><img src="https://img.shields.io/github/license/Beelzebub536/chatscan" alt="MIT license"></a>
</p>

**Hit a chat's length limit? Want a second opinion from another model?** ChatScan turns the AI conversation in your current tab into one file. Give that file to any AI and it continues with the full context: every message, every edited or regenerated branch, everything you pasted, and every file.

<p align="center"><img src="docs/media/how.png" alt="1. Open a chat. 2. Click ChatScan. 3. Hand the file to any AI." width="100%"></p>

One click gives you:
- **`chat.md`**: every message, wrapped in simple XML tags that LLMs parse reliably.
- **`chat.zip`**: the same `.md` plus a `files/` folder, produced when the chat contains images or other binary files.

<p align="center"><img src="docs/media/demo.gif" alt="Scrolling through a real export: pasted traceback, a regenerated answer, and app.py stored as the latest version plus a small diff" width="85%"></p>

<p align="center"><sub>A real export from <a href="examples/">examples/</a>: a pasted error, a regenerated answer, an uploaded screenshot, and a file edited twice. The file is stored once, with the old version as a diff.</sub></p>

## Supported sites

| Site | How it reads | Branches (edits / regenerations) | Files |
|---|---|---|---|
| ChatGPT (chatgpt.com) | the site's own conversation API | all | uploads, generated images, canvas |
| Claude (claude.ai) | the site's own conversation API | all | uploads, pasted text, artifacts, created files |
| DeepSeek (chat.deepseek.com) | the site's own conversation API | all | uploads when downloadable |
| Gemini (gemini.google.com) | page content | the one on screen | images; documents are named only |
| Google AI Mode (google.com, `udm=50`) | page content | the one on screen | – |

Thinking blocks, tool calls, search sources, code, tables and math (as LaTeX) are kept.

## Install

**From a release (easiest):** download `chatscan-x.y.z.xpi` from [Releases](https://github.com/Beelzebub536/chatscan/releases) and drag it onto a Firefox window.
> Regular Firefox only installs add-ons signed by Mozilla. If the release says *unsigned*, use one of the options below.

**Temporary (any Firefox, removed on restart):** open `about:debugging#/runtime/this-firefox` → *Load Temporary Add-on…* → pick the `.xpi`, or `manifest.json` from a clone.

**Unsigned permanent install:** Firefox Developer Edition, Nightly or ESR → `about:config` → set `xpinstall.signatures.required` to `false` → drag the `.xpi` in.

Firefox 142 or newer is required.

## Use

1. Open a saved conversation (a URL with a chat id, not the empty start page).
2. Click the ChatScan toolbar icon. A `…` badge shows while it works; long Gemini chats scroll themselves to load older messages.
3. Choose where to save. Attach the `.md` (or `.zip`) to a new chat with any AI.

If something goes wrong you get a single alert saying what.

### What to type in the new chat

Attach the file, then for example:

> This is our previous conversation, exported with ChatScan. Read it, then continue from the last message. Use the latest version of each file.

> Here's a chat I had with another AI. Check its final answer and the latest `app.py` for mistakes.

> Summarize the decisions in this conversation and list the open questions.

### Try it without a chat

[`examples/example-chat.zip`](examples/example-chat.zip) is a real export (also readable as [`example-chat.md`](examples/example-chat.md)). Drop it into any AI and ask *"what was the bug and how was it fixed?"* to see how well it reads the format.

## Output format

```
<conversation site="claude" title="..." url="...">
<message n="1" role="user" active="true">
review this
<pasted>…text you pasted…</pasted>
<file name="app.py" version="1"/>
<file path="files/screenshot.png"/>
</message>
<message n="2" parent="1" role="assistant">first answer (regenerated later)</message>
<message n="3" parent="1" role="assistant" active="true">answer on screen</message>
</conversation>
<files>
<file name="app.py" versions="2">
<version n="2" messages="3" latest="true">…full text…</version>
<version n="1" messages="1" form="diff">…unified diff from v2 back to v1…</version>
</file>
</files>
```

- `parent` rebuilds the tree; `active="true"` marks the branch that was on screen.
- **Repeated files are stored once.** A text file re-sent unchanged points to its existing version. A changed text file keeps its latest version in full and older versions as small diffs. Identical binaries share one zip entry, even under different names; different files with the same name become `name.v2.ext`.
- A file that can't be downloaded is marked `unavailable="reason"` and the export still completes.

## Privacy

Everything runs in your browser. ChatScan talks only to the chat site you're on (using your existing login) and its file servers. It has no analytics, no remote server, and stores nothing.

## Develop

```bash
npm install        # also copies the libraries into vendor/
npm test           # unit + per-site fixture tests (node:test + jsdom)
npm run lint       # Mozilla's add-on linter
npm run build      # web-ext-artifacts/chatscan-<version>.xpi
```

Code map: `core.js` (tree order, file versioning, Markdown, zip) · `adapters.js` (one loader per site) · `background.js` (toolbar click, download).

These sites change their internal APIs and page structure without notice. When an export breaks, the fix is usually one selector or field name in `adapters.js`. Please open an issue with the site and the alert text.

### Releasing

To list it on addons.mozilla.org, follow [docs/PUBLISHING.md](docs/PUBLISHING.md).

Bump `version` in `manifest.json` and `package.json`, then push a `vX.Y.Z` tag. The Release workflow tests, builds and attaches the `.xpi`. To ship a **signed** `.xpi` that installs on regular Firefox, add `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` (from [addons.mozilla.org API keys](https://addons.mozilla.org/developers/addon/api/key/)) as repository secrets.

## License

[MIT](LICENSE)
