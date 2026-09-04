// ════════════════════════════════════════════════════════════════════════
// HOD — MY BOOKINGS: SERVER-SIDE PHONE LOOKUP  (Phase 2 — read-cost + privacy)
// ────────────────────────────────────────────────────────────────────────
//
// THE PROBLEM (before this drop):
//   The customer "My Bookings" page looked a guest up by downloading, into
//   the BROWSER, every recent doc from three collections and then filtering
//   client-side by the last 10 digits of the phone:
//     • bookings           — orderBy bookedAt desc LIMIT 200
//     • tableReservations  — where date >= today-90d  (NO limit)
//     • guestlist          — orderBy joinedAt desc LIMIT 300
//   So EVERY "Find My Bookings" tap:
//     (a) cost hundreds of Firestore reads, and
//     (b) shipped OTHER guests' names / phones / emails to the device
//         (they were filtered out only AFTER arriving in the browser).
//
// THE FIX (this file):
//   1. `myBookingsLookup` (HTTP) — the browser now POSTs just { phone }.
//      The server runs THREE indexed equality queries on a normalized
//      `phoneNorm` field (last 10 digits) and returns ONLY that phone's
//      docs. Reads drop from hundreds to a small handful, and no other
//      guest's data ever leaves the database.
//
//   2. Three `onDocumentWritten` triggers keep `phoneNorm` in sync on
//      bookings / tableReservations / guestlist. They derive it from
//      `phone || customerPhone` (tableReservations is written with
//      `phone` by the customer site but `customerPhone` by POS/Door),
//      so NO POS deploy is needed — the server owns normalization for
//      every write path. Loop-guarded (skip when already correct).
//
//   3. `backfillMyBookingsPhone` (HTTP, token-guarded) — a ONE-TIME
//      pass that stamps `phoneNorm` onto pre-existing docs (the triggers
//      only fire on writes made AFTER deploy). Idempotent: skips any doc
//      already carrying the correct value.
//
// FAIL-CLOSED PRIVACY:
//   - any lookup/query/OTP failure returns one generic error and no records.
//   - the customer site never falls back to direct raw collection reads.
//   - triggers swallow their own errors (a normalization miss must never
//     block a real booking/table/guestlist write).
//
// SAFETY:
//   - READ-ONLY w.r.t. money. No coverBalance / payment / tab field is
//     ever touched. The only field this code writes anywhere is the
//     derived `phoneNorm` string.
//   - `phoneNorm` equality needs only Firestore's automatic single-field
//     index — NO composite index, NO manual console step.
//
// WHERE THIS FILE GOES — see DEPLOY-MYBOOKINGS-LOOKUP.md
// ════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
const crypto = require('crypto');
const { onRequest } = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { lookupThrottle } = require('./my-bookings-throttle'); // 🔒 VAPT #2
const publicReservations = require('./public-reservations');

if (!admin.apps.length) admin.initializeApp();

const REGION = 'asia-south1';

// Normalize any phone-ish value to its last 10 digits. Returns '' when
// there are fewer than 10 digits (junk / partial) — such a value can never
// be the target of a 10-digit lookup, so we simply don't index it. This is
// EXACTLY the matching semantics the old client used:
//   (storedPhoneDigits).endsWith(query10)  ===  storedPhoneDigits.slice(-10) === query10
function normPhone(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}
// Staged App Check: current production tokens are verified, while a missing
// token remains accepted until telemetry confirms all supported WebViews.
async function stagedAppCheck(req) {
  const token = String(req.get('X-Firebase-AppCheck') || '');
  if (!token) return true;
  try {
    await admin.appCheck().verifyToken(token);
    return true;
  } catch (_) {
    return false;
  }
}

// ════════════════════════════════════════════════════════════════════
// 0) 🔒 VAPT #2 (full close) — WhatsApp OTP gate for booking lookups.
//    `myBookingsRequestOtp` WhatsApps a 6-digit code (Meta AUTHENTICATION
//    template `booking_lookup_otp`, already approved) to the number being
//    looked up. `myBookingsLookup` then REQUIRES a valid code — so only
//    someone holding the phone can see its bookings.
//    Reuses the exact send pattern + secrets from managerOtp.js
//    (WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID).
//    Storage: myBookingsOtps/{phone10} — hash only, never the plain code.
//    A verified code stays valid for its full 10-minute life (multi-use)
//    so a guest re-checking a minute later isn't re-challenged; 6 wrong
//    tries burns it.
// ════════════════════════════════════════════════════════════════════
const OTP_TEMPLATE = 'booking_lookup_otp';
const OTP_TTL_MS = 10 * 60 * 1000;      // codes live 10 minutes
const OTP_COLLECTION = 'myBookingsOtps';
const OTP_SEND_COOLDOWN_MS = 45 * 1000; // double-tap guard: reuse live code
const OTP_MAX_ATTEMPTS = 6;             // wrong tries before the code burns

function otpSha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function otpNormalise91(p) {
  const digits = String(p || '').replace(/\D/g, '');
  if (digits.length === 10) return '91' + digits;
  return digits;
}

// Same shape as managerOtp.js sendOtpTemplate — AUTHENTICATION templates
// need the code in BOTH the body param and the copy-code button param.
async function otpSendTemplate(token, phoneNumberId, phone10, code) {
  const recipient = otpNormalise91(phone10);
  if (recipient.length < 10) return false;
  const url = `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`;
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: recipient,
        type: 'template',
        template: {
          name: OTP_TEMPLATE,
          language: { code: 'en' },
          components: [
            { type: 'body', parameters: [{ type: 'text', text: String(code) }] },
            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(code) }] },
          ],
        },
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.warn('[myBookingsRequestOtp] Meta API error', { status: r.status, err: (data && data.error) || {} });
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[myBookingsRequestOtp] send threw', e && e.message);
    return false;
  }
}

exports.myBookingsRequestOtp = onRequest(
  {
    region: REGION,
    cors: ['https://hodclub.in', 'https://www.hodclub.in'],
    timeoutSeconds: 30,
    memory: '256MiB',
    maxInstances: 10,
    secrets: ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID'],
  },
  async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return res.status(204).send('');
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
      if (!(await stagedAppCheck(req))) return res.status(403).json({ ok: false, error: 'request_failed' });

      const phone10 = normPhone((req.body || {}).phone);
      if (!phone10) return res.status(400).json({ ok: false, error: 'request_failed' });

      const db = admin.firestore();

      // 🔒 shares the same anti-enumeration budget as the lookup itself
      const throttle = await lookupThrottle(db, req, phone10);
      if (throttle.blocked) {
        return res.status(429).json({ ok: false, error: 'request_failed', retryAfterSec: throttle.retryAfterSec });
      }

      const now = Date.now();
      const otpRef = db.collection(OTP_COLLECTION).doc(phone10);

      // Double-tap / cost guard: if a live code was sent moments ago, don't
      // send another WhatsApp — the guest already has a valid code in hand.
      try {
        const snap = await otpRef.get();
        if (snap.exists) {
          const d = snap.data() || {};
          if (now - Number(d.lastSentAt || 0) < OTP_SEND_COOLDOWN_MS && now < Number(d.expiresAt || 0)) {
            return res.json({ ok: true, reused: true });
          }
        }
      } catch (e) {
        console.warn('[myBookingsRequestOtp] cooldown read failed (non-fatal)', e && e.message);
      }

      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      await otpRef.set({
        otpHash: otpSha256(code),
        createdAt: now,
        expiresAt: now + OTP_TTL_MS,
        attempts: 0,
        lastSentAt: now,
      });

      const token = process.env.WHATSAPP_ACCESS_TOKEN;
      const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
      if (!token || !phoneNumberId) {
        console.error('[myBookingsRequestOtp] WhatsApp secrets missing');
        return res.status(500).json({ ok: false, error: 'request_failed' });
      }
      const sent = await otpSendTemplate(token, phoneNumberId, phone10, code);
      if (!sent) return res.status(502).json({ ok: false, error: 'request_failed' });

      return res.json({ ok: true });
    } catch (e) {
      console.error('[myBookingsRequestOtp] request failed');
      return res.status(500).json({ ok: false, error: 'request_failed' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════
// 1) myBookingsLookup — the browser POSTs { phone }; we return that
//    phone's docs from all three collections. Shape mirrors what the
//    old client built ({ id, ...data } per doc) so the page renders
//    identically.
//    Resp: { ok:true, bookings:[…], tables:[…], guestlist:[…] }
// ════════════════════════════════════════════════════════════════════
exports.myBookingsLookup = onRequest(
  { region: REGION, cors: ['https://hodclub.in', 'https://www.hodclub.in'], timeoutSeconds: 30, memory: '256MiB', maxInstances: 10 },
  async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return res.status(204).send('');
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
      if (!(await stagedAppCheck(req))) return res.status(403).json({ ok: false, error: 'lookup_failed' });

      const phone10 = normPhone((req.body || {}).phone);
      if (!phone10) return res.status(400).json({ ok: false, error: 'lookup_failed' });

      const db = admin.firestore();

      // 🔒 VAPT #2 — anti-enumeration rate limit (30/hr per IP, 12/hr per phone)
      const throttle = await lookupThrottle(db, req, phone10);
      if (throttle.blocked) {
        return res.status(429).json({ ok: false, error: 'lookup_failed', retryAfterSec: throttle.retryAfterSec });
      }

      // 🔒 VAPT #2 (full close) — require a valid WhatsApp OTP for this phone.
      // A verified code stays usable until its 10-min expiry (multi-use), so a
      // guest whose 5-min client cache lapsed isn't re-challenged immediately.
      const otpCode = String((req.body || {}).code || '').replace(/\D/g, '');
      if (otpCode.length !== 6) {
        return res.status(401).json({ ok: false, error: 'lookup_failed' });
      }
      const otpRef = db.collection(OTP_COLLECTION).doc(phone10);
      const otpCheck = await db.runTransaction(async (tx) => {
        const snap = await tx.get(otpRef);
        if (!snap.exists) return { ok: false, reason: 'not_found' };
        const d = snap.data() || {};
        if (Date.now() > Number(d.expiresAt || 0)) return { ok: false, reason: 'expired' };
        if (Number(d.attempts || 0) >= OTP_MAX_ATTEMPTS) return { ok: false, reason: 'too_many_attempts' };
        if (otpSha256(otpCode) !== d.otpHash) {
          tx.update(otpRef, { attempts: Number(d.attempts || 0) + 1 });
          return { ok: false, reason: 'mismatch' };
        }
        if (!d.verifiedAt) tx.update(otpRef, { verifiedAt: Date.now() });
        return { ok: true };
      });
      if (!otpCheck.ok) {
        return res.status(401).json({ ok: false, error: 'lookup_failed' });
      }

      async function q(coll) {
        const snap = await db.collection(coll).where('phoneNorm', '==', phone10).get();
        const arr = [];
        snap.forEach((d) => arr.push(Object.assign({ id: d.id }, d.data())));
        return arr;
      }

      const [bookings, tables, guestlist] = await Promise.all([
        q('bookings'), q('tableReservations'), q('guestlist'),
      ]);

      return res.json({ ok: true, bookings, tables, guestlist });
    } catch (e) {
      console.error('[myBookingsLookup] request failed');
      return res.status(500).json({ ok: false, error: 'lookup_failed' });
    }
  }
);

exports.tableAvailability = publicReservations.tableAvailability;
exports.createTableReservation = publicReservations.createTableReservation;
exports.walletProjection = publicReservations.walletProjection;
exports.walletOrder = publicReservations.walletOrder;
exports.walletAction = publicReservations.walletAction;
exports.walletCreateRechargeOrder = publicReservations.walletCreateRechargeOrder;
exports.walletVerifyRecharge = publicReservations.walletVerifyRecharge;
exports.walletCreateBillOrder = publicReservations.walletCreateBillOrder;
exports.walletVerifyBillPayment = publicReservations.walletVerifyBillPayment;
exports.createPublicBooking = publicReservations.createPublicBooking;
exports.createGuestListEntry = publicReservations.createGuestListEntry;
exports.createWaitlistEntry = publicReservations.createWaitlistEntry;
exports.createWalletFeedback = publicReservations.createWalletFeedback;
exports.sendBookingEmailSecure = publicReservations.sendBookingEmailSecure;
exports.sendBookingWhatsApp = publicReservations.sendBookingWhatsApp;

// ════════════════════════════════════════════════════════════════════
// 2) phoneNorm triggers — keep the lookup key in sync on every write to
//    bookings / tableReservations / guestlist, from ANY source (customer
//    site, POS, Door, captain). Derives from phone || customerPhone.
//    Loop-guarded: if phoneNorm is already correct we return WITHOUT a
//    write, so the self-write this performs fires the trigger at most
//    once more and then stops. A no-op invocation does ZERO Firestore
//    I/O (it only reads the in-memory event), so the cost of the many
//    tableReservations updates during a night is negligible.
// ════════════════════════════════════════════════════════════════════
function phoneNormHandler() {
  return async (event) => {
    try {
      const after = event.data && event.data.after;
      if (!after || !after.exists) return; // delete — nothing to normalize
      const d = after.data() || {};
      const desired = normPhone(d.phone || d.customerPhone);
      const current = d.phoneNorm;
      if (desired) {
        if (current === desired) return;   // already correct → stop the loop
        await after.ref.update({ phoneNorm: desired });
      } else if (typeof current === 'string' && current) {
        // The phone was removed / shortened to junk but a STALE phoneNorm is
        // still on the doc. Drop it so this record can never be returned for
        // the OLD number (the old client filtered on the live phone field, so
        // leaving a stale key would be a privacy regression). Deleting is an
        // update → fires this trigger once more, but then current is gone and
        // this branch is false, so it stops (no loop).
        await after.ref.update({ phoneNorm: admin.firestore.FieldValue.delete() });
      }
      // desired '' && no existing phoneNorm → nothing to do (avoids a write loop).
    } catch (e) {
      // Never block the underlying booking/table/guestlist write.
      console.warn('[phoneNorm trigger] non-fatal:', e && e.message);
    }
  };
}

exports.normalizeBookingPhone = onDocumentWritten(
  { document: 'bookings/{id}', region: REGION }, phoneNormHandler()
);
exports.normalizeTableResPhone = onDocumentWritten(
  { document: 'tableReservations/{id}', region: REGION }, phoneNormHandler()
);
exports.normalizeGuestlistPhone = onDocumentWritten(
  { document: 'guestlist/{id}', region: REGION }, phoneNormHandler()
);

// ════════════════════════════════════════════════════════════════════
// 3) backfillMyBookingsPhone — ONE-TIME stamp of phoneNorm onto docs
//    that already existed before the triggers were deployed. Idempotent
//    (skips docs already correct). Token-guarded so it can't be hammered:
//    set BACKFILL_TOKEN in the functions .env, then call
//      https://asia-south1-hod-tickets.cloudfunctions.net/backfillMyBookingsPhone?token=YOURTOKEN
//    Returns per-collection {scanned, updated}. Safe to run more than once.
//    This is the ONLY place that does a full-collection scan, and it runs
//    a handful of times total — not on the customer hot path.
// ════════════════════════════════════════════════════════════════════
exports.backfillMyBookingsPhone = onRequest(
  { region: REGION, cors: true, timeoutSeconds: 540, memory: '512MiB', maxInstances: 1 },
  async (req, res) => {
    try {
      const want = process.env.BACKFILL_TOKEN || '';
      if (!want) {
        return res.status(403).json({
          ok: false,
          error: 'BACKFILL_TOKEN not set in functions .env — set it, redeploy, then retry',
        });
      }
      const token = String((req.query && req.query.token) || req.get('x-backfill-token') || '');
      if (token !== want) return res.status(403).json({ ok: false, error: 'bad token' });

      const db = admin.firestore();
      const colls = ['bookings', 'tableReservations', 'guestlist'];
      const out = {};
      for (const coll of colls) {
        let scanned = 0, updated = 0;
        const snap = await db.collection(coll).get(); // one-time admin scan (bypasses rules)
        let batch = db.batch();
        let inBatch = 0;
        for (const doc of snap.docs) {
          scanned++;
          const d = doc.data() || {};
          const desired = normPhone(d.phone || d.customerPhone);
          const current = d.phoneNorm;
          if (desired) {
            if (current === desired) continue;        // already correct
            batch.update(doc.ref, { phoneNorm: desired });
          } else if (typeof current === 'string' && current) {
            // stale key on a doc whose phone is now invalid/removed — drop it
            batch.update(doc.ref, { phoneNorm: admin.firestore.FieldValue.delete() });
          } else {
            continue;                                  // nothing usable, nothing stale
          }
          inBatch++; updated++;
          if (inBatch >= 400) { await batch.commit(); batch = db.batch(); inBatch = 0; }
        }
        if (inBatch > 0) await batch.commit();
        out[coll] = { scanned, updated };
      }
      return res.json({ ok: true, ...out });
    } catch (e) {
      console.error('[backfillMyBookingsPhone] fatal:', e);
      return res.status(500).json({ ok: false, error: e.message || 'backfill_failed' });
    }
  }
);
