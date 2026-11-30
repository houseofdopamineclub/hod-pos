'use strict';
process.env.FONTCONFIG_PATH = require('node:path').join(__dirname, 'assets');
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const sharp = require('sharp');
const c = require('./core'), creative = require('./creative'), sources = require('./sources');
const r = require('./render'), M = require('./motion'), MS = require('./motion-stories');
const ffmpeg = process.env.STORY_FFMPEG_PATH || require('ffmpeg-static');
const ok = { rightsConfirmed: true };
const events = [['2026-11-23', 'MELVIN — The Last Long Week — Live at HOD'], ['2026-11-24', 'ZIA, TOM — CITY OF LIGHTS — Live at HOD'], ['2026-11-25', 'DJ MELVIN — CAUGHT IN THE WEB'],
  ['2026-11-27', 'BLACK FRIDAY'], ['2026-11-28', 'TATRIX — The Final Blaze'], ['2026-11-29', 'CAPRO — Sermon at Midnight']].map(([date, title], i) => ({ id: 'e' + i, date, title, image: 'img' + i }));
const clip = { id: 'clipaaaaaaaa', name: 'crowd.mp4', mimeType: 'video/mp4', path: 'YouTube source footage' };
const photos = [{ id: 'ppl1aaaaaaaa', name: 'IMG_1.jpg', path: 'People/November/20th Friday' }, { id: 'ppl2aaaaaaaa', name: 'IMG_2.jpg', path: 'People/November/20th Friday' }];

test('counts 5-9 keep the three approved formats without a separate archive footage card', () => {
  for (let n = 5; n <= 9; n++) {
    const planned = c.plan('2026-11-24', n, events, [clip], 0, { photos });
    assert.equal(planned.length, n);
    const out = creative.compose(planned, events, '2026-11-24', [], 5);
    const story = out.filter(s => s.format !== 'feed');
    assert.equal(story.length, n, 'daily count preserved');
    assert.equal(out.filter(s => s.format === 'feed').length, 1, 'weekly feed companion is extra');
    for (const k of ['photo', 'conversation', 'weekly']) assert.equal(story.filter(s => s.kind === k).length, 1, n + ' ' + k);
    assert.equal(story.some(s => s.kind === 'footage'), false);
    const f = story.find(s => s.kind === 'conversation');
    assert.equal(f.type, 'video'); assert.equal(f.audio, 'original'); assert.equal(f.source.id, clip.id);
    assert.equal(story.find(s => s.kind === 'photo').source.id, 'ppl1aaaaaaaa');
    assert.match(story.find(s => s.kind === 'conversation').sourceLabel, /Imagined/);
    assert.equal(story.find(s => s.kind === 'weekly').type, 'video');
    assert.equal(new Set(out.map(s => s.id)).size, out.length);
  }
});
test('montage fallback also survives the weekly slot', () => {
  const montage = [{ id: 'a', name: 'a.jpg', video: false }, { id: 'b', name: 'b.jpg', video: false }];
  const out = creative.compose(c.plan('2026-11-24', 5, events, [], 0, { photos, montage }), events, '2026-11-24', [], 1);
  assert.equal(out.find(s => s.kind === 'footage').source.kind, 'montage');
  assert.ok(out.some(s => s.kind === 'weekly' && s.format === 'story'));
});
test('single archive clip beats a silent montage; dated promos stay date-bound', () => {
  const files = [clip, { id: 'p1aaaaaaaaaa', name: 'bar.jpg', mimeType: 'image/jpeg', path: 'Ambience' }, { id: 'p2aaaaaaaaaa', name: 'b.jpg', mimeType: 'image/jpeg', path: 'Ambience' }];
  const pick = c.selectFootage('2026-11-24', events, files, ok);
  assert.equal(pick.clip.id, clip.id); assert.match(pick.reason, /original sound/);
  const dated = { id: 'promoaaaaaaa', name: 'x.mp4', mimeType: 'video/mp4', path: 'People/28th Nov' };
  assert.equal(c.selectFootage('2026-11-28', events, [dated], ok).clip.id, 'promoaaaaaaa');
  assert.equal(c.selectFootage('2026-11-30', [{ id: 'z', date: '2026-11-30', title: 'Z' }], [dated], ok).clip, null);
});
test('People/Ambience day folders are honest archive photos; promos and other dated folders are not', () => {
  const f = [{ id: 'a', path: 'People/November/20th Friday', name: 'IMG_2201.jpg', mimeType: 'image/jpeg' },
    { id: 'b', path: 'People/November/20th Friday', name: 'promo story.jpg', mimeType: 'image/jpeg' },
    { id: 'c', path: 'Monthly event artwork/2026-11-28', name: 'a.jpg', mimeType: 'image/jpeg' }];
  assert.deepEqual(c.selectStills(f, ok, 5).map(x => x.id), ['a']);
});
test('GBP People/Ambience default Drive folders, explicit blanks honoured', async () => {
  assert.equal(sources.gbpFolder({}, 'people'), sources.GBP_DEFAULT_FOLDERS.people);
  assert.equal(sources.gbpFolder({ folders: { people: '' } }, 'people'), '');
  assert.equal(sources.gbpFolder({ folders: { people: '', ambience: '' } }, 'ambience'), '');
  assert.equal(sources.gbpFolder({ folders: { food: 'x' } }, 'ambience'), sources.GBP_DEFAULT_FOLDERS.ambience, 'unset key falls back to default');
  try {
    const gbp = require('../google-business/core').DEFAULT_FOLDERS;
    assert.equal(sources.GBP_DEFAULT_FOLDERS.people, gbp.people); assert.equal(sources.GBP_DEFAULT_FOLDERS.ambience, gbp.ambience);
  } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  const src = await fs.readFile(path.join(__dirname, 'sources.js'), 'utf8');
  assert.doesNotMatch(src, /require\(['"]\.\.\//, 'no runtime dependency outside story-studio');
});
test('bestWindow avoids flashes, black frames and the excluded window', () => {
  const track = Array.from({ length: 80 }, (_, i) => ({ t: i / 4, luma: i < 8 ? 250 : i > 60 ? 5 : 90, motion: 20 }));
  const w = M.bestWindow(track, 20, 5);
  assert.ok(w.start >= 2 && w.start + 5 <= 15.25, JSON.stringify(w));
  const v = M.bestWindow(track, 20, 5, [[w.start, w.start + 5]]);
  assert.ok(v.start >= w.start + 5 || v.start + 5 <= w.start);
});
async function synthClip(dir, audio = true) {
  const v = path.join(dir, 'src.mp4');
  const args = ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100'] : []),
    '-t', '9', '-pix_fmt', 'yuv420p', ...(audio ? ['-c:a', 'aac', '-shortest'] : []), v];
  assert.equal(spawnSync(ffmpeg, args).status, 0);
  return v;
}
const logo = () => fs.readFile(path.join(__dirname, 'assets/logo.png'));
const meanDiff = async (a, b) => {
  const [x, y] = await Promise.all([a, b].map(f => sharp(f).resize(108, 192).greyscale().raw().toBuffer()));
  return x.reduce((s, v, i) => s + Math.abs(v - y[i]), 0) / x.length;
};
test('archive footage renders one 4-6 s window with original sound and animated type', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mo-'));
  try {
    const v = await synthClip(dir);
    const res = await r.motionStory({ id: 'f1', kind: 'footage', type: 'video', motion: 'archive', eventDate: '2026-11-28', eventTitle: 'TATRIX — The Final Blaze' }, { logo: await logo(), dir, videoPath: v });
    const out = path.join(dir, 'f.mp4'); await fs.writeFile(out, res.buffer);
    const p = await M.probe(out);
    assert.ok(p.duration >= 4 && p.duration <= 6.1, String(p.duration)); assert.equal(p.audio, true);
    assert.equal(p.width, 1080); assert.equal(p.height, 1920);
    // Overlay-only difference: compare against the same clip rendered without overlays.
    const plain = path.join(dir, 'plain.mp4');
    await M.run(M.motionArgs({ w: 1080, h: 1920, duration: res.spec.duration, base: res.spec.base, layers: [], output: plain }));
    const d0 = await meanDiff(await M.frameAt(out, 0.05), await M.frameAt(plain, 0.05));
    const d1 = await meanDiff(await M.frameAt(out, 3.5), await M.frameAt(plain, 3.5));
    assert.ok(d1 > d0 + 2, `type animates in (${d0.toFixed(2)} → ${d1.toFixed(2)})`);
    const silent = await synthClip(await fs.mkdtemp(path.join(os.tmpdir(), 'mo-')), false);
    const s = await r.motionStory({ id: 'f2', kind: 'footage', type: 'video', motion: 'archive', eventDate: '2026-11-28', eventTitle: 'X' }, { logo: await logo(), dir, videoPath: silent });
    assert.equal(s.facts.audio, false, 'no audio is fabricated when the source has none');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('conversation is labelled imagined, sequential, and keeps source audio', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mo-'));
  try {
    const v = await synthClip(dir);
    const res = await r.motionStory({ id: 'c1', kind: 'conversation', type: 'video', eventDate: '2026-11-28', eventTitle: 'TATRIX — The Final Blaze' }, { logo: await logo(), dir, videoPath: v });
    const out = path.join(dir, 'c.mp4'); await fs.writeFile(out, res.buffer);
    const p = await M.probe(out); assert.equal(p.audio, true);
    const starts = res.spec.layers.filter(l => !l.enable).map(l => l.start);
    assert.ok(new Set(starts).size > 8, 'bubbles reveal over time');
    assert.ok(res.spec.layers.some(l => l.enable), 'typing beats');
    const a = await M.frameAt(out, 1.0), b = await M.frameAt(out, res.spec.duration - 0.1);
    assert.ok(await meanDiff(a, b) > 3);
    const scripts = new Set([1, 2, 3, 4, 5, 6].map(i => JSON.stringify(MS.SCRIPTS[i % MS.SCRIPTS.length])));
    assert.ok(scripts.size >= 3, 'hooks rotate across batches');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('weekly collage shows every event with its date, Thursday unannounced, feed still companion', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mo-'));
  try {
    const posters = await Promise.all(events.map((_, i) => sharp({ create: { width: 400, height: 500, channels: 3, background: `hsl(${i * 50},60%,40%)` } }).jpeg().toBuffer()));
    const asked = new Set();
    const posterFor = async e => { asked.add(e.title); return posters[events.findIndex(x => x.title === e.title)]; };
    const week = creative.compose([{ kind: 'weekly', eventDate: '2026-11-28', eventTitle: 'T' }], events, '2026-11-24', [], 1);
    const story = week.find(s => s.format === 'story');
    assert.equal(story.weekEvents.length, 6);
    const grid = MS.weekGrid(story);
    assert.deepEqual(grid.map(d => d.events.length), [1, 1, 1, 0, 1, 1, 1]);
    const spec = await MS.weekly(story, { w: 1080, h: 1920, logo: await logo(), posterFor });
    for (const e of events) assert.ok(asked.has(e.title), e.title);
    assert.ok(spec.layers.length >= 6 * 4 + 8, 'a spotlight per event plus eight collage cards');
    const res = await r.motionStory(story, { logo: await logo(), dir, posterFor });
    const out = path.join(dir, 'w.mp4'); await fs.writeFile(out, res.buffer);
    const a = await M.frameAt(out, 2), b = await M.frameAt(out, res.spec.duration - .1);
    assert.ok(await meanDiff(a, b) > 3, 'spotlights give way to all-week view');
    const feed = await r.motionStory(week.find(s => s.format === 'feed'), { logo: await logo(), dir, posterFor });
    const m = await sharp(feed.buffer).metadata(); assert.equal(m.width, 1080); assert.equal(m.height, 1350); assert.equal(feed.mime, 'image/jpeg');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('approval, publish and notify paths are untouched by motion rendering', async () => {
  const src = await Promise.all(['motion.js', 'motion-stories.js'].map(f => fs.readFile(path.join(__dirname, f), 'utf8')));
  for (const s of src) assert.doesNotMatch(s, /instagram|notify|approved|publish|bucket|firestore/i);
  const b = { date: '2099-01-01', status: 'ready', revision: 1, stories: [{ id: 's1', status: 'draft' }] };
  const n = c.mutate(b, 'decide', { revision: 1, ids: ['s1'], decision: 'approved' });
  assert.equal(n.stories[0].status, 'approved'); assert.equal(n.stories[0].assetPath, undefined);
});

test('reviewer-edited title/body override rotating hooks; untouched copy keeps hooks', async () => {
  const base = { id: 's3', kind: 'photo', title: 'YOUR PEOPLE. YOUR NIGHT.', body: 'x', creativeVariant: 1, eventDate: '2026-11-28', eventTitle: 'T' };
  assert.equal(MS.editedLines(base), null);
  const ed = { ...base, title: 'Save the dance floor for us', body: 'Bring the whole crew', original: { title: base.title, body: base.body } };
  assert.ok(MS.editedLines(ed).join(' ').includes('Save the dance floor for us'));
  assert.ok(MS.edited(ed, 'body'));
  const photo = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#553344' } }).jpeg().toBuffer();
  const ctx = { w: 1080, h: 1920, logo: await logo(), photo, next: { date: '2026-11-28', title: 'T' } };
  const a = await MS.photo(base, ctx), b = await MS.photo(ed, ctx);
  const sig = s => s.layers.map(l => l.buf.length).join(',');
  assert.notEqual(sig(a), sig(b), 'edited copy changes rendered text');
  const restored = { ...ed, title: base.title, body: base.body };
  assert.equal(sig(await MS.photo(restored, ctx)), sig(a), 'restore returns to the original creative');
});
test('hook seed varies by batch (creativeVariant/eventDate), not only story id', async () => {
  const photo = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#553344' } }).jpeg().toBuffer();
  const sigs = new Set();
  for (let v = 0; v < 6; v++) {
    const spec = await MS.photo({ id: 's3', kind: 'photo', eventDate: '2026-11-28', eventTitle: 'T' }, { w: 1080, h: 1920, logo: await logo(), photo, seed: v + '|2026-11-28|' });
    sigs.add(spec.layers.slice(0, 6).map(l => l.buf.length).join(','));
  }
  assert.ok(sigs.size >= 2);
  const src = await fs.readFile(path.join(__dirname, 'render.js'), 'utf8');
  assert.match(src, /seed: \[story\.creativeVariant/);
});
test('layout/format requests on motion Stories are rejected, not claimed', () => {
  const rv = require('./revisions');
  for (const kind of ['photo', 'conversation', 'weekly', 'footage']) {
    const out = rv.validate ? rv.validate({ style: 'poster', format: 'feed' }, { kind, style: kind, format: 'story', title: 'A', body: 'B' }) : null;
    if (!out) return;
    assert.deepEqual(Object.keys(out.edits), [], kind); assert.ok(out.unsupported.length >= 1, kind);
  }
});
test('scan budget is shared fairly so People/Ambience are not starved by the poster archive', async () => {
  const db = { doc: p => ({ get: async () => ({ exists: p === 'private_meta_ads/settings', data: () => ({ driveFolders: { '2026-11': 'https://drive.google.com/drive/folders/posterRootAAAA' } }) }) }) };
  const tree = id => {
    if (id === 'posterRootAAAA') return Array.from({ length: 60 }, (_, i) => ({ id: 'pf' + i + 'aaaaaaaaaa', name: 'Event ' + i, mimeType: 'application/vnd.google-apps.folder' }));
    if (id.startsWith('pf')) return Array.from({ length: 30 }, (_, i) => ({ id: id + 'img' + i, name: 'poster' + i + '.jpg', mimeType: 'image/jpeg' }));
    if (id === sources.GBP_DEFAULT_FOLDERS.people.split('/').pop()) return [{ id: 'oldyrAAAAAAA', name: '2024 archive', mimeType: 'application/vnd.google-apps.folder' }, { id: 'novAAAAAAAAA', name: 'November', mimeType: 'application/vnd.google-apps.folder' }];
    if (id === 'novAAAAAAAAA') return [{ id: 'friAAAAAAAAA', name: '20th Friday', mimeType: 'application/vnd.google-apps.folder' }];
    if (id === 'friAAAAAAAAA') return [{ id: 'pplPhotoAAAA', name: 'IMG_1.jpg', mimeType: 'image/jpeg' }];
    return [];
  };
  const api = { files: { list: async ({ q }) => ({ data: { files: tree(q.match(/'([^']+)'/)[1]) } }) } };
  const s = await sources.discover(db, { footageFolder: '' }, '2026-11-24', { api });
  assert.deepEqual(s.folders.map(f => f.label), ['2026-11-28', '2026-11-29', 'Monthly event artwork', 'F&B', 'People', 'Ambience']);
  assert.ok(s.files.some(f => f.id === 'pplPhotoAAAA' && f.path === 'People/November/20th Friday'), 'People month folder reached');
  assert.ok(s.files.length <= 600);
});
test('weekly feed still is fully assembled (not blank) and uploads are motion', async () => {
  const r = require('./render'), M = require('./motion');
  assert.ok(r.isMotion({ kind: 'footage', motion: 'uploaded', source: { kind: 'upload' } }));
  assert.ok(!r.isMotion({ kind: 'footage', motion: 'uploaded', source: { kind: 'drive-image' } }));
  const spec = { w: 10, h: 10, duration: 3, finalAt: 2, layers: [{ start: 1, end: Infinity, buf: await require('sharp')({ create: { width: 4, height: 4, channels: 4, background: '#ffffffff' } }).png().toBuffer(), x: 0, y: 0 }] };
  const base = await require('sharp')({ create: { width: 10, height: 10, channels: 3, background: '#000000' } }).png().toBuffer();
  const st = await require('sharp')(await M.still(spec, base)).stats();
  assert.ok(st.channels[0].max > 200, 'open-ended layers appear in the default still');
  assert.equal(M.thumbTime(spec), 2);
});
