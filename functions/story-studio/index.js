'use strict';
const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');
const fs = require('node:fs');
const path = require('node:path');
const c = require('./core');
const service = require('./service');
const notifications = require('./notify');
const renderer = require('./render');
if (!admin.apps.length) admin.initializeApp();
const db = () => admin.firestore();
const bucket = () => admin.storage().bucket('hod-tickets.firebasestorage.app');
const secrets = ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET', 'META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID'];
const region = functions.region('asia-south1');
async function boss(req, database) {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Bearer ') || header.length > 12000) throw new c.StudioError('Sign in as Boss.', 403);
  let token;
  try { token = await admin.auth().verifyIdToken(header.slice(7), true); } catch { throw new c.StudioError('Secure POS login expired. Sign in as Boss.', 403); }
  if (!token.staffId || token.staffId !== token.uid || !Number.isInteger(token.authVersion)
    || !(token.boss === true || token.role === 'admin' || token.roles?.includes('admin'))) throw new c.StudioError('Boss access required.', 403);
  const staff = service.value(await database.doc('posStaff/' + token.uid).get());
  if (!staff || staff.active === false || staff.authVersion !== token.authVersion
    || !(Array.isArray(staff.roles) ? staff.roles : [staff.role]).includes('admin')) throw new c.StudioError('Boss access required.', 403);
  return token.uid;
}
function headers(req, res, publicReview = false) {
  res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Content-Type-Options', 'nosniff'); res.set('Vary', 'Origin');
  const origins = new Set(['https://pos.hodclub.in', 'https://asia-south1-hod-tickets.cloudfunctions.net']);
  if (req.headers.origin && !origins.has(req.headers.origin)) { res.status(403).json({ ok: false, error: 'Use the official HOD review or POS page.' }); return false; }
  if (req.headers.origin) res.set('Access-Control-Allow-Origin', req.headers.origin);
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', publicReview ? 'GET, POST, OPTIONS' : 'POST, OPTIONS');
  return true;
}
function failure(res, error) {
  if (!(error instanceof c.StudioError)) console.error('Story Studio operation failed', { type: error?.name });
  res.status(error instanceof c.StudioError ? error.status : 500).json({ ok: false,
    error: error instanceof c.StudioError ? error.message : 'Story Studio could not complete this request. Check setup and retry.' });
}
async function adminHandler(req, res) {
  if (!headers(req, res)) return;
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST required.' });
  try {
    const database = db(), uid = await boss(req, database), b = req.body || {};
    await service.rate(database, 'boss:' + uid, 240, 15 * 60000);
    let result;
    switch (b.action) {
      case 'status': result = await service.status(database, b.date || c.today()); break;
      case 'saveSettings': result = { settings: await service.saveSettings(database, b.settings) }; break;
      case 'scanSources': result = { sources: await service.scan(database, c.dateKey(b.date || c.today())) }; break;
      case 'uploadStart':
        // A promo can carry 15 files + an artist photo, so allow several promos (and retries) per hour.
        await service.rate(database, 'upload:' + uid, 100, 3600000, 'Upload limit reached (100 files an hour). Wait a few minutes, then press the button again; files already uploaded are kept.');
        result = await require('./uploads').begin(database, bucket(), b, uid); break;
      case 'uploadFinish': result = await require('./uploads').finish(database, bucket(), b.id, uid); break;
      case 'createUploaded': result = await require('./uploads').create(database, b.id, uid, b.ids); break;
      case 'uploadEvents': result = { events: (await require('./sources').events(database, c.dateKey(b.date || c.today()))).map(e => ({ id: e.id, title: e.title, date: e.date })) }; break;
      case 'generate': result = { batchId: await service.generate(database, b.date, b.count, uid) }; break;
      case 'batch': result = { batch: service.publicBatch(await service.readBatch(database, b.batchId)) }; break;
      case 'decide': case 'reorder': case 'markPosted':
        result = { batch: await service.review(database, b.batchId, b.action, b, uid) }; break;
      case 'requestChange': case 'restoreOriginal':
        result = { batch: await service.requestChange(database, b.batchId, b, uid, '', b.action === 'restoreOriginal') }; break;
      case 'revise': result = { batchId: await service.revise(database, b.batchId, b) }; break;
      case 'instagramAccount': result = { instagram: await require('./instagram').account() }; break;
      case 'publish': result = await service.publish(database, bucket(), b.batchId, b, uid); break;
      case 'resolvePublish': result = { batch: await service.resolvePublish(database, b.batchId, b) }; break;
      case 'share': result = await service.share(database, b.batchId); break;
      case 'revoke': await service.batchRef(database, b.batchId).update({ linkHash: '', linkExpiresAt: 0 }); result = {}; break;
      case 'media': result = await service.media(database, bucket(), b.batchId, b.id, b.download === true, b.thumbnail === true, uid, b.variant === 'nomusic' ? 'nomusic' : ''); break;
      case 'approvedHistory': result = await service.approvedHistory(database, { month: b.month, event: b.event, cursor: b.cursor, limit: b.limit }); break;
      case 'promoEvents': result = { events: await require('./promo-service').events(database) }; break;
      case 'createPromo': result = await require('./promo-service').create(database, b, uid); break;
      case 'promoChat':
        await service.rate(database, 'promo-chat:' + uid, 60, 3600000, 'Promo Bot limit reached (60 messages an hour). Wait a few minutes.');
        result = await require('./promo-bot').send(database, b, uid); break;
      case 'promoChatGet': result = { chat: await require('./promo-bot').get(database, b.chatId, uid), ai: await require('./ai-video').status(database) }; break;
      case 'promoAiStatus': result = { ai: await require('./ai-video').status(database) }; break;
      case 'promoAiCap': result = { ai: await require('./ai-video').setCap(database, b.capInr, uid) }; break;
      case 'musicList': result = { tracks: await require('./music').list(database), moods: require('./music').MOODS }; break;
      case 'musicStart': result = await require('./music').start(database, bucket(), b, uid); break;
      case 'musicFinish': result = { track: await require('./music').finish(database, bucket(), b.id, uid) }; break;
      case 'musicUpdate': result = { track: await require('./music').update(database, b) }; break;
      case 'musicDelete': result = await require('./music').remove(database, bucket(), b.id); break;
      case 'musicPlay': result = await require('./music').play(database, bucket(), b.id); break;
      case 'downloads': result = { items: await service.downloads(database) }; break;
      case 'notify': result = await notifications.notify(database, b.batchId, { manual: true, requestId: b.requestId, revision: b.revision }); break;
      default: throw new c.StudioError('Unknown Story Studio action.');
    }
    res.json({ ok: true, ...result });
  } catch (error) { failure(res, error); }
}
async function reviewHandler(req, res) {
  if (!headers(req, res, true)) return;
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method === 'GET') {
    // No token in query strings or access logs. The browser sends the fragment via a header.
    res.set('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https://storage.googleapis.com https://firebasestorage.googleapis.com data: blob:; media-src https://storage.googleapis.com https://firebasestorage.googleapis.com blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    return res.type('html').send(fs.readFileSync(path.join(__dirname, 'review.html'), 'utf8')
      .replace('__HOD_LOGO__', fs.readFileSync(path.join(__dirname, 'assets/logo-header.png')).toString('base64')));
  }
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST required.' });
  try {
    const database = db(), header = String(req.headers.authorization || '');
    await service.rate(database, 'review-ip:' + String(req.ip || 'unknown'), 400, 15 * 60000);
    if (!header.startsWith('Review ')) throw new c.StudioError('Open the full review link from WhatsApp.', 403);
    const { batch, linkHash, storyIds } = await service.resolveLink(database, header.slice(7)), b = req.body || {};
    if (b.batchId && b.batchId !== batch.id) throw new c.StudioError('This link belongs to a different batch.', 403);
    if (storyIds && !['status', 'batch'].includes(b.action)) {
      const ids = Array.isArray(b.ids) ? b.ids : b.id ? [b.id] : [];
      if (!ids.length || ids.some(id => !storyIds.includes(id)) || b.action === 'reorder')
        throw new c.StudioError('This Story is not included in your shared link.', 403);
    }
    let result;
    if (b.action === 'status' || b.action === 'batch') result = { batch: service.publicBatch(batch) };
    else if (['decide', 'reorder', 'markPosted'].includes(b.action))
      result = { batch: await service.review(database, batch.id, b.action, b, 'review-link', linkHash) };
    else if (b.action === 'requestChange' || b.action === 'restoreOriginal')
      result = { batch: await service.requestChange(database, batch.id, b, 'review-link', linkHash, b.action === 'restoreOriginal') };
    else if (b.action === 'media') result = await service.media(database, bucket(), batch.id, b.id, b.download === true, b.thumbnail === true, '', b.variant === 'nomusic' ? 'nomusic' : '');
    else throw new c.StudioError('This action requires Boss access.', 403);
    if (storyIds && result.batch) result.batch.stories = result.batch.stories.filter(st => storyIds.includes(st.id));
    res.json({ ok: true, ...result });
  } catch (error) { failure(res, error); }
}
async function generateJob(job) {
  const started = Date.now();
  const database = db(), ref = service.batchRef(database, job.batchId);
  const acquired = await database.runTransaction(async tx => {
    const b = service.value(await tx.get(ref));
    if (!b || b.generation !== job.generation || b.status !== 'queued') return false;
    tx.update(ref, { status: 'generating', leaseUntil: Date.now() + 10 * 60000 }); return true;
  });
  if (!acquired) return;
  try {
    const b = service.value(await ref.get());
    if (b.stories.length === 1 && b.stories[0].motion === 'uploaded' && !b.stories[0].conceptKey) {
      const recent = await database.collection(service.BATCHES).orderBy('createdAt', 'desc').limit(30).get();
      b.stories[0] = require('./creative-history').assignLook(b.stories[0], recent.docs.map(service.value), b.createdAt % 1000000, b.date);
      await ref.update({ stories: b.stories });
    }
    if (b.uploadInstruction && b.stories.length === 1 && !b.uploadInstructionApplied) {
      // Directions are best-effort: the Story is always rendered; anything that cannot be
      // applied becomes a visible note instead of failing the upload.
      let edit = null, note = '';
      try { edit = await require('./revisions').interpret(b.uploadInstruction, b.stories[0]); }
      catch (e) { note = 'Direction could not be read, so the standard HOD style was used' + (e instanceof c.StudioError ? ' (' + e.message + ')' : '') + '.'; }
      if (edit?.unsupported?.length) note = 'Skipped from your direction: ' + edit.unsupported.join('; ').slice(0, 300) + '.';
      const edits = edit?.edits && typeof edit.edits === 'object' ? edit.edits : {};
      if (Object.keys(edits).length) {
        b.stories[0].previous = { title: b.stories[0].title, body: b.stories[0].body };
        b.stories[0] = { ...b.stories[0], ...edits };
        // Explicit copy overrides must survive the motion renderer's rotating hooks.
        b.stories[0].customCopy = true;
      }
      const warnings = [...(b.warnings || []), ...(note ? [note] : [])];
      if (note) b.stories[0].note = note;
      await ref.update({ stories: b.stories, uploadInstructionApplied: true, warnings });
    }
    const stories = await renderer.renderBatch(b, database, bucket(), async () => {
      const current = service.value(await ref.get());
      if (current.generation !== job.generation) throw new c.StudioError('A newer generation replaced this batch.');
      await ref.update({ leaseUntil: Date.now() + 10 * 60000 });
    });
    await database.runTransaction(async tx => {
      const latest = service.value(await tx.get(ref));
      if (latest.generation !== job.generation) return;
      // Merge by id: decisions/publishes made while rendering are never overwritten.
      const built = new Map(stories.map(s => [s.id, s]));
      const merged = latest.stories.map(s => { const r = built.get(s.id); return r && (s.revising || !s.assetPath) ? { ...r, revising: false } : s; });
      if (merged.some(s => s.renderError) && !stories.some(s => s.assetPath)) throw new c.StudioError('No Story could be rendered.');
      tx.update(ref, { stories: merged, revision: latest.revision + 1, status: 'ready', leaseUntil: 0, updatedAt: Date.now(), error: '',
        generationUsage: { aiCalls: 'Vertex AI: at most one cached trend search per day plus one call per change request', images: stories.filter(s => s.type === 'image').length,
          videoSeconds: stories.filter(s => s.type === 'video').length * 12, durationMs: Date.now() - started, cloudCost: 'Metered by Firebase; no fixed-price estimate' } });
    });
    const settings = await service.getSettings(database);
    if (settings.notifyEnabled) {
      try { await notifications.notify(database, job.batchId); }
      catch (e) { await ref.update({ notificationError: e instanceof c.StudioError ? e.message : 'Notification setup failed; batch is still ready.' }); }
    }
  } catch (error) {
    if (error?.aiPending) {
      // Veo is still working: park the promo; the scheduler re-queues it (finished shots are reused).
      await database.runTransaction(async tx => {
        const latest = service.value(await tx.get(ref));
        if (latest?.generation === job.generation) tx.update(ref, { status: 'ai_waiting', leaseUntil: 0, updatedAt: Date.now(), aiWaitingSince: latest.aiWaitingSince || Date.now() });
      });
      return;
    }
    await database.runTransaction(async tx => {
      const latest = service.value(await tx.get(ref));
      if (latest?.generation === job.generation) tx.update(ref, { status: 'failed', leaseUntil: 0,
        error: error instanceof c.StudioError ? error.message : 'Generation failed. Check Drive access and renderer setup before regenerating.' });
    });
  }
}
async function daily() {
  const database = db();
  try { await require('./ai-video').resume(database); } catch (e) { console.error('AI promo resume failed', e?.message); }
  const settings = await service.getSettings(database);
  if (!settings.enabled) return;
  const now = new Date(Date.now() + 19800000), time = now.toISOString().slice(11, 16), date = c.today();
  if (time < settings.prepareAt) return;
  const id = 'daily_' + date;
  if ((await service.batchRef(database, id).get()).exists) return;
  const dailyRef = database.doc(service.ROOT + '/schedule');
  const acquired = await database.runTransaction(async tx => {
    const previous = service.value(await tx.get(dailyRef));
    if (previous?.date === date) return false;
    tx.set(dailyRef, { date, status: 'preparing', at: Date.now() }); return true;
  });
  if (!acquired) return;
  try {
    await service.scan(database, date);
    await service.generate(database, date, settings.count, 'scheduler', true);
    await database.doc(service.ROOT + '/schedule').set({ date, status: 'queued', at: Date.now() });
  } catch (e) {
    await database.doc(service.ROOT + '/schedule').set({ date, status: 'failed', at: Date.now(),
      error: e instanceof c.StudioError ? e.message : 'Daily preparation failed. Check the source configuration.' });
  }
}
// Instagram token is bound only to the admin function (the only caller of publish).
exports.storyStudioAdmin = region.runWith({ timeoutSeconds: 300, memory: '1GB', secrets: [...secrets, 'INSTAGRAM_ACCESS_TOKEN'] }).https.onRequest(adminHandler);
exports.storyStudioReview = region.runWith({ timeoutSeconds: 60, memory: '256MB' }).https.onRequest(reviewHandler);
exports.storyStudioGenerate = region.runWith({ timeoutSeconds: 540, memory: '4GB', secrets })
  .firestore.document(service.JOBS + '/{jobId}').onCreate(snap => generateJob(snap.data()));
exports.storyStudioDaily = region.runWith({ timeoutSeconds: 300, memory: '1GB', secrets })
  .pubsub.schedule('*/15 * * * *').timeZone('Asia/Kolkata').onRun(daily);
exports.__test = { adminHandler, reviewHandler, generateJob, daily, boss };
