'use strict';

// API 선정 문서의 "권장 테이블 구성"을 따릅니다. Phase 02에서 Supabase(PostgreSQL)로 옮길 수 있게 표준 SQL 위주로 작성했습니다.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS instructors (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT    NOT NULL,
  level          TEXT    NOT NULL DEFAULT '주니어',
  phone          TEXT    NOT NULL DEFAULT '',
  rate           INTEGER NOT NULL DEFAULT 0,          -- 강사 수업 단가(1회)
  available_time TEXT    NOT NULL DEFAULT '',         -- 수업 가능 시간(자유 입력)
  active         INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS centers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  manager    TEXT    NOT NULL DEFAULT '',
  phone      TEXT    NOT NULL DEFAULT '',
  biz_no     TEXT    NOT NULL DEFAULT '',
  rate       INTEGER NOT NULL DEFAULT 0,              -- 센터 청구 단가(1회)
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- 강사 담당 센터
CREATE TABLE IF NOT EXISTS instructor_centers (
  instructor_id INTEGER NOT NULL REFERENCES instructors(id) ON DELETE CASCADE,
  center_id     INTEGER NOT NULL REFERENCES centers(id) ON DELETE CASCADE,
  PRIMARY KEY (instructor_id, center_id)
);

CREATE TABLE IF NOT EXISTS holidays (
  date TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

-- 1단계 일정 배정 / 3단계 대타 배정
CREATE TABLE IF NOT EXISTS schedules (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  center_id              INTEGER NOT NULL REFERENCES centers(id),
  date                   TEXT    NOT NULL,
  start_time             TEXT    NOT NULL,
  end_time               TEXT    NOT NULL,
  instructor_id          INTEGER REFERENCES instructors(id),
  original_instructor_id INTEGER REFERENCES instructors(id),  -- 대타로 바뀌기 전 강사
  status                 TEXT    NOT NULL DEFAULT 'scheduled', -- scheduled | cancelled
  created_at             TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_schedules_date ON schedules(date);
CREATE INDEX IF NOT EXISTS idx_schedules_instructor ON schedules(instructor_id, date);

-- 2단계 휴무 신청
CREATE TABLE IF NOT EXISTS leave_requests (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id            INTEGER NOT NULL REFERENCES schedules(id),
  instructor_id          INTEGER NOT NULL REFERENCES instructors(id),
  kind                   TEXT    NOT NULL DEFAULT 'leave',     -- leave(휴무) | substitute(대타 제안)
  reason                 TEXT    NOT NULL DEFAULT '',
  proposed_substitute_id INTEGER REFERENCES instructors(id),
  status                 TEXT    NOT NULL DEFAULT 'pending',   -- pending | approved | rejected | cancelled
  substitute_id          INTEGER REFERENCES instructors(id),
  admin_note             TEXT    NOT NULL DEFAULT '',
  created_at             TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
  decided_at             TEXT
);

-- 4단계 수업 기록(강사 보고)
CREATE TABLE IF NOT EXISTS class_records (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id          INTEGER NOT NULL UNIQUE REFERENCES schedules(id),
  actual_instructor_id INTEGER NOT NULL REFERENCES instructors(id),
  participants         INTEGER NOT NULL DEFAULT 0,
  trial_count          INTEGER NOT NULL DEFAULT 0,
  trial_registered     INTEGER NOT NULL DEFAULT 0,
  new_members          INTEGER NOT NULL DEFAULT 0,
  re_registrations     INTEGER NOT NULL DEFAULT 0,
  facility_note        TEXT    NOT NULL DEFAULT '',
  note                 TEXT    NOT NULL DEFAULT '',
  recorded_by          INTEGER REFERENCES instructors(id),   -- NULL이면 본사가 대신 기록
  created_at           TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at           TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- 5단계 센터 제출(정산 확인서) - 1차 개발에서는 본사가 등록
CREATE TABLE IF NOT EXISTS center_reports (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  center_id       INTEGER NOT NULL REFERENCES centers(id),
  date            TEXT    NOT NULL,
  start_time      TEXT    NOT NULL,
  instructor_name TEXT    NOT NULL DEFAULT '',
  source          TEXT    NOT NULL DEFAULT 'manual',  -- manual | import | seed
  created_at      TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_center_reports ON center_reports(center_id, date);

-- 6단계 자동 대조 결과 중 관리자가 판단한 수업
CREATE TABLE IF NOT EXISTS recon_decisions (
  center_id     INTEGER NOT NULL REFERENCES centers(id),
  month         TEXT    NOT NULL,
  slot_key      TEXT    NOT NULL,                 -- 'YYYY-MM-DD HH:MM'
  decision      TEXT    NOT NULL,                 -- accept(수업 인정) | reject(제외)
  instructor_id INTEGER REFERENCES instructors(id),
  note          TEXT    NOT NULL DEFAULT '',
  decided_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (center_id, month, slot_key)
);

-- 7단계 확정 (확정 시점의 단가를 함께 저장)
CREATE TABLE IF NOT EXISTS confirmations (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  center_id       INTEGER NOT NULL REFERENCES centers(id),
  month           TEXT    NOT NULL,
  confirmed_count INTEGER NOT NULL,
  center_rate     INTEGER NOT NULL,
  confirmed_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE (center_id, month)
);

CREATE TABLE IF NOT EXISTS confirmation_items (
  confirmation_id INTEGER NOT NULL REFERENCES confirmations(id) ON DELETE CASCADE,
  date            TEXT    NOT NULL,
  start_time      TEXT    NOT NULL,
  instructor_id   INTEGER NOT NULL REFERENCES instructors(id),
  instructor_rate INTEGER NOT NULL
);

-- 8단계 정산의 별도 조정 금액
CREATE TABLE IF NOT EXISTS adjustments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  month       TEXT    NOT NULL,
  target_type TEXT    NOT NULL,                   -- center | instructor
  target_id   INTEGER NOT NULL,
  amount      INTEGER NOT NULL,
  reason      TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
`;

module.exports = { SCHEMA };
