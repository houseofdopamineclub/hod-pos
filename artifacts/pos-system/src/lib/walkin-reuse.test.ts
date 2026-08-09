// 🧪 WALK-IN REUSE — collision-guard test harness.
// Run: node --experimental-strip-types artifacts/pos-system/src/lib/walkin-reuse.test.ts
// Re-creates the 2026-08-09 live incident: two cashiers on different tablets
// tapped WALK-IN seconds apart and BOTH got WALKIN-3 (the second tap reclaimed
// the first's still-empty number) → two customers merged onto one bill.

import { _isEmptyWalkin, _walkinReuseOk, WALKIN_REUSE_GRACE_MS } from "./walkin-reuse.ts";

let pass = 0, fail = 0;
function check(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; } else { fail++; console.error(`  ✗ ${name} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
}

const NOW = Date.parse("2026-08-09T22:00:00.000Z");
const secsAgo = (s: number) => new Date(NOW - s * 1000).toISOString();
const emptyWalkin = (by: string, ageSecs: number): Record<string, unknown> => ({
  tabRounds: [], transactions: [],
  coverBalance: 0, coverUsed: 0, coverPaid: 0, coverActivated: 0, topUpTotal: 0, pendingTopUp: 0,
  activatedBy: by, activatedAt: secsAgo(ageSecs),
});

// ── the live incident: Tejas created WALKIN-3 nine seconds ago, still empty;
//    a DIFFERENT cashier taps WALK-IN → must get a FRESH number (no reuse).
check("different cashier, 9s old, empty → NO reuse",
  _walkinReuseOk(emptyWalkin("Tejas R", 9), "Ramesh", NOW), false);

// ── same cashier re-tapping his own abandoned number → reuse OK (the
//    2026-06-24 anti-number-burn behaviour is preserved for the owner).
check("same cashier, 9s old, empty → reuse OK",
  _walkinReuseOk(emptyWalkin("Tejas R", 9), "Tejas R", NOW), true);
check("same cashier, case/space-insensitive match → reuse OK",
  _walkinReuseOk(emptyWalkin("  tejas r ", 9), "TEJAS R", NOW), true);

// ── anyone may reclaim a number abandoned past the 10-minute grace.
check("different cashier, 11min old, empty → reuse OK",
  _walkinReuseOk(emptyWalkin("Tejas R", 11 * 60), "Ramesh", NOW), true);
check("different cashier, exactly at grace boundary → reuse OK",
  _walkinReuseOk(emptyWalkin("Tejas R", WALKIN_REUSE_GRACE_MS / 1000), "Ramesh", NOW), true);
check("different cashier, 9min59s old → NO reuse",
  _walkinReuseOk(emptyWalkin("Tejas R", 10 * 60 - 1), "Ramesh", NOW), false);

// ── unparseable / missing creation stamp on someone else's walk-in → NEVER
//    reuse (fail-safe: burn a number rather than risk a shared bill).
const noStamp = emptyWalkin("Tejas R", 9); delete noStamp.activatedAt;
check("different cashier, missing activatedAt → NO reuse", _walkinReuseOk(noStamp, "Ramesh", NOW), false);
const badStamp = emptyWalkin("Tejas R", 9); badStamp.activatedAt = "not-a-date";
check("different cashier, garbage activatedAt → NO reuse", _walkinReuseOk(badStamp, "Ramesh", NOW), false);
// creator blank (legacy doc): same-cashier shortcut can't match → grace only.
const noBy = emptyWalkin("", 9);
check("blank creator, 9s old → NO reuse", _walkinReuseOk(noBy, "Ramesh", NOW), false);
check("blank creator, 11min old → reuse OK", _walkinReuseOk(emptyWalkin("", 11 * 60), "Ramesh", NOW), true);

// ── NON-empty walk-ins are never reclaimed, even by their own creator.
const withOrder = { ...emptyWalkin("Tejas R", 9), tabRounds: [{ items: [{ n: "Water Bottle", p: 100, qty: 1 }] }] };
check("has a round with items → NO reuse (even same cashier)", _walkinReuseOk(withOrder, "Tejas R", NOW), false);
const withPending = { ...emptyWalkin("Tejas R", 9), pendingOrder: { items: [{ n: "Beer", p: 400, qty: 2 }] } };
check("has pendingOrder items → NO reuse", _walkinReuseOk(withPending, "Tejas R", NOW), false);
const withMoney = { ...emptyWalkin("Tejas R", 9), coverBalance: 500 };
check("carries money → NO reuse", _walkinReuseOk(withMoney, "Tejas R", NOW), false);
const withTxn = { ...emptyWalkin("Tejas R", 9), transactions: [{ amount: 100 }] };
check("has a transaction → NO reuse", _walkinReuseOk(withTxn, "Tejas R", NOW), false);

// ── _isEmptyWalkin sanity (unchanged semantics from 2026-06-24).
check("_isEmptyWalkin: fresh doc → true", _isEmptyWalkin(emptyWalkin("X", 0)), true);
check("_isEmptyWalkin: undefined → false", _isEmptyWalkin(undefined), false);
check("_isEmptyWalkin: items → false", _isEmptyWalkin(withOrder), false);

console.log(`walkin-reuse: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
