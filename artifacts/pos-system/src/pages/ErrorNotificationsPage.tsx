// ⚠️ ERROR NOTIFICATIONS — Boss Mode tab (2026-08-02, owner spec)
// One place for everything that needs a manager's eye tonight:
//   1. In-house discounts applied by captains (tables + bar cash & carry)
//   2. Service-charge toggled off (mirror of Audit → SC)
//   3. Bill reprints / duplicates (with reason + approver)
//   4. Bill voids (mirror of Audit → voids)
//   5. Unsettled tables past 3:00 AM
//   6. Delayed kitchen/bar items (KOT punch → chef bump > 15 min)
//   7. KOTs that never printed on paper (printer stuck/failed)
//   8. Table-to-table transfers
// One-shot SERVER reads on open + manual refresh — NO listeners (read-cost
// rule: this is a boss-review surface, not a live board). Money reads use
// getDocsFromServer — the offline cache can silently return partial sets.
import { useEffect, useMemo, useState } from "react";
import { collection, query, where, getDocsFromServer, limit } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  getRecentKotPrints, getBillKotPrintsByRange,
  computeHodBreakdownAdjusted, tableFloorForIdOrNull,
  type HodKDSItem,
} from "@/lib/firestore-hod";
import { getOperationalNightStr } from "@/lib/utils-pos";

const SHADOW = "3px 3px 0px #000";
const fmtT = (iso: string | number) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true });

// ── row models ──────────────────────────────────────────────────────────────
interface DiscRow { at: string; where: "TABLE" | "BAR"; tableId: string; captain: string; pct: number; before: number; amount: number; reason: string; approvedBy: string; customer: string; billNo: string }
// 🆕 2026-08-04 (owner: "count says 15 but there are only 7 incidents") — ONE
// row per table/tab SC incident. The audit log stamps every step of the SC
// lifecycle (live toggle at the bill screen, reduce, restore, final waiver at
// settle), so one incident used to render 2–3 confusing blocks. We collapse
// all sc-* entries of a reservation into a single row; `actions` lists the
// steps for the drill-down text and `waived` marks a final settle waiver.
interface ScRow { at: string; tableId: string; by: string; customer: string; scBefore: number; scAfter: number; tabTotal: number; reason: string; waived: boolean; actions: string }
interface DupRow { at: string; billNumber: string; tableId: string; staff: string; total: number; reason: string; approvedBy: string; customer: string }
interface VoidRow { at: string; tableId: string; by: string; roundNum: number; items: Array<{ n: string; qty: number }>; valueLost: number; reason: string; voidKind: string; customer: string; captain: string }
interface OpenRow { tableId: string; floor: string; customer: string; captain: string; amount: number; openedAt: string; past3am: boolean }
interface DelayRow { at: number; item: string; qty: number; table: string; staff: string; mins: number; bumped: boolean; bumpedBy: string; severity: "orange" | "red" }
interface UnprintedRow { at: string; tableId: string; staff: string; roundNum: number; dest: string; status: string; attempts: number; lastError: string }
interface XferRow { at: string; by: string; from: string; to: string; roundNum: number; value: number; partial: boolean }

interface AllData {
  disc: DiscRow[]; sc: ScRow[]; dup: DupRow[]; voids: VoidRow[];
  open: OpenRow[]; delay: DelayRow[]; unprinted: UnprintedRow[]; xfer: XferRow[];
}
const EMPTY: AllData = { disc: [], sc: [], dup: [], voids: [], open: [], delay: [], unprinted: [], xfer: [] };

// Night start = the night string's date at 12:00 PM IST (same window as Audit/GST).
function nightStartMs(night: string): number {
  return new Date(`${night}T12:00:00+05:30`).getTime();
}
// 3:00 AM cutoff = night date + 1 day, 03:00 IST.
function threeAmMs(night: string): number {
  return new Date(`${night}T03:00:00+05:30`).getTime() + 24 * 3600_000;
}
const tsMs = (v: unknown): number => {
  const t = v as { toMillis?: () => number } | string | null | undefined;
  if (t && typeof t === "object" && t.toMillis) return t.toMillis();
  if (typeof t === "string") return new Date(t).getTime();
  return 0;
};

// 🆕 2026-08-04 (owner) — RANGE support: the tab can now load a span of nights
// (from → to, capped at 31) so the boss can pull a week/month of captain
// errors and download it as one CSV to share. Per-night collections
// (reservations/history/covers/KDS) loop night by night; the two time-window
// reads (bills, KOT prints) run ONCE over the whole span.
async function loadAll(nights: string[]): Promise<AllData> {
  const out: AllData = { disc: [], sc: [], dup: [], voids: [], open: [], delay: [], unprinted: [], xfer: [] };
  const nowMs = Date.now();
  const sorted = [...nights].sort();
  const startMs = nightStartMs(sorted[0]);
  const endMs = Math.min(nowMs, nightStartMs(sorted[sorted.length - 1]) + 24 * 3600_000);
  const seenXfer = new Set<string>();
  for (const night of sorted) {

  // ── reservations (live + archived) — discounts, SC, voids, transfers, open tables
  const resDocs: Array<{ live: boolean; data: Record<string, unknown> }> = [];
  for (const col of ["tableReservations", "tableHistory"]) {
    try {
      const snap = await getDocsFromServer(query(collection(db, col), where("date", "==", night)));
      snap.forEach((d) => resDocs.push({ live: col === "tableReservations", data: d.data() as Record<string, unknown> }));
    } catch (e) { console.warn("[errornotif] res load", col, e); }
  }
  for (const { live, data: r } of resDocs) {
    const tableId = String(r.tableId || "");
    const customer = String(r.customerName || "");
    const captain = String(r.captainName || "");
    const ovLog = Array.isArray(r.discountOverrideLog) ? (r.discountOverrideLog as Array<Record<string, unknown>>) : [];

    // 1. IN-HOUSE table discount (aggregator platform discounts are excluded —
    //    those are a business deal, not a captain favour).
    const agg = String(r.aggregator || "inhouse").toLowerCase();
    const discAmt = Number(r.discountAmount) || 0;
    const discPct = Number(r.discountPercent) || 0;
    if ((agg === "" || agg === "inhouse") && (discAmt > 0 || discPct > 0)) {
      // reason/approver: the LAST manager-PIN discount approval on this tab.
      const appr = [...ovLog].reverse().find((e) => e.kind === "high-discount" || e.kind === "walkin-discount");
      const paid = Number(r.amountPaid) || 0;
      const before = paid > 0 ? paid + discAmt : Number(r.tabTotal) || 0;
      const amount = discAmt > 0 ? discAmt : Math.round(before * discPct / 100);
      if (amount > 0) out.disc.push({
        at: String(r.paidAt || r.bookedAt || ""), where: "TABLE", tableId, captain,
        pct: discPct || (before > 0 ? Math.round(amount / before * 100) : 0),
        before: Math.round(before + (discAmt > 0 && paid > 0 ? 0 : 0)), amount: Math.round(amount),
        reason: String(appr?.reason || ""), approvedBy: String(appr?.by || ""), customer,
        billNo: String((r as Record<string, unknown>).invoiceNumber || ""),
      });
    }

    // 2. SC toggles/waivers — collapsed to ONE incident row per tab (the log
    //    keeps every lifecycle step; Audit → Service Charges still shows all).
    {
      const scEntries = ovLog.filter((e) => String(e.kind || "").startsWith("sc"));
      if (scEntries.length > 0) {
        const last = scEntries[scEntries.length - 1];
        const waiver = [...scEntries].reverse().find((e) => !String(e.kind || "").startsWith("sc-toggle") && e.kind !== "sc-reduce" && e.kind !== "sc-restore");
        const final = waiver || last;
        const scBefore = Math.max(...scEntries.map((e) => Number(e.valueBefore) || 0));
        const tabTotal = Math.max(...scEntries.map((e) => Number(e.tabTotal) || 0));
        const reasons = [...new Set(scEntries.map((e) => String(e.reason || "").trim()).filter(Boolean))];
        const actions = scEntries.map((e) => String(e.kind || "").replace(/^sc-/, "").replace(/-/g, " ")).join(" → ");
        out.sc.push({
          at: String(final.at || last.at || ""), tableId,
          by: String(final.by || last.by || ""), customer,
          scBefore, scAfter: Number(final.valueAfter) || 0, tabTotal,
          reason: reasons.join(" · "), waived: !!waiver, actions,
        });
      }
    }

    // 4. voids
    const vLog = Array.isArray(r.voidLog) ? (r.voidLog as Array<Record<string, unknown>>) : [];
    for (const v of vLog) {
      out.voids.push({
        at: String(v.at || ""), tableId, by: String(v.by || ""), roundNum: Number(v.roundNum) || 0,
        items: (Array.isArray(v.voided) ? (v.voided as Array<Record<string, unknown>>) : []).map((it) => ({ n: String(it.n || ""), qty: Number(it.qty) || 0 })),
        valueLost: Number(v.valueLost) || 0, reason: String(v.reason || v.notes || ""),
        voidKind: String(v.voidKind || "items-void"), customer, captain,
      });
    }

    // 5. unsettled tables (live docs only — archived means released/settled)
    if (live) {
      const paidStatus = String(r.paymentStatus || "").toLowerCase();
      const tabTotal = Number(r.tabTotal) || 0;
      if (paidStatus !== "paid" && tabTotal > 0) {
        out.open.push({
          tableId, floor: String(r.floorLabel || tableFloorForIdOrNull(tableId) || ""),
          customer, captain, amount: Math.round(tabTotal),
          openedAt: String(r.actualArrivalTime || r.bookedAt || ""),
          past3am: nowMs >= threeAmMs(night),
        });
      }
    }

    // 8. transfers — the SAME entry lives on both source & destination docs; dedupe.
    const tLog = Array.isArray(r.transferLog) ? (r.transferLog as Array<Record<string, unknown>>) : [];
    for (const t of tLog) {
      const sig = `${t.at}|${t.fromDocId}|${t.toDocId}|${t.fromRoundNum}|${t.toRoundNum}|${t.value}`;
      if (seenXfer.has(sig)) continue;
      seenXfer.add(sig);
      out.xfer.push({
        at: String(t.at || ""), by: String(t.by || ""),
        from: String(t.fromTableId || ""), to: String(t.toTableId || ""),
        roundNum: Number(t.fromRoundNum) || 0, value: Math.round(Number(t.value) || 0),
        partial: !!t.partial,
      });
    }
  }

  // ── covers — BAR cash & carry discounts (print-log first, pct fallback second)
  try {
    const snap = await getDocsFromServer(query(collection(db, "covers"), where("date", "==", night), limit(1500)));
    snap.forEach((d) => {
      const c = d.data() as Record<string, unknown>;
      if (c.isTableBooking) return; // table discounts already counted above
      const log = Array.isArray(c.walletBillPrintLog) ? (c.walletBillPrintLog as Array<Record<string, unknown>>) : [];
      let captured = false;
      for (const b of log) {
        const disc = Number(b.discount) || 0;
        if (disc <= 0 || b.isDuplicate) continue;
        captured = true;
        const sub = Number(b.subtotal) || 0;
        out.disc.push({
          at: String(b.at || ""), where: "BAR", tableId: String(c.ref || d.id), captain: String(b.by || ""),
          pct: sub > 0 ? Math.round(disc / sub * 100) : 0,
          before: Math.round((Number(b.total) || 0) + disc), amount: Math.round(disc),
          reason: "", approvedBy: "", customer: String(c.name || ""),
          billNo: String(b.invoiceNumber || b.billNumber || ""),
        });
      }
      // fallback: discount applied, settled by wallet with NO fresh bill print
      if (!captured && (Number(c.billDiscountPct) || 0) > 0) {
        const rounds = Array.isArray(c.tabRounds) ? (c.tabRounds as Array<Record<string, unknown>>) : [];
        const items = rounds.filter((rd) => rd && rd.status !== "preparing")
          .flatMap((rd) => (Array.isArray(rd.items) ? rd.items : [])) as Array<{ n: string; p: number; qty: number }>;
        if (items.length) {
          const bd = computeHodBreakdownAdjusted(items as never, Number(c.billDiscountPct) || 0, c.billScOn !== false);
          if ((bd.discount || 0) > 0) out.disc.push({
            at: String(c.lastWalletBillPrintedAt || ""), where: "BAR", tableId: String(c.ref || d.id),
            captain: String(c.activatedBy || ""), pct: Number(c.billDiscountPct) || 0,
            before: Math.round((bd.discount || 0) + (Number((bd as unknown as Record<string, unknown>).grandTotal) || 0)),
            amount: Math.round(bd.discount || 0), reason: "", approvedBy: "", customer: String(c.name || ""), billNo: "",
          });
        }
      }
    });
  } catch (e) { console.warn("[errornotif] covers load", e); }

  // ── KDS — delayed items (punch → bump over 15 min; never-bumped rows count too)
  try {
    const snap = await getDocsFromServer(query(collection(db, "posKDSItems"), where("opNight", "==", night), limit(1500)));
    snap.forEach((d) => {
      const it = { id: d.id, ...(d.data() as Record<string, unknown>) } as unknown as HodKDSItem;
      if (it.status === "voided") return;
      // 🆕 2026-08-02 (owner) — the venue is NOT using the bar KDS screens yet,
      // so drink rows sit un-bumped for hours and drown this list. KITCHEN
      // (food) items only until the bar screens go live.
      if ((it.itemType || "food") === "drink") return;
      const fired = tsMs(it.firedAt);
      if (!fired) return;
      const bumped = it.status === "ready" || it.status === "picked_up";
      const end = bumped ? tsMs(it.readyAt) || nowMs : nowMs;
      const mins = Math.round((end - fired) / 60_000);
      if (mins < 15) return;
      out.delay.push({
        at: fired, item: it.itemName, qty: it.qty || 1, table: it.tableLabel || "—",
        staff: it.staff || "", mins, bumped, bumpedBy: it.readyBy || "",
        severity: mins > 20 ? "red" : "orange",
      });
    });
  } catch (e) { console.warn("[errornotif] kds load", e); }

  } // end per-night loop

  // ── posKOTs — duplicate bills (with reprint reason)
  try {
    const { bills } = await getBillKotPrintsByRange(startMs, endMs);
    for (const b of bills) {
      if (!b.isDuplicate) continue;
      out.dup.push({
        at: b.at, billNumber: b.billNumber || "—", tableId: b.tableId, staff: b.staff,
        total: Math.round(b.total || 0), reason: b.reprintReason || "", approvedBy: b.reprintApprovedBy || "",
        customer: b.customerName || "",
      });
    }
  } catch (e) { console.warn("[errornotif] bills load", e); }

  // ── posKOTs — KOTs whose paper never came out
  try {
    // Range-mode read: explicit time window (latest-600 would undercount
    // multi-night spans); 5000 rows is the safety valve, plenty for 31 nights.
    const kots = await getRecentKotPrints(5000, { startMs, endMs });
    for (const k of kots) {
      if ((k.createdAt || 0) < startMs || (k.createdAt || 0) > endMs) continue;
      const prints = (k as { prints?: Record<string, { status: string; attempts: number; lastError: string | null }> }).prints;
      if (!prints) continue;
      for (const [dest, p] of Object.entries(prints)) {
        if (p.status === "printed" || p.status === "done") continue;
        // give the print server a grace window — freshly-fired chits are "pending" for a few seconds
        if (p.status === "pending" && nowMs - (k.createdAt || 0) < 3 * 60_000) continue;
        out.unprinted.push({
          at: new Date(k.createdAt || nowMs).toISOString(), tableId: k.tableId, staff: k.staff,
          roundNum: k.roundNum, dest, status: p.status, attempts: p.attempts || 0, lastError: p.lastError || "",
        });
      }
    }
  } catch (e) { console.warn("[errornotif] kot prints load", e); }

  // newest first everywhere
  const byAtDesc = <T extends { at: string | number }>(a: T, b: T) => (new Date(a.at).getTime() < new Date(b.at).getTime() ? 1 : -1);
  out.disc.sort(byAtDesc); out.sc.sort(byAtDesc); out.dup.sort(byAtDesc); out.voids.sort(byAtDesc);
  out.xfer.sort(byAtDesc); out.unprinted.sort(byAtDesc);
  out.delay.sort((a, b) => b.mins - a.mins);
  out.open.sort((a, b) => b.amount - a.amount);
  return out;
}

// ── UI ───────────────────────────────────────────────────────────────────────
function Section({ icon, title, count, tone, children, note }: {
  icon: string; title: string; count: number; tone: "red" | "amber" | "grey";
  children: React.ReactNode; note?: string;
}) {
  const [openSec, setOpenSec] = useState(count > 0);
  const border = tone === "red" ? "#7F1D1D" : tone === "amber" ? "#B45309" : "#666";
  return (
    <div style={{ border: "2px solid #000", background: "#fff", boxShadow: SHADOW }}>
      <button onClick={() => setOpenSec((v) => !v)} style={{
        width: "100%", textAlign: "left", padding: "10px 14px", display: "flex", justifyContent: "space-between",
        alignItems: "center", background: count > 0 ? (tone === "red" ? "#FEF2F2" : tone === "amber" ? "#FFFBEB" : "#F4F4F0") : "#F0FDF4",
        borderBottom: openSec ? "2px solid #000" : "none", cursor: "pointer",
      }}>
        <span style={{ fontWeight: 900, fontSize: 14 }}>{icon} {title}</span>
        <span style={{ fontWeight: 900, fontFamily: "monospace", fontSize: 13, padding: "2px 10px",
          border: "2px solid #000", background: count > 0 ? border : "#16a34a", color: "#fff" }}>
          {count > 0 ? count : "✓ 0"}
        </span>
      </button>
      {openSec && (
        <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 6, maxHeight: 420, overflowY: "auto" }}>
          {note && <div style={{ fontSize: 11, fontWeight: 700, color: "#555" }}>{note}</div>}
          {count === 0
            ? <div style={{ fontSize: 12, fontWeight: 700, color: "#166534" }}>Nothing tonight — all clear.</div>
            : children}
        </div>
      )}
    </div>
  );
}
const Card = ({ children, tone = "red" as "red" | "amber" | "grey" }: { children: React.ReactNode; tone?: "red" | "amber" | "grey" }) => (
  <div style={{
    border: `2px solid ${tone === "red" ? "#7F1D1D" : tone === "amber" ? "#B45309" : "#999"}`,
    background: tone === "red" ? "#FEF2F2" : tone === "amber" ? "#FFFBEB" : "#FAFAFA",
    padding: "8px 10px", fontSize: 12, fontWeight: 700, color: "#222",
    display: "flex", gap: 12, flexWrap: "wrap", alignItems: "baseline",
  }}>{children}</div>
);
const Money = ({ v, color = "#B91C1C" }: { v: number; color?: string }) => (
  <b style={{ fontFamily: "monospace", fontSize: 14, color }}>₹{Math.round(v).toLocaleString("en-IN")}</b>
);

// Every night string from `from` to `to` inclusive, capped at 31 nights.
function nightsBetween(from: string, to: string): string[] {
  const a = from <= to ? from : to, b = from <= to ? to : from;
  const outN: string[] = [];
  const d = new Date(`${a}T12:00:00+05:30`);
  for (let i = 0; i < 31; i++) {
    const s = d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    outN.push(s);
    if (s >= b) break;
    d.setDate(d.getDate() + 1);
  }
  return outN;
}

export default function ErrorNotificationsPage() {
  const night = getOperationalNightStr();
  // 🆕 2026-08-04 (owner) — date-range picker + CSV download so the boss can
  // pull a span of nights and share each captain's errors with them.
  const [from, setFrom] = useState(night);
  const [to, setTo] = useState(night);
  const [loadedRange, setLoadedRange] = useState<[string, string]>([night, night]);
  const [data, setData] = useState<AllData>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<number>(0);

  const refresh = async (f = from, t = to) => {
    setLoading(true);
    try { setData(await loadAll(nightsBetween(f, t))); setLoadedAt(Date.now()); setLoadedRange([f, t]); }
    finally { setLoading(false); }
  };
  useEffect(() => { refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const past3 = Date.now() >= threeAmMs(night);
  const openRows = data.open;
  const lateOpen = useMemo(() => openRows.filter((r) => r.past3am), [openRows]);
  const discTotal = useMemo(() => data.disc.reduce((s, r) => s + r.amount, 0), [data.disc]);
  const singleNight = loadedRange[0] === loadedRange[1];
  const rangeLabel = singleNight ? `Night ${loadedRange[0]}` : `Nights ${loadedRange[0]} → ${loadedRange[1]}`;

  const downloadCsv = () => {
    const esc = (v: string | number) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const row = (cells: Array<string | number>) => L.push(cells.map(esc).join(","));
    const L: string[] = [];
    L.push("HOD ERROR NOTIFICATIONS REPORT");
    row(["Range", `${loadedRange[0]} to ${loadedRange[1]}`]);
    row(["Downloaded", new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })]);
    L.push("");
    L.push(`IN-HOUSE DISCOUNTS BY CAPTAINS (${data.disc.length}) — total given Rs ${Math.round(discTotal)}`);
    row(["WHEN", "WHERE", "TABLE/REF", "CAPTAIN", "CUSTOMER", "% OFF", "BILL BEFORE (Rs)", "GIVEN (Rs)", "BILL NO", "REASON", "APPROVED BY"]);
    data.disc.forEach((r) => row([fmtT(r.at), r.where, r.tableId, r.captain, r.customer, r.pct, Math.round(r.before), Math.round(r.amount), r.billNo, r.reason, r.approvedBy]));
    L.push("");
    L.push(`SERVICE CHARGE TOGGLED OFF / WAIVED (${data.sc.length})`);
    row(["WHEN", "TABLE", "BY", "KIND", "SC BEFORE (Rs)", "SC AFTER (Rs)", "TAB (Rs)", "CUSTOMER", "REASON", "IN TOTALS?"]);
    data.sc.forEach((r) => row([fmtT(r.at), r.tableId, r.by, r.actions, Math.round(r.scBefore), Math.round(r.scAfter), Math.round(r.tabTotal), r.customer, r.reason, r.waived ? "YES (final waiver)" : "NO (live toggle)"]));
    L.push("");
    L.push(`BILL REPRINTS / DUPLICATES (${data.dup.length})`);
    row(["WHEN", "BILL NO", "TABLE", "STAFF", "CUSTOMER", "TOTAL (Rs)", "REASON", "APPROVED BY"]);
    data.dup.forEach((r) => row([fmtT(r.at), r.billNumber, r.tableId, r.staff, r.customer, Math.round(r.total), r.reason, r.approvedBy]));
    L.push("");
    L.push(`BILL / ITEM VOIDS (${data.voids.length})`);
    row(["WHEN", "TABLE", "ROUND", "VOIDED BY", "CAPTAIN", "CUSTOMER", "KIND", "ITEMS", "VALUE LOST (Rs)", "REASON"]);
    data.voids.forEach((r) => row([fmtT(r.at), r.tableId, r.roundNum, r.by, r.captain, r.customer, r.voidKind === "bill-void" ? "WHOLE BILL" : "ITEMS", r.items.map((it) => `${it.n} x${it.qty}`).join(" | "), Math.round(r.valueLost), r.reason]));
    L.push("");
    L.push(`UNSETTLED TABLES PAST 3:00 AM (${lateOpen.length})`);
    row(["TABLE", "FLOOR", "CUSTOMER", "CAPTAIN", "RUNNING TAB (Rs)", "OPENED"]);
    lateOpen.forEach((r) => row([r.tableId, r.floor, r.customer, r.captain, Math.round(r.amount), r.openedAt ? fmtT(r.openedAt) : ""]));
    L.push("");
    L.push(`DELAYED KITCHEN ITEMS — PUNCH TO BUMP OVER 15 MIN (${data.delay.length})`);
    row(["WHEN FIRED", "ITEM", "QTY", "TABLE", "PUNCHED BY", "MINUTES", "BUMPED?", "BUMPED BY", "SEVERITY"]);
    data.delay.forEach((r) => row([fmtT(r.at), r.item, r.qty, r.table, r.staff, r.mins, r.bumped ? "YES" : "NOT BUMPED", r.bumpedBy, r.severity === "red" ? "RED (>20 min)" : "AMBER (15-20 min)"]));
    L.push("");
    L.push(`KOTS THAT NEVER PRINTED ON PAPER (${data.unprinted.length})`);
    row(["WHEN", "TABLE", "ROUND", "STAFF", "PRINTER", "STATUS", "ATTEMPTS", "LAST ERROR"]);
    data.unprinted.forEach((r) => row([fmtT(r.at), r.tableId, r.roundNum, r.staff, r.dest, r.status.toUpperCase(), r.attempts, r.lastError]));
    L.push("");
    L.push(`TABLE-TO-TABLE TRANSFERS (${data.xfer.length})`);
    row(["WHEN", "BY", "FROM", "TO", "ROUND", "SCOPE", "VALUE (Rs)"]);
    data.xfer.forEach((r) => row([fmtT(r.at), r.by, r.from, r.to, r.roundNum, r.partial ? "PART OF ROUND" : "WHOLE ROUND", Math.round(r.value)]));
    const blob = new Blob(["\uFEFF" + L.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `HOD-ERROR-NOTIFICATIONS-${loadedRange[0]}${singleNight ? "" : `_to_${loadedRange[1]}`}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 1100 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <div style={{ fontWeight: 900, fontSize: 16 }}>⚠️ Error Notifications · {rangeLabel}</div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {loadedAt > 0 && <span style={{ fontSize: 11, fontWeight: 700, color: "#555" }}>updated {fmtT(loadedAt)}</span>}
          <label style={{ fontSize: 11, fontWeight: 800 }}>From{" "}
            <input type="date" value={from} max={night} onChange={(e) => setFrom(e.target.value)}
              style={{ padding: "4px 6px", border: "2px solid #000", fontWeight: 700, fontSize: 12 }} />
          </label>
          <label style={{ fontSize: 11, fontWeight: 800 }}>To{" "}
            <input type="date" value={to} max={night} onChange={(e) => setTo(e.target.value)}
              style={{ padding: "4px 6px", border: "2px solid #000", fontWeight: 700, fontSize: 12 }} />
          </label>
          <button onClick={() => refresh()} disabled={loading || !from || !to} style={{ padding: "6px 14px", fontWeight: 900, fontSize: 13,
            border: "2px solid #000", background: loading ? "#ddd" : "#FF90E8", boxShadow: SHADOW, cursor: "pointer" }}>
            {loading ? "Loading…" : "↻ Load"}
          </button>
          <button onClick={downloadCsv} disabled={loading} style={{ padding: "6px 14px", fontWeight: 900, fontSize: 13,
            border: "2px solid #000", background: loading ? "#ddd" : "#FFC900", boxShadow: SHADOW, cursor: "pointer" }}>
            ⬇ Download CSV
          </button>
        </div>
      </div>

      <Section icon="💸" title={`In-house discounts by captains${discTotal > 0 ? ` · ₹${Math.round(discTotal).toLocaleString("en-IN")} given` : ""}`} count={data.disc.length} tone="red"
        note="All floors incl. bar cash & carry. Aggregator platform discounts are NOT listed (business deals, not captain favours).">
        {data.disc.map((r, i) => (
          <Card key={i}>
            <span>{fmtT(r.at)}</span>
            <b>{r.where} · {r.tableId}</b>
            <span>👤 {r.captain || "—"}</span>
            {r.customer && <span>🙋 {r.customer}</span>}
            <span>{r.pct}% off</span>
            <span>bill before: <Money v={r.before} color="#222" /></span>
            <span>given: <Money v={r.amount} /></span>
            {r.billNo && <span>🧾 {r.billNo}</span>}
            <span>📝 {r.reason || <i style={{ color: "#999" }}>no reason logged</i>}</span>
            <span>✅ approved by: {r.approvedBy || <i style={{ color: "#999" }}>—</i>}</span>
          </Card>
        ))}
      </Section>

      <Section icon="🚫" title="Service charge toggled off / waived" count={data.sc.length} tone="amber"
        note="One row per table — all steps of the same incident (toggle, reduce, waiver) are combined. Full step-by-step trail in Audit → Service Charges.">
        {data.sc.map((r, i) => (
          <Card key={i} tone={r.waived ? "amber" : "grey"}>
            <span>{fmtT(r.at)}</span>
            <b>Table {r.tableId}</b>
            {r.customer && <span>🙋 {r.customer}</span>}
            <span>👤 {r.by || "—"}</span>
            <span>{r.waived ? "SC waived" : "SC toggled off"}</span>
            <span>SC ₹{Math.round(r.scBefore)} → ₹{Math.round(r.scAfter)}</span>
            {r.tabTotal > 0 && <span>tab ₹{Math.round(r.tabTotal).toLocaleString("en-IN")}</span>}
            {r.actions.includes("→") && <span style={{ color: "#666" }}>· {r.actions}</span>}
            <span>📝 {r.reason || <i style={{ color: "#999" }}>no reason</i>}</span>
          </Card>
        ))}
      </Section>

      <Section icon="🧾" title="Bill reprints (duplicates)" count={data.dup.length} tone="amber">
        {data.dup.map((r, i) => (
          <Card key={i} tone="amber">
            <span>{fmtT(r.at)}</span>
            <b>{r.billNumber}</b>
            <span>Table {r.tableId}</span>
            {r.customer && <span>🙋 {r.customer}</span>}
            <span>👤 {r.staff || "—"}</span>
            <Money v={r.total} color="#92400E" />
            <span>📝 {r.reason || <i style={{ color: "#999" }}>no reason logged</i>}</span>
            <span>✅ approved by: {r.approvedBy || <i style={{ color: "#999" }}>—</i>}</span>
          </Card>
        ))}
      </Section>

      <Section icon="🗑" title="Bill / item voids" count={data.voids.length} tone="red">
        {data.voids.map((r, i) => (
          <Card key={i}>
            <span>{fmtT(r.at)}</span>
            <b>Table {r.tableId} · R{r.roundNum}</b>
            {r.customer && <span>🙋 {r.customer}</span>}
            <span>👤 voided by {r.by || "—"}</span>
            {r.captain && r.captain !== r.by && <span>captain: {r.captain}</span>}
            <span>{r.voidKind === "bill-void" ? "WHOLE BILL" : "items"}: {r.items.map((it) => `${it.n} ×${it.qty}`).join(", ") || "—"}</span>
            <span>lost: <Money v={r.valueLost} /></span>
            <span>📝 {r.reason || <i style={{ color: "#999" }}>no reason</i>}</span>
          </Card>
        ))}
      </Section>

      <Section icon="🌙" title="Unsettled tables past 3:00 AM" count={lateOpen.length} tone="red"
        note={lateOpen.length > 0 || past3 || openRows.length === 0
          ? "Tables still open past 3 AM — every one of these should be settled or explained."
          : `Night in progress — ${openRows.length} table(s) currently running. They appear here as errors only after 3:00 AM.`}>
        {lateOpen.map((r, i) => (
          <Card key={i}>
            <b>Table {r.tableId}{r.floor ? ` · ${r.floor}` : ""}</b>
            {r.customer && <span>🙋 {r.customer}</span>}
            <span>👤 {r.captain || "—"}</span>
            <span>running tab: <Money v={r.amount} /></span>
            {r.openedAt && <span>opened {fmtT(r.openedAt)}</span>}
          </Card>
        ))}
      </Section>

      <Section icon="⏱" title="Delayed kitchen items (punch → bump over 15 min)" count={data.delay.length} tone="amber"
        note="Time from PRINT KOT to the chef pressing BUMP on the kitchen screen. Orange = 15–20 min, red = over 20 min or never bumped. Drinks are excluded — the bar KDS screens aren't in use yet.">
        {data.delay.map((r, i) => (
          <Card key={i} tone={r.severity === "red" ? "red" : "amber"}>
            <span>{fmtT(r.at)}</span>
            <b>{r.item} ×{r.qty}</b>
            <span>Table {r.table}</span>
            <span>👤 {r.staff || "—"}</span>
            <b style={{ color: r.severity === "red" ? "#B91C1C" : "#B45309" }}>
              {r.bumped ? `${r.mins} min to bump` : `NOT BUMPED YET · ${r.mins} min`}
            </b>
            {r.bumped && r.bumpedBy && <span>👨‍🍳 {r.bumpedBy}</span>}
          </Card>
        ))}
      </Section>

      <Section icon="🖨" title="KOTs that never printed on paper" count={data.unprinted.length} tone="red"
        note="The kitchen chit for these rounds is stuck or failed at the printer — the kitchen may never have seen the order.">
        {data.unprinted.map((r, i) => (
          <Card key={i}>
            <span>{fmtT(r.at)}</span>
            <b>Table {r.tableId} · R{r.roundNum}</b>
            <span>👤 {r.staff || "—"}</span>
            <span>printer: {r.dest}</span>
            <b style={{ color: "#B91C1C" }}>{r.status.toUpperCase()}{r.attempts ? ` ×${r.attempts}` : ""}</b>
            {r.lastError && <span style={{ color: "#7F1D1D" }}>{r.lastError}</span>}
          </Card>
        ))}
      </Section>

      <Section icon="🔀" title="Table-to-table transfers" count={data.xfer.length} tone="grey"
        note="Every round or item moved between tables tonight — worth a glance for bill-shuffling.">
        {data.xfer.map((r, i) => (
          <Card key={i} tone="grey">
            <span>{fmtT(r.at)}</span>
            <b>{r.from} → {r.to}</b>
            <span>R{r.roundNum}{r.partial ? " (part of round)" : " (whole round)"}</span>
            <span>👤 {r.by || "—"}</span>
            <span>value: <Money v={r.value} color="#222" /></span>
          </Card>
        ))}
      </Section>

      <div style={{ fontSize: 11, fontWeight: 700, color: "#555" }}>
        Snapshot loads when you open this tab — pick a date range and tap ↻ Load (max 31 nights), then ⬇ Download CSV to share with the captains. Same night window as Audit (noon to noon).
      </div>
    </div>
  );
}
