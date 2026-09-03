// ════════════════════════════════════════════════════════════════════════
// HOD — BOOKING COVER: SERVER-SIDE CREATE OF A PREPAID TABLE WALLET
// (Phase 4 — 2026-06-15 · mirrors walletRechargeWebhook / bookingRescueWebhook)
// ────────────────────────────────────────────────────────────────────────
//
// WHAT THIS CLOSES:
//   The customer site creates a prepaid table-booking wallet (`covers` doc
//   with a non-zero coverBalance) DIRECTLY from the browser inside the
//   Razorpay success handler — two paths in hodclub.in/index.html:
//     • saveBooking()      — HODTAB event-prepaid Table-for-4 / VVIP-Table-6
//                            (coverBalance = the TABLE price only)
//     • _finalizeReserve() — floor-picker TBL-* weekend cover charge
//                            (coverBalance = the cover charge = full payment)
//   It is the LAST browser money-write to coverBalance (wallet TOP-UP /
//   recharge already moved server-side via createWalletOrder +
//   verifyRechargePayment; the customer UPDATE path is locked by rules v8).
//
// HOW IT WORKS (synchronous, instant — unlike the webhook backstop):
//   The browser calls this right after a Razorpay `pay_` success. We:
//     a. Fetch the payment from Razorpay's API (PROVES it is captured and
//        gives us the REAL captured amount — never a client-claimed number).
//     b. Clamp the wallet balance to that captured amount:
//          coverBalance = min(claimed coverAmount, captured amount)
//        so a forger can NEVER redeem more than they actually paid (no mint),
//        while the legitimate HODTAB split (table price < full ticket total)
//        is still honoured. A claim ABOVE the captured amount is clamped and
//        flagged (amountSuspicious) for Khushi to review — never blocked.
//     c. Create the `covers` doc transactionally + idempotently (keyed by
//        paymentId), with a top-level `paymentId` field so the existing
//        bookingRescueWebhook idempotency probe (where paymentId ==) also
//        sees it and never double-creates.
//
// FAIL-OPEN (Khushi's rule — a paying guest is NEVER blocked):
//   The client calls this FIRST; on ANY non-OK response or outage it falls
//   back to its original direct `covers` write (legacy). So a function outage
//   can never stop a prepaid table booking from getting its wallet. The
//   bookingRescueWebhook remains the second backstop on a full client drop.
//
// SECURITY NOTE: because the client retains a fail-open legacy write, this
//   alone does not let Firestore rules fully DENY a browser coverBalance
//   create yet — that final rule-lock is safe only once every cover-create
//   path (incl. HODTAB) has a verified non-client backstop. This phase makes
//   the HAPPY path server-verified (serverVerified:true) — the same
//   incremental step the recharge flow took before its rules were locked.
//
// WHERE THIS FILE GOES — wire it in index-additions.js / index.js:
//   const bookingCover = require('./bookingCoverPayment');
//   exports.verifyBookingCover = bookingCover.verifyBookingCover;
// RAZORPAY_KEY_ID / RAZORPAY_SECRET must already be set (same secrets the
// wallet recharge + bill payment functions use).
// ════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
const { onRequest } = require('firebase-functions/v2/https');

if (!admin.apps.length) admin.initializeApp();

// Same guard rails the wallet recharge flow uses.
const MIN_INR = 1;
const MAX_INR = 10000000; // ₹1,00,00,000

// ── Fetch the payment from Razorpay's API (server-to-server) to PROVE it is
//    actually captured before we credit anything. The captured `amount` is
//    the ONLY source of truth for how much the wallet may hold.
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

// Strip anything that is NOT a safe, non-money display field. The client may
// send these for a nicer wallet card; they can never affect the balance.
function safeStr(v, max) {
  return String(v == null ? '' : v).slice(0, max || 200);
}

// ════════════════════════════════════════════════════════════════════
// verifyBookingCover — create a prepaid table wallet with a SERVER-VERIFIED
// balance. Body:
//   { paymentId, coverRef, coverAmount, kind?,
//     name?, phone?, email?, eventTitle?, eventId?,
//     tableId?, floor?, floorLabel?, date?, arrivalTime?, partySize?,
//     tableTier? }
// Resp: { ok:true, verified:true, created, newBalance, paymentId }
// ════════════════════════════════════════════════════════════════════
exports.verifyBookingCover = onRequest(
  { region: 'asia-south1', secrets: ['RAZORPAY_KEY_ID', 'RAZORPAY_SECRET'], cors: true, timeoutSeconds: 30, memory: '256MiB' },
  async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return res.status(204).send('');
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

      const body = req.body || {};
      const paymentId = safeStr(body.paymentId, 64);
      const coverRef = safeStr(body.coverRef, 128);

      // Only ever act on a REAL online payment. (Free / cash-pending / demo
      // bookings never carry a captured Razorpay payment and must NOT mint a
      // wallet here — the client/door own those, exactly as today.)
      if (paymentId.indexOf('pay_') !== 0) {
        return res.status(400).json({ ok: false, error: 'Not an online payment' });
      }
      if (!coverRef) return res.status(400).json({ ok: false, error: 'Missing coverRef' });

      // ── PROVE the payment + read the REAL captured amount ──
      const payment = await fetchRazorpayPayment(paymentId);
      if (!payment || payment.status !== 'captured') {
        // Never create a wallet off an un-captured payment.
        return res.status(402).json({ ok: false, error: 'Payment not captured' });
      }
      const captured = Math.round((payment.amount || 0) / 100); // paise → ₹
      if (!Number.isFinite(captured) || captured < MIN_INR || captured > MAX_INR) {
        return res.status(400).json({ ok: false, error: 'Captured amount out of range' });
      }

      // Claimed redeemable balance (HODTAB sends the TABLE price only; the
      // floor-picker sends the full cover charge). Clamp to what was actually
      // captured so the wallet can NEVER exceed the money paid.
      const claimedRaw = Number(body.coverAmount);
      const claimed = Number.isFinite(claimedRaw) && claimedRaw > 0 ? Math.round(claimedRaw) : captured;
      const coverBalance = Math.min(claimed, captured);
      // Flag (don't block) if the browser asked for MORE than was paid.
      const amountSuspicious = claimed > captured + 5;
      const suspiciousReason = amountSuspicious
        ? `Claimed ₹${claimed} but only ₹${captured} captured`
        : '';

      const nowIso = new Date().toISOString();
      const db = admin.firestore();
      const docRef = db.collection('covers').doc(coverRef);
      // GLOBAL replay guard. This endpoint is public (no auth), so a captured
      // pay_… could otherwise be replayed with a NEW coverRef to mint a second
      // funded wallet. A ledger doc keyed by paymentId makes each captured
      // payment fund EXACTLY ONE cover, transactionally. (Our own client always
      // reuses the SAME coverRef per payment, so it only ever hits the
      // idempotent-retry branch — never the replay branch.)
      const ledgerRef = db.collection('coverPaymentLedger').doc(paymentId);

      const result = await db.runTransaction(async (txn) => {
        // ALL reads first (Firestore transaction rule).
        const ledgerSnap = await txn.get(ledgerRef);
        const snap = await txn.get(docRef);

        // If this payment already funded a DIFFERENT cover → replay → no-op.
        if (ledgerSnap.exists) {
          const led = ledgerSnap.data() || {};
          if (led.coverRef && led.coverRef !== coverRef) {
            return { replay: true, ledgerCoverRef: led.coverRef };
          }
        }
        // Claim the payment for this coverRef on any credit/verify branch.
        const claimLedger = () => {
          if (!ledgerSnap.exists) {
            txn.set(ledgerRef, { paymentId, coverRef, amount: coverBalance, at: nowIso });
          }
        };
        const newTx = {
          type: 'table_prepay',
          amount: coverBalance,
          paymentId,
          at: nowIso,
          serverVerified: true,
          verifiedAt: nowIso,
        };
        // Non-money display fields (safe to take from the client).
        const meta = {
          ref: coverRef, bookingId: coverRef,
          name: safeStr(body.name, 100),
          phone: safeStr(body.phone, 20),
          email: safeStr(body.email, 200),
          eventTitle: safeStr(body.eventTitle, 200),
          eventId: safeStr(body.eventId, 128),
          tableId: safeStr(body.tableId, 64),
          floor: safeStr(body.floor, 64),
          floorLabel: safeStr(body.floorLabel, 64),
          date: safeStr(body.date, 32),
          arrivalTime: safeStr(body.arrivalTime, 32),
          tableTier: safeStr(body.tableTier, 32),
        };
        const ps = Math.max(1, parseInt(body.partySize, 10) || 1);

        if (!snap.exists) {
          // Fresh create — the normal happy path (booking refs are unique).
          txn.set(docRef, {
            ...meta,
            partySize: ps,
            coverBalance,
            coverActivated: coverBalance,
            coverUsed: 0,
            transactions: [newTx],
            coverCharge: coverBalance,
            paymentStatus: 'paid',
            paymentId, // top-level → bookingRescueWebhook idempotency probe sees it
            isTableBooking: true,
            tablePrePaid: true,
            serverVerified: true,
            createdAt: nowIso,
            amountSuspicious,
            suspiciousReason,
          });
          claimLedger();
          return { created: true, newBalance: coverBalance };
        }

        // Doc already exists (legacy client fallback already ran, the webhook
        // beat us, or this is a retry). Be idempotent and NEVER double-credit.
        const data = snap.data() || {};
        const txList = Array.isArray(data.transactions) ? data.transactions : [];
        const already = txList.some((t) => t && t.paymentId === paymentId);
        if (already) {
          // Already recorded for this payment → just upgrade the verified flag.
          if (data.serverVerified !== true) {
            txn.update(docRef, { serverVerified: true });
          }
          claimLedger();
          return { created: false, newBalance: data.coverBalance || 0, idempotent: true };
        }
        // Cover exists WITHOUT this payment. Only fund it if it is currently
        // empty (a ₹0 stub) — never clobber an already-funded wallet.
        const cur = Number(data.coverBalance) || 0;
        if (cur > 0) {
          // Defensive: don't touch a funded wallet; just record verification.
          txn.update(docRef, { serverVerified: true });
          claimLedger();
          return { created: false, newBalance: cur, skippedFunded: true };
        }
        txn.update(docRef, {
          coverBalance,
          coverActivated: coverBalance,
          transactions: [...txList, newTx],
          coverCharge: coverBalance,
          paymentStatus: 'paid',
          paymentId,
          isTableBooking: true,
          tablePrePaid: true,
          serverVerified: true,
          amountSuspicious,
          suspiciousReason,
        });
        claimLedger();
        return { created: true, newBalance: coverBalance };
      });

      // A captured payment already funded a DIFFERENT cover → replay → refuse
      // (do not mint a second wallet). Our own client never reaches this (it
      // reuses one coverRef per payment); only a direct replay would.
      if (result && result.replay) {
        return res.status(409).json({ ok: false, error: 'Payment already used for another booking' });
      }

      return res.json({
        ok: true,
        verified: true,
        created: !!result.created,
        newBalance: result.newBalance,
        paymentId,
      });
    } catch (e) {
      console.error('[verifyBookingCover] fatal:', e);
      return res.status(500).json({ ok: false, error: 'Could not verify cover: ' + (e.message || 'unknown') });
    }
  }
);
