import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import RFB from '@novnc/novnc';
import xtermCss from '@xterm/xterm/css/xterm.css';

// ---- prefer the LAN when it's reachable, before anything else loads ----
// If this device has a local network address saved (Settings -> "Local network address"),
// and we're not already there, try it first: on the same Wi-Fi this is faster and doesn't
// depend on Tailscale/the internet at all. A quick timeout means a normal load barely notices
// when the LAN address isn't reachable (different network, Pi off, etc).
(() => {
  let lan = '';
  try { lan = (JSON.parse(localStorage.getItem('pihub.prefs') || '{}').lanUrl || '').replace(/\/+$/, ''); } catch {}
  if (!lan || location.origin === lan) return;
  fetch(lan + '/api/version', { signal: AbortSignal.timeout(700), cache: 'no-store' })
    .then((r) => { if (r.ok) location.replace(lan + location.pathname + location.search + location.hash); })
    .catch(() => {});
})();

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
    const { token: t } = await api('/api/login', { method: 'POST', body: { username: $('#loginUsername').value, password: $('#pw').value } });
    token = t; localStorage.setItem('pihub.token', t); $('#pw').value = ''; $('#loginUsername').value = ''; $('#loginErr').textContent = '';
    start();
  } catch (err) { $('#loginErr').textContent = err.message; }
});
if (window.PiHubNative) { $('#server').classList.remove('hidden'); $('#server').onclick = () => window.PiHubNative.changeServer(); document.body.classList.add('nativeapp'); }
$('#logout').addEventListener('click', () => { sessions.forEach((s) => s.close()); showLogin(); });

// ---- on-screen keyboard: works in any browser, no app or OS keyboard needed ----
// A fallback for a missing or dead physical keyboard. Types into whichever input was
// last focused before the keyboard button was clicked.
function buildVirtualKeyboard() {
  let shift = false;
  let mode = 'letters'; // or 'symbols'
  let target = null;
  const kb = el('div', { className: 'vkb hidden' });
  const refocus = () => target && target.focus();
  const insert = (s) => {
    if (!target) return;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    target.value = target.value.slice(0, start) + s + target.value.slice(end);
    target.selectionStart = target.selectionEnd = start + s.length;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    refocus();
  };
  const backspace = () => {
    if (!target) return;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    if (start === end && start > 0) { target.value = target.value.slice(0, start - 1) + target.value.slice(start); target.selectionStart = target.selectionEnd = start - 1; }
    else { target.value = target.value.slice(0, start) + target.value.slice(end); target.selectionStart = target.selectionEnd = start; }
    target.dispatchEvent(new Event('input', { bubbles: true }));
    refocus();
  };
  const letterKeys = [];
  const noBlur = (btn) => { btn.onmousedown = (e) => e.preventDefault(); return btn; }; // keep focus/caret in the real input
  const key = (label, onClick, cls = '') => noBlur(el('button', { type: 'button', className: 'vkey ' + cls, textContent: label, onclick: onClick }));
  const letterKey = (ch) => { const b = key(ch, () => insert(shift ? ch.toUpperCase() : ch)); letterKeys.push([b, ch]); return b; };
  const row = (...keys) => el('div', { className: 'vkbrow' }, ...keys);

  const numRow = row(...[...'1234567890'].map((c) => key(c, () => insert(c))));

  const lettersBlock = el('div', { className: 'vkbblock' },
    row(...[...'qwertyuiop'].map(letterKey)),
    row(...[...'asdfghjkl'].map(letterKey)),
    row(key('⇧', () => {
      shift = !shift;
      kb.querySelector('.vkey.shift')?.classList.toggle('on', shift);
      letterKeys.forEach(([b, ch]) => { b.textContent = shift ? ch.toUpperCase() : ch; });
    }, 'wide shift'), ...[...'zxcvbnm'].map(letterKey)));

  // A few of the punctuation marks that show up most in passwords (!@#$%^&* etc.), reached
  // via the #+= toggle, same as a phone keyboard.
  const symbolRows = ['!@#$%^&*()', "-_=+[]{}\\|", ";:'\",.<>/?~`"];
  const symbolsBlock = el('div', { className: 'vkbblock hidden' },
    ...symbolRows.map((r) => row(...[...r].map((c) => key(c, () => insert(c))))));

  const modeBtn = key('#+=', () => {
    mode = mode === 'letters' ? 'symbols' : 'letters';
    lettersBlock.classList.toggle('hidden', mode !== 'letters');
    symbolsBlock.classList.toggle('hidden', mode !== 'symbols');
    modeBtn.textContent = mode === 'letters' ? '#+=' : 'ABC';
  }, 'wide');

  kb.append(
    numRow,
    lettersBlock,
    symbolsBlock,
    row(modeBtn, key('Space', () => insert(' '), 'space'), key('⌫', backspace, 'wide'), key('Done', () => { kb.classList.add('hidden'); refocus(); }, 'wide')));
  return { el: kb, show: (input) => { target = input; kb.classList.remove('hidden'); input.focus(); }, hide: () => kb.classList.add('hidden'), isShown: () => !kb.classList.contains('hidden') };
}

// ---- on-screen keyboard: shared between the login screen and the PIN lock screen ----
const vkb = buildVirtualKeyboard();
$('#vkb').replaceWith(vkb.el);
function wireKeyboardButton(btn, input, container = input.parentElement) {
  const showOurs = () => { container?.appendChild(vkb.el); vkb.show(input); };
  btn.onclick = () => {
    if (vkb.isShown()) { vkb.hide(); return; }
    if (window.PiHubNative?.showKeyboard) {
      // Ask Android for its own on-screen keyboard first. Some boxes (TV/set-top boxes driven
      // by a mouse, no touchscreen) have no software keyboard installed at all, so this call
      // can silently do nothing. Watch whether the viewport actually shrank the way a real
      // keyboard does; if it didn't within half a second, fall back to our own keyboard, which
      // works regardless of what Android has installed.
      const vv = window.visualViewport;
      const before = vv ? vv.height : window.innerHeight;
      input.focus();
      window.PiHubNative.showKeyboard();
      setTimeout(() => {
        const after = vv ? vv.height : window.innerHeight;
        if (before - after < 80) showOurs();
      }, 450);
      return;
    }
    showOurs();
  };
}
wireKeyboardButton($('#pwKeyboard'), $('#pw'));
// ---- activity log: who signed in, from what device, and what they did ----
const AUDIT_LABELS = {
  login: 'Signed in', login_failed: 'Wrong username or password',
  password_changed: 'Changed the password', password_change_failed: 'Tried to change the password (wrong current one)',
  host_added: 'Added a host', host_edited: 'Edited a host', host_deleted: 'Deleted a host',
  host_locked: 'Locked a card', host_auto_locked: 'A card locked itself down (offline 24h+)', host_unlocked: 'Unlocked a card', unlock_failed: 'Wrong PIN unlocking a card',
  host_restarted: 'Restarted a device', host_shutdown: 'Shut down a device',
  lockdown: 'Locked down cards', sftp_opened: 'Opened Files (SFTP)', vnc_opened: 'Opened Desktop (VNC)',
  terminal_opened: 'Opened a terminal', pin_set: 'Set the PIN', pin_removed: 'Removed the PIN',
  settings_changed: 'Changed settings', update_started: 'Started an update', audit_log_cleared: 'Cleared this log',
  member_added: 'Added a member', member_edited: 'Edited a member', member_deleted: 'Removed a member',
  applock_on: 'Turned on uninstall protection', applock_off: 'Turned off uninstall protection',
};
$('#openAudit').addEventListener('click', async () => {
  const p = ask('Activity log', [], 'Close',
    'Shows who did what, from which device, and when — the owner and every member.');
  const list = el('div', { className: 'auditlist dim' }, 'Loading…');
  const clearBtn = el('button', { type: 'button', textContent: '🗑 Clear log' });
  clearBtn.onclick = async () => {
    if (!confirm('Clear the whole activity log? This cannot be undone.')) return;
    try { await api('/api/audit', { method: 'DELETE' }); load(); } catch (e) { alert(e.message); }
  };
  $('#dlgForm').insertBefore(el('div', { className: 'auditbox' }, clearBtn, list), $('#dlgForm .btns'));
  async function load() {
    try {
      const { entries } = await api('/api/audit');
      list.replaceChildren(...(entries.length ? entries.map((e) => el('div', { className: 'auditrow' },
        el('span', { className: 'auditwhen', textContent: new Date(e.ts).toLocaleString() }),
        el('span', { className: 'auditwho', textContent: e.who || 'Owner' }),
        el('span', { className: 'auditwhat', textContent: (AUDIT_LABELS[e.action] || e.action) + ((e.detail && e.action !== 'login' && e.action !== 'login_failed') ? ': ' + e.detail : '') }),
        el('span', { className: 'auditdim dim', textContent: e.device + ' · ' + e.ip }),
      )) : [el('div', { className: 'dim', textContent: 'Nothing logged yet.' })]));
    } catch (e) { list.textContent = 'Could not load: ' + e.message; }
  }
  load();
  return p;
});
// ---- members: extra sign-ins limited to the cards you pick for them ----
async function editMember(m = {}) {
  const p = ask(m.id ? `Edit ${m.name}` : 'Add a member', [
    { name: 'username', label: 'Username', value: m.username || '', autofocus: !m.id },
    { name: 'name', label: 'Display name', value: m.name || '' },
    { name: 'password', label: m.id ? 'New password (leave blank to keep it)' : 'Password', type: 'password' },
  ], 'Save');
  const checks = hosts.map((h) => {
    const cb = el('input', { type: 'checkbox', checked: (m.allowedHostIds || []).includes(h.id) });
    return { id: h.id, cb, row: el('label', { className: 'memberhostrow' }, cb, ' ' + h.name) };
  });
  $('#dlgForm').insertBefore(el('div', { className: 'memberhosts' },
    el('small', { textContent: 'Cards this member can see:', style: 'color:var(--dim)' }),
    ...(checks.length ? checks.map((c) => c.row) : [el('div', { className: 'dim', textContent: 'No cards yet — add a host first.' })])),
  $('#dlgForm .btns'));
  const r = await p;
  if (!r) return null;
  if (!m.id && !r.password) { alert('Set a password for the new member.'); return null; }
  try {
    return await api('/api/members', { method: 'POST', body: { id: m.id, username: r.username, name: r.name, password: r.password, allowedHostIds: checks.filter((c) => c.cb.checked).map((c) => c.id) } });
  } catch (e) { alert(e.message); return null; }
}
async function openMembersDialog() {
  const p = ask('Members', [], 'Close',
    'Each member signs in with their own username and password, and sees only the cards you pick for them below.');
  const list = el('div', { className: 'auditlist dim' }, 'Loading…');
  const addBtn = el('button', { type: 'button', textContent: '➕ Add a member' });
  addBtn.onclick = async () => { $('#dlg').close(); await editMember(); openMembersDialog(); };
  $('#dlgForm').insertBefore(el('div', { className: 'auditbox' }, addBtn, list), $('#dlgForm .btns'));
  async function load() {
    try {
      const members = await api('/api/members');
      list.replaceChildren(...(members.length ? members.map((m) => el('div', { className: 'auditrow' },
        el('span', { className: 'auditwhen', textContent: `${m.name} (${m.username})` }),
        el('span', { className: 'auditwhat', textContent: m.allowedHostIds.length ? m.allowedHostIds.map((id) => hosts.find((h) => h.id === id)?.name || '?').join(', ') : 'No cards yet' }),
        el('div', { className: 'btns' },
          el('button', { type: 'button', textContent: '✏️ Edit', onclick: async () => { $('#dlg').close(); await editMember(m); openMembersDialog(); } }),
          el('button', { type: 'button', textContent: '🗑 Remove', onclick: async () => {
            if (!confirm(`Remove ${m.name}? They will no longer be able to sign in.`)) return;
            try { await api(`/api/members/${m.id}`, { method: 'DELETE' }); load(); } catch (e) { alert(e.message); }
          } }),
        ),
      )) : [el('div', { className: 'dim', textContent: 'No members yet.' })]));
    } catch (e) { list.textContent = 'Could not load: ' + e.message; }
  }
  load();
  return p;
}
$('#openMembers').addEventListener('click', openMembersDialog);
$('#forgotPw').addEventListener('click', () => ask('Forgot password?', [], 'Close',
  'Pi Hub has no email on file, so there\'s no "reset link" — the password only lives on your Pi.\n\n' +
  'If you\'re already signed in on another device (like a saved side panel or browser), open ⚙️ Settings there and use 🔑 Change password instead — that\'s the easy way.\n\n' +
  'Otherwise, from a terminal with SSH or console access to the Pi running Pi Hub:\n\n' +
  'cd ~/pihub/gateway   (or wherever it\'s installed)\n' +
  'node ../scripts/reset-password.mjs "your new password"\n' +
  'sudo systemctl restart pihub\n\n' +
  'Then sign in here with that new password.'));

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
      // stop the browser from filling in an old saved password or username
      if (f.type === 'password') input.setAttribute('autocomplete', 'new-password'); else if (f.type !== 'checkbox' && !f.options) input.setAttribute('autocomplete', 'off');
      input.setAttribute('data-lpignore', 'true'); input.setAttribute('data-1p-ignore', 'true');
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
const prefs = { fontSize: 14, keepAwake: true, lockMins: 15, lanUrl: '', ...JSON.parse(localStorage.getItem('pihub.prefs') || '{}') };
const savePrefs = () => localStorage.setItem('pihub.prefs', JSON.stringify(prefs));
let pinSet = false;
let displayName = '', tsKeySet = false, tsOauthSet = false, tsTag = 'tag:pihub', googleKeySet = false, gmailUser = '', gmailAppPasswordSet = false, detectedLan = '';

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
    { name: 'lanUrl', label: (detectedLan ? `Local network address (this device) -- auto-filled with what this Pi thinks its own home Wi-Fi address is (${detectedLan}); check it's right, then just Save.` : 'Local network address (this device) -- e.g. http://192.168.1.50:8787, the Pi\'s address on your home Wi-Fi.') + ' When reachable, used instead of the internet/Tailscale address for a faster connection on the same network. Leave blank to always use the internet address.', value: prefs.lanUrl || detectedLan },
    { name: 'tsOauthId', label: tsOauthSet ? 'Tailscale OAuth client ID: SAVED (blank keeps it, CLEAR removes the OAuth setup)' : 'Tailscale OAuth client ID (best: makes a fresh single-use key for each new device, never expires)' },
    { name: 'tsOauthSecret', label: 'Tailscale OAuth client secret (starts with tskey-client-)', type: 'password' },
    { name: 'tsTag', label: 'Tag given to devices that join (must exist in your Tailscale access rules)', value: tsTag },
    { name: 'tsAuthKey', label: tsKeySet ? 'Tailscale auto-join key: SAVED. Leave blank to keep it, type CLEAR to remove it.' : 'Tailscale auto-join key (optional, starts with tskey-). Lets new devices join your Tailscale by themselves. See "Install on new device".', type: 'password' },
    { name: 'googleApiKey', label: googleKeySet ? 'Google API key (for 📍 Locate): SAVED. Leave blank to keep it, type CLEAR to remove it.' : '📍 Locate already tries a free, no-signup Wi-Fi lookup automatically when a Pi has no saved address. This optional Google API key (starts with AIza) is only for better coverage/accuracy than that free lookup gives -- needs a Google Cloud project with billing and the "Geolocation API" + "Geocoding API" enabled.', type: 'password' },
    { name: 'gmailUser', label: 'Gmail address for theft-watch alerts (a Pi offline 24h+ locks its card on its own; set a main PIN below too). Type CLEAR to turn this off.', value: gmailUser },
    { name: 'gmailAppPassword', label: gmailAppPasswordSet ? 'Gmail app password: SAVED. Leave blank to keep it, type CLEAR to remove it.' : 'Gmail app password (not your normal password -- make one at myaccount.google.com/apppasswords)', type: 'password' },
  ]);
  if (!r) return;
  prefs.fontSize = Math.min(28, Math.max(9, Number(r.fontSize) || 14));
  prefs.keepAwake = r.keepAwake === 'yes';
  prefs.lanUrl = r.lanUrl.trim().replace(/\/+$/, '');
  savePrefs();
  try {
    const body = { displayName: r.displayName };
    if (r.tsAuthKey.trim()) body.tsAuthKey = r.tsAuthKey.trim();
    if (r.tsOauthId.trim().toUpperCase() === 'CLEAR') body.tsOauthId = 'CLEAR';
    else { if (r.tsOauthId.trim()) body.tsOauthId = r.tsOauthId.trim(); if (r.tsOauthSecret.trim()) body.tsOauthSecret = r.tsOauthSecret.trim(); }
    if (r.tsTag.trim() !== tsTag) body.tsTag = r.tsTag.trim();
    if (r.googleApiKey.trim()) body.googleApiKey = r.googleApiKey.trim();
    if (r.gmailUser.trim() !== gmailUser) body.gmailUser = r.gmailUser.trim();
    if (r.gmailAppPassword.trim()) body.gmailAppPassword = r.gmailAppPassword.trim();
    const out = await api('/api/settings', { method: 'POST', body }); displayName = out.displayName; tsKeySet = !!out.tsKeySet; tsOauthSet = !!out.tsOauthSet; tsTag = out.tsTag || tsTag; googleKeySet = !!out.googleKeySet; gmailUser = out.gmailUser || ''; gmailAppPasswordSet = !!out.gmailAppPasswordSet;
  } catch (e) { alert('Not saved: ' + e.message); }
  greet(); applyWakeLock();
  sessions.forEach((s) => s.setFontSize?.(prefs.fontSize));
});

// ---- change the sign-in password (separate from the PIN) ----
$('#openPassword').addEventListener('click', async () => {
  const r = await ask('Change password', [
    { name: 'current', label: 'Current password', type: 'password', autofocus: true },
    { name: 'newPassword', label: 'New password, at least 4 characters', type: 'password' },
    { name: 'confirm', label: 'Type the new one again', type: 'password' },
  ], 'Change it', 'This is the password you sign in with, not the short PIN. You and anywhere else you are already signed in (like the extension\'s side panel) stay signed in after this.');
  if (!r) return;
  if (r.newPassword.length < 4) { alert('Choose a new password at least 4 characters long. Nothing was changed.'); return; }
  if (r.newPassword !== r.confirm) { alert('Those two did not match. Nothing was changed.'); return; }
  try {
    await api('/api/account/password', { method: 'POST', body: { current: r.current, newPassword: r.newPassword } });
    alert('Password changed. Use the new one the next time you sign in somewhere new.');
  } catch (e) { alert(e.message); }
});

// ---- install on a new device ----
const INSTALL_BASE = 'https://raw.githubusercontent.com/KRAN-K/PiHub/main/install';
// Kept in sync with install/pihub-fix-ssh-widget.sh -- shown inline so it can be copy-pasted
// without downloading a file (e.g. typed/pasted straight into Termux on the device).
const FIX_SSH_WIDGET_SCRIPT = `#!/data/data/com.termux/files/usr/bin/bash
# Pi Hub "Fix SSH" home-screen shortcut, for the Termux:Widget app.
set -u
echo "Restarting SSH..."
pkill sshd 2>/dev/null
sshd
sleep 1
mkdir -p "$HOME/.termux/boot"
printf '#!/data/data/com.termux/files/usr/bin/sh\\ntermux-wake-lock\\nsshd\\n' > "$HOME/.termux/boot/pihub-sshd"
chmod +x "$HOME/.termux/boot/pihub-sshd"
if pgrep -x sshd >/dev/null 2>&1; then
  MSG="Pi Hub: SSH is running"
else
  MSG="Pi Hub: SSH still isn't running -- open Termux and check for errors"
fi
echo "$MSG"
command -v termux-toast >/dev/null 2>&1 && termux-toast "$MSG"`;
function copyBox(text, label) {
  const btn = el('button', { type: 'button', textContent: label || '📋 Copy' });
  btn.onclick = async () => {
    try { await navigator.clipboard.writeText(text); btn.textContent = '✅ Copied'; setTimeout(() => { btn.textContent = label || '📋 Copy'; }, 1500); }
    catch { alert('Could not copy automatically — select it by hand:\n\n' + text); }
  };
  return el('div', { className: 'auditbox', style: 'margin-top:8px' }, btn,
    el('div', { className: 'dim', style: 'font-family:monospace;font-size:11px;margin-top:6px;white-space:pre-wrap;word-break:break-all;max-height:180px;overflow:auto', textContent: text }));
}
$('#addDevice').addEventListener('click', () => { const p = ask('Add a new device', [], 'Close',
  'On a Windows PC, run PiHub-Setup.exe (below). Otherwise run ONE of these on the new device. It joins Tailscale, turns on SSH (and desktop sharing on a Pi), and adds itself here automatically.\n\n' +
  'Raspberry Pi OS (terminal):\ncurl -fsSL ' + INSTALL_BASE + '/pihub-pi.sh | bash\n\n' +
  'Android on a Pi (KonstaKANG build), in Termux:\ncurl -fsSL ' + INSTALL_BASE + '/pihub-android.sh | bash\n\n' +
  'Windows without the "protected your PC" warning: open PowerShell and paste this one line (the downloaded .exe is unsigned, so Windows warns about it):\nirm ' + 'https://raw.githubusercontent.com/KRAN-K/PiHub/main/windows/install.ps1 -OutFile "$env:TEMP\\pihub-install.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\\pihub-install.ps1"\n\n' +
  'After it appears, tap Edit and save the password to see its temperature and memory.\n\nOr download an installer to copy onto the new device:');
  // The three .exe files are named with their version on GitHub (e.g. PiScreen-v3.10.exe) and
  // served by a redirect, so for those the `download` attribute is left empty -- an explicit
  // name here would force the browser to save it under this stale generic name instead of the
  // actual versioned one it gets redirected to.
  const dl = (file, label, name) => el('a', { className: 'dl', href: '/install/' + file, download: name === undefined ? file : name, textContent: label });
  $('#dlgForm').insertBefore(el('div', { className: 'dls' },
    dl('Install-PiHub.desktop', '⬇ Pi OS: Install-PiHub.desktop (double-click)'),
    dl('pihub-pi.sh', '⬇ Pi OS: pihub-pi.sh'),
    dl('pihub-android.sh', '⬇ Android (Termux): pihub-android.sh'),
    dl('PiHub-Setup.exe', '⬇ Windows PC: PiHub-Setup.exe', ''),
    dl('PiHub.apk', '⬇ Android phone/tablet: Pi Hub app (APK)'),
    dl('PiHub-FixSSH.apk', '⬇ Android box: Fix SSH app (one tap, needs root)'),
    dl('pihub-fix-ssh-widget.sh', '⬇ Android box: Fix SSH home-screen shortcut script'),
    dl('PiScreen.exe', '⬇ Windows PC: PiScreen.exe (view/control a Pi over Wi-Fi or Ethernet)', '')), $('#dlgForm .btns'));
  $('#dlgForm').insertBefore(copyBox(FIX_SSH_WIDGET_SCRIPT, '📋 Copy the shortcut script instead'), $('#dlgForm .btns'));
  addDeviceSetup();
  addAutoJoin();
  return p; });


// Inside the Android app only: install Tailscale and Termux on THIS device with one tap each
function addDeviceSetup() {
  const N = window.PiHubNative;
  if (!N?.hasApp || !N?.installApp) return;
  const form = $('#dlgForm'), before = $('#dlgForm').querySelector(':scope > .btns');
  const box = el('div', { className: 'autojoin' }, el('h3', { textContent: '📲 Set up THIS Android device', style: 'margin:0;font-size:15px' }));
  const rows = el('div', {});
  const cmd = 'curl -fsSL ' + INSTALL_BASE + '/pihub-android.sh | bash';
  const render = () => {
    const ts = N.hasApp('com.tailscale.ipn'), tx = N.hasApp('com.termux');
    const row = (label, ok, pkg, which) => el('div', { className: 'btns', style: 'align-items:center' },
      el('span', { textContent: (ok ? '✅ ' : '⬜ ') + label, style: 'flex:1' }),
      el('button', { type: 'button', textContent: ok ? 'Open' : '⬇ Install', onclick: () => (ok ? N.openApp(pkg) : N.installApp(which)) }));
    rows.replaceChildren(
      row('Tailscale (connects this device to your network)', ts, 'com.tailscale.ipn', 'tailscale'),
      row('Termux (lets Pi Hub open a terminal and files here)', tx, 'com.termux', 'termux'),
      row('Screen sharing: droidVNC-NG (lets Pi Hub show this screen as Desktop)', N.hasApp('net.christianbeier.droidvnc_ng'), 'net.christianbeier.droidvnc_ng', 'droidvnc'),
      el('small', { textContent: 'Tap Install, wait for the download notification, then tap Install on the Android screen. Come back here when it finishes. Open Tailscale and sign in (or paste an auth key). Then open Termux and paste the command below.', style: 'color:var(--dim)' }),
      el('div', { className: 'btns' }, el('button', { type: 'button', textContent: '📋 Copy Termux command', onclick: () => N.copyText(cmd) })));
  };
  render();
  const again = () => render();
  window.addEventListener('focus', again); document.addEventListener('visibilitychange', again);
  const out = el('div', { className: 'checks' });
  const run = async () => {
    out.replaceChildren(el('small', { textContent: 'Checking…', style: 'color:var(--dim)' }));
    const rowsOut = [];
    const add = (ok, label, fix) => rowsOut.push(el('div', { className: ok === 'warn' ? 'chk warn' : ok ? 'chk ok' : 'chk bad' },
      el('span', { textContent: (ok === 'warn' ? '⚠️ ' : ok ? '✅ ' : '❌ ') + label }), ...(fix && ok !== true ? [el('small', { textContent: fix, style: 'display:block;color:var(--dim)' })] : [])));
    let d = {};
    try { d = JSON.parse(await Promise.resolve(N.diagnose())); } catch { add(false, 'Could not read this device', 'Update the Pi Hub app to the newest version.'); }
    if (d.appVersion) {
      add(!!d.tailscale, 'Tailscale app installed', 'Tap Install on the Tailscale row above.');
      add(!!d.vpn, 'Tailscale is connected (VPN on)', 'Open Tailscale, sign in and switch it on.');
      add(!!d.tailscaleIp, 'This device has a Tailscale address' + (d.tailscaleIp ? ' (' + d.tailscaleIp + ')' : ''), 'Sign in to Tailscale with your account, then run the checks again.');
      add(!!d.termux, 'Termux installed', 'Tap Install on the Termux row above.');
      add(d.ssh ? true : 'warn', 'SSH is running on this device (port 8022)', 'Open Termux and paste the command from "Copy Termux command".');
      add(d.vnc ? true : 'warn', 'Screen sharing is on (port 5900), so Desktop works', d.vncApp ? 'Open droidVNC-NG, set a password, tap Start, and allow screen capture.' : 'Optional. Tap Install on the droidVNC-NG row above to get Desktop.');
      add(d.termuxBoot ? true : 'warn', 'Termux:Boot installed (SSH starts again after a restart)', 'Optional. Install Termux:Boot from F-Droid and open it once.');
    }
    try { const v = await (await fetch('/api/version', { cache: 'no-store' })).json(); add(true, 'Pi Hub server reachable (v' + (v.gateway || '?') + ')'); }
    catch { add(false, 'Pi Hub server reachable', 'Turn Tailscale on, then run the checks again.'); }
    if (d.tailscaleIp) {
      try {
        const hosts = await api('/api/hosts'); const me = (hosts.hosts || hosts).find?.((h) => h.host === d.tailscaleIp);
        if (!me) add(false, 'This device is in your Pi Hub list', 'Tap Find devices on the Home screen and tap Add next to this device.');
        else {
          add(true, 'This device is in your Pi Hub list (' + me.name + ')');
          try { const r2 = await api('/api/hosts/' + me.id + '/sshtest', { method: 'POST', body: {} }); add(!!r2.ok, 'Pi Hub can log in over SSH', r2.reason); }
          catch (e) { add(false, 'Pi Hub can log in over SSH', String(e.message || e)); }
        }
      } catch { add('warn', 'Could not read your host list', 'Sign in again and retry.'); }
    }
    out.replaceChildren(...rowsOut);
  };
  box.append(rows, el('div', { className: 'btns' }, el('button', { type: 'button', textContent: '🩺 Run checks', onclick: run })), out);
  form.insertBefore(box, before);
  run();
}

// "Auto-join my Tailscale": personalised commands and installers that carry your saved key
async function addAutoJoin() {
  const form = $('#dlgForm'), before = $('#dlgForm').querySelector(':scope > .btns');
  let r = { set: false };
  try { r = await api('/api/install/personal'); } catch {}
  const copy = (text, btn, label) => async () => {
    try { await navigator.clipboard.writeText(text); } catch { const t = el('textarea', { value: text }); document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
    btn.textContent = '✓ Copied'; setTimeout(() => (btn.textContent = label), 1800);
  };
  const cpBtn = (label, text) => { const b = el('button', { type: 'button', textContent: label }); b.onclick = copy(text, b, label); return b; };
  const save = async (file) => {
    try {
      const resp = await fetch('/api/install/personal/' + file, { headers: { Authorization: 'Bearer ' + token } });
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error || resp.statusText);
      const url = URL.createObjectURL(await resp.blob());
      el('a', { href: url, download: file }).click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) { alert('Could not download: ' + e.message); }
  };
  const box = el('div', { className: 'autojoin' }, el('h3', { textContent: '⚡ Join my Tailscale automatically', style: 'margin:0;font-size:15px' }));
  if (!r.set) {
    box.append(
      ...(r.error ? [el('div', { className: 'hotmsg', textContent: r.error })] : []),
      el('small', { textContent: 'Add your Tailscale OAuth client (or a Tailscale key) in Settings and the installers below will join your Tailscale network by themselves, with no sign-in.', style: 'color:var(--dim)' }));
  } else {
    box.append(
      el('small', { textContent: r.mode === 'oauth'
        ? 'Each time you open this, Pi Hub makes a fresh key that works for ONE device and expires in 24 hours. The new device joins your network and appears in Pi Hub with no sign-in. To add another device, close this and open it again.'
        : 'These carry your saved Tailscale key, so the new device joins your network and appears in Pi Hub with no sign-in. Do not share them. Delete the key in Tailscale when you are done adding devices.', style: 'color:var(--dim)' }),
      el('div', { className: 'btns' },
        el('button', { type: 'button', textContent: '⬇ Pi OS installer (double-click)', onclick: () => save('Install-PiHub.desktop') }),
        el('button', { type: 'button', textContent: '⬇ Windows installer (.cmd)', onclick: () => save('Install-PiHub-Windows.cmd') })),
      el('div', { className: 'btns' }, cpBtn('📋 Copy Pi OS command', r.pi), cpBtn('📋 Copy Windows command', r.windows)),
      el('small', { textContent: 'Android (phone or Pi box): install the Tailscale app, open it, tap Accounts, then the ⋮ menu, then "Use an auth key", and paste the key. (Android always asks you to allow the VPN, so this one step cannot be automatic.) Then run the Termux command above.', style: 'color:var(--dim)' }),
      el('div', { className: 'btns' }, cpBtn('📋 Copy the key for Android', r.key)));
  }
  form.insertBefore(box, before);
}

// ---- Pi status line on each saved host ----
const fmtUp = (s) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; };
function renderStat(box, st, full = false) {
  const parts = [];
  const t = st.tempC, lvl = t == null ? '' : t >= 75 ? 'hot' : t >= 65 ? 'warm' : 'ok';
  if (t != null) parts.push(el('span', { className: 'temp ' + lvl, textContent: `${lvl === 'hot' ? '🔥' : '🌡'} ${t.toFixed(0)}°C${lvl === 'hot' ? ' TOO HOT' : lvl === 'warm' ? ' warm' : ''}` }));
  if (full && (st.load?.[0] != null)) parts.push(el('span', { textContent: `⚡ load ${st.load[0].toFixed(2)}` }));
  if (full && (st.memTotalMB)) parts.push(el('span', { textContent: `🧠 RAM ${Math.round((st.memUsedMB / st.memTotalMB) * 100)}%` }));
  if (full && (st.diskTotalKB)) parts.push(el('span', { textContent: `💽 disk ${Math.round((st.diskUsedKB / st.diskTotalKB) * 100)}%` }));
  if (full && (st.uptimeSec != null)) parts.push(el('span', { textContent: `⏱ up ${fmtUp(st.uptimeSec)}` }));
  box.replaceChildren(...parts);
  if (lvl === 'hot') box.append(el('div', { className: 'hotmsg', textContent: `⚠ Running at ${t.toFixed(0)}°C. Check the fan and airflow, or shut it down. It slows itself down at 80°C.` }));
  box.closest('.tile')?.classList.toggle('hot-card', lvl === 'hot');
  box.classList.remove('dim');
}
async function loadStats(hosts) {
  await Promise.all(hosts.filter((h) => h.hasSecret && h.os !== 'android' && h.os !== 'windows').map(async (h) => {
    const box = document.getElementById('stat-' + h.id);
    if (!box) return;
    try { renderStat(box, await api(`/api/hosts/${h.id}/stats`)); }
    catch (e) { box.replaceChildren(); }
  }));
}
$('#refreshStats').addEventListener('click', () => { loadStats(hosts); loadStatus(); loadAppLock(shownHosts); });
setInterval(() => { if (!document.hidden && $('#home').classList.contains('active') && !$('#app').classList.contains('hidden')) { loadStats(hosts); loadStatus(); loadAppLock(shownHosts); } }, 30000);

// ---- Pi details: auto info, drives, your own names + notes ----
const fmtBytes = (b) => b == null ? '?' : b >= 1e12 ? (b / 1e12).toFixed(1).replace(/\.0$/, '') + ' TB' : b >= 1e9 ? Math.round(b / 1e9) + ' GB' : Math.round(b / 1e6) + ' MB';
const tranLabel = (d) => ({ usb: 'USB', nvme: 'NVMe', sd: 'SD card', sata: 'SATA', mmc: 'SD card' }[d.tran] || 'Drive');
const driveUse = (d) => { // used / total across mounted partitions
  let u = 0, t = 0; for (const p of d.parts) if (p.mount && p.total) { u += p.used; t += p.total; }
  return t ? { used: u, total: t, pct: Math.round((u / t) * 100) } : null;
};
const driveTitle = (h, d) => h.driveNames?.[d.key] || (d.isBoot ? 'Boot drive' : (d.parts.find((p) => p.label)?.label || d.model || d.device));
const detailCache = {};
const DEVICE_TYPES = ['Pi 5', 'Pi 4', 'Pi 3', 'Pi Zero 2 W', 'PC', 'Laptop', 'Phone', 'Tablet', 'TV box'];
const typeGuess = {};
function devParts(h, autoType, autoOs) {
  const type = h.deviceType || autoType || h.autoType || typeGuess[h.id] || '';
  const os = h.os === 'android' ? 'Android' : h.os === 'windows' ? 'Windows' : (autoOs || h.autoOs || 'Linux');
  return { type, os };
}
const osClass = (os) => /pi os/i.test(os) ? 'pios' : /android/i.test(os) ? 'android' : /windows/i.test(os) ? 'windows' : 'linux';
// What a card needs so SSH actually answers, once Tailscale says the device is reachable but
// nothing picks up on the SSH port. Tailored per OS, with a copyable one-liner for the actual fix.
function showSshFix(h) {
  const port = h.sshPort || 22;
  const androidCmd = 'curl -fsSL ' + INSTALL_BASE + '/pihub-android.sh | bash';
  const winCmd = 'Set-Service sshd -StartupType Automatic; Start-Service sshd';
  const linuxCmd = 'sudo systemctl enable --now ssh';
  let msg, cmd;
  if (h.os === 'android') {
    cmd = androidCmd;
    msg = `${h.name} isn't answering on port ${port}. Fixes, fastest first — do these standing at the device:\n\n` +
      `1) One tap, no typing: install the "Fix SSH" app below once (needs root) — after that, open it and tap "Fix SSH Now" any time this happens. Or set up the Fix SSH home-screen shortcut instead if you'd rather not install a whole app.\n\n` +
      `2) No extra app: open Termux on the device itself and type:\n   sshd\n\n` +
      `3) So this stops happening again: in Termux, run the setup command below — it restarts SSH and reinstalls the autostart script, safe to run again. Then do two things outside Termux, in Android's own Settings: open Settings > Apps > Termux > Battery and set it to Unrestricted (Android killing Termux in the background is the #1 cause of this), and if you haven't already, install the "Termux:Boot" app and open it once — without it, SSH never restarts after a reboot.`;
  } else if (h.os === 'windows') {
    cmd = winCmd;
    msg = `${h.name} isn't answering on port ${port}. On that PC, open PowerShell as Administrator and run the command below — it turns on OpenSSH Server and sets it to start automatically from now on.\n\n` +
      `If it says the service doesn't exist, install it first: Settings > Apps > Optional features > Add a feature > OpenSSH Server, then run the command.`;
  } else {
    cmd = linuxCmd;
    msg = `${h.name} isn't answering on port ${port}. On that box, run the command below — it turns SSH on now and sets it to start automatically on every boot from now on.\n\n` +
      `On a Raspberry Pi you can do the same thing from the desktop instead: Preferences > Raspberry Pi Configuration > Interfaces > SSH > Enable.`;
  }
  const p = ask(`Fix SSH on ${h.name}`, [], 'Close', msg);
  const copyBtn = el('button', { type: 'button', textContent: '📋 Copy the fix command' });
  copyBtn.onclick = async () => {
    try { await navigator.clipboard.writeText(cmd); copyBtn.textContent = '✅ Copied'; setTimeout(() => { copyBtn.textContent = '📋 Copy the fix command'; }, 1500); }
    catch { alert('Could not copy automatically — select it by hand:\n\n' + cmd); }
  };
  const extras = h.os === 'android' ? [
    el('a', { className: 'dl', href: '/install/PiHub-FixSSH.apk', download: 'PiHub-FixSSH.apk', textContent: '⬇ Fix SSH app (one-tap, needs root)' }),
    el('a', { className: 'dl', href: '/install/pihub-fix-ssh-widget.sh', download: 'pihub-fix-ssh-widget.sh', textContent: '⬇ Fix SSH home-screen shortcut script' }),
  ] : [];
  $('#dlgForm').insertBefore(el('div', { className: 'auditbox' }, copyBtn, el('div', { className: 'dim', style: 'font-family:monospace;font-size:12px;margin-top:6px;word-break:break-all', textContent: cmd }), ...(extras.length ? [el('div', { className: 'dls', style: 'margin-top:8px' }, ...extras)] : [])), $('#dlgForm .btns'));
  if (h.os === 'android') $('#dlgForm').insertBefore(copyBox(FIX_SSH_WIDGET_SCRIPT, '📋 Copy the shortcut script instead'), $('#dlgForm .btns'));
  return p;
}
function devBadgeEls(h, autoType, autoOs) {
  const { type, os } = devParts(h, autoType, autoOs);
  return [
    ...(type ? [el('span', { className: 'dchip dtype', textContent: type })] : []),
    ...(os ? [el('span', { className: 'dchip dos ' + osClass(os), textContent: os })] : []),
  ];
}
function paintBadge(h, auto) {
  const b = document.getElementById('ty-' + h.id); if (!b) return;
  const m = (auto?.model || '').replace(/\0/g, ''), r = /Raspberry Pi\s+(Zero(?:\s*2)?(?:\s*W)?|\d+[A-Za-z]*)/i.exec(m);
  const at = r ? 'Pi ' + r[1].replace(/\s+/g, ' ').trim() : '';
  const ao = /raspberry|raspbian/i.test(auto?.osName || '') ? 'Pi OS' : (auto?.osName || '');
  b.replaceChildren(...devBadgeEls(h, at, ao));
}
// model + OS of each Pi that has a saved password (cached on the Pi after the first time)
async function loadBadges(hs) {
  await Promise.all(hs.filter((h) => h.hasSecret && h.os !== 'android' && h.os !== 'windows').map(async (h) => {
    try { paintBadge(h, (await api(`/api/hosts/${h.id}/details`)).auto); } catch {}
  }));
}
async function loadDetailLines(hs) {
  await Promise.all(hs.map(async (h) => {
    const box = document.getElementById('drv-' + h.id);
    if (!box) return;
    try {
      const r = await api(`/api/hosts/${h.id}/details`);
      detailCache[h.id] = r;
      paintBadge(h, r.auto);
      const ext = (r.auto?.drives || []).filter((d) => !d.isBoot);
      box.replaceChildren(...ext.map((d) => { const u = driveUse(d); return el('span', { className: 'chip-btn', role: 'button', tabIndex: 0, onclick: () => showDrive(h, d), textContent: `💾 ${driveTitle({ ...h, driveNames: r.meta.driveNames }, d)} · ${fmtBytes(d.size)}${u ? ` · ${u.pct}% full` : ''}` }); }));
    } catch { box.replaceChildren(); }
  }));
}
async function showDetails(h) {
  const dlg = $('#dlg'), form = $('#dlgForm');
  form.replaceChildren(el('h2', { textContent: h.name }), el('small', { textContent: 'Loading details…', style: 'color:var(--dim)' }));
  if (!dlg.open) dlg.showModal();
  let r;
  try { r = await api(`/api/hosts/${h.id}/details`); } catch (e) { r = { auto: null, meta: { location: h.location || '', notes: h.notes || '', driveNames: h.driveNames || {} }, reason: e.message }; }
  detailCache[h.id] = r;
  const a = r.auto, kids = [el('h2', { className: 'htitle' }, hostIconEl(h), h.name, el('button', { type: 'button', className: 'linkbtn', textContent: '🎨 Change icon', onclick: () => pickIcon(h) }))];
  const liveBox = el('div', { className: 'stat' });
  if (r.auto) { kids.push(liveBox); api(`/api/hosts/${h.id}/stats`).then((st) => renderStat(liveBox, st, true)).catch(() => {}); }
  const row = (k, v) => v ? el('div', { className: 'kv' }, el('span', { textContent: k }), el('b', { textContent: v })) : null;
  if (a) {
    kids.push(el('div', { className: 'kvs' }, ...[
      row('Model', a.model), row('Operating system', a.osName && a.osName !== (a.os || '').split(' (')[0] ? `${a.osName} · ${a.os}` : a.os), row('OS image', a.osImage), row('Kernel', a.kernel),
      row('Processor', [a.cores && a.cores + ' cores', a.cpu].filter(Boolean).join(' · ')),
      row('Memory', a.memTotalMB ? fmtBytes(a.memTotalMB * 1e6).replace(' GB', ' GB') : null),
      row('Hostname', a.hostname), row('Addresses', a.ips.join('  ')), row('Tailscale', a.tailscaleIp),
    ].filter(Boolean)));
  } else kids.push(el('small', { textContent: r.reason || 'No automatic details for this device.', style: 'color:var(--dim)' }));
  const driveInputs = {};
  if (a?.drives?.length) {
    kids.push(el('h3', { textContent: '💾 Drives', style: 'margin:6px 0 0;font-size:15px' }));
    for (const d of a.drives) {
      const u = driveUse(d);
      const input = el('input', { type: 'text', value: r.meta.driveNames?.[d.key] || '', placeholder: d.isBoot ? 'Boot drive' : 'Name this drive, e.g. Backup SSD' });
      driveInputs[d.key] = input;
      kids.push(el('div', { className: 'drive' },
        el('button', { type: 'button', className: 'drive-open', textContent: 'Open ›', onclick: () => showDrive(h, d) }),
        el('label', { textContent: `${d.isBoot ? 'Boot' : 'External'} · ${tranLabel(d)} · ${fmtBytes(d.size)}${d.model ? ' · ' + d.model : ''}` }, input),
        el('small', { textContent: [d.device, d.serial && 'serial ' + d.serial, u && `${fmtBytes(u.used)} used of ${fmtBytes(u.total)} (${u.pct}%)`].filter(Boolean).join('  ·  ') }),
        ...d.parts.map((p) => el('small', { className: 'part', textContent: `${p.label || p.name} · ${p.fstype || 'no filesystem'} · ${fmtBytes(p.size)}${p.mount ? ` · mounted at ${p.mount}` : ' · not mounted'}` })),
      ));
    }
  }
  const loc = el('input', { type: 'text', value: r.meta.location || '', placeholder: 'e.g. Downstairs, next to the router' });
  const notes = el('textarea', { rows: 4, value: r.meta.notes || '', placeholder: 'Anything you want to remember about this Pi' });
  kids.push(el('label', { textContent: '📍 Location' }, loc), el('label', { textContent: '📝 Notes' }, notes));
  const save = el('button', { className: 'primary', type: 'submit', textContent: '💾 Save' });
  const close = el('button', { type: 'button', textContent: '✕ Close', onclick: () => dlg.close() });
  kids.push(el('div', { className: 'btns' }, save, close));
  form.replaceChildren(...kids);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const driveNames = Object.fromEntries(Object.entries(driveInputs).map(([k, i]) => [k, i.value]).filter(([, v]) => v.trim()));
    try { await api(`/api/hosts/${h.id}/meta`, { method: 'POST', body: { location: loc.value, notes: notes.value, driveNames, driveNotes: r.meta.driveNotes || {} } }); dlg.close(); refresh(); }
    catch (err) { alert('Not saved: ' + err.message); }
  };
}

async function showDrive(h, d) {
  const dlg = $('#dlg'), form = $('#dlgForm');
  const r = detailCache[h.id] || { meta: { location: '', notes: '', driveNames: {}, driveNotes: {} } };
  const meta = r.meta;
  const u = driveUse(d);
  const row = (k, v) => v ? el('div', { className: 'kv' }, el('span', { textContent: k }), el('b', { textContent: v })) : null;
  const bar = (pct) => el('div', { className: 'bar' }, el('i', { style: `width:${Math.min(100, pct)}%`, className: pct >= 90 ? 'full' : pct >= 75 ? 'warm' : '' }));
  const nameIn = el('input', { type: 'text', value: meta.driveNames?.[d.key] || '', placeholder: d.isBoot ? 'Boot drive' : 'e.g. Backup SSD' });
  const noteIn = el('textarea', { rows: 4, value: meta.driveNotes?.[d.key] || '', placeholder: 'What is on this drive, when you bought it, how it is used…' });
  const kids = [
    el('small', { textContent: h.name, style: 'color:var(--dim)' }),
    el('h2', { textContent: driveTitle({ ...h, driveNames: meta.driveNames }, d), style: 'color:var(--fg);font-size:20px' }),
    el('div', { className: 'kvs' }, ...[
      row('Role', d.isBoot ? 'Boot drive (the Pi starts from this)' : 'External / extra drive'),
      row('Type', tranLabel(d) + (d.removable ? ' · removable' : '')),
      row('Model', d.model), row('Serial', d.serial), row('Device', d.device),
      row('Capacity', fmtBytes(d.size)),
      u ? row('Used', `${fmtBytes(u.used)} of ${fmtBytes(u.total)} (${u.pct}%)  ·  ${fmtBytes(u.total - u.used)} free`) : row('Used', 'Not mounted, so usage is unknown'),
    ].filter(Boolean)),
  ];
  if (u) kids.push(bar(u.pct));
  kids.push(el('h3', { textContent: d.parts.length > 1 ? 'Partitions' : 'Partition', style: 'margin:6px 0 0;font-size:15px' }));
  for (const p of d.parts) {
    const pct = p.total ? Math.round((p.used / p.total) * 100) : null;
    kids.push(el('div', { className: 'drive' },
      el('b', { textContent: p.label || p.name }),
      el('small', { textContent: [p.name, p.fstype || 'no filesystem', fmtBytes(p.size), p.mount ? `mounted at ${p.mount}` : 'not mounted'].join('  ·  ') }),
      ...(pct != null ? [bar(pct), el('small', { textContent: `${fmtBytes(p.used)} used of ${fmtBytes(p.total)} (${pct}%)` })] : []),
      ...(p.mount ? [el('button', { type: 'button', textContent: '📁 Browse files here', onclick: () => { dlg.close(); openFiles(h, p.mount); } })] : []),
    ));
  }
  kids.push(el('label', { textContent: '🏷 Your name for this drive' }, nameIn), el('label', { textContent: '📝 Notes about this drive' }, noteIn));
  const save = el('button', { className: 'primary', type: 'submit', textContent: 'Save' });
  kids.push(el('div', { className: 'btns' }, save,
    el('button', { type: 'button', textContent: '‹ All details', onclick: () => showDetails(h) }),
    el('button', { type: 'button', textContent: 'Close', onclick: () => dlg.close() })));
  form.replaceChildren(...kids);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const names = { ...(meta.driveNames || {}) }, notes = { ...(meta.driveNotes || {}) };
    if (nameIn.value.trim()) names[d.key] = nameIn.value.trim(); else delete names[d.key];
    if (noteIn.value.trim()) notes[d.key] = noteIn.value.trim(); else delete notes[d.key];
    try {
      const m = await api(`/api/hosts/${h.id}/meta`, { method: 'POST', body: { location: meta.location, notes: meta.notes, driveNames: names, driveNotes: notes } });
      detailCache[h.id] = { ...r, meta: m }; dlg.close(); refresh();
    } catch (err) { alert('Not saved: ' + err.message); }
  };
  if (!dlg.open) dlg.showModal();
}

// ---- Locate: network + rough geolocation, looked up on demand over SSH ----
const agoMs = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m < 120 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; };
async function showLocate(h) {
  const dlg = $('#dlg'), form = $('#dlgForm');
  form.replaceChildren(el('h2', { textContent: '📍 ' + h.name }), el('small', { textContent: 'Looking…', style: 'color:var(--dim)' }));
  if (!dlg.open) dlg.showModal();
  let r, err;
  try { r = await api(`/api/hosts/${h.id}/locate`); } catch (e) { err = e.message; }
  const row = (k, v) => v ? el('div', { className: 'kv' }, el('span', { textContent: k }), el('b', { textContent: v })) : null;
  const kids = [el('h2', { textContent: '📍 ' + h.name })];
  if (err) {
    kids.push(el('small', { textContent: err, style: 'color:var(--dim)' }));
  } else {
    const where = [r.city, r.region, r.country].filter(Boolean).join(', ');
    // Lead with the best address we have: one you typed in yourself (free, exact, no API needed)
    // beats a Wi-Fi-based fix, which beats just the city-level guess from the IP address.
    if (r.source === 'saved') {
      kids.push(el('div', { className: 'kv' }, el('span', { textContent: 'Address' }), el('b', { textContent: r.address })));
      if (r.addressMoved) {
        kids.push(el('small', { textContent: '⚠️ ' + r.geoNote, style: 'color:var(--warn,#c66)' }));
        kids.push(el('div', { className: 'btns' }, el('button', { type: 'button', textContent: '✓ Still here, stop warning me', onclick: async () => { try { await api(`/api/hosts/${h.id}/confirm-address`, { method: 'POST' }); } catch (e) { alert(e.message); } showLocate(h); } })));
      } else {
        kids.push(el('small', { textContent: 'Typed in on Edit — not looked up automatically, so it only changes when you change it.', style: 'color:var(--dim)' }));
      }
    } else if (r.source === 'wifi') {
      kids.push(el('div', { className: 'kv' }, el('span', { textContent: 'Address' }), el('b', { textContent: r.address || where || 'Unknown' })));
      if (r.accuracyM != null) kids.push(el('small', { textContent: `Accurate to about ${r.accuracyM < 1000 ? Math.round(r.accuracyM) + ' m' : (r.accuracyM / 1000).toFixed(1) + ' km'}, from ${r.wifiApCount} nearby Wi-Fi network${r.wifiApCount === 1 ? '' : 's'}.`, style: 'color:var(--dim)' }));
    } else if (where) {
      kids.push(el('div', { className: 'kv' }, el('span', { textContent: 'Approximate location' }), el('b', { textContent: where })));
    }
    kids.push(el('div', { className: 'kvs' }, ...[
      row('Hostname', r.hostname),
      row('Connection', r.connection === 'wifi' ? `Wi-Fi${r.ssid ? ' · ' + r.ssid : ''}` : r.connection === 'ethernet' ? 'Ethernet' : null),
      row('Local address', r.localIp), row('Public address', r.publicIp),
      row('Internet provider', r.isp), row('Looked up', agoMs(r.at)),
    ].filter(Boolean)));
    if (!where && !r.publicIp && r.source !== 'saved') kids.push(el('small', { textContent: "Reached the device, but it couldn't be geolocated right now (no internet from the device, or ipwho.is is unreachable).", style: 'color:var(--dim)' }));
    else if (r.source === 'ip' || !r.source) kids.push(el('small', { textContent: "City-level only — this comes from the device's internet address, not GPS, and is often well off from the actual address. It will be worse still behind a VPN, carrier NAT or mobile hotspot. For the real address, add it once under Edit on this card — free, no account needed.", style: 'color:var(--dim)' }));
    if (r.geoNote && r.source !== 'saved') kids.push(el('small', { textContent: r.geoNote, style: 'color:var(--dim)' }));
    if (r.lat != null && r.lon != null) kids.push(el('div', { className: 'btns' }, el('button', { type: 'button', textContent: '🗺 Open in Maps', onclick: () => window.open(`https://www.google.com/maps?q=${r.lat},${r.lon}`, '_blank', 'noopener') })));
  }
  kids.push(el('div', { className: 'btns' }, el('button', { type: 'button', textContent: '↻ Look again', onclick: () => showLocate(h) }), el('button', { type: 'button', textContent: 'Close', onclick: () => dlg.close() })));
  form.replaceChildren(...kids);
}

// ---- device icons: pick a ready-made one or upload your own picture ----
const defaultEmoji = (h) => (h.os === 'android' ? '🤖' : h.os === 'windows' ? '🪟' : '🍓');
const ICON_SETS = [
  ['Computers', ['🍓', '🥧', '🖥', '💻', '🖧', '🗄', '🧠', '💾', '📡', '🔌', '🔋', '🛰']],
  ['Devices', ['🤖', '🪟', '🐧', '📱', '📺', '🎮', '🕹', '📷', '🎵', '🔊', '🖨', '⌚']],
  ['Places', ['🏠', '🏢', '🏭', '🔧', '🛠', '🔒', '🔑', '🚪', '🏫', '⛺', '🌲', '🚗']],
  ['Fun', ['🦊', '🐱', '🐶', '🦉', '🐙', '🦄', '🐢', '🐝', '🌈', '⭐', '🔥', '❄️', '🚀', '⚡', '🍕', '☕', '🎯', '👑', '💎', '🧪']],
];
function hostIconEl(h, onclick) {
  const ic = h.icon;
  const box = el('span', { className: 'hicon', title: onclick ? 'Change icon' : '', role: onclick ? 'button' : undefined });
  if (ic?.kind === 'image') box.append(el('img', { src: ic.value, alt: '' }));
  else box.textContent = ic?.kind === 'emoji' ? ic.value : defaultEmoji(h);
  if (onclick) box.onclick = onclick;
  return box;
}
function fileToIcon(file) { // centre-crop to a 96x96 square, keep it tiny
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = 96;
      const side = Math.min(img.width, img.height);
      c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 96, 96);
      URL.revokeObjectURL(url);
      let out = c.toDataURL('image/png');
      if (out.length > 40000) out = c.toDataURL('image/jpeg', 0.85);
      out.length > 46000 ? reject(new Error('That picture is too detailed. Try a simpler one.')) : resolve(out);
    };
    img.onerror = () => reject(new Error('Could not read that picture'));
    img.src = url;
  });
}
async function pickIcon(h) {
  const dlg = $('#dlg'), form = $('#dlgForm');
  const set = async (body) => {
    try { await api(`/api/hosts/${h.id}/icon`, { method: 'POST', body }); dlg.close(); refresh(); }
    catch (e) { alert('Not saved: ' + e.message); }
  };
  const file = el('input', { type: 'file', accept: 'image/*', className: 'hidden' });
  file.onchange = async () => {
    if (!file.files[0]) return;
    try { await set({ kind: 'image', value: await fileToIcon(file.files[0]) }); } catch (e) { alert(e.message); }
  };
  const kids = [el('h2', { textContent: `Icon for ${h.name}`, style: 'color:var(--fg)' }),
    el('div', { className: 'iconprev' }, hostIconEl(h), el('small', { textContent: 'Pick one below, or use your own picture.', style: 'color:var(--dim)' }))];
  for (const [title, list] of ICON_SETS) {
    kids.push(el('small', { textContent: title, style: 'color:var(--dim);margin-top:4px' }),
      el('div', { className: 'iconpick' }, ...list.map((e) => el('button', { type: 'button', textContent: e, onclick: () => set({ kind: 'emoji', value: e }) }))));
  }
  kids.push(file, el('div', { className: 'btns' },
    el('button', { type: 'button', className: 'primary', textContent: '🖼 Upload my own picture', onclick: () => file.click() }),
    el('button', { type: 'button', textContent: '↺ Reset', onclick: () => set({ kind: 'default' }) }),
    el('button', { type: 'button', textContent: '✕ Close', onclick: () => dlg.close() })));
  form.replaceChildren(...kids); form.onsubmit = (e) => e.preventDefault();
  if (!dlg.open) dlg.showModal();
}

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
  hosts = hs; services = ss; lockdownIds = st.lockdown || []; lastLockImage = st.lockImage || ''; lastBadgeImage = st.badgeImage || ''; pinSet = !!st.pinSet; if (pinSet && localStorage.getItem('pihub.locked') === '1' && !isLocked()) lockNow(); displayName = st.displayName || ''; tsKeySet = !!st.tsKeySet; tsOauthSet = !!st.tsOauthSet; tsTag = st.tsTag || 'tag:pihub'; googleKeySet = !!st.googleKeySet; gmailUser = st.gmailUser || ''; gmailAppPasswordSet = !!st.gmailAppPasswordSet; detectedLan = st.lanAddr || ''; greet();
  const hl = $('#hostList'); hl.replaceChildren();
  shownHosts = hosts.filter((h) => !h.hidden);
  for (const h of shownHosts) {
    hl.append(el('div', {
      className: 'tile' + (h.collapsed !== false ? ' collapsed' : ''),
      // Clicking anywhere on a closed card opens it -- except the controls that already do
      // their own thing (icon picker, drag grip, move arrows; the chevron also toggles on its own).
      onclick: (e) => {
        const tile = e.currentTarget;
        if (!tile.classList.contains('collapsed')) return;
        if (e.target.closest('.hicon,.grip,.arrow,.chev')) return;
        toggleCollapse(h, tile, false);
      },
    },
      el('b', { className: 'htitle' },
        el('span', { className: 'chev', title: 'Collapse or expand this card', textContent: h.collapsed !== false ? '▸' : '▾', onclick: (e) => toggleCollapse(h, e.currentTarget.closest('.tile')) }),
        hostIconEl(h, () => pickIcon(h)),
        el('span', { className: 'hname' + (h.name.length > 12 ? ' long' : ''), title: h.name, textContent: h.name }),
        el('span', { className: 'dot', id: 'dot-' + h.id, title: 'Checking…' }),
        el('span', { className: 'hctl' },
          el('span', { className: 'grip owner-only', title: 'Drag to reorder', textContent: '⠿' }),
          // Up/down arrows do the same reordering as the drag grip, one step at a time -- for
          // when drag-and-drop doesn't work (the Android app's WebView doesn't support it).
          el('span', { className: 'arrow owner-only' + (shownHosts.indexOf(h) === 0 ? ' disabled' : ''), title: 'Move up', textContent: '▲', onclick: () => moveHost(h, -1) }),
          el('span', { className: 'arrow owner-only' + (shownHosts.indexOf(h) === shownHosts.length - 1 ? ' disabled' : ''), title: 'Move down', textContent: '▼', onclick: () => moveHost(h, 1) }))),
      el('small', { textContent: `${h.username ? h.username + '@' : ''}${h.host}  (ssh ${h.sshPort}${h.os === 'android' ? ', Android' : h.os === 'windows' ? ', Windows' : ', vnc ' + h.vncPort})` }),
      ...(h.location ? [el('small', { textContent: '📍 ' + h.location })] : []),
      el('small', { className: 'devtype', id: 'ty-' + h.id }, ...devBadgeEls(h)),
      el('small', { className: 'tsline', id: 'ts-' + h.id }),
      el('div', { className: 'stat dim', id: 'stat-' + h.id, textContent: '' }),
      noteBox(h),
      el('div', { className: 'btns' },
        el('button', { textContent: '💻 Terminal', onclick: () => openTerminal(h) }),
        el('button', { textContent: '📁 Files', onclick: () => openFiles(h) }),
        el('button', { textContent: '🖥 Desktop', onclick: () => openDesktop(h) }),
        el('button', { textContent: 'ℹ️ Details', onclick: () => showDetails(h) }),
        ...(h.os !== 'android' && h.os !== 'windows' ? [el('button', { textContent: '📍 Locate', title: 'Where this Pi is right now (network + rough geolocation)', onclick: () => showLocate(h) })] : []),
        el('button', { textContent: '⟳ Restart', title: 'Restart this device', onclick: () => powerHost(h, 'restart') }),
        el('button', { textContent: '⏻ Shut down', title: 'Shut this device down (needs physical power, or a smart plug, to turn it back on)', onclick: () => powerHost(h, 'shutdown') }),
        ...(h.authType === 'key' ? [] : [el('button', { className: 'owner-only', textContent: '🔑 Password', title: 'Set or change the password for this card only', onclick: () => setPassword(h) })]),
        ...(h.authType === 'password' && h.hasSecret ? [el('button', { className: 'owner-only', textContent: '👁 View password', title: 'Show the password currently saved for this card', onclick: () => viewPassword(h) })] : []),
        ...(h.os !== 'android' && h.hasSecret ? [el('button', { className: 'owner-only', textContent: '🔁 Reset login', title: 'Change the sign-in password on the device itself (over the connection Pi Hub already has), then save the new one here too', onclick: () => resetLogin(h) })] : []),
        ...(h.theftWatch === false ? [] : [el('button', { textContent: h.locked ? '🔓 Unlock' : '🔒 Lock', title: h.locked ? 'Unlock this card with your PIN code' : 'Lock this card with your PIN code', onclick: () => (h.locked ? unlockCard(h) : lockCard(h)) })]),
        ...(h.os === 'android' ? [el('button', { className: 'applock', title: h.badgeOn ? 'Stop showing the cover picture' : 'Show a picture over the top-right corner while you work', onclick: () => toggleBadge(h) }, ...badgeKids(h))] : []),
        ...(h.os === 'android' ? [el('button', { id: 'apl-' + h.id, className: 'applock ' + appLockClass(h), title: appLockTitle(h), onclick: () => protectApp(h) }, ...appLockKids(h))] : []),
        el('button', { className: 'owner-only', textContent: '✏️ Edit', onclick: () => editHost(h) }),
        el('button', { className: 'owner-only', textContent: '🙈 Hide', title: 'Hide this card (bring it back later from "Hidden devices" below the device list)', onclick: async () => { if (!confirm(`Hide "${h.name}"? You can bring it back from "Hidden devices" below the device list.`)) return; try { await api(`/api/hosts/${h.id}/view`, { method: 'POST', body: { hidden: true } }); refresh(); } catch (e) { alert(e.message); } } }),
      )));
  }
  const sl = $('#serviceList'); sl.replaceChildren();
  if (!services.length) sl.append(el('small', { textContent: 'No services yet. Add links to apps you host on the Pi.', style: 'color:var(--dim)' }));
  for (const s of services) {
    sl.append(el('div', { className: 'tile' },
      el('b', { textContent: s.name }), el('small', { textContent: s.url }),
      el('div', { className: 'btns' },
        el('button', { textContent: '🔗 Open', onclick: () => window.open(s.url, '_blank', 'noopener') }),
        el('button', { textContent: '🗑 Remove', onclick: async () => { await api(`/api/services/${s.id}`, { method: 'DELETE' }); refresh(); } }),
      )));
  }
  shownHosts.forEach((h, i) => { if (hl.children[i]) hl.children[i].dataset.id = h.id; });
  enableReorder(hl);
  syncCollapseAllLabel();
  renderHidden();
  paintMarks();
  if (myIp === null) loadWhoami();
  loadBadges(hosts);
  loadStats(hosts);
  loadStatus();
  loadAppLock(shownHosts);
}

let shownHosts = [];
async function toggleCollapse(h, tile, force) {
  const c = force ?? !tile.classList.contains('collapsed');
  tile.classList.toggle('collapsed', c);
  const chev = tile.querySelector('.chev'); if (chev) chev.textContent = c ? '▸' : '▾';
  h.collapsed = c;
  try { await api(`/api/hosts/${h.id}/view`, { method: 'POST', body: { collapsed: c } }); } catch {}
}
$('#collapseAll').onclick = async () => {
  const tiles = [...$('#hostList').children].filter((t) => t.classList.contains('tile'));
  const collapse = tiles.some((t) => !t.classList.contains('collapsed'));
  await Promise.all(tiles.map((t, i) => toggleCollapse(shownHosts[i], t, collapse)));
  $('#collapseAll').textContent = collapse ? '⇕ Expand all' : '⇕ Collapse all';
};
// Keep the bulk button's label matching what a click would actually do, since cards now
// default to collapsed (new hosts, or any host never explicitly expanded) rather than
// remembering a per-host expanded state as the default.
function syncCollapseAllLabel() {
  const tiles = [...$('#hostList').children].filter((t) => t.classList.contains('tile'));
  if (!tiles.length) return;
  const anyExpanded = tiles.some((t) => !t.classList.contains('collapsed'));
  $('#collapseAll').textContent = anyExpanded ? '⇕ Collapse all' : '⇕ Expand all';
}
function renderHidden() {
  const box = $('#hiddenHosts'); box.replaceChildren();
  const hid = hosts.filter((h) => h.hidden);
  if (!hid.length) return;
  box.append(el('details', { className: 'hiddenhosts' },
    el('summary', { textContent: `Hidden devices (${hid.length})` }),
    ...hid.map((h) => el('div', { className: 'hrow' }, el('span', { textContent: h.name }),
      el('button', { textContent: 'Show again', onclick: async () => { try { await api(`/api/hosts/${h.id}/view`, { method: 'POST', body: { hidden: false } }); refresh(); } catch (e) { alert(e.message); } } })))));
}
const ago_ = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return isNaN(m) ? '' : m < 2 ? 'just now' : m < 120 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; };
// green dot = online, red = offline (Tailscale's own view of the device; a network check for devices outside Tailscale)
async function loadStatus() {
  let st = {};
  try { st = await api('/api/hosts/status'); } catch { return; }
  for (const h of hosts) {
    const dot = document.getElementById('dot-' + h.id);
    const s = st[h.id]; if (!dot || !s) continue;
    if (s.guess && typeGuess[h.id] !== s.guess) { typeGuess[h.id] = s.guess; const tb = document.getElementById('ty-' + h.id); if (tb && !h.deviceType && !h.autoType) tb.replaceChildren(...devBadgeEls(h)); }
    dot.className = 'dot ' + (s.online ? 'on' : 'off');
    dot.title = s.online ? 'Online' : 'Offline';
    const ts = document.getElementById('ts-' + h.id);
    if (ts) {
      const ago = s.lastSeen ? ago_(s.lastSeen) : '';
      const t = s.ts === 'running' ? 'Tailscale running ✓'
        : s.ts === 'offline' ? `Tailscale off, or device off${ago ? ' · seen ' + ago : ''}`
        : 'Not on your tailnet';
      const sshDown = s.online && s.portUp === false;
      // Each piece sets its own color now (online/offline, the Tailscale note, the SSH warning) —
      // none of them inherit from the line as a whole, so one being a warning never dims or
      // recolors the other two.
      ts.replaceChildren(
        ...(s.gateway ? [el('span', { className: 'gwtag', textContent: '🏠 Runs Pi Hub' })] : []),
        el('b', { className: s.online ? 'on' : 'off', textContent: s.online ? 'Online' : 'Offline' }),
        el('span', { className: s.ts === 'running' ? 'on' : s.ts === 'offline' ? 'off' : 'dim', textContent: ' · ' + t }),
        ...(sshDown ? [el('br'), el('button', { type: 'button', className: 'sshhint', title: 'Tap for how to fix this', textContent: `⚠ SSH not answering on port ${h.sshPort || 22} — tap to fix`, onclick: () => showSshFix(h) })] : []));
      ts.className = 'tsline';
    }
  }
}

// Move a card one slot up (-1) or down (+1) via its ▲/▼ arrows -- the click-based alternative
// to the drag grip below, for places (the Android app's WebView) where drag-and-drop doesn't work.
async function moveHost(h, dir) {
  const ids = shownHosts.map((x) => x.id);
  const i = ids.indexOf(h.id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  hosts.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  try { await api('/api/hosts/order', { method: 'POST', body: { ids } }); } catch (err) { alert('Could not save the order: ' + err.message); }
  refresh();
}

// Drag a card by its ⠿ grip to reorder the hosts (mouse or touch); the new order is saved on the Pi.
// On touch, a brief hold is required before the drag actually starts: a finger just passing over
// the grip on its way to scrolling the list should scroll, not grab a card. Mouse starts dragging
// immediately, since there's no scroll gesture to conflict with.
function enableReorder(list) {
  const tiles = () => [...list.children].filter((t) => t.classList.contains('tile') && !t.classList.contains('placeholder'));
  tiles().forEach((t, i) => { t.dataset.hid = shownHosts[i]?.id || ''; });

  // FLIP (First-Last-Invert-Play): snapshot every tile's position, let `mutate` reorder the
  // DOM, then for every tile that moved, jump it back to where it was (via transform) and
  // transition to its new spot -- so the whole row glides into place instead of jump-cutting.
  const flip = (mutate) => {
    const before = new Map(tiles().map((t) => [t, t.getBoundingClientRect()]));
    mutate();
    for (const t of tiles()) {
      const b = before.get(t);
      if (!b) continue;
      const a = t.getBoundingClientRect();
      const dx = b.left - a.left, dy = b.top - a.top;
      if (!dx && !dy) continue;
      t.style.transition = 'none';
      t.style.transform = `translate(${dx}px,${dy}px)`;
      requestAnimationFrame(() => { t.style.transition = 'transform .16s ease'; t.style.transform = ''; });
    }
  };

  list.querySelectorAll('.grip').forEach((grip) => {
    grip.addEventListener('pointerdown', (e) => {
      const tile = grip.closest('.tile');
      const startX = e.clientX, startY = e.clientY;
      let active = e.pointerType === 'mouse';
      let timer = null;
      let placeholder = null;
      let offsetX = 0, offsetY = 0;

      // Lift the card out of the grid's own flow and have it follow the pointer directly
      // (position: fixed, updated every move), leaving a dashed placeholder in its place so
      // the rest of the grid keeps its layout -- this is what makes dragging feel "live"
      // instead of the card teleporting between slots.
      const lift = () => {
        const r = tile.getBoundingClientRect();
        offsetX = startX - r.left; offsetY = startY - r.top;
        placeholder = document.createElement('div');
        placeholder.className = 'tile placeholder';
        placeholder.style.height = r.height + 'px';
        tile.before(placeholder);
        Object.assign(tile.style, { position: 'fixed', zIndex: '50', width: r.width + 'px', left: r.left + 'px', top: r.top + 'px', pointerEvents: 'none' });
        tile.classList.add('dragging');
        grip.classList.add('active');
      };

      const move = (ev) => {
        if (!active) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 8) cleanup(); // a scroll/swipe, not a hold
          return;
        }
        ev.preventDefault();
        tile.style.left = (ev.clientX - offsetX) + 'px';
        tile.style.top = (ev.clientY - offsetY) + 'px';
        const under = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.tile');
        if (!under || under === tile || under === placeholder || under.parentElement !== list) return;
        flip(() => {
          const all = [...list.children];
          if (all.indexOf(placeholder) < all.indexOf(under)) under.after(placeholder); else under.before(placeholder);
        });
      };
      const activate = () => { active = true; lift(); };
      const done = async () => {
        clearTimeout(timer);
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', done);
        document.removeEventListener('pointercancel', done);
        grip.classList.remove('active');
        if (!active) return;
        tile.classList.remove('dragging');
        Object.assign(tile.style, { position: '', zIndex: '', width: '', left: '', top: '', pointerEvents: '' });
        if (placeholder) placeholder.replaceWith(tile);
        const ids = tiles().map((t) => t.dataset.hid).filter(Boolean);
        hosts.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
        try { await api('/api/hosts/order', { method: 'POST', body: { ids } }); } catch (err) { alert('Could not save the order: ' + err.message); }
      };
      const cleanup = () => { clearTimeout(timer); document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', done); document.removeEventListener('pointercancel', done); grip.classList.remove('active'); };
      if (active) { e.preventDefault(); lift(); } else { timer = setTimeout(activate, 200); }
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', done);
      document.addEventListener('pointercancel', done);
    });
  });
}

// Change (or remove) the saved password for one card, without opening the full Edit form.
// Stays on this same dialog the whole time -- including while the test/save call is in
// flight -- and shows the result as a colored line right here, instead of closing back to
// the home list and popping a second dialog (which used to flash the home screen in between).
function setPassword(h) {
  const dlg = $('#dlg'), form = $('#dlgForm');
  dlg.oncancel = null;
  const uInput = el('input', { type: 'text', value: h.username || '', autocomplete: 'off' });
  uInput.setAttribute('data-lpignore', 'true'); uInput.setAttribute('data-1p-ignore', 'true');
  const pInput = el('input', { type: 'password', autocomplete: 'new-password' });
  pInput.setAttribute('data-lpignore', 'true'); pInput.setAttribute('data-1p-ignore', 'true');
  const modeSelect = el('select', {}, [
    ['save', 'Save this password (encrypted on the Pi)'],
    ['ask', 'Do not save it: ask me every time'],
    ['test', 'Just test this password once, save nothing'],
  ].map(([v, l]) => el('option', { value: v, textContent: l })));
  const status = el('p', { style: 'margin:0;min-height:1.4em;font-weight:600' });
  const cancel = el('button', { type: 'button', textContent: 'Cancel', onclick: () => dlg.close() });
  const ok = el('button', { className: 'primary', type: 'submit', textContent: 'Apply' });
  const setBusy = (busy) => { for (const i of [uInput, pInput, modeSelect, ok, cancel]) i.disabled = busy; };
  form.replaceChildren(
    el('h2', { textContent: `Password for ${h.name}` }),
    el('p', { textContent: h.hasSecret ? 'A password is saved for this card now. This replaces it, or removes it.' : 'No password is saved for this card yet.', style: 'white-space:pre-line;margin:0;line-height:1.5' }),
    el('label', { textContent: 'Username' }, uInput),
    el('label', { textContent: h.hasSecret ? 'New password (replaces the saved one)' : 'Password' }, revealable(pInput)),
    el('label', { textContent: 'What to do' }, modeSelect),
    status,
    el('div', { className: 'btns' }, ok, cancel),
    ...(h.os === 'windows' || h.os === 'pi' ? [el('p', { className: 'dim', style: 'font-size:12px;margin:2px 0 0' },
      "Don't know any working password at all? ",
      h.os === 'windows'
        ? el('a', { className: 'dl', href: '/install/PiHub-FixLogin.exe', download: '', textContent: 'PiHub-FixLogin.exe' })
        : el('a', { className: 'dl', href: '/install/pihub-fixlogin.sh', download: 'pihub-fixlogin.sh', textContent: 'pihub-fixlogin.sh' }),
      ' runs on the device itself (you need to be signed in there as an admin) to set a brand new one and save it here automatically.')] : []),
  );
  setTimeout(() => uInput.focus(), 50);
  form.onsubmit = async (e) => {
    e.preventDefault();
    setBusy(true);
    status.style.color = 'var(--dim)';
    status.textContent = modeSelect.value === 'test' ? 'Testing the login…' : modeSelect.value === 'ask' ? 'Updating…' : 'Saving and testing the login…';
    const username = uInput.value.trim(), password = pInput.value;
    const base = { id: h.id, name: h.name, host: h.host, sshPort: h.sshPort, vncPort: h.vncPort, os: h.os, username };
    let success = false;
    const done = (ok_, text) => { success = ok_; status.style.color = ok_ ? 'var(--ok)' : '#ff6b81'; status.textContent = (ok_ ? '✓ ' : '✗ ') + text; };
    try {
      if (modeSelect.value === 'ask') {
        await api('/api/hosts', { method: 'POST', body: { ...base, authType: 'prompt' } });
        done(true, `Nothing is saved for ${h.name} now. It will ask for the password each time.`);
      } else if (modeSelect.value === 'test') {
        const t = await api(`/api/hosts/${h.id}/passtest`, { method: 'POST', body: { username, password } });
        done(t.ok, t.ok ? 'That password works. Nothing was saved.' : t.reason);
      } else {
        if (!password) { done(false, 'Type the new password first.'); setBusy(false); return; }
        await api('/api/hosts', { method: 'POST', body: { ...base, authType: 'password', secret: password } });
        let t = {}; try { t = await api(`/api/hosts/${h.id}/sshtest`, { method: 'POST', body: {} }); } catch (e) { t = { ok: false, reason: e.message }; }
        done(t.ok, t.ok ? 'Saved, and the login worked.' : 'Saved, but the login did not work: ' + t.reason + ' The password is still saved; tap 🔑 Password again to change it.');
      }
    } catch (e) { done(false, e.message); }
    if (success) {
      ok.type = 'button'; ok.textContent = 'Done'; ok.disabled = false; ok.onclick = () => dlg.close();
      cancel.remove();
    } else {
      // Keep the dialog open so a wrong password can be fixed and tried again, instead of
      // dumping back to the home screen -- that's what "Done" used to do here even on failure.
      setBusy(false);
      ok.textContent = 'Retry';
      setTimeout(() => pInput.focus(), 50);
    }
    refresh();
  };
  dlg.showModal();
}

// Rotate the sign-in password on the device itself, using the connection Pi Hub already has
// (needs a saved password or key that still works -- for a card that's actually locked out,
// use the recovery tool linked from the Edit dialog instead). Same stay-open, inline-result
// dialog style as setPassword, for the same reason: no flash back to the home screen.
async function viewPassword(h) {
  const dlg = $('#dlg'), form = $('#dlgForm');
  dlg.oncancel = null;
  form.replaceChildren(el('h2', { textContent: `Saved password for ${h.name}` }), el('p', { textContent: 'Looking it up…' }));
  dlg.showModal();
  try {
    const { username, password } = await api(`/api/hosts/${h.id}/reveal`);
    const uInput = el('input', { readOnly: true, value: username || '(none saved)' });
    const pInput = el('input', { type: 'password', readOnly: true, value: password });
    const close = el('button', { className: 'primary', type: 'button', textContent: 'Close', onclick: () => dlg.close() });
    form.replaceChildren(
      el('h2', { textContent: `Saved password for ${h.name}` }),
      el('label', { textContent: 'Username' }, uInput),
      el('label', { textContent: 'Password' }, revealable(pInput)),
      el('div', { className: 'btns' }, close),
    );
  } catch (err) {
    const close = el('button', { type: 'button', textContent: 'Close', onclick: () => dlg.close() });
    form.replaceChildren(el('h2', { textContent: `Saved password for ${h.name}` }), el('p', { style: 'color:#ff6b81', textContent: '✗ ' + err.message }), el('div', { className: 'btns' }, close));
  }
}
function resetLogin(h) {
  const dlg = $('#dlg'), form = $('#dlgForm');
  dlg.oncancel = null;
  const pInput = el('input', { type: 'password', autocomplete: 'new-password' });
  pInput.setAttribute('data-lpignore', 'true'); pInput.setAttribute('data-1p-ignore', 'true');
  const status = el('p', { style: 'margin:0;min-height:1.4em;font-weight:600' });
  const cancel = el('button', { type: 'button', textContent: 'Cancel', onclick: () => dlg.close() });
  const ok = el('button', { className: 'primary', type: 'submit', textContent: 'Set it' });
  form.replaceChildren(
    el('h2', { textContent: `Reset login for ${h.name}` }),
    el('p', { textContent: `This changes the sign-in password on ${h.name} itself, then updates what's saved here to match. It needs the password or key saved for this card to still work right now.`, style: 'white-space:pre-line;margin:0;line-height:1.5' }),
    el('label', { textContent: 'New password' }, revealable(pInput)),
    status,
    el('div', { className: 'btns' }, ok, cancel),
  );
  setTimeout(() => pInput.focus(), 50);
  form.onsubmit = async (e) => {
    e.preventDefault();
    for (const i of [pInput, ok, cancel]) i.disabled = true;
    status.style.color = 'var(--dim)'; status.textContent = 'Changing it on the device…';
    let success = false;
    try {
      if (pInput.value.length < 4) throw new Error('Choose a password at least 4 characters long.');
      await api(`/api/hosts/${h.id}/resetpw`, { method: 'POST', body: { newPassword: pInput.value } });
      status.style.color = 'var(--ok)'; status.textContent = `✓ Done. ${h.name}'s password is changed, and saved here too.`;
      success = true;
    } catch (err) { status.style.color = '#ff6b81'; status.textContent = '✗ ' + err.message; }
    if (success) {
      ok.type = 'button'; ok.textContent = 'Done'; ok.disabled = false; ok.onclick = () => dlg.close();
      cancel.remove();
    } else {
      // Stay open so a wrong password or a one-off connection hiccup can be fixed and retried
      // here, instead of closing back to the home screen.
      for (const i of [pInput, ok, cancel]) i.disabled = false;
      ok.textContent = 'Retry';
      setTimeout(() => pInput.focus(), 50);
    }
    refresh();
  };
  dlg.showModal();
}

async function editHost(h = {}) {
  const p = ask(h.id ? 'Edit host' : 'Add host', [
    { name: 'name', label: 'Name', value: h.name, autofocus: true },
    { name: 'host', label: 'Address (IP or hostname, as seen from the Pi)', value: h.host, placeholder: '192.168.1.50' },
    { name: 'username', label: 'Username', value: h.username },
    { name: 'sshPort', label: 'SSH port', value: h.sshPort ?? 22, type: 'number' },
    { name: 'vncPort', label: 'VNC port', value: h.vncPort ?? 5900, type: 'number' },
    { name: 'deviceType', label: 'Device type (blank = detect automatically). Use this for an Android Pi: Pi 4 or Pi 5', value: h.deviceType || '', options: [['', 'Automatic'], ...DEVICE_TYPES.map((t) => [t, t])] },
    ...(h.os !== 'android' && h.os !== 'windows' ? [{ name: 'knownAddress', label: 'Street address (optional) — shown on 📍 Locate exactly as typed, no API key or account needed. Leave blank to just show the automatic network-based guess.', value: h.knownAddress || '', placeholder: '123 Main St, Pocatello, ID' }] : []),
    { name: 'authType', label: 'Credentials', value: h.authType || 'prompt', options: [['prompt', 'Ask every time'], ['password', 'Save password (encrypted)'], ['key', 'Save private key (encrypted)']] },
    { name: 'secretPw', label: 'Password to save (only if "Save password"; blank keeps the saved one)', type: 'password' },
    { name: 'secretKey', label: 'Private key to save (only if "Save private key")', multiline: true },
    { name: 'noPin', label: 'Never require a PIN for this card (also stops it from ever locking itself if it goes offline)', type: 'checkbox', value: h.theftWatch === false },
    ...(h.id && h.authType === 'password' ? [
      { name: 'renameOn', label: 'Advanced: also rename the actual device (hostname + Tailscale name). Tick to enable.', type: 'checkbox', value: false },
      { name: 'newDeviceName', label: 'New device name (letters, numbers and dashes, no spaces)', placeholder: 'pi16-office' },
    ] : []),
  ]);
  if (h.os === 'android') {
    $('#dlgForm').insertBefore(el('p', { className: 'dim', style: 'font-size:12px;margin:2px 0 0' },
      "Key stopped working (box was reset or re-flashed)? Run ",
      el('a', { className: 'dl', href: '/install/Fix-Android-Key.cmd', download: 'Fix-Android-Key.cmd', textContent: 'Fix-Android-Key.cmd' }),
      ' on a Windows PC on the same network as the box -- it re-reads the key over ADB and saves it onto this card.'),
      $('#dlgForm .btns'));
  }
  const r = await p;
  if (!r) return;
  const { secretPw, secretKey, renameOn, newDeviceName, ...rest } = r;
  const secret = rest.authType === 'key' ? secretKey : rest.authType === 'password' ? secretPw : '';
  try { await api('/api/hosts', { method: 'POST', body: { ...rest, secret, id: h.id, os: h.os } }); }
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

// Android Pi builds (KonstaKANG / LineageOS) have their own SSH server that signs in as root with a key.
$('#addAndroidPi').onclick = async () => {
  const r = await ask('Add an Android Pi (built-in SSH)', [
    { name: 'name', label: 'Name', placeholder: 'Heatplant Pi 5', autofocus: true },
    { name: 'host', label: 'Tailscale address (100.x.x.x) or name', placeholder: '100.77.13.117' },
    { name: 'secret', label: 'Private key (paste the whole my_private_key file)', multiline: true },
  ], 'Add',
    'For KonstaKANG / LineageOS Pi builds.\n1) On the box: Settings > System > Raspberry Pi settings, turn on ADB and SSH.\n2) On a computer: adb connect <box ip>, adb root, adb pull /data/ssh/ssh_host_ed25519_key my_private_key\n3) Install Tailscale on the box and note its 100.x address.\n4) Paste the key here (only here, never in a chat), then turn ADB off.');
  if (!r) return;
  const key = String(r.secret || '').trim();
  if (!r.host?.trim() || !/PRIVATE KEY/.test(key)) { await ask('Not added', [], 'OK', 'Enter the address and paste the whole private key (it starts with -----BEGIN).'); return; }
  let saved;
  try { saved = await api('/api/hosts', { method: 'POST', body: { name: r.name || r.host, host: r.host.trim(), sshPort: 22, vncPort: 5900, username: 'root', authType: 'key', secret: key + '\n', os: 'android' } }); }
  catch (e) { await ask('Not added', [], 'OK', e.message); return; }
  await refresh();
  let t = {}; try { t = await api('/api/hosts/' + saved.id + '/sshtest', { method: 'POST', body: {} }); } catch (e) { t = { ok: false, reason: e.message }; }
  await ask(t.ok ? 'Added and working' : 'Added, but it cannot log in yet', [], 'OK', t.ok ? 'Pi Hub logged in over SSH. Open Terminal on its card.' : t.reason);
};
// ---- find devices on your Tailscale network and add them with one tap ----
async function findDevices() {
  const dlg = $('#dlg'), form = $('#dlgForm');
  form.replaceChildren(el('h2', { textContent: '🔎 Find devices', style: 'color:var(--fg)' }), el('small', { textContent: 'Looking at your Tailscale network…', style: 'color:var(--dim)' }));
  if (!dlg.open) dlg.showModal();
  let r; try { r = await api('/api/tailnet'); } catch (e) { r = { devices: [], error: e.message }; }
  const icon = (d) => d.os === 'android' ? '🤖' : d.os === 'windows' ? '🪟' : d.os === 'pi' ? '🍓' : '📱';
  const rows = r.devices.map((d) => {
    const can = d.os && !d.self;
    const btn = d.added ? el('button', { type: 'button', textContent: '✓ Added', disabled: true })
      : d.self ? el('button', { type: 'button', textContent: 'This Pi', disabled: true })
      : !d.os ? el('button', { type: 'button', textContent: 'Not supported', disabled: true })
      : el('button', { type: 'button', className: 'primary', textContent: '➕ Add', onclick: async () => {
          dlg.close();
          await editHost({ name: d.name, host: d.ip, os: d.os, sshPort: d.os === 'android' ? 8022 : 22, vncPort: 5900, authType: 'prompt' });
          findDevices();
        } });
    return el('div', { className: 'finddev' },
      el('span', { className: 'hicon', textContent: icon(d) }),
      el('div', { className: 'fdinfo' }, el('b', { textContent: d.name }), el('small', { textContent: `${d.ip} · ${d.osName || 'unknown'} · ${d.online ? '🟢 online' : '⚪ offline'}` })),
      btn);
  });
  form.replaceChildren(
    el('h2', { textContent: '🔎 Find devices', style: 'color:var(--fg)' }),
    el('small', { textContent: 'Every device on your Tailscale network. Tap Add, enter its username (and password if you want it saved), and it appears on your home page.', style: 'color:var(--dim)' }),
    ...(r.error ? [el('div', { className: 'hotmsg', textContent: r.error })] : []),
    ...(rows.length ? rows : (r.error ? [] : [el('small', { textContent: 'No devices found. Install Tailscale on the device and sign in with the same account.' })])),
    el('small', { textContent: 'A device not listed? Install Tailscale on it and sign in with the same account, then tap Find devices again. Use "Install on new device" for step-by-step installers.', style: 'color:var(--dim)' }),
    el('div', { className: 'btns' }, el('button', { type: 'button', textContent: '🔄 Refresh', onclick: findDevices }), el('button', { type: 'button', textContent: '✕ Close', onclick: () => dlg.close() })));
  form.onsubmit = (e) => e.preventDefault();
}
$('#findDevices').onclick = findDevices;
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
const homeTab = el('button', { className: 'tab active', textContent: '🏠 Home', onclick: () => activate(null) });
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
// ---- per-card notes (saved on the Pi, so every device sees them) ----
function noteBox(h) {
  const preview = () => { const t = (h.note || '').trim().split('\n')[0]; return t ? '📝 ' + t : '📝 Add a note'; };
  const sum = el('summary', { textContent: preview() });
  const ta = el('textarea', { className: 'notearea', rows: 4, placeholder: 'Notes for this device (saved on the Pi)…', maxLength: 4000 });
  ta.value = h.note || '';
  const msg = el('small', { className: 'dim' });
  let timer;
  const save = async () => {
    clearTimeout(timer);
    try { await api(`/api/hosts/${h.id}/note`, { method: 'POST', body: { note: ta.value } }); h.note = ta.value; sum.textContent = preview(); msg.textContent = 'Saved ✓'; setTimeout(() => { msg.textContent = ''; }, 1500); }
    catch (e) { msg.textContent = 'Not saved: ' + e.message; }
  };
  ta.addEventListener('input', () => { msg.textContent = ''; clearTimeout(timer); timer = setTimeout(save, 1200); });
  ta.addEventListener('blur', () => { if (ta.value !== (h.note || '')) save(); });
  const d = el('details', { className: 'notebox' }, sum, ta, msg);
  if (h.note) d.classList.add('has');
  return d;
}

// "You are here" (the device this page is open on) and the last card used
let myIp = null;
const lastId = () => { try { return localStorage.getItem('pihub.last'); } catch { return null; } };
function markLast(h) {
  try { localStorage.setItem('pihub.last', h.id); } catch {}
  paintMarks();
}
function paintMarks() {
  const last = lastId();
  for (const t of document.querySelectorAll('#hostList .tile')) {
    const id = t.dataset.id, h = hosts.find((x) => x.id === id); if (!h) continue;
    const here = !!myIp && (h.host === myIp);
    t.classList.toggle('here', here);
    t.classList.toggle('lockedcard', !!h.locked);
    t.classList.toggle('lastused', id === last);
    let tag = t.querySelector('.marks');
    if (!tag) { tag = el('div', { className: 'marks' }); t.querySelector('.htitle').after(tag); }
    tag.replaceChildren(...(h.locked ? [el('span', { className: 'mk lock', textContent: h.autoLocked ? '🔒 Locked itself (offline 24h+)' : '🔒 Locked', title: h.autoLocked ? 'This Pi went unreachable for over a day, so Pi Hub locked this card on its own -- confirm it\'s safe before unlocking.' : '' })] : []), ...(here ? [el('span', { className: 'mk here', textContent: '📍 You are here' })] : []),
      ...(id === last ? [el('span', { className: 'mk last', textContent: '⭐ Last used' })] : []));
  }
}
let account = null;
async function loadWhoami() {
  try {
    const w = await api('/api/whoami');
    myIp = w.ip; account = w.account;
    document.body.classList.toggle('member', !account?.isOwner);
  } catch {}
  paintMarks();
}

// ---- PIN lock: auto lock when idle, lock now, lock a single card ----
const lockScreen = el('div', { id: 'lockScreen', className: 'lockscreen hidden' });
document.body.append(lockScreen);
let lastActive = Date.now();
const isLocked = () => !lockScreen.classList.contains('hidden');
function lockNow() {
  if (!pinSet) { alert('Set a PIN code first: tap 🔒 PIN and lock at the bottom of the page.'); return; }
  try { localStorage.setItem('pihub.locked', '1'); } catch {}
  try { document.activeElement?.blur?.(); } catch {}
  const err = el('p', { className: 'err' });
  const pin = el('input', { type: 'password', inputMode: 'numeric', autocomplete: 'new-password', placeholder: 'PIN code', maxLength: 12 });
  pin.setAttribute('data-lpignore', 'true');
  const go = async () => {
    err.textContent = '';
    try {
      const r = await api('/api/pin/check', { method: 'POST', body: { pin: pin.value } });
      if (r.ok) { try { localStorage.removeItem('pihub.locked'); } catch {} lockScreen.classList.add('hidden'); lockScreen.replaceChildren(); lastActive = Date.now(); }
      else { err.textContent = r.wait ? `Too many wrong tries. Wait ${r.wait} seconds.` : 'Wrong PIN code.'; pin.value = ''; pin.focus(); }
    } catch (e) { err.textContent = e.message; }
  };
  pin.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  const kbBtn = el('button', { type: 'button', textContent: '⌨️ Keyboard', title: 'Show a keyboard on screen' });
  const pinRow = el('div', { className: 'lockpinrow' }, pin, kbBtn);
  const lockBox = el('div', { className: 'lockbox' }, el('h2', { textContent: '🔒 Pi Hub is locked' }), pinRow, el('button', { className: 'primary', textContent: 'Unlock', onclick: go }), err);
  wireKeyboardButton(kbBtn, pin, lockBox);
  lockScreen.replaceChildren(lockBox);
  lockScreen.classList.remove('hidden');
  setTimeout(() => pin.focus(), 50);
}
$('#lockNow').addEventListener('click', lockNow);
$('#lockdownBtn').addEventListener('click', lockdown);
$('#openPics').addEventListener('click', () => pickLockImage(lastLockImage, true));
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'pointermove']) document.addEventListener(ev, () => { if (!isLocked()) lastActive = Date.now(); }, { passive: true, capture: true });
setInterval(() => {
  if (!pinSet || isLocked() || $('#app').classList.contains('hidden')) return;
  if (prefs.lockMins > 0 && Date.now() - lastActive > prefs.lockMins * 60_000) lockNow();
}, 10_000);

$('#openLock').addEventListener('click', async () => {
  const r = await ask('PIN and lock', [
    { name: 'lockMins', label: 'Lock Pi Hub after being idle (this device)', value: String(prefs.lockMins), options: [['1', '1 minute'], ['5', '5 minutes'], ['15', '15 minutes'], ['30', '30 minutes'], ['0', 'Never (stay unlocked once you enter it)']] },
    ...(pinSet ? [{ name: 'current', label: 'Current PIN code (only to change or remove it)', type: 'password' }] : []),
    { name: 'pin', label: pinSet ? 'New PIN code, 4 to 12 digits (blank keeps the current one)' : 'Choose a PIN code, 4 to 12 digits', type: 'password' },
    { name: 'pin2', label: 'Type the new PIN code again', type: 'password' },
    ...(pinSet ? [{ name: 'remove', label: 'Remove the PIN code and unlock every card', type: 'checkbox', value: false }] : []),
  ], 'Save', 'The PIN code locks the Pi Hub screen when you are idle, and locks single cards. It is stored scrambled on the Pi, and it is not your Pi login password.');
  if (!r) return;
  prefs.lockMins = Number(r.lockMins) || 0; savePrefs();
  try {
    if (pinSet && r.remove) { await api('/api/pin/remove', { method: 'POST', body: { current: r.current } }); pinSet = false; alert('PIN code removed. All cards are unlocked.'); }
    else if (r.pin) {
      if (r.pin !== r.pin2) { alert('The two PIN codes did not match. Nothing changed.'); return; }
      await api('/api/pin/set', { method: 'POST', body: { pin: r.pin, current: r.current } }); pinSet = true; alert('PIN code saved.');
    }
  } catch (e) { alert('Not saved: ' + e.message); }
  refresh();
});

async function unlockCard(h) {
  const r = await ask(`Unlock ${h.name}`, [{ name: 'pin', label: 'PIN code', type: 'password', autofocus: true }], 'Unlock', h.autoLocked ? 'This Pi was unreachable for over a day, so Pi Hub locked this card on its own. Confirm it\'s somewhere safe before unlocking -- type its own PIN, or the main PIN.' : 'This card is locked. Type its own PIN, or the main PIN.');
  if (!r) return false;
  try { const out = await api(`/api/hosts/${h.id}/unlock`, { method: 'POST', body: { pin: r.pin } }); h.locked = false; if (out.screen === 'unlocked') h.screenLocked = false; refresh(); if (out.screen === 'unreachable') alert('Unlocked in Pi Hub, but the Pi could not be reached to take its screen lock off. Its login password still unlocks it at the Pi.'); return true; }
  catch (e) { alert(e.message); return false; }
}
// ---- lock-screen pictures: pick, preview, upload ----
let lastLockImage = '';
const picCache = new Map();
async function picUrl(id) {
  if (picCache.has(id)) return picCache.get(id);
  const r = await fetch('/api/lockimages/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) throw new Error('Could not load the picture');
  const u = URL.createObjectURL(await r.blob()); picCache.set(id, u); return u;
}
const PIC_TABS = [['all', 'All'], ['funny', '😂 Funny'], ['serious', '🧊 Serious'], ['scary', '👻 Scary'], ['mine', '⬆ Mine']];
// manage=false: choose a picture to use (resolves {id} or {id:''} for no picture, null on cancel)
// manage=true: just browse, preview, upload and delete
function pickLockImage(current, manage = false, titles = null) {
  return new Promise(async (resolve) => {
    let images = []; let sel = current || ''; let tab = 'all';
    try { images = (await api('/api/lockimages')).images; } catch (e) { alert(e.message); return resolve(null); }
    const dlg = el('dialog', { className: 'picdlg' });
    const grid = el('div', { className: 'picgrid' });
    const tabs = el('div', { className: 'pictabs' });
    const status = el('div', { className: 'dim', style: 'min-height:1.3em;font-size:13px' });
    const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    const preview = async (id) => {
      const u = await picUrl(id);
      const ov = el('div', { className: 'picprev', onclick: () => ov.remove() },
        el('img', { src: u }), el('div', { className: 'picprevbar', textContent: '👀 This is how it will look on the Pi\'s screen. Tap anywhere to close.' }));
      dlg.append(ov);
    };
    const useBtn = el('button', { className: 'primary', textContent: manage ? 'Close' : 'Use this picture', onclick: () => (manage ? done(null) : sel ? done({ id: sel }) : (status.textContent = 'Tap a picture first.')) });
    const prevBtn = el('button', { textContent: '👁 Preview', onclick: () => (sel ? preview(sel).catch((e) => (status.textContent = e.message)) : (status.textContent = 'Tap a picture first.')) });
    const delBtn = el('button', { textContent: '🗑 Delete', onclick: async () => {
      const im = images.find((x) => x.id === sel); if (!im || im.builtin) return;
      if (!confirm(`Delete "${im.name}"?`)) return;
      try { await api('/api/lockimages/' + im.id, { method: 'DELETE' }); images = images.filter((x) => x.id !== im.id); sel = ''; draw(); } catch (e) { status.textContent = e.message; }
    } });
    const file = el('input', { type: 'file', accept: 'image/*', style: 'display:none' });
    const upBtn = el('button', { textContent: '⬆ Upload my own', onclick: () => file.click() });
    file.onchange = async () => {
      const f = file.files[0]; if (!f) return;
      status.textContent = 'Preparing the picture…';
      try {
        const bmp = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('That file is not a picture I can read.')); i.src = URL.createObjectURL(f); });
        let data = '';
        for (const maxW of [1920, 1280, 960]) {
          const k = Math.min(1, maxW / bmp.naturalWidth);
          const c = el('canvas', { width: Math.round(bmp.naturalWidth * k), height: Math.round(bmp.naturalHeight * k) });
          c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
          data = c.toDataURL('image/png');
          if (data.length < 8 * 1024 * 1024) break;
        }
        const name = f.name.replace(/\.[^.]+$/, '').slice(0, 40);
        const r = await api('/api/lockimages', { method: 'POST', body: { name, data } });
        images = (await api('/api/lockimages')).images; sel = r.id; tab = 'mine'; draw(); status.textContent = 'Uploaded. Tap Preview to see it.';
      } catch (e) { status.textContent = 'Upload failed: ' + e.message; }
      file.value = '';
    };
    const none = manage || (titles && titles.noNone) ? null : el('button', { textContent: titles && titles.noneLabel ? titles.noneLabel : 'No picture (normal lock)', onclick: () => done({ id: '' }) });
    const cancel = el('button', { textContent: 'Cancel', onclick: () => done(null) });
    function draw() {
      tabs.replaceChildren(...PIC_TABS.map(([k, l]) => el('button', { className: 'pictab' + (k === tab ? ' on' : ''), textContent: l, onclick: () => { tab = k; draw(); } })));
      const list = images.filter((x) => tab === 'all' || x.cat === tab);
      grid.replaceChildren(...(list.length ? list.map((im) => {
        const img = el('img', { alt: im.name });
        picUrl(im.id).then((u) => { img.src = u; }).catch(() => {});
        return el('div', { className: 'pic' + (im.id === sel ? ' sel' : ''), onclick: () => { sel = im.id; draw(); }, ondblclick: () => preview(im.id) }, img, el('div', { className: 'picname', textContent: im.name }));
      }) : [el('div', { className: 'dim', textContent: tab === 'mine' ? 'Nothing uploaded yet. Tap "Upload my own".' : 'No pictures here.' })]));
      const mineSel = images.find((x) => x.id === sel && !x.builtin);
      delBtn.style.display = mineSel ? '' : 'none';
    }
    dlg.append(el('h2', { textContent: titles ? titles.h : (manage ? '🖼 Lock screen pictures' : '🖼 Choose the lock screen picture') }),
      el('p', { className: 'dim', style: 'margin:0', textContent: titles ? titles.p : (manage ? 'Preview them, add your own, or delete ones you added. Double-tap a picture to preview it.' : 'This is shown on the Pi\'s own screen. Tap one, then Preview to see it full size before you commit.') }),
      tabs, grid, status, el('div', { className: 'btns' }, useBtn, prevBtn, upBtn, delBtn, ...(none ? [none] : []), ...(manage ? [] : [cancel])), file);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
    document.body.append(dlg); draw(); dlg.showModal();
  });
}
const screenResult = (s) => (s?.shown ? 'the picture is covering the screen' : s?.tried ? 'screen lock sent' : String(s?.note || '').replace(/\.$/, ''));

// ---- cover badge on an Android box, while you're using Desktop on it ----
let lastBadgeImage = '';
const BADGE_TITLES = { h: '🫥 Choose the cover picture', p: 'Shown in the top-right corner of the box while the badge is on. It cannot cover Android\'s own screen-sharing chip in the status bar \u2014 only Android itself draws that \u2014 but it keeps the corner from drawing the eye.', noNone: true };
// h.appProtected is a real tri-state: true (checked, protected), false (checked, not protected),
// or undefined (never successfully checked yet — no password saved, or can't reach the device,
// e.g. while its SSH is down). Keep that last case visually distinct: it must never look the same
// as a confirmed "not protected" (red), or a dead SSH connection would wrongly look like an
// uninstall-protection problem too.
const appLockClass = (h) => h.appProtected === true ? 'on' : h.appProtected === false ? 'off' : 'unknown';
// Two lines, not one long string: "Uninstall not protected" was running off the edge of the
// button. "🔐 Uninstall" stays on top; the actual state is its own line underneath.
const appLockLine2 = (h) => h.appProtected === true ? 'protected' : h.appProtected === false ? 'not protected' : 'unknown';
const appLockKids = (h) => [el('span', { textContent: '🔐 Uninstall' }), el('br'), el('span', { textContent: appLockLine2(h) })];
// Same two-line fix as above: force "Cover" / "badge" (or "Hide" / "cover") onto their own
// lines rather than relying on the button being narrow enough to wrap on its own.
const badgeKids = (h) => h.badgeOn
  ? [el('span', { textContent: '🫥 Hide' }), el('br'), el('span', { textContent: 'cover' })]
  : [el('span', { textContent: '🫥 Cover' }), el('br'), el('span', { textContent: 'badge' })];
const appLockTitle = (h) => h.appProtected === undefined ? "Could not check — save this device's password and make sure SSH is answering, then this will show the real state." : 'Make the Pi Hub app harder to uninstall by accident (not a password lock)';
function paintAppLock(h) {
  const btn = document.getElementById('apl-' + h.id); if (!btn) return;
  btn.className = 'applock ' + appLockClass(h);
  btn.replaceChildren(...appLockKids(h));
  btn.title = appLockTitle(h);
}
async function checkAppLock(h) {
  try { const r = await api(`/api/hosts/${h.id}/applock`); h.appProtected = r.unknown ? h.appProtected : r.protected; }
  catch { /* leave whatever we last knew */ }
  paintAppLock(h);
}
async function loadAppLock(list) {
  for (const h of list) if (h.os === 'android' && !h.hidden) checkAppLock(h); // one at a time: each is its own SSH session
}
async function protectApp(h) {
  const off = h.appProtected === true;
  const msg = off
    ? `Let the Pi Hub app on ${h.name} be uninstalled normally again?\n\nAndroid will stop requiring Settings > Security > Device admin apps first.`
    : `Make the Pi Hub app on ${h.name} harder to remove?\n\nAndroid will then make whoever tries to uninstall it go to Settings > Security > Device admin apps and deactivate it first. This is a speed bump, not a password: anyone who finds that menu, or anyone with root on the box, can still turn it off.`;
  if (!confirm(msg)) return;
  try {
    await api(`/api/hosts/${h.id}/applock`, { method: 'POST', body: { action: off ? 'disable' : 'enable' } });
    h.appProtected = !off; paintAppLock(h);
  } catch (e) { alert(e.message); checkAppLock(h); }
}
async function toggleBadge(h) {
  if (h.badgeOn) {
    try { await api(`/api/hosts/${h.id}/overlay`, { method: 'POST', body: { on: false } }); h.badgeOn = false; refresh(); }
    catch (e) { alert(e.message); }
    return;
  }
  const p = await pickLockImage(lastBadgeImage, false, BADGE_TITLES);
  if (!p || !p.id) return;
  lastBadgeImage = p.id;
  try { await api(`/api/hosts/${h.id}/overlay`, { method: 'POST', body: { on: true, image: p.id } }); h.badgeOn = true; refresh(); }
  catch (e) { alert(e.message); }
}

async function powerHost(h, action) {
  if (h.locked && !(await unlockCard(h))) return;
  const verb = action === 'restart' ? 'Restart' : 'Shut down';
  const warn = action === 'shutdown' ? ' You will need physical access to it (or a smart plug) to turn it back on.' : '';
  if (!confirm(`${verb} "${h.name}" now?${warn}`)) return;
  try { await api(`/api/hosts/${h.id}/power`, { method: 'POST', body: { action } }); }
  catch (e) { alert(e.message); }
}

async function lockCard(h) {
  if (!pinSet) { alert('Set the main PIN code first: tap 🔒 PIN and lock at the bottom of the page.'); return; }
  const r = await ask(`Lock ${h.name}`, [
    { name: 'pin', label: h.hasPin ? 'New PIN for this card (blank keeps its current PIN)' : 'PIN for this card only, 4 to 12 digits (blank = use the main PIN)', type: 'password', autofocus: true },
    { name: 'screen', label: 'Also ask the device to lock its own screen', type: 'checkbox', value: h.os !== 'windows' },
  ], 'Lock', 'Pi Hub will refuse Terminal, Files and Desktop for this card until the PIN is entered. The main PIN always unlocks it too.');
  if (!r) return;
  if (r.pin && !/^\d{4,12}$/.test(r.pin)) { alert('The card PIN must be 4 to 12 digits. Nothing was locked.'); return; }
  let image = '';
  if (r.screen && h.os !== 'windows') { const p = await pickLockImage(lastLockImage); if (!p) return; image = p.id; if (image) lastLockImage = image; }
  try {
    const out = await api(`/api/hosts/${h.id}/lock`, { method: 'POST', body: { pin: r.pin, screen: r.screen, image } });
    h.locked = true; if (out.screen?.shown) h.screenLocked = true; refresh();
    if (r.screen) alert('Locked in Pi Hub. ' + (screenResult(out.screen) ? 'Screen: ' + screenResult(out.screen) + '.' : ''));
  } catch (e) { alert(e.message); }
}

// One button: lock all the cards you picked
let lockdownIds = [];
async function lockdown() {
  if (!pinSet) { alert('Set the main PIN code first: tap 🔒 PIN and lock at the bottom of the page.'); return; }
  const r = await ask('🚨 Lockdown', [
    ...hosts.filter((h) => h.theftWatch !== false).map((h) => ({ name: 'c_' + h.id, label: h.name + (h.locked ? ' (already locked)' : ''), type: 'checkbox', value: lockdownIds.includes(h.id) })),
    { name: 'screen', label: 'Also ask each device to lock its own screen', type: 'checkbox', value: true },
  ], 'Lock them now', 'Tick the cards to lock. Your choice is remembered, so next time it is one tap. Each card unlocks with its own PIN, or the main PIN.');
  if (!r) return;
  const ids = hosts.filter((h) => r['c_' + h.id]).map((h) => h.id);
  if (!ids.length) { alert('No cards ticked, so nothing was locked.'); return; }
  let image = '';
  if (r.screen) { const p = await pickLockImage(lastLockImage); if (!p) return; image = p.id; if (image) lastLockImage = image; }
  try {
    const out = await api('/api/lockdown', { method: 'POST', body: { ids, screen: r.screen, image } });
    lockdownIds = ids;
    const lines = out.results.map((x) => '• ' + x.name + (r.screen ? (': locked. ' + (screenResult(x.screen) ? 'Screen: ' + screenResult(x.screen) + '.' : '')) : ': locked'));
    await refresh();
    alert('Lockdown done.\n\n' + lines.join('\n'));
  } catch (e) { alert(e.message); }
}

async function openTerminal(h) {
  if (h.locked && !(await unlockCard(h))) return;
  markLast(h);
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
  const sessionId = crypto.randomUUID(); // kept for the life of this terminal tab so a dropped socket can resume the same remote shell instead of opening a fresh one
  let retryTimer = null, retryDelay = 1000;
  const enc = new TextEncoder();
  const send = (s) => ws && ws.readyState === 1 && ws.send(enc.encode(s));
  const sendResize = () => ws && ws.readyState === 1 && ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
  const setFontSize = (n) => { term.options.fontSize = Math.min(28, Math.max(9, n)); fit.fit(); };

  const popKeyboard = () => window.PiHubNative?.showKeyboard?.();
  const sess = addSession('💻 ' + h.name, view, {
    focus: () => requestAnimationFrame(() => { fit.fit(); term.focus(); popKeyboard(); }),
    close: () => { try { ws?.close(); } catch {} ro.disconnect(); term.dispose(); },
    setFontSize,
  });
  term.open(holder);
  fit.fit();

  // xterm already wires up the browser's own right-click menu (it moves its hidden input under
  // the cursor so the OS's native Copy/Paste options work on it) — we just have to not get in
  // its way, so there's no custom contextmenu handler here any more.
  // Ctrl+C still copies the selection instead of sending an interrupt, same as most Linux
  // terminals (with nothing selected it still sends ^C as usual). Ctrl+V is forced through the
  // same clipboard read the Paste button uses, since relying on the browser's native paste into
  // xterm's hidden input isn't reliable everywhere (that's what was failing before); preventing
  // the key's default handling stops the browser from also pasting natively and doubling it up.
  const copySelection = () => { const t = term.getSelection(); if (t) navigator.clipboard.writeText(t); };
  // Dragging to select text in here doesn't work reliably on every device -- touchscreens
  // especially, since xterm.js only really understands a mouse drag, not a finger -- so the
  // Copy button below falls back to grabbing everything on screen when nothing is selected,
  // rather than silently doing nothing. (Ctrl+C above still only copies an existing selection,
  // so it can still send an actual interrupt when nothing is selected, same as any Linux terminal.)
  const copyAnything = async () => {
    if (!term.hasSelection()) term.selectAll();
    const t = term.getSelection();
    term.clearSelection();
    if (!t) return false;
    await navigator.clipboard.writeText(t);
    return true;
  };
  const pasteClipboard = async () => { try { const t = await navigator.clipboard.readText(); if (t) send(t); } catch {} };
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return true;
    if ((e.key === 'c' || e.key === 'C') && term.hasSelection()) { copySelection(); return false; }
    if (e.key === 'v' || e.key === 'V') { e.preventDefault(); pasteClipboard(); return false; }
    return true;
  });

  // On-screen keys for phones: Esc/Tab/arrows, a sticky Ctrl, Paste/Copy and text size.
  // With a mouse but no touchscreen or physical keyboard (an Android box run by mouse alone),
  // Android won't offer its on-screen keyboard on its own, so there's a button that asks for it.
  let ctrl = false;
  const ctrlBtn = el('button', { textContent: 'Ctrl', onclick: () => { ctrl = !ctrl; ctrlBtn.classList.toggle('on', ctrl); term.focus(); } });
  const key = (label, seq) => el('button', { textContent: label, onclick: () => { send(seq); term.focus(); } });
  const act = (label, fn, title) => el('button', { textContent: label, title, onclick: async () => { try { await fn(); } catch {} term.focus(); } });
  const copyBtn = el('button', { textContent: 'Copy', title: 'Copy the selected text -- or, if nothing is selected, everything on screen' });
  copyBtn.onclick = async () => {
    try { const ok = await copyAnything(); copyBtn.textContent = ok ? '✅ Copied' : 'Nothing to copy'; }
    catch { copyBtn.textContent = '⚠️ Copy failed'; }
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
    term.focus();
  };
  keys.append(
    ...(window.PiHubNative ? [el('button', { textContent: '⌨ Keyboard', title: 'Show the on-screen keyboard', onclick: () => { term.focus(); popKeyboard(); } })] : []),
    key('Esc', '\x1b'), key('Tab', '\t'), key('Enter', '\r'), ctrlBtn, key('↑', '\x1b[A'), key('↓', '\x1b[B'), key('←', '\x1b[D'), key('→', '\x1b[C'), key('|', '|'), key('~', '~'), key('-', '-'), key('/', '/'),
    act('Paste', pasteClipboard, 'Paste from clipboard'),
    copyBtn,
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

  // Connect, and auto-reconnect when the link drops -- common on phones when the app is backgrounded
  // even briefly (switching to another app can get the socket torn down at the OS level). The
  // gateway keeps the actual remote shell alive for a few minutes after a drop, so reconnecting with
  // the same sessionId resumes it -- same cwd, same running commands, same scrollback -- rather than
  // opening a fresh one. Retries on its own with backoff, and immediately the moment the tab becomes
  // visible again, so switching back from another app reconnects right away instead of waiting.
  let everConnected = false;
  function connect() {
    clearTimeout(retryTimer); retryTimer = null;
    const sock = new WebSocket(wsUrl('/ws/ssh', { hostId: h.id, sessionId }));
    ws = sock;
    sock.binaryType = 'arraybuffer';
    badge.onclick = null; badge.classList.remove('tap');
    if (!badge.isConnected) view.append(badge);
    badge.textContent = everConnected ? '↻ reconnecting…' : 'connecting…';
    sock.onopen = () => sock.send(JSON.stringify({ type: 'start', cols: term.cols, rows: term.rows, ...creds }));
    sock.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const m = JSON.parse(ev.data);
        if (m.type === 'ready') { everConnected = true; retryDelay = 1000; badge.textContent = m.reattached ? 'reconnected' : 'connected'; setTimeout(() => { if (ws === sock && !badge.textContent.startsWith('↻')) badge.remove(); }, 1500); term.focus(); }
        if (m.type === 'error') { badge.textContent = 'error'; term.write(`\r\n\x1b[31m${m.message}\x1b[0m\r\n`); }
        if (m.type === 'closed') term.write('\r\n\x1b[33m[session closed]\x1b[0m\r\n');
      } else term.write(new Uint8Array(ev.data));
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      if (!badge.isConnected) view.append(badge);
      if (!everConnected) { // never got a live shell at all -- a retry won't fix a bad login, so don't loop silently
        badge.textContent = '↻ Disconnected — tap to reconnect'; badge.classList.add('tap');
        badge.onclick = () => { term.write('\r\n\x1b[33m[reconnecting…]\x1b[0m\r\n'); connect(); };
        return;
      }
      badge.textContent = '↻ reconnecting…';
      retryTimer = setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 1.6, 15000);
    };
  }
  // Reconnect right away when this tab (or the app) comes back to the foreground, instead of
  // waiting out the backoff timer -- this is the exact moment switching back from another app
  // matters most.
  const onVisible = () => { if (document.visibilityState === 'visible' && everConnected && (!ws || ws.readyState > 1)) connect(); };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
  sess.close = (orig => () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible); clearTimeout(retryTimer); orig(); })(sess.close);
  connect();
  return sess;
}

// ---- files (SFTP) ----
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
const join = (dir, name) => (dir.endsWith('/') ? dir : dir + '/') + name;
const parent = (p) => (p.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/');

const fileIcon = (n) => {
  const e = (n.split('.').pop() || '').toLowerCase();
  if (/^(png|jpe?g|gif|webp|bmp|svg|heic)$/.test(e)) return '🖼';
  if (/^(mp4|mkv|mov|avi|webm)$/.test(e)) return '🎞';
  if (/^(mp3|wav|flac|ogg|m4a)$/.test(e)) return '🎵';
  if (/^(zip|tar|gz|tgz|7z|rar|xz|bz2)$/.test(e)) return '🗜';
  if (e === 'pdf') return '📕';
  if (/^(sh|py|js|mjs|json|yml|yaml|conf|service|c|h|html|css)$/.test(e)) return '📜';
  if (/^(img|iso)$/.test(e)) return '💿';
  return '📄';
};
async function openFiles(h, startPath) {
  if (h.locked && !(await unlockCard(h))) return;
  markLast(h);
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
  let cwd = startPath || opened.home;

  const view = el('section', { className: 'view session files' });
  const pathInput = el('input', { className: 'grow', spellcheck: false });
  const list = el('div', { className: 'flist' });
  const status = el('small', { className: 'dim' });
  const fileInput = el('input', { type: 'file', multiple: true, className: 'hidden' });
  const bar = el('div', { className: 'fbar' },
    el('button', { textContent: '⬆ Up', onclick: () => go(parent(cwd)) }),
    pathInput,
    el('button', { textContent: '🔄 Refresh', onclick: () => go(cwd) }),
    el('button', { textContent: '📂 New folder', onclick: newFolder }),
    el('button', { textContent: '⬆ Upload', onclick: () => fileInput.click() }),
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
    const name = el('span', { className: 'fname', textContent: (f.dir ? '📁 ' : fileIcon(f.name) + ' ') + f.name, onclick: () => (f.dir ? go(full) : download(full, f.name)) });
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

  addSession(`📁 ${h.name} (files)`, view, { close: () => { fetch(`/api/sftp/${sid}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {}); } });
  go(cwd);
}

// ---- desktop (VNC) ----
async function openDesktop(h) {
  if (h.locked && !(await unlockCard(h))) return;
  markLast(h);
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
  const sess = addSession(`🖥 ${h.name} (desktop)`, view, { close: () => {
    try { rfb?.disconnect(); } catch {}
    // on an Android box, closing the viewer leaves screen capture (and the red recording chip) running
    // until something tells it to stop, so ask the device to stop sharing now
    if (h.os === 'android') api(`/api/hosts/${h.id}/stopshare`, { method: 'POST' }).catch(() => {});
  } });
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

// The Android app reports download/install progress here (see MainActivity.reportDl)
window.piHubDl = (msg, bad) => {
  let b = document.getElementById('dlBanner');
  if (!b) { b = el('div', { id: 'dlBanner', className: 'dlbanner', onclick: () => b.remove() }); document.body.append(b); }
  b.className = 'dlbanner' + (bad ? ' bad' : '');
  b.textContent = msg;
};

// ---- check for updates ----
const parseVer = (s) => String(s).replace(/^v/i, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
const newer = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d > 0; } return false; };

let updLabel = ['🔄', 'Updates'];
function paintUpd(b, l) { b.replaceChildren(el('span', { textContent: l[0] }), el('span', { className: 'utxt', textContent: ' ' + l[1] })); }
function setUpdState(kind, tip) {
  const b = $('#checkUpdates');
  updLabel = kind === 'new' ? ['⬆', 'Update available'] : kind === 'ok' ? ['✓', 'Up to date'] : ['🔄', 'Updates'];
  paintUpd(b, updLabel); b.title = tip || 'Check for updates and install them';
  document.body.classList.toggle('hasupd', kind === 'new');
  b.classList.toggle('updnew', kind === 'new'); b.classList.toggle('updok', kind === 'ok');
}
async function checkUpdates() {
  const btn = $('#checkUpdates'), info = $('#updateInfo');
  btn.disabled = true; paintUpd(btn, ['⏳', 'Checking…']);
  info.replaceChildren();
  const line = (text, cls = '') => info.append(el('div', { className: 'uline ' + cls, textContent: text }));
  try {
    const r = await fetch('https://api.github.com/repos/KRAN-K/PiHub/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const rel = await r.json();
    const latest = rel.tag_name;
    // Match only the main app's APK -- releases also carry PiHub-FixSSH-vX.Y.apk, a separate app.
    const apk = (rel.assets || []).find((x) => /^PiHub-v[\d.]+\.apk$/i.test(x.name));
    line(`Latest release: ${latest}`, 'dim');
    let appUpdate = false;
    const nativeVer = window.PiHubNative?.version ? window.PiHubNative.version() : null;
    if (nativeVer) {
      appUpdate = newer(parseVer(latest), parseVer(nativeVer));
      line(appUpdate ? `App: v${nativeVer} → ${latest} available` : `App: v${nativeVer} up to date ✓`, appUpdate ? 'new' : 'ok');
    }
    let gw = null, piBtnShown = false;
    try { gw = (await (await fetch('/api/version', { signal: AbortSignal.timeout(6000) })).json()).gateway; } catch {}
    if (gw) {
      if (newer(parseVer(latest), parseVer(gw))) {
        line(`Pi: v${gw} → ${latest} available`, 'new');
        const manual = 'cd ~/pi-hub && git checkout -- . && git pull && (cd web && npm run build) && sudo systemctl restart pihub';
        const status = el('div', { className: 'uline dim' });
        const both = appUpdate && !!apk;
        const upBtn = el('button', { className: 'primary', textContent: both ? `⬇ Update all ${latest}` : `⬇ Update ${latest}`, onclick: async () => {
          if (both) { try { sessionStorage.setItem('pihub.thenApp', apk.browser_download_url); } catch {} }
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
        piBtnShown = true;
      } else line(`Pi: v${gw} up to date ✓`, 'ok');
    }
    const gwNew = gw && newer(parseVer(latest), parseVer(gw));
    setUpdState(appUpdate || gwNew ? 'new' : 'ok', `Latest release ${latest}`);
    if (appUpdate && apk && !piBtnShown) {
      info.append(el('button', { className: 'primary', textContent: `⬇ Update app ${latest}`, onclick: () => window.PiHubNative.installUpdate(apk.browser_download_url) }));
    }
  } catch (e) {
    line(e.name === 'TimeoutError' || e.name === 'AbortError' ? 'Could not reach GitHub in time. Check this device has internet, then tap Updates again.' : `Could not check for updates: ${e.message}. This needs internet access, not just Tailscale.`, 'bad');
  } finally { btn.disabled = false; paintUpd(btn, updLabel); }
}
$('#checkUpdates').addEventListener('click', checkUpdates);
// the result floats under the top bar (no layout shift); tap anywhere else to dismiss it
let updHide;
new MutationObserver(() => {
  clearTimeout(updHide);
  const i = $('#updateInfo');
  if (i.childElementCount && !i.querySelector('button.primary') && !$('#checkUpdates').disabled) updHide = setTimeout(() => i.replaceChildren(), 7000);
}).observe($('#updateInfo'), { childList: true });
document.addEventListener('click', (e) => { const i = $('#updateInfo'); if (i.childElementCount && !i.contains(e.target) && !e.target.closest('#checkUpdates') && !i.querySelector('button')) i.replaceChildren(); });


// ---- automatic update check when the app is opened (and quietly every 30 minutes) ----
setInterval(() => { if (!document.hidden && !$('#app').classList.contains('hidden')) autoUpdateCheck(true); }, 30 * 60 * 1000);
let autoChecked = false;
async function autoUpdateCheck(quiet) {
  if (!quiet) { if (autoChecked) return; autoChecked = true; }
  try {
    const r = await fetch('https://api.github.com/repos/KRAN-K/PiHub/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return;
    const latest = (await r.json()).tag_name;
    const nativeVer = window.PiHubNative?.version ? window.PiHubNative.version() : null;
    let gw = null; try { gw = (await (await fetch('/api/version', { signal: AbortSignal.timeout(6000) })).json()).gateway; } catch {}
    const parts = [];
    if (nativeVer && newer(parseVer(latest), parseVer(nativeVer))) parts.push(`Android app: v${nativeVer} → ${latest}`);
    if (gw && newer(parseVer(latest), parseVer(gw))) parts.push(`Pi Hub on the Pi (also used by the browser extension): v${gw} → ${latest}`);
    setUpdState(parts.length ? 'new' : 'ok', `Latest release ${latest}`);
    if (!parts.length) return;
    const upd = $('#updateInfo');
    if (!upd.querySelector('button') && !$('#checkUpdates').disabled) await checkUpdates();   // puts the single Update button in the top bar
    if (quiet) return;
    const go = await ask('Update available', [], 'Update now',
      `${parts.join('\n')}\n\nInstall it now, or leave it until the next time you open Pi Hub?`, 'Next time I open it');
    if (!go) return;
    activate(null);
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
  loadWhoami().then(() => refresh().catch(() => {}));
  // finish a combined "Update now": the Pi was updated and this page reloaded, so install the app next
  let thenApp = null; try { thenApp = sessionStorage.getItem('pihub.thenApp'); sessionStorage.removeItem('pihub.thenApp'); } catch {}
  const nv = window.PiHubNative?.version ? window.PiHubNative.version() : null;
  const target = /download\/v?([\d.]+)\//.exec(thenApp || '')?.[1];
  if (thenApp && window.PiHubNative?.installUpdate && nv && target && newer(parseVer(target), parseVer(nv))) {
    activate(null); setTimeout(() => window.PiHubNative.installUpdate(thenApp), 1200);
  } else autoUpdateCheck();
}
document.head.append(el('style', { textContent: xtermCss }));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
token ? start() : showLogin();
