'use strict';
const crypto = require('node:crypto');
const { assignLook } = require('./creative-history');
const HOOKS = [
  'THE GROUP CHAT NEEDS A PLAN.', 'YOUR NEXT GREAT NIGHT STARTS HERE.',
  'LESS SCROLLING. MORE DANCING.', 'MEET YOU WHERE THE MUSIC IS.',
  'ONE NIGHT. YOUR PEOPLE.', 'GOT PLANS? NOW YOU DO.',
  'SAVE THE DATE. BRING THE ENERGY.', 'THIS DESERVES A NIGHT OUT.',
  'WHO IS ON YOUR GUEST LIST?', 'YOUR PLAYLIST HAS PLANS.',
  'MAKE ROOM FOR A LITTLE LOUD.', 'SEND THIS TO YOUR PLUS ONE.',
  'THE DANCE FLOOR IS CALLING.', 'GOOD COMPANY. GREAT SOUND.',
  'A NIGHT WORTH GETTING READY FOR.', 'TAKE THE GROUP CHAT OFFLINE.',
  'LET THE MUSIC MAKE THE PLANS.', 'YOUR NEXT MEMORY HAS A SOUNDTRACK.',
  'NOT ANOTHER NIGHT ON THE SOFA.', 'MEET AT HOD?',
  'A LITTLE LESS MAYBE. A LITTLE MORE MUSIC.', 'PICK YOUR PEOPLE. PICK YOUR NIGHT.',
  'DRESS UP. SHOW UP. TUNE IN.', 'THE PLAN IS SIMPLE. DANCE.',
  'MAKE THIS YOUR NEXT NIGHT OUT.', 'SOME PLANS DESERVE A YES.',
  'YOUR NIGHT. TURNED UP.', 'FOR THE FRIEND WHO ALWAYS SAYS NEXT TIME.',
  'FROM SAVED POST TO ACTUAL PLAN.', 'SEE YOU IN THE FRONT ROW.',
  'BRING YOUR PEOPLE TO THE MUSIC.', 'THIS ONE BELONGS IN THE GROUP CHAT.',
];
function week(date) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  const start = d.toISOString().slice(0, 10);
  d.setUTCDate(d.getUTCDate() + 6);
  return { start, end: d.toISOString().slice(0, 10) };
}
function compose(rows, events, date, recent = [], seed = crypto.randomInt(1000000)) {
  const used = new Set(recent.flatMap(b => (b.stories || []).map(s => s.title)));
  let pool = HOOKS.filter(h => !used.has(h));
  if (pool.length < rows.length) pool = [...pool, ...HOOKS.filter(h => used.has(h))];
  // Keep unused hooks ahead of recycled ones even when the catalogue is nearly exhausted.
  const fresh = pool.filter(h => !used.has(h)), old = pool.filter(h => used.has(h));
  const rotate = a => a.length ? a.slice(seed % a.length).concat(a.slice(0, seed % a.length)) : [];
  const rotated = [...rotate(fresh), ...rotate(old)];
  let i = 0;
  const result = rows.map((s, n) => ({ ...s, creativeVariant: (seed + n) % 6,
    ...((s.kind === 'event' || s.kind === 'footage') && s.motion !== 'uploaded' && s.customCopy !== true ? { title: rotated[i++ % rotated.length] } : {}) }));
  const { start, end } = week(date);
  const weekEvents = events.filter(e => e.date >= start && e.date <= end)
    .map(e => ({ title: e.title, date: e.date, image: e.image }));
  // Weekly takes its own reserved slot; legacy plans without one fall back to the last row.
  let slot = result.findIndex(s => s.kind === 'weekly');
  if (slot < 0) slot = result.length - 1;
  const base = { ...result[slot], kind: 'weekly', title: 'THIS WEEK AT HOD',
    body: start + ' — ' + end, eventTitle: 'Weekly lineup', eventDate: start,
    eventUrl: 'https://hodclub.in', weekStart: start, weekEnd: end, weekEvents,
    type: 'image', source: null, sourceLinks: [], sourceLabel: 'Confirmed published HOD weekly events', style: 'weekly' };
  // Keep the requested daily story count; the feed export is an additional companion.
  const look = assignLook({ ...base, layoutVariant: undefined, fontVariant: undefined, conceptKey: undefined, shapeSet: undefined }, recent, seed + slot, date);
  Object.assign(base, { layoutVariant: look.layoutVariant, fontVariant: look.fontVariant, conceptKey: look.conceptKey, shapeSet: look.shapeSet });
  result[slot] = { ...base, format: 'story', type: weekEvents.length ? 'video' : 'image', audio: 'none' };
  result.push({ ...base, format: 'feed' });
  return result.map((s, n) => ({ ...(s.kind === 'weekly' ? s : assignLook(s, recent, seed + n * 13, date)), id: 's' + (n + 1) }));
}
module.exports = { compose, week, HOOKS };
