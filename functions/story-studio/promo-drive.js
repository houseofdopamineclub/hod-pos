'use strict';
// Real HOD footage from Drive for Promo Bot promos (owner, Dec 2026: "ask the bot to take it from Drive").
// Candidates come from the last Drive scan (People / Ambience / F&B / Story + YouTube footage),
// never from dated event or poster folders. At render time each file is downloaded one at a time
// (parallel Drive reads hit 429), labelled, and checked: archive footage of OTHER nights must not
// show a DJ or performer, so any clip/photo where the check sees one, or cannot run, is dropped.
const KINDS = ['crowd', 'venue', 'drinks'];
const POOLS = { crowd: /^(People|Story footage|YouTube source footage|Library\/Crowd)(\/|$)/, venue: /^(Ambience|Library\/Ambience)(\/|$)/, drinks: /^(F&B|Library\/Drinks)(\/|$)/ };
// The best HOD crowd reels are 4K phone files of 100-200 MB; they are allowed (at most MAX_BIG per promo)
// and shrunk to a short 1080p proxy right after they pass the checks (/tmp is RAM on Cloud Functions).
const MAX_TOTAL = 12, MAX_VIDEO_BYTES = 200 * 1024 * 1024, BIG_VIDEO_BYTES = 90 * 1024 * 1024, MAX_BIG = 5, MAX_IMAGE_BYTES = 12 * 1024 * 1024;

/** Clean requested counts { crowd, venue, drinks, girls } (total capped). */
function want(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const w = {}; let left = MAX_TOTAL;
  for (const k of KINDS) { const n = Math.max(0, Math.min(left, Math.round(Number(r[k]) || 0))); if (n) { w[k] = n; left -= n; } }
  if (!Object.keys(w).length) return null;
  if (r.girls === true) w.girls = true;
  return w;
}

/** Queue time: oversampled candidates per kind (videos first for crowd), avoiding recently used files. */
function pick(files, w, { seed = 1, avoid = new Set() } = {}) {
  if (!w) return [];
  const r = (() => { let x = seed >>> 0 || 1; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296); })();
  const out = [], used = new Set();
  let big = 0;
  for (const kind of KINDS) {
    if (!w[kind]) continue;
    const ok = f => POOLS[kind].test(f.path || '') && !used.has(f.id)
      && (/^video\/(mp4|quicktime)$/.test(f.mimeType) ? (f.size || 0) > 0 && f.size <= MAX_VIDEO_BYTES : /^image\/(jpeg|png|webp)$/.test(f.mimeType) && (f.size || 0) > 0 && f.size <= MAX_IMAGE_BYTES);
    const fresh = files.filter(f => ok(f) && !avoid.has(f.id)), pool = fresh.length >= w[kind] ? fresh : files.filter(ok);
    const shuffled = pool.map(f => ({ f, k: r() + (kind === 'crowd' && /^video\//.test(f.mimeType) ? 0 : .5) })).sort((a, b) => a.k - b.k).map(x => x.f);
    let n = 0;
    for (const f of shuffled) {
      if (n >= Math.min(w[kind] * 2 + 1, 10)) break;
      const isBig = /^video\//.test(f.mimeType) && f.size > BIG_VIDEO_BYTES;
      if (isBig && big >= MAX_BIG) continue;
      if (isBig) big++;
      n++;
      used.add(f.id);
      out.push({ id: f.id, resourceKey: f.resourceKey || '', video: /^video\//.test(f.mimeType), want: kind, girls: kind === 'crowd' && w.girls === true });
    }
  }
  return out;
}

/**
 * Render time. deps: { download(item, dest) -> path, probe(path), frame(path, t) -> jpeg Buffer,
 * performer(frames) -> booleans|null, tag(thumbs) -> labels|null, girls(photos) -> booleans|null, sleep }.
 * Returns { media: [{ path, video, want }], notes: [] } keeping at most want[kind] per kind.
 */
async function load(cands, w, dir, deps) {
  const media = [], notes = [], counts = {};
  let dropped = 0, failed = 0;
  for (const c of cands) {
    if ((counts[c.want] || 0) >= (w?.[c.want] || 0)) continue;
    let file;
    for (let attempt = 0; attempt < 3 && !file; attempt++) {
      try { file = await deps.download(c, require('node:path').join(dir, 'd' + media.length + '-' + attempt + (c.video ? '.mp4' : '.img'))); }
      catch { await (deps.sleep || (ms => new Promise(r => setTimeout(r, ms))))(1500 * 2 ** attempt); }
    }
    if (!file) { failed++; continue; }
    try {
      let frames, p = null;
      if (c.video) {
        p = await deps.probe(file);
        if (!p.duration || p.duration < 2.5) { dropped++; await deps.remove(file); continue; }
        const times = [.15, .35, .55, .75, .92].map(x => Math.min(p.duration - .1, p.duration * x));
        frames = []; for (const t of times) frames.push(await deps.frame(file, t));
      } else frames = [await deps.frame(file, 0)];
      const seen = await deps.performer(frames);
      if (!seen || seen.some(Boolean)) { dropped++; await deps.remove(file); continue; }
      const label = (await deps.tag([frames[Math.floor(frames.length / 2)]]))?.[0] || (c.video ? 'crowd' : 'other');
      const fits = c.want === 'drinks' ? label === 'drink' : c.want === 'venue' ? ['venue', 'crowd'].includes(label) : ['crowd', 'venue'].includes(label);
      if (!fits) { dropped++; await deps.remove(file); continue; }
      if (c.girls && !c.video) { const g = await deps.girls(frames); if (!g || !g[0]) { dropped++; await deps.remove(file); continue; } }
      if (c.video && deps.shrink) file = await deps.shrink(file, p.duration);
      media.push({ path: file, video: c.video, want: c.want });
      counts[c.want] = (counts[c.want] || 0) + 1;
    } catch { failed++; await deps.remove(file).catch(() => {}); }
  }
  for (const k of KINDS) if (w?.[k] && (counts[k] || 0) < w[k]) notes.push('Drive: only ' + (counts[k] || 0) + ' of ' + w[k] + ' ' + k + ' shots passed the checks.');
  if (dropped) notes.push('Drive: ' + dropped + ' file(s) skipped (DJ/performer seen, wrong subject or too short).');
  if (failed) notes.push('Drive: ' + failed + ' file(s) could not be downloaded.');
  return { media, notes };
}

/**
 * Final media order for the timeline: AI "open" shots, then owner uploads spread evenly through
 * the Drive footage (in the planned order), AI "mid" shots in the middle, AI "end" shots last.
 */
function sequence({ owner, drive, ai }) {
  const real = [], slots = owner.map((_, k) => Math.round((k + 1) * drive.length / (owner.length + 1)));
  for (let j = 0; j <= drive.length; j++) {
    owner.forEach((o, k) => { if (slots[k] === j) real.push(o); });
    if (j < drive.length) real.push(drive[j]);
  }
  const at = w => ai.filter(a => a.at === w).map(a => a.i);
  const mid = Math.ceil(real.length / 2);
  return [...at('open'), ...real.slice(0, mid), ...at('mid'), ...real.slice(mid), ...at('end')];
}
module.exports = { want, pick, load, sequence, KINDS, POOLS, MAX_TOTAL, MAX_BIG, BIG_VIDEO_BYTES };
