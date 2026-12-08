const FILES = ['vendor/fflate.js', 'vendor/diff.js', 'vendor/turndown.js', 'vendor/turndown-plugin-gfm.js', 'core.js', 'adapters.js'];

browser.action.onClicked.addListener(async (tab) => {
  const target = { tabId: tab.id };
  await browser.action.setBadgeText({ tabId: tab.id, text: '…' });
  try {
    const [{ result: loaded }] = await browser.scripting.executeScript({ target, func: () => typeof chatscanExport === 'function' });
    if (!loaded) await browser.scripting.executeScript({ target, files: FILES });
    const [{ result }] = await browser.scripting.executeScript({ target, func: () => chatscanExport() });
    if (!result) return; // the page already showed the error
    const url = URL.createObjectURL(result.blob);
    await browser.downloads.download({ url, filename: result.name, saveAs: true }).finally(() => setTimeout(() => URL.revokeObjectURL(url), 60_000));
  } catch (e) {
    if (!/download canceled/i.test(e.message)) console.error('ChatScan:', e);
  } finally {
    await browser.action.setBadgeText({ tabId: tab.id, text: '' });
  }
});

// File CDNs that refuse CORS from the page: fetch with the extension's host permissions instead.
browser.runtime.onMessage.addListener((msg) => {
  if (!msg?.fetch) return;
  return fetch(msg.fetch, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.arrayBuffer();
  });
});
