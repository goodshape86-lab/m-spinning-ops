'use strict';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const bad = (m) => new HttpError(400, m);
const blank = (val) => val === undefined || val === null || String(val).trim() === '';

const v = {
  str(val, label, { max = 100, required = true } = {}) {
    if (val === undefined || val === null) val = '';
    if (typeof val !== 'string' && typeof val !== 'number') throw bad(`${label} 값이 올바르지 않습니다.`);
    const s = String(val).trim();
    if (required && !s) throw bad(`${label}을(를) 입력하세요.`);
    if (s.length > max) throw bad(`${label}은(는) ${max}자 이하로 입력하세요.`);
    return s;
  },

  /** 정수만 허용합니다. 빈 값, 소수, 문자, 범위 밖 값은 오류입니다. */
  int(val, label, min = 0, max = 999) {
    if (typeof val !== 'number' && typeof val !== 'string') throw bad(`${label}을(를) 입력하세요.`);
    const s = String(val).trim();
    if (s === '') throw bad(`${label}을(를) 입력하세요.`);
    if (!/^-?\d+$/.test(s)) throw bad(`${label}은(는) 정수로 입력하세요.`);
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n < min || n > max) {
      throw bad(`${label}은(는) ${min.toLocaleString('ko-KR')} 이상 ${max.toLocaleString('ko-KR')} 이하로 입력하세요.`);
    }
    return n;
  },

  id(val, label) {
    return v.int(val, label, 1, Number.MAX_SAFE_INTEGER);
  },

  optId(val, label) {
    return blank(val) ? null : v.id(val, label);
  },

  date(val, label = '날짜') {
    const s = typeof val === 'string' ? val.trim() : '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) throw bad(`${label}은(는) YYYY-MM-DD 형식으로 입력하세요.`);
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
      throw bad(`${label}이(가) 올바른 날짜가 아닙니다.`);
    }
    return s;
  },

  time(val, label = '시간') {
    const s = typeof val === 'string' ? val.trim() : '';
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw bad(`${label}은(는) HH:MM 형식으로 입력하세요.`);
    return s;
  },

  month(val, label = '월') {
    const s = typeof val === 'string' ? val.trim() : '';
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw bad(`${label}은(는) YYYY-MM 형식으로 입력하세요.`);
    return s;
  },

  oneOf(val, label, options) {
    if (!options.includes(val)) throw bad(`${label} 값이 올바르지 않습니다.`);
    return val;
  },
};

module.exports = { HttpError, v, blank };
