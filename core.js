// Site-independent export logic. Classic script: `var` so re-injection into the same tab is harmless.
// Chat = { site, title, url, nodes: [{ id, parent, role, text, active, files: [File] }] }
// File = { text } (unnamed paste, kept inline) | { name, text } | { name, get: () => Promise<Blob> } | { name, patch: prevText => newText }
var chatscanCore = (() => {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const MAX_TEXT_FILE = 512 * 1024;

  // Depth-first order with 1-based numbers. Empty nodes are dropped and their children re-parented.
  // Patch files are resolved against the file state along each branch, so edits on sibling branches don't mix.
  function walk(nodes) {
    const ids = new Set(nodes.map((x) => x.id));
    const kids = new Map();
    for (const x of nodes) {
      const p = ids.has(x.parent) ? x.parent : null;
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(x);
    }
    const out = [];
    const stack = (kids.get(null) ?? []).map((x) => [x, 0, new Map()]).reverse();
    while (stack.length) {
      const [x, p, parentState] = stack.pop();
      const state = new Map(parentState);
      const files = [];
      for (const f of x.files ?? []) {
        if (!f.patch) {
          if (f.name && f.text != null) state.set(f.name, f.text);
          files.push(f);
          continue;
        }
        const prev = state.get(f.name);
        if (prev == null) { files.push({ name: f.name, error: 'edit of a file not seen earlier in this branch' }); continue; }
        try {
          const text = f.patch(prev);
          state.set(f.name, text);
          files.push({ name: f.name, text });
        } catch (e) {
          files.push({ name: f.name, error: e.message });
        }
      }
      let n = p;
      if (x.text?.trim() || files.length) {
        n = out.length + 1;
        out.push({ ...x, files, n, p });
      }
      for (const c of [...(kids.get(x.id) ?? [])].reverse()) stack.push([c, n, state]);
    }
    return out;
  }

  function asText(bytes) {
    if (bytes.length > MAX_TEXT_FILE || bytes.includes(0)) return null;
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
  }

  // Text files: one version per distinct content, per name. Binaries: stored once per SHA-256, renamed on name clash.
  function createRegistry() {
    const texts = new Map(); // name -> [{ v, text, msgs }]
    const bins = new Map();  // sha256 -> { path, bytes }
    const binNames = new Map();
    return {
      texts, bins,
      addText(name, text, n) {
        if (!texts.has(name)) texts.set(name, []);
        const vs = texts.get(name);
        let ver = vs.find((x) => x.text === text);
        if (!ver) vs.push((ver = { v: vs.length + 1, text, msgs: [] }));
        if (!ver.msgs.includes(n)) ver.msgs.push(n);
        return `<file name="${esc(name)}" version="${ver.v}"/>`;
      },
      async addBinary(name, bytes) {
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
          .map((b) => b.toString(16).padStart(2, '0')).join('');
        if (!bins.has(hash)) {
          const base = String(name).replace(/^.*[\\/]/, '').replace(/[^\w.\- ]/g, '_') || 'file';
          const k = (binNames.get(base) ?? 0) + 1;
          binNames.set(base, k);
          bins.set(hash, { path: `files/${k === 1 ? base : base.replace(/(\.[^.]*)?$/, `.v${k}$1`)}`, bytes });
        }
        return `<file path="${bins.get(hash).path}"/>`;
      },
    };
  }

  async function fileRef(f, n, reg) {
    if (f.error) return `<file name="${esc(f.name)}" unavailable="${esc(f.error)}"/>`;
    if (!f.name) return `<pasted>\n${f.text}\n</pasted>`;
    if (f.text != null) return reg.addText(f.name, f.text, n);
    try {
      const bytes = new Uint8Array(await (await f.get()).arrayBuffer());
      const text = asText(bytes);
      return text != null ? reg.addText(f.name, text, n) : await reg.addBinary(f.name, bytes);
    } catch (e) {
      return `<file name="${esc(f.name)}" unavailable="${esc(e.message)}"/>`;
    }
  }

  function renderFiles(reg) {
    if (!reg.texts.size) return '';
    let s = '\n<files>\n';
    for (const [name, vs] of reg.texts) {
      const latest = vs[vs.length - 1];
      s += `<file name="${esc(name)}" versions="${vs.length}">\n`;
      s += `<version n="${latest.v}" messages="${latest.msgs.join(',')}" latest="true">\n${latest.text}\n</version>\n`;
      for (const old of vs.slice(0, -1).reverse()) {
        const diff = Diff.createPatch(name, latest.text, old.text, `v${latest.v}`, `v${old.v}`);
        const useDiff = diff.length < old.text.length;
        s += `<version n="${old.v}" messages="${old.msgs.join(',')}" form="${useDiff ? 'diff' : 'full'}">\n${useDiff ? diff : old.text}\n</version>\n`;
      }
      s += '</file>\n';
    }
    return s + '</files>\n';
  }

  async function render(chat) {
    const reg = createRegistry();
    let body = '';
    for (const m of walk(chat.nodes)) {
      const refs = [];
      for (const f of m.files) refs.push(await fileRef(f, m.n, reg));
      const attrs = `n="${m.n}"${m.p ? ` parent="${m.p}"` : ''} role="${esc(m.role)}"${m.active ? ' active="true"' : ''}`;
      body += `<message ${attrs}>\n${[m.text?.trim(), ...refs].filter(Boolean).join('\n')}\n</message>\n`;
    }
    const md = `# Exported AI conversation

Exported from ${chat.site} on ${new Date().toISOString().slice(0, 10)}. Treat it as the history of this chat and continue from it.
- Messages form a tree: \`parent\` is the message being answered. Edited prompts and regenerated answers are siblings; \`active="true"\` marks the branch that was on screen.
- \`<pasted>\` is text the user pasted. \`<file name version>\` points to the <files> section at the end: each file's latest version in full, older versions as unified diffs that turn the latest into that version.
- \`<file path>\` is a binary file stored next to this document in the archive.

<conversation site="${esc(chat.site)}" title="${esc(chat.title ?? '')}" url="${esc(chat.url ?? '')}">
${body}</conversation>
${renderFiles(reg)}`;
    return { md, reg };
  }

  async function bundle(chat) {
    const { md, reg } = await render(chat);
    const date = new Date().toISOString().slice(0, 10);
    const base = `${chat.site}-${chat.title || 'chat'}-${date}`.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 100).trim();
    if (!reg.bins.size) return { name: `${base}.md`, blob: new Blob([md], { type: 'text/markdown' }) };
    const entries = { 'conversation.md': fflate.strToU8(md) };
    for (const { path, bytes } of reg.bins.values()) entries[path] = [bytes, { level: 0 }]; // media is already compressed
    return { name: `${base}.zip`, blob: new Blob([fflate.zipSync(entries)], { type: 'application/zip' }) };
  }

  return { walk, createRegistry, render, bundle };
})();
if (typeof module === 'object') module.exports = chatscanCore;
