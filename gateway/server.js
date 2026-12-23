// Pi Hub gateway: runs on the Pi. Serves the web app and bridges WebSockets to SSH and VNC.
import express from 'express';
import { createServer } from 'node:http';
import net from 'node:net';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Client as SSHClient } from 'ssh2';
import nodemailer from 'nodemailer';
import { EventEmitter } from 'node:events';
import { probe, loginVeNCrypt, handshakeBrowser, failBrowser, reader } from './vnc.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const BIND = process.env.BIND || '127.0.0.1'; // put a tunnel / reverse proxy in front for 2pct.app
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const VERSION = (() => {
  for (const p of [path.join(__dirname, '..', 'VERSION'), path.join(__dirname, 'package.json')]) {
    try { const t = fs.readFileSync(p, 'utf8').trim(); return p.endsWith('.json') ? JSON.parse(t).version : t; } catch {}
  }
  return 'unknown';
})();
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

// ---------- activity log ----------
// Who signed in, from what kind of device, and what they did, timestamped. There's one shared
// password rather than separate accounts, so "who" here means the device/browser, not a name.
const AUDIT_FILE = path.join(DATA_DIR, 'audit.log');
const AUDIT_MAX_BYTES = 2 * 1024 * 1024; // trim the file once it passes this size
const AUDIT_KEEP_LINES = 2000;
function deviceLabel(ua) {
  ua = String(ua || '');
  if (/PiHubApp\//.test(ua)) return 'Pi Hub app';
  if (/Android/i.test(ua)) return 'Android browser';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS browser';
  if (/Windows/i.test(ua)) return 'Windows browser';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac browser';
  if (/Linux/i.test(ua)) return 'Linux browser';
  return ua ? 'Unknown device' : 'Unknown';
}
function audit(req, action, detail) {
  try {
    const entry = {
      ts: new Date().toISOString(),
      ip: String(req.ip || '').replace(/^::ffff:/, ''),
      device: deviceLabel(req.headers?.['user-agent']),
      who: req.account?.name || (action === 'login' || action === 'login_failed' ? detail : 'Owner'),
      action,
      detail: detail || '',
    };
    fs.appendFileSync(AUDIT_FILE, JSON.stringify(entry) + '\n');
    if (fs.statSync(AUDIT_FILE).size > AUDIT_MAX_BYTES) {
      const lines = fs.readFileSync(AUDIT_FILE, 'utf8').split('\n').filter(Boolean);
      if (lines.length > AUDIT_KEEP_LINES) fs.writeFileSync(AUDIT_FILE, lines.slice(-AUDIT_KEEP_LINES).join('\n') + '\n');
    }
  } catch {}
}
function auditRaw(req, action, detail, account) { // for the raw upgrade requests behind a WebSocket, which aren't Express requests
  const ip = (req.headers?.['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || '';
  audit({ ip, headers: req.headers, account }, action, detail);
}
function readAudit(limit) {
  try {
    const lines = fs.readFileSync(AUDIT_FILE, 'utf8').split('\n').filter(Boolean);
    return lines.slice(-limit).reverse().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

// ---------- config + crypto ----------
const scryptHash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');

function loadConfig() {
  if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const password = process.env.PIHUB_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const salt = crypto.randomBytes(16).toString('hex');
  const cfg = {
    salt,
    passwordHash: scryptHash(password, salt),
    secret: crypto.randomBytes(32).toString('hex'),
    hosts: [
      { id: 'local', name: 'This Pi', host: '127.0.0.1', sshPort: 22, vncPort: 5900, username: 'pi', authType: 'prompt' },
    ],
    services: [],
    settings: { displayName: '' },
    members: [],
  };
  saveConfig(cfg);
  if (!process.env.PIHUB_PASSWORD) {
    console.log('\n=== First run ===\nGenerated login password (shown once): ' + password + '\n');
  }
  return cfg;
}
function saveConfig(c) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2), { mode: 0o600 });
}
const cfg = loadConfig();
cfg.settings = cfg.settings || { displayName: '' };

const encKey = crypto.scryptSync(cfg.secret, 'pihub-enc', 32);
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join('.');
}
function decrypt(blob) {
  const [iv, tag, ct] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

// ---------- tokens ----------
// sub identifies who the token belongs to: 'owner', or a member's id.
function makeToken(sub = 'owner') {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + TOKEN_TTL_MS, sub })).toString('base64url');
  const sig = crypto.createHmac('sha256', cfg.secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const good = crypto.createHmac('sha256', cfg.secret).update(payload).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(good);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}
// Resolves a verified token payload to the signed-in account: the owner, or a still-existing member.
function accountFor(payload) {
  if (!payload) return null;
  if (!payload.sub || payload.sub === 'owner') return { id: 'owner', name: 'Owner', isOwner: true };
  const m = (cfg.members || []).find((x) => x.id === payload.sub);
  return m ? { id: m.id, name: m.name, isOwner: false, allowedHostIds: m.allowedHostIds || [] } : null;
}
function hostVisible(account, host) { return !!account && (account.isOwner || (account.allowedHostIds || []).includes(host.id)); }

// ---------- login throttle ----------
const fails = new Map(); // ip -> {count, until}
function throttled(ip) {
  const f = fails.get(ip);
  return f && f.until > Date.now();
}
function recordFail(ip) {
  const f = fails.get(ip) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= 5) { f.until = Date.now() + Math.min(15 * 60_000, 2 ** (f.count - 4) * 15_000); }
  fails.set(ip, f);
}

// ---------- http ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use('/api/lockimages', express.json({ limit: '9mb' }));
app.use(express.json({ limit: '64kb' }));
app.use((req, res, next) => {
  // Bearer-token API (no cookies), so permissive CORS is safe and lets the extension call it.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self' chrome-extension:");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
// Refuse anything that would touch a locked card, or a card this account was never given access to
// (a member sees only the cards the owner picked for them — this makes that boundary real, not cosmetic).
app.use((req, res, next) => {
  let id = null;
  const m = /^\/api\/hosts\/([^/]+)\/(details|sshtest|passtest|stats|meta|view|note|lock|unlock|overlay|applock|stopshare|rename|icon|locate|confirm-address)$/.exec(req.path);
  if (m) id = m[1];
  else if ((req.path === '/api/sftp/open' || req.path === '/api/vnc/open') && req.method === 'POST') id = (req.body || {}).hostId;
  if (!id && req.method === 'DELETE') id = (/^\/api\/hosts\/([^/]+)$/.exec(req.path) || [])[1];
  if (!id && req.method === 'POST' && req.path === '/api/hosts') id = (req.body || {}).id;
  const h = id && cfg.hosts.find((x) => x.id === id);
  if (h && h.locked) return res.status(423).json({ error: LOCKED_MSG });
  if (h) {
    const authHeader = req.headers.authorization || '';
    const account = accountFor(verifyToken(authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''));
    if (account && !hostVisible(account, h)) return res.status(404).json({ error: 'Unknown host' });
  }
  next();
});



app.get('/api/version', (_req, res) => res.json({ gateway: VERSION }));

app.post('/api/login', (req, res) => {
  const ip = req.ip;
  if (throttled(ip)) return res.status(429).json({ error: 'Too many attempts, try later' });
  const pw = String(req.body?.password ?? '');
  const username = String(req.body?.username ?? '').trim();
  if (username) {
    const m = (cfg.members || []).find((x) => x.username.toLowerCase() === username.toLowerCase());
    const ok = m && crypto.timingSafeEqual(Buffer.from(scryptHash(pw, m.salt), 'hex'), Buffer.from(m.passwordHash, 'hex'));
    if (!ok) { recordFail(ip); audit(req, 'login_failed', username); return res.status(401).json({ error: 'Wrong username or password' }); }
    fails.delete(ip);
    audit(req, 'login', m.name);
    return res.json({ token: makeToken(m.id) });
  }
  const ok = crypto.timingSafeEqual(
    Buffer.from(scryptHash(pw, cfg.salt), 'hex'),
    Buffer.from(cfg.passwordHash, 'hex'),
  );
  if (!ok) { recordFail(ip); audit(req, 'login_failed', 'owner'); return res.status(401).json({ error: 'Wrong password' }); }
  fails.delete(ip);
  audit(req, 'login', 'owner');
  res.json({ token: makeToken('owner') });
});

const auth = (req, res, next) => {
  const h = req.headers.authorization || '';
  const account = accountFor(verifyToken(h.startsWith('Bearer ') ? h.slice(7) : ''));
  if (!account) return res.status(401).json({ error: 'Unauthorized' });
  req.account = account;
  next();
};
const requireOwner = (req, res, next) => (req.account?.isOwner ? next() : res.status(403).json({ error: 'Only the owner can do that.' }));

// Change the sign-in password. You type both the current and new one straight into the page;
// Pi Hub never shows or stores the plain text, only a fresh salted hash. Existing sign-ins (this
// device, the side panel, other devices you're already signed into) keep working, since their
// tokens aren't tied to the password itself.
app.post('/api/account/password', auth, (req, res) => {
  const b = req.body || {};
  const current = String(b.current ?? ''), next = String(b.newPassword ?? '');
  const target = req.account.isOwner ? cfg : (cfg.members || []).find((m) => m.id === req.account.id);
  if (!target) return res.status(404).json({ error: 'Account no longer exists.' });
  const ok = crypto.timingSafeEqual(Buffer.from(scryptHash(current, target.salt), 'hex'), Buffer.from(target.passwordHash, 'hex'));
  if (!ok) { audit(req, 'password_change_failed', req.account.name); return res.status(403).json({ error: 'Your current password is wrong.' }); }
  if (next.length < 4) return res.status(400).json({ error: 'Choose a new password at least 4 characters long.' });
  const salt = crypto.randomBytes(16).toString('hex');
  target.salt = salt;
  target.passwordHash = scryptHash(next, salt);
  saveConfig(cfg);
  audit(req, 'password_changed', req.account.name);
  res.json({ ok: true });
});

const publicHost = (h) => ({ ...h, secret: undefined, hasSecret: !!h.secret, pin: undefined, hasPin: !!h.pin });
const slug = () => crypto.randomBytes(5).toString('hex');

app.get('/api/hosts', auth, (req, res) => res.json(cfg.hosts.filter((h) => hostVisible(req.account, h)).map(publicHost)));
// No sign-in needed -- just the bare inventory (name, address, kind of device) for picking a
// device in a tool like PiScreen, never a secret or a username. Pi Hub itself is only reachable
// over Doug's own Tailscale network, so this doesn't put anything sensitive on the open internet.
app.get('/api/public/hosts', (_req, res) => res.json(cfg.hosts.map((h) => ({ id: h.id, name: h.name, host: h.host, os: h.os || null }))));

// Free, no-key, no-signup geocoding for the "street address" a host can be given directly -- no
// Google account or billing needed, since Doug just wants to type where a Pi actually is rather
// than have it guessed. Nominatim's usage policy just asks for an identifying User-Agent and a
// light touch; this only runs when a host's address is added or changed, never on every Locate.
async function geocodeAddress(q) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`, {
    headers: { 'User-Agent': 'PiHub self-hosted gateway (https://github.com/KRAN-K/PiHub)' }, signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => null);
  if (!Array.isArray(j) || !j[0]) throw new Error('Could not find that address on the map. Try adding the city and state.');
  return { lat: Number(j[0].lat), lon: Number(j[0].lon) };
}
app.post('/api/hosts', auth, requireOwner, async (req, res) => {
  const b = req.body || {};
  const host = String(b.host || '').trim();
  if (!host || /[\s/]/.test(host)) return res.status(400).json({ error: 'Invalid host' });
  const existing = cfg.hosts.find((h) => h.id === b.id);
  const rec = existing ? { ...existing } : { id: slug() };
  Object.assign(rec, {
    name: String(b.name || host).slice(0, 60),
    host,
    sshPort: Number(b.sshPort) || 22,
    vncPort: Number(b.vncPort) || 5900,
    username: String(b.username || '').slice(0, 64),
    authType: ['password', 'key', 'prompt'].includes(b.authType) ? b.authType : 'prompt',
  });
  if (['pi', 'android', 'windows'].includes(b.os)) rec.os = b.os;
  if ('noPin' in b) {
    rec.theftWatch = !b.noPin;
    // turning "never require a PIN" on unlocks it right away, same as removing the main PIN does
    if (b.noPin) { delete rec.locked; delete rec.pin; delete rec.autoLocked; delete rec.autoLockedAt; }
  }
  if ('deviceType' in b) { const t = String(b.deviceType || '').trim().slice(0, 30); if (t) rec.deviceType = t; else delete rec.deviceType; }
  if ('knownAddress' in b) {
    const addr = String(b.knownAddress || '').trim().slice(0, 200);
    if (!addr) { delete rec.knownAddress; delete rec.addrLat; delete rec.addrLon; delete rec.addrConfirmedIp; }
    else if (addr !== rec.knownAddress) {
      try { const g = await geocodeAddress(addr); rec.knownAddress = addr; rec.addrLat = g.lat; rec.addrLon = g.lon; delete rec.addrConfirmedIp; }
      catch (e) { return res.status(400).json({ error: e.message }); }
    }
  }
  if (rec.authType === 'prompt') delete rec.secret;
  else if (b.secret) rec.secret = encrypt(String(b.secret)); // blank keeps the old secret
  else if (!rec.secret) return res.status(400).json({ error: 'Enter the password or private key to save, or choose "Ask every time".' });
  if (existing) cfg.hosts[cfg.hosts.indexOf(existing)] = rec; else cfg.hosts.push(rec);
  saveConfig(cfg);
  audit(req, existing ? 'host_edited' : 'host_added', rec.name);
  res.json(publicHost(rec));
});

// Save the order of the host cards: body {ids:[...]}. Unknown ids are ignored; hosts not listed keep their place at the end.
app.post('/api/hosts/order', auth, requireOwner, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const byId = new Map(cfg.hosts.map((h) => [h.id, h]));
  const next = [];
  for (const id of ids) { const h = byId.get(id); if (h && !next.includes(h)) next.push(h); }
  for (const h of cfg.hosts) if (!next.includes(h)) next.push(h);
  cfg.hosts = next;
  saveConfig(cfg);
  res.sendStatus(204);
});

app.delete('/api/hosts/:id', auth, requireOwner, (req, res) => {
  const h = cfg.hosts.find((x) => x.id === req.params.id);
  cfg.hosts = cfg.hosts.filter((x) => x.id !== req.params.id);
  saveConfig(cfg);
  audit(req, 'host_deleted', h?.name || req.params.id);
  res.sendStatus(204);
});

app.get('/api/services', auth, (_req, res) => res.json(cfg.services)); // just links, not per-card secrets, so no visibility boundary needed

app.post('/api/services', auth, requireOwner, (req, res) => {
  const b = req.body || {};
  let url;
  try { url = new URL(String(b.url)); } catch { return res.status(400).json({ error: 'Invalid URL' }); }
  if (!['http:', 'https:'].includes(url.protocol)) return res.status(400).json({ error: 'http(s) only' });
  const existing = cfg.services.find((s) => s.id === b.id);
  const rec = existing || { id: slug() };
  Object.assign(rec, { name: String(b.name || url.host).slice(0, 60), url: url.href });
  if (!existing) cfg.services.push(rec);
  saveConfig(cfg);
  res.json(rec);
});

app.delete('/api/services/:id', auth, requireOwner, (req, res) => {
  cfg.services = cfg.services.filter((s) => s.id !== req.params.id);
  saveConfig(cfg);
  res.sendStatus(204);
});


// ---------- SFTP ----------
const sftpSessions = new Map(); // id -> {conn, sftp, hostId, timer}
const SFTP_IDLE_MS = 10 * 60_000;
function touch(s, id) {
  clearTimeout(s.timer);
  s.timer = setTimeout(() => closeSftp(id), SFTP_IDLE_MS);
}
function closeSftp(id) {
  const s = sftpSessions.get(id);
  if (!s) return;
  clearTimeout(s.timer);
  try { s.conn.end(); } catch {}
  sftpSessions.delete(id);
}
const sftpAuth = (req, res, next) => {
  const s = sftpSessions.get(req.params.sid);
  if (!s) return res.status(404).json({ error: 'SFTP session expired' });
  touch(s, req.params.sid);
  req.sftp = s.sftp;
  next();
};
const cb = (res, okFn) => (err, v) => (err ? res.status(400).json({ error: err.message }) : okFn ? okFn(v) : res.sendStatus(204));
const rpath = (p) => String(p || '.');

app.post('/api/sftp/open', auth, (req, res) => {
  const b = req.body || {};
  const host = cfg.hosts.find((h) => h.id === b.hostId);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const opts = { host: host.host, port: host.sshPort, username: b.username || host.username, readyTimeout: 15000, keepaliveInterval: 20000 };
  try {
    if (host.authType === 'prompt') { if (b.privateKey) opts.privateKey = b.privateKey; else opts.password = b.password; }
    else if (host.authType === 'key') opts.privateKey = decrypt(host.secret);
    else opts.password = decrypt(host.secret);
  } catch { return res.status(500).json({ error: 'Could not decrypt saved credentials' }); }
  const conn = new SSHClient();
  let done = false;
  const fail = (m) => { if (!done) { done = true; try { conn.end(); } catch {} res.status(400).json({ error: m }); } };
  conn.on('error', (e) => fail(e.message));
  conn.on('ready', () => conn.sftp((err, sftp) => {
    if (err) return fail(err.message);
    done = true;
    const id = crypto.randomBytes(12).toString('hex');
    const s = { conn, sftp, hostId: host.id };
    sftpSessions.set(id, s);
    touch(s, id);
    conn.on('close', () => sftpSessions.delete(id));
    audit(req, 'sftp_opened', host.name);
    sftp.realpath('.', (e, home) => res.json({ sid: id, home: e ? '/' : home }));
  }));
  try { conn.connect(opts); } catch (e) { fail(e.message); }
});

app.delete('/api/sftp/:sid', auth, (req, res) => { closeSftp(req.params.sid); res.sendStatus(204); });

app.get('/api/sftp/:sid/list', auth, sftpAuth, (req, res) => {
  const dir = rpath(req.query.path);
  req.sftp.readdir(dir, cb(res, (list) => req.sftp.realpath(dir, (e, abs) => res.json({
    path: e ? dir : abs,
    entries: list
      .map((f) => ({ name: f.filename, dir: f.attrs.isDirectory(), link: f.attrs.isSymbolicLink(), size: f.attrs.size, mtime: f.attrs.mtime * 1000 }))
      .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name)),
  }))));
});

app.get('/api/sftp/:sid/download', auth, sftpAuth, (req, res) => {
  const p = rpath(req.query.path);
  req.sftp.stat(p, (err, st) => {
    if (err) return res.status(400).json({ error: err.message });
    if (st.isDirectory()) return res.status(400).json({ error: 'Cannot download a folder' });
    res.setHeader('Content-Length', st.size);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.posix.basename(p))}`);
    const rs = req.sftp.createReadStream(p);
    rs.on('error', () => res.destroy());
    res.on('close', () => rs.destroy());
    rs.pipe(res);
  });
});

// Raw-body upload: PUT /api/sftp/:sid/upload?path=/full/remote/path (up to 512 MB)
app.put('/api/sftp/:sid/upload', auth, sftpAuth, (req, res) => {
  const p = rpath(req.query.path);
  const limit = 512 * 1024 * 1024;
  let size = 0, aborted = false;
  const ws = req.sftp.createWriteStream(p, { mode: 0o644 });
  ws.on('error', (e) => { if (!res.headersSent) res.status(400).json({ error: e.message }); });
  ws.on('close', () => { if (!aborted && !res.headersSent) res.sendStatus(204); });
  req.on('data', (c) => { size += c.length; if (size > limit && !aborted) { aborted = true; ws.destroy(); res.status(413).json({ error: 'File too large (512 MB max)' }); req.destroy(); } });
  req.on('aborted', () => { aborted = true; ws.destroy(); });
  req.pipe(ws);
});

app.post('/api/sftp/:sid/mkdir', auth, sftpAuth, (req, res) => req.sftp.mkdir(rpath(req.body?.path), cb(res)));
app.post('/api/sftp/:sid/rename', auth, sftpAuth, (req, res) => req.sftp.rename(rpath(req.body?.from), rpath(req.body?.to), cb(res)));
app.post('/api/sftp/:sid/delete', auth, sftpAuth, (req, res) => {
  const p = rpath(req.body?.path);
  if (p === '/' || p === '.' || p === '') return res.status(400).json({ error: 'Refusing to delete that path' });
  req.sftp.stat(p, (err, st) => {
    if (err) return res.status(400).json({ error: err.message });
    (st.isDirectory() ? req.sftp.rmdir : req.sftp.unlink).call(req.sftp, p, cb(res)); // folders must be empty
  });
});





// Latest Android app and Windows installer come from the GitHub release (the Pi must have internet access).
// The APK for this gateway's own version (no GitHub API call needed).
app.get('/install/PiHub.apk', (_req, res) => res.redirect(`https://github.com/KRAN-K/PiHub/releases/download/v${VERSION}/PiHub-v${VERSION}.apk`));
app.get('/install/PiHub-FixSSH.apk', (_req, res) => res.redirect(`https://github.com/KRAN-K/PiHub/releases/download/v${VERSION}/PiHub-FixSSH-v${VERSION}.apk`));
// These exes are named with their version in the GitHub release (e.g. PiScreen-v3.10.exe), same
// as the APKs, so a download shows you which build you got. The exact versioned name changes
// every release, so this looks it up at request time rather than guessing it from this Pi's own
// (possibly outdated) version -- that mismatch is exactly what caused a 404 before this existed.
async function redirectVersionedExe(prefix, res) {
  try {
    const r = await fetch('https://api.github.com/repos/KRAN-K/PiHub/releases/latest', {
      headers: { 'User-Agent': 'PiHub self-hosted gateway (https://github.com/KRAN-K/PiHub)' }, signal: AbortSignal.timeout(8000),
    });
    const rel = await r.json();
    const asset = (rel.assets || []).find((a) => a.name.startsWith(prefix) && a.name.endsWith('.exe'));
    if (!asset) throw new Error('not found in latest release');
    res.redirect(asset.browser_download_url);
  } catch {
    res.redirect(`https://github.com/KRAN-K/PiHub/releases/latest/download/${prefix}.exe`); // last-resort fallback to the old bare name
  }
}
app.get('/install/PiHub-Setup.exe', (_req, res) => redirectVersionedExe('PiHub-Setup', res));
app.get('/install/PiHub-FixLogin.exe', (_req, res) => redirectVersionedExe('PiHub-FixLogin', res));
app.get('/install/PiScreen.exe', (_req, res) => redirectVersionedExe('PiScreen', res));

// ---------- installer downloads (public scripts, no secrets) ----------
const INSTALL_FILES = ['Install-PiHub.desktop', 'pihub-pi.sh', 'pihub-android.sh', 'pihub-fix-ssh-widget.sh', 'pihub-fixlogin.sh', 'pihub-android-kit.ps1', 'pihub-android-keyfix.ps1', 'Install-Android-Pi.cmd', 'Fix-Android-Key.cmd'];
app.get('/install/:file', (req, res) => {
  const f = req.params.file;
  if (!INSTALL_FILES.includes(f)) return res.sendStatus(404);
  res.setHeader('Content-Disposition', `attachment; filename="${f}"`);
  res.type('text/plain');
  res.sendFile(path.join(__dirname, '..', 'install', f), (err) => { if (err && !res.headersSent) res.sendStatus(404); });
});


// ---------- update the Pi from the app ----------
// Runs a fixed list of commands (no user input) in the repo this gateway runs from,
// then exits so systemd restarts it on the new code. Requires a signed-in session.
const ROOT = path.resolve(__dirname, '..');
let updateJob = { state: 'idle', log: '' };
const runCmd = (cmd, args, cwd, timeout = 300000) => new Promise((resolve, reject) => {
  const env = { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH || ''}`, CI: '1' };
  execFile(cmd, args, { cwd, env, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
    updateJob.log += `$ ${cmd} ${args.join(' ')}\n${stdout}${stderr}`.slice(-4000) + '\n';
    updateJob.log = updateJob.log.slice(-6000);
    err ? reject(new Error((stderr || err.message).toString().trim().split('\n').slice(-3).join(' '))) : resolve();
  });
});
app.post('/api/update-pi', auth, requireOwner, (req, res) => {
  if (updateJob.state === 'running') return res.json({ started: false, state: 'running' });
  if (!fs.existsSync(path.join(ROOT, '.git'))) return res.status(400).json({ error: 'This gateway was not installed from git, so it cannot update itself.' });
  updateJob = { state: 'running', log: '', from: VERSION };
  audit(req, 'update_started', 'from ' + VERSION);
  res.json({ started: true });
  (async () => {
    const npm = path.join(path.dirname(process.execPath), 'npm');
    try {
      // This update script's own earlier npm install steps can leave package-lock.json
      // (or similar) locally modified, which then blocks the next pull with "local changes
      // would be overwritten by merge". The Pi is never meant to hold real local edits —
      // GitHub is the source of truth — so discard any tracked-file drift before pulling.
      await runCmd('git', ['checkout', '--', '.'], ROOT, 30000);
      await runCmd('git', ['pull', '--ff-only'], ROOT, 120000);
      await runCmd(npm, ['install', '--omit=dev', '--no-audit', '--no-fund'], path.join(ROOT, 'gateway'));
      await runCmd(npm, ['install', '--no-audit', '--no-fund'], path.join(ROOT, 'web'));
      await runCmd(npm, ['run', 'build'], path.join(ROOT, 'web'));
      updateJob.state = 'restarting';
      setTimeout(() => process.exit(1), 1500); // systemd (Restart=on-failure) starts the new version
    } catch (e) { updateJob.state = 'failed'; updateJob.error = e.message; }
  })();
});
app.get('/api/update-pi/status', auth, (_req, res) => res.json({ state: updateJob.state, error: updateJob.error, log: updateJob.log }));


// ---------- rename the actual device ----------
// Changes the OS hostname, the 127.0.1.1 line in /etc/hosts and the Tailscale machine name.
// Needs a saved password (used for sudo). Refused for the machine running this gateway,
// because its Tailscale name is part of the address you open Pi Hub with.
const isGatewayHost = (h) => {
  const a = h.host.toLowerCase();
  if (['127.0.0.1', 'localhost', '::1', os.hostname().toLowerCase()].includes(a)) return true;
  return Object.values(os.networkInterfaces()).flat().some((i) => i && i.address === a);
};
app.post('/api/hosts/:id/rename', auth, requireOwner, (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const name = String(req.body?.newName || '').trim().toLowerCase();
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'Tick the confirmation box first' });
  if (!/^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/.test(name)) return res.status(400).json({ error: 'Use letters, numbers and dashes only (no spaces), up to 32 characters' });
  if (isGatewayHost(host)) return res.status(400).json({ error: 'This is the Pi that runs Pi Hub. Renaming it would change the address you open Pi Hub with, so it is blocked here.' });
  if (host.authType !== 'password' || !host.secret) return res.status(400).json({ error: 'Save this host\'s password first (the rename needs sudo)' });
  let pw; try { pw = decrypt(host.secret); } catch { return res.status(500).json({ error: 'Could not decrypt saved credentials' }); }
  const script = `OLD=$(hostname); hostnamectl set-hostname ${name} && ` +
    `{ if grep -q '^127.0.1.1' /etc/hosts; then sed -i 's/^127\\.0\\.1\\.1.*/127.0.1.1\\t${name}/' /etc/hosts; else echo '127.0.1.1 ${name}' >> /etc/hosts; fi; } && ` +
    `{ if command -v tailscale >/dev/null 2>&1; then tailscale set --hostname=${name}; fi; } && echo "RENAMED $OLD ${name}"`;
  const cmd = `sudo -S -p '' sh -c ${JSON.stringify(script)}`.replace(/\$/g, '\\$').replace(/\\\$\(hostname\)/, '\\$(hostname)');
  const conn = new SSHClient();
  let done = false;
  const finish = (code, body) => { if (done) return; done = true; clearTimeout(timer); try { conn.end(); } catch {} res.status(code).json(body); };
  const timer = setTimeout(() => finish(504, { error: 'Timed out' }), 30000);
  conn.on('error', (e) => finish(502, { error: e.message }));
  conn.on('ready', () => conn.exec(cmd, (err, stream) => {
    if (err) return finish(502, { error: err.message });
    let out = '', errOut = '';
    stream.on('data', (d) => { out += d; });
    stream.stderr.on('data', (d) => { errOut += d; });
    stream.on('close', (code) => {
      if (code === 0 && out.includes('RENAMED')) { statsCache.delete(host.id); finish(200, { ok: true, newName: name }); }
      else finish(500, { error: (errOut || out || 'The rename did not complete').toString().trim().split('\n').slice(-2).join(' ') });
    });
    stream.write(pw + '\n');
  }));
  try { conn.connect({ host: host.host, port: host.sshPort, username: host.username, password: pw, readyTimeout: 10000 }); } catch (e) { finish(502, { error: e.message }); }
});

// ---------- self-enrollment (new devices add themselves) ----------
// The gateway listens on loopback and is only reachable through your Tailscale
// route, so only devices on your tailnet can call this. A device may only register
// its own Tailscale address, and no credentials are stored: you save the password
// later with Edit if you want the status line.
const isTailnetV4 = (a) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(a);
let enrollTimes = [];
app.post('/api/enroll', (req, res) => {
  const now = Date.now();
  enrollTimes = enrollTimes.filter((t) => now - t < 60000);
  if (enrollTimes.length >= 20) return res.status(429).json({ error: 'Too many requests' });
  enrollTimes.push(now);
  const b = req.body || {};
  const host = String(b.host || '').trim();
  if (!isTailnetV4(host)) return res.status(400).json({ error: 'host must be a Tailscale address (100.x.x.x)' });
  const caller = String(req.ip || '').replace(/^::ffff:/, '');
  if (isTailnetV4(caller) && caller !== host) return res.status(403).json({ error: 'A device can only add itself' });
  const os = ['pi', 'android', 'windows'].includes(b.os) ? b.os : 'pi';
  const clean = (v, n) => String(v || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);
  let rec = cfg.hosts.find((h) => h.host === host);
  const isNew = !rec;
  if (isNew) {
    if (cfg.hosts.length >= 50) return res.status(400).json({ error: 'Too many hosts' });
    rec = { id: slug(), authType: 'prompt' };
    cfg.hosts.push(rec);
  }
  Object.assign(rec, {
    name: isNew ? clean(b.name, 60) || host : rec.name,
    host,
    sshPort: Number(b.sshPort) || rec.sshPort || 22,
    vncPort: Number(b.vncPort) || rec.vncPort || 5900,
    username: clean(b.username, 64) || rec.username || '',
    os,
  });
  saveConfig(cfg);
  res.json({ ok: true, added: isNew, name: rec.name });
});

app.get('/api/whoami', auth, (req, res) => res.json({ ip: String(req.ip || '').replace(/^::ffff:/, ''), account: req.account }));

// ---------- members ----------
// Extra sign-ins the owner can hand out, each limited to the host cards the owner picked for them.
const publicMember = (m) => ({ id: m.id, username: m.username, name: m.name, allowedHostIds: m.allowedHostIds || [] });
app.get('/api/members', auth, requireOwner, (_req, res) => res.json((cfg.members || []).map(publicMember)));
app.post('/api/members', auth, requireOwner, (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  if (!/^[A-Za-z0-9_.-]{2,30}$/.test(username)) return res.status(400).json({ error: 'Usernames are 2 to 30 characters: letters, numbers, dots, dashes, underscores.' });
  cfg.members = cfg.members || [];
  const existing = cfg.members.find((m) => m.id === b.id);
  if (cfg.members.some((m) => m !== existing && m.username.toLowerCase() === username.toLowerCase())) return res.status(400).json({ error: 'That username is already taken.' });
  const rec = existing ? { ...existing } : { id: slug() };
  rec.username = username;
  rec.name = String(b.name || username).slice(0, 60);
  rec.allowedHostIds = Array.isArray(b.allowedHostIds) ? b.allowedHostIds.map(String).filter((id) => cfg.hosts.some((h) => h.id === id)) : (existing?.allowedHostIds || []);
  if (b.password) {
    if (String(b.password).length < 4) return res.status(400).json({ error: 'Choose a password at least 4 characters long.' });
    const salt = crypto.randomBytes(16).toString('hex');
    rec.salt = salt;
    rec.passwordHash = scryptHash(String(b.password), salt);
  } else if (!existing) return res.status(400).json({ error: 'Set a password for the new member.' });
  if (existing) cfg.members[cfg.members.indexOf(existing)] = rec; else cfg.members.push(rec);
  saveConfig(cfg);
  audit(req, existing ? 'member_edited' : 'member_added', rec.name);
  res.json(publicMember(rec));
});
app.delete('/api/members/:id', auth, requireOwner, (req, res) => {
  const m = (cfg.members || []).find((x) => x.id === req.params.id);
  cfg.members = (cfg.members || []).filter((x) => x.id !== req.params.id);
  saveConfig(cfg);
  audit(req, 'member_deleted', m?.name || req.params.id);
  res.sendStatus(204);
});

// Who signed in, from what device, and what they did. One shared password, so "who" is really
// "which device" — there are no separate named accounts.
app.get('/api/audit', auth, requireOwner, (_req, res) => res.json({ entries: readAudit(500) }));
app.delete('/api/audit', auth, requireOwner, (req, res) => { try { fs.writeFileSync(AUDIT_FILE, ''); } catch {} audit(req, 'audit_log_cleared'); res.sendStatus(204); });


// ---------- PIN code: auto lock + locking cards ----------
const pinHash = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
const pinTries = { n: 0, until: 0 };
function pinMatch(pin, rec) {
  if (!rec) return false;
  const a = Buffer.from(pinHash(pin, rec.salt), 'hex'), b = Buffer.from(rec.hash, 'hex');
  return crypto.timingSafeEqual(a, b);
}
// The main PIN always works; a card's own PIN works for that card.
function pinOk(pin, host) {
  if (Date.now() < pinTries.until) return false;
  const ok = pinMatch(pin, cfg.pin) || (host && pinMatch(pin, host.pin));
  if (ok) pinTries.n = 0; else if (++pinTries.n >= 5) { pinTries.n = 0; pinTries.until = Date.now() + 60_000; }
  return ok;
}
const pinWait = () => (Date.now() < pinTries.until ? Math.ceil((pinTries.until - Date.now()) / 1000) : 0);
const LOCKED_MSG = 'This card is locked. Enter your PIN code to unlock it.';

app.post('/api/pin/set', auth, requireOwner, (req, res) => {
  const b = req.body || {}, pin = String(b.pin || '');
  if (!/^\d{4,12}$/.test(pin)) return res.status(400).json({ error: 'The PIN code must be 4 to 12 digits.' });
  if (cfg.pin && !pinOk(String(b.current || ''), null)) return res.status(403).json({ error: pinWait() ? `Too many wrong tries. Wait ${pinWait()} seconds.` : 'The current PIN code is wrong.' });
  const salt = crypto.randomBytes(16).toString('hex');
  cfg.pin = { salt, hash: pinHash(pin, salt) };
  saveConfig(cfg);
  audit(req, 'pin_set');
  res.json({ ok: true });
});
app.post('/api/pin/remove', auth, requireOwner, (req, res) => {
  if (!cfg.pin) return res.json({ ok: true });
  if (!pinOk(String((req.body || {}).current || ''), null)) return res.status(403).json({ error: pinWait() ? `Too many wrong tries. Wait ${pinWait()} seconds.` : 'The PIN code is wrong.' });
  delete cfg.pin;
  for (const h of cfg.hosts) if (!h.pin) delete h.locked; // without the main PIN, cards that have no PIN of their own could not be unlocked again
  saveConfig(cfg);
  audit(req, 'pin_removed');
  res.json({ ok: true });
});
app.post('/api/pin/check', auth, (req, res) => {
  if (!cfg.pin) return res.json({ ok: true });
  const ok = pinOk(String((req.body || {}).pin || ''), null);
  res.json({ ok, wait: pinWait() });
});

// Lock a card: Pi Hub refuses Terminal, Files and Desktop for it until the PIN is entered.
// Also asks the device to lock its own screen (best effort; needs a saved password or key).
const SCREEN_LOCK = {
  // lock-sessions (plural) locks every active session on the box, not just the one Pi Hub's own
  // SSH exec happens to be attached to -- closer to "someone may have walked off with this Pi"
  // than to "lock the one desktop session". It only marks existing sessions locked; it does not
  // touch new logins, so Unlock (which needs its own fresh SSH session) is never blocked by it.
  pi: 'loginctl lock-sessions 2>&1; echo pihub-lock-sent',
  android: 'su -c "input keyevent KEYCODE_SLEEP" 2>&1; echo pihub-lock-sent',
};
// ---- lock-screen pictures: built in (gateway/lockscreens) plus ones you upload ----
const LOCK_BUILTIN = path.join(__dirname, 'lockscreens');
const LOCK_UPLOADS = path.join(DATA_DIR, 'lockimages');
fs.mkdirSync(LOCK_UPLOADS, { recursive: true });
if (!Array.isArray(cfg.lockImages)) cfg.lockImages = [];
const LOCK_CATS = ['funny', 'serious', 'scary', 'mine'];
const nice = (s) => s.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
function lockImageList() {
  const out = [];
  try {
    for (const f of fs.readdirSync(LOCK_BUILTIN).sort()) {
      const m = /^(funny|serious|scary)-([a-z0-9-]+)\.png$/.exec(f);
      if (m) out.push({ id: 'b-' + m[1] + '-' + m[2], cat: m[1], name: nice(m[2]), builtin: true });
    }
  } catch {}
  for (const u of cfg.lockImages) out.push({ id: u.id, cat: u.cat, name: u.name, builtin: false });
  return out;
}
function lockImagePath(id) {
  id = String(id || '');
  let p = null;
  if (/^b-(funny|serious|scary)-[a-z0-9-]+$/.test(id)) p = path.join(LOCK_BUILTIN, id.slice(2) + '.png');
  else if (/^u-[a-f0-9]{8,32}$/.test(id) && cfg.lockImages.some((u) => u.id === id)) p = path.join(LOCK_UPLOADS, id + '.png');
  return p && fs.existsSync(p) ? p : null;
}
app.get('/api/lockimages', auth, (_req, res) => res.json({ images: lockImageList(), current: cfg.settings.lockImage || '' }));
app.get('/api/lockimages/:id', auth, (req, res) => {
  const p = lockImagePath(req.params.id);
  if (!p) return res.status(404).json({ error: 'Unknown picture' });
  res.type('png').set('Cache-Control', 'private, max-age=3600').sendFile(p);
});
app.post('/api/lockimages', auth, requireOwner, (req, res) => {
  const b = req.body || {};
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.data || ''));
  if (!m) return res.status(400).json({ error: 'Send a PNG picture.' });
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > 6 * 1024 * 1024) return res.status(400).json({ error: 'That picture is too big (6 MB max).' });
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return res.status(400).json({ error: 'That is not a PNG picture.' });
  if (cfg.lockImages.length >= 40) return res.status(400).json({ error: 'You have 40 uploaded pictures. Delete one first.' });
  const id = 'u-' + crypto.randomBytes(6).toString('hex');
  fs.writeFileSync(path.join(LOCK_UPLOADS, id + '.png'), buf, { mode: 0o600 });
  cfg.lockImages.push({ id, cat: 'mine', name: String(b.name || 'My picture').replace(/[^\w .-]/g, '').trim().slice(0, 40) || 'My picture' });
  saveConfig(cfg);
  res.json({ ok: true, id });
});
app.delete('/api/lockimages/:id', auth, requireOwner, (req, res) => {
  const i = cfg.lockImages.findIndex((u) => u.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Only pictures you uploaded can be deleted.' });
  try { fs.unlinkSync(path.join(LOCK_UPLOADS, req.params.id + '.png')); } catch {}
  cfg.lockImages.splice(i, 1);
  if (cfg.settings.lockImage === req.params.id) delete cfg.settings.lockImage;
  saveConfig(cfg); res.json({ ok: true });
});

// Show the picture on a Pi's own screen and lock it. Raspberry Pi OS has no lock screen,
// so this installs swaylock (Wayland) or i3lock (X11) the first time. The Pi's login password
// is the only way back in at the Pi; Pi Hub unlocks it remotely with Unlock.
const PI_UPLOAD = 'cat > "$HOME/.pihub-lock.png.tmp" && mv "$HOME/.pihub-lock.png.tmp" "$HOME/.pihub-lock.png" && echo pihub-up';
const PI_SHOW = `read -r PW
sd(){ if [ -n "$PW" ]; then printf '%s\\n' "$PW" | sudo -S -p '' "$@"; else sudo -n "$@"; fi; }
IMG="$HOME/.pihub-lock.png"; [ -s "$IMG" ] || { echo pihub-noimage; exit 0; }
export XDG_RUNTIME_DIR=/run/user/$(id -u)
pkill -x swaylock 2>/dev/null; pkill -x i3lock 2>/dev/null
W=$(ls "$XDG_RUNTIME_DIR" 2>/dev/null | grep -m1 '^wayland-[0-9]*$')
if [ -n "$W" ]; then
  export WAYLAND_DISPLAY=$W
  command -v swaylock >/dev/null 2>&1 || sd apt-get install -y swaylock >/dev/null 2>&1
  command -v swaylock >/dev/null 2>&1 || { echo pihub-nolocker; exit 0; }
  swaylock -f -F -s fill -c 000000 -i "$IMG" >/tmp/pihub-lock.log 2>&1
  sleep 1
  pgrep -x swaylock >/dev/null && echo pihub-locked || echo "pihub-failed $(tail -1 /tmp/pihub-lock.log)"
elif [ -e /tmp/.X11-unix/X0 ]; then
  export DISPLAY=:0; [ -f "$HOME/.Xauthority" ] && export XAUTHORITY="$HOME/.Xauthority"
  command -v i3lock >/dev/null 2>&1 || sd apt-get install -y i3lock >/dev/null 2>&1
  command -v i3lock >/dev/null 2>&1 || { echo pihub-nolocker; exit 0; }
  i3lock -i "$IMG" -c 000000 >/tmp/pihub-lock.log 2>&1
  sleep 1
  pgrep -x i3lock >/dev/null && echo pihub-locked || echo "pihub-failed $(tail -1 /tmp/pihub-lock.log)"
else echo pihub-nodisplay; fi`;
const PI_HIDE = 'pkill -x swaylock 2>/dev/null; pkill -x i3lock 2>/dev/null; echo pihub-unlocked';
function piShowNote(out) {
  if (/pihub-locked/.test(out)) return { tried: true, shown: true };
  if (/pihub-nolocker/.test(out)) return { tried: false, note: 'Could not install the lock program on that Pi (it needs the Pi password saved on the card, or passwordless sudo).' };
  if (/pihub-nodisplay/.test(out)) return { tried: false, note: 'No desktop is running on that Pi, so there was no screen to lock.' };
  if (/pihub-failed/.test(out)) return { tried: false, note: 'The Pi would not lock its screen: ' + out.split('pihub-failed')[1].trim().slice(0, 90) };
  return { tried: false, note: 'The Pi did not confirm the lock.' };
}
async function lockHost(host, screenWanted, imageId) {
  host.locked = true;
  for (const [sid, v] of sftpSessions) if (v.hostId === host.id) closeSftp(sid);
  let screen = { tried: false };
  if (screenWanted) {
    const kind = host.os === 'android' ? 'android' : host.os === 'windows' ? 'windows' : 'pi';
    const img = imageId ? lockImagePath(imageId) : null;
    if (kind === 'windows') screen = { tried: false, note: 'Windows PCs cannot be locked from here.' };
    else if (!host.secret) screen = { tried: false, note: 'No password or key is saved for this card, so the device screen was not touched.' };
    else if (kind === 'pi' && img) {
      try {
        await runOnHost(host, PI_UPLOAD, 20000, fs.readFileSync(img));
        const pw = host.authType === 'password' ? decrypt(host.secret) : '';
        const out = await runOnHost(host, PI_SHOW, 90000, pw + '\n');
        screen = piShowNote(out);
        if (screen.shown) host.screenLocked = true;
      } catch (e) { screen = { tried: false, note: 'Could not reach the device to lock its screen: ' + String(e.message || e).slice(0, 80) }; }
    }
    // Android has no desktop lock program of its own, so a chosen picture is shown full-screen
    // and made to block taps through the same overlay used for the corner cover badge.
    else if (kind === 'android' && img) {
      try {
        await runOnHost(host, ALOCK_PUSH, 15000, fs.readFileSync(img));
        const out = await runOnHost(host, ALOCK_SHOW, 15000);
        if (/pihub-lock-done/.test(out) && !/Unable to find service|not installed|ClassNotFoundException/i.test(out)) { screen = { tried: true, shown: true }; host.screenLocked = true; }
        else screen = { tried: false, note: 'Could not show the cover picture on that box (the Pi Hub app there may need updating, or is not rooted).' };
      } catch (e) { screen = { tried: false, note: 'Could not reach the device to lock its screen: ' + String(e.message || e).slice(0, 80) }; }
    }
    else if (kind === 'pi') { try { await runOnHost(host, SCREEN_LOCK.pi, 8000); screen = { tried: true }; } catch (e) { screen = { tried: false, note: 'Could not reach the device to lock its screen: ' + String(e.message || e).slice(0, 80) }; } }
    else { try { await runOnHost(host, SCREEN_LOCK.android, 8000); screen = { tried: true, note: 'Pick a picture to cover the whole screen instead of just sleeping it.' }; } catch (e) { screen = { tried: false, note: 'Could not reach the device to lock its screen: ' + String(e.message || e).slice(0, 80) }; } }
    if (imageId && lockImagePath(imageId)) cfg.settings.lockImage = imageId;
  }
  return screen;
}
// ---- top-right cover picture on an Android box (while you're using Desktop) ----
// Android's own screen-sharing chip in the status bar cannot be hidden by any app; this only
// puts a picture in the corner below it, toggled on and off from a card button.
const BADGE_DIR = '/sdcard/Android/data/app.pct.pihub/files';
const BADGE_PUSH = `cat > "$HOME/.pihub-badge.png.tmp" && su -c "mkdir -p '${BADGE_DIR}' && cp '$HOME/.pihub-badge.png.tmp' '${BADGE_DIR}/pihub-badge.png' && chmod 644 '${BADGE_DIR}/pihub-badge.png'" && rm -f "$HOME/.pihub-badge.png.tmp" && echo pihub-up`;
const BADGE_SHOW = `su -c "cmd appops set app.pct.pihub SYSTEM_ALERT_WINDOW allow; am startservice -n app.pct.pihub/.OverlayService --es action show --es path '${BADGE_DIR}/pihub-badge.png'" 2>&1; echo pihub-badge-done`;
const BADGE_HIDE = `su -c "am startservice -n app.pct.pihub/.OverlayService --es action hide" 2>&1; echo pihub-badge-done`;
// Full-screen, tap-blocking version of the same overlay, used by Lock on Android boxes.
const ALOCK_PUSH = `cat > "$HOME/.pihub-alock.png.tmp" && su -c "mkdir -p '${BADGE_DIR}' && cp '$HOME/.pihub-alock.png.tmp' '${BADGE_DIR}/pihub-lockscreen.png' && chmod 644 '${BADGE_DIR}/pihub-lockscreen.png'" && rm -f "$HOME/.pihub-alock.png.tmp" && echo pihub-up`;
const ALOCK_SHOW = `su -c "cmd appops set app.pct.pihub SYSTEM_ALERT_WINDOW allow; am startservice -n app.pct.pihub/.OverlayService --es action show --es path '${BADGE_DIR}/pihub-lockscreen.png' --ez fullscreen true --ez block true" 2>&1; echo pihub-lock-done`;
const ALOCK_HIDE = `su -c "am startservice -n app.pct.pihub/.OverlayService --es action hide" 2>&1; echo pihub-lock-done`;
app.post('/api/hosts/:id/overlay', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (host.os !== 'android') return res.status(400).json({ error: 'This is only for Android boxes.' });
  if (!host.secret) return res.status(400).json({ error: "Save this device's password first (the Password button on the card)." });
  const on = req.body?.on !== false;
  try {
    if (on) {
      const img = lockImagePath(String(req.body?.image || cfg.settings.badgeImage || ''));
      if (!img) return res.status(400).json({ error: 'Pick a picture first.' });
      await runOnHost(host, BADGE_PUSH, 15000, fs.readFileSync(img));
      const out = await runOnHost(host, BADGE_SHOW, 10000);
      if (req.body?.image) { cfg.settings.badgeImage = String(req.body.image); saveConfig(cfg); }
      if (/Unable to find service|not installed|ClassNotFoundException/i.test(out)) return res.status(502).json({ error: 'The Pi Hub app on that box is too old for this (or is not installed there).' });
    } else {
      await runOnHost(host, BADGE_HIDE, 10000);
    }
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: 'Could not reach the device: ' + String(e.message || e).slice(0, 100) }); }
});
app.post('/api/hosts/:id/lock', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (host.theftWatch === false) return res.status(400).json({ error: 'This card is set to never require a PIN. Turn that off in Edit first.' });
  if (!cfg.pin) return res.status(400).json({ error: 'Set the main PIN code first (🔒 PIN and lock at the bottom of the page).' });
  const own = String((req.body || {}).pin || '');
  if (own) {
    if (!/^\d{4,12}$/.test(own)) return res.status(400).json({ error: 'The card PIN must be 4 to 12 digits.' });
    const salt = crypto.randomBytes(16).toString('hex'); host.pin = { salt, hash: pinHash(own, salt) };
  }
  const screen = await lockHost(host, req.body?.screen !== false, String(req.body?.image || ''));
  saveConfig(cfg);
  audit(req, 'host_locked', host.name);
  res.json({ ok: true, screen });
});
// Lock every selected card in one go (the selection is remembered)
app.post('/api/lockdown', auth, requireOwner, async (req, res) => {
  if (!cfg.pin) return res.status(400).json({ error: 'Set the main PIN code first (🔒 PIN and lock at the bottom of the page).' });
  const ids = (Array.isArray((req.body || {}).ids) ? req.body.ids : []).map(String).filter((id) => { const h = cfg.hosts.find((x) => x.id === id); return h && h.theftWatch !== false; });
  cfg.lockdown = ids;
  const results = await Promise.all(ids.map(async (id) => { const h = cfg.hosts.find((x) => x.id === id); const screen = await lockHost(h, !!req.body.screen, String(req.body.image || '')); return { id, name: h.name, screen }; }));
  saveConfig(cfg);
  audit(req, 'lockdown', results.map((r) => r.name).join(', '));
  res.json({ ok: true, results });
});
// ---------- restart / shut down a device ----------
// Pi/Linux needs sudo; feeds the saved login password to it the same way PI_SHOW does (read -r PW
// then a sudo-or-sudo-n helper), so this also works out of the box with passwordless sudo and
// with key-auth hosts (PW comes through empty, sudo -n is tried). Windows and Android have no
// sudo concept here: Windows runs `shutdown` directly (the SSH login already has the rights to
// do that on its own account), Android goes through `su` like the other root-level actions above.
// Every branch ends with an explicit exit-code marker (never a bare "it ran" echo) so a rejected
// sudo password or a missing root grant is reported as a failure instead of a false "done", and
// every branch explicitly closes stdin so a shell waiting on a password prompt it'll never get
// (e.g. `su` with no root access) fails fast instead of hanging until the request times out.
const POWER_MARK = /pihub-power-sent:(\d+)/;
const POWER_SCRIPT = (action) => `read -r PW
sd(){ if [ -n "$PW" ]; then printf '%s\\n' "$PW" | sudo -S -p '' "$@"; else sudo -n "$@"; fi; }
sd ${action === 'restart' ? 'reboot' : 'poweroff'} >/tmp/pihub-power.log 2>&1
echo "pihub-power-sent:$?"`;
app.post('/api/hosts/:id/power', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const action = req.body?.action === 'shutdown' ? 'shutdown' : req.body?.action === 'restart' ? 'restart' : null;
  if (!action) return res.status(400).json({ error: 'Pick restart or shut down.' });
  try {
    let out, failNote;
    if (host.os === 'windows') {
      out = await runOnHost(host, `shutdown ${action === 'restart' ? '/r' : '/s'} /t 0; echo "pihub-power-sent:$LASTEXITCODE"`, 10000, '');
      failNote = 'Windows refused the command (the saved account may not have shutdown rights).';
    } else if (host.os === 'android') {
      out = await runOnHost(host, `su -c "${action === 'restart' ? 'reboot' : 'reboot -p'}" >/tmp/pihub-power.log 2>&1; echo "pihub-power-sent:$?"`, 10000, '');
      failNote = 'Could not get root on that box (su was refused), so nothing was sent.';
    } else {
      let pw; try { pw = host.authType === 'password' ? decrypt(host.secret) : ''; } catch { return res.status(500).json({ error: 'Could not decrypt saved credentials' }); }
      out = await runOnHost(host, POWER_SCRIPT(action), 15000, pw + '\n');
      failNote = 'The device rejected the sudo password, or sudo needs a password and none is saved for this card.';
    }
    const m = POWER_MARK.exec(out);
    if (!m) return res.status(502).json({ error: 'The device did not confirm the command.' });
    if (m[1] !== '0') return res.status(502).json({ error: failNote });
    audit(req, action === 'restart' ? 'host_restarted' : 'host_shutdown', host.name);
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: friendlySshErr(e, host) }); }
});
// Changes the sign-in password *on the device itself*, over the connection Pi Hub already
// has, then updates the saved secret here to match -- so Pi Hub keeps working afterward.
// This needs a working saved credential already (password or key); it's for rotating a
// password you still have, not for a card that's already locked out (see the per-platform
// recovery tools linked from the card for that).
app.post('/api/hosts/:id/resetpw', auth, requireOwner, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (host.os === 'android') return res.status(400).json({ error: 'Android boxes sign in with a key, not a password -- there is nothing here to reset.' });
  const newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 4) return res.status(400).json({ error: 'Choose a password at least 4 characters long.' });
  if (host.authType === 'prompt' || !host.secret) return res.status(400).json({ error: 'Pi Hub has no saved password or key for this card, so it cannot sign in to change anything. Save one with the 🔑 Password button first (or test one that still works).' });
  try {
    let out;
    if (host.os === 'windows') {
      const esc = newPassword.replace(/'/g, "''");
      out = await runOnHost(host, `net user $env:USERNAME '${esc}'; echo "pihub-resetpw-sent:$LASTEXITCODE"`, 15000, '');
    } else {
      const user = String(host.username || '');
      if (!user) return res.status(400).json({ error: 'No username is saved for this card -- add one first (✏️ Edit).' });
      let pw; try { pw = host.authType === 'password' ? decrypt(host.secret) : ''; } catch { return res.status(500).json({ error: 'Could not decrypt saved credentials' }); }
      const sq = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
      const script = `read -r PW
sd(){ if [ -n "$PW" ]; then printf '%s\\n' "$PW" | sudo -S -p '' "$@"; else sudo -n "$@"; fi; }
printf '%s:%s\\n' ${sq(user)} ${sq(newPassword)} | sd chpasswd
echo "pihub-resetpw-sent:$?"`;
      out = await runOnHost(host, script, 15000, pw + '\n');
    }
    const m = /pihub-resetpw-sent:(\d+)/.exec(out);
    if (!m) return res.status(502).json({ error: 'The device did not confirm the command.' });
    if (m[1] !== '0') return res.status(502).json({ error: 'The device rejected the change (wrong sudo password, or no permission to change it).' });
    if (host.authType === 'password') { host.secret = encrypt(newPassword); saveConfig(cfg); }
    audit(req, 'password_reset', host.name);
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: friendlySshErr(e, host) }); }
});
// Returns the actual saved password in plain text -- only for cards with a password saved
// (not a private key, and not "Ask every time"), and only to the signed-in owner. This is for
// when you just need to see what's already saved, not change it.
app.get('/api/hosts/:id/reveal', auth, requireOwner, (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (host.authType !== 'password' || !host.secret) return res.status(400).json({ error: 'No saved password for this card (it uses a key, "Ask every time", or nothing is saved yet).' });
  let password; try { password = decrypt(host.secret); } catch { return res.status(500).json({ error: 'Could not decrypt saved credentials' }); }
  audit(req, 'password_revealed', host.name);
  res.json({ username: host.username || '', password });
});
app.post('/api/hosts/:id/unlock', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (!pinOk(String((req.body || {}).pin || ''), host)) { audit(req, 'unlock_failed', host.name); return res.status(403).json({ error: pinWait() ? `Too many wrong tries. Wait ${pinWait()} seconds.` : 'Wrong PIN code.' }); }
  delete host.locked;
  delete host.autoLocked; delete host.autoLockedAt; // manually unlocked, so theft watch has nothing left to email about later
  let screen;
  if (host.screenLocked) { try { await runOnHost(host, host.os === 'android' ? ALOCK_HIDE : PI_HIDE, 10000); screen = 'unlocked'; delete host.screenLocked; } catch { screen = 'unreachable'; } }
  saveConfig(cfg);
  audit(req, 'host_unlocked', host.name);
  res.json({ ok: true, screen });
});
// ---------- settings + host status ----------
// Best guess at this Pi's own LAN address, so the "Local network address" setting (web/src/app.js)
// can suggest it instead of making Doug go find it with `ip route get` every time. Skips virtual
// interfaces (Docker bridges, Tailscale, loopback, veth pairs) and prefers a wired/Wi-Fi interface
// name over anything else, since those are the ones actually facing the home network.
function detectLanAddr() {
  const skip = /^(lo|docker|br-|veth|tailscale|utun|tun|podman|virbr)/i;
  const preferred = /^(eth|en|wlan|wl)/i;
  const candidates = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (skip.test(name)) continue;
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) candidates.push({ name, address: a.address });
    }
  }
  candidates.sort((a, b) => (preferred.test(b.name) ? 1 : 0) - (preferred.test(a.name) ? 1 : 0));
  const ip = candidates[0]?.address;
  return ip ? `http://${ip}:${PORT}` : '';
}
const settingsOut = () => ({ ...cfg.settings, pinSet: !!cfg.pin, lockdown: cfg.lockdown || [], badgeImage: cfg.settings.badgeImage || '', tsKeySet: !!cfg.tsAuthKey, tsOauthSet: !!(cfg.tsOauth && cfg.tsOauth.id && cfg.tsOauth.secret), tsTag: cfg.tsOauth?.tag || 'tag:pihub', googleKeySet: !!cfg.googleApiKey, gmailUser: cfg.gmailUser || '', gmailAppPasswordSet: !!cfg.gmailAppPassword, lanAddr: detectLanAddr() });
app.get('/api/settings', auth, requireOwner, (_req, res) => res.json(settingsOut()));
app.post('/api/settings', auth, requireOwner, (req, res) => {
  const b = req.body || {};
  if ('displayName' in b) cfg.settings.displayName = String(b.displayName ?? '').trim().slice(0, 40);
  if ('tsAuthKey' in b) {
    const k = String(b.tsAuthKey || '').trim();
    if (!k || k.toUpperCase() === 'CLEAR') delete cfg.tsAuthKey;
    else if (/^tskey-[A-Za-z0-9_-]{10,200}$/.test(k)) cfg.tsAuthKey = encrypt(k);
    else return res.status(400).json({ error: 'That does not look like a Tailscale key. It starts with tskey-' });
  }
  if ('googleApiKey' in b) {
    const k = String(b.googleApiKey || '').trim();
    if (!k || k.toUpperCase() === 'CLEAR') delete cfg.googleApiKey;
    else if (/^AIza[0-9A-Za-z_-]{35}$/.test(k)) cfg.googleApiKey = encrypt(k);
    else return res.status(400).json({ error: 'That does not look like a Google API key. It starts with AIza' });
  }
  if ('gmailUser' in b) {
    const addr = String(b.gmailUser || '').trim();
    if (!addr || addr.toUpperCase() === 'CLEAR') { delete cfg.gmailUser; delete cfg.gmailAppPassword; }
    else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) cfg.gmailUser = addr;
    else return res.status(400).json({ error: 'That does not look like an email address.' });
  }
  if ('gmailAppPassword' in b) {
    const k = String(b.gmailAppPassword || '').replace(/\s+/g, '');
    if (!k || k.toUpperCase() === 'CLEAR') delete cfg.gmailAppPassword;
    else if (/^[A-Za-z]{16}$/.test(k)) cfg.gmailAppPassword = encrypt(k);
    else return res.status(400).json({ error: 'A Gmail app password is 16 letters (spaces are fine, they get stripped).' });
  }
  if ('tsOauthId' in b || 'tsOauthSecret' in b || 'tsTag' in b) {
    const cur = cfg.tsOauth || {};
    const id = 'tsOauthId' in b ? String(b.tsOauthId || '').trim() : cur.id;
    const secretIn = 'tsOauthSecret' in b ? String(b.tsOauthSecret || '').trim() : '';
    const tag = ('tsTag' in b ? String(b.tsTag || '').trim() : cur.tag) || 'tag:pihub';
    if (String(b.tsOauthId || '').toUpperCase() === 'CLEAR' || secretIn.toUpperCase() === 'CLEAR') delete cfg.tsOauth;
    else {
      if (id && !/^[A-Za-z0-9_.-]{4,100}$/.test(id)) return res.status(400).json({ error: 'The OAuth client ID looks wrong.' });
      if (secretIn && !/^tskey-client-[A-Za-z0-9_-]{10,200}$/.test(secretIn)) return res.status(400).json({ error: 'The OAuth client secret should start with tskey-client-' });
      if (!/^tag:[a-z][a-z0-9-]{0,40}$/.test(tag)) return res.status(400).json({ error: 'The tag should look like tag:pihub (lowercase letters, numbers, dashes)' });
      if (id || secretIn) cfg.tsOauth = { id, tag, secret: secretIn ? encrypt(secretIn) : cur.secret };
      else if (cfg.tsOauth) cfg.tsOauth.tag = tag;
    }
  }
  saveConfig(cfg);
  audit(req, 'settings_changed');
  res.json(settingsOut());
});

// Mint a fresh, single-use, 24-hour Tailscale key from the saved OAuth client (nothing long-lived is ever put in an installer).
const TS_API = process.env.TS_API_BASE || 'https://api.tailscale.com';
async function mintTailscaleKey() {
  const o = cfg.tsOauth;
  if (!o?.id || !o.secret) return null;
  const tok = await fetch(`${TS_API}/api/v2/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ client_id: o.id, client_secret: decrypt(o.secret), grant_type: 'client_credentials' }),
  });
  if (!tok.ok) throw new Error(`Tailscale refused the OAuth client (${tok.status}). Check the client ID and secret.`);
  const { access_token } = await tok.json();
  const r = await fetch(`${TS_API}/api/v2/tailnet/-/keys`, {
    method: 'POST', headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ description: 'Pi Hub installer', expirySeconds: 86400, capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: true, tags: [o.tag || 'tag:pihub'] } } } }),
  });
  if (!r.ok) {
    const t = (await r.text()).slice(0, 200);
    throw new Error(`Tailscale would not create a key (${r.status}). Make sure the OAuth client has Auth Keys: write for ${o.tag || 'tag:pihub'} and that tag exists in your access rules. ${t}`);
  }
  const { key } = await r.json();
  if (!/^tskey-/.test(key || '')) throw new Error('Tailscale returned an unexpected key');
  return key;
}

// Personalised installers: the saved Tailscale key is added so a new device joins your network by itself.
const RAW = 'https://raw.githubusercontent.com/KRAN-K/PiHub/main';
const staticKey = () => { try { return cfg.tsAuthKey ? decrypt(cfg.tsAuthKey) : null; } catch { return null; } };
async function installKey() { // fresh OAuth-minted key if configured, else the saved key
  if (cfg.tsOauth?.id && cfg.tsOauth.secret) return { key: await mintTailscaleKey(), mode: 'oauth' };
  const k = staticKey(); return k ? { key: k, mode: 'static' } : null;
}
app.get('/api/install/personal', auth, requireOwner, async (_req, res) => {
  let k; try { k = await installKey(); } catch (e) { return res.json({ set: false, error: e.message }); }
  if (!k) return res.json({ set: false });
  const key = k.key;
  res.json({
    set: true, key, mode: k.mode,
    pi: `curl -fsSL ${RAW}/install/pihub-pi.sh | TS_AUTHKEY='${key}' bash`,
    windows: `$env:TS_AUTHKEY='${key}'; Invoke-WebRequest ${RAW}/windows/install.ps1 -OutFile "$env:TEMP\\pihub-install.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\\pihub-install.ps1"`,
  });
});
app.get('/api/install/personal/:file', auth, requireOwner, async (req, res) => {
  let k; try { k = await installKey(); } catch (e) { return res.status(502).json({ error: e.message }); }
  if (!k) return res.status(404).json({ error: 'Save a Tailscale key or OAuth client in Settings first' });
  const key = k.key;
  const file = req.params.file;
  let body, type = 'text/plain';
  if (file === 'Install-PiHub.desktop') {
    body = fs.readFileSync(path.join(__dirname, '..', 'install', 'Install-PiHub.desktop'), 'utf8').replace(/\| *bash/, `| TS_AUTHKEY='${key}' bash`);
    if (!body.includes(key)) return res.status(500).json({ error: 'Installer template changed' });
  } else if (file === 'Install-PiHub-Windows.cmd') {
    body = `@echo off\r\nset TS_AUTHKEY=${key}\r\npowershell -NoProfile -Command "Invoke-WebRequest ${RAW}/windows/install.ps1 -OutFile $env:TEMP\\pihub-install.ps1"\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\\pihub-install.ps1"\r\npause\r\n`;
  } else return res.status(404).json({ error: 'Unknown file' });
  res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${file}"`, 'Cache-Control': 'no-store' }).send(body);
});

// Fixed, read-only command (no user input) that reports temperature, load, memory, disk and uptime.
const STATS_CMD = [
  'LC_ALL=C',
  "cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null; echo ---",
  "cat /proc/loadavg; echo ---",
  "free -m | awk 'NR==2{print $2, $3}'; echo ---",
  "df -k / | awk 'NR==2{print $2, $3}'; echo ---",
  "cut -d. -f1 /proc/uptime",
].join('; ').replace('LC_ALL=C;', 'export LC_ALL=C;');
const statsCache = new Map(); // hostId -> {t, data}

function parseStats(out) {
  const [temp, load, mem, disk, up] = out.split('---').map((x) => x.trim());
  const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
  const [l1, l5, l15] = (load || '').split(/\s+/).slice(0, 3).map(n);
  const [mt, mu] = (mem || '').split(/\s+/).map(n);
  const [dt, du] = (disk || '').split(/\s+/).map(n);
  return {
    tempC: temp ? n(temp) / 1000 : null, load: [l1, l5, l15],
    memTotalMB: mt, memUsedMB: mu, diskTotalKB: dt, diskUsedKB: du, uptimeSec: n(up), at: Date.now(),
  };
}

app.get('/api/hosts/:id/stats', auth, (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (host.os === 'android' || host.os === 'windows') return res.status(400).json({ error: 'Status is only available on Raspberry Pi / Linux devices' });
  if (host.authType === 'prompt' || !host.secret) return res.status(400).json({ error: 'Save the password on this host to see its status' });
  const hit = statsCache.get(host.id);
  if (hit && Date.now() - hit.t < 5000) return res.json(hit.data);
  const opts = { host: host.host, port: host.sshPort, username: host.username, readyTimeout: 8000 };
  try { if (host.authType === 'key') opts.privateKey = decrypt(host.secret); else opts.password = decrypt(host.secret); }
  catch { return res.status(500).json({ error: 'Could not decrypt saved credentials' }); }
  const conn = new SSHClient();
  let done = false;
  const finish = (code, body) => { if (done) return; done = true; clearTimeout(timer); try { conn.end(); } catch {} res.status(code).json(body); };
  const timer = setTimeout(() => finish(504, { error: 'Timed out' }), 12000);
  conn.on('error', (e) => finish(502, { error: e.message }));
  conn.on('ready', () => conn.exec(STATS_CMD, (err, stream) => {
    if (err) return finish(502, { error: err.message });
    let out = '';
    stream.on('data', (d) => { out += d; });
    stream.on('close', () => { const data = parseStats(out); statsCache.set(host.id, { t: Date.now(), data }); finish(200, data); });
  }));
  try { conn.connect(opts); } catch (e) { finish(502, { error: e.message }); }
});

// ---------- Locate: where a Pi is and how it's connected right now ----------
// Read-only, on demand over the same SSH connection everything else here uses (no separate
// agent or relay needed, unlike the standalone findmypi project this folds in the idea from).
// IP geolocation is city-level and will be wrong behind a VPN or CGNAT -- same caveat as that
// project had.
const LOCATE_CMD = `export LC_ALL=C
IFACE=$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i=="dev") print $(i+1)}' | head -1)
echo "@hostname"; hostname
echo "@iface"; echo "$IFACE"
echo "@localip"; ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i=="src") print $(i+1)}' | head -1
echo "@mac"; cat "/sys/class/net/$IFACE/address" 2>/dev/null
echo "@wifi"
case "$IFACE" in wlan*) iwgetid "$IFACE" -r 2>/dev/null; iwgetid "$IFACE" -a 2>/dev/null ;; esac
echo "@radio"
RADIO_BEFORE=$(nmcli radio wifi 2>/dev/null)
echo "$RADIO_BEFORE"
if [ "$RADIO_BEFORE" = "disabled" ]; then nmcli radio wifi on 2>/dev/null; sleep 3; fi
echo "@wifiscan"
nmcli -m multiline -f BSSID,SIGNAL,SSID dev wifi list --rescan yes 2>/dev/null
echo "@geo"; curl -s --max-time 6 https://ipwho.is/ 2>/dev/null; echo
echo "@end"`;
// Wi-Fi-based Locate needs the Wi-Fi radio switched on to scan, even on a Pi that gets its actual
// network connection over Ethernet -- the radio and the active connection are independent. If the
// radio was off, we turn it on just for the scan (kept separate from the wired connection, which
// stays the default route) and give it a few seconds to come up before scanning.
// nmcli's multiline output is "FIELD:value" per line, three lines per access point (BSSID, SIGNAL,
// SSID in that order), with any literal ":" or "\" inside a value backslash-escaped. SIGNAL is a
// 0-100 "quality" percentage, not dBm; Google's Geolocation API wants dBm, so we approximate with
// the standard quality->dBm conversion (100% ~= -50dBm, 0% ~= -100dBm) -- close enough to help it
// weight the strongest nearby networks, which is all this is used for.
function parseWifiScan(block) {
  const unesc = (s) => s.replace(/\\(.)/g, '$1');
  const aps = []; let cur = null;
  for (const line of (block || '').split('\n')) {
    const m = /^([A-Z]+):(.*)$/.exec(line.trim());
    if (!m) continue;
    const [, field, val] = m;
    if (field === 'BSSID') { if (cur?.bssid) aps.push(cur); cur = { bssid: unesc(val) }; }
    else if (cur && field === 'SIGNAL') cur.signal = Math.round(Number(val) / 2) - 100;
    else if (cur && field === 'SSID') cur.ssid = unesc(val);
  }
  if (cur?.bssid) aps.push(cur);
  return aps
    .filter((a) => /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(a.bssid))
    .sort((a, b) => (b.signal ?? -999) - (a.signal ?? -999));
}
function parseLocate(out) {
  const sec = sections(out);
  const wifi = (sec.wifi || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const wifiAPs = parseWifiScan(sec.wifiscan);
  let geo = null;
  try { const g = JSON.parse(sec.geo || ''); if (g && g.success !== false && g.ip) geo = g; } catch {}
  const wifiRadioWasOff = (sec.radio || '').trim() === 'disabled';
  return {
    hostname: sec.hostname || null,
    localIp: sec.localip || null,
    mac: (sec.mac || '').trim() || null,
    connection: /^wlan/.test(sec.iface || '') ? 'wifi' : (sec.iface ? 'ethernet' : null),
    ssid: wifi[0] || null,
    publicIp: geo?.ip || null,
    lat: geo?.latitude ?? null, lon: geo?.longitude ?? null,
    accuracyM: null, address: null, source: geo ? 'ip' : null, geoNote: null,
    city: geo?.city || null, region: geo?.region || null, country: geo?.country || null,
    isp: geo?.connection?.isp || null,
    wifiApCount: wifiAPs.length,
    wifiRadioEnabled: wifiRadioWasOff,
    _wifiAPs: wifiAPs,
    at: Date.now(),
  };
}
// Optional, much more accurate positioning: if a Google API key is saved and the device could see
// nearby Wi-Fi networks, ask Google's Geolocation API (which matches those networks against its
// crowdsourced Wi-Fi location database) instead of relying on the ISP's rough IP-based location,
// then reverse-geocode the result into a real street address.
async function googleGeolocate(apiKey, aps) {
  const r = await fetch(`https://www.googleapis.com/geolocation/v1/geolocate?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ considerIp: true, wifiAccessPoints: aps.slice(0, 20).map((a) => ({ macAddress: a.bssid, signalStrength: a.signal })) }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.location) throw new Error(j?.error?.message || `Google Geolocation API returned ${r.status}`);
  return { lat: j.location.lat, lng: j.location.lng, accuracy: j.accuracy ?? null };
}
async function googleReverseGeocode(apiKey, lat, lng) {
  const r = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${encodeURIComponent(apiKey)}`, { signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => null);
  if (j?.status !== 'OK' || !j.results?.[0]) throw new Error(j?.error_message || j?.status || 'Google could not find an address for that location');
  return j.results[0].formatted_address;
}
// Free, no-key alternative to Google's Wi-Fi positioning: Mylnikov's public, crowdsourced Wi-Fi
// location database (MIT-licensed, no signup, no stated rate limit -- see mylnikov.org/?p=1170).
// It only takes one BSSID per request, so each nearby network is looked up separately and the hits
// are combined, weighting the ones Mylnikov is more confident about (a smaller "range") more
// heavily. Coverage is far smaller than Google's, so a smaller town can easily have zero hits --
// that's not a bug, just this database not having seen that network before.
async function mylnikovLookup(bssid) {
  // A BSSID this database has never seen tends to hang rather than answer quickly, so this stays
  // short -- a real hit answers almost instantly; anything slower is treated as a miss.
  const r = await fetch(`https://api.mylnikov.org/geolocation/wifi?v=1.1&data=open&bssid=${encodeURIComponent(bssid)}`, { signal: AbortSignal.timeout(4000) });
  const j = await r.json().catch(() => null);
  if (!j || j.result !== 200 || !j.data) return null;
  const lat = Number(j.data.lat), lon = Number(j.data.lon), range = Number(j.data.range);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon, range: Number.isFinite(range) && range > 0 ? range : 500 };
}
async function mylnikovGeolocate(aps) {
  const hits = (await Promise.all(aps.slice(0, 10).map((a) => mylnikovLookup(a.bssid).catch(() => null)))).filter(Boolean);
  if (!hits.length) throw new Error('none of the nearby Wi-Fi networks are in the free location database (common outside larger cities)');
  let wx = 0, wy = 0, wsum = 0;
  for (const h of hits) { const w = 1 / Math.max(h.range, 10) ** 2; wx += h.lat * w; wy += h.lon * w; wsum += w; }
  return { lat: wx / wsum, lon: wy / wsum, range: Math.min(...hits.map((h) => h.range)), count: hits.length };
}
// Free, no-key reverse geocoding (turning coordinates back into a street address) via OpenStreetMap's
// Nominatim -- same usage policy as the forward geocodeAddress() above: identifying User-Agent, light
// use only. This only runs once per Locate click, well within that.
async function reverseGeocodeFree(lat, lon) {
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}`, {
    headers: { 'User-Agent': 'PiHub self-hosted gateway (https://github.com/KRAN-K/PiHub)' }, signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => null);
  if (!j?.display_name) throw new Error('no address found for that location');
  return j.display_name;
}
const locateCache = new Map(); // hostId -> {t, data}
app.get('/api/hosts/:id/locate', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (host.os === 'android' || host.os === 'windows') return res.status(400).json({ error: 'Locate is only available on Raspberry Pi / Linux devices' });
  if (host.authType === 'prompt' || !host.secret) return res.status(400).json({ error: 'Save the password or key on this host (Edit) to use Locate' });
  const hit = locateCache.get(host.id);
  if (hit && Date.now() - hit.t < 10_000) return res.json(hit.data);
  try {
    const data = parseLocate(await runOnHost(host, LOCATE_CMD, 20000));
    const wifiAPs = data._wifiAPs; delete data._wifiAPs;
    const radioNote = data.wifiRadioEnabled
      ? "Turned this device's Wi-Fi radio on just now to scan for nearby networks (it keeps using Ethernet for its actual connection). "
      : '';
    if (host.knownAddress) {
      // Free and exact: Doug typed where this Pi actually is, so trust that over any guess. Still
      // worth flagging if the device's public IP has changed since the address was last confirmed --
      // that's the one sign (short of asking Google/Mylnikov) that it might have been moved.
      data.address = host.knownAddress; data.source = 'saved';
      if (host.addrLat != null) { data.lat = host.addrLat; data.lon = host.addrLon; }
      if (!host.addrConfirmedIp) { if (data.publicIp) { host.addrConfirmedIp = data.publicIp; saveConfig(cfg); } }
      else if (data.publicIp && data.publicIp !== host.addrConfirmedIp) {
        data.addressMoved = true;
        data.geoNote = `This device's internet connection looks different from when "${host.knownAddress}" was last confirmed (was ${host.addrConfirmedIp}, now ${data.publicIp}) -- it may have moved.`;
      }
    } else if (cfg.googleApiKey && wifiAPs.length) {
      try {
        const key = decrypt(cfg.googleApiKey);
        const g = await googleGeolocate(key, wifiAPs);
        data.lat = g.lat; data.lon = g.lng; data.accuracyM = g.accuracy; data.source = 'wifi';
        try { data.address = await googleReverseGeocode(key, g.lat, g.lng); data.geoNote = radioNote || null; }
        catch (e) { data.geoNote = radioNote + 'Found the location, but could not look up the street address: ' + e.message; }
      } catch (e) { data.geoNote = radioNote + 'Wi-Fi based location failed, showing the rougher IP-based guess instead: ' + e.message; }
    } else if (wifiAPs.length) {
      // No Google key saved -- try for free instead, via the smaller public Wi-Fi database.
      try {
        const g = await mylnikovGeolocate(wifiAPs);
        data.lat = g.lat; data.lon = g.lon; data.accuracyM = g.range; data.source = 'wifi';
        try { data.address = await reverseGeocodeFree(g.lat, g.lon); data.geoNote = radioNote || null; }
        catch (e) { data.geoNote = radioNote + 'Found the location, but could not look up the street address: ' + e.message; }
      } catch (e) { data.geoNote = radioNote + 'Could not get a Wi-Fi-based fix for free, showing the rougher IP-based guess instead: ' + e.message; }
    } else {
      // Nothing to even try: there's no GPS to "turn on" on a Pi, and we already try switching on
      // the Wi-Fi radio (above) before giving up -- zero networks found after that almost always
      // means the device genuinely has no Wi-Fi hardware (or is somewhere with no networks in range).
      data.geoNote = radioNote + 'No nearby Wi-Fi networks were detected on this device even with its Wi-Fi radio on, so there is nothing for an automatic address-level fix to work from -- normal for a device with no Wi-Fi hardware, or one with no networks in range. Add the address once under Edit for an exact fix that always works.';
    }
    locateCache.set(host.id, { t: Date.now(), data });
    audit(req, 'host_located', host.name);
    res.json(data);
  } catch (e) { res.status(502).json({ error: 'Could not reach the device: ' + friendlySshErr(e, host) }); }
});
// After a "may have moved" flag: Doug checked and it's fine where it is, so stop warning about this
// network from now on. Re-baselines against the public IP from the most recent Locate.
app.post('/api/hosts/:id/confirm-address', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (!host.knownAddress) return res.status(400).json({ error: 'No saved address to confirm' });
  const ip = locateCache.get(host.id)?.data?.publicIp;
  if (!ip) return res.status(400).json({ error: 'Run Locate first, then confirm.' });
  host.addrConfirmedIp = ip; saveConfig(cfg);
  locateCache.delete(host.id);
  audit(req, 'address_confirmed', host.name);
  res.json({ ok: true });
});

// ---------- find devices on your Tailscale network ----------
const tsCmd = (args) => new Promise((resolve, reject) => {
  execFile('tailscale', args, { timeout: 8000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PATH: `${process.env.PATH}:/usr/bin:/usr/sbin:/usr/local/bin` } },
    (err, out, errOut) => (err ? reject(new Error((errOut || err.message || '').toString().trim().slice(0, 200))) : resolve(out)));
});
function tailnetDevices(json, hosts) {
  const known = new Set(hosts.flatMap((h) => [String(h.host).toLowerCase()]));
  const mapOs = (os) => ({ linux: 'pi', android: 'android', windows: 'windows' }[String(os || '').toLowerCase()] || null);
  const all = [];
  if (json.Self) all.push({ ...json.Self, __self: true });
  for (const p of Object.values(json.Peer || {})) all.push(p);
  return all.map((d) => {
    const ip = (d.TailscaleIPs || []).find((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x)) || null;
    const dns = String(d.DNSName || '').replace(/\.$/, '');
    return {
      name: d.HostName || dns.split('.')[0] || ip, ip, dns, os: mapOs(d.OS), osName: d.OS || '',
      online: !!d.Online || !!d.__self, self: !!d.__self, lastSeen: d.LastSeen && !String(d.LastSeen).startsWith('0001') ? d.LastSeen : null,
      added: [ip, dns, (d.HostName || '').toLowerCase()].some((x) => x && known.has(String(x).toLowerCase())),
    };
  }).filter((d) => d.ip).sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
}
app.get('/api/tailnet', auth, async (_req, res) => {
  try { res.json({ devices: tailnetDevices(JSON.parse(await tsCmd(['status', '--json'])), cfg.hosts) }); }
  catch (e) { res.json({ devices: [], error: 'Could not read your Tailscale network from the Pi: ' + (e.message || 'is Tailscale installed and running?') }); }
});

// ---------- theft watch: lock a card down on its own if the Pi it's for has gone dark ----------
// A Pi reported stolen can't be reached to lock it on demand, so this watches Tailscale's own
// online/offline signal for each host and, if one's been gone for a full day straight, locks the
// card the same way the manual Lock button does (host.locked = true -- the PIN gate on Terminal,
// Files and Desktop in Pi Hub itself, same as /api/lockdown). It never touches SSH or anything that
// could keep Unlock from working once the device is reachable again -- that's the one thing a true
// device-wide lockdown can't promise, which is why this only ever uses the existing card-lock, not
// a login block on the Pi itself. The screen-lock part of lockHost() is attempted too, but will
// just fail quietly while the device is actually offline, same as it would for a manual Lock.
const THEFT_WATCH_OFFLINE_MS = 24 * 60 * 60 * 1000;
async function sendEmail(subject, text) {
  if (!cfg.gmailUser || !cfg.gmailAppPassword) return;
  const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user: cfg.gmailUser, pass: decrypt(cfg.gmailAppPassword) } });
  await transporter.sendMail({ from: cfg.gmailUser, to: cfg.gmailUser, subject, text });
}
async function theftWatchTick() {
  if (!cfg.pin) return; // the card-lock this relies on needs a PIN set, or there's nothing to gate with
  let tail;
  try { tail = tailnetDevices(JSON.parse(await tsCmd(['status', '--json'])), cfg.hosts); }
  catch { return; } // can't tell who's online this round -- skip rather than guess and risk a false lock
  const now = Date.now();
  let changed = false;
  for (const h of cfg.hosts) {
    if (h.os === 'windows' || h.theftWatch === false) continue; // Windows PCs can't be locked from here; theftWatch:false is a per-host opt-out escape hatch
    const key = String(h.host).toLowerCase();
    const d = (isGatewayHost(h) && tail.find((x) => x.self)) || tail.find((x) => [x.ip, x.dns, x.name].some((v) => v && String(v).toLowerCase() === key));
    if (!d) continue; // not found on the tailnet at all -- nothing to judge "offline" against
    if (d.online) {
      h.lastSeenOnlineAt = now;
      if (h.autoLocked) {
        const hrs = h.autoLockedAt ? Math.round((now - h.autoLockedAt) / 3_600_000) : null;
        sendEmail(`Pi Hub: "${h.name}" locked itself down and is back online`,
          `"${h.name}" went unreachable for over 24 hours${hrs ? ` (locked itself down about ${hrs} hour${hrs === 1 ? '' : 's'} ago)` : ''}, so Pi Hub locked that card the same way the Lock button would.\n\n` +
          `It just reconnected. It's still locked -- open Pi Hub and enter your PIN once you've confirmed it's safe to unlock.`
        ).catch(() => {});
        h.autoLocked = false; changed = true;
      }
    } else if (!h.locked && h.lastSeenOnlineAt && now - h.lastSeenOnlineAt > THEFT_WATCH_OFFLINE_MS) {
      try { await lockHost(h, true, cfg.settings.lockImage || ''); } catch {}
      h.autoLocked = true; h.autoLockedAt = now; changed = true;
      audit({ ip: '', account: { name: 'Theft watch' } }, 'host_auto_locked', h.name);
    }
  }
  if (changed) saveConfig(cfg);
}
setInterval(() => { theftWatchTick().catch(() => {}); }, 15 * 60 * 1000).unref();

// ---------- who is online, and how each card is shown (hidden / collapsed) ----------
const tcpUp = (host, port, ms = 2500) => new Promise((resolve) => {
  const sock = net.connect({ host, port });
  const done = (v) => { sock.destroy(); resolve(v); };
  sock.setTimeout(ms, () => done(false)); sock.on('connect', () => done(true)); sock.on('error', () => done(false));
});
const guessType = (...names) => {
  for (const n of names) { const m = /(?:raspberry[-\s_]?pi|rpi|\bpi)[-\s_]?(5|4|3|zero(?:[-\s_]?2)?)/i.exec(String(n || '')); if (m) return 'Pi ' + m[1].replace(/[-_]/g, ' ').replace(/^zero/i, 'Zero'); }
  return null;
};
app.get('/api/hosts/status', auth, async (req, res) => {
  let tail = [];
  try { tail = tailnetDevices(JSON.parse(await tsCmd(['status', '--json'])), cfg.hosts); } catch {}
  const out = {};
  await Promise.all(cfg.hosts.filter((h) => hostVisible(req.account, h)).map(async (h) => {
    const key = String(h.host).toLowerCase();
    const gw = isGatewayHost(h);
    const d = (gw && tail.find((x) => x.self)) || tail.find((x) => [x.ip, x.dns, x.name].some((v) => v && String(v).toLowerCase() === key));
    const viaTailscale = d && d.online;
    // Tailscale saying a device is online only means the tunnel is up, not that anything is
    // actually listening on the SSH port — so when it says online, double-check the port too,
    // the same thing that would otherwise only show up as a surprise ECONNREFUSED in Terminal.
    const portUp = viaTailscale ? await tcpUp(h.host, h.sshPort || 22) : (d ? false : await tcpUp(h.host, h.sshPort || 22));
    out[h.id] = {
      online: d ? !!d.online : portUp, portUp, via: d ? 'tailscale' : 'ssh',
      ts: d ? (d.online ? 'running' : 'offline') : 'none', lastSeen: d?.lastSeen || null, gateway: gw,
      guess: h.os === 'windows' ? null : guessType(h.name, d?.name, d?.dns),
    };
  }));
  res.json(out);
});
app.post('/api/hosts/:id/view', auth, (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const b = req.body || {};
  if ('hidden' in b) { if (b.hidden === true) host.hidden = true; else delete host.hidden; }
  // Cards default to collapsed now, so "expanded" has to be a real stored fact (collapsed:false),
  // not just "key absent" -- otherwise there'd be no way to tell "never touched" from "expanded".
  if ('collapsed' in b) host.collapsed = b.collapsed === true;
  saveConfig(cfg);
  res.json({ hidden: !!host.hidden, collapsed: host.collapsed !== false });
});

app.post('/api/hosts/:id/note', auth, (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const note = String((req.body || {}).note ?? '').replace(/\u0000/g, '').slice(0, 4000);
  if (note.trim()) host.note = note; else delete host.note;
  saveConfig(cfg);
  res.json({ ok: true, length: note.length });
});

// ---------- Pi details (model, OS, drives) + user-editable meta ----------
const DETAILS_CMD = [
  'export LC_ALL=C',
  'echo "@model"; (tr -d "\\0" </proc/device-tree/model 2>/dev/null || cat /sys/devices/virtual/dmi/id/product_name 2>/dev/null); echo',
  'echo "@os"; (. /etc/os-release 2>/dev/null; echo "$PRETTY_NAME")',
  'echo "@osid"; (. /etc/os-release 2>/dev/null; echo "$NAME"; echo "$VERSION"; echo "$VERSION_ID")',
  'echo "@rpi"; head -n1 /etc/rpi-issue 2>/dev/null',
  'echo "@kernel"; uname -rm',
  'echo "@cpu"; nproc; lscpu 2>/dev/null | sed -n "s/^Model name: *//p" | head -1',
  'echo "@mem"; awk \'/MemTotal/{print $2}\' /proc/meminfo',
  'echo "@ips"; hostname -I 2>/dev/null',
  'echo "@ts"; tailscale ip -4 2>/dev/null | head -1',
  'echo "@hostname"; hostname',
  'echo "@lsblk"; lsblk -J -b -o NAME,TYPE,SIZE,MODEL,SERIAL,TRAN,FSTYPE,LABEL,UUID,MOUNTPOINT,RM 2>/dev/null',
  'echo "@df"; df -kP 2>/dev/null',
  'echo "@end"',
].join('; ');

function sections(out) {
  const o = {}; let cur = null;
  for (const line of out.split('\n')) {
    const m = /^@(\w+)$/.exec(line);
    if (m) { cur = m[1]; o[cur] = []; } else if (cur) o[cur].push(line);
  }
  for (const k of Object.keys(o)) o[k] = o[k].join('\n').trim();
  return o;
}

function parseDetails(out) {
  const sec = sections(out);
  const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
  const df = {};
  for (const line of (sec.df || '').split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length >= 6) df[f.slice(5).join(' ')] = { total: num(f[1]) * 1024, used: num(f[2]) * 1024 };
  }
  const [cores, ...cpuRest] = (sec.cpu || '').split('\n');
  const [idName, idVersion, idVersionId] = (sec.osid || '').split('\n');
  const isRpi = /raspberry pi/i.test(sec.rpi || '') || /raspbian/i.test(idName || '');
  const osName = isRpi ? 'Raspberry Pi OS' : (idName || '').trim();
  const osVersion = (idVersion || idVersionId || '').trim();
  const osImage = (/reference\s+(\S+)/i.exec(sec.rpi || '') || [])[1] || null;
  let blocks = [];
  try { blocks = JSON.parse(sec.lsblk || '{}').blockdevices || []; } catch {}
  const flat = (d, out = []) => { for (const c of d.children || []) { out.push(c); flat(c, out); } return out; };
  const mountOf = (p) => p.mountpoint || (Array.isArray(p.mountpoints) ? p.mountpoints.find(Boolean) : null) || null;
  const drives = [];
  for (const d of blocks) {
    if (d.type !== 'disk' || /^(loop|zram|ram)/.test(d.name) || /boot\d$/.test(d.name) || num(d.size) < 64 * 1024 * 1024) continue;
    const kids = flat(d);
    const parts = (kids.length ? kids : [d]).filter((p) => p === d || p.type === 'part' || p.type === 'crypt' || p.type === 'lvm').map((p) => {
      const mount = mountOf(p); const u = mount ? df[mount] : null;
      return { name: p.name, label: p.label || null, fstype: p.fstype || null, size: num(p.size), mount, used: u?.used ?? null, total: u?.total ?? null };
    });
    const model = (d.model || '').trim() || null;
    const tran = d.tran || (/^mmcblk/.test(d.name) ? 'sd' : /^nvme/.test(d.name) ? 'nvme' : null);
    const serial = (d.serial || '').trim() || null;
    const firstUuid = [d, ...kids].map((x) => x.uuid).find(Boolean);
    drives.push({
      key: serial || firstUuid || `${model || d.name}-${d.size}`,
      device: '/dev/' + d.name, model, serial, tran, size: num(d.size),
      removable: d.rm === true || d.rm === '1' || d.rm === 1,
      isBoot: [d, ...kids].some((x) => mountOf(x) === '/' || mountOf(x) === '/boot/firmware'),
      parts,
    });
  }
  drives.sort((a, b) => (b.isBoot - a.isBoot) || a.device.localeCompare(b.device));
  return {
    model: sec.model || null, os: sec.os || null, osName: osName || null, osVersion: osVersion || null, osImage: osImage || null, kernel: sec.kernel || null,
    cores: num(cores), cpu: cpuRest.join(' ').trim() || null, memTotalMB: sec.mem ? Math.round(num(sec.mem) / 1024) : null,
    ips: (sec.ips || '').split(/\s+/).filter(Boolean), tailscaleIp: sec.ts || null, hostname: sec.hostname || null,
    drives, at: Date.now(),
  };
}

function runOnHost(host, cmd, ms = 12000, input) {
  return new Promise((resolve, reject) => {
    const opts = { host: host.host, port: host.sshPort, username: host.username, readyTimeout: 8000 };
    try { if (host.authType === 'key') opts.privateKey = decrypt(host.secret); else opts.password = decrypt(host.secret); }
    catch { return reject(new Error('Could not decrypt saved credentials')); }
    const conn = new SSHClient(); let done = false;
    const finish = (err, out) => { if (done) return; done = true; clearTimeout(timer); try { conn.end(); } catch {} err ? reject(err) : resolve(out); };
    const timer = setTimeout(() => finish(new Error('Timed out')), ms);
    conn.on('error', (e) => finish(e));
    conn.on('ready', () => conn.exec(cmd, (err, stream) => {
      if (err) return finish(err);
      let out = ''; stream.on('data', (d) => { out += d; }); stream.on('close', () => finish(null, out));
      if (input !== undefined) stream.end(input);
    }));
    try { conn.connect(opts); } catch (e) { finish(e); }
  });
}

// Turns a raw ssh2 error into something a person can act on, tailored to the device's OS
// and how it logs in. Used anywhere a failed SSH attempt reaches a person: the quick
// checks below, and the live Terminal session itself.
function friendlySshErr(e, host) {
  const m = String(e?.message || e);
  const byKey = host?.authType === 'key';
  const notListening = host?.os === 'android' ? 'Nothing is listening on the device. Open Termux and run the setup command (or just sshd if you set it up before).'
    : host?.os === 'windows' ? 'Nothing is listening on the device. Turn on OpenSSH Server in Windows (Settings > Apps > Optional features), and make sure the "OpenSSH SSH Server" service is running.'
    : 'Nothing is listening on the device. On the box, turn on Settings > System > Raspberry Pi settings > SSH (or run: sudo systemctl enable --now ssh).';
  if (/ECONNREFUSED/.test(m)) return notListening;
  if (/authentication/i.test(m)) return byKey ? 'The device refused the saved key. Pull the key again (adb pull /data/ssh/ssh_host_ed25519_key) and paste it with Edit.' : 'The device refused that username or password. Tap Edit (or 🔑 Password) on its card and save the right one.';
  if (/Cannot parse privateKey|Unsupported key/i.test(m)) return 'That does not look like a valid private key. Paste the whole file, from -----BEGIN to -----END.';
  if (/Timed out|ETIMEDOUT|EHOSTUNREACH/i.test(m)) return 'No answer. Is the device on, and is Tailscale connected on it?';
  return m;
}

// Quick "can Pi Hub log in?" test used by the Android Run checks screen
// Try a typed password once. Nothing is stored.
app.post('/api/hosts/:id/passtest', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const b = req.body || {};
  const tmp = { ...host, authType: 'password', username: String(b.username || host.username || ''), secret: encrypt(String(b.password || '')) };
  try { await runOnHost(tmp, 'echo pihub-ok', 9000); res.json({ ok: true }); }
  catch (e) { res.json({ ok: false, reason: friendlySshErr(e, tmp) }); }
});
app.post('/api/hosts/:id/sshtest', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const byKey = host.authType === 'key';
  if (!host.secret) return res.json({ ok: false, reason: byKey ? 'No private key saved yet. Tap Edit on its card and paste the key.' : 'No password saved yet. Tap Edit on its card and save the password you set in Termux.' });
  try { await runOnHost(host, 'echo pihub-ok', 9000); res.json({ ok: true }); }
  catch (e) { res.json({ ok: false, reason: friendlySshErr(e, host) }); }
});

const metaOf = (h) => ({ location: h.location || '', notes: h.notes || '', driveNames: h.driveNames || {}, driveNotes: h.driveNotes || {} });
const shortModel = (m) => {
  m = String(m || '').replace(/\0/g, '').trim(); if (!m) return null;
  const r = /Raspberry Pi\s+(Zero(?:\s*2)?(?:\s*W)?|\d+[A-Za-z]*)/i.exec(m);
  return r ? 'Pi ' + r[1].replace(/\s+/g, ' ').trim() : m.slice(0, 30);
};
const shortOs = (n) => /raspberry|raspbian/i.test(n || '') ? 'Pi OS' : (String(n || '').trim().slice(0, 20) || null);
const detailsCache = new Map(); // hostId -> {t, data}

app.get('/api/hosts/:id/details', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const meta = metaOf(host);
  if (host.os === 'android' || host.os === 'windows') return res.json({ auto: null, meta, reason: 'Automatic details are only available for Raspberry Pi / Linux devices.' });
  if (host.authType === 'prompt' || !host.secret) return res.json({ auto: null, meta, reason: 'Save the password on this host (Edit) to see model, memory and drives.' });
  const hit = detailsCache.get(host.id);
  if (hit && Date.now() - hit.t < 30_000) return res.json({ auto: hit.data, meta });
  try {
    const data = parseDetails(await runOnHost(host, DETAILS_CMD));
    detailsCache.set(host.id, { t: Date.now(), data });
    const at = shortModel(data.model), ao = shortOs(data.osName);
    if ((at || null) !== (host.autoType || null) || (ao || null) !== (host.autoOs || null)) { if (at) host.autoType = at; else delete host.autoType; if (ao) host.autoOs = ao; else delete host.autoOs; saveConfig(cfg); }
    res.json({ auto: data, meta });
  } catch (e) { res.json({ auto: null, meta, reason: 'Could not reach the device: ' + e.message }); }
});

app.post('/api/hosts/:id/meta', auth, requireOwner, (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const b = req.body || {};
  const names = {};
  for (const [k, v] of Object.entries(b.driveNames && typeof b.driveNames === 'object' ? b.driveNames : {}).slice(0, 24)) {
    const name = String(v || '').trim().slice(0, 60);
    if (name) names[String(k).slice(0, 80)] = name;
  }
  const dnotes = {};
  for (const [k, v] of Object.entries(b.driveNotes && typeof b.driveNotes === 'object' ? b.driveNotes : {}).slice(0, 24)) {
    const t = String(v || '').trim().slice(0, 500);
    if (t) dnotes[String(k).slice(0, 80)] = t;
  }
  host.driveNotes = dnotes;
  host.location = String(b.location || '').trim().slice(0, 80);
  host.notes = String(b.notes || '').trim().slice(0, 1000);
  host.driveNames = names;
  saveConfig(cfg);
  res.json(metaOf(host));
});

// ---------- per-device icon (emoji or small uploaded picture) ----------
app.post('/api/hosts/:id/icon', auth, requireOwner, (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  const b = req.body || {};
  if (b.kind === 'default') delete host.icon;
  else if (b.kind === 'emoji') {
    const v = String(b.value || '').trim();
    if (!v || [...v].length > 8 || /[<>&"'\s]/.test(v)) return res.status(400).json({ error: 'Pick a single emoji' });
    host.icon = { kind: 'emoji', value: v };
  } else if (b.kind === 'image') {
    const v = String(b.value || '');
    if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v) || v.length > 48_000) return res.status(400).json({ error: 'Picture must be a small PNG, JPEG or WebP' });
    host.icon = { kind: 'image', value: v };
  } else return res.status(400).json({ error: 'Unknown icon type' });
  saveConfig(cfg);
  res.json(host.icon || null);
});

// ---------- VNC tickets ----------
// Desktop sessions are opened in two steps so Linux-account logins never travel in a URL:
// POST /api/vnc/open (credentials in the body) -> one-time ticket used on the WebSocket.
const vncTickets = new Map(); // id -> {hostId, creds|null, exp}
setInterval(() => { for (const [k, v] of vncTickets) if (v.exp < Date.now()) vncTickets.delete(k); }, 30_000).unref();

// Stop droidVNC-NG's screen capture on an Android box. Closing the Desktop viewer only drops
// that one connection; the capture (and Android's red recording chip) otherwise keeps running
// until something tells the box to stop it. Called automatically when Desktop closes.
const VNC_STOP_CMD = `K=$(su -c "grep -ho 'name=\\"defaults_access_key\\">[^<]*' /data/data/net.christianbeier.droidvnc_ng/shared_prefs/*.xml" 2>/dev/null | sed 's/.*>//' | head -1); su -c "am start-foreground-service -n net.christianbeier.droidvnc_ng/.MainService -a net.christianbeier.droidvnc_ng.ACTION_STOP --es net.christianbeier.droidvnc_ng.EXTRA_ACCESS_KEY $K" >/dev/null 2>&1; sleep 1; su -c "am force-stop net.christianbeier.droidvnc_ng" >/dev/null 2>&1; echo pihub-vnc-stopped`;
app.post('/api/hosts/:id/stopshare', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (host.os !== 'android') return res.json({ ok: true });
  if (!host.secret) return res.json({ ok: false, note: "No password saved for this card, so sharing was left running." });
  try { await runOnHost(host, VNC_STOP_CMD, 10000); res.json({ ok: true }); }
  catch (e) { res.json({ ok: false, note: String(e.message || e).slice(0, 100) }); }
});
// Register (or unregister) the Pi Hub app as a device administrator. Android then makes someone
// go to Settings > Security > Device admin apps and deactivate it first, before they can uninstall
// the app the normal way. It is a speed bump, not a password lock: anyone who finds that menu, or
// anyone with root, can still turn it off.
const ADMIN_NAME = 'app.pct.pihub/.PiHubDeviceAdmin';
const ADMIN_LOCK_CMD = `su -c "dpm set-active-admin ${ADMIN_NAME}" 2>&1; echo pihub-admin-done`;
const ADMIN_UNLOCK_CMD = `su -c "dpm remove-active-admin ${ADMIN_NAME}" 2>&1; echo pihub-admin-done`;
const ADMIN_STATUS_CMD = `su -c "dumpsys device_policy" 2>&1 | grep -q "${ADMIN_NAME}" && echo pihub-admin-yes || echo pihub-admin-no`;
app.get('/api/hosts/:id/applock', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (host.os !== 'android') return res.status(400).json({ error: 'This is only for Android boxes.' });
  if (!host.secret) return res.json({ protected: false, unknown: true });
  try {
    const out = await runOnHost(host, ADMIN_STATUS_CMD, 9000);
    res.json({ protected: /pihub-admin-yes/.test(out) });
  } catch { res.json({ protected: false, unknown: true }); } // can't reach it right now; don't guess either way
});
app.post('/api/hosts/:id/applock', auth, async (req, res) => {
  const host = cfg.hosts.find((h) => h.id === req.params.id);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  if (host.os !== 'android') return res.status(400).json({ error: 'This is only for Android boxes.' });
  if (!host.secret) return res.status(400).json({ error: "Save this device's password first (the Password button on the card)." });
  const off = (req.body || {}).action === 'disable';
  try {
    const out = await runOnHost(host, off ? ADMIN_UNLOCK_CMD : ADMIN_LOCK_CMD, 10000);
    if (/Success|pihub-admin-done/.test(out) && !/Error|Exception|not found/i.test(out)) { audit(req, off ? 'applock_off' : 'applock_on', host.name); res.json({ ok: true, protected: !off }); }
    else res.status(502).json({ error: 'The box refused: ' + out.replace('pihub-admin-done', '').trim().slice(0, 150) || 'unknown reason. Is the Pi Hub app installed and up to date there?' });
  } catch (e) { res.status(502).json({ error: 'Could not reach the device: ' + String(e.message || e).slice(0, 100) }); }
});
app.post('/api/vnc/open', auth, async (req, res) => {
  const b = req.body || {};
  const host = cfg.hosts.find((h) => h.id === b.hostId);
  if (!host) return res.status(404).json({ error: 'Unknown host' });
  let types;
  try { types = await probe(host.host, host.vncPort); }
  catch { return res.status(502).json({ error: `Could not reach a VNC server at ${host.host}:${host.vncPort}. ` + (host.os === 'android' || host.autoOs === 'Android' ? 'On an Android box, screen sharing is the droidVNC-NG app. It must be installed and started on that box (rooted boxes: run ~/pihub-vnc start in Termux).' : 'Is VNC enabled on that machine?') }); }
  const login = !types.includes(1) && !types.includes(2) && types.includes(19); // wayvnc: account login over TLS
  let creds = null;
  if (login) {
    try {
      if (host.authType === 'password' && host.secret) creds = { user: host.username, pass: decrypt(host.secret) };
      else if (b.password) creds = { user: String(b.username || host.username), pass: String(b.password) };
    } catch { return res.status(500).json({ error: 'Could not decrypt saved credentials' }); }
    if (!creds) return res.json({ mode: 'login', need: true, username: host.username || '' });
  }
  const ticket = crypto.randomBytes(16).toString('hex');
  vncTickets.set(ticket, { hostId: host.id, creds, exp: Date.now() + 30_000 });
  audit(req, 'vnc_opened', host.name);
  res.json({ mode: login ? 'login' : 'raw', ticket });
});

// Always revalidate (ETag makes this cheap) so phones and installed apps pick up updates right away.
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, etag: true, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

// ---------- websockets ----------
const server = createServer(app);
const wssSSH = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
const wssVNC = new WebSocketServer({ noServer: true, maxPayload: 1 << 24, handleProtocols: (p) => (p.has('binary') ? 'binary' : false) });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const account = accountFor(verifyToken(url.searchParams.get('token')));
  const host = cfg.hosts.find((h) => h.id === url.searchParams.get('hostId'));
  if (!account || !host) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
  if (!hostVisible(account, host)) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); return socket.destroy(); }
  if (host.locked) { socket.write('HTTP/1.1 423 Locked\r\n\r\n'); return socket.destroy(); }
  if (url.pathname === '/ws/ssh') { auditRaw(req, 'terminal_opened', host.name, account); wssSSH.handleUpgrade(req, socket, head, (ws) => bridgeSSH(ws, host, url.searchParams.get('sessionId'), account)); }
  else if (url.pathname === '/ws/vnc') {
    const t = vncTickets.get(url.searchParams.get('ticket'));
    vncTickets.delete(url.searchParams.get('ticket')); // single use
    if (!t || t.hostId !== host.id || t.exp < Date.now()) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
    wssVNC.handleUpgrade(req, socket, head, (ws) => bridgeVNC(ws, host, t.creds));
  }
  else { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); }
});

// A phone backgrounding the app (switching to another app, even briefly) commonly drops the
// WebSocket at the OS level well before the user asked to disconnect anything. Losing the socket
// used to mean losing the whole remote shell with it -- fatal if a build was running in it. Now a
// disconnect just starts a grace period: the real SSH session and shell are kept alive, with their
// output buffered, so a reconnect with the same sessionId resumes exactly where it left off instead
// of opening a fresh shell. Only torn down for good if nothing reattaches within the grace window.
const sshSessions = new Map(); // sessionId -> { conn, stream, host, accountName, send, buffer, graceTimer, started }
const SSH_GRACE_MS = 5 * 60 * 1000;
const SSH_BUFFER_CAP = 256 * 1024; // cap on buffered output held across a disconnect, so a noisy build can't grow this unbounded

function bridgeSSH(ws, host, sessionId, account) {
  const existing = sessionId && sshSessions.get(sessionId);
  if (existing && existing.host.id === host.id && existing.accountName === account?.name && !existing.closed) {
    clearTimeout(existing.graceTimer);
    existing.ws = ws;
    existing.send = (s) => ws.readyState === 1 && ws.send(s);
    if (existing.buffer.length) { existing.send(Buffer.concat(existing.buffer)); existing.buffer = []; }
    existing.send(JSON.stringify({ type: 'ready', reattached: true }));
    wireSocket(existing, sessionId);
    return;
  }

  const conn = new SSHClient();
  const session = { conn, stream: null, host, accountName: account?.name, ws, send: (s) => ws.readyState === 1 && ws.send(s), buffer: [], graceTimer: null, started: false, closed: false };
  if (sessionId) sshSessions.set(sessionId, session);
  wireSocket(session, sessionId);

  function start(m) {
    session.started = true;
    const opts = { host: host.host, port: host.sshPort, username: m.username || host.username, readyTimeout: 15000, keepaliveInterval: 20000 };
    try {
      if (host.authType === 'prompt') {
        if (m.privateKey) opts.privateKey = m.privateKey; else opts.password = m.password;
      } else if (host.authType === 'key') opts.privateKey = decrypt(host.secret);
      else opts.password = decrypt(host.secret);
    } catch { return session.send(JSON.stringify({ type: 'error', message: 'Could not decrypt saved credentials' })); }

    conn.on('ready', () => {
      conn.shell({ term: 'xterm-256color', cols: Number(m.cols) || 80, rows: Number(m.rows) || 24 }, (err, s) => {
        if (err) return session.send(JSON.stringify({ type: 'error', message: err.message }));
        session.stream = s;
        session.send(JSON.stringify({ type: 'ready' }));
        const emit = (d) => { if (session.ws.readyState === 1) session.send(d); else bufferOutput(session, d); };
        s.on('data', emit);
        s.stderr.on('data', emit);
        s.on('close', () => { session.closed = true; session.send(JSON.stringify({ type: 'closed' })); try { session.ws.close(); } catch {} conn.end(); if (sessionId) sshSessions.delete(sessionId); });
      });
    });
    conn.on('error', (e) => { session.closed = true; session.send(JSON.stringify({ type: 'error', message: friendlySshErr(e, host) })); try { session.ws.close(); } catch {} if (sessionId) sshSessions.delete(sessionId); });
    try { conn.connect(opts); } catch (e) { session.closed = true; session.send(JSON.stringify({ type: 'error', message: friendlySshErr(e, host) })); if (sessionId) sshSessions.delete(sessionId); }
  }

  session._start = start;
}

function bufferOutput(session, d) {
  session.buffer.push(Buffer.from(d));
  let total = session.buffer.reduce((n, b) => n + b.length, 0);
  while (total > SSH_BUFFER_CAP && session.buffer.length > 1) total -= session.buffer.shift().length;
}

function wireSocket(session, sessionId) {
  const ws = session.ws;
  ws.on('message', (data, isBinary) => {
    if (isBinary) { session.stream?.write(data); return; }
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (m.type === 'resize' && session.stream) session.stream.setWindow(Number(m.rows) || 24, Number(m.cols) || 80, 0, 0);
    else if (m.type === 'start' && !session.stream && !session.started) session._start?.(m);
  });
  ws.on('close', () => {
    if (session.closed) return;
    if (!sessionId) { try { session.conn.end(); } catch {} return; } // no session id given -- nothing to reattach to, so behave as before
    session.graceTimer = setTimeout(() => { session.closed = true; sshSessions.delete(sessionId); try { session.conn.end(); } catch {} }, SSH_GRACE_MS);
  });
}

async function bridgeVNC(ws, host, creds) {
  if (!creds) { // plain relay: the browser client handles "no password" / VNC-password servers itself
    const sock = net.connect(host.vncPort, host.host);
    sock.on('data', (d) => ws.readyState === 1 && ws.send(d));
    sock.on('close', () => ws.close());
    sock.on('error', () => ws.close());
    ws.on('message', (d) => sock.write(d));
    ws.on('close', () => sock.destroy());
    return;
  }
  const fake = new EventEmitter(); // lets the shared reader consume WebSocket messages
  ws.on('message', (d) => fake.emit('data', Buffer.from(d)));
  ws.on('close', () => fake.emit('close'));
  let upstream;
  try {
    ({ sock: upstream } = await loginVeNCrypt(host.host, host.vncPort, creds.user, creds.pass));
  } catch (e) { return failBrowser(ws, 'VNC login failed: ' + e.message); }
  upstream.on('data', (d) => ws.readyState === 1 && ws.send(d));
  upstream.on('close', () => ws.close());
  upstream.on('error', () => ws.close());
  ws.on('close', () => upstream.destroy());
  try {
    const rdr = reader(fake);
    await handshakeBrowser(ws, rdr);
    rdr.detach();
    const leftover = rdr.rest();
    if (leftover.length) upstream.write(leftover);
    ws.on('message', (d) => upstream.write(d));
  } catch { ws.close(); upstream.destroy(); }
}

server.listen(PORT, BIND, () => console.log(`Pi Hub gateway v${VERSION} on http://${BIND}:${PORT}`));
