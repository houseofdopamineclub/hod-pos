import assert from "node:assert/strict";
import test from "node:test";
import {
  addDepartmentTotals,
  emptyDepartmentTotals,
  summarizeInvoiceDepartments,
  type DepartmentClassifier,
} from "./gst-department.ts";

const classify: DepartmentClassifier = (item) => {
  if (item.t === "food") return "FOOD";
  if (/cig/i.test(item.n)) return "SMOKE";
  if (item.alc === false) return "NAB";
  return "LIQUOR";
};

test("department summary allocates invoice discount proportionally", () => {
  const result = summarizeInvoiceDepartments([
    { n: "Pizza", p: 400, qty: 2, t: "food" },
    { n: "Whisky", p: 200, qty: 1, t: "drink", alc: true },
  ], 1000, 100, classify);
  assert.deepEqual(result.FOOD, { qty: 2, base: 800, net: 720 });
  assert.deepEqual(result.LIQUOR, { qty: 1, base: 200, net: 180 });
});

test("department summary preserves unitemized subtotal as Others", () => {
  const result = summarizeInvoiceDepartments([
    { n: "Soda", p: 100, qty: 1, t: "drink", alc: false },
  ], 125, 25, classify);
  assert.deepEqual(result.NAB, { qty: 1, base: 100, net: 80 });
  assert.deepEqual(result.Others, { qty: 0, base: 25, net: 20 });
});

test("department range aggregation adds quantity, base, and net", () => {
  const total = emptyDepartmentTotals();
  addDepartmentTotals(total, summarizeInvoiceDepartments([{ n: "Pizza", p: 200, qty: 1, t: "food" }], 200, 0, classify));
  addDepartmentTotals(total, summarizeInvoiceDepartments([{ n: "Pizza", p: 200, qty: 2, t: "food" }], 400, 40, classify));
  assert.deepEqual(total.FOOD, { qty: 3, base: 600, net: 560 });
});