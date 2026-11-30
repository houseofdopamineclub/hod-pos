const test = require('node:test'), assert = require('node:assert/strict');
const c = require('./core');
test('Sunday promo in Saturday batch retains Sunday identity',()=>{
  const events=[{id:'sat',date:'2026-11-28',title:'Saturday',image:'sat.jpg'},
    {id:'sun',date:'2026-11-29',title:'Sunday',image:'sun.jpg'}];
  const rows=c.plan('2026-11-28',7,events,[{id:'clip',path:'2026-11-29',name:'Promo'}],0);
  const video=rows.find(s=>s.type==='video');
  assert.equal(video.eventDate,'2026-11-29'); assert.equal(video.eventTitle,'Sunday');
});
test('dated video is omitted rather than assigned to an ambiguous same-day event',()=>{
  const events=[{id:'a',date:'2026-11-28',title:'A'},{id:'b',date:'2026-11-28',title:'B'}];
  assert.ok(!c.plan('2026-11-28',5,events,[{id:'clip',path:'2026-11-28'}],0).some(s=>s.type==='video'));
});
