// ─────────────────────────────────────────────────────────────────────
// 🆕 2026-06-06 — LIVE REPORTS (Boss Mode → Live Reports tab)
// Venue performance for ONE operational night, styled exactly like the
// Door / Bar / Agents reports (white card boxes, 2px black border, NIGHT
// date picker, CSV export). Most metrics are broken down into a small
// table inside the box for all 3 FLOORS: Ground · First · Rooftop.
//
// 🔴 FLOOR MAPPING (Khushi has 4 internal zones, wants 3 floors):
//   ground            → Ground
//   dining + smoking  → First      (smoking zone folded into First)
//   rooftop           → Rooftop
// Change `toFloor3` if smoking should sit under Ground/Rooftop instead.
//
// DATA SOURCES (read-only):
//   • tableReservations (subscribeToHodReservations) — the table bookings:
//     floor, paymentStatus, amountPaid, tabRounds (items), taxAmount,
//     serviceChargeAmount, discountAmount/Percent, captainName, source/
//     aggregator. Item food/drink split via HodOrderItem.t.
//   • covers (subscribeToCoversForNight) — coverUsed = ₹ redeemed from
//     the cover wallet; non-table covers feed the bar side of top-5 items.
//   • tableHistory (subscribeToTableHistory) — RELEASED tables. When the
//     captain taps RELEASE the reservation is archived here and the live
//     tableReservations + covers docs are DELETED, so without this source the
//     money totals (billed/discount/SC/net+gross/cover-wallet) would drop the
//     instant a table is released. Released tables count toward sales but NOT
//     occupancy/LIVE (the table is free again).
//   • Tax math reuses computeHodBreakdown (the app's single source of
//     truth) when a reservation hasn't persisted tax/SC (pre-v3.224).
//
// METRIC DEFINITIONS (shown as the hint under each box so Khushi can see
// exactly what each number means and ask for a tweak):
//   Live tables       — tables with a RUNNING order (≥1 ordered item); a table
//                       that is only booked/assigned with no order is NOT live.
//   Billed amount     — ₹ already collected (paymentStatus = paid).
//   Unbilled amount   — ₹ still open on tables with an OPEN bill (not paid).
//   Discount          — aggregator vs in-house ₹ knocked off the bill.
//   Service tax       — Service Charge ₹ + Tax (GST) ₹.
//   Tables available  — floor capacity − occupied (assigned/seated) tables.
//   Cover redeemed    — ₹ the CAPTAIN redeemed at tables (excludes bar mode).
//   Food / Drink sales— item subtotal split by t = food | drink.
//   NET sales         — item subtotal − discount (EXCLUDES SC + tax + disc).
//   Gross sales       — item subtotal + SC + tax.
// ─────────────────────────────────────────────────────────────────────
import { useEffect, useMemo, useState } from "react";
import {
  subscribeToCoversForNight, subscribeToHodReservations, subscribeToTableHistory,
  computeHodBreakdown,
  type HodCover, type HodTableReservation, type HodOrderItem,
} from "@/lib/firestore-hod";
import { getOperationalNightStr, zeroTenderMix, tenderMixTotal, addReservationTender, TENDER_BUCKETS, TENDER_LABELS } from "@/lib/utils-pos";
import { DOOR_TABLE_OPTIONS, doorFloorForTable } from "@/lib/door-tables";

// ── helpers ───────────────────────────────────────────────────────────
const fmtRs = (n: number) => "₹" + Math.round(n || 0).toLocaleString("en-IN");
const fmtN = (n: number) => (n || 0).toLocaleString("en-IN");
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

// ── floors ────────────────────────────────────────────────────────────
type Floor3 = "Ground" | "First" | "Rooftop";
const FLOORS3: Floor3[] = ["Ground", "First", "Rooftop"];
const toFloor3 = (key?: string): Floor3 => {
  const k = (key || "").toLowerCase();
  // 🔴 2026-06-26 (Khushi) — match by SUBSTRING, not exact equality. The ground
  // floor is stored under SEVERAL strings across the app: door config "ground",
  // the Captain floor-map key "dance", and the label "Ground Floor". An exact
  // `=== "ground"` test missed "dance"/"Ground Floor", so every ground-floor
  // table (e.g. C1) was silently bucketed into First — its billed/discount/sales
  // vanished from the Ground row. Substring matching covers all spellings.
  if (k.includes("ground") || k.includes("dance")) return "Ground";
  if (k.includes("roof") || k.includes("terrace")) return "Rooftop";
  return "First"; // first / dining / smoking / anything unmapped
};
const isProxyId = (id: string) => /-PX\d+$/.test(id);
// Real (non-proxy) table capacity per 3-floor bucket, derived from the
// shared door config so it never drifts from the picker.
const TOTAL_TABLES: Record<Floor3, number> = (() => {
  const o: Record<Floor3, number> = { Ground: 0, First: 0, Rooftop: 0 };
  for (const g of DOOR_TABLE_OPTIONS) {
    const f = toFloor3(g.floor);
    for (const id of g.tables) if (!isProxyId(id)) o[f] += 1;
  }
  return o;
})();
// 🆕 2026-06-08 (Khushi) — uppercase REAL table id → its 3-floor bucket, from
// the SAME shared door config as TOTAL_TABLES (proxies excluded). Used to count
// LIVE TABLES the way the Captain floor map does: a real table is "occupied"
// the instant a non-cancelled reservation maps to it (released = doc deleted),
// regardless of arrival/paid state. Keeps capacity + live in one universe so
// available = capacity − live can never go negative.
const REAL_TABLE_FLOOR: Map<string, Floor3> = (() => {
  const m = new Map<string, Floor3>();
  for (const g of DOOR_TABLE_OPTIONS) {
    const f = toFloor3(g.floor);
    for (const id of g.tables) if (!isProxyId(id)) m.set(id.toUpperCase(), f);
  }
  return m;
})();

// ── channels (aggregators + in-house) ─────────────────────────────────
type Channel = "Swiggy" | "Zomato" | "EazyDiner" | "In-house" | "Others";
const CHANNELS: Channel[] = ["Swiggy", "Zomato", "EazyDiner", "In-house", "Others"];
const channelOf = (r: HodTableReservation): Channel => {
  const s = ((r.aggregator || r.source || "") + "").toLowerCase();
  if (/swiggy/.test(s)) return "Swiggy";
  if (/zomato/.test(s)) return "Zomato";
  if (/eazydiner|eazydinner/.test(s)) return "EazyDiner";
  if (s === "" || s === "inhouse" || s === "in-house" || s === "corporate" || s === "walkin" || s === "walk-in") return "In-house";
  return "Others";
};

// ── per-floor accumulator ─────────────────────────────────────────────
interface FloorAgg {
  liveTables: number;     // tables with a RUNNING order (≥1 ordered item)
  occupiedTables: number; // tables assigned/seated (for available = capacity − occupied)
  billed: number;     // ₹ collected (paid)
  unfilled: number;   // ₹ open on live tables
  aggDisc: number; inhDisc: number;
  sc: number; tax: number;
  food: number; drink: number;
  net: number; gross: number;
}
const zeroFloor = (): FloorAgg => ({ liveTables: 0, occupiedTables: 0, billed: 0, unfilled: 0, aggDisc: 0, inhDisc: 0, sc: 0, tax: 0, food: 0, drink: 0, net: 0, gross: 0 });

export default function LiveReports() {
  const [night, setNight] = useState<string>(() => getOperationalNightStr());
  const [covers, setCovers] = useState<HodCover[]>([]);
  const [reservations, setReservations] = useState<HodTableReservation[]>([]);
  // 🆕 2026-06-08 (Khushi) — RELEASED tables, archived to `tableHistory` when the
  // captain taps RELEASE (the live reservation + cover docs are then deleted).
  // Without these the report's money totals (billed / discount / SC / net+gross /
  // cover-wallet redeemed) DROP the moment a table is released — the leakage
  // Khushi reported. Folded into the SAME aggregation as live reservations, but
  // they DON'T count toward occupancy/LIVE (a released table is genuinely free).
  const [history, setHistory] = useState<HodTableReservation[]>([]);
  const [loading, setLoading] = useState(true);
  // 🔍 2026-06-27 (Khushi) — table-by-table BREAKDOWN toggle (default off): trace
  // a mystery floor total (e.g. "First billed ₹X with no visible table") to the
  // exact booking behind it. Reads already-loaded data → ZERO extra Firestore reads.
  const [showDetail, setShowDetail] = useState(false);

  const nextDay = useMemo(() => nextDayStr(night), [night]);

  // Covers (night + nextDay for the 7AM operational rollover).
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

  // Released-table history (night + nextDay) — see `history` state note above.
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

  // ── AGGREGATION ─────────────────────────────────────────────────────
  const agg = useMemo(() => {
    const floor: Record<Floor3, FloorAgg> = { Ground: zeroFloor(), First: zeroFloor(), Rooftop: zeroFloor() };
    const channel: Record<Channel, { amt: number; count: number }> =
      { Swiggy: { amt: 0, count: 0 }, Zomato: { amt: 0, count: 0 }, EazyDiner: { amt: 0, count: 0 }, "In-house": { amt: 0, count: 0 }, Others: { amt: 0, count: 0 } };
    // 🆕 2026-06-26 (Khushi) — aggregator GROSS vs NET reconciliation. For each
    // platform: gross = full invoice BILLED to the guest; net = what the venue
    // actually COLLECTS after the platform discount. discount = gross − net.
    // gross prefers the new aggregatorGrossAmount field; falls back to amountPaid
    // on legacy docs (where amountPaid WAS the gross). net prefers
    // aggregatorNetAmount, else amountPaid (which is now the net on new docs).
    type AggSettle = { gross: number; net: number; count: number };
    const aggSettle: Record<Channel, AggSettle> =
      { Swiggy: { gross: 0, net: 0, count: 0 }, Zomato: { gross: 0, net: 0, count: 0 }, EazyDiner: { gross: 0, net: 0, count: 0 }, "In-house": { gross: 0, net: 0, count: 0 }, Others: { gross: 0, net: 0, count: 0 } };
    const cap = new Map<string, { tables: number; amt: number }>();
    const foodItems = new Map<string, { qty: number; amt: number }>();
    const drinkItems = new Map<string, { qty: number; amt: number }>();
    // 🆕 2026-06-08 (Khushi) — LIVE TABLES = occupied REAL tiles (deduped by
    // table id), matching the Captain floor map's occupancy. Captain-mode cover
    // redemption is tracked here from each reservation's walletRedemptions[]
    // (written ONLY by redeemFromWalletAtTable — i.e. the captain settling a
    // table against a wallet), so bar-mode redemptions are excluded.
    const occupied: Record<Floor3, Set<string>> = { Ground: new Set(), First: new Set(), Rooftop: new Set() };
    // 🆕 2026-06-08 (Khushi) — LIVE = only tables with a RUNNING order (≥1 ordered
    // item). An assigned/booked table with no order placed yet is occupied (counts
    // against availability) but NOT "live". Deduped by table id, real tiles only.
    const liveOrdered: Record<Floor3, Set<string>> = { Ground: new Set(), First: new Set(), Rooftop: new Set() };
    const walletRefs = new Set<string>();
    let walletRedeemed = 0;
    // 🆕 2026-06-30 (Khushi) — PAYMENT METHODS COLLECTED: how tonight's settled
    // table bills were actually paid (cash/UPI/card/split/others). Reconciles to
    // the BILLED total (sum of realized amountPaid across paid live+history).
    const tender = zeroTenderMix();
    // 🆕 2026-06-12 v3.267 (Khushi) — count/sum IN-HOUSE discounts applied to
    // AGGREGATOR bookings. Aggregator bills normally print full menu price, so a
    // house ₹-off on an aggregator table is unusual and means money collected is
    // below the printed bill (e.g. FD7). Surfaced as a warning in the DISCOUNT box.
    let aggInhouseDiscCount = 0;
    let aggInhouseDiscAmt = 0;

    // 🔍 2026-06-27 (Khushi) — per-booking BREAKDOWN rows so any floor total can be
    // traced to the exact table behind it (display-only; never feeds money math).
    type DetailRow = { table: string; floor: Floor3; src: "live" | "released"; paid: boolean; billed: number; unbilled: number; items: number; channel: Channel; offMap: boolean; occupies: boolean; name: string };
    const details: DetailRow[] = [];

    const addItem = (it: HodOrderItem) => {
      const name = (it.n || "").trim();
      if (!name) return;
      const qty = it.qty || 0;
      const amt = (it.p || 0) * qty;
      const bucket = (it.t || "drink") === "food" ? foodItems : drinkItems;
      const e = bucket.get(name) || { qty: 0, amt: 0 };
      e.qty += qty; e.amt += amt; bucket.set(name, e);
    };

    // 🆕 2026-06-08 (Khushi) — process LIVE reservations AND released-table
    // history through the SAME money aggregation. A released table is settled
    // sales that must NOT vanish from the report (the leakage Khushi reported).
    // `countOccupancy` is true ONLY for live reservations: a released table is
    // genuinely free, so it must not inflate LIVE/occupied (and thus must not
    // shrink AVAILABLE). Dedupe by bookingRef so a doc that somehow appears in
    // both lists (shouldn't — release deletes the live doc) is counted once.
    const seenRefs = new Set<string>();
    const processRes = (r: HodTableReservation, countOccupancy: boolean) => {
      const st = (r.status || "").toLowerCase();
      // 2026-07-16 — voidBill() stamps status:"voided"; a voided bill is not a
      // sale and must not show as an open/running table (mirrors venue-sales).
      if (st === "cancelled" || st === "voided") return;
      // Dedupe across live + history. Prefer bookingRef (stable across the
      // archive copy). Fallback to a composite of identity fields so a row
      // WITHOUT a bookingRef still can't double-count between the two lists
      // (the live _docId and the `hist:`-prefixed archive _docId differ, so
      // _docId alone is unsafe for cross-list dedupe).
      const dedupeKey = r.bookingRef
        ? `ref:${r.bookingRef}`
        : `cmp:${(r.tableId || "").toUpperCase()}|${r.bookedAt || ""}|${r.amountPaid || 0}|${r.arrivalTime || ""}`;
      if (seenRefs.has(dedupeKey)) return;
      seenRefs.add(dedupeKey);
      const fkey = r.floor || doorFloorForTable(r.tableId || "")?.floor;
      const F = toFloor3(fkey);
      const A = floor[F];

      const items = (r.tabRounds || []).flatMap((rd) => rd.items || []);
      // 🆕 2026-08-04 (owner: "captain report values look wrong") — NC settles
      // are NOT sales. Tables settled as COMPLIMENTARY / OWNERS / NC-COMP get
      // paymentStatus:"paid" with amountPaid 0, so the old `amountPaid ||
      // billFinal` fallback booked their FULL bill value into BILLED, NET/GROSS,
      // FOOD & DRINK, SC & TAX, channel and the tender mix ("Others" ballooned).
      // Mirror venue-sales' Sales Report filter EXACTLY (the report the owner
      // audits against): movedToBillDue (Staff F&F / BILL DUE) is checked FIRST
      // — it stays a real sale — then comp / owner / nc_comp rows are dropped
      // from ALL money while still counting occupancy (guests really sat there).
      const isBillDueRow = !!(r as any).movedToBillDue;
      const pmL = String((r as any).paymentMode || "").toLowerCase();
      const isNcFreebie = !isBillDueRow && (
        (r as any).complimentary === true || (r as any).ownerTab === true ||
        (r as any).ncComp === true || pmL.includes("nc_comp"));
      if (isNcFreebie) {
        const realFloorNc = countOccupancy ? REAL_TABLE_FLOOR.get((r.tableId || "").toUpperCase()) : undefined;
        if (realFloorNc) {
          const tid = (r.tableId || "").toUpperCase();
          occupied[realFloorNc].add(tid);
          if (items.length > 0) liveOrdered[realFloorNc].add(tid);
        }
        details.push({
          table: (r.tableId || "").trim() || "(no table)",
          floor: F, src: countOccupancy ? "live" : "released", paid: false,
          billed: 0, unbilled: 0, items: items.length, channel: channelOf(r),
          offMap: !doorFloorForTable(r.tableId || ""), occupies: !!realFloorNc,
          name: ("NC · " + (r.customerName || (r as any).name || "")).slice(0, 22),
        });
        return;
      }
      const bd = computeHodBreakdown(items);
      const subtotal = bd.subtotal;
      const foodSub = bd.foodSubtotal;
      const drinkSub = bd.drinkSubtotal;
      const isPaid = (r.paymentStatus || "").toLowerCase() === "paid";
      // 🔴 SC / tax / discount source:
      //   PAID bills → TRUST the persisted amounts (markTablePaid writes them,
      //     and a waived component is intentionally 0/absent → treat missing as
      //     0). Recomputing from items would WRONGLY restore a waived SC / tax.
      //   OPEN bills → nothing persisted yet (SC/tax are stamped at mark-paid),
      //     so estimate the running figure from the current items; honour an
      //     already-applied discount (captain/aggregator) if present.
      let sc: number, tax: number, disc: number;
      if (isPaid) {
        sc = (r as any).serviceChargeAmount || 0;
        tax = r.taxAmount || 0;
        disc = r.discountAmount || 0;
      } else {
        sc = bd.serviceCharge;
        tax = bd.gst;
        disc = (r.discountAmount || 0) > 0 ? (r.discountAmount || 0) : subtotal * ((r.discountPercent || 0) / 100);
      }
      const billFinal = Math.max(0, subtotal + sc + tax - disc);
      const realized = isPaid ? (r.amountPaid || billFinal) : 0;
      // PAYMENT METHODS COLLECTED — feed the SAME realized value BILLED uses so
      // the tender mix reconciles even on legacy paid docs missing amountPaid.
      addReservationTender(tender, r as any, realized);
      const value = isPaid ? realized : billFinal;          // bill value this table represents
      const arrived = !!r.actualArrivalTime || items.length > 0;
      const openBill = !isPaid && arrived;

      // 🆕 LIVE TABLES (floor-map parity): a REAL table is occupied the moment a
      // non-cancelled reservation maps to it (released = doc deleted), settled or
      // not — exactly what the Captain floor map shows. Dedupe by table id so a
      // tile booked twice in one night counts once. Bucket by the table's own
      // floor (REAL_TABLE_FLOOR) so it lands in the same floor as its capacity.
      const realFloor = countOccupancy ? REAL_TABLE_FLOOR.get((r.tableId || "").toUpperCase()) : undefined;
      if (realFloor) {
        const tid = (r.tableId || "").toUpperCase();
        occupied[realFloor].add(tid);
        // LIVE = this table has a running order (≥1 ordered item).
        if (items.length > 0) liveOrdered[realFloor].add(tid);
      }

      // billed / unfilled (unbilled = ₹ still open on tables with an OPEN bill)
      if (openBill) { A.unfilled += billFinal; }
      if (isPaid) { A.billed += realized; }

      // 🆕 CAPTAIN-MODE cover redemption only: walletRedemptions[] is written
      // solely by redeemFromWalletAtTable (captain settling a table against a
      // wallet). Bar-mode redemptions bump cover.coverUsed directly and never
      // appear here, so they are correctly excluded.
      for (const wr of r.walletRedemptions || []) {
        const amt = wr.amount || 0;
        if (amt > 0) { walletRedeemed += amt; if (wr.walletRef) walletRefs.add(wr.walletRef); }
      }

      // money (open + paid both count toward sales of the night)
      const ch = channelOf(r);
      if (ch === "In-house") A.inhDisc += disc; else A.aggDisc += disc;
      // 🆕 2026-07-15 — skip rows settled VIA the platform tender (they stamp
      // aggregatorNetAmount): their discountAmount is the normal PRE-tax platform
      // discount now, not an unusual in-house ₹-off. FD7-style card settles on an
      // aggregator booking never stamp aggregatorNetAmount, so the warning stays.
      if (ch !== "In-house" && disc > 0 && (r as any).aggregatorNetAmount === undefined) { aggInhouseDiscCount += 1; aggInhouseDiscAmt += disc; }
      // 🆕 2026-06-26 (Khushi) — the AGGREGATOR discount is the platform commission
      // knocked off the bill = GROSS billed − NET received (settled aggregator bills
      // only). It lives in aggregatorGrossAmount/aggregatorNetAmount, NOT in the
      // in-house discountAmount/discountPercent fields — so without this the
      // "Aggregator" column always showed ₹0. Mirrors the AGGREGATOR BILLED vs
      // RECEIVED gross/net source exactly (legacy docs fall back to amountPaid → 0).
      // 2026-07-15 guard — pre-tax rows already added their stamped disc above
      // (gross === net here anyway); only add gross−net when no disc was stamped
      // so a hybrid row can't double-count the platform cut.
      if (ch !== "In-house" && isPaid && disc === 0) {
        const aggGross = (r as any).aggregatorGrossAmount ?? (r.amountPaid || billFinal);
        const aggNet = (r as any).aggregatorNetAmount ?? (r.amountPaid ?? aggGross);
        A.aggDisc += Math.max(0, aggGross - aggNet);
      }
      A.sc += sc; A.tax += tax;
      A.food += foodSub; A.drink += drinkSub;
      A.net += Math.max(0, subtotal - disc);
      A.gross += subtotal + sc + tax;

      // channel
      if (value > 0) { channel[ch].amt += value; channel[ch].count += 1; }

      // 🆕 2026-06-26 (Khushi) — aggregator GROSS vs NET settlement table. Only
      // PAID aggregator bills (an open table has no settled net yet). gross =
      // what was BILLED to the guest (aggregatorGrossAmount on new docs, else the
      // realized amountPaid on legacy docs); net = what the venue COLLECTED
      // (aggregatorNetAmount, else amountPaid — which IS the net on new docs).
      if (isPaid && ch !== "In-house") {
        const aggGross = (r as any).aggregatorGrossAmount ?? (r.amountPaid || billFinal);
        const aggNet = (r as any).aggregatorNetAmount ?? (r.amountPaid ?? aggGross);
        aggSettle[ch].gross += aggGross;
        aggSettle[ch].net += aggNet;
        aggSettle[ch].count += 1;
      }

      // captain
      if (r.captainName && (value > 0 || items.length > 0)) {
        const k = r.captainName.trim();
        const e = cap.get(k) || { tables: 0, amt: 0 };
        e.tables += 1; e.amt += value; cap.set(k, e);
      }

      // top items (table sales)
      for (const it of items) addItem(it);

      // 🔍 BREAKDOWN row (display-only). Captures EVERY non-cancelled booking so a
      // floor total can be traced to its table. occupies = counts toward LIVE/
      // AVAILABLE (live real table); offMap = tableId not on the floor plan → it
      // falls into the "First" catch-all bucket.
      if (isPaid || openBill || realFloor) {
        details.push({
          table: (r.tableId || "").trim() || "(no table)",
          floor: F,
          src: countOccupancy ? "live" : "released",
          paid: isPaid,
          billed: isPaid ? realized : 0,
          unbilled: openBill ? billFinal : 0,
          items: items.length,
          channel: ch,
          offMap: !doorFloorForTable(r.tableId || ""),
          occupies: !!realFloor,
          name: (r.customerName || (r as any).name || "").toString().slice(0, 22),
        });
      }
    };

    // LIVE reservations count toward occupancy; RELEASED history does NOT
    // (the table is free again) but its settled sales still count.
    for (const r of reservations) processRes(r, true);
    for (const r of history) processRes(r, false);

    // 🆕 2026-06-08 (Khushi) — the cover-wallet REDEEMED figure is now
    // captain-mode-only (summed above from reservation.walletRedemptions), so we
    // NO LONGER add cover.coverUsed here (that pooled bar-mode + table redemptions
    // together). This loop now only feeds the venue-wide top-5 from bar / entry
    // covers (table covers' sales are already on the reservation — skip
    // isTableBooking to avoid double-counting).
    for (const c of covers) {
      if (!c.isTableBooking) {
        for (const rd of c.tabRounds || []) for (const it of rd.items || []) addItem(it);
      }
    }
    // LIVE = tables with a running order (≥1 item); OCCUPIED = assigned/seated
    // tiles (feeds available = capacity − occupied). Both deduped per floor.
    for (const f of FLOORS3) { floor[f].liveTables = liveOrdered[f].size; floor[f].occupiedTables = occupied[f].size; }
    const walletRedeemedCount = walletRefs.size;

    const topN = (m: Map<string, { qty: number; amt: number }>) =>
      Array.from(m.entries()).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.qty - a.qty).slice(0, 5);
    const topCaptain = Array.from(cap.entries()).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.amt - a.amt).slice(0, 5);

    return { floor, channel, aggSettle, topFood: topN(foodItems), topDrink: topN(drinkItems), topCaptain, walletRedeemed, walletRedeemedCount, aggInhouseDiscCount, aggInhouseDiscAmt, tender, details };
  }, [reservations, history, covers]);

  const sumFloors = (pick: (a: FloorAgg) => number) => FLOORS3.reduce((s, f) => s + pick(agg.floor[f]), 0);

  // ── CSV ─────────────────────────────────────────────────────────────
  const downloadCsv = () => {
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const L: string[] = [];
    L.push(`HOD Live Reports,${esc(night)}`);
    L.push("");
    const floorBlock = (title: string, cols: Array<{ label: string; pick: (a: FloorAgg) => number }>) => {
      L.push(title);
      L.push(["Floor", ...cols.map((c) => c.label)].join(","));
      for (const f of FLOORS3) L.push([f, ...cols.map((c) => Math.round(c.pick(agg.floor[f])))].map(esc).join(","));
      L.push(["TOTAL", ...cols.map((c) => Math.round(sumFloors(c.pick)))].map(esc).join(","));
      L.push("");
    };
    floorBlock("LIVE TABLES", [{ label: "Live", pick: (a) => a.liveTables }]);
    // LIVE TABLES — capacity + live per floor (Available column removed per Khushi).
    L.push("LIVE TABLES");
    L.push(["Floor", "Capacity", "Live"].join(","));
    for (const f of FLOORS3) { const a = agg.floor[f]; L.push([f, TOTAL_TABLES[f], a.liveTables].map(esc).join(",")); }
    L.push(["TOTAL", FLOORS3.reduce((s, f) => s + TOTAL_TABLES[f], 0), sumFloors((a) => a.liveTables)].map(esc).join(","));
    L.push("");
    floorBlock("BILLED AMOUNT (collected)", [{ label: "Billed Rs", pick: (a) => a.billed }]);
    floorBlock("UNBILLED AMOUNT (open on live tables)", [{ label: "Unbilled Rs", pick: (a) => a.unfilled }]);
    floorBlock("DISCOUNT", [{ label: "Aggregator Rs", pick: (a) => a.aggDisc }, { label: "In-house Rs", pick: (a) => a.inhDisc }, { label: "Total Rs", pick: (a) => a.aggDisc + a.inhDisc }]);
    floorBlock("SERVICE CHARGE & TAX", [{ label: "Service Charge Rs", pick: (a) => a.sc }, { label: "Tax (GST) Rs", pick: (a) => a.tax }, { label: "Total Rs", pick: (a) => a.sc + a.tax }]);
    floorBlock("FOOD SALES", [{ label: "Food Rs", pick: (a) => a.food }]);
    floorBlock("DRINK SALES", [{ label: "Drink Rs", pick: (a) => a.drink }]);
    floorBlock("NET SALES (excl SC + Tax + Disc)", [{ label: "Net Rs", pick: (a) => a.net }]);
    floorBlock("GROSS SALES", [{ label: "Gross Rs", pick: (a) => a.gross }]);

    L.push("SALES BY CHANNEL");
    L.push(["Channel", "Tables", "Amount Rs"].join(","));
    for (const ch of CHANNELS) L.push([ch, agg.channel[ch].count, Math.round(agg.channel[ch].amt)].map(esc).join(","));
    L.push("");
    // 🆕 2026-06-26 (Khushi) — aggregator GROSS (billed) vs NET (venue collects).
    {
      const aggChannels: Channel[] = ["Swiggy", "Zomato", "EazyDiner", "Others"];
      let tg = 0, tn = 0, tc = 0;
      L.push("AGGREGATOR BILLED vs RECEIVED");
      L.push(["Platform", "Bills", "Billed (Gross) Rs", "Received (Net) Rs", "Platform Discount Rs"].join(","));
      for (const ch of aggChannels) {
        const s = agg.aggSettle[ch];
        if (s.count === 0) continue;
        tg += s.gross; tn += s.net; tc += s.count;
        L.push([ch, s.count, Math.round(s.gross), Math.round(s.net), Math.round(s.gross - s.net)].map(esc).join(","));
      }
      L.push(["TOTAL", tc, Math.round(tg), Math.round(tn), Math.round(tg - tn)].map(esc).join(","));
      L.push("");
    }
    L.push("COVER WALLET REDEEMED (CAPTAIN MODE — excludes bar)");
    L.push(["Covers", "Amount Rs"].join(","));
    L.push([agg.walletRedeemedCount, Math.round(agg.walletRedeemed)].map(esc).join(","));
    L.push("");
    L.push("PAYMENT METHODS COLLECTED (settled table bills)");
    L.push(["Method", "Amount Rs"].join(","));
    // 🆕 2026-06-30 (Khushi) — TOP UPS row removed; folded into Others (TOTAL unchanged).
    for (const b of TENDER_BUCKETS) if (b !== "online") L.push([TENDER_LABELS[b], Math.round(b === "other" ? agg.tender.other + agg.tender.online : agg.tender[b])].map(esc).join(","));
    L.push(["TOTAL", Math.round(tenderMixTotal(agg.tender))].map(esc).join(","));
    L.push("");
    const topBlock = (title: string, rows: Array<{ name: string; qty?: number; amt: number; tables?: number }>, qtyLabel: string) => {
      L.push(title);
      L.push(["#", "Name", qtyLabel, "Amount Rs"].join(","));
      rows.forEach((r, i) => L.push([i + 1, r.name, r.qty ?? r.tables ?? 0, Math.round(r.amt)].map(esc).join(",")));
      L.push("");
    };
    topBlock("TOP 5 FOOD SOLD", agg.topFood, "Qty");
    topBlock("TOP 5 DRINKS SOLD", agg.topDrink, "Qty");
    topBlock("TOP 5 CAPTAIN SALE", agg.topCaptain, "Tables");

    const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `HOD_LiveReports_${night}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // ── RENDER ──────────────────────────────────────────────────────────
  const C = { ink: "#000", grey: "#6B6B6B", bg: "#F4F4F0", card: "#fff", accent: "#23A094" };
  const NUM_FONT = "'Space Grotesk', sans-serif";

  // 🆕 2026-06-26 (Khushi) — column headings bigger + darker (10.5→13, grey→ink)
  // so the report headers read clearly alongside the bumped TOTAL rows.
  const Th = ({ children, right }: { children: React.ReactNode; right?: boolean }) => (
    <th style={{ padding: "9px 11px", fontSize: 13, fontWeight: 900, color: C.ink, letterSpacing: 0.6, textTransform: "uppercase", textAlign: right ? "right" : "left", whiteSpace: "nowrap" }}>{children}</th>
  );
  // 🆕 2026-06-26 (Khushi) — TOTAL rows must POP: pass `total` to bump the font
  // (13→17), force weight 900 and a thicker top rule; the TOTAL <tr> itself is
  // tinted Gumroad pink (#FF90E8, black text passes AA) so the bottom-line is
  // impossible to miss against the white floor rows.
  const Cell = ({ children, bold, num, right, total }: { children: React.ReactNode; bold?: boolean; num?: boolean; right?: boolean; total?: boolean }) => (
    <td style={{ padding: total ? "11px" : "8px 11px", fontSize: total ? 17 : 13, fontWeight: bold || total ? 900 : 700, color: C.ink, fontFamily: num ? NUM_FONT : undefined, whiteSpace: "nowrap", textAlign: right ? "right" : "left", borderTop: `${total ? 2 : 1}px solid ${C.ink}` }}>{children}</td>
  );
  const TOTAL_BG = "#FF90E8";
  const Box = ({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) => (
    <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 16, marginBottom: 16, overflowX: "auto" }}>
      <div style={{ fontSize: 15, fontWeight: 900, color: C.ink, letterSpacing: 0.4 }}>{title}</div>
      {hint ? <div style={{ fontSize: 11, color: C.grey, fontWeight: 700, marginBottom: 12 }}>{hint}</div> : null}
      {children}
    </div>
  );

  // A per-floor money/count table (Ground / First / Rooftop + TOTAL).
  type Col = { label: string; pick: (a: FloorAgg) => number; money?: boolean };
  const FloorTable = ({ cols }: { cols: Col[] }) => (
    <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 320 }}>
      <thead><tr style={{ background: C.bg }}>
        <Th>Floor</Th>{cols.map((c) => <Th key={c.label} right>{c.label}</Th>)}
      </tr></thead>
      <tbody>
        {FLOORS3.map((f) => (
          <tr key={f}>
            <Cell bold>{f}</Cell>
            {cols.map((c) => <Cell key={c.label} num right>{c.money ? fmtRs(c.pick(agg.floor[f])) : fmtN(c.pick(agg.floor[f]))}</Cell>)}
          </tr>
        ))}
        <tr style={{ background: TOTAL_BG }}>
          <Cell total>TOTAL</Cell>
          {cols.map((c) => <Cell key={c.label} num total right>{c.money ? fmtRs(sumFloors(c.pick)) : fmtN(sumFloors(c.pick))}</Cell>)}
        </tr>
      </tbody>
    </table>
  );

  const AvailTable = () => (
    <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 320 }}>
      <thead><tr style={{ background: C.bg }}>
        <Th>Floor</Th><Th right>Capacity</Th><Th right>Live</Th>
      </tr></thead>
      <tbody>
        {FLOORS3.map((f) => {
          const a = agg.floor[f];
          return (
            <tr key={f}>
              <Cell bold>{f}</Cell>
              <Cell num right>{fmtN(TOTAL_TABLES[f])}</Cell>
              <Cell num right>{fmtN(a.liveTables)}</Cell>
            </tr>
          );
        })}
        <tr style={{ background: TOTAL_BG }}>
          <Cell total>TOTAL</Cell>
          <Cell num total right>{fmtN(FLOORS3.reduce((s, f) => s + TOTAL_TABLES[f], 0))}</Cell>
          <Cell num total right>{fmtN(sumFloors((a) => a.liveTables))}</Cell>
        </tr>
      </tbody>
    </table>
  );

  // 🆕 2026-06-26 (Khushi) — clamp the NIGHT picker to ±3 days around the
  // current operational night and grey out everything else (same idea as Bar
  // Mode's max-only clamp). Native min/max disables out-of-range days.
  const _shiftNight = (base: string, delta: number) => {
    const [y, m, d] = base.split("-").map(Number);
    if (!y || !m || !d) return base;
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + delta);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
  };
  const _nightBase = getOperationalNightStr();
  // 2026-07-23 (owner) — allow FULL history back to opening night (2026-07-01)
  // so any past night's report can be viewed/exported; future stays +3 days.
  const nightMin = "2026-07-01";
  const nightMax = _shiftNight(_nightBase, 3);

  return (
    <div style={{ fontFamily: "'Space Grotesk', sans-serif" }}>
      {/* HEADER */}
      <div style={{ fontSize: 22, fontWeight: 900, color: C.ink, letterSpacing: 0.4, marginBottom: 6 }}>📊 LIVE REPORTS</div>
      <div style={{ fontSize: 12, color: C.grey, fontWeight: 700, marginBottom: 14 }}>
        One operational night · table activity broken down by floor (Ground · First · Rooftop). Smoking-zone tables are counted under First.
      </div>

      {/* CONTROLS */}
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 16 }}>
        <label style={{ fontSize: 12, fontWeight: 800, color: C.ink, letterSpacing: 0.5 }}>NIGHT</label>
        <input type="date" value={night} min={nightMin} max={nightMax}
          onChange={(e) => {
            const v = e.target.value || getOperationalNightStr();
            // Clamp typed values too — native min/max only greys the picker.
            setNight(v < nightMin ? nightMin : v > nightMax ? nightMax : v);
          }}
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
          {/* two-column responsive grid of floor boxes */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 0, columnGap: 16 }}>
            {/* 🆕 2026-06-08 — Khushi merge: LIVE TABLES = capacity + live + available
                in ONE box (4 cols: Floor · Capacity · Live · Available). */}
            <Box title="🪑 LIVE TABLES" hint="">
              <AvailTable />
            </Box>
            {/* 🆕 merge: BILLED + UNBILLED in ONE box (3 cols: Floor · Billed · Unbilled). */}
            <Box title="💰 BILLED & UNBILLED" hint="">
              <FloorTable cols={[
                { label: "Billed", pick: (a) => a.billed, money: true },
                { label: "Unbilled", pick: (a) => a.unfilled, money: true },
              ]} />
            </Box>
            <Box title="🏷 DISCOUNT (aggregators + in-house)" hint="">
              <FloorTable cols={[
                { label: "Aggregator", pick: (a) => a.aggDisc, money: true },
                { label: "In-house", pick: (a) => a.inhDisc, money: true },
                { label: "Total", pick: (a) => a.aggDisc + a.inhDisc, money: true },
              ]} />
              {/* 🆕 2026-06-12 v3.267 (Khushi) — warn when an in-house discount was
                  applied to an AGGREGATOR booking. Aggregator bills normally print
                  full price, so this means money collected is below the printed bill. */}
              {agg.aggInhouseDiscCount > 0 && (
                <div style={{ marginTop: 8, fontSize: 12, fontWeight: 800, padding: "8px 10px", borderRadius: 8, background: "#FEF3C7", border: "1.5px solid #B45309", color: "#92400E", lineHeight: 1.4 }}>
                  ⚠ {agg.aggInhouseDiscCount} aggregator booking{agg.aggInhouseDiscCount > 1 ? "s" : ""} had an IN-HOUSE discount (₹{Math.round(agg.aggInhouseDiscAmt)} total). Aggregator bills normally charge full price — check this was intended.
                </div>
              )}
            </Box>
            <Box title="🧾 SERVICE CHARGE & TAX" hint="">
              <FloorTable cols={[
                { label: "Service Charge", pick: (a) => a.sc, money: true },
                { label: "Tax (GST)", pick: (a) => a.tax, money: true },
                { label: "Total", pick: (a) => a.sc + a.tax, money: true },
              ]} />
            </Box>
            {/* 🆕 merge: FOOD + DRINK in ONE box (3 cols: Floor · Food · Drinks). */}
            <Box title="🍽 FOOD & DRINK SALES" hint="Item subtotal of food and drink lines (before SC / tax / discount).">
              <FloorTable cols={[
                { label: "Food", pick: (a) => a.food, money: true },
                { label: "Drinks", pick: (a) => a.drink, money: true },
              ]} />
            </Box>
            {/* 🆕 merge: NET + GROSS in ONE box (3 cols: Floor · Net · Gross). */}
            <Box title="📈 NET & GROSS SALES" hint="Net = item subtotal − discount (excludes service charge & tax). Gross = item subtotal + service charge + tax.">
              <FloorTable cols={[
                { label: "Net", pick: (a) => a.net, money: true },
                { label: "Gross", pick: (a) => a.gross, money: true },
              ]} />
            </Box>
          </div>

          {/* 🔍 2026-06-27 (Khushi) — TABLE-BY-TABLE BREAKDOWN. Traces every floor
              total to the exact booking behind it. RELEASED = settled then closed
              (off the floor map but its money stays in BILLED); OFF-MAP = table not
              on the floor plan, so it's counted under "First". Reads already-loaded
              data → ZERO extra Firestore reads. Default collapsed. */}
          <Box title="🔍 TABLE-BY-TABLE BREAKDOWN" hint="Every booking behind the floor totals above — trace a mystery number to its exact table. RELEASED = already settled & closed (stays in BILLED). OFF-MAP = table not on the floor plan, so it lands under First.">
            <button onClick={() => setShowDetail((s) => !s)}
              style={{ padding: "9px 16px", borderRadius: 8, background: showDetail ? C.ink : C.card, color: showDetail ? "#fff" : C.ink, border: `2px solid ${C.ink}`, fontSize: 12, fontWeight: 900, letterSpacing: 0.6, cursor: "pointer", marginBottom: showDetail ? 12 : 0 }}>
              {showDetail ? "▲ HIDE" : "▼ SHOW"} {fmtN(agg.details.length)} BOOKING{agg.details.length === 1 ? "" : "S"}
            </button>
            {showDetail && (() => {
              const rows = [...agg.details].sort((a, b) => (b.billed - a.billed) || (b.unbilled - a.unbilled));
              if (rows.length === 0) return <div style={{ fontSize: 13, fontWeight: 700, color: C.grey }}>No bookings this night.</div>;
              // Reconciliation totals across ALL rows (not just the shown slice) so
              // the breakdown sum always matches the floor BILLED/UNBILLED boxes.
              const totBilled = rows.reduce((s, d) => s + d.billed, 0);
              const totUnbilled = rows.reduce((s, d) => s + d.unbilled, 0);
              const CAP = 200;
              const shown = rows.slice(0, CAP);
              return (
                <>
                  <div style={{ fontSize: 12, fontWeight: 800, color: C.ink, marginBottom: 10 }}>
                    Total across all {fmtN(rows.length)} booking{rows.length === 1 ? "" : "s"}: BILLED {fmtRs(totBilled)} · UNBILLED {fmtRs(totUnbilled)} <span style={{ color: C.grey, fontWeight: 700 }}>(matches the floor totals above)</span>
                  </div>
                  <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 560 }}>
                    <thead><tr style={{ background: C.bg }}><Th>Table</Th><Th>Floor</Th><Th>State</Th><Th right>Billed</Th><Th right>Unbilled</Th><Th right>Items</Th><Th>Source</Th></tr></thead>
                    <tbody>
                      {shown.map((d, i) => {
                        const state = d.src === "released" ? "RELEASED" : d.paid ? "PAID" : "LIVE";
                        const stateColor = d.src === "released" ? "#B45309" : d.paid ? C.accent : C.ink;
                        return (
                          <tr key={i}>
                            <Cell bold>{d.table}{d.offMap ? <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 900, color: "#fff", background: "#B91C1C", padding: "1px 5px", borderRadius: 5 }}>OFF-MAP</span> : null}</Cell>
                            <Cell>{d.floor}</Cell>
                            <Cell><span style={{ color: stateColor, fontWeight: 900 }}>{state}</span></Cell>
                            <Cell num right>{d.billed > 0 ? fmtRs(d.billed) : "—"}</Cell>
                            <Cell num right>{d.unbilled > 0 ? fmtRs(d.unbilled) : "—"}</Cell>
                            <Cell num right>{fmtN(d.items)}</Cell>
                            <Cell>{d.channel}{d.name ? ` · ${d.name}` : ""}</Cell>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {rows.length > CAP && (
                    <div style={{ fontSize: 12, fontWeight: 800, color: C.grey, marginTop: 10 }}>
                      Showing the {fmtN(CAP)} biggest of {fmtN(rows.length)} bookings (sorted by billed ₹). The Total line above still counts every booking.
                    </div>
                  )}
                </>
              );
            })()}
          </Box>

          {/* SALES BY CHANNEL */}
          <Box title="🛵 SALES BY CHANNEL" hint="Total table sales split by Swiggy · Zomato · in-house · EazyDiner · others.">
            <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 360 }}>
              <thead><tr style={{ background: C.bg }}><Th>Channel</Th><Th right>Tables</Th><Th right>Amount</Th></tr></thead>
              <tbody>
                {CHANNELS.map((ch) => (
                  <tr key={ch}>
                    <Cell bold>{ch}</Cell>
                    <Cell num right>{fmtN(agg.channel[ch].count)}</Cell>
                    <Cell num right>{fmtRs(agg.channel[ch].amt)}</Cell>
                  </tr>
                ))}
                <tr style={{ background: TOTAL_BG }}>
                  <Cell total>TOTAL</Cell>
                  <Cell num total right>{fmtN(CHANNELS.reduce((s, ch) => s + agg.channel[ch].count, 0))}</Cell>
                  <Cell num total right>{fmtRs(CHANNELS.reduce((s, ch) => s + agg.channel[ch].amt, 0))}</Cell>
                </tr>
              </tbody>
            </table>
          </Box>

          {/* 🆕 2026-06-26 (Khushi) — AGGREGATOR BILLED vs RECEIVED */}
          {(() => {
            const aggChannels: Channel[] = ["Swiggy", "Zomato", "EazyDiner", "Others"];
            const rows = aggChannels.filter((ch) => agg.aggSettle[ch].count > 0);
            const tg = rows.reduce((s, ch) => s + agg.aggSettle[ch].gross, 0);
            const tn = rows.reduce((s, ch) => s + agg.aggSettle[ch].net, 0);
            const tc = rows.reduce((s, ch) => s + agg.aggSettle[ch].count, 0);
            return (
              <Box title="💼 AGGREGATOR BILLED vs RECEIVED" hint="Per platform: BILLED = full invoice printed to the guest (gross). RECEIVED = what the venue actually collects after the platform discount (net). DISCOUNT = billed − received. Only settled (paid) aggregator bills.">
                {rows.length === 0 ? (
                  <div style={{ fontSize: 14, fontWeight: 700, color: C.grey }}>No settled aggregator bills tonight.</div>
                ) : (
                  <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 420 }}>
                    <thead><tr style={{ background: C.bg }}><Th>Platform</Th><Th right>Bills</Th><Th right>Billed</Th><Th right>Received</Th><Th right>Discount</Th></tr></thead>
                    <tbody>
                      {rows.map((ch) => {
                        const s = agg.aggSettle[ch];
                        return (
                          <tr key={ch}>
                            <Cell bold>{ch}</Cell>
                            <Cell num right>{fmtN(s.count)}</Cell>
                            <Cell num right>{fmtRs(s.gross)}</Cell>
                            <Cell num right>{fmtRs(s.net)}</Cell>
                            <Cell num right>{fmtRs(s.gross - s.net)}</Cell>
                          </tr>
                        );
                      })}
                      <tr style={{ background: TOTAL_BG }}>
                        <Cell total>TOTAL</Cell>
                        <Cell num total right>{fmtN(tc)}</Cell>
                        <Cell num total right>{fmtRs(tg)}</Cell>
                        <Cell num total right>{fmtRs(tn)}</Cell>
                        <Cell num total right>{fmtRs(tg - tn)}</Cell>
                      </tr>
                    </tbody>
                  </table>
                )}
              </Box>
            );
          })()}

          {/* COVER WALLET REDEEMED */}
          <Box title="👛 AMOUNT REDEEMED FROM COVER WALLET" hint="Cover wallet ₹ the captain redeemed against tables this night, INCLUDING tables already released. Bar-mode redemptions are NOT counted here.">
            <div style={{ display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap" }}>
              <div style={{ fontSize: 34, fontWeight: 900, color: C.accent, fontFamily: NUM_FONT }}>{fmtRs(agg.walletRedeemed)}</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: C.grey }}>across {fmtN(agg.walletRedeemedCount)} cover wallet{agg.walletRedeemedCount === 1 ? "" : "s"}</div>
            </div>
          </Box>

          {/* PAYMENT METHODS COLLECTED */}
          <Box title="💳 PAYMENT METHODS COLLECTED" hint="How tonight's settled table bills were actually paid. Split = a bill paid via 2+ methods. Others = online / aggregator / complimentary. Total reconciles to BILLED.">
            <table style={{ borderCollapse: "collapse", width: "100%", maxWidth: 380 }}>
              <thead>
                <tr><Th>Method</Th><Th right>Amount</Th></tr>
              </thead>
              <tbody>
                {/* 🆕 2026-06-30 (Khushi) — TOP UPS (online wallet top-ups) row
                    removed from this table-bills view; its amount is folded into
                    "Others" so the TOTAL still reconciles to BILLED. */}
                {TENDER_BUCKETS.filter((b) => b !== "online").map((b) => (
                  <tr key={b}><Cell bold>{TENDER_LABELS[b]}</Cell><Cell num right>{fmtRs(b === "other" ? agg.tender.other + agg.tender.online : agg.tender[b])}</Cell></tr>
                ))}
                <tr style={{ background: TOTAL_BG }}>
                  <Cell total>TOTAL</Cell><Cell num total right>{fmtRs(tenderMixTotal(agg.tender))}</Cell>
                </tr>
              </tbody>
            </table>
          </Box>

          {/* TOP 5 grid */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 0, columnGap: 16 }}>
            <Box title="🥇 TOP 5 FOOD SOLD" hint="By quantity sold (tables + bar).">
              <TopTable rows={agg.topFood} qtyLabel="Qty" C={C} numFont={NUM_FONT} />
            </Box>
            <Box title="🥇 TOP 5 DRINKS SOLD" hint="By quantity sold (tables + bar).">
              <TopTable rows={agg.topDrink} qtyLabel="Qty" C={C} numFont={NUM_FONT} />
            </Box>
            <Box title="🥇 TOP 5 CAPTAIN SALE" hint="Captains ranked by total ₹ billed on their tables.">
              <TopTable rows={agg.topCaptain.map((r) => ({ name: r.name, qty: r.tables, amt: r.amt }))} qtyLabel="Tables" C={C} numFont={NUM_FONT} />
            </Box>
          </div>
        </>
      )}
    </div>
  );
}

// Shared top-5 table (rank · name · qty/tables · amount).
function TopTable({ rows, qtyLabel, C, numFont }: {
  rows: Array<{ name: string; qty?: number; amt: number }>;
  qtyLabel: string; C: { ink: string; grey: string; bg: string }; numFont: string;
}) {
  const Th = ({ children, right }: { children: React.ReactNode; right?: boolean }) => (
    <th style={{ padding: "9px 11px", fontSize: 13, fontWeight: 900, color: C.ink, letterSpacing: 0.6, textTransform: "uppercase", textAlign: right ? "right" : "left", whiteSpace: "nowrap" }}>{children}</th>
  );
  const Cell = ({ children, bold, num, right }: { children: React.ReactNode; bold?: boolean; num?: boolean; right?: boolean }) => (
    <td style={{ padding: "8px 11px", fontSize: 13, fontWeight: bold ? 900 : 700, color: C.ink, fontFamily: num ? numFont : undefined, whiteSpace: "nowrap", textAlign: right ? "right" : "left", borderTop: `1px solid ${C.ink}` }}>{children}</td>
  );
  if (!rows.length) return <div style={{ padding: "14px 4px", fontSize: 13, fontWeight: 700, color: C.grey, textAlign: "center" }}>No sales recorded for this night.</div>;
  return (
    <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 320 }}>
      <thead><tr style={{ background: C.bg }}><Th>#</Th><Th>Name</Th><Th right>{qtyLabel}</Th><Th right>Amount</Th></tr></thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.name}>
            <Cell bold num>{i + 1}</Cell>
            <Cell bold>{r.name}</Cell>
            <Cell num right>{(r.qty || 0).toLocaleString("en-IN")}</Cell>
            <Cell num right>{"₹" + Math.round(r.amt || 0).toLocaleString("en-IN")}</Cell>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
