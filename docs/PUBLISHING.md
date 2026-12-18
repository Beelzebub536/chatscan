# Publish ChatScan on addons.mozilla.org (free, no card)

Mozilla charges nothing and never asks for a card. You need a free Mozilla account, about 15 minutes, and then a review wait (usually hours to a few days).

## 1. Make the file
```bash
npm ci && npm test && npm run build
```
Result: `web-ext-artifacts/chatscan-<version>.xpi`. (Or download it from the latest GitHub release.)

## 2. Sign in
Go to https://addons.mozilla.org/developers/ and log in or create a Mozilla account (email and password only).

## 3. Start the submission
**Submit a New Add-on** → accept the Developer Agreement → choose **On this site** (listed) → upload the `.xpi`.
Keep Firefox (desktop) ticked; Android is optional and untested.

## 4. Source code question
It asks: *"Do you need to submit source code?"* Answer **Yes** and upload a zip of the repo:
```bash
git archive -o chatscan-source.zip HEAD
```
Reason: `vendor/fflate.js` is minified. In **Notes to reviewer** paste:

> Plain JS, no build step. `vendor/` holds unmodified copies from npm, made by `npm ci` (see the `vendor` script in package.json): fflate 0.8.4 `umd/index.js`, diff 9.0.0 `dist/diff.js`, turndown 7.2.5 `dist/turndown.js`, turndown-plugin-gfm 1.0.2 `dist/turndown-plugin-gfm.js`. To check: `npm ci && git diff --exit-code vendor/`. The extension only runs when the toolbar button is clicked, fetches the open chat from the site's own API with the user's existing login, and saves a file locally. No data leaves the browser.
>
> To test: open a saved chat on chatgpt.com, claude.ai, chat.deepseek.com or gemini.google.com (needs an account), or https://www.google.com/search?udm=50&q=hello (Google AI Mode, no account needed), then click the ChatScan toolbar button.

## 5. Listing details
- **Name:** ChatScan
- **Summary** (250 chars max): *Export your ChatGPT, Claude, Gemini, DeepSeek or Google AI Mode chat, with every branch, pasted text and file, into one Markdown or zip file that another AI can read.*
- **Categories:** Other, plus Download Management
- **License:** MIT
- **Homepage:** https://github.com/Beelzebub536/chatscan
- **Support site:** https://github.com/Beelzebub536/chatscan/issues
- **Privacy policy:** none needed; the manifest declares no data collection.
- **Screenshots** (Edit Product Page → Media): `docs/media/how.png` and a frame of `docs/media/demo.gif`. Real screenshots of your own Firefox are better.

Submit. You get an email when it's approved.

## 6. After approval
- Add the AMO link to the top of the README ("Get it for Firefox").
- For each new version: bump `version` in `manifest.json` and `package.json`, rebuild, then on AMO choose **Upload New Version** with the same source zip and notes.

## Common rejections
- Missing source or reviewer notes for minified code: step 4 covers it.
- The name or icon copies someone else's brand: ChatScan's own icon is fine. Don't use the ChatGPT, Claude or Gemini logos in screenshots or the icon.
