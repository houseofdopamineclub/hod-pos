import { auth } from "./firebase";

export const EVENT_DRIVE_IMPORT_ENDPOINT = "https://asia-south1-hod-tickets.cloudfunctions.net/eventDriveImportAdmin";

export class EventDriveApiError extends Error {
  public code: string;
  public status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "EventDriveApiError";
  }
}

// Only display fixed, reviewed text. Backend messages and upstream response
// bodies can contain private URLs, tokens or internal project information.
const DRIVE_ERROR_MESSAGES: Record<string, string> = {
  gemini_auth_failed: "Gemini rejected its API credentials. Ask the owner to check the importer's Gemini key.",
  gemini_permission_denied: "Gemini denied access. Ask the owner to check API-key restrictions and Gemini API access.",
  gemini_rate_limited: "Gemini's request or quota limit was reached. Wait before retrying; if it continues, the owner should check quota and billing.",
  gemini_model_unavailable: "The importer's Gemini model was not found or is unavailable. Ask the owner to check the model configuration.",
  gemini_invalid_request: "Gemini rejected the poster-reading request. Ask support to check the importer request and key configuration.",
  gemini_unavailable: "Gemini could not read this poster. Retry later; if it continues, ask support to check the importer diagnostics.",
  gemini_timeout: "Gemini took too long to read this poster. Wait a moment, then retry.",
  gemini_network_error: "The importer could not connect to Gemini. Retry later; if it continues, ask support to check the connection.",
  gemini_not_configured: "Poster reading is not configured. Ask the owner to configure the importer's Gemini key.",
  storage_unavailable: "The poster could not be saved to storage. Retry later; if it continues, ask support to check storage access.",
  drive_file_not_found: "The Drive folder or poster was not found. Check that it still exists and is shared with the importer.",
  drive_access_denied: "The importer cannot access this Drive folder or poster. Check its sharing permissions.",
  drive_download_denied: "Drive does not allow the importer to download this poster. Check its download and sharing permissions.",
  drive_timeout: "Drive took too long to respond. Wait a moment, then retry.",
  drive_invalid_fields: "Drive rejected the importer's file-details request. Ask support to check the importer.",
  drive_invalid_response: "Drive did not return usable poster data. Retry later; if it continues, ask support to check the importer.",
  drive_file_not_in_folder: "This poster is no longer in the selected folder. Refresh the Drive import.",
  drive_file_not_in_subtree: "This poster moved outside the selected folder tree. Refresh the Drive import.",
  invalid_folder_url: "Enter a valid Google Drive folder link.",
  invalid_folder_id: "The Drive folder reference is invalid. Enter the folder link again.",
  invalid_file_id: "The Drive poster reference is invalid. Refresh the Drive import.",
  invalid_source_key: "The imported poster reference is invalid. Extract the poster again.",
  too_many_images: "This folder has more than 30 new posters. Use a week folder link for now, or ask support to update the Drive importer.",
  too_many_items: "Publish no more than 30 posters at a time.",
  too_many_files: "This folder contains too many files. Select a smaller folder.",
  too_many_folders: "This folder contains too many subfolders. Select a smaller folder.",
  drive_traversal_limit: "This folder tree is too large to scan. Select a smaller folder.",
  canonical_image_missing: "No INSTA POST or square poster was found. Select a folder containing the event poster.",
  ambiguous_canonical_images: "More than one event poster was found in one folder. Keep one INSTA POST or square poster and retry.",
  manifest_required: "The folder scan has expired. Start the Drive import again.",
  empty_image: "This Drive poster file is empty. Replace it with a valid image.",
  image_too_large: "Poster images must be 10 MB or smaller.",
  unsupported_image: "Use a JPEG, PNG or WebP event poster.",
  mime_mismatch: "The poster's file type does not match its contents. Re-export the poster as JPEG, PNG or WebP.",
  vision_invalid_json: "Gemini did not return usable event details. Retry the poster; if it continues, ask support to check the importer.",
  import_busy: "This poster is already being processed. Wait before retrying.",
  rate_limited: "The importer's limit was reached. Wait before retrying.",
  source_not_imported: "Extract this poster before publishing it.",
  draft_required: "Extract this poster again from your current Boss session before publishing.",
  invalid_action: "The importer request is invalid. Refresh the POS; if it continues, ask support to check the importer.",
  invalid_item: "Some event details are invalid. Review the selected events.",
  invalid_title: "Enter a valid event title.",
  invalid_dj: "Enter valid DJ details.",
  invalid_date: "Enter a valid event date.",
  invalid_stag_price: "Enter a valid stag price.",
  invalid_couple_price: "Enter a valid couple price.",
  price_policy_mismatch: "The event prices do not match the current price rules. Refresh and review the prices.",
  source_already_claimed: "This poster has already been imported. Review the existing event.",
  published_duplicate: "This event has already been published.",
  duplicate_check_limit: "Too many events share this date. Review existing events before importing.",
  unauthorized: "Your session is not authorized. Sign in again with a Boss account.",
  forbidden: "Drive import requires an authorized Boss account.",
  forbidden_origin: "Drive import is not allowed from this website. Use the official POS.",
  method_not_allowed: "The importer request method is invalid. Ask support to check the POS.",
  service_unavailable: "The importer could not complete this request. Retry later; if it continues, ask support to check the diagnostics.",
};

export function describeDriveError(status: number, data: unknown): EventDriveApiError {
  const code = data && typeof data === "object" && !Array.isArray(data)
    ? (data as { error?: unknown }).error : undefined;
  if (typeof code === "string" && Object.prototype.hasOwnProperty.call(DRIVE_ERROR_MESSAGES, code)) {
    return new EventDriveApiError(code, status, `${DRIVE_ERROR_MESSAGES[code]} (${code})`);
  }
  // An unrecognised response is not evidence that the function is undeployed.
  const message = status === 401 ? "Your session expired. Sign in again."
    : status === 403 ? "The importer denied this request. Check that you are signed in as Boss."
    : status === 429 ? "The import request limit was reached. Wait before retrying."
    : status === 404 ? "The import service could not be reached at its configured address. Ask support to check the endpoint."
    : "The importer could not complete this request. Retry later; if it continues, ask support to check the diagnostics.";
  const safeStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
  return new EventDriveApiError("api_error", safeStatus, `${message}${safeStatus ? ` (HTTP ${safeStatus})` : ""}`);
}

async function postDrive(body: any): Promise<any> {
  const user = auth.currentUser;
  if (!user) {
    throw new EventDriveApiError("unauthorized", 401, "Login required");
  }
  const token = await user.getIdToken();
  let res;
  try {
    res = await fetch(EVENT_DRIVE_IMPORT_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });
  } catch (err) {
    throw new EventDriveApiError("network_error", 0, "Could not reach the Drive importer. Check your internet connection and retry; if it continues, ask support to check service access. (network_error)");
  }
  
  let data;
  try { data = await res.json(); } catch (e) { data = null; }
  
  if (!res.ok || data?.ok !== true) {
    throw describeDriveError(res.status, data);
  }
  return data;
}

export type DriveListResult = {
  folderId: string;
  files: { id: string, name: string }[];
  issues?: { code: string; folderPath: string; message: string }[];
  /** Posters skipped because their event is already listed. */
  alreadyListed?: number;
  /** New posters left for the next fetch (max 30 per fetch). */
  remaining?: number;
};
export type DriveExtractResult = {
  item: {
    sourceKey: string;
    fileId: string;
    fileName: string;
    image: string;
    title: string;
    dj: string;
    date: string;
    stagPrice: number | null;
    couplePrice: number | null;
    warnings: string[];
    duplicate: boolean;
  }
};
export type DrivePublishItem = {
  sourceKey: string;
  title: string;
  dj: string;
  date: string;
  stagPrice: number | null;
  couplePrice: number | null;
};
export type DrivePublishResult = {
  results: {
    sourceKey: string;
    status: 'published' | 'duplicate' | 'error';
    eventId?: string;
    error?: string;
  }[]
};

export async function listDriveFolder(folderUrl: string): Promise<DriveListResult> {
  const data = await postDrive({ action: "list", folderUrl });
  if (!data || !data.folderId || !Array.isArray(data.files)) {
    throw new EventDriveApiError("invalid_response", 200, "Invalid list response");
  }
  if (data.files.length > 30) {
     data.files = data.files.slice(0, 30);
  }
  return data as DriveListResult;
}

export async function extractDriveFile(folderId: string, fileId: string): Promise<DriveExtractResult> {
  const data = await postDrive({ action: "extract", folderId, fileId });
  if (!data || !data.item || !data.item.sourceKey) {
    throw new EventDriveApiError("invalid_response", 200, "Invalid extract response");
  }
  return data as DriveExtractResult;
}

export async function publishDriveItems(items: DrivePublishItem[]): Promise<DrivePublishResult> {
  const data = await postDrive({ action: "publish", items });
  if (!data || !Array.isArray(data.results)) {
    throw new EventDriveApiError("invalid_response", 200, "Invalid publish response");
  }
  return data as DrivePublishResult;
}
