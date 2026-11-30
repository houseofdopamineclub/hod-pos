'use strict';

const daily = require('./report-core');
const MONTHLY_TEMPLATE_NAME = 'hod_owner_monthly_sales_v1';
const MONTHLY_TEMPLATE_BODY = daily.TEMPLATE_BODY
  .replace('HOD MORNING SALES REPORT', 'HOD MONTH-END SALES REPORT')
  .replace('Event: {{2}}', 'Period: {{2}}');
const MONTHLY_SAMPLE_PARAMS = [
  'September 2026', '1–30 September 2026 (operational nights)',
  'Rs 3,37,250.00', 'Rs 3,08,033.00', 'Rs 3,17,683.00',
  'Rs 94,965.00', 'Rs 51,548.00', 'Rs 43,011.00', 'Rs 406.00',
  'Rs 1,24,300.00', 'Rs 0.00', 'Rs 1,14,650.00', 'Rs 9,650.00',
  '381', 'STALE — not a final closing report', '1 Oct 2026, 7:00 am IST',
];

function previousMonth(now) {
  const local = new Date(now + 330 * 60000);
  const first = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1));
  return first.toISOString().slice(0, 7);
}
function monthNights(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('invalid_month');
  const [year, index] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year, index, 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}
function monthReport({ month, snapshots, now }) {
  const nights = monthNights(month);
  const found = new Map();
  for (const item of snapshots) {
    if (!item || !nights.includes(item.night) || found.has(item.night)) throw new Error('invalid_month_snapshots');
    found.set(item.night, item);
  }
  const missing = nights.filter(night => !found.has(night));
  const numbers = Array(12).fill(0);
  let oldest = now, invalid = [];
  for (const night of nights) {
    const item = found.get(night);
    if (!item) continue;
    // Daily's 24h freshness limit is intended for a single morning. Validate
    // historical snapshots at their own capture time, then separately label
    // age and provisional status of the resulting full-month projection.
    const venueAt = daily.millis(item.venue && (item.venue._computedAt || item.venue._at));
    const gstAt = daily.millis(item.gst && (item.gst._at || item.gst._computedAt));
    const at = Math.min(venueAt, gstAt);
    const report = daily.buildReport({
      night, venue: item.venue, gst: item.gst, eventNames: [],
      now: Number.isFinite(at) ? at : now,
    });
    if (report.status === 'NOT_READY' || !Number.isFinite(at)) { invalid.push(night); continue; }
    oldest = Math.min(oldest, at);
    for (let i = 0; i < 11; i++) {
      const amount = Number(report.params[i + 2].replace(/[^0-9.-]/g, ''));
      if (!Number.isFinite(amount)) throw new Error('invalid_month_figures');
      numbers[i] += amount;
    }
    numbers[11] += Number(report.params[13]);
  }
  const date = new Date(month + '-01T12:00:00+05:30');
  const label = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(date);
  const period = `1–${nights.length} ${label} (operational nights)`;
  const complete = !missing.length && !invalid.length;
  const status = !complete ? 'NOT_READY' : 'STALE';
  const amount = value => 'Rs ' + value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sourceTime = complete ? new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(oldest)) + ' IST' : 'Not available';
  const params = [label, period,
    ...(complete ? numbers.map((value, i) => i === 11 ? String(value) : amount(value)) : Array(12).fill('Not available')),
    complete ? 'STALE — not a final closing report' : `NOT_READY — ${missing.length} missing, ${invalid.length} invalid nights; no monthly totals`,
    sourceTime];
  const text = daily.formatTemplate(MONTHLY_TEMPLATE_BODY, params);
  return { month, status, missing, invalid, params, text, sourceUpdatedAt: complete ? new Date(oldest).toISOString() : null };
}
module.exports = { previousMonth, monthNights, monthReport, MONTHLY_TEMPLATE_NAME, MONTHLY_TEMPLATE_BODY, MONTHLY_SAMPLE_PARAMS };