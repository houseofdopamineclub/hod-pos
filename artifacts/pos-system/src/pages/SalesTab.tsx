// ─────────────────────────────────────────────────────────────────────────
//  💰 SALES  —  Boss Mode whole-venue sales over a date range
// ─────────────────────────────────────────────────────────────────────────
//  Combines BAR + TABLES + NC for the WHOLE venue (all floors — per-floor
//  splits already live in Captain/Bar modes). Loads ON DEMAND (one-shot range
//  getDocs only when the owner taps LOAD) so idle Boss Mode pays zero reads.
//  All money math is re-used from lib/venue-sales.ts (which mirrors LiveReports
//  + BarMode to the rupee). Gumroad theme, fail-open.
// ─────────────────────────────────────────────────────────────────────────
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { createPortal } from "react-dom";
import {
  PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import { getOperationalNightStr, zeroTenderMix, addCoverTender, tenderMixTotal, TENDER_BUCKETS, TENDER_LABELS } from "@/lib/utils-pos";
import { useEffectiveMenu } from "@/lib/use-effective-menu";
import { targetRequest } from "@/lib/target-report-client";
import {
  getVenueSalesCached, peekVenueSalesLocal, fetchVenueRange, buildSalesTickets,
  buildRunningTickets, buildAccountSummary,
  type VenueSalesResult, type VenueSales, type PaymentMix,
} from "@/lib/venue-sales";
import { isHodItemTobacco, getBillKotPrintsByRange } from "@/lib/firestore-hod";
import { checkManagerPin } from "@/lib/manager-pin";
import { useStaff } from "@/lib/staff-context";
import {
  subscribeOpenNc, fetchNcForRange, fetchNcBillDueRoundsForNight, addBillDuePayment,
  fetchSettledBillDueRange, fetchBillDueByBilledRange, backfillBillDueInvoiceNumbers, type BillDueBackfillDetail,
  type BillDueDoc, type NcPaymentMethod,
} from "@/lib/bill-due";
// 🆕 2026-06-30 (Khushi) — the per-mode "Live Reports" buttons were removed from
// Door / Bar / Captain. Those reports now live here as sub-tabs under Sales. Each
// report self-subscribes ONLY while its sub-tab is mounted (cost-safe).
import LiveReports from "./LiveReports";
import { LiveReportsModal } from "./DoorMode";
import { BarReportsModal } from "./BarMode";
// 🆕 2026-07-16 — the headline money tiles + the payment-mode table now come
// from the SAME engine as the accountant-tested GST report (AuditPage CSV):
// noon→noon club nights, reprint-dedup, NC exclusion, HODENT Prepaid cap.
import { fetchGstRange, fetchGstRangeCached, nightSettledAtMs, GST_NIGHT_SCHEMA, BILL_MODE_COLS, type GstSummary, type GstNightSummary } from "@/lib/gst-engine";
import { resolveItemwiseBillFloor } from "@/lib/itemwise-floor";
import {
  buildNcItemRows, ncItemwiseCsv, fetchCompTablesForRange, dueRowsForRange, duePaymentsCsv,
  monthBounds, downloadTextFile,
} from "@/lib/nc-reports";

// ── Gumroad theme tokens (match LiveReports / AdminPage) ──
const C = { ink: "#000", grey: "#6B6B6B", bg: "#F4F4F0", card: "#fff", accent: "#23A094", pink: "#FF90E8" };
const NUM_FONT = "'Space Grotesk', sans-serif";
const SHADOW_SM = "2px 2px 0px #000";

// 🧨 RESET TONIGHT — REMOVED ENTIRELY (owner order 2026-07-22): the July test-
// week reset is what permanently deleted the pre-Jul-13 bills/KOTs. The owner
// declared bills/KOTs/audit records must be kept for YEARS, so the wipe
// machinery (UI + resetTonightData in firestore-hod.ts) is gone for good.
// If a test night ever needs clearing again, do it deliberately from the
// Firebase console — never from a button inside the POS.

const inr = (n: number) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`;
// 🆕 2026-07-01 (Khushi) — human duration for the NC bill-due LIFETIME column
// (how long a running tab has been open, or how long a settled one took to
// clear). Compact: "3d 4h" / "5h 12m" / "42m" / "just now".
const fmtDur = (ms: number) => {
  if (!ms || ms < 0 || !isFinite(ms)) return "—";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${mm}m`;
  return `${mm}m`;
};
// createdAt is a Firestore Timestamp {seconds}; clearedAt is an ISO string.
const createdMs = (d: BillDueDoc) => (d.createdAt?.seconds || 0) * 1000;
const clearedMs = (d: BillDueDoc) => { const t = d.clearedAt ? new Date(d.clearedAt).getTime() : 0; return isNaN(t) ? 0 : t; };
const fmt = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
const parse = (night: string) => { const [y, m, d] = night.split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const shiftDays = (night: string, delta: number) => { const dt = parse(night); dt.setDate(dt.getDate() + delta); return fmt(dt); };

type Preset = "today" | "yesterday" | "week" | "month" | "lastmonth" | "custom";

// 🆕 2026-07-03 (Khushi) — ITEM-WISE report categories (Digitory "MenuItem
// Report" style). LIQUOR = alcoholic drinks, NAB = non-alcoholic beverages,
// SMOKES = cigarettes/tobacco (name-matched, same rule as the bill math).
type ItemCat = "all" | "food" | "liquor" | "nab" | "smoke";
const ITEM_CAT_META: Array<{ id: ItemCat; label: string; file: string }> = [
  { id: "all", label: "ALL ITEMS", file: "AllItems" },
  { id: "food", label: "🍲 FOOD", file: "Food" },
  { id: "liquor", label: "🥃 LIQUOR", file: "Liquor" },
  { id: "nab", label: "🥤 NAB", file: "NAB" },
  { id: "smoke", label: "🚬 SMOKES", file: "Smokes" },
];

function rangeForPreset(p: Preset, today: string): { start: string; end: string } {
  const dt = parse(today);
  switch (p) {
    case "today": return { start: today, end: today };
    case "yesterday": { const y = shiftDays(today, -1); return { start: y, end: y }; }
    case "week": return { start: shiftDays(today, -6), end: today };
    case "month": return { start: `${fmt(dt).slice(0, 7)}-01`, end: today };
    case "lastmonth": {
      const firstThis = new Date(dt.getFullYear(), dt.getMonth(), 1);
      const endPrev = new Date(firstThis); endPrev.setDate(0);
      const startPrev = new Date(endPrev.getFullYear(), endPrev.getMonth(), 1);
      return { start: fmt(startPrev), end: fmt(endPrev) };
    }
    default: return { start: today, end: today };
  }
}

const PAY_META: Array<{ key: keyof PaymentMix; label: string; color: string }> = [
  { key: "wallet", label: "Wallet", color: "#FF90E8" },
  { key: "cash", label: "Cash", color: "#23A094" },
  { key: "card", label: "Card", color: "#2563EB" },
  { key: "upi", label: "UPI", color: "#7C3AED" },
  { key: "online", label: "Online", color: "#0EA5E9" },
  { key: "aggregator", label: "Aggregator", color: "#F59E0B" },
  { key: "comp", label: "Comp", color: "#9CA3AF" },
  { key: "other", label: "Other", color: "#6B7280" },
];

// 🆕 2026-07-16 (owner) — the Payment Methods pie + the mode table below it now
// show the GST-REPORT per-invoice payment split (recon.sum.byMode) instead of
// the old accrual Cash/Card/UPI/Other tender mix, so the pie ties to the same
// numbers as the money tiles + GST CSV. One color per GST mode column.
const MODE_COLORS: Record<string, string> = {
  Cash: "#23A094",
  Card: "#2563EB",
  UPI: "#7C3AED",
  Prepaid: "#F59E0B",
  Swiggy: "#FC8019",
  Zomato: "#E23744",
  EazyDiner: "#4C1D95",
  Magicpin: "#EC4899",
  "Bill Due": "#6B7280",
  "Other / unallocated": "#9CA3AF",
};

// 🆕 2026-08-02 (owner) — `ownerView`: read-only owners' viewer mode used by
// the standalone /venue-sales page (no staff login). Locks the page to the
// VENUE SALES sub-tab, hides ALL download buttons (CSV / per-ticket /
// item-wise — owner wants a view-only screen), and silently re-loads the
// range every 3 minutes so tonight's numbers stay live without any tapping.
export default function SalesTab({ ownerView = false }: { ownerView?: boolean } = {}) {
  const today = useMemo(() => getOperationalNightStr(), []);
  // 🆕 2026-08-06 (owner) — WHO is logged in, for the bill-due settle
  // permission. STRICT per-staff flag (Staff CRM → "Settle bill dues"):
  // no implicit admin/manager pass. ownerView (/venue-sales) has no staff
  // login → always locked there.
  const { currentStaff } = useStaff();
  const canSettleDues = !ownerView && currentStaff?.canSettleBillDue === true;
  const MENU_ITEMS = useEffectiveMenu();
  const foodNames = useMemo(
    () => new Set((MENU_ITEMS as Array<{ group?: string; name?: string }>)
      .filter((m) => m.group === "food")
      .map((m) => String(m.name || "").toLowerCase().replace(/\s+/g, " ").trim())),
    [MENU_ITEMS],
  );

  const [preset, setPreset] = useState<Preset>("today");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState<VenueSalesResult | null>(null);
  const [loadedRange, setLoadedRange] = useState("");
  // The date bounds that the CURRENT `result` was actually loaded for. The NC
  // dashboard's comp fetch keys off THESE (not the live From/To inputs) so
  // changing the inputs WITHOUT tapping LOAD never triggers an off-range fetch.
  const [loadedBounds, setLoadedBounds] = useState<{ s: string; e: string } | null>(null);
  const [cacheNote, setCacheNote] = useState("");
  const [walletHistory, setWalletHistory] = useState<"none" | "pending" | "complete" | "incomplete">("none");
  const venueLoadSequence = useRef(0);
  const [ticketBusy, setTicketBusy] = useState(false);
  const [itemBusy, setItemBusy] = useState(false);
  const [itemCat, setItemCat] = useState<ItemCat>("all");
  // 🆕 2026-07-16 (owner) — report-matched headline numbers. Computed
  // automatically after every LOAD with the EXACT same pipeline the GST report
  // uses (fetchGstRange: posKOTs bills, reprint-dedup, NC exclusion, HODENT
  // Prepaid cap), so the money tiles + payment-mode table tie to the GST
  // report CSV to the rupee. Display-only — changes no report.
  const [reconBusy, setReconBusy] = useState(false);
  const reconSeq = useRef(0); // request token — only the LATEST reconcile may write state
  const [recon, setRecon] = useState<null | {
    sum: GstSummary; invoiceCount: number; food: number; drink: number;
    // 🆕 2026-07-16 — per-night GST summaries (same engine) so the Daily
    // Breakdown table + CSV read the SAME numbers as the headline tiles.
    perNight: Record<string, GstNightSummary>;
  }>(null);
  // norm-name → menu info, for classifying stored round items whose t/alc tags
  // are missing (old rows). Fail-open: unknown name → billing defaults.
  const menuInfo = useMemo(() => {
    const m = new Map<string, { group: string; isAlcohol: boolean }>();
    for (const it of MENU_ITEMS as Array<{ name?: string; group?: string; isAlcohol?: boolean }>) {
      const k = String(it.name || "").toLowerCase().replace(/\s+/g, " ").trim();
      if (k && !m.has(k)) m.set(k, { group: String(it.group || ""), isAlcohol: !!it.isAlcohol });
    }
    return m;
  }, [MENU_ITEMS]);
  const autoLoaded = useRef(false);
  const [subTab, setSubTab] = useState<"venue" | "nc" | "door" | "bar" | "captain" | "sales">("venue");

  const applyPreset = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") { const r = rangeForPreset(p, today); setStart(r.start); setEnd(r.end); }
  };

  const load = async () => {
    if (loading) return;
    autoLoaded.current = true; // any load (auto, manual, or refresh) cancels the pending auto-load fallback
    let s = start, e = end;
    if (s > e) { const t = s; s = e; e = t; setStart(s); setEnd(e); }
    const sameRange = loadedBounds?.s === s && loadedBounds?.e === e;
    const requestSequence = ++venueLoadSequence.current;
    // Only the damaged archival period is overlaid. Current-month reads,
    // invoices, GST caches and all payment/billing paths stay unchanged.
    const recoverWallets = s >= "2026-09-01" && e <= "2026-10-31";
    setWalletHistory(recoverWallets ? "pending" : "none");
    let paintedNewRange = false;
    setLoading(true); setErr("");
    // A refresh of the SAME range keeps the verified tiles on screen while the
    // compact summaries are checked. A genuinely different range must not mix
    // its venue rows with the previous range's GST totals.
    if (!sameRange) setRecon(null);
    try {
      // 🆕 2026-07-16 — start the GST-engine compute IN PARALLEL with the
      // venue engine (it only needs the date bounds). Before, it started only
      // AFTER the venue fetch finished, so total wall time was engine A +
      // engine B; now it's max(A, B). Errors still surface via setErr inside.
      void loadReconcile({ s, e });
      // ⚡ 2026-08-08 (owner: "instant") — if every night in the range is a
      // past night already saved on THIS tablet, paint those numbers NOW
      // (zero network), then let the real load below verify + replace them.
      const peek = recoverWallets ? null : peekVenueSalesLocal(s, e, today);
      if (peek) {
        paintedNewRange = true;
        setResult(peek);
        setLoadedRange(s === e ? s : `${s} → ${e}`);
        setLoadedBounds({ s, e });
        setCacheNote("Saved on this device — double-checking…");
      }
      const res = await getVenueSalesCached(s, e, today, foodNames);
      if (requestSequence !== venueLoadSequence.current) return;
      if (recoverWallets) {
        try {
          const history = await targetRequest<{ nights: Record<string, {unredeemed:number;redeemed:number;loaded:number}>; missing: string[] }>(
            "historicalWalletSummary", { from: s, to: e });
          if (requestSequence !== venueLoadSequence.current) return;
          if (history.missing.length) setWalletHistory("incomplete");
          else {
            // Replace, never add to an existing cached balance. Display/export
            // copy only: no write to daily_summaries or the local financial cache.
            res.total = { ...res.total,
              notRedeemed: Object.values(history.nights).reduce((a,b)=>a+b.unredeemed,0)/100,
              redeemed: Object.values(history.nights).reduce((a,b)=>a+b.redeemed,0)/100 };
            res.perNight = res.perNight.map(n => ({ ...n,
              notRedeemed: history.nights[n.night].unredeemed/100,
              redeemed: history.nights[n.night].redeemed/100 }));
            setWalletHistory("complete");
          }
        } catch {
          if (requestSequence !== venueLoadSequence.current) return;
          setWalletHistory("incomplete");
        }
      }
      setResult(res);
      setLoadedRange(s === e ? s : `${s} → ${e}`);
      setLoadedBounds({ s, e });
      const saved = res.fromCache;
      const fresh = res.computed;
      const liveN = res.live;
      const bits: string[] = [];
      if (saved) bits.push(`${saved} saved`);
      if (fresh) bits.push(`${fresh} newly saved`);
      if (liveN) bits.push(`${liveN} live`);
      setCacheNote(bits.length ? `Nights: ${bits.join(" · ")}. Past nights load almost free next time.` : "");
    } catch {
      if (requestSequence !== venueLoadSequence.current) return;
      setErr("Could not load sales. Please try again.");
      // Never blank a previously rendered same-range dashboard because a
      // background verification failed. For a new range, retain only a valid
      // local-cache paint; otherwise clear the stale old-range result.
      if (!sameRange && !paintedNewRange) {
        setResult(null);
        setCacheNote("");
      }
    } finally {
      if (requestSequence === venueLoadSequence.current) setLoading(false);
    }
  };

  // Auto-load TODAY the first time Sales opens so the owner sees tonight's live
  // numbers instantly (no need to tap LOAD). Waits for the menu so the food/drink
  // split is right; a 1.2s fallback fires even if the menu never populates.
  useEffect(() => {
    if (subTab !== "venue") return;
    if (autoLoaded.current) return;
    if (MENU_ITEMS.length === 0) return;
    autoLoaded.current = true;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [MENU_ITEMS, subTab]);
  useEffect(() => {
    const id = setTimeout(() => {
      if (subTab === "venue" && !autoLoaded.current) { autoLoaded.current = true; void load(); }
    }, 1200);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab]);

  // 🆕 2026-08-02 (owner) — ownerView live refresh: re-run the SAME load()
  // every 3 min, but only while the loaded range touches tonight (past ranges
  // never change; nightly cache makes tonight's re-load the only real cost).
  const liveTickRef = useRef<{ load: () => Promise<void>; endsToday: boolean }>({ load, endsToday: false });
  liveTickRef.current = { load, endsToday: !!loadedBounds && loadedBounds.e >= today };
  useEffect(() => {
    if (!ownerView) return;
    const id = setInterval(() => {
      if (liveTickRef.current.endsToday) void liveTickRef.current.load();
    }, 180_000);
    return () => clearInterval(id);
  }, [ownerView]);

  // ── CSV (multi-section, BOM so Excel opens it cleanly) ──
  const downloadCsv = () => {
    if (!result) return;
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const t = result.total;
    const L: string[] = [];
    L.push(`HOD Whole-Venue Sales,${esc(loadedRange)}`);
    L.push(`Nights,${result.perNight.length}`);
    L.push("");
    L.push("SUMMARY");
    L.push("Metric,Amount Rs");
    // 🆕 2026-07-07 (Khushi) — comps are OUT of Net/Gross (matches the tiles).
    const rows: Array<[string, number]> = [
      ["Net Sales (excl comps)", t.netSales - t.compNet], ["Gross Sales (excl comps)", t.grossSales - t.compGross],
      ["  Tables Net", t.tableNet - t.compNet], ["  Bar Net (incl NC chargeable)", t.barNet],
      ["Total Orders", t.orders], ["Total Guests", t.guests],
      ["Food Sales", t.foodSales], ["Drink Sales", t.drinkSales],
      ["Service Charge", t.serviceCharge], ["Tax (GST)", t.tax],
      ["Discount (total)", t.discount], ["  In-house Discount", t.inhouseDiscount], ["  Aggregator Discount", t.aggregatorDiscount],
      ["Cover Charges Collected at Door", t.coverChargesAtDoor], ["Recharges Made", t.recharges],
      ["Redeemed (wallet money actually spent)", t.redeemed],
      ["Not Redeemed (balance left in wallets)", t.notRedeemed],
      ["NC Comp Given (comp+waived+disc)", t.ncComp + t.ncDiscount + t.ncWaived],
      ["  NC Comp (Rs1000 lines)", t.ncComp], ["  NC Waived", t.ncWaived], ["  NC Discount", t.ncDiscount],
      ["NC Due (chargeable)", t.ncDue],
    ];
    for (const [k, v] of rows) {
      const unknown = walletHistory !== "none" && (
        /Cover Charges|Recharges|Guests/.test(k) ||
        (walletHistory !== "complete" && /Redeemed|redeemed/.test(k)));
      L.push([k, unknown ? "Unavailable — historical detail missing" : Math.round(v)].map(esc).join(","));
    }
    L.push("");
    L.push("PAYMENT METHODS (real tender collected - cash/card/UPI into the drawer)");
    L.push("Method,Amount Rs");
    for (const m of PAY_META) L.push([m.label, Math.round(t.pay[m.key])].map(esc).join(","));
    // 🆕 2026-07-16 — GROSS SALES TALLY section removed (owner request): the
    // tiles + payment-mode table now come from the GST-report engine instead.
    if (t.pay.aggregator > 0) {
      L.push("");
      L.push("AGGREGATOR PAYMENTS (paid via food app - net = received after platform cut; excluded from in-house Net/Gross)");
      L.push("Platform,Gross Printed Rs,Discount Rs,Net Received Rs");
      for (const [key, label] of [["zomato", "Zomato"], ["swiggy", "Swiggy"], ["eazydiner", "EazyDiner"], ["other", "Other"]] as const) {
        const a = t.aggByPlatform[key];
        if (a.gross <= 0 && a.net <= 0) continue;
        L.push([label, Math.round(a.gross), Math.round(a.disc > 0 ? a.disc : Math.max(0, a.gross - a.net)), Math.round(a.net)].map(esc).join(","));
      }
    }
    L.push("");
    // 🆕 2026-07-16 — money columns per night = GST engine (same as the tiles
    // + Daily Breakdown table). Blank when the GST numbers haven't loaded —
    // never a silently-different accrual figure.
    L.push("DAILY BREAKDOWN (Net/Gross/Orders/SC/Tax/Discount = GST report engine; Source=Settle Records when bill prints are missing for that night)");
    L.push(["Night", "Net", "Gross", "Orders", "Guests", "Service Charge", "Tax", "Discount", "Recharges", "Redeemed", "Not Redeemed", "Source"].join(","));
    for (const n of result.perNight) {
      const en = eff?.perNight[n.night];
      L.push([n.night,
        en ? Math.round(en.net) : "", en ? Math.round(en.gross) : "", en ? en.orders : "", walletHistory === "none" ? n.guests : "",
        en ? Math.round(en.sc) : "", en ? Math.round(en.tax) : "", en ? Math.round(en.discount) : "",
        walletHistory === "none" ? Math.round(n.recharges) : "",
        walletHistory === "none" || walletHistory === "complete" ? Math.round(n.redeemed) : "",
        walletHistory === "none" || walletHistory === "complete" ? Math.round(n.notRedeemed) : "",
        en ? (en.fallback ? "Settle Records" : "GST Invoices") : ""].map(esc).join(","));
    }
    const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `HOD_VenueSales_${start}_to_${end}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // ── PER-TICKET SALES REPORT (Digitory-style) — one-shot range fetch on tap ──
  // A SETTLEMENT view: one row per fully-settled F&B bill (tables + bar covers),
  // tender columns sum to each Total. Re-fetches raw docs on demand (same cheap
  // one-shot getDocs the dashboard uses); idle Boss Mode pays zero extra reads.
  const downloadTicketCsv = async () => {
    if (ticketBusy) return;
    let s = start, e = end;
    if (s > e) { const tmp = s; s = e; e = tmp; }
    setTicketBusy(true); setErr("");
    try {
      const raw = await fetchVenueRange(s, e);
      const tickets = buildSalesTickets(raw);

      // ── posKOTs FALLBACK ────────────────────────────────────────────────────
      // buildSalesTickets reads tableReservations + covers. Bills whose
      // tableReservation was never marked "paid" (unusual payment mode, proxy
      // tables, table reuse, captain printed but didn't close, late-night timing
      // gap between download and settlement) appear in the Audit CSV (posKOTs)
      // but would otherwise be invisible here. Fetch the posKOT bill records for
      // the same range and add any HOD-invoiced bill not already in tickets so
      // Audit and Sales Report are always in sync.
      try {
        // 11 AM IST = 5:30 AM UTC on the same calendar date.
        // Window: 11:00 AM IST (event open) → 11:00 AM IST next day (non-overlapping).
        // Bills printed between 2-4 AM are included; late settlements after 11 AM
        // the next day fall into that day's report, keeping each night clean.
        const nightToMs = (night: string) => {
          const [ny, nm, nd] = night.split("-").map(Number);
          return Date.UTC(ny, nm - 1, nd, 5, 30, 0);
        };
        // 🆕 2026-07-25 — PRE-PAYMENT view copies are not money; skip them here
        // (same exclusion as the GST register) so the fallback never books them.
        const { bills: kotBillsRaw } = await getBillKotPrintsByRange(nightToMs(s), nightToMs(e) + 86_400_000);
        const kotBills = kotBillsRaw.filter((b) => !b.prePayment);
        const seenInv = new Set(tickets.map((t) => t.ticketNo));
        // 🆕 2026-07-12 (owner — "T3 KAVYA TEST ₹263 phantom Cash") — NC
        // CROSS-REFERENCE, mirroring the GST register's exclusion: when a table
        // is comped AFTER its numbered bill printed, the NC comp/ladies/owner
        // settlement stamps the EXACT invoice number it replaced
        // (sourceInvoiceNumber / sourceInvoiceNumbers[]). Such a print carries
        // no payment of its own, so without this check the fallback bucketed
        // its total under "Cash" (kotTenderOf("") → cash) — money that was
        // never collected. MONEY-SAFETY GATE (same as the GST register): a
        // print with a recorded paymentMethod or tenders[] is NEVER dropped,
        // even if an NC stamp points at it — hiding a real sale is worse than
        // over-reporting.
        const baseRef = (bn: string) => bn.replace(/-\d+$/, "");
        const ncSourceInvoices = new Set<string>();
        for (const n of raw.nc || []) {
          if (n.kind !== "comp" && n.kind !== "ladies" && n.kind !== "owner") continue;
          for (const src of [n.sourceInvoiceNumber, ...(n.sourceInvoiceNumbers || [])]) {
            if (src) { ncSourceInvoices.add(String(src)); ncSourceInvoices.add(baseRef(String(src))); }
          }
        }
        const isNcPm = (pm: string): boolean => {
          const t = (pm || "").toLowerCase().replace(/[\s_]/g, "");
          return t === "nccomp" || (t.startsWith("nc") && t.includes("comp")) ||
            t === "complimentary" || t.startsWith("complimentary") ||
            t.startsWith("ladiesfree") || t === "owner" || t.startsWith("owner") ||
            t === "waived";
        };
        const kotTenderOf = (method: string): "cash" | "swiggy" | "zomato" | "token" | "card" | "due" | "upi" | "prepaid" => {
          const m = (method || "").toLowerCase();
          if (m.includes("wallet") || m.includes("prepaid")) return "prepaid";
          if (m.includes("cash")) return "cash";
          if (m.includes("card")) return "card";
          if (m.includes("upi") || m.includes("online") || m.includes("razorpay")) return "upi";
          if (m.includes("due") || m.includes("credit") || m.includes("later")) return "due";
          if (m.includes("swiggy")) return "swiggy";
          if (m.includes("zomato")) return "zomato";
          return "cash";
        };
        for (const b of kotBills) {
          if (b.isDuplicate) continue;
          if (!b.billNumber || !/^HOD\d+/.test(b.billNumber)) continue; // HOD-numbered invoices only
          if (seenInv.has(b.billNumber)) continue;                       // already in report
          if (isNcPm(b.paymentMethod)) continue;                        // NC/comp/owner → excluded
          // Comped-after-print: no payment recorded on the print AND an NC
          // settlement stamps this invoice number → it lives in the GST file's
          // NC Register, not here. (Prints WITH recorded money always stay.)
          const hasTender = Boolean(b.paymentMethod) || (b.tenders && b.tenders.length > 0);
          if (!hasTender &&
              (ncSourceInvoices.has(b.billNumber) || ncSourceInvoices.has(baseRef(b.billNumber)))) continue;
          if ((b.total || 0) <= 0) continue;
          seenInv.add(b.billNumber);
          const tax = (b.cgst || 0) + (b.sgst || 0);
          const net = Math.max(0, (b.subtotal || 0) - (b.discount || 0));
          const roundOff = Math.round((b.total - (net + (b.serviceCharge || 0) + tax)) * 100) / 100;
          const row = {
            ticketNo: b.billNumber, night: s, guests: 1,
            closeAt: b.at,
            basePrice: b.subtotal || 0, discount: b.discount || 0, netSales: net,
            serviceCharge: b.serviceCharge || 0, tax, roundOff, total: b.total,
            postTaxDiscount: false,
            cash: 0, swiggy: 0, zomato: 0, token: 0, card: 0, due: 0, upi: 0, prepaid: 0,
            items: b.items.map((it) => ({ n: it.n, qty: it.qty || 1, line: (it.p || 0) * (it.qty || 1) })),
          };
          // Attribute tender columns: prefer the tenders[] split (settle-time prints),
          // fall back to bucketing the whole total under the paymentMethod string.
          if (b.tenders && b.tenders.length > 0) {
            let rem = b.total;
            for (const tn of b.tenders) {
              const col = kotTenderOf(tn.method);
              const take = Math.min(Math.max(0, tn.amount), rem);
              row[col] += take; rem -= take;
            }
            if (rem > 0.01) row[kotTenderOf(b.paymentMethod)] += rem;
          } else {
            row[kotTenderOf(b.paymentMethod)] += b.total;
          }
          tickets.push(row);
        }
      } catch {
        // posKOTs fallback is best-effort: if the fetch fails, the main
        // tickets still download correctly (never block the primary report).
      }
      // ── end posKOTs fallback ────────────────────────────────────────────────

      const esc = (v: unknown) => { const str = v == null ? "" : String(v); return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str; };
      const money = (n: number) => (!n ? "" : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })); // blank on 0 (matches Digitory)
      const moneyT = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });            // totals always show
      const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const dt = (iso: string) => { const d = new Date(iso || 0); if (isNaN(d.getTime())) return ""; const p = (x: number) => String(x).padStart(2, "0"); return `${p(d.getDate())}-${MON[d.getMonth()]}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
      const HEADERS = ["Ticket No", "Total Checks", "Guest Count", "Close Date Time", "Base Price", "Discount", "Net Sales", "Total Charge", "Total Tax", "Round Off", "Total", "Cash", "SWIGGY", "ZOMATO", "Token", "Card", "Due Payment", "UPI", "Prepaid", "Items"];
      const sum = tickets.reduce((a, r) => {
        a.guests += r.guests; a.basePrice += r.basePrice; a.discount += r.discount; a.netSales += r.netSales;
        a.serviceCharge += r.serviceCharge; a.tax += r.tax; a.roundOff += r.roundOff; a.total += r.total;
        a.cash += r.cash; a.swiggy += r.swiggy; a.zomato += r.zomato; a.token += r.token;
        a.card += r.card; a.due += r.due; a.upi += r.upi; a.prepaid += r.prepaid;
        return a;
      }, { guests: 0, basePrice: 0, discount: 0, netSales: 0, serviceCharge: 0, tax: 0, roundOff: 0, total: 0, cash: 0, swiggy: 0, zomato: 0, token: 0, card: 0, due: 0, upi: 0, prepaid: 0 });
      const totalRow = (label: string) => [
        label, tickets.length, sum.guests, "",
        moneyT(sum.basePrice), moneyT(sum.discount), moneyT(sum.netSales), moneyT(sum.serviceCharge), moneyT(sum.tax), moneyT(sum.roundOff), moneyT(sum.total),
        money(sum.cash), money(sum.swiggy), money(sum.zomato), money(sum.token), money(sum.card), money(sum.due), money(sum.upi), money(sum.prepaid), "",
      ].map(esc).join(",");
      const L: string[] = [];
      L.push(["Sales Report", "House of Dopamine", `From : ${s}  To : ${e}`].map(esc).join(","));
      L.push("");
      L.push(HEADERS.map(esc).join(","));
      L.push(totalRow("House of Dopamine"));
      for (const r of tickets) {
        const itemStr = (r.items || []).map((it) => `${it.n} x${it.qty}`).join("; ");
        L.push([
          r.ticketNo, 1, r.guests, dt(r.closeAt),
          moneyT(r.basePrice), money(r.discount), moneyT(r.netSales), money(r.serviceCharge), money(r.tax), money(r.roundOff), moneyT(r.total),
          money(r.cash), money(r.swiggy), money(r.zomato), money(r.token), money(r.card), money(r.due), money(r.upi), money(r.prepaid), itemStr,
        ].map(esc).join(","));
      }
      L.push(totalRow("Total"));

      // 🆕 2026-07-07 (Khushi) — MONEY COLLECTED RECONCILIATION footer.
      // Same math as the Door Reports "TOTAL AMOUNT COLLECTED" tiles + the
      // "PAYMENT METHODS COLLECTED" box, computed from the SAME raw range this
      // report was built from, so the two views tally inside ONE file:
      //   A. money loaded into wallets  →  B. how it was physically paid
      //   C. spent vs still-in-wallets  →  D. bridge to the Prepaid column.
      // Restored archive wallets (coverArchive) count toward A/C like the tiles.
      const covers = [...(raw.covers || []), ...(raw.archivedCovers || [])];
      const cNum = (v: unknown) => { const n = Number(v); return isFinite(n) ? n : 0; };
      const doorCollected = covers.reduce((t, c) => t + Math.max(0, cNum(c.coverActivated) - cNum((c as { topUpTotal?: number }).topUpTotal)), 0);
      const totalRecharges = covers.reduce((t, c) => t + cNum((c as { topUpTotal?: number }).topUpTotal), 0);
      const customerTopups = covers.reduce((t, c) => {
        const txns = ((c as { transactions?: Array<{ type?: string; amount?: number }> }).transactions) || [];
        return t + txns.reduce((x, tx) => x + (tx.type === "online_topup" ? cNum(tx.amount) : 0), 0);
      }, 0);
      const cashierRecharges = Math.max(0, totalRecharges - customerTopups);
      const totalCollected = doorCollected + totalRecharges;
      const redeemed = covers.reduce((t, c) => t + Math.max(0, cNum(c.coverActivated) - cNum(c.coverBalance)), 0);
      const notRedeemed = covers.reduce((t, c) => t + Math.max(0, cNum(c.coverBalance)), 0);
      const mix = zeroTenderMix();
      for (const c of covers) addCoverTender(mix, c as Parameters<typeof addCoverTender>[1]);
      // 🆕 2026-07-07 (Khushi) — DIRECT overage payments: bill amounts beyond
      // the wallet balance collected straight as cash/card/upi, NEVER loaded
      // into a wallet. Tracked per cover (directPaidTotal, already net of
      // voids) + a tender mix from the `${method}_direct` / `split_direct`
      // transactions. This money is NOT in "TOTAL AMOUNT COLLECTED" (that's
      // wallets only) — it gets its own lines so the drawer count still tallies.
      const directCollected = covers.reduce((t, c) => t + Math.max(0, cNum((c as { directPaidTotal?: number }).directPaidTotal)), 0);
      const dMix = { cash: 0, upi: 0, card: 0 };
      for (const c of covers) {
        const txns = ((c as { transactions?: Array<{ type?: string; amount?: number; split?: { cash?: number; upi?: number; card?: number } }> }).transactions) || [];
        for (const tx of txns) {
          const ty = String(tx.type || "");
          if (ty === "split_direct") {
            dMix.cash += cNum(tx.split?.cash); dMix.upi += cNum(tx.split?.upi); dMix.card += cNum(tx.split?.card);
          } else if (/^(cash|card|upi)_direct$/.test(ty)) {
            dMix[ty.replace("_direct", "") as "cash" | "upi" | "card"] += cNum(tx.amount);
          } else if (ty === "void-direct-refund") {
            dMix.cash -= cNum(tx.amount); // refunds handed back in cash by the cashier
          }
        }
      }
      // Bar-row Cash/Card/UPI = direct money + recharge money re-labelled.
      // Keep the two apart so the Section D wallet bridge stays exact.
      const barDirectTender = tickets.reduce((t, r) => t + (r.barCover ? cNum(r.directPaid) : 0), 0);
      const barRechargeTender = tickets.reduce((t, r) => t + (r.barCover ? r.cash + r.card + r.upi - cNum(r.directPaid) : 0), 0);
      // 🆕 2026-07-07 (Khushi) — split the Prepaid COLUMN into its two REAL
      // sources, both wallet money: (a) bar-cover rows = wallet spent at the
      // bar, (b) table rows = cover wallet redeemed by the captain against a
      // table bill (this is the same money the Captain report's "AMOUNT
      // REDEEMED FROM COVER WALLET" tile counts). Online advance-booking
      // payments are NOT in Prepaid — they land in the UPI column.
      const barPrepaid = tickets.reduce((t, r) => t + (r.barCover ? r.prepaid : 0), 0);
      const tablePrepaid = sum.prepaid - barPrepaid;
      // Residual can be ± : wallet spend with no settled bill here (NC / comp /
      // open tabs) pushes it positive; table bills settled TONIGHT from covers
      // opened on an EARLIER night (cross-night) push it negative.
      const walletOffBillsRaw = redeemed - sum.prepaid - barRechargeTender;
      const walletOffBills = Math.abs(walletOffBillsRaw) < 1 ? 0 : walletOffBillsRaw; // hide ±₹1 rounding noise
      // 🆕 Door-money attribution for Section C (accountant view): per cover,
      // leftover balance is attributed to DOOR money first — so "door redeemed"
      // matches the intuitive `collected at door − not redeemed` reading.
      let doorRedeemed = 0, doorStillInWallets = 0;
      for (const c of covers) {
        const door = Math.max(0, cNum(c.coverActivated) - cNum((c as { topUpTotal?: number }).topUpTotal));
        const dLeft = Math.min(Math.max(0, cNum(c.coverBalance)), door);
        doorStillInWallets += dLeft;
        doorRedeemed += door - dLeft;
      }
      const rechargeRedeemed = Math.max(0, redeemed - doorRedeemed);
      const kv = (label: string, v: number) => L.push([label, moneyT(Math.round(v))].map(esc).join(","));
      L.push("");
      L.push("");
      L.push([`MONEY COLLECTED RECONCILIATION (wallets) — same math as Door Reports Live tiles, for ${s} to ${e}`].map(esc).join(","));
      L.push("");
      L.push(["A. MONEY LOADED INTO WALLETS"].map(esc).join(","));
      kv("Collected at Door (Rs)", doorCollected);
      kv("Recharges by Cashier (Rs)", cashierRecharges);
      kv("Top Up Recharges by Customer — online (Rs)", customerTopups);
      kv("TOTAL AMOUNT COLLECTED (Rs)", totalCollected);
      if (directCollected > 0) {
        L.push("");
        L.push(["A2. DIRECT BILL PAYMENTS (bill overage collected as cash/card/upi — NEVER loaded into wallets, so NOT in the wallet total above)"].map(esc).join(","));
        kv("Direct payments — Cash (Rs)", dMix.cash);
        kv("Direct payments — UPI (Rs)", dMix.upi);
        kv("Direct payments — Card (Rs)", dMix.card);
        kv("TOTAL DIRECT PAYMENTS (Rs)", directCollected);
        kv("GRAND TOTAL IN DRAWER / BANK = WALLETS + DIRECT (Rs)", totalCollected + directCollected);
      }
      L.push("");
      L.push(["B. HOW THAT MONEY WAS PHYSICALLY PAID (verify: cash count / bank statement / card batch / Razorpay)"].map(esc).join(","));
      for (const b of TENDER_BUCKETS) kv(`${TENDER_LABELS[b]} (Rs)`, mix[b]);
      kv("TOTAL (= TOTAL AMOUNT COLLECTED) (Rs)", tenderMixTotal(mix));
      L.push("");
      L.push(["C. WHERE THE MONEY STANDS"].map(esc).join(","));
      kv("Total Amount Redeemed — spent by guests (Rs)", redeemed);
      kv("... of which DOOR money redeemed (Rs)", doorRedeemed);
      kv("... of which RECHARGE / top-up money redeemed (Rs)", rechargeRedeemed);
      kv("Total Not Redeemed — balance left in wallets (Rs)", notRedeemed);
      kv("... of which DOOR money still in wallets (Rs)", doorStillInWallets);
      kv("REDEEMED + BALANCE = COLLECTED (Rs)", redeemed + notRedeemed);
      kv("DOOR CHECK: door redeemed + door balance = COLLECTED AT DOOR (Rs)", doorRedeemed + doorStillInWallets);
      L.push("");
      L.push(["D. BRIDGE — WHY THE PREPAID COLUMN ABOVE IS NOT THE COLLECTED TOTAL"].map(esc).join(","));
      kv("Prepaid column above — TOTAL (Rs)", sum.prepaid);
      kv("... on BAR bills — wallet money spent at the bar (Rs)", barPrepaid);
      kv("... on TABLE bills — cover wallet redeemed against table bills, same money as Captain report tile (Rs)", tablePrepaid);
      kv("+ Bar recharges shown as Cash/Card/UPI above, not Prepaid (Rs)", barRechargeTender);
      if (barDirectTender > 0) {
        kv("(info) Bar bills also include DIRECT payments in Cash/Card/UPI — not wallet money, already counted in A2 (Rs)", barDirectTender);
      }
      kv("± Wallet spend timing difference — bills settled AFTER 11AM cutoff / NC / comp / open tabs / covers opened another night (Rs)", walletOffBills);
      kv("= TOTAL AMOUNT REDEEMED (Rs)", redeemed);
      L.push(["Note: unspent wallet balance never appears on any bill — it is money already collected and held."].map(esc).join(","));

      const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `HOD_SalesReport_${s}_to_${e}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      setErr("Could not build the sales report. Please try again.");
    } finally {
      setTicketBusy(false);
    }
  };

  // 🆕 2026-07-16 (owner) — GST-REPORT pipeline for the headline tiles.
  // Runs automatically after every LOAD: computes the EXACT numbers the
  // accountant-tested GST report CSV shows for the loaded range (fetchGstRange
  // — the report's OWN engine: posKOTs bill prints, reprint-dedup, NC
  // exclusion, HODENT Prepaid cap). FAIL-CLOSED: if any fetch inside fails,
  // the tiles show a red error instead of silently-lower numbers.
  // One extra range fetch per LOAD; display-only, changes no report.
  const loadReconcile = async (bounds?: { s: string; e: string }) => {
    const b = bounds ?? loadedBounds;
    if (!b) return;
    // Latest-wins: a rapid second LOAD bumps the token, so an in-flight compute
    // for the OLD range can never overwrite the new range's tiles (and never
    // blocks the new range from computing — no busy-flag early return).
    const seq = ++reconSeq.current;
    setReconBusy(true);
    try {
      // 🆕 2026-07-16 — cached per-night engine ("make it load in a second"):
      // finished nights come from tiny gst_night_summaries docs; only tonight
      // (+ any never-cached night) runs the full pipeline. Food/Drink split
      // classifier: stored t/alc tags first, menu-name lookup fallback, then
      // "drink" (billing default) — same rule as before, now applied per night.
      const g = await fetchGstRangeCached(b.s, b.e, (it) =>
        it.t ? it.t === "food" : foodNames.has((it.n || "").toLowerCase().replace(/\s+/g, " ").trim()), {
        classifyDepartment: (it) => {
          const name = it.n || "";
          const norm = name.toLowerCase().replace(/\s+/g, " ").trim();
          const menu = menuInfo.get(norm);
          if (it.t === "food" || (it.t == null && (menu?.group === "food" || foodNames.has(norm)))) return "FOOD";
          if (isHodItemTobacco({ n: name })) return "SMOKE";
          if (it.alc === false || (it.alc == null && menu && !menu.isAlcohol)) return "NAB";
          return "LIQUOR";
        },
      });
      if (seq !== reconSeq.current) return; // stale response for an old range — drop it
      setRecon({ sum: g.sum, invoiceCount: g.invoiceCount, food: g.food, drink: g.drink, perNight: g.perNight });
      setErr("");
    } catch {
      if (seq === reconSeq.current) {
        setErr("⚠️ Couldn't load the GST-report numbers for the money tiles — DO NOT read these figures yet. Tap LOAD to retry.");
      }
    } finally {
      if (seq === reconSeq.current) setReconBusy(false);
    }
  };

  // ── 🆕 2026-07-03 (Khushi) — ITEM-WISE SALES REPORT (Digitory "MenuItem
  // Report" columns), downloadable per category (ALL / FOOD / LIQUOR / NAB /
  // SMOKES) for any date range (Today / This Month / Last Month presets).
  // Built from the SAME settled tickets as the per-ticket Sales Report (same
  // one-shot range fetch — no new read paths, comp + NC excluded), so the
  // grand totals reconcile with that report. Each ticket's persisted
  // Discount / SC / Tax are allocated across its item lines proportionally,
  // respecting the bill rules (no SC on cigarettes; GST only on food + NAB
  // value + the full SC of SC-carrying items) — so category totals always sum
  // to the bills' recorded money, never a parallel recompute.
  const downloadItemwiseCsv = async () => {
    if (itemBusy) return;
    let s = start, e = end;
    if (s > e) { const tmp = s; s = e; e = tmp; }
    setItemBusy(true); setErr("");
    try {
      // 🆕 2026-08-04 (accountant) — REBUILT ON THE GST-REPORT ENGINE. The old
      // build used settled-ticket records (buildSalesTickets), which excludes
      // NC HOD-serial bills, treats aggregator platform cuts as discounts, and
      // could miss rounds — July showed Net ₹99.7L here vs the audit GST
      // report's ₹1.398Cr. Now the CSV walks the SAME deduped invoice set as
      // the Audit GST report (fetchGstRange), distributing each bill's
      // RECORDED discount / SC / GST across its printed item lines — so the
      // grand totals tie to the audit report to the rupee. Bills whose stored
      // lines don't sum to the bill subtotal (settle-healed bills carry no
      // line detail) get an explicit "(un-itemised bill amount)" adjustment
      // row instead of silently dropping money.
      const g = await fetchGstRange(s, e);
      const normName = (n: string) => n.toLowerCase().replace(/\s+/g, " ").trim();
      type Cls = Exclude<ItemCat, "all"> | "other";
      type Agg = { name: string; cls: Cls; qty: number; base: number; disc: number; sc: number; tax: number };
      const byItem = new Map<string, Agg>();
      // 🆕 2026-08-04 (owner) — per-bill-line detail rows (floor / date / time)
      type Det = { at: string; date: string; time: string; floor: string; table: string; bill: string; name: string; cls: Cls; qty: number; base: number; disc: number; sc: number; tax: number };
      const details: Det[] = [];
      const UNITEMISED = "(un-itemised bill amount)";
      for (const b of g.invoices) {
        // classify each printed line (stored tags first, effective-menu
        // fallback, then billing defaults: untagged drink = alcoholic)
        const lines: Array<{ name: string; norm: string; cls: Cls; qty: number; line: number }> = (b.items || [])
          .map((it) => {
            const name = String(it.n || "—");
            const norm = normName(name);
            const menu = menuInfo.get(norm);
            let cls: Cls;
            const isFood = it.t === "food" || (it.t == null && (menu?.group === "food" || foodNames.has(norm)));
            if (isFood) cls = "food";
            else if (isHodItemTobacco({ n: name })) cls = "smoke";
            else if (it.alc === false || (it.alc == null && menu && !menu.isAlcohol)) cls = "nab";
            else cls = "liquor";
            return { name, norm, cls, qty: Number(it.qty) || 0, line: (Number(it.p) || 0) * (Number(it.qty) || 0) };
          })
          .filter((l) => l.line !== 0 || l.qty !== 0);
        // Residual = bill subtotal − Σ lines. Non-zero on settle-healed bills
        // (no line detail) and price-edited bills. Kept as an explicit
        // adjustment line so Σ Base − Σ Discount === GST-report Net EXACTLY.
        const S0 = lines.reduce((a, l) => a + l.line, 0);
        const residual = (b.subtotal || 0) - S0;
        if (Math.abs(residual) > 0.005) lines.push({ name: UNITEMISED, norm: UNITEMISED, cls: "other", qty: 0, line: residual });
        const S = lines.reduce((a, l) => a + l.line, 0);
        if (lines.length === 0 || S === 0) continue; // genuinely ₹0 bill
        // proportional pre-tax discount — the register's recorded per-bill
        // discount is the truth being distributed
        const disc = lines.map((l) => (b.discount || 0) * (l.line / S));
        const wLine = (l: { line: number }, i: number) => Math.max(0, l.line - disc[i]);
        // SC weights: everything except cigarettes
        const scW = lines.map((l, i) => (l.cls === "smoke" ? 0 : wLine(l, i)));
        const scWS = scW.reduce((a, w) => a + w, 0);
        const sc = scW.map((w) => (scWS > 0 ? (b.serviceCharge || 0) * (w / scWS) : 0));
        // GST weights: food + NAB (+ adjustments) → value + own SC; liquor → own SC only; smokes → 0
        const txW = lines.map((l, i) =>
          l.cls === "smoke" ? 0
          : l.cls === "liquor" ? sc[i]
          : wLine(l, i) + sc[i]);
        const txWS = txW.reduce((a, w) => a + w, 0);
        const billTax = (b.cgst || 0) + (b.sgst || 0);
        const tax = txW.map((w) => (txWS > 0 ? billTax * (w / txWS) : 0));
        // floor / date / time metadata for the detail section
        const dt = new Date(b.at);
        const dOk = !isNaN(dt.getTime());
        const dateStr = dOk ? `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}/${dt.getFullYear()}` : "";
        const hh = dOk ? dt.getHours() : 0;
        const timeStr = dOk ? `${String(hh % 12 || 12).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")} ${hh >= 12 ? "PM" : "AM"}` : "";
        const floor = resolveItemwiseBillFloor(b, g.kots);
        lines.forEach((l, i) => {
          // key by name AND class so the same name stamped differently over time
          // (old untagged rows, menu edits) can never leak into the wrong category
          const key = `${l.norm}|${l.cls}`;
          const cur = byItem.get(key) || { name: l.name, cls: l.cls, qty: 0, base: 0, disc: 0, sc: 0, tax: 0 };
          cur.qty += l.qty; cur.base += l.line; cur.disc += disc[i]; cur.sc += sc[i]; cur.tax += tax[i];
          byItem.set(key, cur);
          details.push({ at: b.at, date: dateStr, time: timeStr, floor, table: b.tableId, bill: b.billNumber, name: l.name, cls: l.cls, qty: l.qty, base: l.line, disc: disc[i], sc: sc[i], tax: tax[i] });
        });
      }
      const meta = ITEM_CAT_META.find((m) => m.id === itemCat) || ITEM_CAT_META[0];
      const rows = Array.from(byItem.values())
        .filter((r) => itemCat === "all" || r.cls === itemCat)
        .sort((a, b) => a.name.localeCompare(b.name));
      const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const esc = (v: unknown) => { const str = v == null ? "" : String(v); return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str; };
      const rowVals = (r: Agg) => {
        // NO clamp — negative adjustment rows must subtract for real, so the
        // summed rows always equal the Total row (accountant traceability).
        const net = r.base - r.disc;
        const taxable = net + r.sc;
        return [r.qty, money(r.base), money(r.disc), money(net), money(r.sc), money(taxable), money(r.tax), money(taxable + r.tax)];
      };
      const sum = rows.reduce((a, r) => {
        a.qty += r.qty; a.base += r.base; a.disc += r.disc; a.sc += r.sc; a.tax += r.tax; return a;
      }, { qty: 0, base: 0, disc: 0, sc: 0, tax: 0 });
      const sumNet = sum.base - sum.disc; // no clamp — ties to GST-report Net
      const totalVals = [sum.qty, money(sum.base), money(sum.disc), money(sumNet), money(sum.sc), money(sumNet + sum.sc), money(sum.tax), money(sumNet + sum.sc + sum.tax)];
      const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const now = new Date();
      const p2 = (x: number) => String(x).padStart(2, "0");
      const h12 = now.getHours() % 12 || 12;
      const genOn = `${p2(now.getDate())}-${MON[now.getMonth()]}-${now.getFullYear()} ${p2(h12)}:${p2(now.getMinutes())} ${now.getHours() >= 12 ? "PM" : "AM"}`;
      const dmy = (night: string) => { const [y, m, d] = night.split("-"); return `${d}/${m}/${y}`; };
      const L: string[] = [];
      L.push(["MenuItem Report", "House of Dopamine", `From : ${dmy(s)}  To : ${dmy(e)}`, `Generated On : ${genOn}`, meta.file].map(esc).join(","));
      L.push(["Name", "Serving Size", "PLU Code", "Total Quantity", "Base Price", "Discount", "Net Sales", "Total Charges", "Taxable Amount", "Total Tax", "Total"].map(esc).join(","));
      L.push(["House of Dopamine", "", "", ...totalVals].map(esc).join(","));
      for (const r of rows) L.push([r.name, "", "", ...rowVals(r)].map(esc).join(","));
      L.push(["Total", "", "", ...totalVals].map(esc).join(","));
      // 🆕 2026-08-04 (owner) — BILL-WISE ITEM DETAIL section: every printed
      // bill line with its Date / Time / Floor / Table / Bill No.
      const clsLabel: Record<string, string> = { food: "Food", liquor: "Liquor", nab: "NAB", smoke: "Smokes", other: "Adjustment" };
      const detRows = details
        .filter((d) => itemCat === "all" || d.cls === itemCat)
        .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
      L.push("");
      L.push(["BILL-WISE ITEM DETAIL", "every bill line with date / time / floor — same invoices as the Audit GST report"].map(esc).join(","));
      L.push(["Date", "Time", "Floor", "Table", "Bill No", "Item", "Category", "Qty", "Base Price", "Discount", "Net Sales", "Service Charge", "Tax", "Total"].map(esc).join(","));
      for (const d of detRows) {
        const net = d.base - d.disc; // no clamp — adjustment lines may be negative
        L.push([d.date, d.time, d.floor, d.table, d.bill, d.name, clsLabel[d.cls] || d.cls, d.qty, money(d.base), money(d.disc), money(net), money(d.sc), money(d.tax), money(net + d.sc + d.tax)].map(esc).join(","));
      }
      const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `HOD_Itemwise_${meta.file}_${s}_to_${e}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      setErr("Could not build the item-wise report. Please try again.");
    } finally {
      setItemBusy(false);
    }
  };

  // ── small components ──
  const PresetBtn = ({ id, label }: { id: Preset; label: string }) => (
    <button onClick={() => applyPreset(id)}
      style={{ padding: "8px 14px", borderRadius: 8, background: preset === id ? C.ink : C.card, color: preset === id ? "#fff" : C.ink, border: `2px solid ${C.ink}`, fontSize: 13, fontWeight: 800, letterSpacing: 0.3, cursor: "pointer", whiteSpace: "nowrap" }}>
      {label}
    </button>
  );
  const Tile = ({ label, value, accent, sub, footer }: { label: string; value: string; accent?: string; sub?: string; footer?: React.ReactNode }) => (
    <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, boxShadow: SHADOW_SM, minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", color: C.grey }}>{label}</div>
      <div style={{ fontSize: 26, fontWeight: 900, fontFamily: NUM_FONT, color: accent || C.ink, marginTop: 6, lineHeight: 1.1, wordBreak: "break-word" }}>{value}</div>
      {sub ? <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 3 }}>{sub}</div> : null}
      {footer ?? null}
    </div>
  );

  const t = result?.total;
  // 🆕 2026-07-16 — pie data = GST-report per-invoice payment split (same rows
  // as the "By Mode — GST Report" table), NOT the old accrual tender mix.
  const payData = useMemo(() => {
    if (!recon) return [];
    const rows = BILL_MODE_COLS
      .map((m) => ({ name: m as string, value: Math.round(recon.sum.byMode[m]), color: MODE_COLORS[m] || "#9CA3AF" }))
      .filter((d) => d.value > 0);
    const allocated = BILL_MODE_COLS.reduce((a, m) => a + recon.sum.byMode[m], 0);
    const other = Math.round(recon.sum.total - allocated);
    if (Math.abs(other) >= 1) rows.push({ name: "Other / unallocated", value: other, color: MODE_COLORS["Other / unallocated"] });
    return rows;
  }, [recon]);
  // 🛟 2026-07-22 (owner: "values say 0 — this should never happen") —
  // SETTLE-RECORDS FALLBACK. Older nights can have NO posKOTs bill prints left
  // (prints for nights before ~2026-07-13 are gone from the collection), which
  // made the GST engine honestly return ₹0 for them — but the settle records
  // (covers/reservations — the SAME data the sacred Sales Report reads) still
  // hold every rupee. For any CLOSED night where the GST engine finds ZERO
  // invoices but the venue engine shows settled sales, the dashboard now shows
  // the settled-bill numbers for that night, clearly marked. GST-report CSV
  // (AuditPage) is untouched — it can only report invoices that exist.
  const eff = useMemo(() => {
    if (!result || !recon) return null;
    type EffNight = {
      base: number; net: number; gross: number; orders: number;
      sc: number; tax: number; discount: number; food: number; drink: number;
      fallback: boolean;
    };
    const perNight: Record<string, EffNight> = {};
    let fallbackNights = 0;
    const venueByNight = new Map(result.perNight.map((n) => [n.night, n]));
    const nights = new Set<string>([...Object.keys(recon.perNight), ...venueByNight.keys()]);
    for (const night of nights) {
      const gn = recon.perNight[night];
      const vn = venueByNight.get(night);
      if (gn && gn.invoiceCount > 0) {
        perNight[night] = {
          base: gn.subtotal, net: gn.subtotal - gn.discount, gross: gn.total,
          orders: gn.invoiceCount, sc: gn.sc, tax: gn.cgst + gn.sgst,
          discount: gn.discount, food: gn.food, drink: gn.drink, fallback: false,
        };
      } else if (vn && (vn.settledTotal > 0 || vn.settledNet > 0)) {
        fallbackNights += 1;
        perNight[night] = {
          base: vn.settledBase, net: vn.settledNet, gross: vn.settledTotal,
          orders: vn.settledOrders, sc: vn.settledSC, tax: vn.settledTax,
          discount: vn.settledDiscount, food: vn.settledFood, drink: vn.settledDrink,
          fallback: true,
        };
      } else {
        perNight[night] = { base: 0, net: 0, gross: 0, orders: 0, sc: 0, tax: 0, discount: 0, food: 0, drink: 0, fallback: false };
      }
    }
    const total = Object.values(perNight).reduce((a, b) => ({
      base: a.base + b.base, net: a.net + b.net, gross: a.gross + b.gross,
      orders: a.orders + b.orders, sc: a.sc + b.sc, tax: a.tax + b.tax,
      discount: a.discount + b.discount, food: a.food + b.food, drink: a.drink + b.drink,
      fallback: false,
    }), { base: 0, net: 0, gross: 0, orders: 0, sc: 0, tax: 0, discount: 0, food: 0, drink: 0, fallback: false });
    return { perNight, total, fallbackNights };
  }, [result, recon]);

  // 🆕 2026-07-16 — trend chart prefers the per-night GST numbers (same as the
  // tiles + Daily Breakdown, now with the settle-records fallback baked in);
  // accrual fallback only while GST is still loading.
  const trendData = useMemo(
    () => !result ? [] : result.perNight.map((n) => {
      const en = eff?.perNight[n.night];
      return en
        ? { night: n.night.slice(5), Net: Math.round(en.net), Gross: Math.round(en.gross) }
        : { night: n.night.slice(5), Net: Math.round(n.netSales - n.compNet), Gross: Math.round(n.grossSales - n.compGross) };
    }),
    [result, eff],
  );

  // (grossTallyRows memo removed 2026-07-16 — Gross Sales Tally card retired.)

  // 🆕 2026-07-07 (Khushi) — date controls extracted so they render on BOTH the
  // VENUE SALES tab AND the NC tab (the NC tab used to silently reuse the venue
  // range with no picker of its own — owners couldn't find the date option).
  const dateControls = (
    <>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <PresetBtn id="today" label="Today" />
        <PresetBtn id="yesterday" label="Yesterday" />
        <PresetBtn id="week" label="Last 7 Days" />
        <PresetBtn id="month" label="This Month" />
        <PresetBtn id="lastmonth" label="Last Month" />
        <PresetBtn id="custom" label="Custom" />
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 18 }}>
        <label style={{ fontSize: 12, fontWeight: 800, color: C.grey }}>From</label>
        <input type="date" value={start} max={today}
          onChange={(e) => { setPreset("custom"); setStart(e.target.value); }}
          style={{ padding: "9px 12px", borderRadius: 8, background: C.card, border: `2px solid ${C.ink}`, color: C.ink, fontSize: 13, fontWeight: 700 }} />
        <label style={{ fontSize: 12, fontWeight: 800, color: C.grey }}>To</label>
        <input type="date" value={end} max={today}
          onChange={(e) => { setPreset("custom"); setEnd(e.target.value); }}
          style={{ padding: "9px 12px", borderRadius: 8, background: C.card, border: `2px solid ${C.ink}`, color: C.ink, fontSize: 13, fontWeight: 700 }} />
        <button onClick={load} disabled={loading}
          style={{ padding: "10px 22px", borderRadius: 8, background: loading ? C.grey : C.pink, border: `2px solid ${C.ink}`, color: C.ink, fontSize: 14, fontWeight: 900, letterSpacing: 0.6, cursor: loading ? "default" : "pointer", boxShadow: SHADOW_SM }}>
          {loading ? "LOADING…" : "LOAD"}
        </button>
        {result ? <span style={{ fontSize: 12, fontWeight: 700, color: C.grey }}>{loadedRange} · {result.perNight.length} night{result.perNight.length === 1 ? "" : "s"}</span> : null}
      </div>
    </>
  );

  return (
    <div style={{ fontFamily: "Inter, sans-serif", color: C.ink }}>
      {/* 🆕 2026-06-30 (Khushi) — REPORT SUB-TABS. Venue Sales (existing) + the
          three per-mode reports (Door / Bar / Captain) consolidated here. Only the
          active sub-tab mounts, so its Firestore subscriptions run on demand. */}
      {!ownerView && <div className="boss-mobile-only" style={{ marginBottom: 14 }}>
        <Select value={subTab} onValueChange={value => setSubTab(value as typeof subTab)}>
          <SelectTrigger aria-label="Sales report" data-testid="select-sales-subtab" className="boss-sales-trigger">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" sideOffset={5} className="boss-sales-options">
            {([["venue", "Venue Sales"], ["nc", "NC"], ["door", "Door Reports"], ["bar", "Bar Reports"], ["captain", "Captain Reports"], ["sales", "Sales Report"]] as const).map(([k, lbl]) => (
              <SelectItem key={k} value={k} className="boss-sales-option">{lbl}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>}
      {!ownerView && <div className="boss-desktop-only" style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 18 }}>
        {([["venue", "💰 VENUE SALES"], ["nc", "🎟️ NC"], ["door", "🚪 DOOR REPORTS"], ["bar", "🍸 BAR REPORTS"], ["captain", "🪩 CAPTAIN REPORTS"], ["sales", "📊 SALES REPORT"]] as const).map(([k, lbl]) => (
          <button key={k} onClick={() => setSubTab(k)}
            style={{
              padding: "14px 24px", borderRadius: 12, border: `2px solid ${C.ink}`, cursor: "pointer",
              background: subTab === k ? C.pink : "#fff", color: C.ink, fontSize: 15.5, fontWeight: 900, letterSpacing: 0.6,
              textTransform: "uppercase", boxShadow: subTab === k ? SHADOW_SM : "none", fontFamily: NUM_FONT,
            }}>
            {lbl}
          </button>
        ))}
      </div>}

      {subTab === "nc" && (
        <NcDashboard menuInfo={menuInfo} canSettleDues={canSettleDues} start={loadedBounds?.s || start} end={loadedBounds?.e || end} t={t} loaded={!!result && !!loadedBounds} loading={loading} onLoad={load} loadedRange={loadedRange} dateControls={dateControls} />
      )}

      {subTab === "door" && (
        <LiveReportsModal embedded agentName="Boss" tableResByDate={{}} selectedEventId="all" eventChips={[]} onClose={() => {}} />
      )}
      {subTab === "bar" && (
        <BarReportsModal embedded onClose={() => {}} />
      )}
      {subTab === "captain" && (
        <LiveReports />
      )}
      {/* 🆕 2026-08-04 (owner) — SALES REPORT: Digitory-style summary sheet,
          every rupee from the SAME GST engine as the Audit report. */}
      {subTab === "sales" && (
        <SalesReportTab today={today} menuInfo={menuInfo} foodNames={foodNames} />
      )}

      {subTab === "venue" && (<>
      <div style={{ fontSize: 22, fontWeight: 900, letterSpacing: -0.4, marginBottom: 4 }}>💰 Sales — Whole Venue</div>
      <div style={{ fontSize: 12, fontWeight: 700, color: C.grey, marginBottom: 16 }}>
        Bar + tables + NC, all floors combined. Opens on tonight's live numbers — pick a range + LOAD for other days.
        {/* 🆕 2026-08-05 — visible build stamp so "which version is live?" is
            never a guessing game after a deploy. Bump on every money change. */}
        {" "}<span style={{ opacity: 0.55 }}>· build 09-Aug B</span>
      </div>

      {/* date controls (shared with the NC tab) */}
      {dateControls}
      {result && cacheNote ? <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: -4, marginBottom: 14 }}>💾 {cacheNote}</div> : null}

      {err ? <div style={{ padding: "10px 14px", borderRadius: 8, background: "#FEE2E2", border: "2px solid #B91C1C", color: "#7F1D1D", fontWeight: 800, fontSize: 13, marginBottom: 16 }}>{err}</div> : null}

      {!result && !loading ? (
        <div style={{ padding: 40, textAlign: "center", color: C.grey, fontWeight: 700, fontSize: 14, border: `2px dashed ${C.ink}`, borderRadius: 14 }}>
          Pick a range and tap LOAD to see whole-venue sales.
        </div>
      ) : null}

      {t && result ? (
        <>
          {/* 🛟 2026-07-22 — settle-records fallback notice: the owner must
              always know when some nights' money figures come from settle
              records instead of GST bill prints (prints missing for old
              nights). Amber, not red — the numbers ARE real collected money. */}
          {eff && eff.fallbackNights > 0 ? (
            <div style={{ padding: "10px 14px", borderRadius: 8, background: "#FFF8E1", border: "2px solid #B45309", color: "#78350F", fontWeight: 800, fontSize: 13, marginBottom: 16 }}>
              🛟 {eff.fallbackNights} night{eff.fallbackNights === 1 ? "" : "s"} in this range no longer ha{eff.fallbackNights === 1 ? "s" : "ve"} bill-print records, so those nights show the settled-bill numbers instead (same records as the Sales Report). They're marked 🛟 in the Daily Breakdown.
            </div>
          ) : null}
          {/* TILES */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12, marginBottom: 20 }}>
            {/* 🆕 2026-07-16 (owner) — ALL money tiles now show the GST-REPORT
                numbers (same engine as the accountant-tested AuditPage GST CSV:
                fetchGstRange — reprint-dedup, NC exclusion, noon→noon nights),
                so this tab and the GST report read the SAME headline to the
                rupee. Guests / covers / recharges / wallet tiles stay on the
                venue engine (they are door/wallet money, not bill money). */}
            {/* 🆕 2026-07-16 (owner) — BASE PRICE tile before Net Sales: the
                full menu-price item value billed (food + liquor + NAB) BEFORE
                any discount = GST report "Item Value" column total. Same
                engine, display-only: Base Price − Discount = Net Sales. */}
            <Tile label="Base Price" value={eff ? inr(Math.round(eff.total.base)) : "…"}
              sub={eff ? "all items billed at menu price · before discount" : "computing from the GST-report engine…"} />
            <Tile label="Net Sales" value={eff ? inr(Math.round(eff.total.net)) : "…"} accent={C.accent}
              sub={eff ? (eff.fallbackNights > 0 ? "item value − discount · incl. settle-record nights" : "matches GST report · item value − discount") : "computing from the GST-report engine…"} />
            {/* 🆕 2026-07-16 (owner) — Running Orders lives HERE as a tile next
                to Net Sales (was a full-width banner below the grid). Display-
                only: open tables are NOT in the GST-engine money tiles until
                settled — never feeds GST report or Sales Report. */}
            <Tile label="⏳ Running Orders" value={inr(t.openGross)} accent="#B45309"
              sub={`${t.openOrders} table${t.openOrders === 1 ? "" : "s"} still running — billed value incl. SC + GST, NOT in the money tiles until settled`} />
            <Tile label="Gross Sales" value={eff ? inr(Math.round(eff.total.gross)) : "…"}
              sub={eff ? (eff.fallbackNights > 0 ? "incl. SC + GST · incl. settle-record nights" : "incl. SC + GST · matches GST report GRAND TOTAL") : "computing from the GST-report engine…"} />
            <Tile label="Total Orders" value={eff ? String(eff.total.orders) : "…"} sub="GST invoices (final bill prints)" />
            <Tile label="Total Guests" value={walletHistory === "none" ? String(t.guests) : "Unavailable"} />
            <Tile label="Cover Charges at Door" value={walletHistory === "none" ? inr(t.coverChargesAtDoor) : "Unavailable"} sub={walletHistory !== "none" ? "Old archive did not retain the door/recharge split" : undefined} />
            <Tile label="Recharges Made" value={walletHistory === "none" ? inr(t.recharges) : "Unavailable"} />
            <Tile label="Redeemed" value={walletHistory === "pending" || walletHistory === "incomplete" ? "Unavailable" : inr(t.redeemed)}
              sub={walletHistory === "pending" || walletHistory === "incomplete" ? "Historical wallet recovery is incomplete" : recon
                ? `physical wallet truth · GST Prepaid ${inr(Math.round(recon.sum.byMode.Prepaid || 0))} · ${Math.round(t.redeemed - (recon.sum.byMode.Prepaid || 0)) === 0 ? "MATCHED" : `DIFFERENCE ${inr(Math.round(t.redeemed - (recon.sum.byMode.Prepaid || 0)))}`}`
                : "physical wallet money actually spent · checking GST…"} />
            {/* 🆕 2026-06-29 (Khushi) — Not Redeemed card now carries a 2nd
                section, PAID ENTRY = the door dashboard "ENTRY COLLECTED" value
                (entry-only passes paid + entry fees on cover walk-ins), so the
                owner reads "loaded but unspent" and "collected at door" together.
                NOTE: this is entryCollected (door entry-pass money), NOT the
                wallet Cover-Charges-at-Door tile above — they're distinct lines.
                ZERO new reads beyond the one bookings range fetch. */}
            <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, boxShadow: SHADOW_SM, minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", color: C.grey }}>Not Redeemed</div>
              <div style={{ fontSize: 26, fontWeight: 900, fontFamily: NUM_FONT, color: "#B45309", marginTop: 6, lineHeight: 1.1, wordBreak: "break-word" }}>{walletHistory === "pending" || walletHistory === "incomplete" ? "Unavailable" : inr(t.notRedeemed)}</div>
              {walletHistory !== "none" && <div style={{fontSize:11,marginTop:6}}>{walletHistory === "complete" ? "Recovered archived balances; net/GST unchanged." : "Historical wallet recovery is incomplete; not a zero balance."}</div>}
              <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 3 }}>loaded but unspent — balance left in wallets</div>
              <div style={{ borderTop: `1px dashed ${C.grey}`, marginTop: 12, paddingTop: 10 }}>
                <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", color: C.grey }}>Paid Entry</div>
                <div style={{ fontSize: 26, fontWeight: 900, fontFamily: NUM_FONT, color: C.ink, marginTop: 6, lineHeight: 1.1, wordBreak: "break-word" }}>{inr(t.entryCollected)}</div>
                <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 3 }}>entry passes collected at door</div>
              </div>
            </div>
            <Tile label="Service Charge" value={eff ? inr(Math.round(eff.total.sc)) : "…"} sub={eff && eff.fallbackNights > 0 ? "incl. settle-record nights" : "matches GST report"} />
            <Tile label="Total Discount Given" value={eff ? inr(Math.round(eff.total.discount)) : "…"} accent="#B45309" sub="as stamped on GST invoices" />
            <Tile label="NC Comp Given" value={inr(t.ncComp + t.ncDiscount + t.ncWaived)} accent="#B45309" sub={`Comp ${inr(t.ncComp)} · Waived ${inr(t.ncWaived)} · Disc ${inr(t.ncDiscount)}`} />
            <Tile label="NC Due" value={inr(t.ncDue)} sub="chargeable above ₹1000" />
            <Tile label="Taxes (GST)" value={eff ? inr(Math.round(eff.total.tax)) : "…"} sub={eff && eff.fallbackNights > 0 ? "CGST + SGST · incl. settle-record nights" : "CGST + SGST · matches GST report"} />
            <Tile label="Food / Drink" value={eff ? `${inr(Math.round(eff.total.food))} / ${inr(Math.round(eff.total.drink))}` : "…"} sub="item value on GST invoices" />
            {/* 🆕 2026-07-16 (owner) — TOTAL EARNINGS block: Net Sales (GST
                engine) + Paid Entry + Not Redeemed. Owner's-view figure,
                display-only — never feeds GST report / Sales Report / CSVs.
                Fail-closed with the money tiles: no recon → "…" total. */}
            <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, boxShadow: SHADOW_SM, minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", color: C.grey }}>Total Earnings</div>
              {(() => {
                const netS = eff ? Math.round(eff.total.net) : null;
                const rows: Array<[string, string]> = [
                  ["Net Sales", netS !== null ? inr(netS) : "…"],
                  ["Paid Entry (profit)", inr(t.entryCollected)],
                  ["Not Redeemed", walletHistory === "pending" || walletHistory === "incomplete" ? "Unavailable" : inr(t.notRedeemed)],
                ];
                return (
                  <>
                    <div style={{ fontSize: 26, fontWeight: 900, fontFamily: NUM_FONT, color: C.accent, marginTop: 6, lineHeight: 1.1, wordBreak: "break-word" }}>
                      {walletHistory === "pending" || walletHistory === "incomplete" ? "Unavailable" : netS !== null ? inr(netS + Math.round(t.entryCollected) + Math.round(t.notRedeemed)) : "…"}
                    </div>
                    <div style={{ borderTop: `1px dashed ${C.grey}`, marginTop: 10, paddingTop: 8 }}>
                      {rows.map(([label, val], i) => (
                        <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11, fontWeight: 800, marginTop: i === 0 ? 0 : 4 }}>
                          <span style={{ color: C.grey }}>{i === 0 ? "" : "+ "}{label}</span>
                          <span style={{ fontFamily: NUM_FONT }}>{val}</span>
                        </div>
                      ))}
                    </div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 6 }}>owner's view — display-only, not an accounting figure</div>
                  </>
                );
              })()}
            </div>
          </div>

          {/* 🆕 2026-07-16 — "Settled Bills — Report View" and the
              "Reconciliation — Accrual → Collected" bridge removed (owner
              request): the tiles above now ARE the report numbers. */}

          {/* CHARTS */}
          <div style={{ display: "grid", gridTemplateColumns: trendData.length > 1 ? "minmax(0,1fr) minmax(0,1.4fr)" : "minmax(0,1fr)", gap: 16, marginBottom: 20 }}>
            <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16 }}>
              {/* 🆕 2026-07-16 (owner) — pie + table below both show the SAME
                  GST-report per-invoice payment split (payData ← recon.sum.byMode).
                  The old accrual Cash/Card/UPI/Other tender mini-table is removed. */}
              <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 2 }}>Payment Methods</div>
              <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginBottom: 8 }}>Per-invoice payment split — matches the GST report CSV columns.</div>
              {payData.length === 0 ? (
                <div style={{ color: C.grey, fontWeight: 700, fontSize: 13, padding: 20, textAlign: "center" }}>{reconBusy ? "computing from the GST-report engine…" : "No settled payments in range."}</div>
              ) : (
                <ResponsiveContainer width="100%" height={260}>
                  <PieChart>
                    <Pie data={payData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={55} outerRadius={95} paddingAngle={2} stroke="#000" strokeWidth={2}>
                      {payData.map((d, i) => <Cell key={i} fill={d.color} />)}
                    </Pie>
                    <Tooltip formatter={(v: number, n: string) => [inr(v), n]} />
                    <Legend wrapperStyle={{ fontSize: 12, fontWeight: 700 }} />
                  </PieChart>
                </ResponsiveContainer>
              )}
              {recon ? (
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, marginTop: 10 }}>
                  <tbody>
                    {payData.map((d) => (
                      <tr key={d.name} style={{ borderTop: "1px solid #E5E5E0" }}>
                        <td style={{ padding: "7px 4px", fontWeight: 800 }}>
                          <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 2, background: d.color, border: "1px solid #000", marginRight: 8, verticalAlign: "middle" }} />
                          {d.name}
                        </td>
                        <td style={{ padding: "7px 4px", textAlign: "right", fontWeight: 900, fontFamily: NUM_FONT }}>{inr(d.value)}</td>
                      </tr>
                    ))}
                    <tr style={{ borderTop: `2px solid ${C.ink}` }}>
                      <td style={{ padding: "9px 4px", fontWeight: 900, textTransform: "uppercase", letterSpacing: 0.4 }}>{eff && eff.fallbackNights > 0 ? "Total (GST-invoice nights only)" : "Total = Gross Sales"}</td>
                      <td style={{ padding: "9px 4px", textAlign: "right", fontWeight: 900, fontFamily: NUM_FONT, color: C.accent }}>{inr(recon.sum.total)}</td>
                    </tr>
                  </tbody>
                </table>
              ) : (
                <div style={{ color: C.grey, fontWeight: 700, fontSize: 12, padding: "8px 0" }}>{reconBusy ? "computing from the GST-report engine…" : "not loaded"}</div>
              )}
              {/* 🆕 2026-07-16 — running tables aren't settled yet, so they're
                  not in the GST-engine chart above. Say so where the owner
                  looks instead of leaving them to wonder about a gap. */}
              {t.openOrders > 0 ? (
                <div style={{ marginTop: 10, padding: "8px 10px", background: "#FFF8E1", border: "2px solid #000", borderRadius: 10, fontSize: 12, fontWeight: 800 }}>
                  ⏳ {inr(t.openGross)} on {t.openOrders} running table{t.openOrders === 1 ? "" : "s"} — unsettled, not included above yet
                </div>
              ) : null}
            </div>
            {trendData.length > 1 ? (
              <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16 }}>
                <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 8 }}>Daily Sales</div>
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={trendData} margin={{ top: 4, right: 8, left: 8, bottom: 4 }}>
                    <XAxis dataKey="night" tick={{ fontSize: 11, fontWeight: 700 }} />
                    <YAxis tick={{ fontSize: 11 }} tickFormatter={(v: number) => `₹${(v / 1000).toFixed(0)}k`} />
                    <Tooltip formatter={(v: number, n: string) => [inr(v), n]} />
                    <Legend wrapperStyle={{ fontSize: 12, fontWeight: 700 }} />
                    <Bar dataKey="Net" fill={C.accent} stroke="#000" strokeWidth={1.5} />
                    <Bar dataKey="Gross" fill={C.pink} stroke="#000" strokeWidth={1.5} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : null}
          </div>

          {/* 🆕 2026-07-16 — Gross Sales Tally card removed (owner request):
              replaced by the "By Mode — GST Report" table inside the
              Payment Methods card above. */}

          {/* 🆕 2026-06-30 (Khushi) — AGGREGATOR PAYMENTS split. Breaks the single
              "Aggregator" tender line into per-platform rows (Zomato / Swiggy /
              EazyDiner / Other) showing the GROSS bill printed for the guest and the
              NET the venue actually received after each platform's discount. Includes
              in-house bills a captain settled via a food-app tender. */}
          {t.pay.aggregator > 0 ? (
            <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, marginBottom: 16, overflowX: "auto" }}>
              <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 2 }}>Aggregator Payments</div>
              <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginBottom: 10 }}>Bills paid via a food app — net is what the venue received after the platform's cut. Excluded from in-house Net / Gross.</div>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr style={{ background: C.bg }}>
                  {["Platform", "Gross (printed)", "Discount", "Net (received)"].map((h, i) => (
                    <th key={h} style={{ padding: "8px 10px", fontWeight: 900, fontSize: 11, letterSpacing: 0.4, textTransform: "uppercase", textAlign: i === 0 ? "left" : "right", whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {([
                    { key: "zomato", label: "Zomato" },
                    { key: "swiggy", label: "Swiggy" },
                    { key: "eazydiner", label: "EazyDiner" },
                    { key: "other", label: "Other" },
                  ] as const)
                    .map((p) => ({ ...p, amt: t.aggByPlatform[p.key] }))
                    .filter((p) => p.amt.gross > 0 || p.amt.net > 0)
                    .map((p) => (
                      <tr key={p.key} style={{ borderTop: "1px solid #E5E5E5" }}>
                        <td style={{ padding: "8px 10px", fontWeight: 800 }}>{p.label}</td>
                        <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{inr(p.amt.gross)}</td>
                        {/* 🆕 2026-07-16 — per-platform discount = amt.disc (stamped
                            pre-tax discount OR legacy gross−net platform cut). */}
                        <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT, color: "#B45309" }}>{inr(p.amt.disc > 0 ? p.amt.disc : Math.max(0, p.amt.gross - p.amt.net))}</td>
                        <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT, fontWeight: 900 }}>{inr(p.amt.net)}</td>
                      </tr>
                    ))}
                  <tr style={{ borderTop: `2px solid ${C.ink}`, background: C.bg }}>
                    <td style={{ padding: "8px 10px", fontWeight: 900 }}>Total</td>
                    <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT, fontWeight: 900 }}>
                      {inr(t.aggByPlatform.zomato.gross + t.aggByPlatform.swiggy.gross + t.aggByPlatform.eazydiner.gross + t.aggByPlatform.other.gross)}
                    </td>
                    <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT, fontWeight: 900, color: "#B45309" }}>{inr(t.aggregatorDiscount)}</td>
                    <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT, fontWeight: 900 }}>{inr(t.pay.aggregator)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}

          {/* DAILY TABLE (multi-night only) */}
          {result.perNight.length > 1 ? (
            <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, marginBottom: 16, overflowX: "auto" }}>
              <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 10 }}>Daily Breakdown</div>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr style={{ background: C.bg }}>
                  {["Night", "Net", "Gross", "Orders", "Guests", "SC", "Tax", "Discount", "Recharges", "Not Redeemed"].map((h, i) => (
                    <th key={h} style={{ padding: "8px 10px", fontWeight: 900, fontSize: 11, letterSpacing: 0.4, textTransform: "uppercase", textAlign: i === 0 ? "left" : "right", whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {/* 🆕 2026-07-16 (owner: "this must be accurate") — the money
                      columns (Net/Gross/Orders/SC/Tax/Discount) now come from
                      the SAME GST engine as the tiles above, per night, so a
                      single-night load and a range row read identically.
                      Guests/Recharges/Not Redeemed stay on the door/wallet
                      engine (door money, not bill money). Fail-closed: until
                      the GST numbers land, money cells show "…". */}
                  {result.perNight.map((n: VenueSales) => {
                    const en = eff?.perNight[n.night];
                    const cell = (v: number | null) => (v === null ? "…" : inr(v));
                    return (
                    <tr key={n.night} style={{ borderTop: "1px solid #E5E5E5", background: en?.fallback ? "#FFF8E1" : undefined }}>
                      <td style={{ padding: "8px 10px", fontWeight: 800 }}>{n.night}{en?.fallback ? " 🛟" : ""}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT, fontWeight: 800 }}>{cell(en ? Math.round(en.net) : null)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{cell(en ? Math.round(en.gross) : null)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{en ? en.orders : "…"}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{walletHistory === "none" ? n.guests : "—"}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{cell(en ? Math.round(en.sc) : null)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{cell(en ? Math.round(en.tax) : null)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{cell(en ? Math.round(en.discount) : null)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{walletHistory === "none" ? inr(n.recharges) : "—"}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{walletHistory === "pending" || walletHistory === "incomplete" ? "—" : inr(n.notRedeemed)}</td>
                    </tr>
                  );})}
                </tbody>
              </table>
            </div>
          ) : null}

          {!ownerView && <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button onClick={downloadCsv}
              style={{ padding: "11px 22px", borderRadius: 8, background: C.ink, border: `2px solid ${C.ink}`, color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.6, cursor: "pointer" }}>
              ⬇ DOWNLOAD CSV (Excel)
            </button>
            <button onClick={downloadTicketCsv} disabled={ticketBusy}
              style={{ padding: "11px 22px", borderRadius: 8, background: ticketBusy ? C.grey : C.accent, border: `2px solid ${C.ink}`, color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.6, cursor: ticketBusy ? "wait" : "pointer", boxShadow: SHADOW_SM }}>
              {ticketBusy ? "BUILDING…" : "🧾 SALES REPORT (per-ticket)"}
            </button>
          </div>}

          {/* 🆕 2026-07-03 (Khushi) — ITEM-WISE REPORT download (Digitory MenuItem
              Report format). Pick a category chip, then download for the selected
              date range above (Today / This Month / Last Month / Custom).
              2026-08-02 — hidden in ownerView (view-only, no downloads). */}
          {!ownerView && <div style={{ marginTop: 14, padding: 16, borderRadius: 14, border: `2px solid ${C.ink}`, background: C.card, boxShadow: SHADOW_SM }}>
            <div style={{ fontSize: 12, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", color: C.grey, marginBottom: 10 }}>
              📊 Item-wise Report <span style={{ fontWeight: 700, textTransform: "none", letterSpacing: 0 }}>— per-item quantity &amp; sales for the dates above</span>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {ITEM_CAT_META.map((m) => (
                <button key={m.id} onClick={() => setItemCat(m.id)}
                  style={{ padding: "8px 14px", borderRadius: 8, background: itemCat === m.id ? C.ink : C.bg, color: itemCat === m.id ? "#fff" : C.ink, border: `2px solid ${C.ink}`, fontSize: 12.5, fontWeight: 800, letterSpacing: 0.3, cursor: "pointer", whiteSpace: "nowrap" }}>
                  {m.label}
                </button>
              ))}
              <button onClick={downloadItemwiseCsv} disabled={itemBusy}
                style={{ padding: "11px 22px", borderRadius: 8, background: itemBusy ? C.grey : C.pink, border: `2px solid ${C.ink}`, color: "#000", fontSize: 13, fontWeight: 900, letterSpacing: 0.6, cursor: itemBusy ? "wait" : "pointer", boxShadow: SHADOW_SM }}>
                {itemBusy ? "BUILDING…" : "⬇ DOWNLOAD ITEM-WISE"}
              </button>
            </div>
          </div>}
        </>
      ) : null}

      {/* 🧨 RESET TONIGHT — REMOVED ENTIRELY (owner order 2026-07-22). See the
          note at the top of this file. */}
      </>)}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  🎟️ NC DASHBOARD — Boss → Sales → NC sub-tab
// ─────────────────────────────────────────────────────────────────────────
//  Three sections, all fail-open:
//    • NC COMP   — give-aways logged in the loaded date range (≤₹1000, no tax,
//                  excluded from Net/Gross). One-shot range fetch on LOAD.
//    • NC BILL DUE — currently-OPEN per-person running tabs (live listener):
//                  total billed / paid / balance + round + payment counts.
//                  These DO count in Net/Gross on the consumption night.
//    • OWNERS    — currently-OPEN owner tabs (live listener): amount owed,
//                  excluded from Net/Gross, "waive off" zeros it in Bar Mode.
//  The live listener mounts ONLY while this sub-tab is open (cost-safe). The
//  comp list reuses the SAME date range the owner already picked above.
// ─────────────────────────────────────────────────────────────────────────
function NcDashboard({
  start, end, t, loaded, loading, onLoad, loadedRange, dateControls, canSettleDues = false, menuInfo,
}: {
  /** 🆕 2026-12-08 — menu lookup for the NC item-wise department column. */
  menuInfo?: Map<string, { group: string; isAlcohol: boolean }>;
  start: string; end: string; t?: VenueSales; loaded: boolean;
  loading: boolean; onLoad: () => void; loadedRange: string;
  dateControls?: React.ReactNode;
  /** 🆕 2026-08-06 — strict Staff-CRM flag: may this person record bill-due settlements? */
  canSettleDues?: boolean;
}) {
  const [open, setOpen] = useState<BillDueDoc[]>([]);
  const [rangeDocs, setRangeDocs] = useState<BillDueDoc[]>([]);
  const [fetching, setFetching] = useState(false);
  // 🆕 2026-07-07 (Khushi) — TONIGHT-only bill-due view. One-shot fetch of every
  // tab that got a ROUND punched tonight (roundNights array-contains), merged
  // with the live open listener (dedupe by id) so a tab opened tonight that's
  // still open shows once with live numbers.
  const [tonightDocs, setTonightDocs] = useState<BillDueDoc[]>([]);
  const tonight = useMemo(() => getOperationalNightStr(), []);

  // Live: currently-open NC tabs (billdue + owner). One listener, mount-gated.
  useEffect(() => {
    const unsub = subscribeOpenNc(setOpen);
    return () => unsub();
  }, []);

  // 🆕 2026-07-07 (Khushi) — re-fetch keyed on open.length too: a tab punched
  // tonight then CLEARED after mount drops out of the live open listener, so
  // without a refetch tonight's total would silently undercount until refresh.
  useEffect(() => {
    let alive = true;
    fetchNcBillDueRoundsForNight(tonight).then((rows) => { if (alive) setTonightDocs(rows); });
    return () => { alive = false; };
  }, [tonight, open.length]);

  // One-shot: every NC doc created in the loaded range (for the COMP list).
  useEffect(() => {
    let alive = true;
    if (!loaded) { setRangeDocs([]); return; }
    setFetching(true);
    fetchNcForRange(start, end).then((rows) => { if (alive) { setRangeDocs(rows); setFetching(false); } });
    return () => { alive = false; };
  }, [start, end, loaded]);

  const openBillDue = useMemo(() => open.filter((d) => d.kind === "billdue"), [open]);

  // ── 🆕 2026-12-08 (auditor) — NC ITEM-WISE (any dates) + DUE PAYMENTS (month).
  // Read-only one-shot fetches on tap; never touch Sales/GST numbers.
  const [niStart, setNiStart] = useState(start);
  const [niEnd, setNiEnd] = useState(end);
  const [niBusy, setNiBusy] = useState(false);
  const [dueMonth, setDueMonth] = useState(tonight.slice(0, 7));
  const [dueBusy, setDueBusy] = useState(false);
  const [audMsg, setAudMsg] = useState("");
  const downloadNcItemwise = async () => {
    if (niBusy) return;
    let s = niStart, e = niEnd;
    if (!s || !e) { setAudMsg("Pick both dates."); return; }
    if (s > e) { const x = s; s = e; e = x; }
    setNiBusy(true); setAudMsg("");
    try {
      const [docs, comps] = await Promise.all([fetchNcForRange(s, e), fetchCompTablesForRange(s, e)]);
      const rows = buildNcItemRows(docs, comps, s, e, (k) => menuInfo?.get(k));
      downloadTextFile(`HOD_NC_Itemwise_${s}_to_${e}.csv`, ncItemwiseCsv(rows, s, e));
      setAudMsg(`✅ NC item-wise downloaded — ${rows.length} item line(s), ${s} → ${e}.`);
    } catch (err) {
      setAudMsg(`⚠ ${(err as Error)?.message || "Could not build the NC item-wise report."}`);
    } finally { setNiBusy(false); }
  };
  const downloadDuePayments = async () => {
    if (dueBusy || !/^\d{4}-\d{2}$/.test(dueMonth)) return;
    setDueBusy(true); setAudMsg("");
    try {
      const { start: s, end: e } = monthBounds(dueMonth);
      const rows = dueRowsForRange(await fetchNcForRange(s, e), s, e);
      downloadTextFile(`HOD_Due_Payments_${dueMonth}.csv`, duePaymentsCsv(rows, `${s} to ${e}`));
      setAudMsg(`✅ Due payments downloaded — ${rows.length} bill due(s) for ${dueMonth}.`);
    } catch (err) {
      setAudMsg(`⚠ ${(err as Error)?.message || "Could not build the due payments report."}`);
    } finally { setDueBusy(false); }
  };
  const openOwners = useMemo(() => open.filter((d) => d.kind === "owner" && !d.waived), [open]);
  const compRows = useMemo(
    () => rangeDocs
      .filter((d) => d.kind === "comp")
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)),
    [rangeDocs],
  );
  // 🆕 2026-07-01 (Khushi) — settled (cleared) bill-due tabs in the loaded range,
  // most-recently-cleared first, for the "tab lifetime" (opened → settled) view.
  // Reuses the existing one-shot range fetch → zero extra reads.
  const settledBillDue = useMemo(
    () => rangeDocs
      .filter((d) => d.kind === "billdue" && d.status === "cleared")
      .sort((a, b) => clearedMs(b) - clearedMs(a)),
    [rangeDocs],
  );

  // 🆕 2026-07-02 (Khushi) — WHO opened the tab: captain/staff bill-due rows are
  // stamped with staffEmployeeId (CaptainMode settle → BILL DUE); bar NC tabs
  // aren't. Display-only tag so captain-made rows are visibly present.
  const byOf = (d: BillDueDoc) => (d.staffEmployeeId ? "👨‍✈️ Captain/Staff" : "🍸 Bar");

  // ── 🆕 2026-08-06 (owner) — SETTLE PENDING BILL DUES from Boss Mode ──────
  // One consolidated panel: EVERY open bill-due tab (bar NC + captain staff
  // F&F) with a SETTLE button. Payment writes through the SAME
  // addBillDuePayment used by Bar/Captain mode (partial carries a balance,
  // full auto-clears + stamps clearedAt/clearedBy), so reports/GST see it
  // identically no matter where it was settled. Manager-PIN gated.
  const [bdPayTarget, setBdPayTarget] = useState<BillDueDoc | null>(null);
  const [bdPayAmt, setBdPayAmt] = useState<string>("");
  const [bdPayMethod, setBdPayMethod] = useState<NcPaymentMethod | null>(null);
  // 🆕 2026-12-08 (owner) — PROMOTER PAY: which promoter paid the guest's due.
  const [bdPromoter, setBdPromoter] = useState("");
  const [bdPayPin, setBdPayPin] = useState("");
  const [bdPayBusy, setBdPayBusy] = useState(false);
  const [bdPayErr, setBdPayErr] = useState("");
  const [bdPayDone, setBdPayDone] = useState("");
  // 🆕 2026-08-07 — allocation receipt: exactly which bill each rupee landed on
  const [bdPayReceipt, setBdPayReceipt] = useState<string[]>([]);
  // 🆕 2026-08-07 (owner) — settle scope: THIS bill only, or spread the typed
  // amount across ALL of this person's open tabs (oldest first). Person match
  // is by normalised customerName — same key the bar uses to reuse a tab.
  const [bdThisOnly, setBdThisOnly] = useState(true);
  // 🆕 2026-08-07 — tabs just cleared in THIS session (so they instantly show
  // in the SETTLED tab next to PENDING without waiting for a range LOAD).
  const [sessionSettled, setSessionSettled] = useState<BillDueDoc[]>([]);
  const [pendView, setPendView] = useState<"pending" | "settled">("pending");
  // 🆕 2026-08-07 — accountant search: filter pending/settled by name, phone
  // or GST bill number. Bill numbers come from the SAME serials the GST
  // register uses: per-punch roundInvoiceNumbers, the NC invoice number, and
  // any absorbed table-bill serials (sourceInvoiceNumber/s).
  const [bdSearch, setBdSearch] = useState("");
  // 🆕 2026-08-07 — SETTLED tab has its OWN date range (default: this month),
  // fetched on demand so the accountant sees the month's settled bills without
  // touching the VENUE SALES loader.
  const monthStart = useMemo(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`; }, []);
  const [stStart, setStStart] = useState(monthStart);
  const [stEnd, setStEnd] = useState(tonight);
  const [stRows, setStRows] = useState<BillDueDoc[]>([]);
  const [stLoading, setStLoading] = useState(false);
  const [stLoadedRange, setStLoadedRange] = useState("");
  // 🆕 2026-08-07 — range mode: by the night MONEY was collected (settled) or
  // the night the tab was BILLED (captain settle→bill due / bar round).
  const [stBy, setStBy] = useState<"paid" | "billed">("paid");
  const loadSettled = async () => {
    if (stLoading) return;
    // range is capped at ~2 months per load (one query per day server-side)
    const days = Math.abs((new Date(stEnd).getTime() - new Date(stStart).getTime()) / 86400000) + 1;
    if (days > 62) { setStLoadedRange(""); setStRows([]); setBfMsg(""); alert("Pick a range of 2 months or less — load longer periods month by month."); return; }
    setStLoading(true);
    setXcRows(null); setXcMsg("");
    try {
      const rows = stBy === "billed"
        ? await fetchBillDueByBilledRange(stStart, stEnd)
        : await fetchSettledBillDueRange(stStart, stEnd);
      setStRows(rows);
      setStLoadedRange(`${stStart} → ${stEnd} (${stBy === "billed" ? "billed" : "settled"})`);
    } finally { setStLoading(false); }
  };
  // 🆕 2026-08-07 — CROSS-CHECK: compare each loaded tab's billed amount with
  // the GST register invoices (fetchGstRange = audit truth) matched by serial.
  const [xcBusy, setXcBusy] = useState(false);
  const [xcMsg, setXcMsg] = useState("");
  const [xcRows, setXcRows] = useState<Array<{ name: string; nos: string; tab: number; gst: number; note: string }> | null>(null);
  const runCrossCheck = async () => {
    // RANGE-SCOPED: only valid in BY BILLED DATE mode — we compare the rounds
    // billed INSIDE the picked dates against GST invoices of the SAME dates.
    // (In settled mode a July-paid June tab would falsely mismatch.)
    if (xcBusy || !stRows.length || stBy !== "billed") return;
    setXcBusy(true); setXcMsg(""); setXcRows(null);
    try {
      const g = await fetchGstRange(stStart, stEnd);
      const invTotal = new Map<string, number>();
      for (const b of g.invoices) {
        if (b.isDuplicate || b.prePayment) continue;
        invTotal.set(String(b.billNumber), Math.round(b.total || 0));
      }
      const inRange = (n: string) => n >= stStart && n <= stEnd;
      const bad: Array<{ name: string; nos: string; tab: number; gst: number; note: string }> = [];
      let ok = 0, noNum = 0, legacy = 0;
      for (const d of stRows) {
        // Only the rounds billed inside the picked dates count.
        const roundsIn = (d.rounds || []).filter((r) => inRange(r.night));
        const expected = Math.round(roundsIn.reduce((s, r) => s + (r.total || 0), 0));
        if (!roundsIn.length || expected <= 0) continue; // nothing billed in range (edge merge artifact)
        const nos = billNosOf(d).filter((n) => !n.startsWith("NC")); // NC serials are the separate NC register
        const foundNos = nos.filter((n) => invTotal.has(n));
        if (!nos.length || !foundNos.length) { noNum++; continue; } // no GST serial in these dates — invoice prints at settle
        const gst = foundNos.reduce((s, n) => s + (invTotal.get(n) || 0), 0);
        if (Math.abs(gst - expected) <= 2) { ok++; continue; }
        // Under-shoot explained by legacy rounds not yet invoiced (pre-flip
        // interim slips — their invoice prints when the tab clears): not a mismatch.
        const hasUninvoiced = roundsIn.some((r) => !r.punchInvoiced) && gst < expected;
        if (hasUninvoiced) { legacy++; continue; }
        bad.push({ name: d.customerName || "—", nos: foundNos.join(", "), tab: expected, gst, note: "amounts differ — check this tab against the printed bill(s)" });
      }
      setXcRows(bad);
      setXcMsg(`Checked ${stRows.length} tab(s) for ${stStart} → ${stEnd}: ✅ ${ok} match the GST report exactly` +
        (bad.length ? ` · ❌ ${bad.length} mismatch(es) below` : "") +
        (legacy ? ` · ${legacy} partly invoiced (older rounds invoice when the tab clears — normal)` : "") +
        (noNum ? ` · ${noNum} with no GST invoice in these dates yet (prints at settle)` : ""));
    } catch (e) {
      setXcMsg(`Cross-check failed to load the GST register: ${e instanceof Error ? e.message : String(e)} — try again.`);
    } finally { setXcBusy(false); }
  };
  // 🆕 2026-08-07 — one-tap backfill: copy printed GST bill numbers from the
  // moved table reservations onto older tabs that show none.
  const [bfBusy, setBfBusy] = useState(false);
  const [bfMsg, setBfMsg] = useState("");
  // per-tab lookup result so each row can SAY why it has no number
  const [bfDetails, setBfDetails] = useState<Record<string, BillDueBackfillDetail>>({});
  const runBackfill = async (tabs: BillDueDoc[]) => {
    if (bfBusy) return;
    setBfBusy(true); setBfMsg("");
    try {
      const res = await backfillBillDueInvoiceNumbers(tabs);
      setBfDetails((prev) => ({ ...prev, ...res.details }));
      setBfMsg((res.stamped > 0
        ? `✅ Found and attached bill numbers on ${res.stamped} tab(s).`
        : "No printed table bill found for these tabs — they genuinely have no GST bill number (their invoice prints when the tab clears).")
        + (res.skippedAmbiguous ? ` ${res.skippedAmbiguous} tab(s) skipped — more than one possible bill matched, so nothing was attached (safer for the audit).` : ""));
    } finally { setBfBusy(false); }
  };
  // 🆕 2026-08-07 — AUTO-RUN the lookup once when the pending list arrives:
  // the button below 100+ rows was invisible, so numbers "never appeared".
  // Idempotent + strict (writes only a single unambiguous serial), and each
  // row then explains itself (found serial / bill never printed / no link).
  const bfAutoRan = useRef(false);
  useEffect(() => {
    if (bfAutoRan.current || !canSettleDues) return;
    const missing = openBillDue.filter((d) => d.kind === "billdue" && billNosOf(d).length === 0);
    if (!missing.length) return;
    bfAutoRan.current = true;
    void runBackfill(missing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openBillDue, canSettleDues]);
  const billNosOf = (d: BillDueDoc): string[] => {
    const out = new Set<string>();
    for (const s of d.roundInvoiceNumbers || []) if (s) out.add(String(s));
    if (d.ncInvoiceNumber) out.add(String(d.ncInvoiceNumber));
    if (d.sourceInvoiceNumber) out.add(String(d.sourceInvoiceNumber));
    for (const s of d.sourceInvoiceNumbers || []) if (s) out.add(String(s));
    return Array.from(out);
  };
  const matchesBdSearch = (d: BillDueDoc): boolean => {
    const q = bdSearch.trim().toLowerCase();
    if (!q) return true;
    if (String(d.customerName || "").toLowerCase().includes(q)) return true;
    if (String(d.customerPhone || "").replace(/\D/g, "").includes(q.replace(/\D/g, "") || "§")) return true;
    return billNosOf(d).some((n) => n.toLowerCase().includes(q));
  };
  // 🆕 2026-08-07 — the whole "NC BILL DUE" green box is now a dropdown.
  const [ncBoxOpen, setNcBoxOpen] = useState(false);
  // Person identity mirrors the tab-creation matcher: phone is AUTHORITATIVE
  // when present (last-10 digits); otherwise persisted nameKey + role + staff
  // id, so two different guests who share a name are never merged.
  const _ph10 = (d: BillDueDoc) => String(d.customerPhone || "").replace(/\D/g, "").slice(-10);
  const _nk = (d: BillDueDoc) =>
    d.nameKey || String(d.customerName || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const personKeyOf = (d: BillDueDoc): string | null => {
    const ph = _ph10(d);
    if (ph.length >= 10) return `ph:${ph}`;
    const nk = _nk(d);
    if (!nk) return null; // no usable identity → never group
    return `nm:${nk}|${d.role || ""}|${d.staffEmployeeId || ""}`;
  };
  const personTabsOf = (r: BillDueDoc) => {
    const k = personKeyOf(r);
    if (!k) return [r];
    return [...openBillDue]
      .filter((d) => personKeyOf(d) === k)
      .sort((a, b) => (a.operationalNight || "").localeCompare(b.operationalNight || ""));
  };
  const balOf = (d: BillDueDoc) => Math.round(d.balanceDue ?? d.amountDue ?? 0);
  // 🆕 2026-08-06 (owner) — ACCESS DENIED popup for staff without the
  // Staff-CRM "Settle bill dues" flag (list stays visible, button locked).
  const [bdDenied, setBdDenied] = useState(false);
  const openBdPay = (r: BillDueDoc) => {
    if (!canSettleDues) { setBdDenied(true); return; }
    setBdPayTarget(r);
    setBdPayAmt(String(Math.round(r.balanceDue ?? r.amountDue ?? 0)));
    setBdThisOnly(true);
    setBdPayMethod(null); setBdPromoter(""); setBdPayPin(""); setBdPayErr(""); setBdPayDone(""); setBdPayReceipt([]);
  };
  // Rounds without punchInvoiced (or ancient no-rounds docs) still need their
  // legacy settle-invoice printed on FULL clear — that printer lives in Bar
  // Mode only. Captain staff tabs are exempt (table invoice already printed).
  const needsBarModeFullClear = (d: BillDueDoc) => {
    if (d.staffEmployeeId) return false;
    const rounds = d.rounds || [];
    return rounds.length > 0 ? rounds.some((rd) => !rd.punchInvoiced) : true;
  };
  const markSessionSettled = (d: BillDueDoc) => {
    setSessionSettled((prev) => prev.some((x) => x.id === d.id) ? prev : [{
      ...d,
      balanceDue: 0, amountDue: 0, status: "cleared",
      // cleared = fully paid, so paid == billed (never trust the stale snapshot)
      amountPaid: billedOf(d),
      clearedAt: new Date().toISOString(), clearedBy: "BOSS (Sales)",
    } as BillDueDoc, ...prev]);
  };
  const submitBdPay = async () => {
    const r = bdPayTarget;
    if (!r?.id || bdPayBusy) return;
    // Belt-and-braces: the modal can't open without the flag, but never let a
    // settlement record without it either.
    if (!canSettleDues) { setBdPayErr("Access denied — you don't have bill-due settle permission."); return; }
    const personTabs = personTabsOf(r);
    const crossMode = !bdThisOnly && personTabs.length > 1;
    const bal = balOf(r);
    const capAmt = crossMode ? personTabs.reduce((s, d) => s + balOf(d), 0) : bal;
    const amt = Math.floor(Number(bdPayAmt));
    if (!Number.isFinite(amt) || amt <= 0) { setBdPayErr("Type how much is being settled."); return; }
    if (amt > capAmt) { setBdPayErr(`Can't take more than the outstanding ₹${capAmt.toLocaleString("en-IN")}.`); return; }
    if (!bdPayMethod) { setBdPayErr("Pick how it was paid — CASH / UPI / CARD / SALARY / PROMOTER PAY."); return; }
    if (bdPayMethod === "promoter" && bdPromoter.trim().length < 2) { setBdPayErr("Type the promoter's name for PROMOTER PAY."); return; }
    if (!bdPayPin.trim()) { setBdPayErr("Manager PIN required."); return; }
    // Allocation plan: THIS bill only, or oldest-first across the person's tabs.
    let rem = amt;
    const plan: { tab: BillDueDoc; take: number }[] = [];
    for (const tab of (crossMode ? personTabs : [r])) {
      if (rem <= 0) break;
      const take = Math.min(balOf(tab), rem);
      if (take > 0) { plan.push({ tab, take }); rem -= take; }
    }
    // 🔴 GST GUARD — a FULL clear of a pre-flip legacy bar tab must print its
    // settlement invoice, and that printer lives in Bar Mode only. Partials
    // are fine (they never clear). Captain staff tabs are exempt.
    for (const { tab, take } of plan) {
      if (needsBarModeFullClear(tab) && take >= balOf(tab)) {
        setBdPayErr(`"${tab.customerName || "This tab"}" (since ${tab.operationalNight || "—"}) is an older bar tab that still needs its GST invoice printed when it clears — clear THAT one fully from Bar Mode's NC panel (a partial payment works fine here).`);
        return;
      }
    }
    setBdPayBusy(true); setBdPayErr("");
    try {
      const pinOk = await checkManagerPin(bdPayPin.trim());
      if (!pinOk) { setBdPayErr("Wrong manager PIN."); return; }
      // Record sequentially, oldest tab first. Report what was ACTUALLY
      // recorded (res.applied) — each transaction clamps to the live balance.
      // Legacy pre-flip bar tabs carry blockFullClear so a concurrent payment
      // can never turn our partial into an invoice-skipping full clear.
      let took = 0; let clearedCount = 0; let failed = false; let blockedLegacy = 0;
      const liveBal = new Map<string, number>(); // authoritative balances from the txns
      const receipt: string[] = []; // 🆕 allocation receipt — which bill got what
      const labelOf = (tab: BillDueDoc) => {
        const nos = billNosOf(tab);
        return nos.length ? `bill ${nos.join(", ")}` : `tab since ${tab.operationalNight || "—"} (no GST bill no.)`;
      };
      for (const { tab, take } of plan) {
        if (!tab.id) continue;
        const res = await addBillDuePayment(tab.id, take, bdPayMethod, "BOSS (Sales)", {
          ...(needsBarModeFullClear(tab) ? { blockFullClear: true } : {}),
          ...(bdPayMethod === "promoter" ? { promoterName: bdPromoter.trim() } : {}),
        });
        if (res.blocked === "WOULD_CLEAR") { blockedLegacy++; liveBal.set(tab.id, Math.round(res.balanceDue ?? balOf(tab))); continue; }
        if (!res.ok) { failed = true; break; }
        const applied = Math.round(res.applied ?? take);
        const left = Math.round(res.balanceDue ?? 0);
        took += applied;
        liveBal.set(tab.id, left);
        receipt.push(`₹${applied.toLocaleString("en-IN")} → ${labelOf(tab)}${left <= 0 ? " — CLEARED ✅" : ` — ₹${left.toLocaleString("en-IN")} left`}`);
        if (left <= 0) { clearedCount++; markSessionSettled(tab); }
      }
      setBdPayReceipt(receipt);
      if ((failed || blockedLegacy) && took <= 0) {
        setBdPayErr(blockedLegacy
          ? "This payment would fully clear an older bar tab that still needs its GST invoice printed — clear that tab from Bar Mode's NC panel (a smaller partial works fine here)."
          : "Could not record the settlement — try again.");
        return;
      }
      // Remaining = live post-payment balances for touched tabs + last-known
      // balances for untouched ones (the list below refreshes live anyway).
      const leftPerson = Math.max(0, (crossMode ? personTabs : [r]).reduce(
        (s, d) => s + (d.id && liveBal.has(d.id) ? (liveBal.get(d.id) || 0) : balOf(d)), 0));
      const who = r.customerName || "this person";
      setBdPayDone(
        (crossMode
          ? `✅ ₹${took.toLocaleString("en-IN")} recorded via ${bdPayMethod.toUpperCase()} across ${who}'s bills (oldest first)${clearedCount ? ` — ${clearedCount} bill(s) fully settled` : ""}. About ₹${leftPerson.toLocaleString("en-IN")} still outstanding for ${who} (the list below is live).`
          : leftPerson <= 0
            ? `✅ Tab fully settled — ₹${took.toLocaleString("en-IN")} recorded via ${bdPayMethod.toUpperCase()}.`
            : `✅ ₹${took.toLocaleString("en-IN")} recorded via ${bdPayMethod.toUpperCase()} — ₹${leftPerson.toLocaleString("en-IN")} still outstanding.${took !== amt ? " (Recorded less than typed — the balance had changed.)" : ""}`)
        + (blockedLegacy ? ` ⚠ ${blockedLegacy} older bar tab(s) skipped — they must be fully cleared from Bar Mode so their GST invoice prints.` : "")
        + (failed ? " ⚠ One payment failed to record — check the list and retry the rest." : ""),
      );
      // Live open listener refreshes the list by itself; keep the modal open
      // so the boss reads the confirmation, then closes it.
    } catch {
      setBdPayErr("Could not record the settlement — check the connection and try again.");
    } finally {
      setBdPayBusy(false);
    }
  };
  // 🆕 2026-07-02 (Khushi) — captain COMP bills (whole table comped to ₹0) live
  // on the reservation doc, not on billDue → surface them from the venue-sales
  // aggregate (t.compBills, filled when VENUE SALES range is LOADed).
  const captainComps = useMemo(
    () => (t?.compBills || []).slice().sort((a, b) => (b.night || "").localeCompare(a.night || "")),
    [t],
  );
  const captainCompTotal = captainComps.reduce((s, c) => s + (c.value || 0), 0);

  const compValue = (d: BillDueDoc) => Math.round(d.compApplied ?? d.amountDue ?? 0);
  const billedOf = (d: BillDueDoc) =>
    Math.round((d.rounds || []).reduce((s, r) => s + (r.total || 0), 0) || d.totalBill || d.amountDue || 0);
  const ownerOwed = (d: BillDueDoc) => Math.round(d.balanceDue ?? d.amountDue ?? 0);

  const compTotal = compRows.reduce((s, d) => s + compValue(d), 0);
  const billOutstanding = openBillDue.reduce((s, d) => s + Math.round(d.balanceDue ?? 0), 0);
  const ownerTotal = openOwners.reduce((s, d) => s + ownerOwed(d), 0);

  // 🆕 2026-07-07 (Khushi) — TONIGHT-only bill-due: value of rounds punched
  // TONIGHT per tab (legacy tabs without per-round nights fall back to whole-tab
  // billed when the tab was opened tonight). Merged one-shot fetch + live open
  // (live version of a doc wins on id collision).
  const tonightBilledOf = (d: BillDueDoc) => {
    const rounds = (d.rounds || []).filter((r) => r.night === tonight);
    if (rounds.length > 0) return Math.round(rounds.reduce((s, r) => s + (r.total || 0), 0));
    return d.operationalNight === tonight ? billedOf(d) : 0;
  };
  const tonightBillDue = useMemo(() => {
    const byId = new Map<string, BillDueDoc>();
    tonightDocs.filter((d) => d.kind === "billdue").forEach((d) => { if (d.id) byId.set(d.id, d); });
    open
      .filter((d) => d.kind === "billdue" && ((d.roundNights || []).includes(tonight) || d.operationalNight === tonight))
      .forEach((d) => { if (d.id) byId.set(d.id, d); });
    return Array.from(byId.values());
  }, [tonightDocs, open, tonight]);
  const tonightBar = tonightBillDue.filter((d) => !d.staffEmployeeId);
  const tonightCaptain = tonightBillDue.filter((d) => !!d.staffEmployeeId);
  const tonightSum = (list: BillDueDoc[]) => list.reduce((s, d) => s + tonightBilledOf(d), 0);
  // ALL-NIGHTS running bill due — live balances of every OPEN tab, split bar/captain.
  const runBar = openBillDue.filter((d) => !d.staffEmployeeId).reduce((s, d) => s + Math.round(d.balanceDue ?? 0), 0);
  const runCaptain = openBillDue.filter((d) => !!d.staffEmployeeId).reduce((s, d) => s + Math.round(d.balanceDue ?? 0), 0);
  // 🆕 2026-07-07 (Khushi) — proof rows per side: every OPEN tab (all nights)
  // PLUS every tab billed TONIGHT (even if already settled), deduped by id so
  // the row table always covers everything the tiles above it are counting.
  const barProofRows = useMemo(() => {
    const byId = new Map<string, BillDueDoc>();
    tonightBillDue.filter((d) => !d.staffEmployeeId).forEach((d) => { if (d.id) byId.set(d.id, d); });
    openBillDue.filter((d) => !d.staffEmployeeId).forEach((d) => { if (d.id) byId.set(d.id, d); });
    return Array.from(byId.values());
  }, [tonightBillDue, openBillDue]);
  const captainProofRows = useMemo(() => {
    const byId = new Map<string, BillDueDoc>();
    tonightBillDue.filter((d) => !!d.staffEmployeeId).forEach((d) => { if (d.id) byId.set(d.id, d); });
    openBillDue.filter((d) => !!d.staffEmployeeId).forEach((d) => { if (d.id) byId.set(d.id, d); });
    return Array.from(byId.values());
  }, [tonightBillDue, openBillDue]);

  // 🆕 2026-07-07 (Khushi) — LADIES FREE DRINKS. Rows stay status:"open" forever
  // (same pattern as comp rows) so the live open-NC listener doubles as the
  // RUNNING (all-nights) total; tonight = rows punched on tonight's night.
  const openLadies = useMemo(
    () => open.filter((d) => d.kind === "ladies")
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)),
    [open],
  );
  const ladiesRunning = openLadies.reduce((s, d) => s + compValue(d), 0);
  const ladiesTonightRows = useMemo(
    () => openLadies.filter((d) => d.operationalNight === tonight),
    [openLadies, tonight],
  );
  const ladiesTonight = ladiesTonightRows.reduce((s, d) => s + compValue(d), 0);

  // 🆕 2026-07-07 (Khushi) — OWNERS TONIGHT: owner tabs that had a round punched
  // tonight (one-shot roundNights fetch merged with the live open listener, live
  // doc wins on id collision), valued at TONIGHT's rounds only.
  const ownersTonightRows = useMemo(() => {
    const byId = new Map<string, BillDueDoc>();
    tonightDocs.filter((d) => d.kind === "owner").forEach((d) => { if (d.id) byId.set(d.id, d); });
    open
      .filter((d) => d.kind === "owner" && ((d.roundNights || []).includes(tonight) || d.operationalNight === tonight))
      .forEach((d) => { if (d.id) byId.set(d.id, d); });
    return Array.from(byId.values());
  }, [tonightDocs, open, tonight]);
  const ownersTonight = ownersTonightRows.reduce((s, d) => s + tonightBilledOf(d), 0);

  // 🆕 2026-07-07 (Khushi) — NC COMP tonight + running, LIVE. Comp rows stay
  // status:"open" forever (one-shot give-aways, never settled) so the live
  // open-NC listener carries the full history — same trick as ladies.
  const openComps = useMemo(
    () => open.filter((d) => d.kind === "comp")
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)),
    [open],
  );
  const compRunning = openComps.reduce((s, d) => s + compValue(d), 0);
  const compTonightRows = useMemo(
    () => openComps.filter((d) => d.operationalNight === tonight),
    [openComps, tonight],
  );
  const compTonight = compTonightRows.reduce((s, d) => s + compValue(d), 0);

  // 🆕 2026-07-07 (Khushi) — CAPTAIN COMPS tonight: comp bills live on the
  // reservation doc (surfaced via the LOADed venue-sales aggregate), so
  // "tonight" needs a loaded range that covers tonight.
  const capTonightRows = useMemo(
    () => captainComps.filter((c) => c.night === tonight),
    [captainComps, tonight],
  );
  const capTonight = capTonightRows.reduce((s, c) => s + (c.value || 0), 0);

  // 🆕 2026-07-07 (Khushi) — RUNNING BILLED per side: total billed so far on
  // every OPEN bill-due tab (all nights, live). Outstanding = still unpaid.
  const runBarBilled = openBillDue.filter((d) => !d.staffEmployeeId).reduce((s, d) => s + billedOf(d), 0);
  const runCaptainBilled = openBillDue.filter((d) => !!d.staffEmployeeId).reduce((s, d) => s + billedOf(d), 0);

  // 🆕 2026-07-07 (Khushi) — ONE-TAP EXCEL. Builds a CSV (opens straight in
  // Excel — UTF-8 BOM so ₹/emoji-free headers render clean) with a SUMMARY
  // block on top + one flat row per NC record across every bucket.
  const downloadNcExcel = () => {
    const esc = (v: string | number) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const L: string[] = [];
    L.push("HOD NC (NON-CHARGEABLE) REPORT");
    L.push(`Downloaded,${esc(new Date().toLocaleString("en-IN"))}`);
    L.push(`Tonight,${tonight}`);
    L.push(`Loaded range,${esc(loadedRange || "not loaded — tap LOAD for range data")}`);
    L.push("");
    L.push("SUMMARY,AMOUNT (Rs)");
    L.push(`NEVER IN SALES - NC Comp (bar) TONIGHT,${Math.round(compTonight)}`);
    L.push(`NEVER IN SALES - NC Comp (bar) RUNNING (all nights),${Math.round(compRunning)}`);
    L.push(`NEVER IN SALES - NC Comp given (range),${Math.round(t ? t.ncComp : compTotal)}`);
    L.push(`NEVER IN SALES - Captain comps TONIGHT (needs range incl tonight),${Math.round(capTonight)}`);
    L.push(`NEVER IN SALES - Captain comp bills (range),${Math.round(captainCompTotal)}`);
    L.push(`NEVER IN SALES - Ladies free drinks TONIGHT,${Math.round(ladiesTonight)}`);
    L.push(`NEVER IN SALES - Ladies free drinks RUNNING (all nights),${Math.round(ladiesRunning)}`);
    L.push(`NEVER IN SALES - Owners billed TONIGHT,${Math.round(ownersTonight)}`);
    L.push(`NEVER IN SALES - Owners owed RUNNING (live),${Math.round(ownerTotal)}`);
    L.push(`COUNTS IN SALES - Bill due billed TONIGHT (bar),${Math.round(tonightSum(tonightBar))}`);
    L.push(`COUNTS IN SALES - Bill due billed TONIGHT (captain),${Math.round(tonightSum(tonightCaptain))}`);
    L.push(`COUNTS IN SALES - Bill due billed in range,${Math.round(t?.ncBillDueBilled || 0)}`);
    L.push(`COUNTS IN SALES - Bill due outstanding now (bar),${Math.round(runBar)}`);
    L.push(`COUNTS IN SALES - Bill due outstanding now (captain),${Math.round(runCaptain)}`);
    L.push("");
    // 🆕 2026-08-04 (owner: "where is the NC bill number for owners in the
    // Excel?") — NC BILL NO column added. Uses the REAL register serial stamped
    // at log time (ncInvoiceNumber, e.g. NC2627001). Older rows logged before
    // the serial existed have none → blank, by design (never invent a number
    // in a money report).
    L.push("TYPE,NC BILL NO,IN SALES?,PERSON,PHONE,ROLE,BY,NIGHT,ITEMS,ITEM VALUE (Rs),SC (Rs),GST (Rs),BILLED (Rs),PAID (Rs),BALANCE (Rs),STATUS,APPROVED BY");
    const itemsOf = (d: BillDueDoc) => (d.items || []).map((it) => `${it.qty}x ${it.n}`).join(" | ");
    const statusOf = (d: BillDueDoc) =>
      d.status === "cleared" ? "SETTLED" : d.waived ? "WAIVED" : (d.status || "OPEN").toUpperCase();
    const ncNoOf = (d: BillDueDoc) =>
      String((d as BillDueDoc & { ncInvoiceNumber?: string | null }).ncInvoiceNumber || "");
    // 🆕 2026-08-04 (owner) — BILL DUE rows are IN SALES, so their bill number
    // must be the REAL GST serial(s) that appear in the GST/Audit report
    // (roundInvoiceNumbers, HOD-style — one per punched round; sourceInvoiceNumber(s)
    // for bills printed before the table moved to Bill Due). NC-series numbers
    // are for never-in-sales rows only (owners/comps/ladies).
    const gstNoOf = (d: BillDueDoc) => {
      const x = d as BillDueDoc & { roundInvoiceNumbers?: string[]; sourceInvoiceNumbers?: string[]; sourceInvoiceNumber?: string | null };
      const nos = [...(x.roundInvoiceNumbers || []), ...(x.sourceInvoiceNumbers || [])];
      if (x.sourceInvoiceNumber) nos.push(x.sourceInvoiceNumber);
      return Array.from(new Set(nos.filter(Boolean))).join(" | ");
    };
    const push = (type: string, inSales: string, d: BillDueDoc, vals: { value: number; sc: number; gst: number; billed: number; paid: number; bal: number }, billNoOverride?: string) =>
      L.push([
        type, billNoOverride !== undefined ? billNoOverride : ncNoOf(d), inSales, d.customerName || "", d.customerPhone || "", d.role || "",
        d.staff || (d.staffEmployeeId ? "CAPTAIN/STAFF" : "BAR"),
        d.lastRoundNight || d.operationalNight || "", itemsOf(d),
        Math.round(vals.value), Math.round(vals.sc), Math.round(vals.gst),
        Math.round(vals.billed), Math.round(vals.paid), Math.round(vals.bal),
        statusOf(d), d.approvedBy || "",
      ].map(esc).join(","));
    openLadies.forEach((d) => push("LADIES FREE DRINKS", "NO", d, { value: compValue(d), sc: 0, gst: 0, billed: compValue(d), paid: 0, bal: 0 }));
    openOwners.forEach((d) => push("OWNER", "NO", d, { value: ownerOwed(d), sc: 0, gst: 0, billed: billedOf(d), paid: Math.round(d.amountPaid || 0), bal: ownerOwed(d) }));
    rangeDocs
      .filter((d) => d.kind === "owner" && d.status !== "open")
      .forEach((d) => push("OWNER (closed)", "NO", d, { value: billedOf(d), sc: 0, gst: 0, billed: billedOf(d), paid: Math.round(d.amountPaid || 0), bal: 0 }));
    compRows.forEach((d) => push("NC COMP", "NO", d, { value: compValue(d), sc: 0, gst: 0, billed: compValue(d), paid: 0, bal: 0 }));
    captainComps.forEach((c) =>
      L.push([
        "CAPTAIN COMP BILL", String((c as any).ncInvoiceNumber || (c as any).billNumber || ""), "NO", c.name || "", "", "", "CAPTAIN/STAFF", c.night || "",
        c.tableId ? `Table ${c.tableId}` : "", Math.round(c.value || 0), 0, 0,
        Math.round(c.value || 0), 0, 0, "COMPED", c.approvedBy || "",
      ].map(esc).join(",")));
    openBillDue.forEach((d) => push("NC BILL DUE (open)", "YES", d, {
      value: Math.round(d.subtotal || 0), sc: Math.round(d.serviceCharge || 0), gst: Math.round(d.tax || 0),
      billed: billedOf(d), paid: Math.round(d.amountPaid || 0), bal: Math.round(d.balanceDue ?? 0),
    }, gstNoOf(d)));
    settledBillDue.forEach((d) => push("NC BILL DUE (settled)", "YES", d, {
      value: Math.round(d.subtotal || 0), sc: Math.round(d.serviceCharge || 0), gst: Math.round(d.tax || 0),
      billed: billedOf(d), paid: Math.round(d.amountPaid || 0), bal: 0,
    }, gstNoOf(d)));
    const blob = new Blob(["\uFEFF" + L.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `HOD-NC-REPORT-${tonight}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // 🆕 2026-07-08 (Khushi) — NC COMP REGISTER download: Bill No | Date | Time |
  // Customer Name | Given By | Reason | Approved By | Items | Amount
  // Bill No = NC + DDDD (opening-day + next-day digits) + 3-digit seq per night.
  // Seq restarts at 001 for every operational night, ordered by createdAt ASC.
  const downloadNcCompRegister = () => {
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const row = (cells: unknown[]) => cells.map(esc).join(",");
    const getNightId = (ymd: string): string => {
      if (!ymd) return "0000";
      const d = new Date(ymd + "T00:00:00Z");
      const dd = String(d.getUTCDate()).padStart(2, "0");
      const nd = new Date(d.getTime() + 86400_000);
      return `${dd}${String(nd.getUTCDate()).padStart(2, "0")}`;
    };
    const sorted = [...openComps].sort((a, b) => {
      const na = a.operationalNight || ""; const nb = b.operationalNight || "";
      if (na !== nb) return na < nb ? -1 : 1;
      return (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0);
    });
    const L: string[] = [];
    L.push("HOUSE OF DOPAMINE — NC COMP REGISTER");
    L.push(row(["Downloaded", new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })]));
    L.push(row(["Total NC comps", sorted.length, "Total comp value", `Rs ${sorted.reduce((s, d) => s + compValue(d), 0).toLocaleString("en-IN")}`]));
    L.push("All comps: NO GST, NO Service Charge. Excluded from Gross, Net and all tax registers.");
    L.push("");
    L.push(row(["Bill No", "Date", "Time", "Customer Name", "Given By", "Reason", "Approved By", "Items", "Amount (Rs)"]));
    let lastNight = ""; let seq = 0;
    for (const d of sorted) {
      const night = d.operationalNight || "";
      if (night !== lastNight) { lastNight = night; seq = 0; }
      seq++;
      // 🆕 2026-07-31 (owner: "CSV bill numbers don't match the NC tab") —
      // prefer the REAL register serial stamped at log time (ncInvoiceNumber,
      // NC2627…, same number printed on the paper and shown in the NC tab /
      // Bill Reprint). The synthetic night-based number (NC<dd><dd><seq>) is
      // only a fallback for entries logged before 16 Jul 2026, when the real
      // serial didn't exist yet.
      const realNo = (d as BillDueDoc & { ncInvoiceNumber?: string | null }).ncInvoiceNumber;
      const billNo = realNo || `NC${getNightId(night)}${String(seq).padStart(3, "0")}`;
      const caSec = d.createdAt?.seconds ?? null;
      const caMs = caSec ? caSec * 1000 : null;
      const dateStr = caMs
        ? new Date(caMs).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })
        : night;
      const timeStr = caMs
        ? new Date(caMs).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })
        : "—";
      const items = (d.items || []).map((it) => `${it.qty}x ${it.n} @Rs${it.p}`).join("; ");
      L.push(row([billNo, dateStr, timeStr, d.customerName || "—", d.staff || "—", d.role || "—", d.approvedBy || "—", items || "—", compValue(d)]));
    }
    if (sorted.length === 0) L.push("(no NC comp entries found)");
    const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `HOD_NC_Comp_Register_as_of_${tonight}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const tonightTable = (list: BillDueDoc[], filename: string) => (
    <LimitedTable
      filename={filename}
      head={["Person", "Role", "Billed Tonight", "Balance (live)", "Status"]}
      rows={list.map((d) => [
        d.customerName || "—",
        d.role || "—",
        inr(tonightBilledOf(d)),
        d.status === "open" ? inr(Math.round(d.balanceDue ?? 0)) : "—",
        d.status === "cleared" ? "✅ Settled" : d.status === "open" ? "🟡 Open" : (d.status || "—"),
      ])}
      highlightCol={2}
    />
  );

  // 🆕 2026-08-04 (owner) — ALL NC BILLS, one list. Union of the live open
  // listener + tonight's punched tabs + the LOADed range, deduped by doc id
  // (live doc wins). Includes WAIVED owner tabs — the reason "missing" owner
  // bills couldn't be found: waive-off hides them from the live Owners box.
  const allNcRows = useMemo(() => {
    const byId = new Map<string, BillDueDoc>();
    for (const d of rangeDocs) if (d.id) byId.set(d.id, d);
    for (const d of tonightDocs) if (d.id) byId.set(d.id, d);
    for (const d of open) if (d.id) byId.set(d.id, d);
    return Array.from(byId.values())
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  }, [rangeDocs, tonightDocs, open]);
  const ncKindLabel = (d: BillDueDoc) =>
    d.kind === "owner" ? "👑 OWNERS"
      : d.kind === "billdue" ? "📄 BILL DUE"
      : d.kind === "ladies" ? "💃 LADIES"
      : d.kind === "comp" ? "🎁 NC COMP"
      : "🎁 COMP (legacy)";
  const ncStatusLabel = (d: BillDueDoc) =>
    d.waived ? "👑 WAIVED OFF"
      : d.status === "cleared" ? "✅ Settled"
      : d.status === "voided" ? "🚫 Voided"
      : "🟡 Open";
  const allNcTable = (
    <LimitedTable
      filename="hod-all-nc-bills"
      head={["NC #", "Type", "Night", "Guest", "Role", "Punched By", "Approved By", "Value", "Paid", "Status"]}
      rows={allNcRows.map((d) => [
        d.ncInvoiceNumber || "—",
        ncKindLabel(d),
        d.lastRoundNight || d.operationalNight || "—",
        d.customerName || "—",
        d.role || "—",
        d.staff || "—",
        d.approvedBy || "—",
        inr((d.kind === "comp" || d.kind === "ladies") ? compValue(d) : billedOf(d)),
        inr(Math.round(d.amountPaid || 0)),
        ncStatusLabel(d),
      ])}
      highlightCol={7}
    />
  );

  // 🆕 2026-07-07 (Khushi) — per-side row-wise table for the BILL DUE boxes so
  // every tile has its proof rows right under it (10 shown, expand + download).
  const billDueSideTable = (list: BillDueDoc[], filename: string) => (
    <LimitedTable
      filename={filename}
      head={["Person", "Role", "Billed Tonight", "Billed Total", "Paid", "Outstanding", "Status", "Night"]}
      rows={list.map((d) => [
        d.customerName || "—",
        d.role || "—",
        inr(tonightBilledOf(d)),
        inr(billedOf(d)),
        inr(Math.round(d.amountPaid || 0)),
        d.status === "open" ? inr(Math.round(d.balanceDue ?? 0)) : "—",
        d.status === "cleared" ? "✅ Settled" : d.status === "open" ? "🟡 Open" : (d.status || "—"),
        d.lastRoundNight || d.operationalNight || "—",
      ])}
      highlightCol={5}
    />
  );

  return (
    <div>
      <div style={{ fontSize: 22, fontWeight: 900, letterSpacing: -0.4, marginBottom: 4 }}>🎟️ NC — Non-Chargeable</div>
      <div style={{ fontSize: 12, fontWeight: 700, color: C.grey, marginBottom: 16 }}>
        Open tabs are LIVE (who owes / who's owed right now). Comp give-aways + settled tabs follow the date range below — pick dates + tap LOAD.
      </div>

      {dateControls}

      {/* 🆕 2026-07-07 (Khushi) — one-tap Excel with EVERY NC record. */}
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 14 }}>
        <button onClick={downloadNcExcel}
          style={{ padding: "12px 22px", borderRadius: 10, background: "#23A094", border: `2px solid ${C.ink}`, color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.6, cursor: "pointer", boxShadow: SHADOW_SM, textTransform: "uppercase" }}>
          ⬇️ Download Excel — All NC Data
        </button>
      </div>

      {/* 🆕 2026-12-08 (auditor) — NC ITEM-WISE + DUE PAYMENTS downloads */}
      <Section title="📑 Auditor Downloads — NC Item-wise · Due Payments">
        <div style={{ display: "grid", gap: 12 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span style={{ fontSize: 12, fontWeight: 900, color: C.ink, minWidth: 120 }}>NC ITEM-WISE</span>
            <input type="date" value={niStart} onChange={(e) => setNiStart(e.target.value)}
              style={{ padding: "8px 10px", borderRadius: 9, border: `2px solid ${C.ink}`, background: "#fff", fontSize: 12.5, fontWeight: 800, color: "#000" }} />
            <span style={{ fontWeight: 900, color: C.ink }}>→</span>
            <input type="date" value={niEnd} onChange={(e) => setNiEnd(e.target.value)}
              style={{ padding: "8px 10px", borderRadius: 9, border: `2px solid ${C.ink}`, background: "#fff", fontSize: 12.5, fontWeight: 800, color: "#000" }} />
            <button onClick={() => { void downloadNcItemwise(); }} disabled={niBusy} data-testid="button-download-nc-itemwise"
              style={{ padding: "9px 16px", borderRadius: 9, background: niBusy ? "#9a9a9a" : "#000", border: `2px solid ${C.ink}`, color: "#fff", fontSize: 12, fontWeight: 900, letterSpacing: 0.4, cursor: niBusy ? "default" : "pointer" }}>
              {niBusy ? "BUILDING…" : "⬇️ DOWNLOAD NC ITEM-WISE"}
            </button>
          </div>
          <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: -6 }}>
            Every item given as NC Comp, Owner, Ladies or BILL DUE (plus captain-comped tables) — Ticket No · Date · Item · Size · Department · NC By · Reason · Comment · Qty · Price · Total.
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span style={{ fontSize: 12, fontWeight: 900, color: C.ink, minWidth: 120 }}>DUE PAYMENTS</span>
            <input type="month" value={dueMonth} onChange={(e) => setDueMonth(e.target.value)}
              style={{ padding: "8px 10px", borderRadius: 9, border: `2px solid ${C.ink}`, background: "#fff", fontSize: 12.5, fontWeight: 800, color: "#000" }} />
            <button onClick={() => { void downloadDuePayments(); }} disabled={dueBusy} data-testid="button-download-due-payments"
              style={{ padding: "9px 16px", borderRadius: 9, background: dueBusy ? "#9a9a9a" : "#23A094", border: `2px solid ${C.ink}`, color: "#fff", fontSize: 12, fontWeight: 900, letterSpacing: 0.4, cursor: dueBusy ? "default" : "pointer" }}>
              {dueBusy ? "BUILDING…" : "⬇️ DOWNLOAD DUE PAYMENTS (MONTH)"}
            </button>
          </div>
          <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: -6 }}>
            One row per BILL DUE: name, phone, date, time, table/bar, bill no, amount, punched by, approved by, PAID / PART-PAID / PENDING, settle date, mode (incl. PROMOTER PAY), collected by, WhatsApp ✅/❌.
          </div>
          {audMsg && <div style={{ fontSize: 12, fontWeight: 800, color: audMsg.startsWith("⚠") ? "#B3261E" : "#1D7A46" }}>{audMsg}</div>}
        </div>
      </Section>

      {/* 🆕 2026-08-04 (owner: "where are the OWNERS bills?") — ALL NC BILLS in
          ONE place: every billDue row of EVERY kind (comp / bill due / owners /
          ladies), including WAIVED owner tabs (which vanish from the live
          Owners box the moment they're waived — that's where the 'missing'
          owner bills were). Live open docs + the LOADed range, deduped. */}
      <Section title="📒 ALL NC BILLS — Every Type, One List">
        <div style={{ fontSize: 12, fontWeight: 700, color: C.grey, marginBottom: 10 }}>
          Everything ever punched as NC: comps, bill-due tabs, owners (even after waive-off) and ladies drinks.
          Live open tabs always show; tap LOAD above to pull settled/waived history for a date range.
        </div>
        {allNcTable}
      </Section>

      {/* ════ BIG BOX 1 — ALL COMPS (never in sales) ════ */}
      <div style={{ border: `3px solid ${C.ink}`, borderRadius: 18, background: "#FFF0F9", padding: 14, marginBottom: 26, boxShadow: SHADOW_SM }}>
        <div style={{ padding: "12px 16px", borderRadius: 12, background: "#FFD6F2", border: `2px solid ${C.ink}`, fontSize: 14, fontWeight: 900, letterSpacing: 0.4, marginBottom: 14 }}>
          🚫 ALL COMPS — NO GST OR SC IS CALCULATED · EXCLUDED FROM GROSS &amp; NET
        </div>

      {/* ── 💃 LADIES FREE DRINKS — tonight + running, live ── */}
      <Section title="💃 Ladies Free Drinks — Tonight + Running (live)">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 12, marginBottom: 12 }}>
          <DashTile label="🌙 Tonight" value={inr(ladiesTonight)} accent="#C2187A" sub={`${ladiesTonightRows.length} entr${ladiesTonightRows.length === 1 ? "y" : "ies"} tonight`} />
          <DashTile label="📒 Running Total (all nights)" value={inr(ladiesRunning)} accent="#C2187A" sub={`${openLadies.length} total entr${openLadies.length === 1 ? "y" : "ies"} · live`} />
        </div>
        {openLadies.length === 0 ? (
          <Empty>No ladies free drinks logged yet.</Empty>
        ) : (
          <LimitedTable
            filename={`HOD-LADIES-FREE-DRINKS-${tonight}.csv`}
            head={["Guest", "Value", "Night", "By Staff", "Approved By"]}
            rows={openLadies.map((d) => [
              d.customerName || "—",
              inr(compValue(d)),
              d.operationalNight || "—",
              d.staff || "—",
              d.approvedBy || "—",
            ])}
            highlightCol={1}
          />
        )}
      </Section>

      {/* ── 🎁 NC COMP (BAR) — tonight + running, live; detail table follows range ── */}
      <Section title="🎁 NC Comp Given (Bar) — Tonight + Running (live)">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 12, marginBottom: 12 }}>
          <DashTile label="🌙 Tonight" value={inr(compTonight)} accent="#B45309" sub={`${compTonightRows.length} comp${compTonightRows.length === 1 ? "" : "s"} tonight · live`} />
          <DashTile label="📒 Running Total (all nights)" value={inr(compRunning)} accent="#B45309" sub={`${openComps.length} total comp${openComps.length === 1 ? "" : "s"} · live`} />
        </div>
        {openComps.length === 0 ? (
          <Empty>No NC comps logged yet.</Empty>
        ) : (
          <LimitedTable
            filename={`HOD-NC-COMP-BAR-${tonight}.csv`}
            head={["Guest", "Role", "Comp Value", "Approved By", "Night"]}
            rows={openComps.map((d) => [
              d.customerName || "—",
              d.role || "—",
              inr(compValue(d)),
              d.approvedBy || "—",
              d.operationalNight || "—",
            ])}
            highlightCol={2}
          />
        )}
        {/* 📥 NC COMP REGISTER — full detail download with Bill No, Date, Time,
            Given By, Reason, Approved By, Items, Amount */}
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: `2px dashed ${C.ink}` }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginBottom: 6 }}>
            📋 NC COMP REGISTER — full audit CSV (all nights · Bill No · items · given by)
          </div>
          <button
            onClick={downloadNcCompRegister}
            style={{
              padding: "10px 20px", borderRadius: 8,
              background: "#000", border: `2px solid ${C.ink}`,
              color: "#fff", fontSize: 13, fontWeight: 900,
              letterSpacing: 0.5, cursor: "pointer", boxShadow: SHADOW_SM,
              display: "inline-flex", alignItems: "center", gap: 6,
            }}
          >
            📥 Download NC Comp Register
          </button>
          <div style={{ fontSize: 10, color: C.grey, marginTop: 5 }}>
            Columns: Bill No · Date · Time · Customer Name · Given By · Reason · Approved By · Items · Amount
          </div>
        </div>
      </Section>

      {/* ── 👨‍✈️ CAPTAIN COMPS — tonight + running (from LOADed venue-sales aggregate) ── */}
      <Section title="👨‍✈️ Captain Comps — Tonight + Running (tables comped to ₹0)">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 12, marginBottom: 12 }}>
          <DashTile label="🌙 Tonight" value={inr(capTonight)} accent="#B45309" sub={t ? `${capTonightRows.length} comp bill${capTonightRows.length === 1 ? "" : "s"} tonight · needs range incl. tonight` : "tap LOAD (range incl. tonight)"} />
          <DashTile label="📒 Running Total (loaded range)" value={inr(captainCompTotal)} accent="#B45309" sub={t ? `${captainComps.length} comp bill${captainComps.length === 1 ? "" : "s"} in ${loadedRange || "range"}` : "tap LOAD to fill"} />
        </div>
        {!t ? (
          <Empty>
            <button onClick={onLoad} disabled={loading}
              style={{ padding: "10px 22px", borderRadius: 8, background: loading ? C.grey : C.pink, border: `2px solid ${C.ink}`, color: C.ink, fontSize: 14, fontWeight: 900, letterSpacing: 0.6, cursor: loading ? "default" : "pointer", boxShadow: SHADOW_SM }}>
              {loading ? "LOADING…" : "LOAD RANGE"}
            </button>
            <div style={{ marginTop: 8 }}>Pick a date range under VENUE SALES, then LOAD to see captain-comped table bills.</div>
          </Empty>
        ) : captainComps.length === 0 ? (
          <Empty>No captain-comped table bills in {loadedRange || "this range"}.</Empty>
        ) : (
          <LimitedTable
            filename={`HOD-CAPTAIN-COMPS-${tonight}.csv`}
            head={["Table", "Guest", "Captain", "Comp Value", "Reason", "Approved By", "Night"]}
            rows={captainComps.map((c) => [
              c.tableId || "—",
              c.name || "—",
              c.captain || "—",
              inr(c.value || 0),
              c.reason || "—",
              c.approvedBy || "—",
              c.night || "—",
            ])}
            highlightCol={3}
          />
        )}
      </Section>

      {/* ── 👑 OWNERS — tonight + running, live ── */}
      <Section title="👑 Owners — Tonight + Running (live)">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 12, marginBottom: 12 }}>
          <DashTile label="🌙 Owners Tonight" value={inr(ownersTonight)} sub={`${ownersTonightRows.length} owner tab(s) with rounds tonight`} />
          <DashTile label="📒 Owners Running (owed)" value={inr(ownerTotal)} sub={`${openOwners.length} open owner tab(s) · live`} />
        </div>
        {openOwners.length === 0 ? (
          <Empty>No outstanding owner tabs.</Empty>
        ) : (
          <LimitedTable
            filename={`HOD-OWNERS-${tonight}.csv`}
            head={["Owner", "Approved By", "Amount Owed", "Night"]}
            rows={openOwners.map((d) => [
              d.customerName || "—",
              d.approvedBy || "—",
              inr(ownerOwed(d)),
              d.lastRoundNight || d.operationalNight || "—",
            ])}
            highlightCol={2}
          />
        )}
      </Section>
      </div>

      {/* ════ BIG BOX 2 — REAL BILLS (counts in sales) ════ */}
      <div style={{ border: `3px solid ${C.ink}`, borderRadius: 18, background: "#EFFAF7", padding: 14, marginBottom: 26, boxShadow: SHADOW_SM }}>
        {/* 🆕 2026-08-07 — this whole green box is now a DROPDOWN (tap to open/close). */}
        <div onClick={() => setNcBoxOpen((v) => !v)}
          style={{ padding: "12px 16px", borderRadius: 12, background: "#D9F2EE", border: `2px solid ${C.ink}`, fontSize: 14, fontWeight: 900, letterSpacing: 0.4, marginBottom: ncBoxOpen ? 14 : 0, color: C.ink, cursor: "pointer", display: "flex", alignItems: "center", gap: 10, userSelect: "none" }}>
          <span style={{ fontSize: 13 }}>{ncBoxOpen ? "▼" : "▶"}</span>
          <span style={{ flex: 1 }}>✅ NC BILL DUE — GST + SC CALCULATED · INCLUDED IN GROSS &amp; NET (on the night BILLED)</span>
          <span style={{ fontSize: 11.5, fontWeight: 800, color: C.grey, whiteSpace: "nowrap" }}>{ncBoxOpen ? "tap to close" : `${openBillDue.length} open · ₹${Math.round(runBar + runCaptain).toLocaleString("en-IN")} — tap to open`}</span>
        </div>

      {ncBoxOpen && (<>
      {/* ── 🆕 2026-08-06 (owner) — PENDING BILL DUES with SETTLE buttons.
          Every open tab (bar + captain staff F&F), all nights, live. Same
          addBillDuePayment write as Bar/Captain mode; manager-PIN gated.
          🆕 2026-08-07 — PENDING | SETTLED tabs: a tab settled here jumps to
          SETTLED instantly (session list merged with the loaded range). ── */}
      <Section title={pendView === "pending"
        ? `🟡 Pending Bill Dues — Settle Here (${openBillDue.length} open · ₹${Math.round(runBar + runCaptain).toLocaleString("en-IN")} outstanding)`
        : `✅ Settled Bill Dues (${sessionSettled.length + settledBillDue.filter((d) => !sessionSettled.some((x) => x.id === d.id)).length})`}>
        <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
          {([["pending", "🟡 PENDING"], ["settled", "✅ SETTLED"]] as const).map(([k, label]) => (
            <button key={k} onClick={() => setPendView(k)}
              style={{ padding: "8px 18px", borderRadius: 9, border: `2px solid ${C.ink}`, cursor: "pointer", fontSize: 12, fontWeight: 900, letterSpacing: 0.4,
                background: pendView === k ? "#000" : "#fff", color: pendView === k ? "#FF90E8" : C.ink }}>
              {label}
            </button>
          ))}
          {/* 🆕 2026-08-07 — accountant search: name / phone / GST bill number */}
          <input value={bdSearch} onChange={(e) => setBdSearch(e.target.value)}
            placeholder="🔍 Search name / phone / bill number…"
            style={{ flex: 1, minWidth: 220, padding: "9px 14px", borderRadius: 9, background: "#fff", border: `2px solid ${C.ink}`, fontSize: 13, fontWeight: 800, outline: "none", color: "#000", boxSizing: "border-box" }} />
          {bdSearch.trim() && (
            <button onClick={() => setBdSearch("")}
              style={{ padding: "8px 12px", borderRadius: 9, border: `2px solid ${C.ink}`, background: "#fff", color: C.ink, fontSize: 12, fontWeight: 900, cursor: "pointer" }}>
              ✕ CLEAR
            </button>
          )}
        </div>
        {pendView === "pending" ? ((() => {
          const filtered = [...openBillDue].filter(matchesBdSearch);
          return openBillDue.length === 0 ? (
            <Empty>🎉 No pending bill dues — every tab is settled.</Empty>
          ) : filtered.length === 0 ? (
            <Empty>No pending bill matches "{bdSearch.trim()}" — check the SETTLED tab or clear the search.</Empty>
          ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {filtered
              .sort((a, b) => (b.balanceDue ?? 0) - (a.balanceDue ?? 0))
              .map((d) => {
                const bal = Math.round(d.balanceDue ?? d.amountDue ?? 0);
                return (
                  <div key={d.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 10, background: "#fff", border: `2px solid ${C.ink}` }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 900, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: C.ink }}>
                        {d.customerName || "—"} <span style={{ fontWeight: 700, color: C.grey }}>· {byOf(d)}</span>
                      </div>
                      <div style={{ fontSize: 11.5, fontWeight: 700, color: C.grey }}>
                        billed ₹{Math.round(d.totalBill ?? 0).toLocaleString("en-IN")} · paid ₹{Math.round(d.amountPaid ?? 0).toLocaleString("en-IN")} · since {d.operationalNight || "—"}
                      </div>
                      {/* 🆕 2026-08-07 — GST bill numbers (same serials as the GST register) */}
                      <div style={{ fontSize: 11, fontWeight: 800, color: billNosOf(d).length ? "#1D4ED8" : C.grey, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        🧾 {(() => {
                          const nos = billNosOf(d);
                          if (nos.length) return nos.join(", ");
                          const det = d.id ? bfDetails[d.id] : undefined;
                          if (det?.serial) return det.serial; // found just now (stamp may still be syncing)
                          if (det?.reason === "noPrint") return "no bill was printed for this table — GST invoice prints when you settle";
                          if (det?.reason === "ambiguous") return "more than one bill matched — check manually (nothing attached)";
                          if (bfBusy) return "searching for the bill number…";
                          return "no GST bill number yet (older tab)";
                        })()}
                      </div>
                    </div>
                    <div style={{ fontSize: 15, fontWeight: 900, color: "#B3261E", whiteSpace: "nowrap" }}>₹{bal.toLocaleString("en-IN")}</div>
                    <button onClick={() => openBdPay(d)}
                      style={{ padding: "9px 16px", borderRadius: 9, background: canSettleDues ? "#23A094" : "#CFCFC8", border: `2px solid ${C.ink}`, color: canSettleDues ? "#fff" : "#6B6B6B", fontSize: 12, fontWeight: 900, letterSpacing: 0.4, cursor: "pointer", whiteSpace: "nowrap" }}>
                      {canSettleDues ? "💰 SETTLE" : "🔒 SETTLE"}
                    </button>
                  </div>
                );
              })}
            {/* 🆕 2026-08-07 — one-tap backfill for tabs still missing a bill
                number. Writes to money records → same gate as settling. */}
            {canSettleDues && filtered.some((d) => billNosOf(d).length === 0) && (
              <div style={{ textAlign: "center", paddingTop: 6 }}>
                <button onClick={() => { void runBackfill(filtered.filter((d) => billNosOf(d).length === 0)); }} disabled={bfBusy}
                  style={{ padding: "10px 18px", borderRadius: 9, background: bfBusy ? "#9a9a9a" : "#fff", border: `2px solid ${C.ink}`, color: C.ink, fontSize: 12, fontWeight: 900, letterSpacing: 0.4, cursor: bfBusy ? "default" : "pointer" }}>
                  {bfBusy ? "SEARCHING BILLS…" : "🔗 FIND MISSING BILL NUMBERS (older tabs)"}
                </button>
                {bfMsg && <div style={{ fontSize: 11.5, fontWeight: 700, color: C.grey, marginTop: 6 }}>{bfMsg}</div>}
              </div>
            )}
          </div>
          );
        })()) : (() => {
          const seen = new Set(sessionSettled.map((x) => x.id));
          const merged = [
            ...sessionSettled,
            ...stRows.filter((d) => !seen.has(d.id)),
            ...settledBillDue.filter((d) => !seen.has(d.id) && !stRows.some((x) => x.id === d.id)),
          ].filter(matchesBdSearch);
          return (<>
          {/* 🆕 2026-08-07 — date picker + LOAD for the settled list (default: this month) */}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
            <input type="date" value={stStart} onChange={(e) => setStStart(e.target.value)}
              style={{ padding: "8px 10px", borderRadius: 9, border: `2px solid ${C.ink}`, background: "#fff", fontSize: 12.5, fontWeight: 800, color: "#000" }} />
            <span style={{ fontWeight: 900, color: C.ink }}>→</span>
            <input type="date" value={stEnd} onChange={(e) => setStEnd(e.target.value)}
              style={{ padding: "8px 10px", borderRadius: 9, border: `2px solid ${C.ink}`, background: "#fff", fontSize: 12.5, fontWeight: 800, color: "#000" }} />
            {/* by SETTLED date (money collected) vs by BILLED date (tab created) */}
            <div style={{ display: "flex", borderRadius: 9, border: `2px solid ${C.ink}`, overflow: "hidden" }}>
              {(["paid", "billed"] as const).map((m) => (
                <button key={m} onClick={() => setStBy(m)}
                  style={{ padding: "8px 12px", border: "none", background: stBy === m ? C.ink : "#fff", color: stBy === m ? "#fff" : C.ink, fontSize: 11.5, fontWeight: 900, letterSpacing: 0.3, cursor: "pointer" }}>
                  {m === "paid" ? "BY SETTLED DATE" : "BY BILLED DATE"}
                </button>
              ))}
            </div>
            <button onClick={() => { void loadSettled(); }} disabled={stLoading}
              style={{ padding: "9px 18px", borderRadius: 9, background: stLoading ? "#9a9a9a" : C.pink, border: `2px solid ${C.ink}`, color: C.ink, fontSize: 12, fontWeight: 900, letterSpacing: 0.4, cursor: stLoading ? "default" : "pointer" }}>
              {stLoading ? "LOADING…" : "📥 LOAD"}
            </button>
            {stLoadedRange && <span style={{ fontSize: 11.5, fontWeight: 700, color: C.grey }}>showing {stLoadedRange} · {stRows.length} bill(s)</span>}
            {stRows.length > 0 && stBy === "billed" && (
              <button onClick={() => { void runCrossCheck(); }} disabled={xcBusy}
                style={{ padding: "9px 14px", borderRadius: 9, background: xcBusy ? "#9a9a9a" : "#fff", border: `2px solid ${C.ink}`, color: C.ink, fontSize: 11.5, fontWeight: 900, letterSpacing: 0.3, cursor: xcBusy ? "default" : "pointer" }}>
                {xcBusy ? "CHECKING vs GST…" : "🧮 CROSS-CHECK vs GST REPORT"}
              </button>
            )}
            {stRows.length > 0 && stBy === "paid" && (
              <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>switch to BY BILLED DATE to cross-check amounts vs the GST report</span>
            )}
          </div>
          {xcMsg && (
            <div style={{ padding: "10px 12px", borderRadius: 10, background: xcRows && xcRows.length ? "#FDE8E8" : "#EFFAF7", border: `2px solid ${C.ink}`, fontSize: 12, fontWeight: 800, color: "#000", marginBottom: 10 }}>
              {xcMsg}
              {xcRows && xcRows.length > 0 && (
                <div style={{ display: "grid", gap: 4, marginTop: 8 }}>
                  {xcRows.map((r, i) => (
                    <div key={i} style={{ fontSize: 11.5, fontWeight: 700 }}>
                      ❌ {r.name} · 🧾 {r.nos} — tab ₹{r.tab.toLocaleString("en-IN")} vs GST ₹{r.gst.toLocaleString("en-IN")} · {r.note}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {merged.length === 0 ? (
            <Empty>{bdSearch.trim() ? `No settled tab matches "${bdSearch.trim()}".` : stLoadedRange ? `No settled bill dues between ${stLoadedRange}.` : "Pick the dates above and press LOAD SETTLED to see this month's settled bills. Tabs you settle right here appear instantly."}</Empty>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {merged.map((d) => (
                <div key={d.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 10, background: "#EFFAF7", border: `2px solid ${C.ink}` }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 900, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: C.ink }}>
                      {d.customerName || "—"} <span style={{ fontWeight: 700, color: C.grey }}>· {byOf(d)}</span>
                    </div>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: C.grey }}>
                      billed ₹{billedOf(d).toLocaleString("en-IN")} · paid ₹{Math.round(d.amountPaid ?? 0).toLocaleString("en-IN")} · settled {d.clearedAt ? new Date(d.clearedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}
                    </div>
                    <div style={{ fontSize: 11, fontWeight: 800, color: billNosOf(d).length ? "#1D4ED8" : C.grey, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      🧾 {billNosOf(d).length ? billNosOf(d).join(", ") : "no GST bill number (older tab)"}
                    </div>
                    {/* 🆕 2026-08-07 — WHO collected each payment, WHEN, and how */}
                    {(d.payments || []).length > 0 && (
                      <div style={{ display: "grid", gap: 2, marginTop: 4 }}>
                        {(d.payments || []).map((p, i) => (
                          <div key={i} style={{ fontSize: 11, fontWeight: 700, color: "#374151" }}>
                            💰 ₹{Math.round(p.amount).toLocaleString("en-IN")} {p.method === "promoter" ? `PROMOTER PAY${p.promoterName ? ` (${p.promoterName})` : ""}` : String(p.method || "").toUpperCase()}
                            {p.by ? <> · by <b>{p.by}</b></> : null}
                            {p.at ? <> · {new Date(p.at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</> : null}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {d.status === "cleared" || sessionSettled.some((x) => x.id === d.id) ? (
                    <div style={{ fontSize: 13, fontWeight: 900, color: "#1D7A46", whiteSpace: "nowrap" }}>✅ SETTLED</div>
                  ) : (d.payments || []).length > 0 ? (
                    // money received but balance remains — the partial shows the
                    // night it was COLLECTED (₹1 test payments land here too)
                    <div style={{ fontSize: 13, fontWeight: 900, color: "#B26A00", whiteSpace: "nowrap" }}>🟡 PART PAID · ₹{Math.round(balOf(d)).toLocaleString("en-IN")} left</div>
                  ) : (
                    <div style={{ fontSize: 13, fontWeight: 900, color: "#B3261E", whiteSpace: "nowrap" }}>🔴 PENDING ₹{Math.round(balOf(d)).toLocaleString("en-IN")}</div>
                  )}
                </div>
              ))}
              <div style={{ fontSize: 11.5, fontWeight: 700, color: C.grey, textAlign: "center", paddingTop: 4 }}>
                Change the dates above + LOAD SETTLED for another period — full lifetime detail in "Settled NC Bill Due" below.
              </div>
            </div>
          )}
          </>);
        })()}
      </Section>

      {/* ── 🍸 BAR bill due — tonight + running ── */}
      <Section title="🍸 NC BAR Bill Due — Tonight + Running">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 12, marginBottom: 12 }}>
          <DashTile label="🌙 Tonight Billed" value={inr(tonightSum(tonightBar))} accent={C.accent} sub={`${tonightBar.length} tab(s) with rounds tonight`} />
          <DashTile label="📒 Running Billed (open tabs)" value={inr(runBarBilled)} accent={C.accent} sub={`${openBillDue.filter((d) => !d.staffEmployeeId).length} open tab(s) · all nights · live`} />
          <DashTile label="🔴 Outstanding (unpaid)" value={inr(runBar)} sub="balance still owed · live" />
        </div>
        {barProofRows.length === 0 ? (
          <Empty>No bar NC bill-due tabs.</Empty>
        ) : (
          billDueSideTable(barProofRows, `HOD-NC-BAR-BILL-DUE-${tonight}.csv`)
        )}
      </Section>

      {/* ── 👨‍✈️ CAPTAIN bill due — tonight + running ── */}
      <Section title="👨‍✈️ NC CAPTAIN Bill Due — Tonight + Running">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 12, marginBottom: 12 }}>
          <DashTile label="🌙 Tonight Billed" value={inr(tonightSum(tonightCaptain))} accent={C.accent} sub={`${tonightCaptain.length} tab(s) with rounds tonight`} />
          <DashTile label="📒 Running Billed (open tabs)" value={inr(runCaptainBilled)} accent={C.accent} sub={`${openBillDue.filter((d) => !!d.staffEmployeeId).length} open tab(s) · all nights · live`} />
          <DashTile label="🔴 Outstanding (unpaid)" value={inr(runCaptain)} sub="balance still owed · live" />
        </div>
        {captainProofRows.length === 0 ? (
          <Empty>No captain NC bill-due tabs.</Empty>
        ) : (
          billDueSideTable(captainProofRows, `HOD-NC-CAPTAIN-BILL-DUE-${tonight}.csv`)
        )}
      </Section>

      {/* ── 🌙 TONIGHT — bill due punched tonight, bar vs captain ── */}
      <Section title={`🌙 Tonight's NC Bill Due (${tonight}) — Detail`}>
        {tonightBillDue.length === 0 ? (
          <Empty>No NC bill-due rounds punched tonight.</Empty>
        ) : (
          <div>
            <div style={{ fontSize: 13, fontWeight: 900, margin: "4px 0 8px" }}>
              🍸 BAR — {inr(tonightSum(tonightBar))} billed tonight
            </div>
            {tonightBar.length === 0 ? <Empty>No bar NC bill-due tonight.</Empty> : tonightTable(tonightBar, `HOD-NC-BAR-TONIGHT-${tonight}.csv`)}
            <div style={{ fontSize: 13, fontWeight: 900, margin: "16px 0 8px" }}>
              👨‍✈️ CAPTAIN — {inr(tonightSum(tonightCaptain))} billed tonight
            </div>
            {tonightCaptain.length === 0 ? <Empty>No captain NC bill-due tonight.</Empty> : tonightTable(tonightCaptain, `HOD-NC-CAPTAIN-TONIGHT-${tonight}.csv`)}
            <div style={{ marginTop: 14, padding: "10px 14px", borderRadius: 10, background: C.card, border: `2px solid ${C.ink}`, fontSize: 14, fontWeight: 900 }}>
              Σ TONIGHT COMBINED: {inr(tonightSum(tonightBillDue))}
            </div>
          </div>
        )}
      </Section>

      {/* ── Σ COMBINED OUTSTANDING — the one number that matters (live) ── */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 12, marginBottom: 16 }}>
        <DashTile label="Σ Combined Outstanding" value={inr(billOutstanding)} accent={C.accent} sub="bar + captain · balance owed (live)" />
      </div>

      {/* ── SETTLED NC BILL DUE (range fetch) — how long each tab took to clear ── */}
      <Section title="✅ Settled NC Bill Due — Tab Lifetime (in range)">
        {!loaded ? (
          <Empty>
            <button onClick={onLoad} disabled={loading}
              style={{ padding: "10px 22px", borderRadius: 8, background: loading ? C.grey : C.pink, border: `2px solid ${C.ink}`, color: C.ink, fontSize: 14, fontWeight: 900, letterSpacing: 0.6, cursor: loading ? "default" : "pointer", boxShadow: SHADOW_SM }}>
              {loading ? "LOADING…" : "LOAD RANGE"}
            </button>
            <div style={{ marginTop: 8 }}>Pick a date range under VENUE SALES, then LOAD to see settled bill-due tabs and how long each ran.</div>
          </Empty>
        ) : fetching ? (
          <Empty>Loading settled tabs…</Empty>
        ) : settledBillDue.length === 0 ? (
          <Empty>No settled NC bill-due tabs in {loadedRange || "this range"}.</Empty>
        ) : (
          <LimitedTable
            filename={`HOD-SETTLED-NC-BILL-DUE-${tonight}.csv`}
            head={["Person", "By", "Role", "Billed", "Opened", "Settled", "Lifetime"]}
            rows={settledBillDue.map((d) => [
              d.customerName || "—",
              byOf(d),
              d.role || "—",
              inr(billedOf(d)),
              createdMs(d) ? new Date(createdMs(d)).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—",
              clearedMs(d) ? new Date(clearedMs(d)).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—",
              createdMs(d) && clearedMs(d) ? fmtDur(clearedMs(d) - createdMs(d)) : "—",
            ])}
            highlightCol={6}
          />
        )}
      </Section>
      </>)}
      </div>

      {/* ── 🆕 2026-08-06 — ACCESS DENIED popup (no settle permission) ── */}
      {bdDenied && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onClick={() => setBdDenied(false)}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 380, background: "#F4F4F0", border: "3px solid #000", borderRadius: 16, padding: 22, boxShadow: "6px 6px 0 #000", textAlign: "center", color: "#000" }}>
            <div style={{ fontSize: 40, marginBottom: 6 }}>🔒</div>
            <div style={{ fontSize: 17, fontWeight: 900, color: "#B3261E", letterSpacing: 0.5, marginBottom: 8 }}>ACCESS DENIED</div>
            <div style={{ fontSize: 13.5, fontWeight: 700, lineHeight: 1.5, marginBottom: 16 }}>
              You don't have permission to settle bill dues.<br />
              Ask the owner to switch on <b>"Settle bill dues"</b> for you in Boss Mode → Staff.
            </div>
            <button onClick={() => setBdDenied(false)}
              style={{ width: "100%", padding: "12px 0", borderRadius: 10, background: "#000", border: "2px solid #000", color: "#FF90E8", fontSize: 14, fontWeight: 900, letterSpacing: 0.5, cursor: "pointer" }}>
              OK
            </button>
          </div>
        </div>,
        document.body,
      )}

      {/* ── 🆕 2026-08-06 — SETTLE modal for a pending bill due ── */}
      {bdPayTarget && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onClick={() => { if (!bdPayBusy) setBdPayTarget(null); }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 420, background: "#F4F4F0", border: "3px solid #000", borderRadius: 16, padding: 20, boxShadow: "6px 6px 0 #000", color: "#000" }}>
            {(() => {
              const pt = personTabsOf(bdPayTarget);
              const personTotal = pt.reduce((s, d) => s + balOf(d), 0);
              const who = bdPayTarget.customerName || "—";
              return (
                <>
                  <div style={{ fontSize: 17, fontWeight: 900, marginBottom: 2, color: "#000" }}>💰 Settle Bill Due</div>
                  <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 8, color: "#000" }}>
                    {who} <span style={{ color: C.grey, fontWeight: 700 }}>· {byOf(bdPayTarget)} · this bill ₹{balOf(bdPayTarget).toLocaleString("en-IN")} · since {bdPayTarget.operationalNight || "—"}</span>
                  </div>
                  {/* 🆕 2026-08-07 — the person's TOTAL, bold on top, + scope choice */}
                  <div style={{ padding: "10px 12px", borderRadius: 10, background: "#FFF3C4", border: "2px solid #000", fontSize: 14, fontWeight: 900, marginBottom: 10, color: "#000" }}>
                    TOTAL OUTSTANDING for {who} = ₹{personTotal.toLocaleString("en-IN")}{pt.length > 1 ? ` (across ${pt.length} bills)` : ""}
                  </div>
                  {pt.length > 1 && !bdPayDone && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 12 }}>
                      {([[true, `📄 THIS BILL ONLY (₹${balOf(bdPayTarget).toLocaleString("en-IN")})`], [false, `🧾 ALL ${pt.length} BILLS (₹${personTotal.toLocaleString("en-IN")})`]] as [boolean, string][]).map(([v, label]) => (
                        <button key={String(v)} onClick={() => {
                          setBdThisOnly(v); setBdPayErr("");
                          setBdPayAmt(String(v ? balOf(bdPayTarget) : personTotal));
                        }}
                          style={{ padding: "10px 6px", borderRadius: 10, border: "2px solid #000", cursor: "pointer", fontSize: 11.5, fontWeight: 900, lineHeight: 1.3,
                            background: bdThisOnly === v ? "#000" : "#fff", color: bdThisOnly === v ? "#FF90E8" : "#000" }}>
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  {pt.length > 1 && !bdThisOnly && !bdPayDone && (
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: C.grey, marginBottom: 10 }}>
                      The amount you type is knocked off {who}'s bills OLDEST FIRST — any leftover balance stays pending.
                    </div>
                  )}
                </>
              );
            })()}
            {bdPayDone ? (
              <>
                <div style={{ padding: "12px 14px", borderRadius: 10, background: "#D9F2EE", border: "2px solid #000", fontSize: 14, fontWeight: 800, marginBottom: bdPayReceipt.length ? 10 : 14, color: "#000" }}>{bdPayDone}</div>
                {/* 🆕 allocation receipt — exactly which bill each rupee landed on */}
                {bdPayReceipt.length > 0 && (
                  <div style={{ padding: "10px 14px", borderRadius: 10, background: "#fff", border: "2px solid #000", marginBottom: 14 }}>
                    <div style={{ fontSize: 11, fontWeight: 900, color: "#6B6B6B", letterSpacing: 0.4, marginBottom: 6 }}>WHERE THE MONEY WENT</div>
                    <div style={{ display: "grid", gap: 4 }}>
                      {bdPayReceipt.map((line, i) => (
                        <div key={i} style={{ fontSize: 12.5, fontWeight: 800, color: "#000" }}>{line}</div>
                      ))}
                    </div>
                  </div>
                )}
                <button onClick={() => setBdPayTarget(null)}
                  style={{ width: "100%", padding: "12px 0", borderRadius: 10, background: "#000", border: "2px solid #000", color: "#FF90E8", fontSize: 14, fontWeight: 900, letterSpacing: 0.5, cursor: "pointer" }}>
                  DONE
                </button>
              </>
            ) : (
              <>
                <div style={{ fontSize: 11.5, fontWeight: 800, color: C.grey, marginBottom: 4 }}>AMOUNT BEING SETTLED (₹) — partial is fine, balance carries</div>
                <input type="number" value={bdPayAmt} onWheel={(e) => e.currentTarget.blur()}
                  onChange={(e) => { setBdPayAmt(e.target.value); setBdPayErr(""); }}
                  style={{ width: "100%", padding: "10px 14px", borderRadius: 10, background: "#fff", border: "2px solid #000", fontSize: 17, fontWeight: 900, outline: "none", boxSizing: "border-box", marginBottom: 12, color: "#000" }} />
                <div style={{ fontSize: 11.5, fontWeight: 800, color: C.grey, marginBottom: 4 }}>HOW WAS IT PAID?</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 12 }}>
                  {([["cash", "💵 CASH"], ["upi", "📱 UPI"], ["card", "💳 CARD"], ["salary", "🧑‍🍳 SALARY"], ["promoter", "🤝 PROMOTER PAY"]] as [NcPaymentMethod, string][]).map(([m, label]) => (
                    <button key={m} onClick={() => { setBdPayMethod(m); setBdPayErr(""); }}
                      style={{ padding: "11px 0", borderRadius: 10, border: "2px solid #000", cursor: "pointer", fontSize: 13, fontWeight: 900,
                        background: bdPayMethod === m ? "#000" : "#fff", color: bdPayMethod === m ? "#FF90E8" : "#000" }}>
                      {label}
                    </button>
                  ))}
                </div>
                {bdPayMethod === "salary" && (
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: C.grey, marginBottom: 10 }}>
                    SALARY = recovered from the staff member's salary — records the payment now, tagged SALARY in reports.
                  </div>
                )}
                {bdPayMethod === "promoter" && (
                  <>
                    <div style={{ fontSize: 11.5, fontWeight: 800, color: C.grey, marginBottom: 4 }}>PROMOTER NAME (who is paying)</div>
                    <input value={bdPromoter} maxLength={80}
                      onChange={(e) => { setBdPromoter(e.target.value); setBdPayErr(""); }}
                      placeholder="Promoter's name"
                      style={{ width: "100%", padding: "10px 14px", borderRadius: 10, background: "#fff", border: "2px solid #000", fontSize: 15, fontWeight: 800, outline: "none", boxSizing: "border-box", marginBottom: 10, color: "#000" }} />
                  </>
                )}
                <div style={{ fontSize: 11.5, fontWeight: 800, color: C.grey, marginBottom: 4 }}>MANAGER PIN</div>
                <input type="password" inputMode="numeric" value={bdPayPin}
                  onChange={(e) => { setBdPayPin(e.target.value); setBdPayErr(""); }}
                  style={{ width: "100%", padding: "10px 14px", borderRadius: 10, background: "#fff", border: "2px solid #000", fontSize: 17, fontWeight: 900, outline: "none", boxSizing: "border-box", marginBottom: 12, color: "#000" }} />
                {bdPayErr && <div style={{ fontSize: 12.5, fontWeight: 800, color: "#B3261E", marginBottom: 10 }}>⚠ {bdPayErr}</div>}
                <div style={{ display: "flex", gap: 8 }}>
                  <button onClick={() => setBdPayTarget(null)} disabled={bdPayBusy}
                    style={{ flex: 1, padding: "12px 0", borderRadius: 10, background: "#fff", border: "2px solid #000", fontSize: 13, fontWeight: 900, cursor: "pointer", color: "#000" }}>
                    CANCEL
                  </button>
                  <button onClick={() => { void submitBdPay(); }} disabled={bdPayBusy}
                    style={{ flex: 2, padding: "12px 0", borderRadius: 10, background: bdPayBusy ? "#9a9a9a" : "#23A094", border: "2px solid #000", color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.4, cursor: bdPayBusy ? "default" : "pointer" }}>
                    {bdPayBusy ? "RECORDING…" : "✅ CONFIRM SETTLEMENT"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>,
        document.body,
      )}

    </div>
  );
}

function DashTile({ label, value, accent, sub }: { label: string; value: string; accent?: string; sub?: string }) {
  return (
    <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, boxShadow: SHADOW_SM, minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", color: C.grey }}>{label}</div>
      <div style={{ fontSize: 26, fontWeight: 900, fontFamily: NUM_FONT, color: accent || C.ink, marginTop: 6, lineHeight: 1.1, wordBreak: "break-word" }}>{value}</div>
      {sub ? <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 3 }}>{sub}</div> : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, marginBottom: 16, overflowX: "auto" }}>
      <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 10 }}>{title}</div>
      {children}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div style={{ color: C.grey, fontWeight: 700, fontSize: 13, padding: 14, textAlign: "center" }}>{children}</div>;
}

// 🆕 2026-07-07 (Khushi) — shared CSV downloader for per-table exports.
function downloadCsvFile(filename: string, head: string[], rows: string[][]) {
  const esc = (v: string) => {
    const s = String(v ?? "").replace(/₹/g, "Rs ");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [head.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))];
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// 🆕 2026-07-07 (Khushi) — table capped at 10 rows with a SHOW ALL expander +
// a per-table CSV download, so every NC category shows its own row-wise proof
// without flooding the page.
function LimitedTable({ head, rows, highlightCol, filename }: { head: string[]; rows: string[][]; highlightCol?: number; filename: string }) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? rows : rows.slice(0, 10);
  return (
    <div>
      <NcTable head={head} rows={shown} highlightCol={highlightCol} />
      <div style={{ display: "flex", gap: 10, marginTop: 10, flexWrap: "wrap" }}>
        {rows.length > 10 && (
          <button onClick={() => setShowAll((v) => !v)}
            style={{ padding: "9px 16px", borderRadius: 8, background: C.card, border: `2px solid ${C.ink}`, color: C.ink, fontSize: 12, fontWeight: 900, letterSpacing: 0.5, cursor: "pointer", boxShadow: SHADOW_SM }}>
            {showAll ? "▲ SHOW ONLY 10" : `▼ SHOW ALL ${rows.length} ROWS`}
          </button>
        )}
        <button onClick={() => downloadCsvFile(filename, head, rows)}
          style={{ padding: "9px 16px", borderRadius: 8, background: "#23A094", border: `2px solid ${C.ink}`, color: "#fff", fontSize: 12, fontWeight: 900, letterSpacing: 0.5, cursor: "pointer", boxShadow: SHADOW_SM }}>
          ⬇️ DOWNLOAD THIS TABLE
        </button>
      </div>
    </div>
  );
}

function NcTable({ head, rows, highlightCol }: { head: string[]; rows: string[][]; highlightCol?: number }) {
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
      <thead><tr style={{ background: C.bg }}>
        {head.map((h, i) => (
          <th key={h} style={{ padding: "8px 10px", fontWeight: 900, fontSize: 11, letterSpacing: 0.4, textTransform: "uppercase", textAlign: i === 0 ? "left" : "right", whiteSpace: "nowrap" }}>{h}</th>
        ))}
      </tr></thead>
      <tbody>
        {rows.map((r, ri) => (
          <tr key={ri} style={{ borderTop: "1px solid #E5E5E5" }}>
            {r.map((c, ci) => (
              <td key={ci} style={{
                padding: "8px 10px", textAlign: ci === 0 ? "left" : "right",
                fontWeight: ci === 0 ? 800 : (ci === highlightCol ? 900 : 700),
                fontFamily: ci === 0 ? "inherit" : NUM_FONT,
                color: ci === highlightCol ? "#B45309" : C.ink,
                whiteSpace: "nowrap",
              }}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  📊 SALES REPORT — Boss → Sales → SALES REPORT sub-tab (2026-08-04, owner)
//  Digitory-style summary sheet (SALES / TAXES / DISCOUNT / PAYMENT /
//  SERVICE / DEPARTMENT). EVERY rupee comes from the SAME GST engine as the
//  Audit GST report (fetchGstRange: same deduped invoices, same NC handling,
//  same prePayment exclusion) — so Net / Tax / Total / payment split match
//  the audit CSV to the rupee, always. Only Guest Count (and the Average Per
//  Cover derived from it) reads the settled-table records, because printed
//  bills don't carry a party size; it is display-only context.
// ─────────────────────────────────────────────────────────────────────────
function SalesReportTab({ today, menuInfo, foodNames }: {
  today: string;
  menuInfo: Map<string, { group: string; isAlcohol: boolean }>;
  foodNames: Set<string>;
}) {
  const [preset, setPreset] = useState<Preset>("today");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [loadedRange, setLoadedRange] = useState("");
  type Dept = { qty: number; base: number; net: number };
  const [rep, setRep] = useState<null | {
    sum: GstSummary; orders: number; guests: number | null;
    dept: Record<string, Dept>;
  }>(null);
  const seqRef = useRef(0);

  const applyPreset = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") { const r = rangeForPreset(p, today); setStart(r.start); setEnd(r.end); }
  };

  // ⚡ 2026-08-08 (owner: "instant") — device cache for the WHOLE report,
  // keyed by exact date range. Once a range's LAST night has fully settled
  // (noon close + 24h grace, same rule as the GST night cache) its numbers
  // can never change again, so a saved copy is final: render it with ZERO
  // network and skip the fetch entirely. Schema-guarded by GST_NIGHT_SCHEMA
  // (the engine whose math produced it). Accelerator only — any parse/quota
  // error falls through to the normal live load.
  const REP_LS_KEY = (s: string, e: string) => `hod.salesRep.${s}_${e}`;
  const rangeSettled = (e: string) => Date.now() >= nightSettledAtMs(e);
  const readRepCache = (s: string, e: string): null | { sum: GstSummary; orders: number; guests: number | null; dept: Record<string, Dept> } => {
    try {
      if (!rangeSettled(e)) return null;
      const raw = localStorage.getItem(REP_LS_KEY(s, e));
      if (!raw) return null;
      const d = JSON.parse(raw) as { _schema?: number; rep?: { sum: GstSummary; orders: number; guests: number | null; dept: Record<string, Dept> } };
      if (Number(d._schema) !== GST_NIGHT_SCHEMA || !d.rep) return null;
      return d.rep;
    } catch { return null; }
  };
  const writeRepCache = (s: string, e: string, rep: { sum: GstSummary; orders: number; guests: number | null; dept: Record<string, Dept> }) => {
    try {
      if (!rangeSettled(e)) return; // still-moving range — never freeze it
      localStorage.setItem(REP_LS_KEY(s, e), JSON.stringify({ _schema: GST_NIGHT_SCHEMA, _at: new Date().toISOString(), rep }));
    } catch { /* quota / private mode — ignore */ }
  };

  const load = async () => {
    if (loading) return;
    let s = start, e = end;
    if (s > e) { const tmp = s; s = e; e = tmp; setStart(s); setEnd(e); }
    const seq = ++seqRef.current;
    setLoading(true); setErr("");
    try {
      // ⚡ settled range already saved on this tablet → paint it INSTANTLY,
      // then keep going: the live fetch below re-verifies and replaces it
      // (a correction made on another tablet, or a menu re-classification,
      // must never stay hidden behind a frozen local copy).
      const cachedRep = readRepCache(s, e);
      if (cachedRep) {
        setRep(cachedRep);
        setLoadedRange(s === e ? s : `${s} → ${e}`);
      }
      // guests fetch runs in PARALLEL and FAILS OPEN (guest count is context,
      // never money) — the GST fetch failing fails the whole load (fail-closed).
      // It no longer BLOCKS the report either: money renders as soon as the
      // GST engine answers; the guest count fills in when it arrives.
      const guestsP: Promise<number | null> = (async () => {
        try {
          const raw = await fetchVenueRange(s, e);
          const tickets = buildSalesTickets(raw);
          return tickets.reduce((a, tk) => a + (Number(tk.guests) || 0), 0);
        } catch { return null; }
      })();
      // Historical ranges first paint from compact per-night summaries in one
      // bounded query. The detailed department rows continue verifying from
      // the accountant-tested invoice engine in the background.
      if (rangeSettled(e)) {
        const compact = await fetchGstRangeCached(s, e, (it) =>
          it.t ? it.t === "food" : foodNames.has((it.n || "").toLowerCase().replace(/\s+/g, " ").trim()), {
          classifyDepartment: (it) => {
            const name = it.n || "";
            const norm = name.toLowerCase().replace(/\s+/g, " ").trim();
            const menu = menuInfo.get(norm);
            if (it.t === "food" || (it.t == null && (menu?.group === "food" || foodNames.has(norm)))) return "FOOD";
            if (isHodItemTobacco({ n: name })) return "SMOKE";
            if (it.alc === false || (it.alc == null && menu && !menu.isAlcohol)) return "NAB";
            return "LIQUOR";
          },
        });
        if (seq !== seqRef.current) return;
        setRep({ sum: compact.sum, orders: compact.invoiceCount, guests: null, dept: compact.dept });
        setLoadedRange(s === e ? s : `${s} → ${e}`);
      }
      const g = await fetchGstRange(s, e);
      if (seq !== seqRef.current) return;
      // DEPARTMENT SUMMARY — same per-line classification + proportional
      // discount distribution as the item-wise CSV (GST-truth pipeline).
      const normName = (n: string) => n.toLowerCase().replace(/\s+/g, " ").trim();
      const dept: Record<string, Dept> = {};
      const bump = (k: string, qty: number, base: number, net: number) => {
        const cur = dept[k] || { qty: 0, base: 0, net: 0 };
        cur.qty += qty; cur.base += base; cur.net += net; dept[k] = cur;
      };
      for (const b of g.invoices) {
        const lines = (b.items || []).map((it) => {
          const name = String(it.n || "—");
          const norm = normName(name);
          const menu = menuInfo.get(norm);
          let cls: string;
          const isFood = it.t === "food" || (it.t == null && (menu?.group === "food" || foodNames.has(norm)));
          if (isFood) cls = "FOOD";
          else if (isHodItemTobacco({ n: name })) cls = "SMOKE";
          else if (it.alc === false || (it.alc == null && menu && !menu.isAlcohol)) cls = "NAB";
          else cls = "LIQUOR";
          return { cls, qty: Number(it.qty) || 0, line: (Number(it.p) || 0) * (Number(it.qty) || 0) };
        }).filter((l) => l.line !== 0 || l.qty !== 0);
        const S0 = lines.reduce((a, l) => a + l.line, 0);
        const residual = (b.subtotal || 0) - S0;
        if (Math.abs(residual) > 0.005) lines.push({ cls: "Others", qty: 0, line: residual });
        const S = lines.reduce((a, l) => a + l.line, 0);
        if (lines.length === 0 || S === 0) continue;
        for (const l of lines) {
          const disc = (b.discount || 0) * (l.line / S);
          bump(l.cls, l.qty, l.line, l.line - disc);
        }
      }
      // money renders NOW; the guest count fills in when its fetch lands
      setRep({ sum: g.sum, orders: g.invoices.length, guests: null, dept });
      setLoadedRange(s === e ? s : `${s} → ${e}`);
      void guestsP.then((guests) => {
        if (seq !== seqRef.current) return;
        const full = { sum: g.sum, orders: g.invoices.length, guests, dept };
        setRep(full);
        writeRepCache(s, e, full); // save only the complete report (with guests)
      });
    } catch {
      if (seq === seqRef.current) setErr("Could not finish verifying the sales report. The last displayed summary is still visible; tap LOAD to retry.");
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  };
  // auto-load today on first open (same convenience as VENUE SALES)
  const autoRef = useRef(false);
  useEffect(() => { if (!autoRef.current) { autoRef.current = true; void load(); } // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const m2 = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const PBtn = ({ id, label }: { id: Preset; label: string }) => (
    <button onClick={() => applyPreset(id)}
      style={{ padding: "8px 14px", borderRadius: 8, background: preset === id ? C.ink : C.card, color: preset === id ? "#fff" : C.ink, border: `2px solid ${C.ink}`, fontSize: 13, fontWeight: 800, letterSpacing: 0.3, cursor: "pointer", whiteSpace: "nowrap" }}>
      {label}
    </button>
  );
  const Sec = ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, boxShadow: SHADOW_SM, overflow: "hidden" }}>
      <div style={{ padding: "10px 14px", background: C.bg, borderBottom: `2px solid ${C.ink}`, fontSize: 12, fontWeight: 900, letterSpacing: 0.8, textTransform: "uppercase" }}>{title}</div>
      <div>{children}</div>
    </div>
  );
  const Row = ({ label, value, bold }: { label: string; value: string; bold?: boolean }) => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "9px 14px", borderTop: `1px solid #E5E5E0`, fontSize: 13.5, fontWeight: bold ? 900 : 700 }}>
      <span>{label}</span>
      <span style={{ fontFamily: NUM_FONT }}>{value}</span>
    </div>
  );

  const s = rep?.sum;
  const net = s ? s.subtotal - s.discount : 0;
  const tax = s ? s.cgst + s.sgst : 0;
  const payRows = s ? BILL_MODE_COLS.map((m) => ({ name: m as string, value: s.byMode[m] || 0 })).filter((r) => Math.abs(r.value) >= 0.5) : [];
  const payAllocated = s ? BILL_MODE_COLS.reduce((a, m) => a + (s.byMode[m] || 0), 0) : 0;
  const payOther = s ? s.total - payAllocated : 0;
  const DEPT_ORDER = ["FOOD", "LIQUOR", "NAB", "SMOKE", "Others"];
  const deptRows = rep ? DEPT_ORDER.filter((k) => rep.dept[k]).map((k) => ({ label: k, ...rep.dept[k] })) : [];
  const deptSum = deptRows.reduce((a, r) => ({ qty: a.qty + r.qty, base: a.base + r.base, net: a.net + r.net }), { qty: 0, base: 0, net: 0 });

  return (
    <>
      <div style={{ fontSize: 22, fontWeight: 900, letterSpacing: -0.4, marginBottom: 4 }}>📊 Sales Report</div>
      <div style={{ fontSize: 12, fontWeight: 700, color: C.grey, marginBottom: 16 }}>
        Same engine as the Audit GST report — every number here matches that report to the rupee.
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 16 }}>
        <PBtn id="today" label="TODAY" /><PBtn id="yesterday" label="YESTERDAY" /><PBtn id="week" label="LAST 7 DAYS" /><PBtn id="month" label="THIS MONTH" /><PBtn id="lastmonth" label="LAST MONTH" /><PBtn id="custom" label="CUSTOM" />
        <input type="date" value={start} onChange={(ev) => { setPreset("custom"); setStart(ev.target.value); }}
          style={{ padding: "8px 10px", borderRadius: 8, border: `2px solid ${C.ink}`, fontSize: 13, fontWeight: 700, background: C.card }} />
        <span style={{ fontWeight: 800 }}>→</span>
        <input type="date" value={end} onChange={(ev) => { setPreset("custom"); setEnd(ev.target.value); }}
          style={{ padding: "8px 10px", borderRadius: 8, border: `2px solid ${C.ink}`, fontSize: 13, fontWeight: 700, background: C.card }} />
        <button onClick={() => void load()} disabled={loading}
          style={{ padding: "10px 22px", borderRadius: 8, background: loading ? C.grey : C.accent, border: `2px solid ${C.ink}`, color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.6, cursor: loading ? "wait" : "pointer", boxShadow: SHADOW_SM }}>
          {loading ? "LOADING…" : "LOAD"}
        </button>
        {loadedRange ? <span style={{ fontSize: 12, fontWeight: 800, color: C.grey }}>Date: {loadedRange}</span> : null}
      </div>
      {err ? <div style={{ padding: 14, borderRadius: 10, border: `2px solid ${C.ink}`, background: "#FFD6D6", fontWeight: 800, marginBottom: 16 }}>{err}</div> : null}
      {!rep && !err ? <div style={{ color: C.grey, fontWeight: 700, padding: 30, textAlign: "center" }}>{loading ? "Loading…" : "Pick a range and tap LOAD."}</div> : null}
      {rep && s ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 16, alignItems: "start" }}>
          <div style={{ display: "grid", gap: 16 }}>
            <Sec title="Sales">
              <Row label="Order Count" value={String(rep.orders)} />
              <Row label="Guest Count" value={rep.guests == null ? "—" : String(rep.guests)} />
              <Row label="Base Price" value={m2(s.subtotal)} />
              <Row label="Discount" value={m2(s.discount)} />
              <Row label="Net Sales" value={m2(net)} />
              <Row label="Service Charge" value={m2(s.sc)} />
              <Row label="Tax" value={m2(tax)} />
              <Row label="Round Off" value={m2(s.roundOff)} />
              <Row label="Total" value={m2(s.total)} bold />
              <Row label="Tips" value={m2(0)} />
              <Row label="Average Per Cover" value={rep.guests ? m2(s.total / rep.guests) : "—"} />
            </Sec>
            <Sec title="Taxes">
              <Row label="CGST - F&B" value={m2(s.cgst)} />
              <Row label="SGST - F&B" value={m2(s.sgst)} />
              <Row label="Total" value={m2(tax)} bold />
            </Sec>
            <Sec title="Discount Summary">
              <Row label="Check Discount" value={m2(0)} />
              <Row label="Item Discount" value={m2(0)} />
              <Row label="Open Discount" value={m2(s.discount)} />
              <Row label="Total" value={m2(s.discount)} bold />
            </Sec>
          </div>
          <div style={{ display: "grid", gap: 16 }}>
            <Sec title="Payment Summary">
              {payRows.map((r) => <Row key={r.name} label={r.name} value={m2(r.value)} />)}
              {Math.abs(payOther) >= 0.5 ? <Row label="Other / unallocated" value={m2(payOther)} /> : null}
              <Row label="Total" value={m2(s.total)} bold />
            </Sec>
            <Sec title="Service Summary">
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "9px 14px", borderTop: `1px solid #E5E5E0`, fontSize: 13.5, fontWeight: 700 }}>
                <span>Table</span>
                <span style={{ fontFamily: NUM_FONT }}>{rep.orders}</span>
                <span style={{ fontFamily: NUM_FONT }}>{m2(s.total)}</span>
              </div>
              <Row label="Total" value={m2(s.total)} bold />
            </Sec>
            <Sec title="Department Summary">
              <div style={{ display: "grid", gridTemplateColumns: "1.4fr 0.8fr 1fr 1fr", gap: 6, padding: "9px 14px", borderTop: `1px solid #E5E5E0`, fontSize: 11.5, fontWeight: 900, color: C.grey, textTransform: "uppercase", letterSpacing: 0.4 }}>
                <span>Label</span><span style={{ textAlign: "right" }}>Quantity</span><span style={{ textAlign: "right" }}>Base Price</span><span style={{ textAlign: "right" }}>Net Sales</span>
              </div>
              {deptRows.map((r) => (
                <div key={r.label} style={{ display: "grid", gridTemplateColumns: "1.4fr 0.8fr 1fr 1fr", gap: 6, padding: "9px 14px", borderTop: `1px solid #E5E5E0`, fontSize: 13, fontWeight: 700 }}>
                  <span>{r.label}</span>
                  <span style={{ textAlign: "right", fontFamily: NUM_FONT }}>{r.qty}</span>
                  <span style={{ textAlign: "right", fontFamily: NUM_FONT }}>{m2(r.base)}</span>
                  <span style={{ textAlign: "right", fontFamily: NUM_FONT }}>{m2(r.net)}</span>
                </div>
              ))}
              <div style={{ display: "grid", gridTemplateColumns: "1.4fr 0.8fr 1fr 1fr", gap: 6, padding: "9px 14px", borderTop: `1px solid #E5E5E0`, fontSize: 13, fontWeight: 900 }}>
                <span>Total</span>
                <span style={{ textAlign: "right", fontFamily: NUM_FONT }}>{deptSum.qty}</span>
                <span style={{ textAlign: "right", fontFamily: NUM_FONT }}>{m2(deptSum.base)}</span>
                <span style={{ textAlign: "right", fontFamily: NUM_FONT }}>{m2(deptSum.net)}</span>
              </div>
            </Sec>
          </div>
        </div>
      ) : null}
    </>
  );
}
