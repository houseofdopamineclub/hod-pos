'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { live, messages } = require('./completion');
test('owner policy accepts successful HighApe submission, not failed/rejected/missing links', () => {
  for (const status of ['inreview','private','publish']) {
    const r = { state:'listed',status,url:'https://highape.com/bangalore/events/example' };
    assert.equal(live(r,'highape'),true);
    assert.equal(live(r,'bookmyshow'),false);
    assert.equal(r.status,status);
  }
  for (const state of ['failed','rejected','needs_attention']) assert.equal(live({state,url:'https://example.com'},'highape'),false);
  assert.equal(live({state:'listed',url:''},'highape'),false);
});
test('manager message discloses HighApe policy rather than claiming public approval', () => {
  const platforms = Object.fromEntries(['highape','bookmyshow','sortmyscene','eventbrite','skillbox','district']
    .map(p => [p, {state:p === 'highape' ? 'listed' : 'live',url:`https://${p}.com/event`}]));
  assert.match(messages('2026-11',[{date:'2026-11-04',title:'Example',platforms}]).join(''),/public review may still be pending/);
  platforms.highape.state = 'live';
  assert.match(messages('2026-11',[{date:'2026-11-04',title:'Example',platforms}])[0],/^HOD — all platforms live/);
});
test('District must be live, never draft or just in review, for completion', () => {
  for (const state of ['draft','ready','review','awaiting_venue_approval','listed','existing'])
    assert.equal(live({state,status:'live',url:'https://district.in/event'},'district'),false);
  assert.equal(live({state:'live',url:'https://district.in/event'},'district'),true);
});
