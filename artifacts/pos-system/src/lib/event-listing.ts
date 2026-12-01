import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";

export const EVENT_LISTING_ENDPOINT = `${HOD_API_BASE}/eventListingAdmin`;

export type PlatformKey = "highape" | "sortmyscene" | "bookmyshow" | "eventbrite" | "skillbox";
export const PLATFORMS: { key: PlatformKey; label: string }[] = [
  { key: "highape", label: "HighApe" },
  { key: "sortmyscene", label: "SortMyScene" },
  { key: "bookmyshow", label: "BookMyShow" },
  { key: "eventbrite", label: "Eventbrite" },
  { key: "skillbox", label: "SkillBox" },
];
/** All six platforms shown on cards and counted. District runs through districtAction, not "list". */
export type AnyPlatformKey = PlatformKey | "district";
export const ALL_PLATFORMS: { key: AnyPlatformKey; label: string }[] = [...PLATFORMS, { key: "district", label: "District" }];

export type PlatformResult = {
  state: "listed" | "live" | "review" | "existing" | "failed" | "needs_otp" | "rejected" | string;
  url: string; error: string; note: string; at: string;
  status?: string; checkedAt?: string;
};
export type ListingRecord = {
  eventId: string; date: string; title: string; running: boolean;
  platforms: Partial<Record<AnyPlatformKey, PlatformResult>>;
};
export type ListingEvent = {
  eventId: string; date: string; title: string; dj: string; poster?: string; past: boolean;
  draft: { title: string; description: string; by: string } | null;
  images: Record<string, string>;
  missing: Record<PlatformKey, string>;
  record: ListingRecord | null;
};
export type BmsGroup = "monThu" | "friSun" | "sat";
export type BmsPrices = Record<BmsGroup, { stag: number; couple: number }>;
export const DAY_KEYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type DayKey = typeof DAY_KEYS[number];
export type DayPrices = Record<DayKey, { stag: number; couple: number }>;
/** dayPrices is the shared all-platform price list; bmsPrices kept for older servers. */
export type ListingSettings = { bmsPrices?: BmsPrices; dayPrices?: DayPrices };

const MESSAGES: Record<string, string> = {
  forbidden: "Event listing needs a signed-in Boss account.",
  forbidden_origin: "Use the official POS website.",
  rate_limited: "Too many requests today. Try again tomorrow.",
  invalid_month: "Choose a valid month.",
  invalid_event: "Choose an event from the list.",
  event_not_found: "This event is not on the website any more (or is hidden). Refresh.",
  invalid_text: "Title must be 3–90 characters and the description at least 40 characters.",
  no_text: "Write or generate the description first.",
  listing_in_progress: "This event is already being listed. Wait a few minutes.",
  listing_secrets_missing: "The listing passwords are not set up on the server yet.",
  invalid_price: "Enter whole-rupee ticket prices for every day.",
  bms_price_too_low: "BookMyShow needs every price above ₹100 (or all 0 to skip BookMyShow).",
  too_many_events: "Too many events in this month.",
  drive_access_denied: "The bot can't open this month's Drive folder. Share it with the Firebase account.",
  drive_file_not_found: "Drive folder not found. Check the artwork link in Listings.",
  invalid_folder_url: "Paste a valid Google Drive folder link.",
  invalid_otp: "Enter the code sent by BookMyShow.",
  bms_verification_failed: "BookMyShow could not verify this code. Check the code and expiry; use Reset expired login if needed.",
  bms_reset_cooldown: "Wait before requesting another verification code. After five failed attempts, wait for the challenge to expire.",
  monitor_setup_required: "Automatic checking needs Scheduler permission/setup. No new listing was started. Contact the owner to finish the setup.",
  invalid_template: "Enter the approved Meta template name and language code.",
  drive_unavailable: "Drive could not be read. Try again.",
};

export class ListingError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = "ListingError"; }
}

async function post<T>(body: unknown): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new ListingError("unauthorized", "Sign in again.");
  let res: Response;
  try {
    res = await fetch(EVENT_LISTING_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ListingError("network_error", "Couldn't reach the listing bot. If this is the first use, it may not be deployed yet.");
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* handled below */ }
  if (!res.ok || data?.ok !== true) {
    const code = typeof data?.error === "string" ? data.error : `http_${res.status}`;
    throw new ListingError(code, MESSAGES[code] ?? `The listing bot couldn't finish this request (${code}).`);
  }
  return data as T;
}

export const getListingSettings = () => post<{ settings: ListingSettings; notificationTemplate?: { templateName: string; language: string; bmsTemplateName?: string }; monitoring?: { active: boolean; error: string } }>({ action: "getSettings" });
export const saveListingDriveFolder = (month: string, folderUrl: string) =>
  post<{ folderUrl: string }>({ action: "saveDriveFolder", month, folderUrl });
export const saveListingSettings = (settings: ListingSettings) =>
  post<{ settings: ListingSettings }>({ action: "saveSettings", settings });
export const previewListings = (month: string, refreshDrive = false) =>
  post<{ month: string; driveFolder: string; scannedAt: string | null; settings: ListingSettings; events: ListingEvent[] }>(
    { action: "preview", month, refreshDrive });
export const generateListingText = (eventId: string, date: string) =>
  post<{ draft: { title: string; description: string; by: string } }>({ action: "generate", eventId, date });
export const saveListingText = (eventId: string, date: string, title: string, description: string) =>
  post<{ draft: { title: string; description: string; by: string } }>({ action: "saveDraft", eventId, date, title, description });
export const listEventEverywhere = (eventId: string, date: string, onlyPlatform?: "bookmyshow", platforms?: PlatformKey[]) =>
  post<{ record: ListingRecord }>({ action: "list", eventId, date, onlyPlatform, ...(platforms && !onlyPlatform ? { platforms } : {}) });
export const sendListingSummary = (month: string) =>
  post<{ sent: boolean; reason?: string; text?: string }>({ action: "notify", month });
export type StatusCheckResult = { bms: { checked: number; alreadyLive?: number; live?: number; pending?: number;
  needsAttention?: number; publishRequested?: number; details?: { title: string; state: string; status: string; message: string }[] };
  highape?: { checked: number; live?: number; error?: string; details?: { title: string; state: string; status: string; message: string }[] } | null;
  district?: { checked: number; failed: number; error?: string } | null };
export const checkListingStatus = (month: string, eventId?: string, date?: string) => post<StatusCheckResult>({ action: "checkStatus", month, eventId, date });
export const publishApprovedBms = (month: string) => post<StatusCheckResult>({ action: "publishApprovedBms", month });
export const saveListingNotificationTemplate = (name: string, language: string, kind?: "bms") =>
  post({ action: "saveNotificationTemplate", name, language, kind });
export const getBmsAuthStatus = () => post<{ pending: boolean; expired?: boolean; verified: boolean; alertSent: boolean; alertReason: string }>({ action: "bmsAuthStatus" });
export const verifyBmsOtp = (otp: string) => post({ action: "verifyBmsOtp", otp });
export const resetBmsAuth = () => post({ action: "resetBmsAuth" });

/**
 * A platform still needs listing unless it is done or already there.
 * "rejected" (BMS CHANGES) is on the platform already: the fix happens on
 * BookMyShow itself and the bot publishes it after, so it never needs re-listing.
 */
export { isDoneState as isDone } from "./listing-status";
