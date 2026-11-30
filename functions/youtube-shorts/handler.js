'use strict';

/**
 * YouTube Shorts bot (POS → Events → ▶ YouTube). Runs only on Firebase.
 *
 *   youtubeShortsAdmin   Boss-only actions for the POS page:
 *     status                       connection, settings, reel queue
 *     saveSettings {folderUrl, enabled, daysBefore}
 *     connect                      returns the Google sign-in link (opens in a new tab)
 *     uploadNext                   uploads the next reel now (same pick as the daily run)
 *     retry {fileId}               clears a failed/stuck reel so it can go again
 *     disconnect
 *   youtubeShortsOAuth   Google redirects here after the owner approves.
 *   youtubeShortsDaily   6 PM IST: uploads at most one reel.
 *
 * Google never sees a password: the owner approves once and Google gives the
 * server a refresh token, stored in a server-only Firestore doc.
 */

const crypto = require('crypto');
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const metaCore = require('../meta-ads/core');
const metaHandler = require('../meta-ads/handler');
const core = require('./core');
const metadata = require('./metadata');
const seo = require('./seo');

const REGION = 'asia-south1';
const ALLOWED_ORIGINS = new Set(['https://pos.hodclub.in']);
const SETTINGS_DOC = 'private_youtube/settings';
const AUTH_DOC = 'private_youtube/auth';
const STATES = 'private_youtube_oauth_states';
const UPLOADS = 'private_youtube_uploads';
const DRIVE_CACHE_DOC = 'private_youtube/drive';
const DAILY_DOC = 'private_youtube/daily';
const REDIRECT_URI = 'https://asia-south1-hod-tickets.cloudfunctions.net/youtubeShortsOAuth';
const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];
const MAX_UPLOADS_PER_DAY = 12;    // safety cap; YouTube's own quota refuses earlier if lower
const MAX_BYTES = 450 * 1024 * 1024; // fits the 2 GB function with room to spare
const UPLOAD_LOCK_MS = 15 * 60 * 1000;
const SECRETS = ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'];

class ApiError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

function cors(req, res) {
  res.set('Cache-Control', 'no-store');
  res.set('Vary', 'Origin');
  const origin = req && req.headers && req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) { res.status(403).json({ ok: false, error: 'forbidden_origin' }); return false; }
  if (origin) res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  return true;
}

/** Same Boss check as metaAdsAdmin / eventListingAdmin. */
async function isBoss(req, db) {
  const header = String(req && req.headers && req.headers.authorization || '');
  if (!header.startsWith('Bearer ') || header.length > 12000) return false;
  let token;
  try { token = await admin.auth().verifyIdToken(header.slice(7), true); } catch { return false; }
  if (!token || typeof token.uid !== 'string' || token.staffId !== token.uid
    || !Number.isInteger(token.authVersion)
    || !(token.boss === true || token.role === 'admin'
      || (Array.isArray(token.roles) && token.roles.includes('admin')))) return false;
  let snap;
  try { snap = await db.doc('posStaff/' + token.uid).get(); } catch { return false; }
  if (!snap || !snap.exists) return false;
  const row = snap.data() || {};
  const roles = Array.isArray(row.roles) ? row.roles : [row.role];
  if (row.active === false || row.authVersion !== token.authVersion || !roles.includes('admin')) return false;
  return token;
}

function clientCreds() {
  const id = String(process.env.YOUTUBE_CLIENT_ID || '').trim();
  const secret = String(process.env.YOUTUBE_CLIENT_SECRET || '').trim();
  if (!id || !secret) throw new ApiError('youtube_not_set_up', 503);
  return { id, secret };
}

async function readSettings(db) {
  const snap = await db.doc(SETTINGS_DOC).get();
  const s = snap.exists ? snap.data() || {} : {};
  return {
    folderUrl: typeof s.folderUrl === 'string' ? s.folderUrl : '',
    enabled: s.enabled === true,
    daysBefore: Number.isInteger(s.daysBefore) ? s.daysBefore : 2,
  };
}

function validateSettings(input) {
  const s = input || {};
  let folderUrl = '';
  if (s.folderUrl) {
    try { folderUrl = metaCore.validateDriveFolderUrl(String(s.folderUrl).trim()).url; } catch { throw new ApiError('invalid_folder'); }
  }
  const daysBefore = Number(s.daysBefore);
  if (!Number.isInteger(daysBefore) || daysBefore < 0 || daysBefore > 10) throw new ApiError('invalid_days');
  return { folderUrl, enabled: s.enabled === true && !!folderUrl, daysBefore };
}

// ---------- Google OAuth ----------

async function tokenRequest(params, fetchImpl) {
  const r = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new ApiError(j && j.error === 'invalid_grant' ? 'youtube_reconnect' : 'youtube_auth_failed', 502);
    throw e;
  }
  return j;
}

async function accessToken(db, deps) {
  const snap = await db.doc(AUTH_DOC).get();
  const a = snap.exists ? snap.data() || {} : {};
  if (!a.refreshToken) throw new ApiError('youtube_not_connected', 409);
  const c = deps.clientCreds();
  try {
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: a.refreshToken, client_id: c.id, client_secret: c.secret }, deps.fetch);
    return t.access_token;
  } catch (e) {
    if (e.code === 'youtube_reconnect') await db.doc(AUTH_DOC).set({ broken: true, brokenAt: deps.now() }, { merge: true });
    throw e;
  }
}

async function connectAction(db, uid, deps, upgrade = false) {
  const c = deps.clientCreds();
  const state = crypto.randomBytes(24).toString('base64url');
  const old = (await db.doc(AUTH_DOC).get()).data() || {};
  await db.collection(STATES).doc(state).set({ uid, expiresAt: deps.now() + 15 * 60000,
    upgrade, identity: seo.identity(old), channelId: old.channelId || '' });
  const q = new URLSearchParams({
    client_id: c.id, redirect_uri: REDIRECT_URI, response_type: 'code', scope: [...SCOPES, ...(upgrade ? [seo.WRITE_SCOPE] : [])].join(' '),
    access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'true', state,
  });
  return { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + q };
}

function page(res, status, title, text) {
  const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  res.status(status).set('Content-Type', 'text/html; charset=utf-8').send(
    `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title>`
    + `<body style="font-family:system-ui;background:#F4F4F0;display:grid;place-items:center;min-height:90vh;margin:0">`
    + `<div style="background:#fff;border:2px solid #000;border-radius:12px;box-shadow:6px 6px 0 #000;padding:28px;max-width:420px">`
    + `<h2 style="margin:0 0 10px">${esc(title)}</h2><p style="font-weight:600">${esc(text)}</p></div>`);
}

function makeOAuthHandler(deps = {}) {
  const resolved = resolveDeps(deps);
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const db = resolved.db();
    const state = String(req.query && req.query.state || '');
    const code = String(req.query && req.query.code || '');
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(state)) { page(res, 400, 'Link expired', 'Go back to the POS and press Connect YouTube again.'); return; }
    const ref = db.collection(STATES).doc(state);
    let row = null;
    try {
      await db.runTransaction(async tx => {
        const s = await tx.get(ref);
        if (s.exists) { row = s.data(); tx.delete(ref); }
      });
    } catch { row = null; }
    if (!row || row.expiresAt < resolved.now()) { page(res, 400, 'Link expired', 'Go back to the POS and press Connect YouTube again.'); return; }
    if (!code) { page(res, 400, 'Not connected', 'Google sign-in was cancelled. You can try again from the POS.'); return; }
    try {
      const c = resolved.clientCreds();
      const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: c.id, client_secret: c.secret }, resolved.fetch);
      if (!t.refresh_token) throw new ApiError('no_refresh_token');
      const granted = String(t.scope || '');
      if (!granted.includes('youtube.upload')) { page(res, 400, 'Permission missing', 'Please tick "Manage your YouTube videos" on the Google screen. Press Connect YouTube again.'); return; }
      const ch = await resolved.fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: 'Bearer ' + t.access_token } });
      const cj = await ch.json().catch(() => ({}));
      const channel = cj && Array.isArray(cj.items) && cj.items[0];
      if (!channel) { page(res, 400, 'No YouTube channel', 'This Google account has no YouTube channel. Sign in with the account that owns the HOD channel.'); return; }
      if (row.upgrade && (channel.id !== row.channelId || !granted.split(' ').includes(seo.WRITE_SCOPE))) {
        page(res, 400, 'Connection unchanged', 'Choose the same HOD channel and allow metadata editing. Your existing connection is still saved.'); return;
      }
      await db.runTransaction(async tx => {
        const old = (await tx.get(db.doc(AUTH_DOC))).data() || {};
        if (row.upgrade && seo.identity(old) !== row.identity) throw new ApiError('channel_changed');
        tx.set(db.doc(AUTH_DOC), {
        refreshToken: t.refresh_token, channelId: channel.id, channelTitle: String(channel.snippet && channel.snippet.title || ''),
        connectedAt: resolved.now(), connectedBy: row.uid, broken: false,
        scopes: granted.split(' '), connectionId: row.upgrade ? old.connectionId || String(old.connectedAt || 'legacy') : crypto.randomUUID(),
        });
      });
      page(res, 200, 'YouTube connected ✅', `Connected to "${channel.snippet && channel.snippet.title}". You can close this tab and go back to the POS.`);
    } catch (e) {
      console.error('[youtubeShortsOAuth] failed', e && e.message);
      page(res, 500, 'Not connected', 'Something went wrong with Google. Press Connect YouTube on the POS and try again.');
    }
  };
}

// ---------- Drive + queue ----------

async function reelFiles(db, settings, refresh, deps) {
  if (!settings.folderUrl) return { files: [], scannedAt: null };
  const ref = db.doc(DRIVE_CACHE_DOC);
  if (!refresh) {
    const c = await ref.get();
    const row = c.exists ? c.data() : null;
    if (row && row.folderUrl === settings.folderUrl && Array.isArray(row.files)) return { files: row.files, scannedAt: row.scannedAt };
  }
  let files;
  try {
    files = await deps.listFiles(metaCore.validateDriveFolderUrl(settings.folderUrl));
  } catch (e) {
    throw new ApiError(e && typeof e.code === 'string' && e.code.startsWith('drive_') ? e.code : 'drive_unavailable', 502);
  }
  files = JSON.parse(JSON.stringify(files.filter(f => /^video\//i.test(f.mimeType || ''))));
  const scannedAt = new Date(deps.now()).toISOString();
  if (JSON.stringify(files).length < 900 * 1024) await ref.set({ folderUrl: settings.folderUrl, files, scannedAt }).catch(() => {});
  return { files, scannedAt };
}

async function readUploads(db) {
  const snap = await db.collection(UPLOADS).limit(1000).get();
  const out = {};
  snap.docs.forEach(d => { out[d.id] = d.data(); });
  return out;
}

/** An "uploading" row whose lock ran out may or may not be on YouTube: never auto-retry it. */
function markStuck(uploads, now) {
  for (const u of Object.values(uploads)) if (u.state === 'uploading' && (u.lockUntil || 0) < now) u.state = 'stuck';
  return uploads;
}

function publicRow(r) {
  const u = r.upload || {};
  return {
    fileId: r.fileId, name: r.name, folderName: r.folderName, date: r.date, dueDate: r.dueDate, status: r.status,
    url: u.url || '', privacy: u.privacy || '', title: u.title || '', at: u.at || '', error: u.error || '', fails: u.fails || 0,
  };
}

async function statusAction(db, body, deps) {
  const [settings, authSnap, uploads] = await Promise.all([readSettings(db), db.doc(AUTH_DOC).get(), readUploads(db)]);
  const a = authSnap.exists ? authSnap.data() || {} : {};
  let setUp = true;
  try { deps.clientCreds(); } catch { setUp = false; }
  const listed = await reelFiles(db, settings, body.refresh === true, deps);
  const today = core.todayIst(deps.now());
  const p = core.plan({ files: listed.files, uploads: markStuck(uploads, deps.now()), today, daysBefore: settings.daysBefore });
  const reels = await Promise.all(p.rows.map(async r => {
    const preview = await uploadText(db, { fileId: r.fileId }, deps);
    return { ...publicRow(r), proposedTitle: preview.text.title, missingContext: preview.missingContext,
      ownerTitle: preview.ownerTitle, context: preview.context };
  }));
  return {
    setUp,
    connection: a.refreshToken ? { channelTitle: a.channelTitle || '', channelId: a.channelId || '', broken: a.broken === true, connectedAt: a.connectedAt || 0 } : null,
    settings, scannedAt: listed.scannedAt || null,
    reels, next: p.next ? p.next.fileId : null,
    device: Object.values(uploads).filter(u => u.source === 'device')
      .sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 30)
      .map(u => ({ videoId: u.videoId, url: u.url, title: u.title, name: u.name, privacy: u.privacy, publishAt: u.publishAt || '', at: u.at })),
  };
}

async function uploadText(db, body, deps) {
  let saved = {};
  if (body.fileId) {
    if (typeof body.fileId !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(body.fileId)) throw new ApiError('invalid_file');
    saved = (await db.doc('private_youtube/metadata/files/' + body.fileId).get()).data() || {};
  }
  const title = body.title ?? saved.title ?? '', context = body.context ?? saved.context ?? '';
  if (typeof title !== 'string' || typeof context !== 'string' || context.length > 1500) throw new ApiError('invalid_metadata');
  // A date in a filename is scheduling input only, never proof of what is filmed.
  let text;
  try { text = metadata.generate({ title, context, today: core.todayIst(deps.now()) }); }
  catch { throw new ApiError('invalid_metadata'); }
  return { text: { title: text.title, description: text.description, tags: text.tags }, missingContext: text.missingContext,
    ownerTitle: title, context };
}

/** Counts today's uploads; refuses beyond MAX_UPLOADS_PER_DAY (YouTube quota). */
async function reserveDaily(db, today) {
  const ref = db.doc(DAILY_DOC);
  let ok = false;
  await db.runTransaction(async tx => {
    const s = await tx.get(ref);
    const row = s.exists ? s.data() : {};
    const n = row.day === today ? row.count || 0 : 0;
    if (n >= MAX_UPLOADS_PER_DAY) return;
    tx.set(ref, { day: today, count: n + 1 });
    ok = true;
  });
  if (!ok) throw new ApiError('daily_limit', 429);
}

/** Resumable upload of one video; returns the YouTube video resource. */
async function youtubeUpload({ token, bytes, mimeType, text, fetchImpl }) {
  const meta = {
    snippet: { title: text.title, description: text.description, tags: text.tags, categoryId: '10', defaultLanguage: 'en' },
    status: { privacyStatus: 'public', selfDeclaredMadeForKids: false, containsSyntheticMedia: false },
  };
  const start = await fetchImpl('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType || 'video/mp4', 'X-Upload-Content-Length': String(bytes.length),
    },
    body: JSON.stringify(meta),
  });
  if (!start.ok) throw new ApiError(await ytError(start, 'youtube_upload_refused'), 502);
  const location = start.headers.get('location');
  if (!location) throw new ApiError('youtube_upload_refused', 502);
  const put = await fetchImpl(location, { method: 'PUT', headers: { 'Content-Type': mimeType || 'video/mp4' }, body: bytes });
  if (!put.ok) throw new ApiError(await ytError(put, 'youtube_upload_failed'), 502);
  return put.json();
}

async function ytError(r, fallback) {
  const j = await r.json().catch(() => ({}));
  const reason = j && j.error && Array.isArray(j.error.errors) && j.error.errors[0] && j.error.errors[0].reason;
  if (reason === 'quotaExceeded' || reason === 'uploadLimitExceeded') return 'youtube_quota';
  if (r.status === 401) return 'youtube_reconnect';
  if (reason === 'youtubeSignupRequired') return 'youtube_no_channel';
  return fallback;
}

/** Upload the next reel in the queue (or nothing). Shared by the button and the daily run. */
async function uploadNext(db, deps) {
  const settings = await readSettings(db);
  if (!settings.folderUrl) throw new ApiError('no_folder', 409);
  const today = core.todayIst(deps.now());
  const [listed, uploads] = await Promise.all([reelFiles(db, settings, true, deps), readUploads(db)]);
  const p = core.plan({ files: listed.files, uploads: markStuck(uploads, deps.now()), today, daysBefore: settings.daysBefore });
  if (!p.next) return { uploaded: null, reason: 'nothing_due' };
  const row = p.next;
  const ref = db.collection(UPLOADS).doc(row.fileId);
  // Claim the reel so two runs can never upload it twice.
  let claimed = false;
  await db.runTransaction(async tx => {
    const s = await tx.get(ref);
    const u = s.exists ? s.data() : {};
    if (u.state === 'uploaded' || (u.state === 'uploading')) return;
    tx.set(ref, { state: 'uploading', lockUntil: deps.now() + UPLOAD_LOCK_MS, name: row.name, date: row.date || null, fails: u.fails || 0 }, { merge: true });
    claimed = true;
  });
  if (!claimed) return { uploaded: null, reason: 'busy' };
  await reserveDaily(db, today).catch(async e => { await ref.set({ state: 'failed', error: e.code, lockUntil: 0 }, { merge: true }); throw e; });
  const prevFails = (uploads[row.fileId] && uploads[row.fileId].fails) || 0;
  try {
    const token = await accessToken(db, deps);
    const meta = await deps.fileMeta(row.fileId);
    if (Number(meta.size) > MAX_BYTES) throw new ApiError('reel_too_big', 413);
    const bytes = await deps.download(row.fileId);
    const { text } = await uploadText(db, { fileId: row.fileId }, deps);
    const video = await youtubeUpload({ token, bytes, mimeType: meta.mimeType, text, fetchImpl: deps.fetch });
    const privacy = video && video.status && video.status.privacyStatus || '';
    const out = {
      state: 'uploaded', lockUntil: 0, videoId: video.id, url: 'https://youtube.com/shorts/' + video.id,
      privacy, title: text.title, at: new Date(deps.now()).toISOString(), error: '',
    };
    await ref.set(out, { merge: true });
    return { uploaded: { fileId: row.fileId, name: row.name, ...out } };
  } catch (e) {
    const code = e instanceof ApiError ? e.code : 'youtube_upload_failed';
    console.error('[youtubeShorts] upload failed', row.fileId, code, e && e.message);
    // A failure before YouTube answered is safe to retry; give up after MAX_FAILS.
    await ref.set({ state: 'failed', lockUntil: 0, error: code, fails: prevFails + 1, at: new Date(deps.now()).toISOString() }, { merge: true });
    throw new ApiError(code, e.status || 502);
  }
}

// ---------- Upload from phone / computer ----------
// The video goes straight from the browser to YouTube (no Firebase Storage,
// any size/format YouTube accepts). The server only writes the title/text,
// hands out a single resumable upload session and records the result.

function checkDeviceBody(body, now) {
  const name = String(body.name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!name || name.length > 240) throw new ApiError('invalid_file');
  const title = String(body.title || '').trim();
  if (title.length > 100) throw new ApiError('invalid_title');
  let publishAt = null;
  if (body.scheduleAt != null && body.scheduleAt !== '') {
    const ms = Number(body.scheduleAt);
    if (!Number.isFinite(ms) || ms < now + 10 * 60000 || ms > now + 180 * 86400000) throw new ApiError('invalid_schedule');
    publishAt = new Date(ms).toISOString();
  }
  return { name, title, publishAt };
}

async function deviceStartAction(db, body, deps) {
  const now = deps.now();
  const { name, title, publishAt } = checkDeviceBody(body, now);
  const today = core.todayIst(now);
  const { text } = await uploadText(db, { title, context: body.context }, deps);
  const token = await accessToken(db, deps);
  await reserveDaily(db, today);
  const mimeType = typeof body.mimeType === 'string' && /^video\/[a-z0-9.+-]+$/i.test(body.mimeType) ? body.mimeType : 'video/mp4';
  const uploadMetadata = {
      snippet: { title: text.title, description: text.description, tags: text.tags, categoryId: '10', defaultLanguage: 'en' },
      // A scheduled Short waits as private and YouTube makes it public at publishAt.
      status: publishAt
        ? { privacyStatus: 'private', publishAt, selfDeclaredMadeForKids: false }
        : { privacyStatus: 'public', selfDeclaredMadeForKids: false },
  };
  // Never expose an OAuth token with metadata-edit permission to the browser.
  // Give the device only a resumable URL for this one upload.
  const start = await deps.fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType, Origin: 'https://pos.hodclub.in' },
    body: JSON.stringify(uploadMetadata),
  });
  if (!start.ok) throw new ApiError(await ytError(start, 'youtube_upload_refused'), 502);
  const session = start.headers.get('location');
  if (!session || !session.startsWith('https://')) throw new ApiError('youtube_upload_refused', 502);
  return { session };
}

async function deviceDoneAction(db, body, deps) {
  const videoId = String(body.videoId || '');
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw new ApiError('invalid_video');
  const token = await accessToken(db, deps);
  const r = await deps.fetch('https://www.googleapis.com/youtube/v3/videos?part=snippet,status&id=' + videoId, { headers: { Authorization: 'Bearer ' + token } });
  const j = await r.json().catch(() => ({}));
  const v = j && Array.isArray(j.items) && j.items[0];
  if (!v) throw new ApiError('video_not_found', 404);
  const authRow = (await db.doc(AUTH_DOC).get()).data() || {};
  if (!r.ok || v.snippet?.channelId !== authRow.channelId) throw new ApiError('video_not_found', 404);
  const row = {
    state: 'uploaded', source: 'device', videoId, url: 'https://youtube.com/shorts/' + videoId,
    title: String(v.snippet && v.snippet.title || ''), name: String(body.name || '').slice(0, 240),
    privacy: String(v.status && v.status.privacyStatus || ''), publishAt: String(v.status && v.status.publishAt || ''),
    at: new Date(deps.now()).toISOString(),
  };
  await db.collection(UPLOADS).doc('device_' + videoId).set(row);
  return { video: row };
}

async function runDaily(deps) {
  const db = deps.db();
  const settings = await readSettings(db);
  if (!settings.enabled) return { skipped: 'off' };
  const a = await db.doc(AUTH_DOC).get();
  if (!a.exists || !a.data().refreshToken || a.data().broken) return { skipped: 'not_connected' };
  try { return await uploadNext(db, deps); } catch (e) { return { failed: e.code || 'error' }; }
}

// ---------- HTTP ----------

function resolveDeps(deps) {
  const drive = () => {
    const { google } = require('googleapis');
    const auth = new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/drive.readonly'] });
    return google.drive({ version: 'v3', auth });
  };
  return {
    db: () => (deps.db ? deps.db() : admin.firestore()),
    isBoss: deps.isBoss || isBoss,
    now: deps.now || (() => Date.now()),
    fetch: deps.fetch || ((...a) => fetch(...a)),
    clientCreds: deps.clientCreds || clientCreds,
    listFiles: deps.listFiles || (folder => metaHandler.__test.listCreativeFiles(drive(), folder)),
    fileMeta: deps.fileMeta || (async id => (await drive().files.get({ fileId: id, fields: 'size,mimeType', supportsAllDrives: true })).data),
    download: deps.download || (async id => Buffer.from((await drive().files.get({ fileId: id, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' })).data)),
  };
}

function makeHandler(deps = {}) {
  const resolved = resolveDeps(deps);
  return async (req, res) => {
    if (!cors(req, res)) return;
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }
    const db = resolved.db();
    const boss = await resolved.isBoss(req, db);
    if (!boss) { res.status(403).json({ ok: false, error: 'forbidden' }); return; }
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    try {
      let out;
      if (body.action === 'status') out = await statusAction(db, body, resolved);
      else if (body.action === 'metadataPreview') out = await uploadText(db, body, resolved);
      else if (body.action === 'saveUploadMetadata') {
        if (!body.fileId) throw new ApiError('invalid_file');
        out = await uploadText(db, body, resolved);
        await db.doc('private_youtube/metadata/files/' + body.fileId).set({
          title: body.title || '', context: body.context || '', updatedBy: boss.uid, updatedAt: resolved.now(),
        });
      }
      else if (body.action === 'seoConnect') out = await connectAction(db, boss.uid, resolved, true);
      else if (['seoScan', 'seoList', 'seoSave', 'seoApply'].includes(body.action)) {
        const service = seo.create({ db, deps: resolved, accessToken, ApiError, ownerUid: boss.uid });
        out = await service[{ seoScan: 'scan', seoList: 'list', seoSave: 'save', seoApply: 'apply' }[body.action]](body);
      }
      else if (body.action === 'saveSettings') {
        const settings = validateSettings(body.settings);
        await db.doc(SETTINGS_DOC).set({ ...settings, updatedAt: resolved.now(), updatedBy: boss.uid });
        out = await statusAction(db, { refresh: true }, resolved);
      } else if (body.action === 'connect') out = await connectAction(db, boss.uid, resolved);
      else if (body.action === 'uploadNext') out = await uploadNext(db, resolved);
      else if (body.action === 'deviceStart') out = await deviceStartAction(db, body, resolved);
      else if (body.action === 'deviceDone') out = await deviceDoneAction(db, body, resolved);
      else if (body.action === 'retry') {
        if (typeof body.fileId !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(body.fileId)) throw new ApiError('invalid_file');
        await db.collection(UPLOADS).doc(body.fileId).delete();
        out = await statusAction(db, {}, resolved);
      } else if (body.action === 'disconnect') {
        await db.doc(AUTH_DOC).delete();
        out = { disconnected: true };
      } else throw new ApiError('invalid_action');
      res.json({ ok: true, ...out });
    } catch (error) {
      const known = error instanceof ApiError;
      if (!known) console.error('[youtubeShortsAdmin] failed', error && error.message);
      res.status(known ? error.status : 500).json({ ok: false, error: known ? error.code : 'service_unavailable' });
    }
  };
}

const runtime = { timeoutSeconds: 540, memory: '2GB', secrets: SECRETS };

exports.youtubeShortsAdmin = functions.region(REGION).runWith(runtime).https.onRequest(makeHandler());
exports.youtubeShortsOAuth = functions.region(REGION).runWith({ timeoutSeconds: 60, secrets: SECRETS }).https.onRequest(makeOAuthHandler());
exports.youtubeShortsDaily = functions.region(REGION).runWith(runtime)
  .pubsub.schedule('0 18 * * *').timeZone('Asia/Kolkata')
  .onRun(() => runDaily(resolveDeps({})));

exports.__test = { makeHandler, makeOAuthHandler, runDaily, uploadNext, validateSettings, markStuck, REDIRECT_URI };
