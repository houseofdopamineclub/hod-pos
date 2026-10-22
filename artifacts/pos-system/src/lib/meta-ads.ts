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
  status: "ready" | "finished" | "missing_poster" | "no_budget" | "skipped_budget";
  baseBudget: number;
  budget: number;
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

// Fixed, reviewed text only; backend responses never reach the screen verbatim.
const MESSAGES: Record<string, string> = {
  forbidden: "Meta ads planning needs a signed-in Boss account.",
  forbidden_origin: "Use the official POS website.",
  rate_limited: "Too many requests today. Try again tomorrow.",
  invalid_test_event: "Choose an event from the plan.",
  test_event_not_ready: "This event isn't ready in the plan any more. Refresh the plan.",
  test_in_progress: "A test for this event is already being created. Wait a minute.",
  test_not_found: "No test campaign is recorded for this event.",
  meta_token_missing: "The Meta key isn't available to the server.",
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

export const previewMetaAdsMonth = (month: string) =>
  post<{ plan: MonthPlan; driveFolder: string; metaConnected: boolean }>({ action: "preview", month });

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
  state: "created"; eventId: string; date: string; title: string; budget: number;
  campaignId: string; adsetId: string; ads: { kind: "post" | "reel"; id: string }[]; warnings: string[];
  alreadyExisted?: boolean;
};
export type TestFailure = { state: "failed"; step: string; error: string; warnings: string[] };

export const createMetaTest = (eventId: string, date: string) =>
  post<{ test: TestRecord | TestFailure }>({ action: "testCreate", eventId, date });
export const deleteMetaTest = (eventId: string, date: string) =>
  post<{ deleted: boolean; error?: string }>({ action: "testDelete", eventId, date });
export const listMetaTests = (month: string) => post<{ tests: TestRecord[] }>({ action: "testList", month });

export const adsManagerLink = (campaignId: string) =>
  `https://adsmanager.facebook.com/adsmanager/manage/ads?act=1177445106690305&selected_campaign_ids=${encodeURIComponent(campaignId)}`;
