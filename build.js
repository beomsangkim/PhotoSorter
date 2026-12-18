// index.html + style.css + js/*.js 를 하나의 HTML 파일로 합칩니다.
// 실행: node photo_sorter/build.js  →  photo_sorter/dist/photo_sorter.html
const fs = require('fs');
const path = require('path');

const root = __dirname;
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let html = read('index.html');

html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g,
  (_, href) => `<style>\n${read(href)}</style>`);

html = html.replace(/<script src="([^"]+)"><\/script>/g,
  (_, src) => `<script>\n${read(src).replace(/<\/script/gi, '<\\/script')}</script>`);

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', 'photo_sorter.html');
fs.writeFileSync(out, html);
console.log(`만들었습니다: ${path.relative(process.cwd(), out)} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
