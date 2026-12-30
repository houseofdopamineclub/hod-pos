// 🧪 GST REGISTER — dedupe/heal rule test harness.
// Run: node --experimental-strip-types artifacts/pos-system/src/lib/gst-register.test.ts
// Every scenario here re-creates a REAL accountant complaint (the bill numbers
// in the GST_NIGHT_SCHEMA comment) so no schema revision can silently
// re-break a previous fix.

import {
  buildGstInvoices,
  dropVoidedBills,
  applySettledPayFallback,
  opNight,
  regNight,
  baseRef,
  type SettledPayInfo,
} from "./gst-register.ts";

let pass = 0, fail = 0;
const results: Array<{ name: string; ok: boolean; got: any; want: any }> = [];
function check(name: string, ok: boolean, got: any, want: any) {
  results.push({ name, ok, got, want });
  ok ? pass++ : fail++;
}

// Fixture builders ─────────────────────────────────────────────────────────
// Club night of 2026-07-20 (noon IST boundary): 8 PM IST Jul 20 … 3 AM IST Jul 21.
const T = (hhmm: string, dayOffset = 0) => {
  const [h, m] = hhmm.split(":").map(Number);
  const d = new Date(Date.parse("2026-07-20T00:00:00+05:30") + dayOffset * 86_400_000 + (h * 60 + m) * 60_000);
  return d.toISOString();
};
type Item = { n: string; p: number; qty: number };
function bill(over: Partial<any> = {}): any {
  return {
    at: T("22:00"), billNumber: "HOD26270001", tableId: "T1", floorLabel: "GF",
    customerName: "GUEST", staff: "CAPTAIN", paymentMethod: "", isDuplicate: false,
    gstin: "", items: [] as Item[],
    subtotal: 1000, discount: 0, serviceCharge: 100,
    cgst: 25, sgst: 25, roundOff: 0, total: 1150,
    ...over,
  };
}
const invNos = (r: { invoices: any[] }) => r.invoices.map((b) => b.billNumber).sort();

// ═══════════════════════════════════════════════════════════════════════════
// S1 — REPRINT COLLAPSE (legacy HODENT<ref>-N: later print wins, inherits pay)
// ═══════════════════════════════════════════════════════════════════════════
{
  const orig = bill({ billNumber: "HODENT26123-1", at: T("22:00"), paymentMethod: "upi", tenders: [{ method: "upi", amount: 1150 }] });
  const reprint = bill({ billNumber: "HODENT26123-2", at: T("23:30"), isDuplicate: true, paymentMethod: "", tenders: [] , discount: 100, total: 1050 });
  const r = buildGstInvoices([orig, reprint], []);
  check("S1 legacy -1/-2 collapse → 1 invoice", r.invoices.length === 1, r.invoices.length, 1);
  check("S1 later print wins", r.invoices[0]?.billNumber === "HODENT26123-2", r.invoices[0]?.billNumber, "HODENT26123-2");
  check("S1 reprint inherits paymentMethod", r.invoices[0]?.paymentMethod === "upi", r.invoices[0]?.paymentMethod, "upi");
  check("S1 reprint inherits tenders", r.invoices[0]?.tenders?.[0]?.amount === 1150, r.invoices[0]?.tenders, "[upi 1150]");
  check("S1 reprintCount = 1", r.reprintCount === 1, r.reprintCount, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// S2 — TABLE-MOVE DEDUPE (schema 16, HOD26276517: same serial, party moved
// Proxy-7-DN → FD1 between prints → still ONE invoice)
// ═══════════════════════════════════════════════════════════════════════════
{
  const orig = bill({ billNumber: "HOD26276517", tableId: "PROXY-7-DN", at: T("22:00"), paymentMethod: "wallet" });
  const moved = bill({ billNumber: "HOD26276517", tableId: "FD1", at: T("23:00"), isDuplicate: true, paymentMethod: "" });
  const r = buildGstInvoices([orig, moved], []);
  check("S2 table move, same serial → 1 invoice", r.invoices.length === 1, r.invoices.length, 1);
  check("S2 payment mode preserved across move", r.invoices[0]?.paymentMethod === "wallet", r.invoices[0]?.paymentMethod, "wallet");
}

// ═══════════════════════════════════════════════════════════════════════════
// S3 — CROSS-NIGHT REPRINT STRAYS (schema 15, HOD26273121: duplicate with no
// original print in the set = paper copy of another night's invoice → drop)
// ═══════════════════════════════════════════════════════════════════════════
{
  const stray = bill({ billNumber: "HOD26273121", isDuplicate: true, at: T("22:00"), total: 2510 });
  const r = buildGstInvoices([stray], []);
  check("S3 cross-night stray dropped", r.invoices.length === 0, r.invoices.length, 0);
  // Safety: a legacy pair whose WINNER is the -2 duplicate must NOT be dropped
  // (the -1 original is in the set → baseRef membership matches).
  const o = bill({ billNumber: "HODENT26200-1", at: T("22:00") , paymentMethod: "cash" });
  const d = bill({ billNumber: "HODENT26200-2", at: T("23:00"), isDuplicate: true });
  const r2 = buildGstInvoices([o, d], []);
  check("S3 legacy pair with -2 winner survives stray pass", r2.invoices.length === 1, r2.invoices.length, 1);
  // Same-night duplicate of a present original collapses (not stray-dropped).
  const o3 = bill({ billNumber: "HOD26270009", at: T("22:00"), paymentMethod: "card" });
  const d3 = bill({ billNumber: "HOD26270009", at: T("23:00"), isDuplicate: true });
  const r3 = buildGstInvoices([o3, d3], []);
  check("S3 same-night duplicate collapses onto original", r3.invoices.length === 1, r3.invoices.length, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// S4 — FALLBACK-SERIAL SUPERSESSION (schema 17, 688718-1 vs HOD26278363:
// same table + night + guest, ≥50% shared item lines, later real serial wins)
// ═══════════════════════════════════════════════════════════════════════════
{
  const items: Item[] = [{ n: "VODKA", p: 400, qty: 2 }, { n: "PIZZA", p: 500, qty: 1 }];
  const interim = bill({ billNumber: "688718-1", tableId: "T7", customerName: "Rahul S", at: T("22:00"), items, total: 1300 });
  const real = bill({ billNumber: "HOD26278363", tableId: "T7", customerName: "rahul s", at: T("23:45"), items: [...items, { n: "BEER", p: 300, qty: 2 }], total: 1900, paymentMethod: "upi" });
  const r = buildGstInvoices([interim, real], []);
  check("S4 superseded fallback serial dropped", invNos(r).join(",") === "HOD26278363", invNos(r), ["HOD26278363"]);

  // Blank guest name → NEVER dropped.
  const blank = bill({ billNumber: "688719-1", tableId: "T7", customerName: "  ", at: T("22:00"), items });
  const r2 = buildGstInvoices([blank, real], []);
  check("S4 blank guest name never dropped", r2.invoices.length === 2, r2.invoices.length, 2);

  // HODENT legacy serials are NEVER fallback candidates.
  const legacy = bill({ billNumber: "HODENT26300-1", tableId: "T7", customerName: "Rahul S", at: T("22:00"), items });
  const r3 = buildGstInvoices([legacy, real], []);
  check("S4 HODENT serial never dropped as fallback", r3.invoices.length === 2, r3.invoices.length, 2);

  // <50% shared lines → a genuine second bill, kept.
  const otherParty = bill({ billNumber: "688720-1", tableId: "T7", customerName: "Rahul S", at: T("22:00"), items: [{ n: "WHISKEY", p: 600, qty: 3 }, { n: "PASTA", p: 450, qty: 1 }] });
  const r4 = buildGstInvoices([otherParty, real], []);
  check("S4 <50% shared lines → kept", r4.invoices.length === 2, r4.invoices.length, 2);

  // Real serial printed EARLIER than the fallback → fallback kept.
  const earlyReal = bill({ billNumber: "HOD26278999", tableId: "T7", customerName: "Rahul S", at: T("21:00"), items, paymentMethod: "cash" });
  const r5 = buildGstInvoices([interim, earlyReal], []);
  check("S4 real serial earlier → fallback kept", r5.invoices.length === 2, r5.invoices.length, 2);

  // No real-serial sibling at all → the ref-N print STAYS (never drop revenue).
  const r6 = buildGstInvoices([interim], []);
  check("S4 orphan fallback serial stays in register", r6.invoices.length === 1, r6.invoices.length, 1);

  // Different table → kept.
  const otherTable = bill({ billNumber: "688721-1", tableId: "T9", customerName: "Rahul S", at: T("22:00"), items });
  const r7 = buildGstInvoices([otherTable, real], []);
  check("S4 different table → kept", r7.invoices.length === 2, r7.invoices.length, 2);
}

// ═══════════════════════════════════════════════════════════════════════════
// S5 — prePayment / roundBill rows are exempt from the supersession pass
// (fetchGstRange filters prePayment rows before the pipeline anyway, but the
// pass itself must also never treat them as superseded interims)
// ═══════════════════════════════════════════════════════════════════════════
{
  const items: Item[] = [{ n: "GIN", p: 500, qty: 1 }];
  const real = bill({ billNumber: "HOD26279001", tableId: "T3", customerName: "Meera", at: T("23:00"), items, paymentMethod: "card" });
  const pre = bill({ billNumber: "688800-1", tableId: "T3", customerName: "Meera", at: T("22:00"), items, prePayment: true });
  const r = buildGstInvoices([pre, real], []);
  check("S5 prePayment row not superseded", r.invoices.length === 2, r.invoices.length, 2);
  const rb = bill({ billNumber: "688801-1", tableId: "T3", customerName: "Meera", at: T("22:00"), items, roundBill: true });
  const r2 = buildGstInvoices([rb, real], []);
  check("S5 roundBill row not superseded", r2.invoices.length === 2, r2.invoices.length, 2);
}

// ═══════════════════════════════════════════════════════════════════════════
// S6 — ROUND BILLS (schema 7): each per-round serial is its OWN invoice;
// a reprint of the SAME round serial still collapses
// ═══════════════════════════════════════════════════════════════════════════
{
  const r1 = bill({ billNumber: "HOD26270101", roundBill: true, tableId: "NC", at: T("21:00"), paymentMethod: "cash", total: 400 });
  const r2b = bill({ billNumber: "HOD26270102", roundBill: true, tableId: "NC", at: T("22:00"), paymentMethod: "cash", total: 600 });
  const r2rep = bill({ billNumber: "HOD26270102", roundBill: true, tableId: "NC", at: T("22:05"), isDuplicate: true, paymentMethod: "" });
  const r = buildGstInvoices([r1, r2b, r2rep], []);
  check("S6 two round serials = two invoices", r.invoices.length === 2, r.invoices.length, 2);
  check("S6 same round serial reprint collapses", invNos(r).join(",") === "HOD26270101,HOD26270102", invNos(r), "101+102");
  // Legacy-style -N siblings on roundBill rows do NOT collapse (full-serial key).
  const a = bill({ billNumber: "HOD26270200-1", roundBill: true, paymentMethod: "cash", at: T("21:00") });
  const b = bill({ billNumber: "HOD26270200-2", roundBill: true, paymentMethod: "cash", at: T("21:10") });
  const rr = buildGstInvoices([a, b], []);
  check("S6 roundBill dedups on FULL serial (no baseRef collapse)", rr.invoices.length === 2, rr.invoices.length, 2);
}

// ═══════════════════════════════════════════════════════════════════════════
// S7 — NC / COMP EXCLUSION
// ═══════════════════════════════════════════════════════════════════════════
{
  // ₹0 NC receipt (no serial) retro-excludes the table's printed bill that night.
  const printed = bill({ billNumber: "HOD26270300", tableId: "T4", at: T("22:00"), paymentMethod: "" });
  const ncReceipt = bill({ billNumber: "", tableId: "T4", at: T("23:00"), paymentMethod: "NC Comp", total: 0 });
  const r = buildGstInvoices([printed, ncReceipt], []);
  check("S7 comped table's printed bill excluded", r.invoices.length === 0, r.invoices.length, 0);

  // pm-based excludes.
  for (const pm of ["complimentary", "waived", "owner", "ladies free drinks", "NC comp"]) {
    const b = bill({ billNumber: "HOD26270301", paymentMethod: pm });
    const rx = buildGstInvoices([b], []);
    check(`S7 pm "${pm}" excluded`, rx.invoices.length === 0, rx.invoices.length, 0);
  }

  // ₹0 bill always excluded.
  const zero = bill({ billNumber: "HOD26270302", total: 0, paymentMethod: "cash" });
  check("S7 ₹0 bill excluded", buildGstInvoices([zero], []).invoices.length === 0, 1, 0);

  // NC tab: serialless BILL DUE slip dropped; HOD-serial BILL DUE stays.
  const slip = bill({ billNumber: "NCSLIP-1", tableId: "NC", paymentMethod: "BILL DUE", cgst: 10, sgst: 10 });
  const realNc = bill({ billNumber: "HOD26270400", tableId: "NC", paymentMethod: "BILL DUE", cgst: 10, sgst: 10 });
  const r2 = buildGstInvoices([slip, realNc], []);
  check("S7 NC serialless BILL DUE dropped, HOD serial stays", invNos(r2).join(",") === "HOD26270400", invNos(r2), ["HOD26270400"]);

  // NC tab zero-GST non-HOD dropped; zero-GST HOD serial (all-alcohol) stays.
  const zeroGstNc = bill({ billNumber: "X123", tableId: "NC", paymentMethod: "cash", cgst: 0, sgst: 0 });
  const alcoholNc = bill({ billNumber: "HOD26270401", tableId: "NC", paymentMethod: "BILL DUE", cgst: 0, sgst: 0 });
  const r3 = buildGstInvoices([zeroGstNc, alcoholNc], []);
  check("S7 NC zero-GST: non-HOD dropped, HOD kept", invNos(r3).join(",") === "HOD26270401", invNos(r3), ["HOD26270401"]);
}

// ═══════════════════════════════════════════════════════════════════════════
// S8 — NC CROSS-REFERENCE (schema: printed bill, comped later via billDue row)
// ═══════════════════════════════════════════════════════════════════════════
{
  const night = opNight(T("22:00"));
  // By source invoice number.
  const printed = bill({ billNumber: "HOD26270500", paymentMethod: "", at: T("22:00") });
  const nc = [{ kind: "comp", customerName: "Someone Else", operationalNight: night, sourceInvoiceNumber: "HOD26270500" }] as any[];
  const r = buildGstInvoices([printed], nc);
  check("S8 source-invoice cross-ref drops no-tender bill", r.invoices.length === 0, r.invoices.length, 0);
  check("S8 ncCrossRefCount = 1", r.ncCrossRefCount === 1, r.ncCrossRefCount, 1);

  // By night + name.
  const printed2 = bill({ billNumber: "HOD26270501", customerName: "Arjun Mehta", paymentMethod: "", at: T("22:00") });
  const nc2 = [{ kind: "ladies", customerName: "arjun-mehta", operationalNight: night }] as any[];
  const r2 = buildGstInvoices([printed2], nc2);
  check("S8 night+name cross-ref drops bill", r2.invoices.length === 0, r2.invoices.length, 0);

  // MONEY-SAFETY GATE: recorded tender → never dropped.
  const paid = bill({ billNumber: "HOD26270502", paymentMethod: "upi", at: T("22:00") });
  const nc3 = [{ kind: "comp", customerName: "Guest", operationalNight: night, sourceInvoiceNumber: "HOD26270502" }] as any[];
  const r3 = buildGstInvoices([paid], nc3);
  check("S8 bill with tender NEVER cross-ref dropped", r3.invoices.length === 1, r3.invoices.length, 1);

  // billdue-kind NC rows never feed the cross-reference.
  const printed4 = bill({ billNumber: "HOD26270503", paymentMethod: "", at: T("22:00") });
  const nc4 = [{ kind: "billdue", customerName: "Guest", operationalNight: night, sourceInvoiceNumber: "HOD26270503" }] as any[];
  const r4 = buildGstInvoices([printed4], nc4);
  check("S8 billdue NC rows don't cross-ref", r4.invoices.length === 1, r4.invoices.length, 1);

  // 06-Sep-2026 live regression: an unrelated NC comp called "Ganesh" must
  // never delete modern CASH & CARRY round invoices for a wallet guest with
  // the same ordinary first name. Modern NC links carry the exact source HOD
  // serial; night+name is only a legacy fallback for non-round table bills.
  const ganeshRounds = [
    bill({ billNumber: "HOD262723600", tableId: "HODENT803495", customerName: "Ganesh", paymentMethod: "", roundBill: true, total: 950, at: T("23:03") }),
    bill({ billNumber: "HOD262723724", tableId: "HODENT803495", customerName: "Ganesh", paymentMethod: "", roundBill: true, total: 636, at: T("23:53") }),
    bill({ billNumber: "HOD262723857", tableId: "HODENT803495", customerName: "Ganesh", paymentMethod: "", roundBill: true, total: 39, at: T("00:37", 1) }),
    bill({ billNumber: "HOD262723882", tableId: "HODENT803495", customerName: "Ganesh", paymentMethod: "", tenders: [{ method: "cash", amount: 443 }], roundBill: true, total: 818, at: T("00:51", 1) }),
  ];
  const unrelatedGaneshNc = [{
    kind: "comp", customerName: "ganesh", operationalNight: night,
    sourceInvoiceNumber: "HOD262723300",
  }] as any[];
  const r5 = buildGstInvoices(ganeshRounds, unrelatedGaneshNc);
  check("S8 same-name NC cannot delete unrelated round invoices",
    invNos(r5).join(",") === "HOD262723600,HOD262723724,HOD262723857,HOD262723882",
    invNos(r5), ["HOD262723600", "HOD262723724", "HOD262723857", "HOD262723882"]);

  const exactRoundNc = [{
    kind: "comp", customerName: "ganesh", operationalNight: night,
    sourceInvoiceNumber: "HOD262723600",
  }] as any[];
  const r6 = buildGstInvoices(ganeshRounds, exactRoundNc);
  check("S8 exact source invoice still removes the linked round",
    invNos(r6).join(",") === "HOD262723724,HOD262723857,HOD262723882",
    invNos(r6), ["HOD262723724", "HOD262723857", "HOD262723882"]);
}

// ═══════════════════════════════════════════════════════════════════════════
// S9 — VOIDED-BILL DROPS (schema 12, dropVoidedBills)
// ═══════════════════════════════════════════════════════════════════════════
{
  // Invoice-key drop.
  const rows = [bill({ billNumber: "HOD26270600", paymentMethod: "", tenders: [] })];
  const n = dropVoidedBills(rows as any, new Set(["inv|HOD26270600"]));
  check("S9 voided invoice key drops the row", n === 1 && rows.length === 0, { n, len: rows.length }, "1/0");

  // baseRef key drop (legacy -N print of a voided bill).
  const rows2 = [bill({ billNumber: "HODENT26700-2", paymentMethod: "" })];
  const n2 = dropVoidedBills(rows2 as any, new Set([`inv|${baseRef("HODENT26700-2")}`]));
  check("S9 baseRef void key drops legacy print", n2 === 1, n2, 1);

  // Amount-key drop (table+night+₹).
  const b3 = bill({ billNumber: "", tableId: "T8", paymentMethod: "", total: 2000 });
  const rows3 = [b3];
  const n3 = dropVoidedBills(rows3 as any, new Set([`amt|T8|${opNight(b3.at)}|2000`]));
  check("S9 amount key drops payment-less print", n3 === 1, n3, 1);

  // SAFETY GATE: a row with payment info is NEVER dropped.
  const rows4 = [bill({ billNumber: "HOD26270601", paymentMethod: "cash" })];
  const n4 = dropVoidedBills(rows4 as any, new Set(["inv|HOD26270601"]));
  check("S9 paid row never dropped by void keys", n4 === 0 && rows4.length === 1, { n4, len: rows4.length }, "0/1");
  const rows5 = [bill({ billNumber: "HOD26270602", paymentMethod: "", tenders: [{ method: "upi", amount: 1150 }] })];
  const n5 = dropVoidedBills(rows5 as any, new Set(["inv|HOD26270602"]));
  check("S9 tendered row never dropped by void keys", n5 === 0, n5, 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// S10 — SETTLED-PAY HEALING (schemas 10/11/13/14, applySettledPayFallback)
// ═══════════════════════════════════════════════════════════════════════════
{
  const mk = (over: any = {}) => bill({ billNumber: "HOD26270700", paymentMethod: "", tenders: undefined, ...over });
  const info: SettledPayInfo = { paymentMode: "upi", splits: [{ method: "upi", amount: 1150 }], amount: 1150 };

  // Invoice-key heal.
  const rows = [mk()];
  const h = applySettledPayFallback(rows as any, new Map([["inv|HOD26270700", info]]));
  check("S10 invoice-key heal stamps mode+tenders", h === 1 && rows[0].paymentMethod === "upi" && rows[0].tenders?.length === 1, { h, pm: rows[0].paymentMethod }, "upi");

  // Amount-key heal.
  const b2 = mk({ billNumber: "HOD26270701", tableId: "T2", total: 1150 });
  const rows2 = [b2];
  const h2 = applySettledPayFallback(rows2 as any, new Map([[`amt|T2|${opNight(b2.at)}|1150`, info]]));
  check("S10 amount-key heal works", h2 === 1, h2, 1);

  // Table-key heal ONLY when amountPaid matches ±₹2 (schema 14).
  const b3 = mk({ billNumber: "HOD26270702", tableId: "T2", total: 39 });
  const rows3 = [b3];
  const h3 = applySettledPayFallback(rows3 as any, new Map([[`tbl|T2|${opNight(b3.at)}`, { paymentMode: "cash", amount: 1059 }]]));
  check("S10 table-key heal REFUSED on amount mismatch", h3 === 0 && !rows3[0].paymentMethod, h3, 0);
  const b4 = mk({ billNumber: "HOD26270703", tableId: "T2", total: 1150 });
  const rows4 = [b4];
  const h4 = applySettledPayFallback(rows4 as any, new Map([[`tbl|T2|${opNight(b4.at)}`, { paymentMode: "cash", amount: 1149 }]]));
  check("S10 table-key heal accepted within ±₹2", h4 === 1 && rows4[0].paymentMethod === "cash", h4, 1);

  // Composite-label row (schema 13): split borrowed only when it sums to total.
  const b5 = mk({ billNumber: "HOD26274330", paymentMethod: "Wallet (prepaid) + UPI", total: 1150 });
  const rows5 = [b5];
  const good = { paymentMode: "wallet+upi", splits: [{ method: "wallet", amount: 1000 }, { method: "upi", amount: 150 }], amount: 1150 };
  const h5 = applySettledPayFallback(rows5 as any, new Map([["inv|HOD26274330", good]]));
  check("S10 composite label heals split, keeps own label",
    h5 === 1 && rows5[0].paymentMethod === "Wallet (prepaid) + UPI" && rows5[0].tenders?.length === 2,
    { h5, pm: rows5[0].paymentMethod, t: rows5[0].tenders?.length }, "1/label/2");
  const b6 = mk({ billNumber: "HOD26270704", paymentMethod: "Wallet (prepaid) + UPI", total: 39 });
  const rows6 = [b6];
  const h6 = applySettledPayFallback(rows6 as any, new Map([["inv|HOD26270704", good]]));
  check("S10 composite heal refused when split ≠ total", h6 === 0 && !rows6[0].tenders, h6, 0);

  // Rows that already have tenders or a bucketable mode are untouched.
  const b7 = mk({ billNumber: "HOD26270705", paymentMethod: "cash" });
  const h7 = applySettledPayFallback([b7] as any, new Map([["inv|HOD26270705", info]]));
  check("S10 single-mode row not re-healed", h7 === 0, h7, 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// S11 — opNight boundary (noon IST): 11:59 AM belongs to the PREVIOUS night
// ═══════════════════════════════════════════════════════════════════════════
{
  check("S11 2 AM belongs to previous calendar day's night", opNight(T("02:00", 1)) === "2026-07-20", opNight(T("02:00", 1)), "2026-07-20");
  check("S11 11:59 AM still previous night", opNight(T("11:59", 1)) === "2026-07-20", opNight(T("11:59", 1)), "2026-07-20");
  check("S11 12:01 PM starts the new night", opNight(T("12:01", 1)) === "2026-07-21", opNight(T("12:01", 1)), "2026-07-21");
}

// ═══════════════════════════════════════════════════════════════════════════
// S12 — LATER-DAY REPRINT (schema 18, 2026-08-04 ₹25,116 phantom): a Boss-mode
// reprint done the NEXT day carries at=reprintedAt (event time) but origAt =
// the original bill's backdated moment. It must collapse onto the original
// (ONE invoice), never become its own register row on the reprint's night.
// ═══════════════════════════════════════════════════════════════════════════
{
  const orig = bill({ billNumber: "HOD26280404", at: T("22:00"), paymentMethod: "upi", tenders: [{ method: "upi", amount: 25116 }], total: 25116 });
  const dup = bill({
    billNumber: "HOD26280404", isDuplicate: true, paymentMethod: "", tenders: [],
    total: 25116,
    at: T("17:00", 1),      // reprint EVENT: next day 5 PM (a DIFFERENT club night)
    origAt: T("22:00"),     // original moment (backdated createdAt)
  });
  const r = buildGstInvoices([orig, dup], []);
  check("S12 later-day reprint collapses → 1 invoice", r.invoices.length === 1, r.invoices.length, 1);
  check("S12 money counted once", r.invoices.reduce((a: number, b: any) => a + b.total, 0) === 25116, r.invoices.reduce((a: number, b: any) => a + b.total, 0), 25116);
  check("S12 payment inherited from original", r.invoices[0]?.tenders?.[0]?.amount === 25116, r.invoices[0]?.tenders, "[upi 25116]");
  check("S12 regNight uses origAt for duplicates", regNight(dup) === "2026-07-20", regNight(dup), "2026-07-20");
  // Later-day reprint of a bill from ANOTHER range (original NOT in set) is
  // still a stray paper copy → dropped, even with origAt present.
  const strayDup = bill({ billNumber: "HOD26270101", isDuplicate: true, at: T("17:00", 1), origAt: T("22:00", -5) });
  const r2 = buildGstInvoices([strayDup], []);
  check("S12 stray later-day reprint still dropped", r2.invoices.length === 0, r2.invoices.length, 0);

  // NC CROSS-REF must still catch a later-day duplicate WINNER: original
  // no-tender bill comped that night; the duplicate (at = next-day reprint
  // event) wins the dedupe — the name+ORIGINAL-night NC link must still fire.
  const orig2 = bill({ billNumber: "HOD26280405", customerName: "RAVI", at: T("22:30"), paymentMethod: "", tenders: [] });
  const dup2 = bill({ billNumber: "HOD26280405", customerName: "RAVI", isDuplicate: true, at: T("17:00", 1), origAt: T("22:30"), paymentMethod: "", tenders: [] });
  const nc = [{ kind: "comp", customerName: "RAVI", operationalNight: "2026-07-20" }] as any;
  const r3 = buildGstInvoices([orig2, dup2], nc);
  check("S12 NC cross-ref catches later-day duplicate winner", r3.invoices.length === 0, r3.invoices.length, 0);
  check("S12 NC cross-ref counted", r3.ncCrossRefCount === 1, r3.ncCrossRefCount, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// A duplicate stamped on its printing date used to pass the range-wide serial
// check but acquire a second night key. Month and single-night runs must agree.
{
  const cases = [[11800,10567.56],[22977,22977],[19745,17500.50]];
  const originals = cases.map(([total],i)=>bill({billNumber:`HOD123${i}`,total,at:T('20:00',i)}));
  const copies = cases.map(([total,subtotal],i)=>bill({billNumber:`HOD123${i}`,total,subtotal,
    at:T('21:00',i+5),origAt:T('21:00',i+5),isDuplicate:true}));
  for(const rows of [[...originals,...copies],[...copies,...originals]]){
    const result=buildGstInvoices(rows,[]).invoices;
    check('December: monthly range counts originals only',result.length===3 && result.every(b=>!b.isDuplicate),result.length,3);
    const gross=result.reduce((s,b)=>s+b.total,0);
    check('December: no extra ₹54,522',gross===54522,gross,54522);
  }
  const unnumbered=buildGstInvoices([bill({isDuplicate:true,billNumber:""})],[]).invoices;
  check('A serial-less reprint cannot create a sale',unnumbered.length===0,unnumbered.length,0);
  const orphan=buildGstInvoices(copies,[]).invoices;
  check('December: reprint nights alone stay empty',orphan.length===0,orphan.length,0);
  const reused = buildGstInvoices([originals[0],bill({...copies[0],isDuplicate:false})],[]).invoices;
  check('Two genuine originals on different nights are preserved',reused.length===2,reused.length,2);
}

// Recorded settlements must win over stale/mislabelled copies in either order.
{
  const paid = bill({billNumber:"HOD262749822", total:6931,serviceCharge:0,cgst:26.7,sgst:26.7,
    paymentMethod:"wallet+card",tenders:[{method:"WALLET",amount:1000},{method:"CARD",amount:5931}]});
  const stale = bill({billNumber:paid.billNumber,at:T("23:00"),total:7654,serviceCharge:687.8,isDuplicate:true});
  for(const rows of [[paid,stale],[stale,paid]]) {
    const r=buildGstInvoices(rows,[]).invoices[0];
    check("Settlement beats stale service-charge copy",r.total===6931 && r.serviceCharge===0,r,paid);
    check("Settlement preserves card split",r.tenders?.[1]?.method==="CARD" && r.tenders[1].amount===5931,r.tenders,paid.tenders);
  }
  const cash=bill({billNumber:"HOD262749827",total:61097,paymentMethod:"wallet+cash",
    tenders:[{method:"WALLET",amount:60000},{method:"CASH",amount:1097}]});
  const copy=bill({...cash,at:T("23:00"),isDuplicate:true,tenders:[{method:"WALLET",amount:60000},{method:"WALLET+CASH",amount:1097}]});
  for(const rows of [[cash,copy],[copy,cash]]) {
    const r=buildGstInvoices(rows,[]).invoices[0];
    check("Cash never becomes composite on reprint",r.tenders?.[1]?.method==="CASH" && r.tenders[1].amount===1097,r.tenders,cash.tenders);
  }
}
// REPORT
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n═══════════════════════════════════════════════════════════════");
console.log("🧾 GST REGISTER — DEDUPE/HEAL RULE TEST RESULTS");
console.log("═══════════════════════════════════════════════════════════════\n");
for (const r of results) {
  console.log(`${r.ok ? "✅" : "❌"} ${r.name}`);
  if (!r.ok) {
    console.log(`     got:  ${JSON.stringify(r.got)}`);
    console.log(`     want: ${JSON.stringify(r.want)}`);
  }
}
console.log(`\n────────────────────────────────────────────────────────────────`);
console.log(`  RESULT: ${pass} passed · ${fail} failed`);
console.log(`────────────────────────────────────────────────────────────────\n`);
process.exit(fail > 0 ? 1 : 0);
