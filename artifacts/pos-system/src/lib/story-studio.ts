import { auth } from "./firebase";

export type Reviewer = { phone: string; consent: boolean };
export type StorySettings = {
  enabled: boolean; notifyEnabled: boolean; prepareAt: string; count: number;
  reviewers: Reviewer[]; templateName: string; templateLanguage: string; wabaId: string;
  templateConfirmed: boolean; footageFolder: string; approvedClipIds: string[]; rightsConfirmed: boolean;
};
export type StoryStatus = "draft" | "approved" | "rejected" | "changes_requested" | "marked_posted" | "publishing" | "published" | "publish_unknown";
export type Story = {
  id: string; title: string; body: string; kind: "event" | "education" | "footage" | "weekly" | "photo" | "conversation" | "promo"; format?: "story" | "feed";
  eventTitle: string; eventDate: string; eventUrl: string; type: "image" | "video";
  status: StoryStatus; sourceLabel: string; sourceLinks: string[]; audio: "none" | "original";
  note?: string; assetPath?: string; thumbnailPath?: string; revising?: boolean; revisionCount?: number;
  original?: { title: string; body: string; style?: string; format?: string; assetPath?: string };
  renderError?: string;
  silentPath?: string; customEvent?: boolean;
  promo?: { look: string; logo: string; sound: "music" | "mix" | "clip"; copy: { title: string; artist: string; lines: string[] }; music: { trackId: string; name: string; safeForAds: boolean; start: number; auto?: boolean } | null };
  promoFacts?: { duration: number; bpm: number; shots: number; sound: string };
  publish?: { state: "pending" | "success" | "error" | "unknown" | "confirmed_manually" | "cleared"; mediaId?: string; error?: string; at?: number };
  lastRequest?: { note: string; applied?: string[]; unsupported?: string[]; summary?: string; state?: "queued" | "unsupported" | "restored"; at: number };
};
export type Batch = {
  id: string; date: string; status: "queued" | "generating" | "ai_waiting" | "ready" | "failed"; revision: number;
  stories: Story[]; warnings: string[]; error?: string; createdAt: number;
};
export type SourceScan = { folders: { label: string; url: string }[]; files: { id: string; name: string; mimeType: string; path: string }[]; warnings: string[] };
export type StudioStatus = {
  settings: StorySettings; sources: SourceScan | null; batch: Batch | null;
  history: { id: string; date: string; status: string }[]; manualPublishing: true; instagramConfigured?: boolean;
  schedule?: { date: string; status: string; error?: string } | null;
};

export const STORY_ENDPOINT = "https://asia-south1-hod-tickets.cloudfunctions.net/storyStudioAdmin";
export const REVIEW_URL_PREFIX = "https://asia-south1-hod-tickets.cloudfunctions.net/storyStudioReview#";

export const DEFAULT_SETTINGS: StorySettings = {
  enabled: false, notifyEnabled: false, prepareAt: "09:00", count: 7, reviewers: [],
  templateName: "hod_story_review_ready", templateLanguage: "en", wabaId: "", templateConfirmed: false,
  footageFolder: "", approvedClipIds: [], rightsConfirmed: false,
};

export const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

export async function storyRequest<T = Record<string, unknown>>(action: string, fields: Record<string, unknown> = {}): Promise<T> {
  await Promise.race([
    auth.authStateReady(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Sign-in is still loading. Please retry once it finishes.")), 10000)),
  ]);
  const user = auth.currentUser;
  if (!user || user.isAnonymous) throw new Error("Your secure POS session has expired. Log out, then sign in again as Boss.");
  let token: string;
  try { token = await user.getIdToken(); }
  catch { throw new Error("Your secure POS session could not be refreshed. Log out and sign in again as Boss."); }
  let response: Response;
  try {
    response = await fetch(STORY_ENDPOINT, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, ...fields }),
    });
  } catch { throw new Error("Network error reaching Story Studio. Check the connection and retry."); }
  const result = await response.json().catch(() => null);
  if (response.status === 401) throw new Error("Boss authorization is no longer valid. Log out and sign in again as Boss.");
  if (!response.ok || !result?.ok) throw new Error(result?.error || "Story Studio request failed. Retry in a moment.");
  return result as T;
}

// Signed media URLs live only in memory for this tab session; refetched before expiry.
const mediaCache = new Map<string, { url: string; filename: string; at: number }>();
const MEDIA_TTL = 8 * 60 * 1000;
export async function storyMedia(batchId: string, id: string, revision: number, download = false, thumbnail = false, noMusic = false) {
  const key = `${batchId}:${id}:${revision}:${download ? "d" : thumbnail ? "t" : "v"}${noMusic ? "n" : ""}`;
  const hit = mediaCache.get(key);
  if (hit && Date.now() - hit.at < MEDIA_TTL) return hit;
  const r = await storyRequest<{ url: string; filename: string }>("media", { batchId, id, ...(download ? { download: true } : {}), ...(thumbnail && !download ? { thumbnail: true } : {}), ...(noMusic ? { variant: "nomusic" } : {}) });
  const entry = { url: r.url, filename: r.filename, at: Date.now() };
  mediaCache.set(key, entry);
  return entry;
}
export const dropMedia = (batchId: string, id: string) => {
  for (const k of [...mediaCache.keys()]) if (k.startsWith(`${batchId}:${id}:`)) mediaCache.delete(k);
};

/** Starts a browser download of a signed media URL. */
export function saveFile(url: string, filename: string) {
  const a = document.createElement("a"); a.href = url; a.download = filename; a.rel = "noopener noreferrer"; a.target = "_self";
  document.body.appendChild(a); a.click(); a.remove();
}

export type Track = {
  id: string; name: string; moods: string[]; safeForAds: boolean; state: "pending" | "ready" | "failed"; error: string;
  duration: number; bpm: number; firstBeat: number; drop: number; suggestedStart: number; peaks: number[]; createdAt: number; lastUsedAt: number; size: number;
};
export type PromoChat = {
  id: string; revision: number; title: string; eventId: string; custom: { title: string; artist: string; date: string; time: string } | null; artistName: string;
  items: { id: string; name: string; video: boolean; duration: number; desc: string }[]; artist: { id: string; name: string } | null;
  settings: { trackId?: string; sound?: string; musicStart?: number | null; rights?: boolean; artistConsent?: boolean; hostLook?: string };
  messages: { role: "owner" | "bot"; text: string; at: number; action?: string }[]; plan: { length?: number } | null; planShown: boolean;
  versions: { n: number; batchId: string; date: string; at: number }[];
};
export type AiSpend = { month: string; spentInr: number; shots: number; capInr: number };
export type PromoEvent = { id: string; title: string; date: string; time: string; artist: string; hasPoster: boolean };
export const fmtSecs = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
