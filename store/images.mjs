// Puts the icon and screenshots in this folder on the addons.mozilla.org page. Run by release.yml.
import { createHmac, randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';

const ADDON = 'https://addons.mozilla.org/api/v5/addons/addon/chatscan@beelzebub536/';
const SHOTS = {
  '1-continue.png': 'Click ChatScan in any saved chat and press Export',
  '2-choose.png': 'Choose what goes in: files, other versions, thinking, tool activity',
  '3-format.png': 'The result: clean Markdown, with repeated files stored once',
  '4-sites.png': 'ChatGPT, Claude, Gemini, DeepSeek and Google AI Mode',
};

const base64 = (value) => Buffer.from(value).toString('base64url');
function token() {
  const now = Math.floor(Date.now() / 1000);
  const body = `${base64('{"alg":"HS256","typ":"JWT"}')}.${base64(JSON.stringify({ iss: process.env.AMO_JWT_ISSUER, jti: randomUUID(), iat: now, exp: now + 60 }))}`;
  return `${body}.${createHmac('sha256', process.env.AMO_JWT_SECRET).update(body).digest('base64url')}`;
}
async function call(method, path, body) {
  const json = body && !(body instanceof FormData);
  const r = await fetch(new URL(path, ADDON), {
    method, body: json ? JSON.stringify(body) : body, headers: { Authorization: `JWT ${token()}`, ...(json && { 'Content-Type': 'application/json' }) },
  });
  if (!r.ok) throw new Error(`${method} ${path || 'addon'}: HTTP ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}
async function form(field, file, extra = {}) {
  const f = new FormData();
  f.set(field, await openAsBlob(new URL(file, import.meta.url), { type: 'image/png' }), file);
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return f;
}

const { previews: old } = await call('GET', '');
await call('PATCH', '', await form('icon', 'icon.png'));
for (const [position, [file, caption]] of Object.entries(SHOTS).entries()) {
  const { id } = await call('POST', 'previews/', await form('image', file, { position }));
  await call('PATCH', `previews/${id}/`, { caption: { 'en-US': caption } });
}
for (const { id } of old) await call('DELETE', `previews/${id}/`); // last, so the page is never without pictures
console.log(`Icon and ${Object.keys(SHOTS).length} screenshots uploaded, ${old.length} old ones removed.`);
