// ════════════════════════════════════════════════════════════════════════
// HOD — TABLE BILL: SERVER-VERIFIED ONLINE PAYMENT  (Phase 3)
// ────────────────────────────────────────────────────────────────────────
//
// THE HOLE WE CLOSE:
//   When a guest tapped "Pay Online" to settle a TABLE bill, the browser
//   opened Razorpay with a client-computed amount, then on success wrote
//   paymentStatus:'paid' + amountPaid DIRECTLY to the tableReservations doc
//   and the cover — straight from the browser. A DevTools user could pay ₹1
//   (or nothing) and still stamp the table PAID. Phase 3 moves this behind
//   the SAME two-step server-verified pattern wallet recharge already uses:
//     1. createTableBillOrder — server recomputes the TRUE bill from the
//        cover's own rounds, creates the Razorpay order, and records a
//        server-side mapping {orderId → bookingRef, linkedTableRef, amount}.
//        Returns the public keyId so the client opens Razorpay in the SAME
//        mode (test/live) as the server — they can never drift.
//     2. verifyTableBillPayment — signature-check → fetch the payment from
//        Razorpay's API (must be captured, amount/currency/order match the
//        recorded order) → ONLY THEN mark the table + cover paid, using the
//        SERVER amount. Idempotent on paymentId.
//
// FAIL-OPEN PHILOSOPHY (Khushi's rule): the client keeps its existing
//   Payment-ID fallback screen + pendingPaymentNotices marker for the case
//   where Razorpay captured but our stamp failed — so a guest who genuinely
//   paid is NEVER stranded, and the captain can settle manually. This
//   endpoint therefore NEVER blocks a captured payment from being recorded;
//   it only refuses to mark paid when the payment can't be proven.
//
// WHERE THIS FILE GOES — see DEPLOY-MONEY-WRITES-SERVERSIDE.md
// ════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
const crypto = require('crypto');
const { onRequest } = require('firebase-functions/v2/https');
const P = require('./hodPricing');

if (!admin.apps.length) admin.initializeApp();

const REGION = 'asia-south1';
const MIN_INR = 1;
const MAX_INR = 200000; // a full table tab can run high — well above wallet cap
const AUDIT_COLL = '_meta';
const AUDIT_DOC = 'razorpayTableBillLog';
const ORDERS_DOC = 'tableBillOrders';

async function logAudit(id, payload) {
  try {
    await admin.firestore().collection(AUDIT_COLL).doc(AUDIT_DOC)
      .collection('events').doc(String(id))
      .set(Object.assign({}, payload, { at: new Date().toISOString() }), { merge: true });
  } catch (e) {
    console.warn('[tableBill] audit write failed (non-fatal):', e && e.message);
  }
}

async function readBillOrder(orderId) {
  if (!orderId) return null;
  try {
    const snap = await admin.firestore().collection(AUDIT_COLL).doc(ORDERS_DOC)
      .collection('orders').doc(String(orderId)).get();
    return snap.exists ? snap.data() : null;
  } catch (e) {
    console.warn('[tableBill] readBillOrder failed:', e && e.message);
    return null;
  }
}

async function writeBillOrder(orderId, payload) {
  await admin.firestore().collection(AUDIT_COLL).doc(ORDERS_DOC)
    .collection('orders').doc(String(orderId))
    .set(Object.assign({}, payload, { createdAt: new Date().toISOString() }), { merge: true });
}

async function fetchRazorpayPayment(paymentId) {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_SECRET;
  if (!keyId || !secret) throw new Error('RAZORPAY_KEY_ID / RAZORPAY_SECRET not set');
  const auth = Buffer.from(keyId + ':' + secret).toString('base64');
  const r = await fetch('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId), {
    method: 'GET', headers: { Authorization: 'Basic ' + auth },
  });
  if (!r.ok) {
    const body = await r.text().catch(function () { return ''; });
    throw new Error('Razorpay API ' + r.status + ': ' + body.slice(0, 200));
  }
  return await r.json();
}

// ── Recompute the authoritative bill total from the cover's own rounds —
//    the exact source + math the client's checkoutBtn / Pay-Online used, so
//    the figure the guest saw on screen and the figure we charge agree to
//    the rupee. Falls back to the linked / bookingRef table doc when the
//    cover carries no rounds (see loadTabForBill). Returns { total }.
async function computeTableBill(db, opts) {
  const bill = await P.loadTabForBill(db, opts);
  return { total: bill.total };
}

function isSettled(d) {
  return !!d && d.paymentStatus === 'paid' && (!!d.paymentMode || !!d.paidAt);
}

// ── Is this table bill ALREADY settled? Reads the cover first, then the
//    linked / bookingRef table doc. Used to refuse a SECOND Razorpay order
//    for a bill that's already paid (prevents a double charge + double
//    settlement). Fail-OPEN: a read error returns false so a genuine
//    unsettled guest is never blocked from paying.
async function isAlreadySettled(db, opts) {
  opts = opts || {};
  try {
    if (opts.coverDocId) {
      const s = await db.collection('covers').doc(opts.coverDocId).get();
      if (s.exists && isSettled(s.data() || {})) return true;
    }
  } catch (e) { console.warn('[tableBill] settled cover read failed:', e && e.message); }
  try {
    if (opts.linkedTableRef) {
      const s = await db.collection('tableReservations').doc(opts.linkedTableRef).get();
      if (s.exists && isSettled(s.data() || {})) return true;
    } else if (opts.bookingRef) {
      const qs = await db.collection('tableReservations').where('bookingRef', '==', opts.bookingRef).get();
      let any = false;
      qs.forEach(function (d) { if (isSettled(d.data() || {})) any = true; });
      if (any) return true;
    }
  } catch (e) { console.warn('[tableBill] settled table read failed:', e && e.message); }
  return false;
}

// ════════════════════════════════════════════════════════════════════
// 1) createTableBillOrder
//    Body: { coverDocId, bookingRef, linkedTableRef? }
//    Resp: { ok, orderId, amount, currency, keyId } | { ok:false, ... }
// ════════════════════════════════════════════════════════════════════
exports.createTableBillOrder = onRequest(
  { region: REGION, secrets: ['RAZORPAY_KEY_ID', 'RAZORPAY_SECRET'], cors: true, timeoutSeconds: 30, memory: '256MiB' },
  async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return res.status(204).send('');
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });

      const b = req.body || {};
      const coverDocId = String(b.coverDocId || b.bookingRef || '').trim();
      const bookingRef = String(b.bookingRef || '').trim();
      const linkedTableRef = String(b.linkedTableRef || '').trim();
      if (!coverDocId) return res.status(400).json({ ok: false, error: 'coverDocId required' });

      const db = admin.firestore();

      // SETTLEMENT FINALITY — refuse to create a SECOND charge for a bill that
      // is already paid (prevents a double Razorpay order + double settlement).
      // Fail-open: a read error returns false so a real unsettled guest can
      // still pay.
      if (await isAlreadySettled(db, { coverDocId: coverDocId, bookingRef: bookingRef, linkedTableRef: linkedTableRef })) {
        return res.status(409).json({ ok: false, reason: 'already_settled', error: 'This table bill is already settled.' });
      }

      const bill = await computeTableBill(db, { coverDocId: coverDocId, bookingRef: bookingRef, linkedTableRef: linkedTableRef });
      const amt = bill.total;
      if (!Number.isFinite(amt) || amt < MIN_INR || amt > MAX_INR) {
        return res.status(400).json({ ok: false, error: 'Bill total out of range (₹' + MIN_INR + '–₹' + MAX_INR + ')' });
      }

      const Razorpay = require('razorpay');
      const rzp = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_SECRET });
      const receipt = ('tbl_' + coverDocId.slice(-12) + '_' + Date.now().toString(36)).slice(0, 40);
      const order = await rzp.orders.create({
        amount: Math.round(amt * 100),
        currency: 'INR',
        receipt: receipt,
        notes: { type: 'table_bill', coverDocId: coverDocId, bookingRef: bookingRef, linkedTableRef: linkedTableRef },
      });

      // Server-trusted mapping — verify ignores any client-claimed amount.
      await writeBillOrder(order.id, {
        coverDocId: coverDocId, bookingRef: bookingRef, linkedTableRef: linkedTableRef,
        amount: amt, receipt: receipt,
      });

      // Return keyId so the client opens Razorpay in the SAME mode (test/live)
      // as the secret configured server-side — they can never drift.
      return res.json({ ok: true, orderId: order.id, amount: order.amount, currency: order.currency, keyId: process.env.RAZORPAY_KEY_ID });
    } catch (e) {
      console.error('[createTableBillOrder] fatal:', e);
      return res.status(500).json({ ok: false, error: 'Could not create order: ' + (e.message || 'unknown') });
    }
  }
);

// ── Mark the table doc(s) + cover paid. Idempotent on paymentId: if the doc
//    already carries this paymentId, it's a no-op success. Uses the
//    SERVER-trusted amount, never the client's.
async function markTablePaidOnce(db, order, paymentId) {
  const amt = Number(order.amount);
  const nowIso = new Date().toISOString();
  const paidPatch = {
    paymentStatus: 'paid',
    paymentMethod: 'paid_online',
    paymentMode: 'paid_online',
    paidAt: nowIso,
    paymentId: paymentId,
    amountPaid: amt,
    orderTotal: amt,
    tabTotal: amt,
    serverVerified: true,
  };

  // ── Stamp the table doc(s).
  const refs = [];
  if (order.linkedTableRef) {
    refs.push(db.collection('tableReservations').doc(order.linkedTableRef));
  } else if (order.bookingRef) {
    const qs = await db.collection('tableReservations').where('bookingRef', '==', order.bookingRef).get();
    qs.forEach(function (d) { refs.push(d.ref); });
  }

  let stamped = 0, already = 0, alreadyOther = 0;
  for (const ref of refs) {
    /* eslint-disable no-await-in-loop */
    const done = await db.runTransaction(async (txn) => {
      const snap = await txn.get(ref);
      if (!snap.exists) return 'gone';
      const data = snap.data() || {};
      // SETTLEMENT FINALITY: if the doc is ALREADY settled, never overwrite —
      // same paymentId = idempotent replay ('already'); a DIFFERENT paymentId
      // means a second charge landed on an already-paid table
      // ('already-other') → keep the FIRST settlement intact and surface it
      // for a manual refund. Only stamp a genuinely-unsettled doc.
      if (isSettled(data)) return data.paymentId === paymentId ? 'already' : 'already-other';
      txn.set(ref, paidPatch, { merge: true });
      return 'stamped';
    });
    if (done === 'stamped') stamped++;
    else if (done === 'already') already++;
    else if (done === 'already-other') alreadyOther++;
  }

  // ── Mirror onto the cover (best-effort, idempotent + finality-guarded).
  if (order.coverDocId) {
    try {
      await db.runTransaction(async (txn) => {
        const cRef = db.collection('covers').doc(order.coverDocId);
        const snap = await txn.get(cRef);
        const data = snap.exists ? (snap.data() || {}) : {};
        if (isSettled(data)) {
          if (data.paymentId !== paymentId) alreadyOther++;
          return;
        }
        txn.set(cRef, paidPatch, { merge: true });
      });
    } catch (e) {
      console.warn('[tableBill] cover paid mirror failed (non-fatal):', e && e.message);
    }
  }

  if (alreadyOther > 0) {
    console.error('[tableBill] DOUBLE-PAYMENT: table already settled by a different paymentId; new paymentId=' + paymentId + ' coverDocId=' + order.coverDocId + ' — REFUND REQUIRED');
  }

  return { stamped: stamped, already: already, alreadyOther: alreadyOther, total: refs.length };
}

// ════════════════════════════════════════════════════════════════════
// 2) verifyTableBillPayment
//    Body: { razorpay_order_id, razorpay_payment_id, razorpay_signature }
//    Resp: { ok, verified, marked, amount, paymentId } | { ok:false, ... }
// ════════════════════════════════════════════════════════════════════
exports.verifyTableBillPayment = onRequest(
  { region: REGION, secrets: ['RAZORPAY_KEY_ID', 'RAZORPAY_SECRET'], cors: true, timeoutSeconds: 30, memory: '256MiB' },
  async (req, res) => {
    const startedAt = Date.now();
    try {
      if (req.method === 'OPTIONS') return res.status(204).send('');
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });

      const orderId = (req.body || {}).razorpay_order_id;
      const paymentId = (req.body || {}).razorpay_payment_id;
      const signature = (req.body || {}).razorpay_signature;
      if (!orderId || !paymentId || !signature) return res.status(400).json({ ok: false, error: 'Missing payment fields' });

      const secret = process.env.RAZORPAY_SECRET;
      if (!secret) { console.error('[verifyTableBillPayment] RAZORPAY_SECRET not set'); return res.status(500).json({ ok: false, error: 'Server misconfigured' }); }

      // ── (a) signature
      const expected = crypto.createHmac('sha256', secret).update(orderId + '|' + paymentId).digest('hex');
      if (expected !== signature) {
        await logAudit(paymentId, { kind: 'verify-rejected-bad-signature', orderId });
        return res.status(400).json({ ok: false, error: 'Invalid payment signature' });
      }

      // ── (c) server-trusted order record
      const order = await readBillOrder(orderId);
      if (!order || !order.coverDocId) {
        await logAudit(paymentId, { kind: 'verify-rejected-unknown-order', orderId });
        return res.status(404).json({ ok: false, error: 'Order not found in table-bill ledger' });
      }

      // ── (b) fetch from Razorpay API — must be captured + match
      let payment;
      try { payment = await fetchRazorpayPayment(paymentId); }
      catch (e) {
        await logAudit(paymentId, { kind: 'verify-razorpay-api-failed', orderId, error: String(e.message || e) });
        return res.status(502).json({ ok: false, error: 'Could not confirm payment with Razorpay — please retry' });
      }
      if (!payment || payment.status !== 'captured') {
        await logAudit(paymentId, { kind: 'verify-rejected-not-captured', orderId, paymentStatus: payment && payment.status });
        return res.status(400).json({ ok: false, error: 'Payment not captured (status: ' + (payment && payment.status) + ')' });
      }
      if (payment.order_id !== orderId) {
        await logAudit(paymentId, { kind: 'verify-rejected-order-mismatch', orderId, paymentOrderId: payment.order_id });
        return res.status(400).json({ ok: false, error: 'Order/payment mismatch' });
      }
      const trustedAmt = Number(order.amount);
      const paidInr = Math.round((payment.amount || 0) / 100);
      if (paidInr !== trustedAmt) {
        await logAudit(paymentId, { kind: 'verify-rejected-amount-mismatch', orderId, expected: trustedAmt, paid: paidInr });
        return res.status(400).json({ ok: false, error: 'Amount mismatch (expected ₹' + trustedAmt + ', paid ₹' + paidInr + ')' });
      }
      if ((payment.currency || 'INR') !== 'INR') {
        await logAudit(paymentId, { kind: 'verify-rejected-currency', orderId, currency: payment.currency });
        return res.status(400).json({ ok: false, error: 'Only INR supported' });
      }

      // All proofs passed → mark paid (idempotent on paymentId).
      const db = admin.firestore();
      const result = await markTablePaidOnce(db, order, paymentId);

      await logAudit(paymentId, {
        kind: result.alreadyOther > 0 ? 'verify-double-payment-refund-required' : 'verify-marked-paid',
        orderId, coverDocId: order.coverDocId, amount: trustedAmt,
        stamped: result.stamped, already: result.already, alreadyOther: result.alreadyOther,
        took: Date.now() - startedAt,
      });

      // marked = the table now carries a settled state (this payment stamped it,
      // OR it was already settled by THIS payment = idempotent replay). When the
      // table was already settled by a DIFFERENT payment (alreadyOther) the
      // charge is a genuine duplicate: report verified+duplicate (so the client
      // doesn't loop) but NOT marked, and the audit log flags a manual refund.
      return res.json({
        ok: true, verified: true,
        marked: (result.stamped + result.already) > 0,
        duplicate: result.alreadyOther > 0 && (result.stamped + result.already) === 0,
        amount: trustedAmt, paymentId: paymentId,
      });
    } catch (e) {
      console.error('[verifyTableBillPayment] fatal:', e);
      return res.status(500).json({ ok: false, error: 'Server error: ' + (e.message || 'unknown') });
    }
  }
);
