// index.html + style.css + js/*.js 를 하나의 HTML 파일로 합칩니다.
// 배포 파일에서는 주석과 들여쓰기를 빼서 가볍게 만듭니다. 소스의 주석은 그대로 둡니다.
// 실행: node build.js  →  dist/photo_sorter.html
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = __dirname;
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// JS 줄이기. 이 프로젝트 코드는 문자열 안에 '//'가 없고 여러 줄 문자열도 없다는 전제입니다.
// 전제가 깨져서 문법이 망가지면 아래 검사에서 빌드가 멈춥니다.
function minifyJs(code, file) {
  const out = code
    .split('\n')
    .map((line) => line.replace(/\s+\/\/ .*$/, '').trim())        // 줄 끝 주석, 들여쓰기
    .filter((line) => line && !line.startsWith('//'))            // 빈 줄, 주석 줄
    .filter((line) => !line.startsWith("if (typeof module ==="))  // Node 테스트용 줄
    .join('\n');
  new vm.Script(out, { filename: file }); // 문법 검사
  return out;
}

function minifyCss(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

let html = read('index.html')
  .replace(/<!--[\s\S]*?-->/g, '')
  .split('\n').map((line) => line.trim()).filter(Boolean).join('\n');

html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g,
  (_, href) => `<style>${minifyCss(read(href))}</style>`);

// 스크립트 여러 개를 하나로 합칩니다.
const scripts = [];
html = html.replace(/<script src="([^"]+)"><\/script>\n?/g, (_, src) => {
  scripts.push(minifyJs(read(src), src));
  return '';
});
// esbuild가 설치되어 있으면(npm install) 변수 이름까지 줄여 더 가볍게 만듭니다. 없으면 위 방식만 씁니다.
let joined = scripts.join('\n');
try {
  joined = require('esbuild').transformSync(joined, { minify: true, charset: 'utf8', target: 'chrome100' }).code.trim();
} catch (e) {
  if (e.code !== 'MODULE_NOT_FOUND') throw e;
  console.log('esbuild가 없어서 기본 방식으로 줄입니다. 더 줄이려면: npm install');
}
const js = joined.replace(/<\/script/gi, '<\\/script');
// 함수로 넘겨야 합니다. 문자열로 넘기면 코드 속 '$&' 같은 글자를 replace가 특수 기호로 바꿔 버립니다.
html = html.replace('</body>', () => `<script>\n${js}\n</script>\n</body>`);
// 마지막 검사: 완성된 파일 안의 스크립트가 문법에 맞는지
new vm.Script(html.match(/<script>\n([\s\S]*)\n<\/script>/)[1], { filename: 'dist/photo_sorter.html' });

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', 'photo_sorter.html');
fs.writeFileSync(out, html);
const kb = Buffer.byteLength(html) / 1024;
console.log(`만들었습니다: ${path.relative(process.cwd(), out)} (${kb.toFixed(1)} KB)`);

// 크기 한도. 넘으면 빌드가 실패해서, 모르는 사이에 무거워지는 걸 막습니다.
const BUDGET_KB = 32;
if (kb > BUDGET_KB) {
  console.error(`크기 한도(${BUDGET_KB} KB)를 넘었습니다. 꼭 필요한 기능인지 확인하고, 필요하면 한도를 올리세요.`);
  process.exit(1);
}
