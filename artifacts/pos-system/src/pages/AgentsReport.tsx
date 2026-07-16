// ─────────────────────────────────────────────────────────────────────
// 🆕 2026-06-05 — AGENTS REPORT (Boss Mode → Agents tab)
// Per-agent performance for DOOR, BAR and CAPTAIN modes, scoped to one
// operational night. Every metric is attributed to the staffer who
// performed the action (the name stamped on the underlying Firestore doc)
// and displayed with their EMPLOYEE ID (mapped from the staff roster).
//
// ATTRIBUTION (the field that records WHO did each action):
//  • DOOR    — covers.activatedBy (check-in scan + cover activated),
//              tableReservations.createdBy (tables created at the door),
//              tableReservations.cancelledBy (bookings cancelled).
//  • BAR     — cover.transactions[].staff (recharge `*_topup` / redeem
//              `activate`), cover.activatedBy for walkin_bar covers,
//              cover.walletBillPrintLog[].by (reprints + discount),
//              cover.billVoidedBy (void bills), billDue.clearedBy (NC
//              discount — the leak this report also surfaces).
//  • CAPTAIN — tableReservations.captainName (handled + billed + discount
//              + SC + tax), voidLog[].by (void bills), cancelledBy.
//
// SCOPE: bar covers (!isTableBooking) are attributed under BAR; table
// covers feed CAPTAIN via the reservation. Door check-in covers are bar/
// table-agnostic entry covers (not walkin_bar, not table) attributed by
// activatedBy = the door staffer who scanned them in.
//
// ⚠️ LIMITS (told to Khushi): discount / SC / tax persist only from
// v3.224+ (older bills count 0 in those columns); a captain hand-off
// without a formal reassignment credits only the FINAL captainName.
// ─────────────────────────────────────────────────────────────────────
import { useEffect, useMemo, useState } from "react";
import { useStaff } from "@/lib/staff-context";
import {
  subscribeToCoversForNight, subscribeToHodReservations, subscribeToTableHistory,
  subscribeToBookingsForNights,
  computeHodBreakdown, computeHodBreakdownAdjusted,
  type HodCover, type HodTableReservation, type HodBooking,
} from "@/lib/firestore-hod";
import { subscribeBillDue, fetchBillDueForNight, type BillDueDoc } from "@/lib/bill-due";
import { getOperationalNightStr } from "@/lib/utils-pos";

// ── helpers ───────────────────────────────────────────────────────────
const fmtRs = (n: number) => "₹" + Math.round(n || 0).toLocaleString("en-IN");
const fmtN = (n: number) => (n || 0).toLocaleString("en-IN");
// 🆕 2026-07-01 (Khushi) — compact duration for the captain "Avg Settle" col.
const fmtDur = (ms: number) => {
  if (!ms || ms < 0 || !isFinite(ms)) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), ss = s % 60;
  if (m < 60) return ss ? `${m}m ${ss}s` : `${m}m`;
  const h = Math.floor(m / 60), mm = m % 60;
  return `${h}h ${mm}m`;
};
// Normalize an actor name for grouping: drop a trailing "(...)" suffix
// (e.g. "Aman (bar wallet open)") and collapse whitespace.
const normName = (s?: string) => (s || "").replace(/\s*\(.*?\)\s*$/, "").replace(/\s+/g, " ").trim();
const keyName = (s?: string) => normName(s).toLowerCase();

const nextDayStr = (d: string) => {
  const dt = new Date(d + "T12:00:00");
  if (isNaN(dt.getTime())) return d;
  dt.setDate(dt.getDate() + 1);
  return dt.toISOString().slice(0, 10);
};
const mergeById = <T extends { _docId?: string; id?: string }>(a: T[], b: T[]): T[] => {
  const m = new Map<string, T>();
  for (const x of [...a, ...b]) {
    const k = (x as any)._docId || (x as any).id || JSON.stringify(x);
    m.set(k, x);
  }
  return Array.from(m.values());
};

// Per-agent metric buckets ----------------------------------------------
// 🆕 2026-07-07 (Khushi) — "COLLECTED CASH" drill-in row: one entry per cash
// payment this staffer physically took, so the Boss can tap the column total
// and see exactly which tables/wallets the cash came from at tally time.
interface CashRow {
  tableId: string; customerName: string; phone: string; at: string;
  amount: number; note: string;
}
interface DoorAgg {
  scanned: number;
  covCount: number; covAmt: number;
  tables: number; wTable: number; wAggr: number; wCorp: number;
  cancCount: number; cancAmt: number;
  // 💵 cash physically collected at the door (cash slice of wallet activations).
  cashAmt: number; cashDetail: CashRow[];
}
interface BarAgg {
  rcCount: number; rcAmt: number;
  rdCount: number; rdAmt: number;
  wiCount: number; wiAmt: number;
  reprints: number;
  // 💵 cash physically collected at the bar (cash / cash-part-of-split recharges;
  // bar walk-ins collect money ONLY via recharge, so this covers them too).
  cashAmt: number; cashDetail: CashRow[];
  discCount: number; discAmt: number;
  // Combined voids kept for continuity (= voided bills + voided items/rounds).
  voidCount: number; voidAmt: number;
  // 🆕 2026-07-06 (Khushi) — split so Boss can drill each separately:
  //   voided BILLS  = whole-wallet-bill voids (voidWalletBill / kind "bill-void")
  //   voided ITEMS  = per-round voids / duplicate punches (kind "round-void")
  voidBillCount: number; voidBillAmt: number;
  voidItemsCount: number; voidItemsAmt: number;
  // 🆕 drill-in detail arrays (read-only — never affect the column totals).
  discDetail: BarDisc[];
  voidBillDetail: BarVoid[];
  voidItemsDetail: BarVoid[];
}
// 🆕 Per-table detail rows captured during aggregation so the Unbilled and
// Voids columns can open a read-only popup listing each table WITH the items
// ordered + full bill math. These arrays never affect the column totals — they
// are the exact same tables the counters counted, just retained for the drill-in.
interface CapItemLine { n: string; qty: number; p: number }
interface CapUnbilled {
  tableId: string; customerName: string; phone: string; when: string;
  subtotal: number; sc: number; tax: number; disc: number; billFinal: number;
  items: CapItemLine[];
}
interface CapVoid {
  tableId: string; customerName: string; phone?: string; kind: string;
  valueLost: number; reason: string; performedBy: string; at: string;
  items: CapItemLine[];
}
// 🆕 Bar / cashier drill-in rows (voided bills, voided items, discounts).
interface BarVoid {
  tableId: string; customerName: string; phone: string; kind: string;
  valueLost: number; reason: string; performedBy: string; at: string;
  items: CapItemLine[];
}
interface BarDisc {
  tableId: string; customerName: string; phone: string; at: string;
  discAmt: number; source: string; performedBy: string;
  billBefore: number; billAfter: number;
  items: CapItemLine[];
}
interface CapAgg {
  // #1 tables handled (every non-cancelled deduped table with this captainName).
  handled: number;
  // #4/#7 BILLED = settled AT THE TABLE. Excludes bill-due ₹0 moves + comps so
  // the ₹ is real money the captain actually collected.
  billCount: number; billAmt: number;
  // #3 AMOUNT SPENT (gross consumption = subtotal+SC+tax) + #5 NET (subtotal−disc).
  // Mirrors venue-sales tableGross / tableNet so Agents reconciles with the Boss
  // Sales dashboard. Accrues on every non-cancelled table (settled or open).
  grossAmt: number; netAmt: number;
  // #2 DISCOUNT split — IN-HOUSE vs AGGREGATOR, each with a ₹ value AND an
  // effective % (amt / base × 100, base = the gross the discount applied to).
  discInAmt: number; discInBase: number;
  discAggAmt: number; discAggBase: number;
  // Legacy combined discount count/₹ (kept for continuity; = in-house + comp).
  discCount: number; discAmt: number;
  sc: number; tax: number;
  // #6 PAID BY tender — cash / card / UPI actually collected at the table
  // (in-house, non-comp only; wallet slice excluded — see walletAmt).
  cashAmt: number; cardAmt: number; upiAmt: number;
  // 💵 drill-in rows behind the Cash column (each table where cash changed hands).
  cashDetail: CashRow[];
  // #8 UNBILLED — tables still OPEN (handled, not settled, not cancelled); ₹ is
  // the estimated running bill (subtotal+SC+tax−disc).
  unbilledCount: number; unbilledAmt: number;
  // #10 BILL DUE — settled by moving to a staff friends&family tab (movedToBillDue,
  // settled later via salary); kept OUT of billCount/billAmt so table money is clean.
  billDueCount: number; billDueAmt: number;
  // #11 WALLET REDEEMED — the pre-loaded cover slice used on this table's bill.
  walletCount: number; walletAmt: number;
  // #9 voids (whole-bill + item-level) …
  voidCount: number; voidAmt: number;
  // 🆕 2026-07-01 (Khushi) — LEAKAGE: whole-bill voids ONLY (kind "bill-void" —
  // a printed bill the customer refused to pay / was written off). Distinct from
  // voidCount/voidAmt above which ALSO folds in item-level voids. This is the
  // pure money-lost figure Khushi asked to surface per captain.
  leakCount: number; leakAmt: number;
  // 🆕 2026-07-06 (Khushi) — item-level voids ONLY (kind "items-void" — a few
  // lines dropped off an otherwise-live table). Split out from voidCount so the
  // Agents tab can show "Voided Bills" and "Voided Items" as separate columns.
  itemsVoidCount: number; itemsVoidAmt: number;
  // 🆕 2026-07-01 (Khushi) — #12 settle SPEED: how long from a guest requesting
  // the bill (billRequestedAt, stamped when the customer taps "Call Captain to
  // Settle") to the captain actually marking it paid (paidAt). Averaged per
  // captain across their settled tables that carry BOTH timestamps.
  settleMsSum: number; settleCount: number;
  // 🆕 drill-in detail (read-only) — the exact open tables + voided tables that
  // the Unbilled / Voids counters above summed, each with items ordered.
  unbilledDetail: CapUnbilled[];
  voidDetail: CapVoid[];
}
const zeroDoor = (): DoorAgg => ({ scanned: 0, covCount: 0, covAmt: 0, tables: 0, wTable: 0, wAggr: 0, wCorp: 0, cancCount: 0, cancAmt: 0, cashAmt: 0, cashDetail: [] });
const zeroBar = (): BarAgg => ({ rcCount: 0, rcAmt: 0, rdCount: 0, rdAmt: 0, wiCount: 0, wiAmt: 0, reprints: 0, cashAmt: 0, cashDetail: [], discCount: 0, discAmt: 0, voidCount: 0, voidAmt: 0, voidBillCount: 0, voidBillAmt: 0, voidItemsCount: 0, voidItemsAmt: 0, discDetail: [], voidBillDetail: [], voidItemsDetail: [] });
const zeroCap = (): CapAgg => ({ handled: 0, billCount: 0, billAmt: 0, grossAmt: 0, netAmt: 0, discInAmt: 0, discInBase: 0, discAggAmt: 0, discAggBase: 0, discCount: 0, discAmt: 0, sc: 0, tax: 0, cashAmt: 0, cardAmt: 0, upiAmt: 0, cashDetail: [], unbilledCount: 0, unbilledAmt: 0, billDueCount: 0, billDueAmt: 0, walletCount: 0, walletAmt: 0, voidCount: 0, voidAmt: 0, leakCount: 0, leakAmt: 0, itemsVoidCount: 0, itemsVoidAmt: 0, settleMsSum: 0, settleCount: 0, unbilledDetail: [], voidDetail: [] });

// 🆕 2026-07-07 (Khushi) — "PRESSED BY" accountability. The captain/bar void
// columns credit the void to the TABLE'S captain (whose table leaked). This is
// the OTHER half: who physically pushed the void button, regardless of whose
// table it was. A manager approving every floor void (e.g. Adarsh clicking ₹10k
// of voids across other captains' tables) shows the full total HERE even though
// each rupee is attributed to the respective captain above. Answers "which staff
// member is punching all the voids" in one screen.
interface PressedAgg {
  billCount: number; billAmt: number;   // whole-bill voids this person PRESSED
  itemsCount: number; itemsAmt: number; // item/round-level voids this person PRESSED
  detail: (CapVoid | BarVoid)[];
}
const zeroPressed = (): PressedAgg => ({ billCount: 0, billAmt: 0, itemsCount: 0, itemsAmt: 0, detail: [] });

// Merge duplicate item lines (same name + price across rounds) → one row with
// summed qty, so the popup reads like a clean bill instead of round-by-round.
const mergeItems = (items: CapItemLine[]): CapItemLine[] => {
  const m = new Map<string, CapItemLine>();
  for (const it of items) {
    const k = `${it.n}|${it.p}`;
    const e = m.get(k);
    if (e) e.qty += it.qty; else m.set(k, { n: it.n, qty: it.qty, p: it.p });
  }
  return Array.from(m.values());
};
// A cover's real (non-preparing) tab item lines, merged — used in the bar
// discount drill-in so the manager sees what the discount was applied to.
const coverTabItems = (c: HodCover): CapItemLine[] =>
  mergeItems((Array.isArray(c.tabRounds) ? c.tabRounds : [])
    .filter((rd) => rd && (rd as any).status !== "preparing")
    .flatMap((rd) => (Array.isArray(rd.items) ? rd.items : []))
    .map((x: any) => ({ n: x?.n || "", qty: Number(x?.qty) || 0, p: Number(x?.p) || 0 })));
// ISO timestamp → local clock (HH:MM). Falls back to the raw string.
const fmtClock = (s: string): string => {
  if (!s) return "";
  const d = new Date(s);
  return isFinite(d.getTime()) ? d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : s;
};

// #6 tender bucketing (mirrors venue-sales tenderKey) — cash / card / UPI only;
// 'other' (online/razorpay etc.) is not shown in the per-captain tender cols.
const addCapTender = (v: CapAgg, method: string, amt: number) => {
  if (!(amt > 0)) return;
  const m = (method || "").toLowerCase();
  if (m.includes("cash")) v.cashAmt += amt;
  else if (m.includes("card")) v.cardAmt += amt;
  else if (m.includes("upi")) v.upiAmt += amt;
};
// Effective discount % for a value/base pair.
const fmtPct = (amt: number, base: number) => (base > 0 ? `${(amt / base * 100).toFixed(1)}%` : "0%");

function ensure<T>(map: Map<string, { name: string; v: T }>, name: string, zero: () => T) {
  const k = keyName(name);
  if (!k) return null;
  let e = map.get(k);
  if (!e) { e = { name: normName(name), v: zero() }; map.set(k, e); }
  return e.v;
}

// Classify a door/captain-created reservation into a walk-in bucket.
const isAggregatorRes = (r: HodTableReservation) =>
  !!(r.aggregator && r.aggregator !== "inhouse") || (r.source || "").toLowerCase() === "zomato" ||
  /swiggy|zomato|eazydiner|magicpin|dineout/i.test((r.source || "")) || (r as any).isManualAggregatorEntry === true;
const isCorporateRes = (r: HodTableReservation) =>
  (r.source || "").toLowerCase() === "corporate" || !!(r.companyName && r.companyName.trim());

// Mirror venue-sales.isInhouse EXACTLY so the captain money split (discount +
// tender) reconciles with the Boss → Sales dashboard. A booking is IN-HOUSE
// unless its aggregator/source names a platform or is an unknown non-empty
// source. (Do NOT reuse isAggregatorRes here — that classifies unknown sources
// as in-house, the OPPOSITE of the dashboard, and would skew the split.)
const isInhouseRes = (r: HodTableReservation): boolean => {
  const s = (((r as any).aggregator || r.source || "") + "").toLowerCase();
  if (/swiggy|zomato|eazydiner|eazydinner/.test(s)) return false;
  return s === "" || s === "inhouse" || s === "in-house" || s === "corporate" || s === "walkin" || s === "walk-in";
};

const isWalkinBarCover = (c: HodCover) =>
  String((c as any).source || "").toLowerCase().startsWith("walkin_bar") ||
  String((c as any).paymentId || "").toLowerCase().startsWith("walkin_bar");

export default function AgentsReport() {
  const { allStaff } = useStaff();
  const [night, setNight] = useState<string>(() => getOperationalNightStr());
  const [covers, setCovers] = useState<HodCover[]>([]);
  const [reservations, setReservations] = useState<HodTableReservation[]>([]);
  // 🆕 2026-07-01 (Khushi) — RELEASED tables. releaseTable() archives a settled
  // table to `tableHistory` and DELETES the live doc, so a report reading only
  // live `tableReservations` LOSES every captain's settled bills the moment the
  // table is released — the "data not replicating" bug. Read history too and
  // merge (deduped) into the captain aggregation, exactly like venue-sales.
  const [history, setHistory] = useState<HodTableReservation[]>([]);
  const [ncRows, setNcRows] = useState<BillDueDoc[]>([]);
  // 🆕 2026-07-07 (Khushi) — door walk-in TICKET bookings (entry-only / buy-covers
  // / group) so entry-ticket cash lands in the door "Collected Cash" column.
  const [bookings, setBookings] = useState<HodBooking[]>([]);
  const [loading, setLoading] = useState(true);
  // 🆕 read-only drill-in popup for the Unbilled / Voids columns.
  const [detail, setDetail] = useState<
    | { type: "unbilled"; name: string; title: string; rows: CapUnbilled[] }
    | { type: "voids"; name: string; title: string; accent: string; rows: (CapVoid | BarVoid)[] }
    | { type: "disc"; name: string; title: string; rows: BarDisc[] }
    | { type: "cash"; name: string; title: string; rows: CashRow[] }
    | null
  >(null);

  const nextDay = useMemo(() => nextDayStr(night), [night]);

  // empId lookup by normalized name.
  const empIdByName = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of allStaff) {
      if (s.name && s.id) m.set(keyName(s.name), s.id);
    }
    return m;
  }, [allStaff]);
  // Role set per staffer (primary role + extra access levels) — used to keep a
  // CAPTAIN-only staffer's table creations OUT of the DOOR section (createdBy
  // is stamped by both door AND captain walk-in flows, so name alone is not
  // enough to tell which mode created a table).
  const rolesByName = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const s of allStaff) {
      if (!s.name) continue;
      const set = new Set<string>();
      if (s.role) set.add(String(s.role).toLowerCase());
      for (const r of ((s as any).roles || [])) set.add(String(r).toLowerCase());
      m.set(keyName(s.name), set);
    }
    return m;
  }, [allStaff]);
  // A creator is "captain-only" when they hold the captain role but none of the
  // door-side roles (hostess / admin / manager). Their createWalkInTable/
  // createProxyTable rows are captain work, not door work.
  const isCaptainOnly = (name: string) => {
    const set = rolesByName.get(keyName(name));
    if (!set || set.size === 0) return false;
    return set.has("captain") && !set.has("hostess") && !set.has("admin") && !set.has("manager");
  };
  const labelFor = (name: string) => {
    const id = empIdByName.get(keyName(name));
    return id ? `${id} · ${name}` : name;
  };

  // Covers (night + nextDay for events that straddle the 7AM rollover).
  useEffect(() => {
    setLoading(true);
    let a: HodCover[] = [], b: HodCover[] = [];
    const apply = () => setCovers(mergeById(a as any, b as any));
    let u1: (() => void) | undefined, u2: (() => void) | undefined;
    try {
      u1 = subscribeToCoversForNight(night, (cs) => { a = cs || []; apply(); setLoading(false); });
      u2 = subscribeToCoversForNight(nextDay, (cs) => { b = cs || []; apply(); });
    } catch { setCovers([]); setLoading(false); }
    return () => { try { u1 && u1(); } catch {} try { u2 && u2(); } catch {} };
  }, [night, nextDay]);

  // Reservations (night + nextDay).
  useEffect(() => {
    let a: HodTableReservation[] = [], b: HodTableReservation[] = [];
    const apply = () => setReservations(mergeById(a, b));
    let u1: (() => void) | undefined, u2: (() => void) | undefined;
    try {
      u1 = subscribeToHodReservations(night, (r) => { a = r || []; apply(); });
      u2 = subscribeToHodReservations(nextDay, (r) => { b = r || []; apply(); });
    } catch { setReservations([]); }
    return () => { try { u1 && u1(); } catch {} try { u2 && u2(); } catch {} };
  }, [night, nextDay]);

  // 🆕 Door walk-in ticket bookings (night + nextDay) — entry-ticket cash.
  useEffect(() => {
    let unsub: (() => void) | undefined;
    try {
      unsub = subscribeToBookingsForNights([night, nextDay], (bs) => setBookings(bs || []));
    } catch { setBookings([]); }
    return () => { try { unsub && unsub(); } catch {} };
  }, [night, nextDay]);

  // Released tables (tableHistory, night + nextDay) — same shape as reservations.
  useEffect(() => {
    let a: HodTableReservation[] = [], b: HodTableReservation[] = [];
    const apply = () => setHistory(mergeById(a, b));
    let u1: (() => void) | undefined, u2: (() => void) | undefined;
    try {
      u1 = subscribeToTableHistory(night, (r) => { a = r || []; apply(); });
      u2 = subscribeToTableHistory(nextDay, (r) => { b = r || []; apply(); });
    } catch { setHistory([]); }
    return () => { try { u1 && u1(); } catch {} try { u2 && u2(); } catch {} };
  }, [night, nextDay]);

  // NC ledger — live subscribe for tonight, one-shot fetch for past nights.
  useEffect(() => {
    const today = getOperationalNightStr();
    if (night === today) {
      let unsub: (() => void) | undefined;
      try { unsub = subscribeBillDue(setNcRows); } catch { setNcRows([]); }
      return () => { try { unsub && unsub(); } catch {} };
    }
    let alive = true;
    fetchBillDueForNight(night).then((rows) => { if (alive) setNcRows(rows); }).catch(() => { if (alive) setNcRows([]); });
    return () => { alive = false; };
  }, [night]);

  // ── AGGREGATION ─────────────────────────────────────────────────────
  const { doorRows, barRows, capRows, pressedRows } = useMemo(() => {
    const door = new Map<string, { name: string; v: DoorAgg }>();
    const bar = new Map<string, { name: string; v: BarAgg }>();
    const cap = new Map<string, { name: string; v: CapAgg }>();
    // 🆕 who PHYSICALLY pressed each void (independent of table attribution).
    const pressed = new Map<string, { name: string; v: PressedAgg }>();
    // 🆕 cash already counted per cover (keyed by booking ref) so the walk-in
    // BOOKING loop below can add ONLY the entry-ticket slice on top — the
    // wallet slice of the same rupees was counted at cover activation.
    const coverCashByRef = new Map<string, number>();

    // ---- COVERS → DOOR (entry covers) + BAR (transactions / bills) ----
    for (const c of covers) {
      const isTable = !!c.isTableBooking;
      const barWalkin = isWalkinBarCover(c);

      // DOOR: entry covers = non-table, non-bar-walkin. activatedBy = the
      // door staffer who scanned the guest in.
      if (!isTable && !barWalkin && c.activatedBy) {
        const d = ensure(door, c.activatedBy, zeroDoor);
        if (d) {
          d.scanned += 1;
          if ((c.coverActivated || 0) > 0) { d.covCount += 1; d.covAmt += c.coverActivated || 0; }
        }
      }

      // 💵 DOOR COLLECTED CASH — the cash slice of the wallet money collected
      // when THIS cover was first activated (cash / cash-part-of-split). The
      // activation amount = coverActivated − topUpTotal (later recharges also
      // increment coverActivated, but their cash is counted under the BAR
      // section via the *_topup transactions — never here, so no double count).
      // walkin_bar covers are created with ₹0 and funded only by recharges, so
      // they are skipped. paid_online / UPI / card / comp / free entry = ₹0 cash.
      if (!barWalkin && c.activatedBy) {
        const initialAmt = Math.max(0, (c.coverActivated || 0) - ((c as any).topUpTotal || 0));
        const pm = String(c.paymentMethod || "").toLowerCase();
        const ps = (c as any).paymentSplit as { cash?: number } | undefined;
        const cash = pm === "split"
          ? Math.min(initialAmt, Math.max(0, Number(ps?.cash) || 0))
          : (pm === "cash" ? initialAmt : 0);
        if (cash > 0) {
          const refKey = String((c as any).ref || (c as any).coverDocId || c.id || "").toUpperCase();
          if (refKey) coverCashByRef.set(refKey, (coverCashByRef.get(refKey) || 0) + cash);
          const d = ensure(door, c.activatedBy, zeroDoor);
          if (d) {
            d.cashAmt += cash;
            d.cashDetail.push({
              tableId: c.tableId || (c as any).ref || "",
              customerName: c.name || "", phone: c.phone || "",
              at: c.activatedAt || "",
              amount: cash,
              note: pm === "split" ? "Wallet activated — cash part of split" : "Wallet activated — paid in cash",
            });
          }
        }
      }

      // BAR: recharge / redeem transactions (any cover that saw bar txns).
      for (const tx of (c.transactions || [])) {
        if (!tx || !tx.staff) continue;
        if (typeof tx.type === "string" && tx.type.endsWith("_topup")) {
          const v = ensure(bar, tx.staff, zeroBar);
          if (v) {
            v.rcCount += 1; v.rcAmt += tx.amount || 0;
            // 💵 BAR COLLECTED CASH — cash_topup = full amount; split_topup =
            // the cash part only; upi/card/online topups = ₹0 cash.
            const txCash = tx.type === "cash_topup"
              ? (tx.amount || 0)
              : (tx.type === "split_topup"
                ? Math.min(tx.amount || 0, Math.max(0, Number((tx as any).split?.cash) || 0))
                : 0);
            if (txCash > 0) {
              v.cashAmt += txCash;
              v.cashDetail.push({
                tableId: c.tableId || (c as any).ref || "",
                customerName: c.name || "", phone: c.phone || "",
                at: tx.timestamp || "",
                amount: txCash,
                note: tx.type === "split_topup" ? "Recharge — cash part of split" : "Recharge — paid in cash",
              });
            }
          }
        } else if (tx.type === "activate") {
          const v = ensure(bar, tx.staff, zeroBar);
          if (v) { v.rdCount += 1; v.rdAmt += tx.amount || 0; }
        }
      }

      // BAR: walk-ins CREATED at the bar (activatedBy stamps the creator).
      if (barWalkin && c.activatedBy) {
        const v = ensure(bar, c.activatedBy, zeroBar);
        if (v) { v.wiCount += 1; v.wiAmt += c.coverActivated || 0; }
      }

      // BAR: reprints + discount from walletBillPrintLog. Reprints =
      // duplicate entries. Discount = the LATEST non-duplicate bill per
      // cover (running tabs re-print the full bill each round, so summing
      // every entry would double-count — same rule the Live Reports use).
      const log = c.walletBillPrintLog || [];
      let barDiscCaptured = false;
      let barBillActor = "";
      if (log.length) {
        for (const b of log) {
          if (b?.isDuplicate && b.by) {
            const v = ensure(bar, b.by, zeroBar);
            if (v) v.reprints += 1;
          }
        }
        const nonDup = log.filter((b) => !b.isDuplicate);
        if (nonDup.length) {
          const atMs = (b: any) => { const t = new Date(b?.at || 0).getTime(); return isNaN(t) ? 0 : t; };
          // 🆕 2026-07-16 (CASH & CARRY v2) — roundBill entries are TRUE
          // per-round invoices: attribute EACH entry's discount to the staffer
          // who printed that round. Legacy (unmarked) entries re-printed the
          // full running tab each round → keep latest-non-dup only for those.
          const rbEntries = nonDup.filter((b) => (b as any).roundBill);
          const legacy = nonDup.filter((b) => !(b as any).roundBill);
          const legacyLast = legacy.length ? legacy.reduce((p, q) => (atMs(q) >= atMs(p) ? q : p)) : undefined;
          const lastAny = nonDup.reduce((p, q) => (atMs(q) >= atMs(p) ? q : p));
          if (lastAny.by) barBillActor = lastAny.by;
          const creditEntries = [...rbEntries, ...(legacyLast ? [legacyLast] : [])];
          for (const entry of creditEntries) {
            if ((entry.discount || 0) > 0 && entry.by) {
              const v = ensure(bar, entry.by, zeroBar);
              if (v) {
                const dv = entry.discount || 0;
                v.discCount += 1; v.discAmt += dv;
                const printedTotal = Number((entry as any).total) || 0;
                v.discDetail.push({
                  tableId: c.tableId || c.ref || "",
                  customerName: c.name || "", phone: c.phone || "",
                  at: (entry as any).at || "", discAmt: dv, source: "Printed bill",
                  performedBy: entry.by || "",
                  billBefore: printedTotal > 0 ? printedTotal + dv : 0,
                  billAfter: printedTotal,
                  items: coverTabItems(c),
                });
              }
              barDiscCaptured = true;
            }
          }
        }
      }

      // 🆕 2026-06-28 (Khushi) — BAR discount FALLBACK. The print-log block
      // above only counts a discount that rode a PRINTED non-duplicate bill.
      // But a bartender can apply a discount and then settle by wallet
      // redemption WITHOUT a fresh bill print — the % still persists on the
      // cover (billDiscountPct via setCoverBillDiscount) yet no print-log entry
      // carries the ₹ value, so the discount silently read ₹0 in this report
      // (Khushi: "I gave a bar discount today, I don't see it here"). When the
      // print-log path captured nothing AND billDiscountPct>0, recompute the ₹
      // discount from the cover's own tab items with the SAME bill math the bar
      // uses, so the figure matches the wallet. Gated to BAR covers (!isTable)
      // so table discounts (counted under CAPTAIN via reservation) never
      // double-count here.
      if (!isTable && !barDiscCaptured) {
        const pct = Number((c as any).billDiscountPct) || 0;
        if (pct > 0) {
          const rounds = Array.isArray(c.tabRounds) ? c.tabRounds : [];
          const items = rounds
            .filter((rd) => rd && rd.status !== "preparing")
            .flatMap((rd) => (Array.isArray(rd.items) ? rd.items : []));
          if (items.length) {
            const scOn = (c as any).billScOn !== false;
            const bd = computeHodBreakdownAdjusted(items, pct, scOn);
            const disc = bd.discount || 0;
            const wsAfter = Number((bd as any).grandTotal) || 0;
            const actor = barBillActor || c.activatedBy ||
              (rounds.length ? (rounds[rounds.length - 1].activatedBy || rounds[rounds.length - 1].placedBy) : "") || "";
            if (disc > 0 && actor) {
              const v = ensure(bar, actor, zeroBar);
              if (v) {
                v.discCount += 1; v.discAmt += disc;
                v.discDetail.push({
                  tableId: c.tableId || c.ref || "",
                  customerName: c.name || "", phone: c.phone || "",
                  at: (c as any).lastActivatedAt || (c as any).activatedAt || "",
                  discAmt: disc, source: "Wallet settle", performedBy: actor,
                  billBefore: wsAfter > 0 ? wsAfter + disc : 0,
                  billAfter: wsAfter,
                  items: coverTabItems(c),
                });
              }
            }
          }
        }
      }

      // BAR: void BILLS (whole-wallet-bill void via voidWalletBill). Items on
      // the voided bill = the rounds that were flipped to status "voided" (the
      // writer marks every already-debited round). Falls back to all tab items.
      if ((c as any).billVoided && (c as any).billVoidedBy) {
        const v = ensure(bar, (c as any).billVoidedBy, zeroBar);
        if (v) {
          const lost = (c as any).voidedBillTotal || 0;
          v.voidCount += 1; v.voidAmt += lost;
          v.voidBillCount += 1; v.voidBillAmt += lost;
          const voidedRounds = (c.tabRounds || []).filter((rd) => (rd as any)?.status === "voided");
          const src = (voidedRounds.length ? voidedRounds : (c.tabRounds || []));
          const bItems: CapItemLine[] = src.flatMap((rd) => (Array.isArray(rd.items) ? rd.items : [])).map((x: any) => ({ n: x?.n || "", qty: Number(x?.qty) || 0, p: Number(x?.p) || 0 }));
          const brow: BarVoid = {
            tableId: c.tableId || c.ref || "",
            customerName: c.name || "", phone: c.phone || "",
            kind: "bill-void", valueLost: lost,
            reason: (c as any).billVoidReason || "",
            performedBy: (c as any).billVoidedBy || "",
            at: (c as any).billVoidedAt || "",
            items: mergeItems(bItems),
          };
          v.voidBillDetail.push(brow);
          const pb = ensure(pressed, (c as any).billVoidedBy || "Unknown", zeroPressed);
          if (pb) { pb.billCount += 1; pb.billAmt += lost; pb.detail.push(brow); }
        }
      }
      // 🆕 2026-07-03 (Khushi) — BAR per-ROUND voids (kind "round-void" via
      // voidWalletRound — duplicate punches). Reported as "Voided Items" for the
      // bar (a round of items pulled off, not the whole bill). The voidLog entry
      // carries the exact voided item lines + customer.
      for (const e of (((c as any).voidLog || []) as Array<any>)) {
        if (e && e.kind === "round-void" && e.by) {
          const v = ensure(bar, e.by, zeroBar);
          if (v) {
            const lost = Number(e.valueLost) || 0;
            v.voidCount += 1; v.voidAmt += lost;
            v.voidItemsCount += 1; v.voidItemsAmt += lost;
            const iItems: CapItemLine[] = Array.isArray(e.items)
              ? e.items.map((x: any) => ({ n: x?.n || "", qty: Number(x?.qty) || 0, p: Number(x?.p) || 0 }))
              : [];
            const irow: BarVoid = {
              tableId: c.tableId || c.ref || "",
              customerName: e.customerName || c.name || "",
              phone: e.customerPhone || c.phone || "",
              kind: "round-void", valueLost: lost,
              reason: e.reason || "", performedBy: e.by || "", at: e.at || "",
              items: mergeItems(iItems),
            };
            v.voidItemsDetail.push(irow);
            const pb = ensure(pressed, e.by || "Unknown", zeroPressed);
            if (pb) { pb.itemsCount += 1; pb.itemsAmt += lost; pb.detail.push(irow); }
          }
        }
      }
    }

    // ---- WALK-IN TICKET BOOKINGS → DOOR collected cash (entry tickets) ----
    // Door girls sell entry-only tickets / buy-cover walk-ins whose money is
    // recorded on the BOOKING doc (total + paymentMethod like "cash_door" /
    // "split_door"), NOT on a wallet cover. Count that cash here, MINUS any
    // cash already counted at cover activation for the same booking ref (a
    // buy-covers walk-in creates BOTH a booking and a cover with the same
    // split — the wallet slice was already counted above).
    for (const b of bookings) {
      const bb = b as any;
      if (!bb.isWalkIn) continue;
      const staffer = String(bb.walkInBy || bb.staffName || "").trim();
      if (!staffer) continue;
      const pm = String(bb.paymentMethod || "").toLowerCase();
      const total = Math.max(0, Number(bb.total) || 0);
      let bookingCash = 0;
      if (pm.startsWith("split")) {
        bookingCash = Math.min(total, Math.max(0, Number(bb.paymentSplit?.cash) || 0));
      } else if (pm.startsWith("cash")) {
        bookingCash = total;
      }
      if (bookingCash <= 0) continue;
      const refKey = String(bb.ref || b.id || "").toUpperCase();
      const already = refKey ? (coverCashByRef.get(refKey) || 0) : 0;
      const extra = Math.max(0, bookingCash - already);
      if (extra <= 0) continue;
      const d = ensure(door, staffer, zeroDoor);
      if (d) {
        d.cashAmt += extra;
        d.cashDetail.push({
          tableId: bb.ref || "",
          customerName: b.name || "", phone: b.phone || "",
          at: bb.paidAt || bb.createdAt || "",
          amount: extra,
          note: pm.startsWith("split") ? "Entry ticket — cash part of split" : "Entry ticket — paid in cash",
        });
      }
    }

    // ---- BILL DUE (NC) → BAR discount (the leak) ----
    const nc = ncRows.filter((r) => r.operationalNight === night);
    for (const r of nc) {
      const disc = typeof r.finalAmount === "number" ? Math.max(0, (r.amountDue || 0) - r.finalAmount) : 0;
      if (disc > 0) {
        const actor = r.clearedBy || r.staff || "";
        const v = ensure(bar, actor, zeroBar);
        if (v) {
          v.discCount += 1; v.discAmt += disc;
          const ncItems: CapItemLine[] = mergeItems((Array.isArray(r.items) ? r.items : [])
            .map((x: any) => ({ n: x?.n || "", qty: Number(x?.qty) || 0, p: Number(x?.p) || 0 })));
          v.discDetail.push({
            tableId: "NC", customerName: r.customerName || "", phone: (r as any).phone || "",
            at: (r as any).clearedAt || (r as any).createdAt || "", discAmt: disc,
            source: "NC tab", performedBy: actor,
            billBefore: r.amountDue || 0,
            billAfter: typeof r.finalAmount === "number" ? r.finalAmount : 0,
            items: ncItems,
          });
        }
      }
    }

    // ---- RESERVATIONS → DOOR (created/cancelled) + CAPTAIN ----
    for (const r of reservations) {
      const createdBy = (r as any).createdBy as string | undefined;
      const cancelledBy = (r as any).cancelledBy as string | undefined;
      const isCancelled = (r.status || "").toLowerCase() === "cancelled";

      // DOOR: tables created at the door (createdBy stamps the creator).
      // EXCLUDE proxy/placeholder tables (unambiguously captain-side) and
      // tables created by a captain-only staffer (createdBy is shared by the
      // captain walk-in flow, so those are captain work, not door work).
      if (createdBy && !(r as any).isProxy && !isCaptainOnly(createdBy)) {
        const d = ensure(door, createdBy, zeroDoor);
        if (d) {
          d.tables += 1;
          if (isCorporateRes(r)) d.wCorp += 1;
          else if (isAggregatorRes(r)) d.wAggr += 1;
          else d.wTable += 1;
        }
      }

      // DOOR: bookings cancelled.
      if (isCancelled && cancelledBy) {
        const d = ensure(door, cancelledBy, zeroDoor);
        if (d) {
          d.cancCount += 1;
          d.cancAmt += (r.amountPaid || 0) || (r.advanceAmount || 0);
        }
      }

      // (Cancellations are reported ONCE — under DOOR, by cancelledBy. A single
      // cancel event has a single canceller, so attributing it to both DOOR and
      // CAPTAIN would double-show the same event; DOOR owns bookings/cancels.)
    }

    // ---- CAPTAIN — the full per-captain money breakdown (by captainName) ----
    // Runs over LIVE reservations ∪ RELEASED history, DEDUPED exactly like
    // venue-sales.processRes so a released table never double-counts and a
    // settled+released table is not lost. All bill math mirrors venue-sales so
    // the Agents figures reconcile with the Boss Sales dashboard. READ-ONLY.
    const seenCap = new Set<string>();
    for (const r of [...reservations, ...history]) {
      const isCancelled = (r.status || "").toLowerCase() === "cancelled";
      if (isCancelled) continue;
      const dedupeKey = r.bookingRef
        ? `ref:${r.bookingRef}`
        : `cmp:${(r.tableId || "").toUpperCase()}|${(r as any).bookedAt || ""}|${r.amountPaid || 0}|${r.arrivalTime || ""}`;
      if (seenCap.has(dedupeKey)) continue;
      seenCap.add(dedupeKey);

      // CAPTAIN voids — whole-bill (kind "bill-void") AND item-level (kind
      // "items-void") voids. 🆕 FIX (Khushi): attribute each void to the TABLE's
      // captain (r.captainName), NOT to whoever pushed the void button (e.by).
      // e.by is often a manager/admin on their own login approving the void, so
      // the old `ensure(cap, e.by)` credited the void to that person and left the
      // captain's Voids column at 0 even though it was their table. We keep e.by
      // as "performed by" metadata for the popup, but the count/₹ land on the
      // captain. Falls back to e.by only when the table has no captainName.
      for (const e of ((r as any).voidLog || [])) {
        if (e && (e.kind === "bill-void" || e.kind === "items-void")) {
          const voidOwner = r.captainName || e.by;
          const vv = ensure(cap, voidOwner, zeroCap);
          if (vv) {
            const lost = Number(e.valueLost) || 0;  // guard malformed historical entries
            vv.voidCount += 1; vv.voidAmt += lost;
            // A whole-bill void is pure LEAKAGE (customer refused / written off);
            // an items-void is a few lines dropped off an otherwise-live table.
            if (e.kind === "bill-void") { vv.leakCount += 1; vv.leakAmt += lost; }
            else { vv.itemsVoidCount += 1; vv.itemsVoidAmt += lost; }
            // Items voided: bill-void has no per-item list (the WHOLE table was
            // written off) → show every item on the table; items-void carries the
            // exact dropped lines in e.voided.
            const vItems: CapItemLine[] = e.kind === "items-void"
              ? (Array.isArray(e.voided) ? e.voided.map((x: any) => ({ n: x?.n || "", qty: Number(x?.qty) || 0, p: Number(x?.p) || 0 })) : [])
              : (r.tabRounds || []).flatMap((rd) => rd.items || []).map((x: any) => ({ n: x?.n || "", qty: Number(x?.qty) || 0, p: Number(x?.p) || 0 }));
            const crow: CapVoid = {
              tableId: e.tableId || r.tableId || "",
              customerName: e.customerName || r.customerName || "",
              phone: (r as any).phone || (e as any).customerPhone || "",
              kind: e.kind,
              valueLost: lost,
              reason: e.reason || "",
              performedBy: e.by || "",
              at: e.at || "",
              items: mergeItems(vItems),
            };
            vv.voidDetail.push(crow);
            const pb = ensure(pressed, e.by || "Unknown", zeroPressed);
            if (pb) {
              if (e.kind === "bill-void") { pb.billCount += 1; pb.billAmt += lost; }
              else { pb.itemsCount += 1; pb.itemsAmt += lost; }
              pb.detail.push(crow);
            }
          }
        }
      }

      const cn = r.captainName;
      if (!cn) continue;
      const v = ensure(cap, cn, zeroCap);
      if (!v) continue;

      // #1 TABLES HANDLED (every non-cancelled deduped table with this captain).
      v.handled += 1;

      // Shared bill math — mirrors venue-sales.processRes EXACTLY.
      const items = (r.tabRounds || []).flatMap((rd) => rd.items || []);
      const bd = computeHodBreakdown(items);
      const subtotal = bd.subtotal;
      const isPaid = (r.paymentStatus || "").toLowerCase() === "paid";
      const isBillDue = !!(r as any).movedToBillDue;
      const inhouse = isInhouseRes(r);       // SAME predicate as venue-sales
      const comp = !!(r as any).complimentary;
      let sc: number, tax: number, disc: number;
      if (isPaid) {
        sc = (r as any).serviceChargeAmount || 0;
        tax = r.taxAmount || 0;
        disc = r.discountAmount || 0;
      } else {
        sc = bd.serviceCharge; tax = bd.gst;
        disc = (r.discountAmount || 0) > 0 ? (r.discountAmount || 0) : subtotal * ((r.discountPercent || 0) / 100);
      }
      const billFinal = Math.max(0, subtotal + sc + tax - disc);

      // #10 BILL DUE — table moved to a staff friends&family tab (settle via
      // salary). venue-sales EXCLUDES movedToBillDue from table Net/Gross (its
      // consumption accrues on the NC billdue tab instead), so to RECONCILE we
      // record ONLY the captain-only bill-due KPI here and skip all other
      // accrual (gross/net/discount/tender). handled++ already counted it.
      if (isBillDue) {
        v.billDueCount += 1;
        v.billDueAmt += (r as any).billDueValue || billFinal;
        continue;
      }

      // #3 AMOUNT SPENT (gross) + #5 NET — accrual value (mirrors tableGross/Net).
      v.grossAmt += subtotal + sc + tax;
      v.netAmt += Math.max(0, subtotal - disc);
      // #(SC/tax) — use the SAME paid-vs-open branch value as venue-sales, not
      // the persisted field only (open tables have no persisted SC/tax yet).
      v.sc += sc;
      v.tax += tax;

      // #2 DISCOUNT split — IN-HOUSE vs AGGREGATOR (value + base for the %).
      if (!inhouse) {
        let aggDisc = disc;
        let aggBase = subtotal + sc + tax;
        if (isPaid) {
          const aggGross = (r as any).aggregatorGrossAmount || ((r.amountPaid || 0) || billFinal);
          const aggNet = (r as any).aggregatorNetAmount ?? (r.amountPaid ?? aggGross);
          aggDisc = Math.max(0, aggGross - aggNet);
          aggBase = aggGross;
          // 🆕 2026-07-15 — new pre-tax aggregator settles have gross === net (the
          // platform % is inside the bill via discountAmount), so fall back to the
          // stamped pre-tax discount and base it on the full accrual gross.
          if (aggDisc === 0 && disc > 0) { aggDisc = disc; aggBase = subtotal + sc + tax; }
        }
        if (aggDisc > 0) { v.discAggAmt += aggDisc; v.discAggBase += aggBase; }
      } else {
        // in-house discount = explicit discount + comp-to-₹0 (a 100% discount).
        const compVal = (r as any).complimentaryValue || 0;
        const inDisc = disc + compVal;
        if (inDisc > 0) { v.discInAmt += inDisc; v.discInBase += subtotal + sc + tax; }
      }
      // Legacy combined discount count/₹ (continuity with the old column).
      if ((r.discountAmount || 0) > 0) { v.discCount += 1; v.discAmt += r.discountAmount || 0; }
      if (((r as any).complimentaryValue || 0) > 0) { v.discCount += 1; v.discAmt += (r as any).complimentaryValue || 0; }

      // Settlement buckets.
      if (isPaid) {
        // #4/#7 BILLED / SETTLED at the table (real money collected). Mirror
        // venue-sales `realized = amountPaid || billFinal`; a comp bill collects
        // ₹0 at the table (its written-off value shows under discount).
        v.billCount += 1;
        v.billAmt += comp ? 0 : ((r.amountPaid || 0) || billFinal);
        // #12 settle SPEED — needs BOTH billRequestedAt (guest asked) and paidAt.
        const reqStr = (r as any).billRequestedAt, paidStr = (r as any).paidAt;
        if (reqStr && paidStr) {
          const reqMs = new Date(reqStr).getTime(), paidMs = new Date(paidStr).getTime();
          if (isFinite(reqMs) && isFinite(paidMs) && paidMs > reqMs) { v.settleMsSum += (paidMs - reqMs); v.settleCount += 1; }
        }
        // #11 WALLET REDEEMED — the pre-loaded cover slice used on this bill.
        const wal = (r as any).walletPaidAmount ||
          (Array.isArray((r as any).walletRedemptions) ? (r as any).walletRedemptions.reduce((s: number, x: any) => s + (x?.amount || 0), 0) : 0);
        if (wal > 0) { v.walletCount += 1; v.walletAmt += wal; }
        // #6 CASH / CARD / UPI — in-house, non-comp fresh tender only (mirror
        // venue-sales: aggregator + comp settle elsewhere; wallet slice was
        // already tendered at wallet-LOADING time, so only `direct` is fresh).
        if (!comp && inhouse) {
          const walletSlice = (r as any).walletPaidAmount || 0;
          const direct = Math.max(0, (r.amountPaid || 0) - walletSlice);
          const splits = (r as any).paymentSplits as Array<{ method: string; amount: number }> | undefined;
          // 💵 COLLECTED CASH drill-in — track the cash slice of THIS table's
          // settle so the Cash column can list every table it came from. Uses
          // the EXACT same numbers the cashAmt total sums (splits × f / direct).
          let tableCash = 0;
          if (splits && splits.length) {
            const sum = splits.reduce((s, sp) => s + (sp.amount || 0), 0);
            const f = sum > 0 ? direct / sum : 0;
            for (const sp of splits) {
              addCapTender(v, sp.method, (sp.amount || 0) * f);
              if ((sp.method || "").toLowerCase().includes("cash")) tableCash += (sp.amount || 0) * f;
            }
          } else if (direct > 0) {
            addCapTender(v, r.paymentMode || "", direct);
            if ((r.paymentMode || "").toLowerCase().includes("cash")) tableCash = direct;
          }
          if (tableCash > 0) {
            v.cashDetail.push({
              tableId: r.tableId || "",
              customerName: r.customerName || "",
              phone: (r as any).phone || "",
              at: (r as any).paidAt || "",
              amount: tableCash,
              note: splits && splits.length > 1 ? "Bill settled — cash part of split" : "Bill settled in cash",
            });
          }
        }
      } else {
        // #8 UNBILLED — table still OPEN (handled, not settled).
        if (subtotal > 0 || billFinal > 0) {
          v.unbilledCount += 1; v.unbilledAmt += billFinal;
          // 🆕 retain the open table + its items ordered for the drill-in popup.
          v.unbilledDetail.push({
            tableId: r.tableId || "",
            customerName: r.customerName || "",
            phone: (r as any).phone || "",
            when: r.arrivalTime || (r as any).bookedAt || "",
            subtotal, sc, tax, disc, billFinal,
            items: mergeItems(items.map((x: any) => ({ n: x?.n || "", qty: Number(x?.qty) || 0, p: Number(x?.p) || 0 }))),
          });
        }
      }
    }

    const sortRows = <T,>(m: Map<string, { name: string; v: T }>) =>
      Array.from(m.values()).sort((a, b) => a.name.localeCompare(b.name));
    // "Pressed by" — sort by biggest total voided first (the person to look at).
    const pressedRows = Array.from(pressed.values())
      .filter(({ v }) => v.billCount + v.itemsCount > 0)
      .sort((a, b) => (b.v.billAmt + b.v.itemsAmt) - (a.v.billAmt + a.v.itemsAmt));
    return { doorRows: sortRows(door), barRows: sortRows(bar), capRows: sortRows(cap), pressedRows };
  }, [covers, bookings, reservations, history, ncRows, night, rolesByName]);

  // ── CSV ─────────────────────────────────────────────────────────────
  const downloadCsv = () => {
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines: string[] = [];
    lines.push(`HOD Agents Report,${esc(night)}`);
    lines.push("");
    lines.push("DOOR AGENTS");
    lines.push(["Employee", "Scanned", "Covers Activated (#)", "Covers Activated (Rs)", "Collected Cash (Rs)", "Tables Booked", "Walk-in Tables", "Walk-in Aggregators", "Walk-in Corporate", "Bookings Cancelled (#)", "Bookings Cancelled (Rs)"].join(","));
    for (const { name, v } of doorRows) lines.push([labelFor(name), v.scanned, v.covCount, Math.round(v.covAmt), Math.round(v.cashAmt), v.tables, v.wTable, v.wAggr, v.wCorp, v.cancCount, Math.round(v.cancAmt)].map(esc).join(","));
    lines.push("");
    lines.push("BAR AGENTS");
    lines.push(["Employee", "Recharged (#)", "Recharged (Rs)", "Collected Cash (Rs)", "Redeemed (#)", "Redeemed (Rs)", "Walk-ins (#)", "Walk-ins (Rs)", "Bills Reprinted", "Discount (#)", "Discount (Rs)", "Voided Bills (#)", "Voided Bills (Rs)", "Voided Items (#)", "Voided Items (Rs)"].join(","));
    for (const { name, v } of barRows) lines.push([labelFor(name), v.rcCount, Math.round(v.rcAmt), Math.round(v.cashAmt), v.rdCount, Math.round(v.rdAmt), v.wiCount, Math.round(v.wiAmt), v.reprints, v.discCount, Math.round(v.discAmt), v.voidBillCount, Math.round(v.voidBillAmt), v.voidItemsCount, Math.round(v.voidItemsAmt)].map(esc).join(","));
    lines.push("");
    lines.push("CAPTAIN AGENTS");
    lines.push([
      "Employee", "Tables Handled",
      "Amount Spent / Gross (Rs)", "Net Amount (Rs)",
      "Billed / Settled (#)", "Billed / Settled (Rs)",
      "Unbilled / Open (#)", "Unbilled / Open (Rs)",
      "Bill Due — Staff Tab (#)", "Bill Due — Staff Tab (Rs)",
      "Wallet Redeemed (#)", "Wallet Redeemed (Rs)",
      "Cash (Rs)", "Card (Rs)", "UPI (Rs)",
      "In-house Discount (Rs)", "In-house Discount (%)",
      "Aggregator Discount (Rs)", "Aggregator Discount (%)",
      "Service Charge (Rs)", "Tax (Rs)",
      "Voided Bills (#)", "Voided Bills / Leakage (Rs)", "Voided Items (#)", "Voided Items (Rs)",
      "Avg Settle Time", "Settle Samples (#)",
    ].join(","));
    for (const { name, v } of capRows) lines.push([
      labelFor(name), v.handled,
      Math.round(v.grossAmt), Math.round(v.netAmt),
      v.billCount, Math.round(v.billAmt),
      v.unbilledCount, Math.round(v.unbilledAmt),
      v.billDueCount, Math.round(v.billDueAmt),
      v.walletCount, Math.round(v.walletAmt),
      Math.round(v.cashAmt), Math.round(v.cardAmt), Math.round(v.upiAmt),
      Math.round(v.discInAmt), fmtPct(v.discInAmt, v.discInBase),
      Math.round(v.discAggAmt), fmtPct(v.discAggAmt, v.discAggBase),
      Math.round(v.sc), Math.round(v.tax),
      v.leakCount, Math.round(v.leakAmt), v.itemsVoidCount, Math.round(v.itemsVoidAmt),
      v.settleCount > 0 ? fmtDur(v.settleMsSum / v.settleCount) : "", v.settleCount,
    ].map(esc).join(","));

    // ── VOIDS — PRESSED BY (accountability; same voids as above, keyed on who pushed the button) ──
    lines.push("");
    lines.push("VOIDS — PRESSED BY (who physically pressed void; NOT additive with the captain rows above)");
    lines.push([
      "Pressed By",
      "Voided Bills (#)", "Voided Bills (Rs)",
      "Voided Items (#)", "Voided Items (Rs)",
      "Total Voided (#)", "Total Voided (Rs)",
    ].join(","));
    for (const { name, v } of pressedRows) lines.push([
      labelFor(name),
      v.billCount, Math.round(v.billAmt),
      v.itemsCount, Math.round(v.itemsAmt),
      v.billCount + v.itemsCount, Math.round(v.billAmt + v.itemsAmt),
    ].map(esc).join(","));

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `HOD_Agents_${night}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // ── RENDER ──────────────────────────────────────────────────────────
  const C = { ink: "#000", grey: "#6B6B6B", bg: "#F4F4F0", card: "#fff" };
  const NUM_FONT = "'Space Grotesk', sans-serif";

  const Cell = ({ children, bold, num }: { children: React.ReactNode; bold?: boolean; num?: boolean }) => (
    <td style={{ padding: "9px 11px", fontSize: 13, fontWeight: bold ? 900 : 700, color: C.ink, fontFamily: num ? NUM_FONT : undefined, whiteSpace: "nowrap", borderTop: `1px solid ${C.ink}` }}>{children}</td>
  );
  const Th = ({ children }: { children: React.ReactNode }) => (
    <th style={{ padding: "9px 11px", fontSize: 10.5, fontWeight: 800, color: C.grey, letterSpacing: 0.6, textTransform: "uppercase", textAlign: "left", whiteSpace: "nowrap" }}>{children}</th>
  );

  const Section = ({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) => (
    <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, marginBottom: 18, overflowX: "auto" }}>
      <div style={{ fontSize: 16, fontWeight: 900, color: C.ink, letterSpacing: 0.4 }}>{title}</div>
      <div style={{ fontSize: 11.5, color: C.grey, fontWeight: 700, marginBottom: 12 }}>{hint}</div>
      {children}
    </div>
  );
  const EmptyRow = ({ cols }: { cols: number }) => (
    <tr><td colSpan={cols} style={{ padding: "18px 11px", fontSize: 13, fontWeight: 700, color: C.grey, textAlign: "center" }}>No activity recorded for this night.</td></tr>
  );

  return (
    <div style={{ fontFamily: "'Space Grotesk', sans-serif" }}>
      {/* HEADER */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 6 }}>
        <div style={{ fontSize: 22, fontWeight: 900, color: C.ink, letterSpacing: 0.4 }}>👥 AGENTS — PER-STAFF REPORTS</div>
      </div>
      <div style={{ fontSize: 12, color: C.grey, fontWeight: 700, marginBottom: 14 }}>
        One operational night · attributed to the staffer who performed each action · Employee ID shown with name.
      </div>

      {/* CONTROLS */}
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 16 }}>
        <label style={{ fontSize: 12, fontWeight: 800, color: C.ink, letterSpacing: 0.5 }}>NIGHT</label>
        <input type="date" value={night} onChange={(e) => setNight(e.target.value || getOperationalNightStr())}
          style={{ padding: "9px 12px", borderRadius: 8, background: C.card, border: `2px solid ${C.ink}`, color: C.ink, fontSize: 13, fontWeight: 700, outline: "none" }} />
        <div style={{ flex: 1 }} />
        <button onClick={downloadCsv}
          style={{ padding: "10px 18px", borderRadius: 8, background: C.ink, border: `2px solid ${C.ink}`, color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.6, cursor: "pointer", whiteSpace: "nowrap" }}>
          ⬇ DOWNLOAD CSV
        </button>
      </div>

      {loading ? (
        <div style={{ textAlign: "center", padding: "60px 20px", color: C.grey, fontSize: 16, fontWeight: 700 }}>Loading this night's numbers…</div>
      ) : (
        <>
          {/* DOOR */}
          <Section title="🚪 DOOR AGENTS" hint="Wallets scanned in · covers activated · 💵 collected cash (cash taken at the door for wallet activations AND entry tickets — recharge cash shows under Bar/Cashier) · tables created at the door (broken down by type) · bookings cancelled. Tap any underlined figure for the full list.">
            <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 880 }}>
              <thead><tr style={{ background: C.bg }}>
                <Th>Employee</Th><Th>Scanned</Th><Th>Covers Activated</Th><Th>💵 Collected Cash</Th><Th>Tables Booked</Th>
                <Th>↳ Tables</Th><Th>↳ Aggregators</Th><Th>↳ Corporate</Th><Th>Bookings Cancelled</Th>
              </tr></thead>
              <tbody>
                {doorRows.length === 0 ? <EmptyRow cols={9} /> : doorRows.map(({ name, v }) => (
                  <tr key={name}>
                    <Cell bold>{labelFor(name)}</Cell>
                    <Cell num>{fmtN(v.scanned)}</Cell>
                    <Cell num>{fmtN(v.covCount)} · {fmtRs(v.covAmt)}</Cell>
                    <Cell num>{v.cashAmt > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "cash", name, title: "COLLECTED CASH — DOOR", rows: v.cashDetail })}
                        title="View every wallet this cash came from"
                        style={{ font: "inherit", color: "#0E7C5A", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtRs(v.cashAmt)}
                      </button>
                    ) : <span>{fmtRs(0)}</span>}</Cell>
                    <Cell num bold>{fmtN(v.tables)}</Cell>
                    <Cell num>{fmtN(v.wTable)}</Cell>
                    <Cell num>{fmtN(v.wAggr)}</Cell>
                    <Cell num>{fmtN(v.wCorp)}</Cell>
                    <Cell num>{fmtN(v.cancCount)} · {fmtRs(v.cancAmt)}</Cell>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          {/* BAR */}
          <Section title="🍸 BAR / CASHIER AGENTS" hint="Wallet recharges · 💵 collected cash (cash / cash-part-of-split recharges — covers bar walk-ins too, since walk-in money is collected as a recharge) · redemptions · bar walk-ins created · bill reprints · discounts · voided bills · voided items. Tap any underlined figure to see the table, customer, and exactly what happened.">
            <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 1020 }}>
              <thead><tr style={{ background: C.bg }}>
                <Th>Employee</Th><Th>Recharged</Th><Th>💵 Collected Cash</Th><Th>Redeemed</Th><Th>Walk-ins</Th>
                <Th>Reprints</Th><Th>Discounts</Th><Th>Voided Bills</Th><Th>Voided Items</Th>
              </tr></thead>
              <tbody>
                {barRows.length === 0 ? <EmptyRow cols={9} /> : barRows.map(({ name, v }) => (
                  <tr key={name}>
                    <Cell bold>{labelFor(name)}</Cell>
                    <Cell num>{fmtN(v.rcCount)} · {fmtRs(v.rcAmt)}</Cell>
                    <Cell num>{v.cashAmt > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "cash", name, title: "COLLECTED CASH — BAR / CASHIER", rows: v.cashDetail })}
                        title="View every recharge this cash came from"
                        style={{ font: "inherit", color: "#0E7C5A", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtRs(v.cashAmt)}
                      </button>
                    ) : <span>{fmtRs(0)}</span>}</Cell>
                    <Cell num>{fmtN(v.rdCount)} · {fmtRs(v.rdAmt)}</Cell>
                    <Cell num>{fmtN(v.wiCount)} · {fmtRs(v.wiAmt)}</Cell>
                    <Cell num>{fmtN(v.reprints)}</Cell>
                    <Cell num>{v.discCount > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "disc", name, title: "DISCOUNTS GIVEN", rows: v.discDetail })}
                        title="View each discounted bill + customer"
                        style={{ font: "inherit", color: "#0E7C5A", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtN(v.discCount)} · {fmtRs(v.discAmt)}
                      </button>
                    ) : <span>{fmtN(0)} · {fmtRs(0)}</span>}</Cell>
                    <Cell num>{v.voidBillCount > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "voids", name, title: "VOIDED BILLS", accent: "#FF5733", rows: v.voidBillDetail })}
                        title="View each voided bill + customer + items"
                        style={{ font: "inherit", color: "#FF5733", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtN(v.voidBillCount)} · {fmtRs(v.voidBillAmt)}
                      </button>
                    ) : <span>{fmtN(0)} · {fmtRs(0)}</span>}</Cell>
                    <Cell num>{v.voidItemsCount > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "voids", name, title: "VOIDED ITEMS", accent: "#B36B00", rows: v.voidItemsDetail })}
                        title="View each voided round + items pulled off"
                        style={{ font: "inherit", color: "#B36B00", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtN(v.voidItemsCount)} · {fmtRs(v.voidItemsAmt)}
                      </button>
                    ) : <span>{fmtN(0)} · {fmtRs(0)}</span>}</Cell>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          {/* CAPTAIN */}
          <Section title="🧑‍🍳 CAPTAIN AGENTS" hint="Full per-captain breakdown — tables handled · amount spent (gross) · net · billed/settled · unbilled (open) · bill due (staff tab) · wallet redeemed · cash/card/UPI · in-house vs aggregator discount (₹ + %) · SC · tax · voided bills · voided items · settle speed. Tap any underlined figure to see the table, customer, and exactly what happened. Includes RELEASED tables. Scroll sideways for all columns →">
            <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 1680 }}>
              <thead><tr style={{ background: C.bg }}>
                <Th>Employee</Th><Th>Handled</Th><Th>Amount Spent</Th><Th>Net</Th>
                <Th>Billed / Settled</Th><Th>Unbilled (Open)</Th><Th>Bill Due (Staff)</Th><Th>Wallet Redeemed</Th>
                <Th>Cash</Th><Th>Card</Th><Th>UPI</Th>
                <Th>In-house Disc</Th><Th>Aggregator Disc</Th>
                <Th>Service Charge</Th><Th>Tax</Th><Th>Voided Bills</Th><Th>Voided Items</Th><Th>Avg Settle</Th>
              </tr></thead>
              <tbody>
                {capRows.length === 0 ? <EmptyRow cols={18} /> : capRows.map(({ name, v }) => (
                  <tr key={name}>
                    <Cell bold>{labelFor(name)}</Cell>
                    <Cell num bold>{fmtN(v.handled)}</Cell>
                    <Cell num>{fmtRs(v.grossAmt)}</Cell>
                    <Cell num>{fmtRs(v.netAmt)}</Cell>
                    <Cell num bold>{fmtN(v.billCount)} · {fmtRs(v.billAmt)}</Cell>
                    <Cell num>{v.unbilledCount > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "unbilled", name, title: "UNBILLED (OPEN) TABLES", rows: v.unbilledDetail })}
                        title="View each open table + items ordered"
                        style={{ font: "inherit", color: "#B36B00", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtN(v.unbilledCount)} · {fmtRs(v.unbilledAmt)}
                      </button>
                    ) : <span>{fmtN(0)} · {fmtRs(0)}</span>}</Cell>
                    <Cell num>{fmtN(v.billDueCount)} · {fmtRs(v.billDueAmt)}</Cell>
                    <Cell num>{fmtN(v.walletCount)} · {fmtRs(v.walletAmt)}</Cell>
                    <Cell num>{v.cashAmt > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "cash", name, title: "COLLECTED CASH — CAPTAIN", rows: v.cashDetail })}
                        title="View every table this cash came from"
                        style={{ font: "inherit", color: "#0E7C5A", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtRs(v.cashAmt)}
                      </button>
                    ) : <span>{fmtRs(0)}</span>}</Cell>
                    <Cell num>{fmtRs(v.cardAmt)}</Cell>
                    <Cell num>{fmtRs(v.upiAmt)}</Cell>
                    <Cell num>{fmtRs(v.discInAmt)} · {fmtPct(v.discInAmt, v.discInBase)}</Cell>
                    <Cell num>{fmtRs(v.discAggAmt)} · {fmtPct(v.discAggAmt, v.discAggBase)}</Cell>
                    <Cell num>{fmtRs(v.sc)}</Cell>
                    <Cell num>{fmtRs(v.tax)}</Cell>
                    <Cell num>{v.leakCount > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "voids", name, title: "VOIDED BILLS", accent: "#FF5733", rows: v.voidDetail.filter((d) => d.kind === "bill-void") })}
                        title="View each voided bill + customer + items"
                        style={{ font: "inherit", color: "#FF5733", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtN(v.leakCount)} · {fmtRs(v.leakAmt)}
                      </button>
                    ) : <span>{fmtN(0)} · {fmtRs(0)}</span>}</Cell>
                    <Cell num>{v.itemsVoidCount > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "voids", name, title: "VOIDED ITEMS", accent: "#B36B00", rows: v.voidDetail.filter((d) => d.kind === "items-void") })}
                        title="View each items-void + customer + items pulled off"
                        style={{ font: "inherit", color: "#B36B00", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtN(v.itemsVoidCount)} · {fmtRs(v.itemsVoidAmt)}
                      </button>
                    ) : <span>{fmtN(0)} · {fmtRs(0)}</span>}</Cell>
                    <Cell num>{v.settleCount > 0 ? `${fmtDur(v.settleMsSum / v.settleCount)} (${fmtN(v.settleCount)})` : "—"}</Cell>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <div style={{ fontSize: 11, color: C.grey, fontWeight: 600, lineHeight: 1.5, marginTop: 4 }}>
            Note: this report now includes RELEASED tables (a table archived to history the moment the captain frees it) so past nights and freed tonight-tables no longer disappear.
            "Amount Spent" = gross consumption (items + service charge + tax, before discount); "Net" = items after discount — both reconcile with the Boss → Sales dashboard. "Billed / Settled" = money actually collected at the table; "Unbilled (Open)" = tables still running (estimated); "Bill Due (Staff)" = tables moved to a staff friends-&-family tab (settled later via salary, kept out of Billed). "Wallet Redeemed" = the pre-loaded cover money used on the bill (its cash/card/UPI is counted when the wallet was loaded, so it is NOT re-counted under Cash/Card/UPI here). "Cash / Card / UPI" = fresh tender collected at the table only.
            "In-house Disc" and "Aggregator Disc" each show ₹ and the effective % (aggregator % = the platform's commission, gross − net). "Voided Bills" = whole-bill write-offs (pure money lost) — tap to see each bill; "Voided Items" = item/round-level voids pulled off a running table — tap to see what was removed.
            Discount / service-charge / tax persist from v3.224 onward — bills printed before that show ₹0 in those columns. "Avg Settle" = average time from a guest tapping "Call Captain to Settle Bill" to the captain marking it paid (sample count in brackets); only in-app bill requests count, so it can be blank. A table that changed captains mid-shift credits only the final captain on record.
          </div>

          {/* 🆕 VOIDS — PRESSED BY (accountability). Voids above are attributed to
              the TABLE's captain; this shows who physically pushed the button. */}
          <Section title="🔘 VOIDS — PRESSED BY (who pushed the button)" hint="The Captain / Bar void columns above credit each void to the TABLE's captain (whose table lost the money). This table shows who PHYSICALLY pressed void — regardless of whose table it was. A manager approving voids all over the floor shows the full total here. Tap a figure to see every void they pressed, with the table + reason.">
            <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 640 }}>
              <thead><tr style={{ background: C.bg }}>
                <Th>Pressed By</Th><Th>Voided Bills</Th><Th>Voided Items</Th><Th>Total Voided</Th>
              </tr></thead>
              <tbody>
                {pressedRows.length === 0 ? <EmptyRow cols={4} /> : pressedRows.map(({ name, v }) => (
                  <tr key={name}>
                    <Cell bold>{labelFor(name)}</Cell>
                    <Cell num>{v.billCount > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "voids", name, title: `VOIDED BILLS PRESSED BY ${labelFor(name)}`, accent: "#FF5733", rows: v.detail.filter((d) => d.kind === "bill-void") })}
                        title="View each whole-bill void this person pressed"
                        style={{ font: "inherit", color: "#FF5733", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtN(v.billCount)} · {fmtRs(v.billAmt)}
                      </button>
                    ) : <span>{fmtN(0)} · {fmtRs(0)}</span>}</Cell>
                    <Cell num>{v.itemsCount > 0 ? (
                      <button type="button" onClick={() => setDetail({ type: "voids", name, title: `VOIDED ITEMS PRESSED BY ${labelFor(name)}`, accent: "#B36B00", rows: v.detail.filter((d) => d.kind !== "bill-void") })}
                        title="View each item/round void this person pressed"
                        style={{ font: "inherit", color: "#B36B00", fontWeight: 900, background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                        {fmtN(v.itemsCount)} · {fmtRs(v.itemsAmt)}
                      </button>
                    ) : <span>{fmtN(0)} · {fmtRs(0)}</span>}</Cell>
                    <Cell num bold>{fmtN(v.billCount + v.itemsCount)} · {fmtRs(v.billAmt + v.itemsAmt)}</Cell>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <div style={{ fontSize: 11, color: C.grey, fontWeight: 600, lineHeight: 1.5, marginTop: 4 }}>
            Note: the same void appears in BOTH places on purpose — under the table's captain above (whose table leaked) AND under the person who pressed it here (accountability). So do not add the two tables together. "Pressed By" totals every whole-bill and item/round void a staff member personally actioned, across everyone's tables and the bar.
          </div>
        </>
      )}

      {/* 🆕 DRILL-IN POPUP — read-only detail for Unbilled / Voids columns. */}
      {detail && (() => {
        const isVoids = detail.type === "voids";
        const isDisc = detail.type === "disc";
        const isCash = detail.type === "cash";
        const accent = detail.type === "voids" ? detail.accent : (detail.type === "disc" || detail.type === "cash") ? "#0E7C5A" : "#B36B00";
        const totalRs = isVoids
          ? (detail.rows as BarVoid[]).reduce((s, r) => s + (r.valueLost || 0), 0)
          : isDisc
          ? (detail.rows as BarDisc[]).reduce((s, r) => s + (r.discAmt || 0), 0)
          : isCash
          ? (detail.rows as CashRow[]).reduce((s, r) => s + (r.amount || 0), 0)
          : (detail.rows as CapUnbilled[]).reduce((s, r) => s + (r.billFinal || 0), 0);
        const headEmoji = isVoids ? "🚫" : isDisc ? "🏷" : isCash ? "💵" : "🟠";
        const countWord = isVoids
          ? (detail.rows.length === 1 ? "void" : "voids")
          : isDisc
          ? (detail.rows.length === 1 ? "discount" : "discounts")
          : isCash
          ? (detail.rows.length === 1 ? "cash payment" : "cash payments")
          : (detail.rows.length === 1 ? "open table" : "open tables");
        const ItemList = ({ items }: { items: CapItemLine[] }) => (
          items.length === 0 ? (
            <div style={{ fontSize: 12, color: C.grey, fontWeight: 700, padding: "4px 0" }}>No item lines recorded.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              {items.map((it, i) => (
                <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 12.5, fontWeight: 700, color: C.ink }}>
                  <span><span style={{ fontFamily: NUM_FONT, color: accent }}>{it.qty}×</span> {it.n || "—"}</span>
                  <span style={{ fontFamily: NUM_FONT, whiteSpace: "nowrap" }}>{fmtRs((it.p || 0) * (it.qty || 0))}</span>
                </div>
              ))}
            </div>
          )
        );
        const MoneyRow = ({ label, value, strong }: { label: string; value: number; strong?: boolean }) => (
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: strong ? 14 : 12.5, fontWeight: strong ? 900 : 700, color: C.ink }}>
            <span>{label}</span><span style={{ fontFamily: NUM_FONT }}>{fmtRs(value)}</span>
          </div>
        );
        return (
          <div onClick={() => setDetail(null)}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 9000, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "40px 16px", overflowY: "auto" }}>
            <div onClick={(e) => e.stopPropagation()}
              style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 16, width: "100%", maxWidth: 560, boxShadow: "0 20px 60px rgba(0,0,0,0.35)", fontFamily: "'Space Grotesk', sans-serif" }}>
              {/* header */}
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, padding: "16px 18px", borderBottom: `2px solid ${C.ink}` }}>
                <div>
                  <div style={{ fontSize: 17, fontWeight: 900, color: C.ink, letterSpacing: 0.3 }}>
                    {headEmoji} {detail.type === "unbilled" ? "UNBILLED (OPEN) TABLES" : detail.title}
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: accent, marginTop: 2 }}>{labelFor(detail.name)}</div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: C.grey, marginTop: 4 }}>
                    {fmtN(detail.rows.length)} {countWord} · {fmtRs(totalRs)} total
                  </div>
                </div>
                <button type="button" onClick={() => setDetail(null)}
                  style={{ flexShrink: 0, width: 34, height: 34, borderRadius: 8, background: C.bg, border: `2px solid ${C.ink}`, color: C.ink, fontSize: 16, fontWeight: 900, cursor: "pointer", lineHeight: 1 }}>×</button>
              </div>
              {/* body */}
              <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12, maxHeight: "62vh", overflowY: "auto" }}>
                {detail.rows.length === 0 ? (
                  <div style={{ padding: "24px 8px", textAlign: "center", fontSize: 13, fontWeight: 700, color: C.grey }}>Nothing to show.</div>
                ) : isVoids ? (
                  (detail.rows as BarVoid[]).map((r, i) => (
                    <div key={i} style={{ border: `2px solid ${C.ink}`, borderRadius: 12, padding: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", marginBottom: 6 }}>
                        <div style={{ fontSize: 14, fontWeight: 900, color: C.ink }}>
                          🪑 {r.tableId || "—"}{r.customerName ? ` · ${r.customerName}` : ""}
                        </div>
                        <span style={{ fontFamily: NUM_FONT, fontSize: 14, fontWeight: 900, color: accent, whiteSpace: "nowrap" }}>−{fmtRs(r.valueLost)}</span>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                        <span style={{ fontSize: 10.5, fontWeight: 900, letterSpacing: 0.4, textTransform: "uppercase", color: "#fff", background: r.kind === "bill-void" ? "#FF5733" : "#B36B00", borderRadius: 6, padding: "2px 7px" }}>
                          {r.kind === "bill-void" ? "WHOLE BILL VOID" : "ITEMS VOID"}
                        </span>
                        {r.phone ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>📞 {r.phone}</span> : null}
                        {r.at ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>🕑 {fmtClock(r.at)}</span> : null}
                        {r.performedBy ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>👤 by {r.performedBy}</span> : null}
                      </div>
                      {r.reason ? <div style={{ fontSize: 12, fontWeight: 700, color: C.ink, marginBottom: 8, fontStyle: "italic" }}>“{r.reason}”</div> : null}
                      <div style={{ fontSize: 10.5, fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", color: C.grey, marginBottom: 4 }}>
                        {r.kind === "bill-void" ? "Items on the voided bill" : "Items voided"}
                      </div>
                      <ItemList items={r.items} />
                    </div>
                  ))
                ) : isCash ? (
                  (detail.rows as CashRow[]).map((r, i) => (
                    <div key={i} style={{ border: `2px solid ${C.ink}`, borderRadius: 12, padding: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", marginBottom: 6 }}>
                        <div style={{ fontSize: 14, fontWeight: 900, color: C.ink }}>
                          🪑 {r.tableId || "—"}{r.customerName ? ` · ${r.customerName}` : ""}
                        </div>
                        <span style={{ fontFamily: NUM_FONT, fontSize: 14, fontWeight: 900, color: accent, whiteSpace: "nowrap" }}>+{fmtRs(r.amount)}</span>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        <span style={{ fontSize: 10.5, fontWeight: 900, letterSpacing: 0.4, textTransform: "uppercase", color: "#fff", background: "#0E7C5A", borderRadius: 6, padding: "2px 7px" }}>
                          {r.note || "CASH"}
                        </span>
                        {r.phone ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>📞 {r.phone}</span> : null}
                        {r.at ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>🕑 {fmtClock(r.at)}</span> : null}
                      </div>
                    </div>
                  ))
                ) : isDisc ? (
                  (detail.rows as BarDisc[]).map((r, i) => (
                    <div key={i} style={{ border: `2px solid ${C.ink}`, borderRadius: 12, padding: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", marginBottom: 6 }}>
                        <div style={{ fontSize: 14, fontWeight: 900, color: C.ink }}>
                          🪑 {r.tableId || "—"}{r.customerName ? ` · ${r.customerName}` : ""}
                        </div>
                        <span style={{ fontFamily: NUM_FONT, fontSize: 14, fontWeight: 900, color: accent, whiteSpace: "nowrap" }}>−{fmtRs(r.discAmt)}</span>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                        {r.source ? <span style={{ fontSize: 10.5, fontWeight: 900, letterSpacing: 0.4, textTransform: "uppercase", color: "#fff", background: "#0E7C5A", borderRadius: 6, padding: "2px 7px" }}>{r.source}</span> : null}
                        {r.phone ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>📞 {r.phone}</span> : null}
                        {r.at ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>🕑 {fmtClock(r.at)}</span> : null}
                        {r.performedBy ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>👤 by {r.performedBy}</span> : null}
                      </div>
                      {r.items && r.items.length > 0 ? (
                        <>
                          <div style={{ fontSize: 10.5, fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", color: C.grey, marginBottom: 4 }}>Items on the bill</div>
                          <ItemList items={r.items} />
                        </>
                      ) : null}
                      {(r.billBefore > 0 || r.billAfter > 0) ? (
                        <div style={{ borderTop: `1px solid ${C.ink}`, marginTop: 10, paddingTop: 8, display: "flex", flexDirection: "column", gap: 3 }}>
                          {r.billBefore > 0 ? <MoneyRow label="Bill before discount" value={r.billBefore} /> : null}
                          <MoneyRow label="Discount given" value={-r.discAmt} />
                          {r.billAfter > 0 ? <MoneyRow label="Bill after discount" value={r.billAfter} strong /> : null}
                        </div>
                      ) : null}
                    </div>
                  ))
                ) : (
                  (detail.rows as CapUnbilled[]).map((r, i) => (
                    <div key={i} style={{ border: `2px solid ${C.ink}`, borderRadius: 12, padding: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", marginBottom: 2 }}>
                        <div style={{ fontSize: 14, fontWeight: 900, color: C.ink }}>
                          🪑 {r.tableId || "—"}{r.customerName ? ` · ${r.customerName}` : ""}
                        </div>
                        <span style={{ fontFamily: NUM_FONT, fontSize: 14, fontWeight: 900, color: accent, whiteSpace: "nowrap" }}>{fmtRs(r.billFinal)}</span>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                        {r.phone ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>📞 {r.phone}</span> : null}
                        {r.when ? <span style={{ fontSize: 11, fontWeight: 700, color: C.grey }}>🕑 {fmtClock(r.when)}</span> : null}
                        <span style={{ fontSize: 10.5, fontWeight: 900, letterSpacing: 0.4, textTransform: "uppercase", color: "#fff", background: "#B36B00", borderRadius: 6, padding: "2px 7px" }}>OPEN</span>
                      </div>
                      <div style={{ fontSize: 10.5, fontWeight: 900, letterSpacing: 0.5, textTransform: "uppercase", color: C.grey, marginBottom: 4 }}>Items ordered</div>
                      <ItemList items={r.items} />
                      <div style={{ borderTop: `1px solid ${C.ink}`, marginTop: 10, paddingTop: 8, display: "flex", flexDirection: "column", gap: 3 }}>
                        <MoneyRow label="Subtotal" value={r.subtotal} />
                        {r.sc > 0 ? <MoneyRow label="Service charge" value={r.sc} /> : null}
                        {r.tax > 0 ? <MoneyRow label="Tax (GST)" value={r.tax} /> : null}
                        {r.disc > 0 ? <MoneyRow label="Discount" value={-r.disc} /> : null}
                        <MoneyRow label="Running total (est.)" value={r.billFinal} strong />
                      </div>
                    </div>
                  ))
                )}
              </div>
              {/* footer */}
              <div style={{ padding: "12px 18px", borderTop: `2px solid ${C.ink}`, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: C.grey }}>
                  {isVoids ? "Read-only · matches the column total." : isDisc ? "Read-only · matches the Discounts column total." : isCash ? "Read-only · matches the Collected Cash column total." : "Read-only · estimated running bills, matches the Unbilled column total."}
                </div>
                <button type="button" onClick={() => setDetail(null)}
                  style={{ padding: "9px 18px", borderRadius: 8, background: C.ink, border: `2px solid ${C.ink}`, color: "#fff", fontSize: 13, fontWeight: 900, letterSpacing: 0.5, cursor: "pointer" }}>CLOSE</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
