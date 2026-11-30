const test = require('node:test'), assert = require('node:assert/strict');
const P = require('./promo-plan');
const music = require('./music');
const ps = require('./promo-service');
const { analyse, snap, RATE } = require('./music-analysis');

test('copy autofills from a listed event and keeps typed text verbatim', () => {
  const auto = P.copy({ artist: 'Tatrix', date: '2026-11-28', time: '8:00 PM', eventTitle: 'TATRIX — The Final Blaze — Live at HOD' }, '2026-11-25', 7);
  assert.equal(auto.title, 'THE FINAL BLAZE');
  assert.equal(auto.artist, 'TATRIX');
  assert.deepEqual(auto.hook, ['THIS', 'SATURDAY.']);
  assert.equal(auto.timeLabel, '8 PM ONWARDS');
  assert.equal(auto.lines.length, 2);
  assert.equal(auto.ownText, false);
  const own = P.copy({ title: 'Blaze', artist: 'X', date: '2026-11-25', text: 'Line one\nLine two' }, '2026-11-25', 1);
  assert.deepEqual(own.lines, ['Line one', 'Line two']);
  assert.deepEqual(own.hook, ['TONIGHT.']);
  assert.equal(own.ownText, true);
});

test('auto lines avoid recently used ones', () => {
  const recent = P.LINES.slice(0, P.LINES.length - 2);
  const c = P.copy({ artist: 'A', date: '2026-11-28' }, '2026-11-25', 3, recent);
  assert.ok(c.lines.every(l => !recent.includes(l)));
});

test('timeline length stays within 15–30 s and ends on the end card', () => {
  for (const media of [[{ i: 0, video: false }], [{ i: 0, video: true, duration: 13.5 }, { i: 1, video: false }, { i: 2, video: false }],
    [0, 1, 2, 3, 4, 5].map(i => ({ i, video: true, duration: 40 }))]) {
    for (const look of P.LOOKS) for (const logo of P.LOGOS) {
      const t = P.timeline(media, { beat: 60 / 126, look, logo, artist: true, seed: 5 });
      assert.ok(t.duration >= 14.99 && t.duration <= 30.01, `${t.duration}`);
      assert.equal(t.shots.at(-1).kind, 'end');
      assert.equal(t.shots.filter(s => s.kind === 'artist').length, 1);
      assert.equal(t.shots.some(s => s.kind === 'logo'), logo.startsWith('mid'));
      const cues = P.cues(t, P.copy({ artist: 'A', date: '2026-11-28' }, '2026-11-25', 1));
      assert.ok(cues.some(c => c.type === 'end'));
      for (const c of cues) assert.ok(c.end <= t.duration + 1e-6 && c.start >= 0);
    }
  }
});

test('looks and logo moments rotate to the least recently used', () => {
  const recent = [{ look: 'punch', logo: 'mid+bold-end' }, { look: 'glitch', logo: 'bold-end' }, { look: 'luxe', logo: 'mid+classic-end' }];
  assert.deepEqual(P.chooseLook(recent, 1), { look: 'stack', logo: 'classic-end' });
});

test('music analysis finds tempo and the drop on a synthetic track', () => {
  const bpm = 128, beat = 60 / bpm, dur = 40, n = dur * RATE, s = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE, ph = t % beat, loud = t >= 20 ? 1 : .25;
    s[i] = Math.round((ph < .05 ? Math.sin(2 * Math.PI * 60 * t) * 20000 : Math.sin(2 * Math.PI * 440 * t) * 600) * loud);
  }
  const a = analyse(s);
  assert.ok(Math.abs(a.bpm - bpm) < 2, 'bpm ' + a.bpm);
  assert.ok(Math.abs(a.drop - 20) < 1.2, 'drop ' + a.drop);
  assert.equal(a.peaks.length, 400);
  const sn = snap(10.1, a);
  const k = (sn - a.firstBeat) / (60 / a.bpm);
  assert.ok(Math.abs(k - Math.round(k)) < .01, 'snapped onto a beat');
});

const tracks = [
  { id: 'a', name: 'Warehouse', moods: ['techno'], state: 'ready', duration: 200, suggestedStart: 60 },
  { id: 'b', name: 'Desi Nights', moods: ['bollywood'], state: 'ready', duration: 180, suggestedStart: 30 },
  { id: 'c', name: 'Techno Two', moods: [], state: 'ready', duration: 20, suggestedStart: 15 },
  { id: 'd', name: 'Pending', moods: ['techno'], state: 'pending' },
];
test('track pick follows mood words and avoids repeating the last track', () => {
  assert.deepEqual(music.moodsIn('Use a techno track, keep it fast'), ['techno']);
  assert.deepEqual(music.moodsIn('something hip hop'), ['hip-hop']);
  const first = music.pick(tracks, 'use a techno track', [], 1);
  assert.ok(['a', 'c'].includes(first.id));
  const next = music.pick(tracks, 'use a techno track', [first.id], 1);
  assert.notEqual(next.id, first.id);
  assert.equal(music.pick(tracks, 'bollywood please', ['b'], 1).id, 'b');
  assert.equal(music.pick([tracks[3]], '', [], 1), null);
});
test('crop start stays inside the track', () => {
  assert.equal(music.cropStart(tracks[0], NaN), 60);
  assert.equal(music.cropStart(tracks[0], 195), 170);
  assert.equal(music.cropStart(tracks[2], NaN), 0);
});

test('promo spec: listed event autofills, custom event validated, no track means clip sound', () => {
  const event = { title: 'TATRIX — The Final Blaze — Live at HOD', date: '2026-11-28', time: '8:00 PM', dj: 'TATRIX' };
  const a = ps.spec({ trackId: 'auto', direction: 'use a techno track', sound: 'music' }, { event, tracks, recent: [], madeOn: '2026-11-25', seed: 9 });
  assert.equal(a.promo.copy.artist, 'TATRIX');
  assert.equal(a.promo.copy.timeLabel, '8 PM ONWARDS');
  assert.ok(['a', 'c'].includes(a.promo.music.trackId));
  assert.equal(a.promo.sound, 'music');
  const b = ps.spec({ trackId: 'none', sound: 'music', custom: { title: 'Secret Rooftop', date: '2026-12-02', time: '9 PM', artist: 'DJ K', text: 'Bring your crew' } },
    { event: null, tracks, recent: [], madeOn: '2026-11-25', seed: 1 });
  assert.equal(b.promo.music, null);
  assert.equal(b.promo.sound, 'clip');
  assert.deepEqual(b.promo.copy.lines, ['Bring your crew']);
  assert.throws(() => ps.spec({ custom: { title: 'Old', date: '2026-11-01' } }, { event: null, tracks, recent: [], madeOn: '2026-11-25', seed: 1 }), /today or later/);
  assert.throws(() => ps.spec({}, { event: null, tracks, recent: [], madeOn: '2026-11-25', seed: 1 }), /custom event/);
  assert.throws(() => ps.spec({ trackId: 'zzz', custom: { title: 'T', date: '2026-11-25' } }, { event: null, tracks, recent: [], madeOn: '2026-11-25', seed: 1 }), /music library/);
  const c = ps.spec({ trackId: 'a', musicStart: 12.5, sound: 'mix' }, { event, tracks, recent: [], madeOn: '2026-11-25', seed: 1 });
  assert.equal(c.promo.music.start, 12.5);
  assert.equal(c.promo.sound, 'mix');
});

test('music uploads require the responsibility tick and an audio format', async () => {
  await assert.rejects(music.start({}, {}, { mime: 'audio/mpeg', size: 10 }, 'u'), /responsible/);
  await assert.rejects(music.start({}, {}, { mime: 'video/mp4', size: 10, rightsConfirmed: true }, 'u'), /MP3, M4A or WAV/);
  await assert.rejects(music.start({}, {}, { mime: 'audio/mpeg', size: 99e6, rightsConfirmed: true }, 'u'), /60 MB/);
});

// Minimal Firestore fake for paged history reads.
function fakeDb(batches) {
  const query = (filters = [], after = null) => ({
    where: (f, op, v) => query([...filters, [f, op, v]], after),
    orderBy: () => query(filters, after),
    startAfter: d => query(filters, d),
    limit: n => ({ get: async () => {
      let list = batches.filter(b => filters.every(([f, op, v]) => op === '>=' ? b[f] >= v : b[f] <= v))
        .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
      if (after) list = list.slice(list.findIndex(b => b.id === after.id) + 1);
      return { docs: list.slice(0, n).map(b => ({ id: b.id, data: () => b })) };
    } }),
  });
  return { collection: () => query(), doc: p => ({ get: async () => { const b = batches.find(x => p.endsWith('/' + x.id)); return { exists: !!b, id: b?.id, data: () => b }; } }) };
}
test('approved history pages through every date with month and event filters', async () => {
  const service = require('./service');
  const batches = [];
  for (let d = 1; d <= 90; d++) {
    const date = new Date(Date.UTC(2026, 8, d)).toISOString().slice(0, 10);
    batches.push({ id: 'daily_' + date, date, createdAt: d, stories: [
      { id: 's1', status: 'approved', assetPath: 'x', eventTitle: d % 2 ? 'Odd Night' : 'Even Night', title: 'T' },
      { id: 's2', status: 'draft', assetPath: 'x', eventTitle: 'Odd Night' }] });
  }
  const db = fakeDb(batches);
  const seen = []; let cursor = null, pages = 0;
  do { const r = await service.approvedHistory(db, { cursor, limit: 30 }); seen.push(...r.items); cursor = r.cursor; pages++; } while (cursor && pages < 20);
  assert.equal(seen.length, 90);
  assert.equal(seen[0].date, '2026-11-29');
  assert.equal(new Set(seen.map(i => i.batchId)).size, 90);
  const oct = await service.approvedHistory(db, { month: '2026-10', limit: 60 });
  assert.equal(oct.items.length, 31);
  assert.ok(oct.items.every(i => i.date.startsWith('2026-10')));
  const odd = await service.approvedHistory(db, { event: 'Odd Night', limit: 60 });
  assert.ok(odd.items.length > 0 && odd.items.every(i => i.story.eventTitle === 'Odd Night'));
  assert.deepEqual(odd.events, ['Even Night', 'Odd Night']);
});

test('each shot is encoded on its own with capped threads (memory safety on Cloud Functions)', () => {
  const { shotArgs } = require('./promo');
  const v = shotArgs({ dur: 1.2, path: '/x/a.mov', video: true, start: 3, speed: 1, move: 'punch' }, 'punch', '/x/s.mp4');
  assert.equal(v.filter(a => a === '-i').length, 1);
  assert.equal(v[v.indexOf('-frames:v') + 1], String(Math.round(1.2 * require('./concepts/kit').FPS)));
  assert.ok(v.includes('-threads') && v.includes('-filter_threads'));
  const p = shotArgs({ dur: 1, path: '/x/p.jpg', video: false, move: 'push', dim: true }, 'glitch', '/x/s.mp4');
  assert.equal(p.filter(a => a === '-i').length, 1);
  assert.ok(p.join(' ').includes('gblur'));
});

test('party lines never sit on food, drink or flyer shots when party footage exists', () => {
  const P = require('./promo-plan');
  const media = [{ i: 0, video: true, duration: 20 }, { i: 1, video: true, duration: 15 }, ...Array.from({ length: 13 }, (_, k) => ({ i: k + 2, video: false }))];
  const tags = { 0: 'crowd', 1: 'drink', 2: 'food', 3: 'venue', 4: 'venue', 5: 'venue', 6: 'venue', 7: 'food', 8: 'crowd', 9: 'crowd', 10: 'crowd', 11: 'crowd', 12: 'crowd', 13: 'poster', 14: 'food' };
  for (const seed of [1, 7, 42]) {
    const t = P.timeline(media, { beat: 60 / 124, look: 'punch', logo: 'mid+bold-end', artist: true, seed });
    const cues = P.cues(t, P.copy({ artist: 'Karthik Gopinath', date: '2026-11-27' }, '2026-11-25', seed));
    const before = new Set(t.shots.filter(s => s.kind === 'footage').map(s => s.source));
    P.matchCaptions(t, cues, tags);
    const foot = t.shots.filter(s => s.kind === 'footage');
    const at = s => s.startBeat * t.beat, len = s => s.beats * t.beat;
    for (const s of foot.slice(1)) for (const c of cues.filter(c => c.type === 'line'))
      if (Math.min(c.end, at(s) + len(s)) - Math.max(c.start, at(s)) > len(s) * .4) assert.ok(['crowd', 'venue'].includes(tags[s.source]), `seed ${seed}: ${tags[s.source]} under a line`);
    assert.deepEqual(new Set(foot.map(s => s.source)), before);
    for (let j = 1; j < foot.length; j++) assert.notEqual(foot[j].source, foot[j - 1].source);
    const photo = new Map(); for (const s of foot) if (!s.video) photo.set(s.source, (photo.get(s.source) || 0) + 1);
    assert.ok([...photo.values()].every(n => n === 1), 'no photo shown twice');
    assert.equal(before.size, 15, 'every upload shown');
  }
});

test('photos never repeat, even with few uploads; clips give at most 4 different moments', () => {
  for (const media of [[{ i: 0, video: false }], [0, 1, 2].map(i => ({ i, video: false })),
    [{ i: 0, video: true, duration: 6 }, ...[1, 2, 3, 4].map(i => ({ i, video: false }))],
    [{ i: 0, video: true, duration: 60 }, { i: 1, video: true, duration: 30 }, ...Array.from({ length: 13 }, (_, k) => ({ i: k + 2, video: false }))]])
    for (const look of P.LOOKS) for (const seed of [1, 2, 3]) {
      const t = P.timeline(media, { beat: 60 / 126, look, logo: 'mid+bold-end', artist: true, seed });
      const n = new Map(); for (const s of t.shots.filter(s => s.source != null)) n.set(s.source, (n.get(s.source) || 0) + 1);
      for (const m of media) {
        const shown = t.shots.filter(s => s.kind === 'footage' && s.source === m.i).length;
        assert.ok(shown >= 1, 'every upload appears');
        if (!m.video) assert.equal(media.some(x => x.video) ? n.get(m.i) : shown, 1, `photo ${m.i} repeated (${look}, ${media.length} files)`);
        else assert.ok(shown <= 4);
      }
      assert.ok(t.duration >= 14.99 && t.duration <= 30.01);
    }
});

test('Fast text look changes line to line and promo to promo', () => {
  const R = require('./promo');
  const a = R.fastVariants(6, 11).map(v => v.name), b = R.fastVariants(6, 12).map(v => v.name);
  for (let k = 1; k < a.length; k++) assert.notEqual(a[k], a[k - 1]);
  assert.equal(new Set(a).size, 6);
  assert.notDeepEqual(a, b);
});
