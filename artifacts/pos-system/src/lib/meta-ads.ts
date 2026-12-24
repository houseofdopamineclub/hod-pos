import { auth } from "./firebase";

export const META_ADS_ENDPOINT = "https://asia-south1-hod-tickets.cloudfunctions.net/metaAdsAdmin";

export type WeekDay = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export type OverBudgetRule = "weekends_first" | "scale_equal" | "date_order";

export type MetaAdsSettings = {
  version: 1;
  monthlyCap: number;
  budgets: Record<WeekDay, number>;
  overBudgetRule: OverBudgetRule;
  priorityDays: WeekDay[];
  reelDays: WeekDay[];
  startDaysBefore: number;
  endTime: string;
  minEventBudget: number;
  reelBudget: number;
  driveFolders: Record<string, string>;
};

export type CreativeRef = {
  fileId: string; name: string; mimeType: string; folderName: string; width?: number; height?: number;
};

export type PlannedEvent = {
  eventId: string;
  title: string;
  date: string;
  day: WeekDay;
  status: "ready" | "finished" | "missing_poster";
  baseBudget: number;
  budget: number;
  reelBudget: number;
  startDaysBefore: number;
  endTime: string;
  draft?: EventOptions;
  start: string;
  end: string;
  poster: string;
  copy: { primaryText: string; headline: string; description: string };
  post: CreativeRef | null;
  story: CreativeRef | null;
  reel: CreativeRef | null;
  ads: Array<
    | {
        kind: "post";
        placements: string[];
        feed: ({ source: "drive" } & CreativeRef) | { source: "website"; url: string };
      }
    | { kind: "reel"; activeWindows: { start: string; end: string }[] }
  >;
  warnings: string[];
};

export type MonthPlan = {
  monthKey: string;
  monthlyCap: number;
  requested: number;
  planned: number;
  remaining: number;
  overBudget: boolean;
  rule: OverBudgetRule;
  events: PlannedEvent[];
  driveWarnings: { date: string; message: string }[];
};

/** What the owner chooses on each event card before publishing. */
export type EventOptions = {
  startMode?: "days" | "now";
  postBudget: number;
  reelBudget: number;
  startDaysBefore: number;
  endTime: string;
  reelAllDays: boolean;
  copy: { headline: string; primaryText: string; description: string };
  /** Reel uploaded from this phone/computer when Drive has none (Firebase Storage event-reels/). */
  reelUpload?: { storagePath: string; name: string } | null;
  /** campaign = one shared total (campaignBudget); adset = each enabled ad set has its own. */
  budgetMode: "campaign" | "adset";
  campaignBudget: number;
  carouselBudget: number;
  /** messaging = WhatsApp + Instagram chats; website = landing page views on hodclub.in (not bookings). */
  destination: "messaging" | "website";
  websiteUrl: string;
  enablePost: boolean;
  postUpload?: CarouselImage | null;
  enableStory?: boolean;
  storyUpload?: CarouselImage | null;
  enableReels: boolean;
  enableCarousel: boolean;
  useDriveReel: boolean;
  reelUploads: Array<{ storagePath: string; name: string; url?: string; enabled: boolean }>;
  carouselCards: Array<{ storagePath: string; name: string; url: string }>;
};

export type CarouselImage = { storagePath: string; name: string; url: string };
export const CAROUSEL_MAX_BYTES = 30 * 1024 * 1024;

// Fixed, reviewed text only; backend responses never reach the screen verbatim.
const MESSAGES: Record<string, string> = {
  invalid_multi_event: "Check the campaign title, selected upcoming events, creative uploads, budget and schedule. Stop no later than the final event date.",
  group_already_published: "This campaign is already published or awaiting review. Reload to see its status; do not create a second copy.",
  group_title_taken: "Another campaign uses this title. Open that saved campaign or choose a different title.",
  forbidden: "Meta ads planning needs a signed-in Boss account.",
  forbidden_origin: "Use the official POS website.",
  rate_limited: "Too many requests today. Try again tomorrow.",
  invalid_test_event: "Choose an event from the plan.",
  test_event_not_ready: "This event isn't ready in the plan any more. Refresh the plan.",
  test_in_progress: "This event is already being published. Wait a minute.",
  publish_requires_review: "A previous campaign may still exist. Check this event in Meta Ads Manager before trying again; automatic recreation is blocked to prevent duplicate spend.",
  test_not_found: "No campaign is recorded for this event.",
  meta_token_missing: "The Meta key isn't available to the server.",
  invalid_event_budget: "Post budget must be at least ₹100; reel budget 0 or at least ₹100.",
  invalid_event_options: "Check this event's budgets and times.",
  invalid_ad_text: "Headline and primary text can't be empty (headline max 255, text max 2200 characters).",
  invalid_reel_upload: "The uploaded reel isn't valid. Upload it again.",
  window_over: "The ad window is too short or already over. Change the start/stop time.",
  invalid_carousel: "The carousel needs 2 to 10 JPG/PNG cards.",
  invalid_carousel_image: "That image couldn't be used. Upload a JPG or PNG up to 30 MB.",
  carousel_file_type: "Carousel cards must be JPG or PNG.",
  carousel_file_size: "Each image must be 30 MB or smaller.",
  invalid_destination: "The website link must be an https://hodclub.in page.",
  no_active_creatives: "Turn on at least one creative (post, reels or carousel).",
  invalid_monthly_cap: "Enter a monthly limit of at least ₹1.",
  invalid_budget: "Enter whole-rupee budgets for every day.",
  invalid_rule: "Choose an over-budget rule.",
  invalid_start_days: "Start ads between 0 and 21 days before the event.",
  invalid_end_time: "Enter the end time as HH:MM.",
  invalid_min_budget: "Enter a valid minimum event budget.",
  invalid_folder_url: "Enter a valid Google Drive folder link.",
  invalid_month: "Choose a valid month.",
  too_many_events: "Too many events in this month to plan at once.",
  too_many_folders: "This Drive folder has too many subfolders. Link the month folder only.",
  too_many_files: "This Drive folder has too many files. Link the month folder only.",
  drive_access_denied: "The planner can't open this Drive folder. Share it with the same Firebase account used for poster import.",
  drive_file_not_found: "Drive folder not found. Check the link.",
  drive_timeout: "Drive took too long. Try again.",
  drive_unavailable: "Drive access isn't set up for the planner yet.",
  drive_invalid_response: "Drive returned an unexpected response. Try again.",
};

export class MetaAdsError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = "MetaAdsError";
  }
}

async function post<T>(body: unknown): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new MetaAdsError("unauthorized", "Sign in again.");
  let res: Response;
  try {
    res = await fetch(META_ADS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new MetaAdsError("network_error", "Couldn't reach the Meta ads planner. If this is the first use, it may not be deployed yet.");
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* handled below */ }
  if (!res.ok || data?.ok !== true) {
    const code = typeof data?.error === "string" ? data.error : `http_${res.status}`;
    throw new MetaAdsError(code, MESSAGES[code] ?? `The planner couldn't finish this request (${code}).`);
  }
  return data as T;
}

export const getMetaAdsSettings = () =>
  post<{ settings: MetaAdsSettings; metaConnected: boolean }>({ action: "getSettings" });

export const saveMetaAdsSettings = (settings: MetaAdsSettings) =>
  post<{ settings: MetaAdsSettings }>({ action: "saveSettings", settings });

export type DriveScan = { scannedAt: string | null; fromCache: boolean } | null;
/** refreshDrive re-reads the Drive folder; otherwise the month's saved file list is reused. */
export const previewMetaAdsMonth = (month: string, refreshDrive = false) =>
  post<{ plan: MonthPlan; driveFolder: string; drive: DriveScan; metaConnected: boolean }>({ action: "preview", month, refreshDrive });

type MetaItem<T> = ({ ok: true } & T) | { ok: false; error: string };

/** Read-only Meta connection summary. The server never returns the token. */
export type MetaConnection =
  | { connected: false; reason: "token_missing" }
  | {
      connected: boolean;
      systemUser: MetaItem<{ name: string }>;
      adAccount: MetaItem<{
        id: string; name: string; status: string; currency: string; timezone: string;
        spendLimit: number | null; spentTowardsLimit: number | null; remainingUnderLimit: number | null;
      }>;
      page: MetaItem<{ id: string; name: string }>;
      instagram: MetaItem<{ id: string; username: string }>;
      pixel: MetaItem<{ id: string; name: string; lastFired: string | null }>;
    };

export const checkMetaConnection = () => post<{ meta: MetaConnection }>({ action: "metaCheck" });

export type TestRecord = {
  state: "created"; eventId: string; date: string; title: string; campaignId: string;
};
export type LiveRecord = {
  state: "created"; status: "ACTIVE" | "PAUSED"; eventId: string; date: string; title: string;
  budget: number; reelBudget: number; reelDays: WeekDay[]; start: string; end: string;
  campaignId: string; adsetId: string; reelAdsetId: string | null;
  ads: { kind: "post" | "reel" | "carousel"; id: string; budget?: number }[]; warnings: string[];
  campaignBudget?: number; totalBudget?: number; budgetMode?: "campaign" | "adset";
  destination?: "messaging" | "website"; carouselAdsetId?: string | null; carouselBudget?: number;
  alreadyExisted?: boolean;
};
export type PublishFailure = { state: "failed"; step: string; error: string; warnings: string[] };

export const saveEventDraft = (eventId: string, date: string, options: EventOptions) =>
  post<{ options: EventOptions }>({ action: "saveDraft", eventId, date, options });
export const publishEvent = (eventId: string, date: string, options: EventOptions) =>
  post<{ live: LiveRecord | PublishFailure }>({ action: "publish", eventId, date, options });
export const setLiveStatus = (eventId: string, date: string, status: "ACTIVE" | "PAUSED") =>
  post<{ changed: boolean; status?: string; error?: string }>({ action: "liveStatus", eventId, date, status });
export const deleteLive = (eventId: string, date: string) =>
  post<{ deleted: boolean; error?: string }>({ action: "liveDelete", eventId, date });
export const listLive = (month: string) => post<{ live: LiveRecord[]; tests: TestRecord[] }>({ action: "liveList", month });
export const deleteMetaTest = (eventId: string, date: string) =>
  post<{ deleted: boolean; error?: string }>({ action: "testDelete", eventId, date });

export const adsManagerLink = (campaignId: string) =>
  `https://adsmanager.facebook.com/adsmanager/manage/ads?act=1177445106690305&selected_campaign_ids=${encodeURIComponent(campaignId)}`;

/** Original image bytes go directly to Storage, not through the JSON API. */
export async function uploadCarouselImage(file: File): Promise<CarouselImage> {
  const type = (file.type || "").toLowerCase();
  if (type !== "image/jpeg" && type !== "image/png") throw new MetaAdsError("carousel_file_type", MESSAGES.carousel_file_type);
  if (file.size <= 0 || file.size > CAROUSEL_MAX_BYTES) throw new MetaAdsError("carousel_file_size", MESSAGES.carousel_file_size);
  const r = await post<{ uploadUrl: string; image: CarouselImage }>({ action: "startImageUpload", filename: file.name, mimeType: type, size: file.size });
  await putOriginal(file, r.uploadUrl, type);
  return r.image;
}

/** Meta-specific direct upload: original bytes, no customer-site size/duration cap. */
export async function uploadMetaReel(file: File, onProgress: (percent: number) => void, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!/\.(mp4|mov)$/i.test(file.name) || !file.size || file.size > 4 * 1024 * 1024 * 1024)
    throw new Error("Choose an MP4 or MOV video up to 4 GB.");
  const mimeType = /\.mov$/i.test(file.name) ? "video/quicktime" : "video/mp4";
  const session = await post<{ uploadUrl: string; reel: { storagePath: string; name: string; url: string } }>({
    action: "startReelUpload", filename: file.name, mimeType, size: file.size,
  });
  await putOriginal(file, session.uploadUrl, mimeType, onProgress, signal);
  return session.reel;
}
async function putOriginal(file: File, uploadUrl: string, mimeType: string, onProgress: (percent: number) => void = () => {}, signal?: AbortSignal) {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    signal?.addEventListener("abort", abort, { once: true });
    xhr.onloadend = () => signal?.removeEventListener("abort", abort);
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    xhr.open("PUT", uploadUrl);
    xhr.setRequestHeader("Content-Type", mimeType);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)); };
    xhr.onload = () => xhr.status === 200 || xhr.status === 201 ? resolve() :
      reject(new Error(`Upload did not finish (${xhr.status}). Please retry.`));
    xhr.onerror = () => reject(new Error("Upload interrupted. Check your connection and retry."));
    xhr.send(file);
  });
}

/** What a live record spends in total, for old and new records alike. */
export const liveTotalOf = (r: LiveRecord) =>
  r.totalBudget ?? (r.budgetMode === "campaign" && r.campaignBudget != null
    ? r.campaignBudget
    : r.budget + (r.reelAdsetId ? r.reelBudget : 0) + (r.carouselAdsetId ? r.carouselBudget ?? 0 : 0));

/** One reel promoting 2–6 events of the month (e.g. an anniversary week). */
export type MultiEventGroup = {
  id?: string; month: string; title: string; intro: string; eventIds: string[];
  startAt: string; endAt: string; options: EventOptions;
};
export type GroupLiveRecord = LiveRecord & { groupId?: string; groupTitle?: string; eventIds?: string[] };
export type GroupPreview = {
  events: { id: string; title: string; date: string; url: string }[];
  replyTable: string; replyTicket: string; iceBreakers: string[];
  start: string; end: string; totalBudget: number;
};
export const groupList = (month: string) =>
  post<{ groups: MultiEventGroup[]; live: GroupLiveRecord[]; groupCreatives?: boolean; upcoming: PlannedEvent[] }>({ action: "groupList", month });
export const groupSave = (group: MultiEventGroup) => post<{ group: MultiEventGroup }>({ action: "groupSave", group });
export const groupPreview = (group: MultiEventGroup) => post<{ preview: GroupPreview }>({ action: "groupPreview", group });
export const groupPublish = (group: MultiEventGroup) =>
  post<{ group: MultiEventGroup; live: GroupLiveRecord | PublishFailure }>({ action: "groupPublish", group });
