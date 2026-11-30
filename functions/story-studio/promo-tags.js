'use strict';
// Labels each promo upload (crowd / venue / food / drink / poster / other) so party captions
// land on party footage, never on a plate of food. Best-effort: any failure returns null and
// the promo still renders with the simple rule "videos are crowd, photos are unknown".
const R = require('./revisions');
const TAGS = ['crowd', 'venue', 'food', 'drink', 'poster', 'other'];

/** thumbs: JPEG Buffers (small), in media order. Returns an array of TAGS or null. */
async function tag(thumbs, { fetchImpl = globalThis.fetch, timeoutMs = 25000 } = {}) {
  if (!thumbs.length || !fetchImpl) return null;
  const token = await R.vertexToken(fetchImpl).catch(() => null);
  if (!token) return null;
  const parts = [{ text: 'Nightclub promo footage. For each numbered image return ONE label: '
    + 'crowd (people dancing, partying, a DJ or artist performing), venue (club/bar/lounge interior with no crowd focus), '
    + 'food (dishes), drink (cocktails, bottles, pouring), poster (graphic/flyer with designed text), other. '
    + 'Return JSON {"labels":[...]} with exactly ' + thumbs.length + ' labels in image order.' }];
  thumbs.forEach((b, i) => parts.push({ text: 'Image ' + (i + 1) }, { inline_data: { mime_type: 'image/jpeg', data: b.toString('base64') } }));
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(`https://aiplatform.googleapis.com/v1/projects/${R.project()}/locations/global/publishers/google/models/${R.MODEL}:generateContent`, {
      method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0, maxOutputTokens: 1024, responseMimeType: 'application/json',
        responseSchema: { type: 'OBJECT', properties: { labels: { type: 'ARRAY', items: { type: 'STRING', enum: TAGS } } }, required: ['labels'] } } }) });
    if (!r.ok) return null;
    const d = await r.json();
    const text = (d?.candidates?.[0]?.content?.parts || []).filter(p => p.thought !== true && typeof p.text === 'string').map(p => p.text).join('');
    const labels = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')).labels;
    return Array.isArray(labels) && labels.length === thumbs.length && labels.every(l => TAGS.includes(l)) ? labels : null;
  } catch { return null; } finally { clearTimeout(t); }
}
/** Fallback when no AI labels: clips are usually the crowd; photos are unknown. */
const fallback = media => media.map(m => m.video ? 'crowd' : 'other');
module.exports = { tag, fallback, TAGS };
