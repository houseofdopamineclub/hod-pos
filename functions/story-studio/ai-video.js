'use strict';
// AI video shots for the Promo Bot (owner, Dec 2026): Google Veo on the HOD Firebase/Vertex project.
// Shot kinds: theme (text-to-video), venue (a real HOD venue photo brought to life), artist (an
// approved artist photo animated) and host (the one consistent HOD host saying a line to camera).
// Generation is a long-running Vertex operation, so every shot is a Firestore doc keyed by its
// exact inputs: a retry, a resumed job or a second version reuses the same paid result and the
// owner is never billed twice. Spend is reserved against a monthly cap BEFORE a shot starts.
const crypto = require('node:crypto');
const { StudioError } = require('./core');
const R = require('./revisions');

const ROOT = 'private_story_studio';
const SHOTS = ROOT + '/data/aiShots', SPEND = ROOT + '/data/aiSpend', HOST = ROOT + '/data/aiHost/current';
const VEO_MODEL = 'veo-3.1-fast-generate-001', IMAGE_MODEL = 'imagen-4.0-generate-001', LOCATION = 'us-central1';
const SHOT_SECS = 8;
// Estimates (Vertex list price, Nov 2026): Veo 3.1 Fast $0.10/s silent, $0.15/s with audio; Imagen $0.04/image.
const USD_INR = 88, PRICE = { silent: .10, audio: .15, image: .04 };
const DEFAULT_CAP = 3000;
const KINDS = ['theme', 'venue', 'artist', 'host'];
const DEFAULT_HOST = 'a confident, glamorous Indian woman in her late twenties, HOD nightclub host, sleek black outfit, gold hoop earrings, long dark hair, warm smile';

class AiPending extends StudioError { constructor() { super('AI shots are still being generated. The promo continues automatically.', 202); this.aiPending = true; } }

const inr = usd => Math.ceil(usd * USD_INR);
const shotCost = s => inr(SHOT_SECS * (s.kind === 'host' ? PRICE.audio : PRICE.silent));
const month = (now = Date.now()) => new Date(now + 19800000).toISOString().slice(0, 7);
const hash = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 40);

/** The exact prompt sent to Veo (house rules appended to every shot). */
function prompt(s, host = DEFAULT_HOST) {
  const base = 'Vertical 9:16 cinematic shot for a premium nightclub promo, HOD nightclub in Bengaluru, India. ';
  const rules = ' Photorealistic, moody club lighting, smooth camera motion. Adults only. No on-screen text, letters, subtitles, logos, watermarks or brand labels.';
  if (s.kind === 'host') {
    return base + 'The HOD host, ' + host + ', stands in the club with lights and a dancing crowd softly blurred behind, looks straight into the camera and says with energy: "'
      + s.line + '". Clear natural lip-sync, the voice is the only speech.' + rules;
  }
  if (s.kind === 'artist') return base + 'Bring this artist photo to life: ' + s.prompt + ' Keep the person\'s face, hair and outfit exactly as in the photo.' + rules;
  if (s.kind === 'venue') return base + 'Starting from this real photo of the HOD venue: ' + s.prompt + ' Keep the room, bar and lighting recognisable.' + rules;
  return base + s.prompt + rules;
}

async function cap(db) {
  const cfg = (await db.doc(SPEND + '/config').get()).data() || {};
  return Number.isFinite(cfg.capInr) ? cfg.capInr : DEFAULT_CAP;
}
async function status(db, now = Date.now()) {
  const m = month(now);
  const [capInr, used] = await Promise.all([cap(db), db.doc(SPEND + '/' + m).get().then(s => s.data() || {})]);
  return { month: m, spentInr: used.inr || 0, shots: used.shots || 0, capInr };
}
async function setCap(db, capInr, uid) {
  const n = Number(capInr);
  if (!Number.isInteger(n) || n < 0 || n > 200000) throw new StudioError('Choose a monthly AI limit between ₹0 and ₹2,00,000.');
  await db.doc(SPEND + '/config').set({ capInr: n, updatedAt: Date.now(), updatedBy: uid });
  return status(db);
}

const endpoint = (model, verb) => `https://${LOCATION}-aiplatform.googleapis.com/v1/projects/${R.project()}/locations/${LOCATION}/publishers/google/models/${model}:${verb}`;
async function call(fetchImpl, url, body, timeoutMs = 60000) {
  const token = await R.vertexToken(fetchImpl).catch(() => null);
  if (!token) throw new StudioError('AI video sign-in failed. Try again in a minute.', 503);
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
    if (!r.ok) {
      const msg = r.status === 403 ? 'The Story Studio runtime needs Vertex AI permission for Veo (403).'
        : r.status === 404 ? 'Veo is not enabled for the HOD project (404).' : r.status === 429 ? 'Veo is busy (quota). Try again later.' : 'AI video failed (HTTP ' + r.status + ').';
      throw new StudioError(msg, 502);
    }
    return await r.json();
  } catch (e) { if (e instanceof StudioError) throw e; throw new StudioError('AI video did not answer in time.', 503); }
  finally { clearTimeout(t); }
}

/** Starts one Veo operation. image: { data(base64), mime } as first frame (image-to-video). */
async function startVeo(s, image, host, fetchImpl) {
  const instance = { prompt: prompt(s, host) };
  if (image) instance.image = { bytesBase64Encoded: image.data, mimeType: image.mime };
  const r = await call(fetchImpl, endpoint(VEO_MODEL, 'predictLongRunning'), { instances: [instance],
    parameters: { aspectRatio: '9:16', durationSeconds: SHOT_SECS, sampleCount: 1, generateAudio: s.kind === 'host', personGeneration: 'allow_adult', resolution: '720p' } });
  if (typeof r?.name !== 'string') throw new StudioError('AI video did not start.', 502);
  return r.name;
}
/** { done:false } | { done:true, video: Buffer } | { done:true, error } */
async function pollVeo(op, fetchImpl) {
  const r = await call(fetchImpl, endpoint(VEO_MODEL, 'fetchPredictOperation'), { operationName: op });
  if (!r?.done) return { done: false };
  if (r.error) return { done: true, error: String(r.error.message || 'AI video failed.').slice(0, 200) };
  const v = r.response?.videos?.[0];
  if (!v?.bytesBase64Encoded) return { done: true, error: r.response?.raiMediaFilteredCount ? 'Google\'s safety filter blocked this shot. Reword it.' : 'AI video returned no clip.' };
  return { done: true, video: Buffer.from(v.bytesBase64Encoded, 'base64') };
}

/** Reserve spend inside a transaction; false when the monthly cap would be exceeded. */
async function reserve(db, ref, s, key, now) {
  const m = month(now), spendRef = db.doc(SPEND + '/' + m), capInr = await cap(db), price = shotCost(s);
  return db.runTransaction(async tx => {
    const cur = (await tx.get(ref)).data();
    if (cur) return 'exists';
    const used = (await tx.get(spendRef)).data() || {};
    if ((used.inr || 0) + price > capInr) return 'cap';
    tx.set(spendRef, { inr: (used.inr || 0) + price, shots: (used.shots || 0) + 1, updatedAt: now });
    tx.set(ref, { key, kind: s.kind, state: 'starting', costInr: price, month: m, createdAt: now, updatedAt: now });
    return 'reserved';
  });
}
async function refund(db, ref, reason) {
  await db.runTransaction(async tx => {
    const cur = (await tx.get(ref)).data();
    if (!cur || cur.refunded) return;
    const spendRef = db.doc(SPEND + '/' + cur.month), used = (await tx.get(spendRef)).data() || {};
    tx.set(spendRef, { inr: Math.max(0, (used.inr || 0) - cur.costInr), shots: Math.max(0, (used.shots || 0) - 1), updatedAt: Date.now() });
    tx.set(ref, { ...cur, state: 'failed', error: reason, refunded: true, updatedAt: Date.now() });
  });
}

/** The one consistent HOD host: a reference portrait generated once per description and reused. */
async function hostReference(db, bucket, description, { fetchImpl = globalThis.fetch } = {}) {
  const desc = description || DEFAULT_HOST, key = hash(IMAGE_MODEL + desc);
  const cur = (await db.doc(HOST).get()).data();
  if (cur?.key === key && cur.storagePath) { const [buf] = await bucket.file(cur.storagePath).download(); return buf; }
  const r = await call(fetchImpl, endpoint(IMAGE_MODEL, 'predict'), { instances: [{ prompt: 'Vertical portrait photo, ' + desc + ', standing in a stylish dark nightclub with warm gold lights, looking at the camera, photorealistic, no text, no logos.' }],
    parameters: { sampleCount: 1, aspectRatio: '9:16', personGeneration: 'allow_adult' } });
  const b64 = r?.predictions?.[0]?.bytesBase64Encoded;
  if (!b64) throw new StudioError('The HOD host look could not be created. Reword the host description.', 502);
  const buf = Buffer.from(b64, 'base64'), storagePath = 'story-studio-ai/host-' + key + '.png';
  await bucket.file(storagePath).save(buf, { resumable: false, metadata: { contentType: 'image/png', cacheControl: 'private,max-age=0' } });
  const m = month(), spendRef = db.doc(SPEND + '/' + m);
  await db.runTransaction(async tx => { const u = (await tx.get(spendRef)).data() || {}; tx.set(spendRef, { ...u, inr: (u.inr || 0) + inr(PRICE.image), updatedAt: Date.now() }); });
  await db.doc(HOST).set({ key, description: desc, storagePath, createdAt: Date.now() });
  return buf;
}

/**
 * Makes sure every AI shot exists. shots: [{ kind, prompt, line, imageRef }], images: imageRef -> { data, mime }.
 * Returns [{ storagePath } | { skipped: reason }] in shot order, or throws AiPending when the deadline passes.
 */
async function ensure(db, bucket, shots, { images = {}, host = DEFAULT_HOST, deadline = Date.now() + 200000, fetchImpl = globalThis.fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now } = {}) {
  const out = new Array(shots.length).fill(null);
  const pending = [];
  for (const [k, s] of shots.entries()) {
    const key = hash([VEO_MODEL, prompt(s, host), s.imageRef || '', s.kind].join('|'));
    const ref = db.doc(SHOTS + '/' + key);
    let cur = (await ref.get()).data();
    if (cur?.state === 'failed') { out[k] = { skipped: cur.error || 'AI shot failed.' }; continue; }
    if (!cur) {
      const image = s.imageRef ? images[s.imageRef] : null;
      if (s.imageRef && !image) { out[k] = { skipped: 'The picture for this AI shot is missing.' }; continue; }
      const r = await reserve(db, ref, s, key, now());
      if (r === 'cap') { out[k] = { skipped: 'Monthly AI video limit reached.' }; continue; }
      if (r === 'reserved') {
        try { const op = await startVeo(s, image, host, fetchImpl); await ref.update({ state: 'running', op, updatedAt: now() }); }
        catch (e) { await refund(db, ref, e.message); out[k] = { skipped: e.message }; continue; }
      }
      cur = (await ref.get()).data();
    }
    if (cur.state === 'done') out[k] = { storagePath: cur.storagePath };
    else pending.push({ k, ref, key });
  }
  while (pending.length) {
    for (const p of [...pending]) {
      const cur = (await p.ref.get()).data();
      if (cur.state === 'done') { out[p.k] = { storagePath: cur.storagePath }; pending.splice(pending.indexOf(p), 1); continue; }
      if (cur.state === 'failed') { out[p.k] = { skipped: cur.error }; pending.splice(pending.indexOf(p), 1); continue; }
      if (cur.state !== 'running' || !cur.op) continue; // another worker is starting it
      let r;
      try { r = await pollVeo(cur.op, fetchImpl); } catch { continue; } // transient: poll again
      if (!r.done) continue;
      if (r.error) { await refund(db, p.ref, r.error); out[p.k] = { skipped: r.error }; pending.splice(pending.indexOf(p), 1); continue; }
      const storagePath = 'story-studio-ai/' + p.key + '.mp4';
      await bucket.file(storagePath).save(r.video, { resumable: false, metadata: { contentType: 'video/mp4', cacheControl: 'private,max-age=0' } });
      await p.ref.update({ state: 'done', storagePath, updatedAt: now() });
      out[p.k] = { storagePath }; pending.splice(pending.indexOf(p), 1);
    }
    if (!pending.length) break;
    if (now() > deadline) throw new AiPending();
    await sleep(10000);
  }
  return out;
}

/** Scheduler: re-queue promos parked while Veo was still working (new job; finished shots are reused, never re-billed). */
async function resume(db, now = Date.now()) {
  const s = require('./service');
  const snap = await db.collection(ROOT + '/data/batches').where('status', '==', 'ai_waiting').limit(5).get();
  let n = 0;
  for (const d of snap.docs) {
    const b = d.data();
    if (now - (b.updatedAt || 0) < 4 * 60000) continue;
    const generation = crypto.randomUUID();
    await db.runTransaction(async tx => {
      const cur = (await tx.get(d.ref)).data();
      if (cur?.status !== 'ai_waiting') return;
      if (now - (cur.aiWaitingSince || cur.updatedAt) > 45 * 60000) { tx.update(d.ref, { status: 'failed', error: 'AI shots took too long. Make the promo again (finished shots are reused at no extra cost).', updatedAt: now }); return; }
      tx.update(d.ref, { status: 'queued', generation, updatedAt: now, leaseUntil: 0 });
      tx.create(db.doc(s.JOBS + '/' + generation), { batchId: cur.id, generation, createdAt: now });
      n++;
    });
  }
  return n;
}

module.exports = { ensure, resume, status, setCap, hostReference, prompt, shotCost, AiPending, KINDS, SHOT_SECS, DEFAULT_CAP, DEFAULT_HOST, VEO_MODEL, SHOTS, SPEND, month };
