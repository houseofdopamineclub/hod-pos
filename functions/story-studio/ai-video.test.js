'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AI = require('./ai-video');
const PD = require('./promo-drive');
const P = require('./promo-plan');

function fakeDb(seed = {}) {
  const rows = new Map(Object.entries(structuredClone(seed)));
  const snap = p => ({ exists: rows.has(p), data: () => (rows.has(p) ? structuredClone(rows.get(p)) : undefined) });
  const doc = p => ({ path: p, get: async () => snap(p), set: async v => rows.set(p, structuredClone(v)),
    update: async v => rows.set(p, { ...rows.get(p), ...structuredClone(v) }) });
  const collection = name => ({ where: (f, op, v) => ({ limit: () => ({ get: async () => ({ docs: [...rows.entries()]
    .filter(([k, x]) => k.startsWith(name + '/') && k.split('/').length === name.split('/').length + 1 && x[f] === v).map(([k]) => ({ ref: doc(k), data: () => structuredClone(rows.get(k)) })) }) }) }) });
  return { rows, doc, collection, runTransaction: async fn => {
    const ops = [];
    const r = await fn({ get: async ref => snap(ref.path), set: (ref, v) => ops.push(() => rows.set(ref.path, structuredClone(v))),
      create: (ref, v) => ops.push(() => { if (rows.has(ref.path)) throw Error('exists'); rows.set(ref.path, structuredClone(v)); }),
      update: (ref, v) => ops.push(() => rows.set(ref.path, { ...rows.get(ref.path), ...structuredClone(v) })) });
    ops.forEach(f => f()); return r;
  } };
}
function fakeBucket() {
  const files = new Map();
  return { files, file: p => ({ save: async b => files.set(p, b), download: async () => [files.get(p)] }) };
}
// Fake Vertex: counts starts; operations finish after `polls` polls.
function fakeVeo({ polls = 1, fail = false, status = 200 } = {}) {
  const calls = { start: 0, poll: 0, bodies: [] }, ops = new Map();
  const fetchImpl = async (url, opts) => {
    if (url.includes('metadata.google.internal')) return { ok: true, json: async () => ({ access_token: 't', expires_in: 3600 }) };
    const body = JSON.parse(opts.body);
    if (url.endsWith(':predictLongRunning')) {
      calls.start++; calls.bodies.push(body);
      if (status !== 200) return { ok: false, status, json: async () => ({}) };
      const name = 'op' + calls.start; ops.set(name, 0); return { ok: true, json: async () => ({ name }) };
    }
    if (url.endsWith(':fetchPredictOperation')) {
      calls.poll++; const n = ops.get(body.operationName) + 1; ops.set(body.operationName, n);
      if (n < polls) return { ok: true, json: async () => ({ done: false }) };
      if (fail) return { ok: true, json: async () => ({ done: true, response: { raiMediaFilteredCount: 1 } }) };
      return { ok: true, json: async () => ({ done: true, response: { videos: [{ bytesBase64Encoded: Buffer.from('mp4').toString('base64') }] } }) };
    }
    throw new Error('unexpected ' + url);
  };
  return { calls, fetchImpl };
}
const santa = { kind: 'theme', prompt: 'Santa Claus DJing on glowing decks', at: 'open' };
const host = { kind: 'host', line: 'Christmas Eve at HOD. Be there.', at: 'end' };

test('AI shots are generated once, stored, and reused by a second render (never billed twice)', async () => {
  const db = fakeDb(), bucket = fakeBucket(), v = fakeVeo({ polls: 2 });
  const opts = { fetchImpl: v.fetchImpl, sleep: async () => {} };
  const out = await AI.ensure(db, bucket, [santa, host], opts);
  assert.ok(out.every(o => /^story-studio-ai\/[a-f0-9]{40}\.mp4$/.test(o.storagePath)));
  assert.equal(v.calls.start, 2);
  assert.equal(v.calls.bodies[0].parameters.generateAudio, false);
  assert.equal(v.calls.bodies[1].parameters.generateAudio, true);
  assert.equal(v.calls.bodies[0].parameters.aspectRatio, '9:16');
  assert.match(v.calls.bodies[0].instances[0].prompt, /No on-screen text/);
  const spend = await AI.status(db);
  assert.equal(spend.spentInr, AI.shotCost(santa) + AI.shotCost(host));
  const again = await AI.ensure(db, bucket, [santa, host], opts);
  assert.deepEqual(again, out);
  assert.equal(v.calls.start, 2);
  assert.equal((await AI.status(db)).spentInr, spend.spentInr);
});

test('monthly cap: shots over the limit are skipped, not started', async () => {
  const db = fakeDb(), v = fakeVeo();
  await AI.setCap(db, AI.shotCost(santa) + 5, 'boss');
  const out = await AI.ensure(db, fakeBucket(), [santa, { ...santa, prompt: 'champagne sparklers' }], { fetchImpl: v.fetchImpl, sleep: async () => {} });
  assert.ok(out[0].storagePath);
  assert.match(out[1].skipped, /limit/);
  assert.equal(v.calls.start, 1);
  await assert.rejects(AI.setCap(db, -1, 'boss'), /limit/);
});

test('failed or blocked shots are refunded and reported as skipped', async () => {
  const db = fakeDb(), v = fakeVeo({ fail: true });
  const out = await AI.ensure(db, fakeBucket(), [santa], { fetchImpl: v.fetchImpl, sleep: async () => {} });
  assert.match(out[0].skipped, /safety filter/);
  assert.equal((await AI.status(db)).spentInr, 0);
  const v2 = fakeVeo({ status: 403 });
  const out2 = await AI.ensure(fakeDb(), fakeBucket(), [santa], { fetchImpl: v2.fetchImpl, sleep: async () => {} });
  assert.match(out2[0].skipped, /permission/);
});

test('slow Veo parks the promo (AiPending) and the scheduler re-queues it; later runs reuse the running operation', async () => {
  const db = fakeDb({ 'private_story_studio/data/batches/promo_x': { id: 'promo_x', status: 'ai_waiting', generation: 'g1', updatedAt: 0, aiWaitingSince: Date.now() - 60000 } });
  const v = fakeVeo({ polls: 99 });
  let t = 0;
  await assert.rejects(AI.ensure(db, fakeBucket(), [santa], { fetchImpl: v.fetchImpl, sleep: async () => { t += 10000; }, now: () => 1e12 + t, deadline: 1e12 + 30000 }), e => e.aiPending === true);
  assert.equal(v.calls.start, 1);
  await assert.rejects(AI.ensure(db, fakeBucket(), [santa], { fetchImpl: v.fetchImpl, sleep: async () => {}, now: () => 2e12, deadline: 0 }), e => e.aiPending);
  assert.equal(v.calls.start, 1, 'restart polls the same operation');
  assert.equal(await AI.resume(db), 1);
  const b = db.rows.get('private_story_studio/data/batches/promo_x');
  assert.equal(b.status, 'queued');
  assert.ok(db.rows.has('private_story_studio/data/jobs/' + b.generation));
  // Stuck too long: failed with a plain message.
  db.rows.set('private_story_studio/data/batches/promo_y', { id: 'promo_y', status: 'ai_waiting', updatedAt: 0, aiWaitingSince: 0 });
  await AI.resume(db);
  assert.equal(db.rows.get('private_story_studio/data/batches/promo_y').status, 'failed');
});

test('host prompt carries the line and the configured look; artist prompt keeps the face', () => {
  assert.match(AI.prompt(host, 'a tall host in red'), /a tall host in red.*"Christmas Eve at HOD\. Be there\."/);
  assert.match(AI.prompt({ kind: 'artist', prompt: 'DJ waves at camera' }), /Keep the person's face/);
});

test('Drive picking: right folders, oversampled, avoids recently used files', () => {
  const files = [
    ...Array.from({ length: 8 }, (_, k) => ({ id: 'c' + k, mimeType: 'video/mp4', size: 5e6, path: 'People/Nov' })),
    ...Array.from({ length: 4 }, (_, k) => ({ id: 'v' + k, mimeType: 'image/jpeg', size: 2e6, path: 'Library/Ambience' })),
    ...Array.from({ length: 4 }, (_, k) => ({ id: 'd' + k, mimeType: 'image/jpeg', size: 2e6, path: 'F&B' })),
    { id: 'poster', mimeType: 'image/jpeg', size: 1e6, path: 'Monthly event artwork' },
    { id: 'huge', mimeType: 'video/mp4', size: 5e8, path: 'People' }];
  const w = PD.want({ crowd: 3, venue: 1, drinks: 2, girls: true });
  const picked = PD.pick(files, w, { seed: 5, avoid: new Set(['c0', 'c1']) });
  assert.ok(!picked.some(p => p.id === 'poster' || p.id === 'huge'));
  assert.ok(!picked.some(p => p.id === 'c0' || p.id === 'c1'));
  assert.equal(picked.filter(p => p.want === 'crowd').length, 6);
  assert.ok(picked.filter(p => p.want === 'crowd').every(p => p.girls));
  assert.equal(PD.want({ crowd: 50 }).crowd, PD.MAX_TOTAL);
  assert.equal(PD.want({}), null);
});

test('Drive loading drops DJ/performer clips, wrong subjects and fails closed when the check cannot run', async () => {
  const cands = [{ id: 'a', video: true, want: 'crowd' }, { id: 'dj', video: true, want: 'crowd' }, { id: 'nock', video: true, want: 'crowd' },
    { id: 'food', video: false, want: 'drinks' }, { id: 'drink', video: false, want: 'drinks' }, { id: 'b', video: true, want: 'crowd' }];
  const removed = [];
  const deps = { download: async c => c.id, probe: async () => ({ duration: 10 }), remove: async f => removed.push(f), frame: async f => f, sleep: async () => {},
    performer: async frames => frames[0] === 'dj' ? frames.map((_, k) => k === 2) : frames[0] === 'nock' ? null : frames.map(() => false),
    tag: async th => [th[0] === 'food' ? 'food' : th[0] === 'drink' ? 'drink' : 'crowd'], girls: async () => [true] };
  const r = await PD.load(cands, { crowd: 2, drinks: 1 }, '/tmp', deps);
  assert.deepEqual(r.media.map(m => m.path), ['a', 'drink', 'b']);
  assert.deepEqual(removed.sort(), ['dj', 'food', 'nock']);
  assert.match(r.notes.join(' '), /3 file\(s\) skipped/);
});

test('sequence: AI open first, owner clips spread through Drive footage, AI end last', () => {
  const order = PD.sequence({ owner: [0], drive: [1, 2, 3, 4], ai: [{ i: 5, at: 'open' }, { i: 6, at: 'end' }, { i: 7, at: 'mid' }] });
  assert.equal(order[0], 5); assert.equal(order.at(-1), 6);
  assert.ok(order.includes(0) && order.indexOf(0) > 1 && order.indexOf(0) < order.length - 1);
  assert.equal(new Set(order).size, 8);
});

test('held AI shots keep their full time and the promo length is unchanged', () => {
  const media = [0, 1, 2, 3, 4].map(i => ({ i, video: true, duration: i === 0 ? 8 : 12 }));
  const a = P.timeline(media, { look: 'fast', order: [0, 1, 2, 3, 4] });
  const b = P.timeline(media, { look: 'fast', order: [0, 1, 2, 3, 4], hold: { 0: 3 } });
  assert.equal(a.duration, b.duration);
  const first = b.shots.find(s => s.kind === 'footage' && s.source === 0);
  assert.ok(first.beats * b.beat >= 2.8);
});

test('AI shots play once at their planned place; real footage fills the extra moments', () => {
  const v = (i, d) => ({ i, video: true, duration: d });
  const media = [v(0, 3), v(1, 60), v(2, 40), v(3, 30), v(4, 50), { i: 5, video: false }, v(6, 8), v(7, 8), v(8, 8)];
  const order = PD.sequence({ owner: [0], drive: [1, 2, 3, 4, 5], ai: [{ i: 6, at: 'open' }, { i: 7, at: 'mid' }, { i: 8, at: 'end' }] });
  const t = P.timeline(media, { look: 'fast', order, hold: { 6: 2.4, 7: 2.4, 8: 4.5 }, length: 26 });
  const foot = t.shots.filter(s => s.kind === 'footage').map(s => s.source);
  for (const i of [6, 7, 8]) assert.equal(foot.filter(x => x === i).length, 1);
  assert.equal(foot[0], 6); assert.equal(foot.at(-1), 8);
  assert.ok(foot.indexOf(7) > 2 && foot.indexOf(7) < foot.length - 3);
  const host = t.shots.find(s => s.source === 8);
  assert.ok(host.beats * t.beat >= 4.3);
  // Full-AI: each scene once, in order, the host line last.
  const all = [0, 1, 2, 3].map(i => v(i, 8));
  const f = P.timeline(all, { look: 'cinematic', order: [0, 1, 2, 3], hold: { 0: 6, 1: 6, 2: 6, 3: 4.5 }, length: 24 });
  assert.deepEqual(f.shots.filter(s => s.kind === 'footage').map(s => s.source), [0, 1, 2, 3]);
});
