'use strict';
// Promo Video maker: turns uploaded footage + an event (listed or custom) into a
// queued promo Story that goes through the normal review flow.
const crypto = require('node:crypto');
const { StudioError, today, dateKey } = require('./core');
const P = require('./promo-plan');
const music = require('./music');

const ROOT = 'private_story_studio';
const SOUNDS = ['music', 'mix', 'clip'];
const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const ID = /^[\w-]{36}$/;
const eventLink = id => 'https://hodclub.in?event=' + encodeURIComponent(id);

/** Published upcoming events (next 60 days) with the fields the maker autofills. */
async function events(db, from = today()) {
  const to = new Date(Date.parse(from) + 60 * 86400000).toISOString().slice(0, 10);
  const snap = await db.collection('events').where('date', '>=', from).where('date', '<=', to).limit(150).get();
  return snap.docs.map(d => ({ ...d.data(), id: d.id }))
    .filter(e => e.published === true && e.active !== false && e.status !== 'draft' && e.status !== 'cancelled' && typeof e.title === 'string')
    .map(e => ({ id: e.id, title: e.title, date: e.date, time: e.time || '', artist: typeof e.dj === 'string' ? e.dj : '', hasPoster: typeof e.image === 'string' && !!e.image }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}

/** Recently made promo Stories (newest first) for look, line and track rotation. */
function recentPromos(batches) {
  const out = [];
  for (const b of batches) for (const s of b.stories || []) if (s.kind === 'promo' && s.promo) out.push(s.promo);
  return out;
}

/** Validates the owner's choices into the promo spec (pure; event already read). */
function spec(input, { event, tracks, recent, madeOn, seed }) {
  const direction = clean(input.direction, 400);
  const c = input.custom && typeof input.custom === 'object' ? input.custom : null;
  let info;
  if (event) {
    info = { title: clean(input.title, 40), artist: clean(input.artist, 40) || clean(event.dj, 40), date: event.date, time: clean(input.time, 16) || clean(event.time, 16), eventTitle: event.title, text: clean(input.text, 200) };
  } else {
    if (!c) throw new StudioError('Pick a listed event or fill in a custom event.');
    const date = dateKey(c.date);
    if (date < madeOn) throw new StudioError('A custom event must be today or later.');
    if (!clean(c.title, 40) && !clean(c.artist, 40)) throw new StudioError('Give the custom event a title or an artist.');
    info = { title: clean(c.title, 40), artist: clean(c.artist, 40), date, time: clean(c.time, 16), eventTitle: clean(c.title, 60), text: clean(c.text || input.text, 200) };
  }
  const recentLines = recent.flatMap(p => p.copy?.ownText ? [] : p.copy?.lines || []);
  const copy = P.copy(info, madeOn, seed, recentLines);
  const { look, logo } = P.chooseLook(recent.map(p => ({ look: p.look, logo: p.logo })), seed);
  let track = null;
  const choice = input.trackId === undefined ? 'auto' : input.trackId;
  if (choice && choice !== 'none') {
    track = choice === 'auto' ? music.pick(tracks, direction, recent.map(p => p.music?.trackId).filter(Boolean), seed) : tracks.find(t => t.id === choice && t.state === 'ready');
    if (choice !== 'auto' && !track) throw new StudioError('That track is not in the music library any more.');
  }
  let sound = SOUNDS.includes(input.sound) ? input.sound : 'music';
  if (!track && sound !== 'clip') sound = 'clip';
  const m = track ? { trackId: track.id, name: track.name, safeForAds: track.safeForAds === true, bpm: track.bpm, firstBeat: track.firstBeat,
    start: music.cropStart(track, input.musicStart === undefined || input.musicStart === null ? NaN : Number(input.musicStart)), auto: choice === 'auto' } : null;
  return { info, direction, promo: { look, logo, copy, sound, music: m } };
}

async function create(db, input, uid, deps = {}) {
  const ids = Array.isArray(input.ids) ? [...new Set(input.ids)] : [];
  if (!ids.length || ids.length > 15 || ids.some(x => !ID.test(x || ''))) throw new StudioError('Add 1 to 15 videos or photos.');
  if (input.artistId && (!ID.test(input.artistId) || ids.includes(input.artistId))) throw new StudioError('Invalid artist photo.');
  if (!/^[\w-]{8,64}$/.test(input.requestId || '')) throw new StudioError('Retry from the Promo Video maker.');
  const madeOn = today();
  let event = null;
  if (input.eventId) {
    if (!/^[\w-]{1,150}$/.test(input.eventId)) throw new StudioError('Pick a listed event.');
    event = (await db.doc('events/' + input.eventId).get()).data();
    if (!event || event.published !== true || event.active === false || event.date < madeOn) throw new StudioError('That event is no longer listed. Pick another or use a custom event.');
  }
  const [tracks, recentSnap] = await Promise.all([music.list(db), db.collection(ROOT + '/data/batches').orderBy('createdAt', 'desc').limit(40).get()]);
  const recent = recentPromos(recentSnap.docs.map(d => d.data()));
  const seed = P.hash(input.requestId);
  const { info, direction, promo } = spec(input, { event, tracks, recent, madeOn, seed });
  const batchId = 'promo_' + ids[0];
  const refs = ids.map(x => db.doc(ROOT + '/uploads/items/' + x));
  const artistRef = input.artistId ? db.doc(ROOT + '/uploads/items/' + input.artistId) : null;
  const s = require('./service');
  const out = await db.runTransaction(async tx => {
    const records = [];
    for (const r of refs) records.push((await tx.get(r)).data());
    const artist = artistRef ? (await tx.get(artistRef)).data() : null;
    if (records.some(r => !r || r.uid !== uid || r.purpose !== 'creative')) throw new StudioError('Choose your uploaded files.');
    if (records[0].batchId === batchId) return { batchId, existing: true };
    if (records.some(r => r.batchId || r.state !== 'ready')) throw new StudioError('Finish uploading every file first.');
    if (artistRef && (!artist || artist.uid !== uid || artist.purpose !== 'creative' || artist.state !== 'ready' || artist.batchId || !/^image\//.test(artist.mime || '')))
      throw new StudioError('Upload the artist photo again (JPG or PNG).');
    const isVideo = r => /^video\//.test(r.mime || 'video/mp4');
    const now = Date.now(), generation = crypto.randomUUID();
    const story = { id: 's1', kind: 'promo', type: 'video', style: 'promo', title: promo.copy.title, body: promo.copy.lines.join(' '),
      eventTitle: info.eventTitle || promo.copy.title, eventDate: info.date, eventUrl: event ? eventLink(input.eventId) : 'https://hodclub.in',
      customEvent: !event,
      source: { kind: 'promo', items: records.map(r => ({ storagePath: r.storagePath, video: isVideo(r) })),
        artist: artist ? { storagePath: artist.storagePath } : event && typeof event.image === 'string' && event.image ? { posterUrl: event.image } : null,
        track: promo.music ? { id: promo.music.trackId, storagePath: music.storagePathOf(promo.music.trackId) } : null },
      sourceLabel: 'Promo video · ' + records.filter(isVideo).length + ' video(s), ' + records.filter(r => !isVideo(r)).length + ' photo(s)' + (promo.music ? ' · ' + promo.music.name : ''),
      sourceLinks: [], promo, direction, audio: promo.sound === 'clip' ? 'original' : 'none', status: 'draft' };
    tx.create(s.batchRef(db, batchId), { id: batchId, date: madeOn, generation, revision: 1, status: 'queued', stories: [story],
      createdAt: now, updatedAt: now, createdBy: uid, warnings: [], linkHash: '', linkExpiresAt: 0, promoRequestId: input.requestId });
    tx.create(db.doc(s.JOBS + '/' + generation), { batchId, generation, createdAt: now });
    for (const r of [...refs, ...(artistRef ? [artistRef] : [])]) tx.update(r, { batchId, consumedAt: now });
    if (promo.music) tx.update(db.doc(music.ITEMS + '/' + promo.music.trackId), { lastUsedAt: now });
    return { batchId, date: madeOn };
  });
  return { batchId: out.batchId, date: out.date || madeOn };
}

module.exports = { events, spec, create, recentPromos };
