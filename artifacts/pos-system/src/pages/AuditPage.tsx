import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, RefreshCw, Download } from "lucide-react";
import {
  getRecentBillPrints, getRecentKotPrints, getBillKotPrintsByRange,
  isHodItemGstExempt,
  type BillAuditRow, type HodOrderItem,
} from "@/lib/firestore-hod";
import { getOperationalNightStr } from "@/lib/utils-pos";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { fetchNcForRange, type BillDueDoc } from "@/lib/bill-due";
import { closeOnBackdrop } from "@/lib/centered-ui";

const GOLD = "#C9A84C";
const RED = "#EF4444";
const AMBER = "#F59E0B";
const BLUE = "#2563EB";
const PURPLE = "#A855F7";

/** Operational-night start (07:00 IST). A club night runs past midnight, so
 *  "today" = since 7 AM IST, NOT calendar midnight (a 1 AM bill still belongs to
 *  the night that opened the evening before). 07:00 IST = 01:30 UTC. Computed via
 *  UTC fields so it is correct no matter what timezone the viewer's device is in. */
function operationalNightStartMs(): number {
  const istNow = new Date(Date.now() + 5.5 * 3600_000); // UTC fields now read as IST wall-clock
  let y = istNow.getUTCFullYear(), m = istNow.getUTCMonth(), d = istNow.getUTCDate();
  if (istNow.getUTCHours() < 7) {                        // before 7 AM IST → still the previous night
    const prev = new Date(Date.UTC(y, m, d) - 86400_000);
    y = prev.getUTCFullYear(); m = prev.getUTCMonth(); d = prev.getUTCDate();
  }
  return Date.UTC(y, m, d, 1, 30, 0, 0);                 // 07:00 IST == 01:30 UTC
}

type AuditEvent =
  | { kind: "bill"; at: string; row: BillAuditRow; tenders?: Array<{ method: string; amount: number }> }
  | { kind: "kot"; at: string; id: string; tableId: string; staff: string;
      roundNum: number; itemCount: number; roundTotal: number; destinations: string[];
      isDuplicate: boolean; customerName?: string; items: HodOrderItem[]; punchedBy?: string }
  | { kind: "void"; at: string; tableId: string; by: string; roundNum: number;
      voided: Array<{ n: string; qty: number; p: number }>; valueLost: number; reason?: string;
      voidKind?: "bill-void" | "items-void"; customerName?: string; customerPhone?: string;
      notes?: string; billPrintCount?: number }
  | { kind: "override"; at: string; tableId: string; by: string;
      overrideKind: string; valueBefore: number; valueAfter: number; reason: string }
  | { kind: "silent-edit"; at: string; tableId: string; by: string; roundNum: number;
      removed: Array<{ n: string; qty: number; p: number }>; valueRemoved: number;
      customerName?: string };

type Filter = "tonight" | "duplicates" | "voids" | "overrides" | "kots" | "bills" | "silent-edits";

/** Everything about one audit row that should be searchable: ref, table,
 *  customer, phone, staff, AND item names (so "sex on the beach" finds the
 *  exact KOT it was punched on — the FD5-leakage trace). */
function auditSearchText(ev: AuditEvent): string {
  const parts: Array<string | undefined> = [];
  if (ev.kind === "bill") {
    parts.push(ev.row.ref, ev.row.customerName, ev.row.billNumber, ev.row.invoiceNumber, ev.row.by);
  } else if (ev.kind === "kot") {
    parts.push(ev.tableId, ev.customerName, ev.staff, ev.punchedBy, ...(ev.items || []).map((it) => it.n));
  } else if (ev.kind === "void") {
    parts.push(ev.tableId, ev.customerName, ev.customerPhone, ev.by, ...(ev.voided || []).map((v) => v.n));
  } else if (ev.kind === "override") {
    parts.push(ev.tableId, ev.by, ev.overrideKind);
  } else if (ev.kind === "silent-edit") {
    parts.push(ev.tableId, ev.customerName, ev.by, ...(ev.removed || []).map((v) => v.n));
  }
  return parts.filter(Boolean).join(" ").toLowerCase();
}

/** Map a raw payment-method token to a human label. Combined modes like
 *  "wallet+upi" are split on "+" and each part rendered separately. */
const prettyPayMode = (raw: string | undefined): string => {
  const s = (raw || "").trim().toLowerCase();
  if (!s) return "";
  const one = (t0: string): string => {
    const t = t0.replace(/^split:/, "").trim();
    if (!t) return "";
    if (t.includes("swiggy")) return "Swiggy";
    if (t.includes("zomato") || t.includes("district")) return "Zomato";
    if (t.includes("eazy")) return "EazyDiner";
    if (t.includes("magic")) return "Magicpin";
    if (t === "cash") return "Cash";
    if (t === "card") return "Card";
    if (t === "upi") return "UPI";
    if (t === "wallet" || t === "prepaid") return "Wallet (prepaid)";
    if (t === "aggregator") return "Aggregator";
    if (t === "complimentary" || t === "comp") return "Complimentary";
    if (t === "waived") return "Waived";
    if (t.includes("due") || t.includes("salary")) return "Bill Due";
    if (t === "online") return "Online";
    if (t === "other") return "Other";
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  const parts = s.split("+").map(one).filter(Boolean);
  return parts.length ? parts.join(" + ") : "Unspecified";
};

/** Per-mode column keys for the CSV invoice register. */
const BILL_MODE_COLS = ["Cash", "Card", "UPI", "Prepaid", "Swiggy", "Zomato", "EazyDiner", "Magicpin", "Bill Due"] as const;
type BillModeCol = typeof BILL_MODE_COLS[number];
const singleModeCol = (raw: string): BillModeCol | null => {
  const m = (raw || "").toLowerCase().replace(/^split:/, "").trim();
  if (m === "cash") return "Cash";
  if (m === "card") return "Card";
  if (m === "upi" || m === "online" || m.includes("razorpay")) return "UPI";
  if (m === "wallet" || m === "prepaid") return "Prepaid";
  if (m.includes("swiggy")) return "Swiggy";
  if (m.includes("zomato") || m.includes("district")) return "Zomato";
  if (m.includes("eazy")) return "EazyDiner";
  if (m.includes("magic")) return "Magicpin";
  if (m.includes("due") || m.includes("salary")) return "Bill Due";
  return null;
};

export default function AuditPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("tonight");
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<AuditEvent | null>(null);
  const [search, setSearch] = useState("");
  // 📅 Download date range — defaults to tonight's operational night. Picking
  // wider dates pulls that exact range from the permanent cloud log.
  const todayNight = useMemo(() => getOperationalNightStr(), []);
  const [dlFrom, setDlFrom] = useState(todayNight);
  const [dlTo, setDlTo] = useState(todayNight);
  const [downloading, setDownloading] = useState(false);
  // Past-bill loader — fills extraEvents (shown when search is active, no time gate)
  const [extraEvents, setExtraEvents] = useState<AuditEvent[]>([]);
  const [pastFrom, setPastFrom] = useState("");
  const [pastTo, setPastTo] = useState("");
  const [pastLoading, setPastLoading] = useState(false);

  const load = async () => {
    setLoading(true); setError("");
    try {
      const nightStartMs = operationalNightStartMs();
      const [bills, kots, reservationEvents, kotResult] = await Promise.all([
        getRecentBillPrints(500),
        getRecentKotPrints(300),
        fetchRecentReservationAuditEvents(),
        // posKOTs is the authoritative source for tenders/paymentMethod — it is written
        // at print time by printBill() with the exact cash/UPI/card/split breakdown.
        // Covers and tableReservations often only carry paymentMode (no tenders array).
        getBillKotPrintsByRange(nightStartMs, Date.now() + 86_400_000).catch(() => ({ bills: [] as Awaited<ReturnType<typeof getBillKotPrintsByRange>>["bills"] })),
      ]);

      // Index posKOTs bills by HOD invoice number for O(1) enrichment.
      const kotByInv = new Map<string, typeof kotResult.bills[0]>();
      for (const kb of kotResult.bills) {
        if (kb.billNumber) kotByInv.set(kb.billNumber, kb);
      }

      const out: AuditEvent[] = [];
      // Track which HOD invoice numbers are already represented (for posKOTs-only supplement below).
      const seenInv = new Set<string>();

      for (const b of bills) {
        const inv = b.invoiceNumber || b.billNumber || "";
        if (inv) seenInv.add(inv);

        // Enrich with posKOTs data when the cover/reservation doc didn't save tenders.
        // posKOTs always has tenders[] written at bill-print time (multi-tender splits included).
        const kb = inv ? kotByInv.get(inv) : undefined;
        const enrichedTenders =
          b.tenders && b.tenders.length > 0 ? b.tenders
          : kb?.tenders && kb.tenders.length > 0 ? kb.tenders
          : undefined;
        const enrichedRow: BillAuditRow = {
          ...b,
          paymentMethod: b.paymentMethod || kb?.paymentMethod || "",
          tenders: enrichedTenders,
        };
        out.push({ kind: "bill", at: b.at, row: enrichedRow, tenders: enrichedTenders });
      }

      // ── posKOTs supplement ──────────────────────────────────────────────────
      // Bills that exist in posKOTs but have no matching cover/reservation print log
      // (e.g. a bill printed against a proxy table or a fresh cover without a log entry).
      // Same filter logic as the Sales Report's posKOTs fallback so both show the same set.
      const isNcPm = (pm: string): boolean => {
        const t = (pm || "").toLowerCase().replace(/[\s_]/g, "");
        return t === "nccomp" || (t.startsWith("nc") && t.includes("comp")) ||
          t === "complimentary" || t.startsWith("complimentary") ||
          t.startsWith("ladiesfree") || t === "owner" || t.startsWith("owner") || t === "waived";
      };
      for (const kb of kotResult.bills) {
        if (kb.isDuplicate) continue;
        if (!kb.billNumber || !/^HOD\d+/.test(kb.billNumber)) continue;
        if (seenInv.has(kb.billNumber)) continue;
        if (isNcPm(kb.paymentMethod)) continue;
        if ((kb.total || 0) <= 0) continue;
        seenInv.add(kb.billNumber);
        const syntheticRow: BillAuditRow = {
          at: kb.at, source: "table", docId: kb.billNumber,
          ref: kb.tableId?.toUpperCase() || "", customerName: kb.customerName || "",
          by: kb.staff, total: kb.total, itemCount: (kb.items || []).length,
          isDuplicate: false, billNumber: kb.billNumber, invoiceNumber: kb.billNumber,
          printIndex: 1,
          items: kb.items as HodOrderItem[],
          subtotal: kb.subtotal || 0, discount: kb.discount || 0,
          serviceCharge: kb.serviceCharge || 0,
          tax: (kb.cgst || 0) + (kb.sgst || 0),
          captain: kb.staff, paymentMethod: kb.paymentMethod,
          tenders: kb.tenders,
        };
        out.push({ kind: "bill", at: kb.at, row: syntheticRow, tenders: kb.tenders });
      }
      // ── end posKOTs supplement ──────────────────────────────────────────────

      for (const k of kots) {
        out.push({
          kind: "kot",
          at: k.createdAt ? new Date(k.createdAt).toISOString() : new Date().toISOString(),
          id: k.id, tableId: k.tableId, staff: k.staff, roundNum: k.roundNum,
          itemCount: k.itemCount, roundTotal: k.roundTotal,
          destinations: k.destinations, isDuplicate: k.isDuplicate,
          customerName: k.customerName, items: k.items, punchedBy: k.punchedBy,
        });
      }
      out.push(...reservationEvents);
      out.sort((a, b) => (a.at < b.at ? 1 : -1));
      setEvents(out);
    } catch (e: any) { setError(e?.message || String(e)); }
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const loadPast = async () => {
    if (!pastFrom) { alert("Pick a From date first."); return; }
    setPastLoading(true);
    try {
      const start = nightStartMsOf(pastFrom);
      const end = nightStartMsOf(pastTo || pastFrom) + 86_400_000 - 1;
      const { bills } = await getBillKotPrintsByRange(start, end);
      const money = (n: number) => Math.round(n * 100) / 100;
      // 🛡 2026-07-09 — posKOTs may contain TWO entries for the same bill when
      // the NC-comp settle fires a second printBill() call (initial print + the
      // ₹0 NC receipt). De-dup by base bill ref + tableId + operational night
      // (7AM IST boundary), keeping the LATEST entry and carrying over any
      // NC/comp paymentMethod so the Bill tab filter can exclude it correctly.
      const _brf = (bn: string) => bn.replace(/-\d+$/, "");
      const _opn = (at: string) =>
        new Date(new Date(at).getTime() - 7 * 3600_000)
          .toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      type RBill = typeof bills[number];
      const _byRef = new Map<string, RBill>();
      for (const b of bills) {
        const key = b.billNumber
          ? `${_brf(b.billNumber)}|${b.tableId}|${_opn(b.at)}`
          : `__${b.tableId}__${b.at}`;
        const ex = _byRef.get(key);
        if (!ex) {
          _byRef.set(key, b);
        } else {
          // Keep the later print; inherit NC/comp paymentMethod whichever entry has it
          const pm = b.paymentMethod || ex.paymentMethod;
          const latest = b.at > ex.at ? b : ex;
          _byRef.set(key, { ...latest, paymentMethod: pm });
        }
      }
      const deduped = Array.from(_byRef.values());
      const loaded: AuditEvent[] = deduped.map((b) => ({
        kind: "bill" as const,
        at: b.at,
        tenders: b.tenders,
        row: {
          at: b.at, source: "table" as const, docId: b.billNumber,
          ref: b.tableId, customerName: b.customerName,
          by: b.staff, total: money(b.total), itemCount: b.items.length,
          isDuplicate: b.isDuplicate, billNumber: b.billNumber,
          invoiceNumber: b.billNumber, printIndex: 1,
          items: b.items as import("@/lib/firestore-hod").HodOrderItem[],
          subtotal: money(b.subtotal), discount: money(b.discount),
          serviceCharge: money(b.serviceCharge),
          tax: money((b.cgst || 0) + (b.sgst || 0)),
          captain: b.staff, paymentMethod: b.paymentMethod,
        },
      }));
      setExtraEvents(loaded);
      if (loaded.length === 0) alert("No bills found in that date range.");
    } catch (e: any) {
      alert("Could not load past bills: " + (e?.message || String(e)));
    }
    setPastLoading(false);
  };

  // 🌙 Tonight tab = events since 7 AM IST. Past-loaded bills (extraEvents) are
  // shown below tonight when a search term is active — no time gate so any bill
  // number from any date can be found here without downloading a CSV.
  const nightStart = operationalNightStartMs();
  // 🛡 2026-07-09 — NC/owner/comp bill prints are NOT real GST bills.
  // Exclude them from the Bills tab and count; they live in the NC Register.
  const isNcBillPm = (pm: string): boolean => {
    const t = (pm || "").toLowerCase().replace(/[\s_]/g, "");
    return (
      t === "nccomp" || (t.startsWith("nc") && t.includes("comp")) ||
      t === "complimentary" || t.startsWith("complimentary") ||
      t.startsWith("ladiesfree") || t === "ladiesfreedrinks" ||
      t === "owner" || t.startsWith("owner") ||
      t === "waived"
    );
  };
  const isRealBill = (ev: AuditEvent) =>
    ev.kind === "bill" && !isNcBillPm((ev.row as { paymentMethod?: string }).paymentMethod || "");

  const isTonight = (ev: AuditEvent) => new Date(ev.at).getTime() >= nightStart;
  const q = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    const tonightFiltered = events.filter((ev) => {
      if (new Date(ev.at).getTime() < nightStart) return false;
      let tabOk: boolean;
      // NC comp / owner / ladies / waived bills are invisible in all tabs —
      // they live in the NC Register, not the Audit bill feed.
      if (ev.kind === "bill" && isNcBillPm((ev.row as { paymentMethod?: string }).paymentMethod || "")) return false;
      if (filter === "tonight") tabOk = true;
      else if (filter === "duplicates") tabOk = (ev.kind === "bill" && !isNcBillPm(ev.row.paymentMethod) && ev.row.isDuplicate) || (ev.kind === "kot" && ev.isDuplicate);
      else if (filter === "voids") tabOk = ev.kind === "void";
      else if (filter === "overrides") tabOk = ev.kind === "override";
      else if (filter === "kots") tabOk = ev.kind === "kot";
      else if (filter === "bills") tabOk = isRealBill(ev);
      else if (filter === "silent-edits") tabOk = ev.kind === "silent-edit";
      else tabOk = true;
      if (!tabOk) return false;
      if (q && !auditSearchText(ev).includes(q)) return false;
      return true;
    });
    // Past-loaded bills: shown alongside tonight's live feed so any bill from
    // any date can be found without downloading a CSV. IMPORTANT: exclude any
    // extraEvent whose timestamp falls inside tonight's window — those bills
    // are already captured by the live feed (tonightFiltered) and showing them
    // again creates duplicates for users who loaded a date range that includes
    // today (e.g. the posKOTs initial-print entry + NC comp receipt posKOT
    // both appear in extraEvents but are already in tonightFiltered via the
    // tableReservations billPrintLog path).
    const extraFiltered = extraEvents.length > 0
      ? extraEvents.filter((ev) => {
          // Drop anything inside tonight's window — live feed already has it.
          if (new Date(ev.at).getTime() >= nightStart) return false;
          // Apply the same tab filters as tonightFiltered so past-loaded bills
          // respect the Bills / Duplicates tab (NC comp, owner, etc. excluded).
          if (filter === "bills" && !isRealBill(ev)) return false;
          if (filter === "duplicates") {
            const pm = ev.kind === "bill" ? (ev.row as { paymentMethod?: string }).paymentMethod || "" : "";
            if (!(ev.kind === "bill" && !isNcBillPm(pm) && ev.row.isDuplicate)) return false;
          }
          return !q || auditSearchText(ev).includes(q);
        })
      : [];
    return [...tonightFiltered, ...extraFiltered].sort((a, b) => (a.at < b.at ? 1 : -1));
  }, [events, extraEvents, filter, nightStart, q]);

  const tonightEvents = events.filter(isTonight);
  const counts = {
    tonight: tonightEvents.length,
    duplicates: tonightEvents.filter((e) => (e.kind === "bill" && !isNcBillPm(e.row.paymentMethod) && e.row.isDuplicate) || (e.kind === "kot" && e.isDuplicate)).length,
    voids: tonightEvents.filter((e) => e.kind === "void").length,
    overrides: tonightEvents.filter((e) => e.kind === "override").length,
    kots: tonightEvents.filter((e) => e.kind === "kot").length,
    bills: tonightEvents.filter(isRealBill).length,
    silentEdits: tonightEvents.filter((e) => e.kind === "silent-edit").length,
  };
  const nightLabel = new Date(nightStart).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short" });

  const fmt = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  };

  // ── Download KOTs + Bills as CSV for ANY date range the owner picks. Pulls
  //    the exact range from the permanent posKOTs cloud log (a real read, only on
  //    tap — never a listener). Every row carries its own IST Date + Time so the
  //    owner can sort/filter by any single day in Excel. ──
  // 07:00 IST (operational-night start) on the morning of YYYY-MM-DD = 01:30 UTC.
  const nightStartMsOf = (ymd: string) => Date.parse(`${ymd}T01:30:00Z`);

  const downloadCsv = async () => {
    if (downloading) return;
    const start = nightStartMsOf(dlFrom);
    // End = last millisecond BEFORE 07:00 IST the morning after `to`, so a print at
    // exactly the next night's 7 AM is NOT pulled into this night (exclusive boundary).
    const end = nightStartMsOf(dlTo) + 86_400_000 - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      alert("Please pick a valid date range — 'To' must be on or after 'From'."); return;
    }
    const nights = Math.round((end + 1 - start) / 86_400_000);
    if (nights > 7 && !window.confirm(
      `This will download ${nights} nights of bills + KOTs straight from the cloud.\n\n` +
      `Bigger ranges read more data (a small cost). Pick the smallest range you need.\n\nContinue?`
    )) return;

    setDownloading(true);
    try {
      const [{ bills, kots }, ncRows] = await Promise.all([
        getBillKotPrintsByRange(start, end),
        fetchNcForRange(dlFrom, dlTo).catch(() => [] as BillDueDoc[]),
      ]);

      // 🆕 2026-07-15 (CA reconciliation, Jul-14 night: Prepaid ₹123,896 vs door
      // ₹123,500) — the HODENT "Prepaid = total − tenders" INFERENCE can overstate
      // the wallet portion: cumulative bar bills only carry the LAST round's tender,
      // while earlier rounds' fresh money is logged on the cover doc as *_direct
      // transactions ("Direct payment on bill"). Jul-14: ₹4,919 of real Cash/UPI/Card
      // landed in Prepaid this way. Fix: fetch the range's covers and CAP each bill's
      // inferred Prepaid at the cover's ACTUAL bar-wallet spend, reallocating the
      // residual to the direct tenders recorded on the cover (by method). FAIL-OPEN:
      // any fetch error or missing cover → old inference, byte-identical output.
      // Grand totals / GST / taxable are untouched — only the mode-column split.
      type CoverPayInfo = { barWalletSpend: number; directByMethod: Record<string, number> };
      const coverPayByRef = new Map<string, CoverPayInfo>();
      try {
        const csnap = await getDocs(query(
          collection(db, "covers"),
          where("date", ">=", dlFrom), where("date", "<=", dlTo),
        ));
        csnap.forEach((doc) => {
          const c = doc.data() as Record<string, unknown>;
          const ref = String(c.ref || "").toUpperCase();
          if (!/^HODENT/.test(ref)) return;
          const txs = Array.isArray(c.transactions) ? (c.transactions as Array<Record<string, unknown>>) : [];
          let tableRedeemed = 0;
          let directVoided = 0;
          const directByMethod: Record<string, number> = {};
          for (const t of txs) {
            const ty = String(t?.type || "");
            const amt = Number(t?.amount) || 0;
            if (ty === "table-redemption") tableRedeemed += amt;
            else if (ty === "table-redemption-undo") tableRedeemed = Math.max(0, tableRedeemed - amt);
            else if (ty === "void-direct-refund") directVoided += amt;
            else if (ty === "split_direct") {
              const sp = (t?.split || {}) as Record<string, unknown>;
              for (const meth of ["cash", "upi", "card"]) {
                const v = Number(sp[meth]) || 0;
                if (v > 0) directByMethod[meth] = (directByMethod[meth] || 0) + v;
              }
            } else {
              const m = ty.match(/^(cash|upi|card)_direct$/);
              if (m) directByMethod[m[1]] = (directByMethod[m[1]] || 0) + amt;
            }
          }
          // Voided direct payments were physically handed back — net them out
          // proportionally across methods (the void tx carries no method split).
          if (directVoided > 0) {
            const dTot = Object.values(directByMethod).reduce((s, v) => s + v, 0);
            if (dTot > 0) {
              const factor = Math.max(0, dTot - directVoided) / dTot;
              for (const k of Object.keys(directByMethod)) {
                directByMethod[k] = Math.round(directByMethod[k] * factor * 100) / 100;
              }
            }
          }
          const used = Number(c.coverUsed) ||
            Math.max(0, (Number(c.coverActivated) || 0) - (Number(c.coverBalance) || 0));
          const prev = coverPayByRef.get(ref) || { barWalletSpend: 0, directByMethod: {} };
          prev.barWalletSpend += Math.max(0, used - tableRedeemed);
          for (const [k, v] of Object.entries(directByMethod)) {
            prev.directByMethod[k] = (prev.directByMethod[k] || 0) + v;
          }
          coverPayByRef.set(ref, prev);
        });
      } catch {
        // fail-open — inference proceeds uncapped exactly as before
      }
      const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const row = (cells: unknown[]) => cells.map(esc).join(",");
      const r2 = (n: number) => Math.round(n * 100) / 100; // 2-decimal rupees
      const dt = (iso: string): [string, string] => {
        const d = new Date(iso);
        const date = d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); // YYYY-MM-DD
        const time = d.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour12: false });
        return [date, time];
      };
      // GST back-calculation — must mirror the bill engine (computeHodBreakdown):
      //   gstBase = (food + non-alcoholic) + serviceCharge   ← alcohol is EXEMPT,
      //   but service charge IS taxed. GST = gstBase × 5% (CGST 2.5 + SGST 2.5).
      // So the value GST was actually charged on = (CGST+SGST)/5% = gstBase, and
      // that is the legal "Taxable Value @5%" for GSTR (it already includes SC).
      // The alcohol/exempt supply = net item value − the taxable food/soft items
      //   = (subtotal − discount) − (gstBase − serviceCharge).
      // These columns reconcile exactly:
      //   Taxable@5% + Exempt + CGST + SGST + RoundOff = Invoice Total.
      const gstBreakup = (b: { subtotal: number; discount: number; serviceCharge: number; cgst: number; sgst: number }) => {
        const gst = (b.cgst || 0) + (b.sgst || 0);
        const taxableValue = gst > 0 ? r2(gst / 0.05) : 0;          // = gstBase (incl. SC)
        const net = Math.max(0, (b.subtotal || 0) - (b.discount || 0));
        const taxableItemsExclSc = Math.max(0, taxableValue - (b.serviceCharge || 0));
        const exempt = Math.max(0, r2(net - taxableItemsExclSc));   // alcohol / non-GST supply
        return { gst, taxableValue, exempt };
      };

      // De-duplicate reprints: a bill ref prints "REF-1" (original) and "REF-2"
      // (reprint, often after a discount). For GST the FINAL print of each ref is
      // the real invoice. Group by ref base (strip trailing -N) + table + the
      // operational night (7AM IST) so reprints (seconds apart, same club night,
      // even across midnight) merge but two genuine bills that ever share a base
      // ref on different nights/tables never collapse.
      // Keep the latest print as the invoice; earlier prints are excluded reprints.
      const baseRef = (bn: string) => bn.replace(/-\d+$/, "");
      // Operational-night string (7AM IST boundary) for a given epoch-ms — same
      // rule as getOperationalNightStr() but for an arbitrary bill time, so a
      // reprint at 23:59 and 00:05 of the SAME club night share a key and merge.
      const opNight = (at: string) =>
        new Date(new Date(at).getTime() - 7 * 60 * 60 * 1000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      const finalByRef = new Map<string, typeof bills[number]>();
      for (const b of bills) {
        const night = opNight(b.at);
        const key = b.billNumber ? `${baseRef(b.billNumber)}|${b.tableId}|${night}` : `__${b.tableId}__${b.at}`;
        const ex = finalByRef.get(key);
        if (!ex || b.at > ex.at) {
          // 🛡 2026-07-09 — preserve the settled entry's paymentMethod on duplicate
          // reprints. When a different captain reprints an already-settled bill, the
          // BillView initialises paymentMethod to "cash" (the UI default), so the
          // reprint posKOT lands with paymentMethod="cash" even if the original was
          // settled as "OWNER — OWED" / "NC COMP" / etc.  Taking the later entry
          // verbatim would overwrite the real settlement method and let the bill slip
          // through the isNcExclude check into the GST register.
          // Rule: if the new entry is a duplicate-flagged print AND the prior entry
          // carries a paymentMethod, keep the prior paymentMethod (settlement is
          // immutable after the fact; only the paper copy is re-issued).
          const inheritedPm = (b.isDuplicate && ex?.paymentMethod && !b.paymentMethod)
            ? ex.paymentMethod
            : b.paymentMethod;
          finalByRef.set(key, { ...b, paymentMethod: inheritedPm });
        }
      }

      // ── SECONDARY PASS: remove NC/comp/owners/ladies from GST register ──────
      // These bills must NOT appear in the Tax Invoice Register — nothing was
      // collected, no GST is due. They go to the NC Register (Section 4).
      //
      // Step 1: when a captain settles as NC comp AFTER already printing a
      //   numbered preview bill, a fire-and-forget printBill fires WITHOUT a bill
      //   number. The original preview (with the number, paymentMethod null) and
      //   the ₹0 NC comp receipt are both in posKOTs. Delete both.
      // Step 2: filter out any remaining NC/comp/ladies/owners by payment method
      //   (bar-mode NC comp, NC ladies, owners — these are standalone posKOTs
      //   records with no prior numbered print to match against).
      const isNcCompReceipt = (pm: string, total: number) =>
        total === 0 &&
        ((pm || "").toLowerCase().replace(/[\s_]/g, "").includes("nc") ||
         (pm || "").toLowerCase().includes("comp") ||
         (pm || "").toLowerCase() === "waived" ||
         (pm || "").toLowerCase().includes("complimentary"));

      for (const b of bills) {
        if (b.billNumber || !isNcCompReceipt(b.paymentMethod, b.total)) continue;
        const night = opNight(b.at);
        const ncKey = `__${b.tableId}__${b.at}`;
        for (const [key, inv] of finalByRef.entries()) {
          if (inv.tableId === b.tableId && opNight(inv.at) === night && inv.billNumber) {
            // Original preview print belonged to a comped table — exclude it
            // entirely (no money collected, no GST due) and drop the ₹0 receipt.
            finalByRef.delete(key);
            finalByRef.delete(ncKey);
            break;
          }
        }
        // If unmatched (no prior numbered print), the Step-2 filter below
        // will also catch it via paymentMethod check.
      }

      // Step 2 — exclude any remaining NC/comp/ladies/owners entries.
      // Covers: bar NC comp ("COMPLIMENTARY"), NC ladies ("LADIES FREE DRINKS"),
      // bar/captain owners ("OWNER — OWED", "owner"), captain NC comp ("NC COMP",
      // "nc_comp"), and waived bills.
      const isNcExclude = (pm: string): boolean => {
        const t = (pm || "").toLowerCase().replace(/[\s_]/g, "");
        return (
          t === "nccomp" || t.startsWith("nc") && t.includes("comp") ||
          t === "complimentary" || t.startsWith("complimentary") ||
          t.startsWith("ladiesfree") || t === "ladiesfreedrinks" ||
          t === "owner" || t.startsWith("owner") ||
          t === "waived"
        );
      };
      for (const [key, b] of finalByRef.entries()) {
        if (isNcExclude(b.paymentMethod)) finalByRef.delete(key);
      }
      // Also exclude any ₹0 bill (NC comp that slipped through the paymentMethod filter —
      // zero total means nothing was collected, no GST is due).
      for (const [key, b] of finalByRef.entries()) {
        if ((b.total || 0) <= 0) finalByRef.delete(key);
      }
      // Defence-in-depth: any bill from the NC bar tab (tableId = "NC") that has
      // zero GST is a comp / ladies / owner bill regardless of paymentMethod string.
      // NC Bill Due is the ONLY NC-tableId bill that carries real GST — it stays.
      // This catches old records where paymentMethod was missing or mis-spelled.
      for (const [key, b] of finalByRef.entries()) {
        if (
          (b.tableId || "").toUpperCase() === "NC" &&
          (b.cgst || 0) === 0 && (b.sgst || 0) === 0
        ) finalByRef.delete(key);
      }

      // 🆕 2026-07-12 (owner audit, Jul-11 night) — Step 3: NC CROSS-REFERENCE.
      // A captain can PRINT a numbered bill first and settle the table as
      // NC COMP / owners MINUTES LATER. The numbered preview print stays in
      // posKOTs with paymentMethod = null, so Steps 1–2 miss it and it lands
      // in the register as "Unknown (check records)" — inflating GST on money
      // that was never collected (Jul-11: 11 comp bills, ~₹6.6k).
      // The authoritative record of that settlement is the billDue NC row
      // (kind comp/ladies/owner) — cross-reference by operationalNight +
      // normalised customer name and drop the orphaned print.
      // FAIL-SAFE: only bills with NO recorded tender are eligible — a bill
      // with real money recorded (any paymentMethod or tenders[]) is NEVER
      // dropped, even if the customer name coincides with an NC row.
      const normName = (s: string) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const ncNightNames = new Set<string>();
      // 🆕 2026-07-12b — DETERMINISTIC join (primary): NC rows written by the
      // captain settle paths now record the EXACT GST invoice number of the
      // numbered bill that was printed before the table was comped
      // (sourceInvoiceNumber / sourceInvoiceNumbers[]). An exact number match is
      // authoritative — the stamp is only ever written by the NC settlement of
      // that same table — so it drops the print regardless of name spelling.
      const ncSourceInvoices = new Set<string>();
      for (const r of ncRows || []) {
        if (r.kind !== "comp" && r.kind !== "ladies" && r.kind !== "owner") continue;
        const nm = normName(r.customerName);
        if (nm && r.operationalNight) ncNightNames.add(`${r.operationalNight}|${nm}`);
        if (r.sourceInvoiceNumber) {
          ncSourceInvoices.add(String(r.sourceInvoiceNumber));
          ncSourceInvoices.add(baseRef(String(r.sourceInvoiceNumber)));
        }
        for (const s of r.sourceInvoiceNumbers || []) if (s) {
          ncSourceInvoices.add(String(s));
          ncSourceInvoices.add(baseRef(String(s)));
        }
      }
      let ncCrossRefCount = 0;
      for (const [key, b] of finalByRef.entries()) {
        // MONEY-SAFETY GATE (applies to BOTH matches below): a bill with real
        // money recorded (any paymentMethod or tenders[]) is NEVER dropped —
        // even if an NC row points at its invoice number. If the data ever
        // contradicts itself (stale/mis-bound stamp), the bill STAYS in the
        // register; over-reporting GST is recoverable, hiding a sale is not.
        const hasTender = Boolean(b.paymentMethod) || (b.tenders && b.tenders.length > 0);
        if (hasTender) continue;
        // Primary: exact invoice-number match against the NC settlement stamp.
        // Modern prints carry the HOD serial as billNumber (resolveTableInvoice-
        // Number returns invoiceNumber as billNumber); legacy refs get "-N"
        // suffixes, so match on the base ref too.
        const inv = b.billNumber || "";
        if (inv && (ncSourceInvoices.has(inv) || ncSourceInvoices.has(baseRef(inv)))) {
          finalByRef.delete(key);
          ncCrossRefCount++;
          continue;
        }
        // Fallback: night + normalised-name match (weaker key — same fail-safe).
        const nm = normName(b.customerName);
        if (nm && ncNightNames.has(`${opNight(b.at)}|${nm}`)) {
          finalByRef.delete(key);
          ncCrossRefCount++;
        }
      }

      const invoices = Array.from(finalByRef.values()).sort((a, b) => (a.at > b.at ? 1 : -1));
      const reprintCount = bills.length - invoices.length;

      const L: string[] = [];
      L.push("HOUSE OF DOPAMINE — GST REPORT (Bills + KOTs)");
      L.push(row(["Supplier GSTIN", bills.find((b) => b.gstin)?.gstin || "29AARFH2309E1ZC"]));
      L.push(row(["Period (club nights)", `${dlFrom} to ${dlTo}`, "A club night = 7 AM to next 7 AM"]));
      L.push(row(["Generated", new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })]));
      L.push("");
      L.push("THIS FILE HAS 4 PARTS:");
      L.push("1) TAX INVOICE REGISTER = your actual GST bills (use this for GST filing). Reprints removed. NC/comp/ladies/owners EXCLUDED.");
      L.push("2) BILL ITEMS = the dishes/drinks on each bill (where the bill saved its items).");
      L.push("3) KOT REGISTER = kitchen/bar order tickets. These are NOT tax bills — operational only.");
      L.push("4) NC REGISTER = all complimentary / ladies / owners NC tabs. Nothing collected — no GST. Internal audit trail only.");
      L.push("Note: alcohol is OUTSIDE GST (state excise). GST 5% (CGST 2.5% + SGST 2.5%) applies to food only.");
      L.push("");

      // ── GST SUMMARY (over final invoices only) ──
      const emptyModes = (): Record<BillModeCol, number> =>
        Object.fromEntries(BILL_MODE_COLS.map((k) => [k, 0])) as Record<BillModeCol, number>;

      // Fills per-mode amounts for one bill.
      // For wallet covers (HODENT* tableId), the cover-balance portion = total − sum(tenders)
      // is added to Prepaid, because the cover-balance deduction happens on the cover doc
      // itself and is never written as a tender entry.
      const fillModeAmts = (b: (typeof invoices)[number]): { modeAmts: Record<BillModeCol, number>; walletAdded: number } => {
        const modeAmts = emptyModes();
        const isWalletCover = /^HODENT/i.test(b.tableId || "");
        if (b.tenders && b.tenders.length > 0) {
          for (const t of b.tenders) {
            const col = singleModeCol(t.method);
            if (col) modeAmts[col] = Math.round(((modeAmts[col] || 0) + t.amount) * 100) / 100;
          }
        } else if (b.paymentMethod) {
          const col = singleModeCol(b.paymentMethod);
          if (col) modeAmts[col] = b.total;
        }
        let walletAdded = 0;
        if (isWalletCover) {
          const tenderedSum = BILL_MODE_COLS.reduce((s, c) => s + (modeAmts[c] || 0), 0);
          const walletPortion = Math.round((b.total - tenderedSum) * 100) / 100;
          if (walletPortion > 0.5) {
            // 🆕 2026-07-15 — cap the inferred wallet portion at the cover's ACTUAL
            // bar-wallet spend; reallocate the residual to the *_direct tenders
            // recorded on the cover (minus what the bill's own tenders already
            // cover per method). Any still-unmatched residual stays in Prepaid so
            // the row always sums to the invoice total. No cover data → uncapped
            // (legacy behaviour).
            let wallet = walletPortion;
            const info = coverPayByRef.get((b.tableId || "").toUpperCase());
            if (info) {
              wallet = Math.min(wallet, r2(Math.max(0, info.barWalletSpend)));
              let residual = r2(walletPortion - wallet);
              if (residual > 0.5) {
                const methodCol: Array<[string, BillModeCol]> = [["cash", "Cash"], ["upi", "UPI"], ["card", "Card"]];
                for (const [meth, col] of methodCol) {
                  if (residual <= 0.5) break;
                  const already = modeAmts[col] || 0;
                  const avail = Math.max(0, (info.directByMethod[meth] || 0) - already);
                  const take = Math.min(avail, residual);
                  if (take > 0.5) {
                    modeAmts[col] = r2(already + take);
                    residual = r2(residual - take);
                  }
                }
                if (residual > 0.5) wallet = r2(wallet + residual);
              }
            }
            if (wallet > 0.5) {
              modeAmts["Prepaid"] = r2((modeAmts["Prepaid"] || 0) + wallet);
              walletAdded = wallet;
            }
          }
        }
        return { modeAmts, walletAdded };
      };

      const sum = invoices.reduce((a, b) => {
        const g = gstBreakup(b);
        a.subtotal += b.subtotal; a.discount += b.discount; a.sc += b.serviceCharge;
        a.cgst += b.cgst; a.sgst += b.sgst; a.taxable += g.taxableValue; a.exempt += g.exempt;
        a.roundOff += b.roundOff; a.total += b.total;
        const { modeAmts } = fillModeAmts(b);
        for (const col of BILL_MODE_COLS) {
          a.byMode[col] = (a.byMode[col] || 0) + (modeAmts[col] || 0);
        }
        return a;
      }, { subtotal: 0, discount: 0, sc: 0, cgst: 0, sgst: 0, taxable: 0, exempt: 0, roundOff: 0, total: 0, byMode: emptyModes() });
      L.push("=== GST SUMMARY (final invoices only) ===");
      L.push(row(["Number of invoices", invoices.length]));
      L.push(row(["Taxable value @5% (food + soft drinks + service charge)", r2(sum.taxable)]));
      L.push(row(["CGST (2.5%)", r2(sum.cgst)]));
      L.push(row(["SGST (2.5%)", r2(sum.sgst)]));
      L.push(row(["Total GST", r2(sum.cgst + sum.sgst)]));
      L.push(row(["Non-GST / exempt value (alcohol)", r2(sum.exempt)]));
      L.push(row(["Round off", r2(sum.roundOff)]));
      L.push(row(["GRAND TOTAL COLLECTED", r2(sum.total)]));
      L.push(row(["(of which service charge, already inside taxable value)", r2(sum.sc)]));
      L.push(row(["(of which discount given off item value)", r2(sum.discount)]));
      L.push("Check: Taxable@5% + Exempt + CGST + SGST + Round off = Grand Total.");
      L.push("");
      L.push("Collected by payment mode (HODENT wallet covers: Prepaid = the cover balance ACTUALLY spent at the bar, verified against the cover record; fresh Cash/UPI/Card — including per-round direct payments — go to their own columns):");
      for (const col of BILL_MODE_COLS) {
        if (sum.byMode[col]) L.push(row([col, r2(sum.byMode[col])]));
      }
      L.push("");

      // ── SECTION 1: TAX INVOICE REGISTER ──
      // 🆕 2026-07-03 (Khushi — "Cashier says Captain but we have no staff named
      // Captain"): bills printed before the login-name fix were stamped with the
      // generic placeholder literal. DISPLAY-only healing: when the bill's staff
      // is a generic literal, substitute the latest NON-generic KOT puncher for
      // the SAME table at-or-before the bill time (same range fetch — zero new
      // reads). Falls back to the stored value if no real name is found.
      const GENERIC_STAFF = /^(captain|staff|admin|customer|guest|bar|bartender|cashier)$/i;
      const cashierOf = (b: (typeof invoices)[number]): string => {
        const s = (b.staff || "").trim();
        if (s && !GENERIC_STAFF.test(s)) return s;
        let best = ""; let bestAt = "";
        for (const k of kots) {
          if (k.tableId !== b.tableId || k.at > b.at) continue;
          const who =
            k.punchedBy && !GENERIC_STAFF.test(k.punchedBy.trim()) ? k.punchedBy :
            k.staff && !GENERIC_STAFF.test(k.staff.trim()) ? k.staff : "";
          if (!who) continue;
          if (!bestAt || k.at >= bestAt) { best = who; bestAt = k.at; }
        }
        return best || s;
      };
      // Payment label — reflects all funds received, including cover-balance portion.
      // For HODENT covers where the wallet portion was inferred (not stored as a tender),
      // the label is updated to "Wallet (prepaid) + <method>" so the Payment column
      // matches the mode columns.
      const billPayLabel = (b: (typeof invoices)[number], walletAdded: number): string => {
        const base = (() => {
          if (b.paymentMethod) return prettyPayMode(b.paymentMethod) || "Unknown";
          if (b.tenders && b.tenders.length > 0) {
            const parts = b.tenders.map((t) => prettyPayMode(t.method)).filter(Boolean);
            if (parts.length) return parts.join(" + ");
          }
          return "";
        })();
        if (walletAdded > 0 && !/wallet|prepaid/i.test(base)) {
          return base && base !== "Unknown" ? `Wallet (prepaid) + ${base}` : "Wallet (prepaid)";
        }
        return base || "Unknown (check records)";
      };

      L.push("=== 1) TAX INVOICE REGISTER (GST bills — reprints removed) ===");
      L.push("Each row reconciles: Taxable@5% + Exempt + CGST + SGST + Round Off = INVOICE TOTAL. Taxable@5% already includes service charge (GST is charged on it). Alcohol is exempt.");
      L.push("Payment mode columns: simple bills have the full amount in one column. HODENT cover bills: Prepaid = cover balance actually spent at the bar (capped against the cover record); Cash/UPI/Card = fresh money incl. per-round direct payments.");
      L.push("NC/comp/ladies/owners bills are excluded from this register — they appear in Section 4 (NC Register).");
      if (ncCrossRefCount > 0) {
        L.push(`Note: ${ncCrossRefCount} bill print(s) had no payment recorded but the SAME guest was settled as NC comp/ladies/owners that night — moved to Section 4 (NC Register), no GST due.`);
      }
      L.push(row(["Date", "Time", "Invoice No", "Table", "Customer", "Cashier", "Payment",
        "Item Value", "Discount", "Service Charge", "Taxable @5%", "CGST", "SGST", "Exempt (alcohol)", "Round Off", "INVOICE TOTAL",
        ...BILL_MODE_COLS, "Items"]));
      // 🆕 2026-07-12 (owner ask) — TOTAL row at the end of the register so the
      // collected-per-tender (Cash / Card / UPI / Prepaid / Swiggy / Zomato /
      // EazyDiner / Bill Due …) can be checked at a glance without a pivot.
      const regTot = {
        itemValue: 0, discount: 0, sc: 0, taxable: 0, cgst: 0, sgst: 0,
        exempt: 0, roundOff: 0, total: 0,
        byMode: Object.fromEntries(BILL_MODE_COLS.map((c) => [c, 0])) as Record<string, number>,
      };
      for (const b of invoices) {
        const [date, time] = dt(b.at); const g = gstBreakup(b);
        const { modeAmts, walletAdded } = fillModeAmts(b);
        const itemsDesc = b.items.length > 0
          ? b.items.map((it) => `${it.n} x${it.qty}`).join("; ")
          : "(items not saved on this bill)";
        L.push(row([date, time, b.billNumber, b.tableId, b.customerName, cashierOf(b), billPayLabel(b, walletAdded),
          r2(b.subtotal), r2(b.discount), r2(b.serviceCharge), g.taxableValue, r2(b.cgst), r2(b.sgst), g.exempt, r2(b.roundOff), r2(b.total),
          ...BILL_MODE_COLS.map((c) => modeAmts[c] || ""), itemsDesc]));
        regTot.itemValue += b.subtotal; regTot.discount += b.discount; regTot.sc += b.serviceCharge;
        regTot.taxable += Number(g.taxableValue) || 0; regTot.cgst += b.cgst; regTot.sgst += b.sgst;
        regTot.exempt += Number(g.exempt) || 0; regTot.roundOff += b.roundOff; regTot.total += b.total;
        for (const c of BILL_MODE_COLS) regTot.byMode[c] += Number(modeAmts[c]) || 0;
      }
      if (invoices.length === 0) L.push("(no bills in this range)");
      else {
        L.push(row([`TOTAL (${invoices.length} invoices)`, "", "", "", "", "", "",
          r2(regTot.itemValue), r2(regTot.discount), r2(regTot.sc), r2(regTot.taxable), r2(regTot.cgst), r2(regTot.sgst), r2(regTot.exempt), r2(regTot.roundOff), r2(regTot.total),
          ...BILL_MODE_COLS.map((c) => regTot.byMode[c] ? r2(regTot.byMode[c]) : ""), ""]));
      }
      L.push("");

      // ── SECTION 2: BILL LINE ITEMS ──
      L.push("=== 2) BILL ITEMS (what was on each invoice) ===");
      L.push(row(["Date", "Time", "Invoice No", "Table", "Customer", "Item", "Qty", "Rate", "Amount", "Type", "GST treatment"]));
      let billItemRows = 0;
      for (const b of invoices) {
        const [date, time] = dt(b.at);
        for (const it of b.items) {
          billItemRows++;
          // Use the SAME exemption precedence as the bill engine (food→taxed
          // first, then alcohol, then tobacco-by-name) so report labels never
          // drift from how the invoice was actually taxed.
          const exempt = isHodItemGstExempt(it);
          const isAlc = it.alc === true || (it.t === "drink" && it.alc !== false);
          const isTobacco = exempt && !isAlc && it.t !== "food";
          const gstTreat = !exempt ? "GST 5% (food)" : isAlc ? "Non-GST (alcohol)" : "Non-GST (tobacco)";
          L.push(row([date, time, b.billNumber, b.tableId, b.customerName, it.n, it.qty, r2(it.p), r2(it.p * it.qty),
            it.t === "food" ? "Food" : isTobacco ? "Tobacco" : it.t === "drink" ? "Drink" : "—", gstTreat]));
        }
      }
      if (billItemRows === 0) L.push("(bills in this range did not save line items — see KOT REGISTER below for the itemised orders)");
      L.push("");

      // ── SECTION 3: KOT REGISTER (operational, itemised) ──
      L.push("=== 3) KOT REGISTER (kitchen / bar order tickets — NOT tax bills) ===");
      L.push(row(["Date", "Time", "Table", "Customer", "Round", "Sent to", "Item", "Qty", "Rate", "Amount", "Staff", "Punched By", "Reprint"]));
      let kotItemRows = 0;
      for (const k of kots) {
        const [date, time] = dt(k.at); const sentTo = k.destinations.join(" ");
        if (k.items.length === 0) continue; // skip empty husk rounds
        for (const it of k.items) {
          kotItemRows++;
          L.push(row([date, time, k.tableId, k.customerName, k.roundNum, sentTo, it.n, it.qty, r2(it.p), r2(it.p * it.qty), k.staff, k.punchedBy, k.isDuplicate ? "YES" : ""]));
        }
      }
      if (kotItemRows === 0) L.push("(no KOTs in this range)");
      L.push("");
      if (reprintCount > 0) L.push(`Note: ${reprintCount} print(s) were excluded from the GST register above — reprints/duplicates (only the final print of each bill counts), NC/comp/ladies/owners bills${ncCrossRefCount > 0 ? ` (incl. ${ncCrossRefCount} print(s) whose guest was settled as NC that night)` : ""}, and ₹0 receipts.`);

      // ── SECTION 4: NC REGISTER ──
      // comp = NC COMP (captain), ladies = NC LADIES (bar), owner = owners bar+captain.
      // billdue is EXCLUDED here — those appear in the GST register (Section 1) because
      // money was actually collected (or is owed under a deferred arrangement).
      L.push("=== 4) NC REGISTER (complimentary / ladies / owners — no GST charged) ===");
      L.push("These bills are excluded from the GST Invoice Register (Section 1). Internal audit trail only.");
      L.push(row(["NC Bill No", "Night", "Date", "Time", "Type", "Customer", "Role",
        "Items Gross (₹)", "Comp Applied (₹)", "Amt Due / Paid (₹)", "Approved By", "Staff", "Items"]));
      const ncRegRows = (ncRows || [])
        .filter((r) => r.kind === "comp" || r.kind === "ladies" || r.kind === "owner")
        .sort((a, b) => {
          const ta = a.createdAt && typeof (a.createdAt as Record<string, unknown>).seconds === "number"
            ? (a.createdAt as { seconds: number }).seconds : 0;
          const tb = b.createdAt && typeof (b.createdAt as Record<string, unknown>).seconds === "number"
            ? (b.createdAt as { seconds: number }).seconds : 0;
          return ta - tb;
        });
      // NC bill number: NC + DDDD (opening-day + next-day) + 3-digit seq.
      // Derived from operationalNight "YYYY-MM-DD": nightId = "2627" for 2026-07-26.
      const getNightId = (ymd: string): string => {
        if (!ymd) return "0000";
        const d = new Date(ymd + "T00:00:00Z");
        const dd = String(d.getUTCDate()).padStart(2, "0");
        const nd = new Date(d.getTime() + 86400_000);
        return `${dd}${String(nd.getUTCDate()).padStart(2, "0")}`;
      };
      let ncSeq = 0;
      for (const r of ncRegRows) {
        ncSeq++;
        const nightId = getNightId(r.operationalNight || "");
        // Prefer the authoritative number stored on the doc (NC2627001 format).
        // Fall back to the on-the-fly generated placeholder for legacy rows that
        // predate the persistent counter (operationalNight day-pair format).
        const ncNum = (r as BillDueDoc & { ncInvoiceNumber?: string | null }).ncInvoiceNumber
          || `NC${nightId}${String(ncSeq).padStart(3, "0")}`;
        const caSec = r.createdAt && typeof (r.createdAt as Record<string, unknown>).seconds === "number"
          ? (r.createdAt as { seconds: number }).seconds : null;
        const caIso = caSec ? new Date(caSec * 1000).toISOString() : "";
        const [ncDate, ncTime] = caIso ? dt(caIso) : ["", ""];
        const kind = r.kind === "comp" ? "NC COMP" : r.kind === "ladies" ? "NC LADIES" : "NC OWNERS";
        const gross = (r.subtotal ?? 0) + (r.serviceCharge ?? 0) + (r.tax ?? 0);
        const compAmt = r.compApplied ?? 0;
        const amtDue = r.finalAmount ?? r.amountDue ?? 0;
        const itemDesc = (r.items || []).map((it) => `${it.n} x${it.qty}`).join("; ");
        L.push(row([ncNum, r.operationalNight || "", ncDate, ncTime, kind,
          r.customerName || "", r.role || "", r2(gross), r2(compAmt), r2(amtDue),
          r.approvedBy || "", r.staff || "", itemDesc]));
      }
      if (ncRegRows.length === 0) L.push("(no NC comp / ladies / owners entries in this range)");
      L.push("");

      const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `HOD_GST_Report_${dlFrom}_to_${dlTo}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: any) {
      alert("Download failed — couldn't read that date range from the cloud.\n\n" + (e?.message || String(e)));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div style={{ color: "#000", fontFamily: "ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        {!embedded && (
          <Link href="/" style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#000", textDecoration: "none", fontWeight: 700, border: "2px solid #000", padding: "6px 12px" }}>
            <ArrowLeft size={16} /> Back
          </Link>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ fontSize: 22, fontWeight: 900, color: "#000", margin: 0, textTransform: "uppercase", letterSpacing: "-.5px" }}>
            🔍 Operations Audit
          </h1>
          <div style={{ fontSize: 12, fontWeight: 800, color: "#000", marginTop: 3 }}>
            <span style={{ background: "#FF90E8", color: "#000", padding: "2px 8px", border: "2px solid #000" }}>🌙 TONIGHT · {nightLabel} · since 7 AM</span>
          </div>
        </div>
        <button onClick={load} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#F4F4F0", border: "2px solid #000", color: "#000", padding: "8px 14px", cursor: "pointer", fontWeight: 700, boxShadow: "2px 2px 0px #000", fontSize: 13 }}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {/* 📥 Download bills + KOTs for ANY date range (pulled from the permanent cloud log) */}
      <div style={{ border: "2px solid #000", background: "#FFF", padding: 12, marginBottom: 16, boxShadow: "3px 3px 0px #000" }}>
        <div style={{ fontSize: 14, fontWeight: 900, marginBottom: 2 }}>📥 Download Bills + KOTs (any dates)</div>
        <div style={{ fontSize: 11.5, fontWeight: 600, color: "#444", marginBottom: 10 }}>
          Every bill &amp; KOT is saved in the cloud forever. Pick the club nights you want and download them to Excel.
          A "night" runs 7&nbsp;AM → next 7&nbsp;AM. Bigger ranges read a little more data — pick the smallest you need.
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 10, flexWrap: "wrap" }}>
          <label style={{ fontSize: 11, fontWeight: 800 }}>From
            <input type="date" value={dlFrom} max={todayNight} onChange={(e) => setDlFrom(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 13, fontFamily: "inherit" }} />
          </label>
          <label style={{ fontSize: 11, fontWeight: 800 }}>To
            <input type="date" value={dlTo} max={todayNight} onChange={(e) => setDlTo(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 13, fontFamily: "inherit" }} />
          </label>
          <button onClick={downloadCsv} disabled={downloading}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, background: downloading ? "#999" : "#000", border: "2px solid #000", color: "#fff", padding: "8px 16px", cursor: downloading ? "default" : "pointer", fontWeight: 800, boxShadow: "2px 2px 0px #000", fontSize: 13 }}>
            <Download size={14} /> {downloading ? "Preparing…" : "Download CSV"}
          </button>
        </div>
      </div>

      {/* 📅 Load Past Bills — pull any previous night's bills into the search list */}
      <div style={{ border: "2px solid #000", background: "#FFFBEB", padding: 12, marginBottom: 16, boxShadow: "3px 3px 0px #000" }}>
        <div style={{ fontSize: 14, fontWeight: 900, marginBottom: 2 }}>📅 Load Past Bills (view in list, search by bill no)</div>
        <div style={{ fontSize: 11.5, fontWeight: 600, color: "#444", marginBottom: 10 }}>
          Pick a past night, tap Load — bills appear in the list below so you can search by bill number, customer, or item.
          {extraEvents.length > 0 && <span style={{ marginLeft: 8, color: "#16a34a", fontWeight: 800 }}>✓ {extraEvents.length} past bills loaded</span>}
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 10, flexWrap: "wrap" }}>
          <label style={{ fontSize: 11, fontWeight: 800 }}>From
            <input type="date" value={pastFrom} max={todayNight} onChange={(e) => setPastFrom(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 13, fontFamily: "inherit" }} />
          </label>
          <label style={{ fontSize: 11, fontWeight: 800 }}>To (optional)
            <input type="date" value={pastTo} max={todayNight} onChange={(e) => setPastTo(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 13, fontFamily: "inherit" }} />
          </label>
          <button onClick={loadPast} disabled={pastLoading}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, background: pastLoading ? "#999" : "#F2C744", border: "2px solid #000", color: "#000", padding: "8px 16px", cursor: pastLoading ? "default" : "pointer", fontWeight: 800, boxShadow: "2px 2px 0px #000", fontSize: 13 }}>
            {pastLoading ? "Loading…" : "Load Bills"}
          </button>
          {extraEvents.length > 0 && (
            <button onClick={() => setExtraEvents([])}
              style={{ padding: "8px 12px", fontSize: 12, fontWeight: 800, cursor: "pointer", background: "#fff", color: "#000", border: "2px solid #000", boxShadow: "2px 2px 0px rgba(0,0,0,.35)" }}>
              ✕ Clear Past
            </button>
          )}
        </div>
      </div>

      {/* 🔍 Search — ref / table / name / phone / staff / item name */}
      <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center", flexWrap: "wrap" }}>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="🔍 Search bill no / table / name / phone / staff / item"
          style={{ flex: "1 1 240px", padding: "10px 14px", background: "#fff", border: "2px solid #000", boxShadow: "2px 2px 0px rgba(0,0,0,.35)", color: "#000", fontSize: 13, fontWeight: 600 }}
        />
        {q && (
          <span style={{ fontSize: 12, fontWeight: 800, color: "#000", background: "#F2C744", border: "2px solid #000", padding: "6px 10px", whiteSpace: "nowrap" }}>
            {filtered.length} found
          </span>
        )}
        {q && (
          <button onClick={() => setSearch("")}
            style={{ padding: "8px 12px", fontSize: 12, fontWeight: 800, cursor: "pointer", background: "#fff", color: "#000", border: "2px solid #000", boxShadow: "2px 2px 0px rgba(0,0,0,.35)" }}>
            ✕ Clear
          </button>
        )}
      </div>

      {/* Filter tab bar */}
      <div style={{ display: "flex", gap: 6, marginBottom: 14, flexWrap: "wrap" }}>
        {([
          { id: "tonight",      label: `🌙 Tonight (${counts.tonight})`,    color: "#000",    bg: "#FF90E8" },
          { id: "voids",        label: `❌ Voids (${counts.voids})`,        color: "#fff",    bg: RED },
          { id: "silent-edits", label: `🔇 Silent Edits (${counts.silentEdits})`, color: "#000", bg: AMBER },
          { id: "overrides",    label: `🔒 Overrides (${counts.overrides})`,color: "#fff",    bg: PURPLE },
          { id: "duplicates",   label: `⚠ Duplicates (${counts.duplicates})`,color: "#000",  bg: AMBER },
          { id: "kots",         label: `🍳 KOTs (${counts.kots})`,          color: "#fff",    bg: BLUE },
          { id: "bills",        label: `🖨 Bills (${counts.bills})`,         color: "#000",    bg: "#F2C744" },
        ] as Array<{ id: Filter; label: string; color: string; bg: string }>).map((t) => (
          <button key={t.id} onClick={() => setFilter(t.id)}
            style={{
              padding: "8px 14px", fontSize: 12.5, fontWeight: 800, cursor: "pointer",
              background: filter === t.id ? t.bg : "#fff",
              color: filter === t.id ? t.color : "#000",
              border: "2px solid #000",
              boxShadow: filter === t.id ? "3px 3px 0px #000" : "2px 2px 0px rgba(0,0,0,.35)",
              transform: filter === t.id ? "translate(-1px,-1px)" : "none",
            }}>
            {t.label}
          </button>
        ))}
      </div>

      {loading && <div style={{ textAlign: "center", padding: 40, color: "#555", fontWeight: 500 }}>Loading audit log...</div>}
      {error && <div style={{ background: "#FFF0EE", border: "2px solid #EF4444", color: "#EF4444", padding: 14, fontWeight: 600 }}>Error: {error}</div>}

      {!loading && !error && filtered.length === 0 && (
        <div style={{ textAlign: "center", padding: 40, color: "#444", border: "2px dashed #999", fontWeight: 600 }}>
          {q
            ? `No matches for "${search.trim()}" in tonight's log. Try a different ref, table, name, or item — or use 📥 Download Bills + KOTs above for past dates.`
            : "Nothing for tonight yet. Use 📥 Download Bills + KOTs above to pull any past dates."}
        </div>
      )}

      {!loading && !error && filtered.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {filtered.map((ev, i) => <AuditRow key={`${ev.kind}-${i}`} ev={ev} fmt={fmt} onSelect={setDetail} past={extraEvents.includes(ev)} />)}
        </div>
      )}

      <div style={{ marginTop: 24, fontSize: 11, color: "#777", textAlign: "center" }}>
        Tonight = since 7 AM IST (a club night runs past midnight). Bill prints, KOTs, voids & manager-PIN overrides. Append-only — staff cannot delete. Tap a KOT or Bill for its items. Use 📥 Download Bills + KOTs (top) to export any past dates — every row has its date & time, so sort by date in Excel.
      </div>

      {detail && <DetailModal ev={detail} fmt={fmt} onClose={() => setDetail(null)} />}
    </div>
  );
}

/** Tap-to-view detail for a KOT (item list) or Bill (items + full tax breakdown).
 *  Reuses already-fetched data — no extra Firestore reads. */
function DetailModal({ ev, fmt, onClose }: { ev: AuditEvent; fmt: (iso: string) => string; onClose: () => void }) {
  const isBill = ev.kind === "bill";
  const items: HodOrderItem[] = isBill ? ev.row.items : ev.kind === "kot" ? ev.items : [];
  // Bill line items reflect the CURRENT full running tab. If this row is a
  // reprint, or the tab was edited after this print, the items can sum to a
  // different value than this row's SAVED subtotal — show an honest note so the
  // (always-from-saved-log) totals are never silently contradicted.
  const itemsSum = items.reduce((s, it) => s + (it.p || 0) * (it.qty || 0), 0);
  const itemsMismatch = isBill && ev.row.subtotal > 0 && Math.abs(itemsSum - ev.row.subtotal) > 1;
  const billNo = isBill ? (ev.row.invoiceNumber || ev.row.billNumber || "BILL") : "";
  const title = billNo || (ev.kind === "kot" ? `KOT · R${ev.roundNum}` : "DETAILS");
  const sub = isBill ? `${ev.row.ref}${ev.row.customerName ? ` · ${ev.row.customerName}` : ""}`
                     : ev.kind === "kot" ? `${ev.tableId}${ev.customerName ? ` · ${ev.customerName}` : ""}` : "";
  const money = (n: number) => `₹${(Math.round(n * 100) / 100).toLocaleString("en-IN")}`;
  return (
    <div onClick={closeOnBackdrop(onClose)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.5)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#fff", border: "3px solid #000", boxShadow: "6px 6px 0px #000", width: "100%", maxWidth: 460, maxHeight: "85vh", overflowY: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: "2px solid #000", background: isBill ? "#F2C744" : "#6B9BE8" }}>
          <div style={{ minWidth: 0 }}>
            {isBill && billNo && (
              <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: 1, color: "#555", textTransform: "uppercase", marginBottom: 2 }}>Bill No</div>
            )}
            <div style={{ fontFamily: "monospace", fontSize: isBill ? 20 : 16, fontWeight: 900, color: "#000", letterSpacing: isBill ? 1 : 0 }}>{title}</div>
            <div style={{ fontSize: 12, fontWeight: 700, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sub}</div>
          </div>
          <button onClick={onClose} style={{ border: "2px solid #000", background: "#fff", fontWeight: 900, fontSize: 16, lineHeight: 1, padding: "4px 10px", cursor: "pointer", boxShadow: "2px 2px 0px #000" }}>✕</button>
        </div>
        <div style={{ padding: 16 }}>
          {items.length === 0 ? (
            <div style={{ textAlign: "center", color: "#555", fontWeight: 600, padding: 20 }}>No item details available for this record.</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", border: "1px solid #000", padding: "7px 8px", fontWeight: 900, fontSize: 12, background: "#F4F4F0" }}>ITEM</th>
                  <th style={{ textAlign: "center", border: "1px solid #000", padding: "7px 8px", fontWeight: 900, fontSize: 12, background: "#F4F4F0" }}>QTY</th>
                  <th style={{ textAlign: "right", border: "1px solid #000", padding: "7px 8px", fontWeight: 900, fontSize: 12, background: "#F4F4F0" }}>RATE</th>
                  <th style={{ textAlign: "right", border: "1px solid #000", padding: "7px 8px", fontWeight: 900, fontSize: 12, background: "#F4F4F0" }}>AMT</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={i}>
                    <td style={{ border: "1px solid #000", padding: "7px 8px", fontWeight: 600 }}>
                      {it.n}
                      {it.t === "food" && <span style={{ marginLeft: 5, fontSize: 9, color: "#16a34a", fontWeight: 800 }}>FOOD</span>}
                      {it.alc === true && <span style={{ marginLeft: 5, fontSize: 9, color: "#9333ea", fontWeight: 800 }}>ALC</span>}
                    </td>
                    <td style={{ border: "1px solid #000", padding: "7px 8px", textAlign: "center", fontWeight: 700 }}>{it.qty}</td>
                    <td style={{ border: "1px solid #000", padding: "7px 8px", textAlign: "right" }}>{money(it.p)}</td>
                    <td style={{ border: "1px solid #000", padding: "7px 8px", textAlign: "right", fontWeight: 700 }}>{money(it.p * it.qty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {isBill && (
            <div style={{ marginTop: 14, borderTop: "2px solid #000", paddingTop: 10, fontSize: 13 }}>
              {ev.row.subtotal > 0 && <BillLine label="Subtotal" value={money(ev.row.subtotal)} />}
              {ev.row.discount > 0 && <BillLine label="Discount" value={`−${money(ev.row.discount)}`} red />}
              {ev.row.serviceCharge > 0 && <BillLine label="Service Charge (10%)" value={money(ev.row.serviceCharge)} />}
              {ev.row.tax > 0 && <BillLine label="GST (5%)" value={money(ev.row.tax)} />}
              <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, paddingTop: 8, borderTop: "1px dashed #000", fontWeight: 900, fontSize: 16 }}>
                <span>TOTAL</span><span>{money(ev.row.total)}</span>
              </div>
              {/* Payment breakdown — uses per-tender amounts when available (past-loaded
                  bills via getBillKotPrintsByRange), otherwise shows method labels */}
              {(ev.tenders && ev.tenders.length > 0) ? (
                <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid #e5e7eb" }}>
                  <div style={{ fontSize: 11, color: "#555", fontWeight: 700, marginBottom: 6 }}>PAID VIA</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {ev.tenders.map((t, i) => (
                      <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: 13, fontWeight: 800, background: "#F2C744", border: "1px solid #000", padding: "3px 10px" }}>
                          {prettyPayMode(t.method) || t.method}
                        </span>
                        <span style={{ fontSize: 14, fontWeight: 900 }}>₹{t.amount.toLocaleString("en-IN")}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : ev.row.paymentMethod ? (
                <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid #e5e7eb", display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 11, color: "#555", fontWeight: 700 }}>PAID VIA</span>
                  <span style={{ fontSize: 13, fontWeight: 900, background: "#F2C744", border: "1px solid #000", padding: "3px 10px" }}>
                    {prettyPayMode(ev.row.paymentMethod) || ev.row.paymentMethod}
                  </span>
                </div>
              ) : null}
              {ev.row.subtotal === 0 && (
                <div style={{ marginTop: 8, fontSize: 11, color: "#555", fontStyle: "italic" }}>
                  Tax breakdown was not saved for this older bill — only the printed total is on record.
                </div>
              )}
              {itemsMismatch && (
                <div style={{ marginTop: 8, fontSize: 11, color: "#b45309", fontStyle: "italic" }}>
                  Item lines show the latest tab; this may differ from a reprint or an edited table. The totals above are this bill's saved figures.
                </div>
              )}
            </div>
          )}

          <div style={{ marginTop: 12, fontSize: 11, color: "#555" }}>
            {isBill
              ? `${fmt(ev.row.at)} · printed by ${ev.row.by || "unknown"}${ev.row.captain && ev.row.captain !== ev.row.by ? ` · punched by ${ev.row.captain}` : ""}${ev.row.printIndex > 1 ? ` · reprint #${ev.row.printIndex}` : ""}`
              : ev.kind === "kot" ? `${fmt(ev.at)} · punched by ${ev.punchedBy || ev.staff || "unknown"}${ev.punchedBy && ev.punchedBy !== ev.staff ? ` · sent by ${ev.staff}` : ""} · ${ev.destinations.join(", ")}` : ""}
          </div>
        </div>
      </div>
    </div>
  );
}

function BillLine({ label, value, red }: { label: string; value: string; red?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "3px 0", color: red ? "#EF4444" : "#000" }}>
      <span style={{ color: "#555" }}>{label}</span><span style={{ fontWeight: 700 }}>{value}</span>
    </div>
  );
}

function AuditRow({ ev, fmt, onSelect, past }: { ev: AuditEvent; fmt: (iso: string) => string; onSelect: (ev: AuditEvent) => void; past?: boolean }) {
  if (ev.kind === "bill") {
    const r = ev.row;
    const isDup = r.isDuplicate;
    const accent = isDup ? RED : "#000";
    return (
      <div onClick={() => onSelect(ev)} style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14, cursor: "pointer",
        background: isDup ? "#FFF0EE" : past ? "#F0FFF4" : "#fff",
        border: `2px solid ${isDup ? RED : past ? "#16a34a" : "#000"}`,
        boxShadow: isDup ? `3px 3px 0px ${RED}` : past ? "3px 3px 0px #16a34a" : "3px 3px 0px #000" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
          <div style={{ fontSize: 10, color: "#555", fontWeight: 600 }}>#{r.printIndex}</div>
          <div style={{ fontSize: 22 }}>{isDup ? "⚠️" : "🖨"}</div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <span style={{ fontFamily: "monospace", fontSize: 14, fontWeight: 900, color: accent }}>{r.invoiceNumber || r.billNumber}</span>
            {isDup && <span style={{ background: "#FFF0EE", color: RED, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${RED}`, letterSpacing: .5 }}>DUPLICATE</span>}
            <span style={{ background: r.source === "wallet" ? "#EFF6FF" : "#F5F0FF", color: r.source === "wallet" ? BLUE : PURPLE, fontSize: 10, fontWeight: 800, padding: "2px 6px", textTransform: "uppercase", border: `1px solid ${r.source === "wallet" ? BLUE : PURPLE}` }}>{r.source}</span>
          </div>
          <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
            {r.ref} {r.customerName && `· ${r.customerName}`}
          </div>
          <div style={{ fontSize: 12, color: "#444" }}>
            {fmt(r.at)} · by <strong style={{ color: "#000" }}>{r.by || "unknown"}</strong>
            {r.captain && r.captain !== r.by && <> · 👤 punched by <strong style={{ color: "#000" }}>{r.captain}</strong></>}
            {r.itemCount > 0 && ` · ${r.itemCount} items`}
          </div>
        </div>
        <div style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: accent }}>₹{r.total.toLocaleString("en-IN")}</div>
        </div>
      </div>
    );
  }
  if (ev.kind === "kot") {
    const accent = ev.isDuplicate ? RED : BLUE;
    return (
      <div onClick={() => onSelect(ev)} style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14, cursor: "pointer",
        background: "#F0F6FF",
        border: `2px solid ${ev.isDuplicate ? RED : BLUE}`,
        boxShadow: "3px 3px 0px #000" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
          <div style={{ fontSize: 10, color: "#555", fontWeight: 600 }}>R{ev.roundNum}</div>
          <div style={{ fontSize: 22 }}>{ev.isDuplicate ? "⚠️" : "🍳"}</div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <span style={{ background: "#EFF6FF", color: BLUE, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${BLUE}`, letterSpacing: .5 }}>KOT</span>
            {ev.destinations.map((d) => (
              <span key={d} style={{ background: "#F4F4F0", color: "#555", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #ccc" }}>{d}</span>
            ))}
            {ev.isDuplicate && <span style={{ background: "#FFF0EE", color: RED, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${RED}` }}>REPRINT</span>}
          </div>
          <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
            {ev.tableId} {ev.customerName && `· ${ev.customerName}`}
          </div>
          <div style={{ fontSize: 12, color: "#444" }}>
            {fmt(ev.at)} · by <strong style={{ color: "#000" }}>{ev.punchedBy || ev.staff || "unknown"}</strong> · {ev.itemCount} items
          </div>
        </div>
        <div style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <div style={{ fontSize: 16, fontWeight: 900, color: accent }}>₹{ev.roundTotal.toLocaleString("en-IN")}</div>
        </div>
      </div>
    );
  }
  if (ev.kind === "void") {
    const isBillVoid = ev.voidKind === "bill-void";
    const customerLabel = (ev.customerName || "").trim();
    const phoneLabel = (ev.customerPhone || "").trim();
    return (
      <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14,
        background: isBillVoid ? "#FFF0EE" : "#FFF5F5",
        border: `2px solid ${RED}`,
        boxShadow: isBillVoid ? `3px 3px 0px ${RED}` : "3px 3px 0px #000" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
          <div style={{ fontSize: 10, color: RED, fontWeight: 700 }}>{isBillVoid ? "BILL" : `R${ev.roundNum}`}</div>
          <div style={{ fontSize: 22 }}>{isBillVoid ? "🚫" : "❌"}</div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <span style={{ background: "#FFF0EE", color: RED, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${RED}`, letterSpacing: .5 }}>
              {isBillVoid ? "BILL VOID" : "ITEMS VOID"}
            </span>
            <span style={{ background: "#F4F4F0", color: "#444", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #ccc" }}>{ev.tableId}</span>
            {customerLabel && <span style={{ background: "#FFFBEB", color: "#000", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #F2C744" }}>👤 {customerLabel}</span>}
            {phoneLabel && <span style={{ background: "#F0FFF4", color: "#22c55e", fontSize: 10, fontWeight: 700, padding: "2px 6px", fontFamily: "monospace", border: "1px solid #22c55e" }}>📱 {phoneLabel}</span>}
            {isBillVoid && ev.billPrintCount !== undefined && ev.billPrintCount > 0 && (
              <span style={{ background: "#FFFBEB", color: AMBER, fontSize: 10, fontWeight: 700, padding: "2px 6px", border: `1px solid ${AMBER}` }}>
                Bill #{ev.billPrintCount} printed
              </span>
            )}
          </div>
          <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
            {isBillVoid
              ? `WHOLE BILL VOIDED · ${ev.reason ? ev.reason.toUpperCase() : "—"}`
              : ev.voided.map((v) => `${v.qty}× ${v.n}`).join(", ") || "—"}
          </div>
          {ev.notes && (
            <div style={{ fontSize: 11, color: "#555", fontStyle: "italic", marginBottom: 2 }}>
              📝 {ev.notes}
            </div>
          )}
          <div style={{ fontSize: 12, color: "#444" }}>
            {fmt(ev.at)} · voided by <strong style={{ color: "#000" }}>{ev.by}</strong>
            {!isBillVoid && ev.reason && ` · "${ev.reason}"`}
          </div>
        </div>
        <div style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <div style={{ fontSize: 10, color: "#555", marginBottom: 2, fontWeight: 500 }}>{isBillVoid ? "bill leakage" : "value lost"}</div>
          <div style={{ fontSize: 18, fontWeight: 900, color: RED }}>−₹{ev.valueLost.toLocaleString("en-IN")}</div>
        </div>
      </div>
    );
  }
  if (ev.kind === "silent-edit") {
    const customerLabel = (ev.customerName || "").trim();
    return (
      <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14,
        background: "#FFFBEB",
        border: `2px solid ${AMBER}`,
        boxShadow: "3px 3px 0px #000" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
          <div style={{ fontSize: 10, color: AMBER, fontWeight: 700 }}>R{ev.roundNum}</div>
          <div style={{ fontSize: 22 }}>🔇</div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <span style={{ background: "#FFFBEB", color: AMBER, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${AMBER}`, letterSpacing: .5 }}>
              SILENT PRE-PRINT EDIT
            </span>
            <span style={{ background: "#F4F4F0", color: "#444", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #ccc" }}>{ev.tableId}</span>
            {customerLabel && <span style={{ background: "#FFFBEB", color: "#000", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #F2C744" }}>👤 {customerLabel}</span>}
          </div>
          <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
            Removed before print: {ev.removed.map((v) => `${v.qty}× ${v.n}`).join(", ") || "—"}
          </div>
          <div style={{ fontSize: 12, color: "#444" }}>
            {fmt(ev.at)} · by <strong style={{ color: "#000" }}>{ev.by}</strong> · no manager PIN required (pre-print)
          </div>
        </div>
        <div style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <div style={{ fontSize: 10, color: "#555", marginBottom: 2, fontWeight: 500 }}>silently dropped</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: AMBER }}>−₹{ev.valueRemoved.toLocaleString("en-IN")}</div>
        </div>
      </div>
    );
  }
  // override
  const labelMap: Record<string, string> = {
    "high-discount": "HIGH DISCOUNT",
    "sc-waiver": "SC WAIVED",
    "walkin-discount": "WALK-IN DISCOUNT",
  };
  return (
    <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14,
      background: "#F9F0FF",
      border: `2px solid ${PURPLE}`,
      boxShadow: "3px 3px 0px #000" }}>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
        <div style={{ fontSize: 22 }}>🔒</div>
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
          <span style={{ background: "#F9F0FF", color: PURPLE, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${PURPLE}`, letterSpacing: .5 }}>
            {labelMap[(ev as any).overrideKind] || (ev as any).overrideKind.toUpperCase()}
          </span>
          <span style={{ background: "#F4F4F0", color: "#444", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #ccc" }}>{(ev as any).tableId}</span>
        </div>
        <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
          {(ev as any).valueBefore || (ev as any).valueBefore === 0 ? `${(ev as any).valueBefore} → ${(ev as any).valueAfter}` : `→ ${(ev as any).valueAfter}`}
          {(ev as any).overrideKind !== "sc-waiver" ? "%" : ""}
          {(ev as any).reason && ` · "${(ev as any).reason}"`}
        </div>
        <div style={{ fontSize: 12, color: "#444" }}>
          {fmt(ev.at)} · approved by <strong style={{ color: "#000" }}>{(ev as any).by}</strong>
        </div>
      </div>
    </div>
  );
}

async function fetchRecentReservationAuditEvents(): Promise<AuditEvent[]> {
  const out: AuditEvent[] = [];
  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(); d.setDate(d.getDate() - i);
    dates.push(d.toISOString().split("T")[0]);
  }
  const q = query(
    collection(db, "tableReservations"),
    where("date", "in", dates.slice(0, 10)),
  );
  const snap = await getDocs(q);
  snap.forEach((d) => {
    const data = d.data() as Record<string, unknown>;
    const tableId = String(data.tableId || "");
    const docCustomer = String(data.customerName || "");
    const docPhone = String((data as any).phone || "");
    const voidLog = Array.isArray(data.voidLog) ? data.voidLog as Array<Record<string, unknown>> : [];
    for (const v of voidLog) {
      const dollars = Number(v.valueLost ?? v.billTotal) || 0;
      const vk = String(v.kind || "items-void") as "bill-void" | "items-void";
      out.push({
        kind: "void",
        at: String(v.at || new Date().toISOString()),
        tableId: String(v.tableId || tableId), by: String(v.by || "unknown"),
        roundNum: Number(v.roundNum) || 0,
        voided: Array.isArray(v.voided) ? (v.voided as Array<{ n: string; qty: number; p: number }>) : [],
        valueLost: dollars,
        reason: v.reason ? String(v.reason) : undefined,
        voidKind: vk,
        customerName: String(v.customerName || docCustomer),
        customerPhone: String(v.customerPhone || docPhone),
        notes: v.notes ? String(v.notes) : undefined,
        billPrintCount: v.billPrintCount !== undefined ? Number(v.billPrintCount) : undefined,
      });
    }
    const seLog = Array.isArray(data.silentEditLog) ? data.silentEditLog as Array<Record<string, unknown>> : [];
    for (const s of seLog) {
      out.push({
        kind: "silent-edit",
        at: String(s.at || new Date().toISOString()),
        tableId: String(s.tableId || tableId), by: String(s.by || "unknown"),
        roundNum: Number(s.roundNum) || 0,
        removed: Array.isArray(s.removed) ? (s.removed as Array<{ n: string; qty: number; p: number }>) : [],
        valueRemoved: Number(s.valueRemoved) || 0,
        customerName: String(s.customerName || docCustomer),
      });
    }
    const ovLog = Array.isArray(data.discountOverrideLog) ? data.discountOverrideLog as Array<Record<string, unknown>> : [];
    for (const o of ovLog) {
      out.push({
        kind: "override",
        at: String(o.at || new Date().toISOString()),
        tableId, by: String(o.by || "unknown"),
        overrideKind: String(o.kind || "unknown"),
        valueBefore: Number(o.valueBefore) || 0,
        valueAfter: Number(o.valueAfter) || 0,
        reason: String(o.reason || ""),
      });
    }
  });
  return out;
}
