import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ALL_KEYS, fullyListedEvent, awaitingApprovalEvent, isLiveResult, selectedExisting, districtNeedsRetry, summaryText } from "./listing-status.ts";
test("submission feedback survives refresh and District review is not labelled BMS", () => {
  const page = readFileSync(new URL("../pages/EventListings.tsx", import.meta.url), "utf8");
  const card = readFileSync(new URL("../pages/ListingEventCard.tsx", import.meta.url), "utf8");
  assert.match(page, /if \(!preserveFeedback\)/);
  assert.match(page, /setBusy\(""\);\s*await load\(false, true\)/);
  assert.match(card, /label !== "BookMyShow"\) s\.label = "Under review"/);
});

const ok = (state: string, url = "https://x.example/e") => ({ state, url, error: "", note: "", at: "" });
const ev = (platforms: Record<string, any>, past = false): any => ({ eventId: "e1", date: "2026-08-01", title: "T", dj: "", past, draft: null, images: {}, missing: {}, record: { eventId: "e1", date: "2026-08-01", title: "T", running: false, platforms } });
const fiveLive = { highape: ok("listed"), sortmyscene: ok("live"), bookmyshow: ok("live"), eventbrite: ok("live"), skillbox: ok("live") };

test("six platforms counted", () => {
  assert.equal(ALL_KEYS.length, 6);
  assert.equal(fullyListedEvent(ev(fiveLive)), false);
  assert.equal(fullyListedEvent(ev({ ...fiveLive, district: ok("live") })), true);
});
test("District draft/review/awaiting never live", () => {
  for (const s of ["draft", "review", "awaiting_venue_approval", "existing", "listed"]) assert.equal(isLiveResult(ok(s), "district"), false, s);
  assert.equal(fullyListedEvent(ev({ ...fiveLive, district: ok("draft") })), false);
  assert.equal(awaitingApprovalEvent(ev({ ...fiveLive, district: ok("draft") })), false);
  assert.equal(awaitingApprovalEvent(ev({ ...fiveLive, district: ok("review") })), true);
  assert.equal(districtNeedsRetry(ev({ ...fiveLive, district: ok("draft") })), true);
  assert.equal(districtNeedsRetry(ev({ ...fiveLive, district: ok("review") })), false);
});
test("platform filtering excludes district and empty selection", () => {
  assert.deepEqual(selectedExisting({ district: true }), []);
  assert.deepEqual(selectedExisting({ bookmyshow: true, district: true, highape: true }), ["highape", "bookmyshow"]);
});
test("summary reasons are never silent", () => {
  assert.match(summaryText({ sent: false }), /not sent/i);
  assert.match(summaryText({ sent: false, reason: "x_fail" }), /x_fail/);
});
test("source: unified submit paths, no draft mode, no separate panel", () => {
  const src = readFileSync(new URL("../pages/EventListings.tsx", import.meta.url), "utf8");
  assert.ok(!src.includes("DistrictListingPanel"));
  assert.ok(!/mode:\s*"draft"/.test(src));
  assert.match(src, /mode: "submit", approveVenue: true, useReference: true/);
  assert.equal((src.match(/districtAction\("start"/g) || []).length, 1);
  assert.match(src, /processOne\(e, undefined, only\.get\(keyOf\(e\)\)\)/);
  assert.match(src, /if \(existingJobs\.length\)/);
  assert.ok(!/free guestlist/i.test(src.match(/DISTRICT_PRICES = "[^"]*"/)![0]));
  assert.ok(!src.includes("summary is optional"));
});

test("platformsToRun skips live and under-review platforms", async () => {
  const { platformsToRun } = await import("./listing-status.ts");
  const e = ev({ highape: ok("listed"), bookmyshow: ok("review"), eventbrite: { ...ok("failed"), error: "x" }, district: ok("awaiting_venue_approval") });
  assert.deepEqual(platformsToRun(e, { highape: true, bookmyshow: true, eventbrite: true, sortmyscene: true, district: true }), { existing: ["sortmyscene", "eventbrite"], district: false });
  assert.deepEqual(platformsToRun(ev({}), { district: true }), { existing: [], district: true });
  assert.deepEqual(platformsToRun(ev({}, true), { district: true }), { existing: [], district: false });
});
