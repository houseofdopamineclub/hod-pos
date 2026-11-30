'use strict';

const VERSION = 1;
const TEMPLATE = 'hod_owner_target_report_v1';
// One variable per fixed line: no dynamic paragraph/newline parameters.
const BODY = `HOD DAILY TARGET REPORT
{{1}}

SALES
{{2}}
{{3}}

BELOW TARGET / STATUS
Total door collections: {{4}}
Guests checked in: {{5}}
Zomato: {{6}}
Swiggy: {{7}}
EazyDiner: {{8}}
In-house dining: {{9}}

MONTH TO DATE
{{10}}
{{11}}

{{12}}
Door and sales gaps overlap - do not add them.
View live targets: https://pos.hodclub.in/admin?tab=targets`;

const METRICS = [
  ['sales', 'Total sales', 'money'], ['door', 'Total door collections', 'money'],
  ['covers', 'Initial door covers', 'money'], ['entry', 'Entry-only collections', 'money'],
  ['guests', 'Guests checked in', 'count'],
  ['zomato', 'Zomato', 'money'], ['swiggy', 'Swiggy', 'money'], ['eazydiner', 'EazyDiner', 'money'],
  ['dining', 'In-house dining', 'money'], ['food', 'Food', 'money'],
  ['liquor', 'Liquor', 'money'], ['nab', 'NAB', 'money'], ['smoke', 'Smoke', 'money'],
];
const DAY = 86400000;
const validNight = n => typeof n === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(n)
  && Number.isFinite(Date.parse(n)) && new Date(n + 'T00:00:00Z').toISOString().slice(0, 10) === n;
const validMonth = m => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const shift = (n, days) => new Date(Date.parse(n + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);
const weekday = n => new Date(n + 'T00:00:00Z').getUTCDay();
const nightAt = now => new Date(now + (5.5 - 7) * 3600000).toISOString().slice(0, 10);
const settledAt = n => Date.parse(n + 'T12:00:00+05:30') + 2 * DAY;
const slotAt = (n, now) => Math.floor((now - Date.parse(n + 'T12:00:00+05:30')) / 900000);
function days(month) {
  if (!validMonth(month)) throw new Error('invalid_month');
  const result = [];
  for (let n = month + '-01'; n.startsWith(month); n = shift(n, 1)) result.push(n);
  return result;
}
function metrics(row, metric) {
  if (!row || row.version !== VERSION || !row.values) return null;
  return { ...row.values, sales: row.values[metric === 'net' ? 'net' : 'ownerTotal'] ?? null };
}
const integer = n => Number.isSafeInteger(n) && Math.abs(n) <= 1e13;
function validateValues(values) {
  const keys = [...METRICS.map(m => m[0]).filter(k => k !== 'sales'), 'net', 'ownerTotal', 'running'];
  if (!values || keys.some(k => !(values[k] === null || integer(values[k])))) throw new Error('invalid_values');
  if (values.net === null || values.ownerTotal === null) throw new Error('missing_sales');
  if (values.guests !== null && values.guests < 0) throw new Error('invalid_guests');
  // Missing historical door detail must neither turn into zero nor hide
  // independently verified sales. A partial collection breakdown stays null.
  if (values.covers === null || values.entry === null) {
    if (values.door !== null) throw new Error('door_does_not_reconcile');
  } else if (values.door !== values.covers + values.entry) throw new Error('door_does_not_reconcile');
  return Object.fromEntries(keys.map(k => [k, values[k]]));
}
function sum(rows, key) {
  return rows.some(row => !row || !integer(row[key])) ? null : rows.reduce((s, row) => s + row[key], 0);
}
// Largest remainder in integer units: no lost paise or fractional guests.
function allocate(total, weights) {
  if (!Number.isSafeInteger(total) || total < 0 || weights.some(w => !Number.isFinite(w) || w < 0)) throw new Error('invalid_allocation');
  const denominator = weights.reduce((s, n) => s + n, 0);
  if (!denominator) return total === 0 ? weights.map(() => 0) : null;
  const raw = weights.map(w => total * w / denominator);
  const result = raw.map(Math.floor);
  let remainder = total - result.reduce((s, n) => s + n, 0);
  const order = raw.map((n, i) => ({ i, rest: n - result[i] })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (let i = 0; i < remainder; i++) result[order[i % order.length].i]++;
  return result;
}
function preparePlan({ month, historyStart, metric, rows, now }) {
  if (!validMonth(month) || !validMonth(historyStart) || historyStart >= month || !['net', 'owner_total'].includes(metric)) throw new Error('invalid_history_range');
  const required = [];
  for (let n = historyStart + '-01'; n < month + '-01'; n = shift(n, 1)) {
    required.push(n);
    if (required.length > 3660) throw new Error('history_range_too_large');
  }
  const map = new Map(rows.map(r => [r.night, r]));
  const missing = required.filter(n => {
    const r = map.get(n);
    return !r || r.version !== VERSION || r.final !== true || now < settledAt(n)
      || r.capturedAt < settledAt(n) || !integer(metrics(r, metric)?.sales);
  });
  // September (the owner's starting benchmark month) must be complete.
  // A later month awaiting verified history must not erase a valid earlier
  // benchmark or be counted as zero. It becomes eligible only when complete.
  if (missing.some(n => n.startsWith(historyStart))) return { plan: null, missing };
  const months = [...new Set(required.map(n => n.slice(0, 7)))];
  const pendingMonths = months.filter(m => missing.some(n => n.startsWith(m)));
  let winner;
  for (const candidate of months) {
    if (pendingMonths.includes(candidate)) continue;
    const source = days(candidate).map(n => metrics(map.get(n), metric));
    const total = sum(source, 'sales');
    if (total > 0 && (!winner || total > winner.total)) winner = { month: candidate, total, source };
  }
  if (!winner) throw new Error('no_positive_complete_benchmark');
  const dates = days(month), sourceDates = days(winner.month);
  const daily = Object.fromEntries(dates.map(n => [n, {}]));
  const totals = {};
  for (const [key] of METRICS) {
    const total = sum(winner.source, key);
    const averages = Array.from({ length: 7 }, (_, day) => {
      const selected = winner.source.filter((_, i) => weekday(sourceDates[i]) === day);
      const value = sum(selected, key);
      return value === null ? null : value / selected.length;
    });
    const values = total === null || total < 0 || averages.some(n => n === null || n < 0)
      ? null : allocate(total, dates.map(n => averages[weekday(n)]));
    totals[key] = values ? total : null;
    dates.forEach((n, i) => { daily[n][key] = values ? values[i] : null; });
  }
  return { plan: { version: VERSION, month, historyStart, metric, benchmarkMonth: winner.month,
    total: winner.total, totals, daily, pendingMonths,
    recoveredHistory: sourceDates.some(n => !!map.get(n)?.historyDetails),
    lockedAt: new Date(now).toISOString() }, missing };
}
function comparison(actual, target) {
  if (!integer(actual) || !integer(target)) return { gap: null, percentage: null };
  return { gap: actual - target, percentage: target > 0 ? (actual - target) / target * 100 : null };
}
function pace(expectedTarget, key, historical) {
  if (!integer(expectedTarget)) return { expected: null, paceSamples: 0 };
  const ratios = historical.flatMap(({ sample, final }) => {
    const a = sample?.[key], b = final?.[key];
    return integer(a) && integer(b) && a >= 0 && b > 0 && a <= b ? [a / b] : [];
  });
  return { expected: ratios.length >= 3 ? Math.round(expectedTarget * ratios.reduce((a, b) => a + b, 0) / ratios.length) : null, paceSamples: ratios.length };
}
const money = value => 'Rs ' + (value / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const amount = (n, unit) => unit === 'count' ? String(n) : money(n);
function gapLine(actual, target, unit) {
  if (!integer(actual) || !integer(target)) return 'Unavailable';
  const { gap, percentage } = comparison(actual, target);
  if (!gap) return 'Target achieved';
  return amount(Math.abs(gap), unit) + (gap < 0 ? ' short' : ' above target')
    + (percentage === null ? ' (no positive baseline)' : ` (${Math.abs(percentage).toFixed(1)}%)`);
}
function reportParams(view) {
  const byKey = Object.fromEntries(view.metrics.map(r => [r.key, r]));
  const sales = byKey.sales;
  const unavailable = !sales || !integer(sales.actual) || !integer(sales.target);
  return [
    new Date(view.night + 'T12:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }),
    unavailable ? 'Target / actual: Unavailable' : `Target: ${money(sales.target)} | Actual: ${money(sales.actual)}`,
    unavailable ? 'Achievement unavailable' : `${sales.target > 0 ? (sales.actual / sales.target * 100).toFixed(1) + '% achieved | ' : ''}${gapLine(sales.actual, sales.target, 'money')}`,
    ...['door', 'guests', 'zomato', 'swiggy', 'eazydiner', 'dining'].map(key => gapLine(byKey[key]?.actual, byKey[key]?.target, key === 'guests' ? 'count' : 'money')),
    gapLine(view.month.actual, view.month.targetToDate, 'money'),
    view.month.remaining === null ? 'Monthly remaining: Unavailable' : `${money(view.month.remaining)} more needed this month`,
    `${view.status} | Updated ${view.sourceAt ? new Date(view.sourceAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST' : 'Unavailable'}`,
  ];
}
const render = params => BODY.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1]);
module.exports = { VERSION, TEMPLATE, BODY, METRICS, DAY, validNight, validMonth, shift, weekday, nightAt,
  days, settledAt, slotAt, metrics, validateValues, sum, allocate, preparePlan, comparison, pace, reportParams, render };
