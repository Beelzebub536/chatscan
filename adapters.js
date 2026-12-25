// Per-site loaders: each returns a Chat for chatscanCore.bundle. Classic script, re-injection safe.
// Endpoints and selectors are the sites' private internals: expect to patch them when a site changes.
var chatscanAdapters = (() => {
  async function getJSON(url, headers = {}) {
    const r = await fetch(new URL(url, location.href), { credentials: 'include', headers });
    if (!r.ok) throw new Error(`${url.split('?')[0]} -> HTTP ${r.status}`);
    return r.json();
  }

  // Content-script fetch can hit CORS on file CDNs; the background page has host permissions and can't.
  async function getBlob(url) {
    try {
      const r = await fetch(url, { credentials: 'include' });
      if (r.ok) return await r.blob();
    } catch {}
    return browser.runtime.sendMessage({ fetch: String(url) });
  }

  const activePath = (byId, leaf, parentOf) => {
    const s = new Set();
    for (let id = leaf; id != null && byId.has(id) && !s.has(id); id = parentOf(byId.get(id))) s.add(id);
    return s;
  };
  const thinking = (text) => ({ kind: 'thinking', text });

  // ---------- ChatGPT: backend-api conversation tree ----------
  async function chatgpt() {
    const id = location.pathname.match(/\/c\/([\w-]+)/)?.[1];
    if (!id) throw new Error('Open a saved ChatGPT conversation first.');
    const { accessToken } = await getJSON('/api/auth/session');
    const auth = { Authorization: `Bearer ${accessToken}` };
    const conv = await getJSON(`/backend-api/conversation/${id}`, auth);
    const nodesById = new Map(Object.entries(conv.mapping));
    const active = activePath(nodesById, conv.current_node, (n) => n.parent);
    const download = (fileId) => async () => {
      const { download_url: url } = await getJSON(`/backend-api/files/download/${fileId}`, auth);
      if (!url) throw new Error('no longer available on ChatGPT');
      return getBlob(url);
    };

    // shortcut: canvas updates target the most recently created canvas in time order, not per branch.
    let canvasName = 'canvas';
    const ordered = [...nodesById.values()].sort((a, b) => (a.message?.create_time ?? 0) - (b.message?.create_time ?? 0));
    const nodes = [];
    for (const n of ordered) {
      const m = n.message;
      const node = { id: n.id, parent: n.parent, role: m?.author?.role ?? 'system', time: m?.create_time, text: '', active: active.has(n.id), files: [] };
      nodes.push(node);
      if (!m || m.metadata?.is_visually_hidden_from_conversation) continue;
      const c = m.content ?? {};
      const fileIds = new Set();
      const parts = [];
      for (const p of c.parts ?? []) {
        if (typeof p === 'string') parts.push(p);
        else if (p?.asset_pointer) fileIds.add(p.asset_pointer.split('://')[1]);
        else if (p?.text) parts.push(p.text);
      }
      for (const a of m.metadata?.attachments ?? []) fileIds.add(a.id);
      const names = new Map((m.metadata?.attachments ?? []).map((a) => [a.id, a.name]));
      for (const f of fileIds) node.files.push({ name: names.get(f) || f, get: download(f), paste: /^pasted /i.test(names.get(f)) });

      let text = c.text ?? c.result ?? parts.join('\n');
      let call;
      if (m.recipient?.startsWith('canmore.')) {
        call = { kind: 'call', id: n.id, name: m.recipient };
        try {
          const j = JSON.parse(text);
          if (j.name) canvasName = j.name;
          if (m.recipient === 'canmore.create_textdoc') node.files.push({ name: canvasName, text: j.content });
          else if (m.recipient === 'canmore.update_textdoc') {
            node.files.push({ name: canvasName, patch: (t) => j.updates.reduce((s, u) => s.replace(
              new RegExp(u.pattern, u.multiple ? 'gs' : 's'),
              (...g) => u.replacement.replace(/\\(\d+)/g, (_, i) => g[+i] ?? '')), t) });
          }
        } catch { call.body = text; }
      } else if (c.content_type === 'code') {
        call = { kind: 'call', id: n.id, name: m.recipient ?? 'code', body: text, lang: c.language === 'unknown' ? '' : c.language };
      } else if (c.content_type === 'thoughts') {
        call = thinking((c.thoughts ?? []).map((t) => `${t.summary}\n${t.content}`).join('\n\n'));
      } else if (c.content_type === 'user_editable_context') {
        text = ['<custom_instructions>', c.user_profile, c.user_instructions, '</custom_instructions>'].filter(Boolean).join('\n');
      } else if (c.content_type === 'reasoning_recap') text = '';
      if (call) { node.text = [call]; continue; }

      // Inline citation markers are private-use characters; keep the sources as a list instead.
      text = (text || '').replace(/\ue200[^\ue201]*\ue201/g, '').replace(/【[^】]*】/g, '');
      const urls = new Set((m.metadata?.content_references ?? []).flatMap((r) => (r.items ?? []).map((i) => i.url)).filter(Boolean));
      if (urls.size) text += `\n\nSources:\n${[...urls].map((u) => `- ${u}`).join('\n')}`;
      node.text = m.author?.role === 'tool' ? [{ kind: 'result', id: n.parent, body: text }] : text;
    }
    return { site: 'chatgpt', model: conv.default_model_slug, title: conv.title, url: location.href, nodes };
  }

  // ---------- Claude: chat_conversations tree ----------
  async function claude() {
    const id = location.pathname.match(/\/chat\/([\w-]+)/)?.[1];
    if (!id) throw new Error('Open a saved Claude conversation first.');
    const org = document.cookie.match(/lastActiveOrg=([\w-]+)/)?.[1] ?? (await getJSON('/api/organizations'))[0].uuid;
    const conv = await getJSON(`/api/organizations/${org}/chat_conversations/${id}?tree=True&rendering_mode=messages&render_all_tools=true`);
    const byId = new Map(conv.chat_messages.map((m) => [m.uuid, m]));
    const active = activePath(byId, conv.current_leaf_message_uuid, (m) => m.parent_message_uuid);
    const artifactNames = new Map();

    const nodes = conv.chat_messages.map((m) => {
      const files = [];
      const out = [];
      for (const b of m.content?.length ? m.content : [{ type: 'text', text: m.text }]) {
        if (b.type === 'text') out.push(b.text);
        else if (b.type === 'thinking') out.push(thinking(b.thinking || (b.summaries ?? []).map((x) => x.summary).join('\n')));
        else if (b.type === 'tool_use') {
          const i = b.input ?? {};
          const call = { kind: 'call', id: b.id, name: b.name };
          out.push(call);
          if (b.name === 'artifacts') {
            call.file = artifactNames.get(i.id) ?? `${i.title || i.id}${extFor(i.language, i.type)}`;
            artifactNames.set(i.id, call.file);
            files.push(i.command === 'update' ? { name: call.file, patch: edit(i.old_str, i.new_str) } : { name: call.file, text: i.content });
          } else if (/^(create_file|Write|str_replace|Edit)$/.test(b.name) && (i.path ?? i.file_path)) {
            // Two generations of Claude's sandbox tools: same meaning, different field names.
            call.file = i.path ?? i.file_path;
            const old = i.old_str ?? i.old_string;
            files.push(old == null
              ? { name: call.file, text: i.file_text ?? i.content ?? '' }
              : { name: call.file, patch: edit(old, i.new_str ?? i.new_string, i.replace_all) });
          } else call.body = JSON.stringify(i);
        } else if (b.type === 'tool_result') {
          const items = [b.content].flat().filter(Boolean).map((x) => (typeof x === 'string' ? { text: x } : x));
          const seen = (x) => x.text ?? (x.url ? `- ${x.title ?? ''} ${x.url}` : null);
          out.push({ kind: 'result', id: b.tool_use_id, error: b.is_error, body: items.map(seen).filter(Boolean).join('\n'),
            omitted: [...new Set(items.filter((x) => seen(x) == null).map((x) => x.type))].join(', ') });
        }
      }
      for (const a of m.attachments ?? []) {
        if (a.extracted_content == null) continue;
        files.push(/^(paste|pasted)/i.test(a.file_name || 'paste') ? { text: a.extracted_content } : { name: a.file_name, text: a.extracted_content });
      }
      for (const f of m.files_v2?.length ? m.files_v2 : m.files ?? []) {
        // The original first; the others are a converted document or a smaller picture.
        const urls = [f.file_uuid && `/api/organizations/${org}/files/${f.file_uuid}/contents`, f.document_asset?.url, f.preview_asset?.url, f.preview_url].filter(Boolean);
        files.push({ name: f.file_name, get: () => urls.reduce((p, u) => p.catch(() => getBlob(new URL(u, location.origin))), Promise.reject(new Error('no download url'))) });
      }
      return { id: m.uuid, parent: m.parent_message_uuid, role: m.sender === 'human' ? 'user' : 'assistant', time: m.created_at, text: out, active: active.has(m.uuid), files };
    });
    return { site: 'claude', model: conv.model, title: conv.name, url: location.href, nodes };
  }

  const edit = (from, to = '', all) => (text) => {
    if (!text.includes(from)) throw new Error('an edit did not match, so the file was also changed outside the chat');
    return text[all ? 'replaceAll' : 'replace'](from, () => to);
  };

  function extFor(language, type) {
    const short = { python: 'py', javascript: 'js', typescript: 'ts', bash: 'sh', shell: 'sh', rust: 'rs' };
    if (language) return `.${short[language.toLowerCase()] ?? language.toLowerCase()}`;
    return { 'text/markdown': '.md', 'text/html': '.html', 'image/svg+xml': '.svg', 'application/vnd.ant.react': '.jsx', 'application/vnd.ant.mermaid': '.mmd' }[type] ?? '.txt';
  }

  // ---------- DeepSeek: history_messages tree ----------
  async function deepseek() {
    const id = location.pathname.match(/\/s\/([\w-]+)/)?.[1];
    if (!id) throw new Error('Open a saved DeepSeek conversation first.');
    let token = localStorage.getItem('userToken');
    try { token = JSON.parse(token).value ?? token; } catch {}
    const data = (await getJSON(`/api/v0/chat/history_messages?chat_session_id=${id}&cache_version=0`, { Authorization: `Bearer ${token}` })).data.biz_data;
    const byId = new Map(data.chat_messages.map((m) => [m.message_id, m]));
    const active = activePath(byId, data.chat_session.current_message_id, (m) => m.parent_id);
    const nodes = data.chat_messages.map((m) => {
      const frags = m.fragments ?? [];
      const text = frags.length
        ? frags.map((f) => (f.type === 'THINK' ? thinking(f.content)
          : f.type === 'SEARCH' ? `Sources:\n${(f.results ?? []).map((r) => `- ${r.title} ${r.url}`).join('\n')}`
          : f.content))
        : [thinking(m.thinking_content), m.content];
      // Uploads and long pastes arrive as FILE fragments; m.files is the older shape.
      const files = [...(m.files ?? []), ...frags.filter((f) => f.type === 'FILE').flatMap((f) => f.files ?? [])].map((f) => {
        if (!f.signed_path) return { name: f.file_name || 'file', error: 'not downloadable' };
        const url = new URL(f.signed_path.startsWith('http') ? f.signed_path : `https://files.deepseeksvc.com/api${f.signed_path}`);
        if (!url.searchParams.has('ty')) url.searchParams.set('ty', 'r'); // r = raw bytes
        const name = f.file_name || 'pasted.txt';
        return { name, get: () => getBlob(url), paste: /\.txt$/i.test(name) }; // a long paste is stored as "<first line>.txt"
      });
      return { id: m.message_id, parent: m.parent_id, role: m.role?.toLowerCase() ?? 'assistant', time: m.inserted_at, text, active: active.has(m.message_id), files };
    });
    return { site: 'deepseek', title: data.chat_session.title, url: location.href, nodes };
  }

  // ---------- DOM helpers for Gemini and Google AI Mode ----------
  let td;
  function toMd(el) {
    if (!td) {
      td = new TurndownService({ codeBlockStyle: 'fenced', headingStyle: 'atx' });
      td.use(turndownPluginGfm.gfm);
      td.remove(['script', 'style', 'button', 'svg', 'noscript', 'mat-icon']);
      td.addRule('ariaHeading', {
        filter: (n) => n.nodeName === 'DIV' && n.getAttribute('role') === 'heading',
        replacement: (text, n) => `\n\n${'#'.repeat(n.getAttribute('aria-level') ?? 2)} ${text}\n\n`,
      });
      td.addRule('math', {
        filter: (n) => n.nodeType === 1 && (n.hasAttribute('data-math') || n.classList.contains('katex')),
        replacement: (_, n) => {
          const tex = n.getAttribute('data-math') ?? n.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? n.textContent;
          return n.closest('.math-block, .katex-display') ? `\n$$${tex}$$\n` : `$${tex}$`;
        },
      });
    }
    return td.turndown(el.innerHTML ?? '');
  }
  const imgFiles = (root, sel) => [...new Set([...root.querySelectorAll(sel)].filter((i) => !i.closest('[data-math]')).map((i) => i.src).filter((s) => /^(https?|blob|data):/.test(s)))]
    .map((src, i) => ({ name: (src.startsWith('http') && new URL(src).pathname.split('/').pop().replace(/[^\w.\-]/g, '_').slice(-60)) || `image-${i + 1}`, get: () => getBlob(src) }));
  const txt = (el) => (el?.innerText ?? el?.textContent ?? '').trim(); // innerText keeps line breaks; absent in jsdom
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Lazy-loaded history: scroll the container to the top until the message count stops growing.
  async function loadAll(scroller, count) {
    for (let stable = 0, last = -1, i = 0; stable < 3 && i < 200; i++) {
      scroller.scrollTop = 0;
      await sleep(800);
      const c = count();
      stable = c === last ? stable + 1 : 0;
      last = c;
    }
  }

  // ---------- Gemini: DOM (only the visible branch exists in the page) ----------
  async function gemini() {
    const turns = () => document.querySelectorAll('.conversation-container');
    const scroller = document.querySelector('infinite-scroller, #chat-history');
    if (scroller) await loadAll(scroller, () => turns().length);
    const nodes = [];
    [...turns()].forEach((t, i) => {
      const q = t.querySelector('user-query');
      if (q) {
        const qt = (q.querySelector('.query-text') ?? q).cloneNode(true);
        qt.querySelectorAll('.cdk-visually-hidden').forEach((e) => e.remove());
        const files = [
          ...[...q.querySelectorAll('user-query-file-preview')].filter((p) => !p.querySelector('img'))
            .map((p) => ({ name: p.textContent.trim() || 'file', error: 'Gemini does not expose uploaded documents' })),
          ...imgFiles(q, 'img'),
        ];
        nodes.push({ id: `u${i}`, parent: nodes.at(-1)?.id ?? null, role: 'user', text: txt(qt), active: true, files });
      }
      const r = t.querySelector('model-response');
      if (r) {
        const thoughts = r.querySelector('model-thoughts');
        const content = r.querySelector('message-content');
        const clean = content?.cloneNode(true);
        clean?.querySelectorAll('.code-block-decoration').forEach((e) => e.remove()); // repeats the language name
        const text = [thinking(txt(thoughts)), clean ? toMd(clean) : ''];
        nodes.push({ id: `a${i}`, parent: nodes.at(-1)?.id ?? null, role: 'assistant', text, active: true, files: imgFiles(r, 'generated-image img, single-image img, message-content img') });
      }
    });
    return { site: 'gemini', title: document.title.replace(/^\u200e|\s*[-|]\s*(Google )?Gemini.*$/g, ''), url: location.href, nodes };
  }

  // ---------- Google AI Mode: DOM ----------
  async function aimode() {
    const turns = [...document.querySelectorAll('[data-scope-id="turn"]')];
    const queries = [...document.querySelectorAll('.sUKAcb')].map((el) => {
      const c = el.cloneNode(true);
      c.querySelector('.iMqumd')?.remove();
      return c.textContent.replace(/^\s*You said:\s*/i, '').trim();
    });
    const first = new URLSearchParams(location.search).get('q') ?? '';
    if (queries.length < turns.length) queries.unshift(first);
    const nodes = [];
    turns.forEach((t, i) => {
      const q = queries[i];
      const main = t.querySelector('[data-container-id="main-col"]');
      if (!main) return;
      if (q) nodes.push({ id: `u${i}`, parent: nodes.at(-1)?.id ?? null, role: 'user', text: q, active: true });
      const sources = [...new Set([...t.querySelectorAll('[data-container-id="rhs-col"] a[href^="http"]')].map((a) => a.href))];
      const clean = main.cloneNode(true);
      clean.querySelectorAll('.iMqumd, .NMq1me, [data-xid="Gd7Hsc"]').forEach((e) => e.remove()); // screen-reader markers, citation chips, feedback footer
      const text = toMd(clean) + (sources.length ? `\n\nSources:\n${sources.map((u) => `- ${u}`).join('\n')}` : '');
      nodes.push({ id: `a${i}`, parent: nodes.at(-1)?.id ?? null, role: 'assistant', text, active: true });
    });
    return { site: 'google-ai-mode', title: queries[0] || first, url: location.href, nodes };
  }

  return [
    { match: /^chatgpt\.com$/, load: chatgpt },
    { match: /^claude\.ai$/, load: claude },
    { match: /^chat\.deepseek\.com$/, load: deepseek },
    { match: /^gemini\.google\.com$/, load: gemini },
    { match: /^www\.google\.[a-z.]+$/, load: aimode },
  ];
})();

// Hands the finished file to the background page, so nothing depends on the popup staying open.
async function chatscanExport(include) {
  try {
    const site = chatscanAdapters.find((x) => x.match.test(location.hostname));
    if (!site) throw new Error('This site is not supported.');
    const { name, blob } = await chatscanCore.bundle(await site.load(), include, browser.runtime.getManifest().version);
    await browser.runtime.sendMessage({ save: blob, name });
  } catch (e) {
    browser.runtime.sendMessage({ failed: true }); // clears the badge
    alert(`ChatScan: ${e.message}`);
  }
}
if (typeof module === 'object') module.exports = { chatscanExport };
