'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Stub Firebase modules so the handler loads without the Functions runtime.
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'firebase-functions') {
    const chain = { region: () => chain, runWith: () => chain, https: { onRequest: fn => fn } };
    return chain;
  }
  if (request === 'firebase-admin') return { auth: () => ({}), firestore: () => { throw new Error('no db'); } };
  return originalLoad.call(this, request, ...rest);
};
const { __test } = require('./handler');
const core = require('./core');
Module._load = originalLoad;

function fakeDb(events) {
  const docs = new Map();
  const doc = path => ({
    path,
    async get() { return { exists: docs.has(path), data: () => docs.get(path) }; },
    async set(value) { docs.set(path, JSON.parse(JSON.stringify(value))); },
    async delete() { docs.delete(path); },
    async update(value) { docs.set(path, { ...docs.get(path), ...value }); },
  });
  return {
    docs,
    doc,
    collection(name) {
      if (name === 'events') {
        const filters = [];
        const q = {
          where(field, op, value) { filters.push([op, value]); return q; },
          limit() { return q; },
          async get() {
            const rows = events.filter(e => filters.every(([op, v]) => (op === '>=' ? e.date >= v : e.date <= v)));
            return { size: rows.length, docs: rows.map(e => ({ id: e.id, data: () => e })) };
          },
        };
        return q;
      }
      const filters = [];
      const q = {
        doc: id => doc(name + '/' + id),
        where(field, op, value) { filters.push([field, op, value]); return q; },
        limit() { return q; },
        async get() {
          const rows = [...docs.entries()].filter(([k]) => k.startsWith(name + '/')).map(([, v]) => v)
            .filter(v => filters.every(([f, op, x]) => (op === '>=' ? v[f] >= x : v[f] <= x)));
          return { size: rows.length, docs: rows.map(v => ({ data: () => v })) };
        },
      };
      return q;
    },
    async runTransaction(fn) {
      return fn({ get: ref => ref.get(), set: (ref, value) => ref.set(value) });
    },
  };
}

function call(handler, body, headers = { origin: 'https://pos.hodclub.in' }) {
  return new Promise(resolve => {
    const res = {
      statusCode: 200, headers: {},
      set(k, v) { this.headers[k] = v; return this; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); },
      send() { resolve({ status: this.statusCode, body: null }); },
    };
    handler({ method: 'POST', headers, body }, res);
  });
}

const poster = 'https://firebasestorage.googleapis.com/v0/b/x/o/p.jpg';
const events = [
  { id: 'fri', title: 'Friday', date: '2026-11-06', image: poster },
  { id: 'oct', title: 'October', date: '2026-10-30', image: poster },
];

test('non-Boss callers and foreign origins are refused', async () => {
  const db = fakeDb(events);
  const handler = __test.makeHandler({ db: () => db, isBoss: async () => false });
  assert.equal((await call(handler, { action: 'getSettings' })).status, 403);
  const boss = __test.makeHandler({ db: () => db, isBoss: async () => ({ uid: 'b' }) });
  const foreign = await call(boss, { action: 'getSettings' }, { origin: 'https://evil.example' });
  assert.deepEqual([foreign.status, foreign.body.error], [403, 'forbidden_origin']);
});

test('settings save validates and preview plans only the selected month', async () => {
  const db = fakeDb(events);
  const listed = [];
  const handler = __test.makeHandler({
    db: () => db, isBoss: async () => ({ uid: 'boss1' }),
    now: () => core.istMs('2026-11-01', '09:00'),
    listFiles: async folder => {
      listed.push(folder.folderId);
      return [
        { id: 's', name: 'INSTA STORY.jpg', mimeType: 'image/jpeg', folderName: '6 NOV FRI' },
        { id: 'r', name: 'REEL.mp4', mimeType: 'video/mp4', folderName: '6 NOV FRI' },
      ];
    },
  });
  const initial = await call(handler, { action: 'getSettings' });
  assert.equal(initial.body.metaConnected, false);
  const bad = await call(handler, { action: 'saveSettings', settings: { ...initial.body.settings, monthlyCap: -5 } });
  assert.deepEqual([bad.status, bad.body.error], [400, 'invalid_monthly_cap']);
  const settings = { ...initial.body.settings, driveFolders: { '2026-11': 'https://drive.google.com/drive/folders/1I9erMWr7m6HwCWHttRpX6b85SUYtqTmb' } };
  assert.equal((await call(handler, { action: 'saveSettings', settings })).status, 200);
  assert.equal(db.docs.get('private_meta_ads/settings').updatedBy, 'boss1');
  const preview = await call(handler, { action: 'preview', month: '2026-11' });
  assert.equal(preview.status, 200);
  assert.deepEqual(listed, ['1I9erMWr7m6HwCWHttRpX6b85SUYtqTmb']);
  assert.deepEqual(preview.body.plan.events.map(e => e.eventId), ['fri']);
  assert.deepEqual(preview.body.plan.events[0].ads.map(a => a.kind), ['post', 'reel']);
  assert.equal(preview.body.drive.fromCache, false);

  // Second preview (or next day) reuses the saved Drive list; Re-check scans again.
  const again = await call(handler, { action: 'preview', month: '2026-11' });
  assert.equal(again.body.drive.fromCache, true);
  assert.equal(listed.length, 1);
  assert.deepEqual(again.body.plan.events[0].ads.map(a => a.kind), ['post', 'reel']);
  const fresh = await call(handler, { action: 'preview', month: '2026-11', refreshDrive: true });
  assert.equal(fresh.body.drive.fromCache, false);
  assert.equal(listed.length, 2);

  // A different folder link is never served from the old list.
  const moved = { ...settings, driveFolders: { '2026-11': 'https://drive.google.com/drive/folders/1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } };
  await call(handler, { action: 'saveSettings', settings: moved });
  const other = await call(handler, { action: 'preview', month: '2026-11' });
  assert.equal(other.body.drive.fromCache, false);
  assert.equal(listed.length, 3);
});

test('Drive failures surface as safe codes without upstream details', async () => {
  const db = fakeDb(events);
  await db.doc('private_meta_ads/settings').set({ ...core.mergeSettings(null), driveFolders: { '2026-11': 'https://drive.google.com/drive/folders/1I9erMWr7m6HwCWHttRpX6b85SUYtqTmb' } });
  const handler = __test.makeHandler({
    db: () => db, isBoss: async () => ({ uid: 'b' }),
    listFiles: async () => { throw new core.PlanError('drive_access_denied', 'x', 403); },
  });
  const res = await call(handler, { action: 'preview', month: '2026-11' });
  assert.deepEqual([res.status, res.body], [403, { ok: false, error: 'drive_access_denied' }]);
  const unknown = __test.publicError(new Error('secret upstream body'));
  assert.deepEqual(unknown, { code: 'service_unavailable', status: 503 });
});

test('daily quota stops runaway callers', async () => {
  const db = fakeDb(events);
  const handler = __test.makeHandler({ db: () => db, isBoss: async () => ({ uid: 'b' }), now: () => 0 });
  await db.collection('private_meta_ads_quotas').doc('b').set({ period: 0, count: 300 });
  const res = await call(handler, { action: 'getSettings' });
  assert.deepEqual([res.status, res.body.error], [429, 'rate_limited']);
});

test('recursive Drive listing records each file with its event folder name', async () => {
  const tree = {
    root: [{ id: 'wk', name: 'WEEK 1', mimeType: 'application/vnd.google-apps.folder' }],
    wk: [{ id: 'ev', name: '6 NOV FRI', mimeType: 'application/vnd.google-apps.folder' }],
    ev: [{ id: 'f1', name: 'INSTA STORY.jpg', mimeType: 'image/jpeg' }],
  };
  const drive = { files: { list: async ({ q }) => ({ data: { files: tree[q.split("'")[1]] || [] } }) } };
  const files = await __test.listCreativeFiles(drive, { folderId: 'root', resourceKey: '' });
  assert.deepEqual(files, [{ id: 'f1', name: 'INSTA STORY.jpg', mimeType: 'image/jpeg', folderName: '6 NOV FRI', width: undefined, height: undefined }]);
});

test('metaCheck is Boss-only and returns the read-only summary', async () => {
  const db = fakeDb(events);
  const summary = { connected: true };
  const refused = __test.makeHandler({ db: () => db, isBoss: async () => false, metaCheck: async () => summary });
  assert.equal((await call(refused, { action: 'metaCheck' })).status, 403);
  const boss = __test.makeHandler({ db: () => db, isBoss: async () => ({ uid: 'b' }), metaCheck: async () => summary });
  const r = await call(boss, { action: 'metaCheck' });
  assert.deepEqual([r.status, r.body], [200, { ok: true, meta: summary }]);
});

const OPTIONS = {
  postBudget: 500, reelBudget: 3000, startDaysBefore: 3, endTime: '22:00', reelAllDays: false,
  copy: { headline: 'DJ X LIVE AT HOD | SLAY', primaryText: 'Fixed typo\n🎧 X', description: 'Guestlist closes 9 PM' },
};

test('publish uses the card choices, records once, and pause/delete only touch recorded campaigns', async () => {
  const future = [{ id: 'nov7', title: 'Slay Saturday', date: '2026-11-07', image: poster }];
  const db = fakeDb(future);
  await db.doc('private_meta_ads/settings').set({ ...core.mergeSettings(null), driveFolders: { '2026-11': 'https://drive.google.com/drive/folders/1I9erMWr7m6HwCWHttRpX6b85SUYtqTmb' } });
  let published = null;
  let count = 0;
  const deleted = [];
  const statuses = [];
  const handler = __test.makeHandler({
    db: () => db, isBoss: async () => ({ uid: 'b' }), now: () => Date.parse('2026-10-23T00:00:00+05:30'),
    listFiles: async () => [{ id: 'r', name: 'REEL.mp4', mimeType: 'video/mp4', folderName: '7 NOV SAT' }],
    publishLive: async event => { count++; published = event; return { campaignId: '120001', adsetId: '120002', reelAdsetId: '120004', ads: [{ kind: 'post', id: '120003' }], warnings: [] }; },
    deleteCampaign: async id => { deleted.push(id); },
    setCampaignStatus: async (id, st) => { statuses.push([id, st]); },
  });
  const bad = await call(handler, { action: 'publish', eventId: 'nov7', date: '2026-11-07', options: { ...OPTIONS, postBudget: 50 } });
  assert.deepEqual([bad.status, bad.body.error], [400, 'invalid_event_budget']);
  const first = await call(handler, { action: 'publish', eventId: 'nov7', date: '2026-11-07', options: OPTIONS });
  assert.equal(first.body.live.state, 'created');
  assert.equal(published.budget, 500);
  assert.equal(published.reelBudget, 3000);
  assert.deepEqual(published.reelDays, ['sun', 'fri', 'sat']);
  assert.equal(published.copy.primaryText, 'Fixed typo\n🎧 X');
  assert.equal(published.start, '2026-11-04T00:00:00+05:30');
  assert.equal(published.end, '2026-11-07T22:00:00+05:30');
  const again = await call(handler, { action: 'publish', eventId: 'nov7', date: '2026-11-07', options: OPTIONS });
  assert.equal(again.body.live.alreadyExisted, true);
  assert.equal(count, 1);
  // Edits are remembered for the next preview.
  const preview = await call(handler, { action: 'preview', month: '2026-11' });
  assert.equal(preview.body.plan.events[0].draft.copy.primaryText, 'Fixed typo\n🎧 X');
  const list = await call(handler, { action: 'liveList', month: '2026-11' });
  assert.equal(list.body.live.length, 1);
  const pause = await call(handler, { action: 'liveStatus', eventId: 'nov7', date: '2026-11-07', status: 'PAUSED' });
  assert.deepEqual([pause.body.changed, statuses], [true, [['120001', 'PAUSED']]]);
  const missing = await call(handler, { action: 'liveDelete', eventId: 'other', date: '2026-11-07' });
  assert.equal(missing.status, 404);
  const del = await call(handler, { action: 'liveDelete', eventId: 'nov7', date: '2026-11-07' });
  assert.deepEqual([del.body.deleted, deleted], [true, ['120001']]);
  const notReady = await call(handler, { action: 'publish', eventId: 'nope', date: '2026-11-07', options: OPTIONS });
  assert.deepEqual([notReady.status, notReady.body.error], [409, 'test_event_not_ready']);
});

test('a Meta refusal is reported and frees the event for another try', async () => {
  const publish = require('./publish');
  const db = fakeDb([{ id: 'nov7', title: 'Slay Saturday', date: '2026-11-07', image: poster }]);
  let tries = 0;
  const handler = __test.makeHandler({
    db: () => db, isBoss: async () => ({ uid: 'b' }), now: () => Date.parse('2026-10-23T00:00:00+05:30'),
    listFiles: async () => [],
    publishLive: async () => { tries++; throw new publish.PublishError('adset', 'Invalid parameter'); },
  });
  const r = await call(handler, { action: 'publish', eventId: 'nov7', date: '2026-11-07', options: OPTIONS });
  assert.deepEqual([r.body.live.state, r.body.live.step], ['failed', 'adset']);
  await call(handler, { action: 'publish', eventId: 'nov7', date: '2026-11-07', options: OPTIONS });
  assert.equal(tries, 2);
});

test('reel every day: big-artist weekday events can run the reel on Wed/Thu', () => {
  const plan = core.buildMonthPlan({ monthKey: '2026-11', events: [{ id: 'w', title: 'Big', date: '2026-11-04', image: poster }],
    settings: core.mergeSettings(null), creatives: { byDate: { '2026-11-04': { reel: { fileId: 'r', name: 'R.mp4' } } }, warnings: [] },
    nowMs: core.istMs('2026-10-23', '09:00') });
  const ev = plan.events[0];
  assert.equal(ev.reelBudget, 3000);
  const weekend = core.buildPublishEvent(ev, { ...OPTIONS, startDaysBefore: 2 }, core.mergeSettings(null), core.istMs('2026-10-23', '09:00'));
  assert.deepEqual(weekend.ads.map(a => a.kind), ['post']);
  assert.match(weekend.warnings[0], /no reel days/);
  const all = core.buildPublishEvent(ev, { ...OPTIONS, startDaysBefore: 2, reelAllDays: true }, core.mergeSettings(null), core.istMs('2026-10-23', '09:00'));
  assert.deepEqual(all.ads.map(a => a.kind), ['post', 'reel']);
  assert.equal(all.reelDays.length, 7);
  const noReel = core.buildPublishEvent(ev, { ...OPTIONS, reelBudget: 0, reelAllDays: true }, core.mergeSettings(null), core.istMs('2026-10-23', '09:00'));
  assert.equal(noReel.reelBudget, 0);
});
