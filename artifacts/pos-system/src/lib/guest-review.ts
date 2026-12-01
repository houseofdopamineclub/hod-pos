import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";

export const GUEST_REVIEW_ENDPOINT = `${HOD_API_BASE}/guestReviewAdmin`;
export const GUEST_TEMPLATE = "hod_visit_review_v1";
export const OWNER_TEMPLATE = "hod_review_report_v1";
export const GUEST_MESSAGE =
  "Hi {{1}}, thank you for visiting HOD — House of Dopamine on {{2}}. We hope you got home safely. When you have a moment, please tell us how your evening was so we can make your next visit even better. Please share your honest feedback by leaving a review on Google.";

export type ReviewOwner = { phone: string; consent: boolean };
export type ReviewSettings = {
  enabled: boolean; consentConfirmed: boolean; wabaId: string; owners: ReviewOwner[];
  guestTemplate: string; ownerTemplate: string;
};
export type TemplateState = { status: string; category: string };
export type ReviewStatus = {
  settings: ReviewSettings;
  readiness: { guest: TemplateState; owner: TemplateState; google: boolean; error?: string };
  summary: { attempted: number; sent: number; delivered: number; failed: number; pending: number; clicked: number; skipped: number };
  rows: { id: string; name: string; phone: string; status: string; reason: string; clickedAt: string | null; deliveredAt: string | null }[];
  report: null | { text: string; status: string };
  suppressions: { id: string; phone: string; reviewed: boolean; optOut: boolean }[];
};

export class GuestReviewError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export async function guestReviewRequest(body: Record<string, unknown>): Promise<Partial<ReviewStatus> & Record<string, unknown>> {
  const user = auth.currentUser;
  if (!user) throw new GuestReviewError("forbidden", "Boss login is required.");
  let res: Response;
  try {
    res = await fetch(GUEST_REVIEW_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify(body), cache: "no-store", referrerPolicy: "no-referrer",
    });
  } catch {
    throw new GuestReviewError("network", "guestReviewAdmin is unreachable or not deployed. Nothing was changed.");
  }
  let json: any = null;
  try { json = await res.json(); } catch { /* below */ }
  if (!res.ok || !json || json.ok === false || json.error) {
    const code = typeof json?.error === "string" ? json.error : `http_${res.status}`;
    const msg = typeof json?.message === "string" ? json.message : `guestReviewAdmin rejected the request (${code}). No success was reported.`;
    throw new GuestReviewError(code, msg);
  }
  return json;
}
