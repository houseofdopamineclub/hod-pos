'use strict';

/**
 * metaAdsAdmin — Boss-only Meta ads planner.
 *
 * Actions: getSettings, saveSettings, preview, metaCheck. It reads published
 * events and lists (never downloads) the month's Drive folder with the Firebase
 * runtime's read-only Drive access. metaCheck makes read-only Meta Graph calls
 * with the META_ADS_TOKEN secret. publish creates ONE event's campaign in Meta
 * and switches it ON, only when the owner presses Publish (nothing automatic).
 * liveStatus / liveDelete / testDelete touch only campaigns this tool recorded,
 * never manual campaigns. saveDraft keeps per-event card edits.
 */

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const core = require('./core');
const meta = require('./meta');
const publish = require('./publish');

const REGION = 'asia-south1';
const ALLOWED_ORIGINS = new Set(['https://pos.hodclub.in']);
const SETTINGS_DOC = 'private_meta_ads/settings';
const TESTS = 'private_meta_ads_tests';
const LIVE = 'private_meta_ads_live';
const DRAFTS = 'private_meta_ads_drafts';
const VENUE_DOC = 'private_meta_ads/venue';
const DRIVE_CACHE = 'private_meta_ads_drive';
const DRIVE_CACHE_MAX_BYTES = 900 * 1024;
const DRIVE_PARALLEL = 8;
const TEST_LOCK_MS = 10 * 60 * 1000;
const QUOTAS = 'private_meta_ads_quotas';
const DAILY_LIMIT = 300;
const MAX_EVENTS = 120;
const MAX_FOLDERS = 120;
const MAX_FILES = 2500;
const MAX_DEPTH = 4;
const DRIVE_TIMEOUT_MS = 10 * 1000;
const FOLDER_MIME = 'application/vnd.google-apps.folder';

function apiError(code, status = 400) {
  return new core.PlanError(code, code, status);
}

function cors(req, res) {
  res.set('Cache-Control', 'no-store');
  res.set('Vary', 'Origin');
  const origin = req && req.headers && req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    res.status(403).json({ ok: false, error: 'forbidden_origin' });
    return false;
  }
  if (origin) res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  return true;
}

/** Same Boss check as eventDriveImportAdmin: fresh token + live roster version. */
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

async function reserveQuota(db, uid, now = Date.now()) {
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
  if (!allowed) throw apiError('rate_limited', 429);
}

async function readSettings(db) {
  const snap = await db.doc(SETTINGS_DOC).get();
  return core.mergeSettings(snap.exists ? snap.data() : null);
}

function driveClient() {
  let google;
  try { google = require('googleapis').google; } catch { throw apiError('drive_unavailable', 503); }
  const auth = new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/drive.readonly'] });
  return google.drive({ version: 'v3', auth });
}

function withTimeout(promise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(apiError('drive_timeout', 504)), DRIVE_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function driveFailure(error) {
  if (error instanceof core.PlanError) return error;
  const status = Number(error && (error.code || (error.response && error.response.status)));
  if (status === 404) return apiError('drive_file_not_found', 404);
  if (status === 401 || status === 403) return apiError('drive_access_denied', 403);
  return apiError('drive_invalid_response', 502);
}

/**
 * Bounded recursive listing. Returns metadata only: id, name, mimeType and the
 * name of the folder that directly contains the file.
 */
async function listCreativeFiles(drive, folder) {
  const out = [];
  const seen = new Set();
  const stats = { folders: 0, files: 0 };
  const headers = folder.resourceKey
    ? { 'X-Goog-Drive-Resource-Keys': `${folder.folderId}/${folder.resourceKey}` } : {};
  async function walk(id, name, depth) {
    if (seen.has(id)) return;
    seen.add(id);
    if (++stats.folders > MAX_FOLDERS) throw apiError('too_many_folders');
    let pageToken;
    let pages = 0;
    do {
      if (++pages > 20) throw apiError('too_many_files');
      let response;
      try {
        response = await withTimeout(drive.files.list({
          q: `'${id}' in parents and trashed = false`,
          fields: 'nextPageToken, files(id, name, mimeType, trashed, imageMediaMetadata(width, height))',
          pageSize: 200, pageToken, supportsAllDrives: true, includeItemsFromAllDrives: true,
        }, { headers }));
      } catch (error) { throw driveFailure(error); }
      const files = response && response.data && Array.isArray(response.data.files) ? response.data.files : null;
      if (!files) throw apiError('drive_invalid_response', 502);
      stats.files += files.length;
      if (stats.files > MAX_FILES) throw apiError('too_many_files');
      const subfolders = [];
      for (const f of files) {
        if (!f || typeof f.id !== 'string' || f.trashed === true) continue;
        if (f.mimeType === FOLDER_MIME) {
          if (depth < MAX_DEPTH) subfolders.push(f);
        } else {
          const meta = f.imageMediaMetadata || {};
          out.push({
            id: f.id, name: String(f.name || '').slice(0, 240), mimeType: String(f.mimeType || ''),
            folderName: name.slice(0, 240), width: meta.width, height: meta.height,
          });
        }
      }
      // Day folders are listed several at a time; one-by-one took about a minute for a month.
      for (let i = 0; i < subfolders.length; i += DRIVE_PARALLEL) {
        await Promise.all(subfolders.slice(i, i + DRIVE_PARALLEL).map(f => walk(f.id, String(f.name || ''), depth + 1)));
      }
      pageToken = response.data.nextPageToken;
    } while (pageToken);
  }
  await walk(folder.folderId, '', 0);
  return out;
}

function monthBounds(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${monthKey}-01`, last: `${monthKey}-${String(last).padStart(2, '0')}` };
}

async function readMonthEvents(db, monthKey) {
  const { first, last } = monthBounds(monthKey);
  const snap = await db.collection('events').where('date', '>=', first).where('date', '<=', last)
    .limit(MAX_EVENTS + 1).get();
  if (snap.size > MAX_EVENTS) throw apiError('too_many_events');
  return snap.docs.map(d => ({ ...d.data(), id: d.id }));
}

async function previewAction(db, body, deps) {
  const monthKey = body.month;
  if (!core.isMonthKey(monthKey)) throw apiError('invalid_month');
  const settings = await readSettings(db);
  const events = await readMonthEvents(db, monthKey);
  const folderUrl = settings.driveFolders[monthKey];
  let creatives = null;
  let drive = null;
  if (folderUrl) {
    const listed = await monthFiles(db, monthKey, folderUrl, body.refreshDrive === true, deps);
    creatives = core.matchCreatives(listed.files, monthKey);
    drive = { scannedAt: listed.scannedAt, fromCache: listed.fromCache };
  }
  const plan = core.buildMonthPlan({ monthKey, events, settings, creatives, nowMs: deps.now() });
  if (!body.skipDrafts) {
    const { first, last } = monthBounds(monthKey);
    const snap = await db.collection(DRAFTS).where('date', '>=', first).where('date', '<=', last).limit(200).get();
    const drafts = new Map(snap.docs.map(d => d.data()).map(d => [d.eventId + '|' + d.date, d.options]));
    for (const e of plan.events) {
      const d = drafts.get(e.eventId + '|' + e.date);
      if (d) e.draft = d;
    }
  }
  return { plan, settings, driveFolder: folderUrl || '', drive, metaConnected: false };
}

/**
 * The month's Drive file list, scanned once and then reused (also on later
 * days) until the Boss presses "Re-check Drive" or saves a different folder.
 * Only file names/ids are cached, never file contents.
 */
async function monthFiles(db, monthKey, folderUrl, refresh, deps) {
  const ref = db.collection(DRIVE_CACHE).doc(monthKey);
  if (!refresh) {
    const snap = await ref.get();
    const c = snap.exists ? snap.data() : null;
    if (c && c.folderUrl === folderUrl && Array.isArray(c.files)) {
      return { files: c.files, scannedAt: c.scannedAt || null, fromCache: true };
    }
  }
  const files = await deps.listFiles(core.validateDriveFolderUrl(folderUrl));
  const scannedAt = new Date(deps.now()).toISOString();
  if (JSON.stringify(files).length < DRIVE_CACHE_MAX_BYTES) {
    try { await ref.set({ folderUrl, files, scannedAt }); } catch { /* cache is optional */ }
  }
  return { files, scannedAt, fromCache: false };
}

function testDocId(date, eventId) {
  return `${date}_${String(eventId).replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 140);
}

/** Reels uploaded on the Meta card (POS) live in the public event-reels folder. */
async function storageDownload(path) {
  if (typeof path !== 'string' || !(/^event-reels\/[A-Za-z0-9_-]+\.(mp4|mov)$/.test(path) || require('./controls').IMAGE.test(path))) throw apiError('invalid_reel_upload');
  if (require('./controls').IMAGE.test(path)) return require('./media').imageBytes(admin, path);
  try {
    const [buf] = await admin.storage().bucket('hod-tickets.firebasestorage.app').file(path).download();
    return new Uint8Array(buf);
  } catch (_) {
    throw apiError('reel_upload_missing', 404);
  }
}

async function driveDownload(drive, fileId) {
  if (typeof fileId !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) throw apiError('drive_file_not_found', 404);
  try {
    const res = await drive.files.get({ fileId, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
    return new Uint8Array(res.data);
  } catch (error) { throw driveFailure(error); }
}

async function urlDownload(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !/(^|\.)(firebasestorage\.googleapis\.com|storage\.googleapis\.com|hodclub\.in)$/.test(u.hostname)) {
    throw new publish.PublishError('image', 'The website poster address is not allowed.');
  }
  const res = await fetch(url);
  if (!res.ok) throw new publish.PublishError('image', 'Could not download the website poster.');
  return new Uint8Array(await res.arrayBuffer());
}

/** Plans the month server-side and returns the one requested ready event. */
async function plannedEvent(db, body, deps) {
  if (!core.isIsoDate(body.date) || typeof body.eventId !== 'string' || !body.eventId || body.eventId.length > 200) {
    throw apiError('invalid_test_event');
  }
  const { plan, settings } = await previewAction(db, { month: body.date.slice(0, 7), skipDrafts: true }, deps);
  const event = plan.events.find(e => e.eventId === body.eventId && e.date === body.date);
  if (!event || event.status === 'finished') throw apiError('test_event_not_ready', 409);
  return { event, settings };
}

async function saveDraftAction(db, body, deps) {
  if (!core.isIsoDate(body.date) || typeof body.eventId !== 'string' || !body.eventId || body.eventId.length > 200) {
    throw apiError('invalid_test_event');
  }
  const options = core.validateEventOptions(body.options);
  await db.collection(DRAFTS).doc(testDocId(body.date, body.eventId))
    .set({ eventId: body.eventId, date: body.date, options, savedAt: deps.now() });
  return { options };
}

async function publishAction(db, body, deps, uid, prepared = null) {
  const planned = prepared ? null : await plannedEvent(db, body, deps);
  const now = deps.now();
  const event = prepared || core.buildPublishEvent(planned.event, body.options, planned.settings, now);
  if (!prepared) await saveDraftAction(db, body, deps);
  const groupFields = event.groupId ? { groupId: event.groupId, groupTitle: event.groupTitle,
    intro: event.intro, eventIds: event.eventIds } : {};
  const ref = db.collection(LIVE).doc(liveDocId(event.date, event.eventId));
  let existing = null;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const row = snap.exists ? snap.data() || {} : null;
    if (row && row.state === 'created') { existing = row; return; }
    if (row && row.state === 'needs_review') throw apiError('publish_requires_review', 409);
    if (row && row.state === 'creating' && row.campaignId) throw apiError('publish_requires_review', 409);
    if (row && row.state === 'creating' && now - Number(row.startedAt || 0) < TEST_LOCK_MS) throw apiError('test_in_progress', 409);
    tx.set(ref, { state: 'creating', startedAt: now, by: uid, eventId: event.eventId, date: event.date, title: event.title, ...groupFields });
  });
  if (existing) return { live: { ...existing, alreadyExisted: true } };
  try {
    const result = await deps.publishLive(event, {
      onCampaignCreated: id => ref.set({ campaignId: id }, { merge: true }),
      onAdsPrepared: ads => ref.set({ ads, ...groupFields }, { merge: true }),
    });
    const row = {
      state: 'created', status: 'ACTIVE', createdAt: now, by: uid, eventId: event.eventId, date: event.date, title: event.title,
      budget: event.budget, reelBudget: result.reelAdsetId ? event.reelBudget : 0, reelDays: result.reelAdsetId ? event.reelDays : [],
      ...(event.controlsVersion ? { budgetMode: event.budgetMode, campaignBudget: event.campaignBudget,
        totalBudget: event.totalBudget, destination: event.destination, carouselBudget: event.carouselBudget,
        carouselAdsetId: result.carouselAdsetId || null } : {}),
      start: event.start, end: event.end,
      campaignId: result.campaignId, adsetId: result.adsetId, reelAdsetId: result.reelAdsetId || null,
      ads: result.ads, warnings: result.warnings, ...groupFields,
    };
    await ref.set(row);
    return { live: row };
  } catch (error) {
    if (error.unresolvedCampaignId) await ref.set({ state: 'needs_review', campaignId: error.unresolvedCampaignId,
      eventId: event.eventId, date: event.date, title: event.title, ...groupFields });
    else await ref.delete().catch(() => {});
    if (error instanceof publish.PublishError) {
      return { live: { state: 'failed', step: error.step, error: error.message, warnings: error.cleanupWarnings || [] } };
    }
    throw error;
  }
}

function liveDocId(date, eventId) {
  return /^multi_[a-f0-9]{32}$/.test(eventId) ? eventId : testDocId(date, eventId);
}

async function groupAction(db, body, deps, uid) {
  const groups = require('./groups');
  if (body.action === 'groupList') {
    if (!core.isMonthKey(body.month)) throw apiError('invalid_month');
    const snap = await db.collection(groups.COLLECTION).where('month', '==', body.month).limit(100).get();
    const { live } = await liveListAction(db, body);
    return { groups: snap.docs.map(d => d.data()), live: live.filter(r => r.groupId) };
  }
  const group = groups.validate(body.group);
  const { plan, settings } = await previewAction(db, { month: group.month, skipDrafts: true }, deps);
  const event = groups.build(group, plan, settings, deps.now());
  if (body.action === 'groupPreview') return { preview: groups.preview(group, plan, event, deps.now()) };
  const ref = db.collection(groups.COLLECTION).doc(group.id);
  const nameRef = db.collection('private_meta_ads_group_names').doc(
    require('node:crypto').createHash('sha256').update(group.title).digest('hex'));
  await db.runTransaction(async tx => {
    const [live, name] = await Promise.all([
      tx.get(db.collection(LIVE).doc(group.id)), tx.get(nameRef),
    ]);
    if (live.exists) throw apiError('group_already_published', 409);
    if (name.exists && name.data().id !== group.id) throw apiError('group_title_taken', 409);
    tx.set(ref, group);
    tx.set(nameRef, { id: group.id });
  });
  if (body.action === 'groupSave') return { group };
  return { group, ...(await publishAction(db, body, deps, uid, event)) };
}

async function liveRecord(db, body) {
  if (!core.isIsoDate(body.date) || typeof body.eventId !== 'string') throw apiError('invalid_test_event');
  const ref = db.collection(LIVE).doc(liveDocId(body.date, body.eventId));
  const snap = await ref.get();
  const row = snap.exists ? snap.data() || {} : null;
  // Only campaigns this tool recorded can be changed; manual campaigns are unreachable.
  if (!row || row.state !== 'created' || !/^\d{5,30}$/.test(String(row.campaignId || ''))) throw apiError('test_not_found', 404);
  return { ref, row };
}

async function liveStatusAction(db, body, deps) {
  if (body.status !== 'ACTIVE' && body.status !== 'PAUSED') throw apiError('invalid_action');
  const { ref, row } = await liveRecord(db, body);
  try {
    await deps.setCampaignStatus(String(row.campaignId), body.status);
  } catch (error) {
    return { changed: false, error: String(error && error.message || 'Meta refused the change.').slice(0, 300) };
  }
  await ref.update({ status: body.status, statusAt: deps.now() });
  return { changed: true, status: body.status };
}

async function liveDeleteAction(db, body, deps) {
  const { ref, row } = await liveRecord(db, body);
  try {
    await deps.deleteCampaign(String(row.campaignId));
  } catch (error) {
    // Code 100 can also mean insufficient permissions; it is not proof of deletion.
    return { deleted: false, error: String(error && error.message || 'Meta did not confirm deletion.').slice(0, 300) };
  }
  await ref.delete();
  return { deleted: true };
}

async function liveListAction(db, body) {
  if (!core.isMonthKey(body.month)) throw apiError('invalid_month');
  const { first, last } = monthBounds(body.month);
  const read = async name => (await db.collection(name).where('date', '>=', first).where('date', '<=', last).limit(100).get())
    .docs.map(d => d.data()).filter(r => r.state === 'created');
  return { live: await read(LIVE), tests: await read(TESTS) };
}

async function testDeleteAction(db, body, deps) {
  if (!core.isIsoDate(body.date) || typeof body.eventId !== 'string') throw apiError('invalid_test_event');
  const ref = db.collection(TESTS).doc(testDocId(body.date, body.eventId));
  const snap = await ref.get();
  const row = snap.exists ? snap.data() || {} : null;
  // Only campaigns this tool recorded can be deleted; manual campaigns are unreachable.
  if (!row || row.state !== 'created' || !/^\d{5,30}$/.test(String(row.campaignId || ''))) throw apiError('test_not_found', 404);
  try {
    await deps.deleteCampaign(String(row.campaignId));
  } catch (error) {
    // Already removed in Ads Manager (Meta code 100) → just forget the record.
    if (!(error && error.metaCode === 100)) {
      return { deleted: false, error: String(error && error.message || 'Meta refused the delete.').slice(0, 300) };
    }
  }
  await ref.delete();
  return { deleted: true };
}

async function testListAction(db, body) {
  if (!core.isMonthKey(body.month)) throw apiError('invalid_month');
  const { first, last } = monthBounds(body.month);
  const snap = await db.collection(TESTS).where('date', '>=', first).where('date', '<=', last).limit(100).get();
  return { tests: snap.docs.map(d => d.data()).filter(r => r.state === 'created') };
}

function publicError(error) {
  const known = new Set([
    'invalid_action', 'invalid_settings', 'invalid_budget', 'invalid_monthly_cap', 'invalid_rule',
    'invalid_priority_days', 'invalid_reel_days', 'invalid_start_days', 'invalid_end_time',
    'invalid_min_budget', 'invalid_folder_url', 'invalid_month', 'rate_limited', 'too_many_events',
    'too_many_folders', 'too_many_files', 'drive_unavailable', 'drive_timeout', 'drive_file_not_found',
    'drive_access_denied', 'drive_invalid_response', 'invalid_test_event', 'test_event_not_ready',
    'test_in_progress', 'test_not_found', 'meta_token_missing', 'invalid_event_options', 'invalid_event_budget',
    'invalid_ad_text', 'window_over', 'invalid_reel_upload', 'publish_requires_review',
    'invalid_multi_event', 'group_already_published', 'group_title_taken',
  ]);
  const code = error && error.code;
  if (error instanceof core.PlanError && known.has(code)) {
    return { code, status: Number.isInteger(error.status) ? error.status : 400 };
  }
  return { code: 'service_unavailable', status: 503 };
}

function metaToken() {
  const token = String(process.env.META_ADS_TOKEN || '').trim();
  if (token.length < 20) throw apiError('meta_token_missing', 503);
  return token;
}

function makeHandler(deps = {}) {
  const resolved = {
    db: () => (deps.db ? deps.db() : admin.firestore()),
    isBoss: deps.isBoss || isBoss,
    listFiles: deps.listFiles || (folder => listCreativeFiles(driveClient(), folder)),
    now: deps.now || (() => Date.now()),
    uploadImage: deps.uploadImage || (body => require('./media').upload(admin, body)),
    startReel: deps.startReel || (body => require('./media').startReel(admin, body)),
    startImage: deps.startImage || (body => require('./media').startImage(admin, body)),
    metaCheck: deps.metaCheck || (() => meta.checkConnection({ token: process.env.META_ADS_TOKEN })),
    publishLive: deps.publishLive || ((event, lifecycle = {}) => {
      const drive = driveClient();
      return publish.publishEvent(event, {
        ...lifecycle,
        graph: publish.makeGraph(metaToken()),
        downloadDrive: id => driveDownload(drive, id),
        downloadStorage: storageDownload,
        storageVideo: path => require('./media').videoSource(admin, path),
        assetCache: {
          get: async key => (await admin.firestore().collection('private_meta_ads_assets').doc(key).get()).data(),
          set: async (key, value) => admin.firestore().collection('private_meta_ads_assets').doc(key).set(value),
        },
        downloadUrl: urlDownload,
        now: () => Date.now(),
        sleep: ms => new Promise(r => setTimeout(r, ms)),
        venueCache: {
          get: async () => { const d = await resolved.db().doc(VENUE_DOC).get(); return d.exists ? d.data() : null; },
          set: value => resolved.db().doc(VENUE_DOC).set({ ...value, savedAt: new Date().toISOString() }),
        },
      });
    }),
    deleteCampaign: deps.deleteCampaign || (id => publish.makeGraph(metaToken()).del(id)),
    setCampaignStatus: deps.setCampaignStatus || ((id, status) => publish.makeGraph(metaToken()).post(id, { status })),
  };
  return async function metaAdsHandler(req, res) {
    if (!cors(req, res)) return;
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }
    const db = resolved.db();
    const boss = await resolved.isBoss(req, db);
    if (!boss) { res.status(403).json({ ok: false, error: 'forbidden' }); return; }
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    try {
      await reserveQuota(db, boss.uid, resolved.now());
      if (body.action === 'getSettings') {
        res.json({ ok: true, settings: await readSettings(db), metaConnected: false });
      } else if (body.action === 'saveSettings') {
        const settings = core.validateSettings(body.settings);
        await db.doc(SETTINGS_DOC).set({
          ...settings, updatedAt: new Date(resolved.now()).toISOString(), updatedBy: boss.uid,
        });
        res.json({ ok: true, settings });
      } else if (body.action === 'preview') {
        res.json({ ok: true, ...(await previewAction(db, body, resolved)) });
      } else if (body.action === 'metaCheck') {
        res.json({ ok: true, meta: await resolved.metaCheck() });
      } else if (['groupList', 'groupSave', 'groupPreview', 'groupPublish'].includes(body.action)) {
        res.json({ ok: true, ...(await groupAction(db, body, resolved, boss.uid)) });
      } else if (body.action === 'saveDraft') {
        res.json({ ok: true, ...(await saveDraftAction(db, body, resolved)) });
      } else if (body.action === 'uploadCarouselImage') {
        res.json({ ok: true, ...(await resolved.uploadImage(body)) });
      } else if (body.action === 'startReelUpload') {
        res.json({ ok: true, ...(await resolved.startReel(body)) });
      } else if (body.action === 'startImageUpload') {
        res.json({ ok: true, ...(await resolved.startImage(body)) });
      } else if (body.action === 'publish') {
        res.json({ ok: true, ...(await publishAction(db, body, resolved, boss.uid)) });
      } else if (body.action === 'liveStatus') {
        res.json({ ok: true, ...(await liveStatusAction(db, body, resolved)) });
      } else if (body.action === 'liveDelete') {
        res.json({ ok: true, ...(await liveDeleteAction(db, body, resolved)) });
      } else if (body.action === 'liveList') {
        res.json({ ok: true, ...(await liveListAction(db, body)) });
      } else if (body.action === 'testDelete') {
        res.json({ ok: true, ...(await testDeleteAction(db, body, resolved)) });
      } else if (body.action === 'testList') {
        res.json({ ok: true, ...(await testListAction(db, body)) });
      } else {
        throw apiError('invalid_action');
      }
    } catch (error) {
      const safe = publicError(error);
      if (safe.code === 'service_unavailable') console.error('[metaAdsAdmin] failed', error && error.name);
      res.status(safe.status).json({ ok: false, error: safe.code });
    }
  };
}

exports.metaAdsAdmin = functions.region(REGION).runWith({ timeoutSeconds: 540, memory: '2GB', secrets: ['META_ADS_TOKEN'] })
  .https.onRequest(makeHandler());

exports.__test = { makeHandler, listCreativeFiles, publicError, monthBounds };
