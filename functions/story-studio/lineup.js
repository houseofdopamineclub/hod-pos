'use strict';
// Daily concept lineup (pure; no I/O). Decides which approved concept Stories a
// batch contains and which real media each one uses, rotating everything
// least-recently-used so the same clip, photo or idea does not repeat day after day.
const crypto = require('node:crypto');
const c = require('./core');
const { week } = require('./creative');
const SIG = require('./concepts/keys');
const OFFERS = require('./concepts/offers');
const STATICS = require('./concepts/statics');
const UPCOMING = require('./concepts/upcoming');
const COLLAGE = require('./concepts/collage');
const POSTER_MOTIONS = ['zoom', 'pan', 'glow', 'reveal'];

const VIDEO = /^video\/(?:mp4|quicktime)$/, IMAGE = /^image\/(?:jpeg|png|webp)$/;
const NOT_PROMO = f => !/\b(?:promo|poster|flyer|story|stories|teaser)\b/i.test(String(f.name).replace(/[_-]/g, ' '));
// Library/Artists is never venue footage: different DJs play each night (owner rule, 27 Nov 2026).
const VENUE_ROOTS = /^(?:People|Ambience|YouTube source footage|Story footage|Library\/(?:Crowd|Ambience))(?:\/|$)/;
const PHOTO_ROOTS = /^(?:People|Ambience|Library\/(?:Crowd|Ambience))(?:\/|$)/;
const isFood = f => /^(?:F&B|Library\/Food)(?:\/|$)/.test(String(f.path)) || /(?:^|\/)F\s*&\s*B(?:\/|$)/i.test(String(f.path));
const isDrinkPhoto = f => /^Library\/Drinks(?:\/|$)/.test(String(f.path)) && IMAGE.test(f.mimeType);
const isCrowdPhoto = f => /^(?:People|Library\/Crowd)(?:\/|$)/.test(String(f.path)) && IMAGE.test(f.mimeType);
const tie = (date, id) => crypto.createHash('sha256').update(date + '|' + id).digest().readUInt32BE(0);
const addDays = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
const dayIndex = date => Math.floor(Date.parse(date) / 86400000);
const WD = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const TOPICS = ['nightlife', 'music-connects', 'why-hod', 'ladies-drinks', 'vibe', 'music-knowledge'];
const LESSONS = {
  nightlife: { tag: 'NIGHTLIFE 101', title: 'A great night out', script: 'starts with a plan',
    points: [['Eat before you go', 'Fuel up first'], ['Come with your crew', 'Sort who is in early'], ['Book your table ahead', 'Skip the guesswork'], ['Plan your ride home', 'Never drink and drive']] },
  'music-connects': { tag: 'WHY MUSIC', title: 'Music brings', script: 'people together',
    paragraph: 'When a whole room moves to the same beat, strangers stop feeling like strangers. Studies of moving in sync suggest it can help people feel closer. That shared moment is what a good night is built on.' },
  'why-hod': { tag: 'HOD 101', title: 'Why HOD feels', script: 'different',
    points: [['Live DJs on the lineup', 'See who is on at hodclub.in'], ['Complimentary drinks for ladies', 'All day'], ['A crowd that comes to dance', 'Not just to be seen'], ['In the heart of Koramangala', 'Easy to reach, hard to leave']] },
  'ladies-drinks': { tag: 'GOOD TO KNOW', title: 'Ladies, your drinks are', script: 'on the house',
    points: [['Complimentary drinks for ladies', 'All day'], ['Bring the girls', 'Make it a plan'], ['Book your table', 'Guest list at hodclub.in'], ['21+ only', 'Please drink responsibly']], fine: '21+ only · Please drink responsibly' },
  vibe: { tag: 'HOUSE RULES', title: 'How we keep', script: 'the vibe right',
    points: [['Respect on the floor', 'Give people room'], ['Ask before you film', 'Consent matters'], ['A no means no', 'Every single time'], ['Look out for each other', 'Our team is here to help']] },
};
function lessonFor(date) {
  const topic = TOPICS[((dayIndex(date) % 6) + 6) % 6];
  if (topic !== 'music-knowledge') return { topic, ...LESSONS[topic] };
  const k = c.EDUCATION.filter(e => !e.editorial), e = k[Math.floor(dayIndex(date) / 6) % k.length];
  return { topic, tag: 'MUSIC KNOWLEDGE', title: e.title.replace(/\.$/, ''), script: 'did you know?', paragraph: e.body, sourceLinks: e.sourceLinks };
}

/** id → last time it was used (batch createdAt), from history mediaIds plus legacy source ids. */
function usage(history) {
  const used = new Map(), bump = (id, at) => id && used.set(id, Math.max(used.get(id) || 0, at || 0));
  for (const b of history) for (const s of b.stories || []) {
    for (const id of s.mediaIds || []) bump(id, b.createdAt);
    for (const id of s.rejectedMediaIds || []) bump(id, b.createdAt); // DJ-at-console clips sink to the back
    for (const id of s.collageSkipIds || []) bump(id, b.createdAt); // photos the girls check refused sink too
    bump(s.source?.id, b.createdAt);
    for (const x of s.source?.items || []) bump(x.id, b.createdAt);
  }
  return used;
}
const lru = (list, used, date, idOf = x => x.id) => [...list].sort((a, b) => (used.get(idOf(a)) || 0) - (used.get(idOf(b)) || 0) || tie(date, idOf(a)) - tie(date, idOf(b)));
const drive = f => ({ kind: 'drive-image', id: f.id, resourceKey: f.resourceKey || '', name: f.name });
const menuId = url => 'menu:' + crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);

function venueVideos(files, used, date) {
  const ok = files.filter(f => VIDEO.test(f.mimeType) && VENUE_ROOTS.test(String(f.path)) && !isFood(f) && NOT_PROMO(f)
    && Number(f.size) > 0 && Number(f.size) <= 180 * 1024 * 1024);
  return lru(ok, used, date);
}
function venuePhotos(files, used, date) {
  return lru(files.filter(f => IMAGE.test(f.mimeType) && PHOTO_ROOTS.test(String(f.path)) && !isFood(f) && NOT_PROMO(f)
    && (!f.size || f.size <= 12 * 1024 * 1024)), used, date);
}
/** Menu items with a published photo (in stock). */
function menuPhotos(menu) {
  const out = [];
  for (const cat of menu?.categories || []) for (const it of cat.items || []) {
    if (it && !it.oos && typeof it.imageUrl === 'string' && /^https:\/\//.test(it.imageUrl) && typeof it.n === 'string')
      out.push({ kind: 'menu', url: it.imageUrl, name: it.n.trim().slice(0, 40), id: menuId(it.imageUrl) });
  }
  return out;
}
const CAMERA = /^(?:img|dsc|pxl|vid|mvimg|whatsapp|photo|image|screenshot)?[\s_-]*\d[\d\s_.-]*$/i;
function foodItems(files, menu, used, date) {
  const drv = lru(files.filter(f => IMAGE.test(f.mimeType) && isFood(f) && (!f.size || f.size <= 12 * 1024 * 1024)), used, date)
    .map(f => { const base = String(f.name).replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim(); return { ...drive(f), name: CAMERA.test(base) || base.length > 32 ? '' : base }; });
  const mnu = lru(menuPhotos(menu), used, date);
  const out = [];
  for (let i = 0; out.length < 4 && (i < drv.length || i < mnu.length); i++) { if (mnu[i]) out.push(mnu[i]); if (drv[i] && out.length < 4) out.push(drv[i]); }
  return out;
}

/** Signature concept for the weekday: least-recently-used, never last week's. */
function signature(date, history) {
  const wd = WD[new Date(date + 'T00:00:00Z').getUTCDay()], keys = SIG.KEYS[wd];
  const dom = Number(date.slice(8));
  if (wd === 'WED' && dom <= 7) return 'conversation';
  let pool = wd === 'WED' ? keys.filter(k => k !== 'conversation') : keys;
  const lastWeek = new Set(history.filter(b => b.date === addDays(date, -7)).flatMap(b => (b.stories || []).filter(s => s.kind === 'signature').map(s => s.concept)));
  pool = pool.filter(k => !lastWeek.has(k));
  const used = new Map();
  for (const b of history) for (const s of b.stories || []) if (s.kind === 'signature' && b.date !== date) used.set(s.concept, Math.max(used.get(s.concept) || 0, b.createdAt || 0));
  return lru(pool, used, date, k => k)[0];
}
/**
 * Rotating choice for a story field: never the value used yesterday, avoids every value used
 * in the last `days` days when possible, then least-recently-used (stable tie-break per date).
 */
function rotate(options, history, date, kind, field, days) {
  const used = new Map(), recent = new Set(), yesterday = new Set();
  for (const b of history) {
    if (!b.date || b.date >= date) continue;
    for (const s of b.stories || []) {
      if (s.kind !== kind || s[field] == null) continue;
      used.set(s[field], Math.max(used.get(s[field]) || 0, Date.parse(b.date)));
      if (b.date >= addDays(date, -days)) recent.add(s[field]);
      if (b.date === addDays(date, -1)) yesterday.add(s[field]);
    }
  }
  let pool = options.filter(o => !recent.has(o));
  if (!pool.length) pool = options.filter(o => !yesterday.has(o));
  if (!pool.length) pool = options;
  return lru(pool, used, date, o => String(o))[0];
}
const range = n => Array.from({ length: n }, (_, i) => i);
const WEEKLY_STYLES = ['film-strip', 'grid-pop', 'card-deck'];
function weeklyPlan(date, history) {
  const { start, end } = week(date);
  const inWeek = history.filter(b => b.date >= start && b.date <= end);
  const weekly = inWeek.flatMap(b => (b.stories || []).filter(s => s.kind === 'weekly' && s.format !== 'feed').map(s => ({ ...s, batchDate: b.date })));
  const due = !weekly.some(s => s.batchDate !== date && s.status !== 'rejected');
  const reuse = weekly.find(s => s.weeklyStyle)?.weeklyStyle;
  if (reuse) return { due, style: reuse, start, end };
  const prev = week(addDays(start, -7));
  const last = new Set(history.filter(b => b.date >= prev.start && b.date <= prev.end).flatMap(b => (b.stories || []).map(s => s.weeklyStyle).filter(Boolean)));
  const used = new Map();
  for (const b of history) for (const s of b.stories || []) if (s.weeklyStyle) used.set(s.weeklyStyle, Math.max(used.get(s.weeklyStyle) || 0, b.createdAt || 0));
  const pool = WEEKLY_STYLES.filter(s => !last.has(s));
  return { due, style: lru(pool.length ? pool : WEEKLY_STYLES, used, start, k => k)[0], start, end };
}

/**
 * @returns {{ stories: object[], warnings: string[], promoted: object }}
 * Rows are ordered by priority and capped at `count`; the weekly Story, an
 * exact-dated promo and an owner upload are extras on top of the count.
 */
function build({ date, count, events, files = [], menu = null, history = [], settings = {}, upload = null }) {
  const upcoming = events.filter(e => e.date >= date && e.date <= addDays(date, 3)).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const promoted = upcoming.find(e => e.date === date) || upcoming[0];
  if (!promoted) throw new c.StudioError('No published event in the next four days. Add an event before preparing Stories.');
  const warnings = [];
  const rights = settings.rightsConfirmed === true;
  if (!rights) warnings.push('Media rights not confirmed in setup; venue footage, club photos and food Drive photos are skipped.');
  const media = rights ? files : [];
  const used = usage(history), taken = new Set();
  const common = { eventTitle: promoted.title, eventDate: promoted.date, eventUrl: 'https://hodclub.in?event=' + encodeURIComponent(promoted.id),
    status: 'draft', sourceLinks: [], note: '', format: 'story', type: 'video', audio: 'none', ...(typeof promoted.time === 'string' && promoted.time ? { eventTime: promoted.time } : {}) };

  // Exact-date 9:16 poster (verified Drive Story artwork), else the published event poster.
  const art = c.applyDriveArtwork([{ kind: 'event', style: 'poster', eventDate: promoted.date, source: { kind: 'poster', url: promoted.image } }], events, files, settings);
  const posterSource = art.stories[0].source, posterLabel = posterSource.kind === 'poster' ? 'Published HOD event poster' : 'Dated HOD Drive Story artwork';
  if (art.warnings.length) warnings.push(...art.warnings);
  const photos = venuePhotos(media, used, date);
  const takePhotos = n => { const out = []; for (const p of photos) { if (out.length >= n) break; if (!taken.has(p.id)) { taken.add(p.id); out.push(drive(p)); } } return out; };
  const rows = [];
  const push = (kind, extra) => rows.push({ ...common, kind, concept: kind, posterSource, ...extra });

  // 1. Animated full poster: calm zoom / pan / glow / reveal rotate by day (never shake).
  push('poster', { title: promoted.title, body: 'Full event poster', posterMotion: POSTER_MOTIONS[((dayIndex(date) % 4) + 4) % 4],
    sourceLabel: posterLabel + ' · shown whole, animated', media: [] });
  // 2. Venue footage: a different real clip every day, original sound kept.
  const vids = venueVideos(media, used, date);
  if (vids.length) {
    const heads = require('./concepts/keys').VENUE_HEADS;
    push('venue', { title: heads[((dayIndex(date) % heads.length) + heads.length) % heads.length], body: promoted.title, audio: 'original',
      // Several candidates: the renderer uses only crowd/ambience parts and skips clips with none.
      media: vids.slice(0, 6).map(f => ({ kind: 'drive', id: f.id, resourceKey: f.resourceKey || '', name: f.name, path: f.path })),
      sourceLabel: 'Real HOD venue footage (archive, original sound) · ' + vids[0].path + '/' + vids[0].name });
  } else if (rights) warnings.push('No HOD venue video found in People, Ambience, YouTube, Story footage or curated library folders.');
  // 3. Educational Story: always included; designed background when no spare venue photo.
  const lesson = lessonFor(date), lp = takePhotos(1);
  push('lesson', { title: lesson.title.toUpperCase(), body: lesson.script, lesson, media: lp, sourceLinks: lesson.sourceLinks || [], must: true,
    sourceLabel: 'HOD education · ' + lesson.topic.replace(/-/g, ' ') + (lp.length ? ' · over a real HOD photo' : ' · designed background') });
  // 4. Signature concept for the weekday.
  const sig = signature(date, history);
  const sigPhotos = takePhotos(SIG.PHOTOS[sig] || 0);
  push('signature', { concept: sig, title: sig.replace(/-/g, ' ').toUpperCase(), body: promoted.title, media: sigPhotos,
    sourceLabel: 'Signature ' + WD[new Date(date + 'T00:00:00Z').getUTCDay()] + ' concept · ' + sig.replace(/-/g, ' ') + (sigPhotos.length ? ' · real HOD photos' : '') + (/conversation|poll|incoming-call/.test(sig) ? ' · imagined, labelled' : '') });
  // 5. Ladies' complimentary drinks only on Wed/Thu (owner, 30 Nov 2026); the girls collage video on the other days.
  const drinkPhotos = lru(media.filter(isDrinkPhoto), used, date).filter(f => !taken.has(f.id));
  const wdNum = new Date(date + 'T00:00:00Z').getUTCDay();
  if (wdNum === 3 || wdNum === 4) {
    const design = rotate(OFFERS.DRINK_DESIGNS, history, date, 'drinks', 'design', 6);
    const lineIndex = rotate(range(OFFERS.LADIES_LINES.length), history, date, 'drinks', 'lineIndex', 6);
    const crowdPhotos = lru(media.filter(isCrowdPhoto), used, date).filter(f => !taken.has(f.id) && !isFood(f));
    let dm = [], aiImage = '';
    if (design === 'pour' || design === 'neon') { if (drinkPhotos.length && dayIndex(date) % 2) dm = [drive(drinkPhotos[0])]; else aiImage = design === 'pour' ? 'drinks-ai-pour' : 'drinks-ai-neon'; }
    else if (design === 'girls' || design === 'vip') { if (crowdPhotos.length) dm = [drive(crowdPhotos[0])]; else aiImage = 'drinks-ai-girls'; }
    else if (design === 'clink') aiImage = 'drinks-ai-clink';
    dm.forEach(m => taken.add(m.id));
    push('drinks', { design, lineIndex, aiImage, media: dm, must: true, title: OFFERS.LADIES_LINES[lineIndex].join(' ').toUpperCase(), body: OFFERS.OFFER,
      sourceLabel: 'Ladies’ complimentary drinks · ' + design + ' design · ' + (dm.length ? 'real HOD photo · ' + dm[0].name : aiImage ? 'AI mood image (not real HOD guests)' : 'type only') });
  } else {
    // Layout never within 7 days; layout+motion+colour never within 30; photos not within 30 when enough exist.
    const collageLayout = rotate(COLLAGE.LAYOUTS, history, date, 'collage', 'collageLayout', 7);
    const combos = COLLAGE.MOTIONS.flatMap(m => COLLAGE.PALETTES.map(p => collageLayout + '|' + m + '|' + p));
    const collageCombo = rotate(combos, history, date, 'collage', 'collageCombo', 30);
    const [, collageMotion, collagePalette] = collageCombo.split('|');
    const collageHead = rotate(range(COLLAGE.HEADS.length), history, date, 'collage', 'collageHead', 30);
    // More candidates than the layout needs: the renderer keeps only photos the AI check confirms show women guests.
    const pool = lru(media.filter(isCrowdPhoto), used, date).filter(f => !taken.has(f.id) && !isFood(f) && NOT_PROMO(f));
    // Leaves 4 photos for the club Story when the pool is small.
    const cands = pool.slice(0, Math.max(COLLAGE.MIN, Math.min(COLLAGE.NEED[collageLayout] + 4, pool.length - 4)));
    const monthAgo = Date.parse(addDays(date, -30));
    const reused = cands.filter(f => (used.get(f.id) || 0) > monthAgo).length;
    if (rights && cands.length < COLLAGE.MIN) warnings.push('Fewer than ' + COLLAGE.MIN + ' People/Crowd photos found; girls collage skipped.');
    else if (cands.length) {
      if (reused) warnings.push('Girls collage: ' + reused + ' of ' + cands.length + ' photos were already used in the last 30 days (not enough new People/Crowd photos). Add new girls photos to the People folder.');
      cands.forEach(f => taken.add(f.id));
      push('collage', { collageLayout, collageMotion, collagePalette, collageCombo, collageHead, media: cands.map(drive), must: true,
        title: COLLAGE.HEADS[collageHead].join(' ').toUpperCase(), body: promoted.title,
        sourceLabel: 'Real HOD photos of women guests (archive) · ' + collageLayout + ' layout · ' + collageMotion + ' · ' + collagePalette });
    }
  }
  // 6. Food: layout, headline and dishes rotate daily.
  const foods = foodItems(media.length ? media : [], menu, used, date);
  if (foods.length >= 2) {
    const layout = rotate(OFFERS.FOOD_LAYOUTS, history, date, 'food', 'layout', 5);
    const headIndex = rotate(range(OFFERS.FOOD_HEADS.length), history, date, 'food', 'headIndex', 6);
    const drinkMedia = layout === 'pairing' ? drinkPhotos.filter(f => !taken.has(f.id)).slice(0, 2).map(drive) : [];
    push('food', { layout, headIndex, title: OFFERS.FOOD_HEADS[headIndex].join(' ').toUpperCase(), body: 'On the HOD menu', media: foods, drinkMedia, must: true,
      ...(layout === 'pairing' && !drinkMedia.length ? { aiImage: 'drinks-ai-neon' } : {}),
      sourceLabel: 'HOD menu and food photos · ' + layout + ' layout · ' + foods.map(f => f.name || 'food photo').join(', ') });
  } else warnings.push('Fewer than 2 food photos (menu or Drive food); food Story skipped.');
  // 7. Club photos with stickers.
  const club = takePhotos(4);
  // Layout never repeats within 7 days; heading within 30; sticker within 12; tag within 10.
  const CL = require('./concepts/club');
  const clubHead = rotate(range(CL.HEADS.length), history, date, 'club', 'clubHead', CL.HEADS.length - 1);
  const clubPick = { clubLayout: rotate(CL.LAYOUTS, history, date, 'club', 'clubLayout', 7), clubHead,
    clubSticker: rotate(range(CL.STICKERS.length), history, date, 'club', 'clubSticker', CL.STICKERS.length - 1),
    clubTag: rotate(range(CL.TAGS.length), history, date, 'club', 'clubTag', CL.TAGS.length - 1),
    clubFooter: rotate(range(CL.FOOTERS.length), history, date, 'club', 'clubFooter', CL.FOOTERS.length - 1) };
  if (club.length >= 4) push('club', { title: CL.headline(clubHead), body: promoted.title, ...clubPick, media: club,
    sourceLabel: 'Real HOD archive photos (not from this event) · ' + clubPick.clubLayout + ' layout · ' + club.map(p => p.name).join(', ') });
  else { club.forEach(p => taken.delete(p.id)); if (rights) warnings.push('Fewer than 4 HOD People/Ambience photos found; club photo Story skipped.'); }

  // Count cap keeps priority order, but never drops the educational, drinks or food Story.
  let out = rows.slice(0, count);
  for (const r of rows.slice(count)) if (r.must) {
    const i = out.map(x => !!x.must).lastIndexOf(false);
    if (i > 0) out.splice(i, 1, r); else out.push(r);
  }
  out = rows.filter(r => out.includes(r));
  const dropped = rows.filter(r => !out.includes(r));
  if (dropped.length) warnings.push('Story count ' + count + ': skipped ' + dropped.map(r => r.kind).join(', ') + '.');
  out = out.map(({ must, ...r }) => r);
  // Extras beyond the count.
  const wk = weeklyPlan(date, history);
  const weekEvents = events.filter(e => e.date >= wk.start && e.date <= wk.end).sort((a, b) => a.date.localeCompare(b.date))
    .map(e => ({ id: e.id, title: e.title, date: e.date, image: e.image }));
  // UPCOMING EVENTS (owner, 28 Nov 2026): today until Sunday, every day except Sunday; the format
  // changes daily. The full-week posters come only with the week's first batch (normally Monday).
  const left = weekEvents.filter(e => e.date >= date);
  if (left.length && new Date(date + 'T00:00:00Z').getUTCDay() !== 0) {
    const upcomingFormat = rotate(UPCOMING.FORMATS, history, date, 'upcoming', 'upcomingFormat', UPCOMING.FORMATS.length - 1);
    out.push({ ...common, kind: 'upcoming', concept: 'upcoming', upcomingFormat, type: UPCOMING.isStill(upcomingFormat) ? 'image' : 'video',
      title: 'UPCOMING EVENTS', body: date + ' — ' + wk.end, eventTitle: 'Upcoming events', eventDate: date, eventUrl: 'https://hodclub.in',
      weekStart: date, weekEnd: wk.end, weekEvents: left, media: [], sourceLabel: 'Confirmed published HOD events, today until Sunday · ' + upcomingFormat.replace('-', ' ') + ' format' });
  }
  if (weekEvents.length && wk.due) {
    const base = { ...common, kind: 'weekly', concept: 'weekly', weeklyStyle: wk.style, title: 'THIS WEEK AT HOD', body: wk.start + ' — ' + wk.end,
      eventTitle: 'Weekly lineup', eventDate: wk.start, eventUrl: 'https://hodclub.in', weekStart: wk.start, weekEnd: wk.end, weekEvents,
      sourceLabel: 'Confirmed published HOD weekly events · ' + wk.style.replace('-', ' '), style: 'weekly', media: [] };
    out.push(base);
    // Feed companion keeps the established still renderer.
    const { concept, weeklyStyle, ...feed } = base;
    out.push({ ...feed, format: 'feed', type: 'image', sourceLabel: 'Confirmed published HOD weekly events' });
  }
  // One extra static image per day: 8 different layouts (none within 7 days), 30 lines (none within a month).
  const staticLayout = rotate(STATICS.LAYOUTS, history, date, 'static', 'staticLayout', 7);
  out.push({ ...common, kind: 'static', concept: 'static', type: 'image', posterSource, media: [], title: promoted.title, body: 'Static poster', staticLayout,
    lineIndex: rotate(range(STATICS.LINES.length), history, date, 'static', 'staticLine', 30), sourceLabel: posterLabel + ' · ' + staticLayout + ' layout' });
  out[out.length - 1].staticLine = out[out.length - 1].lineIndex;
  const dated = c.selectFootage(date, events, files, settings, 0);
  if (dated.clip && c.hasDatedFolder(dated.clip.path)) out.push({ ...common, kind: 'footage', type: 'video', style: 'footage', title: promoted.title, body: 'HOD · ' + date,
    audio: 'original', sourceLabel: 'Dated HOD event promo · ' + dated.clip.path + '/' + dated.clip.name, source: { kind: 'drive', id: dated.clip.id, resourceKey: dated.clip.resourceKey || '' } });
  if (upload) {
    const ev = events.find(e => e.id === upload.eventId) || promoted;
    out.push({ ...common, kind: 'footage', type: 'video', style: 'footage', eventTitle: ev.title, eventDate: ev.date, eventUrl: 'https://hodclub.in?event=' + encodeURIComponent(ev.id),
      title: ev.title, body: ev.title, sourceLabel: 'Owner-uploaded event promo', source: { kind: 'upload', storagePath: upload.storagePath },
      preserveAudio: upload.preserveAudio, audio: upload.preserveAudio ? 'original' : 'none' });
  }
  return { stories: out.map((s, i) => ({ ...s, id: 's' + (i + 1), mediaIds: [...(s.media || []).slice(0, s.kind === 'venue' ? 1 : s.kind === 'collage' ? 20 : 9), ...(s.drinkMedia || [])].map(m => m.id) })), warnings, promoted };
}
module.exports = { build, rotate, POSTER_MOTIONS, signature, weeklyPlan, venueVideos, venuePhotos, foodItems, menuPhotos, lessonFor, usage, TOPICS, LESSONS, WEEKLY_STYLES };
