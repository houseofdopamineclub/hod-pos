'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('./core');
const observedWeek = require('../event-drive-import/drive-week-observed.json');

const settings = core.mergeSettings(null);
const NOW = core.istMs('2026-11-01', '09:00');
const poster = 'https://firebasestorage.googleapis.com/v0/b/x/o/p.jpg';

function monthEvents(month, days) {
  return days.map(d => ({ id: 'ev' + d, title: 'Night ' + d, date: `${month}-${String(d).padStart(2, '0')}`, image: poster }));
}

test('defaults match the agreed budgets', () => {
  assert.equal(settings.monthlyCap, 50000);
  assert.equal(settings.budgets.wed, 1000);
  assert.equal(settings.budgets.sat, 3000);
  assert.deepEqual(settings.reelDays, ['fri', 'sat', 'sun']);
});

test('folder names from the real Drive layout map to dates', () => {
  assert.equal(core.folderDate('21 SEPT MON', '2026-09'), '2026-09-21');
  assert.equal(core.folderDate('7 Nov', '2026-11'), '2026-11-07');
  assert.equal(core.folderDate('2026-11-07 Bollywood', '2026-11'), '2026-11-07');
  assert.equal(core.folderDate('07-11', '2026-11'), '2026-11-07');
  assert.equal(core.folderDate('21 SEPT MON', '2026-10'), null);
  assert.equal(core.folderDate('31 SEPT', '2026-09'), null);
  assert.equal(core.folderDate('WEEK 4', '2026-09'), null);
});

test('post, story and reel creatives are picked; platform exports are ignored', () => {
  assert.equal(core.classifyCreative('1 1.jpg', 'image/jpeg'), 'post');
  assert.equal(core.classifyCreative('11.jpg', 'image/jpeg'), 'post');
  assert.equal(core.classifyCreative('standee.jpg', 'image/jpeg'), null);
  assert.equal(core.classifyCreative('INSTA STORY.jpg', 'image/jpeg'), 'story');
  assert.equal(core.classifyCreative('REEL.mp4', 'video/mp4'), 'reel');
  assert.equal(core.classifyCreative('motion.mov', 'video/quicktime'), 'reel');
  assert.equal(core.classifyCreative('story_motion.mp4', 'video/mp4'), 'story');
  assert.equal(core.classifyCreative('INSTA POST.jpg', 'image/jpeg'), 'post');
  assert.equal(core.classifyCreative('bookmyshow V.jpg', 'image/jpeg'), null);
  assert.equal(core.classifyCreative('SWIGGY V', 'image/jpeg'), null);
});

test('observed week folders yield one story each and flag the duplicate', () => {
  const files = observedWeek.flatMap(f => f.files.map((name, i) => ({ id: f.id + i, name, mimeType: 'image/jpeg', folderName: f.folder })));
  const { byDate, warnings } = core.matchCreatives(files, '2026-09');
  assert.equal(Object.keys(byDate).length, observedWeek.length);
  assert.ok(Object.values(byDate).every(slot => slot.story && !slot.reel));
  // The 1:1 export wins over INSTA POST without a duplicate warning.
  assert.ok(Object.values(byDate).every(slot => slot.post.name === '1 1.jpg'));
  assert.deepEqual(warnings.map(w => w.date), ['2026-09-24']);
});

test('within budget every event keeps its weekday budget', () => {
  const plan = core.buildMonthPlan({ monthKey: '2026-11', events: monthEvents('2026-11', [4, 6, 7]), settings, creatives: null, nowMs: NOW });
  assert.deepEqual(plan.events.map(e => [e.day, e.budget]), [['wed', 1000], ['fri', 3000], ['sat', 3000]]);
  assert.equal(plan.planned, 7000);
  assert.equal(plan.overBudget, false);
});

test('budgets are only prefilled: going over the monthly limit warns but never reduces or skips', () => {
  const all = Array.from({ length: 30 }, (_, i) => i + 1);
  const plan = core.buildMonthPlan({ monthKey: '2026-11', events: monthEvents('2026-11', all), settings, creatives: null, nowMs: NOW });
  assert.ok(plan.overBudget);
  assert.ok(plan.events.every(e => e.status === 'ready' && e.budget === settings.budgets[e.day]));
  assert.ok(plan.events.every(e => e.endTime === '22:00' && e.startDaysBefore === 3 && e.reelBudget === 0));
});

test('reel ad runs only on Fri-Sun inside the ad window and is skipped when absent', () => {
  // Friday 6 Nov 2026 event, ads start Tuesday 3 Nov.
  const creatives = { byDate: { '2026-11-06': { story: { fileId: 's', name: 'INSTA STORY.jpg' }, reel: { fileId: 'r', name: 'REEL.mp4' } } }, warnings: [] };
  const plan = core.buildMonthPlan({ monthKey: '2026-11', events: monthEvents('2026-11', [6, 4]), settings, creatives, nowMs: NOW });
  const fri = plan.events.find(e => e.date === '2026-11-06');
  assert.equal(fri.start, '2026-11-03T00:00:00+05:30');
  assert.equal(fri.end, '2026-11-06T22:00:00+05:30');
  assert.deepEqual(fri.ads.map(a => a.kind), ['post', 'reel']);
  assert.deepEqual(fri.ads[1].activeWindows, [{ start: '2026-11-06T00:00:00+05:30', end: '2026-11-06T22:00:00+05:30' }]);
  assert.deepEqual(fri.ads[0].placements, ['feed', 'stories', 'reels']);
  const wed = plan.events.find(e => e.date === '2026-11-04');
  assert.deepEqual(wed.ads.map(a => a.kind), ['post']);
  assert.deepEqual(wed.ads[0].placements, ['feed']);
  assert.ok(wed.warnings.some(w => w.includes('Story file missing')));
  const dry = core.metaDryRun(fri);
  assert.equal(dry.adset.lifetime_budget, 300000);
  assert.equal(dry.campaign.status, 'PAUSED');
});

test('Sunday event starting Thursday runs its reel Fri-Sun only', () => {
  const creatives = { byDate: { '2026-11-08': { reel: { fileId: 'r', name: 'REEL.mp4' } } }, warnings: [] };
  const plan = core.buildMonthPlan({ monthKey: '2026-11', events: monthEvents('2026-11', [8]), settings, creatives, nowMs: NOW });
  assert.deepEqual(plan.events[0].ads[1].activeWindows, [{ start: '2026-11-06T00:00:00+05:30', end: '2026-11-08T22:00:00+05:30' }]);
});

test('missing poster, finished and unpublished events never get budget', () => {
  const events = [
    { id: 'a', title: 'No poster', date: '2026-11-07' },
    { id: 'b', title: 'Hidden', date: '2026-11-07', image: poster, published: false },
    { id: 'c', title: 'Past', date: '2026-11-07', image: poster },
  ];
  const plan = core.buildMonthPlan({ monthKey: '2026-11', events, settings, creatives: null, nowMs: core.istMs('2026-11-08', '12:00') });
  assert.deepEqual(plan.events.map(e => [e.title, e.status, e.budget]), [['No poster', 'finished', 0], ['Past', 'finished', 0]]);
  const upcoming = core.buildMonthPlan({ monthKey: '2026-11', events: events.slice(0, 1), settings, creatives: null, nowMs: NOW });
  assert.equal(upcoming.events[0].status, 'missing_poster');
  assert.equal(upcoming.planned, 0);
});

test('an after-midnight end time ends on the following morning', () => {
  const s = { ...settings, endTime: '01:00' };
  const plan = core.buildMonthPlan({ monthKey: '2026-11', events: monthEvents('2026-11', [7]), settings: s, creatives: null, nowMs: NOW });
  assert.equal(plan.events[0].end, '2026-11-08T01:00:00+05:30');
});

test('settings validation rejects bad input and normalises Drive links', () => {
  const ok = core.validateSettings({ ...settings, driveFolders: { '2026-11': 'https://drive.google.com/drive/u/0/folders/1I9erMWr7m6HwCWHttRpX6b85SUYtqTmb?usp=sharing' }, extra: 'x' });
  assert.equal(ok.driveFolders['2026-11'], 'https://drive.google.com/drive/folders/1I9erMWr7m6HwCWHttRpX6b85SUYtqTmb');
  assert.equal(ok.extra, undefined);
  for (const bad of [
    { monthlyCap: 0 }, { monthlyCap: 1.5 }, { overBudgetRule: 'spend_all' }, { endTime: '25:00' },
    { startDaysBefore: 40 }, { budgets: { ...settings.budgets, fri: -1 } }, { reelDays: ['funday'] },
    { driveFolders: { '2026-11': 'https://evil.example/folders/1I9erMWr7m6HwCWHttRpX6b85SUYtqTmb' } },
  ]) {
    assert.throws(() => core.validateSettings({ ...settings, ...bad }), core.PlanError, JSON.stringify(bad));
  }
});

test('Drive 1:1 file is the Feed creative; website poster is only a fallback', () => {
  const creatives = core.matchCreatives([
    { id: 'p', name: 'INSTA POST.jpg', mimeType: 'image/jpeg', folderName: '07 NOV SAT', width: 1080, height: 1350 },
    { id: 'sq', name: '1 1.jpg', mimeType: 'image/jpeg', folderName: '07 NOV SAT', width: 2160, height: 2160 },
    { id: 'small', name: '1 1.jpg', mimeType: 'image/jpeg', folderName: '08 NOV SUN', width: 800, height: 800 },
  ], '2026-11');
  const events = [
    { id: 'a', title: 'Sat', date: '2026-11-07' },
    { id: 'b', title: 'Sun', date: '2026-11-08' },
    { id: 'c', title: 'Fri', date: '2026-11-06', image: poster },
  ];
  const plan = core.buildMonthPlan({ monthKey: '2026-11', events, settings, creatives, nowMs: NOW });
  const [fri, sat, sun] = plan.events;
  assert.equal(sat.status, 'ready');
  assert.deepEqual([sat.ads[0].feed.source, sat.ads[0].feed.fileId], ['drive', 'sq']);
  assert.ok(sun.warnings.some(w => w.includes('below 1080')));
  assert.equal(fri.ads[0].feed.source, 'website');
  assert.ok(fri.warnings.some(w => w.includes('using the website poster')));
  assert.deepEqual(core.metaDryRun(sat).ads[0].feedImage, { driveFile: 'sq' });
  assert.equal(plan.planned, 9000);
});

test('ad copy follows the owner layout and the headline drops DJ and "Live at HOD"', () => {
  const c = core.buildAdCopy({ title: 'SAHIL — Halloween Hangover — Live at HOD', dj: 'SAHIL', genre: 'Bollywood', time: '8:00 PM', date: '2026-10-31', description: 'Fog, mirrors and bass. HOD goes dark.' });
  assert.equal(c.headline, 'DJ SAHIL LIVE AT HOD | HALLOWEEN HANGOVER');
  assert.equal(core.buildAdCopy({ title: 'Halloween Party', date: '2026-10-31' }).headline, 'HALLOWEEN PARTY AT HOD CLUB');
  assert.equal(core.buildAdCopy({ title: 'X', dj: 'DJ Rox', date: '2026-10-31' }).headline, 'DJ ROX LIVE AT HOD | X');
  const lines = c.primaryText.split('\n');
  assert.equal(lines[0], 'Fog, mirrors and bass. HOD goes dark.');
  assert.ok(lines.includes('🎧 SAHIL'));
  assert.ok(lines.includes('🎶 Bollywood'));
  assert.ok(lines.includes('📅 Saturday, 31 Oct 2026'));
  assert.ok(lines.includes('⏰ 8 PM onwards'));
  assert.ok(c.primaryText.includes('GUESTLIST CLOSES POST 9 PM'));
  assert.ok(c.primaryText.includes('hodclub.in'));
  assert.ok(c.primaryText.includes('+91 96864 44906'));
  const bare = core.buildAdCopy({ title: 'Night', date: '2026-10-30', time: 'late' });
  assert.ok(!bare.primaryText.includes('🎧'));
  assert.ok(bare.primaryText.includes('⏰ 8 PM onwards'));
});

test('a reel uploaded on the card is used even when Drive has no reel', () => {
  const settings = core.mergeSettings({});
  const planEvent = {
    eventId: 'thu', title: 'Thirsty Thursday', date: '2026-10-29', status: 'ready', reel: null,
    ads: [{ kind: 'post', feed: { source: 'website', url: 'https://x/p.jpg' } }], warnings: [],
  };
  const base = { postBudget: 1000, reelBudget: 3000, startDaysBefore: 4, endTime: '22:00', reelAllDays: false,
    copy: { headline: 'H', primaryText: 'T', description: '' } };
  const now = core.istMs('2026-10-23', '12:00');
  assert.equal(core.buildPublishEvent(planEvent, base, settings, now).ads.length, 1);
  const out = core.buildPublishEvent(planEvent, { ...base, reelUpload: { storagePath: 'event-reels/abc-123.mp4', name: 'my reel.mp4' } }, settings, now);
  assert.deepEqual(out.ads[1].reel, { source: 'storage', storagePath: 'event-reels/abc-123.mp4', name: 'my reel.mp4', mimeType: 'video/mp4' });
  assert.equal(out.reelBudget, 3000);
  assert.throws(() => core.buildPublishEvent(planEvent, { ...base, reelUpload: { storagePath: '../secret.mp4' } }, settings, now), /not valid/);
});
