// Per-site loaders: each returns a Chat for chatscanCore.bundle. Classic script, re-injection safe.
// Endpoints and selectors are the sites' private internals: expect to patch them when a site changes.
var chatscanAdapters = (() => {
  async function getJSON(url, headers = {}) {
    const r = await fetch(new URL(url, location.href), { credentials: 'include', headers });
    if (!r.ok) throw new Error(`${url.split('?')[0]} -> HTTP ${r.status}`);
    return r.json();
  }

  // Content-script fetch can hit CORS on file CDNs; the background page has host permissions and can't.
  async function getBlob(url, headers) {
    try {
      const r = await fetch(url, { credentials: 'include', headers });
      if (r.ok) return r.blob();
    } catch {}
    return new Blob([await browser.runtime.sendMessage({ fetch: String(url) })]);
  }

  const activePath = (byId, leaf, parentOf) => {
    const s = new Set();
    for (let id = leaf; id != null && byId.has(id) && !s.has(id); id = parentOf(byId.get(id))) s.add(id);
    return s;
  };
  const tag = (name, body) => (body?.trim() ? `<${name}>\n${body.trim()}\n</${name}>` : '');
  const fence = (code, lang = '') => '```' + lang + '\n' + code + '\n```';

  // ---------- ChatGPT: backend-api conversation tree ----------
  async function chatgpt() {
    const id = location.pathname.match(/\/c\/([\w-]+)/)?.[1];
    if (!id) throw new Error('Open a saved ChatGPT conversation first.');
    const { accessToken } = await getJSON('/api/auth/session');
    const auth = { Authorization: `Bearer ${accessToken}` };
    const conv = await getJSON(`/backend-api/conversation/${id}`, auth);
    const nodesById = new Map(Object.entries(conv.mapping));
    const active = activePath(nodesById, conv.current_node, (n) => n.parent);
    const download = (fileId) => async () =>
      getBlob((await getJSON(`/backend-api/files/download/${fileId}`, auth)).download_url);

    // shortcut: canvas updates target the most recently created canvas in time order, not per branch.
    let canvasName = 'canvas';
    const ordered = [...nodesById.values()].sort((a, b) => (a.message?.create_time ?? 0) - (b.message?.create_time ?? 0));
    const nodes = [];
    for (const n of ordered) {
      const m = n.message;
      const node = { id: n.id, parent: n.parent, role: m?.author?.role ?? 'system', text: '', active: active.has(n.id), files: [] };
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
      for (const f of fileIds) node.files.push({ name: names.get(f) || f, get: download(f) });

      let text = '';
      if (m.recipient?.startsWith('canmore.')) {
        try {
          const j = JSON.parse(c.text ?? parts.join(''));
          if (j.name) canvasName = j.name;
          if (m.recipient === 'canmore.create_textdoc') node.files.push({ name: canvasName, text: j.content });
          else if (m.recipient === 'canmore.update_textdoc') {
            node.files.push({ name: canvasName, patch: (t) => j.updates.reduce((s, u) => s.replace(
              new RegExp(u.pattern, u.multiple ? 'gs' : 's'),
              (...g) => u.replacement.replace(/\\(\d+)/g, (_, i) => g[+i] ?? '')), t) });
          }
          text = `<tool_call name="${m.recipient}"/>`;
        } catch { text = fence(c.text ?? parts.join(''), 'json'); }
      } else if (c.content_type === 'thoughts') text = tag('thinking', (c.thoughts ?? []).map((t) => `${t.summary}\n${t.content}`).join('\n\n'));
      else if (c.content_type === 'code') text = `<tool_call name="${m.recipient ?? 'code'}">\n${fence(c.text, c.language === 'unknown' ? '' : c.language)}\n</tool_call>`;
      else if (c.content_type === 'execution_output') text = tag('tool_result', fence(c.text));
      else if (c.content_type === 'user_editable_context') text = tag('custom_instructions', [c.user_profile, c.user_instructions].filter(Boolean).join('\n\n'));
      else if (c.content_type === 'reasoning_recap') text = '';
      else text = c.text ?? c.result ?? parts.join('\n');

      // Inline citation markers are private-use characters; keep the sources as a list instead.
      text = (text || '').replace(/[^]*/g, '').replace(/【[^】]*】/g, '');
      const urls = new Set((m.metadata?.content_references ?? []).flatMap((r) => (r.items ?? []).map((i) => i.url)).filter(Boolean));
      if (urls.size) text += `\n\nSources:\n${[...urls].map((u) => `- ${u}`).join('\n')}`;
      if (m.author?.role === 'tool' && text.trim() && !text.startsWith('<')) text = tag('tool_result', text);
      node.text = text;
    }
    return { site: 'chatgpt', title: conv.title, url: location.href, nodes };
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
        else if (b.type === 'thinking') out.push(tag('thinking', b.thinking));
        else if (b.type === 'tool_use') {
          const i = b.input ?? {};
          if (b.name === 'artifacts') {
            const name = artifactNames.get(i.id) ?? `${i.title || i.id}${extFor(i.language, i.type)}`;
            artifactNames.set(i.id, name);
            files.push(i.command === 'update'
              ? { name, patch: (t) => t.replace(i.old_str, () => i.new_str) }
              : { name, text: i.content });
            out.push(`<tool_call name="artifacts" command="${i.command}" file="${name}"/>`);
          } else if (b.name === 'create_file' && i.path) {
            files.push({ name: i.path, text: i.file_text });
            out.push(`<tool_call name="create_file" file="${i.path}"/>`);
          } else if (b.name === 'str_replace' && i.path) {
            files.push({ name: i.path, patch: (t) => t.replace(i.old_str, () => i.new_str ?? '') });
            out.push(`<tool_call name="str_replace" file="${i.path}"/>`);
          } else out.push(`<tool_call name="${b.name}">\n${JSON.stringify(i)}\n</tool_call>`);
        } else if (b.type === 'tool_result') {
          const body = (Array.isArray(b.content) ? b.content : [])
            .map((x) => x.text ?? (x.url ? `- ${x.title ?? ''} ${x.url}` : '')).filter(Boolean).join('\n');
          out.push(tag('tool_result', body));
        }
      }
      for (const a of m.attachments ?? []) {
        if (a.extracted_content == null) continue;
        files.push(/^(paste|pasted)/i.test(a.file_name || 'paste') ? { text: a.extracted_content } : { name: a.file_name, text: a.extracted_content });
      }
      for (const f of m.files_v2 ?? m.files ?? []) {
        // Files Claude created carry only an id, no url.
        const url = f.document_asset?.url ?? f.preview_asset?.url ?? f.preview_url
          ?? (f.file_uuid && `/api/organizations/${org}/files/${f.file_uuid}/contents`);
        files.push(url ? { name: f.file_name, get: () => getBlob(new URL(url, location.origin)) } : { name: f.file_name, error: 'no download url' });
      }
      return { id: m.uuid, parent: m.parent_message_uuid, role: m.sender === 'human' ? 'user' : 'assistant', text: out.filter(Boolean).join('\n\n'), active: active.has(m.uuid), files };
    });
    return { site: 'claude', title: conv.name, url: location.href, nodes };
  }

  function extFor(language, type) {
    const map = { python: '.py', javascript: '.js', typescript: '.ts', html: '.html', css: '.css', json: '.json', bash: '.sh', shell: '.sh', java: '.java', c: '.c', cpp: '.cpp', go: '.go', rust: '.rs', sql: '.sql' };
    if (language) return map[language.toLowerCase()] ?? `.${language.toLowerCase()}`;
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
        ? frags.map((f) => (f.type === 'THINK' ? tag('thinking', f.content)
          : f.type === 'SEARCH' ? tag('sources', (f.results ?? []).map((r) => `- ${r.title} ${r.url}`).join('\n'))
          : f.content)).filter(Boolean).join('\n\n')
        : [tag('thinking', m.thinking_content), m.content].filter(Boolean).join('\n\n');
      // Uploads and long pastes arrive as FILE fragments; m.files is the older shape.
      const files = [...(m.files ?? []), ...frags.filter((f) => f.type === 'FILE').flatMap((f) => f.files ?? [])].map((f) => {
        if (!f.signed_path) return { name: f.file_name || 'file', error: 'not downloadable' };
        const url = new URL(f.signed_path.startsWith('http') ? f.signed_path : `https://files.deepseeksvc.com/api${f.signed_path}`);
        if (!url.searchParams.has('ty')) url.searchParams.set('ty', 'r'); // r = raw bytes
        return { name: f.file_name || 'pasted.txt', get: () => getBlob(url) };
      });
      return { id: m.message_id, parent: m.parent_id, role: m.role?.toLowerCase() ?? 'assistant', text, active: active.has(m.message_id), files };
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
  const imgFiles = (root, sel) => [...new Set([...root.querySelectorAll(sel)].map((i) => i.src).filter((s) => /^(https?|blob|data):/.test(s)))]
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
        const text = [tag('thinking', txt(thoughts)), content ? toMd(content) : ''].filter(Boolean).join('\n\n');
        nodes.push({ id: `a${i}`, parent: nodes.at(-1)?.id ?? null, role: 'assistant', text, active: true, files: imgFiles(r, 'generated-image img, single-image img, message-content img') });
      }
    });
    return { site: 'gemini', title: document.title.replace(/\s*[-|]\s*Gemini.*$/, ''), url: location.href, nodes };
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
    (turns.length ? turns : [document]).forEach((t, i) => {
      const q = queries[i] ?? (i === 0 ? first : '');
      if (q) nodes.push({ id: `u${i}`, parent: nodes.at(-1)?.id ?? null, role: 'user', text: q, active: true });
      const main = t.querySelector('[data-container-id="main-col"]');
      if (!main) return;
      const sources = [...new Set([...t.querySelectorAll('[data-container-id="rhs-col"] a[href^="http"]')].map((a) => a.href))];
      const clean = main.cloneNode(true);
      clean.querySelectorAll('.iMqumd, .NMq1me').forEach((e) => e.remove()); // screen-reader markers, citation chips
      const text = toMd(clean) + (sources.length ? `\n\nSources:\n${sources.map((u) => `- ${u}`).join('\n')}` : '');
      nodes.push({ id: `a${i}`, parent: nodes.at(-1)?.id ?? null, role: 'assistant', text, active: true });
    });
    return { site: 'google-ai-mode', title: queries[0] || first, url: location.href, nodes };
  }

  return [
    { match: /(^|\.)chatgpt\.com$|^chat\.openai\.com$/, load: chatgpt },
    { match: /^claude\.ai$/, load: claude },
    { match: /^chat\.deepseek\.com$/, load: deepseek },
    { match: /^gemini\.google\.com$/, load: gemini },
    { match: /^www\.google\.[a-z.]+$/, load: aimode },
  ];
})();

async function chatscanExport() {
  try {
    const a = chatscanAdapters.find((x) => x.match.test(location.hostname));
    if (!a) throw new Error('This site is not supported.');
    const chat = await a.load();
    if (!chat.nodes.some((n) => n.text?.trim() || n.files?.length)) throw new Error('No messages found on this page.');
    return await chatscanCore.bundle(chat);
  } catch (e) {
    alert(`ChatScan: ${e.message}`);
    return null;
  }
}
if (typeof module === 'object') module.exports = { adapters: chatscanAdapters, chatscanExport };
