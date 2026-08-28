import assert from "node:assert/strict";
import { getOperationalNightStr, isCoupleGuestlistCoverDue } from "./utils-pos.ts";

let passed = 0;

function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`✅ ${name}`);
}

test("operational night rolls over at 7 AM IST", () => {
  assert.equal(getOperationalNightStr(new Date("2026-08-28T01:29:00.000Z")), "2026-08-27");
  assert.equal(getOperationalNightStr(new Date("2026-08-28T01:30:00.000Z")), "2026-08-28");
});

test("couples are free before 9 PM on their event night", () => {
  assert.equal(
    isCoupleGuestlistCoverDue("couple", "2026-08-28", new Date("2026-08-28T15:29:00.000Z")),
    false,
  );
});

test("couple cover is due from 9 PM through the post-midnight night", () => {
  assert.equal(
    isCoupleGuestlistCoverDue("couple", "2026-08-28", new Date("2026-08-28T15:30:00.000Z")),
    true,
  );
  assert.equal(
    isCoupleGuestlistCoverDue("guestlist_couple", "2026-08-28", new Date("2026-08-28T22:30:00.000Z")),
    true,
  );
});

test("ladies and future-night couples are never charged by this rule", () => {
  const now = new Date("2026-08-28T16:30:00.000Z");
  assert.equal(isCoupleGuestlistCoverDue("ladies", "2026-08-28", now), false);
  assert.equal(isCoupleGuestlistCoverDue("couple", "2026-08-29", now), false);
});

console.log(`guestlist-policy: ${passed} passed, 0 failed`);