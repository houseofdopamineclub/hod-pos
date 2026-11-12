// ─────────────────────────────────────────────────────────────────────────────
// 🧾 GST REGISTER — the PURE (no-firebase) core of the GST engine, moved here
// VERBATIM from gst-engine.ts on 2026-07-31 so the dedupe/heal rules can be
// unit-tested (gst-register.test.ts) without a Firestore connection.
//
// ⚠️ EVERY function here is a behaviour-identical extraction. gst-engine.ts
// re-exports these; changing any rule here changes the GST report the CA
// reconciles. GST_NIGHT_SCHEMA (in gst-engine.ts) must be bumped when the
// MATH changes — a pure move like this one does not require a bump.
// ─────────────────────────────────────────────────────────────────────────────
import type { RangeBillRow } from "@/lib/firestore-hod";
import type { BillDueDoc } from "@/lib/bill-due";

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
// 🆕 2026-08-05 (schema 18, owner: Sales Report 284 vs tiles 283, ₹25,116
// phantom) — REGISTER night for a bill row. Duplicate rows carry `at` =
// reprintedAt (the reprint EVENT, for the Duplicate Bills window), but the
// invoice they copy belongs to the ORIGINAL bill's club night (origAt =
// backdated createdAt). Keying dedupe/heals/voids on the event night let a
// bill reprinted on a LATER day escape "same serial + same night = one
// invoice" and become its own phantom register row (double-counted money).
export const regNight = (b: { at: string; isDuplicate?: boolean; origAt?: string }) =>
  opNight(b.isDuplicate && b.origAt ? b.origAt : b.at);

export type SettledPayInfo = {
  paymentMode: string;
  splits?: Array<{ method?: string; amount?: number }>;
  /** 🆕 2026-07-20 — amountPaid on the settle record, so broad (table-keyed)
   *  heals can verify the settle actually belongs to THIS bill. */
  amount?: number;
};

/** True when a payment-less print has an authoritative VOID key. Kept pure so
 * the Audit UI can show "VOIDED" using the exact same safety gate as GST. */
export function isVoidedBill(b: RangeBillRow, voided: Set<string>): boolean {
  if (b.paymentMethod || (b.tenders && b.tenders.length > 0)) return false;
  const inv = b.billNumber || "";
  return Boolean(
    (inv && (voided.has(`inv|${inv}`) || voided.has(`inv|${baseRef(inv)}`))) ||
    voided.has(`amt|${(b.tableId || "").toUpperCase()}|${regNight(b)}|${Math.round(b.total || 0)}`)
  );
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
    if (!isVoidedBill(b, voided)) continue;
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
    const night = regNight(b);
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
    const night = regNight(b); // duplicates key by their ORIGINAL night (schema 18)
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
    // A paper duplicate cannot supersede a recorded, balanced settlement.
    // Evaluate both directions: Firestore input order is not guaranteed.
    const settledOriginal = (row: RangeBillRow | undefined) =>
      !!row && /^HOD\d+$/.test(row.billNumber || "") && !row.isDuplicate && !row.prePayment && !!row.tenders?.length &&
      row.tenders.every(t => Number.isFinite(t.amount) && t.amount >= 0) &&
      Math.abs(row.tenders.reduce((sum, t) => sum + t.amount, 0) - row.total) <= 1;
    if (b.isDuplicate && settledOriginal(ex)) continue;
    const replacesDuplicate = !!ex?.isDuplicate && settledOriginal(b);
    // INVARIANT: duplicate rows must either carry correct payment/tenders or
    // leave them BLANK — a later(-day) duplicate winner inherits the original's
    // payment info below only when its own fields are empty.
    if (!ex || replacesDuplicate || b.at > ex.at) {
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
    const night = regNight(b);
    const myLines = _lineKeys(b);
    for (const other of finalByRef.values()) {
      if (other === b || !isRealSerial(other.billNumber)) continue;
      if (regNight(other) !== night) continue;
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
    const night = regNight(b);
    const ncKey = `__${b.tableId}__${b.at}`;
    for (const [key, inv] of finalByRef.entries()) {
      if (inv.tableId === b.tableId && regNight(inv) === night && inv.billNumber) {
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
    // 🆕 2026-09-07 — CASH & CARRY round invoices may share an ordinary first
    // name with an unrelated NC guest. Exact source-invoice matching above is
    // authoritative for these modern rows; the legacy night+name fallback is
    // not. Live 06-Sep: NC guest "Ganesh" wrongly removed three valid Ganesh
    // wallet rounds (₹950 + ₹636 + ₹39 = ₹1,625) while the tendered fourth
    // round survived only because of the money-safety gate.
    if (b.roundBill) continue;
    const nm = normName(b.customerName);
    if (nm && ncNightNames.has(`${regNight(b)}|${nm}`)) {
      finalByRef.delete(key);
      ncCrossRefCount++;
    }
  }

  const invoices = Array.from(finalByRef.values()).sort((a, b) => (a.at > b.at ? 1 : -1));
  const reprintCount = bills.length - invoices.length;
  return { invoices, reprintCount, ncCrossRefCount };
}
