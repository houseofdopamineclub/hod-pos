import type { EventOptions, PlannedEvent } from "@/lib/meta-ads";

// Pure option logic for one Meta event card: defaults from saved drafts,
// which creatives are active, budget totals and blocking problems.

const IST = 5.5 * 3600 * 1000;
const WEEKEND = new Set([0, 5, 6]);
export const REEL_UPLOADS_MAX = 6;
export const DEFAULT_WEBSITE = "https://hodclub.in";

export const rupees = (n: number) => `₹${(Number.isFinite(n) ? n : 0).toLocaleString("en-IN")}`;

export function defaultOptions(e: PlannedEvent): EventOptions {
  const d = e.draft as Partial<EventOptions> | undefined;
  const legacyUpload = d?.reelUpload ?? null;
  const reelUploads = d?.reelUploads
    ?? (legacyUpload ? [{ storagePath: legacyUpload.storagePath, name: legacyUpload.name, enabled: true }] : []);
  const hasReel = !!e.reel || reelUploads.length > 0;
  const postBudget = d?.postBudget ?? e.budget;
  const reelBudget = hasReel ? (d?.reelBudget ?? e.reelBudget) : 0;
  const carouselBudget = d?.carouselBudget ?? 0;
  const hasPost = !!(e.post || e.poster);
  return {
    postBudget,
    reelBudget,
    startDaysBefore: d?.startDaysBefore ?? e.startDaysBefore,
    endTime: d?.endTime ?? e.endTime,
    reelAllDays: d?.reelAllDays ?? false,
    copy: d?.copy ?? e.copy,
    reelUpload: legacyUpload,
    budgetMode: d?.budgetMode ?? "campaign",
    campaignBudget: d?.campaignBudget ?? postBudget + reelBudget,
    carouselBudget,
    destination: d?.destination ?? "messaging",
    websiteUrl: d?.websiteUrl ?? DEFAULT_WEBSITE,
    enablePost: d?.enablePost ?? hasPost,
    postUpload: d?.postUpload ?? null,
    enableReels: d?.enableReels ?? hasReel,
    enableCarousel: d?.enableCarousel ?? false,
    useDriveReel: d?.useDriveReel ?? !!e.reel,
    reelUploads,
    carouselCards: d?.carouselCards ?? [],
  };
}

/** Keep the legacy single reelUpload field in step with the list. */
export function syncLegacy(o: EventOptions): EventOptions {
  const first = o.reelUploads.find(r => r.enabled);
  return { ...o, reelUpload: first ? { storagePath: first.storagePath, name: first.name } : null };
}

export function adWindow(date: string, o: EventOptions) {
  const [y, m, d] = date.split("-").map(Number);
  const [h, min] = (o.endTime || "22:00").split(":").map(Number);
  const start = Math.max(Date.UTC(y, m - 1, d - o.startDaysBefore) - IST, Date.now());
  const end = Date.UTC(y, m - 1, d + (h < 12 ? 1 : 0), h, min) - IST;
  return { start, end };
}

export function windowHasWeekend(start: number, end: number) {
  for (let t = start; t < end; t += 3600 * 1000) if (WEEKEND.has(new Date(t + IST).getUTCDay())) return true;
  return false;
}

export const reelCount = (e: PlannedEvent, o: EventOptions) =>
  (o.useDriveReel && e.reel ? 1 : 0) + o.reelUploads.filter(r => r.enabled).length;

export type SetKey = "post" | "reels" | "carousel";
export const BUDGET_KEY = { post: "postBudget", reels: "reelBudget", carousel: "carouselBudget" } as const;
export const SET_LABEL: Record<SetKey, string> = { post: "Post", reels: "Reels", carousel: "Carousel" };

/** Ad sets that would actually be created. */
export function activeSets(e: PlannedEvent, o: EventOptions): SetKey[] {
  const out: SetKey[] = [];
  if (o.enablePost && (o.postUpload || e.post || e.poster)) out.push("post");
  if (o.enableReels && reelCount(e, o) > 0) out.push("reels");
  if (o.enableCarousel && o.carouselCards.length > 0) out.push("carousel");
  return out;
}

/** Switch budget mode while keeping the total the same. */
export function switchMode(e: PlannedEvent, o: EventOptions, mode: EventOptions["budgetMode"]): EventOptions {
  if (mode === o.budgetMode) return o;
  const sets = activeSets(e, o);
  if (mode === "campaign") {
    const sum = sets.reduce((s, k) => s + (o[BUDGET_KEY[k]] || 0), 0);
    return { ...o, budgetMode: mode, campaignBudget: sum || o.campaignBudget };
  }
  const next: EventOptions = { ...o, budgetMode: mode };
  if (!sets.length) return next;
  const per = Math.floor(o.campaignBudget / sets.length);
  sets.forEach((k, i) => { next[BUDGET_KEY[k]] = per + (i === 0 ? o.campaignBudget - per * sets.length : 0); });
  return next;
}

export function cardTotal(e: PlannedEvent, o: EventOptions) {
  if (o.budgetMode === "campaign") return o.campaignBudget || 0;
  return activeSets(e, o).reduce((s, k) => s + (o[BUDGET_KEY[k]] || 0), 0);
}

export function websiteOk(url: string) {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" && ["hodclub.in", "www.hodclub.in"].includes(u.hostname) && !u.username && !u.password && !u.port;
  } catch { return false; }
}

/** An event is publishable when ready, or missing its poster but carrying other uploaded creatives. */
export const canPublish = (e: PlannedEvent, o: EventOptions) =>
  e.status === "ready" || (e.status === "missing_poster" && activeSets(e, o).length > 0);

export function optionProblems(e: PlannedEvent, o: EventOptions): string[] {
  const out: string[] = [];
  const sets = activeSets(e, o);
  const okBudget = (n: number) => Number.isInteger(n) && n >= 100;
  if (!sets.length) out.push("Turn on at least one creative: post, reels or carousel.");
  if (o.enablePost && !(o.postUpload || e.post || e.poster)) out.push("There is no poster for this event. Upload a post or turn it off.");
  if (o.enableReels && reelCount(e, o) === 0) out.push("Reels are on but no reel is enabled. Upload one or turn reels off.");
  if (o.enableCarousel && (o.carouselCards.length < 2 || o.carouselCards.length > 10)) out.push("A carousel needs 2 to 10 cards.");
  if (o.reelUploads.length > REEL_UPLOADS_MAX) out.push(`At most ${REEL_UPLOADS_MAX} uploaded reels.`);
  if (reelCount(e, o) > REEL_UPLOADS_MAX) out.push("Select at most 6 reels, including the Drive reel.");
  if (o.budgetMode === "campaign") {
    if (!okBudget(o.campaignBudget)) out.push("Campaign budget must be a whole number of at least ₹100.");
  } else {
    for (const k of sets) if (!okBudget(o[BUDGET_KEY[k]])) out.push(`${SET_LABEL[k]} budget must be a whole number of at least ₹100.`);
  }
  if (o.destination === "website" && !websiteOk(o.websiteUrl)) out.push("Website link must start with https://hodclub.in");
  if (!o.copy.headline.trim() || !o.copy.primaryText.trim()) out.push("Headline and primary text can't be empty.");
  const { start, end } = adWindow(e.date, o);
  if (end <= start + 3600 * 1000) out.push("The ad window is already over or shorter than an hour.");
  else if (sets.includes("reels") && !o.reelAllDays && !windowHasWeekend(start, end))
    out.push("Reels only run Fri/Sat/Sun and this window has none. Tick \"Reels every day\" or turn reels off.");
  return out;
}

/** Plain-language summary shown in the publish confirmation. */
export function summaryLines(e: PlannedEvent, o: EventOptions): string[] {
  const sets = activeSets(e, o);
  const creative = sets.map(k => k === "reels" ? `Reels (${reelCount(e, o)})` : k === "carousel" ? `Carousel (${o.carouselCards.length} cards)` : "Post").join(" + ");
  return [
    `Budget: ${o.budgetMode === "campaign" ? "one campaign budget" : "separate ad set budgets"} · total ${rupees(cardTotal(e, o))}`,
    `Destination: ${o.destination === "messaging" ? "WhatsApp + Instagram messages" : `website landing page views (${o.websiteUrl.trim()})`}`,
    `Creatives: ${creative || "none"}`,
  ];
}
