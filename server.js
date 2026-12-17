'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { open, DB_PATH } = require('./src/db');
const { seed } = require('./src/seed');
const { createApi } = require('./src/api');

const PORT = Number(process.env.PORT) || 3000;
// 1차 개발에는 로그인이 없으므로 기본값은 이 컴퓨터에서만 접속(127.0.0.1)입니다.
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
const PAGES = { '/': '/index.html', '/admin': '/admin.html', '/m': '/m.html' };

const db = open();
if (seed(db)) console.log('가상(DEMO) 데이터를 만들었습니다.');
const api = createApi(db);

function serveStatic(pathname, res) {
  let p;
  try { p = decodeURIComponent(pathname); } catch { p = ''; }
  p = PAGES[p] || p;
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('페이지를 찾을 수 없습니다.');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    api.handle(req, res, url);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return;
  }
  serveStatic(url.pathname, res);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`포트 ${PORT}을(를) 이미 다른 프로그램이 쓰고 있습니다.`);
    console.error('이미 켜 둔 서버 창이 있으면 그 창을 쓰거나 닫고 다시 실행하세요.');
    console.error('다른 포트로 실행하려면:  $env:PORT=3001; npm start');
  } else {
    console.error('서버를 시작하지 못했습니다:', err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('M-SPINNING OPS 서버가 시작되었습니다.');
  console.log(`  시작 화면   http://localhost:${PORT}/`);
  console.log(`  본사 관리자 http://localhost:${PORT}/admin`);
  console.log(`  강사 모바일 http://localhost:${PORT}/m`);
  console.log(`  데이터베이스 ${DB_PATH}`);
});

function shutdown() {
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
