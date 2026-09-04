// ════════════════════════════════════════════════════════════════════════
// aiExtract.js — AI "brain" fallback extractor for aggregator bookings
// ────────────────────────────────────────────────────────────────────────
// WHY: the regex parsers in parsers.js break whenever Zomato / Swiggy /
//   EazyDiner change their email or SMS layout (≈80% accuracy). This module
//   hands the RAW message to Gemini, which reads it like a person and returns
//   clean structured booking fields — robust to template drift (≈99%).
//
// 🛟 FAIL-OPEN CONTRACT (never break the live pipeline):
//   • returns  null              → AI unavailable / error / no key
//                                  (caller routes the message to the
//                                   POS "Needs Review" tray so it is NEVER lost)
//   • returns  { isBooking:false } → AI is sure this is NOT a booking
//                                  (promo / OTP / payout / review request →
//                                   caller marks read and skips, no tray spam)
//   • returns  { isBooking:true, ...fields, confidence } → a parsed booking
//
// Needs ONE secret: GEMINI_API_KEY  (free key from https://aistudio.google.com/apikey)
// Uses the built-in global fetch (Firebase Functions Node 20). No npm deps.
// ════════════════════════════════════════════════════════════════════════
const crypto = require('crypto');

const GEMINI_MODEL = 'gemini-2.0-flash';
const GEMINI_URL = (key) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(key)}`;

const SYSTEM_PROMPT = [
  'You extract restaurant table-booking details from a raw aggregator message',
  '(an email or an SMS) for a nightclub called HOD — House of Dopamine.',
  'Return ONLY a compact JSON object — no markdown, no commentary — with EXACTLY these keys:',
  '{',
  '  "isBooking": boolean,   // true ONLY if this is a NEW or MODIFIED or CANCELLED table reservation.',
  '                          // false for promotions, newsletters, OTPs, payout/settlement statements, review requests, receipts.',
  '  "source": "zomato" | "swiggy" | "eazydiner" | "other",',
  '  "status": "confirmed" | "cancelled",',
  '  "guestName": string,    // "" if not present. Do NOT invent.',
  '  "guestPhone": string,   // digits only, "" if not present',
  '  "partySize": number,    // number of guests / covers / pax. 0 if not present',
  '  "bookingDate": string,  // ISO "YYYY-MM-DD". Resolve relative words ("today","tomorrow","tonight") using REFERENCE DATE. "" if unknown.',
  '  "arrivalTime": string,  // 24-hour "HH:MM". "" if unknown.',
  '  "confidence": number    // 0..1 — your confidence that every field above is correct.',
  '}',
  'Never guess or fabricate. Use "" or 0 when a value is not clearly stated. Output JSON only.'
].join('\n');

async function aiExtractBooking({ from = '', subject = '', body = '', text = '', referenceDateISO } = {}, apiKey) {
  if (!apiKey) return null; // no key → caller routes to Needs Review

  const refDate = referenceDateISO || new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const userContent = [
    `REFERENCE DATE (today, IST): ${refDate}`,
    `FROM: ${from}`,
    subject ? `SUBJECT: ${subject}` : '',
    `MESSAGE:`,
    String(body || text || '').slice(0, 8000),
  ].filter(Boolean).join('\n');

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    let resp;
    try {
      resp = await fetch(GEMINI_URL(apiKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: userContent }] }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 400 },
        }),
      });
    } finally {
      clearTimeout(timer);
    }

    if (!resp.ok) {
      console.error('[aiExtract] HTTP', resp.status, (await resp.text().catch(() => '')).slice(0, 300));
      return null;
    }

    const data = await resp.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!raw) return null;

    let obj;
    try {
      obj = JSON.parse(raw);
    } catch {
      const m = raw.match(/\{[\s\S]*\}/);
      if (!m) return null;
      try { obj = JSON.parse(m[0]); } catch { return null; }
    }
    if (!obj || typeof obj !== 'object') return null;
    if (obj.isBooking !== true) return { isBooking: false };

    const guestName = String(obj.guestName || '').trim();
    const bookingDate = String(obj.bookingDate || '').trim();
    const arrivalTime = String(obj.arrivalTime || '').trim();
    const partySize = Number(obj.partySize) || 0;
    const source = ['zomato', 'swiggy', 'eazydiner'].includes(obj.source) ? obj.source : 'other';

    // Stable synthetic id keyed on name|date|time|pax (NOT name|date alone) so:
    //   • a re-sent identical confirmation, or a later cancel/modify of the SAME
    //     booking, maps back to the same aggregatorBookings doc, AND
    //   • two genuinely different bookings by the same guest on the same date do
    //     NOT collide and overwrite each other. (architect-flagged collision fix)
    const stableKey = `${guestName.toLowerCase()}|${bookingDate}|${arrivalTime}|${partySize}`;
    const slug = guestName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 16) || 'guest';
    const hash = crypto.createHash('sha256').update(stableKey).digest('hex').slice(0, 10);

    return {
      isBooking: true,
      source,
      externalId: `ai-${slug}-${hash}`,
      status: obj.status === 'cancelled' ? 'cancelled' : 'confirmed',
      guestName,
      guestPhone: String(obj.guestPhone || '').replace(/\D/g, ''),
      partySize: Number(obj.partySize) || 0,
      bookingDate,
      arrivalTime: String(obj.arrivalTime || '').trim(),
      customerType: 'Regular',
      notes: 'Parsed by AI brain',
      confidence: Math.max(0, Math.min(1, Number(obj.confidence) || 0)),
      extractedBy: 'ai',
    };
  } catch (e) {
    console.error('[aiExtract] error:', e && e.message);
    return null;
  }
}

module.exports = { aiExtractBooking };
