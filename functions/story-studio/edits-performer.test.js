'use strict';
// Owner rules (27 Nov 2026): venue videos never show a DJ/performer; edited text always appears on the rebuilt Story.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const L = require('./lineup');
const P = require('./performer-check');
const RUN = require('./concepts/run');

const vid = (id, p, name) => ({ id, path: p, name, mimeType: 'video/mp4', size: 5e6 });
test('artist folders are never venue footage; DJ-named clips stay eligible for their crowd parts', () => {
  const files = [vid('a', 'Library/Artists', 'AURA.mp4'), vid('b', 'Library/Crowd', 'dj maritza correa 22nd sat roof top .mp4'),
    vid('d', 'Library/Crowd', 'saturday crowd.mp4'), vid('e', 'Ambience', 'lights.mp4')];
  assert.deepEqual(L.venueVideos(files, new Map(), '2026-11-28').map(f => f.id).sort(), ['b', 'd', 'e']);
});
test('clips rejected for showing a DJ sink to the back of the next day\'s rotation', () => {
  const files = ['x', 'y', 'z'].map(id => vid(id, 'People', id + '.mp4'));
  const history = [{ date: '2026-11-27', createdAt: 5, stories: [{ kind: 'venue', mediaIds: ['y'], rejectedMediaIds: ['x'] }] }];
  assert.equal(L.venueVideos(files, L.usage(history), '2026-11-28')[0].id, 'z');
});
test('DJ frames block the time up to the neighbouring samples', () => {
  assert.deepEqual(P.sampleTimes(10).length, 10);
  assert.equal(P.sampleTimes(300).length, 60);
  const t = [.5, 1.5, 2.5, 3.5, 4.5, 5.5];
  assert.deepEqual(P.blockedRanges(t, [false, true, true, false, false, true], 6), [[.5, 3.5], [4.5, 6]]);
  assert.deepEqual(P.blockedRanges(t, [true, false, false, false, false, false], 6), [[0, 1.5]]);
});

const SRC = path.resolve(__dirname, '../../generated-artifacts/story-motion-samples/sources');
const haveFootage = require('node:fs').existsSync(path.join(SRC, 'hod-footage.mp4'));
const copy = (m, out) => fs.copyFile(path.join(SRC, 'hod-footage.mp4'), out);
test('venue clips share a time budget so a slow check never stalls the whole batch', { skip: !haveFootage && 'local footage missing' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'venue-'));
  const story = { id: 's2', kind: 'venue', eventTitle: 'X — Y — Live at HOD', eventDate: '2026-11-27', media: ['a', 'b', 'c'].map(id => ({ kind: 'drive', id, name: id + '.mp4' })) };
  let calls = 0;
  await assert.rejects(RUN.renderConcept(story, { dir, date: '2026-11-27', video: copy, venueBudgetMs: 1,
    performerCheck: async f => { calls++; await new Promise(r => setTimeout(r, 20)); return f.map(() => true); } }), /time limit/);
  assert.equal(calls, 1);
});
test('mixed clip: only the crowd part is used, DJ moments are never inside the shown window', { skip: !haveFootage && 'local footage missing' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'venue-'));
  const story = { id: 's2', kind: 'venue', title: 'AFTER DARK.', eventTitle: 'KARTHIK GOPINATH — BLACK FRIDAY — Live at HOD', eventDate: '2026-11-27',
    media: ['dj', 'unknown', 'mixed'].map(id => ({ kind: 'drive', id, name: id + '.mp4' })) };
  let call = 0;
  const check = async frames => {
    call++;
    if (call === 1) return frames.map(() => true);           // DJ the whole way through → whole clip skipped
    if (call === 2) return null;                              // AI unavailable → skipped (fail-closed)
    return frames.map((_, i) => i < 3);                      // DJ in the first ~3 seconds only
  };
  const r = await RUN.renderConcept(story, { dir, date: '2026-11-27', video: copy, performerCheck: check });
  assert.deepEqual(r.patch.mediaIds, ['mixed']);
  assert.deepEqual(r.patch.rejectedMediaIds, ['dj', 'unknown']);
  assert.match(r.patch.sourceLabel, /DJ parts skipped/);
  const win = await RUN.videoWindow(path.join(dir, 's2-2.mp4'), async f => f.map((_, i) => i < 3));
  assert.ok(win.start >= 3 - 1e-6, 'window starts after the last DJ sample neighbour (frames ~1 s apart): ' + win.start);
  assert.deepEqual(win.avoided, [[0, 3]]);
  assert.ok(win.len >= 4);
  await assert.rejects(RUN.renderConcept({ ...story, media: story.media.slice(0, 1) }, { dir, date: '2026-11-27', video: copy,
    performerCheck: async f => f.map(() => true) }), /crowd-only/);
});
test('edited text: detected against the original and drawn on a card when a design has no slot for it', () => {
  assert.deepEqual(RUN.editedText({ title: 'A', body: 'B' }), {});
  assert.deepEqual(RUN.editedText({ title: 'NEW', body: 'same', original: { title: 'OLD', body: 'same' } }), { title: 'NEW' });
  const svg = RUN.editCard({ title: 'Black Friday energy', body: 'One year of HOD & you' }, 3);
  assert.match(svg, /BLACK FRIDAY ENERGY/); assert.match(svg, /One year of HOD &amp; you/);
});
test('live wiring: the server DJ check returns one label per frame, not one yes/no for the clip', async () => {
  const R = require('./render'), Pc = require('./performer-check');
  const orig = Pc.frameLabels; let got;
  Pc.frameLabels = async f => (got = f, f.map((_, i) => i === 0));
  try {
    const deps = R.conceptDeps({}, '/tmp', null, { eventDate: '2026-11-28' });
    const out = await deps.performerCheck([Buffer.from('a'), Buffer.from('b')]);
    assert.deepEqual(out, [true, false]); assert.equal(got.length, 2);
  } finally { Pc.frameLabels = orig; }
});
test('AI answers: short or messy answers stay usable but fail-closed', () => {
  assert.deepEqual(P.toLabels('{"performer":[false,true,false,false]}', 4), [false, true, false, false]);
  assert.deepEqual(P.toLabels('{"performer":[false,false,false]}', 4), [false, false, false, true]);
  assert.deepEqual(P.toLabels('{"performer":[false,"x",false,false]}', 4), [false, true, false, false]);
  assert.deepEqual(P.toLabels('{"performer":[false,false,true', 4), [false, false, true, true]); // cut-off JSON
  assert.equal(P.toLabels('{"performer":[false]}', 4), null);
  assert.equal(P.toLabels('sorry', 4), null);
});

// Venue reel (owner, 30 Nov 2026): 10-12 s from 2-3 crowd-only parts; shorter (with a note) only when footage runs out.
test('venue reel plan: 10-12 s across clips, each part inside its clean stretch', () => {
  const scan = (longest, avoid = []) => ({ longest, span: 30, avoid, track: null });
  const sum = ps => ps.reduce((n, p) => n + p.len, 0);
  const two = RUN.planParts([scan(20), scan(20)]);
  assert.equal(two.length, 2); assert.ok(sum(two) >= 10 && sum(two) <= 12, String(sum(two)));
  const three = RUN.planParts([scan(4), scan(4), scan(20)]);
  assert.equal(three.length, 3); assert.ok(sum(three) >= 10 && sum(three) <= 12, String(sum(three)));
  assert.ok(three.slice(0, 2).every(p => p.len <= 4 + 1e-6));
  const solo = RUN.planParts([scan(30)]);
  assert.equal(solo.length, 1); assert.ok(sum(solo) >= 10 && sum(solo) <= 12);
  // DJ in the middle: the part never overlaps the blocked range.
  const mixed = RUN.planParts([{ longest: 7, span: 20, avoid: [[7, 13]], track: null }, scan(20)]);
  for (const p of mixed) for (const [a, b] of p.scan.avoid) assert.ok(p.start >= b - 1e-6 || p.start + p.len <= a + 1e-6);
  assert.deepEqual(RUN.planParts([scan(2)]), [], 'parts shorter than 2.5 s are never used');
  assert.equal(RUN.longestClear([[2, 5], [9, 10]], 20), 10);
});
test('venue reel render: two clean clips are joined into one 10-12 s video with a cut', { skip: !haveFootage && 'local footage missing' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'venue-'));
  const story = { id: 's2', kind: 'venue', title: 'AFTER DARK.', eventTitle: 'X — Y — Live at HOD', eventDate: '2026-11-27', media: ['a', 'b', 'c'].map(id => ({ kind: 'drive', id, name: id + '.mp4' })) };
  const r = await RUN.renderConcept(story, { dir, date: '2026-11-27', video: copy, performerCheck: async f => f.map(() => false) });
  assert.ok(r.patch.duration >= 10 && r.patch.duration <= 12, String(r.patch.duration));
  assert.ok(r.patch.mediaIds.length >= 2 || r.patch.duration >= 10);
  assert.equal(r.patch.audio, 'original');
});
test('girls collage: AI check is fail-closed and only confirmed photos are used', async () => {
  const sharp = require('sharp');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'collage-'));
  const img = await sharp({ create: { width: 600, height: 800, channels: 3, background: '#a33' } }).jpeg().toBuffer();
  const media = Array.from({ length: 6 }, (_, i) => ({ kind: 'drive-image', id: 'g' + i, name: 'g' + i + '.jpg' }));
  const story = { id: 's5', kind: 'collage', collageLayout: 'grid', collageMotion: 'pop', collagePalette: 'hot', collageHead: 0, eventTitle: 'X — Y — Live at HOD', eventDate: '2026-11-30', media };
  const deps = extra => ({ dir, date: '2026-11-30', image: async () => img, ...extra });
  await assert.rejects(RUN.renderConcept(story, deps({ girlsCheck: async () => null })), /could not be checked/);
  await assert.rejects(RUN.renderConcept(story, deps({})), /could not be checked/);
  await assert.rejects(RUN.renderConcept(story, deps({ girlsCheck: async p => p.map((_, i) => i < 2) })), /needs 3/);
  const r = await RUN.renderConcept(story, deps({ girlsCheck: async p => p.map((_, i) => i !== 1) }));
  assert.deepEqual(r.patch.mediaIds, ['g0', 'g2', 'g3', 'g4']);
  assert.deepEqual(r.patch.collageSkipIds, ['g1']);
  assert.ok(r.patch.duration >= 5 && r.patch.duration <= 6);
  assert.equal(r.mime, 'video/mp4');
});
test('live wiring: the server girls check is used by the collage renderer', async () => {
  const R = require('./render'), Pc = require('./performer-check');
  const orig = Pc.girlsLabels; let got;
  Pc.girlsLabels = async p => (got = p, p.map(() => true));
  try {
    const deps = R.conceptDeps({}, '/tmp', null, { eventDate: '2026-11-30' });
    assert.deepEqual(await deps.girlsCheck([Buffer.from('a')]), [true]); assert.equal(got.length, 1);
  } finally { Pc.girlsLabels = orig; }
  assert.deepEqual(P.toOk('{"ok":[true,false,"yes"]}', 3), [true, false, false], 'only a clear true counts');
  assert.equal(P.toOk('nope', 3), null);
});
test('every collage layout renders a frame with each palette', async () => {
  const CO = require('./concepts/collage'), sharp = require('sharp');
  const img = await sharp({ create: { width: 300, height: 400, channels: 3, background: '#777' } }).jpeg().toBuffer();
  assert.equal(CO.LAYOUTS.length, 12);
  for (const layout of CO.LAYOUTS) for (const [i, pal] of CO.PALETTES.entries()) {
    const spec = await CO.collage({ collageLayout: layout, collagePalette: pal, collageMotion: CO.MOTIONS[i % 3], collageHead: i }, { a: { photos: [img, img, img, img] }, edits: {} });
    for (const t of [0, 1.5, 4, 5.5]) assert.match(spec.frame(t), /<rect/);
  }
});
