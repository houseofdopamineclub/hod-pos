import { auth } from "./firebase";

export const EVENT_LISTING_ENDPOINT = "https://asia-south1-hod-tickets.cloudfunctions.net/eventListingAdmin";

export type PlatformKey = "highape" | "sortmyscene" | "bookmyshow" | "eventbrite" | "skillbox";
export const PLATFORMS: { key: PlatformKey; label: string }[] = [
  { key: "highape", label: "HighApe" },
  { key: "sortmyscene", label: "SortMyScene" },
  { key: "bookmyshow", label: "BookMyShow" },
  { key: "eventbrite", label: "Eventbrite" },
  { key: "skillbox", label: "SkillBox" },
];

export type PlatformResult = {
  state: "listed" | "live" | "review" | "existing" | "failed" | "needs_otp" | "rejected" | string;
  url: string; error: string; note: string; at: string;
};
export type ListingRecord = {
  eventId: string; date: string; title: string; running: boolean;
  platforms: Partial<Record<PlatformKey, PlatformResult>>;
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
export type ListingSettings = { bmsPrices: BmsPrices };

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
  invalid_price: "Enter whole-rupee BookMyShow prices.",
  bms_price_too_low: "BookMyShow needs every price above ₹100 (or all 0 to skip BookMyShow).",
  too_many_events: "Too many events in this month.",
  drive_access_denied: "The bot can't open this month's Drive folder. Share it with the Firebase account.",
  drive_file_not_found: "Drive folder not found. Check the link on the Meta Ads tab.",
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

export const getListingSettings = () => post<{ settings: ListingSettings }>({ action: "getSettings" });
export const saveListingSettings = (settings: ListingSettings) =>
  post<{ settings: ListingSettings }>({ action: "saveSettings", settings });
export const previewListings = (month: string, refreshDrive = false) =>
  post<{ month: string; driveFolder: string; scannedAt: string | null; settings: ListingSettings; events: ListingEvent[] }>(
    { action: "preview", month, refreshDrive });
export const generateListingText = (eventId: string, date: string) =>
  post<{ draft: { title: string; description: string; by: string } }>({ action: "generate", eventId, date });
export const saveListingText = (eventId: string, date: string, title: string, description: string) =>
  post<{ draft: { title: string; description: string; by: string } }>({ action: "saveDraft", eventId, date, title, description });
export const listEventEverywhere = (eventId: string, date: string) =>
  post<{ record: ListingRecord }>({ action: "list", eventId, date });
export const sendListingSummary = (month: string) =>
  post<{ sent: boolean; reason?: string; text?: string }>({ action: "notify", month });

/**
 * A platform still needs listing unless it is done or already there.
 * "rejected" (BMS CHANGES) is on the platform already: the fix happens on
 * BookMyShow itself and the bot publishes it after, so it never needs re-listing.
 */
export const isDone = (r?: PlatformResult) => !!r && ["listed", "live", "review", "existing", "rejected"].includes(r.state);
