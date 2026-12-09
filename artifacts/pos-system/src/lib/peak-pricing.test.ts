import assert from "node:assert/strict";
import {
  isPeakActive, isPeakUpcoming, peakPrice, peakWindow, opNightOf, isAggregatorSourceForPeak, sanitizePeakConfig,
} from "./peak-pricing.ts";

// IST instant helper: ist("2026-12-12T23:00") → epoch ms.
const ist = (s: string) => Date.parse(s + ":00+05:30");
const cfg = { enabled: true, days: [6], dates: [] as string[], pct: 15, from: "23:00", till: "02:00" };

// Saturday 12 Dec 2026 night.
assert.equal(opNightOf(ist("2026-12-12T23:30")).weekday, 6);
assert.equal(opNightOf(ist("2026-12-13T01:30")).date, "2026-12-12"); // after midnight = still Saturday night
assert.equal(isPeakActive(cfg, ist("2026-12-12T22:59")), false);
assert.equal(isPeakUpcoming(cfg, ist("2026-12-12T22:59")), true);
assert.equal(isPeakActive(cfg, ist("2026-12-12T23:00")), true);
assert.equal(isPeakActive(cfg, ist("2026-12-13T00:30")), true);   // crosses midnight
assert.equal(isPeakActive(cfg, ist("2026-12-13T01:59")), true);
assert.equal(isPeakActive(cfg, ist("2026-12-13T02:00")), false);  // till is exclusive
assert.equal(isPeakActive(cfg, ist("2026-12-13T23:30")), false);  // Sunday night not chosen
assert.equal(isPeakActive(cfg, ist("2026-12-12T01:00")), false);  // Friday-night tail (Sat 1 AM) not chosen
// Specific date
const dated = { ...cfg, days: [], dates: ["2026-12-31"] };
assert.equal(isPeakActive(dated, ist("2027-01-01T00:15")), true);
assert.equal(isPeakActive(dated, ist("2026-12-30T23:30")), false);
// OFF / invalid configs are fail-safe (never peak)
assert.equal(isPeakActive({ ...cfg, enabled: false }, ist("2026-12-12T23:30")), false);
assert.equal(isPeakActive({ ...cfg, pct: 51 }, ist("2026-12-12T23:30")), false);
assert.equal(isPeakActive({ ...cfg, pct: 0 }, ist("2026-12-12T23:30")), false);
assert.equal(isPeakActive({ ...cfg, from: "02:00", till: "23:00" }, ist("2026-12-12T23:30")), false);
assert.equal(peakWindow({ from: "02:00", till: "23:00" }), null);
assert.equal(isPeakActive(null, ist("2026-12-12T23:30")), false);
assert.equal(isPeakActive(sanitizePeakConfig({ enabled: "yes" }), ist("2026-12-12T23:30")), false);
// Price: nearest ₹5, never below base
assert.equal(peakPrice(230, 15), 265);   // 264.5 → 265
assert.equal(peakPrice(230, 17), 270);   // 269.1 → 270
assert.equal(peakPrice(20, 10), 20);     // 22 → 20, never below base
assert.equal(peakPrice(1000, 50), 1500);
assert.equal(peakPrice(0, 20), 0);
assert.equal(peakPrice(500, 60), 500);   // over the 50% cap → no change
// Aggregators excluded
assert.equal(isAggregatorSourceForPeak("zomato"), true);
assert.equal(isAggregatorSourceForPeak("swiggy-dineout"), true);
assert.equal(isAggregatorSourceForPeak("inhouse"), false);
assert.equal(isAggregatorSourceForPeak(""), false);
assert.equal(isAggregatorSourceForPeak("website"), false);
console.log("Peak pricing: night window, midnight crossing, dates, fail-safe configs, ₹5 rounding and aggregators passed.");
