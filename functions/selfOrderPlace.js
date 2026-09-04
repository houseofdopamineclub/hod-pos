// ════════════════════════════════════════════════════════════════════════
// HOD — SELF-ORDER + BILL-REQUEST: SERVER-SIDE MONEY WRITES  (Phase 3)
// ────────────────────────────────────────────────────────────────────────
//
// THE HOLE WE CLOSE:
//   The customer wallet placed self-order rounds by writing tabRounds /
//   tabTotal DIRECTLY to covers/{ref} (and mirroring to the linked
//   tableReservations doc) straight from the browser, and requested the
//   bill by writing paymentStatus:'bill_requested' the same way. Anyone in
//   DevTools could (a) place a round with p:0 or a forged alc:true to dodge
//   GST, or (b) flip a table's payment state. Phase 3 moves both writes into
//   Cloud Functions that recompute the TRUE price/total server-side. Once
//   live, Firestore rules block the browser from writing these fields.
//
// TWO ENDPOINTS:
//   1. selfOrderPlace — POST a cart of { n, qty } items; the server prices
//      each item from venueMenu (+ live categories + POS overrides — see
//      hodPricing.js), recomputes roundTotal/tabTotal, appends the round to
//      covers/{coverDocId} and mirrors it onto the linked tableReservations
//      doc. Idempotent on a client-supplied roundKey (a retry never
//      double-charges). Client prices are IGNORED whenever the server can
//      price the item; flagged priceUnverified only when it genuinely can't.
//   2. requestBill — recompute the bill total from the cover's own rounds
//      and stamp paymentStatus:'bill_requested' on the table doc(s) + cover.
//      Refuses to re-open an already-SETTLED table.
//
// FAIL-OPEN PHILOSOPHY (Khushi's rule): the client falls back to its old
//   direct-write path on ANY non-OK response, so a function outage can never
//   stop a guest from ordering or calling for their bill. These endpoints
//   therefore prioritise NOT blocking a legitimate guest over perfect
//   enforcement; rules tightening (the actual lock) ships only AFTER this is
//   verified live.
//
// WHERE THIS FILE GOES — see DEPLOY-MONEY-WRITES-SERVERSIDE.md
// ════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
const { onRequest } = require('firebase-functions/v2/https');
const P = require('./hodPricing');

if (!admin.apps.length) admin.initializeApp();

const REGION = 'asia-south1';

// Settled = paid AND has a real settlement marker (mode or paidAt). A prepaid
// cover carries paymentStatus:'paid' with the food tab still OPEN, so the
// extra marker check avoids false-positiving a live table. Mirrors the
// client's _settledChk in checkoutBtn.
function isSettled(d) {
  return !!d && d.paymentStatus === 'paid' && (!!d.paymentMode || !!d.paidAt);
}

function sumRoundTotals(rounds) {
  return (rounds || []).reduce(function (s, r) { return s + (Number(r && r.roundTotal) || 0); }, 0);
}

function hasRoundKey(rounds, key) {
  if (!key) return false;
  return (rounds || []).some(function (r) { return r && r.roundKey === key; });
}

// ════════════════════════════════════════════════════════════════════
// 1) selfOrderPlace
//    Body: {
//      coverDocId, bookingRef, name?, phone?,
//      isTableBooking?, tableId?, floorLabel?,
//      isTableChoice?, linkedTableRef?,
//      items:[{ n, qty, cat? }], roundKey
//    }
//    Resp: { ok, round, tabRounds, tabTotal, roundNum, flags }
// ════════════════════════════════════════════════════════════════════
exports.selfOrderPlace = onRequest(
  { region: REGION, cors: true, timeoutSeconds: 30, memory: '256MiB', maxInstances: 10 },
  async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return res.status(204).send('');
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });

      const b = req.body || {};
      const coverDocId = String(b.coverDocId || '').trim();
      if (!coverDocId) return res.status(400).json({ ok: false, error: 'coverDocId required' });
      const items = Array.isArray(b.items) ? b.items : [];
      if (!items.length) return res.status(400).json({ ok: false, error: 'items required' });
      const roundKey = String(b.roundKey || '').trim();
      const bookingRefForMirror = String(b.bookingRef || '').trim();

      const db = admin.firestore();

      // ── Price the cart server-side.
      const ctx = await P.loadPricingContext(db);
      const serverItems = P.priceItems(ctx, items);
      if (!serverItems.length) return res.status(400).json({ ok: false, error: 'no priceable items' });

      // ── STRICT PRICING (money path). priceItem() is a SHARED util that
      //    fail-opens to the client-claimed price (flagged priceUnverified)
      //    when the server can't find the item — fine for reporting, but on a
      //    MONEY write that would let a DevTools user inject a ₹0 / arbitrary
      //    line. So here we REFUSE the round if any line is unverified and let
      //    the client fall open to its legacy path (pre-rules-v8). Every real
      //    item is priceable from venueMenu + the static/default fallback, so
      //    this only bites a forged/unknown item.
      const unverified = serverItems.filter(function (i) { return i.priceUnverified; });
      if (unverified.length) {
        return res.status(422).json({
          ok: false, reason: 'unpriceable_item',
          error: 'Server could not price: ' + unverified.map(function (i) { return i.n; }).join(', '),
        });
      }
      const roundTotal = P.computeBreakdown(serverItems, 0, true).grandTotal;

      const flags = {
        priceCorrected: serverItems.filter(function (i) { return i.priceCorrected; }).length,
        priceUnverified: 0,
      };

      const isTableChoice = !!b.isTableChoice;
      const placedAt = new Date().toISOString();

      // ── Append the round to the cover (transaction = idempotent + safe).
      const coverRef = db.collection('covers').doc(coverDocId);
      const txOut = await db.runTransaction(async (txn) => {
        const snap = await txn.get(coverRef);
        const data = snap.exists ? (snap.data() || {}) : {};
        const existing = Array.isArray(data.tabRounds) ? data.tabRounds : [];

        // Idempotency — a retry with the same roundKey returns the prior state.
        if (hasRoundKey(existing, roundKey)) {
          return { round: null, tabRounds: existing, tabTotal: sumRoundTotals(existing), roundNum: existing.length, idempotent: true };
        }

        const roundNum = existing.length + 1;
        const newRound = {
          roundNum: roundNum,
          items: serverItems,
          roundTotal: roundTotal,
          status: 'preparing',
          placedAt: placedAt,
          serverPriced: true,
        };
        if (roundKey) newRound.roundKey = roundKey;
        if (isTableChoice) newRound.source = 'customer_self_order';

        // Auto-mark previously-activated rounds as served (guest ordering
        // again = they got the last order) — mirrors the client.
        const updatedRounds = existing.map(function (r) {
          if (r && r.status === 'activated') return Object.assign({}, r, { status: 'served', servedAt: placedAt });
          return r;
        }).concat([newRound]);
        const tabTotal = sumRoundTotals(updatedRounds);

        const patch = {
          tabRounds: updatedRounds,
          tabTotal: tabTotal,
          ref: b.bookingRef || data.ref || '',
          name: b.name || data.name || '',
          phone: b.phone || data.phone || '',
          isTableBooking: !!b.isTableBooking,
          tableId: b.tableId || data.tableId || '',
          floorLabel: b.floorLabel || data.floorLabel || '',
        };
        if (isTableChoice) { patch.atBar = false; patch.hasIncomingCustomerOrder = false; }

        txn.set(coverRef, patch, { merge: true });
        return { round: newRound, tabRounds: updatedRounds, tabTotal: tabTotal, roundNum: roundNum, idempotent: false };
      });

      // ── Mirror onto the tableReservations doc(s) (best-effort, fail-open).
      //    The client mirrors via TWO paths: (a) cv.linkedTableRef — the door
      //    COVER+TABLE flow's direct doc id; and (b) cv.isTableBooking &&
      //    cv.ref — a bookingRef==ref query for pure customer table bookings.
      //    We replicate BOTH, dedupe by doc id, and stay idempotent via the
      //    same roundKey check so a retry never double-mirrors.
      if (txOut.round) {
        const mirrorTargets = [];
        const seen = {};
        const linkedTableRef = String(b.linkedTableRef || '').trim();
        try {
          if (linkedTableRef && !seen[linkedTableRef]) {
            const s = await db.collection('tableReservations').doc(linkedTableRef).get();
            if (s.exists) { mirrorTargets.push(s.ref); seen[linkedTableRef] = true; }
          }
          if (b.isTableBooking && bookingRefForMirror) {
            const qs = await db.collection('tableReservations').where('bookingRef', '==', bookingRefForMirror).get();
            qs.forEach(function (d) { if (!seen[d.id]) { mirrorTargets.push(d.ref); seen[d.id] = true; } });
          }
        } catch (e) {
          console.warn('[selfOrderPlace] table mirror target lookup failed (non-fatal):', e && e.message);
        }
        for (const tRef of mirrorTargets) {
          try {
            await db.runTransaction(async (txn) => {
              const snap = await txn.get(tRef);
              if (!snap.exists) return; // table released between lookup and write
              const data = snap.data() || {};
              const existing = Array.isArray(data.tabRounds) ? data.tabRounds : [];
              if (hasRoundKey(existing, roundKey)) return; // already mirrored
              const mirrorRound = Object.assign({}, txOut.round, { source: 'customer_self_order' });
              txn.update(tRef, {
                tabRounds: existing.concat([mirrorRound]),
                tabTotal: (Number(data.tabTotal) || 0) + roundTotal,
              });
            });
          } catch (e) {
            console.warn('[selfOrderPlace] table mirror write failed (non-fatal):', e && e.message);
          }
        }
      }

      return res.json({
        ok: true,
        round: txOut.round,
        tabRounds: txOut.tabRounds,
        tabTotal: txOut.tabTotal,
        roundNum: txOut.roundNum,
        idempotent: !!txOut.idempotent,
        flags: flags,
      });
    } catch (e) {
      console.error('[selfOrderPlace] fatal:', e);
      return res.status(500).json({ ok: false, error: e.message || 'place_failed' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════
// 2) requestBill
//    Body: { coverDocId, bookingRef, linkedTableRef? }
//    Recomputes the bill from the COVER's own rounds (the wallet's view,
//    same source the client used) at the cover's billDiscountPct / billScOn,
//    then stamps bill_requested on the table doc(s) + cover.
//    Resp: { ok, billTotal, notified } | { ok:false, reason }
// ════════════════════════════════════════════════════════════════════
exports.requestBill = onRequest(
  { region: REGION, cors: true, timeoutSeconds: 30, memory: '256MiB', maxInstances: 10 },
  async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return res.status(204).send('');
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });

      const b = req.body || {};
      const coverDocId = String(b.coverDocId || '').trim();
      const bookingRef = String(b.bookingRef || '').trim();
      const linkedTableRef = String(b.linkedTableRef || '').trim();
      if (!coverDocId && !bookingRef) return res.status(400).json({ ok: false, error: 'coverDocId or bookingRef required' });

      const db = admin.firestore();

      // ── Recompute the bill total from the cover's own rounds (falling back
      //    to the linked / bookingRef table doc when the cover has none — the
      //    same robustness the table-pay flow needs; see loadTabForBill).
      const bill = await P.loadTabForBill(db, { coverDocId: coverDocId || bookingRef, bookingRef: bookingRef, linkedTableRef: linkedTableRef });
      const billTotal = bill.total;

      const billPatch = {
        paymentStatus: 'bill_requested',
        billRequestedAt: new Date().toISOString(),
        orderTotal: billTotal,
        tabTotal: billTotal,
      };

      // ── Stamp the table doc(s). The captain is paged solely off the
      //    tableReservations doc, so confirm only on a real write.
      let notified = false;
      if (linkedTableRef) {
        const tRef = db.collection('tableReservations').doc(linkedTableRef);
        const snap = await tRef.get();
        if (!snap.exists) return res.json({ ok: false, reason: 'table_gone' });
        if (isSettled(snap.data() || {})) return res.json({ ok: false, reason: 'already_settled' });
        await tRef.update(billPatch);
        notified = true;
      } else {
        const qs = await db.collection('tableReservations').where('bookingRef', '==', bookingRef).get();
        if (qs.empty) return res.json({ ok: false, reason: 'no_table' });
        let anySettled = false;
        qs.forEach(function (d) { if (isSettled(d.data() || {})) anySettled = true; });
        if (anySettled) return res.json({ ok: false, reason: 'already_settled' });
        const ps = [];
        qs.forEach(function (d) { ps.push(d.ref.update(billPatch)); });
        await Promise.all(ps);
        notified = ps.length > 0;
      }

      // ── Mirror onto the cover (best-effort).
      if (notified && (coverDocId || bookingRef)) {
        try { await db.collection('covers').doc(coverDocId || bookingRef).set(billPatch, { merge: true }); }
        catch (e) { console.warn('[requestBill] cover mirror failed (non-fatal):', e && e.message); }
      }

      return res.json({ ok: true, billTotal: billTotal, notified: notified });
    } catch (e) {
      console.error('[requestBill] fatal:', e);
      return res.status(500).json({ ok: false, error: e.message || 'request_bill_failed' });
    }
  }
);
