import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";

export type GbpSettings = {
  folders: { food: string; ambience: string; people: string };
};
export type GbpLocation = {
  name: string; title: string; address: string;
  latitude: number | null; longitude: number | null; mapsUrl: string;
};
export type GbpCheck = {
  waitingForPhotos?: boolean;
  key: string; label: string; state: "passed" | "warning" | "failed"; detail: string;
  folders?: { name: string; id: string }[];
  files?: { name: string; id: string; mimeType: string }[];
  imageCount?: number; scannedFolders?: number; truncated?: boolean; scanVersion?: number;
};
export type GbpStatus = {
  mode: "read_only"; setUp: boolean;
  settings: GbpSettings; connection: { connectedAt: number; broken: boolean; scopes: string[] } | null;
  location: GbpLocation | null; locations: GbpLocation[];
  sharedEventFolders: Record<string, string>;
  report: { at: number; month: string; checks: GbpCheck[] } | null;
  locationsCheckedAt: number | null;
};
export const GBP_ENDPOINT = `${HOD_API_BASE}/googleBusinessAdmin`;
export async function gbpRequest<T = GbpStatus>(action: string, fields: Record<string, unknown> = {}): Promise<T> {
  // A stored POS role is not a Firebase session. Wait for persistence restoration;
  // never create an anonymous session or replay a public mutation to "fix" auth.
  await Promise.race([
    auth.authStateReady(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Sign-in is still loading. Please retry once it finishes.")), 10000)),
  ]);
  const user = auth.currentUser;
  if (!user || user.isAnonymous) throw new Error("Your secure POS session has expired. Log out, then sign in again as Boss. Your Google connection is still saved.");
  let token: string;
  try { token = await user.getIdToken(); }
  catch { throw new Error("Your secure POS session could not be refreshed. Log out and sign in again as Boss; do not reconnect Google."); }
  const response = await fetch(GBP_ENDPOINT, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...fields }),
  });
  const result = await response.json().catch(() => null);
  if (response.status === 401 || (response.status === 403 && /Boss|connection/i.test(result?.error || "")))
    throw new Error("Boss authorization is no longer valid. Log out and sign in again as Boss. No public action was started by this request.");
  if (!response.ok || !result?.ok) throw new Error(result?.error || "Google Business request failed. Check the connection and retry.");
  return result;
}
