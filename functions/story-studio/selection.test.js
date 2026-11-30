'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const sharp = require('sharp'); const fs = require('node:fs');
const c = require('./core'); const r = require('./render');
const ok = { rightsConfirmed: true };
const ev = [{ id: 'fri', date: '2026-11-27', title: 'Fri' }, { id: 'sat', date: '2026-11-28', title: 'Sat' }];
const v = (id, path) => ({ id, path, name: id + '.mp4', mimeType: 'video/mp4' });
test('no rights, no footage or stills', () => {
  assert.equal(c.selectFootage('2026-11-27', ev, [v('a', 'Archive')], {}).clip, null);
  assert.deepEqual(c.selectStills([{ id: 'p', path: 'Crowd', name: 'x.jpg', mimeType: 'image/jpeg' }], {}, 2), []);
});
test('exact-dated promo wins over archive', () => {
  assert.equal(c.selectFootage('2026-11-28', ev, [v('arch', 'Archive'), v('sat', 'Nov/28th Nov')], ok).clip.id, 'sat');
});
test('historical dated video never used; falls back to undated', () => {
  assert.equal(c.selectFootage('2026-11-27', ev, [v('old', '2026-10-03'), v('arch', 'Crowd')], ok).clip.id, 'arch');
  assert.equal(c.selectFootage('2026-11-27', ev, [v('old', '2026-10-03')], ok).clip, null);
});
test('ambiguous dated promos or shared day are skipped', () => {
  assert.equal(c.selectFootage('2026-11-27', ev, [v('a', '2026-11-28'), v('b', '2026-11-28')], ok).clip, null);
  const two = [...ev, { id: 'x', date: '2026-11-28', title: 'X' }];
  assert.equal(c.selectFootage('2026-11-27', two, [v('a', '2026-11-28'), v('arch', 'Crowd')], ok).clip.id, 'arch');
});
test('stills exclude dated folders and posters', () => {
  const f = [{ id: 'p1', path: 'Venue', name: 'bar.jpg', mimeType: 'image/jpeg' }, { id: 'p2', path: '2026-11-28', name: 'a.jpg', mimeType: 'image/jpeg' },
    { id: 'p3', path: 'Venue', name: 'event_poster.jpg', mimeType: 'image/jpeg' }];
  assert.deepEqual(c.selectStills(f, ok, 3).map(x => x.id), ['p1']);
});
test('education renders over a real photo', async () => {
  const photo = await sharp({ create: { width: 800, height: 1200, channels: 3, background: '#553344' } }).jpeg().toBuffer();
  const png = await r.educationPhoto({ id: 's1', title: 'What is beatmatching?', body: 'DJs align tempo for smooth transitions.', eventTitle: 'Fri', eventDate: '2026-11-27', eventUrl: 'https://hodclub.in' },
    fs.readFileSync(__dirname + '/assets/logo.png'), photo, await r.palette(null, 'x'));
  const m = await sharp(png).metadata(); assert.equal(m.width, 1080); assert.equal(m.height, 1920);
});
