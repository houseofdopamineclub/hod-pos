'use strict';

/**
 * eventListingAdmin — Boss-only event listing bot (POS → Events → Listings).
 *
 * Actions:
 *   getSettings / saveSettings  BookMyShow prices (BMS refuses ₹0 tickets)
 *   preview  {month, refreshDrive}   month's events + Drive images + saved text + listing status
 *   generate {eventId, date}         Gemini writes title + description (saved as draft)
 *   saveDraft {eventId, date, title, description}
 *   list     {eventId, date}         lists ONE event on every platform missing it
 *   notify   {month}                 one WhatsApp summary with all links
 *
 * eventListingBmsPoll checks every 30 minutes in its configured window while
 * enabled, then pauses itself when BookMyShow work drains.
 * Nothing runs on Replit. Passwords/tokens live in Firebase Secret Manager.
 */

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const metaCore = require('../meta-ads/core');
const metaHandler = require('../meta-ads/handler');
const content = require('./content');
const images = require('./images');
const ai = require('./ai');
const listing = require('./listing');
const bms = require('./platforms/bookmyshow');
const highape = require('./platforms/highape');
const monitor = require('./monitor');
const completion = require('./completion');
const bmsAuth = require('./bms-auth');

function authStore(db) {
  return bmsAuth.store(db, async text => {
    const config = (await db.doc('private_event_listing/notifications').get()).data() || {};
    return sendCompletion(text, OWNER_WHATSAPP, config.bmsTemplateName || 'hod_bms_login_action', config.bmsLanguage || 'en');
  });
}

const REGION = 'asia-south1';
const ALLOWED_ORIGINS = new Set(['https://pos.hodclub.in']);
const SETTINGS_DOC = 'private_event_listing/settings';
const DRAFTS = 'private_event_listing_drafts';
const RECORDS = 'private_event_listings';
const QUOTAS = 'private_event_listing_quotas';
const META_SETTINGS_DOC = 'private_meta_ads/settings';
const DRIVE_CACHE = 'private_meta_ads_drive'; // shared with the Meta ads planner
const DAILY_LIMIT = 300;
const LIST_LOCK_MS = 9 * 60 * 1000;
const LOGIN_EMAIL = 'houseofdopamineclub@gmail.com';
const BMS_MOBILE = '9611111261';
const OWNER_WHATSAPP = '919611111261';
const SECRETS = ['LISTING_PROXY_URL', 'LISTING_PASSWORD', 'EVENTBRITE_TOKEN',
  'META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID', 'GEMINI_API_KEY'];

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

/** Same Boss check as metaAdsAdmin: fresh token + live roster version. */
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

async function reserveQuota(db, uid, now) {
  const period = Math.floor(now / 86400000);
  const ref = db.collection(QUOTAS).doc(String(uid).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120));
  let allowed = false;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const row = snap.exists ? snap.data() || {} : {};
    const count = Number(row.period) === period ? Number(row.count) || 0 : 0;
    if (count >= DAILY_LIMIT) return;
    tx.set(ref, { period, count: count + 1 });
    allowed = true;
  });
  if (!allowed) throw new ApiError('rate_limited', 429);
}

const docId = (date, eventId) => `${date}_${String(eventId).replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 140);

function checkEventRef(body) {
  if (!metaCore.isIsoDate(body.date) || typeof body.eventId !== 'string' || !body.eventId || body.eventId.length > 200) {
    throw new ApiError('invalid_event');
  }
}

function monthBounds(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${monthKey}-01`, last: `${monthKey}-${String(last).padStart(2, '0')}` };
}

// BookMyShow prices by night (owner, 2026-10-25). Ladies are not sold there.
const BMS_GROUPS = ['monThu', 'friSun', 'sat'];
const DEFAULT_BMS_PRICES = {
  monThu: { stag: 500, couple: 999 },
  friSun: { stag: 999, couple: 1499 },
  sat: { stag: 1499, couple: 1999 },
};

function bmsGroup(date) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
  return day === 6 ? 'sat' : (day === 5 || day === 0) ? 'friSun' : 'monThu';
}

/** The BookMyShow { stag, couple } prices for one event date. */
function pricesFor(settings, date) {
  return require('./pricing').forDate(settings, date);
}

async function readSettings(db) {
  const snap = await db.doc(SETTINGS_DOC).get();
  const s = snap.exists ? snap.data() || {} : {};
  const saved = s.bmsPrices || {};
  const out = {};
  for (const g of BMS_GROUPS) {
    const row = saved[g] || {};
    out[g] = Number.isInteger(row.stag) && Number.isInteger(row.couple) ? { stag: row.stag, couple: row.couple } : { ...DEFAULT_BMS_PRICES[g] };
  }
  return { bmsPrices: out, dayPrices: require('./pricing').settings(s) };
}

function validateSettings(input) {
  if (input?.dayPrices) return require('./pricing').validate(input);
  const p = (input && input.bmsPrices) || {};
  const out = {};
  let paid = 0;
  for (const g of BMS_GROUPS) {
    const row = p[g] || {};
    out[g] = {};
    for (const t of bms.BMS_TICKETS) {
      const v = Number(row[t.key]);
      if (!Number.isInteger(v) || v < 0 || v > 100000) throw new ApiError('invalid_price');
      out[g][t.key] = v;
      if (v > 0) paid++;
    }
  }
  // All 0 = "don't list on BookMyShow"; otherwise BMS's minimum applies everywhere.
  if (paid && !BMS_GROUPS.every(g => bms.validPrices(out[g]))) throw new ApiError('bms_price_too_low');
  return { bmsPrices: out };
}

async function readEvent(db, eventId, date) {
  const snap = await db.collection('events').doc(eventId).get();
  const ev = snap.exists ? { ...snap.data(), id: snap.id } : null;
  if (!ev || ev.date !== date || ev.published === false) throw new ApiError('event_not_found', 404);
  return ev;
}

async function monthEvents(db, monthKey) {
  const { first, last } = monthBounds(monthKey);
  const snap = await db.collection('events').where('date', '>=', first).where('date', '<=', last).limit(121).get();
  if (snap.size > 120) throw new ApiError('too_many_events');
  return snap.docs.map(d => ({ ...d.data(), id: d.id }))
    .filter(e => e.published !== false && metaCore.isIsoDate(e.date))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Drive file list for the month (the same folder + cache as Meta ads). */
async function monthImages(db, monthKey, refresh, deps) {
  const metaSnap = await db.doc(META_SETTINGS_DOC).get();
  const folderUrl = metaSnap.exists && metaSnap.data().driveFolders ? metaSnap.data().driveFolders[monthKey] : '';
  if (!folderUrl) return { folderUrl: '', byDate: {}, scannedAt: null };
  const ref = db.collection(DRIVE_CACHE).doc(monthKey);
  let files = null;
  let scannedAt = null;
  if (!refresh) {
    const c = await ref.get();
    const row = c.exists ? c.data() : null;
    const age = row ? deps.now() - Date.parse(row.scannedAt || '') : NaN;
    if (row && row.folderUrl === folderUrl && Array.isArray(row.files)
        && Number.isFinite(age) && age >= 0 && age < 5 * 60 * 1000) {
      files = row.files; scannedAt = row.scannedAt;
    }
  }
  if (!files) {
    try {
      files = await deps.listFiles(metaCore.validateDriveFolderUrl(folderUrl));
    } catch (e) {
      throw new ApiError(e && typeof e.code === 'string' && e.code.startsWith('drive_') ? e.code : 'drive_unavailable', 502);
    }
    scannedAt = new Date(deps.now()).toISOString();
    // JSON round-trip drops undefined fields (e.g. width on images Drive has
    // not measured yet); Firestore throws synchronously on undefined values.
    const clean = JSON.parse(JSON.stringify(files));
    if (JSON.stringify(clean).length < 900 * 1024) {
      try { await ref.set({ folderUrl, files: clean, scannedAt }); } catch (e) { console.warn('[eventListing] drive cache not saved', e && e.message); }
    }
  }
  return { folderUrl, byDate: images.matchListingImages(files, monthKey), scannedAt };
}

/** Website poster (https only) for the on-screen thumbnail, as on the Meta tab. */
function eventPoster(ev) {
  const list = Array.isArray(ev.images) ? ev.images : [];
  const url = typeof ev.image === 'string' && ev.image ? ev.image : list.find(i => typeof i === 'string' && i);
  return typeof url === 'string' && /^https:\/\//.test(url) ? url : '';
}

function publicRecord(r) {
  if (!r) return null;
  const out = { eventId: r.eventId, date: r.date, title: r.title || '', running: !!(r.lockUntil && r.lockUntil > Date.now()), platforms: {} };
  for (const p of [...listing.PLATFORMS, 'district']) {
    const x = r.platforms && r.platforms[p];
    if (x && p === 'bookmyshow' && listing.bmsLinkedElsewhere(x, r.title)) {
      // Linked to the owner's separate weekly event: show as not yet listed so
      // "Retry BookMyShow only" creates the dated event.
      out.platforms[p] = { state: 'failed', url: '', note: '', at: x.at || '',
        error: `Not listed yet. "${String(x.name).slice(0, 60)}" on this date is your weekly event. Press Retry BookMyShow only.` };
    } else if (x) out.platforms[p] = { state: x.state, url: x.url || '', error: x.error || '', note: x.note || '', at: x.at || '' };
  }
  return out;
}

async function previewAction(db, body, deps) {
  if (!metaCore.isMonthKey(body.month)) throw new ApiError('invalid_month');
  const [events, imgs, settings] = await Promise.all([
    // Every owner-requested preview rechecks Drive; never show indefinitely
    // cached missing-artwork warnings after the designer uploads new files.
    // Publishing reuses this snapshot for up to five minutes to avoid scanning
    // the entire month separately for each event in a bulk batch.
    monthEvents(db, body.month), monthImages(db, body.month, true, deps), readSettings(db),
  ]);
  const { first, last } = monthBounds(body.month);
  const [draftSnap, recSnap] = await Promise.all([
    db.collection(DRAFTS).where('date', '>=', first).where('date', '<=', last).limit(200).get(),
    db.collection(RECORDS).where('date', '>=', first).where('date', '<=', last).limit(200).get(),
  ]);
  const drafts = new Map(draftSnap.docs.map(d => [d.id, d.data()]));
  const records = new Map(recSnap.docs.map(d => [d.id, d.data()]));
  const today = new Date(deps.now() + 330 * 60000).toISOString().slice(0, 10);
  const rows = events.map(ev => {
    const id = docId(ev.date, ev.id);
    const slots = imgs.byDate[ev.date] || {};
    const d = drafts.get(id);
    return {
      eventId: ev.id, date: ev.date, title: String(ev.title || ev.name || 'Event').slice(0, 160), dj: String(ev.dj || ''),
      poster: eventPoster(ev),
      past: ev.date < today,
      draft: d ? { title: d.title, description: d.description, by: d.by || '' } : null,
      images: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, v.name])),
      missing: images.readiness(slots),
      record: publicRecord(records.get(id)),
    };
  });
  return { month: body.month, driveFolder: imgs.folderUrl, scannedAt: imgs.scannedAt, settings, events: rows };
}

function cleanText(title, description) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  const d = String(description || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length < 3 || t.length > 90 || d.length < 40 || d.length > 4000) throw new ApiError('invalid_text');
  return { title: t, description: d };
}

async function generateAction(db, body, deps, uid) {
  checkEventRef(body);
  const ev = await readEvent(db, body.eventId, body.date);
  const sourceFingerprint = require('crypto').createHash('sha256')
    .update(JSON.stringify([ev.title || ev.name || '', ev.dj || '', ev.date])).digest('hex');
  const prior = await db.collection(DRAFTS).doc(docId(ev.date, ev.id)).get();
  if (prior.exists && (prior.data().by === 'owner' || prior.data().sourceFingerprint === sourceFingerprint)) {
    const saved = prior.data();
    return { draft: { ...cleanText(saved.title, saved.description), by: saved.by }, reused: true };
  }
  let out;
  let by = 'ai';
  try { out = await deps.writeListing(ev); } catch (e) {
    console.warn('[eventListing] AI failed', e && e.message);
    out = ai.fallbackListing(ev); by = 'template';
  }
  const text = cleanText(out.title, out.description);
  await db.collection(DRAFTS).doc(docId(ev.date, ev.id)).set({ eventId: ev.id, date: ev.date, ...text, by, sourceFingerprint, savedAt: deps.now(), savedBy: uid });
  return { draft: { ...text, by } };
}

async function saveDraftAction(db, body, deps, uid) {
  checkEventRef(body);
  const text = cleanText(body.title, body.description);
  await db.collection(DRAFTS).doc(docId(body.date, body.eventId))
    .set({ eventId: body.eventId, date: body.date, ...text, by: 'owner', savedAt: deps.now(), savedBy: uid });
  return { draft: { ...text, by: 'owner' } };
}

function creds() {
  const c = {
    email: LOGIN_EMAIL, bmsMobile: BMS_MOBILE,
    password: String(process.env.LISTING_PASSWORD || ''),
    proxyUrl: String(process.env.LISTING_PROXY_URL || '').trim(),
    eventbriteToken: String(process.env.EVENTBRITE_TOKEN || '').trim(),
  };
  if (!c.password || !c.proxyUrl) throw new ApiError('listing_secrets_missing', 503);
  return c;
}

function driveClient() {
  const { google } = require('googleapis');
  const auth = new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/drive.readonly'] });
  return google.drive({ version: 'v3', auth });
}

async function driveDownload(drive, fileId) {
  if (typeof fileId !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) return null;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await drive.files.get({ fileId, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
      return Buffer.from(res.data);
    } catch (error) {
      const code = Number(error.response?.status || error.code);
      if (attempt >= 2 || !(code === 429 || code >= 500 && code <= 599)) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}

async function listAction(db, body, deps, uid) {
  checkEventRef(body);
  if (body.platforms !== undefined && (!Array.isArray(body.platforms) || !body.platforms.length ||
      body.platforms.some(p => !listing.PLATFORMS.includes(p)))) throw new ApiError('invalid_platforms');
  if (body.onlyPlatform && body.onlyPlatform !== 'bookmyshow') throw new ApiError('invalid_action');
  const ev = await readEvent(db, body.eventId, body.date);
  const id = docId(ev.date, ev.id);
  await deps.startMonitoring(db, ev.date.slice(0, 7));
  const draftSnap = await db.collection(DRAFTS).doc(id).get();
  if (!draftSnap.exists) throw new ApiError('no_text');
  const text = cleanText(draftSnap.data().title, draftSnap.data().description);
  const settings = await readSettings(db);
  const imgs = await monthImages(db, ev.date.slice(0, 7), false, deps);
  const slots = imgs.byDate[ev.date] || {};
  const now = deps.now();
  const ref = db.collection(RECORDS).doc(id);
  let record = null;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    record = snap.exists ? snap.data() || {} : {};
    if (record.lockUntil && record.lockUntil > now) throw new ApiError('listing_in_progress', 409);
    tx.set(ref, { eventId: ev.id, date: ev.date, title: text.title, lockUntil: now + LIST_LOCK_MS, startedBy: uid }, { merge: true });
  });
  let results = {};
  try {
    const drive = Object.keys(slots).length ? deps.drive() : null;
    results = await deps.listEvent({
      date: ev.date, title: text.title, description: text.description,
      artists: ev.dj ? String(ev.dj).split(/\s*(?:,|&|\bx\b|\bb2b\b)\s*/i).filter(Boolean) : [],
      bmsPrices: pricesFor(settings, ev.date),
      ticketPrices: pricesFor(settings, ev.date),
    }, record.platforms || {}, {
      creds: deps.creds(), now: deps.now, onlyPlatform: body.onlyPlatform, platforms: body.platforms, bmsAuth: authStore(db),
      downloadImage: async slot => (slots[slot] && drive ? deps.download(drive, slots[slot].fileId) : null),
    });
  } finally {
    // JSON round-trip: platform results can carry undefined fields (e.g. a
    // missing url), which Firestore rejects.
    // Firestore merges nested maps: explicitly clear a previous login error
    // when a retry successfully produces a fresh provider result.
    const fresh = Object.fromEntries(Object.entries(results).map(([key, value]) => [key, { ...value, error: value.error || '' }]));
    // Merge only changed platforms, so a concurrent District result survives.
    const platforms = JSON.parse(JSON.stringify(fresh));
    const bmsRow = platforms.bookmyshow || record.platforms?.bookmyshow || {};
    await ref.set({
      eventId: ev.id, date: ev.date, title: text.title, platforms, lockUntil: 0, listedAt: deps.now(),
      bmsState: bmsRow.state || '', bmsDraftId: bmsRow.draftId || '', bmsEventCode: bmsRow.eventCode || '',
    }, { merge: true });
    await deps.startMonitoring(db, ev.date.slice(0, 7));
  }
  const snap = await ref.get();
  return { record: publicRecord(snap.data()) };
}

const LABELS = { highape: 'HighApe', sortmyscene: 'SortMyScene', bookmyshow: 'BookMyShow', eventbrite: 'Eventbrite', skillbox: 'SkillBox' };
const STATE_TEXT = {
  live: 'live', listed: 'submitted (HighApe review)', review: 'waiting for BookMyShow approval',
  existing: 'already listed', failed: 'FAILED', needs_otp: 'needs OTP', rejected: 'BookMyShow asked for changes',
};

function summaryText(month, records) {
  const lines = [`HOD event listings — ${month}`];
  for (const r of records.sort((a, b) => a.date.localeCompare(b.date))) {
    lines.push('', `${content.prettyDate(r.date)} — ${r.title}`);
    for (const p of listing.PLATFORMS) {
      const x = r.platforms && r.platforms[p];
      if (!x) continue;
      lines.push(`• ${LABELS[p]}: ${STATE_TEXT[x.state] || x.state}${x.url ? ' ' + x.url : ''}${x.state === 'failed' && x.error ? ' (' + x.error.slice(0, 120) + ')' : ''}`);
    }
  }
  return lines.join('\n').slice(0, 4000);
}

async function sendWhatsApp(text, fetchImpl = fetch) {
  const token = process.env.META_WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) return { sent: false, reason: 'whatsapp_not_configured' };
  try {
    const r = await fetchImpl(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/messages`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: OWNER_WHATSAPP, type: 'text', text: { body: text, preview_url: false } }),
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      // 131047 = more than 24 h since the owner last messaged this number.
      const code = j && j.error && (j.error.code || '');
      return { sent: false, reason: code === 131047 ? 'whatsapp_window_closed' : 'whatsapp_rejected' };
    }
    return { sent: true };
  } catch { return { sent: false, reason: 'whatsapp_failed' }; }
}

async function notifyAction(db, body, deps) {
  if (!metaCore.isMonthKey(body.month)) throw new ApiError('invalid_month');
  const { first, last } = monthBounds(body.month);
  const snap = await db.collection(RECORDS).where('date', '>=', first).where('date', '<=', last).limit(200).get();
  const records = snap.docs.map(d => d.data()).filter(r => r.platforms && Object.keys(r.platforms).length);
  if (!records.length) return { sent: false, reason: 'nothing_listed' };
  const events = await monthEvents(db, body.month);
  return completion.notify({ db, month: body.month, events, records,
    send: deps.sendCompletion, now: deps.now() });
}

async function sendCompletion(text, to, template, language) {
  const token = process.env.META_WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) return { sent: false, reason: 'whatsapp_not_configured' };
  try {
    const payload = template
      ? { type: 'template', template: { name: template, language: { code: language },
          components: [{ type: 'body', parameters: [{ type: 'text', text: text.replace(/\s*\n\s*/g, ' | ') }] }] } }
      : { type: 'text', text: { body: text, preview_url: false } };
    const response = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/messages`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, ...payload }),
      signal: AbortSignal.timeout(20000),
    });
    if (response.ok) return { sent: true };
    const data = await response.json().catch(() => ({}));
    return { sent: false, reason: data?.error?.code === 131047 ? 'whatsapp_window_closed' : 'whatsapp_rejected' };
  } catch { return { sent: false, reason: 'delivery_unconfirmed' }; }
}

function publicError(error) {
  if (error instanceof ApiError) return { code: error.code, status: error.status };
  return { code: 'service_unavailable', status: 503 };
}

function makeHandler(deps = {}) {
  const resolved = {
    db: () => (deps.db ? deps.db() : admin.firestore()),
    isBoss: deps.isBoss || isBoss,
    now: deps.now || (() => Date.now()),
    listFiles: deps.listFiles || (folder => metaHandler.__test.listCreativeFiles(driveClient(), folder)),
    writeListing: deps.writeListing || (ev => ai.writeListing(ev)),
    listEvent: deps.listEvent || listing.listEvent,
    creds: deps.creds || creds,
    drive: deps.drive || driveClient,
    download: deps.download || driveDownload,
    sendWhatsApp: deps.sendWhatsApp || (text => sendWhatsApp(text)),
    sendCompletion: deps.sendCompletion || sendCompletion,
    startMonitoring: deps.startMonitoring || (async (db, month) => {
      try { await monitor.start(db, month); }
      catch { throw new ApiError('monitor_setup_required', 503); }
    }),
  };
  return async function eventListingHandler(req, res) {
    if (!cors(req, res)) return;
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }
    const db = resolved.db();
    const boss = await resolved.isBoss(req, db);
    if (!boss) { res.status(403).json({ ok: false, error: 'forbidden' }); return; }
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    try {
      await reserveQuota(db, boss.uid, resolved.now());
      let out;
      if (body.action === 'district') {
        try {
          out = { district: await require('./district-service').handle({
            db, body, uid: boss.uid,
            notify: async text => {
              const config = (await db.doc('private_event_listing/notifications').get()).data() || {};
              return sendCompletion(text, OWNER_WHATSAPP, config.districtTemplateName || '', config.districtLanguage || 'en');
            },
            deps: {
              now: resolved.now,
              readEvent: async (id, date) => {
                const ev = await readEvent(db, id, date);
                const saved = (await db.collection(DRAFTS).doc(docId(date, id)).get()).data();
                return { ...ev, description: saved?.description || ev.description || '' };
              },
              getImages: async ev => {
                const imgs = await monthImages(db, ev.date.slice(0, 7), false, resolved);
                const slots = imgs.byDate[ev.date] || {};
                if (!slots.bmsH || !slots.bmsV) throw new ApiError('district_artwork_missing');
                const drive = resolved.drive();
                const [h, v] = await Promise.all([resolved.download(drive, slots.bmsH.fileId), resolved.download(drive, slots.bmsV.fileId)]);
                const browser = require('./browser');
                const runtime = await browser.launch({ proxyUrl: resolved.creds().proxyUrl, sessionTag: browser.sessionTag('district') });
                try { return {
                  horizontal: await require('./district-prepare').image(runtime.context, h, 1920, 1080),
                  vertical: await require('./district-prepare').image(runtime.context, v, 1080, 1350),
                }; } finally { await runtime.browser.close(); }
              },
            },
          }) };
        } catch (error) {
          // Never log provider sessions, cookie jars, OTPs or raw responses.
          const message = String(error.message || '');
          const safe = message.length < 180 && !/[{}<>]|https?:|token|secret|cookie/i.test(message)
            ? message : 'District request failed. Refresh status before retrying.';
          res.status(400).json({ ok: false, error: 'district_action_failed', message: safe }); return;
        }
      }
      else if (body.action === 'getSettings') {
        const template = await db.doc('private_event_listing/notifications').get();
        const state = await db.doc('private_event_listing/monitor').get();
        out = { settings: await readSettings(db), notificationTemplate: template.exists ? template.data() : null,
          monitoring: state.exists ? { active: !!state.data().active, error: state.data().error || '' } : null };
      }
      else if (body.action === 'saveSettings') {
        const settings = validateSettings(body.settings);
        await db.doc(SETTINGS_DOC).set({ ...settings, updatedAt: resolved.now(), updatedBy: boss.uid });
        out = { settings };
      } else if (body.action === 'preview') out = await previewAction(db, body, resolved);
      else if (body.action === 'saveDriveFolder') {
        if (!metaCore.isMonthKey(body.month)) throw new ApiError('invalid_month');
        let folder;
        try { folder = metaCore.validateDriveFolderUrl(body.folderUrl); }
        catch { throw new ApiError('invalid_folder_url'); }
        // Merge only this month's map entry; never replace budgets or other months.
        await db.doc(META_SETTINGS_DOC).set({
          driveFolders: { [body.month]: folder.url },
        }, { merge: true });
        out = { folderUrl: folder.url };
      }
      else if (body.action === 'generate') out = await generateAction(db, body, resolved, boss.uid);
      else if (body.action === 'saveDraft') out = await saveDraftAction(db, body, resolved, boss.uid);
      else if (body.action === 'list') out = await listAction(db, body, resolved, boss.uid);
      else if (body.action === 'notify') out = await notifyAction(db, body, resolved);
      else if (body.action === 'bmsAuthStatus') {
        const row = await authStore(db).read();
        out = { pending: !!row.mfaToken, expired: !!row.mfaToken && row.expiresAt <= resolved.now(),
          verified: !!row.accessToken && row.tokenUntil > resolved.now(),
          alertSent: !!row.alertSent, alertReason: row.alertReason || '' };
      }
      else if (body.action === 'verifyBmsOtp') {
        if (typeof body.otp !== 'string' || !/^\d{4,8}$/.test(body.otp)) throw new ApiError('invalid_otp');
        try { out = await listing.verifyBmsOtp(body.otp, { creds: resolved.creds(), bmsAuth: authStore(db) }); }
        catch { throw new ApiError('bms_verification_failed', 400); }
      }
      else if (body.action === 'resetBmsAuth') {
        const auth = authStore(db);
        await auth.locked(async () => {
          // An explicit owner reset also recovers sessions invalidated by a
          // rotation of the existing listing credential used for encryption.
          let row;
          try { row = await auth.read(); } catch { row = {}; }
          if (row.expiresAt > resolved.now() + 14 * 60000 ||
              (row.attempts >= 5 && row.expiresAt > resolved.now())) throw new ApiError('bms_reset_cooldown', 429);
          await auth.clear();
        });
        out = { reset: true };
      }
      else if (body.action === 'checkStatus' || body.action === 'publishApprovedBms') {
        if (!metaCore.isMonthKey(body.month)) throw new ApiError('invalid_month');
        if (body.eventId || body.date) checkEventRef(body);
        const scope = { month: body.month, eventId: body.eventId, date: body.date };
        if (body.date && !body.date.startsWith(body.month + '-')) throw new ApiError('invalid_month');
        // Manual checks reconcile old/failed entries too. They do not wait for
        // the scheduler lease or create a new listing.
        const onlyBms = body.action === 'publishApprovedBms';
        const bms = await runBmsPoll({ db, manual: true, pendingOnly: onlyBms, allowPublish: onlyBms, ...scope });
        const ha = onlyBms ? null : await runHighApePoll({ db, manual: true, ...scope }).catch(() =>
          ({ checked: 0, error: 'HighApe refresh failed. Existing statuses were not changed.' }));
        const district = onlyBms ? null : await require('./district-service').reconcile({ db, ...scope }).catch(() =>
          ({ checked: 0, error: 'District refresh failed. Existing statuses were not changed.' }));
        await resolved.startMonitoring(db, body.month);
        out = { bms, highape: ha, district, completion: await notifyAction(db, { month: body.month }, resolved) };
      }
      else if (body.action === 'saveNotificationTemplate') {
        if (typeof body.name !== 'string' || !/^[a-z0-9_]{1,100}$/.test(body.name) ||
            typeof body.language !== 'string' || !/^[a-z]{2}(?:_[A-Z]{2})?$/.test(body.language)) throw new ApiError('invalid_template');
        await db.doc('private_event_listing/notifications').set(body.kind === 'bms'
          ? { bmsTemplateName: body.name, bmsLanguage: body.language }
          : { templateName: body.name, language: body.language }, { merge: true });
        out = { saved: true };
      }
      else throw new ApiError('invalid_action');
      res.json({ ok: true, ...out });
    } catch (error) {
      const safe = publicError(error);
      if (safe.code === 'service_unavailable') console.error('[eventListingAdmin] failed', error && error.message);
      res.status(safe.status).json({ ok: false, error: safe.code });
    }
  };
}

/** Every 30 min: publish approved BookMyShow events, report rejections. */
async function runBmsPoll({ db, poll = listing.pollBms, send = sendWhatsApp, now = Date.now(), manual = false, pendingOnly = false, allowPublish = true, month, eventId, date } = {}) {
  // Rejected/error rows are retried only after an owner-requested manual check.
  const ref = db.collection(RECORDS);
  const one = manual && eventId ? await ref.doc(docId(date, eventId)).get() : null;
  const snap = one ? { empty: !one.exists, docs: one.exists ? [one] : [] } :
    await (manual && month ? ref.where('date', '>=', month + '-01').where('date', '<=', month + '-31') :
      ref.where('bmsState', 'in', manual ? ['review', 'rejected', 'needs_attention', 'failed', 'needs_otp', 'expired'] : ['review'])).limit(120).get();
  if (snap.empty) return { checked: 0 };
  // Events whose night has passed stop being checked (no browser, no reads).
  const today = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  const alreadyLive = snap.docs.filter(d => d.data().platforms?.bookmyshow?.state === 'live').length;
  for (const d of snap.docs) {
    if (!manual && d.data().date && d.data().date < today) await db.collection(RECORDS).doc(d.id).set({ bmsState: 'expired' }, { merge: true });
  }
  // BookMyShow reviews 2–4 h after listing (9 AM–6 PM), else next morning ~10 AM:
  // skip anything listed under 2 h ago so no browser starts for nothing.
  const rows = snap.docs.filter(d => manual || !(d.data().date && d.data().date < today))
      .filter(d => !pendingOnly || (d.data().date >= today && d.data().platforms?.bookmyshow?.state !== 'live'))
      .filter(d => manual || !(Number(d.data().listedAt) > now - 2 * 3600000))
    .map(d => ({ key: d.id, draftId: d.data().bmsDraftId, eventCode: d.data().bmsEventCode, data: d.data() }))
    .filter(r => manual || r.draftId || r.eventCode);
  if (!rows.length) return { checked: 0, alreadyLive, live: 0, pending: 0, needsAttention: 0 };
  const results = await poll(rows, { creds: creds(), bmsAuth: authStore(db), reconcile: manual, today, allowPublish });
  const messages = [];
  for (const r of results) {
    const row = rows.find(x => x.key === r.key);
    if (!row) continue;
    const prev = (row.data.platforms && row.data.platforms.bookmyshow) || {};
    if (r.state === 'review') {
      // Still waiting. Only touch the record when what the POS shows would change:
      // resubmitted after "changes" (back to review), or a new/cleared publish error.
      const err = r.error ? 'BookMyShow would not publish yet: ' + r.error : '';
      const failures = err ? (manual ? 0 : Number(prev.checkFailures) || 0) + 1 : 0;
      const state = failures >= 3 ? 'needs_attention' : 'review';
      if (!manual && !err && row.data.bmsState === 'review' && !prev.error && !prev.checkFailures) continue;
      const next = { ...prev, state, checkFailures: failures,
        at: prev.state === state && prev.error === err && prev.at ? prev.at : new Date(now).toISOString(), checkedAt: new Date(now).toISOString(),
        status: r.status || '', note: r.reason || '', draftId: r.draftId || row.draftId || '',
        eventCode: r.eventCode || row.eventCode || '', url: r.url || prev.url || '', error: err };
      await db.collection(RECORDS).doc(r.key).set({ platforms: { bookmyshow: JSON.parse(JSON.stringify(next)) }, bmsState: state }, { merge: true });
      continue;
    }
    if (r.state === row.data.bmsState && !prev.error && (!r.url || r.url === prev.url)) continue;
    const next = { ...prev, state: r.state, status: r.status || '', note: '',
      checkedAt: new Date(now).toISOString(), at: new Date(now).toISOString() };
    if (r.url) next.url = r.url;
    if (r.eventCode) next.eventCode = r.eventCode;
    if (r.draftId) next.draftId = r.draftId;
    next.error = r.reason || ''; // a LIVE row must not keep an old error
    await db.collection(RECORDS).doc(r.key).set({
      platforms: { bookmyshow: JSON.parse(JSON.stringify(next)) }, bmsState: r.state, bmsEventCode: next.eventCode || row.eventCode || '', bmsDraftId: next.draftId || row.draftId || '',
    }, { merge: true });
    const head = `${content.prettyDate(row.data.date)} — ${row.data.title}`;
    if (r.state === 'live') messages.push(`BookMyShow approved and LIVE: ${head}${r.url ? '\n' + r.url : ''}`);
    else if (r.state === 'rejected') messages.push(`BookMyShow asked for changes: ${head}\nReason: ${r.reason}\nFix it at diy.bookmyshow.com`);
    // The authentication module already sends the deduplicated action alert.
  }
  if (messages.length) await send([...new Set(messages)].join('\n\n'));
  return { checked: rows.length, changed: messages.length, alreadyLive,
    live: results.filter(r => r.state === 'live').length,
    pending: results.filter(r => r.state === 'review' && !r.error).length,
    needsAttention: results.filter(r => r.error || !['live', 'review'].includes(r.state)).length,
    publishRequested: results.filter(r => r.publishRequested).length,
    details: results.map(r => ({ title: rows.find(x => x.key === r.key)?.data?.title || r.key,
      state: r.state, status: r.status || '', message: r.error || r.reason || '' })) };
}

/**
 * HighApe reviews new events too ("SUBMITTED" on the POS). One login + one
 * event list (no browser) per run, only while an upcoming event is waiting.
 */
// HighApe's own word for a live event is "publish" (seen in [haPoll] logs 2026-10-26).
const HA_LIVE = new Set(['publish', 'published', 'active', 'live', 'approved', 'public']);
const HA_REJECTED = new Set(['rejected', 'declined', 'disapproved']);
async function runHighApePoll({ db, client = null, send = sendWhatsApp, now = Date.now(), manual = false, month, eventId, date } = {}) {
  const today = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  const ref = db.collection(RECORDS);
  const one = manual && eventId ? await ref.doc(docId(date, eventId)).get() : null;
  const snap = one ? { docs: one.exists ? [one] : [] } :
    await (manual && month ? ref.where('date', '>=', month + '-01').where('date', '<=', month + '-31') :
      ref.where('date', '>=', today)).limit(120).get();
  const rows = snap.docs.map(d => ({ key: d.id, data: d.data() }))
    .filter(r => r.data.platforms?.highape && (manual || r.data.platforms.highape.state === 'listed') && r.data.platforms.highape.id);
  if (!rows.length) return { checked: 0 };
  const c = client || highape.makeClient();
  if (!client) { const k = creds(); await c.login(k.email, k.password); }
  const providerRows = await highape.listExisting(c);
  const byId = new Map(providerRows.map(e => [String(e.id), e]));
  const messages = [];
  let changed = 0;
  const details = [];
  for (const row of rows) {
    const prev = row.data.platforms.highape;
    const urlMatches = providerRows.filter(e => e.url && e.url === prev.url);
    const ev = byId.get(String(prev.id)) || (urlMatches.length === 1 ? urlMatches[0] : null);
    const status = String(ev && ev.status || '').toLowerCase().replace(/[\s_-]/g, '');
    console.log('[haPoll]', row.key, prev.id, status || 'not_found');
    let state = null;
    if (HA_LIVE.has(status)) state = 'live';
    else if (HA_REJECTED.has(status)) state = 'rejected';
    if (!state) {
      const message = !ev ? 'Event not returned by HighApe. Existing status is unverified.' :
        ['inreview','review','pending','submitted'].includes(status) ? 'HighApe still reports review pending.' :
        `HighApe returned an unrecognised status: ${status || 'empty'}.`;
      details.push({ title: row.data.title, state: 'unconfirmed', status, message });
      if (manual) await db.collection(RECORDS).doc(row.key).set({ platforms: { highape: {
        ...prev, status: ev ? status : prev.status || '', note: message, checkedAt: new Date(now).toISOString(),
        error: !ev || !['inreview','review','pending','submitted'].includes(status) ? message : '',
      } } }, { merge: true });
      continue;
    }
    details.push({ title: row.data.title, state, status, message: '' });
    const next = { ...prev, state, status, error: '', note: '', checkedAt: new Date(now).toISOString(), at: new Date(now).toISOString() };
    if (ev.url) next.url = ev.url;
    await db.collection(RECORDS).doc(row.key).set({ platforms: { highape: JSON.parse(JSON.stringify(next)) } }, { merge: true });
    changed++;
    if (state === 'rejected') messages.push(`HighApe asked for changes: ${content.prettyDate(row.data.date)} — ${row.data.title}\nFix it at partners.highape.com`);
  }
  if (messages.length) await send(messages.join('\n\n'));
  return { checked: rows.length, changed, live: details.filter(r => r.state === 'live').length, details };
}

const runtime = { timeoutSeconds: 540, memory: '2GB', secrets: SECRETS };

exports.eventListingAdmin = functions.region(REGION).runWith(runtime).https.onRequest(makeHandler());

exports.eventListingBmsPoll = functions.region(REGION).runWith(runtime)
  // Only while BookMyShow approves events (approvals land ~11 AM–10 PM IST).
  .pubsub.schedule('*/30 11-22 * * *').timeZone('Asia/Kolkata')
  .onRun(async () => {
    const db = admin.firestore();
    // Independent: a HighApe hiccup must not stop BookMyShow publishing, and vice versa.
    await monitor.tick({ db,
      pollBms: () => runBmsPoll({ db }),
      pollHighApe: () => runHighApePoll({ db }),
      complete: month => notifyAction(db, { month }, { now: () => Date.now(), sendCompletion }),
    });
  });

exports.__test = { makeHandler, pricesFor, readSettings, DEFAULT_BMS_PRICES, runBmsPoll, runHighApePoll, summaryText, validateSettings, cleanText, docId, publicRecord };
