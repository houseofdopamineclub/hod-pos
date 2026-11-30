const functionsV1 = require("firebase-functions");
const admin = require("firebase-admin");
const crypto = require("crypto");

if (admin.apps.length === 0) admin.initializeApp();
const db = admin.firestore();

// ── Release authorization scope ─────────────────────────────────────────────
const ROSTER_COLLECTION = "posStaff";

function sha256Hex(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function setCors(res) {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Cache-Control", "no-store");
}

async function callerClaims(req, allowLegacyVersion = false) {
  const h = req.headers.authorization || "";
  const m = h.match(/^Bearer (.+)$/);
  if (!m) return null;
  try {
    const claims = await admin.auth().verifyIdToken(m[1]);
    if (typeof claims.staffId !== "string" || claims.uid !== claims.staffId) return null;
    const snap = await db.collection(ROSTER_COLLECTION).doc(claims.staffId).get();
    if (!snap.exists) return null;
    const data = snap.data();
    if (data.active === false) return null;
    const rosterVersion = Number.isInteger(data.authVersion) ? Number(data.authVersion) : null;
    const tokenVersion = Number.isInteger(claims.authVersion) ? Number(claims.authVersion) : null;
    if (rosterVersion === null || tokenVersion === null) {
      return allowLegacyVersion && rosterVersion === null
        && (tokenVersion === null || tokenVersion === 0) ? claims : null;
    }
    return rosterVersion === tokenVersion ? claims : null;
  } catch { return null; }
}

function releaseNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function releaseCloseMoney(a, b) {
  return Math.abs(releaseNumber(a) - releaseNumber(b)) <= 1;
}

function releaseMillis(value) {
  if (value && typeof value.toMillis === "function") return value.toMillis();
  if (value && typeof value.toDate === "function") return value.toDate().getTime();
  const parsed = new Date(value || "").getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function releaseTenderMethod(value) {
  const method = String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (method === "qr" || method === "phonepe" || method === "googlepay") return "upi";
  if (method === "debitcard" || method === "creditcard") return "card";
  return method;
}

function releaseAddTender(map, method, amount) {
  const normalized = releaseTenderMethod(method);
  const value = releaseNumber(amount);
  if (!normalized || !Number.isFinite(value) || value < 0) return false;
  map[normalized] = (map[normalized] || 0) + value;
  return true;
}

function releaseTenderMap(tenders) {
  if (!Array.isArray(tenders) || tenders.length === 0) return null;
  const result = {};
  for (const tender of tenders) {
    if (!tender || !releaseAddTender(result, tender.method, tender.amount)) return null;
  }
  return result;
}

function releaseTendersMatch(actual, expected) {
  const actualKeys = Object.keys(actual || {}).sort();
  const expectedKeys = Object.keys(expected || {}).sort();
  if (actualKeys.join("|") !== expectedKeys.join("|")) return false;
  const actualTotal = actualKeys.reduce((sum, key) => sum + releaseNumber(actual[key]), 0);
  const expectedTotal = expectedKeys.reduce((sum, key) => sum + releaseNumber(expected[key]), 0);
  return releaseCloseMoney(actualTotal, expectedTotal)
    && expectedKeys.every((key) => releaseCloseMoney(actual[key] || 0, expected[key] || 0));
}

function releaseItemFingerprint(items) {
  if (!Array.isArray(items)) return "";
  return items
    .filter((item) => item && releaseNumber(item.qty) > 0)
    .map((item) => [
      String(item.n || item.name || "").trim(),
      releaseNumber(item.p == null ? item.price : item.p).toFixed(2),
      releaseNumber(item.qty).toFixed(2),
    ].join("\u001f"))
    .sort().join("\u001e");
}

function releaseRoundItems(rounds) {
  const result = [];
  for (const round of Array.isArray(rounds) ? rounds : []) {
    for (const item of Array.isArray(round && round.items) ? round.items : []) {
      if (item && releaseNumber(item.qty) > 0) result.push(item);
    }
  }
  return result;
}

function releaseRoundFingerprint(rounds) {
  return JSON.stringify((Array.isArray(rounds) ? rounds : []).map((round) => ({
    roundNum: releaseNumber(round && round.roundNum),
    placedAt: releaseMillis(round && round.placedAt),
    activatedAt: releaseMillis(round && round.activatedAt),
    status: String(round && round.status || ""),
    items: releaseItemFingerprint(round && round.items),
    roundTotal: releaseNumber(round && round.roundTotal),
  })));
}

function releaseBillTotal(data) {
  const amounts = data && data.amounts;
  if (amounts && Number.isFinite(Number(amounts.total))) return Number(amounts.total);
  return Number.isFinite(Number(data && data.total)) ? Number(data.total) : NaN;
}

function releaseBillSerial(data, id) {
  return String(data && (data.billNumber || data.invoiceNumber) || id || "");
}

function releaseBillSnapshot(snap) {
  const data = snap.data() || {};
  return {
    docId: String(snap.id),
    reservationId: String(data.reservationId || ""),
    billNumber: String(data.billNumber || ""),
    invoiceNumber: String(data.invoiceNumber || ""),
    total: releaseBillTotal(data),
    items: Array.isArray(data.items) ? data.items : [],
    tenders: Array.isArray(data.tenders) ? data.tenders : [],
    createdAtMs: releaseMillis(data.createdAt),
  };
}

function releaseFinalBill(snaps, reservationDocId, bookingRef, paidAt) {
  const candidates = [];
  for (const snap of (snaps && snaps.docs) || []) {
    const data = snap.data() || {};
    if (String(data.reservationId || "") !== reservationDocId || data.kind !== "bill") continue;
    if (bookingRef && data.bookingRef && String(data.bookingRef) !== bookingRef) continue;
    if (data.prePayment === true || data.isDuplicate === true || data.roundBill === true) continue;
    if (["nc", "nccomp", "owner", "billdue"].includes(String(data.paymentMethod || "").toLowerCase())) continue;
    if (!String(data.billNumber || data.invoiceNumber)
      || !Number.isFinite(releaseBillTotal(data))
      || !Array.isArray(data.items)
      || !Array.isArray(data.tenders)
      || data.tenders.length === 0) continue;
    candidates.push({ snap, data, bill: releaseBillSnapshot(snap) });
  }
  candidates.sort((a, b) =>
    (b.bill.createdAtMs - a.bill.createdAtMs) || String(b.snap.id).localeCompare(String(a.snap.id)));
  if (candidates.length === 0) return null;
  const selected = candidates[0];
  const paidAtMs = releaseMillis(paidAt);
  if (!selected.bill.createdAtMs
      || (paidAtMs && selected.bill.createdAtMs + 1000 < paidAtMs)) {
    throw Object.assign(
      new Error("Final bill is still syncing. Wait for the settled invoice and try Release again."),
      { status: 409, reason: "final_bill_pending" },
    );
  }
  return selected;
}

function releaseExpectedTenders(reservation) {
  const amountPaid = Math.max(0, releaseNumber(reservation.amountPaid));
  const walletPaid = Math.max(0, releaseNumber(reservation.walletPaidAmount));
  const expected = {};
  if (walletPaid > 1 && !releaseAddTender(expected, "wallet", walletPaid)) return null;
  const nonWallet = Math.max(0, amountPaid - walletPaid);
  const splits = Array.isArray(reservation.paymentSplits) ? reservation.paymentSplits : [];
  if (splits.length > 0) {
    for (const split of splits) {
      if (!["cash", "card", "upi"].includes(releaseTenderMethod(split && split.method))) return null;
      if (!releaseAddTender(expected, split && split.method, split && split.amount)) return null;
    }
    const splitTotal = Object.keys(expected)
      .filter((key) => key !== "wallet")
      .reduce((sum, key) => sum + releaseNumber(expected[key]), 0);
    return releaseCloseMoney(splitTotal, nonWallet) ? expected : null;
  }
  const modeParts = String(reservation.paymentMode || "").toLowerCase().split("+");
  const method = modeParts[modeParts.length - 1] || "";
  if (!["cash", "card", "upi"].includes(releaseTenderMethod(method))) return null;
  if (nonWallet <= 1 || !releaseAddTender(expected, method, nonWallet)) return null;
  return expected;
}

function releaseOrdinarySettlement(reservation, selectedBill) {
  if (!selectedBill) {
    throw Object.assign(
      new Error("Final bill is still syncing. Wait for the settled invoice and try Release again."),
      { status: 409, reason: "final_bill_pending" },
    );
  }
  if (reservation.billStale === true) {
    throw Object.assign(
      new Error("This table has a newer order after its last bill. Print and settle the final bill before Release."),
      { status: 409, reason: "bill_stale" },
    );
  }
  const rounds = Array.isArray(reservation.tabRounds) ? reservation.tabRounds : [];
  // Preparing/served is fulfillment status, not financial proof. The exact
  // invoice remains authoritative: its chronology, item fingerprint,
  // billStale guard, amount, tender, and wallet-ledger checks still gate Release.
  const currentItems = releaseRoundItems(rounds);
  if (currentItems.length === 0
      || releaseItemFingerprint(currentItems) !== releaseItemFingerprint(selectedBill.data.items)) {
    throw Object.assign(
      new Error("Final bill items do not match the live table. Refresh and settle the latest order before Release."),
      { status: 409, reason: "order_changed" },
    );
  }
  if (!releaseCloseMoney(reservation.amountPaid, selectedBill.bill.total)) {
    throw Object.assign(
      new Error("Settled amount does not match the final invoice. Manager review required."),
      { status: 409, reason: "settlement_mismatch" },
    );
  }
  const expected = releaseExpectedTenders(reservation);
  const actual = releaseTenderMap(selectedBill.data.tenders);
  if (!expected || !actual || !releaseTendersMatch(actual, expected)) {
    throw Object.assign(
      new Error("Final invoice tenders do not match the recorded settlement."),
      { status: 409, reason: "tender_mismatch" },
    );
  }
  const walletRows = Array.isArray(reservation.walletRedemptions)
    ? reservation.walletRedemptions : [];
  const walletTotal = walletRows.reduce(
    (sum, entry) => sum + Math.max(0, releaseNumber(entry && entry.amount)), 0);
  if (!releaseCloseMoney(walletTotal, reservation.walletPaidAmount)) {
    throw Object.assign(
      new Error("Wallet redemption ledger is incomplete. Do not release this table."),
      { status: 409, reason: "wallet_mismatch" },
    );
  }
  return {
    finalInvoice: releaseBillSerial(selectedBill.data, selectedBill.snap.id),
    finalBill: selectedBill.bill,
    finalBillTotal: selectedBill.bill.total,
    settlementTenders: selectedBill.bill.tenders,
    roundFingerprint: releaseRoundFingerprint(rounds),
  };
}

// Captains may release only a genuinely unused allocation, a legacy wallet-only
// settlement, a corrected zero-balance row, or an ordinary fully settled bill.
// The browser cannot delete tableReservations under strict rules and cannot
// prove absence of activity, so the server verifies the live row plus durable
// KOT/KDS/final-bill evidence and archives/deletes atomically.
const releaseUnusedAllocatedTable = functionsV1
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
    try {
      const caller = await callerClaims(req);
      if (!caller) { res.status(403).json({ ok: false, reason: "forbidden" }); return; }
      const rosterSnap = await db.collection(ROSTER_COLLECTION).doc(String(caller.staffId)).get();
      const roster = rosterSnap.exists ? rosterSnap.data() : {};
      const roles = Array.isArray(caller.roles) ? caller.roles : [caller.role];
      const mayRelease = roles.some((r) => ["admin", "manager", "captain", "steward"].includes(String(r)))
        || roster.canCaptain === true
        || roster.canSettle === true;
      if (!mayRelease) { res.status(403).json({ ok: false, reason: "forbidden" }); return; }

      const reservationDocId = String((req.body || {}).reservationDocId || "").trim();
      if (!reservationDocId || reservationDocId.length > 300 || reservationDocId.includes("/")) {
        res.status(400).json({ ok: false, reason: "invalid_input" }); return;
      }
      const resvRef = db.collection("tableReservations").doc(reservationDocId);
      const historyRef = db.collection("tableHistory").doc(reservationDocId);
      let released = null;

      await db.runTransaction(async (tx) => {
        const resvSnap = await tx.get(resvRef);
        if (!resvSnap.exists) {
          const historySnap = await tx.get(historyRef);
          const archived = historySnap.exists ? historySnap.data() : null;
          const bookingRef = String(archived && archived.bookingRef || "");
          const markerId = bookingRef && !bookingRef.includes("/") && bookingRef.length <= 300
            ? bookingRef : reservationDocId;
          const markerSnap = await tx.get(db.collection("releasedReservations").doc(markerId));
          if (archived && String(archived.releaseReservationDocId || reservationDocId) === reservationDocId
              && markerSnap.exists
              && String(markerSnap.data().reservationDocId || reservationDocId) === reservationDocId) {
            released = { tableId: String(archived.tableId || ""), releasedAt: archived.releasedAt };
            return;
          }
          throw Object.assign(new Error("Table allocation was already released"), { status: 404, reason: "not_found" });
        }
        const reservation = resvSnap.data() || {};
        const bookingRef = String(reservation.bookingRef || "");
        // Group/corporate metadata is not itself a reason to trap a table.
        // The activity/payment checks below are the authoritative safety gate.
        if (!reservation.tableId) {
          throw Object.assign(new Error("This table requires manager release"), { status: 409, reason: "manager_release_required" });
        }

        // Keep the existing wallet-only and zero-balance predicates intact.
        // Their legacy data can legitimately have no final invoice and can
        // retain permanent KOTs after an item was corrected to zero.
        const evidenceReads = [
          tx.get(db.collection("posKOTs").where("reservationId", "==", reservationDocId).limit(1)),
          tx.get(db.collection("posKDSItems").where("reservationId", "==", reservationDocId).limit(1)),
        ];
        if (bookingRef) {
          evidenceReads.push(tx.get(db.collection("posKOTs").where("bookingRef", "==", bookingRef).limit(1)));
        }
        const evidence = await Promise.all(evidenceReads);
        const hasDurableActivity = evidence.some((snap) => !snap.empty);
        const redemptions = Array.isArray(reservation.walletRedemptions) ? reservation.walletRedemptions : [];
        const walletRedemptionTotal = redemptions.reduce(
          (sum, entry) => sum + Math.max(0, Number((entry && entry.amount) || 0)), 0);
        const amountPaid = Math.max(0, Number(reservation.amountPaid || 0));
        const walletPaidAmount = Math.max(0, Number(reservation.walletPaidAmount || 0));
        const paymentMode = String(reservation.paymentMode || "").toLowerCase();
        const billSettled = reservation.paymentStatus === "paid"
          && (!!reservation.paidAt || !!reservation.paymentMode);
        const settledByWalletOnly =
          billSettled
          && paymentMode === "wallet"
          && amountPaid > 0
          && walletPaidAmount >= amountPaid - 1
          && walletRedemptionTotal >= amountPaid - 1
          && (!Array.isArray(reservation.paymentSplits) || reservation.paymentSplits.length === 0)
          && reservation.movedToBillDue !== true
          && reservation.billDuePartial !== true
          && reservation.complimentary !== true;
        const managerDisposition = paymentMode === "owner"
          || paymentMode === "nccomp"
          || paymentMode === "billdue"
          || paymentMode === "aggregator"
          || paymentMode === "zomato"
          || paymentMode === "swiggy"
          || paymentMode === "eazydiner"
          || reservation.ownerTab === true
          || reservation.complimentary === true
          || reservation.movedToBillDue === true
          || reservation.billDuePartial === true;
        // The browser's mode filter is only UX. Enforce the same narrow
        // ordinary-tender scope here for direct authenticated requests.
        const supportedOrdinaryMode =
          /^(?:wallet\+)?(?:cash|card|upi|split:(?:cash|card|upi)(?:\+(?:cash|card|upi))*)$/.test(paymentMode.trim());
        const ordinarySettlement =
          billSettled && supportedOrdinaryMode && !settledByWalletOnly && !managerDisposition;
        const hasReservationActivity =
          (Array.isArray(reservation.tabRounds) && reservation.tabRounds.length > 0)
          || Number(reservation.tabTotal || 0) > 0
          || redemptions.length > 0
          || Number(reservation.billPrintCount || 0) > 0
          || !!reservation.paidAt
          || !!reservation.paymentMode
          || reservation.status === "voided"
          || reservation.billStale === true;
        const rounds = Array.isArray(reservation.tabRounds) ? reservation.tabRounds : [];
        const hasCurrentItems = rounds.some((round) =>
          Array.isArray(round && round.items)
          && round.items.some((item) => Number((item && item.qty) || 0) > 0));
        const fullyVoidedZeroBalance =
          !hasCurrentItems
          && Number(reservation.tabTotal || 0) <= 0
          && amountPaid <= 0
          && walletPaidAmount <= 0
          && walletRedemptionTotal <= 0
          && reservation.movedToBillDue !== true
          && reservation.billDuePartial !== true
          && reservation.paymentStatus !== "paid";
        const genuinelyUnused = !hasDurableActivity && !hasReservationActivity;
        let settlement = null;
        let finalBill = null;
        if (ordinarySettlement) {
          const billSnaps = await tx.get(
            db.collection("posKOTs").where("reservationId", "==", reservationDocId).limit(500));
          // A bounded query that fills its bound is not proof of the final
          // invoice: Firestore may have hidden a newer bill/order behind the
          // arbitrary result set. Fail closed and make the captain retry after
          // the venue's journal is compacted/settled.
          if ((billSnaps.docs || []).length >= 500) {
            throw Object.assign(
              new Error("Settlement evidence is still syncing. Wait and try Release again."),
              { status: 409, reason: "bill_evidence_overflow" },
            );
          }
          finalBill = releaseFinalBill(billSnaps, reservationDocId, bookingRef, reservation.paidAt);
          settlement = releaseOrdinarySettlement(reservation, finalBill);
        }
        if (!genuinelyUnused && !settledByWalletOnly && !ordinarySettlement && !fullyVoidedZeroBalance) {
          throw Object.assign(new Error("This table is not empty or fully settled by wallet redemption"), {
            status: 409, reason: "table_has_activity",
          });
        }

        const releasedAt = new Date().toISOString();
        const releasedBy = String(caller.staffName || roster.name || caller.staffId || "Captain").slice(0, 100);
        const releaseReason = settledByWalletOnly
          ? "wallet-only-settled"
          : ordinarySettlement ? "fully-settled"
            : fullyVoidedZeroBalance ? "fully-voided-zero-balance" : "unused-allocation";
        const evidenceId = settlement
          ? `settlement-${sha256Hex(`${reservationDocId}:${settlement.finalInvoice}`).slice(0, 48)}`
          : null;
        const evidenceRef = evidenceId
          ? db.collection("posSettlementEvidence").doc(evidenceId) : null;
        const markerId = bookingRef && !bookingRef.includes("/") && bookingRef.length <= 300
          ? bookingRef : reservationDocId;
        const markerRef = db.collection("releasedReservations").doc(markerId);
        const markerSnap = await tx.get(markerRef);
        if (markerSnap.exists
            && markerSnap.data().reservationDocId
            && String(markerSnap.data().reservationDocId) !== reservationDocId) {
          throw Object.assign(new Error("Release marker belongs to another reservation. Manager review required."), {
            status: 409, reason: "marker_collision",
          });
        }
        const oldHistory = await tx.get(historyRef);
        if (oldHistory.exists) {
          throw Object.assign(new Error("A different archive already uses this reservation. Manager review required."), {
            status: 409, reason: "archive_collision",
          });
        }
        let evidenceSnap = null;
        if (evidenceRef) evidenceSnap = await tx.get(evidenceRef);
        if (evidenceSnap && evidenceSnap.exists
            && (String(evidenceSnap.data().reservationDocId || "") !== reservationDocId
              || String(evidenceSnap.data().roundFingerprint || "") !== String(settlement.roundFingerprint || "")
              || String(evidenceSnap.data().finalInvoiceNumber || "") !== String(settlement.finalInvoice || ""))) {
          throw Object.assign(new Error("Settlement evidence identity collision. Manager review required."), {
            status: 409, reason: "evidence_collision",
          });
        }
        const originalCaptain = String(reservation.captainName || "");
        const archive = {
          ...reservation,
          releaseReservationDocId: reservationDocId,
          releasedAt,
          sessionDuration: reservation.bookedAt
            ? Math.round((Date.now() - new Date(reservation.bookedAt).getTime()) / 60000)
            : null,
          // A captain may release another captain's table. Keep financial
          // attribution and record the releaser independently.
          captainName: originalCaptain || releasedBy,
          originalCaptainName: originalCaptain || null,
          releasedBy,
          releasedByStaffId: String(caller.staffId),
          releaseReason,
          ...(settlement ? {
            settlementEvidenceId: evidenceId,
            finalInvoiceNumber: settlement.finalInvoice,
            finalBillTotal: settlement.finalBillTotal,
            settlementTenders: settlement.settlementTenders,
            releaseRoundFingerprint: settlement.roundFingerprint,
          } : {}),
        };
        if (evidenceRef && (!evidenceSnap || !evidenceSnap.exists)) {
          tx.create(evidenceRef, {
            evidenceVersion: 1,
            evidenceId,
            reservationDocId,
            bookingRef,
            tableId: String(reservation.tableId || ""),
            releaseReason,
            finalInvoiceNumber: settlement.finalInvoice,
            finalBill: settlement.finalBill,
            roundFingerprint: settlement.roundFingerprint,
            amountPaid,
            walletPaidAmount,
            paymentMode,
            paymentSplits: Array.isArray(reservation.paymentSplits) ? reservation.paymentSplits : [],
            paidAt: reservation.paidAt || null,
            settledBy: reservation.settledBy || reservation.captainName || null,
            captainName: originalCaptain || null,
            releasedBy,
            releasedByStaffId: String(caller.staffId),
            billPrintLog: Array.isArray(reservation.billPrintLog) ? reservation.billPrintLog : [],
            discountOverrideLog: Array.isArray(reservation.discountOverrideLog)
              ? reservation.discountOverrideLog : [],
            voidLog: Array.isArray(reservation.voidLog) ? reservation.voidLog : [],
            sourceTableReservationPath: `tableReservations/${reservationDocId}`,
            finalBillPath: `posKOTs/${finalBill.snap.id}`,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
        tx.set(historyRef, archive);
        tx.set(markerRef, {
          reservationDocId,
          bookingRef,
          tableId: String(reservation.tableId || ""),
          floorLabel: String(reservation.floorLabel || reservation.floor || ""),
          releasedAt,
          releasedBy,
          releasedByStaffId: String(caller.staffId),
          releaseReason,
          ...(evidenceId ? { settlementEvidenceId: evidenceId } : {}),
        });
        tx.delete(resvRef);
        released = { tableId: String(reservation.tableId), releasedAt };
      });

      functionsV1.logger.info("releaseUnusedAllocatedTable completed", {
        staffId: String(caller.staffId),
        reservationDocId,
        tableId: released.tableId,
      });
      res.json({ ok: true, ...released });
    } catch (error) {
      const status = Number(error && error.status) || 500;
      const reason = String((error && error.reason) || "error");
      if (status >= 500) functionsV1.logger.error("releaseUnusedAllocatedTable failed", { code: reason });
      res.status(status).json({
        ok: false,
        reason,
        error: status < 500 ? String(error.message || "Release failed") : "Table release service unavailable",
      });
    }
  });

module.exports = { releaseUnusedAllocatedTable };
