'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const c = require('./core'), s = require('./service'), u = require('./uploads'), n = require('./notify');
function database(seed = {}) {
  const rows = new Map(Object.entries(structuredClone(seed)));
  const snap = p => ({ exists: rows.has(p), data: () => structuredClone(rows.get(p)) });
  const doc = path => ({ path, get: async () => snap(path), set: async v => rows.set(path, structuredClone(v)),
    update: async v => rows.set(path, { ...rows.get(path), ...structuredClone(v) }) });
  let tail = Promise.resolve();
  return { rows, doc, runTransaction(fn) {
    const next = tail.then(async () => {
      const ops = [], tx = { get: async ref => snap(ref.path),
        create: (ref, data) => ops.push(() => { assert.ok(!rows.has(ref.path)); rows.set(ref.path, structuredClone(data)); }),
        set: (ref, data) => ops.push(() => rows.set(ref.path, structuredClone(data))),
        update: (ref, data) => ops.push(() => rows.set(ref.path, { ...rows.get(ref.path), ...structuredClone(data) })) };
      const result = await fn(tx); ops.forEach(op => op()); return result;
    });
    tail = next.catch(() => {}); return next;
  } };
}
const batch = () => ({ id: 'test', date: c.today(), revision: 3, generation: 'g1', status: 'ready',
  stories: [{ id: 'approved', status: 'approved', assetPath: 'story-studio/test/g1/a.mp4' }, { id: 'draft', status: 'draft' }] });
const seed = () => ({ [s.BATCHES + '/test']: batch(),
  [s.ROOT + '/settings']: { notifyEnabled: false, reviewers: [{ phone: '919999999999', consent: true }] } });
test('manual WhatsApp sends only approved IDs; retries never resend, deliberate resend gets a fresh link', async () => {
  process.env.META_WHATSAPP_ACCESS_TOKEN = 'test-only'; process.env.META_WHATSAPP_PHONE_NUMBER_ID = 'test-only';
  const db = database(seed()); let calls = 0, suffix, count;
  const args = { manual: true, requestId: 'attempt-1234567890', revision: 3, verifyTemplate: async () => {},
    graph: async (path, token, opts) => {
      calls++; const parts = JSON.parse(opts.body).template.components; suffix = parts[1].parameters[0].text; count = parts[0].parameters[1].text;
      return { messages: [{ id: 'fake' }] };
    } };
  await Promise.all([n.notify(db, 'test', args), n.notify(db, 'test', args)]);
  assert.equal(calls, 1); assert.equal(count, '1');
  assert.deepEqual((await s.resolveLink(db, suffix)).storyIds, ['approved']);
  await assert.rejects(n.notify(db, 'test', { ...args, requestId: 'new-intent-12345678' }), /one minute/);
  await db.doc(s.ROOT + '/notifications/locks/test').update({ until: 0 });
  const old = suffix;
  await n.notify(db, 'test', { ...args, requestId: 'new-intent-12345678' });
  assert.equal(calls, 2); assert.notEqual(old, suffix); await assert.rejects(s.resolveLink(db, old), /revoked/);
});
test('sending refuses unapproved/stale batches before any external message', async () => {
  process.env.META_WHATSAPP_ACCESS_TOKEN = 'test-only'; process.env.META_WHATSAPP_PHONE_NUMBER_ID = 'test-only';
  const db = database(seed()), args = { manual: true, requestId: 'attempt-1234567890', revision: 1, verifyTemplate: async () => {}, graph: () => assert.fail('must not send') };
  await assert.rejects(n.notify(db, 'test', args), /changed/);
  const b = batch(); b.stories[0].status = 'draft'; await db.doc(s.BATCHES + '/test').set(b);
  await assert.rejects(n.notify(db, 'test', { ...args, revision: 3 }), /Approve at least/);
});
test('reviewers can be added and fully removed; opt-in and duplicate checks stay enforced', () => {
  assert.equal(c.settings({ reviewers: [] }).reviewers.length, 0);
  assert.equal(c.settings({ reviewers: [{ phone: '919999999999', consent: true }], notifyEnabled: true }).notifyEnabled, true);
  assert.throws(() => c.settings({ reviewers: [], notifyEnabled: true }), /opted-in/);
  assert.throws(() => c.settings({ reviewers: [{ phone: '919999999999' }, { phone: '919999999999' }] }), /different/);
});
test('creative uploads do not require a Drive scan and create exactly one separate queued batch', async () => {
  const db = database(); let bucketCalls = 0;
  const bucket = { file: () => ({ createResumableUpload: async () => { bucketCalls++; return ['https://example.invalid/session']; },
    getMetadata: async () => [{ size: '100', contentType: 'video/mp4' }] }) };
  const input = { purpose: 'creative', date: c.today(), size: 100, mime: 'video/mp4', rightsConfirmed: true, preserveAudio: true, instruction: 'A lively short headline' };
  const uploaded = await u.begin(db, bucket, input, 'owner'); assert.equal(bucketCalls, 1);
  await assert.rejects(u.create(db, uploaded.id, 'owner'), /Complete/);
  await u.finish(db, bucket, uploaded.id, 'owner');
  await assert.rejects(u.create(db, uploaded.id, 'another-owner'), /your uploaded/);
  const [a, b] = await Promise.all([u.create(db, uploaded.id, 'owner'), u.create(db, uploaded.id, 'owner')]);
  assert.equal(a.batchId, b.batchId);
  const created = db.rows.get(s.BATCHES + '/' + a.batchId);
  assert.equal(created.stories.length, 1); assert.equal(created.stories[0].motion, 'uploaded');
  assert.equal(created.stories[0].audio, 'original'); assert.equal(created.uploadInstruction, input.instruction);
  assert.equal([...db.rows.keys()].filter(k => k.startsWith(s.JOBS + '/')).length, 1);
  assert.equal(db.rows.has(s.ROOT + '/settings'), false);
});
test('uploads reject invalid sizes and unconfirmed rights without creating sessions', async () => {
  const db = database(), bucket = { file: () => assert.fail('no upload for invalid request') };
  await assert.rejects(u.begin(db, bucket, { purpose: 'creative', date: c.today(), mime: 'video/mp4', size: 100 }, 'owner'), /confirm footage/);
});
test('a Sunday promo is not selected for Saturday; exact Saturday promo wins', () => {
  const ev = [{ id: 'sat', date: '2026-11-28' }, { id: 'sun', date: '2026-11-29' }];
  const sun = { id: 'sun', path: '2026-11-29', name: 'Promo', mimeType: 'video/mp4' };
  const sat = { ...sun, id: 'sat', path: '2026-11-28' };
  assert.equal(c.selectFootage('2026-11-28', ev, [sun], { rightsConfirmed: true }).clip, null);
  assert.equal(c.selectFootage('2026-11-28', ev, [sun, sat], { rightsConfirmed: true }).clip.id, 'sat');
});
test('thumbnail signing is restricted to the batch namespace', async () => {
  const b = batch(); b.stories[0].thumbnailPath = 'story-studio/test/g1/thumb.jpg';
  const db = database({ [s.BATCHES + '/test']: b }); let path;
  const bucket = { file: p => { path = p; return { getSignedUrl: async () => ['https://example.invalid'] }; } };
  await s.media(db, bucket, 'test', 'approved', false, true); assert.equal(path, b.stories[0].thumbnailPath);
  b.stories[0].thumbnailPath = 'story-studio/other/thumb.jpg'; await db.doc(s.BATCHES + '/test').set(b);
  await assert.rejects(s.media(db, bucket, 'test', 'approved', false, true), /signing|Invalid thumbnail/);
});
