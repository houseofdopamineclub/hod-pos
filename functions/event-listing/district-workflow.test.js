'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { store } = require('./district-store');
const { publicState, clock, handle } = require('./district-service');
const { verify } = require('./district-prepare');
const p = require('./platforms/district-publisher');
test('month reconciliation reads older journals outside latest batch and preserves failures', async () => {
  const oldPassword = process.env.LISTING_PASSWORD, oldClient = p.makeClient;
  process.env.LISTING_PASSWORD = 'unit-test-only';
  try {
    const db = database();
    await store(db, () => 100).save({ publisher: { verified: true, until: 1000, session: {} } });
    const journals = [
      { eventId: 'older', date: '2026-11-19', districtId: 'a'.repeat(24) },
      { eventId: 'unreachable', date: '2026-11-20', districtId: 'b'.repeat(24) },
    ];
    const query = { where: () => query, limit: () => query, get: async () => ({
      docs: journals.map(r => ({ id: r.eventId, data: () => r })),
    }) };
    db.collection = () => query;
    const calls = [];
    p.makeClient = () => ({ getEvent: async id => {
      calls.push(id);
      if (id.startsWith('b')) throw new Error('network');
      return { state: 'review' };
    } });
    const result = await require('./district-service').reconcile({ db, month: '2026-11', now: 100 });
    assert.deepEqual(result, { checked: 1, failed: 1 });
    assert.equal(calls.length, 2);
    assert.equal(db.rows.get('private_event_listings/2026-11-19_older').platforms.district.state, 'review');
    assert.equal(db.rows.has('private_event_listings/2026-11-20_unreachable'), false);
    calls.length = 0;
    await require('./district-service').reconcile({ db, month: '2026-11', eventId: 'older', date: '2026-11-19', now: 100 });
    assert.deepEqual(calls, ['a'.repeat(24)]);
  } finally {
    p.makeClient = oldClient;
    if (oldPassword === undefined) delete process.env.LISTING_PASSWORD;
    else process.env.LISTING_PASSWORD = oldPassword;
  }
});
test('partner login selects OAuth SDK without forwarding account-only cookies', async () => {
  const session = { cookies: [{ name: 'zrt_private', value: 'account-only', domain: 'accounts.zomato.com', hostOnly: true, path: '/' }] };
  const c = require('./district-partner').client(session, async (url, options) => {
    assert.equal(url, 'https://www.zomato.com/restaurant-onboard-diy/check-auth');
    assert.match(options.headers.Cookie, /cid=2c4e3ed9/);
    assert.doesNotMatch(options.headers.Cookie, /account-only/);
    return new Response(JSON.stringify({ loggedIn: true }), { status: 200 });
  });
  assert.equal(await c.checkLogin(), true);
});
function database() {
  const rows = new Map();
  const doc = path => ({
    path, get: async () => ({ exists: rows.has(path), data: () => rows.get(path) }),
    set: async (v, opts) => rows.set(path, opts?.merge ? { ...rows.get(path), ...v } : v),
  });
  return { rows, doc, runTransaction: async fn => fn({
    get: r => r.get(), set: (r, v, opts) => r.set(v, opts),
  }) };
}
function fixture() {
  return { name: 'Event', event_state: 'draft', cover_image: 'cover', horizontal_cover_image: 'horizontal',
    description: 'Description', venues: [{ restaurant_id: 21568665, shows: [{
      start_utc_timestamp: Date.parse('2026-11-16T20:00:00+05:30') / 1000,
      end_utc_timestamp: Date.parse('2026-11-17T01:00:00+05:30') / 1000,
      items_for_sale: [{ items: ['stag', 'couple'].map(kind => p.buildTicket({
        eventId: 'a'.repeat(24), date: '2026-11-16', endTimestamp: 1794857400, kind,
      })) }],
    }] }] };
}
const expected = { title: 'Event', date: '2026-11-16', startTime: '20:00', endTime: '01:00' };
test('readiness requires exact venue, dates, prices and two-person couple', () => {
  const e = fixture();
  assert.equal(verify(e, expected), true);
  for (const mutate of [
    e => { e.name = 'Other'; }, e => { e.venues[0].restaurant_id = 1; },
    e => { e.venues[0].shows[0].end_utc_timestamp++; },
    e => { e.venues[0].shows[0].items_for_sale[0].items[1].price = 500; },
    e => { e.venues[0].shows[0].items_for_sale[0].items[1].inventory_multiplier = 1; },
    e => { e.cover_image = ''; },
  ]) { const copy = structuredClone(e); mutate(copy); assert.equal(verify(copy, expected), false); }
});
test('public state excludes session material and handles expiry', () => {
  const r = publicState({ publisher: { verified: true, until: 5, session: { secret: 'private' } },
    partner: { pending: true, expires: 3, otp: 'neverpersist' } }, 10);
  assert.equal(r.publisher.verified, false); assert.equal(r.partner.expired, true);
  assert.equal(JSON.stringify(r).includes('private'), false);
  assert.equal(JSON.stringify(r).includes('neverpersist'), false);
});
test('source time validation handles midnight and rejects bad clocks', () => {
  assert.equal(clock('8:00 PM'), '20:00'); assert.equal(clock('12:00 AM'), '00:00');
  assert.equal(clock('01:00'), '01:00');
  assert.throws(() => clock('25:00')); assert.throws(() => clock('8:99 PM'));
});
test('encrypted vault round-trips without plaintext and rejects overlap', async () => {
  const old = process.env.LISTING_PASSWORD; process.env.LISTING_PASSWORD = 'unit-test-only';
  try {
    const db = database(), vault = store(db, () => 100);
    await vault.save({ publisher: { session: { secret: 'private-session-value' } } });
    assert.equal(JSON.stringify([...db.rows.values()]).includes('private-session-value'), false);
    assert.equal((await vault.read()).publisher.session.secret, 'private-session-value');
    await vault.locked(async () => { await assert.rejects(vault.locked(async () => {}), /busy/); });
    await vault.locked(async () => {});
  } finally { if (old === undefined) delete process.env.LISTING_PASSWORD; else process.env.LISTING_PASSWORD = old; }
});
test('batch validation persists owner-selected events, login pause and cancellation', async () => {
  const old = process.env.LISTING_PASSWORD; process.env.LISTING_PASSWORD = 'unit-test-only';
  try {
    const db = database(), now = () => Date.parse('2026-11-10T12:00:00Z');
    const deps = { now, readEvent: async () => ({ title: 'Event', date: '2026-11-16', time: '8:00 PM', endTime: '1:00 AM' }) };
    const call = body => handle({ db, body, uid: 'owner-test', deps });
    await assert.rejects(call({ command: 'start', events: [], mode: 'draft' }));
    const started = await call({ command: 'start', events: [{ eventId: 'event1', date: '2026-11-16' }], mode: 'draft' });
    assert.equal(started.batch.events.length, 1);
    assert.deepEqual(started.batch.events[0].prices, { stag: 500, couple: 999 });
    await assert.rejects(call({ command: 'advance', batchId: 'other' }), /Refresh/);
    const paused = await call({ command: 'advance', batchId: started.batch.id });
    assert.equal(paused.batch.status, 'waiting_login');
    await call({ command: 'cancel', batchId: started.batch.id });
    await assert.rejects(call({ command: 'advance', batchId: started.batch.id }), /cancelled/);
  } finally { if (old === undefined) delete process.env.LISTING_PASSWORD; else process.env.LISTING_PASSWORD = old; }
});
test('automatic approval is consent-bound, exact-match and fenced against lost responses', async () => {
  const oldPassword = process.env.LISTING_PASSWORD;
  const partner = require('./district-partner');
  const oldPublisher = p.makeClient, oldPartner = partner.client;
  process.env.LISTING_PASSWORD = 'unit-test-only';
  try {
    for (const scenario of ['no-consent', 'mismatch', 'lost-response', 'success']) {
      const db = database(), now = () => 100, vault = store(db, now);
      const e = { ...expected, eventId: 'source', districtId: 'a'.repeat(24), state: 'awaiting_venue_approval' };
      const raw = fixture(); raw.event_state = 'in_review_from_restaurant';
      if (scenario === 'mismatch') raw.name = 'Unrelated';
      let approved = 0;
      p.makeClient = () => ({ readDraft: async () => raw, getEvent: async () => ({ state: 'district_review' }) });
      partner.client = () => ({ approve: async () => {
        approved++;
        assert.equal((await vault.read()).batch.events[0].state, 'unknown');
        if (scenario === 'lost-response') throw new Error('Lost response');
      } });
      await vault.save({ publisher: { verified: true, until: 999, session: { userId: 'test' } }, partner: { verified: true, until: 999, session: {} },
        batch: { id: 'batch', expiresAt: 999, mode: 'submit', status: 'running', approveVenue: scenario !== 'no-consent', events: [e] } });
      const request = () => handle({ db, uid: 'owner', body: { command: 'advance', batchId: 'batch' },
        deps: { now, readEvent: async () => ({ title: 'Event', time: '20:00', endTime: '01:00' }) } });
      if (scenario === 'lost-response') {
        await assert.rejects(request(), /Lost response/);
        await request(); // The uncertain approval is not repeated.
      } else await request();
      assert.equal(approved, ['success', 'lost-response'].includes(scenario) ? 1 : 0);
    }
  } finally {
    p.makeClient = oldPublisher; partner.client = oldPartner;
    if (oldPassword === undefined) delete process.env.LISTING_PASSWORD; else process.env.LISTING_PASSWORD = oldPassword;
  }
});

test('submission rejection retains draft ID; unknown outcomes cannot be blindly resubmitted', async () => {
  const oldPassword = process.env.LISTING_PASSWORD, oldClient = p.makeClient;
  const prep = require('./district-prepare'), oldPrepare = prep.prepare;
  process.env.LISTING_PASSWORD = 'unit-test-only';
  try {
    for (const kind of ['validation', 'timeout', 'already-submitted']) {
      const db = database(), now = () => Date.parse('2026-11-10T12:00:00Z'), vault = store(db, now);
      const id = 'a'.repeat(24); let submissions = 0, prepared = 0;
      const raw = { event_state: kind === 'already-submitted' ? 'in_review' : 'draft' };
      p.makeClient = () => ({ readDraft: async () => raw, getEvent: async () => ({ state: 'review' }), submit: async () => {
        submissions++;
        if (kind === 'validation') throw new p.DistrictError('submission', 400, 'contract');
        throw new Error('network timeout');
      } });
      prep.prepare = async () => { prepared++; return { event: raw, ready: true }; };
      await db.doc('private_district_listings/source').set({ districtId: id });
      await vault.save({ publisher: { verified: true, until: now() + 100000, session: { userId: 'test' } } });
      const call = body => handle({ db, body, uid: 'owner', deps: { now,
        readEvent: async () => ({ title: 'Event', date: expected.date, time: '20:00', endTime: '01:00' }) } });
      const start = () => call({ command: 'start', mode: 'submit', useReference: true, events: [{ eventId: 'source', date: expected.date }] });
      const batch = await start(); const result = await call({ command: 'advance', batchId: batch.batch.id });
      assert.equal(result.batch.events[0].districtId, id);
      if (kind === 'already-submitted') { assert.equal(submissions, 0); assert.equal(result.batch.events[0].state, 'review'); }
      else {
        assert.equal(result.batch.status, 'needs_attention');
        const record = (await db.doc('private_district_listings/source').get()).data();
        assert.equal(record.submitOutcome, kind === 'validation' ? 'rejected' : 'unknown');
        if (kind === 'timeout') {
          const retry = await start(); await call({ command: 'advance', batchId: retry.batch.id });
          assert.equal(submissions, 1); assert.equal(prepared, 1);
        }
      }
    }
  } finally { p.makeClient = oldClient; prep.prepare = oldPrepare;
    if (oldPassword === undefined) delete process.env.LISTING_PASSWORD; else process.env.LISTING_PASSWORD = oldPassword;
  }
});
