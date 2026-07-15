// ─────────────────────────────────────────────────────────────────────────────
// 🧾 GST ENGINE — the accountant-tested invoice pipeline, extracted VERBATIM
// from AuditPage.tsx (downloadCsv) on 2026-07-16 so the Venue Sales dashboard
// can show the EXACT same numbers as the GST report.
//
// ⚠️ EVERY function here is a behaviour-identical extraction. AuditPage imports
// these; changing any rule here changes the GST report the CA reconciles.
// ─────────────────────────────────────────────────────────────────────────────
import { collection, query, where, getDocs } from "firebase/firestore";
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

export type CoverPayInfo = { barWalletSpend: number; directByMethod: Record<string, number> };

/** 🆕 2026-07-15 (CA reconciliation) — fetch the range's HODENT covers and build
 *  the Prepaid-cap map: each bill's inferred Prepaid is capped at the cover's
 *  ACTUAL bar-wallet spend; the residual reallocates to the cover's *_direct
 *  tenders. FAIL-OPEN: any fetch error → empty map → old inference, unchanged. */
export async function buildCoverPayMap(fromYmd: string, toYmd: string): Promise<Map<string, CoverPayInfo>> {
  const coverPayByRef = new Map<string, CoverPayInfo>();
  try {
    const csnap = await getDocs(query(
      collection(db, "covers"),
      where("date", ">=", fromYmd), where("date", "<=", toYmd),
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
  return coverPayByRef;
}

/** The reprint-dedup + NC-exclusion pipeline (Steps 1–3), extracted verbatim.
 *  Returns the FINAL invoices (sorted by time) plus the exclusion counters the
 *  GST report footnotes use. */
export function buildGstInvoices(bills: RangeBillRow[], ncRows: BillDueDoc[]): {
  invoices: RangeBillRow[]; reprintCount: number; ncCrossRefCount: number;
} {
  const finalByRef = new Map<string, RangeBillRow>();
  for (const b of bills) {
    const night = opNight(b.at);
    const key = b.billNumber ? `${baseRef(b.billNumber)}|${b.tableId}|${night}` : `__${b.tableId}__${b.at}`;
    const ex = finalByRef.get(key);
    if (!ex || b.at > ex.at) {
      // 🛡 2026-07-09 — preserve the settled entry's paymentMethod on duplicate
      // reprints (reprints land with the UI-default "cash"; settlement is
      // immutable after the fact; only the paper copy is re-issued).
      const inheritedPm = (b.isDuplicate && ex?.paymentMethod && !b.paymentMethod)
        ? ex.paymentMethod
        : b.paymentMethod;
      finalByRef.set(key, { ...b, paymentMethod: inheritedPm });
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
  // Also exclude any ₹0 bill (nothing collected, no GST due).
  for (const [key, b] of finalByRef.entries()) {
    if ((b.total || 0) <= 0) finalByRef.delete(key);
  }
  // Defence-in-depth: any bill from the NC bar tab (tableId = "NC") that has
  // zero GST is a comp / ladies / owner bill regardless of paymentMethod string.
  for (const [key, b] of finalByRef.entries()) {
    if (
      (b.tableId || "").toUpperCase() === "NC" &&
      (b.cgst || 0) === 0 && (b.sgst || 0) === 0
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
export function makeFillModeAmts(coverPayByRef: Map<string, CoverPayInfo>) {
  return (b: RangeBillRow): { modeAmts: Record<BillModeCol, number>; walletAdded: number } => {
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
  const [{ bills, kots }, ncRows, coverPayByRef] = await Promise.all([
    getBillKotPrintsByRange(start, end),
    fetchNcForRange(fromYmd, toYmd).catch(() => [] as BillDueDoc[]),
    buildCoverPayMap(fromYmd, toYmd),
  ]);
  const { invoices, reprintCount, ncCrossRefCount } = buildGstInvoices(bills, ncRows);
  const fillModeAmts = makeFillModeAmts(coverPayByRef);
  const sum = summarizeGstInvoices(invoices, fillModeAmts);
  return { invoices, kots, ncRows, sum, reprintCount, ncCrossRefCount, fillModeAmts };
}
