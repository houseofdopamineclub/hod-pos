import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hasReportProof,
  hasVenueProof,
  REPORT_PROOF,
  requireServerRows,
  sameInvoiceTotals,
  salesDifference,
} from "./report-integrity.ts";
test("December zero, provisional and old snapshots cannot be reused as verified reports", () => {
  const old = {
    _at: "2026-12-20T11:56:38Z",
    invoiceCount: 0,
    total: 0,
    _provisional: false,
  };
  const verified = { ...old, _reportProof: REPORT_PROOF };
  assert.equal(hasReportProof("2026-12-18", old), false);
  assert.equal(hasVenueProof("2026-12-18", old), false);
  assert.equal(
    hasReportProof("2026-12-18", { ...verified, _provisional: true }),
    false,
  );
  assert.equal(hasReportProof("2026-12-18", verified), true);
  assert.equal(hasVenueProof("2026-09-15", { ...old, orders: 40 }), true);
});
test("pending or offline sales snapshots fail instead of becoming a zero night", () => {
  for (const metadata of [
    { fromCache: true, hasPendingWrites: false },
    { fromCache: false, hasPendingWrites: true },
  ])
    assert.throws(() => requireServerRows({ metadata }));
  const good = { metadata: { fromCache: false, hasPendingWrites: false } };
  assert.equal(requireServerRows(good), good);
});
test("reconciliation compares money and counts independently to the paisa", () => {
  const a = {
    subtotal: 1250928,
    discount: 275775,
    total: 1077346,
    invoiceCount: 633,
    sc: 0,
    cgst: 0,
    sgst: 0,
    roundOff: 0,
  };
  assert.ok(sameInvoiceTotals(a, { ...a, subtotal: a.subtotal + 1e-8 }));
  for (const k of Object.keys(a) as (keyof typeof a)[])
    assert.ok(
      !sameInvoiceTotals(a, {
        ...a,
        [k]: a[k] + (k === "invoiceCount" ? 1 : 0.01),
      }),
    );
});

test("December alert reports the exact net, gross and count gaps, not owner earnings", () => {
  const empty = {
    invoiceCount: 0,
    subtotal: 0,
    discount: 0,
    total: 0,
    sc: 0,
    cgst: 0,
    sgst: 0,
    roundOff: 0,
  };
  const report = {
    ...empty,
    invoiceCount: 633,
    subtotal: 975153,
    total: 1077346,
  };
  const text = salesDifference("2026-12-18", empty, report)!;
  assert.match(text, /2026-12-18/);
  assert.match(text, /9,75,153.00/);
  assert.match(text, /10,77,346.00/);
  assert.match(text, /0 vs 633/);
  assert.equal(salesDifference("2026-12-18", report, report), null);
  assert.match(
    salesDifference("2026-12-18", report, { ...report, discount: 0.01 })!,
    /gap ₹0.01/,
  );
});
