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
  activity: GbpActivity[];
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
