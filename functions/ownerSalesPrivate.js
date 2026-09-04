'use strict';

// Private, summary-only owner sales endpoint.  The live functions index must
// initialize firebase-admin before it imports this module.
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const crypto = require('crypto');

const REGION = 'asia-south1';
const CONFIG_COLLECTION = 'private_config';
const CONFIG_DOCUMENT = 'owner_sales_link';
const VENUE_SCHEMA = 16;
const GST_SCHEMA = 19;
const TOKEN_BYTES = 32;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_DAYS = 62;
const STALE_AFTER_MS = 15 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 60;
const rateBuckets = new Map();

const VENUE_FIELDS = [
  'netSales', 'grossSales', 'tableNet', 'tableGross', 'barNet', 'barGross',
  'openNet', 'openGross', 'openOrders', 'compNet', 'compGross', 'ncBillDueNet',
  'settledOrders', 'settledGuests', 'settledBase', 'settledDiscount', 'settledNet', 'settledTotal',
  'settledSC', 'settledTax', 'settledFood', 'settledDrink',
  'serviceCharge', 'tax', 'discount', 'inhouseDiscount', 'aggregatorDiscount',
  'foodSales', 'drinkSales', 'orders', 'guests', 'entryCollected',
  'coverChargesAtDoor', 'recharges', 'redeemed', 'notRedeemed', 'walletOffBills',
  'ncComp', 'ncDiscount', 'ncWaived', 'ncDue', 'ncOwner', 'ncLadies',
  'ncBillDueBilled', 'ncBillDueOutstanding',
];
const TENDER_FIELDS = ['wallet', 'cash', 'card', 'upi', 'online', 'aggregator', 'comp', 'other'];
const GST_FIELDS = ['subtotal', 'discount', 'sc', 'cgst', 'sgst', 'taxable', 'exempt', 'roundOff', 'total', 'invoiceCount', 'food', 'drink'];
const GST_MODES = ['Cash', 'Card', 'UPI', 'Prepaid', 'Swiggy', 'Zomato', 'EazyDiner', 'Magicpin', 'Bill Due'];
const AGGREGATOR_PLATFORMS = ['zomato', 'swiggy', 'eazydiner', 'other'];
const AGGREGATOR_FIELDS = ['gross', 'disc', 'net'];
const DEPARTMENT_KEYS = ['FOOD', 'LIQUOR', 'NAB', 'SMOKE', 'Others'];
const DEPARTMENT_FIELDS = ['qty', 'base', 'net'];

function setHeaders(res) {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}
function generateToken() {
  return crypto.randomBytes(TOKEN_BYTES).toString('base64url');
}
function validToken(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return false;
  try {
    return Buffer.from(token, 'base64url').length === TOKEN_BYTES
      && Buffer.from(token, 'base64url').toString('base64url') === token;
  } catch { return false; }
}
function safeEqualHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const aa = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return aa.length === bb.length && aa.length > 0 && crypto.timingSafeEqual(aa, bb);
}
function timestampMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  if (value && typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value === 'string') return Date.parse(value);
  return NaN;
}
function nightSettledAtMs(night) {
  const [year, month, day] = night.split('-').map(Number);
  // Noon IST at the end of the following operational day, then 24h grace.
  return Date.UTC(year, month - 1, day + 1, 6, 30, 0) + 24 * 60 * 60 * 1000;
}
function validYmd(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function rangeNights(start, end) {
  if (!validYmd(start) || !validYmd(end) || start > end) return null;
  const out = [];
  const cursor = new Date(`${start}T00:00:00.000Z`);
  const last = new Date(`${end}T00:00:00.000Z`);
  while (cursor <= last && out.length <= MAX_DAYS) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out.length <= MAX_DAYS ? out : null;
}
function numeric(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
function allowlistedVenue(data) {
  const out = {};
  for (const key of VENUE_FIELDS) out[key] = numeric(data && data[key]);
  out.pay = {};
  const pay = data && data.pay;
  for (const key of TENDER_FIELDS) out.pay[key] = numeric(pay && pay[key]);
  out.aggByPlatform = {};
  const platforms = data && data.aggByPlatform;
  for (const platform of AGGREGATOR_PLATFORMS) {
    out.aggByPlatform[platform] = {};
    const source = platforms && platforms[platform];
    for (const key of AGGREGATOR_FIELDS) out.aggByPlatform[platform][key] = numeric(source && source[key]);
  }
  return out;
}
function allowlistedGst(data) {
  const out = {};
  for (const key of GST_FIELDS) out[key] = numeric(data && data[key]);
  out.byMode = {};
  const modes = data && data.byMode;
  for (const key of GST_MODES) out.byMode[key] = numeric(modes && modes[key]);
  out.dept = {};
  const dept = data && data.dept;
  for (const department of DEPARTMENT_KEYS) {
    out.dept[department] = {};
    const source = dept && dept[department];
    for (const key of DEPARTMENT_FIELDS) out.dept[department][key] = numeric(source && source[key]);
  }
  return out;
}
function emptyTotals() {
  return { venue: allowlistedVenue({}), gst: allowlistedGst({}) };
}
function addNumericTree(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'number') target[key] += value;
    else if (value && typeof value === 'object') addNumericTree(target[key], value);
  }
}
function aggregate(rows) {
  const total = emptyTotals();
  for (const row of rows) {
    addNumericTree(total.venue, row.venue);
    addNumericTree(total.gst, row.gst);
  }
  return total;
}
function summaryStatus(night, venue, gst, now) {
  if (!venue || !gst || Number(venue._schema) !== VENUE_SCHEMA || Number(gst._schema) !== GST_SCHEMA) {
    return { usable: false, reason: 'missing' };
  }
  const venueAt = timestampMs(venue._computedAt || venue._at);
  const gstAt = timestampMs(gst._at || gst._computedAt);
  const settledAt = nightSettledAtMs(night);
  // A moving snapshot may be useful for tonight, but it can never silently
  // age into a verified historical record. The authenticated Boss dashboard
  // must recompute and publish a final snapshot from the source engines.
  if (now >= settledAt && (venue._provisional === true || gst._provisional === true)) {
    return { usable: false, reason: 'rebuilding' };
  }
  if (now >= settledAt && (!Number.isFinite(venueAt) || !Number.isFinite(gstAt)
    || venueAt < settledAt || gstAt < settledAt)) return { usable: false, reason: 'rebuilding' };
  // The row is only as fresh as its older half: a new Venue snapshot must not
  // hide a stale GST snapshot (or vice versa).
  const oldest = Math.min(venueAt, gstAt);
  return {
    usable: true,
    provisional: now < settledAt,
    stale: !Number.isFinite(oldest) || now - oldest > STALE_AFTER_MS,
  };
}
function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (forwarded || req.ip || 'unknown').slice(0, 64);
}
function takeRateLimit(hash, ip, now = Date.now()) {
  const key = `${hash}:${ip}`;
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.startedAt >= RATE_WINDOW_MS) {
    rateBuckets.set(key, { startedAt: now, count: 1 });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= RATE_MAX;
}
async function callerClaims(req) {
  const match = String(req.headers.authorization || '').match(/^Bearer (.+)$/);
  if (!match) return null;
  try { return await admin.auth().verifyIdToken(match[1]); } catch { return null; }
}
async function boundedDocs(db, collection, start, end) {
  const id = admin.firestore.FieldPath.documentId();
  const snap = await db.collection(collection).orderBy(id).startAt(start).endAt(end).get();
  return new Map(snap.docs.map((doc) => [doc.id, doc.data()]));
}

exports.ownerSalesLinkAdmin = functions.region(REGION).https.onRequest(async (req, res) => {
  setHeaders(res);
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'invalid_input' });
  try {
    const caller = await callerClaims(req);
    if (!caller || caller.boss !== true) return res.status(403).json({ ok: false, reason: 'forbidden' });
    const action = String((req.body || {}).action || '');
    if (!['get', 'create', 'rotate', 'revoke'].includes(action)) return res.status(400).json({ ok: false, reason: 'invalid_input' });
    const ref = admin.firestore().collection(CONFIG_COLLECTION).doc(CONFIG_DOCUMENT);
    const existing = await ref.get();
    const data = existing.exists ? existing.data() : {};
    if (action === 'get') return res.json({ ok: true, active: data.revoked !== true && typeof data.tokenHash === 'string' });
    if (action === 'revoke') {
      await ref.set({ revoked: true, revokedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      return res.json({ ok: true, active: false });
    }
    const token = generateToken();
    await ref.set({
      tokenHash: tokenHash(token), revoked: false,
      createdAt: action === 'create' ? admin.firestore.FieldValue.serverTimestamp() : (data.createdAt || admin.firestore.FieldValue.serverTimestamp()),
      rotatedAt: action === 'rotate' ? admin.firestore.FieldValue.serverTimestamp() : null,
    }, { merge: true });
    return res.json({ ok: true, active: true, token }); // Raw secret is intentionally returned only here.
  } catch (error) {
    console.error('ownerSalesLinkAdmin error', error);
    return res.status(500).json({ ok: false, reason: 'error' });
  }
});

exports.ownerSalesSummary = functions.region(REGION).https.onRequest(async (req, res) => {
  setHeaders(res);
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'invalid_input' });
  const token = (String(req.headers.authorization || '').match(/^Bearer (.+)$/) || [])[1];
  const hash = validToken(token) ? tokenHash(token) : null;
  try {
    const config = await admin.firestore().collection(CONFIG_COLLECTION).doc(CONFIG_DOCUMENT).get();
    const configData = config.exists ? config.data() : {};
    if (!hash || configData.revoked === true || !safeEqualHash(hash, configData.tokenHash)) {
      return res.status(401).json({ ok: false, reason: 'unauthorized' });
    }
    if (!takeRateLimit(hash, clientIp(req))) return res.status(429).json({ ok: false, reason: 'rate_limited' });
    const body = req.body || {};
    const nights = rangeNights(body.start, body.end);
    if (!nights) return res.status(400).json({ ok: false, reason: 'invalid_input' });
    const db = admin.firestore();
    const [venues, gsts] = await Promise.all([
      boundedDocs(db, 'daily_summaries', nights[0], nights[nights.length - 1]),
      boundedDocs(db, 'gst_night_summaries', nights[0], nights[nights.length - 1]),
    ]);
    const now = Date.now();
    const rows = [];
    const missing = [];
    const rebuilding = [];
    for (const night of nights) {
      const status = summaryStatus(night, venues.get(night), gsts.get(night), now);
      if (!status.usable) {
        (status.reason === 'rebuilding' ? rebuilding : missing).push(night);
        continue;
      }
      rows.push({ night, venue: allowlistedVenue(venues.get(night)), gst: allowlistedGst(gsts.get(night)), provisional: status.provisional, stale: status.stale });
    }
    return res.json({ ok: true, nights: rows, totals: aggregate(rows), missingNights: missing, rebuildingNights: rebuilding, generatedAt: new Date(now).toISOString() });
  } catch (error) {
    console.error('ownerSalesSummary error', error);
    return res.status(500).json({ ok: false, reason: 'error' });
  }
});

exports.__test = { tokenHash, generateToken, validToken, safeEqualHash, rangeNights, allowlistedVenue, allowlistedGst, summaryStatus, nightSettledAtMs, aggregate, takeRateLimit, VENUE_SCHEMA, GST_SCHEMA };