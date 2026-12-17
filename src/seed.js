'use strict';

const { localToday, shiftMonth, monthRange, addDays, weekday } = require('./dates');

// 날짜가 고정된 공휴일은 해마다 넣고, 2026~2027년의 설·추석·부처님오신날·대체공휴일은 기본값으로 넣습니다.
// 그 밖의 해는 공휴일 화면의 "공휴일 API 동기화"(서버판)나 직접 추가로 보완합니다.
const FIXED_HOLIDAYS = [
  ['01-01', '신정'], ['03-01', '삼일절'], ['05-05', '어린이날'], ['06-06', '현충일'],
  ['08-15', '광복절'], ['10-03', '개천절'], ['10-09', '한글날'], ['12-25', '기독탄신일'],
];
const KNOWN_HOLIDAYS = [
  ['2026-02-16', '설날 연휴'], ['2026-02-17', '설날'], ['2026-02-18', '설날 연휴'], ['2026-03-02', '대체공휴일(삼일절)'],
  ['2026-05-24', '부처님오신날'], ['2026-05-25', '대체공휴일(부처님오신날)'], ['2026-06-03', '전국동시지방선거'],
  ['2026-08-17', '대체공휴일(광복절)'], ['2026-09-24', '추석 연휴'], ['2026-09-25', '추석'], ['2026-09-26', '추석 연휴'],
  ['2026-10-05', '대체공휴일(개천절)'],
  ['2027-02-06', '설날 연휴'], ['2027-02-07', '설날'], ['2027-02-08', '설날 연휴'], ['2027-02-09', '대체공휴일(설날)'],
  ['2027-05-13', '부처님오신날'], ['2027-08-16', '대체공휴일(광복절)'], ['2027-09-14', '추석 연휴'], ['2027-09-15', '추석'],
  ['2027-09-16', '추석 연휴'], ['2027-10-04', '대체공휴일(개천절)'], ['2027-10-11', '대체공휴일(한글날)'],
  ['2027-12-27', '대체공휴일(기독탄신일)'],
];

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 시연용 가상(DEMO) 데이터. 지난달은 수업 기록과 센터 보고가 모두 있고(B 센터만 차이),
 * 이번 달은 어제까지 수업 기록이 있고 휴무·대타 신청이 진행 중인 상태로 만듭니다.
 * 강사명·센터명·단가·인원은 모두 가상입니다.
 */
function seed(db, today = localToday()) {
  if (db.prepare('SELECT COUNT(*) AS n FROM instructors').get().n > 0) return false;

  const rand = mulberry32(20261215);
  const ri = (min, max) => min + Math.floor(rand() * (max - min + 1));
  const cur = today.slice(0, 7);
  const prev = shiftMonth(cur, -1);

  db.exec('BEGIN');
  try {
    const insH = db.prepare('INSERT OR IGNORE INTO holidays (date, name) VALUES (?, ?)');
    const y0 = Number(prev.slice(0, 4));
    for (let y = y0; y <= y0 + 2; y++) {
      for (const [md, name] of FIXED_HOLIDAYS) insH.run(`${y}-${md}`, name);
    }
    for (const [date, name] of KNOWN_HOLIDAYS) insH.run(date, name);
    const holidays = new Set(db.prepare('SELECT date FROM holidays').all().map((r) => r.date));

    const insC = db.prepare('INSERT INTO centers (name, manager, phone, biz_no, rate) VALUES (?, ?, ?, ?, ?)');
    const [A, B, C] = [
      ['A 센터', 'A센터 담당자', '010-0000-0001', '000-00-00001', 40000],
      ['B 센터', 'B센터 담당자', '010-0000-0002', '000-00-00002', 40000],
      ['C 센터', 'C센터 담당자', '010-0000-0003', '000-00-00003', 40000],
    ].map((c) => Number(insC.run(...c).lastInsertRowid));

    const insI = db.prepare('INSERT INTO instructors (name, level, phone, rate, available_time) VALUES (?, ?, ?, ?, ?)');
    const [KIM, LEE, PARK, CHOI, JUNG] = [
      ['김서연', '마스터', '010-0000-1001', 35000, '평일 오전, 토요일'],
      ['이준호', '시니어', '010-0000-1002', 32000, '평일 저녁'],
      ['박지민', '시니어', '010-0000-1003', 32000, '평일 저녁'],
      ['최유나', '주니어', '010-0000-1004', 30000, '평일 저녁, 토요일 오전'],
      ['정다은', '주니어', '010-0000-1005', 30000, '평일 오전, 토요일 오전'],
    ].map((r) => Number(insI.run(...r).lastInsertRowid));
    const names = new Map(db.prepare('SELECT id, name FROM instructors').all().map((r) => [r.id, r.name]));

    // [센터, 요일(0=일), 시작, 종료, 강사]
    const timetable = [
      [A, [1, 3, 5], '07:00', '07:50', KIM], [A, [2, 4], '19:30', '20:20', LEE], [A, [6], '10:00', '10:50', CHOI],
      [B, [1, 3], '20:00', '20:50', PARK], [B, [2, 4], '07:00', '07:50', JUNG], [B, [5], '19:00', '19:50', LEE], [B, [6], '11:00', '11:50', KIM],
      [C, [1, 3, 5], '19:00', '19:50', CHOI], [C, [2, 4], '10:00', '10:50', KIM], [C, [6], '09:00', '09:50', JUNG],
    ];

    const insIC = db.prepare('INSERT OR IGNORE INTO instructor_centers (instructor_id, center_id) VALUES (?, ?)');
    for (const [center, , , , inst] of timetable) insIC.run(inst, center);
    insIC.run(PARK, A); // 대타용 담당 센터

    const insS = db.prepare('INSERT INTO schedules (center_id, date, start_time, end_time, instructor_id) VALUES (?, ?, ?, ?, ?)');
    const created = [];
    for (const month of [prev, cur]) {
      const { from, to } = monthRange(month);
      for (let d = from; d <= to; d = addDays(d, 1)) {
        if (holidays.has(d)) continue;
        const wd = weekday(d);
        for (const [center, days, s, e, inst] of timetable) {
          if (!days.includes(wd)) continue;
          const id = Number(insS.run(center, d, s, e, inst).lastInsertRowid);
          created.push({ id, center, date: d, start: s, end: e, instructor: inst, month });
        }
      }
    }

    // 강사 수업 기록: 어제까지. 이번 달 C 센터의 가장 최근 수업 1건은 기록 누락으로 둡니다.
    const insR = db.prepare(`INSERT INTO class_records
      (schedule_id, actual_instructor_id, participants, trial_count, trial_registered, new_members, re_registrations, facility_note, note, recorded_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const past = created.filter((c) => c.date < today);
    const skip = [...past].reverse().find((c) => c.month === cur && c.center === C);
    for (const c of past) {
      if (skip && c.id === skip.id) continue;
      const trial = ri(0, 3);
      insR.run(c.id, c.instructor, ri(8, 20), trial, Math.min(trial, ri(0, 2)), ri(0, 2), ri(0, 2),
        rand() < 0.06 ? '바이크 1대 페달 소음' : '', '', c.instructor);
    }

    // 지난달 센터 보고(정산 확인서). B 센터만 2건 누락 + 1건 강사명 불일치.
    const insCR = db.prepare('INSERT INTO center_reports (center_id, date, start_time, instructor_name, source) VALUES (?, ?, ?, ?, ?)');
    const prevB = created.filter((c) => c.month === prev && c.center === B);
    const drop = new Set([prevB[3]?.id, prevB[10]?.id]);
    const swap = prevB[6];
    for (const c of created.filter((x) => x.month === prev)) {
      if (drop.has(c.id)) continue;
      let name = names.get(c.instructor);
      if (swap && c.id === swap.id) name = names.get(c.instructor === KIM ? LEE : KIM);
      insCR.run(c.center, c.date, c.start, name, 'seed');
    }

    // 이번 달 휴무·대타 신청
    const future = created.filter((c) => c.date > today).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    const used = new Set();
    const pick = (inst) => {
      const s = future.find((c) => c.instructor === inst && !used.has(c.id));
      if (s) used.add(s.id);
      return s;
    };
    const insL = db.prepare(`INSERT INTO leave_requests
      (schedule_id, instructor_id, kind, reason, proposed_substitute_id, status, substitute_id, decided_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const setInst = db.prepare('UPDATE schedules SET instructor_id = ?, original_instructor_id = ? WHERE id = ?');
    const decided = `${today} 09:00:00`;

    const s1 = pick(LEE); // 승인 + 대타 배정 완료
    if (s1) { insL.run(s1.id, LEE, 'leave', '개인 사정', null, 'approved', PARK, decided); setInst.run(PARK, LEE, s1.id); }
    const s2 = pick(JUNG); // 승인했지만 대타 미배정
    if (s2) { insL.run(s2.id, JUNG, 'leave', '병원 진료', null, 'approved', null, decided); setInst.run(null, JUNG, s2.id); }
    const s3 = pick(CHOI); // 승인 대기(휴무)
    if (s3) insL.run(s3.id, CHOI, 'leave', '가족 행사', null, 'pending', null, null);
    const s4 = pick(KIM); // 승인 대기(대타 제안)
    if (s4) insL.run(s4.id, KIM, 'substitute', '외부 교육 일정, 박지민 강사와 협의 완료', PARK, 'pending', null, null);

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return true;
}

module.exports = { seed };
