'use strict';

const { monthRange } = require('./dates');

const norm = (s) => String(s || '').replace(/\s+/g, '');

/**
 * 6단계 자동 대조. 강사 보고(수업 기록)와 센터 보고(확인서)를 '날짜 + 시작 시간' 수업 단위로 맞춥니다.
 *  - match               : 양쪽 모두 1건, 강사명 일치(센터가 강사명을 적지 않았으면 일치로 봄)
 *  - instructor_mismatch : 양쪽 모두 있으나 강사명이 다름
 *  - center_missing      : 강사 보고만 있음(센터 확인서 누락)
 *  - instructor_missing  : 센터 보고만 있음(강사 기록 누락)
 *  - duplicate           : 한쪽에 같은 수업이 2건 이상
 * match가 아닌 수업은 관리자가 인정(accept) 또는 제외(reject)해야 확정할 수 있습니다.
 */
function reconcileCenter(db, centerId, month) {
  const { from, to } = monthRange(month);
  const instRows = db.prepare(`
    SELECT s.id AS schedule_id, s.date, s.start_time, cr.id AS record_id,
           cr.actual_instructor_id AS instructor_id, i.name AS instructor_name, cr.participants
      FROM class_records cr
      JOIN schedules s ON s.id = cr.schedule_id
      LEFT JOIN instructors i ON i.id = cr.actual_instructor_id
     WHERE s.center_id = ? AND s.date BETWEEN ? AND ? AND s.status = 'scheduled'`).all(centerId, from, to);
  const ctrRows = db.prepare(`
    SELECT id, date, start_time, instructor_name, source
      FROM center_reports WHERE center_id = ? AND date BETWEEN ? AND ?`).all(centerId, from, to);
  const decisions = new Map(db.prepare(`
    SELECT slot_key, decision, instructor_id, note FROM recon_decisions WHERE center_id = ? AND month = ?`)
    .all(centerId, month).map((d) => [d.slot_key, d]));
  const byName = new Map(db.prepare('SELECT id, name FROM instructors').all().map((i) => [norm(i.name), i.id]));

  const slots = new Map();
  const slot = (date, time) => {
    const key = `${date} ${time}`;
    if (!slots.has(key)) slots.set(key, { key, date, start_time: time, instructor: [], center: [] });
    return slots.get(key);
  };
  for (const r of instRows) slot(r.date, r.start_time).instructor.push(r);
  for (const r of ctrRows) slot(r.date, r.start_time).center.push(r);

  const rows = [...slots.values()]
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((s) => {
      const a = s.instructor;
      const b = s.center;
      let status;
      if (a.length > 1 || b.length > 1) status = 'duplicate';
      else if (a.length && b.length) {
        status = !b[0].instructor_name || norm(b[0].instructor_name) === norm(a[0].instructor_name) ? 'match' : 'instructor_mismatch';
      } else if (a.length) status = 'center_missing';
      else status = 'instructor_missing';

      const d = status === 'match' ? null : decisions.get(s.key) || null;
      const accepted = d && d.decision === 'accept';
      return {
        key: s.key,
        date: s.date,
        start_time: s.start_time,
        status,
        instructor_reports: a.map((r) => ({ record_id: r.record_id, schedule_id: r.schedule_id, instructor_id: r.instructor_id, instructor_name: r.instructor_name, participants: r.participants })),
        center_reports: b.map((r) => ({ id: r.id, instructor_name: r.instructor_name, source: r.source })),
        decision: d ? d.decision : null,
        decision_note: d ? d.note : '',
        suggested_instructor_id: (a[0] && a[0].instructor_id) || byName.get(norm(b[0] && b[0].instructor_name)) || null,
        counted: status === 'match' || !!accepted,
        pay_instructor_id: status === 'match' ? a[0].instructor_id : accepted ? d.instructor_id : null,
      };
    });

  const mismatched = rows.filter((r) => r.status !== 'match');
  const summary = {
    instructor_count: instRows.length,
    center_count: ctrRows.length,
    slots: rows.length,
    matched: rows.length - mismatched.length,
    mismatched: mismatched.length,
    unresolved: mismatched.filter((r) => !r.decision).length,
    counted: rows.filter((r) => r.counted).length,
  };
  return { summary, rows };
}

/**
 * 8단계 정산. 확정 수업 횟수 × 확정 시점 단가 + 별도 조정 금액.
 * 확정되지 않은 센터는 합계에서 제외합니다.
 */
function buildSettlement(db, month) {
  const centers = db.prepare(`
    SELECT * FROM centers
     WHERE active = 1 OR id IN (SELECT center_id FROM confirmations WHERE month = ?)
     ORDER BY id`).all(month);
  const adjustments = db.prepare(`
    SELECT a.*, CASE a.target_type WHEN 'center' THEN c.name ELSE i.name END AS target_name
      FROM adjustments a
      LEFT JOIN centers c ON a.target_type = 'center' AND c.id = a.target_id
      LEFT JOIN instructors i ON a.target_type = 'instructor' AND i.id = a.target_id
     WHERE a.month = ? ORDER BY a.id`).all(month);
  const adjSum = (type, id) => adjustments.filter((a) => a.target_type === type && a.target_id === id).reduce((s, a) => s + a.amount, 0);
  const getConf = db.prepare('SELECT * FROM confirmations WHERE center_id = ? AND month = ?');

  const centerRows = centers.map((c) => {
    const conf = getConf.get(c.id, month);
    if (conf) {
      const base = conf.confirmed_count * conf.center_rate;
      const adjustment = adjSum('center', c.id);
      return {
        center_id: c.id, name: c.name, status: 'confirmed', count: conf.confirmed_count, rate: conf.center_rate,
        base, adjustment, total: base + adjustment, confirmed_at: conf.confirmed_at,
      };
    }
    const { summary } = reconcileCenter(db, c.id, month);
    return {
      center_id: c.id, name: c.name, status: 'pending', count: null, rate: c.rate, base: null,
      adjustment: adjSum('center', c.id), total: null,
      instructor_count: summary.instructor_count, center_count: summary.center_count, unresolved: summary.unresolved,
    };
  });

  const items = db.prepare(`
    SELECT ci.instructor_id, cf.center_id, ct.name AS center_name, COUNT(*) AS cnt, SUM(ci.instructor_rate) AS amount
      FROM confirmation_items ci
      JOIN confirmations cf ON cf.id = ci.confirmation_id
      JOIN centers ct ON ct.id = cf.center_id
     WHERE cf.month = ?
     GROUP BY ci.instructor_id, cf.center_id
     ORDER BY cf.center_id`).all(month);
  const instructorIds = new Set([
    ...items.map((r) => r.instructor_id),
    ...adjustments.filter((a) => a.target_type === 'instructor').map((a) => a.target_id),
  ]);
  const instructors = db.prepare('SELECT id, name, level, rate, active FROM instructors ORDER BY id').all()
    .filter((i) => instructorIds.has(i.id) || i.active)
    .map((i) => {
      const mine = items.filter((r) => r.instructor_id === i.id);
      const count = mine.reduce((s, r) => s + r.cnt, 0);
      const base = mine.reduce((s, r) => s + r.amount, 0);
      const adjustment = adjSum('instructor', i.id);
      return {
        instructor_id: i.id, name: i.name, level: i.level, count, base, adjustment, total: base + adjustment,
        by_center: mine.map((r) => ({ center_id: r.center_id, center_name: r.center_name, count: r.cnt, amount: r.amount })),
      };
    });

  const confirmedCenters = centerRows.filter((c) => c.status === 'confirmed');
  const billing = confirmedCenters.reduce((s, c) => s + c.total, 0);
  const payout = instructors.reduce((s, i) => s + i.total, 0);
  return {
    month,
    centers: centerRows,
    instructors,
    adjustments,
    totals: {
      confirmed_centers: confirmedCenters.length,
      total_centers: centerRows.length,
      confirmed_classes: confirmedCenters.reduce((s, c) => s + c.count, 0),
      billing,
      payout,
      margin: billing - payout,
    },
  };
}

module.exports = { reconcileCenter, buildSettlement };
