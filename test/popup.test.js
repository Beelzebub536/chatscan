// popup.js and background.js against a fake `browser`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const settle = () => new Promise((r) => setTimeout(r, 20));

async function openPopup({ saved = {}, loaded = true, inject = async () => {} } = {}) {
  const { window } = new JSDOM(read('popup.html').replace('<script src="popup.js"></script>', ''), { runScripts: 'outside-only' });
  const log = { saved: null, exported: null, files: null, badge: null, closed: false };
  window.close = () => { log.closed = true; };
  window.browser = {
    storage: { local: { get: async () => saved, set: (v) => { log.saved = v; } } },
    tabs: { query: async () => [{ id: 7 }] },
    action: { setBadgeText: (b) => { log.badge = b; } },
    scripting: { executeScript: async ({ target, files, args }) => {
      assert.strictEqual(target.tabId, 7);
      await inject({ files, args });
      if (files) log.files = files;
      if (args) log.exported = args[0];
      return [{ result: loaded }];
    } },
  };
  window.eval(read('popup.js'));
  await settle();
  const $ = (s) => window.document.querySelector(s);
  return { log, $, press: async () => { $('button').click(); await settle(); } };
}

test('popup: lean defaults, export, remembers the choice, closes', async () => {
  const { log, press } = await openPopup();
  await press();
  const choice = { files: true, branches: true, thinking: false, tools: 'short' };
  assert.deepStrictEqual({ ...log.exported }, choice);
  assert.deepStrictEqual({ ...log.saved }, choice);
  assert.strictEqual(log.files, null, 'already in the page');
  assert.strictEqual(log.badge.text, '…');
  assert.ok(log.closed);
});

test('popup: saved choice wins; scripts are injected when missing, and every one exists', async () => {
  const { log, press } = await openPopup({ saved: { files: false, thinking: true, tools: 'none' }, loaded: false });
  await press();
  assert.deepStrictEqual({ ...log.exported }, { files: false, branches: true, thinking: true, tools: 'none' });
  assert.ok(log.files.length);
  for (const f of log.files) assert.ok(fs.existsSync(path.join(__dirname, '..', f)), f);
});

test('popup: a page that refuses scripts gets a hint and a working button', async () => {
  const { log, $, press } = await openPopup({ inject: async () => { throw new Error('Missing host permission for the tab'); } });
  await press();
  assert.match($('[role=status]').textContent, /Open a chat on/);
  assert.ok(!$('button').disabled && !log.closed && !log.badge);
});

test('popup: closes when the tab goes away during the export', async () => {
  const { log, press } = await openPopup({ inject: async ({ args }) => { if (args) throw new Error('tab was closed'); } });
  await press();
  assert.ok(log.closed);
});

test('background: saves, ignores cancel, reports real failures, fetches for the page', async () => {
  let listener;
  let download = async () => 1;
  const calls = [];
  const browser = {
    runtime: { onMessage: { addListener: (f) => { listener = f; } } },
    action: { setBadgeText: async (b) => calls.push(b) },
    downloads: { download: (o) => { calls.push(o); return download(); } },
  };
  const routes = { 'https://cdn/ok': new Response('BYTES', { headers: { 'content-type': 'image/png' } }), 'https://cdn/no': new Response('', { status: 403 }) };
  new Function('browser', 'fetch', 'setTimeout', read('background.js'))(browser, async (u) => routes[u], () => {});
  const send = (msg) => listener(msg, { tab: { id: 7 } });
  const file = { save: new Blob(['x']), name: 'a.md' };

  await send(file);
  assert.deepStrictEqual(calls[0], { tabId: 7, text: '' });
  assert.strictEqual(calls[1].filename, 'a.md');
  assert.ok(calls[1].saveAs && calls[1].url.startsWith('blob:'));
  download = async () => { throw new Error('Download canceled by the user'); };
  await send(file);
  download = async () => { throw new Error('disk full'); };
  await assert.rejects(send(file), /disk full/);
  const n = calls.length;
  await send({ failed: true });
  assert.strictEqual(calls.length, n + 1, 'only the badge is cleared');

  const blob = await send({ fetch: 'https://cdn/ok' });
  assert.strictEqual(await blob.text(), 'BYTES');
  assert.strictEqual(blob.type, 'image/png');
  await assert.rejects(send({ fetch: 'https://cdn/no' }), /HTTP 403/);
});
