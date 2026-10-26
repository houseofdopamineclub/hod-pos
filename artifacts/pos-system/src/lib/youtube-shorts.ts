import { auth } from "./firebase";

export const YOUTUBE_ENDPOINT = "https://asia-south1-hod-tickets.cloudfunctions.net/youtubeShortsAdmin";

export type ReelStatus = "uploaded" | "uploading" | "stuck" | "due" | "scheduled" | "waiting" | "missed" | "failed";
export type Reel = {
  fileId: string; name: string; folderName: string; date: string | null; dueDate: string | null; status: ReelStatus;
  url: string; privacy: string; title: string; at: string; error: string; fails: number;
};
export type YoutubeSettings = { folderUrl: string; enabled: boolean; daysBefore: number };
export type YoutubeStatus = {
  setUp: boolean;
  connection: { channelTitle: string; channelId: string; broken: boolean; connectedAt: number } | null;
  settings: YoutubeSettings;
  scannedAt: string | null;
  reels: Reel[];
  next: string | null;
};

const MESSAGES: Record<string, string> = {
  forbidden: "YouTube needs a signed-in Boss account.",
  forbidden_origin: "Use the official POS website.",
  youtube_not_set_up: "The YouTube keys are not set up on the server yet (see the setup steps).",
  youtube_not_connected: "Connect YouTube first.",
  youtube_reconnect: "Google logged the bot out. Press Connect YouTube again.",
  youtube_auth_failed: "Google refused the connection. Press Connect YouTube again.",
  youtube_quota: "YouTube's daily upload limit is reached. It continues tomorrow.",
  youtube_no_channel: "That Google account has no YouTube channel.",
  youtube_upload_refused: "YouTube refused the upload. Try again later.",
  youtube_upload_failed: "The upload failed. It will be retried.",
  daily_limit: "Already 4 uploads today (YouTube limit). It continues tomorrow.",
  reel_too_big: "This reel is too big (over 450 MB). Export a smaller file.",
  no_folder: "Paste the Reels Drive folder link first.",
  invalid_folder: "That isn't a Google Drive folder link.",
  invalid_days: "Days before must be 0–10.",
  drive_access_denied: "The bot can't open this Drive folder. Share it with “Anyone with the link” (Viewer).",
  drive_file_not_found: "Drive folder not found. Check the link.",
  drive_unavailable: "Drive could not be read. Try again.",
};

export class YoutubeError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = "YoutubeError"; }
}

async function post<T>(body: unknown): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new YoutubeError("unauthorized", "Sign in again.");
  let res: Response;
  try {
    res = await fetch(YOUTUBE_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new YoutubeError("network_error", "Couldn't reach the YouTube bot. If this is the first use, it may not be deployed yet.");
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* handled below */ }
  if (!res.ok || data?.ok !== true) {
    const code = typeof data?.error === "string" ? data.error : `http_${res.status}`;
    throw new YoutubeError(code, MESSAGES[code] ?? `The YouTube bot couldn't finish this request (${code}).`);
  }
  return data as T;
}

export const youtubeStatus = (refresh = false) => post<YoutubeStatus>({ action: "status", refresh });
export const saveYoutubeSettings = (settings: YoutubeSettings) => post<YoutubeStatus>({ action: "saveSettings", settings });
export const youtubeConnectUrl = () => post<{ url: string }>({ action: "connect" });
export const youtubeUploadNext = () =>
  post<{ uploaded: (Reel & { videoId: string }) | null; reason?: string }>({ action: "uploadNext" });
export const youtubeRetry = (fileId: string) => post<YoutubeStatus>({ action: "retry", fileId });
export const youtubeDisconnect = () => post<{ disconnected: boolean }>({ action: "disconnect" });
