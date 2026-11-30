'use strict';
// Instagram Story publishing via graph.instagram.com (Instagram Login token).
// Guarded: requires configured token, explicit approval, explicit confirm, and a
// Firestore reservation. Ambiguous failures are never retried blindly.
const crypto = require('node:crypto');
const { StudioError, active } = require('./core');
const GRAPH = 'https://graph.instagram.com/v23.0';
const TOKEN_ENV = 'INSTAGRAM_ACCESS_TOKEN';
const EXPECTED_USERNAME = 'hod_club';
const configured = () => !!process.env[TOKEN_ENV];
async function call(fetchImpl, method, url, params) {
  const token = process.env[TOKEN_ENV];
  if (!token) throw new StudioError('Instagram publishing is not configured.', 503);
  const body = new URLSearchParams(params || {});
  let r;
  try {
    r = await fetchImpl(url + (method === 'GET' ? '?' + body : ''), { method, signal: AbortSignal.timeout(45000), headers: { Authorization: 'Bearer ' + token,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, ...(method === 'POST' ? { body: body.toString() } : {}) });
  } catch { const e = new StudioError('Instagram did not answer.', 504); e.ambiguous = true; throw e; }
  const data = await r.json().catch(() => null);
  if (!r.ok || !data || data.error) {
    const e = new StudioError('Instagram rejected the request' + (data?.error?.message ? ': ' + String(data.error.message).slice(0, 160) : '.'), 502);
    e.ambiguous = r.status >= 500; throw e;
  }
  return data;
}
/** Confirms the token belongs to @hod_club before any publish is offered or attempted. */
async function account(fetchImpl = globalThis.fetch) {
  if (!configured()) return { ready: false, reason: 'Instagram publishing is not configured. Download and post manually.' };
  try {
    const me = await call(fetchImpl, 'GET', GRAPH + '/me', { fields: 'user_id,username' });
    if (String(me.username || '').toLowerCase() !== EXPECTED_USERNAME)
      return { ready: false, reason: 'Instagram credentials belong to a different account. Publishing is blocked.' };
    return { ready: true, username: me.username };
  } catch { return { ready: false, reason: 'Instagram credentials could not be verified. Publishing is blocked.' }; }
}
/** Container -> poll -> publish. Returns { containerId, mediaId }. */
async function publishStory({ mediaUrl, isVideo, fetchImpl = globalThis.fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), onContainer = async () => {} }) {
  let container;
  try { container = await call(fetchImpl, 'POST', GRAPH + '/me/media', { media_type: 'STORIES', [isVideo ? 'video_url' : 'image_url']: mediaUrl }); }
  catch(e) { e.ambiguous = false; throw e; } // No publish request has been made.
  if (!/^\d+$/.test(String(container.id || ''))) throw new StudioError('Instagram returned no container.', 502);
  await onContainer(container.id);
  for (let i = 0; i < 40; i++) {
    let st;
    try { st = await call(fetchImpl, 'GET', GRAPH + '/' + container.id, { fields: 'status_code' }); }
    catch(e) { e.ambiguous = false; throw e; } // Still before media_publish.
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new StudioError('Instagram could not process this media.', 502);
    if (i === 39) throw new StudioError('Instagram is still processing. Nothing was published; try this Story again later.', 504);
    await sleep(isVideo ? 4000 : 1500);
  }
  let out;
  try { out = await call(fetchImpl, 'POST', GRAPH + '/me/media_publish', { creation_id: container.id }); }
  catch (e) {
    // Reconcile a lost publish response without issuing a second publish.
    try {
      const status = await call(fetchImpl, 'GET', GRAPH + '/' + container.id, { fields: 'status_code' });
      if (status.status_code === 'PUBLISHED') return { containerId: container.id, mediaId: '', confirmedByContainer: true };
    } catch {}
    e.ambiguous = true; e.containerId = container.id; throw e;
  }
  if (!/^\d+$/.test(String(out.id || ''))) {
    const e = new StudioError('Instagram returned no published media ID. Check Instagram before retrying.', 502);
    e.ambiguous = true; throw e;
  }
  return { containerId: container.id, mediaId: String(out.id) };
}
/**
 * Reserve, publish, record. deps: { db, ref, signUrl(story) , fetchImpl, sleep }.
 * The reservation transaction makes concurrent/double clicks safe; a story in
 * "publishing" or "publish_unknown" is never resent automatically.
 */
async function publish(deps, input, actor) {
  const { db, ref } = deps;
  const deadline = Date.now() + 210000;
  const fetchBounded = (url, options = {}) => {
    if (Date.now() >= deadline) throw new Error('Publish request budget exceeded');
    return (deps.fetchImpl || globalThis.fetch)(url, { ...options,
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))].filter(Boolean)) });
  };
  if (!configured()) throw new StudioError('Instagram publishing is not configured. Download and post manually.', 503);
  if (input.confirm !== true) throw new StudioError('Confirm publishing first.');
  const acct = await account(fetchBounded);
  if (!acct.ready) throw new StudioError(acct.reason, 503);
  const ids = [...new Set(Array.isArray(input.ids) ? input.ids : [])];
  if (!ids.length || ids.length > 9) throw new StudioError('Choose 1-9 approved Stories.');
  const attempt = crypto.randomUUID();
  const reserved = await db.runTransaction(async tx => {
    const snap = await tx.get(ref); const b = snap.exists ? snap.data() : null;
    if (!b) throw new StudioError('Batch not found.', 404);
    active(b);
    if (b.revision !== input.revision) throw new StudioError('This batch changed. Reload before publishing.', 409);
    if (b.status !== 'ready') throw new StudioError('The batch is not ready.', 409);
    const picked = ids.map(id => b.stories.find(s => s.id === id));
    if (picked.some(s => !s || s.status !== 'approved' || !s.assetPath || s.revising)) throw new StudioError('Only approved, fully built Stories can be published.', 409);
    for (const s of picked) Object.assign(s, { status: 'publishing', publish: { attempt, by: actor, at: Date.now(), state: 'pending' } });
    b.revision++; b.updatedAt = Date.now();
    tx.set(ref, b);
    return picked.map(s => ({ ...s }));
  });
  const results = [];
  for (const s of reserved) {
    const set = async patch => db.runTransaction(async tx => {
      const b = (await tx.get(ref)).data(); const t = b.stories.find(x => x.id === s.id);
      if (!t || t.publish?.attempt !== attempt) return;
      Object.assign(t, patch(t)); b.revision++; b.updatedAt = Date.now(); tx.set(ref, b);
    });
    try {
      if (Date.now() >= deadline) throw new StudioError('Not attempted: this request reached its time limit. Publish this Story separately.');
      const url = await deps.signUrl(s);
      const r = await publishStory({ mediaUrl: url, isVideo: s.type === 'video', fetchImpl: fetchBounded, sleep: deps.sleep,
        onContainer: id => set(t => ({ publish: { ...t.publish, containerId: id } })) });
      await set(t => ({ status: 'published', publish: { ...t.publish, state: 'success', mediaId: r.mediaId, containerId: r.containerId, doneAt: Date.now() } }));
      results.push({ id: s.id, state: 'success', mediaId: r.mediaId });
    } catch (e) {
      const ambiguous = e.ambiguous === true;
      const msg = e instanceof StudioError ? e.message : 'Publishing failed.';
      await set(t => ambiguous
        ? { status: 'publish_unknown', publish: { ...t.publish, state: 'unknown', error: msg + ' Check Instagram before trying again.' } }
        : { status: 'approved', publish: { ...t.publish, state: 'error', error: msg } });
      results.push({ id: s.id, state: ambiguous ? 'unknown' : 'error', error: msg });
    }
  }
  return results;
}
/** Staff resolves an ambiguous publish after checking Instagram. */
function resolveUnknown(b, input, now = Date.now()) {
  if (b.revision !== input.revision) throw new StudioError('This batch changed. Reload first.', 409);
  const s = b.stories.find(x => x.id === input.id);
  const stalled = s?.status === 'publishing' && now - (s.publish?.at || now) > 10 * 60000;
  if (!s || (s.status !== 'publish_unknown' && !stalled)) throw new StudioError('Nothing to resolve.');
  if (input.outcome === 'posted') { s.status = 'marked_posted'; s.publish = { ...s.publish, state: 'confirmed_manually' }; }
  else if (input.outcome === 'not_posted') { s.status = 'approved'; s.publish = { ...s.publish, state: 'cleared' }; }
  else throw new StudioError('Choose posted or not posted.');
  b.revision++; b.updatedAt = now; return b;
}
async function checkOutcome(story, fetchImpl = globalThis.fetch) {
  const acct = await account(fetchImpl);
  if (!acct.ready) throw new StudioError(acct.reason, 503);
  // The container ID is persisted before this implementation ever calls media_publish.
  if (!story.publish?.containerId) return 'not_posted';
  const status = await call(fetchImpl, 'GET', GRAPH + '/' + story.publish.containerId, {fields:'status_code'});
  if (status.status_code === 'PUBLISHED') return 'posted';
  throw new StudioError('Instagram has not confirmed publication yet. Nothing was reposted. Check Instagram manually before clearing this result.', 409);
}
module.exports = { account, EXPECTED_USERNAME, publish, publishStory, resolveUnknown, checkOutcome, configured, TOKEN_ENV, GRAPH };
