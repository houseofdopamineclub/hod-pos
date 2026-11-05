import { gbpRequest } from "./google-business";

export type AutomationKind = "publishing" | "reviews";
export type GbpActivity = {
  id: string; kind: "photo" | "video" | "event" | "review" | "system"; title: string;
  state: string; at: number; detail?: string; reply?: string; providerName?: string;
};
export type GbpAutomationStatus = {
  available: boolean; publishingEnabled: boolean; reviewsEnabled: boolean;
  busyUntil: number; lastRun: number | null; lastError: string;
  reviewStart: string; dailyPhotos: number; reviewBatch: number; eventLeadDays: number;
  dailyLimits: { people: number; food: number; ambience: number; videos: number };
  reviewSchedule: string; reviewSessionLimit: number; peopleMonth: string;
  videoFolder: string; videoUsesYoutube: boolean;
  templates: { positive: string; neutral: string; negative: string };
  activity: GbpActivity[]; dashboard?: GbpDashboard;
  queue: { photos: number; events: number; scanPending: boolean; month: string | null; detail: string };
};
export type GbpReviewPreview = {
  reviews: { id: string; stars: string; created: string; text: string; reply: string }[];
  hasMore: boolean;
};
let statusRequest: Promise<GbpAutomationStatus> | undefined;
export const automationStatus = () => {
  if (!statusRequest) statusRequest = gbpRequest<GbpAutomationStatus>("automationStatus").finally(() => { statusRequest = undefined; });
  return statusRequest;
};
export const toggleAutomation = (kind: AutomationKind, enabled: boolean) =>
  gbpRequest<GbpAutomationStatus>("toggleAutomation", { kind, enabled, acknowledgePublicPosting: enabled });
export const runAutomation = (kind: AutomationKind) =>
  gbpRequest<GbpAutomationStatus>("runAutomation", { kind });
export const scanAutomationQueue = (month: string) =>
  gbpRequest<GbpAutomationStatus>("scanAutomationQueue", { month });
export const previewGoogleReplies = () => gbpRequest<GbpReviewPreview>("previewGoogleReplies");
export const saveGoogleReplyTemplates = (templates: GbpAutomationStatus["templates"]) =>
  gbpRequest<GbpAutomationStatus>("saveGoogleReplyTemplates", { templates });
export const retryGoogleActivity = (id: string) =>
  gbpRequest<GbpAutomationStatus>("retryGoogleActivity", { id });
export const saveGoogleVideoFolder = (folderUrl: string) =>
  gbpRequest<GbpAutomationStatus>("saveGoogleVideoFolder", { folderUrl });

// Saved dashboard snapshot (absent until the first run). All counts are as-of `at`; null = not known.
export type GbpCategoryKey = "people" | "food" | "ambience" | "videos" | "events" | "reviews";
export type GbpGeo = { latitude: number; longitude: number; embedded: true };
export type GbpDashRow = { id: string; title: string; state: string; detail?: string; at: number; sourceUrl?: string; geo?: GbpGeo };
export type GbpHistItem = { id: string; title: string; state: string; at: number; sourceUrl?: string; geo?: GbpGeo; detail?: string };
export type GbpHistCat = { submitted: number; live: number; replied: number; failed: number; skipped: number; items: GbpHistItem[]; reason?: string };
export type GbpHistSession = {
  id: string; kind: AutomationKind; startedAt: number; finishedAt: number; slot: "08:00" | "18:00" | "Manual" | "Legacy"; day: string;
  categories: Partial<Record<GbpCategoryKey, GbpHistCat>>; error: string;
};
export type GbpDashCategory = {
  key: GbpCategoryKey; label: string; month: string | null; discovered: number | null; scanComplete: boolean;
  pending: number | null; submitted: number; live: number; failed: number; unknown: number; rows: GbpDashRow[];
};
export type GbpSession = { startedAt: number; finishedAt: number; submitted: number; live: number; replied: number; failed: number; skipped: number; error: string; note?: string };
export type GbpDashboard = {
  reviewsToday?: number;
  at: number; nextRun: number; policy: string; truncated?: boolean;
  coordinates?: { latitude: number; longitude: number };
  categories: GbpDashCategory[];
  history?: GbpHistSession[];
  sessions: { publishing?: GbpSession; reviews?: GbpSession };
  reviewCheck?: { at: number; remaining: number | null; complete: boolean; scanned: number };
  eventCheck?: { at: number; dueCount?: number | null; scanComplete?: boolean; detail?: string; eligible?:number; live?:number; submitted?:number; attention?:number; pending?:number; partial?:boolean; nextEligibleAt?:number|null; nextEventDate?:string|null };
};
