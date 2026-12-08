const test = require('node:test');
const assert = require('node:assert');
globalThis.fflate = require('fflate');
globalThis.Diff = require('diff');
const { walk, render, bundle } = require('../core.js');

const blob = (bytes) => async () => new Blob([new Uint8Array(bytes)]);
const PNG = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3];

test('walk: depth-first, numbers, branches, empty nodes collapsed', () => {
  const out = walk([
    { id: 'root', parent: null, role: 'system', text: '' },
    { id: 'a', parent: 'root', role: 'user', text: 'hi' },
    { id: 'b1', parent: 'a', role: 'assistant', text: 'old' },
    { id: 'b2', parent: 'a', role: 'assistant', text: 'new', active: true },
    { id: 'c', parent: 'b2', role: 'user', text: 'more' },
  ]);
  assert.deepStrictEqual(out.map((m) => [m.id, m.n, m.p]), [['a', 1, 0], ['b1', 2, 1], ['b2', 3, 1], ['c', 4, 3]]);
});

test('walk: patches follow their own branch', () => {
  const out = walk([
    { id: 'a', parent: null, role: 'assistant', text: 'x', files: [{ name: 'f.py', text: 'v1' }] },
    { id: 'b', parent: 'a', role: 'assistant', text: 'x', files: [{ name: 'f.py', patch: (t) => t + '+b' }] },
    { id: 'c', parent: 'a', role: 'assistant', text: 'x', files: [{ name: 'f.py', patch: (t) => t + '+c' }] },
    { id: 'd', parent: null, role: 'assistant', text: 'x', files: [{ name: 'g.py', patch: (t) => t }] },
  ]);
  assert.strictEqual(out[1].files[0].text, 'v1+b');
  assert.strictEqual(out[2].files[0].text, 'v1+c');
  assert.match(out[3].files[0].error, /not seen/);
});

test('text versions: unchanged resend reuses version, latest full, older as diff', async () => {
  const big = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
  const { md } = await render({ site: 's', nodes: [
    { id: 1, parent: null, role: 'user', text: 'a', files: [{ name: 'app.py', text: big }] },
    { id: 2, parent: 1, role: 'assistant', text: 'b', files: [{ name: 'app.py', text: big + '\nnew' }] },
    { id: 3, parent: 2, role: 'user', text: 'c', files: [{ name: 'app.py', text: big }] },
  ] });
  assert.match(md, /<message n="3" parent="2" role="user">\nc\n<file name="app.py" version="1"\/>/);
  assert.match(md, /<file name="app.py" versions="2">\n<version n="2" messages="2" latest="true">\n[\s\S]*\nnew\n<\/version>/);
  assert.match(md, /<version n="1" messages="1,3" form="diff">\nIndex: app.py[\s\S]*-new/);
});

test('pasted text stays inline; fetch failure marks file unavailable', async () => {
  const { md } = await render({ site: 's', nodes: [
    { id: 1, parent: null, role: 'user', text: 'see', files: [{ text: 'PASTE' }, { name: 'x.png', get: async () => { throw new Error('HTTP 403'); } }] },
  ] });
  assert.match(md, /<pasted>\nPASTE\n<\/pasted>\n<file name="x.png" unavailable="HTTP 403"\/>/);
});

test('bundle: md only without binaries; zip dedups identical bytes and renames clashes', async () => {
  const plain = await bundle({ site: 's', title: 't', nodes: [{ id: 1, parent: null, role: 'user', text: 'hi' }] });
  assert.match(plain.name, /\.md$/);

  const z = await bundle({ site: 's', title: 't', nodes: [
    { id: 1, parent: null, role: 'user', text: 'a', files: [{ name: 'a.png', get: blob(PNG) }, { name: 'b.png', get: blob(PNG) }] },
    { id: 2, parent: 1, role: 'user', text: 'b', files: [{ name: 'a.png', get: blob([...PNG, 9]) }] },
  ] });
  assert.match(z.name, /\.zip$/);
  const files = fflate.unzipSync(new Uint8Array(await z.blob.arrayBuffer()));
  assert.deepStrictEqual(Object.keys(files).sort(), ['conversation.md', 'files/a.png', 'files/a.v2.png']);
  assert.match(fflate.strFromU8(files['conversation.md']), /<file path="files\/a.png"\/>\n<file path="files\/a.png"\/>/);
});
