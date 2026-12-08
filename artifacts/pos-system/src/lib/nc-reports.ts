// 🆕 2026-12-08 (auditor points 3 + 6) — READ-ONLY NC report builders.
//   • NC ITEM-WISE CSV — one row per item given as NC (comp / owner / ladies /
//     bill due + legacy captain-comped tables), in the auditor's "MenuItem
//     Report" layout (Ticket No … Total, with a grand-total row on top and
//     bottom).
//   • DUE PAYMENTS CSV — one row per BILL DUE with status, settle date, mode,
//     who collected and the WhatsApp notice result.
// Nothing here writes to Firestore, and nothing feeds the Sales/GST numbers.

import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "./firebase";
import { isHodItemTobacco } from "./firestore-hod";
import type { BillDueDoc } from "./bill-due";

export type NcDept = "LIQUOR" | "FOOD" | "NAB" | "SMOKE";
export type MenuLookup = (normName: string) => { group: string; isAlcohol: boolean } | undefined;

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const normItemName = (n: string) => String(n || "").toLowerCase().replace(/\s+/g, " ").trim();

/** "2026-12-08" → "08-Dec-26" (auditor file format). */
export function ncBusinessDate(night: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(night || "");
  if (!m) return night || "";
  return `${m[3]}-${MON[Number(m[2]) - 1] || m[2]}-${m[1].slice(2)}`;
}
const dmy = (night: string) => { const [y, m, d] = (night || "").split("-"); return `${d}/${m}/${y}`; };

export function ncDeptOf(it: { n?: string; t?: string; alc?: boolean }, menu?: MenuLookup): NcDept {
  const name = String(it.n || "");
  const info = menu?.(normItemName(name));
  if (it.t === "food" || (it.t == null && info?.group === "food")) return "FOOD";
  if (isHodItemTobacco({ n: name })) return "SMOKE";
  if (it.alc === false || (it.alc == null && info && !info.isAlcohol)) return "NAB";
  return "LIQUOR";
}

/** Serving size from the item name (30ml / Bottle / Half …), else "Each". */
export function servingSizeOf(name: string): string {
  const s = String(name || "");
  const ml = /(\d{2,4})\s*ml\b/i.exec(s);
  if (ml) return `${ml[1]}ml`;
  if (/\b(bottle|btl)\b/i.test(s)) return "Bottle";
  if (/\bpint\b/i.test(s)) return "Pint";
  if (/\bpitcher\b/i.test(s)) return "Pitcher";
  if (/\bhalf\b/i.test(s)) return "Half";
  if (/\bfull\b/i.test(s)) return "Full";
  if (/\bpeg\b/i.test(s)) return "Peg";
  return "Each";
}

export interface NcItemRow {
  ticket: string; night: string; item: string; size: string; dept: NcDept;
  by: string; reason: string; comment: string; qty: number; unit: number; total: number;
}

/** Legacy captain-comped table (whole table comped to ₹0, not on the NC ledger). */
export interface CompTableLite {
  id: string; night: string; tableId: string; customerName: string;
  captain: string; reason: string; approvedBy: string; billNo: string;
  items: Array<{ n: string; p: number; qty: number; t?: string; alc?: boolean }>;
}

const REASON: Record<string, string> = {
  comp: "NC Comp", owner: "Owner", ladies: "Ladies Free Drinks", billdue: "Bill Due",
};

/** Explode NC ledger docs + legacy comp tables into item rows for the range. */
export function buildNcItemRows(
  docs: BillDueDoc[], compTables: CompTableLite[], start: string, end: string, menu?: MenuLookup,
): NcItemRow[] {
  const inRange = (n: string) => !!n && n >= start && n <= end;
  const out: NcItemRow[] = [];
  const push = (ticket: string, night: string, by: string, reason: string, comment: string,
    items: Array<{ n: string; p: number; qty: number; t?: string; alc?: boolean }>) => {
    for (const it of items || []) {
      const qty = Number(it.qty) || 0;
      if (qty <= 0) continue;
      const unit = Number(it.p) || 0;
      out.push({
        ticket, night, item: String(it.n || "—"), size: servingSizeOf(it.n), dept: ncDeptOf(it, menu),
        by, reason, comment, qty, unit, total: Math.round(unit * qty * 100) / 100,
      });
    }
  };
  const seen = new Set<string>();
  for (const d of docs) {
    if (!d || d.status === "voided") continue;
    if (d.id) { if (seen.has(d.id)) continue; seen.add(d.id); }
    const kind = d.kind || "comp";
    const reason = REASON[kind] || "NC";
    const who = [d.guestName || d.customerName, d.role && d.role !== "OTHER" ? d.role : "", d.approvedBy ? `approved by ${d.approvedBy}` : ""]
      .filter(Boolean).join(" · ");
    const rounds = d.rounds || [];
    if (rounds.length > 0) {
      const serials = d.roundInvoiceNumbers || [];
      rounds.forEach((r, i) => {
        if (!inRange(r.night)) return;
        const serialHere = kind === "billdue"
          ? (serials.length === rounds.length ? serials[i] : serials.join(" | "))
          : "";
        const ticket = serialHere || d.ncInvoiceNumber || (d.sourceInvoiceNumbers || [])[0] || d.token || (d.id || "").slice(-6).toUpperCase();
        const comment = [who, r.note || ""].filter(Boolean).join(" · ");
        push(ticket, r.night, r.by || d.staff || "", reason, comment, r.items);
      });
    } else {
      const night = d.operationalNight;
      if (!inRange(night)) continue;
      // partial bill-due receivables carry NO items (sale lives on the table
      // invoice) — nothing to itemise, so they never appear here.
      const ticket = d.ncInvoiceNumber || d.sourceInvoiceNumber || d.token || (d.id || "").slice(-6).toUpperCase();
      push(ticket, night, d.staff || "", reason, who, d.items || []);
    }
  }
  for (const c of compTables) {
    if (!inRange(c.night)) continue;
    const comment = [c.customerName, c.tableId ? `Table ${c.tableId}` : "", c.approvedBy ? `approved by ${c.approvedBy}` : ""]
      .filter(Boolean).join(" · ");
    push(c.billNo || c.id.slice(-6).toUpperCase(), c.night, c.captain, c.reason ? `Captain Comp — ${c.reason}` : "Captain Comp", comment, c.items);
  }
  out.sort((a, b) => a.night.localeCompare(b.night) || a.ticket.localeCompare(b.ticket) || a.item.localeCompare(b.item));
  return out;
}

const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function generatedOn(now = new Date()): string {
  const p2 = (x: number) => String(x).padStart(2, "0");
  const h = now.getHours();
  return `${p2(now.getDate())}-${MON[now.getMonth()]}-${now.getFullYear()} ${p2(h % 12 || 12)}:${p2(now.getMinutes())} ${h >= 12 ? "PM" : "AM"}`;
}

/** CSV in the auditor's NC "MenuItem Report" layout. */
export function ncItemwiseCsv(rows: NcItemRow[], start: string, end: string, now = new Date()): string {
  const qty = rows.reduce((s, r) => s + r.qty, 0);
  const tot = rows.reduce((s, r) => s + r.total, 0);
  const avg = qty > 0 ? tot / qty : 0;
  const blank = ",,,,,,,,,,";
  const L: string[] = [];
  L.push(["MenuItem Report", "House of Dopamine(House of Dopamine)", `From : ${dmy(start)}  To : ${dmy(end)}`, `Generated On : ${generatedOn(now)}`, "", "", "", "", "", "", ""].map(esc).join(","));
  L.push(blank);
  L.push(["Ticket No", "Business Date", "Item Name", "Serving Size", "Department", "NC By (Employee)", "Reason", "Comment", "Quantity", "Unit Price", "Total"].join(","));
  L.push(blank);
  L.push(["House of Dopamine", "", "", "", "", "", "", "", qty, money(avg), money(tot)].map(esc).join(","));
  for (const r of rows) {
    L.push([r.ticket, ncBusinessDate(r.night), r.item, r.size, r.dept, r.by, r.reason, r.comment, r.qty, money(r.unit), money(r.total)].map(esc).join(","));
  }
  L.push(blank);
  L.push(["Total", "", "", "", "", "", "", "", qty, money(avg), money(tot)].map(esc).join(","));
  return L.join("\n");
}

/** Legacy captain-comped tables (complimentary, NOT ncComp — those are already
 *  on the NC ledger) whose night falls in the range. Single-field equality
 *  query (auto-indexed); the date filter runs client-side. Read-only. */
export async function fetchCompTablesForRange(start: string, end: string): Promise<CompTableLite[]> {
  const out = new Map<string, CompTableLite>();
  for (const col of ["tableReservations", "tableHistory"]) {
    try {
      const snap = await getDocs(query(collection(db, col), where("complimentary", "==", true)));
      snap.forEach((d) => {
        const r = d.data() as Record<string, any>;
        const night = String(r.date || "").slice(0, 10);
        if (!night || night < start || night > end || r.ncComp === true) return;
        if (/void|cancel/i.test(String(r.status || ""))) return;
        const key = String(r.reservationId || r.bookingRef || d.id);
        if (out.has(key)) return;
        const items = ((r.tabRounds || []) as Array<{ items?: any[] }>).flatMap((rd) => rd.items || [])
          .map((it: any) => ({ n: String(it.n || ""), p: Number(it.p) || 0, qty: Number(it.qty) || 0, t: it.t, alc: it.alc }));
        out.set(key, {
          id: d.id, night, tableId: String(r.tableId || ""), customerName: String(r.customerName || ""),
          captain: String(r.captainName || r.createdBy || ""), reason: String(r.complimentaryReason || ""),
          approvedBy: String(r.complimentaryApprovedBy || ""), billNo: String(r.invoiceNumber || ""),
          items,
        });
      });
    } catch (e) {
      console.warn("[nc-reports] comp tables fetch failed", col, e);
      throw new Error("Could not read captain comp tables — check the connection and try again.");
    }
  }
  return [...out.values()];
}

// ── DUE PAYMENTS ─────────────────────────────────────────────────────────────

const istDate = (ms: number) => new Date(ms).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
const istTime = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
const isoMs = (iso?: string | null) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : 0; };

export function dueStatusOf(d: BillDueDoc): "PAID" | "PART-PAID" | "PENDING" {
  const paid = Number(d.amountPaid || 0);
  if (d.status === "cleared") return "PAID";
  return paid > 0.5 ? "PART-PAID" : "PENDING";
}
const methodLabel = (m: string, promoter?: string | null) =>
  m === "promoter" ? `PROMOTER PAY${promoter ? ` (${promoter})` : ""}` : String(m || "").toUpperCase();

export function placeOf(d: BillDueDoc): string {
  if (d.tableId) return `Table ${d.tableId}`;
  const note = (d.rounds || []).map((r) => r.note || "").join(" ");
  const m = /Table\s+([A-Za-z0-9-]+)/.exec(note);
  if (m) return `Table ${m[1]}`;
  if (d.id?.startsWith("bdp_")) return "Table";
  return d.staffEmployeeId ? "Table (captain)" : "Bar";
}
export function billNosOfDue(d: BillDueDoc): string[] {
  const nos = [...(d.roundInvoiceNumbers || []), ...(d.sourceInvoiceNumbers || [])];
  if (d.sourceInvoiceNumber) nos.push(d.sourceInvoiceNumber);
  return [...new Set(nos.filter(Boolean))];
}
export function billedOfDue(d: BillDueDoc): number {
  const r = (d.rounds || []).reduce((s, x) => s + (Number(x.total) || 0), 0);
  return Math.round(r || Number(d.totalBill) || Number(d.amountDue) || 0);
}
export function waStatusOf(d: BillDueDoc): string {
  const log = d.waNotices || [];
  if (!log.length) return "";
  const last = log[log.length - 1];
  const when = last.at ? `${istDate(isoMs(last.at))} ${istTime(isoMs(last.at))}` : "";
  return last.ok ? `✅ SENT ${when}` : `❌ FAILED ${when}${last.error ? ` (${last.error})` : ""}`;
}

/** BILL DUE tabs whose punch (creation or any round) falls in the range. */
export function dueRowsForRange(docs: BillDueDoc[], start: string, end: string): BillDueDoc[] {
  const inR = (n?: string | null) => !!n && n >= start && n <= end;
  const byId = new Map<string, BillDueDoc>();
  for (const d of docs) {
    if (d.kind !== "billdue" || d.status === "voided") continue;
    const hit = inR(d.operationalNight) || (d.rounds || []).some((r) => inR(r.night));
    if (hit) byId.set(d.id || `${d.operationalNight}|${d.customerName}`, d);
  }
  return [...byId.values()].sort((a, b) =>
    (a.operationalNight || "").localeCompare(b.operationalNight || "") || (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
}

export function duePaymentsCsv(rows: BillDueDoc[], label: string, now = new Date()): string {
  const L: string[] = [];
  const sum = { billed: 0, paid: 0, bal: 0 };
  const counts = { PAID: 0, "PART-PAID": 0, PENDING: 0 } as Record<string, number>;
  const body: string[] = [];
  for (const d of rows) {
    const createdMs = (d.createdAt?.seconds || 0) * 1000 || isoMs((d.rounds || [])[0]?.at);
    const billed = billedOfDue(d);
    const paid = Math.round(Number(d.amountPaid || 0));
    const bal = Math.max(0, Math.round(Number(d.balanceDue ?? billed - paid)));
    const st = dueStatusOf(d);
    counts[st]++; sum.billed += billed; sum.paid += paid; sum.bal += st === "PAID" ? 0 : bal;
    const pays = d.payments || [];
    const lastPay = pays[pays.length - 1];
    const settleMs = isoMs(d.clearedAt) || isoMs(lastPay?.at);
    const modes = [...new Set(pays.map((p) => methodLabel(p.method, p.promoterName)))].join(" + ");
    const collectors = [...new Set(pays.map((p) => p.by).filter(Boolean))].join(" + ");
    const payDetail = pays.map((p) => `Rs${Math.round(p.amount)} ${methodLabel(p.method, p.promoterName)}${p.by ? ` by ${p.by}` : ""}${p.at ? ` on ${istDate(isoMs(p.at))}` : ""}`).join(" | ");
    const punchedBy = [...new Set([(d.rounds || [])[0]?.by || d.staff || ""].filter(Boolean))].join(" + ");
    body.push([
      d.guestName || d.customerName || "", String(d.customerPhone || "").replace(/\D/g, "").slice(-10),
      createdMs ? istDate(createdMs) : ncBusinessDate(d.operationalNight), createdMs ? istTime(createdMs) : "",
      placeOf(d), billNosOfDue(d).join(" | ") || d.ncInvoiceNumber || "", billed,
      punchedBy, d.approvedBy || "", st, paid, st === "PAID" ? 0 : bal,
      settleMs && pays.length ? istDate(settleMs) : "", modes, collectors, payDetail, waStatusOf(d),
    ].map(esc).join(","));
  }
  L.push(esc("HOUSE OF DOPAMINE — DUE PAYMENTS (BILL DUE) REPORT"));
  L.push(["Period", label].map(esc).join(","));
  L.push(["Generated", generatedOn(now)].map(esc).join(","));
  L.push(["Bills", rows.length, "Paid", counts.PAID, "Part-paid", counts["PART-PAID"], "Pending", counts.PENDING].map(esc).join(","));
  L.push(["Total billed (Rs)", sum.billed, "Collected (Rs)", sum.paid, "Still due (Rs)", sum.bal].map(esc).join(","));
  L.push("Note: BILL DUE sales are already counted in the GST/Sales report on the night they were billed. This sheet only tracks collection.");
  L.push("");
  L.push(["Guest Name", "Phone", "Date", "Time", "Table / Bar", "Bill No", "Amount (Rs)", "Punched By", "Approved By", "Status", "Paid (Rs)", "Balance (Rs)", "Settle Date", "Mode", "Collected By", "Payment Detail", "WhatsApp"].join(","));
  L.push(...body);
  if (!rows.length) L.push("(no bill dues in this period)");
  L.push("");
  L.push(["TOTAL", "", "", "", "", "", sum.billed, "", "", "", sum.paid, sum.bal].map(esc).join(","));
  return L.join("\n");
}

/** "2026-12" → { start: "2026-12-01", end: "2026-12-31" }. */
export function monthBounds(ym: string): { start: string; end: string } {
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${ym}-01`, end: `${ym}-${String(last).padStart(2, "0")}` };
}

export function downloadTextFile(filename: string, text: string): void {
  const blob = new Blob(["\uFEFF" + text], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
