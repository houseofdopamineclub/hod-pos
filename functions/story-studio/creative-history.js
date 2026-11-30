'use strict';
// Durable creative choices (concept/layout/font/conversation) chosen against recent
// batches so consecutive days avoid repeating the same look. Pools are finite: this
// minimises repetition over the recent window, it does not promise uniqueness forever.

const LOOKS = {
  footage: ['lower-stack', 'centre-script', 'side-rail'],
  uploaded: ['lower-stack', 'centre-script', 'side-rail'],
  photo: ['taped-print', 'full-bleed', 'film-strip'],
  conversation: ['dusk-thread', 'floating-cards', 'split-reveal'],
  weekly: ['shaped-collage', 'night-ladder', 'scatter-wall'],
};
const FONTS = ['script', 'sans', 'serif'];
const SHAPESETS = [['arch', 'round', 'notch', 'pill'], ['pill', 'bevel', 'arch', 'wave'], ['circle', 'notch', 'round', 'arch'], ['wave', 'pill', 'circle', 'bevel']];

const rnd = seed => { let s = (seed >>> 0) || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); };
const hash = s => [...String(s)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);

/** Count how recently/often each value appeared in recent stories for a key. */
function usage(recent, kind, key) {
  const score = new Map();
  (recent || []).forEach((b, bi) => (b.stories || []).forEach(s => {
    if (s.kind !== kind && !(kind === 'uploaded' && s.motion === 'uploaded')) return;
    const v = key === 'script' ? s.script?.signature : s[key];
    if (v == null) return;
    score.set(v, (score.get(v) || 0) + 1 / (1 + bi));
  }));
  return score;
}
/** Least-recently-used choice; ties broken by seed. */
function leastUsed(options, used, seed, avoid = []) {
  const r = rnd(seed);
  return options.map(o => ({ o, s: (used.get(o) || 0) + (avoid.includes(o) ? 5 : 0) + r() * 0.01 })).sort((a, b) => a.s - b.s)[0].o;
}

// ---------- conversation line pools (grounded: day + act + venue only) ----------
const GROUPS = ['weekend committee', 'no more next time', 'the usual suspects', 'koramangala sundowners', 'plans not maybes', 'office escapees', 'the late shift', 'dance floor delegation', '5th block regulars', 'one more song club', 'tuesday is a vibe', 'reply all'];
const NAMES = ['Tanvi', 'Kabir', 'Meher', 'Ira', 'Dev', 'Zoya', 'Rhea', 'Arjun', 'Neel', 'Sana', 'Vikram', 'Pia', 'Aditi', 'Rohan', 'Kavya', 'Nikhil', 'Isha', 'Varun', 'Anaya', 'Siddharth', 'Mira', 'Farhan', 'Diya', 'Aarav'];
const OPEN = ['ok who is actually free {day}', 'plot twist: we leave the sofa {day}', 'need one proper night out', 'are we doing this or "maybe"-ing again', 'calendar check. {day}?', 'it has been three weeks. three.', 'someone save this week from being boring', 'I refuse to spend {day} on the couch', 'vote: going out {day}. yes or yes', 'my playlist is begging for real speakers'];
const ASK = ['depends. what is the plan', 'only if the music is good', 'who is playing?', 'where though', 'convince me in one message', 'I could be persuaded', 'is it a dancing night or a sitting night', 'tell me it is not another quiz night'];
const PITCH = ['{artist} at HOD', 'HOD has {artist} on {day}', '{artist}. HOD. {day}.', 'it is {artist} at HOD', 'HOD Koramangala, {artist}, {day}', 'check HOD — {artist} is on {day}'];
const AGREE = ['say less', 'ok I am in', 'fine. you win', 'already picking an outfit', 'I was waiting for someone to say this', 'front of the floor or nothing', 'cancelling my "early night"', 'in. obviously'];
const CLOSE = ['booking for all of us — hodclub.in', 'sending the link now', 'link in 2 min', 'I will grab passes on hodclub.in', 'booking before anyone changes their mind', 'tickets on hodclub.in, doing it now'];
const AFTER = ['outfit call at 9', 'see you on the floor', 'this is why we keep you', 'finally', 'nobody bail', 'meet outside at 9:30', 'group photo before, not after', 'saving my energy already'];

/** A fresh, grounded conversation; signature lets history avoid near-repeats. */
function makeScript(seed, recentSigs = new Set()) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const r = rnd(seed + attempt * 7919), pick = a => a[Math.floor(r() * a.length)];
    const names = []; while (names.length < 3) { const n = pick(NAMES); if (!names.includes(n)) names.push(n); }
    const order = [Math.floor(r() * 3)]; const nxt = () => { let k; do k = Math.floor(r() * 3); while (k === order[order.length - 1]); order.push(k); return k; };
    const lines = [[order[0], pick(OPEN)], [nxt(), pick(ASK)]];
    if (r() < .5) lines.push([nxt(), pick(PITCH)], [-1, pick(CLOSE)]);
    else lines.push([-1, pick(PITCH)], [nxt(), pick(AGREE)], [-1, pick(CLOSE)]);
    if (lines.length < 5) lines.push([nxt(), pick(AFTER)]);
    const sc = { group: pick(GROUPS), who: names, lines: lines.slice(0, 5), imagined: true };
    sc.signature = hash(sc.group + sc.lines.map(l => l[1]).join('|')).toString(36);
    const sigOpen = sc.lines[0][1];
    if (!recentSigs.has(sc.signature) && !recentSigs.has('o:' + sigOpen)) return sc;
  }
  const sc = { group: GROUPS[seed % GROUPS.length], who: NAMES.slice(seed % 20, seed % 20 + 3), lines: [[0, OPEN[seed % OPEN.length]], [1, ASK[seed % ASK.length]], [-1, PITCH[seed % PITCH.length]], [2, AGREE[seed % AGREE.length]]], imagined: true };
  sc.signature = 'fb' + seed; return sc;
}

/** Assign durable look metadata; existing values are kept so re-renders/edits are stable. */
function assignLook(story, recent, seed, date) {
  const kind = story.motion === 'uploaded' ? 'uploaded' : story.kind;
  const opts = LOOKS[kind]; if (!opts) return story;
  const weekend = [0, 5, 6].includes(new Date((date || story.eventDate || '2026-01-01') + 'T00:00:00Z').getUTCDay());
  const out = { ...story };
  if (!out.layoutVariant) out.layoutVariant = leastUsed(opts, usage(recent, kind, 'layoutVariant'), seed + (weekend ? 1 : 0));
  if (!out.fontVariant) out.fontVariant = leastUsed(FONTS, usage(recent, kind, 'fontVariant'), seed * 3 + (weekend ? 2 : 0));
  if (!out.conceptKey) out.conceptKey = `${kind}:${out.layoutVariant}:${out.fontVariant}:${weekend ? 'weekend' : 'weekday'}`;
  if (kind === 'weekly' && !out.shapeSet) out.shapeSet = SHAPESETS[(seed + hash(story.weekStart || '')) % SHAPESETS.length];
  if (kind === 'conversation' && !out.script) {
    const sigs = new Set();
    (recent || []).forEach(b => (b.stories || []).forEach(s => { if (s.script?.signature) { sigs.add(s.script.signature); if (s.script.lines?.[0]) sigs.add('o:' + s.script.lines[0][1]); } }));
    out.script = makeScript(seed + hash(date || ''), sigs);
  }
  return out;
}

module.exports = { LOOKS, FONTS, SHAPESETS, assignLook, makeScript, usage, leastUsed };
