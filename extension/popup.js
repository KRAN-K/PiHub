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

