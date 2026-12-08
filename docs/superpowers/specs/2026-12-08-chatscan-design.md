# ChatScan design (approved 2026-12-08)

## Why
Move a whole AI chat (text, pasted text, files, every branch) into a new AI session without losing context.

## Goals
- Firefox MV3 extension. One toolbar click exports the current tab.
- Sites: chatgpt.com, claude.ai, chat.deepseek.com, gemini.google.com, Google AI Mode (google.com/search?udm=50).
- Output `conversation.md`: XML-tagged messages an LLM parses reliably. If the chat has binary files, a `.zip` holding the md and `files/`.
- All branches (edited prompts, regenerations) included; the branch on screen is marked `active`.
- Includes thinking, tool calls, citations, code, math (LaTeX), tables, pasted text, artifacts/canvas.
- Redundancy handling (below).
- Local only: no network except the chat site and its file hosts.

## Non-goals
Range selection, Chrome build, cloud sync, PDF/HTML output, size caps.

## Approaches considered
1. DOM scraping everywhere: one technique, but misses branches, lazy-loaded history and file URLs.
2. **Site JSON APIs where they exist (ChatGPT, Claude, DeepSeek), DOM for Gemini and AI Mode** (chosen): APIs give the full tree and file ids; Gemini's batchexecute RPC ids rotate, and AI Mode has no API.
3. Fork an existing exporter (Covai ACE, Chat2Note): both AGPL-3.0 and none bundle files, dedup or keep all branches. Used only as a reference for endpoints and selectors.

## Output format
```
# Exported conversation
<conversation site=".." title=".." url=".." exported="..">
<message n="3" parent="2" role="user" active="true">
text…
<attachment name="notes.txt">pasted / extracted text</attachment>
<file ref="files/photo.png"/>
<file name="app.py" version="2"/>
</message>
</conversation>
<files>
<file name="app.py" versions="3">
<version n="3" message="12" latest="true">full text</version>
<version n="2" message="8">unified diff: apply to latest to get v2</version>
</file>
</files>
```
Messages are emitted depth-first, so the parent attribute rebuilds the tree.

## Redundancy rules
- Every file version is fingerprinted with SHA-256. Identical bytes are stored once in the zip, whatever their names.
- Text files (uploads, artifacts, canvas, created files) with the same name: the latest version is kept in full. Older versions are stored as reverse unified diffs against the latest. A version identical to the previous one is not stored again.
- Binary files with the same name but different bytes get `name.v2.ext` and so on.

## Builder's calls
Classic scripts with no bundler. Vendored fflate (zip), jsdiff, turndown + gfm. Scripts are injected on click through `scripting.executeScript`, and the background script saves the result with `downloads.download` (saveAs).
