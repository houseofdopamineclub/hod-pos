'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('./service');
const { notify } = require('./notify');
function database() {
  const rows = new Map();
  const doc = path => ({ path, get: async () => ({ exists: rows.has(path), data: () => rows.get(path) }),
    update: async v => rows.set(path, { ...rows.get(path), ...v }) });
  return { doc, rows, runTransaction: async fn => fn({
    get: async ref => ({ exists: rows.has(ref.path), data: () => rows.get(ref.path) }),
    create: (ref, v) => { if (rows.has(ref.path)) throw Error('duplicate'); rows.set(ref.path, v); },
    set: (ref, v) => rows.set(ref.path, v),
    update: (ref, v) => rows.set(ref.path, { ...rows.get(ref.path), ...v })
  }) };
}
async function withMocks(run, { wrongTemplate = false, uncertain = false } = {}) {
  const saved = { fetch: global.fetch, getSettings: s.getSettings, readBatch: s.readBatch, share: s.share,
    token: process.env.META_WHATSAPP_ACCESS_TOKEN, phone: process.env.META_WHATSAPP_PHONE_NUMBER_ID };
  const db = database(); let sends = 0;
  process.env.META_WHATSAPP_ACCESS_TOKEN = 'test-placeholder-not-a-real-token';
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = '12345';
  s.getSettings = async () => ({ notifyEnabled: true, wabaId: '98765', templateName: 'hod_story_review_ready', templateLanguage: 'en',
    reviewers: [{ phone: '919000000001', consent: true }, { phone: '919000000002', consent: true }] });
  s.readBatch = async () => ({ id: 'batch', date: require('./core').today(), status: 'ready', generation: 'gen', stories: [1, 2, 3, 4, 5] });
  db.rows.set(s.BATCHES + '/batch', await s.readBatch());
  s.share = async () => ({ url: s.REVIEW_URL + '#synthetic-test-token' });
  global.fetch = async (url, opts) => {
    if (url.includes('/message_templates')) return new Response(JSON.stringify({ data: [{ name: 'hod_story_review_ready', language: 'en',
      status: wrongTemplate ? 'PENDING' : 'APPROVED', components: [{ type: 'BODY', text: 'Batch {{1}} has {{2}} Stories.' },
        { type: 'BUTTONS', buttons: [{ type: 'URL', url: s.REVIEW_URL + '#{{1}}' }] }] }] }));
    if (url.includes('/phone_numbers')) return new Response(JSON.stringify({ data: [{ id: '12345' }] }));
    assert.ok(url.endsWith('/12345/messages')); assert.equal(opts.method, 'POST');
    const payload = JSON.parse(opts.body);
    assert.equal(payload.type, 'template'); sends++;
    if (uncertain) throw Error('simulated connection lost');
    return new Response(JSON.stringify({ messages: [{ id: 'test-message-' + sends }] }));
  };
  try { await run(db, () => sends); }
  finally {
    global.fetch = saved.fetch; s.getSettings = saved.getSettings; s.readBatch = saved.readBatch; s.share = saved.share;
    for (const [name, old] of [['META_WHATSAPP_ACCESS_TOKEN', saved.token], ['META_WHATSAPP_PHONE_NUMBER_ID', saved.phone]])
      if (old === undefined) delete process.env[name]; else process.env[name] = old;
  }
}
test('one approved notification attempt per generation, no duplicate send', async () => {
  await withMocks(async (db, count) => {
    const first = await notify(db, 'batch');
    assert.equal(first.results.length, 2); assert.equal(count(), 2);
    assert.match(first.results[0].status, /delivery not confirmed/);
    await notify(db, 'batch'); assert.equal(count(), 2);
  });
});
test('unapproved template blocks every external send and reservation', async () => {
  await withMocks(async (db, count) => {
    await assert.rejects(notify(db, 'batch'), /Approve the configured template/);
    assert.equal(count(), 0); assert.equal(db.rows.size, 1);
  }, { wrongTemplate: true });
});
test('an uncertain provider outcome is visible and never blindly retried', async () => {
  await withMocks(async (db, count) => {
    const result = await notify(db, 'batch');
    assert.match(result.results[0].status, /uncertain/);
    await notify(db, 'batch'); assert.equal(count(), 2);
  }, { uncertain: true });
});
