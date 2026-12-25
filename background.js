// Woken by the content script (adapters.js); keeps no state, so Firefox may unload it in between.
async function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  try {
    await browser.downloads.download({ url, filename, saveAs: true });
  } catch (e) {
    if (!/cancel/i.test(e.message)) throw e;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

browser.runtime.onMessage.addListener(async (msg, sender) => {
  if (msg.fetch) { // file servers that refuse CORS from the page: use the extension's host permissions
    const r = await fetch(msg.fetch, { credentials: 'include' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.blob();
  }
  await browser.action.setBadgeText({ tabId: sender.tab.id, text: '' });
  if (msg.save) await save(msg.save, msg.name);
});
