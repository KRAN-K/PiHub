// Signs extension/ into windows/extension.crx with a fixed key, so the Chrome extension keeps
// the same ID (eloahibimodjbhiejnakibicbdhdagbn) across every version, and writes windows/update.xml
// pointing at it at the current VERSION. This is what lets PiHub-Setup.exe force-install the
// extension via a Chrome policy (ExtensionInstallForcelist) without it being on the Chrome Web Store.
//
// Usage:
//   CHROME_EXT_KEY_B64=<base64 of the .pem private key> node scripts/build-extension-crx.mjs
// or, for a local one-off build with the key saved to a file:
//   node scripts/build-extension-crx.mjs path/to/key.pem
//
// The key never changes once generated -- losing it means a future rebuild gets a new extension ID,
// and everyone who already has this one force-installed would end up with two. Keep it only as the
// GitHub Actions secret CHROME_EXT_KEY_B64 (set once with `gh secret set CHROME_EXT_KEY_B64 < key.pem.b64`);
// don't commit the .pem itself.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const keyPath = process.argv[2];
let pem;
if (keyPath) pem = fs.readFileSync(keyPath, 'utf8');
else if (process.env.CHROME_EXT_KEY_B64) pem = Buffer.from(process.env.CHROME_EXT_KEY_B64, 'base64').toString('utf8');
else { console.error('Usage: node scripts/build-extension-crx.mjs <key.pem>  (or set CHROME_EXT_KEY_B64)'); process.exit(1); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pihub-crx-'));
const keyFile = path.join(tmp, 'key.pem');
fs.writeFileSync(keyFile, pem, { mode: 0o600 });

// Extension ID = first 16 bytes of SHA-256(DER SubjectPublicKeyInfo), each nibble mapped a-p.
// This is the same algorithm Chrome itself uses, so it matches what gets force-installed.
const pub = crypto.createPublicKey(pem).export({ type: 'spki', format: 'der' });
const digest = crypto.createHash('sha256').update(pub).digest();
const id = [...digest.subarray(0, 16)].flatMap((b) => [b >> 4, b & 0xf]).map((n) => String.fromCharCode(97 + n)).join('');

const extDir = path.resolve('extension');
const chrome = ['google-chrome-stable', 'google-chrome', 'chromium-browser', 'chromium', process.env.CHROME_PATH]
  .filter(Boolean).find((c) => { try { execFileSync('which', [c]); return true; } catch { return false; } });
if (!chrome) { console.error('No Chrome/Chromium binary found (checked google-chrome-stable, google-chrome, chromium-browser, chromium, $CHROME_PATH)'); process.exit(1); }

execFileSync(chrome, ['--headless', '--no-sandbox', `--pack-extension=${extDir}`, `--pack-extension-key=${keyFile}`]);
const builtCrx = `${extDir}.crx`; // chrome writes it next to the source dir, e.g. extension.crx
fs.mkdirSync('windows', { recursive: true });
fs.copyFileSync(builtCrx, 'windows/extension.crx');
fs.rmSync(builtCrx, { force: true });
fs.rmSync(tmp, { recursive: true, force: true });

const version = fs.readFileSync('VERSION', 'utf8').trim().replace(/^v/, '');
const xml = `<?xml version='1.0' encoding='UTF-8'?>\n<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>\n  <app appid='${id}'>\n    <updatecheck codebase='file:///C:/ProgramData/PiHub/extension/extension.crx' version='${version}.0' />\n  </app>\n</gupdate>\n`;
fs.writeFileSync('windows/update.xml', xml);

console.log(`Signed windows/extension.crx + windows/update.xml for v${version} (extension id ${id})`);
