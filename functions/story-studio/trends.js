'use strict';
// Trend references via Vertex AI Gemini with the Google Search grounding tool.
// Only references backed by grounding citations (web URIs) and a stated date within
// the last 14 days are kept. Cached once per IST day. No media is downloaded:
// HOD gets one original text adaptation, never a copy of someone else's post.
const { StudioError, today } = require('./core');
const MODEL = 'gemini-3.7-flash';
const FRESH_DAYS = 14;
const project = () => process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'hod-tickets';
async function token(fetchImpl) {
  const r = await fetchImpl('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!r.ok) return null; const d = await r.json(); return d?.access_token || null;
}
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
/** Pure validation of a grounded response. */
function extract(data, date) {
  const cand = data?.candidates?.[0];
  const chunks = (cand?.groundingMetadata?.groundingChunks || []).map(c => c?.web).filter(w => w && /^https:\/\//.test(w.uri || ''));
  let parsed; try { parsed = JSON.parse(String(cand?.content?.parts?.map(p => p.text || '').join('') || '').replace(/^```(?:json)?|```$/g, '').trim()); } catch { parsed = null; }
  const min = new Date(Date.parse(date) - FRESH_DAYS * 864e5).toISOString().slice(0, 10);
  if (!parsed || !chunks.length) return null;
  const refs = (Array.isArray(parsed.references) ? parsed.references : []).slice(0, 5).map(r => ({
    title: clean(r.title, 140), observedDate: /^\d{4}-\d{2}-\d{2}$/.test(r.observedDate) ? r.observedDate : '', source: Number(r.source) }))
    .filter(r => r.title && r.observedDate >= min && r.observedDate <= date && chunks[r.source - 1])
    .map(r => ({ title: r.title, observedDate: r.observedDate, url: chunks[r.source - 1].uri, site: clean(chunks[r.source - 1].title, 80) }));
  const a = parsed.adaptation || {};
  const title = clean(a.title, 100), body = clean(a.body, 230);
  if (!refs.length || !title || !body || /https?:\/\//i.test(title + body)) return null;
  return { references: refs, adaptation: { title: title.toUpperCase(), body, format: clean(a.format, 80) } };
}
async function discover(date, { fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const t = await token(fetchImpl).catch(() => null);
  if (!t) throw new StudioError('Trend search unavailable.', 503);
  const prompt = `Today is ${date}. Use Google Search to find Instagram Story or Reel formats currently trending (observed between the last ${FRESH_DAYS} days and today) among nightlife, club or music audiences in India, ideally Bengaluru. `
    + 'Return ONLY JSON: {"references":[{"title":"short description of the format","observedDate":"YYYY-MM-DD date the source reports it","source":N}],"adaptation":{"title":"<=60 char headline","body":"<=200 char text","format":"which format it adapts"}}. '
    + 'source is the 1-based index of the search result supporting it. The adaptation must be ORIGINAL copy for HOD, a bold classy Koramangala nightclub, using only a format idea (no copied audio, footage, quotes or creators). No emojis. If nothing fresh is supported, return {"references":[]}.';
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 25000);
  try {
    const r = await fetchImpl(`https://aiplatform.googleapis.com/v1/projects/${project()}/locations/global/publishers/google/models/${MODEL}:generateContent`, {
      method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], tools: [{ googleSearch: {} }], generationConfig: { temperature: 0.4, maxOutputTokens: 900 } }) });
    if (!r.ok) throw new Error('status');
    const out = extract(await r.json(), date);
    return out ? { ...out, fetchedAt: now, date } : { references: [], fetchedAt: now, date };
  } catch (e) { if (e instanceof StudioError) throw e; throw new StudioError('Trend search did not respond.', 503); }
  finally { clearTimeout(timer); }
}
/** Daily cache in Firestore; failures cached briefly as empty so generation never blocks. */
async function forDate(db, root, date, deps = {}) {
  const ref = db.doc(root + '/trends/days/' + date);
  const snap = await ref.get();
  if (snap.exists && (snap.data().references?.length || snap.data().fetchedAt > Date.now() - 3 * 3600e3)) return snap.data();
  let result;
  try { result = await discover(date, deps); } catch (e) { result = { references: [], fetchedAt: Date.now(), date, error: e.message }; }
  await ref.set(result);
  return result;
}
/** One HOD-original Story from supported fresh evidence, or null. */
function story(trend, promoted) {
  if (!trend?.references?.length || !trend.adaptation) return null;
  return { kind: 'education', type: 'image', status: 'draft', style: 'editorial', audio: 'none', note: '',
    title: trend.adaptation.title, body: trend.adaptation.body,
    eventTitle: promoted.eventTitle, eventDate: promoted.eventDate, eventUrl: promoted.eventUrl,
    sourceLabel: 'Original HOD take on a current format (' + trend.adaptation.format + '), references checked ' + trend.date,
    sourceLinks: trend.references.map(r => r.url).slice(0, 3), trendReferences: trend.references, source: null };
}
module.exports = { discover, extract, forDate, story, FRESH_DAYS, today };
