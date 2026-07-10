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
import { createPortal } from "react-dom";
import {
  PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import { getOperationalNightStr, zeroTenderMix, addCoverTender, tenderMixTotal, TENDER_BUCKETS, TENDER_LABELS } from "@/lib/utils-pos";
import { useEffectiveMenu } from "@/lib/use-effective-menu";
import {
  getVenueSalesCached, fetchVenueRange, buildSalesTickets,
  buildRunningTickets, buildAccountSummary,
  type VenueSalesResult, type VenueSales, type PaymentMix,
} from "@/lib/venue-sales";
import { resetTonightData, sha256, isHodItemTobacco, getBillKotPrintsByRange, type ResetTonightReport } from "@/lib/firestore-hod";
import { checkManagerPin } from "@/lib/manager-pin";
import {
  subscribeOpenNc, fetchNcForRange, fetchNcBillDueRoundsForNight, type BillDueDoc,
} from "@/lib/bill-due";
// 🆕 2026-06-30 (Khushi) — the per-mode "Live Reports" buttons were removed from
// Door / Bar / Captain. Those reports now live here as sub-tabs under Sales. Each
// report self-subscribes ONLY while its sub-tab is mounted (cost-safe).
import LiveReports from "./LiveReports";
import { LiveReportsModal } from "./DoorMode";
import { BarReportsModal } from "./BarMode";

// ── Gumroad theme tokens (match LiveReports / AdminPage) ──
const C = { ink: "#000", grey: "#6B6B6B", bg: "#F4F4F0", card: "#fff", accent: "#23A094", pink: "#FF90E8" };
const NUM_FONT = "'Space Grotesk', sans-serif";
const SHADOW_SM = "2px 2px 0px #000";

// 🙈 Hide the Danger Zone / RESET TONIGHT card (owner request 2026-07-03 —
// test nights are done; flip to true to bring it back, machinery untouched).
const SHOW_RESET_TONIGHT = false;

// ── 🧨 RESET TONIGHT guard ──
// Manager PIN hash = sha256("8888") — the SAME manager PIN used by Bar/Captain
// modes — ROTATING, owner-settable (default 8888 — lib/manager-pin.ts).
// A typed "RESET" + this PIN gates the destructive wipe.
const RESET_LABELS: Record<string, string> = {
  covers: "Wallets", tableReservations: "Live tables", tableHistory: "Closed tables",
  bookings: "Door entries", billDue: "NC tabs",
  posKOTs: "Bills / KOTs", posAuditLog: "Audit log",
};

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

// The Payment Methods pie + the mini-table below it show ONLY the real tender
// types collected at settlement (Cash / Card / UPI / Other). Wallet / aggregator
// / comp are not cash-in-hand tenders, so they stay out of this chart.
const TENDER_META: Array<{ key: keyof PaymentMix; label: string; color: string }> = [
  { key: "cash", label: "Cash", color: "#23A094" },
  { key: "card", label: "Card", color: "#2563EB" },
  { key: "upi", label: "UPI", color: "#7C3AED" },
  { key: "other", label: "Other", color: "#6B7280" },
];

export default function SalesTab() {
  const today = useMemo(() => getOperationalNightStr(), []);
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
  const [ticketBusy, setTicketBusy] = useState(false);
  const [itemBusy, setItemBusy] = useState(false);
  const [itemCat, setItemCat] = useState<ItemCat>("all");
  // 🆕 2026-07-04 (Khushi) — DETAILED-SALES RECONCILE bridge. On-demand (button)
  // so idle Boss Mode pays ZERO reads; when tapped it fetches the loaded range
  // ONCE and computes the EXACT same Account Summary the Detailed Sales report
  // shows (buildSalesTickets + buildRunningTickets + buildAccountSummary), so the
  // anchor figures tie to that report to the rupee. Display-only.
  const [reconBusy, setReconBusy] = useState(false);
  const [showRecon, setShowRecon] = useState(false); // breakdown panel open (opened by the "+" under Net/Gross)
  const [recon, setRecon] = useState<null | {
    net: number; total: number; discount: number;
    closedNet: number; closedTotal: number;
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
  const [subTab, setSubTab] = useState<"venue" | "nc" | "door" | "bar" | "captain">("venue");

  // ── 🧨 RESET TONIGHT — destructive Boss-mode wipe of tonight's data ──
  const [resetOpen, setResetOpen] = useState(false);
  const [resetWord, setResetWord] = useState("");
  const [resetPin, setResetPin] = useState("");
  const [resetBusy, setResetBusy] = useState(false);
  const [resetErr, setResetErr] = useState("");
  const [resetReport, setResetReport] = useState<ResetTonightReport | null>(null);
  const closeReset = () => {
    if (resetBusy) return;
    setResetOpen(false); setResetWord(""); setResetPin(""); setResetErr(""); setResetReport(null);
  };
  const openReset = () => {
    setResetReport(null); setResetErr(""); setResetWord(""); setResetPin(""); setResetOpen(true);
  };
  const runReset = async () => {
    if (resetBusy) return;
    if (resetWord.trim().toUpperCase() !== "RESET") { setResetErr("Type the word RESET to confirm."); return; }
    let ok = false;
    try { ok = await checkManagerPin(resetPin); } catch { ok = false; }
    if (!ok) { setResetErr("WRONG MANAGER PIN"); setResetPin(""); return; }
    setResetErr(""); setResetBusy(true);
    try {
      // recompute the operational night at CLICK time (the Boss tab may have been
      // open across the 7AM rollover, which would make the mount-time `today` stale)
      const night = getOperationalNightStr();
      const rep = await resetTonightData(night);
      setResetReport(rep);
      await load(); // refresh the dashboard so the owner sees 0 immediately
    } catch {
      setResetErr("Reset failed. Please try again.");
    } finally {
      setResetBusy(false);
    }
  };

  const applyPreset = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") { const r = rangeForPreset(p, today); setStart(r.start); setEnd(r.end); }
  };

  const load = async () => {
    if (loading) return;
    autoLoaded.current = true; // any load (auto, manual, or refresh) cancels the pending auto-load fallback
    let s = start, e = end;
    if (s > e) { const t = s; s = e; e = t; setStart(s); setEnd(e); }
    setLoading(true); setErr(""); setRecon(null); setShowRecon(false); // a new range invalidates the reconcile bridge
    try {
      const res = await getVenueSalesCached(s, e, today, foodNames);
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
      setErr("Could not load sales. Please try again.");
      setResult(null);
      setCacheNote("");
    } finally {
      setLoading(false);
    }
  };

  // Auto-load TODAY the first time Sales opens so the owner sees tonight's live
  // numbers instantly (no need to tap LOAD). Waits for the menu so the food/drink
  // split is right; a 1.2s fallback fires even if the menu never populates.
  useEffect(() => {
    if (autoLoaded.current) return;
    if (MENU_ITEMS.length === 0) return;
    autoLoaded.current = true;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [MENU_ITEMS]);
  useEffect(() => {
    const id = setTimeout(() => {
      if (!autoLoaded.current) { autoLoaded.current = true; void load(); }
    }, 1200);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      ["Redeemed (taxable — matches Sales Report)", t.redeemed - t.walletOffBills],
      ["Not Redeemed", t.notRedeemed + t.walletOffBills],
      ["  balance left in wallets", t.notRedeemed],
      ["  timing residual (open tabs / cross-night, not lost)", t.walletOffBills],
      ["NC Comp Given (comp+waived+disc)", t.ncComp + t.ncDiscount + t.ncWaived],
      ["  NC Comp (Rs1000 lines)", t.ncComp], ["  NC Waived", t.ncWaived], ["  NC Discount", t.ncDiscount],
      ["NC Due (chargeable)", t.ncDue],
    ];
    for (const [k, v] of rows) L.push([k, Math.round(v)].map(esc).join(","));
    L.push("");
    L.push("PAYMENT METHODS (real tender collected - cash/card/UPI into the drawer)");
    L.push("Method,Amount Rs");
    for (const m of PAY_META) L.push([m.label, Math.round(t.pay[m.key])].map(esc).join(","));
    // 🆕 2026-07-02 — GROSS SALES TALLY (sums exactly to Gross Sales)
    {
      const gt = t.grossTally;
      const rows: Array<[string, number]> = [
        ["Cash (table settle)", gt.tender.cash], ["Card (table settle)", gt.tender.card],
        ["UPI (table settle)", gt.tender.upi], ["Online", gt.tender.online],
        ["Other tender", gt.tender.other + gt.tender.comp],
        ["Zomato (net)", t.aggByPlatform.zomato.net], ["Swiggy (net)", t.aggByPlatform.swiggy.net],
        ["EazyDiner (net)", t.aggByPlatform.eazydiner.net], ["Other app (net)", t.aggByPlatform.other.net],
        ["Wallet prepaid - tables", gt.tender.wallet],
        ["Wallet prepaid - bar", t.barGross - t.ncDue - t.ncBillDueBilled],
        ["NC chargeable (due)", t.ncDue], ["Staff bill due (accrued)", t.ncBillDueBilled],
        ["Discounts + platform cut", gt.giveaway],
        ["Unsettled (open tables)", gt.unsettled],
      ].filter(([, v]) => Math.abs(v as number) >= 0.5) as Array<[string, number]>;
      // comps are OUT of Gross — the tally targets grossSales − compGross.
      const resid = (t.grossSales - t.compGross) - rows.reduce((s, [, v]) => s + v, 0);
      if (Math.abs(resid) >= 1) rows.push(["Round-off / adjustment", resid]);
      L.push("");
      L.push("GROSS SALES TALLY (every payment mode behind GROSS - sums to Gross Sales)");
      L.push("Mode,Amount Rs");
      for (const [k, v] of rows) L.push([k, Math.round(v)].map(esc).join(","));
      L.push(["TOTAL = GROSS SALES", Math.round(t.grossSales - t.compGross)].map(esc).join(","));
    }
    if (t.pay.aggregator > 0) {
      L.push("");
      L.push("AGGREGATOR PAYMENTS (paid via food app - net = received after platform cut; excluded from in-house Net/Gross)");
      L.push("Platform,Gross Printed Rs,Discount Rs,Net Received Rs");
      for (const [key, label] of [["zomato", "Zomato"], ["swiggy", "Swiggy"], ["eazydiner", "EazyDiner"], ["other", "Other"]] as const) {
        const a = t.aggByPlatform[key];
        if (a.gross <= 0 && a.net <= 0) continue;
        L.push([label, Math.round(a.gross), Math.round(Math.max(0, a.gross - a.net)), Math.round(a.net)].map(esc).join(","));
      }
    }
    L.push("");
    L.push("DAILY BREAKDOWN");
    L.push(["Night", "Net", "Gross", "Orders", "Guests", "Service Charge", "Tax", "Discount", "Recharges", "Redeemed", "Not Redeemed"].join(","));
    for (const n of result.perNight) {
      L.push([n.night, Math.round(n.netSales - n.compNet), Math.round(n.grossSales - n.compGross), n.orders, n.guests,
        Math.round(n.serviceCharge), Math.round(n.tax), Math.round(n.discount),
        Math.round(n.recharges), Math.round(n.redeemed - n.walletOffBills), Math.round(n.notRedeemed + n.walletOffBills)].map(esc).join(","));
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
        const { bills: kotBills } = await getBillKotPrintsByRange(nightToMs(s), nightToMs(e) + 86_400_000);
        const seenInv = new Set(tickets.map((t) => t.ticketNo));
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
      const covers = raw.covers || [];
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

  // 🆕 2026-07-04 (Khushi) — DETAILED-SALES RECONCILE: compute the EXACT numbers
  // the Detailed Sales report shows for the loaded range (its own pipeline), so
  // the Net / Gross bridges below tie to that report to the rupee. One-shot fetch
  // of the LOADED bounds only, on tap — idle Boss Mode pays zero reads.
  const loadReconcile = async () => {
    if (reconBusy) return;
    const b = loadedBounds;
    if (!b) return;
    setReconBusy(true); setErr("");
    try {
      const raw = await fetchVenueRange(b.s, b.e);
      const closedT = buildSalesTickets(raw);
      const runningT = buildRunningTickets(raw);
      const closed = buildAccountSummary(closedT, foodNames);
      const cons = buildAccountSummary([...closedT, ...runningT], foodNames);
      setRecon({
        net: cons.netSales, total: cons.total, discount: cons.discount,
        closedNet: closed.netSales, closedTotal: closed.total,
      });
    } catch {
      setErr("Could not build the reconciliation. Please try again.");
    } finally {
      setReconBusy(false);
    }
  };
  // Open the breakdown panel from the "+" under a tile; fetch once if not cached.
  const openRecon = () => { setShowRecon(true); if (!recon && !reconBusy) loadReconcile(); };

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
      const raw = await fetchVenueRange(s, e);
      const tickets = buildSalesTickets(raw);
      const normName = (n: string) => n.toLowerCase().replace(/\s+/g, " ").trim();
      type Agg = { name: string; cls: Exclude<ItemCat, "all">; qty: number; base: number; disc: number; sc: number; tax: number };
      const byItem = new Map<string, Agg>();
      for (const tk of tickets) {
        const items = tk.items || [];
        if (items.length === 0) continue;
        // classify each line (stored tags first, effective-menu fallback, then
        // billing defaults: untagged drink = alcoholic)
        const lines = items.map((it) => {
          const name = String(it.n || "—");
          const norm = normName(name);
          const menu = menuInfo.get(norm);
          let cls: Exclude<ItemCat, "all">;
          const isFood = it.t === "food" || (it.t == null && (menu?.group === "food" || foodNames.has(norm)));
          if (isFood) cls = "food";
          else if (isHodItemTobacco({ n: name, cat: it.cat })) cls = "smoke";
          else if (it.alc === false || (it.alc == null && menu && !menu.isAlcohol)) cls = "nab";
          else cls = "liquor";
          return { name, norm, cls, qty: it.qty, line: it.line };
        });
        const S = lines.reduce((a, l) => a + l.line, 0);
        if (S <= 0) continue;
        // proportional discount (mirrors computeHodBreakdownAdjusted)
        const disc = lines.map((l) => tk.discount * (l.line / S));
        // Aggregator bills carry a POST-TAX platform discount — their SC/GST
        // were charged on the GROSS lines, so weight SC/tax on the
        // UN-discounted line for those (the Discount column still shows the
        // platform reduction). In-house discounts are pre-tax → discounted line.
        const wLine = (l: { line: number }, i: number) =>
          tk.postTaxDiscount ? l.line : Math.max(0, l.line - disc[i]);
        // SC weights: everything except cigarettes
        const scW = lines.map((l, i) => (l.cls === "smoke" ? 0 : wLine(l, i)));
        const scWS = scW.reduce((a, w) => a + w, 0);
        const sc = scW.map((w) => (scWS > 0 ? tk.serviceCharge * (w / scWS) : 0));
        // GST weights: food + NAB → (value + own SC); liquor → own SC only; smokes → 0
        const txW = lines.map((l, i) =>
          l.cls === "smoke" ? 0
          : l.cls === "liquor" ? sc[i]
          : wLine(l, i) + sc[i]);
        const txWS = txW.reduce((a, w) => a + w, 0);
        const tax = txW.map((w) => (txWS > 0 ? tk.tax * (w / txWS) : 0));
        lines.forEach((l, i) => {
          // key by name AND class so the same name stamped differently over time
          // (old untagged rows, menu edits) can never leak into the wrong category
          const key = `${l.norm}|${l.cls}`;
          const cur = byItem.get(key) || { name: l.name, cls: l.cls, qty: 0, base: 0, disc: 0, sc: 0, tax: 0 };
          cur.qty += l.qty; cur.base += l.line; cur.disc += disc[i]; cur.sc += sc[i]; cur.tax += tax[i];
          byItem.set(key, cur);
        });
      }
      const meta = ITEM_CAT_META.find((m) => m.id === itemCat) || ITEM_CAT_META[0];
      const rows = Array.from(byItem.values())
        .filter((r) => itemCat === "all" || r.cls === itemCat)
        .sort((a, b) => a.name.localeCompare(b.name));
      const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const esc = (v: unknown) => { const str = v == null ? "" : String(v); return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str; };
      const rowVals = (r: Agg) => {
        const net = Math.max(0, r.base - r.disc);
        const taxable = net + r.sc;
        return [r.qty, money(r.base), money(r.disc), money(net), money(r.sc), money(taxable), money(r.tax), money(taxable + r.tax)];
      };
      const sum = rows.reduce((a, r) => {
        a.qty += r.qty; a.base += r.base; a.disc += r.disc; a.sc += r.sc; a.tax += r.tax; return a;
      }, { qty: 0, base: 0, disc: 0, sc: 0, tax: 0 });
      const sumNet = Math.max(0, sum.base - sum.disc);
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
  const payData = useMemo(
    () => !t ? [] : TENDER_META.map((m) => ({ name: m.label, value: Math.round(t.pay[m.key]), color: m.color })).filter((d) => d.value > 0),
    [t],
  );
  const trendData = useMemo(
    () => !result ? [] : result.perNight.map((n) => ({ night: n.night.slice(5), Net: Math.round(n.netSales - n.compNet), Gross: Math.round(n.grossSales - n.compGross) })),
    [result],
  );

  // 🆕 2026-07-02 (Khushi) — GROSS SALES TALLY: every mode of payment behind the
  // GROSS SALES figure, summing to it exactly. Buckets come from grossTally
  // (built in the SAME loop as tableGross), the bar wallet line is derived
  // (barGross − ncDue − ncBillDueBilled = wallet redeemed at bar), and any
  // sub-rupee drift is surfaced as an explicit "Round-off / adjustment" row so
  // TOTAL === GROSS always. Display-only, zero extra reads.
  const grossTallyRows = useMemo(() => {
    if (!t) return [] as Array<{ label: string; sub?: string; value: number; give?: boolean }>;
    const gt = t.grossTally;
    const rows: Array<{ label: string; sub?: string; value: number; give?: boolean }> = [];
    const push = (label: string, value: number, sub?: string, give?: boolean) => {
      if (Math.abs(value) >= 0.5) rows.push({ label, sub, value, give });
    };
    push("Cash", gt.tender.cash, "collected at table settle");
    push("Card", gt.tender.card, "collected at table settle");
    push("UPI", gt.tender.upi, "collected at table settle");
    push("Online", gt.tender.online, "website / Razorpay");
    push("Other tender", gt.tender.other + gt.tender.comp);
    for (const [key, label] of [["zomato", "Zomato"], ["swiggy", "Swiggy"], ["eazydiner", "EazyDiner"], ["other", "Other app"]] as const) {
      push(label, t.aggByPlatform[key].net, "net — platform pays the venue");
    }
    push("Wallet (prepaid) — tables", gt.tender.wallet, "redeemed on table bills; cash for it came in at load time");
    push("Wallet (prepaid) — bar", t.barGross - t.ncDue - t.ncBillDueBilled, "redeemed at the bar; cash for it came in at load time");
    push("NC chargeable (due)", t.ncDue, "legacy NC overage — to collect");
    push("Staff bill due (accrued)", t.ncBillDueBilled, "running tabs — collected later");
    // 🆕 2026-07-07 (Khushi) — no Complimentary row: comps are OUT of Gross now,
    // so the tally targets grossSales − compGross and needs no comp line.
    push("Discounts + platform cut", gt.giveaway, "in-house & app discounts, round-off", true);
    push("Unsettled (open tables)", gt.unsettled, "billed, not yet settled", true);
    const sum = rows.reduce((s, r) => s + r.value, 0);
    const resid = (t.grossSales - t.compGross) - sum;
    if (Math.abs(resid) >= 1) rows.push({ label: "Round-off / adjustment", value: resid, give: true });
    return rows;
  }, [t]);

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
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 18 }}>
        {([["venue", "💰 VENUE SALES"], ["nc", "🎟️ NC"], ["door", "🚪 DOOR REPORTS"], ["bar", "🍸 BAR REPORTS"], ["captain", "🪩 CAPTAIN REPORTS"]] as const).map(([k, lbl]) => (
          <button key={k} onClick={() => setSubTab(k)}
            style={{
              padding: "14px 24px", borderRadius: 12, border: `2px solid ${C.ink}`, cursor: "pointer",
              background: subTab === k ? C.pink : "#fff", color: C.ink, fontSize: 15.5, fontWeight: 900, letterSpacing: 0.6,
              textTransform: "uppercase", boxShadow: subTab === k ? SHADOW_SM : "none", fontFamily: NUM_FONT,
            }}>
            {lbl}
          </button>
        ))}
      </div>

      {subTab === "nc" && (
        <NcDashboard start={loadedBounds?.s || start} end={loadedBounds?.e || end} t={t} loaded={!!result && !!loadedBounds} loading={loading} onLoad={load} loadedRange={loadedRange} dateControls={dateControls} />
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

      {subTab === "venue" && (<>
      <div style={{ fontSize: 22, fontWeight: 900, letterSpacing: -0.4, marginBottom: 4 }}>💰 Sales — Whole Venue</div>
      <div style={{ fontSize: 12, fontWeight: 700, color: C.grey, marginBottom: 16 }}>
        Bar + tables + NC, all floors combined. Opens on tonight's live numbers — pick a range + LOAD for other days.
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
          {/* TILES */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12, marginBottom: 20 }}>
            {/* 🆕 2026-07-07 (Khushi) — COMPS ARE OUT of Net & Gross everywhere on
                this tab. A comped table collected ₹0 — showing it inside "sales"
                overstated the night. compNet/compGross are subtracted here and in
                every chart, daily row & CSV below (comps still visible in the
                "NC Comp Given" tile + Detailed Sales per-bill lines). */}
            <Tile label="Net Sales" value={inr(t.netSales - t.compNet)} accent={C.accent}
              sub={`Tables ${inr(t.tableNet - t.compNet)} · Bar ${inr(t.barNet)}${t.openNet > 0 ? ` · ⏳ incl ${inr(Math.round(t.openNet))} still RUNNING (${t.openOrders} open table${t.openOrders === 1 ? "" : "s"}, not settled yet)` : ""}`}
              footer={<ReconPlus busy={reconBusy && !recon} onClick={openRecon} />} />
            <Tile label="Gross Sales" value={inr(t.grossSales - t.compGross)} sub={`incl. SC + tax${t.openGross > 0 ? ` · ⏳ incl ${inr(Math.round(t.openGross))} still RUNNING` : ""}`}
              footer={<ReconPlus busy={reconBusy && !recon} onClick={openRecon} />} />
            <Tile label="Total Orders" value={String(t.orders)} />
            <Tile label="Total Guests" value={String(t.guests)} />
            <Tile label="Cover Charges at Door" value={inr(t.coverChargesAtDoor)} />
            <Tile label="Recharges Made" value={inr(t.recharges)} />
            {/* 🆕 2026-07-10 (Khushi) — Door "Redeemed" now MIRRORS the Sales
                Report's taxable-redeemed (redeemed − timing residual), so the
                accountant sees ONE number. Residual stays VISIBLE in the sub
                caption — it's a timing shift (open tabs / cross-night), NOT lost. */}
            <Tile label="Redeemed" value={inr(t.redeemed - t.walletOffBills)}
              sub={t.walletOffBills > 0
                ? `taxable — matches Sales Report · excl ${inr(t.walletOffBills)} timing (open tabs / cross-night), not lost`
                : t.walletOffBills < 0
                  ? `taxable — matches Sales Report · incl ${inr(-t.walletOffBills)} cross-night settle`
                  : `taxable — matches Sales Report`} />
            {/* 🆕 2026-06-29 (Khushi) — Not Redeemed card now carries a 2nd
                section, PAID ENTRY = the door dashboard "ENTRY COLLECTED" value
                (entry-only passes paid + entry fees on cover walk-ins), so the
                owner reads "loaded but unspent" and "collected at door" together.
                NOTE: this is entryCollected (door entry-pass money), NOT the
                wallet Cover-Charges-at-Door tile above — they're distinct lines.
                ZERO new reads beyond the one bookings range fetch. */}
            <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, boxShadow: SHADOW_SM, minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", color: C.grey }}>Not Redeemed</div>
              <div style={{ fontSize: 26, fontWeight: 900, fontFamily: NUM_FONT, color: "#B45309", marginTop: 6, lineHeight: 1.1, wordBreak: "break-word" }}>{inr(t.notRedeemed + t.walletOffBills)}</div>
              <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 3 }}>
                {t.walletOffBills > 0
                  ? `${inr(t.notRedeemed)} unspent in wallets · ${inr(t.walletOffBills)} timing (open tabs / cross-night)`
                  : t.walletOffBills < 0
                    ? `${inr(t.notRedeemed)} unspent · less ${inr(-t.walletOffBills)} cross-night settle`
                    : "loaded but unspent"}
              </div>
              <div style={{ borderTop: `1px dashed ${C.grey}`, marginTop: 12, paddingTop: 10 }}>
                <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", color: C.grey }}>Paid Entry</div>
                <div style={{ fontSize: 26, fontWeight: 900, fontFamily: NUM_FONT, color: C.ink, marginTop: 6, lineHeight: 1.1, wordBreak: "break-word" }}>{inr(t.entryCollected)}</div>
                <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 3 }}>entry passes collected at door</div>
              </div>
            </div>
            <Tile label="Service Charge" value={inr(t.serviceCharge)} />
            <Tile label="Total Discount Given" value={inr(t.discount)} accent="#B45309" sub={`In-house ${inr(t.inhouseDiscount)} · Agg ${inr(t.aggregatorDiscount)}`} />
            <Tile label="NC Comp Given" value={inr(t.ncComp + t.ncDiscount + t.ncWaived)} accent="#B45309" sub={`Comp ${inr(t.ncComp)} · Waived ${inr(t.ncWaived)} · Disc ${inr(t.ncDiscount)}`} />
            <Tile label="NC Due" value={inr(t.ncDue)} sub="chargeable above ₹1000" />
            <Tile label="Taxes (GST)" value={inr(t.tax)} />
            <Tile label="Food / Drink" value={`${inr(t.foodSales)} / ${inr(t.drinkSales)}`} />
          </div>

          {/* 🆕 2026-07-04 (Khushi) — RECONCILE TO DETAILED SALES. Her ask: show a
              "+" breakdown under Net Sales AND Gross Sales that ties down to the
              Detailed Sales report's Net / Total, so it's obvious where the extra
              money comes from (comps / NC / how running & settled tabs are counted).
              On-demand button → zero reads until tapped; anchor figures are computed
              with the Detailed report's OWN pipeline so they match to the rupee.
              Each line is real; the last "+" line balances the equation exactly.
              NOTHING here changes any existing number or the Detailed report. */}
          {showRecon ? (
          <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, boxShadow: SHADOW_SM, marginBottom: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
              <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase" }}>🔎 Why is this different from Detailed Sales?</div>
              <div style={{ display: "flex", gap: 8 }}>
                {recon ? (
                  <button onClick={loadReconcile} disabled={reconBusy}
                    style={{ padding: "8px 12px", borderRadius: 10, border: `2px solid ${C.ink}`, background: reconBusy ? C.bg : C.card, color: reconBusy ? C.grey : C.ink, fontWeight: 900, fontSize: 12, letterSpacing: 0.4, textTransform: "uppercase", cursor: reconBusy ? "wait" : "pointer", boxShadow: SHADOW_SM, whiteSpace: "nowrap" }}>
                    {reconBusy ? "…" : "↻ Refresh"}
                  </button>
                ) : null}
                <button onClick={() => setShowRecon(false)}
                  style={{ padding: "8px 12px", borderRadius: 10, border: `2px solid ${C.ink}`, background: C.ink, color: "#fff", fontWeight: 900, fontSize: 12, letterSpacing: 0.4, textTransform: "uppercase", cursor: "pointer", boxShadow: SHADOW_SM, whiteSpace: "nowrap" }}>
                  ✕ Hide
                </button>
              </div>
            </div>
            <div style={{ fontSize: 12, fontWeight: 700, color: C.grey, marginTop: 6 }}>
              This Venue Sales tab counts every tab the moment it's ordered (accrual) and leaves comps OUT of Net &amp; Gross. The Detailed Sales report counts only settled &amp; running checks and also leaves out NC staff tabs. Below is where the difference comes from — nothing here changes any number.
            </div>
            {reconBusy && !recon ? (
              <div style={{ padding: "20px 0", textAlign: "center", color: C.grey, fontWeight: 800, fontSize: 13 }}>Building breakdown…</div>
            ) : recon ? (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 18, marginTop: 14 }}>
                {/* NET */}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 900, textTransform: "uppercase", color: C.grey, marginBottom: 2 }}>Net Sales</div>
                  <BridgeLine label="Detailed Sales — Net (consolidated)" value={recon.net} anchor />
                  <BridgeLine additive label="NC staff tabs (Detailed leaves out)" value={t.ncBillDueNet} />
                  <BridgeLine additive label="Settled bills counted differently" value={t.settledNet - recon.closedNet} />
                  {/* balancing line — timing of running tables; keeps the sum exact */}
                  <BridgeLine additive label="Running-table timing difference" value={(t.netSales - t.compNet) - recon.net - t.ncBillDueNet - (t.settledNet - recon.closedNet)} />
                  <BridgeLine eq label="Venue Sales — Net (this tab)" value={t.netSales - t.compNet} strong />
                  <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 6 }}>Detailed Net already has the {inr(recon.discount)} discount removed.</div>
                </div>
                {/* GROSS */}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 900, textTransform: "uppercase", color: C.grey, marginBottom: 2 }}>Gross Sales</div>
                  <BridgeLine label="Detailed Sales — Total (consolidated)" value={recon.total} anchor />
                  <BridgeLine additive label="NC staff tabs (Detailed leaves out)" value={t.ncBillDueBilled} />
                  <BridgeLine additive label="Settled bills counted differently" value={t.settledTotal - recon.closedTotal} />
                  {/* balancing line — timing of running tables; keeps the sum exact */}
                  <BridgeLine additive label="Running-table timing difference" value={(t.grossSales - t.compGross) - recon.total - t.ncBillDueBilled - (t.settledTotal - recon.closedTotal)} />
                  <BridgeLine eq label="Venue Sales — Gross (this tab)" value={t.grossSales - t.compGross} strong />
                </div>
              </div>
            ) : null}
          </div>
          ) : null}

          {/* 🆕 2026-07-03 (Khushi) — SETTLED BILLS strip: the SAME numbers the
              downloadable Sales Report / Account Summary shows (settled bills
              only; running tables, NC tabs & comp bills excluded). Computed from
              the same per-ticket rows as the CSV so they always match. */}
          <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, boxShadow: SHADOW_SM, marginBottom: 20 }}>
            <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase" }}>🧾 Settled Bills — Report View</div>
            <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 2, marginBottom: 12 }}>
              Matches the Sales Report CSV &amp; Account Summary exactly — closed bills only. Running tables, NC tabs &amp; comp bills are NOT in these numbers (they're in the accrual tiles above).
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12 }}>
              {[
                { l: "Bills Settled", v: String(t.settledOrders), c: C.ink },
                { l: "Gross (Base Price)", v: inr(Math.round(t.settledBase)), c: C.ink },
                { l: "Discount", v: inr(Math.round(t.settledDiscount)), c: "#B45309" },
                { l: "Net Sales", v: inr(Math.round(t.settledNet)), c: C.accent },
                { l: "Total Collected", v: inr(Math.round(t.settledTotal)), c: C.accent },
              ].map((x) => (
                <div key={x.l} style={{ border: `2px dashed ${C.grey}`, borderRadius: 10, padding: "10px 12px", minWidth: 0 }}>
                  <div style={{ fontSize: 10, fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", color: C.grey }}>{x.l}</div>
                  <div style={{ fontSize: 20, fontWeight: 900, fontFamily: NUM_FONT, color: x.c, marginTop: 4, lineHeight: 1.1, wordBreak: "break-word" }}>{x.v}</div>
                </div>
              ))}
            </div>
          </div>

          {/* 🆕 2026-07-04 (Khushi) — RECONCILIATION panel: bridges the accrual NET
              (all sales tonight) down to the settled TOTAL COLLECTED, showing the
              exact rupee split of the gap (running + comp + NC bill-due + unprinted
              bar tabs). Adds up to settledNet by construction: the "unprinted bar"
              line is the remainder so the bridge always balances. Display-only. */}
          {(() => {
            // 🆕 2026-07-07 (Khushi) — comps are OUT of accrual NET now (tiles above
            // exclude them), so the bridge starts comp-free and needs no comp row.
            const accrualNet = Math.round(t.netSales - t.compNet);
            const running = Math.round(t.openNet);
            const ncBillDue = Math.round(t.ncBillDueNet);
            const settledNet = Math.round(t.settledNet);
            const barUnprinted = accrualNet - running - ncBillDue - settledNet; // remainder → always balances
            const scGst = Math.round(t.settledTotal) - settledNet;
            const totalCollected = Math.round(t.settledTotal);
            // 🆕 2026-07-04 (Khushi) — "if EVERY bar tab is a printed bill (KOT+BILL)"
            // view: fold the unbilled-bar remainder back into settled. Still leaves
            // out running tables and NC bill-due (owed later). Comps are already out
            // of both bases (accrualNet and grossSales−compGross above).
            const allBilledNet = accrualNet - running - ncBillDue; // = settledNet + barUnprinted
            const allBilledGross = Math.round(t.grossSales - t.compGross) - Math.round(t.openGross) - Math.round(t.ncBillDueBilled);
            const rows: { l: string; v: number; sign: "" | "−" | "+" | "="; strong?: boolean; c?: string }[] = [
              { l: "Accrual NET — everything sold", v: accrualNet, sign: "", strong: true, c: C.ink },
              { l: "Tables still running (not billed yet)", v: running, sign: "−", c: "#B45309" },
              { l: "NC bill-due (tonight's rounds, paid later)", v: ncBillDue, sign: "−", c: "#B45309" },
              { l: "Bar tabs not closed as a printed bill (+ adjustments)", v: Math.abs(barUnprinted), sign: barUnprinted >= 0 ? "−" : "+", c: "#B45309" },
              { l: "Settled NET (closed bills)", v: settledNet, sign: "=", strong: true, c: C.accent },
              { l: "Service charge + GST on closed bills", v: scGst, sign: "+", c: C.ink },
              { l: "TOTAL COLLECTED", v: totalCollected, sign: "=", strong: true, c: C.accent },
            ];
            return (
              <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, boxShadow: SHADOW_SM, marginBottom: 20 }}>
                <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase" }}>🧮 Reconciliation — Accrual → Collected</div>
                <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 2, marginBottom: 12 }}>
                  Exactly why the top NET is bigger than what you collected. Each line is real rupees for the selected range. "Unprinted bar tabs" = money spent from wallets with no final bar bill printed; it also absorbs small rounding.
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {rows.map((x) => (
                    <div key={x.l} style={{
                      display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12,
                      padding: "8px 12px", borderRadius: 10,
                      background: x.sign === "=" ? "rgba(0,0,0,0.04)" : "transparent",
                      border: x.sign === "=" ? `2px solid ${C.ink}` : `1px dashed ${C.grey}`,
                    }}>
                      <div style={{ fontSize: x.strong ? 13 : 12, fontWeight: x.strong ? 900 : 700, color: x.c || C.ink, minWidth: 0 }}>
                        <span style={{ display: "inline-block", width: 16, color: C.grey }}>{x.sign}</span>{x.l}
                      </div>
                      <div style={{ fontSize: x.strong ? 20 : 16, fontWeight: 900, fontFamily: NUM_FONT, color: x.c || C.ink, whiteSpace: "nowrap" }}>
                        {x.sign === "−" ? "−" : x.sign === "+" ? "+" : ""}{inr(Math.abs(x.v))}
                      </div>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: 12, background: "rgba(16,185,129,0.08)", border: `2px solid ${C.accent}`, borderRadius: 12, padding: 14 }}>
                  <div style={{ fontSize: 12, fontWeight: 900, letterSpacing: 0.4, textTransform: "uppercase", color: C.accent }}>✅ If every bar tab is a printed bill (KOT + BILL)</div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 2, marginBottom: 10 }}>
                    Counts the "bar tabs not closed" line as settled too. Still leaves OUT running tables (not done) and NC bill-due (paid later). Comps are already excluded.
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12 }}>
                    {[
                      { l: "NET", v: allBilledNet },
                      { l: "GROSS (collected)", v: allBilledGross },
                    ].map((x) => (
                      <div key={x.l} style={{ border: `2px solid ${C.accent}`, borderRadius: 10, padding: "10px 12px", background: C.card }}>
                        <div style={{ fontSize: 10, fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", color: C.grey }}>{x.l}</div>
                        <div style={{ fontSize: 22, fontWeight: 900, fontFamily: NUM_FONT, color: C.accent, marginTop: 4, lineHeight: 1.1, wordBreak: "break-word" }}>{inr(x.v)}</div>
                      </div>
                    ))}
                  </div>
                </div>
                <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginTop: 10 }}>
                  For the exact per-bill comp &amp; NC lines, open <b>📊 Detailed Sales</b>.
                </div>
              </div>
            );
          })()}

          {/* CHARTS */}
          <div style={{ display: "grid", gridTemplateColumns: trendData.length > 1 ? "minmax(0,1fr) minmax(0,1.4fr)" : "minmax(0,1fr)", gap: 16, marginBottom: 20 }}>
            <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 2 }}>Payment Methods</div>
              <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginBottom: 8 }}>Real cash / card / UPI collected — bar wallet loads + table & NC bills.</div>
              {payData.length === 0 ? (
                <div style={{ color: C.grey, fontWeight: 700, fontSize: 13, padding: 20, textAlign: "center" }}>No settled payments in range.</div>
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
              {/* Cash / Card / UPI sales table inside the pie box */}
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, marginTop: 10 }}>
                <tbody>
                  {TENDER_META.map((m) => (
                    <tr key={m.key} style={{ borderTop: `1px solid #E5E5E0` }}>
                      <td style={{ padding: "7px 4px", fontWeight: 800 }}>
                        <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 2, background: m.color, border: "1px solid #000", marginRight: 8, verticalAlign: "middle" }} />
                        {m.label}
                      </td>
                      <td style={{ padding: "7px 4px", textAlign: "right", fontWeight: 900, fontFamily: NUM_FONT }}>{inr(t.pay[m.key])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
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

          {/* 🆕 2026-07-02 (Khushi) — GROSS SALES TALLY. Her ask: the payment-methods
              pie (real cash collected) can NEVER equal GROSS (accrual, incl. SC+tax,
              apps, wallets, dues) — so this card lists EVERY mode behind GROSS and
              its TOTAL row equals the Gross Sales tile to the rupee. */}
          {grossTallyRows.length > 0 && t ? (
            <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, marginBottom: 16, overflowX: "auto" }}>
              <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 2 }}>🧮 Gross Sales Tally</div>
              <div style={{ fontSize: 11, fontWeight: 700, color: C.grey, marginBottom: 10 }}>
                Where every ₹ of GROSS SALES went — cash / card / UPI, food apps (net), prepaid wallets, dues, comps &amp; discounts. Total = Gross Sales exactly.
                The pie above is different on purpose: it shows real money into the drawer (wallet loads count when loaded, not when spent).
              </div>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <tbody>
                  {grossTallyRows.map((r) => (
                    <tr key={r.label} style={{ borderTop: "1px solid #E5E5E0" }}>
                      <td style={{ padding: "7px 4px", fontWeight: 800, color: r.give ? "#B45309" : C.ink }}>
                        {r.label}
                        {r.sub ? <span style={{ fontWeight: 700, color: C.grey, fontSize: 11 }}> · {r.sub}</span> : null}
                      </td>
                      <td style={{ padding: "7px 4px", textAlign: "right", fontWeight: 900, fontFamily: NUM_FONT, whiteSpace: "nowrap", color: r.give ? "#B45309" : C.ink }}>{inr(Math.round(r.value))}</td>
                    </tr>
                  ))}
                  <tr style={{ borderTop: `2px solid ${C.ink}` }}>
                    <td style={{ padding: "9px 4px", fontWeight: 900, textTransform: "uppercase", letterSpacing: 0.4 }}>Total = Gross Sales</td>
                    <td style={{ padding: "9px 4px", textAlign: "right", fontWeight: 900, fontFamily: NUM_FONT, whiteSpace: "nowrap", color: C.accent }}>{inr(Math.round(t.grossSales - t.compGross))}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}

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
                        <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT, color: "#B45309" }}>{inr(Math.max(0, p.amt.gross - p.amt.net))}</td>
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
                  {result.perNight.map((n: VenueSales) => (
                    <tr key={n.night} style={{ borderTop: "1px solid #E5E5E5" }}>
                      <td style={{ padding: "8px 10px", fontWeight: 800 }}>{n.night}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT, fontWeight: 800 }}>{inr(n.netSales - n.compNet)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{inr(n.grossSales - n.compGross)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{n.orders}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{n.guests}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{inr(n.serviceCharge)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{inr(n.tax)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{inr(n.discount)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{inr(n.recharges)}</td>
                      <td style={{ padding: "8px 10px", textAlign: "right", fontFamily: NUM_FONT }}>{inr(n.notRedeemed + n.walletOffBills)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button onClick={downloadCsv}
              style={{ padding: "11px 22px", borderRadius: 8, background: C.ink, border: `2px solid ${C.ink}`, color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.6, cursor: "pointer" }}>
              ⬇ DOWNLOAD CSV (Excel)
            </button>
            <button onClick={downloadTicketCsv} disabled={ticketBusy}
              style={{ padding: "11px 22px", borderRadius: 8, background: ticketBusy ? C.grey : C.accent, border: `2px solid ${C.ink}`, color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.6, cursor: ticketBusy ? "wait" : "pointer", boxShadow: SHADOW_SM }}>
              {ticketBusy ? "BUILDING…" : "🧾 SALES REPORT (per-ticket)"}
            </button>
          </div>

          {/* 🆕 2026-07-03 (Khushi) — ITEM-WISE REPORT download (Digitory MenuItem
              Report format). Pick a category chip, then download for the selected
              date range above (Today / This Month / Last Month / Custom). */}
          <div style={{ marginTop: 14, padding: 16, borderRadius: 14, border: `2px solid ${C.ink}`, background: C.card, boxShadow: SHADOW_SM }}>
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
          </div>
        </>
      ) : null}

      {/* 🧨 RESET TONIGHT — DANGER ZONE (Khushi 2026-06-30). One-tap zero-out of
          everything that feeds tonight's sales: wallets, tables, door entries, NC.
          Gated by a typed "RESET" + Manager PIN, then deletes tonight's docs.
          🙈 HIDDEN per owner request (2026-07-03) — was only needed to clear test
          nights pre-launch. Flip SHOW_RESET_TONIGHT to true to bring it back
          (all reset machinery below is kept intact). */}
      {SHOW_RESET_TONIGHT && (
      <div style={{ marginTop: 30, padding: 18, borderRadius: 14, border: "2px dashed #B91C1C", background: "#FEF2F2" }}>
        <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", color: "#7F1D1D" }}>⚠️ Danger Zone</div>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: "#7F1D1D", marginTop: 5, marginBottom: 13, lineHeight: 1.5 }}>
          Permanently deletes ALL of tonight's wallets, tables, door entries, NC tabs, bills &amp; audit records (<b>{today}</b>) so Sales <i>and</i> Live Monitor reset to zero. Wallet money is gone for good. This cannot be undone — use it only to clear a test night.
        </div>
        <button onClick={openReset}
          style={{ padding: "12px 24px", borderRadius: 10, background: "#B91C1C", border: "2px solid #000", color: "#fff", fontSize: 14, fontWeight: 900, letterSpacing: 0.6, cursor: "pointer", boxShadow: SHADOW_SM }}>
          🧨 RESET TONIGHT
        </button>
      </div>
      )}
      </>)}

      {resetOpen && createPortal(
        <div onClick={closeReset} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 99999, padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "#fff", border: "3px solid #000", borderRadius: 16, padding: 24, maxWidth: 440, width: "100%", boxShadow: "6px 6px 0 #000", fontFamily: "Inter, sans-serif", color: C.ink }}>
            {!resetReport ? (<>
              <div style={{ fontSize: 21, fontWeight: 900, color: "#7F1D1D" }}>🧨 Reset Tonight?</div>
              <div style={{ fontSize: 13, fontWeight: 700, marginTop: 8, lineHeight: 1.5 }}>
                This permanently deletes <b>everything from tonight ({today})</b>:
                <ul style={{ margin: "8px 0 0 18px", padding: 0 }}>
                  <li>All wallets (loaded money is gone)</li>
                  <li>All tables (live &amp; closed)</li>
                  <li>All door entries &amp; guestlist</li>
                  <li>All NC tabs</li>
                  <li>All bills, KOTs &amp; audit records</li>
                </ul>
                <div style={{ marginTop: 9, color: "#7F1D1D", fontWeight: 900 }}>This cannot be undone.</div>
              </div>
              <label style={{ display: "block", fontSize: 12, fontWeight: 800, color: C.grey, marginTop: 16 }}>Type RESET to confirm</label>
              <input value={resetWord} onChange={(e) => setResetWord(e.target.value)} autoCapitalize="characters" placeholder="RESET"
                style={{ width: "100%", padding: "10px 12px", borderRadius: 8, border: `2px solid ${C.ink}`, fontSize: 15, fontWeight: 800, marginTop: 4, boxSizing: "border-box" }} />
              <label style={{ display: "block", fontSize: 12, fontWeight: 800, color: C.grey, marginTop: 12 }}>Manager PIN</label>
              <input value={resetPin} onChange={(e) => setResetPin(e.target.value)} type="password" inputMode="numeric" placeholder="••••"
                style={{ width: "100%", padding: "10px 12px", borderRadius: 8, border: `2px solid ${C.ink}`, fontSize: 15, fontWeight: 800, marginTop: 4, boxSizing: "border-box" }} />
              {resetErr ? <div style={{ marginTop: 10, color: "#B91C1C", fontWeight: 800, fontSize: 13 }}>{resetErr}</div> : null}
              <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
                <button onClick={closeReset} disabled={resetBusy}
                  style={{ flex: 1, padding: 12, borderRadius: 10, background: "#fff", border: `2px solid ${C.ink}`, color: C.ink, fontSize: 14, fontWeight: 900, cursor: resetBusy ? "default" : "pointer" }}>CANCEL</button>
                <button onClick={runReset} disabled={resetBusy}
                  style={{ flex: 1, padding: 12, borderRadius: 10, background: resetBusy ? C.grey : "#B91C1C", border: "2px solid #000", color: "#fff", fontSize: 14, fontWeight: 900, cursor: resetBusy ? "wait" : "pointer", boxShadow: SHADOW_SM }}>
                  {resetBusy ? "WIPING…" : "DELETE TONIGHT"}
                </button>
              </div>
            </>) : (<>
              <div style={{ fontSize: 21, fontWeight: 900, color: (resetReport.totalFailed || resetReport.anyQueryFailed || resetReport.totalSkipped) ? "#B45309" : C.accent }}>
                {(resetReport.totalFailed || resetReport.anyQueryFailed) ? "⚠️ Partly done" : "✅ Tonight reset"}
              </div>
              <div style={{ fontSize: 13, fontWeight: 700, marginTop: 10, lineHeight: 1.6 }}>
                Deleted <b>{resetReport.totalDeleted}</b> of {resetReport.totalFound} record{resetReport.totalFound === 1 ? "" : "s"} for {resetReport.night}.
                <div style={{ marginTop: 10, borderTop: `1px dashed ${C.grey}`, paddingTop: 10 }}>
                  {Object.entries(resetReport.perCollection).map(([col, s]) => {
                    const notes = [
                      s.failed ? `${s.failed} blocked` : "",
                      s.skipped ? `${s.skipped} kept` : "",
                      s.queryFailed ? "couldn't read" : "",
                    ].filter(Boolean).join(" · ");
                    return (
                      <div key={col} style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, fontWeight: 800, padding: "2px 0" }}>
                        <span>{RESET_LABELS[col] || col}</span>
                        <span style={{ color: (s.failed || s.queryFailed || s.skipped) ? "#B45309" : C.grey }}>{s.deleted}/{s.found}{notes ? ` · ${notes}` : ""}</span>
                      </div>
                    );
                  })}
                </div>
                {resetReport.totalFailed ? <div style={{ marginTop: 12, color: "#B45309", fontWeight: 800 }}>{resetReport.totalFailed} record(s) couldn't be deleted (permissions). Tell your developer.</div> : null}
                {resetReport.anyQueryFailed ? <div style={{ marginTop: 8, color: "#B45309", fontWeight: 800 }}>Some data couldn't be read — tonight may not be fully cleared. Try again, or tell your developer.</div> : null}
                {resetReport.totalSkipped ? <div style={{ marginTop: 8, color: "#B45309", fontWeight: 800 }}>{resetReport.totalSkipped} NC running tab(s) kept (they span other nights too, so deleting them would erase that history).</div> : null}
              </div>
              <button onClick={closeReset}
                style={{ marginTop: 18, width: "100%", padding: 12, borderRadius: 10, background: C.ink, border: `2px solid ${C.ink}`, color: "#fff", fontSize: 14, fontWeight: 900, cursor: "pointer" }}>DONE</button>
            </>)}
          </div>
        </div>, document.body)}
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
  start, end, t, loaded, loading, onLoad, loadedRange, dateControls,
}: {
  start: string; end: string; t?: VenueSales; loaded: boolean;
  loading: boolean; onLoad: () => void; loadedRange: string;
  dateControls?: React.ReactNode;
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
    L.push("TYPE,IN SALES?,PERSON,PHONE,ROLE,BY,NIGHT,ITEMS,ITEM VALUE (Rs),SC (Rs),GST (Rs),BILLED (Rs),PAID (Rs),BALANCE (Rs),STATUS,APPROVED BY");
    const itemsOf = (d: BillDueDoc) => (d.items || []).map((it) => `${it.qty}x ${it.n}`).join(" | ");
    const statusOf = (d: BillDueDoc) =>
      d.status === "cleared" ? "SETTLED" : d.waived ? "WAIVED" : (d.status || "OPEN").toUpperCase();
    const push = (type: string, inSales: string, d: BillDueDoc, vals: { value: number; sc: number; gst: number; billed: number; paid: number; bal: number }) =>
      L.push([
        type, inSales, d.customerName || "", d.customerPhone || "", d.role || "",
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
        "CAPTAIN COMP BILL", "NO", c.name || "", "", "", "CAPTAIN/STAFF", c.night || "",
        c.tableId ? `Table ${c.tableId}` : "", Math.round(c.value || 0), 0, 0,
        Math.round(c.value || 0), 0, 0, "COMPED", c.approvedBy || "",
      ].map(esc).join(",")));
    openBillDue.forEach((d) => push("NC BILL DUE (open)", "YES", d, {
      value: Math.round(d.subtotal || 0), sc: Math.round(d.serviceCharge || 0), gst: Math.round(d.tax || 0),
      billed: billedOf(d), paid: Math.round(d.amountPaid || 0), bal: Math.round(d.balanceDue ?? 0),
    }));
    settledBillDue.forEach((d) => push("NC BILL DUE (settled)", "YES", d, {
      value: Math.round(d.subtotal || 0), sc: Math.round(d.serviceCharge || 0), gst: Math.round(d.tax || 0),
      billed: billedOf(d), paid: Math.round(d.amountPaid || 0), bal: 0,
    }));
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
      const billNo = `NC${getNightId(night)}${String(seq).padStart(3, "0")}`;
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
        <div style={{ padding: "12px 16px", borderRadius: 12, background: "#D9F2EE", border: `2px solid ${C.ink}`, fontSize: 14, fontWeight: 900, letterSpacing: 0.4, marginBottom: 14 }}>
          ✅ NC BILL DUE — GST + SC CALCULATED · INCLUDED IN GROSS &amp; NET (on the night BILLED)
        </div>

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
      </div>

    </div>
  );
}

// 🆕 2026-07-04 (Khushi) — the "+" affordance shown right under the Net & Gross
// tile numbers. Tapping it opens the reconcile breakdown that ties the tile down
// to the Detailed Sales report. On-demand (no reads until tapped).
function ReconPlus({ onClick, busy }: { onClick: () => void; busy?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      style={{
        marginTop: 8, padding: "5px 10px", borderRadius: 8, border: `2px solid ${C.ink}`,
        background: busy ? C.bg : C.accent, color: busy ? C.grey : "#fff",
        fontWeight: 900, fontSize: 11, letterSpacing: 0.3, cursor: busy ? "wait" : "pointer",
        boxShadow: SHADOW_SM, whiteSpace: "nowrap", lineHeight: 1.1,
      }}
    >
      {busy ? "…" : "＋ why more than Detailed Sales?"}
    </button>
  );
}

// 🆕 2026-07-04 (Khushi) — one line of the Detailed-Sales reconcile bridge.
// `anchor` = the Detailed figure the bridge starts from (teal); `additive` = a
// "+"/"−" delta line (sign follows the value); `eq`/`strong` = the "=" total.
function BridgeLine({ label, value, additive, anchor, eq, strong }: {
  label: string; value: number; additive?: boolean; anchor?: boolean; eq?: boolean; strong?: boolean;
}) {
  const sign = eq ? "=" : additive ? (value < 0 ? "−" : "+") : "";
  const shown = additive ? inr(Math.abs(value)) : inr(value);
  const col = anchor || eq ? C.accent : C.ink;
  return (
    <div style={{
      display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12,
      padding: "7px 0", borderTop: strong ? `2px solid ${C.ink}` : "1px solid #E5E5E5",
    }}>
      <div style={{ fontSize: 13, fontWeight: strong ? 900 : 700, color: col }}>
        <span style={{ display: "inline-block", width: 16, fontWeight: 900, color: C.grey }}>{sign}</span>
        {label}
      </div>
      <div style={{ fontSize: strong ? 15 : 13, fontWeight: strong ? 900 : 800, fontFamily: NUM_FONT, whiteSpace: "nowrap", color: col }}>{shown}</div>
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
