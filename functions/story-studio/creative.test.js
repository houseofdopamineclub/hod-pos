'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { compose, week, HOOKS } = require('./creative');
test('Monday to Sunday week crosses months correctly', () => {
  assert.deepEqual(week('2026-12-01'), { start: '2026-11-30', end: '2026-12-06' });
});
test('fresh hooks precede recycled hooks and layouts vary within a batch', () => {
  const rows = Array.from({length:5},()=>({kind:'event',title:'old',type:'image'}));
  const recent = [{stories:HOOKS.slice(0,28).map(title=>({title}))}];
  const out = compose(rows, [], '2026-11-28', recent, 92);
  assert.ok(out.slice(0,4).every(s=>!recent[0].stories.some(r=>r.title===s.title)));
  assert.equal(new Set(out.slice(0,4).map(s=>s.creativeVariant)).size,4);
});
test('weekly companions contain only confirmed supplied week events and preserve all same-day acts', () => {
  const rows = Array.from({length:5},()=>({kind:'event',title:'old'}));
  const events = [{date:'2026-11-23',title:'A'}, {date:'2026-11-23',title:'B'}, {date:'2026-11-30',title:'Outside'}];
  const out = compose(rows,events,'2026-11-28',[],0);
  assert.equal(out.length,6);
  assert.equal(out[4].format,'story'); assert.equal(out[5].format,'feed');
  assert.equal(out[4].weekEvents.length,2);
});
test('looks rotate away from recent history and conversations are fresh, labelled and persisted', () => {
  const { makeScript } = require('./creative-history');
  const rows = [{ kind: 'conversation', eventDate: '2026-11-28' }, { kind: 'photo' }, { kind: 'weekly' }];
  const a = compose(rows, [], '2026-11-24', [], 4);
  const b = compose(rows, [], '2026-11-25', [{ stories: a }], 4);
  for (const k of ['conversation', 'photo']) {
    const x = a.find(s => s.kind === k), y = b.find(s => s.kind === k);
    assert.ok(x.conceptKey && x.layoutVariant && x.fontVariant);
    assert.notEqual(x.layoutVariant, y.layoutVariant, k);
  }
  const ca = a.find(s => s.kind === 'conversation').script, cb = b.find(s => s.kind === 'conversation').script;
  assert.ok(ca.imagined && ca.lines.length >= 4); assert.notEqual(ca.signature, cb.signature);
  const kept = compose([{ ...a[0] }, { kind: 'weekly' }], [], '2026-11-26', [], 9)[0];
  assert.equal(kept.layoutVariant, a[0].layoutVariant); assert.deepEqual(kept.script, a[0].script);
  assert.ok(new Set(Array.from({ length: 30 }, (_, i) => makeScript(i).signature)).size > 25);
});
test('uploaded custom copy keeps main title', () => {
  const out = compose([{ kind: 'footage', motion: 'uploaded', customCopy: true, title: 'Owner title', source: { kind: 'upload' } }, { kind: 'weekly' }], [], '2026-11-24', [], 1);
  assert.equal(out[0].title, 'Owner title');
});
