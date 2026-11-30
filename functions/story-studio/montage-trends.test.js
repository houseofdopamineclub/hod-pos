'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('node:fs/promises'); const os = require('node:os'); const path = require('node:path');
const { spawnSync } = require('node:child_process');
const sharp = require('sharp');
const c = require('./core'); const r = require('./render'); const trends = require('./trends');
const ffmpeg = process.env.STORY_FFMPEG_PATH || require('ffmpeg-static');
const set = { rightsConfirmed: true };
test('montage selects 2-3 undated sources, never dated promos or posters', () => {
  const files = [{ id: 'v1aaaaaaaaaa', name: 'crowd.mp4', mimeType: 'video/mp4', path: 'Archive' },
    { id: 'v2aaaaaaaaaa', name: 'promo.mp4', mimeType: 'video/mp4', path: 'Events/2026-01-03' },
    { id: 'p1aaaaaaaaaa', name: 'bar.jpg', mimeType: 'image/jpeg', path: 'Archive' },
    { id: 'p2aaaaaaaaaa', name: 'poster.jpg', mimeType: 'image/jpeg', path: 'Archive' }];
  const m = c.selectMontage(files, set).items;
  assert.deepEqual(m.map(x => x.id).sort(), ['p1aaaaaaaaaa', 'v1aaaaaaaaaa']);
  assert.equal(c.selectMontage(files, { rightsConfirmed: false }).items.length, 0);
  const pick = c.selectFootage('2026-01-01', [], files.slice(2, 3), set);
  assert.equal(pick.montage.length, 0); assert.match(pick.reason, /montage needs 2/);
});
test('ffmpeg renders a genuine synthetic 2-source montage', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-'));
  const v = path.join(dir, 'a.mp4'), p = path.join(dir, 'b.png'), o = path.join(dir, 'ov.png'), out = path.join(dir, 'out.mp4');
  assert.equal(spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30', '-t', '2', '-pix_fmt', 'yuv420p', v]).status, 0);
  await sharp({ create: { width: 400, height: 300, channels: 3, background: '#a03050' } }).png().toFile(p);
  await sharp({ create: { width: 1080, height: 1920, channels: 4, background: '#00000000' } }).png().toFile(o);
  await r.command(ffmpeg, r.montageArgs([{ path: v, video: true }, { path: p, video: false }], o, out, {}, 1));
  const probe = spawnSync(ffmpeg, ['-i', out], { encoding: 'utf8' }).stderr;
  assert.match(probe, /1080x1920/); assert.match(probe, /Duration: 00:00:0[12]/); assert.doesNotMatch(probe, /Audio:/);
  assert.throws(() => r.montageArgs([{ path: v, video: true }], o, out, {}), /2-3/);
  await fs.rm(dir, { recursive: true, force: true });
});
const grounded = (json, chunks) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] }, groundingMetadata: { groundingChunks: chunks } }] });
test('trend extraction requires citations and freshness', () => {
  const ch = [{ web: { uri: 'https://example.org/a', title: 'Site' } }];
  const good = { references: [{ title: 'Photo dump recap', observedDate: '2026-01-10', source: 1 }], adaptation: { title: 'Last night, in frames', body: 'Your camera roll from HOD.', format: 'photo dump' } };
  const out = trends.extract(grounded(good, ch), '2026-01-12');
  assert.equal(out.references[0].url, 'https://example.org/a'); assert.equal(out.adaptation.title, 'LAST NIGHT, IN FRAMES');
  assert.equal(trends.extract(grounded(good, []), '2026-01-12'), null);
  assert.equal(trends.extract(grounded({ ...good, references: [{ ...good.references[0], observedDate: '2025-11-01' }] }, ch), '2026-01-12'), null);
  assert.equal(trends.extract(grounded({ ...good, references: [{ ...good.references[0], source: 4 }] }, ch), '2026-01-12'), null);
  assert.equal(trends.story({ references: [] }, {}), null);
});
test('trend discovery uses grounded search with injected client and caches daily', async () => {
  let body; const f = async (url, o) => url.includes('metadata') ? { ok: true, json: async () => ({ access_token: 't' }) }
    : (body = JSON.parse(o.body), { ok: true, json: async () => grounded({ references: [] }, []) });
  const rows = new Map(); const db = { doc: k => ({ get: async () => ({ exists: rows.has(k), data: () => rows.get(k) }), set: async v => rows.set(k, v) }) };
  const t = await trends.forDate(db, 'root', '2026-01-12', { fetchImpl: f });
  assert.deepEqual(body.tools, [{ googleSearch: {} }]); assert.equal(t.references.length, 0); assert.equal(rows.size, 1);
  let calls = 0; await trends.forDate(db, 'root', '2026-01-12', { fetchImpl: async () => { calls++; } }); assert.equal(calls, 0);
});
test('settings default to the two requested reviewers without consent', () => {
  const s = c.settings({});
  assert.deepEqual(s.reviewers, [{ phone: '919611111261', consent: false }, { phone: '919611111126', consent: false }]);
  assert.equal(s.notifyEnabled, false);
});
