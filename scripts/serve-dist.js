'use strict';

/* 웹 체험판(dist/index.html)을 이 컴퓨터에서 확인하는 작은 서버: npm run preview:web */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT) || 3100;
const file = path.join(__dirname, '..', 'dist', 'index.html');

http.createServer((req, res) => {
  if (new URL(req.url, 'http://localhost').pathname !== '/') { res.writeHead(404); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('먼저 npm run build:web 을 실행하세요.'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`웹 체험판 미리보기: http://localhost:${PORT}/`));
