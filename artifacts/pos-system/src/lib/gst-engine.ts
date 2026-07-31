// ─────────────────────────────────────────────────────────────────────────────
// 🧾 GST ENGINE — the accountant-tested invoice pipeline, extracted VERBATIM
// from AuditPage.tsx (downloadCsv) on 2026-07-16 so the Venue Sales dashboard
// can show the EXACT same numbers as the GST report.
//
// ⚠️ EVERY function here is a behaviour-identical extraction. AuditPage imports
// these; changing any rule here changes the GST report the CA reconciles.
// ─────────────────────────────────────────────────────────────────────────────
import { collection, query, where, getDocs, getDocsFromServer, doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  getBillKotPrintsByRange,
  type RangeBillRow, type RangeKotRow,
} from "@/lib/firestore-hod";
import { fetchNcForRange, type BillDueDoc } from "@/lib/bill-due";

/** Map a raw payment-method token to a human label. Combined modes like
 *  "wallet+upi" are split on "+" and each part rendered separately. */
export const prettyPayMode = (raw: string | undefined): string => {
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
export const BILL_MODE_COLS = ["Cash", "Card", "UPI", "Prepaid", "Swiggy", "Zomato", "EazyDiner", "Magicpin", "Bill Due"] as const;
export type BillModeCol = typeof BILL_MODE_COLS[number];
export const singleModeCol = (raw: string): BillModeCol | null => {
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

/** Operational-night start (12:00 PM noon IST = 06:30 UTC) for YYYY-MM-DD.
 *  Same boundary as Door reports / getOperationalNightStr (aligned 2026-07-16). */
export const gstNightStartMsOf = (ymd: string) => Date.parse(`${ymd}T06:30:00Z`);

export const r2 = (n: number) => Math.round(n * 100) / 100; // 2-decimal rupees

// GST back-calculation — must mirror the bill engine (computeHodBreakdown):
//   gstBase = (food + non-alcoholic) + serviceCharge   ← alcohol is EXEMPT,
//   but service charge IS taxed. GST = gstBase × 5% (CGST 2.5 + SGST 2.5).
// So the value GST was actually charged on = (CGST+SGST)/5% = gstBase, and
// that is the legal "Taxable Value @5%" for GSTR (it already includes SC).
// The alcohol/exempt supply = net item value − the taxable food/soft items
//   = (subtotal − discount) − (gstBase − serviceCharge).
// These columns reconcile exactly:
//   Taxable@5% + Exempt + CGST + SGST + RoundOff = Invoice Total.
export const gstBreakup = (b: { subtotal: number; discount: number; serviceCharge: number; cgst: number; sgst: number }) => {
  const gst = (b.cgst || 0) + (b.sgst || 0);
  const taxableValue = gst > 0 ? r2(gst / 0.05) : 0;          // = gstBase (incl. SC)
  const net = Math.max(0, (b.subtotal || 0) - (b.discount || 0));
  const taxableItemsExclSc = Math.max(0, taxableValue - (b.serviceCharge || 0));
  const exempt = Math.max(0, r2(net - taxableItemsExclSc));   // alcohol / non-GST supply
  return { gst, taxableValue, exempt };
};

// De-duplicate reprints: a bill ref prints "REF-1" (original) and "REF-2"
// (reprint, often after a discount). For GST the FINAL print of each ref is
// the real invoice. Group by ref base (strip trailing -N).
export const baseRef = (bn: string) => bn.replace(/-\d+$/, "");
// Operational-night string (NOON IST boundary — same rule as
// getOperationalNightStr(), aligned 2026-07-16) but for an arbitrary bill
// time, so a reprint at 23:59 and 00:05 of the SAME club night share a key
// and merge. Also keys the NC cross-reference, which was ALREADY noon-based.
export const opNight = (at: string) =>
  new Date(new Date(at).getTime() - 12 * 60 * 60 * 1000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export type CoverPayInfo = {
  barWalletSpend: number; directByMethod: Record<string, number>;
  /** 🆕 2026-07-22 (owner: "Amount Redeemed vs Prepaid daily gap — give a
   *  permanent solution") — reconciliation context so the CSV can BRIDGE the
   *  physical wallet flow (activated − balance = the Door "Amount Redeemed"
   *  tile) to the invoiced Prepaid column, per cover. Display-only. */
  activated: number; balance: number; tableRedeemed: number; name: string;
};

/** 🆕 2026-07-15 (CA reconciliation) — fetch the range's HODENT covers and build
 *  the Prepaid-cap map: each bill's inferred Prepaid is capped at the cover's
 *  ACTUAL bar-wallet spend; the residual reallocates to the cover's *_direct
 *  tenders. FAIL-OPEN: any fetch error → empty map → old inference, unchanged. */
/** 🆕 2026-07-16 — optional diagnostics collector so a silently-failed cover
 *  fetch (fail-open → uncapped Prepaid) becomes VISIBLE in the CSV instead of
 *  producing mystery numbers. Display-only; never changes any amount. */
export type PrepaidCapDiag = { coversLoaded: number; fetchError: string; cappedBills: number; droppedTotal: number; fromCache: boolean; overTenderBills: number; overTenderTrimmed: number };
export const newPrepaidCapDiag = (): PrepaidCapDiag => ({ coversLoaded: 0, fetchError: "", cappedBills: 0, droppedTotal: 0, fromCache: false, overTenderBills: 0, overTenderTrimmed: 0 });

export async function buildCoverPayMap(fromYmd: string, toYmd: string, diag?: PrepaidCapDiag): Promise<Map<string, CoverPayInfo>> {
  const coverPayByRef = new Map<string, CoverPayInfo>();
  try {
    // 🆕 2026-07-16 — MUST be a SERVER read. The POS enables IndexedDB offline
    // persistence, and on a stalled/flaky connection getDocs() can resolve from
    // the LOCAL CACHE with a partial cover set (observed live: 127 of 442
    // covers → the 3 wallet bills that needed capping were missing → Prepaid
    // silently uncapped). getDocsFromServer() bypasses the cache entirely; if
    // the server is unreachable it THROWS into the fail-open catch below (old
    // inference, visible in the diagnostics line) instead of quietly using
    // stale data.
    const csnap = await getDocsFromServer(query(
      collection(db, "covers"),
      where("date", ">=", fromYmd), where("date", "<=", toYmd),
    ));
    if (diag) diag.fromCache = csnap.metadata.fromCache;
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
      const prev = coverPayByRef.get(ref) ||
        { barWalletSpend: 0, directByMethod: {}, activated: 0, balance: 0, tableRedeemed: 0, name: "" };
      prev.barWalletSpend += Math.max(0, used - tableRedeemed);
      prev.activated += Number(c.coverActivated) || 0;
      prev.balance += Number(c.coverBalance) || 0;
      prev.tableRedeemed += tableRedeemed;
      if (!prev.name) prev.name = String(c.name || c.customerName || "");
      for (const [k, v] of Object.entries(directByMethod)) {
        prev.directByMethod[k] = (prev.directByMethod[k] || 0) + v;
      }
      coverPayByRef.set(ref, prev);
    });
    if (diag) diag.coversLoaded = coverPayByRef.size;
  } catch (e) {
    // fail-open — inference proceeds uncapped exactly as before
    if (diag) diag.fetchError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  }
  return coverPayByRef;
}

// ─────────────────────────────────────────────────────────────────────────────
// 🆕 2026-07-16 (CA: "Unknown (check records)" rows) — SETTLED-PAY FALLBACK.
// A captain can PRINT BILL before the guest pays; if no payment receipt is
// reprinted after settling, the print log entry (which feeds this register)
// carries NO paymentMethod and NO tenders → the Payment column said
// "Unknown (check records)" even though the settle DID record the mode on the
// tableReservations/tableHistory doc. This map lets the register fall back to
// that settled record. FAIL-OPEN: any fetch error → empty map → old labels.
// Mode-column split only — invoice totals / GST / taxable are untouched.
// ─────────────────────────────────────────────────────────────────────────────
export type SettledPayInfo = {
  paymentMode: string;
  splits?: Array<{ method?: string; amount?: number }>;
  /** 🆕 2026-07-20 — amountPaid on the settle record, so broad (table-keyed)
   *  heals can verify the settle actually belongs to THIS bill. */
  amount?: number;
};

export type SettledPayLookup = { map: Map<string, SettledPayInfo>; voided: Set<string> };

/** Fetch the range's SETTLED table records (live + released archive) and key
 *  them by GST invoice number (primary) and table|night (secondary, only when
 *  unambiguous — two settles on the same table+night drop the secondary key
 *  rather than risk labelling a bill with the wrong guest's mode).
 *  ALSO collects VOIDED bills (status:"voided" — printed then voided, no money
 *  ever collected) so the register can DROP their payment-less prints entirely
 *  instead of labelling them "Unknown (check records)". */
export async function buildSettledPayMap(fromYmd: string, toYmd: string): Promise<SettledPayLookup> {
  const map = new Map<string, SettledPayInfo>();
  const ambiguous = new Set<string>();
  const voided = new Set<string>();
  // Amount keys seen on ANY paid (non-voided) record — used to POISON voided
  // amount keys: if a real paid bill shares table+night+₹ with a voided one,
  // the amount key must never be allowed to drop the paid bill's print.
  const paidAmtKeys = new Set<string>();
  // Deterministic conflict handling for invoice keys: the two collections are
  // fetched in parallel, so if the SAME invoice number shows up twice with a
  // DIFFERENT recorded mode (archive drift / manual correction edge case) we
  // must not let last-write-wins pick one at random — the key is poisoned and
  // that invoice stays "Unknown (check records)" (the honest answer).
  const sameInfo = (a: SettledPayInfo, b: SettledPayInfo) =>
    a.paymentMode.toLowerCase() === b.paymentMode.toLowerCase() &&
    JSON.stringify(a.splits || []) === JSON.stringify(b.splits || []) &&
    (a.amount || 0) === (b.amount || 0);
  const setInv = (key: string, info: SettledPayInfo) => {
    if (ambiguous.has(key)) return;
    const ex = map.get(key);
    if (ex && !sameInfo(ex, info)) { map.delete(key); ambiguous.add(key); return; }
    map.set(key, info);
  };
  const nights = ymdList(fromYmd, toYmd);
  await Promise.all(nights.flatMap((night) =>
    (["tableReservations", "tableHistory"] as const).map(async (col) => {
      try {
        // Server read — same offline-cache caution as buildCoverPayMap.
        const snap = await getDocsFromServer(query(collection(db, col), where("date", "==", night)));
        snap.forEach((d) => {
          const r = d.data() as Record<string, unknown>;
          // 🆕 voided bills (2026-07-16): the pre-void PRINT BILL stays in the
          // print log with no payment — collect keys so the register can drop
          // those rows (a voided bill is not a sale). Keys mirror the healing
          // lookup: invoice number + table|night|₹ (voidedBillTotal).
          if (String(r.status || "").toLowerCase() === "voided") {
            const vInv = String(r.invoiceNumber || r.billNumber || "").trim();
            if (vInv) { voided.add(`inv|${vInv}`); voided.add(`inv|${baseRef(vInv)}`); }
            const vAmt = Math.round(Number(r.voidedBillTotal) || 0);
            if (vAmt > 0) voided.add(`amt|${String(r.tableId || "").toUpperCase()}|${night}|${vAmt}`);
            return;
          }
          if (String(r.paymentStatus || "").toLowerCase() !== "paid") return;
          {
            const pAmt = Math.round(Number(r.amountPaid) || 0);
            if (pAmt > 0) paidAmtKeys.add(`amt|${String(r.tableId || "").toUpperCase()}|${night}|${pAmt}`);
          }
          if (r.complimentary || r.movedToBillDue || r.ownerTab) return;
          const mode = String(r.paymentMode || "").trim();
          if (!mode) return;
          const info: SettledPayInfo = {
            paymentMode: mode,
            ...(Array.isArray(r.paymentSplits) && r.paymentSplits.length
              ? { splits: r.paymentSplits as Array<{ method?: string; amount?: number }> } : {}),
            ...(Number(r.amountPaid) > 0 ? { amount: Math.round(Number(r.amountPaid)) } : {}),
          };
          const inv = String(r.invoiceNumber || r.billNumber || "").trim();
          if (inv) {
            setInv(`inv|${inv}`, info);
            setInv(`inv|${baseRef(inv)}`, info);
          }
          // 🆕 amount-keyed match (table + night + exact ₹ paid) — settles that
          // lack an invoiceNumber can still be matched SAFELY: the key only
          // survives if exactly ONE settle on that table that night was for
          // that exact amount (same poisoning rule as the other keys).
          const amt = Math.round(Number(r.amountPaid) || 0);
          if (amt > 0) {
            setInv(`amt|${String(r.tableId || "").toUpperCase()}|${night}|${amt}`, info);
          }
          const tKey = `tbl|${String(r.tableId || "").toUpperCase()}|${night}`;
          if (ambiguous.has(tKey)) return;
          if (map.has(tKey)) { map.delete(tKey); ambiguous.add(tKey); return; }
          map.set(tKey, info);
        });
      } catch { /* fail-open — this collection/night just contributes nothing */ }
    })
  ));
  // Poison voided amount keys that collide with a PAID bill's amount on the
  // same table+night — an ambiguous amount can never drop a register row.
  for (const k of paidAmtKeys) voided.delete(k);
  return { map, voided };
}

/** Remove register rows for VOIDED bills. Safety gate: only rows that STILL
 *  have no payment info after the settled-pay healing pass are eligible — a
 *  row with a recorded/healed mode is real money and is NEVER dropped, even if
 *  an amount key collides. Runs in place; returns how many rows were dropped. */
export function dropVoidedBills(invoices: RangeBillRow[], voided: Set<string>): number {
  if (voided.size === 0) return 0;
  let dropped = 0;
  for (let i = invoices.length - 1; i >= 0; i--) {
    const b = invoices[i];
    if (b.paymentMethod || (b.tenders && b.tenders.length > 0)) continue;
    const inv = b.billNumber || "";
    const hit =
      (inv && (voided.has(`inv|${inv}`) || voided.has(`inv|${baseRef(inv)}`))) ||
      voided.has(`amt|${(b.tableId || "").toUpperCase()}|${opNight(b.at)}|${Math.round(b.total || 0)}`);
    if (!hit) continue;
    invoices.splice(i, 1);
    dropped++;
  }
  return dropped;
}

/** Enrich final invoices that have NO recorded payment info with the settled
 *  table record's mode (splits become tenders so the mode COLUMNS bucket
 *  correctly, not just the label). Runs AFTER buildGstInvoices on purpose —
 *  the NC cross-reference (which is gated on "no recorded tender") must see
 *  the raw print data, not the enriched rows. Returns how many rows healed. */
export function applySettledPayFallback(invoices: RangeBillRow[], settled: Map<string, SettledPayInfo>): number {
  if (settled.size === 0) return 0;
  let healed = 0;
  for (let i = 0; i < invoices.length; i++) {
    const b = invoices[i];
    if (b.tenders && b.tenders.length > 0) continue;
    // 🆕 2026-07-20 (Jul-19 accountant bug, HOD26274330) — a row stamped with a
    // MULTI-mode label ("Wallet (prepaid) + UPI") but NO per-method split used
    // to be skipped here (it "had" a paymentMethod), yet singleModeCol can't
    // bucket a composite label → every mode column stayed BLANK. Such rows are
    // now healable too: the split comes from the settle record, but ONLY when
    // that record's split sums to this bill's total (±₹2) — a whole-payment
    // split from a multi-round session must never land on a small round bill.
    const compositeLabelNoSplit = !!b.paymentMethod && singleModeCol(b.paymentMethod) === null;
    if (b.paymentMethod && !compositeLabelNoSplit) continue;
    const inv = b.billNumber || "";
    const tbl = (b.tableId || "").toUpperCase();
    const night = opNight(b.at);
    let hit =
      (inv && (settled.get(`inv|${inv}`) || settled.get(`inv|${baseRef(inv)}`))) ||
      settled.get(`amt|${tbl}|${night}|${Math.round(b.total || 0)}`);
    if (!hit) {
      // 🆕 2026-07-20 (Jul-19 accountant bug, HOD26274859 root cause) — the
      // broad table|night key is only trusted when the settle's amountPaid
      // matches THIS bill (±₹2). Proxy/round tables print several bills per
      // night against ONE settle record; without this check the whole-session
      // payment (Cash 1000 + UPI 59) was copied onto a ₹39 round print.
      const t = settled.get(`tbl|${tbl}|${night}`);
      if (t && t.amount !== undefined && Math.abs(t.amount - (b.total || 0)) <= 2) hit = t;
    }
    if (!hit) continue;
    const tenders = (hit.splits || [])
      .map((s) => ({ method: String(s.method || ""), amount: Number(s.amount) || 0 }))
      .filter((t) => t.method && t.amount > 0);
    if (compositeLabelNoSplit) {
      // Composite-label rows keep their own (truthful) stamped label; only the
      // split is borrowed, and only when it matches this bill's total.
      const splitSum = tenders.reduce((s, t) => s + t.amount, 0);
      if (!tenders.length || Math.abs(splitSum - (b.total || 0)) > 2) continue;
      invoices[i] = { ...b, tenders };
    } else {
      invoices[i] = {
        ...b,
        paymentMethod: hit.paymentMode,
        ...(tenders.length ? { tenders } : {}),
      };
    }
    healed++;
  }
  return healed;
}

/** The reprint-dedup + NC-exclusion pipeline (Steps 1–3), extracted verbatim.
 *  Returns the FINAL invoices (sorted by time) plus the exclusion counters the
 *  GST report footnotes use. */
export function buildGstInvoices(bills: RangeBillRow[], ncRows: BillDueDoc[]): {
  invoices: RangeBillRow[]; reprintCount: number; ncCrossRefCount: number;
} {
  const finalByRef = new Map<string, RangeBillRow>();
  // 🆕 2026-07-22 (owner: HOD26273121 double-count) — bill numbers that appear
  // on at least one ORIGINAL (non-duplicate) print in this input set. A row
  // flagged isDuplicate whose bill number has NO original here is a reprint of
  // an invoice that belongs to ANOTHER night (Captain "PRINT SETTLED BILL
  // (DUPLICATE)" via the past-night picker) — it must never become its own
  // register row. Same-night duplicates keep collapsing onto their original
  // via the key map below, so this only removes cross-night strays.
  // Membership uses the SAME identity as the dedupe key below: full bill
  // number for roundBill rows (each serial is its own invoice), baseRef for
  // legacy rows (HODENT<ref>-1 original + <ref>-2 reprint are one invoice —
  // exact-match here would wrongly drop a legacy pair whose winner is the -2).
  const _origId = (b: RangeBillRow) =>
    (b as { roundBill?: boolean }).roundBill ? b.billNumber : baseRef(b.billNumber);
  const originalBillNos = new Set<string>();
  for (const b of bills) {
    if (!b.isDuplicate && b.billNumber) originalBillNos.add(_origId(b));
  }
  for (const b of bills) {
    const night = opNight(b.at);
    // 🆕 2026-07-16 (CASH & CARRY v2) — roundBill rows are TRUE per-round
    // invoices, each with its own fresh serial: dedup on the FULL bill number
    // (baseRef would collapse legacy HODENT<ref>-N siblings; round bills all
    // carry distinct HODxxxx serials so each stays its own GST invoice).
    // 🆕 2026-07-26 (owner: HOD26276517 counted twice, ₹2,378 Prepaid gap) —
    // tableId REMOVED from the dedupe identity. Bill serials are globally
    // unique, but a party that MOVES TABLES between the original print and a
    // reprint (Proxy-7-DN → FD1) used to produce two register rows for the
    // same invoice because the old key was `${ref}|${tableId}|${night}`.
    // Same serial + same club night = same invoice, whatever table printed it.
    // Rows with no bill number keep the table+timestamp fallback key.
    const key = b.billNumber
      ? ((b as { roundBill?: boolean }).roundBill
          ? `RB|${b.billNumber}|${night}`
          : `${baseRef(b.billNumber)}|${night}`)
      : `__${b.tableId}__${b.at}`;
    const ex = finalByRef.get(key);
    if (!ex || b.at > ex.at) {
      // 🛡 2026-07-09 — preserve the settled entry's paymentMethod on duplicate
      // reprints (reprints land with the UI-default "cash"; settlement is
      // immutable after the fact; only the paper copy is re-issued).
      const inheritedPm = (b.isDuplicate && ex?.paymentMethod && !b.paymentMethod)
        ? ex.paymentMethod
        : b.paymentMethod;
      // 🆕 2026-07-16 — inherit the per-tender split the same way: reprints
      // never carry `tenders`, so without this a reprinted settle bill lost
      // its WALLET/CASH/UPI amounts and fell into "Other / unallocated" in
      // the payment-mode columns (money never lost — just unbucketed).
      const inheritedTenders = (ex?.tenders && ex.tenders.length > 0 && (!b.tenders || b.tenders.length === 0))
        ? ex.tenders
        : b.tenders;
      finalByRef.set(key, { ...b, paymentMethod: inheritedPm, tenders: inheritedTenders });
    }
  }

  // 🆕 2026-07-22 — drop CROSS-NIGHT reprint strays: a winning row that is
  // flagged DUPLICATE and whose bill number has no original print anywhere in
  // this set is a paper copy of an invoice already registered under another
  // night. Counting it would file the same GST serial twice (HOD26273121:
  // ₹6,510 real bill on Jul 17, reprinted Jul 21 → phantom ₹2,510 row).
  for (const [key, b] of finalByRef.entries()) {
    if (b.isDuplicate && b.billNumber && !originalBillNos.has(_origId(b))) {
      finalByRef.delete(key);
    }
  }

  // 🆕 2026-07-31 (CA: "688718-1 Unknown payment") — drop SUPERSEDED
  // FALLBACK-SERIAL prints. When the invoice-number allocation times out at
  // print time (slow venue WiFi), the paper falls back to the legacy
  // "<bookingRef>-N" number. If the SAME table + night + guest later gets a
  // REAL HOD-serial invoice (the settle print), that later bill IS the tax
  // invoice — the earlier ref-N paper is just an interim print of the same
  // tab (possibly with since-voided items) and must not become its own
  // register row (it double-counts AND shows "Unknown (check records)").
  // SAFE: a ref-N print with NO later HOD-serial sibling stays in the
  // register — better an unlabelled invoice than silently dropped revenue.
  const isRealSerial = (bn: string) => /^HOD\d/.test(bn || "");
  // Candidate = the EXACT fallback format only: "<ref>-N" (ref + print index),
  // and never a HODENT-prefixed legacy serial (those are real old invoices).
  const isFallbackSerial = (bn: string) =>
    /-\d+$/.test(bn || "") && !/^HOD/i.test(bn || "");
  const _custKey = (s: string) => (s || "").trim().toLowerCase();
  const _lineKeys = (b: RangeBillRow) =>
    new Set((b.items || []).map((it) => `${(it.n || "").trim().toLowerCase()}|${it.p}`));
  for (const [key, b] of finalByRef.entries()) {
    if (!b.billNumber || !isFallbackSerial(b.billNumber)) continue;
    if ((b as { roundBill?: boolean }).roundBill || b.prePayment) continue;
    const cust = _custKey(b.customerName);
    if (!cust) continue; // blank guest name → never infer supersession
    const night = opNight(b.at);
    const myLines = _lineKeys(b);
    for (const other of finalByRef.values()) {
      if (other === b || !isRealSerial(other.billNumber)) continue;
      if (opNight(other.at) !== night) continue;
      if (other.tableId !== b.tableId) continue;
      if (_custKey(other.customerName) !== cust) continue;
      if (other.at <= b.at) continue; // the real invoice must be the LATER print
      // Stronger identity signal: the real invoice must share at least half of
      // the interim print's item lines (same dish + same price) — a genuine
      // SECOND bill for the same guest re-using the table won't.
      if (myLines.size > 0) {
        const otherLines = _lineKeys(other);
        let hit = 0;
        for (const k of myLines) if (otherLines.has(k)) hit++;
        if (hit * 2 < myLines.size) continue;
      }
      finalByRef.delete(key);
      break;
    }
  }

  // ── SECONDARY PASS: remove NC/comp/owners/ladies from GST register ──────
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
  }

  // Step 2 — exclude any remaining NC/comp/ladies/owners entries.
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
  // 🆕 2026-07-16 v2 (CA, owner-confirmed) — every NC bar BILL DUE punch is
  // now a REAL per-round GST invoice with its own fresh sequential HOD serial
  // (round-only doctrine); the later settlement records the payment only and
  // prints nothing. So: NC "BILL DUE" rows WITH a real HOD serial STAY in the
  // register; only serialless legacy interim slips (pre-flip punches, whose
  // sale enters via the settle receipt instead) are dropped.
  // SCOPE: tableId "NC" ONLY — Captain Mode also prints legitimate settled
  // table invoices with pm "BILL DUE" (real table, resolveTableInvoiceNumber
  // serial); those MUST stay in the register.
  for (const [key, b] of finalByRef.entries()) {
    if (
      (b.tableId || "").toUpperCase() === "NC" &&
      (b.paymentMethod || "").toLowerCase().replace(/[\s_-]/g, "") === "billdue" &&
      !(b.billNumber || "").toUpperCase().startsWith("HOD")
    ) finalByRef.delete(key);
  }
  // Also exclude any ₹0 bill (nothing collected, no GST due).
  for (const [key, b] of finalByRef.entries()) {
    if ((b.total || 0) <= 0) finalByRef.delete(key);
  }
  // Defence-in-depth: any bill from the NC bar tab (tableId = "NC") that has
  // zero GST is a comp / ladies / owner bill regardless of paymentMethod string.
  // 🆕 2026-07-16 (CA) — EXCEPT bills carrying a REAL GST serial (HOD…): a
  // settled BILL DUE tab that happens to be all-alcohol (GST-exempt → cgst 0)
  // is still a numbered tax invoice with real money — never drop it.
  for (const [key, b] of finalByRef.entries()) {
    if (
      (b.tableId || "").toUpperCase() === "NC" &&
      (b.cgst || 0) === 0 && (b.sgst || 0) === 0 &&
      !(b.billNumber || "").toUpperCase().startsWith("HOD")
    ) finalByRef.delete(key);
  }

  // 🆕 2026-07-12 — Step 3: NC CROSS-REFERENCE (printed bill, comped later).
  // FAIL-SAFE: only bills with NO recorded tender are eligible.
  const normName = (s: string) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const ncNightNames = new Set<string>();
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
    // MONEY-SAFETY GATE: a bill with real money recorded is NEVER dropped.
    const hasTender = Boolean(b.paymentMethod) || (b.tenders && b.tenders.length > 0);
    if (hasTender) continue;
    const inv = b.billNumber || "";
    if (inv && (ncSourceInvoices.has(inv) || ncSourceInvoices.has(baseRef(inv)))) {
      finalByRef.delete(key);
      ncCrossRefCount++;
      continue;
    }
    const nm = normName(b.customerName);
    if (nm && ncNightNames.has(`${opNight(b.at)}|${nm}`)) {
      finalByRef.delete(key);
      ncCrossRefCount++;
    }
  }

  const invoices = Array.from(finalByRef.values()).sort((a, b) => (a.at > b.at ? 1 : -1));
  const reprintCount = bills.length - invoices.length;
  return { invoices, reprintCount, ncCrossRefCount };
}

export const emptyModes = (): Record<BillModeCol, number> =>
  Object.fromEntries(BILL_MODE_COLS.map((k) => [k, 0])) as Record<BillModeCol, number>;

/** Fills per-mode amounts for one bill. For wallet covers (HODENT* tableId),
 *  the cover-balance portion = total − sum(tenders) is added to Prepaid,
 *  capped (2026-07-15) at the cover's ACTUAL bar-wallet spend with the residual
 *  reallocated to the cover's *_direct tenders. */
export function makeFillModeAmts(coverPayByRef: Map<string, CoverPayInfo>, diag?: PrepaidCapDiag) {
  // 🆕 2026-07-16 — RUNNING BUDGET (multi-bill covers). The 2026-07-15 cap
  // checked each bill against the cover's FULL bar-wallet spend, so a cover
  // that paid several bar bills could be credited more Prepaid than it ever
  // spent (e.g. two bills each individually ≤ the budget). Fix: the budget is
  // a per-cover RUNNING balance consumed in bill-time order — stamped WALLET
  // tenders consume it too, and inferred Prepaid is capped at what REMAINS.
  // Because the same closure instance is called repeatedly over the same
  // sorted invoice list (GST summary, CSV register rows, per-night summaries),
  // each bill's allocation is MEMOIZED on first sight: repeat calls return the
  // identical result without touching the budget again.
  const remaining = new Map<string, { barWalletSpend: number; directByMethod: Record<string, number> }>();
  const getRemaining = (ref: string) => {
    let rem = remaining.get(ref);
    if (!rem) {
      const src = coverPayByRef.get(ref);
      if (!src) return undefined;
      rem = { barWalletSpend: src.barWalletSpend, directByMethod: { ...src.directByMethod } };
      remaining.set(ref, rem);
    }
    return rem;
  };
  const memo = new Map<string, { modeAmts: Record<BillModeCol, number>; walletAdded: number }>();
  // 🆕 2026-07-22 (permanent Amount-Redeemed-vs-Prepaid reconciliation) —
  // per-cover Prepaid ACTUALLY invoiced by this run (stamped-allowed + inferred
  // wallet). Updated only on the first (non-memoized) computation of each bill,
  // so repeat passes over the same rows never double-count. Display-only.
  const consumedByRef = new Map<string, number>();
  const bump = (ref: string, amt: number) => {
    if (amt > 0) consumedByRef.set(ref, r2((consumedByRef.get(ref) || 0) + amt));
  };
  const fn = (b: RangeBillRow): { modeAmts: Record<BillModeCol, number>; walletAdded: number } => {
    const memoKey = `${b.billNumber || ""}|${b.tableId || ""}|${b.at || ""}|${b.total}`;
    const hit = memo.get(memoKey);
    if (hit) return { modeAmts: { ...hit.modeAmts }, walletAdded: hit.walletAdded };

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
      const rem = getRemaining((b.tableId || "").toUpperCase());
      // 🆕 2026-07-16 — stamped WALLET tenders are ALSO capped at the cover's
      // remaining running budget. Cumulative bar bills stamp the FULL wallet
      // amount even when part of it was already invoiced elsewhere (an interim
      // wallet bill print, or a table-redemption credited on the table's own
      // bill) — without the cap those rupees are counted as Prepaid twice.
      // The capped excess is DROPPED from the mode columns (never reallocated
      // to Cash/UPI/Card: it is not fresh money — it already sits in another
      // bill's columns). No cover record (fail-open) → stamped value untouched.
      const stampedPrepaid = modeAmts["Prepaid"] || 0;
      let stampedDropped = 0;
      if (rem && stampedPrepaid > 0) {
        const allowed = Math.min(stampedPrepaid, r2(Math.max(0, rem.barWalletSpend)));
        if (allowed < stampedPrepaid) {
          modeAmts["Prepaid"] = allowed;
          stampedDropped = r2(stampedPrepaid - allowed);
          if (diag) { diag.cappedBills += 1; diag.droppedTotal = r2(diag.droppedTotal + stampedDropped); }
        }
        rem.barWalletSpend = r2(Math.max(0, rem.barWalletSpend - allowed));
        bump((b.tableId || "").toUpperCase(), allowed);
      }
      // NOTE: the dropped stamped excess is added back into tenderedSum so the
      // inference below cannot "rediscover" the same rupees as a wallet portion.
      const tenderedSum = BILL_MODE_COLS.reduce((s, c) => s + (modeAmts[c] || 0), 0) + stampedDropped;
      const walletPortion = Math.round((b.total - tenderedSum) * 100) / 100;
      if (walletPortion > 0.5) {
        let wallet = walletPortion;
        if (rem) {
          wallet = Math.min(wallet, r2(Math.max(0, rem.barWalletSpend)));
          let residual = r2(walletPortion - wallet);
          if (residual > 0.5) {
            const methodCol: Array<[string, BillModeCol]> = [["cash", "Cash"], ["upi", "UPI"], ["card", "Card"]];
            for (const [meth, col] of methodCol) {
              if (residual <= 0.5) break;
              const already = modeAmts[col] || 0;
              const avail = Math.max(0, (rem.directByMethod[meth] || 0) - already);
              const take = Math.min(avail, residual);
              if (take > 0.5) {
                modeAmts[col] = r2(already + take);
                rem.directByMethod[meth] = r2(Math.max(0, (rem.directByMethod[meth] || 0) - take));
                residual = r2(residual - take);
              }
            }
            // 🆕 2026-07-16 v3 — THE ACTUAL Jul-15 BUG: this used to be
            // `wallet += residual` (add the unallocatable residual back into
            // Prepaid so the row sums to the invoice total) — which silently
            // UNDID the running-budget cap whenever the cover's direct-tender
            // pool couldn't absorb the excess. Reproduced live to the rupee on
            // 2026-07-15 (924+576→1500, 444+596→1040, 498+463→961 = the exact
            // uncapped CSV values, with "capped: 0" because only the stamped
            // path counted). Same doctrine as the stamped-tender cap: rupees
            // beyond the cover's budget that no recorded fresh tender explains
            // are ALREADY invoiced in another bill's columns — DROP them
            // (columns may sum below the invoice total; grand totals are
            // computed from invoice amounts, never from mode columns).
            if (residual > 0.5 && diag) { diag.cappedBills += 1; diag.droppedTotal = r2(diag.droppedTotal + residual); }
          }
          rem.barWalletSpend = r2(Math.max(0, rem.barWalletSpend - wallet));
          bump((b.tableId || "").toUpperCase(), wallet);
        }
        if (wallet > 0.5) {
          modeAmts["Prepaid"] = r2((modeAmts["Prepaid"] || 0) + wallet);
          walletAdded = wallet;
        }
      }
    }
    // 🆕 2026-07-20 (Jul-19 accountant bug, HOD26274859) — OVER-TENDER CLAMP.
    // Per-round bills sometimes carry the guest's WHOLE session payment as
    // stamped splits (Cash 1000 + UPI 59 on a ₹39 round bill): the mode
    // columns then claim far more than the invoice ever billed. If the columns
    // sum to MORE than the invoice total (+₹1 rounding tolerance), scale every
    // column proportionally so they sum to the total — the excess rupees are
    // real money but belong to OTHER bills' columns, never this row's.
    // (Grand totals always come from invoice amounts, never mode columns.)
    // HODENT wallet-cover rows are EXCLUDED: their Prepaid is already capped by
    // the running budget above, and rescaling here AFTER the budget was
    // consumed would desync `rem` from the memoized output (later bills of the
    // same cover would see a depleted budget for rupees this row no longer
    // displays). Non-cover rows never touch the budget, so the clamp is safe.
    if (!isWalletCover) {
      const colsSum = BILL_MODE_COLS.reduce((s, c) => s + (modeAmts[c] || 0), 0);
      if (colsSum > (b.total || 0) + 1 && colsSum > 0) {
        const scale = (b.total || 0) / colsSum;
        for (const c of BILL_MODE_COLS) if (modeAmts[c]) modeAmts[c] = r2(modeAmts[c] * scale);
        walletAdded = Math.min(walletAdded, modeAmts["Prepaid"] || 0);
        if (diag) {
          diag.overTenderBills += 1;
          diag.overTenderTrimmed = r2(diag.overTenderTrimmed + (colsSum - (b.total || 0)));
        }
      }
    }
    memo.set(memoKey, { modeAmts: { ...modeAmts }, walletAdded });
    return { modeAmts, walletAdded };
  };
  // Expose the per-cover consumed-Prepaid ledger for the CSV reconciliation
  // section (read AFTER all register rows have been generated).
  return Object.assign(fn, { consumedByRef });
}

export interface GstSummary {
  subtotal: number; discount: number; sc: number;
  cgst: number; sgst: number; taxable: number; exempt: number;
  roundOff: number; total: number; byMode: Record<BillModeCol, number>;
}

/** The GST SUMMARY reducer, extracted verbatim (same rounding, same order). */
export function summarizeGstInvoices(
  invoices: RangeBillRow[],
  fillModeAmts: (b: RangeBillRow) => { modeAmts: Record<BillModeCol, number>; walletAdded: number },
): GstSummary {
  return invoices.reduce((a, b) => {
    const g = gstBreakup(b);
    a.subtotal += b.subtotal; a.discount += b.discount; a.sc += b.serviceCharge;
    a.cgst += b.cgst; a.sgst += b.sgst; a.taxable += g.taxableValue; a.exempt += g.exempt;
    a.roundOff += b.roundOff; a.total += b.total;
    const { modeAmts } = fillModeAmts(b);
    for (const col of BILL_MODE_COLS) {
      a.byMode[col] = (a.byMode[col] || 0) + (modeAmts[col] || 0);
    }
    return a;
  }, { subtotal: 0, discount: 0, sc: 0, cgst: 0, sgst: 0, taxable: 0, exempt: 0, roundOff: 0, total: 0, byMode: emptyModes() } as GstSummary);
}

export interface GstRangeResult {
  invoices: RangeBillRow[];
  kots: RangeKotRow[];
  ncRows: BillDueDoc[];
  sum: GstSummary;
  reprintCount: number;
  ncCrossRefCount: number;
  fillModeAmts: (b: RangeBillRow) => { modeAmts: Record<BillModeCol, number>; walletAdded: number };
}

// ─────────────────────────────────────────────────────────────────────────────
// 🗂 PER-NIGHT SUMMARIES + LAZY NIGHT CACHE (2026-07-16, owner: "make it load
// in a second"). One tiny doc per CLOSED club night at gst_night_summaries/
// {night} holding that night's GST summary (sum + byMode + food/drink +
// invoice count). Tonight (and any future night) is ALWAYS computed live.
// Cache is an accelerator only: read/write failures fall back to the live
// range compute — numbers can never be wrong because of the cache, and
// GST_NIGHT_SCHEMA bumps invalidate every stale doc when the math changes.
// ─────────────────────────────────────────────────────────────────────────────
export const GST_NIGHT_SCHEMA = 17; // 17 = superseded fallback-serial prints dropped: a "<ref>-N" print (serial allocation timed out) whose table+night+guest later got a REAL HOD-serial settle invoice is an interim paper, not its own register row (688718-1 "Unknown" + double-count vs HOD26278363, 2026-07-31); 16 = tableId dropped from the reprint-dedupe identity: same bill serial + same club night = ONE invoice even when the party moved tables between prints (HOD26276517 Proxy-7-DN → FD1 double-counted ₹2,378 Prepaid, 2026-07-26); 15 = cross-night reprint strays dropped: a DUPLICATE-flagged row whose bill number has no original print in the set is a paper copy of another night's invoice, never its own register row (HOD26273121 Jul-17 bill reprinted Jul-21, 2026-07-22); 14 = table-keyed settled-pay heals require amountPaid to match the bill ±₹2 + belt-and-braces split guard (2026-07-20 v2); 13 = Jul-19 accountant fixes: composite-label rows with no split healed from settle records (sum-matched ±₹2), over-tender clamp scales mode columns down to the invoice total, table-keyed heals require amountPaid to match the bill ±₹2 (multi-print proxy tables were inheriting the whole-session payment) (2026-07-20); 12 = VOIDED bills dropped from the register (printed-then-voided prints with no payment info removed after healing pass, 2026-07-16); 11 = settled-pay fallback adds SAFE amount-keyed match (table+night+exact ₹ paid, poisoned on duplicates) for settles lacking an invoiceNumber (2026-07-16); 10 = settled-pay fallback: printed-only bills inherit the settled table record's payment mode/splits ("Unknown (check records)" only when genuinely no record anywhere, 2026-07-16); 9 = BILL DUE flip: every NC punch is a real per-round HOD-serial invoice and STAYS in the register; only serialless legacy slips dropped; settle prints nothing (2026-07-16); 8 = BILL DUE round prints dropped from the register (settle receipt is THE invoice, real GST serial; HOD-serial NC bills survive the zero-GST drop) (2026-07-16); 7 = CASH & CARRY v2 — roundBill rows dedup on FULL bill number, one GST invoice per round (2026-07-16); 6 = inference residual DROPPED not re-added to Prepaid (the actual Jul-15 uncapped-Prepaid bug, 2026-07-16); 5 = covers fetched via getDocsFromServer (invalidates summaries possibly computed from a PARTIAL offline-cache cover set, 2026-07-16); 4 = stamped WALLET tenders capped at running budget (2026-07-16); 3 = running-budget Prepaid cap; 2 = reprint tender inheritance; 1 = initial
const GST_NIGHT_COL = "gst_night_summaries";

export interface GstNightSummary extends GstSummary {
  invoiceCount: number;
  food: number;
  drink: number;
}

export type FoodClassifier = (it: { n: string; t?: string }) => boolean;

const emptyNight = (): GstNightSummary => ({
  subtotal: 0, discount: 0, sc: 0, cgst: 0, sgst: 0, taxable: 0, exempt: 0,
  roundOff: 0, total: 0, byMode: emptyModes(), invoiceCount: 0, food: 0, drink: 0,
});

/** Group final invoices by club night and summarize each with the SAME
 *  reducer + mode-bucketing the range summary uses, plus the food/drink
 *  line-item split (classifier injected — menu lookup lives in the UI). */
export function summarizeGstPerNight(
  invoices: RangeBillRow[],
  fillModeAmts: (b: RangeBillRow) => { modeAmts: Record<BillModeCol, number>; walletAdded: number },
  isFood: FoodClassifier,
): Record<string, GstNightSummary> {
  const perNight: Record<string, GstNightSummary> = {};
  for (const b of invoices) {
    const night = opNight(b.at);
    const n = perNight[night] || (perNight[night] = emptyNight());
    const g = gstBreakup(b);
    n.subtotal += b.subtotal; n.discount += b.discount; n.sc += b.serviceCharge;
    n.cgst += b.cgst; n.sgst += b.sgst; n.taxable += g.taxableValue; n.exempt += g.exempt;
    n.roundOff += b.roundOff; n.total += b.total; n.invoiceCount += 1;
    const { modeAmts } = fillModeAmts(b);
    for (const col of BILL_MODE_COLS) n.byMode[col] = (n.byMode[col] || 0) + (modeAmts[col] || 0);
    for (const it of b.items || []) {
      const line = (it.p || 0) * (it.qty || 0);
      if (isFood({ n: it.n || "", t: it.t })) n.food += line; else n.drink += line;
    }
  }
  return perNight;
}

const addNight = (a: GstNightSummary, b: GstNightSummary) => {
  a.subtotal += b.subtotal; a.discount += b.discount; a.sc += b.sc;
  a.cgst += b.cgst; a.sgst += b.sgst; a.taxable += b.taxable; a.exempt += b.exempt;
  a.roundOff += b.roundOff; a.total += b.total; a.invoiceCount += b.invoiceCount;
  a.food += b.food; a.drink += b.drink;
  for (const col of BILL_MODE_COLS) a.byMode[col] = (a.byMode[col] || 0) + (b.byMode[col] || 0);
};

const ymdList = (fromYmd: string, toYmd: string): string[] => {
  const out: string[] = [];
  const d = new Date(`${fromYmd}T00:00:00Z`);
  const end = new Date(`${toYmd}T00:00:00Z`);
  while (d <= end && out.length < 400) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
};

const parseCachedNight = (data: Record<string, unknown>): GstNightSummary | null => {
  if (Number(data._schema) !== GST_NIGHT_SCHEMA) return null; // stale math → miss
  const n = emptyNight();
  for (const k of ["subtotal", "discount", "sc", "cgst", "sgst", "taxable", "exempt", "roundOff", "total", "invoiceCount", "food", "drink"] as const) {
    n[k] = Number(data[k]) || 0;
  }
  const bm = (data.byMode || {}) as Record<string, unknown>;
  for (const col of BILL_MODE_COLS) n.byMode[col] = Number(bm[col]) || 0;
  return n;
};

// 🆕 2026-07-16 — DEVICE-LOCAL cache layer (localStorage). The Firestore cache
// needs a security rule the venue may not have published yet; localStorage
// needs nothing, so repeat loads on the SAME tablet are instant regardless.
// Same schema guard, same closed-nights-only discipline. Quota/parse errors
// are swallowed — it's an accelerator, never a source of truth.
const LOCAL_KEY = (night: string) => `hod.gstNight.${night}`;
const readLocalNight = (night: string): GstNightSummary | null => {
  try {
    const raw = localStorage.getItem(LOCAL_KEY(night));
    if (!raw) return null;
    return parseCachedNight(JSON.parse(raw) as Record<string, unknown>);
  } catch { return null; }
};
const writeLocalNight = (night: string, n: GstNightSummary) => {
  try {
    localStorage.setItem(LOCAL_KEY(night), JSON.stringify({ ...n, _schema: GST_NIGHT_SCHEMA, _at: new Date().toISOString() }));
  } catch { /* quota/private-mode — ignore */ }
};

export interface GstRangeCachedResult {
  sum: GstSummary;
  invoiceCount: number;
  food: number;
  drink: number;
  perNight: Record<string, GstNightSummary>;
  cachedNights: number;
  liveNights: number;
}

/** Range fetch with the per-night cache. Closed nights are served from
 *  gst_night_summaries when fresh; everything else (tonight + misses) runs the
 *  live pipeline ONCE for the missing span, then closed misses are cached for
 *  next time. THROWS on live-fetch failure (fail-closed, same as fetchGstRange). */
export async function fetchGstRangeCached(
  fromYmd: string, toYmd: string, isFood: FoodClassifier,
): Promise<GstRangeCachedResult> {
  const nights = ymdList(fromYmd, toYmd);
  if (nights.length === 0) throw new Error("Invalid date range");
  const currentNight = opNight(new Date().toISOString());
  const closed = (night: string) => night < currentNight;

  // 1a) DEVICE cache first (synchronous, free): closed nights this tablet has
  //     already computed once are served instantly with zero network.
  const cached = new Map<string, GstNightSummary>();
  for (const night of nights.filter(closed)) {
    const n = readLocalNight(night);
    if (n) cached.set(night, n);
  }
  // 1b) Firestore cache for the rest (parallel; any read error → miss).
  //     Hits are copied into the device cache so the NEXT load skips even this.
  await Promise.all(nights.filter((n) => closed(n) && !cached.has(n)).map(async (night) => {
    try {
      const snap = await getDoc(doc(db, GST_NIGHT_COL, night));
      if (!snap.exists()) return;
      const n = parseCachedNight(snap.data() as Record<string, unknown>);
      if (n) { cached.set(night, n); writeLocalNight(night, n); }
    } catch { /* miss → live compute below */ }
  }));

  // 2) Live compute for the contiguous span covering every uncached night.
  const missing = nights.filter((n) => !cached.has(n));
  const perNight: Record<string, GstNightSummary> = {};
  for (const [night, n] of cached.entries()) perNight[night] = n;
  if (missing.length > 0) {
    const g = await fetchGstRange(missing[0], missing[missing.length - 1]);
    const live = summarizeGstPerNight(g.invoices, g.fillModeAmts, isFood);
    for (const night of missing) {
      const n = live[night] || emptyNight(); // dead night → cached as zeros (scanned once, never again)
      perNight[night] = n;
      if (closed(night)) {
        writeLocalNight(night, n); // device cache — works even without the Firestore rule
        // Fire-and-forget shared cache write — a rules-denied write must never break the load.
        setDoc(doc(db, GST_NIGHT_COL, night), {
          ...n, _schema: GST_NIGHT_SCHEMA, _at: new Date().toISOString(),
        }).catch(() => { /* cache is an accelerator only */ });
      }
    }
  }

  // 3) Aggregate the range totals from the per-night rows.
  const totalN = emptyNight();
  for (const night of nights) if (perNight[night]) addNight(totalN, perNight[night]);
  const { invoiceCount, food, drink, ...sumRest } = totalN;
  return {
    sum: sumRest, invoiceCount, food, drink, perNight,
    cachedNights: cached.size, liveNights: missing.length,
  };
}

/** One-call convenience: run the FULL GST-report pipeline for a night range
 *  (club nights, noon→noon IST). THROWS on bill-fetch failure — callers must
 *  surface the error, never render silently-wrong numbers. */
export async function fetchGstRange(fromYmd: string, toYmd: string): Promise<GstRangeResult> {
  const start = gstNightStartMsOf(fromYmd);
  // End = last millisecond BEFORE NOON IST the day after `to` (exclusive boundary).
  const end = gstNightStartMsOf(toYmd) + 86_400_000 - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new Error("Invalid date range");
  }
  const [{ bills: rawBills, kots }, ncRows, coverPayByRef, settledPay] = await Promise.all([
    getBillKotPrintsByRange(start, end),
    fetchNcForRange(fromYmd, toYmd).catch(() => [] as BillDueDoc[]),
    buildCoverPayMap(fromYmd, toYmd),
    buildSettledPayMap(fromYmd, toYmd).catch(
      (): SettledPayLookup => ({ map: new Map<string, SettledPayInfo>(), voided: new Set<string>() })
    ),
  ]);
  // 🆕 2026-07-25 (owner) — PRE-PAYMENT customer view copies are paper only:
  // no invoice serial, no money collected yet. NEVER let them into the GST
  // register (a no-billNumber row would otherwise surface as an "Unknown"
  // invoice). The real settled bill that follows carries the actual invoice.
  const bills = rawBills.filter((b) => !b.prePayment);
  const { invoices, reprintCount, ncCrossRefCount } = buildGstInvoices(bills, ncRows);
  applySettledPayFallback(invoices, settledPay.map);
  dropVoidedBills(invoices, settledPay.voided);
  const fillModeAmts = makeFillModeAmts(coverPayByRef);
  const sum = summarizeGstInvoices(invoices, fillModeAmts);
  return { invoices, kots, ncRows, sum, reprintCount, ncCrossRefCount, fillModeAmts };
}
