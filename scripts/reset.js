'use strict';

// 데이터베이스를 지우고 가상(DEMO) 데이터로 다시 채웁니다. 서버를 끈 상태에서 실행하세요.
const fs = require('node:fs');
const { DB_PATH, open } = require('../src/db');
const { seed } = require('../src/seed');

for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(DB_PATH + suffix); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
const db = open();
seed(db);
db.close();
console.log(`초기화 완료: ${DB_PATH}`);
