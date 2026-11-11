// Pure listing-status rules (no firebase import) so node tests can load them.
import type { ListingEvent, PlatformResult, AnyPlatformKey, PlatformKey } from "./event-listing";

export const EXISTING_KEYS: PlatformKey[] = ["highape", "sortmyscene", "bookmyshow", "eventbrite", "skillbox"];
export const ALL_KEYS: AnyPlatformKey[] = [...EXISTING_KEYS, "district"];
export const DISTRICT_RETRY_STATES = ["error", "failed", "unknown", "draft", "ready", "needs_attention", "rejected"];

export const isDoneState = (r?: PlatformResult) => !!r && ["listed", "live", "review", "existing", "rejected", "needs_attention", "awaiting_venue_approval"].includes(r.state);

/** Verified live. District is live ONLY on state "live" (draft/review/awaiting approval never count). */
export const isLiveResult = (r?: PlatformResult, platform?: string) => {
  if (!r) return false;
  const p = platform?.toLowerCase();
  if (p === "highape" && ["listed", "existing"].includes(r.state) && /^https:\/\//.test(r.url || "")) return true;
  if (r.state === "live") return true;
  if (p === "district") return false;
  if (r.state !== "existing") return false;
  const st = String((r as any).status ?? (r as any).providerStatus ?? "").toLowerCase();
  return ["live", "publish", "published", "active", "public"].includes(st) && /^https:\/\//.test(r.url || "");
};
export const fullyListedEvent = (e: ListingEvent) => ALL_KEYS.every(k => isLiveResult(e.record?.platforms[k], k));
export const awaitingApprovalEvent = (e: ListingEvent) => !fullyListedEvent(e) && ALL_KEYS.every(k => {
  const r = e.record?.platforms[k];
  if (isLiveResult(r, k)) return true;
  const status = String(r?.status || "").toLowerCase().replace(/[^a-z]/g, "");
  return !!r && !r.error && ["review", "listed", "awaiting_venue_approval"].includes(r.state)
    && !["approved", "readytopublish", "ready", "inactive", "private", "draft"].includes(status)
    && !/publish request accepted/i.test(r.note || "");
});
/** Selected existing platforms to send to the "list" action; empty = do not call it. */
export const selectedExisting = (on: Partial<Record<AnyPlatformKey, boolean>>) => EXISTING_KEYS.filter(k => on[k]);
export const districtNeedsRetry = (e: ListingEvent) => !e.past && DISTRICT_RETRY_STATES.includes(e.record?.platforms.district?.state || "");
export function summaryText(s: { sent: boolean; reason?: string }) {
  if (s.sent) return "Summary sent on WhatsApp.";
  if (s.reason === "awaiting_live") return "Summary not sent yet: every event must be live with links on all six platforms (HighApe submitted counts).";
  if (s.reason === "whatsapp_window_closed") return "WhatsApp summary not delivered: send any message to the HOD WhatsApp number first, then press Send WhatsApp summary.";
  if (s.reason === "nothing_listed") return "Summary not sent: nothing listed this month yet.";
  return `Summary not sent: ${s.reason || "delivery failed"}.`;
}

/** Skip a platform when it is LIVE or already submitted and waiting on provider review (no error). */
export const platformSkipped = (r: PlatformResult | undefined, key: AnyPlatformKey) =>
  isLiveResult(r, key) || (!!r && !r.error && ["listed", "review", "awaiting_venue_approval", "existing", "queued"].includes(r.state));
/** Which of the picked platforms should actually run for this event. Untouched IDs/statuses stay as they are. */
export function platformsToRun(e: ListingEvent, picked: Partial<Record<AnyPlatformKey, boolean>>) {
  if (e.past) return { existing: [] as PlatformKey[], district: false };
  return {
    existing: EXISTING_KEYS.filter(k => picked[k] && !platformSkipped(e.record?.platforms[k], k)),
    district: !!picked.district && !platformSkipped(e.record?.platforms.district, "district"),
  };
}
