import { gbpRequest } from "./google-business";

export type AutomationKind = "publishing" | "reviews";
export type GbpActivity = {
  id: string; kind: "photo" | "event" | "review" | "system"; title: string;
  state: string; at: number; detail?: string; reply?: string; providerName?: string;
};
export type GbpAutomationStatus = {
  available: boolean; publishingEnabled: boolean; reviewsEnabled: boolean;
  busyUntil: number; lastRun: number | null; lastError: string;
  reviewStart: string; dailyPhotos: number; reviewBatch: number; eventLeadDays: number;
  templates: { positive: string; neutral: string; negative: string };
  activity: GbpActivity[];
  queue: { photos: number; events: number; scanPending: boolean; month: string | null; detail: string };
};
export type GbpReviewPreview = {
  reviews: { id: string; stars: string; created: string; text: string; reply: string }[];
  hasMore: boolean;
};
export const automationStatus = () => gbpRequest<GbpAutomationStatus>("automationStatus");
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
