'use strict';

/* 웹 체험판 만들기: node scripts/build-web.js
 * 서버판과 같은 화면(public/)과 API 코드(src/)를 한 장짜리 dist/index.html로 묶습니다.
 * 이 파일은 서버 없이 열리며 claude.ai 아티팩트로 발행할 수 있습니다. */

const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// 브라우저에서 돌릴 서버 모듈(node 전용 모듈인 db.js는 빼고 web/local-runtime.js가 대신합니다)
const MODULES = ['schema', 'dates', 'validate', 'settlement', 'seed', 'api'];
const modules = MODULES.map((name) => {
  const src = read(`src/${name}.js`);
  const bad = src.match(/require\(['"](node:[^'"]+|fs|path|http)['"]\)/);
  if (bad) throw new Error(`src/${name}.js는 브라우저에서 쓸 수 없는 모듈(${bad[1]})을 씁니다.`);
  return `${JSON.stringify(name)}: function (module, exports, require, process) {\n${src}\n}`;
}).join(',\n');

// <script> 안에 그대로 넣으므로 닫는 태그가 끼어들지 않게 막습니다.
const safe = (s) => s.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

const parts = {
  '/*__CSS__*/': read('public/css/style.css').replace(/<\/style/gi, '<\\/style'),
  '/*__MODULES__*/': safe(modules),
  '/*__RUNTIME__*/': safe(read('web/local-runtime.js')),
  '/*__COMMON__*/': safe(read('public/js/common.js')),
  '/*__ADMIN__*/': safe(read('public/js/admin.js')),
  '/*__MOBILE__*/': safe(read('public/js/m.js')),
};

// replace()는 내용 속 $ 기호를 특수 문자로 해석하므로 split/join으로 바꿉니다.
let html = read('web/shell.html');
for (const [mark, content] of Object.entries(parts)) {
  if (!html.includes(mark)) throw new Error(`web/shell.html에 ${mark} 자리가 없습니다.`);
  html = html.split(mark).join(content);
}

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', 'index.html');
fs.writeFileSync(out, html);
console.log(`웹 체험판을 만들었습니다: ${path.relative(root, out)} (${(Buffer.byteLength(html) / 1024).toFixed(0)} KB)`);
