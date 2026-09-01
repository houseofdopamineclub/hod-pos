import assert from "node:assert/strict";
import test from "node:test";
import { physicalFloorLabel, resolveItemwiseBillFloor } from "./itemwise-floor.ts";

test("physical floor labels reject wallet and bar sentinels", () => {
  assert.equal(physicalFloorLabel({ floorLabel: "Wallet" }), "");
  assert.equal(physicalFloorLabel({ floorLabel: "BAR" }), "");
  assert.equal(physicalFloorLabel({ floorLabel: "Rooftop" }), "Rooftop");
});

test("table IDs resolve to their real venue floor without a default", () => {
  assert.equal(physicalFloorLabel({ floorLabel: "Wallet", tableId: "FD8" }), "First / Dining");
  assert.equal(physicalFloorLabel({ tableId: "SMK5" }), "Smoking Zone");
  assert.equal(physicalFloorLabel({ tableId: "not-a-table" }), "");
});

test("future wallet bills can use the physical serving tablet floor", () => {
  assert.equal(physicalFloorLabel({ floorLabel: "Wallet", tabletFloor: "ground" }), "Ground");
  assert.equal(physicalFloorLabel({ floorLabel: "BAR", tabletFloor: "first" }), "First / Dining");
});

test("walk-in bills recover from a saved Unknown label using the serving tablet", () => {
  assert.equal(
    resolveItemwiseBillFloor(
      {
        at: "2026-08-30T00:57:00.000Z",
        floorLabel: "Unknown",
        tableId: "WALKIN-2",
        tabletFloor: "ground",
      },
      [],
    ),
    "Ground",
  );
});

test("historical wallet bills recover floor from the same reservation KOT", () => {
  const floor = resolveItemwiseBillFloor(
    { at: "2026-08-27T15:40:00.000Z", floorLabel: "Wallet", tableId: "", reservationId: "cover-1" },
    [
      { at: "2026-08-27T15:30:00.000Z", floorLabel: "First / Dining", tableId: "FD8", reservationId: "cover-1" },
      { at: "2026-08-27T15:35:00.000Z", floorLabel: "Ground", tableId: "C2", reservationId: "other" },
    ],
  );
  assert.equal(floor, "First / Dining");
});

test("historical reports say Unknown rather than inventing a floor", () => {
  assert.equal(
    resolveItemwiseBillFloor(
      { at: "2026-08-27T15:40:00.000Z", floorLabel: "Wallet", tableId: "" },
      [],
    ),
    "Unknown",
  );
});