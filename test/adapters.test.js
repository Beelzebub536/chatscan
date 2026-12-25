// Adapter tests against recorded-shape fixtures: fake site APIs and DOM, real core + zip.
const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const fflate = require('fflate');

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });

// Fresh globals + fresh adapters module per scenario. routes: { url: (opts) => Response | throws }
function setup(url, { html = '', routes = {}, background = {}, cookie, storage = {} } = {}) {
  const { window } = new JSDOM(html, { url });
  const state = { alerts: [], requests: [] };
  const g = {
    location: window.location, document: window.document, localStorage: window.localStorage,
    alert: (m) => state.alerts.push(m),
    fetch: async (u, opts = {}) => {
      const key = String(u);
      state.requests.push({ url: key, headers: opts.headers ?? {} });
      if (!routes[key]) return new Response('nope', { status: 404 });
      return routes[key](opts);
    },
    browser: { runtime: { sendMessage: async ({ fetch: u }) => {
      if (!background[u]) throw new Error('HTTP 403');
      return background[u].buffer.slice(0);
    } } },
    TurndownService: require('turndown'),
    turndownPluginGfm: require('turndown-plugin-gfm'),
    fflate, Diff: require('diff'),
  };
  for (const [k, v] of Object.entries(g)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  if (cookie) window.document.cookie = cookie;
  for (const [k, v] of Object.entries(storage)) window.localStorage.setItem(k, v);
  for (const m of ['../core.js', '../adapters.js']) delete require.cache[require.resolve(m)];
  globalThis.chatscanCore = require('../core.js');
  return { ...require('../adapters.js'), state };
}

async function unzip(result) {
  const bytes = new Uint8Array(await result.blob.arrayBuffer());
  if (!result.name.endsWith('.zip')) return { md: new TextDecoder().decode(bytes), files: {} };
  const files = fflate.unzipSync(bytes);
  return { md: fflate.strFromU8(files['conversation.md']), files };
}

test('chatgpt: branches, dedup of image+attachment, CORS fallback, canvas versions, citations, hidden msgs', async () => {
  const msg = (role, content, extra = {}) => ({ author: { role }, content, create_time: extra.t ?? 0, recipient: extra.recipient, metadata: extra.metadata ?? {} });
  const mapping = {
    root: { id: 'root', parent: null, message: null },
    sys: { id: 'sys', parent: 'root', message: msg('system', { content_type: 'text', parts: [''] }, { metadata: { is_visually_hidden_from_conversation: true } }) },
    u1: { id: 'u1', parent: 'sys', message: msg('user', { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'file-service://file-1' }, 'what is this?'] }, { t: 1, metadata: { attachments: [{ id: 'file-1', name: 'cat.png' }] } }) },
    a1: { id: 'a1', parent: 'u1', message: msg('assistant', { content_type: 'text', parts: ['old answer'] }, { t: 2 }) },
    th: { id: 'th', parent: 'u1', message: msg('assistant', { content_type: 'thoughts', thoughts: [{ summary: 'Looking', content: 'it is a cat' }] }, { t: 3 }) },
    a2: { id: 'a2', parent: 'th', message: msg('assistant', { content_type: 'text', parts: ['A catciteturn0search1.'] }, { t: 4, metadata: { content_references: [{ items: [{ url: 'https://cats.example' }] }] } }) },
    c1: { id: 'c1', parent: 'a2', message: msg('assistant', { content_type: 'code', text: JSON.stringify({ name: 'app.py', type: 'code/python', content: 'print(1)\nprint(1)' }) }, { t: 5, recipient: 'canmore.create_textdoc' }) },
    c2: { id: 'c2', parent: 'c1', message: msg('assistant', { content_type: 'code', text: JSON.stringify({ updates: [{ pattern: 'print\\((\\d)\\)', multiple: true, replacement: 'log(\\1)' }] }) }, { t: 6, recipient: 'canmore.update_textdoc' }) },
  };
  const { chatscanExport, state } = setup('https://chatgpt.com/c/abc-123', {
    routes: {
      'https://chatgpt.com/api/auth/session': () => json({ accessToken: 'TOKEN' }),
      'https://chatgpt.com/backend-api/conversation/abc-123': () => json({ title: 'Cats', mapping, current_node: 'c2' }),
      'https://chatgpt.com/backend-api/files/download/file-1': () => json({ download_url: 'https://files.oaiusercontent.com/x' }),
      'https://files.oaiusercontent.com/x': () => { throw new TypeError('NetworkError (CORS)'); },
    },
    background: { 'https://files.oaiusercontent.com/x': PNG },
  });
  const res = await chatscanExport();
  assert.deepStrictEqual(state.alerts, []);
  assert.ok(state.requests.find((r) => r.url.includes('/conversation/')).headers.Authorization === 'Bearer TOKEN');
  const { md, files } = await unzip(res);
  assert.match(res.name, /^chatgpt-Cats-\d{4}-\d\d-\d\d\.zip$/);
  assert.deepStrictEqual(Object.keys(files).sort(), ['conversation.md', 'files/cat.png']);
  assert.strictEqual(md.match(/<file path="files\/cat.png"\/>/g).length, 1, 'pointer + attachment are one file');
  assert.match(md, /<message n="1" role="user" active="true">\nwhat is this\?/);
  assert.match(md, /<message n="2" parent="1" role="assistant">\nold answer/);
  assert.match(md, /<thinking>\nLooking\nit is a cat\n<\/thinking>/);
  assert.match(md, /A cat\.\n\nSources:\n- https:\/\/cats.example/);
  assert.doesNotMatch(md, //);
  assert.match(md, /<version n="2" messages="\d+" latest="true">\nlog\(1\)\nlog\(1\)\n<\/version>/);
});

test('claude: pasted text inline, named attachment as file, artifacts per branch, tool results', async () => {
  const ZERO = '00000000-0000-4000-8000-000000000000';
  const chat_messages = [
    { uuid: 'm1', parent_message_uuid: ZERO, sender: 'human', content: [{ type: 'text', text: 'review this' }],
      attachments: [{ file_name: '', extracted_content: 'PASTED LOG' }, { file_name: 'notes.md', extracted_content: '# notes' }],
      files_v2: [{ file_name: 'pic.png', file_kind: 'image', preview_url: '/api/org1/files/f1/preview' }, { file_name: 'data.bin', file_kind: 'blob' }] },
    { uuid: 'm2', parent_message_uuid: 'm1', sender: 'assistant', content: [
      { type: 'thinking', thinking: 'hmm' },
      { type: 'tool_use', name: 'web_search', input: { query: 'x' } },
      { type: 'tool_result', content: [{ type: 'knowledge', title: 'Doc', url: 'https://doc.example' }] },
      { type: 'text', text: 'first try' }] },
    { uuid: 'm3', parent_message_uuid: 'm1', sender: 'assistant', content: [
      { type: 'tool_use', name: 'artifacts', input: { id: 'art', command: 'create', title: 'main', language: 'python', content: 'a = 1' } },
      { type: 'text', text: 'second try' }],
      files_v2: [{ file_name: 'deck.pptx', file_kind: 'blob', file_uuid: 'u1' }, { file_name: 'gone.zip', file_kind: 'blob', file_uuid: 'u2' }] },
    { uuid: 'm4', parent_message_uuid: 'm3', sender: 'human', content: [{ type: 'text', text: 'change a' }] },
    { uuid: 'm5', parent_message_uuid: 'm4', sender: 'assistant', content: [
      { type: 'tool_use', name: 'artifacts', input: { id: 'art', command: 'update', old_str: 'a = 1', new_str: 'a = 2' } }] },
    { uuid: 'm6', parent_message_uuid: 'm2', sender: 'human', content: [{ type: 'text', text: 'edit on old branch' }] },
    { uuid: 'm7', parent_message_uuid: 'm6', sender: 'assistant', content: [
      { type: 'tool_use', name: 'artifacts', input: { id: 'art', command: 'update', old_str: 'a = 1', new_str: 'a = 3' } }] },
  ];
  const { chatscanExport, state } = setup('https://claude.ai/chat/c-1', {
    cookie: 'lastActiveOrg=org1',
    routes: {
      'https://claude.ai/api/organizations/org1/chat_conversations/c-1?tree=True&rendering_mode=messages&render_all_tools=true':
        () => json({ name: 'Review', chat_messages, current_leaf_message_uuid: 'm5' }),
      'https://claude.ai/api/org1/files/f1/preview': () => new Response(PNG),
      'https://claude.ai/api/organizations/org1/files/u1/contents': () => new Response(new Uint8Array([0x50, 0x4b, 3, 4, 0])),
    },
  });
  const { md, files } = await unzip(await chatscanExport());
  assert.deepStrictEqual(state.alerts, []);
  assert.ok(files['files/pic.png']);
  assert.match(md, /review this\n<pasted>\nPASTED LOG\n<\/pasted>\n<file name="notes.md" version="1"\/>\n<file path="files\/pic.png"\/>\n<file name="data.bin" unavailable="no download url"\/>/);
  assert.match(md, /<message n="2" parent="1" role="assistant">\n<thinking>\nhmm\n<\/thinking>\n\n<tool_call name="web_search">/);
  assert.match(md, /<tool_result>\n- Doc https:\/\/doc.example\n<\/tool_result>/);
  assert.match(md, /<file name="main.py" unavailable="edit of a file not seen earlier in this branch"\/>/, 'update on a branch without the create');
  assert.match(md, /<file name="main.py" versions="2">\n<version n="2" messages="\d+" latest="true">\na = 2/);
  assert.match(md, /role="assistant" active="true">\n<tool_call name="artifacts" command="create" file="main.py"\/>\n\nsecond try\n<file name="main.py" version="1"\/>\n<file path="files\/deck.pptx"\/>\n<file name="gone.zip" unavailable="HTTP 403"\/>/);
  assert.deepStrictEqual([...files['files/deck.pptx']], [0x50, 0x4b, 3, 4, 0], 'files Claude created are downloaded by id');
});

test('deepseek: token from localStorage, fragments, branches, missing file', async () => {
  const { chatscanExport, state } = setup('https://chat.deepseek.com/a/chat/s/s-1', {
    storage: { userToken: JSON.stringify({ value: 'DS' }) },
    routes: {
      'https://chat.deepseek.com/api/v0/chat/history_messages?chat_session_id=s-1&cache_version=0': () => json({ data: { biz_data: {
        chat_session: { title: 'DS chat', current_message_id: 5 },
        chat_messages: [
          { message_id: 1, parent_id: null, role: 'USER', fragments: [{ type: 'REQUEST', content: 'q' }], files: [{ file_name: 'a.pdf' }] },
          { message_id: 2, parent_id: 1, role: 'ASSISTANT', content: 'old', thinking_content: 'think old' },
          { message_id: 3, parent_id: 1, role: 'ASSISTANT', fragments: [{ type: 'THINK', content: 'think' }, { type: 'SEARCH', results: [{ title: 'S', url: 'https://s.example' }] }, { type: 'RESPONSE', content: 'answer' }] },
          // Long paste only: DeepSeek turns it into a FILE fragment, message.files is null.
          { message_id: 4, parent_id: 3, role: 'USER', files: null, fragments: [{ type: 'FILE', files: [{ file_name: '# My notes.txt', signed_path: '/file?file_id=p1&state=x', is_image: false }] }] },
          { message_id: 5, parent_id: 4, role: 'ASSISTANT', fragments: [{ type: 'RESPONSE', content: 'nice notes' }] },
        ] } } }),
    },
    background: { 'https://files.deepseeksvc.com/api/file?file_id=p1&state=x&ty=r': new TextEncoder().encode('LONG PASTED NOTES') },
  });
  const res = await chatscanExport();
  assert.deepStrictEqual(state.alerts, []);
  assert.strictEqual(state.requests[0].headers.Authorization, 'Bearer DS');
  const { md } = await unzip(res);
  assert.match(res.name, /\.md$/);
  assert.match(md, /<file name="a.pdf" unavailable="not downloadable"\/>/);
  assert.match(md, /n="2" parent="1" role="assistant">\n<thinking>\nthink old\n<\/thinking>\n\nold/);
  assert.match(md, /n="4" parent="3" role="user" active="true">\n<file name="# My notes.txt" version="1"\/>\n<\/message>/);
  assert.match(md, /n="5" parent="4" role="assistant" active="true">\nnice notes/);
  assert.match(md, /<version n="1" messages="4" latest="true">\nLONG PASTED NOTES\n/);
  assert.match(md, /n="3" parent="1" role="assistant" active="true">\n<thinking>\nthink\n<\/thinking>\n\n<sources>\n- S https:\/\/s.example\n<\/sources>\n\nanswer/);
});

test('gemini DOM: markdown, tables, math, thoughts, visible-only branch', async () => {
  const html = `<title>Plan - Gemini</title>
    <div class="conversation-container"><user-query><div class="query-text"><span class="cdk-visually-hidden">You said</span>make a table</div></user-query>
      <model-response><model-thoughts>thinking hard</model-thoughts><message-content>
        <p>Here <b>it</b> is <span data-math="x^2">x2</span>:</p>
        <table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
        <pre><code class="language-js">let x = 1;</code></pre><button>Copy</button>
      </message-content></model-response></div>
    <div class="conversation-container"><user-query><div class="query-text">thanks</div></user-query></div>`;
  const { chatscanExport, state } = setup('https://gemini.google.com/app/1', { html });
  const { md } = await unzip(await chatscanExport());
  assert.deepStrictEqual(state.alerts, []);
  assert.match(md, /title="Plan"/);
  assert.match(md, /role="user" active="true">\nmake a table\n/);
  assert.match(md, /<thinking>\nthinking hard\n<\/thinking>/);
  assert.match(md, /Here \*\*it\*\* is \$x\^2\$:/);
  assert.match(md, /\| a \| b \|\n\| --- \| --- \|\n\| 1 \| 2 \|/);
  assert.match(md, /```js\nlet x = 1;\n```/);
  assert.doesNotMatch(md, /Copy/);
  assert.match(md, /n="3" parent="2" role="user" active="true">\nthanks/);
});

test('google AI mode DOM: first query from URL, hidden markers and chips stripped', async () => {
  const html = `
    <div data-scope-id="turn"><div data-container-id="main-col"><p>Use <mark><span class="iMqumd">[start]</span>downloads API<span class="iMqumd">[end]</span></mark>.<span class="NMq1me">MDN +1</span></p></div></div>
    <div data-scope-id="turn"><div class="sUKAcb"><span class="iMqumd">You said:</span>and chrome?</div><div data-container-id="main-col"><p>Same idea.</p></div></div>`;
  const { chatscanExport, state } = setup('https://www.google.com/search?q=firefox+downloads&udm=50', { html });
  const { md } = await unzip(await chatscanExport());
  assert.deepStrictEqual(state.alerts, []);
  assert.match(md, /n="1" role="user" active="true">\nfirefox downloads/);
  assert.match(md, /n="2" parent="1" role="assistant" active="true">\nUse downloads API\.\n/);
  assert.match(md, /n="3" parent="2" role="user" active="true">\nand chrome\?/);
  assert.doesNotMatch(md, /\[start\]|MDN \+1|You said/);
});

test('errors become one alert and no download', async (t) => {
  const cases = [
    ['https://example.com/', {}, /not supported/],
    ['https://chatgpt.com/', {}, /Open a saved ChatGPT conversation/],
    ['https://claude.ai/chat/x', { cookie: 'lastActiveOrg=o', routes: {} }, /HTTP 404/],
    ['https://gemini.google.com/app', { html: '<p>empty</p>' }, /No messages found/],
  ];
  for (const [url, opts, re] of cases) {
    await t.test(url, async () => {
      const { chatscanExport, state } = setup(url, opts);
      assert.strictEqual(await chatscanExport(), null);
      assert.strictEqual(state.alerts.length, 1);
      assert.match(state.alerts[0], re);
    });
  }
});
