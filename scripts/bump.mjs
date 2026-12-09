// Usage: node scripts/bump.mjs v1.2      (also accepts 1.2)
// Versions look like v1.0, v1.2, v1.3. One version for everything: VERSION, the extension manifest,
// and the package.json files. The web bundle and Android app read VERSION at build time.
import fs from 'node:fs';
const m = /^v?(\d+)\.(\d+)$/.exec(process.argv[2] || '');
if (!m) { console.error('Usage: node scripts/bump.mjs v1.2'); process.exit(1); }
const [, major, minor] = m;
const label = `${major}.${minor}`;
fs.writeFileSync('VERSION', label + '\n');
const man = JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8'));
man.version = `${major}.${minor}`;          // Chrome needs dotted numbers
man.version_name = `v${label}`;              // what people see
fs.writeFileSync('extension/manifest.json', JSON.stringify(man, null, 2) + '\n');
for (const f of ['gateway/package.json', 'web/package.json']) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.version = `${major}.${minor}.0`;
  fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
}
console.log(`Version set to v${label}. Now add a CHANGELOG.md entry, commit and push; the APK is named PiHub-v${label}.apk.`);
