// VNC helpers. wayvnc (Raspberry Pi OS default) only offers VeNCrypt over TLS with a Linux-account
// login, which the browser VNC client cannot do. We log in on the Pi side here, then hand the browser
// a plain "no authentication" RFB session (the browser only ever talks to this authenticated gateway).
import net from 'node:net';
import tls from 'node:tls';

// Tiny buffered reader: await r.read(n) returns exactly n bytes.
export function reader(sock) {
  let buf = Buffer.alloc(0), waiter = null, err = null;
  const wake = () => { if (waiter) { const w = waiter; waiter = null; w(); } };
  const onData = (d) => { buf = Buffer.concat([buf, d]); wake(); };
  const onEnd = () => { err = err || new Error('connection closed'); wake(); };
  sock.on('data', onData); sock.on('error', (e) => { err = e; wake(); }); sock.on('close', onEnd);
  return {
    async read(n, timeoutMs = 10000) {
      const deadline = Date.now() + timeoutMs;
      while (buf.length < n) {
        if (err) throw err;
        const left = deadline - Date.now();
        if (left <= 0) throw new Error('timed out');
        await new Promise((res, rej) => { waiter = res; setTimeout(() => { if (waiter === res) { waiter = null; rej(new Error('timed out')); } }, left); });
      }
      const out = buf.subarray(0, n); buf = buf.subarray(n); return out;
    },
    rest() { const r = buf; buf = Buffer.alloc(0); return r; },
    detach() { sock.off('data', onData); },
  };
}

const connect = (host, port) => new Promise((resolve, reject) => {
  const s = net.connect({ host, port });
  s.setTimeout(10000, () => { s.destroy(new Error('connect timed out')); });
  s.once('connect', () => { s.setTimeout(0); resolve(s); });
  s.once('error', reject);
});

// Which security types does the server offer? Returns an array of type numbers.
export async function probe(host, port) {
  const s = await connect(host, port);
  try {
    const r = reader(s);
    await r.read(12);
    s.write('RFB 003.008\n');
    const n = (await r.read(1))[0];
    if (n === 0) return [];
    return [...(await r.read(n))];
  } finally { s.destroy(); }
}

const SUBTYPES = [259 /* TLSPlain */, 262 /* X509Plain */];

// Log in to a wayvnc-style server. Resolves to the authenticated socket (post SecurityResult).
export async function loginVeNCrypt(host, port, user, pass) {
  const raw = await connect(host, port);
  try {
    let r = reader(raw);
    await r.read(12);
    raw.write('RFB 003.008\n');
    const n = (await r.read(1))[0];
    const types = [...(await r.read(n))];
    if (!types.includes(19)) throw new Error('Server does not offer VeNCrypt');
    raw.write(Buffer.from([19]));
    const ver = await r.read(2);
    if (ver[0] !== 0 || ver[1] < 2) throw new Error('Unsupported VeNCrypt version');
    raw.write(Buffer.from([0, 2]));
    if ((await r.read(1))[0] !== 0) throw new Error('VeNCrypt version rejected');
    const count = (await r.read(1))[0];
    const subs = [];
    for (let i = 0; i < count; i++) subs.push((await r.read(4)).readUInt32BE(0));
    const pick = SUBTYPES.find((t) => subs.includes(t));
    if (!pick) throw new Error('Server offers no supported login type (' + subs.join(',') + ')');
    const sel = Buffer.alloc(4); sel.writeUInt32BE(pick); raw.write(sel);

    // Some servers (wayvnc/neatvnc, libvncserver) answer the choice with a one-byte accept flag
    // before the TLS handshake; others go straight to TLS. Handle both.
    const ack = await r.read(1, 800).catch(() => null);
    if (ack && ack[0] === 0) throw new Error('Server rejected the login type');
    r.detach(); // TLS starts right after this
    const secure = await new Promise((resolve, reject) => {
      const t = tls.connect({ socket: raw, rejectUnauthorized: false }, () => resolve(t)); // self-signed cert on the Pi itself
      t.once('error', reject);
    });
    r = reader(secure);
    const u = Buffer.from(user, 'utf8'), p = Buffer.from(pass, 'utf8');
    const head = Buffer.alloc(8); head.writeUInt32BE(u.length, 0); head.writeUInt32BE(p.length, 4);
    secure.write(Buffer.concat([head, u, p]));
    const res = (await r.read(4)).readUInt32BE(0);
    if (res !== 0) {
      let reason = 'Login rejected';
      try { const len = (await r.read(4, 2000)).readUInt32BE(0); reason = (await r.read(len, 2000)).toString(); } catch {}
      secure.destroy();
      throw new Error(reason);
    }
    r.detach();
    return { sock: secure, early: r.rest() };
  } catch (e) { raw.destroy(); throw e; }
}

// Browser-facing side: pretend to be a server with no authentication.
export async function handshakeBrowser(ws, rdr) {
  ws.send(Buffer.from('RFB 003.008\n'));
  await rdr.read(12);
  ws.send(Buffer.from([1, 1]));
  await rdr.read(1);
  ws.send(Buffer.alloc(4)); // SecurityResult: OK
}

export function failBrowser(ws, reason) {
  const msg = Buffer.from(reason, 'utf8');
  const out = Buffer.alloc(1 + 4 + msg.length); out.writeUInt32BE(msg.length, 1); msg.copy(out, 5);
  ws.send(Buffer.from('RFB 003.008\n'));
  setTimeout(() => { ws.send(out); setTimeout(() => ws.close(), 200); }, 150);
}
