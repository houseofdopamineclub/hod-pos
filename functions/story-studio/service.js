'use strict';
const crypto = require('node:crypto');
const c = require('./core');
const sources = require('./sources');
const ROOT = 'private_story_studio', BATCHES = ROOT + '/data/batches', JOBS = ROOT + '/data/jobs';
const REVIEW_URL = 'https://asia-south1-hod-tickets.cloudfunctions.net/storyStudioReview';
const value = s => s.exists ? s.data() : null;
const batchRef = (db, id) => {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id || '')) throw new c.StudioError('Invalid batch.');
  return db.doc(BATCHES + '/' + id);
};
async function getSettings(db) { return c.settings(value(await db.doc(ROOT + '/settings').get()) || {}); }
function publicBatch(b) {
  if (!b) return null;
  return { id: b.id, date: b.date, status: b.status, revision: b.revision, createdAt: b.createdAt, error: b.error || '',
    generationUsage: b.generationUsage || null, warnings: [...(b.warnings || []), ...(b.notificationError ? [b.notificationError] : [])],
    stories: (b.stories || []).map(({ source, ...s }) => s) };
}
async function readBatch(db, id) {
  const b = value(await batchRef(db, id).get());
  if (!b) throw new c.StudioError('Batch not found.', 404);
  // A terminated HTTP publish request must remain visible and manually resolvable,
  // never silently retried. resolveUnknown also checks this timeout on stored data.
  b.stories = b.stories.map(s => s.status === 'publishing' && Date.now() - (s.publish?.at || Date.now()) > 10 * 60000
    ? { ...s, status: 'publish_unknown', publish: { ...s.publish, error: 'Publishing stopped before confirmation. Check Instagram before retrying.' } }
    : s);
  // A crashed render does not stay indefinitely "generating" in the interface.
  if ((b.status === 'generating' && b.leaseUntil < Date.now())
    || (b.status === 'queued' && b.updatedAt < Date.now() - 15 * 60000)
    || (b.status === 'ai_waiting' && (b.aiWaitingSince || b.updatedAt) < Date.now() - 50 * 60000)) {
    return { ...b, status: 'failed', error: String(b.id).startsWith('promo_') ? 'The promo stopped before it finished. Make it again from the Promo Video maker; if it repeats, use fewer or shorter clips.' : 'Generation stopped before completion. Use Regenerate to try a new batch.' };
  }
  return b;
}
async function status(db, date) {
  c.dateKey(date);
  const [settings, history, cached] = await Promise.all([getSettings(db), db.collection(BATCHES).orderBy('createdAt', 'desc').limit(30).get(), db.doc(ROOT + '/sources').get()]);
  const batches = history.docs.map(d => d.data());
  // The date picker opens that day's daily batch; single-upload batches only when no daily batch exists.
  const sameDay = batches.filter(b => b.date === date);
  const selected = sameDay.find(b => !/^(upload|promo)_/.test(String(b.id))) || sameDay[0];
  const schedule = value(await db.doc(ROOT + '/schedule').get());
  return { settings, sources: value(cached) || { folders: [], files: [], warnings: [] }, schedule,
    batch: selected ? publicBatch(await readBatch(db, selected.id)) : null,
    history: batches.map(b => ({ id: b.id, date: b.date, status: b.status })), manualPublishing: true, instagramConfigured: require('./instagram').configured() };
}
async function scan(db, date) {
  const s = await sources.discover(db, await getSettings(db), date);
  await db.doc(ROOT + '/sources').set({ ...s, scannedAt: Date.now(), month: date.slice(0, 7) });
  return s;
}
async function saveSettings(db, raw) {
  const s = c.settings({ ...value(await db.doc(ROOT + '/settings').get()), ...raw });
  const cached = value(await db.doc(ROOT + '/sources').get());
  if (s.approvedClipIds.some(id => !cached?.files?.some(f => f.id === id && /^video\//.test(f.mimeType))))
    throw new c.StudioError('Scan sources and choose videos from the verified list.');
  await db.doc(ROOT + '/settings').set(s);
  return s;
}
async function rate(db, key, limit, period, message = 'Too many requests. Please wait before retrying.') {
  const ref = db.doc(ROOT + '/limits/entries/' + c.hash(key)), window = Math.floor(Date.now() / period);
  await db.runTransaction(async tx => {
    const old = value(await tx.get(ref)) || {};
    const count = old.window === window ? old.count : 0;
    if (count >= limit) throw new c.StudioError(message, 429);
    tx.set(ref, { window, count: count + 1 });
  });
}
async function generate(db, date, count, actor, daily = false, deps = {}) {
  c.dateKey(date);
  if (date < c.today() || date > c.today(Date.now() + 7 * 86400000)) throw new c.StudioError('Prepare a batch for today or the next seven days.');
  if (!Number.isInteger(count) || count < 5 || count > 9) throw new c.StudioError('Choose 5–9 Stories.');
  await rate(db, 'generation-date:' + c.today() + ':' + date, 6, Number.MAX_SAFE_INTEGER, 'Six batches have been requested for this event date today. Edit an existing batch, choose another event date, or return after midnight IST.');
  await rate(db, 'generation-total:' + c.today(), 24, Number.MAX_SAFE_INTEGER, 'The daily limit of 24 batches has been reached. Edit an existing batch or return after midnight IST.');
  const settings = await getSettings(db);
  const ev = await sources.events(db, date);
  // Drive is re-scanned on every generation so new promos are picked up.
  const cached = { ...await scan(db, date), scannedAt: Date.now() };
  const recent = await db.collection(BATCHES).orderBy('createdAt', 'desc').limit(40).get();
  const history = recent.docs.map(value);
  const id = daily ? 'daily_' + date : 'batch_' + crypto.randomUUID();
  const ref = batchRef(db, id);
  const uploads = await db.collection(ROOT + '/uploads/items').where('eventDate', '==', date).limit(30).get();
  const upload = uploads.docs.map(value).filter(u => u.purpose !== 'creative' && u.state === 'ready' && ev.some(e => e.id === u.eventId))
    .sort((a, b) => b.createdAt - a.createdAt)[0] || null;
  // Published menu photos feed the food Story (read-only).
  const menu = deps.menu !== undefined ? deps.menu : value(await db.doc('venueMenu/food').get().catch(() => ({ exists: false })));
  const plan = require('./lineup').build({ date, count, events: ev, files: cached.files || [], menu, history, settings, upload });
  const stories = plan.stories;
  const batch = { id, date, createdAt: Date.now(), updatedAt: Date.now(), revision: 1, generation: crypto.randomUUID(),
    status: 'queued', stories, createdBy: actor, warnings: ['Approval never publishes by itself. Publishing needs a separate confirm. Music and link stickers must be added in the Instagram app from the downloaded file.',
      'Venue footage and dated promos keep their own original sound; every other Story is silent. Only publish audio you have permission to use.',
      'Concept Stories use only published event facts (artist, theme, date). Chats, polls, calls and horoscopes are imagined and labelled as such.',
      ...(cached.warnings || []), ...plan.warnings], linkHash: '', linkExpiresAt: 0 };
  await db.runTransaction(async tx => {
    const existing = await tx.get(ref);
    if (existing.exists) return;
    tx.create(ref, batch);
    tx.create(db.doc(JOBS + '/' + batch.generation), { batchId: id, generation: batch.generation, createdAt: Date.now() });
  });
  return id;
}
async function review(db, id, action, input, actor, linkHash) {
  const ref = batchRef(db, id);
  return db.runTransaction(async tx => {
    const b = value(await tx.get(ref));
    if (!b) throw new c.StudioError('Batch not found.', 404);
    if (linkHash && (b.linkHash !== linkHash || b.linkExpiresAt < Date.now())) throw new c.StudioError('Review link expired or revoked.', 403);
    const next = c.mutate(b, action, input);
    next.lastReviewedBy = actor;
    tx.set(db.doc(ref.path + '/revisions/' + b.revision), b);
    tx.set(ref, next);
    return publicBatch(next);
  });
}
async function revise(db, id, input) {
  await rate(db, 'revision-renders:' + c.today(), 12, Number.MAX_SAFE_INTEGER);
  const ref = batchRef(db, id);
  await db.runTransaction(async tx => {
    const b = value(await tx.get(ref)); if (!b) throw new c.StudioError('Batch missing.');
    c.active(b);
    if (b.revision !== input.revision) throw new c.StudioError('Batch revision changed. Reload.', 409);
    const s = b.stories.find(s => s.id === input.id);
    if (!s || ['marked_posted', 'published', 'publishing', 'publish_unknown'].includes(s.status) || s.revising) throw new c.StudioError('Choose an unpublished Story that is not rebuilding.');
    const title = String(input.title || '').trim(), body = String(input.body || '').trim();
    if (!title || title.length > 100 || !body || body.length > 230) throw new c.StudioError('Use a headline below 100 characters and body below 230 characters.');
    tx.set(db.doc(ref.path + '/revisions/' + b.revision), structuredClone(b));
    // Concept Stories have no `style`; Firestore rejects undefined values, so snapshots omit them.
    if (!s.original) s.original = require('./revisions').snapshot(s);
    s.previous = require('./revisions').snapshot(s);
    s.title = title; s.body = body; s.status = 'draft'; delete s.assetPath;
    s.revising = true; delete s.approvedAt;
    // Review link is preserved during edits; reviewers see the Story as rebuilding.
    b.status = 'queued'; b.revision++; b.generation = crypto.randomUUID();
    b.updatedAt = Date.now();
    tx.set(ref, b);
    tx.create(db.doc(JOBS + '/' + b.generation), { batchId: id, generation: b.generation, createdAt: Date.now() });
  });
  return id;
}
async function requestChange(db, id, input, actor, linkHash, restoreOriginal = false, deps = {}) {
  const rv = require('./revisions');
  await rate(db, 'revision-requests:' + c.today(), 40, Number.MAX_SAFE_INTEGER);
  const ref = batchRef(db, id);
  let result = null;
  if (!restoreOriginal) {
    // AI call happens outside the transaction against a snapshot; the transaction
    // re-checks the revision so a concurrent change rejects this stale answer.
    const snap = await readBatch(db, id); c.active(snap);
    if (snap.revision !== input.revision) throw new c.StudioError('This batch changed. Reload before requesting changes.', 409);
    const story = snap.stories.find(x => x.id === input.id);
    if (!story) throw new c.StudioError('Choose a Story.');
    result = await rv.interpret(String(input.note || '').slice(0, 500), story, deps);
  }
  return db.runTransaction(async tx => {
    const b = value(await tx.get(ref));
    if (!b) throw new c.StudioError('Batch not found.', 404);
    if (linkHash && (b.linkHash !== linkHash || b.linkExpiresAt < Date.now())) throw new c.StudioError('Review link expired or revoked.', 403);
    c.active(b);
    tx.set(db.doc(ref.path + '/revisions/' + b.revision), structuredClone(b));
    const out = restoreOriginal ? rv.restore(b, input) : rv.applyRequest(b, input, actor, result);
    if (out.queued) tx.create(db.doc(JOBS + '/' + b.generation), { batchId: id, generation: b.generation, createdAt: Date.now() });
    tx.set(ref, b);
    return publicBatch(b);
  });
}
async function publish(db, bucket, id, input, actor, deps = {}) {
  await rate(db, 'instagram-publish:' + c.today(), 30, Number.MAX_SAFE_INTEGER);
  const ref = batchRef(db, id), ig = require('./instagram');
  const results = await ig.publish({ db, ref, fetchImpl: deps.fetchImpl, sleep: deps.sleep, signUrl: deps.signUrl || (async s => {
    if (!s.assetPath.startsWith(`story-studio/${id}/`)) throw new c.StudioError('Story media is invalid.');
    const [url] = await bucket.file(s.assetPath).getSignedUrl({ version: 'v4', action: 'read', expires: Date.now() + 60 * 60000 });
    return url;
  }) }, input, actor);
  return { results, batch: publicBatch(await readBatch(db, id)) };
}
async function resolvePublish(db, id, input) {
  const ref = batchRef(db, id);
  const checking = input.outcome === 'check';
  if (checking) {
    const before = await readBatch(db, id);
    const story = before.stories.find(s => s.id === input.id);
    if (!story || story.status !== 'publish_unknown') throw new c.StudioError('No uncertain publish to check.');
    input = {...input, outcome: await require('./instagram').checkOutcome(story)};
  }
  return db.runTransaction(async tx => {
    const b = value(await tx.get(ref)); if (!b) throw new c.StudioError('Batch not found.', 404);
    require('./instagram').resolveUnknown(b, input);
    if (checking && input.outcome === 'posted') {
      const story = b.stories.find(s => s.id === input.id);
      story.status = 'published'; story.publish.state = 'success';
      story.publish.confirmedByContainer = true;
    }
    tx.set(ref, b); return publicBatch(b);
  });
}
function newLink() {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, linkHash: c.hash(token), linkExpiresAt: Date.now() + 36 * 3600000 };
}
async function share(db, id) {
  const l = newLink(), ref = batchRef(db, id);
  await db.runTransaction(async tx => {
    const b = value(await tx.get(ref)); if (!b) throw new c.StudioError('Batch not found.', 404);
    c.active(b);
    tx.update(ref, { linkHash: l.linkHash, linkExpiresAt: l.linkExpiresAt });
    tx.set(db.doc(ROOT + '/links/tokens/' + l.linkHash), { batchId: id, expiresAt: l.linkExpiresAt });
  });
  return { url: REVIEW_URL + '#' + l.token, expiresAt: l.linkExpiresAt };
}
async function resolveLink(db, token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) throw new c.StudioError('Open the full review link from WhatsApp.', 403);
  const key = c.hash(token);
  const link = value(await db.doc(ROOT + '/links/tokens/' + key).get());
  if (!link || link.expiresAt < Date.now()) throw new c.StudioError('Review link expired or revoked.', 403);
  await rate(db, 'review:' + key, 180, 15 * 60000);
  const b = await readBatch(db, link.batchId);
  if (b.linkHash !== key || b.linkExpiresAt < Date.now()) throw new c.StudioError('Review link expired or revoked.', 403);
  if (b.date < c.today()) throw new c.StudioError('This batch has expired.', 409);
  return { batch: b, linkHash: key, storyIds: Array.isArray(link.storyIds) ? link.storyIds : null };
}
async function media(db, bucket, id, storyId, download, thumbnail = false, uid = '', variant = '') {
  const b = await readBatch(db, id), s = b.stories.find(s => s.id === storyId);
  if (!s || !s.assetPath || !s.assetPath.startsWith(`story-studio/${id}/`)) throw new c.StudioError('Story media is not ready.', 409);
  if (download) {
    // Approved Stories stay downloadable from the history tabs after their day has passed.
    if (b.status !== 'ready') throw new c.StudioError('The batch is not ready.', 409);
    if (!['approved', 'marked_posted', 'published'].includes(s.status)) throw new c.StudioError('Approve the Story before downloading.');
  }
  const noMusic = variant === 'nomusic';
  if (noMusic && !(s.silentPath && s.silentPath.startsWith(`story-studio/${id}/`))) throw new StudioErrorNoMusic();
  const base = s.kind === 'promo' ? `HOD-promo-${b.date}-${String(s.title || s.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || s.id}` : `HOD-${b.date}-${s.id}`;
  const filename = `${base}${noMusic ? '-no-music' : s.kind === 'promo' && s.promo?.sound !== 'clip' && s.silentPath ? '-with-music' : ''}.${s.type === 'video' ? 'mp4' : 'jpg'}`;
  if (download && uid) {
    try { await db.collection(DOWNLOADS).add({ batchId: id, storyId: s.id, date: b.date, filename, variant: noMusic ? 'nomusic' : '', title: String(s.title || '').slice(0, 120), kind: s.kind || '', type: s.type || '', at: Date.now(), uid }); }
    catch { /* the download itself must not fail on the log */ }
  }
  try {
    const asset = noMusic ? s.silentPath : thumbnail && !download && s.thumbnailPath ? s.thumbnailPath : s.assetPath;
    if (!asset.startsWith(`story-studio/${id}/`)) throw new c.StudioError('Invalid thumbnail.');
    const [url] = await bucket.file(asset).getSignedUrl({ version: 'v4', action: 'read', expires: Date.now() + 10 * 60000,
      ...(download ? { responseDisposition: `attachment; filename="${filename}"` } : {}) });
    return { url, filename };
  } catch { throw new c.StudioError('Media signing is not configured. Run the included signing-permission setup for the Story Studio runtime account.', 503); }
}
function StudioErrorNoMusic() { return new c.StudioError('This Story has no separate copy without music.', 409); }
const DOWNLOADS = ROOT + '/downloads/items';
const storyCard = (b, s) => ({ batchId: b.id, date: b.date, revision: b.revision, story: (({ source, ...x }) => x)(s) });
const APPROVED = ['approved', 'marked_posted', 'published', 'publish_unknown'];
/**
 * Every approved Story across all dates (newest date first), a page at a time.
 * Filters: month "YYYY-MM", event title (exact). `cursor` is the last batch id of the previous page.
 */
async function approvedHistory(db, input = {}) {
  const month = /^\d{4}-\d{2}$/.test(input.month || '') ? input.month : '';
  const event = String(input.event || '').slice(0, 200);
  const want = Math.min(60, Math.max(5, Number(input.limit) || 30));
  let q = db.collection(BATCHES);
  if (month) q = q.where('date', '>=', month + '-01').where('date', '<=', month + '-31');
  q = q.orderBy('date', 'desc');
  let cursor = null;
  if (typeof input.cursor === 'string' && /^[\w-]{1,200}$/.test(input.cursor)) {
    cursor = await batchRef(db, input.cursor).get();
    if (!cursor.exists) cursor = null;
  }
  const out = [], events = new Set();
  let last = null, done = false;
  // Filters can leave pages empty; read up to 6 pages of 40 batches per call.
  for (let page = 0; page < 6 && out.length < want && !done; page++) {
    let pq = q;
    if (last || cursor) pq = pq.startAfter(last || cursor);
    const snap = await pq.limit(40).get();
    if (snap.docs.length < 40) done = true;
    const batches = snap.docs.map(d => d.data()).sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));
    for (const d of snap.docs) last = d;
    for (const bt of batches) for (const s of bt.stories || []) {
      if (!APPROVED.includes(s.status) || !s.assetPath) continue;
      if (s.eventTitle) events.add(s.eventTitle);
      if (event && s.eventTitle !== event) continue;
      out.push(storyCard(bt, s));
    }
  }
  return { items: out, cursor: done || !last ? null : last.id, events: [...events].sort() };
}
/** Download log (newest first), for the Downloads tab and re-download. */
async function downloads(db) {
  const snap = await db.collection(DOWNLOADS).orderBy('at', 'desc').limit(150).get();
  return snap.docs.map(d => { const x = d.data(); return { id: d.id, batchId: x.batchId, storyId: x.storyId, date: x.date, filename: x.filename, title: x.title || '', kind: x.kind || '', type: x.type || '', variant: x.variant || '', at: x.at }; });
}
module.exports = { approvedHistory, downloads, DOWNLOADS, ROOT, BATCHES, JOBS, REVIEW_URL, batchRef, getSettings, publicBatch, readBatch, status, scan, saveSettings,
  rate, publish, resolvePublish, generate, review, revise, requestChange, share, resolveLink, media, newLink, value };
