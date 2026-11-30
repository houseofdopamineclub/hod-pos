'use strict';
// Renders one concept Story (kinds: poster, venue, signature, club, lesson, wine, food, weekly-with-concept).
// I/O is injected so the same code runs in the function and in local checks.
const path = require('node:path');
const fs = require('node:fs/promises');
const sharp = require('sharp');
const P = require('../performer-check');
const K = require('./kit');
const U = require('./ui');
const D = require('./designs');
const S = require('./signatures');
const O = require('./offers');
const ST = require('./statics');
const UP = require('./upcoming');
const CO = require('./collage');
const M = require('../motion');
const { StudioError } = require('../core');

const KINDS = ['poster', 'venue', 'signature', 'club', 'lesson', 'wine', 'drinks', 'food', 'static', 'upcoming', 'collage'];
const isConcept = s => KINDS.includes(s.kind) || (s.kind === 'weekly' && s.format !== 'feed' && !!s.weeklyStyle);
const WINE_AI = path.join(__dirname, '..', 'assets', 'ladies-wine-ai.jpg');
// Mood-only AI images (never presented as real HOD guests or HOD food).
const AI_DRINKS = ['drinks-ai-pour', 'drinks-ai-clink', 'drinks-ai-girls', 'drinks-ai-neon'];
const aiFile = name => path.join(__dirname, '..', 'assets', (AI_DRINKS.includes(name) ? name : 'drinks-ai-neon') + '.jpg');
const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
function weekLabel(a, b) {
  const [, am, ad] = a.split('-').map(Number), [, bm, bd] = b.split('-').map(Number);
  return am === bm ? `${ad} — ${bd} ${MONTHS[am - 1]}` : `${ad} ${MONTHS[am - 1].slice(0, 3)} — ${bd} ${MONTHS[bm - 1].slice(0, 3)}`;
}
/** A lit, moving window of length min(8 s, clip) from the real footage. */
/**
 * Picks the 4-8 s part of a venue clip to show. With performerCheck, the whole clip is scanned
 * (about one frame per second) and any part showing a DJ/performer is avoided; the crowd and
 * ambience parts of the same clip stay usable. Fail-closed: unchecked clips return null.
 */
// Long source videos are only scanned (and shown) from their first minute: one decode pass
// plus at most 40 small frames keeps a whole batch well inside the function time limit.
const SCAN_SECONDS = 60, MAX_FRAMES = 40;
/** Scans a clip once: brightness track plus the DJ/performer moments to avoid. */
async function scanClip(file, performerCheck) {
  const info = await M.probe(file);
  if (!info.duration || info.duration < 4) throw new StudioError('Venue clip is shorter than four seconds.');
  const span = Math.min(info.duration, SCAN_SECONDS);
  let track = null; try { track = await M.lumaTrack(file, 4, span); } catch { /* fall back to first clean seconds */ }
  let avoid = [];
  if (performerCheck) {
    const { times, frames } = await sampleFrames(file, span);
    if (frames.length < Math.min(4, Math.floor(span))) return { blocked: 'could not be checked for a DJ' };
    const labels = await performerCheck(frames);
    if (!Array.isArray(labels) || labels.length !== times.length) return { blocked: 'could not be checked for a DJ' };
    avoid = P.blockedRanges(times, labels, span);
  }
  return { info, span, track, avoid, longest: longestClear(avoid, span - .1) };
}
/** Longest stretch (seconds) inside [0, end] that touches no avoided range. */
function longestClear(avoid, end) {
  let best = 0, at = 0;
  for (const [a, b] of [...avoid].sort((x, y) => x[0] - y[0])) { best = Math.max(best, Math.min(a, end) - at); at = Math.max(at, b); }
  return Math.max(0, best, end - at);
}
/** Best clean window of exactly `len` seconds, or null. */
function pickWindow(scan, len) {
  const { track, span, avoid } = scan;
  const clear = s => avoid.every(([a, b]) => s + 1e-6 >= b || s + len - 1e-6 <= a);
  if (track) try { const w = M.bestWindow(track, span, len, avoid); if (w && clear(w.start) && w.start + len <= span + 1e-6) return w.start; } catch { /* scan below */ }
  for (let s = 0; s + len <= span + 1e-6; s += .25) if (clear(s)) return s;
  return null;
}
async function videoWindow(file, performerCheck) {
  const scan = await scanClip(file, performerCheck);
  if (scan.blocked) return scan;
  const full = Math.min(8, scan.span - .1);
  for (let len = full; len >= 4 - 1e-6; len -= .5) {
    const start = pickWindow(scan, len);
    if (start != null) return { path: file, start, len, audio: scan.info.audio, duration: scan.info.duration, avoided: scan.avoid };
  }
  return { blocked: scan.avoid.length ? 'no 4-second part without a DJ or performer' : 'no usable part' };
}
// Venue reel (owner, 30 Nov 2026): 10-12 seconds from 2-3 crowd-only parts of different clips.
const REEL = { target: 11, max: 12, min: 6, part: 2.5, each: 5, cap: 8, clips: 3 };
/** Shares the target length between scanned clips (each part 2.5-8 s, from that clip's clean stretch). */
function planParts(scans) {
  const ok = scans.filter(x => x.longest >= REEL.part - 1e-6).slice(0, REEL.clips);
  if (!ok.length) return [];
  const solo = ok.length === 1;
  const caps = ok.map(x => Math.min(x.longest, solo ? REEL.max : REEL.cap));
  const lens = caps.map(c => Math.min(c, solo ? REEL.target : REEL.each));
  const sum = () => lens.reduce((a, b) => a + b, 0);
  for (let grew = true; sum() < REEL.target - 1e-6 && grew;) {
    grew = false;
    for (let i = 0; i < lens.length && sum() < REEL.target - 1e-6; i++) if (lens[i] + .5 <= caps[i] + 1e-6) { lens[i] += .5; grew = true; }
  }
  while (sum() > REEL.max + 1e-6) { const i = lens.indexOf(Math.max(...lens)); lens[i] -= .5; }
  const parts = [];
  ok.forEach((scan, i) => {
    let len = Math.floor(lens[i] * 4) / 4, start = null;
    for (; len >= REEL.part - 1e-6 && start == null; len -= .25) start = pickWindow(scan, len);
    if (start != null) parts.push({ scan, start, len: len + .25 });
  });
  return parts;
}
/** Joins the chosen parts into one 1080x1920 clip with its original sound (silence where a clip has none). */
async function joinParts(parts, out) {
  const args = ['-y', '-v', 'error'], f = [];
  parts.forEach(p => args.push('-ss', p.start.toFixed(2), '-t', p.len.toFixed(2), '-i', p.scan.info.path));
  parts.forEach((p, i) => {
    f.push(`[${i}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,format=yuv420p,trim=duration=${p.len.toFixed(2)},setpts=PTS-STARTPTS[v${i}]`);
    f.push(p.scan.info.audio
      ? `[${i}:a]aresample=44100,aformat=channel_layouts=stereo,atrim=duration=${p.len.toFixed(2)},asetpts=PTS-STARTPTS,apad=whole_dur=${p.len.toFixed(2)},afade=t=in:d=0.06,afade=t=out:st=${Math.max(0, p.len - .08).toFixed(2)}:d=0.08[a${i}]`
      : `anullsrc=r=44100:cl=stereo,atrim=duration=${p.len.toFixed(2)}[a${i}]`);
  });
  f.push(parts.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${parts.length}:v=1:a=1[v][a]`);
  args.push('-filter_complex', f.join(';'), '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-c:a', 'aac', '-b:a', '192k', out);
  await M.run(args, { timeout: 180000 });
  return out;
}
/** One ffmpeg pass: small JPEG frames about every second (at most MAX_FRAMES) across the scanned span. */
async function sampleFrames(file, span) {
  const step = Math.max(1, span / MAX_FRAMES);
  const dir = await fs.mkdtemp(file + '-f');
  try {
    await M.run(['-v', 'error', '-threads', '2', '-t', String(span), '-i', file, '-vf', `fps=1/${step},scale=320:-2`, '-q:v', '6', '-frames:v', String(MAX_FRAMES + 1), path.join(dir, 'f%03d.jpg')], { timeout: 120000 });
    const names = (await fs.readdir(dir)).filter(n => n.endsWith('.jpg')).sort().slice(0, MAX_FRAMES);
    const frames = await Promise.all(names.map(n => fs.readFile(path.join(dir, n))));
    // ffmpeg's fps filter emits the frame nearest each step boundary.
    return { times: frames.map((_, i) => Math.min(span - .05, +(i * step).toFixed(2))), frames };
  } catch { return { times: [], frames: [] }; }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}

/** Reviewer edits (Edit text / Make changes): fields that differ from the original generated copy. */
function editedText(story) {
  const o = story.original; if (!o) return {};
  const e = {};
  for (const k of ['title', 'body']) if (typeof story[k] === 'string' && story[k].trim() && story[k] !== o[k]) e[k] = story[k].trim();
  return e;
}
/** Card that shows edited copy on designs with no matching text slot, so an edit is never silently dropped. */
function editCard(e, t) {
  const tl = e.title ? U.wrap(e.title.toUpperCase(), 20).slice(0, 3) : [], bl = e.body ? U.wrap(e.body, 36).slice(0, 5) : [];
  if (!tl.length && !bl.length) return '';
  const h = 60 + tl.length * 96 + bl.length * 60 + (tl.length && bl.length ? 20 : 0), y = 130, o = U.fadeIn(t, .2);
  let s = `<g opacity="${o.toFixed(3)}">${U.rr(60, y, 960, h, 34, K.C.ink, `fill-opacity=".92" stroke="${K.C.pink}" stroke-width="4"`)}`;
  tl.forEach((l, i) => { s += K.text(l, 540, y + 100 + i * 96, { font: K.F.anton, size: K.fit(l, 880, 84, .5), fill: K.C.gold, anchor: 'middle', spacing: 2 }); });
  const by = y + 40 + tl.length * 96 + (tl.length ? 20 : 0);
  bl.forEach((l, i) => { s += K.text(l, 540, by + 44 + i * 60, { font: K.F.serif, size: K.fit(l, 880, 46, .5), weight: 700, fill: K.C.cream, anchor: 'middle' }); });
  return s + '</g>';
}

/**
 * deps: { dir, poster(src) → Buffer, image(src) → Buffer, video(src, file) → writes file, eventPoster(url) → Buffer|null, date }
 */
async function renderConcept(story, deps) {
  const date = deps.date || story.eventDate;
  const ev = U.eventInfo({ title: story.eventTitle, date: story.eventDate, time: story.eventTime, id: 'x' }, date);
  const d = { date, dp: U.dateParts(date), ev, a: {} };
  const patch = {};
  const need = story.kind === 'signature' || story.kind === 'poster' || story.kind === 'static';
  if (need || story.kind === 'lesson' || story.kind === 'club') d.a.poster = await deps.poster(story.posterSource).catch(e => { if (need) throw e; return null; });
  const media = story.media || [];
  if (['signature', 'club', 'lesson', 'wine', 'drinks'].includes(story.kind)) {
    d.a.photos = [];
    for (const m of media.filter(x => x.kind === 'drive-image')) { try { d.a.photos.push(await deps.image(m)); } catch { /* skip unreadable photo */ } }
  }
  let fn, name = story.kind;
  if (story.kind === 'poster') fn = D.poster;
  else if (story.kind === 'venue') {
    // Venue clips get a time budget so one slow Drive download or AI check never stalls the batch.
    // Up to 3 clips are scanned; their crowd-only parts are joined into one 10-12 s reel.
    const tried = [], rejected = [], scans = [], until = Date.now() + (deps.venueBudgetMs || 120000);
    const enough = () => { const lens = scans.map(x => Math.min(x.longest, REEL.cap)); return scans.length >= REEL.clips || (scans.length >= 2 && lens.reduce((p, q) => p + q, 0) >= REEL.target); };
    for (const m of media) {
      if (enough()) break;
      if (Date.now() > until) { tried.push('time limit reached'); break; }
      const file = path.join(deps.dir, `${story.id || 'venue'}-${tried.length + scans.length}.mp4`);
      try {
        await deps.video(m, file);
        // Owner rule: never show a DJ/performer (another night's artist misleads guests).
        // Only the crowd/ambience parts of a mixed clip are used; fail-closed when unchecked.
        const scan = await scanClip(file, deps.performerCheck);
        if (!scan.blocked && scan.longest < REEL.part) scan.blocked = scan.avoid.length ? 'no part without a DJ or performer' : 'no usable part';
        if (scan.blocked) { rejected.push(m.id); tried.push(m.name + ': ' + scan.blocked); await fs.rm(file, { force: true }); continue; }
        scans.push({ ...scan, info: { ...scan.info, path: file }, m });
      } catch (e) { tried.push(m.name + ': ' + (e.message || 'unreadable')); }
    }
    if (rejected.length) patch.rejectedMediaIds = rejected;
    const parts = planParts(scans), total = parts.reduce((n, p) => n + p.len, 0);
    if (!parts.length || total < 4 - 1e-6) throw new StudioError('No crowd-only venue clip found (' + tried.join('; ').slice(0, 200) + ').');
    const joined = await joinParts(parts, path.join(deps.dir, `${story.id || 'venue'}-reel.mp4`));
    let at = 0; const cuts = parts.map(p => (at += p.len) - p.len).slice(1);
    d.a.video = { path: joined, start: 0, len: total, cuts, audio: true, avoided: parts.flatMap(p => p.scan.avoid) };
    patch.mediaIds = parts.map(p => p.scan.m.id);
    const dj = parts.some(p => p.scan.avoid.length);
    patch.sourceLabel = 'Real HOD venue footage (archive, original sound, crowd only' + (dj ? ', DJ parts skipped' : '') + ') · ' + total.toFixed(1) + ' s from ' + parts.length + ' clip' + (parts.length > 1 ? 's' : '') + ' · '
      + parts.map(p => (p.scan.m.path ? p.scan.m.path + '/' : '') + p.scan.m.name).join(', ');
    if (total < 10 - 1e-6) patch.note = 'Only ' + total.toFixed(1) + ' s of crowd-only footage was found in the clips checked today, so this reel is shorter than 10 s.';
    fn = D.venue;
  } else if (story.kind === 'signature') { fn = S.design(story.concept); name = story.concept; if (!fn) throw new StudioError('Unknown signature concept.'); }
  else if (story.kind === 'club') { if (d.a.photos.length < 4) throw new StudioError('Club photos are unavailable.'); fn = D.club; }
  else if (story.kind === 'lesson') fn = D.lesson; // designed background when no photo
  else if (story.kind === 'static') fn = ST.staticPoster;
  else if (story.kind === 'collage') {
    // Girls collage: candidates are checked by AI; only photos of women guests (never a DJ) are used. Fail-closed.
    const got = [];
    for (const m of media.filter(x => x.kind === 'drive-image')) { try { got.push({ m, buf: await deps.image(m) }); } catch { /* skip unreadable photo */ } }
    const small = await Promise.all(got.map(g => sharp(g.buf).rotate().resize(384, 384, { fit: 'inside' }).jpeg({ quality: 70 }).toBuffer()));
    const labels = deps.girlsCheck && small.length ? await deps.girlsCheck(small) : null;
    if (!Array.isArray(labels) || labels.length !== got.length) throw new StudioError('Girls collage photos could not be checked. Nothing was guessed; try Rebuild.');
    const ok = got.filter((_, i) => labels[i]).slice(0, CO.NEED[story.collageLayout] || 6);
    patch.collageSkipIds = got.filter((_, i) => !labels[i]).map(g => g.m.id);
    if (ok.length < CO.MIN) throw new StudioError('Only ' + ok.length + ' of ' + got.length + ' photos checked show women guests; the collage needs ' + CO.MIN + '. Add more girls photos to the People folder.');
    d.a.photos = ok.map(g => g.buf);
    patch.mediaIds = ok.map(g => g.m.id);
    patch.sourceLabel = 'Real HOD photos of women guests (archive) · ' + story.collageLayout + ' layout · ' + ok.map(g => g.m.name).join(', ');
    fn = CO.collage;
  }
  else if (story.kind === 'drinks') { d.a.drink = d.a.photos?.[0] || await fs.readFile(aiFile(story.aiImage)); fn = O.drinks; }
  else if (story.kind === 'wine') { d.a.wine = d.a.photos?.[0] || await fs.readFile(WINE_AI); fn = D.wine; }
  else if (story.kind === 'food') {
    d.a.foods = [];
    for (const m of media) { try { d.a.foods.push({ buf: await deps.image(m), name: m.name || '' }); } catch { /* skip */ } }
    if (d.a.foods.length < 2) throw new StudioError('Food photos are unavailable.');
    patch.mediaIds = media.slice(0, d.a.foods.length).map(m => m.id);
    if (story.layout === 'pairing') {
      d.a.drink = null;
      for (const m of story.drinkMedia || []) { try { d.a.drink = await deps.image(m); break; } catch { /* next */ } }
      if (!d.a.drink) d.a.drink = await fs.readFile(aiFile(story.aiImage || 'drinks-ai-neon'));
    }
    fn = story.layout ? O.food : D.food;
  } else if (story.kind === 'weekly') {
    d.a.week = [];
    for (const e of story.weekEvents || []) d.a.week.push({ ...e, poster: e.image ? await deps.eventPoster(e.image).catch(() => null) : null });
    if (!d.a.week.length) throw new StudioError('No events this week.');
    d.weekLabel = weekLabel(story.weekStart, story.weekEnd);
    fn = D.weekly;
  } else if (story.kind === 'upcoming') {
    // Today until Sunday, real published posters only, shown whole.
    d.a.week = [];
    for (const e of story.weekEvents || []) d.a.week.push({ ...e, poster: e.image ? await deps.eventPoster(e.image).catch(() => null) : null });
    if (!d.a.week.length) throw new StudioError('No upcoming events this week.');
    fn = UP.upcoming;
  } else throw new StudioError('Unsupported concept Story.');
  d.edits = editedText(story);
  const spec = await fn(story, d);
  // Designs list the edited fields they draw themselves; anything else goes on an edit card.
  const left = Object.fromEntries(Object.entries(d.edits).filter(([k]) => !(spec.uses || []).includes(k)));
  if (Object.keys(left).length) { const f = spec.frame; spec.frame = t => f(t) + editCard(left, t); }
  if (spec.still) {
    const jpg = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${K.W}" height="${K.H}" viewBox="0 0 ${K.W} ${K.H}">${spec.frame(spec.dur)}</svg>`)).jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toBuffer();
    return { buffer: jpg, mime: 'image/jpeg', extension: 'jpg', thumbnail: await sharp(jpg).resize(540).jpeg({ quality: 82 }).toBuffer(), patch: { ...patch, audio: 'none' } };
  }
  let base = spec.base;
  if (base?.imageBuf) {
    const file = path.join(deps.dir, `${story.id || name}-base.jpg`);
    await fs.writeFile(file, await sharp(base.imageBuf).rotate().jpeg({ quality: 90 }).toBuffer());
    base = { ...base, image: file };
    delete base.imageBuf;
  }
  const outFile = path.join(deps.dir, `${story.id || name}-out.mp4`);
  await K.render({ outFile, dur: spec.dur, frame: spec.frame, base, audio: !!spec.audio, concurrency: deps.concurrency || 4 });
  const buffer = await fs.readFile(outFile);
  let thumbnail = null;
  try { thumbnail = await sharp(await M.frameAt(outFile, Math.min(spec.dur - .2, spec.dur * .7))).resize(540).jpeg({ quality: 82 }).toBuffer(); } catch { /* optional */ }
  return { buffer, mime: 'video/mp4', extension: 'mp4', thumbnail, patch: { ...patch, duration: spec.dur, audio: story.kind === 'venue' ? 'original' : 'none' } };
}
module.exports = { renderConcept, isConcept, KINDS, weekLabel, videoWindow, planParts, longestClear, REEL, AI_DRINKS, editedText, editCard };
