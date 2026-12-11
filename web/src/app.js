import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import RFB from '@novnc/novnc';
import xtermCss from '@xterm/xterm/css/xterm.css';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  kids.flat().forEach((k) => e.append(k));
  return e;
};

// ---- API ----
let token = localStorage.getItem('pihub.token') || '';
async function api(path, opts = {}) {
  const r = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Unauthorized'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.status === 204 ? null : r.json();
}
const wsUrl = (p, params) => {
  const u = new URL(p, location.href);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  Object.entries({ token, ...params }).forEach(([k, v]) => u.searchParams.set(k, v));
  return u.href;
};

// ---- login ----
function showLogin() {
  token = ''; localStorage.removeItem('pihub.token');
  $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); $('#pw').focus();
}
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { token: t } = await api('/api/login', { method: 'POST', body: { password: $('#pw').value } });
    token = t; localStorage.setItem('pihub.token', t); $('#pw').value = ''; $('#loginErr').textContent = '';
    start();
  } catch (err) { $('#loginErr').textContent = err.message; }
});
if (window.PiHubNative) { $('#server').classList.remove('hidden'); $('#server').onclick = () => window.PiHubNative.changeServer(); }
$('#logout').addEventListener('click', () => { sessions.forEach((s) => s.close()); showLogin(); });

// ---- show / hide password ----
function revealable(input) {
  const btn = el('button', { type: 'button', className: 'reveal', textContent: 'Show', title: 'Show or hide the password' });
  btn.onclick = () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Hide' : 'Show';
    input.focus();
  };
  return el('div', { className: 'pwrow' }, input, btn);
}
{ const pw = $('#pw'); const slot = document.createComment('pw'); pw.replaceWith(slot); slot.replaceWith(revealable(pw)); }

// ---- dialogs ----
function ask(title, fields, okLabel = 'Save', message = '', cancelLabel = 'Cancel') {
  return new Promise((resolve) => {
    const form = $('#dlgForm');
    form.replaceChildren(el('h2', { textContent: title }));
    if (message) form.append(el('p', { textContent: message, style: 'white-space:pre-line;margin:0;line-height:1.5' }));
    const inputs = {};
    for (const f of fields) {
      const input = f.options
        ? el('select', {}, f.options.map(([v, l]) => el('option', { value: v, textContent: l })))
        : f.multiline ? el('textarea', { rows: 6 }) : el('input', { type: f.type || 'text' });
      if (f.type === 'checkbox') input.checked = !!f.value; else input.value = f.value ?? '';
      if (f.placeholder) input.placeholder = f.placeholder;
      if (f.autofocus) setTimeout(() => input.focus(), 50);
      inputs[f.name] = input;
      form.append(el('label', { textContent: f.label }, f.type === 'password' ? revealable(input) : input));
    }
    const cancel = el('button', { type: 'button', textContent: cancelLabel });
    const ok = el('button', { className: 'primary', textContent: okLabel, type: 'submit' });
    form.append(el('div', { className: 'btns' }, ok, cancel));
    const dlg = $('#dlg');
    cancel.onclick = () => { dlg.close(); resolve(null); };
    form.onsubmit = (e) => {
      e.preventDefault();
      dlg.close();
      resolve(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.type === 'checkbox' ? i.checked : i.value])));
    };
    dlg.oncancel = () => resolve(null);
    dlg.showModal();
  });
}

// ---- preferences (per device) + settings ----
const prefs = { fontSize: 14, keepAwake: true, ...JSON.parse(localStorage.getItem('pihub.prefs') || '{}') };
const savePrefs = () => localStorage.setItem('pihub.prefs', JSON.stringify(prefs));
let displayName = '';

function greet() {
  const hr = new Date().getHours();
  const part = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  $('#greeting').textContent = displayName ? `${part}, ${displayName}` : part;
}

$('#openSettings').addEventListener('click', async () => {
  const r = await ask('Settings', [
    { name: 'displayName', label: 'Your name (shown in the greeting, on every device)', value: displayName },
    { name: 'fontSize', label: 'Terminal text size (this device)', type: 'number', value: prefs.fontSize },
    { name: 'keepAwake', label: 'Keep the screen on during terminal and desktop sessions (this device)', value: prefs.keepAwake ? 'yes' : 'no', options: [['yes', 'Yes'], ['no', 'No']] },
  ]);
  if (!r) return;
  prefs.fontSize = Math.min(28, Math.max(9, Number(r.fontSize) || 14));
  prefs.keepAwake = r.keepAwake === 'yes';
  savePrefs();
  try { displayName = (await api('/api/settings', { method: 'POST', body: { displayName: r.displayName } })).displayName; } catch {}
  greet(); applyWakeLock();
  sessions.forEach((s) => s.setFontSize?.(prefs.fontSize));
});

// ---- install on a new device ----
const INSTALL_BASE = 'https://raw.githubusercontent.com/KRAN-K/PiHub/main/install';
$('#addDevice').addEventListener('click', () => { const p = ask('Add a new device', [], 'Close',
  'On a Windows PC, run PiHub-Setup.exe (below). Otherwise run ONE of these on the new device. It joins Tailscale, turns on SSH (and desktop sharing on a Pi), and adds itself here automatically.\n\n' +
  'Raspberry Pi OS (terminal):\ncurl -fsSL ' + INSTALL_BASE + '/pihub-pi.sh | bash\n\n' +
  'Android on a Pi (KonstaKANG build), in Termux:\ncurl -fsSL ' + INSTALL_BASE + '/pihub-android.sh | bash\n\n' +
  'Windows without the "protected your PC" warning: open PowerShell and paste this one line (the downloaded .exe is unsigned, so Windows warns about it):\nirm ' + 'https://raw.githubusercontent.com/KRAN-K/PiHub/main/windows/install.ps1 -OutFile "$env:TEMP\\pihub-install.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\\pihub-install.ps1"\n\n' +
  'After it appears, tap Edit and save the password to see its temperature and memory.\n\nOr download an installer to copy onto the new device:');
  const dl = (file, label) => el('a', { className: 'dl', href: '/install/' + file, download: file, textContent: label });
  $('#dlgForm').insertBefore(el('div', { className: 'dls' },
    dl('Install-PiHub.desktop', '⬇ Pi OS: Install-PiHub.desktop (double-click)'),
    dl('pihub-pi.sh', '⬇ Pi OS: pihub-pi.sh'),
    dl('pihub-android.sh', '⬇ Android (Termux): pihub-android.sh'),
    dl('PiHub-Setup.exe', '⬇ Windows PC: PiHub-Setup.exe'),
    dl('PiHub.apk', '⬇ Android phone/tablet: Pi Hub app (APK)')), $('#dlgForm .btns'));
  return p; });

// ---- Pi status line on each saved host ----
const fmtUp = (s) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; };
function renderStat(box, st) {
  const parts = [];
  if (st.tempC != null) parts.push(el('span', { className: st.tempC >= 75 ? 'hot' : st.tempC >= 65 ? 'warm' : '', textContent: `🌡 ${st.tempC.toFixed(0)}°C` }));
  if (st.load?.[0] != null) parts.push(el('span', { textContent: `load ${st.load[0].toFixed(2)}` }));
  if (st.memTotalMB) parts.push(el('span', { textContent: `RAM ${Math.round((st.memUsedMB / st.memTotalMB) * 100)}%` }));
  if (st.diskTotalKB) parts.push(el('span', { textContent: `disk ${Math.round((st.diskUsedKB / st.diskTotalKB) * 100)}%` }));
  if (st.uptimeSec != null) parts.push(el('span', { textContent: `up ${fmtUp(st.uptimeSec)}` }));
  box.replaceChildren(...parts);
  box.classList.remove('dim');
}
async function loadStats(hosts) {
  await Promise.all(hosts.filter((h) => h.hasSecret && h.os !== 'android' && h.os !== 'windows').map(async (h) => {
    const box = document.getElementById('stat-' + h.id);
    if (!box) return;
    try { renderStat(box, await api(`/api/hosts/${h.id}/stats`)); }
    catch (e) { box.textContent = 'status unavailable'; box.classList.add('dim'); }
  }));
}
$('#refreshStats').addEventListener('click', () => loadStats(hosts));
setInterval(() => { if (!document.hidden && $('#home').classList.contains('active') && !$('#app').classList.contains('hidden')) loadStats(hosts); }, 30000);

// ---- keep screen on during sessions ----
let wakeLock = null;
async function applyWakeLock() {
  const inSession = [...sessions].some((s) => s.view.classList.contains('active'));
  try {
    if (prefs.keepAwake && inSession && navigator.wakeLock && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if ((!prefs.keepAwake || !inSession) && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) applyWakeLock(); });

// ---- home lists ----
let hosts = [], services = [];
async function refresh() {
  const [hs, ss, st] = await Promise.all([api('/api/hosts'), api('/api/services'), api('/api/settings').catch(() => ({ displayName: '' }))]);
  hosts = hs; services = ss; displayName = st.displayName || ''; greet();
  const hl = $('#hostList'); hl.replaceChildren();
  for (const h of hosts) {
    hl.append(el('div', { className: 'tile' },
      el('b', { textContent: h.name }),
      el('small', { textContent: `${h.username ? h.username + '@' : ''}${h.host}  (ssh ${h.sshPort}${h.os === 'android' ? ', Android' : h.os === 'windows' ? ', Windows' : ', vnc ' + h.vncPort})` }),
      el('div', { className: 'stat dim', id: 'stat-' + h.id, textContent: (h.os === 'android' || h.os === 'windows') ? '' : h.hasSecret ? 'checking status…' : 'Save the password (Edit) to see temperature, memory and more' }),
      el('div', { className: 'btns' },
        el('button', { textContent: 'Terminal', onclick: () => openTerminal(h) }),
        el('button', { textContent: 'Files', onclick: () => openFiles(h) }),
        ...(h.os === 'android' || h.os === 'windows' ? [] : [el('button', { textContent: 'Desktop', onclick: () => openDesktop(h) })]),
        el('button', { textContent: 'Edit', onclick: () => editHost(h) }),
      )));
  }
  const sl = $('#serviceList'); sl.replaceChildren();
  if (!services.length) sl.append(el('small', { textContent: 'No services yet. Add links to apps you host on the Pi.', style: 'color:var(--dim)' }));
  for (const s of services) {
    sl.append(el('div', { className: 'tile' },
      el('b', { textContent: s.name }), el('small', { textContent: s.url }),
      el('div', { className: 'btns' },
        el('button', { textContent: 'Open', onclick: () => window.open(s.url, '_blank', 'noopener') }),
        el('button', { textContent: 'Remove', onclick: async () => { await api(`/api/services/${s.id}`, { method: 'DELETE' }); refresh(); } }),
      )));
  }
  loadStats(hosts);
}

async function editHost(h = {}) {
  const r = await ask(h.id ? 'Edit host' : 'Add host', [
    { name: 'name', label: 'Name', value: h.name, autofocus: true },
    { name: 'host', label: 'Address (IP or hostname, as seen from the Pi)', value: h.host, placeholder: '192.168.1.50' },
    { name: 'username', label: 'Username', value: h.username },
    { name: 'sshPort', label: 'SSH port', value: h.sshPort ?? 22, type: 'number' },
    { name: 'vncPort', label: 'VNC port', value: h.vncPort ?? 5900, type: 'number' },
    { name: 'authType', label: 'Credentials', value: h.authType || 'prompt', options: [['prompt', 'Ask every time'], ['password', 'Save password (encrypted)'], ['key', 'Save private key (encrypted)']] },
    { name: 'secretPw', label: 'Password to save (only if "Save password"; blank keeps the saved one)', type: 'password' },
    { name: 'secretKey', label: 'Private key to save (only if "Save private key")', multiline: true },
    ...(h.id && h.authType === 'password' ? [
      { name: 'renameOn', label: 'Advanced: also rename the actual device (hostname + Tailscale name). Tick to enable.', type: 'checkbox', value: false },
      { name: 'newDeviceName', label: 'New device name (letters, numbers and dashes, no spaces)', placeholder: 'pi16-office' },
    ] : []),
  ]);
  if (!r) return;
  const { secretPw, secretKey, renameOn, newDeviceName, ...rest } = r;
  const secret = rest.authType === 'key' ? secretKey : rest.authType === 'password' ? secretPw : '';
  try { await api('/api/hosts', { method: 'POST', body: { ...rest, secret, id: h.id } }); }
  catch (e) { alert('Not saved: ' + e.message); editHost({ ...h, ...rest }); return; }
  if (renameOn) {
    const nn = String(newDeviceName || '').trim().toLowerCase();
    const sure = nn && await ask('Rename the actual device?', [
      { name: 'ok', label: `Yes, rename this device to "${nn}"`, type: 'checkbox', value: false },
    ], 'Rename now',
      `This changes the real name of the device (its hostname and its Tailscale name). Pi Hub keeps working because it connects by address. Anything else that uses the old name, such as bookmarks, SSH shortcuts on other computers or saved links, will need the new name.\n\nTip: the old name stops working in Tailscale right away.`);
    if (sure?.ok) {
      try { await api(`/api/hosts/${h.id}/rename`, { method: 'POST', body: { newName: nn, confirm: true } }); await ask('Renamed', [], 'OK', `Done. The device is now called "${nn}". Its label in Pi Hub is unchanged; tap Edit if you want the label to match.`); }
      catch (e) { await ask('Rename failed', [], 'OK', e.message); }
    }
  }
  refresh();
}
$('#addHost').onclick = () => editHost();
$('#addService').onclick = async () => {
  const r = await ask('Add service', [
    { name: 'name', label: 'Name', autofocus: true },
    { name: 'url', label: 'URL', placeholder: 'https://photos.2pct.app' },
  ]);
  if (!r) return;
  try { await api('/api/services', { method: 'POST', body: r }); refresh(); } catch (e) { alert(e.message); }
};

// ---- sessions (tabs) ----
const sessions = new Set();
const tabs = $('#tabs');
const homeTab = el('button', { className: 'tab active', textContent: 'Home', onclick: () => activate(null) });
tabs.append(homeTab);

function activate(sess) {
  homeTab.classList.toggle('active', !sess);
  $('#home').classList.toggle('active', !sess);
  sessions.forEach((s) => {
    s.tab.classList.toggle('active', s === sess);
    s.view.classList.toggle('active', s === sess);
  });
  (sess ? sess.tab : homeTab).scrollIntoView({ inline: 'nearest', block: 'nearest' });
  sess?.focus?.();
  applyWakeLock();
}

function addSession(label, view, impl) {
  const sess = { view, ...impl };
  sess.tab = el('button', { className: 'tab', onclick: () => activate(sess) },
    el('span', { className: 'label', textContent: label }),
    el('span', { className: 'x', textContent: '✕', title: 'Close', role: 'button', 'aria-label': 'Close tab', onclick: (e) => { e.stopPropagation(); sess.close(); } }));
  const origClose = impl.close;
  sess.close = () => { origClose?.(); sess.tab.remove(); view.remove(); sessions.delete(sess); activate([...sessions].pop() || null); };
  tabs.append(sess.tab);
  $('#views').append(view);
  sessions.add(sess);
  activate(sess);
  history.pushState({ pihub: 1 }, '');
  return sess;
}

// Back button: close a dialog, or go from a session tab back to Home. Returns true when it handled the press
// (the Android app asks this before it closes; browsers use the history entry pushed in addSession).
window.piHubBack = () => {
  const dlg = $('#dlg');
  if (dlg.open) { dlg.close(); return true; }
  if (![...sessions].some((s) => s.view.classList.contains('active'))) return false;
  activate(null);
  return true;
};
window.addEventListener('popstate', () => { if (![...sessions].every((s) => !s.view.classList.contains('active'))) activate(null); });

// ---- terminal ----
async function openTerminal(h) {
  let creds = {};
  if (h.authType === 'prompt') {
    creds = await ask(`Connect to ${h.name}`, [
      { name: 'username', label: 'Username', value: h.username || 'pi' },
      { name: 'password', label: 'Password', type: 'password', autofocus: true },
    ], 'Connect');
    if (!creds) return;
  }
  const view = el('section', { className: 'view session' });
  const holder = el('div', { className: 'term' });
  const badge = el('div', { className: 'badge', textContent: 'connecting…' });
  const keys = el('div', { className: 'keybar' });
  view.append(holder, badge, keys);

  const term = new Terminal({ cursorBlink: true, fontSize: prefs.fontSize, fontFamily: 'ui-monospace, Menlo, Consolas, monospace', theme: { background: '#000000' }, scrollback: 5000 });
  const fit = new FitAddon();
  term.loadAddon(fit); term.loadAddon(new WebLinksAddon());

  let ws = null;
  const enc = new TextEncoder();
  const send = (s) => ws && ws.readyState === 1 && ws.send(enc.encode(s));
  const sendResize = () => ws && ws.readyState === 1 && ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
  const setFontSize = (n) => { term.options.fontSize = Math.min(28, Math.max(9, n)); fit.fit(); };

  const sess = addSession(h.name, view, {
    focus: () => requestAnimationFrame(() => { fit.fit(); term.focus(); }),
    close: () => { try { ws?.close(); } catch {} ro.disconnect(); term.dispose(); },
    setFontSize,
  });
  term.open(holder);
  fit.fit();

  // On-screen keys for phones: Esc/Tab/arrows, a sticky Ctrl, Paste/Copy and text size.
  let ctrl = false;
  const ctrlBtn = el('button', { textContent: 'Ctrl', onclick: () => { ctrl = !ctrl; ctrlBtn.classList.toggle('on', ctrl); term.focus(); } });
  const key = (label, seq) => el('button', { textContent: label, onclick: () => { send(seq); term.focus(); } });
  const act = (label, fn, title) => el('button', { textContent: label, title, onclick: async () => { try { await fn(); } catch {} term.focus(); } });
  keys.append(key('Esc', '\x1b'), key('Tab', '\t'), ctrlBtn, key('↑', '\x1b[A'), key('↓', '\x1b[B'), key('←', '\x1b[D'), key('→', '\x1b[C'), key('|', '|'), key('~', '~'), key('-', '-'), key('/', '/'),
    act('Paste', async () => send(await navigator.clipboard.readText()), 'Paste from clipboard'),
    act('Copy', async () => { const t = term.getSelection(); if (t) await navigator.clipboard.writeText(t); }, 'Copy the selected text'),
    act('A−', () => setFontSize(term.options.fontSize - 1), 'Smaller text'),
    act('A+', () => setFontSize(term.options.fontSize + 1), 'Bigger text'));
  term.onData((d) => {
    if (ctrl && d.length === 1) { // sticky Ctrl from the key bar: letters become control codes
      const c = d.toUpperCase().charCodeAt(0);
      if (c >= 64 && c <= 95) { d = String.fromCharCode(c - 64); }
      ctrl = false; ctrlBtn.classList.remove('on');
    }
    send(d);
  });
  term.onResize(sendResize);
  const ro = new ResizeObserver(() => { if (view.classList.contains('active')) fit.fit(); });
  ro.observe(holder);

  // Connect (and reconnect, by tapping the badge when the link drops).
  function connect() {
    const sock = new WebSocket(wsUrl('/ws/ssh', { hostId: h.id }));
    ws = sock;
    sock.binaryType = 'arraybuffer';
    badge.onclick = null; badge.classList.remove('tap');
    if (!badge.isConnected) view.append(badge);
    badge.textContent = 'connecting…';
    sock.onopen = () => sock.send(JSON.stringify({ type: 'start', cols: term.cols, rows: term.rows, ...creds }));
    sock.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const m = JSON.parse(ev.data);
        if (m.type === 'ready') { badge.textContent = 'connected'; setTimeout(() => { if (ws === sock && badge.textContent === 'connected') badge.remove(); }, 1500); term.focus(); }
        if (m.type === 'error') { badge.textContent = 'error'; term.write(`\r\n\x1b[31m${m.message}\x1b[0m\r\n`); }
        if (m.type === 'closed') term.write('\r\n\x1b[33m[session closed]\x1b[0m\r\n');
      } else term.write(new Uint8Array(ev.data));
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      if (!badge.isConnected) view.append(badge);
      badge.textContent = '↻ Disconnected — tap to reconnect'; badge.classList.add('tap');
      badge.onclick = () => { term.write('\r\n\x1b[33m[reconnecting…]\x1b[0m\r\n'); connect(); };
    };
  }
  connect();
  return sess;
}

// ---- files (SFTP) ----
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
const join = (dir, name) => (dir.endsWith('/') ? dir : dir + '/') + name;
const parent = (p) => (p.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/');

async function openFiles(h) {
  let creds = {};
  if (h.authType === 'prompt') {
    creds = await ask(`Browse files on ${h.name}`, [
      { name: 'username', label: 'Username', value: h.username || 'pi' },
      { name: 'password', label: 'Password', type: 'password', autofocus: true },
    ], 'Connect');
    if (!creds) return;
  }
  let opened;
  try { opened = await api('/api/sftp/open', { method: 'POST', body: { hostId: h.id, ...creds } }); } catch (e) { alert(e.message); return; }
  const sid = opened.sid;
  let cwd = opened.home;

  const view = el('section', { className: 'view session files' });
  const pathInput = el('input', { className: 'grow', spellcheck: false });
  const list = el('div', { className: 'flist' });
  const status = el('small', { className: 'dim' });
  const fileInput = el('input', { type: 'file', multiple: true, className: 'hidden' });
  const bar = el('div', { className: 'fbar' },
    el('button', { textContent: '↑ Up', onclick: () => go(parent(cwd)) }),
    pathInput,
    el('button', { textContent: 'Refresh', onclick: () => go(cwd) }),
    el('button', { textContent: 'New folder', onclick: newFolder }),
    el('button', { textContent: 'Upload', onclick: () => fileInput.click() }),
    fileInput);
  view.append(bar, status, list);
  pathInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(pathInput.value); });

  const call = (p, opts) => api(`/api/sftp/${sid}/${p}`, opts);

  async function go(p) {
    status.textContent = 'Loading…';
    try {
      const r = await call(`list?path=${encodeURIComponent(p)}`);
      cwd = r.path; pathInput.value = cwd; status.textContent = `${r.entries.length} items`;
      list.replaceChildren(...r.entries.map(row));
    } catch (e) { status.textContent = e.message; status.className = 'err'; setTimeout(() => (status.className = 'dim'), 3000); }
  }
  function row(f) {
    const full = join(cwd, f.name);
    const name = el('span', { className: 'fname', textContent: (f.dir ? '📁 ' : '📄 ') + f.name, onclick: () => (f.dir ? go(full) : download(full, f.name)) });
    return el('div', { className: 'frow' }, name,
      el('span', { className: 'dim fsize', textContent: f.dir ? '' : fmtSize(f.size) }),
      el('span', { className: 'dim fdate', textContent: f.mtime ? new Date(f.mtime).toLocaleString() : '' }),
      el('span', { className: 'fact' },
        f.dir ? '' : el('button', { textContent: '⬇', title: 'Download', onclick: () => download(full, f.name) }),
        el('button', { textContent: '✎', title: 'Rename', onclick: async () => {
          const r = await ask('Rename', [{ name: 'to', label: 'New name', value: f.name, autofocus: true }]);
          if (r?.to && r.to !== f.name) { try { await call('rename', { method: 'POST', body: { from: full, to: join(cwd, r.to) } }); go(cwd); } catch (e) { alert(e.message); } }
        } }),
        el('button', { textContent: '🗑', title: 'Delete', onclick: async () => {
          if (!confirm(`Delete ${f.name}?${f.dir ? ' (folder must be empty)' : ''}`)) return;
          try { await call('delete', { method: 'POST', body: { path: full } }); go(cwd); } catch (e) { alert(e.message); }
        } })));
  }
  async function download(full, name) {
    status.textContent = `Downloading ${name}…`;
    try {
      const r = await fetch(`/api/sftp/${sid}/download?path=${encodeURIComponent(full)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      const url = URL.createObjectURL(await r.blob());
      el('a', { href: url, download: name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      status.textContent = 'Downloaded ' + name;
    } catch (e) { status.textContent = e.message; }
  }
  async function newFolder() {
    const r = await ask('New folder', [{ name: 'name', label: 'Name', autofocus: true }], 'Create');
    if (!r?.name) return;
    try { await call('mkdir', { method: 'POST', body: { path: join(cwd, r.name) } }); go(cwd); } catch (e) { alert(e.message); }
  }
  fileInput.addEventListener('change', async () => {
    for (const f of fileInput.files) {
      status.textContent = `Uploading ${f.name}…`;
      try {
        const r = await fetch(`/api/sftp/${sid}/upload?path=${encodeURIComponent(join(cwd, f.name))}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body: f });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      } catch (e) { alert(`${f.name}: ${e.message}`); }
    }
    fileInput.value = ''; go(cwd);
  });

  addSession(`${h.name} (files)`, view, { close: () => { fetch(`/api/sftp/${sid}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {}); } });
  go(cwd);
}

// ---- desktop (VNC) ----
async function openDesktop(h) {
  let creds = {}, opened;
  try {
    for (;;) {
      opened = await api('/api/vnc/open', { method: 'POST', body: { hostId: h.id, ...creds } });
      if (!opened.need) break;
      // wayvnc (Raspberry Pi OS default) signs in with the Pi account, same as SSH
      creds = await ask(`Sign in to the desktop of ${h.name}`, [
        { name: 'username', label: 'Pi username', value: opened.username || 'pi' },
        { name: 'password', label: 'Password', type: 'password', autofocus: true },
      ], 'Connect');
      if (!creds) return;
    }
  } catch (e) { alert(e.message); return; }

  const view = el('section', { className: 'view session' });
  const holder = el('div', { className: 'vnc' });
  const badge = el('div', { className: 'badge', textContent: 'connecting…' });
  view.append(holder, badge);
  let rfb;
  const sess = addSession(`${h.name} (desktop)`, view, { close: () => { try { rfb?.disconnect(); } catch {} } });
  rfb = new RFB(holder, wsUrl('/ws/vnc', { hostId: h.id, ticket: opened.ticket }), { wsProtocols: ['binary'] });
  rfb.scaleViewport = true;
  rfb.resizeSession = false;
  rfb.addEventListener('connect', () => { badge.textContent = 'connected'; setTimeout(() => badge.remove(), 1500); });
  rfb.addEventListener('securityfailure', (e) => { holder.append(badge); badge.textContent = e.detail.reason || 'login failed'; });
  rfb.addEventListener('disconnect', (e) => { if (badge.textContent.startsWith('VNC login') || badge.textContent === 'login failed') return; holder.append(badge); badge.textContent = e.detail.clean ? 'disconnected' : 'connection failed'; });
  rfb.addEventListener('credentialsrequired', async () => {
    const r = await ask(`VNC password for ${h.name}`, [{ name: 'password', label: 'Password', type: 'password', autofocus: true }], 'Connect');
    if (r) rfb.sendCredentials({ password: r.password }); else rfb.disconnect();
  });
  return sess;
}

// ---- check for updates ----
const parseVer = (s) => String(s).replace(/^v/i, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
const newer = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d > 0; } return false; };

async function checkUpdates() {
  const btn = $('#checkUpdates'), info = $('#updateInfo');
  btn.disabled = true; btn.textContent = 'Checking…';
  info.replaceChildren();
  const line = (text, cls = '') => info.append(el('div', { className: 'uline ' + cls, textContent: text }));
  try {
    const r = await fetch('https://api.github.com/repos/KRAN-K/PiHub/releases/latest', { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const rel = await r.json();
    const latest = rel.tag_name;
    const apk = (rel.assets || []).find((x) => x.name.endsWith('.apk'));
    line(`Latest release: ${latest}`, 'dim');
    let appUpdate = false;
    const nativeVer = window.PiHubNative?.version ? window.PiHubNative.version() : null;
    if (nativeVer) {
      appUpdate = newer(parseVer(latest), parseVer(nativeVer));
      line(appUpdate ? `App: v${nativeVer} → ${latest} is available` : `App: v${nativeVer} is up to date ✓`, appUpdate ? 'new' : 'ok');
    }
    let gw = null;
    try { gw = (await (await fetch('/api/version')).json()).gateway; } catch {}
    if (gw) {
      if (newer(parseVer(latest), parseVer(gw))) {
        line(`Pi (web + gateway, also used by the extension): v${gw} → ${latest} is available`, 'new');
        const manual = 'cd ~/pi-hub && git pull && (cd web && npm run build) && sudo systemctl restart pihub';
        const status = el('div', { className: 'uline dim' });
        const upBtn = el('button', { className: 'primary', textContent: 'Update Pi now', onclick: async () => {
          upBtn.disabled = true; status.className = 'uline'; status.textContent = 'Updating the Pi… this takes about a minute. Keep this open.';
          try {
            const r = await api('/api/update-pi', { method: 'POST' });
            if (r.started === false && r.state !== 'running') throw new Error('Could not start');
            for (let i = 0; i < 150; i++) {
              await new Promise((ok) => setTimeout(ok, 2000));
              let st; try { st = await api('/api/update-pi/status'); } catch { st = null; }
              if (st?.state === 'failed') throw new Error(st.error || 'Update failed');
              if (st?.state === 'restarting' || (!st && i > 2)) break;
            }
            status.textContent = 'Restarting the Pi Hub service…';
            for (let i = 0; i < 60; i++) {
              await new Promise((ok) => setTimeout(ok, 2000));
              try { const v = (await (await fetch('/api/version', { cache: 'no-store' })).json()).gateway; if (v === latest.replace(/^v/, '')) { status.className = 'uline ok'; status.textContent = `Updated to ${latest}. Reloading…`; setTimeout(() => location.reload(), 1200); return; } } catch {}
            }
            throw new Error('The Pi did not come back on the new version. Try again in a minute.');
          } catch (e) {
            upBtn.disabled = false; status.className = 'uline bad';
            status.textContent = /404|Not found/i.test(e.message) ? 'This older gateway cannot update itself yet. Run this once on the Pi, then the button will work from now on:' : `Update failed: ${e.message}`;
            if (/404|Not found/i.test(e.message)) status.after(el('code', { className: 'cmd', textContent: manual }));
          }
        } });
        info.append(upBtn, status);
      } else line(`Pi (web + gateway): v${gw} is up to date ✓`, 'ok');
    }
    if (appUpdate && apk) {
      info.append(el('button', { className: 'primary', textContent: 'Update app now', onclick: () => window.PiHubNative.installUpdate(apk.browser_download_url) }));
    }
  } catch (e) {
    line(`Could not check for updates: ${e.message}. This needs internet access, not just Tailscale.`, 'bad');
  } finally { btn.disabled = false; btn.textContent = 'Check for updates'; }
}
$('#checkUpdates').addEventListener('click', checkUpdates);


// ---- automatic update check when the app is opened ----
let autoChecked = false;
async function autoUpdateCheck() {
  if (autoChecked) return; autoChecked = true;
  try {
    const r = await fetch('https://api.github.com/repos/KRAN-K/PiHub/releases/latest', { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) return;
    const latest = (await r.json()).tag_name;
    const nativeVer = window.PiHubNative?.version ? window.PiHubNative.version() : null;
    let gw = null; try { gw = (await (await fetch('/api/version')).json()).gateway; } catch {}
    const parts = [];
    if (nativeVer && newer(parseVer(latest), parseVer(nativeVer))) parts.push(`Android app: v${nativeVer} → ${latest}`);
    if (gw && newer(parseVer(latest), parseVer(gw))) parts.push(`Pi Hub on the Pi (also used by the browser extension): v${gw} → ${latest}`);
    if (!parts.length) return;
    const go = await ask('Update available', [], 'Update now',
      `${parts.join('\n')}\n\nInstall it now, or leave it until the next time you open Pi Hub?`, 'Next time I open it');
    if (!go) return;
    activate(null);
    await checkUpdates();
    // start whatever the update panel offers: the Pi first (it reloads this page), then the app
    for (const b of $('#updateInfo').querySelectorAll('button.primary')) { b.click(); await new Promise((ok) => setTimeout(ok, 500)); }
  } catch {}
}

// ---- version ----
(async () => {
  let text = `v${__WEB_VERSION__}`;
  if (window.PiHubNative?.version) text += ` · app v${window.PiHubNative.version()}`;
  try {
    const { gateway } = await (await fetch('/api/version')).json();
    if (gateway !== __WEB_VERSION__) text += ` · gateway v${gateway}`; // mismatch: pull + rebuild on the Pi
  } catch {}
  $('#ver').textContent = text; $('#verLogin').textContent = text; $('#ver2').textContent = text;
})();

// ---- boot ----
function start() {
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  refresh().catch(() => {});
  autoUpdateCheck();
}
document.head.append(el('style', { textContent: xtermCss }));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
token ? start() : showLogin();
