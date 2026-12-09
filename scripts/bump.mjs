// Usage: node scripts/bump.mjs 0.3.0
// One version for everything: VERSION, extension manifest, gateway + web package.json.
// The Android app and the web bundle read VERSION at build time.
import fs from 'node:fs';
const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v || '')) { console.error('Usage: node scripts/bump.mjs MAJOR.MINOR.PATCH'); process.exit(1); }
fs.writeFileSync('VERSION', v + '\n');
for (const f of ['extension/manifest.json', 'gateway/package.json', 'web/package.json']) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.version = v;
  fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
}
console.log('Version set to', v, '- now add a CHANGELOG.md entry, commit, and push.');
