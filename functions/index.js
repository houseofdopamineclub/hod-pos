// ════════════════════════════════════════════════════════
// HOD Cloud Functions — entry point
// ────────────────────────────────────────────────────────
// Functions exported:
//   1. pollAggregatorEmails      (scheduled, every 5 min) — Gmail poll
//   2. manualPoll                (callable)              — on-demand poll
//   3. smsWebhook                (HTTP)                  — SMS Forwarder app
//   4. onAggregatorBookingCreated(Firestore trigger)     — auto-assign table
//   5. onAggregatorBookingUpdated(Firestore trigger)     — handle cancellations
//   6. sendBookingEmail          (callable)              — Brevo email send
// ════════════════════════════════════════════════════════
const functions = require('firebase-functions');
const admin = require('firebase-admin');
admin.initializeApp();
const ownerDailyWhatsApp = require('./owner-daily-whatsapp/handler');

// ── NEW (Phase 3 — 2026-06-15): customer money/payment writes move server-side.
//    selfOrderPlace + requestBill recompute prices from venueMenu before writing
//    tabRounds / bill_requested; createTableBillOrder + verifyTableBillPayment are
//    the Razorpay-verified table-bill mark-paid. Both share hodPricing.js.
//    RAZORPAY_KEY_ID / RAZORPAY_SECRET must already be set (same secrets wallet recharge uses).
const selfOrder = require('./selfOrderPlace');
exports.selfOrderPlace = selfOrder.selfOrderPlace;
exports.requestBill    = selfOrder.requestBill;

const tableBill = require('./tableBillPayment');
exports.createTableBillOrder   = tableBill.createTableBillOrder;
exports.verifyTableBillPayment = tableBill.verifyTableBillPayment;

// ── NEW (Phase 4 — 2026-06-15): verifyBookingCover — server-verified prepaid table
//    wallet (no mint; clamps to the real captured amount). Client fails open to legacy.
const bookingCover = require('./bookingCoverPayment');
exports.verifyBookingCover = bookingCover.verifyBookingCover;

// ── NEW (2026-06-25): Manager Discount OTP — captain discounts trigger a 6-digit
//    code WhatsApp'd to the managers; PIN stays a silent fallback. Template
//    `manager_discount_otp` is already created + approved on Meta.
const managerOtp = require('./managerOtp');
exports.requestManagerDiscountOtp = managerOtp.requestManagerDiscountOtp;
exports.verifyManagerDiscountOtp  = managerOtp.verifyManagerDiscountOtp;


const { fetchUnreadAggregatorEmails, markAsRead, applyLabel } = require('./gmailPoll');
const { tryAllParsers } = require('./parsers');
const { aiExtractBooking } = require('./aiExtract');
const { autoAssignTable } = require('./autoAssign');
const { sendBrevoEmail, buildAggregatorConfirmationHtml } = require('./brevo');

const REGION = 'asia-south1'; // Mumbai — closest to HOD's users

// ════════════════════════════════════════════════════════
// 1. Scheduled Gmail poll — every 5 minutes
// ════════════════════════════════════════════════════════
exports.pollAggregatorEmails = functions
  .region(REGION)
  .runWith({
    timeoutSeconds: 180,
    memory: '256MB',
    secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'BREVO_API_KEY', 'GEMINI_API_KEY']
  })
  .pubsub.schedule('every 5 minutes')
  .timeZone('Asia/Kolkata')
  .onRun(async () => {
    return runPoll();
  });

// ════════════════════════════════════════════════════════
// 2. Manual poll — callable from admin UI for testing/backfill
// ════════════════════════════════════════════════════════
exports.manualPoll = functions
  .region(REGION)
  .runWith({
    timeoutSeconds: 180,
    memory: '256MB',
    secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'BREVO_API_KEY', 'GEMINI_API_KEY']
  })
  .https.onCall(async (data, context) => {
    // Optional: check for admin claim. For now, anyone authenticated can call.
    // if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Auth required');
    return await runPoll();
  });

async function runPoll() {
  const startedAt = Date.now();
  let found = 0, processed = 0, skipped = 0, failed = 0;
  const errors = [];

  try {
    const { gmail, messages } = await fetchUnreadAggregatorEmails(50);
    found = messages.length;
    console.log(`[pollAggregatorEmails] Found ${found} unread aggregator emails`);

    for (const msg of messages) {
      try {
        let parsed = tryAllParsers(msg);

        // 🧠 AI fallback — only runs when the regex parsers miss
        if (!parsed) {
          const ai = await aiExtractBooking(
            { from: msg.from, subject: msg.subject, body: msg.body, referenceDateISO: istTodayISO() },
            process.env.GEMINI_API_KEY
          );
          if (ai === null) {
            // AI unavailable / errored → don't lose it, send to Needs Review tray.
            // 🛟 Only mark the email read once the tray write is CONFIRMED. If the
            // write fails, leave it UNREAD so the next poll retries it (never drop).
            const ok = await writeUnparsedBooking(msg, 'email', null, 'ai_unavailable');
            if (ok) {
              await markAsRead(gmail, msg.messageId);
              await applyLabel(gmail, msg.messageId, 'HOD/NeedsReview');
              console.log(`[needs-review] AI unavailable: subject="${msg.subject}"`);
              skipped++;
            } else {
              console.error(`[needs-review] tray write FAILED, leaving unread for retry: subject="${msg.subject}"`);
              failed++;
            }
            continue;
          }
          if (ai.isBooking === false) {
            // AI is sure this is NOT a booking (promo / OTP / payout) → safe to skip
            await markAsRead(gmail, msg.messageId);
            await applyLabel(gmail, msg.messageId, 'HOD/Processed');
            console.log(`[skip] AI: not a booking: subject="${msg.subject}"`);
            skipped++;
            continue;
          }
          const confident = ai.confidence >= 0.75 && ai.guestName && ai.bookingDate && ai.partySize > 0;
          if (confident) {
            parsed = ai; // 🧠 trust the AI
          } else {
            // AI found a booking but isn't fully sure → Needs Review tray (confirm write first).
            const ok = await writeUnparsedBooking(msg, 'email', ai, 'low_confidence');
            if (ok) {
              await markAsRead(gmail, msg.messageId);
              await applyLabel(gmail, msg.messageId, 'HOD/NeedsReview');
              console.log(`[needs-review] low confidence (${ai.confidence}): subject="${msg.subject}"`);
              skipped++;
            } else {
              console.error(`[needs-review] tray write FAILED, leaving unread for retry: subject="${msg.subject}"`);
              failed++;
            }
            continue;
          }
        }

        const docId = `${parsed.source}-${parsed.externalId}`;
        await saveAggregatorBooking(docId, parsed, msg);
        await markAsRead(gmail, msg.messageId);
        await applyLabel(gmail, msg.messageId, 'HOD/Processed');
        processed++;
      } catch (e) {
        console.error(`[error] Processing message ${msg.messageId}:`, e);
        errors.push({ messageId: msg.messageId, subject: msg.subject, error: e.message });
        failed++;
      }
    }
  } catch (e) {
    console.error('[pollAggregatorEmails] Fatal:', e);
    throw new functions.https.HttpsError('internal', e.message);
  }

  const tookMs = Date.now() - startedAt;
  console.log(`[pollAggregatorEmails] Done in ${tookMs}ms: ${processed} processed, ${skipped} skipped, ${failed} failed`);
  return { found, processed, skipped, failed, tookMs, errors };
}

// ════════════════════════════════════════════════════════
// 3. SMS webhook — for SMS Forwarder Android app (post-APK)
// ────────────────────────────────────────────────────────
// SMS Forwarder app config:
//   URL: https://asia-south1-hod-tickets.cloudfunctions.net/smsWebhook
//   Headers: Content-Type: application/json, X-SMS-Secret: <your secret>
//   Body: {"from":"%from%","text":"%text%","sentStamp":"%sentStamp%"}
// ════════════════════════════════════════════════════════
exports.smsWebhook = functions
  .region(REGION)
  .runWith({
    timeoutSeconds: 30,
    memory: '256MB',
    secrets: ['SMS_WEBHOOK_SECRET', 'BREVO_API_KEY', 'GEMINI_API_KEY']
  })
  .https.onRequest(async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    // Optional secret header check
    const expectedSecret = process.env.SMS_WEBHOOK_SECRET;
    if (expectedSecret && req.headers['x-sms-secret'] !== expectedSecret) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const { from, text, sentStamp } = req.body || {};
    if (!text) {
      res.status(400).json({ error: 'Missing text' });
      return;
    }

    try {
      // Pass SMS shape: { from, text } — tryAllParsers routes SMS messages
      // to parseZomatoSMS based on presence of `text` field
      let parsed = tryAllParsers({ from: from || '', text });

      // 🧠 AI fallback for SMS
      if (!parsed) {
        const smsRaw = { messageId: 'sms_' + (sentStamp || Date.now()), from: from || '', subject: '', body: text, text };
        const ai = await aiExtractBooking(
          { from: from || '', text, referenceDateISO: istTodayISO() },
          process.env.GEMINI_API_KEY
        );
        if (ai === null) {
          // 🛟 If the tray write fails, return 500 so the SMS Forwarder app
          // RETRIES later (SMS has no "unread" state to re-poll — never drop).
          const ok = await writeUnparsedBooking(smsRaw, 'sms', null, 'ai_unavailable');
          if (ok) { res.json({ ok: false, reason: 'sent to needs-review (ai unavailable)' }); }
          else { res.status(500).json({ ok: false, reason: 'tray write failed — please retry' }); }
          return;
        }
        if (ai.isBooking === false) {
          res.json({ ok: false, reason: 'not a booking' });
          return;
        }
        const confident = ai.confidence >= 0.75 && ai.guestName && ai.bookingDate && ai.partySize > 0;
        if (!confident) {
          const ok = await writeUnparsedBooking(smsRaw, 'sms', ai, 'low_confidence');
          if (ok) { res.json({ ok: false, reason: 'sent to needs-review (low confidence)' }); }
          else { res.status(500).json({ ok: false, reason: 'tray write failed — please retry' }); }
          return;
        }
        parsed = ai;
      }

      const docId = `${parsed.source}-${parsed.externalId}`;
      await saveAggregatorBooking(docId, parsed, {
        messageId: 'sms_' + (sentStamp || Date.now()),
        from: from || '',
        subject: '',
        body: text
      });

      res.json({ ok: true, source: parsed.source, externalId: parsed.externalId });
    } catch (e) {
      console.error('[smsWebhook] Error:', e);
      res.status(500).json({ error: e.message });
    }
  });

// ════════════════════════════════════════════════════════
// 4. New aggregator booking → auto-assign table
// ════════════════════════════════════════════════════════
exports.onAggregatorBookingCreated = functions
  .region(REGION)
  .runWith({
    timeoutSeconds: 60,
    memory: '256MB',
    secrets: ['BREVO_API_KEY']
  })
  .firestore.document('aggregatorBookings/{bookingId}')
  .onCreate(async (snap, context) => {
    const booking = snap.data();
    const bookingId = context.params.bookingId;

    // Skip cancellations arriving as first event (rare)
     // 🆕 2026-06-17 — A booking that is BORN cancelled = a cancellation (email/SMS)
    // that found NO existing booking doc to flip (e.g. the cancel email carries the
    // FULL name "Aatish Sah" but the SMS booked under the short name "Aatish" →
    // different match key → no match). Previously we dropped it, so the cancellation
    // was INVISIBLE and the real table stayed blocked. Now surface it as a
    // NEEDS-REVIEW row badged as a cancellation so door staff free the right table.
    if (booking.status === 'cancelled') {
      console.log(`[onAggregatorBookingCreated] Unmatched cancellation ${bookingId} — surfacing for manual review`);
      try {
        await createTableReservation(bookingId, booking, {
          needsManualReview: true,
          reason: 'CANCELLED on ' + (booking.source || 'aggregator') + ' — could not auto-match a booking. Find this guest and free their table.',
          isCancellationReview: true
        });
      } catch (e) {
        console.error(`[onAggregatorBookingCreated] Failed to surface cancellation ${bookingId}:`, e);
      }
      return null;
    }

    // Skip Zomato new-bookings flagged as needsManualEntry — these have no usable details
    if (booking.needsManualEntry) {
      console.log(`[onAggregatorBookingCreated] Booking ${bookingId} flagged needsManualEntry — door staff will fill in from District app`);
      // Still create a tableReservation entry with needsManualReview so it appears in door view
      await createTableReservation(bookingId, booking, {
        needsManualReview: true,
        reason: 'Awaiting details from District app'
      });
      return null;
    }

    try {
      const result = await autoAssignTable(booking);
      await createTableReservation(bookingId, booking, result);
    } catch (e) {
      console.error(`[onAggregatorBookingCreated] Auto-assign failed for ${bookingId}:`, e);
      // Fallback: create with manual-review flag
      await createTableReservation(bookingId, booking, {
        needsManualReview: true,
        reason: 'Auto-assign error: ' + e.message
      });
    }

    return null;
  });

async function createTableReservation(aggBookingId, booking, assignResult) {
  const db = admin.firestore();
  const tableResRef = db.collection('tableReservations').doc();

  // Default missing date to TODAY so booking appears on door tablet's "today" filter.
  // This happens for Zomato bookings where email contains only customer name.
  // Door staff will see it under needsManualReview banner and update the date manually
  // by checking the District/Zomato app, OR via the SMS forwarder which provides full details.
    const todayStr = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0]; // IST today (was UTC — tagged post-midnight bookings a day early)
  const bookingDate = booking.bookingDate || todayStr;

  const data = {
    customerName: booking.guestName || '',
    phone: booking.guestPhone || '',
    partySize: parseInt(booking.partySize || 0, 10),
    date: bookingDate,
    arrivalTime: booking.arrivalTime || '',
    status: 'booked',
    bookedAt: new Date().toISOString(),
    bookingRef: 'AGG-' + (booking.externalId || aggBookingId.slice(0, 8)).toString().toUpperCase(),
    source: booking.source,
    aggregatorBookingId: aggBookingId,
    customerType: booking.customerType || 'Regular',
    notes: booking.notes || '',
    eventId: '',
    eventTitle: '',
    dateAssumed: !booking.bookingDate  // Flag so door staff knows date is a guess
  };

  if (assignResult.needsManualReview) {
    data.needsManualReview = true;
    data.manualReviewReason = assignResult.reason || '';
    data.isCancellationReview = !!assignResult.isCancellationReview; // 🆕 2026-06-17
    data.tableId = '';
    data.floor = '';
    data.floorLabel = '';
    data.seats = 0;
    data.isVip = false;
  } else {
    const t = assignResult.table;
    data.needsManualReview = false;
    data.tableId = t.id;
    data.floor = t.floor;
    data.floorLabel = t.floorLabel;
    data.seats = t.seats;
    data.isVip = !!t.vip;
    data.assignedAt = new Date().toISOString();
  }

  await tableResRef.set(data);

  // ALSO create a covers (wallet) doc — keyed by bookingRef so the wallet
  // link "?wallet=AGG-XXXXX" in the WhatsApp message resolves correctly.
  // Without this, the wallet UI falls back to the generic event ticket screen
  // instead of the proper "We're preparing your table" UI.
  if (!data.needsManualReview && data.tableId) {
    try {
      await db.collection('covers').doc(data.bookingRef).set({
        ref: data.bookingRef,
        bookingId: data.bookingRef,
        name: data.customerName,
        phone: data.phone,
        email: '',                          // aggregators don't share customer email
        coverBalance: 0,
        coverActivated: 0,
        coverUsed: 0,
        transactions: [],
        eventTitle: data.tableId + ' · ' + (data.floorLabel || data.floor || '') + ' · ' + data.date,
        tableId: data.tableId,
        floor: data.floor,
        floorLabel: data.floorLabel || '',
        date: data.date,
        arrivalTime: data.arrivalTime,
        partySize: data.partySize,
        isTableBooking: true,               // ← critical flag for table UI in wallet
        source: booking.source,             // 'swiggy' | 'eazydiner' | 'zomato'
        isAggregator: true,                 // distinguishes from direct hodclub.in bookings
        aggregatorBookingId: aggBookingId,
        createdAt: new Date().toISOString()
      });
      console.log(`[createTableReservation] Wallet doc created for ${data.bookingRef}`);
    } catch (coversErr) {
      console.error(`[createTableReservation] Failed to create covers doc for ${data.bookingRef}:`, coversErr);
      // Non-fatal — table reservation is still good, just wallet link will fall back to ticket UI
    }
  }

  // Link back from aggregator booking
  await admin.firestore().collection('aggregatorBookings').doc(aggBookingId).update({
    tableReservationId: tableResRef.id,
    assignedTableId: data.tableId || '',
    autoAssignAt: new Date().toISOString(),
    needsManualReview: !!data.needsManualReview
  });

  console.log(`[createTableReservation] Created ${tableResRef.id} for ${booking.source}-${booking.externalId} → ${data.tableId || '(needs manual review)'}`);
}

// ════════════════════════════════════════════════════════
// 5. Aggregator booking updated → handle cancellations / mods
// ════════════════════════════════════════════════════════
exports.onAggregatorBookingUpdated = functions
  .region(REGION)
  .runWith({
    timeoutSeconds: 30,
    memory: '256MB',
    secrets: ['BREVO_API_KEY']
  })
  .firestore.document('aggregatorBookings/{bookingId}')
  .onUpdate(async (change, context) => {
    const before = change.before.data();
    const after = change.after.data();
    const bookingId = context.params.bookingId;

    const tableResId = after.tableReservationId;

    // Cancellation: free the table
    if (before.status !== 'cancelled' && after.status === 'cancelled') {
      if (tableResId) {
        await admin.firestore().collection('tableReservations').doc(tableResId).update({
          status: 'cancelled',
          cancelledAt: new Date().toISOString(),
          cancelReason: `${after.source} cancellation (aggregator)`
        });
        console.log(`[onAggregatorBookingUpdated] Cancelled tableReservation ${tableResId} (from ${after.source})`);
      }
      return null;
    }

    // Modification: update arrival time / party size if changed
    if (tableResId && (before.arrivalTime !== after.arrivalTime || before.partySize !== after.partySize)) {
      const updates = {};
      if (before.arrivalTime !== after.arrivalTime) updates.arrivalTime = after.arrivalTime;
      if (before.partySize !== after.partySize) updates.partySize = after.partySize;
      updates.modifiedAt = new Date().toISOString();
      await admin.firestore().collection('tableReservations').doc(tableResId).update(updates);
      console.log(`[onAggregatorBookingUpdated] Updated tableReservation ${tableResId} with`, updates);
    }

    return null;
  });

// ════════════════════════════════════════════════════════
// 6. Brevo email send (replaces EmailJS — callable from frontend)
// ────────────────────────────────────────────────────────
// Frontend usage:
//   const fn = firebase.functions().httpsCallable('sendBookingEmail');
//   await fn({ to, toName, subject, htmlContent });
// ════════════════════════════════════════════════════════
exports.sendBookingEmail = functions
  .region(REGION)
  .runWith({
    timeoutSeconds: 30,
    memory: '256MB',
    secrets: ['BREVO_API_KEY']
  })
  .https.onCall(async (data, context) => {
    const { to, toName, subject, htmlContent, textContent, from } = data || {};
    if (!to || !subject || !htmlContent) {
      throw new functions.https.HttpsError('invalid-argument', 'Missing to / subject / htmlContent');
    }
    try {
      const result = await sendBrevoEmail({ to, toName, subject, htmlContent, textContent, from });
      return result;
    } catch (e) {
      console.error('[sendBookingEmail] Brevo error:', e.message);
      throw new functions.https.HttpsError('internal', e.message);
    }
  });

// ════════════════════════════════════════════════════════
// Helpers
// ════════════════════════════════════════════════════════

// IST "today" as YYYY-MM-DD — gives the AI a reference for "today"/"tomorrow".
function istTodayISO() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

// Anything the parser + AI could not confidently read goes here → it shows up
// in the POS "Needs Review" tray for a one-tap manual add.
// Returns TRUE only if the write is confirmed, FALSE on failure — the caller
// uses this to decide whether to mark the source message handled or leave it for
// a retry, so nothing is ever silently dropped. Never throws.
async function writeUnparsedBooking(raw, channel, ai, reason) {
  try {
    const db = admin.firestore();
    const mid = raw.messageId || ('msg_' + Date.now());
    const docId = `${channel}_${String(mid).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80)}`;
    await db.collection('unparsedBookings').doc(docId).set({
      channel,                 // 'email' | 'sms'
      reason,                  // 'ai_unavailable' | 'low_confidence'
      status: 'pending',
      source: (ai && ai.source) || 'unknown',
      guessGuestName: (ai && ai.guestName) || '',
      guessGuestPhone: (ai && ai.guestPhone) || '',
      guessPartySize: (ai && ai.partySize) || 0,
      guessBookingDate: (ai && ai.bookingDate) || '',
      guessArrivalTime: (ai && ai.arrivalTime) || '',
      aiConfidence: (ai && typeof ai.confidence === 'number') ? ai.confidence : null,
      rawFrom: raw.from || '',
      rawSubject: raw.subject || '',
      rawBody: String(raw.body || raw.text || '').slice(0, 4000),
      rawMessageId: mid,
      createdAt: new Date().toISOString(),
    }, { merge: true });
    console.log(`[writeUnparsedBooking] queued ${docId} (${reason})`);
    return true;
  } catch (e) {
    console.error('[writeUnparsedBooking] failed (non-fatal):', e && e.message);
    return false;
  }
}

async function saveAggregatorBooking(docId, parsed, raw) {
  const db = admin.firestore();
  const ref = db.collection('aggregatorBookings').doc(docId);
  const existing = await ref.get();

  const now = new Date().toISOString();
  const payload = {
    source: parsed.source,
    externalId: parsed.externalId,
    status: parsed.status,
    guestName: parsed.guestName || '',
    guestPhone: parsed.guestPhone || '',
    partySize: parsed.partySize || 0,
    bookingDate: parsed.bookingDate || '',
    arrivalTime: parsed.arrivalTime || '',
    customerType: parsed.customerType || 'Regular',
    notes: parsed.notes || '',
    heldUntil: parsed.heldUntil || '',
    needsManualEntry: !!parsed.needsManualEntry,
    rawMessageId: raw.messageId,
    rawSubject: raw.subject || '',
    rawFrom: raw.from || '',
    lastUpdated: now
  };

  if (!existing.exists) {
    payload.createdAt = now;
    await ref.set(payload);
    console.log(`[saveAggregatorBooking] Created ${docId} (${parsed.status})`);
  } else {
    // Update — covers cancellations + modifications keyed off externalId
    await ref.update(payload);
    console.log(`[saveAggregatorBooking] Updated ${docId} → ${parsed.status}`);
  }

  return docId;
}

// ════════════════════════════════════════════════════════
// 7. Backfill missing covers docs for old aggregator bookings (one-time)
//    Call this once after deploy to fix bookings that were created before
//    the covers-creation code was added.
// ════════════════════════════════════════════════════════
exports.backfillAggregatorCovers = functions
  .region(REGION)
  .runWith({ timeoutSeconds: 120, memory: '256MB' })
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const snap = await db.collection('tableReservations')
      .where('source', 'in', ['swiggy', 'eazydiner', 'zomato'])
      .get();

    let created = 0, skipped = 0, failed = 0;

    for (const doc of snap.docs) {
      const r = doc.data();
      if (!r.bookingRef || !r.tableId) { skipped++; continue; }

      const coverRef = db.collection('covers').doc(r.bookingRef);
      const existing = await coverRef.get();
      if (existing.exists) { skipped++; continue; }

      try {
        await coverRef.set({
          ref: r.bookingRef,
          bookingId: r.bookingRef,
          name: r.customerName || '',
          phone: r.phone || '',
          email: '',
          coverBalance: 0,
          coverActivated: 0,
          coverUsed: 0,
          transactions: [],
          eventTitle: r.tableId + ' · ' + (r.floorLabel || r.floor || '') + ' · ' + r.date,
          tableId: r.tableId,
          floor: r.floor || '',
          floorLabel: r.floorLabel || '',
          date: r.date || '',
          arrivalTime: r.arrivalTime || '',
          partySize: r.partySize || 0,
          isTableBooking: true,
          source: r.source,
          isAggregator: true,
          aggregatorBookingId: r.aggregatorBookingId || '',
          createdAt: new Date().toISOString()
        });
        created++;
        console.log(`[backfill] Created covers doc for ${r.bookingRef}`);
      } catch (e) {
        failed++;
        console.error(`[backfill] Failed for ${r.bookingRef}:`, e.message);
      }
    }

    return { totalScanned: snap.size, created, skipped, failed };
  });

// ════════════════════════════════════════════════════════
// 8. Backfill missing date on aggregator bookings (one-time)
//    Fixes Zomato bookings where parser couldn't extract a date
//    so they appear on the door tablet's "today" filter.
// ════════════════════════════════════════════════════════
exports.backfillAggregatorDates = functions
  .region(REGION)
  .runWith({ timeoutSeconds: 120, memory: '256MB' })
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
      const todayStr = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0]; // IST today (was UTC — tagged post-midnight bookings a day early)

    const snap = await db.collection('tableReservations')
      .where('source', 'in', ['swiggy', 'eazydiner', 'zomato'])
      .get();

    let updated = 0, skipped = 0, failed = 0;

    for (const doc of snap.docs) {
      const r = doc.data();
      if (r.date && r.date.length >= 8) { skipped++; continue; }  // already has a date

      try {
        await doc.ref.update({
          date: todayStr,
          dateAssumed: true,
          dateBackfilledAt: new Date().toISOString()
        });
        updated++;
        console.log(`[backfillDates] Set date=${todayStr} on ${r.bookingRef || doc.id} (${r.customerName})`);
      } catch (e) {
        failed++;
        console.error(`[backfillDates] Failed for ${doc.id}:`, e.message);
      }
    }

    return { totalScanned: snap.size, updated, skipped, failed, defaultedTo: todayStr };
  });
// Booking rescue webhook (additive) — recreates paid bookings that never
// reached Firestore because the customer's phone dropped after payment.
exports.razorpayBookingWebhook = require('./bookingRescueWebhook').razorpayBookingWebhook;
// Staff auth + VAPT server functions (restored 2026-12-01 from GitHub; the Mac copy of
// staff-auth.js was the older pre-VAPT version). releaseUnusedAllocatedTable stays on
// ./table-release (Mac version).
const staffAuth = require("./staff-auth");
exports.staffLogin = staffAuth.staffLogin;
exports.setStaffPin = staffAuth.setStaffPin;
exports.migrateStaffPins = staffAuth.migrateStaffPins;
exports.enforceStaffAuthVersion = staffAuth.enforceStaffAuthVersion;
exports.migrateStaffAuthVersions = staffAuth.migrateStaffAuthVersions;
exports.manageStaffAccess = staffAuth.manageStaffAccess;
exports.setManagerPin = staffAuth.setManagerPin;
exports.redeemTableWallet = staffAuth.redeemTableWallet;
exports.searchPrintedBills = staffAuth.searchPrintedBills;
exports.mirrorPosKotToKds = require("./kdsMirror").mirrorPosKotToKds;
Object.assign(exports, require('./myBookingsLookup'));
// WhatsApp webhook = AI booking bot + QR lead capture (merged 2026-07-25).
// The old whatsapp-leads.js standalone file is no longer used — safe to delete.
exports.whatsappWebhook = require("./whatsappBot").whatsappWebhook;
exports.retryPendingBotInbound = require("./whatsappBot").retryPendingBotInbound;
exports.whatsappInboxAdmin = require("./whatsappInboxAdmin").whatsappInboxAdmin;

// DM Enquiries — manager-only Boss Mode endpoint.
exports.businessEnquiriesAdmin = require("./businessEnquiriesAdmin").businessEnquiriesAdmin;
// Private, summary-only owner sales endpoints.
const ownerSalesPrivate = require('./ownerSalesPrivate');
exports.ownerSalesLinkAdmin = ownerSalesPrivate.ownerSalesLinkAdmin;
exports.ownerSalesSummary = ownerSalesPrivate.ownerSalesSummary;
exports.sendBookingEmailSecure = require("./public-reservations").sendBookingEmailSecure;
exports.releaseUnusedAllocatedTable = require("./table-release").releaseUnusedAllocatedTable;

exports.publicEvents = require("./public-reservations").publicEvents;
exports.ownerDailyWhatsAppAdmin = ownerDailyWhatsApp.ownerDailyWhatsAppAdmin;
exports.ownerDailyWhatsAppSchedule = ownerDailyWhatsApp.ownerDailyWhatsAppSchedule;
exports.eventDriveImportAdmin = require("./event-drive-import/handler").eventDriveImportAdmin;
exports.ownerMonthlyWhatsAppAdmin = require('./owner-daily-whatsapp/monthly-handler').ownerMonthlyWhatsAppAdmin;
exports.ownerMonthlyWhatsAppSchedule = require('./owner-daily-whatsapp/monthly-handler').ownerMonthlyWhatsAppSchedule;

exports.metaAdsAdmin = require("./meta-ads/handler").metaAdsAdmin;

exports.eventListingAdmin = require("./event-listing/handler").eventListingAdmin;
exports.eventListingBmsPoll = require("./event-listing/handler").eventListingBmsPoll;

exports.youtubeShortsAdmin = require("./youtube-shorts/handler").youtubeShortsAdmin;
exports.youtubeShortsOAuth = require("./youtube-shorts/handler").youtubeShortsOAuth;
exports.youtubeShortsDaily = require("./youtube-shorts/handler").youtubeShortsDaily;

exports.renewInstagramToken = require("./instagramToken").renewInstagramToken;

// HOD Google Business: connection-only setup (no scheduler/public writes).
exports.googleBusinessAdmin = require('./google-business/handler').googleBusinessAdmin;
exports.googleBusinessOAuth = require('./google-business/handler').googleBusinessOAuth;
exports.googleBusinessAutomation = require('./google-business/handler').googleBusinessAutomation;
exports.googleBusinessReviews = require('./google-business/handler').googleBusinessReviews;

exports.academyCampaignAdmin = require('./academy-campaign/index').academyCampaignAdmin;

exports.academyWaitlist = require('./academy-campaign/index').academyWaitlist;

exports.academyCampaignWorker = require('./academy-campaign/index').academyCampaignWorker;

exports.academyCampaignReceipts = require('./academy-campaign/index').academyCampaignReceipts;

// Named Academy campaigns; existing worker trigger remains unchanged.
exports.academyCampaignNamedWorker = require('./academy-campaign/index').academyCampaignNamedWorker;

// HOD guest review exports — managed addition
exports.guestReviewAdmin = require("./guest-reviews/handler").guestReviewAdmin;
exports.guestReviewLink = require("./guest-reviews/handler").guestReviewLink;
exports.guestReviewDispatch = require("./guest-reviews/handler").guestReviewDispatch;
exports.guestReviewOwnerReport = require("./guest-reviews/handler").guestReviewOwnerReport;

// HOD owner target exports — managed addition
exports.ownerTargetAdmin = require("./owner-targets/handler").ownerTargetAdmin;
exports.ownerTargetSchedule = require("./owner-targets/handler").ownerTargetSchedule;

exports.ownerTargetRefresh = require("./owner-targets/handler").ownerTargetRefresh;
exports.retainCoverHistory = require("./financial-history/handler").retainCoverHistory;
exports.retainTableHistory = require("./financial-history/handler").retainTableHistory;
exports.archiveToSheets = require("./sheetsSync").archiveToSheets;
exports.manualArchive = require("./sheetsSync").manualArchive;

// HOD Club WhatsApp promos (Boss -> Messaging -> Promos). Sends only from 96864 44906.
Object.assign(exports, require('./club-promo'));
