import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Package Vite's production output. Reject changes to the asset layout so a
// pilot never receives a file that silently depends on the rest of dist/.
const output = join('dist', 'Laminar-79.html');
const included = new Set([output]);
function readAsset(name: string): string {
  const path = join('dist', name);
  included.add(path);
  return readFileSync(path, 'utf8');
}

const html = readAsset('index.html');
const entry = html.match(/<script type="module" crossorigin src="\/(assets\/index-[\w-]+\.js)"><\/script>/);
const style = html.match(/<link rel="stylesheet" crossorigin href="\/(assets\/index-[\w-]+\.css)">/);
const favicon = html.match(
  /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="data:image\/svg\+xml,[^"<>]*"\s*\/?>/i
);
if (favicon) {
  const iconData = favicon[0].slice(favicon[0].indexOf(',') + 1);
  if (/(?:href|src|srcset)\s*=|url\s*\(|https?:\/\/(?!www\.w3\.org\/2000\/svg\b)/i.test(iconData)) {
    throw new Error('Unsupported assets in dist/index.html');
  }
}
const remainingHtml = html
  .replace(entry?.[0] ?? '', '')
  .replace(style?.[0] ?? '', '')
  .replace(favicon?.[0] ?? '', '');
if (!entry || !style || /\s(?:src|href|srcset)\s*=/i.test(remainingHtml)) {
  throw new Error('Unsupported assets in dist/index.html');
}

const css = readAsset(style[1]);
if (/@import|url\s*\(|<\/style/i.test(css)) throw new Error(`Unsupported CSS in ${style[1]}`);

let js = readAsset(entry[1]);
// Only inline Vite's hashed local surface maps. Unknown dependencies still
// fail the layout check below, including any external worker dependencies.
js = js.replace(/"\/(assets\/[\w.-]+-[\w-]+\.webp)"/g, (_, name: string) => {
  const path = join('dist', name);
  included.add(path);
  return JSON.stringify('data:image/webp;base64,' + readFileSync(path).toString('base64'));
});
const worker = js.match(/new Worker\(new URL\("\/(assets\/region\.worker-[\w-]+\.js)",\s*import\.meta\.url\),\s*\{type:"module"\}\)/);
if (worker) {
  // Chrome rejects module blob workers on file origins. Vite bundles this
  // worker as a standalone classic script. Reuse its URL for every region.
  const source = JSON.stringify(readAsset(worker[1]));
  const url = `const portableRegionURL = URL.createObjectURL(new Blob([${source}], {type:"text/javascript"}));`;
  js = url + '\n' + js.replace(worker[0], 'new Worker(portableRegionURL)');
}
if (/\/assets\/|\b(?:import|export|importScripts)\b/.test(js)) throw new Error('Unsupported JavaScript asset or module');

for (const file of readdirSync('dist', { recursive: true, withFileTypes: true })) {
  const path = join(file.parentPath, file.name);
  if (!file.isDirectory() && !included.has(path)) throw new Error(`Unsupported asset ${path}`);
}

const licenses = ['LICENSE', 'node_modules/three/LICENSE'].map(path => readFileSync(path, 'utf8')).join('\n');
// Use callbacks so replacement tokens in the generated code (e.g. $&) stay literal.
const script = js.replace(/<(?=\/?script)/gi, '\\x3c');
const portable = html
  .replace(style[0], () => `<style>${css}</style>`)
  .replace(entry[0], () => `<!--\n${licenses}-->\n<script type="module">\n${script}\n</script>`);
writeFileSync(output, portable);
console.log(`Wrote ${output}`);
