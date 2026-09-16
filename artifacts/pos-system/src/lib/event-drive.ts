import { auth } from "./firebase";
import { getDefaultPrices } from "./event-drive-utils";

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
    throw new EventDriveApiError("network_error", 0, "The eventDriveImportAdmin endpoint is not deployed or unavailable.");
  }
  
  let data;
  try { data = await res.json(); } catch (e) { data = null; }
  
  if (!res.ok || data?.ok !== true) {
    if (res.status === 404 || res.status === 0 || res.status >= 500) {
      throw new EventDriveApiError("unavailable", res.status, "The eventDriveImportAdmin endpoint is not deployed or unavailable.");
    }
    const msg = data?.error || data?.message || "API request failed";
    throw new EventDriveApiError("api_error", res.status, msg);
  }
  return data;
}

export type DriveListResult = { folderId: string, files: { id: string, name: string }[] };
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
