import { build } from 'esbuild';
import fs from 'node:fs';
const out = '../gateway/public';
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const WEB_VERSION = fs.readFileSync('../VERSION', 'utf8').trim();
// noVNC uses a top-level await, which breaks old Android WebViews (Chrome < 89).
// Swap it for a promise so the bundle can be lowered to old browsers.
const noTLA = { name: 'no-tla', setup(b) {
  b.onLoad({ filter: /novnc[\\/]core[\\/]util[\\/]browser\.js$/ }, async (a) => {
    let src = fs.readFileSync(a.path, 'utf8');
    src = src.replace('supportsWebCodecsH264Decode = await _checkWebCodecsH264DecodeSupport();',
      '_checkWebCodecsH264DecodeSupport().then((v) => { supportsWebCodecsH264Decode = v; }).catch(() => {});');
    return { contents: src, loader: 'js' };
  });
} };
await build({
  plugins: [noTLA],
  define: { __WEB_VERSION__: JSON.stringify(WEB_VERSION) },
  entryPoints: ['src/app.js'],
  bundle: true, format: 'iife', target: ['chrome67', 'safari14'], minify: true,
  outfile: `${out}/app.js`, loader: { '.css': 'text' },
});
for (const f of ['index.html', 'diag.html', 'style.css', 'manifest.webmanifest', 'icon.svg', 'sw.js']) fs.copyFileSync(`src/${f}`, `${out}/${f}`);
console.log('web built ->', out);
