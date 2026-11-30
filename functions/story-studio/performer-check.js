'use strict';
// Owner rule (27 Nov 2026): venue footage must never show a DJ or performer.
// Different artists play each night, so an archive clip of another DJ at the
// console misleads guests about tonight's lineup. Fail-closed: if the check
// cannot run, the clip is not used.
const R = require('./revisions');

const PROMPT = n => 'These ' + n + ' numbered frames come from one nightclub video clip. For EACH frame answer true if it shows a DJ, musician, singer, MC or other '
  + 'performer: someone at a DJ console, decks, mixer, laptop booth or instrument, someone on a stage or behind the DJ booth, '
  + 'or a performer\'s name or logo on screen. Answer false only when the frame shows just the crowd, dancing guests, drinks, lights or the venue. '
  + 'Return JSON {"performer": [...]} with exactly ' + n + ' booleans in frame order.';
const BATCH = 20;

/** frames: small JPEG Buffers. Returns one boolean per frame (true = performer seen) or null if ANY part could not be checked. */
async function frameLabels(frames, opts = {}) {
  if (!frames.length) return null;
  const parts = [];
  for (let i = 0; i < frames.length; i += BATCH) parts.push(batchLabels(frames.slice(i, i + BATCH), opts));
  const done = await Promise.all(parts); // checked in parallel
  return done.every(Boolean) ? done.flat() : null;
}
// Girls collage (owner, 30 Nov 2026): only photos whose main subject is women guests, never a DJ.
const GIRLS_PROMPT = n => 'These ' + n + ' numbered photos come from a nightclub photo library. For EACH photo answer true only when one or more women '
  + '(female guests) are clearly the main subject - posing, dancing, smiling or celebrating - AND no man is prominent (men may appear only small, blurred or in the far background) AND no DJ, DJ console, decks, stage performer or performer name is visible, '
  + 'AND the photo is not explicit, AND it is not mostly food, drinks, an empty venue, a poster or text. Answer false for men-only photos, mixed couples or groups with a man in front, groups where women are not the focus, blurred or dark photos. '
  + 'Return JSON {"ok": [...]} with exactly ' + n + ' booleans in photo order.';
/** photos: small JPEG Buffers. One boolean per photo (true = usable girls photo); null when the check could not run. Unclear answers count as false. */
async function girlsLabels(photos, opts = {}) {
  if (!photos.length) return null;
  const parts = [];
  for (let i = 0; i < photos.length; i += BATCH) {
    // One retry per batch: a single messy AI answer should not cost the day's collage.
    const one = () => batchLabels(photos.slice(i, i + BATCH), { ...opts, prompt: GIRLS_PROMPT, key: 'ok', label: 'Photo' });
    parts.push(one().then(r => r || one()));
  }
  const done = await Promise.all(parts);
  return done.every(Boolean) ? done.flat() : null;
}
// Every failure is logged with its reason so a live problem is visible in Cloud Logging.
const fail = (why) => { console.warn('performer-check: ' + why); return null; };
async function batchLabels(frames, { fetchImpl = globalThis.fetch, timeoutMs = 90000, prompt = PROMPT, key = 'performer', label = 'Frame' } = {}) {
  if (!fetchImpl) return fail('no fetch');
  const token = await R.vertexToken(fetchImpl).catch(() => null);
  if (!token) return fail('no Vertex token');
  const parts = [{ text: prompt(frames.length) }];
  frames.forEach((b, i) => parts.push({ text: label + ' ' + (i + 1) }, { inline_data: { mime_type: 'image/jpeg', data: b.toString('base64') } }));
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(`https://aiplatform.googleapis.com/v1/projects/${R.project()}/locations/global/publishers/google/models/${R.MODEL}:generateContent`, {
      method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0, maxOutputTokens: 8192, responseMimeType: 'application/json',
        responseSchema: { type: 'OBJECT', properties: { [key]: { type: 'ARRAY', items: { type: 'BOOLEAN' } } }, required: [key] } } }) });
    if (!r.ok) return fail('HTTP ' + r.status + ' ' + String(await r.text().catch(() => '')).slice(0, 200));
    const d = await r.json();
    const cand = d?.candidates?.[0];
    const text = (cand?.content?.parts || []).filter(p => p.thought !== true && typeof p.text === 'string').map(p => p.text).join('');
    const labels = key === 'performer' ? toLabels(text, frames.length) : toOk(text, frames.length, key);
    return labels || fail('unusable answer (finish ' + (cand?.finishReason || '?') + '): ' + text.slice(0, 120));
  } catch (e) { return fail(e.name === 'AbortError' ? 'timed out after ' + timeoutMs + ' ms' : String(e.message || e).slice(0, 200)); } finally { clearTimeout(t); }
}
/**
 * Model answer → one boolean per frame. A slightly short or messy answer is still usable, fail-closed:
 * any frame the model did not clearly mark false (crowd only) counts as a performer.
 * Returns null when nothing usable came back or more than a quarter of the frames are missing.
 */
function toLabels(text, n) {
  let v;
  try { v = JSON.parse(String(text).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); } catch {
    const m = /\[([^\]]*)/.exec(String(text)); if (!m) return null;
    v = m[1].split(',').map(x => x.trim()).filter(Boolean).map(x => x === 'false' ? false : x === 'true' ? true : null);
  }
  if (v && !Array.isArray(v)) v = v.performer;
  if (!Array.isArray(v) || !v.length || v.length < n * .75) return null;
  return Array.from({ length: n }, (_, i) => v[i] !== false);
}

/** Fail-closed the other way: only frames the model clearly marked true are usable. */
function toOk(text, n, key = 'ok') {
  let v;
  try { v = JSON.parse(String(text).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); } catch { return null; }
  if (v && !Array.isArray(v)) v = v[key];
  if (!Array.isArray(v) || v.length < n * .75) return null;
  return Array.from({ length: n }, (_, i) => v[i] === true);
}

/** Convenience: true if any frame shows a performer, false if none, null if unchecked. */
const showsPerformer = async (frames, opts) => { const l = await frameLabels(frames, opts); return l ? l.some(Boolean) : null; };

/**
 * Seconds of the clip that must not be shown. Each performer frame blocks the time back to the
 * previous sample and forward to the next one, so unsampled moments next to a DJ are never used.
 */
function blockedRanges(times, labels, duration) {
  const out = [];
  times.forEach((t, i) => {
    if (!labels[i]) return;
    const a = i ? times[i - 1] : 0, b = i < times.length - 1 ? times[i + 1] : duration;
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  });
  return out;
}
/** Sample times across the whole clip: about one per second, at most 60. */
function sampleTimes(duration, max = 60) {
  const step = Math.max(1, duration / max), out = [];
  for (let t = step / 2; t < duration - .05; t += step) out.push(+t.toFixed(2));
  return out;
}
module.exports = { girlsLabels, toOk, GIRLS_PROMPT, toLabels, showsPerformer, frameLabels, blockedRanges, sampleTimes, PROMPT };
