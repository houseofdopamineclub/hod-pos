'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('./service');
const c = require('./core');
// Like real Firestore, writes containing `undefined` anywhere are rejected (this caused live Edit text 500s).
function strict(v, at = 'doc') {
  if (v === undefined) throw new Error('Cannot use "undefined" as a Firestore value (found in field ' + at + ')');
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) strict(x, at + '.' + k);
  return structuredClone(v);
}
function fakeDb(seed = {}) {
  const rows = new Map(Object.entries(structuredClone(seed)));
  const snap = p => ({ exists: rows.has(p), data: () => structuredClone(rows.get(p)) });
  const doc = p => ({ path: p, get: async () => snap(p),
    set: async v => rows.set(p, strict(v)),
    update: async v => rows.set(p, { ...rows.get(p), ...structuredClone(v) }) });
  return { rows, doc, runTransaction: async fn => {
    const ops = [];
    const result = await fn({ get: async ref => snap(ref.path),
      set: (ref, v) => { strict(v); ops.push(() => rows.set(ref.path, structuredClone(v))); },
      create: (ref, v) => { strict(v); ops.push(() => { if (rows.has(ref.path)) throw Error('exists'); rows.set(ref.path, structuredClone(v)); }); },
      update: (ref, v) => ops.push(() => rows.set(ref.path, { ...rows.get(ref.path), ...structuredClone(v) })) });
    ops.forEach(fn => fn()); return result;
  } };
}
function row() { return { id: 'test', date: c.today(), status: 'ready', revision: 1, stories: [{ id: 's1', status: 'draft' }] }; }
test('sharing rotates the token and revocation prevents future reads and decisions', async () => {
  const db = fakeDb({ [s.BATCHES + '/test']: row() });
  const first = await s.share(db, 'test'), oldToken = first.url.split('#')[1];
  const second = await s.share(db, 'test');
  await assert.rejects(s.resolveLink(db, oldToken), /revoked/);
  const resolved = await s.resolveLink(db, second.url.split('#')[1]);
  assert.equal(resolved.batch.id, 'test');
  await db.doc(s.BATCHES + '/test').update({ linkHash: '' });
  await assert.rejects(s.review(db, 'test', 'decide', { revision: 1, ids: ['s1'], decision: 'approved' }, 'review', resolved.linkHash), /revoked/);
});
test('editing queues a fresh job, resets edited approval and keeps the review link', async () => {
  const b = row(); b.stories[0] = { id: 's1', status: 'approved', assetPath: 'old.jpg' };
  const db = fakeDb({ [s.BATCHES + '/test']: b });
  const link = await s.share(db, 'test');
  await s.revise(db, 'test', { revision: 1, id: 's1', title: 'A new headline', body: 'A new explanation.' });
  const edited = db.rows.get(s.BATCHES + '/test');
  assert.equal(edited.status, 'queued'); assert.equal(edited.stories[0].status, 'draft'); assert.equal(edited.stories[0].assetPath, undefined);
  assert.ok(db.rows.has(s.JOBS + '/' + edited.generation));
  assert.equal(edited.linkHash !== '', true); assert.equal(edited.stories[0].original.assetPath, 'old.jpg');
});
test('Edit text works on concept Stories that have no layout style (venue, food, drinks…)', async () => {
  const b = row(); b.stories[0] = { id: 's1', kind: 'venue', status: 'approved', title: 'THE NIGHT IS YOURS.', body: 'KARTHIK GOPINATH', assetPath: 'old.mp4', approvedAt: 1 };
  const db = fakeDb({ [s.BATCHES + '/test']: b });
  await s.revise(db, 'test', { revision: 1, id: 's1', title: 'BLACK FRIDAY ENERGY.', body: 'One year of HOD' });
  const st = db.rows.get(s.BATCHES + '/test').stories[0];
  assert.equal(st.title, 'BLACK FRIDAY ENERGY.'); assert.equal(st.revising, true); assert.equal(st.original.title, 'THE NIGHT IS YOURS.');
  assert.equal('style' in st.original, false);
  const R = require('./revisions'), b2 = db.rows.get(s.BATCHES + '/test');
  R.restore(b2, { revision: b2.revision, id: 's1' });
  assert.equal(b2.stories[0].title, 'THE NIGHT IS YOURS.'); assert.equal('style' in b2.stories[0], false);
  strict(b2);
});
test('downloads require approval and signed paths must belong to the batch', async () => {
  const b = row(); b.stories[0].assetPath = 'story-studio/test/gen/s1.jpg';
  const db = fakeDb({ [s.BATCHES + '/test']: b });
  const bucket = { file: () => ({ getSignedUrl: async () => ['https://example.invalid/test.jpg'] }) };
  await assert.rejects(s.media(db, bucket, 'test', 's1', true), /Approve/);
  await s.review(db, 'test', 'decide', { revision: 1, ids: ['s1'], decision: 'approved' }, 'boss');
  assert.equal((await s.media(db, bucket, 'test', 's1', true)).filename, 'HOD-' + c.today() + '-s1.jpg');
});
test('rate budgets fail instead of silently accepting repeated actions', async () => {
  const db = fakeDb(); await s.rate(db, 'example', 1, 1000000);
  await assert.rejects(s.rate(db, 'example', 1, 1000000), /Too many/);
});
