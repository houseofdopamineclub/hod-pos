'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const r = require('./render');
const logoP = fs.readFile(path.join(__dirname, 'assets/logo.png'));
const posterP = sharp({ create: { width: 800, height: 1000, channels: 3, background: '#7a1f4a' } }).jpeg().toBuffer();
const ev = { eventTitle: 'Test Night', eventDate: '2025-11-18', title: 'Your Tuesday just found its soundtrack.' };

test('every poster variant renders at story and feed sizes', async () => {
  const [logo, poster] = await Promise.all([logoP, posterP]);
  for (const format of ['story', 'feed']) for (let v = 0; v < 3; v++) {
    const m = await sharp(await r.compose({ ...ev, kind: 'event', format, creativeVariant: v }, logo, poster)).metadata();
    assert.deepStrictEqual([m.width, m.height], [1080, format === 'feed' ? 1350 : 1920]);
  }
});
test('variants differ visually', async () => {
  const [logo, poster] = await Promise.all([logoP, posterP]);
  const a = await r.compose({ ...ev, kind: 'event', creativeVariant: 0 }, logo, poster);
  const b = await r.compose({ ...ev, kind: 'event', creativeVariant: 1 }, logo, poster);
  assert.notStrictEqual(a.toString('base64').slice(0, 5000), b.toString('base64').slice(0, 5000));
});
test('weekly lists seven days and fetches each event poster', async () => {
  const [logo, poster] = await Promise.all([logoP, posterP]);
  const seen = [];
  const story = { kind: 'weekly', title: 'Seven nights', weekStart: '2025-11-17', weekEvents: [{ title: 'A', date: '2025-11-18', image: 'a' }, { title: 'B', date: '2025-11-18', image: 'b' }] };
  assert.strictEqual(r.weekDays(story).length, 7);
  assert.strictEqual(r.weekDays(story)[1].events.length, 2);
  await r.compose(story, logo, null, { posterFor: async e => { seen.push(e.image); return poster; } });
  assert.ok(seen.includes('a') && seen.includes('b'));
});
test('headline fitting shrinks instead of clipping, rejects absurd text', () => {
  const f = r.fit('A rather long conversational headline that should wrap cleanly', { maxWidth: 936, maxLines: 3, maxSize: 96, upper: true });
  assert.ok(f.lines.length <= 3 && f.size < 96);
  assert.throws(() => r.fit('word '.repeat(200), { maxWidth: 936, maxLines: 3, maxSize: 60 }));
});
test('video keeps full frame and audio only when requested', () => {
  const muted = r.videoArgs('i', 'o', 'out', {}), loud = r.videoArgs('i', 'o', 'out', { preserveAudio: true });
  assert.ok(muted.join(' ').includes('force_original_aspect_ratio=decrease') && muted.includes('-an'));
  assert.ok(!loud.includes('-an') && loud.includes('0:a?'));
});
