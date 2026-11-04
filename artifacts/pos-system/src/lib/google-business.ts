import { auth } from "./firebase";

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
export const GBP_ENDPOINT = "https://asia-south1-hod-tickets.cloudfunctions.net/googleBusinessAdmin";
export async function gbpRequest<T = GbpStatus>(action: string, fields: Record<string, unknown> = {}): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in as Boss to manage Google Business Profile.");
  const response = await fetch(GBP_ENDPOINT, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify({ action, ...fields }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) throw new Error(result?.error || "Google Business request failed. Check the connection and retry.");
  return result;
}
