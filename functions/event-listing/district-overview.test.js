'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const overview = require('./district-overview');
const { prepare, verify } = require('./district-prepare');
const p = require('./platforms/district-publisher');
const expected = { title: 'Test HOD event', date: '2026-11-16', startTime: '20:00', endTime: '01:00' };
const tagRows = [{ _id: 'a'.repeat(24), level: 0 }, { _id: 'b'.repeat(24), level: 1 }];
function reference() {
  return { _id: overview.REFERENCE, brand_id: overview.BRAND, event_state: 'in_review',
    gstin: 'test-registration', branch_id: 'b'.repeat(24), branch_account_id: 'c'.repeat(24),
    organiser_poc: [{ name: 'Test organiser', email: 'test@example.invalid', phone: '9000000000' }],
    tagsV2: { tags: tagRows }, venues: [{ restaurant_id: overview.VENUE }],
    components: [{ type: 'event_guide_v2', is_hidden: false, content: { icon_type_heading_subheading: [
      { type: 'age_restriction_entry', value: '21', sub_options: [] },
      { type: 'music_genre', value: ['hip_hop'], sub_options: [] },
      { type: 'pets', value: 'yes', sub_options: [{ type: 'pet_type', value: 'dogs_only' }] },
    ] } }, { type: 'event_guide', content: { icon_type_heading_subheading: [{ type: 'event_duration', subheading: '5 Hours' }] } }],
    secret_key: 'NEVER-COPY', event_contract: { signature: 'NEVER-COPY' }, name: 'Reference name',
  };
}
function draft() {
  return { _id: 'd'.repeat(24), __v: 2, name: expected.title, event_state: 'draft', brand_id: overview.BRAND,
    description: 'Manually edited copy', cover_image: 'image', horizontal_cover_image: 'image-h',
    tagsV2: [], components: [], venues: [{ restaurant_id: overview.VENUE, shows: [{ _id: 's'.repeat(24),
      start_utc_timestamp: Date.parse('2026-11-16T20:00:00+05:30') / 1000,
      end_utc_timestamp: Date.parse('2026-11-17T01:00:00+05:30') / 1000,
      items_for_sale: [{ items: ['stag', 'couple'].map(kind => ({ ...p.buildTicket({ eventId: 'd'.repeat(24), date: expected.date,
        endTimestamp: Date.parse('2026-11-17T01:00:00+05:30') / 1000, kind }), _id: kind, slug: kind + '-manually-renamed' })) }],
    }] }] };
}
test('copy only missing same-organiser overview; never transplant dates, identity, genre or contracts', () => {
  const e = draft(), r = reference();
  const fields = overview.fieldsFromReference(e, r, { ...expected, endTime: '02:00' });
  assert.equal(fields.gstin, 'test-registration');
  assert.equal(fields.organiser_poc[0].email, 'test@example.invalid');
  assert.equal(fields.components[1].content.icon_type_heading_subheading[0].subheading, '6 Hours');
  assert.ok(!fields.components[0].content.icon_type_heading_subheading.some(f => f.type === 'music_genre'));
  assert.equal(JSON.stringify(fields).includes('NEVER-COPY'), false);
  for (const key of ['_id', '__v', 'name', 'venues', 'description', 'event_contract', 'secret_key']) assert.equal(key in fields, false);
  const complete = { ...e, ...fields, tagsV2: r.tagsV2 };
  assert.deepEqual(overview.missing(complete), []);
  assert.deepEqual(overview.fieldsFromReference(complete, r, expected), {});
  assert.throws(() => overview.fieldsFromReference({ ...e, brand_id: 'different' }, r, expected), /mismatch/);
  assert.throws(() => overview.fieldsFromReference({ ...e, branch_id: 'different' }, r, expected), /payout selection differs/);
  assert.throws(() => overview.fieldsFromReference(e, { ...r, event_state: 'draft' }, expected), /reference overview/);
});
test('required guide fields follow conditional rules; optional genres may stay empty', () => {
  const r = reference();
  const config = { data: { event_guide_v2: [
    { field_id: 'music_genre', type: 'multiselect' },
    { field_id: 'age_restriction_entry', type: 'text', is_required: 'true' },
    { field_id: 'pets', sub_options: [{ field_id: 'pet_type', required: true, show_when: { values: ['yes'] } }] },
  ] } };
  assert.deepEqual(overview.requiredGuideMissing(r, config), []);
  const pet = r.components[0].content.icon_type_heading_subheading.find(f => f.type === 'pets');
  pet.sub_options = [];
  assert.deepEqual(overview.requiredGuideMissing(r, config), ['pet_type']);
  pet.value = 'no';
  assert.deepEqual(overview.requiredGuideMissing(r, config), []);
  assert.throws(() => overview.requiredGuideMissing(r, {}), /configuration unavailable/);
});
test('edited ticket slugs and cover-only empty GST remain valid; mixed-service ticket rejected', () => {
  const e = draft(); assert.equal(verify(e, expected), true);
  e.venues[0].shows[0].items_for_sale[0].items[0].services.push({ service_type: 'ENTRY', price: 1 });
  assert.equal(verify(e, expected), false);
});
test('preparation fills overview on existing draft without duplicating tickets or replacing manual copy', async () => {
  let e = draft(); const original = structuredClone(e); const r = reference(); const journal = {};
  let saves = 0, categories = 0;
  const client = {
    readDraft: async id => structuredClone(id === overview.REFERENCE ? r : e),
    saveCategories: async () => { categories++; e.tagsV2 = r.tagsV2; },
    updateDraftDetails: async (id, d) => { saves++; assert.equal(d.expectedRevision, e.__v); Object.assign(e, d.overview); },
    guideConfig: async () => ({ data: { event_guide_v2: [{ field_id: 'music_genre', options: ['bollywood','hip_hop','electronic'].map(value => ({ value })) }] } }),
    saveTicket: async () => { throw new Error('Must not create tickets'); },
    attachTickets: async () => { throw new Error('Must not attach twice'); },
  };
  const args = { client, id: e._id, expected, useReference: true,
    ref: { get: async () => ({ data: () => journal }), set: async v => Object.assign(journal, v) },
    getImages: async () => { throw new Error('Must preserve artwork'); } };
  const result = await prepare(args);
  assert.equal(result.ready, true); assert.equal(saves, 1); assert.equal(categories, 1);
  assert.equal(e.description, original.description); assert.deepEqual(e.venues, original.venues);
  await prepare(args); assert.equal(saves, 1); assert.equal(categories, 1);
});
test('submitted event is read-only even with incomplete overview; no recreation or submission', async () => {
  const e = draft(); e.event_state = 'in_review';
  const result = await prepare({ client: { readDraft: async () => e }, id: e._id, expected });
  assert.equal(result.event.event_state, 'in_review');
});
test('new ticket cutoff is internally consistent while existing tickets are preserved', () => {
  const endTimestamp = Date.parse('2026-11-17T01:00:00+05:30') / 1000;
  const ticket = p.buildTicket({ eventId: 'a'.repeat(24), date: expected.date, endTimestamp, kind: 'couple' });
  assert.equal(Date.parse(ticket.availability_date) / 1000, endTimestamp - 3600);
  assert.equal(ticket.ticket_sales_end.time, 1); assert.equal(ticket.inventory_multiplier, 2);
});
test('duplicate shows stop before any writes; incorrect inventory cannot pass readiness', async () => {
  const e = draft();
  e.venues[0].shows.push(structuredClone(e.venues[0].shows[0]));
  await assert.rejects(prepare({ client: { readDraft: async () => e }, id: e._id, expected }), /multiple shows/);
  e.venues[0].shows.pop();
  e.venues[0].shows[0].items_for_sale[0].items[0].finite_amount_available = 0;
  assert.equal(verify(e, expected), false);
});
test('fresh draft creates and attaches exactly two priced cover tickets; retry reuses them', async () => {
  const e = draft(), r = reference();
  const config = { data: { event_guide_v2: [{ field_id: 'music_genre', options:
    ['bollywood', 'hip_hop', 'electronic'].map(value => ({ value })) }] } };
  Object.assign(e, overview.fieldsFromReference(e, r, expected), { tagsV2: r.tagsV2 });
  Object.assign(e, overview.contentDefaults(e, config));
  e.venues[0].shows[0].items_for_sale = [];
  e.business_type = 'event';
  const journal = {}, created = [];
  let attached = 0;
  const args = { id: e._id, expected, client: {
    readDraft: async () => structuredClone(e), guideConfig: async () => config,
    updateDraftDetails: async (_id,d) => { assert.equal(d.useCoverBusiness,true); e.business_type='dining_experiences'; },
    saveTicket: async (_e, t) => { assert.equal(_e.business_type,'dining_experiences'); const item = { ...t, _id: (created.length ? 'b' : 'a').repeat(24) }; created.push(item); return item._id; },
    attachTickets: async (_e, ids) => { attached++; e.venues[0].shows[0].items_for_sale = [{ items: created.filter(t => ids.includes(t._id)) }]; },
  }, ref: { get: async () => ({ data: () => journal }), set: async v => Object.assign(journal, v) } };
  assert.equal((await prepare(args)).ready, true);
  assert.deepEqual(created.map(t => [t.price, t.finite_amount_available, t.inventory_multiplier]), [[500, 100, 1], [999, 100, 2]]);
  assert.ok(created.every(t => t.services[0].service_type === 'COVER_CHARGE'));
  await prepare(args);
  assert.equal(created.length, 2); assert.equal(attached, 1);
  e.venues[0].shows[0].items_for_sale = [];
  delete journal.stagId; journal.stagOutcome = 'unknown';
  await assert.rejects(prepare(args), /outcome uncertain/);
  assert.equal(created.length, 2);
});
