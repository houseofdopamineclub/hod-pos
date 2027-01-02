import {DiningVisits,DiningRequest,alertName} from "./DiningRequests";
import { incompleteCombo, comboCorrection } from "@/lib/signature-order";
import {SignatureCombos,NyePicker,nyeLive,validNyeDraft} from "./NyePicker";
import { useState, useEffect, useRef, useCallback, useMemo, type ReactElement, type CSSProperties } from "react";
import { Link, useLocation } from "wouter";
import { useStaff } from "@/lib/staff-context";
import {
  upsertOpenBillDueRound, upsertOpenOwnerRound, addBillDuePayment, subscribeOpenNc,
  createBillDue, ensurePartialBillDueRow, sendBillDueNotice, checkCompCap, getNextToken, NC_COMP_CAP,
  type BillDueDoc, type NcPaymentMethod, type BillDueItem,
} from "@/lib/bill-due";
import { StaffLogin } from "@/components/StaffLogin";
import { logNotificationOutcome } from "@/lib/firestore-hod";
import {
  subscribeToHodReservations, subscribeToHodReservationsScoped, subscribeToTableHistory, fetchTableReservationsForNight, fetchStaleUnsettledTables, subscribeActiveWaiterCalls, markGuestArrived, transferRoundToTable, markRoundServed, markRoundActivated,
  ensureCoverForAggregatorArrival,
  markTablePaid, releaseTable, setReservationAggregator, updateRoundItems,
  setSettleRequest, clearSettleRequest,
  recordBillPrint, runBillBookkeepingBg,
  kotDestinationLabels, printKOT, printBill, AGGREGATOR_OPTIONS, getAggregatorDiscount,
  createWalkInTable, addRoundToTable, reassignTable, createProxyTable,
  recordKotVoid, recordWalkInDiscountOverride, getTabletFloor, setTabletFloor, printKOTVoid, allocateInvoiceNumber, allocateNcInvoiceNumber,
  voidBill, printBillVoid, assertCaptainCanVoid, recordCaptainVoidUsage,
  recordSilentPrePrintEdit,
  computeHodBreakdown, computeHodBreakdownAdjusted, isTableBillSettled, type TabletFloor,
  tableFloorForId,
  type HodTableReservation, type HodTabRound, type HodOrderItem,
  // 2026-05-15 — Captain × Cover wallet redemption (Khushi spec)
  redeemFromWalletAtTable, undoWalletRedemption, findCoverForRedemption,
  type WalletRedemption, type HodCover,
  // 2026-05-20 — COVER+TABLE linked-wallet live subscription (1-tap redeem path)
  subscribeToCoverById,
  // 2026-05-25 v3.4 (Khushi) — fallback resolver when door didn't write
  // linkedCoverDocId on the reservation; resolves cover by ref/bookingRef
  // so the 1-tap green button still shows at Mark Paid time.
  getCoverByRef,
  // 2026-05-20 — Customer-calls-captain: clear ping after captain acknowledges
  clearCustomerCallRequest,
  // 🆕 2026-05-28 v3.138 — Table-QR walk-in ordering (no payment). Customer
  // scans QR on table → fills name/phone → places order → captain banner.
  subscribeTableCallRequests, acknowledgeTableCallRequest, type HodTableCallRequest,
  // KDS ready-bumps green-flash the table card and can be acknowledged here.
  subscribeToReadyKDSItems, markKDSPickedUp, type HodKDSItem,
  // 2026-05-18 — Live menu category filtering (admin Menu CRM controls visibility + discount)
  subscribeToLiveMenuCategories, filterMenuByLiveCategories, type MenuCategory,
  // 🆕 2026-07-01 (Khushi) — record the moment a bill was first requested so the
  // Agents report can show a per-captain average settle speed (request → paid).
  stampBillRequestedAt,
  // 🆕 2026-07-22 (owner) — Service-Charge audit trail: every SC toggle
  // (off/on) and rate switch (10%→5%/restore) is stamped LIVE on the bill
  // screen so the Boss "Service Charges" audit tab shows who did what & when.
  appendScAuditEntry,
  // 🆕 2026-07-31 — STUCK-KOT alert (Pritam SMK5 2026-07-26): one-shot probe
  // ~90s after a KOT fires; any destination still un-printed raises a loud
  // on-tablet warning so the bar/kitchen printer gets checked IN THE MOMENT.
  getStuckKotDestinations, KOT_STUCK_ALERT_DELAY_MS,
  // 🆕 2026-08-07 (staff) — SPLIT BILL: non-alcoholic drinks go on the FOOD
  // paper; tobacco (stored alc:false too) must stay on the DRINKS paper.
  isHodItemTobacco,
} from "@/lib/firestore-hod";
// 🆕 2026-05-20 (Khushi) — Floor-plan dashboard replaces the list view. The
// HOD_TABLES const is ported from hodclub-patched/index.html so what captain
// taps == what the customer booked. Floor keys: dance/dining/rooftop.
import { HOD_TABLES, TABLET_FLOOR_TO_FLOORKEY, type FloorKey, type FloorTable } from "@/lib/floor-plan";
// 🆕 2026-06-08 (Khushi) — Reassign/Assign-Table picker now uses the SAME shared
// door config + pax (capacity) grouping + live occupancy as Door Mode's "New
// Table Booking", so the captain sees tables grouped "4 PAX / 6 PAX / 8 PAX …".
import { DOOR_TABLE_OPTIONS, doorVisibleProxySet, doorTableCapacity, doorTableOccupantAt, doorProxyLabel, doorFloorForTable } from "@/lib/door-tables";
import { subscribeToMenuOverrides } from "@/lib/firestore";
import { QrScanner } from "@/components/QrScanner";
import FixPaymentModal from "@/components/FixPaymentModal";
// Captain's picker reads the EFFECTIVE menu via useEffectiveMenu() — the
// editable Menu Editor (venueMenu) merged over the canonical static baseline
// (hod-menu.ts) — so it matches Menu CRM / Bar / customer wallet exactly,
// including items Khushi adds or prices she changes in the Menu Editor. OOS /
// discount overrides set by a manager apply on top, same as before.
import { useEffectiveMenu } from "@/lib/use-effective-menu";
import { usePeakPricing } from "@/lib/use-peak-pricing";
import { ensurePeakPricingWarm } from "@/lib/firestore";
import { startServerClock } from "@/lib/server-clock";
import { isAggregatorSourceForPeak } from "@/lib/peak-pricing";
import type { MenuItem, MenuOverride } from "@/lib/types";
import { formatINR, getOperationalNightStr, effectiveExpiryMs } from "@/lib/utils-pos";
import { WaiterCallBanner } from "@/components/WaiterCallBanner";
import { centeredPinPrompt, centeredAlert, centeredBusy, centeredConfirm, centeredTextPrompt, closeOnBackdrop } from "@/lib/centered-ui";
// 🆕 2026-07-12 (Khushi) — LIVE REPORTS mirrored into Captain Mode (Manager-PIN
// gated header button). Same component as Boss Mode → Sales → 🪩 Captain Reports.
import LiveReports from "./LiveReports";
import { getManagerDiscountOtp, getManagerApprovalOtp, MANAGER_APPROVAL_WHATSAPP_OTP, OTP_OFF, clearManagerDiscountOtp, verifyManagerDiscountOtp, type OtpContext } from "@/lib/manager-otp";
import { checkManagerPin } from "@/lib/manager-pin";
import { serverVerifyManagerPin } from "@/lib/staff-auth";
import { sendWhatsAppViaMetaShared } from "@/lib/wa-send";
// Shared with DoorMode so a single edit updates every WhatsApp message that
// includes the venue location. Plain Google Maps URL — never a Firebase
// Dynamic Link (those were shut down 2025-08-25).
import { HOD_LOCATION_URL } from "@/pages/DoorMode";
// 🆕 2026-06-07 (Khushi) — Captain Mode now has its own LIVE REPORTS (parity
// with Bar / Door). Reuses the Boss-mode LiveReports component verbatim (it is
// already table/floor-centric = the captain's domain, and its table accounting
// is architect-passed) rendered inside a fullscreen modal — identical numbers
// to Boss Mode, no duplicated/divergent accounting. Subscriptions only run
// while the modal is open (component mounts on open, unmounts on close).

// Firebase Cloud Functions — replaces Replit /api/whatsapp/*
// Set this to your Firebase Functions URL after deploying:
//   https://asia-south1-hod-tickets.cloudfunctions.net
// During local dev with Firebase emulator:
//   http://localhost:5001/hod-tickets/asia-south1
const WHATSAPP_CF_BASE = "https://asia-south1-hod-tickets.cloudfunctions.net";
// Manager PIN — guards: changing source after a bill is printed (L1/L7),
// marking paid without ever printing a bill (L9). ROTATING Manager PIN —
// owner-settable in Boss → Staff.
// Admin PIN — second-factor for the most dangerous moves: switching FROM an
// aggregator (e.g. Zomato 30%) → in-house mid-tab (which would otherwise
// silently strip the customer's pre-paid discount). It is server-verified and
// must belong to an active admin.
const SERVICE_CHARGE_RATE = 0.10;
// 🆕 2026-06-28 (Khushi BUG) — phantom "1 PENDING": a round can sit in status
// "preparing" with ZERO items if a captain adds a round then removes every item
// before printing (an empty husk). The booking modal already HIDES such husks
// (round-list filter at the BookingDetailModal), so the PENDING count/badges/
// filters MUST agree or the table blinks "1 KOT pending" while the modal says
// "No orders yet". A round is genuinely pending only when preparing AND it still
// has items. Use this single source everywhere "pending" is derived.
// 🆕 2026-07-03 (Khushi) — floor-from-table-id now lives in firestore-hod
// (tableFloorForId, imported above) so PROXY tables ("Proxy-2-GR"/"GR-PX1")
// route to THEIR floor instead of silently defaulting to first.

const isLivePreparingRound = (rd: HodTabRound | null | undefined): boolean =>
  !!rd && rd.status === "preparing" && (rd.items || []).length > 0;
// 🆕 2026-06-25 (Khushi) — aggregator refs (AGG-ND-ARJUN-20260625-1415) are too
// long to read on the tablet. Strip the embedded 8-digit YYYYMMDD date block for
// DISPLAY only (keeps platform + name + HHMM time → AGG-ND-ARJUN-1415). The
// stored ref is never changed — this is purely a display shortener.
const shortRef = (ref?: string | null): string =>
  (ref || "").replace(/-\d{8}-/i, "-");
// 🆕 2026-06-28 (Khushi) — SEQUENTIAL GST INVOICE NUMBER for table bills.
// A reprint already carries `invoiceNumber` on the live reservation → return it
// INSTANTLY and persist the record in the background (reuse, no realloc). The
// FIRST bill must AWAIT the atomic counter allocation inside recordBillPrint to
// get its number; fail-OPEN to the legacy ref-N (`fallback`) if the counter
// write is slow (6s) or denied so a bill NEVER fails to print.
async function resolveTableInvoiceNumber(
  docId: string,
  existing: string | undefined | null,
  fallback: string,
  fallbackDup: boolean,
  entry: { by: string; total: number; discountPct: number; aggregator: string; billNumberBase: string;
    printKind?: "preview" | "settle" },
  // 🆕 2026-07-17 (owner: false-DUPLICATE fix) — hints from the LIVE reservation
  // so the instant fast-path (existing invoice) can classify without awaiting
  // the txn: billStale = items changed since last print (→ REVISED), and
  // settleReceiptPrinted = a settle receipt was already printed (→ a second
  // settle print IS a duplicate). The background txn is still authoritative
  // for the persisted log row.
  hints?: { billStale?: boolean; settleReceiptPrinted?: boolean },
): Promise<{ billNumber: string; isDuplicate: boolean; revised: boolean }> {
  // Reprint — a number was already assigned on a PRIOR print. Persist the
  // record in the background, classify from hints, return instantly.
  if (existing) {
    runBillBookkeepingBg(() => recordBillPrint(docId, entry));
    if (entry.printKind === "settle" && !hints?.settleReceiptPrinted) {
      // FIRST settle receipt (normal preview→pay→receipt flow) — not a duplicate.
      return { billNumber: existing, isDuplicate: false, revised: false };
    }
    if (hints?.billStale) {
      // Items changed since the last print — REVISED bill, not a duplicate.
      return { billNumber: existing, isDuplicate: false, revised: true };
    }
    return { billNumber: existing, isDuplicate: true, revised: false };
  }
  // 🆕 2026-07-03 (Khushi — ONE bill series). First print: allocate the serial
  // FIRST in its own fast single-doc txn (posCounters only), THEN run the bill-
  // record txn with the serial pre-supplied. Before, one 6s race covered the
  // pre-read + counter txn + record txn — on slow venue wifi it often lost and
  // the paper fell back to the legacy ref series (HODENT-1 / WALKIN-…-1), which
  // is exactly the "different sequences" Khushi flagged. Now even if the record
  // txn is slow, the paper still carries the sequential HODfyNNN number (e.g. HOD2627001) and
  // the still-running record txn stamps the SAME serial on the doc when it lands.
  let allocated = "";
  try {
    allocated = await Promise.race([
      allocateInvoiceNumber(), // never rejects — returns "" on any failure
      new Promise<string>((res) => setTimeout(() => res(""), 5000)),
    ]);
  } catch { allocated = ""; }
  const rec = recordBillPrint(docId, allocated ? { ...entry, preAllocatedInvoice: allocated } : entry);
  rec.catch(() => {}); // keeps a post-race failure from becoming an unhandled rejection
  try {
    // AWAIT the txn so the DUPLICATE flag is the AUTHORITATIVE one from the
    // backend (a concurrent tablet may have already printed), not the possibly-
    // stale local snapshot count.
    const res = await Promise.race([
      rec,
      new Promise<Awaited<ReturnType<typeof recordBillPrint>>>((_, rej) =>
        setTimeout(() => rej(new Error("slow")), 6000)),
    ]);
    return { billNumber: res.invoiceNumber || res.billNumber, isDuplicate: res.isDuplicate, revised: res.revised };
  } catch {
    // Fail-open — record txn slow/denied. Print with the pre-allocated serial if
    // we got one (the in-flight txn will stamp the same number), else legacy ref-N.
    const fbRevised = fallbackDup && !!hints?.billStale;
    return { billNumber: allocated || fallback, isDuplicate: fallbackDup && !fbRevised, revised: fbRevised };
  }
}
// L6 — minimum gap between two thermal-bill prints for the same table; below
// this we ask the captain to confirm so they can't waste paper hammering the button.
const BILL_REPRINT_DEBOUNCE_MS = 10_000;
// D1 — manual discount % above this triggers Manager-PIN at Mark-Paid time.
// Aggregator-driven discounts (Zomato/EazyDiner) bypass this gate; only the
// captain-typed manualDiscount field is checked.
// 🆕 2026-06-26 (Khushi) — raised 25→50 so it never fires at/below the new
// 50% cap: a captain discount needs ONLY the Manager OTP (any-discount gate),
// not an additional PIN. Left as defense-in-depth for any >50% edge.
const HIGH_DISCOUNT_PIN_THRESHOLD = 50;
// D2 — waiving Service Charge on a tab above this rupee floor needs Manager PIN.
// Below this, comped SC is treated as a routine kindness (small chai/water tabs).
const SC_WAIVER_PIN_FLOOR = 1500;
// 🔴 2026-05-12 — D4: cap on every captain-typed discount field. Owners
// asked for a hard ceiling. Aggregator DEFAULTS (e.g. Zomato 30%) still flow
// through `aggregatorDiscount` from the booking. 🆕 2026-06-26 (Khushi) — cap
// raised 15→50 and the captain-typed discount now needs only the Manager
// WhatsApp OTP (PIN stays as the silent network-fail fallback) for any
// 0 → N change; the extra >25% PIN step was dropped (see threshold above).
const CAPTAIN_DISCOUNT_MAX = 50;
// 🔴 2026-05-13 (Khushi spec, round 6) — walk-in (Seat Walk-In Guest)
// modal is in-house only, discount capped at 10% (was 15%). Settle Bill
// still allows up to CAPTAIN_DISCOUNT_MAX since managers may need
// promo/loyalty headroom there.
const WALKIN_DISCOUNT_MAX = 10;

/** Clamp a captain-typed discount to the 15% cap; alert + return null if rejected. */
// 🆕 2026-05-27 v3.76 (Khushi LIVE-NIGHT) — in-app styled alert. Khushi: "any
// pop up u give, please give it on the screen, no browser pop up please".
// Mirrors the DoorMode helper so captain alerts (table-assign gate, void cap
// errors, etc.) feel native to the gold HOD palette. Auto-dismiss on backdrop,
// OK, or Escape. Pure DOM so no React state plumbing required.
function showAppAlert(message: string, title?: string) {
  if (typeof document === "undefined") return;
  const lines = message.split("\n").map((s) => s.trim()).filter(Boolean);
  const head = title || lines.shift() || "NOTICE";
  const body = lines.join("\n\n");
  const overlay = document.createElement("div");
  overlay.setAttribute("data-hod-alert", "1");
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.55);backdrop-filter:blur(6px);z-index:100000;display:flex;align-items:center;justify-content:center;padding:18px;font-family:'Manrope','Space Grotesk',sans-serif;animation:hodAlertFade .15s ease-out;";
  const card = document.createElement("div");
  card.style.cssText = "background:#fff;border:2px solid #000;border-radius:16px;max-width:420px;width:100%;box-shadow:none;color:#000;overflow:hidden;";
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  card.innerHTML =
    '<div style="padding:18px 20px 8px;border-bottom:1px solid #000;">' +
      '<div style="font-size:17px;font-weight:900;color:#000;letter-spacing:.4px;line-height:1.3;">' + esc(head) + '</div>' +
    '</div>' +
    '<div style="padding:16px 20px 20px;font-size:14px;line-height:1.55;color:#6B6B6B;font-weight:500;white-space:pre-wrap;">' + esc(body) + '</div>' +
    '<div style="padding:0 16px 16px;">' +
      '<button id="hod-app-alert-ok" type="button" style="width:100%;padding:14px;border-radius:11px;background:#FF90E8;border:none;color:#000;font-size:14px;font-weight:900;letter-spacing:.6px;cursor:pointer;text-transform:uppercase;font-family:inherit;">OK</button>' +
    '</div>';
  overlay.appendChild(card);
  if (!document.getElementById("hod-app-alert-style")) {
    const st = document.createElement("style");
    st.id = "hod-app-alert-style";
    st.textContent = "@keyframes hodAlertFade{from{opacity:0}to{opacity:1}}";
    document.head.appendChild(st);
  }
  function close() {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    document.removeEventListener("keydown", onKey);
  }
  function onKey(e: KeyboardEvent) { if (e.key === "Escape" || e.key === "Enter") close(); }
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  document.body.appendChild(overlay);
  const okBtn = document.getElementById("hod-app-alert-ok");
  if (okBtn) okBtn.addEventListener("click", close);
  document.addEventListener("keydown", onKey);
}

// 🆕 2026-07-31 — STUCK-KOT ALERT (Pritam SMK5 2026-07-26: two ff_bar drink
// KOTs reached the cloud but the bar PC never printed them — drinks never
// made). After a KOT fires, wait ~90s then ONE-SHOT probe its posKOTs doc
// (single getDoc — zero extra listener cost, same model as the runner-chit
// check). Any destination whose prints slot is still not "printed" raises a
// loud DOM alert (showAppAlert survives modal close/unmount, so the warning
// lands even if the captain has moved on). Fail-open: probe errors alert
// nothing — a flaky network must never cry wolf.
function scheduleStuckKotAlert(
  kotIdPromise: Promise<string | null>,
  roundNum: number,
  tableId: string,
  customerName?: string,
) {
  kotIdPromise.then((kotId) => {
    if (!kotId) return; // print write failed — the immediate notice already fired
    window.setTimeout(async () => {
      const stuck = await getStuckKotDestinations(kotId);
      if (!stuck || stuck.length === 0) return;
      const who = customerName ? ` (${customerName})` : "";
      const lines = stuck.map((s) => {
        // 🆕 2026-08-01 (TVIP7 self-order incident) — "__unsent__" means the KOT
        // doc STILL hasn't reached the cloud (deny/network window). The journal
        // will keep retrying and it will print late — but the captain must know
        // NOW so the bar/kitchen gets told verbally instead of nobody noticing.
        if (s.dest === "__unsent__") {
          return `R${roundNum} for ${tableId}${who} has NOT reached the printer system (network problem). It will print automatically when the connection returns — TELL the bar/kitchen the order verbally NOW.`;
        }
        const printer = /BAR/i.test(s.label) ? "bar printer" : /KITCHEN/i.test(s.label) ? "kitchen printer" : "printer";
        const extra = s.claimedBy ? ` Claimed by ${s.claimedBy}${s.lastError ? ` — ${s.lastError}` : ""} but not printed.` : " No print PC has picked it up.";
        return `${s.label} has NOT printed R${roundNum} for ${tableId}${who} — check the ${printer}.${extra}`;
      });
      showAppAlert(lines.join("\n"), "🚨 KOT STUCK — NOT PRINTED");
    }, KOT_STUCK_ALERT_DELAY_MS);
  }).catch(() => { /* fail-open */ });
}

// 🆕 2026-08-01 (owner: "bills delayed on ground floor under huge traffic") —
// same 90s watchdog as KOTs, but for the SETTLED BILL paper. If the bill doc
// still hasn't been claimed+printed by a print PC 90s after settle, the
// captain hears about it loudly instead of the guest waiting at the door.
// Single getDoc — zero extra listener cost. Fail-open like the KOT probe.
function scheduleStuckBillAlert(
  billDocId: string,
  tableId: string,
  billNumber?: string | null,
  customerName?: string,
) {
  if (!billDocId) return;
  window.setTimeout(async () => {
    try {
      const stuck = await getStuckKotDestinations(billDocId);
      if (!stuck || stuck.length === 0) return;
      const who = customerName ? ` (${customerName})` : "";
      const tag = billNumber ? `Invoice ${billNumber}` : "the bill";
      const lines = stuck.map((s) => {
        if (s.dest === "__unsent__") {
          return `${tag} for ${tableId}${who} has NOT reached the printer system (network problem). It will print automatically when the connection returns — reprint from Audit if the guest is waiting.`;
        }
        const extra = s.claimedBy ? ` Claimed by ${s.claimedBy}${s.lastError ? ` — ${s.lastError}` : ""} but not printed.` : " No print PC has picked it up.";
        return `${s.label} has NOT printed ${tag} for ${tableId}${who} — check the bill printer.${extra}`;
      });
      showAppAlert(lines.join("\n"), "🚨 BILL STUCK — NOT PRINTED");
    } catch { /* fail-open */ }
  }, KOT_STUCK_ALERT_DELAY_MS);
}

function clampCaptainDiscount(raw: number): number | null {
  const n = Math.max(0, Math.floor(Number(raw) || 0));
  if (n > CAPTAIN_DISCOUNT_MAX) {
    void centeredAlert(
      "DISCOUNT CAPPED",
      `Captain discount is capped at ${CAPTAIN_DISCOUNT_MAX}%.\nAsk a manager to apply anything higher.`,
      "error",
      true,
    );
    return null;
  }
  return n;
}

/** Prompt for the Manager PIN and verify against MANAGER_HASH. Returns true on success.
 *  2026-05-26 — uses centeredPinPrompt + centeredAlert (HOD-branded modal,
 *  no ugly browser popups). Fail-open: if DOM helpers throw, the helper
 *  itself falls back to window.prompt. */
// 🆕 2026-06-30 (Khushi) — brand label for an aggregator platform value. Shared
// by aggregator-BOOKING settles AND in-house bills paid via an app tender
// (Zomato / Swiggy / EazyDiner buttons next to Cash/Card/UPI).
function aggBrandLabel(name: string): string {
  const n = (name || "").toLowerCase();
  if (n.includes("swiggy")) return "Swiggy";
  if (n.includes("zomato") || n.includes("district")) return "Zomato";
  if (n.includes("eazy")) return "EazyDiner";
  if (n.includes("magicpin") || n.includes("magic")) return "Magicpin";
  return AGGREGATOR_OPTIONS.find((a) => a.value === name)?.label || "Aggregator";
}

// 🆕 2026-06-30 (Khushi) — the three in-house aggregator tenders. The `value`
// MUST contain a keyword the reporting layer's isInhouse() regex matches
// (swiggy|zomato|eazydiner) so an in-house bill settled here is reclassified as
// aggregator (EXCLUDED from in-house Net/Gross, reported as paid-by-platform).
const INHOUSE_AGG_TENDERS: Array<{ value: string; label: string }> = [
  { value: "zomato", label: "🍅 Zomato" },
  { value: "swiggy-dineout", label: "🛵 Swiggy" },
  { value: "eazydiner", label: "🍽 EazyDiner" },
];

async function requireManagerPin(reason: string): Promise<boolean> {
  const pin = await centeredPinPrompt(reason, true);
  if (!pin) return false;
  if (!(await checkManagerPin(pin))) { await centeredAlert("WRONG MANAGER PIN", "That PIN did not match. Action cancelled.", "error", true); return false; }
  return true;
}

/** 2026-06-25 (Khushi) — Manager approval for a captain discount via a one-time
 *  WhatsApp OTP. The server mints a 6-digit code (10-min, single-use) and sends
 *  it to the managers; the captain enters it here. The SAME box also accepts the
 *  Manager PIN, which stays as a SILENT FALLBACK: if the code can't be delivered
 *  (weak venue wifi) a manager who is present approves with the PIN. Returns true
 *  only on a confirmed OTP or PIN. Fail-open: a stalled/failed send never blocks —
 *  it just shows the "use the PIN" message. */
async function requireManagerApproval(reason: string, ctx: OtpContext): Promise<boolean> {
  // getManagerDiscountOtp REUSES this table's live code (one code per approval
  // session) so the captain never gets two OTPs where only one verifies.
  // 🔵 2026-06-26 (Khushi) — this server call takes ~5-6s; show a NON-DISMISSABLE
  // "sending code" spinner so the captain can't tap other buttons while waiting.
  let otp: Awaited<ReturnType<typeof getManagerDiscountOtp>> = OTP_OFF;
  const closeSendBusy = MANAGER_APPROVAL_WHATSAPP_OTP
    ? centeredBusy("📲 Sending approval code to the manager…\n\nPlease wait — don't tap anything.", true)
    : () => {};
  try {
    otp = await getManagerApprovalOtp(ctx); // sends nothing while OTP is off
  } finally {
    closeSendBusy();
  }
  const sent = otp.ok && otp.sentTo > 0;
  const head = sent
    ? `📲 A 6-digit code was sent to the manager's WhatsApp.\nEnter the CODE below — or the Manager PIN.\n\n`
    : MANAGER_APPROVAL_WHATSAPP_OTP
      ? `⚠️ Couldn't send the WhatsApp code (network).\nEnter the Manager PIN to approve.\n\n`
      : `🔐 Enter the Manager PIN to approve.\n\n`;
  // Track whether approval came via the WhatsApp OTP (vs the silent PIN fallback)
  // so we can show the OTP-specific success popup Khushi asked for.
  let verifiedViaOtp = false;
  const entered = await centeredPinPrompt(head + reason, true, async (val) => {
    const v = (val || "").trim();
    if (!v) return false;
    // PIN fallback first — local, instant, always works for a present manager.
    if (await checkManagerPin(v)) return true;
    // Otherwise verify the OTP server-side (single-use, 10-min expiry).
    if (otp.otpId) {
      // 🔵 2026-06-26 (Khushi) — verify takes ~3-5s; show the spinner ON TOP of
      // the PIN prompt so the captain sees progress and can't tap elsewhere.
      const closeVerifyBusy = centeredBusy("🔐 Verifying code…\n\nPlease wait.", true);
      let okv = false;
      try {
        okv = await verifyManagerDiscountOtp(otp.otpId, v);
      } finally {
        closeVerifyBusy();
      }
      // Burned server-side on success — drop the cache so the NEXT discount on
      // this table mints a fresh code instead of reusing a now-dead one.
      if (okv) {
        clearManagerDiscountOtp(ctx);
        verifiedViaOtp = true;
      }
      return okv;
    }
    return false;
  });
  // OTP-verified success screen: a clear ✅ tick + a nudge to tap CONFIRM
  // PAYMENT next, so the captain knows the code worked and what to do.
  if (entered && verifiedViaOtp) {
    await centeredAlert(
      "OTP VERIFIED",
      "Manager approval confirmed.\n\nNow tap the CONFIRM PAYMENT button to proceed.",
      "success",
      true, // Gumroad-brutalist theme
    );
  }
  return !!entered;
}

// V3 2026-05-10 — VOID BILL reasons. Distinct from item-void reasons because
// the failure modes are different: bill-void = customer/payment failure,
// item-void = kitchen/bar/staff failure.
const BILL_VOID_REASONS: string[] = [
  "CUSTOMER REFUSED TO PAY",
  "FOOD QUALITY ISSUE",
  "SERVICE ISSUE",
  "DISPUTED CHARGES",
  "GUEST WALKED OUT",
  "DUPLICATE BILL",
  "COMP — MGMT GIFT",
  "OTHER",
];

// V1 — Standard void reasons (Khushi-approved dropdown). "OTHER" forces a
// free-text note so we never lose the audit trail to a one-word category.
const VOID_REASONS: string[] = [
  "GUEST CHANGED MIND",
  "OUT OF STOCK",
  "WRONG ITEM SENT",
  "DAMAGED / SPILT",
  "STAFF ERROR",
  "COMP — GIFT TO GUEST",
  "GUEST DISSATISFIED",
  "OTHER",
];

/** V1 — VoidReasonModal: single-screen dialog that captures Manager PIN +
 *  reason dropdown + optional notes BEFORE the void is committed. Replaces
 *  the old prompt() / alert() chain so reasons are structured, audit-ready,
 *  and reportable. Mounts above the EditOrderModal. */
function VoidReasonModal({ voided, valueLost, roundNum, onCancel, onConfirm, skipPin }: {
  voided: Array<{ n: string; qty: number; p: number }>;
  valueLost: number;
  roundNum: number;
  onCancel: () => void;
  onConfirm: (data: { pin: string; reason: string; notes: string }) => Promise<void>;
  /** 🆕 2026-06-29 (Khushi) — when the captain reached this modal via the new
   *  "Void Items" button, manager approval was ALREADY collected up front via
   *  the WhatsApp OTP (requireManagerApproval). In that case skip the PIN field
   *  here so the captain isn't asked twice — we still capture the REASON. */
  skipPin?: boolean;
}) {
  const [pin, setPin] = useState("");
  const [reason, setReason] = useState<string>("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async () => {
    setErr("");
    if (!reason) { setErr("Pick a reason."); return; }
    if (reason === "OTHER" && !notes.trim()) { setErr("Type a note for 'Other'."); return; }
    // skipPin → manager already approved via WhatsApp OTP up front (Void Items
    // button); only capture the reason here, no second PIN.
    if (!skipPin) {
      if (pin.length !== 4) { setErr("Manager PIN is 4 digits."); return; }
      if (!(await checkManagerPin(pin))) { setErr("❌ Wrong Manager PIN."); setPin(""); return; }
    }
    setBusy(true);
    try {
      const finalReason = reason === "OTHER" ? notes.trim() : (notes.trim() ? `${reason} — ${notes.trim()}` : reason);
      await onConfirm({ pin, reason: finalReason, notes: notes.trim() });
    } catch (e: any) { setErr(e?.message || "Failed"); setBusy(false); }
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 10000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: "#fff", border: "2px solid #FF5733", borderRadius: 20, padding: 22, width: "100%", maxWidth: 420, maxHeight: "92vh", overflowY: "auto" }}>
        <div style={{ fontSize: 20, fontWeight: 900, color: "#FF5733", marginBottom: 6 }}>🚫 VOID FROM PRINTED KOT</div>
        <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 14 }}>Round {roundNum} · Bar/Kitchen will be auto-notified</div>

        <div style={{ background: "#FFF0EC", border: "1px solid #FF5733", borderRadius: 10, padding: "10px 12px", marginBottom: 14 }}>
          {voided.map((v, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 14, color: "#000", padding: "3px 0" }}>
              <span>{v.qty}× {v.n}</span>
              <span style={{ color: "#FF5733", fontWeight: 700 }}>−₹{v.p * v.qty}</span>
            </div>
          ))}
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6, paddingTop: 6, borderTop: "1px dashed #6B6B6B", fontSize: 16, fontWeight: 900 }}>
            <span style={{ color: "#000" }}>VALUE LOST</span>
            <span style={{ color: "#FF5733" }}>−₹{valueLost}</span>
          </div>
        </div>

        <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 6, fontWeight: 700 }}>REASON *</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
          {VOID_REASONS.map((r) => (
            <button key={r} onClick={() => setReason(r)} disabled={busy}
              style={{ padding: "7px 11px", borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: busy ? "not-allowed" : "pointer",
                background: reason === r ? "#FBF3D6" : "#fff",
                border: `1px solid ${reason === r ? "#000" : "#6B6B6B"}`,
                color: reason === r ? "#000" : "#6B6B6B" }}>
              {r}
            </button>
          ))}
        </div>

        <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 6, fontWeight: 700 }}>
          NOTES {reason === "OTHER" ? "*" : "(optional)"}
        </div>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy}
          placeholder={reason === "OTHER" ? "Required — describe what happened" : "e.g. table 5 sent it back"}
          style={{ width: "100%", padding: "10px 12px", borderRadius: 10, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 16, outline: "none", marginBottom: 14, boxSizing: "border-box" }} />

        {skipPin ? (
          <div style={{ background: "#E7F8EE", border: "2px solid #15803D", borderRadius: 10, padding: "10px 12px", marginBottom: 12, fontSize: 13, fontWeight: 800, color: "#15803D", textAlign: "center" }}>
            ✅ Manager approval confirmed — pick a reason and confirm the void.
          </div>
        ) : (
          <>
            <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 6, fontWeight: 700 }}>🔒 MANAGER PIN *</div>
            <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
              autoFocus disabled={busy} placeholder="4-digit PIN"
              onKeyDown={(e) => e.key === "Enter" && submit()}
              style={{ width: "100%", padding: "12px 14px", borderRadius: 10, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 21, letterSpacing: 8, textAlign: "center", outline: "none", marginBottom: 12, boxSizing: "border-box" }} />
          </>
        )}

        {err && <div style={{ fontSize: 14, color: "#FF5733", marginBottom: 10, textAlign: "center" }}>{err}</div>}

        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={onCancel} disabled={busy}
            style={{ flex: 1, padding: 12, borderRadius: 10, background: "transparent", border: "1px solid #000", color: "#6B6B6B", fontSize: 16, fontWeight: 700, cursor: busy ? "not-allowed" : "pointer" }}>
            Cancel
          </button>
          <button onClick={submit} disabled={busy}
            style={{ flex: 1.4, padding: 12, borderRadius: 10, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 16, fontWeight: 900, cursor: busy ? "not-allowed" : "pointer" }}>
            {busy ? "Voiding..." : "🚫 CONFIRM VOID"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** V3 2026-05-10 — VoidBillModal: Manager-PIN-gated dialog for voiding a
 *  WHOLE PRINTED BILL (customer refused to pay, food bad, etc.). Shows the
 *  bill total prominently so the manager understands the leakage they're
 *  approving. */
function VoidBillModal({ tableId, customerName, billTotal, onCancel, onConfirm }: {
  tableId: string;
  customerName: string;
  billTotal: number;
  onCancel: () => void;
  onConfirm: (data: { pin: string; reason: string; notes: string }) => Promise<void>;
}) {
  const [pin, setPin] = useState("");
  const [reason, setReason] = useState(BILL_VOID_REASONS[0]);
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setErr("");
    if (pin.length !== 4) { setErr("Enter 4-digit Manager PIN."); return; }
    if (reason === "OTHER" && !notes.trim()) { setErr("Notes required when reason is OTHER."); return; }
    setBusy(true);
    try { await onConfirm({ pin, reason, notes: notes.trim() }); }
    catch (e: unknown) { setErr(e instanceof Error ? e.message : "Failed to void bill."); setBusy(false); }
  };
  return (
    <div onClick={closeOnBackdrop(onCancel)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 5000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 460, background: "#fff", border: "2px solid #FF5733", borderRadius: 14, padding: 20, color: "#000" }}>
        <div style={{ fontSize: 20, fontWeight: 900, color: "#FF5733", marginBottom: 6 }}>🚫 VOID PRINTED BILL</div>
        <div style={{ fontSize: 14, color: "#6B6B6B", marginBottom: 10 }}>
          Use ONLY when the bill was printed but the customer cannot/will not pay. The bill stays on record for audit; the table is freed.
        </div>
        <div style={{ background: "#FFF0EC", border: "1px solid #FF5733", borderRadius: 10, padding: 12, marginBottom: 12 }}>
          <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 4 }}>TABLE / CUSTOMER</div>
          <div style={{ fontSize: 17, fontWeight: 800, color: "#000", marginBottom: 8 }}>{tableId} · {customerName || "—"}</div>
          <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 4 }}>BILL TOTAL TO BE VOIDED (LEAKAGE)</div>
          <div style={{ fontSize: 26, fontWeight: 900, color: "#FF5733" }}>₹{Math.round(billTotal)}</div>
        </div>

        <label style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 4, display: "block" }}>REASON</label>
        <select value={reason} onChange={(e) => setReason(e.target.value)}
          style={{ width: "100%", padding: "10px 12px", borderRadius: 10, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 16, marginBottom: 12, boxSizing: "border-box" }}>
          {BILL_VOID_REASONS.map((r) => <option key={r} value={r} style={{ background: "#fff" }}>{r}</option>)}
        </select>

        <label style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 4, display: "block" }}>
          NOTES {reason === "OTHER" ? "(REQUIRED)" : "(OPTIONAL)"}
        </label>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2}
          placeholder="What happened? (Will be stored in the audit trail.)"
          style={{ width: "100%", padding: "10px 12px", borderRadius: 10, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 16, marginBottom: 12, boxSizing: "border-box", resize: "vertical" }} />

        <label style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 4, display: "block" }}>MANAGER PIN</label>
        <input type="password" inputMode="numeric" pattern="[0-9]*" maxLength={4}
          value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
          style={{ width: "100%", padding: "12px 14px", borderRadius: 10, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 21, letterSpacing: 8, textAlign: "center", outline: "none", marginBottom: 12, boxSizing: "border-box" }} />

        {err && <div style={{ fontSize: 14, color: "#FF5733", marginBottom: 10, textAlign: "center" }}>{err}</div>}

        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={onCancel} disabled={busy}
            style={{ flex: 1, padding: 12, borderRadius: 10, background: "transparent", border: "1px solid #000", color: "#6B6B6B", fontSize: 16, fontWeight: 700, cursor: busy ? "not-allowed" : "pointer" }}>
            Cancel
          </button>
          <button onClick={submit} disabled={busy}
            style={{ flex: 1.4, padding: 12, borderRadius: 10, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 16, fontWeight: 900, cursor: busy ? "not-allowed" : "pointer" }}>
            {busy ? "Voiding..." : "🚫 CONFIRM VOID BILL"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Prompt for an active admin's PIN. Used as a second
 *  factor on the most dangerous moves (e.g. aggregator → in-house downgrade). */
async function requireAdminPin(reason: string): Promise<boolean> {
  const pin = await centeredPinPrompt(`🛡️ ADMIN PIN ALSO REQUIRED — ${reason}`, true);
  if (!pin) return false;
  const result = await serverVerifyManagerPin(pin.trim());
  if (!result.ok || result.staff?.role !== "admin") {
    await centeredAlert("WRONG ADMIN PIN", "That Admin PIN did not match. Action cancelled.", "error", true);
    return false;
  }
  return true;
}

// Brand-color palette for the booking-source pills (champagne gold for in-house,
// authentic brand colors for each aggregator). Used in the Source/Discount UI.
const AGG_BRAND: Record<string, { fg: string; bg: string; border: string }> = {
  inhouse:         { fg: "#000", bg: "#FBF3D6", border: "#000" },
  // 🔴 2026-05-12 — Brand palette intentionally collapsed to the venue's
  // 4 in-house colours (yellow / black / white / red). External brand reds
  // / oranges removed per owner request; aggregator identity is conveyed
  // by the label, not by colour.
  zomato:          { fg: "#FF5733", bg: "#FFF0EC",  border: "#FF5733"  },
  "swiggy-dineout":{ fg: "#FF5733", bg: "#FFF0EC",  border: "#FF5733"  },
  "swiggy-scenes": { fg: "#FF5733", bg: "#FFF0EC",  border: "#FF5733"  },
  eazydiner:       { fg: "#000", bg: "#FBF3D6", border: "#000" },
};

const TABLE_OPTIONS = [
  { floor: "dance", label: "Ground Floor", tables: ["C1","C2","C3","C4","C5","C6","CSQ1","CVIP1","CVIP2"] },
  { floor: "dining", label: "Dining", tables: ["FD1","FD2","FD3","FD4","FD5","FD6","FD7","FD8","FD9","FD10","FD11","FD12","FD13","FD14","FD15","FD16","FD17","FD18","SMK1","SMK2","SMK3","SMK4","SMK5","SMK6","SMK7","SMK8"] },
  { floor: "rooftop", label: "Rooftop", tables: ["T1","T2","T3","T4","T5","T6","T7","T8","T9","T10","T11","TVIP1","TVIP2","TVIP3","TVIP4","TVIP5","TVIP6","TVIP7","TEX1"] },
];

// 2026-05-13 (Khushi spec) — table picker boxes are now coloured GREEN
// (available) / RED (taken) per requested time slot, instead of the old
// white-grey + dim-red scheme. The same table can be booked twice in one
// night (e.g. 7pm dinner + 11pm party); a 11pm booking should NOT make the
// box look red at 7pm. Each reservation is treated as occupying its table
// for SLOT_MINUTES from arrivalTime, with a small 30-min lead-in buffer.
// Once the bill is paid the table is released immediately.
const SLOT_MINUTES = 120;
const SLOT_LEAD_IN_MIN = 30;

function parseClockToMinutes(t?: string): number | null {
  if (!t) return null;
  const s = String(t).trim();
  const m = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  if (Number.isNaN(h) || Number.isNaN(mm)) return null;
  const ampm = m[3]?.toUpperCase();
  if (ampm === "PM" && h < 12) h += 12;
  if (ampm === "AM" && h === 12) h = 0;
  return h * 60 + mm;
}

// 🆕 2026-06-25 (Khushi) — captain-created PROXY/EXTRA tables.
// Each proxy now gets a FLOOR-UNIQUE stored id (`Proxy-${n}-${CODE}`) so two
// floors can each hold their own "Proxy-1" without colliding on the floor map /
// occupancy (both key by tableId). The DISPLAY label strips the floor code back
// to the friendly "Proxy-N"; legacy plain "Proxy-N" ids still parse.
const PROXY_FLOOR_CODE: Record<string, string> = { dance: "GR", dining: "DN", rooftop: "RF" };
function proxyDisplayLabel(id: string): string | null {
  const m = String(id || "").match(/^proxy-(\d+)/i);
  return m ? `Proxy-${m[1]}` : null;
}

function nowMinutesIST(): number {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

// Returns the reservation occupying `tableId` at the target wall-clock
// minutes (if any). Paid bookings are treated as released. Reservations with
// no parseable arrivalTime are conservatively treated as occupying NOW.
function tableOccupantAt(
  tableId: string,
  targetMin: number,
  reservations: HodTableReservation[]
): HodTableReservation | null {
  // 🆕 2026-06-27 (Khushi GREEN-BUT-REJECTED BUG) — the NEW booking would hold the
  // table for its OWN [−lead, +slot] window, so a clash is a WINDOW-vs-WINDOW
  // OVERLAP, not "does targetMin fall inside the existing window". The backend
  // createWalkInTableReservation rejects on window overlap (firestore-hod.ts
  // "time slot overlaps"); the old point-in-window check here was LOOSER, so a
  // table showed GREEN (e.g. a 20:30 walk-in next to a 22:00 booking — 20:30 is
  // not inside [21:30,24:00] so it looked free) but Create then threw. Compute
  // the new booking's window once and overlap-test each existing window with the
  // SAME math + constants the backend uses → picker green ⇔ backend will accept.
  const newWinStart = targetMin - SLOT_LEAD_IN_MIN;
  const newWinEnd = targetMin + SLOT_MINUTES;
  for (const r of reservations) {
    if (r.tableId !== tableId) continue;
    // 🆕 2026-06-07 (Khushi) — a prepaid-cover table carries paymentStatus:"paid"
    // from the deposit while the guest is STILL SEATED (food tab open). Only a
    // truly SETTLED bill (markTablePaid → paymentMode/paidAt) means the table is
    // free; otherwise it stays occupied so we never double-book a seated guest.
    if (isTableBillSettled(r)) continue;
    const start = parseClockToMinutes(r.arrivalTime);
    if (start == null) {
      // Unknown arrival time — treat as currently occupying so we don't
      // accidentally double-book on top of a captain-created walk-in that
      // never set arrivalTime. This matches the old, time-blind behaviour.
      return r;
    }
    const exWinStart = start - SLOT_LEAD_IN_MIN;
    const exWinEnd = start + SLOT_MINUTES;
    if (newWinStart < exWinEnd && exWinStart < newWinEnd) return r;
  }
  return null;
}

function useAudioAlert() {
  const ctxRef = useRef<AudioContext | null>(null);
  // 🔴 2026-07-02 (Khushi LIVE — "guests self-order from wallets but the captain
  // tablet never rings"): browsers create an AudioContext in the "suspended"
  // state when it's first constructed OUTSIDE a user gesture (our first playAlert
  // fires from a Firestore snapshot callback, not a tap). A suspended context
  // schedules the oscillators without error — so every chime was SILENT forever
  // (nothing ever called resume()). Fix: (1) unlock/resume on the first tap
  // anywhere on the page, (2) also try resume() inside every playAlert so a
  // tablet that has been tapped at least once always rings. Fail-open.
  useEffect(() => {
    const unlock = () => {
      try {
        if (!ctxRef.current) ctxRef.current = new AudioContext();
        if (ctxRef.current.state === "suspended") void ctxRef.current.resume();
      } catch { /* audio unsupported → silent, alerts stay visual */ }
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("touchstart", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("touchstart", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);
  return useCallback((urgent: boolean) => {
    try {
      if (!ctxRef.current) ctxRef.current = new AudioContext();
      const ctx = ctxRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      [urgent ? 880 : 660, urgent ? 1100 : 880].forEach((freq, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination);
        o.frequency.value = freq; g.gain.value = 0.25;
        o.start(ctx.currentTime + i * 0.15);
        g.gain.setValueAtTime(0.25, ctx.currentTime + i * 0.15);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.15 + 0.3);
        o.stop(ctx.currentTime + i * 0.15 + 0.3);
      });
    } catch {}
  }, []);
}

// 🆕 2026-05-25 (Khushi) — Captain login now uses the unified per-staff
// `StaffLogin` (HOD ID + 4-digit PIN). Legacy shared-password screen is
// retired. The wrapper bridges `currentStaff.name` → existing `captainName`
// state in the parent component so the rest of CaptainMode stays untouched.
function CaptainLogin({ onLogin }: { onLogin: (name: string) => void }) {
  const { currentStaff, isLoggedIn, hasRole, activeMode, needsModePicker } = useStaff();
  useEffect(() => {
    if (!isLoggedIn || !currentStaff || needsModePicker) return;
    // Allow if user has captain role (admin implicitly) AND has not switched
    // their active-mode away from captain (multi-role: Tejas/Ganesh).
    // 🆕 2026-07-06 (Khushi) — bartenders admitted too: the CAPTAIN ⇄ BAR
    // switch buttons let the same staffer run both floors without re-login,
    // so a bartender arriving via the 👨‍✈️ CAPTAIN button (activeMode set to
    // "captain") must pass this gate.
    if (!hasRole("captain", "bartender")) return;
    if (activeMode && activeMode !== "captain") return;
    onLogin(currentStaff.name);
  }, [isLoggedIn, currentStaff, hasRole, activeMode, needsModePicker, onLogin]);
  return <StaffLogin allowedRoles={["captain", "bartender"]} title="CAPTAIN LOGIN" emoji="👨‍✈️" brutalist />;
}

function EditOrderModal({ round, roundIndex, docId, captainName, bookingRef, tableId, floorLabel, customerName, onClose, voidApproved, noPeak }: {
  round: HodTabRound; roundIndex: number; docId: string; captainName: string;
  bookingRef?: string;
  /** V1 — passed through so the KOT VOID PRINT can route to the same destinations
   *  the original order went to (bar/kitchen/floor printers). */
  tableId: string; floorLabel?: string; customerName?: string;
  onClose: () => void;
  /** 🆕 2026-06-29 (Khushi) — opened via the "Void Items" button after a
   *  WhatsApp manager OTP was already verified; skip the 2nd PIN in the void
   *  reason modal. */
  voidApproved?: boolean;
  /** 🆕 2026-12-09 — aggregator table / past night → no peak price. */
  noPeak?: boolean;
}) {
  const [items, setItems] = useState<HodOrderItem[]>([...round.items]);
  // 🆕 2026-06-29 (Khushi / kitchen team) — ONE kitchen note for the whole round.
  const [roundNote, setRoundNote] = useState<string>(round.note || "");
  const [saving, setSaving] = useState(false);
  // V1 — track items that have been removed/reduced relative to the original
  // round so we can write a void log entry when the captain saves. Snapshot of
  // the original printed-KOT items so we can diff exactly what was voided.
  const originalItems = useRef<HodOrderItem[]>([...round.items]).current;
  const isPrintedKot = round.status === "activated" || round.status === "served";
  // V1 — pending void state. When non-null, the VoidReasonModal is shown over
  // the editor; on confirm we run commitChanges with the captured reason. On
  // cancel, we just clear it and let the captain keep editing.
  const [pendingVoid, setPendingVoid] = useState<{
    voided: Array<{ n: string; qty: number; p: number }>; valueLost: number;
  } | null>(null);
  // 🆕 2026-06-26 (Khushi — "I added items in Edit Order but got no PRINT KOT")
  // — when items are added to an ALREADY-PRINTED round, their delta chit fires on
  // save; this shows an in-app confirmation (NOT a browser popup) so the captain
  // SEES the new items went to the printer instead of wondering if they printed.
  const [kotSent, setKotSent] = useState<{ count: number } | null>(null);

  // 🆕 2026-06-26 (Khushi) — ADD ITEM to this SAME round, now via the SAME
  // full 4-tab picker (FOOD/LIQUOR/NAB/SMOKE + sub-category chips + tappable
  // ADD+ grid) the captain uses in Add Order. The old version was a tiny
  // search box; Khushi wanted the full browse-and-tap grid here too. Reads the
  // live effective menu (out-of-stock hidden, live discount applied). Items
  // added on a printed KOT fire their own delta chit on Save (commitChanges).
  const MENU_ITEMS = useEffectiveMenu();
  const peak = usePeakPricing(!!noPeak);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  type WalletTab = "food" | "liquor" | "nab" | "smoke";
  const [tab, setTab] = useState<WalletTab>("food");
  const [menuOverrides, setMenuOverrides] = useState<Record<string, MenuOverride>>({});
  useEffect(() => subscribeToMenuOverrides(setMenuOverrides), []);
  const [liveCategories, setLiveCategories] = useState<MenuCategory[]>([]);
  useEffect(() => subscribeToLiveMenuCategories(setLiveCategories), []);
  const ovKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const discPrice = (m: { name: string; price: number }) => {
    const ov = menuOverrides[ovKey(m.name)];
    if (!ov) return m.price;
    if (ov.discountPercent) return Math.max(0, Math.round((m.price - m.price * ov.discountPercent / 100) * 100) / 100);
    if (ov.discountAmount) return Math.max(0, Math.round((m.price - ov.discountAmount) * 100) / 100);
    return m.price;
  };
  // 🆕 2026-12-09 (owner — PEAK PRICE) — items ADDED now take tonight's peak price.
  const effPrice = (m: { name: string; price: number }) => peak.priceFor(m.name, discPrice(m));
  // Map each menu item to one of the 4 wallet tabs (same logic as AddOrderModal).
  const tabOf = (m: { group: string; isAlcohol?: boolean; category?: string }): WalletTab => {
    const g = (m.group || "").toLowerCase();
    if (g === "food") return "food";
    if (g === "smoke" || g === "tobacco") return "smoke";
    if (g === "beer-wine" || g === "spirits" || g === "cocktails") return "liquor";
    if (g === "soft" || g === "non-alcoholic" || g === "nab" || g === "mocktails") return "nab";
    const c = (m.category || "").toLowerCase();
    if (c.startsWith("food-")) return "food";
    if (c.startsWith("smoke-") || c.startsWith("tobacco")) return "smoke";
    if (c.startsWith("nab-") || c.startsWith("soft-") || c.startsWith("mock")) return "nab";
    if (c.startsWith("bar-") || c.startsWith("beer") || c.startsWith("wine") || c.startsWith("spirits") || c.startsWith("liquor") || c.startsWith("cocktail")) return "liquor";
    return m.isAlcohol ? "liquor" : "nab";
  };
  const prettyCat = (c: string) =>
    c.replace(/^(food|bar|smoke|nab|liquor)-/i, "").replace(/-/g, " ").toUpperCase();
  const tabCategories = useMemo(() => {
    const inTab = MENU_ITEMS.filter((m) => tabOf(m) === tab);
    return [...new Set(inTab.map((m) => m.category))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, MENU_ITEMS]);
  useEffect(() => { setCategory(""); }, [tab]);
  // Fuzzy, typo-tolerant, GLOBAL search — same algorithm as AddOrderModal.
  const filtered = useMemo(() => {
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const lev = (a: string, b: string): number => {
      const m = a.length, n = b.length;
      if (!m) return n; if (!n) return m;
      const dp: number[][] = [];
      for (let i = 0; i <= m; i++) dp.push([i]);
      for (let j = 1; j <= n; j++) dp[0][j] = j;
      for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
        const c = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + c);
      }
      return dp[m][n];
    };
    const wordMatch = (word: string, hay: string) => {
      if (!word) return true;
      if (hay.indexOf(word) >= 0) return true;
      if (word.length < 4) return false;
      for (const t of hay.split(" ")) {
        if (!t) continue;
        if (t.indexOf(word) >= 0) return true;
        const allow = word.length >= 7 ? 2 : 1;
        if (lev(word, t) <= allow) return true;
      }
      return false;
    };
    const menuForPicker = liveCategories.length > 0 ? filterMenuByLiveCategories(MENU_ITEMS, liveCategories) : MENU_ITEMS;
    let list = menuForPicker.filter((m) => m.available !== false && !menuOverrides[ovKey(m.name)]?.outOfStock);
    if (search) {
      const q = norm(search);
      const words = q.split(" ").filter(Boolean);
      list = list.filter((m) => {
        const hay = norm(`${m.name} ${m.category} ${m.group}`);
        return words.every((w) => wordMatch(w, hay));
      });
    } else {
      list = list.filter((m) => tabOf(m) === tab);
      if (category) list = list.filter((m) => m.category === category);
    }
    return list.slice(0, 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, category, menuOverrides, tab, liveCategories, MENU_ITEMS]);
  // Auto-jump the highlighted tab to a search match living in another tab.
  useEffect(() => {
    if (!search.trim() || filtered.length === 0) return;
    const t = tabOf(filtered[0]);
    setTab((prev) => (prev === t ? prev : t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, filtered]);
  const addMenuItem = (m: { name: string; price: number; category: string; group: string; isAlcohol?: boolean; isVeg?: boolean }) => {
    const usePrice = effPrice({ name: m.name, price: m.price || 0 });
    setItems((prev) => {
      const ex = prev.find((c) => c.n === m.name && c.p === usePrice);
      if (ex) return prev.map((c) => (c.n === m.name && c.p === usePrice) ? { ...c, qty: c.qty + 1 } : c);
      const t: "food" | "drink" = m.group === "food" ? "food" : "drink";
      const alc = m.group === "food" ? false : !!m.isAlcohol;
      return [...prev, { n: m.name, p: usePrice, qty: 1, cat: m.category, t, alc, v: m.isVeg }];
    });
    setSearch("");
  };

  const updateQty = (idx: number, delta: number) => {
    setItems((prev) => {
      const updated = prev.map((it, i) => i === idx ? { ...it, qty: it.qty + delta } : it);
      return updated.filter((it) => it.qty > 0);
    });
  };
  const removeItem = (idx: number) => setItems((prev) => prev.filter((_, i) => i !== idx));

  // 🆕 2026-06-26 (Khushi) — items ADDED relative to the original round (new
  // item, or a qty increase). On a printed KOT these need their OWN chit so the
  // kitchen/bar actually makes them (computed in commitChanges).
  const computeAdded = (): HodOrderItem[] => {
    const added: HodOrderItem[] = [];
    for (const it of items) {
      const orig = originalItems.find((o) => o.n === it.n && o.p === it.p);
      const addQty = it.qty - (orig?.qty || 0);
      if (addQty > 0) added.push({ ...it, qty: addQty });
    }
    return added;
  };

  // V1 — diff originalItems vs current items by name+price; collect what was
  // voided (qty went down or item disappeared). Returns [] when nothing was
  // reduced. Used to gate the manager PIN and to write the void log.
  const computeVoided = (): { voided: Array<{ n: string; qty: number; p: number }>; valueLost: number } => {
    const voided: Array<{ n: string; qty: number; p: number }> = [];
    let valueLost = 0;
    for (const orig of originalItems) {
      const stillThere = items.find((it) => it.n === orig.n && it.p === orig.p);
      const newQty = stillThere?.qty || 0;
      const dropped = orig.qty - newQty;
      if (dropped > 0) {
        voided.push({ n: orig.n, qty: dropped, p: orig.p });
        valueLost += dropped * orig.p;
      }
    }
    return { voided, valueLost };
  };

  // V1 — actually persist the edit + (if voiding from printed KOT) write the
  // void log AND fire a KOT VOID PRINT to the same destinations the original
  // order went to. Apply the item update FIRST so a failed audit can't leave
  // a phantom void; print is fire-and-forget (Khushi fallback: if the void
  // print fails, the void is still in voidLog → Live Monitor + Reports → bar
  // sees it on next refresh; worst case = served drink caught at bill review).
  const commitChanges = async (
    voidedSnapshot: Array<{ n: string; qty: number; p: number }>,
    valueLost: number,
    reason: string,
  ) => {
    if(!validNyeDraft(computeAdded(),liveCategories,menuOverrides))return;
    setSaving(true);
    try {
      // 🔴 2026-05-20 (Khushi LIVE BUG fix) — use computeHodBreakdown so the
      // saved roundTotal is TAX-INCLUSIVE, matching addRoundToTable +
      // customer wallet math. Before: this stored raw subtotal (185) while
      // every other code path stored inclusive (214) — so editing a round
      // silently DOWNGRADED its total on the customer phone.
      const total = computeHodBreakdown(items).grandTotal;
      await updateRoundItems(docId, roundIndex, items, total, captainName, isPrintedKot ? voidedSnapshot : undefined, roundNote);
      // 🆕 2026-06-26 (Khushi) — items ADDED to an already-PRINTED KOT round need
      // their OWN chit so the kitchen/bar actually makes them. Pre-print rounds
      // skip this — the round's own PRINT KOT NOW button prints everything when
      // the captain is ready. Fire-and-forget: paper KOT is the fallback, the
      // edit is already saved, so a print hiccup never blocks the captain.
      let addedQty = 0;
      if (isPrintedKot) {
        const added = computeAdded();
        if (added.length > 0) {
          addedQty = added.reduce((s, a) => s + (a.qty || 0), 0);
          printKOT({
            tableId, floorLabel, customerName, staff: captainName,
            roundNum: round.roundNum, items: added, tabletFloor: tableFloorForId(tableId),
            roundTotal: computeHodBreakdown(added).grandTotal,
            bookingRef, reservationId: docId, roundNote,
            kdsNonce: `add${Date.now()}`,
            // 🆕 2026-07-02 — edit-delta chit: the editing captain IS the puncher
            // of the added items, punched right now.
            punchedBy: captainName, punchedAt: new Date().toISOString(),
          }).then((kotId) => {
            // 🆕 2026-07-31 — stuck-KOT probe for the edit-delta chit too.
            scheduleStuckKotAlert(Promise.resolve(kotId), round.roundNum, tableId, customerName);
            return kotId;
          }).catch(() => {});
        }
      }
      // V3 anti-fraud #A1 — pre-print silent reductions get LOGGED (no PIN,
      // no friction) so an audit trail exists for "added 5, dropped 2 before
      // print" patterns. Best-effort: append failure must never block the
      // edit itself (captain UX > audit completeness for this silent path).
      if (!isPrintedKot && voidedSnapshot.length > 0) {
        recordSilentPrePrintEdit(docId, {
          by: captainName, roundNum: round.roundNum,
          removed: voidedSnapshot, valueRemoved: valueLost,
          tableId, customerName,
        }, bookingRef).catch((e) => console.warn("[silent-edit] log failed", e));
      }
      if (isPrintedKot && voidedSnapshot.length > 0) {
        await recordKotVoid(docId, {
          by: captainName, roundNum: round.roundNum, roundStatus: round.status || "activated",
          voided: voidedSnapshot, valueLost, reason: reason.trim() || undefined,
          customerName, customerPhone: undefined, tableId,
        }, bookingRef);
        // V3 anti-fraud #A2 — increment per-captain-per-night void counter.
        // Auto-suspends captain from FURTHER voids if cap reached. Best-effort:
        // failure here doesn't block the void itself (manager already approved).
        try {
          const stats = await recordCaptainVoidUsage(captainName, valueLost);
          if (stats.suspended) {
            await centeredAlert("VOID CAP REACHED", `🚫 ${captainName.toUpperCase()} HAS REACHED TONIGHT'S VOID CAP\n\n` +
              `${stats.voidCount} voids · ₹${stats.voidValue} total.\n\n` +
              `Further voids are LOCKED until an Admin unlocks from\nAdmin Panel → 🔓 Locks tab.`, "error", true);
          }
        } catch (e) { console.warn("[void-cap] increment failed", e); }
        // Fire-and-forget VOID slip to the bar/kitchen printers. Map the
        // voided diff back into HodOrderItem shape so destination routing
        // (food vs drink, veg flag) lands on the right printer.
        printKOTVoid({
          tableId, floorLabel, customerName, staff: captainName,
          roundNum: round.roundNum, valueLost, reason: reason.trim() || undefined,
          voidedItems: voidedSnapshot.map((v) => {
            const orig = originalItems.find((o) => o.n === v.n && o.p === v.p);
            return { ...orig,n:v.n,p:v.p,qty:v.qty };
          }),
        }).catch(() => {});
      }
      // When we just fired a delta KOT for added items, keep the editor mounted
      // and show the confirmation; OK closes it. Otherwise close straight away.
      if (addedQty > 0) { setSaving(false); setKotSent({ count: addedQty }); }
      else onClose();
    } catch (e: any) {
      await centeredAlert("ERROR", e.message, "error", true);
      setSaving(false);
    }
  };

  const save = async () => {
    const { voided, valueLost } = computeVoided();
    // V3 anti-fraud #A1 — pre-print path: still SILENT for the captain (no
    // PIN, no slip), but the diff IS recorded into silentEditLog so admins
    // can spot the "add 5, drop 2 before print" pattern in Live Monitor +
    // Audit page. Pure additions (voided=[]) stay log-free.
    if (!isPrintedKot) {
      await commitChanges(voided, valueLost, "");
      return;
    }
    if (voided.length === 0) {
      await commitChanges([], 0, "");
      return;
    }
    // V3 anti-fraud #A2 — block immediately if this captain is already
    // suspended from voiding tonight. Surfaces the call-admin message before
    // captain wastes effort entering reason + PIN.
    try { await assertCaptainCanVoid(captainName); }
    catch (e: unknown) { await centeredAlert("VOID BLOCKED", e instanceof Error ? e.message : "Void blocked.", "error", true); return; }
    // V1 — post-print path: pop the structured Void Reason modal. PIN +
    // dropdown reason + optional notes captured before any write happens.
    setPendingVoid({ voided, valueLost });
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: "#fff", border: "1px solid #000", borderRadius: 20, width: "100%", maxWidth: 440, maxHeight: "92vh", display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ fontSize: 19, fontWeight: 900, color: "#000", padding: "20px 24px 12px" }}>Edit Round {round.roundNum}</div>
        {/* Scrollable body: current items + the full ADD picker. */}
        <div style={{ flex: 1, overflowY: "auto", padding: "0 24px" }}>
          {items.map((it, i) => (
            <div key={i} style={{ padding: "8px 0", borderBottom: "1px solid #6B6B6B" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ flex: 1, fontSize: 16, color: "#000" }}>{it.n}</div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <button onClick={() => updateQty(i, -1)} style={{ width: 28, height: 28, borderRadius: 6, background: "#fff", border: "1px solid #000", color: "#000", cursor: "pointer" }}>−</button>
                  <span style={{ fontSize: 17, fontWeight: 800, color: "#000", minWidth: 20, textAlign: "center" }}>{it.qty}</span>
                  <button onClick={() => updateQty(i, 1)} style={{ width: 28, height: 28, borderRadius: 6, background: "#fff", border: "1px solid #000", color: "#000", cursor: "pointer" }}>+</button>
                  {/* 🔴 2026-05-20 (Khushi Bug 4) — inclusive ₹ via computeHodBreakdown
                      so this line matches the Total below to the rupee. */}
                  <span style={{ fontSize: 16, color: "#000", minWidth: 50, textAlign: "right" }}>₹{computeHodBreakdown([it]).grandTotal}</span>
                  <button onClick={() => removeItem(i)} style={{ width: 28, height: 28, borderRadius: 6, background: "#FFF0EC", border: "1px solid #FF5733", color: "#000", cursor: "pointer", fontSize: 17 }}>×</button>
                </div>
              </div>
            </div>
          ))}
          {/* 🆕 2026-06-29 (Khushi / kitchen team) — ONE kitchen note for the whole
              round (e.g. "make it spicy", "no onions"). Prints once on the KOT. */}
          <input
            value={roundNote}
            onChange={(e) => setRoundNote(e.target.value)}
            placeholder="📝 Kitchen note for this round (e.g. make it spicy)"
            maxLength={120}
            style={{ width: "100%", marginTop: 8, padding: "9px 11px", fontSize: 14, color: "#000", background: "#FFFDF5", border: "1px solid #6B6B6B", borderRadius: 6, boxSizing: "border-box", outline: "none" }}
          />
          {/* 🆕 2026-06-26 (Khushi) — full 4-tab ADD picker (same browse-and-tap
              grid as Add Order). Search is GLOBAL (auto-jumps tab to the match);
              tap ADD+ to drop an item into THIS round. On a printed KOT the added
              item fires its own delta chit on Save (see commitChanges). */}
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: "2px dashed #000" }}>
            <div style={{ fontSize: 13, fontWeight: 900, color: "#000", marginBottom: 8, letterSpacing: 0.5 }}>➕ ADD ITEMS TO THIS ROUND</div>
      {nyeLive(liveCategories) ? <NyePicker categories={liveCategories} add={item=>setItems(prev=>prev.some(i=>i.n===item.n&&i.p===item.p)?prev.map(i=>i.n===item.n&&i.p===item.p?{...i,qty:i.qty+1}:i):[...prev,item])}/> : <>
      <SignatureCombos stock={menuOverrides} add={item=>setItems(prev=>prev.some(i=>i.n===item.n&&i.p===item.p)?prev.map(i=>i.n===item.n&&i.p===item.p?{...i,qty:i.qty+1}:i):[...prev,item])} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search the whole menu…"
              style={{ width: "100%", padding: "10px 12px", borderRadius: 6, background: "transparent", border: "1px solid #000", color: "#000", fontSize: 15, outline: "none", boxSizing: "border-box", marginBottom: 8, textAlign: "center", fontFamily: "'Manrope','Space Grotesk',sans-serif" }} />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6, marginBottom: 8 }}>
              {([
                { id: "food", tint: "#FF90E8", fg: "#000" },
                { id: "liquor", tint: "#F2C744", fg: "#000" },
                { id: "nab", tint: "#23A094", fg: "#fff" },
                { id: "smoke", tint: "#60A5FA", fg: "#fff" },
              ] as const).map((t) => {
                const active = tab === t.id;
                return (
                  <button key={t.id} onClick={() => setTab(t.id)}
                    style={{ padding: "12px 4px", borderRadius: 6, fontSize: 13, fontWeight: 800, letterSpacing: 0.8, cursor: "pointer",
                      background: active ? t.tint : "#fff", color: active ? t.fg : "#000", border: "2px solid #000", textTransform: "uppercase" }}>{t.id}</button>
                );
              })}
            </div>
            {tabCategories.length > 1 && (
              <div style={{ display: "flex", gap: 6, paddingBottom: 8, flexWrap: "wrap", maxHeight: 72, overflowY: "auto" }}>
                <button onClick={() => setCategory("")}
                  style={{ flexShrink: 0, padding: "6px 12px", borderRadius: 3, fontSize: 12, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
                    background: !category ? "#FF90E8" : "#fff", border: "1.5px solid #000",
                    boxShadow: !category ? "none" : "2px 2px 0 #000", transform: !category ? "translate(2px,2px)" : "none", color: "#000" }}>ALL</button>
                {tabCategories.map((c) => (
                  <button key={c} onClick={() => setCategory(c)}
                    style={{ flexShrink: 0, padding: "6px 12px", borderRadius: 3, fontSize: 12, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", letterSpacing: 0.5,
                      background: category === c ? "#FF90E8" : "#fff", border: "1.5px solid #000",
                      boxShadow: category === c ? "none" : "2px 2px 0 #000", transform: category === c ? "translate(2px,2px)" : "none", color: "#000" }}>{prettyCat(c)}</button>
                ))}
              </div>
            )}
            {filtered.length === 0 && (
              <div style={{ padding: 24, textAlign: "center", color: "#6B6B6B", fontSize: 14 }}>
                No items{search ? ` matching "${search}"` : ""}.
              </div>
            )}
            {filtered.map((m) => {
              const ov = menuOverrides[ovKey(m.name)];
              const eff = effPrice({ name: m.name, price: m.price || 0 });
              const hasDisc = eff !== (m.price || 0);
              const showVeg = m.group === "food";
              return (
                <div key={`${m.id || ""}-${m.category}-${m.name}`}
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 0", borderBottom: "1px dashed #6B6B6B" }}>
                  <div style={{ flex: 1, paddingRight: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 15, color: "#000", fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.3 }}>
                      {showVeg && (
                        <span style={{ display: "inline-block", width: 12, height: 12, border: `1.5px solid ${m.isVeg ? "#23A094" : "#FF5733"}`, borderRadius: 2, position: "relative", flexShrink: 0 }}>
                          <span style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: 5, height: 5, borderRadius: "50%", background: m.isVeg ? "#23A094" : "#FF5733" }} />
                        </span>
                      )}
                      {m.name}
                    </div>
                    <div style={{ fontSize: 18, color: "#000", marginTop: 4, fontWeight: 900 }}>
                      {eff > (m.price || 0) ? (
                        <>₹{eff} <span style={{ fontSize: 11, fontWeight: 900, background: "#000", color: "#fff", padding: "1px 5px", borderRadius: 3, verticalAlign: "middle" }}>PEAK</span></>
                      ) : hasDisc ? (
                        <>
                          <span style={{ textDecoration: "line-through", color: "#000", marginRight: 6 }}>₹{m.price || 0}</span>
                          <span style={{ color: "#23A094" }}>₹{eff}</span>
                        </>
                      ) : (<>₹{m.price || 0}</>)}
                      {hasDisc && ov?.discountReason && (
                        <span style={{ marginLeft: 6, color: "#6B6B6B", fontWeight: 500 }}>· {ov.discountReason}</span>
                      )}
                    </div>
                  </div>
                  <button onClick={() => addMenuItem(m)}
                    style={{ padding: "8px 18px", borderRadius: 4, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 14, fontWeight: 800, letterSpacing: 0.5, cursor: "pointer" }}>ADD +</button>
                </div>
              );
            })}
      </>}
          </div>
        </div>
        {/* Fixed footer: total + actions. */}
        <div style={{ borderTop: "2px solid #000", padding: "12px 24px 20px", background: "#fff" }}>
          <div style={{ display: "flex", justifyContent: "space-between", padding: "0 0 12px", fontWeight: 900, fontSize: 18 }}>
            <span style={{ color: "#000" }}>Total <span style={{ fontSize: 12, fontWeight: 600, opacity: .55 }}>inc. tax</span></span>
            <span style={{ color: "#000" }}>₹{computeHodBreakdown(items).grandTotal}</span>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={onClose} style={{ flex: 1, padding: 12, borderRadius: 10, background: "transparent", border: "1px solid #000", color: "#6B6B6B", fontSize: 16, cursor: "pointer" }}>Cancel</button>
            <button onClick={save} disabled={saving}
              style={{ flex: 1, padding: 12, borderRadius: 10,
                background: (isPrintedKot && computeAdded().length > 0) ? "#23A094" : "#FBF3D6",
                border: "1px solid #000",
                color: (isPrintedKot && computeAdded().length > 0) ? "#fff" : "#000",
                fontSize: 16, fontWeight: 800, cursor: "pointer" }}>
              {saving ? "Saving..." : (isPrintedKot && computeAdded().length > 0 ? "🖨 Save & Print KOT" : "Save Changes")}
            </button>
          </div>
        </div>
      </div>
      {pendingVoid && (
        <VoidReasonModal
          voided={pendingVoid.voided}
          valueLost={pendingVoid.valueLost}
          roundNum={round.roundNum}
          skipPin={voidApproved}
          onCancel={() => setPendingVoid(null)}
          onConfirm={async ({ reason }) => {
            const snap = pendingVoid;
            setPendingVoid(null);
            await commitChanges(snap.voided, snap.valueLost, reason);
          }}
        />
      )}
      {kotSent && (
        <div onClick={() => { setKotSent(null); onClose(); }}
          style={{ position: "fixed", inset: 0, zIndex: 99999, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ background: "#fff", border: "2px solid #000", borderRadius: 16, boxShadow: "5px 5px 0 #000", width: "100%", maxWidth: 360, overflow: "hidden" }}>
            <div style={{ background: "#23A094", color: "#fff", fontWeight: 900, fontSize: 17, padding: "14px 18px", borderBottom: "2px solid #000" }}>🖨 KOT Printed</div>
            <div style={{ padding: "16px 18px", color: "#000", fontSize: 15, fontWeight: 600 }}>
              {kotSent.count} new item{kotSent.count === 1 ? "" : "s"} sent to the kitchen/bar printer for Round {round.roundNum}.
            </div>
            <div style={{ padding: "0 18px 16px" }}>
              <button onClick={() => { setKotSent(null); onClose(); }}
                style={{ width: "100%", padding: 12, borderRadius: 10, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 16, fontWeight: 900, cursor: "pointer", boxShadow: "2px 2px 0 #000" }}>OK</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ReassignTableModal({ reservation, existingTables, allReservations, captainName, onClose }: {
  reservation: HodTableReservation; existingTables: string[]; allReservations: HodTableReservation[]; captainName: string; onClose: () => void;
}) {
  const [newTable, setNewTable] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const doReassign = async () => {
    if (!newTable) { setError("Select a new table"); return; }
    if (newTable === reservation.tableId) { setError("Same table selected"); return; }
    setSaving(true);
    try {
      const opt = doorFloorForTable(newTable);
      await reassignTable(reservation._docId, newTable, opt?.floor || "", opt?.label || "", captainName);
      onClose();
    } catch (e: any) { setError(e.message); }
    setSaving(false);
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: "#fff", border: "1px solid #000", borderRadius: 20, padding: 24, width: "100%", maxWidth: 400, maxHeight: "90vh", overflowY: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
          <button onClick={onClose} title="Back"
            style={{ flexShrink: 0, width: 44, height: 44, borderRadius: 12, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 22, fontWeight: 900, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>←</button>
          <div style={{ fontSize: 21, fontWeight: 900, color: "#000" }}>🔄 Reassign Table</div>
        </div>
        <div style={{ fontSize: 14, color: "#6B6B6B", marginBottom: 4 }}>
          Moving <b>{reservation.customerName}</b> from <span style={{ color: "#FF5733", fontWeight: 800 }}>{reservation.tableId}</span>
        </div>
        <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 16 }}>All orders move with the booking</div>

        <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 6 }}>Select New Table · LIVE *</div>
        {/* 🆕 2026-06-08 (Khushi) — SAME layout as Door Mode "New Table Booking":
            per floor, tables grouped by seating capacity ("4 PAX / 6 PAX / 8 PAX
            …"), available (green) first then taken (red, disabled). Uses the
            shared DOOR_TABLE_OPTIONS + doorTableOccupantAt single source so the
            picker matches the door picker AND the backend reassign gate. */}
        <div style={{ marginBottom: 16 }}>
          {DOOR_TABLE_OPTIONS.map((group) => {
            // Time-aware: a table booked for an unrelated slot should NOT block
            // reassignment to it for THIS reservation's slot.
            const targetMin = parseClockToMinutes(reservation.arrivalTime) ?? nowMinutesIST();
            const rowsAll = group.tables.map((t) => {
              const occupant = doorTableOccupantAt(t, targetMin, allReservations);
              const occupied = !!occupant && occupant._docId !== reservation._docId;
              return { t, occupant, occupied };
            });
            // 🆕 2026-07-06 (Khushi v2) — rolling 3-free proxy window (shared
            // doorVisibleProxySet rule); current/selected table never
            // disappears mid-flow.
            const pxVisible = doorVisibleProxySet(rowsAll.map((r) => ({
              id: r.t, occupied: r.occupied,
              keep: r.t === reservation.tableId || r.t === newTable,
            })));
            const rows = rowsAll.filter((r) => pxVisible.has(r.t));
            // capacity groups ascending; proxies (cap 0 = flexible) sort LAST.
            const caps = Array.from(new Set(rows.map((r) => doorTableCapacity(r.t))))
              .sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b));
            const totalFree = rows.filter((r) => !r.occupied).length;
            // 🆕 2026-06-28 v3.400 (Khushi) — each zone (Ground / Dining·Smoking /
            // Rooftop) is now wrapped in its OWN bordered box with a title bar +
            // a "N FREE" pill, so on Reassign it's obvious which tables sit in
            // which area. Pure layout — same DOOR_TABLE_OPTIONS groups + math.
            return (
              <div key={group.floor} style={{ marginBottom: 14, border: "2px solid #000", borderRadius: 14, background: "#FBFBF8", padding: 12, boxShadow: "2px 2px 0 #000" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4, paddingBottom: 6, borderBottom: "2px dashed #D9D9D2" }}>
                  <div style={{ fontSize: 13, fontWeight: 900, color: "#000", textTransform: "uppercase", letterSpacing: 1 }}>{group.label}</div>
                  <div style={{ fontSize: 10, fontWeight: 900, color: "#fff", background: "#23A094", border: "2px solid #000", borderRadius: 999, padding: "2px 8px", letterSpacing: 0.5 }}>{totalFree} FREE</div>
                </div>
                {caps.map((cap) => {
                  const grp = rows
                    .filter((r) => doorTableCapacity(r.t) === cap)
                    .sort((a, b) => Number(a.occupied) - Number(b.occupied));
                  const freeCount = grp.filter((r) => !r.occupied).length;
                  return (
                    <div key={cap} style={{ marginTop: 8 }}>
                      <div style={{ fontSize: 10, fontWeight: 800, color: "#000", letterSpacing: "0.5px" }}>
                        {cap > 0 ? `${cap} PAX` : "PROXY · CAPTAIN ASSIGNS SEATS"}
                        <span style={{ color: "#23A094", marginLeft: 6 }}>· {freeCount} FREE</span>
                      </div>
                      <div style={{ marginTop: 4, display: "flex", flexWrap: "wrap", gap: 5 }}>
                        {grp.map(({ t, occupant, occupied }) => {
                          const isCurrent = t === reservation.tableId;
                          const isSelected = newTable === t;
                          // green = available · red = taken · pink = your pick ·
                          // cream = the booking's current table.
                          const bg = isSelected ? "#FF90E8"
                            : isCurrent ? "#FBF3D6"
                            : occupied ? "#FF5733" : "#23A094";
                          const color = isSelected || isCurrent ? "#000" : "#fff";
                          const title = occupied && occupant
                            ? `Taken — ${occupant.customerName || ""}${occupant.arrivalTime ? " @ " + occupant.arrivalTime : ""}`.trim()
                            : isCurrent ? "Current table" : "Available — tap to assign";
                          return (
                            <button key={t} onClick={() => !occupied && !isCurrent && setNewTable(isSelected ? "" : t)} disabled={occupied || isCurrent}
                              title={title}
                              style={{ padding: "10px 12px", borderRadius: 8, fontSize: 13, fontWeight: 900,
                                cursor: occupied || isCurrent ? "not-allowed" : "pointer",
                                background: bg, border: "2px solid #000", color,
                                opacity: occupied && !isCurrent ? 0.9 : 1, minWidth: 56 }}>
                              {doorProxyLabel(t) || t}{isCurrent ? " ●" : occupied ? " 🔒" : ""}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>

        {newTable && (
          <div style={{ background: "#FBF3D6", border: "1px solid #000", borderRadius: 10, padding: 10, marginBottom: 16, fontSize: 14, color: "#000" }}>
            {reservation.tableId || "NO TABLE"} → {doorProxyLabel(newTable) || newTable} ({doorFloorForTable(newTable)?.label})
          </div>
        )}

        {error && <div style={{ fontSize: 14, color: "#FF5733", marginBottom: 10 }}>{error}</div>}
        <button onClick={doReassign} disabled={saving || !newTable}
          style={{ width: "100%", padding: 14, borderRadius: 12, background: newTable ? "#FF5733" : "#fff", border: newTable ? "2px solid #000" : "2px solid #6B6B6B", color: newTable ? "#fff" : "#6B6B6B", fontSize: 18, fontWeight: 900, cursor: newTable ? "pointer" : "not-allowed", marginBottom: 10 }}>
          {saving ? "Reassigning..." : "Confirm Reassignment"}
        </button>
        <button onClick={onClose} style={{ width: "100%", padding: 12, borderRadius: 12, background: "transparent", border: "none", color: "#6B6B6B", fontSize: 16, cursor: "pointer" }}>Cancel</button>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════
// 2026-05-15 — WalletScanModal (Khushi: Captain × Cover wallet redemption)
// ────────────────────────────────────────────────────────────────────────
// Three lookup tabs: 📷 SCAN (camera) · 📱 PHONE · 🎟 REF. After lookup,
// shows wallet name + phone + balance + expiry. Confirm → calls
// redeemFromWalletAtTable which auto-clamps amount to min(remaining,
// balance) — no captain math, no partial entry. The reservation prop
// auto-refreshes from Firestore subscription so the parent modal sees
// the new walletRedemptions[] entry without manual re-read.
// ════════════════════════════════════════════════════════════════════════
function WalletScanModal({ reservation, remaining, captainName, onClose }: {
  reservation: HodTableReservation;
  remaining: number;
  captainName: string;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"scan" | "phone" | "ref">("scan");
  const [showCamera, setShowCamera] = useState(false);
  const [needle, setNeedle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [found, setFound] = useState<HodCover | null>(null);
  const [success, setSuccess] = useState<{ amount: number; newBalance: number; name: string } | null>(null);

  const lookup = async (raw: string) => {
    setError(""); setFound(null);
    if (!raw.trim()) { setError("Enter a phone or ref"); return; }
    setBusy(true);
    try {
      const r = await findCoverForRedemption(raw);
      if (!r.ok) { setError(r.reason); setBusy(false); return; }
      const c = r.cover;
      // Pre-flight validations (UX — backend re-checks these too).
      if (!c.coverBalance || c.coverBalance <= 0) {
        setError(`Wallet ${c.ref || c.id} has zero balance`);
      } else if (effectiveExpiryMs(c.expiresAt) != null && (effectiveExpiryMs(c.expiresAt) as number) < Date.now()) {
        setError(`Wallet ${c.ref || c.id} expired at ${new Date(effectiveExpiryMs(c.expiresAt) as number).toLocaleString()}`);
      } else {
        // Loophole #10 / Q5 — already redeemed at this table?
        const already = (reservation.walletRedemptions || []).find((e) => e.walletRef === (c.ref || c.id));
        if (already) {
          setError(`This wallet is already redeemed here (₹${already.amount}). Undo it first to re-scan.`);
        } else {
          setFound(c);
        }
      }
    } catch (e: any) {
      const message = e?.message || String(e);
      setError(/missing or insufficient permissions|permission-denied/i.test(message)
        ? "Your staff access changed. Log out of the POS, log in again with your Employee ID and PIN, then retry."
        : message);
    }
    setBusy(false);
  };

  const onScanResult = (raw: string) => {
    setShowCamera(false);
    setNeedle(raw);
    lookup(raw);
  };

  const confirmRedeem = async () => {
    if (!found) return;
    setBusy(true); setError("");
    try {
      // Pass the Firestore DOC ID (found.id) — NOT the public ref. Doc id and
      // ref differ for table-source covers; an orphan empty doc may exist at
      // the public-ref id and would 0-balance-throw if we wrote there.
      const docId = found.id;
      // billCap = remaining + walletPaidSoFar = the bill's TOTAL final amount.
      // Server-side guard prevents over-deduction even on stale modal / race.
      const walletPaidSoFar = (reservation.walletRedemptions || []).reduce((s, r) => s + (r.amount || 0), 0);
      const billCap = remaining + walletPaidSoFar;
      const result = await redeemFromWalletAtTable(reservation._docId, docId, remaining, captainName, billCap);
      setSuccess({ amount: result.amountRedeemed, newBalance: result.newWalletBalance, name: found.name || found.ref || docId });
    } catch (e: any) {
      const message = e?.message || String(e);
      setError(/missing or insufficient permissions|permission-denied/i.test(message)
        ? "Your staff access changed. Log out of the POS, log in again with your Employee ID and PIN, then retry."
        : message);
    }
    setBusy(false);
  };

  // Loophole #2 — name/phone mismatch warning
  const nameMismatch = found && reservation.customerName &&
    String(found.name || "").toLowerCase().trim() !== String(reservation.customerName).toLowerCase().trim();
  const phoneMismatch = found && reservation.phone && found.phone &&
    String(found.phone).replace(/\D/g, "") !== String(reservation.phone).replace(/\D/g, "");

  if (showCamera) {
    return <QrScanner onResult={onScanResult} onClose={() => setShowCamera(false)} />;
  }

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 10000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ background: "#fff", border: "1px solid #000", borderRadius: 20, padding: 22, width: "100%", maxWidth: 400, maxHeight: "92vh", overflowY: "auto" }}>
        <div style={{ fontSize: 20, fontWeight: 900, color: "#000", marginBottom: 4 }}>🎫 REDEEM FROM WALLET</div>
        <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 16 }}>
          Table {reservation.tableId} · Bill remaining: <span style={{ color: "#000", fontWeight: 800 }}>{formatINR(remaining)}</span>
        </div>

        {success ? (
          <>
            <div style={{ background: "#E6F5F2", border: "1px solid #23A094", borderRadius: 12, padding: 16, marginBottom: 16 }}>
              <div style={{ fontSize: 26, fontWeight: 900, color: "#23A094", marginBottom: 6 }}>✅ REDEEMED {formatINR(success.amount)}</div>
              <div style={{ fontSize: 14, color: "#6B6B6B" }}>From <b>{success.name}</b>'s wallet</div>
              <div style={{ fontSize: 14, color: "#6B6B6B", marginTop: 4 }}>New balance: <b>{formatINR(success.newBalance)}</b></div>
            </div>
            <button onClick={onClose}
              style={{ width: "100%", padding: 14, borderRadius: 12, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 17, fontWeight: 900, cursor: "pointer" }}>
              ← Back to Settle Bill
            </button>
          </>
        ) : (
          <>
            {/* Tabs */}
            <div style={{ display: "flex", gap: 4, marginBottom: 14, padding: 4, background: "#F4F4F0", border: "1px solid #000", borderRadius: 10 }}>
              {([
                { k: "scan", label: "📷 SCAN" },
                { k: "phone", label: "📱 PHONE" },
                { k: "ref", label: "🎟 REF" },
              ] as const).map((t) => (
                <button key={t.k} onClick={() => { setTab(t.k); setError(""); setFound(null); setNeedle(""); }}
                  style={{ flex: 1, padding: "8px 4px", borderRadius: 7, fontSize: 13, fontWeight: 800, cursor: "pointer", border: "none",
                    background: tab === t.k ? "#FBF3D6" : "transparent",
                    color: tab === t.k ? "#000" : "#6B6B6B" }}>
                  {t.label}
                </button>
              ))}
            </div>

            {tab === "scan" && (
              <button onClick={() => { setError(""); setFound(null); setShowCamera(true); }}
                style={{ width: "100%", padding: 18, borderRadius: 12, background: "#FBF3D6", border: "2px dashed #000", color: "#000", fontSize: 17, fontWeight: 800, cursor: "pointer", marginBottom: 14 }}>
                📷 OPEN CAMERA · POINT AT QR
              </button>
            )}

            {tab !== "scan" && (
              <div style={{ marginBottom: 14 }}>
                <input
                  value={needle}
                  onChange={(e) => setNeedle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") lookup(needle); }}
                  placeholder={tab === "phone" ? "9611111261" : "HOD-MP6KSRBR"}
                  inputMode={tab === "phone" ? "numeric" : "text"}
                  autoFocus
                  style={{ width: "100%", padding: "12px 14px", borderRadius: 10, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 18, outline: "none", boxSizing: "border-box", marginBottom: 8 }} />
                <button onClick={() => lookup(needle)} disabled={busy || !needle.trim()}
                  style={{ width: "100%", padding: 12, borderRadius: 10, background: needle.trim() ? "#FF90E8" : "#fff", border: "1px solid #000", color: needle.trim() ? "#000" : "#6B6B6B", fontSize: 16, fontWeight: 800, cursor: needle.trim() ? "pointer" : "not-allowed" }}>
                  {busy ? "Searching…" : "🔍 LOOK UP WALLET"}
                </button>
              </div>
            )}

            {error && (
              <div style={{ padding: 10, marginBottom: 12, borderRadius: 8, background: "#FFF0EC", border: "1px solid #FF5733", color: "#FF5733", fontSize: 14, fontWeight: 600 }}>
                ⚠ {error}
              </div>
            )}

            {found && (
              <div style={{ padding: 14, marginBottom: 14, borderRadius: 12, background: "#E6F5F2", border: "1px solid #23A094" }}>
                <div style={{ fontSize: 17, fontWeight: 900, color: "#000", marginBottom: 4 }}>{found.name || "—"}</div>
                <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 2 }}>📱 {found.phone || "—"}</div>
                <div style={{ fontSize: 12, color: "#6B6B6B", marginBottom: 8, fontFamily: "monospace" }}>{found.ref || found.id}</div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", background: "#F4F4F0", borderRadius: 8 }}>
                  <span style={{ fontSize: 13, color: "#6B6B6B" }}>Available balance</span>
                  <span style={{ fontSize: 21, fontWeight: 900, color: "#23A094" }}>{formatINR(found.coverBalance || 0)}</span>
                </div>
                {(nameMismatch || phoneMismatch) && (
                  <div style={{ marginTop: 10, padding: 8, borderRadius: 6, background: "#FBF3D6", border: "1px solid #000", color: "#000", fontSize: 12, fontWeight: 700, lineHeight: 1.4 }}>
                    ⚠ NAME/PHONE DOESN'T MATCH TABLE ({reservation.customerName || "—"} · {reservation.phone || "—"}). Confirm with customer this is THEIR wallet before redeeming.
                  </div>
                )}
                <div style={{ marginTop: 12, padding: "8px 10px", background: "#FBF3D6", borderRadius: 6, fontSize: 13, color: "#000", fontWeight: 700, textAlign: "center" }}>
                  Will deduct {formatINR(Math.min(remaining, found.coverBalance || 0))} ({remaining > (found.coverBalance || 0) ? "full balance" : "bill remaining"})
                </div>
              </div>
            )}

            {found && (
              <button onClick={confirmRedeem} disabled={busy}
                style={{ width: "100%", padding: 14, borderRadius: 12, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 18, fontWeight: 900, cursor: "pointer", marginBottom: 10 }}>
                {busy ? "Redeeming…" : `✅ REDEEM ${formatINR(Math.min(remaining, found.coverBalance || 0))}`}
              </button>
            )}

            <button onClick={onClose}
              style={{ width: "100%", padding: 12, borderRadius: 12, background: "transparent", border: "1px solid #000", color: "#6B6B6B", fontSize: 16, cursor: "pointer" }}>
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function MarkPaidModal({ reservation, captainName, fullSettle = true, onClose }: {
  reservation: HodTableReservation; captainName: string;
  /** 🆕 2026-07-02 (Khushi) — FALSE = WALLET-SCAN-ONLY tier: only wallet
   *  redemption (scanner + linked one-tap) is shown; cash/card/UPI/split/
   *  aggregator/bill-due/comp/discount/SC controls are hidden and confirm is
   *  allowed only when the wallet covers the WHOLE bill (else NOTIFY SUPERVISOR).
   *  Defaults TRUE so old call sites keep full behavior. */
  fullSettle?: boolean; onClose: () => void;
}) {
  // 🔴 BUG FIX 2026-05-07: tabTotal stored in Firestore is already grandTotal
  // (subtotal + SC + GST from computeHodBreakdown). The old code re-applied
  // SC + GST on top → double taxation (₹534 → ₹617 stored → ₹710 charged).
  // Fix: derive the TRUE subtotal from items, then recompute SC + GST
  // correctly via computeHodBreakdown (which excludes alcohol from GST).
  const allItems = (reservation.tabRounds || []).flatMap(r => r.items || []);
  const baseBreakdown = computeHodBreakdown(allItems);
  const subtotal = baseBreakdown.subtotal;
  // Legacy display field — keep `tabTotal` name for the UI label, but it now
  // means the items subtotal (pre-tax), not the stored grandTotal.
  const tabTotal = subtotal;
  // 🔴 BUG FIX 2026-06-25 (Khushi) — MUST fall back to `source` (NOT just
  // `aggregator`) to match EVERY other call site (table card badge, void,
  // reports). Swiggy/Zomato bookings store the platform in `source` while
  // `aggregator` is empty; reading `aggregator` alone resolved to "inhouse",
  // so the settle modal showed Cash/Card/UPI + the discount field and fired
  // the Manager-PIN popup on an aggregator bill the captain never discounted.
  const aggName = reservation.aggregator || (reservation as any).source || "inhouse";
  const aggDiscount = reservation.aggregatorDiscount ?? getAggregatorDiscount(aggName);
  // 🆕 2026-06-25 (Khushi) — an aggregator booking is identified by its PLATFORM
  // name alone, NOT by a non-zero discount. A Swiggy/Zomato table booked at 0%
  // (no platform discount) is STILL an aggregator settle — the guest already
  // paid the platform — so it must show the "Paid by {platform}" channel and
  // block wallet redemption, never fall back to Cash/Card/UPI.
  const isAggregator = aggName !== "inhouse";
  // 🆕 2026-06-25 (Khushi) — short platform name for the "Paid by …" button on
  // aggregator bills (the customer settled on the platform, not at the venue).
  const aggShortName = aggBrandLabel(aggName);

  // 🆕 2026-07-01 (Khushi) — logged-in staff identity for a BILL DUE (staff
  // friends & family) settle: the cross-day running tab is logged under this
  // captain's name + employee id so it can be settled later via salary deduction.
  const { currentStaff } = useStaff();

  // 🔴 2026-07-31 (staff request) — NO default tender. Cash used to be
  // preselected, so busy captains settled everything as CASH by accident.
  // The captain must now deliberately pick a mode; Confirm blocks until then.
  const [payMethod, setPayMethod] = useState<string>(isAggregator ? "aggregator" : "");
  // 🆕 2026-06-30 (Khushi) — when an IN-HOUSE bill is settled via an app tender
  // (Zomato/Swiggy/EazyDiner) we set payMethod="aggregator" AND stash the chosen
  // platform here. For aggregator BOOKINGS this stays "" (the platform comes from
  // the booking's aggName). effAggName/effAggShort below pick the right one.
  const [tenderAgg, setTenderAgg] = useState<string>("");
  // Pre-fill manual discount with whatever the captain set on the table card (Apply panel),
  // so a custom discount applied at the table flows into Cash/Card/UPI bill calc.
  const [manualDiscount, setManualDiscount] = useState<number>(isAggregator ? 0 : (aggDiscount || 0));
  // 🆕 2026-06-26 (Khushi) — EDITABLE aggregator discount at settle. The guest
  // already paid the platform (Zomato/Swiggy/EazyDiner) the discounted price, so
  // the venue COLLECTS the discounted NET — not the full bill. Prefilled with the
  // platform's published rate (aggDiscount) but freely editable by the captain
  // (no Manager PIN — a gate can be added later). Only used on the aggregator
  // path; the printed customer bill still shows the FULL invoice (gross).
  // 🔴 2026-08-06 — starts at 0, NOT the platform default: no discount may show
  // in the preview until the captain has typed the amount the platform pays.
  const [aggEditDiscount, setAggEditDiscount] = useState<number>(0);
  // 🔴 2026-06-26 (Khushi) — track the RAW text the captain typed in the aggregator
  // discount box so confirm() can tell a BLANK field (cleared the prefilled %) apart
  // from a deliberate "0". A blank field must NOT silently settle at full price — it
  // pops a reminder of the platform's preset % so the captain enters the right value.
  const [aggDiscRaw, setAggDiscRaw] = useState<string>(aggDiscount != null ? String(aggDiscount) : "");
  // 🆕 2026-08-06 (owner: accountant found platform-mix-ups) — captains no longer
  // type the platform DISCOUNT %; they type the AMOUNT the platform actually pays
  // (straight off the Swiggy/Zomato/EazyDiner screen) and the % is derived by a
  // solver against the pre-tax discount-first breakdown. Starts BLANK on purpose
  // (the old prefilled % let captains confirm without looking); blank is guarded
  // at Confirm. aggEditDiscount keeps holding the DERIVED % so every downstream
  // reader (payload, notes, reports, confirm popups) is untouched.
  const [aggAmtRaw, setAggAmtRaw] = useState<string>("");
  // 🔴 2026-05-26 (Khushi) — track the discount % that was already approved
  // via Manager PIN, so confirm() can re-check at commit time without
  // double-prompting when the captain pre-approved in the input onBlur.
  // Cleared whenever the discount value changes again.
  const [discountApprovedPct, setDiscountApprovedPct] = useState<number | null>(null);
  const [serviceCharge, setServiceCharge] = useState(true);
  // 🆕 2026-07-12 (owner) — some guests demand a REDUCED 5% service charge.
  // 10 is the house default; switching to 5 is Manager-PIN gated (same policy
  // as waiving SC entirely), switching back to 10 is free.
  const [scRatePct, setScRatePct] = useState<10 | 5>(10);
  // 🆕 2026-07-22 (owner: SC audit) — once a Manager PIN was verified for an SC
  // toggle-off / 10→5% switch in THIS modal session, the settle-time D2/D2b
  // checks must NOT ask for the PIN again (only the reason on big tabs).
  const [scPinApproved, setScPinApproved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // 🔴 2026-05-15 — themed in-modal "Did you collect ₹X?" dialog (replaces
  // the ugly native window.confirm). Only shown on mixed wallet+cash path.
  const [showCollectConfirm, setShowCollectConfirm] = useState(false);
  // 🔴 2026-06-26 (Khushi) — themed POPUP shown when the captain blanks the
  // aggregator discount and taps Confirm Payment. A small inline error was too
  // easy to miss, so this is a full Gumroad modal reminding them the platform %
  // applies; they dismiss it, type the right discount, then Confirm again.
  const [showAggDiscWarn, setShowAggDiscWarn] = useState(false);
  // 🔀 Split payment — captain can split final amount across cash/card/upi.
  // Only available for non-aggregator paths. Sum must equal finalAmount.
  const [splitMode, setSplitMode] = useState(false);
  const [splitCash, setSplitCash] = useState<number>(0);
  const [splitCard, setSplitCard] = useState<number>(0);
  const [splitUpi, setSplitUpi] = useState<number>(0);
  // 🆕 2026-06-25 (Khushi) — COMPLIMENTARY settle. Captain taps Complimentary →
  // gives a reason + who approved it → Manager OTP/PIN gate (same as discounts).
  // Settles ₹0 collected; the comped GROSS is recorded for Reports.
  const [compReason, setCompReason] = useState("");
  const [compApprovedBy, setCompApprovedBy] = useState("");
  const [compApproved, setCompApproved] = useState(false);
  // 🆕 2026-07-01 (Khushi) — BILL DUE (staff friends & family) manager approval.
  // Set true only after a successful Manager OTP/PIN; confirm() refuses to write
  // a bill-due tab without it (OTP is MANDATORY, never bypassable).
  const [billDueApproved, setBillDueApproved] = useState(false);
  // 🆕 2026-07-01 (Khushi) — MONEY-SAFETY: the BILL DUE settle is a two-step write
  // (create NC tab → markTablePaid movedToBillDue). If step 2 fails, remember the
  // tab id we already created so a RETRY reuses it (markTablePaid only) instead of
  // creating a DUPLICATE tab → no double liability, no double-count.
  const billDueTabRef = useRef<string | null>(null);
  // 🆕 2026-07-01 (Khushi) — the comments + approved-by the captain enters for a
  // BILL DUE must land on the NC tab AND the printed paper trail. Captured once
  // (with the manager approval) and reused across retries so we never re-prompt.
  const billDueNoteRef = useRef<string>("");
  const billDueApproverRef = useRef<string>("");
  // 🆕 2026-12-08 (owner) — guest WhatsApp number, COMPULSORY for any BILL DUE.
  const billDuePhoneRef = useRef<string>("");
  // 🆕 2026-07-07 (Khushi) — OWNERS settle (replaces COMPLIMENTARY). Same two-step
  // MONEY-SAFETY as BILL DUE: create the NC owner tab once, remember the id so a
  // retry after a markTablePaid failure never mints a duplicate owner tab.
  const ownerTabRef = useRef<string | null>(null);
  // 🆕 2026-07-07 (Khushi) — NC COMP (≤₹1000, items value ONLY, no SC/GST).
  // HARD BLOCK when item value exceeds the cap — nothing is punched at all.
  // Same reason/approved-by inputs as COMPLIMENTARY; Manager OTP/PIN gated.
  const [ncCompApproved, setNcCompApproved] = useState(false);
  // MONEY-SAFETY: two-step write (billDue "comp" row → markTablePaid). If step
  // 2 fails, remember that the NC row exists so a retry never double-logs it.
  const ncCompRowRef = useRef<string | null>(null);

  // 🔴 2026-05-12 — Aggregator bills no longer have the discount baked into
  // the printed customer bill. The customer already saw the discount on
  // Zomato/Swiggy/EazyDiner before they walked in; the venue's tablet must
  // print the FULL invoice (no discount applied) so the receipt matches the
  // F&B order ledger. The aggregator-side discount is still recorded on the
  // payment so admin reports can compute "amount actually received from
  // aggregator" alongside the gross.
  const discountPct = payMethod === "aggregator" ? 0 : manualDiscount;
  // ── 2026-05-15 — Khushi: Captain × Cover wallet redemption ──
  // walletRedemptions live on the reservation doc (written atomically by
  // redeemFromWalletAtTable). READ straight from the prop so the Firestore
  // subscription auto-refreshes the modal after each redeem/undo. Hoisted here
  // (above the discount math) so the aggregator-net base can subtract the
  // wallet.
  const walletRedemptions: WalletRedemption[] = reservation.walletRedemptions || [];
  const walletPaidSoFar = walletRedemptions.reduce((s, r) => s + (r.amount || 0), 0);
  // 🆕 2026-07-06 (Khushi) — IN-HOUSE DISCOUNT APPLIES TO THE FULL BILL.
  // REVERSES the 2026-07-03 post-wallet-remainder rule (effPct = d×(T0−W)/T0)
  // for in-house settles: a d% in-house discount now computes off the ENTIRE
  // bill even when wallet ₹W was already redeemed (₹3000 bill, ₹1000 wallet,
  // 30% → discount ₹900 off the full bill; guest pays ₹1100). `payable` below
  // clamps at ₹0 so a big discount + big wallet never goes negative (no cash
  // back). Aggregator settles are UNAFFECTED: discountPct is forced to 0 for
  // payMethod==="aggregator" (above) and the platform discount computes off
  // aggBase = post-wallet `payable` — Zomato 30% still discounts only the
  // remaining ₹2000, exactly as before.
  // 🆕 2026-07-15 (owner) — AGGREGATOR DISCOUNTS ARE NOW PRE-TAX (discount-first),
  // exactly like in-house discounts: items − platform % FIRST, then SC on the
  // discounted base, then GST on the discounted food+SC. The old post-tax model
  // (full SC/GST on gross, discount off the taxed total) is retired per owner
  // decision 2026-07-15 — GST reports now show tax on the DISCOUNTED value.
  // `discountPct` stays 0 for aggregator so the in-house manager-PIN discount
  // gates (which aggregators skip BY DESIGN) are untouched; only the money
  // breakdown routes the platform % through computeHodBreakdownAdjusted.
  const effDiscountPct = payMethod === "aggregator" ? (aggEditDiscount || 0) : discountPct;
  // 🆕 2026-06-08 — route the ENTIRE settle bill through computeHodBreakdownAdjusted
  // (discount + SC-toggle aware, 2-decimal SC/GST, ONE final whole-rupee round) so the
  // captain's FINAL AMOUNT === the customer wallet's YOUR TAB === the printed bill, to
  // the rupee. The OLD path rounded SC and GST to whole rupees SEPARATELY and then
  // summed them, which drifted ₹1 BELOW the canonical grand (e.g. ₹910 vs the wallet's
  // ₹911). computeHodBreakdownAdjusted with scOn=false already excludes SC from the GST
  // base, so the waived-Service-Charge case is handled too.
  const discBreakdown = computeHodBreakdownAdjusted(allItems, effDiscountPct, serviceCharge, scRatePct / 100);
  const discountAmt = Math.round(discBreakdown.discount);
  const scAmt = discBreakdown.serviceCharge;
  const taxAmt = discBreakdown.gst;
  const finalAmount = discBreakdown.grandTotal;
  // payable = what's still owed via cash/card/UPI/split/aggregator AFTER wallet.
  const payable = Math.max(0, Math.round((finalAmount - walletPaidSoFar) * 100) / 100);
  // 🔴 2026-05-12 — Aggregator-net (what the venue actually nets after the
  // platform's commission/discount) — used for reports only, NOT for the
  // customer bill. Computed off the aggregator-covered base (SC + GST included).
  // 🆕 2026-06-26 (Khushi) — the venue NET = covered base minus the EDITABLE
  // aggregator discount the captain confirms at settle. Recorded as amountPaid;
  // the covered gross is kept separately (aggregatorGrossAmount).
  // 🆕 2026-07-01 (Khushi) — MIXED wallet + aggregator: if the guest already
  // redeemed wallet, the platform (Zomato/Swiggy/…) only covers the REMAINING
  // `payable`, so net/discount compute off `payable`, NOT the full bill — else the
  // wallet ₹ (already counted at wallet-load) is double-counted in the agg net.
  // Zero wallet → aggBase === finalAmount (unchanged behaviour).
  const aggBase = walletPaidSoFar > 0 ? payable : finalAmount;
  // 🆕 2026-07-15 — the platform % is already inside finalAmount (pre-tax, via
  // effDiscountPct above), so the venue NET = the remaining payable itself. No
  // second post-tax haircut here — that would double-apply the discount.
  const aggregatorNetAmount = payMethod === "aggregator"
    ? Math.round(aggBase)
    : undefined;
  // 🆕 2026-08-06 — AMOUNT-RECEIVED aggregator entry (owner request, accountant
  // found captains mixing up Swiggy/Zomato/EazyDiner discounts).
  // aggInvoiceNet0 = what the platform would owe at 0% discount (full invoice
  // minus any wallet already redeemed) — the reference "invoice total" shown to
  // the captain and the upper bound for the typed amount.
  const gross0 = computeHodBreakdownAdjusted(allItems, 0, serviceCharge, scRatePct / 100).grandTotal;
  const aggInvoiceNet0 = Math.max(0, Math.round((gross0 - walletPaidSoFar) * 100) / 100);
  // Solve for the pre-tax discount % whose discount-first breakdown nets the
  // typed amount. grandTotal(d) is monotonically non-increasing in d, so a
  // simple bisection converges; result rounded to 2 decimals. NO 50% cap by
  // owner decision 2026-08-06 (real platform discounts land at 51–52%): the
  // typed amount is the truth and everything is tracked.
  const netAtPct = (pct: number): number => {
    const g = computeHodBreakdownAdjusted(allItems, pct, serviceCharge, scRatePct / 100).grandTotal;
    return Math.max(0, Math.round((g - walletPaidSoFar) * 100) / 100);
  };
  // Bisection to float precision, then snapped to 4 decimals (2 decimals is too
  // coarse on big bills: 0.01% of ₹100k = ₹10 steps — the typed rupee amount
  // would be unreachable). The snap candidate whose recomputed net lands CLOSEST
  // to the typed amount wins; confirm() re-verifies within ₹1 (wallet paise can
  // make an exact integer unreachable) and blocks the settle otherwise.
  const solveAggPctFromAmount = (received: number): number => {
    let lo = 0, hi = 100;
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) / 2;
      if (netAtPct(mid) > received) lo = mid; else hi = mid;
    }
    const base = Math.round(((lo + hi) / 2) * 10000) / 10000;
    let best = Math.min(100, Math.max(0, base));
    let bestErr = Math.abs(netAtPct(best) - received);
    for (const step of [-0.0002, -0.0001, 0.0001, 0.0002]) {
      const c = Math.min(100, Math.max(0, Math.round((base + step) * 10000) / 10000));
      const err = Math.abs(netAtPct(c) - received);
      if (err < bestErr) { best = c; bestErr = err; }
    }
    return best;
  };
  // Display-only rounding — aggEditDiscount may carry 4 decimals for exactness.
  const aggDiscDisplay = Math.round((aggEditDiscount || 0) * 100) / 100;

  // 🆕 2026-06-30 (Khushi) — the EFFECTIVE aggregator platform for this settle.
  // Aggregator BOOKING → the booking's platform (aggName). IN-HOUSE bill paid via
  // an app tender → the captain's chosen platform (tenderAgg). Used everywhere the
  // settle path needs the platform name/label/published-discount.
  const effAggName = isAggregator ? aggName : (tenderAgg || "inhouse");
  const effAggShort = isAggregator ? aggShortName : aggBrandLabel(tenderAgg);
  const effAggDefault = isAggregator ? aggDiscount : getAggregatorDiscount(tenderAgg);

  // (walletRedemptions / walletPaidSoFar / payable are hoisted above — right
  // after finalAmount — so the aggregator-net base can subtract the wallet.)
  const [showWalletScan, setShowWalletScan] = useState(false);
  const [undoBusy, setUndoBusy] = useState<string | null>(null);
  // 🆕 2026-07-25 (owner) — PRE-PAYMENT customer view bill (see button below).
  const [prePayBusy, setPrePayBusy] = useState(false);
  const handlePrePaymentPrint = async () => {
    if (prePayBusy || splitBillBusy) return; // reciprocal guard — no overlapping print flows
    // Zero-tolerance discount gate — SAME rule as Confirm Payment: any non-zero
    // in-house discount needs a Manager OTP/PIN before the discounted paper
    // exists. Aggregator platform discounts bypass by design (preset by app).
    if (discountPct > 0 && payMethod !== "aggregator" && discountApprovedPct !== discountPct) {
      const ok = await requireManagerApproval(
        `Print PRE-PAYMENT bill with ${discountPct}% discount\n` +
        `(value: ₹${discountAmt} off ₹${Math.round(discBreakdown.subtotal)})\n\n` +
        `Any non-zero discount needs a Manager OTP/PIN before the paper prints.`,
        { by: captainName, tableId: reservation.tableId, discountPct, amount: Math.round(discBreakdown.subtotal) },
      );
      if (!ok) { setError("Manager approval required to print a discounted pre-payment bill."); return; }
      setDiscountApprovedPct(discountPct); // Confirm Payment won't re-prompt for the SAME %
    }
    setPrePayBusy(true);
    try {
      const floor: TabletFloor = tableFloorForId(reservation.tableId);
      const noteParts = ["PRE-PAYMENT — NOT A TAX INVOICE — NOT SETTLED"];
      if (walletPaidSoFar > 0) noteParts.push(`Wallet redeemed ₹${Math.round(walletPaidSoFar)} — BALANCE TO PAY ₹${Math.round(payable)}`);
      if (payMethod === "aggregator" && (aggEditDiscount || 0) > 0) noteParts.push(`${effAggShort} ${aggDiscDisplay}% platform discount applied`);
      const ok = await printBill({
        tableId: reservation.tableId, reservationId: reservation._docId, floorLabel: reservation.floorLabel,
        customerName: reservation.customerName, partySize: (reservation as any).partySize,
        staff: captainName,
        items: allItems.filter((it) => it && (it.qty || 0) > 0).map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: it.t, alc: it.alc })),
        amounts: { subtotal: Math.round(discBreakdown.subtotal), serviceCharge: scAmt, cgst: discBreakdown.cgst, sgst: discBreakdown.sgst,
          discount: discountAmt, roundOff: 0, total: finalAmount, discountPct: effDiscountPct },
        paymentMethod: "PRE-PAYMENT (NOT SETTLED)",
        notes: noteParts.join(" · "),
        // NO billNumber, NO isDuplicate — this is not an invoice; prePayment
        // keeps it out of GST/Sales and badges it in Audit.
        prePayment: true,
        tabletFloor: floor,
      });
      if (!ok) setError("⚠ Pre-payment bill may not have printed — check the printer.");
    } catch {
      setError("⚠ Pre-payment bill print failed — check the printer.");
    } finally {
      setPrePayBusy(false);
    }
  };
  // 🆕 2026-08-01 (owner: guests ask to split food vs drinks at the end) —
  // SPLIT BILL. Prints TWO customer-view papers — one FOOD, one DRINKS
  // (cigarettes/hookah ride the DRINKS paper) — each with its own subtotal,
  // SC and GST computed by the SAME engine as the real bill. Both papers are
  // prePayment (paper only: no invoice serial, excluded from GST/Sales,
  // PRE-PAYMENT badge in Audit). The OFFICIAL bill stays ONE invoice for the
  // full amount at Confirm Payment — nothing to merge, payment is one total
  // by design. Same zero-tolerance discount gate as every other paper.
  const [splitBillBusy, setSplitBillBusy] = useState(false);
  const handleSplitBillPrint = async () => {
    if (splitBillBusy || prePayBusy) return;
    const liveItems = allItems.filter((it) => it && (it.qty || 0) > 0);
    // 🆕 2026-08-07 (staff request) — NON-ALCOHOLIC beverages (Red Bull, coke,
    // juices…) ride the FOOD paper, not the liquor paper. Tobacco/hookah items
    // are stored alc:false too, so they're explicitly kept on the DRINKS paper.
    const onFoodPaper = (it: (typeof liveItems)[number]) =>
      (it.t || "drink") === "food" || (it.alc === false && !isHodItemTobacco(it));
    const foodItems = liveItems.filter(onFoodPaper);
    const drinkItems = liveItems.filter((it) => !onFoodPaper(it));
    if (foodItems.length === 0 || drinkItems.length === 0) {
      setError(foodItems.length === 0
        ? "Nothing to split — this tab has no food items (print the normal bill)."
        : "Nothing to split — this tab has no drink items (print the normal bill).");
      return;
    }
    if (discountPct > 0 && payMethod !== "aggregator" && discountApprovedPct !== discountPct) {
      const ok = await requireManagerApproval(
        `Print SPLIT BILLS (food + drinks) with ${discountPct}% discount\n` +
        `(value: ₹${discountAmt} off ₹${Math.round(discBreakdown.subtotal)})\n\n` +
        `Any non-zero discount needs a Manager OTP/PIN before the papers print.`,
        { by: captainName, tableId: reservation.tableId, discountPct, amount: Math.round(discBreakdown.subtotal) },
      );
      if (!ok) { setError("Manager approval required to print discounted split bills."); return; }
      setDiscountApprovedPct(discountPct);
    }
    setSplitBillBusy(true);
    try {
      const floor: TabletFloor = tableFloorForId(reservation.tableId);
      // Each paper's SC/GST come from the same engine on ITS OWN items, so the
      // food paper taxes food and the drinks paper exempts alcohol correctly.
      // Whole-rupee rounding happens per paper → the two papers can differ
      // from the official total by ₹1-2; the footer states the official total
      // so there is never an argument at the till.
      const parts: Array<{ label: string; slot: string; items: typeof liveItems }> = [
        { label: "FOOD", slot: "1 of 2", items: foodItems },
        { label: "DRINKS", slot: "2 of 2", items: drinkItems },
      ];
      let failed = 0;
      for (const part of parts) {
        const bd = computeHodBreakdownAdjusted(part.items, effDiscountPct, serviceCharge, scRatePct / 100);
        const ok = await printBill({
          tableId: reservation.tableId, reservationId: reservation._docId, floorLabel: reservation.floorLabel,
          customerName: reservation.customerName, partySize: (reservation as any).partySize,
          staff: captainName,
          items: part.items.map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: it.t, alc: it.alc })),
          amounts: { subtotal: Math.round(bd.subtotal), serviceCharge: bd.serviceCharge, cgst: bd.cgst, sgst: bd.sgst,
            discount: Math.round(bd.discount), roundOff: bd.roundOff, total: bd.grandTotal, discountPct: effDiscountPct },
          paymentMethod: "PRE-PAYMENT (NOT SETTLED)",
          notes: `SPLIT BILL ${part.slot} — ${part.label} · NOT A TAX INVOICE · Combined bill total ₹${finalAmount} payable at once`,
          // No billNumber — paper only; the ONE official invoice prints at settle.
          prePayment: true,
          tabletFloor: floor,
        });
        if (!ok) failed++;
      }
      if (failed > 0) {
        setError("⚠ A split bill paper may not have printed — check the printer.");
      } else {
        // 🆕 2026-08-01 (owner) — clear in-app confirmation (HOD-branded modal,
        // never a browser popup), same style as the settle-bill confirmation.
        await centeredAlert(
          "🖨 SPLIT BILLS SENT TO PRINTER",
          `${reservation.tableId || ""} · 2 papers (FOOD + DRINKS) · Combined total ₹${finalAmount}`,
          "success",
          true,
        );
      }
    } catch {
      setError("⚠ Split bill print failed — check the printer.");
    } finally {
      setSplitBillBusy(false);
    }
  };
  // 🆕 2026-06-25 / 2026-07-07 — if a wallet redemption lands while OWNERS is
  // selected, drop back to a normal method (owners can't mix with wallet)
  // so confirm() can't get stuck on the "undo wallet" error.
  useEffect(() => {
    if (walletPaidSoFar > 0 && (payMethod === "owner" || payMethod === "billdue" || payMethod === "nccomp")) {
      // 🔴 2026-07-31 — drop back to UNSELECTED (not cash): the captain must
      // re-pick the tender deliberately; cash is never implied anymore.
      setPayMethod(isAggregator ? "aggregator" : "");
    }
  }, [walletPaidSoFar, payMethod, isAggregator]);
  const [walletErr, setWalletErr] = useState("");
  // Q6 — aggregator BOOKINGS block wallet redemption entirely (separate
  // accounting — Zomato/Swiggy/EazyDiner already collected/discounted at the
  // platform). Source-level check (not just payMethod) so a captain switching
  // payChannel from aggregator → in-house can't bypass the block. Hoisted
  // above the linked-wallet block (2026-05-20) so showOneTap can read it.
  // 🆕 2026-07-01 (Khushi) — allow wallet redemption on an IN-HOUSE table even
  // when the balance is settled via an aggregator tender (wallet + Zomato mix).
  // 🆕 2026-07-02 (Khushi) — "we can scan wallets even on aggregators": true
  // aggregator BOOKINGS may now redeem wallet too. The money math is already
  // safe — aggBase = payable (post-wallet remainder), so the platform net is
  // computed only on what the platform actually covers; the wallet ₹ stays
  // counted at LOAD time and lands in the Prepaid column on reports.
  const walletAllowed = true;
  // ── 2026-05-20 — COVER+TABLE LINKED WALLET 1-TAP REDEEM (Khushi spec) ──
  // Live-subscribe to the linked cover doc so the button shows the CURRENT
  // balance (auto-refreshes if customer also spent at the bar between
  // arrival and bill close). One-tap path skips the scanner / phone lookup
  // entirely — uses linkedCoverDocId directly.
  const [linkedCover, setLinkedCover] = useState<HodCover | null>(null);
  const [oneTapBusy, setOneTapBusy] = useState(false);
  // 🆕 2026-05-25 v3.4 (Khushi) — RESOLVED cover docId. Prefer
  // reservation.linkedCoverDocId (set by Door's COVER+TABLE button), but
  // fall back to a ref lookup using linkedCoverRef / bookingRef when
  // that field wasn't written (e.g. table booked first, wallet shared
  // separately, or pre-2026-05-20 reservations). This is what was
  // BLOCKING Khushi's captain from seeing the 1-tap green button at
  // settle-bill time for SMK2-style flows.
  const [resolvedCoverDocId, setResolvedCoverDocId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    // Direct path — door set linkedCoverDocId on the reservation.
    if (reservation.linkedCoverDocId) {
      setResolvedCoverDocId(reservation.linkedCoverDocId);
      return () => { cancelled = true; };
    }
    // Fallback path — try ref → cover lookup.
    const candidate = reservation.linkedCoverRef || reservation.bookingRef || "";
    if (!candidate) { setResolvedCoverDocId(null); return () => { cancelled = true; }; }
    getCoverByRef(candidate).then((cv) => {
      if (cancelled) return;
      setResolvedCoverDocId(cv ? cv.id : null);
    }).catch(() => { if (!cancelled) setResolvedCoverDocId(null); });
    return () => { cancelled = true; };
  }, [reservation.linkedCoverDocId, reservation.linkedCoverRef, reservation.bookingRef]);
  useEffect(() => {
    if (!resolvedCoverDocId) { setLinkedCover(null); return; }
    const u = subscribeToCoverById(resolvedCoverDocId, setLinkedCover);
    return () => u();
  }, [resolvedCoverDocId]);
  const linkedBal = linkedCover ? (linkedCover.coverBalance || 0) : (reservation.linkedCoverInitial || 0);
  // Has the linked wallet already been redeemed against THIS bill? (Prevents
  // double-tap. Captain can still hit "SCAN ANOTHER WALLET" for guest #2.)
  // Match against EVERY identifier we know about — doc id (most reliable),
  // stored linkedCoverRef, AND the live cover's ref (catches legacy
  // redemptions written before walletDocId existed, plus the rare case where
  // stored linkedCoverRef is stale/missing while the live doc has the truth).
  const linkedRefCandidates = new Set<string>([
    reservation.linkedCoverRef || "",
    linkedCover?.ref || "",
    reservation.linkedCoverDocId || "",
    resolvedCoverDocId || "",
  ].filter(Boolean));
  const linkedAlreadyRedeemed = walletRedemptions.some(
    (e) => (e.walletDocId && (e.walletDocId === reservation.linkedCoverDocId || e.walletDocId === resolvedCoverDocId)) ||
           (e.walletRef && linkedRefCandidates.has(e.walletRef))
  );
  // 🆕 2026-05-25 v3.4 (Khushi) — gate on RESOLVED doc id (covers both the
  // door-written path AND the fallback ref-lookup path). Auto-partial
  // redemption is already supported below (oneTapAmount = min(payable, bal)),
  // so wallet ₹1,000 against bill ₹1,443 will redeem ₹1,000 and leave ₹443
  // owing on cash/card/UPI/split. The bug was that the button never showed
  // because linkedCoverDocId was empty — now the fallback resolves it.
  const showOneTap = walletAllowed && !!resolvedCoverDocId && !reservation.linkedCoverPending;
  const oneTapDisabled = oneTapBusy || payable <= 0 || linkedBal <= 0 || linkedAlreadyRedeemed;
  const oneTapAmount = Math.min(payable, linkedBal);
  const oneTapRedeem = async () => {
    if (oneTapDisabled || !resolvedCoverDocId) return;
    setOneTapBusy(true); setWalletErr("");
    try {
      const billCap = payable + walletPaidSoFar;
      // Pass the redeem amount as MIN(payable, balance) so the cover never
      // overdrafts. redeemFromWalletAtTable's transaction also has its own
      // insufficient-balance guard — this is belt + suspenders.
      const redeemAmt = Math.min(payable, linkedBal);
      await redeemFromWalletAtTable(
        reservation._docId,
        resolvedCoverDocId,
        redeemAmt,
        captainName,
        billCap
      );
    } catch (e: any) {
      setWalletErr(e?.message || String(e));
    }
    setOneTapBusy(false);
  };
  // walletAllowed hoisted above linked-wallet block (see 2026-05-20 note).

  const splitTotal = splitCash + splitCard + splitUpi;
  // Split must equal `payable` (NOT finalAmount) — the wallet slice already
  // settled separately. Captain only enters the cash/card/UPI remainder.
  const splitDiff = payable - splitTotal;

  const undoWallet = async (txId: string) => {
    setUndoBusy(txId); setWalletErr("");
    try { await undoWalletRedemption(reservation._docId, txId, captainName); }
    catch (e: any) { setWalletErr(e.message || String(e)); }
    setUndoBusy(null);
  };

  const confirm = async () => {
    // 🔴 2026-07-31 (staff request) — a fresh-money settle MUST have an
    // explicitly chosen tender. "" only happens when the captain never tapped
    // a mode (cash is no longer preselected).
    if (!splitMode && !payMethod && payable > 0) {
      setError("Select how the guest paid — Cash, Card, UPI, or a food app — before confirming.");
      return;
    }
    if (finalAmount <= 0) { setError("Invalid amount"); return; }
    // 🆕 2026-07-02 (Khushi) — defense-in-depth for the WALLET-SCAN-ONLY tier:
    // even if the UI is bypassed, a non-full-settle captain can only close a
    // bill the wallet FULLY covered. Any other tender is refused here.
    if (!fullSettle && payable > 0) {
      setError("Wallet redemption only — notify a supervisor to settle the balance.");
      return;
    }
    // 🆕 2026-07-07 (Khushi) — OWNERS: replaces the old COMPLIMENTARY settle. The
    // table's ITEMS VALUE (subtotal only — NO service charge, NO GST) moves onto
    // an NC OWNER running tab (kind:"owner", always tax-free) and the table
    // settles ₹0, EXCLUDED from Net/Gross (movedToBillDue-style — the NC owner
    // tab carries the value; counting the table too would double-count).
    if (payMethod === "owner") {
      if (walletPaidSoFar > 0) { setError("Undo the wallet redemption(s) before moving this bill to OWNERS."); return; }
      if (!compReason.trim()) { setError("Enter the owner's name."); return; }
      if (!compApprovedBy.trim()) { setError("Enter who approved the owners bill."); return; }
      const ownerName = compReason.trim();
      const ownerSubtotal = Math.round(discBreakdown.subtotal);
      if (!compApproved) {
        const ok = await requireManagerApproval(
          `OWNERS — move ₹${ownerSubtotal} items value (NO GST, NO service charge) to the NC OWNERS tab.\n` +
          `Owner: ${ownerName}\nApproved by: ${compApprovedBy.trim()}\n\n` +
          `Manager OTP/PIN required for an OWNERS bill.`,
          { by: captainName, tableId: reservation.tableId, amount: ownerSubtotal },
        );
        if (!ok) { setError("Manager approval required for an OWNERS bill."); return; }
        setCompApproved(true);
      }
      setSaving(true);
      try {
        // 1) NC OWNER tab — items value only (the lib computes the subtotal, NO
        // SC/GST). MONEY-SAFETY: create the tab ONCE — if a prior attempt already
        // created it (markTablePaid then failed), reuse that id so a retry never
        // mints a DUPLICATE owner tab.
        let tabId = ownerTabRef.current;
        if (!tabId) {
          const ownerItems: BillDueItem[] = allItems
            .filter((it) => it && (it.qty || 0) > 0)
            .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: (it.t === "food" ? "food" : "drink") as "food" | "drink" }));
          const tab = await upsertOpenOwnerRound(
            { name: ownerName, phone: "", approvedBy: compApprovedBy.trim(), staff: captainName },
            ownerItems,
            `Captain settle · Table ${reservation.tableId} · ${captainName}`,
            undefined,
            // 🆕 2026-07-12 — deterministic GST-exclusion join: record the exact
            // invoice number of any bill already printed for this table so the
            // GST export drops that print without relying on name matching.
            // Only stamped when print evidence exists (billPrintCount > 0) —
            // never bind a stale invoiceNumber from a reused reservation state.
            ((reservation.billPrintCount || 0) > 0
              ? ((reservation as { invoiceNumber?: string }).invoiceNumber || null)
              : null),
          );
          tabId = tab.id;
          ownerTabRef.current = tabId;
        }
        // 2) Settle the table ₹0 — movedToBillDue exclusion + ownerTab marker so
        // Table Transactions labels it OWNERS (venue-sales skips it either way).
        await markTablePaid(reservation._docId, {
          amount: 0,
          method: "owner",
          captainName,
          billDue: true,
          billDueValue: ownerSubtotal,
          billDueTabId: tabId,
          ownerTab: true,
        }, reservation.bookingRef);
        // Best-effort print: OWNER — OWED chit at ITEMS VALUE only (no SC/GST
        // lines). Fire-and-forget — the tab is already saved, a printer failure
        // must not block.
        try {
          const printItems = allItems
            .filter((it) => it && (it.qty || 0) > 0)
            .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: it.t, alc: it.alc }));
          if (printItems.length > 0) {
            const floor: TabletFloor = tableFloorForId(reservation.tableId);
            const sBillBase = reservation._docId.slice(-6).toUpperCase();
            const sPrevCount = reservation.billPrintCount || 0;
            const { billNumber: sBillNumber, isDuplicate: sIsDuplicate } =
              await resolveTableInvoiceNumber(
                reservation._docId, (reservation as any).invoiceNumber,
                `${sBillBase}-${sPrevCount + 1}`, sPrevCount > 0,
                { by: captainName, total: ownerSubtotal, discountPct: 0, aggregator: aggName, billNumberBase: sBillBase },
              );
            printBill({
              tableId: reservation.tableId, reservationId: reservation._docId, floorLabel: reservation.floorLabel,
              customerName: reservation.customerName, partySize: (reservation as any).partySize, staff: captainName,
              items: printItems,
              // OWNERS paper = items + subtotal + TOTAL (owed) — NO SC / CGST /
              // SGST / discount lines (all 0 → formatBill omits them).
              amounts: {
                subtotal: discBreakdown.subtotal, serviceCharge: 0,
                cgst: 0, sgst: 0,
                discount: 0, roundOff: 0, total: ownerSubtotal,
                discountPct: 0,
              },
              paymentMethod: "OWNER — OWED",
              approvedBy: compApprovedBy.trim(),
              notes: `Owner: ${ownerName}`,
              billNumber: sBillNumber, isDuplicate: sIsDuplicate, tabletFloor: floor,
              reprintReason: sIsDuplicate ? "auto chit at settle (system)" : undefined,
            }).catch((e) => console.warn("[owners settle print] failed", e));
          }
        } catch { /* best-effort — settlement already saved */ }
        clearSettleRequest(reservation._docId);
        onClose();
      } catch (e: any) { setError(e.message || String(e)); }
      setSaving(false);
      return;
    }
    // 🆕 2026-07-07 (Khushi) — NC COMP: give away the table's ITEMS VALUE (no
    // SC/GST) as an NC comp, HARD-CAPPED at ₹1000. Over the cap NOTHING is
    // punched at all — the captain gets a clear block message. Logged on the NC
    // ledger (billDue kind:"comp", tagged with the captain's employee id) so it
    // lands in "NC Comp Given"; the table settles ₹0 via the complimentary
    // exclusion path with ncComp:true so venue-sales skips it from the
    // "Captain Comp Bills" list (never shown twice).
    if (payMethod === "nccomp") {
      if (walletPaidSoFar > 0) { setError("Undo the wallet redemption(s) before logging an NC COMP."); return; }
      const ncItems: BillDueItem[] = allItems
        .filter((it) => it && (it.qty || 0) > 0)
        .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: (it.t === "food" ? "food" : "drink") as "food" | "drink" }));
      if (ncItems.length === 0) { setError("Nothing on the tab to comp."); return; }
      const cap = checkCompCap(ncItems);
      if (!cap.ok) {
        const msg =
          `NC COMP CANNOT BE LOGGED ABOVE ₹${NC_COMP_CAP.toLocaleString("en-IN")}.\n\n` +
          `Items value is ₹${cap.subtotal.toLocaleString("en-IN")} — ₹${cap.over.toLocaleString("en-IN")} OVER the cap.\n` +
          `NOTHING was punched. Settle the bill normally or use BILL DUE.`;
        setError(`❌ Over the ₹${NC_COMP_CAP.toLocaleString("en-IN")} NC COMP cap — nothing punched.`);
        await centeredAlert("⛔ NC COMP BLOCKED", msg, "error", true);
        return;
      }
      if (!compReason.trim()) { setError("Enter a reason for the NC COMP."); return; }
      if (!compApprovedBy.trim()) { setError("Enter who approved the NC COMP."); return; }
      if (!ncCompApproved) {
        const ok = await requireManagerApproval(
          `NC COMP — give away ₹${cap.subtotal.toLocaleString("en-IN")} of items FREE (items value only, NO SC/GST).\n` +
          `Cap: ₹${NC_COMP_CAP.toLocaleString("en-IN")} per guest per night.\n` +
          `Reason: ${compReason.trim()}\nApproved by: ${compApprovedBy.trim()}\n\n` +
          `Manager OTP/PIN required for an NC COMP.`,
          { by: captainName, tableId: reservation.tableId, amount: cap.subtotal },
        );
        if (!ok) { setError("Manager approval required for an NC COMP."); return; }
        setNcCompApproved(true);
      }
      setSaving(true);
      try {
        const empId = currentStaff?.id || "";
        // 1) NC ledger row — written ONCE (retry-safe via ncCompRowRef).
        if (!ncCompRowRef.current) {
          // Allocate a persistent NC invoice number (NC2627001 format) from its own
          // sequential counter — separate from the GST HOD invoice series.
          const ncInvNum = await allocateNcInvoiceNumber();
          ncCompRowRef.current = await createBillDue({
            kind: "comp",
            customerName: reservation.customerName || "Guest",
            customerPhone: String((reservation as { customerPhone?: string }).customerPhone || "").replace(/\D/g, ""),
            role: "OTHER",
            approvedBy: compApprovedBy.trim(),
            items: ncItems,
            amountDue: 0, compApplied: cap.subtotal,
            subtotal: cap.subtotal, serviceCharge: 0, tax: 0, totalBill: cap.subtotal,
            paymentMethod: "complimentary",
            staff: captainName,
            staffEmployeeId: empId || null,
            token: getNextToken(),
            ncInvoiceNumber: ncInvNum || null,
            // 🆕 2026-07-12 — deterministic GST-exclusion join: exact invoice
            // number of any bill already printed for this table. The GST export
            // drops that orphaned print by EXACT number match (name+night is
            // only the fallback). Only stamped when print evidence exists
            // (billPrintCount > 0) — never bind a stale invoiceNumber from a
            // reused reservation state. Null when nothing was printed.
            sourceInvoiceNumber: ((reservation.billPrintCount || 0) > 0
              ? ((reservation as { invoiceNumber?: string }).invoiceNumber || null)
              : null),
          });
        }
        // 2) Settle the table ₹0 — complimentary exclusion path + ncComp marker.
        await markTablePaid(reservation._docId, {
          amount: 0,
          method: "nc_comp",
          captainName,
          complimentary: true,
          ncComp: true,
          complimentaryReason: `NC COMP · ${compReason.trim()}`,
          complimentaryApprovedBy: compApprovedBy.trim(),
          complimentaryValue: cap.subtotal,
        }, reservation.bookingRef);
        // Best-effort ₹0 bill stamped NC COMP — items + subtotal only, no
        // SC/CGST/SGST lines (all 0 → formatBill omits them). Fire-and-forget.
        // 🆕 2026-07-12 (owner audit, Jul-11 night) — if a numbered bill was
        // ALREADY printed for this table (captain printed first, comped after),
        // stamp this ₹0 NC COMP print with the SAME bill number — exactly like
        // the OWNERS settle above. The GST export merges prints by bill-number
        // base and keeps the LATEST one, so the earlier "Unknown" preview print
        // is replaced by this NC COMP record and excluded from the Tax Invoice
        // Register (no GST on money never collected). Tables never printed get
        // no number (never burn a GST serial on a pure comp).
        try {
          const printItems = allItems
            .filter((it) => it && (it.qty || 0) > 0)
            .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: it.t, alc: it.alc }));
          if (printItems.length > 0) {
            let ncBillNumber: string | undefined;
            let ncIsDuplicate: boolean | undefined;
            const ncPrevCount = reservation.billPrintCount || 0;
            if (ncPrevCount > 0) {
              try {
                const ncBillBase = reservation._docId.slice(-6).toUpperCase();
                const resolved = await resolveTableInvoiceNumber(
                  reservation._docId, (reservation as any).invoiceNumber,
                  `${ncBillBase}-${ncPrevCount + 1}`, true,
                  { by: captainName, total: 0, discountPct: 0, aggregator: aggName, billNumberBase: ncBillBase },
                );
                ncBillNumber = resolved.billNumber;
                ncIsDuplicate = resolved.isDuplicate;
              } catch { /* fall through — Step-3 NC cross-ref in the GST export still backstops */ }
            }
            printBill({
              tableId: reservation.tableId, reservationId: reservation._docId, floorLabel: reservation.floorLabel,
              customerName: reservation.customerName, partySize: (reservation as { partySize?: number }).partySize, staff: captainName,
              items: printItems,
              amounts: { subtotal: cap.subtotal, serviceCharge: 0, cgst: 0, sgst: 0, discount: 0, roundOff: 0, total: 0, discountPct: 0 },
              paymentMethod: "NC COMP",
              approvedBy: compApprovedBy.trim(),
              notes: compReason.trim(),
              billNumber: ncBillNumber, isDuplicate: ncIsDuplicate,
              reprintReason: ncIsDuplicate ? "auto chit at settle (system)" : undefined,
              tabletFloor: tableFloorForId(reservation.tableId),
            }).catch((e) => console.warn("[nc comp settle print] failed", e));
          }
        } catch { /* best-effort — settlement already saved */ }
        clearSettleRequest(reservation._docId);
        onClose();
      } catch (e: any) { setError(e.message || String(e)); }
      setSaving(false);
      return;
    }
    // 🆕 2026-07-01 (Khushi) — BILL DUE (staff friends & family). OTP-GATED: moves
    // the WHOLE bill onto a fresh cross-day NC "billdue" running tab logged under
    // the logged-in captain (name + employee id), settled later via SALARY
    // deduction. Manager OTP/PIN is MANDATORY — without a successful approval
    // NOTHING is written. The table is settled as movedToBillDue (₹0 collected
    // now) so it's EXCLUDED from Net/Gross (the NC tab accrues the sale instead).
    if (payMethod === "billdue") {
      // 🆕 2026-12-08 (owner) — guest phone is COMPULSORY: the itemised bill is
      // sent to them on WhatsApp and the Due Payments report tracks it.
      if (billDuePhoneRef.current.length < 10) {
        const resPhone = String((reservation as { customerPhone?: string }).customerPhone || "").replace(/\D/g, "");
        const phIn = await centeredTextPrompt(
          "GUEST PHONE",
          "BILL DUE — guest's WhatsApp number (10 digits, COMPULSORY). The bill is sent to this number:",
          { brutalist: true, defaultValue: resPhone.slice(-10) },
        );
        const ph = String(phIn || "").replace(/\D/g, "").slice(-10);
        if (ph.length < 10) { setError("Guest phone number (10 digits) is compulsory for BILL DUE."); return; }
        billDuePhoneRef.current = ph;
      }
      const bdGuestPhone = billDuePhoneRef.current;
      const bdGuestName = reservation.customerName || "Guest";
      // 🆕 2026-08-09 (accountant request) — PARTIAL bill-due. Wallet already
      // redeemed part of the bill; the REMAINDER (`payable`) goes onto a BILL
      // DUE receivable instead of forcing an undo. UNLIKE the whole-bill flow
      // below, the table stays a REAL settle: full GST invoice with tenders
      // WALLET + BILL DUE (the "Bill Due" GST column), counted in Net/Gross.
      // The ledger row carries NO items (amount-only receivable) so the sale
      // can never be accrued twice — GST truth lives on the table's invoice.
      if (walletPaidSoFar > 0) {
        if (payable <= 0) { setError("Wallet already covers the whole bill — settle as WALLET instead."); return; }
        const pEmpId = currentStaff?.id || "";
        if (!billDueApproved) {
          const noteInput = await centeredTextPrompt(
            "BILL DUE NOTES",
            "BILL DUE remainder — comments (who owes it / why). Optional:",
            { brutalist: true, defaultValue: billDueNoteRef.current || "" },
          );
          billDueNoteRef.current = (noteInput || "").trim();
          const approverInput = await centeredTextPrompt(
            "APPROVED BY",
            "BILL DUE — approved by (manager name):",
            { brutalist: true, defaultValue: billDueApproverRef.current || "" },
          );
          billDueApproverRef.current = (approverInput || "").trim();
          const ok = await requireManagerApproval(
            `PARTIAL BILL DUE — wallet already paid ₹${Math.round(walletPaidSoFar)} of the ₹${finalAmount} bill.\n` +
            `Move the REMAINING ₹${Math.round(payable)} to BILL DUE (collected later).\n` +
            `Guest: ${reservation.customerName || "Guest"} · Table ${reservation.tableId}\n` +
            (billDueApproverRef.current ? `Approved by: ${billDueApproverRef.current}\n` : "") +
            (billDueNoteRef.current ? `Notes: ${billDueNoteRef.current}\n` : "") +
            `\nManager OTP/PIN required.`,
            { by: captainName, tableId: reservation.tableId, amount: Math.round(payable) },
          );
          if (!ok) { setError("Manager approval required for a BILL DUE remainder."); return; }
          setBillDueApproved(true);
        }
        const pApprover = billDueApproverRef.current || "Manager (OTP/PIN)";
        const pNote = billDueNoteRef.current;
        setSaving(true);
        try {
          // MONEY-SAFETY (architect-hardened 2026-08-09): the receivable row id
          // is DETERMINISTIC per table (bdp_<docId>) and transaction-created
          // only-if-absent — a crash between row creation and settle, a tablet
          // reload, or a SECOND tablet retrying all converge on the SAME single
          // row. A duplicate collectible due can never be minted.
          const tabId = await ensurePartialBillDueRow(reservation._docId, {
              customerName: reservation.customerName || "Guest",
              customerPhone: bdGuestPhone,
              guestName: bdGuestName,
              tableId: reservation.tableId || null,
              role: "OTHER",
              approvedBy: pApprover,
              // NO items — this row is an amount-only receivable. The sale +
              // GST live on the table's own settled invoice (tender BILL DUE);
              // items here would double-count the sale on the NC ledger.
              items: [],
              amountDue: Math.round(payable),
              staff: captainName,
              staffEmployeeId: pEmpId || null,
              kind: "billdue",
              subtotal: 0, serviceCharge: 0, tax: 0,
              totalBill: Math.round(payable),
              amountPaid: 0, balanceDue: Math.round(payable),
              // Deterministic join to the table's printed GST bill (if printed).
              sourceInvoiceNumber: ((reservation.billPrintCount || 0) > 0
                ? ((reservation as { invoiceNumber?: string }).invoiceNumber || null)
                : null),
              token: null,
              nameKey: null,
            } as Parameters<typeof ensurePartialBillDueRow>[1]);
          billDueTabRef.current = tabId;
          await markTablePaid(reservation._docId, {
            // amount = TOTAL bill (wallet + due) — same semantics as every
            // wallet settle; walletPaidAmount isolates the wallet slice.
            amount: finalAmount,
            method: "wallet+billdue",
            captainName,
            walletPaidAmount: walletPaidSoFar,
            // Tender split for reports/GST heal: the non-wallet side is DUE.
            splits: [{ method: "billdue", amount: Math.round(payable) }],
            billDuePartial: true,
            billDueValue: Math.round(payable),
            billDueTabId: tabId,
            billDueEmployeeId: pEmpId || undefined,
            discountPercent: discountPct || undefined,
            discountAmount: discountAmt || undefined,
            serviceChargeAmount: scAmt || undefined,
            serviceChargeApplied: serviceCharge,
            taxAmount: taxAmt || undefined,
          }, reservation.bookingRef);
          // Settle receipt: full invoice with WALLET + BILL DUE tender lines.
          try {
            const printItems = allItems
              .filter((it) => it && (it.qty || 0) > 0)
              .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: it.t, alc: it.alc }));
            if (printItems.length > 0) {
              const floor: TabletFloor = tableFloorForId(reservation.tableId);
              const pBillBase = reservation._docId.slice(-6).toUpperCase();
              const pPrevCount = reservation.billPrintCount || 0;
              const { billNumber: pBillNumber, isDuplicate: pIsDuplicate } =
                await resolveTableInvoiceNumber(
                  reservation._docId, (reservation as any).invoiceNumber,
                  `${pBillBase}-${pPrevCount + 1}`, pPrevCount > 0,
                  { by: captainName, total: finalAmount, discountPct, aggregator: aggName, billNumberBase: pBillBase },
                );
              const pTenders = [
                { method: "WALLET", amount: Math.round(walletPaidSoFar) },
                { method: "BILL DUE", amount: Math.round(payable) },
              ];
              const pSum = pTenders.reduce((s, t) => s + t.amount, 0);
              const pDelta = Math.round(finalAmount) - pSum;
              if (pDelta !== 0) pTenders[pTenders.length - 1].amount += pDelta;
              printBill({
                tableId: reservation.tableId, reservationId: reservation._docId, floorLabel: reservation.floorLabel,
                customerName: reservation.customerName, partySize: (reservation as any).partySize, staff: captainName,
                items: printItems,
                amounts: {
                  subtotal: discBreakdown.subtotal, serviceCharge: scAmt,
                  cgst: discBreakdown.cgst, sgst: discBreakdown.sgst,
                  discount: discountAmt, roundOff: 0, total: finalAmount,
                  discountPct,
                },
                paymentMethod: "WALLET + BILL DUE",
                tenders: pTenders,
                approvedBy: pApprover,
                notes: pNote,
                billNumber: pBillNumber, isDuplicate: pIsDuplicate, tabletFloor: floor,
                reprintReason: pIsDuplicate ? "settle receipt printed again (system)" : undefined,
              }).catch((e) => console.warn("[partial billdue settle print] failed", e));
              // 🆕 2026-12-08 — WhatsApp the guest the bill + remaining due.
              void sendBillDueNotice({
                tabId, phone: bdGuestPhone, guestName: bdGuestName,
                place: `Table ${reservation.tableId}`, billNo: pBillNumber || null,
                items: printItems.map((it) => ({ n: it.n, qty: it.qty, p: it.p })),
                subtotal: discBreakdown.subtotal, serviceCharge: scAmt,
                gst: discBreakdown.cgst + discBreakdown.sgst, total: finalAmount,
                amountDue: Math.round(payable), staff: captainName,
              });
            }
          } catch { /* best-effort — settlement is already saved */ }
          clearSettleRequest(reservation._docId);
          onClose();
        } catch (e: any) { setError(e.message || String(e)); }
        setSaving(false);
        return;
      }
      const empId = currentStaff?.id || "";
      if (!billDueApproved) {
        // Capture the comments + who approved BEFORE the manager gate so both
        // appear in the approval prompt AND land on the tab + printed bill.
        const noteInput = await centeredTextPrompt(
          "BILL DUE NOTES",
          "BILL DUE — comments (who it's for / why). Optional:",
          { brutalist: true, defaultValue: billDueNoteRef.current || "" },
        );
        billDueNoteRef.current = (noteInput || "").trim();
        const approverInput = await centeredTextPrompt(
          "APPROVED BY",
          "BILL DUE — approved by (manager name):",
          { brutalist: true, defaultValue: billDueApproverRef.current || "" },
        );
        billDueApproverRef.current = (approverInput || "").trim();
        const ok = await requireManagerApproval(
          `BILL DUE — move the WHOLE ₹${finalAmount} bill to a staff running tab.\n` +
          `Logged under: ${captainName}${empId ? ` (${empId})` : ""}\n` +
          (billDueApproverRef.current ? `Approved by: ${billDueApproverRef.current}\n` : "") +
          (billDueNoteRef.current ? `Notes: ${billDueNoteRef.current}\n` : "") +
          `Settled later via SALARY deduction.\n\n` +
          `Manager OTP/PIN required for a staff BILL DUE.`,
          { by: captainName, tableId: reservation.tableId, amount: finalAmount },
        );
        if (!ok) { setError("Manager approval required for a BILL DUE."); return; }
        setBillDueApproved(true);
      }
      // Resolved once — reused for the tab write AND the printed bill below.
      const billDueApprover = billDueApproverRef.current || "Manager (OTP/PIN)";
      const billDueNote = billDueNoteRef.current;
      setSaving(true);
      try {
        // Move the table's consumption onto a NC billdue tab (full SC+GST, cross-
        // day, salary-payable). MONEY-SAFETY: only create the tab ONCE — if a prior
        // attempt already created it (markTablePaid then failed), reuse that id so a
        // retry never mints a DUPLICATE tab. computeChargeBill inside upsert adds
        // SC+GST. No existingOpenId → per-settle tab; no extra reads/subscriptions.
        let tabId = billDueTabRef.current;
        if (!tabId) {
          const billDueItems = allItems
            .filter((it) => it && (it.qty || 0) > 0)
            .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: (it.t === "food" ? "food" : "drink") as "food" | "drink" }));
          const tab = await upsertOpenBillDueRound(
            {
              name: captainName, phone: bdGuestPhone, role: "OTHER",
              approvedBy: billDueApprover, staff: captainName, employeeId: empId,
              guestName: bdGuestName, tableId: reservation.tableId || undefined,
            },
            billDueItems,
            `Staff friends & family · ${captainName}${empId ? ` (${empId})` : ""} · Table ${reservation.tableId}` +
              (billDueNote ? ` · ${billDueNote}` : ""),
            undefined,
            undefined,
            // 🆕 2026-08-07 — copy the table's printed GST bill number onto the
            // tab so the Boss settle panel shows the same serial as the GST
            // report. Only when print evidence exists (never a stale number).
            ((reservation.billPrintCount || 0) > 0
              ? ((reservation as { invoiceNumber?: string }).invoiceNumber || null)
              : null),
          );
          tabId = tab.id;
          billDueTabRef.current = tabId;
        }
        // Settle the table as moved-to-bill-due: nothing collected now (amount 0),
        // owed value + tab link + employee id stamped; venue-sales EXCLUDES it from
        // Net/Gross (the NC billdue tab accrues the sale on its round night).
        await markTablePaid(reservation._docId, {
          amount: 0,
          method: "billdue",
          captainName,
          billDue: true,
          billDueValue: finalAmount,
          billDueTabId: tabId,
          billDueEmployeeId: empId,
          serviceChargeAmount: scAmt || undefined,
          serviceChargeApplied: serviceCharge,
          taxAmount: taxAmt || undefined,
        }, reservation.bookingRef);
        // Best-effort BILL DUE chit so the captain keeps a paper record. Fire-and-
        // forget — the tab is already saved, a printer failure must not block.
        try {
          const printItems = allItems
            .filter((it) => it && (it.qty || 0) > 0)
            .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: it.t, alc: it.alc }));
          if (printItems.length > 0) {
            const floor: TabletFloor = tableFloorForId(reservation.tableId);
            const sBillBase = reservation._docId.slice(-6).toUpperCase();
            const sPrevCount = reservation.billPrintCount || 0;
            const { billNumber: sBillNumber, isDuplicate: sIsDuplicate } =
              await resolveTableInvoiceNumber(
                reservation._docId, (reservation as any).invoiceNumber,
                `${sBillBase}-${sPrevCount + 1}`, sPrevCount > 0,
                { by: captainName, total: finalAmount, discountPct, aggregator: aggName, billNumberBase: sBillBase },
              );
            printBill({
              tableId: reservation.tableId, reservationId: reservation._docId, floorLabel: reservation.floorLabel,
              customerName: reservation.customerName, partySize: (reservation as any).partySize, staff: captainName,
              items: printItems,
              amounts: {
                subtotal: discBreakdown.subtotal, serviceCharge: scAmt,
                cgst: discBreakdown.cgst, sgst: discBreakdown.sgst,
                discount: discountAmt, roundOff: 0, total: finalAmount,
                discountPct,
              },
              paymentMethod: "BILL DUE",
              approvedBy: billDueApprover,
              notes: billDueNote,
              billNumber: sBillNumber, isDuplicate: sIsDuplicate, tabletFloor: floor,
              reprintReason: sIsDuplicate ? "auto chit at settle (system)" : undefined,
            }).catch((e) => console.warn("[billdue settle print] failed", e));
            // 🆕 2026-12-08 — WhatsApp the guest the itemised BILL DUE.
            void sendBillDueNotice({
              tabId, phone: bdGuestPhone, guestName: bdGuestName,
              place: `Table ${reservation.tableId}`, billNo: sBillNumber || null,
              items: printItems.map((it) => ({ n: it.n, qty: it.qty, p: it.p })),
              subtotal: discBreakdown.subtotal, serviceCharge: scAmt,
              gst: discBreakdown.cgst + discBreakdown.sgst, total: finalAmount,
              amountDue: finalAmount, staff: captainName,
            });
          }
        } catch { /* best-effort — bill-due tab already saved */ }
        clearSettleRequest(reservation._docId);
        onClose();
      } catch (e: any) { setError(e.message || String(e)); }
      setSaving(false);
      return;
    }
    if (splitMode) {
      if (splitTotal !== payable) {
        setError(`Split total ₹${splitTotal} must equal remaining ₹${payable} (off by ₹${Math.abs(splitDiff)}).`);
        return;
      }
      const nonZero = [splitCash, splitCard, splitUpi].filter((n) => n > 0).length;
      if (nonZero < 2) { setError("Split needs at least 2 non-zero amounts. Use single payment instead."); return; }
    }
    // 2026-05-15 / 2026-07-01 / 2026-07-02 — wallet + aggregator: ANY table
    // (in-house OR a true aggregator booking) may redeem wallet and settle the
    // balance via the platform — the platform then only covers the remaining
    // `payable` (aggBase), so the wallet is never double-counted (Khushi
    // 2026-07-02: "we can scan wallets even on aggregators").
    // 🔴 2026-06-26 (Khushi) — BLANK aggregator discount guard. If the captain
    // cleared the prefilled platform discount and left the field empty, don't
    // silently settle at full price. Remind them of the platform's preset % and
    // make them type the correct discount (30, 32, or 0) before Confirm Payment.
    // 🆕 2026-08-06 — the guard now watches the AMOUNT box (aggAmtRaw): captains
    // type what the platform pays; a blank box must never settle at full price.
    if (payMethod === "aggregator" && aggAmtRaw.trim() === "") {
      setShowAggDiscWarn(true);
      // Persistent inline backup after the popup is dismissed — stays until the
      // captain types an amount (onChange clears it).
      setError(`⚠ Type the amount ${effAggShort} pays (from the ${effAggShort} screen) — the discount calculates itself. Then Confirm Payment.`);
      return;
    }
    // 🆕 2026-08-06 — COMMIT-TIME TRUTH CHECK: what gets recorded must be the
    // amount the captain typed (±₹1 only when wallet paise make an exact rupee
    // unreachable). Any bigger drift (stale solver state, items changed under an
    // open modal, bad input) blocks the settle instead of writing wrong money.
    if (payMethod === "aggregator") {
      const typedAmt = Math.floor(Number(aggAmtRaw));
      if (!Number.isFinite(typedAmt) || typedAmt < 0) {
        setError(`⚠ The ${effAggShort} amount looks invalid — clear the box and retype it.`);
        return;
      }
      if (Math.abs((aggregatorNetAmount ?? finalAmount) - typedAmt) > 1) {
        setError(`⚠ Amount changed — the bill recalculated to ₹${aggregatorNetAmount ?? finalAmount} but you typed ₹${typedAmt}. Retype the ${effAggShort} amount and Confirm again.`);
        return;
      }
    }
    // 🆕 2026-06-26 (Khushi) — AGGREGATOR discount reminder. When a platform
    // discount is applied (e.g. Swiggy 30%), tapping Confirm Payment first shows
    // a branded "are you sure?" popup so the captain can't settle a discounted
    // aggregator bill by accident. A deliberate Yes proceeds; Cancel aborts with
    // nothing written. (Aggregators skip the Manager-OTP gate by design — this is
    // a confirmation, not an approval.)
    if (payMethod === "aggregator" && (aggEditDiscount || 0) > 0) {
      const proceed = await centeredConfirm(
        `${effAggShort} ${aggDiscDisplay}% discount applied`,
        `The guest paid ${effAggShort} after a ${aggDiscDisplay}% discount.\n` +
          `Discount is applied BEFORE service charge & GST (like in-house bills).\n` +
          `Bill total after discount: ₹${finalAmount} — venue collects ₹${aggregatorNetAmount ?? finalAmount}${walletPaidSoFar > 0 ? ` (+ ₹${Math.round(walletPaidSoFar)} wallet already redeemed)` : ""}.\n\n` +
          `Are you sure you want to settle this bill?`,
        "✓ Yes, Confirm",
        "Cancel",
        true,
      );
      if (!proceed) return;
    }
    // 🆕 2026-06-30 (Khushi) — IN-HOUSE bill settled via an app tender
    // (Zomato/Swiggy/EazyDiner) requires a MANAGER PIN for ALL three platforms.
    // This re-classifies an in-house bill as aggregator-paid (excluded from the
    // in-house Net/Gross), so it must be manager-authorised. Aggregator BOOKINGS
    // skip this — their platform was set at booking time, not chosen at settle.
    if (payMethod === "aggregator" && !isAggregator) {
      const ok = await requireManagerPin(
        `Settle ₹${finalAmount} bill as PAID BY ${effAggShort}\n` +
        `(${aggDiscDisplay}% discount — venue collects ₹${aggregatorNetAmount ?? finalAmount} net)\n\n` +
        `Manager PIN required to record an in-house bill as ${effAggShort}-paid.`
      );
      if (!ok) { setError(`Manager PIN required to settle via ${effAggShort}.`); return; }
    }
    // D1/D2 — Manager-PIN gates for high manual discount and SC waiver. We
    // collect over-threshold actions into overrideEntries so they get logged
    // atomically with the payment in markTablePaid (audit-page surfaces them).
    const overrides: Array<{
      kind: "high-discount" | "sc-waiver";
      valueBefore: number; valueAfter: number; tabTotal: number; reason: string;
    }> = [];
    // D1 — gate the EFFECTIVE discount (discountPct) regardless of payment
    // path. Earlier version only gated `manualDiscount` on Cash/Card/UPI which
    // let a captain bypass via the aggregator path with a custom discount set
    // pre-bill on the table card. We now gate the live `discountPct`. The
    // setReservationAggregator panel (handleAggChange) also gates pre-bill so
    // a manager PIN approval there flows through here without re-prompting
    // (the panel writes the override log; we only re-prompt if the captain
    // somehow lands here with discountPct above threshold and NO panel
    // approval — defense in depth).
    // 🔴 2026-05-26 (Khushi) — AUTHORITATIVE non-zero discount gate at commit
    // time (defense-in-depth — the onBlur PIN gate is a UX pre-check only).
    // Skip when: aggregator-published discount EXACTLY matches OR the captain
    // already cleared the PIN gate for THIS specific pct in the input field
    // (tracked via discountApprovedPct, invalidated on any keystroke).
    if (discountPct > 0 && payMethod !== "aggregator") {
      const aggRateMatchAtCommit =
        aggName !== "inhouse" && Number(discountPct) === Number(aggDiscount);
      const alreadyApprovedHere = discountApprovedPct === discountPct;
      if (!aggRateMatchAtCommit && !alreadyApprovedHere) {
        const ok = await requireManagerApproval(
          `Confirm ${discountPct}% discount on ₹${tabTotal} tab\n` +
          `(value: ₹${discountAmt})\n\n` +
          `Any non-zero discount needs a Manager OTP/PIN before billing.`,
          { by: captainName, tableId: reservation.tableId, discountPct, amount: tabTotal },
        );
        if (!ok) { setError("Manager approval required for this discount."); return; }
        setDiscountApprovedPct(discountPct);
        overrides.push({
          kind: "high-discount", valueBefore: 0, valueAfter: discountPct,
          tabTotal, reason: "any-discount commit-time gate",
        });
      }
    }
    if (discountPct > HIGH_DISCOUNT_PIN_THRESHOLD) {
      // Skip the prompt if this discount was already approved at the table-
      // card panel (override log entry exists for current pct). This avoids
      // double-prompting the captain. Conservative match: if any prior
      // override entry for this table has valueAfter == discountPct, trust it.
      const priorApprovals = Array.isArray(reservation.discountOverrideLog)
        ? reservation.discountOverrideLog : [];
      const alreadyApproved = priorApprovals.some(
        (o) => Number(o.valueAfter) === Number(discountPct)
      );
      // ALSO skip when payMethod = aggregator AND the discount EXACTLY
      // matches the aggregator's published rate (e.g. Zomato's standard
      // 30%). The customer paid that rate to Zomato — captain isn't deciding
      // anything. ANY deviation (e.g. 30% → 35%) keeps the popup so a
      // captain can't quietly inflate the discount under aggregator cover.
      // `aggDiscount` is sourced from the aggregator config above (line ~620).
      const aggregatorRateMatch =
        payMethod === "aggregator" &&
        aggName !== "inhouse" &&
        Number(discountPct) === Number(aggDiscount);
      if (!alreadyApproved && !aggregatorRateMatch) {
        const ok = await requireManagerPin(
          `High effective discount: ${discountPct}% on ₹${tabTotal} tab\n` +
          `(threshold ${HIGH_DISCOUNT_PIN_THRESHOLD}%, payment via ${payMethod === "aggregator" ? effAggName : payMethod})\n` +
          `Discount value: ₹${discountAmt}`
        );
        if (!ok) { setError("Manager PIN required for this discount."); return; }
        const reason = (await centeredTextPrompt("DISCOUNT REASON", `Reason for ${discountPct}% discount:`, { brutalist: true })) || "";
        overrides.push({
          kind: "high-discount", valueBefore: 0, valueAfter: discountPct,
          tabTotal, reason: reason.trim() || "(no reason given)",
        });
      }
    }
    // D2 — Service Charge waiver on a sizeable tab needs Manager PIN.
    // 🆕 2026-07-22 (owner: SC audit) — BELOW the floor the settle still logs an
    // sc-waiver row (the Manager PIN was already taken at the toggle itself),
    // so the Boss "Service Charges" tab shows EVERY waived bill, not just big ones.
    if (!serviceCharge) {
      const expectedSc = Math.round((tabTotal - discountAmt) * SERVICE_CHARGE_RATE);
      if (tabTotal >= SC_WAIVER_PIN_FLOOR) {
        // Skip the second PIN if it was already verified at the toggle itself
        // (scPinApproved) — only the reason is still captured on big tabs.
        if (!scPinApproved) {
          const ok = await requireManagerPin(
            `Service Charge WAIVED on ₹${tabTotal} tab\n` +
            `(floor ₹${SC_WAIVER_PIN_FLOOR})\n` +
            `SC value waived: ₹${expectedSc}`
          );
          if (!ok) { setError("Manager PIN required to waive Service Charge."); return; }
        }
        const reason = (await centeredTextPrompt("SC WAIVER REASON", "Reason for waiving Service Charge:", { brutalist: true })) || "";
        overrides.push({
          kind: "sc-waiver", valueBefore: expectedSc, valueAfter: 0,
          tabTotal, reason: reason.trim() || "(no reason given)",
        });
      } else {
        overrides.push({
          kind: "sc-waiver", valueBefore: expectedSc, valueAfter: 0,
          tabTotal, reason: "(below ₹1500 floor — Manager PIN taken at toggle)",
        });
      }
    }
    // 🆕 2026-07-12 (owner) — D2b: REDUCED (5%) Service Charge on a sizeable tab is a
    // partial waiver → same Manager PIN + audit row as a full waive, so the leakage
    // report shows exactly how much SC was given up and why.
    if (serviceCharge && scRatePct < 10) {
      const fullSc = Math.round((tabTotal - discountAmt) * SERVICE_CHARGE_RATE);
      const reducedSc = Math.round(scAmt);
      if (tabTotal >= SC_WAIVER_PIN_FLOOR) {
        // Same skip: PIN already verified when the 5% pill was tapped.
        if (!scPinApproved) {
          const ok = await requireManagerPin(
            `Service Charge REDUCED to ${scRatePct}% on ₹${tabTotal} tab\n` +
            `(floor ₹${SC_WAIVER_PIN_FLOOR})\n` +
            `SC value given up: ₹${Math.max(0, fullSc - reducedSc)}`
          );
          if (!ok) { setError("Manager PIN required for reduced Service Charge."); return; }
        }
        const reason = (await centeredTextPrompt("SC REASON", `Reason for ${scRatePct}% Service Charge:`, { brutalist: true })) || "";
        overrides.push({
          kind: "sc-waiver", valueBefore: fullSc, valueAfter: reducedSc,
          tabTotal, reason: reason.trim() || "(no reason given)",
        });
      } else {
        // 🆕 2026-07-22 (owner: SC audit) — sub-floor 5% settles are logged too.
        overrides.push({
          kind: "sc-waiver", valueBefore: fullSc, valueAfter: reducedSc,
          tabTotal, reason: `(${scRatePct}% SC below ₹1500 floor — Manager PIN taken at toggle)`,
        });
      }
    }
    // 🆕 2026-07-17 (owner) — WALLET OVERCHARGE GUARD. A wallet redemption
    // locks its amount at scan time; if the bill SHRINKS afterwards (SC
    // waived/reduced, item removed, discount applied), the wallet money taken
    // can exceed the final bill — the ₹347-vs-₹315 Jul-16 case. Block the
    // settle until the captain UNDOes the redemption and re-scans at the
    // correct (smaller) bill. ₹1 tolerance for whole-rupee rounding.
    if (walletPaidSoFar > finalAmount + 1) {
      setError(
        `Wallet charged ₹${Math.round(walletPaidSoFar)} but the bill is only ₹${Math.round(finalAmount)}. ` +
        `The bill changed after the wallet was scanned — UNDO the wallet redemption and re-scan before settling.`
      );
      return;
    }
    setSaving(true);
    try {
      const splits = splitMode && payable > 0
        ? [
            { method: "cash", amount: splitCash },
            { method: "card", amount: splitCard },
            { method: "upi",  amount: splitUpi  },
          ].filter((s) => s.amount > 0)
        : undefined;
      // 2026-05-15 — payable === 0 means wallet covered the whole bill, no
      // cash/card/UPI side. methodLabel reflects what the captain ACTUALLY
      // collected outside the wallet:
      //   wallet only           → "wallet"
      //   wallet + cash         → "wallet+cash"
      //   wallet + split:cash+upi → "wallet+split:cash+upi"
      const cashLabel = payable === 0
        ? ""
        : (splits
            ? `split:${splits.map((s) => s.method).join("+")}`
            : (payMethod === "aggregator" ? effAggName : payMethod));
      const methodLabel = walletPaidSoFar > 0
        ? (cashLabel ? `wallet+${cashLabel}` : "wallet")
        : cashLabel;
      await markTablePaid(reservation._docId, {
        // 🆕 2026-06-26 (Khushi) — aggregator bills now COLLECT the discounted
        // NET (the guest already paid the platform that price). amountPaid = net;
        // the full bill (gross) is kept in aggregatorGrossAmount for reports. Cash/
        // card/UPI/in-house paths are unchanged (collect the full finalAmount).
        amount: payMethod === "aggregator" ? (aggregatorNetAmount ?? finalAmount) : finalAmount,
        method: methodLabel,
        captainName,
        // 2026-05-15 — sum of walletRedemptions[].amount; reports subtract this
        // from `amount` to get true cash/card/UPI collected for EOD reconcile.
        walletPaidAmount: walletPaidSoFar > 0 ? walletPaidSoFar : undefined,
        aggregator: payMethod === "aggregator" ? effAggName : undefined,
        aggregatorDiscount: payMethod === "aggregator" ? aggEditDiscount : undefined,
        // 🆕 2026-06-26 — the FULL printed invoice (gross) before the platform
        // discount. amountPaid is now the NET, so reports read this to show what
        // was BILLED to the guest vs what the venue RECEIVED.
        // 🆕 2026-07-01 — GROSS = the aggregator-covered base: finalAmount normally,
        // or the wallet-reduced `payable` (aggBase) on a mixed settle. Reports read
        // this as billed-vs-net, so gross−net stays the real platform commission and
        // the wallet portion (already counted at load) is not double-counted here.
        aggregatorGrossAmount: payMethod === "aggregator" ? aggBase : undefined,
        // 🔴 Net amount the venue receives from the aggregator after their
        // platform discount is settled. Reports show this side-by-side with
        // the gross so admin can reconcile what was billed vs what was paid.
        aggregatorNetAmount,
        // 🆕 2026-07-15 — aggregator settles now stamp the PRE-TAX platform
        // discount (effDiscountPct) so reports show it like an in-house discount.
        discountPercent: effDiscountPct || undefined,
        discountAmount: discountAmt || undefined,
        serviceChargeAmount: scAmt || undefined,
        serviceChargeApplied: serviceCharge,
        taxAmount: taxAmt || undefined,
        overrideEntries: overrides.length > 0 ? overrides : undefined,
        splits,
      }, reservation.bookingRef);
      // 🆕 2026-06-12 v3.268 (Khushi) — SETTLE BILL now also prints the FINAL
      // settled bill (carrying the captain's discount / SC changes), mirroring
      // the dedicated "🖨 Print Bill" button. Best-effort & AFTER the money is
      // saved: a printer failure must NEVER block or reverse a completed
      // settlement. Uses the SAME discount-aware breakdown shown on this modal
      // (discBreakdown) so the paper === what the captain just settled.
      try {
        const printItems = allItems
          .filter((it) => it && (it.qty || 0) > 0)
          .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: it.t, alc: it.alc }));
        if (printItems.length > 0) {
          const floor: TabletFloor = tableFloorForId(reservation.tableId);
          // ⚡ 2026-06-25 — print the settled bill INSTANTLY. recordBillPrint is a
          // Firestore transaction that stalls on slow venue wifi; the bill number
          // + audit log are bookkeeping (no money), so derive the number from live
          // state and persist the record in the background (settlement is already
          // saved above). Fail-open: a failed bg write loses one audit row.
          const sBillBase = reservation._docId.slice(-6).toUpperCase();
          const sPrevCount = reservation.billPrintCount || 0;
          // 🆕 2026-06-28 — sequential GST invoice number (assign-once/reuse);
          // DUPLICATE flag is the authoritative txn result, fail-open to local.
          // 🆕 2026-07-17 — printKind "settle": the FIRST settle receipt is the
          // final tax-invoice copy, NOT a duplicate (preview → pay → receipt is
          // the normal flow). Only a SECOND settle print flags DUPLICATE.
          const { billNumber: sBillNumber, isDuplicate: sIsDuplicate, revised: sRevised } =
            await resolveTableInvoiceNumber(
              reservation._docId, (reservation as any).invoiceNumber,
              `${sBillBase}-${sPrevCount + 1}`, sPrevCount > 0,
              { by: captainName, total: finalAmount, discountPct, aggregator: effAggName, billNumberBase: sBillBase, printKind: "settle" },
              { billStale: !!(reservation as any).billStale, settleReceiptPrinted: !!(reservation as any).settleReceiptPrinted },
            );
          // 🆕 2026-07-01 (Khushi) — the SETTLE receipt must ALWAYS print the discount
          // the captain applied at settle, with its % AND value, for BOTH in-house and
          // aggregator. In-house already flows (discBreakdown/discountAmt off the
          // subtotal; total already net). For AGGREGATOR the printed bill otherwise
          // showed the FULL invoice because discountPct is forced to 0 (line ~1571):
          // here we print the platform % + value (gross − net; the platform discount is
          // taken off the WHOLE bill) and the NET as the printed TOTAL — matching what
          // the venue actually collected (amountPaid). Only the SETTLE receipt changes;
          // the standalone "PRINT BILL" preview is untouched (still a full invoice).
          const isAggPay = payMethod === "aggregator";
          // 🆕 2026-07-15 — pre-tax aggregator discount: finalAmount is ALREADY the
          // discounted grand total (discount inside discBreakdown), so the settle
          // receipt prints exactly like an in-house discounted bill for both paths.
          const settleDiscPct = isAggPay ? (aggEditDiscount || 0) : discountPct;
          // 🆕 2026-07-01 — on a MIXED wallet+aggregator settle the paper TOTAL =
          // what the venue actually realised = wallet redeemed + aggregator net.
          // (No wallet → just the net; in-house → finalAmount, wallet already
          // included in it.) The platform discount is off the covered base (aggBase),
          // so gross-components − discount = total and the tender lines reconcile.
          // 🆕 2026-07-15 — pre-tax model: the printed TOTAL is finalAmount for BOTH
          // paths (aggregator finalAmount already carries the platform discount;
          // wallet redemption is inside it too). The discount value printed is the
          // pre-tax ₹ off the subtotal (discountAmt from the breakdown).
          const settleTotal = finalAmount;
          const settleDiscVal = discountAmt;
          // 🆕 2026-07-01 (Khushi) — per-tender "Paid by CASH/CARD/UPI" breakdown at the
          // bill bottom. Mirrors methodLabel: wallet redemption (if any) + the cash side
          // (split parts / single method / aggregator platform net). Sums to the printed
          // TOTAL. Omitted when empty → the chit falls back to the single "Paid via" line.
          const printTenders: Array<{ method: string; amount: number }> = [];
          if (walletPaidSoFar > 0) printTenders.push({ method: "WALLET", amount: Math.round(walletPaidSoFar) });
          if (payable > 0) {
            if (splits) {
              for (const s of splits) printTenders.push({ method: s.method.toUpperCase(), amount: Math.round(s.amount) });
            } else if (isAggPay) {
              // 2026-07-15 — net = payable (discount already pre-tax inside the bill)
              printTenders.push({ method: effAggName.toUpperCase(), amount: Math.round(aggregatorNetAmount ?? payable) });
            } else {
              printTenders.push({ method: payMethod.toUpperCase(), amount: Math.round(payable) });
            }
          }
          // Rounding insurance — make the tender lines sum EXACTLY to the printed
          // TOTAL (wallet paise can otherwise drift one line by ≤₹1). Absorb any
          // residual on the LAST tender; delta is ≤₹1 so this never invents/hides money.
          if (printTenders.length > 0) {
            const tSum = printTenders.reduce((s, t) => s + t.amount, 0);
            const delta = Math.round(settleTotal) - tSum;
            if (delta !== 0) printTenders[printTenders.length - 1].amount += delta;
          }
          // ⚡ 2026-06-25 — FIRE-AND-FORGET (see confirmAndPrint note). Don't block
          // settlement-complete on the print job's SERVER ack; the job is queued
          // durably the instant we call printBill. Settlement money is already saved.
          printBill({
            tableId: reservation.tableId, reservationId: reservation._docId, floorLabel: reservation.floorLabel,
            customerName: reservation.customerName, partySize: (reservation as any).partySize, staff: captainName,
            items: printItems,
            amounts: {
              subtotal: discBreakdown.subtotal, serviceCharge: scAmt,
              cgst: discBreakdown.cgst, sgst: discBreakdown.sgst,
              discount: settleDiscVal, roundOff: 0, total: settleTotal,
              discountPct: settleDiscPct,
            },
            paymentMethod: methodLabel,
            tenders: printTenders.length > 0 ? printTenders : undefined,
            billNumber: sBillNumber, isDuplicate: sIsDuplicate, revised: sRevised, tabletFloor: floor,
            reprintReason: sIsDuplicate ? "settle receipt printed again (system)" : undefined,
          }).catch((e) => console.warn("[settle auto-print] bill print failed", e));
        }
      } catch { /* best-effort — settlement is already saved, printer is secondary */ }
      // 🆕 2026-06-25 (Khushi) — bill is settled, so drop any pending
      // "NOTIFY SUPERVISOR" flag (fire-and-forget, fail-open) so the SETTLE BILL
      // tab stops blinking for this table.
      clearSettleRequest(reservation._docId);
      onClose();
    } catch (e: any) { setError(e.message); }
    setSaving(false);
  };

  const methods = payMethod === "aggregator"
    ? [{ key: "aggregator", label: `💼 Paid by ${effAggShort}` }]
    : [{ key: "cash", label: "💵 Cash" }, { key: "card", label: "💳 Card" }, { key: "upi", label: "📱 UPI" }];

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 20, padding: 24, width: "100%", maxWidth: 520, maxHeight: "90vh", overflowY: "auto" }}>
        {/* 🆕 2026-06-25 (Khushi) — Gumroad header: ← BACK + title, 2px frame. */}
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 18, paddingBottom: 14, borderBottom: "2px solid #000" }}>
          <button onClick={onClose}
            style={{ flexShrink: 0, padding: "8px 14px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900, cursor: "pointer", letterSpacing: 0.4 }}>
            ← BACK
          </button>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 22, fontWeight: 900, color: "#000", lineHeight: 1.1 }}>💸 Settle Bill</div>
            <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {reservation.tableId} · {reservation.customerName}
            </div>
          </div>
        </div>

        {/* ── 2026-05-20 — COVER+TABLE LINKED WALLET BANNER (Khushi spec) ──
            Surfaces the door-linked wallet at the TOP of Mark Paid so the
            captain can't miss it. Live balance · auto-hides once redeemed. */}
        {showOneTap && !linkedAlreadyRedeemed && linkedBal > 0 && (
          <div style={{ marginBottom: 16, padding: "10px 12px", borderRadius: 10,
            background: "linear-gradient(135deg,#E6F5F2,#E6F5F2)",
            border: "1px solid #23A094",
            display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 900, color: "#23A094", letterSpacing: 0.5, marginBottom: 2 }}>
                💰 WALLET LINKED AT DOOR
              </div>
              <div style={{ fontSize: 12, color: "#6B6B6B", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {(linkedCover?.name || reservation.customerName || "—")} · {reservation.linkedCoverRef || ""}
              </div>
            </div>
            <div style={{ fontSize: 21, fontWeight: 900, color: "#23A094", whiteSpace: "nowrap" }}>
              {formatINR(linkedBal)}
            </div>
          </div>
        )}

        <div style={{ background: "#FBF3D6", border: "1px solid #FBF3D6", borderRadius: 12, padding: 14, marginBottom: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16, marginBottom: 6 }}>
            <span style={{ color: "#6B6B6B" }}>Tab Total</span>
            <span style={{ fontWeight: 800, color: "#000" }}>{formatINR(tabTotal)}</span>
          </div>
          {/* 🆕 2026-07-15 — effDiscountPct so the AGGREGATOR pre-tax discount line
              shows on the sheet exactly like an in-house discount. */}
          {effDiscountPct > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16, marginBottom: 6 }}>
              <span style={{ color: "#FF5733" }}>Discount ({effDiscountPct}%)</span>
              <span style={{ fontWeight: 800, color: "#FF5733" }}>-{formatINR(discountAmt)}</span>
            </div>
          )}
          {/* 🔴 2026-05-12 — Aggregator info-only line. Customer pays the
              full invoice; admin reports record the platform-net separately. */}
          {/* 🆕 2026-06-26 (Khushi) — aggregator: the FULL bill is still PRINTED to
              the guest, but the venue COLLECTS the discounted net. Show both so the
              captain sees what was billed vs what the venue receives. */}
          {payMethod === "aggregator" && (
            <div style={{ marginTop: 4, padding: "6px 8px", borderRadius: 4,
              background: "#FFF0EC", border: "1px solid #FF5733",
              fontSize: 12, color: "#FF5733", lineHeight: 1.5 }}>
              {/* 🆕 2026-07-15 — pre-tax model: the platform % is applied BEFORE
                  SC/GST (like in-house), so the printed bill = the discounted total. */}
              ℹ {formatINR(finalAmount)} is PRINTED to the guest{aggEditDiscount > 0 ? <> (after {effAggShort.toUpperCase()} {aggDiscDisplay}% off, taken before SC &amp; GST)</> : null}.
              {walletPaidSoFar > 0 && <> Wallet redeemed {formatINR(walletPaidSoFar)} — {effAggShort.toUpperCase()} covers the remaining {formatINR(payable)}.</>}
              {aggEditDiscount > 0
                ? <> Venue collects <b>{formatINR(aggregatorNetAmount || 0)}</b>{walletPaidSoFar > 0 ? <> from the platform (+ {formatINR(walletPaidSoFar)} wallet)</> : null}.</>
                : <> No platform discount — venue collects the full {formatINR(payable)}.</>}
            </div>
          )}
          {/* 🆕 2026-07-07 (Khushi) — OWNERS selected: NO Service Charge, NO GST.
              Hide both tax lines and show the ITEMS VALUE as the final figure so
              the sheet matches exactly what moves to the NC OWNERS tab. */}
          {serviceCharge && payMethod !== "owner" && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16, marginBottom: 6 }}>
              <span style={{ color: "#6B6B6B" }}>Service Charge ({scRatePct}%)</span>
              <span style={{ fontWeight: 700, color: "#6B6B6B" }}>+{formatINR(scAmt)}</span>
            </div>
          )}
          {payMethod !== "owner" && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16, marginBottom: 6 }}>
              <span style={{ color: "#6B6B6B" }}>GST (5%)</span>
              <span style={{ fontWeight: 700, color: "#6B6B6B" }}>+{formatINR(taxAmt)}</span>
            </div>
          )}
          {payMethod === "owner" && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 6 }}>
              <span style={{ fontWeight: 800, color: "#7C3AED" }}>👑 OWNERS — no Service Charge, no GST</span>
            </div>
          )}
          <div style={{ borderTop: "1px solid #000", paddingTop: 8, display: "flex", justifyContent: "space-between", fontSize: 19 }}>
            <span style={{ fontWeight: 900, color: "#000" }}>{payMethod === "owner" ? "Items Value (to Owners tab)" : "Final Amount"}</span>
            <span style={{ fontWeight: 900, color: "#000" }}>{formatINR(payMethod === "owner" ? Math.round(discBreakdown.subtotal) : finalAmount)}</span>
          </div>
          {/* 🆕 2026-07-25 (owner) — PRE-PAYMENT customer view bill: prints the
              bill EXACTLY as it will settle (discount + payable) BEFORE payment.
              Paper only — no invoice serial, stamped NOT A TAX INVOICE, excluded
              from GST/Sales, logged to posKOTs (Audit shows a PRE-PAYMENT badge).
              Same zero-tolerance rule: an in-house discount needs Manager PIN
              BEFORE this paper leaves the printer. */}
          {payMethod !== "owner" && payMethod !== "nccomp" && payMethod !== "billdue" && (
            <button disabled={prePayBusy || splitBillBusy} onClick={handlePrePaymentPrint}
              style={{ width: "100%", marginTop: 10, padding: 11, borderRadius: 10, fontSize: 14, fontWeight: 900, cursor: "pointer",
                background: "#fff", border: "2px dashed #000", color: "#000", letterSpacing: 0.3, opacity: (prePayBusy || splitBillBusy) ? 0.6 : 1 }}>
              {prePayBusy ? "PRINTING…" : "🖨 PRINT PRE-PAYMENT BILL (customer view)"}
            </button>
          )}
          {/* 🆕 2026-08-01 (owner) — SPLIT BILL: two customer-view papers
              (FOOD + DRINKS), each with its own SC/GST from the same engine.
              Paper only — the official invoice stays ONE bill at settle;
              guest pays the combined total at once. */}
          {payMethod !== "owner" && payMethod !== "nccomp" && payMethod !== "billdue" && (
            <button disabled={splitBillBusy || prePayBusy} onClick={handleSplitBillPrint}
              style={{ width: "100%", marginTop: 8, padding: 11, borderRadius: 10, fontSize: 14, fontWeight: 900, cursor: "pointer",
                background: "#FBF3D6", border: "2px dashed #000", color: "#000", letterSpacing: 0.3, opacity: (splitBillBusy || prePayBusy) ? 0.6 : 1 }}>
              {splitBillBusy ? "PRINTING…" : "🧾 SPLIT BILL — FOOD + DRINKS (2 papers)"}
            </button>
          )}
        </div>

        {/* ── 2026-05-15 — Khushi: Captain × Cover wallet redemption ── */}
        <div style={{ marginBottom: 16, padding: 12, borderRadius: 12,
          background: walletPaidSoFar > 0 ? "#E6F5F2" : "#FBF3D6",
          border: `1px solid ${walletPaidSoFar > 0 ? "#23A094" : "#000"}` }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: walletRedemptions.length > 0 ? 10 : 0 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: walletPaidSoFar > 0 ? "#23A094" : "#000", letterSpacing: 0.5 }}>
              🎫 CUSTOMER WALLET
            </span>
            {walletPaidSoFar > 0 && (
              <span style={{ fontSize: 13, fontWeight: 800, color: "#23A094" }}>
                {formatINR(walletPaidSoFar)} REDEEMED
              </span>
            )}
          </div>

          {walletRedemptions.map((w) => (
            <div key={w.txId} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 8px", marginBottom: 4, borderRadius: 6, background: "#F4F4F0", border: "1px solid #000" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: "#000", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {w.walletName || "—"} <span style={{ color: "#6B6B6B", fontWeight: 500 }}>· {w.walletPhone || "—"}</span>
                </div>
                <div style={{ fontSize: 11, color: "#6B6B6B", fontFamily: "monospace" }}>{w.walletRef}</div>
              </div>
              <div style={{ fontSize: 16, fontWeight: 900, color: "#23A094" }}>−{formatINR(w.amount)}</div>
            </div>
          ))}

          {walletErr && (
            <div style={{ marginTop: 6, padding: 6, borderRadius: 4, background: "#FFF0EC", color: "#FF5733", fontSize: 12, fontWeight: 600 }}>⚠ {walletErr}</div>
          )}

          {/* 🆕 2026-07-17 (owner) — live overcharge warning: the bill shrank
              BELOW the wallet money already taken (SC waived / item removed /
              discount added after the scan). Settle is blocked by the commit
              guard; this banner tells the captain WHY before they hit confirm. */}
          {walletPaidSoFar > finalAmount + 1 && (
            <div style={{ marginTop: 8, padding: "10px 12px", borderRadius: 8, background: "#FFF0EC", border: "2px solid #FF5733", fontSize: 13, fontWeight: 700, color: "#FF5733" }}>
              ⚠ WALLET OVERCHARGED — wallet took {formatINR(walletPaidSoFar)} but the bill is now {formatINR(finalAmount)}.
              UNDO the wallet redemption and re-scan at the new bill amount before settling.
            </div>
          )}

          {walletPaidSoFar > 0 && (
            payable === 0 ? (
              <div style={{ marginTop: 8, padding: "10px 12px", borderRadius: 8, background: "#E6F5F2", border: "1px solid #23A094", display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 16 }}>
                <span style={{ color: "#6B6B6B", fontWeight: 700 }}>Remaining</span>
                <span style={{ fontWeight: 900, color: "#23A094" }}>✅ FULLY PAID BY WALLET</span>
              </div>
            ) : (
              // 🔴 2026-05-15 (Khushi spec) — when wallet only PARTIALLY covers
              // the bill, the captain MUST physically collect ₹{payable} from
              // the customer in cash/card/UPI. Make this number unmissable so
              // bartenders/captains in a noisy floor don't accidentally close
              // a bill thinking the wallet covered everything.
              <div style={{ marginTop: 10, padding: "14px 16px", borderRadius: 10,
                background: "linear-gradient(135deg,#FBF3D6,#FFF0EC)",
                border: "2px solid #000",
                boxShadow: "none" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ fontSize: 13, fontWeight: 800, color: "#000", letterSpacing: 0.6 }}>STILL TO COLLECT</span>
                    <span style={{ fontSize: 12, color: "#6B6B6B", fontWeight: 600 }}>from customer · cash / card / UPI</span>
                  </div>
                  <span style={{ fontSize: 32, fontWeight: 900, color: "#000", lineHeight: 1, letterSpacing: -0.5 }}>
                    {formatINR(payable)}
                  </span>
                </div>
              </div>
            )
          )}

          {/* ── 2026-05-20 — COVER+TABLE LINKED WALLET 1-TAP REDEEM (Khushi spec) ──
              Door girl already linked a wallet to this table. Show a BIG green
              1-tap button that calls redeemFromWalletAtTable directly with the
              known linkedCoverDocId — no QR scan, no phone lookup. The scanner
              button still appears below as a fallback (guest #2's wallet, or if
              the linked wallet is empty / already redeemed). */}
          {showOneTap && payable > 0 && !linkedAlreadyRedeemed && linkedBal > 0 && (
            <button onClick={oneTapRedeem} disabled={oneTapDisabled}
              style={{ marginTop: walletRedemptions.length > 0 ? 10 : 0, width: "100%", padding: 14, borderRadius: 10,
                background: oneTapDisabled
                  ? "#E6F5F2"
                  : "#23A094",
                border: "1px solid #000", color: oneTapDisabled ? "#000" : "#fff",
                fontSize: 17, fontWeight: 900, cursor: oneTapDisabled ? "not-allowed" : "pointer",
                boxShadow: "none",
                fontFamily: "'Manrope','Space Grotesk',sans-serif", letterSpacing: 0.3 }}>
              {oneTapBusy
                ? "Redeeming…"
                : `💰 USE LINKED WALLET · ${formatINR(oneTapAmount)} (1 TAP)`}
              <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.85, marginTop: 3, letterSpacing: 0.5 }}>
                {(linkedCover?.name || reservation.customerName || "—").toUpperCase()} · BAL {formatINR(linkedBal)}
              </div>
            </button>
          )}
          {showOneTap && linkedAlreadyRedeemed && (
            <div style={{ marginTop: walletRedemptions.length > 0 ? 10 : 0, padding: "8px 10px", borderRadius: 8,
              background: "#E6F5F2", border: "1px dashed #23A094",
              fontSize: 12, color: "#6B6B6B", textAlign: "center", fontWeight: 600 }}>
              ✓ LINKED WALLET ALREADY APPLIED TO THIS BILL
            </div>
          )}
          {showOneTap && linkedBal <= 0 && !linkedAlreadyRedeemed && (
            <div style={{ marginTop: walletRedemptions.length > 0 ? 10 : 0, padding: "8px 10px", borderRadius: 8,
              background: "#fff", border: "1px dashed #000",
              fontSize: 12, color: "#000", textAlign: "center", fontWeight: 600 }}>
              💰 LINKED WALLET FULLY SPENT (likely at GF BAR) — use scanner below for any other wallet
            </div>
          )}

          {payable > 0 && walletAllowed && (
            <button onClick={() => { setWalletErr(""); setShowWalletScan(true); }}
              style={{ marginTop: (walletRedemptions.length > 0 || showOneTap) ? 10 : 0, width: "100%", padding: 12, borderRadius: 10,
                background: "linear-gradient(135deg,#FBF3D6,#FFF0EC)",
                border: "1px solid #000", color: "#000", fontSize: 16, fontWeight: 900, cursor: "pointer" }}>
              {walletRedemptions.length === 0 && !showOneTap
                ? `🎫 REDEEM FROM WALLET (${formatINR(payable)})`
                : "🎫 SCAN ANOTHER WALLET"}
            </button>
          )}

        </div>

        {/* 🆕 2026-07-02 (Khushi) — WALLET-SCAN-ONLY notice: this captain can only
            redeem wallets here; every other tender is locked. */}
        {!fullSettle && (
          <div style={{ marginBottom: 16, padding: "10px 12px", borderRadius: 10, background: "#FBF3D6", border: "2px solid #000", fontSize: 12, fontWeight: 800, color: "#000", lineHeight: 1.4 }}>
            🎫 WALLET REDEMPTION ONLY — cash/card/UPI &amp; other modes need an authorized captain.
            {payable > 0 && <span style={{ color: "#6B6B6B", fontWeight: 700 }}> Any balance left → NOTIFY SUPERVISOR below.</span>}
          </div>
        )}

        {/* 🔴 2026-05-26 (Khushi spec) — Service Charge MUST stay ON. To toggle
            OFF, the captain has to enter the Manager PIN via the centered modal
            (no browser popup). Turning back ON is free (1 tap). */}
        {fullSettle && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
          <button onClick={async () => {
            const scNow = Math.round((tabTotal - discountAmt) * (scRatePct / 100));
            if (serviceCharge) {
              const ok = await requireManagerPin(
                `Service Charge is DEFAULT ON.\n\nTurning it OFF removes the ${scRatePct}% staff service charge from this bill.\n\nManager PIN required to disable.`,
              );
              if (!ok) return;
              setScPinApproved(true); // settle-time D2/D2b must not re-prompt
              // 🆕 2026-07-22 (owner) — log the toggle-OFF the moment it happens
              // (Manager PIN already verified above). Fail-open, never blocks.
              void appendScAuditEntry(reservation._docId, {
                by: captainName, kind: "sc-toggle-off",
                valueBefore: scNow, valueAfter: 0, tabTotal,
                reason: `SC toggled OFF at bill screen (was ${scRatePct}%) — Manager PIN verified`,
              });
            } else {
              void appendScAuditEntry(reservation._docId, {
                by: captainName, kind: "sc-toggle-on",
                valueBefore: 0, valueAfter: scNow, tabTotal,
                reason: `SC toggled back ON (${scRatePct}%)`,
              });
            }
            setServiceCharge(!serviceCharge);
          }}
            style={{ width: 40, height: 22, borderRadius: 11, border: "2px solid #000", boxSizing: "border-box", cursor: "pointer", position: "relative",
              background: serviceCharge ? "#23A094" : "#fff", transition: "background .2s" }}>
            <div style={{ width: 16, height: 16, borderRadius: 8, background: "#fff", border: "1.5px solid #000", boxSizing: "border-box", position: "absolute", top: 1,
              left: serviceCharge ? 21 : 3, transition: "left .2s" }} />
          </button>
          <span style={{ fontSize: 14, color: "#6B6B6B" }}>
            Service Charge ({scRatePct}%) {!serviceCharge && <span style={{ color: "#FF5733", fontWeight: 800, fontSize: 11, marginLeft: 6 }}>· WAIVED</span>}
          </span>
          {/* 🆕 2026-07-12 (owner) — 10% / 5% rate pills. Reducing to 5% needs the
              Manager PIN (same policy as a full waive — it cuts staff SC income);
              restoring 10% is free. Pills hidden while SC is waived entirely. */}
          {serviceCharge && (
            <span style={{ display: "inline-flex", gap: 6 }}>
              {([10, 5] as const).map((rate) => (
                <button key={rate}
                  onClick={async () => {
                    if (rate === scRatePct) return;
                    const scBase = Math.max(0, tabTotal - discountAmt);
                    const scBefore = Math.round(scBase * (scRatePct / 100));
                    const scAfter = Math.round(scBase * (rate / 100));
                    if (rate < scRatePct) {
                      const ok = await requireManagerPin(
                        `Reduce Service Charge from ${scRatePct}% to ${rate}%?\n\nGuest demanded a reduced service charge.\n\nManager PIN required to reduce.`,
                      );
                      if (!ok) return;
                      setScPinApproved(true); // settle-time D2/D2b must not re-prompt
                      // 🆕 2026-07-22 (owner) — log the 10%→5% switch the moment
                      // it happens (Manager PIN already verified). Fail-open.
                      void appendScAuditEntry(reservation._docId, {
                        by: captainName, kind: "sc-reduce",
                        valueBefore: scBefore, valueAfter: scAfter, tabTotal,
                        reason: `SC reduced ${scRatePct}% → ${rate}% at bill screen — Manager PIN verified`,
                      });
                    } else {
                      void appendScAuditEntry(reservation._docId, {
                        by: captainName, kind: "sc-restore",
                        valueBefore: scBefore, valueAfter: scAfter, tabTotal,
                        reason: `SC restored ${scRatePct}% → ${rate}%`,
                      });
                    }
                    setScRatePct(rate);
                  }}
                  style={{ padding: "4px 12px", borderRadius: 8, border: "2px solid #000", cursor: "pointer",
                    fontSize: 12, fontWeight: 900, letterSpacing: 0.5,
                    background: scRatePct === rate ? "#23A094" : "#fff",
                    color: scRatePct === rate ? "#fff" : "#000" }}>
                  {rate}%
                </button>
              ))}
            </span>
          )}
        </div>
        )}

        {fullSettle && (isAggregator || payMethod === "aggregator") && (
          <div style={{ marginBottom: 16 }}>
            {isAggregator ? (
              <>
                <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 8 }}>Payment Channel</div>
                <div style={{ display: "flex", gap: 8 }}>
                  {["aggregator", "inhouse"].map((ch) => (
                    <button key={ch} onClick={() => setPayMethod(ch === "inhouse" ? "cash" : "aggregator")}
                      style={{ flex: 1, padding: 10, borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: "pointer", border: "1px solid",
                        background: (ch === "aggregator" ? payMethod === "aggregator" : payMethod !== "aggregator") ? "#FBF3D6" : "#fff",
                        borderColor: (ch === "aggregator" ? payMethod === "aggregator" : payMethod !== "aggregator") ? "#000" : "#6B6B6B",
                        color: (ch === "aggregator" ? payMethod === "aggregator" : payMethod !== "aggregator") ? "#000" : "#6B6B6B" }}>
                      {ch === "aggregator" ? `💼 Paid by ${aggShortName}` : "Pay In-House"}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              // 🆕 2026-06-30 (Khushi) — IN-HOUSE bill paid via an app tender. Show
              // which platform is selected + a BACK button to return to Cash/Card/UPI.
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 15, fontWeight: 800, color: "#000" }}>💼 Paid by {effAggShort}</span>
                <button onClick={() => { setPayMethod("cash"); setTenderAgg(""); setError(""); }}
                  style={{ padding: "6px 12px", borderRadius: 8, fontSize: 13, fontWeight: 800, cursor: "pointer", background: "#fff", border: "1px solid #000", color: "#000" }}>
                  ← Pay at venue
                </button>
              </div>
            )}
            {/* 🆕 2026-08-06 (owner) — AMOUNT-RECEIVED entry replaces the discount-%
                box. The captain copies the payable amount from the platform's own
                screen; the pre-tax discount % is solved from it (aggEditDiscount).
                The guest's printed bill stays at full price; live math shown below. */}
            {payMethod === "aggregator" && (
              <div style={{ marginTop: 12 }}>
                <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 6, fontWeight: 700 }}>
                  Amount {effAggShort} pays (₹) <span style={{ color: "#6B6B6B", fontWeight: 600, fontSize: 11 }}>· type it from the {effAggShort} screen — discount auto-calculates</span>
                </div>
                {/* 🔴 onWheel blur kept from the old % field: a focused number input
                    changes on trackpad scroll — only typing may change money. */}
                <input type="number" value={aggAmtRaw}
                  onWheel={(e) => e.currentTarget.blur()}
                  onChange={(e) => {
                    const raw = e.target.value;
                    // Keep blank ("") distinct from 0 for the blank-guard at Confirm.
                    if (raw.trim() === "") {
                      setAggAmtRaw("");
                      setAggDiscRaw("");
                      setAggEditDiscount(0);
                      if (error) setError("");
                      return;
                    }
                    // Whole rupees only; anything non-finite or negative is
                    // treated as not-entered (blank guard will catch it).
                    const parsed = Number(raw);
                    if (!Number.isFinite(parsed) || parsed < 0) {
                      setAggAmtRaw("");
                      setAggDiscRaw("");
                      setAggEditDiscount(0);
                      return;
                    }
                    let amt = Math.floor(parsed);
                    if (amt > aggInvoiceNet0) {
                      // The platform can never pay MORE than the invoice.
                      amt = aggInvoiceNet0;
                      setAggAmtRaw(String(amt));
                      void centeredAlert(
                        "MORE THAN THE INVOICE",
                        `${effAggShort} can't pay more than the invoice total of ₹${aggInvoiceNet0}.\nCheck the amount on the ${effAggShort} screen.`,
                        "error",
                        true,
                      );
                    } else {
                      setAggAmtRaw(String(amt));
                    }
                    const pct = solveAggPctFromAmount(amt);
                    setAggEditDiscount(pct);
                    setAggDiscRaw(String(pct));
                    if (error) setError("");
                  }}
                  placeholder={`invoice ₹${aggInvoiceNet0} — type what ${effAggShort} pays`} min={0} max={aggInvoiceNet0}
                  style={{ width: "100%", padding: "10px 14px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 17, fontWeight: 800, outline: "none", boxSizing: "border-box", fontFamily: "'Manrope','Space Grotesk',sans-serif" }} />
                {aggAmtRaw.trim() !== "" && (
                  <div style={{ marginTop: 6, fontSize: 12.5, fontWeight: 700, color: "#000", background: "#FBF3D6", border: "2px solid #000", borderRadius: 8, padding: "7px 10px" }}>
                    {effAggShort} pays ₹{Math.max(0, Number(aggAmtRaw) || 0)} of the ₹{aggInvoiceNet0} invoice → {aggDiscDisplay}% discount (₹{discountAmt} off items, before SC &amp; GST)
                  </div>
                )}
                <div style={{ marginTop: 8, padding: "8px 10px", borderRadius: 8, background: "#E6F5F2", border: "2px solid #23A094", display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: "#23A094", letterSpacing: 0.3 }}>VENUE COLLECTS (NET)</span>
                  <span style={{ fontSize: 19, fontWeight: 900, color: "#23A094" }}>{formatINR(aggregatorNetAmount ?? finalAmount)}</span>
                </div>
                <div style={{ marginTop: 4, fontSize: 11, color: "#6B6B6B", fontWeight: 600 }}>
                  Full ₹{formatINR(finalAmount)} is still printed for the guest.
                </div>
              </div>
            )}
          </div>
        )}

        {fullSettle && payMethod !== "aggregator" && payMethod !== "owner" && payMethod !== "billdue" && payable > 0 && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <span style={{ fontSize: 13, color: "#6B6B6B" }}>Payment Method · ₹{payable} owed</span>
              <button onClick={() => { setSplitMode(!splitMode); setError(""); if (!splitMode) { setSplitCash(payable); setSplitCard(0); setSplitUpi(0); } }}
                style={{ padding: "4px 10px", borderRadius: 8, fontSize: 13, fontWeight: 800, cursor: "pointer",
                  background: splitMode ? "#FF5733" : "#fff",
                  border: "1px solid #000",
                  color: splitMode ? "#fff" : "#6B6B6B" }}>
                {splitMode ? "✓ SPLIT MODE ON" : "🔀 SPLIT PAYMENT"}
              </button>
            </div>
            {!splitMode && (
              <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                {methods.map((m) => (
                  <button key={m.key} onClick={() => setPayMethod(m.key)}
                    style={{ flex: 1, padding: 10, borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: "pointer",
                      background: payMethod === m.key ? "#FBF3D6" : "#fff",
                      border: `1px solid ${payMethod === m.key ? "#000" : "#6B6B6B"}`,
                      color: payMethod === m.key ? "#000" : "#6B6B6B" }}>
                    {m.label}
                  </button>
                ))}
              </div>
            )}
            {/* 🆕 2026-06-30 (Khushi) — IN-HOUSE guest paying via a food app.
                Tapping a platform flips to the aggregator settle path (net = gross −
                the platform %), prefills that platform's published discount, and (at
                Confirm) asks for a Manager PIN. Reported as "Paid by <platform>",
                EXCLUDED from in-house Net/Gross. Hidden in split mode. */}
            {!splitMode && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 6, fontWeight: 600 }}>
                  …or guest paid via a food app (manager PIN):
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {INHOUSE_AGG_TENDERS.map((a) => (
                    <button key={a.value} onClick={() => {
                      setTenderAgg(a.value);
                      setPayMethod("aggregator");
                      // 🔴 2026-08-06 — no prefill: discount stays 0 until the
                      // captain types the amount the platform pays.
                      setAggEditDiscount(0);
                      setAggDiscRaw("");
                      setAggAmtRaw("");
                      setDiscountApprovedPct(null);
                      setError("");
                    }}
                      style={{ flex: 1, padding: 10, borderRadius: 10, fontSize: 13, fontWeight: 700, cursor: "pointer",
                        background: "#fff", border: "1px solid #6B6B6B", color: "#000" }}>
                      {a.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {splitMode && (
              <div style={{ marginBottom: 16, padding: 12, borderRadius: 10, background: "#FFF0EC", border: "1px solid #FF5733" }}>
                {([
                  { k: "cash", label: "💵 Cash", val: splitCash, set: setSplitCash },
                  { k: "card", label: "💳 Card", val: splitCard, set: setSplitCard },
                  { k: "upi",  label: "📱 UPI",  val: splitUpi,  set: setSplitUpi  },
                ] as const).map((row) => (
                  <div key={row.k} style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                    <span style={{ width: 70, fontSize: 14, fontWeight: 700, color: "#000" }}>{row.label}</span>
                    <span style={{ fontSize: 17, color: "#6B6B6B" }}>₹</span>
                    <input type="number" value={row.val || ""} onChange={(e) => row.set(Math.max(0, Math.round(Number(e.target.value) || 0)))}
                      placeholder="0" min={0}
                      style={{ flex: 1, padding: "8px 10px", borderRadius: 8, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 17, outline: "none", boxSizing: "border-box" }} />
                  </div>
                ))}
                <div style={{ display: "flex", justifyContent: "space-between", paddingTop: 8, borderTop: "1px solid #FF5733", fontSize: 14 }}>
                  <span style={{ color: "#6B6B6B" }}>Split sum</span>
                  <span style={{ fontWeight: 800, color: splitDiff === 0 ? "#000" : "#FF5733" }}>
                    ₹{splitTotal} / ₹{payable} {splitDiff !== 0 && `(${splitDiff > 0 ? "short" : "over"} ₹${Math.abs(splitDiff)})`}
                  </span>
                </div>
              </div>
            )}
            <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 4 }}>
              Discount % <span style={{ color: "#FF5733", fontWeight: 800, fontSize: 11 }}>· MANAGER PIN REQUIRED</span>
            </div>
            <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 8, lineHeight: 1.4 }}>
              Every discount — even 5% — needs a manager. Aggregator bills (Zomato/EazyDiner) bypass this.
            </div>
            {/* 🔴 2026-05-26 (Khushi spec) — D4 + ZERO TOLERANCE: ANY non-zero
                discount needs Manager PIN now. Old behaviour only gated >25%.
                Aggregator bills bypass (discount is preset by platform). */}
            <input type="number" value={manualDiscount || ""}
              onWheel={(e) => e.currentTarget.blur()}
              onChange={(e) => {
                setManualDiscount(Math.min(CAPTAIN_DISCOUNT_MAX, Math.max(0, Number(e.target.value) || 0)));
                // Any keystroke invalidates a prior PIN approval — confirm()
                // will re-prompt unless the captain re-approves the new value.
                setDiscountApprovedPct(null);
              }}
              onBlur={(e) => {
                // 🔴 BUG FIX 2026-06-25 (Khushi) — DO NOT fire the Manager-OTP/PIN
                // prompt on blur. It used to pop a SEPARATE approval here AND again
                // in confirm(), so after a successful OTP + pay the blur-triggered
                // prompt (rendered at app level) lingered on screen even after the
                // bill was PAID. The ONE authoritative approval now lives in
                // confirm() at commit time. On blur we only NORMALISE the value.
                const raw = Number(e.target.value) || 0;
                const clamped = clampCaptainDiscount(raw);
                setManualDiscount(clamped === null ? 0 : clamped);
                setDiscountApprovedPct(null);
              }}
              placeholder={`max ${CAPTAIN_DISCOUNT_MAX}%`} min={0} max={CAPTAIN_DISCOUNT_MAX}
              style={{ width: "100%", padding: "10px 14px", borderRadius: 10, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 17, outline: "none", marginBottom: 16, boxSizing: "border-box" }} />
          </>
        )}

        {/* 🆕 2026-07-07 (Khushi) — OWNERS: replaces MARK COMPLIMENTARY. Moves the
            ITEMS VALUE (NO GST, NO service charge) onto the NC OWNERS tab. Needs
            the owner's name + who approved + Manager OTP/PIN. Hidden once a
            wallet redemption is on the bill (undo it first). */}
        {fullSettle && walletPaidSoFar === 0 && (
          <div style={{ marginBottom: 16 }}>
            <button onClick={() => {
                if (payMethod === "owner") { setPayMethod(isAggregator ? "aggregator" : ""); setError(""); return; }
                setPayMethod("owner"); setSplitMode(false); setError("");
              }}
              style={{ width: "100%", padding: 12, borderRadius: 12, fontSize: 15, fontWeight: 900, cursor: "pointer",
                background: payMethod === "owner" ? "#FF90E8" : "#fff",
                border: "2px solid #000", color: "#000", letterSpacing: 0.3 }}>
              👑 {payMethod === "owner" ? "OWNERS — SELECTED" : "OWNERS (₹0 · NO GST/SC)"}
            </button>
            {payMethod === "owner" && (
              <div style={{ marginTop: 10, padding: 14, borderRadius: 12, background: "#FFF0FA", border: "2px solid #FF90E8" }}>
                <div style={{ fontSize: 13, fontWeight: 900, color: "#000", marginBottom: 4, letterSpacing: 0.4 }}>
                  OWNERS · ITEMS {formatINR(Math.round(discBreakdown.subtotal))} → NC OWNERS TAB
                </div>
                <div style={{ fontSize: 11, color: "#6B6B6B", fontWeight: 600, marginBottom: 12 }}>
                  Items value only — NO Service Charge, NO GST. Goes to the NC tab → 👑 Owners. Manager OTP/PIN required before confirming.
                </div>
                <div style={{ fontSize: 12, fontWeight: 800, color: "#000", marginBottom: 4 }}>Owner name</div>
                <input value={compReason} onChange={(e) => { setCompReason(e.target.value); setCompApproved(false); }}
                  placeholder="which owner is this for"
                  style={{ width: "100%", padding: "10px 12px", borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 15, outline: "none", boxSizing: "border-box", marginBottom: 12 }} />
                <div style={{ fontSize: 12, fontWeight: 800, color: "#000", marginBottom: 4 }}>Approved by</div>
                <input value={compApprovedBy} onChange={(e) => { setCompApprovedBy(e.target.value); setCompApproved(false); }}
                  placeholder="manager name"
                  style={{ width: "100%", padding: "10px 12px", borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 15, outline: "none", boxSizing: "border-box" }} />
                {compApproved && (
                  <div style={{ marginTop: 12, padding: "6px 10px", borderRadius: 8, background: "#E6F5F2", border: "2px solid #23A094", fontSize: 12, fontWeight: 900, color: "#23A094", textAlign: "center" }}>
                    ✅ MANAGER APPROVED
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 🆕 2026-07-07 (Khushi) — NC COMP (≤₹1000, items value only, NO SC/GST).
            HARD BLOCK over the cap — tapping the button when the items value is
            over ₹1000 shows a clear message and selects NOTHING (no punch at
            all). Same reason/approved-by + Manager OTP/PIN as COMPLIMENTARY. */}
        {fullSettle && walletPaidSoFar === 0 && (() => {
          const ncChk = checkCompCap(
            allItems
              .filter((it) => it && (it.qty || 0) > 0)
              .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: (it.t === "food" ? "food" : "drink") as "food" | "drink" })),
          );
          return (
            <div style={{ marginBottom: 16 }}>
              <button onClick={async () => {
                  if (payMethod === "nccomp") { setPayMethod(isAggregator ? "aggregator" : ""); setError(""); return; }
                  if (!ncChk.ok) {
                    const msg =
                      `NC COMP CANNOT BE LOGGED ABOVE ₹${NC_COMP_CAP.toLocaleString("en-IN")}.\n\n` +
                      `Items value is ₹${ncChk.subtotal.toLocaleString("en-IN")} — ₹${ncChk.over.toLocaleString("en-IN")} OVER the cap.\n` +
                      `NOTHING was punched. Settle the bill normally or use BILL DUE.`;
                    setError(`❌ Over the ₹${NC_COMP_CAP.toLocaleString("en-IN")} NC COMP cap — nothing punched.`);
                    await centeredAlert("⛔ NC COMP BLOCKED", msg, "error", true);
                    return;
                  }
                  setPayMethod("nccomp"); setSplitMode(false); setError("");
                }}
                style={{ width: "100%", padding: 12, borderRadius: 12, fontSize: 15, fontWeight: 900, cursor: "pointer",
                  background: payMethod === "nccomp" ? "#B45309" : "#fff",
                  border: "2px solid #000", color: payMethod === "nccomp" ? "#fff" : "#000", letterSpacing: 0.3,
                  opacity: ncChk.ok ? 1 : 0.55 }}>
                🎟️ {payMethod === "nccomp" ? "NC COMP — SELECTED" : `NC COMP (MAX ₹${NC_COMP_CAP.toLocaleString("en-IN")})`}
              </button>
              {!ncChk.ok && payMethod !== "nccomp" && (
                <div style={{ marginTop: 6, fontSize: 11, fontWeight: 800, color: "#B91C1C" }}>
                  ⛔ Items value ₹{ncChk.subtotal.toLocaleString("en-IN")} is over the ₹{NC_COMP_CAP.toLocaleString("en-IN")} cap — NC COMP blocked.
                </div>
              )}
              {payMethod === "nccomp" && (
                <div style={{ marginTop: 10, padding: 14, borderRadius: 12, background: "#FFF7ED", border: "2px solid #B45309" }}>
                  <div style={{ fontSize: 13, fontWeight: 900, color: "#000", marginBottom: 4, letterSpacing: 0.4 }}>
                    NC COMP · ITEMS ₹{ncChk.subtotal.toLocaleString("en-IN")} → FREE
                  </div>
                  <div style={{ fontSize: 11, color: "#6B6B6B", fontWeight: 600, marginBottom: 12 }}>
                    Items value only — NO Service Charge, NO GST. Cap ₹{NC_COMP_CAP.toLocaleString("en-IN")} per guest per night. Manager OTP/PIN required.
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: "#000", marginBottom: 4 }}>Reason</div>
                  <input value={compReason} onChange={(e) => { setCompReason(e.target.value); setNcCompApproved(false); }}
                    placeholder="e.g. DJ's guests, promoter table"
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 15, outline: "none", boxSizing: "border-box", marginBottom: 12 }} />
                  <div style={{ fontSize: 12, fontWeight: 800, color: "#000", marginBottom: 4 }}>Approved by</div>
                  <input value={compApprovedBy} onChange={(e) => { setCompApprovedBy(e.target.value); setNcCompApproved(false); }}
                    placeholder="manager name"
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 15, outline: "none", boxSizing: "border-box" }} />
                  {ncCompApproved && (
                    <div style={{ marginTop: 12, padding: "6px 10px", borderRadius: 8, background: "#E6F5F2", border: "2px solid #23A094", fontSize: 12, fontWeight: 900, color: "#23A094", textAlign: "center" }}>
                      ✅ MANAGER APPROVED
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* 🆕 2026-07-01 (Khushi) — BILL DUE (staff friends & family). OTP-gated:
            moves the WHOLE bill onto a cross-day running tab under the logged-in
            captain, settled later via SALARY deduction. Hidden once a wallet
            redemption is on the bill (undo it first). */}
        {fullSettle && walletPaidSoFar === 0 && (
          <div style={{ marginBottom: 16 }}>
            <button onClick={() => {
                if (payMethod === "billdue") { setPayMethod(isAggregator ? "aggregator" : ""); setError(""); return; }
                setPayMethod("billdue"); setSplitMode(false); setError("");
              }}
              style={{ width: "100%", padding: 12, borderRadius: 12, fontSize: 15, fontWeight: 900, cursor: "pointer",
                background: payMethod === "billdue" ? "#FFC900" : "#fff",
                border: "2px solid #000", color: "#000", letterSpacing: 0.3 }}>
              🧾 {payMethod === "billdue" ? "BILL DUE — SELECTED" : "BILL DUE (STAFF F&F)"}
            </button>
            {payMethod === "billdue" && (
              <div style={{ marginTop: 10, padding: 14, borderRadius: 12, background: "#FFFBEA", border: "2px solid #FFC900" }}>
                <div style={{ fontSize: 13, fontWeight: 900, color: "#000", marginBottom: 4, letterSpacing: 0.4 }}>
                  STAFF RUNNING TAB · {formatINR(finalAmount)} DUE
                </div>
                <div style={{ fontSize: 12, fontWeight: 800, color: "#000", marginBottom: 4 }}>
                  Logged under: {captainName}{currentStaff?.id ? ` (${currentStaff.id})` : ""}
                </div>
                <div style={{ fontSize: 11, color: "#6B6B6B", fontWeight: 600, marginBottom: billDueApproved ? 12 : 0 }}>
                  Carries to the next day · settled later via SALARY deduction. Manager OTP/PIN required before confirming.
                </div>
                {billDueApproved && (
                  <div style={{ marginTop: 12, padding: "6px 10px", borderRadius: 8, background: "#E6F5F2", border: "2px solid #23A094", fontSize: 12, fontWeight: 900, color: "#23A094", textAlign: "center" }}>
                    ✅ MANAGER APPROVED
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {error && <div style={{ fontSize: 14, color: "#FF5733", marginBottom: 10 }}>{error}</div>}

        {/* 🆕 2026-07-02 (Khushi) — WALLET-SCAN-ONLY: confirm is allowed ONLY when
            the wallet covered the whole bill; any balance → NOTIFY SUPERVISOR
            (same setSettleRequest flag the blocked-captain path uses). */}
        {!fullSettle && payable > 0 ? (
          <button onClick={() => {
              setSettleRequest(reservation._docId, { by: captainName, floor: reservation.floorLabel || reservation.floor || "" });
              onClose();
            }} disabled={saving}
            style={{ width: "100%", padding: 14, borderRadius: 12, background: "#F2C744", border: "2px solid #000", color: "#000", fontSize: 17, fontWeight: 900, cursor: "pointer", marginBottom: 10 }}>
            🔔 Notify Supervisor {walletPaidSoFar > 0 ? `(₹${payable} left)` : "To Settle Bill"}
          </button>
        ) : (
        <button onClick={() => {
            // 🔴 2026-05-15 (Khushi spec) — when wallet only partially covers
            // a bill, force the captain to acknowledge that the leftover
            // ₹{payable} was physically collected from the customer BEFORE
            // closing the bill. Plain wallet-only and no-wallet flows skip
            // the prompt — only mixed wallet+cash needs the double-check.
            // 🆕 2026-07-31 (staff request) — CASH settles ALWAYS double-check
            // ("did you actually collect ₹X in cash?") — wrong-mode settles
            // were mostly accidental cash taps during rush hours. No mode
            // selected → block with a clear message instead of settling.
            if (!splitMode && !payMethod && payable > 0) {
              setError("Select how the guest paid — Cash, Card, UPI, or a food app — before confirming.");
              return;
            }
            if (payable > 0 && (walletPaidSoFar > 0 || (!splitMode && payMethod === "cash"))) { setShowCollectConfirm(true); return; }
            confirm();
          }} disabled={saving}
          style={{ width: "100%", padding: 14, borderRadius: 12, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 18, fontWeight: 900, cursor: "pointer", marginBottom: 10 }}>
          {saving ? "Saving..." : (payable === 0 && walletPaidSoFar > 0 ? "✅ Close Bill (Wallet Paid)" : "✅ Confirm Payment")}
        </button>
        )}
        <button onClick={onClose} style={{ width: "100%", padding: 12, borderRadius: 12, background: "transparent", border: "none", color: "#6B6B6B", fontSize: 16, cursor: "pointer" }}>Cancel</button>
      </div>

      {showWalletScan && (
        <WalletScanModal
          reservation={reservation}
          remaining={payable}
          captainName={captainName}
          onClose={() => setShowWalletScan(false)}
        />
      )}

      {/* 🔴 2026-05-15 (Khushi spec) — themed in-modal "Did you collect ₹X?"
          double-confirm. Replaces native window.confirm which rendered as a
          stark black-on-white browser dialog that didn't match HOD theme.
          Black/red/gold gradient · ₹ amount HUGE · two big buttons. Sits at
          z-10001 (above MarkPaidModal 9999 + WalletScanModal 10000). */}
      {showCollectConfirm && (
        <div onClick={closeOnBackdrop(() => setShowCollectConfirm(false))}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", backdropFilter: "blur(8px)",
            display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10001, padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 420, background: "linear-gradient(155deg,#fff 0%,#fff 70%,#F4F4F0 100%)",
              border: "2px solid #000", borderRadius: 16,
              boxShadow: "none",
              padding: 24, color: "#000", fontFamily: "inherit" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
              <span style={{ fontSize: 26 }}>⚠️</span>
              <span style={{ fontSize: 16, fontWeight: 900, color: "#000", letterSpacing: 1.2, textTransform: "uppercase" }}>Collect From Customer</span>
            </div>

            <div style={{ padding: "22px 16px", marginBottom: 16, borderRadius: 12,
              background: "linear-gradient(135deg,#FBF3D6,#FFF0EC)",
              border: "1px solid #000", textAlign: "center" }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: "#6B6B6B", letterSpacing: 0.8, marginBottom: 6 }}>STILL TO COLLECT</div>
              <div style={{ fontSize: 48, fontWeight: 900, color: "#111", lineHeight: 1, letterSpacing: -1 }}>
                {formatINR(payable)}
              </div>
              <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 600, marginTop: 8 }}>
                via {splitMode ? "SPLIT" : (payMethod || "—").toUpperCase()}
              </div>
            </div>

            {walletPaidSoFar > 0 && (
            <div style={{ padding: "10px 12px", marginBottom: 14, borderRadius: 8,
              background: "#E6F5F2", border: "1px solid #23A094",
              fontSize: 13, color: "#6B6B6B", fontWeight: 600, textAlign: "center" }}>
              Wallet already covered <span style={{ color: "#23A094", fontWeight: 900 }}>{formatINR(walletPaidSoFar)}</span>
            </div>
            )}

            <div style={{ fontSize: 16, color: "#000", fontWeight: 700, lineHeight: 1.5, marginBottom: 18, textAlign: "center" }}>
              Have you actually collected <span style={{ color: "#000", fontWeight: 900 }}>{formatINR(payable)}</span> from the customer?
            </div>

            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={() => setShowCollectConfirm(false)}
                style={{ flex: 1, padding: 14, borderRadius: 10, background: "#fff",
                  border: "1px solid #000", color: "#000",
                  fontSize: 16, fontWeight: 800, cursor: "pointer", letterSpacing: 0.5 }}>
                ❌ NOT YET
              </button>
              <button onClick={() => { setShowCollectConfirm(false); confirm(); }}
                style={{ flex: 1.4, padding: 14, borderRadius: 10,
                  background: "#FF90E8",
                  border: "none", color: "#000", fontSize: 16, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5,
                  boxShadow: "none" }}>
                ✅ YES — CLOSE BILL
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 🔴 2026-06-26 (Khushi) — BLANK aggregator-discount reminder POPUP. Fired
          from confirm() when the captain cleared the discount field on a Zomato/
          Swiggy/etc table and tapped Confirm Payment. Gumroad-themed (warning red
          header), sits above the MarkPaidModal (z 10001). They tap OK, type the
          right discount (e.g. 30/32/0), then Confirm Payment again. No money write
          happens until a discount is entered. */}
      {showAggDiscWarn && (
        <div onClick={closeOnBackdrop(() => setShowAggDiscWarn(false))}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", backdropFilter: "blur(8px)",
            display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10002, padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 420, background: "#fff",
              border: "2px solid #000", borderRadius: 16, boxShadow: "6px 6px 0 #000",
              padding: 24, color: "#000", fontFamily: "inherit" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
              <span style={{ fontSize: 26 }}>⚠️</span>
              <span style={{ fontSize: 16, fontWeight: 900, color: "#FF4D4D", letterSpacing: 1, textTransform: "uppercase" }}>Enter The Amount First</span>
            </div>

            <div style={{ padding: "18px 16px", marginBottom: 16, borderRadius: 12,
              background: "#FFF0EC", border: "2px solid #FF4D4D", textAlign: "center" }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: "#6B6B6B", letterSpacing: 0.6, marginBottom: 6 }}>{(aggShortName || "AGGREGATOR").toUpperCase()} TABLE</div>
              <div style={{ fontSize: 44, fontWeight: 900, color: "#111", lineHeight: 1 }}>₹?</div>
              <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 600, marginTop: 6 }}>how much does the platform pay for this table?</div>
            </div>

            <div style={{ fontSize: 16, color: "#000", fontWeight: 700, lineHeight: 1.5, marginBottom: 18, textAlign: "center" }}>
              The amount box is blank. Open the {aggShortName || "platform"} screen, read the payable amount, type it in the box — the discount calculates itself — then tap Confirm Payment.
            </div>

            <button onClick={() => setShowAggDiscWarn(false)}
              style={{ width: "100%", padding: 14, borderRadius: 12, background: "#FF90E8",
                border: "2px solid #000", color: "#000", fontSize: 17, fontWeight: 900, cursor: "pointer", boxShadow: "3px 3px 0 #000" }}>
              OK — GOT IT
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function WalkInModal({ captainName, existingTables, allReservations, isPastDate, isFutureDate, onClose, onCreated, prefillTable }: {
  captainName: string; existingTables: string[]; allReservations: HodTableReservation[]; isPastDate?: boolean;
  // 🆕 2026-06-25 (Khushi) — when the dashboard date is a FUTURE operational
  // night, any arrival time is valid (the whole night is ahead). On TONIGHT,
  // an arrival time earlier than NOW is a past-time mistake and is blocked.
  isFutureDate?: boolean; onClose: () => void;
  // 🆕 2026-06-12 v3.270 (Khushi) — after a successful CREATE TABLE, hand the new
  // reservation's docId (== bookingRef returned by createWalkInTable/createProxyTable)
  // back to the parent so it can open that table's detail/ADD-ORDER view straight
  // away — captain no longer has to search the table number and tap it again.
  onCreated?: (docId: string) => void;
  // 🆕 2026-05-20 (Khushi) — when captain taps a FREE table on the floor-plan
  // dashboard, jump straight to walk-in modal with the table pre-selected.
  // Captain can still change the table if they typed by mistake.
  prefillTable?: string;
}) {
  const [customerName, setCustomerName] = useState("");
  const [countryCode, setCountryCode] = useState("91");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  // number | "" — allow the field to go EMPTY while typing (Khushi 2026-07-01:
  // the old `Number(v)||2` snapped a cleared field back to 2 so the captain could
  // never delete the default and type their own count). Coerced to a number at submit.
  const [partySize, setPartySize] = useState<number | "">(2);
  // 🆕 2026-05-20 (Khushi) — arrival time captured up-front (defaults to "now"
  // in IST HH:MM). Captain can edit if the guest is being seated late.
  const [arrivalTime, setArrivalTime] = useState(() => {
    const d = new Date();
    return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
  });
  const [selectedTable, setSelectedTable] = useState(prefillTable || "");
  // If captain came from the floor-plan "+" tap, lock the table list out of
  // the UI — they already chose. Proxy tab still works (overrides selectedTable).
  const tablePrefilled = !!prefillTable;
  const prefillFloorLabel = useMemo(() => {
    if (!prefillTable) return "";
    const g = TABLE_OPTIONS.find(o => o.tables.includes(prefillTable));
    return g?.label || "";
  }, [prefillTable]);
  // 🔴 2026-05-13 (Khushi spec, round 6) — walk-in modal is in-house only.
  // Aggregator bookings come in pre-tagged from Zomato/Swiggy/EazyDiner via
  // the booking import path, never via captain-side seat-now. Hardcoding to
  // "inhouse" keeps the createWalkInTable signature stable.
  const aggValue = "inhouse";
  const [customDiscount, setCustomDiscount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [isProxy, setIsProxy] = useState(false);
  const [proxyFloor, setProxyFloor] = useState("dining");
  // 🆕 2026-07-20 — CORPORATE walk-in (mirrors Door's corporate multi-table
  // option): checkbox → confirm popup → captain can assign MULTIPLE tables to
  // ONE booking. selectedTable = MASTER (carries bill/orders/wallet); extras
  // become group-hold docs so they show occupied everywhere but the whole
  // group bills as ONE table.
  const [isCorporate, setIsCorporate] = useState(false);
  const [corpExtraTables, setCorpExtraTables] = useState<string[]>([]);

  const discountPct = customDiscount;
  // 🆕 2026-06-26 (Khushi) — proxy auto-number = the LOWEST FREE slot 1..PROXY_MAX on
  // this floor, NOT count+1. The old count+1 collided after a release: with
  // Proxy-1 released and Proxy-2 still live, count=1 → it minted "Proxy-2"
  // AGAIN, re-using a live id (so the new booking landed as a second time-slot
  // on the existing Proxy-2). Computing the lowest UNUSED number instead:
  //   • reuses the freed gap (release Proxy-1 → next new proxy is Proxy-1), and
  //   • can never pick a number that's already live (no duplicate proxy id, so
  //     no accidental "multiple tables on the same proxy").
  // Cap is PROXY_MAX per floor — when ALL slots are live, creation blocks.
  // 🆕 2026-07-06 (Khushi) — raised 3 → 10 per floor.
  const PROXY_MAX = 10;
  const proxyFloorCode = PROXY_FLOOR_CODE[proxyFloor] || "XX";
  const usedProxyNums = useMemo(() => {
    const s = new Set<number>();
    allReservations.forEach(r => {
      if (!(r as any).isProxy) return;
      if (((r as any).floor || "").toLowerCase() !== proxyFloor) return;
      if ((r as any).status === "cancelled") return;
      const m = /^proxy-(\d+)/i.exec((r as any).tableId || "");
      const n = m ? parseInt(m[1], 10) : 0;
      if (n > 0) s.add(n);
    });
    return s;
  }, [allReservations, proxyFloor]);
  let _freeProxyNum = 0;
  for (let i = 1; i <= PROXY_MAX; i++) { if (!usedProxyNums.has(i)) { _freeProxyNum = i; break; } }
  const proxyFull = _freeProxyNum === 0;                 // all PROXY_MAX proxy slots in use on this floor
  const nextProxyNum = _freeProxyNum || PROXY_MAX;       // fallback only for the (disabled) label
  const proxyName = `Proxy-${nextProxyNum}`;            // friendly label shown in UI + WhatsApp
  const proxyTableId = `Proxy-${nextProxyNum}-${proxyFloorCode}`; // floor-unique stored id (no cross-floor collision)

  // 🆕 2026-06-25 (Khushi) — PAST-TIME GUARD. On tonight's operational night a
  // captain must not be able to seat a guest at a time that has already passed
  // (e.g. picking 14:02 when it's 8 PM). We measure "minutes since the 7 AM IST
  // operational-night start" so the late-night hours (00:00–07:00) correctly
  // count as the FUTURE part of the same night, not the past. Future nights are
  // exempt (the whole night is ahead); past nights are already blocked by
  // isPastDate. Recomputed every render so it stays live while the modal is open.
  const isPastTime = (() => {
    if (isPastDate || isFutureDate) return false;       // only guard TONIGHT
    const sel = parseClockToMinutes(arrivalTime);
    if (sel === null) return false;                     // unparseable → don't block
    const NIGHT_START = 420;                             // 07:00 IST
    const elapsed = (m: number) => (m - NIGHT_START + 1440) % 1440;
    return elapsed(sel) < elapsed(nowMinutesIST());
  })();

  // Phone is required so we can send the wallet/menu link via WhatsApp. We
  // store it as digits-only with country code prefix (e.g. "919686444906" or
  // "15551234567") — that format works for both wa.me and the WhatsApp Cloud API.
  // Normalize: strip non-digits, drop a leading 0 (national trunk prefix), and
  // if the user pasted the country code into the number field, drop it once
  // so we don't end up with "9191...".
  let phoneDigits = phone.replace(/\D/g, "");
  if (phoneDigits.startsWith("0")) phoneDigits = phoneDigits.replace(/^0+/, "");
  if (countryCode && phoneDigits.startsWith(countryCode)) {
    phoneDigits = phoneDigits.slice(countryCode.length);
  }
  const fullPhone = phoneDigits ? `${countryCode}${phoneDigits}` : "";

  const create = async () => {
    if (isPastDate) { setError("⏪ Can't create a table on a past night. Switch the date to tonight first."); return; }
    if (isPastTime) { setError(`⏰ Arrival time ${arrivalTime} is in the PAST. Pick the current time or later — you can't seat a guest for a time that's already gone.`); return; }
    if (!customerName.trim()) { setError("Enter customer name"); return; }
    if (!phoneDigits || phoneDigits.length < 7) { setError("Enter a valid phone number (min 7 digits)"); return; }
    // E.164 caps total digits at 15. Catches paste accidents like extra digits.
    if (fullPhone.length > 15) { setError("Phone number too long — check the country code & number"); return; }
    if (isProxy && proxyFull) { setError(`All ${PROXY_MAX} proxy / extra tables on this floor are in use. Release one before adding another.`); return; }
    if (!isProxy && !selectedTable) { setError("Select a table"); return; }
    // 🆕 2026-07-20 — corporate needs at least 2 tables (master + 1 extra);
    // a single-table "corporate" is just a normal walk-in, so block it early.
    if (!isProxy && isCorporate && corpExtraTables.length < 1) { setError("🏢 Corporate booking — select at least 2 tables (tap more tables in the picker)."); return; }
    const _bookingMin = parseClockToMinutes(arrivalTime) ?? nowMinutesIST();
    const _clash = tableOccupantAt(selectedTable, _bookingMin, allReservations);
    if (!isProxy && _clash) { setError(`Table ${selectedTable} is already booked at ${_clash.arrivalTime || "that time"} — pick a different time or table`); return; }
    if (!isProxy && isCorporate) {
      for (const t of corpExtraTables) {
        const c2 = tableOccupantAt(t, _bookingMin, allReservations);
        if (c2) { setError(`Table ${t} is already booked at ${c2.arrivalTime || "that time"} — remove it or pick another table`); return; }
      }
    }
    // D3 + ZERO TOLERANCE (Khushi 2026-06-24) — ANY captain-added discount
    // beyond the source's platform-implied discount requires a Manager PIN,
    // even 1%. In-house implied = 0 so every non-zero walk-in discount is
    // gated; aggregator sources only need a PIN for amounts ABOVE the preset.
    const impliedDisc = getAggregatorDiscount(aggValue) || 0;
    let overrideReason = "";
    if (customDiscount > impliedDisc) {
      const ok = await requireManagerPin(
        `Walk-in discount: ${customDiscount}% on source "${aggValue}"\n` +
        `(implied ${impliedDisc}%) — Manager approval required for ANY discount.`
      );
      if (!ok) { setError("Manager PIN required for this discount."); return; }
      overrideReason = (await centeredTextPrompt("DISCOUNT REASON", `Reason for ${customDiscount}% walk-in discount:`, { brutalist: true })) || "";
    }
    setSaving(true);
    try {
      // Coerce the (possibly-empty) guests field to a real number for every write
      // path + the WhatsApp message; an empty/invalid field falls back to 2.
      const partySizeNum = typeof partySize === "number" && partySize > 0 ? partySize : 2;
      let createdRef = "";
      let createdWalletSecret: string | undefined;
      if (isProxy) {
        const floorOpt = TABLE_OPTIONS.find(g => g.floor === proxyFloor);
        const _r = await createProxyTable(
          proxyTableId, proxyFloor, floorOpt?.label || proxyFloor,
          customerName.trim(), fullPhone, partySizeNum, captainName,
          aggValue, discountPct, email.trim(), arrivalTime.trim()
        );
        createdRef = _r.ref; createdWalletSecret = _r.walletSecret;
      } else {
        const opt = TABLE_OPTIONS.find((g) => g.tables.includes(selectedTable));
        const _r = await createWalkInTable(
          selectedTable, opt?.floor || "", opt?.label || "",
          customerName.trim(), fullPhone, partySizeNum, captainName,
          aggValue, discountPct, email.trim(), arrivalTime.trim(),
          // 🆕 2026-07-20 — corporate extras become group-hold docs under this
          // one booking (one bill, one wallet, many tables held).
          isCorporate ? corpExtraTables : []
        );
        createdRef = _r.ref; createdWalletSecret = _r.walletSecret;
      }
      // D3 — log the over-threshold walk-in discount approval (best-effort,
      // outside the create txn so a logging glitch can't block table creation).
      if (createdRef && customDiscount > impliedDisc) {
        await recordWalkInDiscountOverride(createdRef, {
          by: captainName, valueBefore: impliedDisc, valueAfter: customDiscount,
          reason: overrideReason.trim() || "(no reason given)",
        });
      }
      // 🆕 2026-06-23 v3.377 — fire WhatsApp with menu/wallet link immediately
      // on creation. Walk-in = guest is physically present RIGHT NOW so we
      // send their digital menu link via WhatsApp the moment the booking lands.
      // Best-effort fire-and-forget: a WA failure MUST NOT block table creation
      // or closing the modal.
      if (createdRef && fullPhone) {
        // 🔒 2026-07-09 — include walletSecret so the QR the guest scans carries
        // the encryption token, matching the live wallet.js security check.
        const walletUrl = `https://hodclub.in/?wallet=${encodeURIComponent(createdRef)}${createdWalletSecret ? `&s=${encodeURIComponent(createdWalletSecret)}` : ""}`;
        const tableLabel = isProxy ? proxyName
          : (isCorporate && corpExtraTables.length > 0)
            ? [selectedTable, ...corpExtraTables].filter(Boolean).join(" + ")
            : (selectedTable || "Your table");
        const floorLabel = isProxy
          ? (TABLE_OPTIONS.find(g => g.floor === proxyFloor)?.label || proxyFloor || "")
          : (TABLE_OPTIONS.find(o => o.tables.includes(selectedTable))?.label || "");
        // 🆕 2026-06-25 (Khushi) — send the SAME booking-confirmation format the
        // customer site (hodclub.in) sends for an online table reservation, via
        // the approved `table_confirmed` template. Params (matching the live
        // customer-site call): [name, dateNice, arrival, tableId, floorLabel,
        // partySize, walletUrl].
        let dateNice = getOperationalNightStr();
        try {
          dateNice = new Date(getOperationalNightStr() + "T00:00:00+05:30")
            .toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
        } catch { /* fall back to YYYY-MM-DD */ }
        // arrivalTime is stored 24h ("HH:MM") — show 12h ("04:55 PM") in the message.
        const arr12 = (() => {
          const mm = parseClockToMinutes(arrivalTime);
          if (mm === null) return arrivalTime.trim() || "FROM NOW";
          const h = Math.floor(mm / 60), m = mm % 60;
          const ap = h >= 12 ? "PM" : "AM";
          const h12 = h % 12 === 0 ? 12 : h % 12;
          return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${ap}`;
        })();
        const waText =
          `Hi ${customerName.trim()}, your HOD table is booked! 🍽️\n\n` +
          `📅 Date: ${dateNice}\n` +
          `🕘 Arrival: ${arr12}\n` +
          `🪑 Table: ${tableLabel}${floorLabel ? ` · ${floorLabel}` : ""}\n` +
          `👥 Guests: ${partySizeNum}\n\n` +
          `Show your QR at the door — we will have your table ready.\n\n` +
          `View reservation: ${walletUrl}\n\n` +
          `See you tonight!\n\n` +
          `📍 House of Dopamine, Koramangala`;
        // A fresh walk-in has never messaged HOD (outside the 24h window) so a
        // free-form text is silently dropped by Meta — fire the approved template
        // first; the helper falls back to the free-form text if it's blocked.
        void sendWhatsAppViaMetaShared({
          phone: fullPhone,
          template: {
            name: "table_confirmed",
            language: "en",
            params: [customerName.trim(), dateNice, arr12, tableLabel, floorLabel || "your floor", String(partySizeNum), walletUrl],
          },
          fallbackText: waText,
        });
      }
      // 🆕 2026-06-12 v3.270 (Khushi) — jump straight to the new table so the
      // captain can add an order immediately (no search-and-tap step). Best-effort:
      // a missing ref must never block closing the modal on a successful create.
      if (createdRef) { try { onCreated?.(createdRef); } catch { /* non-fatal */ } }
      onClose();
    } catch (e: any) { setError(e.message); }
    setSaving(false);
  };

  // 🆕 2026-06-03 v3.200 (Khushi) — Select Table is now grouped BY PAX
  // (capacity) like Door mode — "2 PAX → these tables, 4 PAX → these…" — so
  // captain picks by party size, not by floor. Seats come from HOD_TABLES;
  // any id without a known seat count falls into an "OTHER" bucket so nothing
  // is ever dropped from the picker.
  const seatsById = useMemo(() => {
    const m: Record<string, number> = {};
    (Object.keys(HOD_TABLES) as FloorKey[]).forEach(fk => {
      HOD_TABLES[fk].tables.forEach(t => { m[t.id] = t.seats; });
    });
    // FD13 / SMK3 are valid bookable tables in TABLE_OPTIONS but are NOT drawn
    // on the floor map (absent from HOD_TABLES). Seed their seat counts from
    // their neighbours (FD13 sits among 4-seat dining; SMK3 among 2-seat
    // smoking) so they land in the right PAX bucket instead of "OTHER".
    if (m["FD13"] == null) m["FD13"] = 4;
    if (m["SMK3"] == null) m["SMK3"] = 2;
    return m;
  }, []);
  const paxGroups = useMemo(() => {
    const buckets: Record<number, string[]> = {};
    TABLE_OPTIONS.forEach(g => g.tables.forEach(t => {
      const seats = seatsById[t] || 0;
      (buckets[seats] = buckets[seats] || []).push(t);
    }));
    const known = Object.keys(buckets).map(Number).filter(n => n > 0).sort((a, b) => a - b)
      .map(seats => ({ seats, label: `👥 ${seats} PAX`, tables: buckets[seats] }));
    if (buckets[0]?.length) known.push({ seats: 0, label: "👥 OTHER", tables: buckets[0] });
    return known;
  }, [seatsById]);

  // 🎨 2026-06-03 v3.200 (Khushi) — Gumroad field styling: every label is a
  // highlighted beige chip (2px black border) and every input/select sits in a
  // proper 2px black-bordered box so the form reads as clear Gumroad cards.
  const fieldLabel: CSSProperties = { fontSize: 12, fontWeight: 900, color: "#000", marginBottom: 7, textTransform: "uppercase", letterSpacing: .6, display: "inline-block", background: "#FBF3D6", border: "2px solid #000", borderRadius: 6, padding: "4px 9px", fontFamily: "'Manrope','Space Grotesk',sans-serif" };
  const fieldInput: CSSProperties = { width: "100%", padding: "11px 14px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 17, outline: "none", boxSizing: "border-box" };
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 20, padding: 24, width: "100%", maxWidth: 600, maxHeight: "90vh", overflowY: "auto" }}>
        <div style={{ display: "flex", alignItems: "stretch", gap: 10, marginBottom: 16 }}>
          <button onClick={onClose} title="Back"
            style={{ flexShrink: 0, width: 48, borderRadius: 12, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 22, fontWeight: 900, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>←</button>
          <div style={{ flex: 1, background: "#FF90E8", border: "2px solid #000", borderRadius: 12, padding: "12px 14px" }}>
            <div style={{ fontSize: 21, fontWeight: 900, color: "#000", marginBottom: 2 }}>🚶 Seat Walk-In Guest</div>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#000" }}>
              {tablePrefilled ? "Fill in the guest details below — table already chosen." : "Create a new table for a walk-in customer"}
            </div>
          </div>
        </div>

        {/* Regular / Proxy tab toggle stays on top — captain might tap "+" on a
            real table but realise the guest needs a Proxy-N instead (e.g. table
            is held for a VIP coming in 10 min). Switching to Proxy clears the
            prefilled table since proxies don't live on the map. */}
        <div style={{ display: "flex", gap: 6, marginBottom: 16 }}>
          <button onClick={() => setIsProxy(false)}
            style={{ flex: 1, padding: "8px 12px", borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: "pointer",
              background: !isProxy ? "#FBF3D6" : "#fff",
              border: `1px solid #000`,
              color: !isProxy ? "#000" : "#6B6B6B" }}>
            🪑 Regular Table
          </button>
          <button onClick={() => { setIsProxy(true); setIsCorporate(false); setCorpExtraTables([]); }}
            style={{ flex: 1, padding: "8px 12px", borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: "pointer",
              background: isProxy ? "#FFF0EC" : "#fff",
              border: `1px solid ${isProxy ? "#FF5733" : "#000"}`,
              color: isProxy ? "#000" : "#6B6B6B" }}>
            📦 Proxy / Extra
          </button>
        </div>

        {/* 🆕 Prefilled-table banner — replaces the entire table-picker grid
            when captain came from a "+" tap on the floor plan. Keeps modal
            short and prevents accidental re-selection. */}
        {tablePrefilled && !isProxy && (
          <div style={{ background: "linear-gradient(135deg,#FBF3D6,#FBF3D6)", border: "1.5px solid #000", borderRadius: 12, padding: 14, marginBottom: 14, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 800, color: "#6B6B6B", letterSpacing: 1, marginBottom: 2 }}>SEATING AT</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: "#000", fontFamily: "inherit", lineHeight: 1 }}>
                {selectedTable || prefillTable}
              </div>
              {prefillFloorLabel && (
                <div style={{ fontSize: 12, fontWeight: 700, color: "#6B6B6B", marginTop: 3, letterSpacing: 0.6 }}>
                  {prefillFloorLabel.toUpperCase()}
                </div>
              )}
            </div>
            <button onClick={onClose}
              style={{ background: "transparent", border: "1px solid #6B6B6B", color: "#6B6B6B", fontSize: 11, fontWeight: 800, padding: "6px 10px", borderRadius: 8, cursor: "pointer", letterSpacing: 0.5 }}>
              CHANGE
            </button>
          </div>
        )}

        <div style={fieldLabel}>Customer Name *</div>
        <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="e.g. Karan"
          style={{ ...fieldInput, marginBottom: 14 }} />

        <div style={fieldLabel}>Email <span style={{ color: "#000", fontWeight: 600 }}>(optional)</span></div>
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="guest@example.com" type="email" inputMode="email" autoCapitalize="none"
          style={{ ...fieldInput, marginBottom: 14 }} />

        <div style={fieldLabel}>Phone * <span style={{ color: "#000", fontWeight: 600 }}>(for WhatsApp menu link)</span></div>
        <div style={{ display: "flex", gap: 6, marginBottom: 14 }}>
          <select value={countryCode} onChange={(e) => setCountryCode(e.target.value)}
            style={{ width: 100, padding: "10px 8px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 16, outline: "none", fontFamily: "inherit", cursor: "pointer" }}>
            <option value="91">🇮🇳 +91</option>
            <option value="1">🇺🇸 +1</option>
            <option value="44">🇬🇧 +44</option>
            <option value="971">🇦🇪 +971</option>
            <option value="65">🇸🇬 +65</option>
            <option value="61">🇦🇺 +61</option>
            <option value="49">🇩🇪 +49</option>
            <option value="33">🇫🇷 +33</option>
            <option value="81">🇯🇵 +81</option>
            <option value="966">🇸🇦 +966</option>
            <option value="60">🇲🇾 +60</option>
            <option value="977">🇳🇵 +977</option>
            <option value="94">🇱🇰 +94</option>
            <option value="880">🇧🇩 +880</option>
            <option value="92">🇵🇰 +92</option>
            <option value="86">🇨🇳 +86</option>
          </select>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone number" type="tel" inputMode="tel"
            style={{ ...fieldInput, flex: 1, width: "auto" }} />
        </div>

        {/* Guests + Arrival Time side-by-side — keeps the form short on phones
            and groups the "when + how many" fields visually. */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr", gap: 10, marginBottom: 12 }}>
          <div>
            <div style={fieldLabel}>Guests *</div>
            <input type="number" value={partySize}
              onChange={(e) => { const v = e.target.value; setPartySize(v === "" ? "" : Math.max(1, Math.min(20, Number(v) || 1))); }}
              min={1} max={20} style={fieldInput} />
          </div>
          <div>
            <div style={fieldLabel}>Arrival Time *</div>
            <input type="time" value={arrivalTime} onChange={(e) => { setArrivalTime(e.target.value); setError(""); }}
              style={{ ...fieldInput, fontFamily: "inherit",
                border: isPastTime ? "2px solid #FF5733" : (fieldInput as any).border,
                background: isPastTime ? "#FFF0EC" : (fieldInput as any).background }} />
            {isPastTime && (
              <div style={{ fontSize: 12, fontWeight: 800, color: "#FF5733", marginTop: 4, lineHeight: 1.35 }}>
                ⏰ That time has already passed — pick now or later.
              </div>
            )}
          </div>
        </div>

        {/* 🆕 2026-07-20 — CORPORATE checkbox (Regular tab only). Ticking asks
            for confirmation; on YES the table picker switches to MULTI-SELECT
            so the captain can hold several tables under ONE booking that bills
            like a single table (mirror of Door mode's corporate option). */}
        {!isProxy && (
          <label style={{ display: "flex", alignItems: "center", gap: 10, background: isCorporate ? "#FBF3D6" : "#fff", border: "2px solid #000", borderRadius: 12, padding: "11px 14px", marginBottom: 12, cursor: "pointer" }}>
            <input type="checkbox" checked={isCorporate}
              onChange={async (e) => {
                if (e.target.checked) {
                  const ok = await centeredConfirm(
                    "CORPORATE BOOKING?",
                    "🏢 CORPORATE BOOKING?\n\nThis lets you assign MULTIPLE tables to ONE booking. All the tables act as ONE table — one order tab, one bill, one wallet link.\n\nConfirm this is a corporate group?",
                    "YES", "CANCEL", true,
                  );
                  if (!ok) return;
                  setIsCorporate(true); setError("");
                } else {
                  setIsCorporate(false); setCorpExtraTables([]); setError("");
                }
              }}
              style={{ width: 20, height: 20, accentColor: "#FF90E8", cursor: "pointer" }} />
            <div>
              <div style={{ fontSize: 14, fontWeight: 900, color: "#000" }}>🏢 Corporate</div>
              <div style={{ fontSize: 12, fontWeight: 600, color: "#6B6B6B" }}>
                {isCorporate
                  ? `Multi-table ON — tap tables to add/remove. First table = main table (orders & bill). ${1 + corpExtraTables.length} selected.`
                  : "Tick to assign multiple tables to one booking (one bill)."}
              </div>
            </div>
          </label>
        )}

        {isProxy ? (
          <>
            {proxyFull ? (
              <div style={{ background: "#FFE5E0", border: "2px solid #FF5733", borderRadius: 12, padding: 14, marginBottom: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: "#FF5733", marginBottom: 4 }}>📦 All {PROXY_MAX} proxy tables in use</div>
                <div style={{ fontSize: 13, color: "#000" }}>This floor already has Proxy-1, Proxy-2 and Proxy-3 live. Release one before adding another.</div>
              </div>
            ) : (
              <div style={{ background: "#FFF0EC", border: "1px solid #FF5733", borderRadius: 12, padding: 14, marginBottom: 12 }}>
                <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 4 }}>Auto-assigned Name</div>
                <div style={{ fontSize: 23, fontWeight: 900, color: "#FF5733" }}>{proxyName}</div>
              </div>
            )}
            <div style={fieldLabel}>Floor *</div>
            <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              {TABLE_OPTIONS.map(g => (
                <button key={g.floor} onClick={() => setProxyFloor(g.floor)}
                  style={{ flex: 1, padding: "8px 10px", borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: "pointer",
                    background: proxyFloor === g.floor ? "#FFF0EC" : "#fff",
                    border: `1px solid ${proxyFloor === g.floor ? "#FF5733" : "#6B6B6B"}`,
                    color: proxyFloor === g.floor ? "#000" : "#6B6B6B" }}>
                  {g.label}
                </button>
              ))}
            </div>
          </>
        ) : (tablePrefilled && !isCorporate) ? null : (
          <>
            <div style={fieldLabel}>{isCorporate ? "Select Tables *" : "Select Table *"} <span style={{ color: "#000", fontWeight: 600 }}>{isCorporate ? "(tap multiple — ★ = main table)" : "(by party size)"}</span></div>
            <div style={{ marginBottom: 12 }}>
              {paxGroups.map((group) => (
                <div key={group.seats} style={{ marginBottom: 12, border: "2px solid #000", borderRadius: 12, padding: 10, background: "#fff" }}>
                  <div style={{ display: "inline-block", fontSize: 12, fontWeight: 900, color: "#000", background: "#FBF3D6", border: "2px solid #000", borderRadius: 6, padding: "3px 9px", marginBottom: 8, letterSpacing: .6, fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>{group.label}</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {group.tables.map((t) => {
                      // Colour by the SELECTED arrival time, not the current time.
                      // A 3 PM unsettled booking should not red-out SMK4 for an
                      // 11 PM slot — only colour red when the windows actually overlap.
                      const _pickerMin = parseClockToMinutes(arrivalTime) ?? nowMinutesIST();
                      const occupant = tableOccupantAt(t, _pickerMin, allReservations);
                      const occupied = !!occupant;
                      const isMaster = selectedTable === t;
                      const isExtra = isCorporate && corpExtraTables.includes(t);
                      const isSelected = isMaster || isExtra;
                      const bg = isSelected ? "#FF90E8"
                        : occupied ? "#FF5733" : "#1B7A70";
                      const color = isSelected ? "#000" : "#fff";
                      // 🆕 2026-07-20 — corporate = MULTI-SELECT toggle. First tap
                      // sets the MASTER (★ — carries orders/bill/wallet); further
                      // taps toggle extra held tables. Tapping the master again
                      // deselects it and promotes the first extra to master so the
                      // group never silently loses its bill-carrying table.
                      const handleTap = () => {
                        if (occupied) return;
                        setError("");
                        if (!isCorporate) { setSelectedTable(t); return; }
                        if (isMaster) {
                          const [next, ...rest] = corpExtraTables;
                          setSelectedTable(next || "");
                          setCorpExtraTables(next ? rest : []);
                        } else if (isExtra) {
                          setCorpExtraTables(corpExtraTables.filter(x => x !== t));
                        } else if (!selectedTable) {
                          setSelectedTable(t);
                        } else {
                          setCorpExtraTables([...corpExtraTables, t]);
                        }
                      };
                      return (
                        <button key={t} onClick={handleTap} disabled={occupied}
                          title={occupant ? `Taken — ${occupant.customerName || ""} ${occupant.arrivalTime || ""}`.trim() : "Available now"}
                          style={{ padding: "7px 12px", borderRadius: 8, fontSize: 13, fontWeight: 800, cursor: occupied ? "not-allowed" : "pointer",
                            background: bg, border: "2px solid #000", color,
                            opacity: occupied ? 0.9 : 1 }}>
                          {isCorporate && isMaster ? "★ " : ""}{t}{occupied ? " 🔒" : ""}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* 🔴 2026-06-25 (Khushi) — Discount field REMOVED from the Create Table /
            Seat Walk-In modal. Captains should not set a discount at table
            creation; any discount is applied later at Settle Bill (Manager-PIN
            gated). customDiscount stays 0 so the create flow passes no discount. */}

        {error && <div style={{ fontSize: 14, fontWeight: 800, color: "#FF5733", marginBottom: 10 }}>{error}</div>}

        {(() => {
          const blockProxyFull = isProxy && proxyFull;
          const disabled = saving || isPastTime || blockProxyFull;
          return (
        <button onClick={create} disabled={disabled}
          style={{ width: "100%", padding: 14, borderRadius: 12, background: (isPastTime || blockProxyFull) ? "#E5E5E5" : "#FF90E8", border: "2px solid #000", color: (isPastTime || blockProxyFull) ? "#888" : "#000", fontSize: 18, fontWeight: 900, cursor: disabled ? "not-allowed" : "pointer", marginBottom: 10, opacity: (isPastTime || blockProxyFull) ? 0.7 : 1 }}>
          {saving ? "Creating..." : blockProxyFull ? `📦 All ${PROXY_MAX} proxies in use` : isPastTime ? "⏰ Past time — pick now or later" : isProxy ? `📦 Create ${proxyName}` : isCorporate ? `🏢 Create Corporate (${(selectedTable ? 1 : 0) + corpExtraTables.length} table${(selectedTable ? 1 : 0) + corpExtraTables.length === 1 ? "" : "s"})` : "🪑 Create Table"}
        </button>
          );
        })()}
      </div>
    </div>
  );
}

function AddOrderModal({ docId, tableId, captainName, isPastDate, noPeak, onClose }: {
  docId: string; tableId: string; captainName: string; isPastDate?: boolean; noPeak?: boolean; onClose: () => void;
}) {
  const MENU_ITEMS = useEffectiveMenu();
  // 🆕 2026-12-09 (owner — PEAK PRICE) — never on aggregator tables or past nights.
  const peak = usePeakPricing(!!noPeak || !!isPastDate);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [showAllCategories, setShowAllCategories] = useState(false);
  // 🔴 2026-05-12 — Wallet-style 4-tab layout (FOOD / LIQUOR / NAB / SMOKE)
  // mirroring rms-diner.digitory.com so captains see the same shape the
  // customer sees on hodclub.in. Tab is derived from group + isAlcohol.
  type WalletTab = "food" | "liquor" | "nab" | "smoke";
  const [tab, setTab] = useState<WalletTab>("food");
  const [cart, setCart] = useState<HodOrderItem[]>([]);
  const [saving, setSaving] = useState(false);

  // 🔴 2026-05-09 — Live OOS + discount overrides from Admin → Menu.
  // Keyed by slug(name) so it bridges menu-data.ts ↔ hod-menu.ts ↔ wallet.
  // Helper inline-redeclared (don't import to keep this section self-contained).
  const [menuOverrides, setMenuOverrides] = useState<Record<string, MenuOverride>>({});
  useEffect(() => subscribeToMenuOverrides(setMenuOverrides), []);
  // 2026-05-18 — Live menu categories (admin Menu CRM). When empty → fail-open
  // (show ALL items, no filtering). When non-empty → only those items show, with
  // category discounts applied automatically.
  const [liveCategories, setLiveCategories] = useState<MenuCategory[]>([]);
  useEffect(() => subscribeToLiveMenuCategories(setLiveCategories), []);
  const ovKey = (name: string) =>
    name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const discountedPrice = (m: { name: string; price: number }) => {
    const ov = menuOverrides[ovKey(m.name)];
    if (!ov) return m.price;
    if (ov.discountPercent) return Math.max(0, Math.round((m.price - m.price * ov.discountPercent / 100) * 100) / 100);
    if (ov.discountAmount) return Math.max(0, Math.round((m.price - ov.discountAmount) * 100) / 100);
    return m.price;
  };
  const effectivePrice = (m: { name: string; price: number }) => peak.priceFor(m.name, discountedPrice(m));

  // Map every menu item to one of the 4 wallet tabs.
  // 🔴 2026-05-12 — Defensive against an item slipping through with an
  // unexpected `group` (e.g. typo or new SKU). Anything that isn't food/
  // smoke/drink-shaped falls back to its category-prefix as a last resort
  // so it doesn't silently land on FOOD.
  const tabOf = (m: { group: string; isAlcohol?: boolean; category?: string }): WalletTab => {
    const g = (m.group || "").toLowerCase();
    if (g === "food") return "food";
    if (g === "smoke" || g === "tobacco") return "smoke";
    if (g === "beer-wine" || g === "spirits" || g === "cocktails") return "liquor";
    if (g === "soft" || g === "non-alcoholic" || g === "nab" || g === "mocktails") return "nab";
    // Fall back to category prefix for any unknown group.
    const c = (m.category || "").toLowerCase();
    if (c.startsWith("food-")) return "food";
    if (c.startsWith("smoke-") || c.startsWith("tobacco")) return "smoke";
    if (c.startsWith("nab-") || c.startsWith("soft-") || c.startsWith("mock")) return "nab";
    if (c.startsWith("bar-") || c.startsWith("beer") || c.startsWith("wine") || c.startsWith("spirits") || c.startsWith("liquor") || c.startsWith("cocktail")) return "liquor";
    // Last resort: alcohol flag wins, else NAB (never silently bleed into FOOD).
    return m.isAlcohol ? "liquor" : "nab";
  };
  // Drop the "food-" / "bar-" prefix that's noise in the wallet view.
  const prettyCat = (c: string) =>
    c.replace(/^(food|bar|smoke|nab|liquor)-/i, "").replace(/-/g, " ").toUpperCase();

  // Sub-category pills shown under the active tab.
  const tabCategories = useMemo(() => {
    const inTab = MENU_ITEMS.filter((m) => tabOf(m) === tab);
    return [...new Set(inTab.map((m) => m.category))];
  }, [tab, MENU_ITEMS]);

  // Reset the sub-category pill whenever the user switches the big tab.
  useEffect(() => { setCategory(""); setShowAllCategories(false); }, [tab]);

  // Fuzzy, typo-tolerant search — same algorithm as BarMode and customer wallet.
  const filtered = useMemo(() => {
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const lev = (a: string, b: string): number => {
      const m = a.length, n = b.length;
      if (!m) return n; if (!n) return m;
      const dp: number[][] = [];
      for (let i = 0; i <= m; i++) dp.push([i]);
      for (let j = 1; j <= n; j++) dp[0][j] = j;
      for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
        const c = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + c);
      }
      return dp[m][n];
    };
    const wordMatch = (word: string, hay: string) => {
      if (!word) return true;
      if (hay.indexOf(word) >= 0) return true;
      if (word.length < 4) return false;
      for (const t of hay.split(" ")) {
        if (!t) continue;
        if (t.indexOf(word) >= 0) return true;
        const allow = word.length >= 7 ? 2 : 1;
        if (lev(word, t) <= allow) return true;
      }
      return false;
    };
    // 2026-05-18 — Apply LIVE category filter first (admin Menu CRM). Fail-open when none live.
    const menuForPicker = liveCategories.length > 0 ? filterMenuByLiveCategories(MENU_ITEMS, liveCategories) : MENU_ITEMS;
    // Drop items that admin marked OUT OF STOCK (live-synced via overrides).
    let items = menuForPicker.filter((m) => m.available !== false && !menuOverrides[ovKey(m.name)]?.outOfStock);
    // 🆕 2026-06-26 (Khushi) — GLOBAL search. When the captain types a query we
    // search the ENTIRE menu, ignoring the active FOOD/LIQUOR/NAB/SMOKE tab and
    // sub-category, so e.g. "kingfisher" typed under the FOOD tab still finds the
    // beer (it lives in LIQUOR). The tab highlight auto-jumps to the match via
    // the effect below. With no query we scope to the active tab + sub-category.
    if (search) {
      const q = norm(search);
      const words = q.split(" ").filter(Boolean);
      items = items.filter((m) => {
        const hay = norm(`${m.name} ${m.category} ${m.group}`);
        return words.every((w) => wordMatch(w, hay));
      });
    } else {
      items = items.filter((m) => tabOf(m) === tab);
      if (category) items = items.filter((m) => m.category === category);
    }
    return items.slice(0, 80);
  }, [search, category, menuOverrides, tab, liveCategories, MENU_ITEMS]);

  // 🆕 2026-06-26 (Khushi) — when a search surfaces matches that live in another
  // tab, light up that tab so the captain sees e.g. LIQUOR highlight while
  // searching "kingfisher". No-op once already on the right tab (prevents loops).
  useEffect(() => {
    if (!search.trim() || filtered.length === 0) return;
    const t = tabOf(filtered[0]);
    setTab((prev) => (prev === t ? prev : t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, filtered]);

  // Accept any item shape with name+price+category+group — HodMenuItem widens
  // category to `string` while legacy MenuItem narrows it; both flow through
  // here so we use a structural type to keep both happy without runtime casts.
  const addToCart = (m: { name: string; price: number; category: string; group: string; isAlcohol?: boolean; isVeg?: boolean }) => {
    // 🔴 2026-05-09 — use the LIVE discounted price (admin can change at any
    // time; this snapshot locks in at add-to-cart so the round write matches
    // exactly what the captain saw on screen).
    const usePrice = effectivePrice({ name: m.name, price: m.price || 0 });
    setCart((prev) => {
      const existing = prev.find((c) => c.n === m.name);
      if (existing) return prev.map((c) => c.n === m.name ? { ...c, qty: c.qty + 1 } : c);
      // Tag tax class so cart total / round write / KOT all match BarMode + customer wallet.
      const t: "food" | "drink" = m.group === "food" ? "food" : "drink";
      const alc = m.group === "food" ? false : !!m.isAlcohol;
      return [...prev, { n: m.name, p: usePrice, qty: 1, cat: m.category, t, alc, v: m.isVeg }];
    });
  };

  const updateCartQty = (idx: number, delta: number) => {
    setCart((prev) => prev.map((c, i) => i === idx ? { ...c, qty: Math.max(0, c.qty + delta) } : c).filter((c) => c.qty > 0));
  };
  const cartBreakdown = computeHodBreakdown(cart);
  // 🔴 2026-05-07 — show CLEAN SUBTOTAL in cart (matches table card + menu
  // prices). SC + GST are added later at Mark Paid time, with toggle for
  // SC waiver. Cart breakdown still available via "view breakdown" expand.
  const cartTotal = cartBreakdown.subtotal;
  const fmt = (n: number) => `₹${(Math.round(n * 100) / 100).toLocaleString("en-IN", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

  const submit = async () => {
    if (cart.length === 0) return;
    if(!validNyeDraft(cart,liveCategories,menuOverrides))return;
    if (isPastDate) { await centeredAlert("PAST NIGHT", "⏪ Can't add an order on a past night. Switch the date to tonight first.", "error", true); return; }
    setSaving(true);
    try {
      // 🆕 2026-07-02 (Khushi) — notes travel PER ITEM (item.note) now; no round note.
      await addRoundToTable(docId, cart, captainName);
      onClose();
    } catch (e: any) { await centeredAlert("ERROR", e.message, "error", true); }
    setSaving(false);
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 9999, display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "14px 16px", borderBottom: "1px solid #000", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <div style={{ fontSize: 19, fontWeight: 900, color: "#000" }}>Add Order — {tableId}</div>
          <div style={{ fontSize: 13, color: "#6B6B6B" }}>Captain: {captainName}</div>
        </div>
        <button onClick={onClose} style={{ width: 36, height: 36, borderRadius: 10, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 21, cursor: "pointer" }}>×</button>
      </div>

      {/* 🔴 2026-05-12 — Wallet-style search bar + 4 big tabs (FOOD/LIQUOR/NAB/SMOKE)
          + red sub-category strip. Mirrors rms-diner.digitory.com so captains
          see the same shape the customer sees on hodclub.in. */}
      {nyeLive(liveCategories) ? <NyePicker categories={liveCategories} add={item=>setCart(prev=>prev.some(i=>i.n===item.n&&i.p===item.p)?prev.map(i=>i.n===item.n&&i.p===item.p?{...i,qty:i.qty+1}:i):[...prev,item])}/> : <>
      <SignatureCombos stock={menuOverrides} add={item=>setCart(prev=>prev.some(i=>i.n===item.n&&i.p===item.p)?prev.map(i=>i.n===item.n&&i.p===item.p?{...i,qty:i.qty+1}:i):[...prev,item])} />
      <div style={{ padding: "10px 16px 0", background: "#fff", flexShrink: 0, maxHeight: "55vh", overflowY: "auto" }}>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search"
          style={{ width: "100%", padding: "12px 14px", borderRadius: 6, background: "transparent", border: "1px solid #000", color: "#000", fontSize: 16, outline: "none", boxSizing: "border-box", marginBottom: 10, textAlign: "center" }} />
        {/* 🆕 2026-06-03 v3.206 (Khushi) — each tab is a black-outlined Gumroad
            box; when selected it prefills with its own brand color (food pink,
            liquor gold, nab teal, smoke blue). Contrast: pink/gold bg → #000,
            teal/blue bg → #fff. Idle = white box + 2px black outline. */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6, marginBottom: 8 }}>
          {([
            { id: "food", tint: "#FF90E8", fg: "#000" },
            { id: "liquor", tint: "#F2C744", fg: "#000" },
            { id: "nab", tint: "#23A094", fg: "#fff" },
            { id: "smoke", tint: "#60A5FA", fg: "#fff" },
          ] as const).map((t) => {
            const active = tab === t.id;
            return (
              <button key={t.id} onClick={() => setTab(t.id)}
                style={{
                  padding: "14px 6px", borderRadius: 6, fontSize: 14, fontWeight: 800, letterSpacing: 1, cursor: "pointer",
                  background: active ? t.tint : "#fff",
                  color: active ? t.fg : "#000",
                  border: "2px solid #000",
                  textTransform: "uppercase",
                }}>{t.id}</button>
            );
          })}
        </div>
        {/* 🆕 2026-06-05 v3.223 (Khushi) — the sub-category chips used to wrap
            into 6+ rows for big tabs (LIQUOR etc.) and ate the WHOLE screen, so
            captains could only see 2-3 items and had to scroll forever to add.
            Cap the chip strip to ~2 rows with its own internal scroll so the
            ITEM LIST below always gets the rest of the screen. */}
        {tabCategories.length > 1 && (
          <>
          <button type="button" aria-expanded={showAllCategories} aria-controls="captain-order-categories"
            onClick={() => setShowAllCategories((shown) => !shown)}
            style={{ display: "block", marginBottom: 8, padding: "8px 12px", background: "#fff", border: "1.5px solid #000", borderRadius: 3, fontWeight: 700, color: "#000", cursor: "pointer" }}>
            {showAllCategories ? "Show fewer categories" : "Show all categories"}
          </button>
          <div id="captain-order-categories" style={{ display: "flex", gap: 6, paddingBottom: 8, flexWrap: "wrap", maxHeight: showAllCategories ? "none" : 72, overflowY: showAllCategories ? "visible" : "auto" }}>
            {/* 🆕 2026-06-26 (Khushi) — chips recolored: pink looked weak. Now a
                BLACK border on a white chip with a hard Gumroad shadow when idle;
                the SELECTED chip fills pink and "presses" into its shadow
                (shadow removed + translate) so the active category is obvious. */}
            <button onClick={() => setCategory("")}
              style={{ flexShrink: 0, padding: "6px 12px", borderRadius: 3, fontSize: 12, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
                background: !category ? "#FF90E8" : "#fff",
                border: "1.5px solid #000",
                boxShadow: !category ? "none" : "2px 2px 0 #000",
                transform: !category ? "translate(2px,2px)" : "none",
                color: "#000" }}>ALL</button>
            {tabCategories.map((c) => (
              <button key={c} onClick={() => setCategory(c)}
                style={{ flexShrink: 0, padding: "6px 12px", borderRadius: 3, fontSize: 12, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", letterSpacing: 0.5,
                  background: category === c ? "#FF90E8" : "#fff",
                  border: "1.5px solid #000",
                  boxShadow: category === c ? "none" : "2px 2px 0 #000",
                  transform: category === c ? "translate(2px,2px)" : "none",
                  color: "#000" }}>{prettyCat(c)}</button>
            ))}
          </div>
          </>
        )}
        <div style={{ height: 1, background: "#6B6B6B" }} />
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "8px 16px", background: "#fff" }}>
        {category && (
          <div style={{ fontSize: 21, fontWeight: 800, color: "#000", padding: "10px 0", letterSpacing: 0.5 }}>
            {prettyCat(category)}
          </div>
        )}
        {filtered.length === 0 && (
          <div style={{ padding: 40, textAlign: "center", color: "#6B6B6B", fontSize: 14 }}>
            No items{search ? ` matching "${search}"` : ""}.
          </div>
        )}
        {filtered.map((m) => {
          const ov = menuOverrides[ovKey(m.name)];
          const eff = effectivePrice({ name: m.name, price: m.price || 0 });
          const hasDisc = eff !== (m.price || 0);
          const showVeg = m.group === "food";
          // 🔴 2026-05-12 — Composite key: hod-menu.ts has duplicates by name
          // (e.g. "Kingfisher Ultra" exists in bottle-beer AND can-beer-500ml
          // categories). Using just `m.name` collapses them via React's key
          // dedupe; include id + category to keep them distinct.
          return (
            <div key={`${m.id || ""}-${m.category}-${m.name}`}
              style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 0", borderBottom: "1px dashed #6B6B6B" }}>
              <div style={{ flex: 1, paddingRight: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 16, color: "#000", fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.3 }}>
                  {showVeg && (
                    <span style={{
                      display: "inline-block", width: 12, height: 12, border: `1.5px solid ${m.isVeg ? "#23A094" : "#FF5733"}`,
                      borderRadius: 2, position: "relative", flexShrink: 0,
                    }}>
                      <span style={{
                        position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)",
                        width: 5, height: 5, borderRadius: "50%", background: m.isVeg ? "#23A094" : "#FF5733",
                      }} />
                    </span>
                  )}
                  {m.name}
                </div>
                <div style={{ fontSize: 20, color: "#000", marginTop: 4, fontWeight: 900 }}>
                  {/* 🔴 2026-05-20 (Khushi clarification) — menu list shows
                      RAW menu price (matches the printed menu the customer
                      sees in their hand). Tax-inclusive only kicks in once
                      item enters the cart / bill — same as the customer site.
                      🆕 2026-06-03 v3.205 — price bumped to 20px bold BLACK. */}
                  {eff > (m.price || 0) ? (
                    <>₹{eff} <span style={{ fontSize: 11, fontWeight: 900, background: "#000", color: "#fff", padding: "1px 5px", borderRadius: 3, verticalAlign: "middle" }}>PEAK</span></>
                  ) : hasDisc ? (
                    <>
                      <span style={{ textDecoration: "line-through", color: "#000", marginRight: 6 }}>₹{m.price || 0}</span>
                      <span style={{ color: "#23A094" }}>₹{eff}</span>
                    </>
                  ) : (
                    <>₹{m.price || 0}</>
                  )}
                  {hasDisc && ov?.discountReason && (
                    <span style={{ marginLeft: 6, color: "#6B6B6B", fontWeight: 500 }}>· {ov.discountReason}</span>
                  )}
                </div>
              </div>
              <button onClick={() => addToCart(m)}
                style={{
                  padding: "8px 18px", borderRadius: 4, background: "#FF5733", border: "2px solid #000",
                  color: "#fff", fontSize: 14, fontWeight: 800, letterSpacing: 0.5, cursor: "pointer",
                }}>ADD +</button>
            </div>
          );
        })}
      </div>
      </>}

      {cart.length > 0 && (
        <div style={{ borderTop: "2px solid #000", background: "#fff", padding: "12px 16px" }}>
          {/* 🆕 2026-07-03 (Khushi) — the cart list was capped at 150px: with the
              per-item note inputs each row is ~80px tall, so with 3+ items the
              earlier items' note boxes were buried in a tiny scroll window and
              captains "couldn't add instructions to all items". Give it real
              height (40% of the screen, still scrolls beyond that). */}
          <div style={{ maxHeight: "40vh", overflowY: "auto", marginBottom: 8 }}>
            {cart.map((c, i) => (
              <div key={i} style={{ padding: "6px 0", borderBottom: "1px dashed #E0E0E0" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ fontSize: 14, color: "#000", flex: 1 }}>{c.n}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button onClick={(e) => { e.stopPropagation(); updateCartQty(i, -1); }} style={{ width: 24, height: 24, borderRadius: 6, background: "#fff", border: "1px solid #000", color: "#000", cursor: "pointer", fontSize: 14 }}>−</button>
                    <span style={{ fontSize: 16, fontWeight: 800, color: "#000", minWidth: 16, textAlign: "center" }}>{c.qty}</span>
                    <button onClick={(e) => { e.stopPropagation(); updateCartQty(i, 1); }} style={{ width: 24, height: 24, borderRadius: 6, background: "#fff", border: "1px solid #000", color: "#000", cursor: "pointer", fontSize: 14 }}>+</button>
                    <span style={{ fontSize: 14, color: "#000", minWidth: 50, textAlign: "right" }}>₹{computeHodBreakdown([c]).grandTotal}</span>
                  </div>
                </div>
                {/* 🆕 2026-07-02 (Khushi) — PER-ITEM kitchen note (was one note per
                    round). Prints under THIS item's line on the KOT + shows on KDS. */}
                <input
                  value={c.note || ""}
                  onChange={(e) => { const v = e.target.value; setCart((prev) => prev.map((it, j) => (j === i ? { ...it, note: v } : it))); }}
                  onClick={(e) => e.stopPropagation()}
                  placeholder="📝 note for this item (e.g. make it spicy)"
                  maxLength={80}
                  style={{ width: "100%", marginTop: 5, padding: "6px 9px", fontSize: 13, color: "#000", background: "#FFFDF5", border: "1px solid #6B6B6B", borderRadius: 6, boxSizing: "border-box", outline: "none" }}
                />
              </div>
            ))}
          </div>
          <details style={{ borderTop: "1px solid #6B6B6B", paddingTop: 6, marginBottom: 10 }}>
            <summary style={{ display: "flex", justifyContent: "space-between", alignItems: "center", listStyle: "none", cursor: "pointer" }}>
              <span style={{ fontSize: 13, color: "#6B6B6B", fontStyle: "italic" }}>
                Total · inclusive of all taxes <span style={{ opacity: 0.6, fontSize: 11 }}>▾ view tax breakdown</span>
              </span>
              <span style={{ fontSize: 19, fontWeight: 900, color: "#000" }}>{fmt(cartTotal)}</span>
            </summary>
            <div style={{ fontSize: 13, lineHeight: 1.7, paddingTop: 6, marginTop: 5, borderTop: "1px dashed #6B6B6B", color: "#6B6B6B" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Sub Total</span><span>{fmt(cartBreakdown.subtotal)}</span></div>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Service Charge (10%)</span><span>{fmt(cartBreakdown.serviceCharge)}</span></div>
              {cartBreakdown.cgst > 0 && (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>CGST (2.5%)</span><span>{fmt(cartBreakdown.cgst)}</span></div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>SGST (2.5%)</span><span>{fmt(cartBreakdown.sgst)}</span></div>
                </>
              )}
              {Math.abs(cartBreakdown.roundOff) >= 0.01 && (
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>Round Off</span><span>{cartBreakdown.roundOff >= 0 ? "+" : ""}{fmt(cartBreakdown.roundOff)}</span></div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginTop: 4, color: "#6B6B6B" }}>
                <span>{cart.reduce((s, c) => s + c.qty, 0)} item(s)</span>
                <span>Total {fmt(cartBreakdown.grandTotal)}</span>
              </div>
            </div>
          </details>
          <button onClick={submit} disabled={saving}
            style={{ width: "100%", padding: 14, borderRadius: 12, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 18, fontWeight: 900, cursor: "pointer" }}>
            {saving ? "Adding..." : `📝 Add Round · ${formatINR(cartBreakdown.grandTotal)} (${cart.reduce((s, c) => s + c.qty, 0)} items)`}
          </button>
        </div>
      )}
    </div>
  );
}

/* 🆕 2026-07-16 — 🖨 PRINT SETTLED BILL shared core. The reprint button used to
   live ONLY inside the TABLE TRANSACTIONS panel's expanded rows; the owner
   looked for it on the SETTLED TABLE's own detail modal (TableCard) and it
   wasn't there. Extracted to module scope so BOTH sites print the identical
   bill: amounts rebuilt from the PERSISTED settle stamps
   (serviceChargeAmount / taxAmount / discountAmount → subtotal back-solved,
   aggregator gross/net stamps honoured) — never recomputed from live menu
   prices; tenders from paymentSplits / walletPaidAmount / paymentMode;
   invoice via resolveTableInvoiceNumber (existing invoiceNumber reprints with
   the DUPLICATE banner). Derivation math is a verbatim mirror of the txRows
   paid-branch shaping so the paper always matches the transactions row card. */
function buildSettledBillPrintModel(r: HodTableReservation) {
  const rounds = r.tabRounds || [];
  const allItems = rounds.flatMap((rd) => rd.items || []);
  const discPct = r.discountPercent || 0;
  const amountPaid = r.amountPaid || 0;
  const walletPaid = r.walletPaidAmount || 0;
  const std = computeHodBreakdownAdjusted(allItems, discPct, true);
  let billed = amountPaid;
  let subtotal: number, discount: number, serviceCharge: number, tax: number;
  const scAmt = r.serviceChargeAmount;
  const taxAmt = r.taxAmount;
  const discAmt = r.discountAmount;
  if (scAmt !== undefined && taxAmt !== undefined) {
    serviceCharge = scAmt;
    tax = taxAmt;
    discount = discAmt !== undefined ? discAmt : Math.max(0, std.discount);
    subtotal = amountPaid - scAmt - taxAmt + discount;
  } else {
    const scOn = r.serviceChargeApplied !== false;
    const bd = scOn ? std : computeHodBreakdownAdjusted(allItems, discPct, false);
    subtotal = bd.subtotal; discount = bd.discount; serviceCharge = bd.serviceCharge; tax = bd.gst;
  }
  const _aggGross = (r as { aggregatorGrossAmount?: number }).aggregatorGrossAmount;
  const _aggNet = (r as { aggregatorNetAmount?: number }).aggregatorNetAmount;
  const isAggSettled = typeof _aggGross === "number" && typeof _aggNet === "number" && _aggGross > _aggNet + 0.5;
  let _aggDiscPct = 0;
  if (isAggSettled) {
    serviceCharge = scAmt !== undefined ? scAmt : std.serviceCharge;
    tax = taxAmt !== undefined ? taxAmt : std.gst;
    subtotal = Math.max(0, Math.round((_aggGross as number) - serviceCharge - tax));
    discount = Math.round((_aggGross as number) - (_aggNet as number));
    billed = Math.round(_aggNet as number);
    _aggDiscPct = (r as { aggregatorDiscount?: number }).aggregatorDiscount
      || ((_aggGross as number) > 0 ? Math.round((discount / (_aggGross as number)) * 100) : 0);
  }
  const discountPct = isAggSettled ? _aggDiscPct : (subtotal > 0 && discount > 0 ? Math.round((discount / subtotal) * 100) : 0);
  return { allItems, billed, subtotal, discount, discountPct, serviceCharge, tax, walletPaid };
}

/* Eligibility mirror of the TABLE TRANSACTIONS button gate: only a REAL settled
   customer bill can reprint — never BILL DUE / OWNERS TAB (no customer bill
   exists), COMP (₹0 collected) or a voided bill. */
function isSettledBillReprintable(r: HodTableReservation): boolean {
  const _x = r as { movedToBillDue?: boolean; ownerTab?: boolean; complimentary?: boolean; complimentaryValue?: number; status?: string; voided?: boolean };
  const payMode = (r.paymentMode || "").toLowerCase();
  const isBillDue = !!_x.movedToBillDue;
  const isComp = !!_x.complimentary || payMode === "complimentary" || (_x.complimentaryValue || 0) > 0;
  const isVoided = (r.paymentStatus || "").toLowerCase() === "voided" || _x.status === "voided" || !!_x.voided;
  return r.paymentStatus === "paid" && !isBillDue && !isComp && !isVoided;
}

async function printSettledBillShared(r: HodTableReservation, captainName: string): Promise<void> {
  const model = buildSettledBillPrintModel(r);
  const printItems = model.allItems
    .filter((it) => it && (it.qty || 0) > 0)
    .map((it) => ({ n: it.n, p: it.p || 0, qty: it.qty || 0, t: it.t, alc: it.alc }));
  if (printItems.length === 0) {
    await centeredAlert("NOTHING TO PRINT", "This table has no items on record.", "error", true);
    return;
  }
  const floor: TabletFloor = tableFloorForId(r.tableId);
  const billBase = r._docId.slice(-6).toUpperCase();
  const prevCount = r.billPrintCount || 0;
  // 🆕 2026-07-25 (owner) — REPRINT accountability: a duplicate print must
  // carry WHY it was reprinted + WHO approved it (shown on Audit → Duplicate
  // Bills). Cancel on either prompt = no print, nothing recorded.
  let reprintReason = "";
  let reprintApprovedBy = "";
  if (prevCount > 0) {
    const reason = await centeredTextPrompt("REPRINT BILL", `🖨 REPRINT BILL — ${r.tableId}\n\nThis bill was already printed. WHY is a duplicate needed?\n(e.g. paper jam, customer copy, torn chit)`, { brutalist: true });
    if (!reason || !reason.trim()) return;
    const approver = await centeredTextPrompt("APPROVED BY", "APPROVED BY (manager name):", { brutalist: true });
    if (approver === null) return;
    reprintReason = reason.trim().slice(0, 200);
    reprintApprovedBy = (approver || "").trim().slice(0, 60);
  }
  const aggName = (r as any).aggregator || (r as any).source || "inhouse";
  const { billNumber, isDuplicate } = await resolveTableInvoiceNumber(
    r._docId, (r as any).invoiceNumber,
    `${billBase}-${prevCount + 1}`, prevCount > 0,
    { by: captainName, total: Math.round(model.billed), discountPct: model.discountPct || 0, aggregator: aggName, billNumberBase: billBase },
  );
  // Tender lines from persisted settlement fields (mirror of the settle
  // receipt's printTenders), rounding residual absorbed on the last line.
  const tenders: Array<{ method: string; amount: number }> = [];
  if (model.walletPaid > 0) tenders.push({ method: "WALLET", amount: Math.round(model.walletPaid) });
  const savedTenders = (r as any).settlementTenders as Array<{ method: string; amount: number }> | undefined;
  const splits = (r as any).paymentSplits as Array<{ method: string; amount: number }> | undefined;
  const nonWallet = Math.max(0, Math.round(model.billed) - Math.round(model.walletPaid));
  if (nonWallet > 0) {
    if (splits && splits.length > 0) {
      for (const s of splits) tenders.push({ method: (s.method || "").toUpperCase(), amount: Math.round(s.amount) });
    } else {
      const modes = (r.paymentMode || "PAID").toUpperCase().split("+").map(m => m.trim()).filter(m => m !== "WALLET" && m !== "PREPAID");
      tenders.push({ method: modes.length === 1 ? modes[0] : "UNALLOCATED", amount: nonWallet });
    }
  }
  if (savedTenders?.length && savedTenders.every(t => Number.isFinite(t.amount) && t.amount >= 0) &&
      Math.abs(savedTenders.reduce((sum, t) => sum + t.amount, 0) - model.billed) <= 1) {
    tenders.splice(0, tenders.length, ...savedTenders.map(t => ({ method: t.method, amount: t.amount })));
  }
  if (tenders.length > 0) {
    const tSum = tenders.reduce((s, t) => s + t.amount, 0);
    const delta = Math.round(model.billed) - tSum;
    if (delta !== 0) tenders[tenders.length - 1].amount += delta;
  }
  const cgst = Math.round(model.tax / 2);
  const sgst = Math.round(model.tax) - cgst;
  const printedOk = await printBill({
    tableId: r.tableId, reservationId: r._docId, floorLabel: r.floorLabel,
    customerName: r.customerName, partySize: (r as any).partySize, staff: captainName,
    items: printItems,
    amounts: {
      subtotal: model.subtotal, serviceCharge: model.serviceCharge,
      cgst, sgst,
      discount: model.discount, roundOff: 0, total: Math.round(model.billed),
      discountPct: model.discountPct || 0,
    },
    paymentMethod: r.paymentMode ? r.paymentMode.toUpperCase() : "PAID",
    tenders: tenders.length > 0 ? tenders : undefined,
    billNumber, isDuplicate, tabletFloor: floor,
    reprintReason: reprintReason || undefined,
    reprintApprovedBy: reprintApprovedBy || undefined,
  });
  if (printedOk) {
    // 🆕 2026-08-01 — 90s watchdog on the settled bill paper (same as KOTs).
    if (typeof printedOk === "string") {
      scheduleStuckBillAlert(printedOk, r.tableId, billNumber, r.customerName);
    }
    await centeredAlert("🖨 SETTLED BILL SENT TO PRINTER", `${r.tableId || ""} · ₹${Math.round(model.billed)} · ${isDuplicate ? "DUPLICATE copy" : "Invoice " + billNumber}`, "success", true);
  } else {
    await centeredAlert("BILL MAY NOT HAVE PRINTED", "Check the printer and try again.", "error", true);
  }
}

// 🆕 2026-07-23 (owner) — "captain name on the table itself". Derives WHO is
// handling a table from data that's already stamped on the doc: the LATEST
// round's activatedBy (last PRINT KOT) → any round's placedBy → createdBy
// (walk-in creator). Shows the moment a captain creates the table or fires a
// KOT — no need to wait for the bill settle. Display-only, never feeds money.
function handlingCaptainOf(r: HodTableReservation): string {
  const rounds = (r.tabRounds || []) as Array<{ activatedBy?: string; placedBy?: string }>;
  for (let i = rounds.length - 1; i >= 0; i--) {
    const by = (rounds[i].activatedBy || "").trim();
    // customer self-orders can carry "customer"/"wallet" style stamps — skip those
    if (by && !/customer|wallet|self/i.test(by)) return by;
  }
  for (let i = rounds.length - 1; i >= 0; i--) {
    const by = (rounds[i].placedBy || "").trim();
    if (by && !/customer|wallet|self/i.test(by)) return by;
  }
  return String((r as { createdBy?: string }).createdBy || "").trim();
}

function TableCard({ r, captainName, playAlert, existingTables, allReservations, isPastDate, canSettle = true, canWalletScan, onSeatAnother }: {
  r: HodTableReservation; captainName: string; playAlert: (u: boolean) => void; existingTables: string[]; allReservations: HodTableReservation[]; isPastDate?: boolean;
  /** 🆕 2026-06-25 (Khushi) — when FALSE, this captain may only NOTIFY a
   *  supervisor to settle; the Settle Bill button + mark-paid flow are blocked.
   *  Defaults TRUE so any caller that hasn't threaded the prop keeps old behavior. */
  canSettle?: boolean;
  /** 🆕 2026-07-02 (Khushi) — WALLET-SCAN-ONLY tier: TRUE opens Settle Bill in
   *  wallet-redemption-only mode when canSettle is FALSE. Defaults to canSettle. */
  canWalletScan?: boolean;
  /** 🆕 2026-06-25 (Khushi) — opens the Seat Walk-In / Create Table modal
   *  pre-filled with THIS table id, so the captain can create a fresh booking
   *  for the same table's next time slot straight from the detail view. */
  onSeatAnother?: (tableId: string) => void;
}) {
  const [notified, setNotified] = useState(false);
  const [editRound, setEditRound] = useState<{ round: HodTabRound; index: number; voidApproved?: boolean } | null>(null);
  const [showPaid, setShowPaid] = useState(false);
  const [showAddOrder, setShowAddOrder] = useState(false);
  const [showReassign, setShowReassign] = useState(false);
  const [showVoidBill, setShowVoidBill] = useState(false);
  // 🆕 2026-05-20 (Khushi) — bill preview state. Captain sees the EXACT bill
  // before the printer fires. CANCEL → nothing printed, no bill # consumed,
  // no audit row. CONFIRM → existing recordBillPrint + printBill flow.
  const [previewBill, setPreviewBill] = useState<null | {
    items: HodOrderItem[]; subtotal: number; discountPct: number; discountAmt: number;
    afterDiscount: number; scAmt: number; scOn: boolean; scRatePct: number; cgst: number; sgst: number; taxAmt: number;
    finalAmount: number; aggName: string; floor: TabletFloor; isReprint: boolean;
    reprintNumber: number; stale: boolean;
  }>(null);
  const [busy, setBusy] = useState("");
  // 🆕 2026-06-26 (Khushi) — in-app Gumroad notice for KOT print result. Replaces
  // the native browser alert() (which showed an ugly "embedded page says…" popup).
  // kind drives the accent color (ok = teal, warn = red).
  const [kotNotice, setKotNotice] = useState<{ kind: "ok" | "warn"; title: string; lines: string[] } | null>(null);
  // ⚡ 2026-06-25 — OPTIMISTIC BILL-PRINTED LOCK. recordBillPrint now persists in
  // the BACKGROUND so the chit prints instantly, which means live r.billPrintCount
  // can lag a few seconds. The post-bill source/discount lock + Mark-Paid gate
  // must NOT open during that lag, so we flip this local flag the instant a bill
  // prints on THIS tablet and treat it as "bill printed" alongside billPrintCount.
  const [justPrintedBill, setJustPrintedBill] = useState(false);
  const lastPrintAtRef = useRef(0);
  // 🆕 (Khushi) — Service Charge toggle on the PRINT BILL preview. Defaults ON
  // (prior behavior: the print path always applied SC). Captain can waive SC
  // before the chit fires; the preview totals + printed paper recompute live.
  // Paper-only — the Settle Bill (Mark Paid) modal keeps its OWN SC toggle where
  // the money is actually collected/gated, so waiving here does not settle money.
  const [printScOn, setPrintScOn] = useState(true);
  // 🆕 2026-07-12 (owner) — 10% / 5% service-charge rate on the PRINTED bill
  // (some guests demand 5%). Mirrors the printScOn toggle pattern.
  const [printScRate, setPrintScRate] = useState<10 | 5>(10);
  const [qrFallback, setQrFallback] = useState<{ url: string; reason: string } | null>(null);
  // 🍳 2026-05-21 — KDS ready items for THIS table. Chef bumps in Kitchen Mode
  // → these populate within 1s → green banner below pulses with chime so
  // captain serves hot. Filter from the global ready stream (single Firestore
  // listener for the whole captain dashboard via dedup at SDK level).
  const [readyKDSAll, setReadyKDSAll] = useState<HodKDSItem[]>([]);
  useEffect(() => {
    const unsub = subscribeToReadyKDSItems(setReadyKDSAll);
    return () => unsub();
  }, []);
  const readyKDSForThisTable = useMemo(
    () => readyKDSAll.filter((it) => it.reservationId === r._docId),
    [readyKDSAll, r._docId]
  );
  // Soft chime when ready count transitions 0 → N (uses captain's existing
  // playAlert helper so we get the same audio behavior as waiter calls).
  const prevReadyCountRef = useRef(0);
  useEffect(() => {
    if (readyKDSForThisTable.length > prevReadyCountRef.current && prevReadyCountRef.current === 0) {
      try { playAlert(false); } catch {}
    }
    prevReadyCountRef.current = readyKDSForThisTable.length;
  }, [readyKDSForThisTable.length, playAlert]);
  // 🆕 2026-05-20 (Khushi spec) — captain always needs a way to share the
  // wallet/menu link in case Meta WhatsApp delivery fails. This opens a
  // local QR popup with the hodclub.in/?wallet=<ref> URL the customer can
  // scan or the captain can copy/share via the device share sheet.
  // Fallback layers: copy-link button + WhatsApp deep-link button.
  const [shareWalletQr, setShareWalletQr] = useState(false);
  const [aggOpen, setAggOpen] = useState(false);
  const [customDiscInput, setCustomDiscInput] = useState<string>(() =>
    String(r.aggregatorDiscount ?? getAggregatorDiscount(r.aggregator || r.source || "inhouse"))
  );

  const pending = (r.tabRounds || []).filter((rd) => isLivePreparingRound(rd)).length;
  const billReq = r.paymentStatus === "bill_requested";
  // ── 2026-05-20 — COVER+TABLE LINKED WALLET (Khushi spec) ──
  // Door girl's "💰 ACTIVATE COVER + TABLE" path writes linkedCoverDocId on
  // this reservation. We live-subscribe to that cover doc so the badge
  // shows the LIVE balance (auto-updates if customer also redeems at GF
  // bar). Fallback: linkedCoverInitial if the live subscription hasn't
  // fired yet or the cover doc is unreadable.
  const [linkedCover, setLinkedCover] = useState<HodCover | null>(null);
  useEffect(() => {
    if (!r.linkedCoverDocId) { setLinkedCover(null); return; }
    const u = subscribeToCoverById(r.linkedCoverDocId, setLinkedCover);
    return () => u();
  }, [r.linkedCoverDocId]);
  const linkedCoverBalance = linkedCover ? (linkedCover.coverBalance || 0) : (r.linkedCoverInitial || 0);
  const linkedCoverActive = !!r.linkedCoverDocId && !r.linkedCoverPending && linkedCoverBalance > 0;
  const linkedCoverEmpty = !!r.linkedCoverDocId && !r.linkedCoverPending && linkedCoverBalance <= 0;
  // 🔒 2026-07-12 (Khushi — "Send Menu sends OLD invalid wallet link") — every
  // wallet URL must carry &s=<walletSecret> or hodclub.in rejects it. linkedCover
  // only loads when the door stamped linkedCoverDocId (COVER+TABLE flow);
  // captain-created / walk-in tables (HODTAB… refs) HAVE a cover doc but no
  // linkedCoverDocId, so the secret was missing and SEND MENU / SHARE WALLET QR
  // built a bare ?wallet=<ref> URL. Fallback: resolve the cover doc BY REF (same
  // pattern as the settle-bill resolver) purely to pull its walletSecret.
  const [refCoverSecret, setRefCoverSecret] = useState<string>("");
  useEffect(() => {
    let cancelled = false;
    setRefCoverSecret("");
    if (r.linkedCoverDocId) return () => { cancelled = true; }; // linkedCover subscription already carries the secret
    const candidate = r.linkedCoverRef || r.bookingRef || "";
    if (!candidate) return () => { cancelled = true; };
    getCoverByRef(candidate)
      .then((cv) => { if (!cancelled && cv?.walletSecret) setRefCoverSecret(cv.walletSecret); })
      .catch(() => { /* no cover yet — sendWhatsApp re-resolves after minting */ });
    return () => { cancelled = true; };
  }, [r.linkedCoverDocId, r.linkedCoverRef, r.bookingRef]);
  // The master table reservation is the credential authority because its
  // secret may already be present in a customer link sent before activation.
  const knownWalletSecret = r.walletSecret || linkedCover?.walletSecret || refCoverSecret;
  // 💰 READ-COST 2026-06-28 (Khushi) — the Zomato orphan-payment AUTO-POLL was
  // REMOVED. It ran an unbounded `aggregatorBookings WHERE source==zomato AND
  // status==pending-booking` scan per unpaid Zomato table, per tablet, every
  // 3min — the #2 Firestore read culprit (~324k reads / 30d). Zomato collects
  // payment on its OWN platform, so the captain now simply verifies it and taps
  // "Paid by Zomato" in the Settle flow (existing aggregator settle path). The
  // PAID badge then flips from the reservation's own paymentStatus, which is
  // already on the live listener → ZERO extra reads, no background scanning.
  const paid = r.paymentStatus === "paid";
  // 🆕 2026-06-07 (Khushi) — a table booked online with a PREPAID COVER carries
  // paymentStatus:"paid" from the cover deposit while its FOOD TAB is still OPEN
  // (the guest keeps self-ordering). `paid` above stays true so the cover-PAID
  // badge/display is unchanged, but ordering/settlement ACTIONS must key off the
  // TRUE settlement stamp (markTablePaid writes paymentMode/paidAt) — otherwise
  // the captain can't ADD ORDER or SETTLE the real food bill.
  const billSettled = isTableBillSettled(r);
  // V3 2026-05-10 — `voided` reflects a Manager-PIN-gated bill void (customer
  // refused/walked out/etc). When true: hide payment + edit actions, show a
  // loud red badge, and only allow Release Table (which archives + clears).
  const voided = (r as any).status === "voided";
  // 🔴 2026-05-07 — show CLEAN SUBTOTAL on the table card (items × qty),
  // NOT the stored grandTotal. SC + GST get applied at Mark Paid time only,
  // matching restaurant convention where the customer sees a clean bill
  // and tax is added on payment. Wallets/covers (door/bar mode) are
  // unaffected — they remain cash-and-carry with per-item tax baked in.
  const tabTotal = (r.tabRounds || []).reduce(
    (s, rd) => s + (rd.items || []).reduce((ss, it) => ss + (it.p || 0) * (it.qty || 0), 0),
    0
  );
  // 🆕 2026-07-22 (owner: "no leakage at all") — STALE UNSETTLED table: this
  // table's own operational night is over but money is still open. Freeze
  // everything except the settlement exits (Settle Bill / BILL DUE / NC with
  // manager) — no Send Menu, no Edit Order, no Reassign. Release was already
  // hard-blocked for unpaid tabs (2026-07-02) with NO manager-PIN escape.
  const staleUnsettled = !billSettled && !voided && tabTotal > 0 && !!r.date && r.date < getOperationalNightStr();
  // 🔴 2026-05-20 (Khushi Bug 3+4) — DISPLAY-ONLY tax-inclusive total for the
  // table card. The raw `tabTotal` above stays untouched (used by anti-fraud
  // caps, discount math, reports). `tabTotalInclusive` is shown on the card
  // header so captain ₹X = customer wallet ₹X = bar screen ₹X from the
  // moment the order is placed (instead of only matching at Mark-Paid).
  const tabTotalInclusive = (() => {
    const allItems = (r.tabRounds || []).flatMap((rd) => rd.items || []);
    if (!allItems.length) return 0;
    return computeHodBreakdown(allItems).grandTotal;
  })();
  const aggName = r.aggregator || r.source || "inhouse";
  const aggDiscount = r.aggregatorDiscount ?? getAggregatorDiscount(aggName);
  // Guard against a pathological stored NaN so the badge never renders "NaN%".
  const safeAggDiscount = Number.isFinite(Number(aggDiscount)) ? Number(aggDiscount) : 0;
  const aggLabel = AGGREGATOR_OPTIONS.find((a) => a.value === aggName)?.label || aggName;
  const isAgg = aggName !== "inhouse";
  // 🆕 2026-06-12 v3.267 (Khushi) — flag an IN-HOUSE discount applied to an
  // AGGREGATOR booking. Aggregator bills normally print at the FULL menu price
  // (the platform takes its commission separately), so an in-house ₹-off is
  // unusual and means the amount actually collected is BELOW the menu total —
  // exactly the FD7 case (SWIGGY 0% booking, settled by card with a 10% house
  // discount → menu ₹1161 but collected ₹1045). Detected via a captain-modified
  // discount % OR a persisted discountAmount on a settled aggregator table.
  const inhouseDiscPct = r.discountPercent || 0;
  // 🆕 2026-07-15 — exclude platform-tender settles (they stamp aggregatorNetAmount):
  // under the pre-tax model their discountAmount is the NORMAL platform discount.
  const inhouseDiscOnAgg = isAgg && (
    (!!r.discountModifiedByCaptain && inhouseDiscPct > 0) ||
    (r.paymentStatus === "paid" && (r.discountAmount || 0) > 0 &&
      (r as any).aggregatorNetAmount === undefined)
  );

  const borderColor = billReq
    ? "#FF5733"
    : pending > 0
      ? "#000"
      // 2026-05-20 — gold glow on tables with an active linked wallet so the
      // captain spots them at a glance walking up to the floor.
      : linkedCoverActive
        ? "#000"
        // 🆕 2026-06-03 v3.203 (Khushi) — the detail card sits on the now-light
        // beige backdrop; an idle/arrived table used to fall through to a WHITE
        // border (invisible on light). Default to solid #000 so the card always
        // has a clear black frame.
        : "#000";

  const handleArrive = async () => {
    if (!(await centeredConfirm("MARK ARRIVED", `Mark ${r.customerName || "this guest"} as arrived?`, "YES", "CANCEL", true))) return;
    setBusy("arrive");
    try {
      await markGuestArrived(r._docId, r.bookingRef, captainName);
      // 🔴 2026-05-18 (Khushi CRITICAL bug) — Captain arrival MUST mint the cover
      // doc for ALL non-inhouse sources (WhatsApp bot, Zomato/Swiggy/EazyDiner),
      // otherwise the customer wallet page at hodclub.in/?wallet=<ref> stays
      // locked on "will be activated when you arrive" because checkedIn /
      // coverActivated are never set. Mint is IDEMPOTENT (returns existing doc),
      // so we run it even on a re-tap or already-arrived row — guarantees the
      // wallet unlocks NO MATTER WHAT (independent of WhatsApp).
      if (r.bookingRef) {
        const src = (r.aggregator || (r as any).source || "inhouse").toLowerCase();
        if (src !== "inhouse") {
          try {
            await ensureCoverForAggregatorArrival({
              bookingRef: r.bookingRef,
              name: r.customerName || "",
              phone: (r as any).phone || (r as any).customerPhone || "",
              source: src,
              partySize: r.partySize,
              tableId: r.tableId,
              tableReservationDocId: r._docId,
              walletSecret: r.walletSecret,
              staffName: captainName,
            });
          } catch (e) { console.warn("[captain] cover mint on arrive failed", e); }
        }
      }
    } catch {}
    setBusy("");
  };

  // 🔴 2026-05-13 — Khushi: Print KOT must NOT mark the round as served.
  // It only flips the round to "activated" (Ready to Serve) so the kitchen
  // sees the chit; the captain comes back and presses "Mark Served"
  // (handleMarkServed below) once food has actually reached the table.
  const handleMarkServed = async (roundIdx: number) => {
    setBusy(`served-${roundIdx}`);
    try { await markRoundServed(r._docId, roundIdx, r.bookingRef); } catch {}
    setBusy("");
  };

  // 🆕 2026-06-30 (Khushi) — UNDO MARK SERVED. A captain who taps "Mark Served"
  // too early (food not actually out yet) had no way back — the round was stuck
  // on "served". This flips it back served → activated (Ready to Serve) by
  // reusing markRoundActivated (the SAME flip Print KOT uses), which mirrors to
  // the customer wallet too. Display-only (no money / no reprint). Fail-open.
  const handleUndoMarkServed = async (roundIdx: number) => {
    setBusy(`undo-served-${roundIdx}`);
    try { await markRoundActivated(r._docId, roundIdx, captainName, r.bookingRef); } catch {}
    setBusy("");
  };

  // 🆕 2026-08-01 (owner) — TRANSFER ROUND TO ANOTHER TABLE ("punched FD5,
  // meant FD16"). Manager-gated (moves value between tables → same trust bar
  // as voids). NO new KOT is printed — the kitchen/bar already has the chit;
  // the original KOT record is re-pointed to the destination table instead,
  // so the audit tally stays clean and NO duplicate KOT is ever logged. GST:
  // the invoice is built from the destination table at settle, so it lands
  // right automatically.
  const [transferIdx, setTransferIdx] = useState<number | null>(null);
  const [transferFloor, setTransferFloor] = useState<TabletFloor>("first");
  // 🆕 2026-08-02 (owner) — item tick boxes: which item indexes move. All
  // ticked (default) = whole-round transfer; some unticked = partial split.
  const [transferSel, setTransferSel] = useState<Set<number>>(new Set());
  const handleTransferRound = async (roundIdx: number, dest: HodTableReservation) => {
    if (busy) return;
    const round = (r.tabRounds || [])[roundIdx];
    if (!round || !dest._docId) return;
    const allItems = round.items || [];
    const selIdxs = allItems.map((_, i) => i).filter((i) => transferSel.has(i));
    if (!selIdxs.length) { await centeredAlert("NOTHING SELECTED", "Tick at least one item to transfer.", "info", true); return; }
    const isPartial = selIdxs.length < allItems.length;
    const selItems = selIdxs.map((i) => allItems[i]);
    const value = selItems.reduce((s, it) => s + (it.p || 0) * (it.qty || 0), 0);
    const ok = await requireManagerApproval(
      `TRANSFER ${isPartial ? `${selIdxs.length} of ${allItems.length} items from Round` : "Round"} ${round.roundNum || roundIdx + 1} (₹${value}) from ${r.tableId} → ${dest.tableId}\n` +
      `Items: ${selItems.map((it) => `${it.qty}× ${it.n}`).join(", ")}\n\n` +
      `The kitchen/bar chit already printed — NO new KOT will print. ${isPartial ? "The rest of the round stays on " + r.tableId + "." : ""} The order simply bills on ${dest.tableId}.`,
      { by: captainName, tableId: r.tableId, amount: value },
    );
    if (!ok) return;
    setBusy(`transfer-${roundIdx}`);
    try {
      const res = await transferRoundToTable(r._docId, roundIdx, dest._docId, captainName,
        // identity guard: move the round AS THE CAPTAIN SAW IT, or abort loudly
        { roundNum: round.roundNum, placedAt: round.placedAt },
        isPartial ? { idxs: selIdxs, expectedItems: selItems.map((it) => ({ n: it.n, qty: it.qty || 0, p: it.p || 0 })) } : undefined);
      setTransferIdx(null);
      await centeredAlert(
        "⇄ " + (res.partial ? "ITEMS TRANSFERRED" : "ROUND TRANSFERRED"),
        `${r.tableId} → ${res.destTableId} · ₹${value}\n` +
        (res.partial
          ? "The rest of the round stayed here. The kitchen chit is unchanged — the audit tally understands the split, no false alarms."
          : res.kotRestamped
            ? "KOT record moved with it — audit & GST stay clean, no duplicate KOT."
            : "Note: the KOT record could not be re-pointed (it may not be printed yet, or network blip) — the Audit page may show this round under the old table."),
        "success", true,
      );
    } catch (e) {
      await centeredAlert("TRANSFER FAILED", e instanceof Error ? e.message : "Could not transfer — try again.", "error", true);
    }
    setBusy("");
  };

  const kotSendLocks = useRef(new Set<number>());
  const checkComboRound = (round: HodTabRound, reprint = false) => {
    if (!round.items?.some(incompleteCombo)) return true;
    setKotNotice({ kind: "warn", title: `Round ${round.roundNum} · Incomplete combo`,
      lines: reprint
        ? ["Reprint stopped. Verify the original choices with the captain. Do not punch another order."]
        : ["KOT not sent. Edit this round.", comboCorrection] });
    return false;
  };
  const handleServe = async (roundIdx: number, reprint = false) => {
    if (isPastDate) { setKotNotice({ kind: "warn", title: "⏪ Past night", lines: ["Can't print KOT on a past night.", "Switch the date to tonight first."] }); return; }
    // ⚡ 2026-06-25 — FULLY OPTIMISTIC KOT. The round we're printing is already in
    // the live `r.tabRounds` prop, so we don't need to read it back. markRoundActivated
    // (a getDoc + updateDoc + customer-wallet mirror) and printKOT (an addDoc) all
    // resolve only on SERVER ack — awaiting them stacked 2-3 round-trips and stalled
    // the chit 7-30s on the preview proxy / shaky venue wifi. Both are DISPLAY/print
    // writes (no money): the status flip + chit are queued durably the instant we call
    // them, so we fire-and-forget and confirm to the captain immediately.
    const round = (r.tabRounds || [])[roundIdx];
    if (!round) return;
    if (busy === `serve-${roundIdx}` || kotSendLocks.current.has(roundIdx)) return;
    if (!checkComboRound(round, reprint)) return;
    kotSendLocks.current.add(roundIdx);
    // A lock covers both the dialog and the async send, including rapid taps.
    window.setTimeout(() => kotSendLocks.current.delete(roundIdx), 30000);
    let printNonce: string | undefined;
    if (reprint) {
      if (!(await centeredConfirm("REPRINT KOT", "This creates another paper copy. Do NOT prepare these items again. Continue?", "REPRINT", "CANCEL", true))) {
        kotSendLocks.current.delete(roundIdx); return;
      }
      printNonce = crypto.randomUUID();
    }
    setBusy(`serve-${roundIdx}`);
    // Derive floor from TABLE ID, not tablet localStorage — matches bill logic
    // and BarMode. Captain may use any tablet; routing must follow the table.
    const tableFloor: TabletFloor = tableFloorForId(r.tableId);
    const floorName = tableFloor === "ground" ? "GROUND FLOOR"
      : tableFloor === "rooftop" ? "ROOFTOP"
      : "FIRST FLOOR";
    const dests = kotDestinationLabels(round.items || [], tableFloor);
    // 🔴 2026-07-17 (owner: DOUBLE-KOT fix) — the status flip used to be fully
    // fire-and-forget with NO idempotency: two tablets both seeing the round
    // un-sent both printed a chit (Jul-16 FD2 round 7, two captains, 1 min
    // apart). Now, when THIS tablet believes the round is still "preparing",
    // we AWAIT the guarded flip (onlyIfPreparing) — if another tablet already
    // activated it we show WHO sent it and print NOTHING. Fail-open on
    // timeout/error (~6s): paper priority beats a second chit risk. A round the
    // tablet already SEES as activated keeps the legacy path (deliberate reprint).
    if (!reprint && round.status === "preparing") {
      let won = true; let by = ""; let at = "";
      try {
        const res = await Promise.race([
          markRoundActivated(r._docId, roundIdx, captainName, r.bookingRef, true),
          new Promise<Awaited<ReturnType<typeof markRoundActivated>>>((_, rej) =>
            setTimeout(() => rej(new Error("slow")), 6000)),
        ]);
        if (res.alreadyActivated) { won = false; by = res.activatedBy || "another captain"; at = res.activatedAt || ""; }
      } catch (e) { console.warn("[serve] guarded markRoundActivated slow/failed — printing anyway", e); }
      if (!won) {
        const when = at ? new Date(at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "";
        setKotNotice({ kind: "warn", title: "⚠ KOT ALREADY SENT", lines: [
          `Round ${round.roundNum} was already sent by ${by}${when ? ` at ${when}` : ""}.`,
          "No second chit was printed.",
        ] });
        window.setTimeout(() => setBusy(""), 1500);
        return;
      }
    }
    // Fire the chit in the background; only a genuine async failure pops a notice.
    const kotP = printKOT({
      tableId: r.tableId, floorLabel: r.floorLabel, customerName: r.customerName,
      customerPhone: (r as any).customerPhone || (r as any).phone,
      bookingRef: r.bookingRef, reservationId: r._docId,
      printNonce,
      staff: captainName, roundNum: round.roundNum, items: round.items, roundTotal: round.roundTotal,
      tabletFloor: tableFloor, roundNote: round.note,
      punchedBy: round.placedBy || captainName, punchedAt: round.placedAt,
    });
    kotP.then((ok) => {
      if (!ok) setKotNotice({ kind: "warn", title: "⚠ KOT may not have printed", lines: ["Check the printer or tap PRINT KOT again.", `Table floor: ${floorName}`] });
    }).catch(() => {
      setKotNotice({ kind: "warn", title: "⚠ KOT may not have printed", lines: ["Check the printer or tap PRINT KOT again.", `Table floor: ${floorName}`] });
    });
    // 🆕 2026-07-31 — stuck-KOT probe: alert if any destination never prints.
    scheduleStuckKotAlert(kotP, round.roundNum, r.tableId, r.customerName);
    setKotNotice({ kind: "ok", title: "🖨 KOT Sent", lines: [`Sent to: ${dests.join(" + ")}`, `Table floor: ${floorName}`, `Table ${r.tableId}`] });
    // Cooldown clear: block impatient double-taps, re-enable for a deliberate retry.
    window.setTimeout(() => setBusy(""), 4000);
  };

  const handleServeAll = async () => {
    if (isPastDate) { setKotNotice({ kind: "warn", title: "⏪ Past night", lines: ["Can't print KOT on a past night.", "Switch the date to tonight first."] }); return; }
    const pendingIdxs = (r.tabRounds || [])
      .map((rd, i) => ({ rd, i }))
      .filter(({ rd }) => isLivePreparingRound(rd) || rd.status === "activated")
      .map(({ i }) => i);
    if (pendingIdxs.length === 0) return;
    if (busy === "serve-all") return;
    // Check before activating ANY round; never partially send a batch on validation failure.
    if (pendingIdxs.some(idx => {
      const rd = r.tabRounds![idx];
      return isLivePreparingRound(rd) && !checkComboRound(rd);
    })) return;
    setBusy("serve-all");
    // Derive floor from TABLE ID, not tablet localStorage — matches bill logic
    // and BarMode. Captain may use any tablet; routing must follow the table.
    const tableFloor: TabletFloor = tableFloorForId(r.tableId);
    const floorName = tableFloor === "ground" ? "GROUND FLOOR"
      : tableFloor === "rooftop" ? "ROOFTOP"
      : "FIRST FLOOR";
    // ⚡ 2026-06-25 — FULLY OPTIMISTIC (same reasoning as handleServe). Fire every
    // round's status flip + chit in the background and confirm immediately. The
    // rounds are already in the live `r.tabRounds` prop, so no read-back is needed;
    // both writes are display/print only (no money) and queue durably the instant
    // they're called. A genuine async print failure pops a per-round notice.
    const sentItems: HodOrderItem[] = [];
    let sentCount = 0;
    let skippedCount = 0; let skippedBy = "";
    // 🔴 2026-07-17 (owner: DOUBLE-KOT fix) — SEND ALL used to re-flip AND
    // re-print rounds already in "activated" (KOT already printed, possibly
    // by ANOTHER captain's tablet) — the second source of duplicate chits.
    // Now every round goes through the guarded flip: only the tablet that
    // WINS the preparing→activated transition prints. Already-activated
    // rounds are skipped and counted in the notice. Fail-open on timeout.
    // All guarded flips run IN PARALLEL (one shared 6s deadline, not 6s per
    // round) so a slow network can't serialize SEND ALL into a long stall.
    const guardResults = await Promise.all(pendingIdxs.map(async (idx) => {
      try {
        const res = await Promise.race([
          markRoundActivated(r._docId, idx, captainName, r.bookingRef, true),
          new Promise<Awaited<ReturnType<typeof markRoundActivated>>>((_, rej) =>
            setTimeout(() => rej(new Error("slow")), 6000)),
        ]);
        return { idx, won: !res.alreadyActivated, by: res.activatedBy || "" };
      } catch (e) {
        console.warn("[serveAll] guarded markRoundActivated slow/failed — printing anyway", e);
        return { idx, won: true, by: "" };
      }
    }));
    for (const g of guardResults) {
      const idx = g.idx;
      const round = (r.tabRounds || [])[idx];
      if (!round) continue;
      if (!g.won) { skippedCount++; skippedBy = g.by || skippedBy; continue; }
      sentCount++;
      sentItems.push(...(round.items || []));
      const kotP = printKOT({
        tableId: r.tableId, floorLabel: r.floorLabel, customerName: r.customerName,
        customerPhone: (r as any).customerPhone || (r as any).phone,
        bookingRef: r.bookingRef, reservationId: r._docId,
        staff: captainName, roundNum: round.roundNum, items: round.items, roundTotal: round.roundTotal,
        tabletFloor: tableFloor, roundNote: round.note,
        punchedBy: round.placedBy || captainName, punchedAt: round.placedAt,
      });
      kotP.then((ok) => {
        if (!ok) setKotNotice({ kind: "warn", title: "⚠ KOT may not have printed", lines: [`Round ${round.roundNum} — retry that round if needed.`, `Table floor: ${floorName}`] });
      }).catch(() => {
        setKotNotice({ kind: "warn", title: "⚠ KOT may not have printed", lines: [`Round ${round.roundNum} — retry that round if needed.`, `Table floor: ${floorName}`] });
      });
      // 🆕 2026-07-31 — stuck-KOT probe per round (SEND ALL).
      scheduleStuckKotAlert(kotP, round.roundNum, r.tableId, r.customerName);
    }
    const dests = kotDestinationLabels(sentItems, tableFloor);
    if (sentCount === 0 && skippedCount > 0) {
      setKotNotice({ kind: "warn", title: "⚠ KOTs ALREADY SENT", lines: [
        `All ${skippedCount} round${skippedCount > 1 ? "s were" : " was"} already sent${skippedBy ? ` (by ${skippedBy})` : ""}.`,
        "No chits were printed.",
      ] });
    } else {
      setKotNotice({ kind: "ok", title: `🖨 ${sentCount} KOT${sentCount > 1 ? "s" : ""} Sent`, lines: [
        `Sent to: ${dests.join(" + ")}`, `Table floor: ${floorName}`, `Table ${r.tableId}`,
        ...(skippedCount > 0 ? [`⚠ ${skippedCount} round${skippedCount > 1 ? "s" : ""} skipped — already sent${skippedBy ? ` by ${skippedBy}` : ""}.`] : []),
      ] });
    }
    // Cooldown clear: keep the button locked briefly so an impatient double-tap
    // can't enqueue duplicate chits, but re-enable for a deliberate retry.
    window.setTimeout(() => setBusy(""), 4000);
  };

  const handleRelease = async () => {
    // 🔴 2026-05-13 (Khushi) — Bill MUST be printed before release.
    // Catches the new edge case introduced by Pay-Online: customer pays
    // via wallet, "Mark Paid" disappears (correctly), but captain could
    // previously skip Print Bill and release the table immediately —
    // leaving the guest without a paper bill and the venue without an
    // archived printed copy. Hard block; cannot be confirmed past.
    // Empty tables (no items) are still releasable so genuine no-shows
    // / accidental seatings don't get stuck.
    // 🆕 2026-07-02 (Khushi, TVIP7 live) — a Manager-PIN VOIDED bill (customer
    // refused / walked out) means there is nothing left to print, reprint or
    // collect: the void itself is the audited terminal state (billVoidLog +
    // Live Monitor leakage). Release must be allowed — that's the WHOLE point
    // of the voided state ("only allow Release Table"). Skip the print /
    // stale / unpaid gates when voided; the release confirm still applies.
    const printed = (r.billPrintCount || 0) > 0;
    const hasItems = !voided && (tabTotal > 0 || (r.tabRounds || []).length > 0);
    if (hasItems && !printed) {
      await centeredAlert("BILL NOT PRINTED YET", `Print the bill first, then release ${r.tableId}.\n\n(Tap "🖨 Print Bill" above.)`, "error", true);
      return;
    }
    // Reprint required (items changed since last bill)? Same hard block —
    // the printed paper must reflect the final order.
    if (hasItems && r.billStale) {
      await centeredAlert("ITEMS CHANGED SINCE LAST BILL", `Reprint the bill before releasing ${r.tableId}.`, "error", true);
      return;
    }
    const preparingRounds = (r.tabRounds || []).filter(rd => isLivePreparingRound(rd)).length;
    if (preparingRounds > 0) {
      if (!(await centeredConfirm(`${preparingRounds} ROUND(S) STILL PREPARING`, "These kitchen orders will be lost if you release now.\n\nRelease anyway?", "Release anyway", "Cancel", true))) return;
    }
    // 🔴 2026-07-02 (Khushi, live incident — Pranav released FD16 with ₹630
    // still to collect after a ₹100 wallet redemption): an UNPAID tab is a
    // HARD BLOCK, no "Release unpaid" escape. Settle the bill first (any
    // tender / wallet / COMP / BILL DUE all mark it settled). Empty tables
    // (no items) are still releasable so no-shows don't get stuck.
    // A printed bill is permanent money evidence even if the live rounds/totals
    // were later cleared. Never let a zeroed card release that invoice without
    // a terminal payment/void/NC/Owner classification.
    const hasUnpaid = !voided && !billSettled && (tabTotal > 0 || printed);
    if (hasUnpaid) {
      await centeredAlert(
        "❌ UNPAID TAB: ₹" + tabTotal.toLocaleString("en-IN"),
        `This table CANNOT be released until the bill is settled.\n\nCollect payment via Settle Bill (cash / card / UPI / wallet), or use COMP / BILL DUE with manager approval — then release.`,
        "error", true,
      );
      return;
    }
    const ok = await centeredConfirm("RELEASE TABLE", `Release ${r.tableId} for new guests?`, "Release", "Cancel", true);
    if (!ok) return;
    setBusy("release");
    // 🔴 2026-05-13 v3 (Khushi clarification) — the thank-you message is
    // for the CUSTOMER's wallet, not the captain. The captain side stays
    // silent on success (table just disappears from the list, which is
    // the expected feedback). releaseTable now writes a marker doc to
    // `releasedReservations/{bookingRef}` so the customer's wallet shows
    // "🙏 Thank you for visiting" on next refresh. Errors still surface.
    try {
      await releaseTable(r._docId, r, captainName);
      // Best-effort: drop any pending settle-request flag so it can't linger as
      // a phantom row if the table was released without a normal settle pass.
      // (Release deletes the doc, so the list drops it anyway — this is belt &
      // braces, fire-and-forget, fail-open.)
      try { clearSettleRequest(r._docId); } catch {}
    } catch (e: any) {
      await centeredAlert("RELEASE FAILED", e?.message || String(e), "error", true);
    }
    setBusy("");
  };

  // 🆕 2026-05-20 (Khushi) — split into TWO steps:
  //   1. openBillPreview() — compute totals, open preview modal (NO print, NO Firestore write).
  //   2. confirmAndPrint() — fired by the modal's CONFIRM button; runs the original
  //      recordBillPrint + printBill path.
  // 🛟 FALLBACK: if the preview modal crashes for any reason, captain still has the
  // "🖨 PRINT WITHOUT PREVIEW" link inside the modal that bypasses preview and prints
  // directly (same as old behavior).
  const computeBillSnapshot = (scOnOverride?: boolean, scRateOverride?: 10 | 5) => {
    const allItems: HodOrderItem[] = ((r.tabRounds || []).flatMap((rd) => rd.items || []) as HodOrderItem[])
      .filter((it) => it && it.qty > 0);
    if (allItems.length === 0) return null;
    const floor: TabletFloor = tableFloorForId(r.tableId);
    const subtotal = allItems.reduce((s, it) => s + (it.p || 0) * (it.qty || 0), 0);
    const aggName = (r as any).aggregator || (r as any).source || "inhouse";
    // 🆕 2026-06-26 (Khushi) — the PRINTED bill for an aggregator booking must show
    // the FULL menu price. The guest/platform is invoiced in full; the platform's
    // commission ("30% off") is a SETTLE-time concept (what the venue collects NET),
    // applied only inside the Settle Bill modal — it must NEVER reduce the printed
    // invoice. So force the print discount to 0 for aggregator bookings. (In-house
    // discounts are also given at settle, never auto on print, so this stays 0.)
    // 🆕 2026-07-15 (owner) — PRE-TAX aggregator discount on the PRINTED bill too:
    // the platform % now reduces the subtotal BEFORE SC/GST (discount-first, same
    // as in-house), so the printed invoice shows the discount line and GST on the
    // discounted value — matching the settle math and the GST report.
    const discountPct: number = aggName !== "inhouse"
      ? ((r as any).aggregatorDiscount ?? getAggregatorDiscount(aggName) ?? 0)
      : 0;
    // 🆕 2026-06-08 — canonical single-final-round grand (see Mark-Paid note) so the
    // PRINTED bill total === the customer wallet === Mark Paid, to the rupee.
    // 🆕 (Khushi) — SC is now toggleable on the print preview (printScOn); defaults
    // ON. scOnOverride lets the toggle recompute the snapshot synchronously before
    // the printScOn state settles.
    const scOn = scOnOverride ?? printScOn;
    const scRatePctSnap = scRateOverride ?? printScRate;
    const bd = computeHodBreakdownAdjusted(allItems, discountPct, scOn, scRatePctSnap / 100);
    const discountAmt = Math.round(bd.discount);
    const afterDiscount = subtotal - bd.discount;
    const scAmt = bd.serviceCharge;
    const taxAmt = bd.gst;
    const cgst = bd.cgst;
    const sgst = bd.sgst;
    const finalAmount = bd.grandTotal;
    const prevCount = r.billPrintCount || 0;
    return {
      items: allItems, subtotal, discountPct, discountAmt, afterDiscount,
      scAmt, scOn, scRatePct: scRatePctSnap, cgst, sgst, taxAmt, finalAmount, aggName, floor,
      isReprint: prevCount > 0, reprintNumber: prevCount + 1, stale: !!r.billStale,
    };
  };

  const handleThermalBill = async (_legacyIsDuplicate?: boolean) => {
    const snap = computeBillSnapshot();
    if (!snap) { setKotNotice({ kind: "warn", title: "Nothing to print", lines: ["This table has no items to put on a bill yet."] }); return; }
    // L6 — debounce/confirm rapid reprints (kept BEFORE the preview opens
    // so captain doesn't accidentally double-fire within 10s).
    const prevCount = (r.billPrintCount || 0) || (justPrintedBill ? 1 : 0);
    const lastAt = Math.max(r.lastBillPrintedAt ? new Date(r.lastBillPrintedAt).getTime() : 0, lastPrintAtRef.current);
    if (prevCount > 0 && Date.now() - lastAt < BILL_REPRINT_DEBOUNCE_MS) {
      const secs = Math.ceil((BILL_REPRINT_DEBOUNCE_MS - (Date.now() - lastAt)) / 1000);
      if (!(await centeredConfirm("REPRINT BILL", `⚠ A bill was just printed ${Math.ceil((Date.now()-lastAt)/1000)}s ago.\n\nReprint anyway? (Wait ${secs}s to skip this prompt.)`, "YES", "CANCEL", true))) return;
    }
    setPreviewBill(snap);
  };

  const confirmAndPrint = async () => {
    const snap = previewBill;
    if (!snap) return;
    // 🛡 2026-05-20 (architect) — FRESHNESS GUARD. If the tab changed between
    // preview-open and confirm (another captain edited a round, kitchen marked
    // served, etc.), the live `r` prop will have moved on via the Firestore
    // subscription. Recompute and compare item signatures + total. On drift,
    // abort with a clear alert and force the captain to re-open preview so
    // the printed paper reflects the current order.
    const fresh = computeBillSnapshot();
    const sig = (s: typeof snap | null) => s ? s.items.map(i => `${i.n}|${i.p}|${i.qty}`).join("§") + `=${s.finalAmount}` : "";
    if (!fresh || sig(fresh) !== sig(snap)) {
      setPreviewBill(null);
      setKotNotice({ kind: "warn", title: "⚠ Bill changed since preview", lines: ["Items or totals were updated.", "Tap PRINT BILL again to see the current bill."] });
      return;
    }
    setBusy("printbill");
    try {
      // ⚡ 2026-06-25 — print the bill INSTANTLY. recordBillPrint is a Firestore
      // transaction (live server round-trip, no cache) that stalls the chit on
      // slow venue wifi; the bill number + audit log are bookkeeping (no money),
      // so derive the number from live state and persist the record in the
      // background. Fail-open: a failed bg write loses one audit row, not the bill.
      // NOTE: this optimistic number/duplicate flag is NON-AUTHORITATIVE under
      // concurrency — two tablets printing the same cover within the bg-write
      // window can both derive the same suffix. Cosmetic only (audit label); the
      // canonical order is the backend bill-print log, and no money depends on it.
      const billBaseC = r._docId.slice(-6).toUpperCase();
      const prevCountC = r.billPrintCount || 0;
      // 🆕 2026-07-25 (owner) — REPRINT accountability on the manual PRINT BILL
      // path: a bill already printed (and NOT revised — items unchanged) needs a
      // reason + approver before a duplicate leaves the printer. Cancel = abort
      // (nothing recorded — this runs BEFORE resolve/recordBillPrint).
      let reprintReasonC = "";
      let reprintApprovedByC = "";
      if (prevCountC > 0 && !(r as any).billStale) {
        const reason = await centeredTextPrompt("REPRINT BILL", `🖨 REPRINT BILL — ${r.tableId}\n\nThis bill was already printed. WHY is a duplicate needed?\n(e.g. paper jam, customer copy, torn chit)`, { brutalist: true });
        if (!reason || !reason.trim()) { setBusy(""); return; }
        const approver = await centeredTextPrompt("APPROVED BY", "APPROVED BY (manager name):", { brutalist: true });
        if (approver === null) { setBusy(""); return; }
        reprintReasonC = reason.trim().slice(0, 200);
        reprintApprovedByC = (approver || "").trim().slice(0, 60);
      }
      // 🆕 2026-06-28 — sequential GST invoice number (assign-once/reuse);
      // DUPLICATE flag is the authoritative txn result, fail-open to local.
      // 🆕 2026-07-17 — printKind "preview" + billStale hint: a re-print AFTER
      // items changed is a REVISED bill (amber in Live Monitor), not a DUPLICATE.
      const { billNumber: optBillNumberC, isDuplicate: optIsDuplicateC, revised: optRevisedC } =
        await resolveTableInvoiceNumber(
          r._docId, (r as any).invoiceNumber,
          `${billBaseC}-${prevCountC + 1}`, prevCountC > 0,
          { by: captainName, total: snap.finalAmount, discountPct: snap.discountPct, aggregator: snap.aggName, billNumberBase: billBaseC, printKind: "preview" },
          { billStale: snap.stale || !!(r as any).billStale, settleReceiptPrinted: !!(r as any).settleReceiptPrinted },
        );
      // ⚡ 2026-06-25 — FIRE-AND-FORGET the print job. printBill is a plain addDoc
      // whose Promise only resolves on SERVER ack; awaiting it stalled the chit
      // 10-30s on the preview proxy / shaky venue wifi. The job is written to the
      // tablet's durable offline queue the instant we call printBill and the floor
      // print-agent pulls it from the server once it syncs — so we DON'T wait. UI
      // confirms instantly; a genuine async failure pops a follow-up "tap again".
      // Same fail-open pattern already used for printKOT in Bar mode. No money write.
      printBill({
        tableId: r.tableId, reservationId: r._docId, floorLabel: r.floorLabel,
        customerName: r.customerName, partySize: (r as any).partySize, staff: captainName,
        items: snap.items.map((i) => ({ n: i.n, p: i.p, qty: i.qty, t: i.t, alc: i.alc })),
        amounts: { subtotal: snap.subtotal, serviceCharge: snap.scAmt, cgst: snap.cgst, sgst: snap.sgst,
          discount: snap.discountAmt, roundOff: 0, total: snap.finalAmount, discountPct: snap.discountPct },
        paymentMethod: (r as any).paymentMethod || (snap.aggName !== "inhouse" ? snap.aggName : undefined),
        billNumber: optBillNumberC, isDuplicate: optIsDuplicateC, revised: optRevisedC, tabletFloor: snap.floor,
        reprintReason: reprintReasonC || undefined,
        reprintApprovedBy: reprintApprovedByC || undefined,
      }).then((ok) => {
        if (!ok) setKotNotice({ kind: "warn", title: "⚠ Bill may not have printed", lines: ["Check the printer or tap 🖨 PRINT BILL again."] });
      }).catch(() => {
        setKotNotice({ kind: "warn", title: "⚠ Bill may not have printed", lines: ["Check the printer or tap 🖨 PRINT BILL again."] });
      });
      // Engage the post-bill lock INSTANTLY so a source/discount swap or no-print
      // Mark-Paid can't slip through the lag.
      setJustPrintedBill(true);
      lastPrintAtRef.current = Date.now();
      const floorName = snap.floor === "ground" ? "GROUND FLOOR" : snap.floor === "first" ? "FIRST FLOOR" : "ROOFTOP";
      setKotNotice({ kind: "ok", title: `🖨 Bill #${optBillNumberC} sent`, lines: [
        `To: ${floorName} BILL PRINTER`,
        ...(optIsDuplicateC ? ["⚠ DUPLICATE REPRINT"] : []),
        ...(optRevisedC ? ["🔁 REVISED BILL (items changed since last print)"] : []),
        `Floor derived from table ${r.tableId}`,
      ] });
    } catch (e: any) { setKotNotice({ kind: "warn", title: "❌ Bill print failed", lines: [e?.message || String(e)] }); }
    setBusy("");
    setPreviewBill(null);
  };

  const handleAggChange = async (value: string, customDisc?: number) => {
    const disc = customDisc !== undefined ? customDisc : getAggregatorDiscount(value);
    const fromSource = r.aggregator || r.source || "inhouse";
    const fromDisc = r.aggregatorDiscount ?? getAggregatorDiscount(fromSource);
    const sourceChanged = fromSource !== value;
    const discountChanged = fromDisc !== disc;
    // No-op? bail.
    if (!sourceChanged && !discountChanged) { setAggOpen(false); setCustomDiscInput(""); return; }

    let managerOverride = false;
    let reason = "";
    let kind: "captain-source-swap" | "captain-discount-edit" = sourceChanged ? "captain-source-swap" : "captain-discount-edit";
    const impliedDisc = getAggregatorDiscount(value) || 0;

    // L1/L7 — once a bill is printed, ANY source/discount swap needs Manager PIN
    // (this also runs the post-bill audit-log path inside setReservationAggregator).
    const isAggregatorDowngradePost = sourceChanged && fromSource !== "inhouse" && value === "inhouse";
    if ((r.billPrintCount || 0) > 0 || justPrintedBill) {
      const ok = await requireManagerPin(
        `Bill already printed for ${r.tableId}.\nChanging source from "${fromSource}" (${fromDisc}%) → "${value}" (${disc}%) will FORCE A REPRINT and be logged for audit.` +
        (isAggregatorDowngradePost ? "\n\n⚠ DOWNGRADE FROM AGGREGATOR — extra Admin PIN required next." : ""));
      if (!ok) return;
      managerOverride = true;
      // Same Admin-PIN second-factor rule applies post-bill: stripping an
      // aggregator after the bill was already printed is even higher risk
      // (customer paid via Zomato, captain swaps to inhouse to pocket diff).
      if (isAggregatorDowngradePost) {
        const ok2 = await requireAdminPin(
          `POST-BILL switch on ${r.tableId} from "${fromSource}" (${fromDisc}%) → in-house.\nThis strips the aggregator discount AFTER the bill was already printed.`);
        if (!ok2) return;
      }
      reason = (await centeredTextPrompt("CHANGE REASON", `Reason for post-bill source/discount change on ${r.tableId}:`, { brutalist: true }))?.trim() || "(no reason)";
    } else {
      // L-A4 PRE-BILL: any source change needs Manager PIN + reason. The most
      // dangerous direction (aggregator → inhouse) ALSO needs Admin PIN per
      // Darshan's rule: customer pre-paid Zomato 30%, switching to in-house
      // would silently strip that discount.
      const isAggregatorDowngrade = fromSource !== "inhouse" && value === "inhouse";
      if (sourceChanged) {
        const ok = await requireManagerPin(
          `Pre-bill source change on ${r.tableId}:\n"${fromSource}" (${fromDisc}%) → "${value}" (${disc}%)\n\n` +
          (isAggregatorDowngrade ? "⚠ DOWNGRADE FROM AGGREGATOR — extra Admin PIN required next." : "Logged for audit."));
        if (!ok) return;
        managerOverride = true;
        if (isAggregatorDowngrade) {
          const ok2 = await requireAdminPin(
            `Switching ${r.tableId} from "${fromSource}" (paid via aggregator at ${fromDisc}%) → in-house.\nThis strips the aggregator discount.`);
          if (!ok2) return;
        }
        reason = (await centeredTextPrompt("SWITCH REASON", `Reason for switching ${r.tableId} → "${value}":`, { brutalist: true }))?.trim() || "(no reason)";
      }
      // D3-extension + ZERO TOLERANCE (Khushi 2026-06-24) — ANY pre-bill custom
      // discount beyond the source's implied default needs Manager PIN, even 1%.
      if (customDisc !== undefined && customDisc > impliedDisc) {
        const ok = await requireManagerPin(
          `Custom discount: ${customDisc}% on source "${value}"\n(implied ${impliedDisc}%) — Manager approval required for ANY discount.\nTable: ${r.tableId}`);
        if (!ok) return;
        managerOverride = true;
        kind = "captain-discount-edit";
        reason = (await centeredTextPrompt("DISCOUNT REASON", `Reason for ${customDisc}% custom discount:`, { brutalist: true }))?.trim() || (reason || "(no reason)");
      }
    }
    try {
      // Always logs to sourceOverrideLog now (any change pre or post-bill).
      await setReservationAggregator(r._docId, value, disc, { managerOverride, staffName: captainName, reason });
      // If the captain typed a custom discount beyond the implied rate (which
      // triggered the Manager-PIN gate above), ALSO write to discountOverrideLog
      // so the Live Monitor's "OVERRIDES" tile sees it (sourceOverrideLog is
      // for source swaps).
      if (managerOverride && customDisc !== undefined && customDisc > impliedDisc) {
        await recordWalkInDiscountOverride(r._docId, {
          by: captainName, valueBefore: impliedDisc, valueAfter: customDisc,
          reason: reason || "(no reason)", kind, sourceBefore: fromSource, sourceAfter: value,
        });
      }
    } catch (e: any) { await centeredAlert("ERROR", e.message, "error", true); return; }
    setAggOpen(false);
    setCustomDiscInput("");
  };

  // L9 — Mark Paid is gated on at least one bill print; manager can override.
  const handleOpenMarkPaid = async () => {
    // 🆕 2026-06-25 (Khushi) — defense-in-depth: a captain without settle
    // permission can never open the mark-paid flow; they NOTIFY instead.
    // 🆕 2026-07-02 — wallet-scan-only captains MAY open it (redeem-only UI).
    if (!canSettle && !canWalletScan) {
      setSettleRequest(r._docId, { by: captainName, floor: r.floorLabel || r.floor || "" });
      setNotified(true);
      return;
    }
    // 🆕 2026-06-26 (Khushi) — a bill MUST be printed before it can be settled.
    // (Was a Manager-PIN override; she wants a HARD "print first" block instead so
    // no table is ever settled without the audit chit.) In-app Gumroad notice, not
    // a browser popup; captain prints, then Settle Bill opens normally.
    if ((r.billPrintCount || 0) === 0 && !justPrintedBill) {
      setKotNotice({ kind: "warn", title: "🖨 Print the bill first", lines: [
        `No bill has been printed for ${r.tableId}.`,
        "Tap 🖨 Print Bill, then settle the bill.",
      ] });
      return;
    }
    setShowPaid(true);
  };

  const sendWhatsApp = async () => {
    // 🔴 2026-06-26 (Khushi — "Send Menu not reaching guest") — proxy / walk-in
    // tables created on the POS store the number in customerPhone, while online
    // bookings use phone. Reading only r.phone made Send Menu silently hit the
    // "No phone number" branch for captain-created tables. Pick the FIRST field
    // that holds a real (>=10-digit) number — don't blindly prefer r.phone, since
    // a stale/blank phone could shadow a valid customerPhone on mixed records.
    const phoneCandidates = [r.phone, (r as any).customerPhone]
      .map((p) => String(p || "").replace(/\D/g, ""));
    const custPhone = phoneCandidates.find((p) => p.length >= 10) || "";
    if (!custPhone) {
      setKotNotice({ kind: "warn", title: "⚠ No phone number", lines: ["This booking has no phone number on file.", "Use SHARE WALLET QR instead."] });
      return;
    }
    const ref = r.bookingRef || r._docId;
    const customerName = r.customerName || "Guest";
    // 🔴 2026-05-19 (Khushi LIVE-NIGHT FIX) — fallback every interpolated field.
    // Bot bookings & aggregator pre-arrival have no tableId / arrivalTime yet,
    // and rendered "Table: undefined" / empty "Time:" lines in WhatsApp. Default
    // to plain-language placeholders so the message ALWAYS reads cleanly.
    const tableLabel = r.tableId || "Your table";
    const floorLabel = r.floorLabel || r.floor || "";
    const dateLabel = r.date || new Date().toLocaleDateString("en-IN", { year: "numeric", month: "2-digit", day: "2-digit" });
    const timeLabel = r.arrivalTime || "On arrival";
    const guestsLabel = r.partySize || 2;
    // 🔴 2026-05-18 (Khushi CRITICAL — wallet unlock CANNOT depend on WhatsApp).
    // BEFORE we touch WhatsApp at all, mint the covers doc for non-inhouse
    // bookings (WA bot, Zomato, Swiggy, EazyDiner). This UNLOCKS the wallet at
    // hodclub.in/?wallet=<ref> instantly. After this, even if WhatsApp fails
    // 100% — the QR fallback below works, copy-link works, captain can share
    // the link any way (SMS, AirDrop, hand over phone) and the menu will open.
    // Mint is idempotent (no-op if cover already exists).
    setBusy("wa");
    let mintedSecret = "";
    if (r.bookingRef) {
      const src = (r.aggregator || (r as any).source || "inhouse").toLowerCase();
      if (src !== "inhouse") {
        try {
          const minted = await ensureCoverForAggregatorArrival({
            bookingRef: r.bookingRef,
            name: customerName,
            phone: custPhone,
            source: src,
            partySize: r.partySize,
            tableId: r.tableId,
            tableReservationDocId: r._docId,
            walletSecret: r.walletSecret,
            staffName: captainName,
          });
          mintedSecret = minted?.walletSecret || "";
          console.log("[captain][send-menu] cover doc ensured for", r.bookingRef);
        } catch (e) { console.warn("[captain][send-menu] cover mint failed (continuing)", e); }
      }
    }

    // 🔒 2026-07-12 (Khushi — "Send Menu sends OLD invalid wallet link") — the
    // URL is built AFTER the mint so a just-minted cover's secret is included.
    // Resolution order: live linked cover / row-level ref lookup → secret
    // returned by the mint above → last-chance fetch by ref. A bare ?wallet=
    // URL without &s= is REJECTED by hodclub.in, so every path matters.
    let walletSecret = knownWalletSecret || mintedSecret;
    if (!walletSecret) {
      try {
        const cv = await getCoverByRef(ref);
        walletSecret = cv?.walletSecret || "";
      } catch (e) { console.warn("[captain][send-menu] last-chance secret fetch failed", e); }
    }
    // ⛔ FAIL-CLOSED — hodclub.in REJECTS unsigned ?wallet= links, so sending one
    // just makes the guest see an "invalid link" screen. Block and tell the
    // captain instead of silently sending a broken link.
    if (!walletSecret) {
      console.warn("[captain][send-menu] no walletSecret resolvable for", ref, "— blocking unsigned link");
      setBusy("");
      setKotNotice({
        kind: "warn",
        title: "⚠ Wallet link not ready",
        lines: [
          "This table's wallet has no security code yet, so the menu link would be rejected.",
          "Retry in a few seconds — or activate the wallet from Door Mode first.",
        ],
      });
      return;
    }
    const url = `https://hodclub.in/?wallet=${encodeURIComponent(ref)}&s=${encodeURIComponent(walletSecret)}`;

    // 🆕 2026-07-12 — fallback message rewritten to match the booking-confirmation
    // format Khushi locked (greeting + emoji detail lines + link + sign-off +
    // location). Location link MUST be a plain Google Maps URL — the previous
    // `maps.app.goo.gl/...` short link routed through Firebase Dynamic Links
    // (shut down 2025-08-25) and showed "Dynamic Link Not Found".
    const fallbackMessage =
      `Hi ${customerName}, your table at HOD is ready! 🪩\n\n` +
      `🪑 Table: ${tableLabel}${floorLabel ? ` (${floorLabel})` : ""}\n` +
      `📅 Date: ${dateLabel}\n` +
      `🕐 Time: ${timeLabel}\n` +
      `👥 Guests: ${guestsLabel}\n\n` +
      `Browse the menu & pre-order here: ${url}\n\n` +
      `Your captain will be with you shortly. Enjoy your evening!\n\n` +
      `📍 House of Dopamine, Koramangala\n${HOD_LOCATION_URL}`;

    // 🔴 2026-05-13 v2 (Khushi spec) — Send Menu must NOT open a wa.me tab
    // anymore. The previous wa.me-first flow popped open browser.whatsapp.com
    // on the captain's tablet AND fired a duplicate Meta send in the
    // background, so guests received two messages and the captain saw a
    // confusing browser tab. New flow mirrors Door Mode (BookingDetailModal
    // sendWhatsApp): Meta Cloud API first (silent), success → ✓ tick alert,
    // failure → QR popup with the wallet link (reuses WhatsAppQrFallbackModal,
    // same pattern Door Mode uses for Cover/Guestlist). No wa.me tab ever.
    try {
      // 🔴 2026-06-26 (Khushi — "WhatsApp not reaching the guest") — DELIVERY FIX.
      // We used to send the free-form text FIRST. Problem: a free-form message
      // ONLY delivers inside the 24h customer-service window (the guest must have
      // messaged US recently). A hodclub.in booking confirmation is a
      // business-INITIATED template, which does NOT open that window — so for
      // most guests Meta ACCEPTED the free-form call (ok:true) but SILENTLY
      // DROPPED it. The captain saw "sent" while the guest got nothing.
      // Fix: send the approved TEMPLATE first (it delivers to EVERYONE,
      // in-window or not), then fall back to free-form (richer format, only for
      // in-window guests), then the in-app QR. Single message either way.
      const tplRes = await fetch(`${WHATSAPP_CF_BASE}/sendWhatsAppTemplate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: custPhone,
          template: "table_ready",
          language: "en",
          params: [customerName, tableLabel, floorLabel, url],
        }),
      });
      const tplData = await tplRes.json();
      if (tplRes.ok && tplData.ok) {
        await logNotificationOutcome(ref, { status: "sent_template", recipient: custPhone });
        setKotNotice({ kind: "ok", title: "✅ Menu Sent", lines: [`WhatsApp menu sent to ${tplData.recipient || custPhone}`, "If not seen in 30s, ask them to check spam."] });
        setBusy("");
        return;
      }
      console.warn("Template send failed, trying free-form text:", tplData);

      // Fallback: free-form text (delivers ONLY if the guest is inside the 24h
      // reply window, but carries Khushi's richer booking-confirmation format).
      const fbRes = await fetch(`${WHATSAPP_CF_BASE}/sendWhatsAppText`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: custPhone, message: fallbackMessage }),
      });
      const fbData = await fbRes.json();
      if (fbRes.ok && fbData.ok) {
        await logNotificationOutcome(ref, { status: "sent_text", recipient: custPhone });
        setKotNotice({ kind: "ok", title: "✅ Menu Sent", lines: [`WhatsApp menu sent to ${fbData.recipient || custPhone}`, "If not seen in 30s, ask them to check spam."] });
        setBusy("");
        return;
      }
      console.warn("Free-form fallback also failed:", fbData);

      // Last resort: show in-app QR popup so the guest scans the captain's
      // tablet directly. Avoids needing a separate "Show QR" button on the row.
      const tplCode = tplData.code;
      const isTemplateMissing = tplCode === 132001 || tplCode === 132000 || tplCode === 132012 || tplCode === 132015;
      const reason = isTemplateMissing
        ? `WhatsApp template not approved yet — show this QR for the guest to scan.`
        : `WhatsApp send failed${fbData.code ? ` (code ${fbData.code})` : ""} — show this QR for the guest to scan.`;
      setQrFallback({ url, reason });
    } catch (err) {
      console.error("WhatsApp send error", err);
      setKotNotice({ kind: "warn", title: "⚠ Network error", lines: ["Couldn't send the WhatsApp menu.", "Check your connection and try again."] });
    }
    setBusy("");
  };

  return (
    <>
      <div style={{ background: "#fff", border: `2px solid ${(r.customerCallRequest ? "#FF5733" : borderColor)}`, borderRadius: 16, marginBottom: 14, overflow: "hidden",
        ...(r.customerCallRequest
          // 2026-05-20 — customer pinged "🍽 I'M AT MY TABLE" from the
          // wallet site → take precedence over all other glow states so the
          // captain can't miss it. Pulses via inline keyframes below.
          ? { boxShadow: "none", animation: "hodCallPulse 1.2s ease-in-out infinite" }
          : billReq
            ? { boxShadow: "none" }
            // 2026-05-20 — gold glow when a linked wallet is active (matches
            // the gold border) so captain spots wallet-attached tables at a
            // glance. billReq red glow takes precedence.
            : linkedCoverActive
              ? { boxShadow: "none" }
              : {}) }}>
        {/* 🔔 CUSTOMER CALLING banner — pulsing red, shown ONLY when the
            customer tapped "I'M AT MY TABLE" on their wallet page. Sits at
            the very top so it's the first thing captain sees. "✓ ON IT"
            clears the ping (writes null on the reservation doc).
            🛟 Fallback: if clear fails, the banner stays — captain can
            re-tap, or it auto-clears next time the customer pings. */}
        {r.customerCallRequest && (() => {
          const cr = r.customerCallRequest;
          const mins = Math.max(0, Math.floor((Date.now() - new Date(cr.at).getTime()) / 60000));
          return (
            <div style={{ background: "linear-gradient(90deg,#FF5733,#FF5733,#FF5733)", color: "#fff", padding: "10px 14px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, borderBottom: "1px solid rgba(0,0,0,.3)" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 16, fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", marginBottom: 2 }}>🔔 CUSTOMER CALLING · {mins === 0 ? "JUST NOW" : `${mins} MIN AGO`}</div>
                <div style={{ fontSize: 13, opacity: 0.92, lineHeight: 1.4, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  Wants to order{cr.itemsPreview ? `: ${cr.itemsPreview}` : ""}{cr.total ? ` · ₹${cr.total.toLocaleString("en-IN")}` : ""}
                </div>
              </div>
              <button
                onClick={(e) => { e.stopPropagation(); if (r._docId) clearCustomerCallRequest(r._docId, captainName, cr.at); }}
                style={{ background: "#FF5733", color: "#fff", border: "2px solid #000", padding: "8px 14px", borderRadius: 8, fontSize: 14, fontWeight: 900, letterSpacing: 0.5, cursor: "pointer", flexShrink: 0, textTransform: "uppercase" }}
              >✓ ON IT</button>
            </div>
          );
        })()}
        {/* 🍳 2026-05-21 — KDS FOOD-READY banner. Chef bumped this table's
            food from Kitchen Mode → captain sees a green pulsing banner with
            the dish list and a ✓ PICKED UP button. Tap clears the row (status
            → picked_up). 🛟 If clear write fails, banner stays — next bump
            elsewhere doesn't break this one. Audio chime via playAlert. */}
        {readyKDSForThisTable.length > 0 && (
          <div
            style={{
              background: "#23A094",
              color: "#fff", padding: "10px 14px", borderBottom: "1px solid rgba(0,0,0,.3)",
              display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
              animation: "hodKdsReady 1.4s ease-in-out infinite",
            }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", marginBottom: 2 }}>
                🍽 FOOD READY — GO SERVE
              </div>
              <div style={{ fontSize: 13, opacity: 0.95, lineHeight: 1.4, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {readyKDSForThisTable.map((it) => `${it.qty}× ${it.itemName}`).join(" · ")}
              </div>
            </div>
            <button
              onClick={async (e) => {
                e.stopPropagation();
                for (const it of readyKDSForThisTable) {
                  if (it.id) { try { await markKDSPickedUp(it.id, captainName); } catch {} }
                }
              }}
              style={{
                background: "#fff", color: "#1B7A70", border: "none", padding: "8px 14px",
                borderRadius: 8, fontSize: 14, fontWeight: 900, letterSpacing: 0.5,
                cursor: "pointer", flexShrink: 0, textTransform: "uppercase",
              }}
            >✓ PICKED UP</button>
          </div>
        )}
        {/* 🔴 2026-05-20 (Khushi Bug 1 fix) — LAST CALL RECAP strip.
            Shows the MOST RECENT dismissed customer call for 30 min after
            captain tapped ✓ ON IT, so the captain doesn't lose the item
            list while walking to the table. Only shown when there is NO
            active call (the red banner above takes precedence). Auto-hides
            after 30 min so the card doesn't get cluttered. */}
        {!r.customerCallRequest && Array.isArray(r.customerCallHistory) && r.customerCallHistory.length > 0 && (() => {
          const last = r.customerCallHistory[r.customerCallHistory.length - 1];
          if (!last || !last.dismissedAt) return null;
          const ageMin = Math.floor((Date.now() - new Date(last.dismissedAt).getTime()) / 60000);
          if (ageMin > 30) return null;
          return (
            <div style={{ background: "#FBF3D6", borderBottom: "1px solid #000", padding: "7px 14px", display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "#000" }}>
              <span style={{ fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", flexShrink: 0 }}>📜 LAST CALL · {ageMin === 0 ? "JUST NOW" : `${ageMin} MIN AGO`}</span>
              <span style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", opacity: 0.9 }}>
                {last.itemsPreview || "—"}{last.total ? ` · ₹${last.total.toLocaleString("en-IN")}` : ""}
              </span>
            </div>
          );
        })()}
        {/* 🔴 2026-05-20 (Khushi Bug 1 fix) — CUSTOMER SELF-ORDERED panel.
            Lists every round the customer placed from their phone (the wallet
            link) with status: 🟡 ORDERED (preparing) / ✅ SERVED. Captain can
            see the full self-order history at a glance without needing the
            banner. Only renders when a linked wallet exists and has rounds. */}
        {linkedCover && Array.isArray(linkedCover.tabRounds) && linkedCover.tabRounds.length > 0 && (() => {
          const rounds = linkedCover.tabRounds;
          const recent = rounds.slice(-3);
          const anyPreparing = recent.some((rd) => rd && (rd.status === "preparing" || rd.status === "activated"));
          return (
            <div style={{ background: anyPreparing ? "#FBF3D6" : "#fff", borderBottom: "1px solid #6B6B6B", padding: "8px 14px" }}>
              <div style={{ fontSize: 12, fontWeight: 900, letterSpacing: 1, textTransform: "uppercase", color: anyPreparing ? "#000" : "#6B6B6B", marginBottom: 4 }}>📜 CUSTOMER SELF-ORDERED · {rounds.length} ROUND{rounds.length === 1 ? "" : "S"}</div>
              {recent.map((rd, idx) => {
                const isPreparing = rd && (rd.status === "preparing" || rd.status === "activated");
                const itemsStr = Array.isArray(rd?.items) ? rd.items.map((it: { qty?: number; n?: string }) => `${it.qty || 1}× ${it.n || "?"}`).join(", ") : "";
                return (
                  <div key={idx} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: isPreparing ? "#000" : "#6B6B6B", lineHeight: 1.5 }}>
                    <span style={{ flexShrink: 0, fontWeight: 800 }}>{isPreparing ? "🟡" : "✅"}</span>
                    <span style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{itemsStr || "—"}</span>
                    <span style={{ flexShrink: 0, fontWeight: 800 }}>₹{(() => {
                      // 🔴 2026-05-20 (Khushi Bug 4) — show tax-inclusive ₹ so
                      // this strip matches the customer's wallet screen.
                      try {
                        const items = Array.isArray(rd?.items) ? rd.items : [];
                        return items.length ? computeHodBreakdown(items).grandTotal.toLocaleString("en-IN") : Number(rd?.roundTotal || 0).toLocaleString("en-IN");
                      } catch { return Number(rd?.roundTotal || 0).toLocaleString("en-IN"); }
                    })()}</span>
                  </div>
                );
              })}
            </div>
          );
        })()}
        <div style={{ padding: "14px 16px", display: "flex", justifyContent: "space-between", alignItems: "flex-start", background: billReq ? "#FFF0EC" : pending > 0 ? "#FBF3D6" : "" }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
              {/* 🆕 2026-05-20 (Khushi) — header meta enlarged: tableId 26px gold,
                  floor 15px white, arrival chip 13px. */}
              {/* 🆕 2026-05-20 (Khushi) — tableId uses Space Grotesk (sans, not
                  the cursive Playfair) so digits read as clean block numbers. */}
              <span style={{ fontSize: 26, fontWeight: 900, color: "#000", letterSpacing: 0.4, fontFamily: "'Space Grotesk','Manrope',sans-serif" }}>{r.tableId}</span>
              <span style={{ fontSize: 15, color: "#6B6B6B", fontWeight: 700, letterSpacing: 0.3 }}>{r.floorLabel || r.floor}</span>
              {r.actualArrivalTime ? (
                <span style={{ background: "#E6F5F2", border: "1.5px solid #23A094", color: "#23A094", fontSize: 13, fontWeight: 900, padding: "4px 10px", borderRadius: 10, letterSpacing: 0.5 }}>✓ ARRIVED {r.actualArrivalTime}</span>
              ) : (
                // 🆕 2026-05-20 (Khushi) — restored the clickable "GUEST ARRIVED"
                // button (was previously a passive ⏳ chip). Now captain can mark
                // arrival in one tap from the booking detail modal. 🛟 FALLBACK:
                // failures are swallowed silently so a network blip never blocks
                // captain from moving on to taking the order.
                <button
                  onClick={async (e) => {
                    e.stopPropagation();
                    try { await markGuestArrived(r._docId, r.bookingRef, captainName); } catch (err) { console.warn("markGuestArrived failed", err); }
                  }}
                  style={{ background: "#23A094", border: "1.5px solid #000", color: "#fff", fontSize: 13, fontWeight: 900, padding: "6px 12px", borderRadius: 10, cursor: "pointer", letterSpacing: 0.6, boxShadow: "none", fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
                  ✓ GUEST ARRIVED
                </button>
              )}
              {voided && <span title={`Bill voided by ${(r as any).voidedBy || "?"} — ${(r as any).voidReason || ""}${(r as any).voidNotes ? ` (${(r as any).voidNotes})` : ""}`} style={{ background: "#FFF0EC", border: "1px solid #FF5733", color: "#FF5733", fontSize: 12, fontWeight: 900, padding: "3px 8px", borderRadius: 10, cursor: "help" }}>🚫 BILL VOIDED · ₹{Math.round((r as any).voidedBillTotal || 0)}</span>}
              {paid && (() => {
                // ── 2026-05-13 round 9 (Khushi spec): when the customer
                // paid via the wallet's "Pay Online" button, Razorpay
                // success stamps `paymentMethod:'paid_online'` on the
                // reservation. Render that as a GREEN ✅ PAID ONLINE
                // chip so the captain instantly sees online settlements
                // distinct from captain-marked ones (yellow ✅ PAID).
                const pm = String((r as any).paymentMethod || "").toLowerCase();
                const isOnline = pm === "paid_online";
                const isAgg = ["zomato","swiggy","eazydiner","payeazy"].includes(pm);
                const pid = String((r as any).paymentId || "");
                const amt = (r as any).amountPaid;
                const paidAtIso = (r as any).paidAt as string | undefined;
                const paidAtStr = paidAtIso ? new Date(paidAtIso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "";
                const tip = isOnline
                  ? `Customer paid online via Razorpay${amt ? ` · ₹${amt}` : ""}${paidAtStr ? ` at ${paidAtStr}` : ""}${pid ? ` · ID …${pid.slice(-8)}` : ""}`
                  : "Marked paid by the captain.";
                const bg = isOnline ? "#E6F5F2" : "#FBF3D6";
                const bd = isOnline ? "#23A094" : "#000";
                const fg = isOnline ? "#23A094" : "#000";
                const label = isOnline
                  ? "✅ PAID ONLINE"
                  : ("✅ PAID" + (isAgg ? ` · ${pm.toUpperCase()}` : ""));
                return (
                  <span title={tip} style={{ background: bg, border: `1px solid ${bd}`, color: fg, fontSize: 12, fontWeight: 800, padding: "3px 8px", borderRadius: 10, cursor: isOnline ? "help" : "default" }}>
                    {label}
                  </span>
                );
              })()}
              {billReq && <span style={{ background: "#FFF0EC", border: "1px solid #FF5733", color: "#FF5733", fontSize: 12, fontWeight: 800, padding: "3px 8px", borderRadius: 10 }}>🧾 BILL DUE</span>}
              {pending > 0 && <span style={{ background: "#FBF3D6", border: "1px solid #000", color: "#000", fontSize: 12, fontWeight: 800, padding: "3px 8px", borderRadius: 10 }}>🔴 {pending} PENDING</span>}
            </div>
            {/* 🆕 2026-05-20 (Khushi) — guest name + meta enlarged to BOLD WHITE
                so captain reads them from across the floor without squinting. */}
            <div style={{ fontSize: 22, color: "#6B6B6B", fontWeight: 900, letterSpacing: 0.2, lineHeight: 1.15, marginTop: 2 }}>{r.customerName}</div>
            <div style={{ display: "flex", gap: 16, fontSize: 16, color: "#6B6B6B", fontWeight: 800, marginTop: 6, flexWrap: "wrap" }}>
              <span>👥 {r.partySize || "?"}p</span>
              <span>🕐 {r.arrivalTime}</span>
              <span>📱 {r.phone}</span>
            </div>
            {/* 🆕 2026-07-23 (owner) — captain handling this table, visible from
                the moment the table is created / first KOT is fired (not only
                after settle). Derived from round stamps + createdBy. */}
            {(() => {
              const cap = handlingCaptainOf(r);
              return cap ? (
                <div style={{ marginTop: 8 }}>
                  <span style={{ display: "inline-block", background: "#E6F5F2", border: "2px solid #000", borderRadius: 8, padding: "4px 10px", fontSize: 14, fontWeight: 900, color: "#000", letterSpacing: 0.5, fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
                    🧑‍✈️ CAPTAIN: {cap.toUpperCase()}
                  </span>
                </div>
              ) : null;
            })()}
            {/* 🆕 2026-06-25 (Khushi) — always-visible REFERENCE NUMBER so the
                captain can see the booking ref on EVERY table — HOD-… (hodclub.in),
                TBL-… (captain walk-in/in-house) or AGG-… (Swiggy/Zomato). */}
            {(r.bookingRef || r.linkedCoverRef) && (
              <div style={{ marginTop: 8 }}>
                <span style={{ display: "inline-block", background: "#FBF3D6", border: "2px solid #000", borderRadius: 8, padding: "4px 10px", fontSize: 14, fontWeight: 900, color: "#000", letterSpacing: 0.5, fontFamily: "'Manrope','Space Grotesk',monospace" }}>
                  REF: {shortRef(r.bookingRef || r.linkedCoverRef)}
                </span>
              </div>
            )}
            {/* 2026-05-20 — COVER+TABLE LINKED-WALLET BADGE (Khushi spec).
                Surfaces the linked wallet so captain knows BEFORE taking the
                order that ₹X is pre-paid at the door. Two visual states:
                  • ACTIVE (balance > 0)  → bold gold pill, captain spots it
                  • USED UP (balance = 0) → dim grey pill, no glow, but still
                    shown so captain knows a wallet WAS attached (audit). */}
            {linkedCoverActive && (
              <div title={`Wallet ${r.linkedCoverRef || ""} linked at door. Available to redeem at Settle Bill in 1 tap.`}
                style={{ marginTop: 6, display: "inline-flex", alignItems: "center", gap: 6,
                  padding: "5px 10px", borderRadius: 6,
                  background: "#E6F5F2",
                  border: "1px solid #000",
                  fontSize: 12, fontWeight: 900, color: "#000",
                  letterSpacing: 0.5, textTransform: "uppercase",
                  fontFamily: "'Manrope','Space Grotesk',sans-serif",
                  boxShadow: "none" }}>
                💰 WALLET ATTACHED · {formatINR(linkedCoverBalance)} AVAILABLE
              </div>
            )}
            {linkedCoverEmpty && (
              <div title={`Wallet ${r.linkedCoverRef || ""} was linked at door but is now fully spent (likely redeemed at GF bar).`}
                style={{ marginTop: 6, display: "inline-flex", alignItems: "center", gap: 6,
                  padding: "5px 10px", borderRadius: 6,
                  background: "#fff",
                  border: "1px dashed #000",
                  fontSize: 12, fontWeight: 800, color: "#6B6B6B",
                  letterSpacing: 0.5, textTransform: "uppercase",
                  fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
                💰 WALLET USED UP
              </div>
            )}
            {/* 🆕 2026-05-25 (Khushi) — LIVE-AT-BAR badge. When the customer
                (table+wallet) opens hodclub.in and places an order with the
                "🍸 I'M AT THE BAR" picker, the customer site writes a
                preparing round to covers.tabRounds tagged
                source:'customer_self_order_bar'. We surface that LIVE on the
                captain card so captain knows:
                  (a) the customer is ordering at the bar RIGHT NOW
                  (b) NOT to add the same items to the table tab
                  (c) NOT to release the table / close the cover
                Captain does NOT see a "Print KOT" CTA for this round (the
                bartender handles bar drinks); badge is purely informational. */}
            {linkedCover && Array.isArray(linkedCover.tabRounds) && linkedCover.tabRounds.some((rd: any) => rd && rd.status === 'preparing' && rd.source === 'customer_self_order_bar') && (
              <div title="Customer is placing an order at the bar via their phone right now. Bartender will ring it on Bar POS. Do NOT add same items to table tab."
                className="pulse-green"
                style={{ marginTop: 6, marginLeft: 6, display: "inline-flex", alignItems: "center", gap: 6,
                  padding: "5px 10px", borderRadius: 6,
                  background: "linear-gradient(135deg,rgba(123,47,190,.35),rgba(123,47,190,.15))",
                  border: "1.5px solid rgba(168,85,247,.85)",
                  fontSize: 12, fontWeight: 900, color: "#E9D5FF",
                  letterSpacing: 0.5, textTransform: "uppercase",
                  fontFamily: "'Manrope','Space Grotesk',sans-serif",
                  boxShadow: "none" }}>
                🍸 LIVE · CUSTOMER ORDERING AT BAR
              </div>
            )}
            {/* 🆕 2026-05-20 (Khushi spec) — ALWAYS-VISIBLE SHARE-WALLET-QR
                button so captain can hand customer the wallet link even when
                Meta WhatsApp delivery fails. Shows whenever ANY ref exists
                (linkedCoverRef from COVER+TABLE flow, or bookingRef). */}
            {(r.linkedCoverRef || r.bookingRef) && (
              <button
                onClick={async (e) => {
                  e.stopPropagation();
                  // ⛔ FAIL-CLOSED 2026-07-12 — never show an unsigned QR. If the
                  // row-level secret isn't in yet, do a last-chance fetch by ref.
                  if (knownWalletSecret) { setShareWalletQr(true); return; }
                  const candidate = r.linkedCoverRef || r.bookingRef || "";
                  try {
                    const cv = candidate ? await getCoverByRef(candidate) : null;
                    if (cv?.walletSecret) { setRefCoverSecret(cv.walletSecret); setShareWalletQr(true); return; }
                  } catch { /* fall through to notice */ }
                  setKotNotice({
                    kind: "warn",
                    title: "⚠ Wallet link not ready",
                    lines: [
                      "This table's wallet has no security code yet, so the QR would be rejected.",
                      "Retry in a few seconds — or activate the wallet from Door Mode first.",
                    ],
                  });
                }}
                style={{ marginTop: 6, marginLeft: 6, display: "inline-flex", alignItems: "center", gap: 6,
                  padding: "5px 10px", borderRadius: 6, cursor: "pointer",
                  background: "#60A5FA",
                  border: "1px solid #000",
                  fontSize: 12, fontWeight: 900, color: "#000",
                  letterSpacing: 0.5, textTransform: "uppercase",
                  fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
                📲 SHARE WALLET QR
              </button>
            )}
            {isAgg && (
              <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap" }}>
                {/* 🔴 2026-05-12 — Solid-red badge styled to match the menu's
                    ADD+ button (red fill #FF5733 + white text, 4px radius,
                    Space Grotesk bold uppercase). The discount % is shown
                    so the captain knows what the aggregator will deduct
                    when settling — even though the door-printed bill is
                    the FULL amount. */}
                <div title={`Aggregator deducts ${aggDiscount}% commission. Door bill prints the FULL invoice; venue nets ${100 - aggDiscount}% after settlement.`}
                  style={{ fontSize: 12, fontWeight: 800, padding: "4px 10px", borderRadius: 4, display: "inline-block",
                    background: "#FF5733", border: "1px solid #000", color: "#fff",
                    letterSpacing: ".5px", textTransform: "uppercase",
                    fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
                  {aggLabel} · {safeAggDiscount}%
                </div>
              </div>
            )}
            {/* Captain-modified in-house discount (PIN-gated) gets its own
                small red pill so the captain knows the bill carries a
                manual discount that WILL be applied at Mark-Paid. */}
            {!isAgg && aggDiscount > 0 && r.discountModifiedByCaptain && (
              <div style={{ marginTop: 6, fontSize: 12, fontWeight: 800, padding: "4px 10px", borderRadius: 4, display: "inline-block",
                background: "#FF5733", color: "#fff", letterSpacing: ".5px",
                fontFamily: "'Manrope','Space Grotesk',sans-serif", textTransform: "uppercase" }}>
                In-House · {aggDiscount}% discount
              </div>
            )}
            {/* 🆕 2026-06-12 v3.267 (Khushi) — UNUSUAL: an in-house discount on an
                AGGREGATOR booking. Amber flag so the captain/boss knows the amount
                actually collected is BELOW the full menu bill printed for the
                aggregator (e.g. FD7: menu ₹1161, collected ₹1045 after −10%). */}
            {inhouseDiscOnAgg && (
              <div title="Unusual: an in-house discount was applied to an AGGREGATOR booking. Aggregator bills normally print at the FULL price — here the amount actually collected is below the menu total."
                style={{ marginTop: 6, fontSize: 12, fontWeight: 800, padding: "4px 10px", borderRadius: 4, display: "inline-block",
                  background: "#FEF3C7", border: "1.5px solid #B45309", color: "#92400E",
                  letterSpacing: ".3px", fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
                ⚠ IN-HOUSE {inhouseDiscPct > 0 ? `${inhouseDiscPct}% ` : ""}DISCOUNT (rare on aggregator)
              </div>
            )}
          </div>
          <div style={{ textAlign: "right" }}>
            {tabTotal > 0 && (
              <>
                <div style={{ fontSize: 21, fontWeight: 900, color: "#000" }}>₹{tabTotalInclusive}</div>
                <div style={{ fontSize: 12, color: "#6B6B6B" }}>inclusive of all taxes</div>
                {/* 🔴 2026-05-12 — Discount preview ONLY for non-aggregator
                    tabs that the captain has explicitly modified. Aggregator
                    bookings never preview a discount here because the
                    customer bill is printed at the FULL amount. */}
                {!isAgg && aggDiscount > 0 && r.discountModifiedByCaptain && (
                  <div style={{ fontSize: 12, color: "#FF5733", fontWeight: 700 }}>-{aggDiscount}% = ₹{Math.round(tabTotalInclusive * (1 - aggDiscount / 100))}</div>
                )}
                {/* 🆕 2026-06-12 v3.267 (Khushi) — for a SETTLED aggregator table that
                    carried an in-house discount, show the amount ACTUALLY collected
                    beneath the full menu total so the captain card reconciles with
                    the TABLE TRANSACTIONS panel (which sources amountPaid). */}
                {inhouseDiscOnAgg && r.paymentStatus === "paid" && (r.amountPaid || 0) > 0 && (
                  <div style={{ fontSize: 12, color: "#B45309", fontWeight: 800 }}>collected ₹{Math.round(r.amountPaid || 0)}{inhouseDiscPct > 0 ? ` (−${inhouseDiscPct}% in-house)` : " (in-house discount)"}</div>
                )}
              </>
            )}
          </div>
        </div>

        {(() => {
          const pendingCount = (r.tabRounds || []).filter((rd) => isLivePreparingRound(rd) || rd.status === "activated").length;
          if (pendingCount < 2) return null;
          return (
            <div style={{ padding: "8px 16px 0" }}>
              <button onClick={handleServeAll} disabled={busy === "serve-all" || isPastDate}
                style={{ width: "100%", padding: 12, borderRadius: 10, background: isPastDate ? "#E5E5E5" : "#23A094", border: "2px solid #000", color: isPastDate ? "#888" : "#fff", fontSize: 17, fontWeight: 900, cursor: isPastDate ? "not-allowed" : "pointer", opacity: isPastDate ? 0.7 : 1 }}>
                {busy === "serve-all" ? "..." : `🖨 PRINT ALL ${pendingCount} PENDING KOTs`}
              </button>
            </div>
          );
        })()}

        {(() => {
          /* 🔴 2026-06-08 v3.253 (Khushi) — UNIFIED ROUND SEQUENCE.
             The captain list used to show ONLY the table-doc rounds, numbered by
             the stored roundNum — which (a) renders out of order / DUPLICATED
             ("ROUND 3 twice") because every writer computes roundNum off a
             DIFFERENT array (collisions + gaps), and (b) hides the guest's BAR
             rounds entirely, so the captain's bill didn't match the customer
             wallet. We now build ONE chronological list:
               • TABLE rounds — from r.tabRounds, keep their ORIGINAL array index
                 (`idx`) so every handler (handleServe / handleMarkServed /
                 setEditRound) still acts on the correct live round.
               • BAR rounds — the cover-only rounds (source contains "bar":
                 customer_self_order_bar / recharge_at_bar / bartender_bar) pulled
                 from linkedCover.tabRounds. These are already redeemed at the bar,
                 so they render READ-ONLY (no Print KOT / Edit) with a 🍸 badge.
             Sort by placedAt (the only reliable order), then RENUMBER the DISPLAY
             1..N — identical to the customer wallet — so it always reads
             R1 bar → R2 bar → R3 table → R4 table … with no dup, no gap. */
          const tableEntries = (r.tabRounds || []).map((rd, idx) => ({ rd, idx, coverOnly: false }));
          const barEntries = ((linkedCover && Array.isArray(linkedCover.tabRounds)) ? linkedCover.tabRounds : [])
            .filter((rd: HodTabRound) => rd && typeof rd.source === "string" && rd.source.toLowerCase().indexOf("bar") !== -1)
            .map((rd: HodTabRound) => ({ rd, idx: -1, coverOnly: true }));
          const allEntries = [...tableEntries, ...barEntries]
            // 🔴 2026-06-26 (Khushi) — drop EMPTY rounds (a captain added a round
            // then removed every item before printing → a useless husk: empty items
            // table + a pointless "PREPARING" badge + EDIT ORDER). Filtering here (not
            // in the map) keeps the displayed R1..N numbering contiguous and lets the
            // "No orders yet" fallback fire when every round is empty. Voided rounds
            // stay (voidedItems present) for the struck-through VOID record.
            .filter(({ rd }) => (rd.items || []).length > 0 || (rd.voidedItems || []).length > 0)
            .sort((a, b) =>
            String(a.rd.placedAt || "").localeCompare(String(b.rd.placedAt || "")));
          if (!allEntries.length) {
            return <div style={{ padding: "8px 16px 10px", fontSize: 14, color: "#6B6B6B" }}>No orders yet</div>;
          }
          return (
          <div style={{ padding: "0 16px 10px" }}>
            {allEntries.map(({ rd, idx, coverOnly }, dispIdx) => {
              const isPending = rd.status === "preparing";
              const isActivated = rd.status === "activated";
              const isServed = rd.status === "served";
              const needsAction = !coverOnly && (isPending || isActivated);
              return (
                <div key={coverOnly ? `bar-${dispIdx}` : `tbl-${idx}`} style={{ border: "2px solid #000", borderRadius: 12, padding: 14, marginTop: dispIdx === 0 ? 0 : 10, background: needsAction ? "#FBF3D6" : "#fff", ...((isServed || coverOnly) ? { opacity: 0.92 } : {}) }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: 8 }}>
                    <span style={{ fontSize: 17, fontWeight: 900, color: "#000", letterSpacing: .6, textTransform: "uppercase", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      ● ROUND {dispIdx + 1}
                      {coverOnly && (
                        <span style={{ fontSize: 10, fontWeight: 900, padding: "2px 7px", borderRadius: 6, background: "#A855F7", color: "#fff", letterSpacing: .3, textTransform: "uppercase" }}>🍸 AT BAR</span>
                      )}
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 14, fontWeight: 800, color: coverOnly ? "#23A094" : isPending ? "#000" : isActivated ? "#60A5FA" : "#23A094", letterSpacing: .3 }}>
                        {coverOnly ? "✅ REDEEMED" : isPending ? "🔴 PREPARING" : isActivated ? "🔵 READY TO SERVE" : "✅ SERVED"}
                      </span>
                      {needsAction && !staleUnsettled && (
                        // 🔴 2026-05-13 — Khushi: pencil icon was too cryptic;
                        // captains kept missing it. Replaced with explicit
                        // "Edit Order" text button. Edit writes via
                        // updateRoundItems → mirrors to covers (see
                        // firestore-hod) so customer wallet sees the change.
                        <button onClick={() => setEditRound({ round: rd, index: idx })}
                          title="Edit this round"
                          style={{ padding: "5px 10px", borderRadius: 6, background: "#FBF3D6", border: "1px solid #000", color: "#000", fontSize: 12, fontWeight: 800, cursor: "pointer", fontFamily: "'Manrope','Space Grotesk',sans-serif", letterSpacing: .4, textTransform: "uppercase", lineHeight: 1 }}>
                          ✏️ Edit Order
                        </button>
                      )}
                      {/* 🆕 2026-08-01 (owner) — compact TRANSFER chip, same
                          size/style as Edit Order (the full-width dashed bar
                          "looked odd"). Opens the floor-tabbed table picker. */}
                      {!coverOnly && !billSettled && !isPastDate && (rd.items || []).length > 0 && (
                        <button onClick={() => { setTransferFloor(tableFloorForId(r.tableId)); setTransferSel(new Set((rd.items || []).map((_, i) => i))); setTransferIdx(transferIdx === idx ? null : idx); }}
                          title="Transfer this round to another table"
                          style={{ padding: "5px 10px", borderRadius: 6, background: transferIdx === idx ? "#000" : "#fff", border: "1px solid #000", color: transferIdx === idx ? "#fff" : "#000", fontSize: 12, fontWeight: 800, cursor: "pointer", fontFamily: "'Manrope','Space Grotesk',sans-serif", letterSpacing: .4, textTransform: "uppercase", lineHeight: 1 }}>
                          ⇄ Transfer
                        </button>
                      )}
                      {/* 🔴 2026-06-30 (Khushi) — VOID ITEMS button REMOVED. Voiding
                          a printed item is already handled inside ✏️ EDIT ORDER
                          (manager-approved removal), so the separate VOID ITEMS
                          button was a duplicate. */}
                    </div>
                  </div>
                  {/* 🆕 2026-06-03 v3.206 (Khushi) — each round's items now render
                      as a proper TABLE (Qty · Item · Amount) with a black header
                      row + black cell borders, instead of plain flex rows. */}
                  <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 4, background: "#fff" }}>
                    <thead>
                      <tr>
                        <th style={{ width: 44, textAlign: "center", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 6px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: .4 }}>Qty</th>
                        <th style={{ textAlign: "left", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 8px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: .4 }}>Item</th>
                        <th style={{ width: 78, textAlign: "right", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 8px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: .4 }}>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(rd.items || []).map((it, ii) => (
                        <tr key={ii}>
                          <td style={{ textAlign: "center", border: "1px solid #000", padding: "6px 6px", fontSize: 14, fontWeight: 800, color: "#000" }}>{it.qty}×</td>
                          <td style={{ border: "1px solid #000", padding: "6px 8px", fontSize: 14, fontWeight: 600, color: "#000" }}>{it.n}</td>
                          {/* 🔴 2026-06-26 (Khushi) — show the BASE menu price (qty×price)
                              so the round card matches the printed bill EXACTLY
                              (Caesar ₹285, Toit ₹530), not the per-item tax-inclusive
                              total. Tax + SC live in the ONE global dropdown at the
                              bottom of all rounds. */}
                          <td style={{ textAlign: "right", border: "1px solid #000", padding: "6px 8px", fontSize: 14, fontWeight: 800, color: "#000", fontVariantNumeric: "tabular-nums" }}>₹{(it.p || 0) * (it.qty || 0)}</td>
                        </tr>
                      ))}
                      {/* 🆕 2026-06-26 (Khushi) — items VOIDED out of an already-printed
                          KOT round stay VISIBLE here (struck-through + red VOID badge)
                          so a round whose item was removed never looks empty and staff
                          can see what was voided. Display-only — never in the bill. */}
                      {(rd.voidedItems || []).map((vi, vii) => (
                        <tr key={`void-${vii}`} style={{ background: "#FFF0EC" }}>
                          <td style={{ textAlign: "center", border: "1px solid #000", padding: "6px 6px", fontSize: 14, fontWeight: 800, color: "#B91C1C", textDecoration: "line-through" }}>{vi.qty}×</td>
                          <td style={{ border: "1px solid #000", padding: "6px 8px", fontSize: 14, fontWeight: 700, color: "#B91C1C" }}>
                            <span style={{ textDecoration: "line-through" }}>{vi.n}</span>
                            <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 900, padding: "1px 6px", borderRadius: 4, background: "#FF4D4D", color: "#fff", letterSpacing: .4, verticalAlign: "middle" }}>VOID</span>
                          </td>
                          <td style={{ textAlign: "right", border: "1px solid #000", padding: "6px 8px", fontSize: 14, fontWeight: 800, color: "#B91C1C", textDecoration: "line-through", fontVariantNumeric: "tabular-nums" }}>₹{(vi.p || 0) * (vi.qty || 0)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {/* 🔴 2026-05-13 — Khushi: Print KOT was wrongly flipping
                      the customer wallet to "Served" the moment the kitchen
                      ticket printed. Split into two distinct actions:
                        - Print KOT (preparing → activated/Ready to Serve)
                        - Mark Served (activated → served, only when food has
                          actually reached the table)
                      The wallet now matches reality. Bar rounds are already
                      redeemed at the bar → no action buttons. */}
                  {/* 🔴 2026-06-26 (Khushi) — only show PRINT KOT NOW when the round
                      actually HAS items. If the captain added a round, then removed
                      every item before printing, the round is empty and there is
                      nothing to send to the kitchen — the blinking button must
                      disappear instead of printing a blank chit. */}
                  {!coverOnly && !isPending && (rd.items || []).length > 0 && !isPastDate && (
                    <button type="button" disabled={busy === `serve-${idx}`} onClick={() => handleServe(idx, true)}
                      style={{ marginTop: 8, padding: "6px 10px", border: "2px solid #000", background: "#fff", fontWeight: 800 }}>
                      Reprint KOT copy
                    </button>
                  )}
                  {!coverOnly && isPending && (rd.items || []).length > 0 && (
                    <div style={{ marginTop: 10 }}>
                      {/* 🆕 2026-05-20 (Khushi) — blinking GREEN Print KOT.
                          As soon as a round exists in preparing state (customer
                          self-order OR captain add-order), this button pulses
                          green to demand immediate attention. */}
                      <button onClick={() => handleServe(idx)} disabled={busy === `serve-${idx}` || isPastDate}
                        className={(busy === `serve-${idx}` || isPastDate) ? "" : "pulse-green"}
                        style={{ width: "100%", padding: 13, borderRadius: 10,
                          background: isPastDate ? "#E5E5E5" : "#23A094",
                          border: "2px solid #000", color: isPastDate ? "#888" : "#fff",
                          fontSize: 16, fontWeight: 900, cursor: "pointer",
                          fontFamily: "'Manrope','Space Grotesk',sans-serif",
                          letterSpacing: ".6px", textTransform: "uppercase" }}>
                        {busy === `serve-${idx}` ? "..." : "🖨 PRINT KOT NOW"}
                      </button>
                    </div>
                  )}
                  {!coverOnly && isActivated && (
                    <div style={{ marginTop: 8 }}>
                      <button onClick={() => handleMarkServed(idx)} disabled={busy === `served-${idx}`}
                        style={{ width: "100%", padding: 9, borderRadius: 8, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 14, fontWeight: 800, cursor: "pointer", fontFamily: "'Manrope','Space Grotesk',sans-serif", letterSpacing: ".4px", textTransform: "uppercase" }}>
                        {busy === `served-${idx}` ? "..." : "✅ Mark Served"}
                      </button>
                    </div>
                  )}
                  {/* 🆕 2026-06-30 (Khushi) — UNDO MARK SERVED. Lets a captain who
                      flipped a round to "served" too early put it back to Ready to
                      Serve. Subtle outline button so it never competes with the
                      primary actions. Display-only (no reprint / no money). */}
                  {!coverOnly && isServed && (
                    <div style={{ marginTop: 8 }}>
                      <button onClick={() => handleUndoMarkServed(idx)} disabled={busy === `undo-served-${idx}`}
                        style={{ width: "100%", padding: 8, borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 13, fontWeight: 800, cursor: "pointer", fontFamily: "'Manrope','Space Grotesk',sans-serif", letterSpacing: ".4px", textTransform: "uppercase" }}>
                        {busy === `undo-served-${idx}` ? "..." : "↩️ Undo Mark Served"}
                      </button>
                    </div>
                  )}
                  {/* 🆕 2026-08-01 (owner) — TRANSFER a punched round to another
                      table ("punched FD5, meant FD16"). Manager-gated; the KOT
                      record is re-pointed, never re-printed (no duplicate KOT). */}
                  {transferIdx === idx && !coverOnly && !billSettled && !isPastDate && (rd.items || []).length > 0 && (
                    <div style={{ marginTop: 8 }}>
                      {(() => {
                        // 🆕 2026-08-01 (owner) — floor-tabbed destination picker.
                        // All live tables side by side was "very confusing as to
                        // which table this is from" — now DINING / GROUND /
                        // ROOFTOP tabs, opening on the current table's floor.
                        const openTables = allReservations
                          .filter((x) => x._docId && x._docId !== r._docId && String(x.tableId || "").trim()
                            && String((x as { status?: string }).status || "").toLowerCase() !== "cancelled"
                            && String((x as { status?: string }).status || "").toLowerCase() !== "voided"
                            && String((x as { status?: string }).status || "").toLowerCase() !== "released"
                            && !(x as { voided?: boolean }).voided
                            && String(x.paymentStatus || "").toLowerCase() !== "paid"
                            && !(x as { isGroupHold?: boolean }).isGroupHold);
                        const floorTabs: Array<{ key: TabletFloor; label: string }> = [
                          { key: "first", label: "DINING" },
                          { key: "ground", label: "GROUND" },
                          { key: "rooftop", label: "ROOFTOP" },
                        ];
                        const floorTables = openTables
                          .filter((x) => tableFloorForId(x.tableId) === transferFloor)
                          .sort((a, b) => String(a.tableId).localeCompare(String(b.tableId), undefined, { numeric: true }));
                        return (
                          <div style={{ border: "2px solid #000", borderRadius: 10, padding: 10, background: "#FFF8E1" }}>
                            <div style={{ fontSize: 13, fontWeight: 900, marginBottom: 8, textTransform: "uppercase", letterSpacing: ".4px" }}>
                              Transfer which items from R{rd.roundNum || idx + 1}?
                            </div>
                            {/* 🆕 2026-08-02 — item tick boxes. All ticked =
                                whole round moves (KOT record re-pointed).
                                Some unticked = only ticked items move; rest
                                stays; tally nets the split (no false alarms). */}
                            <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 10 }}>
                              {(rd.items || []).map((it, i) => {
                                const on = transferSel.has(i);
                                return (
                                  <button key={i} onClick={() => setTransferSel((prev) => { const next = new Set(prev); if (next.has(i)) next.delete(i); else next.add(i); return next; })}
                                    style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", borderRadius: 8, border: "2px solid #000", cursor: "pointer", background: on ? "#fff" : "#EEE", opacity: on ? 1 : 0.6, textAlign: "left" }}>
                                    <span style={{ fontSize: 15, lineHeight: 1 }}>{on ? "☑" : "☐"}</span>
                                    <span style={{ fontSize: 13, fontWeight: 800, flex: 1 }}>{it.qty}× {it.n}</span>
                                    <span style={{ fontSize: 13, fontWeight: 800 }}>₹{(it.p || 0) * (it.qty || 0)}</span>
                                  </button>
                                );
                              })}
                            </div>
                            <div style={{ fontSize: 12, fontWeight: 800, marginBottom: 6, textTransform: "uppercase", letterSpacing: ".4px", color: "#555" }}>
                              {transferSel.size === (rd.items || []).length ? "Whole round moves — pick the table:" : `${transferSel.size} of ${(rd.items || []).length} items move — pick the table:`}
                            </div>
                            <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                              {floorTabs.map((t) => (
                                <button key={t.key} onClick={() => setTransferFloor(t.key)}
                                  style={{ flex: 1, padding: "7px 0", borderRadius: 8, border: "2px solid #000", cursor: "pointer", fontSize: 12, fontWeight: 900, letterSpacing: ".4px", background: transferFloor === t.key ? "#000" : "#fff", color: transferFloor === t.key ? "#fff" : "#000" }}>
                                  {t.label}
                                </button>
                              ))}
                            </div>
                            {floorTables.length === 0 ? (
                              <div style={{ fontSize: 13, fontWeight: 700, color: "#555", padding: "6px 2px" }}>
                                No open tables on this floor.
                              </div>
                            ) : (
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                {floorTables.map((x) => (
                                  <button key={x._docId} onClick={() => handleTransferRound(idx, x)}
                                    disabled={busy === `transfer-${idx}`}
                                    style={{ padding: "7px 10px", borderRadius: 8, background: "#fff", border: "2px solid #000", fontSize: 13, fontWeight: 800, cursor: "pointer" }}>
                                    {x.tableId}{x.customerName ? ` · ${String(x.customerName).slice(0, 12)}` : ""}
                                  </button>
                                ))}
                              </div>
                            )}
                            <button onClick={() => setTransferIdx(null)}
                              style={{ marginTop: 8, width: "100%", padding: 7, borderRadius: 8, background: "#fff", border: "2px solid #000", fontSize: 12, fontWeight: 800, cursor: "pointer", textTransform: "uppercase" }}>
                              Cancel
                            </button>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              );
            })}
            {/* 🆕 2026-06-26 (Khushi) — ONE global TAXES & SERVICE CHARGE
                disclosure for the WHOLE table (was per-round, too noisy). Sums
                EVERY round's items so the breakdown matches the printed bill:
                Subtotal, SC 10%, CGST, SGST, Grand Total. CGST/SGST hidden when
                0 (all-alcohol GST-exempt). Collapsed by default. */}
            {(() => {
              const allItems = allEntries.flatMap((e) => e.rd.items || []);
              if (!allItems.length) return null;
              const bd = computeHodBreakdown(allItems);
              const taxRow: CSSProperties = { display: "flex", justifyContent: "space-between", padding: "3px 0", fontSize: 13, color: "#000" };
              const amt: CSSProperties = { fontVariantNumeric: "tabular-nums" };
              return (
                <details style={{ marginTop: 10 }}>
                  <summary style={{ cursor: "pointer", listStyle: "none", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 12px", border: "2px solid #000", borderRadius: 10, background: "#F4F4F0", fontSize: 13, fontWeight: 900, color: "#000", letterSpacing: .4, textTransform: "uppercase", boxShadow: "2px 2px 0 #000" }}>
                    <span>🧾 Taxes &amp; Service Charge</span>
                    <span style={amt}>₹{bd.grandTotal} ▾</span>
                  </summary>
                  <div style={{ border: "2px solid #000", borderTop: "none", borderRadius: "0 0 10px 10px", padding: "10px 12px", background: "#fff" }}>
                    <div style={taxRow}><span>Subtotal</span><span style={amt}>₹{bd.subtotal}</span></div>
                    <div style={taxRow}><span>Service Charge (10%)</span><span style={amt}>₹{bd.serviceCharge}</span></div>
                    {bd.cgst > 0 && <div style={taxRow}><span>CGST</span><span style={amt}>₹{bd.cgst}</span></div>}
                    {bd.sgst > 0 && <div style={taxRow}><span>SGST</span><span style={amt}>₹{bd.sgst}</span></div>}
                    <div style={{ ...taxRow, fontWeight: 900, borderTop: "1.5px solid #000", marginTop: 4, paddingTop: 6 }}><span>Grand Total</span><span style={amt}>₹{bd.grandTotal}</span></div>
                  </div>
                </details>
              );
            })()}
          </div>
          );
        })()}

        {r.billStale && !billSettled && (
          <div style={{ margin: "6px 16px 8px", padding: "10px 12px", borderRadius: 10,
            background: "linear-gradient(135deg, #FFF0EC, #FFF0EC)",
            border: "1px solid #FF5733",
            color: "#FF5733", fontSize: 13, fontWeight: 800, letterSpacing: ".4px",
            display: "flex", alignItems: "center", gap: 8,
            boxShadow: "none" }}
            data-testid="banner-bill-stale">
            <span style={{ fontSize: 19 }}>⚠</span>
            <span>ITEMS CHANGED SINCE LAST BILL · REPRINT REQUIRED before Settle Bill</span>
          </div>
        )}
        {(r.billPrintCount || 0) > 0 && !r.billStale && !billSettled && (
          <div style={{ margin: "6px 16px 8px", padding: "6px 10px", borderRadius: 8,
            background: "#FBF3D6", border: "1px solid #000",
            color: "#000", fontSize: 12, fontWeight: 700, letterSpacing: ".4px" }}>
            🔒 Bill #{r.billPrintCount} printed at {new Date(r.lastBillPrintedAt || "").toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit"})} · source LOCKED to {r.billLockedSource || r.aggregator || "inhouse"} ({r.billLockedDiscount ?? r.aggregatorDiscount ?? 0}%)
          </div>
        )}
        {/* 🔴 2026-05-12 — Source/Discount panel removed. Aggregator identity
            is shown by the small red badge in the card header; non-aggregator
            tabs default to in-house and discount is set (PIN-gated, max 15%)
            at Mark-Paid time. Keeps the door tablet UI uncluttered. */}

        {/* 🔴 2026-05-12 — All action buttons unified to Space Grotesk
            uppercase to match the customer menu's typography. Destructive
            actions (Void Bill, Release Table) use the same solid-red
            #FF5733 + white-text treatment as the aggregator badge so the
            captain reads "red box = serious action". */}
        {/* 🆕 2026-07-22 (owner) — STALE UNSETTLED strip. This table's night is
            over with money still open: only the settlement exits work, and the
            table can NEVER be released (no manager override) until one of them
            records the money. */}
        {staleUnsettled && (
          <div style={{ margin: "0 16px 8px", padding: "10px 14px", background: "#FF5733", border: "2px solid #000", borderRadius: 10, color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.4, textTransform: "uppercase" }}>
            ⚠ From {(() => { try { return new Date((r.date || "") + "T00:00:00+05:30").toLocaleDateString("en-IN", { day: "numeric", month: "short" }); } catch { return r.date; } })()} — settle now.
            <div style={{ fontSize: 12, fontWeight: 700, textTransform: "none", marginTop: 3, color: "#FFE5E0" }}>
              Ordering is frozen. Collect via Settle Bill (cash / card / UPI / wallet), or move to BILL DUE / NC with manager approval. This table cannot be released until the money is recorded — no exceptions.
            </div>
          </div>
        )}
        <div style={{ padding: "6px 16px 14px", display: "flex", gap: 8, flexWrap: "wrap", fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
          {/* 🔴 2026-05-13 — Guest Arrived button removed from modal; it now lives
              inline on the BookingRow itself (one-tap arrival without opening the
              full booking detail). Modal kept clean for ordering / billing actions. */}
          {!billSettled && !staleUnsettled && (
            <button onClick={() => {
              if (isPastDate) { void centeredAlert("PAST NIGHT", "⏪ Can't add an order on a past night. Switch the date to tonight first.", "error", true); return; }
              // 🆕 2026-05-27 v3.68 (Khushi LIVE-NIGHT) — table-assigned gate.
              // Bill-due rows sometimes land in the captain's modal with no
              // table assigned (aggregator pre-arrival, walk-in waitlist) —
              // ADD ORDER without a table id leaves KOTs unrouted and bills
              // unprintable. Hard-block here with a popup so the captain
              // (or door girl) assigns a table FIRST via the floor map.
              if (!String(r.tableId || "").trim()) {
                showAppAlert(
                  "This guest has no table assigned yet. Tap REASSIGN TABLE below to pick a table from the floor map — KOTs need a table to route to the right printer.",
                  "🪑 PLEASE ASSIGN THE TABLE FIRST"
                );
                return;
              }
              setShowAddOrder(true);
            }}
              disabled={isPastDate}
              style={{ flex: 1, minWidth: 120, padding: "9px 12px", borderRadius: 9, background: isPastDate ? "#E5E5E5" : "#FBF3D6", border: "2px solid #000", color: isPastDate ? "#888" : "#000", fontSize: 13, fontWeight: 700, cursor: isPastDate ? "not-allowed" : "pointer", letterSpacing: ".5px", fontFamily: "inherit", textTransform: "uppercase", opacity: isPastDate ? 0.7 : 1 }}>
              📝 Add Order
            </button>
          )}
          {/* 🆕 2026-05-27 v3.76 (Khushi LIVE-NIGHT) — REASSIGN TABLE button
              always visible on captain modal so a tableless booking (HODTAB
              with no table assigned at door) can be moved to a real table
              from captain side too. Without this captain was stuck — couldn't
              ADD ORDER (gated above), couldn't print KOTs, had to walk to
              door girl. Reuses the existing ReassignTableModal which lists
              available tables across all 3 floors with time-aware occupancy. */}
          {!billSettled && !staleUnsettled && (
            <button onClick={() => setShowReassign(true)}
              style={{ flex: 1, minWidth: 120, padding: "9px 12px", borderRadius: 9,
                background: !String(r.tableId || "").trim() ? "#23A094" : "#60A5FA",
                border: "2px solid #000",
                color: "#fff",
                fontSize: 13, fontWeight: 900, cursor: "pointer", letterSpacing: ".5px",
                fontFamily: "inherit", textTransform: "uppercase",
                boxShadow: "none" }}>
              🔄 {!String(r.tableId || "").trim() ? "Assign Table" : "Reassign Table"}
            </button>
          )}
          {/* 🆕 2026-06-25 (Khushi) — Seat Walk-In / Create Table was MOVED out of
              this booking-action row to the modal header (next to ✕ CLOSE), so it
              reads as a separate "new booking for this table" action, not a
              booking-management button. See BookingDetailModal header. */}
          {!staleUnsettled && (
            <button onClick={sendWhatsApp}
              style={{ flex: 1, minWidth: 120, padding: "9px 12px", borderRadius: 9, background: "#F2C744", border: "2px solid #000", color: "#000", fontSize: 13, fontWeight: 800, cursor: "pointer", letterSpacing: ".5px", fontFamily: "inherit", textTransform: "uppercase" }}>
              📲 Send Menu
            </button>
          )}
          {(tabTotal > 0 || (r.tabRounds || []).length > 0) && (() => {
            const printedCount = r.billPrintCount || 0;
            const stale = !!r.billStale;
            const label = busy === "printbill"
              ? "..."
              : stale
                ? `⚠ REPRINT BILL (#${printedCount + 1})`
                : printedCount === 0
                  ? "🖨 Print Bill"
                  : `🖨 Reprint Bill (#${printedCount + 1})`;
            return (
              <button onClick={() => handleThermalBill(paid)} disabled={busy === "printbill"}
                style={{ flex: 1, minWidth: 110, padding: "9px 12px", borderRadius: 9,
                  background: stale ? "#FF5733" : "#23A094",
                  border: "2px solid #000",
                  color: "#fff",
                  fontSize: 13, fontWeight: 800, letterSpacing: ".5px",
                  fontFamily: "inherit", textTransform: "uppercase",
                  cursor: busy === "printbill" ? "wait" : "pointer",
                  boxShadow: "none" }}
                data-testid="button-thermal-bill-captain">
                {label}
              </button>
            );
          })()}
          {!billSettled && !voided && (tabTotal > 0 || billReq) && (
            (canSettle || canWalletScan) ? (
              <button onClick={handleOpenMarkPaid}
                style={{ flex: 1, minWidth: 100, padding: "9px 12px", borderRadius: 9, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 13, fontWeight: 900, cursor: "pointer", letterSpacing: ".5px", fontFamily: "inherit", textTransform: "uppercase" }}>
                {canSettle ? "💰 Settle Bill" : "🎫 Redeem Wallet"}
              </button>
            ) : (r.settleRequested || notified) ? (
              <div
                style={{ flex: 1, minWidth: 100, padding: "9px 12px", borderRadius: 9, background: "#E6F5F2", border: "2px solid #23A094", color: "#0B7", fontSize: 12, fontWeight: 900, letterSpacing: ".3px", fontFamily: "inherit", textTransform: "uppercase", textAlign: "center" }}>
                ✅ Supervisor Notified
              </div>
            ) : (
              <button onClick={() => {
                setSettleRequest(r._docId, { by: captainName, floor: r.floorLabel || r.floor || "" });
                setNotified(true);
              }}
                style={{ flex: 1, minWidth: 100, padding: "9px 12px", borderRadius: 9, background: "#F2C744", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 900, cursor: "pointer", letterSpacing: ".3px", fontFamily: "inherit", textTransform: "uppercase" }}>
                🔔 Notify Supervisor To Settle Bill
              </button>
            )
          )}
          {/* 🆕 2026-07-16 — 🖨 PRINT SETTLED BILL on the settled table's own
              modal (owner request: "if the customer asks for the bill after
              settling, print it from here"). Same shared core as the TABLE
              TRANSACTIONS panel: persisted-stamp amounts, same invoice number,
              DUPLICATE banner on reprint. Hidden for BILL DUE / OWNERS / COMP /
              voided (no real customer bill exists for those). */}
          {billSettled && !voided && isSettledBillReprintable(r) && (
            <button onClick={async () => {
              if (busy) return;
              setBusy("printsettled");
              try {
                await printSettledBillShared(r, captainName);
              } catch (e: any) {
                await centeredAlert("BILL MAY NOT HAVE PRINTED", e?.message || "Check the printer and try again.", "error", true);
              } finally {
                setBusy("");
              }
            }}
              disabled={busy === "printsettled"}
              data-testid="button-print-settled-bill"
              style={{ flex: 1, minWidth: 150, padding: "9px 12px", borderRadius: 9, background: busy === "printsettled" ? "#F4F4F0" : "#fff", border: "2px solid #000", color: "#000", fontSize: 13, fontWeight: 900, cursor: busy === "printsettled" ? "wait" : "pointer", letterSpacing: ".5px", fontFamily: "inherit", textTransform: "uppercase", opacity: busy === "printsettled" ? 0.6 : 1, boxShadow: "2px 2px 0px #000" }}>
              {busy === "printsettled" ? "Printing…" : "🖨 Print Settled Bill"}
            </button>
          )}
          {!billSettled && !voided && (r.billPrintCount || 0) > 0 && (
            <button onClick={async () => {
              // V3 anti-fraud #A2 — pre-flight cap check; abort early w/ clear msg.
              try { await assertCaptainCanVoid(captainName); }
              catch (e: unknown) { await centeredAlert("VOID BLOCKED", e instanceof Error ? e.message : "Void blocked.", "error", true); return; }
              setShowVoidBill(true);
            }}
              title="Use ONLY when bill was printed but customer cannot/will not pay (Manager PIN required)"
              style={{ flex: 1, minWidth: 110, padding: "9px 12px", borderRadius: 9, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 13, fontWeight: 900, cursor: "pointer", letterSpacing: ".5px", fontFamily: "inherit", textTransform: "uppercase" }}>
              🚫 Void Bill
            </button>
          )}
          <button onClick={handleRelease} disabled={busy === "release"}
            style={{ flex: 1, minWidth: 100, padding: "9px 12px", borderRadius: 9, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 13, fontWeight: 900, cursor: "pointer", letterSpacing: ".5px", fontFamily: "inherit", textTransform: "uppercase" }}>
            {busy === "release" ? "..." : "🔓 Release Table"}
          </button>
        </div>
      </div>

      {editRound && <EditOrderModal round={editRound.round} roundIndex={editRound.index} docId={r._docId} captainName={captainName} bookingRef={r.bookingRef} tableId={r.tableId} floorLabel={r.floorLabel} customerName={r.customerName} voidApproved={editRound.voidApproved} noPeak={!!isPastDate || isAggregatorSourceForPeak((r as any).aggregator || (r as any).source)} onClose={() => setEditRound(null)} />}
      {showPaid && <MarkPaidModal reservation={r} captainName={captainName} fullSettle={canSettle} onClose={() => setShowPaid(false)} />}
      {showAddOrder && <AddOrderModal docId={r._docId} tableId={r.tableId} captainName={captainName} isPastDate={isPastDate} noPeak={isAggregatorSourceForPeak((r as any).aggregator || (r as any).source)} onClose={() => setShowAddOrder(false)} />}
      {previewBill && (
        <BillPreviewModal
          r={r} captainName={captainName} snap={previewBill} busy={busy === "printbill"}
          onToggleSc={() => {
            const next = !printScOn;
            setPrintScOn(next);
            const re = computeBillSnapshot(next);
            if (re) setPreviewBill(re);
          }}
          onSetScRate={(rate) => {
            setPrintScRate(rate);
            const re = computeBillSnapshot(undefined, rate);
            if (re) setPreviewBill(re);
          }}
          onCancel={() => setPreviewBill(null)}
          onConfirm={confirmAndPrint}
        />
      )}
      {qrFallback && <WhatsAppQrFallbackModal url={qrFallback.url} reason={qrFallback.reason} customerName={r.customerName || "Guest"} tableId={r.tableId} onClose={() => setQrFallback(null)} />}
      {kotNotice && (
        <div onClick={() => setKotNotice(null)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 99999,
            display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ background: "#fff", border: "2px solid #000", borderRadius: 14,
              boxShadow: "5px 5px 0 #000", maxWidth: 380, width: "100%", overflow: "hidden",
              fontFamily: "'ABC Favorit','Helvetica Neue',Arial,sans-serif" }}>
            <div style={{ background: kotNotice.kind === "ok" ? "#23A094" : "#FF4D4D",
              color: "#fff", padding: "16px 20px", fontWeight: 800, fontSize: 18,
              borderBottom: "2px solid #000" }}>{kotNotice.title}</div>
            <div style={{ padding: "18px 20px", display: "flex", flexDirection: "column", gap: 6 }}>
              {kotNotice.lines.map((ln, i) => (
                <div key={i} style={{ fontSize: 15, fontWeight: i === 0 ? 700 : 500, color: "#111" }}>{ln}</div>
              ))}
              <button onClick={() => setKotNotice(null)}
                style={{ marginTop: 14, alignSelf: "flex-end", background: "#FF90E8", color: "#000",
                  border: "2px solid #000", borderRadius: 10, boxShadow: "2px 2px 0 #000",
                  padding: "10px 22px", fontWeight: 800, fontSize: 15, cursor: "pointer" }}>OK</button>
            </div>
          </div>
        </div>
      )}
      {shareWalletQr && knownWalletSecret && (r.linkedCoverRef || r.bookingRef) && (
        <WhatsAppQrFallbackModal
          url={`https://hodclub.in/?wallet=${encodeURIComponent(r.linkedCoverRef || r.bookingRef || "")}${knownWalletSecret ? `&s=${encodeURIComponent(knownWalletSecret)}` : ""}`}
          reason="captain shared on demand"
          customerName={r.customerName || "Guest"}
          tableId={r.tableId}
          onClose={() => setShareWalletQr(false)}
        />
      )}
      {showReassign && <ReassignTableModal reservation={r} existingTables={existingTables} allReservations={allReservations} captainName={captainName} onClose={() => setShowReassign(false)} />}
      {showVoidBill && (() => {
        // Recompute the same final total the bill printer used so leakage in
        // Reports / voidLog matches the paper bill the customer was handed.
        const allItems: HodOrderItem[] = ((r.tabRounds || []).flatMap((rd) => rd.items || []) as HodOrderItem[])
          .filter((it) => it && it.qty > 0);
        const subtotal = allItems.reduce((s, it) => s + (it.p || 0) * (it.qty || 0), 0);
        const aggForVoid = (r as any).aggregator || (r as any).source || "inhouse";
        const discountPct: number = (r as any).aggregatorDiscount ?? getAggregatorDiscount(aggForVoid) ?? 0;
        // 🆕 2026-06-08 — canonical grand so the VOID slip / leakage figure matches the
        // paper bill the customer was handed (and the wallet), to the rupee.
        const bd = computeHodBreakdownAdjusted(allItems, discountPct, true);
        const billTotal = bd.grandTotal;
        // Derive floor for void slip (matches handleThermalBill).
        const voidFloor: TabletFloor = tableFloorForId(r.tableId);
        return (
          <VoidBillModal
            tableId={r.tableId}
            customerName={r.customerName || ""}
            billTotal={billTotal}
            onCancel={() => setShowVoidBill(false)}
            onConfirm={async ({ pin, reason, notes }) => {
              // Verify Manager PIN inline (don't reuse requireManagerPin's
              // window.prompt — the modal already collected it via masked input).
              if (!(await checkManagerPin(pin))) throw new Error("Wrong Manager PIN.");
              // 1. Persist void (status=voided + voidLog audit). Throws on failure.
              await voidBill(r._docId, {
                by: captainName,
                reason,
                notes,
                billTotal,
                subtotal,
                billPrintCount: r.billPrintCount || 0,
              }, r.bookingRef);
              // 2. Fire void slip to bill printer (best-effort; void persists either way).
              await printBillVoid({
                tableId: r.tableId,
                floorLabel: r.floorLabel,
                customerName: r.customerName,
                staff: captainName,
                billTotal,
                reason,
                notes,
                tabletFloor: voidFloor,
              });
              // V3 anti-fraud #A2 — increment night counter; auto-suspend if cap.
              let suspendNote = "";
              try {
                const stats = await recordCaptainVoidUsage(captainName, billTotal);
                if (stats.suspended) {
                  suspendNote = `\n\n🚫 You have NOW HIT TONIGHT'S VOID CAP (${stats.voidCount} voids · ₹${stats.voidValue}).\nFurther voids are LOCKED until Admin unlocks via Admin Panel → 🔓 Locks tab.`;
                }
              } catch (e) { console.warn("[void-cap] increment failed", e); }
              setShowVoidBill(false);
              // 🆕 2026-07-01 (Khushi) — in-app Gumroad notice, NOT the native
              // browser alert() (ugly "embedded page says…" popup). Reuses the
              // shared kotNotice modal. suspendNote (if any) becomes its own line.
              setKotNotice({
                kind: "warn",
                title: `🚫 BILL VOIDED — ${r.tableId}`,
                lines: [
                  `₹${Math.round(billTotal)} logged as leakage.`,
                  `Reason: ${reason}`,
                  `Table now shows 🚫 VOIDED. Tap "🔓 Release Table" when guests leave.`,
                  ...(suspendNote ? suspendNote.split("\n").map((s) => s.trim()).filter(Boolean) : []),
                ],
              });
            }}
          />
        );
      })()}
    </>
  );
}


// 🆕 2026-05-20 (Khushi) — BILL PREVIEW MODAL.
// Shows the EXACT bill that will print. CONFIRM → real print + Firestore write.
// CANCEL → nothing happens (no bill # consumed, no audit row).
// 🛟 FALLBACK: "PRINT WITHOUT PREVIEW" link bypasses the modal — fires the
// same confirm path directly. Use if the preview ever looks wrong.
function BillPreviewModal({ r, captainName, snap, busy, onToggleSc, onSetScRate, onCancel, onConfirm }: {
  r: HodTableReservation;
  captainName: string;
  snap: {
    items: HodOrderItem[]; subtotal: number; discountPct: number; discountAmt: number;
    afterDiscount: number; scAmt: number; scOn: boolean; scRatePct: number; cgst: number; sgst: number; taxAmt: number;
    finalAmount: number; aggName: string; floor: TabletFloor; isReprint: boolean;
    reprintNumber: number; stale: boolean;
  };
  busy: boolean;
  onToggleSc: () => void;
  onSetScRate: (rate: 10 | 5) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const floorName = snap.floor === "ground" ? "GROUND FLOOR" : snap.floor === "first" ? "FIRST FLOOR" : "ROOFTOP";
  const billNumPreview = `${r._docId.slice(-6).toUpperCase()}-${snap.reprintNumber}`;
  const row = (label: string, val: string, bold = false) => (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", fontSize: bold ? 16 : 14, fontWeight: bold ? 900 : 600, color: "#000" }}>
      <span>{label}</span><span>{val}</span>
    </div>
  );
  return (
    <div onClick={closeOnBackdrop(() => { if (!busy) onCancel(); })}
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 10000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
      <div onClick={(e) => e.stopPropagation()}
        style={{ background: "#fff", border: "2px solid #000", borderRadius: 14, maxWidth: 460, width: "100%", maxHeight: "92vh", overflow: "auto", boxShadow: "none" }}>
        {/* HEADER */}
        <div style={{ padding: "16px 18px", borderBottom: "1px solid #000" }}>
          <div style={{ fontSize: 12, color: "#000", fontWeight: 700, letterSpacing: 1, marginBottom: 4 }}>📋 BILL PREVIEW · NOT YET PRINTED</div>
          <div style={{ fontSize: 22, fontWeight: 900, color: "#000", fontFamily: "inherit" }}>HOUSE OF DOPAMINE</div>
          <div style={{ fontSize: 11, color: "#6B6B6B", marginTop: 2 }}>{floorName} · BILL # {billNumPreview}{snap.isReprint ? ` · REPRINT #${snap.reprintNumber}` : ""}</div>
        </div>
        {/* WARNING BANNERS */}
        {snap.stale && (
          <div style={{ background: "#FF5733", color: "#fff", padding: "10px 18px", fontSize: 13, fontWeight: 800, letterSpacing: .5, textAlign: "center" }}>
            ⚠ BILL CHANGED — RE-CHECK ITEMS BEFORE PRINTING
          </div>
        )}
        {snap.isReprint && !snap.stale && (
          <div style={{ background: "#FBF3D6", color: "#000", padding: "8px 18px", fontSize: 12, fontWeight: 700, letterSpacing: .5, textAlign: "center" }}>
            ⚠ REPRINT — bill #{snap.reprintNumber} for this table
          </div>
        )}
        {/* META — outlined box */}
        <div style={{ padding: "12px 18px" }}>
          <div style={{ border: "1px solid #000", borderRadius: 10, padding: "10px 12px", background: "#fff", fontSize: 13, color: "#000", fontWeight: 600 }}>
            <div><b style={{ color: "#000" }}>TABLE:</b> {r.tableId} · {r.floorLabel || ""}</div>
            <div><b style={{ color: "#000" }}>GUEST:</b> {r.customerName || "—"}{(r as any).partySize ? ` · ${(r as any).partySize} PAX` : ""}</div>
            <div><b style={{ color: "#000" }}>CAPTAIN:</b> {captainName}</div>
            {snap.aggName && snap.aggName !== "inhouse" && (
              <div><b style={{ color: "#000" }}>SOURCE:</b> {snap.aggName.toUpperCase()}{snap.discountPct > 0 ? ` (${snap.discountPct}% off)` : ""}</div>
            )}
          </div>
        </div>
        {/* ITEMS — thin-lined table */}
        <div style={{ padding: "0 18px 12px" }}>
          <div style={{ fontSize: 12, color: "#000", fontWeight: 700, letterSpacing: 1, marginBottom: 8 }}>ITEMS</div>
          <table style={{ width: "100%", borderCollapse: "collapse", background: "#fff" }}>
            <thead>
              <tr>
                <th style={{ width: 44, textAlign: "center", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 6px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: .4 }}>Qty</th>
                <th style={{ textAlign: "left", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 8px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: .4 }}>Item</th>
                <th style={{ width: 78, textAlign: "right", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 8px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: .4 }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {snap.items.map((it, i) => (
                <tr key={i}>
                  <td style={{ textAlign: "center", fontSize: 13, color: "#000", padding: "5px 6px", border: "1px solid #000", fontVariantNumeric: "tabular-nums" }}>{it.qty}×</td>
                  <td style={{ textAlign: "left", fontSize: 13, color: "#000", padding: "5px 8px", border: "1px solid #000" }}>{it.n}</td>
                  <td style={{ textAlign: "right", fontSize: 13, color: "#000", padding: "5px 8px", border: "1px solid #000", fontVariantNumeric: "tabular-nums", fontWeight: 700 }}>₹{Math.round((it.p || 0) * (it.qty || 0))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {/* TOTALS — outlined box */}
        <div style={{ padding: "0 18px 12px" }}>
          <div style={{ border: "1px solid #000", borderRadius: 10, padding: "8px 14px", background: "#fff" }}>
            {row("Subtotal", `₹${Math.round(snap.subtotal)}`)}
            {snap.discountAmt > 0 && row(`Discount (${snap.discountPct}%)`, `−₹${Math.round(snap.discountAmt)}`)}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "4px 0", flexWrap: "wrap", gap: 4 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600, color: "#000", flexWrap: "wrap" }}>
                Service Charge ({snap.scRatePct}%)
                <button onClick={() => { if (!busy) onToggleSc(); }} disabled={busy}
                  data-testid="button-toggle-print-sc"
                  title="Toggle service charge on this printed bill"
                  style={{ position: "relative", width: 42, height: 24, borderRadius: 999, border: "2px solid #000",
                    background: snap.scOn ? "#23A094" : "#fff", cursor: busy ? "wait" : "pointer", padding: 0, transition: "background .2s" }}>
                  <span style={{ position: "absolute", top: 1, left: snap.scOn ? 20 : 2, width: 16, height: 16, borderRadius: "50%", background: "#000", transition: "left .2s" }} />
                </button>
                {/* 🆕 2026-07-12 (owner) — 10% / 5% rate pills on the printed bill
                    (some guests demand a reduced 5% SC). Hidden while SC is waived. */}
                {snap.scOn && ([10, 5] as const).map((rate) => (
                  <button key={rate} onClick={() => { if (!busy && rate !== snap.scRatePct) onSetScRate(rate); }} disabled={busy}
                    data-testid={`button-print-sc-rate-${rate}`}
                    style={{ padding: "2px 9px", borderRadius: 7, border: "2px solid #000", cursor: busy ? "wait" : "pointer",
                      fontSize: 11, fontWeight: 900, letterSpacing: 0.4,
                      background: snap.scRatePct === rate ? "#23A094" : "#fff",
                      color: snap.scRatePct === rate ? "#fff" : "#000" }}>
                    {rate}%
                  </button>
                ))}
                {!snap.scOn && <span style={{ color: "#FF5733", fontWeight: 800, fontSize: 11 }}>· WAIVED</span>}
              </span>
              <span style={{ fontSize: 14, fontWeight: 600, color: "#000" }}>₹{snap.scAmt}</span>
            </div>
            {!snap.scOn && (
              <div style={{ fontSize: 10.5, color: "#8A3B2E", fontWeight: 600, marginTop: -2, marginBottom: 2 }}>
                ⚠ Also waive SC on the Settle Bill screen to match this printed bill.
              </div>
            )}
            {snap.scOn && snap.scRatePct !== 10 && (
              <div style={{ fontSize: 10.5, color: "#8A3B2E", fontWeight: 600, marginTop: -2, marginBottom: 2 }}>
                ⚠ Also set SC to {snap.scRatePct}% on the Settle Bill screen to match this printed bill.
              </div>
            )}
            {row("CGST", `₹${snap.cgst.toFixed(2)}`)}
            {row("SGST", `₹${snap.sgst.toFixed(2)}`)}
            <div style={{ height: 1, background: "#000", margin: "8px 0" }} />
            {row("GRAND TOTAL", `₹${Math.round(snap.finalAmount)}`, true)}
          </div>
        </div>
        {/* BUTTONS */}
        <div style={{ padding: 14, display: "flex", gap: 10, flexDirection: "column" }}>
          <button onClick={onConfirm} disabled={busy}
            data-testid="button-confirm-print-bill"
            style={{ padding: "16px", borderRadius: 10, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 17, fontWeight: 900, letterSpacing: 1, cursor: busy ? "wait" : "pointer", textTransform: "uppercase", boxShadow: "none" }}>
            {busy ? "PRINTING..." : "✓ CONFIRM & PRINT"}
          </button>
          <button onClick={onCancel} disabled={busy}
            style={{ padding: "12px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 700, letterSpacing: .5, cursor: busy ? "wait" : "pointer", textTransform: "uppercase" }}>
            ✗ CANCEL
          </button>
        </div>
      </div>
    </div>
  );
}


function WhatsAppQrFallbackModal({ url, reason, customerName, tableId, onClose }: {
  url: string; reason: string; customerName: string; tableId: string; onClose: () => void;
}) {
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let cancelled = false;
    import("qrcode").then((QR) => {
      QR.toDataURL(url, { width: 320, margin: 1, color: { dark: "#000", light: "#ffffff" } })
        .then((u: string) => { if (!cancelled) setQrDataUrl(u); })
        .catch((e: any) => console.warn("[captain][qr-fallback] generate failed", e));
    });
    return () => { cancelled = true; };
  }, [url]);

  // 🔴 2026-05-18 (Khushi CRITICAL) — captain MUST have multiple ways to share
  // the wallet link if WhatsApp from POS fails: (a) guest scans QR on tablet,
  // (b) copy-link to paste in captain's own WhatsApp/SMS, (c) Web Share API
  // (on a phone tablet, opens native share sheet — WhatsApp, SMS, AirDrop).
  // Wallet itself is ALREADY unlocked at this point (cover doc was minted
  // before WhatsApp was tried), so any of these paths opens the live menu.
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { await centeredAlert("COPY FAILED", "Copy failed — long-press the URL below to copy manually.", "error", true); }
  };
  const shareLink = async () => {
    if (typeof navigator !== "undefined" && (navigator as any).share) {
      try { await (navigator as any).share({ title: "HOD Wallet", text: `Hi ${customerName}, open your HOD wallet:`, url }); return; }
      catch (e) { /* user cancelled or unsupported — fall through to copy */ }
    }
    copyLink();
  };

  return (
    <div onClick={closeOnBackdrop(onClose)}
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 9999,
        display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()}
        style={{ background: "#fff", border: "1px solid #000", borderRadius: 16,
          maxWidth: 360, width: "100%", padding: 20, fontFamily: "'Manrope','Space Grotesk',sans-serif", color: "#000" }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: "#23A094", letterSpacing: .5, marginBottom: 4 }}>
          ✓ WALLET UNLOCKED · Menu opens on any device
        </div>
        <div style={{ fontSize: 19, fontWeight: 900, color: "#000", marginBottom: 4, letterSpacing: .3 }}>
          📱 Share with {customerName}
        </div>
        <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 14 }}>
          Table {tableId} · WhatsApp from POS didn't go through: {reason}
        </div>
        <div style={{ background: "#fff", borderRadius: 12, padding: 12, display: "flex", justifyContent: "center", marginBottom: 14 }}>
          {qrDataUrl
            ? <img src={qrDataUrl} alt="Wallet QR" style={{ width: "100%", maxWidth: 280, display: "block" }} />
            : <div style={{ width: 280, height: 280, display: "flex", alignItems: "center", justifyContent: "center", color: "#666", fontSize: 14 }}>Generating QR…</div>}
        </div>
        <div style={{ fontSize: 12, color: "#6B6B6B", textAlign: "center", marginBottom: 12, wordBreak: "break-all", padding: 8, background: "#fff", borderRadius: 8 }}>
          {url}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
          <button onClick={copyLink}
            style={{ padding: "11px 10px", borderRadius: 9, background: "#fff",
              border: "1px solid #000", color: "#000", fontSize: 13, fontWeight: 800,
              cursor: "pointer", letterSpacing: .4, fontFamily: "inherit", textTransform: "uppercase" }}>
            {copied ? "✓ COPIED" : "📋 COPY LINK"}
          </button>
          <button onClick={shareLink}
            style={{ padding: "11px 10px", borderRadius: 9, background: "rgba(37,211,102,.15)",
              border: "1px solid rgba(37,211,102,.45)", color: "#25D366", fontSize: 13, fontWeight: 800,
              cursor: "pointer", letterSpacing: .4, fontFamily: "inherit", textTransform: "uppercase" }}>
            📤 SHARE
          </button>
        </div>
        <button onClick={onClose}
          style={{ width: "100%", padding: "11px 14px", borderRadius: 9,
            background: "#FF90E8", border: "none",
            color: "#000", fontSize: 14, fontWeight: 900, cursor: "pointer",
            letterSpacing: .5, fontFamily: "inherit", textTransform: "uppercase" }}>
          ✓ Done
        </button>
      </div>
    </div>
  );
}

function BookingRow({ r, captainName, existingTables, allReservations, onClick }: {
  r: HodTableReservation; captainName: string; existingTables: string[]; allReservations: HodTableReservation[]; onClick: () => void;
}) {
  const [showReassign, setShowReassign] = useState(false);
  const [arriving, setArriving] = useState(false);
  const aggName = r.aggregator || r.source || "inhouse";
  const isAgg = aggName !== "inhouse";
  const aggLabel = AGGREGATOR_OPTIONS.find((a) => a.value === aggName)?.label || aggName;
  // 🔴 2026-05-13 — Khushi: show the aggregator's discount % next to the
  // brand name so captains see "ZOMATO DINING -15%" at a glance and know
  // upfront how much will come off the bill (was just "ZOMATO DINING").
  const aggDiscount = r.aggregatorDiscount ?? getAggregatorDiscount(aggName);
  const safeAggDiscount = Number.isFinite(Number(aggDiscount)) ? Number(aggDiscount) : 0;
  const pending = (r.tabRounds || []).filter((rd) => isLivePreparingRound(rd)).length;
  const billReq = r.paymentStatus === "bill_requested";
  const paid = r.paymentStatus === "paid";
  // 🆕 2026-06-07 (Khushi) — prepaid-cover tables carry paymentStatus:"paid" from
  // the cover deposit while the food tab is still OPEN. `paid` stays for the PAID
  // badge, but reassign/overlap/occupancy must key off the TRUE settlement stamp
  // so a still-seated prepaid-cover table isn't treated as free/done.
  const billSettled = isTableBillSettled(r);
  const voided = (r as any).status === "voided";
  const arrived = !!r.actualArrivalTime;
  // 🆕 2026-07-22 (owner: "no leakage at all") — stale unsettled rows (own night
  // over, money still open) can't be SWAPped either: reassigning would move the
  // open tab around instead of forcing settlement.
  const _rowTab = (r.tabRounds || []).reduce((s, rd) => s + (rd.items || []).reduce((ss, it) => ss + (it.p || 0) * (it.qty || 0), 0), 0);
  const rowStaleUnsettled = !billSettled && !voided && _rowTab > 0 && !!r.date && r.date < getOperationalNightStr();
  const canReassign = !billSettled && !voided && !rowStaleUnsettled;
  // 🔴 2026-05-20 (Khushi) — customer-calling outranks bill_due AND pending
  // for visual priority. Captain must see this from the LIST, not just after
  // opening the card.
  const calling = !!r.customerCallRequest;
  // 🆕 2026-05-20 (Khushi) — DOUBLE-BOOKING WARNING.
  // Same table assigned across different time slots (12:40 → 02:50 → 06:35)
  // is BY DESIGN — sequential parties across the night. But if TWO of those
  // are simultaneously active (arrived but not paid/voided), that's a real
  // double-seating conflict. Surface it as a red badge so captain can resolve.
  const activeOnSameTable = (allReservations || []).filter((x) =>
    x.tableId === r.tableId && x._docId !== r._docId &&
    !!x.actualArrivalTime &&
    !isTableBillSettled(x) &&
    (x as any).status !== "voided"
  ).length;
  const hasOverlap = arrived && !billSettled && !voided && activeOnSameTable > 0;

  const borderColor = calling ? "#FF5733"
    : hasOverlap ? "#FF5733"
    : billReq ? "#FF5733"
    : pending > 0 ? "#000"
    : voided ? "#FF5733"
    : "#fff";
  const bg = calling ? "#FFF0EC"
    : hasOverlap ? "#FFF0EC"
    : billReq ? "#FFF0EC"
    : pending > 0 ? "#FBF3D6"
    : "#fff";

  return (
    <>
    <div onClick={onClick}
      className={(calling || billReq) && String(r.tableId || "").trim() ? "pulse-red" : pending > 0 ? "pulse-gold" : ""}
      style={{
        display: "flex", alignItems: "center", gap: 10,
        padding: "10px 12px", marginBottom: 6, borderRadius: 10,
        background: bg, border: `1px solid ${borderColor}`,
        cursor: "pointer", fontFamily: "'Manrope','Space Grotesk',sans-serif",
        transition: "background .15s",
      }}>
      {/* Table id pill — also tap-to-reassign */}
      <button
        onClick={(e) => { e.stopPropagation(); if (canReassign) setShowReassign(true); }}
        disabled={!canReassign}
        title={canReassign ? "Tap to reassign table" : ""}
        style={{ flexShrink: 0, minWidth: 66, textAlign: "center",
          padding: "10px 8px", borderRadius: 10,
          background: "#FF90E8",
          border: "2px solid #F2C744",
          color: "#000", fontSize: 20, fontWeight: 900, letterSpacing: .5,
          cursor: canReassign ? "pointer" : "default",
          fontFamily: "inherit", lineHeight: 1.1,
          boxShadow: "none" }}>
        {r.tableId}
        {canReassign && <div style={{ fontSize: 9, fontWeight: 800, opacity: .85, marginTop: 3, letterSpacing: .5 }}>🔄 SWAP</div>}
      </button>

      {/* Name + meta line */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ fontSize: 18, fontWeight: 900, color: "#6B6B6B",
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            letterSpacing: .3 }}>
            {r.customerName || "—"}
          </span>
          {isAgg && (
            <span style={{ fontSize: 11, fontWeight: 800, padding: "2px 6px", borderRadius: 3,
              background: "#FF5733", color: "#fff", letterSpacing: .4, textTransform: "uppercase" }}>
              {aggLabel} · {safeAggDiscount}%
            </span>
          )}
          {!isAgg && (
            <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 6px", borderRadius: 3,
              background: "#fff", color: "#6B6B6B",
              letterSpacing: .4, textTransform: "uppercase" }}>
              In-House
            </span>
          )}
        </div>
        <div style={{ display: "flex", gap: 10, fontSize: 13, color: "#000", marginTop: 3, fontWeight: 600 }}>
          <span>👥 {r.partySize || "?"}p</span>
          <span>🕐 {r.arrivalTime || "—"}</span>
          {r.phone && <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>📱 {r.phone}</span>}
          {/* 🆕 2026-07-23 (owner) — show WHO is handling the table right on the
              list row, from creation / first KOT (not only after settle). */}
          {(() => {
            const cap = handlingCaptainOf(r);
            return cap ? (
              <span style={{ background: "#E6F5F2", border: "1px solid #23A094", color: "#0F766E", fontWeight: 900, padding: "1px 6px", borderRadius: 4, letterSpacing: .3 }}>
                🧑‍✈️ {cap.toUpperCase()}
              </span>
            ) : null;
          })()}
        </div>
        {hasOverlap && (
          <div style={{ marginTop: 4, fontSize: 11, fontWeight: 900, color: "#FF5733", letterSpacing: .4, textTransform: "uppercase" }}>
            ⚠ {activeOnSameTable + 1} GUESTS ACTIVE ON {r.tableId} — REASSIGN ONE
          </div>
        )}
      </div>

      {/* Status badges (right side) */}
      <div style={{ flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3 }}>
        {calling && (
          <span style={{ fontSize: 12, fontWeight: 900, padding: "3px 8px", borderRadius: 4,
            background: "#FF5733", color: "#fff", letterSpacing: .4, boxShadow: "none" }}>🔔 CALLING</span>
        )}
        {voided ? (
          <span style={{ fontSize: 11, fontWeight: 900, padding: "2px 6px", borderRadius: 4,
            background: "#FF5733", color: "#fff", letterSpacing: .3 }}>🚫 VOIDED</span>
        ) : paid ? (
          <span style={{ fontSize: 11, fontWeight: 800, padding: "2px 6px", borderRadius: 4,
            background: "#FBF3D6", border: "1px solid #000",
            color: "#000", letterSpacing: .3 }}>✅ PAID</span>
        ) : billReq ? (
          <span style={{ fontSize: 11, fontWeight: 900, padding: "2px 6px", borderRadius: 4,
            background: "#FFF0EC", border: "1px solid #FF5733",
            color: "#FF5733", letterSpacing: .3 }}>🧾 BILL DUE</span>
        ) : pending > 0 ? (
          <span style={{ fontSize: 11, fontWeight: 800, padding: "2px 6px", borderRadius: 4,
            background: "#FBF3D6", border: "1px solid #000",
            color: "#000", letterSpacing: .3 }}>🔴 {pending} PENDING</span>
        ) : arrived ? (
          <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 6px", borderRadius: 4,
            background: "#fff", border: "1px solid #000",
            color: "#6B6B6B", letterSpacing: .3 }}>✓ ARRIVED</span>
        ) : (
          <button
            onClick={async (e) => {
              e.stopPropagation();
              if (arriving) return;
              if (!(await centeredConfirm("MARK ARRIVED", `Mark ${r.customerName || "this guest"} as arrived?`, "YES", "CANCEL", true))) return;
              setArriving(true);
              try {
                await markGuestArrived(r._docId, r.bookingRef, captainName);
                // 🔴 2026-05-18 (Khushi CRITICAL) — inline arrival tap MUST also
                // mint the cover doc for non-inhouse sources (WA bot, aggregators)
                // or the customer wallet page stays locked. Idempotent — safe to
                // run on re-tap or for an already-arrived row. Mirrors Door Mode.
                if (r.bookingRef) {
                  const src = (r.aggregator || (r as any).source || "inhouse").toLowerCase();
                  if (src !== "inhouse") {
                    try {
                      await ensureCoverForAggregatorArrival({
                        bookingRef: r.bookingRef,
                        name: r.customerName || "",
                        phone: (r as any).phone || (r as any).customerPhone || "",
                        source: src,
                        partySize: r.partySize,
                        tableId: r.tableId,
                        tableReservationDocId: r._docId,
                        walletSecret: r.walletSecret,
                        staffName: captainName,
                      });
                    } catch (e) { console.warn("[captain][inline-arrive] cover mint failed", e); }
                  }
                }
              } catch {}
              setArriving(false);
            }}
            disabled={arriving}
            style={{ fontSize: 12, fontWeight: 900, padding: "5px 9px", borderRadius: 6,
              background: "#FF90E8", border: "none",
              color: "#000", letterSpacing: .4, cursor: arriving ? "default" : "pointer",
              fontFamily: "'Manrope','Space Grotesk',sans-serif", textTransform: "uppercase",
              opacity: arriving ? .6 : 1, lineHeight: 1.1 }}
            title="Tap to mark this guest as arrived"
          >
            {arriving ? "..." : "🚶 Guest Arrived"}
          </button>
        )}
        <span style={{ fontSize: 11, color: "#6B6B6B" }}>tap →</span>
      </div>
    </div>
    {showReassign && (
      <ReassignTableModal
        reservation={r}
        existingTables={existingTables}
        allReservations={allReservations}
        captainName={captainName}
        onClose={() => setShowReassign(false)}
      />
    )}
    </>
  );
}

function BookingDetailModal({ r, captainName, playAlert, existingTables, allReservations, isPastDate, canSettle = true, canWalletScan, onClose, onSeatAnother }: {
  r: HodTableReservation; captainName: string; playAlert: (u: boolean) => void;
  existingTables: string[]; allReservations: HodTableReservation[]; isPastDate?: boolean; canSettle?: boolean; canWalletScan?: boolean; onClose: () => void;
  onSeatAnother?: (tableId: string) => void;
}) {
  return (
    <div onClick={closeOnBackdrop(onClose)}
      style={{ position: "fixed", inset: 0,
        background: "#F4F4F0",
        zIndex: 9998,
        display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start",
        padding: "10px 8px" }}>
      {/* 🆕 2026-06-03 v3.200 (Khushi) — the table detail used to render in a
          narrow 640px centred card; captains wanted it to FILL THE SCREEN so
          rounds + action buttons are big and easy to tap on the tablet. Now
          full-width (maxWidth 1280) + light #F4F4F0 backdrop (was a dark
          rgba(0,0,0,.55) scrim Khushi read as a "black background"). */}
      <div onClick={(e) => e.stopPropagation()}
        style={{ width: "100%", maxWidth: 1280, height: "calc(100vh - 20px)", position: "relative", display: "flex", flexDirection: "column" }}>
        {/* 🆕 2026-06-25 (Khushi) — header row: Seat Walk-In / Create Table sits at
            the TOP of the popup next to ✕ CLOSE, kept SEPARATE from the booking's
            own action buttons (ADD ORDER / REASSIGN / SEND MENU / RELEASE) below.
            It opens the WalkInModal pre-filled with THIS table so the captain can
            book the same table's next slot without backing out. */}
        {/* 🆕 2026-06-25 (Khushi) — header lives OUTSIDE the scroll area (flex
            child, not sticky) and the booking content scrolls in its own body
            below, so rounds can NEVER bleed through behind these buttons. */}
        <div style={{ flexShrink: 0, zIndex: 5, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8, background: "#F4F4F0", paddingBottom: 10, borderBottom: "2px solid #000" }}>
          {!!String(r.tableId || "").trim() && onSeatAnother && !isPastDate ? (
            <button onClick={() => onSeatAnother(String(r.tableId || "").trim())}
              style={{ padding: "10px 18px", borderRadius: 8, background: "#FF90E8",
                border: "2px solid #000", color: "#000",
                fontSize: 14, fontWeight: 900, cursor: "pointer",
                fontFamily: "'Manrope','Space Grotesk',sans-serif", letterSpacing: .5 }}>
              🚶 Seat Walk-In / Create Table
            </button>
          ) : <span />}
          <button onClick={onClose}
            style={{ padding: "10px 18px", borderRadius: 8, background: "#FF5733",
              border: "2px solid #000", color: "#fff",
              fontSize: 14, fontWeight: 900, cursor: "pointer",
              fontFamily: "'Manrope','Space Grotesk',sans-serif", letterSpacing: .5 }}>
            ✕ CLOSE
          </button>
        </div>
        {/* 🆕 2026-05-20 (Khushi) — soft gold glow ONLY, no outer border.
            TableCard already paints its own 2px status-driven border; adding
            another here caused the dual-outline Khushi flagged. */}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
          <div style={{ boxShadow: "none", borderRadius: 16 }}>
            <TableCard r={r} captainName={captainName} playAlert={playAlert} existingTables={existingTables} allReservations={allReservations} isPastDate={isPastDate} canSettle={canSettle} canWalletScan={canWalletScan} onSeatAnother={onSeatAnother} />
          </div>
        </div>
      </div>
    </div>
  );
}

// 🆕 2026-05-20 (Khushi spec) — Floor-plan dashboard replaces the list view.
// 3 tabs (Ground/Dining/Rooftop) over the SAME SVG layout the customer site
// uses, with 4 status states per table:
//   WHITE  + plus    = free  (tap → walk-in modal pre-filled w/ tableId+floor)
//   RED    blinking  = bill due / customer calling (shows queue # by oldest-first)
//   ORANGE blinking  = waiting kitchen (shows mins since earliest preparing round)
//   GREEN            = eating (shows running tab ₹ inclusive of taxes)
// Tap any occupied table = open existing BookingDetailModal (no backend change).
// 🛟 FALLBACK: if floor-plan crashes, KPI tiles + search bar remain functional
// and captain can still open tables via the orphan-calls strip + waiter-call
// banner. Walk-in CTA above is unchanged so seating still works.
// 🆕 2026-06-25 — shared known-floor set for proxy-on-map homing (used by both
// proxyTiles and the off-map exclusion). Hoisted so we don't allocate per row.
const KNOWN_FLOOR_KEYS = new Set<string>(["dance", "dining", "rooftop"]);

type FloorTableStatus =
  | { state: "free" }
  | { state: "red"; r: HodTableReservation; ts: number; queue?: number }
  | { state: "orange"; r: HodTableReservation; since: number }
  | { state: "green"; r: HodTableReservation; tab: number };

function FloorPlanView({
  reservations, customerSearch, pendingFilter, activeWaiterCallTableIds,
  readyKDSResIds,
  onSelectReservation, onSelectFreeTable,
  focusFloorKey, focusModeOn, tabletFloorLabel, onToggleFocusMode,
}: {
  reservations: HodTableReservation[];
  customerSearch: string;
  // 🔴 2026-05-20 — when captain taps a KPI tile (Calling/Pending/Bill Due),
  // we narrow the visual map to matching tables AND auto-jump to the floor
  // that has at least one match, so a ping on the rooftop can't hide while
  // captain stares at dining.
  pendingFilter: "" | "pending" | "bill" | "calling" | "ready";
  activeWaiterCallTableIds: Set<string>;
  // 🍳 2026-05-21 (Khushi) — set of reservation _docIds with at least one
  // KDS item in status="ready" (chef bumped, captain hasn't picked up yet).
  // Used to pulse those table tiles GREEN on the floor map so captain spots
  // ready food from across the room without opening the card.
  readyKDSResIds: Set<string>;
  onSelectReservation: (docId: string) => void;
  onSelectFreeTable: (tableId: string, floorKey: FloorKey, floorLabel: string) => void;
  // 🆕 2026-05-26 v3.10 — Focus Mode. focusFloorKey is non-null only when ON
  // AND the tablet has a floor set. Used to (a) render the gold status pill
  // above the floor tabs and (b) auto-pin the SVG tab to that floor so the
  // captain doesn't see empty-looking floors they don't own.
  focusFloorKey: FloorKey | null;
  focusModeOn: boolean;
  tabletFloorLabel: string | null;
  onToggleFocusMode: () => void;
}) {
  const [activeFloor, setActiveFloor] = useState<FloorKey>(focusFloorKey || "dining");
  // 🆕 2026-05-26 v3.10 — when focus mode flips ON (or the tablet's floor
  // changes), snap the SVG to that floor so captain isn't staring at an empty
  // dining map when their tablet owns rooftop. When focus mode flips OFF the
  // captain keeps whichever tab they last had — no surprise jumps.
  useEffect(() => { if (focusFloorKey) setActiveFloor(focusFloorKey); }, [focusFloorKey]);
  // Tick every 30s so ORANGE timers refresh on screen without re-querying Firestore.
  const [, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => setTick(t => t + 1), 30000); return () => clearInterval(id); }, []);

  const q = customerSearch.trim().toLowerCase();

  // 🔴 2026-05-20 — Reservations are matched by tableId ONLY (case-insensitive).
  // Strict floor match was previously failing for legacy/aggregator rows whose
  // `floor` field is missing or stale — those tables falsely showed as FREE.
  // tableId is globally unique across all 3 floors (no collisions in
  // TABLE_OPTIONS), so a tableId-only match is safe AND fail-open.
  // 🛟 FALLBACK: reservations whose tableId is unknown to HOD_TABLES (e.g. POS
  // has FD13/SMK3 but customer-site SVG never added those nodes, or a Proxy-N
  // walk-in, or a typo) get surfaced in the off-map overflow strip below.
  // 🆕 2026-06-12 v3.257 — same-table conflict resolution. A table can end up
  // with TWO non-cancelled reservations (e.g. an 8pm advance assignment + a
  // 7:40pm walk-in seated on the SAME table). The old code did m.set(id,r) in
  // raw array order, so the LAST row won the floor tile — which could be the
  // stale EMPTY assignment, HIDING the booking that actually has live orders
  // (captain clicks the table → sees the no-transaction 8pm row while the real
  // orders/KOT/bill sit invisible). Now the reservation with the most "live"
  // activity wins the tile (orders-to-fire > orders > bill/call > seated >
  // stale assignment), so the table the guest is really sitting at is what
  // blinks. The shadowed booking (if it has its OWN live activity) is surfaced
  // in the off-map strip below so a second active booking is never hidden.
  const _occScore = (r: HodTableReservation): number => {
    let s = 0;
    const rounds = r.tabRounds || [];
    if (rounds.some(rd => isLivePreparingRound(rd))) s += 16; // KOT not yet printed (empty husk excluded)
    if (rounds.length) s += 8;                                  // has any orders
    if (r.paymentStatus === "bill_requested") s += 8;
    if (r.customerCallRequest) s += 8;
    if (r.actualArrivalTime) s += 4;                            // physically seated
    return s;
  };
  const reservationByTableId = useMemo(() => {
    const m = new Map<string, HodTableReservation>();
    reservations.forEach(r => {
      if ((r as any).status === "cancelled") return;
      const id = (r.tableId || "").toUpperCase();
      if (!id) return;
      const prev = m.get(id);
      // Higher live-activity score wins the tile; ties keep the first seen
      // (stable, no churn). An empty assignment can never displace a table
      // that already has orders/bill/call.
      if (!prev || _occScore(r) > _occScore(prev)) m.set(id, r);
    });
    return m;
  }, [reservations]);

  // Compute red-state score (min of all known event timestamps) for a reservation.
  const redEventTs = (r: HodTableReservation): number => {
    const cands: number[] = [];
    const callAtRaw = r.customerCallRequest && (r.customerCallRequest as any).at;
    if (callAtRaw) { const t = new Date(callAtRaw).getTime(); if (t) cands.push(t); }
    const billAtRaw = (r as any).billRequestedAt;
    if (billAtRaw) { const t = new Date(billAtRaw).getTime(); if (t) cands.push(t); }
    if (!cands.length) {
      const t = new Date((r as any).bookedAt || 0).getTime();
      if (t) cands.push(t);
    }
    return cands.length ? Math.min(...cands) : Date.now();
  };

  // Per-floor occupancy + per-floor matches for the active filter.
  const floorStats = useMemo(() => {
    const out: Record<FloorKey, { occ: number; matches: number }> = {
      dance: { occ: 0, matches: 0 }, dining: { occ: 0, matches: 0 }, rooftop: { occ: 0, matches: 0 },
    };
    (Object.keys(HOD_TABLES) as FloorKey[]).forEach(fk => {
      HOD_TABLES[fk].tables.forEach(t => {
        const r = reservationByTableId.get(t.id.toUpperCase());
        if (!r) return;
        out[fk].occ += 1;
        const isCalling = !!r.customerCallRequest || activeWaiterCallTableIds.has(t.id.toLowerCase());
        const isBill = r.paymentStatus === "bill_requested";
        const isPending = (r.tabRounds || []).some(rd => isLivePreparingRound(rd));
        const matchesQ = q && [r.customerName, r.phone, r.tableId, r.bookingRef].filter(Boolean).join(" ").toLowerCase().includes(q);
        if (pendingFilter === "calling" && isCalling) out[fk].matches += 1;
        else if (pendingFilter === "bill" && isBill) out[fk].matches += 1;
        else if (pendingFilter === "pending" && isPending) out[fk].matches += 1;
        else if (pendingFilter === "ready" && readyKDSResIds.has(r._docId)) out[fk].matches += 1;
        else if (!pendingFilter && matchesQ) out[fk].matches += 1;
      });
    });
    return out;
  // 🆕 2026-05-26 v3.10 (code-review fix) — include readyKDSResIds so the
  // READY KPI count + auto-jump re-fire when chef bumps a new item; without
  // this, ready-state changes were stale until another dep churned.
  }, [reservationByTableId, activeWaiterCallTableIds, pendingFilter, q, readyKDSResIds]);

  // Auto-jump to floor with the first match when filter/search changes OR
  // when a NEW realtime match arrives on another floor while a filter is on
  // (e.g., new customerCallRequest on rooftop while captain stares at dining).
  // Deps include floorStats so incoming pings re-trigger the jump check.
  useEffect(() => {
    if (!pendingFilter && !q) return;
    if (floorStats[activeFloor].matches > 0) return;
    const target = (["dance","dining","rooftop"] as FloorKey[]).find(k => floorStats[k].matches > 0);
    if (target && target !== activeFloor) setActiveFloor(target);
  }, [pendingFilter, q, floorStats, activeFloor]);

  const floorData = HOD_TABLES[activeFloor];

  // 🆕 2026-06-25 (Khushi) — PROXY / EXTRA tables now render as circles ON the
  // floor map (named "Proxy-N") and behave like any real table (red/orange/
  // green states, tap-to-open), instead of only living in the off-map strip.
  // A proxy is matched to its floor by the `floor` field it was created with
  // (dance/dining/rooftop). They're laid out in a band BELOW the room layout
  // (the viewBox is extended at render time) so they never overlap real tiles.
  const proxyTiles = useMemo<FloorTable[]>(() => {
    const out: FloorTable[] = [];
    const seen = new Set<string>();
    reservations.forEach((r) => {
      if ((r as any).status === "cancelled") return;
      const id = r.tableId || "";
      if (!/^proxy-/i.test(id)) return;
      const fk = (r.floor || "").toLowerCase();
      if (!KNOWN_FLOOR_KEYS.has(fk) || fk !== activeFloor) return; // legacy/unknown-floor proxies stay in off-map strip
      const up = id.toUpperCase();
      if (seen.has(up)) return;
      seen.add(up);
      out.push({ id, seats: r.partySize || 2, sh: "circle", cx: 0, cy: 0, r: 34 });
    });
    out.sort((a, b) => (parseInt(a.id.replace(/\D/g, ""), 10) || 0) - (parseInt(b.id.replace(/\D/g, ""), 10) || 0));
    const parts = floorData.vb.split(/\s+/).map(Number);
    const vbW = parts[2] || 500, vbH = parts[3] || 430;
    const perRow = Math.max(1, Math.floor((vbW - 40) / 96));
    out.forEach((t, i) => {
      const col = i % perRow, row = Math.floor(i / perRow);
      t.cx = 52 + col * 96;
      t.cy = vbH + 74 + row * 84;
    });
    return out;
  }, [reservations, activeFloor, floorData.vb]);
  const renderTables = useMemo<FloorTable[]>(() => [...floorData.tables, ...proxyTiles], [floorData.tables, proxyTiles]);

  const statuses = useMemo(() => {
    const m = new Map<string, FloorTableStatus>();
    renderTables.forEach((t) => {
      const r = reservationByTableId.get(t.id.toUpperCase());
      if (!r) { m.set(t.id, { state: "free" }); return; }
      // Waiter-call header taps mirror to customerCallRequest but can fail
      // silently (no linkedTableRef / prod rules) — so we also flip the table
      // to RED if there's an active unmatched waiterCall keyed to this table.
      // 🆕 2026-07-22 (owner: "no leakage at all") — STALE UNSETTLED override:
      // a table whose own night is over with money still open renders RED and
      // blinking, ahead of every other state, so it can't hide as a calm
      // green/orange tile when the captain views that past night.
      const _rst = ((r as any).status || "").toLowerCase();
      const _rTab = (r.tabRounds || []).reduce((s, rd) => s + (rd.items || []).reduce((ss, it) => ss + (it.p || 0) * (it.qty || 0), 0), 0);
      if (!!r.date && r.date < getOperationalNightStr() && !isTableBillSettled(r) && _rst !== "voided" && _rTab > 0) {
        m.set(t.id, { state: "red", r, ts: new Date(r.date + "T19:00:00+05:30").getTime() || 0 });
        return;
      }
      const calling = !!r.customerCallRequest || activeWaiterCallTableIds.has(t.id.toLowerCase());
      const billDue = r.paymentStatus === "bill_requested";
      if (calling || billDue) {
        m.set(t.id, { state: "red", r, ts: redEventTs(r) });
        return;
      }
      // 🆕 2026-05-20 (Khushi spec correction) — RED vs ORANGE means:
      //   RED    = round PLACED but KOT NOT YET PRINTED (status="preparing")
      //            → captain action needed: HIT PRINT KOT
      //   ORANGE = KOT printed, kitchen cooking (status="activated")
      //            → waiting timer ticks from activatedAt
      //   GREEN  = all rounds served (or no rounds)
      // Previously preparing = orange, activated never surfaced as orange so a
      // table whose KOT was already fired showed GREEN (FD17 bug Khushi caught).
      const preparing = (r.tabRounds || []).filter(rd => isLivePreparingRound(rd));
      if (preparing.length) {
        const earliest = preparing.reduce((min, rd) => {
          const t = new Date((rd as any).placedAt || 0).getTime();
          return t && t < min ? t : min;
        }, Date.now());
        m.set(t.id, { state: "red", r, ts: earliest });
        return;
      }
      const activated = (r.tabRounds || []).filter(rd => rd.status === "activated");
      if (activated.length) {
        const earliest = activated.reduce((min, rd) => {
          const t = new Date((rd as any).activatedAt || (rd as any).placedAt || 0).getTime();
          return t && t < min ? t : min;
        }, Date.now());
        m.set(t.id, { state: "orange", r, since: earliest });
        return;
      }
      // Reservation exists but no preparing/billed → seated & eating. Tab total
      // is inclusive of taxes via computeHodBreakdown (same math the customer
      // wallet shows, so captain ₹ == customer ₹).
      const allItems = (r.tabRounds || []).flatMap(rd => rd.items || []);
      const tab = allItems.length ? computeHodBreakdown(allItems).grandTotal : 0;
      m.set(t.id, { state: "green", r, tab });
    });
    // Assign queue # to RED tables (oldest event first = #1).
    const reds: Array<[string, FloorTableStatus]> = [];
    m.forEach((s, id) => { if (s.state === "red") reds.push([id, s]); });
    reds.sort((a, b) => (a[1] as any).ts - (b[1] as any).ts);
    reds.forEach(([id, s], i) => m.set(id, { ...(s as any), queue: i + 1 }));
    return m;
  }, [renderTables, reservationByTableId, activeWaiterCallTableIds]);

  // Filter-match set — tables matching the active KPI filter OR the search
  // query. When non-empty, non-matching tables get dimmed so the captain's eye
  // jumps straight to the action. Matched tables also get a dashed gold ring.
  const filterMatches = useMemo(() => {
    const s = new Set<string>();
    renderTables.forEach((t) => {
      const st = statuses.get(t.id);
      if (!st || st.state === "free") return;
      const r = (st as any).r as HodTableReservation;
      if (pendingFilter === "calling" && st.state === "red" &&
          (!!r.customerCallRequest || activeWaiterCallTableIds.has(t.id.toLowerCase()))) {
        s.add(t.id); return;
      }
      if (pendingFilter === "bill" && r.paymentStatus === "bill_requested") { s.add(t.id); return; }
      // 🐛 2026-05-25 v3.6 (Khushi BUG REPORT) — was `state === "orange"` which
      // is WRONG per the 2026-05-20 state semantics fix above:
      //   RED   = preparing (KOT NOT yet printed) ← what "Pending" means
      //   ORANGE = activated (cooking)
      // The KPI counter (line ~4440) correctly sums `preparing` rounds, so
      // the badge said "1 PENDING" but the floor map highlighted nothing
      // because no table was in state==="orange". Fix: gate on the actual
      // preparing-round predicate, identical to floorStats (line ~3928).
      if (pendingFilter === "pending" && (r.tabRounds || []).some(rd => isLivePreparingRound(rd))) { s.add(t.id); return; }
      if (pendingFilter === "ready" && readyKDSResIds.has(r._docId)) { s.add(t.id); return; }
      if (!pendingFilter && q) {
        const hay = [r.customerName, r.phone, r.tableId, r.bookingRef].filter(Boolean).join(" ").toLowerCase();
        if (hay.includes(q)) s.add(t.id);
      }
    });
    return s;
  // 🆕 2026-05-26 v3.10 (code-review fix) — include readyKDSResIds so map
  // highlighting refreshes the moment chef bumps an item (was stale before).
  }, [q, pendingFilter, statuses, renderTables, activeWaiterCallTableIds, readyKDSResIds]);
  const hasActiveFilter = !!pendingFilter || !!q;

  // 🛟 Off-map reservations: any non-cancelled reservation whose tableId is NOT
  // a node on any floor of HOD_TABLES. Sources: POS-only tables (FD13/SMK3),
  // Proxy-N walk-ins, typos, legacy aggregator imports. Surface as a strip
  // below the map so captain can still open them — never silently hidden.
  const allMapTableIds = useMemo(() => {
    const s = new Set<string>();
    (Object.keys(HOD_TABLES) as FloorKey[]).forEach(fk =>
      HOD_TABLES[fk].tables.forEach(t => s.add(t.id.toUpperCase())));
    return s;
  }, []);
  const offMapReservations = useMemo(() => {
    return reservations.filter(r => {
      if ((r as any).status === "cancelled") return false;
      const id = (r.tableId || "").toUpperCase();
      // No table assigned → surface so captain can assign one.
      if (!id) return true;
      // HOD_TABLES tile (regular floor SVG): captain accesses this booking via
      // the floor tile + multi-slot picker (v3371). Never duplicate it here.
      if (allMapTableIds.has(id)) return false;
      // 🆕 2026-06-25 (Khushi) — a Proxy-N with a valid floor now renders ON the
      // floor map (see proxyTiles), so its WINNER must NOT also appear in the
      // off-map strip (it would duplicate). Shadow bookings on the same proxy
      // with their own live activity still surface here so nothing is hidden.
      const isHomedProxy = /^proxy-/i.test(r.tableId || "") &&
        KNOWN_FLOOR_KEYS.has((r.floor || "").toLowerCase());
      const winner = reservationByTableId.get(id);
      if (winner && winner._docId === r._docId) return isHomedProxy ? false : true;
      return _occScore(r) > 0;
    });
  }, [reservations, allMapTableIds, reservationByTableId]);

  const colorFor = (state: FloorTableStatus["state"]) => {
    if (state === "free")   return { stroke: "#000", fill: "#fff", text: "#000" };
    if (state === "red")    return { stroke: "#FF5733", fill: "#FF5733",   text: "#fff" };
    if (state === "orange") return { stroke: "#F59E0B", fill: "#F2C744",  text: "#000" };
    return                       { stroke: "#23A094", fill: "#E6F5F2",   text: "#23A094" };
  };
  const fmtMins = (since: number) => {
    const m = Math.max(0, Math.floor((Date.now() - since) / 60000));
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h${m % 60 ? (m % 60) + "m" : ""}`;
  };

  const renderTable = (t: FloorTable) => {
    const s = statuses.get(t.id) || { state: "free" as const };
    const c = colorFor(s.state);
    const blink = s.state === "red" || s.state === "orange";
    const matched = filterMatches.has(t.id);
    // Dim when a filter is on AND this table isn't a match — but never dim a
    // RED state (a customer-calling table must stay loud even outside filter).
    const dimmed = hasActiveFilter && !matched && s.state !== "red";
    let cx = 0, cy = 0;
    let shape: ReactElement;
    const shapeProps = {
      fill: c.fill, stroke: c.stroke, strokeWidth: 2.2,
      style: { cursor: "pointer", filter: blink ? `drop-shadow(0 0 6px ${c.stroke})` : undefined },
    };
    if (t.sh === "circle") {
      cx = t.cx!; cy = t.cy!;
      shape = <circle cx={cx} cy={cy} r={t.r} {...shapeProps} />;
    } else if (t.sh === "rect") {
      cx = (t.x || 0) + (t.w || 0) / 2;
      cy = (t.y || 0) + (t.h || 0) / 2;
      shape = <rect x={t.x} y={t.y} width={t.w} height={t.h} rx={6} {...shapeProps} />;
    } else {
      cx = t.cx!; cy = t.cy!;
      const r = t.r!;
      const points = `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
      shape = <polygon points={points} {...shapeProps} />;
    }
    // 🆕 2026-05-20 (Khushi) — badge updates:
    //   RED   → "Q#N" (was "#N") so captain reads "Queue #1" without guessing
    //   ORANGE → running tab ₹ + mins-since-KOT, e.g. "₹1185 · 29m"
    //   GREEN  → running tab ₹ if there's a bill, else "A" (assigned, customer
    //            not arrived yet) so captain can tell an assigned-but-empty
    //            table from one that's actively eating with no order yet.
    let badge = "";
    // 🆕 2026-05-20 (Khushi) — free tiles show pax capacity ("2p", "4p", "6p")
    // so captain reads seat counts at a glance without tapping in.
    if (s.state === "free") badge = `${t.seats}p`;
    else if (s.state === "red" && (s as any).queue) badge = `#Q${(s as any).queue}`;
    else if (s.state === "orange") {
      // 🆕 2026-05-20 (Khushi) — orange: timer in the middle slot, ₹ moves to
      // top-right corner (rendered separately below as `cornerPrice`).
      badge = fmtMins((s as any).since);
    }
    else if (s.state === "green") {
      const r = (s as any).r as HodTableReservation;
      const tab = (s as any).tab;
      if (tab > 0) badge = `₹${tab}`;
      // 🆕 2026-05-20 (Khushi) — any green tile WITHOUT an order = "A"
      // (assigned). Don't show "4p" for "arrived but not ordered" — Khushi
      // found it confusing vs "FD2: A" / "SMK8: 4p" on the same screen.
      else badge = "A";
    }

    const onClick = () => {
      if (s.state === "free") onSelectFreeTable(t.id, activeFloor, floorData.label);
      else onSelectReservation(((s as any).r as HodTableReservation)._docId);
    };

    // 🆕 2026-05-20 (Khushi) — top-right ₹ corner label for ORANGE tables.
    // Captain sees running tab ₹ even while the timer occupies the middle slot.
    let cornerPrice = "";
    let cornerX = cx, cornerY = cy;
    if (s.state === "orange") {
      const orgR = (s as any).r as HodTableReservation;
      const items = (orgR.tabRounds || []).flatMap(rd => rd.items || []);
      const tab = items.length ? computeHodBreakdown(items).grandTotal : 0;
      if (tab > 0) {
        cornerPrice = `₹${tab}`;
        if (t.sh === "rect") {
          cornerX = (t.x || 0) + (t.w || 0) - 3;
          cornerY = (t.y || 0) + 9;
        } else if (t.sh === "circle") {
          const rad = t.r || 0;
          cornerX = cx + rad * 0.62;
          cornerY = cy - rad * 0.55;
        } else {
          const rad = t.r || 0;
          cornerX = cx + rad * 0.45;
          cornerY = cy - rad * 0.35;
        }
      }
    }

    // 🍳 2026-05-21 (Khushi) — pulse animations for tile-level alerts.
    // GREEN pulse trumps amber: a table with ready food needs immediate
    // service even if some other dish is still cooking.
    const resForTile = (s as any).r as HodTableReservation | undefined;
    const tileReady = !!(resForTile && readyKDSResIds.has(resForTile._docId));
    const tileClasses: string[] = [];
    if (blink) tileClasses.push("hod-flash");
    if (tileReady) tileClasses.push("hod-tile-ready");
    else if (s.state === "orange") tileClasses.push("hod-tile-orange");
    return (
      <g key={t.id} onClick={onClick} className={tileClasses.join(" ") || undefined} style={{ cursor: "pointer", opacity: dimmed ? 0.28 : 1, transition: "opacity .2s" }}>
        {matched && t.sh === "circle" && <circle cx={cx} cy={cy} r={(t.r || 0) + 4} fill="none" stroke="#000" strokeWidth={1.5} strokeDasharray="3 3" />}
        {matched && t.sh === "rect" && <rect x={(t.x || 0) - 4} y={(t.y || 0) - 4} width={(t.w || 0) + 8} height={(t.h || 0) + 8} rx={8} fill="none" stroke="#000" strokeWidth={1.5} strokeDasharray="3 3" />}
        {shape}
        {/* 🍳 2026-05-21 (Khushi) — marching-dash green ring around the tile
            when food is READY at the pass. Swaps the previous green dot for
            a more eye-catching rotating dashed outline. Disappears the moment
            captain taps ✓ PICKED UP (or ✓ MARK SERVED inside the card) because
            tileReady recomputes from the live posKDSItems subscription. */}
        {tileReady && t.sh === "circle" && (
          <circle cx={cx} cy={cy} r={(t.r || 0) + 5} className="hod-tile-ready-ring" />
        )}
        {tileReady && t.sh === "rect" && (
          <rect x={(t.x || 0) - 5} y={(t.y || 0) - 5} width={(t.w || 0) + 10} height={(t.h || 0) + 10} rx={8} className="hod-tile-ready-ring" />
        )}
        {tileReady && t.sh !== "circle" && t.sh !== "rect" && (
          /* Diamond / polygon — ring rendered as a slightly larger polygon. */
          <polygon
            points={`${cx},${cy - ((t.r || 0) + 5)} ${cx + ((t.r || 0) + 5)},${cy} ${cx},${cy + ((t.r || 0) + 5)} ${cx - ((t.r || 0) + 5)},${cy}`}
            className="hod-tile-ready-ring"
          />
        )}
        <text x={cx} y={cy - 2} textAnchor="middle" fontSize="11" fontWeight={900}
          fill={c.text} fontFamily="'Manrope','Space Grotesk',sans-serif" style={{ pointerEvents: "none" }}>
          {proxyDisplayLabel(t.id) || t.id}
        </text>
        <text x={cx} y={cy + 12} textAnchor="middle" fontSize="10" fontWeight={800}
          fill={s.state === "green" && badge.startsWith("₹") ? "#000" : c.text}
          fontFamily="'Manrope','Space Grotesk',sans-serif" opacity={0.95} style={{ pointerEvents: "none" }}>
          {badge || `${t.seats}p`}
        </text>
        {cornerPrice && (
          // 🆕 2026-05-20 (Khushi) — ₹ in BOLD WHITE for max contrast on orange.
          <text x={cornerX} y={cornerY} textAnchor="end" fontSize="9" fontWeight={900}
            fill="#000" fontFamily="'Space Grotesk','Manrope',sans-serif" style={{ pointerEvents: "none" }}>
            {cornerPrice}
          </text>
        )}
      </g>
    );
  };

  return (
    <div style={{ padding: "0 12px 120px" }}>
      <style>{`@keyframes hodFlash { 0%,100%{opacity:1} 50%{opacity:.55} } .hod-flash { animation: hodFlash 1.2s ease-in-out infinite; }`}</style>

      {/* 🆕 2026-05-26 v3.10 — FOCUS MODE pill. Off-by-default per-tablet flag
          that scopes Firestore listeners + the floor map to this tablet's
          assigned floor only. Tap to toggle. If the tablet has no floor set
          OR focusModeOn but focusFloorKey===null (fail-safe), we show a small
          gray "SET FLOOR FIRST" hint instead of an active pill so captain is
          never silently hiding rows. */}
      {/* 🙈 2026-06-03 v3.205 (Khushi) — focus-mode control (SHOWING ALL FLOORS ·
          TAP TO FOCUS + the set-floor fallback) HIDDEN for now per her request.
          Flip `false` back to `true` to restore it when she asks. */}
      {false && (tabletFloorLabel ? (
        <button onClick={onToggleFocusMode}
          style={{
            width: "100%", marginTop: 8, padding: "8px 12px", borderRadius: 10,
            background: focusModeOn && focusFloorKey ? "#FBF3D6" : "#fff",
            border: `1.5px solid ${focusModeOn && focusFloorKey ? "#000" : "#6B6B6B"}`,
            color: focusModeOn && focusFloorKey ? "#000" : "#6B6B6B",
            fontSize: 11, fontWeight: 900, letterSpacing: 0.6, cursor: "pointer",
            textAlign: "center",
          }}>
          {focusModeOn && focusFloorKey
            ? `🎯 FOCUS: ${tabletFloorLabel} ONLY · TAP TO SHOW ALL FLOORS`
            : `👁 SHOWING ALL FLOORS · TAP TO FOCUS ON ${tabletFloorLabel} ONLY`}
        </button>
      ) : (
        // 🆕 2026-05-26 v3.10 — tablet has no floor set. Show 3 tap-to-set
        // buttons INLINE so non-technical staff (Khushi, captains) can pick
        // their floor without touching the browser console. Writes through
        // setTabletFloor() → same localStorage key the rest of the app reads,
        // so it persists across reloads. Page reload after click ensures
        // every Firestore listener picks up the new floor.
        <div style={{
          marginTop: 8, padding: "8px 12px", borderRadius: 10,
          background: focusModeOn ? "#FFF0EC" : "#fff",
          border: `1.5px solid ${focusModeOn ? "#FF5733" : "#6B6B6B"}`,
        }}>
          <div style={{
            color: focusModeOn ? "#FF5733" : "#6B6B6B",
            fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textAlign: "center",
            marginBottom: 8,
          }}>
            {focusModeOn
              ? "⚠ FOCUS MODE IS ON BUT TABLET FLOOR NOT SET — SHOWING ALL FLOORS"
              : "🎯 SET THIS TABLET'S FLOOR TO ENABLE FOCUS MODE"}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 6 }}>
            {([
              { key: "ground", label: "GROUND" },
              { key: "first", label: "DINING (FF)" },
              { key: "rooftop", label: "ROOFTOP" },
            ] as { key: TabletFloor; label: string }[]).map((b) => (
              <button key={b.key}
                onClick={() => { setTabletFloor(b.key); location.reload(); }}
                style={{
                  padding: "8px 6px", borderRadius: 8,
                  background: "#FBF3D6", border: "1.5px solid #000",
                  color: "#000", fontSize: 11, fontWeight: 900, letterSpacing: 0.4,
                  cursor: "pointer",
                }}>📍 {b.label}</button>
            ))}
          </div>
        </div>
      ))}


      {/* Floor tabs — Ground/Dining/Rooftop */}
      {/* 🆕 2026-05-26 v3.10 (code-review fix) — when Focus Mode is locked to
          a floor, the OTHER tabs become disabled. Reason: their reservations
          have been filtered upstream by the scoped sub, so tapping them would
          render those floors as "all free" and let captain accidentally start
          a walk-in on a table that's actually occupied. We KEEP the disabled
          tabs visible (gray, no counter) so captain knows what they're
          missing — clearer than hiding them entirely. */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 6, padding: "10px 0" }}>
        {(["dance","dining","rooftop"] as FloorKey[]).map(k => {
          const active = k === activeFloor;
          const label = k === "dance" ? "GROUND" : k === "dining" ? "DINING" : "ROOFTOP";
          const locked = !!(focusModeOn && focusFloorKey && k !== focusFloorKey);
          // Show occupancy counter per tab. Uses the same tableId-only matching
          // as the map itself (via floorStats) so legacy/aggregator rows with
          // stale or missing `floor` aren't undercounted vs the visible state.
          const occ = floorStats[k].occ;
          return (
            <button key={k} onClick={() => { if (!locked) setActiveFloor(k); }}
              disabled={locked}
              title={locked ? "Focus Mode is ON — tap the gold pill above to see all floors" : undefined}
              style={{
                padding: "10px 8px", borderRadius: 10,
                background: locked ? "#F4F4F0" : active ? "#FF90E8" : "#fff",
                color: locked ? "#6B6B6B" : "#000",
                border: "1.5px solid #000",
                fontSize: 13, fontWeight: 900, letterSpacing: 0.6,
                cursor: locked ? "not-allowed" : "pointer",
              }}>{locked ? "🔒 " : ""}{label}{locked ? "" : <> <span style={{ opacity: 0.7, fontWeight: 700 }}>{occ}/{HOD_TABLES[k].tables.length}</span></>}</button>
          );
        })}
      </div>

      {/* Legend — 🆕 2026-06-25 (Khushi) font bumped 10→14px + swatch 12→16px for tablet readability */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 14, fontSize: 14, fontWeight: 800, color: "#6B6B6B", padding: "0 2px 10px", letterSpacing: 0.4 }}>
        <span><span style={{ display: "inline-block", width: 16, height: 16, background: "#fff", border: "2px solid #000", borderRadius: 3, verticalAlign: "middle", marginRight: 6 }} />TABLE AVAILABLE</span>
        <span style={{ color: "#FF5733" }}><span style={{ display: "inline-block", width: 16, height: 16, background: "#FF5733", border: "1.5px solid #FF5733", borderRadius: 3, verticalAlign: "middle", marginRight: 6 }} />TAKE ORDER / BILL</span>
        <span style={{ color: "#000" }}><span style={{ display: "inline-block", width: 16, height: 16, background: "#F59E0B", border: "1.5px solid #F59E0B", borderRadius: 3, verticalAlign: "middle", marginRight: 6 }} />WAITING FOR F&amp;B</span>
        <span style={{ color: "#23A094" }}><span style={{ display: "inline-block", width: 16, height: 16, background: "#23A094", border: "1.5px solid #23A094", borderRadius: 3, verticalAlign: "middle", marginRight: 6 }} />RUNNING TABLE</span>
      </div>

      {/* SVG floor plan */}
      <div style={{ background: "#F4F4F0", borderRadius: 14, border: "2px solid #000", padding: 8 }}>
        {(() => {
          // 🆕 2026-06-25 (Khushi) — when proxy/extra tables exist on this floor,
          // extend the viewBox downward to fit a "PROXY / EXTRA TABLES" band so
          // the synthetic proxy circles never overlap the real room layout.
          const parts = floorData.vb.split(/\s+/).map(Number);
          const vx = parts[0] || 0, vy = parts[1] || 0, vbW = parts[2] || 500, vbH = parts[3] || 430;
          const perRow = Math.max(1, Math.floor((vbW - 40) / 96));
          const proxyRows = proxyTiles.length ? Math.ceil(proxyTiles.length / perRow) : 0;
          const extH = proxyRows ? vbH + 30 + proxyRows * 84 + 12 : vbH;
          const mapVb = proxyRows ? `${vx} ${vy} ${vbW} ${extH}` : floorData.vb;
          return (
            <svg viewBox={mapVb} style={{ width: "100%", height: "auto", display: "block" }}
              xmlns="http://www.w3.org/2000/svg">
              {/* Background (stairs, walls, BAR labels) copied verbatim from the
                  customer site so the captain sees the same room layout the guest
                  sees when booking. Static SVG — no event handlers. */}
              <g dangerouslySetInnerHTML={{ __html: floorData.bg }} />
              {proxyRows > 0 && (
                <g>
                  <line x1={10} y1={vbH + 16} x2={vbW - 10} y2={vbH + 16} stroke="#000" strokeWidth={1} strokeDasharray="4 4" />
                  <text x={14} y={vbH + 36} fontSize="11" fontWeight={900} fill="#000"
                    fontFamily="'Manrope','Space Grotesk',sans-serif">📦 PROXY / EXTRA TABLES</text>
                </g>
              )}
              {renderTables.map(renderTable)}
            </svg>
          );
        })()}
      </div>

      {/* 🛟 Off-map reservations strip — tables that exist in POS but have no
          node on the SVG (FD13/SMK3, Proxy-N walk-ins, typos, legacy imports).
          Without this, taking a phone call for "Karthik on FD13" would leave
          captain wondering where the table went. */}
      {offMapReservations.length > 0 && (
        <div style={{ marginTop: 12, background: "#F4F4F0", border: "2px solid #000", borderRadius: 12, padding: 12, boxShadow: "3px 3px 0 rgba(0,0,0,0.1)" }}>
          <div style={{ fontSize: 12, fontWeight: 900, color: "#000", letterSpacing: 0.8, marginBottom: 10, textTransform: "uppercase", display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ background: "#FF90E8", border: "2px solid #000", borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 900 }}>{offMapReservations.length}</span>
            Tables Not On Map — Tap To Open
          </div>
          {/* 🆕 2026-06-08 (Khushi) — off-map list re-laid as full-width Gumroad
              rows (one table per row, white card + 2px black border + colored
              left edge) instead of cramped wrap-pills, so the captain can read
              and locate each table fast. The 3-color priority logic is unchanged:
                RED    = customer calling, bill requested, OR KOT pending
                ORANGE = KOT printed, kitchen cooking (activated rounds)
                GREEN  = served / assigned / no action needed */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {offMapReservations.map(r => {
              const callOrBill = !!r.customerCallRequest || r.paymentStatus === "bill_requested";
              const preparing = (r.tabRounds || []).some(rd => isLivePreparingRound(rd));
              const activated = (r.tabRounds || []).some(rd => rd.status === "activated");
              let state: "red" | "orange" | "green" = "green";
              if (callOrBill || preparing) state = "red";
              else if (activated) state = "orange";
              const accent = state === "red" ? "#E11900" : state === "orange" ? "#FF5733" : "#23A094";
              const allItems = (r.tabRounds || []).flatMap(rd => rd.items || []);
              const tab = allItems.length ? computeHodBreakdown(allItems).grandTotal : 0;
              let statusLabel = "";
              if (state === "red" && callOrBill) statusLabel = r.paymentStatus === "bill_requested" ? "BILL REQUESTED" : "CALLING";
              else if (state === "red") statusLabel = "KOT PENDING";
              else if (state === "orange") statusLabel = "PREPARING";
              // 🆕 2026-06-08 (Khushi) — row re-laid: customer NAME is the bold
              // primary; a clean "NO TABLE" badge (no ⚠️) sits under it (or the
              // table id when one IS set); the right side is an explicit CTA —
              // "ASSIGN TABLE" when no table yet, else "OPEN". The urgent status
              // chip (CALLING / BILL REQUESTED / KOT PENDING / PREPARING) only
              // shows when there's something to act on (green/idle hides it so it
              // never contradicts the NO TABLE badge). Priority dot + left edge +
              // flash are unchanged.
              const ctaLabel = r.tableId ? "OPEN ›" : "ASSIGN TABLE ›";
              return (
                <button key={r._docId} onClick={() => onSelectReservation(r._docId)}
                  className={state !== "green" ? "hod-flash" : undefined}
                  style={{
                    display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left",
                    background: "#fff", border: "2px solid #000", borderLeft: `6px solid ${accent}`,
                    borderRadius: 8, padding: "10px 12px", color: "#000", cursor: "pointer",
                    boxShadow: "2px 2px 0 rgba(0,0,0,0.1)",
                  }}>
                  <span style={{ width: 11, height: 11, borderRadius: "50%", background: accent, border: "1.5px solid #000", flexShrink: 0 }} />
                  <span style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0, flex: 1 }}>
                    <span style={{ fontSize: 14, fontWeight: 900, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {r.customerName || "Guest"}
                    </span>
                    <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {r.tableId ? (
                        <span style={{ fontSize: 10, fontWeight: 900, color: "#0B6B5E", background: "#D7F2EC", border: "1.5px solid #23A094", borderRadius: 5, padding: "2px 7px", letterSpacing: 0.4, textTransform: "uppercase", whiteSpace: "nowrap" }}>
                          {proxyDisplayLabel(r.tableId || "") || r.tableId}
                        </span>
                      ) : (
                        <span style={{ fontSize: 10, fontWeight: 900, color: "#B91C1C", background: "#FFF1F0", border: "1.5px solid #E11900", borderRadius: 5, padding: "2px 7px", letterSpacing: 0.4, textTransform: "uppercase", whiteSpace: "nowrap" }}>
                          No Table
                        </span>
                      )}
                      {state !== "green" && (
                        <span style={{ fontSize: 9.5, fontWeight: 900, color: "#fff", background: accent, border: "1.5px solid #000", borderRadius: 5, padding: "2px 6px", letterSpacing: 0.4, whiteSpace: "nowrap" }}>
                          {statusLabel}
                        </span>
                      )}
                      {tab > 0 && <span style={{ fontSize: 12, fontWeight: 800, color: "#000" }}>₹{tab}</span>}
                    </span>
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 900, color: "#000", background: "#FF90E8", border: "2px solid #000", borderRadius: 7, padding: "8px 12px", letterSpacing: 0.4, textTransform: "uppercase", whiteSpace: "nowrap", flexShrink: 0, boxShadow: "2px 2px 0 rgba(0,0,0,0.18)" }}>
                    {ctaLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// Nights whose leftover open tables must NOT raise the red "NOT SETTLED"
// banner (owner decision 2026-12-09: 30 Nov ran in manual mode).
const BANNER_IGNORED_NIGHTS = new Set<string>(["2026-11-30"]);

function CaptainDashboard({ captainName }: { captainName: string }) {
  // 🆕 2026-06-25 (Khushi) — LOGOUT from Captain. Clearing the global staff
  // session makes the parent CaptainMode effect detect stillCaptain=false and
  // drop back to the login screen (it also nukes the local hod_captain_* keys).
  const { logout, hasRole: dashHasRole, setActiveMode: dashSetActiveMode } = useStaff();
  // 🆕 2026-07-06 (Khushi) — CAPTAIN ⇄ BAR switch (same staff, no re-login).
  const [, setDashLocation] = useLocation();
  // 🆕 2026-06-08 — default to the OPERATIONAL NIGHT (rolls 7AM IST), NOT the
  // UTC/calendar date. Just after midnight the calendar date is already the next
  // day while the night is still the previous date; defaulting to UTC made the
  // captain miss tables seated after midnight (they file under the operational
  // night, same as the cover/wallet). getOperationalNightStr keeps all three in sync.
  const [date, setDate] = useState(() => getOperationalNightStr());
  // 🆕 2026-07-12 (Khushi) — LIVE REPORTS (Captain Reports) behind a Manager-PIN
  // gate, mirrored from Boss Mode → Sales → 🪩 Captain Reports (same component,
  // so numbers can't drift). Read-only overlay; zero effect on table flows.
  const [captainReportsOpen, setCaptainReportsOpen] = useState(false);
  // 🆕 2026-06-14 v3.294 (Khushi) — PAST-NIGHT GUARD. Viewing past operational
  // nights stays allowed (reports/history), but CREATING tables, ADDING orders,
  // or PRINTING KOT on a past date is blocked — those write live activity to a
  // night that's already closed (a real source of mistaken late entries). String
  // compare is safe: both sides are YYYY-MM-DD (en-CA) from the same 7AM-rollover
  // operational-night helper. Threaded down to FloorPlanView → TableCard and the
  // walk-in / add-order modals; KOT + add-order buttons grey out, handlers hard-block.
  const isPastDate = date < getOperationalNightStr();
  // 🆕 2026-06-25 (Khushi) — limit the date picker to a ±3-day window around
  // tonight's operational night; every other future/past date is greyed out
  // (native min/max) + clamped on change (typed entry can bypass min/max).
  // Computed EACH render (NOT a mount-time useMemo) so the window shifts with
  // the 7AM-IST operational-night rollover on an always-on venue tablet — the
  // live reservation feed re-renders the dashboard continuously, keeping it fresh.
  const dateBounds = (() => {
    const base = getOperationalNightStr(); // YYYY-MM-DD
    const [y, m, d] = base.split("-").map(Number);
    const pad = (n: number) => String(n).padStart(2, "0");
    const mk = (off: number) => {
      const dt = new Date(y, m - 1, d + off);
      return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
    };
    return { min: mk(-3), max: mk(3) };
  })();
  // 🆕 2026-05-20 (Khushi) — floor filter retired; the new FloorPlanView has
  // 3 floor tabs of its own. Kept as "" so existing filter logic below is a no-op.
  const floor = "";
  const [reservations, setReservations] = useState<HodTableReservation[]>([]);
  const [showWalkIn, setShowWalkIn] = useState(false);
  // 🆕 2026-05-20 (Khushi) — when captain taps a FREE table on the floor plan,
  // we open the walk-in modal with the tableId pre-selected. State drives the
  // `prefillTable` prop on <WalkInModal/>.
  const [walkInPrefill, setWalkInPrefill] = useState<string | undefined>(undefined);
  const [allTableIds, setAllTableIds] = useState<string[]>([]);
  const [allReservations, setAllReservations] = useState<HodTableReservation[]>([]);
  // 🆕 2026-07-22 (owner: FD6 lunchtime settle) — LEFTOVER-TABLE WATCH. The live
  // feed is keyed on tonight's operational night, so a table left unsettled from
  // the PREVIOUS night is INVISIBLE on tonight's dashboard — it sat open ~12h
  // until someone stumbled on it. This one-shot fetch (refreshed every 5 min)
  // pulls the previous night's docs and surfaces every table that actually
  // transacted (≥1 round) but was never settled/released/voided/cancelled and
  // not moved to BILL DUE. DISPLAY-ONLY: a red banner + tap → jump the date
  // picker to that night. No writes, no report/billing changes.
  // 🆕 2026-07-22 v2 (owner: "no leakage at all") — upgraded from prev-night-only
  // to ALL past nights via fetchStaleUnsettledTables (single date<tonight range
  // query — released tables are deleted from the live collection, so leftovers
  // are the only docs that can match). Banner lists every stale night.
  const [leftoverTables, setLeftoverTables] = useState<HodTableReservation[]>([]);
  const leftoverTonight = getOperationalNightStr();
  useEffect(() => {
    let alive = true;
    const check = async () => {
      try {
        const prev = await fetchStaleUnsettledTables(leftoverTonight);
        if (!alive) return;
        const stale = prev.filter((r) => {
          const rr = r as HodTableReservation & { isGroupHold?: boolean; movedToBillDue?: boolean; status?: string; voided?: boolean };
          if (!String(r.tableId || "").trim()) return false;          // orphan rows — unactionable here
          // 🆕 2026-12-09 (owner) — 30 Nov 2026 ran in MANUAL mode (Google
          // suspension); its open tables are not real leftovers. Banner only —
          // the records themselves are untouched.
          if (BANNER_IGNORED_NIGHTS.has(String(r.date || ""))) return false;
          if (rr.isGroupHold) return false;                            // corporate hold docs — master carries the bill
          const st = (rr.status || "").toLowerCase();
          const ps = (r.paymentStatus || "").toLowerCase();
          if (st === "cancelled" || st === "voided" || st === "released" || ps === "cancelled" || ps === "voided" || rr.voided) return false;
          if (ps === "paid") return false;                             // settled
          if (rr.movedToBillDue) return false;                         // moved to staff/owner tab — handled there
          return (r.tabRounds || []).length > 0;                       // only tables that actually ordered
        });
        setLeftoverTables(stale);
      } catch { if (alive) setLeftoverTables([]); /* display-only — clear rather than show a stale banner */ }
    };
    void check();
    const iv = setInterval(check, 5 * 60 * 1000);
    return () => { alive = false; clearInterval(iv); };
  }, [leftoverTonight]);
  // 🆕 2026-05-26 v3.10 (Khushi — Fix #1 Listener Scoping).
  // FOCUS MODE = "this tablet shows ONLY its assigned floor's reservations".
  // Default OFF (zero behavior change) so the deployed code is dormant until
  // a manager flips it ON via the toggle pill above the floor tabs. State is
  // persisted in localStorage per-tablet (key: hod_captain_focus_mode) so a
  // tablet restart preserves the choice.
  //
  // 🛟 FALLBACK: if the tablet's floor isn't set (getTabletFloor()===null),
  // focus mode silently falls back to "show all" — we never accidentally hide
  // all reservations from a tablet whose floor wasn't configured yet.
  // 🆕 2026-05-26 v3.38 (Khushi: "FIX MY READ ISSUES NOW, GOING IN MILLIONS")
  // — flipped default from "off" → "on" for any tablet that has a
  // tablet_floor configured. v3.10 shipped Focus Mode as opt-in; with 930K
  // reads/hr observed at ~9pm we can't wait for captains to tap the pill
  // one by one. Now: explicit "on" or "off" in localStorage wins (so a
  // captain who DID toggle it keeps their choice). UNSET → default ON when
  // tablet floor is configured; OFF when not (fail-safe so an unconfigured
  // tablet never accidentally hides all reservations).
  const [focusMode, setFocusMode] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem("hod_captain_focus_mode");
      if (v === "on") return true;
      if (v === "off") return false;
      return !!getTabletFloor();
    } catch { return false; }
  });
  const tabletFloor = getTabletFloor();
  // 🚫 2026-06-06 (Khushi) — FOCUS MODE DISABLED. It was locking/blurring the
  // first-floor + Dining tables until a refresh. Forcing focusFloorKey to null
  // neutralises ALL focus-mode behaviour (the table lock at the floor map, the
  // auto-floor-snap, and the initial-floor pick) in one place while leaving the
  // toggle/state plumbing intact so it can be reintroduced cleanly later.
  const focusFloorKey: FloorKey | null = null;
  // (was: (focusMode && tabletFloor) ? TABLET_FLOOR_TO_FLOORKEY[tabletFloor] : null)
  void tabletFloor;
  // 🆕 2026-05-26 v3.10 (Khushi req) — Manager PIN gate on turning Focus OFF.
  // Reason: without it, a captain who finds focus mode "annoying" can quietly
  // toggle it off all night and we lose the perf win without anyone knowing.
  // Turning Focus ON is free (no PIN) — that's the safe direction.
  // 🛟 FALLBACK: PIN prompt failure (cancel / wrong PIN) → state stays ON,
  // captain sees the standard "❌ Wrong Manager PIN." alert, can retry.
  const toggleFocusMode = useCallback(async () => {
    if (focusMode) {
      const ok = await requireManagerPin("Turning OFF Focus Mode lets this tablet load all 3 floors again. This can slow the tablet on busy nights (1000+ bookings).");
      if (!ok) return;
    }
    setFocusMode((prev) => {
      const next = !prev;
      try { localStorage.setItem("hod_captain_focus_mode", next ? "on" : "off"); } catch {}
      return next;
    });
  }, [focusMode]);
  const [alertBadge, setAlertBadge] = useState({ text: "● LIVE", color: "#000", bg: "#FBF3D6" });
  const [pendingFilter, setPendingFilter] = useState<"" | "pending" | "bill" | "calling" | "ready">("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  // 🆕 2026-06-23 — multi-slot table picker: when captain taps an ASSIGNED table
  // that has >1 non-cancelled bookings for different time slots, we show a list
  // of all slots first instead of auto-opening the "winner" reservation.
  const [tableSlotPick, setTableSlotPick] = useState<{ tableId: string; slots: HodTableReservation[] } | null>(null);
  // 🆕 2026-06-12 v3.270 (Khushi) — after CREATE TABLE we want to open the new
  // table's detail/ADD-ORDER view straight away. The just-written reservation may
  // not be in the live `reservations` feed for a render or two (latency), so we
  // stash its docId here and an effect below opens it the moment it arrives.
  const [pendingOpenDocId, setPendingOpenDocId] = useState<string | null>(null);
  // Fixed wall-clock deadline set ONCE when a create requests an auto-open, so the
  // 6s give-up window can't be extended indefinitely by a busy feed re-running the
  // effect (which would risk a stale "surprise" open much later).
  const pendingOpenDeadlineRef = useRef<number>(0);
  // 🔴 2026-05-20 (Khushi) — track customerCallRequest in prev snapshot so we
  // fire a LOUD alert + badge flash + red border on the list row + dashboard
  // tile + auto-jump to that table. Without this, the red banner only shows
  // INSIDE the opened card — captain never sees it from the dashboard view.
  const prevSnapshot = useRef<Record<string, { rounds: number; status: string; calling: boolean }>>({});
  // 🆕 2026-07-01 (Khushi) — tables this tablet has already tried to stamp a
  // billRequestedAt on, so we attempt the fail-open write once per table (not on
  // every snapshot). Guarded ALSO by !r.billRequestedAt so no double-stamp.
  const billStampedRef = useRef<Set<string>>(new Set());
  const playAlert = useAudioAlert();
  const pendingCountRef = useRef(0);
  const billCountRef = useRef(0);
  const callingCountRef = useRef(0);
  const beepIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // 🆕 2026-06-25 (Khushi) — ROLE-BASED SETTLEMENT (authorized side). Admins &
  // managers always qualify; a plain captain qualifies only with the per-staff
  // canSettle permission set in Boss → Staff. Only authorized captains see the
  // SETTLE BILL tab + the live "Settle Bill" button on a table card.
  const { currentStaff, hasRole } = useStaff();
  const canSettle = hasRole("admin", "manager") || !!currentStaff?.canSettle;
  // 🆕 2026-07-02 (Khushi) — WALLET-SCAN-ONLY settle tier: this captain may open
  // Settle Bill and redeem customer wallets (scanner) but sees NO cash/card/UPI/
  // split/aggregator/bill-due/comp/discount controls; any remaining balance goes
  // to NOTIFY SUPERVISOR. Full-settle captains include this implicitly.
  const canWalletScan = canSettle || !!currentStaff?.canWalletScan;
  const [settleTabOpen, setSettleTabOpen] = useState(false);
  // Waiting list rides the EXISTING all-floors reservation feed (zero new
  // listeners): any table a normal captain flagged via "NOTIFY SUPERVISOR".
  // Drops once the bill is settled (flag cleared) or the doc is released.
  const settleRequests = useMemo(() => {
    return (allReservations || [])
      .filter((x) => x.settleRequested && !(x.paymentStatus === "paid" && (!!x.paymentMode || !!x.paidAt)))
      .map((x) => {
        const items = (x.tabRounds || []).flatMap((rd) => rd.items || []);
        const amount = items.length ? computeHodBreakdown(items).grandTotal : 0;
        return { r: x, amount };
      })
      .sort((a, b) => (a.r.settleRequestedAt || "").localeCompare(b.r.settleRequestedAt || ""));
  }, [allReservations]);
  // BEEP on a NEW request (count rose), only for authorized captains. The
  // baseline is primed on the FIRST loaded snapshot (allReservations non-empty)
  // so a pre-existing backlog at login / date-switch / hydration NEVER beeps —
  // only genuinely new requests raised while the captain is watching.
  const prevSettleCountRef = useRef(0);
  const settleBaselineSetRef = useRef(false);
  useEffect(() => {
    const n = settleRequests.length;
    if (!settleBaselineSetRef.current) {
      if ((allReservations || []).length > 0) {
        settleBaselineSetRef.current = true;
        prevSettleCountRef.current = n;
      }
      return;
    }
    if (canSettle && n > prevSettleCountRef.current) {
      try { playAlert(true); } catch {}
    }
    prevSettleCountRef.current = n;
  }, [settleRequests.length, canSettle, playAlert, allReservations]);
  // 🔔 2026-05-20 (Khushi bug) — Calling tile must also count active waiterCalls
  // (header "Call Waiter" button), not just tableReservations.customerCallRequest.
  // The mirror to customerCallRequest can fail silently (prod rules / no
  // linkedTableRef), but the waiterCalls write always succeeds and drives the
  // red banner. Subscribing here gives the tile a second source of truth that
  // matches what the captain SEES (banner on → count ≥ 1; ACK → count drops).
  const [activeWaiterCallsList, setActiveWaiterCallsList] = useState<Array<{ id: string; tableId: string | null; floorLabel: string | null; customerName: string; coverRef: string }>>([]);
  useEffect(() => {
    const unsub = subscribeActiveWaiterCalls((calls) => {
      // Only pending = unacknowledged. Acknowledged tails (≤90s) still appear
      // in the banner but should NOT keep the tile lit — captain has handled it.
      const pending = calls.filter((c) => c.status === "pending").map((c) => ({
        id: c.id, tableId: c.tableId ?? null, floorLabel: c.floorLabel ?? null, customerName: c.customerName, coverRef: c.coverRef,
      }));
      setActiveWaiterCallsList(pending);
    });
    return () => unsub();
  }, []);
  const activeWaiterCalls = activeWaiterCallsList.length;

  // 🍳 2026-05-21 (Khushi) — Dashboard-level KDS-ready subscription. Single
  // Firestore listener powers: (a) pulsing green TILES on the floor map, and
  // (b) the global "🍽 FOOD READY" strip below the KPIs. TableCard keeps its
  // own per-reservation subscription for the in-card banner — small dupe, but
  // both work in isolation if either fails (fail-open).
  const [readyKDSAllDash, setReadyKDSAllDash] = useState<HodKDSItem[]>([]);
  useEffect(() => {
    const unsub = subscribeToReadyKDSItems(setReadyKDSAllDash);
    return () => unsub();
  }, []);
  const readyKDSResIds = useMemo(
    () => new Set(readyKDSAllDash.map((it) => it.reservationId).filter(Boolean)),
    [readyKDSAllDash]
  );
  // Group ready items by reservationId so the strip renders one row per table
  // with stacked item names. coverDocId-only items (bar walk-in) get bucketed
  // under their coverDocId so the bar's runner can see them too.
  const readyGroups = useMemo(() => {
    const m = new Map<string, { key: string; tableLabel: string; floorLabel: string; customerName: string; items: HodKDSItem[]; resId: string }>();
    readyKDSAllDash.forEach((it) => {
      const key = it.reservationId || `cover:${it.coverDocId}`;
      const g = m.get(key);
      if (g) { g.items.push(it); }
      else m.set(key, {
        key, tableLabel: it.tableLabel || it.reservationId || "—",
        floorLabel: it.floorLabel || "",
        customerName: it.customerName || "",
        items: [it], resId: it.reservationId || "",
      });
    });
    return Array.from(m.values());
  }, [readyKDSAllDash]);

  // 🆕 2026-05-21 (Khushi cost-burn fix) — REMOVED the May-16 diagnostic call
  // that fetched the ENTIRE `tableReservations` collection on every dashboard
  // mount + every date change. With 1,000+ docs × 3-4 tablets × dozens of
  // navigations per night this was burning ~4M Firestore reads/day and was the
  // root cause of the ₹1,886 May bill. The real listener below is already
  // date-filtered via `subscribeToHodReservations(date, ...)` so we lose
  // nothing by deleting the diag. The helper function `diagnoseTableReservationDates`
  // is kept in firestore-hod.ts as a manual debug tool (call it from devtools
  // if a date-mismatch bug reappears).

  useEffect(() => {
    // 🆕 2026-05-26 v3.10 — when Focus Mode is ON, use the scoped subscriber
    // so this tablet only ingests its own floor's reservations. Off-map IDs
    // still pass through (fail-open). When OFF (default), behaves identically
    // to today — zero risk to existing tablets that haven't opted in.
    const cb = (all: HodTableReservation[]) => {
      setAllTableIds(all.map(r => r.tableId));
      setAllReservations(all);

      all.forEach((r) => {
        const prev = prevSnapshot.current[r._docId];
        const curr = { rounds: (r.tabRounds || []).length, status: r.paymentStatus || "", calling: !!r.customerCallRequest };
        if (prev) {
          if (curr.rounds > prev.rounds) {
            playAlert(false);
            setAlertBadge({ text: `🛎 NEW ORDER — ${r.tableId}`, color: "#fff", bg: "#000" });
            setTimeout(() => setAlertBadge({ text: "● LIVE", color: "#000", bg: "#FBF3D6" }), 5000);
          }
          if (curr.status === "bill_requested" && prev.status !== "bill_requested") {
            // 🆕 2026-05-27 v3.69 (Khushi LIVE-NIGHT) — orphan rows (no
            // tableId) are unactionable here — captain can't open ADD ORDER
            // / PRINT BILL / RELEASE without a table, so the chime + flashing
            // red row just gives him a sound he can't silence. Skip the
            // alert for tableless rows; door girl assigns table first via
            // the floor map, then the next snapshot fires the chime as today.
            if (String(r.tableId || "").trim()) {
              playAlert(true);
              setAlertBadge({ text: `🧾 BILL REQUESTED — ${r.tableId}`, color: "#fff", bg: "#FF5733" });
              setTimeout(() => setAlertBadge({ text: "● LIVE", color: "#000", bg: "#FBF3D6" }), 5000);
            }
          }
          // 🔴 2026-05-20 (Khushi) — LOUD alert + 8-sec red top-bar flash when
          // a customer-at-table self-orders and pings captain. Fires only on
          // transition (no-call → call) so it doesn't re-beep on every snapshot.
          if (curr.calling && !prev.calling) {
            playAlert(true);
            setAlertBadge({ text: `🔔 CUSTOMER CALLING — ${r.tableId} · ${r.customerName || "Guest"}`, color: "#fff", bg: "#FF5733" });
            setTimeout(() => setAlertBadge({ text: "● LIVE", color: "#000", bg: "#FBF3D6" }), 8000);
          }
        }
        // 🆕 2026-07-01 (Khushi) — SETTLE SPEED: record the moment a bill is first
        // requested (customer site flips paymentStatus→"bill_requested" but writes
        // no timestamp). Stamp once per table (ref-guarded) and only if the doc
        // doesn't already carry one — the Agents report later diffs paidAt −
        // billRequestedAt for a per-captain average. Independent of `prev` so a
        // freshly-loaded tablet still stamps a table that was already requested.
        if (
          r.paymentStatus === "bill_requested" &&
          String(r.tableId || "").trim() &&
          !(r as { billRequestedAt?: string }).billRequestedAt &&
          !billStampedRef.current.has(r._docId)
        ) {
          billStampedRef.current.add(r._docId);
          void stampBillRequestedAt(r._docId);
        }
        prevSnapshot.current[r._docId] = curr;
      });

      pendingCountRef.current = all.reduce((s, r) => s + (r.tabRounds || []).filter((rd) => isLivePreparingRound(rd)).length, 0);
      // 🆕 v3.69 — exclude orphan rows (no tableId). They drive an unsilenceable
      // 12s chime via the interval below and the captain has no way to clear
      // them (modal ADD ORDER / PRINT BILL / RELEASE all need a table).
      billCountRef.current = all.filter((r) => r.paymentStatus === "bill_requested" && String(r.tableId || "").trim()).length;
      callingCountRef.current = all.filter((r) => !!r.customerCallRequest).length;

      const filtered = floor ? all.filter((r) => r.floor === floor) : all;
      setReservations(filtered);
    };
    const unsub = focusFloorKey
      ? subscribeToHodReservationsScoped(date, [focusFloorKey], cb)
      : subscribeToHodReservations(date, cb);
    return () => { unsub(); prevSnapshot.current = {}; };
  }, [date, floor, playAlert, focusFloorKey]);

  // 🆕 2026-06-12 v3.270 (Khushi) — open the freshly-created table the instant it
  // appears in the live feed, so CREATE TABLE lands the captain straight on the
  // table's detail / ADD ORDER view (no search-and-tap). A 6s safety timeout
  // clears the pending state if the row never arrives (e.g. Focus Mode is pinned
  // to a different floor than the new table) so we never get stuck.
  useEffect(() => {
    if (!pendingOpenDocId) return;
    if (reservations.some((r) => r._docId === pendingOpenDocId)) {
      setSelectedDocId(pendingOpenDocId);
      setPendingOpenDocId(null);
      return;
    }
    // Deadline is fixed at create time — re-running on each feed update just
    // recomputes the REMAINING time against it, never resets the window.
    const remaining = pendingOpenDeadlineRef.current - Date.now();
    if (remaining <= 0) { setPendingOpenDocId(null); return; }
    const t = setTimeout(() => setPendingOpenDocId(null), remaining);
    return () => clearTimeout(t);
  }, [pendingOpenDocId, reservations]);

  useEffect(() => {
    if (beepIntervalRef.current) clearInterval(beepIntervalRef.current);
    beepIntervalRef.current = setInterval(() => {
      // 🔴 2026-05-20 (Khushi) — customer-calling outranks bill_due AND pending.
      // Captain must walk to that table NOW.
      if (callingCountRef.current > 0) playAlert(true);
      else if (billCountRef.current > 0) playAlert(true);
      else if (pendingCountRef.current > 0) playAlert(false);
    }, 12000);
    return () => { if (beepIntervalRef.current) clearInterval(beepIntervalRef.current); };
  }, [playAlert]);

  // 🆕 2026-05-28 v3.138 — TABLE-QR walk-in call requests (see firestore-hod.ts).
  // Pending list (scoped to tonight, status==pending). Chime on NEW row arrival
  // via prev-id-set diff — same pattern as the customerCallRequest detector
  // above but for the standalone tableCallRequests collection. Banner UI is
  // rendered as a fixed-position overlay below — zero impact on floor plan.
  // 🛟 FAIL-OPEN: subscribe → [] on error; chime guarded by try/catch.
  const [tableCallRequests, setTableCallRequests] = useState<HodTableCallRequest[]>([]);
  // 🆕 v3.139 (Khushi 28-May) — TABLE QR moved from floating banner to a
  // dedicated TAB above the floor selector. Tab pulses red when pending > 0.
  // Click → fullscreen modal with the same row + ACKNOWLEDGE UI we already had.
  const [showTableQrModal, setShowTableQrModal] = useState(false);
  // 🆕 2026-06-07 (Khushi) — LIVE REPORTS modal toggle (Captain parity).
  // LIVE REPORTS moved to Boss Mode → Sales → Captain Reports (2026-06-30).
  // 🆕 2026-06-12 v3.266 (Khushi) — TABLE TRANSACTIONS panel (mirror of Bar
  // Mode's RECENT TRANSACTIONS, but for tables). Collapsible; reuses the
  // already-subscribed allReservations feed → ZERO extra Firestore reads.
  const [txOpen, setTxOpen] = useState(false);
  const [txFull, setTxFull] = useState(false);
  const [txExpanded, setTxExpanded] = useState<Record<string, boolean>>({});
  // 🆕 2026-07-15 — 🖨 PRINT SETTLED BILL busy latch (per row docId).
  const [txPrintBusy, setTxPrintBusy] = useState("");
  // 🛠 2026-07-06 (Khushi) — FIX PAYMENT MODE tool (relabel a settled bill's
  // cash/UPI/card, manager OTP/PIN gated; amount never changes).
  const [fixPayOpen, setFixPayOpen] = useState(false);
  // 🆕 2026-06-27 (Khushi) — RELEASED tables must STILL show in TABLE
  // TRANSACTIONS (they were vanishing the instant a captain tapped Release,
  // because releaseTable archives to `tableHistory` and DELETES the live doc).
  // A released table is settled+closed → it belongs in the CLEARED tab. We read
  // the released archive ONLY while the panel is OPEN (gated, like Bar Mode's
  // covers feed) so an idle tablet pays ZERO extra Firestore reads. Fail-open.
  const [txHistory, setTxHistory] = useState<HodTableReservation[]>([]);
  // 🆕 2026-07-03 (Khushi) — WEEK PICKER for TABLE TRANSACTIONS. txNight = ""
  // means TONIGHT (live feed, zero extra reads — unchanged default). Picking a
  // past night does ONE one-shot fetch of that night's still-live reservations
  // + swaps the history listener to that night. Reads happen ONLY on an
  // explicit tap while the panel is open. Fail-open everywhere.
  const [txNight, setTxNight] = useState("");
  const txEffNight = txNight || date;
  const txPastMode = txEffNight !== date;
  const txNightOptions = (() => {
    // Last 7 operational nights (tonight first). `date` is YYYY-MM-DD.
    const out: string[] = [];
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) return [date];
    const base = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    for (let i = 0; i < 7; i++) {
      const d = new Date(base - i * 86400000);
      out.push(d.toISOString().slice(0, 10));
    }
    return out;
  })();
  const _txNightLabel = (n: string) => {
    if (n === date) return "TONIGHT";
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(n);
    if (!m) return n;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });
  };
  const [txPastRes, setTxPastRes] = useState<HodTableReservation[]>([]);
  useEffect(() => {
    if (!txOpen) { setTxHistory([]); return; }
    const unsub = subscribeToTableHistory(txEffNight, (h) => setTxHistory(h || []));
    return () => { unsub(); };
  }, [txOpen, txEffNight]);
  useEffect(() => {
    // One-shot pull of a PAST night's never-released reservations (still in the
    // live collection under the old date). Tonight uses the live feed instead.
    if (!txOpen || !txPastMode) { setTxPastRes([]); return; }
    setTxPastRes([]); // clear immediately so switching nights never flashes stale rows
    let dead = false;
    fetchTableReservationsForNight(txEffNight).then((rows) => { if (!dead) setTxPastRes(rows || []); });
    return () => { dead = true; };
  }, [txOpen, txPastMode, txEffNight]);
  // 🆕 2026-06-12 v3.268 (Khushi) — OPEN / CLEARED tables filter for the panel.
  const [txFilter, setTxFilter] = useState<"all" | "open" | "cleared" | "voided" | "items_voided" | "aggregator" | "complimentary">("all");
  // 🆕 2026-07-16 (owner) — search box for the TABLE TRANSACTIONS panel: pull a
  // table by bill number, table, guest name, phone or booking ref. Display-only.
  const [txSearch, setTxSearch] = useState("");

  // 🆕 2026-07-01 (Khushi) — CAPTAIN BILL DUE panel. Staff friends & family tabs
  // (opened via the captain settle "BILL DUE (STAFF F&F)" option — identified by
  // a non-empty staffEmployeeId) are now HIDDEN from the bar/cashier NC list and
  // settled HERE instead. The open-NC feed is read ONLY while the panel is open
  // so an idle tablet pays ZERO extra Firestore reads (fail-open). These tabs are
  // cross-day (NOT night-scoped) — they carry until settled.
  const [capBillOpen, setCapBillOpen] = useState(false);
  const [capNcRows, setCapNcRows] = useState<BillDueDoc[]>([]);
  useEffect(() => {
    if (!capBillOpen) { setCapNcRows([]); return; }
    const unsub = subscribeOpenNc((rows) => setCapNcRows(rows || []));
    return () => { unsub(); };
  }, [capBillOpen]);
  const [capExpanded, setCapExpanded] = useState<Record<string, boolean>>({});
  const captainBillDue = capNcRows
    .filter((r) => r.kind === "billdue" && r.status === "open" && !!r.staffEmployeeId && (r.balanceDue ?? r.amountDue ?? 0) > 0.5)
    .sort((a, b) => (b.lastRoundNight || "").localeCompare(a.lastRoundNight || ""));
  const capBillDueTotal = captainBillDue.reduce((s, r) => s + (r.balanceDue ?? r.amountDue ?? 0), 0);
  // Settle-modal state: the tab being settled + typed amount + chosen method.
  const [capPayTarget, setCapPayTarget] = useState<BillDueDoc | null>(null);
  const [capPayAmt, setCapPayAmt] = useState<string>("");
  const [capPayMethod, setCapPayMethod] = useState<NcPaymentMethod | null>(null);
  const [capPayBusy, setCapPayBusy] = useState(false);
  const openCapPay = (r: BillDueDoc) => {
    setCapPayTarget(r);
    setCapPayAmt(String(Math.round(r.balanceDue ?? r.amountDue ?? 0)));
    setCapPayMethod(null);
  };
  // 🆕 2026-07-01 — settle a captain staff BILL DUE tab. Manager-OTP/PIN gated
  // (mirrors the bar NC settle). SALARY = "settle later, end of month, via salary
  // deduction". A partial amount carries a balance; a full amount auto-clears the
  // tab (handled inside addBillDuePayment). Fail-open on every path.
  const settleCapBillDue = async (r: BillDueDoc, amountInput: number, method: NcPaymentMethod) => {
    if (!r.id || capPayBusy) return;
    const bal = r.balanceDue ?? r.amountDue ?? 0;
    const amt = Math.max(0, Math.min(amountInput, bal));
    if (amt <= 0) { await centeredAlert("ENTER AMOUNT", "Type how much is being settled.", "error", true); return; }
    const later = method === "salary";
    const ok = await requireManagerApproval(
      `CAPTAIN BILL DUE — ${later ? "settle LATER via SALARY (end of month)" : `collect ₹${amt.toLocaleString("en-IN")} (${method.toUpperCase()})`} for ${r.customerName || "staff"} · balance ₹${bal.toLocaleString("en-IN")}`,
      { by: captainName, tableId: `nc-${r.id}`, amount: Math.round(amt) },
    );
    if (!ok) return;
    setCapPayBusy(true);
    try {
      const res = await addBillDuePayment(r.id, amt, method, captainName);
      if (!res.ok) { await centeredAlert("FAILED", "Could not record settlement. Try again.", "error", true); }
      else {
        setCapPayTarget(null);
        const left = res.balanceDue ?? 0;
        await centeredAlert(
          left <= 0.5 ? "✅ TAB SETTLED" : "✅ PAYMENT TAKEN",
          left <= 0.5
            ? `${r.customerName || "Staff"} fully settled (${method.toUpperCase()}).`
            : `Recorded ₹${(res.applied ?? amt).toLocaleString("en-IN")} (${method.toUpperCase()}). Balance ₹${left.toLocaleString("en-IN")} carries.`,
          "success", true,
        );
      }
    } catch (e: any) {
      await centeredAlert("FAILED", e?.message || "Could not record settlement.", "error", true);
    }
    setCapPayBusy(false);
  };
  const prevTableCallIdsRef = useRef<Set<string>>(new Set());
  // 🔴 Architect-fix: separate "hydrated" flag from "prev set size". If the
  // initial snapshot is empty (no pending calls at mount), the OLD `size>0`
  // gate would silently swallow the FIRST real incoming request — captain
  // never chimes for it. Use an explicit hydrated flag so the first new row
  // after the initial snapshot ALWAYS chimes, regardless of prior size.
  const hasHydratedTableCallsRef = useRef(false);
  useEffect(() => {
    const unsub = subscribeTableCallRequests((rows) => {
      const nextIds = new Set(rows.map((r) => r.id));
      const fresh = rows.filter((r) => !prevTableCallIdsRef.current.has(r.id));
      if (hasHydratedTableCallsRef.current && fresh.length > 0) {
        try { playAlert(true); } catch {}
        const f = fresh[0];
        const label = f.type === "place_order" ? `📋 NEW ORDER · ${f.tableId}` : `🛎 CALL WAITER · ${f.tableId}`;
        if(f.dining && f.id.startsWith('dine_')){
          const current = `${label} · ${f.customerName}`;
          void alertName(f.id).then(name=>setAlertBadge(prev=>prev?.text===current?{...prev,text:`${label} · ${name}`}:prev)).catch(()=>{});
        }
        setAlertBadge({ text: `${label} · ${f.customerName || "Guest"}`, color: "#fff", bg: "#FF5733" });
        setTimeout(() => setAlertBadge({ text: "● LIVE", color: "#000", bg: "#FBF3D6" }), 8000);
      }
      hasHydratedTableCallsRef.current = true;
      prevTableCallIdsRef.current = nextIds;
      // Sort: place_order first, then oldest-first so captain works the queue FIFO.
      const sorted = [...rows].sort((a, b) => {
        if (a.type !== b.type) return a.type === "place_order" ? -1 : 1;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });
      setTableCallRequests(sorted);
    });
    return () => { unsub(); prevTableCallIdsRef.current = new Set(); hasHydratedTableCallsRef.current = false; };
  }, [playAlert]);

  const pending = reservations.reduce((s, r) => s + (r.tabRounds || []).filter((rd) => isLivePreparingRound(rd)).length, 0);
  // 🆕 v3.74 — KEEP all bill_requested rows in the KPI counter (including
  // those without a tableId — e.g. HODTAB customer just hit "GET BILL" but
  // door hasn't assigned a physical table yet). Khushi 7:33am: v3.69's
  // tableId filter was suppressing the count too aggressively → captain saw
  // "Bill Due 0" while the customer's wallet-funded bill_requested write
  // was waiting in Firestore. Captain still needs to SEE the number so he
  // knows to walk over (or call door girl to assign the table). The chime
  // + row pulse gates above stay filtered (no unsilenceable beep for
  // tableless rows) — visual only on the KPI tile.
  const billDue = reservations.filter((r) => r.paymentStatus === "bill_requested").length;
  // 🔔 Combine both signals so the tile matches the banner. customerCallRequest
  // = "AT MY TABLE" pings (linked tables only). activeWaiterCalls = header
  // Call Waiter button (every cover). Sum is an UPPER BOUND — a single header
  // tap can write BOTH (mirror + waiterCalls.add), so one real-world call may
  // show as 2 on the tile. Acceptable: still tells captain "walk over now".
  // Clearing: banner ACK drops the waiterCalls contribution; ✓ ON IT on the
  // table card drops customerCallRequest. Tile hits 0 only when BOTH are clear.
  const calling = reservations.filter((r) => !!r.customerCallRequest).length + activeWaiterCalls;

  // 🔔 2026-05-20 (Khushi) — Calling filter must match what's drawn the tile.
  // The tile counts customerCallRequest tables + pending waiterCalls. So the
  // filtered list must also include reservations whose tableId matches an
  // active waiterCall (case-insensitive, since hodclub.in may write "fd10"
  // while POS stores "FD10"). Unmatched waiterCalls (e.g. bar walk-in with no
  // table, or a typo) get surfaced in a separate "orphan calls" strip above
  // the list — handled below in render via `orphanWaiterCalls`.
  const waiterCallTableIds = useMemo(
    () => new Set(activeWaiterCallsList.map((c) => (c.tableId || "").toLowerCase()).filter(Boolean)),
    [activeWaiterCallsList]
  );
  const displayedReservations = useMemo(() => {
    let list = reservations;
    if (pendingFilter === "pending") list = list.filter(r => (r.tabRounds || []).some(rd => isLivePreparingRound(rd)));
    else if (pendingFilter === "bill") list = list.filter(r => r.paymentStatus === "bill_requested");
    else if (pendingFilter === "calling") {
      list = list.filter(r => !!r.customerCallRequest || waiterCallTableIds.has((r.tableId || "").toLowerCase()));
    }
    else if (pendingFilter === "ready") list = list.filter(r => readyKDSResIds.has(r._docId));
    // 🔴 2026-05-20 (Khushi) — always sort customer-calling tables to the TOP
    // of the list regardless of filter, so a ping is impossible to miss even
    // if dozens of tables are open. Stable sort preserves prior order otherwise.
    list = [...list].sort((a, b) => Number(!!b.customerCallRequest) - Number(!!a.customerCallRequest));
    // 2026-05-13 — Khushi spec: customer search across name/phone/table/ref.
    // Case-insensitive substring match on any of the four fields so a
    // captain can find a guest by typing 4 digits of their phone, the
    // table id ("D5"), or the booking ref ("TBL-HIBH9").
    const q = customerSearch.trim().toLowerCase();
    if (q) {
      list = list.filter(r => {
        const hay = [r.customerName, r.phone, r.tableId, r.bookingRef]
          .filter(Boolean).join(" ").toLowerCase();
        return hay.includes(q);
      });
    }
    return list;
  }, [reservations, pendingFilter, customerSearch, waiterCallTableIds, readyKDSResIds]);

  // 🆕 2026-06-25 (Khushi) — SEARCH RESULTS dropdown. Typing a guest name (or
  // phone / table / ref) surfaces matching bookings ACROSS ALL FLOORS as a
  // tappable list — each row shows the guest, table + floor, ref, and arrival
  // time/date. Tapping a row opens that exact booking's detail (works whether
  // it sits on Ground/Dance, Dining, or Rooftop). Rides the already-subscribed
  // `reservations` feed — ZERO extra Firestore reads. Cancelled rows excluded.
  const searchMatches = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return [] as HodTableReservation[];
    return reservations
      .filter((r) => (r as any).status !== "cancelled")
      .filter((r) =>
        [r.customerName, r.phone, r.tableId, r.bookingRef, (r as any).linkedCoverRef]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(q)
      )
      .slice(0, 25);
  }, [reservations, customerSearch]);

  // 🆕 2026-06-12 v3.266 (Khushi) — CAPTAIN · TABLE TRANSACTIONS data shaping.
  // Mirrors Bar Mode's RECENT TRANSACTIONS but for TABLE bookings. Reuses the
  // ALREADY-subscribed `allReservations` feed (the floor-map data) → ZERO extra
  // Firestore reads (no new listener, unlike Bar's gated covers feed). Scope =
  // the operational night: allReservations is filtered by `date`, which defaults
  // to getOperationalNightStr() (rolls 7 AM IST). In FOCUS mode the tablet is
  // pinned to one floor, so the list reflects that floor's tables.
  //
  // A table bill is settled ONCE over ALL its items (single discount %, single
  // SC, single GST round) — exactly what computeHodBreakdownAdjusted models.
  // (Bar had to go per-round because each bar round is charged separately.)
  //
  // MONEY TRUTH (architect-fix): for a PAID table the breakdown is driven by the
  // PERSISTED settlement fields written at markTablePaid (amountPaid,
  // discountAmount, serviceChargeAmount, taxAmount, serviceChargeApplied) — so a
  // manager-PIN SC waiver / override is honoured and the panel matches the
  // printed/paid bill to the rupee. We compute from items ONLY as a fallback
  // when those fields are absent. For an UNSETTLED table we show the computed
  // standard-rate "EST. BILL" (clearly labelled — it's an estimate, not money
  // collected). An `override` flag is set when the standard computed total ≠
  // amountPaid (SC waiver / manual adjustment) so the row can flag it and the
  // owner never misreads it as a discrepancy. Display/EXPORT ONLY — no writes.
  const _txTime = (ms: number) =>
    ms ? new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : "—";
  // 🆕 2026-06-27 (Khushi) — merge LIVE tables + RELEASED archive (txHistory)
  // into one source so released tables still appear (in the CLEARED tab). Dedupe
  // by bookingRef (same key logic as Live Reports) so a row that somehow lands
  // in both lists is counted once; live rows win over their archived copy.
  const _txDedupeKey = (r: HodTableReservation) =>
    r.bookingRef ? `ref:${r.bookingRef}` : `cmp:${(r.tableId || "").toUpperCase()}|${r.bookedAt || ""}|${r.amountPaid || 0}|${r.arrivalTime || ""}`;
  const _txSeen = new Set<string>();
  const _txSource: { r: HodTableReservation; released: boolean }[] = [];
  // 🆕 2026-07-03 — past night picked → swap the live feed for that night's
  // one-shot fetch (the live feed only carries tonight's docs).
  const _txLiveSource = txPastMode ? txPastRes : allReservations;
  for (const r of _txLiveSource) {
    const k = _txDedupeKey(r);
    if (_txSeen.has(k)) continue;
    _txSeen.add(k);
    _txSource.push({ r, released: false });
  }
  for (const r of txHistory) {
    if ((r.status || "").toLowerCase() === "cancelled") continue;
    const k = _txDedupeKey(r);
    if (_txSeen.has(k)) continue;
    _txSeen.add(k);
    _txSource.push({ r, released: true });
  }
  const txRows = _txSource
    .map(({ r, released }) => {
      const rounds = r.tabRounds || [];
      const allItems = rounds.flatMap((rd) => rd.items || []);
      const discPct = r.discountPercent || 0;
      const isPaid = r.paymentStatus === "paid";
      const amountPaid = r.amountPaid || 0;
      const walletPaid = r.walletPaidAmount || 0;
      // Standard-rate computed bill (SC on) — used for unsettled tables and as
      // the override-detector baseline for settled ones.
      const std = computeHodBreakdownAdjusted(allItems, discPct, true);
      let billed: number, subtotal: number, discount: number, serviceCharge: number, tax: number, estimated: boolean, override: boolean;
      if (isPaid) {
        billed = amountPaid;
        estimated = false;
        // Override = the actual money collected ≠ standard-rate bill (SC waiver /
        // manual adjustment captured at settlement).
        override = Math.round(std.grandTotal) !== Math.round(amountPaid);
        const scAmt = r.serviceChargeAmount;
        const taxAmt = r.taxAmount;
        const discAmt = r.discountAmount;
        if (scAmt !== undefined && taxAmt !== undefined) {
          // Persisted truth — reconciles: subtotal − discount + SC + GST = paid.
          serviceCharge = scAmt;
          tax = taxAmt;
          discount = discAmt !== undefined ? discAmt : Math.max(0, std.discount);
          subtotal = amountPaid - scAmt - taxAmt + discount;
        } else {
          // Fallback: honour a stored SC-waiver flag if present, else standard.
          const scOn = r.serviceChargeApplied !== false;
          const bd = scOn ? std : computeHodBreakdownAdjusted(allItems, discPct, false);
          subtotal = bd.subtotal; discount = bd.discount; serviceCharge = bd.serviceCharge; tax = bd.gst;
        }
      } else {
        // Unsettled — estimated current bill at the standard rate.
        billed = std.grandTotal;
        subtotal = std.subtotal; discount = std.discount; serviceCharge = std.serviceCharge; tax = std.gst;
        estimated = true;
        override = false;
      }
      // 🆕 2026-07-01 (Khushi) — a table settled via BILL DUE (staff F&F tab)
      // collected ₹0 AT THE TABLE (amountPaid=0) — the full value was MOVED to a
      // running staff tab (billDueValue) to be settled later via salary. Showing
      // it as "✅ PAID · billed ₹0" was confusing. Surface the moved value + a
      // distinct "BILL DUE · STAFF TAB" label instead. Breakdown from std so the
      // line items still render (persisted SC/tax = the ₹0-collected bill, not the
      // moved value, so we can't use them here).
      const _bd = r as { movedToBillDue?: boolean; billDueValue?: number; ownerTab?: boolean };
      const isBillDue = !!_bd.movedToBillDue;
      // 🆕 2026-07-07 (Khushi) — OWNERS settle rides the movedToBillDue exclusion
      // path but is labelled distinctly (👑 OWNERS TAB, value on the NC owner tab).
      const isOwnerTab = isBillDue && !!_bd.ownerTab;
      if (isBillDue) {
        billed = Math.round(_bd.billDueValue ?? std.grandTotal);
        subtotal = std.subtotal; discount = std.discount; serviceCharge = std.serviceCharge; tax = std.gst;
        estimated = false; override = false;
        // 🆕 2026-07-07 (Khushi) — OWNERS rows moved ITEMS VALUE ONLY (no SC, no
        // GST) to the NC owner tab, so the breakdown must NOT show the standard
        // 10% SC + 5% GST lines (they made the row read ₹263 when only ₹228 was
        // owed). Zero them so subtotal = billed = the owed items value.
        if (isOwnerTab) { serviceCharge = 0; tax = 0; billed = Math.round(_bd.billDueValue ?? std.subtotal); }
      }
      // 🆕 2026-06-12 v3.267 (Khushi) — flag an IN-HOUSE discount applied to an
      // AGGREGATOR booking (unusual; aggregator bills normally print full price).
      // discount>0 on an aggregator table = a house ₹-off was applied (e.g. FD7
      // SWIGGY, settled by card with −10%). Normal aggregator bookings carry no
      // in-house discount, so discount is 0 and this stays false.
      const _aggNm = (r.aggregator || r.source || "inhouse").toLowerCase();
      const _isAggBooking = /swiggy|zomato|eazydiner|eazydinner|payeazy/.test(_aggNm);
      // 🆕 2026-07-15 — platform-tender settles (aggregatorNetAmount stamped) carry a
      // NORMAL pre-tax platform discount in discountAmount now — not an in-house ₹-off.
      const _aggNetStamped = (r as { aggregatorNetAmount?: number }).aggregatorNetAmount !== undefined;
      const inhouseDiscOnAgg = _isAggBooking && !_aggNetStamped && (discount > 0 || ((r.discountPercent || 0) > 0 && !!r.discountModifiedByCaptain) || (r.paymentStatus === "paid" && (r.discountAmount || 0) > 0));
      // 🆕 2026-07-01 (Khushi) — an AGGREGATOR bill settled via the platform tender
      // collects the NET (the platform discount is taken off the WHOLE gross bill).
      // The panel otherwise showed the full gross with NO discount line. Surface the
      // platform discount (% + value = gross − net) and keep the NET as the amount
      // billed so TABLE TRANSACTIONS matches the settle receipt. subtotal/SC/GST stay
      // GROSS so (gross components − discount) reconciles to the net collected.
      // Computed AFTER inhouseDiscOnAgg so that flag still reflects the in-house disc.
      const _aggGross = (r as { aggregatorGrossAmount?: number }).aggregatorGrossAmount;
      const _aggNet = (r as { aggregatorNetAmount?: number }).aggregatorNetAmount;
      const isAggSettled = isPaid && typeof _aggGross === "number" && typeof _aggNet === "number" && _aggGross > _aggNet + 0.5;
      let _aggDiscPct = 0;
      if (isAggSettled) {
        serviceCharge = r.serviceChargeAmount !== undefined ? r.serviceChargeAmount : std.serviceCharge;
        tax = r.taxAmount !== undefined ? r.taxAmount : std.gst;
        subtotal = Math.max(0, Math.round((_aggGross as number) - serviceCharge - tax));
        discount = Math.round((_aggGross as number) - (_aggNet as number));
        billed = Math.round(_aggNet as number);
        _aggDiscPct = (r as { aggregatorDiscount?: number }).aggregatorDiscount
          || ((_aggGross as number) > 0 ? Math.round((discount / (_aggGross as number)) * 100) : 0);
        estimated = false; override = false;
      }
      let ms = 0;
      const bump = (iso?: string) => { if (iso) { const t = new Date(iso).getTime(); if (!isNaN(t) && t > ms) ms = t; } };
      bump(r.bookedAt); bump(r.actualArrivalTime); bump(r.paidAt); bump(r.advancePaidAt); bump(r.lastBillPrintedAt); bump(r.billFirstPrintedAt);
      rounds.forEach((rd) => { bump(rd.placedAt); bump(rd.activatedAt); });
      // 🆕 2026-06-12 v3.268 (Khushi) — discount % for the breakdown label
      // ("Discount (10%) −₹104"). Derived from the ₹ discount vs the pre-discount
      // subtotal so it is correct regardless of source (captain or aggregator).
      const discountPct = isAggSettled ? _aggDiscPct : (subtotal > 0 && discount > 0 ? Math.round((discount / subtotal) * 100) : 0);
      // A RELEASED table is settled+closed and off the floor → it always counts
      // as CLEARED (never OPEN), regardless of any odd archived paymentStatus.
      const cleared = isPaid || released;
      // 🆕 2026-07-01 (Khushi) — VOIDED / AGGREGATOR / COMPLIMENTARY sub-filters
      // for the TABLE TRANSACTIONS panel. A voided table carries a top-level
      // status:"voided" (voidBill). Aggregator = a platform booking OR a bill
      // settled via an app tender (paymentMode). Complimentary = comped whole bill.
      const _payMode = (r.paymentMode || "").toLowerCase();
      const isVoided = (r.paymentStatus || "").toLowerCase() === "voided" || (r as { status?: string }).status === "voided" || !!(r as { voided?: boolean }).voided;
      // 🆕 2026-07-06 (Khushi) — ITEMS-VOIDED sub-filter. Distinct from a whole-bill
      // void: here individual KOT items were struck off (recordKotVoid) while the
      // table itself may still be OPEN or later CLEARED. Two truth sources: the
      // round-level `voidedItems` snapshot (what the card renders) and the
      // table-level voidLog audit entries with kind "items-void". Either → the
      // table had items voided. Count the struck items for the header/CSV.
      const _voidLog = ((r as { voidLog?: Array<{ kind?: string }> }).voidLog) || [];
      const voidedItemsList = rounds.flatMap((rd) =>
        (((rd as { voidedItems?: Array<{ n?: string; qty?: number; p?: number; voidedBy?: string }> }).voidedItems) || [])
          .map((vi) => ({ n: vi.n || "", qty: Number(vi.qty) || 0, p: Number(vi.p) || 0, by: vi.voidedBy || "" })));
      const itemsVoidedCount = voidedItemsList.length;
      const isItemsVoided = itemsVoidedCount > 0 || _voidLog.some((e) => e && e.kind === "items-void");
      const isAgg = _isAggBooking || /swiggy|zomato|eazydiner|eazydinner|payeazy|aggregator/.test(_payMode);
      const _rComp = r as { complimentary?: boolean; complimentaryValue?: number };
      const isComp = !!_rComp.complimentary || _payMode === "complimentary" || (_rComp.complimentaryValue || 0) > 0;
      // 🆕 2026-07-04 (Khushi) — a COMPLIMENTARY table collects ₹0, so "BILLED ₹0"
      // hid the value that was actually given away. Surface the FULL PRICE that was
      // comped. PREFER the authoritative `complimentaryValue` persisted at settle
      // time (markTablePaid stamps it = the exact comped amount, honours any SC
      // waiver / adjustment); fall back to the reconstructed gross bill (subtotal −
      // discount + SC + GST), then the standard computed total, for legacy rows that
      // predate the stamp. Display only — no money write. Feeds the card, the detail
      // line, and the "TOTAL COMP GIVEN" header on the COMP tab.
      const _compGrossHere = subtotal - discount + serviceCharge + tax;
      const compValue = isComp
        ? Math.round((_rComp.complimentaryValue || 0) > 0
            ? (_rComp.complimentaryValue as number)
            : _compGrossHere > 0 ? _compGrossHere : std.grandTotal)
        : 0;
      // 🆕 2026-07-01 (Khushi) — the CAPTAIN handling this table, so the panel logs
      // "who is doing what".
      // 🔴 2026-07-02 FIX (Khushi: "FD18/TVIP4 say RAGINI but PRITAM is handling"):
      // `captainName` is stamped at RELEASE (who pressed release) and `createdBy`
      // is who CREATED the booking — neither is who actually serves the table.
      // The real handler is on each round's `placedBy` (the captain who punched
      // it). Use the LATEST round with a real staff name (skip the legacy literal
      // "Captain"/generic values and customer self-orders, which carry no
      // placedBy); fall back to the old createdBy/captainName only when no round
      // was captain-punched. Display/CSV only — no writes.
      const _genericBy = /^(captain|staff|admin|customer|guest|bar)$/i;
      let _handler = "";
      for (let _ri = rounds.length - 1; _ri >= 0; _ri--) {
        const _pb = ((rounds[_ri] as { placedBy?: string }).placedBy || "").trim();
        if (_pb && !_genericBy.test(_pb)) { _handler = _pb; break; }
      }
      const _captain = _handler || ((r.captainName || (r as { createdBy?: string }).createdBy || "") as string).trim();
      // 🆕 2026-07-23 (owner: "handled vs settled") — WHO collected the money.
      // Prefer the new durable `settledBy` stamp (markTablePaid writes it and,
      // unlike `captainName`, releaseTable never overwrites it). Legacy rows
      // (settled before this deploy) fall back to `captainName` — accurate
      // unless the row was also released by someone else. Display/CSV only.
      const _settledBy = String((r as { settledBy?: string }).settledBy || r.captainName || "").trim();
      // 🆕 2026-07-16 (owner) — surface the GST bill number on the card + search.
      const invoiceNumber = String((r as { invoiceNumber?: string }).invoiceNumber ?? "").trim();
      return {
        invoiceNumber,
        r, rounds, allItems, billed, subtotal, discount, discountPct, serviceCharge, tax,
        isPaid, amountPaid, walletPaid, estimated, override, inhouseDiscOnAgg, released, cleared,
        isVoided, isItemsVoided, itemsVoidedCount, voidedItemsList, isAgg, isComp, compValue, isBillDue, isOwnerTab, captain: _captain, settledBy: _settledBy,
        status: r.paymentStatus || "open", ms,
      };
    })
    // Only tables that actually transacted (≥1 round = food/drink ordered). A
    // bare reservation with no orders is not a "transaction".
    .filter((row) => row.rounds.length > 0 || row.billed > 0)
    .sort((a, b) => b.ms - a.ms);
  // 🆕 2026-06-12 v3.268 (Khushi) — OPEN = unsettled tables; CLEARED = settled
  // (paid) tables. Released tables are always CLEARED. When a specific filter is
  // chosen we show ALL of them (no 10-row cap) so the list is complete.
  // 🆕 2026-07-15 — 🖨 PRINT SETTLED BILL (reprint from TABLE TRANSACTIONS).
  // Reprints a settled table's bill using the SAME persisted amounts the row
  // card shows (stamped serviceChargeAmount/taxAmount/discountAmount rebuild —
  // never recomputed from live menu prices) and the SAME invoice number via
  // resolveTableInvoiceNumber (existing invoiceNumber → returned instantly,
  // isDuplicate:true → the paper prints the DUPLICATE banner). Tenders rebuilt
  // from persisted paymentSplits/walletPaidAmount/paymentMode. Excluded rows:
  // BILL DUE / OWNERS TAB (moved to NC tabs — no customer bill exists),
  // COMP (₹0 collected) and fully-voided bills.
  // 🆕 2026-07-16 — body extracted to module-level printSettledBillShared so the
  // SETTLED TABLE detail modal (TableCard) offers the same reprint. The shared
  // core derives the identical amounts from the persisted settle stamps (same
  // math as the txRows paid-branch shaping above), so the paper is unchanged.
  const printSettledBill = async (row: (typeof txRows)[number]) => {
    const r = row.r;
    if (txPrintBusy) return;
    setTxPrintBusy(r._docId);
    try {
      await printSettledBillShared(r, captainName);
    } catch (e: any) {
      await centeredAlert("BILL MAY NOT HAVE PRINTED", e?.message || "Check the printer and try again.", "error", true);
    } finally {
      setTxPrintBusy("");
    }
  };
  const txOpenCount = txRows.filter((r) => !r.cleared).length;
  const txClearedCount = txRows.filter((r) => r.cleared).length;
  const txVoidedCount = txRows.filter((r) => r.isVoided).length;
  const txItemsVoidedCount = txRows.filter((r) => r.isItemsVoided).length;
  const txAggCount = txRows.filter((r) => r.isAgg).length;
  const txCompCount = txRows.filter((r) => r.isComp).length;
  // 🆕 2026-07-04 (Khushi) — total value comped tonight (sum of every comp table's
  // full price), shown on top of the COMP tab so it's easy to know the total given.
  const txCompTotal = txRows.filter((r) => r.isComp).reduce((s, r) => s + r.compValue, 0);
  // 🆕 2026-07-04 (Khushi) — total (estimated) value of every OPEN table, shown on
  // top of the OPEN tab so the running total is easy to see at a glance. Uses the
  // SAME per-row `billed` (EST. BILL) shown on each open card. Display only.
  const txOpenTotal = txRows.filter((r) => !r.cleared).reduce((s, r) => s + r.billed, 0);
  const txFiltered =
    txFilter === "open" ? txRows.filter((r) => !r.cleared)
    : txFilter === "cleared" ? txRows.filter((r) => r.cleared)
    : txFilter === "voided" ? txRows.filter((r) => r.isVoided)
    : txFilter === "items_voided" ? txRows.filter((r) => r.isItemsVoided)
    : txFilter === "aggregator" ? txRows.filter((r) => r.isAgg)
    : txFilter === "complimentary" ? txRows.filter((r) => r.isComp)
    : txRows;
  // 🆕 2026-07-16 (owner) — free-text search over the filtered rows: bill number
  // (invoiceNumber), table, guest name, phone, booking ref. Case-insensitive
  // substring match; while searching, ALL matches show (no 10-row cap).
  const _txQ = txSearch.trim().toLowerCase();
  const txSearched = _txQ
    ? txFiltered.filter((row) => {
        const r = row.r;
        return [row.invoiceNumber, r.tableId, r.customerName, r.phone, r.bookingRef]
          .some((v) => (v || "").toLowerCase().includes(_txQ));
      })
    : txFiltered;
  const txShown = (_txQ || txFull || txFilter !== "all") ? txSearched : txSearched.slice(0, 10);
  const _txStatusPill = (status: string, mode?: string) => {
    if (status === "paid") return { label: mode ? `✅ PAID · ${mode.toUpperCase()}` : "✅ PAID", bg: "#23A094", fg: "#fff" };
    if (status === "bill_requested") return { label: "🧾 BILL REQUESTED", bg: "#FF5733", fg: "#fff" };
    return { label: "🟡 OPEN", bg: "#F2C744", fg: "#000" };
  };
  const downloadTxCsv = () => {
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const night = txEffNight; // 🆕 2026-07-03 — export the PICKED night, not always tonight
    const L: string[] = [];
    L.push(`HOD Table Transactions,${esc(night)}`);
    L.push("");
    L.push(["Date & Time", "Table", "Floor", "Handled By", "Settled By", "Customer", "Phone", "Ref", "Bill Number", "Subtotal Rs", "Discount Rs", "Service Charge Rs", "GST Tax Rs", "Bill Total Rs", "Amount Paid Rs", "Wallet Redeemed Rs", "Payment Mode", "Status", "Items Ordered"].join(","));
    for (const row of txRows) {
      const r = row.r;
      const items = row.rounds.flatMap((rd) => (rd.items || []).map((it) => `${it.qty}x ${it.n}`)).join("; ");
      L.push([
        _txTime(row.ms), r.tableId || "", r.floorLabel || r.floor || "", row.captain || "", (row.isPaid || row.released) ? (row.settledBy || "") : "", r.customerName || "", r.phone || "", r.bookingRef || "", row.invoiceNumber || "",
        Math.round(row.subtotal), Math.round(row.discount), Math.round(row.serviceCharge), Math.round(row.tax), Math.round(row.billed),
        row.isBillDue ? "" : row.isPaid ? Math.round(row.amountPaid) : "", Math.round(row.walletPaid), row.isOwnerTab ? "owner" : row.isBillDue ? "billdue" : (r.paymentMode || ""),
        row.isOwnerTab ? `${row.status} (owners tab)` : row.isBillDue ? `${row.status} (bill due / staff tab)` : row.released ? `${row.status} (released)` : row.estimated ? `${row.status} (estimated)` : row.override ? `${row.status} (SC waiver/adjusted)` : row.status, items,
      ].map(esc).join(","));
    }
    const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `HOD_TableTransactions_${night}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="captain-v2" style={{ minHeight: "100vh", background: "#F4F4F0", color: "#000", fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
      <WaiterCallBanner staffName={captainName} role="captain" />
      {/* 🆕 v3.139 (Khushi 28-May) — TABLE QR fullscreen modal. Opens from the
          pulsing TABLE QR pill below the floor tabs. Same row + ACKNOWLEDGE
          design as the previous floating banner — just bigger and accessed
          on-demand via the tab pill so it doesn't permanently eat real estate.
          Captain still gets the chime + 8s alert badge on new rows. */}
      {/* 🆕 2026-06-07 (Khushi) — CAPTAIN LIVE REPORTS (fullscreen modal).
          Renders the same Boss-mode LiveReports component (table activity by
          floor) so the captain sees identical, architect-passed numbers. The
          component mounts here only while open → its Firestore subscriptions
          run only while the modal is open (cost-safe). */}
      {showTableQrModal && (
        <div onClick={closeOnBackdrop(() => setShowTableQrModal(false))} style={{
          position: "fixed", inset: 0, zIndex: 9999, background: "rgba(0,0,0,.55)",
          display: "flex", alignItems: "flex-start", justifyContent: "center",
          padding: "60px 12px 24px", overflowY: "auto",
        }}>
          <div onClick={(e) => e.stopPropagation()} style={{
            width: "100%", maxWidth: 560,
            background: "#F4F4F0",
            border: "2px solid #FF5733", borderRadius: 16,
            boxShadow: "none",
          }}>
            <div style={{
              padding: "14px 18px", background: "linear-gradient(90deg,#FF5733,#FF5733,#FF5733)",
              color: "#fff", fontSize: 15, fontWeight: 900, letterSpacing: 1.2,
              textTransform: "uppercase", borderTopLeftRadius: 14, borderTopRightRadius: 14,
              display: "flex", justifyContent: "space-between", alignItems: "center",
            }}>
              <span>🛎 TABLE QR · {tableCallRequests.length} PENDING</span>
              <button onClick={() => setShowTableQrModal(false)} style={{
                background: "#fff", border: "1px solid #000",
                color: "#000", borderRadius: 8, padding: "5px 12px",
                fontSize: 11, fontWeight: 900, letterSpacing: 0.6, cursor: "pointer",
              }}>✕ CLOSE</button>
            </div>
            <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10, maxHeight: "78vh", overflowY: "auto" }}>
              <DiningVisits/>
              {tableCallRequests.length === 0 ? (
                <div style={{ padding: "40px 16px", textAlign: "center", color: "#6B6B6B", fontSize: 13, fontWeight: 700 }}>
                  No pending table-QR requests right now.
                </div>
              ) : tableCallRequests.map((r) => {
                if(r.dining===true&&r.id.startsWith("dine_"))return <DiningRequest key={r.id} row={r} today={date===getOperationalNightStr()} watch={scheduleStuckKotAlert}/>;
                const mins = Math.max(0, Math.floor((Date.now() - new Date(r.createdAt).getTime()) / 60000));
                const isOrder = r.type === "place_order";
                const itemSummary = (r.items || []).map((i) => `${i.name}×${i.qty}`).join(" · ");
                const total = (r.items || []).reduce((s, i) => s + (i.price || 0) * (i.qty || 0), 0);
                return (
                  <div key={r.id} style={{
                    background: "#fff", border: `1.5px solid ${isOrder ? "#F2C744" : "#FF5733"}`,
                    borderRadius: 10, padding: "12px 14px",
                  }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                      <div style={{ fontSize: 13, fontWeight: 900, color: isOrder ? "#000" : "#FF5733", letterSpacing: 0.6 }}>
                        {isOrder ? "📋 NEW ORDER" : "🛎 CALL WAITER"} · {r.tableId}
                      </div>
                      <div style={{ fontSize: 10, color: "#6B6B6B", fontWeight: 700 }}>
                        {mins === 0 ? "JUST NOW" : `${mins}m ago`}
                      </div>
                    </div>
                    <div style={{ fontSize: 14, fontWeight: 800, color: "#000", marginBottom: 2 }}>
                      {r.customerName || "Guest"} · {r.customerPhone || "—"}
                    </div>
                    {r.customerEmail && (
                      <div style={{ fontSize: 11, fontWeight: 700, color: "#6B6B6B", marginBottom: 4 }}>
                        {r.customerEmail}
                      </div>
                    )}
                    {isOrder && itemSummary && (
                      <div style={{ fontSize: 12, color: "#6B6B6B", lineHeight: 1.5, marginBottom: 8, wordBreak: "break-word" }}>
                        {itemSummary}{total > 0 ? ` · ₹${total.toLocaleString("en-IN")}` : ""}
                      </div>
                    )}
                    <button
                      onClick={() => acknowledgeTableCallRequest(r.id, captainName)}
                      style={{
                        width: "100%", padding: "10px 12px", marginTop: 4,
                        background: "#F2C744", color: "#000", border: "none", borderRadius: 8,
                        fontSize: 13, fontWeight: 900, letterSpacing: 0.8, textTransform: "uppercase",
                        cursor: "pointer", fontFamily: "'Space Grotesk',sans-serif",
                      }}
                    >✓ ACKNOWLEDGE · ON IT</button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      <div style={{ background: "#fff", borderBottom: "1px solid #000", padding: "12px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", position: "sticky", top: 0, zIndex: 10, gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <Link href="/"
            style={{ padding: "8px 12px", borderRadius: 10, background: "#FF90E8", border: "1.5px solid #000", color: "#000", fontSize: 14, fontWeight: 900, cursor: "pointer", textDecoration: "none", whiteSpace: "nowrap", letterSpacing: .3 }}>
            ← POS
          </Link>
          <div style={{ fontFamily: "'Manrope','Space Grotesk',sans-serif", fontSize: 18, fontWeight: 900, color: "#000", letterSpacing: 0.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>🪩 CAPTAIN</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <div style={{ fontSize: 13, color: "#6B6B6B" }}>👤 {captainName}</div>
          <div style={{ fontSize: 13, background: alertBadge.bg, border: `1px solid ${alertBadge.color}40`, color: alertBadge.color, padding: "4px 10px", borderRadius: 20 }}>{alertBadge.text}</div>
          {/* 🆕 2026-07-06 (Khushi) — switch to BAR without re-login. Only for
              staff who hold the bartender role (BarMode's gate requires it).
              Navigation is SYNC inside the handler — a useEffect nav would never
              fire because the route swap unmounts this component (see memory
              auth-flow-route-guard-race). setActiveMode("bartender") persists so
              BarMode's role+mode gate auto-logs the same staffer in on arrival. */}
          {dashHasRole("bartender") && (
            <button onClick={() => { try { dashSetActiveMode("bartender"); } catch {} setDashLocation("/bar"); }}
              title="Switch to Bar Mode (same login)"
              style={{ padding: "6px 12px", borderRadius: 10, background: "#FF90E8", border: "1.5px solid #000", color: "#000", fontSize: 13, fontWeight: 900, cursor: "pointer", whiteSpace: "nowrap", letterSpacing: .3, boxShadow: "2px 2px 0px #000" }}>
              🍸 BAR
            </button>
          )}
          {/* 🆕 2026-07-12 (Khushi) — LIVE REPORTS mirrored into Captain Mode,
              Manager-PIN gated. Same component as Boss Mode → Sales → 🪩 Captain
              Reports (read-only, ZERO effect on table/KOT/billing flows). */}
          <button
            onClick={async () => {
              if (await requireManagerPin("🔒 Manager PIN required\n\nOpen LIVE REPORTS (Captain Reports).")) setCaptainReportsOpen(true);
            }}
            title="Live Reports (Manager PIN required)"
            style={{ padding: "6px 12px", borderRadius: 10, background: "#FF90E8", border: "1.5px solid #000", color: "#000", fontSize: 13, fontWeight: 900, cursor: "pointer", whiteSpace: "nowrap", letterSpacing: .3, boxShadow: "2px 2px 0px #000" }}>
            📊 LIVE REPORTS
          </button>
          {/* 🆕 2026-06-25 (Khushi) — LOGOUT button (was missing on Captain). */}
          <button onClick={() => logout()}
            title="Log out of Captain Mode"
            style={{ padding: "6px 12px", borderRadius: 10, background: "#fff", border: "1.5px solid #000", color: "#000", fontSize: 13, fontWeight: 900, cursor: "pointer", whiteSpace: "nowrap", letterSpacing: .3, boxShadow: "2px 2px 0px #000" }}>
            ⎋ LOGOUT
          </button>
        </div>
      </div>

      {/* 🆕 2026-07-22 (owner: FD6 lunchtime settle) — LEFTOVER-TABLE BANNER.
          Tables still unsettled from the PREVIOUS operational night are invisible
          on tonight's date-keyed feed, so nag loudly here. Tap = jump the date
          picker to that night so the captain lands on the stale table's floor.
          Hidden while already viewing that past night (the tables are on screen).
          Display-only — settling/BILL DUE stays the normal human flow. */}
      {leftoverTables.length > 0 && (() => {
        // 🆕 2026-07-22 v2 — multi-night banner. Total ₹ outstanding = clean
        // items subtotal per table (display-only, matches the table card
        // header convention). Tap = jump to the OLDEST stale night; once that
        // night is cleared the banner re-targets the next one. Hidden only
        // when the picker is ALREADY on a stale night (its tables are on
        // screen, red-pulsing below).
        const nights = Array.from(new Set(leftoverTables.map((r) => r.date || ""))).filter(Boolean).sort();
        if (nights.includes(date)) return null;
        const jumpNight = nights[0] || leftoverTonight;
        const totalOut = leftoverTables.reduce((s, r) =>
          s + (r.tabRounds || []).reduce((ss, rd) => ss + (rd.items || []).reduce((sss, it) => sss + (it.p || 0) * (it.qty || 0), 0), 0), 0);
        const fmtN = (n: string) => { try { return new Date(n + "T00:00:00+05:30").toLocaleDateString("en-IN", { day: "numeric", month: "short" }); } catch { return n; } };
        return (
          <button
            onClick={() => { setDate(jumpNight); }}
            style={{ display: "block", width: "100%", textAlign: "left", background: "#FF5733", border: "none", borderBottom: "2px solid #000", padding: "12px 16px", cursor: "pointer" }}>
            <div style={{ fontSize: 14, fontWeight: 900, color: "#fff", letterSpacing: 0.4, fontFamily: "'Space Grotesk',sans-serif" }}>
              ⚠ {leftoverTables.length} TABLE{leftoverTables.length === 1 ? "" : "S"} FROM PREVIOUS NIGHT{nights.length === 1 ? ` (${fmtN(nights[0])})` : "S"} NOT SETTLED — ₹{Math.round(totalOut).toLocaleString("en-IN")} OUTSTANDING
            </div>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#FFE5E0", marginTop: 3 }}>
              {leftoverTables.slice(0, 6).map((r) => `${r.tableId}${nights.length > 1 && r.date ? ` ${fmtN(r.date)}` : ""}${r.customerName ? ` (${r.customerName})` : ""}`).join(" · ")}
              {leftoverTables.length > 6 ? ` · +${leftoverTables.length - 6} more` : ""}
              {" — tap to open and settle (pay / BILL DUE / NC with manager). Tables cannot be released until settled."}
            </div>
          </button>
        );
      })()}

      {/* 🆕 2026-07-12 (Khushi) — Manager-PIN-gated LIVE REPORTS (Captain
          Reports). LiveReports is the embedded Boss-Mode component (no modal
          chrome of its own), so wrap it in a full-screen overlay + close. */}
      {captainReportsOpen && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.88)", zIndex: 100010, overflow: "auto", padding: "12px 0", WebkitOverflowScrolling: "touch" }}>
          <div style={{ maxWidth: 1100, margin: "0 auto", background: "#F4F4F0", border: "2px solid #000", borderRadius: 14, padding: 16, position: "relative" }}>
            <button onClick={() => setCaptainReportsOpen(false)} title="Close"
              style={{ position: "sticky", top: 4, left: "100%", width: 40, height: 40, borderRadius: 10, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 22, cursor: "pointer", lineHeight: 1, padding: 0, fontWeight: 900, zIndex: 5 }}>×</button>
            <LiveReports />
          </div>
        </div>
      )}

      <div style={{ padding: "10px 16px", background: "#fff", borderBottom: "2px solid #000", display: "flex", gap: 8, alignItems: "center" }}>
        <input type="date" value={date} min={dateBounds.min} max={dateBounds.max}
          onChange={(e) => {
            let v = e.target.value;
            if (v) { if (v < dateBounds.min) v = dateBounds.min; else if (v > dateBounds.max) v = dateBounds.max; }
            setDate(v);
          }}
          style={{ flex: 1, minWidth: 0, boxSizing: "border-box", background: "#fff", border: "1px solid #000", borderRadius: 8, padding: "8px 12px", color: "#000", fontSize: 14, outline: "none" }} />
        {/* 🆕 2026-06-30 (Khushi) — LIVE REPORTS button REMOVED from Captain Mode;
            the captain report now lives in Boss Mode → Sales → 🪩 Captain Reports. */}
      </div>

      {/* 🆕 2026-06-14 v3.294 (Khushi) — PAST-NIGHT banner. Makes it obvious why
          create/add-order/print-KOT are disabled when an older date is selected. */}
      {isPastDate && (
        <div style={{ margin: "0 16px 10px", padding: "10px 14px", background: "#FFF3CD", border: "2px solid #000", borderRadius: 10, color: "#000", fontSize: 13, fontWeight: 800, letterSpacing: 0.3 }}>
          ⏪ VIEWING A PAST NIGHT — creating tables, adding orders & printing KOT are disabled. Switch to tonight to make changes.
        </div>
      )}

      {/* 🍳 2026-05-21 (Khushi) — KPI tiles bumped from 4 → 5 to add FOOD READY
          tab next to BILL DUE. Tap it to filter the floor map + list down to
          tables with bumped-but-not-picked-up food. Tile auto-pulses green
          (custom class — distinct from calling's red pulse-red). */}
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${canSettle ? 7 : 6},1fr)`, gap: 6, padding: "10px 16px" }}>
        {/* 🆕 2026-06-03 v3.207 (Khushi) — KPI tiles are WHITE by default; the
            color only fills in when a tile is SELECTED (active filter). Selected
            colors: Calling + Bill Due → RED (no purple/blue), Tables pink,
            Pending yellow, Food Ready green. Active tile = its color + 3px frame
            + slight scale. Alert pulse glow (pulse-red/hod-tile-ready) stays. */}
        {[
          { label: "Tables", value: reservations.length, filter: "" as const, tint: "#FF90E8", fg: "#000", kind: "default" as const, pulse: false },
          { label: "Calling", value: calling, filter: "calling" as const, tint: "#FF5733", fg: "#fff", kind: "red" as const, pulse: calling > 0 },
          { label: "Pending", value: pending, filter: "pending" as const, tint: "#F2C744", fg: "#000", kind: "default" as const, pulse: pending > 0 },
          { label: "Bill Due", value: billDue, filter: "bill" as const, tint: "#FF5733", fg: "#fff", kind: "default" as const, pulse: billDue > 0 },
          ...(canSettle ? [{ label: "Settle Bill", value: settleRequests.length, filter: "__settle__" as const, tint: "#FF5733", fg: "#fff", kind: "settle" as const, pulse: settleRequests.length > 0 }] : []),
          { label: "Food Ready", value: readyGroups.length, filter: "ready" as const, tint: "#23A094", fg: "#fff", kind: "green" as const, pulse: readyGroups.length > 0 },
        ].map((s) => {
          // 🆕 2026-06-15 v3.301 (Khushi) — (1) the TABLES tile (the "show all"
          // default, filter="") now highlights pink whenever no other filter is
          // active, so the selected tab is always visible. (2) BILL DUE + PENDING
          // now BLINK red (pulse-red) whenever their count > 0, matching CALLING —
          // so an open bill or a preparing order is impossible to miss.
          // 🆕 2026-06-25 (Khushi) — the SETTLE BILL tile must be a FILLED red
          // that BLINKS (not a faint shadow glow) whenever a request is waiting,
          // so it's impossible to miss. pulse-red-fill animates the background +
          // forces white text below; other tiles keep the shadow-glow pulse.
          const settleBlinking = s.kind === "settle" && s.pulse;
          // 🆕 2026-06-26 (Khushi) — the FOOD READY tile must PREFILL green the
          // instant the kitchen bumps an item (count > 0), not just glow while
          // staying white. Mirrors the settle tile's filled-red behavior so a
          // waiting dish is impossible to miss without tapping the tile first.
          const greenReady = s.kind === "green" && s.pulse;
          // 🆕 2026-06-26 (Khushi) — the PENDING tile must PREFILL gold the instant a
          // round is preparing (count > 0), not just glow red while staying white.
          // Mirrors the settle/food-ready filled behavior so a preparing order is
          // impossible to miss. pulse-gold-fill animates the gold background + keeps
          // the black tile text readable.
          const pendingFill = s.filter === "pending" && s.pulse;
          const pulseClass = s.pulse ? (s.kind === "green" ? "hod-tile-ready" : settleBlinking ? "pulse-red-fill" : pendingFill ? "pulse-gold-fill" : "pulse-red") : "";
          const isActive = s.kind === "settle" ? settleTabOpen : pendingFilter === s.filter;
          // 🆕 2026-06-25 (Khushi) — the SETTLE tile turns alarm-RED (+ pulse) ONLY
          // when a bill is actually waiting (settleBlinking). Merely OPENING the
          // empty settle tab no longer paints it red — it shows a neutral pink
          // "selected" fill so an empty list never looks like a pending alarm.
          const settleEmptyActive = s.kind === "settle" && isActive && !s.pulse;
          const filled = isActive || settleBlinking || greenReady || pendingFill;
          const tileBg = !filled ? "#fff" : settleEmptyActive ? "#FFD6EF" : s.tint;
          const tileFg = !filled ? "#000" : settleEmptyActive ? "#000" : s.fg;
          return (
            <div key={s.label} onClick={() => { if (s.kind === "settle") { setPendingFilter(""); setSettleTabOpen(o => !o); return; } setSettleTabOpen(false); setPendingFilter(prev => prev === s.filter ? "" : (s.filter as typeof prev)); }}
              className={pulseClass}
              style={{ background: tileBg, border: `${isActive ? 3 : 2}px solid #000`, borderRadius: 10, padding: 10, textAlign: "center", cursor: "pointer", transition: "all .2s", transform: isActive ? "scale(1.03)" : "none" }}>
              <div style={{ fontSize: 22, fontWeight: 900, color: tileFg }}>{s.value}</div>
              <div style={{ fontSize: 10, color: tileFg, marginTop: 2, fontWeight: 800, letterSpacing: .5 }}>
                {s.kind === "red" && "🔔 "}{s.kind === "green" && "🍽 "}{s.kind === "settle" && "💰 "}{s.label}
              </div>
            </div>
          );
        })}
        {/* 🆕 2026-06-03 v3.204 (Khushi) — TABLE QR moved from the full-width
            pill above the floor map into a horizontal tile right next to FOOD
            READY. Tap → opens the same fullscreen table-QR call modal. Pulses
            red with a count when any call_waiter/place_order row is pending. */}
        {(() => {
          const qrCount = tableCallRequests.length;
          const qrActive = qrCount > 0;
          return (
            <div onClick={() => { setSettleTabOpen(false); setPendingFilter(""); setShowTableQrModal(true); }}
              className={qrActive ? "pulse-red" : ""}
              style={{ background: qrActive ? "#FF5733" : "#fff", border: "2px solid #000", borderRadius: 10, padding: 10, textAlign: "center", cursor: "pointer", transition: "all .2s" }}>
              <div style={{ fontSize: 22, fontWeight: 900, color: qrActive ? "#fff" : "#000" }}>{qrCount}</div>
              <div style={{ fontSize: 10, color: qrActive ? "#fff" : "#000", marginTop: 2, fontWeight: 800, letterSpacing: .5 }}>
                🛎 Table QR
              </div>
            </div>
          );
        })()}
      </div>
      {/* 🆕 2026-06-25 (Khushi) — SETTLE list, opened by the square 💰 Settle KPI
          tile above (next to Bill Due). Visible ONLY to authorized captains
          (canSettle / admin / manager). The tile blinks red + BEEPs (effect above)
          whenever a normal captain has flagged a table "NOTIFY SUPERVISOR TO SETTLE
          BILL". Lists waiting tables across ALL floors; tapping a row opens that
          table's card to settle + release, which clears the flag. Rides the
          existing all-floors reservation feed → ZERO new listeners. */}
      {canSettle && settleTabOpen && (
        <div style={{ padding: "0 16px 4px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {settleRequests.length === 0 ? (
              <div style={{ padding: "16px", textAlign: "center", color: "#6B6B6B", fontSize: 13, fontWeight: 700, background: "#fff", border: "2px solid #000", borderRadius: 10 }}>
                No tables are waiting to be settled.
              </div>
            ) : settleRequests.map(({ r: req, amount }) => {
              const mins = req.settleRequestedAt
                ? Math.max(0, Math.floor((Date.now() - new Date(req.settleRequestedAt).getTime()) / 60000))
                : null;
              const floorTxt = req.settleRequestFloor || req.floorLabel || req.floor || "";
              return (
                <button key={req._docId}
                  onClick={() => { setSettleTabOpen(false); setSelectedDocId(req._docId); }}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
                    width: "100%", textAlign: "left", padding: "12px 14px", borderRadius: 10,
                    background: "#fff", border: "2px solid #FF5733", cursor: "pointer",
                  }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 15, fontWeight: 900, color: "#000", letterSpacing: 0.3 }}>
                      🪑 {req.tableId}{floorTxt ? ` · ${floorTxt}` : ""}{req.customerName ? ` · ${req.customerName}` : ""}
                    </div>
                    <div style={{ fontSize: 11, color: "#6B6B6B", fontWeight: 700, marginTop: 2 }}>
                      Requested by {req.settleRequestedBy || "captain"}{mins === null ? "" : mins === 0 ? " · just now" : ` · ${mins}m ago`}
                    </div>
                  </div>
                  <div style={{ flexShrink: 0, textAlign: "right" }}>
                    <div style={{ fontSize: 16, fontWeight: 900, color: "#FF5733", fontVariantNumeric: "tabular-nums" }}>₹{amount.toLocaleString("en-IN")}</div>
                    <div style={{ fontSize: 11, fontWeight: 900, color: "#23A094", letterSpacing: 0.5 }}>SETTLE ›</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {pendingFilter && (
        <div style={{ padding: "0 16px", marginBottom: 4 }}>
          <button onClick={() => setPendingFilter("")}
            style={{ fontSize: 13, color: "#000", background: "#FBF3D6", border: "1px solid #000", borderRadius: 8, padding: "4px 12px", cursor: "pointer" }}>
            Showing {pendingFilter === "pending" ? "Pending" : pendingFilter === "calling" ? "🔔 Customer Calling" : pendingFilter === "ready" ? "🍽 Food Ready" : "Bill Due"} only — tap to clear ✕
          </button>
        </div>
      )}

      {/* 🆕 2026-05-26 v3.8 (Khushi BUG) — When PENDING filter is on, explicitly
          list EVERY reservation with a preparing round so an off-map walk-in
          (Proxy-N, typo, legacy aggregator import) or a hidden-floor table is
          never invisible. Tap a chip to open the booking modal. Mirrors the
          orphan-calls strip for the Calling filter above. */}
      {pendingFilter === "pending" && (() => {
        const pendingRes = reservations.filter(r => (r.tabRounds || []).some(rd => isLivePreparingRound(rd)));
        const mapIds = new Set<string>();
        (Object.keys(HOD_TABLES) as FloorKey[]).forEach(fk =>
          HOD_TABLES[fk].tables.forEach(t => mapIds.add(t.id.toUpperCase())));
        if (pendingRes.length === 0) {
          return (
            <div style={{ padding: "0 16px", marginBottom: 8 }}>
              <div style={{ fontSize: 12, color: "#6B6B6B", padding: "8px 12px", background: "#fff", border: "1px dashed #6B6B6B", borderRadius: 8 }}>
                No tables with preparing rounds found.
              </div>
            </div>
          );
        }
        return (
          <div style={{ padding: "0 16px", marginBottom: 8, display: "flex", flexWrap: "wrap", gap: 6 }}>
            {pendingRes.map((r) => {
              const tid = (r.tableId || "—").toUpperCase();
              const pcount = (r.tabRounds || []).filter(rd => isLivePreparingRound(rd)).length;
              const onMap = mapIds.has(tid);
              return (
                <button key={r._docId} onClick={() => setSelectedDocId(r._docId)}
                  style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 12px", borderRadius: 10,
                    background: "#FFF0EC", border: `1.5px solid ${onMap ? "#FF5733" : "#F59E0B"}`,
                    color: "#000", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                  🔴 {tid}{!onMap && " ⚠ off-map"} · {pcount} KOT{pcount > 1 ? "s" : ""} pending
                </button>
              );
            })}
          </div>
        );
      })()}

      {/* 🔔 2026-05-20 (Khushi) — surface waiterCalls that don't map to any
          open reservation today (bar walk-in / closed table / typo / different
          date). Without this, the Calling tile would show "1" but the list
          would say "No matching tables". The strip mirrors the top banner so
          captain can ACK from here too. Only shown when Calling filter is on. */}
      {pendingFilter === "calling" && (() => {
        const reservedIds = new Set(reservations.map((r) => (r.tableId || "").toLowerCase()));
        const orphans = activeWaiterCallsList.filter((c) => {
          const tid = (c.tableId || "").toLowerCase();
          return !tid || !reservedIds.has(tid);
        });
        if (orphans.length === 0) return null;
        return (
          <div style={{ padding: "0 16px", marginBottom: 8 }}>
            {orphans.map((c) => (
              <div key={c.id}
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
                  background: "#FFF0EC", border: "1.5px solid #FF5733", borderRadius: 10,
                  padding: "10px 12px", marginBottom: 6 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 900, color: "#000", letterSpacing: 0.4 }}>
                    🛎 CALL · {c.customerName || "Guest"}
                  </div>
                  <div style={{ fontSize: 11, color: "#6B6B6B", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {c.tableId ? `Table ${c.tableId}` : "No table linked"}
                    {c.floorLabel ? ` · ${c.floorLabel}` : ""}
                    {c.coverRef ? ` · ${c.coverRef}` : ""}
                    {" — not in today's open tables. Walk over or use top banner ACK."}
                  </div>
                </div>
              </div>
            ))}
          </div>
        );
      })()}

      {/* 2026-05-13 — Khushi spec: customer search bar.
          Searches name, phone, table id, and booking ref together. */}
      <div style={{ padding: "10px 16px 0", position: "relative" }}>
        <input
          value={customerSearch}
          onChange={(e) => setCustomerSearch(e.target.value)}
          placeholder="🔎 Search customer name, phone, table, or ref"
          style={{ width: "100%", boxSizing: "border-box", padding: "10px 36px 10px 14px", borderRadius: 10, background: "#fff", border: "1px solid #000", color: "#000", fontSize: 16, outline: "none", fontFamily: "'Manrope','Space Grotesk',sans-serif" }}
        />
        {customerSearch && (
          <button onClick={() => setCustomerSearch("")}
            aria-label="Clear search"
            style={{ position: "absolute", right: 22, top: 16, background: "transparent", border: "none", color: "#6B6B6B", fontSize: 19, cursor: "pointer", padding: 4 }}>
            ✕
          </button>
        )}
        {/* 🆕 2026-06-25 (Khushi) — tappable SEARCH RESULTS dropdown. Floats over
            the content below the box; each row → opens that booking's detail. */}
        {customerSearch.trim() && (
          <div style={{ position: "absolute", left: 16, right: 16, top: "100%", marginTop: 6, zIndex: 40, background: "#fff", border: "2px solid #000", borderRadius: 12, boxShadow: "0 8px 24px rgba(0,0,0,0.18)", maxHeight: 340, overflowY: "auto" }}>
            {searchMatches.length === 0 ? (
              <div style={{ padding: "18px 14px", textAlign: "center", fontSize: 13, fontWeight: 700, color: "#6B6B6B" }}>
                No matching booking tonight.
              </div>
            ) : (
              searchMatches.map((r, i) => {
                const ref = r.bookingRef || (r as any).linkedCoverRef || "";
                const fmtDate = (d?: string) => {
                  if (!d) return "";
                  const [y, m, day] = d.split("-").map(Number);
                  if (!y || !m || !day) return d;
                  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1] || "";
                  return `${day} ${mon}`;
                };
                return (
                  <button
                    key={r._docId}
                    onClick={() => { setSelectedDocId(r._docId); setCustomerSearch(""); }}
                    style={{ width: "100%", textAlign: "left", display: "block", padding: "11px 14px", background: "#fff", border: "none", borderTop: i === 0 ? "none" : "1px solid #EEE", cursor: "pointer", fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 900, color: "#000", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        👤 {r.customerName || "—"}
                      </span>
                      {ref && (
                        <span style={{ flexShrink: 0, background: "#FBF3D6", border: "1.5px solid #000", borderRadius: 7, padding: "2px 7px", fontSize: 11, fontWeight: 900, color: "#000", letterSpacing: 0.3, fontFamily: "'Manrope','Space Grotesk',monospace" }}>
                          {shortRef(ref)}
                        </span>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 12.5, fontWeight: 700, color: "#6B6B6B", marginTop: 4 }}>
                      <span>🪑 {r.tableId || "—"}{r.floorLabel ? ` · ${r.floorLabel}` : ""}</span>
                      {r.arrivalTime && <span>🕐 {r.arrivalTime}</span>}
                      {r.date && <span>📅 {fmtDate(r.date)}</span>}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* 🆕 2026-07-01 (Khushi) — CAPTAIN BILL DUE panel. Staff friends & family
          tabs opened via the captain settle "BILL DUE (STAFF F&F)" option live
          HERE (they're hidden from the bar/cashier NC list). Shows the FULL bill;
          tap SETTLE BILL to collect now (Cash/UPI/Card) or settle LATER via
          SALARY (end of month). Manager OTP/PIN gated. The open-NC feed is read
          only while the panel is open → an idle tablet pays zero extra reads. */}
      <div style={{ padding: "10px 16px 0" }}>
        <div style={{ border: "2px solid #000", borderRadius: 12, overflow: "hidden" }}>
          <button onClick={() => setCapBillOpen((v) => !v)}
            style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 16px", background: capBillOpen ? "#000" : "#fff", border: "none", cursor: "pointer" }}>
            <span style={{ fontSize: 14, fontWeight: 900, letterSpacing: 0.4, color: capBillOpen ? "#fff" : "#000", fontFamily: "'Space Grotesk',sans-serif" }}>
              🎖️ CAPTAIN BILL DUE{capBillOpen && captainBillDue.length > 0 ? ` · ${captainBillDue.length} · ₹${Math.round(capBillDueTotal).toLocaleString("en-IN")}` : ""}
            </span>
            <span style={{ fontSize: 13, fontWeight: 800, color: capBillOpen ? "#FF90E8" : "#6B6B6B" }}>
              {capBillOpen ? "▲ HIDE" : "▼ TAP TO VIEW"}
            </span>
          </button>

          {capBillOpen && (
            <div style={{ padding: 12, background: "#fff" }}>
              <div style={{ fontSize: 12, fontWeight: 900, color: "#000", background: "#FFF4E5", border: "1.5px solid #000", borderRadius: 8, padding: "9px 11px", marginBottom: 10, lineHeight: 1.5 }}>
                🧾 Staff friends &amp; family tabs. Settle now (Cash/UPI/Card) or later via SALARY (end of month). Manager PIN required.
              </div>
              {captainBillDue.length === 0 ? (
                <div style={{ padding: "18px 8px", textAlign: "center", fontSize: 13, color: "#6B6B6B", fontWeight: 700 }}>
                  No staff bill-due tabs open.
                </div>
              ) : captainBillDue.map((r) => {
                const bal = r.balanceDue ?? r.amountDue ?? 0;
                const paid = r.amountPaid ?? 0;
                const total = r.totalBill ?? bal;
                const rowOpen = !!capExpanded[r.id!];
                return (
                  <div key={r.id} style={{ border: "1.5px solid #000", borderRadius: 10, marginBottom: 12, overflow: "hidden", borderLeft: rowOpen ? "5px solid #FF90E8" : "1.5px solid #000", boxShadow: "3px 3px 0px #000" }}>
                    <button onClick={() => setCapExpanded((m) => ({ ...m, [r.id!]: !m[r.id!] }))}
                      style={{ width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, padding: "12px 14px", background: rowOpen ? "#FFEAF7" : "#fff", border: "none", cursor: "pointer" }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 17, fontWeight: 900, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          🎖️ {r.customerName || "Staff"}
                        </div>
                        <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 700, marginTop: 3 }}>
                          {r.staff || "—"}{r.staffEmployeeId ? ` · ${r.staffEmployeeId}` : ""}
                        </div>
                        <div style={{ marginTop: 6 }}>
                          <span style={{ display: "inline-block", fontSize: 10, fontWeight: 900, letterSpacing: 0.4, padding: "3px 8px", borderRadius: 6, background: "#B45309", color: "#fff" }}>
                            🧾 STAFF F&amp;F · SALARY-PAYABLE
                          </span>
                        </div>
                      </div>
                      <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <div style={{ fontSize: 11, fontWeight: 800, color: "#6B6B6B", letterSpacing: 0.3 }}>BALANCE</div>
                        <div style={{ fontSize: 22, fontWeight: 900, color: "#000" }}>₹{Math.round(bal).toLocaleString("en-IN")}</div>
                        <div style={{ fontSize: 13, fontWeight: 800, color: "#23A094", marginTop: 2 }}>{rowOpen ? "▲" : "▼ details"}</div>
                      </div>
                    </button>

                    {rowOpen && (
                      <div style={{ padding: "12px 14px", background: "#F4F4F0", borderTop: "1.5px solid #000" }}>
                        <div style={{ fontSize: 13, fontWeight: 900, color: "#000", letterSpacing: 0.4, marginBottom: 6 }}>ITEMS ORDERED</div>
                        {(r.items || []).length === 0 ? (
                          <div style={{ fontSize: 14, color: "#6B6B6B", fontWeight: 700 }}>No items on this tab.</div>
                        ) : (
                          <div style={{ marginBottom: 4 }}>
                            {(r.items || []).map((it, i) => (
                              <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#000", fontWeight: 700, padding: "3px 0" }}>
                                <span>{it.qty}× {it.n}</span>
                                <span>₹{Math.round((it.p || 0) * (it.qty || 0))}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed #000" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#3A3A3A", fontWeight: 700, padding: "3px 0" }}>
                            <span>Subtotal</span><span>₹{Math.round(r.subtotal ?? 0).toLocaleString("en-IN")}</span>
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#3A3A3A", fontWeight: 700, padding: "3px 0" }}>
                            <span>Service charge (10%)</span><span>₹{Math.round(r.serviceCharge ?? 0).toLocaleString("en-IN")}</span>
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#3A3A3A", fontWeight: 700, padding: "3px 0" }}>
                            <span>GST / tax</span><span>₹{Math.round(r.tax ?? 0).toLocaleString("en-IN")}</span>
                          </div>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, fontWeight: 800, color: "#000", marginTop: 6, paddingTop: 6, borderTop: "1px solid #000" }}>
                          <span>Total bill</span><span>₹{Math.round(total).toLocaleString("en-IN")}</span>
                        </div>
                        {paid > 0 && (
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, fontWeight: 800, color: "#23A094", marginTop: 4 }}>
                            <span>Paid so far</span><span>₹{Math.round(paid).toLocaleString("en-IN")}</span>
                          </div>
                        )}
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16, fontWeight: 900, color: "#B45309", marginTop: 4 }}>
                          <span>Balance due</span><span>₹{Math.round(bal).toLocaleString("en-IN")}</span>
                        </div>
                        <button onClick={() => openCapPay(r)}
                          style={{ width: "100%", marginTop: 12, padding: 13, borderRadius: 10, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 15, fontWeight: 900, cursor: "pointer", boxShadow: "3px 3px 0px #000" }}>
                          💵 SETTLE BILL
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 🆕 2026-07-01 (Khushi) — CAPTAIN BILL DUE settle overlay. Type the amount
          (defaults to the full balance; type less for a partial), pick how it's
          settled (Cash/UPI/Card now, or SALARY = later/end of month), CONFIRM.
          Manager OTP/PIN gated inside settleCapBillDue. Full pay auto-clears. */}
      {capPayTarget && (() => {
        const r = capPayTarget;
        const bal = r.balanceDue ?? r.amountDue ?? 0;
        const typed = Math.max(0, Math.min(Number(capPayAmt) || 0, bal));
        const methods: { k: NcPaymentMethod; label: string }[] = [
          { k: "cash", label: "💵 CASH" },
          { k: "upi", label: "📲 UPI" },
          { k: "card", label: "💳 CARD" },
          { k: "salary", label: "🗓 SALARY (end of month)" },
        ];
        const disabled = !capPayMethod || capPayBusy || typed <= 0;
        return (
          <div onClick={(e) => { if (e.target === e.currentTarget && !capPayBusy) setCapPayTarget(null); }}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 4000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
            <div style={{ background: "#fff", border: "3px solid #000", borderRadius: 16, boxShadow: "6px 6px 0px #000", width: "100%", maxWidth: 420, maxHeight: "90vh", overflowY: "auto", padding: 18 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <div style={{ fontSize: 17, fontWeight: 900, color: "#000", fontFamily: "'Space Grotesk',sans-serif" }}>🧾 SETTLE CAPTAIN BILL</div>
                <button onClick={() => { if (!capPayBusy) setCapPayTarget(null); }}
                  style={{ background: "#F0F0F0", border: "2px solid #000", borderRadius: 10, width: 36, height: 36, fontSize: 18, cursor: "pointer", fontWeight: 900 }}>✕</button>
              </div>
              <div style={{ fontSize: 15, fontWeight: 900, color: "#000", marginBottom: 2 }}>{r.customerName || "Staff"}</div>
              <div style={{ fontSize: 12, fontWeight: 700, color: "#6B6B6B", marginBottom: 10 }}>{r.staff || "—"}{r.staffEmployeeId ? ` · ${r.staffEmployeeId}` : ""}</div>
              <div style={{ fontSize: 13, fontWeight: 900, color: "#B45309", background: "#FFF4E5", border: "1.5px solid #000", borderRadius: 8, padding: "9px 11px", marginBottom: 12 }}>
                Balance due: ₹{Math.round(bal).toLocaleString("en-IN")}
              </div>
              <label style={{ fontSize: 12, fontWeight: 900, color: "#000", display: "block", marginBottom: 4 }}>AMOUNT TO SETTLE (₹)</label>
              <input type="number" inputMode="numeric" value={capPayAmt} onChange={(e) => setCapPayAmt(e.target.value)}
                style={{ width: "100%", padding: "11px 12px", fontSize: 16, fontWeight: 800, border: "2px solid #000", borderRadius: 10, marginBottom: 4, boxSizing: "border-box" }} />
              <div style={{ fontSize: 11, fontWeight: 700, color: "#6B6B6B", marginBottom: 12 }}>Defaults to the full balance. Type less for a partial payment (the rest carries).</div>
              <label style={{ fontSize: 12, fontWeight: 900, color: "#000", display: "block", marginBottom: 6 }}>HOW IS IT BEING SETTLED?</label>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
                {methods.map((m) => {
                  const active = capPayMethod === m.k;
                  return (
                    <button key={m.k} onClick={() => setCapPayMethod(m.k)}
                      style={{ flex: "1 1 42%", minWidth: 120, padding: "11px 8px", borderRadius: 10, border: "2px solid #000", cursor: "pointer",
                        background: active ? "#FF90E8" : "#fff", color: "#000", fontSize: 13, fontWeight: 900, whiteSpace: "nowrap", fontFamily: "'Space Grotesk',sans-serif" }}>
                      {m.label}
                    </button>
                  );
                })}
              </div>
              <button disabled={disabled}
                onClick={() => capPayMethod && settleCapBillDue(r, typed, capPayMethod)}
                style={{ width: "100%", padding: 14, borderRadius: 12, border: "2px solid #000",
                  background: disabled ? "#CFCFCF" : "#23A094", color: disabled ? "#6B6B6B" : "#fff",
                  fontSize: 15, fontWeight: 900, cursor: disabled ? "not-allowed" : "pointer",
                  boxShadow: disabled ? "none" : "3px 3px 0px #000" }}>
                {capPayBusy ? "SETTLING…" : capPayMethod === "salary" ? "✅ CONFIRM — SETTLE VIA SALARY" : "✅ CONFIRM SETTLE BILL"}
              </button>
            </div>
          </div>
        );
      })()}

      {/* 🆕 2026-06-12 v3.266 (Khushi) — TABLE TRANSACTIONS panel. Mirror of Bar
          Mode's RECENT TRANSACTIONS, in the white area below the search box.
          Collapsed by default; tap the header to view the night's TABLE bills.
          Reads from the already-subscribed allReservations feed (ZERO extra
          Firestore reads). Latest 10 first; "View full" shows all; ⬇ exports a
          CSV. Each row taps open into a bill-style breakdown. Auto-clears at the
          7 AM operational-night rollover. Display/export ONLY — no writes. */}
      <div style={{ padding: "10px 16px 0" }}>
        <div style={{ border: "2px solid #000", borderRadius: 12, overflow: "hidden" }}>
          <button onClick={() => setTxOpen((v) => { if (v) setTxNight(""); return !v; })}
            style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 16px", background: txOpen ? "#000" : "#fff", border: "none", cursor: "pointer" }}>
            <span style={{ fontSize: 14, fontWeight: 900, letterSpacing: 0.4, color: txOpen ? "#fff" : "#000", fontFamily: "'Space Grotesk',sans-serif" }}>
              🧾 TABLE TRANSACTIONS
            </span>
            <span style={{ fontSize: 13, fontWeight: 800, color: txOpen ? "#FF90E8" : "#6B6B6B" }}>
              {txOpen ? "▲ HIDE" : "▼ TAP TO VIEW"}
            </span>
          </button>

          {txOpen && (
            <div style={{ padding: 12, background: "#fff" }}>
              {/* 🆕 2026-07-03 (Khushi) — WEEK PICKER: last 7 operational nights.
                  Rendered OUTSIDE the empty-state branch so an empty past night
                  can always be switched away from. Past night = one-shot reads,
                  only on explicit tap. */}
              <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 8, marginBottom: 8, WebkitOverflowScrolling: "touch" }}>
                {txNightOptions.map((n) => {
                  const active = txEffNight === n;
                  return (
                    <button key={n} onClick={() => { setTxNight(n === date ? "" : n); setTxFull(false); setTxExpanded({}); }}
                      style={{ flex: "0 0 auto", padding: "8px 12px", borderRadius: 9, border: "2px solid #000", cursor: "pointer",
                        background: active ? "#000" : "#fff", color: active ? "#FF90E8" : "#000",
                        fontSize: 12, fontWeight: 900, letterSpacing: 0.2, whiteSpace: "nowrap", fontFamily: "'Space Grotesk',sans-serif" }}>
                      📅 {_txNightLabel(n)}
                    </button>
                  );
                })}
              </div>
              {txPastMode && (
                <div style={{ fontSize: 11, fontWeight: 800, color: "#6B6B6B", marginBottom: 8 }}>
                  Showing night of {_txNightLabel(txEffNight)} ({txEffNight})
                </div>
              )}
              {/* 🛠 2026-07-06 (Khushi) — FIX PAYMENT MODE: relabel a settled
                  bill's cash/UPI/card when a captain picked the wrong tender.
                  Manager OTP/PIN gated inside the modal; amount never changes.
                  Zero reads until tapped. */}
              <button onClick={() => setFixPayOpen(true)}
                style={{ width: "100%", padding: "10px 14px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 900, letterSpacing: 0.3, cursor: "pointer", marginBottom: 10, fontFamily: "'Space Grotesk',sans-serif" }}>
                🛠 FIX PAYMENT MODE <span style={{ fontWeight: 700, color: "#6B6B6B" }}>— wrong cash/UPI/card on a settled bill</span>
              </button>
              {fixPayOpen && <FixPaymentModal staffName={captainName} onClose={() => setFixPayOpen(false)} />}
              {txRows.length === 0 ? (
                <div style={{ padding: "18px 8px", textAlign: "center", fontSize: 13, color: "#6B6B6B", fontWeight: 700 }}>
                  {txPastMode ? `No table transactions found for ${_txNightLabel(txEffNight)}.` : "No table transactions yet tonight."}
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 800, color: "#6B6B6B" }}>
                      {txFilter === "open" ? `${txFiltered.length} OPEN table${txFiltered.length === 1 ? "" : "s"}`
                        : txFilter === "cleared" ? `${txFiltered.length} CLEARED table${txFiltered.length === 1 ? "" : "s"}`
                        : txFilter === "voided" ? `${txFiltered.length} table${txFiltered.length === 1 ? "" : "s"} with VOIDED BILLS`
                        : txFilter === "items_voided" ? `${txFiltered.length} table${txFiltered.length === 1 ? "" : "s"} with VOIDED ITEMS`
                        : txFilter === "aggregator" ? `${txFiltered.length} AGGREGATOR table${txFiltered.length === 1 ? "" : "s"}`
                        : txFilter === "complimentary" ? `${txFiltered.length} COMPLIMENTARY table${txFiltered.length === 1 ? "" : "s"}`
                        : txFull ? `All ${txRows.length} tonight`
                        : `Showing latest ${Math.min(10, txRows.length)} of ${txRows.length}`}
                    </div>
                    <button onClick={downloadTxCsv}
                      style={{ padding: "7px 12px", borderRadius: 8, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 12, fontWeight: 900, cursor: "pointer", whiteSpace: "nowrap" }}>
                      ⬇ Download
                    </button>
                  </div>
                  {/* 🆕 2026-07-04 (Khushi) — TOTAL COMP GIVEN banner on the COMP tab:
                      the sum of every complimentary table's full price, so the total
                      given away tonight is obvious at a glance. Display only. */}
                  {txFilter === "complimentary" && txCompCount > 0 && (
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6, background: "#FF90E8", border: "2px solid #000", borderRadius: 10, padding: "10px 12px", marginBottom: 10, boxShadow: "3px 3px 0px #000" }}>
                      <span style={{ fontSize: 12, fontWeight: 900, color: "#000", letterSpacing: 0.4 }}>🎁 TOTAL COMP GIVEN ({txCompCount} table{txCompCount === 1 ? "" : "s"})</span>
                      <span style={{ fontSize: 20, fontWeight: 900, color: "#000" }}>₹{Math.round(txCompTotal)}</span>
                    </div>
                  )}
                  {/* 🆕 2026-07-04 (Khushi) — TOTAL OPEN (running) value banner on the OPEN
                      tab: sum of every open table's EST. BILL, so the running total is
                      easy to see. It's an ESTIMATE (bills aren't settled yet). Display only. */}
                  {txFilter === "open" && txOpenCount > 0 && (
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6, background: "#FFC900", border: "2px solid #000", borderRadius: 10, padding: "10px 12px", marginBottom: 10, boxShadow: "3px 3px 0px #000" }}>
                      <span style={{ fontSize: 12, fontWeight: 900, color: "#000", letterSpacing: 0.4 }}>⏳ TOTAL OPEN — EST. ({txOpenCount} table{txOpenCount === 1 ? "" : "s"})</span>
                      <span style={{ fontSize: 20, fontWeight: 900, color: "#000" }}>₹{Math.round(txOpenTotal)}</span>
                    </div>
                  )}
                  <div style={{ fontSize: 12, fontWeight: 900, color: "#000", background: "#EAF7F5", border: "1.5px solid #000", borderRadius: 8, padding: "9px 11px", marginBottom: 10, lineHeight: 1.5 }}>
                    🔒 VIEW ONLY — the real numbers can't be changed here.
                  </div>

                  {/* 🆕 2026-07-16 (owner) — search box: pull a table by bill number,
                      table, guest name, phone or booking ref. Shows ALL matches. */}
                  <div style={{ position: "relative", marginBottom: 10 }}>
                    <input
                      value={txSearch}
                      onChange={(e) => setTxSearch(e.target.value)}
                      placeholder="🔍 Search bill no / table / name / phone / ref…"
                      style={{ width: "100%", boxSizing: "border-box", padding: "11px 40px 11px 12px", borderRadius: 9, border: "2px solid #000", background: "#fff", color: "#000", fontSize: 13, fontWeight: 700, fontFamily: "'Space Grotesk',sans-serif", outline: "none" }}
                    />
                    {txSearch && (
                      <button onClick={() => setTxSearch("")}
                        style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", width: 28, height: 28, borderRadius: 7, border: "2px solid #000", background: "#FF90E8", color: "#000", fontSize: 13, fontWeight: 900, cursor: "pointer", lineHeight: 1 }}>
                        ✕
                      </button>
                    )}
                  </div>
                  {_txQ && (
                    <div style={{ fontSize: 11, fontWeight: 800, color: "#6B6B6B", marginBottom: 8 }}>
                      {txSearched.length === 0 ? `No tables match "${txSearch.trim()}".` : `${txSearched.length} table${txSearched.length === 1 ? "" : "s"} match${txSearched.length === 1 ? "es" : ""} "${txSearch.trim()}"`}
                    </div>
                  )}

                  {/* 🆕 2026-06-12 v3.268 (Khushi) — OPEN / CLEARED tables tabs.
                      OPEN = tables still running (not settled); CLEARED = settled
                      (paid) tables. Tap a tab to see that complete list. */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                    {([
                      { key: "all", label: `ALL (${txRows.length})` },
                      { key: "open", label: `🟡 OPEN (${txOpenCount})` },
                      { key: "cleared", label: `✅ CLEARED (${txClearedCount})` },
                      { key: "voided", label: `🚫 VOIDED BILLS (${txVoidedCount})` },
                      { key: "items_voided", label: `✂️ VOIDED ITEMS (${txItemsVoidedCount})` },
                      { key: "aggregator", label: `📦 AGGREGATOR (${txAggCount})` },
                      { key: "complimentary", label: `🎁 COMP (${txCompCount})` },
                    ] as const).map((t) => {
                      const active = txFilter === t.key;
                      return (
                        <button key={t.key} onClick={() => { setTxFilter(t.key); setTxFull(false); }}
                          style={{ flex: "1 1 30%", minWidth: 92, padding: "9px 6px", borderRadius: 9, border: "2px solid #000", cursor: "pointer",
                            background: active ? "#FF90E8" : "#fff", color: "#000",
                            fontSize: 12, fontWeight: 900, letterSpacing: 0.2, whiteSpace: "nowrap", fontFamily: "'Space Grotesk',sans-serif" }}>
                          {t.label}
                        </button>
                      );
                    })}
                  </div>

                  {txShown.length === 0 && (
                    <div style={{ padding: "16px 8px", textAlign: "center", fontSize: 13, color: "#6B6B6B", fontWeight: 700 }}>
                      {txFilter === "open" ? "No open tables right now."
                        : txFilter === "cleared" ? "No cleared tables yet tonight."
                        : txFilter === "voided" ? "No voided bills tonight."
                        : txFilter === "items_voided" ? "No tables with voided items tonight."
                        : txFilter === "aggregator" ? "No aggregator tables tonight."
                        : txFilter === "complimentary" ? "No complimentary tables tonight."
                        : "No table transactions yet tonight."}
                    </div>
                  )}

                  {txShown.map((row) => {
                    const r = row.r;
                    const open = !!txExpanded[r._docId];
                    const pill = row.isOwnerTab
                      ? { label: "👑 OWNERS TAB", bg: "#7C3AED", fg: "#fff" }
                      : row.isBillDue
                        ? { label: "🧾 BILL DUE · STAFF TAB", bg: "#B45309", fg: "#fff" }
                        : _txStatusPill(row.status, r.paymentMode);
                    return (
                      <div key={r._docId} style={{ border: "1.5px solid #000", borderRadius: 10, marginBottom: 12, overflow: "hidden", borderLeft: open ? "5px solid #FF90E8" : "1.5px solid #000", boxShadow: "3px 3px 0px #000" }}>
                        <button onClick={() => setTxExpanded((m) => ({ ...m, [r._docId]: !m[r._docId] }))}
                          style={{ width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, padding: "12px 14px", background: open ? "#FFEAF7" : "#fff", border: "none", cursor: "pointer" }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 17, fontWeight: 900, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                              🪑 {r.tableId || "—"}{r.customerName ? ` · ${r.customerName}` : ""}
                            </div>
                            <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 700, marginTop: 3 }}>
                              {r.phone || "—"}{r.bookingRef ? ` · ${shortRef(r.bookingRef)}` : ""}
                            </div>
                            {/* 🆕 2026-07-16 (owner) — GST bill number on the card. */}
                            {row.invoiceNumber && (
                              <div style={{ fontSize: 13, color: "#000", fontWeight: 900, marginTop: 2 }}>
                                🧾 {row.invoiceNumber}
                              </div>
                            )}
                            {/* 🆕 2026-07-01 (Khushi) — captain handling this table, so
                                the log shows who is doing what.
                                🆕 2026-07-23 (owner) — split into HANDLED BY (who punched
                                the orders) and SETTLED BY (who collected the money) so
                                the two roles are never confused on one label. */}
                            <div style={{ fontSize: 13, color: "#23A094", fontWeight: 800, marginTop: 2 }}>
                              🧑‍✈️ HANDLED BY: {row.captain || "—"}
                            </div>
                            {row.settledBy && (row.isPaid || row.released) && (
                              <div style={{ fontSize: 13, color: "#7C3AED", fontWeight: 800, marginTop: 2 }}>
                                💰 SETTLED BY: {row.settledBy}
                              </div>
                            )}
                            <div style={{ fontSize: 13, color: "#6B6B6B", marginTop: 2 }}>{_txTime(row.ms)}</div>
                            <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", gap: 5 }}>
                              <span style={{ display: "inline-block", fontSize: 10, fontWeight: 900, letterSpacing: 0.4, padding: "3px 8px", borderRadius: 6, background: pill.bg, color: pill.fg }}>
                                {pill.label}
                              </span>
                              {row.isVoided && (
                                <span style={{ display: "inline-block", fontSize: 10, fontWeight: 900, letterSpacing: 0.4, padding: "3px 8px", borderRadius: 6, background: "#FF5733", color: "#fff" }}>
                                  🚫 VOIDED
                                </span>
                              )}
                              {row.isComp && (
                                <span style={{ display: "inline-block", fontSize: 10, fontWeight: 900, letterSpacing: 0.4, padding: "3px 8px", borderRadius: 6, background: "#FF90E8", color: "#000" }}>
                                  🎁 COMPLIMENTARY
                                </span>
                              )}
                              {row.isAgg && (
                                <span style={{ display: "inline-block", fontSize: 10, fontWeight: 900, letterSpacing: 0.4, padding: "3px 8px", borderRadius: 6, background: "#000", color: "#fff" }}>
                                  📦 AGGREGATOR
                                </span>
                              )}
                              {row.released && (
                                <span title="This table was settled and then RELEASED off the floor. It still counts in the night's takings."
                                  style={{ display: "inline-block", fontSize: 10, fontWeight: 900, letterSpacing: 0.4, padding: "3px 8px", borderRadius: 6, background: "#B45309", color: "#fff" }}>
                                  📤 RELEASED
                                </span>
                              )}
                              {row.override && (
                                <span style={{ display: "inline-block", fontSize: 10, fontWeight: 900, letterSpacing: 0.4, padding: "3px 8px", borderRadius: 6, background: "#7C3AED", color: "#fff" }}>
                                  ⚠ SC WAIVER / ADJUSTED
                                </span>
                              )}
                              {row.inhouseDiscOnAgg && (
                                <span title="Unusual: an in-house discount was applied to an AGGREGATOR booking. The amount collected is below the full menu bill printed for the aggregator."
                                  style={{ display: "inline-block", fontSize: 10, fontWeight: 900, letterSpacing: 0.4, padding: "3px 8px", borderRadius: 6, background: "#FEF3C7", border: "1px solid #B45309", color: "#92400E" }}>
                                  ⚠ IN-HOUSE DISC ON AGGREGATOR
                                </span>
                              )}
                            </div>
                          </div>
                          <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                            <div style={{ fontSize: 11, fontWeight: 800, color: "#6B6B6B", letterSpacing: 0.3 }}>{row.isComp ? "COMP VALUE" : row.estimated ? "EST. BILL" : "BILLED"}</div>
                            <div style={{ fontSize: 22, fontWeight: 900, color: "#000" }}>₹{Math.round(row.isComp ? row.compValue : row.billed)}</div>
                            {row.isComp && <div style={{ fontSize: 10, fontWeight: 800, color: "#C026D3", marginTop: 1 }}>given free · ₹0 collected</div>}
                            <div style={{ fontSize: 13, fontWeight: 800, color: "#23A094", marginTop: 2 }}>{open ? "▲" : "▼ details"}</div>
                          </div>
                        </button>

                        {open && (
                          <div style={{ padding: "12px 14px", background: "#F4F4F0", borderTop: "1.5px solid #000" }}>
                            <div style={{ fontSize: 13, fontWeight: 900, color: "#000", letterSpacing: 0.4, marginBottom: 6 }}>ITEMS ORDERED</div>
                            {row.allItems.length === 0 ? (
                              <div style={{ fontSize: 14, color: "#6B6B6B", fontWeight: 700 }}>No items ordered on this table.</div>
                            ) : (
                              <div style={{ marginBottom: 4 }}>
                                {row.allItems.map((it, i) => (
                                  <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#000", fontWeight: 700, padding: "3px 0" }}>
                                    <span>{it.qty}× {it.n}</span>
                                    <span>₹{Math.round((it.p || 0) * (it.qty || 0))}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                            {/* 🆕 2026-07-06 (Khushi) — VOIDED ITEMS subsection: the KOT
                                items that were struck off this table (recordKotVoid).
                                Shown struck-through + red so on the "VOIDED ITEMS" tab you
                                can SEE exactly what was voided, not just the active items.
                                Display only — never part of the bill math. */}
                            {row.voidedItemsList.length > 0 && (
                              <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed #FF4D4D" }}>
                                <div style={{ fontSize: 13, fontWeight: 900, color: "#B91C1C", letterSpacing: 0.4, marginBottom: 6 }}>✂️ VOIDED ITEMS ({row.voidedItemsList.length})</div>
                                {row.voidedItemsList.map((vi, vi_i) => (
                                  <div key={vi_i} style={{ display: "flex", justifyContent: "space-between", fontSize: 15, fontWeight: 700, color: "#B91C1C", padding: "3px 0" }}>
                                    <span style={{ textDecoration: "line-through" }}>{vi.qty}× {vi.n}{vi.by ? ` · by ${vi.by}` : ""}</span>
                                    <span style={{ textDecoration: "line-through" }}>₹{Math.round((vi.p || 0) * (vi.qty || 0))}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                            <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed #000" }}>
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#3A3A3A", fontWeight: 700, padding: "3px 0" }}>
                                <span>Subtotal</span><span>₹{Math.round(row.subtotal)}</span>
                              </div>
                              {row.discount > 0 && (
                                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#C0392B", fontWeight: 700, padding: "3px 0" }}>
                                  <span>Discount{row.discountPct > 0 ? ` (${row.discountPct}%)` : ""}</span><span>−₹{Math.round(row.discount)}</span>
                                </div>
                              )}
                              {/* 🆕 2026-07-07 (Khushi) — OWNERS rows carry NO SC/GST
                                  (items value only) — hide the two tax lines instead
                                  of printing ₹0s.
                                  🆕 2026-07-09 (Khushi) — NC COMP rows also carry
                                  no SC/GST (comp is items-value only). */}
                              {!row.isOwnerTab && !row.isComp && (
                                <>
                                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#3A3A3A", fontWeight: 700, padding: "3px 0" }}>
                                    <span>Service charge (10%)</span><span>₹{Math.round(row.serviceCharge)}</span>
                                  </div>
                                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#3A3A3A", fontWeight: 700, padding: "3px 0" }}>
                                    <span>GST / tax (5%)</span><span>₹{Math.round(row.tax)}</span>
                                  </div>
                                </>
                              )}
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, fontWeight: 800, color: "#000", marginTop: 6, paddingTop: 6, borderTop: "1px solid #000" }}>
                              <span>{row.isOwnerTab ? "Items value (no GST/SC)" : row.isComp ? "Full price (complimentary)" : row.estimated ? "Estimated bill (not settled)" : "Amount billed"}</span><span>₹{Math.round(row.isComp ? row.compValue : row.billed)}</span>
                            </div>
                            {row.walletPaid > 0 && (
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, fontWeight: 800, color: "#000", marginTop: 4 }}>
                                <span>Wallet redeemed</span><span>₹{Math.round(row.walletPaid)}</span>
                              </div>
                            )}
                            {row.isOwnerTab ? (
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16, fontWeight: 900, color: "#7C3AED", marginTop: 4 }}>
                                <span>👑 Moved to NC owners tab (items value, no GST/SC)</span><span>₹{Math.round(row.billed)}</span>
                              </div>
                            ) : row.isBillDue ? (
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16, fontWeight: 900, color: "#B45309", marginTop: 4 }}>
                                <span>🧾 Moved to staff tab (settle via salary)</span><span>₹{Math.round(row.billed)}</span>
                              </div>
                            ) : row.isPaid && (
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16, fontWeight: 900, color: "#23A094", marginTop: 4 }}>
                                <span>✅ Paid{r.paymentMode ? ` · ${r.paymentMode}` : ""}</span><span>₹{Math.round(row.amountPaid)}</span>
                              </div>
                            )}
                            {/* 🆕 2026-07-15 — 🖨 PRINT SETTLED BILL: reprint the
                                settled bill (same invoice number, DUPLICATE banner).
                                Only for real settled customer bills — hidden for
                                BILL DUE / OWNERS TAB / COMP / voided rows. */}
                            {row.isPaid && !row.isBillDue && !row.isOwnerTab && !row.isComp && !row.isVoided && (
                              <button
                                onClick={() => printSettledBill(row)}
                                disabled={txPrintBusy === r._docId}
                                style={{ width: "100%", marginTop: 10, padding: "12px 8px", borderRadius: 8,
                                  background: txPrintBusy === r._docId ? "#F4F4F0" : "#fff",
                                  border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900,
                                  letterSpacing: 0.3, cursor: txPrintBusy === r._docId ? "wait" : "pointer",
                                  opacity: txPrintBusy === r._docId ? 0.6 : 1, boxShadow: "2px 2px 0px #000" }}>
                                {txPrintBusy === r._docId ? "Printing…" : "🖨 PRINT SETTLED BILL (DUPLICATE)"}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {txFilter === "all" && txRows.length > 10 && (
                    <button onClick={() => setTxFull((v) => !v)}
                      style={{ width: "100%", padding: 12, borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 13, fontWeight: 900, cursor: "pointer", marginTop: 4 }}>
                      {txFull ? "▲ Show latest 10 only" : `▼ View full transactions (${txRows.length})`}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 🍳 2026-05-21 (Khushi) — FOOD READY strip now ONLY renders when the
          Food Ready tab is active. Previously it auto-showed any time food
          was ready, which Khushi felt cluttered the dashboard. The 5th KPI
          tile (green pulse) is the always-visible cue; tap it → strip opens.
          🛟 FALLBACK: in-card green banner + pulsing green ring on the tile
          still fire independently, so captain can't miss ready food even if
          they never tap the Food Ready tab. */}
      {pendingFilter === "ready" && readyGroups.length > 0 && (
        <div style={{ padding: "10px 16px 0" }}>
          <div className="hod-tile-ready"
            style={{
              borderRadius: 12, border: "1.5px solid #23A094",
              background: "linear-gradient(135deg,#E6F5F2,#E6F5F2)",
              padding: "10px 12px",
            }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <div style={{ fontSize: 13, fontWeight: 900, color: "#23A094", letterSpacing: 0.6 }}>
                🍽 FOOD READY · {readyGroups.length} TABLE{readyGroups.length > 1 ? "S" : ""}
              </div>
              <div style={{ fontSize: 10, color: "#23A094", fontWeight: 800, letterSpacing: 0.4 }}>
                OPEN TABLE → ✓ PICKED UP
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {readyGroups.map((g) => {
                const isOpenableTable = !!g.resId && reservations.some((r) => r._docId === g.resId);
                // 🔴 2026-05-25 (Khushi) — Captain MUST be able to clear food-ready
                // rows whose source cover/reservation is gone (e.g. a bar wallet
                // that auto-archived 2 days ago, leaving a zombie KDS doc that
                // nothing in the UI can dismiss). Tap the green ✓ button → all
                // items in this group flip to picked_up via the same Firestore
                // helper bartender uses. 🛟 FALLBACK: any single item write that
                // fails is swallowed by markKDSPickedUp (already try/catch);
                // strip auto-redraws when at least one succeeds.
                const clearGroup = async (e: React.MouseEvent) => {
                  e.stopPropagation();
                  for (const it of g.items) {
                    if (it.id) { try { await markKDSPickedUp(it.id, captainName); } catch {} }
                  }
                };
                return (
                  <div key={g.key}
                    onClick={() => { if (isOpenableTable) setSelectedDocId(g.resId); }}
                    style={{
                      display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8,
                      background: "#E6F5F2", border: "1px solid #23A094",
                      borderRadius: 8, padding: "8px 10px", cursor: isOpenableTable ? "pointer" : "default",
                    }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 900, color: "#6B6B6B", letterSpacing: 0.3 }}>
                        {g.tableLabel}{g.floorLabel ? ` · ${g.floorLabel}` : ""}{g.customerName ? ` · ${g.customerName}` : ""}
                      </div>
                      <div style={{ fontSize: 11, color: "#6B6B6B", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {g.items.map((it) => `${it.itemName} ×${it.qty}`).join(" · ")}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                      {isOpenableTable ? (
                        // 🆕 2026-06-26 (Khushi) — the strip no longer marks PICKED UP
                        // directly; it OPENS the table so the captain confirms pickup
                        // from inside the table card (the "🍽 FOOD READY — GO SERVE"
                        // banner there has the ✓ PICKED UP button). Avoids a captain
                        // clearing the kitchen row without actually opening the table.
                        <button
                          onClick={(e) => { e.stopPropagation(); setSelectedDocId(g.resId); }}
                          title="Open this table to mark the food picked up"
                          style={{
                            background: "#23A094", color: "#fff", border: "2px solid #000",
                            padding: "6px 10px", borderRadius: 6, fontSize: 11, fontWeight: 900,
                            letterSpacing: 0.5, cursor: "pointer", whiteSpace: "nowrap",
                            fontFamily: "'Space Grotesk', sans-serif",
                          }}
                        >OPEN TABLE →</button>
                      ) : (
                        // 🛟 Orphan KDS row (its source table/cover is gone) — no table
                        // to open, so KEEP the direct clear so the captain can still
                        // dismiss a zombie food-ready row.
                        <button
                          onClick={clearGroup}
                          title="Mark this food as picked up — clears the row"
                          style={{
                            background: "#23A094", color: "#fff", border: "2px solid #000",
                            padding: "6px 10px", borderRadius: 6, fontSize: 11, fontWeight: 900,
                            letterSpacing: 0.5, cursor: "pointer", whiteSpace: "nowrap",
                            fontFamily: "'Space Grotesk', sans-serif",
                          }}
                        >✓ PICKED UP</button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}


      <div style={{ padding: "10px 16px 0" }}>
        <button onClick={() => {
          if (isPastDate) { void centeredAlert("PAST NIGHT", "⏪ Can't seat a walk-in on a past night. Switch the date to tonight first.", "error", true); return; }
          setPendingOpenDocId(null); setWalkInPrefill(undefined); setShowWalkIn(true);
        }}
          disabled={isPastDate}
          style={{ width: "100%", padding: 12, borderRadius: 12, background: isPastDate ? "#E5E5E5" : "#F2C744", border: "2px solid #000", color: isPastDate ? "#888" : "#000", fontSize: 16, fontWeight: 800, cursor: isPastDate ? "not-allowed" : "pointer", letterSpacing: 0.5, opacity: isPastDate ? 0.7 : 1 }}>
          🚶 + Seat Walk-In Guest
        </button>
      </div>

      {/* 🆕 2026-05-20 (Khushi) — FLOOR-PLAN dashboard replaces the list. Same
          SVG layout the customer sees on hodclub.in/?book=table. KPI tiles,
          search bar, and Seat Walk-In CTA above remain unchanged. Tap a free
          table = walk-in modal pre-filled. Tap an occupied table = existing
          BookingDetailModal opens (no backend change). */}
      <FloorPlanView
        reservations={reservations}
        customerSearch={pendingFilter ? "" : customerSearch /* KPI filters override search highlighting */}
        pendingFilter={pendingFilter}
        activeWaiterCallTableIds={waiterCallTableIds}
        readyKDSResIds={readyKDSResIds}
        onSelectReservation={(docId) => {
          const clicked = reservations.find(x => x._docId === docId);
          if (!clicked) { setSelectedDocId(docId); return; }
          const siblings = clicked.tableId ? reservations.filter(x =>
            (x.tableId || "").toUpperCase() === clicked.tableId!.toUpperCase() &&
            (x as any).status !== "cancelled"
          ) : [];
          if (siblings.length > 1) {
            setTableSlotPick({ tableId: clicked.tableId!.toUpperCase(), slots: siblings });
          } else {
            setSelectedDocId(docId);
          }
        }}
        onSelectFreeTable={(tableId) => {
          if (isPastDate) { void centeredAlert("PAST NIGHT", "⏪ Can't seat a walk-in on a past night. Switch the date to tonight first.", "error", true); return; }
          setPendingOpenDocId(null); setWalkInPrefill(tableId); setShowWalkIn(true);
        }}
        focusFloorKey={focusFloorKey}
        focusModeOn={focusMode}
        tabletFloorLabel={tabletFloor ? (tabletFloor === "ground" ? "GROUND" : tabletFloor === "first" ? "DINING" : "ROOFTOP") : null}
        onToggleFocusMode={toggleFocusMode}
      />

      {showWalkIn && (
        <WalkInModal captainName={captainName}
          existingTables={allTableIds}
          allReservations={allReservations}
          isPastDate={isPastDate}
          isFutureDate={date > getOperationalNightStr()}
          prefillTable={walkInPrefill}
          onCreated={(docId) => { pendingOpenDeadlineRef.current = Date.now() + 6000; setPendingOpenDocId(docId); }}
          onClose={() => { setShowWalkIn(false); setWalkInPrefill(undefined); }} />
      )}

      {/* 🆕 2026-06-23 — Multi-slot picker: shown when captain taps a table that
          has ≥2 non-cancelled bookings for different time slots tonight. */}
      {tableSlotPick && (() => {
        // Helper: format any time to 12h "3:15 PM"
        const fmtSlotTime = (t?: string): string => {
          if (!t) return "—";
          const m12 = t.match(/^(\d+):(\d+)\s*(AM|PM)$/i);
          if (m12) return `${m12[1]}:${m12[2]} ${m12[3].toUpperCase()}`;
          const m24 = t.match(/^(\d{1,2}):(\d{2})$/);
          if (!m24) return t;
          let h = parseInt(m24[1]); const min = parseInt(m24[2]);
          const period = h >= 12 ? "PM" : "AM";
          if (h > 12) h -= 12; if (h === 0) h = 12;
          return `${h}:${String(min).padStart(2, "0")} ${period}`;
        };
        const toMinSlot = (t?: string) => {
          if (!t) return 9999;
          const m12 = t.match(/(\d+):(\d+)\s*(AM|PM)/i);
          if (m12) {
            let h = parseInt(m12[1]); const min = parseInt(m12[2]); const pm = m12[3].toUpperCase() === "PM";
            if (pm && h !== 12) h += 12; if (!pm && h === 12) h = 0;
            return h * 60 + min;
          }
          const m24 = t.match(/^(\d{1,2}):(\d{2})$/);
          if (m24) return parseInt(m24[1]) * 60 + parseInt(m24[2]);
          return 9999;
        };
        const sorted = tableSlotPick.slots.slice().sort((a, b) => toMinSlot(a.arrivalTime) - toMinSlot(b.arrivalTime));
        return (
          <div
            onClick={(e) => { if (e.target === e.currentTarget) setTableSlotPick(null); }}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 9000, display: "flex", alignItems: "center", justifyContent: "center", padding: "20px 16px" }}>
            {/* Centered card — avoids safe-area bottom-crop */}
            <div style={{ background: "#fff", borderRadius: 20, border: "2.5px solid #000", width: "100%", maxWidth: 500, display: "flex", flexDirection: "column", maxHeight: "calc(100vh - 40px)", overflow: "hidden" }}>
              {/* Header */}
              <div style={{ padding: "18px 20px 14px", borderBottom: "2px solid #000", display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexShrink: 0 }}>
                <div>
                  <div style={{ fontWeight: 900, fontSize: 21, color: "#000" }}>🪑 Table {tableSlotPick.tableId}</div>
                  <div style={{ fontWeight: 700, fontSize: 13, color: "#666", marginTop: 3 }}>{sorted.length} BOOKINGS TONIGHT · tap a row to open</div>
                </div>
                <button onClick={() => setTableSlotPick(null)} style={{ marginLeft: 12, background: "#F0F0F0", border: "2px solid #000", borderRadius: 10, width: 36, height: 36, fontSize: 18, cursor: "pointer", fontWeight: 900, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>✕</button>
              </div>
              {/* Scrollable rows — overscrollBehavior contains scroll within this div */}
              <div style={{ overflowY: "auto", flex: 1, overscrollBehavior: "contain" } as React.CSSProperties}>
                {sorted.map((slot, idx) => {
                  const name = (slot as any).customerName || (slot as any).name || "Guest";
                  const rawRef = (slot as any).bookingRef || slot._docId.slice(-6).toUpperCase();
                  const cleanRef = rawRef.replace(/-\d{8}-\d{4}$/, "").replace(/-\d{8}$/, "");
                  const displayTime = fmtSlotTime(slot.arrivalTime);
                  const isArrived = !!(slot.actualArrivalTime || (slot as any).hasLinkedCover);
                  const hasBill = slot.paymentStatus === "bill_requested";
                  const hasOrders = (slot.tabRounds || []).length > 0;
                  let statusLabel = "PENDING";
                  let statusBg = "#F3F3F3"; let statusBorder = "#CCC"; let statusTxt = "#555";
                  if (hasBill) { statusLabel = "BILL DUE"; statusBg = "#FEE2E2"; statusBorder = "#DC2626"; statusTxt = "#DC2626"; }
                  else if (hasOrders) { statusLabel = "ORDERING"; statusBg = "#FEF3C7"; statusBorder = "#D97706"; statusTxt = "#D97706"; }
                  else if (isArrived) { statusLabel = "ARRIVED"; statusBg = "#D1FAE5"; statusBorder = "#059669"; statusTxt = "#059669"; }
                  return (
                    <button key={slot._docId}
                      onClick={() => { setTableSlotPick(null); setSelectedDocId(slot._docId); }}
                      style={{ display: "flex", alignItems: "center", width: "100%", padding: "15px 20px", background: "transparent", borderLeft: "none", borderRight: "none", borderTop: "none", borderBottom: idx < sorted.length - 1 ? "1.5px solid #EBEBEB" : "none", cursor: "pointer", textAlign: "left", gap: 14 }}>
                      <div style={{ minWidth: 76, background: "#FF90B3", border: "2px solid #000", borderRadius: 10, padding: "7px 6px", textAlign: "center", fontWeight: 900, fontSize: 13, color: "#000", flexShrink: 0 }}>{displayTime}</div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 900, fontSize: 16, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{name}</div>
                        <div style={{ fontWeight: 700, fontSize: 12, color: "#777", marginTop: 2 }}>REF: {cleanRef}</div>
                      </div>
                      <div style={{ fontWeight: 800, fontSize: 11, color: statusTxt, background: statusBg, border: `1.5px solid ${statusBorder}`, borderRadius: 8, padding: "4px 9px", whiteSpace: "nowrap", flexShrink: 0 }}>{statusLabel}</div>
                      <span style={{ color: "#CCC", fontSize: 20, flexShrink: 0 }}>›</span>
                    </button>
                  );
                })}
              </div>
              {/* Footer: + Add New Slot + Close */}
              <div style={{ padding: "14px 20px 18px", borderTop: "2px solid #000", display: "flex", flexDirection: "column", gap: 10, flexShrink: 0 }}>
                {!isPastDate && (
                  <button
                    onClick={() => { setTableSlotPick(null); setWalkInPrefill(tableSlotPick!.tableId); setShowWalkIn(true); }}
                    style={{ width: "100%", padding: "13px", borderRadius: 12, background: "#FF90B3", border: "2.5px solid #000", color: "#000", fontSize: 15, fontWeight: 900, cursor: "pointer", letterSpacing: 0.3 }}>
                    + NEW BOOKING FOR THIS TABLE
                  </button>
                )}
                <button onClick={() => setTableSlotPick(null)}
                  style={{ width: "100%", padding: "12px", borderRadius: 12, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 15, fontWeight: 800, cursor: "pointer" }}>
                  CLOSE
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {selectedDocId && (() => {
        // 🆕 2026-06-25 — fall back to allReservations so a SETTLE BILL tab tap on
        // an OFF-floor table (the floor-scoped `reservations` may not hold it)
        // still opens its card instead of silently closing.
        let sel = reservations.find((x) => x._docId === selectedDocId)
          || allReservations.find((x) => x._docId === selectedDocId);
        if (!sel) { setSelectedDocId(null); return null; }
        // 🆕 2026-07-20 — CORPORATE GROUP: tapping a HOLD table (extra table of
        // a corporate booking) opens the MASTER booking instead. All orders and
        // billing live on the master, so the whole group acts as ONE table no
        // matter which of its tables the captain taps.
        if ((sel as any).isGroupHold && (sel as any).groupRef) {
          const master = allReservations.find((x) => x._docId === (sel as any).groupRef)
            || reservations.find((x) => x._docId === (sel as any).groupRef);
          if (master) sel = master;
        }
        return (
          <BookingDetailModal
            r={sel}
            captainName={captainName}
            playAlert={playAlert}
            existingTables={allTableIds}
            allReservations={allReservations}
            isPastDate={isPastDate}
            canSettle={canSettle}
            canWalletScan={canWalletScan}
            onClose={() => setSelectedDocId(null)}
            onSeatAnother={(tableId) => { setSelectedDocId(null); setPendingOpenDocId(null); setWalkInPrefill(tableId); setShowWalkIn(true); }}
          />
        );
      })()}
    </div>
  );
}

export default function CaptainMode() {
  const { isLoggedIn, currentStaff, hasRole, activeMode } = useStaff();
  // 🆕 2026-12-09 — keep peak config + server clock warm for KOT/Bill markers.
  useEffect(() => { ensurePeakPricingWarm(); startServerClock(); }, []);
  const [captainName, setCaptainName] = useState<string | null>(null);

  const handleLogin = (name: string) => {
    setCaptainName(name);
  };

  // 🔴 2026-05-25 (code review fix) — Force local logout whenever the global
  // staff session is cleared (idle-lock 5-wrong, manual logout, 10hr expiry,
  // OR mode-picker switches away from captain). Without this, the dashboard
  // remained reachable from stale local state. Belt-and-suspenders security.
  useEffect(() => {
    if (!captainName) return;
    // 🆕 2026-07-06 (Khushi) — bartender role admitted (CAPTAIN ⇄ BAR switch).
    const stillCaptain = isLoggedIn && currentStaff && hasRole("captain", "bartender") && (!activeMode || activeMode === "captain");
    if (!stillCaptain) {
      sessionStorage.removeItem("hod_captain_auth");
      sessionStorage.removeItem("hod_captain_name");
      setCaptainName(null);
    }
  }, [isLoggedIn, currentStaff, hasRole, activeMode, captainName]);

  if (!captainName) return <CaptainLogin onLogin={handleLogin} />;
  return <CaptainDashboard captainName={captainName} />;
}
