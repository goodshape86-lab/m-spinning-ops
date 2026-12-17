'use strict';

const { HttpError, v, blank } = require('./validate');
const { reconcileCenter, buildSettlement } = require('./settlement');
const { localToday, addDays, weekday, monthRange, shiftMonth, daysBetween } = require('./dates');

const MAX_BODY = 1024 * 1024;

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, '요청이 너무 큽니다.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(body && typeof body === 'object' && !Array.isArray(body) ? body : {});
      } catch {
        reject(new HttpError(400, 'JSON 형식이 올바르지 않습니다.'));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

/** CSV 셀: 따옴표 처리 + 수식 주입 방지(=, +, -, @로 시작하는 텍스트) */
function csvCell(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') return String(val);
  let s = String(val);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function createApi(db) {
  const routes = [];
  const on = (method, pattern, fn) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, fn });
  };
  const q = (sql) => db.prepare(sql);
  const tx = (fn) => {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const conflictErr = (m) => new HttpError(409, m);
  const notFound = (m) => new HttpError(404, m);

  // ---------- 공통 조회 ----------
  const getCenter = (id) => q('SELECT * FROM centers WHERE id = ?').get(id);
  const mustCenter = (id) => { const c = getCenter(id); if (!c) throw notFound('센터를 찾을 수 없습니다.'); return c; };
  const getInstructor = (id) => q('SELECT * FROM instructors WHERE id = ?').get(id);
  const mustInstructor = (id, label = '강사') => { const i = getInstructor(id); if (!i) throw notFound(`${label}를 찾을 수 없습니다.`); return i; };
  const mustActiveInstructor = (id, label = '강사') => {
    const i = mustInstructor(id, label);
    if (!i.active) throw new HttpError(400, `${i.name} 강사는 비활성 상태입니다.`);
    return i;
  };
  const getSchedule = (id) => q('SELECT * FROM schedules WHERE id = ?').get(id);
  const mustSchedule = (id) => { const s = getSchedule(id); if (!s) throw notFound('수업 일정을 찾을 수 없습니다.'); return s; };

  const isConfirmed = (centerId, month) => !!q('SELECT 1 AS x FROM confirmations WHERE center_id = ? AND month = ?').get(centerId, month);
  const assertOpen = (centerId, date) => {
    const month = date.slice(0, 7);
    if (isConfirmed(centerId, month)) throw conflictErr(`${month} 실적이 이미 확정된 센터입니다. 확정을 취소한 뒤 수정하세요.`);
  };

  /** 같은 강사가 같은 날 겹치는 시간에 다른 수업이 있는지 확인합니다. */
  const findConflict = (instructorId, date, start, end, excludeId = 0) => q(`
    SELECT s.id, s.start_time, s.end_time, c.name AS center_name
      FROM schedules s JOIN centers c ON c.id = s.center_id
     WHERE s.instructor_id = ? AND s.date = ? AND s.status = 'scheduled' AND s.id <> ?
       AND s.start_time < ? AND s.end_time > ?`).get(instructorId, date, excludeId, end, start);
  const assertNoConflict = (instructor, date, start, end, excludeId) => {
    const c = findConflict(instructor.id, date, start, end, excludeId);
    if (c) throw conflictErr(`${instructor.name} 강사는 ${date} ${c.start_time}~${c.end_time}에 ${c.center_name} 수업이 있습니다.`);
  };
  const teachesAt = (instructorId, centerId) => !!q('SELECT 1 AS x FROM instructor_centers WHERE instructor_id = ? AND center_id = ?').get(instructorId, centerId);

  const SCHEDULE_SELECT = `
    SELECT s.*, c.name AS center_name, i.name AS instructor_name, oi.name AS original_instructor_name,
           cr.id AS record_id, h.name AS holiday_name,
           (SELECT COUNT(*) FROM leave_requests lr WHERE lr.schedule_id = s.id AND lr.status = 'pending') AS pending_requests
      FROM schedules s
      JOIN centers c ON c.id = s.center_id
      LEFT JOIN instructors i ON i.id = s.instructor_id
      LEFT JOIN instructors oi ON oi.id = s.original_instructor_id
      LEFT JOIN class_records cr ON cr.schedule_id = s.id
      LEFT JOIN holidays h ON h.date = s.date`;

  const RECORD_SELECT = `
    SELECT cr.*, s.date, s.start_time, s.end_time, s.center_id, s.instructor_id AS scheduled_instructor_id,
           c.name AS center_name, i.name AS actual_instructor_name, rb.name AS recorded_by_name,
           EXISTS (SELECT 1 FROM confirmations cf WHERE cf.center_id = s.center_id AND cf.month = substr(s.date, 1, 7)) AS confirmed
      FROM class_records cr
      JOIN schedules s ON s.id = cr.schedule_id
      JOIN centers c ON c.id = s.center_id
      LEFT JOIN instructors i ON i.id = cr.actual_instructor_id
      LEFT JOIN instructors rb ON rb.id = cr.recorded_by`;

  const LEAVE_SELECT = `
    SELECT lr.*, s.date, s.start_time, s.end_time, s.center_id, s.status AS schedule_status, s.instructor_id AS current_instructor_id,
           c.name AS center_name, i.name AS instructor_name, pi.name AS proposed_substitute_name, si.name AS substitute_name
      FROM leave_requests lr
      JOIN schedules s ON s.id = lr.schedule_id
      JOIN centers c ON c.id = s.center_id
      JOIN instructors i ON i.id = lr.instructor_id
      LEFT JOIN instructors pi ON pi.id = lr.proposed_substitute_id
      LEFT JOIN instructors si ON si.id = lr.substitute_id`;

  // ---------- 메타 ----------
  on('GET', '/api/meta', () => {
    const today = localToday();
    return {
      today, month: today.slice(0, 7), demo: true,
      edition: process.env.OPS_EDITION || 'server',
      holiday_api_configured: !!process.env.DATA_GO_KR_KEY,
    };
  });

  // ---------- 02 제휴센터 ----------
  const centerInput = (b) => ({
    name: v.str(b.name, '센터명', { max: 50 }),
    manager: v.str(b.manager, '담당자', { max: 30, required: false }),
    phone: v.str(b.phone, '연락처', { max: 20, required: false }),
    biz_no: v.str(b.biz_no, '사업자번호', { max: 20, required: false }),
    rate: v.int(b.rate, '센터 청구 단가', 0, 10000000),
  });

  on('GET', '/api/centers', () => q('SELECT * FROM centers ORDER BY active DESC, id').all());

  on('POST', '/api/centers', ({ body }) => {
    const c = centerInput(body);
    const r = q('INSERT INTO centers (name, manager, phone, biz_no, rate) VALUES (?, ?, ?, ?, ?)').run(c.name, c.manager, c.phone, c.biz_no, c.rate);
    return getCenter(Number(r.lastInsertRowid));
  });

  on('PUT', '/api/centers/:id', ({ params, body }) => {
    const id = v.id(params.id, '센터');
    mustCenter(id);
    const c = centerInput(body);
    const active = body.active === undefined ? null : body.active ? 1 : 0;
    q('UPDATE centers SET name = ?, manager = ?, phone = ?, biz_no = ?, rate = ?, active = COALESCE(?, active) WHERE id = ?')
      .run(c.name, c.manager, c.phone, c.biz_no, c.rate, active, id);
    return getCenter(id);
  });

  on('DELETE', '/api/centers/:id', ({ params }) => {
    const id = v.id(params.id, '센터');
    mustCenter(id);
    q('UPDATE centers SET active = 0 WHERE id = ?').run(id);
    return { ok: true };
  });

  // ---------- 02 강사 ----------
  const LEVELS = ['마스터', '시니어', '주니어'];
  const instructorInput = (b) => ({
    name: v.str(b.name, '강사명', { max: 30 }),
    level: v.oneOf(b.level, '강사 레벨', LEVELS),
    phone: v.str(b.phone, '연락처', { max: 20, required: false }),
    rate: v.int(b.rate, '강사 수업 단가', 0, 10000000),
    available_time: v.str(b.available_time, '수업 가능 시간', { max: 100, required: false }),
    center_ids: Array.isArray(b.center_ids) ? [...new Set(b.center_ids.map((x) => v.id(x, '담당 센터')))] : [],
  });
  const setCenters = (instructorId, centerIds) => {
    centerIds.forEach(mustCenter);
    q('DELETE FROM instructor_centers WHERE instructor_id = ?').run(instructorId);
    const ins = q('INSERT INTO instructor_centers (instructor_id, center_id) VALUES (?, ?)');
    for (const c of centerIds) ins.run(instructorId, c);
  };
  const listInstructors = () => {
    const links = q('SELECT instructor_id, center_id FROM instructor_centers').all();
    return q('SELECT * FROM instructors ORDER BY active DESC, id').all().map((i) => ({
      ...i, center_ids: links.filter((l) => l.instructor_id === i.id).map((l) => l.center_id),
    }));
  };

  on('GET', '/api/instructors', () => ({ levels: LEVELS, items: listInstructors() }));

  on('POST', '/api/instructors', ({ body }) => {
    const i = instructorInput(body);
    return tx(() => {
      const r = q('INSERT INTO instructors (name, level, phone, rate, available_time) VALUES (?, ?, ?, ?, ?)')
        .run(i.name, i.level, i.phone, i.rate, i.available_time);
      const id = Number(r.lastInsertRowid);
      setCenters(id, i.center_ids);
      return getInstructor(id);
    });
  });

  on('PUT', '/api/instructors/:id', ({ params, body }) => {
    const id = v.id(params.id, '강사');
    mustInstructor(id);
    const i = instructorInput(body);
    const active = body.active === undefined ? null : body.active ? 1 : 0;
    return tx(() => {
      q('UPDATE instructors SET name = ?, level = ?, phone = ?, rate = ?, available_time = ?, active = COALESCE(?, active) WHERE id = ?')
        .run(i.name, i.level, i.phone, i.rate, i.available_time, active, id);
      setCenters(id, i.center_ids);
      return getInstructor(id);
    });
  });

  on('DELETE', '/api/instructors/:id', ({ params }) => {
    const id = v.id(params.id, '강사');
    mustInstructor(id);
    q('UPDATE instructors SET active = 0 WHERE id = ?').run(id);
    return { ok: true };
  });

  // ---------- 공휴일 (공공데이터포털 특일정보 API) ----------
  on('GET', '/api/holidays', ({ query }) => {
    const year = blank(query.year) ? localToday().slice(0, 4) : String(v.int(query.year, '연도', 2000, 2100));
    return q('SELECT * FROM holidays WHERE date LIKE ? ORDER BY date').all(`${year}-%`);
  });

  on('POST', '/api/holidays', ({ body }) => {
    const date = v.date(body.date);
    const name = v.str(body.name, '공휴일 이름', { max: 30 });
    q('INSERT INTO holidays (date, name) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET name = excluded.name').run(date, name);
    return { date, name };
  });

  on('DELETE', '/api/holidays/:date', ({ params }) => {
    q('DELETE FROM holidays WHERE date = ?').run(v.date(params.date));
    return { ok: true };
  });

  on('POST', '/api/holidays/sync', async ({ body }) => {
    const year = v.int(body.year, '연도', 2000, 2100);
    const key = process.env.DATA_GO_KR_KEY;
    if (!key) throw new HttpError(400, '공휴일 API 인증키가 없습니다. 서버를 DATA_GO_KR_KEY 환경 변수와 함께 실행하세요.');
    const found = [];
    for (let m = 1; m <= 12; m++) {
      const url = 'https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo'
        + `?serviceKey=${encodeURIComponent(key)}&solYear=${year}&solMonth=${String(m).padStart(2, '0')}&_type=json&numOfRows=50`;
      let data;
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        data = JSON.parse(await r.text());
      } catch (e) {
        throw new HttpError(502, `공휴일 API 호출에 실패했습니다(${m}월). 인증키와 네트워크를 확인하세요. (${e.message})`);
      }
      const header = data?.response?.header;
      if (header && header.resultCode !== '00') throw new HttpError(502, `공휴일 API 오류: ${header.resultMsg || header.resultCode}`);
      let items = data?.response?.body?.items?.item;
      if (!items) continue;
      if (!Array.isArray(items)) items = [items];
      for (const it of items) {
        if (it.isHoliday !== 'Y') continue;
        const s = String(it.locdate);
        found.push({ date: `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`, name: String(it.dateName || '공휴일').slice(0, 30) });
      }
    }
    tx(() => {
      const ins = q('INSERT INTO holidays (date, name) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET name = excluded.name');
      for (const h of found) ins.run(h.date, h.name);
    });
    return { year, count: found.length };
  });

  // ---------- 05 일정·배정 ----------
  on('GET', '/api/schedules', ({ query }) => {
    const where = ["s.status = 'scheduled'"];
    const p = [];
    if (!blank(query.month)) { const { from, to } = monthRange(v.month(query.month)); where.push('s.date BETWEEN ? AND ?'); p.push(from, to); }
    if (!blank(query.from)) { where.push('s.date >= ?'); p.push(v.date(query.from)); }
    if (!blank(query.to)) { where.push('s.date <= ?'); p.push(v.date(query.to)); }
    if (!blank(query.center_id)) { where.push('s.center_id = ?'); p.push(v.id(query.center_id, '센터')); }
    if (!blank(query.instructor_id)) { where.push('s.instructor_id = ?'); p.push(v.id(query.instructor_id, '강사')); }
    if (query.filter === 'unassigned') { where.push('s.instructor_id IS NULL AND s.date >= ?'); p.push(localToday()); }
    if (query.filter === 'missing_record') { where.push('cr.id IS NULL AND s.date < ?'); p.push(localToday()); }
    return q(`${SCHEDULE_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.date, s.start_time, c.id LIMIT 2000`).all(...p);
  });

  const scheduleWarnings = (centerId, date, instructorId) => {
    const w = [];
    const h = q('SELECT name FROM holidays WHERE date = ?').get(date);
    if (h) w.push(`${date}은(는) 공휴일(${h.name})입니다.`);
    if (instructorId && !teachesAt(instructorId, centerId)) w.push('배정한 강사의 담당 센터가 아닙니다.');
    return w;
  };

  on('POST', '/api/schedules', ({ body }) => {
    const centerId = v.id(body.center_id, '센터');
    const center = mustCenter(centerId);
    if (!center.active) throw new HttpError(400, '비활성 센터에는 일정을 만들 수 없습니다.');
    const date = v.date(body.date);
    const start = v.time(body.start_time, '시작 시간');
    const end = v.time(body.end_time, '종료 시간');
    if (end <= start) throw new HttpError(400, '종료 시간은 시작 시간보다 늦어야 합니다.');
    const instructorId = v.optId(body.instructor_id, '강사');
    if (instructorId) assertNoConflict(mustActiveInstructor(instructorId), date, start, end);
    const r = q('INSERT INTO schedules (center_id, date, start_time, end_time, instructor_id) VALUES (?, ?, ?, ?, ?)')
      .run(centerId, date, start, end, instructorId);
    return { id: Number(r.lastInsertRowid), warnings: scheduleWarnings(centerId, date, instructorId) };
  });

  on('POST', '/api/schedules/bulk', ({ body }) => {
    const centerId = v.id(body.center_id, '센터');
    const center = mustCenter(centerId);
    if (!center.active) throw new HttpError(400, '비활성 센터에는 일정을 만들 수 없습니다.');
    const from = v.date(body.from, '시작일');
    const to = v.date(body.to, '종료일');
    if (to < from) throw new HttpError(400, '종료일은 시작일 이후여야 합니다.');
    if (daysBetween(from, to) > 92) throw new HttpError(400, '반복 생성은 최대 3개월(93일)까지 가능합니다.');
    const start = v.time(body.start_time, '시작 시간');
    const end = v.time(body.end_time, '종료 시간');
    if (end <= start) throw new HttpError(400, '종료 시간은 시작 시간보다 늦어야 합니다.');
    const weekdays = Array.isArray(body.weekdays) ? body.weekdays.map((d) => v.int(d, '요일', 0, 6)) : [];
    if (!weekdays.length) throw new HttpError(400, '요일을 하나 이상 선택하세요.');
    const instructorId = v.optId(body.instructor_id, '강사');
    const instructor = instructorId ? mustActiveInstructor(instructorId) : null;
    const skipHolidays = body.skip_holidays !== false;

    const holidays = new Map(q('SELECT date, name FROM holidays WHERE date BETWEEN ? AND ?').all(from, to).map((h) => [h.date, h.name]));
    const dup = q("SELECT 1 AS x FROM schedules WHERE center_id = ? AND date = ? AND start_time = ? AND status = 'scheduled'");
    const ins = q('INSERT INTO schedules (center_id, date, start_time, end_time, instructor_id) VALUES (?, ?, ?, ?, ?)');
    const skipped = [];
    let created = 0;
    tx(() => {
      for (let d = from; d <= to; d = addDays(d, 1)) {
        if (!weekdays.includes(weekday(d))) continue;
        if (skipHolidays && holidays.has(d)) { skipped.push({ date: d, reason: `공휴일(${holidays.get(d)})` }); continue; }
        if (dup.get(centerId, d, start)) { skipped.push({ date: d, reason: '같은 시간 일정이 이미 있음' }); continue; }
        if (instructor) {
          const c = findConflict(instructor.id, d, start, end);
          if (c) { skipped.push({ date: d, reason: `강사 일정 겹침(${c.center_name} ${c.start_time})` }); continue; }
        }
        ins.run(centerId, d, start, end, instructorId);
        created++;
      }
    });
    const warnings = instructor && !teachesAt(instructor.id, centerId) ? ['배정한 강사의 담당 센터가 아닙니다.'] : [];
    return { created, skipped, warnings };
  });

  on('GET', '/api/schedules/:id/candidates', ({ params }) => {
    const s = mustSchedule(v.id(params.id, '일정'));
    return listInstructors().filter((i) => i.active).map((i) => {
      const c = findConflict(i.id, s.date, s.start_time, s.end_time, s.id);
      return {
        id: i.id, name: i.name, level: i.level,
        assigned: i.id === s.instructor_id,
        teaches_here: i.center_ids.includes(s.center_id),
        conflict: c ? `${c.center_name} ${c.start_time}~${c.end_time}` : null,
      };
    });
  });

  on('PUT', '/api/schedules/:id', ({ params, body }) => {
    const s = mustSchedule(v.id(params.id, '일정'));
    if (s.status !== 'scheduled') throw new HttpError(400, '취소된 일정입니다.');
    assertOpen(s.center_id, s.date);
    const instructorId = v.optId(body.instructor_id, '강사');
    if (instructorId === s.instructor_id) return { ok: true, warnings: [] };
    if (instructorId) assertNoConflict(mustActiveInstructor(instructorId), s.date, s.start_time, s.end_time, s.id);
    const original = s.original_instructor_id || s.instructor_id || null;
    q('UPDATE schedules SET instructor_id = ?, original_instructor_id = ? WHERE id = ?')
      .run(instructorId, original && original !== instructorId ? original : null, s.id);
    return { ok: true, warnings: scheduleWarnings(s.center_id, s.date, instructorId) };
  });

  on('DELETE', '/api/schedules/:id', ({ params }) => {
    const s = mustSchedule(v.id(params.id, '일정'));
    if (q('SELECT 1 AS x FROM class_records WHERE schedule_id = ?').get(s.id)) throw conflictErr('수업 기록이 있는 일정은 취소할 수 없습니다.');
    tx(() => {
      q("UPDATE schedules SET status = 'cancelled' WHERE id = ?").run(s.id);
      q("UPDATE leave_requests SET status = 'cancelled', decided_at = datetime('now', 'localtime') WHERE schedule_id = ? AND status = 'pending'").run(s.id);
    });
    return { ok: true };
  });

  // ---------- 04 휴무·대타 ----------
  on('GET', '/api/leave-requests', ({ query }) => {
    const where = ['1 = 1'];
    const p = [];
    if (!blank(query.status)) { where.push('lr.status = ?'); p.push(v.oneOf(query.status, '상태', ['pending', 'approved', 'rejected', 'cancelled'])); }
    if (!blank(query.instructor_id)) { where.push('lr.instructor_id = ?'); p.push(v.id(query.instructor_id, '강사')); }
    return q(`${LEAVE_SELECT} WHERE ${where.join(' AND ')}
      ORDER BY CASE lr.status WHEN 'pending' THEN 0 ELSE 1 END, s.date, s.start_time LIMIT 500`).all(...p);
  });

  on('POST', '/api/leave-requests', ({ body }) => {
    const s = mustSchedule(v.id(body.schedule_id, '수업'));
    const instructor = mustActiveInstructor(v.id(body.instructor_id, '신청 강사'));
    if (s.status !== 'scheduled') throw new HttpError(400, '취소된 수업입니다.');
    if (s.instructor_id !== instructor.id) throw new HttpError(400, '본인에게 배정된 수업만 신청할 수 있습니다.');
    if (s.date < localToday()) throw new HttpError(400, '지난 수업은 신청할 수 없습니다.');
    if (q("SELECT 1 AS x FROM leave_requests WHERE schedule_id = ? AND status = 'pending'").get(s.id)) throw conflictErr('이 수업에 이미 처리 대기 중인 신청이 있습니다.');
    const kind = v.oneOf(body.kind || 'leave', '신청 종류', ['leave', 'substitute']);
    const reason = v.str(body.reason, '사유', { max: 200 });
    let proposed = null;
    if (kind === 'substitute') {
      proposed = v.id(body.proposed_substitute_id, '대타 강사');
      if (proposed === instructor.id) throw new HttpError(400, '대타 강사는 본인이 아닌 다른 강사여야 합니다.');
      assertNoConflict(mustActiveInstructor(proposed, '대타 강사'), s.date, s.start_time, s.end_time, s.id);
    }
    const r = q('INSERT INTO leave_requests (schedule_id, instructor_id, kind, reason, proposed_substitute_id) VALUES (?, ?, ?, ?, ?)')
      .run(s.id, instructor.id, kind, reason, proposed);
    return q(`${LEAVE_SELECT} WHERE lr.id = ?`).get(Number(r.lastInsertRowid));
  });

  const mustPendingRequest = (id) => {
    const lr = q('SELECT * FROM leave_requests WHERE id = ?').get(id);
    if (!lr) throw notFound('신청을 찾을 수 없습니다.');
    if (lr.status !== 'pending') throw conflictErr('이미 처리된 신청입니다.');
    return lr;
  };

  on('POST', '/api/leave-requests/:id/approve', ({ params, body }) => {
    const lr = mustPendingRequest(v.id(params.id, '신청'));
    const s = mustSchedule(lr.schedule_id);
    if (s.status !== 'scheduled') throw new HttpError(400, '취소된 수업입니다.');
    assertOpen(s.center_id, s.date);
    const substituteId = v.optId(body.substitute_id, '대타 강사');
    if (substituteId) {
      if (substituteId === lr.instructor_id) throw new HttpError(400, '대타 강사는 신청한 강사와 달라야 합니다.');
      assertNoConflict(mustActiveInstructor(substituteId, '대타 강사'), s.date, s.start_time, s.end_time, s.id);
    }
    const note = v.str(body.note, '메모', { max: 200, required: false });
    tx(() => {
      q("UPDATE leave_requests SET status = 'approved', substitute_id = ?, admin_note = ?, decided_at = datetime('now', 'localtime') WHERE id = ?")
        .run(substituteId, note, lr.id);
      q('UPDATE schedules SET instructor_id = ?, original_instructor_id = COALESCE(original_instructor_id, ?) WHERE id = ?')
        .run(substituteId, lr.instructor_id, s.id);
    });
    return { ok: true, warnings: substituteId ? scheduleWarnings(s.center_id, s.date, substituteId) : ['대타 강사가 정해지지 않아 미배정 수업이 되었습니다.'] };
  });

  on('POST', '/api/leave-requests/:id/reject', ({ params, body }) => {
    const lr = mustPendingRequest(v.id(params.id, '신청'));
    const note = v.str(body.note, '반려 사유', { max: 200, required: false });
    q("UPDATE leave_requests SET status = 'rejected', admin_note = ?, decided_at = datetime('now', 'localtime') WHERE id = ?").run(note, lr.id);
    return { ok: true };
  });

  on('POST', '/api/leave-requests/:id/cancel', ({ params, body }) => {
    const lr = mustPendingRequest(v.id(params.id, '신청'));
    if (lr.instructor_id !== v.id(body.instructor_id, '강사')) throw new HttpError(403, '본인 신청만 취소할 수 있습니다.');
    q("UPDATE leave_requests SET status = 'cancelled', decided_at = datetime('now', 'localtime') WHERE id = ?").run(lr.id);
    return { ok: true };
  });

  // ---------- 03 수업 기록 ----------
  const recordInput = (b, s) => {
    const r = {
      actual_instructor_id: blank(b.actual_instructor_id) ? s.instructor_id : v.id(b.actual_instructor_id, '실제 진행 강사'),
      participants: v.int(b.participants, '참여 인원'),
      trial_count: v.int(b.trial_count, '체험자 수'),
      trial_registered: v.int(b.trial_registered, '체험자 중 등록 인원'),
      new_members: v.int(b.new_members, '신규 등록'),
      re_registrations: v.int(b.re_registrations, '재등록'),
      facility_note: v.str(b.facility_note, '시설 특이사항', { max: 300, required: false }),
      note: v.str(b.note, '메모', { max: 300, required: false }),
    };
    if (!r.actual_instructor_id) throw new HttpError(400, '실제 진행 강사를 선택하세요.');
    mustInstructor(r.actual_instructor_id, '실제 진행 강사');
    if (r.trial_registered > r.trial_count) throw new HttpError(400, '체험자 중 등록 인원은 체험자 수보다 많을 수 없습니다.');
    return r;
  };

  on('GET', '/api/class-records', ({ query }) => {
    const where = ["s.status = 'scheduled'"];
    const p = [];
    if (!blank(query.month)) { const { from, to } = monthRange(v.month(query.month)); where.push('s.date BETWEEN ? AND ?'); p.push(from, to); }
    if (!blank(query.center_id)) { where.push('s.center_id = ?'); p.push(v.id(query.center_id, '센터')); }
    if (!blank(query.instructor_id)) {
      const id = v.id(query.instructor_id, '강사');
      where.push('(cr.actual_instructor_id = ? OR cr.recorded_by = ?)');
      p.push(id, id);
    }
    return q(`${RECORD_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.date DESC, s.start_time DESC LIMIT 2000`).all(...p);
  });

  on('POST', '/api/class-records', ({ body }) => {
    const s = mustSchedule(v.id(body.schedule_id, '수업'));
    if (s.status !== 'scheduled') throw new HttpError(400, '취소된 수업입니다.');
    if (s.date > localToday()) throw new HttpError(400, '수업이 끝난 뒤에 기록할 수 있습니다.');
    if (q('SELECT 1 AS x FROM class_records WHERE schedule_id = ?').get(s.id)) throw conflictErr('이미 기록된 수업입니다. 기존 기록을 수정하세요.');
    assertOpen(s.center_id, s.date);
    const recordedBy = v.optId(body.recorded_by, '기록 강사');
    if (recordedBy && recordedBy !== s.instructor_id) throw new HttpError(403, '본인에게 배정된 수업만 기록할 수 있습니다.');
    const r = recordInput(body, s);
    const res = q(`INSERT INTO class_records
      (schedule_id, actual_instructor_id, participants, trial_count, trial_registered, new_members, re_registrations, facility_note, note, recorded_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(s.id, r.actual_instructor_id, r.participants, r.trial_count, r.trial_registered, r.new_members, r.re_registrations, r.facility_note, r.note, recordedBy);
    return q(`${RECORD_SELECT} WHERE cr.id = ?`).get(Number(res.lastInsertRowid));
  });

  on('PUT', '/api/class-records/:id', ({ params, body }) => {
    const rec = q('SELECT * FROM class_records WHERE id = ?').get(v.id(params.id, '기록'));
    if (!rec) throw notFound('수업 기록을 찾을 수 없습니다.');
    const s = mustSchedule(rec.schedule_id);
    assertOpen(s.center_id, s.date);
    const editor = v.optId(body.recorded_by, '기록 강사');
    if (editor && editor !== rec.recorded_by && editor !== s.instructor_id) throw new HttpError(403, '본인이 기록한 수업만 수정할 수 있습니다.');
    const r = recordInput(body, s);
    q(`UPDATE class_records SET actual_instructor_id = ?, participants = ?, trial_count = ?, trial_registered = ?, new_members = ?,
        re_registrations = ?, facility_note = ?, note = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`)
      .run(r.actual_instructor_id, r.participants, r.trial_count, r.trial_registered, r.new_members, r.re_registrations, r.facility_note, r.note, rec.id);
    return q(`${RECORD_SELECT} WHERE cr.id = ?`).get(rec.id);
  });

  // ---------- 05 센터 제출(정산 확인서) ----------
  on('GET', '/api/center-reports', ({ query }) => {
    const centerId = v.id(query.center_id, '센터');
    const { from, to } = monthRange(v.month(query.month));
    return q('SELECT * FROM center_reports WHERE center_id = ? AND date BETWEEN ? AND ? ORDER BY date, start_time, id').all(centerId, from, to);
  });

  on('POST', '/api/center-reports', ({ body }) => {
    const centerId = v.id(body.center_id, '센터');
    mustCenter(centerId);
    const date = v.date(body.date, '수업 날짜');
    const start = v.time(body.start_time, '시작 시간');
    const name = v.str(body.instructor_name, '강사명', { max: 30, required: false });
    assertOpen(centerId, date);
    const r = q("INSERT INTO center_reports (center_id, date, start_time, instructor_name, source) VALUES (?, ?, ?, ?, 'manual')").run(centerId, date, start, name);
    return { id: Number(r.lastInsertRowid) };
  });

  /** 확인서 붙여넣기 등록: 한 줄에 "날짜,시작시간,강사명" (쉼표 또는 탭) */
  on('POST', '/api/center-reports/import', ({ body }) => {
    const centerId = v.id(body.center_id, '센터');
    mustCenter(centerId);
    const month = v.month(body.month);
    assertOpen(centerId, `${month}-01`);
    const text = v.str(body.text, '확인서 내용', { max: 200000 });
    const rows = [];
    const errors = [];
    text.split(/\r?\n/).forEach((line, idx) => {
      const raw = line.trim();
      if (!raw) return;
      const cells = raw.split(/\t|,/).map((c) => c.trim().replace(/^"|"$/g, ''));
      if (idx === 0 && !/^\d{4}-\d{2}-\d{2}$/.test(cells[0])) return; // 머리글 줄
      try {
        const date = v.date(cells[0], `${idx + 1}번째 줄 날짜`);
        if (date.slice(0, 7) !== month) throw new HttpError(400, `${idx + 1}번째 줄 날짜가 ${month}이(가) 아닙니다.`);
        const time = v.time((cells[1] || '').padStart(5, '0'), `${idx + 1}번째 줄 시작 시간`);
        const name = v.str(cells[2] || '', `${idx + 1}번째 줄 강사명`, { max: 30, required: false });
        rows.push([date, time, name]);
      } catch (e) {
        errors.push(e.message);
      }
    });
    if (errors.length) throw new HttpError(400, `${errors.length}개 줄에 오류가 있어 등록하지 않았습니다. ${errors.slice(0, 3).join(' ')}`);
    if (!rows.length) throw new HttpError(400, '등록할 수업이 없습니다.');
    const { from, to } = monthRange(month);
    tx(() => {
      if (body.replace) q('DELETE FROM center_reports WHERE center_id = ? AND date BETWEEN ? AND ?').run(centerId, from, to);
      const ins = q("INSERT INTO center_reports (center_id, date, start_time, instructor_name, source) VALUES (?, ?, ?, ?, 'import')");
      for (const r of rows) ins.run(centerId, ...r);
    });
    return { imported: rows.length };
  });

  on('DELETE', '/api/center-reports/:id', ({ params }) => {
    const r = q('SELECT * FROM center_reports WHERE id = ?').get(v.id(params.id, '센터 보고'));
    if (!r) throw notFound('센터 보고를 찾을 수 없습니다.');
    assertOpen(r.center_id, r.date);
    q('DELETE FROM center_reports WHERE id = ?').run(r.id);
    return { ok: true };
  });

  // ---------- 06 자동 대조 / 07 확정 ----------
  const confirmationOf = (centerId, month) => q('SELECT * FROM confirmations WHERE center_id = ? AND month = ?').get(centerId, month) || null;

  on('GET', '/api/reconciliation', ({ query }) => {
    const month = v.month(query.month);
    return q('SELECT * FROM centers WHERE active = 1 OR id IN (SELECT center_id FROM confirmations WHERE month = ?) ORDER BY id').all(month)
      .map((c) => ({ center_id: c.id, name: c.name, rate: c.rate, summary: reconcileCenter(db, c.id, month).summary, confirmation: confirmationOf(c.id, month) }));
  });

  on('GET', '/api/reconciliation/:centerId', ({ params, query }) => {
    const center = mustCenter(v.id(params.centerId, '센터'));
    const month = v.month(query.month);
    return { center, month, ...reconcileCenter(db, center.id, month), confirmation: confirmationOf(center.id, month) };
  });

  on('POST', '/api/reconciliation/:centerId/decisions', ({ params, body }) => {
    const center = mustCenter(v.id(params.centerId, '센터'));
    const month = v.month(body.month);
    const key = typeof body.key === 'string' ? body.key : '';
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(key) || key.slice(0, 7) !== month) throw new HttpError(400, '대조할 수업이 올바르지 않습니다.');
    assertOpen(center.id, key.slice(0, 10));
    const decision = v.oneOf(body.decision, '판단', ['accept', 'reject', 'clear']);
    if (decision === 'clear') {
      q('DELETE FROM recon_decisions WHERE center_id = ? AND month = ? AND slot_key = ?').run(center.id, month, key);
      return { ok: true };
    }
    const row = reconcileCenter(db, center.id, month).rows.find((r) => r.key === key);
    if (!row || row.status === 'match') throw new HttpError(400, '확인이 필요한 불일치 수업이 아닙니다.');
    const instructorId = decision === 'accept' ? v.id(body.instructor_id, '지급 대상 강사') : null;
    if (instructorId) mustInstructor(instructorId, '지급 대상 강사');
    const note = v.str(body.note, '메모', { max: 200, required: false });
    q(`INSERT INTO recon_decisions (center_id, month, slot_key, decision, instructor_id, note) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(center_id, month, slot_key) DO UPDATE SET decision = excluded.decision, instructor_id = excluded.instructor_id,
       note = excluded.note, decided_at = datetime('now', 'localtime')`).run(center.id, month, key, decision, instructorId, note);
    return { ok: true };
  });

  on('POST', '/api/confirmations', ({ body }) => {
    const center = mustCenter(v.id(body.center_id, '센터'));
    const month = v.month(body.month);
    if (confirmationOf(center.id, month)) throw conflictErr('이미 확정된 센터입니다.');
    if (month >= localToday().slice(0, 7) && !body.force_current) {
      throw new HttpError(400, '진행 중인 달은 월말이 지난 뒤 확정하세요.');
    }
    const { summary, rows } = reconcileCenter(db, center.id, month);
    if (summary.unresolved) throw conflictErr(`확인하지 않은 불일치 수업이 ${summary.unresolved}건 있습니다.`);
    const counted = rows.filter((r) => r.counted);
    if (counted.some((r) => !r.pay_instructor_id)) throw conflictErr('지급 대상 강사가 정해지지 않은 수업이 있습니다.');
    const rates = new Map(q('SELECT id, rate FROM instructors').all().map((i) => [i.id, i.rate]));
    return tx(() => {
      const r = q('INSERT INTO confirmations (center_id, month, confirmed_count, center_rate) VALUES (?, ?, ?, ?)').run(center.id, month, counted.length, center.rate);
      const cid = Number(r.lastInsertRowid);
      const ins = q('INSERT INTO confirmation_items (confirmation_id, date, start_time, instructor_id, instructor_rate) VALUES (?, ?, ?, ?, ?)');
      for (const row of counted) ins.run(cid, row.date, row.start_time, row.pay_instructor_id, rates.get(row.pay_instructor_id) ?? 0);
      return confirmationOf(center.id, month);
    });
  });

  on('DELETE', '/api/confirmations/:centerId/:month', ({ params }) => {
    const centerId = v.id(params.centerId, '센터');
    const month = v.month(params.month);
    const conf = confirmationOf(centerId, month);
    if (!conf) throw notFound('확정 내역이 없습니다.');
    tx(() => {
      q('DELETE FROM confirmation_items WHERE confirmation_id = ?').run(conf.id);
      q('DELETE FROM confirmations WHERE id = ?').run(conf.id);
    });
    return { ok: true };
  });

  // ---------- 08 정산 ----------
  on('GET', '/api/settlement', ({ query }) => buildSettlement(db, v.month(query.month)));

  on('POST', '/api/adjustments', ({ body }) => {
    const month = v.month(body.month);
    const type = v.oneOf(body.target_type, '조정 대상 종류', ['center', 'instructor']);
    const targetId = v.id(body.target_id, '조정 대상');
    if (type === 'center') mustCenter(targetId); else mustInstructor(targetId);
    const amount = v.int(body.amount, '조정 금액', -10000000, 10000000);
    if (amount === 0) throw new HttpError(400, '조정 금액은 0이 아니어야 합니다.');
    const reason = v.str(body.reason, '조정 사유', { max: 200 });
    const r = q('INSERT INTO adjustments (month, target_type, target_id, amount, reason) VALUES (?, ?, ?, ?, ?)').run(month, type, targetId, amount, reason);
    return { id: Number(r.lastInsertRowid) };
  });

  on('DELETE', '/api/adjustments/:id', ({ params }) => {
    q('DELETE FROM adjustments WHERE id = ?').run(v.id(params.id, '조정'));
    return { ok: true };
  });

  /** 자동화 #11 최종 급여 정리 파일. 엑셀에서 바로 열리는 UTF-8(BOM) CSV입니다. */
  on('GET', '/api/settlement/export', ({ query }) => {
    const month = v.month(query.month);
    const s = buildSettlement(db, month);
    const lines = [];
    const row = (...cells) => lines.push(cells.map(csvCell).join(','));
    row('M-SPINNING OPS 최종 급여 정리 파일');
    row('정산 월', month);
    row('생성 시각', new Date().toLocaleString('ko-KR'));
    row('기준', '관리자가 확정한 수업 횟수 × 확정 시점 단가 + 조정 금액. 미확정 센터는 합계에서 제외.');
    row();
    row('[센터별 청구 금액]');
    row('센터', '상태', '확정 수업 횟수', '청구 단가', '기본 금액', '조정 금액', '청구 금액');
    for (const c of s.centers) {
      if (c.status === 'confirmed') row(c.name, '확정', c.count, c.rate, c.base, c.adjustment, c.total);
      else row(c.name, '미확정(합계 제외)', '', c.rate, '', '', '');
    }
    row('합계(확정 센터)', `${s.totals.confirmed_centers}/${s.totals.total_centers}`, s.totals.confirmed_classes, '', '', '', s.totals.billing);
    row();
    row('[강사별 지급 예정 금액]');
    row('강사', '레벨', '확정 수업 횟수', '센터별 내역', '기본 금액', '조정 금액', '지급 예정 금액');
    for (const i of s.instructors) {
      if (!i.count && !i.adjustment) continue;
      row(i.name, i.level, i.count, i.by_center.map((b) => `${b.center_name} ${b.count}회`).join(' / '), i.base, i.adjustment, i.total);
    }
    row('합계', '', '', '', '', '', s.totals.payout);
    row();
    row('[조정 내역]');
    row('대상 종류', '대상', '금액', '사유');
    for (const a of s.adjustments) row(a.target_type === 'center' ? '센터' : '강사', a.target_name, a.amount, a.reason);
    const body = `﻿${lines.join('\r\n')}\r\n`;
    const filename = `최종급여정리_${month}.csv`;
    return {
      __raw: true,
      filename,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="settlement_${month}.csv"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'no-store',
      },
      body,
    };
  });

  // ---------- 01 대시보드 ----------
  on('GET', '/api/dashboard', () => {
    const today = localToday();
    const month = today.slice(0, 7);
    const prev = shiftMonth(month, -1);
    const { from, to } = monthRange(month);
    const count = (sql, ...p) => q(sql).get(...p).n;

    const stats = {
      instructors: count('SELECT COUNT(*) AS n FROM instructors WHERE active = 1'),
      centers: count('SELECT COUNT(*) AS n FROM centers WHERE active = 1'),
      month_classes: count("SELECT COUNT(*) AS n FROM schedules WHERE status = 'scheduled' AND date BETWEEN ? AND ?", from, to),
      month_done: count("SELECT COUNT(*) AS n FROM schedules WHERE status = 'scheduled' AND date BETWEEN ? AND ? AND date < ?", from, to, today),
      month_records: count(`SELECT COUNT(*) AS n FROM class_records cr JOIN schedules s ON s.id = cr.schedule_id
                            WHERE s.status = 'scheduled' AND s.date BETWEEN ? AND ?`, from, to),
      month_substitutes: count("SELECT COUNT(*) AS n FROM schedules WHERE status = 'scheduled' AND original_instructor_id IS NOT NULL AND date BETWEEN ? AND ?", from, to),
      pending_requests: count("SELECT COUNT(*) AS n FROM leave_requests WHERE status = 'pending'"),
    };
    const unassigned = count("SELECT COUNT(*) AS n FROM schedules WHERE status = 'scheduled' AND instructor_id IS NULL AND date >= ?", today);
    const missing = count(`SELECT COUNT(*) AS n FROM schedules s LEFT JOIN class_records cr ON cr.schedule_id = s.id
                           WHERE s.status = 'scheduled' AND cr.id IS NULL AND s.date < ? AND s.date >= ?`, today, `${prev}-01`);

    const centers = q('SELECT id, name FROM centers WHERE active = 1 ORDER BY id').all();
    const recon = [prev, month].map((m) => ({
      month: m,
      centers: centers.map((c) => ({ center_id: c.id, name: c.name, ...reconcileCenter(db, c.id, m).summary, confirmation: confirmationOf(c.id, m) })),
    }));
    const prevOpen = recon[0].centers.filter((c) => !c.confirmation);
    const tasks = [
      { key: 'leave', label: '승인 대기 중인 휴무·대타 신청', count: stats.pending_requests, link: 'leave' },
      { key: 'unassigned', label: '강사가 배정되지 않은 예정 수업', count: unassigned, link: 'schedules-unassigned' },
      { key: 'missing', label: '수업 기록이 없는 지난 수업', count: missing, link: 'records-missing' },
      { key: 'mismatch', label: `${prev} 확인이 필요한 불일치 수업`, count: prevOpen.reduce((s, c) => s + c.unresolved, 0), link: `reconcile-${prev}` },
      { key: 'confirm', label: `${prev} 실적 미확정 센터`, count: prevOpen.length, link: `reconcile-${prev}` },
    ];
    return {
      today, month, prev, stats, tasks, recon,
      today_classes: q(`${SCHEDULE_SELECT} WHERE s.date = ? AND s.status = 'scheduled' ORDER BY s.start_time, c.id`).all(today),
      prev_settlement: buildSettlement(db, prev).totals,
    };
  });

  // ---------- 강사 모바일 화면 ----------
  on('GET', '/api/instructors/:id/home', ({ params, query }) => {
    const instructor = mustInstructor(v.id(params.id, '강사'));
    const today = localToday();
    const month = blank(query.month) ? today.slice(0, 7) : v.month(query.month);
    const { from, to } = monthRange(month);
    const id = instructor.id;

    const upcoming = q(`${SCHEDULE_SELECT} WHERE s.instructor_id = ? AND s.status = 'scheduled' AND s.date BETWEEN ? AND ?
                        ORDER BY s.date, s.start_time`).all(id, today, addDays(today, 30));
    const toRecord = q(`${SCHEDULE_SELECT} WHERE s.instructor_id = ? AND s.status = 'scheduled' AND cr.id IS NULL
                        AND s.date <= ? AND s.date >= ? ORDER BY s.date DESC, s.start_time DESC`).all(id, today, `${shiftMonth(today.slice(0, 7), -1)}-01`);
    const records = q(`${RECORD_SELECT} WHERE (cr.actual_instructor_id = ? OR cr.recorded_by = ?) AND s.date BETWEEN ? AND ?
                       ORDER BY s.date DESC, s.start_time DESC`).all(id, id, from, to);
    const requests = q(`${LEAVE_SELECT} WHERE lr.instructor_id = ? ORDER BY lr.id DESC LIMIT 30`).all(id);

    const confirmed = q(`SELECT cf.center_id, ct.name AS center_name, COUNT(*) AS cnt, SUM(ci.instructor_rate) AS amount
                           FROM confirmation_items ci JOIN confirmations cf ON cf.id = ci.confirmation_id JOIN centers ct ON ct.id = cf.center_id
                          WHERE cf.month = ? AND ci.instructor_id = ? GROUP BY cf.center_id`).all(month, id);
    const adjustment = q("SELECT COALESCE(SUM(amount), 0) AS n FROM adjustments WHERE month = ? AND target_type = 'instructor' AND target_id = ?").get(month, id).n;
    const confirmedCenters = new Set(q('SELECT center_id FROM confirmations WHERE month = ?').all(month).map((r) => r.center_id));
    const pendingRecords = records.filter((r) => r.actual_instructor_id === id && !confirmedCenters.has(r.center_id));
    const amount = confirmed.reduce((s, r) => s + r.amount, 0);

    return {
      instructor: { id, name: instructor.name, level: instructor.level, rate: instructor.rate },
      today, month, upcoming, to_record: toRecord, records, requests,
      earnings: {
        recorded: records.filter((r) => r.actual_instructor_id === id).length,
        confirmed_count: confirmed.reduce((s, r) => s + r.cnt, 0),
        confirmed_amount: amount,
        adjustment,
        total: amount + adjustment,
        by_center: confirmed,
        pending_count: pendingRecords.length,
        pending_estimate: pendingRecords.length * instructor.rate,
      },
    };
  });

  const findRoute = (method, pathname) => {
    const route = routes.find((r) => r.method === method && r.re.test(pathname));
    if (!route) throw notFound('요청한 API가 없습니다.');
    const m = pathname.match(route.re);
    const params = {};
    route.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    return { route, params };
  };

  /** HTTP 없이 API를 호출합니다(웹 체험판과 테스트에서 사용). 결과는 { status, data } 입니다. */
  async function dispatch(method, pathname, query = {}, body = {}) {
    try {
      const { route, params } = findRoute(method, pathname);
      const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      const result = await route.fn({ params, query, body: input });
      return { status: 200, data: result ?? { ok: true } };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, data: { error: e.message } };
      if (e instanceof URIError) return { status: 400, data: { error: '주소가 올바르지 않습니다.' } };
      console.error(e);
      return { status: 500, data: { error: '서버 오류가 발생했습니다.' } };
    }
  }

  async function handle(req, res, url) {
    let body = {};
    if (['POST', 'PUT'].includes(req.method)) {
      try { body = await readJson(req); } catch (e) {
        send(res, e.status || 400, { error: e.message });
        return;
      }
    }
    const { status, data } = await dispatch(req.method, url.pathname, Object.fromEntries(url.searchParams), body);
    if (status === 200 && data && data.__raw) {
      res.writeHead(200, data.headers);
      res.end(data.body);
      return;
    }
    send(res, status, data);
  }

  return { handle, dispatch };
}

module.exports = { createApi };
