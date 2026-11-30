'use strict';

const crypto = require('crypto');
const metadata = require('./metadata');
const ROOT = 'private_youtube/seo';
const ROWS = ROOT + '/rows';
const WRITE_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const writable = s => {
  const out = { title: '', description: '', tags: [] };
  for (const key of ['title', 'description', 'tags', 'categoryId', 'defaultLanguage', 'defaultAudioLanguage']) {
    if (s[key] !== undefined) out[key] = s[key];
  }
  return out;
};
const hash = s => crypto.createHash('sha256').update(JSON.stringify(writable(s))).digest('hex');
const identity = a => `${a.channelId}:${a.connectionId || a.connectedAt || 'legacy'}`;
const canWrite = a => (a.scopes || []).includes(WRITE_SCOPE);
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id);
function create({ db, deps, accessToken, ApiError, ownerUid = null }) {
  const fail = (code, status = 409) => { throw new ApiError(code, status); };
  async function auth() {
    const a = (await db.doc('private_youtube/auth').get()).data() || {};
    if (!a.refreshToken || !a.channelId) fail('youtube_not_connected');
    return a;
  }
  async function api(token, path, body, etag) {
    const r = await deps.fetch('https://www.googleapis.com/youtube/v3/' + path, {
      method: body ? 'PUT' : 'GET',
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(etag ? { 'If-Match': etag } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(45000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const reason = j.error?.errors?.[0]?.reason;
      const code = reason === 'quotaExceeded' || r.status === 429 ? 'youtube_quota'
        : r.status === 401 ? 'youtube_reconnect'
        : r.status === 412 ? 'source_changed'
        : reason === 'insufficientPermissions' ? 'youtube_seo_permission'
        : r.status === 404 ? 'video_not_found' : 'youtube_metadata_failed';
      const error = new ApiError(code, 502);
      error.writeRejected = !!body && r.status >= 400 && r.status < 500;
      throw error;
    }
    return j;
  }
  async function getVideo(token, id, a) {
    const j = await api(token, 'videos?part=snippet&id=' + id);
    const v = j.items?.find(v => v.id === id);
    if (!v || v.snippet?.channelId !== a.channelId) fail('video_not_found');
    return v;
  }
  async function list(body) {
    const a = await auth();
    let q = db.collection(ROWS).orderBy('videoId').limit(50);
    if (body.after) {
      if (!validId(body.after)) fail('invalid_video', 400);
      q = q.startAfter(body.after);
    }
    const snap = await q.get();
    const scan = (await db.doc(ROOT).get()).data();
    return { rows: snap.docs.map(d => d.data()).filter(r => r.identity === identity(a)),
      nextCursor: snap.docs.length === 50 ? snap.docs[49].id : '', canWrite: canWrite(a),
      scanNextPageToken: scan?.identity === identity(a) ? scan.nextPageToken : '' };
  }
  async function scan(body) {
    const a = await auth(), token = await accessToken(db, deps);
    const channels = await api(token, 'channels?part=contentDetails&mine=true');
    const channel = channels.items?.find(c => c.id === a.channelId);
    const playlist = channel?.contentDetails?.relatedPlaylists?.uploads;
    if (!playlist) fail('channel_changed');
    if (body.pageToken && (typeof body.pageToken !== 'string' || body.pageToken.length > 1000)) fail('invalid_page', 400);
    const page = await api(token, 'playlistItems?part=contentDetails&maxResults=50&playlistId=' + encodeURIComponent(playlist)
      + (body.pageToken ? '&pageToken=' + encodeURIComponent(body.pageToken) : ''));
    const ids = (page.items || []).map(v => v.contentDetails?.videoId).filter(validId);
    const videos = ids.length ? (await api(token, 'videos?part=snippet&id=' + ids.join(','))).items || [] : [];
    const rows = [];
    for (const id of ids) {
      const video = videos.find(v => v.id === id && v.snippet?.channelId === a.channelId);
      const ref = db.collection(ROWS).doc(id);
      const row = await db.runTransaction(async tx => {
        const prev = await tx.get(ref);
        const old = prev.exists ? prev.data() : null;
        // Rescans must never replace an owner draft, original, or uncertain outcome.
        if (old?.identity === identity(a)) return old;
        const generated = metadata.generate();
        const row = { videoId: id, identity: identity(a), original: video ? writable(video.snippet) : { title: '(Unavailable video)', description: '', tags: [] },
          proposed: { title: generated.title, description: generated.description, tags: generated.tags },
          missingContext: true, revision: 1, state: video ? 'pending' : 'skipped', error: video ? '' : 'video_not_found',
          scannedAt: deps.now() };
        // Keep previous connection originals in a separate immutable archive.
        if (old) tx.set(db.doc(ROOT + '/archives/' + crypto.randomUUID()), old);
        tx.set(ref, row);
        return row;
      });
      rows.push(row);
    }
    await db.doc(ROOT).set({ identity: identity(a), nextPageToken: page.nextPageToken || '', scannedAt: deps.now() });
    return { rows, nextPageToken: page.nextPageToken || '', canWrite: canWrite(a) };
  }
  async function save(body) {
    const a = await auth();
    if (!validId(body.videoId)) fail('invalid_video', 400);
    let proposed;
    try { proposed = metadata.validate(body.proposed); } catch { fail('invalid_metadata', 400); }
    const ref = db.collection(ROWS).doc(body.videoId);
    let row;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), old = snap.data();
      if (!old || old.identity !== identity(a)) fail('channel_changed');
      if (old.revision !== body.revision) fail('draft_changed');
      if (old.leaseUntil > deps.now() || old.sentAt) fail('draft_locked');
      if (old.state !== 'pending' && old.state !== 'failed' && old.state !== 'quota_limited') fail('draft_locked');
      row = { ...old, proposed, revision: old.revision + 1, state: 'pending', error: '' };
      tx.set(ref, row);
    });
    return { row };
  }
  async function apply(body) {
    if (body.approved !== true || !Array.isArray(body.items) || !body.items.length || body.items.length > 5
      || body.items.some(i => !validId(i.videoId) || !Number.isInteger(i.revision))
      || new Set(body.items.map(i => i.videoId)).size !== body.items.length) fail('invalid_batch', 400);
    const a = await auth();
    if (!canWrite(a)) fail('youtube_seo_permission');
    const token = await accessToken(db, deps), rows = [];
    for (const item of body.items) {
      const ref = db.collection(ROWS).doc(item.videoId), claim = crypto.randomUUID();
      let row;
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref); row = snap.data();
        if (!row || row.identity !== identity(a)) fail('channel_changed');
        if (row.revision !== item.revision) fail('draft_changed');
        if (['verified', 'skipped'].includes(row.state)) return;
        if (row.leaseUntil > deps.now()) fail('batch_busy');
        tx.set(ref, { lease: claim, leaseUntil: deps.now() + 10 * 60000 }, { merge: true });
      });
      if (['verified', 'skipped'].includes(row.state)) { rows.push(row); continue; }
      let patch = {};
      try {
        if (identity(await auth()) !== row.identity) fail('channel_changed');
        const current = await getVideo(token, item.videoId, a);
        const target = { ...row.original, ...metadata.validate(row.proposed) };
        if (hash(current.snippet) === hash(target)) patch = { state: 'verified', error: '', verifiedAt: deps.now() };
        else if (hash(current.snippet) !== hash(row.original)) patch = { state: 'skipped', error: 'source_changed' };
        // A previous PUT might still take effect: never resend an uncertain submission.
        else if (row.sentAt) patch = { state: 'uncertain', error: 'awaiting_verification' };
        else {
          // Persist intent before network. This remains recoverable after a process death.
          await ref.set({ state: 'applying', sentAt: deps.now(), approvedRevision: row.revision,
            approvedAt: deps.now(), approvedBy: ownerUid }, { merge: true });
          await api(token, 'videos?part=snippet', { id: item.videoId, snippet: target }, current.etag);
          const check = await getVideo(token, item.videoId, a);
          patch = hash(check.snippet) === hash(target) ? { state: 'verified', error: '', verifiedAt: deps.now() }
            : { state: 'uncertain', error: 'verification_pending' };
        }
      } catch (e) {
        const code = e.code || 'network_uncertain';
        const definitive = ['youtube_quota', 'youtube_seo_permission', 'youtube_reconnect', 'source_changed', 'video_not_found'].includes(code);
        patch = { state: code === 'youtube_quota' ? 'quota_limited'
          : ['source_changed', 'video_not_found', 'channel_changed'].includes(code) ? 'skipped'
          : definitive ? 'failed' : 'uncertain', error: code };
        // Only explicit provider rejection makes another write safe.
        if (e.writeRejected && !row.sentAt) patch.sentAt = null;
      }
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (snap.data()?.lease !== claim) fail('batch_busy');
        tx.set(ref, { ...patch, leaseUntil: 0 }, { merge: true });
      });
      rows.push((await ref.get()).data());
      if (['youtube_quota', 'youtube_reconnect', 'youtube_seo_permission'].includes(patch.error)) break;
    }
    return { rows };
  }
  return { scan, list, save, apply };
}
module.exports = { create, writable, hash, identity, canWrite, WRITE_SCOPE };
