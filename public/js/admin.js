'use strict';

/* 본사 관리자 화면 (해시 라우팅: #view, #view-2026-11, #view-2026-11-c2) */

const main = document.getElementById('main');
const state = { today: localDate(), month: localDate().slice(0, 7), centers: [], instructors: [], levels: [] };

const activeCenters = () => state.centers.filter((c) => c.active);
const activeInstructors = () => state.instructors.filter((i) => i.active);
const centerName = (id) => (state.centers.find((c) => c.id === id) || {}).name || '-';
const isMonth = (s) => /^\d{4}-\d{2}$/.test(s || '');

async function loadRefs() {
  const [meta, centers, inst] = await Promise.all([API.get('/api/meta'), API.get('/api/centers'), API.get('/api/instructors')]);
  state.today = meta.today;
  state.meta = meta;
  state.centers = centers;
  state.instructors = inst.items;
  state.levels = inst.levels;
}

const monthPicker = (value, id = 'month') => `<label class="nowrap">월 <input type="month" id="${id}" value="${esc(value)}"></label>`;
const centerOptions = (selected, { all = true, onlyActive = true } = {}) =>
  `${all ? '<option value="">전체 센터</option>' : ''}${(onlyActive ? activeCenters() : state.centers)
    .map((c) => `<option value="${c.id}" ${String(c.id) === String(selected) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}`;
const instructorOptions = (selected, { empty = '전체 강사', list = activeInstructors() } = {}) =>
  `${empty !== null ? `<option value="">${esc(empty)}</option>` : ''}${list
    .map((i) => `<option value="${i.id}" ${String(i.id) === String(selected) ? 'selected' : ''}>${esc(i.name)} (${esc(i.level)})</option>`).join('')}`;

const views = {};

/* =========================================================
 * 01 통합 운영 대시보드
 * ========================================================= */
views.dashboard = async (el) => {
  const d = await API.get('/api/dashboard');
  const stat = (label, value, sub = '', accent = false) =>
    `<div class="stat ${accent ? 'accent' : ''}"><div class="label">${esc(label)}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
  const reconTable = (r) => `
    <h3>${esc(fmtMonth(r.month))}${r.month === d.month ? ' <span class="muted small">(진행 중)</span>' : ''}</h3>
    <div class="table-wrap"><table>
      <thead><tr><th>센터</th><th class="num">강사 보고</th><th class="num">센터 보고</th><th class="num">불일치</th><th>상태</th></tr></thead>
      <tbody>${r.centers.map((c) => `
        <tr>
          <td><a href="#reconcile-${r.month}-c${c.center_id}">${esc(c.name)}</a></td>
          <td class="num">${c.instructor_count}</td><td class="num">${c.center_count}</td>
          <td class="num">${c.mismatched ? `<b>${c.mismatched}</b>` : 0}</td>
          <td>${c.confirmation ? badge(`확정 ${c.confirmation.confirmed_count}회`, 'ok')
            : c.center_count === 0 ? badge('센터 보고 전') : c.unresolved ? badge(`확인 필요 ${c.unresolved}건`, 'bad') : badge('확정 대기', 'warn')}</td>
        </tr>`).join('')}</tbody>
    </table></div>`;

  el.innerHTML = `
    <div class="page-head">
      <div><h1>통합 운영 대시보드</h1><div class="desc">${esc(fmtDate(d.today, true))} 기준 · 강사, 센터, 수업, 대타, 정산 현황</div></div>
    </div>
    <section class="stats">
      ${stat('활동 강사', `${d.stats.instructors}명`)}
      ${stat('제휴센터', `${d.stats.centers}곳`)}
      ${stat('이번 달 수업', `${d.stats.month_classes}회`, `지난 수업 ${d.stats.month_done}회 · 기록 ${d.stats.month_records}건`)}
      ${stat('이번 달 대타', `${d.stats.month_substitutes}회`)}
      ${stat(`${fmtMonth(d.prev)} 청구`, won(d.prev_settlement.billing), `확정 센터 ${d.prev_settlement.confirmed_centers}/${d.prev_settlement.total_centers}`, true)}
      ${stat(`${fmtMonth(d.prev)} 지급 예정`, won(d.prev_settlement.payout), '미확정 센터는 제외', true)}
    </section>
    <div class="grid-2">
      <section class="card">
        <h2>오늘 처리할 일</h2>
        <ul class="tasks">${d.tasks.map((t) => `
          <li><a href="#${esc(t.link)}">${esc(t.label)}</a>${badge(`${t.count}건`, t.count ? 'warn' : 'ok')}</li>`).join('')}</ul>
      </section>
      <section class="card">
        <h2>오늘 수업 <span class="muted small">${d.today_classes.length}회</span></h2>
        ${d.today_classes.length ? `<div class="table-wrap"><table>
          <thead><tr><th>시간</th><th>센터</th><th>강사</th><th>기록</th></tr></thead>
          <tbody>${d.today_classes.map((s) => `
            <tr><td class="nowrap">${esc(s.start_time)}~${esc(s.end_time)}</td><td>${esc(s.center_name)}</td>
              <td>${s.instructor_name ? esc(s.instructor_name) : badge('미배정', 'bad')}${s.original_instructor_name ? ` ${badge('대타', 'info')}` : ''}</td>
              <td>${s.record_id ? badge('기록 완료', 'ok') : badge('기록 전')}</td></tr>`).join('')}</tbody>
        </table></div>` : '<p class="empty">오늘 예정된 수업이 없습니다.</p>'}
      </section>
    </div>
    <section class="card" style="margin-top:16px">
      <h2>센터별 실적 대조 현황</h2>
      <div class="grid-2">${d.recon.map(reconTable).join('')}</div>
    </section>`;
};

/* =========================================================
 * 02 강사 및 제휴센터 관리
 * ========================================================= */
views.people = async (el) => {
  const inst = state.instructors;
  const centers = state.centers;
  el.innerHTML = `
    <div class="page-head">
      <div><h1>강사 및 제휴센터 관리</h1><div class="desc">정산은 여기 등록된 강사 수업 단가와 센터 청구 단가를 사용합니다. 단가는 확정 시점 값으로 저장됩니다.</div></div>
    </div>
    <section class="card">
      <div class="page-head" style="margin-bottom:10px"><h2 style="margin:0">강사 ${inst.length}명</h2><button class="primary" data-act="add-inst">+ 강사 등록</button></div>
      <div class="table-wrap"><table>
        <thead><tr><th>강사</th><th>레벨</th><th>담당 센터</th><th>수업 가능 시간</th><th>연락처</th><th class="num">수업 단가</th><th></th></tr></thead>
        <tbody>${inst.map((i) => `
          <tr class="${i.active ? '' : 'muted'}">
            <td><b>${esc(i.name)}</b> ${i.active ? '' : badge('비활성')}</td>
            <td>${esc(i.level)}</td>
            <td>${i.center_ids.map((c) => esc(centerName(c))).join(', ') || '-'}</td>
            <td>${esc(i.available_time) || '-'}</td>
            <td class="nowrap">${esc(i.phone) || '-'}</td>
            <td class="num">${won(i.rate)}</td>
            <td class="nowrap"><button class="small" data-act="edit-inst" data-id="${i.id}">수정</button>
              ${i.active ? `<button class="small danger" data-act="off-inst" data-id="${i.id}">비활성</button>` : `<button class="small" data-act="on-inst" data-id="${i.id}">활성</button>`}</td>
          </tr>`).join('')}</tbody>
      </table></div>
    </section>
    <section class="card">
      <div class="page-head" style="margin-bottom:10px"><h2 style="margin:0">제휴센터 ${centers.length}곳</h2><button class="primary" data-act="add-center">+ 센터 등록</button></div>
      <div class="table-wrap"><table>
        <thead><tr><th>센터</th><th>담당자</th><th>연락처</th><th>사업자번호</th><th class="num">청구 단가</th><th></th></tr></thead>
        <tbody>${centers.map((c) => `
          <tr class="${c.active ? '' : 'muted'}">
            <td><b>${esc(c.name)}</b> ${c.active ? '' : badge('비활성')}</td>
            <td>${esc(c.manager) || '-'}</td><td class="nowrap">${esc(c.phone) || '-'}</td><td class="nowrap">${esc(c.biz_no) || '-'}</td>
            <td class="num">${won(c.rate)}</td>
            <td class="nowrap"><button class="small" data-act="edit-center" data-id="${c.id}">수정</button>
              ${c.active ? `<button class="small danger" data-act="off-center" data-id="${c.id}">비활성</button>` : `<button class="small" data-act="on-center" data-id="${c.id}">활성</button>`}</td>
          </tr>`).join('')}</tbody>
      </table></div>
    </section>`;

  const instForm = (i = {}) => `
    <div class="form-grid">
      <div class="field"><label>강사명 <input name="name" required maxlength="30" value="${esc(i.name || '')}"></label></div>
      <div class="field"><label>레벨 <select name="level">${state.levels.map((l) => `<option ${l === i.level ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
      <div class="field"><label>연락처 <input name="phone" maxlength="20" value="${esc(i.phone || '')}" placeholder="010-0000-0000"></label></div>
      <div class="field"><label>수업 단가(원/회) <input name="rate" type="number" min="0" step="1000" required value="${esc(i.rate ?? '')}"></label></div>
      <div class="field full"><label>수업 가능 시간 <input name="available_time" maxlength="100" value="${esc(i.available_time || '')}" placeholder="예: 평일 오전, 토요일"></label></div>
      <div class="field full"><label>담당 센터</label><div class="checks">${activeCenters().map((c) => `
        <label><input type="checkbox" name="center_ids" data-multi="1" value="${c.id}" ${(i.center_ids || []).includes(c.id) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('')}</div></div>
    </div>
    <div class="form-actions"><button type="button" data-close>취소</button><button type="submit" class="primary">저장</button></div>`;
  const centerForm = (c = {}) => `
    <div class="form-grid">
      <div class="field"><label>센터명 <input name="name" required maxlength="50" value="${esc(c.name || '')}"></label></div>
      <div class="field"><label>청구 단가(원/회) <input name="rate" type="number" min="0" step="1000" required value="${esc(c.rate ?? '')}"></label></div>
      <div class="field"><label>담당자 <input name="manager" maxlength="30" value="${esc(c.manager || '')}"></label></div>
      <div class="field"><label>연락처 <input name="phone" maxlength="20" value="${esc(c.phone || '')}"></label></div>
      <div class="field full"><label>사업자번호 <input name="biz_no" maxlength="20" value="${esc(c.biz_no || '')}" placeholder="000-00-00000"></label></div>
    </div>
    <div class="form-actions"><button type="button" data-close>취소</button><button type="submit" class="primary">저장</button></div>`;

  el.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const id = Number(b.dataset.id);
    const i = state.instructors.find((x) => x.id === id);
    const c = state.centers.find((x) => x.id === id);
    try {
      switch (b.dataset.act) {
        case 'add-inst': openModal('강사 등록', instForm(), async (v) => { await API.post('/api/instructors', v); toast('강사를 등록했습니다.'); router(); }); break;
        case 'edit-inst': openModal(`${i.name} 강사 수정`, instForm(i), async (v) => { await API.put(`/api/instructors/${id}`, v); toast('저장했습니다.'); router(); }); break;
        case 'off-inst': if (await confirmBox(`${i.name} 강사를 비활성으로 바꿀까요? 기존 기록은 유지됩니다.`)) { await API.del(`/api/instructors/${id}`); router(); } break;
        case 'on-inst': await API.put(`/api/instructors/${id}`, { ...i, active: true }); router(); break;
        case 'add-center': openModal('제휴센터 등록', centerForm(), async (v) => { await API.post('/api/centers', v); toast('센터를 등록했습니다.'); router(); }); break;
        case 'edit-center': openModal(`${c.name} 수정`, centerForm(c), async (v) => { await API.put(`/api/centers/${id}`, v); toast('저장했습니다.'); router(); }); break;
        case 'off-center': if (await confirmBox(`${c.name}을(를) 비활성으로 바꿀까요?`)) { await API.del(`/api/centers/${id}`); router(); } break;
        case 'on-center': await API.put(`/api/centers/${id}`, { ...c, active: true }); router(); break;
        default:
      }
    } catch (err) { toast(err.message, 'bad'); }
  };
};

/* =========================================================
 * 05 일정·강사 배정 (1 일정 배정, 3 대타 배정)
 * ========================================================= */
views.schedules = async (el, args) => {
  const filter = args[0] === 'unassigned' ? 'unassigned' : '';
  const f = state.scheduleFilter || (state.scheduleFilter = { month: state.today.slice(0, 7), center_id: '', instructor_id: '' });
  const params = filter ? { filter } : { month: f.month, center_id: f.center_id, instructor_id: f.instructor_id };
  const rows = await API.get('/api/schedules', params);

  el.innerHTML = `
    <div class="page-head">
      <div><h1>일정·강사 배정</h1><div class="desc">강사 일정, 레벨, 담당 센터를 보고 겹치지 않게 배정합니다. 같은 강사의 시간이 겹치면 저장되지 않습니다.</div></div>
      <div class="toolbar"><button data-act="add">+ 일정 추가</button><button class="primary" data-act="bulk">반복 일정 생성</button></div>
    </div>
    <div class="card">
      <div class="toolbar">
        ${filter ? `<span class="badge warn">미배정 예정 수업만 보는 중</span> <a href="#schedules">전체 보기</a>` : `
        ${monthPicker(f.month)}
        <select id="f-center" aria-label="센터">${centerOptions(f.center_id)}</select>
        <select id="f-inst" aria-label="강사">${instructorOptions(f.instructor_id)}</select>
        <span class="muted small">${rows.length}회</span>`}
      </div>
    </div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>날짜</th><th>시간</th><th>센터</th><th>강사</th><th>수업 기록</th><th></th></tr></thead>
      <tbody>${rows.length ? rows.map((s) => `
        <tr class="${!s.instructor_id ? 'row-warn' : ''}">
          <td class="nowrap">${esc(fmtDate(s.date))}${s.holiday_name ? ` ${badge(s.holiday_name, 'warn')}` : ''}${s.date === state.today ? ` ${badge('오늘', 'info')}` : ''}</td>
          <td class="nowrap">${esc(s.start_time)}~${esc(s.end_time)}</td>
          <td>${esc(s.center_name)}</td>
          <td>${s.instructor_name ? esc(s.instructor_name) : badge('미배정', 'bad')}
            ${s.original_instructor_name ? `<span class="sub">대타 · 원래 ${esc(s.original_instructor_name)}</span>` : ''}
            ${s.pending_requests ? badge('신청 대기', 'warn') : ''}</td>
          <td>${s.record_id ? badge('기록 완료', 'ok') : s.date <= state.today ? badge('기록 없음', 'bad') : '<span class="muted small">예정</span>'}</td>
          <td class="nowrap">${s.record_id ? '' : `<button class="small" data-act="assign" data-id="${s.id}">배정 변경</button>
            <button class="small danger" data-act="cancel" data-id="${s.id}">취소</button>`}</td>
        </tr>`).join('') : '<tr><td colspan="6" class="empty">일정이 없습니다.</td></tr>'}</tbody>
    </table></div></div>`;

  if (!filter) {
    el.querySelector('#month').onchange = (e) => { if (isMonth(e.target.value)) { f.month = e.target.value; router(); } };
    el.querySelector('#f-center').onchange = (e) => { f.center_id = e.target.value; router(); };
    el.querySelector('#f-inst').onchange = (e) => { f.instructor_id = e.target.value; router(); };
  }

  el.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const id = Number(b.dataset.id);
    try {
      if (b.dataset.act === 'add') {
        openModal('일정 추가', `
          <div class="form-grid">
            <div class="field"><label>센터 <select name="center_id" required>${centerOptions('', { all: false })}</select></label></div>
            <div class="field"><label>날짜 <input type="date" name="date" required value="${esc(state.today)}"></label></div>
            <div class="field"><label>시작 <input type="time" name="start_time" required value="19:00"></label></div>
            <div class="field"><label>종료 <input type="time" name="end_time" required value="19:50"></label></div>
            <div class="field full"><label>강사 <select name="instructor_id">${instructorOptions('', { empty: '미배정' })}</select></label></div>
          </div>
          <div class="form-actions"><button type="button" data-close>취소</button><button type="submit" class="primary">추가</button></div>`,
        async (v) => { const r = await API.post('/api/schedules', v); toast('일정을 추가했습니다.'); showWarnings(r); router(); });
      } else if (b.dataset.act === 'bulk') {
        const [from, to] = [`${f.month}-01`, `${f.month}-${pad2(new Date(+f.month.slice(0, 4), +f.month.slice(5, 7), 0).getDate())}`];
        openModal('반복 일정 생성', `
          <div class="form-grid">
            <div class="field"><label>센터 <select name="center_id" required>${centerOptions('', { all: false })}</select></label></div>
            <div class="field"><label>강사 <select name="instructor_id">${instructorOptions('', { empty: '미배정' })}</select></label></div>
            <div class="field"><label>시작일 <input type="date" name="from" required value="${from}"></label></div>
            <div class="field"><label>종료일 <input type="date" name="to" required value="${to}"></label></div>
            <div class="field"><label>시작 <input type="time" name="start_time" required value="19:00"></label></div>
            <div class="field"><label>종료 <input type="time" name="end_time" required value="19:50"></label></div>
            <div class="field full"><label>요일</label><div class="checks">${WD.map((w, i) => `
              <label><input type="checkbox" name="weekdays" data-multi="1" value="${i}" ${i >= 1 && i <= 5 && i % 2 === 1 ? 'checked' : ''}> ${w}</label>`).join('')}</div></div>
            <div class="field full"><div class="checks"><label><input type="checkbox" name="skip_holidays" checked> 공휴일 제외</label></div></div>
          </div>
          <p class="hint">같은 시간 일정이 있거나 강사 일정이 겹치는 날은 건너뜁니다. 최대 3개월.</p>
          <div class="form-actions"><button type="button" data-close>취소</button><button type="submit" class="primary">생성</button></div>`,
        async (v) => {
          const r = await API.post('/api/schedules/bulk', v);
          toast(`일정 ${r.created}회를 만들었습니다.${r.skipped.length ? ` ${r.skipped.length}회는 건너뜀.` : ''}`);
          r.skipped.slice(0, 4).forEach((s) => toast(`${s.date}: ${s.reason}`, 'warn'));
          showWarnings(r);
          router();
        });
      } else if (b.dataset.act === 'assign') {
        await openAssign(id);
      } else if (b.dataset.act === 'cancel') {
        if (await confirmBox('이 수업 일정을 취소할까요? 처리 대기 중인 휴무 신청도 함께 취소됩니다.')) {
          await API.del(`/api/schedules/${id}`);
          toast('일정을 취소했습니다.');
          router();
        }
      }
    } catch (err) { toast(err.message, 'bad'); }
  };
};

/** 배정 가능한 강사 목록(일정 겹침·담당 센터 표시) */
function candidateOptions(cands, selected, emptyLabel = '미배정') {
  return `<option value="">${esc(emptyLabel)}</option>${cands.map((c) => `
    <option value="${c.id}" ${c.conflict ? 'disabled' : ''} ${String(c.id) === String(selected) ? 'selected' : ''}>
      ${esc(c.name)} (${esc(c.level)})${c.teaches_here ? ' · 담당' : ''}${c.assigned ? ' · 현재 배정' : ''}${c.conflict ? ` · 겹침: ${esc(c.conflict)}` : ''}
    </option>`).join('')}`;
}

async function openAssign(scheduleId) {
  const cands = await API.get(`/api/schedules/${scheduleId}/candidates`);
  const current = cands.find((c) => c.assigned);
  openModal('강사 배정 변경', `
    <div class="field"><label>강사 <select name="instructor_id">${candidateOptions(cands, current ? current.id : '')}</select></label></div>
    <p class="hint">시간이 겹치는 강사는 선택할 수 없습니다. "담당"은 그 센터를 담당하는 강사입니다.</p>
    <div class="form-actions"><button type="button" data-close>취소</button><button type="submit" class="primary">배정</button></div>`,
  async (v) => { const r = await API.put(`/api/schedules/${scheduleId}`, v); toast('배정을 저장했습니다.'); showWarnings(r); router(); });
}

/* =========================================================
 * 04 휴무·대타 승인
 * ========================================================= */
views.leave = async (el) => {
  const status = state.leaveStatus ?? 'pending';
  const rows = await API.get('/api/leave-requests', { status });
  const tab = (key, label) => `<button data-tab="${key}" class="${status === key ? 'active' : ''}">${label}</button>`;
  el.innerHTML = `
    <div class="page-head"><div><h1>휴무·대타 승인</h1><div class="desc">강사가 신청한 휴무와 대타를 승인하고, 대타 강사를 배정합니다. 진행 상황은 강사 화면에도 표시됩니다.</div></div></div>
    <div class="card">
      <div class="tabs">${tab('pending', '승인 대기')}${tab('approved', '승인')}${tab('rejected', '반려')}${tab('', '전체')}</div>
      <div class="table-wrap"><table>
        <thead><tr><th>수업</th><th>센터</th><th>신청 강사</th><th>종류</th><th>사유</th><th>상태</th><th>대타 강사</th><th></th></tr></thead>
        <tbody>${rows.length ? rows.map((r) => `
          <tr>
            <td class="nowrap">${esc(fmtDate(r.date))} ${esc(r.start_time)}</td>
            <td>${esc(r.center_name)}</td>
            <td>${esc(r.instructor_name)}</td>
            <td>${esc(LEAVE_KIND[r.kind])}${r.proposed_substitute_name ? `<span class="sub">제안: ${esc(r.proposed_substitute_name)}</span>` : ''}</td>
            <td>${esc(r.reason)}</td>
            <td>${statusBadge(LEAVE_STATUS, r.status)}${r.admin_note ? `<span class="sub">${esc(r.admin_note)}</span>` : ''}</td>
            <td>${r.status === 'approved' ? (r.substitute_name ? esc(r.substitute_name) : badge('미배정', 'bad')) : '-'}</td>
            <td class="nowrap">${r.status === 'pending' ? `
              <button class="small primary" data-act="approve" data-id="${r.id}" data-sid="${r.schedule_id}" data-proposed="${r.proposed_substitute_id || ''}">승인</button>
              <button class="small danger" data-act="reject" data-id="${r.id}">반려</button>`
              : r.status === 'approved' && !r.substitute_id && r.schedule_status === 'scheduled' && !r.current_instructor_id
                ? `<button class="small" data-act="assign" data-sid="${r.schedule_id}">대타 배정</button>` : ''}</td>
          </tr>`).join('') : '<tr><td colspan="8" class="empty">신청이 없습니다.</td></tr>'}</tbody>
      </table></div>
    </div>`;

  el.onclick = async (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) { state.leaveStatus = t.dataset.tab; router(); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    try {
      if (b.dataset.act === 'approve') {
        const cands = await API.get(`/api/schedules/${b.dataset.sid}/candidates`);
        openModal('휴무·대타 승인', `
          <div class="field"><label>대타 강사 <select name="substitute_id">${candidateOptions(cands.filter((c) => !c.assigned), b.dataset.proposed, '나중에 배정(미배정으로 둠)')}</select></label></div>
          <div class="field" style="margin-top:12px"><label>메모 <input name="note" maxlength="200"></label></div>
          <div class="form-actions"><button type="button" data-close>취소</button><button type="submit" class="primary">승인</button></div>`,
        async (v) => { const r = await API.post(`/api/leave-requests/${b.dataset.id}/approve`, v); toast('승인했습니다.'); showWarnings(r); router(); });
      } else if (b.dataset.act === 'reject') {
        openModal('신청 반려', `
          <div class="field"><label>반려 사유 <input name="note" maxlength="200" placeholder="강사에게 표시됩니다"></label></div>
          <div class="form-actions"><button type="button" data-close>취소</button><button type="submit" class="primary">반려</button></div>`,
        async (v) => { await API.post(`/api/leave-requests/${b.dataset.id}/reject`, v); toast('반려했습니다.'); router(); });
      } else if (b.dataset.act === 'assign') {
        await openAssign(Number(b.dataset.sid));
      }
    } catch (err) { toast(err.message, 'bad'); }
  };
};

/* =========================================================
 * 03 수업 기록 (강사 보고)
 * ========================================================= */
views.records = async (el, args) => {
  const f = state.recordFilter || (state.recordFilter = { month: state.today.slice(0, 7), center_id: '' });
  const showMissing = args[0] === 'missing';
  const [records, missing] = await Promise.all([
    API.get('/api/class-records', { month: f.month, center_id: f.center_id }),
    API.get('/api/schedules', { filter: 'missing_record', center_id: f.center_id }),
  ]);
  const sum = (k) => records.reduce((s, r) => s + r[k], 0);

  el.innerHTML = `
    <div class="page-head">
      <div><h1>수업 기록</h1><div class="desc">강사가 수업 후 휴대폰으로 남긴 기록(강사 보고)입니다. 기록이 빠진 수업은 본사가 대신 입력할 수 있습니다.</div></div>
      <div class="toolbar">${monthPicker(f.month)}<select id="f-center" aria-label="센터">${centerOptions(f.center_id)}</select></div>
    </div>
    <section class="card ${missing.length ? '' : 'hidden'}" id="missing">
      <h2>기록이 없는 지난 수업 ${badge(`${missing.length}건`, 'bad')}</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>날짜</th><th>시간</th><th>센터</th><th>배정 강사</th><th></th></tr></thead>
        <tbody>${missing.map((s) => `
          <tr><td class="nowrap">${esc(fmtDate(s.date))}</td><td>${esc(s.start_time)}~${esc(s.end_time)}</td><td>${esc(s.center_name)}</td>
            <td>${s.instructor_name ? esc(s.instructor_name) : badge('미배정', 'bad')}</td>
            <td><button class="small" data-act="add" data-id="${s.id}">대신 기록</button></td></tr>`).join('')}</tbody>
      </table></div>
    </section>
    <section class="stats">
      <div class="stat"><div class="label">기록된 수업</div><div class="value">${records.length}회</div></div>
      <div class="stat"><div class="label">참여 인원 합계</div><div class="value">${sum('participants').toLocaleString()}명</div></div>
      <div class="stat"><div class="label">체험자 → 등록</div><div class="value">${sum('trial_count')} → ${sum('trial_registered')}</div></div>
      <div class="stat"><div class="label">신규 / 재등록</div><div class="value">${sum('new_members')} / ${sum('re_registrations')}</div></div>
    </section>
    <section class="card"><div class="table-wrap"><table>
      <thead><tr><th>날짜</th><th>센터</th><th>진행 강사</th><th class="num">인원</th><th class="num">체험</th><th class="num">체험 등록</th><th class="num">신규</th><th class="num">재등록</th><th>특이사항</th><th></th></tr></thead>
      <tbody>${records.length ? records.map((r) => `
        <tr>
          <td class="nowrap">${esc(fmtDate(r.date))} ${esc(r.start_time)}</td>
          <td>${esc(r.center_name)}</td>
          <td>${esc(r.actual_instructor_name)}${r.recorded_by ? '' : '<span class="sub">본사 입력</span>'}</td>
          <td class="num">${r.participants}</td><td class="num">${r.trial_count}</td><td class="num">${r.trial_registered}</td>
          <td class="num">${r.new_members}</td><td class="num">${r.re_registrations}</td>
          <td>${esc([r.facility_note, r.note].filter(Boolean).join(' / ')) || '-'}</td>
          <td>${r.confirmed ? badge('확정됨', 'ok') : `<button class="small" data-act="edit" data-id="${r.id}">수정</button>`}</td>
        </tr>`).join('') : '<tr><td colspan="10" class="empty">기록이 없습니다.</td></tr>'}</tbody>
    </table></div></section>`;

  if (showMissing && missing.length) setTimeout(() => { const m = document.getElementById('missing'); if (m) m.scrollIntoView(); }, 0);
  el.querySelector('#month').onchange = (e) => { if (isMonth(e.target.value)) { f.month = e.target.value; router(); } };
  el.querySelector('#f-center').onchange = (e) => { f.center_id = e.target.value; router(); };
  el.onclick = (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const id = Number(b.dataset.id);
    if (b.dataset.act === 'add') {
      const s = missing.find((x) => x.id === id);
      openModal('수업 기록 대신 입력', recordFormHtml(s, activeInstructors()), async (v) => {
        await API.post('/api/class-records', { ...v, schedule_id: id });
        toast('기록을 저장했습니다.');
        router();
      });
    } else if (b.dataset.act === 'edit') {
      const r = records.find((x) => x.id === id);
      openModal('수업 기록 수정', recordFormHtml(r, state.instructors, r), async (v) => {
        await API.put(`/api/class-records/${id}`, v);
        toast('기록을 수정했습니다.');
        router();
      });
    }
  };
};

/* =========================================================
 * 06 수업 실적 자동 대조 · 07 확정
 * ========================================================= */
views.reconcile = async (el, args) => {
  if (isMonth(args[0])) state.reconMonth = args[0];
  const month = state.reconMonth || shiftMonth(state.today.slice(0, 7), -1);
  const centerId = args[1] ? Number(args[1]) : null;
  const list = await API.get('/api/reconciliation', { month });

  el.innerHTML = `
    <div class="page-head">
      <div><h1>수업 실적 대조·확정</h1><div class="desc">강사 보고와 센터 보고를 수업(날짜 + 시작 시간) 단위로 맞춥니다. 관리자는 차이가 난 수업만 확인하면 됩니다.</div></div>
      <div class="toolbar">${monthPicker(month)}</div>
    </div>
    <div class="center-cards">${list.map((c) => {
      const s = c.summary;
      const st = c.confirmation ? badge(`확정 ${c.confirmation.confirmed_count}회`, 'ok')
        : s.center_count === 0 ? badge('센터 보고 전') : s.unresolved ? badge(`확인 필요 ${s.unresolved}건`, 'bad') : badge('확정 가능', 'warn');
      return `<a class="center-card ${c.center_id === centerId ? 'selected' : ''}" href="#reconcile-${month}-c${c.center_id}">
        <div class="top"><b>${esc(c.name)}</b></div>
        <div class="counts">${s.instructor_count} <small>/ ${s.center_count}</small></div>
        <div class="muted small">강사 보고 / 센터 보고 (회)</div>
        <div style="margin-top:8px">${st}</div></a>`;
    }).join('')}</div>
    <div id="detail">${centerId ? '<p class="muted">불러오는 중…</p>' : '<div class="card muted">센터를 선택하면 수업별 대조 결과와 센터 보고(정산 확인서) 입력 화면이 나옵니다.</div>'}</div>`;

  el.querySelector('#month').onchange = (e) => { if (isMonth(e.target.value)) location.hash = `#reconcile-${e.target.value}${centerId ? `-c${centerId}` : ''}`; };
  if (centerId) await renderReconDetail(el.querySelector('#detail'), centerId, month);
};

async function renderReconDetail(box, centerId, month) {
  const d = await API.get(`/api/reconciliation/${centerId}`, { month });
  const s = d.summary;
  const conf = d.confirmation;
  const onlyDiff = state.reconOnlyDiff !== false;
  const rows = onlyDiff ? d.rows.filter((r) => r.status !== 'match') : d.rows;
  const isCurrent = month >= state.today.slice(0, 7);
  const instSel = (r) => `<select data-inst="${esc(r.key)}" aria-label="지급 대상 강사">${instructorOptions(
    r.decision === 'accept' && r.pay_instructor_id ? r.pay_instructor_id : r.suggested_instructor_id, { empty: '지급 대상 강사', list: state.instructors })}</select>`;

  box.innerHTML = `
    <section class="card">
      <div class="page-head" style="margin-bottom:8px">
        <div><h2 style="margin:0">${esc(d.center.name)} · ${esc(fmtMonth(month))}</h2>
          <div class="desc">강사 보고 ${s.instructor_count}회 · 센터 보고 ${s.center_count}회 · 일치 ${s.matched}회 · 불일치 ${s.mismatched}회 · 인정 수업 ${s.counted}회</div></div>
        <div class="toolbar">${conf
          ? `${badge(`확정 ${conf.confirmed_count}회 · ${conf.confirmed_at.slice(0, 16)}`, 'ok')} <button data-act="unconfirm">확정 취소</button>`
          : `<button class="primary" data-act="confirm" ${s.unresolved || !s.slots || isCurrent ? 'disabled' : ''}>실적 확정 (${s.counted}회)</button>`}</div>
      </div>
      ${conf ? '<div class="notice">확정된 실적입니다. 정산은 확정 시점의 횟수와 단가로 계산됩니다. 수정하려면 확정을 취소하세요.</div>'
        : isCurrent ? '<div class="notice warn">진행 중인 달입니다. 월말이 지난 뒤 확정할 수 있습니다.</div>'
          : s.unresolved ? `<div class="notice warn">확인하지 않은 불일치 수업이 ${s.unresolved}건 있습니다. 확정 전까지 이 센터는 정산 합계에서 제외됩니다.</div>`
            : s.slots ? '<div class="notice">불일치가 모두 정리되었습니다. 확정하면 정산에 반영됩니다.</div>' : ''}
      <div class="toolbar" style="margin:6px 0 10px">
        <label class="nowrap"><input type="checkbox" id="only-diff" ${onlyDiff ? 'checked' : ''}> 차이가 난 수업만 보기</label>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>수업</th><th>대조 결과</th><th>강사 보고</th><th>센터 보고</th><th>관리자 판단</th></tr></thead>
        <tbody>${rows.length ? rows.map((r) => `
          <tr class="${r.status !== 'match' && !r.decision ? 'row-warn' : ''}">
            <td class="nowrap">${esc(fmtDate(r.date))} ${esc(r.start_time)}</td>
            <td>${statusBadge(RECON_STATUS, r.status)}</td>
            <td>${r.instructor_reports.map((x) => `${esc(x.instructor_name)} <span class="muted small">${x.participants}명</span>`).join('<br>') || '<span class="muted">없음</span>'}</td>
            <td>${r.center_reports.map((x) => `${esc(x.instructor_name || '(강사명 없음)')}${conf ? '' : ` <button class="small" data-act="del-cr" data-id="${x.id}" aria-label="센터 보고 삭제">×</button>`}`).join('<br>') || '<span class="muted">없음</span>'}</td>
            <td>${r.status === 'match' ? '<span class="muted small">확인 불필요</span>' : conf
              ? (r.decision === 'accept' ? badge('인정', 'ok') : badge('제외'))
              : `<div class="toolbar">
                  ${r.decision ? (r.decision === 'accept' ? badge('인정', 'ok') : badge('제외')) : ''}
                  ${instSel(r)}
                  <button class="small primary" data-act="accept" data-key="${esc(r.key)}">수업 인정</button>
                  <button class="small" data-act="reject" data-key="${esc(r.key)}">제외</button>
                  ${r.decision ? `<button class="small" data-act="clear" data-key="${esc(r.key)}">되돌리기</button>` : ''}
                </div>`}</td>
          </tr>`).join('') : `<tr><td colspan="5" class="empty">${onlyDiff ? '차이가 난 수업이 없습니다.' : '대조할 수업이 없습니다.'}</td></tr>`}</tbody>
      </table></div>
    </section>
    ${conf ? '' : `
    <section class="card">
      <h2>센터 보고(정산 확인서) 등록</h2>
      <p class="muted small">1차 개발에서는 센터가 보낸 확인서를 본사가 등록합니다. 한 줄씩 직접 추가하거나, 엑셀에서 "날짜, 시작시간, 강사명" 세 열을 복사해 붙여 넣으세요.</p>
      <form class="inline-form" id="cr-add" novalidate>
        <div class="field"><label>날짜 <input type="date" name="date" min="${month}-01" max="${month}-31" required></label></div>
        <div class="field"><label>시작 시간 <input type="time" name="start_time" required></label></div>
        <div class="field"><label>강사명 <input name="instructor_name" maxlength="30"></label></div>
        <button class="primary" type="submit">한 줄 추가</button>
      </form>
      <form id="cr-import" style="margin-top:14px" novalidate>
        <textarea name="text" placeholder="${month}-03,07:00,김서연&#10;${month}-03,20:00,박지민"></textarea>
        <div class="toolbar" style="margin-top:8px">
          <label class="nowrap"><input type="checkbox" name="replace"> 이 달의 기존 센터 보고를 지우고 새로 등록</label>
          <button type="submit">붙여 넣은 내용 등록</button>
        </div>
      </form>
    </section>`}`;

  const reload = () => renderReconDetail(box, centerId, month);
  const refreshAll = () => router();
  box.querySelector('#only-diff').onchange = (e) => { state.reconOnlyDiff = e.target.checked; reload(); };

  const addForm = box.querySelector('#cr-add');
  if (addForm) {
    addForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await API.post('/api/center-reports', { ...formValues(addForm), center_id: centerId });
        toast('센터 보고를 추가했습니다.');
        refreshAll();
      } catch (err) { toast(err.message, 'bad'); }
    };
    const imp = box.querySelector('#cr-import');
    imp.onsubmit = async (e) => {
      e.preventDefault();
      const v = formValues(imp);
      if (v.replace && !await confirmBox('이 달의 기존 센터 보고를 모두 지우고 새로 등록할까요?')) return;
      try {
        const r = await API.post('/api/center-reports/import', { ...v, center_id: centerId, month });
        toast(`${r.imported}건을 등록했습니다.`);
        refreshAll();
      } catch (err) { toast(err.message, 'bad'); }
    };
  }

  box.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    try {
      const act = b.dataset.act;
      if (act === 'accept' || act === 'reject' || act === 'clear') {
        const key = b.dataset.key;
        const sel = [...box.querySelectorAll('select[data-inst]')].find((x) => x.dataset.inst === key);
        await API.post(`/api/reconciliation/${centerId}/decisions`, { month, key, decision: act, instructor_id: sel ? sel.value : '' });
        refreshAll();
      } else if (act === 'del-cr') {
        await API.del(`/api/center-reports/${b.dataset.id}`);
        refreshAll();
      } else if (act === 'confirm') {
        if (!await confirmBox(`${d.center.name} ${fmtMonth(month)} 실적을 ${s.counted}회로 확정할까요?`)) return;
        await API.post('/api/confirmations', { center_id: centerId, month });
        toast('실적을 확정했습니다. 정산에 반영됩니다.');
        refreshAll();
      } else if (act === 'unconfirm') {
        if (!await confirmBox('확정을 취소할까요? 이 센터는 다시 정산 합계에서 제외됩니다.')) return;
        await API.del(`/api/confirmations/${centerId}/${month}`);
        toast('확정을 취소했습니다.');
        refreshAll();
      }
    } catch (err) { toast(err.message, 'bad'); }
  };
}

/* =========================================================
 * 07 급여 정산 자동화 (+ 자동화 #11 최종 급여 정리 파일)
 * ========================================================= */
views.settlement = async (el, args) => {
  if (isMonth(args[0])) state.settleMonth = args[0];
  const month = state.settleMonth || shiftMonth(state.today.slice(0, 7), -1);
  const s = await API.get('/api/settlement', { month });
  const t = s.totals;
  const pending = s.centers.filter((c) => c.status !== 'confirmed');
  const payRows = s.instructors.filter((i) => i.count || i.adjustment);

  el.innerHTML = `
    <div class="page-head">
      <div><h1>급여 정산</h1><div class="desc">확정 수업 횟수 × 등록 단가로 센터별 청구 금액과 강사 지급 예정 금액을 계산합니다. 미확정 센터는 합계에서 제외됩니다.</div></div>
      <div class="toolbar">${monthPicker(month)}<button class="primary" type="button" id="export">최종 급여 정리 파일(CSV) 내려받기</button></div>
    </div>
    ${pending.length ? `<div class="notice warn">미확정 센터 ${pending.length}곳(${pending.map((c) => esc(c.name)).join(', ')})은 합계에서 빠져 있습니다. <a href="#reconcile-${month}">실적 대조·확정으로 이동</a></div>` : ''}
    <section class="stats">
      <div class="stat"><div class="label">확정 센터</div><div class="value">${t.confirmed_centers}/${t.total_centers}</div></div>
      <div class="stat"><div class="label">확정 수업</div><div class="value">${t.confirmed_classes}회</div></div>
      <div class="stat accent"><div class="label">센터 청구 합계</div><div class="value">${won(t.billing)}</div></div>
      <div class="stat accent"><div class="label">강사 지급 예정 합계</div><div class="value">${won(t.payout)}</div></div>
      <div class="stat"><div class="label">차액</div><div class="value">${won(t.margin)}</div></div>
    </section>
    <section class="card">
      <h2>센터별 청구 금액</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>센터</th><th>상태</th><th class="num">확정 수업</th><th class="num">청구 단가</th><th class="num">기본 금액</th><th class="num">조정</th><th class="num">청구 금액</th></tr></thead>
        <tbody>${s.centers.map((c) => c.status === 'confirmed' ? `
          <tr><td>${esc(c.name)}</td><td>${badge('확정', 'ok')}</td><td class="num">${c.count}회</td><td class="num">${won(c.rate)}</td>
            <td class="num">${won(c.base)}</td><td class="num">${c.adjustment ? won(c.adjustment) : '-'}</td><td class="num"><b>${won(c.total)}</b></td></tr>` : `
          <tr class="row-warn"><td><a href="#reconcile-${month}-c${c.center_id}">${esc(c.name)}</a></td>
            <td>${badge(c.unresolved ? `불일치 ${c.unresolved}건` : '미확정', c.unresolved ? 'bad' : 'warn')}</td>
            <td class="num muted">${c.instructor_count}/${c.center_count}</td><td class="num">${won(c.rate)}</td>
            <td class="num muted" colspan="3">합계 제외</td></tr>`).join('')}</tbody>
        <tfoot><tr><td colspan="2">합계(확정 센터)</td><td class="num">${t.confirmed_classes}회</td><td></td><td></td><td></td><td class="num">${won(t.billing)}</td></tr></tfoot>
      </table></div>
    </section>
    <section class="card">
      <h2>강사별 지급 예정 금액</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>강사</th><th>레벨</th><th class="num">확정 수업</th><th>센터별</th><th class="num">기본 금액</th><th class="num">조정</th><th class="num">지급 예정</th></tr></thead>
        <tbody>${payRows.length ? payRows.map((i) => `
          <tr><td>${esc(i.name)}</td><td>${esc(i.level)}</td><td class="num">${i.count}회</td>
            <td class="small">${i.by_center.map((b) => `${esc(b.center_name)} ${b.count}회`).join(' · ') || '-'}</td>
            <td class="num">${won(i.base)}</td><td class="num">${i.adjustment ? won(i.adjustment) : '-'}</td><td class="num"><b>${won(i.total)}</b></td></tr>`).join('')
          : '<tr><td colspan="7" class="empty">확정된 실적이 없습니다.</td></tr>'}</tbody>
        <tfoot><tr><td colspan="6">합계</td><td class="num">${won(t.payout)}</td></tr></tfoot>
      </table></div>
    </section>
    <section class="card">
      <h2>별도 조정 금액</h2>
      <form class="inline-form" id="adj" novalidate>
        <div class="field"><label>대상 <select name="target">
          <optgroup label="센터(청구)">${state.centers.map((c) => `<option value="center:${c.id}">${esc(c.name)}</option>`).join('')}</optgroup>
          <optgroup label="강사(지급)">${state.instructors.map((i) => `<option value="instructor:${i.id}">${esc(i.name)}</option>`).join('')}</optgroup>
        </select></label></div>
        <div class="field"><label>금액(원, 차감은 -) <input name="amount" type="number" step="1000" required></label></div>
        <div class="field"><label>사유 <input name="reason" maxlength="200" required></label></div>
        <button class="primary" type="submit">추가</button>
      </form>
      <div class="table-wrap" style="margin-top:12px"><table>
        <thead><tr><th>대상</th><th class="num">금액</th><th>사유</th><th></th></tr></thead>
        <tbody>${s.adjustments.length ? s.adjustments.map((a) => `
          <tr><td>${a.target_type === 'center' ? '센터' : '강사'} · ${esc(a.target_name)}</td><td class="num">${won(a.amount)}</td><td>${esc(a.reason)}</td>
            <td><button class="small danger" data-act="del-adj" data-id="${a.id}">삭제</button></td></tr>`).join('')
          : '<tr><td colspan="4" class="empty">조정 내역이 없습니다.</td></tr>'}</tbody>
      </table></div>
    </section>`;

  el.querySelector('#month').onchange = (e) => { if (isMonth(e.target.value)) location.hash = `#settlement-${e.target.value}`; };
  el.querySelector('#export').onclick = async (e) => {
    const url = `/api/settlement/export?month=${encodeURIComponent(month)}`;
    if (!window.OPS_LOCAL) { location.href = url; return; }
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await API.get(url);
      await saveTextFile(r.filename, r.body);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  };
  const adj = el.querySelector('#adj');
  adj.onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(adj);
    const [type, id] = v.target.split(':');
    try {
      await API.post('/api/adjustments', { month, target_type: type, target_id: id, amount: v.amount, reason: v.reason });
      toast('조정 금액을 추가했습니다.');
      router();
    } catch (err) { toast(err.message, 'bad'); }
  };
  el.onclick = async (e) => {
    const b = e.target.closest('[data-act=del-adj]');
    if (!b) return;
    if (!await confirmBox('이 조정 내역을 삭제할까요?')) return;
    try { await API.del(`/api/adjustments/${b.dataset.id}`); router(); } catch (err) { toast(err.message, 'bad'); }
  };
};

/* =========================================================
 * 공휴일 (공공데이터포털 특일정보 API)
 * ========================================================= */
views.holidays = async (el) => {
  const year = state.holidayYear || state.today.slice(0, 4);
  const rows = await API.get('/api/holidays', { year });
  el.innerHTML = `
    <div class="page-head">
      <div><h1>공휴일</h1><div class="desc">일정 배정 화면에서 공휴일을 표시하고, 반복 일정 생성 때 공휴일을 건너뜁니다.</div></div>
      <div class="toolbar"><label class="nowrap">연도 <input type="number" id="year" min="2000" max="2100" value="${esc(year)}" style="width:100px"></label>
        ${state.meta.edition === 'web' ? '' : '<button class="primary" id="sync">공휴일 API 동기화</button>'}</div>
    </div>
    ${state.meta.edition === 'web'
    ? `<div class="notice">2026~2027년 공휴일(설·추석·부처님오신날·대체공휴일 포함)이 기본으로 들어 있습니다.
      공공데이터포털 특일정보 API 자동 동기화는 서버판에서 쓸 수 있고, 체험판에서는 아래에서 직접 추가할 수 있습니다.</div>`
    : state.meta.holiday_api_configured ? '' : `<div class="notice warn">공휴일 API 인증키가 설정되지 않았습니다. 2026~2027년 공휴일과 날짜가 고정된 공휴일이 기본으로 들어 있습니다.
      다른 해의 설·추석·대체공휴일은 공공데이터포털에서 "특일 정보" 인증키를 받아 <code>DATA_GO_KR_KEY</code> 환경 변수로 서버를 실행한 뒤 동기화하거나, 아래에서 직접 추가하세요.</div>`}
    <section class="card">
      <form class="inline-form" id="add" novalidate>
        <div class="field"><label>날짜 <input type="date" name="date" required></label></div>
        <div class="field"><label>이름 <input name="name" maxlength="30" required placeholder="예: 설날"></label></div>
        <button class="primary" type="submit">추가</button>
      </form>
    </section>
    <section class="card"><div class="table-wrap"><table>
      <thead><tr><th>날짜</th><th>이름</th><th></th></tr></thead>
      <tbody>${rows.length ? rows.map((h) => `<tr><td>${esc(fmtDate(h.date, true))}</td><td>${esc(h.name)}</td>
        <td><button class="small danger" data-del="${esc(h.date)}">삭제</button></td></tr>`).join('') : '<tr><td colspan="3" class="empty">등록된 공휴일이 없습니다.</td></tr>'}</tbody>
    </table></div></section>`;

  el.querySelector('#year').onchange = (e) => { if (/^\d{4}$/.test(e.target.value)) { state.holidayYear = e.target.value; router(); } };
  const syncBtn = el.querySelector('#sync');
  if (syncBtn) syncBtn.onclick = async (e) => {
    e.target.disabled = true;
    try { const r = await API.post('/api/holidays/sync', { year }); toast(`${r.year}년 공휴일 ${r.count}건을 받았습니다.`); router(); } catch (err) { toast(err.message, 'bad'); e.target.disabled = false; }
  };
  const add = el.querySelector('#add');
  add.onsubmit = async (e) => {
    e.preventDefault();
    try { await API.post('/api/holidays', formValues(add)); toast('공휴일을 추가했습니다.'); router(); } catch (err) { toast(err.message, 'bad'); }
  };
  el.onclick = async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    try { await API.del(`/api/holidays/${b.dataset.del}`); router(); } catch (err) { toast(err.message, 'bad'); }
  };
};

/* ---------- 라우터 ---------- */
/** 주소 형식: #view, #view-2026-11, #view-2026-11-c2(센터), #view-인자 */
function parseHash() {
  const m = location.hash.replace(/^#/, '').match(/^([a-z]+)(?:-(.*))?$/) || [];
  const rest = m[2] || '';
  const mc = rest.match(/^(\d{4}-\d{2})(?:-c(\d+))?$/);
  return { name: m[1] || '', args: mc ? [mc[1], mc[2]].filter(Boolean) : rest ? [rest] : [] };
}

async function router() {
  const { name, args } = parseHash();
  const view = views[name] ? name : 'dashboard';
  document.querySelectorAll('.side nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  main.onclick = null;
  try {
    await loadRefs();
    const scrollY = window.scrollY;
    const fresh = document.createElement('div');
    await views[view](fresh, args.map(decodeURIComponent));
    main.replaceChildren(...fresh.childNodes);
    main.onclick = fresh.onclick;
    // 같은 화면을 새로 그릴 때는 스크롤 위치를 유지합니다.
    if (router.last === location.hash) window.scrollTo(0, scrollY); else window.scrollTo(0, 0);
    router.last = location.hash;
  } catch (err) {
    main.innerHTML = `<div class="error-box">${esc(err.message)}</div>`;
  }
}

window.OPS_ADMIN = { router };
// 웹 체험판(한 페이지 앱)에서는 OPS_SHELL이 화면 전환을 맡습니다.
if (!window.OPS_SHELL) {
  window.addEventListener('hashchange', router);
  router();
}
