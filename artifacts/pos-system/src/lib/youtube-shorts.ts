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
  device: DeviceVideo[];
};
export type DeviceVideo = { videoId: string; url: string; title: string; name: string; privacy: string; publishAt: string; at: string };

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
  daily_limit: "Today's upload limit is reached. Try the rest tomorrow.",
  invalid_schedule: "Pick a time at least 10 minutes from now (and within 6 months).",
  invalid_title: "Title can be at most 90 characters.",
  invalid_file: "This file name can't be used.",
  video_not_found: "YouTube doesn't show this video. Check YouTube Studio.",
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

type DeviceStart = { token: string; metadata: unknown };

/**
 * Sends one video from this phone/computer straight to YouTube.
 * scheduleAt (ms) = YouTube keeps it private and publishes it at that time.
 */
export async function uploadFromDevice(
  file: File,
  opts: { title?: string; scheduleAt?: number | null },
  onProgress: (pct: number) => void,
): Promise<DeviceVideo> {
  const start = await post<DeviceStart>({ action: "deviceStart", name: file.name, title: opts.title || "", scheduleAt: opts.scheduleAt ?? null });
  const type = file.type || "video/mp4";
  let init: Response;
  try {
    init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${start.token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(file.size),
        "X-Upload-Content-Type": type,
      },
      body: JSON.stringify(start.metadata),
    });
  } catch {
    throw new YoutubeError("network_error", "Couldn't reach YouTube. Check the internet and try again.");
  }
  if (!init.ok) {
    const j: any = await init.json().catch(() => null);
    const reason = j?.error?.errors?.[0]?.reason;
    if (reason === "quotaExceeded" || reason === "uploadLimitExceeded") throw new YoutubeError("youtube_quota", MESSAGES.youtube_quota);
    throw new YoutubeError("youtube_upload_refused", MESSAGES.youtube_upload_refused);
  }
  const session = init.headers.get("Location");
  if (!session) throw new YoutubeError("youtube_upload_refused", MESSAGES.youtube_upload_refused);
  // XHR (not fetch) so the bar can show upload progress.
  const video = await new Promise<{ id: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", session);
    xhr.setRequestHeader("Content-Type", type);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100))); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); } catch { reject(new YoutubeError("youtube_upload_failed", MESSAGES.youtube_upload_failed)); }
      } else reject(new YoutubeError("youtube_upload_failed", "The upload failed. Try again."));
    };
    xhr.onerror = () => reject(new YoutubeError("network_error", "The upload was interrupted. Keep this page open and try again."));
    xhr.send(file);
  });
  const done = await post<{ video: DeviceVideo }>({ action: "deviceDone", videoId: video.id, name: file.name });
  onProgress(100);
  return done.video;
}
