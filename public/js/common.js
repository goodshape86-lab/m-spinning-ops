'use strict';

/* 관리자 화면과 강사 화면이 함께 쓰는 도구 */

const API = {
  async req(method, url, body) {
    // 웹 체험판: 서버 대신 브라우저 안의 데이터베이스로 같은 API를 처리합니다.
    if (window.OPS_LOCAL) {
      const { status, data } = await window.OPS_LOCAL.request(method, url, body);
      if (status !== 200) throw new Error((data && data.error) || `요청에 실패했습니다. (${status})`);
      return data;
    }
    const opt = { method, headers: {} };
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    const res = await fetch(url, opt);
    let data = null;
    try { data = await res.json(); } catch { /* 본문 없음 */ }
    if (!res.ok) throw new Error((data && data.error) || `요청에 실패했습니다. (${res.status})`);
    return data;
  },
  get(url, params) { return API.req('GET', params ? `${url}?${qs(params)}` : url); },
  post(url, body) { return API.req('POST', url, body || {}); },
  put(url, body) { return API.req('PUT', url, body || {}); },
  del(url) { return API.req('DELETE', url); },
};

function qs(obj) {
  const p = new URLSearchParams();
  for (const [k, val] of Object.entries(obj)) if (val !== undefined && val !== null && val !== '') p.set(k, val);
  return p.toString();
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const won = (n) => (n === null || n === undefined ? '-' : `${Number(n).toLocaleString('ko-KR')}원`);
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const pad2 = (n) => String(n).padStart(2, '0');

function fmtDate(s, withYear = false) {
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  const w = WD[new Date(y, m - 1, d).getDay()];
  return `${withYear ? `${y}. ` : ''}${m}/${d}(${w})`;
}

function fmtMonth(m) {
  const [y, mo] = m.split('-').map(Number);
  return `${y}년 ${mo}월`;
}

function localDate(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function toast(msg, type = 'ok') {
  let box = document.querySelector('.toast-box');
  if (!box) {
    box = document.createElement('div');
    box.className = 'toast-box';
    box.setAttribute('role', 'status');
    document.body.appendChild(box);
  }
  const t = document.createElement('div');
  t.className = `toast ${type === 'ok' ? '' : type}`;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), type === 'bad' ? 6000 : 3500);
}

function showWarnings(res) {
  (res && res.warnings ? res.warnings : []).forEach((w) => toast(w, 'warn'));
}

/** 폼 값을 객체로. data-type="int"는 문자열 그대로 두고 서버에서 검증합니다. */
function formValues(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') {
      if (el.dataset.multi) {
        out[el.name] = out[el.name] || [];
        if (el.checked) out[el.name].push(el.value);
      } else out[el.name] = el.checked;
    } else if (el.type === 'radio') {
      if (el.checked) out[el.name] = el.value;
    } else out[el.name] = el.value;
  }
  return out;
}

/** <dialog> 모달. onSubmit이 true가 아닌 값을 돌려주면 닫힙니다. 오류는 모달 안에 표시합니다. */
function openModal(title, bodyHtml, onSubmit) {
  const dlg = document.createElement('dialog');
  dlg.innerHTML = `
    <div class="dlg-head"><h2>${esc(title)}</h2><button type="button" class="close" aria-label="닫기">×</button></div>
    <div class="dlg-body"><form novalidate>${bodyHtml}<div class="error-box hidden" role="alert"></div></form></div>`;
  document.body.appendChild(dlg);
  const form = dlg.querySelector('form');
  const errBox = dlg.querySelector('.error-box');
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector('.close').addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  form.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    errBox.classList.add('hidden');
    if (btn) btn.disabled = true;
    try {
      const keep = await onSubmit(formValues(form), form);
      if (keep !== true) close();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
      errBox.style.marginTop = '12px';
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  dlg.showModal();
  const first = form.querySelector('input:not([type=hidden]), select, textarea');
  if (first) first.focus();
  return { dlg, form, close };
}

/** 확인 창. 브라우저 기본 confirm()은 막히는 환경이 있어 화면 안 대화상자로 묻습니다. Promise<boolean> */
function confirmBox(message, okLabel = '확인') {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'confirm';
    dlg.innerHTML = `<div class="dlg-body"><p class="confirm-msg"></p>
      <div class="form-actions"><button type="button" data-v="0">취소</button><button type="button" class="primary" data-v="1"></button></div></div>`;
    dlg.querySelector('.confirm-msg').textContent = message;
    dlg.querySelector('[data-v="1"]').textContent = okLabel;
    document.body.appendChild(dlg);
    const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
    dlg.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => done(b.dataset.v === '1')));
    dlg.showModal();
    dlg.querySelector('[data-v="1"]').focus();
  });
}

/** 파일 내려받기. 웹 체험판은 OPS_LOCAL.saveFile(내려받기 권한 또는 복사 창)을 씁니다. */
async function saveTextFile(filename, text, type = 'text/csv;charset=utf-8') {
  if (window.OPS_LOCAL && window.OPS_LOCAL.saveFile) return window.OPS_LOCAL.saveFile(filename, text, type);
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

const LEAVE_STATUS = {
  pending: ['승인 대기', 'warn'],
  approved: ['승인', 'ok'],
  rejected: ['반려', 'bad'],
  cancelled: ['취소', ''],
};
const LEAVE_KIND = { leave: '휴무', substitute: '대타 제안' };
const RECON_STATUS = {
  match: ['일치', 'ok'],
  instructor_mismatch: ['강사명 다름', 'bad'],
  center_missing: ['센터 보고 없음', 'bad'],
  instructor_missing: ['강사 기록 없음', 'bad'],
  duplicate: ['중복', 'bad'],
};

const badge = (text, cls = '') => `<span class="badge ${cls}">${esc(text)}</span>`;
const statusBadge = (map, key) => { const [t, c] = map[key] || [key, '']; return badge(t, c); };

/** 수업 기록 입력 폼(관리자·강사 공용). 숫자는 0~999 정수만 허용됩니다. */
function recordFormHtml(schedule, instructors, rec) {
  const r = rec || {};
  const actual = r.actual_instructor_id || schedule.instructor_id || '';
  const num = (name, label) => `
    <div class="field"><label>${label}
      <input name="${name}" type="number" inputmode="numeric" min="0" max="999" step="1" required value="${esc(r[name] ?? '')}"></label></div>`;
  return `
    <p class="muted small">${esc(fmtDate(schedule.date, true))} ${esc(schedule.start_time)}~${esc(schedule.end_time)} · ${esc(schedule.center_name)}</p>
    <div class="form-grid m-form">
      <div class="field full"><label>실제 진행 강사
        <select name="actual_instructor_id" required>
          ${instructors.map((i) => `<option value="${i.id}" ${i.id === actual ? 'selected' : ''}>${esc(i.name)} (${esc(i.level)})</option>`).join('')}
        </select></label></div>
      ${num('participants', '참여 인원')}
      ${num('trial_count', '체험자 수')}
      ${num('trial_registered', '체험자 중 등록')}
      ${num('new_members', '신규 등록')}
      ${num('re_registrations', '재등록')}
      <div class="field full"><label>시설 특이사항
        <input name="facility_note" maxlength="300" placeholder="예: 바이크 3번 페달 소음" value="${esc(r.facility_note || '')}"></label></div>
      <div class="field full"><label>메모
        <input name="note" maxlength="300" value="${esc(r.note || '')}"></label></div>
    </div>
    <p class="hint">숫자는 0 이상 999 이하의 정수만 입력할 수 있습니다.</p>
    <div class="form-actions"><button type="button" data-close>취소</button><button type="submit" class="primary">${rec ? '기록 수정' : '기록 저장'}</button></div>`;
}
