import { getServer, normalize } from './shared.js';
const input = document.getElementById('server'), out = document.getElementById('out');
input.value = (await getServer()) || 'https://white.tail675a30.ts.net/';
document.getElementById('save').onclick = async () => {
  out.className = ''; out.textContent = 'Testing…';
  let url;
  try { url = normalize(input.value); if (!url) throw new Error('empty'); } catch (e) { out.className = 'err'; out.textContent = e.message === 'empty' ? 'Type your Pi Hub address first, e.g. https://white.tail675a30.ts.net/' : 'Not a valid address. Use something like https://white.tail675a30.ts.net/'; return; }
  try {
    // /api/hosts answers 401 JSON when the gateway is there but we are not signed in.
    const r = await fetch(url + 'api/hosts', { signal: AbortSignal.timeout(8000) });
    if (r.status !== 401 && !r.ok) throw new Error('HTTP ' + r.status);
    await chrome.storage.sync.set({ server: url });
    input.value = url; out.textContent = 'Saved. Gateway reachable.';
  } catch (e) { out.className = 'err'; out.textContent = 'Could not reach a Pi Hub gateway there (' + e.message + '). Not saved.'; }
};
