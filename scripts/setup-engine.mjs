import fs from 'node:fs';
import path from 'node:path';

const src = path.resolve('node_modules/stockfish/bin');
const dest = path.resolve('public/engine');
fs.mkdirSync(dest, { recursive: true });

const files = fs.readdirSync(src);
// Prefer the lite single-threaded build (no SharedArrayBuffer requirement).
const js = files.find(f => f.includes('lite-single') && f.endsWith('.js'))
  || files.find(f => f.includes('single') && f.endsWith('.js'))
  || files.find(f => f.endsWith('-asm.js'));
if (!js) throw new Error('No single-threaded stockfish build found in ' + src);

const stem = js.replace(/\.js$/, '');
for (const f of files.filter(f => f.startsWith(stem))) {
  fs.copyFileSync(path.join(src, f), path.join(dest, f));
}
fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify({ js }));
console.log('Engine installed:', js);
