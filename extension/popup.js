import { getServer } from './shared.js';
const server = await getServer();
document.getElementById('srv').textContent = server ? new URL(server).host : 'No server set yet';
const need = () => { if (!server) { chrome.runtime.openOptionsPage(); window.close(); return false; } return true; };
document.getElementById('tab').onclick = () => { if (need()) { chrome.tabs.create({ url: server }); window.close(); } };
document.getElementById('panel').onclick = async () => {
  if (!need()) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await chrome.sidePanel.open({ windowId: tab.windowId }); // must run from the click gesture
  window.close();
};
document.getElementById('opts').onclick = () => { chrome.runtime.openOptionsPage(); window.close(); };
document.getElementById('ver').textContent = 'Extension ' + chrome.runtime.getManifest().version_name;

// Update check: a green Install button appears when GitHub has a newer release.
(async () => {
  try {
    const r = await fetch('https://api.github.com/repos/KRAN-K/PiHub/releases/latest', { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) return;
    const tag = (await r.json()).tag_name;
    const p = (v) => String(v).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
    const [a, b] = [p(tag), p(chrome.runtime.getManifest().version)];
    const newer = a[0] > b[0] || (a[0] === b[0] && (a[1] || 0) > (b[1] || 0));
    if (!newer) return;
    const u = document.getElementById('upd');
    u.textContent = `Update ${tag} · Install`; u.style.display = '';
    u.onclick = () => { chrome.tabs.create({ url: chrome.runtime.getURL('update.html') + '?v=' + encodeURIComponent(tag) }); window.close(); };
  } catch {}
})();
