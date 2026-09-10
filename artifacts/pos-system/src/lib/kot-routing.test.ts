import assert from "node:assert/strict";
import {
  drinkDestinationForFloor,
  normalizeBarPrintFloor,
  parseBarPrintFloor,
  printerDestinationForFloor,
} from "./kot-routing.ts";

// Persisted selector values from the legacy Ground / First UI remain valid,
// while the new Rooftop value is canonicalized to the same lowercase storage
// form used by the printer helpers.
assert.equal(parseBarPrintFloor("Ground"), "ground");
assert.equal(parseBarPrintFloor("First"), "first");
assert.equal(parseBarPrintFloor("rooftop"), "rooftop");
assert.equal(normalizeBarPrintFloor("Ground"), "ground");
assert.equal(normalizeBarPrintFloor("First"), "first");
assert.equal(normalizeBarPrintFloor("Rooftop"), "rooftop");
assert.equal(normalizeBarPrintFloor("not-a-floor"), "ground");

// Existing floor printer policy remains unchanged for Ground/First, and the
// rooftop bridge target is the explicit rt_* destination (no bridge edits here).
assert.equal(printerDestinationForFloor("ground", "bar"), "gf_bar");
assert.equal(printerDestinationForFloor("first", "bar"), "ff_bar");
assert.equal(printerDestinationForFloor("rooftop", "bar"), "rt_bar");
assert.equal(printerDestinationForFloor("ground", "bill"), "gf_bill");
assert.equal(printerDestinationForFloor("first", "bill"), "ff_bill");
assert.equal(printerDestinationForFloor("rooftop", "bill"), "rt_bill");
assert.equal(printerDestinationForFloor(null, "bill"), "ff_bill");

assert.equal(drinkDestinationForFloor("rooftop", true), "rt_bar");
assert.equal(drinkDestinationForFloor("rooftop", false), "ff_bar");
assert.equal(drinkDestinationForFloor("first", true), "ff_bar");
assert.equal(drinkDestinationForFloor("first", false), "ff_bar");
assert.equal(drinkDestinationForFloor("ground", true), "gf_bar");
assert.equal(drinkDestinationForFloor("ground", false), "gf_bar");
assert.equal(drinkDestinationForFloor(null, true), "ff_bar");

console.log("KOT routing tests passed");