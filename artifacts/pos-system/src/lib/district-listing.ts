import { auth } from "./firebase";
import { EVENT_LISTING_ENDPOINT } from "./event-listing";

export type DistrictEvent = { eventId: string; date: string; title: string; districtId?: string; state: string; message?: string; prices?: { stag: number; couple: number } };
export type DistrictAuth = { reconnectRequired?: boolean; verified: boolean; pending: boolean; expired: boolean; alertSent?: boolean | null };
export type DistrictBatch = { id: string; status: string; events: DistrictEvent[]; expiresAt: number; mode: "draft" | "submit" };
export type DistrictStatus = { publisher: DistrictAuth; partner: DistrictAuth; batch: DistrictBatch | null; release?: string };
export async function districtAction(action: string, data: Record<string, unknown> = {}): Promise<DistrictStatus> {
  const user = auth.currentUser;
  if (!user) throw new Error("Please log in again.");
  const response = await fetch(EVENT_LISTING_ENDPOINT, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify({ action: "district", command: action, ...data }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.message || result.error || "District request failed.");
  return result.district;
}
