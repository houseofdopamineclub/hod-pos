'use strict';
// Promo video planning (pure, no I/O): copy, look, logo moments, length and the
// beat-synced shot list. The renderer (promo.js) only executes this plan.

const LOOKS = ['punch', 'glitch', 'luxe', 'stack'];
// Saved styles the owner names in the Promo Bot (Nov 2026 references):
// fast = HOD Anniversary (~0.8 s cuts, red neon line on almost every shot, logo pinned top);
// cinematic = Halloween (~2 s shots, handwritten neon text, logo pinned top).
const STYLES = { fast: { pace: .8 }, cinematic: { pace: 2 } };
const NEON = Object.keys(STYLES);
// Logo moments: the small corner mark is always on; bold moments rotate so not
// every promo ends (or breaks) the same way.
const LOGOS = ['mid+bold-end', 'bold-end', 'mid+classic-end', 'classic-end'];
const LINES = [
  'CANCEL YOUR SUNDAY PLANS.', 'SLEEP IS OVERRATED.', 'YOUR EX WON’T BE THERE. PROBABLY.', 'DRESS LIKE YOU MEAN IT.',
  'THE GROUP CHAT IS ALREADY PLANNING.', 'BAD DECISIONS. GOOD MUSIC.', 'TOMORROW CAN WAIT.', 'WE SAVED YOU A SPOT ON THE FLOOR.',
  'LOUD MUSIC. LOUDER MEMORIES.', 'NO PLUS-ONES FOR BORING PEOPLE.', 'YOUR PLAYLIST COULD NEVER.', 'COME EARLY. LEAVE LEGENDARY.',
];
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const hash = s => [...String(s)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
const rnd = seed => { let s = (seed >>> 0) || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); };
const clean = (s, max = 60) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

/** "8:00 PM" / "20:00" / "8pm" -> "8 PM" (or "8:30 PM"). Unknown formats pass through. */
function timeLabel(t) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?$/i.exec(String(t || '').trim());
  if (!m) return clean(t, 16).toUpperCase();
  let h = +m[1]; const min = m[2] && m[2] !== '00' ? ':' + m[2] : '';
  let ap = m[3] ? m[3].toUpperCase() + 'M' : '';
  if (!ap) { ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; }
  return h + min + ' ' + ap;
}
function dateParts(date) {
  const d = new Date(date + 'T00:00:00Z');
  return { day: DAYS[d.getUTCDay()], short: DAYS[d.getUTCDay()].slice(0, 3), dd: d.getUTCDate(), mon: MONTHS[d.getUTCMonth()] };
}
/** Hook word(s): TONIGHT / THIS SATURDAY / SAT 12 DEC, relative to the day the promo is made. */
function hookWords(date, madeOn) {
  const p = dateParts(date), diff = Math.round((Date.parse(date) - Date.parse(madeOn)) / 86400000);
  if (diff === 0) return ['TONIGHT.'];
  if (diff === 1) return ['TOMORROW', 'NIGHT.'];
  if (diff > 1 && diff < 7) return ['THIS', p.day + '.'];
  return [p.short, p.dd + ' ' + p.mon + '.'];
}
/** Split "ARTIST — Title — Live at HOD" into a short show title. */
function showTitle(eventTitle, artist) {
  const parts = String(eventTitle || '').split(/\s+[—–|-]\s+/).map(x => x.trim()).filter(Boolean)
    .filter(x => !/^live at hod$/i.test(x) && x.toUpperCase() !== String(artist || '').toUpperCase());
  return clean(parts[0] || '', 40).toUpperCase();
}
/**
 * Everything the owner did not type is written automatically. Typed text is used verbatim.
 * input: { title, artist, date, time, text, eventTitle } ; recentLines: lines used lately.
 */
function copy(input, madeOn, seed, recentLines = []) {
  const artist = clean(input.artist, 40).toUpperCase();
  const title = clean(input.title, 40).toUpperCase() || showTitle(input.eventTitle, artist) || (artist ? artist + ' LIVE' : 'HOD NIGHTS');
  const p = dateParts(input.date);
  const own = (Array.isArray(input.lines) ? input.lines : String(input.text || '').split(/\n|\s\|\s/)).map(x => clean(x, 60)).filter(Boolean).slice(0, 3);
  const captions = (Array.isArray(input.captions) ? input.captions : []).map(x => clean(x, 40)).filter(Boolean).slice(0, 12);
  // The owner's own on-screen lines are used before any canned party line.
  let lines = own.length ? own : captions.slice(0, 3);
  if (!lines.length) {
    const r = rnd(seed), pool = LINES.map(l => ({ l, s: (recentLines.includes(l) ? 10 : 0) + r() })).sort((a, b) => a.s - b.s);
    lines = [pool[0].l, pool[1].l];
  }
  return { title, artist, hook: hookWords(input.date, madeOn), dateLabel: p.short + ' · ' + p.dd + ' ' + p.mon,
    timeLabel: input.time ? timeLabel(input.time) + ' ONWARDS' : '', lines, ownText: own.length > 0, ...(captions.length ? { captions } : {}),
    cta: 'BOOK ON HODCLUB.IN', venue: 'HOD · KORAMANGALA · 21+' };
}
/** Least recently used look and logo plan across recent promo Stories. */
function chooseLook(recentPromos, seed) {
  const score = (opts, key) => {
    const used = new Map(); (recentPromos || []).forEach((p, i) => { if (p?.[key]) used.set(p[key], (used.get(p[key]) || 0) + 1 / (1 + i)); });
    const r = rnd(seed + key.length);
    return opts.map(o => ({ o, s: (used.get(o) || 0) + r() * .01 })).sort((a, b) => a.s - b.s)[0].o;
  };
  return { look: score(LOOKS, 'look'), logo: score(LOGOS, 'logo') };
}

/**
 * Length + shot list in beats. media: [{ i, video, duration }]; beat = seconds per beat.
 * The tool decides 15–30 s from how much footage there is.
 */
function timeline(media, { beat = 60 / 124, look = 'punch', logo = 'bold-end', artist = false, seed = 1, pace = 0, order: wanted = null, length = 0, hold = null } = {}) {
  if (!media.length) throw new Error('Add at least one video or photo.');
  const material = media.reduce((n, m) => n + (m.video ? Math.min(m.duration || 0, 20) : 2.2), 0);
  const target = length ? Math.max(15, Math.min(30, length)) : Math.max(15, Math.min(30, 6 + material * .85));
  const neon = NEON.includes(look);
  if (neon) logo = 'classic-end';
  const cutSecs = pace || (neon ? STYLES[look].pace : 0);
  const even = s => Math.max(2, 2 * Math.ceil(s / beat / 2));
  // Fast pace: about one cut per beat so every clip and photo is seen, usually more than once.
  const unit = beat < .36 ? 2 : 1;
  const endB = even(3.4), artistB = artist ? even(1.9) : 0, midB = logo.startsWith('mid') ? even(1) : 0;
  let total = Math.max(4 * Math.round(target / beat / 4), endB + artistB + midB + 8);
  while (total * beat > 30.01) total -= 4;
  while (total * beat < 14.99) total += 4;
  const paced = cutSecs ? Math.max(1, Math.round(Math.max(.3, Math.min(4, cutSecs)) / beat)) : 0;
  const pattern = paced ? (look === 'cinematic' ? [paced, paced, paced + 1, paced] : [paced])
    : (look === 'luxe' ? [2, 1, 1, 2, 1, 1] : look === 'stack' ? [1, 1, 2, 1, 1, 1] : [1, 1, 1, 2, 1, 1, 1, 1]).map(x => x * unit);
  const firstLen = paced || 2 * unit;
  const cutLens = tot => {
    const footB = tot - endB - artistB - midB;
    const lens = [Math.min(firstLen, footB)]; let used = lens[0], k = 0;
    while (used < footB) { const l = Math.min(pattern[k++ % pattern.length], footB - used); lens.push(l); used += l; }
    return lens;
  };
  // Never show the same photo twice. Each photo is one shot; a clip may give several shots,
  // each a different moment (one per ~2 s of clip, at most 4), so it never looks repeated.
  const slots = m => m.video ? Math.max(1, Math.min(4, Math.floor(Math.min(m.duration || 0, 120) / 2))) : 1;
  const capacity = media.reduce((n, m) => n + slots(m), 0);
  let lens = cutLens(total);
  // Not enough different pictures for fast cuts: make the promo shorter (down to 15 s)...
  while (lens.length > capacity && (total - 4) * beat >= 14.99 && total - 4 >= endB + artistB + midB + 2) { total -= 4; lens = cutLens(total); }
  // ...and if still too few, hold each picture a little longer instead of repeating it.
  if (lens.length > capacity) {
    const footB = lens.reduce((n, l) => n + l, 0), n = Math.max(1, capacity);
    lens = Array.from({ length: n }, (_, j) => Math.floor(footB * (j + 1) / n) - Math.floor(footB * j / n));
  }
  const r = rnd(seed);
  // Owner/planner clip order: indices in the wanted order (missing ones are appended).
  const seq = Array.isArray(wanted) ? [...new Set(wanted.filter(i => media.some(m => m.i === i)))] : [];
  for (const m of media) if (seq.length && !seq.includes(m.i)) seq.push(m.i);
  const firstVideo = media.find(m => m.video);
  const first = seq.length ? media.find(m => m.i === seq[0]) : firstVideo || media[0];
  // Every upload once; remaining shots are extra moments of clips (longest clips first).
  const count = new Map(media.map(m => [m.i, 1]));
  const room = media.filter(m => m.video).map(m => ({ i: m.i, left: slots(m) - 1, d: m.duration || 0 })).sort((x, y) => y.d - x.d);
  let extra = lens.length - media.length;
  while (extra > 0 && room.some(v => v.left > 0)) for (const v of room) if (extra > 0 && v.left > 0) { v.left--; extra--; count.set(v.i, count.get(v.i) + 1); }
  // Spread each source evenly through the edit (stratified random positions), hook clip first.
  count.set(first.i, count.get(first.i) - 1);
  const keyed = [];
  for (const [i, c] of count) for (let k = 0; k < c; k++) keyed.push({ i, key: (k + r()) / c });
  let order = [first.i, ...keyed.sort((x, y) => x.key - y.key).map(x => x.i)];
  if (seq.length) {
    // Planned order: play every upload in sequence, then extra moments of clips in the same order.
    order = [];
    count.set(first.i, count.get(first.i) + 1);
    for (let r = 0; order.length < lens.length && r < 8; r++) for (const i of seq) if ((count.get(i) || 0) > r) order.push(i);
  }
  for (let j = 1; j < order.length; j++) {
    if (order[j] !== order[j - 1]) continue;
    const x = order.findIndex((v, q) => q > j && v !== order[j - 1] && order[q - 1] !== order[j] && order[q + 1] !== order[j]);
    if (x > 0) [order[j], order[x]] = [order[x], order[j]];
  }
  order = order.slice(0, lens.length);
  // Planned AI shots / a talking host (held sources) play once, at their planned place (open / mid / end);
  // only ordinary footage fills the rest with extra moments.
  if (hold && seq.length && seq.some(i => hold[i])) {
    const pinned = seq.filter(i => hold[i]);
    const floating = seq.filter(i => !hold[i]);
    const want = Math.max(0, lens.length - pinned.length), fl = [];
    for (let k = 0; fl.length < want && k < 8; k++) for (const i of floating) if (fl.length < want && k < slots(media.find(m => m.i === i))) fl.push(i);
    if (fl.length + pinned.length < lens.length) {
      const footB = lens.reduce((n, l) => n + l, 0), n = Math.max(1, fl.length + pinned.length);
      lens = Array.from({ length: n }, (_, j) => Math.floor(footB * (j + 1) / n) - Math.floor(footB * j / n));
    }
    order = [...fl];
    pinned.forEach((i, k) => {
      const before = seq.slice(0, seq.indexOf(i)).filter(x => floating.includes(x)).length;
      const frac = floating.length ? before / floating.length : pinned.length > 1 ? k / (pinned.length - 1) : 1;
      const pos = Math.round(frac * fl.length) + k;
      order.splice(Math.min(pos, order.length), 0, i);
    });
  }
  // Held sources (AI shots, a talking host): their first appearance plays at least `hold` seconds;
  // the time comes from the longest ordinary cuts so the total length never changes.
  if (hold) {
    const held = new Set();
    order.forEach((src, j) => {
      if (!hold[src] || held.has(src)) return;
      held.add(src);
      let need = Math.max(0, Math.round(hold[src] / beat) - lens[j]);
      while (need > 0) {
        let best = -1;
        lens.forEach((l, q) => { if (q !== j && !hold[order[q]] && l > 1 && (best < 0 || l >= lens[best])) best = q; });
        if (best < 0) break;
        lens[best]--; lens[j]++; need--;
      }
    });
  }
  // Logo and end-card backgrounds: a fresh moment of a clip, never a photo shown again.
  // Real footage first: an AI scene behind the HOD end card would read as a real night.
  const videos = media.filter(m => m.video).sort((x, y) => (!!x.ai - !!y.ai) || (y.duration || 0) - (x.duration || 0));
  const backdrop = avoid => (videos.find(v => v.i !== avoid) || videos[0] || { i: order[order.length - 1] }).i;
  const shots = []; let t = 0;
  const push = (s, b) => { shots.push({ ...s, beats: b, startBeat: t }); t += b; };
  const artistAt = Math.max(1, Math.round(lens.length * .4)), midAt = Math.max(artistAt + 1, Math.round(lens.length * .72));
  const photoMoves = ['push', 'pull-left', 'pull-right', 'punch'];
  let pm = Math.floor(r() * 4);
  lens.forEach((b, j) => {
    if (artistB && j === artistAt) push({ kind: 'artist' }, artistB);
    if (midB && j === Math.min(midAt, lens.length - 1)) push({ kind: 'logo', source: backdrop(order[Math.max(0, j - 1)]) }, midB);
    const m = media.find(x => x.i === order[j]);
    push({ kind: 'footage', source: m.i, video: m.video, move: m.video ? (b <= unit || j === 0 ? 'punch' : 'drift') : photoMoves[pm++ % 4] }, b);
  });
  if (artistB && artistAt >= lens.length) push({ kind: 'artist' }, artistB);
  push({ kind: 'end', source: backdrop() }, endB);
  return { total, beat, duration: +(total * beat).toFixed(3), shots };
}

/**
 * Neon styles: one caption per 1-3 footage shots from start to the end card (no big hook/title cards).
 * Captions come from the planner (never dates/times) plus the event's own date line, which is always last.
 */
function neonCues(plan, c) {
  const at = s => s.startBeat * plan.beat, len = s => s.beats * plan.beat;
  const shots = plan.shots.filter(s => s.kind === 'footage' || s.kind === 'artist');
  const endShot = plan.shots.find(s => s.kind === 'end');
  const when = c.dateLabel + (c.timeLabel ? ' · ' + c.timeLabel.replace(' ONWARDS', '') : '');
  let caps = (c.captions && c.captions.length ? c.captions : [c.hook.join(' '), c.title, ...c.lines]).filter(Boolean);
  const artistShot = shots.findIndex(s => s.kind === 'artist');
  const groups = Math.max(1, shots.length);
  // Leave room for the date line (last), and the artist name on the artist shot.
  const room = Math.max(1, Math.min(caps.length, Math.ceil(groups / 1) - 1));
  caps = caps.slice(0, room);
  const all = [...caps, when];
  const out = [];
  const per = shots.length / all.length;
  all.forEach((text, k) => {
    const a = shots[Math.floor(k * per)], b = shots[Math.min(shots.length - 1, Math.floor((k + 1) * per) - 1)] || a;
    out.push({ type: 'caption', text, when: k === all.length - 1, start: +at(a).toFixed(3), end: +(at(b) + len(b)).toFixed(3) });
  });
  if (artistShot >= 0) {
    const s = shots[artistShot];
    for (const o of out) if (o.start < at(s) + len(s) && o.end > at(s)) {
      if (o.start >= at(s)) o.start = +(at(s) + len(s)).toFixed(3); else o.end = +at(s).toFixed(3);
    }
    out.push({ type: 'artist', text: c.artist || c.title, start: +at(s).toFixed(3), end: +(at(s) + len(s)).toFixed(3) });
  }
  out.push({ type: 'end', start: at(endShot), end: plan.duration });
  return out.filter(x => x.end - x.start > .3);
}

/** Text cues timed onto the shot list (seconds). */
function cues(plan, c, look) {
  if (NEON.includes(look)) return neonCues(plan, c);
  const at = s => s.startBeat * plan.beat, len = s => s.beats * plan.beat;
  const out = [], foot = plan.shots.filter(s => s.kind === 'footage');
  const hook = foot[0];
  // Cuts are fast, but the opening words stay up for at least ~1.6 s (to the next cut after that).
  const hookEnd = at(foot.find(s => at(s) >= 1.6) || foot[foot.length - 1]) || len(hook);
  out.push({ type: 'hook', words: c.hook, start: 0, end: hookEnd });
  const artistShot = plan.shots.find(s => s.kind === 'artist');
  const cut = artistShot ? at(artistShot) : plan.duration * .45;
  const endShot = plan.shots.find(s => s.kind === 'end');
  const mid = plan.shots.find(s => s.kind === 'logo');
  const spanA = [hookEnd, cut], spanB = [artistShot ? at(artistShot) + len(artistShot) : cut, at(endShot)];
  const fill = (span, items) => {
    const segs = []; let a = span[0];
    const blocked = mid ? [at(mid), at(mid) + len(mid)] : null;
    const usable = blocked && blocked[0] < span[1] && blocked[1] > span[0]
      ? [[span[0], blocked[0]], [blocked[1], span[1]]].filter(x => x[1] - x[0] > .6) : [[span[0], span[1]]];
    const totalLen = usable.reduce((n, x) => n + x[1] - x[0], 0);
    let ui = 0; a = usable[0]?.[0];
    items.forEach((it, i) => {
      if (ui >= usable.length) return;
      const want = totalLen / items.length;
      const e = Math.min(usable[ui][1], a + want);
      segs.push({ ...it, start: +a.toFixed(3), end: +e.toFixed(3) });
      a = e; if (usable[ui][1] - a < .6 && ui + 1 < usable.length) { ui++; a = usable[ui][0]; }
    });
    return segs;
  };
  const lines = c.lines.map(l => ({ type: 'line', text: l }));
  out.push(...fill(spanA, [{ type: 'title', text: c.title }, ...lines.slice(0, 1)]));
  out.push(...fill(spanB, [{ type: 'when', text: c.dateLabel, sub: c.timeLabel }, ...lines.slice(1)]));
  if (artistShot) out.push({ type: 'artist', text: c.artist || c.title, start: at(artistShot), end: at(artistShot) + len(artistShot) });
  if (mid) out.push({ type: 'logo', start: at(mid), end: at(mid) + len(mid) });
  out.push({ type: 'end', start: at(endShot), end: plan.duration });
  return out.filter(x => x.end - x.start > .3);
}

/**
 * Moves sources between footage shots so party lines ("LOUD MUSIC…") sit on crowd/venue
 * footage, never on food, drinks or flyers. Shot timing is unchanged; every source still
 * appears at least once; no source plays twice in a row. tags: { [sourceIndex]: label }.
 */
const SCORE = { crowd: 3, venue: 2, other: 1, drink: 0, food: 0, poster: -1 };
function matchCaptions(plan, cues, tags) {
  const at = s => s.startBeat * plan.beat, len = s => s.beats * plan.beat;
  const lineCues = cues.filter(c => c.type === 'line' || (c.type === 'caption' && !c.when));
  const foot = plan.shots.filter(s => s.kind === 'footage');
  const underLine = s => lineCues.some(c => Math.min(c.end, at(s) + len(s)) - Math.max(c.start, at(s)) > len(s) * .4);
  const score = s => SCORE[tags[s.source]] ?? 1;
  const clash = (j, src) => (foot[j - 1] && foot[j - 1].source === src) || (foot[j + 1] && foot[j + 1].source === src);
  const take = (dst, src) => { dst.source = src.source; dst.video = src.video; dst.move = src.move; };
  const count = () => foot.reduce((m, s) => m.set(s.source, (m.get(s.source) || 0) + 1), new Map());
  foot.forEach((s, j) => {
    if (j === 0 || !underLine(s) || score(s) > 0) return;
    // 1) swap with a party shot that is not under a line
    const k = foot.findIndex((o, x) => x > 0 && x !== j && !underLine(o) && score(o) >= 2 && !clash(j, o.source) && !clash(x, s.source));
    if (k >= 0) { const tmp = { ...s }; take(s, foot[k]); take(foot[k], tmp); return; }
    // 2) otherwise reuse a party source here if this food/drink shot is shown elsewhere too
    if ((count().get(s.source) || 0) < 2) return;
    const best = foot.filter(o => o.video && score(o) >= 2 && !clash(j, o.source)).sort((a, b) => score(b) - score(a))[0];
    if (best) take(s, best);
  });
  return plan;
}

module.exports = { matchCaptions, STYLES, NEON, neonCues, LOOKS, LOGOS, LINES, copy, chooseLook, timeline, cues, timeLabel, hookWords, showTitle, hash };
