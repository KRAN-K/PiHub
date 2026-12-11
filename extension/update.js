// Updates this unpacked extension in place: writes the new files into the folder it was loaded from,
// then reloads itself. The folder is chosen once and remembered.
const REPO = 'KRAN-K/PiHub';
const tag = new URLSearchParams(location.search).get('v') || '';
const $ = (id) => document.getElementById(id);
const log = (t, cls = 'dim') => { $('log').className = cls; $('log').textContent = t; };
$('title').textContent = `Update Pi Hub extension to ${tag}`;
$('info').textContent = `This replaces the extension's files with ${tag} from GitHub and reloads it. The first time, choose the folder you loaded the extension from; it is remembered after that.`;

const idb = () => new Promise((res, rej) => {
  const r = indexedDB.open('pihub-ext', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('h');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const getHandle = async () => { const db = await idb(); return new Promise((res) => { const q = db.transaction('h').objectStore('h').get('dir'); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); };
const putHandle = async (h) => { const db = await idb(); return new Promise((res) => { const t = db.transaction('h', 'readwrite'); t.objectStore('h').put(h, 'dir'); t.oncomplete = () => res(); }); };

async function isExtensionFolder(dir) {
  try { const f = await (await dir.getFileHandle('manifest.json')).getFile(); return JSON.parse(await f.text()).name === 'Pi Hub'; } catch { return false; }
}
async function writeFile(root, relPath, data) {
  const parts = relPath.split('/'); let d = root;
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
  const w = await (await d.getFileHandle(parts.at(-1), { create: true })).createWritable();
  await w.write(data); await w.close();
}

$('go').onclick = async () => {
  $('go').disabled = true;
  try {
    let dir = await getHandle();
    if (dir && (await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') dir = null;
    if (dir && !(await isExtensionFolder(dir))) dir = null;
    if (!dir) {
      log('Choose the folder this extension was loaded from (the one that contains manifest.json).');
      dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'pihub-ext' });
      if (!(await isExtensionFolder(dir))) throw new Error('That folder does not contain the Pi Hub extension (manifest.json not found). Pick the folder you loaded on the extensions page.');
      await putHandle(dir);
    }
    log('Finding the files…');
    const t = await (await fetch(`https://api.github.com/repos/${REPO}/git/trees/${encodeURIComponent(tag)}?recursive=1`)).json();
    const files = (t.tree || []).filter((x) => x.type === 'blob' && x.path.startsWith('extension/'));
    if (!files.length) throw new Error('Could not list the update files on GitHub.');
    files.sort((a) => (a.path.endsWith('/manifest.json') ? 1 : -1)); // manifest last
    let n = 0;
    for (const f of files) {
      const r = await fetch(`https://raw.githubusercontent.com/${REPO}/${encodeURIComponent(tag)}/${f.path}`);
      if (!r.ok) throw new Error(`Download failed for ${f.path} (${r.status})`);
      await writeFile(dir, f.path.slice('extension/'.length), await r.arrayBuffer());
      log(`Updating… ${++n} of ${files.length}`);
    }
    log(`Updated to ${tag}. Reloading the extension…`, 'ok');
    setTimeout(() => chrome.runtime.reload(), 800);
  } catch (e) {
    $('go').disabled = false;
    log(e.name === 'AbortError' ? 'No folder chosen. Click Install update to try again.' : `Update failed: ${e.message}`, 'err');
  }
};
