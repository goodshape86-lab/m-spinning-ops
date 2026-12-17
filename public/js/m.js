'use strict';

/* 소속 강사 모바일 화면. 1차 개발에는 로그인이 없어 강사를 직접 선택합니다(Phase 02에서 로그인으로 대체). */

const mMain = document.getElementById('m-main');
const who = document.getElementById('who');
const st = { tab: 'schedule', instructorId: null, instructors: [], home: null, month: null };

async function boot() {
  const [meta, inst] = await Promise.all([API.get('/api/meta'), API.get('/api/instructors')]);
  st.today = meta.today;
  st.month = meta.month;
  st.instructors = inst.items.filter((i) => i.active);
  const saved = Number(localStorage.getItem('ops.instructor'));
  st.instructorId = st.instructors.some((i) => i.id === saved) ? saved : (st.instructors[0] || {}).id;
  who.innerHTML = st.instructors.map((i) => `<option value="${i.id}" ${i.id === st.instructorId ? 'selected' : ''}>${esc(i.name)}</option>`).join('');
  who.onchange = () => { st.instructorId = Number(who.value); localStorage.setItem('ops.instructor', who.value); load(); };
  document.querySelectorAll('.m-tabs button').forEach((b) => {
    b.onclick = () => { st.tab = b.dataset.tab; render(); window.scrollTo(0, 0); };
  });
  await load();
}

async function load() {
  if (!st.instructorId) { mMain.innerHTML = '<p class="empty">등록된 강사가 없습니다.</p>'; return; }
  try {
    st.home = await API.get(`/api/instructors/${st.instructorId}/home`, { month: st.month });
    render();
  } catch (err) {
    mMain.innerHTML = `<div class="error-box">${esc(err.message)}</div>`;
  }
}

function render() {
  const h = st.home;
  document.getElementById('who-sub').textContent = `${h.instructor.name} · ${h.instructor.level} · ${fmtDate(h.today, true)}`;
  document.querySelectorAll('.m-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === st.tab));
  const rc = document.getElementById('record-count');
  rc.textContent = h.to_record.length;
  rc.classList.toggle('hidden', !h.to_record.length);
  ({ schedule: renderSchedule, record: renderRecord, request: renderRequest, earn: renderEarn })[st.tab]();
}

const classCard = (s, extra = '') => `
  <div class="m-card">
    <div class="top">
      <div><div class="when">${esc(fmtDate(s.date))} ${esc(s.start_time)}~${esc(s.end_time)}</div><div class="where">${esc(s.center_name)}</div></div>
      <div>${s.date === st.home.today ? badge('오늘', 'info') : ''}${s.original_instructor_id && s.original_instructor_id !== st.instructorId ? ` ${badge('대타 수업', 'info')}` : ''}${s.holiday_name ? ` ${badge(s.holiday_name, 'warn')}` : ''}</div>
    </div>
    ${extra}
  </div>`;

/* ---------- 내 일정 ---------- */
function renderSchedule() {
  const h = st.home;
  const pendingIds = new Set(h.requests.filter((r) => r.status === 'pending').map((r) => r.schedule_id));
  mMain.innerHTML = `
    ${h.to_record.length ? `<div class="notice warn">기록하지 않은 수업이 ${h.to_record.length}건 있습니다. <a href="#" data-go="record">기록하러 가기</a></div>` : ''}
    <div class="m-section-title">앞으로 30일 수업 ${h.upcoming.length}회</div>
    ${h.upcoming.length ? h.upcoming.map((s) => classCard(s, `
      <div class="actions">${pendingIds.has(s.id) ? badge('휴무·대타 승인 대기', 'warn')
        : s.date > h.today ? `<button class="small" data-act="leave" data-id="${s.id}">휴무·대타 신청</button>` : ''}</div>`)).join('')
      : '<p class="empty">배정된 수업이 없습니다.</p>'}`;
  bindCommon();
  mMain.onclick = (e) => {
    const b = e.target.closest('[data-act=leave]');
    if (b) openLeave(Number(b.dataset.id));
  };
}

/* ---------- 수업 기록 ---------- */
function renderRecord() {
  const h = st.home;
  mMain.innerHTML = `
    <div class="m-section-title">기록할 수업 ${h.to_record.length}건</div>
    ${h.to_record.length ? h.to_record.map((s) => classCard(s, `<div class="actions"><button class="primary" data-act="new" data-id="${s.id}">수업 기록하기</button></div>`)).join('')
      : '<p class="empty">기록할 수업이 없습니다. 수고하셨습니다!</p>'}
    <div class="m-section-title">${esc(fmtMonth(h.month))} 내 기록 ${h.records.length}건</div>
    ${h.records.map((r) => classCard(r, `
      <p class="small" style="margin-top:8px">참여 ${r.participants}명 · 체험 ${r.trial_count}명(등록 ${r.trial_registered}) · 신규 ${r.new_members} · 재등록 ${r.re_registrations}
        ${r.facility_note ? `<br>시설: ${esc(r.facility_note)}` : ''}</p>
      <div class="actions">${r.confirmed ? badge('본사 확정 완료', 'ok') : `<button class="small" data-act="edit" data-id="${r.id}">수정</button>`}</div>`)).join('')}`;

  mMain.onclick = (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const id = Number(b.dataset.id);
    if (b.dataset.act === 'new') {
      const s = h.to_record.find((x) => x.id === id);
      openModal('수업 기록', recordFormHtml(s, st.instructors), async (v) => {
        await API.post('/api/class-records', { ...v, schedule_id: id, recorded_by: st.instructorId });
        toast('수업 기록을 저장했습니다.');
        await load();
      });
    } else if (b.dataset.act === 'edit') {
      const r = h.records.find((x) => x.id === id);
      openModal('수업 기록 수정', recordFormHtml(r, st.instructors, r), async (v) => {
        await API.put(`/api/class-records/${id}`, { ...v, recorded_by: st.instructorId });
        toast('수정했습니다.');
        await load();
      });
    }
  };
}

/* ---------- 휴무·대타 신청 ---------- */
function openLeave(scheduleId) {
  const s = st.home.upcoming.find((x) => x.id === scheduleId);
  const others = st.instructors.filter((i) => i.id !== st.instructorId);
  const { form } = openModal('휴무·대타 신청', `
    <p class="muted small">${esc(fmtDate(s.date, true))} ${esc(s.start_time)}~${esc(s.end_time)} · ${esc(s.center_name)}</p>
    <div class="m-form">
      <div class="field"><label>신청 종류</label>
        <div class="checks">
          <label><input type="radio" name="kind" value="leave" checked> 휴무 (본사가 대타 배정)</label>
          <label><input type="radio" name="kind" value="substitute"> 대타 강사와 협의 완료</label>
        </div></div>
      <div class="field hidden" id="sub-field"><label>대타 강사
        <select name="proposed_substitute_id"><option value="">선택하세요</option>
          ${others.map((i) => `<option value="${i.id}">${esc(i.name)} (${esc(i.level)})</option>`).join('')}</select></label></div>
      <div class="field"><label>사유 <input name="reason" maxlength="200" required placeholder="예: 가족 행사"></label></div>
    </div>
    <p class="hint">본사 관리자가 승인하면 진행 상황이 "휴무·대타" 탭에 표시됩니다.</p>
    <div class="form-actions"><button type="button" data-close>취소</button><button type="submit" class="primary">신청</button></div>`,
  async (v) => {
    await API.post('/api/leave-requests', { ...v, schedule_id: scheduleId, instructor_id: st.instructorId });
    toast('신청했습니다. 본사 승인을 기다려 주세요.');
    await load();
  });
  form.querySelectorAll('input[name=kind]').forEach((r) => {
    r.onchange = () => form.querySelector('#sub-field').classList.toggle('hidden', form.querySelector('input[name=kind]:checked').value !== 'substitute');
  });
}

function renderRequest() {
  const h = st.home;
  mMain.innerHTML = `
    <div class="notice">휴무·대타는 "내 일정" 탭의 수업에서 신청합니다.</div>
    <div class="m-section-title">내 신청 ${h.requests.length}건</div>
    ${h.requests.length ? h.requests.map((r) => `
      <div class="m-card">
        <div class="top">
          <div><div class="when">${esc(fmtDate(r.date))} ${esc(r.start_time)}</div><div class="where">${esc(r.center_name)} · ${esc(LEAVE_KIND[r.kind])}</div></div>
          ${statusBadge(LEAVE_STATUS, r.status)}
        </div>
        <p class="small" style="margin-top:8px">사유: ${esc(r.reason)}
          ${r.proposed_substitute_name ? `<br>제안한 대타: ${esc(r.proposed_substitute_name)}` : ''}
          ${r.status === 'approved' ? `<br>배정된 대타: ${r.substitute_name ? esc(r.substitute_name) : '본사에서 배정 중'}` : ''}
          ${r.admin_note ? `<br>본사 메모: ${esc(r.admin_note)}` : ''}</p>
        ${r.status === 'pending' ? `<div class="actions"><button class="small danger" data-cancel="${r.id}">신청 취소</button></div>` : ''}
      </div>`).join('') : '<p class="empty">신청 내역이 없습니다.</p>'}`;
  mMain.onclick = async (e) => {
    const b = e.target.closest('[data-cancel]');
    if (!b || !await confirmBox('이 신청을 취소할까요?')) return;
    try { await API.post(`/api/leave-requests/${b.dataset.cancel}/cancel`, { instructor_id: st.instructorId }); toast('신청을 취소했습니다.'); await load(); } catch (err) { toast(err.message, 'bad'); }
  };
}

/* ---------- 실적·지급 예정 금액 ---------- */
function renderEarn() {
  const h = st.home;
  const e = h.earnings;
  mMain.innerHTML = `
    <div class="m-card">
      <div class="top"><b>${esc(fmtMonth(h.month))}</b>
        <div class="toolbar"><button class="small" data-m="-1" aria-label="이전 달">‹</button><button class="small" data-m="1" aria-label="다음 달">›</button></div></div>
      <div class="muted small" style="margin-top:10px">지급 예정 금액 (본사 확정분)</div>
      <div class="m-big">${won(e.total)}</div>
      <p class="small muted">확정 수업 ${e.confirmed_count}회${e.adjustment ? ` · 조정 ${won(e.adjustment)}` : ''}</p>
    </div>
    ${e.by_center.length ? `<div class="m-card"><table>
      <thead><tr><th>센터</th><th class="num">확정 수업</th><th class="num">금액</th></tr></thead>
      <tbody>${e.by_center.map((c) => `<tr><td>${esc(c.center_name)}</td><td class="num">${c.cnt}회</td><td class="num">${won(c.amount)}</td></tr>`).join('')}</tbody>
    </table></div>` : ''}
    <div class="m-card">
      <div class="small muted">이번 달 내가 기록한 수업</div>
      <div class="m-big" style="font-size:22px">${e.recorded}회</div>
      ${e.pending_count ? `<p class="small">본사 확정 대기 ${e.pending_count}회 (참고 금액 ${won(e.pending_estimate)})</p>
        <p class="hint">강사 보고와 센터 보고를 대조해 본사가 확정한 수업만 지급 예정 금액에 들어갑니다.</p>` : ''}
    </div>`;
  mMain.onclick = (ev) => {
    const b = ev.target.closest('[data-m]');
    if (!b) return;
    st.month = shiftMonth(st.month, Number(b.dataset.m));
    load();
  };
}

function bindCommon() {
  mMain.querySelectorAll('[data-go]').forEach((a) => {
    a.onclick = (e) => { e.preventDefault(); st.tab = a.dataset.go; render(); };
  });
}

function startMobile() {
  return boot().catch((err) => { mMain.innerHTML = `<div class="error-box">${esc(err.message)}</div>`; });
}

window.OPS_MOBILE = { start: startMobile, reload: () => load() };
if (!window.OPS_SHELL) startMobile();
