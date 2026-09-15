import assert from "node:assert/strict";
import test from "node:test";
import {
  computeKitchenPreparationReport,
  DELAY_THRESHOLD_MS,
  TWENTY_MINUTE_THRESHOLD_MS,
} from "./kitchen-preparation-report.ts";

const fired = 1_700_000_000_000;
const ts = (ms: number) => ({ toMillis: () => ms });
const food = (patch: Record<string, unknown> = {}) => ({
  id: "row",
  itemType: "food",
  itemName: "Test dish",
  qty: 1,
  staff: "Captain",
  firedAt: ts(fired),
  status: "ready",
  readyAt: ts(fired + DELAY_THRESHOLD_MS - 1),
  ...patch,
});

test("15-minute boundary is delayed and belongs to the 15–20 minute band", () => {
  const report = computeKitchenPreparationReport([
    food({ readyAt: ts(fired + DELAY_THRESHOLD_MS) }),
  ], fired + 60_000);
  assert.equal(report.summary.delayedRows, 1);
  assert.equal(report.summary.delayedDishQty, 1);
  assert.equal(report.rows[0]?.delayBand, "15–20 min");
  assert.equal(report.rows[0]?.durationMs, DELAY_THRESHOLD_MS);
});

test("20-minute boundary stays in 15–20 and only durations above it use >20", () => {
  const report = computeKitchenPreparationReport([
    food({ id: "at-20", readyAt: ts(fired + TWENTY_MINUTE_THRESHOLD_MS) }),
    food({ id: "over-20", qty: 2, readyAt: ts(fired + TWENTY_MINUTE_THRESHOLD_MS + 1) }),
  ], fired + 60_000);
  assert.equal(report.summary.delayedRows, 2);
  assert.equal(report.summary.delayedDishQty, 3);
  assert.equal(report.summary.delayed15To20Rows, 1);
  assert.equal(report.summary.delayed15To20Qty, 1);
  assert.equal(report.summary.delayedOver20Rows, 1);
  assert.equal(report.summary.delayedOver20Qty, 2);
  assert.equal(report.rows.find((r) => r.id === "at-20")?.delayBand, "15–20 min");
  assert.equal(report.rows.find((r) => r.id === "over-20")?.delayBand, ">20 min");
});

test("missing and negative completion timestamps are visible but excluded", () => {
  const report = computeKitchenPreparationReport([
    food({ id: "missing-bump", readyAt: undefined }),
    food({ id: "negative-duration", readyAt: ts(fired - 1) }),
    food({ id: "missing-fire", firedAt: undefined }),
  ], fired + 60_000);
  assert.equal(report.summary.completedRows, 0);
  assert.equal(report.summary.completedQty, 0);
  assert.equal(report.summary.invalidRows, 3);
  assert.ok(report.rows.every((r) => r.delayBand === "Invalid timestamps · excluded"));
});

test("completed metrics sum dish quantity while delayed rows count KDS lines", () => {
  const report = computeKitchenPreparationReport([
    food({ id: "qty-3", qty: 3, readyAt: ts(fired + DELAY_THRESHOLD_MS) }),
    food({ id: "qty-2", qty: 2, readyAt: ts(fired + DELAY_THRESHOLD_MS + 1) }),
  ], fired + 60_000);
  assert.equal(report.summary.completedRows, 2);
  assert.equal(report.summary.completedQty, 5);
  assert.equal(report.summary.delayedRows, 2);
  assert.equal(report.summary.delayedDishQty, 5);
});

test("non-positive, fractional, missing, and non-numeric quantities are invalid", () => {
  const report = computeKitchenPreparationReport([
    food({ id: "missing", qty: undefined }),
    food({ id: "zero", qty: 0 }),
    food({ id: "negative", qty: -1 }),
    food({ id: "fraction", qty: 1.5 }),
    food({ id: "string-number", qty: "2" }),
    food({ id: "text", qty: "two" }),
  ], fired + 60_000);
  assert.equal(report.summary.completedRows, 0);
  assert.equal(report.summary.completedQty, 0);
  assert.equal(report.summary.invalidRows, 6);
  assert.ok(report.rows.every((row) => row.delayBand === "Invalid quantity · excluded"));
});

test("pending overdue age is separate from completed delay metrics", () => {
  const now = fired + DELAY_THRESHOLD_MS;
  const report = computeKitchenPreparationReport([
    food({ id: "pending", qty: 4, status: "pending", readyAt: undefined }),
  ], now);
  assert.equal(report.summary.completedQty, 0);
  assert.equal(report.summary.delayedDishQty, 0);
  assert.equal(report.summary.pendingRows, 1);
  assert.equal(report.summary.pendingOverdueRows, 1);
  assert.equal(report.summary.pendingOverdueQty, 4);
  assert.match(report.rows[0]?.delayBand || "", /Pending overdue/);
});

test("voided food rows are excluded even when they have valid timestamps", () => {
  const report = computeKitchenPreparationReport([
    food({ status: "voided", qty: 8, readyAt: ts(fired + DELAY_THRESHOLD_MS) }),
  ], fired + 60_000);
  assert.equal(report.summary.voidedRows, 1);
  assert.equal(report.summary.voidedQty, 8);
  assert.equal(report.summary.completedQty, 0);
  assert.equal(report.rows[0]?.delayBand, "Voided · excluded");
});

test("CLEAR ALL readyBy rows are marked bulk clear and excluded", () => {
  const report = computeKitchenPreparationReport([
    food({ qty: 6, readyBy: "Chef Name · CLEAR ALL" }),
  ], fired + 60_000);
  assert.equal(report.summary.bulkClearRows, 1);
  assert.equal(report.summary.bulkClearQty, 6);
  assert.equal(report.summary.completedQty, 0);
  assert.equal(report.rows[0]?.delayBand, "Bulk clear · excluded");
});
