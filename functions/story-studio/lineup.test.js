'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('./lineup');
const KEYS = require('./concepts/keys').KEYS;

const ev = (date, title = 'DJ TEST — NIGHT — Live at HOD') => ({ id: 'e' + date, date, title, image: 'https://firebasestorage.googleapis.com/v0/b/hod-tickets.appspot.com/o/x' + date });
const vid = (id, path = 'People/2026/12 Nov', name = id + '.mp4') => ({ id, name, path, mimeType: 'video/mp4', size: 20e6 });
const pic = (id, path = 'People/Oct') => ({ id, name: id + '.jpg', path, mimeType: 'image/jpeg', size: 2e6 });
const files = [vid('v1'), vid('v2', 'YouTube source footage/raw'), vid('v3', 'Ambience'), vid('promo1', 'People', 'Promo reel.mp4'),
  ...Array.from({ length: 10 }, (_, i) => pic('p' + i)), pic('f1', 'F&B'), pic('f2', 'F&B/Plates')];
const menu = { categories: [{ items: [{ n: 'Paneer Tikka', imageUrl: 'https://firebasestorage.googleapis.com/v0/b/hod-tickets.appspot.com/o/m1' }, { n: 'Gone', oos: true, imageUrl: 'https://x/y' }] }] };
const settings = { rightsConfirmed: true, approvedClipIds: [] };
const base = date => ({ date, count: 7, events: [ev(date)], files, menu, settings });

test('lineup covers every approved concept in priority order', () => {
  const r = L.build({ ...base('2026-11-30'), history: [] });
  assert.deepEqual(r.stories.slice(0, 7).map(s => s.kind), ['poster', 'venue', 'lesson', 'signature', 'collage', 'food', 'club']);
  assert.equal(r.stories.filter(s => s.kind === 'static').length, 1, 'one static image per day');
  assert.equal(r.stories.find(s => s.kind === 'static').type, 'image');
  assert.ok(r.stories.some(s => s.kind === 'weekly' && s.weeklyStyle && s.format === 'story'));
  assert.ok(r.stories.some(s => s.kind === 'weekly' && s.format === 'feed' && !s.weeklyStyle));
  const club = r.stories.find(s => s.kind === 'club');
  assert.ok(club.media.every(m => !/^f/.test(m.id)), 'F&B photos never become club photos');
  const venue = r.stories.find(s => s.kind === 'venue');
  assert.ok(!venue.media.some(m => m.id === 'promo1'), 'promo reels are not venue footage');
  assert.equal(venue.audio, 'original');
  const food = r.stories.find(s => s.kind === 'food');
  assert.ok(food.media.some(m => m.kind === 'menu') && food.media.some(m => m.kind === 'drive-image'));
  assert.ok(!food.media.some(m => m.name === 'Gone'));
});

test('venue footage rotates through different clips day after day (day folders allowed)', () => {
  const history = [], seen = [];
  for (let d = 0; d < 3; d++) {
    const date = '2026-12-0' + (d + 1);
    const r = L.build({ ...base(date), history });
    const v = r.stories.find(s => s.kind === 'venue');
    seen.push(v.mediaIds[0]);
    history.unshift({ date, createdAt: 1000 + d, stories: r.stories });
  }
  assert.equal(new Set(seen).size, 3, seen.join());
});

test('signature never repeats last week and conversation is forced on the first Wednesday only', () => {
  assert.equal(L.signature('2026-12-02', []), 'conversation');
  for (let i = 0; i < 5; i++) assert.notEqual(L.signature('2026-12-09', []), 'conversation');
  const history = [{ date: '2026-12-07', createdAt: 5, stories: [{ kind: 'signature', concept: 'music-player' }] }];
  const next = L.signature('2026-12-14', history);
  assert.ok(KEYS.MON.includes(next) && next !== 'music-player');
  // Four Mondays in a row use four different concepts.
  const h = [], got = [];
  for (const date of ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']) {
    const k = L.signature(date, h); got.push(k);
    h.unshift({ date, createdAt: h.length + 1, stories: [{ kind: 'signature', concept: k }] });
  }
  assert.equal(new Set(got).size, 4, got.join());
});

test('weekly is generated once per week and changes style the following week', () => {
  const w1 = L.weeklyPlan('2026-11-30', []);
  assert.ok(w1.due);
  const h = [{ date: '2026-11-30', createdAt: 1, stories: [{ kind: 'weekly', format: 'story', weeklyStyle: w1.style, status: 'draft' }] }];
  const tue = L.weeklyPlan('2026-12-01', h);
  assert.equal(tue.due, false);
  assert.equal(L.weeklyPlan('2026-11-30', h).due, true, 'regenerating the same date keeps its weekly');
  const rejected = [{ ...h[0], stories: [{ ...h[0].stories[0], status: 'rejected' }] }];
  assert.equal(L.weeklyPlan('2026-12-01', rejected).due, true);
  const next = L.weeklyPlan('2026-12-07', h);
  assert.ok(next.due && next.style !== w1.style);
});

test('education rotates six topics and the poster rotates calm motions (never shake)', () => {
  const topics = new Set(), motions = new Set();
  for (let i = 1; i <= 8; i++) {
    const date = '2026-12-0' + i;
    topics.add(L.lessonFor(date).topic);
    motions.add(L.build({ ...base(date), history: [] }).stories[0].posterMotion);
  }
  assert.equal(topics.size, 6);
  assert.deepEqual([...motions].sort(), ['glow', 'pan', 'reveal', 'zoom']);
});

test('without media rights the lesson (designed background), drinks and menu food remain', () => {
  const r = L.build({ ...base('2026-12-02'), settings: { rightsConfirmed: false, approvedClipIds: [] }, menu: { categories: [{ items: [
    { n: 'A', imageUrl: 'https://a/1' }, { n: 'B', imageUrl: 'https://a/2' }] }] }, history: [] });
  assert.deepEqual(r.stories.filter(s => s.kind !== 'weekly').map(s => s.kind), ['poster', 'lesson', 'signature', 'drinks', 'food', 'upcoming', 'static']);
  assert.deepEqual(r.stories.find(s => s.kind === 'lesson').media, []);
  assert.ok(r.stories.find(s => s.kind === 'drinks').aiImage || r.stories.find(s => s.kind === 'drinks').design === 'ticket' || r.stories.find(s => s.kind === 'drinks').design === 'text');
});

test('count caps the daily concepts but never drops lesson, drinks or food; weekly stays an extra', () => {
  const r = L.build({ ...base('2026-12-02'), count: 5, history: [] });
  assert.deepEqual(r.stories.filter(s => s.kind !== 'weekly').map(s => s.kind), ['poster', 'venue', 'lesson', 'drinks', 'food', 'upcoming', 'static']);
  const m = L.build({ ...base('2026-11-30'), count: 5, history: [] });
  assert.deepEqual(m.stories.filter(s => s.kind !== 'weekly').map(s => s.kind), ['poster', 'venue', 'lesson', 'collage', 'food', 'upcoming', 'static']);
  assert.ok(r.warnings.some(w => /skipped signature, club/.test(w)));
});

test('full-week posters only in the week\'s first batch; UPCOMING EVENTS daily (today→Sunday) except Sunday, new format each day', () => {
  const h = [], formats = [];
  const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];
  const events = days.filter((_, i) => i !== 3).map(d => ev(d)); // Thursday has no event
  for (const date of days) {
    const r = L.build({ ...base(date), events, history: h });
    const weekly = r.stories.filter(s => s.kind === 'weekly');
    assert.equal(weekly.length, date === '2026-11-30' ? 2 : 0, 'weekly on ' + date);
    const up = r.stories.filter(s => s.kind === 'upcoming');
    if (date === '2026-12-06') assert.equal(up.length, 0, 'no Upcoming Events on Sunday');
    else {
      assert.equal(up.length, 1, 'upcoming on ' + date);
      assert.deepEqual(up[0].weekEvents.map(e => e.date), events.map(e => e.date).filter(d => d >= date), 'only today until Sunday, empty days left out');
      assert.equal(up[0].type, require('./concepts/upcoming').isStill(up[0].upcomingFormat) ? 'image' : 'video');
      formats.push(up[0].upcomingFormat);
    }
    h.unshift({ date, createdAt: h.length + 1, stories: r.stories });
  }
  for (let i = 1; i < formats.length; i++) assert.notEqual(formats[i], formats[i - 1]);
  assert.equal(new Set(formats.slice(0, 5)).size, 5, 'five different formats Mon–Fri');
  // Monday regenerated: still gets the weekly posters.
  assert.equal(L.build({ ...base('2026-11-30'), events, history: [{ date: '2026-11-30', createdAt: 1, stories: [{ kind: 'weekly', weeklyStyle: 'grid-pop' }] }] }).stories.filter(s => s.kind === 'weekly').length, 2);
});
test('static image: new layout every day (none within 7 days), lines never repeat within a month, no group-chat line', () => {
  const S = require('./concepts/statics'), h = [], lay = [], lines = [];
  assert.equal(S.LAYOUTS.length, 8); assert.ok(S.LINES.length >= 30);
  assert.ok(!S.LINES.some(l => /group chat/i.test(l)));
  for (let i = 0; i < 31; i++) {
    const date = new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10);
    const r = L.build({ ...base(date), history: h });
    const st = r.stories.find(s => s.kind === 'static'); lay.push(st.staticLayout); lines.push(st.lineIndex);
    h.unshift({ date, createdAt: i + 1, stories: r.stories });
  }
  for (let i = 0; i + 8 <= lay.length; i++) assert.equal(new Set(lay.slice(i, i + 8)).size, 8, 'window ' + i);
  assert.equal(new Set(lines.slice(0, 30)).size, 30);
});

test('drinks design and line never repeat within a week; food layout and headline rotate', () => {
  const h = [], designs = [], lines = [], layouts = [];
  for (let i = 0; i < 14; i++) {
    const date = new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10);
    const r = L.build({ ...base(date), history: h });
    const d = r.stories.find(s => s.kind === 'drinks'), f = r.stories.find(s => s.kind === 'food');
    const wd = new Date(date + 'T00:00:00Z').getUTCDay();
    assert.equal(!!d, wd === 3 || wd === 4, 'drinks only on Wed/Thu: ' + date);
    assert.equal(!r.stories.find(s => s.kind === 'collage'), wd === 3 || wd === 4, 'girls collage on the other days: ' + date);
    if (d) { assert.ok(!/wine/i.test(d.title + d.body + d.sourceLabel), 'never wine'); designs.push(d.design); lines.push(d.lineIndex); }
    layouts.push(f.layout);
    h.unshift({ date, createdAt: i + 1, stories: r.stories });
  }
  assert.equal(designs.length, 4);
  assert.equal(new Set(designs).size, 4, designs.join());
  for (let i = 1; i < designs.length; i++) assert.notEqual(lines[i], lines[i - 1]);
  for (let i = 1; i < 14; i++) assert.notEqual(layouts[i], layouts[i - 1]);
  assert.equal(new Set(layouts.slice(0, 6)).size, 6, layouts.join());
});

test('club Story looks different every day for 30 days', () => {
  const CL = require('./concepts/club');
  const history = [], seen = [];
  for (let d = 0; d < 30; d++) {
    const date = new Date(Date.UTC(2026, 10, 26 + d)).toISOString().slice(0, 10);
    // Collage days also draw People photos, so the club fixture needs a realistic pool.
    const r = L.build({ ...base(date), files: [...files, ...Array.from({ length: 30 }, (_, i) => pic('c' + i))], history });
    const c = r.stories.find(s => s.kind === 'club');
    assert.ok(c, 'club Story on ' + date);
    const prev7 = seen.slice(-7), prev29 = seen.slice(-29);
    assert.ok(!prev7.some(p => p.clubLayout === c.clubLayout), `layout repeats within 7 days on ${date}`);
    assert.ok(!prev29.some(p => p.clubHead === c.clubHead), `heading repeats within 30 days on ${date}`);
    assert.ok(!seen.slice(-11).some(p => p.clubSticker === c.clubSticker), `sticker repeats within 12 days on ${date}`);
    assert.equal(c.title, CL.headline(c.clubHead));
    seen.push(c);
    history.unshift({ date, createdAt: 1000 + d, stories: r.stories });
  }
  assert.equal(new Set(seen.map(c => c.clubHead)).size, 30);
  assert.equal(new Set(seen.map(c => c.clubLayout)).size, CL.LAYOUTS.length);
  // Rebuilding a day with the same history gives the same choice.
  const again = L.build({ ...base('2026-12-25'), history: history.slice(1) }).stories.find(s => s.kind === 'club');
  assert.equal(again.clubLayout, seen[29].clubLayout);
  assert.equal(again.clubHead, seen[29].clubHead);
});

test('every club heading fits its layout width with the real fonts', async () => {
  const CL = require('./concepts/club'), { F } = require('./concepts/kit');
  for (const layout of CL.LAYOUTS) for (const h of CL.HEADS) {
    const P = await CL.prepHead(h, CL.HEAD_W[layout]);
    assert.ok(await CL.measure(P.a, F.script, P.sa, 700) <= CL.HEAD_W[layout] + 1, `${layout}: ${h[0]}`);
    assert.ok(await CL.measure(P.b, F.anton, P.sb, 400, 3) <= CL.HEAD_W[layout] + 1, `${layout}: ${h[1]}`);
  }
});

test('girls collage: layout never within 7 days, layout+motion+colour never within 30, photos rotate with a reuse warning', () => {
  const CO = require('./concepts/collage');
  const many = [...files, ...Array.from({ length: 700 }, (_, i) => pic('g' + i, 'Library/Crowd'))];
  const history = [], seen = [];
  for (let d = 0; d < 60; d++) {
    const date = new Date(Date.UTC(2026, 11, 1 + d)).toISOString().slice(0, 10);
    const r = L.build({ ...base(date), files: many, history });
    const c = r.stories.find(s => s.kind === 'collage');
    history.unshift({ date, createdAt: Date.parse(date) + 3600e3, stories: r.stories });
    if (!c) continue;
    assert.ok(CO.LAYOUTS.includes(c.collageLayout) && CO.MOTIONS.includes(c.collageMotion) && CO.PALETTES.includes(c.collagePalette));
    assert.equal(c.collageCombo, [c.collageLayout, c.collageMotion, c.collagePalette].join('|'));
    assert.ok(c.media.length >= CO.NEED[c.collageLayout], 'spare candidates for the AI girls check');
    assert.ok(c.media.every(m => m.kind === 'drive-image' && !/^f/.test(m.id)), 'crowd photos only');
    const t = Date.parse(date);
    assert.ok(!seen.some(p => t - p.t < 7 * 864e5 && p.c.collageLayout === c.collageLayout), 'layout within 7 days on ' + date);
    assert.ok(!seen.some(p => t - p.t <= 30 * 864e5 && p.c.collageCombo === c.collageCombo), 'combination within 30 days on ' + date);
    assert.ok(!seen.some(p => t - p.t <= 30 * 864e5 && p.c.media.some(m => c.media.some(x => x.id === m.id))), 'photo reused within 30 days on ' + date);
    assert.ok(!r.warnings.some(w => /Girls collage/.test(w)));
    seen.push({ t, c });
  }
  assert.ok(seen.length > 35);
  // Small pool: photos are reused and the batch says so.
  const small = L.build({ ...base('2026-12-08'), history: [{ date: '2026-12-07', createdAt: Date.parse('2026-12-07'), stories: [{ kind: 'collage', mediaIds: files.map(f => f.id) }] }] });
  assert.ok(small.stories.find(s => s.kind === 'collage'));
  assert.ok(small.warnings.some(w => /Girls collage: \d+ of \d+ photos were already used in the last 30 days/.test(w)), small.warnings.join(' | '));
});
