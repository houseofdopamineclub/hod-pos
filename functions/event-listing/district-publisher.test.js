'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('./platforms/district-publisher');

test('draft payload uses local dates and rolls closing time into next day', () => {
  const input = { title: 'BLUE MONDAY, RED NIGHT — Live at HOD', date: '2026-11-16',
    startTime: '20:00', endTime: '01:00', slug: 'blue-monday-red-night-live-at-hod-nov16-2026' };
  const p = d.buildDraftPayload(input);
  assert.equal(p.event_state, 'draft');
  assert.equal(p.is_draft, true);
  assert.equal(p.show_format, 'single');
  assert.deepEqual(p.shows, [{ start_date: '2026-11-16', end_date: '2026-11-17',
    start_time: '20:00', end_time: '01:00' }]);
  assert.equal(d.buildDraftPayload({ ...input, date: '2026-12-31' }).shows[0].end_date, '2027-01-01');
  assert.equal(d.buildDraftPayload({ ...input, endTime: '23:00' }).shows[0].end_date, input.date);
  assert.throws(() => d.buildDraftPayload({ ...input, startTime: '8 PM' }), /invalid_show_times/);
  assert.throws(() => d.buildDraftPayload({ ...input, endTime: '20:00' }), /invalid_show_times/);
  assert.throws(() => d.buildDraftPayload({ ...input, date: '2026-02-30' }), /invalid_date/);
  assert.throws(() => d.buildDraftPayload({ ...input, slug: '../bad' }), /invalid_slug/);
  assert.equal('venues' in p, false);
  assert.equal('tickets' in p, false);
});

test('corrected weekday and weekend pricing, including one couple ticket', () => {
  assert.deepEqual(d.prices('2026-11-09'), { stag: 500, couple: 999 });
  assert.deepEqual(d.prices('2026-11-12'), { stag: 500, couple: 999 });
  assert.deepEqual(d.prices('2026-11-13'), { stag: 999, couple: 1499 });
  assert.deepEqual(d.prices('2026-11-14'), { stag: 1499, couple: 1999 });
  assert.deepEqual(d.prices('2026-11-15'), { stag: 999, couple: 1499 });
  assert.throws(() => d.prices('2026-02-30'));
});

test('restaurant review, District review and live are separate', () => {
  assert.equal(d.stateOf({ event_state: 'in_review_from_restaurant', is_active: true }), 'awaiting_venue_approval');
  assert.equal(d.stateOf({ event_state: 'in_review', is_active: true }), 'review');
  assert.equal(d.stateOf({ event_state: 'available', is_active: true, is_searchable: true }), 'live');
  assert.equal(d.stateOf({ event_state: 'available', is_active: true }), 'needs_attention');
  assert.equal(d.stateOf({ event_state: 'unknown', is_active: true }), 'needs_attention');
});

test('summary never exposes provider secrets or contracts', () => {
  const summary = d.eventSummary({ _id: 'id', name: 'Event', secret_key: 'private',
    event_contract: { contract_url: 'private' }, slug: '../bad', venues: [] });
  assert.equal(summary.url, '');
  assert.equal(JSON.stringify(summary).includes('private'), false);
});

test('approval guard rejects unrelated, expired and changed events', () => {
  const event = { id: 'd1', name: 'HOD', state: 'awaiting_venue_approval',
    venues: [{ restaurantId: 'r1', shows: [{ start: 100, end: 200 }] }] };
  const batch = { expiresAt: 300, events: [{ districtId: 'd1', title: 'HOD', start: 100, end: 200 }] };
  const input = { event, batch, restaurantId: 'r1', now: 1 };
  assert.equal(d.canApprove(input), true);
  assert.equal(d.canApprove({ ...input, now: 301 }), false);
  assert.equal(d.canApprove({ ...input, restaurantId: 'r2' }), false);
  assert.equal(d.canApprove({ ...input, event: { ...event, id: 'other' } }), false);
  assert.equal(d.canApprove({ ...input, event: { ...event, name: 'Changed' } }), false);
  assert.equal(d.canApprove({ ...input, batch: { ...batch, cancelled: true } }), false);
});

test('login sends documented fields; errors do not expose credentials', async () => {
  const calls = [];
  const replies = [{ data: { api_key: 'test-key', secret: 'test-secret' } }, {}, { user_id: 'user' }];
  const c = d.makeClient({ now: () => 0, fetchImpl: async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => replies.shift() };
  } });
  await c.requestOtp('test@example.com');
  assert.match(calls[1].opts.headers.Authorization, /^Hmac username=/);
  await c.verifyOtp('test@example.com', '123456');
  assert.equal(JSON.parse(calls[2].opts.body).source, 'publisher');
  await assert.rejects(c.verifyOtp('test@example.com', 'bad'), /invalid_otp/);
  const failed = d.makeClient({ session: { api_key: 'k', secret: 's' },
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ secret: 'should-not-be-read' }) }) });
  await assert.rejects(failed.getEvent('a'.repeat(24)), /District request failed \(401\)/);
});

test('submission matches bodyless Publisher contract and exposes only known validation checks', async () => {
  const id = 'a'.repeat(24);
  const requests = [];
  const client = d.makeClient({ session: { api_key: 'test', secret: 'secret' },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: false, status: 400, json: async () => ({
        data: { failed_check: 'gst_rates', secret: 'never-expose' },
        error_modal: { message: 'private-contract-content' },
      }) };
    } });
  await assert.rejects(client.submit(id), e => {
    assert.equal(e.failedCheck, 'gst_rates');
    assert.match(e.message, /submission failed \(400\).*ticket tax validation/);
    assert.doesNotMatch(e.message, /never-expose|private-contract-content/);
    return true;
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.method, 'POST');
  assert.equal('body' in requests[0].options, false);
  const unknown = d.makeClient({ session: { api_key: 'test', secret: 'secret' },
    fetchImpl: async () => ({ ok: false, status: 400,
      json: async () => ({ data: { failed_check: 'private-unknown-value' } }) }) });
  await assert.rejects(unknown.submit(id), e => e.failedCheck === '' && !e.message.includes('private-unknown-value'));
});

test('draft detail updates preserve identity and send the fetched revision', async () => {
  const id = 'a'.repeat(24);
  const before = { _id: id, __v: 7, name: 'BLUE MONDAY', slug: 'blue-monday', event_state: 'draft' };
  const calls = [];
  const c = d.makeClient({ session: { api_key: 'k', secret: 's' }, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ result: 'ok', data: before }) };
  } });
  await c.updateDraftDetails(id, {
    brandId: 'b'.repeat(24), city: 'Bangalore', description: 'Event description',
    venue: { restaurantId: '123', name: 'HOD', address: 'Venue address',
      geolocation: { latitude: 12, longitude: 77 } },
  });
  assert.equal(calls.length, 2);
  const body = JSON.parse(calls[1].options.body);
  assert.equal(body._id, id);
  assert.equal(body.__v, 7);
  assert.equal(body.name, before.name);
  assert.equal(body.event_state, 'draft');
  assert.equal(body.is_draft, true);
  assert.equal(body.venues[0].restaurant_id, '123');
  assert.ok(calls.every(c => !/submitForReview|update-experience-status/.test(c.url)));
});

test('detail updater refuses non-drafts and never retries a conflict', async () => {
  const id = 'a'.repeat(24);
  let requests = 0;
  const details = { brandId: 'b'.repeat(24), city: 'Bangalore', description: 'Description',
    venue: { restaurantId: '123', name: 'HOD' } };
  const live = d.makeClient({ session: { api_key: 'k', secret: 's' }, fetchImpl: async () => {
    requests++; return { ok: true, json: async () => ({ data: { _id: id, __v: 1, event_state: 'available' } }) };
  } });
  await assert.rejects(live.updateDraftDetails(id, details), /not_editable_draft/);
  assert.equal(requests, 1);
  requests = 0;
  const conflict = d.makeClient({ session: { api_key: 'k', secret: 's' }, fetchImpl: async () => {
    requests++;
    return requests === 1
      ? { ok: true, json: async () => ({ data: { _id: id, __v: 1, event_state: 'draft' } }) }
      : { ok: false, status: 409 };
  } });
  await assert.rejects(conflict.updateDraftDetails(id, details), /409/);
  assert.equal(requests, 2);
});

test('category mapping uses authenticated user identity, reads back IDs, preserves manual categories', async () => {
  const id = 'a'.repeat(24), tag = { _id: 'b'.repeat(24), level: 0, source: 'dashboard' };
  let saved = [], writes = 0;
  const c = d.makeClient({ session: { api_key: 'k', secret: 's', userId: 'verified-user' }, fetchImpl: async (url, opts) => {
    if (url.endsWith('entity-tags-mapping/upsert')) {
      writes++; assert.equal(opts.headers['x-user-id'], 'verified-user');
      const body = JSON.parse(opts.body); assert.equal(body.entity_id, id); saved = body.tags;
      return { ok: true, json: async () => ({ data: { tags: saved } }) };
    }
    return { ok: true, json: async () => ({ data: { _id: id, event_state: 'draft', tagsV2: { tags: saved } } }) };
  } });
  await c.saveCategories(id, [tag]); assert.equal(writes, 1);
  await c.saveCategories(id, [tag]); assert.equal(writes, 1);
  let calls = 0;
  const old = d.makeClient({ session: { api_key: 'k', secret: 's' }, fetchImpl: async () => {
    calls++; return { ok: true, json: async () => ({ data: { _id: id, event_state: 'draft', tagsV2: [] } }) };
  } });
  await assert.rejects(old.saveCategories(id, [tag]), /reconnect required/);
  assert.equal(calls, 1); // No write without authenticated identity.
});

test('draft register preserves manual fields and uses the target revision, never the reference identity', async () => {
  const id = 'a'.repeat(24);
  const existing = { _id: id, __v: 10, name: 'Manual title', slug: 'manual-slug', event_state: 'draft',
    description: 'Manual copy', terms: 'Manual terms', brand_id: 'b'.repeat(24),
    event_metadata: { is_cover_charge_enabled: true, manualFlag: true },
    organiser_poc: [{ name: 'Test organiser' }], components: [{ type: 'custom', content: 'Keep' }],
    gstin: 'test-gst', venues: [{ restaurant_id: '123', name: 'Keep venue', shows: [{ _id: 'show' }] }],
    brand_details: { private: 'must not echo enrichment' },
  };
  let posted;
  const c = d.makeClient({ session: { api_key: 'k', secret: 's' }, fetchImpl: async (_url, opts) => {
    if (opts.method === 'POST') posted = JSON.parse(opts.body);
    return { ok: true, json: async () => ({ result: 'ok', data: existing }) };
  } });
  await c.updateDraftDetails(id, { expectedRevision: 10, brandId: 'b'.repeat(24), city: 'Bangalore', description: 'Auto copy',
    venue: { restaurantId: '123', name: 'Auto venue', address: 'HOD' }, overview: { branch_id: 'c'.repeat(24) } });
  for (const k of ['_id', '__v', 'name', 'description', 'terms', 'event_metadata', 'organiser_poc', 'components', 'gstin'])
    assert.deepEqual(posted[k], existing[k]);
  assert.equal('brand_details' in posted, false); assert.deepEqual(posted.venues[0].shows, []);
  await assert.rejects(c.updateDraftDetails(id, { expectedRevision: 9 }), /changed during preparation/);
});
