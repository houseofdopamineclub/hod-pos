'use strict';

/**
 * Listing copy from Gemini (same model and billing route as the WhatsApp bot:
 * Vertex AI on the Firebase bill, AI Studio key only as a fallback).
 * The owner always sees and can edit the text before anything is listed.
 */

const content = require('./content');

const MODEL = 'gemini-3.7-flash';
const PROJECT = () => process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'hod-tickets';

async function vertexToken(fetchImpl) {
  try {
    const r = await fetchImpl('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      { headers: { 'Metadata-Flavor': 'Google' } });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.access_token || null;
  } catch { return null; }
}

function prompt(event) {
  const lines = [
    'You write event listings for HOD Club (House Of Dopamine), a premium nightclub and brewery in Koramangala, Bengaluru.',
    'Facts you may use (do NOT invent any other facts, guests, prices, offers or drinks deals):',
    `- Event name on our website: ${event.title}`,
    `- Date: ${content.prettyDate(event.date)}`,
    event.dj ? `- Artist / DJ: ${event.dj}` : '- Artist: HOD resident DJs',
    event.genre ? `- Music: ${event.genre}` : '',
    event.description ? `- Our own short note: ${String(event.description).slice(0, 1200)}` : '',
    '',
    'Return ONLY JSON: {"title": string, "tagline": string}.',
    '- title: "<Theme> | <Artist> <short theme phrase> at HOD CLUB". Theme = the night\'s name or occasion in Title Case.',
    '  Max 60 characters. Examples: "Spooktober | Divss does pre-Halloween at HOD CLUB", "Coded Bestie | Christin Tom spins Monday at HOD CLUB".',
    '- tagline: ONE classy sentence (8-14 words) that matches the theme, ending with a full stop.',
    '  Example: "A night of dark glamour, live sound and good spirits."',
    'Style: refined and confident, like a luxury lifestyle magazine. No emojis, hashtags, exclamation marks, clichés or ALL CAPS words except HOD CLUB.',
    'Never mention prices, cover charges, timings, address, age, dress code or phone numbers.',
  ];
  return lines.filter(l => l !== '').join('\n');
}

const clean = s => String(s || '').replace(/\s+/g, ' ').replace(/\*/g, '').trim();

/** {title, tagline} from the model → the owner's full template text. */
function parseReply(text, event) {
  const raw = String(text || '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  let j;
  try { j = JSON.parse(raw); } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('ai_bad_reply');
    try { j = JSON.parse(m[0]); } catch { throw new Error('ai_bad_reply'); }
  }
  const title = clean(j.title).slice(0, 90);
  let tagline = clean(j.tagline).slice(0, 160);
  if (title.length < 5 || tagline.length < 15) throw new Error('ai_bad_reply');
  if (!/[.!?]$/.test(tagline)) tagline += '.';
  return { title, tagline, description: content.templateDescription({ title, tagline, dj: event && event.dj, date: event && event.date }) };
}

async function writeListing(event, { fetchImpl = fetch } = {}) {
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt(event) }] }],
    // Gemini 3 "thinks" first and those tokens count against maxOutputTokens:
    // 1200 left only ~40 tokens of JSON (MAX_TOKENS → cut-off reply). Keep
    // thinking low and leave plenty of room for the answer.
    generationConfig: { temperature: 0.8, maxOutputTokens: 8192, responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'low' } },
  };
  const attempts = [];
  const token = await vertexToken(fetchImpl);
  if (token) {
    attempts.push({
      url: `https://aiplatform.googleapis.com/v1/projects/${PROJECT()}/locations/global/publishers/google/models/${MODEL}:generateContent`,
      headers: { Authorization: 'Bearer ' + token },
    });
  }
  const key = String(process.env.GEMINI_API_KEY || '').trim();
  if (key) attempts.push({ url: `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${key}`, headers: {} });
  if (!attempts.length) throw new Error('ai_unavailable');
  let last = 'ai_unavailable';
  for (const a of attempts) {
    try {
      const r = await fetchImpl(a.url, { method: 'POST', headers: { ...a.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) { last = 'ai_http_' + r.status; continue; }
      const j = await r.json();
      const parts = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts || [];
      return parseReply(parts.filter(p => !p.thought).map(p => p.text || '').join(''), event);
    } catch (e) { last = e && e.message === 'ai_bad_reply' ? 'ai_bad_reply' : 'ai_failed'; }
  }
  throw new Error(last);
}

/** Used when AI is unavailable, so the owner still gets an editable draft. */
function fallbackListing(event) {
  const dj = clean(event.dj);
  const name = clean(event.title || 'A Night at HOD').replace(/\s*[—–|-]?\s*(?:live )?at hod(?: club)?$/i, '');
  const title = (dj && !name.toLowerCase().includes(dj.toLowerCase()) ? `${name} | ${dj} at HOD CLUB` : `${name} at HOD CLUB`).slice(0, 90);
  const tagline = 'An evening of polished energy, fine sound and good company.';
  return { title, tagline, description: content.templateDescription({ title, tagline, dj, date: event.date }) };
}

module.exports = { writeListing, fallbackListing, parseReply, prompt, MODEL };
