/* 웹 체험판 실행기
 * 서버판(src/*.js)과 같은 API 코드를 브라우저 안에서 돌립니다.
 * - 데이터베이스: sql.js(SQLite를 브라우저용으로 옮긴 것). 서버판의 node:sqlite와 같은 SQL을 씁니다.
 * - 저장: 이 브라우저의 IndexedDB. 방문자마다 자기 체험 데이터를 따로 가집니다.
 * build-web.js가 이 파일 위에 src 모듈을 __OPS_MODULES로 묶어 넣습니다.
 */
(function () {
  'use strict';

  const STORE_DB = 'm-spinning-ops';
  const STORE_KEY = 'db-v1';
  const procShim = { env: { OPS_EDITION: 'web' } };

  // ---------- CommonJS 모듈 묶음 ----------
  const cache = {};
  function req(name) {
    const key = name.replace(/^\.\//, '');
    if (cache[key]) return cache[key].exports;
    const fn = window.__OPS_MODULES[key];
    if (!fn) throw new Error(`모듈 없음: ${name}`);
    const module = { exports: {} };
    cache[key] = module;
    fn(module, module.exports, req, procShim);
    return module.exports;
  }

  // ---------- node:sqlite(DatabaseSync)와 같은 모양의 감싸개 ----------
  const norm = (p) => p.map((x) => (x === undefined ? null : typeof x === 'boolean' ? (x ? 1 : 0) : x));
  class Statement {
    constructor(raw, sql) { this.raw = raw; this.sql = sql; }
    _run(params, each) {
      const st = this.raw.prepare(this.sql);
      try {
        if (params.length) st.bind(norm(params));
        return each(st);
      } finally { st.free(); }
    }
    all(...p) { return this._run(p, (st) => { const out = []; while (st.step()) out.push(st.getAsObject()); return out; }); }
    get(...p) { return this._run(p, (st) => (st.step() ? st.getAsObject() : undefined)); }
    run(...p) {
      this._run(p, (st) => { st.step(); });
      const last = this.raw.exec('SELECT last_insert_rowid() AS id');
      return { changes: this.raw.getRowsModified(), lastInsertRowid: last.length ? last[0].values[0][0] : 0 };
    }
  }
  class Database {
    constructor(raw) { this.raw = raw; }
    prepare(sql) { return new Statement(this.raw, sql); }
    exec(sql) { this.raw.exec(sql); }
  }

  // ---------- IndexedDB 저장 ----------
  function idb() {
    return new Promise((resolve, reject) => {
      let r;
      try { r = indexedDB.open(STORE_DB, 1); } catch (e) { reject(e); return; }
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function loadBytes() {
    try {
      const d = await idb();
      return await new Promise((resolve) => {
        const g = d.transaction('kv').objectStore('kv').get(STORE_KEY);
        g.onsuccess = () => resolve(g.result || null);
        g.onerror = () => resolve(null);
      });
    } catch { return null; }
  }
  async function writeBytes(bytes) {
    try {
      const d = await idb();
      await new Promise((resolve, reject) => {
        const t = d.transaction('kv', 'readwrite');
        if (bytes) t.objectStore('kv').put(bytes, STORE_KEY); else t.objectStore('kv').delete(STORE_KEY);
        t.oncomplete = resolve;
        t.onerror = () => reject(t.error);
      });
      return true;
    } catch { return false; }
  }

  // ---------- 시작 ----------
  let SQL = null;
  let db = null;
  let api = null;
  let persistent = true;
  let saveTimer = null;

  function freshDatabase(bytes) {
    const raw = bytes ? new SQL.Database(bytes) : new SQL.Database();
    raw.exec('PRAGMA foreign_keys = ON;');
    const wrapped = new Database(raw);
    wrapped.exec(req('./schema').SCHEMA);
    if (!bytes) req('./seed').seed(wrapped);
    return wrapped;
  }

  async function save() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!db) return;
    const bytes = db.raw.export();
    db.raw.exec('PRAGMA foreign_keys = ON;'); // export()가 연결을 다시 열어 설정이 풀리는 것을 막습니다.
    persistent = await writeBytes(bytes);
  }
  const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 250); };

  const ready = (async () => {
    if (typeof window.initSqlJs !== 'function') throw new Error('데이터 엔진(sql.js)을 불러오지 못했습니다. 인터넷 연결을 확인하고 새로고침하세요.');
    SQL = await window.initSqlJs();
    const bytes = await loadBytes();
    try {
      db = freshDatabase(bytes);
    } catch (e) {
      console.warn('저장된 체험 데이터를 읽지 못해 새로 만듭니다.', e);
      db = freshDatabase(null);
    }
    api = req('./api').createApi(db);
    if (!bytes) await save();
  })();

  addEventListener('pagehide', () => { if (saveTimer) save(); });

  // claude.ai에 발행된 페이지에서는 내려받기 권한(downloads)을 씁니다. 없으면 복사 창으로 대신합니다.
  let downloads = null;
  try {
    if (window.claude && typeof window.claude.use === 'function') {
      window.claude.use('downloads').then((d) => { downloads = d; }, () => {});
    }
  } catch { /* 권한 없음 */ }

  async function copyDialog(filename, text) {
    const dlg = document.createElement('dialog');
    dlg.innerHTML = `<div class="dlg-head"><h2></h2><button type="button" class="close" aria-label="닫기">×</button></div>
      <div class="dlg-body"><p class="muted small">이 화면에서는 파일을 바로 저장할 수 없어 내용을 보여 드립니다. 복사해서 메모장에 붙여 넣고
      <b class="fname"></b> 이름으로 저장하면 엑셀에서 열립니다.</p>
      <textarea readonly rows="12" style="width:100%;font:12px/1.4 ui-monospace,Consolas,monospace"></textarea>
      <div class="form-actions"><button type="button" class="close2">닫기</button><button type="button" class="primary copy">전체 복사</button></div></div>`;
    dlg.querySelector('h2').textContent = filename;
    dlg.querySelector('.fname').textContent = filename;
    dlg.querySelector('textarea').value = text.replace(/^﻿/, '');
    document.body.appendChild(dlg);
    const close = () => { dlg.close(); dlg.remove(); };
    dlg.querySelector('.close').onclick = close;
    dlg.querySelector('.close2').onclick = close;
    dlg.querySelector('.copy').onclick = async () => {
      try { await navigator.clipboard.writeText(dlg.querySelector('textarea').value); window.toast && toast('복사했습니다.'); } catch {
        dlg.querySelector('textarea').select();
        window.toast && toast('자동 복사가 막혀 있습니다. 선택된 내용을 Ctrl+C로 복사하세요.', 'warn');
      }
    };
    dlg.showModal();
  }

  window.OPS_LOCAL = {
    ready,
    isPersistent: () => persistent,
    async request(method, url, body) {
      await ready;
      const u = new URL(url, 'https://ops.local');
      const input = body === undefined ? {} : JSON.parse(JSON.stringify(body));
      const res = await api.dispatch(method, u.pathname, Object.fromEntries(u.searchParams), input);
      if (method !== 'GET' && res.status === 200) scheduleSave();
      return res;
    },
    /** 체험 데이터를 처음 상태로 되돌립니다. */
    async reset() {
      await ready;
      db.raw.close();
      db = freshDatabase(null);
      api = req('./api').createApi(db);
      await save();
    },
    async saveFile(filename, text) {
      if (downloads) {
        try {
          await downloads.save({ filename, data: text });
          window.toast && toast('파일을 저장했습니다.');
          return true;
        } catch (e) {
          if (e && e.code === 'declined') return false;
          if (e && e.code === 'rate_limited') { window.toast && toast('잠시 뒤 다시 눌러 주세요.', 'warn'); return false; }
        }
      }
      // 일반 웹사이트(GitHub Pages 등)에서는 브라우저 내려받기로 저장합니다.
      if (!window.claude) {
        const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return true;
      }
      // claude.ai 안에서 내려받기 권한이 없는 경우(외부 방문자 등)에는 복사 창을 보여 줍니다.
      await copyDialog(filename, text);
      return false;
    },
  };
})();
