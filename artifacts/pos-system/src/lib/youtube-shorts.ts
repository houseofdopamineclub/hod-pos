import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";

export const YOUTUBE_ENDPOINT = `${HOD_API_BASE}/youtubeShortsAdmin`;

export type ReelStatus = "uploaded" | "uploading" | "stuck" | "due" | "scheduled" | "waiting" | "missed" | "failed";
export type Reel = {
  fileId: string; name: string; folderName: string; date: string | null; dueDate: string | null; status: ReelStatus;
  url: string; privacy: string; title: string; at: string; error: string; fails: number;
  proposedTitle?: string; missingContext?: boolean; context?: string; ownerTitle?: string;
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
  youtube_quota: "YouTube's daily quota is reached. Resume tomorrow.",
  youtube_seo_permission: "Use Allow text editing to grant metadata permission.",
  draft_changed: "Another session changed this draft. Refresh and review again.",
  draft_locked: "This update is being verified. Its draft cannot be edited.",
  channel_changed: "The connected channel changed. Scan and review again.",
  batch_busy: "An update is still running. Wait a few minutes before checking again.",
  invalid_metadata: "Use a title up to 100 characters, description up to 5,000 bytes and tags up to 500 bytes.",
  youtube_no_channel: "That Google account has no YouTube channel.",
  youtube_upload_refused: "YouTube refused the upload. Try again later.",
  youtube_upload_failed: "The upload failed. It will be retried.",
  daily_limit: "Today's upload limit is reached. Try the rest tomorrow.",
  invalid_schedule: "Pick a time at least 10 minutes from now (and within 6 months).",
  invalid_title: "Title can be at most 100 characters.",
  seo_conflict: "This video was changed on YouTube since the draft was made. Refresh and review again.",
  seo_permission: "Allow the bot to edit titles and descriptions first.",
  seo_too_many: "Approve at most 5 videos at a time.",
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

export async function post<T>(body: unknown): Promise<T> {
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

type DeviceStart = { session: string };

/**
 * Sends one video from this phone/computer straight to YouTube.
 * scheduleAt (ms) = YouTube keeps it private and publishes it at that time.
 */
export async function uploadFromDevice(
  file: File,
  opts: { title?: string; context?: string; scheduleAt?: number | null },
  onProgress: (pct: number) => void,
): Promise<DeviceVideo> {
  const start = await post<DeviceStart>({ action: "deviceStart", name: file.name, mimeType: file.type || "video/mp4", title: opts.title || "", context: opts.context || "", scheduleAt: opts.scheduleAt ?? null });
  const type = file.type || "video/mp4";
  // The server opens the YouTube upload session; this browser never gets an OAuth token.
  const session = start.session;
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

// ---- Public video copy (titles, descriptions, tags) ----
export type SeoText = { title: string; description: string; tags: string[] };
export type SeoState = "pending" | "verified" | "skipped" | "quota_limited" | "failed" | "uncertain" | "applying";
export type SeoRow = {
  videoId: string;
  original: SeoText & { categoryId: string; [k: string]: unknown };
  proposed: SeoText;
  revision: number; state: SeoState; missingContext: boolean; error?: string;
  sentAt?: number | null;
};
export type SeoPage<K extends string> = { rows: SeoRow[]; canWrite: boolean } & Record<K, string>;
export const seoScan = (pageToken?: string) => post<SeoPage<"nextPageToken">>({ action: "seoScan", ...(pageToken ? { pageToken } : {}) });
export const seoList = (after?: string) => post<SeoPage<"nextCursor"> & {scanNextPageToken?: string}>({ action: "seoList", ...(after ? { after } : {}) });
export const seoSave = (videoId: string, revision: number, proposed: SeoText) => post<{ row: SeoRow }>({ action: "seoSave", videoId, revision, proposed });
export const SEO_APPLY_MAX = 5;
export const seoApply = (items: { videoId: string; revision: number }[]) => post<{ rows: SeoRow[] }>({ action: "seoApply", items, approved: true });
export const seoConnect = () => post<{ url: string }>({ action: "seoConnect" });
/** Device files: pass name + title/context. Drive reels: pass fileId to use the saved owner title/context. */
export const metadataPreview = (args: { name: string; title?: string; context?: string; fileId?: string }) =>
  post<{ text: SeoText; missingContext: boolean }>({
    action: "metadataPreview", name: args.name,
    ...(args.title ? { title: args.title } : {}), ...(args.context ? { context: args.context } : {}), ...(args.fileId ? { fileId: args.fileId } : {}),
  });
export const saveUploadMetadata = (fileId: string, title: string, context: string) =>
  post<{ text: SeoText; missingContext?: boolean }>({ action: "saveUploadMetadata", fileId, title, context });
