'use strict';

const pad = (n) => String(n).padStart(2, '0');

function fmt(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parse(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** 오늘 날짜(로컬). 시연용으로 TODAY=YYYY-MM-DD 환경 변수로 바꿀 수 있습니다. */
function localToday() {
  const env = process.env.TODAY;
  if (env && /^\d{4}-\d{2}-\d{2}$/.test(env)) return env;
  return fmt(new Date());
}

function addDays(s, n) {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return fmt(d);
}

function weekday(s) {
  return parse(s).getDay();
}

function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { from: `${month}-01`, to: `${month}-${pad(last)}` };
}

function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function daysBetween(from, to) {
  return Math.round((parse(to) - parse(from)) / 86400000);
}

module.exports = { pad, fmt, parse, localToday, addDays, weekday, monthRange, shiftMonth, daysBetween };
