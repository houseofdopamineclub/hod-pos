'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { previousMonth, monthNights, monthReport } = require('./monthly-core');
const sample = (night, at) => ({
  night, venue: {
    _schema: 16, _computedAt: at, entryCollected: 10, redeemed: 20,
    notRedeemed: 5, coverChargesAtDoor: 25, guests: 2,
    aggByPlatform: Object.fromEntries(['swiggy', 'zomato', 'eazydiner']
      .map(key => [key, { gross: 10, net: 8, disc: 2 }])),
  }, gst: { _schema: 20, _at: at, invoiceCount: 1, subtotal: 100, discount: 10, total: 110 },
});
test('IST rollover, leap month, 30/31-day months', () => {
  assert.equal(previousMonth(Date.parse('2026-09-30T23:00:00Z')), '2026-09');
  assert.equal(previousMonth(Date.parse('2026-09-30T18:29:59Z')), '2026-08');
  assert.equal(monthNights('2024-02').length, 29);
  assert.equal(monthNights('2026-02').length, 28);
  assert.equal(monthNights('2026-09').at(-1), '2026-09-30');
  assert.equal(monthNights('2026-12').length, 31);
});
test('no fabricated zero totals when month incomplete, duplicate or invalid', () => {
  const now = Date.parse('2026-10-01T07:00:00+05:30');
  const one = sample('2026-09-30', new Date(now - 60000).toISOString());
  const report = monthReport({ month: '2026-09', snapshots: [one], now });
  assert.equal(report.status, 'NOT_READY');
  assert.equal(report.missing.length, 29);
  assert.match(report.text, /Not available/);
  assert.throws(() => monthReport({ month: '2026-09', snapshots: [one, one], now }), /invalid_month_snapshots/);
});
test('sums each validated operational night exactly once using same daily projection', () => {
  const now = Date.parse('2026-10-01T07:00:00+05:30');
  const snapshots = monthNights('2026-09').map(night =>
    sample(night, new Date(Date.parse(`${night}T13:00:00+05:30`)).toISOString()));
  const report = monthReport({ month: '2026-09', snapshots, now });
  assert.equal(report.status, 'STALE');
  assert.equal(report.params[2], 'Rs 3,300.00'); // gross
  assert.equal(report.params[3], 'Rs 2,700.00'); // net
  assert.equal(report.params[4], 'Rs 3,150.00'); // net + entry + not redeemed
  assert.equal(report.params[5], 'Rs 180.00'); // total discount
  assert.equal(report.params[9], 'Rs 750.00'); // door covers
  assert.equal(report.params[10], 'Rs 300.00'); // entry only
  assert.equal(report.params[11], 'Rs 600.00'); // redeemed
  assert.equal(report.params[12], 'Rs 150.00'); // not redeemed
  assert.equal(report.params[13], '60');
  snapshots[2].venue._schema = 0;
  assert.equal(monthReport({ month: '2026-09', snapshots, now }).status, 'NOT_READY');
});
test('monthly per-recipient claim never replays a run, even with an uncertain send', async () => {
  const now = Date.parse('2026-10-01T07:00:00+05:30');
  const rows = new Map();
  rows.set('private_config/owner_daily_whatsapp', { enabled: true, recipients: [
    { phone: '+919000000001', consent: true }, { phone: '+919000000002', consent: true },
  ] });
  rows.set('private_config/owner_monthly_whatsapp', {
    enabled: true, templateName: 'hod_owner_monthly_sales_v1', templateLanguage: 'en',
    templateConfirmed: true, revision: 1, recipients: [
      { phone: '+919000000001', consent: true }, { phone: '+919000000002', consent: true },
    ],
  });
  for (const night of monthNights('2026-09')) {
    const row = sample(night, new Date(Date.parse(`${night}T13:00:00+05:30`)).toISOString());
    rows.set(`daily_summaries/${night}`, row.venue);
    rows.set(`gst_night_summaries/${night}`, row.gst);
  }
  const snap = path => ({ exists: rows.has(path), data: () => structuredClone(rows.get(path)) });
  let serial = Promise.resolve();
  const db = { doc(path) { return {
    path, get: async () => snap(path),
    set: async (value, options) => {
      rows.set(path, options && options.merge ? { ...rows.get(path), ...structuredClone(value) } : structuredClone(value));
    },
  }; }, runTransaction(fn) {
    const next = serial.then(async () => {
      const writes = [];
      const result = await fn({ get: ref => snap(ref.path), set: (...args) => writes.push(args) });
      for (const [ref, value, options] of writes) {
        rows.set(ref.path, options && options.merge ? { ...rows.get(ref.path), ...structuredClone(value) } : structuredClone(value));
      }
      return result;
    });
    serial = next.catch(() => {});
    return next;
  } };
  const chain = { region() { return this; }, runWith() { return this; },
    pubsub: { schedule() { return chain; } }, timeZone() { return this; },
    retryConfig() { return this; }, onRun(fn) { return fn; },
    https: { onRequest(fn) { return fn; } },
  };
  const sandbox = { module: { exports: {} }, exports: {}, require(name) {
    if (name === 'firebase-functions') return chain;
    if (name === 'firebase-admin') return { firestore: () => db };
    if (name === 'crypto') return require('node:crypto');
    if (name === './report-core') return require('./report-core');
    if (name === './monthly-core') return require('./monthly-core');
    if (name === './handler') return { sendTemplate() { throw Error('no real send'); }, __test: { isBoss() { return false; } } };
    throw Error(name);
  }, Date, Map, Set };
  vm.runInNewContext(fs.readFileSync(require.resolve('./monthly-handler'), 'utf8'), sandbox);
  const { runMonthly } = sandbox.module.exports;
  const sends = [];
  const send = async settings => {
    sends.push(settings.recipient);
    return sends.length === 1 ? { status: 'unknown' } : { status: 'accepted' };
  };
  const result = await runMonthly({ db, now, scheduledAt: now, send });
  assert.equal(result.status, 'unknown');
  assert.equal(sends.length, 2);
  assert.equal((await runMonthly({ db, now, scheduledAt: now, send })).status, 'skipped');
  assert.equal(sends.length, 2);
  assert.equal(rows.get('owner_monthly_whatsapp_runs/2026-09').reportStatus, 'STALE');
});