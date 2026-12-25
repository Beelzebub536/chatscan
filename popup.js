const FILES = ['vendor/fflate.js', 'vendor/diff.js', 'vendor/turndown.js', 'vendor/turndown-plugin-gfm.js', 'core.js', 'adapters.js'];
const fields = [...document.querySelectorAll('input, select')];
const button = document.querySelector('button');
const status = document.querySelector('[role=status]');
const key = (f) => (f.type === 'checkbox' ? 'checked' : 'value');

// popup.html holds the defaults; the last export's choice wins.
browser.storage.local.get().then((saved) => { for (const f of fields) f[key(f)] = saved[f.name] ?? f[key(f)]; });

document.querySelector('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const include = Object.fromEntries(fields.map((f) => [f.name, f[key(f)]]));
  button.disabled = true;
  status.textContent = 'Exporting… You can close this.';
  browser.storage.local.set(include);
  const [{ id: tabId }] = await browser.tabs.query({ active: true, currentWindow: true });
  const run = async (what) => (await browser.scripting.executeScript({ target: { tabId }, ...what }))[0].result;
  try {
    if (!await run({ func: () => typeof chatscanExport === 'function' })) await run({ files: FILES });
  } catch { // Firefox's own pages, the add-ons site, PDFs
    status.textContent = 'Open a chat on ChatGPT, Claude, Gemini, DeepSeek or Google AI Mode first.';
    button.disabled = false;
    return;
  }
  browser.action.setBadgeText({ tabId, text: '…' });
  await run({ func: (inc) => chatscanExport(inc), args: [include] }).catch(() => {}); // the tab was closed meanwhile
  window.close();
});
