'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const c = require('./core');
const service = require('./service');
const { lines } = require('./render');
const now = Date.parse('2026-11-18T06:00:00Z');
function batch() {
  return { id: 'test', date: '2026-11-18', revision: 1, status: 'ready',
    stories: [{ id: 's1', status: 'draft' }, { id: 's2', status: 'approved' }] };
}
test('settings default to manual, two unconsented reviewers, 09:00 India and no notifications', () => {
  const s = c.settings();
  assert.equal(s.enabled, false); assert.equal(s.notifyEnabled, false); assert.equal(s.prepareAt, '09:00');
  assert.deepEqual(s.reviewers.map(r => r.consent), [false, false]);
});
test('notification and video approvals cannot silently bypass consent/rights', () => {
  assert.throws(() => c.settings({ notifyEnabled: true }));
  assert.throws(() => c.settings({ reviewers: [{ phone: '919999999999', consent: false }], notifyEnabled: true, wabaId: '123456', templateConfirmed: true }));
  assert.throws(() => c.settings({ approvedClipIds: ['abcdefghijk'] }));
  assert.throws(() => c.settings({ prepareAt: '09:07' }));
  assert.throws(() => c.settings({ count: 10 }));
});
test('folder validation refuses arbitrary origins and local addresses', () => {
  assert.equal(c.folderId('https://drive.google.com/drive/folders/abcdefghijk'), 'abcdefghijk');
  for (const u of ['http://localhost/foo', 'https://evil.com/drive/folders/abcdefghijk', 'https://drive.google.com.evil.com/drive/folders/abcdefghijk'])
    assert.throws(() => c.folderId(u));
});
test('operational creative dates use IST calendar without changing POS night logic', () => {
  assert.equal(c.today(Date.parse('2026-11-18T19:00:00Z')), '2026-11-19');
  assert.throws(() => c.dateKey('2026-02-30'));
});
test('generation matches real dated events and keeps original event URL contract', () => {
  const events = [{ id: 'ev_live', date: '2026-11-18', title: 'Tonight', time: '8 PM', image: 'https://example.invalid/image.jpg' },
    { id: 'old', date: '2026-11-11', title: 'Last Wednesday' }];
  const p = c.plan('2026-11-18', 9, events, [], 0);
  assert.equal(p.length, 9);
  assert.ok(p.every(s => s.eventUrl === 'https://hodclub.in?event=ev_live'));
  assert.ok(p.every(s => s.audio === 'none' && s.status === 'draft'));
  assert.equal(new Set(p.map(s => s.title)).size, p.length);
  assert.throws(() => c.plan('2026-11-19', 7, events, [], 0));
});
test('footage is explicitly archival and requires a selected source', () => {
  const ev = [{ id: 'x', date: '2026-11-18', title: 'Live', image: 'x' }];
  assert.ok(!c.plan('2026-11-18', 7, ev, [], 0).some(s => s.type === 'video'));
  const v = c.plan('2026-11-18', 7, ev, [{ id: 'clip', name: 'Dance floor' }], 0).find(s => s.type === 'video');
  assert.match(v.sourceLabel, /Archive HOD/); assert.equal(v.source.id, 'clip');
});
test('approve is a local status change and returns a fresh revision', () => {
  const b = batch(), result = c.mutate(b, 'decide', { revision: 1, ids: ['s1'], decision: 'approved' }, now);
  assert.equal(result.revision, 2); assert.equal(result.stories[0].status, 'approved');
  assert.equal(b.stories[0].status, 'draft');
  assert.equal(result.published, undefined);
});
test('stale approvals and expired dates fail closed', () => {
  assert.throws(() => c.mutate(batch(), 'decide', { revision: 0, ids: ['s1'], decision: 'approved' }, now), /changed/);
  assert.throws(() => c.mutate({ ...batch(), date: '2026-11-17' }, 'markPosted', { revision: 1, id: 's2' }, now), /expired/);
});
test('change requests need feedback; unknown IDs cannot be silently accepted', () => {
  assert.throws(() => c.mutate(batch(), 'decide', { revision: 1, ids: ['s1'], decision: 'changes_requested' }, now));
  assert.throws(() => c.mutate(batch(), 'decide', { revision: 1, ids: ['unknown'], decision: 'approved' }, now));
});
test('only approved stories can receive an explicit staff-posted confirmation', () => {
  assert.throws(() => c.mutate(batch(), 'markPosted', { revision: 1, id: 's1' }, now));
  const b = c.mutate(batch(), 'markPosted', { revision: 1, id: 's2' }, now);
  assert.equal(b.stories[1].status, 'marked_posted');
  assert.throws(() => c.mutate(b, 'decide', { revision: 2, ids: ['s2'], decision: 'rejected' }, now));
});
test('reorder requires an exact permutation', () => {
  assert.throws(() => c.mutate(batch(), 'reorder', { revision: 1, ids: ['s1', 's1'] }, now));
  assert.deepEqual(c.mutate(batch(), 'reorder', { revision: 1, ids: ['s2', 's1'] }, now).stories.map(s => s.id), ['s2', 's1']);
});
test('review link is opaque, random, hashed at rest, never in public batch payload', () => {
  const a = service.newLink(), b = service.newLink();
  assert.equal(a.token.length, 43); assert.notEqual(a.token, b.token); assert.notEqual(a.token, a.linkHash);
  const safe = service.publicBatch({ ...batch(), linkHash: a.linkHash, linkExpiresAt: 1, generation: 'private', stories: [{ source: { secret: 'source' }, id: 's1' }] });
  assert.equal(safe.linkHash, undefined); assert.equal(safe.generation, undefined); assert.equal(safe.stories[0].source, undefined);
});
test('Instagram publishing is confined to instagram.js and the token only to the admin function', () => {
  for (const file of ['core.js', 'service.js', 'notify.js', 'sources.js', 'render.js', 'review.html']) {
    assert.doesNotMatch(fs.readFileSync(__dirname + '/' + file, 'utf8'), /media_publish|graph\.instagram\.com|INSTAGRAM_ACCESS_TOKEN/);
  }
  const idx = fs.readFileSync(__dirname + '/index.js', 'utf8');
  assert.equal(idx.match(/INSTAGRAM_ACCESS_TOKEN/g).length, 1);
  for (const fn of ['storyStudioReview', 'storyStudioGenerate', 'storyStudioDaily']) {
    assert.doesNotMatch(idx.split('exports.' + fn)[1].split('\n')[0] + idx.split('exports.' + fn)[1].split('\n')[1], /INSTAGRAM/);
  }
});
test('educational claims have source links or are labelled editorial', () => {
  assert.ok(c.EDUCATION.every(x => x.editorial || x.sourceLinks.length));
  assert.throws(() => lines('word '.repeat(300), 20, 4), /too long/);
});
test('dated Drive Story matching is exact and refuses ambiguous folders or events', () => {
  const events = [{ id: 'x', date: '2026-11-18', title: 'Wednesday', image: 'x' }];
  const stories = c.plan('2026-11-18', 7, events, [], 0);
  const file = { id: 'file1', path: 'Monthly artwork/Week 3/18 NOV Wednesday', name: 'INSTA STORY.jpg', mimeType: 'image/jpeg', width: 1080, height: 1920 };
  assert.equal(c.driveDate(file.path, '2026-11'), '2026-11-18');
  assert.equal(c.driveDate(file.path, '2026-12'), null);
  assert.equal(c.applyDriveArtwork(stories, events, [file], {}).stories[0].source.kind, 'drive-image');
  const ambiguous = c.applyDriveArtwork(stories, events, [file, { ...file, id: 'file2' }], {});
  assert.equal(ambiguous.stories[0].source.kind, 'poster');
  assert.match(ambiguous.warnings.join(), /ambiguous/);
  const duplicateEvents = c.applyDriveArtwork(stories, [...events, { ...events[0], id: 'y' }], [file], {});
  assert.equal(duplicateEvents.stories[0].source.kind, 'poster');
  assert.equal(c.hasDatedFolder('Footage/15 OCT Something'), true);
  assert.equal(c.hasDatedFolder('Footage/Crowd closeup'), false);
});
