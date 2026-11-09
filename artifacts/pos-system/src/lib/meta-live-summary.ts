import type { GroupLiveRecord, LiveRecord } from "./meta-ads";

/** Same rule as liveTotalOf in meta-ads.ts (kept here so this file has no runtime imports). */
export const recordTotal = (r: LiveRecord) =>
  r.totalBudget ?? (r.budgetMode === "campaign" && r.campaignBudget != null
    ? r.campaignBudget
    : r.budget + (r.reelAdsetId ? r.reelBudget : 0) + (r.carouselAdsetId ? r.carouselBudget ?? 0 : 0));

export const isGroupRecord = (r: GroupLiveRecord) => !!r.groupId || (Array.isArray(r.eventIds) && r.eventIds.length > 0);

export type LiveSummary = {
  singles: Record<string, LiveRecord>;
  groups: GroupLiveRecord[];
  count: number;
  total: number;
};

/**
 * Splits liveList rows into single-event campaigns (keyed eventId|date, limited to
 * planned keys) and multi-event campaigns. Every campaign is counted once by
 * campaignId, so a group covering three events is one ad, one budget.
 */
export function summarizeLive(rows: GroupLiveRecord[], plannedKeys: Set<string>): LiveSummary {
  const seen = new Set<string>();
  const singles: Record<string, LiveRecord> = {};
  const groups: GroupLiveRecord[] = [];
  for (const r of rows) {
    const id = r.campaignId || (r.groupId ? `g:${r.groupId}` : `${r.eventId}|${r.date}`);
    if (seen.has(id)) continue;
    if (isGroupRecord(r)) { seen.add(id); groups.push(r); continue; }
    const key = `${r.eventId}|${r.date}`;
    if (!plannedKeys.has(key)) continue;
    seen.add(id); singles[key] = r;
  }
  const all = [...Object.values(singles), ...groups];
  return { singles, groups, count: all.length, total: all.reduce((s, r) => s + recordTotal(r), 0) };
}
