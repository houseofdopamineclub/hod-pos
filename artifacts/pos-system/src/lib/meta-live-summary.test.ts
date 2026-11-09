// Run: node --experimental-strip-types artifacts/pos-system/src/lib/meta-live-summary.test.ts
import { summarizeLive } from "./meta-live-summary.ts";

let pass = 0, fail = 0;
function check(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) === JSON.stringify(want)) pass++;
  else { fail++; console.error(`  x ${name} got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
}
const rec = (o: any) => ({ state: "created", status: "ACTIVE", title: "t", budget: 0, reelBudget: 0, reelDays: [], start: "", end: "",
  adsetId: "a", reelAdsetId: null, ads: [], warnings: [], ...o });

const keys = new Set(["e1|2026-05-01", "e2|2026-05-02", "e3|2026-05-03"]);
const rows = [
  rec({ eventId: "e1", date: "2026-05-01", campaignId: "c1", budgetMode: "campaign", campaignBudget: 1200 }),
  // one group spanning three events, returned three times
  rec({ eventId: "g1", date: "2026-05-03", campaignId: "cg", groupId: "g1", eventIds: ["e1", "e2", "e3"], totalBudget: 3000 }),
  rec({ eventId: "g1", date: "2026-05-03", campaignId: "cg", groupId: "g1", eventIds: ["e1", "e2", "e3"], totalBudget: 3000 }),
  rec({ eventId: "e2", date: "2026-05-02", campaignId: "cg", groupId: "g1", eventIds: ["e1", "e2", "e3"], totalBudget: 3000 }),
  rec({ eventId: "zz", date: "2026-04-01", campaignId: "old", budget: 500 }),
];
const s = summarizeLive(rows as any, keys);
check("count", s.count, 2);
check("total", s.total, 4200);
check("single keys", Object.keys(s.singles), ["e1|2026-05-01"]);
check("groups", s.groups.map(g => g.groupId), ["g1"]);
check("empty", summarizeLive([], keys).count, 0);
console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
