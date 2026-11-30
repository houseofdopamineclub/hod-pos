'use strict';
const crypto = require('node:crypto');
const DAY = 86400000;
const GOOGLE_URL = 'https://g.page/r/CczYuUNkvmDgEBM/review';
const GUEST_TEMPLATE = 'hod_visit_review_v1';
const OWNER_TEMPLATE = 'hod_review_report_v1';
const GUEST_BODY = 'Hi {{1}}, thank you for visiting HOD — House of Dopamine on {{2}}.\n\nWe hope you got home safely. When you have a moment, please tell us how your evening was so we can make your next visit even better. Please share your honest feedback by leaving a review on Google.';
const OWNER_BODY = 'HOD — Review Follow-up Report\nEvent night: {{1}}\nGuest requests started: {{2}}\nReport generated: {{3}}\n\nNew Google reviews during the reporting period: {{4}}\n5-star: {{5}}\n4-star: {{6}}\n3-star: {{7}}\n2-star: {{8}}\n1-star: {{9}} reviews';
const hash = v => crypto.createHash('sha256').update(String(v)).digest('hex');
function phone(v) {
  let p = String(v || '').replace(/\D/g,'');
  if (p.length === 10) p = '91' + p;
  return /^[1-9]\d{7,14}$/.test(p) ? p : '';
}
function date(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) throw new Error('Invalid event night');
  const d = new Date(v+'T00:00:00Z');
  if (!Number.isFinite(+d) || d.toISOString().slice(0,10)!==v) throw new Error('Invalid event night');
  return v;
}
function istDate(now) { return new Date(now+19800000).toISOString().slice(0,10); }
function addDays(night,n) { return new Date(Date.parse(date(night)+'T00:00:00Z')+n*DAY).toISOString().slice(0,10); }
function visitEnd(night) { return Date.parse(addDays(night,1)+'T02:00:00+05:30'); }
function ownerDue(night) { return Date.parse(addDays(night,2)+'T12:00:00+05:30'); }
function pretty(night) { return new Date(date(night)+'T12:00:00+05:30').toLocaleDateString('en-IN',{day:'numeric',month:'long',timeZone:'Asia/Kolkata'}); }
function timestamp(v) { return typeof v?.toMillis === 'function' ? v.toMillis() : typeof v === 'number' ? v : Date.parse(v || '') || 0; }
function eligibility(row, suppression, now) {
  if (!phone(row.phone)) return 'Missing valid phone';
  if (!row.walletSent) return 'Wallet message not confirmed sent';
  if (!row.attended) return 'Attendance not confirmed';
  if (row.cancelled) return 'Cancelled or no-show';
  if (row.running) return 'Visit still running';
  if (row.consent === false) return 'No follow-up consent';
  if (suppression?.optOut) return 'Opted out';
  if (suppression?.reviewed) return 'Reviewed — guest confirmed';
  if (suppression?.lastAttemptAt && now - suppression.lastAttemptAt < 30*DAY) return '30-day cooldown';
  return '';
}
function summarize(rows) {
  const s = {attempted:0,sent:0,delivered:0,failed:0,pending:0,clicked:0,skipped:0};
  for (const r of rows) {
    if (r.status === 'skipped' || r.status === 'deferred') {s.skipped++;continue;}
    if (r.attemptedAt) s.attempted++;
    if (r.sentAt) s.sent++;
    if (r.deliveredAt) s.delivered++;
    else if (r.status === 'failed') s.failed++;
    else s.pending++;
    if (r.clickedAt) s.clicked++;
  }
  return s;
}
function countReviews(reviews,start,end) {
  const counts = {1:0,2:0,3:0,4:0,5:0,total:0};
  const stars = {ONE:1,TWO:2,THREE:3,FOUR:4,FIVE:5}, seen = new Set();
  for (const r of reviews) {
    const id = r.reviewId || r.name;
    const at = Date.parse(r.createTime), rating = stars[r.starRating];
    if (!id || seen.has(id) || !rating || !(at >= start && at < end)) continue;
    seen.add(id); counts[rating]++; counts.total++;
  }
  return counts;
}
function report(night,counts,now) {
  const params = [pretty(night),pretty(addDays(night,1))+', 2:00 AM',pretty(istDate(now))+', 12:00 noon',
    counts.total,counts[5],counts[4],counts[3],counts[2],counts[1]].map(String);
  return {params,text:OWNER_BODY.replace(/\{\{(\d+)\}\}/g,(_,i)=>params[Number(i)-1])};
}
module.exports={DAY,GOOGLE_URL,GUEST_TEMPLATE,OWNER_TEMPLATE,GUEST_BODY,OWNER_BODY,hash,phone,date,istDate,addDays,visitEnd,ownerDue,pretty,timestamp,eligibility,summarize,countReviews,report};
