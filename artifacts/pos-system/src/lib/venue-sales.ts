import { hasVenueProof, REPORT_PROOF, requireServerRows } from "./report-integrity";
// ─────────────────────────────────────────────────────────────────────────
//  VENUE SALES  —  Boss Mode "💰 Sales" tab data layer
// ─────────────────────────────────────────────────────────────────────────
//  ONE place to know the WHOLE-VENUE sales for a date RANGE (day / week /
//  month / previous months), combining every revenue stream:
//    • TABLES  — tableReservations (live) ∪ tableHistory (released)
//    • BAR     — covers (!isTableBooking, tableId !== "NC")
//    • NC      — billDue ledger (₹1000 comp; the chargeable overage bills like
//                a normal bar bill and folds into the bar NET/GROSS/SC/TAX)
//
//  This module RE-USES the exact money math of the two per-night sources of
//  truth so a single-day range reconciles with them to the rupee:
//    • LiveReports.tsx  (tables)  →  computeHodBreakdown + persisted settle fields
//    • BarMode  BarReportsModal   →  walletBillPrintLog latest-non-dup + computeNcBill
//
//  EVERYTHING fails open (fetch error → [], never throws) so Boss Mode never
//  white-screens. Reads are ONE-SHOT range getDocs (NO live listeners) and are
//  only fired when the owner taps LOAD — idle Boss Mode pays zero read cost.
//
//  ⚠️ DOUBLE-COUNT DISCIPLINE (the whole point of "100% accurate"):
//    • Tables and Bar are DISJOINT collections → their NET/GROSS simply add.
//    • Cover redemption is NOT added to NET/GROSS (it's how a bill was paid,
//      not extra sales). It only feeds the wallet-economics tiles.
//    • The payment-method pie shows REAL TENDER COLLECTED (cash / card / upi /
//      other) — the money that physically entered the drawer. For bar/cover
//      wallets that means the LOADING tender (door activation + recharges, by
//      method), NOT the wallet redemption (redemption just spends pre-paid
//      money; counting it would double-count the cash that loaded it). Direct
//      table settlement + NC settlement add their own cash/card/upi. So pie
//      cash+card+upi+other == Cover-Charges-at-Door + Recharges + table-direct
//      + NC-collected. Wallet/aggregator/comp are tracked on `pay` but are NOT
//      shown in the 4-tender pie (they are not drawer tender).
// ─────────────────────────────────────────────────────────────────────────
import { collection, doc, getDocs, getDocsFromServer, query, serverTimestamp, setDoc, where } from "firebase/firestore";
import { db } from "./firebase";
import {
  computeHodBreakdown,
  computeCumulativeBreakdownFromRounds,
  type HodBooking,
  type HodCover,
  type HodTableReservation,
  type HodTransaction,
} from "./firestore-hod";
import { computeNcBill, computeChargeBill, type BillDueDoc } from "./bill-due";

// ── raw range data ────────────────────────────────────────────────────────
export interface VenueRaw {
  reservations: HodTableReservation[];
  history: HodTableReservation[];
  covers: HodCover[];
  nc: BillDueDoc[];
  bookings: HodBooking[]; // door entry-pass / ticket bookings (entry-only collection)
  /** 🆕 2026-12-08 — READ-ONLY restored wallet history (`coverArchive`): the
   *  Apr–5 Nov 2026 wallets the old 14-day cleanup moved to Google Sheets, plus
   *  the 7 clash-repair wallets. Feeds ONLY the wallet-economics tiles (door
   *  collected / redeemed / unused / guests) — never tickets, bar sales or GST. */
  archivedCovers?: HodCover[];
}

/** One-shot range fetch on the operational-night field (`date` for most
 *  collections, `operationalNight` for billDue). Single-field range → NO
 *  composite index needed. Each collection fails open to []. */
export async function fetchVenueRange(
  startNight: string,
  endNight: string,
  strict = false,
): Promise<VenueRaw> {
  const rangeDocs = async <T,>(col: string, field: string): Promise<T[]> => {
    try {
      const q = query(
        collection(db, col),
        where(field, ">=", startNight),
        where(field, "<=", endNight),
      );
      const snap = await (strict ? getDocsFromServer(q).then(requireServerRows) : getDocs(q));
      return snap.docs.map((d) => ({ id: d.id, _docId: d.id, ...(d.data() as object) })) as T[];
    } catch (error) {
      if (strict) throw error;
      return []; // 🛟 fail-open
    }
  };
  // RANGE-BOUNDED NC BILL DUE fetch: a persistent cross-day tab created BEFORE
  // the range can still carry a round/payment INSIDE it (operationalNight = the
  // creation night, so the `operationalNight` range query above misses it). We
  // catch those via array-contains-any on the per-night `roundNights` /
  // `paymentNights` stamps — bounded to the SELECTED range (NOT all history),
  // chunked to Firestore's 30-value array-contains-any limit, single-field (no
  // composite index), each query fail-open. Deduped by id.
  const rangeBillDue = async (): Promise<BillDueDoc[]> => {
    try {
      const nights = listNights(startNight, endNight);
      if (nights.length === 0) return [];
      const chunks: string[][] = [];
      for (let i = 0; i < nights.length; i += 30) chunks.push(nights.slice(i, i + 30));
      const byId = new Map<string, BillDueDoc>();
      const jobs: Promise<void>[] = [];
      for (const ch of chunks) {
        for (const field of ["roundNights", "paymentNights"] as const) {
          jobs.push((async () => {
            try {
              const q = query(collection(db, "billDue"), where(field, "array-contains-any", ch));
              const snap = await (strict ? getDocsFromServer(q).then(requireServerRows) : getDocs(q));
              snap.docs.forEach((d) =>
                byId.set(d.id, { id: d.id, ...(d.data() as object) } as unknown as BillDueDoc));
            } catch (error) { if (strict) throw error; /* legacy fail-open */ }
          })());
        }
      }
      await Promise.all(jobs);
      return Array.from(byId.values());
    } catch (error) {
      if (strict) throw error;
      return []; // 🛟 fail-open
    }
  };
  const [reservations, history, covers, ncRange, ncBillDue, bookings] = await Promise.all([
    rangeDocs<HodTableReservation>("tableReservations", "date"),
    rangeDocs<HodTableReservation>("tableHistory", "date"),
    rangeDocs<HodCover>("covers", "date"),
    rangeDocs<BillDueDoc>("billDue", "operationalNight"),
    rangeBillDue(),
    rangeDocs<HodBooking>("bookings", "date"),
  ]);
  const archivedCovers = await rangeDocs<HodCover>("coverArchive", "date");
  // Merge range docs (legacy/comp/owner + billdue created in range) with the
  // full billdue set, deduped by id, so cross-day tabs are never missed.
  const ncMap = new Map<string, BillDueDoc>();
  for (const d of ncRange) ncMap.set(String((d as { id?: string }).id || ""), d);
  for (const d of ncBillDue) ncMap.set(String((d as { id?: string }).id || ""), d);
  const nc = Array.from(ncMap.values());
  return { reservations, history, covers, nc, bookings, archivedCovers };
}

// ── aggregated shape ──────────────────────────────────────────────────────
export interface PaymentMix {
  wallet: number;     // bills settled by pre-loaded cover wallet
  cash: number;
  card: number;
  upi: number;
  online: number;     // paid_online (website / razorpay direct)
  aggregator: number; // Zomato / Swiggy / EazyDiner net received
  comp: number;       // complimentary + NC comp + NC waived
  other: number;
}

// 🆕 2026-06-30 (Khushi) — per-platform aggregator settlement, so Boss Reports
// can split the single "Aggregator" tender line into Zomato / Swiggy / EazyDiner.
// gross = full bill printed to the guest; net = what the venue actually received
// after the platform discount. (discount = gross − net.)
// 🆕 2026-07-16 — `disc` = the platform discount for this bucket. New pre-tax
// rows (2026-07-15+) stamp gross === net with the discount in discountAmount,
// so gross−net alone reads 0; `disc` carries the stamped discount (and for
// legacy post-tax rows, the gross−net platform cut) so the per-platform table
// can show the real discount. `gross` = pre-discount printed value.
export interface AggPlatformAmt { gross: number; net: number; disc: number; }

// 🆕 2026-07-02 (Khushi) — GROSS SALES TALLY: where every rupee of grossSales
// went, by settlement mode. Accumulated in the SAME processRes loop that builds
// tableGross (never a parallel recompute) so the identity holds to the rupee:
//   Σtender + giveaway + comp + unsettled === tableGross
// and the bar side is derived on display as barGross − ncDue − ncBillDueBilled
// (= wallet redeemed at the bar). DISPLAY/REPORT only — no money write-path.
export interface GrossTally {
  tender: PaymentMix; // settled TABLE bills: fresh tender (cash/card/upi/online/other),
                      // wallet = prepaid slices redeemed on tables, aggregator = platform NET
  giveaway: number;   // discounts + platform cut + round-off on settled table bills (signed)
  comp: number;       // complimentary table bills, full gross (subtotal+SC+tax)
  unsettled: number;  // non-cancelled tables still OPEN (billed, not yet settled)
}
export interface AggByPlatform {
  zomato: AggPlatformAmt;
  swiggy: AggPlatformAmt;
  eazydiner: AggPlatformAmt;
  other: AggPlatformAmt;
}

export interface VenueSales {
  night: string;            // "" for a range total

  // ── sales (disjoint streams add up) ──
  netSales: number;         // tables + bar (+ NC chargeable folded into bar)
  grossSales: number;
  tableNet: number;
  tableGross: number;
  barNet: number;
  barGross: number;

  // 🆕 2026-07-03 (Khushi) — RUNNING (unsettled) slice of the table figures
  // above. netSales/tableNet ALREADY include these open tables (accrual view);
  // these fields just say HOW MUCH of that is still running so the dashboard
  // and the settled-only Account Summary reconcile on sight. Display-only.
  openNet: number;    // net (subtotal − disc) of non-cancelled tables still OPEN
  openGross: number;  // gross (subtotal+SC+tax) of the same open tables
  openOrders: number; // count of those open tables with a bill value
  // 🆕 2026-07-04 (Khushi) — RECONCILIATION bridge: the two accrual-only slices
  // that live in Net but are EXCLUDED from settledNet (net/subtotal basis so the
  // Sales-tab Reconciliation panel adds up exactly to settledNet).
  compNet: number;      // net (subtotal − disc) of COMP tables (in tableNet, NOT in settledNet)
  compGross: number;    // gross (subtotal+SC+tax) of COMP tables — SAME basis tableGross used, so it cancels exactly
  ncBillDueNet: number; // net (subtotal) of NC bill-due rounds punched this night (in barNet, NOT in settledNet)

  // 🆕 2026-07-03 (Khushi) — SETTLED-BILLS slice: the same figures the
  // downloadable Sales Report / Account Summary shows (buildSalesTickets:
  // fully-settled bills only, comp + NC excluded). Display-only, so the
  // dashboard can show "report view" numbers next to the accrual tiles.
  settledOrders: number;   // settled bill count (report Order Count)
  settledGuests: number;   // guests on those same settled report tickets
  settledBase: number;     // Σ basePrice   (report "Gross"/Base Price, pre-discount)
  settledDiscount: number; // Σ discount    (in-house pre-tax + aggregator post-tax)
  settledNet: number;      // Σ netSales    (base − discount)
  settledTotal: number;    // Σ total       (money collected incl SC+GST)
  // 🛟 2026-07-22 — settled-basis SC/Tax/Food/Drink from the SAME ticket rows,
  // so the SalesTab settle-records fallback (nights whose bill prints are gone)
  // never mixes accrual figures into a settled-basis night. Display-only.
  settledSC: number;       // Σ serviceCharge on settled tickets
  settledTax: number;      // Σ tax on settled tickets
  settledFood: number;     // Σ food item value on settled tickets (pre-discount)
  settledDrink: number;    // Σ drink item value on settled tickets (pre-discount)

  serviceCharge: number;
  tax: number;

  discount: number;
  inhouseDiscount: number;
  aggregatorDiscount: number;

  foodSales: number;
  drinkSales: number;

  // ── counts ──
  orders: number;
  guests: number;

  // ── door entry-pass collection (mirrors DoorMode "ENTRY COLLECTED") ──
  entryCollected: number;     // entry-only bookings paid + entry fees on cover walk-ins

  // ── wallet economics (all covers) ──
  coverChargesAtDoor: number; // initial entry load = coverActivated − topUpTotal
  recharges: number;          // subsequent top-ups = topUpTotal
  redeemed: number;           // coverActivated − coverBalance (PHYSICAL wallet flow)
  notRedeemed: number;        // leftover coverBalance (breakage, kept by house)
  // 🆕 2026-07-10 (Khushi) — WALLET SPEND TIMING RESIDUAL, same math as the CSV
  //  export's Section-D bridge: redeemed − prepaid(all tickets) − barRechargeTender.
  //  Positive = wallet spent tonight with no settled bill here yet (open tabs / NC /
  //  post-cutoff); negative = a table settled tonight from a cover opened another
  //  night (cross-night). Door Report tiles SUBTRACT this from `redeemed` so the
  //  Door numbers MIRROR the (verified-correct) Sales Report taxable-redeemed —
  //  the residual stays VISIBLE as a caption, never hidden. NOT lost money.
  walletOffBills: number;
  ncComp: number;             // ₹1000 comp lines given away on NC tabs (legacy + new COMP kind)
  ncDiscount: number;         // discounts given on settled NC tabs
  ncWaived: number;           // full NC bills written off (waived)
  ncDue: number;              // chargeable overage billed on legacy NC tabs (must be collected)
  ncOwner: number;            // 🆕 OWNER kind: item-price owed (non-waived); EXCLUDED from Net/Gross
  ncLadies: number;           // 🆕 2026-07-07 LADIES kind: free drinks give-away (item value); EXCLUDED from Net/Gross
  ncBillDueBilled: number;    // 🆕 BILLDUE kind: real-bill value accrued on rounds punched THIS night (incl SC+GST); INCLUDED in Net/Gross
  ncBillDueOutstanding: number; // 🆕 BILLDUE balance still unpaid — a LIVE snapshot, filled by the dashboard, NOT by night aggregation (always 0 here)

  // ── settlement-tender split (whole venue) ──
  pay: PaymentMix;

  // ── per-platform aggregator settlement (subset of pay.aggregator) ──
  aggByPlatform: AggByPlatform;

  // ── 🆕 gross-sales tally (buckets sum to grossSales, see GrossTally) ──
  grossTally: GrossTally;

  // ── 🆕 2026-07-02 (Khushi) — CAPTAIN COMP BILLS: whole table bills settled as
  //  COMPLIMENTARY (₹0) in Captain Mode live on the reservation doc (NOT on an
  //  NC billDue doc), so the Boss→Sales NC tab used to show only BAR-created
  //  comps. Capture a lite row per comp bill here so the NC tab lists them.
  //  Display/report-only; pay.comp already carried the value (unchanged).
  compBills: CompBillLite[];
}

/** 🆕 2026-07-02 — one captain-comped table bill (display row for the NC tab). */
export interface CompBillLite {
  night: string;
  tableId: string;
  name: string;       // guest / booking name on the table
  captain: string;    // who settled it
  value: number;      // comped bill value (complimentaryValue)
  reason: string;
  approvedBy: string;
}

const zeroPay = (): PaymentMix => ({
  wallet: 0, cash: 0, card: 0, upi: 0, online: 0, aggregator: 0, comp: 0, other: 0,
});
const zeroSales = (night: string): VenueSales => ({
  night,
  netSales: 0, grossSales: 0,
  tableNet: 0, tableGross: 0, barNet: 0, barGross: 0,
  openNet: 0, openGross: 0, openOrders: 0,
  compNet: 0, compGross: 0, ncBillDueNet: 0,
  settledOrders: 0, settledGuests: 0, settledBase: 0, settledDiscount: 0, settledNet: 0, settledTotal: 0,
  settledSC: 0, settledTax: 0, settledFood: 0, settledDrink: 0,
  serviceCharge: 0, tax: 0,
  discount: 0, inhouseDiscount: 0, aggregatorDiscount: 0,
  foodSales: 0, drinkSales: 0,
  orders: 0, guests: 0,
  entryCollected: 0,
  coverChargesAtDoor: 0, recharges: 0, redeemed: 0, notRedeemed: 0, walletOffBills: 0,
  ncComp: 0, ncDiscount: 0, ncWaived: 0, ncDue: 0,
  ncOwner: 0, ncLadies: 0, ncBillDueBilled: 0, ncBillDueOutstanding: 0,
  pay: zeroPay(),
  aggByPlatform: zeroAggByPlatform(),
  grossTally: zeroGrossTally(),
  compBills: [],
});

// 🆕 2026-07-02 — gross-sales tally accumulator (see GrossTally).
const zeroGrossTally = (): GrossTally => ({
  tender: zeroPay(), giveaway: 0, comp: 0, unsettled: 0,
});

// 🆕 2026-06-30 — per-platform aggregator settlement accumulator.
const zeroAggByPlatform = (): AggByPlatform => ({
  zomato: { gross: 0, net: 0, disc: 0 },
  swiggy: { gross: 0, net: 0, disc: 0 },
  eazydiner: { gross: 0, net: 0, disc: 0 },
  other: { gross: 0, net: 0, disc: 0 },
});

// Bucket a platform name into one of the 4 aggByPlatform keys. Mirrors isInhouse's
// substring matching so the split agrees with the headline aggregator tender total.
const aggPlatformKey = (name: string): keyof AggByPlatform => {
  const s = (name || "").toLowerCase();
  if (s.includes("zomato")) return "zomato";
  if (s.includes("swiggy")) return "swiggy";
  if (s.includes("eazydiner") || s.includes("eazy")) return "eazydiner";
  return "other";
};

// ── helpers ───────────────────────────────────────────────────────────────
const num = (v: unknown): number => (typeof v === "number" && isFinite(v) ? v : 0);

// Mirror LiveReports.channelOf: a booking is IN-HOUSE unless its aggregator/
// source names a platform or is an unknown non-empty source ("Others").
const isInhouse = (r: HodTableReservation): boolean => {
  const s = ((r.aggregator || r.source || "") + "").toLowerCase();
  if (/swiggy|zomato|eazydiner|eazydinner/.test(s)) return false;
  return s === "" || s === "inhouse" || s === "in-house" || s === "corporate" || s === "walkin" || s === "walk-in";
};

const SMOKE_RE = /\b(?:smokes?|hookahs?|hooka|tobacco|sheesha|shisha|cigars?|cigarettes?|paan|vapes?)\b/i;
const normName = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

// Bucket a tender string into a PaymentMix key.
const tenderKey = (method: string): keyof PaymentMix => {
  const m = (method || "").toLowerCase();
  if (m.includes("cash")) return "cash";
  if (m.includes("card")) return "card";
  if (m.includes("upi")) return "upi";
  if (m.includes("paid_online") || m.includes("online") || m.includes("razorpay")) return "online";
  return "other";
};

/** Aggregate ONE operational night from its already-sliced docs.
 *  `foodNames` (optional) is the live-menu food-name set so the bar food/drink
 *  split is exact; without it, only it.t/cat tags + the smoke regex classify
 *  (NET/GROSS/SC/TAX are classification-independent, so they stay exact). */
export function aggregateNight(
  night: string,
  res: HodTableReservation[],
  hist: HodTableReservation[],
  covers: HodCover[],
  ncRows: BillDueDoc[],
  bookings: HodBooking[],
  foodNames?: Set<string>,
  archivedCovers: HodCover[] = [],
): VenueSales {
  const out = zeroSales(night);

  // ── DOOR ENTRY-PASS COLLECTION (entry-only) ──────────────────────────────
  //  Mirrors the DoorMode dashboard "TOTAL ENTRY-ONLY → ENTRY COLLECTED" tile.
  //  Entry passes live in the `bookings` collection (entryType "entryonly"),
  //  NOT as covers/tables — so this is a DISTINCT revenue line from the wallet
  //  Cover-Charges-at-Door figure. Only money that ACTUALLY moved counts:
  //  online Razorpay (paymentId not "cash_") OR cash-at-door (cash_ + checkedIn).
  const bIsGuestlist = (b: HodBooking) => String((b as { entryType?: string }).entryType || "").startsWith("guestlist_");
  const bIsOnlyEntry = (b: HodBooking) => {
    const et = String((b as { entryType?: string }).entryType || "").toLowerCase();
    return et === "entryonly" || et === "only_entry" || et === "entry_only";
  };
  const bIsTable = (b: HodBooking) => !!b._isTable || !!String((b as { tableType?: string }).tableType || "").trim();
  const bPaid = (b: HodBooking) => {
    const pid = String(b.paymentId || "");
    const paidOnline = !!pid && !pid.startsWith("cash_");
    const cashCollected = pid.startsWith("cash_") && !!b.checkedIn;
    return paidOnline || cashCollected;
  };
  for (const b of bookings) {
    if (bIsGuestlist(b) || !bPaid(b)) continue;
    if (bIsOnlyEntry(b)) {
      // Use the stored entryFee field (non-redeemable portion only) when the booking
      // also carries a redeemable cover wallet (total = entryFee + coverAmount).
      // Fall back to total for legacy bookings that predate the entryFee field.
      const entryPortion = num((b as { entryFee?: number }).entryFee) || num(b.total);
      out.entryCollected += entryPortion;
    } else if (!bIsTable(b)) {
      out.entryCollected += Math.max(0, num((b as { entryFee?: number }).entryFee)); // cover walk-in's door entry fee
    }
  }

  // ── TABLES (live ∪ released, deduped) — mirrors LiveReports.processRes ──
  const seen = new Set<string>();
  const processRes = (r: HodTableReservation) => {
    const st = (r.status || "").toLowerCase();
    // 🆕 2026-07-16 — voidBill() stamps status:"voided" (never paymentStatus:
    // "paid"), so without this skip a voided bill fell into the "billed but
    // unsettled" branch and showed as a RUNNING table forever (owner saw
    // 5 tables/₹3,232 running at 3:49 AM with Captain OPEN = 0). A voided
    // bill is not a sale — treat exactly like cancelled.
    if (st === "cancelled" || st === "voided") return;
    // 🆕 2026-07-01 (Khushi) — a table SETTLED as a staff BILL DUE was moved to an
    // NC "billdue" running tab (kind="billdue"), which accrues its Net/Gross/SC/GST
    // on the round night (see ncBillDueRows below). Counting the table here too
    // would DOUBLE-count the same consumption, so exclude the moved table.
    if ((r as { movedToBillDue?: boolean }).movedToBillDue) return;
    // 🛡 2026-07-09 — OWNER-settled tables: the captain sends the item value to the
    // NC OWNERS billDue tab (kind:"owner", counted below in ncOwnerRows). The
    // reservation itself is also marked paid with paymentMode:"owner", so without
    // this guard processRes would count it a second time as "other" tender inside
    // Net/Gross. No SC or GST is charged on owner bills, so nothing is owed to
    // GST — skip entirely and let ncOwnerRows carry the value.
    const pm = String((r as { paymentMode?: string }).paymentMode || "").toLowerCase();
    if (pm === "owner" || pm.startsWith("owner") ||
        (r as { ownerTab?: boolean }).ownerTab) return;
    // NC COMP tables: the captain settles the table as nc_comp / ncComp:true.
    // The item value is ALREADY recorded on the NC billDue ledger (kind:"comp")
    // and counted below in ncCompRows → out.ncComp. Skip here to prevent the
    // same ₹ inflating tableNet / tableGross a second time. Ladies-free tables
    // from BarMode never create a tableReservation, so no guard needed there.
    if (pm === "nc_comp" || pm.includes("nc_comp") ||
        (r as { ncComp?: boolean }).ncComp === true) return;
    const dedupeKey = r.bookingRef
      ? `ref:${r.bookingRef}`
      : `cmp:${(r.tableId || "").toUpperCase()}|${r.bookedAt || ""}|${num(r.amountPaid)}|${r.arrivalTime || ""}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    const items = (r.tabRounds || []).flatMap((rd) => rd.items || []);
    const bd = computeHodBreakdown(items);
    const subtotal = bd.subtotal;
    const isPaid = (r.paymentStatus || "").toLowerCase() === "paid";

    let sc: number, tax: number, disc: number;
    if (isPaid) {
      sc = num((r as { serviceChargeAmount?: number }).serviceChargeAmount);
      tax = num(r.taxAmount);
      disc = num(r.discountAmount);
    } else {
      sc = bd.serviceCharge;
      tax = bd.gst;
      disc = num(r.discountAmount) > 0 ? num(r.discountAmount) : subtotal * (num(r.discountPercent) / 100);
    }
    const billFinal = Math.max(0, subtotal + sc + tax - disc);
    const realized = isPaid ? (num(r.amountPaid) || billFinal) : 0;
    const value = isPaid ? realized : billFinal;

    // guests: every non-cancelled deduped table (party size).
    out.guests += num(r.partySize);

    // sales
    out.tableNet += Math.max(0, subtotal - disc);
    out.tableGross += subtotal + sc + tax;
    out.serviceCharge += sc;
    out.tax += tax;
    out.foodSales += bd.foodSubtotal;
    out.drinkSales += bd.drinkSubtotal;
    if (value > 0) out.orders += 1;

    // discount split (mirrors LiveReports: in-house vs aggregator)
    if (isInhouse(r)) {
      out.inhouseDiscount += disc;
    } else {
      out.aggregatorDiscount += disc;
      // 2026-07-15 guard — new pre-tax rows carry the discount in `disc` and have
      // gross === net (adds 0 here). Only add the gross−net platform cut when NO
      // stamped disc exists (legacy post-tax rows), so a hybrid row can't double-count.
      if (isPaid && disc === 0) {
        const aggGross = num((r as { aggregatorGrossAmount?: number }).aggregatorGrossAmount) || (num(r.amountPaid) || billFinal);
        const aggNet = (r as { aggregatorNetAmount?: number }).aggregatorNetAmount ?? (r.amountPaid ?? aggGross);
        out.aggregatorDiscount += Math.max(0, aggGross - num(aggNet));
      }
    }

    // payment mix — settlement tender (only settled bills tender money)
    // 🆕 2026-07-02 — grossTally: in the SAME branches, bucket this table's FULL
    // gross (subtotal+sc+tax, exactly what tableGross just accrued) by settlement
    // mode so Σbuckets === tableGross to the rupee (giveaway soaks the remainder:
    // discounts, platform cut, round-off — signed, never clamped).
    const gt = out.grossTally;
    const grossHere = subtotal + sc + tax;
    const comp = (r as { complimentary?: boolean }).complimentary;
    if (comp) {
      const compVal = num((r as { complimentaryValue?: number }).complimentaryValue) || (subtotal + sc + tax - disc);
      // 🆕 2026-07-02 — lite row for the NC tab's "Captain Comp Bills" list.
      // All fields defaulted to ""/0 (never undefined) so the summary-cache
      // setDoc serializes cleanly.
      const rr = r as {
        captainName?: string; complimentaryReason?: string; complimentaryApprovedBy?: string;
        customerName?: string; createdBy?: string; ncComp?: boolean;
      };
      // 🆕 2026-07-07 (Khushi) — NC COMP settles also write a billDue
      // kind:"comp" ledger row, and the NC roll-up below ALREADY adds that
      // row's value to pay.comp (out.pay.comp += out.ncComp). Skip the
      // table-side pay.comp add for ncComp tables so the same ₹ is counted
      // EXACTLY ONCE in the give-away bucket. Gross-reconciliation slices
      // (compNet/compGross/grossTally) stay table-side — they cancel against
      // tableGross and are not part of pay.comp.
      if (!rr.ncComp) out.pay.comp += compVal;
      out.compNet += Math.max(0, subtotal - disc); // 🆕 reconciliation slice (net basis)
      out.compGross += grossHere;                  // 🆕 SAME gross basis tableGross uses → cancels exactly
      gt.comp += grossHere;
      // 🆕 2026-07-07 (Khushi) — NC COMP settles (captain, items ≤ ₹1000, no
      // SC/GST) are accounted on the NC ledger (billDue kind:"comp" → the
      // "NC Comp Given" tile/list). Skip the Captain-Comp-Bills row so the
      // same ₹ never shows twice. Money math above is untouched (excluded
      // from Net/Gross via the same complimentary path).
      if (!rr.ncComp) out.compBills.push({
        night,
        tableId: String(r.tableId || ""),
        name: String(rr.customerName || r.customerName || ""),
        captain: String(rr.captainName || rr.createdBy || ""),
        value: Math.round(compVal),
        reason: String(rr.complimentaryReason || ""),
        approvedBy: String(rr.complimentaryApprovedBy || ""),
      });
    } else if (isPaid) {
      if (!isInhouse(r)) {
        const aggGross = num((r as { aggregatorGrossAmount?: number }).aggregatorGrossAmount) || (num(r.amountPaid) || billFinal);
        const aggNet = (r as { aggregatorNetAmount?: number }).aggregatorNetAmount ?? (r.amountPaid ?? aggGross);
        out.pay.aggregator += num(aggNet);
        // 🆕 2026-06-30 — split that net + gross into its platform bucket so Boss
        // Reports can break the single Aggregator tender line into Zomato/Swiggy/
        // EazyDiner. Key off the same name isInhouse matched on (aggregator||source).
        const pk = aggPlatformKey((r.aggregator || r.source || "") + "");
        // 🆕 2026-07-16 — new pre-tax rows stamp gross === net with the platform
        // discount in `disc` (discountAmount): the pre-discount printed value is
        // gross + disc, and the per-platform discount mirrors the
        // aggregatorDiscount guard above (stamped disc, else legacy gross−net —
        // never both, so hybrid rows can't double-count).
        // gross column = pre-discount printed value: new-model rows (stamped
        // disc, gross ≈ net) need `+ disc` to get back to pre-discount; legacy
        // and hybrid rows already carry a pre-discount gross — leave as-is so
        // a hybrid row (disc>0 AND gross>net) is never inflated twice.
        const isNewModel = disc > 0 && Math.abs(aggGross - num(aggNet)) < 1;
        out.aggByPlatform[pk].gross += isNewModel ? aggGross + disc : aggGross;
        out.aggByPlatform[pk].net += num(aggNet);
        out.aggByPlatform[pk].disc += disc + (disc === 0 ? Math.max(0, aggGross - num(aggNet)) : 0);
        // grossTally: platform NET + any wallet slice; the rest (platform cut +
        // round-off) is giveaway.
        const aggWallet = num((r as { walletPaidAmount?: number }).walletPaidAmount);
        gt.tender.aggregator += num(aggNet);
        gt.tender.wallet += aggWallet;
        gt.giveaway += grossHere - num(aggNet) - aggWallet;
      } else {
        // walletSlice = the part paid from a pre-loaded cover. We do NOT add it
        // to pay.wallet — that money's real tender (cash/card/upi) is counted at
        // wallet-LOADING time in the cover tender loop below; counting it here
        // too would double-count. Only the `direct` remainder is fresh tender.
        const walletSlice = num((r as { walletPaidAmount?: number }).walletPaidAmount);
        const direct = Math.max(0, num(r.amountPaid) - walletSlice);
        const splits = (r as { paymentSplits?: Array<{ method: string; amount: number }> }).paymentSplits;
        if (splits && splits.length) {
          const sum = splits.reduce((s, sp) => s + num(sp.amount), 0);
          const f = sum > 0 ? direct / sum : 0;
          for (const sp of splits) {
            out.pay[tenderKey(sp.method)] += num(sp.amount) * f;
            gt.tender[tenderKey(sp.method)] += num(sp.amount) * f; // scaled → Σ === direct
          }
        } else if (direct > 0) {
          out.pay[tenderKey(r.paymentMode || "")] += direct;
          gt.tender[tenderKey(r.paymentMode || "")] += direct;
        }
        // grossTally: wallet slice + fresh tender; discount + round-off → giveaway.
        gt.tender.wallet += walletSlice;
        gt.giveaway += grossHere - direct - walletSlice;
      }
    } else {
      gt.unsettled += grossHere; // still open — billed but not yet settled
      // 🆕 2026-07-03 — running slice (same numbers just accrued into
      // tableNet/tableGross above; this only labels how much is still open).
      out.openNet += Math.max(0, subtotal - disc);
      out.openGross += grossHere;
      if (billFinal > 0) out.openOrders += 1;
    }
  };
  for (const r of res) processRes(r);
  for (const r of hist) processRes(r);

  // ── BAR (covers, !isTableBooking & tableId !== "NC") — mirrors BarMode ──
  const bar = covers.filter((c) => !c.isTableBooking && (c.tableId || "").toUpperCase() !== "NC");
  const activated = bar.filter((c) => num(c.coverActivated) > 0);

  // item-level food/drink/other from served|activated tab rounds
  let drinkSales = 0, foodSales = 0, otherSales = 0;
  const classify = (name: string, cat: string, t?: string) => {
    const isSmoke = SMOKE_RE.test(cat) || SMOKE_RE.test(name);
    const isFood = t === "food" || (foodNames?.has(normName(name)) ?? false) || /^food/i.test(cat);
    return isSmoke ? "other" : isFood ? "food" : "drink";
  };
  for (const c of bar) {
    for (const rd of c.tabRounds || []) {
      if (!rd || (rd.status !== "activated" && rd.status !== "served")) continue;
      for (const it of rd.items || []) {
        const line = num(it.p) * num(it.qty);
        const k = classify(it.n || "—", String((it as { cat?: string }).cat || ""), it.t);
        if (k === "other") otherSales += line;
        else if (k === "food") foodSales += line;
        else drinkSales += line;
      }
    }
  }

  // ── NC LEDGER (3 kinds + legacy) ─────────────────────────────────────────
  //  LEGACY (no kind): old "first ₹1000 comp + charge overage" model — folds
  //                    the chargeable part into bar sales (UNCHANGED).
  //  COMP    : free give-away (≤₹1000), no SC/GST → ncComp only, EXCLUDED from Net/Gross.
  //  OWNER   : item-price only, no SC/GST → ncOwner (non-waived), EXCLUDED from Net/Gross.
  //  BILLDUE : a REAL bill (full SC+GST) on a persistent cross-day per-person tab —
  //            each ROUND lands in Net/Gross/SC/tax on ITS night; each PAYMENT lands
  //            in the tender pie on ITS night.
  //  NOTE: the caller passes billdue docs filtered by round/payment NIGHT (not
  //  operationalNight), so re-filter the legacy/comp/owner kinds by night here.
  const ncLegacy = ncRows.filter((r) => !r.kind && r.operationalNight === night);
  const ncCompRows = ncRows.filter((r) => r.kind === "comp" && r.operationalNight === night);
  const ncLadiesRows = ncRows.filter((r) => r.kind === "ladies" && r.operationalNight === night);
  const ncOwnerRows = ncRows.filter((r) => r.kind === "owner" && r.operationalNight === night);
  const ncBillDueRows = ncRows.filter((r) => r.kind === "billdue");

  // NC chargeable (>₹1000) folds into the bar sales like a normal bar bill (LEGACY)
  let ncChargeSC = 0, ncChargeTax = 0, ncChargeGross = 0, ncChargeBillCount = 0;
  for (const r of ncLegacy) {
    const items = r.items || [];
    const rb = computeNcBill(items, 1000);
    ncChargeSC += rb.serviceCharge;
    ncChargeTax += rb.gst;
    ncChargeGross += rb.amountDue;
    if (rb.amountDue > 0) ncChargeBillCount += 1;
    const fracR = rb.subtotal > 0 ? Math.min(1, Math.max(0, (rb.subtotal - rb.compApplied) / rb.subtotal)) : 0;
    if (fracR <= 0) continue;
    for (const it of items) {
      const chargeLine = num(it.p) * num(it.qty) * fracR;
      if (chargeLine <= 0) continue;
      const k = classify(it.n || "—", "", (it as { t?: string }).t);
      if (k === "other") otherSales += chargeLine;
      else if (k === "food") foodSales += chargeLine;
      else drinkSales += chargeLine;
    }
  }
  const baseSales = drinkSales + foodSales + otherSales;

  // bar SC / tax / discount + bill count from walletBillPrintLog.
  // 🆕 2026-07-16 (owner: CASH & CARRY v2) — roundBill entries are TRUE
  // per-round invoices: SUM every one of them. Legacy (unmarked) entries keep
  // the latest-non-duplicate = final-cumulative-bill rule. A hybrid cover
  // (legacy bills, then round bills after deploy) counts both — round bills
  // start only AFTER the last cumulative print, so nothing double-counts.
  let billCount = 0, discountTotal = 0, scTotal = 0, taxTotal = 0;
  const atMs = (b: { at?: string }) => { const t = new Date(b?.at || 0).getTime(); return isNaN(t) ? 0 : t; };
  for (const c of bar) {
    const log = (c.walletBillPrintLog || []).filter((b) => !b.isDuplicate);
    if (log.length === 0) continue;
    const rb = log.filter((b) => (b as { roundBill?: boolean }).roundBill);
    const legacy = log.filter((b) => !(b as { roundBill?: boolean }).roundBill);
    for (const e of rb) {
      billCount += 1;
      discountTotal += num((e as { discount?: number }).discount);
      scTotal += num((e as { serviceCharge?: number }).serviceCharge);
      taxTotal += num((e as { tax?: number }).tax);
    }
    if (legacy.length > 0) {
      const last = legacy.reduce((a, b) => (atMs(b) >= atMs(a) ? b : a));
      billCount += 1;
      discountTotal += num((last as { discount?: number }).discount);
      scTotal += num((last as { serviceCharge?: number }).serviceCharge);
      taxTotal += num((last as { tax?: number }).tax);
    }
  }
  scTotal += ncChargeSC;
  taxTotal += ncChargeTax;

  // NC settle discounts (live on billDue ledger, not walletBillPrintLog) — LEGACY
  const ncDiscount = ncLegacy
    .filter((r) => r.status !== "open" && r.paymentMethod !== "waived" && typeof r.finalAmount === "number" && num(r.amountDue) - num(r.finalAmount) > 0)
    .reduce((s, r) => s + (num(r.amountDue) - num(r.finalAmount)), 0);

  const barRedeemed = activated.reduce((s, c) => s + Math.max(0, num(c.coverActivated) - num(c.coverBalance)), 0);

  out.barNet = Math.max(0, baseSales - discountTotal);
  out.barGross = barRedeemed + ncChargeGross;
  out.serviceCharge += scTotal;
  out.tax += taxTotal;
  out.inhouseDiscount += discountTotal + ncDiscount;
  out.ncDiscount += ncDiscount;
  out.ncDue += ncChargeGross;
  out.foodSales += foodSales;
  out.drinkSales += drinkSales;
  out.orders += billCount + ncChargeBillCount;

  // NOTE: bar bills settle by wallet REDEMPTION (barRedeemed) — that is NOT
  // fresh tender, it spends money already collected when the wallet was loaded.
  // The real cash/card/upi for bar covers is attributed in the cover tender
  // loop below (door activation + recharges). So we deliberately do NOT add
  // barRedeemed to the payment-method pie (it would double-count).
  // NC cash actually collected (settled, non-waived) by method; comp + waived → comp (LEGACY)
  for (const r of ncLegacy) {
    if (r.status === "open") continue;
    if (r.paymentMethod === "waived") { out.pay.comp += num(r.amountDue); out.ncWaived += num(r.amountDue); continue; }
    const collected = typeof r.finalAmount === "number" ? num(r.finalAmount) : num(r.amountDue);
    out.pay[tenderKey(String(r.paymentMethod || ""))] += collected;
  }

  // ── NC OWNER (item-price owed, no SC/GST; EXCLUDED from Net/Gross) ──
  for (const r of ncOwnerRows) {
    if (r.waived) continue;                 // waived off → owed nothing
    out.ncOwner += num(r.amountDue);
  }

  // ── NC BILL DUE (real bill: full SC+GST) ──
  //  rounds punched THIS night → bar Net/Gross/SC/tax (accrual, even if the
  //  guest pays days later); payments collected THIS night → real tender pie.
  for (const r of ncBillDueRows) {
    for (const rd of (r.rounds || []).filter((x) => x.night === night)) {
      const items = rd.items || [];
      const rb = computeChargeBill(items);
      out.barNet += rb.subtotal;
      out.ncBillDueNet += rb.subtotal; // 🆕 reconciliation slice (net basis)
      out.barGross += rb.total;
      out.serviceCharge += rb.serviceCharge;
      out.tax += rb.gst;
      out.ncBillDueBilled += rb.total;
      out.orders += 1;
      for (const it of items) {
        const line = num(it.p) * num(it.qty);
        if (line <= 0) continue;
        const k = classify(it.n || "—", "", (it as { t?: string }).t);
        if (k === "food") out.foodSales += line;
        else if (k === "drink") out.drinkSales += line;
        // 'other' is already in barNet via rb.subtotal (no food/drink breakdown)
      }
    }
    for (const p of (r.payments || []).filter((x) => x.night === night)) {
      const amt = num(p.amount);
      if (amt <= 0) continue;
      const m = String(p.method || "");
      if (m === "waived" || m === "complimentary") out.pay.comp += amt;
      else out.pay[tenderKey(m)] += amt; // salary → "other" via tenderKey
    }
  }

  // ── WALLET ECONOMICS (ALL covers: bar + table + entry/guestlist) ──
  //  + restored archive wallets (economics only — see VenueRaw.archivedCovers).
  for (const c of [...covers, ...archivedCovers]) {
    const activatedAmt = num(c.coverActivated);
    if (activatedAmt <= 0) continue;
    const topUps = num(c.topUpTotal);
    out.coverChargesAtDoor += Math.max(0, activatedAmt - topUps);
    out.recharges += topUps;
    out.redeemed += Math.max(0, activatedAmt - num(c.coverBalance));
    out.notRedeemed += Math.max(0, num(c.coverBalance));
    // entry/bar (non-table) cover guests — table guests already counted via reservation
    if (!c.isTableBooking) {
      out.guests += num((c as { partySize?: number }).partySize) || num((c as { guests?: number }).guests) || 1;
    }

    // ── REAL TENDER COLLECTED to LOAD this wallet (door activation + recharges) ──
    // This is the cash/card/upi that physically entered the drawer. The recharge
    // transactions carry their own method (`<method>_topup` / `split_topup`); the
    // remaining (= original door/booking activation) uses the activation method.
    // We force the per-cover tender to sum to `activatedAmt` so the pie reconciles
    // EXACTLY to (Cover Charges at Door + Recharges) — any unknown method → other.
    let assigned = 0;
    const txns = (c as { transactions?: HodTransaction[] }).transactions || [];
    for (const tx of txns) {
      const ty = String((tx as { type?: string }).type || "");
      const amt = num((tx as { amount?: number }).amount);
      if (ty === "split_topup") {
        const sp = (tx as { split?: { cash?: number; upi?: number; card?: number } }).split || {};
        out.pay.cash += num(sp.cash); out.pay.upi += num(sp.upi); out.pay.card += num(sp.card);
        assigned += num(sp.cash) + num(sp.upi) + num(sp.card);
      } else if (/_topup$/.test(ty) && amt > 0) {
        out.pay[tenderKey(ty.replace(/_topup$/, ""))] += amt;
        assigned += amt;
      }
    }
    // door / original activation remainder, split by the activation method/split
    const rest = activatedAmt - assigned;
    if (rest > 0.5) {
      const aSplit = (c as { coverPaymentSplit?: { cash?: number; upi?: number; card?: number } }).coverPaymentSplit;
      const aSum = aSplit ? num(aSplit.cash) + num(aSplit.upi) + num(aSplit.card) : 0;
      if (aSum > 0) {
        // distribute `rest` by the recorded split ratio so it sums to `rest` exactly
        const fc = num(aSplit!.cash) / aSum, fu = num(aSplit!.upi) / aSum;
        const rc = rest * fc, ru = rest * fu;
        out.pay.cash += rc; out.pay.upi += ru; out.pay.card += rest - rc - ru;
      } else {
        out.pay[tenderKey(String(
          (c as { coverPaymentMethod?: string }).coverPaymentMethod || c.paymentMethod || "",
        ))] += rest;
      }
    }
  }

  // NC comp (given away) + roll-ups — mirror BarMode ncCompOf: prefer the
  // stored compApplied, else (legacy rows) sum the value of `free` lines so
  // previous-month NC tabs reconcile to the rupee.
  const ncCompOf = (r: BillDueDoc): number => {
    if (typeof r.compApplied === "number") return num(r.compApplied);
    return (r.items || [])
      .filter((it) => (it as { free?: boolean }).free)
      .reduce((s, it) => s + num(it.qty) * num(it.p ?? (it as { price?: number }).price), 0);
  };
  // legacy comp lines + the new COMP-kind give-aways (both ≤₹1000, no SC/GST)
  out.ncComp = [...ncLegacy, ...ncCompRows].reduce((s, r) => s + ncCompOf(r), 0);
  out.pay.comp += out.ncComp;
  // 🆕 2026-07-07 LADIES FREE DRINKS — report-only bucket (mirrors ncOwner):
  // EXCLUDED from Net/Gross AND from pay.comp (Khushi: never in sales).
  out.ncLadies = ncLadiesRows.reduce((s, r) => s + ncCompOf(r), 0);

  out.netSales = out.tableNet + out.barNet;
  out.grossSales = out.tableGross + out.barGross;
  out.discount = out.inhouseDiscount + out.aggregatorDiscount;
  return out;
}

/** Sum a set of per-night summaries into a single total (night ""). */
function sumSales(nights: VenueSales[]): VenueSales {
  const t = zeroSales("");
  for (const n of nights) {
    t.netSales += n.netSales; t.grossSales += n.grossSales;
    t.tableNet += n.tableNet; t.tableGross += n.tableGross;
    t.barNet += n.barNet; t.barGross += n.barGross;
    t.openNet += n.openNet; t.openGross += n.openGross; t.openOrders += n.openOrders;
    t.compNet += n.compNet; t.compGross += n.compGross; t.ncBillDueNet += n.ncBillDueNet;
    t.settledOrders += n.settledOrders; t.settledGuests += n.settledGuests; t.settledBase += n.settledBase;
    t.settledDiscount += n.settledDiscount; t.settledNet += n.settledNet; t.settledTotal += n.settledTotal;
    t.settledSC += n.settledSC; t.settledTax += n.settledTax;
    t.settledFood += n.settledFood; t.settledDrink += n.settledDrink;
    t.serviceCharge += n.serviceCharge; t.tax += n.tax;
    t.discount += n.discount; t.inhouseDiscount += n.inhouseDiscount; t.aggregatorDiscount += n.aggregatorDiscount;
    t.foodSales += n.foodSales; t.drinkSales += n.drinkSales;
    t.orders += n.orders; t.guests += n.guests;
    t.entryCollected += n.entryCollected;
    t.coverChargesAtDoor += n.coverChargesAtDoor; t.recharges += n.recharges;
    t.redeemed += n.redeemed; t.notRedeemed += n.notRedeemed; t.walletOffBills += n.walletOffBills;
    t.ncComp += n.ncComp; t.ncDiscount += n.ncDiscount; t.ncWaived += n.ncWaived; t.ncDue += n.ncDue;
    t.ncOwner += n.ncOwner; t.ncLadies += n.ncLadies; t.ncBillDueBilled += n.ncBillDueBilled; t.ncBillDueOutstanding += n.ncBillDueOutstanding;
    t.pay.wallet += n.pay.wallet; t.pay.cash += n.pay.cash; t.pay.card += n.pay.card;
    t.pay.upi += n.pay.upi; t.pay.online += n.pay.online; t.pay.aggregator += n.pay.aggregator;
    t.pay.comp += n.pay.comp; t.pay.other += n.pay.other;
    for (const k of ["zomato", "swiggy", "eazydiner", "other"] as const) {
      t.aggByPlatform[k].gross += n.aggByPlatform[k].gross;
      t.aggByPlatform[k].net += n.aggByPlatform[k].net;
      t.aggByPlatform[k].disc += n.aggByPlatform[k].disc;
    }
    // 🆕 2026-07-02 — gross-sales tally (sums linearly, identity preserved)
    for (const k of Object.keys(t.grossTally.tender) as Array<keyof PaymentMix>) {
      t.grossTally.tender[k] += n.grossTally.tender[k];
    }
    t.grossTally.giveaway += n.grossTally.giveaway;
    t.grossTally.comp += n.grossTally.comp;
    t.grossTally.unsettled += n.grossTally.unsettled;
    // 🆕 2026-07-02 — captain comp bills merge by simple concat (lite rows)
    if (n.compBills.length) t.compBills.push(...n.compBills);
  }
  return t;
}

export interface VenueSalesResult {
  total: VenueSales;
  perNight: VenueSales[]; // sorted ascending by night (daily trend)
}

/** Group raw range docs by operational night, aggregate each night, and sum. */
export function aggregateVenueSales(raw: VenueRaw, foodNames?: Set<string>): VenueSalesResult {
  const nights = new Set<string>();
  for (const r of raw.reservations) if (r.date) nights.add(r.date);
  for (const r of raw.history) if (r.date) nights.add(r.date);
  for (const c of raw.covers) if (c.date) nights.add(c.date);
  for (const c of raw.archivedCovers || []) if (c.date) nights.add(c.date);
  for (const n of raw.nc) {
    if (n.kind === "billdue") {
      for (const rn of (n.roundNights || [])) if (rn) nights.add(rn);
      for (const pn of (n.paymentNights || [])) if (pn) nights.add(pn);
    } else if (n.operationalNight) nights.add(n.operationalNight);
  }
  for (const b of raw.bookings) { const d = (b.date || "").slice(0, 10); if (d) nights.add(d); }

  const byNight = (arr: HodTableReservation[], n: string) => arr.filter((d) => d.date === n);
  const perNight = Array.from(nights).sort().map((n) =>
    aggregateNight(
      n,
      byNight(raw.reservations, n),
      byNight(raw.history, n),
      raw.covers.filter((c) => c.date === n),
      raw.nc.filter((d) =>
        d.kind === "billdue"
          ? ((d.roundNights || []).includes(n) || (d.paymentNights || []).includes(n))
          : d.operationalNight === n),
      raw.bookings.filter((b) => (b.date || "").slice(0, 10) === n),
      foodNames,
      (raw.archivedCovers || []).filter((c) => c.date === n),
    ),
  );

  // 🆕 2026-07-03 (Khushi) — stamp the SETTLED-BILLS slice per night from the
  // SAME per-ticket rows the downloadable Sales Report uses, so the dashboard
  // card and the CSV always match to the rupee. Zero extra reads (same raw).
  const tickets = buildSalesTickets(raw);
  const byTicketNight = new Map<string, VenueSales>(perNight.map((p) => [p.night, p]));
  // 🆕 2026-07-10 (Khushi) — accumulate the wallet-bridge inputs per night using
  //  the EXACT same math as the CSV export's Section-D reconciliation, so the Door
  //  tiles mirror the Sales Report to the rupee: prepaid(all tickets) + bar-cover
  //  recharge tender re-labelled to cash/card/upi (minus any direct bill payment).
  const prepaidByNight = new Map<string, number>();
  const barRechargeByNight = new Map<string, number>();
  for (const tk of tickets) {
    const p = tk.night ? byTicketNight.get(tk.night) : undefined;
    if (!p) continue; // no matching night row (shouldn't happen — fail-open skip)
    p.settledOrders += 1;
    p.settledGuests += num(tk.guests);
    p.settledBase += tk.basePrice;
    p.settledDiscount += tk.discount;
    p.settledNet += tk.netSales;
    p.settledTotal += tk.total;
    // 🛟 2026-07-22 — settled-basis SC/Tax/Food/Drink (see interface note)
    p.settledSC += tk.serviceCharge;
    p.settledTax += tk.tax;
    for (const it of tk.items || []) {
      const nm = String(it.n || "");
      const cat = String(it.cat || "");
      if (SMOKE_RE.test(cat) || SMOKE_RE.test(nm)) continue; // smoke = neither food nor drink
      const isFood = it.t === "food" || /^food/i.test(cat);
      if (isFood) p.settledFood += it.line; else p.settledDrink += it.line;
    }
    prepaidByNight.set(tk.night!, (prepaidByNight.get(tk.night!) || 0) + tk.prepaid);
    if (tk.barCover) {
      const rt = tk.cash + tk.card + tk.upi - num(tk.directPaid);
      barRechargeByNight.set(tk.night!, (barRechargeByNight.get(tk.night!) || 0) + rt);
    }
  }
  // timing residual per night = redeemed − prepaid − barRechargeTender (±₹1 = 0)
  for (const p of perNight) {
    const resid = p.redeemed - (prepaidByNight.get(p.night) || 0) - (barRechargeByNight.get(p.night) || 0);
    p.walletOffBills = Math.abs(resid) < 1 ? 0 : resid;
  }

  return { total: sumSales(perNight), perNight };
}

// ─────────────────────────────────────────────────────────────────────────
//  PER-TICKET SALES REPORT  —  Digitory-style CSV export (Khushi 2026-06-30)
// ─────────────────────────────────────────────────────────────────────────
//  ONE row per SETTLED F&B bill (table reservations ∪ released history ∪ bar
//  covers). Each row's TENDER columns sum EXACTLY to its Total, so the grand
//  tender total reconciles to the grand Total — the way her old Digitory
//  "Sales Report" did. This is a SETTLEMENT view (how each bill was PAID),
//  DISTINCT from the whole-venue ACCRUAL dashboard above:
//    • Prepaid       = paid from a pre-loaded wallet (door cover-charge money +
//                      online top-ups redeemed on bar bills, plus any table
//                      slice covered by wallet redemption).
//    • Cash/Card/UPI = fresh tender collected at settle time, PLUS (🆕 2026-07-02,
//                      Khushi) the portion of a bar bill funded by CASHIER
//                      RECHARGES at the bar (`*_topup` txns, capped at the bill
//                      total) — recharge money shows as its real tender here,
//                      not as Prepaid. Walk-ins therefore read as cash/card/upi.
//    • SWIGGY/ZOMATO = aggregator NET received (unknown aggregators → UPI).
//    • Due Payment   = credit / salary / pay-later.
//    • Token         = always 0 (HOD has no token tender; column kept for parity).
//  EXCLUDED (no clean single-bill tender → would break the reconciliation):
//  complimentary bills + ALL NC (comp / owner / bill-due) — those live in the
//  separate NC dashboard. So this report = real, fully-settled sales only.
/** Minimal per-item capture for the DEPARTMENT SUMMARY (display-only). */
export interface TicketDeptItem {
  n: string;            // item name
  cat?: string;          // category label if present
  t?: string;            // menu tab id ("food"|"liquor"|"nab"|"smoke") when stamped
  alc?: boolean;         // alcohol flag (drinks default alcoholic when undefined)
  qty: number;
  line: number;          // p × qty (base price, pre-discount pre-tax)
}

export interface SalesTicketRow {
  ticketNo: string;
  /** 🆕 2026-07-03 — operational night of the source doc (r.date / c.date), so
   *  aggregateVenueSales can bucket the settled slice per night. */
  night?: string;
  guests: number;
  closeAt: string;       // ISO settle time
  basePrice: number;     // subtotal, before discount + tax
  discount: number;
  netSales: number;      // basePrice − discount
  serviceCharge: number;
  tax: number;
  roundOff: number;
  total: number;
  // tender split (sums to `total`)
  cash: number; swiggy: number; zomato: number; token: number;
  card: number; due: number; upi: number; prepaid: number;
  /** 🆕 2026-07-07 (Khushi) — true for BAR-COVER rows, whose Cash/Card/UPI is
   *  exclusively bar-cashier RECHARGE money re-labelled to its real tender
   *  (2026-07-02 rule). Lets the reconciliation footer bridge the Prepaid
   *  column back to the wallet-redeemed total to the rupee. */
  barCover?: boolean;
  /** 🆕 2026-07-07 (Khushi) — portion of this bar bill paid DIRECTLY (bill
   *  overage collected as cash/card/upi, NEVER loaded into the wallet). Already
   *  included inside the cash/card/upi columns; this figure lets the footer
   *  separate "recharge money re-labelled" from "direct money" so the wallet
   *  bridge stays exact. */
  directPaid?: number;
  /** Item lines for the ACCOUNT SUMMARY department block (optional, display-only). */
  items?: TicketDeptItem[];
  /** 🆕 2026-07-03 — true for aggregator bills whose `discount` is the POST-TAX
   *  platform reduction (SC/GST stayed on the gross). Item-wise allocation must
   *  weight SC/tax on the UN-discounted lines for these. Display-only flag. */
  postTaxDiscount?: boolean;
}

type TenderCol = "cash" | "swiggy" | "zomato" | "token" | "card" | "due" | "upi" | "prepaid";

/** Bucket a payment-method string into one of the Digitory tender columns. */
const ticketTenderOf = (method: string): TenderCol => {
  const m = (method || "").toLowerCase();
  if (m.includes("wallet") || m.includes("prepaid")) return "prepaid";
  if (m.includes("cash")) return "cash";
  if (m.includes("card")) return "card";
  if (m.includes("upi")) return "upi";
  if (m.includes("due") || m.includes("credit") || m.includes("later") || m.includes("salary")) return "due";
  if (m.includes("online") || m.includes("razorpay") || m.includes("paid_online")) return "upi"; // razorpay ≈ UPI
  if (m.includes("swiggy")) return "swiggy";
  if (m.includes("zomato")) return "zomato";
  return "cash"; // unknown small remainder → cash
};

/** Build the per-ticket Sales Report rows from a raw range fetch. */
export function buildSalesTickets(raw: VenueRaw): SalesTicketRow[] {
  const rows: SalesTicketRow[] = [];
  const seen = new Set<string>();

  // ── TABLES (live ∪ released, deduped exactly like aggregateNight.processRes) ──
  const pushTable = (r: HodTableReservation) => {
    // "voided" skip is belt-and-suspenders here: voided bills are never
    // paid/settled so the ps filter below already excludes them.
    const st0 = (r.status || "").toLowerCase();
    if (st0 === "cancelled" || st0 === "voided") return;
    const dedupeKey = r.bookingRef
      ? `ref:${r.bookingRef}`
      : `cmp:${(r.tableId || "").toUpperCase()}|${r.bookedAt || ""}|${num(r.amountPaid)}|${r.arrivalTime || ""}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const ps = (r.paymentStatus || "").toLowerCase();
    if (ps !== "paid" && ps !== "settled") return;                    // settled only
    // movedToBillDue = Staff F&F — a real GST/SC sale regardless of any NC flags.
    // Check this BEFORE complimentary/ncComp so Bill Due always reaches Sales Report.
    const isBillDue = !!(r as { movedToBillDue?: boolean }).movedToBillDue;
    if (!isBillDue) {
      if ((r as { complimentary?: boolean }).complimentary) return;   // comp → NC dashboard
      if ((r as { ownerTab?: boolean }).ownerTab) return;             // OWNER tab → NC register only, not a real sale
      // Belt-and-suspenders NC comp guard matching aggregateNight.processRes:397.
      // NC comp tables already carry complimentary:true (caught above), but an older
      // write path may have only set ncComp without complimentary.
      const pmLower = String((r as { paymentMode?: string }).paymentMode || "").toLowerCase();
      if (pmLower === "nc_comp" || pmLower.includes("nc_comp") ||
          (r as { ncComp?: boolean }).ncComp === true) return;
    }

    const items = (r.tabRounds || []).flatMap((rd) => rd.items || []);
    const bd = computeHodBreakdown(items);
    const subtotal = bd.subtotal;
    const sc = num((r as { serviceChargeAmount?: number }).serviceChargeAmount);
    const tax = num(r.taxAmount);
    const inhouse = isInhouse(r);
    const grossWithTax = subtotal + sc + tax; // full taxed bill BEFORE any post-tax platform discount
    // Discount handling differs by channel:
    //  • IN-HOUSE   — discount is PRE-tax (discountAmount): SC/GST were charged on
    //    the discounted subtotal → netSales = subtotal − discount.
    //  • AGGREGATOR — the platform discount (Zomato/Swiggy/EazyDiner) is POST-tax:
    //    it is taken off the WHOLE taxed bill, so it NEVER touched discountAmount and
    //    SC/GST stayed on the gross. The reduction = grossWithTax − (wallet + agg-net)
    //    and MUST appear in the Discount column. Previously it was silently absorbed
    //    into Round Off (that is why Round Off ballooned to a huge negative). GST is
    //    left exactly as computed (on the gross) — this only re-labels discount vs
    //    round-off, it does not change any tax figure.
    let disc: number, net: number, total: number, walletPaid = 0;
    if (inhouse) {
      disc = num(r.discountAmount);
      net = Math.max(0, subtotal - disc);
      const billFinal = Math.max(0, grossWithTax - disc);
      total = Math.round(num(r.amountPaid) || billFinal);
    } else {
      const aggNet = Math.round(num((r as { aggregatorNetAmount?: number }).aggregatorNetAmount ?? r.amountPaid ?? grossWithTax));
      walletPaid = Math.max(0, Math.round(num((r as { walletPaidAmount?: number }).walletPaidAmount))); // wallet redeemed on the same bill (prepaid)
      total = walletPaid + aggNet; // money that actually satisfied the bill
      // 🆕 2026-07-15 (owner) — aggregator settles now stamp a PRE-TAX discount
      // (discount-first, SC/GST charged on the discounted base — same as in-house).
      // When discountAmount is stamped, trust it (and mark the row pre-tax so the
      // per-item SC/GST weighting matches). Legacy rows (no stamp) keep the old
      // post-tax derivation: reduction = grossWithTax − total.
      const stampedPreTaxDisc = Math.max(0, Math.round(num(r.discountAmount)));
      disc = stampedPreTaxDisc > 0
        ? stampedPreTaxDisc
        : Math.max(0, Math.round((grossWithTax - total) * 100) / 100); // platform (post-tax) reduction
      net = Math.round((subtotal - disc) * 100) / 100;
    }
    if (total <= 0) return;
    const roundOff = Math.round((total - (net + sc + tax)) * 100) / 100; // net+sc+tax+roundOff === total

    const row: SalesTicketRow = {
      ticketNo: String((r as { invoiceNumber?: string }).invoiceNumber || r.bookingRef || (r as { billNumber?: string }).billNumber || r.tableId || ""),
      night: String(r.date || ""),
      guests: num(r.partySize),
      closeAt: String((r as { paidAt?: string }).paidAt || r.bookedAt || ""),
      basePrice: subtotal, discount: disc, netSales: net,
      serviceCharge: sc, tax, roundOff, total,
      // 2026-07-15 — a stamped discountAmount on an aggregator row means the
      // discount was PRE-tax (new model / FD7-style in-house disc), so weight
      // SC/GST on the discounted lines like an in-house row.
      postTaxDiscount: !inhouse && !(num(r.discountAmount) > 0),
      cash: 0, swiggy: 0, zomato: 0, token: 0, card: 0, due: 0, upi: 0, prepaid: 0,
      items: items.map((it) => ({
        n: String(it.n || "—"),
        cat: String((it as { cat?: string }).cat || "") || undefined,
        t: (it as { t?: string }).t,
        alc: (it as { alc?: boolean }).alc,
        qty: num(it.qty) || 1,
        line: num(it.p) * (num(it.qty) || 1),
      })),
    };

    if (!inhouse) {
      // aggregator bill — wallet portion → Prepaid, platform net → its platform column
      const s = ((r.aggregator || r.source || "") + "").toLowerCase();
      const col: TenderCol = s.includes("zomato") ? "zomato" : s.includes("swiggy") ? "swiggy" : "upi";
      row.prepaid += walletPaid;
      row[col] += (total - walletPaid);
    } else {
      const prepaid = Math.min(total, Math.max(0, Math.round(num((r as { walletPaidAmount?: number }).walletPaidAmount))));
      row.prepaid += prepaid;
      const remainder = total - prepaid;
      if (remainder > 0) {
        const splits = (r as { paymentSplits?: Array<{ method: string; amount: number }> }).paymentSplits;
        if (splits && splits.length) {
          const sumSp = splits.reduce((s, sp) => s + num(sp.amount), 0);
          const f = sumSp > 0 ? remainder / sumSp : 0;
          let assigned = 0;
          splits.forEach((sp, i) => {
            const amt = i === splits.length - 1 ? remainder - assigned : Math.round(num(sp.amount) * f);
            assigned += amt;
            row[ticketTenderOf(sp.method)] += amt;
          });
        } else {
          // Strip "wallet+" prefix before bucketing so a "wallet+upi" remainder
          // goes to UPI (not Prepaid — ticketTenderOf("wallet+upi") would hit
          // the includes("wallet") branch and wrongly return "prepaid").
          const rawMode = String(r.paymentMode || "");
          const remainderMode = /^wallet\+/i.test(rawMode)
            ? rawMode.slice(rawMode.indexOf("+") + 1)
            : rawMode;
          row[ticketTenderOf(remainderMode)] += remainder;
        }
      }
    }
    rows.push(row);
  };
  for (const r of raw.reservations) pushTable(r);
  for (const r of raw.history) pushTable(r);

  // Build Sets of cover refs that belong to NC / owner-settled reservations.
  // pushTable already excludes these via its guards; the cover loop must also
  // skip them so the same item value never appears in sales via the cover path.
  //
  // ncCompCoverRefs catches NC COMP tables (complimentary:true / ncComp:true):
  // DJs, artists, VIPs, owner-comped guests.  BILL DUE (STAFF F&F) is NOT
  // in this set — it is a real GST/SC sale (deferred payment) and MUST stay
  // in the Sales Report under the "Due Payment" tender column.
  // When the captain marks a proxy/bar table NC comp, the RESERVATION doc gets
  // complimentary:true + ncComp:true; the cover doc's `ref` = reservation.bookingRef,
  // so we cross-reference here rather than relying on a flag on the cover itself.
  const ownerCoverRefs = new Set<string>();
  const ncCompCoverRefs = new Set<string>();
  for (const r of [...raw.reservations, ...raw.history]) {
    if (!r.bookingRef) continue;
    if ((r as { ownerTab?: boolean }).ownerTab === true) {
      ownerCoverRefs.add(r.bookingRef);
    }
    if (
      (r as { complimentary?: boolean }).complimentary === true ||
      (r as { ncComp?: boolean }).ncComp === true
    ) {
      ncCompCoverRefs.add(r.bookingRef);
    }
  }

  // ── BAR covers (settled from the pre-loaded wallet → Prepaid column) ──
  //
  // 🔴 2026-07-10 (Khushi) — TABLE covers with BAR-MODE rounds.
  // When a table-booking guest also orders directly at the bar through Bar Mode
  // (bartender scans their wallet), the bar activation debits cover.coverUsed
  // but does NOT touch reservation.walletPaidAmount (set only by
  // redeemWalletForTable). The old guard `if (c.isTableBooking) continue` meant
  // those bar rounds were invisible to the Prepaid column: redeemed >prepaid by
  // exactly that bar amount → walletOffBills gap. Fix: for isTableBooking covers
  // that have bar-source rounds, emit a synthetic -BAR ticket row for JUST the
  // bar portion before skipping the rest of the bar-cover path. The table
  // portion is already captured by processRes → walletPaidAmount, so there's
  // no double-count.
  for (const c of raw.covers) {
    if ((c.tableId || "").toUpperCase() === "NC") continue;
    const coverRef = String((c as { ref?: string }).ref || "");
    // Skip owner covers (their tableReservation has ownerTab:true → already
    // excluded on the table path; must also skip here to avoid a duplicate row).
    if (coverRef && ownerCoverRefs.has(coverRef)) continue;
    // Skip NC comp / bill-due covers: the captain already marked the corresponding
    // reservation as complimentary/ncComp/movedToBillDue (excluded by pushTable).
    // The cover billing path must also skip them — otherwise the same item value
    // appears in the Sales Report as a bar-cover row even though the bill is NC.
    // Covers with no bookingRef (anonymous walk-ins) cannot be NC comp by design.
    if (coverRef && ncCompCoverRefs.has(coverRef)) continue;
    const log = (c.walletBillPrintLog || []).filter((b) => !b.isDuplicate);
    const atMs = (b: { at?: string }) => { const t = new Date(b?.at || 0).getTime(); return isNaN(t) ? 0 : t; };
    const liveRounds = (c.tabRounds || []).filter((rd) => rd && (rd.status === "activated" || rd.status === "served"));

    if (c.isTableBooking) {
      // Only emit a row if there are bar-origin rounds on this table cover.
      // Bar rounds carry "bar" in their `source` (set by activateCoverOrder /
      // bartender_bar). Mirrored TABLE rounds (source = "customer_self_order"
      // etc.) are already billed on the reservation — skip those.
      const barOnlyRounds = liveRounds.filter(
        (rd) => typeof (rd as { source?: string }).source === "string" &&
                 (rd as { source?: string }).source!.toLowerCase().includes("bar"),
      );
      if (barOnlyRounds.length === 0) continue;
      const bAmts = computeCumulativeBreakdownFromRounds(barOnlyRounds, 0, true);
      const bTotal = Math.round(num(bAmts.total));
      if (bTotal <= 0) continue;
      const bSc = num(bAmts.serviceCharge);
      const bTax = num(bAmts.cgst) + num(bAmts.sgst);
      const bDisc = num(bAmts.discount);
      const bSubtotal = num(bAmts.subtotal);
      const bNet = Math.max(0, bSubtotal - bDisc);
      const bRoundOff = Math.round((bTotal - (bNet + bSc + bTax)) * 100) / 100;
      const bLastAt = barOnlyRounds.reduce((mx, rd) => {
        const t = new Date((rd as { activatedAt?: string }).activatedAt || (rd as { placedAt?: string }).placedAt || 0).getTime();
        return isNaN(t) ? mx : Math.max(mx, t);
      }, 0);
      const bItems: TicketDeptItem[] = [];
      for (const rd of barOnlyRounds) {
        for (const it of (rd.items || []) as Array<{ n?: string; p?: number; qty?: number; cat?: string; t?: string; alc?: boolean }>) {
          bItems.push({
            n: String(it.n || "—"),
            cat: String(it.cat || "") || undefined,
            t: it.t,
            alc: it.alc,
            qty: num(it.qty) || 1,
            line: num(it.p) * (num(it.qty) || 1),
          });
        }
      }
      rows.push({
        ticketNo: `${(coverRef || c.tableId || "").toUpperCase()}-BAR`,
        night: String(c.date || ""),
        guests: 0, // already counted on the table reservation row
        closeAt: bLastAt ? new Date(bLastAt).toISOString() : "",
        basePrice: bSubtotal, discount: bDisc, netSales: bNet,
        serviceCharge: bSc, tax: bTax, roundOff: bRoundOff, total: bTotal,
        cash: 0, swiggy: 0, zomato: 0, token: 0, card: 0, due: 0, upi: 0, prepaid: bTotal,
        items: bItems,
        barCover: true,
      });
      continue;
    }
    let total: number, sc: number, tax: number, disc: number, subtotal: number;
    let billNo: string, closeIso: string;
    if (log.length > 0) {
      // 🆕 2026-07-16 (owner: CASH & CARRY v2) — SUM the per-round bills
      // (roundBill entries) plus the legacy final cumulative bill if one
      // exists (hybrid covers: legacy bills pre-deploy, round bills after —
      // rounds only start after the last cumulative print, so no overlap).
      // The ticket stays ONE row per cover so tender-allocation math is
      // untouched; billNo stays the cover-level invoice number.
      const rbEntries = log.filter((b) => (b as { roundBill?: boolean }).roundBill);
      const legacy = log.filter((b) => !(b as { roundBill?: boolean }).roundBill);
      const legacyLast = legacy.length > 0 ? legacy.reduce((a, b) => (atMs(b) >= atMs(a) ? b : a)) : undefined;
      const sumOf = (k: "total" | "serviceCharge" | "tax" | "discount" | "subtotal") =>
        rbEntries.reduce((s, e) => s + num((e as Record<string, unknown>)[k] as number), 0) +
        (legacyLast ? num((legacyLast as Record<string, unknown>)[k] as number) : 0);
      total = Math.round(sumOf("total"));
      sc = sumOf("serviceCharge");
      tax = sumOf("tax");
      disc = sumOf("discount");
      subtotal = sumOf("subtotal") || Math.max(0, total - sc - tax + disc);
      const lastAny = log.reduce((a, b) => (atMs(b) >= atMs(a) ? b : a));
      // Prefer the HOD GST invoice number stored on the cover doc (set at
      // print time via resolveBarCoverInvoiceNumber) so the Sales Report
      // Ticket No matches the invoice number shown in the Audit CSV.
      billNo = String((c as { invoiceNumber?: string }).invoiceNumber || lastAny.billNumber || coverRef || c.tableId || "");
      closeIso = String(lastAny.at || "");
    } else {
      // 🆕 2026-07-07 (Khushi) — NO BILL EVER PRINTED (KOT-only cash-and-carry).
      // Bar Mode debits the wallet round by round at activation, so the money
      // is REAL even when nobody tapped PRINT BILL / KOT+BILL. Synthesize the
      // settled bill from the activated/served rounds — same per-round
      // scOn/discountPct math the KOT+BILL chit itself uses — so no bar spend
      // ever goes missing from the Sales Report. Legacy unstamped rounds fall
      // back to 0% discount / SC on. Row is tagged with a "-TAB" suffix so an
      // accountant can spot bills that were reconstructed (train the bar to
      // always print the final bill!).
      // ⚠️ Covers can carry MIRRORED copies of TABLE rounds (table→cover mirror,
      // see _mergeCoverRoundsPreserveBarOnly). Those rounds are billed on the
      // TABLE reservation row already — synthesizing them here would DOUBLE
      // COUNT. Bar-origin rounds reliably carry "bar" in `source` (the mirror
      // itself depends on that to preserve them), so keep ONLY those.
      const barRounds = liveRounds.filter(
        (rd) => typeof rd.source === "string" && rd.source.toLowerCase().includes("bar"),
      );
      if (barRounds.length === 0) continue;
      const amts = computeCumulativeBreakdownFromRounds(barRounds, 0, true);
      total = Math.round(num(amts.total));
      sc = num(amts.serviceCharge);
      tax = num(amts.cgst) + num(amts.sgst);
      disc = num(amts.discount);
      subtotal = num(amts.subtotal);
      billNo = `${(coverRef || c.tableId || "").toUpperCase()}-TAB`;
      const lastAt = barRounds.reduce((mx, rd) => {
        const t = new Date(rd.activatedAt || rd.placedAt || 0).getTime();
        return isNaN(t) ? mx : Math.max(mx, t);
      }, 0);
      closeIso = lastAt ? new Date(lastAt).toISOString() : "";
    }
    if (total <= 0) continue;
    const net = Math.max(0, subtotal - disc);
    const roundOff = Math.round((total - (net + sc + tax)) * 100) / 100;
    // dept items = all activated/served rounds (bar bill is the cumulative full tab)
    const barItems: TicketDeptItem[] = [];
    for (const rd of c.tabRounds || []) {
      if (!rd || (rd.status !== "activated" && rd.status !== "served")) continue;
      for (const it of rd.items || []) {
        barItems.push({
          n: String(it.n || "—"),
          cat: String((it as { cat?: string }).cat || "") || undefined,
          t: (it as { t?: string }).t,
          alc: (it as { alc?: boolean }).alc,
          qty: num(it.qty) || 1,
          line: num(it.p) * (num(it.qty) || 1),
        });
      }
    }
    // 🆕 2026-07-02 (Khushi) — CASHIER RECHARGES made AT THE BAR must show in
    // their REAL tender column (Cash/Card/UPI), not lumped into Prepaid. Only
    // money loaded via `${method}_topup` / `split_topup` transactions (bartender
    // recharges — incl. every walk-in, whose whole tab is collected this way)
    // moves out; the door cover-charge activation and online top-ups stay
    // Prepaid. Allocation is capped at the ticket total so the row's tender
    // columns STILL sum exactly to Total (unspent recharge balance stays out).
    let rcCash = 0, rcCard = 0, rcUpi = 0;
    // 🆕 2026-07-07 (Khushi) — DIRECT overage payments (`${method}_direct` /
    // `split_direct`) are allocated FIRST: they are tied to THIS bill by
    // construction (never wallet money), so they own their tender columns
    // before any recharge re-labelling. Tracked separately (dSum) so the
    // footer can split "direct" from "recharge re-labelled".
    let dCash = 0, dCard = 0, dUpi = 0;
    let remaining = total;
    const takeToD = (col: "cash" | "card" | "upi", amt: number) => {
      const a = Math.min(Math.max(0, amt), remaining);
      if (a <= 0) return;
      if (col === "cash") dCash += a; else if (col === "card") dCard += a; else dUpi += a;
      remaining -= a;
    };
    const takeTo = (col: "cash" | "card" | "upi", amt: number) => {
      const a = Math.min(Math.max(0, amt), remaining);
      if (a <= 0) return;
      if (col === "cash") rcCash += a; else if (col === "card") rcCard += a; else rcUpi += a;
      remaining -= a;
    };
    const cTxs = (c as { transactions?: HodTransaction[] }).transactions || [];
    for (const tx of cTxs) {
      if (remaining <= 0) break;
      const ty = String((tx as { type?: string }).type || "");
      if (ty === "split_direct") {
        const sp = (tx as { split?: { cash?: number; upi?: number; card?: number } }).split || {};
        takeToD("cash", num(sp.cash)); takeToD("upi", num(sp.upi)); takeToD("card", num(sp.card));
      } else {
        const m = /^(cash|card|upi)_direct$/.exec(ty);
        if (m) takeToD(m[1] as "cash" | "card" | "upi", num((tx as { amount?: number }).amount));
      }
    }
    for (const tx of cTxs) {
      if (remaining <= 0) break;
      const ty = String((tx as { type?: string }).type || "");
      if (ty === "split_topup") {
        const sp = (tx as { split?: { cash?: number; upi?: number; card?: number } }).split || {};
        takeTo("cash", num(sp.cash)); takeTo("upi", num(sp.upi)); takeTo("card", num(sp.card));
      } else {
        const m = /^(cash|card|upi)_topup$/.exec(ty);
        if (m) takeTo(m[1] as "cash" | "card" | "upi", num((tx as { amount?: number }).amount));
      }
    }
    dCash = Math.round(dCash); dCard = Math.round(dCard); dUpi = Math.round(dUpi);
    const dSum = dCash + dCard + dUpi;
    rcCash = Math.round(rcCash + dCash); rcCard = Math.round(rcCard + dCard); rcUpi = Math.round(rcUpi + dUpi);
    let barPrepaid = total - rcCash - rcCard - rcUpi; // residual → Prepaid, sums exactly
    while (barPrepaid < 0) { // per-column rounding pushed ₹1 over — shave the largest
      if (rcCash >= rcCard && rcCash >= rcUpi) rcCash -= 1;
      else if (rcCard >= rcUpi) rcCard -= 1;
      else rcUpi -= 1;
      barPrepaid += 1;
    }
    rows.push({
      ticketNo: billNo,
      night: String(c.date || ""),
      guests: num((c as { partySize?: number }).partySize) || num((c as { guests?: number }).guests) || 1,
      closeAt: closeIso,
      basePrice: subtotal, discount: disc, netSales: net,
      serviceCharge: sc, tax, roundOff, total,
      cash: rcCash, swiggy: 0, zomato: 0, token: 0, card: rcCard, due: 0, upi: rcUpi, prepaid: barPrepaid,
      items: barItems,
      barCover: true,
      ...(dSum > 0 ? { directPaid: dSum } : {}),
    });
  }

  rows.sort((a, b) => new Date(a.closeAt || 0).getTime() - new Date(b.closeAt || 0).getTime());
  return rows;
}

// ─────────────────────────────────────────────────────────────────────────
//  🆕 2026-07-03 (Khushi) — RUNNING ORDERS companion for the ACCOUNT SUMMARY.
//  The Account Summary counts fully-SETTLED bills only, while the Boss→Sales
//  dashboard accrues EVERY open table too — so the two "Net Sales" figures
//  differ by exactly the still-running tabs. This summarises those open tables
//  (same dedupe + skips as aggregateVenueSales.processRes) so the report can
//  say "₹X is still running" and reconcile on sight. Display-only, zero reads
//  beyond the range fetch the caller already did.
// ─────────────────────────────────────────────────────────────────────────
export interface RunningTableLite { tableId: string; name: string; net: number; gross: number; }
export interface RunningSummary {
  orders: number;   // open tables with a bill value
  guests: number;
  net: number;      // subtotal − discount (matches how dashboard Net accrues them)
  gross: number;    // subtotal + SC + tax (estimated from items, mirrors dashboard)
  tables: RunningTableLite[];
}

export function buildRunningSummary(raw: VenueRaw): RunningSummary {
  const out: RunningSummary = { orders: 0, guests: 0, net: 0, gross: 0, tables: [] };
  const seen = new Set<string>();
  const push = (r: HodTableReservation) => {
    const st = (r.status || "").toLowerCase();
    if (st === "cancelled" || st === "voided") return; // voided bill ≠ running
    if ((r as { movedToBillDue?: boolean }).movedToBillDue) return; // accrues on NC billdue
    const dedupeKey = r.bookingRef
      ? `ref:${r.bookingRef}`
      : `cmp:${(r.tableId || "").toUpperCase()}|${r.bookedAt || ""}|${num(r.amountPaid)}|${r.arrivalTime || ""}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    if ((r.paymentStatus || "").toLowerCase() === "paid") return;      // settled → in the report
    if ((r as { complimentary?: boolean }).complimentary) return;      // comp → NC dashboard

    const items = (r.tabRounds || []).flatMap((rd) => rd.items || []);
    const bd = computeHodBreakdown(items);
    const subtotal = bd.subtotal;
    if (subtotal <= 0) return; // seated, nothing punched yet
    const disc = num(r.discountAmount) > 0 ? num(r.discountAmount) : subtotal * (num(r.discountPercent) / 100);
    const net = Math.max(0, subtotal - disc);
    const gross = subtotal + bd.serviceCharge + bd.gst;
    // count rule mirrors the dashboard's openOrders exactly: billFinal > 0
    if (Math.max(0, gross - disc) <= 0) return;
    out.orders += 1;
    out.guests += num(r.partySize);
    out.net += net;
    out.gross += gross;
    out.tables.push({
      tableId: String(r.tableId || "—"),
      name: String((r as { customerName?: string }).customerName || ""),
      net: Math.round(net),
      gross: Math.round(gross),
    });
  };
  for (const r of raw.reservations) push(r);
  for (const r of raw.history) push(r);
  out.tables.sort((a, b) => b.net - a.net);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
//  🆕 2026-07-03 (Khushi) — RUNNING (open) checks as FULL pseudo-ticket rows
//  for the Detailed Sales (Digitory Live Dashboard replica) tab. Same shape
//  as buildSalesTickets so the SAME buildAccountSummary rollup produces the
//  CLOSED / RUNNING / CONSOLIDATED columns and the numbers reconcile by
//  construction. Display/report-only, zero reads beyond the range fetch.
//
//  • TABLES — mirrors buildRunningSummary's skips EXACTLY (cancelled /
//    movedToBillDue / dedupe / settled / comp / nothing-punched / billFinal>0).
//    SC + GST estimated from items via computeHodBreakdown (same as the
//    dashboard's open accrual); in-house discount is PRE-tax.
//  • BAR — 🔴 2026-07-12 (OWNER DECISION) — bar covers are NEVER counted as
//    RUNNING. The bar is strictly cash-and-carry: the wallet is debited (or
//    the tender collected) the moment a round is punched, so the money is
//    already collected — a bar round can never be an "open check" the way an
//    unsettled table is. Previously two bar classes landed here (post-print
//    delta rounds + never-served "preparing" rounds), which made RUNNING show
//    ₹1–3 lakh every night even with all tables settled, and made the Detailed
//    Sales consolidated Net diverge from the downloaded Sales Report. Never-
//    billed activated/served rounds are ALREADY synthesized as settled tickets
//    inside buildSalesTickets (2026-07-07), so nothing is double-counted or
//    lost from the Sales Report by this removal.
//  RUNNING therefore = genuinely unsettled TABLES only.
//  Tender columns stay 0 — nothing has been collected on a running check.
// ─────────────────────────────────────────────────────────────────────────
export function buildRunningTickets(raw: VenueRaw): SalesTicketRow[] {
  const rows: SalesTicketRow[] = [];
  const seen = new Set<string>();
  const mapItems = (items: Array<{ n?: string; p?: number; qty?: number }>): TicketDeptItem[] =>
    items.map((it) => ({
      n: String(it.n || "—"),
      cat: String((it as { cat?: string }).cat || "") || undefined,
      t: (it as { t?: string }).t,
      alc: (it as { alc?: boolean }).alc,
      qty: num(it.qty) || 1,
      line: num(it.p) * (num(it.qty) || 1),
    }));

  const pushTable = (r: HodTableReservation) => {
    const st = (r.status || "").toLowerCase();
    if (st === "cancelled" || st === "voided") return; // voided bill ≠ running
    if ((r as { movedToBillDue?: boolean }).movedToBillDue) return; // accrues on NC billdue
    const dedupeKey = r.bookingRef
      ? `ref:${r.bookingRef}`
      : `cmp:${(r.tableId || "").toUpperCase()}|${r.bookedAt || ""}|${num(r.amountPaid)}|${r.arrivalTime || ""}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    if ((r.paymentStatus || "").toLowerCase() === "paid") return;      // settled → CLOSED ticket
    if ((r as { complimentary?: boolean }).complimentary) return;      // comp → NC dashboard

    const items = (r.tabRounds || []).flatMap((rd) => rd.items || []);
    const bd = computeHodBreakdown(items);
    const subtotal = bd.subtotal;
    if (subtotal <= 0) return; // seated, nothing punched yet
    const disc = num(r.discountAmount) > 0 ? num(r.discountAmount) : subtotal * (num(r.discountPercent) / 100);
    const net = Math.max(0, subtotal - disc);
    const sc = bd.serviceCharge;
    const tax = bd.gst;
    const billFinal = Math.max(0, subtotal + sc + tax - disc);
    if (billFinal <= 0) return; // count rule mirrors dashboard openOrders
    const total = Math.round(billFinal);
    const roundOff = Math.round((total - (net + sc + tax)) * 100) / 100;
    rows.push({
      ticketNo: String(r.tableId || "—"),
      night: String(r.date || ""),
      guests: num(r.partySize),
      closeAt: "",
      basePrice: subtotal, discount: disc, netSales: net,
      serviceCharge: sc, tax, roundOff, total,
      cash: 0, swiggy: 0, zomato: 0, token: 0, card: 0, due: 0, upi: 0, prepaid: 0,
      items: mapItems(items),
    });
  };
  for (const r of raw.reservations) pushTable(r);
  for (const r of raw.history) pushTable(r);

  // BAR covers — intentionally NOT counted as RUNNING (owner decision
  // 2026-07-12, see header note above). Cash-and-carry: money is collected at
  // punch time, and never-billed activated/served rounds are already
  // synthesized as settled tickets in buildSalesTickets — so bar rounds are
  // either CLOSED or already-collected wallet spend, never an open check.

  return rows;
}

// ─────────────────────────────────────────────────────────────────────────
//  ACCOUNT SUMMARY (Digitory-style) — one-page rollup of buildSalesTickets
// ─────────────────────────────────────────────────────────────────────────
//  Every figure is derived from the SAME per-ticket rows the Sales Report CSV
//  uses, so both always reconcile with each other. Display/report-only.
//   • Tips — not a tracked tender at HOD → always 0 (matches Digitory sample).
//   • Item Discount — HOD has no per-item discounts → 0; everything is an
//     "Open Discount" (in-house % + aggregator platform reductions combined).
//   • CGST / SGST — GST is always split 50/50.
//   • DEPARTMENTS — FOOD / LIQUOR / NAB / SMOKE from each ticket's item lines:
//     explicit menu-tab stamp (it.t) wins; else smoke-regex, food-name set,
//     and drinks default ALCOHOLIC (mirrors isHodItemGstExempt). Dept "net"
//     apportions the bill discount pro-rata by item value (display-only).

export interface DeptTotals { qty: number; base: number; net: number; }

export interface AccountSummary {
  orders: number; guests: number;
  basePrice: number; discount: number; netSales: number;
  serviceCharge: number; tips: number; tax: number; roundOff: number; total: number;
  avgPerCover: number;
  cgst: number; sgst: number;
  itemDiscount: number; openDiscount: number;
  pay: { cash: number; card: number; upi: number; zomato: number; swiggy: number; token: number; due: number; prepaid: number };
  departments: { food: DeptTotals; liquor: DeptTotals; nab: DeptTotals; smoke: DeptTotals };
}

export function buildAccountSummary(
  tickets: SalesTicketRow[],
  foodNames?: Set<string>,
): AccountSummary {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const out: AccountSummary = {
    orders: tickets.length, guests: 0,
    basePrice: 0, discount: 0, netSales: 0,
    serviceCharge: 0, tips: 0, tax: 0, roundOff: 0, total: 0,
    avgPerCover: 0, cgst: 0, sgst: 0, itemDiscount: 0, openDiscount: 0,
    pay: { cash: 0, card: 0, upi: 0, zomato: 0, swiggy: 0, token: 0, due: 0, prepaid: 0 },
    departments: {
      food: { qty: 0, base: 0, net: 0 },
      liquor: { qty: 0, base: 0, net: 0 },
      nab: { qty: 0, base: 0, net: 0 },
      smoke: { qty: 0, base: 0, net: 0 },
    },
  };
  const deptOf = (it: TicketDeptItem): "food" | "liquor" | "nab" | "smoke" => {
    const t = (it.t || "").toLowerCase();
    if (t === "smoke" || SMOKE_RE.test(it.n) || SMOKE_RE.test(it.cat || "")) return "smoke";
    if (t === "food" || (foodNames?.has(normName(it.n)) ?? false) || /^food/i.test(it.cat || "")) return "food";
    if (t === "nab" || it.alc === false) return "nab";
    return "liquor"; // drinks default alcoholic (mirrors isHodItemGstExempt)
  };
  for (const t of tickets) {
    out.guests += t.guests;
    out.basePrice += t.basePrice; out.discount += t.discount; out.netSales += t.netSales;
    out.serviceCharge += t.serviceCharge; out.tax += t.tax; out.roundOff += t.roundOff; out.total += t.total;
    out.pay.cash += t.cash; out.pay.card += t.card; out.pay.upi += t.upi;
    out.pay.zomato += t.zomato; out.pay.swiggy += t.swiggy; out.pay.token += t.token;
    out.pay.due += t.due; out.pay.prepaid += t.prepaid;
    // dept pass — apportion this bill's discount pro-rata across its item lines
    const factor = t.basePrice > 0 ? t.netSales / t.basePrice : 1;
    for (const it of t.items || []) {
      const d = out.departments[deptOf(it)];
      d.qty += it.qty; d.base += it.line; d.net += it.line * factor;
    }
  }
  out.openDiscount = out.discount;
  out.cgst = r2(out.tax / 2); out.sgst = r2(out.tax - out.cgst);
  out.avgPerCover = out.guests > 0 ? r2(out.total / out.guests) : 0;
  (["basePrice", "discount", "netSales", "serviceCharge", "tax", "roundOff", "total", "openDiscount"] as const)
    .forEach((k) => { out[k] = r2(out[k]); });
  (Object.keys(out.pay) as Array<keyof AccountSummary["pay"]>).forEach((k) => { out.pay[k] = r2(out.pay[k]); });
  (Object.values(out.departments)).forEach((d) => { d.base = r2(d.base); d.net = r2(d.net); });
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
//  LAZY AUTO-CACHE  —  daily_summaries (one tiny doc per operational night)
// ─────────────────────────────────────────────────────────────────────────
//  Reading a month/year of RAW reservations + covers + NC ledgers costs one
//  Firestore read PER DOC (thousands). That's the only real read cost left.
//  Fix: the first time anyone views a CLOSED (past) night, we compute it once
//  from raw and write a single summary doc to `daily_summaries/{night}`. Every
//  later view of that night reads ONE doc instead of re-scanning everything.
//
//  • CLOSED nights (night < today) are cacheable — they never change again.
//  • The CURRENT night (and any future) is ALWAYS computed live (still moving),
//    never cached.
//  • Empty closed nights are cached as zeros too, so a dead night is scanned
//    only once, ever.
//  • EVERYTHING fails open: if the cache read/write is denied (e.g. rules not
//    yet published) the feature simply falls back to live compute every time —
//    same correct numbers, just not cheaper. Nothing breaks.
//
//  Bump SUMMARY_SCHEMA whenever the aggregation MATH changes so stale cached
//  summaries are ignored and recomputed (old docs with a lower _schema = miss).
// ─────────────────────────────────────────────────────────────────────────
export const SUMMARY_SCHEMA = 18; // 18 = restored coverArchive wallets (Apr–5 Nov 2026 Sheets archive + 7 clash repairs) join the wallet-economics tiles; 17 = exact tobacco words: smoked cocktails are not tobacco.
const SUMMARY_COL = "daily_summaries";

// ─────────────────────────────────────────────────────────────────────────
// 📱 DEVICE-LOCAL cache layer (localStorage) — 2026-08-08 (owner: "instant").
// The Firestore summary cache above still costs a network round-trip on EVERY
// open (~1-2s on venue wifi). This mirrors the GST engine's device cache:
// once a night has fully SETTLED (noon→noon window closed + 24h grace — same
// rule as gst-engine, late journal flushes / heals can land money after the
// night "ends"), its summary is saved on the tablet and read back with ZERO
// network. Untrusted (too-recent) entries are still used for the INSTANT
// first paint via peekVenueSalesLocal, but the real load re-verifies them.
// Accelerator only — quota/parse errors are swallowed, never a truth source.
// ─────────────────────────────────────────────────────────────────────────
const VENUE_SETTLE_GRACE_MS = 24 * 3600 * 1000;
/** Ms after which a night can never change again: noon IST next day + 24h. */
export function venueNightSettledAtMs(night: string): number {
  const [y, m, d] = night.split("-").map(Number);
  return Date.UTC(y || 0, (m || 1) - 1, (d || 1) + 1, 6, 30, 0) + VENUE_SETTLE_GRACE_MS;
}
function summaryTimestampMs(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value === "string") return Date.parse(value);
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
    return value.toMillis();
  }
  return NaN;
}
const VENUE_LS_KEY = (night: string) => `hod.venueNight.${night}`;
function readLocalVenue(night: string, requireSettled: boolean): VenueSales | null {
  try {
    const raw = localStorage.getItem(VENUE_LS_KEY(night));
    if (!raw) return null;
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (!hasVenueProof(night,data) || num(data._schema) !== SUMMARY_SCHEMA) return null; // stale math → miss
    if (requireSettled) {
      const at = Date.parse(String(data._at || ""));
      if (!Number.isFinite(at) || at < venueNightSettledAtMs(night)) return null;
    }
    return summaryFromDoc(night, data);
  } catch { return null; }
}
function writeLocalVenue(night: string, s: VenueSales): void {
  try {
    localStorage.setItem(VENUE_LS_KEY(night), JSON.stringify({ ...s, night, _schema: SUMMARY_SCHEMA, _reportProof: REPORT_PROOF, _at: new Date().toISOString() }));
  } catch { /* quota / private mode — ignore */ }
}

/** ⚡ Synchronous, zero-network peek for the INSTANT first paint. Returns a
 *  provisional result only when EVERY night in the range is CLOSED (< today)
 *  and has a schema-matching device-cached summary (settled or not — the
 *  caller MUST still run getVenueSalesCached afterward and replace this).
 *  Any miss → null → caller just shows the normal loading state. */
export function peekVenueSalesLocal(start: string, end: string, today: string): VenueSalesResult | null {
  let s = start, e = end;
  if (s > e) { const t = s; s = e; e = t; }
  const nights = listNights(s, e);
  if (!nights.length || nights[nights.length - 1] >= today) return null; // touches tonight → live only
  const perNight: VenueSales[] = [];
  for (const n of nights) {
    const c = readLocalVenue(n, false);
    if (!c) return null;
    perNight.push(c);
  }
  const nonEmpty = perNight.filter((x) => !isEmptyNight(x));
  return { total: sumSales(nonEmpty), perNight: nonEmpty };
}

/** Inclusive list of YYYY-MM-DD nights from `start` to `end` (calendar days). */
function listNights(start: string, end: string): string[] {
  const out: string[] = [];
  const [ys, ms, ds] = start.split("-").map(Number);
  const [ye, me, de] = end.split("-").map(Number);
  if (!ys || !ms || !ds || !ye || !me || !de) return out;
  const cur = new Date(ys, ms - 1, ds);
  const last = new Date(ye, me - 1, de);
  const p = (n: number) => String(n).padStart(2, "0");
  let guard = 0;
  while (cur <= last && guard++ < 1000) {
    out.push(`${cur.getFullYear()}-${p(cur.getMonth() + 1)}-${p(cur.getDate())}`);
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

/** Rebuild a VenueSales from a stored summary doc, defaulting every field so a
 *  partial/legacy doc can never NaN the dashboard. */
function summaryFromDoc(night: string, data: Record<string, unknown>): VenueSales {
  const base = zeroSales(night);
  const n = (k: keyof VenueSales) => num((data as Record<string, unknown>)[k as string]);
  const p = (data.pay || {}) as Record<string, unknown>;
  return {
    ...base,
    night,
    netSales: n("netSales"), grossSales: n("grossSales"),
    tableNet: n("tableNet"), tableGross: n("tableGross"),
    barNet: n("barNet"), barGross: n("barGross"),
    openNet: n("openNet"), openGross: n("openGross"), openOrders: n("openOrders"),
    compNet: n("compNet"), compGross: n("compGross"), ncBillDueNet: n("ncBillDueNet"),
    settledOrders: n("settledOrders"), settledGuests: n("settledGuests"), settledBase: n("settledBase"),
    settledDiscount: n("settledDiscount"), settledNet: n("settledNet"), settledTotal: n("settledTotal"),
    settledSC: n("settledSC"), settledTax: n("settledTax"),
    settledFood: n("settledFood"), settledDrink: n("settledDrink"),
    serviceCharge: n("serviceCharge"), tax: n("tax"),
    discount: n("discount"), inhouseDiscount: n("inhouseDiscount"), aggregatorDiscount: n("aggregatorDiscount"),
    foodSales: n("foodSales"), drinkSales: n("drinkSales"),
    orders: n("orders"), guests: n("guests"),
    entryCollected: n("entryCollected"),
    coverChargesAtDoor: n("coverChargesAtDoor"), recharges: n("recharges"),
    redeemed: n("redeemed"), notRedeemed: n("notRedeemed"), walletOffBills: n("walletOffBills"),
    ncComp: n("ncComp"), ncDiscount: n("ncDiscount"), ncWaived: n("ncWaived"), ncDue: n("ncDue"),
    ncOwner: n("ncOwner"), ncLadies: n("ncLadies"), ncBillDueBilled: n("ncBillDueBilled"), ncBillDueOutstanding: n("ncBillDueOutstanding"),
    pay: {
      wallet: num(p.wallet), cash: num(p.cash), card: num(p.card), upi: num(p.upi),
      online: num(p.online), aggregator: num(p.aggregator), comp: num(p.comp), other: num(p.other),
    },
    aggByPlatform: aggByPlatformFromDoc(data.aggByPlatform),
    grossTally: grossTallyFromDoc(data.grossTally),
    compBills: compBillsFromDoc(data.compBills, night),
  };
}

// 🆕 2026-07-02 — rebuild the captain-comp-bill list from a cached doc,
// defaulting every field so a legacy/partial doc never breaks the dashboard.
function compBillsFromDoc(raw: unknown, night: string): CompBillLite[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((v) => {
    const o = (v || {}) as Record<string, unknown>;
    return {
      night: typeof o.night === "string" && o.night ? o.night : night,
      tableId: String(o.tableId || ""),
      name: String(o.name || ""),
      captain: String(o.captain || ""),
      value: num(o.value),
      reason: String(o.reason || ""),
      approvedBy: String(o.approvedBy || ""),
    };
  });
}

// 🆕 2026-07-02 — rebuild the gross-sales tally from a cached doc, defaulting
// every bucket so a legacy/partial doc never NaNs the dashboard.
function grossTallyFromDoc(raw: unknown): GrossTally {
  const src = (raw || {}) as Record<string, unknown>;
  const p = (src.tender || {}) as Record<string, unknown>;
  return {
    tender: {
      wallet: num(p.wallet), cash: num(p.cash), card: num(p.card), upi: num(p.upi),
      online: num(p.online), aggregator: num(p.aggregator), comp: num(p.comp), other: num(p.other),
    },
    giveaway: num(src.giveaway), comp: num(src.comp), unsettled: num(src.unsettled),
  };
}

// 🆕 2026-06-30 — rebuild the per-platform split from a cached doc, defaulting
// every bucket so a legacy/partial doc never NaNs the dashboard.
function aggByPlatformFromDoc(raw: unknown): AggByPlatform {
  const src = (raw || {}) as Record<string, unknown>;
  const one = (k: string): AggPlatformAmt => {
    const v = (src[k] || {}) as Record<string, unknown>;
    // legacy cached docs have no `disc` — fall back to gross−net (old post-tax model)
    const gross = num(v.gross), net = num(v.net);
    return { gross, net, disc: v.disc !== undefined ? num(v.disc) : Math.max(0, gross - net) };
  };
  return { zomato: one("zomato"), swiggy: one("swiggy"), eazydiner: one("eazydiner"), other: one("other") };
}

/** Read cached summaries for [start,end] whose schema matches. Fail-open → {}. */
async function readSummaryCache(start: string, end: string, today: string, populated:Set<string>): Promise<Map<string, VenueSales>> {
  const m = new Map<string, VenueSales>();
  try {
    const q = query(
      collection(db, SUMMARY_COL),
      where("night", ">=", start),
      where("night", "<=", end),
    );
    const snap = requireServerRows(await getDocsFromServer(q));
    for (const d of snap.docs) {
      const data = d.data() as Record<string, unknown>;
      if (Number(data.orders)>0 || Number(data.settledTotal)>0) populated.add(d.id);
      if (num(data._schema) !== SUMMARY_SCHEMA) continue; // stale → treat as miss
      const night = typeof data.night === "string" ? data.night : d.id;
      // A historical night is authoritative only when the snapshot itself was
      // produced after noon-close + 24h grace. Earlier provisional snapshots
      // exist solely so the private viewer can show recent figures.
      if (night !== d.id || !hasVenueProof(night,data)) continue;
      if (night < today) {
        const computedAt = summaryTimestampMs(data._computedAt);
        if (!Number.isFinite(computedAt) || computedAt < venueNightSettledAtMs(night)) continue;
      }
      m.set(night, summaryFromDoc(night, data));
    }
  } catch {
    throw Error("Cannot verify Venue summaries");
  }
  return m;
}

/** 🛠 2026-07-06 (FIX PAYMENT MODE) — invalidate ONE past night's cached
 *  summary so the next Boss→Sales load recomputes it from raw (tender pie
 *  reflects the corrected method). Overwrites the doc with a stale _schema
 *  (readSummaryCache treats a schema mismatch as a miss) instead of deleting —
 *  rules may not allow deletes. Fail-open: an offline miss here just means the
 *  cache stays stale until the fix is retried / schema next bumps. */
export async function invalidateNightSummary(night: string): Promise<void> {
  if (!night) return;
  try { localStorage.removeItem(VENUE_LS_KEY(night)); } catch { /* ignore */ }
  try {
    await setDoc(doc(db, SUMMARY_COL, night), { night, _schema: 0, _invalidatedAt: Date.now() });
  } catch {
    /* 🛟 offline / rules → recompute happens on next schema bump instead */
  }
}

/** A failed write must not be presented as a successful rebuild. */
async function writeSummaryCache(night: string, s: VenueSales, provisional = false): Promise<void> {
  try {
    await setDoc(doc(db, SUMMARY_COL, night), {
      ...s,
      night,
      _schema: SUMMARY_SCHEMA,
      _reportProof: REPORT_PROOF,
      _computedAt: serverTimestamp(),
      _provisional: provisional,
    });
  } catch {
    throw Error("Venue summary was not saved. Retry after reconnecting.");
  }
}

export interface CachedVenueSalesResult extends VenueSalesResult {
  /** how each night in the range was sourced (transparency + read-cost note) */
  fromCache: number;  // read from a saved summary doc (cheap)
  computed: number;   // closed night computed from raw this time, then saved
  live: number;       // current/future night computed live (never cached)
}

/** Read-cost-safe range load: reads saved summaries for closed nights, computes
 *  + saves any missing closed night ONCE, and always computes the current night
 *  live. Reconciles to the rupee with aggregateVenueSales for the same range. */
export async function getVenueSalesCached(
  start: string,
  end: string,
  today: string,
  foodNames?: Set<string>,
  forceVerify = false,
): Promise<CachedVenueSalesResult> {
  let s = start, e = end;
  if (s > e) { const t = s; s = e; e = t; }
  const nights = listNights(s, e);
  // The shared Firestore summary read ALWAYS runs for closed nights — the
  // device cache is a PAINT accelerator (peekVenueSalesLocal), never a truth
  // source: a correction made on another tablet lands in daily_summaries
  // (invalidateNightSummary → schema-0 doc → recompute), and this read is how
  // every device picks it up. LS entries are refreshed from the shared answer
  // below, so a corrected night self-heals on all tablets on the next load.
  const populated=new Set<string>();
  const cache = await readSummaryCache(s, e, today, populated);

  const perNight: VenueSales[] = [];
  const closedMissing: string[] = [];
  const liveNights: string[] = [];
  const publishWrites: Promise<void>[] = [];
  let fromCache = 0;

  for (const n of nights) {
    if (n >= today) { liveNights.push(n); continue; } // current/future → live
    const c = forceVerify && n > "2026-11-05" ? undefined : cache.get(n);
    if (c) {
      perNight.push(c); fromCache++;
      if (Date.now() >= venueNightSettledAtMs(n)) writeLocalVenue(n, c); // keep the instant-paint copy in sync
    } else closedMissing.push(n);
  }

  // compute + persist missing CLOSED nights (one bounding-range raw fetch)
  let computed = 0;
  if (closedMissing.length) {
    const lo = closedMissing[0];
    const hi = closedMissing[closedMissing.length - 1];
    const raw = await fetchVenueRange(lo, hi, true);
    const agg = aggregateVenueSales(raw, foodNames);
    const byNight = new Map(agg.perNight.map((p) => [p.night, p]));
    for (const n of closedMissing) {
      if (populated.has(n) && isEmptyNight(byNight.get(n) || zeroSales(n))) throw Error(`Unexpected empty Venue night: ${n}`);
    }
    for (const n of closedMissing) {
      const summ = byNight.get(n) || zeroSales(n);
      perNight.push(summ);
      computed++;
      if (Date.now() >= venueNightSettledAtMs(n)) writeLocalVenue(n, summ); // device cache — instant next time
      publishWrites.push(writeSummaryCache(n, summ, Date.now() < venueNightSettledAtMs(n)));
    }
  }

  // current / future nights — always live, never cached
  let live = 0;
  if (liveNights.length) {
    const lo = liveNights[0];
    const hi = liveNights[liveNights.length - 1];
    const raw = await fetchVenueRange(lo, hi, true);
    const agg = aggregateVenueSales(raw, foodNames);
    const byNight = new Map(agg.perNight.map((p) => [p.night, p]));
    for (const n of liveNights) {
      const summ = byNight.get(n) || zeroSales(n);
      perNight.push(summ);
      live++;
      // Compact current-night snapshot for the token-protected owner viewer.
      // It is never trusted by the authenticated historical cache path.
      publishWrites.push(writeSummaryCache(n, summ, true));
    }
  }
  // Wait for confirmations before reporting that the summaries were saved.
  // failures, but awaiting completion lets the owner-history repair verify the
  // documents immediately instead of racing fire-and-forget writes.
  await Promise.all(publishWrites);

  perNight.sort((a, b) => (a.night < b.night ? -1 : a.night > b.night ? 1 : 0));
  // Drop synthetic all-zero nights from the RETURNED rows so per-night output
  // matches aggregateVenueSales (which only emits nights that had activity).
  // The zero summaries are still WRITTEN to cache above so a dead night is
  // never re-scanned. Totals are identical (empties contribute 0).
  const nonEmpty = perNight.filter((s) => !isEmptyNight(s));
  return { total: sumSales(nonEmpty), perNight: nonEmpty, fromCache, computed, live };
}

/** True when a night carries no money/activity at all (venue closed / dead). */
function isEmptyNight(s: VenueSales): boolean {
  return s.netSales === 0 && s.grossSales === 0 && s.serviceCharge === 0 && s.tax === 0 &&
    s.discount === 0 && s.orders === 0 && s.guests === 0 && s.recharges === 0 &&
    s.entryCollected === 0 &&
    s.redeemed === 0 && s.notRedeemed === 0 && s.coverChargesAtDoor === 0 &&
    s.ncComp === 0 && s.ncDiscount === 0 && s.ncWaived === 0 && s.ncDue === 0 &&
    s.ncOwner === 0 && s.ncLadies === 0 && s.ncBillDueBilled === 0;
}
