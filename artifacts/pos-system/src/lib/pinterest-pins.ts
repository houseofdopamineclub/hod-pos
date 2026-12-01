import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";
import type { Reel } from "./youtube-shorts";

export const PINTEREST_ENDPOINT = `${HOD_API_BASE}/pinterestAdmin`;

export type PinterestSettings = { enabled: boolean; boardName: string; folderUrl: string; daysBefore: number };
export type PinterestStatus = {
  setUp: boolean;
  connection: { username: string; accountType: string; broken: boolean; connectedAt: number } | null;
  settings: PinterestSettings;
  scannedAt: string | null;
  reels: Reel[]; // status "uploaded" = pinned
  next: string | null;
};

const MESSAGES: Record<string, string> = {
  forbidden: "Pinterest needs a signed-in Boss account.",
  forbidden_origin: "Use the official POS website.",
  pinterest_not_set_up: "The Pinterest app keys are not set up on the server yet (see the setup steps).",
  pinterest_not_connected: "Connect Pinterest first.",
  pinterest_reconnect: "Pinterest logged the bot out. Press Connect Pinterest again.",
  pinterest_auth_failed: "Pinterest refused the connection. Press Connect Pinterest again.",
  pinterest_forbidden: "Pinterest refused this (permission). Check the app's access level on developers.pinterest.com.",
  pinterest_rate_limited: "Pinterest says too many requests. It continues tomorrow.",
  pinterest_refused: "Pinterest refused the Pin. Try again later.",
  pinterest_upload_failed: "The video upload to Pinterest failed. Press Retry.",
  pinterest_video_rejected: "Pinterest couldn't process this video (use MP4/MOV, 4 sec – 15 min).",
  pinterest_processing_slow: "Pinterest is still processing the video. Press Retry in a few minutes.",
  pinterest_failed: "The Pin failed. Press Retry.",
  daily_limit: "Today's Pin limit is reached. Try the rest tomorrow.",
  reel_too_big: "This reel is too big (over 450 MB). Export a smaller file.",
  no_folder: "Set the Reels Drive folder on the ▶ YouTube tab first.",
  invalid_board: "Board name must be 2–50 characters.",
  invalid_file: "This file can't be used.",
  drive_access_denied: "The bot can't open the Reels Drive folder. Share it with “Anyone with the link” (Viewer).",
  drive_file_not_found: "Reels Drive folder not found. Check the link on the ▶ YouTube tab.",
  drive_unavailable: "Drive could not be read. Try again.",
};

export class PinterestError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = "PinterestError"; }
}

async function post<T>(body: unknown): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new PinterestError("unauthorized", "Sign in again.");
  let res: Response;
  try {
    res = await fetch(PINTEREST_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new PinterestError("network_error", "Couldn't reach the Pinterest bot. If this is the first use, it may not be deployed yet.");
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* handled below */ }
  if (!res.ok || data?.ok !== true) {
    const code = typeof data?.error === "string" ? data.error : `http_${res.status}`;
    const detail = typeof data?.detail === "string" && data.detail ? ` (Pinterest: ${data.detail})` : "";
    throw new PinterestError(code, (MESSAGES[code] ?? `The Pinterest bot couldn't finish this request (${code}).`) + detail);
  }
  return data as T;
}

export const pinterestStatus = (refresh = false) => post<PinterestStatus>({ action: "status", refresh });
export const savePinterestSettings = (settings: { enabled: boolean; boardName: string }) =>
  post<PinterestStatus>({ action: "saveSettings", settings });
export const pinterestConnectUrl = () => post<{ url: string }>({ action: "connect" });
export const pinterestPinNext = () =>
  post<{ pinned: (Reel & { pinId: string }) | null; reason?: string }>({ action: "pinNext" });
export const pinterestRetry = (fileId: string) => post<PinterestStatus>({ action: "retry", fileId });
export const pinterestDisconnect = () => post<{ disconnected: boolean }>({ action: "disconnect" });
