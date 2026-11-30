'use strict';
// Owner music library for promo videos: uploads, auto-analysis (tempo, drop,
// waveform), labels, playback links and the per-promo track pick.
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { StudioError } = require('./core');

const ROOT = 'private_story_studio';
const ITEMS = ROOT + '/music/items';
const MIMES = ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'];
const MAX_BYTES = 60 * 1024 * 1024;
const MOODS = ['techno', 'house', 'tech house', 'bollywood', 'hip-hop', 'commercial', 'edm', 'afro', 'retro', 'chill', 'deep', 'latin', 'punjabi', 'rnb'];
const ID = /^[a-f0-9-]{36}$/;
const storagePathOf = id => 'story-studio-music/' + id + '/track';
const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
function moods(raw) {
  const list = (Array.isArray(raw) ? raw : String(raw || '').split(',')).map(x => clean(x, 24).toLowerCase()).filter(Boolean);
  return [...new Set(list)].slice(0, 5);
}
/** Public row: never exposes the storage path. */
function row(id, x) {
  return { id, name: x.name, moods: x.moods || [], safeForAds: x.safeForAds === true, state: x.state, error: x.error || '',
    duration: x.duration || 0, bpm: x.bpm || 0, firstBeat: x.firstBeat || 0, drop: x.drop || 0, suggestedStart: x.suggestedStart || 0,
    peaks: x.peaks || [], createdAt: x.createdAt, lastUsedAt: x.lastUsedAt || 0, size: x.size || 0 };
}

async function start(db, bucket, input, uid) {
  if (input.rightsConfirmed !== true) throw new StudioError('Tick that HOD is responsible for using this track.');
  const mime = String(input.mime || '').toLowerCase();
  if (!MIMES.includes(mime)) throw new StudioError('Use an MP3, M4A or WAV file.');
  if (!Number.isInteger(input.size) || input.size <= 0 || input.size > MAX_BYTES) throw new StudioError('Music files must be below 60 MB.');
  const name = clean(String(input.name || '').replace(/\.(mp3|m4a|wav|aac|mp4)$/i, ''), 80) || 'Untitled track';
  const count = await db.collection(ITEMS).count().get().then(s => s.data().count).catch(() => 0);
  if (count >= 300) throw new StudioError('The music library is full (300 tracks). Delete some first.');
  const id = crypto.randomUUID();
  const [url] = await bucket.file(storagePathOf(id)).createResumableUpload({ origin: 'https://pos.hodclub.in', metadata: { contentType: mime } });
  await db.doc(ITEMS + '/' + id).set({ uid, name, moods: moods(input.moods), safeForAds: input.safeForAds === true, rightsConfirmed: true,
    rightsBy: uid, mime, size: input.size, state: 'pending', createdAt: Date.now() });
  return { id, url };
}

/** Verifies the upload and analyses the real audio. */
async function finish(db, bucket, id, uid, deps = {}) {
  if (!ID.test(id || '')) throw new StudioError('Invalid track.');
  const ref = db.doc(ITEMS + '/' + id), x = (await ref.get()).data();
  if (!x || x.uid !== uid) throw new StudioError('Track not found.');
  if (x.state === 'ready') return row(id, x);
  if (Date.now() - x.createdAt > 3600000) throw new StudioError('Upload expired. Upload the track again.');
  const file = bucket.file(storagePathOf(id));
  const [meta] = await file.getMetadata();
  if (Number(meta.size) !== x.size || meta.contentType !== x.mime) throw new StudioError('Uploaded track does not match its declared size or format.');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hod-music-'));
  try {
    const local = path.join(dir, 'track');
    await file.download({ destination: local });
    let a;
    try { a = await (deps.analyseFile || require('./music-analysis').analyseFile)(local); }
    catch (e) {
      await ref.update({ state: 'failed', error: e instanceof StudioError ? e.message : 'Track could not be analysed.' });
      throw e instanceof StudioError ? e : new StudioError('Track could not be analysed.');
    }
    if (a.duration < 10) { await ref.update({ state: 'failed', error: 'Track is shorter than 10 seconds.' }); throw new StudioError('Use a track of at least 10 seconds.'); }
    const patch = { state: 'ready', error: '', duration: a.duration, bpm: a.bpm, firstBeat: a.firstBeat, drop: a.drop, suggestedStart: a.suggestedStart, peaks: a.peaks, analysedAt: Date.now() };
    await ref.update(patch);
    return row(id, { ...x, ...patch });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

async function list(db) {
  const snap = await db.collection(ITEMS).orderBy('createdAt', 'desc').limit(300).get();
  return snap.docs.map(d => row(d.id, d.data())).filter(r => r.state !== 'pending' || Date.now() - r.createdAt < 3600000);
}

async function update(db, input) {
  if (!ID.test(input.id || '')) throw new StudioError('Invalid track.');
  const ref = db.doc(ITEMS + '/' + input.id), x = (await ref.get()).data();
  if (!x) throw new StudioError('Track not found.', 404);
  const patch = {};
  if (input.name !== undefined) { patch.name = clean(input.name, 80); if (!patch.name) throw new StudioError('Give the track a name.'); }
  if (input.moods !== undefined) patch.moods = moods(input.moods);
  if (input.safeForAds !== undefined) patch.safeForAds = input.safeForAds === true;
  await ref.update(patch);
  return row(input.id, { ...x, ...patch });
}

async function remove(db, bucket, id) {
  if (!ID.test(id || '')) throw new StudioError('Invalid track.');
  await bucket.file(storagePathOf(id)).delete({ ignoreNotFound: true });
  await db.doc(ITEMS + '/' + id).delete();
  return { id };
}

async function play(db, bucket, id) {
  if (!ID.test(id || '')) throw new StudioError('Invalid track.');
  const x = (await db.doc(ITEMS + '/' + id).get()).data();
  if (!x || x.state !== 'ready') throw new StudioError('Track is not ready.');
  try {
    const [url] = await bucket.file(storagePathOf(id)).getSignedUrl({ version: 'v4', action: 'read', expires: Date.now() + 30 * 60000 });
    return { url };
  } catch { throw new StudioError('Media signing is not configured. Run the included signing-permission setup for the Story Studio runtime account.', 503); }
}

/** Mood words found in the owner's direction ("use a techno track"). */
function moodsIn(direction) {
  const d = ' ' + String(direction || '').toLowerCase().replace(/[^a-z0-9& -]/g, ' ') + ' ';
  const alias = { 'hip hop': 'hip-hop', hiphop: 'hip-hop', rap: 'hip-hop', 'r&b': 'rnb', 'r and b': 'rnb', bolly: 'bollywood', desi: 'bollywood', 'afro house': 'afro', afrobeat: 'afro', afrobeats: 'afro', '80s': 'retro', '90s': 'retro', lofi: 'chill', 'lo-fi': 'chill', lounge: 'chill' };
  const out = new Set();
  for (const m of MOODS) if (d.includes(' ' + m + ' ') || d.includes(' ' + m + ',')) out.add(m);
  for (const [k, v] of Object.entries(alias)) if (d.includes(' ' + k + ' ')) out.add(v);
  return [...out];
}
/**
 * Pick a ready track. Mood words in the direction match track moods or names;
 * otherwise any track. The most recently used track is avoided when there is a choice.
 */
function pick(tracks, direction, recentIds = [], seed = 1) {
  const ready = tracks.filter(t => t.state === 'ready');
  if (!ready.length) return null;
  const want = moodsIn(direction);
  const matches = want.length ? ready.filter(t => want.some(m => (t.moods || []).includes(m) || String(t.name).toLowerCase().includes(m))) : [];
  const pool = matches.length ? matches : ready;
  const recency = id => { const i = recentIds.indexOf(id); return i < 0 ? 0 : 10 - Math.min(9, i); };
  let s = (seed >>> 0) || 1; const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  return pool.map(t => ({ t, k: recency(t.id) * 10 + (t.lastUsedAt ? 1 : 0) + r() })).sort((a, b) => a.k - b.k)[0].t;
}
/** Crop start (seconds), kept inside the track so the promo never runs out of music. */
function cropStart(track, requested, length = 30) {
  const max = Math.max(0, (track.duration || 0) - Math.min(length, track.duration || 0));
  const s = Number.isFinite(requested) ? requested : track.suggestedStart || 0;
  return +Math.min(max, Math.max(0, s)).toFixed(2);
}

module.exports = { ITEMS, MOODS, start, finish, list, update, remove, play, pick, moodsIn, cropStart, storagePathOf, row };
