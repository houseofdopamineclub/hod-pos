const admin = require('firebase-admin');
const crypto = require('crypto');
const { onRequest } = require('firebase-functions/v2/https');

const REGION = 'asia-south1';
const ALLOWED_ORIGINS = new Set(['https://hodclub.in', 'https://www.hodclub.in']);
const ACTIVE_STATUSES = new Set(['booked', 'confirmed', 'pending']);
const FLOORS = {
  dance: { label: 'GROUND FLOOR', tables: {
    C1: 4, C2: 4, C3: 4, C4: 4, C5: 4, C6: 4, CSQ1: 8, CVIP1: 8, CVIP2: 8,
  } },
  dining: { label: 'FIRST FLOOR / DINING', tables: {
    FD1: 4, FD2: 4, FD3: 3, FD4: 6, FD5: 4, FD6: 6, FD7: 3, FD8: 2,
    FD9: 2, FD10: 2, FD11: 2, FD12: 4, FD14: 4, FD15: 4, FD16: 3,
    FD17: 3, FD18: 3, SMK1: 4, SMK2: 8, SMK4: 2, SMK5: 2, SMK6: 2,
    SMK7: 2, SMK8: 4,
  } },
  rooftop: { label: 'Rooftop', tables: {
    T1: 2, T2: 2, T3: 2, T4: 4, T5: 4, T6: 4, T7: 4, T8: 5, T9: 5,
    T10: 6, T11: 4, TEX1: 2, TVIP1: 6, TVIP2: 6, TVIP3: 7, TVIP4: 7,
    TVIP5: 6, TVIP6: 6, TVIP7: 2,
  } },
};
const WINDOW_MS = 60 * 60 * 1000;
const MAX_IP = 20;
const MAX_PHONE = 6;
const PUBLIC_EVENT_FIELDS = [
  'title', 'dj', 'date', 'time', 'endTime', 'venue', 'genre', 'capacity', 'price',
  'stagPrice', 'couplePrice', 'groupPrice', 'groupPerHeadPrice', 'entryOnlyPrice',
  'table4Price', 'vipPrice', 'gf4Stock', 'vvipStock', 'groundRoundWeekdayPrice',
  'groundRoundWeekendPrice', 'groundSquareWeekdayPrice', 'groundSquareWeekendPrice',
  'groundVvipWeekdayPrice', 'groundVvipWeekendPrice', 'squareStock',
  'groundTableRatesEnabled', 'groundTableRatesRedeemable', 'groundTablePayAtVenue',
  'groundTableOnlinePayment', 'sold', 'description', 'color', 'image', 'images',
  'published', 'artist', 'startTime', 'music', 'reels',
];

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}
function safeEq(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}
function walletCredentialValid(data, secret) {
  return !!data && /^[A-Za-z0-9_-]{20,100}$/.test(String(secret || ''))
    && safeEq(data.walletSecret, secret);
}
function creditedBalance(currentValue, amountValue) {
  const current = Number(currentValue);
  const amount = Number(amountValue);
  const next = current + amount;
  if (!Number.isFinite(current) || current < 0 || !Number.isFinite(amount) || amount <= 0
      || !Number.isFinite(next) || next < current) throw new Error('balance_invariant');
  return next;
}
function phoneNorm(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15 ? digits : '';
}
function dateOnly(value) {
  const s = String(value || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}
function isWeekendEventDate(iso) {
  const date = dateOnly(iso);
  if (!date) throw new Error('invalid_event_date');
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return day === 0 || day === 5 || day === 6;
}
function tableTypeFor(floor, tableId, requestedType) {
  if (floor !== 'dance' && floor !== 'ground') return '';
  const id = String(tableId || '').toUpperCase();
  const rawType = String(requestedType || '').toLowerCase();
  const requested = rawType === 'table4' ? 'round' : rawType === 'vip' ? 'vvip' : rawType;
  const physical = id === 'CSQ1' ? 'square'
    : /^CVIP[12]$/.test(id) ? 'vvip' : /^C[1-6]$/.test(id) ? 'round' : '';
  if (physical && requested && physical !== requested) throw new Error('invalid_table_type');
  if (physical) return physical;
  if (['round', 'square', 'vvip'].includes(requested)) return requested;
  throw new Error('invalid_table_type');
}
function finiteRate(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function trustedGroundTablePrice(event, tableType) {
  if (!event || typeof event !== 'object') throw new Error('invalid_event');
  if (event.groundTableRatesEnabled === false) return 0;
  const weekend = isWeekendEventDate(event.date);
  const suffix = weekend ? 'WeekendPrice' : 'WeekdayPrice';
  let value;
  if (tableType === 'round') {
    value = finiteRate(event['groundRound' + suffix]);
    if (value === null) value = weekend ? 10000 : 8000;
  } else if (tableType === 'square') {
    value = finiteRate(event['groundSquare' + suffix]);
    if (value === null) value = weekend ? 15000 : 12000;
  } else if (tableType === 'vvip') {
    value = finiteRate(event['groundVvip' + suffix]);
    if (value === null) value = weekend ? 20000 : 15000;
  } else {
    throw new Error('invalid_table_type');
  }
  if (!Number.isFinite(value) || value < 0) throw new Error('invalid_event_rate');
  return value;
}
async function trustedReservationPrice(db, reservation) {
  if (reservation.floor !== 'dance' && reservation.floor !== 'ground') {
    return { amount: 0, tableType: '', event: null };
  }
  if (!reservation.eventId) throw new Error('invalid_event');
  const snap = await db.collection('events').doc(reservation.eventId).get();
  if (!snap.exists) throw new Error('invalid_event');
  const event = snap.data() || {};
  const eventDate = dateOnly(event.date);
  if (!eventDate || eventDate !== reservation.date) throw new Error('invalid_event');
  const type = tableTypeFor(reservation.floor, reservation.tableId, reservation.tableType);
  return { amount: trustedGroundTablePrice(event, type), tableType: type, event };
}
function groundRateSnapshot(event, tableType, paymentId) {
  const rate = trustedGroundTablePrice(event, tableType);
  const online = event.groundTableOnlinePayment !== false;
  const venue = event.groundTablePayAtVenue !== false;
  if (rate > 0 && paymentId.startsWith('pay_') && !online) throw new Error('online_payment_disabled');
  if (rate > 0 && paymentId.startsWith('cash_pending_') && !venue) throw new Error('venue_payment_disabled');
  return { eventId: String(event.id || ''), eventDate: dateOnly(event.date), tableType, rate,
    stockKey: tableType === 'square' ? 'squareStock' : tableType === 'vvip' ? 'vvipStock' : 'gf4Stock',
    onlinePayment: online, payAtVenue: venue, redeemable: event.groundTableRatesRedeemable !== false };
}
function immutableReservationPayload(v) {
  return hash(JSON.stringify({ floor: v.floor, tableId: v.tableId, date: v.date, arrivalTime: v.arrivalTime,
    phone: v.phone, name: v.name, email: v.email, partySize: v.partySize, eventId: v.eventId,
    tableType: v.tableType, paymentId: v.paymentId, expectedTotal: v.expectedTotal }));
}
function publicPaymentClaim(paymentId, bookingRef, amount, eventId, purpose, state) {
  return {
    paymentId, bookingRef, coverRef: bookingRef, amount: Number(amount), eventId,
    purpose, state,
  };
}
function publicPaymentClaimMatches(claim, expected) {
  return !!claim
    && String(claim.paymentId || '') === String(expected.paymentId || '')
    && String(claim.bookingRef || '') === String(expected.bookingRef || '')
    && String(claim.coverRef || '') === String(expected.coverRef || '')
    && Number(claim.amount) === Number(expected.amount)
    && String(claim.eventId || '') === String(expected.eventId || '')
    && String(claim.purpose || '') === String(expected.purpose || '');
}
function istToday(now) {
  return new Date(now + 330 * 60000).toISOString().slice(0, 10);
}
function addDays(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function slotExpiryMs(date, arrivalMinutes) {
  const p = date.split('-').map(Number);
  return Date.UTC(p[0], p[1] - 1, p[2], Math.floor(arrivalMinutes / 60), arrivalMinutes % 60)
    - 330 * 60000 + 2 * 60 * 60000;
}
function timeMinutes(value) {
  const m = /^(\d{1,2}):([03]0)\s(AM|PM)$/.exec(String(value || '').trim().toUpperCase());
  if (!m) return -1;
  let h = Number(m[1]);
  if (h < 1 || h > 12) return -1;
  if (h === 12) h = 0;
  if (m[3] === 'PM') h += 12;
  const n = h * 60 + Number(m[2]);
  return n === 0 ? 1440 : n;
}
function hasSlotCollision(docs, arrivalMinutes) {
  return docs.some((doc) => {
    const x = typeof doc.data === 'function' ? (doc.data() || {}) : (doc || {});
    return ACTIVE_STATUSES.has(String(x.status || '').toLowerCase())
      && Math.abs(timeMinutes(x.arrivalTime) - arrivalMinutes) < 120;
  });
}
function cleanText(value, max) {
  return String(value || '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
}

const PUBLIC_MEDIA_URL_RE = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/hod-tickets\.firebasestorage\.app\/o\//;
const EVENT_REEL_PATH_RE = /^event-reels\/[A-Za-z0-9_-]+\.mp4$/;
function publicMediaUrl(value) {
  return typeof value === 'string' && value.length <= 2048 && PUBLIC_MEDIA_URL_RE.test(value);
}
function projectPublicEventMusic(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.trackId !== 'string' || typeof value.title !== 'string') return null;
  const trackId = cleanText(value.trackId, 200);
  const title = cleanText(value.title, 200);
  const url = value.url;
  const durationSec = value.durationSec;
  const startSec = value.startSec;
  const clipSeconds = value.clipSeconds;
  if (!trackId || !title || !publicMediaUrl(url)
      || !Number.isFinite(durationSec) || durationSec < 10 || durationSec > 1200
      || !Number.isFinite(startSec) || startSec < 0
      || (clipSeconds !== 10 && clipSeconds !== 15)
      || startSec + clipSeconds > durationSec) return null;
  return { trackId, title, url, durationSec, startSec, clipSeconds };
}
function projectPublicEventReels(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    if (typeof item.id !== 'string' || typeof item.title !== 'string') return false;
    const id = cleanText(item.id, 200);
    const title = cleanText(item.title, 200);
    const durationSec = item.durationSec;
    return !!id && !!title && publicMediaUrl(item.url)
      && Number.isFinite(durationSec) && durationSec > 0 && durationSec <= 120
      && typeof item.storagePath === 'string' && EVENT_REEL_PATH_RE.test(item.storagePath);
  }).slice(0, 5).map((item) => ({
    id: cleanText(item.id, 200),
    url: item.url,
    title: cleanText(item.title, 200),
    durationSec: item.durationSec,
    storagePath: item.storagePath,
  }));
}
function projectPublicEvent(id, data) {
  const source = data && typeof data === 'object' ? data : {};
  const projected = { id: cleanText(id, 100) };
  for (const key of PUBLIC_EVENT_FIELDS) {
    const value = source[key];
    if (typeof value === 'string' || typeof value === 'boolean'
        || (typeof value === 'number' && Number.isFinite(value))) {
      projected[key] = value;
    } else if (key === 'images' && Array.isArray(value)) {
      projected.images = value.filter((item) => typeof item === 'string').slice(0, 5);
    }
  }
  // Media is intentionally an additive public projection. Never spread an
  // event document: the source also contains manager/payment fields.
  if (Object.prototype.hasOwnProperty.call(source, 'music')) {
    const music = projectPublicEventMusic(source.music);
    if (source.music === null || music) projected.music = music;
  }
  if (Object.prototype.hasOwnProperty.call(source, 'reels')) {
    projected.reels = projectPublicEventReels(source.reels);
  }
  return projected;
}
function htmlEscape(value) {
  return String(value || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}
function validateReservation(body, now = Date.now()) {
  body = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const floor = String(body.floor || '');
  const tableId = String(body.tableId || '').toUpperCase();
  const date = dateOnly(body.date);
  const arrivalTime = cleanText(body.arrivalTime, 16).toUpperCase();
  const phone = phoneNorm(body.phone);
  const name = cleanText(body.name, 60);
  const email = cleanText(body.email, 120).toLowerCase();
  const partySize = Number(body.partySize);
  const idempotencyKey = String(body.idempotencyKey || '');
  const eventId = cleanText(body.eventId, 100);
  const tableType = cleanText(body.tableType, 20).toLowerCase();
  const paymentId = cleanText(body.paymentId, 100);
  const expectedTotal = Number(body.expectedTotal || 0);
  const cfg = FLOORS[floor];
  const today = istToday(now);
  const explicitTable = !!tableId;
  if (!cfg || (explicitTable && !Object.prototype.hasOwnProperty.call(cfg.tables, tableId))) throw new Error('invalid_request');
  if (!date || date < today || date > addDays(today, 30)) throw new Error('invalid_request');
  const mins = timeMinutes(arrivalTime);
  if (mins < 720 || mins > 1440 || (floor === 'dance' && mins < 1200)) throw new Error('invalid_request');
  if (!phone || name.length < 2 || !/[A-Za-z]/.test(name)) throw new Error('invalid_request');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('invalid_request');
  const maxFloorCapacity = Math.max(...Object.values(cfg.tables));
  if (!Number.isInteger(partySize) || partySize < 1
      || partySize > (explicitTable ? cfg.tables[tableId] : maxFloorCapacity)) throw new Error('invalid_request');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(idempotencyKey)) throw new Error('invalid_request');
  if (eventId && !/^[A-Za-z0-9_-]{1,100}$/.test(eventId)) throw new Error('invalid_request');
  if (tableType && !['round', 'square', 'vvip', 'table4', 'vip'].includes(tableType)) throw new Error('invalid_request');
  if (paymentId && !/^(pay_|cash_pending_)/.test(paymentId)) throw new Error('invalid_request');
  if (!Number.isFinite(expectedTotal) || expectedTotal < 0 || expectedTotal > 1000000) throw new Error('invalid_request');
  return { floor, floorLabel: cfg.label, tableId, seats: explicitTable ? cfg.tables[tableId] : 0, date,
    arrivalTime, arrivalMinutes: mins, phone, name, email, partySize, idempotencyKey,
    eventId, tableType, paymentId, expectedTotal };
}
function fittingTables(floor, partySize, tableId, tableType) {
  const tables = FLOORS[floor].tables;
  if (tableId) return [{ tableId, seats: tables[tableId] }];
  return Object.keys(tables)
    .filter((id) => {
      if (!tableType) return true;
      try { return tableTypeFor(floor, id, tableType) === tableType; } catch (_) { return false; }
    })
    .filter((id) => tables[id] >= partySize)
    .map((id) => ({ tableId: id, seats: tables[id] }))
    .sort((a, b) => a.seats - b.seats || a.tableId.localeCompare(b.tableId));
}
function clientIp(req) {
  return String((req.headers['x-forwarded-for'] || '').split(',')[0] || req.ip || 'unknown').trim().slice(0, 64);
}
function applyCors(req, res) {
  const origin = String(req.get('origin') || '');
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    res.status(403).json({ ok: false, error: 'request_rejected' });
    return false;
  }
  if (origin) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
  }
  res.set('Access-Control-Allow-Headers', 'Content-Type,X-Firebase-AppCheck');
  res.set('Access-Control-Allow-Methods', 'POST,OPTIONS');
  return true;
}
async function stagedAppCheck(req) {
  const token = String(req.get('X-Firebase-AppCheck') || '');
  if (!token) return { present: false, valid: false }; // staged: observe before enforcing
  try {
    await admin.appCheck().verifyToken(token);
    return { present: true, valid: true };
  } catch (_) {
    return { present: true, valid: false };
  }
}
async function throttle(db, req, phone) {
  const now = Date.now();
  const refs = [
    { ref: db.collection('publicReservationThrottle').doc('ip_' + hash(clientIp(req))), max: MAX_IP },
    { ref: db.collection('publicReservationThrottle').doc('ph_' + hash(phone)), max: MAX_PHONE },
  ];
  return db.runTransaction(async (tx) => {
    const snaps = await Promise.all(refs.map((x) => tx.get(x.ref)));
    const next = refs.map((x, i) => {
      const d = snaps[i].exists ? snaps[i].data() : {};
      const live = now - Number(d.firstAt || 0) <= WINDOW_MS;
      return { firstAt: live ? Number(d.firstAt) : now, count: live ? Number(d.count || 0) : 0, ref: x.ref, max: x.max };
    });
    if (next.some((x) => x.count >= x.max)) return false;
    next.forEach((x) => tx.set(x.ref, { firstAt: x.firstAt, count: x.count + 1, updatedAt: now }));
    return true;
  });
}
async function throttleIp(db, req, bucket, max) {
  const now = Date.now();
  const ref = db.collection('publicReservationThrottle').doc('ip_' + hash(clientIp(req) + '|' + bucket));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? (snap.data() || {}) : {};
    const live = now - Number(d.firstAt || 0) <= WINDOW_MS;
    const firstAt = live ? Number(d.firstAt) : now;
    const count = live ? Number(d.count || 0) : 0;
    if (count >= max) return false;
    tx.set(ref, { firstAt, count: count + 1, updatedAt: now });
    return true;
  });
}
async function throttleCredential(db, bucket, refValue, secretValue, max) {
  const now = Date.now();
  const ref = db.collection('publicReservationThrottle')
    .doc('wc_' + hash(bucket + '|' + String(refValue || '') + '|' + String(secretValue || '')));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? (snap.data() || {}) : {};
    const live = now - Number(d.firstAt || 0) <= WINDOW_MS;
    const firstAt = live ? Number(d.firstAt) : now;
    const count = live ? Number(d.count || 0) : 0;
    if (count >= max) return false;
    tx.set(ref, { firstAt, count: count + 1, updatedAt: now });
    return true;
  });
}
function handler(fn, extraOptions) {
  return onRequest(Object.assign(
    { region: REGION, cors: false, timeoutSeconds: 30, memory: '256MiB', maxInstances: 20 },
    extraOptions || {},
  ), async (req, res) => {
    if (!applyCors(req, res)) return;
    if (req.method === 'OPTIONS') return res.status(204).send('');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'request_rejected' });
    const appCheck = await stagedAppCheck(req);
    res.set('X-HOD-App-Check', appCheck.valid ? 'verified' : 'staged');
    if (appCheck.present && !appCheck.valid) return res.status(403).json({ ok: false, error: 'request_rejected' });
    try {
      return await fn(req, res, admin.firestore());
    } catch (_) {
      return res.status(400).json({ ok: false, error: 'request_failed' });
    }
  });
}
async function verifyRazorpayCharge(paymentId, expectedRupees) {
  const key = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_SECRET;
  if (!key || !secret) throw new Error('payment_verification_unavailable');
  const response = await fetch('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId), {
    headers: { Authorization: 'Basic ' + Buffer.from(key + ':' + secret).toString('base64') },
  });
  if (!response.ok) throw new Error('payment_verification_failed');
  const payment = await response.json();
  if (payment.status !== 'captured' || payment.currency !== 'INR'
      || Number(payment.amount) !== Math.round(Number(expectedRupees) * 100)) {
    throw new Error('payment_verification_failed');
  }
}
async function applyTrustedBookingPrice(db, b) {
  const eventSnap = await db.collection('events').doc(b.eventId).get();
  if (!eventSnap.exists) throw new Error('invalid_event');
  const event = eventSnap.data() || {};
  if (event.published !== true || !dateOnly(event.date)) throw new Error('invalid_event');
  const prices = {
    stag: Number(event.stagPrice || 999), couple: Number(event.couplePrice || 1499),
    female: 0, ladies: 0, group: Number(event.groupPerHeadPrice || 500),
    entryonly: Number(event.entryOnlyPrice || 599), guestlist_couple: 0,
  };
  if (!(b.entryType in prices) && b.entryType) throw new Error('invalid_request');
  let raw = b.entryType ? prices[b.entryType] * b.qty : 0;
  const bookingTableType = b.tableType ? tableTypeFor('ground', '', b.tableType) : '';
  if (bookingTableType) raw += trustedGroundTablePrice(event, bookingTableType);
  const rateSnapshot = bookingTableType ? groundRateSnapshot(Object.assign({ id: b.eventId }, event), bookingTableType, b.paymentId) : null;
  const addonPrices = { 'Valet Service': 100, 'Birthday Setup': 599, 'Anniversary Setup': 599 };
  const trustedAddons = b.addons.map((label) => cleanText(label, 40));
  if (trustedAddons.some((label) => !(label in addonPrices))) throw new Error('invalid_request');
  raw += trustedAddons.reduce((sum, label) => sum + addonPrices[label], 0);
  let discount = 0;
  let promoRef = null;
  if (b.promoCode) {
    let promoSnap = await db.collection('promoCodes').doc(b.promoCode).get();
    if (!promoSnap.exists) {
      const query = await db.collection('promoCodes').where('code', '==', b.promoCode).limit(1).get();
      promoSnap = query.empty ? null : query.docs[0];
    }
    if (!promoSnap || !promoSnap.exists) throw new Error('invalid_promo');
    const promo = promoSnap.data() || {};
    promoRef = promoSnap.ref;
    if (promo.active === false || (promo.eventId && promo.eventId !== b.eventId)
        || (promo.expiresAt && new Date(promo.expiresAt).getTime() < Date.now())) {
      throw new Error('invalid_promo');
    }
    discount = promo.type === 'pct'
      ? Math.round(raw * Number(promo.discount || 0) / 100)
      : Math.min(raw, Number(promo.discount || 0));
  }
  const expected = Math.max(0, raw - discount);
  if (Math.abs(expected - b.total) > 0.01 || b.paymentId.startsWith('demo_')) throw new Error('amount_mismatch');
  b.eventTitle = cleanText(event.title, 160);
  b.date = dateOnly(event.date);
  b.time = cleanText(event.time, 30);
  b.djName = cleanText(event.dj, 100);
  b.venue = cleanText(event.venue, 160);
  b.pricePerTicket = b.entryType ? prices[b.entryType] : 0;
  b.tablePrice = bookingTableType ? trustedGroundTablePrice(event, bookingTableType) : 0;
  b.addons = trustedAddons;
  b.addonsAmount = trustedAddons.reduce((sum, label) => sum + addonPrices[label], 0);
  b.rawTotal = raw;
  b.promoDiscount = discount;
  b.total = expected;
  b.expectedTotal = expected;
  return { promoRef, event, tableType: bookingTableType, rateSnapshot };
}

const tableAvailability = handler(async (req, res, db) => {
  const date = dateOnly((req.body || {}).date);
  const floor = String((req.body || {}).floor || '');
  const today = istToday(Date.now());
  if (!FLOORS[floor] || !date || date < today || date > addDays(today, 30)) throw new Error('invalid_request');
  if (!(await throttleIp(db, req, 'availability', 120))) {
    return res.status(429).json({ ok: false, error: 'request_failed' });
  }
  // Date-only query uses Firestore's automatic single-field index. Floor is
  // filtered server-side and the booking window bounds the result set.
  const snap = await db.collection('tableReservations').where('date', '==', date).limit(500).get();
  const occupied = [];
  snap.forEach((doc) => {
    const d = doc.data() || {};
    if (d.floor === floor && FLOORS[floor].tables[d.tableId] && ACTIVE_STATUSES.has(String(d.status || '').toLowerCase())) {
      occupied.push({ tableId: d.tableId, arrivalTime: String(d.arrivalTime || ''), status: 'occupied' });
    }
  });
  return res.json({ ok: true, occupied });
});

const publicEvents = handler(async (_req, res, db) => {
  const cutoff = addDays(istToday(Date.now()), -7);
  const snap = await db.collection('events').where('date', '>=', cutoff).orderBy('date').limit(100).get();
  const events = [];
  snap.forEach((doc) => {
    const data = doc.data() || {};
    if (data.published === true) events.push(projectPublicEvent(doc.id, data));
  });
  res.set('Cache-Control', 'public, max-age=30, s-maxage=60, stale-while-revalidate=300');
  return res.json({ ok: true, events });
});

const createTableReservation = handler(async (req, res, db) => {
  const v = validateReservation(req.body);
  const idemRef = db.collection('publicReservationIdempotency').doc(hash(v.phone + '|' + v.idempotencyKey));
  const immutableHash = immutableReservationPayload(v);
  const existingIdem = await idemRef.get();
  if (existingIdem.exists) {
    if (existingIdem.data().payloadHash !== immutableHash) return res.status(409).json({ ok: false, error: 'request_failed' });
    const replayClaimRef = v.paymentId.startsWith('pay_')
      ? db.collection('publicPaymentClaims').doc(hash(v.paymentId)) : null;
    const d = await db.runTransaction(async (tx) => {
      const [idem, claim] = await Promise.all([
        tx.get(idemRef), replayClaimRef ? tx.get(replayClaimRef) : null,
      ]);
      if (!idem.exists || idem.data().payloadHash !== immutableHash) return null;
      const data = idem.data();
      const expected = replayClaimRef
        ? publicPaymentClaim(v.paymentId, data.bookingRef, v.expectedTotal, v.eventId, 'table_reservation', 'claimed')
        : null;
      if (claim && claim.exists && !publicPaymentClaimMatches(claim.data() || {}, expected)) return null;
      return data;
    });
    if (!d) return res.status(409).json({ ok: false, error: 'request_failed' });
    return res.json({ ok: true, ref: d.bookingRef, walletSecret: d.walletSecret, tableId: d.tableId, seats: d.seats, floorLabel: v.floorLabel, replay: true });
  }
  const trusted = await trustedReservationPrice(db, v);
  const policy = trusted.tableType ? groundRateSnapshot(Object.assign({ id: v.eventId }, trusted.event), trusted.tableType, v.paymentId) : null;
  if (Math.abs(v.expectedTotal - trusted.amount) > 0.01) throw new Error('amount_mismatch');
  if (trusted.amount > 0 && !v.paymentId) throw new Error('payment_method_required');
  if (v.paymentId.startsWith('pay_')) await verifyRazorpayCharge(v.paymentId, trusted.amount);
  if (trusted.amount === 0 && v.paymentId) throw new Error('invalid_payment');
  if (!(await throttle(db, req, v.phone))) return res.status(429).json({ ok: false, error: 'request_failed' });
  const newBookingRef = 'TBL-' + crypto.randomBytes(6).toString('base64url').toUpperCase();
  const paymentClaimRef = v.paymentId.startsWith('pay_')
    ? db.collection('publicPaymentClaims').doc(hash(v.paymentId)) : null;
  const result = await db.runTransaction(async (tx) => {
    const eventRef = policy ? db.collection('events').doc(v.eventId) : null;
    const [idem, eventSnap, paymentClaimSnap] = await Promise.all([
      tx.get(idemRef), eventRef ? tx.get(eventRef) : null,
      paymentClaimRef ? tx.get(paymentClaimRef) : null,
    ]);
    if (idem.exists) {
      if (idem.data().payloadHash !== immutableHash) return { idempotencyConflict: true };
      if (paymentClaimRef) {
        const replayClaim = publicPaymentClaim(
          v.paymentId, idem.data().bookingRef, trusted.amount, v.eventId, 'table_reservation', 'claimed',
        );
        if (paymentClaimSnap.exists
            && !publicPaymentClaimMatches(paymentClaimSnap.data() || {}, replayClaim)) {
          return { paymentConflict: true };
        }
        if (!paymentClaimSnap.exists) {
          tx.create(paymentClaimRef, Object.assign(replayClaim, { createdAt: Date.now() }));
        }
      }
      return {
        ref: idem.data().bookingRef, walletSecret: idem.data().walletSecret,
        tableId: idem.data().tableId, seats: idem.data().seats, replay: true,
      };
    }
    const expectedPaymentClaim = paymentClaimRef
      ? publicPaymentClaim(v.paymentId, newBookingRef, trusted.amount, v.eventId, 'table_reservation', 'claimed')
      : null;
    if (paymentClaimSnap && paymentClaimSnap.exists
        && !publicPaymentClaimMatches(paymentClaimSnap.data() || {}, expectedPaymentClaim)) {
      return { paymentConflict: true };
    }
    let eventStockUpdate = null;
    if (policy) {
      if (!eventSnap.exists) throw new Error('invalid_event');
      const current = eventSnap.data() || {};
      if (current.published !== true || dateOnly(current.date) !== v.date) throw new Error('invalid_event');
      const currentPolicy = groundRateSnapshot(Object.assign({ id: v.eventId }, current), trusted.tableType, v.paymentId);
      if (currentPolicy.rate !== policy.rate) throw new Error('event_rate_changed');
      const remaining = Number(current[policy.stockKey]);
      if (!Number.isFinite(remaining) || remaining < 1) return { soldOut: true };
      eventStockUpdate = { [policy.stockKey]: remaining - 1 };
    }
    const query = db.collection('tableReservations').where('date', '==', v.date).limit(500);
    const existing = await tx.get(query);
    const claimMinutes = [];
    for (let minute = v.arrivalMinutes; minute <= v.arrivalMinutes + 90; minute += 30) {
      if (minute >= 720 && minute <= 1440) claimMinutes.push(minute);
    }
    const candidates = fittingTables(v.floor, v.partySize, v.tableId, trusted.tableType);
    if (!candidates.length) return { noAvailability: true };
    const candidateClaims = candidates.map((candidate) => claimMinutes.map((minute) => (
      db.collection('publicReservationSlotClaims')
        .doc(hash(v.date + '|' + v.floor + '|' + candidate.tableId + '|' + minute))
    )));
    const claimSnaps = await Promise.all(candidateClaims.flat().map((ref) => tx.get(ref)));
    const ownerSnaps = await Promise.all(claimSnaps.map((snap) => {
      const ownerRef = snap.exists && (snap.data() || {}).reservationDocId;
      return ownerRef ? tx.get(db.collection('tableReservations').doc(ownerRef)) : null;
    }));
    const claimsPerTable = claimMinutes.length;
    const chosen = candidates.find((candidate, candidateIndex) => {
      const sameTable = existing.docs.filter((d) => {
        const data = d.data() || {};
        return data.floor === v.floor && data.tableId === candidate.tableId;
      });
      const offset = candidateIndex * claimsPerTable;
      const liveClaim = claimSnaps.slice(offset, offset + claimsPerTable).some((snap, i) => {
        if (!snap.exists) return false;
        const claim = snap.data() || {};
        const owner = ownerSnaps[offset + i];
        const ownerActive = owner
          ? owner.exists && ACTIVE_STATUSES.has(String((owner.data() || {}).status || '').toLowerCase())
          : true;
        return ownerActive && (!claim.claimExpiresAt || Number(claim.claimExpiresAt) > Date.now());
      });
      return !hasSlotCollision(sameTable, v.arrivalMinutes) && !liveClaim;
    });
    if (!chosen) return v.tableId ? { collision: true } : { noAvailability: true };
    const allocatedTableId = chosen.tableId;
    const allocatedSeats = chosen.seats;
    const claimRefs = candidateClaims[candidates.indexOf(chosen)];
    const bookingRef = newBookingRef;
    const walletSecret = crypto.randomBytes(24).toString('base64url');
    const reservationDocId = v.date + '_' + allocatedTableId + '_' + String(v.arrivalMinutes).padStart(4, '0');
    const ref = db.collection('tableReservations').doc(reservationDocId);
    if (eventStockUpdate) tx.update(eventRef, eventStockUpdate);
    tx.set(ref, {
      tableId: allocatedTableId, floor: v.floor, floorLabel: v.floorLabel, seats: allocatedSeats,
      date: v.date, customerName: v.name, phone: v.phone, phoneNorm: v.phone.slice(-10),
      email: v.email, partySize: v.partySize, arrivalTime: v.arrivalTime, status: 'booked',
      bookedAt: new Date().toISOString(), bookingRef, isVip: /VIP/.test(allocatedTableId),
      source: 'inhouse', eventId: v.eventId, tableType: trusted.tableType, rateSnapshot: policy,
      paymentStatus: v.paymentId.startsWith('pay_') ? 'paid' : (trusted.amount > 0 ? 'cash_pending' : 'na'),
      paymentId: v.paymentId, amountDue: trusted.amount, amountPaid: v.paymentId.startsWith('pay_') ? trusted.amount : 0,
      hasLinkedCover: false,
      linkedCoverRef: '', walletSecret,
    });
    tx.set(db.collection('covers').doc(bookingRef), {
      ref: bookingRef, bookingId: bookingRef, name: v.name, phone: v.phone,
      email: v.email, coverBalance: 0, coverActivated: 0, coverUsed: 0,
      transactions: [], tableId: allocatedTableId, floor: v.floor, floorLabel: v.floorLabel,
      date: v.date, arrivalTime: v.arrivalTime, partySize: v.partySize,
      eventId: v.eventId, tableType: trusted.tableType, rateSnapshot: policy,
      paymentStatus: v.paymentId.startsWith('pay_') ? 'paid' : (trusted.amount > 0 ? 'cash_pending' : 'na'),
      paymentId: v.paymentId, coverCharge: trusted.amount,
      isTableBooking: true, tablePrePaid: v.paymentId.startsWith('pay_'),
      createdAt: new Date().toISOString(), walletSecret,
    });
    tx.create(idemRef, {
      bookingRef, walletSecret, tableId: allocatedTableId, seats: allocatedSeats,
      payloadHash: immutableHash, rateSnapshot: policy, createdAt: Date.now(), expiresAt: Date.now() + 31 * 86400000,
    });
    if (paymentClaimRef && !paymentClaimSnap.exists) {
      tx.create(paymentClaimRef, Object.assign(expectedPaymentClaim, { createdAt: Date.now() }));
    }
    claimRefs.forEach((claimRef, i) => tx.set(claimRef, {
      bookingRef, reservationDocId, date: v.date, floor: v.floor, tableId: allocatedTableId,
      minute: claimMinutes[i], createdAt: Date.now(), claimExpiresAt: slotExpiryMs(v.date, v.arrivalMinutes),
    }));
    return { ref: bookingRef, walletSecret, tableId: allocatedTableId, seats: allocatedSeats };
  });
  if (result.idempotencyConflict) return res.status(409).json({ ok: false, error: 'request_failed' });
  if (result.paymentConflict) return res.status(409).json({ ok: false, error: 'request_failed' });
  if (result.collision) return res.status(409).json({ ok: false, error: 'slot_unavailable' });
  if (result.noAvailability) return res.status(409).json({ ok: false, error: 'no_availability' });
  if (result.soldOut) return res.status(409).json({ ok: false, error: 'sold_out' });
  let whatsappDelivery = 'pending_retry';
  try {
    whatsappDelivery = await deliverBookingWhatsApp(db, result.ref, result.walletSecret);
  } catch (_) {
    console.error('table booking WhatsApp failed', {
      bookingRefHash: hash(result.ref).slice(0, 16), category: 'provider_failed',
    });
  }
  return res.status(result.replay ? 200 : 201).json({
    ok: true, ref: result.ref, walletSecret: result.walletSecret,
    tableId: result.tableId, seats: result.seats, floorLabel: v.floorLabel,
    replay: !!result.replay, whatsappDelivery,
  });
}, { secrets: ['META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID'] });

function projectWallet(kind, id, d) {
  const common = {
    id, ref: d.ref || d.bookingRef || d.bookingId || id, name: d.name || d.customerName || '',
    eventTitle: d.eventTitle || d.title || '', eventId: d.eventId || '', date: d.date || d.eventDate || '',
    arrivalTime: d.arrivalTime || d.time || '', partySize: Number(d.partySize || d.qty || 0),
    tableId: d.tableId || '', floor: d.floor || '', floorLabel: d.floorLabel || '',
    checkedIn: !!d.checkedIn, actualArrivalTime: d.actualArrivalTime || null,
  };
  if (kind === 'booking') return Object.assign(common, {
    kind, entryType: d.entryType || '', total: Number(d.total || 0),
    paymentState: /^cash_/.test(String(d.paymentId || '')) ? 'venue_due' : (d.paymentVerified ? 'paid' : 'pending'),
  });
  if (kind === 'guestlist') return Object.assign(common, { kind, entryType: d.type || 'guest' });
  return Object.assign(common, {
    kind, isTableBooking: kind === 'table' || !!d.isTableBooking,
    coverBalance: Number(d.coverBalance || 0), coverActivated: Number(d.coverActivated || 0),
    coverUsed: Number(d.coverUsed || 0), transactions: Array.isArray(d.transactions) ? d.transactions.slice(-50) : [],
    tabRounds: Array.isArray(d.tabRounds) ? d.tabRounds.slice(-30) : [], tabTotal: Number(d.tabTotal || 0),
    expiresAt: d.expiresAt || null, paymentStatus: d.paymentStatus || '',
    billDiscountPct: Number(d.billDiscountPct || 0), billScOn: d.billScOn !== false,
    source: d.source || '', linkedTableRef: d.linkedTableRef || '',
  });
}
const LEGACY_WALLET_COMPAT_UNTIL = Date.UTC(2026, 11, 31, 18, 29, 59);
function projectLegacyWallet(kind, id, d) {
  return {
    id, kind, ref: d.ref || d.bookingRef || d.bookingId || id,
    eventTitle: d.eventTitle || d.title || '',
    date: d.date || d.eventDate || '',
    arrivalTime: d.arrivalTime || d.time || '',
    entryType: d.entryType || d.type || '',
    tableId: d.tableId || '',
    floorLabel: d.floorLabel || '',
    isTableBooking: kind === 'table' || !!d.isTableBooking,
    actualArrivalTime: d.actualArrivalTime ? 'arrived' : null,
    legacyLimited: true,
  };
}
async function firstBy(db, collection, field, value) {
  const snap = await db.collection(collection).where(field, '==', value).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}
async function walletContext(db, refValue, secretValue) {
  const ref = String(refValue || '');
  const secret = String(secretValue || '');
  if (!/^[A-Za-z0-9_-]{6,100}$/.test(ref) || !/^[A-Za-z0-9_-]{20,100}$/.test(secret)) {
    throw new Error('wallet_unauthorized');
  }
  const direct = await db.collection('covers').doc(ref).get();
  const cover = direct.exists ? direct
    : await firstBy(db, 'covers', 'ref', ref) || await firstBy(db, 'covers', 'bookingId', ref);
  if (!cover || !walletCredentialValid(cover.data() || {}, secret)) throw new Error('wallet_unauthorized');
  const data = cover.data() || {};
  let table = null;
  if (data.linkedTableRef) {
    const snap = await db.collection('tableReservations').doc(data.linkedTableRef).get();
    if (snap.exists) {
      const td = snap.data() || {};
      const candidates = [ref, data.ref, data.bookingId, cover.id].filter(Boolean).map(String);
      if (candidates.includes(String(td.bookingRef || '')) || candidates.includes(String(td.linkedCoverRef || ''))
          || (td.walletSecret && safeEq(td.walletSecret, secret))) table = snap;
    }
  }
  if (!table) table = await firstBy(db, 'tableReservations', 'bookingRef', data.ref || ref);
  return { ref: data.ref || data.bookingId || ref, cover, data, table };
}
function actionKey(value) {
  const key = String(value || '');
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(key)) throw new Error('invalid_request');
  return key;
}
function activeRoundsTotal(rounds) {
  return (Array.isArray(rounds) ? rounds : []).reduce((sum, round) => {
    const status = String((round || {}).status || '').toLowerCase();
    return ['cancelled', 'void', 'rejected'].includes(status) ? sum : sum + Number(round.roundTotal || 0);
  }, 0);
}
function billAmount(data) {
  const rounds = Array.isArray(data.tabRounds) ? data.tabRounds : [];
  const items = [];
  rounds.forEach((round) => {
    if (!['cancelled', 'void', 'rejected'].includes(String((round || {}).status || '').toLowerCase())) {
      (round.items || []).forEach((item) => items.push(item));
    }
  });
  let food = 0; let alcohol = 0; let nonAlcohol = 0; let tobacco = 0;
  items.forEach((item) => {
    const line = Number(item.p || 0) * Number(item.qty || 0);
    const text = (String(item.n || '') + ' ' + String(item.cat || '')).toLowerCase();
    if (item.t === 'food') food += line;
    else if (/cig|tobacco|cigar|hookah/.test(text)) tobacco += line;
    else if (item.alc === false) nonAlcohol += line;
    else alcohol += line;
  });
  const pct = Math.min(100, Math.max(0, Number(data.billDiscountPct || 0)));
  const factor = (100 - pct) / 100;
  const discounted = (food + alcohol + nonAlcohol + tobacco) * factor;
  const serviceCharge = data.billScOn === false ? 0 : Math.round((food + alcohol + nonAlcohol) * factor * 10) / 100;
  const gst = Math.round(((food + nonAlcohol) * factor + serviceCharge) * 5) / 100;
  return Math.round(discounted + serviceCharge + gst);
}
function billFingerprint(data) {
  const rounds = (Array.isArray(data.tabRounds) ? data.tabRounds : []).map((round) => ({
    excluded: ['cancelled', 'void', 'rejected'].includes(String((round || {}).status || '').toLowerCase()),
    roundKey: String((round || {}).roundKey || ''),
    items: (Array.isArray((round || {}).items) ? round.items : []).map((item) => ({
      n: String((item || {}).n || ''),
      p: Number((item || {}).p || 0),
      qty: Number((item || {}).qty || 0),
      t: String((item || {}).t || ''),
      alc: (item || {}).alc === false ? false : (item || {}).alc === true ? true : null,
      cat: String((item || {}).cat || ''),
    })),
  }));
  return hash(JSON.stringify({
    rounds,
    billDiscountPct: Number(data.billDiscountPct || 0),
    billScOn: data.billScOn !== false,
    amount: billAmount(data),
  }));
}
function walletBillFingerprint(walletRef, data) {
  return hash(String(walletRef || '') + '|' + billFingerprint(data));
}
function billOrderClaimDecision(claim, fingerprint, now = Date.now()) {
  const current = claim && typeof claim === 'object' ? claim : null;
  if (!current || ['provider_failed', 'recovery_required'].includes(String(current.status || ''))) {
    return { action: 'create' };
  }
  if (current.status === 'creating') {
    if (current.fingerprint !== fingerprint) return { action: 'block', reason: 'bill_changed_order_pending' };
    if (Number(current.leaseExpiresAt || 0) > now) return { action: 'wait' };
    return { action: 'create' };
  }
  if (current.orderId && ['active', 'created'].includes(String(current.status || ''))) {
    return current.fingerprint === fingerprint
      ? { action: 'reuse', orderId: current.orderId, amount: Number(current.amount) }
      : { action: 'block', reason: 'bill_changed_order_pending' };
  }
  if (['paid', 'settled'].includes(String(current.status || ''))) return { action: 'settled' };
  return { action: 'block', reason: 'payment_order_pending' };
}
function billPaymentDecision(input) {
  if (input.paymentClaim) {
    if (input.paymentClaim.orderId !== input.orderId || input.paymentClaim.purpose !== 'wallet_bill') {
      return { action: 'reject', reason: 'payment_collision' };
    }
    if (input.orderStatus === 'paid') return { action: 'replay' };
    if (input.orderStatus === 'recovery_required') return { action: 'recovery_replay' };
  }
  if (input.tablePaid) return { action: 'recovery', reason: 'competing_payment' };
  if (Number(input.currentAmount) !== Number(input.orderAmount)
      || input.currentFingerprint !== input.orderFingerprint) {
    return { action: 'recovery', reason: 'bill_changed_after_order' };
  }
  return { action: 'settle' };
}
async function waitForBillOrderClaim(claimRef, fingerprint) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    const snap = await claimRef.get();
    const claim = snap.exists ? snap.data() || {} : {};
    const decision = billOrderClaimDecision(claim, fingerprint);
    if (decision.action !== 'wait') return { claim, decision };
  }
  return { claim: null, decision: { action: 'block', reason: 'payment_order_pending' } };
}
async function trustedMenuItems(db, requested) {
  if (!Array.isArray(requested) || !requested.length || requested.length > 30) throw new Error('invalid_request');
  const tabs = await Promise.all(['food', 'liquor', 'nab', 'smoke'].map((id) => db.collection('venueMenu').doc(id).get()));
  const all = [];
  tabs.forEach((snap) => {
    if (!snap.exists) return;
    (snap.data().categories || []).forEach((category) => {
      (category.items || category.menuItems || []).forEach((item) => all.push({
        n: cleanText(item.n || item.name, 100), p: Number(item.p || item.price),
        cat: cleanText(category.name || category.id || item.cat, 60),
        t: item.t || item.type || '', alc: item.alc,
        active: item.active !== false && item.available !== false,
      }));
    });
  });
  return requested.map((request) => {
    const n = cleanText(request.n, 100);
    const qty = Number(request.qty);
    const match = all.find((item) => item.active && item.n.toLowerCase() === n.toLowerCase());
    if (!match || !Number.isInteger(qty) || qty < 1 || qty > 20 || !Number.isFinite(match.p) || match.p < 0) {
      throw new Error('invalid_request');
    }
    return { n: match.n, p: match.p, qty, cat: match.cat, t: match.t, alc: match.alc };
  });
}
function linkedTableCanRepairCover(ref, cover, table) {
  if (!cover || !table) return false;
  const coverData = cover.data() || {};
  const tableData = table.data() || {};
  const coverMatchesRef = String(coverData.ref || '') === ref
    || String(coverData.bookingId || '') === ref
    || String(cover.id || '') === ref;
  const tableMatchesRef = String(tableData.bookingRef || '') === ref;
  const tableBackRefMatches = !tableData.linkedCoverDocId
    || String(tableData.linkedCoverDocId) === String(cover.id);
  const coverBackRefMatches = !coverData.linkedTableRef
    || String(coverData.linkedTableRef) === String(table.id);
  return coverMatchesRef && tableMatchesRef && tableBackRefMatches && coverBackRefMatches;
}
function linkedBookingCanRepairCover(ref, cover, booking) {
  if (!cover || !booking) return false;
  const coverData = cover.data() || {};
  const bookingData = booking.data() || {};
  const coverMatchesRef = String(coverData.ref || '') === ref
    || String(coverData.bookingId || '') === ref
    || String(cover.id || '') === ref;
  const bookingMatchesRef = String(bookingData.ref || '') === ref
    || String(bookingData.bookingId || '') === ref
    || String(booking.id || '') === ref;
  const eventMatches = !coverData.eventId || !bookingData.eventId
    || String(coverData.eventId) === String(bookingData.eventId);
  return coverMatchesRef && bookingMatchesRef && eventMatches;
}
const walletProjection = handler(async (req, res, db) => {
  const ref = String((req.body || {}).ref || '');
  const secret = String((req.body || {}).secret || '');
  const legacyEligible = Date.now() <= LEGACY_WALLET_COMPAT_UNTIL
    && /^(HOD(?:TIC|TAB|GL|ENT|GRP)[A-Z0-9]{6,}|TBL-[A-Z0-9_-]{6,}|AGG-[A-Z0-9_-]{6,})$/.test(ref);
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(ref)
      || (secret && !/^[A-Za-z0-9_-]{20,100}$/.test(secret))
      || (!secret && !legacyEligible)) {
    return res.status(404).json({ ok: false, error: 'wallet_unavailable' });
  }
  let cover = await firstBy(db, 'covers', 'ref', ref);
  if (!cover) cover = await firstBy(db, 'covers', 'bookingId', ref);
  const booking = await firstBy(db, 'bookings', 'ref', ref);
  const table = await firstBy(db, 'tableReservations', 'bookingRef', ref);
  let guest = null;
  const guestDirect = await db.collection('guestlist').doc(ref).get();
  if (guestDirect.exists) guest = guestDirect;
  else guest = await firstBy(db, 'guestlist', 'ref', ref);
  const candidates = [cover, booking, table, guest].filter(Boolean);
  const verifiedDoc = candidates.find((candidate) => {
    const stored = String((candidate.data() || {}).walletSecret || '');
    if (!stored || stored.length !== secret.length) return false;
    return crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(secret));
  });
  let doc = verifiedDoc || cover || table || booking || guest;
  if (!doc) return res.status(404).json({ ok: false, error: 'wallet_unavailable' });
  let kind = doc === cover ? 'cover' : doc === table ? 'table' : doc === booking ? 'booking' : 'guestlist';
  if (!verifiedDoc) {
    if (!legacyEligible) return res.status(404).json({ ok: false, error: 'wallet_unavailable' });
    if (!(await throttleCredential(db, 'wallet_projection_legacy', ref, '', 600))) {
      return res.status(429).json({ ok: false, error: 'wallet_unavailable' });
    }
    res.set('Deprecation', 'true');
    res.set('Sunset', new Date(LEGACY_WALLET_COMPAT_UNTIL).toUTCString());
    return res.json({
      ok: true, legacy: true,
      legacyExpiresAt: new Date(LEGACY_WALLET_COMPAT_UNTIL).toISOString(),
      wallet: projectLegacyWallet(kind, doc.id, doc.data() || {}),
    });
  }
  // The customer page refreshes this projection every 15 seconds. Rate-limit
  // the authenticated wallet session, not the venue's shared public IP or the
  // booking ref at reservation-creation limits.
  if (!(await throttleCredential(db, 'wallet_projection', ref, secret, 2000))) {
    return res.status(429).json({ ok: false, error: 'wallet_unavailable' });
  }
  // Captain-created links authenticate against the master table reservation.
  // Repair an older divergent cover only when both records prove they are the
  // same booking. An unrelated matching candidate must never authorize a
  // preferred cover projection.
  if (verifiedDoc === table && cover && linkedTableCanRepairCover(ref, cover, table)) {
    await cover.ref.update({ walletSecret: secret });
    cover = await cover.ref.get();
    doc = cover;
    kind = 'cover';
  } else if (verifiedDoc === booking && cover && linkedBookingCanRepairCover(ref, cover, booking)) {
    // Older/event activation paths could create the bar cover with a different
    // wallet credential from the authenticated booking link. Repair only after
    // the supplied secret proves the booking and both records prove the exact
    // same reference (plus event when both carry one).
    await cover.ref.update({ walletSecret: secret });
    console.log('wallet credential repaired', {
      source: 'booking_cover', bookingRefHash: hash(ref).slice(0, 16),
    });
    cover = await cover.ref.get();
    doc = cover;
    kind = 'cover';
  }
  const projected = projectWallet(kind, doc.id, doc.data() || {});
  const releasedMarker = await db.collection('releasedReservations').doc(ref).get();
  if (releasedMarker.exists) projected.tableReleased = true;
  if (kind === 'cover' || kind === 'table') {
    const ctx = kind === 'cover' ? await walletContext(db, ref, secret) : null;
    const tableDoc = ctx && ctx.table;
    if (tableDoc) {
      const td = tableDoc.data() || {};
      projected.linkedTableRef = tableDoc.id;
      projected.linkedTableId = td.tableId || '';
      projected.linkedFloorLabel = td.floorLabel || '';
      projected.tableStatus = td.status || '';
      projected.tablePaymentStatus = td.paymentStatus || '';
      projected.tableBillSettled = td.paymentStatus === 'paid';
      projected.tabRounds = Array.isArray(td.tabRounds) && td.tabRounds.length >= (projected.tabRounds || []).length
        ? td.tabRounds : projected.tabRounds;
      projected.tabTotal = Number(td.tabTotal || projected.tabTotal || 0);
    } else if (kind === 'cover' && (projected.linkedTableRef || projected.isTableBooking)) {
      projected.tableReleased = true;
    }
  }
  return res.json({ ok: true, wallet: projected });
});

const walletOrder = handler(async (req, res, db) => {
  const body = req.body || {};
  const key = actionKey(body.idempotencyKey);
  const ctx = await walletContext(db, body.ref, body.secret);
  if (!(await throttleCredential(db, 'wallet_order', ctx.ref, body.secret, 120))) {
    return res.status(429).json({ ok: false, error: 'request_failed' });
  }
  const items = await trustedMenuItems(db, body.items);
  const note = cleanText(body.note, 160);
  const location = body.location === 'table' ? 'table' : 'bar';
  const total = items.reduce((sum, item) => sum + item.p * item.qty, 0);
  const payloadHash = hash(JSON.stringify({ items, note, location }));
  const idemRef = db.collection('publicWalletActionIdempotency').doc(hash(ctx.ref + '|order|' + key));
  const result = await db.runTransaction(async (tx) => {
    const idem = await tx.get(idemRef);
    if (idem.exists) {
      if (idem.data().payloadHash !== payloadHash) throw new Error('idempotency_conflict');
      return idem.data();
    }
    const coverSnap = await tx.get(ctx.cover.ref);
    const tableSnap = ctx.table ? await tx.get(ctx.table.ref) : null;
    const cover = coverSnap.data() || {};
    const table = tableSnap && tableSnap.exists ? tableSnap.data() || {} : null;
    if (!safeEq(cover.walletSecret, body.secret)) throw new Error('wallet_unauthorized');
    if (location === 'table' && !table) throw new Error('table_unavailable');
    if (table && (['released', 'cancelled', 'closed'].includes(String(table.status || '').toLowerCase())
        || ['paid', 'settled'].includes(String(table.paymentStatus || '').toLowerCase()))) {
      throw new Error('table_unavailable');
    }
    const sourceRounds = table && Array.isArray(table.tabRounds) ? table.tabRounds : (cover.tabRounds || []);
    const round = {
      roundNum: sourceRounds.length + 1, items, roundTotal: total, status: 'preparing',
      placedAt: new Date().toISOString(), source: location === 'table' ? 'customer_self_order' : 'customer_self_order_bar',
      roundKey: key,
    };
    if (note) round.note = note;
    const rounds = sourceRounds.concat([round]).slice(-100);
    const patch = { tabRounds: rounds, tabTotal: activeRoundsTotal(rounds) };
    if (location === 'bar') Object.assign(patch, {
      atBar: true, atBarAt: new Date().toISOString(), hasIncomingCustomerOrder: true,
      incomingOrderAt: new Date().toISOString(), incomingOrderSource: 'customer_self_order_bar',
    });
    else Object.assign(patch, { atBar: false, hasIncomingCustomerOrder: false });
    tx.set(ctx.cover.ref, patch, { merge: true });
    if (tableSnap && tableSnap.exists) tx.set(ctx.table.ref, Object.assign({}, patch, location === 'table' ? {
      customerCallRequest: { at: new Date().toISOString(), itemsPreview: items.map((i) => i.qty + '× ' + i.n).join(', '), total },
    } : {}), { merge: true });
    const replay = { ref: ctx.ref, tabRounds: rounds, tabTotal: patch.tabTotal, total, payloadHash, createdAt: Date.now() };
    tx.create(idemRef, replay);
    return replay;
  });
  return res.json({ ok: true, tabRounds: result.tabRounds, tabTotal: result.tabTotal, total: result.total });
});

const walletAction = handler(async (req, res, db) => {
  const body = req.body || {};
  const key = actionKey(body.idempotencyKey);
  const action = String(body.action || '');
  if (!['location_bar', 'location_table', 'call_captain', 'request_bill'].includes(action)) throw new Error('invalid_request');
  const ctx = await walletContext(db, body.ref, body.secret);
  if (!(await throttleCredential(db, 'wallet_action', ctx.ref, body.secret, 120))) {
    return res.status(429).json({ ok: false, error: 'request_failed' });
  }
  const idemRef = db.collection('publicWalletActionIdempotency').doc(hash(ctx.ref + '|' + action + '|' + key));
  const result = await db.runTransaction(async (tx) => {
    const idem = await tx.get(idemRef);
    if (idem.exists) return idem.data();
    const coverSnap = await tx.get(ctx.cover.ref);
    const tableSnap = ctx.table ? await tx.get(ctx.table.ref) : null;
    const cover = coverSnap.data() || {};
    const table = tableSnap && tableSnap.exists ? tableSnap.data() || {} : null;
    if (!safeEq(cover.walletSecret, body.secret)) throw new Error('wallet_unauthorized');
    if (action !== 'location_bar' && !table) throw new Error('table_unavailable');
    const now = new Date().toISOString();
    if (table && ['paid', 'settled'].includes(String(table.paymentStatus || '').toLowerCase())
        && action === 'request_bill') return { alreadySettled: true };
    if (action === 'location_bar') tx.set(ctx.cover.ref, { atBar: true, atBarAt: now }, { merge: true });
    if (action === 'location_table') tx.set(ctx.cover.ref, { atBar: false, atTableAt: now }, { merge: true });
    if (action === 'call_captain' || action === 'location_table') {
      tx.set(ctx.table.ref, { customerCallRequest: { at: now } }, { merge: true });
    }
    let total = 0;
    if (action === 'request_bill') {
      total = activeRoundsTotal((table && table.tabRounds) || cover.tabRounds);
      const patch = { paymentStatus: 'bill_requested', billRequestedAt: now, orderTotal: total, tabTotal: total };
      tx.set(ctx.cover.ref, patch, { merge: true });
      tx.set(ctx.table.ref, patch, { merge: true });
    }
    const replay = { createdAt: Date.now(), total, notified: true };
    tx.create(idemRef, replay);
    return replay;
  });
  return res.json({ ok: true, notified: !!result.notified, alreadySettled: !!result.alreadySettled, total: result.total || 0 });
});
const walletCreateRechargeOrder = handler(async (req, res, db) => {
  const body = req.body || {};
  const amount = Number(body.amount);
  const kind = body.kind === 'diff_paid' ? 'diff_paid' : 'topup';
  if (!Number.isInteger(amount) || amount < 1 || amount > 50000) throw new Error('invalid_request');
  const ctx = await walletContext(db, body.ref, body.secret);
  if (!(await throttleIp(db, req, 'wallet_recharge', 20))) return res.status(429).json({ ok: false, error: 'request_failed' });
  const key = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_SECRET;
  if (!key || !secret) throw new Error('payment_verification_unavailable');
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(key + ':' + secret).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ amount: amount * 100, currency: 'INR', receipt: 'wallet_' + crypto.randomBytes(8).toString('hex') }),
  });
  if (!response.ok) throw new Error('payment_order_failed');
  const order = await response.json();
  await db.collection('publicWalletRechargeOrders').doc(order.id).create({
    coverDocId: ctx.cover.id, walletRef: ctx.ref, amount, kind, status: 'created',
    createdAt: Date.now(), expiresAt: Date.now() + 60 * 60000,
  });
  return res.status(201).json({ ok: true, orderId: order.id, keyId: key, amount: amount * 100, currency: 'INR' });
}, { secrets: ['RAZORPAY_KEY_ID', 'RAZORPAY_SECRET'] });

const walletVerifyRecharge = handler(async (req, res, db) => {
  const body = req.body || {};
  const orderId = String(body.razorpay_order_id || '');
  const paymentId = String(body.razorpay_payment_id || '');
  const signature = String(body.razorpay_signature || '');
  if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId)
      || !/^[a-f0-9]{64}$/i.test(signature)) throw new Error('invalid_request');
  const secret = process.env.RAZORPAY_SECRET;
  const expectedSig = crypto.createHmac('sha256', secret).update(orderId + '|' + paymentId).digest('hex');
  if (!safeEq(expectedSig, signature)) throw new Error('payment_verification_failed');
  const paymentResponse = await fetch('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId), {
    headers: { Authorization: 'Basic ' + Buffer.from(process.env.RAZORPAY_KEY_ID + ':' + secret).toString('base64') },
  });
  if (!paymentResponse.ok) throw new Error('payment_verification_failed');
  const payment = await paymentResponse.json();
  const orderRef = db.collection('publicWalletRechargeOrders').doc(orderId);
  const result = await db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new Error('payment_verification_failed');
    const order = orderSnap.data() || {};
    const coverRef = db.collection('covers').doc(order.coverDocId);
    const coverSnap = await tx.get(coverRef);
    if (!coverSnap.exists || payment.order_id !== orderId || payment.status !== 'captured'
        || payment.currency !== 'INR' || Number(payment.amount) !== Number(order.amount) * 100) {
      throw new Error('payment_verification_failed');
    }
    if (order.status === 'credited') return { balance: Number(order.newBalance || 0), replay: true };
    const cover = coverSnap.data() || {};
    const current = Number(cover.coverBalance || 0);
    const newBalance = creditedBalance(current, order.amount);
    const transaction = { type: order.kind, amount: Number(order.amount), paymentId, at: new Date().toISOString() };
    const transactions = (Array.isArray(cover.transactions) ? cover.transactions : []).concat([transaction]).slice(-200);
    const patch = {
      coverBalance: newBalance, transactions, topUpTotal: Number(cover.topUpTotal || 0) + Number(order.amount),
      lastTopUpAt: new Date().toISOString(),
    };
    if (order.kind === 'diff_paid') Object.assign(patch, {
      pendingTopUp: false, diffPaid: true, diffPaidAt: new Date().toISOString(), diffPaymentId: paymentId,
    });
    tx.set(coverRef, patch, { merge: true });
    tx.update(orderRef, { status: 'credited', paymentId, newBalance, creditedAt: Date.now() });
    return { balance: newBalance, replay: false };
  });
  return res.json({ ok: true, newBalance: result.balance, replay: result.replay });
}, { secrets: ['RAZORPAY_KEY_ID', 'RAZORPAY_SECRET'] });
const walletCreateBillOrder = handler(async (req, res, db) => {
  const ctx = await walletContext(db, (req.body || {}).ref, (req.body || {}).secret);
  if (!(await throttleIp(db, req, 'wallet_bill_payment', 20))) return res.status(429).json({ ok: false, error: 'request_failed' });
  if (!ctx.table) throw new Error('table_unavailable');
  const key = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_SECRET;
  if (!key || !secret) throw new Error('payment_verification_unavailable');
  const claimRef = db.collection('publicWalletBillOrderClaims').doc(hash(ctx.table.id));
  const creationToken = crypto.randomBytes(18).toString('base64url');
  const reserveClaim = () => db.runTransaction(async (tx) => {
    const tableSnap = await tx.get(ctx.table.ref);
    if (!tableSnap.exists) return { action: 'unavailable' };
    const table = tableSnap.data() || {};
    if (['paid', 'settled'].includes(String(table.paymentStatus || '').toLowerCase())) return { action: 'settled' };
    const amount = billAmount(table);
    if (amount < 1 || amount > 1000000) return { action: 'invalid' };
    const fingerprint = walletBillFingerprint(ctx.ref, table);
    const claimSnap = await tx.get(claimRef);
    const decision = billOrderClaimDecision(claimSnap.exists ? claimSnap.data() : null, fingerprint);
    if (decision.action !== 'create') {
      return Object.assign({ fingerprint }, decision);
    }
    const now = Date.now();
    tx.set(claimRef, {
      status: 'creating', creationToken, tableDocId: ctx.table.id, coverDocId: ctx.cover.id,
      walletRef: ctx.ref, amount, fingerprint, createdAt: now, updatedAt: now,
      leaseExpiresAt: now + 30000,
    });
    return { action: 'create', amount, fingerprint };
  });
  let reservation = await reserveClaim();
  let ownsCreation = reservation.action === 'create';
  if (reservation.action === 'settled') return res.json({ ok: false, reason: 'already_settled' });
  if (reservation.action === 'unavailable') throw new Error('table_unavailable');
  if (reservation.action === 'invalid') throw new Error('invalid_bill');
  if (reservation.action === 'wait') {
    const waited = await waitForBillOrderClaim(claimRef, reservation.fingerprint);
    reservation = Object.assign({}, waited.decision, waited.claim || {}, { fingerprint: reservation.fingerprint });
    if (reservation.action === 'create') {
      reservation = await reserveClaim();
      ownsCreation = reservation.action === 'create';
    }
  }
  if (reservation.action === 'reuse' || (reservation.orderId && ['active', 'created'].includes(reservation.status))) {
    return res.json({
      ok: true, replay: true, orderId: reservation.orderId, keyId: key,
      amount: Number(reservation.amount) * 100, currency: 'INR',
    });
  }
  if (reservation.action === 'settled') return res.json({ ok: false, reason: 'already_settled' });
  if (reservation.action !== 'create' || !ownsCreation) {
    return res.status(409).json({ ok: false, reason: reservation.reason || 'payment_order_pending' });
  }
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(key + ':' + secret).toString('base64'), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: reservation.amount * 100, currency: 'INR',
      receipt: 'bill_' + hash(ctx.table.id + '|' + reservation.fingerprint).slice(0, 24),
    }),
  });
  if (!response.ok) {
    await db.runTransaction(async (tx) => {
      const claim = await tx.get(claimRef);
      if (claim.exists && claim.data().creationToken === creationToken) {
        tx.update(claimRef, { status: 'provider_failed', updatedAt: Date.now(), leaseExpiresAt: 0 });
      }
    });
    throw new Error('payment_order_failed');
  }
  const order = await response.json();
  if (!order || !/^order_[A-Za-z0-9]+$/.test(String(order.id || ''))
      || Number(order.amount) !== reservation.amount * 100
      || String(order.currency || 'INR') !== 'INR') {
    await db.runTransaction(async (tx) => {
      const claim = await tx.get(claimRef);
      if (claim.exists && claim.data().creationToken === creationToken) {
        tx.update(claimRef, { status: 'provider_failed', updatedAt: Date.now(), leaseExpiresAt: 0 });
      }
    });
    throw new Error('payment_order_failed');
  }
  const bound = await db.runTransaction(async (tx) => {
    const [claimSnap, tableSnap] = await Promise.all([tx.get(claimRef), tx.get(ctx.table.ref)]);
    if (!claimSnap.exists || claimSnap.data().creationToken !== creationToken || !tableSnap.exists) return false;
    const now = Date.now();
    tx.create(db.collection('publicWalletBillOrders').doc(order.id), {
      claimId: claimRef.id, coverDocId: ctx.cover.id, tableDocId: ctx.table.id, walletRef: ctx.ref,
      amount: reservation.amount, fingerprint: reservation.fingerprint,
      status: 'active', createdAt: now,
    });
    tx.update(claimRef, {
      status: 'active', orderId: order.id, updatedAt: now, leaseExpiresAt: 0,
      billChangedWhileCreating: walletBillFingerprint(ctx.ref, tableSnap.data() || {}) !== reservation.fingerprint,
    });
    return walletBillFingerprint(ctx.ref, tableSnap.data() || {}) === reservation.fingerprint;
  });
  if (!bound) return res.status(409).json({ ok: false, reason: 'bill_changed_order_pending' });
  return res.status(201).json({
    ok: true, replay: false, orderId: order.id, keyId: key,
    amount: reservation.amount * 100, currency: 'INR',
  });
}, { secrets: ['RAZORPAY_KEY_ID', 'RAZORPAY_SECRET'] });

const walletVerifyBillPayment = handler(async (req, res, db) => {
  const body = req.body || {};
  const orderId = String(body.razorpay_order_id || '');
  const paymentId = String(body.razorpay_payment_id || '');
  const signature = String(body.razorpay_signature || '');
  const secret = process.env.RAZORPAY_SECRET;
  if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId)
      || !/^[a-f0-9]{64}$/i.test(signature)) throw new Error('invalid_request');
  if (!safeEq(crypto.createHmac('sha256', secret).update(orderId + '|' + paymentId).digest('hex'), signature)) {
    throw new Error('payment_verification_failed');
  }
  const orderRef = db.collection('publicWalletBillOrders').doc(orderId);
  const knownOrder = await orderRef.get();
  if (!knownOrder.exists) throw new Error('payment_verification_failed');
  const paymentResponse = await fetch('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId), {
    headers: { Authorization: 'Basic ' + Buffer.from(process.env.RAZORPAY_KEY_ID + ':' + secret).toString('base64') },
  });
  if (!paymentResponse.ok) throw new Error('payment_verification_failed');
  const payment = await paymentResponse.json();
  const result = await db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new Error('payment_verification_failed');
    const order = orderSnap.data() || {};
    const claimRef = db.collection('publicWalletBillOrderClaims').doc(order.claimId || hash(order.tableDocId));
    const paymentClaimRef = db.collection('publicPaymentClaims').doc(hash(paymentId));
    const tableRef = db.collection('tableReservations').doc(order.tableDocId);
    const coverRef = db.collection('covers').doc(order.coverDocId);
    const [claimSnap, paymentClaimSnap, tableSnap, coverSnap] = await Promise.all([
      tx.get(claimRef), tx.get(paymentClaimRef), tx.get(tableRef), tx.get(coverRef),
    ]);
    if (!tableSnap.exists || !coverSnap.exists || order.tableDocId !== tableRef.id
        || order.coverDocId !== coverRef.id || payment.order_id !== orderId
        || payment.status !== 'captured' || payment.currency !== 'INR'
        || Number(payment.amount) !== Number(order.amount) * 100) {
      throw new Error('payment_verification_failed');
    }
    const table = tableSnap.data() || {};
    const paymentClaim = paymentClaimSnap.exists ? paymentClaimSnap.data() || {} : null;
    const decision = billPaymentDecision({
      paymentClaim, orderId, orderStatus: order.status,
      tablePaid: ['paid', 'settled'].includes(String(table.paymentStatus || '').toLowerCase()),
      currentAmount: billAmount(table), orderAmount: order.amount,
      currentFingerprint: walletBillFingerprint(order.walletRef, table), orderFingerprint: order.fingerprint,
    });
    if (decision.action === 'reject') throw new Error('payment_verification_failed');
    if (decision.action === 'replay') return { status: 'settled', replay: true };
    if (decision.action === 'recovery_replay') {
      return { status: 'recovery_required', replay: true, recoveryId: hash(paymentId), reason: order.recoveryReason };
    }
    if (!paymentClaimSnap.exists) {
      tx.create(paymentClaimRef, {
        purpose: 'wallet_bill', paymentId, orderId, walletRef: order.walletRef,
        tableDocId: order.tableDocId, amount: Number(order.amount), createdAt: Date.now(),
      });
    }
    if (decision.action === 'recovery') {
      const recoveryId = hash(paymentId);
      tx.set(db.collection('publicPaymentRecovery').doc(recoveryId), {
        status: 'refund_required', spendable: false, reason: decision.reason,
        paymentId, orderId, walletRef: order.walletRef, tableDocId: order.tableDocId,
        amount: Number(order.amount), currency: 'INR', capturedAt: payment.captured_at || null,
        createdAt: Date.now(),
      });
      tx.update(orderRef, {
        status: 'recovery_required', recoveryId, recoveryReason: decision.reason,
        paymentId, recoveredAt: Date.now(),
      });
      if (claimSnap.exists && claimSnap.data().orderId === orderId
          && !['paid', 'settled'].includes(String(claimSnap.data().status || ''))) {
        tx.update(claimRef, { status: 'recovery_required', recoveryId, updatedAt: Date.now() });
      }
      return { status: 'recovery_required', replay: false, recoveryId, reason: decision.reason };
    }
    const patch = {
      paymentStatus: 'paid', paymentMethod: 'paid_online', paidAt: new Date().toISOString(),
      paymentId, amountPaid: Number(order.amount), orderTotal: Number(order.amount), tabTotal: Number(order.amount),
    };
    tx.set(tableRef, patch, { merge: true });
    tx.set(coverRef, patch, { merge: true });
    tx.update(orderRef, { status: 'paid', paymentId, paidAt: Date.now() });
    if (claimSnap.exists && claimSnap.data().orderId === orderId) {
      tx.update(claimRef, { status: 'paid', paymentId, paidAt: Date.now(), updatedAt: Date.now() });
    }
    return { status: 'settled', replay: false };
  });
  if (result.status === 'recovery_required') {
    return res.json({
      ok: true, marked: false, status: 'recovery_required', recoveryRequired: true,
      recoveryId: result.recoveryId, reason: result.reason, replay: result.replay,
    });
  }
  return res.json({ ok: true, marked: true, status: 'settled', replay: result.replay });
}, { secrets: ['RAZORPAY_KEY_ID', 'RAZORPAY_SECRET'] });

function validatePublicBooking(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const ref = String(b.ref || '');
  const id = String(b.id || '');
  const walletSecret = String(b.walletSecret || '');
  const phone = phoneNorm(b.phone);
  const name = cleanText(b.name, 60);
  const email = cleanText(b.email, 120).toLowerCase();
  const eventId = cleanText(b.eventId, 100);
  const eventTitle = cleanText(b.eventTitle, 160);
  const entryType = cleanText(b.entryType, 40);
  const tableType = cleanText(b.tableType, 20);
  const qty = Number(b.qty);
  const total = Number(b.total);
  const paymentId = cleanText(b.paymentId, 100);
  const date = dateOnly(b.date);
  const numericFields = ['pricePerTicket', 'tablePrice', 'addonsAmount', 'rawTotal', 'promoDiscount', 'expectedTotal'];
  if (!/^[A-Za-z0-9_-]{6,100}$/.test(ref) || !/^[A-Za-z0-9_-]{6,100}$/.test(id)
      || !/^[A-Za-z0-9_-]{20,100}$/.test(walletSecret) || !phone || name.length < 2
      || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) || !eventId
      || !Number.isInteger(qty) || qty < 1 || qty > 20 || !Number.isFinite(total) || total < 0 || total > 1000000
      || (entryType.indexOf('guestlist_') === 0 && qty > 10)
      || !/^(pay_|cash_pending_|free_|free_entry_|demo_)/.test(paymentId)
      || !date || numericFields.some((key) => !Number.isFinite(Number(b[key] || 0)))
       || !['', 'table4', 'square', 'vip', 'round', 'vvip'].includes(tableType)) throw new Error('invalid_request');
  return {
    id, ref, eventId, eventTitle, name, email, phone, phoneNorm: phone.slice(-10),
    phoneCC: cleanText(b.phoneCC, 6), phoneDisplay: cleanText(b.phoneDisplay, 24),
    qty, entryType, tableType, pricePerTicket: Number(b.pricePerTicket || 0),
    tablePrice: Number(b.tablePrice || 0), addons: Array.isArray(b.addons) ? b.addons.slice(0, 20) : [],
    addonsAmount: Number(b.addonsAmount || 0), rawTotal: Number(b.rawTotal || 0),
    promoCode: cleanText(b.promoCode, 40) || null, promoDiscount: Number(b.promoDiscount || 0),
    total, expectedTotal: Number(b.expectedTotal || total), date, time: cleanText(b.time, 30),
    djName: cleanText(b.djName, 100), venue: cleanText(b.venue, 160),
    bookedAt: new Date().toISOString(), status: 'confirmed', paymentId,
    // A pay_* identifier is not itself proof of capture; money-bearing cover
    // creation remains with verifyBookingCover.
    paymentVerified: false, walletSecret,
  };
}
const createPublicBooking = handler(async (req, res, db) => {
  const b = validatePublicBooking((req.body || {}).booking);
  const idemRef = db.collection('publicBookingIdempotency').doc(hash(b.ref));
  const requestHash = hash(JSON.stringify(b, (key, value) => key === 'bookedAt' ? undefined : value));
  const replay = await idemRef.get();
  if (replay.exists) {
    if (replay.data().requestHash !== requestHash) return res.status(409).json({ ok: false, error: 'request_failed' });
    return res.json({ ok: true, ref: b.ref, id: b.id, replay: true });
  }
  const pricing = await applyTrustedBookingPrice(db, b);
  if (b.paymentId.startsWith('pay_')) {
    await verifyRazorpayCharge(b.paymentId, b.total);
    b.paymentVerified = true;
  }
  if (!(await throttle(db, req, b.phone))) return res.status(429).json({ ok: false, error: 'request_failed' });
  const payloadHash = hash(JSON.stringify(b, (key, value) => key === 'bookedAt' ? undefined : value));
  const paymentClaimRef = b.paymentVerified
    ? db.collection('publicPaymentClaims').doc(hash(b.paymentId)) : null;
  const outcome = await db.runTransaction(async (tx) => {
    const eventRef = pricing.rateSnapshot ? db.collection('events').doc(b.eventId) : null;
    const [idem, eventSnap, paymentClaim] = await Promise.all([
      tx.get(idemRef), eventRef ? tx.get(eventRef) : null,
      paymentClaimRef ? tx.get(paymentClaimRef) : null,
    ]);
    if (idem.exists) return idem.data().requestHash === requestHash ? 'replay' : 'conflict';
    if (paymentClaim && paymentClaim.exists) return 'payment_conflict';
    let eventStockUpdate = null;
    if (pricing.rateSnapshot) {
      if (!eventSnap.exists) throw new Error('invalid_event');
      const current = eventSnap.data() || {};
      const currentPolicy = groundRateSnapshot(Object.assign({ id: b.eventId }, current), pricing.tableType, b.paymentId);
      if (current.published !== true || dateOnly(current.date) !== b.date || currentPolicy.rate !== pricing.rateSnapshot.rate) throw new Error('event_rate_changed');
      const remaining = Number(current[pricing.rateSnapshot.stockKey]);
      if (!Number.isFinite(remaining) || remaining < 1) return 'sold_out';
      eventStockUpdate = { [pricing.rateSnapshot.stockKey]: remaining - 1 };
    }
    if (pricing.promoRef) {
      const promoSnap = await tx.get(pricing.promoRef);
      if (!promoSnap.exists) return 'promo_conflict';
      const promo = promoSnap.data() || {};
      const used = Number(promo.usedCount || 0);
      const max = Number(promo.maxUses || 0);
      if (max > 0 && used >= max) return 'promo_conflict';
      tx.update(pricing.promoRef, { usedCount: used + 1 });
    }
    if (eventStockUpdate) tx.update(eventRef, eventStockUpdate);
    b.tableType = pricing.tableType || b.tableType;
    if (pricing.rateSnapshot) b.rateSnapshot = pricing.rateSnapshot;
    tx.create(db.collection('bookings').doc(b.id), b);
    if (b.tableType) {
      tx.set(db.collection('tableReservations').doc(b.ref), {
        tableId: '', floor: 'ground', floorLabel: 'GROUND FLOOR', date: b.date,
        customerName: b.name, phone: b.phone, phoneNorm: b.phoneNorm, email: b.email,
        partySize: ['vip', 'vvip', 'square'].includes(b.tableType) ? 8 : 4, arrivalTime: b.time, status: 'confirmed',
        bookedAt: b.bookedAt, bookingRef: b.ref, isVip: b.tableType === 'vip',
        eventId: b.eventId, eventTitle: b.eventTitle, source: 'inhouse', tableTier: b.tableType, rateSnapshot: pricing.rateSnapshot,
        hasLinkedCover: b.paymentVerified, linkedCoverRef: b.paymentVerified ? b.ref : '',
        paymentStatus: b.paymentVerified ? 'paid' : 'pending',
        amountDue: b.paymentVerified ? 0 : b.tablePrice,
        tabRounds: [], tabTotal: 0, walletSecret: b.walletSecret,
      });
    }
    tx.create(idemRef, { payloadHash, requestHash, bookingRef: b.ref, rateSnapshot: pricing.rateSnapshot, createdAt: Date.now(), expiresAt: Date.now() + 31 * 86400000 });
    if (paymentClaimRef) tx.create(paymentClaimRef, {
      ...publicPaymentClaim(b.paymentId, b.ref, b.total, b.eventId, 'event_booking', 'claimed'),
      createdAt: Date.now(),
    });
    return 'created';
  });
  if (outcome === 'conflict') return res.status(409).json({ ok: false, error: 'request_failed' });
  if (outcome === 'promo_conflict') return res.status(409).json({ ok: false, error: 'request_failed' });
  if (outcome === 'payment_conflict') return res.status(409).json({ ok: false, error: 'request_failed' });
  if (outcome === 'sold_out') return res.status(409).json({ ok: false, error: 'sold_out' });
  let whatsappDelivery = 'not_applicable';
  if (b.entryType.toLowerCase().indexOf('guestlist') !== 0) {
    whatsappDelivery = 'pending_retry';
    try {
      whatsappDelivery = await deliverBookingWhatsApp(db, b.ref, b.walletSecret);
    } catch (_) {
      console.error('event booking WhatsApp failed', {
        bookingRefHash: hash(b.ref).slice(0, 16), category: 'provider_failed',
      });
    }
  }
  return res.status(outcome === 'created' ? 201 : 200).json({
    ok: true, ref: b.ref, id: b.id, replay: outcome === 'replay', whatsappDelivery,
  });
}, { secrets: [
  'RAZORPAY_KEY_ID', 'RAZORPAY_SECRET',
  'META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID',
] });

const createGuestListEntry = handler(async (req, res, db) => {
  const body = req.body || {};
  const eventId = cleanText(body.eventId, 100);
  const name = cleanText(body.name, 60);
  const phone = phoneNorm(body.phone);
  const email = cleanText(body.email, 120).toLowerCase();
  const type = String(body.type || '');
  const qty = Number(body.qty);
  const ref = String(body.ref || '');
  if (!eventId || name.length < 2 || !phone || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      || !['couple', 'ladies', 'stag'].includes(type) || !Number.isInteger(qty) || qty < 1 || qty > 10
      || !/^(HODGL[A-Z0-9]{6,}|GL-[A-Z0-9]{8,})$/.test(ref)) {
    throw new Error('invalid_request');
  }
  if (!(await throttle(db, req, phone))) return res.status(429).json({ ok: false, error: 'request_failed' });
  const walletSecret = crypto.randomBytes(24).toString('base64url');
  const claimRef = db.collection('publicGuestListClaims').doc(hash(eventId + '|' + phone.slice(-10)));
  const created = await db.runTransaction(async (tx) => {
    if ((await tx.get(claimRef)).exists) return false;
    tx.create(db.collection('guestlist').doc(ref), {
      eventId, name, phone, phoneNorm: phone.slice(-10), email, type, qty, partySize: qty,
      joinedAt: new Date().toISOString(), checkedIn: false, ref, id: ref, walletSecret,
    });
    tx.create(claimRef, { eventId, guestListRef: ref, createdAt: Date.now(), expiresAt: Date.now() + 31 * 86400000 });
    return true;
  });
  if (!created) return res.status(409).json({ ok: false, error: 'already_registered' });
  return res.status(201).json({ ok: true, ref, walletSecret });
});
const createWaitlistEntry = handler(async (req, res, db) => {
  const body = req.body || {};
  const eventId = cleanText(body.eventId, 100);
  const name = cleanText(body.name, 60);
  const phone = phoneNorm(body.phone);
  const email = cleanText(body.email, 120).toLowerCase();
  if (!eventId || name.length < 2 || !phone || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw new Error('invalid_request');
  }
  if (!(await throttle(db, req, phone))) return res.status(429).json({ ok: false, error: 'request_failed' });
  const claimRef = db.collection('publicWaitlistClaims').doc(hash(eventId + '|' + phone.slice(-10)));
  const id = 'wl_' + crypto.randomBytes(9).toString('base64url');
  const created = await db.runTransaction(async (tx) => {
    if ((await tx.get(claimRef)).exists) return false;
    tx.create(db.collection('waitlist').doc(id), {
      id, eventId, name, phone, phoneNorm: phone.slice(-10), email,
      joinedAt: new Date().toISOString(), notified: false,
    });
    tx.create(claimRef, { waitlistId: id, eventId, createdAt: Date.now(), expiresAt: Date.now() + 31 * 86400000 });
    return true;
  });
  if (!created) return res.status(409).json({ ok: false, error: 'already_registered' });
  return res.status(201).json({ ok: true, id });
});
const createWalletFeedback = handler(async (req, res, db) => {
  const body = req.body || {};
  const ctx = await walletContext(db, body.ref, body.secret);
  if (!(await throttleIp(db, req, 'wallet_feedback', 10))) return res.status(429).json({ ok: false, error: 'request_failed' });
  const inputRatings = body.ratings && typeof body.ratings === 'object' ? body.ratings : {};
  const ratings = {};
  ['food', 'ambience', 'hygiene', 'service'].forEach((key) => {
    const value = Number(inputRatings[key]);
    if (!Number.isInteger(value) || value < 1 || value > 5) throw new Error('invalid_request');
    ratings[key] = value;
  });
  const average = (ratings.food + ratings.ambience + ratings.hygiene + ratings.service) / 4;
  const feedbackRef = db.collection('customerFeedback').doc(
    hash(ctx.ref + '|' + actionKey(body.idempotencyKey)),
  );
  const feedback = {
    ratings,
    avgRating: Math.round(average * 10) / 10,
    allFourPlus: Object.values(ratings).every((value) => value >= 4),
    rating: Math.round(average),
    comment: cleanText(body.comment, 500),
    bookingRef: ctx.ref,
    submittedAt: new Date().toISOString(),
    source: 'customer_wallet',
  };
  const payloadHash = hash(JSON.stringify({ ratings, comment: feedback.comment }));
  const result = await db.runTransaction(async (tx) => {
    const existing = await tx.get(feedbackRef);
    if (existing.exists) {
      if (existing.data().payloadHash !== payloadHash) throw new Error('idempotency_conflict');
      return 'replay';
    }
    tx.create(feedbackRef, Object.assign({ payloadHash }, feedback));
    return 'created';
  });
  return res.status(result === 'created' ? 201 : 200).json({ ok: true, replay: result === 'replay' });
});

async function notificationBookingContext(db, refValue, secretValue, staffAuthorized) {
  const ref = String(refValue || '');
  const secret = String(secretValue || '');
  if (!/^[A-Za-z0-9_-]{6,100}$/.test(ref)) throw new Error('notification_unauthorized');
  const [coverDirect, bookingByRef, tableDirect, tableByRef, guestlistDirect] = await Promise.all([
    db.collection('covers').doc(ref).get(),
    firstBy(db, 'bookings', 'ref', ref),
    db.collection('tableReservations').doc(ref).get(),
    firstBy(db, 'tableReservations', 'bookingRef', ref),
    db.collection('guestlist').doc(ref).get(),
  ]);
  const cover = coverDirect.exists ? coverDirect : null;
  const booking = bookingByRef;
  const table = tableDirect.exists ? tableDirect : tableByRef;
  const guestlist = guestlistDirect.exists ? guestlistDirect : null;
  const candidates = [booking, table, cover, guestlist].filter(Boolean);
  if (!candidates.length) throw new Error('notification_unauthorized');
  if (!staffAuthorized && !candidates.some((snap) => walletCredentialValid(snap.data() || {}, secret))) {
    throw new Error('notification_unauthorized');
  }
  const data = Object.assign(
    {},
    cover ? cover.data() : {},
    table ? table.data() : {},
    guestlist ? guestlist.data() : {},
    booking ? booking.data() : {},
  );
  return { ref, data, kind: guestlist ? 'guestlist' : (table ? 'table' : 'booking') };
}

async function activeStaff(req, db) {
  const match = String(req.get('authorization') || '').match(/^Bearer ([^\s]+)$/);
  if (!match) return null;
  let claims;
  try {
    claims = await admin.auth().verifyIdToken(match[1]);
  } catch (_) {
    return null;
  }
  const staffId = cleanText(claims.staffId, 40);
  if (!staffId || claims.firebase?.sign_in_provider === 'anonymous') return null;
  const snap = await db.collection('posStaff').doc(staffId).get();
  if (!snap.exists) return null;
  const profile = snap.data() || {};
  if (profile.active === false) return null;
  const role = cleanText(profile.role || 'hostess', 30);
  if (claims.role && cleanText(claims.role, 30) !== role) return null;
  const profileVersion = Number(profile.authVersion || profile.claimsVersion || 0);
  const claimVersion = Number(claims.authVersion || claims.claimsVersion || 0);
  if (profileVersion && profileVersion !== claimVersion) return null;
  const allowedEmailRoles = new Set(['door', 'hostess', 'manager', 'admin', 'owner']);
  const rosterRoles = new Set([
    role,
    ...(Array.isArray(profile.roles) ? profile.roles.map((value) => cleanText(value, 30)) : []),
  ]);
  if (profile.mgr === true || profile.isManager === true) rosterRoles.add('manager');
  if (profile.boss === true || profile.isAdmin === true) rosterRoles.add('admin');
  if (profile.canDoor === true || profile.doorAccess === true) rosterRoles.add('door');
  const claimRoles = new Set([
    cleanText(claims.role, 30),
    ...(Array.isArray(claims.roles) ? claims.roles.map((value) => cleanText(value, 30)) : []),
  ]);
  if (claims.mgr === true) claimRoles.add('manager');
  if (claims.boss === true) claimRoles.add('admin');
  if (claims.canDoor === true || claims.doorAccess === true) claimRoles.add('door');
  if (![...allowedEmailRoles].some((allowedRole) => rosterRoles.has(allowedRole) && claimRoles.has(allowedRole))) {
    return null;
  }
  return { staffId, role };
}

function notificationClaimDecision(data, now = Date.now()) {
  if (data && data.status === 'sent') return 'replay';
  if (data && data.status === 'sending' && Number(data.leaseUntil || 0) > now) return 'in_progress';
  return 'send';
}

function notificationRequest(body) {
  const value = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (Object.keys(value).some((key) => !['bookingRef', 'walletSecret'].includes(key))
      || !/^[A-Za-z0-9_-]{6,100}$/.test(String(value.bookingRef || ''))) {
    throw new Error('invalid_request');
  }
  return { bookingRef: String(value.bookingRef), walletSecret: String(value.walletSecret || '') };
}

async function claimNotification(db, ref, channel) {
  const doc = db.collection('bookingNotificationClaims').doc(hash(ref + '|' + channel));
  const decision = await db.runTransaction(async (tx) => {
    const snap = await tx.get(doc);
    const result = notificationClaimDecision(snap.exists ? snap.data() : null);
    if (result === 'send') tx.set(doc, {
      bookingRefHash: hash(ref).slice(0, 16), channel, status: 'sending',
      leaseUntil: Date.now() + 120000, updatedAt: Date.now(),
    });
    return result;
  });
  return { doc, decision };
}

function notificationView(ctx) {
  const d = ctx.data;
  const name = cleanText(d.name || d.customerName || 'Guest', 60);
  const email = cleanText(d.email, 120).toLowerCase();
  // Event checkout stores the local number and country code separately.
  // Prefer the already-combined display value so Meta always receives E.164 digits.
  const phone = phoneNorm(d.phoneDisplay
    || ((d.phoneCC && d.phone) ? String(d.phoneCC) + String(d.phone) : (d.phone || d.customerPhone)));
  const eventTitle = cleanText(d.eventTitle || d.title || 'Tonight at H.O.D', 160);
  const date = cleanText(d.date || d.eventDate, 30);
  const arrival = cleanText(d.arrivalTime || d.time || 'FROM 8 PM', 30);
  const rawTableId = cleanText(d.tableId, 30);
  const tableType = cleanText(
    d.tableType
      || d.tableTier
      || (/VIP/i.test(rawTableId) ? 'vvip' : (/SQ/i.test(rawTableId) ? 'square' : (/^C\d+/i.test(rawTableId) ? 'round' : ''))),
    20,
  ).toLowerCase();
  const tableId = cleanText(d.tableId, 30);
  const floor = cleanText(d.floorLabel || ({ ground: 'Ground Floor', first: 'First Floor', rooftop: 'Rooftop' })[d.floor] || 'GROUND FLOOR', 50);
  const inferredQty = tableType === 'round' ? 4 : ((tableType === 'square' || tableType === 'vvip' || tableType === 'vip') ? 8 : 1);
  const rawQty = Number(d.partySize ?? d.qty ?? inferredQty);
  const qty = Number.isFinite(rawQty) && rawQty > 0 ? Math.min(20, Math.floor(rawQty)) : inferredQty;
  const amountValue = [d.total, d.amountDue, d.coverCharge, d.tablePrice, d.rateSnapshot?.rate, d.coverActivated]
    .find((value) => (typeof value === 'number' || (typeof value === 'string' && value.trim()))
      && Number.isFinite(Number(value)) && Number(value) >= 0);
  const total = Number(amountValue ?? 0);
  const isTable = !!(tableType || tableId || d.isTableBooking);
  const entryType = cleanText(d.entryType || 'stag', 30).toLowerCase();
  const paymentId = cleanText(d.paymentId, 100);
  const paymentStatus = cleanText(d.paymentStatus || d.paymentState, 30).toLowerCase();
  const unpaid = /^cash_pending_/.test(paymentId)
    || /^(pending|cash_pending|venue_due|pay_at_venue)$/.test(paymentStatus);
  const paidOnline = !unpaid && (/^pay_/.test(paymentId)
    || /^(paid|verified|captured)$/.test(paymentStatus)
    || d.paymentVerified === true);
  const venue = cleanText(d.eventVenue || d.venue || 'HOD — House of Dopamine, Koramangala', 160);
  return {
    name, email, phone, eventTitle, date, arrival, tableType, tableId, floor,
    qty, total, isTable, entryType, unpaid, paidOnline, venue,
  };
}

function emailDateLabel(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(value || '');
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(date);
}

function emailPhoneLabel(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (/^91\d{10}$/.test(digits)) {
    return '+91 ' + digits.slice(2, 7) + ' ' + digits.slice(7);
  }
  return value || '—';
}

function emailTicketSummary(ctx, v) {
  let ticketType = 'Entry ticket';
  if (ctx.kind === 'guestlist' || v.entryType.indexOf('guestlist') === 0) ticketType = 'Guest list';
  else if (v.isTable) {
    if (v.tableType === 'round') ticketType = 'Ground 4 Pax · Round';
    else if (v.tableType === 'square') ticketType = 'Ground 8 Pax · Square';
    else if (v.tableType === 'vvip' || v.tableType === 'vip') ticketType = 'VVIP 8 Pax';
    else ticketType = 'Table reservation';
  } else if (v.entryType === 'couple') ticketType = 'Couple cover';
  else if (v.entryType === 'group') ticketType = 'Group cover';
  else if (v.entryType === 'female' || v.entryType === 'ladies') ticketType = 'Ladies entry';
  else if (v.entryType === 'entryonly') ticketType = 'Entry only';
  else if (v.entryType === 'stag') ticketType = 'Stag cover';

  let paymentLabel = 'CONFIRMED';
  let paymentTone = '#23A094';
  if (v.unpaid && v.total > 0) {
    paymentLabel = 'PAY AT VENUE';
    paymentTone = '#F2C744';
  } else if (v.paidOnline) {
    paymentLabel = 'PAID ONLINE';
  } else if (v.total <= 0) {
    paymentLabel = 'NO PAYMENT REQUIRED';
  }

  let redeemability = 'No cover amount was charged for this booking.';
  if (v.entryType === 'entryonly') {
    redeemability = 'This is an entry-only ticket. The amount is not redeemable on food or drinks.';
  } else if (v.total > 0 && v.unpaid) {
    redeemability = 'Pay ₹' + Math.round(v.total).toLocaleString('en-IN')
      + ' at HOD. Once activated, the full amount is 100% redeemable on food & drinks (F&B).';
  } else if (v.total > 0) {
    redeemability = 'The full ₹' + Math.round(v.total).toLocaleString('en-IN')
      + ' is 100% redeemable on food & drinks (F&B).';
  } else if (ctx.kind === 'guestlist' || v.entryType.indexOf('guestlist') === 0) {
    redeemability = 'This guest-list confirmation has no redeemable cover balance.';
    if (/couple/.test(v.entryType)) redeemability += ' Couples enter free before 9 PM; applicable cover charges apply after 9 PM.';
    if (/ladies|female/.test(v.entryType)) redeemability += ' Ladies receive free entry throughout.';
  }
  return { ticketType, paymentLabel, paymentTone, redeemability };
}

function emailMessage(ctx) {
  const v = notificationView(ctx);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) throw new Error('notification_unavailable');
  const isGuestlist = ctx.kind === 'guestlist' || v.entryType.indexOf('guestlist') === 0;
  const walletUrl = isGuestlist || !ctx.data.walletSecret ? '' : 'https://hodclub.in/?wallet=' + encodeURIComponent(ctx.ref)
    + '&s=' + encodeURIComponent(String(ctx.data.walletSecret));
  const scanUrl = isGuestlist ? '' : 'https://hodclub.in/?verify=' + encodeURIComponent(ctx.ref);
  const qrUrl = scanUrl ? 'https://quickchart.io/qr?size=220&margin=1&ecLevel=H&text=' + encodeURIComponent(scanUrl) : '';
  const summary = emailTicketSummary(ctx, v);
  const subject = 'Booking confirmed — ' + v.eventTitle + ' · ' + ctx.ref;
  const amount = v.total > 0 ? '₹' + Math.round(v.total).toLocaleString('en-IN') : '₹0';
  const rows = [
    ['Guest name', v.name],
    ['Booking reference', ctx.ref],
    ['Ticket type', summary.ticketType],
    ['Number of guests', String(v.qty)],
    ['Event', v.eventTitle],
    ['Date', emailDateLabel(v.date)],
    ['Arrival', v.arrival],
    ['Venue', v.venue],
    ...(v.isTable ? [['Floor / table', [v.floor, v.tableId].filter(Boolean).join(' · ')]] : []),
    ['Phone', emailPhoneLabel(v.phone)],
    ['Booking amount', amount],
    ['Payment status', summary.paymentLabel],
  ];
  const detailRows = rows.map(([label, value], index) => (
    '<tr>'
      + '<td style="padding:12px 14px;border-bottom:' + (index === rows.length - 1 ? '0' : '1px solid #D9D9D2')
      + ';font:700 12px Arial,sans-serif;letter-spacing:.7px;text-transform:uppercase;color:#68685F;width:42%;vertical-align:top;">'
      + htmlEscape(label) + '</td>'
      + '<td style="padding:12px 14px;border-bottom:' + (index === rows.length - 1 ? '0' : '1px solid #D9D9D2')
      + ';font:700 14px Arial,sans-serif;color:#000;vertical-align:top;">' + htmlEscape(value || '—') + '</td>'
    + '</tr>'
  )).join('');
  const scanner = scanUrl ? (
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:18px;border:2px solid #000;background:#fff;">'
      + '<tr><td align="center" style="padding:24px 18px;">'
      + '<div style="font:900 12px Arial,sans-serif;letter-spacing:1.4px;text-transform:uppercase;color:#000;margin-bottom:12px;">Your entry scanner</div>'
      + '<img src="' + htmlEscape(qrUrl) + '" width="190" height="190" alt="Booking QR code" style="display:block;width:190px;height:190px;border:0;margin:0 auto 12px;">'
      + '<div style="font:700 13px Arial,sans-serif;line-height:1.5;color:#000;">Show this QR to the HOD team at the entrance.</div>'
      + '<div style="font:700 12px Arial,sans-serif;color:#68685F;margin-top:7px;">If scanning is unavailable, quote <strong style="color:#000;">' + htmlEscape(ctx.ref) + '</strong>.</div>'
      + '</td></tr></table>'
  ) : '';
  const walletButton = walletUrl ? (
    '<table role="presentation" cellspacing="0" cellpadding="0" style="margin:20px auto 0;"><tr><td bgcolor="#FF90E8" style="border:2px solid #000;">'
      + '<a href="' + htmlEscape(walletUrl) + '" style="display:block;padding:14px 24px;font:900 13px Arial,sans-serif;letter-spacing:.7px;text-transform:uppercase;text-decoration:none;color:#000;">Open secure ticket &amp; wallet</a>'
      + '</td></tr></table>'
  ) : '';
  const htmlContent = '<!doctype html><html><body style="margin:0;padding:0;background:#F4F4F0;color:#000;">'
    + '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F4F4F0;"><tr><td align="center" style="padding:28px 12px;">'
    + '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;border:2px solid #000;background:#fff;">'
    + '<tr><td style="padding:24px;background:#000;color:#fff;">'
    + '<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>'
    + '<td style="font:900 24px Arial,sans-serif;letter-spacing:-.5px;">HOD <span style="color:#FF90E8;">/</span></td>'
    + '<td align="right"><span style="display:inline-block;padding:7px 10px;border:1px solid #fff;font:900 10px Arial,sans-serif;letter-spacing:1px;text-transform:uppercase;color:#fff;">Booking confirmed</span></td>'
    + '</tr></table></td></tr>'
    + '<tr><td style="padding:28px 24px 12px;">'
    + '<div style="font:900 28px Arial,sans-serif;line-height:1.12;color:#000;">You’re on the list, ' + htmlEscape(v.name) + '.</div>'
    + '<div style="margin-top:10px;font:400 15px Arial,sans-serif;line-height:1.55;color:#4B4B45;">Your booking is confirmed. Keep this email ready when you arrive.</div>'
    + '<div style="margin-top:18px;"><span style="display:inline-block;padding:9px 12px;border:2px solid #000;background:' + summary.paymentTone
    + ';font:900 11px Arial,sans-serif;letter-spacing:1px;color:#000;">' + htmlEscape(summary.paymentLabel) + '</span></div>'
    + '</td></tr>'
    + '<tr><td style="padding:12px 24px 6px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:2px solid #000;background:#F4F4F0;">'
    + detailRows + '</table></td></tr>'
    + '<tr><td style="padding:12px 24px 0;"><div style="border:2px solid #000;background:#FFF6A6;padding:16px;">'
    + '<div style="font:900 11px Arial,sans-serif;letter-spacing:1px;text-transform:uppercase;margin-bottom:6px;">What your ticket includes</div>'
    + '<div style="font:700 14px Arial,sans-serif;line-height:1.55;">' + htmlEscape(summary.redeemability) + '</div>'
    + '</div>' + scanner + walletButton + '</td></tr>'
    + '<tr><td style="padding:24px;text-align:center;">'
    + '<div style="font:700 13px Arial,sans-serif;line-height:1.55;color:#000;">Need help? Call or WhatsApp <a href="tel:+919686444906" style="color:#000;font-weight:900;">+91 96864 44906</a>.</div>'
    + '<div style="margin-top:12px;font:700 10px Arial,sans-serif;letter-spacing:1px;text-transform:uppercase;color:#77776F;">House of Dopamine · Koramangala, Bengaluru</div>'
    + '</td></tr></table></td></tr></table></body></html>';
  return { to: v.email, toName: v.name, subject, htmlContent };
}

function whatsappMessage(ctx) {
  const v = notificationView(ctx);
  if (!v.phone) throw new Error('notification_unavailable');
  const link = 'https://hodclub.in/?wallet=' + encodeURIComponent(ctx.ref)
    + '&s=' + encodeURIComponent(String(ctx.data.walletSecret || ''));
  if (v.isTable) {
    return {
      to: v.phone, template: 'booking_confirmed',
      params: [
        v.name, v.date, v.arrival,
        (v.tableId || (v.tableType === 'vip' ? 'VVIP TABLE FOR 6' : 'TABLE FOR 4')) + ' (' + v.floor + ')',
        String(v.qty), link,
      ],
    };
  }
  if (v.entryType.indexOf('guestlist') === 0) throw new Error('notification_unavailable');
  const payment = v.unpaid ? 'unpaid' : 'paid';
  const amount = String(Math.round(v.total));
  if (v.entryType === 'group') {
    return {
      to: v.phone, template: 'ticket_door_' + payment + '_v1',
      params: [v.name, v.eventTitle, v.date, 'GROUP', String(v.qty), amount, ctx.ref, link],
    };
  }
  if (v.entryType === 'entryonly') {
    return {
      to: v.phone, template: 'entry_only_' + payment,
      params: [v.name, v.eventTitle, v.date, String(v.qty), amount, link],
    };
  }
  const tier = v.entryType === 'couple' ? 'COUPLE' : (v.entryType === 'female' || v.entryType === 'ladies') ? 'LADIES' : 'STAG';
  return {
    to: v.phone, template: 'ticket_door_' + payment + '_v1',
    params: [v.name, v.eventTitle, v.date, tier, String(v.qty), amount, ctx.ref, link],
  };
}

async function sendZeptoMail(message) {
  const configuredToken = String(process.env.ZEPTOMAIL_SEND_TOKEN || '').trim();
  if (!configuredToken) throw new Error('provider_unavailable');
  const authorization = /^Zoho-enczapikey\s+/i.test(configuredToken)
    ? configuredToken
    : 'Zoho-enczapikey ' + configuredToken;
  const response = await fetch('https://api.zeptomail.in/v1.1/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: authorization },
    body: JSON.stringify({
      from: { address: 'noreply@hodclub.in', name: 'HOD — House of Dopamine' },
      to: [{ email_address: { address: message.to, name: message.toName } }],
      subject: message.subject,
      htmlbody: message.htmlContent,
    }),
  });
  if (!response.ok) {
    let detail = {};
    try { detail = await response.json(); } catch (_) { /* response was not JSON */ }
    const providerError = detail && detail.error && typeof detail.error === 'object' ? detail.error : {};
    console.error('Meta template rejected', {
      status: response.status,
      code: providerError.code || null,
      subcode: providerError.error_subcode || null,
      type: providerError.type || null,
    });
    throw new Error('provider_rejected');
  }
}

async function sendMetaTemplate(message) {
  const token = process.env.META_WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) throw new Error('provider_unavailable');
  const response = await fetch('https://graph.facebook.com/v21.0/' + encodeURIComponent(phoneId) + '/messages', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', to: message.to, type: 'template',
      template: {
        name: message.template, language: { code: 'en' },
        components: [{ type: 'body', parameters: message.params.map((text) => ({ type: 'text', text: String(text) })) }],
      },
    }),
  });
  if (!response.ok) {
    let detail = {};
    try { detail = await response.json(); } catch (_) { /* response was not JSON */ }
    const providerError = detail && detail.error && typeof detail.error === 'object' ? detail.error : {};
    console.error('Meta template rejected', {
      template: message.template, status: response.status,
      code: providerError.code || null, subcode: providerError.error_subcode || null,
      type: providerError.type || null,
    });
    throw new Error('provider_rejected');
  }
}

async function deliverBookingWhatsApp(db, bookingRef, walletSecret) {
  const ctx = await notificationBookingContext(db, bookingRef, walletSecret, false);
  const message = whatsappMessage(ctx);
  const claim = await claimNotification(db, ctx.ref, 'whatsapp');
  if (claim.decision !== 'send') return claim.decision;
  try {
    await sendMetaTemplate(message);
    await claim.doc.set({ status: 'sent', sentAt: Date.now(), leaseUntil: 0 }, { merge: true });
    console.log('booking notification sent', {
      channel: 'whatsapp', bookingRefHash: hash(ctx.ref).slice(0, 16),
    });
    return 'sent';
  } catch (error) {
    await claim.doc.set({ status: 'failed', leaseUntil: 0, updatedAt: Date.now() }, { merge: true });
    throw error;
  }
}

function messagingHandler(channel, buildMessage, sendProvider, options) {
  return handler(async (req, res, db) => {
    let body;
    try {
      body = notificationRequest(req.body);
    } catch (_) {
      return res.status(400).json({ ok: false, error: 'request_rejected' });
    }
    const staff = channel === 'email' ? await activeStaff(req, db) : null;
    if (req.get('authorization') && !staff) {
      return res.status(401).json({ ok: false, error: 'request_rejected' });
    }
    if (!staff && !body.walletSecret) {
      return res.status(401).json({ ok: false, error: 'request_rejected' });
    }
    if (!(await throttleIp(db, req, 'notification_' + channel, staff ? 240 : 60))) {
      return res.status(429).json({ ok: false, error: 'request_failed' });
    }
    let ctx;
    try {
      ctx = await notificationBookingContext(db, body.bookingRef, body.walletSecret, !!staff);
    } catch (_) {
      return res.status(403).json({ ok: false, error: 'request_rejected' });
    }
    let message;
    try {
      message = buildMessage(ctx);
    } catch (_) {
      return res.status(422).json({ ok: false, error: 'notification_unavailable' });
    }
    const claim = await claimNotification(db, ctx.ref, channel);
    if (claim.decision !== 'send') return res.json({ ok: true, replay: true });
    try {
      await sendProvider(message);
      await claim.doc.set({ status: 'sent', sentAt: Date.now(), leaseUntil: 0 }, { merge: true });
      console.log('booking notification sent', { channel, bookingRefHash: hash(ctx.ref).slice(0, 16) });
      return res.json({ ok: true, replay: false });
    } catch (_) {
      await claim.doc.set({ status: 'failed', leaseUntil: 0, updatedAt: Date.now() }, { merge: true });
      console.error('booking notification failed', { channel, bookingRefHash: hash(ctx.ref).slice(0, 16), category: 'provider_failed' });
      return res.status(502).json({ ok: false, error: 'notification_failed' });
    }
  }, options);
}

const sendBookingEmailSecure = messagingHandler(
  'email', emailMessage, sendZeptoMail, { secrets: ['ZEPTOMAIL_SEND_TOKEN'] },
);
const sendBookingWhatsApp = messagingHandler(
  'whatsapp', whatsappMessage, sendMetaTemplate,
  { secrets: ['META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID'] },
);

module.exports = {
  publicEvents,
  tableAvailability,
  createTableReservation,
  walletProjection,
  walletOrder,
  walletAction,
  walletCreateRechargeOrder,
  walletVerifyRecharge,
  walletCreateBillOrder,
  walletVerifyBillPayment,
  createPublicBooking,
  createGuestListEntry,
  createWaitlistEntry,
  createWalletFeedback,
  sendBookingEmailSecure,
  sendBookingWhatsApp,
  _test: {
    validateReservation, validatePublicBooking, fittingTables, timeMinutes, phoneNorm, applyCors,
    projectWallet, projectLegacyWallet, hasSlotCollision, actionKey, billAmount,
    billFingerprint, walletBillFingerprint, billOrderClaimDecision, billPaymentDecision,
    walletCredentialValid, linkedTableCanRepairCover, linkedBookingCanRepairCover, throttleCredential,
    creditedBalance, notificationClaimDecision, notificationRequest, isWeekendEventDate,
    tableTypeFor, trustedGroundTablePrice, trustedReservationPrice, projectPublicEvent,
    projectPublicEventMusic, projectPublicEventReels,
    publicPaymentClaim, publicPaymentClaimMatches,
    notificationBookingContext, activeStaff, emailMessage, whatsappMessage, FLOORS, MAX_IP, MAX_PHONE,
  },
};