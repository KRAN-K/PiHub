import { build } from 'esbuild';
import fs from 'node:fs';
const out = '../gateway/public';
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const WEB_VERSION = fs.readFileSync('../VERSION', 'utf8').trim();
await build({
  define: { __WEB_VERSION__: JSON.stringify(WEB_VERSION) },
  entryPoints: ['src/app.js'],
  bundle: true, format: 'esm', target: 'es2022', minify: true,
  outfile: `${out}/app.js`, loader: { '.css': 'text' },
});
for (const f of ['index.html', 'style.css', 'manifest.webmanifest', 'icon.svg', 'sw.js']) fs.copyFileSync(`src/${f}`, `${out}/${f}`);
console.log('web built ->', out);
