import {SignatureCombos,NyePicker,nyeLive,validNyeDraft} from "./NyePicker";
import { incompleteCombo, comboCorrection } from "@/lib/signature-order";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "wouter";
import { useStaff } from "@/lib/staff-context";
import { StaffLogin } from "@/components/StaffLogin";
import {
  sha256, searchCovers, searchBookingsAndGuestlist, subscribeToCover, rechargeCover, recordPendingDirectPayment, activateCoverOrder, parkBarOrder, subscribeBarParkedCovers, healBarParkedFlag,
  logBarSession, printKOT, printBill, recordWalletBillPrint, voidWalletBill, voidWalletRound, printBillVoid, printKOTVoid,
  recordPendingPaymentScreenshot,
  getCoverByRef, computeHodBreakdown, computeHodBreakdownAdjusted, computeCumulativeBreakdownFromRounds, setCoverBillDiscount, updatePreparingRoundItems, createBarWalkinCover, moveParkedOrderToNewWalkin, allocateInvoiceNumber, allocateNcInvoiceNumber,
  coverDocIdFor, subscribeToCoversForNight, subscribeToBookingsForNights, sumPaidEntryCollected, type HodBooking, getTabletFloor, setTabletFloor,
  // Listen for KDS ready-bumps so bartender can run the pass.
  subscribeToReadyKDSItems, markKDSPickedUp, type HodKDSItem,
  type HodCover, type HodOrderItem, type TabletFloor, tableFloorForIdOrNull, type HodGuestSearchHit, type HodTransaction, type HodTabRound,
  type HodTableReservation,
  // 2026-06-14 — Live menu categories (admin Menu CRM): filter Bar picker to live-cat items (with category discount); fail-open when none live.
  subscribeToLiveMenuCategories, filterMenuByLiveCategories, type MenuCategory,
} from "@/lib/firestore-hod";
import { normalizeBarPrintFloor } from "@/lib/kot-routing";
import { db } from "@/lib/firebase";
import { doc as fsDoc, getDoc as fsGetDoc, collection as fsCollection, query as fsQuery, where as fsWhere, limit as fsLimit, getDocs as fsGetDocs } from "firebase/firestore";
import { getOperationalNightStr, effectiveExpiryMs, zeroTenderMix, tenderMixTotal, addCoverTender, addCoverDirectTender, bucketTender, TENDER_BUCKETS, TENDER_LABELS } from "@/lib/utils-pos";
import { centeredPinPrompt, centeredAlert, centeredConfirm, centeredTextPrompt, closeOnBackdrop, centeredBusy } from "@/lib/centered-ui";
import { getManagerDiscountOtp, getManagerApprovalOtp, MANAGER_APPROVAL_WHATSAPP_OTP, OTP_OFF, clearManagerDiscountOtp, verifyManagerDiscountOtp, type OtpContext } from "@/lib/manager-otp";
import { checkManagerPin } from "@/lib/manager-pin";
import {
  getNextToken, createBillDue, appendBillDue, subscribeBillDue, fetchBillDueForNight, clearBillDue, sendBillDueNotice,
  computeNcBill,
  // 🆕 2026-06-30 — NC rework (3 kinds: comp / billdue / owner)
  NC_COMP_CAP, computeItemSubtotal, computeChargeBill, checkCompCap,
  upsertOpenBillDueRound, upsertOpenOwnerRound, addBillDuePayment, waiveOwnerBillDue, subscribeOpenNc, stampBillDueRoundInvoice,
  type BillDueDoc, type BillDueItem, type NcRole, type NcPaymentMethod, type NcKind,
} from "@/lib/bill-due";
// 🆕 2026-07-23 (owner: "GST must be 100% even if network is down") — bill
// record write-ahead journal: persists every round-bill record on-device
// before the Firestore txn, retries until confirmed, idempotent via printId.
import { mintPrintId, journalBillRecord, clearJournaledBill, flushBillJournal, startBillJournalFlusher, subscribeBillJournal } from "@/lib/bill-journal";
import { startPosBillJournalFlusher } from "@/lib/pos-bill-journal";
import { physicalFloorLabel } from "@/lib/itemwise-floor";
// 🔄 2026-05-25 (Khushi) — WaiterCallBanner removed from BarMode. Bartender
// should ONLY see food-ready KDS popups (already wired below), NOT
// floor-customer "Call Waiter" pings — those are for captains only.
// import { WaiterCallBanner } from "@/components/WaiterCallBanner";

// Bar approvals use WhatsApp OTP or the server-side manager verifier. No
// fallback approval credential is embedded in the client.

/** 🆕 2026-06-26 (Khushi) — Manager approval for a BAR discount via a one-time
 *  WhatsApp OTP (server-minted, 10-min, single-use). The captain/bartender
 *  enters the code OR a server-verified Manager PIN. Mirrors CaptainMode's
 *  requireManagerApproval. Returns true only on a confirmed OTP or PIN.
 *  Fail-open: a stalled/failed send never blocks — it shows the "use the PIN"
 *  message instead. */
async function requireBarManagerApproval(reason: string, ctx: OtpContext): Promise<boolean> {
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
    ? `📲 A 6-digit code was sent to the manager's WhatsApp.\nEnter the CODE below to approve.\n\n`
    : MANAGER_APPROVAL_WHATSAPP_OTP
      ? `⚠️ Couldn't send the WhatsApp code (network).\nEnter the Manager PIN to approve.\n\n`
      : `🔐 Enter the Manager PIN to approve.\n\n`;
  let verifiedViaOtp = false;
  const entered = await centeredPinPrompt(head + reason, true, async (val) => {
    const v = (val || "").trim();
    if (!v) return false;
    // 🆕 2026-06-26 (Khushi choice B) — the Manager PIN is a BACKUP that only
    // works when the WhatsApp OTP could NOT be sent. If the code was delivered
    // (sent), only the OTP approves; the PIN is rejected so it can't bypass it.
    if (!sent && await checkManagerPin(v)) return true;
    // Otherwise verify the OTP server-side (single-use, 10-min expiry).
    if (otp.otpId) {
      const closeVerifyBusy = centeredBusy("🔐 Verifying code…\n\nPlease wait.", true);
      let okv = false;
      try {
        okv = await verifyManagerDiscountOtp(otp.otpId, v);
      } finally {
        closeVerifyBusy();
      }
      if (okv) { clearManagerDiscountOtp(ctx); verifiedViaOtp = true; }
      return okv;
    }
    return false;
  });
  if (entered && verifiedViaOtp) {
    await centeredAlert(
      "OTP VERIFIED",
      "Manager approval confirmed.\n\nThe discount is now applied.",
      "success",
      true,
    );
  }
  return !!entered;
}

// 🆕 2026-06-26 (Khushi) — Bar Mode discount UI is BACK ON, now gated by the
// Manager-WhatsApp-OTP flow with server-side manager fallback.
// instead of a standalone PIN. Presets are capped at 50% and the old >50%
// CUSTOM-PIN path was removed. Wallet-bill discounts persist to
// walletBillPrintLog.discount and surface in the Bar report DISCOUNT box.
const SHOW_BAR_DISCOUNT = true;

const BAR_BILL_VOID_REASONS: string[] = [
  "CUSTOMER REFUSED TO PAY",
  "DRINK POURED WRONG",
  "FOOD/DRINK QUALITY ISSUE",
  "SERVICE COMPLAINT",
  "DUPLICATE BILL — REPRINT ERROR",
  "WALKED OUT",
  "COMP — MGMT DISCRETION",
  "OTHER",
];

/** V3 2026-05-11 — VoidWalletBillModal: Bar-side counterpart of CaptainMode's
 *  VoidBillModal. Refunds ALL activated rounds back into the wallet balance.
 *  Manager PIN gated. Renders refund amount prominently so the manager
 *  understands exactly how much ₹ is going back to the customer's wallet. */
function VoidWalletBillModal({ tableId, customerName, refundAmount, walletBalance, onCancel, onConfirm, title, blurb, amountLabel, confirmLabel, refundChoice }: {
  tableId: string;
  customerName: string;
  refundAmount: number;
  walletBalance: number;
  onCancel: () => void;
  onConfirm: (data: { pin: string; reason: string; notes: string; refund: boolean }) => Promise<void>;
  /** 🆕 2026-07-03 — optional overrides so the SAME modal serves per-ROUND voids. */
  title?: string;
  blurb?: string;
  amountLabel?: string;
  confirmLabel?: string;
  /** 🆕 2026-07-03 (live incident) — show a REFUND ON/OFF choice. Duplicate
      punches must be voidable WITHOUT crediting the wallet (the guest never
      loaded that money — refunding mints phantom balance). Default OFF
      (no-refund) when shown; hidden = always refund (old behaviour). */
  refundChoice?: boolean;
}) {
  const [pin, setPin] = useState("");
  const [reason, setReason] = useState(BAR_BILL_VOID_REASONS[0]);
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [refund, setRefund] = useState(false);
  const submit = async () => {
    setErr("");
    if (pin.length !== 4) { setErr("Enter 4-digit Manager PIN."); return; }
    if (reason === "OTHER" && !notes.trim()) { setErr("Notes required when reason is OTHER."); return; }
    setBusy(true);
    try { await onConfirm({ pin, reason, notes: notes.trim(), refund: refundChoice ? refund : true }); }
    catch (e: unknown) { setErr(e instanceof Error ? e.message : "Failed to void bill."); setBusy(false); }
  };
  return (
    <div onClick={closeOnBackdrop(onCancel)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.85)", zIndex: 10000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 460, background: "#fff", border: "2px solid #000", borderRadius: 14, padding: 20, color: "#000" }}>
        <div style={{ fontSize: 17, fontWeight: 900, color: "#FF5733", marginBottom: 6 }}>{title || "🚫 VOID WALLET BILL"}</div>
        <div style={{ fontSize: 12, color: "#6B6B6B", marginBottom: 10 }}>
          {blurb || "Cancels every activated round on this bill. Use ONLY when the bill must be undone (refused / wrong drink / quality / printer mistake). Audit trail captured."}
        </div>
        <div style={{ background: "#FF5733", border: "2px solid #000", borderRadius: 10, padding: 12, marginBottom: 12 }}>
          <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4 }}>WALLET / CUSTOMER</div>
          <div style={{ fontSize: 14, fontWeight: 800, color: "#000", marginBottom: 8 }}>{tableId || "WALLET"} · {customerName || "—"}</div>
          <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4 }}>{amountLabel || "BILL AMOUNT TO VOID"}</div>
          <div style={{ fontSize: 22, fontWeight: 900, color: "#FF5733" }}>₹{Math.round(refundAmount).toLocaleString("en-IN")}</div>
        </div>
        {refundChoice && (
          <div onClick={() => setRefund((v) => !v)}
            style={{ display: "flex", alignItems: "center", gap: 10, background: refund ? "#FFF7E6" : "#F4F4F0", border: "2px solid #000", borderRadius: 10, padding: "10px 12px", marginBottom: 12, cursor: "pointer" }}>
            <div style={{ width: 22, height: 22, borderRadius: 6, border: "2px solid #000", background: refund ? "#F2C744" : "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, fontWeight: 900, color: "#000", flexShrink: 0 }}>
              {refund ? "✓" : ""}
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 900, color: "#000" }}>
                {refund ? "💰 REFUND ₹" + Math.round(refundAmount).toLocaleString("en-IN") + " TO WALLET" : "🚫 NO REFUND — just remove the round"}
              </div>
              <div style={{ fontSize: 11, color: "#6B6B6B" }}>
                {refund
                  ? "Amount goes back into the wallet balance (guest genuinely paid for this round)."
                  : "Duplicate / mistake punch — the guest never paid for it, so nothing is credited."}
              </div>
            </div>
          </div>
        )}
        <label style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4, display: "block" }}>REASON</label>
        <select value={reason} onChange={(e) => setReason(e.target.value)}
          style={{ width: "100%", padding: "10px 12px", borderRadius: 10, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 13, marginBottom: 12, boxSizing: "border-box" }}>
          {BAR_BILL_VOID_REASONS.map((r) => <option key={r} value={r} style={{ background: "#fff" }}>{r}</option>)}
        </select>
        <label style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4, display: "block" }}>
          NOTES {reason === "OTHER" ? "(REQUIRED)" : "(OPTIONAL)"}
        </label>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2}
          placeholder="What happened? (Stored in audit trail.)"
          style={{ width: "100%", padding: "10px 12px", borderRadius: 10, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 13, marginBottom: 12, boxSizing: "border-box", resize: "vertical" }} />
        <label style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4, display: "block" }}>MANAGER PIN</label>
        <input type="password" inputMode="numeric" pattern="[0-9]*" maxLength={4}
          value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
          style={{ width: "100%", padding: "12px 14px", borderRadius: 10, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 18, letterSpacing: 8, textAlign: "center", outline: "none", marginBottom: 12, boxSizing: "border-box" }} />
        {err && <div style={{ fontSize: 12, color: "#FF5733", marginBottom: 10, textAlign: "center" }}>{err}</div>}
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={onCancel} disabled={busy}
            style={{ flex: 1, padding: 12, borderRadius: 10, background: "transparent", border: "2px solid #000", color: "#6B6B6B", fontSize: 13, fontWeight: 700, cursor: busy ? "not-allowed" : "pointer" }}>
            Cancel
          </button>
          <button onClick={submit} disabled={busy}
            style={{ flex: 1.4, padding: 12, borderRadius: 10, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 13, fontWeight: 900, cursor: busy ? "not-allowed" : "pointer" }}>
            {busy ? "Voiding..." : (confirmLabel || "🚫 CONFIRM VOID BILL")}
          </button>
        </div>
      </div>
    </div>
  );
}
import { subscribeToMenuOverrides } from "@/lib/firestore";
import { QrScanner } from "@/components/QrScanner";
import FixPaymentModal from "@/components/FixPaymentModal";

// Min gap between two wallet-bill prints. Below this, bartender gets a confirm
// prompt — prevents double-print fraud / paper waste from accidental re-tap.
const WALLET_BILL_DEBOUNCE_MS = 15_000;
// The bartender picker reads the EFFECTIVE menu via useEffectiveMenu() — the
// editable Menu Editor (venueMenu) merged over the auto-generated static
// baseline (hod-menu.ts, itself derived from admin.html HOD_FOOD_MENU +
// HOD_BAR_MENU). So a price/OOS/new item Khushi sets in the Menu Editor shows
// here too, and prices ALWAYS match what the customer was shown / charged. Each
// component below binds it to a local `MENU_ITEMS` const. Do NOT import the
// legacy menu-data.ts enum — its prices drift from production.
import { useEffectiveMenu } from "@/lib/use-effective-menu";
import { usePeakPricing } from "@/lib/use-peak-pricing";
import { ensurePeakPricingWarm } from "@/lib/firestore";
import { startServerClock } from "@/lib/server-clock";
import type { MenuItem, MenuOverride } from "@/lib/types";

/** Map a MenuItem to its HOD wallet tax class. Only the "food" group is taxable. */
const taxClassFor = (m: { group: string }): "food" | "drink" => (m.group === "food" ? "food" : "drink");

const GROUP_LABELS: Record<string, string> = {
  spirits: "🥃 Spirits",
  "beer-wine": "🍺 Beer & Wine",
  cocktails: "🍹 Cocktails",
  soft: "🥤 Soft Drinks",
  food: "🍽️ Food",
};
const GROUP_ORDER = ["spirits", "beer-wine", "cocktails", "soft", "food"];
// 🆕 Captain-match: ADD-ORDER category tabs are white-outlined boxes that
// prefill their brand tint ONLY when selected (mirrors CaptainMode's
// FOOD/LIQUOR/NAB/SMOKE tabs). Contrast rule: light/gold bg → #000 text,
// teal/blue/red bg → #fff text.
const BAR_GROUP_TINT: Record<string, { bg: string; fg: string }> = {
  spirits: { bg: "#F2C744", fg: "#000" },
  "beer-wine": { bg: "#60A5FA", fg: "#fff" },
  cocktails: { bg: "#FF90E8", fg: "#000" },
  soft: { bg: "#23A094", fg: "#fff" },
  food: { bg: "#FF5733", fg: "#fff" },
};

interface CartItem {
  v?:boolean;
  nyeKitchen?:HodOrderItem['nyeKitchen'];
  nyePrep?:HodOrderItem['nyePrep'];
  nyeBar?:HodOrderItem['nyeBar'];
  nyeFixed?:boolean;
  nyeRouteSource?:string;
  n: string;
  p: number;
  qty: number;
  cat: string;
  menuId: string;
  isVeg?: boolean;
  t: "food" | "drink";
  // 🆕 2026-07-03 (Khushi — kitchen: "particular items need individual note").
  // Optional PER-ITEM kitchen note ("extra spicy"), typed in the PENDING ORDER
  // card. Threads cart → doActivate items → activateCoverOrder round items →
  // printKOT (paper) + writeKDSItemsFromKOT (KDS) — all already carry it.note.
  note?: string;
  // 🆕 2026-06-15 — alcohol flag (GST-exempt). MUST be carried into every tax
  // computation: alcohol pays SC but NO GST, non-alcoholic drinks pay BOTH.
  // Omitting this made the bar treat every non-food item as alcohol (no GST),
  // so a soft drink/mocktail bill came out ~₹21 LOWER than the customer wallet.
  alc?: boolean;
}

// 🆕 2026-05-25 (Khushi) — Bar login now uses unified per-staff `StaffLogin`
// (HOD ID + 4-digit PIN). Wrapper bridges `currentStaff.name` → existing
// `staffName` state in BarMain so the rest of BarMode stays untouched.
// `bartender` role is allowed; admin implicitly allowed via hasRole().
function BarLogin({ onLogin }: { onLogin: (staff: string) => void }) {
  const { currentStaff, isLoggedIn, hasRole, activeMode, needsModePicker } = useStaff();
  useEffect(() => {
    if (!isLoggedIn || !currentStaff || needsModePicker) return;
    if (!hasRole("bartender")) return;
    if (activeMode && activeMode !== "bartender") return;
    logBarSession(currentStaff.name).catch(() => {});
    sessionStorage.setItem("hod_bar_staff", currentStaff.name);
    onLogin(currentStaff.name);
  }, [isLoggedIn, currentStaff, hasRole, activeMode, needsModePicker, onLogin]);
  return <StaffLogin allowedRoles={["bartender"]} title="BAR LOGIN" emoji="🍸" />;
}

// v3.114 — In-app discount picker. Quick-chip grid (0/10/20/30/40/50%) + custom %
// input. Above 50% reveals Manager PIN field (validated via BAR_MANAGER_HASH).
// No browser popups. Fail-open: Cancel always closes without changing state.
function DiscountModal({ current, onApply, onClose }: {
  current: number; onApply: (pct: number) => void; onClose: () => void;
}) {
  const [pctStr, setPctStr] = useState(String(current));
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const pct = Math.max(0, Math.min(100, parseFloat(pctStr) || 0));
  // 🆕 2026-06-24 (Khushi) — ANY non-zero discount now requires the Manager PIN
  // (was: only > 50%). Setting 0% (removing a discount) never needs a PIN.
  const needsMgr = pct > 0;
  const handleApply = async () => {
    setErr("");
    if (pct < 0 || pct > 100) { setErr("ENTER A % BETWEEN 0 AND 100"); return; }
    if (!needsMgr) { onApply(pct); return; }
    if (pin.length !== 4) { setErr("ENTER 4-DIGIT MANAGER PIN"); return; }
    setBusy(true);
    const okPin = await checkManagerPin(pin);
    setBusy(false);
    if (!okPin) { setErr("WRONG MANAGER PIN"); setPin(""); return; }
    onApply(pct);
  };
  return (
    <div onClick={closeOnBackdrop(onClose)}
      style={{ position: "fixed", inset: 0, background: "rgba(3,3,5,.85)", zIndex: 100000, display: "flex", justifyContent: "center", alignItems: "center", padding: 16, backdropFilter: "blur(3px)", fontFamily: "'Space Grotesk',sans-serif" }}>
      <div onClick={(e) => e.stopPropagation()}
        style={{ width: "100%", maxWidth: 420, background: "#fff", border: "2px solid #000", borderRadius: 18, padding: 22, position: "relative", boxShadow: "none", color: "#000" }}>
        <button onClick={onClose} title="Close"
          style={{ position: "absolute", top: 12, right: 14, width: 36, height: 36, borderRadius: 10, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 22, cursor: "pointer", lineHeight: 1, padding: 0, fontWeight: 900 }}>×</button>
        <div style={{ fontSize: 20, fontWeight: 900, color: "#000", marginBottom: 14, paddingRight: 42, letterSpacing: .5 }}>
          🏷️ APPLY DISCOUNT
        </div>
        <div style={{ fontSize: 12, color: "#6B6B6B", marginBottom: 14, fontWeight: 700, letterSpacing: .3 }}>
          ANY DISCOUNT REQUIRES MANAGER PIN
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 14 }}>
          {[0, 10, 20, 30, 40, 50].map((q) => {
            const sel = pct === q;
            return (
              <button key={q} onClick={() => { setPctStr(String(q)); setPin(""); setErr(""); }}
                style={{ padding: "14px 6px", borderRadius: 10, fontSize: 18, fontWeight: 900, cursor: "pointer",
                  background: sel ? "#FF90E8" : "#F4F4F0",
                  border: "2px solid #000",
                  color: sel ? "#000" : "#6B6B6B" }}>
                {q}%
              </button>
            );
          })}
        </div>
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6 }}>OR ENTER CUSTOM %</div>
          <div style={{ display: "flex", alignItems: "center", background: "#fff", border: "2px solid #000", borderRadius: 12, padding: "4px 14px" }}>
            <input type="number" value={pctStr} onChange={(e) => { setPctStr(e.target.value); setErr(""); if (!(parseFloat(e.target.value) > 0)) setPin(""); }} placeholder="0"
              style={{ flex: 1, background: "transparent", border: "none", padding: "12px 0", color: "#000", fontSize: 26, fontWeight: 900, outline: "none", minWidth: 0 }} />
            <span style={{ fontSize: 26, fontWeight: 900, color: "#000", marginLeft: 6 }}>%</span>
          </div>
        </div>
        {needsMgr && (
          <div style={{ marginBottom: 14, background: "#FF5733", border: "2px solid #000", borderRadius: 12, padding: 14 }}>
            {/* 🆕 2026-06-24 (Khushi) — label was #FF5733 text on a #FF5733 box
                (invisible — "red screen with no text"). Now bold WHITE on red so
                the instruction is clear the moment the banner appears. */}
            <div style={{ fontSize: 14, fontWeight: 900, color: "#fff", letterSpacing: .4, marginBottom: 8, lineHeight: 1.3 }}>
              🔒 ENTER MANAGER PIN TO APPLY {pct}% DISCOUNT
            </div>
            <input type="text" inputMode="numeric" pattern="[0-9]*" maxLength={4}
              value={pin} onChange={(e) => { setPin(e.target.value.replace(/\D/g, "").slice(0, 4)); setErr(""); }}
              placeholder="• • • •"
              style={{ width: "100%", boxSizing: "border-box", padding: "14px 12px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 22, letterSpacing: 12, textAlign: "center", outline: "none", fontWeight: 900, ...({ WebkitTextSecurity: "disc", textSecurity: "disc" } as React.CSSProperties) }} />
          </div>
        )}
        {err && <div style={{ fontSize: 13, color: "#FF5733", marginBottom: 10, textAlign: "center", fontWeight: 800 }}>{err}</div>}
        <div style={{ display: "flex", gap: 10 }}>
          <button onClick={onClose} disabled={busy}
            style={{ flex: 1, padding: "14px 10px", borderRadius: 12, background: "transparent", border: "2px solid #000", color: "#6B6B6B", fontSize: 14, fontWeight: 800, cursor: busy ? "not-allowed" : "pointer", letterSpacing: .5 }}>
            CANCEL
          </button>
          <button onClick={handleApply} disabled={busy}
            style={{ flex: 1.6, padding: "14px 10px", borderRadius: 12, background: busy ? "#FF90E8" : "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 15, fontWeight: 900, cursor: busy ? "not-allowed" : "pointer", letterSpacing: .5, boxShadow: "none"}}>
            {busy ? "..." : `✓ APPLY ${pct}%`}
          </button>
        </div>
      </div>
    </div>
  );
}

function WalletOverlay({ cover, staffName, onClose, openNonce, onSwitchCover }: {
  cover: HodCover; staffName: string; onClose: () => void; openNonce?: number;
  /** 🆕 2026-08-09 — shared-walk-in rescue: rebind this overlay to a freshly
   *  minted walk-in after the cashier's pending order was moved onto it. */
  onSwitchCover?: (cv: HodCover) => void;
  // (PARK & NEXT v2) — no onParked callback needed: the bar-home parked strip
  // is now fed live by subscribeBarParkedCovers (barParked flag on the cover).
}) {
  const [cv, setCv] = useState<HodCover>(cover);
  const [cart, setCart] = useState<Record<string, CartItem>>({});
  // Effective ordering menu = Menu Editor (venueMenu) merged over static baseline.
  const MENU_ITEMS = useEffectiveMenu();
  // 🔴 2026-05-09 — Admin → Menu live OOS + discount sync. Keyed by slug(name).
  const [menuOverrides, setMenuOverrides] = useState<Record<string, MenuOverride>>({});
  useEffect(() => subscribeToMenuOverrides(setMenuOverrides), []);
  // 2026-06-14 — Live menu categories (admin Menu CRM). 1+ live category → picker shows ONLY
  // those items (with category discount). None live → fail-open to full menu. Mirrors Captain.
  const [liveCategories, setLiveCategories] = useState<MenuCategory[]>([]);
  useEffect(() => subscribeToLiveMenuCategories(setLiveCategories), []);
  const ovKey = (name: string) =>
    name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  // 🆕 2026-12-09 (owner — PEAK PRICE) — hike applies only to undiscounted
  // lines, on server time; price locks into the cart at add time.
  const peak = usePeakPricing();
  const discountedPrice = (name: string, basePrice: number) => {
    const ov = menuOverrides[ovKey(name)];
    if (!ov) return basePrice;
    if (ov.discountPercent) return Math.max(0, Math.round((basePrice - basePrice * ov.discountPercent / 100) * 100) / 100);
    if (ov.discountAmount) return Math.max(0, Math.round((basePrice - ov.discountAmount) * 100) / 100);
    return basePrice;
  };
  const effectivePrice = (name: string, basePrice: number) => peak.priceFor(name, discountedPrice(name, basePrice));
  const [activeGroup, setActiveGroup] = useState<string>("spirits");
  const [subCategory, setSubCategory] = useState<string>("");
  const [searchTerm, setSearchTerm] = useState("");
  const [rcAmt, setRcAmt] = useState("");
  // 🔴 2026-07-31 (staff request) — NO default tender on recharges either.
  // Cash used to be preselected; busy bartenders logged UPI/card money as cash.
  const [rcMethod, setRcMethod] = useState<"" | "cash" | "upi" | "card" | "split">("");
  const [rcSplit, setRcSplit] = useState<{ cash: string; upi: string; card: string }>({ cash: "", upi: "", card: "" });
  const [rcBusy, setRcBusy] = useState(false);
  const [actBusy, setActBusy] = useState(false);
  const actBusyRef = useRef(false); // 🆕 2026-07-31 — synchronous double-tap lock for doActivate
  // 🆕 2026-07-06 (Khushi PARK & NEXT) — busy flag for parking the cart.
  const [parkBusy, setParkBusy] = useState(false);
  const [billBusy, setBillBusy] = useState(false);
  const [billDone, setBillDone] = useState<{ billNumber: string; total: number; itemCount: number; isDuplicate: boolean; withKot?: boolean } | null>(null);
  const [actDone, setActDone] = useState(false);
  const [actResult, setActResult] = useState<{ total: number; newBal: number; note: string } | null>(null);
  const [toast, setToast] = useState("");
  const [lastRcAmt, setLastRcAmt] = useState(0);
  const [lastRcTime, setLastRcTime] = useState(0);
  const [editBusy, setEditBusy] = useState(false);
  const [showVoidBill, setShowVoidBill] = useState(false);
  // 🆕 2026-07-03 (Khushi) — per-ROUND void target (duplicate punches). Holds
  // the identity of the ONE round being voided; null = modal closed.
  const [voidRoundTarget, setVoidRoundTarget] = useState<{ placedAt?: string; roundNum?: number; roundTotal?: number; total: number; items: HodOrderItem[] } | null>(null);
  // V4 2026-05-11 — screenshot collection at 60-sec fail-open. Holds the
  // pending tx the bartender is being asked to back up with a phone screenshot.
  const [screenshotPrompt, setScreenshotPrompt] = useState<null | {
    paymentId: string; expectedAmount: number;
    // 🆕 2026-08-01 — the ORIGINAL doActivate args, so the modal's re-trigger
    // resumes the SAME flow. Before this, a PRINT KOT+BILL tap intercepted by
    // the screenshot modal resumed as doActivate() → KOT-only: wallet debited
    // with NO invoice ever written (one of the 31-Jul GST-gap paths).
    resume?: { alsoBill: boolean; balanceOverride?: number; tendersOverride?: Array<{ method: string; amount: number }>; pendingDirectOverride?: number };
  }>(null);
  const [ssUpiRef, setSsUpiRef] = useState("");
  const [ssPhoneSeen, setSsPhoneSeen] = useState("");
  const [ssNote, setSsNote] = useState("");
  const [ssBusy, setSsBusy] = useState(false);
  // V3 2026-05-11 — track whether the bartender has manually edited the
  // recharge amount this session. If they have, we never auto-overwrite their
  // typed value (would feel buggy). If they haven't, the deficit auto-prefill
  // (below) is free to update as the cart changes.
  const [rcAmtTouched, setRcAmtTouched] = useState(false);
  // 🆕 2026-06-24 (Khushi) — the GROSS amount the bartender typed BEFORE any
  // discount, so picking a discount on a MANUALLY-typed amount reduces it
  // correctly (and re-picking a different % always recomputes from the gross,
  // never from an already-discounted value). Empty/0 until they type.
  const [rcBaseAmt, setRcBaseAmt] = useState(0);
  // 2026-05-14 (Khushi UX) — collapse recharge panel by default so the items
  // list gets the full screen height. Auto-expands when balance is low or
  // bartender hits a deficit. Tap "💰 Recharge" header to toggle manually.
  const [rechargeOpen, setRechargeOpen] = useState(false);
  // 🔴 2026-05-25 (Khushi) — explicit success popup AFTER a recharge so the
  // bartender must click OK before moving on. Stops the "did the recharge
  // actually go through?" moment of doubt that toasts allowed. Once OK is
  // tapped, the recharge panel auto-closes and PRINT KOT + BILL is one tap
  // away.
  const [rechargeSuccess, setRechargeSuccess] = useState<{ amount: number; newBalance: number; method: string } | null>(null);
  // 🔴 2026-05-25 (Khushi) — collapsible "previous orders + transactions"
  // panel so the bartender can see exactly what the customer ordered + paid
  // earlier in the night. Mirrors the customer's wallet history view.
  const [historyOpen, setHistoryOpen] = useState(false);
  const rechargeRowRef = useRef<HTMLDivElement | null>(null);
  // 🆕 2026-07-04 (Khushi) — the tender(s) a WALK-IN was just collected on
  // (cash/upi/card, or split parts), captured deterministically in doRecharge
  // BEFORE the rcSplit UI state is cleared. doActivate reads it to print
  // "Paid by CASH/CARD/UPI" on the walk-in chit, and it's RETAINED here so a
  // send-fail retry (green PRINT KOT+BILL CTA) still prints the same lines.
  // Reset on every cover open so it can never bleed onto an unrelated bill.
  const pendingWalkInTendersRef = useRef<Array<{ method: string; amount: number }> | null>(null);

  // 🆕 2026-05-26 (Khushi big-night batch) — BAR-SIDE DISCOUNT + SC TOGGLE.
  // Applied to the PRINTED bill chit only (cosmetic). Wallet debit math is
  // untouched (customer already paid up-front via wallet model). Bartender
  // can self-approve discounts ≤ 50%; anything above triggers Manager PIN.
  // SC defaults OFF; turning ON also requires Manager PIN (Khushi rule —
  // SC must be a deliberate decision, not a tap-by-accident).
  const [barDiscPct, setBarDiscPct] = useState(0);
  // 🆕 2026-06-24 (Khushi) — when a non-zero discount preset is tapped we open
  // the Manager-PIN DiscountModal SEEDED with that %. null = open with current.
  const [discSeed, setDiscSeed] = useState<number | null>(null);
  // 🆕 2026-06-24 v3.383 (Khushi) — in-app Gumroad dropdown open state (replaces
  // the native browser <select> in the recharge modal's DISCOUNT picker).
  const [discDdOpen, setDiscDdOpen] = useState(false);
  const [scOn, setScOn] = useState(true);
  // 🆕 2026-06-30 (Khushi) — ONE kitchen note for the whole round (mirrors
  // Captain Mode). Threads into activateCoverOrder + printKOT + writeKDSItemsFromKOT
  // so it prints on the bar KOT chit AND shows on the kitchen screen. Cleared
  // when the success screen is dismissed (same as the cart).
  const [roundNote, setRoundNote] = useState("");
  // 🆕 2026-06-24 (Khushi) — DISCOUNT must ALWAYS reset to 0% (and SC back ON)
  // on EVERY scan/open of a customer wallet — even re-scanning the SAME customer
  // who was given e.g. 5% on a previous scan. The overlay already remounts
  // (key={cover.id}) for a DIFFERENT customer or after close→re-scan, but a
  // same-id re-scan keeps the instance mounted, so this effect (keyed on the
  // parent's openNonce, bumped on every open) force-resets the bartender's
  // transient discount/SC to defaults. Any 5% must be a deliberate fresh action.
  useEffect(() => {
    setBarDiscPct(0);
    setScOn(true);
    pendingWalkInTendersRef.current = null; // fresh cover open → never carry a prior walk-in's tender onto this bill
    // 🆕 2026-07-06 (Khushi PARK & NEXT) — if THIS bartender previously PARKED
    // an order on this wallet with a deliberate SC-off / discount setting, the
    // guest was quoted THAT total. Restore the stamps from the newest parked
    // round so the reopen total matches what the guest was told to pay — a
    // default reset here would silently re-add SC / drop the discount and the
    // activation would debit MORE than quoted. This does NOT weaken the
    // "discount is deliberate" rule: the stamps were set deliberately (behind
    // the same OTP/toggle gates) at park time; customer self-order rounds
    // never carry these stamps, so defaults still apply to them.
    try {
      const rds = (cover?.tabRounds || []) as any[];
      for (let i = rds.length - 1; i >= 0; i--) {
        const rd = rds[i];
        if (rd && rd.status === "preparing" && rd.source === "bar_parked") {
          if (rd.scOn === false) setScOn(false);
          if (Number(rd.discountPct) > 0) setBarDiscPct(Number(rd.discountPct));
          break;
        }
      }
    } catch {}
    // 🆕 2026-06-30 (Khushi) — PREFILL the bartender's kitchen-note box with any
    // note the CUSTOMER typed on their own bar self-order (parked as a
    // 'preparing' round on the cover). Without this the customer's "extra spicy"
    // note never reached activateCoverOrder roundMeta.note → the KOT. Skip TABLE
    // self-orders (source 'customer_self_order' — captain owns those). Newest
    // preparing round wins; falls back to empty. Fail-open.
    let pre = "";
    try {
      const rounds = (cover?.tabRounds || []) as any[];
      for (let i = rounds.length - 1; i >= 0; i--) {
        const rd = rounds[i];
        if (rd && rd.status === "preparing" && rd.source !== "customer_self_order" && rd.note) { pre = String(rd.note); break; }
      }
    } catch {}
    setRoundNote(pre);
  }, [cover?.id, openNonce]);
  // Per-session token for KOT↔Bill pairing. Fresh per print. Displayed in
  // the success overlay so bartender can call it out to the runner / cashier.
  const [lastToken, setLastToken] = useState<string | null>(null);
  const [reprintBusy, setReprintBusy] = useState(false);
  // 🆕 2026-05-26 v3.26 (Khushi) — Captain-style card flow. Menu picker
  // is hidden by default; bartender taps ADD ORDER in the bottom button
  // row to reveal it. Keeps the wallet a clean ticket-style read at a glance.
  const [showAddOrder, setShowAddOrder] = useState(false);
  // v3.114 — over-balance acknowledgement: shows a one-shot popup the moment
  // the cart total exceeds wallet balance. OK dismisses it AND suppresses
  // the inline disabled banner. Re-arms automatically the next time cart goes
  // back under balance (so a fresh overage shows the popup again).
  const [overAck, setOverAck] = useState(false);

  // v3.114 — in-app discount picker (replaces window.prompt). Bartender can
  // apply 0/10/20/30/40/50% in one tap or type a custom %; above 50% reveals
  // an in-app Manager PIN field (no browser popups anywhere).
  const [discOpen, setDiscOpen] = useState(false);
  const requestDiscount = useCallback(() => { setDiscOpen(true); }, []);

  // 🆕 2026-06-30 (Khushi) — PER-ROUND Service Charge toggle, NO PIN. SC defaults
  // ON each round; the bartender flips it OFF/ON freely as a deliberate action
  // (it is stamped onto the round via roundMeta so a mixed-SC tab totals
  // correctly). The old Manager-PIN gate was removed per Khushi — turning SC off
  // for one round is a normal floor decision, not a manager override.
  const requestScToggle = useCallback(async () => {
    if (scOn) { setScOn(false); showToast("⚠ Service Charge OFF for this round"); }
    else { setScOn(true); showToast("✅ Service Charge ON"); }
  }, [scOn]);

  /** Single source of truth for the printed-bill math. Honors barDiscPct +
   *  scOn toggles. Pure function — does NOT touch wallet balance. */
  // 🆕 2026-06-07 — delegate to computeHodBreakdownAdjusted so the printed
  // bill + wallet debit use the EXACT same math as the customer wallet
  // (alcohol GST-exempt, 2-decimal SC/GST, final whole-rupee round). At
  // 0% discount + SC on this equals the customer's computeHodBreakdown to
  // the rupee — fixing the ₹535 (customer) vs ₹534 (bar) off-by-one.
  const computePrintAmounts = useCallback((items: HodOrderItem[]) => {
    const b = computeHodBreakdownAdjusted(items, barDiscPct, scOn);
    return {
      subtotal: b.subtotal, discount: b.discount, serviceCharge: b.serviceCharge,
      cgst: b.cgst, sgst: b.sgst, taxAmt: b.gst, roundOff: b.roundOff, total: b.grandTotal,
    };
  }, [barDiscPct, scOn]);

  // 🆕 2026-06-07 — PERSIST the bartender's discount % + SC toggle onto the
  // cover so the CUSTOMER WALLET "VIEW BILL" preview shows the SAME discounted
  // grand total the bar charges (was ₹2,000 on the bar vs ₹2,105 on the phone
  // because the discount lived only in this transient BarMode state). The
  // overlay remounts per cover (key={cover.id}) so barDiscPct/scOn start at the
  // defaults each open; this effect syncs every deliberate change AND clears any
  // stale value left on the cover from a previous session. _lastDiscWrite avoids
  // redundant writes (incl. the no-op default mount). Fail-open inside the helper.
  const _lastDiscWrite = useRef<string | null>(null);
  useEffect(() => {
    if (!cover?.id) return;
    const key = `${barDiscPct}|${scOn ? 1 : 0}`;
    if (_lastDiscWrite.current === null) {
      // First fire (mount): only skip the write if the cover's stored value
      // EXACTLY equals the fresh defaults. Compare as raw floats (NO rounding) —
      // a stale fractional discount like 0.4% must NOT be treated as 0 or it
      // survives on the doc and the customer wallet reads it while the bar uses 0.
      const storedPct = Number((cover as any).billDiscountPct || 0);
      const storedSc = (cover as any).billScOn !== false;
      if (storedPct === barDiscPct && storedSc === scOn) { _lastDiscWrite.current = key; return; }
    }
    if (_lastDiscWrite.current === key) return;
    // Optimistically claim the key to prevent a write loop, but only COMMIT it on
    // a confirmed success; setCoverBillDiscount is fail-open (never throws) and
    // RETURNS whether every required write landed, so on a failed/partial write
    // we reset the key → the next render/dependency change retries (a stale
    // persisted discount would otherwise silently break bill parity).
    _lastDiscWrite.current = key;
    setCoverBillDiscount(cover.id, cover.ref || "", barDiscPct, scOn)
      .then((ok) => { if (!ok && _lastDiscWrite.current === key) _lastDiscWrite.current = null; })
      .catch(() => { if (_lastDiscWrite.current === key) _lastDiscWrite.current = null; });
  }, [cover?.id, cover?.ref, barDiscPct, scOn]);

  // 🆕 2026-06-02 v3.195 (Khushi) — RECHARGE honors the DISCOUNT dropdown
  // ("discount lowers both": pay ₹240 / credit ₹240 on a ₹300 + 20%). NOTE: as of
  // v3.384 the discount is applied ONCE — on the BILL (activeTotal / suggestedRecharge)
  // — NOT a second time on the typed field (see below). Service tax is NOT applied
  // to a top-up (you don't tax adding money to a wallet).
  // 🆕 2026-06-24 v3.384 (Khushi) — the AMOUNT field is now the NET amount the
  // bartender COLLECTS and CREDITS to the wallet (it auto-tracks the discounted
  // suggestedRecharge below). The DISCOUNT dropdown already lowers the BILL itself
  // (activeTotal / suggestedRecharge), so we must NOT subtract the discount AGAIN
  // here — doing so double-counted it (collect ₹237 for a ₹250 bill → wallet left
  // short). rcNet === the typed amount; same final ₹ as the old gross→net flow.
  // 🆕 2026-06-24 (Khushi) — rcNet is AUTHORITATIVE from the GROSS base in the
  // MANUAL path (rcAmtTouched): the bartender's typed amount lives in rcBaseAmt
  // and the discount is applied here, so the COLLECTED+CREDITED net is always
  // correct even if RECHARGE is tapped before the field visually snaps to the
  // discounted value (blur/effect timing can't make us under/over-collect). The
  // UNTOUCHED path keeps rcNet === the field, which already follows the
  // discount-adjusted suggestedRecharge (no double-discount).
  const rcAmtNum = parseInt(rcAmt) || 0;
  const rcNet = (rcAmtTouched && rcBaseAmt > 0)
    ? Math.max(0, Math.round(rcBaseAmt * (1 - Math.max(0, barDiscPct) / 100)))
    : Math.max(0, rcAmtNum);

  useEffect(() => {
    // (PARK & NEXT v2) healBarParkedFlag: wallets parked BEFORE the barParked
    // flag existed get stamped on open so the bar-home card strip finds them.
    const unsub = subscribeToCover(cover.id, (fresh) => { if (fresh) { setCv(fresh); healBarParkedFlag(fresh); } });
    return unsub;
  }, [cover.id]);

  // 🍳 2026-05-21 — KDS ready-flash for THIS cover. Chef bumps food → green
  // banner inside the wallet so bartender knows to run the pass. Filter from
  // the global ready stream by coverDocId. Fail-open: if listener errors, no
  // banner shows — bartender falls back to walking to the kitchen.
  const [readyKDSAll, setReadyKDSAll] = useState<HodKDSItem[]>([]);
  useEffect(() => {
    const unsub = subscribeToReadyKDSItems(setReadyKDSAll);
    return () => unsub();
  }, []);
  const readyKDSForThisCover = readyKDSAll.filter((it) => it.coverDocId === cover.id);

  const bal = cv.coverBalance || 0;
  // 🆕 2026-06-13 v3.274 (Khushi) — a WALK-IN created in Bar Mode has NO wallet; it
  // must NEVER be routed into the "recharge wallet" flow. Instead a deficit triggers
  // a COLLECT-&-SEND payment screen (collect the exact bill cash/UPI/card → send the
  // order in one tap). Detect by the cover's walkin source.
  // 🆕 2026-06-23 (Khushi) — FIX: "walkin_door_cover_table" is a FUNDED WALLET
  // created via ACTIVATE COVER+TABLE in Door Mode. It contains "walkin" in the
  // source string but the customer has a real prepaid balance and must get the
  // RECHARGE flow, NOT the cash walk-in COLLECT-&-SEND flow. Exclude it here so
  // RECHARGE shows for door-created table+cover guests; only bare "walkin" and
  // "walkin_bar" (pure cash walk-ins with no pre-loaded balance) get COLLECT.
  const _cvSrc = String((cv as any).source || "").toLowerCase();
  const isWalkinCover = _cvSrc.indexOf("walkin") !== -1 && _cvSrc !== "walkin_door_cover_table";
  // 2026-07-15 one-night extension: read the stamp through effectiveExpiryMs.
  const _effExp = effectiveExpiryMs(cv.expiresAt);
  const isExpired = _effExp != null ? _effExp < Date.now() : false;

  // The customer wallet writes new orders into tabRounds[status='preparing'] (current flow).
  // Legacy aggregator flow used cv.pendingOrder. Surface BOTH so bartender always sees the order.
  // 🆕 2026-06-02 v3.196 (Khushi BUG — Aditya) — SKIP pure TABLE self-orders
  // (source 'customer_self_order'): those belong to the CAPTAIN, never the
  // bartender. Without this, a guest who chose "I'M AT MY TABLE" still had the
  // round prefill here as a bartender pre-order (showing in BOTH bar + captain).
  // Bar self-orders ('customer_self_order_bar'), recharge-at-bar
  // ('recharge_at_bar') and sourceless legacy rounds still surface as before.
  // 🆕 2026-07-06 (Khushi PARK & NEXT) — aggregate ALL eligible preparing
  // rounds (was: first only). A wallet can now hold BOTH a bartender-parked
  // round AND a customer bar self-order; the activation path merges every
  // eligible round's items into ONE activated round (activateCoverOrder
  // consolidates server-side), so the display + totals here must include all
  // of them or the extra rounds' items would vanish from the bill (leakage).
  const _eligiblePrepRounds = (cv.tabRounds || []).filter(
    (r) => r && r.status === "preparing" && String((r as any).source || "").toLowerCase() !== "customer_self_order",
  );
  const _preparing = _eligiblePrepRounds[0];
  // The −/+ out-of-stock editor writes back via updatePreparingRoundItems,
  // which targets ONE round — only safe when exactly one eligible round exists.
  const canEditPreOrder = _eligiblePrepRounds.length === 1;
  const preOrderItems: HodOrderItem[] = _eligiblePrepRounds.length > 0
    ? _eligiblePrepRounds.flatMap((r) => (r.items as HodOrderItem[] | undefined) || [])
    : (cv.pendingOrder?.items || []);
  // Tax-inclusive totals so customer-app cart total === bartender screen === wallet debit.
  // 🆕 2026-06-30 (Khushi) — pre-order total honors the per-round SC toggle +
  // bar discount so the customer-pre-order card matches what actually gets billed.
  const preOrderTotal = computeHodBreakdownAdjusted(preOrderItems, barDiscPct, scOn).grandTotal;

  const cartItemsForTax: HodOrderItem[] = Object.values(cart).map((c) => ({ n: c.n, p: c.p, qty: c.qty, cat: c.cat, t: c.t, alc: c.alc }));
  const cartBreakdown = computeHodBreakdownAdjusted(cartItemsForTax, barDiscPct, scOn);
  const cartTotal = cartBreakdown.grandTotal;
  // v3.114 — activeTotal now honors barDiscPct + scOn so the "RECHARGE
  // REQUIRED" amount Khushi sees matches EXACTLY what the bill will charge.
  // Mirrors computePrintAmounts() math (line 363) so deficit, recharge
  // suggestion, ADD ROUND button, and printed bill all agree to the rupee.
  const activeTotal = (() => {
    const allItems: HodOrderItem[] = [...preOrderItems, ...Object.values(cart).map((c) => ({ n: c.n, p: c.p, qty: c.qty, cat: c.cat, t: c.t, alc: c.alc }))];
    // 🆕 2026-06-07 — same single-source math as the printed bill + customer
    // wallet (computeHodBreakdownAdjusted) so RECHARGE-required === customer
    // ORDER TOTAL to the rupee (fixes ₹535 vs ₹534).
    return computeHodBreakdownAdjusted(allItems, barDiscPct, scOn).grandTotal;
  })();
  const hasItems = preOrderItems.length > 0 || Object.keys(cart).length > 0;

  // v3.114 — auto-rearm the over-balance popup whenever cart drops back under
  // balance (so a fresh overage on the NEXT item add fires the popup again).
  useEffect(() => {
    if (activeTotal <= bal && overAck) setOverAck(false);
  }, [activeTotal, bal, overAck]);

  const cooldownKey = `hod_act_${cover.id}`;
  const recentAct = sessionStorage.getItem(cooldownKey);
  const blocked = !!(recentAct && Date.now() - new Date(recentAct).getTime() < 30000);

  // 🆕 2026-07-07 (Khushi) — DIRECT overage collected but not yet consumed by a
  // send (e.g. COLLECT succeeded, send failed). Counts as spendable for THIS
  // bill only — never wallet money.
  const pendingDirectAmt = Math.max(0, Number((cv as unknown as { pendingDirect?: { amount?: number } }).pendingDirect?.amount) || 0);
  const canActivate = !blocked && !isExpired && (bal + pendingDirectAmt) > 0 && (activeTotal === 0 || activeTotal <= bal + pendingDirectAmt) && hasItems;

  // ════════════════════════════════════════════════════════════════════
  // V4 2026-05-11 — RAZORPAY WEBHOOK TICK GATE (Khushi anti-fraud feature)
  // ────────────────────────────────────────────────────────────────────
  // When a customer pays online (Razorpay) the customer site calls our
  // `verifyRechargePayment` cloud function which signature-verifies the
  // payment and writes a transaction with `serverVerified:true`. Until
  // that flag lands on the cover doc, the recharge is UNPROVEN — could be
  // a customer-side spoof, a payment that bounced, or simply the verify
  // call hasn't completed yet.
  //
  // Rule: if the most recent online recharge transaction (last 5 min) is
  // NOT yet serverVerified, the bartender cannot ACTIVATE the KOT — they
  // see "AWAITING WEBHOOK ✅ TICK · Xs". After 60 sec the gate auto-fail-
  // opens (KOT activates with `pendingWebhookTick:true` flag → admin Live
  // Monitor surfaces it as a yellow tile + next-day leakage report flags
  // it). Cash / UPI / card recharges via the bartender's own panel are
  // ALWAYS verified instantly (they don't touch Razorpay) — no gate.
  // ════════════════════════════════════════════════════════════════════
  const PENDING_TICK_LOOKBACK_MS = 5 * 60 * 1000;  // only consider very recent
  const PENDING_TICK_FAIL_OPEN_MS = 60 * 1000;     // 60 sec then allow
  const _txs = (cv as unknown as { transactions?: HodTransaction[] }).transactions || [];
  // The "most recent online recharge in last 5 min that lacks server tick".
  // Walks newest→oldest. Stops early on (a) a NEWER cash/UPI/card recharge
  // (means the customer has moved on — don't keep blocking on stale online
  // attempt), or (b) anything older than the lookback window. We compare
  // against the cv doc's lastVerifiedTopUpAt as a clock-skew anchor —
  // if that's older than the candidate, we ignore the candidate (we're
  // probably looking at a stale local cv before the realtime sync caught up).
  const pendingOnlineTopUp = (() => {
    const cutoff = Date.now() - PENDING_TICK_LOOKBACK_MS;
    for (let i = _txs.length - 1; i >= 0; i--) {
      const t = _txs[i];
      if (!t || !t.timestamp) continue;
      const ts = new Date(t.timestamp).getTime();
      if (ts < cutoff) return null; // newest→oldest, nothing left in window
      // A newer cash/UPI/card recharge supersedes any older unverified online tx.
      // 🆕 2026-06-03 v3.217 (Khushi BUG) — rechargeCover writes `${method}_topup`
      // (cash_topup / upi_topup / card_topup / split_topup), NOT the bare
      // "topup"/"manual_topup" this check originally listed — so a bartender's
      // manual recharge NEVER cleared a stale "AWAIT TICK" gate and PRINT
      // KOT+BILL stayed hidden. Recognize every manual top-up type here.
      if (
        t.type === "topup" || t.type === "manual_topup" ||
        t.type === "cash_topup" || t.type === "upi_topup" ||
        t.type === "card_topup" || t.type === "split_topup"
      ) return null;
      if (t.type === "online_topup" || t.type === "diff_paid") {
        return t.serverVerified !== true ? t : null;
      }
    }
    return null;
  })();
  // Use Math.max(0, ...) so a future-dated tx (clock skew) doesn't read as a
  // negative age and look "fresh" forever — it'll register as 0ms and start
  // the 60-sec block from now, which is the safe default.
  const pendingTickAgeMs = pendingOnlineTopUp
    ? Math.max(0, Date.now() - new Date(pendingOnlineTopUp.timestamp).getTime()) : 0;
  const pendingTickStillBlocking = !!pendingOnlineTopUp && pendingTickAgeMs < PENDING_TICK_FAIL_OPEN_MS;
  const pendingTickFailOpen = !!pendingOnlineTopUp && pendingTickAgeMs >= PENDING_TICK_FAIL_OPEN_MS;

  // V4 2026-05-11 — most recent serverVerified online tx in the last 5 min.
  // Drives the GREEN ✅ "VERIFIED BY RAZORPAY" badge above PRINT KOT — gives
  // the bartender positive feedback that the money is real (vs. just
  // "balance went up" which could be a stale browser cache).
  const lastVerifiedOnlineTick = (() => {
    const cutoff = Date.now() - PENDING_TICK_LOOKBACK_MS;
    // 🆕 2026-06-24 (Khushi) — once the bartender PRINTS KOT+BILL after this
    // recharge, the money is consumed (balance deducted). The "✅ LAST RECHARGE
    // OF ₹X VERIFIED BY CUSTOMER" badge must then DISAPPEAR. Previously it kept
    // showing on a RE-SCAN, falsely implying the customer had recharged again.
    // FIX: ignore any verified tick that PRE-DATES the most recent bill print.
    // A genuine NEW recharge gets a newer timestamp → its badge shows again.
    let lastBillPrintMs = cv.lastWalletBillPrintedAt ? new Date(cv.lastWalletBillPrintedAt).getTime() : 0;
    for (const b of (cv.walletBillPrintLog || [])) {
      if (b && b.at) { const t = new Date(b.at).getTime(); if (!isNaN(t) && t > lastBillPrintMs) lastBillPrintMs = t; }
    }
    for (let i = _txs.length - 1; i >= 0; i--) {
      const t = _txs[i];
      if (!t || !t.timestamp) continue;
      const ts = new Date(t.timestamp).getTime();
      if (ts < cutoff) return null;
      if ((t.type === "online_topup" || t.type === "diff_paid") && t.serverVerified === true) {
        // consumed by a bill print at/after this recharge → no longer "safe to
        // print", hide the badge so a re-scan doesn't look like a new recharge.
        if (lastBillPrintMs && lastBillPrintMs >= ts) return null;
        return t;
      }
    }
    return null;
  })();
  // Persistent PENDING badge — count of online txs on this cover that are
  // still unverified at ANY age (not just last 5 min). Survives across
  // sessions so end-of-night reconciliation works even if the bartender
  // closed and reopened the wallet.
  // V4 BUGFIX 2026-05-11 — only count txs that ALSO carry an `orderId` OR
  // an explicit `pendingWebhookTick:true` flag. Both fields are V4-only,
  // so legacy historical online txs (which never had `serverVerified`
  // either) won't be falsely flagged as PENDING forever. Once the rules
  // lock + webhook are live, every new online tx WILL carry orderId, so
  // the badge will work correctly going forward.
  const persistentPendingTicks = _txs.filter((t) => {
    if (t.type !== "online_topup" && t.type !== "diff_paid") return false;
    if (t.serverVerified === true) return false;
    return !!t.orderId || t.pendingWebhookTick === true;
  });
  const persistentPendingTotal = persistentPendingTicks.reduce((s, t) => s + (t.amount || 0), 0);
  // Force a re-render every second while a pending tick is in the window
  // so the countdown label updates and the gate auto-opens at 60 sec.
  const [, _setNow] = useState(0);
  useEffect(() => {
    if (!pendingOnlineTopUp) return;
    const id = setInterval(() => _setNow((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [pendingOnlineTopUp?.paymentId]);
  // 🆕 2026-06-03 v3.219 (Khushi BUG — "after round 3, PRINT KOT+BILL is delayed,
  // I have to click something and come back") — `blocked` (the 30s anti-double-
  // tap activation cooldown, L456) is computed from sessionStorage + Date.now()
  // at RENDER time and has NO reactive trigger. After activating a round the
  // button correctly shows "✅ PRINTED — RESCAN" for 30s, but once the window
  // lapses NOTHING re-renders, so it stays stuck on that label until the
  // bartender taps another control and forces a repaint (her exact symptom).
  // Mirror the pending-tick timer above: while blocked, schedule a one-shot
  // re-render at the EXACT cooldown expiry so PRINT KOT+BILL re-appears on its
  // own. (Re-runs whenever recentAct changes — i.e. the next activation resets
  // the cooldown and reschedules.)
  useEffect(() => {
    if (!blocked || !recentAct) return;
    const remaining = 30000 - (Date.now() - new Date(recentAct).getTime());
    const id = setTimeout(() => _setNow((n) => n + 1), Math.max(250, remaining + 50));
    return () => clearTimeout(id);
  }, [blocked, recentAct]);
  const tickGateBlocked = pendingTickStillBlocking;
  const canActivateFinal = canActivate && !tickGateBlocked;

  // V3 2026-05-11 — Khushi feature: auto-prefill the recharge amount with the
  // EXACT deficit when the customer's order exceeds wallet balance. Saves the
  // bartender from doing math under pressure ("how much more do they need?")
  // and standardises the recharge to the round-up nearest ₹50 so customer
  // doesn't end with awkward ₹3 leftover. Only auto-fills when bartender
  // hasn't typed in the field yet — never stomp on their input.
  // 🆕 2026-07-07 (Khushi) — subtract any already-collected pendingDirect so a
  // send-fail retry never asks the customer to pay the same overage twice.
  const deficit = hasItems && activeTotal > bal + pendingDirectAmt ? Math.max(0, activeTotal - bal - pendingDirectAmt) : 0;
  // 2026-05-11 (Khushi) — pre-fill MUST equal the EXACT shortfall.
  // Customers refuse to pay even ₹10 extra. No round-up to ₹50.
  const suggestedRecharge = deficit > 0 ? Math.ceil(deficit) : 0;
  // 🆕 2026-07-06 (Khushi PARK & NEXT follow-up) — reopening a PARKED wallet
  // must land back where the bartender left off: the RECHARGE screen, amount
  // pre-set to the shortfall. Fires ONCE per wallet open (ref gate), only when
  // the cover actually holds a bar_parked WAITING round and is still short.
  // Fail-open: if anything is off, the wallet just opens normally.
  const hasBarParkedRound = ((cv.tabRounds || []) as HodTabRound[]).some(
    (r) => r && r.status === "preparing" && (r as unknown as { source?: string }).source === "bar_parked");
  // 🆕 2026-07-06 (Khushi): walk-ins can be parked too — reopening a parked
  // walk-in auto-opens the COLLECT PAYMENT modal (same rechargeOpen state;
  // a walk-in's bal is ₹0 so deficit = the exact bill).
  const parkedAutoRcRef = useRef(false);
  useEffect(() => {
    if (parkedAutoRcRef.current) return;
    if (hasBarParkedRound && deficit > 0) {
      parkedAutoRcRef.current = true;
      setRechargeOpen(true);
    }
  }, [cv, deficit]); // eslint-disable-line react-hooks/exhaustive-deps
  // 🆕 2026-06-24 v3.382 (Khushi BUG FIX) — track the PREVIOUS suggested amount so
  // the "deficit grew" auto-bump below only fires when the deficit ACTUALLY
  // increased (new items added), NOT every time the bartender edits the field.
  const prevSuggestedRef = useRef(0);
  useEffect(() => {
    // 🆕 2026-06-24 v3.384 (Khushi) — while the bartender hasn't manually typed in
    // the field (rcAmtTouched=false), the amount AUTO-FOLLOWS the suggested recharge
    // in BOTH directions. So picking a discount (which lowers the bill, e.g. ₹263 →
    // ₹250 at 5%) instantly updates the field — no RESET tap needed. It also clears
    // to "" when the balance is sufficient (suggestedRecharge === 0).
    if (!rcAmtTouched) {
      const target = suggestedRecharge > 0 ? String(suggestedRecharge) : "";
      if (rcAmt !== target) setRcAmt(target);
      prevSuggestedRef.current = suggestedRecharge;
      return;
    }
    // Bartender HAS edited the field — never shrink their deliberate amount.
    // 2026-05-15 (Khushi BUG FIX) — when deficit GROWS past what's currently typed
    // (cash-and-carry: bartender pre-typed ₹500, customer added more items → deficit
    // jumps to ₹884), bump the field up so the input matches the banner.
    // 🆕 2026-06-24 v3.382 (Khushi BUG FIX) — gate this on an ACTUAL increase in
    // suggestedRecharge (deficit grew). Without it, deleting a digit (or tapping
    // RESET) instantly snapped the field back — the bartender could never lower it.
    if (suggestedRecharge > prevSuggestedRef.current) {
      const currentAmt = parseInt(rcAmt) || 0;
      if (currentAmt < suggestedRecharge) {
        setRcAmt(String(suggestedRecharge));
        setRcAmtTouched(false);
      }
    }
    prevSuggestedRef.current = suggestedRecharge;
  }, [suggestedRecharge, rcAmtTouched]); // eslint-disable-line react-hooks/exhaustive-deps

  // 🆕 2026-06-24 (Khushi BUG FIX) — when the bartender MANUALLY typed an amount
  // (rcAmtTouched=true) and then picks a DISCOUNT, the field must drop to the
  // discounted net (e.g. type ₹250 → pick 10% → ₹225). Previously the field only
  // auto-followed the discount while UNTOUCHED (the customer-scan flow prefills
  // it, which is why that path always worked); an explicitly-typed amount was
  // frozen because the prefill effect only ever bumps UP on a growing deficit.
  // We snap the field from the GROSS base each time the discount changes, so
  // re-picking a different % always recomputes from the original typed amount and
  // picking "NO DISCOUNT (0%)" restores it. Only the manual path — FLOW A (items,
  // untouched) is handled by the prefill effect above and is left untouched here.
  useEffect(() => {
    if (!rcAmtTouched || rcBaseAmt <= 0) return;
    const net = Math.max(0, Math.round(rcBaseAmt * (1 - Math.max(0, barDiscPct) / 100)));
    const target = String(net);
    if (rcAmt !== target) setRcAmt(target);
  }, [barDiscPct, rcAmtTouched]); // eslint-disable-line react-hooks/exhaustive-deps

  // 2026-05-15 (Khushi BUG FIX) — when the recharge modal OPENS, reset to a
  // clean state synced to the current deficit. Prevents leftover input from
  // a previous flow showing alongside a fresh deficit hint.
  useEffect(() => {
    if (rechargeOpen) {
      setRcAmtTouched(false);
      setRcBaseAmt(0);
      setRcAmt(suggestedRecharge > 0 ? String(suggestedRecharge) : "");
    }
  }, [rechargeOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(""), 3000); };

  const addToCart = (item: MenuItem | (Omit<MenuItem, "category"> & { category: string })) => {
    const key = item.id;
    // Lock in admin's discounted price at add-to-cart time.
    const usePrice = effectivePrice(item.name, item.price);
    setCart((prev) => {
      const existing = prev[key];
      if (existing) return { ...prev, [key]: { ...existing, qty: existing.qty + 1 } };
      return { ...prev, [key]: { n: item.name, p: usePrice, qty: 1, cat: item.category, menuId: item.id, isVeg: item.isVeg, t: taxClassFor(item), alc: !!item.isAlcohol } };
    });
  };

  const updateCartQty = (key: string, delta: number) => {
    setCart((prev) => {
      const item = prev[key];
      if (!item) return prev;
      const newQty = item.qty + delta;
      if (newQty <= 0) { const next = { ...prev }; delete next[key]; return next; }
      return { ...prev, [key]: { ...item, qty: newQty } };
    });
  };

  // 2026-05-15 (Khushi UX) — quick cart-chip × delete (wipe wrong tap from anywhere)
  const removeFromCart = (key: string) => {
    setCart((prev) => { const next = { ...prev }; delete next[key]; return next; });
  };

  const doRecharge = async () => {
    if(!validNyeDraft(Object.values(cart),liveCategories,menuOverrides))return;
    // 🆕 2026-06-13 v3.275 (Khushi) — WALK-IN COLLECT-&-SEND. A walk-in pays the EXACT
    // bill (activeTotal — already discount+SC adjusted), NOT an editable wallet top-up,
    // so we collect activeTotal directly (never rcNet, which would re-apply the discount
    // on an already-discounted bill). After the collect posts we SEND the order in the
    // same tap (doActivate prints KOT+BILL). Net wallet: ₹0 → +bill → −bill → ₹0.
    const walkin = isWalkinCover;
    // 🆕 2026-07-07 (Khushi) — DIRECT overage rule: any bill amount BEYOND the
    // wallet balance is collected as a DIRECT payment that NEVER loads into the
    // wallet (walk-ins: the whole bill is direct; covers: just the shortfall).
    // Both cases auto-SEND right after collecting, so preflight the gates.
    const willAutoSend = walkin || (hasItems && deficit > 0);
    if (willAutoSend) {
      if (preOrderItems.some(incompleteCombo)) { showToast(comboCorrection); return; }
      // PREFLIGHT the gates BEFORE charging — never collect money if the order can't be
      // sent right after (the 30s activate cooldown / webhook-tick gate would make the
      // immediately-following doActivate throw, leaving cash collected with no round).
      if (blocked) { showToast("⏳ A round was just sent — wait ~30s before charging again."); return; }
      if (tickGateBlocked) { showToast("⏳ Awaiting payment verification — wait a moment, then charge."); return; }
    }
    const raw = walkin ? Math.round(activeTotal) : (parseInt(rcAmt) || 0);
    if (raw < 1) { showToast(walkin ? "Add items first — nothing to collect." : "Enter a recharge amount"); return; }
    // 🆕 v3.195 — a normal recharge collects AND credits the DISCOUNT-adjusted net (rcNet);
    // a walk-in collects the exact bill (activeTotal, discount already baked in).
    const amt = walkin ? Math.round(activeTotal) : rcNet;
    if (amt < 1) { showToast(walkin ? "Add items first — nothing to collect." : "Discount brings the recharge to ₹0"); return; }
    // 🆕 2026-06-12 (Khushi BUG) — a real cover bill can be ₹24-26k+, but the old
    // ₹10,000 per-recharge cap silently toasted+returned on a 26k recharge → it
    // looked "frozen" and forced the bartender to chunk it under 10k (5000+8000+
    // 2000+…), which then triggered the deficit auto-prefill to top up tiny
    // rounding residuals (84, 54, 2, 2). Raise the cap to ₹1,00,000 so a full bill
    // recharges in ONE tap. Keep a typo-guard confirm above ₹30,000 so a fat-finger
    // (e.g. 5000→50000) can't credit a wallet for cash never collected.
    if (amt > 100000) { showToast("Max recharge is ₹1,00,000 — split a larger amount"); return; }
    // 🔴 2026-07-31 (staff request) — a tender must be DELIBERATELY chosen
    // (cash is no longer preselected), and CASH always double-checks that the
    // physical money was actually collected before anything is written.
    if (!rcMethod) { await centeredAlert("SELECT PAYMENT METHOD", "Tap how the guest paid — Cash, UPI, Card, or Split — before confirming.", "error", true); return; }
    if (rcMethod === "cash" && !(await centeredConfirm("💵 COLLECT CASH", `Have you actually collected ₹${amt.toLocaleString("en-IN")} in CASH from the guest?`, "YES — CASH COLLECTED", "NOT YET", true))) return;
    if (amt > 30000 && !(await centeredConfirm("CONFIRM RECHARGE", `Recharge ₹${amt.toLocaleString("en-IN")} — confirm you've collected this full amount from the customer?`, "YES", "CANCEL", true))) return;
    let splitArg: { cash?: number; upi?: number; card?: number } | undefined;
    if (rcMethod === "split") {
      const c = parseInt(rcSplit.cash) || 0;
      const u = parseInt(rcSplit.upi) || 0;
      const k = parseInt(rcSplit.card) || 0;
      if (c < 0 || u < 0 || k < 0) { await centeredAlert("SPLIT INVALID", "Split parts cannot be negative.", "error", true); return; }
      const sum = c + u + k;
      // 🆕 2026-06-24 (Khushi) — split that doesn't add up now shows a CLEAR
      // in-app popup (NOT a browser alert, NOT a fleeting toast). e.g. ₹100 +
      // ₹100 against a ₹250 recharge → "STILL TO COLLECT ₹50".
      if (sum !== amt) {
        const diff = amt - sum;
        if (diff > 0) {
          await centeredAlert(
            `STILL TO COLLECT ₹${diff.toLocaleString("en-IN")}`,
            `You've entered ₹${sum.toLocaleString("en-IN")} of ₹${amt.toLocaleString("en-IN")}. Collect ₹${diff.toLocaleString("en-IN")} more so the split adds up to ₹${amt.toLocaleString("en-IN")}.`,
            "error", true,
          );
        } else {
          await centeredAlert(
            `₹${(-diff).toLocaleString("en-IN")} OVER`,
            `You've entered ₹${sum.toLocaleString("en-IN")}, which is ₹${(-diff).toLocaleString("en-IN")} more than the ₹${amt.toLocaleString("en-IN")} due. Reduce a split amount.`,
            "error", true,
          );
        }
        return;
      }
      const nonZero = [c, u, k].filter(v => v > 0).length;
      if (nonZero < 2) { await centeredAlert("SPLIT NEEDS 2 METHODS", "A split payment must use at least 2 methods (e.g. some Cash + some UPI).", "error", true); return; }
      splitArg = {};
      if (c) splitArg.cash = c;
      if (u) splitArg.upi = u;
      if (k) splitArg.card = k;
    }
    if (amt === lastRcAmt && Date.now() - lastRcTime < 60000) {
      if (!(await centeredConfirm("DUPLICATE RECHARGE?", `You just recharged ₹${amt} less than a minute ago.\n\nRecharge ₹${amt} again?`, "YES", "CANCEL", true))) return;
    }

    // 🔴 2026-05-25 (Khushi) — Razorpay tablet-checkout flow REMOVED for
    // all bar-side recharges. Pine Labs / online integration coming later;
    // until then ALL methods (Cash / UPI / Card / Split) are MANUAL — the
    // bartender collects the money physically and taps the matching button.
    // This is intentionally fail-open: trust the bartender, audit later.
    setRcBusy(true);
    try {
      // 🆕 2026-06-05 v3.222 — pass the known local balance so rechargeCover can
      // return the optimistic new balance WITHOUT a server read (it now writes via
      // atomic increment/arrayUnion → resolves from cache, no growing round-trip).
      // 🆕 2026-06-24 (Khushi) — stamp the discount on THIS recharge so it is
      // preserved per-transaction (a later recharge with a different % can never
      // rewrite its history). `amt` is the NET; gross = the pre-discount figure
      // (the bartender's typed gross when available, else derived from net+%).
      // 🆕 2026-07-07 (Khushi) — split the collected amount into a DIRECT part
      // (bill overage — never enters the wallet) and a WALLET part (genuine
      // top-up beyond the shortfall). Walk-ins are 100% direct. Tenders are
      // consumed in entry order: direct first, remainder to the wallet.
      const directAmt = walkin ? amt : (deficit > 0 ? Math.min(amt, deficit) : 0);
      const walletAmt = amt - directAmt;
      const collectTenders: Array<{ method: string; amount: number }> = [];
      if (rcMethod === "split" && splitArg) {
        if (splitArg.cash) collectTenders.push({ method: "cash", amount: splitArg.cash });
        if (splitArg.upi) collectTenders.push({ method: "upi", amount: splitArg.upi });
        if (splitArg.card) collectTenders.push({ method: "card", amount: splitArg.card });
      } else {
        collectTenders.push({ method: rcMethod, amount: amt });
      }
      const directTenders: Array<{ method: string; amount: number }> = [];
      const walletTenders: Array<{ method: string; amount: number }> = [];
      let remDirect = directAmt;
      for (const t of collectTenders) {
        const take = Math.min(t.amount, remDirect);
        if (take > 0) directTenders.push({ method: t.method, amount: take });
        if (t.amount - take > 0) walletTenders.push({ method: t.method, amount: t.amount - take });
        remDirect -= take;
      }
      if (directAmt > 0) {
        await recordPendingDirectPayment(cover.id, directAmt, directTenders, staffName);
      }
      let newBal = bal;
      let rcTx: HodTransaction | null = null;
      if (walletAmt > 0) {
        const rcGross = barDiscPct > 0
          ? ((!walkin && rcAmtTouched && rcBaseAmt > amt && directAmt === 0) ? Math.round(rcBaseAmt) : Math.round(walletAmt / (1 - barDiscPct / 100)))
          : walletAmt;
        const wMethod = (walletTenders.length > 1 ? "split" : (walletTenders[0]?.method || rcMethod)) as typeof rcMethod;
        const wSplit = walletTenders.length > 1
          ? walletTenders.reduce((s, t) => { (s as Record<string, number>)[t.method] = ((s as Record<string, number>)[t.method] || 0) + t.amount; return s; }, {} as { cash?: number; upi?: number; card?: number })
          : undefined;
        const res = await rechargeCover(
          cover.id, walletAmt, wMethod, staffName, wSplit, bal,
          { discountPct: barDiscPct, grossAmount: rcGross },
        );
        newBal = res.newBalance;
        rcTx = res.tx;
      }
      // 🆕 2026-06-03 v3.217 (Khushi BUG) — COMPLETE optimistic update. Previously we
      // only patched coverBalance; the transactions array waited on the realtime
      // listener (which stalls on venue wifi). The "AWAIT TICK" gate reads
      // cv.transactions, so a fresh bartender recharge didn't supersede a stale
      // unverified online top-up until the listener caught up → PRINT KOT+BILL
      // wouldn't appear until the bartender tapped another button. Now we append
      // the exact tx Firestore wrote so the gate clears instantly.
      setCv((prev) => {
        const prevTxs = (prev as unknown as { transactions?: HodTransaction[] }).transactions || [];
        // Idempotent: if the realtime listener already delivered this exact tx
        // (same timestamp + type + amount), don't append a duplicate.
        const already = !rcTx || prevTxs.some(
          (t) => t && rcTx && t.timestamp === rcTx.timestamp && t.type === rcTx.type && t.amount === rcTx.amount,
        );
        const nextTxs = already || !rcTx ? prevTxs : [...prevTxs, rcTx];
        // 🆕 2026-06-05 v3.222 — `newBal` is the OPTIMISTIC balance (our local
        // balance + amount). If the live listener already delivered a FRESHER
        // value (e.g. another tablet recharged this cover first), don't stomp it
        // with a stale-lower number — take the max. The next snapshot carries the
        // authoritative server total either way (increment keeps it correct).
        const prevBal = (prev as unknown as { coverBalance?: number }).coverBalance || 0;
        // 🆕 2026-07-07 — optimistic pendingDirect so the CTA math (canActivate,
        // deficit) is right immediately, before the listener catches up.
        const prevPd = Math.max(0, Number((prev as unknown as { pendingDirect?: { amount?: number } }).pendingDirect?.amount) || 0);
        return { ...prev, coverBalance: Math.max(prevBal, newBal), transactions: nextTxs,
          ...(directAmt > 0 ? { pendingDirect: { amount: prevPd + directAmt, tenders: directTenders, at: new Date().toISOString(), by: staffName } } : {}) } as typeof prev;
      });
      setLastRcAmt(amt);
      setLastRcTime(Date.now());
      setRcAmt("");
      setRcAmtTouched(false); // allow deficit auto-prefill to work again next time
      setRcBaseAmt(0);
      setRcSplit({ cash: "", upi: "", card: "" });
      // 🔴 2026-05-25 (Khushi) — show an explicit OK-popup instead of a toast.
      // Bartender MUST click OK to continue. After OK, recharge panel auto-
      // closes and PRINT KOT + BILL is right there.
      // 🔴 2026-05-25 v2 (Khushi screenshot) — CLOSE the yellow recharge
      // popover BEFORE showing the green popup, otherwise the yellow panel
      // visibly stays behind/around the popup and confuses the bartender.
      setRechargeOpen(false);
      if (willAutoSend) {
        // 🆕 2026-07-04 (Khushi) — capture the tender(s) JUST collected so the
        // chit prints "Paid by CASH/CARD/UPI". Stashed in a ref so a send-fail
        // RETRY (the green PRINT KOT+BILL CTA) reprints the same lines.
        // 🆕 2026-07-07 — now also fires for COVER deficit collects (direct
        // overage), not just walk-ins. collectTenders was built above.
        pendingWalkInTendersRef.current = collectTenders.length ? collectTenders : null;
        // 🆕 v3.275 — collected → SEND the order + print KOT+BILL in the same tap.
        // Pass balanceOverride (wallet part only — direct money is NOT wallet) plus
        // the just-recorded pendingDirect amount so the stale `bal`/`cv` closures
        // don't trip doActivate's guard — the server re-reads the REAL numbers.
        // doActivate SWALLOWS its own errors (never throws), so we read its explicit
        // boolean: false ⇒ money was collected but the SEND failed. The pendingDirect
        // is persisted server-side, so the normal green PRINT KOT+BILL CTA will send
        // this exact order — warn the bartender NOT to collect again.
        const sent = await doActivate(true, newBal, collectTenders.length ? collectTenders : undefined, directAmt > 0 ? pendingDirectAmt + directAmt : undefined);
        if (!sent) {
          showToast(`✅ ₹${amt.toLocaleString("en-IN")} COLLECTED — tap PRINT KOT+BILL to send. DO NOT charge again.`);
        }
      } else {
        setRechargeSuccess({ amount: amt, newBalance: newBal, method: rcMethod });
      }
    } catch (e: any) {
      // 🆕 2026-06-05 v3.221 — a stalled-network transaction now REJECTS with
      // NETWORK_SLOW (instead of hanging forever and freezing the screen). Tell
      // the bartender plainly + nudge them to RESCAN before re-charging, because
      // the first attempt may still land server-side (the 60s duplicate-confirm
      // guard above protects against an accidental double if they retry).
      const m = String(e?.message || e);
      if (m.includes("NETWORK_SLOW")) {
        showToast("⚠ NETWORK SLOW — recharge may still be processing. Wait ~10s & RESCAN the wallet before charging again.");
      } else {
        showToast(`Error: ${e.message}`);
      }
    }
    setRcBusy(false);
  };

  // 🆕 2026-07-16 (owner: CASH & CARRY v2) — the standalone CUMULATIVE
  // "PRINT BILL" is GONE. Every bill is a per-round invoice printed by the
  // combined KOT+BILL path. This handler is now ONLY the paper-jam reprint:
  // it re-prints the LAST round's bill as a DUPLICATE (same serial, same
  // items, same money — never a new invoice, never counted by any report).
  const handleThermalBill = async () => {
    if (billBusy) return;
    const prevCount = cv.walletBillPrintCount || 0;
    if (prevCount === 0) { showToast("No bill printed yet — nothing to reprint."); return; }
    const billableRounds = (cv.tabRounds || []).filter((rd) => rd && (rd.status === "activated" || rd.status === "served"));
    if (billableRounds.length === 0) { showToast("No activated rounds — nothing to reprint."); return; }
    // Reprint carries the LAST bill's serial — never allocates a new one.
    const log = (cv.walletBillPrintLog || []) as Array<{ invoiceNumber?: string; billNumber?: string; at?: string; roundBill?: boolean }>;
    const lastLog = log.length ? log[log.length - 1] : undefined;
    // 🆕 2026-07-16 (architect) — reprint the LAST BILLED round, not merely the
    // latest activated one: a KOT-only round activated AFTER the last bill must
    // never ride out under the previous bill's serial. Billed round = latest
    // round activated ON/BEFORE the last bill's timestamp (+2 min clock slack:
    // KOT+BILL prints the bill seconds after activation). Fallback: latest round.
    const lastBillMs = lastLog?.at ? new Date(lastLog.at).getTime() : 0;
    const roundMs = (rd: { activatedAt?: string }) => rd.activatedAt ? new Date(rd.activatedAt).getTime() : 0;
    const billedCandidates = lastBillMs > 0
      ? billableRounds.filter((rd) => roundMs(rd) <= lastBillMs + 120_000)
      : billableRounds;
    const pool = billedCandidates.length > 0 ? billedCandidates : billableRounds;
    const lastRound = pool.reduce((a, b) => (roundMs(b) >= roundMs(a) ? b : a));
    const allItems: HodOrderItem[] = ((lastRound.items || []) as HodOrderItem[]).filter((it) => it && it.qty > 0);
    if (allItems.length === 0) { showToast("Last round has no items — nothing to reprint."); return; }
    if (!(await centeredConfirm("REPRINT BILL", "Reprint the LAST bill as a DUPLICATE chit? (Paper jam / torn chit only.)", "YES", "CANCEL", true))) return;
    // 🆕 2026-07-25 (owner) — REPRINT accountability: reason + approver land on
    // the posKOTs duplicate doc → Audit → Duplicate Bills tab. Cancel = abort.
    const _rpReason = await centeredTextPrompt("DUPLICATE REASON", "WHY is a duplicate needed?\n(e.g. paper jam, customer copy, torn chit)", { brutalist: true });
    if (!_rpReason || !_rpReason.trim()) return;
    const _rpApprover = await centeredTextPrompt("APPROVED BY", "APPROVED BY (manager name):", { brutalist: true });
    if (_rpApprover === null) return;
    const reprintReason = _rpReason.trim().slice(0, 200);
    const reprintApprovedBy = (_rpApprover || "").trim().slice(0, 60);
    // Per-round scOn/discountPct stamps honored so the duplicate totals exactly
    // match the original round bill (mixed-SC nights stay correct).
    const amts = computeCumulativeBreakdownFromRounds([lastRound] as any, barDiscPct, scOn);
    const finalAmount = amts.total;
    const floor: TabletFloor = tableFloorForIdOrNull(cv.tableId) || normalizeBarPrintFloor(getTabletFloor());
    const tokenForPrint = getNextToken();
    setLastToken(tokenForPrint);
    setBillBusy(true);
    const billBase = (cv.ref || cv.id.slice(-6)).toUpperCase();
    const printNumber = lastLog?.invoiceNumber || (cv as any).invoiceNumber || lastLog?.billNumber || `${billBase}-${prevCount}`;
    // Audit row recorded as an explicit DUPLICATE (forceDuplicate) so no report
    // ever sums it; bookkeeping in background — the paper prints instantly.
    // 🆕 2026-07-23 — journaled too (write-ahead + idempotent retry): the
    // DUPLICATE row matters for GST dedup, so it must land 100% as well.
    {
      const dupPrintId = mintPrintId();
      const dupArgs = {
        by: staffName, total: finalAmount, itemCount: allItems.length,
        billNumberBase: billBase,
        hasNewRoundSinceLastBill: false,
        forceDuplicate: true,
        subtotal: amts.subtotal, discount: amts.discount,
        serviceCharge: amts.serviceCharge, tax: amts.cgst + amts.sgst,
      };
      journalBillRecord(dupPrintId, cover.id, dupArgs);
      recordWalletBillPrint(cover.id, { ...dupArgs, printId: dupPrintId })
        .then(() => clearJournaledBill(dupPrintId))
        .catch(() => { void flushBillJournal(); });
    }
    try {
      const ok = await printBill({
        tableId: cv.tableId || cv.ref || "WALLET",
        floorLabel: physicalFloorLabel({ floorLabel: cv.floorLabel, tableId: cv.tableId, tabletFloor: floor }) || "Unknown",
        customerName: cv.name,
        staff: staffName,
        items: allItems.map((i) => ({ n: i.n, p: i.p, qty: i.qty, t: i.t, alc: i.alc })),
        amounts: { subtotal: amts.subtotal, serviceCharge: amts.serviceCharge, cgst: amts.cgst, sgst: amts.sgst, discount: amts.discount, roundOff: amts.roundOff, total: finalAmount, discountPct: barDiscPct },
        billNumber: printNumber,
        isDuplicate: true,
        reprintReason,
        reprintApprovedBy: reprintApprovedBy || undefined,
        // 🆕 2026-07-16 — the duplicate INHERITS the roundBill identity of the
        // bill it re-prints so GST dedup lands both on the SAME key.
        roundBill: !!lastLog?.roundBill,
        tabletFloor: floor,
        token: tokenForPrint,
      });
      if (ok) {
        // B2/B9 — full-screen success overlay so bartender CANNOT miss it.
        setBillDone({ billNumber: printNumber, total: finalAmount, itemCount: allItems.length, isDuplicate: true });
      } else {
        showToast("❌ Bill print failed — check Firestore.");
      }
    } catch (e: any) { showToast("❌ Bill print failed: " + e.message); }
    setBillBusy(false);
  };

  // 🆕 2026-07-06 (Khushi PARK & NEXT) — persist the in-progress cart as a
  // "preparing" round (source bar_parked) and close the wallet so the
  // bartender can serve the next guest while THIS guest finishes paying.
  // ZERO money moves — the parked round is billed later via the normal
  // PRINT KOT+BILL path (it surfaces through preOrderItems on reopen).
  // Fail-open: on ANY error the cart stays on screen, nothing is lost.
  const doPark = async () => {
    if(!validNyeDraft(Object.values(cart),liveCategories,menuOverrides))return;
    if (parkBusy || rcBusy || actBusy || billBusy) return;
    const items: HodOrderItem[] = Object.values(cart).map((ci) => {
      const ciNote = (ci.note || "").trim();
      return { n: ci.n, p: ci.p, qty: ci.qty, cat: ci.cat || "", t: ci.t, alc: ci.alc, ...(ci.nyeBar?{nyeBar:ci.nyeBar}:{}),...(ci.nyeRouteSource?{nyeRouteSource:ci.nyeRouteSource}:{}),...(ci.nyeKitchen?{nyeKitchen:ci.nyeKitchen}:{}),...(ci.nyePrep?{nyePrep:ci.nyePrep}:{}),...(ci.nyeFixed&&ci.isVeg!==undefined?{v:ci.isVeg}:{}), ...(ciNote ? { note: ciNote } : {}) };
    });
    if (items.length === 0) { showToast("Nothing to park — cart is empty"); return; }
    setParkBusy(true);
    try {
      // Same adjusted math the PENDING ORDER card shows — the ₹ the guest was quoted.
      const total = Math.round(cartBreakdown.grandTotal);
      await parkBarOrder(cover.id, items, total, staffName, { scOn, discountPct: barDiscPct, note: roundNote.trim() });
      setCart({});
      setRoundNote("");
      onClose();
    } catch (e) {
      showToast(`❌ Park failed — order kept on screen. ${(e as Error)?.message || "Try again."}`);
    } finally {
      setParkBusy(false);
    }
  };

  // 🆕 2026-08-01 — forceActivate: internal flag used ONLY by the confirmed
  // COOLDOWN retry. It re-runs the ENTIRE flow (KOT + KDS + bill) with
  // force:true. Before this, the retry was a stripped inline copy that
  // debited the wallet but printed NO KOT and NO bill — on 31 Jul that left
  // ₹3,980 of HODENT504142's wallet with no KOT and no invoice anywhere.
  const doActivate = async (alsoBill: boolean = false, balanceOverride?: number, tendersOverride?: Array<{ method: string; amount: number }>, pendingDirectOverride?: number, forceActivate: boolean = false) => {
    if (preOrderItems.some(incompleteCombo)) { showToast(comboCorrection); return false; }
    if(!validNyeDraft(Object.values(cart),liveCategories,menuOverrides))return false;
    // 🆕 2026-07-31 (review) — SYNCHRONOUS re-entrancy lock. actBusy state
    // updates async, so a rapid double-tap could enter doActivate twice in the
    // same frame → two activations (and with force:true on the confirm retry,
    // a real double charge). The ref flips instantly; second tap is a no-op.
    if (actBusyRef.current) return false;
    actBusyRef.current = true;
    try {
    const allItems: HodOrderItem[] = [];
    // Carry tax class `t` end-to-end so wallet debit matches what the customer was shown.
    preOrderItems.forEach((it) => allItems.push({ ...(it.nyeBar?{nyeBar:it.nyeBar}:{}),...(it.nyeRouteSource?{nyeRouteSource:it.nyeRouteSource}:{}),...(it.nyeKitchen?{nyeKitchen:it.nyeKitchen}:{}),...(it.nyePrep?{nyePrep:it.nyePrep}:{}),n: it.n, p: it.p, qty: it.qty, cat: it.cat || "", t: it.t || "drink", alc: it.alc, v: it.v }));
    Object.values(cart).forEach((ci) => {
      // 🆕 2026-07-03 — per-item note: dedupe ALSO matches the note so "2× Fries"
      // and "1× Fries — extra crispy" stay separate KOT lines (mirrors printKOT's
      // own name|price|veg|note dedupe key).
      const ciNote = (ci.note || "").trim();
      const existing = allItems.find((a) => a.n === ci.n && a.p === ci.p && (a.t || "drink") === ci.t && ((a.note || "").trim() === ciNote));
      if (existing) existing.qty += ci.qty;
      else allItems.push({ n: ci.n, p: ci.p, qty: ci.qty, cat: ci.cat || "", t: ci.t, alc: ci.alc, ...(ci.nyeBar?{nyeBar:ci.nyeBar}:{}),...(ci.nyeRouteSource?{nyeRouteSource:ci.nyeRouteSource}:{}),...(ci.nyeKitchen?{nyeKitchen:ci.nyeKitchen}:{}),...(ci.nyePrep?{nyePrep:ci.nyePrep}:{}),...(ci.nyeFixed&&ci.isVeg!==undefined?{v:ci.isVeg}:{}), ...(ciNote ? { note: ciNote } : {}) });
    });
    if (!allItems.length) { showToast("Select items first"); return false; }
    if (isExpired) { showToast("Wallet has expired. Cannot activate."); return false; }
    // v3.114 — SINGLE SOURCE OF TRUTH for activation total. Uses
    // computePrintAmounts so it honors barDiscPct + scOn, matching exactly
    // what the canActivate gate, ADD ROUND label, deficit/recharge prefill,
    // and the printed bill all use. Pre-v3.114 this used computeHodBreakdown
    // which ignored discount/SC → wallet would debit more than the bill.
    const total = computePrintAmounts(allItems).total;
    // 🆕 2026-06-13 v3.274 — the walk-in COLLECT-&-SEND path tops up the cover with the
    // exact bill amount immediately before calling this, but the `bal` closure from the
    // current render is still stale (₹0). It passes the post-collect balance via
    // balanceOverride so this client-side guard isn't tripped. The server-side
    // activateCoverOrder transaction independently re-reads the REAL cover balance, so a
    // wrong/forged override can never let an order through unpaid.
    const effBal = (balanceOverride != null) ? balanceOverride : bal;
    // 🆕 2026-07-07 (Khushi) — a DIRECT overage payment (pendingDirect) counts
    // toward this bill without ever entering the wallet. The COLLECT-&-SEND
    // path passes the just-recorded amount via pendingDirectOverride (the cv
    // closure is stale that render); otherwise read the live cover state.
    const effPending = (pendingDirectOverride != null) ? pendingDirectOverride : pendingDirectAmt;
    if (total > effBal + effPending) { showToast("Insufficient balance. Recharge first."); return false; }

    // V4 2026-05-11 — webhook tick gate. If a recent online recharge has not
    // yet been server-verified AND we're inside the 60-sec block window,
    // refuse to activate with a friendly countdown message. After 60 sec the
    // activation IS allowed but lands with `pendingWebhookTick:true` so the
    // admin sees it (handled inside activateCoverOrder via the staff arg
    // suffix below — keeps the activation path single-source-of-truth).
    if (pendingTickStillBlocking) {
      const sLeft = Math.ceil((PENDING_TICK_FAIL_OPEN_MS - pendingTickAgeMs) / 1000);
      showToast(`⏳ AWAITING ✅ WEBHOOK TICK — ${sLeft}s left (or accept and flag)`);
      return false;
    }
    // V4 2026-05-11 — fail-open: open the SCREENSHOT modal BEFORE letting
    // the bartender activate. Forces them to visually confirm the customer's
    // UPI app shows success (with ref ID) so Khushi can reconcile next
    // morning. We do NOT proceed with activate() yet — the modal's submit
    // handler will set screenshotPrompt to null AND re-trigger doActivate.
    if (pendingTickFailOpen && !screenshotPrompt) {
      setScreenshotPrompt({
        paymentId: pendingOnlineTopUp?.paymentId || "",
        expectedAmount: pendingOnlineTopUp?.amount || 0,
        resume: { alsoBill, balanceOverride, tendersOverride, pendingDirectOverride },
      });
      setSsUpiRef("");
      setSsPhoneSeen((cv as any).phone || (cv as any).customerPhone || "");
      setSsNote("");
      return false;
    }
    // Mark staff with PENDING-TICK suffix when we're fail-opening so the
    // tx audit row + downstream Reports/Live-Monitor can detect it without
    // a schema change to activateCoverOrder. Hoisted OUT of the try block
    // so the COOLDOWN retry path below can also reuse it (V4 audit fix).
    const staffArg = pendingTickFailOpen
      ? `${staffName} [PENDING-TICK pay_${(pendingOnlineTopUp?.paymentId || "").slice(-8)}${
          ssUpiRef ? ` SCREENSHOT upi_${ssUpiRef.replace(/\s+/g, "").slice(-12)}` : " NO-SCREENSHOT"
        }]`
      : staffName;
    // 🆕 v3.275 — doActivate now reports whether the order was actually SENT.
    // The walk-in COLLECT-&-SEND path needs to know if money was collected but
    // the send then failed (so it can warn "tap PRINT KOT+BILL, do NOT charge
    // again"). doActivate swallows its own errors internally, so a thrown error
    // never reaches the caller — this explicit boolean is the reliable signal.
    let activated = false;
    setActBusy(true);
    try {
      // 🆕 2026-06-30 — stamp the bartender's per-round SC toggle + discount onto
      // the round so a mixed-SC tab (some rounds SC-on, some off) totals correctly.
      const result = await activateCoverOrder(cover.id, allItems, total, staffArg, { scOn, discountPct: barDiscPct, note: roundNote.trim(), ...(forceActivate ? { force: true } : {}) });
      // ⚡ 2026-07-26 (owner: "Saturday night PRINT KOT+BILL takes 30s") — kick
      // off the invoice-serial allocation the INSTANT the activation commits,
      // so it overlaps the KOT enqueue / KDS mirror / state sync below instead
      // of starting cold inside the bill block. Allocated ONLY after a
      // successful activation (a bill WILL be attempted), so a failed/cooldown
      // activation can never burn a GST serial. Fail-open: error → "" →
      // legacy ref-N number, exactly as before.
      const allocPromiseB: Promise<string> | null = alsoBill
        ? allocateInvoiceNumber().catch(() => "")
        : null;
      sessionStorage.setItem(cooldownKey, new Date().toISOString());
      setCart({});
      // V3 2026-05-11 BUGFIX — sync local cv state IMMEDIATELY after activate
      // so the wallet header shows the correct new balance + rounds without
      // waiting for subscribeToCover's next snapshot (which can be 1-2s late
      // and may serve stale cached data first → caused "₹0 balance / Guest
      // name" flash that Khushi reported). Mirrors what doRecharge does at
      // line ~373. Subscription will overwrite this with the canonical server
      // value when it arrives — no harm in pre-applying the same value here.
      setCv((prev) => ({
        ...prev,
        coverBalance: result.newBalance,
        // 🆕 2026-07-07 — the wallet was debited only (total − direct part);
        // pendingDirect is consumed server-side by activateCoverOrder.
        coverUsed: (prev.coverUsed || 0) + Math.max(0, total - Math.min(effPending, total)),
        pendingDirect: null,
        tabRounds: result.updatedRounds,
        lastActivatedAt: new Date().toISOString(),
        lastActivatedBy: staffName,
        pendingOrder: null,
      }));
      setActResult({ total, newBal: result.newBalance, note: allItems.map((it) => `${it.qty}x ${it.n}`).join(", ") });

      // 🆕 2026-05-26 — pairing token. SAME token rides the matching Bill
      // chit below (alsoBill path) so cashier/runner can pair at a glance.
      const tokenForActivate = getNextToken();
      const servingFloor: TabletFloor = tableFloorForIdOrNull(cv.tableId) || normalizeBarPrintFloor(getTabletFloor());
      setLastToken(tokenForActivate);
      printKOT({
        tableId: cv.tableId || cv.ref || "",
        floorLabel: physicalFloorLabel({ floorLabel: cv.floorLabel, tableId: cv.tableId, tabletFloor: servingFloor }) || "Unknown",
        customerName: cv.name || "", staff: staffName,
        bookingRef: cv.ref || "", reservationId: cover.id,
        punchedBy: result.activatedRound?.placedBy ||
          (/^customer_self_order(?:_bar)?$/.test(result.activatedRound?.source || "") ? "Customer self-order" : staffName),
        punchedAt: result.activatedRound?.placedAt,
        customerPhone: (cv as any).phone || (cv as any).customerPhone || "",
        roundNum: (cv.transactions || []).filter((t) => t.type === "activate").length + 1,
        items: allItems, roundTotal: total,
        token: tokenForActivate, roundNote: roundNote.trim(), kdsFoodOnly: true,
        tabletFloor: servingFloor,
      }).catch(() => {});


      // 2026-05-14 — COMBINED "PRINT KOT + BILL" path. Used by ground-floor
      // cash-and-carry where bartender wants both prints in one tap.
      // 🆕 2026-07-16 — bills ONLY the round just activated (true cash & carry;
      // see roundBill block below). Falls back to actDone (KOT-only success
      // screen) if billing fails — KOT is already printed and wallet already
      // debited so we never lose audit.
      if (alsoBill) {
        try {
          // 🆕 2026-07-16 (owner: CASH & CARRY v2) — TRUE ROUND-ONLY BILLS. Each
          // KOT+BILL round is its OWN complete invoice: the RECORD, the posKOTs
          // bill doc AND the paper chit all cover ONLY the round just served,
          // with a FRESH sequential invoice serial every time (roundBill:true).
          // No cumulative bill exists anywhere anymore — reports SUM the marked
          // round bills per wallet (legacy nights keep the latest-non-dup rule).
          const paperAmts = computePrintAmounts(allItems);
          const finalB = paperAmts.total;
          const floorB: TabletFloor | null = servingFloor;
          // 2026-05-15 (Khushi UX) — CASH & CARRY. Combined PRINT KOT+BILL
          // ALWAYS includes the round we just activated → by definition a
          // fresh round bill, never a duplicate of the prior one.
          // ⚡ 2026-06-25 — combined KOT+BILL is ALWAYS a fresh round → never a
          // duplicate. Print the chit INSTANTLY off an optimistic bill number;
          // persist the canonical record (count + audit log) in the background
          // so this 2nd Firestore transaction can't add a 15s stall to the print.
          const billBaseB = (cv.ref || cv.id.slice(-6)).toUpperCase();
          const optBillNumberB = `${billBaseB}-${(cv.walletBillPrintCount || 0) + 1}`;
          // 🆕 2026-07-09 (Khushi) — persist payment mode on the cover doc so
          // Audit popup can show "Paid by CASH / UPI / CARD" for walk-in covers.
          // tendersOverride = collectTenders passed in by doRecharge.
          const _pmMode = tendersOverride && tendersOverride.length === 1
            ? tendersOverride[0].method
            : tendersOverride && tendersOverride.length > 1 ? "split" : undefined;
          const activatedRound = result.activatedRound;
          const directAmount = Math.min(finalB, Math.max(0, Number(activatedRound?.directPaid) || 0));
          const directTenders = tendersOverride?.length ? tendersOverride
            : (isWalkinCover ? pendingWalkInTendersRef.current || [] : []);
          // The committed activation records the direct share. The remainder
          // was debited from the wallet, not newly collected cash.
          const roundTenders = [
            ...(finalB > directAmount ? [{ method: "wallet", amount: finalB - directAmount }] : []),
            ...directTenders,
          ];
          const recordArgsB = {
            by: staffName, total: finalB, itemCount: allItems.length,
            billNumberBase: billBaseB,
            hasNewRoundSinceLastBill: true,
            roundBill: true,
            subtotal: paperAmts.subtotal, discount: paperAmts.discount,
            serviceCharge: paperAmts.serviceCharge, tax: paperAmts.cgst + paperAmts.sgst,
            paymentMode: roundTenders.length > 1 ? "split" : roundTenders[0]?.method || _pmMode,
            tenders: roundTenders,
          };
          // 🆕 2026-07-16 — EVERY round bill allocates a FRESH sequential serial
          // (never reuses cv.invoiceNumber — that's only round 1's number).
          // Allocate first in its own fast txn, record with it pre-supplied;
          // fail-open to the legacy ref-N so a bill never fails to print.
          let printNumberB = "";
          {
            let allocatedB = "";
            try {
              // ⚡ 2026-07-26 — the allocation started right after the
              // activation committed (allocPromiseB above), so it has already
              // been running in parallel with the KOT enqueue. Same 5s cap as
              // before (a shorter cap would raise the odds of the record txn
              // allocating a SECOND serial while this one is still in flight).
              allocatedB = await Promise.race([
                allocPromiseB ?? allocateInvoiceNumber().catch(() => ""),
                new Promise<string>((res) => setTimeout(() => res(""), 5000)),
              ]);
            } catch { allocatedB = ""; }
            // 🆕 2026-07-23 (owner: "GST must be 100% even if network is down") —
            // WRITE-AHEAD JOURNAL. The record args are persisted on-device BEFORE
            // the txn is attempted; the journal entry is cleared ONLY on a
            // confirmed commit. If the write fails/times out (2026-07-22: two
            // rounds lost this way — ₹879 + ₹840 missing from the GST register),
            // the flusher retries every 30s + on reconnect until it lands.
            // printId makes retries idempotent — never a double record.
            const printIdB = mintPrintId();
            const finalArgsB = allocatedB ? { ...recordArgsB, preAllocatedInvoice: allocatedB } : recordArgsB;
            const durableB = journalBillRecord(printIdB, cover.id, finalArgsB);
            const recB = recordWalletBillPrint(cover.id, { ...finalArgsB, printId: printIdB });
            recB.then(() => clearJournaledBill(printIdB)).catch(() => { void flushBillJournal(); });
            try {
              // 🆕 2026-07-23 (architect) — if the journal could NOT be durably
              // persisted (localStorage full/blocked), we must NOT bail at 6s:
              // wait the full txn timeout so the record lands (or fails LOUDLY)
              // while we still hold the staff's attention.
              const resB = durableB
                ? await Promise.race([
                    recB,
                    new Promise<never>((_, rej) => setTimeout(() => rej(new Error("slow")), 6000)),
                  ])
                : await recB;
              printNumberB = resB.invoiceNumber || resB.billNumber;
            } catch {
              printNumberB = allocatedB || optBillNumberB; // fail-open: bg/journal retry still stores the real serial
              if (!durableB) {
                showToast("🚨 BILL RECORD NOT SAVED (storage + network failed) — keep this tablet ON; it will keep retrying. Tell the manager.");
              }
            }
          }
          // 🆕 2026-07-04 (Khushi) — WALK-IN payment method on the paper bill.
          // A bar/cashier walk-in COLLECTS the exact bill at SEND time; the
          // collected tender(s) come from doRecharge (tendersOverride) or, on a
          // send-fail RETRY via the green PRINT KOT+BILL CTA, from the retained
          // ref. print-server formatBill then prints "Paid by CASH/CARD/UPI
          // Rs.X" at the bottom. Scoped to walk-ins so a normal wallet cash-&-
          // carry bill (settled from pre-loaded balance) is never mislabelled.
          // Fail-open: no tender → the chit simply omits the line.
          // 🆕 2026-07-07 — also print the tender line for COVER bills that had a
          // direct overage collect (tendersOverride is passed by that path too).
          const walkInTenders = roundTenders;
          const okB = await printBill({
            tableId: cv.tableId || cv.ref || "WALLET",
            reservationId: cover.id,
            floorLabel: physicalFloorLabel({ floorLabel: cv.floorLabel, tableId: cv.tableId, tabletFloor: floorB }) || "Unknown",
            customerName: cv.name,
            staff: staffName,
            // 🆕 2026-07-16 — ROUND-ONLY: doc items/amounts = this round only
            // (no more cumulative/paper duality — the doc IS the chit).
            items: allItems.map((i) => ({ n: i.n, p: i.p, qty: i.qty, t: i.t, alc: i.alc })),
            amounts: { subtotal: paperAmts.subtotal, serviceCharge: paperAmts.serviceCharge, cgst: paperAmts.cgst, sgst: paperAmts.sgst, discount: paperAmts.discount, roundOff: paperAmts.roundOff, total: paperAmts.total, discountPct: barDiscPct },
            billNumber: printNumberB,
            isDuplicate: false,
            roundBill: true,
            tabletFloor: floorB,
            token: tokenForActivate,
            tenders: walkInTenders,
          });
          if (okB) {
            // Walk-in bill printed with its tender → clear so it can't reprint
            // on a later unrelated bill for the same mounted cover.
            pendingWalkInTendersRef.current = null;
            // Success overlay reflects the PRINTED chit (this round), not the cumulative tab.
            setBillDone({ billNumber: printNumberB, total: paperAmts.total, itemCount: allItems.length, isDuplicate: false, withKot: true });
          } else {
            showToast("✅ KOT printed but ❌ bill print failed — try PRINT BILL");
            setActDone(true);
          }
        } catch (e: any) {
          showToast(`✅ KOT printed but bill failed: ${e?.message || e}`);
          setActDone(true);
        }
      } else {
        setActDone(true);
      }
      activated = true; // order WAS sent (round created server-side, even if bill print failed)
    } catch (e: any) {
      const msg = e?.message || String(e);
      if (msg.startsWith("COOLDOWN:")) {
        const [, secs, by] = msg.split(":");
        // 🆕 2026-08-09 (cashier collision) — on a WALK-IN, when the wallet was
        // just activated by a DIFFERENT cashier, the two counters almost
        // certainly grabbed the same walk-in for two separate customers.
        // "Activate again" would print BOTH orders onto one shared tab —
        // offer to MOVE this cashier's pending items to a fresh walk-in
        // instead (no re-punching). CANCEL falls through to the old popup for
        // the rare genuine same-tab case.
        const byClean = String(by || "").trim();
        const otherCashier = !!byClean && byClean.toLowerCase() !== staffName.trim().toLowerCase();
        if (isWalkinCover && otherCashier && onSwitchCover) {
          const move = await centeredConfirm(
            "⚠ SHARED WALK-IN!",
            `${byClean} billed on this walk-in ${secs}s ago from another counter — your order looks like a SEPARATE customer.\n\nMove YOUR items to a NEW walk-in?\n(Recommended — keeps the two bills separate. Nothing to re-punch.)`,
            "YES — NEW WALK-IN", "NO — SAME BILL", true,
          );
          if (move) {
            try {
              const fresh = await moveParkedOrderToNewWalkin(cover.id, staffName,
                { items: allItems, scOn, discountPct: barDiscPct, note: roundNote.trim() });
              showToast(`✅ Moved to ${fresh.name} — now tap PRINT KOT + BILL again`);
              onSwitchCover(fresh);
            } catch (e2) {
              showToast(`❌ Move failed: ${(e2 as Error)?.message || e2} — order unchanged, try again`);
            }
            setActBusy(false);
            return false;
          }
        }
        if (await centeredConfirm("ACTIVATE AGAIN?", `This wallet was activated ${secs}s ago by ${by}.\n\nActivate again for ₹${total}?`, "YES", "CANCEL", true)) {
          // 🆕 2026-08-01 (31-Jul invoice-loss fix) — the confirmed retry now
          // RE-RUNS the full doActivate flow with force:true instead of the
          // old stripped inline copy. The old copy debited the wallet but
          // printed NO KOT and wrote NO bill/invoice — even when the bartender
          // had tapped PRINT KOT+BILL. Every retry now produces the same KOT +
          // KDS mirror + journaled invoice as a first-tap punch.
          // Release the re-entrancy lock first or the recursive call no-ops.
          actBusyRef.current = false;
          setActBusy(false);
          return await doActivate(alsoBill, balanceOverride, tendersOverride, pendingDirectOverride, true);
        }
      } else if (msg.includes("NETWORK_SLOW")) {
        // 🆕 2026-06-05 v3.221 — stalled-network activate now rejects (vs freezing
        // the screen forever). The 30s in-transaction cooldown guard protects
        // against an accidental double-activate if the bartender retries.
        showToast("⚠ NETWORK SLOW — the KOT may still be processing. Wait ~10s & check the round before printing again.");
      } else {
        showToast(msg);
      }
    }
    setActBusy(false);
    return activated;
    } finally { actBusyRef.current = false; }
  };

  if (billDone) {
    const goldBg = billDone.isDuplicate ? "#FF5733" : "#23A094";
    const goldFg = billDone.isDuplicate ? "#FF5733" : "#23A094";
    return (
      <div style={{ position: "fixed", inset: 0, background: "#fff", zIndex: 9998, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ background: "#F4F4F0", border: "2px solid #000", borderRadius: 24, padding: "36px 28px", width: "100%", maxWidth: 380, textAlign: "center", boxShadow: "none"}}>
          <div style={{ fontSize: 56, marginBottom: 12 }}>{billDone.isDuplicate ? "⚠️" : (billDone.withKot ? "🖨✨" : "🖨")}</div>
          <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 22, fontWeight: 900, color: goldFg, marginBottom: 6 }}>
            {billDone.isDuplicate ? "DUPLICATE Bill Printed" : (billDone.withKot ? "KOT + BILL Printed!" : "Bill Printed!")}
          </div>
          <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 14 }}>{cv.name}</div>
          <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 10, padding: "10px 12px", marginBottom: 18, fontFamily: "monospace" }}>
            <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4 }}>BILL #</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: goldFg, letterSpacing: 1 }}>{billDone.billNumber}</div>
          </div>
          <div style={{ display: "flex", justifyContent: "center", gap: 24, marginBottom: 20 }}>
            <div>
              <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4 }}>Items</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: "#000" }}>{billDone.itemCount}</div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4 }}>Total</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: goldFg }}>₹{billDone.total.toLocaleString("en-IN")}</div>
            </div>
          </div>
          {billDone.isDuplicate && (
            <div style={{ fontSize: 12, color: "#FF5733", marginBottom: 14, fontWeight: 700 }}>
              ⚠ Chit will print "DUPLICATE / REPRINT" header.<br/>Do NOT hand a 2nd copy to the guest.
            </div>
          )}
          {/* v3.114 — Khushi: success modal must NOT auto-close the wallet.
              Bartender taps "DONE" to dismiss this confirmation and returns
              to the wallet view (still has its own × close button up top). */}
          {/* 🆕 v3.189 (Khushi) — was color:goldFg on background:goldBg (same
              teal → INVISIBLE "✓ DONE" label). Now WHITE text on the solid
              green/red surface + black border (Gumroad, high-contrast). */}
          <button onClick={() => { setBillDone(null); setActDone(false); setCart({}); setRoundNote(""); }}
            style={{ width: "100%", padding: 14, borderRadius: 12, background: goldBg, border: "2px solid #000", color: "#fff", fontSize: 15, fontWeight: 900, cursor: "pointer" }}>
            ✓ DONE
          </button>
        </div>
      </div>
    );
  }

  if (actDone && actResult) {
    return (
      <div style={{ position: "fixed", inset: 0, background: "#fff", zIndex: 9998, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ background: "#F4F4F0", border: "2px solid #000", borderRadius: 24, padding: "36px 28px", width: "100%", maxWidth: 380, textAlign: "center", boxShadow: "none"}}>
          <div style={{ fontSize: 56, marginBottom: 16 }}>✅</div>
          <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 24, fontWeight: 900, color: "#23A094", marginBottom: 8 }}>KOT Printed!</div>
          <div style={{ fontSize: 15, fontWeight: 700, color: "#000", marginBottom: 4 }}>{cv.name}</div>
          <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 20, wordBreak: "break-word" }}>{actResult.note}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 24, marginBottom: 20 }}>
            <div>
              <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4 }}>Deducted</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: "#FF5733" }}>-₹{actResult.total.toLocaleString("en-IN")}</div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 4 }}>Remaining</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: "#23A094" }}>₹{actResult.newBal.toLocaleString("en-IN")}</div>
            </div>
          </div>
          {/* v3.114 — stay on wallet view after KOT print; bartender closes
              manually via the × on the wallet header. */}
          <button onClick={() => { setActDone(false); setActResult(null); setCart({}); setRoundNote(""); }}
            style={{ width: "100%", padding: 14, borderRadius: 12, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 15, fontWeight: 900, cursor: "pointer", marginBottom: 10 }}>
            ✓ DONE
          </button>
        </div>
      </div>
    );
  }

  // 2026-06-14 — Apply LIVE category filter (admin Menu CRM). Fail-open to full menu when none live.
  const menuForPicker = liveCategories.length > 0 ? filterMenuByLiveCategories(MENU_ITEMS, liveCategories) : MENU_ITEMS;
  const menuGroups = GROUP_ORDER.filter((g) => menuForPicker.some((m) => m.group === g));
  // Fuzzy, typo-tolerant search across name, category, and group label.
  const _norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const _lev = (a: string, b: string): number => {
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
  const _wordMatch = (word: string, hay: string) => {
    if (!word) return true;
    if (hay.indexOf(word) >= 0) return true;
    if (word.length < 4) return false;
    const tokens = hay.split(" ");
    for (const t of tokens) {
      if (!t) continue;
      if (t.indexOf(word) >= 0) return true;
      const allow = word.length >= 7 ? 2 : 1;
      if (_lev(word, t) <= allow) return true;
    }
    return false;
  };
  const filteredItems = menuForPicker.filter((m) => {
    if (!m.available) return false;
    // Admin OOS — drop from picker (matches captain + customer wallet behavior).
    if (menuOverrides[ovKey(m.name)]?.outOfStock) return false;
    if (searchTerm) {
      const q = _norm(searchTerm);
      if (!q) return false;
      const groupLabel = (GROUP_LABELS[m.group] || m.group).toLowerCase();
      const hay = _norm(`${m.name} ${m.category} ${groupLabel}`);
      const words = q.split(" ").filter(Boolean);
      return words.every((w) => _wordMatch(w, hay));
    }
    return m.group === activeGroup;
  });
  const categories = [...new Set(filteredItems.map((m) => m.category))];

  return (
    <div style={{ position: "fixed", inset: 0, background: "#fff", zIndex: 9998, display: "flex", flexDirection: "column", color: "#000" }}>
      {toast && (
        <div style={{ position: "fixed", top: 16, left: "50%", transform: "translateX(-50%)", background: "#000", border: "2px solid #000", borderRadius: 8, padding: "10px 20px", fontSize: 13, fontWeight: 700, color: "#fff", zIndex: 99999, maxWidth: 320 }}>{toast}</div>
      )}

      {/* 2026-05-15 (Khushi UX) — pulse keyframe for low/over balance recharge nudge */}
      <style>{`@keyframes hodPulseRed{0%,100%{box-shadow:0 0 0 0 rgba(255,87,51,.65);}50%{box-shadow:0 0 0 8px rgba(255,87,51,0);}}@keyframes hodPulseGold{0%,100%{box-shadow:0 0 0 0 rgba(255,144,232,.65);}50%{box-shadow:0 0 0 8px rgba(255,144,232,0);}}`}</style>

      {/* 🆕 2026-05-26 v3.28 (Khushi screenshot — captain parity, take 2) —
          Header now clones CaptainMode TableCard header (CaptainMode.tsx
          lines ~3038-3224) 1:1: top row = REF (big gold) + WALLET label
          + ✅ ACTIVE / 🚫 EXPIRED status pill; BIG guest name (22px); stats
          row 👥 pax · 🕐 arrivalTime · 📱 phone (matches captain's exact
          icons & sizing — only the bits that exist on cv are rendered, so
          walk-in covers with no pax/time gracefully drop those slots);
          SHARE WALLET QR blue button (when cv.bookingRef present — copies
          hodclub.in/wallet?ref=X to clipboard and shows toast since bar
          has no QR modal yet — Khushi can paste straight into WhatsApp);
          AGGREGATOR red badge (when cv.aggregator/cv.source matches
          swiggy/zomato/eazydiner — parses from cv.source string like
          'aggregator_arrival_swiggy'). Right column unchanged: × close
          + ₹balance gold + 'inclusive of all taxes'. */}
      {(() => {
        const anyCv2 = cv as any;
        const aggRaw = (anyCv2.aggregator || anyCv2.source || "").toLowerCase();
        const aggMatch = ["swiggy", "zomato", "eazydiner", "dineout"].find((k) => aggRaw.includes(k)) || "";
        const aggLabel = aggMatch === "dineout" || aggMatch === "swiggy" ? "SWIGGY DINEOUT" : aggMatch ? aggMatch.toUpperCase() : "";
        const hasBookingRef = !!(anyCv2.bookingRef || cv.tableId);
        const onShareWallet = () => {
          const url = `https://hodclub.in/wallet?ref=${encodeURIComponent(cv.ref || "")}`;
          const cb = (navigator as any)?.clipboard;
          if (cb && typeof cb.writeText === "function") {
            try {
              const p = cb.writeText(url);
              if (p && typeof p.then === "function") {
                p.then(() => setToast("📲 WALLET LINK COPIED · paste in WhatsApp"))
                 .catch(() => setToast(`📲 ${url}`));
              } else {
                setToast("📲 WALLET LINK COPIED · paste in WhatsApp");
              }
            } catch { setToast(`📲 ${url}`); }
          } else {
            setToast(`📲 ${url}`);
          }
        };
        return (
          <div style={{ background: "#fff", borderBottom: "2px solid #000", padding: "14px 16px 12px", display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexShrink: 0, gap: 10, fontFamily: "'Space Grotesk','Manrope',sans-serif" }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                <span style={{ fontSize: 22, fontWeight: 900, color: "#000", letterSpacing: 0.4, fontVariantNumeric: "tabular-nums" }}>🪪 {cv.ref}</span>
                <span style={{ fontSize: 14, color: "#000", fontWeight: 700, letterSpacing: 0.3 }}>WALLET</span>
                {isExpired ? (
                  <span style={{ background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 12, fontWeight: 900, padding: "4px 10px", borderRadius: 10, letterSpacing: 0.5 }}>🚫 EXPIRED</span>
                ) : (
                  <span style={{ background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 12, fontWeight: 900, padding: "4px 10px", borderRadius: 10, letterSpacing: 0.5 }}>✓ ACTIVE</span>
                )}
                {cv.tier && <span style={{ fontSize: 11, fontWeight: 900, color: "#000", background: "#FF5733", padding: "3px 8px", borderRadius: 6, letterSpacing: 0.4, textTransform: "uppercase" }}>{cv.tier}</span>}
              </div>
              <div style={{ fontSize: 22, color: "#000", fontWeight: 900, letterSpacing: 0.2, lineHeight: 1.15, marginTop: 2, textTransform: "uppercase", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cv.name || "WALK-IN"}</div>
              {(() => {
                const anyCv = cv as any;
                const pax = anyCv.groupSize || anyCv.partySize || anyCv.pax;
                const arr = anyCv.actualArrivalTime || anyCv.arrivalTime || anyCv.bookingTime;
                if (!pax && !arr && !cv.phone) return null;
                return (
                  <div style={{ display: "flex", gap: 16, fontSize: 15, color: "#000", fontWeight: 800, marginTop: 6, flexWrap: "wrap", fontVariantNumeric: "tabular-nums" }}>
                    {pax && <span>👥 {pax}p</span>}
                    {arr && <span>🕐 {arr}</span>}
                    {cv.phone && <span>📱 {cv.phone}</span>}
                  </div>
                );
              })()}
              {hasBookingRef && (
                <button onClick={onShareWallet}
                  style={{ marginTop: 8, display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 12px", borderRadius: 6, cursor: "pointer", background: "#23A094", border: "2px solid #000", fontSize: 12, fontWeight: 900, color: "#fff", letterSpacing: 0.5, textTransform: "uppercase", fontFamily: "'Manrope','Space Grotesk',sans-serif" }}>
                  📲 SHARE WALLET QR
                </button>
              )}
              {aggLabel && (
                <div style={{ marginTop: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 800, padding: "4px 10px", borderRadius: 4, display: "inline-block", background: "#FF5733", border: "2px solid #000", color: "#fff", letterSpacing: 0.5, textTransform: "uppercase" }}>
                    {aggLabel}
                  </div>
                </div>
              )}
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8, flexShrink: 0 }}>
              <button onClick={onClose} aria-label="Close"
                style={{ width: 32, height: 32, borderRadius: 8, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 18, fontWeight: 900, cursor: "pointer", lineHeight: 1, padding: 0 }}>×</button>
              {/* 🆕 2026-05-26 v3.34 (Khushi: "SHOW AVAILABLE BALANCE IN BIG
                  FONT AND IN GREEN — CUSTOMER BALANCE — PLEASE MENTION
                  BALANCE 'SO AND SO AMOUNT' ON TOP") — customer balance now
                  bumped from 22px gold → 30px GREEN with explicit "BALANCE"
                  label above. Bartender + customer can both read it across
                  a dim bar without leaning in. Goes RED when bal ≤ 0 so the
                  recharge prompt is impossible to miss. */}
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 10, fontWeight: 900, color: "#6B6B6B", letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 2 }}>BALANCE</div>
                <div style={{ fontSize: 30, fontWeight: 900, color: bal <= 0 ? "#FF5733" : "#23A094", lineHeight: 1.05, fontVariantNumeric: "tabular-nums", letterSpacing: 0.3, textShadow: "none"}}>₹{bal.toLocaleString("en-IN")}</div>
                <div style={{ fontSize: 10, color: "#6B6B6B", fontWeight: 600, marginTop: 3, letterSpacing: 0.3 }}>inclusive of all taxes</div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 🆕 2026-05-26 v3.26 (Khushi) — Captain-style ROUNDS list. Renders
          activated + served rounds at the top of the card so bartender sees
          AT A GLANCE what's been ordered without expanding the timeline.
          Each round shows ●  ROUND N + status pill (SERVED green / ACTIVATED gold)
          + items with prices in gold tabular-nums. Same exact visual as
          captain table card. Empty when no rounds yet. */}
      {(() => {
        const rounds = (cv.tabRounds || []).filter((r) => r && (r.status === "activated" || r.status === "served"));
        if (rounds.length === 0) return null;
        return (
          /* 🆕 2026-05-26 v3.37 (Khushi screenshot 9:59pm: "WHEN I CLICK ON
              INCLUSIVE OF TAX DROP DOWN I CANNOT SCROLL, NO BACK OPTION")
              — every WalletOverlay body section (rounds / cart / action box
              / footer) was flexShrink:0, so once 3+ rounds with the v3.35
              tax breakdown expanded pushed past viewport, NOTHING could
              shrink and NOTHING could scroll → action buttons + × close
              were stranded off-screen on her tablet. Fix: this rounds-list
              wrapper is now the flex grow + internal scroll container
              (`flex: 1 1 0, minHeight: 0, overflowY: auto`). It absorbs
              remaining vertical space and scrolls its OWN contents (long
              rounds list, expanded tax breakdown), while the header (top)
              and cart bar / action box (below, still flexShrink:0) stay
              pinned and always reachable. */
          <div style={{ padding: "2px 16px 8px", background: "#fff", borderBottom: "2px solid #000", fontFamily: "'Space Grotesk',sans-serif", flex: "1 1 0", minHeight: 0, overflowY: "auto", WebkitOverflowScrolling: "touch" }}>
            {rounds.map((rd, idx) => {
              // 🆕 2026-06-24 v3.384 (Khushi) — Bar Mode rounds ALWAYS display as
              // "🟡 ORDERED" (uniform gold styling). Bar rounds have no captain
              // "mark served" step, so a mixed SERVED/ORDERED list confused staff;
              // this mirrors the customer wallet, which already keeps bar rounds on
              // "Ordered". Forced false so label + colour + background are all uniform.
              const isServed = false;
              // 🆕 2026-05-26 v3.35 (Khushi): round header must show the
              // tax-inclusive grand total next to status pill — "🟡 Ordered
              // ₹444" — while the per-item rows keep showing the BASE menu
              // price (e.g. ₹402 for Toit Tint Wit) so customer + bartender
              // can both see what each drink costs vs. the final bill total.
              const rdBreak = computeHodBreakdown(rd.items || []);
              const rdTotal = rdBreak.grandTotal;
              return (
                // 🆕 Captain-match: each ROUND in its own box — beige #FBF3D6
                // while not served, white once served — with items rendered as
                // a bordered Qty·Item·Amount table (identical to CaptainMode).
                <div key={idx} style={{ border: "2px solid #000", borderRadius: 12, background: isServed ? "#fff" : "#FBF3D6", padding: "10px 12px 8px", marginTop: 10, ...(isServed ? { opacity: 0.92 } : {}) }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <span style={{ fontSize: 17, fontWeight: 900, color: "#000", letterSpacing: 0.6, textTransform: "uppercase", fontVariantNumeric: "tabular-nums" }}>● ROUND {rd.roundNum || idx + 1}</span>
                    <span style={{ fontSize: 13, fontWeight: 900, color: isServed ? "#23A094" : "#000", letterSpacing: 0.4, display: "inline-flex", alignItems: "center", gap: 6, fontVariantNumeric: "tabular-nums" }}>
                      <span>{isServed ? "✅ SERVED" : "🟡 ORDERED"}</span>
                      <span style={{ color: "#000" }}>₹{rdTotal.toLocaleString("en-IN")}</span>
                      {/* 🆕 2026-07-03 (Khushi) — per-ROUND void (duplicate punches).
                          Manager PIN gated in the modal; refunds THIS round only. */}
                      <button
                        onClick={() => setVoidRoundTarget({
                          placedAt: (rd as unknown as { placedAt?: string }).placedAt,
                          roundNum: rd.roundNum, roundTotal: rd.roundTotal,
                          total: rdTotal, items: (rd.items || []) as HodOrderItem[],
                        })}
                        style={{ padding: "4px 8px", borderRadius: 8, background: "#fff", border: "2px solid #FF5733", color: "#FF5733", fontSize: 11, fontWeight: 900, cursor: "pointer", letterSpacing: 0.4 }}>
                        🗑 VOID
                      </button>
                    </span>
                  </div>
                  <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 4, background: "#fff" }}>
                    <thead>
                      <tr>
                        <th style={{ width: 44, textAlign: "center", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 6px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: .4 }}>Qty</th>
                        <th style={{ textAlign: "left", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 8px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: .4 }}>Item</th>
                        <th style={{ width: 78, textAlign: "right", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 8px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: .4 }}>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(rd.items || []).map((it: HodOrderItem, j: number) => (
                        <tr key={j}>
                          <td style={{ textAlign: "center", border: "1px solid #000", padding: "6px 6px", fontSize: 14, fontWeight: 800, color: "#000" }}>{it.qty}×</td>
                          <td style={{ border: "1px solid #000", padding: "6px 8px", fontSize: 14, fontWeight: 600, color: "#000" }}>{it.n}</td>
                          <td style={{ textAlign: "right", border: "1px solid #000", padding: "6px 8px", fontSize: 14, fontWeight: 800, color: "#000", fontVariantNumeric: "tabular-nums" }}>₹{Math.round((it.p || 0) * (it.qty || 0)).toLocaleString("en-IN")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
            {/* 🆕 2026-05-26 v3.35 (Khushi: "ADD TAX INFO BELOW A DROP DOWN
                OF INCLUSIVE OF ALL TAXES SO THAT TOTAL IS DISPLAYED") —
                collapsible tax breakdown across ALL rounds so bartender can
                show the customer Sub Total / SC / CGST / SGST / Round Off /
                Grand Total in one place. Same dashed-row style as the cart
                bar breakdown so it reads as part of the same family. */}
            {(() => {
              const allItems = rounds.flatMap(r => r.items || []);
              if (allItems.length === 0) return null;
              // 🆕 2026-06-30 — cumulative tab total honoring each round's own SC/discount.
              const b = computeCumulativeBreakdownFromRounds(rounds as any, barDiscPct, scOn);
              return (
                <details style={{ borderTop: "2px solid #000", paddingTop: 8, marginTop: 6 }}>
                  <summary style={{ display: "flex", justifyContent: "space-between", alignItems: "center", listStyle: "none", cursor: "pointer", padding: "2px 0" }}>
                    <span style={{ fontSize: 11, color: "#6B6B6B", fontWeight: 800, letterSpacing: 0.5, textTransform: "uppercase", fontFamily: "'Space Grotesk',sans-serif" }}>
                      INCLUSIVE OF ALL TAXES <span style={{ opacity: 0.6, fontSize: 10 }}>▾ VIEW BREAKDOWN</span>
                    </span>
                    {/* v3.114 — Khushi: total amount must be BOLD WHITE and
                        bigger so bartender + customer can read the grand total
                        across the bar without leaning in. */}
                    <span style={{ fontSize: 26, fontWeight: 900, color: "#000", fontVariantNumeric: "tabular-nums", fontFamily: "'Space Grotesk',sans-serif", letterSpacing: 0.5 }}>
                      ₹{b.grandTotal.toLocaleString("en-IN")}
                    </span>
                  </summary>
                  <div style={{ fontSize: 12, lineHeight: 1.8, paddingTop: 6, marginTop: 6, borderTop: "2px solid #000", color: "#6B6B6B", fontFamily: "'Space Grotesk',sans-serif", fontVariantNumeric: "tabular-nums" }}>
                    {/* 🆕 2026-06-24 v3.381 (Khushi) — breakdown display now
                        IDENTICAL to the customer wallet Bill Preview: SC shown
                        whole (₹40), CGST/SGST each = GST/2 to 2dp (₹1.00 each),
                        NO round-off line, GRAND TOTAL = rounded. Same numbers
                        the guest sees on hodclub.in so staff + customer never
                        compare two different-looking bills. Single math source
                        (computeHodBreakdownAdjusted) unchanged — display only. */}
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span>SUB TOTAL</span><span>₹{Math.round(b.subtotal).toLocaleString("en-IN")}</span></div>
                    {b.discount > 0 && (
                      <div style={{ display: "flex", justifyContent: "space-between", color: "#16A34A", fontWeight: 800 }}><span>DISCOUNT ({b.discountPct}%)</span><span>−₹{Math.round(b.discount).toLocaleString("en-IN")}</span></div>
                    )}
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span>SERVICE CHARGE (10%)</span><span>₹{(b.serviceCharge || 0).toFixed(0)}</span></div>
                    {b.gst > 0 && (
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between" }}><span>CGST (2.5%)</span><span>₹{((b.gst || 0) / 2).toFixed(2)}</span></div>
                        <div style={{ display: "flex", justifyContent: "space-between" }}><span>SGST (2.5%)</span><span>₹{((b.gst || 0) / 2).toFixed(2)}</span></div>
                      </>
                    )}
                    <div style={{ display: "flex", justifyContent: "space-between", borderTop: "2px solid #000", marginTop: 6, paddingTop: 6, fontWeight: 900, color: "#000", fontSize: 13 }}>
                      <span>GRAND TOTAL</span><span>₹{Math.round(b.grandTotal).toLocaleString("en-IN")}</span>
                    </div>
                  </div>
                </details>
              );
            })()}
          </div>
        );
      })()}

      {/* 🆕 2026-07-03 (Khushi) — WAITING (preparing) rounds strip. These
          rounds are NOT in the list above (it shows rung-in rounds only) but
          they BLOCK the bill print and count on the customer's tab — so a
          duplicate stuck here needs a void surface too. Nothing was charged
          for a preparing round, so voiding one moves no money. */}
      {(() => {
        const waiting = (cv.tabRounds || []).filter((r) => r && r.status === "preparing");
        if (waiting.length === 0) return null;
        return (
          <div style={{ padding: "0 12px 4px", background: "#fff", flexShrink: 0, fontFamily: "'Space Grotesk',sans-serif" }}>
            {waiting.map((rd, wi) => {
              // 🆕 2026-07-06 (PARK & NEXT) — honor the round's own stamped
              // SC/discount (bar-parked rounds carry them); customer rounds have
              // no stamps → defaults (0%, SC on) = same total as before.
              const rdBreak = computeHodBreakdownAdjusted(rd.items || [], (rd as any).discountPct ?? 0, (rd as any).scOn !== false);
              const isBarParked = (rd as unknown as { source?: string }).source === "bar_parked";
              return (
                <div key={wi} style={{ border: "2px solid #F59E0B", borderRadius: 12, background: "#FFF7E6", padding: "8px 12px", marginTop: 8, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 900, color: "#B45309", letterSpacing: 0.4 }}>{isBarParked ? "📥 PARKED (BAR)" : "🟠 WAITING"} ROUND {rd.roundNum || ""} · ₹{rdBreak.grandTotal.toLocaleString("en-IN")}</div>
                    <div style={{ fontSize: 11, color: "#6B6B6B", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {(rd.items || []).map((it) => `${it.qty}× ${it.n}`).join(", ")}
                    </div>
                  </div>
                  <button
                    onClick={() => setVoidRoundTarget({
                      placedAt: (rd as unknown as { placedAt?: string }).placedAt,
                      roundNum: rd.roundNum, roundTotal: rd.roundTotal,
                      total: rdBreak.grandTotal, items: (rd.items || []) as HodOrderItem[],
                    })}
                    style={{ flexShrink: 0, padding: "6px 10px", borderRadius: 8, background: "#fff", border: "2px solid #FF5733", color: "#FF5733", fontSize: 11, fontWeight: 900, cursor: "pointer", letterSpacing: 0.4 }}>
                    🗑 VOID
                  </button>
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* 🆕 2026-05-26 v3.32 (Khushi screenshot "MOVE ITEM UP AND WALLET
          ACTIONS BELOW — JUST SWAP") — PENDING ORDER cart bar relocated
          from the sticky bottom footer to here so it sits directly ABOVE
          the WALLET ACTIONS card. Bartender's eye now flows top→bottom:
          rounds list → pending order → wallet actions → recharge. The
          sticky footer at the bottom now holds only the recharge portal
          trigger. Same dashed-gold list-row styling as v3.30. */}
      {Object.keys(cart).length > 0 && (() => {
        // 🆕 2026-06-03 v3.214 (Khushi): PENDING ORDER card was loud PINK → now
        // EXACT Captain-style beige #FBF3D6 round card with a white bordered
        // Qty/Item/Amount table (mirrors CaptainMode round table).
        // 🆕 2026-07-20 — same scroll guard as the CUSTOMER PRE-ORDER card:
        // a long staff-built PENDING ORDER could equally strand the action
        // box off-screen. Card scrolls internally past 40% of the screen.
        return (
          <div style={{ padding: "0 12px 4px", background: "#fff", flexShrink: 1, minHeight: 120, maxHeight: "40vh", overflowY: "auto", WebkitOverflowScrolling: "touch", fontFamily: "'Space Grotesk',sans-serif" }}>
            <div style={{ background: "#FBF3D6", border: "2px solid #000", borderRadius: 12, padding: 14, marginBottom: 0 }}>
              <div style={{ fontSize: 17, fontWeight: 900, color: "#000", letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 8 }}>
                ● PENDING ORDER
              </div>
              <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 4, background: "#fff" }}>
                <thead>
                  <tr>
                    <th style={{ width: 44, textAlign: "center", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 6px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: 0.4 }}>Qty</th>
                    <th style={{ textAlign: "left", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 8px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: 0.4 }}>Item</th>
                    <th style={{ width: 78, textAlign: "right", fontSize: 11, fontWeight: 900, color: "#000", background: "#fff", padding: "5px 8px", border: "1px solid #000", textTransform: "uppercase", letterSpacing: 0.4 }}>Amount</th>
                    <th style={{ width: 34, border: "1px solid #000", background: "#fff" }} />
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(cart).map(([key, it]) => (
                    <tr key={key}>
                      <td style={{ textAlign: "center", border: "1px solid #000", padding: "6px 6px", fontSize: 14, fontWeight: 800, color: "#000" }}>{it.qty}×</td>
                      <td style={{ border: "1px solid #000", padding: "6px 8px", fontSize: 14, fontWeight: 600, color: "#000" }}>
                        {it.n}
                        {/* 🆕 2026-07-03 (Khushi) — PER-ITEM kitchen note (mirrors Captain
                            add-order). Prints under THIS line on the KOT + shows on KDS. */}
                        <input
                          value={it.note || ""}
                          onChange={(e) => setCart((prev) => prev[key] ? { ...prev, [key]: { ...prev[key], note: e.target.value.slice(0, 80) } } : prev)}
                          placeholder="📝 note for this item (optional)"
                          style={{ display: "block", width: "100%", marginTop: 4, padding: "4px 6px", borderRadius: 6, border: "1.5px solid #B0B0B0", background: "#FFFDF5", color: "#000", fontSize: 12, fontWeight: 600, boxSizing: "border-box" }}
                        />
                      </td>
                      <td style={{ textAlign: "right", border: "1px solid #000", padding: "6px 8px", fontSize: 14, fontWeight: 800, color: "#000", fontVariantNumeric: "tabular-nums" }}>₹{Math.round((it.p || 0) * (it.qty || 0)).toLocaleString("en-IN")}</td>
                      <td style={{ textAlign: "center", border: "1px solid #000", padding: 4 }}>
                        <button onClick={() => removeFromCart(key)} title="Remove from cart"
                          style={{ width: 22, height: 22, borderRadius: "50%", background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 13, fontWeight: 900, cursor: "pointer", padding: 0, lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto" }}>×</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <details style={{ borderTop: "2px solid #000", paddingTop: 5, marginTop: 5 }}>
                <summary style={{ display: "flex", justifyContent: "space-between", alignItems: "center", listStyle: "none", cursor: "pointer" }}>
                  <span style={{ fontSize: 11, color: "#6B6B6B", fontStyle: "italic" }}>
                    Inclusive of all taxes <span style={{ opacity: 0.6, fontSize: 9 }}>▾ view breakdown</span>
                  </span>
                  <span style={{ fontSize: 15, fontWeight: 900, color: activeTotal > bal ? "#FF5733" : "#23A094" }}>
                    ₹{activeTotal.toLocaleString("en-IN")}
                    {activeTotal > bal && <span style={{ fontSize: 10 }}> (+₹{activeTotal - bal} over)</span>}
                  </span>
                </summary>
                <div style={{ fontSize: 11, lineHeight: 1.7, paddingTop: 6, marginTop: 5, borderTop: "2px solid #000", color: "#6B6B6B" }}>
                  {/* 🆕 2026-06-24 v3.381 (Khushi) — same Bill-Preview-identical
                      formatting as the placed-rounds breakdown above: SC whole,
                      CGST/SGST = GST/2 to 2dp, NO round-off line, total rounded.
                      Keeps staging + placed bill visually identical. */}
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>Sub Total</span><span>₹{Math.round(cartBreakdown.subtotal).toLocaleString("en-IN")}</span></div>
                  {cartBreakdown.discount > 0 && (
                    <div style={{ display: "flex", justifyContent: "space-between", color: "#16A34A", fontWeight: 800 }}><span>Discount ({cartBreakdown.discountPct}%)</span><span>−₹{Math.round(cartBreakdown.discount).toLocaleString("en-IN")}</span></div>
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>Service Charge (10%)</span><span>₹{(cartBreakdown.serviceCharge || 0).toFixed(0)}</span></div>
                  {cartBreakdown.gst > 0 && (
                    <>
                      <div style={{ display: "flex", justifyContent: "space-between" }}><span>CGST (2.5%)</span><span>₹{((cartBreakdown.gst || 0) / 2).toFixed(2)}</span></div>
                      <div style={{ display: "flex", justifyContent: "space-between" }}><span>SGST (2.5%)</span><span>₹{((cartBreakdown.gst || 0) / 2).toFixed(2)}</span></div>
                    </>
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, marginTop: 4, color: "#6B6B6B" }}>
                    <span>{Object.values(cart).reduce((s, i) => s + i.qty, 0)} item(s)</span>
                    <span>Total ₹{Math.round(cartBreakdown.grandTotal).toLocaleString("en-IN")}</span>
                  </div>
                  {/* 🆕 2026-06-30 (Khushi) — PER-ROUND Service Charge toggle, NO PIN.
                      Lives in the taxes dropdown so the bartender can flip SC for THIS
                      round before PRINT KOT+BILL (cash & carry). Flipping it instantly
                      re-totals the breakdown above (scOn drives cartBreakdown). */}
                  <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); requestScToggle(); }}
                    style={{ width: "100%", marginTop: 8, padding: "9px 12px", borderRadius: 10, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 900, cursor: "pointer", letterSpacing: .4, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>🧾 SERVICE CHARGE (10%)</span>
                    <span style={{ background: scOn ? "#23A094" : "#fff", color: scOn ? "#fff" : "#000", border: "2px solid #000", borderRadius: 999, padding: "2px 10px", fontSize: 11, fontWeight: 900 }}>{scOn ? "ON" : "OFF"}</span>
                  </button>
                </div>
              </details>
              {/* 🆕 2026-07-06 (Khushi PARK & NEXT follow-up) — the amber PARK
                  button was REMOVED from this PENDING ORDER card at her request:
                  parking happens at the RECHARGE step (the button now lives
                  inside the RECHARGE WALLET modal only). */}
            </div>
          </div>
        );
      })()}

      {/* 🆕 v3.114 (Khushi LIVE): customer pre-order list moved ABOVE the
          WALLET ACTIONS card. Bartender reads what was ordered FIRST, then
          taps PRINT KOT+BILL below — natural top-to-bottom flow. */}
      {preOrderItems.length > 0 && (
        // 🆕 2026-07-20 (bartender WhatsApp: huge customer self-order → "unable
        // to scroll anything on the tab") — this card lives OUTSIDE the rounds
        // scroll container (flexShrink default 1 but no overflow), so a long
        // pre-order pushed the ACTION BOX + kitchen note off-screen with no way
        // to scroll (same failure family as v3.37). Fix: the card scrolls its
        // OWN contents — capped at 48% of the screen, min 140px so a short list
        // is unchanged; ORDER TOTAL + SC toggle scroll within it.
        <div style={{ background: "rgba(255,200,0,.10)", borderBottom: "2px solid #000", padding: "14px 16px", fontFamily: "'Space Grotesk',sans-serif", flexShrink: 1, minHeight: 140, maxHeight: "48vh", overflowY: "auto", WebkitOverflowScrolling: "touch" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <div style={{ fontSize: 15, fontWeight: 900, color: "#000", letterSpacing: 0.3, textTransform: "uppercase" }}>📋 CUSTOMER PRE-ORDER — TAP −/+ IF OUT OF STOCK</div>
            {editBusy && <div style={{ fontSize: 12, fontWeight: 800, color: "#000" }}>Saving…</div>}
          </div>
          {/* 🆕 2026-07-02 — customer note. Server-parked rounds (selfOrderPlace CF)
              drop the round-level note, so the customer site mirrors it onto
              cover.incomingOrderNote (rules-allowed flags write). Round note wins. */}
          {(() => {
            const note = String((_preparing as any)?.note || (cv as any).incomingOrderNote || "").trim();
            if (!note) return null;
            return (
              <div style={{ background: "#FFF", border: "2px solid #000", borderRadius: 8, padding: "8px 12px", marginBottom: 10, fontSize: 14, fontWeight: 800, color: "#000" }}>
                📝 NOTE: {note}
              </div>
            );
          })()}
          {preOrderItems.map((it, i) => {
            const adjust = async (delta: number) => {
              if (editBusy) return;
              const next = preOrderItems.map((x, ix) => ix === i ? { ...x, qty: Math.max(0, (x.qty || 0) + delta) } : x);
              const cleaned = next.filter((x) => (x.qty || 0) > 0);
              if (cleaned.length === 0 && !(await centeredConfirm("CANCEL ORDER?", "Removing the last item will cancel the customer's order. Continue?", "YES", "CANCEL", true))) return;
              setEditBusy(true);
              try { await updatePreparingRoundItems(cover.id, next, staffName); }
              catch (e: any) { showToast(e?.message || "Edit failed"); }
              setEditBusy(false);
            };
            const remove = async () => {
              if (editBusy) return;
              if (!(await centeredConfirm("REMOVE ITEM?", `Remove "${it.n}" from customer's order? (out of stock / unavailable)`, "YES", "CANCEL", true))) return;
              const next = preOrderItems.map((x, ix) => ix === i ? { ...x, qty: 0 } : x);
              const cleaned = next.filter((x) => (x.qty || 0) > 0);
              if (cleaned.length === 0 && !(await centeredConfirm("CANCEL ORDER?", "This was the last item — the entire order will be cancelled. Continue?", "YES", "CANCEL", true))) return;
              setEditBusy(true);
              try { await updatePreparingRoundItems(cover.id, next, staffName); }
              catch (e: any) { showToast(e?.message || "Remove failed"); }
              setEditBusy(false);
            };
            return (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 0", borderBottom: "2px solid #000"}}>
                <div style={{ flex: 1, fontSize: 17, fontWeight: 800, color: "#000" }}>{it.n}</div>
                {/* 🆕 2026-07-06 (PARK & NEXT) — the −/+/🗑 editor writes back via
                    updatePreparingRoundItems which targets ONE round; with 2+
                    eligible preparing rounds (parked + customer order) an edit
                    would clobber the first round with the merged list. Read-only
                    qty in that (rare) case — void a whole round instead. */}
                {canEditPreOrder ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button onClick={() => adjust(-1)} disabled={editBusy}
                      style={{ width: 34, height: 34, borderRadius: 8, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 18, fontWeight: 900, cursor: editBusy ? "not-allowed" : "pointer" }}>−</button>
                    <span style={{ fontSize: 18, fontWeight: 900, color: "#000", minWidth: 24, textAlign: "center" }}>{it.qty}</span>
                    <button onClick={() => adjust(1)} disabled={editBusy}
                      style={{ width: 34, height: 34, borderRadius: 8, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 18, fontWeight: 900, cursor: editBusy ? "not-allowed" : "pointer" }}>+</button>
                  </div>
                ) : (
                  <span style={{ fontSize: 18, fontWeight: 900, color: "#000", minWidth: 24, textAlign: "center" }}>{it.qty}×</span>
                )}
                <div style={{ minWidth: 70, textAlign: "right", fontSize: 16, fontWeight: 900, color: "#000" }}>₹{computeHodBreakdown([it]).grandTotal}</div>
                {canEditPreOrder && (
                <button onClick={remove} disabled={editBusy} title="Out of stock — remove"
                  style={{ width: 34, height: 34, borderRadius: 8, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 15, fontWeight: 900, cursor: editBusy ? "not-allowed" : "pointer" }}>🗑</button>
                )}
              </div>
            );
          })}
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 18, fontWeight: 900, color: "#000", marginTop: 10, letterSpacing: 0.3, textTransform: "uppercase" }}>
            <span>ORDER TOTAL (INCL. TAX)</span><span>₹{preOrderTotal.toLocaleString("en-IN")}</span>
          </div>
          {/* 🆕 2026-06-30 (Khushi) — PER-ROUND Service Charge toggle, NO PIN, on the
              customer-pre-order card too — flip SC for THIS round before PRINT KOT+BILL.
              Re-totals ORDER TOTAL above instantly (scOn drives preOrderTotal). */}
          <button type="button" onClick={requestScToggle}
            style={{ width: "100%", marginTop: 10, padding: "9px 12px", borderRadius: 10, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 900, cursor: "pointer", letterSpacing: .4, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>🧾 SERVICE CHARGE (10%)</span>
            <span style={{ background: scOn ? "#23A094" : "#fff", color: scOn ? "#fff" : "#000", border: "2px solid #000", borderRadius: 999, padding: "2px 10px", fontSize: 11, fontWeight: 900 }}>{scOn ? "ON" : "OFF"}</span>
          </button>
        </div>
      )}

      {/* 🆕 2026-06-30 (Khushi) — KITCHEN NOTE for this round, mirrors Captain
          Mode. Visible whenever there are items to send (staff cart OR customer
          pre-order); threads into the KOT chit + kitchen screen via doActivate. */}
      {hasItems && (
        <textarea
          value={roundNote}
          onChange={(e) => setRoundNote(e.target.value)}
          placeholder="📝 Kitchen note for this round (e.g. make it spicy)"
          maxLength={120}
          rows={2}
          style={{ width: "100%", padding: "8px 10px", borderRadius: 10, border: "2px solid #000", fontSize: 13, fontWeight: 600, color: "#000", background: "#fff", resize: "none", marginTop: 10, boxSizing: "border-box", fontFamily: "inherit" }}
        />
      )}
      {/* 🆕 2026-05-26 v3.29 (Khushi screenshot: "MOVE THIS UP IN THE CENTER /
          LIKE HOW WE HAVE BOX IN THE CAPATIN MODE") — Captain-style ACTION
          BOX. Sits right under the rounds list, ALWAYS visible (flexShrink:0,
          not in scroll body). Bordered gold box (mirrors captain's table
          card action footer). 5 buttons per Khushi's explicit list:
            1. ADD ORDER     → opens v3.27 fullscreen menu overlay
            2. PRINT KOT+BILL → smart: doActivate(true) when cart has items,
                                else handleThermalBill for activated rounds
            3. PRINT BILL    → reprint chit (DUPLICATE marker auto-applied)
            4. VOID BILL     → opens VoidBillModal (refunds + void slip +
                                WhatsApp); hidden until ≥1 bill printed and
                                not already voided
            5. RECHARGE      → opens recharge portal; pulses RED + shows
                                deficit when bal ≤ 0 or cart > bal
          DISC/SC + reprint moved out of always-visible chrome per Khushi
          rule. v3.27 BIG GREEN CTA collapsed into PRINT KOT+BILL slot
          (button turns green when ready, gold when bill-only path active,
          red when over-balance). */}
      {(() => {
        const billableRounds = (cv.tabRounds || []).filter((r) => r && (r.status === "activated" || r.status === "served"));
        const hasPreparing = (cv.tabRounds || []).some((r) => r && r.status === "preparing");
        const printedCount = cv.walletBillPrintCount || 0;
        const billVoided = !!(cv as unknown as { billVoided?: boolean }).billVoided;
        const refundAmtIfVoid = billableRounds.reduce((s, r) => s + Number(r.roundTotal || 0), 0);
        const canActivateNew = hasItems && canActivateFinal && !actBusy;
        // 🆕 2026-07-07 (Khushi "GO") — "PRINT BILL CHIT" mode REMOVED from the
        // main CTA. KOT+BILL is the ONLY bill; reprints go through the grid's
        // DUPLICATE button. (canPrintBillOnly deleted — no bill-only path.)
        // Spendable = wallet balance + any already-collected direct overage.
        const spendableCta = bal + pendingDirectAmt;
        const over = activeTotal > spendableCta;
        const zero = spendableCta <= 0;
        // 🆕 2026-06-13 v3.275 (Khushi) — WALK-INS: a deficit shows a SINGLE "💳 COLLECT
        // ₹X" button (the middle action) that opens the familiar payment page; the top
        // PRINT KOT+BILL CTA is NOT duplicated as a second collect button.
        const canPrintKotBill = canActivateNew;
        const canReprint = printedCount > 0 && !reprintBusy && !billBusy;
        const canVoid = printedCount > 0 && !billVoided && refundAmtIfVoid > 0;
        const rechargePulseRed = over || zero;
        const rechargeBg = rechargePulseRed ? "#FF5733" : "#FF90E8";
        const rechargeBorder = rechargePulseRed ? "2px solid #000" : "2px solid #000";
        const rechargeColor = rechargePulseRed ? "#fff" : "#000";
        const rechargeAnim = rechargePulseRed ? "hodPulseRed 1.2s infinite" : "none";
        // 🆕 2026-07-07 (Khushi "GO") — overage is COLLECTED direct (cash/card/
        // upi, never loaded into the wallet), so the button says COLLECT.
        const rechargeLabel = over ? `💳 COLLECT ₹${(activeTotal - spendableCta).toLocaleString("en-IN")}` : zero ? "➕ RECHARGE NOW" : "➕ RECHARGE";
        let kotLabel: string;
        if (actBusy) kotLabel = "PRINTING…";
        else if (billBusy) kotLabel = "BILLING…";
        else if (blocked) kotLabel = "✅ PRINTED — RESCAN";
        else if (tickGateBlocked) kotLabel = `⏳ AWAIT TICK · ${Math.max(0, Math.ceil((PENDING_TICK_FAIL_OPEN_MS - pendingTickAgeMs) / 1000))}s`;
        else if (canActivateNew) kotLabel = `🖨 PRINT KOT+BILL · ₹${activeTotal.toLocaleString("en-IN")}`;
        else if (over && hasItems) kotLabel = `❌ COLLECT ₹${(activeTotal - spendableCta).toLocaleString("en-IN")}`;
        else if (!hasItems) kotLabel = "ADD ORDER FIRST";
        else kotLabel = "NO BALANCE";
        const onKotBillTap = () => {
          if (canActivateNew) { doActivate(true); return; }
        };
        // Green when ready to activate fresh KOT+BILL; gold when print-bill-only path active.
        const kotIsGreen = canActivateNew;
        const kotBg = kotIsGreen
          ? "#23A094"
          : canPrintKotBill
            ? "#FF90E8"
            : "rgba(0,0,0,.08)";
        const kotBorder = kotIsGreen ? "2px solid #000" : canPrintKotBill ? "2px solid #000" : "2px solid rgba(0,0,0,.2)";
        const kotColor = kotIsGreen ? "#fff" : canPrintKotBill ? "#000" : "rgba(0,0,0,.4)";
        const kotShadow = undefined;
        return (
          // 🆕 2026-05-26 v3.30 (Khushi screenshot: "MOVE ADD ORDER, RECHARGE
          // PRINT BILL VOID BILL IN CENTER NOT SO UP AND GIVE A OUTLINE BOX
          // FOR ALL INFO - OUTER LINE") — wrapped in gold-outlined card with
          // top margin so the action grid sits visually centered under the
          // info block (not glued to the rounds list). Outer line = the gold
          // border. Action box still flexShrink:0 so it stays visible.
          /* 🆕 2026-06-03 v3.218 (Khushi: "PLACE THIS ON TOP NOT BELOW INITIALLY,
             AND AFTER THE BARTENDER CLICKS ADD ORDER AND A ROUND IS INITIATED THEN
             IT MUST MOVE BELOW") — the overlay is a full-height flex column. The
             rounds-list (flex:1 1 0) only renders once ≥1 round is activated; when
             there are NO rounds it's absent, so the prior unconditional
             marginTop:"auto" pushed this card to the BOTTOM even on a fresh wallet
             (the bug she screenshotted: actions glued to the bottom with a big gap
             above). Fix: marginTop stays 0; marginBottom is "auto" ONLY while there
             are no activated/served rounds → free space goes BELOW the card so it
             sits at the TOP (right under the header/pending order). Once a round is
             initiated, the rounds list (flex:1) absorbs the free space and naturally
             pushes this card to the BOTTOM (marginBottom:0). Exactly one auto-margin
             is ever active → deterministic placement, footer untouched. */
          <div style={{ padding: "8px 12px 8px", background: "#fff", flexShrink: 0, marginTop: 0, marginBottom: billableRounds.length > 0 ? 0 : "auto", fontFamily: "'Space Grotesk',sans-serif" }}>
            {/* 🆕 v3.186 (Khushi) — WALLET ACTIONS section fill → Gumroad YELLOW (gold) */}
            {/* 🆕 2026-06-03 v3.216 (Khushi) — card COMPACTED (padding + button
                heights trimmed) so with multiple rounds it no longer covers
                ~half the screen; the scrollable rounds list above gets more
                room, making it easier to add more rounds. */}
            <div style={{ background: "#F2C744", border: "2px solid #000", borderRadius: 14, padding: "9px 10px", boxShadow: "none"}}>
            <div style={{ fontSize: 10, fontWeight: 900, color: "#000", letterSpacing: 0.8, textTransform: "uppercase", textAlign: "center", marginBottom: 5, opacity: 0.75 }}>
              · WALLET ACTIONS ·
            </div>
            {/* 🆕 2026-05-26 v3.31 (Khushi screenshot — "BIG BUTTON FULL WIDTH
                AFTER ITEM IS SELECTED · INCREASE TEXT FONT OF ALL BUTTONS")
                — PRIMARY CTA on top spans the full card width whenever
                there's something to print (cart items → PRINT KOT+BILL green;
                already-activated rounds with no new cart → PRINT BILL gold).
                When neither path is active we hide it; the 4-button row below
                still has ADD ORDER / RECHARGE / etc. for the next step. */}
            {canPrintKotBill && (
              <button onClick={onKotBillTap}
                style={{
                  width: "100%", padding: "13px 14px", marginBottom: 7, borderRadius: 12,
                  fontSize: 17, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5,
                  textTransform: "uppercase", lineHeight: 1.2, fontFamily: "'Space Grotesk',sans-serif",
                  background: kotBg, border: "2px solid #000", color: kotColor,
                  boxShadow: "none",
                }}>
                {kotLabel}
              </button>
            )}
            {/* Disabled-state hint banner. v3.114 — for over-balance we now
                show a one-shot popup (see overAck modal below) and SUPPRESS
                this inline banner once acknowledged. Other disabled states
                (busy, blocked, tick gate) still surface inline. */}
            {!canPrintKotBill && (actBusy || billBusy || blocked || tickGateBlocked) && (
              <div style={{
                width: "100%", padding: "14px 12px", marginBottom: 10, borderRadius: 12,
                fontSize: 14, fontWeight: 900, letterSpacing: 0.4, textTransform: "uppercase",
                textAlign: "center", fontFamily: "'Space Grotesk',sans-serif",
                background: tickGateBlocked ? "#FF90E8" : "rgba(107,107,138,.15)",
                border: "2px solid #000",
                color: tickGateBlocked ? "#000" : "rgba(220,220,220,.7)",
              }}>
                {kotLabel}
              </div>
            )}
            {/* 🆕 2026-05-26 v3.36 (Khushi: "REMOVE PURPLE PRINT BILL AND
                SWAP RECHARGE IN BETWEEN AND VOID BILL NEXT TO IT — ADD
                ORDER, RECHARGE, VOID BILL") — dropped from 4 to 3 buttons.
                PRINT BILL reprint button removed entirely (DUPLICATE
                reprint is still reachable via PRINT KOT+BILL primary CTA on
                top once a bill has been printed). New order: ADD ORDER →
                RECHARGE (middle, biggest pull) → VOID BILL. RECHARGE keeps
                its 1.3× width so the pulsing red deficit label stays
                readable. */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.3fr 1fr", gap: 6, alignItems: "stretch" }}>
              {/* 1. ADD ORDER — 🆕 v3.186 (Khushi) → Gumroad GREEN (white text) */}
              <button onClick={() => setShowAddOrder(true)}
                style={{ padding: "12px 4px", borderRadius: 10, fontSize: 13, fontWeight: 900, cursor: "pointer", letterSpacing: 0.4,
                  background: "#23A094", border: "2px solid #000", color: "#fff", textTransform: "uppercase", lineHeight: 1.15 }}>
                ➕ ADD<br />ORDER
              </button>
              {/* 2. RECHARGE (middle, big, pulses red on deficit). 🆕 v3.275 (Khushi) —
                  for a WALK-IN this becomes the SINGLE "💳 COLLECT ₹X" button and opens
                  the SAME familiar payment page (amount/discount/SC/method) — collecting
                  the exact bill there sends the order. No separate mini pay-screen. */}
              <button onClick={() => {
                  if (isWalkinCover && !over) { showToast("Add items first — walk-ins pay per order."); return; }
                  setRechargeOpen(true); setTimeout(() => rechargeRowRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
                }}
                style={{ padding: "12px 4px", borderRadius: 10, fontSize: 14, fontWeight: 900, cursor: "pointer",
                  letterSpacing: 0.4, textTransform: "uppercase", lineHeight: 1.15,
                  background: isWalkinCover ? (over ? "#23A094" : "#F4F4F0") : rechargeBg,
                  border: isWalkinCover && !over ? "2px solid rgba(0,0,0,.2)" : "2px solid #000",
                  color: isWalkinCover ? (over ? "#fff" : "#6B6B6B") : rechargeColor,
                  animation: isWalkinCover ? "none" : rechargeAnim,
                  boxShadow: "none"}}>
                {isWalkinCover ? (over ? `💳 COLLECT ₹${(activeTotal - spendableCta).toLocaleString("en-IN")}` : "💳 COLLECT") : rechargeLabel}
              </button>
              {/* 3. VOID BILL (post-print only; hidden once voided) */}
              <button onClick={canVoid ? () => setShowVoidBill(true) : undefined} disabled={!canVoid}
                title={billVoided ? "Already voided" : printedCount === 0 ? "Void only after a bill is printed" : "Refund all rounds + print void slip"}
                style={{ padding: "12px 4px", borderRadius: 10, fontSize: 13, fontWeight: 900,
                  cursor: canVoid ? "pointer" : "not-allowed", letterSpacing: 0.4, textTransform: "uppercase", lineHeight: 1.15,
                  // 🆕 v3.185 (Khushi) — VOID BILL was RED TEXT ON RED BG → invisible.
                  // Gumroad: RED surface → WHITE text when actionable/voided; a
                  // disabled void reads as a muted grey pill (still legible).
                  background: (billVoided || canVoid) ? "#FF5733" : "#F4F4F0",
                  border: (billVoided || canVoid) ? "2px solid #000" : "2px solid rgba(0,0,0,.15)",
                  color: (billVoided || canVoid) ? "#fff" : "#6B6B6B" }}>
                {billVoided ? <>🚫 BILL<br />VOIDED</> : <>🚫 VOID<br />BILL</>}
              </button>
            </div>
            {/* 🆕 2026-07-07 (Khushi: "WHERE IS PRINT BILL FOR PAPER JAMMING?")
                — the standalone reprint button was accidentally lost when
                PRINT BILL CHIT was removed from the main CTA. Restored here as
                a compact secondary DUPLICATE button: only appears AFTER a bill
                has printed, calls handleThermalBill() which already has the
                anti-double-print confirms and auto-applies the DUPLICATE /
                REPRINT header. For paper jams / torn chits only. */}
            {canReprint && (
              <button onClick={() => handleThermalBill()}
                title="Reprint the last bill (paper jam / torn chit) — prints with a DUPLICATE marker"
                style={{ width: "100%", marginTop: 6, padding: "9px 10px", borderRadius: 10,
                  fontSize: 12, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5,
                  textTransform: "uppercase", lineHeight: 1.15,
                  // 🆕 2026-07-07 (Khushi: "HIGHLIGHT THAT IN PINK") — Gumroad PINK
                  background: "#FF90E8", border: "2px solid #000", color: "#000", boxShadow: "none" }}>
                🖨 DUPLICATE BILL — REPRINT (PAPER JAM)
              </button>
            )}
            </div>
          </div>
        );
      })()}


      {/* V4 2026-05-11 — persistent PENDING TICK badge. Lives on the cover
          header until the webhook tick arrives. Khushi can spot any wallet
          at end-of-night with unverified online recharges and reconcile. */}
      {persistentPendingTicks.length > 0 && (
        <div style={{ background: "rgba(255,200,0,.10)", borderBottom: "2px solid #000", padding: "8px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: "#ffc800" }}>
            🟡 PENDING ✅ TICK — ₹{persistentPendingTotal.toLocaleString("en-IN")} ({persistentPendingTicks.length} online recharge{persistentPendingTicks.length > 1 ? "s" : ""})
          </div>
          <div style={{ fontSize: 10, color: "rgba(255,200,0,.7)", fontStyle: "italic" }}>verify EOD</div>
        </div>
      )}

      {/* 🍳 2026-05-21 — KDS FOOD-READY banner for bar wallet flow. Chef
          bumped this cover's food → bartender sees pulsing green strip with
          dish list and a ✓ PICKED UP button. Same UX as captain side. */}
      {readyKDSForThisCover.length > 0 && (
        <div
          style={{
            background: "#00C864",
            color: "#000", padding: "10px 16px", borderBottom: "2px solid #000",
            display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
            animation: "hodKdsReady 1.4s ease-in-out infinite",
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", marginBottom: 2 }}>
              🍽 FOOD READY — RUN THE PASS
            </div>
            <div style={{ fontSize: 12, opacity: 0.95, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {readyKDSForThisCover.map((it) => `${it.qty}× ${it.itemName}`).join(" · ")}
            </div>
          </div>
          <button
            onClick={async (e) => {
              e.stopPropagation();
              for (const it of readyKDSForThisCover) {
                if (it.id) { try { await markKDSPickedUp(it.id, staffName); } catch {} }
              }
            }}
            style={{
              background: "#fff", color: "#16a34a", border: "none", padding: "8px 14px",
              borderRadius: 8, fontSize: 13, fontWeight: 900, letterSpacing: 0.5,
              cursor: "pointer", flexShrink: 0, textTransform: "uppercase",
            }}
          >✓ PICKED UP</button>
        </div>
      )}

      {/* 🆕 2026-05-26 v3.35 (Khushi) — WALLET TIMELINE block deleted.
          The v3.26 rounds list above already shows every active/served
          round (with round total + per-item base price + tax breakdown);
          recharges/voids/bills are surfaced elsewhere (header BALANCE pill,
          recharge portal, VOID BILL action). Khushi: "AS ITS CLEARLY
          VISIBLE IN BETWEEN". */}

      {/* v3.114: original preOrderItems block here moved ABOVE the WALLET
          ACTIONS card (top-to-bottom flow: read order → tap PRINT KOT+BILL). */}

      {/* 🆕 2026-05-26 v3.27 (Khushi screenshots — captain-parity fix) — Menu
          picker is now a FIXED FULL-SCREEN OVERLAY (z-index 80) on top of the
          wallet card, exactly like Captain Mode's "Add Order — FD7" screen.
          Header: 🍽 ADD ORDER — REF + × CLOSE button. Body: search + tabs +
          items list (unchanged). Footer (when cart has items): gold "ADD
          ROUND · ₹X (N items)" CTA that closes the overlay — cart items
          PERSIST and surface as a pending preview in the wallet card with a
          big GREEN "🖨 PRINT KOT + BILL" button (captain shows "PRINT KOT
          NOW" — bar mode is cash-and-carry so it always says + BILL).
          × CLOSE and ADD ROUND both ONLY toggle the overlay — neither
          clears cart/preOrderItems, so the bartender can tap × to step
          away and come back. Cart is only consumed by PRINT KOT+BILL
          (doActivate). */}
      {showAddOrder && (
      <div style={{ position: "fixed", inset: 0, zIndex: 80, background: "#fff", display: "flex", flexDirection: "column", fontFamily: "'Space Grotesk',sans-serif" }}>
        <div style={{ padding: "14px 16px 12px", background: "#fff", borderBottom: "2px solid #000", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexShrink: 0 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 20, fontWeight: 900, color: "#000", letterSpacing: 0.4, textTransform: "uppercase", lineHeight: 1.15, fontVariantNumeric: "tabular-nums" }}>🍽 ADD ORDER — {cv.ref}</div>
            <div style={{ fontSize: 12, color: "#6B6B6B", fontWeight: 700, marginTop: 4, letterSpacing: 0.3, textTransform: "uppercase" }}>{cv.name || "WALK-IN"}{staffName ? ` · ${staffName}` : ""}</div>
          </div>
          <button onClick={() => setShowAddOrder(false)} aria-label="Close menu"
            style={{ padding: "8px 12px", borderRadius: 10, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 12, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5, flexShrink: 0 }}>× CLOSE</button>
        </div>
      {nyeLive(liveCategories) ? <NyePicker categories={liveCategories} bar add={item=>setCart(prev=>{
        const key='nye:'+item.n,old=prev[key];
        return {...prev,[key]:old?{...old,qty:old.qty+1}:{...item,cat:item.cat||'',menuId:key,t:item.t||'drink',isVeg:item.v}};
      })}/> : <>
      <SignatureCombos stock={menuOverrides} add={item=>setCart(prev=>{
        const key='combo:'+item.n,old=prev[key];
        return {...prev,[key]:old?{...old,qty:old.qty+1}:{...item,cat:item.cat||'',menuId:key,t:item.t||'drink',isVeg:item.v}};
      })} />
      <div style={{ padding: "10px 16px 0", background: "#fff", flexShrink: 0 }}>
        <input value={searchTerm} onChange={(e) => {
            const v = e.target.value; setSearchTerm(v);
            // 🆕 2026-06-26 (Khushi) — search already spans ALL groups; also jump
            // the highlighted group tab to where the first match lives so e.g.
            // "kingfisher" lights up the beer tab even if you were on FOOD.
            const q = _norm(v);
            if (q) {
              const words = q.split(" ").filter(Boolean);
              const hit = menuForPicker.find((m) => {
                if (!m.available || menuOverrides[ovKey(m.name)]?.outOfStock) return false;
                const gl = (GROUP_LABELS[m.group] || m.group).toLowerCase();
                const hay = _norm(`${m.name} ${m.category} ${gl}`);
                return words.every((w) => _wordMatch(w, hay));
              });
              if (hit && hit.group !== activeGroup) { setActiveGroup(hit.group); setSubCategory(""); }
            }
          }} placeholder="Search"
          style={{ width: "100%", padding: "12px 14px", borderRadius: 6, background: "transparent", border: "2px solid #000", color: "#000", fontSize: 13, outline: "none", boxSizing: "border-box", marginBottom: 10, textAlign: "center" }} />
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${menuGroups.length}, 1fr)`, gap: 6, marginBottom: 8 }}>
          {menuGroups.map((g) => {
            const active = activeGroup === g;
            const tint = BAR_GROUP_TINT[g] || { bg: "#FF90E8", fg: "#000" };
            return (
              <button key={g} onClick={() => { setActiveGroup(g); setSubCategory(""); }}
                style={{
                  padding: "14px 6px", borderRadius: 6, fontSize: 12, fontWeight: 800, letterSpacing: 1, cursor: "pointer",
                  background: active ? tint.bg : "#fff",
                  color: active ? tint.fg : "#000",
                  border: "2px solid #000",
                  textTransform: "uppercase",
                }}>{GROUP_LABELS[g] || g}</button>
            );
          })}
        </div>
        {/* 2026-05-15 (Khushi UX) — sub-category strip removed. Search bar now
            covers ALL groups (FOOD/LIQUOR/NAB/SMOKE) globally — bartender
            doesn't need to switch tabs. Tabs above still work as a quick
            visual filter when not searching. */}
        <div style={{ height: 1, background: "#F4F4F0" }} />
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "8px 16px", background: "#fff" }}>
        {(() => {
          const visibleItems = subCategory ? filteredItems.filter((m) => m.category === subCategory) : filteredItems;
          if (visibleItems.length === 0) {
            return <div style={{ textAlign: "center", padding: 30, color: "#6B6B6B", fontSize: 13 }}>No items found</div>;
          }
          return visibleItems.map((item) => {
            const inCart = cart[item.id];
            const qty = inCart?.qty || 0;
            const ov = menuOverrides[ovKey(item.name)];
            const eff = effectivePrice(item.name, item.price);
            const hasDisc = eff !== item.price;
            const showVeg = item.group === "food";
            return (
              <div key={`${item.id}-${item.category}-${item.name}`}
                style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderBottom: "2px solid #000"}}>
                <div style={{ flex: 1, paddingRight: 8, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 16, color: "#000", fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.2, lineHeight: 1.25 }}>
                    {showVeg && (
                      <span style={{ display: "inline-block", width: 12, height: 12, border: "2px solid #000", borderRadius: 2, position: "relative", flexShrink: 0 }}>
                        <span style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: 5, height: 5, borderRadius: "50%", background: item.isVeg ? "#23A094" : "#dc2626" }} />
                      </span>
                    )}
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>
                  </div>
                  <div style={{ fontSize: 20, color: "#000", marginTop: 4, fontWeight: 900, lineHeight: 1.2 }}>
                    {/* 🔴 menu list shows RAW menu price (matches the printed bar
                        menu); tax-inclusive only kicks in once item enters the
                        cart. 🆕 Captain-match: 20px bold BLACK. */}
                    {eff > item.price ? (
                      <>₹{eff} <span style={{ fontSize: 11, fontWeight: 900, background: "#000", color: "#fff", padding: "1px 5px", borderRadius: 3, verticalAlign: "middle" }}>PEAK</span></>
                    ) : hasDisc ? (
                      <>
                        <span style={{ textDecoration: "line-through", color: "#000", marginRight: 6 }}>₹{item.price}</span>
                        <span style={{ color: "#23A094" }}>₹{eff}</span>
                      </>
                    ) : (
                      <>₹{item.price}</>
                    )}
                  </div>
                </div>
                {/* 🆕 Captain-match: row always shows a red ADD + (mirrors
                    CaptainMode AddOrderModal). A small white qty badge appears
                    once in cart; qty is edited via the bottom cart panel. */}
                <button onClick={() => addToCart(item)}
                  style={{ padding: "8px 18px", borderRadius: 4, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 14, fontWeight: 800, letterSpacing: 0.5, cursor: "pointer", flexShrink: 0, display: "flex", alignItems: "center", gap: 6 }}>
                  {inCart && <span style={{ background: "#fff", color: "#000", borderRadius: 999, padding: "0 7px", fontSize: 12, fontWeight: 900, lineHeight: "18px", minWidth: 18, textAlign: "center" }}>{qty}</span>}
                  ADD +
                </button>
              </div>
            );
          });
        })()}
      </div>
      </>}
        {/* 🆕 v3.27 — overlay footer: gold ADD ROUND CTA. Closes the overlay,
            cart items PERSIST. Wallet card behind shows them as a pending
            preview with a big green PRINT KOT + BILL button. */}
        <div style={{ flexShrink: 0, background: "#fff", borderTop: "2px solid #000" }}>
          {hasItems ? (
            // 🆕 Captain-match: bottom cart panel lists the selected items with
            // white −/+ steppers + a teal "Add Round" CTA (mirrors CaptainMode
            // AddOrderModal cart). Closing the overlay keeps the cart.
            <div style={{ padding: "12px 16px 18px" }}>
              <div style={{ maxHeight: 150, overflowY: "auto", marginBottom: 8 }}>
                {Object.entries(cart).map(([key, c]) => (
                  <div key={key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "4px 0" }}>
                    <span style={{ fontSize: 14, color: "#000", flex: 1 }}>{c.n}</span>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <button onClick={(e) => { e.stopPropagation(); updateCartQty(key, -1); }} style={{ width: 24, height: 24, borderRadius: 6, background: "#fff", border: "1px solid #000", color: "#000", cursor: "pointer", fontSize: 14 }}>−</button>
                      <span style={{ fontSize: 16, fontWeight: 800, color: "#000", minWidth: 16, textAlign: "center" }}>{c.qty}</span>
                      <button onClick={(e) => { e.stopPropagation(); updateCartQty(key, 1); }} style={{ width: 24, height: 24, borderRadius: 6, background: "#fff", border: "1px solid #000", color: "#000", cursor: "pointer", fontSize: 14 }}>+</button>
                      <span style={{ fontSize: 14, color: "#000", minWidth: 50, textAlign: "right" }}>₹{computeHodBreakdown([c]).grandTotal}</span>
                    </div>
                  </div>
                ))}
              </div>
              <button onClick={() => setShowAddOrder(false)}
                style={{ width: "100%", padding: 14, borderRadius: 12, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 18, fontWeight: 900, cursor: "pointer" }}>
                📝 Add Round · ₹{activeTotal.toLocaleString("en-IN")} ({Object.values(cart).reduce((s, i) => s + i.qty, 0)} items)
              </button>
            </div>
          ) : (
            <div style={{ padding: "10px 14px 18px" }}>
              <div style={{ width: "100%", padding: "14px 10px", borderRadius: 12, fontSize: 13, fontWeight: 800, textAlign: "center", letterSpacing: 0.5,
                background: "#F4F4F0", border: "2px solid #000", color: "#000" }}>
                CART EMPTY · PICK ITEMS TO ADD
              </div>
            </div>
          )}
        </div>
      </div>)}

      {/* 🆕 2026-05-26 v3.26 (Khushi) — sticky-footer fix. When showAddOrder=false
          there's no flex:1 child pushing the bottom bar to the viewport bottom,
          so the 4-button row would float up. marginTop:"auto" pins it to the
          bottom of the flex column regardless. backdropFilter blur keeps the
          earlier sticky-glass look when the timeline scrolls behind it. */}
      {/* 🆕 2026-06-03 v3.215 — marginTop:"auto" REMOVED here and moved to the
          WALLET ACTIONS card above. Two auto-margin siblings in a flex column
          SPLIT the free space (leaving a gap), so the actions card never fully
          anchored to the bottom. With the single auto margin now on the actions
          card, IT absorbs all free space and this footer sits immediately below
          it at the very bottom. */}
      <div style={{ background: "#fff", borderTop: "2px solid #000", padding: "12px 16px 24px", flexShrink: 0, position: "sticky", bottom: 0, zIndex: 5, backdropFilter: "blur(8px)" }}>
        {/* 🆕 2026-05-26 v3.32 — PENDING ORDER cart bar relocated UP above
            WALLET ACTIONS (per Khushi screenshot "JUST SWAP"). Sticky bottom
            footer now holds only the recharge portal trigger. */}

        {/* 2026-05-15 (Khushi UX) — recharge panel is a TOP-anchored POPOVER
            OVERLAY portaled to document.body. PORTAL IS REQUIRED: the cart
            container at line ~1102 has `backdropFilter: blur(8px)`, which
            in modern browsers makes that element a containing block for any
            descendant `position: fixed` element. Without the portal the
            popover gets trapped inside the bottom cart bar and renders
            squished at the bottom (Khushi bug 2026-05-15 PM). Portaling
            escapes that trap and lets it float over the entire viewport. */}
        {rechargeOpen && typeof document !== "undefined" && document.body && createPortal(
          <div onClick={closeOnBackdrop(() => setRechargeOpen(false))}
            style={{ position: "fixed", inset: 0, background: "rgba(3,3,5,.78)", zIndex: 99990, display: "flex", justifyContent: "center", alignItems: "flex-start", paddingTop: 40, paddingBottom: 20, paddingLeft: 12, paddingRight: 12, backdropFilter: "blur(3px)", overflowY: "auto", fontFamily: "'Space Grotesk',sans-serif" }}>
            <div ref={rechargeRowRef} onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxWidth: 460, maxHeight: "calc(100vh - 60px)", overflowY: "auto", background: "#fff", border: "2px solid #000", borderRadius: 18, padding: 22, position: "relative", boxShadow: "none"}}>
              <button onClick={() => setRechargeOpen(false)} title="Close"
                style={{ position: "absolute", top: 12, right: 14, width: 36, height: 36, borderRadius: 10, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 22, cursor: "pointer", lineHeight: 1, padding: 0, fontWeight: 900 }}>×</button>

              {/* HEADER — 🆕 v3.275: walk-ins COLLECT the exact bill, not "recharge". */}
              <div style={{ fontSize: 20, fontWeight: 900, color: "#000", marginBottom: 14, paddingRight: 42, letterSpacing: .5 }}>
                {isWalkinCover ? "💳 COLLECT PAYMENT" : "➕ RECHARGE WALLET"}
              </div>

              {/* BALANCE CARD — 🆕 2026-06-24 v3.382 (Khushi): was a solid teal box
                  with label+balance both #23A094 (invisible) and the name a faint
                  grey — read as "just a green box". Now a clean white Gumroad card:
                  label grey, NAME bold black (clearly visible), balance teal on white. */}
              {!isWalkinCover && (
              <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 12, padding: "12px 14px", marginBottom: 14, display: "flex", justifyContent: "space-between", alignItems: "center", boxShadow: "none"}}>
                <div>
                  <div style={{ fontSize: 11, fontWeight: 800, color: "#6B6B6B", letterSpacing: 1.2, marginBottom: 4 }}>AVAILABLE BALANCE</div>
                  <div style={{ fontSize: 15, fontWeight: 800, color: "#000" }}>{cv.name || cv.tableId || "WALLET"}</div>
                </div>
                <div style={{ fontSize: 28, fontWeight: 900, color: "#23A094", textShadow: "none"}}>
                  ₹{bal.toLocaleString("en-IN")}
                </div>
              </div>
              )}

              {/* DEFICIT BANNER (if any) — not shown for a walk-in (the amount is the fixed bill). */}
              {!isWalkinCover && deficit > 0 && (() => {
                const currentAmt = parseInt(rcAmt) || 0;
                const matches = currentAmt === suggestedRecharge;
                return (
                  /* 🆕 2026-06-24 v3.382 (Khushi): was a big red (#FF5733) banner with
                     white text — recoloured to soft PINK with black text and made
                     more compact (smaller padding + font). RESET button stays solid
                     pink so it still stands out as the tappable element. */
                  <div style={{ background: "#FFD6EC", border: "2px solid #000", borderRadius: 9, padding: "7px 10px", marginBottom: 12, fontSize: 12, fontWeight: 800, color: "#000", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span>⚠ SHORT ₹{Math.round(deficit).toLocaleString("en-IN")} · {matches ? `set to ₹${suggestedRecharge.toLocaleString("en-IN")}` : `tap RESET → ₹${suggestedRecharge.toLocaleString("en-IN")}`}</span>
                    <button onClick={() => { setRcAmt(String(suggestedRecharge)); setRcAmtTouched(false); }}
                      style={{ padding: "5px 10px", borderRadius: 7, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 11, fontWeight: 900, cursor: "pointer", whiteSpace: "nowrap" }}>
                      ↻ RESET
                    </button>
                  </div>
                );
              })()}

              {/* AMOUNT INPUT — big. 🆕 v3.275 — a WALK-IN pays the EXACT bill, so the
                  amount is READ-ONLY (= the live discounted bill); the DISCOUNT / SERVICE
                  TAX controls below adjust it. A normal recharge keeps the editable field. */}
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6 }}>{isWalkinCover ? "AMOUNT TO COLLECT (EXACT BILL)" : "ENTER AMOUNT"}</div>
                <div style={{ display: "flex", alignItems: "center", background: isWalkinCover ? "#F4F4F0" : "#fff", border: "2px solid #000", borderRadius: 12, padding: "4px 14px" }}>
                  <span style={{ fontSize: 26, fontWeight: 900, color: "#000", marginRight: 6 }}>₹</span>
                  {isWalkinCover ? (
                    <div style={{ flex: 1, padding: "12px 0", color: "#000", fontSize: 26, fontWeight: 900, fontVariantNumeric: "tabular-nums" }}>{Math.round(activeTotal).toLocaleString("en-IN")}</div>
                  ) : (
                    <input type="number" value={rcAmt}
                      onChange={(e) => {
                        // While TYPING show exactly what they enter (the GROSS) —
                        // store it as the discount base. The discount is applied
                        // (field → net) the moment they pick a % (effect above) or
                        // blur the field (covers pick-discount-then-type).
                        setRcAmt(e.target.value);
                        setRcAmtTouched(true);
                        setRcBaseAmt(parseInt(e.target.value) || 0);
                      }}
                      onBlur={() => {
                        if (rcBaseAmt > 0 && barDiscPct > 0) {
                          const net = Math.max(0, Math.round(rcBaseAmt * (1 - Math.max(0, barDiscPct) / 100)));
                          if (rcAmt !== String(net)) setRcAmt(String(net));
                        }
                      }}
                      placeholder="0"
                      style={{ flex: 1, background: "transparent", border: "none", padding: "12px 0", color: "#000", fontSize: 26, fontWeight: 900, outline: "none", minWidth: 0 }} />
                  )}
                </div>
              </div>

              {/* PAYMENT METHOD */}
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 8 }}>PAYMENT METHOD</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 8 }}>
                  {(["cash", "upi", "card", "split"] as const).map((m) => (
                    <button key={m} onClick={() => setRcMethod(m)}
                      style={{ padding: "14px 6px", borderRadius: 10, fontSize: 13, fontWeight: 900, cursor: "pointer", letterSpacing: .3,
                        background: rcMethod === m ? "#FF90E8" : "#F4F4F0",
                        border: "2px solid #000",
                        color: rcMethod === m ? "#000" : "#6B6B6B" }}>
                      <div style={{ fontSize: 20, marginBottom: 4 }}>{m === "cash" ? "💵" : m === "upi" ? "📱" : m === "card" ? "💳" : "🔀"}</div>
                      {m === "cash" ? "CASH" : m === "upi" ? "UPI" : m === "card" ? "CARD" : "SPLIT"}
                    </button>
                  ))}
                </div>
                {rcMethod === "split" && (
                  <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                    {(["cash", "upi", "card"] as const).map((k) => (
                      <div key={k}>
                        <div style={{ fontSize: 10, color: "#6B6B6B", textTransform: "uppercase", letterSpacing: .8, marginBottom: 4, textAlign: "center", fontWeight: 800 }}>
                          {k === "cash" ? "💵 CASH" : k === "upi" ? "📱 UPI" : "💳 CARD"}
                        </div>
                        <input type="number" value={rcSplit[k]} onChange={(e) => setRcSplit(s => ({ ...s, [k]: e.target.value }))} placeholder="0"
                          style={{ width: "100%", boxSizing: "border-box", background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "10px 8px", color: "#000", fontSize: 16, fontWeight: 800, textAlign: "center", outline: "none" }} />
                      </div>
                    ))}
                    {(() => {
                      // 🆕 v3.195 — split must total the DISCOUNT-adjusted net (rcNet);
                      // 🆕 v3.275 — for a WALK-IN it must total the exact bill (activeTotal).
                      const amt = isWalkinCover ? Math.round(activeTotal) : rcNet;
                      const sum = (parseInt(rcSplit.cash) || 0) + (parseInt(rcSplit.upi) || 0) + (parseInt(rcSplit.card) || 0);
                      const ok = amt > 0 && sum === amt;
                      return (
                        <div style={{ gridColumn: "1 / -1", fontSize: 12, textAlign: "center", marginTop: 4, color: ok ? "#23A094" : "#6B6B6B", fontWeight: 800 }}>
                          SUM: ₹{sum} {amt > 0 && `/ ₹${amt}`} {ok ? "✓" : sum > amt ? "(OVER)" : ""}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>

              {/* DISCOUNT — opt-in dropdown. Default 0% (no discount) so
                  bartender has to deliberately pick one per order. Presets up
                  to 50% apply on the spot; CUSTOM (> 50%) opens in-app
                  Manager PIN modal.
                  🆕 2026-06-24 (Khushi) — HIDDEN behind SHOW_BAR_DISCOUNT
                  (misleading/unclear; to be revisited). barDiscPct stays 0. */}
              {SHOW_BAR_DISCOUNT && (
              <div style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6 }}>DISCOUNT (OPTIONAL)</div>
                {/* 🆕 2026-06-24 v3.383 (Khushi) — native browser <select> REPLACED
                    with an in-app Gumroad dropdown (white card, 2px black border,
                    pink-highlighted selected row). Options now include 35% + 45%.
                    Inline-expanding (pushes content down) so it can never be
                    clipped by the scrollable portal modal, and it carries no
                    scroll-close listener (avoids the self-scroll-snap-shut bug). */}
                <button type="button" onClick={() => setDiscDdOpen((o) => !o)}
                  style={{ width: "100%", boxSizing: "border-box", background: "#fff", border: "2px solid #000", borderRadius: 12, padding: "14px 14px", color: "#000", fontSize: 16, fontWeight: 900, outline: "none", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span>{barDiscPct <= 0 ? "NO DISCOUNT (0%)" : `${barDiscPct}%`}</span>
                  <span style={{ fontSize: 12, transform: discDdOpen ? "rotate(180deg)" : "none", transition: "transform .15s" }}>▼</span>
                </button>
                {discDdOpen && (
                  <div style={{ marginTop: 6, background: "#fff", border: "2px solid #000", borderRadius: 12, overflow: "hidden" }}>
                    {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50].map((q, idx, arr) => {
                      const sel = barDiscPct === q;
                      return (
                        <button key={q} type="button"
                          onClick={() => {
                            setDiscDdOpen(false);
                            if (q <= 0) { setBarDiscPct(0); return; }
                            // 🆕 2026-06-26 (Khushi) — any non-zero discount needs
                            // Manager approval (WhatsApp OTP or server verification).
                            void (async () => {
                              const ok = await requireBarManagerApproval(
                                `Apply ${q}% discount to this wallet bill.`,
                                { by: staffName, tableId: String(cover.id || "bar"), discountPct: q, amount: Math.round(activeTotal || 0) },
                              );
                              if (ok) { setBarDiscPct(q); showToast(`✅ ${q}% discount applied`); }
                            })();
                          }}
                          style={{ width: "100%", boxSizing: "border-box", textAlign: "left", padding: "12px 14px", background: sel ? "#FF90E8" : "#fff", border: "none", borderBottom: idx < arr.length ? "1px solid #EEE" : "none", color: "#000", fontSize: 15, fontWeight: sel ? 900 : 700, cursor: "pointer" }}>
                          {q === 0 ? "NO DISCOUNT (0%)" : `${q}%`}
                        </button>
                      );
                    })}
                  </div>
                )}
                {/* 🆕 2026-06-24 (Khushi) — once a discount is approved + applied,
                    show a clear GREEN confirmation badge so the bartender knows it
                    is live (white-on-green, 2px black border, Gumroad). */}
                {barDiscPct > 0 && (
                  <div style={{ marginTop: 8, background: "#23A094", border: "2px solid #000", borderRadius: 10, padding: "10px 12px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ color: "#fff", fontSize: 14, fontWeight: 900, letterSpacing: .3 }}>✅ {barDiscPct}% DISCOUNT APPLIED</span>
                    <button type="button" onClick={() => { setBarDiscPct(0); setDiscDdOpen(false); }}
                      style={{ background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "4px 10px", color: "#000", fontSize: 11, fontWeight: 900, cursor: "pointer", letterSpacing: .3 }}>
                      REMOVE
                    </button>
                  </div>
                )}
                {/* 🆕 2026-06-24 v3.384 (Khushi) — the confusing "₹263 − 5% (−₹13) =
                    ₹250" breakdown box was REMOVED. The amount field now shows the
                    net the bartender collects directly (auto-follows the discounted
                    bill), so the gross→net box is redundant. */}
              </div>
              )}

              {/* SERVICE TAX toggle — default ON. 🆕 2026-06-30: NO PIN — per-round
                  bartender decision (mirrors the add-order + pre-order toggles). */}
              <button onClick={requestScToggle}
                style={{ width: "100%", padding: "12px 14px", marginBottom: 14, borderRadius: 12, background: scOn ? "#FF90E8" : "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900, cursor: "pointer", letterSpacing: .5, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>🧾 SERVICE TAX (10%)</span>
                <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ fontSize: 13, fontWeight: 900, opacity: .95 }}>{scOn ? "ON" : "OFF"}</span>
                  {/* 🆕 v3.191 (Khushi) — track was pink-on-pink (same as the
                      button) → invisible. Now a contrasting GREEN (ON) / WHITE
                      (OFF) pill with a 2px black border so the state is clear. */}
                  <span style={{ width: 46, height: 26, borderRadius: 999, background: scOn ? "#23A094" : "#fff", border: "2px solid #000", boxSizing: "border-box", position: "relative", transition: "background .15s" }}>
                    <span style={{ position: "absolute", top: 2, left: scOn ? 22 : 2, width: 18, height: 18, borderRadius: "50%", background: "#fff", border: "1.5px solid #000", boxShadow: "none", transition: "left .15s" }} />
                  </span>
                </span>
              </button>

              {/* BIG CTA — 🆕 v3.275: a WALK-IN collects the exact bill + sends the order
                  (PRINT KOT+BILL) in this one tap; a normal recharge tops up the wallet. */}
              <button onClick={doRecharge} disabled={isWalkinCover ? (rcBusy || activeTotal < 1) : (rcBusy || !rcAmt || rcNet < 1)}
                style={{ width: "100%", padding: "16px 14px", borderRadius: 14, background: isWalkinCover ? "#23A094" : "#FF90E8", border: "2px solid #000", color: isWalkinCover ? "#fff" : "#000", fontSize: 17, fontWeight: 900, cursor: rcBusy ? "not-allowed" : "pointer", letterSpacing: .6, boxShadow: "none"}}>
                {rcBusy ? "PROCESSING..." : isWalkinCover ? `💳 COLLECT ₹${Math.round(activeTotal).toLocaleString("en-IN")} & PRINT KOT+BILL` : `➕ RECHARGE ₹${rcNet}`}
              </button>
              {/* 🆕 2026-07-06 (Khushi PARK & NEXT v2 follow-up) — this SHORT-₹ recharge
                  modal is exactly where the bar/cashier decides to park (guest steps
                  aside to pay). Same doPark as the PENDING ORDER card: saves the cart
                  as a WAITING round, ZERO ₹ moves, wallet closes for the next guest.
                  Only when there IS a cart to park. 🆕 2026-07-06 (Khushi): walk-ins
                  can park too — the guest steps aside to pay (UPI etc.), reopen the
                  parked card later and COLLECT & PRINT as usual. The parked round
                  has items, so _isEmptyWalkin protects the walk-in number from
                  being reclaimed by + NEW WALK-IN. */}
              {Object.keys(cart).length > 0 && (
                <>
                  <button onClick={doPark} disabled={parkBusy || rcBusy || actBusy || billBusy}
                    style={{ width: "100%", marginTop: 10, padding: "13px 14px", borderRadius: 12, background: "#F59E0B", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900, cursor: (parkBusy || rcBusy || actBusy || billBusy) ? "not-allowed" : "pointer", letterSpacing: .4, opacity: (parkBusy || rcBusy || actBusy || billBusy) ? 0.6 : 1 }}>
                    {parkBusy ? "Parking…" : "📥 PARK & NEXT GUEST"}
                  </button>
                  <div style={{ fontSize: 10, color: "#6B6B6B", marginTop: 4, textAlign: "center" }}>
                    Saves the order on this wallet — nothing is charged. Card appears on the bar screen; reopen when payment lands.
                  </div>
                </>
              )}
            </div>
          </div>,
          document.body
        )}

        {/* v3.114 — DISCOUNT modal (in-app, no browser popup). Quick chips
            0/10/20/30/40/50% one-tap; custom % input; above 50% reveals
            inline Manager PIN field (validated via BAR_MANAGER_HASH). */}
        {/* 🆕 2026-06-26 (Khushi) — the DiscountModal Manager-PIN flow was removed.
            Bar discounts are now approved inline via the Manager-WhatsApp-OTP gate
            (requireBarManagerApproval) the moment a preset % is tapped. */}

        {/* 🆕 2026-05-26 v3.26 (Khushi) — Inline PRINT BILL button REMOVED.
            Combined PRINT KOT+BILL lives in the sticky footer button row
            below; it falls through to handleThermalBill() automatically
            when there are billable rounds but no new cart items. */}
        {/* 🆕 2026-06-03 v3.216 (Khushi: "remove this line 'bill 1 printed
            wait 14s'") — the post-print cooldown "✅ Bill #N just printed ·
            wait Xs" indicator block was REMOVED entirely. The
            WALLET_BILL_DEBOUNCE_MS guard in the print handler still prevents
            accidental duplicate reprints; it just no longer renders a banner. */}

        {/* 🆕 2026-05-26 v3.29 — standalone VOID BILL block REMOVED.
            VOID BILL now lives in the centered 5-button action box at the top
            of the wallet card. The "🚫 BILL VOIDED" status indicator is also
            removed (the ACTIVE/EXPIRED pill in the header already conveys
            wallet state; the action box hides VOID BILL once voided). */}

        {/* V4 2026-05-11 — GREEN ✅ verified banner. Shown when the most
            recent online recharge in the last 5 min IS server-verified. Gives
            the bartender positive feedback that the money is real BEFORE they
            tap PRINT KOT (per Khushi's request — turn the button explicitly
            green on verification). Suppressed if there's also a pending tick
            (the warning banner takes priority). */}
        {lastVerifiedOnlineTick && !pendingOnlineTopUp && (
          <div style={{
            marginBottom: 10, padding: "8px 12px", borderRadius: 10,
            background: "#23A094", border: "2px solid #000",
            color: "#fff", fontSize: 13, fontWeight: 900, textAlign: "center", lineHeight: 1.5,
          }}>
            ✅ LAST RECHARGE OF ₹{(lastVerifiedOnlineTick.amount || 0).toLocaleString("en-IN")} VERIFIED BY CUSTOMER
            <div style={{ fontSize: 10, fontWeight: 700, marginTop: 2, opacity: .9, color: "#fff" }}>
              pay …{(lastVerifiedOnlineTick.paymentId || "").slice(-8)} · safe to print KOT
            </div>
          </div>
        )}

        {/* V4 2026-05-11 — pending webhook tick banner. Shown ONLY while a
            recent online recharge is unverified. Gold pulse while inside the
            60-sec block window; turns yellow/warning when we're auto-fail-
            opening (bartender can activate but it'll be flagged in admin). */}
        {pendingOnlineTopUp && (
          <div style={{
            marginBottom: 10, padding: "10px 12px", borderRadius: 10,
            background: pendingTickStillBlocking ? "#FF90E8" : "rgba(245,158,11,.12)",
            border: "2px solid #000",
            color: pendingTickStillBlocking ? "#000" : "#F59E0B",
            fontSize: 12, fontWeight: 800, textAlign: "center", lineHeight: 1.5,
          }}>
            {pendingTickStillBlocking ? (
              <>
                ⏳ AWAITING ✅ WEBHOOK TICK FOR ₹{pendingOnlineTopUp.amount} ONLINE RECHARGE
                <div style={{ fontSize: 10, fontWeight: 600, marginTop: 3, opacity: .8 }}>
                  Auto-allow in {Math.max(0, Math.ceil((PENDING_TICK_FAIL_OPEN_MS - pendingTickAgeMs) / 1000))}s · pay ID …{(pendingOnlineTopUp.paymentId || "").slice(-8)}
                </div>
              </>
            ) : (
              <>
                ⚠ NO WEBHOOK TICK YET — ACTIVATING WILL FLAG AS PENDING
                <div style={{ fontSize: 10, fontWeight: 600, marginTop: 3, opacity: .85 }}>
                  Pay ID …{(pendingOnlineTopUp.paymentId || "").slice(-8)} · admin will see this in Live Monitor
                </div>
              </>
            )}
          </div>
        )}

        {/* 🆕 2026-05-26 v3.29 — v3.27 BIG GREEN block + v3.11 DISC/SC strip
            REMOVED. Khushi: "REMOVE DISC AND SC OFF BUTTONS HERE". The
            5-button captain-style action box at the top of the wallet card
            (inserted right after the rounds list) now carries PRINT KOT+BILL
            as a dedicated button — no need for a separate big-green CTA.
            DISC/SC state (barDiscPct, scOn) and `computePrintAmounts` LEFT
            INTACT so backend bill math defaults work (0% disc, no SC); the
            user-facing toggles are gone. If Khushi wants discount UI back,
            it returns as a small chip inside the ADD ORDER overlay later. */}

        {/* 🆕 2026-05-26 v3.29 — bottom 4-button grid REMOVED. The action
            buttons (now 5: ADD ORDER · PRINT KOT+BILL · PRINT BILL · VOID
            BILL · RECHARGE) live in the centered captain-style action box
            at the TOP of the wallet card — see v3.29 block inserted right
            after the rounds list. */}
      </div>
      {/* V4 2026-05-11 — SCREENSHOT COLLECTION MODAL. Triggered when bartender
          taps PRINT KOT during the 60-sec fail-open window (Razorpay payment
          claimed by customer but our server tick never landed). Forces them
          to visually confirm the customer's UPI app shows a successful
          payment with a ref ID — Khushi reconciles next morning against
          the Razorpay dashboard. Submit proceeds with activation; SKIP also
          activates but with a NO-SCREENSHOT marker so admin sees the gap. */}
      {screenshotPrompt && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(3,3,5,.92)", zIndex: 99999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#F4F4F0", border: "2px solid #000", borderRadius: 8, padding: 22, width: "100%", maxWidth: 380, color: "#000", boxShadow: "none"}}>
            <div style={{ fontSize: 28, textAlign: "center", marginBottom: 6 }}>📸</div>
            <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 19, fontWeight: 900, color: "#F59E0B", textAlign: "center", marginBottom: 8 }}>
              COLLECT PAYMENT SCREENSHOT
            </div>
            <div style={{ fontSize: 12, color: "#6B6B6B", lineHeight: 1.55, marginBottom: 14, textAlign: "center" }}>
              Customer paid <b style={{ color: "#F59E0B" }}>₹{screenshotPrompt.expectedAmount.toLocaleString("en-IN")}</b> online but our server tick hasn't arrived in 60s.
              <br /><b>Look at the customer's phone.</b> Their UPI app should show ✅ SUCCESS with a reference number. Type that ref below — Khushi will cross-check Razorpay tomorrow morning.
            </div>

            <div style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: "rgba(245,158,11,.85)", textTransform: "uppercase", letterSpacing: .8, marginBottom: 4 }}>
                UPI / Bank Reference Number *
              </div>
              <input value={ssUpiRef} onChange={(e) => setSsUpiRef(e.target.value)}
                placeholder="e.g. 412856907321"
                style={{ width: "100%", boxSizing: "border-box", background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "10px 12px", color: "#000", fontSize: 14, outline: "none", fontWeight: 700 }} />
            </div>

            <div style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: "rgba(245,158,11,.85)", textTransform: "uppercase", letterSpacing: .8, marginBottom: 4 }}>
                Customer Phone (verify shown on screen)
              </div>
              <input value={ssPhoneSeen} onChange={(e) => setSsPhoneSeen(e.target.value)}
                placeholder="e.g. 98xxxxxx21"
                style={{ width: "100%", boxSizing: "border-box", background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "10px 12px", color: "#000", fontSize: 14, outline: "none" }} />
            </div>

            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: "#6B6B6B", textTransform: "uppercase", letterSpacing: .8, marginBottom: 4 }}>
                Notes (optional — bank name, time, anything odd)
              </div>
              <input value={ssNote} onChange={(e) => setSsNote(e.target.value)}
                placeholder="e.g. HDFC GPay 11:42pm"
                style={{ width: "100%", boxSizing: "border-box", background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "9px 12px", color: "#000", fontSize: 13, outline: "none" }} />
            </div>

            <button
              onClick={async () => {
                if (!ssUpiRef.trim()) { showToast("Type the UPI ref number from the customer's phone"); return; }
                setSsBusy(true);
                try {
                  await recordPendingPaymentScreenshot(cover.id, {
                    by: staffName,
                    paymentId: screenshotPrompt.paymentId,
                    expectedAmount: screenshotPrompt.expectedAmount,
                    upiRef: ssUpiRef,
                    customerPhoneSeen: ssPhoneSeen,
                    note: ssNote,
                  });
                } catch (e: any) {
                  // Fail-open philosophy — if the audit write fails, we still
                  // let activation proceed (the [PENDING-TICK …] suffix is
                  // already in the staff string so admin sees it either way).
                  showToast(`Screenshot save failed (${e?.message || "network"}) — activating anyway`);
                }
                setSsBusy(false);
                // 🆕 2026-08-01 — resume the ORIGINAL flow (esp. alsoBill) so a
                // PRINT KOT+BILL tap still produces its invoice after the modal.
                const rsSaved = screenshotPrompt?.resume;
                setScreenshotPrompt(null);
                // Re-trigger activate; ssUpiRef is now set so the staff suffix
                // will include the SCREENSHOT marker.
                setTimeout(() => { doActivate(rsSaved?.alsoBill ?? false, rsSaved?.balanceOverride, rsSaved?.tendersOverride, rsSaved?.pendingDirectOverride); }, 50);
              }}
              disabled={ssBusy || !ssUpiRef.trim()}
              style={{ width: "100%", padding: 14, marginBottom: 8, borderRadius: 12, fontSize: 14, fontWeight: 900, cursor: (ssBusy || !ssUpiRef.trim()) ? "not-allowed" : "pointer",
                background: (ssBusy || !ssUpiRef.trim()) ? "rgba(245,158,11,.18)" : "#F59E0B",
                border: "2px solid #000", color: (ssBusy || !ssUpiRef.trim()) ? "rgba(245,158,11,.5)" : "#000" }}>
              {ssBusy ? "SAVING..." : "✓ SAVED — PROCEED & PRINT KOT"}
            </button>

            <button
              onClick={async () => {
                if (!(await centeredConfirm("NO SCREENSHOT?", "Activate WITHOUT screenshot proof?\n\nIf the payment is fake, we may not be able to recover the money. Use only if customer's phone is unavailable.", "YES", "CANCEL", true))) return;
                // 🆕 2026-08-01 — resume the ORIGINAL flow (esp. alsoBill).
                const rsSkip = screenshotPrompt?.resume;
                setScreenshotPrompt(null);
                // ssUpiRef stays empty → staff suffix will say NO-SCREENSHOT.
                setTimeout(() => { doActivate(rsSkip?.alsoBill ?? false, rsSkip?.balanceOverride, rsSkip?.tendersOverride, rsSkip?.pendingDirectOverride); }, 50);
              }}
              disabled={ssBusy}
              style={{ width: "100%", padding: 10, marginBottom: 8, borderRadius: 10, fontSize: 12, fontWeight: 800, cursor: ssBusy ? "not-allowed" : "pointer",
                background: "#FF5733", border: "2px solid #000", color: "#fff" }}>
              ⚠ Skip — Activate without proof
            </button>

            <button onClick={() => setScreenshotPrompt(null)} disabled={ssBusy}
              style={{ width: "100%", padding: 10, borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: ssBusy ? "not-allowed" : "pointer",
                background: "transparent", border: "2px solid #000", color: "#6B6B6B" }}>
              ← Cancel (don't activate)
            </button>
          </div>
        </div>
      )}

      {/* v3.114 — OVER-BALANCE popup. Fires the moment cart total exceeds
          wallet balance. OK dismisses and suppresses the inline disabled
          banner; the RECHARGE button below keeps pulsing red. Re-arms when
          cart goes back under balance. Fail-open: never blocks any action. */}
      {/* 🆕 2026-07-06 (Khushi PARK & NEXT follow-up) — SUPPRESSED for wallets
          holding a PARKED round: the recharge screen already auto-opened with
          the shortfall, so this popup after ✕ was a redundant extra tap. */}
      {activeTotal > bal && !overAck && !showAddOrder && !isWalkinCover && !hasBarParkedRound && (
        <div
          onClick={() => setOverAck(true)}
          style={{ position: "fixed", inset: 0, zIndex: 100, background: "rgba(0,0,0,.78)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20, fontFamily: "'Space Grotesk',sans-serif" }}>
          {/* 🆕 v3.190 (Khushi) — was a dark (#1a0e0e) card with a ⚠️ warning +
              red title that read like an alarm. Now a friendly Gumroad WHITE
              card, no warning icon (calm 💳), INK title — reads as a message. */}
          <div onClick={(e) => e.stopPropagation()}
            style={{ background: "#fff", border: "2px solid #000", borderRadius: 16, padding: "28px 24px", maxWidth: 420, width: "100%", textAlign: "center", boxShadow: "none"}}>
            <div style={{ fontSize: 44, marginBottom: 8 }}>💳</div>
            <div style={{ fontSize: 22, fontWeight: 900, color: "#000", letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 12 }}>
              RECHARGE OF ₹{(activeTotal - bal).toLocaleString("en-IN")} TO CONTINUE
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#6B6B6B", lineHeight: 1.5, marginBottom: 20 }}>
              Cart total ₹{activeTotal.toLocaleString("en-IN")} is more than the wallet balance of ₹{bal.toLocaleString("en-IN")}.
              <br /><br />
              Tap the <span style={{ color: "#23A094", fontWeight: 900 }}>RECHARGE ₹{(activeTotal - bal).toLocaleString("en-IN")}</span> button below to top up the wallet.
            </div>
            <button onClick={() => setOverAck(true)}
              style={{ width: "100%", padding: "16px 14px", borderRadius: 12, fontSize: 17, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5, textTransform: "uppercase",
                background: "#FF90E8", border: "2px solid #000", color: "#000", boxShadow: "none"}}>
              ✓ OK, GOT IT
            </button>
          </div>
        </div>
      )}

      {showVoidBill && (() => {
        const billable = (cv.tabRounds || []).filter((r) => r && (r.status === "activated" || r.status === "served"));
        const refundAmt = billable.reduce((s, r) => s + Number(r.roundTotal || 0), 0);
        // Floor for void slip routing — same logic as handleThermalBill.
        const voidFloor: TabletFloor = tableFloorForIdOrNull(cv.tableId) || normalizeBarPrintFloor(getTabletFloor());
        return (
          <VoidWalletBillModal
            tableId={cv.tableId || cv.ref || ""}
            customerName={cv.name || ""}
            refundAmount={refundAmt}
            walletBalance={bal}
            onCancel={() => setShowVoidBill(false)}
            onConfirm={async ({ pin, reason, notes }) => {
              if (!(await checkManagerPin(pin))) throw new Error("Wrong Manager PIN.");
              // 1. Refund + void (atomic). Throws on failure → modal shows error.
              const result = await voidWalletBill(cv.id, {
                by: staffName, reason, notes,
                billPrintCount: cv.walletBillPrintCount || 0,
              });
              // 2. Loud BILL VOIDED slip to the floor's bill printer.
              await printBillVoid({
                tableId: cv.tableId || cv.ref || "WALLET",
                floorLabel: physicalFloorLabel({ floorLabel: cv.floorLabel, tableId: cv.tableId, tabletFloor: voidFloor }) || "Unknown",
                customerName: cv.name,
                staff: staffName,
                billTotal: result.refundedAmount,
                reason, notes,
                tabletFloor: voidFloor,
              }).catch(() => {});
              // 3. Per-round VOID NOTICE slips to the bar/kitchen printers so
              //    runners see "DO NOT POUR" if drink hasn't left the bar yet.
              //    Best-effort — slip failure must not block the void itself.
              for (const rd of result.voidedRounds) {
                if (!Array.isArray(rd.items) || rd.items.length === 0) continue;
                const valueLost = Number(rd.roundTotal || 0);
                printKOTVoid({
                  tableId: cv.tableId || cv.ref || "WALLET",
                  floorLabel: physicalFloorLabel({ floorLabel: cv.floorLabel, tableId: cv.tableId, tabletFloor: voidFloor }) || "Unknown",
                  customerName: cv.name || "",
                  staff: staffName,
                  roundNum: Number((rd as { roundNum?: number }).roundNum || 0),
                  voidedItems: rd.items as HodOrderItem[],
                  valueLost,
                  reason,
                  tabletFloor: voidFloor,
                }).catch(() => {});
              }
              setShowVoidBill(false);
              showToast(`✅ BILL VOIDED — ₹${Math.round(result.refundedAmount)} refunded · New bal ₹${Math.round(result.newBalance)}`);
            }}
          />
        );
      })()}

      {/* 🆕 2026-07-03 (Khushi) — per-ROUND void modal (duplicate punches).
          Reuses VoidWalletBillModal chrome; voids ONE round, refunds it back
          to the wallet if it was already rung in. Manager PIN gated. */}
      {voidRoundTarget && (
        <VoidWalletBillModal
          tableId={cv.tableId || cv.ref || ""}
          customerName={cv.name || ""}
          refundAmount={voidRoundTarget.total}
          walletBalance={bal}
          title="🗑 VOID THIS ROUND"
          blurb="Removes ONLY this round (duplicate punch / wrong order). Other rounds untouched. Audit trail captured. Choose below whether the amount goes back to the wallet — for DUPLICATE punches keep NO REFUND (the guest never paid for the duplicate)."
          amountLabel="ROUND AMOUNT TO VOID"
          confirmLabel="🗑 CONFIRM VOID ROUND"
          refundChoice
          onCancel={() => setVoidRoundTarget(null)}
          onConfirm={async ({ pin, reason, notes, refund }) => {
            if (!(await checkManagerPin(pin))) throw new Error("Wrong Manager PIN.");
            const result = await voidWalletRound(cv.id,
              { placedAt: voidRoundTarget.placedAt, roundNum: voidRoundTarget.roundNum, roundTotal: voidRoundTarget.roundTotal },
              { by: staffName, reason, notes, skipRefund: !refund });
            // Loud VOID NOTICE slip so bar/kitchen stop making it. Best-effort.
            if (result.voidedItems.length > 0) {
              printKOTVoid({
                tableId: cv.tableId || cv.ref || "WALLET",
                floorLabel: physicalFloorLabel({ floorLabel: cv.floorLabel, tableId: cv.tableId, tabletFloor: tableFloorForIdOrNull(cv.tableId) || normalizeBarPrintFloor(getTabletFloor()) }) || "Unknown",
                customerName: cv.name || "",
                staff: staffName,
                roundNum: Number(voidRoundTarget.roundNum || 0),
                voidedItems: result.voidedItems,
                valueLost: Number(voidRoundTarget.roundTotal || 0),
                reason,
                tabletFloor: tableFloorForIdOrNull(cv.tableId) || normalizeBarPrintFloor(getTabletFloor()),
              }).catch(() => {});
            }
            setVoidRoundTarget(null);
            showToast(result.refundedAmount > 0
              ? `✅ ROUND VOIDED — ₹${Math.round(result.refundedAmount)} back in wallet · New bal ₹${Math.round(result.newBalance)}`
              : result.wasDebited
                ? "✅ ROUND VOIDED — no refund (removed without crediting wallet)"
                : "✅ ROUND VOIDED — nothing was charged for it");
          }}
        />
      )}

      {/* 🔴 2026-05-25 (Khushi) — RECHARGE SUCCESS POPUP. Bartender MUST
          click OK to dismiss. Replaces the easy-to-miss toast so the
          bartender (and ideally the customer looking at the tablet) get
          explicit confirmation before moving on to PRINT KOT + BILL. */}
      {rechargeSuccess && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.75)", zIndex: 100000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 18, padding: 22, width: "100%", maxWidth: 360, boxShadow: "none", textAlign: "center" }}>
            <div style={{ fontSize: 44, marginBottom: 6 }}>✅</div>
            <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 22, fontWeight: 900, color: "#23A094", marginBottom: 6, letterSpacing: 0.4 }}>
              RECHARGE SUCCESSFUL
            </div>
            <div style={{ fontSize: 14, color: "#6B6B6B", marginBottom: 4 }}>
              ₹{rechargeSuccess.amount.toLocaleString("en-IN")} added via {rechargeSuccess.method === "cash" ? "💵 CASH" : rechargeSuccess.method === "upi" ? "📱 UPI" : rechargeSuccess.method === "card" ? "💳 CARD" : "🔀 SPLIT"}
            </div>
            <div style={{ fontSize: 13, fontWeight: 800, color: "#000", marginBottom: 18 }}>
              New balance: ₹{rechargeSuccess.newBalance.toLocaleString("en-IN")}
            </div>
            <button onClick={() => { setRechargeSuccess(null); setRechargeOpen(false); }}
              style={{ width: "100%", padding: 14, borderRadius: 10, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 16, fontWeight: 900, letterSpacing: 1, cursor: "pointer", boxShadow: "none"}}>
              OK — continue
            </button>
            <div style={{ fontSize: 10, color: "#6B6B6B", marginTop: 10 }}>
              Then tap 🖨 PRINT KOT + BILL below
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// 🆕 2026-05-26 (Khushi) — BAR-SIDE BOOKING PREVIEW MODAL.
// Mirrors Captain Mode's BookingDetailModal feel. When bartender scans a
// table-linked wallet QR (or taps a TABLE WALLET row in search results),
// we FIRST show a compact preview of the booking — table id, floor,
// guest name, party size, arrival time, phone, aggregator badge, list of
// rounds-so-far, wallet balance — so the bartender knows EXACTLY which
// table the wallet belongs to before they start ringing drinks. Then
// 🍸 OPEN WALLET advances to the existing WalletOverlay (cart flow).
//
// FAIL-OPEN: if the reservation can't be fetched (network blip, off-map
// walk-in, pure cover wallet that isn't a table booking), we still show
// the modal with whatever cover fields we have — and OPEN WALLET still
// works. Bartender is NEVER blocked from serving.
// ─────────────────────────────────────────────────────────────────────
function BarBookingPreviewModal({ cover, onCancel, onOpen }: {
  cover: HodCover; onCancel: () => void; onOpen: () => void;
}) {
  const [resv, setResv] = useState<HodTableReservation | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const bid = cover.bookingId || "";
        if (!bid) { if (alive) setLoading(false); return; }
        // 1) Try the deterministic doc id first (covers + reservations share
        // the same coverDocIdFor mapping for table-source bookings).
        const direct = await fsGetDoc(fsDoc(db, "tableReservations", coverDocIdFor(bid)));
        if (direct.exists()) {
          if (alive) { setResv({ _docId: direct.id, ...direct.data() } as HodTableReservation); setLoading(false); }
          return;
        }
        // 2) Fallback: query by bookingRef.
        const q = fsQuery(fsCollection(db, "tableReservations"), fsWhere("bookingRef", "==", bid), fsLimit(1));
        const snap = await fsGetDocs(q);
        if (!snap.empty) {
          const d = snap.docs[0];
          if (alive) { setResv({ _docId: d.id, ...d.data() } as HodTableReservation); setLoading(false); }
          return;
        }
        if (alive) setLoading(false);
      } catch {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [cover.bookingId]);

  const tableId = (resv?.tableId || cover.tableId || cover.ref || "WALLET").toUpperCase();
  const floor = resv?.floorLabel || cover.floorLabel || "";
  const name = resv?.customerName || cover.name || "—";
  const phone = resv?.phone || cover.phone || "";
  const partySize = resv?.partySize || 0;
  const arrival = resv?.arrivalTime || "";
  const source = (resv?.source || "").toLowerCase();
  const aggregator = resv?.aggregator || "";
  const discountPct = resv?.discountPercent || 0;
  const balance = cover.coverBalance || 0;
  const rounds = resv?.tabRounds || cover.tabRounds || [];
  const checkedIn = !!resv?.actualArrivalTime;

  const sourceBadge = (() => {
    if (source === "swiggy-dineout" || aggregator === "swiggy-dineout") return { label: `SWIGGY DINEOUT · ${discountPct || 30}%`, bg: "#E13B36", fg: "#fff" };
    if (source === "zomato" || aggregator === "zomato") return { label: `ZOMATO · ${discountPct || 30}%`, bg: "#CB202D", fg: "#fff" };
    if (source === "eazydiner" || aggregator === "eazydiner") return { label: `EAZYDINER · ${discountPct || 25}%`, bg: "#F7941D", fg: "#fff" };
    if (source === "corporate") return { label: "CORPORATE", bg: "#3B82F6", fg: "#fff" };
    if (source === "walkin" || source === "walk-in") return { label: "WALK-IN", bg: "#6B7280", fg: "#fff" };
    return null;
  })();

  return createPortal(
    <div onClick={closeOnBackdrop(onCancel)}
      style={{ position: "fixed", inset: 0, background: "rgba(3,3,5,.97)", backdropFilter: "blur(14px) saturate(120%)", WebkitBackdropFilter: "blur(14px) saturate(120%)", zIndex: 9998, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "20px 12px", overflowY: "auto" }}>
      <div onClick={(e) => e.stopPropagation()}
        style={{ width: "100%", maxWidth: 540, position: "relative", fontFamily: "'Space Grotesk', sans-serif" }}>
        <button onClick={onCancel}
          style={{ position: "sticky", top: 0, marginLeft: "auto", display: "block", padding: "8px 14px", borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 800, cursor: "pointer", marginBottom: 8, letterSpacing: .5, zIndex: 1 }}>
          ✕ CLOSE
        </button>
        <div style={{ boxShadow: "none", borderRadius: 16, background: "#fff", border: "2px solid #000", padding: 20, color: "#000" }}>
          {/* Header row — table id + floor + balance */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 10, gap: 12 }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <div style={{ fontSize: 32, fontWeight: 900, color: "#000", letterSpacing: 1 }}>{tableId}</div>
                {floor && <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 600 }}>{floor}</div>}
                {checkedIn && (
                  <span style={{ fontSize: 11, fontWeight: 800, padding: "4px 10px", borderRadius: 999, background: "#23A094", border: "2px solid #000", color: "#fff" }}>
                    ✓ GUEST ARRIVED
                  </span>
                )}
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 22, fontWeight: 900, color: balance > 0 ? "#23A094" : "#FF5733" }}>₹{balance.toLocaleString("en-IN")}</div>
              <div style={{ fontSize: 10, color: "#6B6B6B", fontWeight: 700, letterSpacing: .5 }}>WALLET BALANCE</div>
            </div>
          </div>

          {/* Guest name */}
          <div style={{ fontSize: 26, fontWeight: 900, color: "#000", marginBottom: 10, fontFamily: "'Space Grotesk', sans-serif", textTransform: "uppercase", letterSpacing: -.3 }}>{name}</div>

          {/* Meta strip — party, arrival, phone, ref.
              🆕 2026-05-26 (Khushi) — phone + ref promoted to bold gold pills
              so bartender spots them instantly at the well; no duplication. */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12, alignItems: "center" }}>
            {partySize > 0 && <span style={{ fontSize: 13, color: "#6B6B6B" }}>👥 {partySize}p</span>}
            {arrival && <span style={{ fontSize: 13, color: "#6B6B6B" }}>🕘 {arrival}</span>}
            {phone && (
              <span style={{ background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 800, padding: "4px 10px", borderRadius: 8, letterSpacing: .3 }}>
                📱 +91 {phone}
              </span>
            )}
            {cover.ref && (
              <span style={{ background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 800, padding: "4px 10px", borderRadius: 8, fontFamily: "monospace", letterSpacing: .5 }}>
                #{cover.ref}
              </span>
            )}
          </div>

          {/* Source / aggregator badge */}
          {sourceBadge && (
            <div style={{ display: "inline-block", padding: "6px 12px", borderRadius: 8, background: sourceBadge.bg, color: sourceBadge.fg, fontSize: 11, fontWeight: 900, letterSpacing: .8, marginBottom: 14 }}>
              {sourceBadge.label}
            </div>
          )}

          {/* Rounds list */}
          <div style={{ borderTop: "2px solid #000", paddingTop: 12, marginBottom: 14 }}>
            {loading && <div style={{ fontSize: 12, color: "#6B6B6B", textAlign: "center", padding: 12 }}>Loading rounds…</div>}
            {!loading && rounds.length === 0 && (
              <div style={{ fontSize: 12, color: "#6B6B6B", textAlign: "center", padding: 12 }}>No rounds yet — first order of the night.</div>
            )}
            {!loading && rounds.length > 0 && rounds.map((rd, i) => {
              const items: HodOrderItem[] = Array.isArray(rd.items) ? (rd.items as HodOrderItem[]) : [];
              const status = (rd.status || "").toLowerCase();
              const statusColor = status === "served" || status === "activated" ? "#22C55E"
                : status === "preparing" ? "#F59E0B"
                : status === "voided" ? "#EF4444" : "#6B6B6B";
              const statusLabel = status === "served" || status === "activated" ? "✓ SERVED"
                : status === "preparing" ? "🟠 PREPARING"
                : status === "voided" ? "✗ VOIDED" : (status || "—").toUpperCase();
              return (
                <div key={(rd as { id?: string }).id || i} style={{ marginBottom: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                    <div style={{ fontSize: 13, fontWeight: 800, color: "#000" }}>● ROUND {i + 1}</div>
                    <div style={{ fontSize: 11, fontWeight: 800, color: statusColor }}>{statusLabel}</div>
                  </div>
                  {items.map((it, j) => (
                    <div key={j} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, color: "#6B6B6B", padding: "2px 4px" }}>
                      <span>{it.qty}× {it.n}</span>
                      <span style={{ color: "#000", fontWeight: 700 }}>₹{Math.round((it.p || 0) * (it.qty || 1)).toLocaleString("en-IN")}</span>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>

          {/* Actions */}
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={onCancel}
              style={{ flex: 1, padding: "14px 12px", borderRadius: 10, background: "transparent", border: "2px solid #000", color: "#6B6B6B", fontSize: 13, fontWeight: 800, cursor: "pointer", letterSpacing: .5 }}>
              ✕ CANCEL
            </button>
            <button onClick={onOpen}
              style={{ flex: 2, padding: "14px 12px", borderRadius: 10, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900, cursor: "pointer", letterSpacing: .8 }}>
              🍸 OPEN WALLET
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

// 🆕 2026-07-06 (Khushi PARK & NEXT v2) — LIVE parked-wallet card. Fed
// directly from the shared subscribeBarParkedCovers snapshot (NO per-card
// listener — v1's per-chip subscribeToCover is gone), so every bar tablet
// shows the same cards and they vanish the instant the order is billed or
// voided. ✕ hides the card on THIS tablet only, keyed by coverId+placedAt
// so a fresh re-park makes it reappear.
function ParkedCard({ cover, onOpen, onDismiss }: {
  cover: HodCover;
  onOpen: (cv: HodCover) => void;
  onDismiss: (key: string) => void;
}) {
  const parked = ((cover.tabRounds || []) as HodTabRound[]).find(
    (rd) => rd && rd.status === "preparing" && (rd as unknown as { source?: string }).source === "bar_parked",
  );
  if (!parked) return null; // defensive — subscription already filters
  const showTotal = Math.round(computeHodBreakdownAdjusted((parked.items || []) as HodOrderItem[], (parked as unknown as { discountPct?: number }).discountPct ?? 0, (parked as unknown as { scOn?: boolean }).scOn !== false).grandTotal);
  const paid = (cover.coverBalance || 0) >= showTotal && showTotal > 0;
  const itemCount = ((parked.items || []) as HodOrderItem[]).reduce((s, it) => s + (it.qty || 0), 0);
  const placedBy = (parked as unknown as { placedBy?: string }).placedBy || "";
  const at = (parked as unknown as { placedAt?: string }).placedAt || "";
  const atLabel = at ? new Date(at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }) : "";
  return (
    <div onClick={() => onOpen(cover)} role="button"
      style={{ position: "relative", width: 168, padding: "10px 12px", borderRadius: 14, border: "2px solid #000", boxShadow: "3px 3px 0 #000", background: paid ? "#D7F8E8" : "#FFF7E6", cursor: "pointer" }}>
      <span onClick={(e) => { e.stopPropagation(); onDismiss(`${cover.id}|${at}`); }} title="Hide card on this tablet (order stays saved on the wallet)"
        style={{ position: "absolute", top: 6, right: 6, width: 22, height: 22, borderRadius: 6, border: "2px solid #000", background: "#fff", color: "#000", fontSize: 12, fontWeight: 900, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>✕</span>
      <div style={{ fontSize: 13, fontWeight: 900, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", paddingRight: 24 }}>{cover.name || "Guest"}</div>
      <div style={{ fontSize: 10.5, fontWeight: 800, color: "#555", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        {cover.ref || "—"}{cover.phone ? ` · ${cover.phone}` : ""}
      </div>
      <div style={{ fontSize: 16, fontWeight: 900, color: "#000", marginTop: 4 }}>₹{showTotal.toLocaleString("en-IN")}</div>
      <div style={{ fontSize: 10.5, fontWeight: 800, color: "#555" }}>{itemCount} item{itemCount === 1 ? "" : "s"}{atLabel ? ` · ${atLabel}` : ""}{placedBy ? ` · by ${placedBy}` : ""}</div>
      <div style={{ marginTop: 6, fontSize: 11, fontWeight: 900, color: paid ? "#0F7B4D" : "#B45309" }}>
        {paid ? "✅ PAID — TAP TO BILL" : "⏳ AWAITING PAYMENT"}
      </div>
    </div>
  );
}

function BarMain({ staffName, onLogout }: { staffName: string; onLogout: () => void }) {
  const [scanning, setScanning] = useState(false);
  // 🛠 2026-07-06 (Khushi) — FIX PAYMENT MODE tool (relabel a settled payment's
  // cash/UPI/card, manager OTP/PIN gated; amount never changes).
  const [fixPayOpen, setFixPayOpen] = useState(false);
  // 🆕 2026-05-26 (Khushi big-night batch) — NC + BILL DUE.
  const [ncOpen, setNcOpen] = useState(false);
  // 🆕 v3.114 (Khushi LIVE): in-app modal for no-wallet-found scans (replaces tiny top toast).
  const [noWalletQr, setNoWalletQr] = useState<string | null>(null);
  const [billDueOpen, setBillDueOpen] = useState(false);
  // 🆕 2026-06-05 v3.224 (Khushi) — LIVE REPORTS for Bar/Cashier mode.
  // LIVE REPORTS moved to Boss Mode → Sales → Bar Reports (2026-06-30).
  // 🆕 2026-07-12 (Khushi) — MIRRORED BACK behind a Manager-PIN gate (header
  // button next to Logout). Boss Mode → Sales → 🍸 Bar Reports keeps its copy —
  // same BarReportsModal component, so numbers can't drift.
  const [barReportsOpen, setBarReportsOpen] = useState(false);
  const [billDueRows, setBillDueRows] = useState<BillDueDoc[]>([]);
  useEffect(() => subscribeBillDue(setBillDueRows), []);
  // 🆕 2026-07-01 (Khushi) — CAPTAIN staff friends&family bill-due tabs
  // (staffEmployeeId set) are now settled from Captain mode's own "CAPTAIN
  // BILL DUE" tab, so they must NOT inflate the bar/cashier badge here.
  const openBillDueCount = billDueRows.filter((r) => r.status === "open" && !(r.kind === "billdue" && r.staffEmployeeId)).length;
  const [searchQ, setSearchQ] = useState("");
  const [results, setResults] = useState<HodCover[]>([]);
  const [guestHits, setGuestHits] = useState<HodGuestSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeCover, setActiveCover] = useState<HodCover | null>(null);
  // 🆕 2026-06-24 (Khushi) — bumped on EVERY wallet open/scan so WalletOverlay
  // force-resets the bartender's discount to 0% + SC ON, even when re-scanning
  // the SAME customer (same cover.id → overlay doesn't remount on its own).
  const [scanNonce, setScanNonce] = useState(0);
  // 🆕 2026-07-06 (Khushi PARK & NEXT v2) — LIVE parked wallets on the bar
  // home screen. v1 was per-tablet localStorage chips (parked on tablet A →
  // invisible on tablet B / fresh session — Khushi hit exactly this). Now a
  // narrow shared listener (where barParked==true, 0-5 docs) feeds cards on
  // EVERY bar tablet; billing/voiding the order removes the card everywhere
  // automatically. ✕ only hides locally (dismiss keys in localStorage, keyed
  // coverId|placedAt so a fresh re-park resurfaces the card).
  const [parkedLive, setParkedLive] = useState<HodCover[]>([]);
  useEffect(() => subscribeBarParkedCovers(setParkedLive), []);
  const [parkedDismissed, setParkedDismissed] = useState<string[]>(() => {
    try { const raw = localStorage.getItem("hod_bar_parked_hide_v2"); const arr = raw ? JSON.parse(raw) : []; return Array.isArray(arr) ? arr.slice(0, 40) : []; } catch { return []; }
  });
  const dismissParkedCard = useCallback((key: string) => {
    setParkedDismissed((prev) => {
      const next = [key, ...prev.filter((k) => k !== key)].slice(0, 40);
      try { localStorage.setItem("hod_bar_parked_hide_v2", JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);
  const parkedCards = parkedLive.filter((cv) => {
    const rd = ((cv.tabRounds || []) as HodTabRound[]).find(
      (r) => r && r.status === "preparing" && (r as unknown as { source?: string }).source === "bar_parked");
    if (!rd) return false;
    return !parkedDismissed.includes(`${cv.id}|${(rd as unknown as { placedAt?: string }).placedAt || ""}`);
  });
  // (PARK & NEXT v2) Legacy heal via search too: a wallet parked before the
  // flag existed surfaces in search results — stamp it there so the card
  // strip picks it up without even opening the wallet. Idempotent + fail-open.
  useEffect(() => { results.forEach((cv) => healBarParkedFlag(cv)); }, [results]);
  // 🆕 2026-07-06 (Khushi) — CAPTAIN ⇄ BAR mode switch, same staff, no re-login.
  const { setActiveMode: barSetActiveMode } = useStaff();
  const [, setBarLocation] = useLocation();
  // 🆕 2026-05-26 (Khushi) — Captain-style booking preview FIRST, then wallet.
  const [previewCover, setPreviewCover] = useState<HodCover | null>(null);
  const [toast, setToast] = useState("");
  // 🚶 2026-05-25 (Khushi GO-LIVE) — NEW WALK-IN button busy flag.
  const [walkinBusy, setWalkinBusy] = useState(false);
  // 🆕 2026-07-23 (owner: "GST must be 100% even if network is down") — bill
  // journal: start the 30s/on-reconnect retry loop and show a RED badge while
  // ANY bill record is still unsynced, so a failed write can never be invisible.
  const [unsyncedBills, setUnsyncedBills] = useState(0);
  useEffect(() => {
    startBillJournalFlusher();
    // 🆕 2026-08-01 — also recover any posKOTs invoice DOCS journaled on a
    // previous night (tablet crashed/offline before they landed).
    startPosBillJournalFlusher();
    return subscribeBillJournal(setUnsyncedBills);
  }, []);

  // 🆕 2026-06-24 (Khushi) — TWO BARS: main bar on GROUND, second bar on FIRST
  // floor; guests redeem at either. Bar/Cashier KOTs + bills route to the
  // tablet's saved floor (getTabletFloor). Captains share tablets and move
  // between floors, so this toggle lets them flip the PRINT FLOOR live before
  // printing — no reload, ZERO Firestore reads (localStorage only). Every bar
  // print path (walk-in / NC KOT / NC bill / wallet KOT+BILL) already falls
  // back to getTabletFloor() when the cover has no table, so flipping this
  // is all that's needed to send the chit to the right bar's printer.
  const [printFloor, setPrintFloor] = useState<TabletFloor>(() =>
    normalizeBarPrintFloor(getTabletFloor()),
  );
  const setBarPrintFloor = (f: TabletFloor) => {
    const next = normalizeBarPrintFloor(f);
    setTabletFloor(next);
    setPrintFloor(next);
  };
  // Normalize ONLY a never-set (null) tablet floor: the print helper silently
  // defaults a null floor to "ff" (first), which would NOT match the "GROUND"
  // the toggle shows on first load. Persist the displayed default once so what
  // the bartender sees is exactly where it prints. We deliberately DON'T touch
  // a saved "rooftop" value — that's a first-class deliberate setting other
  // modes (Captain/Admin) share via the same key; only an explicit toggle tap
  // changes it.
  useEffect(() => {
    const saved = getTabletFloor();
    if (saved === null) setTabletFloor(printFloor);
    else if (saved !== printFloor) setPrintFloor(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 🆕 2026-06-12 v3.259 (Khushi) — RECENT TRANSACTIONS panel below the search
  // box. Collapsed by default; tapping the header reveals tonight's most-recent
  // 10 wallet transactions, with a "View full transactions" toggle (all of the
  // night) and a CSV download. Each row expands into a bill-style breakdown
  // (items ordered · amount redeemed · available balance). Scoped to the current
  // operational night (rolls at 7 AM IST) so it auto-clears for the next party.
  const [txOpen, setTxOpen] = useState(false);
  const [txFull, setTxFull] = useState(false);
  const [txCovers, setTxCovers] = useState<HodCover[]>([]);
  const [txExpanded, setTxExpanded] = useState<Record<string, boolean>>({});
  // Only subscribe WHILE the panel is open — the covers feed fans out reads per
  // cover, so a permanent listener would tax the bar tablet all night. Collapsed
  // = zero read cost. (Matches the project's read-cost discipline.)
  useEffect(() => {
    if (!txOpen) return;
    const unsub = subscribeToCoversForNight(getOperationalNightStr(), setTxCovers);
    return () => unsub();
  }, [txOpen]);

  // 🍽 2026-05-25 v2 (Khushi safety net) — DASHBOARD-LEVEL food-ready listener.
  // Strip inside an open wallet only fires when bartender is LOOKING at that
  // cover. If wallet is closed → bartender misses it. This badge sits in the
  // header at all times, pulses when ANY bar wallet has food ready, opens a
  // popover with one-tap ✓ PICKED UP per row. 🛟 FALLBACK: failure mode is
  // already covered by captain dashboard Fix C — both screens can clear, so
  // a stuck row is impossible going forward. Filtered to bar covers only
  // (coverDocId present) to avoid showing table reservations the captain owns.
  const [readyKDSBar, setReadyKDSBar] = useState<HodKDSItem[]>([]);
  const [readyPopoverOpen, setReadyPopoverOpen] = useState(false);
  useEffect(() => {
    const unsub = subscribeToReadyKDSItems((all) => {
      setReadyKDSBar(all.filter((it) => !!it.coverDocId));
    });
    return () => unsub();
  }, []);

  // 🆕 2026-05-25 (Khushi STRATEGY C) — DASHBOARD INCOMING CUSTOMER ORDERS.
  // Backstop for orphan/stale wallets: customer site writes preparing rounds
  // with source:'customer_self_order_bar' (or _table). If bartender doesn't
  // have that wallet open AND captain card isn't fresh (e.g. table was
  // released + re-seated), nobody sees the order. This tile subscribes to
  // tonight's covers, filters for ANY cover with a preparing
  // customer_self_order_* round, and surfaces one tappable tile per cover.
  // Tapping opens the wallet — bartender then rings/voids the round as
  // usual via WalletOverlay. The tile auto-disappears when the round flips
  // out of "preparing" (existing activate/void flow handles this).
  // 🆕 2026-05-25 v2 (READ-COST FIX) — switched from subscribeToCoversForNight
  // to subscribeIncomingCustomerOrders. The night-scoped feed was charging
  // reads for ALL covers on every cover update (recharges, KOTs, balance
  // changes) — pushing Firestore reads up by 4-5x. The new helper queries
  // only covers with `hasIncomingCustomerOrder == true` (set by customer
  // site at-bar write, cleared in activateCoverOrder). Typical result set
  // is 0-3 docs, so cost is proportional to actual pending self-orders.
  // 🆕 2026-05-27 v3.104 (Khushi LIVE) — INCOMING CUSTOMER ORDERS tile REMOVED
  // from Bar Mode. Bartender is busy all night and the purple "table for 4"
  // notification was unclickable noise (taps did nothing because the tile only
  // opens the wallet; customer self-orders flow through captain-side activate).
  // Listener killed too so this Bar tablet pays ZERO reads on the
  // hasIncomingCustomerOrder query (was a permanent onSnapshot). Tile JSX
  // below is also gated `false &&` to keep the code archeology intact for
  // future revival if Khushi changes her mind.
  const [incoming] = useState<HodCover[]>([]);

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(""), 3000); };

  // 🛡 BUGFIX 2026-05-08: Bar Mode must refuse table bookings (TABLE FOR 4 /
  // VVIP TABLE FOR 6). Those bills run through Captain Mode where GST + 5%
  // service charge is applied at end of night. Bar Mode is pay-and-go for
  // cover wallets only. Reject at every entry point: QR scan + search click.
  //
  // 🆕 2026-05-27 v3.42 (Khushi) — SUPERSEDES the 2026-05-25 "I'M AT THE BAR"
  // exception. With customer-site v3.42 pre-crediting table wallets at booking
  // time (coverActivated = ₹5,000 / ₹15,000 the moment Razorpay clears), every
  // single HODTAB / TBL- / AGG- now has coverActivated > 0 — which would
  // funnel ALL table guests into Bar Mode under the old exception, exactly
  // opposite of the intended "tables = captain-served, single deduction at
  // DONE ORDERING" flow. New rule: tables ALWAYS bounce to captain regardless
  // of activation. The old workaround (cover-on-table for tables without a
  // captain yet) is obsolete now that wallet pre-credit happens at booking.
  // 🆕 2026-06-02 v3.180 (Khushi BUG) — re-introduce the "I'M AT THE BAR"
  // exception, but gated on an EXPLICIT customer choice flag (`atBar`), NOT on
  // coverActivated (the v3.42 trap where pre-credit made EVERY table auto-qualify
  // for bar service). The customer site sets `atBar:true` on the cover ONLY when
  // the guest taps "I'M AT THE BAR". So: tables still bounce to captain by
  // default; a guest who explicitly chose the bar can now be served there.
  const tryOpenCover = (cover: HodCover) => {
    if (cover.isTableBooking && !(cover as any).atBar) {
      showToast("🪑 TABLE BOOKING — ASK CUSTOMER'S CAPTAIN TO TAKE ORDER");
      return;
    }
    // 🆕 2026-05-26 v3.16 (Khushi) — REVERTED the v3.12 preview-first step.
    // Khushi screenshot showed the preview was a dead-end with only an OPEN
    // WALLET button — she wants Captain-style: ONE box with ALL action
    // buttons (ADD ORDER, RECHARGE, SEND MENU, PRINT BILL, SETTLE, RELEASE).
    // The existing WalletOverlay already IS that box. Skip the preview and
    // open the wallet directly on every scan/click.
    setScanNonce((n) => n + 1);
    setActiveCover(cover);
  };

  const handleQrResult = async (data: string) => {
    setScanning(false);
    let ref = data;
    // 🐛 FIX 2026-05-08: customer-site QRs encode `?verify=REF` (not `?wallet=`/`?ref=`).
    try { const url = new URL(data); ref = url.searchParams.get("verify") || url.searchParams.get("wallet") || url.searchParams.get("ref") || data; } catch {}
    try {
      const cover = await getCoverByRef(ref);
      if (cover) {
        // 🆕 2026-08-09 (SIDDU/Nithish live incident) — a guest showed an OLD
        // wallet link from a past night (WhatsApp history); scanning its QR
        // opened another customer's expired wallet and rounds. NEVER open an
        // expired cover from a scan — tell the cashier exactly what happened.
        const _e = effectiveExpiryMs(cover.expiresAt);
        if (_e != null && _e < Date.now()) {
          await centeredConfirm(
            "⛔ OLD WALLET SCANNED",
            `This QR belongs to "${cover.name || cover.ref}" from ${cover.date || "a previous night"} — that wallet has EXPIRED.\n\nThe guest has opened an OLD link (probably from WhatsApp history). Ask them for TONIGHT'S wallet QR/link, or find them by name/phone in search.`,
            "OK", "CLOSE", true,
          );
          return;
        }
        tryOpenCover(cover);
      }
      else setNoWalletQr(ref);
    } catch { setNoWalletQr(ref); }
  };

  const handleSearch = async () => {
    if (!searchQ.trim()) return;
    setSearching(true);
    try {
      // Search covers (drinkable wallets) AND bookings/guestlist (find anyone)
      // in parallel. Guestlist hits without a wallet are surfaced read-only so
      // bartender knows the guest exists and can ask them to top-up at the door.
      // V3 2026-05-11 — scoped to tonight's operational night (12pm→12pm window).
      // Drops EXPIRED wallets (past nights) and bookings for other dates so the
      // bartender doesn't accidentally open a stale wallet from last weekend.
      const tonight = getOperationalNightStr();
      const [covers, guests] = await Promise.all([
        searchCovers(searchQ.trim(), tonight),
        searchBookingsAndGuestlist(searchQ.trim(), tonight),
      ]);
      // 2026-05-15 (Khushi UX) — DO NOT filter out ₹0 balance wallets.
      // Entry-only / "Pay at venue" guests show up with coverBalance:0 until
      // they recharge — bartender MUST be able to find them to top up. Only
      // expired wallets (past nights) are dropped.
      setResults(covers.filter((c) => { const e = effectiveExpiryMs(c.expiresAt); return e == null || e >= Date.now(); }));
      // Hide guest hits that already have a matching cover wallet (by ref)
      // to avoid showing the same person twice.
      const coverRefs = new Set(covers.map((c) => c.ref));
      setGuestHits(guests.filter((g) => !coverRefs.has(g.ref)));
      if (covers.length === 0 && guests.length === 0) showToast("No results found");
    } catch { showToast("Search failed"); }
    setSearching(false);
  };

  // 🆕 2026-06-12 v3.259 (Khushi) — RECENT TRANSACTIONS data shaping.
  // One row per cover (customer) that had ANY wallet activity tonight: orders,
  // redemptions or recharges. Billed = ₹ of all rounds; Redeemed = coverUsed
  // (₹ pulled from the wallet); Balance = coverBalance (₹ left). Sorted by the
  // customer's MOST-RECENT activity so the newest transaction is always on top.
  const _txTime = (ms: number) =>
    ms ? new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : "—";
  const txRows = txCovers
    .map((cv) => {
      const rounds = cv.tabRounds || [];
      const redeemed = cv.coverUsed || 0;
      const balance = cv.coverBalance || 0;
      const topUp = cv.topUpTotal || 0;
      // 🆕 2026-06-24 (Khushi) — the BILLED total + tax breakdown shown here must
      // be BYTE-IDENTICAL to the customer's wallet "BILL PREVIEW" (hodclub.in).
      // The customer computes ONE aggregate over ALL items via
      // hodComputeBreakdown(allItems, billDiscountPct, billScOn) and rounds the
      // grand total ONCE. The old code summed each round's individually-rounded
      // roundTotal, which drifted by ₹1 (e.g. bar ₹1249 vs customer ₹1250) and
      // showed GST as a per-round sum. Mirror the customer EXACTLY:
      // computeHodBreakdownAdjusted is the POS twin of the customer's
      // hodComputeBreakdown (identical at disc=0 & SC-on, same alcohol-GST rules,
      // same single whole-rupee round). Fail-open to 0% discount / SC-on.
      // 🔁 2026-06-24 (Khushi) — REVERTED the self-order bill-gating. BILLED must
      // count EVERY ordered round, including 'preparing' ones. On a bar cover a
      // round stays 'preparing' from order until the bartender taps PRINT KOT+BILL,
      // so excluding preparing showed ₹0 billed for a guest who had ordered ₹1332 of
      // drinks (e.g. SANTHOSH S) — a money-leakage risk. Bill = all ordered items.
      const _allItems = rounds
        .flatMap((rd) => rd.items || []);
      const _discPct = Number((cv as unknown as { billDiscountPct?: number }).billDiscountPct || 0);
      const _scOn = (cv as unknown as { billScOn?: boolean }).billScOn !== false;
      const _bd = computeHodBreakdownAdjusted(_allItems, _discPct, _scOn);
      const subtotal = _bd.subtotal;
      const serviceCharge = _bd.serviceCharge;
      const tax = _bd.gst;
      const discount = _bd.discount;
      const billed = _bd.grandTotal;
      // 🆕 2026-06-24 (Khushi) — when the wallet is fully drained (balance ₹0) the
      // tab is SETTLED, so "Amount redeemed" must equal "Amount billed". The raw
      // coverUsed tally under-counts vs the freshly-recomputed bill (per-round
      // redemptions recorded on a different SC/GST/rounding basis), which looked
      // like missing money (e.g. billed ₹1958 vs redeemed ₹1685 on a ₹0 balance).
      // Safe because in the bartender recharge-to-cover flow a ₹0 balance always
      // means paid-in-full. A non-zero balance keeps the real coverUsed figure.
      const redeemedShown = (Math.round(balance) === 0 && billed > 0) ? billed : redeemed;
      let ms = 0;
      const bump = (iso?: string) => { if (iso) { const t = new Date(iso).getTime(); if (!isNaN(t) && t > ms) ms = t; } };
      bump(cv.activatedAt); bump(cv.lastActivatedAt); bump(cv.actualArrivalTime); bump(cv.lastWalletBillPrintedAt);
      rounds.forEach((r) => bump(r.placedAt));
      (cv.transactions || []).forEach((t) => bump(t.timestamp));
      (cv.walletBillPrintLog || []).forEach((b) => bump(b.at));
      return { cv, rounds, billed, redeemed, redeemedShown, balance, topUp, ms, subtotal, serviceCharge, tax, discount };
    })
    // 🆕 2026-06-12 v3.260 (Khushi) — TABLE bookings are EXCLUDED. This panel is
    // for bar-served wallets only: bar covers, guestlist and entry covers. Table
    // bookings are settled by the captain (Captain Mode / LIVE REPORTS), so they
    // must NOT appear here. `isTableBooking` flags any HODTAB / TBL- / AGG- /
    // walk-in-table cover, including a table guest who tapped "I'M AT THE BAR".
    .filter((r) => !r.cv.isTableBooking)
    .filter((r) => r.billed > 0 || r.redeemed > 0 || r.topUp > 0 || r.rounds.length > 0 || (r.cv.transactions || []).length > 0)
    .sort((a, b) => b.ms - a.ms);
  const txShown = txFull ? txRows : txRows.slice(0, 10);
  const downloadTxCsv = () => {
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const night = getOperationalNightStr();
    const L: string[] = [];
    L.push(`HOD Bar Transactions,${esc(night)}`);
    L.push("");
    L.push(["Date & Time", "Customer", "Phone", "Ref", "Subtotal Rs", "Discount Rs", "Service Charge Rs", "GST Tax Rs", "Amount Billed Rs", "Amount Redeemed Rs", "Available Balance Rs", "Items Ordered"].join(","));
    for (const r of txRows) {
      const items = r.rounds.flatMap((rd) => (rd.items || []).map((it) => `${it.qty}x ${it.n}`)).join("; ");
      L.push([_txTime(r.ms), r.cv.name || "", r.cv.phone || "", r.cv.ref || "", Math.round(r.subtotal), Math.round(r.discount), Math.round(r.serviceCharge), Math.round(r.tax), Math.round(r.billed), Math.round(r.redeemedShown), Math.round(r.balance), items].map(esc).join(","));
    }
    const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `HOD_BarTransactions_${night}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ minHeight: "100vh", background: "#fff", color: "#000", fontFamily: "'Space Grotesk', sans-serif" }}>
      {toast && (
        <div style={{ position: "fixed", top: 16, left: "50%", transform: "translateX(-50%)", background: "#fff", border: "2px solid #000", borderRadius: 12, padding: "10px 20px", fontSize: 13, fontWeight: 700, color: "#000", zIndex: 99999, fontFamily: "'Space Grotesk', sans-serif" }}>{toast}</div>
      )}

      {/* 🔄 2026-05-25 (Khushi) — WaiterCallBanner removed; bar only sees food-ready KDS popups. */}

      <div style={{ background: "#fff", borderBottom: "2px solid #000", padding: "14px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <Link href="/"
            style={{ padding: "8px 12px", borderRadius: 10, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 900, cursor: "pointer", textDecoration: "none", whiteSpace: "nowrap", letterSpacing: .3 }}>
            ← POS
          </Link>
          <div style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: 16, fontWeight: 900, color: "#000", letterSpacing: 0.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>🍸 BAR/CASHIER</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {/* 🍽 2026-05-25 v2 (Khushi) — always-visible food-ready badge.
              Pulses green when ANY bar wallet has food ready. Tap → popover
              with one-tap ✓ PICKED UP per row. Closes the bar-side gap
              where the in-wallet strip is invisible until bartender opens
              that specific wallet. */}
          {readyKDSBar.length > 0 && (
            <button
              onClick={() => setReadyPopoverOpen(true)}
              className="pulse-green"
              title="Food ready from kitchen — tap to view + clear"
              style={{
                padding: "6px 10px", borderRadius: 8,
                background: "#23A094", border: "2px solid #000",
                color: "#fff", fontSize: 11, fontWeight: 900, cursor: "pointer",
                letterSpacing: 0.4, whiteSpace: "nowrap",
              }}>
              🍽 {readyKDSBar.length} READY
            </button>
          )}
          <span style={{ fontSize: 11, color: "#6B6B6B" }}>👤 {staffName}</span>
          {/* 🆕 2026-07-12 (Khushi) — LIVE REPORTS mirrored back into Bar Mode,
              Manager-PIN gated. Same component as Boss Mode → Sales → 🍸 Bar
              Reports (read-only, ZERO effect on wallet/settle flows). */}
          <button
            onClick={async () => {
              const pin = await centeredPinPrompt("🔒 Manager PIN required\n\nOpen LIVE REPORTS (Bar Reports).", true);
              if (!pin) return;
              if (!(await checkManagerPin(pin))) {
                await centeredAlert("❌ Wrong Manager PIN", "The PIN you entered is incorrect. Ask the manager to enter the correct PIN.", "error", true);
                return;
              }
              setBarReportsOpen(true);
            }}
            style={{ padding: "6px 10px", borderRadius: 8, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 11, fontWeight: 900, cursor: "pointer", whiteSpace: "nowrap" }}>
            📊 LIVE REPORTS
          </button>
          {/* 🆕 2026-07-06 (Khushi) — switch to CAPTAIN without re-login. Shown to
              any bartender (CaptainMode now admits the bartender role). Navigation
              is SYNC inside the handler — a useEffect-based nav would never fire
              because the route swap unmounts this component (see memory
              auth-flow-route-guard-race). setActiveMode persists, so the Captain
              page's role+mode gate passes on arrival. */}
          <button onClick={() => { try { barSetActiveMode("captain"); } catch {} setBarLocation("/captain"); }}
            style={{ padding: "6px 10px", borderRadius: 8, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 11, fontWeight: 900, cursor: "pointer" }}>
            👨‍✈️ CAPTAIN
          </button>
          <button onClick={onLogout}
            style={{ padding: "6px 10px", borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 11, fontWeight: 800, cursor: "pointer" }}>
            Logout
          </button>
        </div>
      </div>

      {/* 🆕 2026-07-23 (owner: "GST must be 100% even if network is down") —
          RED banner while ANY bill record is unsynced. Tapping it forces an
          immediate retry. Auto-clears the moment every record is confirmed
          in Firestore — a failed bill write can never be invisible again. */}
      {unsyncedBills > 0 && (
        <div
          onClick={() => { void flushBillJournal(); }}
          style={{
            background: "#D32F2F", color: "#fff", borderBottom: "3px solid #000",
            padding: "10px 16px", fontSize: 13, fontWeight: 900, cursor: "pointer",
            display: "flex", alignItems: "center", gap: 8,
          }}>
          ⚠️ {unsyncedBills} BILL RECORD{unsyncedBills > 1 ? "S" : ""} NOT SYNCED — retrying automatically. Keep this tablet ON &amp; online. Tap to retry now.
        </div>
      )}

      {/* 🆕 2026-07-12 (Khushi) — Manager-PIN-gated LIVE REPORTS (Bar Reports),
          same modal Boss Mode → Sales renders embedded. Self-subscribing. */}
      {barReportsOpen && <BarReportsModal onClose={() => setBarReportsOpen(false)} />}

      {/* 🆕 2026-06-24 (Khushi) — PRINT FLOOR selector. Cashiers share tablets
          & move between floors. Pick the bar you're at BEFORE printing so KOTs
          + bills go to that floor's printer. Persists in localStorage (zero
          reads); every bar print path reads getTabletFloor() live, so flipping
          here instantly re-routes the next chit. */}
      <div style={{
        background: "#FBF3D6", borderBottom: "2px solid #000",
        padding: "10px 16px", display: "flex", alignItems: "center",
        gap: 10, flexWrap: "wrap",
      }}>
        <div style={{ fontSize: 12, fontWeight: 900, color: "#000", letterSpacing: 0.4, whiteSpace: "nowrap" }}>
          🖨 PRINT KOTs &amp; BILLS TO:
        </div>
        <div style={{ display: "flex", gap: 8, flex: 1, minWidth: 200, flexWrap: "wrap" }}>
          {([
            { key: "ground", label: "🍸 GROUND FLOOR BAR" },
            { key: "first", label: "🍸 FIRST FLOOR BAR" },
            { key: "rooftop", label: "🌳 ROOFTOP BAR" },
          ] as { key: TabletFloor; label: string }[]).map((b) => {
            const on = printFloor === b.key;
            return (
              <button key={b.key}
                onClick={() => setBarPrintFloor(b.key)}
                style={{
                  flex: "1 1 140px", padding: "9px 8px", borderRadius: 10,
                  background: on ? "#FF90E8" : "#fff",
                  border: "2px solid #000",
                  color: "#000", fontSize: 12, fontWeight: 900, letterSpacing: 0.3,
                  cursor: "pointer", whiteSpace: "nowrap",
                  boxShadow: on ? "2px 2px 0 #000" : "none",
                }}>
                {on ? "✓ " : ""}{b.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 🍽 2026-05-25 v2 (Khushi) — FOOD READY popover. Lists every bar-side
          KDS item with status="ready" across all open bar wallets. Each row
          shows customer name + dish + qty + ✓ PICKED UP. Tap clears just
          that item (or all items for that cover). Audit trail kept (KDS
          doc flips ready → picked_up). 🛟 FALLBACK: write errors are
          swallowed by markKDSPickedUp (already try/catch); popover refreshes
          live so a failed write reappears next snapshot. */}
      {readyPopoverOpen && (
        <div
          onClick={() => setReadyPopoverOpen(false)}
          style={{
            position: "fixed", inset: 0, background: "rgba(0,0,0,.7)",
            zIndex: 100000, display: "flex", alignItems: "flex-start",
            justifyContent: "center", padding: "60px 16px 16px",
          }}>
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%", maxWidth: 520, maxHeight: "80vh", overflow: "auto",
              background: "#fff", border: "2px solid #000",
              borderRadius: 16, padding: 16, fontFamily: "'Space Grotesk', sans-serif",
              boxShadow: "none",
            }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <div style={{ fontSize: 16, fontWeight: 900, color: "#23A094", letterSpacing: 0.5 }}>
                🍽 FOOD READY · {readyKDSBar.length} ITEM{readyKDSBar.length > 1 ? "S" : ""}
              </div>
              <button
                onClick={() => setReadyPopoverOpen(false)}
                style={{ width: 32, height: 32, borderRadius: 8, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 18, cursor: "pointer" }}>×</button>
            </div>
            {readyKDSBar.length === 0 ? (
              <div style={{ padding: 24, textAlign: "center", color: "#6B6B6B", fontSize: 13 }}>
                Nothing ready right now.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {readyKDSBar.map((it) => (
                  <div key={it.id}
                    style={{
                      display: "flex", justifyContent: "space-between", alignItems: "center",
                      gap: 10, padding: "10px 12px", borderRadius: 10,
                      background: "#23A094", border: "2px solid #000",
                    }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 900, color: "#000", marginBottom: 2 }}>
                        {it.itemName} ×{it.qty}
                      </div>
                      <div style={{ fontSize: 11, color: "#6B6B6B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {it.customerName || "—"}
                        {it.tableLabel ? ` · ${it.tableLabel}` : ""}
                        {it.staff ? ` · fired by ${it.staff}` : ""}
                      </div>
                    </div>
                    <button
                      onClick={async () => {
                        if (it.id) {
                          try { await markKDSPickedUp(it.id, staffName); }
                          catch { showToast("Could not clear — try again"); }
                        }
                      }}
                      style={{
                        background: "#23A094", color: "#000", border: "none",
                        padding: "8px 12px", borderRadius: 8, fontSize: 11, fontWeight: 900,
                        letterSpacing: 0.4, cursor: "pointer", whiteSpace: "nowrap",
                      }}>
                      ✓ PICKED UP
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div style={{ marginTop: 12, padding: 10, background: "#F4F4F0", borderRadius: 8, fontSize: 11, color: "#6B6B6B", lineHeight: 1.5 }}>
              🛟 Tip: each tap clears ONE item. If a customer ordered 2 dishes, you'll see 2 rows — pick them up one at a time as they leave the kitchen.
            </div>
          </div>
        </div>
      )}

      <div style={{ padding: 16 }}>
        <button onClick={() => setScanning(true)}
          style={{ width: "100%", padding: 20, borderRadius: 16, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 18, fontWeight: 900, cursor: "pointer", marginBottom: 12 }}>
          📷 Scan Customer QR
        </button>

        {/* 🚶 2026-05-25 (Khushi GO-LIVE) — NEW WALK-IN.
            Customer with no phone / no QR / no booking. One tap → mints a
            zero-balance cover (WALKIN-N, sequence per operational night) and
            opens the menu/order screen. Bartender recharges with cash/UPI/card
            before activating KOT (same flow as a regular wallet). */}
        <button
          onClick={async () => {
            if (walkinBusy) return;
            setWalkinBusy(true);
            try {
              const cv = await createBarWalkinCover(staffName);
              showToast(`✅ ${cv.name} created — add items, then RECHARGE`);
              setScanNonce((n) => n + 1);
              setActiveCover(cv);
            } catch (e) {
              showToast(`❌ Walk-in failed: ${(e as Error).message || "try again"}`);
            } finally {
              setWalkinBusy(false);
            }
          }}
          disabled={walkinBusy}
          style={{ width: "100%", padding: 18, borderRadius: 16, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 17, fontWeight: 900, cursor: walkinBusy ? "wait" : "pointer", marginBottom: 16, opacity: walkinBusy ? 0.6 : 1 }}>
          {walkinBusy ? "Creating…" : "🚶 + NEW WALK-IN (no phone / no QR)"}
        </button>

        {/* 🆕 2026-05-26 (Khushi big-night batch) — NC + BILL DUE row.
            NC = "No Charge" with auto-cap: first food + first drink lines
            go free, anything beyond is logged as BILL DUE and WhatsApp'd
            to the guest. BILL DUE tab shows tonight's open ledger.
            Manager PIN gates "Mark Cleared" on each row. */}
        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <button onClick={() => setNcOpen(true)}
            style={{ flex: 1, padding: 14, borderRadius: 12, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900, letterSpacing: 0.5, cursor: "pointer" }}>
            🎁 NC — DJ / OWNER / PROMOTER
          </button>
          <button onClick={() => setBillDueOpen(true)}
            style={{ flex: 1, padding: 14, borderRadius: 12,
              background: openBillDueCount > 0 ? "#F59E0B" : "#F4F4F0",
              border: "2px solid #000",
              // 🆕 v3.187 (Khushi) — BILL DUE label was light-yellow on amber (unreadable) → BLACK
              color: "#000",
              fontSize: 14, fontWeight: 900, letterSpacing: 0.5, cursor: "pointer" }}>
            💸 BILL DUE ({openBillDueCount})
          </button>
        </div>

        {/* 🆕 2026-06-05 v3.225 (Khushi) — LIVE REPORTS button MOVED to the top
            header (next to Logout), exactly like Door Mode. The big blue button
            that used to sit here is removed. */}

        {/* 🆕 2026-07-06 (Khushi PARK & NEXT v2) — LIVE parked-wallet cards,
            visible on EVERY bar tablet (fed by the shared barParked listener).
            Tap a card → wallet reopens with the parked order surfaced as the
            pre-order (PRINT KOT+BILL merges + bills it). ✕ hides the card on
            THIS tablet only — the parked round stays saved on the wallet. */}
        {parkedCards.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 900, color: "#B45309", letterSpacing: 0.6, marginBottom: 6 }}>📥 PARKED ORDERS ({parkedCards.length}) — TAP WHEN PAYMENT LANDS</div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {parkedCards.map((cv) => (
                <ParkedCard key={cv.id} cover={cv}
                  onOpen={(cvv) => { setScanNonce((n) => n + 1); setActiveCover(cvv); }}
                  onDismiss={dismissParkedCard} />
              ))}
            </div>
          </div>
        )}

        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <input value={searchQ} onChange={(e) => setSearchQ(e.target.value)} placeholder="Search by name or phone"
            onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            style={{ flex: 1, padding: "12px 14px", borderRadius: 10, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 14, outline: "none" }} />
          <button onClick={handleSearch} disabled={searching}
            style={{ padding: "12px 18px", borderRadius: 10, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 13, fontWeight: 800, cursor: "pointer" }}>
            {searching ? "..." : "Search"}
          </button>
        </div>

        {/* 🛠 2026-07-06 (Khushi) — FIX PAYMENT MODE: relabel a settled payment's
            cash/UPI/card when staff picked the wrong tender. Manager OTP/PIN
            gated inside the modal; amount never changes. Zero reads until tapped. */}
        <button onClick={() => setFixPayOpen(true)}
          style={{ width: "100%", padding: "10px 14px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 900, letterSpacing: 0.3, cursor: "pointer", marginBottom: 16 }}>
          🛠 FIX PAYMENT MODE <span style={{ fontWeight: 700, color: "#6B6B6B" }}>— wrong cash/UPI/card on a settled payment</span>
        </button>
        {fixPayOpen && <FixPaymentModal staffName={staffName} onClose={() => setFixPayOpen(false)} />}

        {/* 🆕 2026-06-12 v3.259 (Khushi) — RECENT TRANSACTIONS panel. Sits in the
            white area below the search box. Collapsed by default (zero read cost);
            tap the header to load tonight's most-recent 10 wallet transactions.
            "View full transactions" shows the whole night; the ⬇ button exports
            CSV. Each row taps open into a bill-style breakdown. Auto-clears at the
            7 AM operational-night rollover. */}
        {/* 🆕 2026-06-24 (Khushi) — flex-column wrapper so SEARCH RESULTS (order 1)
            render ABOVE the RECENT TRANSACTIONS panel (order 2). */}
        <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ order: 2, marginBottom: 16, border: "2px solid #000", borderRadius: 12, overflow: "hidden" }}>
          <button onClick={() => setTxOpen((v) => !v)}
            style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 16px", background: txOpen ? "#000" : "#F4F4F0", border: "none", cursor: "pointer" }}>
            <span style={{ fontSize: 14, fontWeight: 900, letterSpacing: 0.4, color: txOpen ? "#fff" : "#000" }}>
              🧾 RECENT TRANSACTIONS
            </span>
            <span style={{ fontSize: 13, fontWeight: 800, color: txOpen ? "#FF90E8" : "#6B6B6B" }}>
              {txOpen ? "▲ HIDE" : "▼ TAP TO VIEW"}
            </span>
          </button>

          {txOpen && (
            <div style={{ padding: 12, background: "#fff" }}>
              {txRows.length === 0 ? (
                <div style={{ padding: "18px 8px", textAlign: "center", fontSize: 13, color: "#6B6B6B", fontWeight: 700 }}>
                  No transactions yet tonight.
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 800, color: "#6B6B6B" }}>
                      {txFull ? `All ${txRows.length} tonight` : `Showing latest ${Math.min(10, txRows.length)} of ${txRows.length}`}
                    </div>
                    <button onClick={downloadTxCsv}
                      style={{ padding: "7px 12px", borderRadius: 8, background: "#23A094", border: "2px solid #000", color: "#fff", fontSize: 12, fontWeight: 900, cursor: "pointer", whiteSpace: "nowrap" }}>
                      ⬇ Download
                    </button>
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 900, color: "#000", background: "#EAF7F5", border: "1.5px solid #000", borderRadius: 8, padding: "9px 11px", marginBottom: 10, lineHeight: 1.5 }}>
                    🔒 VIEW ONLY — the real numbers can't be changed here.
                  </div>

                  {txShown.map((r, idx) => {
                    const open = !!txExpanded[r.cv.id];
                    const items = r.rounds.flatMap((rd) => rd.items || []);
                    // 🆕 2026-06-24 (Khushi) — soft pastel tint per card so two
                    // adjacent bills are easy to tell apart (header + body share
                    // one colour family; accent stripe on the left edge).
                    const TX_TINTS = [
                      { head: "#FFE7F3", body: "#FFF4FA", edge: "#FF90E8" }, // pink
                      { head: "#E2F6EF", body: "#F1FBF7", edge: "#23A094" }, // mint
                      { head: "#EBE8FE", body: "#F6F4FF", edge: "#7C6CF0" }, // lavender
                      { head: "#FFF1D2", body: "#FFFaEC", edge: "#F0B429" }, // butter
                      { head: "#E4EFFF", body: "#F2F8FF", edge: "#4A90E2" }, // sky
                      { head: "#FFEAdC", body: "#FFF6EF", edge: "#F2784B" }, // peach
                    ];
                    const tint = TX_TINTS[idx % TX_TINTS.length];
                    return (
                      <div key={r.cv.id} style={{ border: "1.5px solid #000", borderLeft: `6px solid ${tint.edge}`, borderRadius: 10, marginBottom: 8, overflow: "hidden" }}>
                        <button onClick={() => setTxExpanded((m) => ({ ...m, [r.cv.id]: !m[r.cv.id] }))}
                          style={{ width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, padding: "12px 14px", background: tint.head, border: "none", cursor: "pointer" }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 17, fontWeight: 900, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.cv.name || r.cv.ref}</div>
                            <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 700, marginTop: 3 }}>
                              {r.cv.phone || "—"} · {r.cv.ref}
                            </div>
                            <div style={{ fontSize: 13, color: "#6B6B6B", marginTop: 2 }}>{_txTime(r.ms)}</div>
                          </div>
                          <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                            <div style={{ fontSize: 11, fontWeight: 800, color: "#6B6B6B", letterSpacing: 0.3 }}>BILLED</div>
                            <div style={{ fontSize: 22, fontWeight: 900, color: "#000" }}>₹{Math.round(r.billed)}</div>
                            <div style={{ fontSize: 13, fontWeight: 800, color: "#23A094", marginTop: 2 }}>{open ? "▲" : "▼ details"}</div>
                          </div>
                        </button>

                        {open && (
                          <div style={{ padding: "12px 14px", background: tint.body, borderTop: "1.5px solid #000" }}>
                            <div style={{ fontSize: 13, fontWeight: 900, color: "#000", letterSpacing: 0.4, marginBottom: 6 }}>ITEMS ORDERED</div>
                            {items.length === 0 ? (
                              <div style={{ fontSize: 14, color: "#6B6B6B", fontWeight: 700 }}>No items — recharge / wallet activity only.</div>
                            ) : (
                              <div style={{ marginBottom: 4 }}>
                                {items.map((it, i) => (
                                  <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#000", fontWeight: 700, padding: "3px 0" }}>
                                    <span>{it.qty}× {it.n}</span>
                                    <span>₹{Math.round((it.p || 0) * (it.qty || 0))}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                            <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed #000" }}>
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#3A3A3A", fontWeight: 700, padding: "3px 0" }}>
                                <span>Subtotal</span><span>₹{Math.round(r.subtotal)}</span>
                              </div>
                              {r.discount > 0 && (
                                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#C0392B", fontWeight: 700, padding: "3px 0" }}>
                                  <span>Discount</span><span>−₹{Math.round(r.discount)}</span>
                                </div>
                              )}
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#3A3A3A", fontWeight: 700, padding: "3px 0" }}>
                                <span>Service charge (10%)</span><span>₹{Math.round(r.serviceCharge)}</span>
                              </div>
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15, color: "#3A3A3A", fontWeight: 700, padding: "3px 0" }}>
                                <span>GST / tax (5%)</span><span>₹{Math.round(r.tax)}</span>
                              </div>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 19, fontWeight: 900, color: "#000", marginTop: 8, paddingTop: 8, borderTop: "1px solid #000" }}>
                              <span>Amount billed</span><span>₹{Math.round(r.billed)}</span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 19, fontWeight: 900, color: "#000", marginTop: 6 }}>
                              <span>Amount redeemed</span><span>₹{Math.round(r.redeemedShown)}</span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 16, fontWeight: 900, color: "#23A094", marginTop: 4 }}>
                              <span>Available balance</span><span>₹{Math.round(r.balance)}</span>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {txRows.length > 10 && (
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

        {/* 🆕 2026-05-25 (Khushi STRATEGY C) — INCOMING CUSTOMER ORDERS tile.
            Always-on backstop. Surfaces every cover whose customer has just
            placed an order from hodclub.in (bar OR table choice). Bartender
            taps to open the wallet and ring/void as usual. Pulsing border
            so it can't be missed even if bartender is mid-search. */}
        {false && incoming.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 12, fontWeight: 900, color: "#A855F7", marginBottom: 10, letterSpacing: ".6px", textTransform: "uppercase" }}>
              📥 INCOMING CUSTOMER ORDERS · {incoming.length}
            </div>
            {incoming.map((cv) => {
              const preparingRound: any = (cv.tabRounds || []).find((rd: any) => rd && rd.status === 'preparing' && typeof rd.source === 'string' && rd.source.indexOf('customer_self_order') === 0);
              const isBar = preparingRound?.source === 'customer_self_order_bar';
              const items: HodOrderItem[] = (preparingRound?.items as HodOrderItem[]) || [];
              const total = preparingRound?.roundTotal || 0;
              const placedAtMs = preparingRound?.placedAt ? new Date(preparingRound.placedAt).getTime() : 0;
              const ageSec = placedAtMs ? Math.max(0, Math.floor((Date.now() - placedAtMs) / 1000)) : 0;
              const ageLabel = ageSec < 60 ? `${ageSec}s ago` : `${Math.floor(ageSec/60)}m ${ageSec%60}s ago`;
              return (
                <button key={cv.id} onClick={() => tryOpenCover(cv)}
                  className="pulse-green"
                  style={{ display: "block", width: "100%", textAlign: "left", padding: "14px 16px", borderRadius: 12,
                    background: "#fff",
                    border: "2px solid #000",
                    marginBottom: 8, cursor: "pointer",
                    boxShadow: "none"}}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <div style={{ fontSize: 15, fontWeight: 900, color: "#000" }}>{cv.name || cv.ref}</div>
                    <span style={{ fontSize: 10, fontWeight: 900, padding: "3px 8px", borderRadius: 6, background: "#A855F7", color: "#fff", whiteSpace: "nowrap", letterSpacing: ".4px" }}>
                      {isBar ? "🍸 AT BAR" : "🍽 AT TABLE"}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 12, fontSize: 11, color: "#6B6B6B", marginBottom: 6 }}>
                    <span>{cv.ref}</span>
                    <span>{cv.phone}</span>
                    <span style={{ color: "#FF5733", fontWeight: 800 }}>⏱ {ageLabel}</span>
                  </div>
                  <div style={{ fontSize: 12, color: "#6B6B6B", fontWeight: 700 }}>
                    {items.map((it, i) => <span key={i}>{i > 0 ? ", " : ""}{it.qty}× {it.n}</span>)}
                    <span style={{ color: "#000", fontWeight: 900, marginLeft: 8 }}>₹{total}</span>
                  </div>
                  <div style={{ fontSize: 10, fontWeight: 800, color: "#A855F7", marginTop: 6, letterSpacing: ".4px", textTransform: "uppercase" }}>
                    ▸ TAP TO OPEN WALLET & RING IN
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {results.length > 0 && (
          <div style={{ order: 1 }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: "#6B6B6B", marginBottom: 10 }}>{results.length} result(s)</div>
            {results.map((cv) => {
              // 🔴 2026-05-25 (Khushi GO-LIVE) — Visual differentiation:
              //   • TABLE + ACTIVATED COVER  → gold pill "🍽+🍸 TABLE WALLET", looks live (full opacity).
              //   • TABLE + no cover yet     → purple dashed disabled look + "TABLE → CAPTAIN" pill (unchanged).
              //   • Pure cover wallet        → normal look.
              const tableActivated = !!cv.isTableBooking && (cv.coverActivated || 0) > 0;
              const tableBlocked   = !!cv.isTableBooking && !tableActivated;
              const bg     = tableActivated ? "#FDF0C9"  : tableBlocked ? "#F3E8FF"        : "#fff";
              const border = tableActivated ? "2px solid #000" : tableBlocked ? "2px dashed #A855F7" : "2px solid #000";
              const opacity = tableBlocked ? 0.7 : 1;
              // 🆕 v3.183 (T006) — flag covers whose customer parked an order from
              // hodclub.in (self-order at bar OR "recharge at bar") so the bartender
              // sees it BEFORE opening. Surfaces the preparing round (any customer
              // source: customer_self_order_* or recharge_at_bar). Fail-open: no
              // round → no badge, normal result row.
              const _parked: any = (cv.tabRounds || []).find((rd: any) => rd && rd.status === "preparing" && typeof rd.source === "string" && (rd.source.indexOf("customer_self_order") === 0 || rd.source === "recharge_at_bar" || rd.source === "bar_parked"));
              const parkedIsRecharge = _parked?.source === "recharge_at_bar";
              // 🆕 2026-07-06 (PARK & NEXT) — bartender-parked order badge.
              const parkedIsBarParked = _parked?.source === "bar_parked";
              // 🆕 v3.183 (T007) — show the wallet's activation time so the bartender
              // can tell a fresh activation from an old one. lastActivatedAt wins
              // (most recent round), else first activatedAt. Formatted IST.
              const _actIso = cv.lastActivatedAt || cv.activatedAt || "";
              let actTime = "";
              if (_actIso) { const d = new Date(_actIso); if (!isNaN(d.getTime())) actTime = d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }); }
              return (
              <button key={cv.id} onClick={() => tryOpenCover(cv)}
                style={{ display: "block", width: "100%", textAlign: "left", padding: "14px 16px", borderRadius: 12, background: bg, border, marginBottom: 8, cursor: "pointer", opacity }}>
                {/* 🆕 v3.187 (Khushi) — name LEFT, available balance RIGHT in BOLD */}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <div style={{ fontSize: 14, fontWeight: 800, color: "#000", flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{cv.name}</div>
                  <div style={{ fontSize: 18, fontWeight: 900, color: (cv.coverBalance || 0) > 0 ? "#23A094" : "#FF5733", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>₹{(cv.coverBalance || 0).toLocaleString("en-IN")}</div>
                </div>
                {(_parked || tableActivated || tableBlocked) && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                    {_parked && (
                      <span style={{ fontSize: 10, fontWeight: 900, padding: "3px 7px", borderRadius: 6, background: parkedIsRecharge ? "#00C864" : parkedIsBarParked ? "#F59E0B" : "#A855F7", color: parkedIsBarParked ? "#000" : "#fff", whiteSpace: "nowrap", letterSpacing: ".3px", animation: "hodPulseGold 1.2s infinite" }}>{parkedIsRecharge ? "💳 RECHARGE @ BAR" : parkedIsBarParked ? "📥 PARKED (BAR)" : "📥 PARKED ORDER"}</span>
                    )}
                    {tableActivated && (
                      <span style={{ fontSize: 10, fontWeight: 800, padding: "3px 7px", borderRadius: 6, background: "#FF90E8", color: "#000", whiteSpace: "nowrap" }}>🍽+🍸 TABLE WALLET</span>
                    )}
                    {tableBlocked && (
                      <span style={{ fontSize: 10, fontWeight: 800, padding: "3px 7px", borderRadius: 6, background: "#A855F7", color: "#fff", whiteSpace: "nowrap" }}>🪑 TABLE → CAPTAIN</span>
                    )}
                  </div>
                )}
                <div style={{ display: "flex", gap: 12, fontSize: 12, color: "#6B6B6B", marginTop: 4, flexWrap: "wrap" }}>
                  <span>{cv.ref}</span>
                  <span>{cv.phone}</span>
                  {actTime && <span style={{ color: "#6B6B6B", fontWeight: 700 }}>⚡ {actTime}</span>}
                </div>
              </button>
              );
            })}
          </div>
        )}
        </div>

        {/* guests without wallet hidden — bar mode only shows active wallets */}

        {results.length === 0 && guestHits.length === 0 && (
          <div style={{ textAlign: "center", padding: "60px 20px", color: "#6B6B6B" }}>
            <div style={{ fontSize: 48, marginBottom: 12 }}>📷</div>
            <div style={{ fontSize: 14 }}>Scan a customer QR code or search by name/phone to open their wallet</div>
          </div>
        )}
      </div>

      {scanning && <QrScanner onResult={handleQrResult} onClose={() => setScanning(false)} />}
      {previewCover && !activeCover && (
        <BarBookingPreviewModal
          cover={previewCover}
          onCancel={() => setPreviewCover(null)}
          onOpen={() => { setScanNonce((n) => n + 1); setActiveCover(previewCover); setPreviewCover(null); }}
        />
      )}
      {activeCover && <WalletOverlay key={activeCover.id} cover={activeCover} staffName={staffName} openNonce={scanNonce} onClose={() => { setActiveCover(null); setResults([]); }} onSwitchCover={(cv) => { setScanNonce((n) => n + 1); setActiveCover(cv); }} />}
      {ncOpen && <NcModal staffName={staffName} priorRows={billDueRows} onClose={() => setNcOpen(false)} />}

      {/* 🆕 v3.114 (Khushi LIVE): in-app modal for "no wallet found" QR scans.
          Was a tiny top-of-screen toast — bartender misread or missed it.
          Now: centered red-bordered card, clear instruction to activate in
          Door Mode, big dismiss button. Fail-open: scan again any time. */}
      {noWalletQr && (
        <div
          onClick={() => setNoWalletQr(null)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.78)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10003, padding: 24 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 380, width: "100%", background: "#fff", border: "2px solid #000", borderRadius: 18, padding: 28, textAlign: "center", boxShadow: "none"}}
          >
            <div style={{ fontSize: 48, marginBottom: 12 }}>⚠️</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: "#FF5733", marginBottom: 10, letterSpacing: 0.5 }}>
              NO WALLET FOUND
            </div>
            <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 6, fontFamily: "monospace", wordBreak: "break-all" }}>
              QR: {noWalletQr}
            </div>
            <div style={{ fontSize: 15, color: "#000", lineHeight: 1.5, marginBottom: 22, marginTop: 14 }}>
              This QR is <b>not activated yet</b>.<br />
              Please ask the guest to <b style={{ color: "#000" }}>activate at DOOR MODE</b> first, then scan again here.
            </div>
            <button
              onClick={() => setNoWalletQr(null)}
              style={{ width: "100%", padding: 14, borderRadius: 12, background: "#FF90E8", color: "#000", fontSize: 15, fontWeight: 900, letterSpacing: 1, border: "none", cursor: "pointer" }}
            >
              OK, GOT IT
            </button>
          </div>
        </div>
      )}
      {billDueOpen && <BillDueModal rows={billDueRows} staffName={staffName} onClose={() => setBillDueOpen(false)} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// 🆕 2026-06-05 v3.224 (Khushi) — BAR / CASHIER LIVE REPORTS.
// Whole operational-night dashboard SCOPED to bar/cashier activity ONLY
// (table covers go to Captain → excluded; NC tracked separately via the
// billDue ledger). Styled like Door Mode's Live Reports (white cards,
// 2px #000, Gumroad palette). Subscriptions run ONLY while the modal is
// open so Firestore reads cost nothing when it's closed.
//
// SCOPE      = coversForNight where !isTableBooking && tableId !== "NC".
// WALK-IN    = source / paymentId starts with "walkin_bar".
// SCANNED    = every other activated bar cover (online/door covers that
//              get redeemed at the bar).
// SALES/TOP  = each bar cover's tabRounds (activated|served), menu-price
//              line totals. "OTHERS" = smoke/hookah/tobacco, auto-detected
//              by item category/name keyword → reads ₹0 until such items
//              exist in the menu (none do today).
// DISCOUNT/SC/TAX = summed from walletBillPrintLog (persisted at print
//              time as of v3.224; pre-v3.224 bills count as 0).
// NC         = billDue ledger (comp given + amount still due).
// NET  = base item sales − discount (food + drink value BEFORE SC & tax).
// GROSS = printed-bill totals (which already include service charge + GST)
//         + NC comp. v3.225: switched off "base + SC + tax" so GROSS no
//         longer collapses onto NET when SC/tax weren't persisted on old bills.
// ─────────────────────────────────────────────────────────────────────
export function BarReportsModal({ onClose, embedded }: { onClose: () => void; embedded?: boolean }) {
  const MENU_ITEMS = useEffectiveMenu();
  const [nightDate, setNightDate] = useState<string>(() => getOperationalNightStr());
  const [covers, setCovers] = useState<HodCover[]>([]);
  const [bookings, setBookings] = useState<HodBooking[]>([]);
  const [ncRows, setNcRows] = useState<BillDueDoc[]>([]);
  const [loading, setLoading] = useState(true);

  // Covers for the picked night — subscribe ONLY while open.
  useEffect(() => {
    setLoading(true);
    let unsub: (() => void) | undefined;
    try {
      unsub = subscribeToCoversForNight(nightDate, (cs) => { setCovers(cs || []); setLoading(false); });
    } catch { setCovers([]); setLoading(false); } // 🛟 fail-open
    return () => { try { unsub && unsub(); } catch {} };
  }, [nightDate]);

  // 🆕 2026-06-30 (Khushi) — door PAID ENTRY money lives in `bookings` (NOT
  // covers/tables), so the bar report subscribes to tonight's bookings ONLY
  // while this modal is open (30s-poll shared listener → cheap, gated). Used
  // for the TOTAL EARNINGS "+ PAID ENTRY" line below. Fail-open to [].
  useEffect(() => {
    let unsub: (() => void) | undefined;
    try {
      unsub = subscribeToBookingsForNights([nightDate], (bs) => setBookings(bs || []));
    } catch { setBookings([]); }
    return () => { try { unsub && unsub(); } catch {} };
  }, [nightDate]);

  // NC ledger. subscribeBillDue is hard-scoped to TONIGHT, so:
  //  • current night  → LIVE subscribe (real-time NC during the shift)
  //  • back-dated view → one-shot fetchBillDueForNight(nightDate)
  // Either way we still client-filter by operationalNight below.
  useEffect(() => {
    const today = getOperationalNightStr();
    if (nightDate === today) {
      let unsub: (() => void) | undefined;
      try { unsub = subscribeBillDue(setNcRows); } catch { setNcRows([]); }
      return () => { try { unsub && unsub(); } catch {} };
    }
    let alive = true;
    fetchBillDueForNight(nightDate).then((rows) => { if (alive) setNcRows(rows); }).catch(() => { if (alive) setNcRows([]); });
    return () => { alive = false; };
  }, [nightDate]);

  const fmtRs = (n: number) => "₹" + Math.round(n || 0).toLocaleString("en-IN");

  // ── SCOPE: bar/cashier covers only ────────────────────────────────
  const bar = covers.filter((c) => !c.isTableBooking && (c.tableId || "").toUpperCase() !== "NC");
  const isWalkin = (c: HodCover) =>
    String((c as any).source || "").toLowerCase().startsWith("walkin_bar") ||
    String((c as any).paymentId || "").toLowerCase().startsWith("walkin_bar");
  // 🆕 2026-08-04 — WALK-IN money is DIRECT money, not wallet money. A bar
  // walk-in collects the whole bill via recordPendingDirectPayment →
  // activateCoverOrder, which NEVER bumps coverActivated (stays 0). The old
  // `coverActivated > 0` filter therefore dropped every walk-in → the WALK-INS
  // tile showed 0 even though the bartender collected real cash. Count a cover
  // as "money" when it has wallet money OR direct money:
  //   directApplied  = directPaidTotal (direct ₹ already consumed by bills)
  //   directPending  = pendingDirect.amount (collected, next KOT will consume)
  const directApplied = (c: HodCover) => Math.max(0, Number((c as any).directPaidTotal) || 0);
  const directPending = (c: HodCover) => Math.max(0, Number((c as any).pendingDirect?.amount) || 0);
  const directMoney = (c: HodCover) => directApplied(c) + directPending(c);
  const activated = bar.filter((c) => (c.coverActivated || 0) > 0 || directMoney(c) > 0);
  const walkins = activated.filter(isWalkin);
  const scanned = activated.filter((c) => !isWalkin(c));
  // Collected = wallet loads + recharges + ALL direct money taken at the bar.
  // Redeemed = wallet spent + direct money already applied to bills (pending
  // direct is collected-but-not-yet-redeemed, mirroring an unspent balance).
  const sumCollected = (l: HodCover[]) => l.reduce((s, c) => s + (c.coverActivated || 0) + directMoney(c), 0);
  const sumRedeemed = (l: HodCover[]) =>
    l.reduce((s, c) => s + Math.max(0, (c.coverActivated || 0) - (c.coverBalance || 0)) + directApplied(c), 0);

  // 🆕 2026-06-24 (Khushi) — HIDDEN FOR NOW ("work on these values tomorrow").
  // Flip to true to restore the two Door-mirrored hero boxes below. Logic +
  // CSV rows stay intact; only the on-screen render is gated.
  const SHOW_BAR_AMOUNT_BOXES = false;
  // 🆕 2026-06-25 (Khushi) — RESTORED as "TOTAL EARNINGS" = NET SALES + leftover
  // wallet (her ask: unspent recharge is non-refundable so it's ours after the
  // event). Kept as a SEPARATE line (not folded into NET SALES — that would make
  // NET look bigger than GROSS). By design EXCLUDES service charge & GST (SC has
  // its own tile; GST is remitted) — flip to a "+ service charge" basis only if
  // Khushi later asks. The earlier audit caveat (NET depends on discounts being
  // recorded correctly) still applies — the breakdown shows NET so it's checkable.
  const SHOW_BAR_PROFIT_TILE = true;

  // 🆕 2026-06-24 (Khushi) — mirror Door Mode's TOTAL AMOUNT COLLECTED /
  // TOTAL AMOUNT REDEEMED hero boxes into the bar report. SAME field math as
  // DoorMode: coverActivated = total loaded onto the wallet; topUpTotal =
  // customer recharges; initial collected = activated − recharges; redeemed =
  // activated − balance; not redeemed = balance still sitting on the wallet.
  // Scoped to ACTIVATED bar covers (wallets scanned + walk-ins).
  const barRecharges = activated.reduce((s, c) => s + (Number((c as any).topUpTotal) || 0), 0);
  const barInitialCollected = activated.reduce(
    (s, c) => s + Math.max(0, (c.coverActivated || 0) - (Number((c as any).topUpTotal) || 0)), 0);
  // 🆕 2026-08-04 — fold DIRECT (walk-in) money into the hero tiles so
  // collected = redeemed + not-redeemed still holds:
  //   collected   += directPaidTotal + pendingDirect
  //   redeemed    += directPaidTotal (already applied to bills)
  //   notRedeemed += pendingDirect   (collected, not yet applied)
  const barDirectApplied = activated.reduce((s, c) => s + directApplied(c), 0);
  const barDirectPending = activated.reduce((s, c) => s + directPending(c), 0);
  const barTotalCollected = barInitialCollected + barRecharges + barDirectApplied + barDirectPending;
  const barRedeemed = sumRedeemed(activated);
  const barNotRedeemed = activated.reduce((s, c) => s + Math.max(0, c.coverBalance || 0), 0) + barDirectPending;

  // 🆕 2026-06-30 (Khushi) — split recharges into ONLINE customer self-top-ups
  // (the customer recharges their own wallet from the website/QR → the webhook
  // writes a transaction with type 'online_topup' AND bumps topUpTotal) vs
  // STAFF-entered recharges at the bar. barRecharges (topUpTotal) ALREADY
  // includes both, so staff = total − customer-self. Fail-open: a cover with no
  // transactions[] array contributes 0 customer-self.
  const barCustomerRecharges = activated.reduce((s, c) => {
    const txns = (((c as any).transactions || []) as Array<{ type?: string; amount?: number }>);
    return s + txns.reduce((t, tx) => t + (tx.type === "online_topup" ? (Number(tx.amount) || 0) : 0), 0);
  }, 0);
  const barStaffRecharges = Math.max(0, barRecharges - barCustomerRecharges);

  // ── SALES + TOP ITEMS from tabRounds ──────────────────────────────
  // 🆕 2026-06-05 v3.225 (Khushi) — FOOD/DRINK CLASSIFICATION FIX.
  // The old code keyed only on `it.t` and DEFAULTED a missing tag to "drink"
  // → any food item stored WITHOUT a t flag (e.g. SOUP) landed in TOP-5 DRINKS.
  // Fix: build a food-name Set straight from the canonical menu (group==="food")
  // and treat an item as food when it.t==="food" OR its name is a known food
  // OR its cat begins with "food". This puts soup & all real food in TOP-5 FOOD.
  const SMOKE_RE = /\b(?:smokes?|hookahs?|hooka|tobacco|sheesha|shisha|cigars?|cigarettes?|paan|vapes?)\b/i;
  const normName = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const FOOD_NAMES = new Set(
    (MENU_ITEMS as any[]).filter((m) => m.group === "food").map((m) => normName(String(m.name || "")))
  );
  // 🆕 2026-06-25 (Khushi) — NC tabs (billDue ledger) for this night. Hoisted
  // here so NC food/drink items fold into the SAME sales/top-5 loop as bar tabs.
  const nc = ncRows.filter((r) => r.operationalNight === nightDate);
  let drinkSales = 0, foodSales = 0, otherSales = 0;
  const drinkQty: Record<string, number> = {};
  const foodQty: Record<string, number> = {};
  for (const c of bar) {
    for (const r of (c.tabRounds || [])) {
      if (!r || (r.status !== "activated" && r.status !== "served")) continue;
      for (const it of (r.items || [])) {
        const line = (it.p || 0) * (it.qty || 0);
        const name = it.n || "—";
        const cat = String((it as any).cat || "");
        const isSmoke = SMOKE_RE.test(cat) || SMOKE_RE.test(name);
        const isFood = it.t === "food" || FOOD_NAMES.has(normName(name)) || /^food/i.test(cat);
        if (isSmoke) {
          otherSales += line;
        } else if (isFood) {
          foodSales += line;
          foodQty[name] = (foodQty[name] || 0) + (it.qty || 0);
        } else {
          drinkSales += line;
          drinkQty[name] = (drinkQty[name] || 0) + (it.qty || 0);
        }
      }
    }
  }
  // 🆕 2026-06-28 (Khushi / accountant rule) — NC tabs: the FIRST ₹1000 of item
  // value is COMP (no SC/tax, "given away"). Everything ABOVE ₹1000 is billed
  // like a NORMAL bar bill (SC + GST on the overage) and MERGES into the bar's
  // main NET / GROSS / SC / TAX / BILLS. Only the ₹1000 comp stays separate in
  // the NC GIVEN AWAY block below. We fold each NC row's CHARGEABLE item value
  // into the SAME drink/food/other buckets — proportional to the comp split —
  // so NET = liquor + food + others − discount stays exact. computeNcBill is the
  // single source of truth (recompute from items → self-heals legacy rows).
  let ncChargeNet = 0, ncChargeSC = 0, ncChargeTax = 0, ncChargeGross = 0, ncChargeBillCount = 0;
  for (const r of nc) {
    const items = r.items || [];
    const rb = computeNcBill(items, 1000);
    ncChargeSC += rb.serviceCharge;
    ncChargeTax += rb.gst;
    ncChargeGross += rb.amountDue;                          // base + SC + tax on the >₹1000 part
    ncChargeNet += Math.max(0, rb.amountDue - rb.serviceCharge - rb.gst);
    if (rb.amountDue > 0) ncChargeBillCount++;
    const fracR = rb.subtotal > 0 ? Math.min(1, Math.max(0, (rb.subtotal - rb.compApplied) / rb.subtotal)) : 0;
    if (fracR <= 0) continue;
    for (const it of items) {
      const chargeLine = (it.p || 0) * (it.qty || 0) * fracR;  // chargeable (>₹1000) slice of this item
      if (chargeLine <= 0) continue;
      const name = it.n || "—";
      const isSmoke = SMOKE_RE.test(name);
      const isFood = (it as any).t === "food" || FOOD_NAMES.has(normName(name));
      if (isSmoke) otherSales += chargeLine;
      else if (isFood) foodSales += chargeLine;
      else drinkSales += chargeLine;
    }
  }
  const top5 = (m: Record<string, number>): [string, number][] =>
    Object.entries(m).filter(([, q]) => q > 0).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topDrinks = top5(drinkQty);
  const topFood = top5(foodQty);
  const baseSales = drinkSales + foodSales + otherSales;

  // ── BILLS + DISCOUNT / SC / TAX from walletBillPrintLog ────────────
  // 🆕 2026-07-16 (owner: CASH & CARRY v2) — roundBill entries are TRUE
  // per-round invoices: SUM every one. Legacy (unmarked) entries keep the
  // latest-non-duplicate = final-cumulative-bill rule (pre-v2 both paths
  // re-printed the FULL running tab each round, so summing those would
  // double-count). Hybrid covers count both — round bills only start AFTER
  // the last cumulative print, so nothing overlaps.
  let billCount = 0, billTotal = 0, discountCount = 0, discountTotal = 0, scTotal = 0, taxTotal = 0;
  const atMs = (b: any) => { const t = new Date(b?.at || 0).getTime(); return isNaN(t) ? 0 : t; };
  for (const c of bar) {
    const log = (c.walletBillPrintLog || []).filter((b) => !b.isDuplicate);
    if (log.length === 0) continue;
    const rb = log.filter((b) => (b as any).roundBill);
    const legacy = log.filter((b) => !(b as any).roundBill);
    const tally = (e: any) => {
      billCount++;
      billTotal += e.total || 0;
      const d = e.discount || 0;
      if (d > 0) discountCount++;
      discountTotal += d;
      scTotal += e.serviceCharge || 0;
      taxTotal += e.tax || 0;
    };
    rb.forEach(tally);
    if (legacy.length > 0) tally(legacy.reduce((a, b) => (atMs(b) >= atMs(a) ? b : a)));
  }
  // 🆕 2026-06-28 (Khushi / accountant rule) — the CHARGEABLE (>₹1000) part of NC
  // tabs is billed like a normal bar bill, so its SC + GST MERGE into the bar's
  // main service-charge / tax totals (the comped ₹1000 carries none).
  scTotal += ncChargeSC;
  taxTotal += ncChargeTax;

  // ── NC from billDue ledger ────────────────────────────────────────
  // (`nc` is hoisted above the sales loop so NC items fold into FOOD/DRINK.)
  const ncCompOf = (r: BillDueDoc) =>
    typeof r.compApplied === "number"
      ? r.compApplied
      : (r.items || [])
          .filter((it: any) => it.free)
          .reduce((s: number, it: any) => s + (it.qty || 0) * (it.p ?? it.price ?? 0), 0);
  const ncCount = nc.length;
  const ncComp = nc.reduce((s, r) => s + ncCompOf(r), 0);
  const ncOpenRows = nc.filter((r) => r.status === "open");
  const ncDueCount = ncOpenRows.length;
  const ncDue = ncOpenRows.reduce(
    (s, r) => s + (typeof r.finalAmount === "number" ? r.finalAmount : (r.amountDue || 0)), 0);

  // 🆕 2026-06-05 (Khushi LEAK FIX) — a discount given on an NC tab in Bar Mode
  // is stored on the billDue ledger (clearBillDue writes discountPct + the
  // post-discount finalAmount), NOT in walletBillPrintLog — so it was missing
  // from DISCOUNT APPLIED entirely. The discount ₹ on a cleared NC row =
  // amountDue (after comp) − finalAmount (what was actually collected). We
  // surface it as its own line and roll it into the discount total/count.
  // ⚠️ exclude OPEN (no settlement yet) and WAIVED (finalAmount 0 → the whole
  // amountDue would mis-read as "discount" and double-count against the new
  // Waived line). Mirrors NcReportsTab's discountGiven.
  const ncDiscountRows = nc.filter(
    (r) => r.status !== "open" && r.paymentMethod !== "waived" &&
      typeof r.finalAmount === "number" && (r.amountDue || 0) - (r.finalAmount as number) > 0);
  const ncDiscountCount = ncDiscountRows.length;
  const ncDiscount = ncDiscountRows.reduce(
    (s, r) => s + ((r.amountDue || 0) - (r.finalAmount as number)), 0);
  const discountCountAll = discountCount + ncDiscountCount;
  const discountTotalAll = discountTotal + ncDiscount;

  // 🆕 2026-06-25 (Khushi) — NC flows through EVERY report box like a normal bar
  // bill. SALES SIDE (item value, SC, tax, gross, bills generated) counts ALL NC
  // rows (open + cleared) — the food/drink was served & a bill exists.
  // GIVEN-AWAY timing differs by TYPE, and that's what makes GROSS reconcile:
  //  • COMP is applied at tab CREATION (the structural ₹1000-off that defines an
  //    NC tab), so it counts on EVERY row (open + cleared). On an open tab the
  //    comp is already committed; the rest of the bill sits in NC DUE.
  //  • DISCOUNT + WAIVE are settlement-time decisions → SETTLED rows only.
  //  • COLLECTED (cash) → settled, non-waived rows only.
  // Per NC row this reconciles EXACTLY: totalBill = collected + comp + waive +
  // discount + due. Open row: comp + amountDue(=due) = totalBill. Cleared
  // non-waived+disc: comp + finalAmount(=collected) + (amountDue−finalAmount)(=disc)
  // = totalBill. Cleared waived: comp + amountDue(=waive) = totalBill. NC DUE
  // stays = amountDue (the realistic post-comp collectible), never the full bill.
  const ncClearedRows = nc.filter((r) => r.status !== "open");
  // The chargeable NC sales (ncChargeNet / ncChargeGross / ncChargeSC /
  // ncChargeTax / ncChargeBillCount) are computed in the fold loop above and
  // already merged into the bar's NET / GROSS / SC / TAX / BILLS. The NC section
  // below re-shows them for detail (labelled "included in bar sales above").
  // NC cash actually collected (after comp/discount/waive) → TOTAL COLLECTED.
  // Settled, non-waived rows only; waived collects ₹0.
  const ncCollectedRows = ncClearedRows.filter((r) => r.paymentMethod !== "waived");
  const ncCollectedCount = ncCollectedRows.length;
  // 🆕 2026-06-30 (Khushi) — PAYMENT METHODS COLLECTED for bar/cashier: how the
  // money the bar took in was actually paid. Initial cover loads + recharges
  // (bucketed per-tx), PLUS NC settled-after-payment rows. Reconciles to
  // TOTAL COLLECTED incl NC (barTotalCollected + ncCollected).
  const barTender = (() => {
    const mix = zeroTenderMix();
    for (const c of activated) { addCoverTender(mix, c as any); addCoverDirectTender(mix, c as any); }
    for (const r of ncCollectedRows) {
      const amt = typeof (r as any).finalAmount === "number" ? (r as any).finalAmount : ((r as any).amountDue || 0);
      if (amt > 0) mix[bucketTender((r as any).paymentMethod)] += amt;
    }
    return mix;
  })();
  const ncCollected = ncCollectedRows.reduce(
    (s, r) => s + (typeof r.finalAmount === "number" ? r.finalAmount : (r.amountDue || 0)), 0);
  // NC WAIVED (manager wrote off) = bill due (after comp) on waived rows.
  const ncWaived = ncClearedRows
    .filter((r) => r.paymentMethod === "waived")
    .reduce((s, r) => s + (r.amountDue || 0), 0);
  // TOTAL NC GIVEN AWAY = comp + waived + discount (disjoint buckets — no
  // double-count; all are tax-inclusive reductions off the full NC bill).
  const ncGivenTotal = ncComp + ncWaived + ncDiscount;

  // ── NET / GROSS ───────────────────────────────────────────────────
  // 🆕 2026-06-05 v3.225 (Khushi confirmed): NET vs GROSS must DIFFER.
  //  • NET   = item (food+drink) value BEFORE service charge & tax, minus
  //            discount → the venue's pure F&B revenue.
  //  • GROSS = what guests ACTUALLY PAID = the real billed amount (which always
  //            includes service charge + GST, persisted as b.total on EVERY
  //            bill — even pre-v3.224 ones) + NC comp value.
  // Previously GROSS was baseSales + ncComp + scTotal + taxTotal; but scTotal/
  // taxTotal are ₹0 for bills printed before v3.224, so GROSS collapsed onto NET
  // (the infamous "NET 3554 == GROSS 3554"). billTotal already carries SC+tax,
  // so it reflects the true cash figure retroactively.
  // 🆕 2026-06-28 (Khushi / accountant rule) — NET now INCLUDES the chargeable
  // (>₹1000) NC item value: the fold loop above already added each NC row's
  // chargeable item slice into baseSales (drink/food/other), so NET = bar wallet
  // F&B + NC chargeable F&B, minus wallet discount. The comped ₹1000 is excluded
  // (it's pure give-away, shown in NC GIVEN AWAY).
  const netSales = Math.max(0, baseSales - discountTotal);
  // GROSS = wallet money redeemed + chargeable NC gross (base + SC + tax on the
  // >₹1000 part). The comp carries no money, so it never enters GROSS.
  const grossSales = barRedeemed + ncChargeGross;

  // 🆕 2026-06-24 (Khushi) — "TOTAL PROFIT" = NET sales + LEFTOVER wallet balance.
  // Khushi confirmed the venue NEVER refunds and wallets EXPIRE after the event,
  // so every rupee of unspent recharge (barNotRedeemed) is kept = breakage that
  // belongs to the house. NET already nets out discounts. By design this figure
  // EXCLUDES service charge & GST (those sit in GROSS) — it's "F&B revenue +
  // free money from expired wallets". barNotRedeemed is the unspent balance on
  // activated covers (walk-ins net to ~0, so it's effectively unspent recharge).
  // 🆕 2026-06-30 (Khushi) — door PAID ENTRY (entry-pass money from `bookings`,
  // mirrors DoorMode's ENTRY COLLECTED) is real cash the house keeps, so it
  // belongs in TOTAL EARNINGS alongside F&B net + expired-wallet breakage.
  // Distinct revenue line — NEVER folded into NET/GROSS (those are F&B only).
  const paidEntry = sumPaidEntryCollected(bookings.filter((b) => (b.date || "").slice(0, 10) === nightDate));
  const barProfit = netSales + barNotRedeemed + paidEntry;

  // ── CSV export (mirrors Door Mode) ────────────────────────────────
  const downloadCsv = () => {
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows: [string, string | number][] = [
      ["Operational Night", nightDate],
      ["Wallets scanned (count)", scanned.length],
      ["Wallets scanned — collected", Math.round(sumCollected(scanned))],
      ["Wallets scanned — redeemed", Math.round(sumRedeemed(scanned))],
      ["Walk-ins (count)", walkins.length],
      ["Walk-ins — collected", Math.round(sumCollected(walkins))],
      ["Walk-ins — redeemed", Math.round(sumRedeemed(walkins))],
      ["Total collected (wallet + walk-in)", Math.round(sumCollected(activated))],
      ["Collected at bar (initial)", Math.round(barInitialCollected)],
      ["Recharges — staff-entered at bar", Math.round(barStaffRecharges)],
      ["TOP UP RECHARGES BY CUSTOMER (online self top-up)", Math.round(barCustomerRecharges)],
      ["Recharges — total", Math.round(barRecharges)],
      ["TOTAL AMOUNT COLLECTED", Math.round(barTotalCollected)],
      ["TOTAL AMOUNT REDEEMED (wallet spend)", Math.round(barRedeemed)],
      ["TOTAL NOT REDEEMED (balance in wallets)", Math.round(barNotRedeemed)],
      ["Liquor / drinks sales", Math.round(drinkSales)],
      ["Food sales", Math.round(foodSales)],
      ["Others (smoke / hookah)", Math.round(otherSales)],
      ["Bills generated — wallet (count)", billCount],
      ["Bills generated — wallet (amount)", Math.round(barRedeemed)],
      ["Bills generated — NC chargeable (count)", ncChargeBillCount],
      ["Bills generated — NC chargeable (amount, >₹1000 incl tax)", Math.round(ncChargeGross)],
      ["Bills generated — TOTAL (amount)", Math.round(barRedeemed + ncChargeGross)],
      ["NC collected after payment (settled)", Math.round(ncCollected)],
      ["TOTAL collected incl NC (cash taken)", Math.round(barTotalCollected + ncCollected)],
      ["Payment method — Cash", Math.round(barTender.cash)],
      ["Payment method — UPI", Math.round(barTender.upi)],
      ["Payment method — Card", Math.round(barTender.card)],
      ["Payment method — Split", Math.round(barTender.split)],
      ["Payment method — TOP UPS", Math.round(barTender.online)],
      ["Payment method — Others", Math.round(barTender.other)],
      ["Payment method — TOTAL", Math.round(tenderMixTotal(barTender))],
      ["NC total (count)", ncCount],
      ["NC given away — total (comp + waived + discount)", Math.round(ncGivenTotal)],
      ["NC given away — waived", Math.round(ncWaived)],
      ["NC given away — comp", Math.round(ncComp)],
      ["NC given away — discount", Math.round(ncDiscount)],
      ["NC due (count)", ncDueCount],
      ["NC due (amount)", Math.round(ncDue)],
      ["Discount applied — wallet bills (count)", discountCount],
      ["Discount applied — wallet bills (amount)", Math.round(discountTotal)],
      ["Discount applied — NC tabs (count)", ncDiscountCount],
      ["Discount applied — NC tabs (amount)", Math.round(ncDiscount)],
      ["Discount applied — TOTAL (count)", discountCountAll],
      ["Discount applied — TOTAL (amount)", Math.round(discountTotalAll)],
      ["Service charge (bar wallet + NC chargeable)", Math.round(scTotal)],
      ["Taxes (bar wallet + NC chargeable)", Math.round(taxTotal)],
      ["NET sales (bar wallet + NC chargeable)", Math.round(netSales)],
      ["GROSS sales (bar wallet + NC chargeable)", Math.round(grossSales)],
      ["— of which NC chargeable net (>₹1000 item value)", Math.round(ncChargeNet)],
      ["— of which NC chargeable gross (incl tax)", Math.round(ncChargeGross)],
      ["— of which NC chargeable service charge", Math.round(ncChargeSC)],
      ["— of which NC chargeable taxes", Math.round(ncChargeTax)],
      ["Leftover wallet balance (expired = profit)", Math.round(barNotRedeemed)],
      ["PAID ENTRY collected at door (entry passes)", Math.round(paidEntry)],
      ["TOTAL EARNINGS (NET sales + leftover wallet + paid entry)", Math.round(barProfit)],
    ];
    topDrinks.forEach(([n, q], i) => rows.push([`Top drink #${i + 1}`, `${n} x${q}`]));
    topFood.forEach(([n, q], i) => rows.push([`Top food #${i + 1}`, `${n} x${q}`]));
    const lines = ["Metric,Value", ...rows.map(([a, b]) => [a, b].map(esc).join(","))];
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `HOD-BAR-Reports-${nightDate}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ── Presentational atoms (Gumroad: white card / 2px #000) ──────────
  const NUM_FONT = "'Space Grotesk', ui-sans-serif, system-ui, sans-serif";
  const Tile = ({ label, value, sub, tone = "#000" }: { label: string; value: string | number; sub?: string; tone?: string }) => (
    <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 10, padding: "14px 16px", minWidth: 0 }}>
      <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 1, fontWeight: 800, textTransform: "uppercase" }}>{label}</div>
      <div style={{ fontSize: 26, fontWeight: 900, color: tone, marginTop: 6, fontFamily: NUM_FONT, letterSpacing: 0.3, lineHeight: 1.1, wordBreak: "break-word" }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: "#6B6B6B", marginTop: 5, fontWeight: 700, lineHeight: 1.35 }}>{sub}</div>}
    </div>
  );
  const TopList = ({ label, rows }: { label: string; rows: [string, number][] }) => (
    <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 10, padding: "14px 16px" }}>
      <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 1, fontWeight: 800, textTransform: "uppercase", marginBottom: 8 }}>{label}</div>
      {rows.length === 0 ? (
        <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 600, padding: "6px 0" }}>No items yet tonight.</div>
      ) : rows.map(([n, q], i) => (
        <div key={n} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "7px 0", borderBottom: i < rows.length - 1 ? "1px solid rgba(0,0,0,.1)" : "none" }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: "#000", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
            <span style={{ color: "#000", fontWeight: 900, marginRight: 8 }}>{i + 1}</span>{n}
          </div>
          <div style={{ fontSize: 15, fontWeight: 900, color: "#000", fontFamily: NUM_FONT, whiteSpace: "nowrap" }}>×{q}</div>
        </div>
      ))}
    </div>
  );

  // 🆕 2026-06-05 v3.225 (Khushi) — STAT TABLE inside the box. The headline
  // count sits at the top; the MONEY rows (the data she actually reads) render
  // as a BOLD, larger, DARK table — no more light-grey sub text.
  const StatTable = ({ label, count, rows, accentIdx, note }: {
    label: string; count: number | string; rows: [string, string][];
    // 🆕 2026-06-25 (Khushi) — accentIdx highlights ONE row (e.g. the TOTAL NC
    // GIVEN line) in bold amber so it reads as the sum of the rows below it;
    // note renders a small caption under the table explaining that sum.
    accentIdx?: number; note?: string;
  }) => (
    <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 10, padding: "14px 16px", minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 1, fontWeight: 800, textTransform: "uppercase" }}>{label}</div>
        <div style={{ fontSize: 24, fontWeight: 900, color: "#000", fontFamily: NUM_FONT, lineHeight: 1 }}>{count}</div>
      </div>
      <div style={{ marginTop: 10, border: "2px solid #000", borderRadius: 8, overflow: "hidden" }}>
        {rows.map(([k, v], i) => {
          const acc = accentIdx === i;
          return (
          <div key={k} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "9px 11px", background: acc ? "#FFE3A3" : (i % 2 ? "#F4F4F0" : "#fff"), borderTop: i > 0 ? "1px solid #000" : "none" }}>
            <span style={{ fontSize: acc ? 13.5 : 12.5, fontWeight: 900, color: acc ? "#7C2D12" : "#000", letterSpacing: 0.3, textTransform: "uppercase" }}>{k}</span>
            <span style={{ fontSize: acc ? 20 : 18, fontWeight: 900, color: acc ? "#B45309" : "#000", fontFamily: NUM_FONT, whiteSpace: "nowrap" }}>{v}</span>
          </div>
        );})}
      </div>
      {note && (
        <div style={{ fontSize: 10.5, color: "#6B6B6B", fontWeight: 700, marginTop: 7, letterSpacing: 0.2, lineHeight: 1.4 }}>{note}</div>
      )}
    </div>
  );

  return (
    <div onClick={embedded ? undefined : closeOnBackdrop(onClose)}
      style={embedded
        ? { fontFamily: "'Space Grotesk', sans-serif", color: "#000" }
        : { position: "fixed", inset: 0, background: "rgba(0,0,0,.88)", zIndex: 100010, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "32px 14px", overflowY: "auto" }}>
      <div onClick={(e) => e.stopPropagation()}
        style={embedded
          ? { width: "100%", background: "#F4F4F0", fontFamily: "'Space Grotesk', sans-serif" }
          : { width: "100%", maxWidth: 980, background: "#F4F4F0", border: "2px solid #000", borderRadius: 16, padding: 20, fontFamily: "'Space Grotesk', sans-serif", boxShadow: "none" }}>
        {/* HEADER */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 6 }}>
          <div style={{ fontSize: 20, fontWeight: 900, color: "#000", letterSpacing: 0.4 }}>📊 BAR / CASHIER — LIVE REPORTS</div>
          {!embedded && (
          <button onClick={onClose}
            style={{ width: 38, height: 38, borderRadius: 10, background: "#000", border: "2px solid #000", color: "#fff", fontSize: 20, fontWeight: 900, cursor: "pointer", flexShrink: 0 }}>×</button>
          )}
        </div>
        <div style={{ fontSize: 12, color: "#6B6B6B", fontWeight: 700, marginBottom: 14 }}>
          Whole operational night · bar &amp; cashier only (table covers are in Captain Mode).
        </div>

        {/* CONTROLS: date picker + CSV */}
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 16 }}>
          <label style={{ fontSize: 12, fontWeight: 800, color: "#000", letterSpacing: 0.5 }}>NIGHT</label>
          {/* 🆕 2026-06-24 (Khushi) — grey out FUTURE nights: you can't pull a
              report for a night that hasn't happened. max = current operational
              night, so the native calendar disables every later date. Also clamp
              on change as a belt-and-braces guard against typed/paste input. */}
          <input type="date" value={nightDate} max={getOperationalNightStr()}
            onChange={(e) => {
              const v = e.target.value || getOperationalNightStr();
              setNightDate(v > getOperationalNightStr() ? getOperationalNightStr() : v);
            }}
            style={{ padding: "9px 12px", borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 13, fontWeight: 700, outline: "none" }} />
          <div style={{ flex: 1 }} />
          <button onClick={downloadCsv}
            style={{ padding: "10px 18px", borderRadius: 8, background: "#000", border: "2px solid #000", color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.6, cursor: "pointer", whiteSpace: "nowrap" }}>
            ⬇ DOWNLOAD CSV
          </button>
        </div>

        {loading ? (
          <div style={{ textAlign: "center", padding: "60px 20px", color: "#6B6B6B", fontSize: 16, fontWeight: 700 }}>Loading tonight's numbers…</div>
        ) : (
          <>
            {/* 🆕 2026-06-24 (Khushi) — DOOR-MIRRORED HERO BOXES: TOTAL AMOUNT
                COLLECTED + TOTAL AMOUNT REDEEMED, same layout/palette as Door
                Mode's Live Reports (white card, 2px #000, gold recharge line,
                orange redeemed headline, nested NOT REDEEMED block).
                HIDDEN FOR NOW — gated on SHOW_BAR_AMOUNT_BOXES (revisit tomorrow). */}
            {SHOW_BAR_AMOUNT_BOXES && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12, marginBottom: 12 }}>
              {/* BOX 1 — TOTAL AMOUNT COLLECTED */}
              <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 10, padding: "14px 16px", minWidth: 0 }}>
                <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 1, fontWeight: 800, textTransform: "uppercase" }}>TOTAL AMOUNT COLLECTED</div>
                <div style={{ fontSize: 26, fontWeight: 900, color: "#000", marginTop: 6, fontFamily: NUM_FONT, letterSpacing: 0.3, lineHeight: 1.1, wordBreak: "break-word" }}>{fmtRs(barTotalCollected)}</div>
                <div style={{ fontSize: 12, color: "#6B6B6B", marginTop: 5, fontWeight: 700 }}>{activated.length} cover{activated.length === 1 ? "" : "s"} activated</div>
                <div style={{ borderTop: "1.5px solid #E5E5E5", marginTop: 8, paddingTop: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: 6, borderBottom: "1px solid #F0F0F0" }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: "#555", letterSpacing: .3, textTransform: "uppercase" }}>Collected at Bar</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: "#000", fontFamily: NUM_FONT }}>{fmtRs(barInitialCollected)}</div>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: "#B8860B", letterSpacing: .3, textTransform: "uppercase" }}>Recharges by Customers</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: "#B8860B", fontFamily: NUM_FONT }}>{fmtRs(barRecharges)}</div>
                  </div>
                </div>
              </div>
              {/* BOX 2 — TOTAL AMOUNT REDEEMED */}
              <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 10, padding: "14px 16px", minWidth: 0 }}>
                <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 1, fontWeight: 800, textTransform: "uppercase" }}>TOTAL AMOUNT REDEEMED</div>
                <div style={{ fontSize: 26, fontWeight: 900, color: "#FF5733", marginTop: 6, fontFamily: NUM_FONT, letterSpacing: 0.3, lineHeight: 1.1, wordBreak: "break-word" }}>{fmtRs(barRedeemed)}</div>
                <div style={{ fontSize: 12, color: "#6B6B6B", marginTop: 5, fontWeight: 700 }}>Wallet spend across all covers</div>
                <div style={{ borderTop: "1.5px solid #E5E5E5", marginTop: 8, paddingTop: 8 }}>
                  <div style={{ fontSize: 10, fontWeight: 900, color: "#6B6B6B", letterSpacing: 1, textTransform: "uppercase" }}>TOTAL NOT REDEEMED</div>
                  <div style={{ fontSize: 22, fontWeight: 800, color: "#000", lineHeight: 1.1, fontFamily: NUM_FONT, marginTop: 2 }}>{fmtRs(barNotRedeemed)}</div>
                  <div style={{ fontSize: 11, color: "#6B6B6B", fontWeight: 700 }}>Balance left in customer wallets</div>
                </div>
              </div>
            </div>
            )}

            {/* 🆕 v3.226 (Khushi) — POSITION SWAP: BILLS GENERATED to 3rd (top-line),
                TOTAL COLLECTED to 6th (end of wallets row). */}
            {/* TOP-LINE: NET / GROSS / BILLS GENERATED */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, marginBottom: 12 }}>
              <Tile label="NET SALES" value={fmtRs(netSales)} sub="Food + drink before SC & tax, minus discount. Includes NC chargeable (item value above ₹1000)." />
              <Tile label="GROSS SALES" value={fmtRs(grossSales)} sub="All bills incl. SC + tax. Includes NC chargeable (above ₹1000). Comped ₹1000 excluded." />
              <StatTable label="BILLS GENERATED" count={billCount + ncChargeBillCount}
                rows={[["Wallet Bills", fmtRs(barRedeemed)], ["NC Chargeable", fmtRs(ncChargeGross)], ["Total", fmtRs(barRedeemed + ncChargeGross)]]} />
            </div>

            {/* 🆕 TOTAL EARNINGS = NET sales + leftover (expired, non-refundable) wallet balance */}
            {SHOW_BAR_PROFIT_TILE && (
            <div style={{ background: "#C8F7DC", border: "2px solid #000", borderRadius: 10, padding: "16px 18px", marginBottom: 12 }}>
              <div style={{ fontSize: 11, color: "#0A3D26", letterSpacing: 1, fontWeight: 800, textTransform: "uppercase" }}>TOTAL EARNINGS <span style={{ color: "#3A6B52", fontWeight: 700 }}>(incl. leftover wallet + paid entry)</span></div>
              <div style={{ fontSize: 34, fontWeight: 900, color: "#0A3D26", marginTop: 4, fontFamily: NUM_FONT, letterSpacing: 0.3, lineHeight: 1.1 }}>{fmtRs(barProfit)}</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "4px 12px", marginTop: 12, fontSize: 14, color: "#0A3D26" }}>
                <div>NET sales <span style={{ color: "#3A6B52" }}>(food + drink, after discount)</span></div>
                <div style={{ fontFamily: NUM_FONT, fontWeight: 800, textAlign: "right" }}>{fmtRs(netSales)}</div>
                <div>+ Leftover wallet balance <span style={{ color: "#3A6B52" }}>(expired, non-refundable)</span></div>
                <div style={{ fontFamily: NUM_FONT, fontWeight: 800, textAlign: "right" }}>{fmtRs(barNotRedeemed)}</div>
                <div>+ Paid entry <span style={{ color: "#3A6B52" }}>(door entry passes collected)</span></div>
                <div style={{ fontFamily: NUM_FONT, fontWeight: 800, textAlign: "right" }}>{fmtRs(paidEntry)}</div>
                <div style={{ borderTop: "2px solid #0A3D26", paddingTop: 6, fontWeight: 900 }}>= TOTAL EARNINGS</div>
                <div style={{ borderTop: "2px solid #0A3D26", paddingTop: 6, fontFamily: NUM_FONT, fontWeight: 900, textAlign: "right" }}>{fmtRs(barProfit)}</div>
              </div>
              <div style={{ fontSize: 11.5, color: "#3A6B52", marginTop: 10, lineHeight: 1.5 }}>
                Wallets are non-refundable and expire after the event, so unspent recharges (the leftover balance) are kept by the house. Paid entry is the door entry-pass money collected tonight. Together these add on top of your food &amp; drink sales. Excludes the 10% service charge &amp; GST (service charge has its own tile; GST is paid to the government).
              </div>
            </div>
            )}

            {/* WALLETS / WALK-INS / TOTAL COLLECTED — bold tables inside the box */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, marginBottom: 12 }}>
              {/* 🆕 2026-08-04 (owner: "door says ₹X, bar says more — why?") —
                  the bar tile is BIGGER than the Door report by design: it also
                  counts money the door never sees — (a) recharges made at the
                  bar/online AFTER entry and (b) direct cash/UPI taken at the bar
                  when a wallet runs out. Break those out so Door + these lines
                  reconciles to this tile instead of looking wrong. */}
              <StatTable label="WALLETS SCANNED" count={scanned.length}
                rows={[
                  ["Total Collected", fmtRs(sumCollected(scanned))],
                  ...(scanned.reduce((s, c) => s + (Number((c as any).topUpTotal) || 0), 0) > 0
                    ? [["· incl. recharges after entry", fmtRs(scanned.reduce((s, c) => s + (Number((c as any).topUpTotal) || 0), 0))] as [string, string]] : []),
                  ...(scanned.reduce((s, c) => s + directMoney(c), 0) > 0
                    ? [["· incl. paid direct at bar", fmtRs(scanned.reduce((s, c) => s + directMoney(c), 0))] as [string, string]] : []),
                  ["Total Redeemed", fmtRs(sumRedeemed(scanned))],
                  ...(scanned.reduce((s, c) => s + directApplied(c), 0) > 0
                    ? [["· incl. shortfall collected at bar", fmtRs(scanned.reduce((s, c) => s + directApplied(c), 0))] as [string, string]] : []),
                ]} />
              <StatTable label="WALK-INS" count={walkins.length}
                rows={[["Total Collected", fmtRs(sumCollected(walkins))], ["Total Redeemed", fmtRs(sumRedeemed(walkins))]]} />
              <StatTable label="TOTAL COLLECTED" count={activated.length + ncCollectedCount}
                rows={[["Wallet + Walk-in", fmtRs(barTotalCollected)], ["NC (after payment)", fmtRs(ncCollected)], ["Total", fmtRs(barTotalCollected + ncCollected)]]} />
            </div>

            {/* 🆕 PAYMENT METHODS COLLECTED — how the bar's money was paid */}
            <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 10, padding: "14px 16px", marginBottom: 12 }}>
              <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 1, fontWeight: 800, textTransform: "uppercase" }}>PAYMENT METHODS COLLECTED</div>
              <div style={{ fontSize: 11.5, color: "#6B6B6B", fontWeight: 700, marginTop: 2 }}>Cover loads + recharges + NC, by how they were paid (Split = paid via 2+ methods · TOP UPS = online wallet top-ups · Others = comp / other).</div>
              <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "1fr auto", gap: "8px 16px", fontSize: 15, maxWidth: 360 }}>
                {TENDER_BUCKETS.flatMap((b) => [
                  <div key={b + "-l"} style={{ fontWeight: 800, color: "#000" }}>{TENDER_LABELS[b]}</div>,
                  <div key={b + "-v"} style={{ fontFamily: NUM_FONT, fontWeight: 900, color: "#000", textAlign: "right" }}>{fmtRs(barTender[b])}</div>,
                ])}
                <div style={{ borderTop: "2px solid #000", paddingTop: 6, fontWeight: 900, color: "#000" }}>TOTAL</div>
                <div style={{ borderTop: "2px solid #000", paddingTop: 6, fontFamily: NUM_FONT, fontWeight: 900, color: "#000", textAlign: "right" }}>{fmtRs(tenderMixTotal(barTender))}</div>
              </div>
            </div>

            {/* SALES */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, marginBottom: 12 }}>
              <Tile label="LIQUOR / DRINKS SALES" value={fmtRs(drinkSales)} sub="Item value before tax (incl. NC chargeable)" />
              <Tile label="FOOD SALES" value={fmtRs(foodSales)} sub="Item value before tax (incl. NC chargeable)" />
              <Tile label="OTHERS (SMOKE / HOOKAH)" value={fmtRs(otherSales)}
                sub={otherSales === 0 ? "₹0 until smoke items are added to the menu" : undefined} />
            </div>

            {/* TOP 5 LISTS */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12, marginBottom: 12 }}>
              <TopList label="TOP 5 DRINKS (BY QTY)" rows={topDrinks} />
              <TopList label="TOP 5 FOOD (BY QTY)" rows={topFood} />
            </div>

            {/* DEDUCTIONS — bar wallet only (NC is reported separately below). */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, marginBottom: 4 }}>
              <StatTable label="DISCOUNT APPLIED" count={discountCount}
                rows={[["Wallet Bills", fmtRs(discountTotal)]]} />
              <Tile label="SERVICE CHARGE" value={fmtRs(scTotal)} sub="Bar wallet + NC chargeable (above ₹1000)" />
              <Tile label="TAXES (CGST + SGST)" value={fmtRs(taxTotal)} sub="Bar wallet + NC chargeable (above ₹1000)" />
            </div>

            {/* 🆕 2026-06-28 (Khushi) — NC (NON-CHARGEABLE) reporting is now FULLY
                SEPARATE from the bar's main NET / GROSS / SC / TAX / DISCOUNT. */}
            <div style={{ fontSize: 13, fontWeight: 900, color: "#000", letterSpacing: 0.6, textTransform: "uppercase", margin: "16px 2px 8px", borderTop: "2px solid #000", paddingTop: 14 }}>
              NC — FIRST ₹1000 COMP (GIVEN AWAY) · ABOVE ₹1000 BILLED INTO BAR SALES
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, marginBottom: 4 }}>
              <StatTable label="NC CHARGEABLE (incl. in bar sales above)" count={ncChargeBillCount}
                rows={[["NC Net (>₹1000 items)", fmtRs(ncChargeNet)], ["NC Gross (incl tax)", fmtRs(ncChargeGross)], ["NC Service Charge", fmtRs(ncChargeSC)], ["NC Taxes", fmtRs(ncChargeTax)]]} />
              <StatTable label="NC GIVEN AWAY" count={ncCount}
                accentIdx={0} note="Total NC Given = Comp (₹1000 each) + Waived + Discount"
                rows={[["Total NC Given", fmtRs(ncGivenTotal)], ["Comp Given (≤₹1000)", fmtRs(ncComp)], ["Waived", fmtRs(ncWaived)], ["Discount Given", fmtRs(ncDiscount)]]} />
              <StatTable label="NC DUE" count={ncDueCount} rows={[["Still Owed", fmtRs(ncDue)]]} />
            </div>

            <div style={{ marginTop: 16, padding: 12, background: "#fff", border: "2px solid #000", borderRadius: 8, fontSize: 11.5, color: "#6B6B6B", lineHeight: 1.6, fontWeight: 600 }}>
              🛟 <strong>NC rule:</strong> the first <strong>₹1000 of item value</strong> on every NC tab is <strong>comp</strong> — no service charge, no tax — and shows under <strong>NC GIVEN AWAY</strong>. Anything <strong>above ₹1000</strong> is billed like a normal bar bill (10% SC + GST on the overage) and is <strong>already counted</strong> in the bar's NET, GROSS, BILLS GENERATED, SERVICE CHARGE and TAXES above. The <strong>NC CHARGEABLE</strong> box just re-shows that same chargeable portion for detail — don't add it again. NC DUE = still owed.
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// 🆕 2026-05-26 (Khushi big-night batch) — NC MODAL.
// Comp 1 food + 1 drink free (house rule). Rest of the items:
//   - print KOT (so kitchen/bar pour everything),
//   - log a BILL DUE ledger row with amountDue = sum of non-free items,
//   - fire a WhatsApp text to the guest with the breakdown.
// Manager PIN is NOT required to open NC (Khushi: VIPs are spontaneous);
// the audit trail comes from billDue + KOT + staff name on the doc.
// FAIL-OPEN: WhatsApp send failure does NOT block the KOT or the
// ledger row — guest still has paper KOT, ledger row will show on the
// BILL DUE tab.
// ─────────────────────────────────────────────────────────────────────
// 🆕 2026-05-27 v3.115 — NC v2 (Khushi LIVE):
// 1) ITEM PICKER reuses the SAME modal layout as ADD ORDER (category tabs,
//    search, qty steppers) — bartender muscle memory unchanged. No more
//    typed name/price/qty boxes (fat-finger risk eliminated).
// 2) COMP RULE NOW PER-UNIT: 1 free DRINK + 1 free FOOD per NC ticket.
//    If guest orders 3× Old Monk → 1 free + 2 charged. Previously the whole
//    line was free regardless of qty — silent revenue leak.
// 3) MANAGER PIN gate ONLY when BILL DUE > ₹0. Clean comps (1+1, due = 0)
//    are friction-free. Fast path for the common case.
// 4) MANAGER added to role dropdown.
// 5) NC ALSO supported via custom typed line (off-menu items like
//    "OWNER's special bottle" still possible) — small button below picker.
function NcModal({ staffName, priorRows, onClose }: { staffName: string; priorRows: BillDueDoc[]; onClose: () => void }) {
  const MENU_ITEMS = useEffectiveMenu();
  const [liveCategories,setLiveCategories]=useState<MenuCategory[]>([]);
  useEffect(()=>subscribeToLiveMenuCategories(setLiveCategories),[]);
  const GOLD = "#FF90E8";
  const GREEN = "#23A094"; // 🆕 v3.188 — ADD + buttons (Khushi: green like the ADD ORDER menu)
  const RED = "#FF5733";   // 🆕 v3.188 — − decrement stepper
  const [specialStock,setSpecialStock]=useState<Record<string, MenuOverride>>({});
  useEffect(()=>subscribeToMenuOverrides(setSpecialStock),[]);
  type NcItem = HodOrderItem & {t:"food"|"drink"};
  // 🆕 2026-06-30 (Khushi) — NC REWORK. THREE kinds via a TYPE dropdown:
  //   • comp    — FREE give-away, item value ≤ ₹1000, NO SC/GST, excluded from
  //               Net/Gross. Over ₹1000 is BLOCKED (must use BILL DUE).
  //   • billdue — a REAL bill (full 10% SC + GST), counts in Net/Gross on the
  //               consumption night; a PERSISTENT cross-day per-person running
  //               tab that accepts PARTIAL payments until the balance is 0.
  //   • owner   — owner consumption owed at item price (NO tax), waive-off in
  //               the BILL DUE settle panel; excluded from Net/Gross.
  // All three are Manager-PIN gated.
  const [kind, setKind] = useState<NcKind>("comp");
  const [kindDdOpen, setKindDdOpen] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState<NcRole>("DJ");
  const [approvedBy, setApprovedBy] = useState("");
  const [lines, setLines] = useState<NcItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // per-round kitchen note → printKOT roundNote (print-server prints it enlarged).
  const [ncNote, setNcNote] = useState("");
  const [roleDdOpen, setRoleDdOpen] = useState(false);
  // success panel (stays on the modal after a log; carries a label per kind).
  const [loggedInfo, setLoggedInfo] = useState<{ due: number; name: string; label: string; billWarn?: boolean } | null>(null);
  // search box (BILL DUE only) to find a person's OPEN cross-day running tab.
  const [tabSearch, setTabSearch] = useState("");
  // 🆕 BILL DUE — the OPEN tab this round appends to (explicit pick wins; null = new / auto-match).
  const [pickedOpenId, setPickedOpenId] = useState<string | null>(null);
  // 🆕 BILL DUE — live list of ALL currently-open NC BILL DUE tabs (cross-day,
  // persistent running tabs). Subscribed only while this modal is mounted.
  // ONE listener feeds BOTH open Bill-Due AND open Owner tabs (split by kind
  // client-side) — no extra reads vs the old billdue-only listener.
  const [openNc, setOpenNc] = useState<BillDueDoc[]>([]);
  useEffect(() => {
    const unsub = subscribeOpenNc((rows) => setOpenNc(rows));
    return () => { try { unsub(); } catch { /* ignore */ } };
  }, []);
  const openBillDue = useMemo(() => openNc.filter((r) => r.kind === "billdue"), [openNc]);
  // 🆕 2026-06-30 (Khushi) — OWNER running tabs: same name → same open tab.
  const openOwners = useMemo(() => openNc.filter((r) => r.kind === "owner" && !r.waived), [openNc]);
  // Item picker state (mirrors BarMain ADD ORDER overlay — same UX).
  const [showPicker, setShowPicker] = useState(false);
  const [pickSearch, setPickSearch] = useState("");
  const [pickGroup, setPickGroup] = useState<string>(GROUP_ORDER[0] || "spirits");
  // 🔴 v3.115 (architect fix) — lineKey includes `t` so a custom off-menu
  // "WATER" priced ₹50 as DRINK doesn't collide with a "WATER" ₹50 FOOD.
  const lineKey = (n: string, p: number, t: "food" | "drink") => `${n}::${p}::${t}`;
  const lineMap = (() => {
    const m: Record<string, NcItem> = {};
    lines.forEach((l) => { m[lineKey(l.n, l.p, l.t)] = l; });
    return m;
  })();

  const bumpLine = (it: Omit<NcItem,"qty">, delta: number) => {
    setLines((L) => {
      const key = lineKey(it.n, it.p, it.t);
      const existing = L.find((l) => lineKey(l.n, l.p, l.t) === key);
      if (!existing) {
        if (delta <= 0) return L;
        return [...L, { ...it, qty: delta }];
      }
      const nextQty = existing.qty + delta;
      if (nextQty <= 0) return L.filter((l) => lineKey(l.n, l.p, l.t) !== key);
      return L.map((l) => lineKey(l.n, l.p, l.t) === key ? { ...l, qty: nextQty } : l);
    });
  };
  const removeLine = (key: string) => setLines((L) => L.filter((l) => lineKey(l.n, l.p, l.t) !== key));

  const _digits = (s: string) => (s || "").replace(/\D/g, "").slice(-10);
  const phoneKey = _digits(phone);
  const nameKey = name.trim().toLowerCase();
  // THIS-ROUND item value + per-kind bills.
  const lineItems: BillDueItem[] = lines.map((it) => ({ n: it.n, p: it.p, qty: it.qty, t: it.t,...(it.nyeFixed?{alc:!!it.alc}:{}) }));
  const subtotalRaw = computeItemSubtotal(lineItems);   // sum p×qty, NO tax (comp + owner)
  const compChk = checkCompCap(lineItems);              // { ok, subtotal, over } for COMP cap
  const chargeBill = computeChargeBill(lineItems);      // full SC + GST (this BILL DUE round)

  // BILL DUE: the OPEN cross-day tab this round appends to. Explicit pick wins;
  // else auto-match by phone (10-digit) → name slug. null = open a fresh tab.
  const billDueMatch: BillDueDoc | null = kind === "billdue"
    ? (pickedOpenId
        ? (openBillDue.find((r) => r.id === pickedOpenId) || null)
        : (openBillDue.find((r) => {
            if (phoneKey.length >= 10) return _digits(r.customerPhone || "") === phoneKey;
            return nameKey.length > 0 && (r.customerName || "").trim().toLowerCase() === nameKey;
          }) || null))
    : null;
  const matchBalance = billDueMatch
    ? (typeof billDueMatch.balanceDue === "number" ? billDueMatch.balanceDue : (billDueMatch.amountDue || 0))
    : 0;
  const newBalance = Math.round((matchBalance + chargeBill.total) * 100) / 100;
  // 🆕 OWNER: the OPEN owner tab this round appends to. Explicit pick wins; else
  // auto-match by phone (10-digit) → name slug. null = open a fresh owner tab.
  const ownerMatch: BillDueDoc | null = kind === "owner"
    ? (pickedOpenId
        ? (openOwners.find((r) => r.id === pickedOpenId) || null)
        : (openOwners.find((r) => {
            if (phoneKey.length >= 10) return _digits(r.customerPhone || "") === phoneKey;
            return nameKey.length > 0 && (r.customerName || "").trim().toLowerCase() === nameKey;
          }) || null))
    : null;
  const ownerMatchOwed = ownerMatch ? (typeof ownerMatch.amountDue === "number" ? ownerMatch.amountDue : 0) : 0;
  const newOwnerOwed = Math.round((ownerMatchOwed + subtotalRaw) * 100) / 100;
  // Round amount surfaced on the picker DONE button (per kind).
  const roundAmt = kind === "comp" ? compChk.subtotal : kind === "owner" || kind === "ladies" ? subtotalRaw : chargeBill.total;
  const roundWord = kind === "comp" ? "COMP" : kind === "owner" ? "OWED" : kind === "ladies" ? "LADIES FREE" : "THIS ROUND";

  // RUNNING TAB convenience: carry phone + approver from the matched open tab
  // (Bill Due OR Owner).
  useEffect(() => {
    const m = billDueMatch || ownerMatch;
    if (!m) return;
    if (!phone && m.customerPhone) setPhone(m.customerPhone);
    if (!approvedBy && m.approvedBy) setApprovedBy(m.approvedBy);
  }, [billDueMatch, ownerMatch, phone, approvedBy]);

  // Picker filter — same normalisation + groups as ADD ORDER.
  const normLocal = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const pickerItems = MENU_ITEMS.filter((m) => {
    if (pickSearch) {
      const q = normLocal(pickSearch);
      const groupLabel = (GROUP_LABELS[m.group] || m.group).toLowerCase();
      const hay = normLocal(`${m.name} ${m.category} ${groupLabel}`);
      return hay.includes(q);
    }
    return m.group === pickGroup;
  });
  const pickerGroups = GROUP_ORDER.filter((g) => MENU_ITEMS.some((m) => m.group === g));

  const submit = async () => {
    if (busy) return; // 🔴 v3.115 (architect fix) — hard re-entry guard.
    setErr("");
    if(!validNyeDraft(lines,liveCategories,specialStock))return;
    if (!name.trim()) { setErr("Guest name required."); return; }
    if (lines.length === 0) { setErr("Add at least one item."); return; }
    // 🆕 2026-12-08 (owner) — BILL DUE needs the guest's phone: the bill is
    // sent to them on WhatsApp and the Due Payments report tracks it.
    if (kind === "billdue" && phone.replace(/\D/g, "").length < 10) {
      setErr("Guest phone number (10 digits) is compulsory for BILL DUE — the bill is sent to them on WhatsApp.");
      return;
    }
    // RUNNING TAB inherits the approver from the matched open tab, so 'Approved
    // by' is only required when opening a FRESH tab (or for comp/owner).
    const freshTab = !((kind === "billdue" && billDueMatch) || (kind === "owner" && ownerMatch));
    if (!approvedBy.trim() && freshTab) { setErr("'Approved by' required."); return; }

    // 🆕 NC COMP cap block — item value over ₹1000 cannot be given as a comp.
    if (kind === "comp" && compChk.over > 0) {
      const msg = `₹${compChk.over.toLocaleString("en-IN")} extra required — cannot be logged as NC COMP (cap ₹${NC_COMP_CAP.toLocaleString("en-IN")}). Switch to NC BILL DUE.`;
      setErr(msg);
      await centeredAlert("⚠️ OVER COMP CAP", msg, "error", true);
      return;
    }

    // 🆕 Manager PIN — required on ALL THREE NC kinds.
    const pinLabel = kind === "comp"
      ? `MANAGER PIN — log ₹${compChk.subtotal.toLocaleString("en-IN")} COMP (FREE) for ${name.trim()}.`
      : kind === "owner"
        ? `MANAGER PIN — log ₹${subtotalRaw.toLocaleString("en-IN")} OWNER tab for ${name.trim()}.`
        : kind === "ladies"
          ? `MANAGER PIN — log ₹${subtotalRaw.toLocaleString("en-IN")} LADIES FREE DRINKS for ${name.trim()}.`
          : `MANAGER PIN — ₹${chargeBill.total.toLocaleString("en-IN")} added to BILL DUE for ${name.trim()} (${role}).`;
    const pin = await centeredPinPrompt(pinLabel, true);
    if (!pin) return;
    if (!(await checkManagerPin(pin))) {
      await centeredAlert("WRONG PIN", "NC NOT LOGGED.", "error", true);
      return;
    }

    setBusy(true);
    try {
      const token = getNextToken();
      // NC has no table id, so pin every paper path to the cashier's current
      // validated selector instead of letting the print helper's legacy
      // null-floor fallback choose First/Dining.
      const ncPrintFloor: TabletFloor = normalizeBarPrintFloor(getTabletFloor());
      const docItems: BillDueItem[] = lines.map((it) => ({ n: it.n, p: it.p, qty: it.qty, t: it.t,...(it.nyeFixed?{alc:!!it.alc}:{}) }));
      // 1) KOT — print THIS round's items (kitchen prep ticket, raw prices).
      const kotItems: HodOrderItem[] = lines.map((it) => ({ ...it,cat: it.cat||"" }));
      printKOT({
        tableId: "NC", floorLabel: kind === "owner" ? "NC · OWNER" : kind === "ladies" ? "NC · LADIES" : `NC · ${role}`,
        customerName: name.trim(),
        staff: staffName,
        roundNum: 1,
        items: kotItems,
        roundTotal: subtotalRaw,
        token,
        roundNote: ncNote.trim(),
        tabletFloor: ncPrintFloor,
      }).catch(() => {});

      // 🆕 2026-07-02 (Khushi LIVE) — NC BILL PRINT. Bill items carry t + alc
      // (drinks default alcohol → GST-exempt, mirrors computeNcBill) so the GST
      // report tags lines correctly. Fired best-effort AFTER the ledger write
      // succeeds — a bill must never print for a row that failed to log.
      const billItems = lines.map((it) => ({
        n: it.n, p: it.p, qty: it.qty, t: it.t,
        alc: it.t === "food" ? false : it.alc!==false,
      }));
      // 🔴 2026-07-02 (Khushi LIVE) — printBill NEVER throws (it catches
      // internally and returns FALSE), so a bare .catch(()=>{}) hid every
      // failure. Surface a warning on the success panel instead so the
      // bartender KNOWS the paper bill didn't queue (KOT is separate).
      const billBestEffort = (p: Promise<string | false>) => {
        p.then((ok) => {
          if (!ok) setLoggedInfo((prev) => (prev ? { ...prev, billWarn: true } : prev));
        }).catch(() => {
          setLoggedInfo((prev) => (prev ? { ...prev, billWarn: true } : prev));
        });
      };

      // 2) Ledger — branch by kind.
      let due = 0;
      let label = "";
      if (kind === "comp") {
        // FREE give-away ≤ ₹1000, NO SC/GST, amountDue 0 (never surfaces in the
        // settle list). paymentMethod "complimentary" so the dashboard tags it.
        const ncInvNum = await allocateNcInvoiceNumber();
        await createBillDue({
          kind: "comp",
          customerName: name.trim(),
          customerPhone: phone.replace(/\D/g, ""),
          role, approvedBy: approvedBy.trim(),
          items: docItems,
          amountDue: 0, compApplied: compChk.subtotal,
          subtotal: compChk.subtotal, serviceCharge: 0, tax: 0, totalBill: compChk.subtotal,
          paymentMethod: "complimentary",
          staff: staffName, token,
          ncInvoiceNumber: ncInvNum || null,
        });
        // 🆕 COMP bill — SUBTOTAL ONLY, NO SC/GST (comp is tax-free). Best-effort.
        billBestEffort(printBill({
          tableId: "NC", floorLabel: `NC · ${role}`,
          customerName: name.trim(), staff: staffName,
          items: billItems,
          amounts: { subtotal: compChk.subtotal, serviceCharge: 0, cgst: 0, sgst: 0, discount: 0, roundOff: 0, total: compChk.subtotal },
          paymentMethod: "COMPLIMENTARY",
          approvedBy: approvedBy.trim() || undefined,
          notes: ncNote.trim() || undefined,
          // 🆕 2026-07-16 (CA) — print the NC register number on the paper.
          billNumber: ncInvNum || undefined,
          token,
          tabletFloor: ncPrintFloor,
        }));
        due = 0; label = "COMP (FREE)";
      } else if (kind === "ladies") {
        // 🆕 2026-07-07 (Khushi) — LADIES FREE DRINKS. Pure give-away at item
        // price, NO SC/GST, NO ₹1000 cap. One-shot row like COMP (amountDue 0,
        // compApplied = value). NEVER counts in Net/Gross — the NC dashboard
        // shows tonight + running totals from these rows.
        const ncInvNum = await allocateNcInvoiceNumber();
        await createBillDue({
          kind: "ladies",
          customerName: name.trim(),
          customerPhone: phone.replace(/\D/g, ""),
          role: "LADIES", approvedBy: approvedBy.trim(),
          items: docItems,
          amountDue: 0, compApplied: subtotalRaw,
          subtotal: subtotalRaw, serviceCharge: 0, tax: 0, totalBill: subtotalRaw,
          paymentMethod: "complimentary",
          staff: staffName, token,
          ncInvoiceNumber: ncInvNum || null,
        });
        // LADIES bill — SUBTOTAL ONLY, NO SC/GST (free give-away). Best-effort.
        billBestEffort(printBill({
          tableId: "NC", floorLabel: "NC · LADIES",
          customerName: name.trim(), staff: staffName,
          items: billItems,
          amounts: { subtotal: subtotalRaw, serviceCharge: 0, cgst: 0, sgst: 0, discount: 0, roundOff: 0, total: subtotalRaw },
          paymentMethod: "LADIES FREE DRINKS",
          approvedBy: approvedBy.trim() || undefined,
          notes: ncNote.trim() || undefined,
          // 🆕 2026-07-16 (CA) — print the NC register number on the paper.
          billNumber: ncInvNum || undefined,
          token,
          tabletFloor: ncPrintFloor,
        }));
        due = 0; label = "LADIES FREE DRINKS";
      } else if (kind === "owner") {
        // Owner consumption owed at ITEM PRICE, NO tax; waive-off in settle.
        // RUNNING TAB: same owner name → APPEND to the existing open owner tab
        // (txn re-checks kind/status/identity inside the lib) or open a fresh one.
        const res = await upsertOpenOwnerRound(
          { name: name.trim(), phone: phone.replace(/\D/g, ""), approvedBy: approvedBy.trim(), staff: staffName },
          docItems, ncNote.trim(), ownerMatch?.id,
        );
        // 🆕 2026-07-02 (Khushi LIVE) — OWNER bill was NEVER printed (only the
        // KOT). Print THIS round at ITEM PRICE, NO SC/GST (owner owes item
        // value only; waive-off happens in settle). Best-effort, fail-open.
        billBestEffort(printBill({
          tableId: "NC", floorLabel: "NC · OWNER",
          customerName: name.trim(), staff: staffName,
          items: billItems,
          amounts: { subtotal: subtotalRaw, serviceCharge: 0, cgst: 0, sgst: 0, discount: 0, roundOff: 0, total: subtotalRaw },
          paymentMethod: "OWNER — OWED",
          approvedBy: approvedBy.trim() || undefined,
          notes: ncNote.trim() || undefined,
          // 🆕 2026-08-04 (owner) — print the NC register serial (NC2627xxx) on
          // the paper, same as comp/ladies slips. The upsert returns the tab's
          // serial (fresh allocation or the existing tab's number). If
          // allocation ever failed (fail-open), the slip prints token-only.
          billNumber: res.ncInvoiceNumber || undefined,
          token,
          tabletFloor: ncPrintFloor,
        }));
        due = res.amountDue; label = "OWNER — OWED";
      } else {
        // BILL DUE — full SC + GST; append to the matched open running tab or
        // open a fresh one (txn re-checks status==="open" inside the lib).
        // 🆕 2026-07-16 (CA, owner-confirmed) — EVERY BILL DUE punch is a REAL
        // per-round GST invoice (fresh sequential serial, date, GSTIN) — same
        // round-only doctrine as bar wallet bills. Items still accrue on the
        // guest's running tab; the later settlement records the payment ONLY
        // (no invoice at settle — the punch bills ARE the invoices).
        // Serial is allocated BEFORE the upsert: the round is marked
        // punchInvoiced ONLY when a real serial exists. If allocation fails
        // twice, this punch prints a serialless INTERIM slip (excluded from
        // the GST register) and the settle fallback invoices the round at
        // clear time — a sale can never silently vanish from the register.
        let gstSerial = "";
        try { gstSerial = await allocateInvoiceNumber(); } catch { /* retry below */ }
        if (!gstSerial) { try { gstSerial = await allocateInvoiceNumber(); } catch { /* keep "" */ } }
        const res = await upsertOpenBillDueRound(
          { name: name.trim(), phone: phone.replace(/\D/g, ""), role, approvedBy: approvedBy.trim(), staff: staffName },
          docItems, ncNote.trim(), billDueMatch?.id, !!gstSerial,
        );
        due = res.balanceDue;
        label = "BILL DUE — BALANCE";
        // 🆕 BILL DUE bill — NORMAL full bill (10% SC + GST, alcohol exempt) for
        // THIS round's items, same math as a regular bar bill. Best-effort.
        billBestEffort((async () => {
          const printedOk = await printBill({
            tableId: "NC", floorLabel: `NC · ${role}`,
            customerName: name.trim(), staff: staffName,
            items: billItems,
            amounts: { subtotal: chargeBill.subtotal, serviceCharge: chargeBill.serviceCharge, cgst: chargeBill.cgst, sgst: chargeBill.sgst, discount: 0, roundOff: chargeBill.roundOff, total: chargeBill.total },
            paymentMethod: "BILL DUE",
            billNumber: gstSerial || undefined,
            approvedBy: approvedBy.trim() || undefined,
            notes: ncNote.trim() || undefined,
            token,
            tabletFloor: ncPrintFloor,
          });
          // Serial stamped on the tab doc ONLY after a confirmed print — a
          // failed print must not look "invoiced" (audit trail; the round
          // itself is already marked punchInvoiced inside the upsert txn).
          if (printedOk && gstSerial && res.id) void stampBillDueRoundInvoice(res.id, gstSerial);
          return printedOk;
        })());
        // 🆕 2026-12-08 (owner) — itemised BILL DUE notice on WhatsApp (approved
        // template from the operational number), logged on the tab for the
        // Due Payments report. Fire-and-forget — never blocks the punch.
        if (phone.replace(/\D/g, "").length >= 10) {
          void sendBillDueNotice({
            tabId: res.id, phone, guestName: name.trim(), place: "Bar",
            billNo: gstSerial || token || null,
            items: docItems.map((it) => ({ n: it.n, qty: it.qty, p: it.p })),
            subtotal: chargeBill.subtotal, serviceCharge: chargeBill.serviceCharge,
            gst: chargeBill.cgst + chargeBill.sgst, total: chargeBill.total,
            amountDue: due, staff: staffName,
          });
        }
      }
      setBusy(false);
      setLoggedInfo({ due, name: name.trim(), label });
    } catch (e: any) {
      // 🔴 v3.116 — surface the actual error via a big in-app alert so the
      // bartender doesn't miss it on a screen full of items (was tiny red
      // inline text → easy to miss → row lost without anyone noticing).
      const msg = e?.message || "Failed to log NC. Try again.";
      setErr(msg);
      setBusy(false);
      await centeredAlert("⚠️ NC NOT LOGGED", msg, "error", true);
    }
  };

  // ── SUCCESS PANEL ──────────────────────────────────────────────────────
  // 🆕 2026-06-24 (Khushi) — after logging an NC tab we STAY on this page and
  // show a persistent confirmation (no auto-close, no tap-dismissable popup).
  // "LOG ANOTHER NC" resets the form for the next guest; "CANCEL / EXIT" is
  // the explicit way back to BAR/CASHIER.
  if (loggedInfo) {
    return (
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.85)", zIndex: 10000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, fontFamily: "'Space Grotesk',sans-serif" }}>
        <div style={{ width: "100%", maxWidth: 460, background: "#fff", border: "2px solid #000", borderRadius: 18, padding: 28, textAlign: "center", color: "#000" }}>
          <div style={{ fontSize: 54, lineHeight: 1, marginBottom: 10 }}>✅</div>
          <div style={{ fontSize: 24, fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", marginBottom: 8 }}>NC LOGGED</div>
          <div style={{ fontSize: 15, color: "#000", fontWeight: 700, marginBottom: 14 }}>{loggedInfo.name || "Guest"}</div>
          <div style={{ display: "inline-block", background: loggedInfo.due > 0 ? "#FFE9C2" : "#D6F5EF", border: "2px solid #000", borderRadius: 10, padding: "12px 20px", fontSize: 22, fontWeight: 900, fontFamily: "'Space Grotesk', monospace", marginBottom: 22 }}>
            {loggedInfo.due > 0 ? `₹${loggedInfo.due.toLocaleString("en-IN")}` : "FREE"} · {loggedInfo.label || "NC"}
          </div>
          {loggedInfo.billWarn && (
            <div style={{ background: "#FFE9C2", border: "2px solid #000", borderRadius: 10, padding: "10px 14px", fontSize: 13, fontWeight: 900, color: "#000", marginBottom: 18, letterSpacing: 0.3, textTransform: "uppercase" }}>
              ⚠️ BILL DID NOT QUEUE — check tablet internet, KOT is separate. NC is LOGGED.
            </div>
          )}
          <div style={{ display: "flex", gap: 10 }}>
            <button type="button"
              onClick={() => { setName(""); setPhone(""); setApprovedBy(""); setRole("DJ"); setLines([]); setErr(""); setRoleDdOpen(false); setPickSearch(""); setPickGroup(GROUP_ORDER[0] || "spirits"); setTabSearch(""); setLoggedInfo(null); setNcNote(""); setKind("comp"); setKindDdOpen(false); setPickedOpenId(null); }}
              style={{ flex: 1, padding: "15px 12px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900, cursor: "pointer", letterSpacing: 0.4, textTransform: "uppercase" }}>
              ➕ Log Another NC
            </button>
            <button type="button" onClick={onClose}
              style={{ flex: 1, padding: "15px 12px", borderRadius: 10, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900, cursor: "pointer", letterSpacing: 0.4, textTransform: "uppercase" }}>
              ✕ Cancel / Exit
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── PICKER OVERLAY (same modal style as ADD ORDER) ─────────────────────
  if (showPicker) {
    return createPortal(
      <div style={{ position: "fixed", inset: 0, zIndex: 10001, background: "#fff", display: "flex", flexDirection: "column", fontFamily: "'Space Grotesk',sans-serif" }}>
        <div style={{ padding: "14px 16px 12px", background: "#fff", borderBottom: "2px solid #000", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexShrink: 0 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 20, fontWeight: 900, color: "#000", letterSpacing: 0.4, textTransform: "uppercase", lineHeight: 1.15 }}>🎁 NC — ADD ITEMS</div>
            <div style={{ fontSize: 12, color: "#6B6B6B", fontWeight: 700, marginTop: 4, letterSpacing: 0.3, textTransform: "uppercase" }}>{name || "GUEST"} · {role}{staffName ? ` · ${staffName}` : ""}</div>
          </div>
          <button onClick={() => setShowPicker(false)} aria-label="Close menu"
            style={{ padding: "8px 12px", borderRadius: 10, background: "transparent", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5, flexShrink: 0 }}>× DONE</button>
        </div>
      {nyeLive(liveCategories) ? <NyePicker categories={liveCategories} bar add={item=>bumpLine({...item,t:item.t||"drink"},1)}/> : <>
      <SignatureCombos stock={specialStock} add={item=>bumpLine({...item,t:item.t||"drink"},1)} />
        <div style={{ padding: "10px 16px 0", background: "#fff", flexShrink: 0 }}>
          <input value={pickSearch} onChange={(e) => {
              const v = e.target.value; setPickSearch(v);
              // 🆕 2026-06-26 (Khushi) — search spans ALL groups; also jump the
              // highlighted group tab to the first match's group for clarity.
              const q = normLocal(v);
              if (q) {
                const hit = MENU_ITEMS.find((m) => {
                  const gl = (GROUP_LABELS[m.group] || m.group).toLowerCase();
                  const hay = normLocal(`${m.name} ${m.category} ${gl}`);
                  return hay.includes(q);
                });
                if (hit && hit.group !== pickGroup) setPickGroup(hit.group);
              }
            }} placeholder="Search"
            style={{ width: "100%", padding: "12px 14px", borderRadius: 6, background: "transparent", border: "2px solid #000", color: "#000", fontSize: 13, outline: "none", boxSizing: "border-box", marginBottom: 10, textAlign: "center" }} />
          <div style={{ display: "grid", gridTemplateColumns: `repeat(${pickerGroups.length}, 1fr)`, gap: 6, marginBottom: 8 }}>
            {pickerGroups.map((g) => {
              const active = pickGroup === g;
              return (
                <button key={g} onClick={() => setPickGroup(g)}
                  style={{
                    padding: "14px 6px", borderRadius: 4, fontSize: 12, fontWeight: 800, letterSpacing: 1, cursor: "pointer",
                    background: active ? GOLD : "transparent",
                    color: active ? "#000" : "#000",
                    border: "2px solid #000",
                    textTransform: "uppercase",
                  }}>{GROUP_LABELS[g] || g}</button>
              );
            })}
          </div>
          <div style={{ height: 1, background: "#F4F4F0" }} />
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "8px 16px", background: "#fff" }}>
          {pickerItems.length === 0 && (
            <div style={{ textAlign: "center", padding: 30, color: "#6B6B6B", fontSize: 13 }}>No items found</div>
          )}
          {pickerItems.map((item) => {
            const t: "food" | "drink" = item.group === "food" ? "food" : "drink";
            const existing = lineMap[lineKey(item.name, item.price, t)];
            const qty = existing?.qty || 0;
            const showVeg = item.group === "food";
            return (
              <div key={`${item.id}-${item.category}-${item.name}`}
                style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderBottom: "2px solid #000"}}>
                <div style={{ flex: 1, paddingRight: 8, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 16, color: "#000", fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.2, lineHeight: 1.25 }}>
                    {showVeg && (
                      <span style={{ display: "inline-block", width: 12, height: 12, border: "2px solid #000", borderRadius: 2, position: "relative", flexShrink: 0 }}>
                        <span style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: 5, height: 5, borderRadius: "50%", background: item.isVeg ? "#23A094" : "#dc2626" }} />
                      </span>
                    )}
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>
                  </div>
                  <div style={{ fontSize: 14, color: "#6B6B6B", marginTop: 4, fontWeight: 700, lineHeight: 1.2 }}>₹{item.price}</div>
                </div>
                {qty === 0 ? (
                  <button onClick={() => bumpLine({ n: item.name, p: item.price, t }, 1)}
                    style={{ padding: "10px 18px", borderRadius: 6, background: GREEN, border: "2px solid #000", color: "#fff", fontSize: 14, fontWeight: 900, letterSpacing: 0.5, cursor: "pointer", flexShrink: 0 }}>ADD +</button>
                ) : (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    <button onClick={() => bumpLine({ n: item.name, p: item.price, t }, -1)}
                      style={{ width: 34, height: 34, borderRadius: 6, background: RED, border: "2px solid #000", color: "#fff", fontSize: 18, fontWeight: 900, cursor: "pointer", padding: 0 }}>−</button>
                    <span style={{ fontSize: 17, fontWeight: 900, color: "#000", minWidth: 22, textAlign: "center" }}>{qty}</span>
                    <button onClick={() => bumpLine({ n: item.name, p: item.price, t }, 1)}
                      style={{ width: 34, height: 34, borderRadius: 6, background: GREEN, border: "2px solid #000", color: "#fff", fontSize: 18, fontWeight: 900, cursor: "pointer", padding: 0 }}>+</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </>}
        <div style={{ flexShrink: 0, padding: "10px 14px 18px", background: "#fff", borderTop: "2px solid #000"}}>
          <button onClick={() => setShowPicker(false)}
            style={{ width: "100%", padding: "16px 12px", borderRadius: 12, fontSize: 16, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5, textTransform: "uppercase",
              background: GOLD, border: "2px solid #000", color: "#000" }}>
            ✓ DONE · {lines.reduce((s, l) => s + l.qty, 0)} ITEMS · ₹{roundAmt.toLocaleString("en-IN")} {roundWord}
          </button>
        </div>
      </div>,
      document.body,
    );
  }

  // ── REVIEW SCREEN ──────────────────────────────────────────────────────
  return createPortal(
    <div onClick={closeOnBackdrop(onClose)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.85)", zIndex: 10000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ position: "relative", width: "100%", maxWidth: 640, maxHeight: "94vh", overflowY: "auto", background: "#fff", border: "2px solid #000", borderRadius: 18, padding: 26, color: "#000" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18, gap: 10 }}>
          {/* 🆕 2026-06-24 (Khushi) — BACK button (returns to BAR/CASHIER) next
              to the title; CANCEL stays top-right. */}
          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
            <button type="button" onClick={onClose}
              style={{ background: "#fff", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 900, letterSpacing: 0.5, padding: "8px 12px", borderRadius: 6, cursor: "pointer", flexShrink: 0 }}>
              ← BACK
            </button>
            <div style={{ fontSize: 22, fontWeight: 900, color: "#000", letterSpacing: 0.5, textTransform: "uppercase" }}>🎁 NC — NO CHARGE</div>
          </div>
          <button type="button" onClick={onClose}
            style={{ background: "transparent", border: "2px solid #000", color: "#6B6B6B", fontSize: 11, fontWeight: 800, letterSpacing: 1, padding: "8px 14px", borderRadius: 6, cursor: "pointer", flexShrink: 0 }}>
            ✕ CANCEL
          </button>
        </div>
        {/* 🛡 v3.121 — decoy + form-level autocomplete kill browser "Save password?" prompt */}
        <form autoComplete="off" onSubmit={(e) => e.preventDefault()}>
        <div style={{ position: "absolute", left: -9999, top: -9999, opacity: 0, pointerEvents: "none" }} aria-hidden="true">
          <input type="text" name="username" autoComplete="username" tabIndex={-1} />
          <input type="password" name="password" autoComplete="new-password" tabIndex={-1} />
        </div>
        {/* 🆕 2026-06-30 (Khushi) — NC TYPE dropdown (comp / billdue / owner). */}
        <div style={{ marginBottom: 14 }}>
          <label style={{ display: "block", fontSize: 10.5, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6, textTransform: "uppercase" }}>NC Type *</label>
          <button type="button" onClick={() => setKindDdOpen((o) => !o)}
            style={{ width: "100%", boxSizing: "border-box", padding: "13px 14px", borderRadius: 8, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900, cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", letterSpacing: 0.4, textTransform: "uppercase" }}>
            <span>{kind === "comp" ? "🎁 NC COMP — free ≤ ₹1000" : kind === "billdue" ? "🧾 NC BILL DUE — real bill (SC+GST)" : kind === "ladies" ? "💃 LADIES FREE DRINKS — no tax, no limit" : "👑 OWNERS — owed, no tax"}</span>
            <span style={{ fontSize: 11, transform: kindDdOpen ? "rotate(180deg)" : "none", transition: "transform .15s" }}>▼</span>
          </button>
          {kindDdOpen && (
            <div style={{ marginTop: 6, background: "#fff", border: "2px solid #000", borderRadius: 8, overflow: "hidden" }}>
              {([
                { k: "comp" as NcKind, label: "🎁 NC COMP — free give-away, max ₹1000, no tax" },
                { k: "billdue" as NcKind, label: "🧾 NC BILL DUE — full bill (SC+GST), running tab" },
                { k: "owner" as NcKind, label: "👑 OWNERS — owed at item price, waive-off" },
                { k: "ladies" as NcKind, label: "💃 LADIES FREE DRINKS — item price, no tax, NO limit" },
              ]).map((o, idx, arr) => {
                const sel = kind === o.k;
                return (
                  <button key={o.k} type="button"
                    onClick={() => { setKind(o.k); setKindDdOpen(false); setPickedOpenId(null); setTabSearch(""); if (o.k === "owner") setRole("OWNER"); else if (o.k === "ladies") setRole("LADIES"); else if (role === "OWNER" || role === "LADIES") setRole("DJ"); }}
                    style={{ width: "100%", boxSizing: "border-box", textAlign: "left", padding: "12px 14px", background: sel ? "#FF90E8" : "#fff", border: "none", borderBottom: idx < arr.length - 1 ? "1px solid #EEE" : "none", color: "#000", fontSize: 13.5, fontWeight: sel ? 900 : 700, cursor: "pointer" }}>
                    {o.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {/* 🆕 BILL DUE + OWNER — search a person's OPEN running tab; tapping one
            APPENDS this round to it (else a fresh tab opens). Owners merge by
            name the same way Bill Due does. */}
        {(kind === "billdue" || kind === "owner") && (() => {
          const isOwner = kind === "owner";
          const srcList = isOwner ? openOwners : openBillDue;
          const q = tabSearch.trim().toLowerCase();
          const qDigits = tabSearch.replace(/\D/g, "");
          const matches = q.length > 0
            ? srcList.filter((r) =>
                (r.customerName || "").toLowerCase().includes(q) ||
                (qDigits.length >= 3 && _digits(r.customerPhone || "").includes(qDigits)))
            : srcList.slice(0, 8);
          const dueOf = (r: BillDueDoc) =>
            isOwner ? (r.amountDue || 0) : (typeof r.balanceDue === "number" ? r.balanceDue : (r.amountDue || 0));
          return (
            <div style={{ marginBottom: 14 }}>
              <label style={{ display: "block", fontSize: 10.5, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6, textTransform: "uppercase" }}>{isOwner ? `👑 Open Owner Tabs (${openOwners.length})` : `🔍 Open Bill-Due Tabs (${openBillDue.length})`}</label>
              <input value={tabSearch} onChange={(e) => setTabSearch(e.target.value)} placeholder={isOwner ? "Search an open owner by name or phone…" : "Search an open bill-due person by name or phone…"}
                name="hod-nc-tabsearch" autoComplete="off" data-lpignore="true" data-1p-ignore="" data-form-type="other"
                style={{ width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 600 }} />
              {(matches.length > 0 || q.length > 0) && (
                <div style={{ marginTop: 6, background: "#fff", border: "2px solid #000", borderRadius: 8, overflow: "hidden", maxHeight: 220, overflowY: "auto" }}>
                  {matches.length === 0 ? (
                    <div style={{ padding: "12px 14px", fontSize: 13, fontWeight: 700, color: "#6B6B6B" }}>
                      {isOwner
                        ? `No open owner tab for "${tabSearch.trim()}" — fill the form to start a new one.`
                        : `No open bill-due tab for "${tabSearch.trim()}" — fill the form to start a new one.`}
                    </div>
                  ) : matches.map((r, idx) => {
                    const picked = pickedOpenId === r.id;
                    return (
                      <button key={r.id || `${r.customerName}-${idx}`} type="button"
                        onClick={() => {
                          setPickedOpenId(r.id || null);
                          setName(r.customerName || "");
                          setPhone(r.customerPhone || "");
                          setRole(((r.role as NcRole) || "DJ"));
                          setApprovedBy(r.approvedBy || "");
                          setTabSearch("");
                        }}
                        style={{ width: "100%", boxSizing: "border-box", textAlign: "left", padding: "11px 14px", background: picked ? "#FF90E8" : "#fff", border: "none", borderBottom: idx < matches.length - 1 ? "1px solid #EEE" : "none", color: "#000", fontSize: 14, fontWeight: 700, cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                        <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {(r.customerName || "GUEST").toUpperCase()}
                          <span style={{ color: "#6B6B6B", fontWeight: 600 }}> · {r.role || "—"}{r.customerPhone ? ` · ${_digits(r.customerPhone)}` : ""}</span>
                        </span>
                        <span style={{ flexShrink: 0, fontFamily: "'Space Grotesk', monospace", fontWeight: 900, color: "#000" }}>₹{dueOf(r).toLocaleString("en-IN")}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 14 }}>
          <div>
            <label style={{ display: "block", fontSize: 10.5, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6, textTransform: "uppercase" }}>Guest Name *</label>
            <input value={name} onChange={(e) => setName(e.target.value)} name="hod-nc-guest" autoComplete="off" data-lpignore="true" data-1p-ignore="" data-form-type="other"
              style={{ width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 8, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 600 }} />
          </div>
          <div>
            <label style={{ display: "block", fontSize: 10.5, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6, textTransform: "uppercase" }}>{kind === "billdue" ? "Phone (10 digits) * compulsory" : "Phone (10 digits)"}</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" name="hod-nc-phone" autoComplete="off" data-lpignore="true" data-1p-ignore="" data-form-type="other"
              style={{ width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 8, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 600 }} />
          </div>
          {kind !== "owner" && kind !== "ladies" && (
          <div>
            <label style={{ display: "block", fontSize: 10.5, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6, textTransform: "uppercase" }}>Role</label>
            {/* 🆕 2026-06-24 (Khushi) — native browser <select> REPLACED with an
                in-app Gumroad dropdown (white card, 2px black border, pink
                selected row). Inline-expanding so it can never be clipped by
                the scrollable modal. */}
            <button type="button" onClick={() => setRoleDdOpen((o) => !o)}
              style={{ width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 8, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 800, cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span>{role}</span>
              <span style={{ fontSize: 11, transform: roleDdOpen ? "rotate(180deg)" : "none", transition: "transform .15s" }}>▼</span>
            </button>
            {roleDdOpen && (
              <div style={{ marginTop: 6, background: "#fff", border: "2px solid #000", borderRadius: 8, overflow: "hidden" }}>
                {(["DJ","INFLUENCER","PROMOTER","MANAGER","OWNER","OTHER"] as NcRole[]).map((r, idx, arr) => {
                  const sel = role === r;
                  return (
                    <button key={r} type="button" onClick={() => { setRole(r); setRoleDdOpen(false); }}
                      style={{ width: "100%", boxSizing: "border-box", textAlign: "left", padding: "11px 14px", background: sel ? "#FF90E8" : "#fff", border: "none", borderBottom: idx < arr.length - 1 ? "1px solid #EEE" : "none", color: "#000", fontSize: 14, fontWeight: sel ? 900 : 700, cursor: "pointer" }}>
                      {r}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          )}
          <div>
            <label style={{ display: "block", fontSize: 10.5, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6, textTransform: "uppercase" }}>Approved By *</label>
            <input value={approvedBy} onChange={(e) => setApprovedBy(e.target.value)} name="hod-nc-approver" autoComplete="off" data-lpignore="true" data-1p-ignore="" data-form-type="other"
              style={{ width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 8, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 600 }} />
          </div>
        </div>

        {((kind === "billdue" && billDueMatch) || (kind === "owner" && ownerMatch)) && (() => {
          // 🆕 2026-06-30 — TAPPABLE banner: this round APPENDS to the matched
          // open running tab (Bill Due balance OR Owner owed). Shows the carried
          // amount + approver.
          const m = (kind === "owner" ? ownerMatch : billDueMatch)!;
          const amt = kind === "owner" ? ownerMatchOwed : matchBalance;
          const word = kind === "owner" ? "OWED" : "BALANCE";
          return (
            <button type="button" onClick={() => setShowPicker(true)}
              style={{ width: "100%", textAlign: "left", background: "#23A094", border: "2px solid #000", borderRadius: 8, padding: "10px 12px", marginBottom: 10, fontSize: 12, color: "#fff", fontWeight: 700, letterSpacing: 0.3, cursor: "pointer" }}>
              ➕ ADDING TO {((m.customerName || name).trim() || "THIS GUEST").toUpperCase()}'S OPEN TAB · {word} ₹{amt.toLocaleString("en-IN")}{m.approvedBy ? ` · APPROVED BY ${m.approvedBy.toUpperCase()}` : ""}
              <span style={{ display: "block", marginTop: 5, fontSize: 12, fontWeight: 900, letterSpacing: 0.5 }}>👉 TAP TO ADD ITEMS</span>
            </button>
          );
        })()}
        <button type="button" onClick={() => setShowPicker(true)}
          style={{ width: "100%", padding: "14px 12px", borderRadius: 10, marginBottom: 10, background: GOLD, border: "2px solid #000", color: "#000", fontSize: 14, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5, textTransform: "uppercase" }}>
          + ADD ITEMS FROM MENU
        </button>

        {lines.length > 0 && (
          // 🆕 2026-06-30 (Khushi) — Gumroad-style BILL TABLE for THIS ROUND's
          // items only. With the new cross-day running-tab model, prior rounds
          // live on the open billDue doc (shown via the BALANCE line in the
          // breakdown), so this list shows just the items being added now.
          <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 8, marginBottom: 10, overflow: "hidden" }}>
            {lines.map((it) => {
              const key = lineKey(it.n, it.p, it.t);
              return (
                <div key={key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 12px", borderBottom: "1px solid #000", fontSize: 15 }}>
                  <span style={{ color: "#000", fontWeight: 700, display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                    <span>{it.t === "food" ? "🍴" : "🍸"} {it.qty}× {it.n}</span>
                    {((kind === "billdue" && billDueMatch) || (kind === "owner" && ownerMatch)) && (
                      <span style={{ fontSize: 9.5, fontWeight: 900, letterSpacing: 0.6, color: "#000", background: "#FF90E8", border: "1px solid #000", borderRadius: 4, padding: "1px 5px" }}>NEW</span>
                    )}
                  </span>
                  <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <span style={{ color: "#000", fontWeight: 800, fontFamily: "'Space Grotesk', monospace" }}>₹{(it.p * it.qty).toLocaleString("en-IN")}</span>
                    <button onClick={() => removeLine(key)}
                      title="Remove this line"
                      style={{ background: "transparent", border: "none", color: "#FF5733", cursor: "pointer", fontSize: 20, fontWeight: 900, lineHeight: 1 }}>×</button>
                  </span>
                </div>
              );
            })}
            {/* 🆕 2026-06-30 (Khushi) — KIND-AWARE breakdown.
                COMP  → SUBTOTAL, COMP (free, cap ₹1000), any OVER-CAP block.
                OWNER → SUBTOTAL = OWED (no SC/GST).
                BILLDUE → SUBTOTAL → SC → CGST → SGST → THIS ROUND, plus the
                running BALANCE when appending to an open tab. */}
            {kind === "comp" && (<>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 12px", borderBottom: "1px solid #E0E0DA", fontSize: 12, color: "#555", fontWeight: 600 }}>
                <span>SUBTOTAL (item value)</span><span style={{ fontFamily: "'Space Grotesk', monospace", fontWeight: 700 }}>₹{subtotalRaw.toLocaleString("en-IN")}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "13px 12px", fontSize: 18, fontWeight: 900, color: "#000", background: compChk.over > 0 ? "#FFD2C2" : "#D6F5EF" }}>
                <span>🎁 COMP (FREE — cap ₹{NC_COMP_CAP.toLocaleString("en-IN")})</span>
                <span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{compChk.subtotal.toLocaleString("en-IN")}</span>
              </div>
              {compChk.over > 0 && (
                <div style={{ display: "flex", justifyContent: "space-between", padding: "11px 12px", fontSize: 13, fontWeight: 800, color: "#7A1500", background: "#FFD2C2", borderTop: "2px solid #000" }}>
                  <span>⚠️ OVER CAP — cannot comp</span>
                  <span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{compChk.over.toLocaleString("en-IN")} extra</span>
                </div>
              )}
            </>)}
            {kind === "ladies" && (
              <div style={{ display: "flex", justifyContent: "space-between", padding: "13px 12px", fontSize: 18, fontWeight: 900, color: "#000", background: "#FFD6F2" }}>
                <span>💃 LADIES FREE (no tax, no limit)</span>
                <span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{subtotalRaw.toLocaleString("en-IN")}</span>
              </div>
            )}
            {kind === "owner" && (<>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "13px 12px", fontSize: 18, fontWeight: 900, color: "#000", background: "#FFE9C2" }}>
                <span>👑 {ownerMatch ? "THIS ROUND OWED" : "OWNER OWED (no tax)"}</span>
                <span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{subtotalRaw.toLocaleString("en-IN")}</span>
              </div>
              {ownerMatch && (
                <div style={{ display: "flex", justifyContent: "space-between", padding: "13px 12px", fontSize: 18, fontWeight: 900, color: "#fff", background: "#23A094", borderTop: "2px solid #000" }}>
                  <span>🧾 NEW TOTAL OWED</span>
                  <span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{newOwnerOwed.toLocaleString("en-IN")}</span>
                </div>
              )}
            </>)}
            {kind === "billdue" && (<>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 12px", borderBottom: "1px solid #E0E0DA", fontSize: 12, color: "#555", fontWeight: 600 }}>
                <span>SUBTOTAL (item value)</span><span style={{ fontFamily: "'Space Grotesk', monospace", fontWeight: 700 }}>₹{chargeBill.subtotal.toLocaleString("en-IN")}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 12px", borderBottom: "1px solid #E0E0DA", fontSize: 12, color: "#555", fontWeight: 600 }}>
                <span>SERVICE CHARGE (10%)</span><span style={{ fontFamily: "'Space Grotesk', monospace", fontWeight: 700 }}>₹{chargeBill.serviceCharge.toLocaleString("en-IN")}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 12px", borderBottom: "1px solid #E0E0DA", fontSize: 12, color: "#555", fontWeight: 600 }}>
                <span>CGST</span><span style={{ fontFamily: "'Space Grotesk', monospace", fontWeight: 700 }}>₹{chargeBill.cgst.toLocaleString("en-IN")}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 12px", borderBottom: "2px solid #000", fontSize: 12, color: "#555", fontWeight: 600 }}>
                <span>SGST</span><span style={{ fontFamily: "'Space Grotesk', monospace", fontWeight: 700 }}>₹{chargeBill.sgst.toLocaleString("en-IN")}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "13px 12px", fontSize: 18, fontWeight: 900, color: "#000", background: "#FFE9C2" }}>
                <span>💸 THIS ROUND</span>
                <span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{chargeBill.total.toLocaleString("en-IN")}</span>
              </div>
              {billDueMatch && (
                <div style={{ display: "flex", justifyContent: "space-between", padding: "11px 12px", fontSize: 14, fontWeight: 900, color: "#000", background: "#FCEFCB", borderTop: "2px solid #000" }}>
                  <span>🧾 NEW TAB BALANCE</span>
                  <span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{newBalance.toLocaleString("en-IN")}</span>
                </div>
              )}
            </>)}
          </div>
        )}

        {lines.length > 0 && (
          <textarea
            value={ncNote}
            onChange={(e) => setNcNote(e.target.value)}
            rows={2}
            placeholder="📝 Kitchen note for this round (e.g. make it spicy)"
            style={{ width: "100%", boxSizing: "border-box", padding: "11px 12px", borderRadius: 10, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 13, fontWeight: 700, resize: "vertical", outline: "none", marginBottom: 10, fontFamily: "'Space Grotesk', sans-serif" }}
          />
        )}
        {err && <div style={{ fontSize: 12, color: "#FF5733", marginBottom: 10 }}>{err}</div>}
        <button type="button" onClick={submit} disabled={busy}
          style={{ width: "100%", padding: "16px 12px", borderRadius: 10, background: GOLD, border: "2px solid #000", color: "#000", fontSize: 15, fontWeight: 900, cursor: busy ? "wait" : "pointer", letterSpacing: 0.6, textTransform: "uppercase" }}>
          {busy ? "LOGGING…" : kind === "comp" ? "🖨 PRINT KOT + LOG COMP (MGR PIN)" : kind === "owner" ? "🖨 PRINT KOT + LOG OWNER (MGR PIN)" : kind === "ladies" ? "🖨 PRINT KOT + LOG LADIES FREE (MGR PIN)" : "🖨 PRINT KOT + ADD TO BILL DUE (MGR PIN)"}
        </button>
        </form>

        {/* 🆕 v3.128 — BUSY OVERLAY. Covers the NC modal body during the
            Firestore write so nothing red (BILL DUE ₹, × remove buttons,
            prior-comp banner) can flash between the PIN prompt closing and
            the success popup opening. */}
        {busy && (
          <div style={{
            position: "absolute", inset: 0, background: "#fff", borderRadius: 18,
            display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, zIndex: 5,
          }}>
            <div style={{ width: 44, height: 44, border: "2px solid #000", borderTopColor: "#000", borderRadius: "50%", animation: "ncSpin 0.8s linear infinite" }} />
            <div style={{ fontFamily: "'Playfair Display', serif", fontSize: 22, fontWeight: 900, color: "#000", letterSpacing: 0.5 }}>LOGGING NC…</div>
            <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 0.5, textTransform: "uppercase" }}>Printing KOT · writing ledger</div>
            <style>{`@keyframes ncSpin { to { transform: rotate(360deg); } }`}</style>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

// ─────────────────────────────────────────────────────────────────────
// 🆕 2026-05-26 (Khushi big-night batch) — BILL DUE MODAL.
// Scrolling list of TONIGHT's open NC ledger rows. Each row shows guest
// name, role, amount due, items, and a "MARK CLEARED" button (Manager
// PIN gate). Cleared rows fade to bottom for one night, then drop off
// after operational-night rollover (subscribeBillDue is night-scoped).
// ─────────────────────────────────────────────────────────────────────
function BillDueModal({ rows, staffName, onClose }: { rows: BillDueDoc[]; staffName: string; onClose: () => void }) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // NC tabs have no table id. Capture the selector's validated floor so every
  // interim and settlement bill stays on the cashier's chosen printer instead
  // of relying on printBill's legacy null-floor fallback.
  const ncPrintFloor: TabletFloor = normalizeBarPrintFloor(getTabletFloor());
  // 🔴 v3.117 — clean comps (₹0 due) NEVER need settlement, so they don't
  // belong in BILL DUE at all. Filter them out at the view layer (the
  // ledger row still exists for audit, just not surfaced as "to clear").
  // 🆕 2026-06-30 (Khushi NC rework) — the legacy grouped table only handles
  // OLD comp+overage rows (no `kind`). The 3 new NC kinds render separately:
  //   • billdue → persistent running tab, PARTIAL payments (incl Salary)
  //   • owner   → item-price owed, WAIVE-OFF button
  //   • comp    → free (amountDue 0) → never needs settlement, lives only in the dashboard
  const open = rows.filter((r) => r.status === "open" && (r.amountDue || 0) > 0 && !r.kind);
  const cleared = rows.filter((r) => r.status !== "open" && (r.amountDue || 0) > 0 && !r.kind);
  const billdueRows = rows
    // 🆕 2026-07-01 (Khushi) — CAPTAIN staff friends & family tabs (staffEmployeeId
    // set) are settled from Captain mode's own "CAPTAIN BILL DUE" tab, NOT here.
    // Exclude them so the bar/cashier NC list only shows guest running tabs.
    .filter((r) => r.kind === "billdue" && r.status === "open" && !r.staffEmployeeId && (r.balanceDue ?? r.amountDue ?? 0) > 0.5)
    .sort((a, b) => (b.lastRoundNight || "").localeCompare(a.lastRoundNight || ""));
  const ownerRows = rows
    .filter((r) => r.kind === "owner" && r.status === "open" && !r.waived && (r.amountDue ?? 0) > 0)
    .sort((a, b) => (b.operationalNight || "").localeCompare(a.operationalNight || ""));
  const totalBillDue = billdueRows.reduce((s, r) => s + (r.balanceDue ?? r.amountDue ?? 0), 0);
  const totalOwner = ownerRows.reduce((s, r) => s + (r.amountDue ?? 0), 0);
  // 🆕 2026-06-24 (Khushi) — totalOpen is derived from the grouped (tax-inclusive)
  // dues below so the header KPI exactly matches the sum of every group's BILL DUE.
  // (Defined after `groups` so legacy rows recomputed there are reflected here.)

  // 🆕 v3.120 — GROUP open rows by phone (same guest = one row). Falls
  // back to name+role when phone missing. ONE MARK CLEARED button per
  // guest clears every tab in the group atomically.
  type Group = {
    key: string;
    ids: string[];
    customerName: string;
    customerPhone: string;
    role: NcRole;
    tokens: string[];
    approvedBys: string[];
    staffs: string[];
    items: BillDueItem[];
    amountDue: number;
    totalBill: number;
    compValue: number;
    // 🆕 2026-06-24 (Khushi) — tax breakdown so the settle modal shows SC + GST.
    subtotal: number;
    serviceCharge: number;
    tax: number;
    perRowDue: Record<string, number>;
  };
  const groups: Group[] = (() => {
    const m = new Map<string, Group>();
    for (const r of open) {
      const cleanPhone = (r.customerPhone || "").replace(/\D/g, "");
      const key = cleanPhone.length >= 10 ? cleanPhone : `name:${r.customerName}|${r.role}`;
      let g = m.get(key);
      if (!g) {
        g = { key, ids: [], customerName: r.customerName, customerPhone: r.customerPhone, role: r.role, tokens: [], approvedBys: [], staffs: [], items: [], amountDue: 0, totalBill: 0, compValue: 0, subtotal: 0, serviceCharge: 0, tax: 0, perRowDue: {} };
        m.set(key, g);
      }
      if (r.token && !g.tokens.includes(r.token)) g.tokens.push(r.token);
      if (r.approvedBy && !g.approvedBys.includes(r.approvedBy)) g.approvedBys.push(r.approvedBy);
      if (r.staff && !g.staffs.includes(r.staff)) g.staffs.push(r.staff);
      g.items.push(...(r.items || []));
      // 🆕 2026-06-24 (Khushi) — tax-INCLUSIVE per-row bill. New rows persist the
      // full tax breakdown (totalBill/subtotal/serviceCharge/tax/amountDue);
      // legacy same-night rows (raw, pre-v3.388, no totalBill) are recomputed
      // ENTIRELY via the shared NC bill engine — including amountDue/comp — so
      // the displayed breakdown and the collected BILL DUE are ALWAYS the same
      // number (display==collected). This retroactively applies SC + GST to any
      // NC tab still open across the deploy; that set is tiny (only tabs open at
      // the exact flip) and matches the intent to collect tax on every NC tab.
      const hasTax = typeof r.totalBill === "number";
      const rb = hasTax ? null : computeNcBill(r.items || []);
      const rTotalBill = hasTax ? (r.totalBill || 0) : rb!.totalBill;
      const rComp = hasTax ? (typeof r.compApplied === "number" ? r.compApplied : 0) : rb!.compApplied;
      const rDue = hasTax ? (typeof r.amountDue === "number" ? r.amountDue : Math.max(0, rTotalBill - rComp)) : rb!.amountDue;
      g.amountDue += rDue;
      g.totalBill += rTotalBill;
      g.compValue += rComp;
      g.subtotal += hasTax ? (r.subtotal || 0) : rb!.subtotal;
      g.serviceCharge += hasTax ? (r.serviceCharge || 0) : rb!.serviceCharge;
      g.tax += hasTax ? (r.tax || 0) : rb!.gst;
      if (r.id) { g.ids.push(r.id); g.perRowDue[r.id] = rDue; }
    }
    return Array.from(m.values());
  })();
  const totalOpen = groups.reduce((s, g) => s + g.amountDue, 0) + totalBillDue + totalOwner;
  const openCount = open.length + billdueRows.length + ownerRows.length;

  // 🆕 2026-06-30 (Khushi NC rework) — NC BILL DUE partial-payment panel +
  // OWNER waive-off. `payTarget` holds the billdue tab being settled; the
  // operator types a partial (or full) amount and picks a method incl SALARY.
  const [payTarget, setPayTarget] = useState<BillDueDoc | null>(null);
  const [payAmt, setPayAmt] = useState<string>("");
  const [payMethod, setPayMethod] = useState<NcPaymentMethod | null>(null);

  // 🆕 2026-05-27 v3.115 — payment method captured at settlement so the
  // morning Reports tab can split NC RECOVERED (cash/upi/card) vs NC
  // WAIVED (manager wrote off). `pendingClear` holds the group mid-flow.
  // 🆕 v3.120 — discount picker now lives in the inline panel; ≤50 is
  // bartender-only, >50 needs Manager PIN. WAIVE always needs PIN.
  const [pendingClear, setPendingClear] = useState<Group | null>(null);
  const [discPct, setDiscPct] = useState<number>(0);
  const [discInput, setDiscInput] = useState<string>("0");
  // 🆕 v3.126 — two-step settlement: tap a payment method to SELECT it (live
  // highlight), then a single CONFIRM "SETTLE BILL" button triggers the
  // PIN/clear flow. Prevents accidental settles from a stray tap.
  const [selectedMethod, setSelectedMethod] = useState<NcPaymentMethod | null>(null);
  // 🆕 v3.131 — internal two-tab toggle ("OPEN" vs "NC REPORTS / HISTORY")
  // inside this same modal. Khushi wanted the cleared transaction history
  // accessible from inside BILL DUE, not as a separate top-level button.
  const [tab, setTab] = useState<"open" | "history">("open");
  const [expandedClearedId, setExpandedClearedId] = useState<string | null>(null);
  const tsOf = (r: BillDueDoc): number => {
    if (r.clearedAt) { const t = Date.parse(r.clearedAt); if (!isNaN(t)) return t; }
    if (r.createdAt && typeof (r.createdAt as any).seconds === "number") return (r.createdAt as any).seconds * 1000;
    return 0;
  };
  const fmtTime = (r: BillDueDoc): string => {
    const t = tsOf(r);
    return t ? new Date(t).toLocaleString("en-IN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "short" }) : "—";
  };
  const allHistory = [...rows].sort((a, b) => tsOf(b) - tsOf(a));
  const clearedAll = allHistory.filter((r) => r.status !== "open");
  // 🔴 v3.131 architect fix — RECOVERED must include legacy cleared rows that
  // were written before paymentMethod was added (v3.114 and earlier). Treat
  // ANY non-waived cleared row as recovered; only paymentMethod === "waived"
  // is genuinely written off.
  const totalRecovered = clearedAll
    .filter((r) => r.paymentMethod !== "waived")
    .reduce((s, r) => s + (typeof r.finalAmount === "number" ? r.finalAmount : (r.amountDue || 0)), 0);
  const totalWaived = clearedAll
    .filter((r) => r.paymentMethod === "waived")
    .reduce((s, r) => s + (r.amountDue || 0), 0);

  const openPanel = (g: Group) => { setPendingClear(g); setDiscPct(0); setDiscInput("0"); setSelectedMethod(null); };
  // 🆕 v3.126 — live discount: typing the % immediately recomputes the breakdown.
  // Empty input → 0%. Clamp to 0–100.
  const onDiscChange = (v: string) => {
    setDiscInput(v);
    const raw = v.trim();
    const n = raw === "" ? 0 : Math.max(0, Math.min(50, parseInt(raw, 10) || 0));
    setDiscPct(n);
  };
  const applyDiscount = () => {
    const n = Math.max(0, Math.min(50, parseInt(discInput, 10) || 0));
    setDiscPct(n);
    setDiscInput(String(n));
  };

  // 🆕 2026-06-30 (Khushi NC rework) — open the NC BILL DUE pay panel for a tab.
  const openPay = (r: BillDueDoc) => {
    setPayTarget(r);
    setPayAmt(String(Math.round(r.balanceDue ?? r.amountDue ?? 0)));
    setPayMethod(null);
  };

  // 🆕 2026-06-30 — take a PARTIAL (or full) payment on an NC BILL DUE tab.
  // Manager-PIN gated (fail-open OTP→PIN like every other NC money action).
  // Partial = balance carries; full = tab auto-clears (handled in addBillDuePayment).
  const takeBillDuePayment = async (r: BillDueDoc, amountInput: number, method: NcPaymentMethod) => {
    if (!r.id) return;
    if (busyKey) return;
    const bal = r.balanceDue ?? r.amountDue ?? 0;
    const amt = Math.max(0, Math.min(amountInput, bal));
    if (amt <= 0) { await centeredAlert("ENTER AMOUNT", "Type how much the guest is paying.", "error", true); return; }
    const ok = await requireBarManagerApproval(
      `NC BILL DUE — collect ₹${amt.toLocaleString("en-IN")} (${method.toUpperCase()}) from ${r.customerName || "guest"} · balance ₹${bal.toLocaleString("en-IN")}`,
      { by: staffName, tableId: `nc-${r.id}`, amount: Math.round(amt) },
    );
    if (!ok) return;
    setBusyKey(r.id);
    setPayTarget(null);
    try {
      const res = await addBillDuePayment(r.id, amt, method, staffName);
      if (!res.ok) { await centeredAlert("FAILED", "Could not record payment. Try again.", "error", true); }
      else {
        const left = res.balanceDue ?? 0;
        // 🆕 2026-07-16 v2 (CA, owner-confirmed) — settlement records the
        // payment ONLY. No invoice is printed here: every BILL DUE punch now
        // prints its own real per-round GST invoice at punch time (see the
        // punch flow), so the invoices already exist when the tab clears.
        // LEGACY FALLBACK: rounds punched BEFORE the flip have only serialless
        // interim slips (excluded from the register) — on full clear, those
        // rounds still get THE settle invoice so the sale enters the register.
        // Post-flip rounds carry `punchInvoiced: true` (set inside the upsert
        // transaction at punch time) and are NEVER re-billed here, even if the
        // fire-and-forget serial stamp was lost — no double-count path.
        if (left <= 0.5) {
          try {
            const rounds = r.rounds || [];
            const uninvoicedRounds = rounds.filter((rd) => !rd.punchInvoiced);
            const uninvoicedItems: BillDueItem[] =
              rounds.length > 0
                ? uninvoicedRounds.flatMap((rd) => rd.items || [])
                : (r.items || []); // ancient docs without rounds[] = pure pre-flip
            if (uninvoicedItems.length > 0) {
              let gstSerial = await allocateInvoiceNumber();
              if (!gstSerial) { try { gstSerial = await allocateInvoiceNumber(); } catch { /* keep "" */ } }
              const fullTab = rounds.length === 0 || uninvoicedRounds.length === rounds.length;
              // Whole-tab legacy clear → authoritative stored totals (2-decimal,
              // set by the NC bill engine); hybrid (some rounds already
              // invoiced) → same engine math over just the uninvoiced rounds.
              const cb = fullTab ? null : computeChargeBill(uninvoicedItems);
              const sub = fullTab ? (r.subtotal || 0) : cb!.subtotal;
              const sc = fullTab ? (r.serviceCharge || 0) : cb!.serviceCharge;
              const gst = fullTab ? (r.tax || 0) : cb!.cgst + cb!.sgst;
              const tb = fullTab ? (typeof r.totalBill === "number" ? r.totalBill : sub + sc + gst) : cb!.total;
              const roundOff = fullTab ? tb - (sub + sc + gst) : cb!.roundOff;
              // Method-wise tender split: every prior partial payment + this one
              // (only meaningful when the invoice covers the whole tab).
              const tenderMap = new Map<string, number>();
              const mk = method.toUpperCase();
              if (fullTab) {
                for (const p of r.payments || []) {
                  const k = String(p.method || "cash").toUpperCase();
                  tenderMap.set(k, (tenderMap.get(k) || 0) + (Number(p.amount) || 0));
                }
                tenderMap.set(mk, (tenderMap.get(mk) || 0) + (res.applied ?? amt));
              } else {
                tenderMap.set(mk, tb);
              }
              const tenders = Array.from(tenderMap, ([m, a]) => ({ method: m, amount: Math.round(a * 100) / 100 }));
              await printBill({
                tableId: "NC", floorLabel: `NC · ${r.role || "GUEST"}`,
                customerName: r.customerName || "Guest", staff: staffName,
                items: uninvoicedItems.map((it) => ({ n: it.n, p: it.p, qty: it.qty, t: it.t })),
                amounts: { subtotal: sub, serviceCharge: sc, cgst: gst / 2, sgst: gst / 2, discount: 0, roundOff, total: tb },
                paymentMethod: tenders.length > 1 ? "SPLIT" : mk,
                tenders,
                billNumber: gstSerial || `NC-${r.token || (r.customerName || "GUEST").slice(0, 4).toUpperCase()}`,
                token: r.token || undefined,
                tabletFloor: ncPrintFloor,
              });
            }
          } catch { /* fail-open — payment already recorded */ }
        }
        await centeredAlert(
          left <= 0.5 ? "✅ TAB CLEARED" : "✅ PAYMENT TAKEN",
          left <= 0.5
            ? `${r.customerName || "Guest"} fully settled (${method.toUpperCase()}).`
            : `Collected ₹${(res.applied ?? amt).toLocaleString("en-IN")} (${method.toUpperCase()}). Balance ₹${left.toLocaleString("en-IN")} carries.`,
          "success", true,
        );
      }
    } catch (e: any) {
      await centeredAlert("FAILED", e?.message || "Could not record payment.", "error", true);
    }
    setBusyKey(null);
  };

  // 🆕 2026-06-30 — OWNER consumption WAIVE-OFF (zero it). Manager-PIN gated.
  const doWaiveOwner = async (r: BillDueDoc) => {
    if (!r.id) return;
    if (busyKey) return;
    const owed = r.amountDue ?? 0;
    const ok = await requireBarManagerApproval(
      `WAIVE OFF owner consumption ₹${owed.toLocaleString("en-IN")} for ${r.customerName || "owner"}`,
      { by: staffName, tableId: `nc-${r.id}`, amount: Math.round(owed) },
    );
    if (!ok) return;
    setBusyKey(r.id);
    try {
      await waiveOwnerBillDue(r.id, staffName);
      await centeredAlert("🕊 WAIVED OFF", `${r.customerName || "Owner"} consumption written off.`, "success", true);
    } catch (e: any) {
      await centeredAlert("FAILED", e?.message || "Could not waive off.", "error", true);
    }
    setBusyKey(null);
  };

  const finalizeClear = async (g: Group, method: NcPaymentMethod) => {
    if (!g.ids.length) return;
    if (busyKey) return; // 🔴 v3.115 (architect fix) — hard re-entry guard.
    const effPct = method === "waived" ? 100 : Math.max(0, Math.min(50, discPct));
    const needPin = method === "waived" || effPct > 0;
    const finalAmt = Math.round(g.amountDue * (1 - effPct / 100));
    const verb = method === "waived" ? "WAIVE" : "SETTLE BILL";
    if (needPin) {
      const reason = method === "waived"
        ? `WRITE-OFF ₹${g.amountDue.toLocaleString("en-IN")} for ${g.customerName}`
        : `${effPct}% DISCOUNT on ₹${g.amountDue.toLocaleString("en-IN")} → collect ₹${finalAmt.toLocaleString("en-IN")} (${method.toUpperCase()}) for ${g.customerName}`;
      const promptLabel = method === "waived" ? "WAIVE PIN" : "Manager PIN";
      // WAIVE and discounts require manager approval.
      // Validate IN-PLACE so a wrong PIN shows "INCORRECT PIN" inside the prompt
      // (it stays open); the prompt only resolves on the correct PIN or Cancel.
      const pin = await centeredPinPrompt(
        `${promptLabel} to ${verb}. ${reason}.`,
        true,
        async (entered) =>
          method === "waived"
            ? await checkManagerPin(entered)
            : await checkManagerPin(entered),
      );
      if (!pin) return; // cancelled → bill stays OPEN
    }
    setBusyKey(g.key);
    setPendingClear(null);
    try {
      for (const id of g.ids) {
        const rowDue = g.perRowDue[id] || 0;
        const rowFinal = Math.round(rowDue * (1 - effPct / 100));
        await clearBillDue(id, staffName, method, effPct, rowFinal);
      }
      // 🆕 2026-06-25 (Khushi) — PRINT THE BILL at settlement. The single
      // "PRINT NC KOT" button only prints the kitchen chit; the guest's
      // PRICED receipt is printed HERE, once comp + any settle discount /
      // waive AND the payment method are final (so the paper matches what
      // was actually collected). Best-effort + own try/catch → a printer
      // error must NEVER block a settle (fail-open, house rule). Amounts
      // mirror the BILL DUE panel: SUBTOTAL + 10% SC + GST = TOTAL BILL; the
      // ₹1000 comp and any settle discount are folded into ONE `discount`
      // line (= totalBill − finalAmt) so the printed lines always reconcile
      // to the amount collected (finalAmt). NC tabs have no floor/table, so
      // printBill defaults the printer to the bartender's saved tablet floor.
      try {
        const cgst = g.tax / 2;
        const sgst = g.tax / 2;
        const billDiscount = Math.max(0, g.totalBill - finalAmt);
        // roundOff absorbs the residual between the INTEGER grand total
        // (g.totalBill, row-level rounded) and the DECIMAL components
        // (subtotal + SC + GST), so the printed line-items always reconcile
        // exactly: subtotal + SC + cgst + sgst − discount + roundOff === total.
        const roundOff = g.totalBill - (g.subtotal + g.serviceCharge + g.tax);
        // 🆕 2026-07-16 (CA) — BILL DUE settle bill is THE tax invoice for the
        // whole tab (all rounds), so it gets a REAL sequential GST serial from
        // the same counter as every captain/bar bill. The per-round prints are
        // interim balance slips (excluded from the GST register by the engine).
        // WAIVED = written off, no money collected → NOT a tax invoice; keeps
        // the legacy NC-token reference instead of burning a serial.
        const gstSerial = method === "waived" ? "" : await allocateInvoiceNumber();
        await printBill({
          tableId: "NC",
          floorLabel: `NC · ${g.role}`,
          customerName: g.customerName,
          staff: staffName,
          items: g.items.map((it) => ({ n: it.n, p: it.p, qty: it.qty, t: it.t })),
          amounts: { subtotal: g.subtotal, serviceCharge: g.serviceCharge, cgst, sgst, discount: billDiscount, roundOff, total: finalAmt, discountPct: effPct },
          paymentMethod: method === "waived" ? "WAIVED" : method.toUpperCase(),
          billNumber: gstSerial || `NC-${g.tokens[0] || g.customerName.slice(0, 4).toUpperCase()}`,
          token: g.tokens[0],
          tabletFloor: ncPrintFloor,
        });
      } catch { /* fail-open — the settle already succeeded; don't surface a print error as a settle failure */ }
      const msg = method === "waived"
        ? `${g.customerName} written off by ${staffName} (${g.ids.length} ${g.ids.length === 1 ? "tab" : "tabs"}).`
        : effPct > 0
          ? `${g.customerName} paid ₹${finalAmt.toLocaleString("en-IN")} (${method.toUpperCase()}) · ${effPct}% off`
          : `${g.customerName} paid ₹${finalAmt.toLocaleString("en-IN")} (${method.toUpperCase()}).`;
      await centeredAlert(method === "waived" ? "🕊 WAIVED" : "✅ CLEARED", msg, "success", true);
    } catch (e: any) {
      await centeredAlert("FAILED", e?.message || "Could not settle bill.", "error", true);
    }
    setBusyKey(null);
  };

  // 🔴 v3.117 — DASHBOARD-style fullscreen table (Khushi: "PROPER TABLE
  // INSTEAD OF DIALOGUE BOX … SAME THEME, SAME FONT, NO PURPLE, ONE FOOD
  // ITEM PER ROW, LOOK LIKE A DASHBOARD"). HOD palette: black #030305 +
  // gold #C9A84C, Playfair Display + Space Grotesk. Items render vertically
  // (one per line) inside the ITEMS cell.
  const GOLD = "#FF90E8";
  const RED = "#FF5733";

  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 10000, background: "#fff", color: "#000", display: "flex", flexDirection: "column", fontFamily: "'Space Grotesk', sans-serif" }}>
      {/* HEADER — 🆕 v3.193 (Khushi) Gumroad PINK band + white counter pills + red CLOSE */}
      <div style={{ padding: "18px 24px 14px", borderBottom: "2px solid #000", background: "#FF90E8", display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 12 }}>
        <div>
          {/* 🆕 2026-06-30 (Khushi) — BACK button: returns to the POS (same as close). */}
          <button onClick={onClose}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, marginBottom: 10, padding: "8px 14px", borderRadius: 8, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 900, cursor: "pointer", letterSpacing: 1 }}>
            ← BACK
          </button>
          <div style={{ fontFamily: "'Playfair Display', serif", fontSize: 28, fontWeight: 900, color: "#000", letterSpacing: 0.5, lineHeight: 1 }}>BILL DUE — TONIGHT</div>
          <div style={{ fontSize: 12, color: "#000", marginTop: 6, letterSpacing: 0.4, textTransform: "uppercase", fontWeight: 700 }}>
            NC tabs awaiting payment · Manager PIN required to clear
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <div style={{ textAlign: "center", background: "#fff", border: "2px solid #000", borderRadius: 10, padding: "6px 14px" }}>
            <div style={{ fontSize: 10, color: "#6B6B6B", letterSpacing: 1, fontWeight: 700 }}>OPEN</div>
            <div style={{ fontSize: 22, fontWeight: 900, color: "#000" }}>{openCount}</div>
          </div>
          <div style={{ textAlign: "center", background: "#fff", border: "2px solid #000", borderRadius: 10, padding: "6px 14px" }}>
            <div style={{ fontSize: 10, color: "#6B6B6B", letterSpacing: 1, fontWeight: 700 }}>TOTAL DUE</div>
            <div style={{ fontSize: 22, fontWeight: 900, color: RED }}>₹{totalOpen.toLocaleString("en-IN")}</div>
          </div>
          <button onClick={onClose}
            style={{ marginLeft: 6, padding: "10px 18px", borderRadius: 8, background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 12, fontWeight: 900, cursor: "pointer", letterSpacing: 1 }}>
            ✕ CLOSE
          </button>
        </div>
      </div>

      {/* 🆕 v3.131 — INTERNAL TAB STRIP inside the BILL DUE modal. */}
      <div style={{ display: "flex", gap: 8, padding: "10px 24px", background: "#fff", borderBottom: "2px solid #000"}}>
        {([
          { id: "open" as const, label: `🟡 OPEN (${openCount})` },
          { id: "history" as const, label: `📊 CLEARED (${clearedAll.length})` },
        ]).map((t) => {
          const active = tab === t.id;
          return (
            <button key={t.id} type="button" onClick={() => setTab(t.id)}
              style={{
                padding: "8px 18px", borderRadius: 8, fontSize: 12, fontWeight: 900, letterSpacing: 0.8, textTransform: "uppercase",
                background: active ? (t.id === "open" ? "#F2C744" : "#23A094") : "#fff",
                border: "2px solid #000",
                color: active ? (t.id === "open" ? "#000" : "#fff") : "#6B6B6B",
                cursor: "pointer",
              }}>{t.label}</button>
          );
        })}
      </div>

      {/* TABLE */}
      <div style={{ flex: 1, overflowY: "auto", padding: "0 24px 24px" }}>
        {tab === "open" && openCount === 0 && (
          <div style={{ textAlign: "center", padding: "80px 20px", color: "#6B6B6B", fontSize: 16, fontStyle: "italic", fontFamily: "'Playfair Display', serif" }}>
            No NC tabs awaiting settlement tonight.
            <div style={{ fontSize: 12, marginTop: 12, fontFamily: "'Space Grotesk', sans-serif", letterSpacing: 0.5, fontStyle: "normal", color: "#6B6B6B" }}>
              Cleared transactions live under the 📊 CLEARED tab above.
            </div>
          </div>
        )}

        {tab === "open" && open.length > 0 && (
          <>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", margin: "18px 0 8px" }}>
              <div style={{ fontSize: 11, color: "#000", letterSpacing: 1.5, fontWeight: 800 }}>OPEN — AWAITING SETTLEMENT</div>
              <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 0.5 }}>{open.length} {open.length === 1 ? "tab" : "tabs"}</div>
            </div>
            <div style={{ border: "2px solid #000", borderRadius: 8, overflow: "hidden", background: "#fff" }}>
              {/* 🆕 v3.134 — horizontal scroll on mobile for the OPEN table too.
                  Same pattern as the CLEARED tab — 6 columns don't fit on a
                  phone, so wrap in overflowX:auto + a minWidth on the grid. */}
              <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
              <div style={{ minWidth: 820 }}>
              {/* COLUMN HEADERS */}
              <div style={{ display: "grid", gridTemplateColumns: "1.1fr 0.7fr 1fr 2.2fr 0.7fr 1.1fr", gap: 14, padding: "12px 16px", background: "#F4F4F0", borderBottom: "2px solid #000", fontSize: 10, fontWeight: 800, color: "#000", letterSpacing: 1.2, whiteSpace: "nowrap" }}>
                <div>GUEST</div>
                <div>ROLE · TOKEN</div>
                <div>APPROVED BY</div>
                <div>ITEMS</div>
                <div style={{ textAlign: "right" }}>DUE</div>
                <div style={{ textAlign: "center" }}>ACTION</div>
              </div>
              {/* ROWS — grouped by guest (phone). 🆕 v3.120 */}
              {groups.map((g, idx) => {
                const isBusy = busyKey === g.key;
                const isPending = pendingClear?.key === g.key;
                const effPct = Math.max(0, Math.min(50, discPct));
                const finalAmt = Math.round(g.amountDue * (1 - effPct / 100));
                return (
                <div key={g.key}>
                  <div style={{ display: "grid", gridTemplateColumns: "1.1fr 0.7fr 1fr 2.2fr 0.7fr 1.1fr", gap: 14, padding: "14px 16px", borderTop: "2px solid #000", alignItems: "start" }}>
                    {/* GUEST */}
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 800, color: "#000", letterSpacing: 0.3, textTransform: "uppercase" }}>{g.customerName}</div>
                      <div style={{ fontSize: 11, color: "#6B6B6B", marginTop: 2, fontWeight: 600 }}>{g.customerPhone || "—"}</div>
                      {g.ids.length > 1 && (
                        <div style={{ fontSize: 10, color: "#000", marginTop: 4, fontWeight: 800, letterSpacing: 0.5 }}>{g.ids.length} TABS</div>
                      )}
                    </div>
                    {/* ROLE + TOKEN(S) — 🆕 v3.123 unified lineHeight so baselines match APPROVED BY */}
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: "#000", letterSpacing: 0.5, lineHeight: 1.2, height: 14 }}>{g.role}</div>
                      <div style={{ fontSize: 11, color: "#6B6B6B", marginTop: 4, fontWeight: 700, lineHeight: 1.2, minHeight: 13 }}>{g.tokens.join(" · ") || ""}</div>
                    </div>
                    {/* APPROVED BY + STAFF */}
                    <div>
                      <div style={{ fontSize: 12, color: "#000", fontWeight: 700, textTransform: "uppercase", lineHeight: 1.2, height: 14 }}>{g.approvedBys.join(" · ") || "—"}</div>
                      <div style={{ fontSize: 11, color: "#6B6B6B", marginTop: 4, letterSpacing: 0.3, lineHeight: 1.2, minHeight: 13 }}>by {g.staffs.join(", ")}</div>
                    </div>
                    {/* ITEMS — one per line, combined across tabs */}
                    <div>
                      {g.items.map((it, i) => (
                        <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12, color: "#6B6B6B", padding: "2px 0", fontWeight: 700 }}>
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {it.qty}× {it.n}
                          </span>
                          <span style={{ flexShrink: 0, color: "#6B6B6B" }}>
                            ₹{((it.p || 0) * (it.qty || 0)).toLocaleString("en-IN")}
                          </span>
                        </div>
                      ))}
                    </div>
                    {/* DUE */}
                    <div style={{ textAlign: "right" }}>
                      <div style={{ fontSize: 18, fontWeight: 900, color: RED, lineHeight: 1, whiteSpace: "nowrap" }}>
                        ₹{g.amountDue.toLocaleString("en-IN")}
                      </div>
                    </div>
                    {/* ACTION */}
                    <div style={{ textAlign: "center" }}>
                      <button onClick={() => openPanel(g)} disabled={isBusy}
                        style={{ padding: "10px 8px", borderRadius: 6, background: isBusy ? "#F4F4F0" : "#23A094", border: "2px solid #000", color: isBusy ? "#6B6B6B" : "#fff", fontSize: 10.5, fontWeight: 900, cursor: isBusy ? "wait" : "pointer", letterSpacing: 0.6, width: "100%", whiteSpace: "nowrap" }}>
                        {isBusy ? "SETTLING…" : "SETTLE BILL"}
                      </button>
                    </div>
                  </div>
                </div>
              );})}
              </div>
              </div>
            </div>
          </>
        )}

        {/* 🆕 2026-06-30 (Khushi NC rework) — NC BILL DUE persistent running tabs.
            Per-person cross-day tab; PARTIAL payments allowed (balance carries). */}
        {tab === "open" && billdueRows.length > 0 && (
          <>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", margin: "26px 0 8px" }}>
              <div style={{ fontSize: 11, color: "#000", letterSpacing: 1.5, fontWeight: 800 }}>🧾 NC BILL DUE — RUNNING TABS</div>
              <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 0.5 }}>{billdueRows.length} {billdueRows.length === 1 ? "person" : "people"} · ₹{totalBillDue.toLocaleString("en-IN")}</div>
            </div>
            <div style={{ display: "grid", gap: 12 }}>
              {billdueRows.map((r) => {
                const bal = r.balanceDue ?? r.amountDue ?? 0;
                const paid = r.amountPaid ?? 0;
                const total = r.amountDue ?? bal + paid;
                const isBusy = busyKey === r.id;
                const nRounds = r.rounds?.length ?? 0;
                return (
                  <div key={r.id} style={{ border: "2px solid #000", borderRadius: 12, background: "#fff", padding: "14px 16px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                      <div>
                        <div style={{ fontSize: 15, fontWeight: 900, color: "#000", textTransform: "uppercase", letterSpacing: 0.3 }}>{r.customerName || "—"}</div>
                        <div style={{ fontSize: 11, color: "#6B6B6B", marginTop: 2, fontWeight: 600 }}>{r.customerPhone || "no phone"} · {r.role || "guest"} · {nRounds} {nRounds === 1 ? "round" : "rounds"}</div>
                        <div style={{ fontSize: 10, color: "#6B6B6B", marginTop: 2, fontWeight: 600 }}>approved by {r.approvedBy || "—"}</div>
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <div style={{ fontSize: 20, fontWeight: 900, color: RED, lineHeight: 1, whiteSpace: "nowrap" }}>₹{bal.toLocaleString("en-IN")}</div>
                        <div style={{ fontSize: 10, color: "#6B6B6B", marginTop: 3, fontWeight: 700, letterSpacing: 0.4 }}>BALANCE</div>
                        {paid > 0 && <div style={{ fontSize: 10, color: "#23A094", marginTop: 2, fontWeight: 800 }}>₹{paid.toLocaleString("en-IN")} paid of ₹{total.toLocaleString("en-IN")}</div>}
                      </div>
                    </div>
                    <button onClick={() => openPay(r)} disabled={isBusy}
                      style={{ marginTop: 12, padding: "10px 14px", borderRadius: 8, background: isBusy ? "#F4F4F0" : "#23A094", border: "2px solid #000", color: isBusy ? "#6B6B6B" : "#fff", fontSize: 11, fontWeight: 900, cursor: isBusy ? "wait" : "pointer", letterSpacing: 0.8, width: "100%" }}>
                      {isBusy ? "PROCESSING…" : "💸 TAKE PAYMENT"}
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* 🆕 2026-06-30 (Khushi NC rework) — OWNERS consumption (item price owed).
            WAIVE-OFF zeroes it (Manager PIN). Never hits Net/Gross. */}
        {tab === "open" && ownerRows.length > 0 && (
          <>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", margin: "26px 0 8px" }}>
              <div style={{ fontSize: 11, color: "#000", letterSpacing: 1.5, fontWeight: 800 }}>👑 OWNERS — CONSUMPTION OWED</div>
              <div style={{ fontSize: 11, color: "#6B6B6B", letterSpacing: 0.5 }}>{ownerRows.length} {ownerRows.length === 1 ? "owner" : "owners"} · ₹{totalOwner.toLocaleString("en-IN")}</div>
            </div>
            <div style={{ display: "grid", gap: 12 }}>
              {ownerRows.map((r) => {
                const owed = r.amountDue ?? 0;
                const isBusy = busyKey === r.id;
                return (
                  <div key={r.id} style={{ border: "2px solid #000", borderRadius: 12, background: "#fff", padding: "14px 16px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                      <div>
                        <div style={{ fontSize: 15, fontWeight: 900, color: "#000", textTransform: "uppercase", letterSpacing: 0.3 }}>{r.customerName || "—"}</div>
                        <div style={{ fontSize: 10, color: "#6B6B6B", marginTop: 2, fontWeight: 600 }}>approved by {r.approvedBy || "—"} · by {r.staff || "—"}</div>
                        <div style={{ marginTop: 8 }}>
                          {(r.items || []).map((it, i) => (
                            <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12, color: "#6B6B6B", fontWeight: 700 }}>
                              <span>{it.qty}× {it.n}</span>
                              <span>₹{((it.p || 0) * (it.qty || 0)).toLocaleString("en-IN")}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <div style={{ fontSize: 20, fontWeight: 900, color: "#000", lineHeight: 1, whiteSpace: "nowrap" }}>₹{owed.toLocaleString("en-IN")}</div>
                        <div style={{ fontSize: 10, color: "#6B6B6B", marginTop: 3, fontWeight: 700, letterSpacing: 0.4 }}>ITEM PRICE</div>
                      </div>
                    </div>
                    <button onClick={() => doWaiveOwner(r)} disabled={isBusy}
                      style={{ marginTop: 12, padding: "10px 14px", borderRadius: 8, background: isBusy ? "#F4F4F0" : "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 11, fontWeight: 900, cursor: isBusy ? "wait" : "pointer", letterSpacing: 0.8, width: "100%" }}>
                      {isBusy ? "PROCESSING…" : "🕊 WAIVE OFF"}
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {tab === "history" && (
          <NcReportsTab
            rows={allHistory}
            clearedAll={clearedAll}
            totalRecovered={totalRecovered}
            totalWaived={totalWaived}
            expandedId={expandedClearedId}
            onToggleExpand={(id) => setExpandedClearedId((prev) => prev === id ? null : id)}
            fmtTime={fmtTime}
            tsOf={tsOf}
          />
        )}

      </div>

      {/* 🆕 v3.124 — SETTLEMENT POPUP MODAL (separate from row, full breakdown) */}
      {pendingClear && (() => {
        const g = pendingClear;
        const effPct = Math.max(0, Math.min(50, discPct));
        const finalAmt = Math.round(g.amountDue * (1 - effPct / 100));
        const discountSaved = g.amountDue - finalAmt;
        return (
          <div onClick={(e) => { e.stopPropagation(); setPendingClear(null); }}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.85)", zIndex: 10001, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
            <div onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxWidth: 560, maxHeight: "94vh", overflowY: "auto", background: "#fff", border: "2px solid #000", borderRadius: 18, padding: 26, color: "#000", boxShadow: "none"}}>
              {/* HEADER — 🆕 v3.192 (Khushi) colorful Gumroad header: gold ← BACK
                  (returns to the BILL DUE list) + red ✕ CLOSE on a pink title band. */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 14, background: "#FF90E8", border: "2px solid #000", borderRadius: 12, padding: "10px 12px" }}>
                <button type="button" onClick={() => setPendingClear(null)}
                  style={{ background: "#F2C744", border: "2px solid #000", color: "#000", fontSize: 11, fontWeight: 900, letterSpacing: 1, padding: "8px 12px", borderRadius: 8, cursor: "pointer", flexShrink: 0 }}>← BACK</button>
                <div style={{ fontFamily: "'Playfair Display', serif", fontSize: 22, fontWeight: 900, color: "#000", letterSpacing: 0.5, flex: 1, textAlign: "center" }}>SETTLE BILL</div>
                <button type="button" onClick={() => setPendingClear(null)}
                  style={{ background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 11, fontWeight: 900, letterSpacing: 1, padding: "8px 12px", borderRadius: 8, cursor: "pointer", flexShrink: 0 }}>✕ CLOSE</button>
              </div>
              <div style={{ fontSize: 14, color: "#000", fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.3 }}>{g.customerName} <span style={{ color: "#000", fontWeight: 700 }}>· {g.role}</span></div>
              <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 14 }}>{g.customerPhone || "—"} · {g.ids.length} {g.ids.length === 1 ? "TAB" : "TABS"} · APPROVED BY {g.approvedBys.join(" · ") || "—"}</div>

              {/* 🆕 v3.127 — ITEMS ORDERED list so bartender + guest can see exactly what's on the tab before settling. */}
              <div style={{ background: "#F4F4F0", border: "2px solid #000", borderRadius: 10, padding: "10px 14px", marginBottom: 14, maxHeight: 180, overflowY: "auto" }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 6, textTransform: "uppercase" }}>ITEMS ORDERED</div>
                {g.items.length === 0 && <div style={{ fontSize: 11, color: "#6B6B6B", fontStyle: "italic" }}>No items recorded.</div>}
                {g.items.map((it, i) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "3px 0", fontSize: 13, color: "#000" }}>
                    <span style={{ fontWeight: 600 }}>{it.qty}× {it.n}</span>
                    <span style={{ fontFamily: "'Space Grotesk', monospace", fontWeight: 700 }}>
                      ₹{((it.p || 0) * (it.qty || 0)).toLocaleString("en-IN")}
                    </span>
                  </div>
                ))}
              </div>

              {/* BREAKDOWN BLOCK — 🆕 2026-06-24 (Khushi) NC bills now show
                  SERVICE CHARGE + GST clearly; TOTAL BILL is tax-inclusive. */}
              <div style={{ background: "#F4F4F0", border: "2px solid #000", borderRadius: 10, padding: "14px 16px", marginBottom: 16 }}>
                <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", fontSize: 12, color: "#6B6B6B", fontWeight: 700 }}>
                  <span>SUBTOTAL</span><span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{g.subtotal.toLocaleString("en-IN")}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", fontSize: 12, color: "#6B6B6B", fontWeight: 700 }}>
                  <span>SERVICE CHARGE (10%)</span><span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{g.serviceCharge.toLocaleString("en-IN")}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", fontSize: 12, color: "#6B6B6B", fontWeight: 700 }}>
                  <span>GST</span><span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{g.tax.toLocaleString("en-IN")}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderTop: "1px solid #C9C9C9", marginTop: 2, fontSize: 13, color: "#000", fontWeight: 800 }}>
                  <span>TOTAL BILL (incl. tax)</span><span style={{ fontFamily: "'Space Grotesk', monospace" }}>₹{g.totalBill.toLocaleString("en-IN")}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", fontSize: 13, color: "#23A094", fontWeight: 700 }}>
                  <span>COMP GIVEN</span><span style={{ fontFamily: "'Space Grotesk', monospace" }}>− ₹{g.compValue.toLocaleString("en-IN")}</span>
                </div>
                <div style={{ borderTop: "2px solid #000", margin: "6px 0" }} />
                <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", fontSize: 14, color: "#000", fontWeight: 800 }}>
                  <span>BILL DUE</span><span style={{ fontFamily: "'Space Grotesk', monospace", color: "#F59E0B" }}>₹{g.amountDue.toLocaleString("en-IN")}</span>
                </div>
                {effPct > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", fontSize: 13, color: "#000", fontWeight: 700 }}>
                    <span>DISCOUNT ({effPct}%)</span><span style={{ fontFamily: "'Space Grotesk', monospace" }}>− ₹{discountSaved.toLocaleString("en-IN")}</span>
                  </div>
                )}
                <div style={{ borderTop: "2px solid #000", margin: "8px 0 10px" }} />
                {/* 🆕 v3.192 (Khushi) — COLLECT as a solid GREEN Gumroad block (was plain ink-on-white). */}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 14px", background: "#23A094", border: "2px solid #000", borderRadius: 10 }}>
                  <span style={{ fontSize: 15, color: "#fff", fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase" }}>COLLECT</span>
                  <span style={{ fontFamily: "'Space Grotesk', monospace", fontSize: 30, fontWeight: 900, color: "#fff" }}>₹{finalAmt.toLocaleString("en-IN")}</span>
                </div>
              </div>

              {/* 🆕 2026-06-26 (Khushi) — NC discount REMOVED. NC tabs get a COMP
                  (free items), never a discount, so the discount input is hidden.
                  discInput stays 0 → finalizeClear's needPin/effPct never fire. */}

              {/* PAYMENT METHOD GRID — 🆕 v3.126 select-then-confirm (no auto-clear) */}
              <div style={{ fontSize: 11, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 8, textTransform: "uppercase" }}>PAID BY</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 10, marginBottom: 16 }}>
                {(["cash","upi","card","waived"] as NcPaymentMethod[]).map((m) => {
                  const sel = selectedMethod === m;
                  // 🆕 v3.192 (Khushi) — each method gets its own Gumroad color when picked.
                  const mc = m === "cash" ? "#23A094" : m === "upi" ? "#FF90E8" : m === "card" ? "#F2C744" : "#FF5733";
                  const mtext = (m === "cash" || m === "waived") ? "#fff" : "#000";
                  return (
                    <button key={m} type="button" onClick={() => setSelectedMethod(m)}
                      style={{
                        padding: "16px 8px", borderRadius: 8, fontSize: 13, fontWeight: 900, cursor: "pointer", letterSpacing: 1, textTransform: "uppercase",
                        background: sel ? mc : "#fff",
                        border: "2px solid #000",
                        color: sel ? mtext : "#000",
                        boxShadow: "none",
                        transition: "all .15s",
                      }}>{m === "waived" ? "WAIVE" : m}</button>
                  );
                })}
              </div>

              {/* 🆕 v3.126 — SINGLE CONFIRM CTA. Disabled until a method is picked. */}
              <button type="button" disabled={!selectedMethod || !!busyKey}
                onClick={() => selectedMethod && finalizeClear(g, selectedMethod)}
                style={{
                  width: "100%", padding: "18px 16px", borderRadius: 10, fontSize: 16, fontWeight: 900, letterSpacing: 1.4, textTransform: "uppercase",
                  background: selectedMethod ? "#23A094" : "#F4F4F0",
                  border: "2px solid #000",
                  color: selectedMethod ? "#000" : "#6B6B6B",
                  cursor: selectedMethod && !busyKey ? "pointer" : "not-allowed",
                }}>
                {busyKey ? "SETTLING…" : selectedMethod
                  ? selectedMethod === "waived"
                    ? `WAIVE · ₹${finalAmt.toLocaleString("en-IN")} · 🖨 PRINT BILL`
                    : `SETTLE BILL + 🖨 PRINT · ₹${finalAmt.toLocaleString("en-IN")} · ${selectedMethod.toUpperCase()}`
                  : "SELECT PAYMENT METHOD"}
              </button>
            </div>
          </div>
        );
      })()}

      {/* 🆕 2026-06-30 (Khushi NC rework) — NC BILL DUE partial-payment panel.
          Type the amount the guest is paying NOW (defaults to full balance) +
          pick a method incl SALARY. Partial = balance carries; full = clears. */}
      {payTarget && (() => {
        const r = payTarget;
        const bal = r.balanceDue ?? r.amountDue ?? 0;
        const typed = Math.max(0, Math.min(parseFloat(payAmt) || 0, bal));
        const left = Math.max(0, bal - typed);
        const PAY_METHODS: { id: NcPaymentMethod; label: string }[] = [
          { id: "cash", label: "💵 CASH" },
          { id: "upi", label: "📲 UPI" },
          { id: "card", label: "💳 CARD" },
          { id: "salary", label: "🧑‍🍳 SALARY" },
        ];
        return (
          <div onClick={(e) => { e.stopPropagation(); setPayTarget(null); }}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.85)", zIndex: 10001, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
            <div onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxWidth: 480, maxHeight: "94vh", overflowY: "auto", background: "#fff", border: "2px solid #000", borderRadius: 18, padding: 26, color: "#000" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 14, background: "#FF90E8", border: "2px solid #000", borderRadius: 12, padding: "10px 12px" }}>
                <button type="button" onClick={() => setPayTarget(null)}
                  style={{ background: "#F2C744", border: "2px solid #000", color: "#000", fontSize: 11, fontWeight: 900, letterSpacing: 1, padding: "8px 12px", borderRadius: 8, cursor: "pointer", flexShrink: 0 }}>← BACK</button>
                <div style={{ fontFamily: "'Playfair Display', serif", fontSize: 20, fontWeight: 900, color: "#000", flex: 1, textAlign: "center" }}>TAKE PAYMENT</div>
                <button type="button" onClick={() => setPayTarget(null)}
                  style={{ background: "#FF5733", border: "2px solid #000", color: "#fff", fontSize: 11, fontWeight: 900, letterSpacing: 1, padding: "8px 12px", borderRadius: 8, cursor: "pointer", flexShrink: 0 }}>✕</button>
              </div>

              <div style={{ fontSize: 14, fontWeight: 900, color: "#000", textTransform: "uppercase", letterSpacing: 0.3 }}>{r.customerName || "—"}</div>
              <div style={{ fontSize: 11, color: "#6B6B6B", marginBottom: 14 }}>{r.customerPhone || "no phone"} · {r.role || "guest"} · balance ₹{bal.toLocaleString("en-IN")}</div>

              <div style={{ background: "#F4F4F0", border: "2px solid #000", borderRadius: 10, padding: "12px 14px", marginBottom: 14 }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 8 }}>AMOUNT COLLECTING NOW</div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 24, fontWeight: 900 }}>₹</span>
                  <input type="number" inputMode="decimal" value={payAmt} onChange={(e) => setPayAmt(e.target.value)}
                    style={{ flex: 1, fontSize: 22, fontWeight: 900, padding: "8px 10px", border: "2px solid #000", borderRadius: 8, fontFamily: "'Space Grotesk', monospace" }} />
                  <button type="button" onClick={() => setPayAmt(String(Math.round(bal)))}
                    style={{ padding: "10px 12px", border: "2px solid #000", borderRadius: 8, background: "#F2C744", fontSize: 11, fontWeight: 900, cursor: "pointer" }}>FULL</button>
                </div>
                <div style={{ fontSize: 11, color: left > 0.5 ? RED : "#23A094", marginTop: 8, fontWeight: 800 }}>
                  {left > 0.5 ? `₹${left.toLocaleString("en-IN")} will carry forward` : "This clears the tab in full"}
                </div>
              </div>

              <div style={{ fontSize: 10, fontWeight: 800, color: "#000", letterSpacing: 1.2, marginBottom: 8 }}>PAYMENT METHOD</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                {PAY_METHODS.map((m) => {
                  const active = payMethod === m.id;
                  return (
                    <button key={m.id} type="button" onClick={() => setPayMethod(m.id)}
                      style={{ padding: "14px 10px", borderRadius: 10, border: "2px solid #000", background: active ? "#23A094" : "#fff", color: active ? "#fff" : "#000", fontSize: 13, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5 }}>
                      {m.label}
                    </button>
                  );
                })}
              </div>

              <button type="button" disabled={!payMethod || typed <= 0}
                onClick={() => { if (payMethod) void takeBillDuePayment(r, typed, payMethod); }}
                style={{ marginTop: 18, padding: "16px", borderRadius: 12, border: "2px solid #000", width: "100%", background: (!payMethod || typed <= 0) ? "#F4F4F0" : "#FF90E8", color: (!payMethod || typed <= 0) ? "#6B6B6B" : "#000", fontSize: 14, fontWeight: 900, letterSpacing: 1, cursor: (!payMethod || typed <= 0) ? "not-allowed" : "pointer" }}>
                ✅ CONFIRM ₹{typed.toLocaleString("en-IN")}{payMethod ? ` · ${payMethod.toUpperCase()}` : ""}
              </button>
            </div>
          </div>
        );
      })()}
    </div>,
    document.body,
  );
}

// ─────────────────────────────────────────────────────────────────────
// 🆕 v3.131 (2026-05-27) — NC REPORTS as an INTERNAL TAB of BillDueModal.
// Full transaction history of every NC logged during the current
// operational night. Read-only dashboard with expandable rows + CSV
// download. Lives INSIDE the BILL DUE modal so the bartender doesn't
// have to leave/re-enter — toggle pill at the top switches OPEN <-> HISTORY.
// ─────────────────────────────────────────────────────────────────────
function NcReportsTab({
  rows, clearedAll, totalRecovered, totalWaived,
  expandedId, onToggleExpand, fmtTime, tsOf,
}: {
  rows: BillDueDoc[];
  clearedAll: BillDueDoc[];
  totalRecovered: number;
  totalWaived: number;
  expandedId: string | null;
  onToggleExpand: (id: string) => void;
  fmtTime: (r: BillDueDoc) => string;
  tsOf: (r: BillDueDoc) => number;
}) {
  const GOLD = "#FF90E8";
  void clearedAll;
  // 🆕 2026-06-24 (Khushi) — COMP GIVEN must read the FLAT tab-level comp
  // (`compApplied`, the ₹1000-max knocked off the whole NC bill) — that's the
  // real comp model. The old per-item `free`-flag sum showed ₹0 because comps
  // aren't given by marking single items free anymore. Legacy rows that predate
  // `compApplied` fall back to summing per-item `free` line values.
  const compGiven = rows.reduce((s, r) => {
    if (typeof r.compApplied === "number") return s + r.compApplied;
    const items = (r.items || []) as Array<{ qty?: number; p?: number; price?: number; free?: boolean }>;
    return s + items.filter((it) => it.free).reduce((ss, it) => ss + (it.qty || 0) * (it.p ?? it.price ?? 0), 0);
  }, 0);

  // 🆕 2026-06-24 (Khushi) — TOTAL BILLED = the FULL NC bill (tax-inclusive
  // grand total) across every NC tab logged tonight, BEFORE comp / waiver /
  // recovery. Reads stored `totalBill` (set when SC + GST landed on NC tabs);
  // legacy rows without it fall back to the raw item sum.
  const totalBilled = rows.reduce((s, r) => {
    if (typeof r.totalBill === "number") return s + r.totalBill;
    const items = (r.items || []) as Array<{ qty?: number; p?: number; price?: number }>;
    return s + items.reduce((ss, it) => ss + (it.qty || 0) * (it.p ?? it.price ?? 0), 0);
  }, 0);

  // 🆕 2026-06-24 (Khushi) — DISCOUNT GIVEN = total ₹ knocked off via the NC
  // settle DISCOUNT (not WAIVE, not COMP). Per cleared, non-waived row with a
  // discountPct > 0: discount ₹ = BILL DUE (amountDue, after comp) − finalAmount
  // collected. Waived rows are tracked separately under WAIVED; comp under
  // COMP GIVEN — this card isolates true bartender/manager discounts.
  const discountGiven = rows.reduce((s, r) => {
    if (r.status === "open" || r.paymentMethod === "waived") return s;
    const pct = typeof r.discountPct === "number" ? r.discountPct : 0;
    if (pct <= 0) return s;
    const due = r.amountDue || 0;
    const final = typeof r.finalAmount === "number" ? r.finalAmount : due;
    return s + Math.max(0, due - final);
  }, 0);

  const downloadCsv = () => {
    const esc = (v: unknown) => {
      const s = v == null ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const cols = ["NC Bill No","Time","Status","Guest","Phone","Role","Token","ApprovedBy","LoggedBy","ClearedBy","Method","Items","TotalBill","CompValue","Due","DiscountPct","DiscountValue","FinalPaid"];
    const lines = [cols.join(",")];
    for (const r of rows) {
      const items = (r.items || []) as Array<{ qty?: number; n?: string; name?: string; p?: number; price?: number; free?: boolean }>;
      const itemStr = items.map((it) => `${it.qty || 0}x ${it.n ?? it.name ?? ""}${it.free ? " (COMP)" : ""}`).join(" | ");
      // 🆕 2026-06-24 (Khushi) — TotalBill = tax-INCLUSIVE total when stored
      // (NC tabs now carry SC + GST); CompValue = the flat ₹1000-max comp
      // (`compApplied`). Legacy rows fall back to raw item sum / per-item free.
      const totalBill = typeof r.totalBill === "number"
        ? r.totalBill
        : items.reduce((s, it) => s + (it.qty || 0) * (it.p ?? it.price ?? 0), 0);
      const compVal = typeof r.compApplied === "number"
        ? r.compApplied
        : items.filter((it) => it.free).reduce((s, it) => s + (it.qty || 0) * (it.p ?? it.price ?? 0), 0);
      // DiscountValue = ₹ knocked off via the settle DISCOUNT (cleared,
      // non-waived, discountPct > 0); blank otherwise. Mirrors the KPI math.
      const csvDiscPct = typeof r.discountPct === "number" ? r.discountPct : 0;
      const discountVal = (r.status !== "open" && r.paymentMethod !== "waived" && csvDiscPct > 0)
        ? Math.max(0, (r.amountDue || 0) - (typeof r.finalAmount === "number" ? r.finalAmount : (r.amountDue || 0)))
        : "";
      const ts = tsOf(r);
      lines.push([
        r.ncInvoiceNumber || "",
        ts ? new Date(ts).toISOString() : "",
        r.status === "open" ? "OPEN" : (r.paymentMethod === "waived" ? "WAIVED" : "PAID"),
        r.customerName || "",
        r.customerPhone || "",
        r.role || "",
        r.token || "",
        r.approvedBy || "",
        r.staff || "",
        r.clearedBy || "",
        r.paymentMethod || "",
        itemStr,
        totalBill,
        compVal,
        r.amountDue || 0,
        typeof r.discountPct === "number" ? r.discountPct : "",
        discountVal,
        typeof r.finalAmount === "number" ? r.finalAmount : "",
      ].map(esc).join(","));
    }
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `HOD-NC-Reports-${getOperationalNightStr()}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const statusBadge = (r: BillDueDoc) => {
    if (r.status === "open") return { label: "OPEN", bg: "rgba(245,158,11,.18)", fg: "#F59E0B", brd: "#F59E0B" };
    if (r.paymentMethod === "waived") return { label: "WAIVED", bg: "rgba(160,160,160,.18)", fg: "#6B6B6B", brd: "#6B6B6B" };
    return { label: "PAID", bg: "rgba(35,160,148,.18)", fg: "#1B7A70", brd: "#23A094" };
  };

  return (
    <>
      {/* KPI strip + CSV button */}
      <div style={{ display: "flex", gap: 12, margin: "18px 0 12px", flexWrap: "wrap", alignItems: "stretch" }}>
        {[
          { l: "LOGGED",      v: String(rows.length),                              c: "#000" },
          { l: "TOTAL BILLED", v: `₹${totalBilled.toLocaleString("en-IN")}`,       c: "#000" },
          { l: "RECOVERED",   v: `₹${totalRecovered.toLocaleString("en-IN")}`,    c: "#23A094" },
          { l: "WAIVED",      v: `₹${totalWaived.toLocaleString("en-IN")}`,       c: "#F59E0B" },
          { l: "COMP GIVEN",  v: `₹${compGiven.toLocaleString("en-IN")}`,         c: GOLD },
          { l: "DISCOUNT GIVEN", v: `₹${discountGiven.toLocaleString("en-IN")}`,  c: "#2563EB" },
        ].map((k) => (
          <div key={k.l} style={{ flex: "1 1 140px", padding: "14px 16px", background: "#fff", border: "2px solid #000", borderRadius: 8 }}>
            <div style={{ fontSize: 12, color: "#6B6B6B", letterSpacing: 1, fontWeight: 800 }}>{k.l}</div>
            <div style={{ fontSize: 26, fontWeight: 900, color: k.c, marginTop: 6, fontFamily: "'Space Grotesk', sans-serif", letterSpacing: 0.3 }}>{k.v}</div>
          </div>
        ))}
        <button onClick={downloadCsv} disabled={!rows.length}
          style={{ padding: "0 22px", borderRadius: 8, background: rows.length ? GOLD : "#FF90E8", border: "none",
            color: "#000", fontSize: 14, fontWeight: 900, letterSpacing: 1, cursor: rows.length ? "pointer" : "not-allowed",
            opacity: rows.length ? 1 : 0.5, whiteSpace: "nowrap" }}>
          ⬇ DOWNLOAD CSV
        </button>
      </div>

      {rows.length === 0 && (
        <div style={{ textAlign: "center", padding: "60px 20px", color: "#6B6B6B", fontSize: 17, fontFamily: "'Space Grotesk', sans-serif", fontWeight: 600 }}>
          No NC tabs logged tonight.
        </div>
      )}

      {rows.length > 0 && (
        <div style={{ border: "2px solid #000", borderRadius: 8, overflow: "hidden", background: "#fff" }}>
          {/* 🆕 v3.133 — horizontal scroll on mobile so all 8 columns are reachable.
              Below ~780px the grid no longer fits; this wrapper keeps the grid
              layout intact and lets the bartender swipe left-right to see
              METHOD + AMOUNT instead of having columns silently cut off. */}
          <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
          <div style={{ minWidth: 780 }}>
          {/* COLUMN HEADERS */}
          <div style={{ display: "grid", gridTemplateColumns: "26px 0.7fr 0.5fr 1fr 0.6fr 0.9fr 0.7fr 0.8fr", gap: 10, padding: "14px 16px", background: "#F4F4F0", borderBottom: "2px solid #000", fontSize: 12, fontWeight: 800, color: "#000", letterSpacing: 1.2, whiteSpace: "nowrap" }}>
            <div></div>
            <div>TIME</div>
            <div>STATUS</div>
            <div>GUEST</div>
            <div>ROLE</div>
            <div>HANDLED BY</div>
            <div>METHOD</div>
            <div style={{ textAlign: "right" }}>AMOUNT</div>
          </div>
          {rows.map((r, idx) => {
            const id = r.id || String(idx);
            const isOpen = expandedId === id;
            const badge = statusBadge(r);
            const items = (r.items || []) as Array<{ qty?: number; n?: string; name?: string; p?: number; price?: number; free?: boolean }>;
            const totalBill = items.reduce((s, it) => s + (it.qty || 0) * (it.p ?? it.price ?? 0), 0);
            const showAmt = typeof r.finalAmount === "number" ? r.finalAmount : (r.amountDue || 0);
            const amtColor = r.status === "open" ? "#F59E0B" : (r.paymentMethod === "waived" ? "#6B6B6B" : "#23A094");
            return (
              <div key={id} style={{ borderTop: "2px solid #000"}}>
                <button type="button" onClick={() => onToggleExpand(id)}
                  style={{ width: "100%", display: "grid", gridTemplateColumns: "26px 0.7fr 0.5fr 1fr 0.6fr 0.9fr 0.7fr 0.8fr", gap: 10, padding: "16px 16px", alignItems: "center", background: isOpen ? "#FFEAF7" : "transparent", border: "none", borderLeft: isOpen ? "5px solid #FF90E8" : "5px solid transparent", color: "#000", textAlign: "left", cursor: "pointer", fontFamily: "'Space Grotesk', sans-serif" }}>
                  <div style={{ color: "#000", fontSize: 16, fontWeight: 900 }}>{isOpen ? "▾" : "▸"}</div>
                  <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 700 }}>{fmtTime(r)}</div>
                  <div>
                    <span style={{ display: "inline-block", padding: "4px 10px", borderRadius: 4, background: badge.bg, border: `1px solid ${badge.brd}`, color: badge.fg, fontSize: 11, fontWeight: 900, letterSpacing: 0.8 }}>{badge.label}</span>
                  </div>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.3 }}>{r.customerName || "—"}</div>
                    {r.ncInvoiceNumber && (
                      <div style={{ fontSize: 11, color: "#FF90E8", marginTop: 2, fontWeight: 900, letterSpacing: 0.8, fontFamily: "'Space Grotesk', sans-serif" }}>{r.ncInvoiceNumber}</div>
                    )}
                    <div style={{ fontSize: 12, color: "#6B6B6B", marginTop: 2, fontWeight: 600 }}>{r.customerPhone || ""}</div>
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: "#000", letterSpacing: 0.4 }}>{r.role || "—"}</div>
                  <div style={{ fontSize: 13, color: "#6B6B6B", fontWeight: 600 }}>
                    {r.clearedBy ? <>cleared: <span style={{ color: "#000", fontWeight: 800 }}>{r.clearedBy}</span></> : <span style={{ color: "#6B6B6B" }}>—</span>}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: r.paymentMethod ? "#000" : "#6B6B6B", textTransform: "uppercase", letterSpacing: 0.6 }}>{r.paymentMethod || "—"}</div>
                  <div style={{ textAlign: "right", fontSize: 18, fontWeight: 900, color: amtColor, fontFamily: "'Space Grotesk', sans-serif", letterSpacing: 0.3 }}>₹{showAmt.toLocaleString("en-IN")}</div>
                </button>
                {isOpen && (() => {
                  const subtotalV = typeof r.subtotal === "number" ? r.subtotal : totalBill;
                  const grand = typeof r.totalBill === "number" ? r.totalBill : totalBill;
                  const comp = typeof r.compApplied === "number" ? r.compApplied : 0;
                  const isWaived = r.paymentMethod === "waived";
                  const money: [string, string, string][] = [
                    ["Subtotal", `₹${subtotalV.toLocaleString("en-IN")}`, "#000"],
                    ...((typeof r.serviceCharge === "number" ? [["Service charge (10%)", `₹${r.serviceCharge.toLocaleString("en-IN")}`, "#000"]] : []) as [string, string, string][]),
                    ...((typeof r.tax === "number" ? [["GST", `₹${r.tax.toLocaleString("en-IN")}`, "#000"]] : []) as [string, string, string][]),
                    ["Total bill", `₹${grand.toLocaleString("en-IN")}`, "#000"],
                    ...((comp > 0 ? [["Comp", `− ₹${comp.toLocaleString("en-IN")}`, "#0B6E63"]] : []) as [string, string, string][]),
                    ...((typeof r.discountPct === "number" && r.discountPct > 0 ? [["Discount", `${r.discountPct}%`, "#000"]] : []) as [string, string, string][]),
                  ];
                  const meta: [string, string][] = [
                    ["Token", r.token || "—"],
                    ["Approved by", r.approvedBy || "—"],
                    ["Logged by", r.staff || "—"],
                    ...((r.clearedBy ? [["Cleared by", r.clearedBy]] : []) as [string, string][]),
                    ["Method", r.status === "open" ? "PENDING" : isWaived ? "WAIVED" : (r.paymentMethod ? r.paymentMethod.toUpperCase() : "—")],
                    ...((r.clearedAt ? [["Cleared at", new Date(r.clearedAt).toLocaleString("en-IN")]] : []) as [string, string][]),
                  ];
                  const methodU = (r.paymentMethod || "").toUpperCase();
                  const finalLabel = r.status === "open"
                    ? "BILL DUE"
                    : isWaived
                    ? "WAIVED · ₹0 COLLECTED"
                    : methodU ? `COLLECTED · ${methodU}` : "COLLECTED";
                  const finalVal = r.status === "open" ? (r.amountDue || 0) : isWaived ? 0 : (typeof r.finalAmount === "number" ? r.finalAmount : (r.amountDue || 0));
                  const finalColor = r.status === "open" ? "#7A5400" : isWaived ? "#000" : "#0B6E63";
                  const finalBg = r.status === "open" ? "#FFE9A8" : isWaived ? "#E4E4E4" : "#C7EFE8";
                  // 🆕 2026-06-24 (Khushi) — ONE single stacked table per NC tab
                  // (was 3 separate cards). Order top→bottom: ITEMS → BILL →
                  // DETAILS, each as a section inside one bordered card so the
                  // whole tab reads as a single receipt.
                  const blackHead: React.CSSProperties = { display: "grid", gridTemplateColumns: "1fr auto", gap: 10, padding: "10px 14px", background: "#000", color: "#fff", fontSize: 11, fontWeight: 800, letterSpacing: 1.2 };
                  const sectionHead: React.CSSProperties = { padding: "10px 14px", background: "#F4F4F0", borderTop: "2px solid #000", borderBottom: "1px solid #000", fontSize: 11, fontWeight: 800, letterSpacing: 1.2, color: "#000" };
                  const lineRow: React.CSSProperties = { display: "flex", justifyContent: "space-between", gap: 12, padding: "8px 14px", borderTop: "1px solid #F0F0EC", fontSize: 13 };
                  return (
                    <div style={{ padding: "16px 16px 18px 44px", background: "#FBFBF9", borderTop: "2px solid #000" }}>
                      <div style={{ border: "2px solid #000", borderRadius: 8, overflow: "hidden", background: "#fff", width: "100%" }}>
                        {/* ITEMS */}
                        <div style={blackHead}><span>ITEMS</span><span>AMOUNT</span></div>
                        {items.length === 0 && <div style={{ padding: "10px 14px", fontSize: 13, color: "#6B6B6B", fontWeight: 600 }}>No items</div>}
                        {items.map((it, i) => (
                          <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 10, padding: "8px 14px", borderTop: i ? "1px solid #EDEDE8" : "none", fontSize: 13, alignItems: "center" }}>
                            <span style={{ fontWeight: 700, color: "#000" }}>{it.qty || 0}× {it.n ?? it.name ?? ""}{it.free ? " · COMP" : ""}</span>
                            <span style={{ fontFamily: "'Space Grotesk', monospace", fontWeight: 800, color: it.free ? "#0B6E63" : "#000" }}>{it.free ? "FREE" : `₹${((it.qty || 0) * (it.p ?? it.price ?? 0)).toLocaleString("en-IN")}`}</span>
                          </div>
                        ))}

                        {/* BILL */}
                        <div style={sectionHead}>BILL</div>
                        {money.map(([k, v, c], i) => (
                          <div key={i} style={{ ...lineRow, borderTop: i ? "1px solid #F0F0EC" : "none" }}>
                            <span style={{ color: "#6B6B6B", fontWeight: 700 }}>{k}</span>
                            <span style={{ color: c, fontWeight: 800, fontFamily: "'Space Grotesk', monospace" }}>{v}</span>
                          </div>
                        ))}
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "11px 14px", borderTop: "2px solid #000", background: finalBg }}>
                          <span style={{ color: finalColor, fontWeight: 900, fontSize: 13, letterSpacing: 0.5 }}>{finalLabel}</span>
                          <span style={{ color: finalColor, fontWeight: 900, fontSize: 18, fontFamily: "'Space Grotesk', monospace" }}>₹{finalVal.toLocaleString("en-IN")}</span>
                        </div>

                        {/* DETAILS */}
                        <div style={sectionHead}>DETAILS</div>
                        {meta.map(([k, v], i) => (
                          <div key={i} style={{ ...lineRow, borderTop: i ? "1px solid #F0F0EC" : "none" }}>
                            <span style={{ color: "#6B6B6B", fontWeight: 700 }}>{k}</span>
                            <span style={{ color: "#000", fontWeight: 800, textAlign: "right" }}>{v}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })}
          </div>
          </div>
        </div>
      )}
    </>
  );
}

export default function BarMode() {
  const { isLoggedIn, currentStaff, hasRole, activeMode, logout } = useStaff();
  // 🆕 2026-12-09 — keep peak config + server clock warm for KOT/Bill markers.
  useEffect(() => { ensurePeakPricingWarm(); startServerClock(); }, []);
  const [staffName, setStaffName] = useState<string | null>(() => sessionStorage.getItem("hod_bar_staff") || null);

  // 🔴 2026-05-25 (code review fix) — Force local logout when global session
  // clears OR multi-role user switches away from bartender mode.
  useEffect(() => {
    if (!staffName) return;
    const stillBartender = isLoggedIn && currentStaff && hasRole("bartender") && (!activeMode || activeMode === "bartender");
    if (!stillBartender) {
      sessionStorage.removeItem("hod_bar_staff");
      setStaffName(null);
    }
  }, [isLoggedIn, currentStaff, hasRole, activeMode, staffName]);

  if (!staffName) return <BarLogin onLogin={setStaffName} />;
  return <BarMain staffName={staffName} onLogout={() => { logout(); sessionStorage.removeItem("hod_bar_staff"); setStaffName(null); }} />;
}
