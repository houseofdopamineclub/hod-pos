// ════════════════════════════════════════════════════════════════════════
// HOD — BOOKING RESCUE: SERVER-SIDE WEBHOOK BACKSTOP FOR PAID BOOKINGS
// (mirrors the proven walletRechargeWebhook pattern — Khushi ask Jun 2026)
// ────────────────────────────────────────────────────────────────────────
//
// THE REVENUE LEAK WE FOUND (Jun 5 2026):
//   The customer site writes a BOOKING to Firestore ONLY client-side, inside
//   the Razorpay success `handler` (saveBooking / _finalizeReserve). If the
//   phone drops, the browser is swiped away, or the network dies AFTER
//   Razorpay captures the money but BEFORE that write runs, the money is
//   taken but NO booking exists in Door/Admin. Real case: pay_SxzbuVb2UcoAY8
//   — ₹5000 captured (Mac, table FD16, dining, 2026-06-05) with zero booking.
//
//   Unlike wallet recharges, the booking checkout creates NO Razorpay order
//   (order_id === null) and had NO server webhook — so nothing ever rescued
//   the booking. The wallet flow already solved this exact class of bug with
//   a webhook backstop; this brings bookings up to the same standard.
//
// WHY THIS IS RECOVERABLE:
//   The booking checkout stuffs the FULL booking into Razorpay payment
//   `notes` (table_cover: tableId/floor/date/arrivalTime/partySize/name/
//   phone/email/expectedTotal; entry-ticket: eventId/eventTitle/name/email/
//   phone/qty/entryType/tableType/prices/promo/expectedTotal). Razorpay is
//   the source of truth — we rebuild the exact same Firestore docs the
//   client would have written, idempotently.
//
// HOW IT FIRES (no client change):
//   Razorpay delivers `payment.captured` for EVERY captured payment to every
//   registered webhook URL, including order-less booking checkouts. Register
//   this function's URL as a SECOND webhook in the Razorpay dashboard. This
//   function verifies signatures with its OWN dedicated secret
//   RAZORPAY_BOOKING_WEBHOOK_SECRET (falls back to RAZORPAY_WEBHOOK_SECRET if
//   unset) — so the booking webhook secret can be set INDEPENDENTLY of the
//   wallet webhook (whose secret we could not recover). Razorpay retries
//   delivery for ~24h, so a brief outage on our side never loses a booking.
//
// SAFETY / DISCRIMINATION (so we NEVER touch wallet recharges):
//   - We ONLY act when payment.order_id is empty (booking checkouts are
//     order-less; wallet recharges ALWAYS carry an order_id) AND the notes
//     look like a booking (kind==='table_cover' OR eventId+entryType present).
//   - Wallet topups (notes.type==='wallet_topup' / kind topup|diff_paid) are
//     skipped — the walletRechargeWebhook owns those.
//
// FAIL-OPEN PHILOSOPHY (Khushi's rule):
//   - RAZORPAY_WEBHOOK_SECRET missing → 500 (deploy issue, Razorpay retries)
//   - Signature mismatch → 400 (rejected, audit logged)
//   - Not payment.captured / not a booking / has order_id → 200 ignored
//   - Razorpay API says NOT captured → 200 ignored (never create on unpaid)
//   - Booking already exists for this paymentId → 200 OK (idempotent)
//   - Firestore write fails → 500 (Razorpay retries within 24h)
//
// WHERE THIS FILE GOES — see DEPLOY-BOOKING-RESCUE-WEBHOOK.md
// ════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
const crypto = require('crypto');
const { onRequest } = require('firebase-functions/v2/https');

if (!admin.apps.length) admin.initializeApp();

// Audit log — every booking-rescue webhook hit lands here for Khushi to
// inspect (mirrors the wallet webhook's _meta/razorpayWalletLog pattern).
const AUDIT_COLL = '_meta';
const AUDIT_DOC = 'razorpayBookingLog';

// Floor key → display label (must match the customer site's _HOD_TABLES).
const FLOOR_LABELS = { dance: 'Ground Floor', dining: 'Dining', rooftop: 'Rooftop' };

async function logAudit(paymentId, payload) {
  try {
    await admin.firestore()
      .collection(AUDIT_COLL).doc(AUDIT_DOC)
      .collection('events').doc(String(paymentId || 'unknown'))
      .set({ ...payload, at: new Date().toISOString() }, { merge: true });
  } catch (e) {
    console.warn('[bookingRescue] audit write failed (non-fatal):', e.message);
  }
}

// ── Razorpay time helpers — replicate the customer site's slot-key format
//    (slotKey = `${date}_${tableId}_${hhmm}`) so a rescued reservation lands
//    on the EXACT same doc the client would have written. Idempotent.
function _t2m(t) {
  if (/^\s*12:00\s*AM\s*$/i.test(t || '')) return 1440;
  const m = /^(\d+):(\d+)\s*(AM|PM)$/i.exec(t || '');
  if (!m) return -1;
  let h = parseInt(m[1], 10);
  const mn = parseInt(m[2], 10);
  const pm = /PM/i.test(m[3]);
  if (h === 12) h = 0;
  if (pm) h += 12;
  return h * 60 + mn;
}
function _t2hhmm(t) {
  const mn = _t2m(t);
  if (mn < 0) return '0000';
  const h = Math.floor(mn / 60), m2 = mn % 60;
  return (h < 10 ? '0' : '') + h + (m2 < 10 ? '0' : '') + m2;
}

// ── Fetch the payment from Razorpay's API (server-to-server) to PROVE it is
//    actually captured before we create anything. Never create a booking off
//    an unpaid/unverified webhook body alone.
async function fetchRazorpayPayment(paymentId) {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_SECRET;
  if (!keyId || !secret) throw new Error('RAZORPAY_KEY_ID / RAZORPAY_SECRET not set');
  const auth = Buffer.from(`${keyId}:${secret}`).toString('base64');
  const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    method: 'GET',
    headers: { Authorization: `Basic ${auth}` },
  });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    throw new Error(`Razorpay API ${r.status}: ${body.slice(0, 200)}`);
  }
  return await r.json();
}

// ── Idempotency probe — has ANY doc in `coll` already recorded this paymentId?
//    DELIBERATELY NOT wrapped in try/catch: a Firestore read error MUST
//    propagate → the onRequest handler returns 500 → Razorpay retries (~24h).
//    Swallowing the error and returning "exists" would 200 the webhook and
//    permanently drop the rescue, reintroducing the money-taken/no-booking leak.
async function bookingExistsFor(coll, paymentId) {
  const snap = await admin.firestore()
    .collection(coll).where('paymentId', '==', String(paymentId)).limit(1).get();
  return !snap.empty;
}

// ════════════════════════════════════════════════════════════════════
// CUSTOMER NOTIFICATIONS on rescue — when the safety net creates a
// booking the customer's phone never confirmed, the client-side WhatsApp
// + email never fired (they live ONLY in the client success path). So we
// fire them HERE, server-to-server, hitting the EXACT same live endpoints
// the customer site (hodclub.in) uses:
//   • WhatsApp templates → sendWhatsAppTemplate (asia-south1)
//   • Email (ZeptoMail)   → sendBookingEmail     (us-central1)
// Both are best-effort + fail-open: a notify failure NEVER fails the
// rescue (the booking is already safely in Firestore). They are AWAITED
// before the rescue returns — a v2 function may freeze pending work once
// the HTTP response is sent, so we must not fire-and-forget past return.
// Only ever called on a genuine create (created:true) → no spam on
// Razorpay retries (those see the booking already exists → no-op).
// ════════════════════════════════════════════════════════════════════
const _API_BASE = (process.env.PUBLIC_API_BASE || 'https://api.hodclub.in').replace(/\/+$/, '');
const WA_TEMPLATE_URL = `${_API_BASE}/sendWhatsAppTemplate`;
const BOOKING_EMAIL_URL = `${_API_BASE}/sendBookingEmail`;

// 'YYYY-MM-DD' → 'Sat, 06 Jun' (matches the client's fmtDate vibe); raw on fail.
function _fmtDateNice(d) {
  try {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
    if (!m) return String(d || '');
    return new Date(+m[1], +m[2] - 1, +m[3])
      .toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' });
  } catch (_) { return String(d || ''); }
}

async function _postJson(url, body, label) {
  try {
    const internal = process.env.BACKFILL_TOKEN || process.env.JWT_SECRET || '';
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(internal ? { 'x-hod-internal': internal } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      console.warn(`[bookingRescue] ${label} HTTP ${r.status}: ${t.slice(0, 200)}`);
      return false;
    }
    console.log(`[bookingRescue] ${label} sent`);
    return true;
  } catch (e) {
    console.warn(`[bookingRescue] ${label} failed (non-fatal): ${e.message || e}`);
    return false;
  }
}

async function sendRescueWhatsApp(phone, template, params) {
  const clean = String(phone || '').replace(/\D/g, '').slice(-10);
  if (clean.length !== 10) { console.warn('[bookingRescue] WA skip — bad phone'); return false; }
  return _postJson(WA_TEMPLATE_URL, { to: clean, template, language: 'en', params }, `WA[${template}]`);
}

async function sendRescueEmail(payload) {
  const email = String(payload.to_email || '').trim();
  if (!email || email.indexOf('@') < 1) { console.warn('[bookingRescue] email skip — no valid email'); return false; }
  return _postJson(BOOKING_EMAIL_URL, payload, 'email');
}

// ════════════════════════════════════════════════════════════════════
// table_cover rescue — recreate the tableReservations slot doc + the
// covers wallet doc exactly as _finalizeReserve() does on the client.
// ════════════════════════════════════════════════════════════════════
async function rescueTableCover(payment, notes) {
  const db = admin.firestore();
  const paymentId = String(payment.id);

  // Already rescued / client wrote it after all? → no-op.
  if (await bookingExistsFor('covers', paymentId)) {
    return { handled: true, created: false, reason: 'cover-exists', kind: 'table_cover' };
  }
  if (await bookingExistsFor('tableReservations', paymentId)) {
    return { handled: true, created: false, reason: 'reservation-exists', kind: 'table_cover' };
  }

  const tableId = String(notes.tableId || '');
  const floor = String(notes.floor || '');
  const date = String(notes.date || '');
  const arrival = String(notes.arrivalTime || '');
  const ps = Math.max(1, parseInt(notes.partySize, 10) || 1);
  const name = String(notes.name || '');
  const phone = String(notes.phone || '').replace(/\D/g, '').slice(-10);
  const email = String(notes.email || '');
  const amount = Math.round((payment.amount || 0) / 100); // paise → ₹
  if (!tableId || !date) {
    return { handled: false, reason: 'table_cover-missing-tableId-or-date' };
  }
  // Amount sanity — coverBalance is ALWAYS the REAL captured amount (never the
  // client-claimed notes value), so no value can be minted. But flag (don't
  // block — never lose a genuine paid booking) when the captured amount is
  // materially BELOW what was quoted, so Khushi can spot a ₹1 slot-squat.
  const expectedTotal = parseInt(notes.expectedTotal, 10) || 0;
  const amountSuspicious = expectedTotal > 0 && amount < expectedTotal - 5;
  const suspiciousReason = amountSuspicious ? `Paid ₹${amount} but expected ₹${expectedTotal}` : '';

  const floorLabel = FLOOR_LABELS[floor] || floor || '';
  const bRef = 'TBL-' + paymentId.slice(-6).toUpperCase();
  const slotKey = `${date}_${tableId}_${_t2hhmm(arrival)}`;
  const nowIso = new Date().toISOString();

  // Best-effort event lookup by date so the cover shows an event title.
  let eventId = '', eventTitle = '';
  try {
    const evSnap = await db.collection('events').where('date', '==', date).limit(5).get();
    let chosen = null;
    evSnap.forEach((d) => { const e = d.data(); if (e && e.published && !chosen) chosen = { id: d.id, ...e }; });
    if (!chosen && !evSnap.empty) { const d0 = evSnap.docs[0]; chosen = { id: d0.id, ...d0.data() }; }
    if (chosen) { eventId = chosen.id || ''; eventTitle = chosen.title || ''; }
  } catch (_) { /* fail-open: no event title */ }

  // 1) Reservation slot doc (transaction: bail if the slot is already taken
  //    by a DIFFERENT booking, mirroring the client's conflict guard).
  //    EXACT-same-payment match → the client won the race AFTER our existence
  //    probe (Firestore serializes both writers on this shared slot doc), so
  //    we back off entirely: NO duplicate cover and NO double WhatsApp/email
  //    (the client's own success path already created + notified). This closes
  //    the client-vs-webhook double-send race on the table path.
  const resRef = db.collection('tableReservations').doc(slotKey);
  let clientWonSlot = false;
  await db.runTransaction(async (txn) => {
    const doc = await txn.get(resRef);
    if (doc.exists && doc.data().status === 'booked') {
      if (doc.data().paymentId === paymentId) { clientWonSlot = true; return; }
      throw new Error(`slot ${slotKey} already booked by another payment`);
    }
    txn.set(resRef, {
      tableId, floor, floorLabel, seats: ps, date,
      customerName: name, phone, email,
      partySize: ps, arrivalTime: arrival, status: 'booked',
      bookedAt: nowIso, bookingRef: bRef, isVip: false,
      eventId, eventTitle, source: 'inhouse',
      coverCharge: amount, paymentStatus: 'paid', paymentId,
      amountDue: 0, hasLinkedCover: true, linkedCoverRef: bRef,
      rescuedByWebhook: true, amountSuspicious, suspiciousReason,
    });
  });
  if (clientWonSlot) {
    return { handled: true, created: false, kind: 'table_cover', reason: 'client-won-race-same-payment' };
  }

  // 2) covers wallet doc (prepaid online → coverBalance = amount).
  await db.collection('covers').doc(bRef).set({
    ref: bRef, bookingId: bRef, name, phone, email,
    coverBalance: amount, coverActivated: amount, coverUsed: 0,
    transactions: [{ type: 'table_prepay', amount, paymentId, at: nowIso }],
    eventTitle,
    tableId, floor, floorLabel,
    date, arrivalTime: arrival, partySize: ps,
    coverCharge: amount, paymentStatus: 'paid', paymentId,
    isTableBooking: true, tablePrePaid: true, createdAt: nowIso,
    rescuedByWebhook: true, amountSuspicious, suspiciousReason,
  }, { merge: true });

  // 3) Notify the customer (WhatsApp + email) exactly as the client would
  //    have on its success path. Awaited + fail-open (never fails the rescue).
  await Promise.all([
    sendRescueWhatsApp(phone, 'table_confirmed', [
      name, _fmtDateNice(date), (arrival || 'FROM NOW'),
      tableId, floorLabel, String(ps),
      'https://hodclub.in/?wallet=' + bRef,
    ]),
    sendRescueEmail({
      to_email: email, to_name: name, ref: bRef,
      event_title: tableId + ' · ' + floorLabel,
      event_date: date, event_time: 'Arrival: ' + arrival,
      event_venue: 'HOD ' + floorLabel + ' — Koramangala, 7th Block',
      entry_type: 'Table · ' + tableId + ' · ' + floorLabel,
      qty: ps + ' guest' + (ps > 1 ? 's' : ''),
      total: 'Paid ₹' + amount.toLocaleString('en-IN') + ' (redeemable)',
      phone,
      club_name: 'HOD — House of Dopamine',
      club_phone: '+91 96864 44906',
      club_address: 'Koramangala 7th Block, Bengaluru',
      wallet_link: 'https://hodclub.in/?wallet=' + bRef,
      qr_url: 'https://hodclub.in/?verify=' + bRef,
    }),
  ]);

  return { handled: true, created: true, kind: 'table_cover', ref: bRef, amount };
}

// ════════════════════════════════════════════════════════════════════
// entry-ticket rescue — recreate the `bookings` doc exactly as
// saveBooking() does on the client, from the Razorpay notes.
// ════════════════════════════════════════════════════════════════════
async function rescueEntryBooking(payment, notes) {
  const db = admin.firestore();
  const paymentId = String(payment.id);

  if (await bookingExistsFor('bookings', paymentId)) {
    return { handled: true, created: false, reason: 'booking-exists', kind: 'entry' };
  }

  const eventId = String(notes.eventId || '');
  if (!eventId) return { handled: false, reason: 'entry-missing-eventId' };

  const qty = Math.max(1, parseInt(notes.qty, 10) || 1);
  const total = Math.round((payment.amount || 0) / 100); // actual paid ₹
  const expectedTotal = parseInt(notes.expectedTotal, 10) || total;
  const pricePerTicket = parseInt(notes.pricePerTicket, 10) || 0;
  const tablePrice = parseInt(notes.tablePrice, 10) || 0;
  const addonsAmount = parseInt(notes.addonsAmount, 10) || 0;
  const promoDiscount = parseInt(notes.promoDiscount, 10) || 0;
  const addonsList = String(notes.addons || '').split(',').map((s) => s.trim()).filter(Boolean);
  const nowIso = new Date().toISOString();
  // Deterministic doc id = the paymentId. The customer site's saveBooking now
  // ALSO keys paid bookings by paymentId, so client + webhook converge on the
  // SAME doc → no double-create on a client-vs-webhook race (not just retries).
  const docId = String(paymentId);
  const ref = 'HOD-R-' + paymentId.slice(-6).toUpperCase();

  // Best-effort event detail for date/time/venue on the booking row.
  let eventTitle = String(notes.eventTitle || ''), date = '', time = '', djName = '', venue = '';
  try {
    const evDoc = await db.collection('events').doc(eventId).get();
    if (evDoc.exists) {
      const e = evDoc.data() || {};
      eventTitle = eventTitle || e.title || '';
      date = e.date || ''; time = e.time || ''; djName = e.dj || ''; venue = e.venue || '';
    }
  } catch (_) { /* fail-open */ }

  const booking = {
    id: docId, ref, eventId, eventTitle,
    name: String(notes.name || ''), email: String(notes.email || ''),
    phone: String(notes.phone || '').replace(/\D/g, '').slice(-10),
    qty, entryType: String(notes.entryType || ''), tableType: String(notes.tableType || ''),
    pricePerTicket, tablePrice,
    addons: addonsList, addonsAmount,
    rawTotal: expectedTotal + promoDiscount,
    promoCode: notes.promoCode ? String(notes.promoCode) : null,
    promoDiscount,
    total, expectedTotal,
    date, time, djName, venue,
    bookedAt: nowIso, status: 'confirmed',
    paymentId,
    paymentVerified: true,
    // Flag for review if the captured amount disagrees with what was quoted.
    suspicious: Math.abs(total - expectedTotal) > 5,
    suspiciousReason: Math.abs(total - expectedTotal) > 5
      ? `Amount mismatch: paid ₹${total} expected ₹${expectedTotal}` : '',
    rescuedByWebhook: true,
  };

  // Atomic create-or-skip: client saveBooking + this webhook converge on the
  // SAME doc id (paymentId), so Firestore serializes them. If the doc already
  // exists the client (or a prior attempt) already wrote it → back off and DO
  // NOT notify, to avoid a duplicate WhatsApp/email confirmation.
  const bookingRef = db.collection('bookings').doc(docId);
  let bookingAlreadyExists = false;
  await db.runTransaction(async (txn) => {
    const doc = await txn.get(bookingRef);
    if (doc.exists) { bookingAlreadyExists = true; return; }
    txn.set(bookingRef, booking);
  });
  if (bookingAlreadyExists) {
    return { handled: true, created: false, kind: 'entry', reason: 'booking-exists-or-client-won-race' };
  }

  // Notify the customer (WhatsApp + email). A rescue ALWAYS corresponds to a
  // CAPTURED payment, so we use the _paid templates (mirrors the client's
  // saveBooking success path). Awaited + fail-open. Guestlist/free bookings
  // never reach here (no Razorpay payment), so no free-template branch needed.
  const _link = 'https://hodclub.in/?wallet=' + ref;
  const _dateNice = _fmtDateNice(date);
  const _cat = String(notes.entryType || 'stag').toLowerCase();
  const _tt = String(notes.tableType || '');
  const _amt = String(total);
  let _tplName, _tplParams;
  if (_tt === 'table4' || _tt === 'vip') {
    _tplName = 'table_confirmed';
    _tplParams = [booking.name, _dateNice, (time || 'FROM 8 PM'),
      (_tt === 'vip' ? 'VVIP TABLE FOR 6' : 'TABLE FOR 4'),
      'GROUND FLOOR', String(_tt === 'vip' ? 6 : 4), _link];
  } else if (_cat === 'group') {
    _tplName = 'group_confirmed_paid';
    _tplParams = [booking.name, eventTitle, _dateNice, String(qty), _amt, _link];
  } else if (_cat === 'entryonly') {
    _tplName = 'entry_only_paid';
    _tplParams = [booking.name, eventTitle, _dateNice, String(qty), _amt, _link];
  } else {
    const _tier = _cat === 'couple' ? 'COUPLE' : (_cat === 'female' || _cat === 'ladies') ? 'LADIES' : 'STAG';
    _tplName = 'ticket_confirmed_paid';
    _tplParams = [booking.name, eventTitle, _dateNice, _tier + ' × ' + qty, _amt, _link];
  }
  await Promise.all([
    sendRescueWhatsApp(booking.phone, _tplName, _tplParams),
    sendRescueEmail({
      to_email: booking.email, to_name: booking.name, ref,
      event_title: eventTitle || 'Tonight at HOD',
      event_date: _dateNice, event_time: time || '',
      event_venue: venue || 'HOD — Koramangala 7th Block, Bengaluru',
      entry_type: _tt ? (_tt === 'vip' ? 'VVIP Table for 6' : 'Table for 4') : (String(notes.entryType || 'Entry')),
      qty: String(qty),
      total: '₹' + total.toLocaleString('en-IN') + ' Paid',
      phone: booking.phone,
      club_name: 'HOD — House of Dopamine',
      club_phone: '+91 96864 44906',
      club_address: 'Koramangala 7th Block, Bengaluru',
      wallet_link: _link,
      qr_url: 'https://hodclub.in/?verify=' + ref,
    }),
  ]);

  return { handled: true, created: true, kind: 'entry', ref, amount: total };
}

// ════════════════════════════════════════════════════════════════════
// handleBookingWebhookBranch — pure router. Decides whether a captured
// payment is a leaked BOOKING and, if so, rebuilds it idempotently.
// Returns { handled:true } when it owns the event, { handled:false }
// otherwise (e.g. it's a wallet recharge — walletRechargeWebhook owns it).
// Exported so a unified razorpayWebhook could call it in future.
// ════════════════════════════════════════════════════════════════════
exports.handleBookingWebhookBranch = async function handleBookingWebhookBranch(payment) {
  const notes = (payment && payment.notes) || {};
  const kind = String(notes.kind || '');

  // Wallet recharges are owned by walletRechargeWebhook — never touch them.
  // They ALWAYS carry an order_id; booking checkouts are order-less.
  if (payment.order_id) return { handled: false, reason: 'has-order_id (wallet flow)' };
  if (notes.type === 'wallet_topup' || kind === 'topup' || kind === 'diff_paid') {
    return { handled: false, reason: 'wallet-topup-notes' };
  }

  const isTableCover = kind === 'table_cover';
  const isEntry = !!notes.eventId && !!notes.entryType;
  if (!isTableCover && !isEntry) {
    return { handled: false, reason: 'notes-not-booking-shaped' };
  }

  // Prove it is genuinely captured before creating anything.
  let confirmed = payment;
  try {
    confirmed = await fetchRazorpayPayment(payment.id);
  } catch (e) {
    // Couldn't confirm with Razorpay → don't create. Return 500 upstream so
    // Razorpay retries; never fabricate a booking off an unverifiable hit.
    throw new Error('verify-fetch-failed: ' + (e.message || e));
  }
  if (!confirmed || confirmed.status !== 'captured') {
    return { handled: true, created: false, reason: `not-captured (${confirmed && confirmed.status})` };
  }
  if ((confirmed.currency || 'INR') !== 'INR') {
    return { handled: true, created: false, reason: 'non-INR' };
  }
  // Use the API-confirmed object (trusted amount/notes) from here on.
  const mergedNotes = { ...notes, ...(confirmed.notes || {}) };

  if (isTableCover) return await rescueTableCover(confirmed, mergedNotes);
  return await rescueEntryBooking(confirmed, mergedNotes);
};

// ════════════════════════════════════════════════════════════════════
// razorpayBookingWebhook — HTTP endpoint Razorpay calls on payment.captured.
// Verifies X-Razorpay-Signature against RAZORPAY_WEBHOOK_SECRET (the SAME
// secret the wallet webhook uses), then routes booking-shaped captures
// through handleBookingWebhookBranch. Register this URL as a 2nd webhook.
// ════════════════════════════════════════════════════════════════════
exports.razorpayBookingWebhook = onRequest(
  // NOTE: RAZORPAY_BOOKING_WEBHOOK_SECRET is intentionally NOT listed here.
  // A v2 `secrets:[]` entry is validated at DEPLOY time — listing a secret that
  // doesn't exist in Secret Manager fails the whole deploy (even though the code
  // below has a runtime `|| RAZORPAY_WEBHOOK_SECRET` fallback). The 2nd Razorpay
  // webhook URL is registered with the SAME secret as the wallet webhook
  // (RAZORPAY_WEBHOOK_SECRET), which is proven to verify, so we bind only the
  // secrets that actually exist and let the fallback handle the rest.
  { region: 'asia-south1', secrets: ['RAZORPAY_KEY_ID', 'RAZORPAY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'], cors: true, maxInstances: 10 },
  async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });

    // Booking webhook uses its OWN dedicated signing secret so it can be set
    // independently of the wallet webhook (whose secret could not be recovered).
    // Falls back to the shared RAZORPAY_WEBHOOK_SECRET when the dedicated one is
    // not configured, so this change is fully backward-compatible.
    const secret = process.env.RAZORPAY_BOOKING_WEBHOOK_SECRET || process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) {
      console.error('[bookingWebhook] RAZORPAY_BOOKING_WEBHOOK_SECRET / RAZORPAY_WEBHOOK_SECRET not set');
      return res.status(500).json({ ok: false, error: 'webhook secret not configured' });
    }

    // Razorpay signs the RAW body. Functions v2 gives req.rawBody (Buffer).
    const sigHeader = String(req.get('x-razorpay-signature') || '');
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
    let expected;
    try {
      expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    } catch (e) {
      console.error('[bookingWebhook] HMAC compute failed:', e);
      return res.status(500).json({ ok: false, error: 'sig compute failed' });
    }
    let sigOk = false;
    try {
      sigOk = crypto.timingSafeEqual(Buffer.from(sigHeader, 'hex'), Buffer.from(expected, 'hex'));
    } catch { sigOk = false; }
    if (!sigOk) {
      console.warn('[bookingWebhook] signature mismatch — rejected');
      await logAudit('sig-fail-' + Date.now(), { kind: 'webhook-sig-mismatch', headerLen: sigHeader.length });
      return res.status(400).json({ ok: false, error: 'signature mismatch' });
    }

    const event = req.body || {};
    const evtType = String(event.event || '');
    const payment = event.payload && event.payload.payment && event.payload.payment.entity;
    if (evtType !== 'payment.captured' || !payment) {
      return res.status(200).json({ ok: true, ignored: evtType });
    }

    try {
      const result = await exports.handleBookingWebhookBranch(payment);
      await logAudit(payment.id, {
        kind: result.created ? 'booking-rescued' : (result.handled ? 'booking-noop' : 'booking-ignored'),
        bookingKind: result.kind || '', ref: result.ref || '', amount: result.amount || 0,
        reason: result.reason || '', email: (payment.notes && payment.notes.email) || '',
      });
      return res.status(200).json({ ok: true, ...result });
    } catch (e) {
      console.error('[bookingWebhook] handler crashed:', e);
      await logAudit(payment.id || 'unknown', { kind: 'webhook-crashed', error: String(e.message || e) });
      // 500 → Razorpay retries (transient errors / verify-fetch failures).
      return res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  }
);
