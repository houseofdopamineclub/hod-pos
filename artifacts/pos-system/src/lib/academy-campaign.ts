// HOD DJ Academy campaign admin client — external Firebase function.
import { auth } from "./firebase";

const ENDPOINT = "https://asia-south1-hod-tickets.cloudfunctions.net/academyCampaignAdmin";
const TIMEOUT_MS = 30000;

export type FollowUp = "not_contacted" | "contacted" | "advance_paid" | "enrolled";
export const FOLLOW_UPS: FollowUp[] = ["not_contacted", "contacted", "advance_paid", "enrolled"];

export interface AcademyLead {
  id: string; name: string; email: string; phone: string; state: string;
  deliveryStatus: string; joining?: string; advance?: string; category?: string; optedOut?: boolean;
  followUp?: FollowUp; submittedAtMs?: number; sentAtMs?: number;
  errorCode?: string | null; errorMessage?: string | null;
}
export interface AcademyCounts {
  imported: number; sent: number; delivered: number; read: number; completed: number;
  qualified: number; advancePaid: number; failed: number; unknown: number; optedOut: number;
  sending: number; pending: number; awaitingDelivery: number;
}
export interface AcademyCampaign {
  state: string; templateStatus: string; lastError?: string | null;
  importReport?: { added?: number; blocked?: number; duplicates?: number; invalid?: number } | null;
}
export interface AcademyListResult { campaign: AcademyCampaign; leads: AcademyLead[]; counts: AcademyCounts }

const REASONS: Record<string, string> = {
  forbidden: "Boss access required.",
  invalid_input: "The request was not valid.",
  import_too_large: "File is larger than 2 MB.",
  csv_required: "Upload the Meta lead export as a CSV, or a ZIP containing a CSV.",
  missing_columns: "The CSV is missing required columns (name, email, phone). Use the original Meta export.",
  invalid_csv: "The CSV could not be read. Re-download it from Meta.",
  invalid_zip: "The ZIP could not be read or has no CSV inside.",
  pause_before_import: "Pause the campaign before importing more leads.",
  campaign_capacity: "This campaign has reached its lead limit.",
  import_first: "Import leads before launching.",
  no_pending_recipients: "All invitations have already been processed. Nothing will be resent.",
  form_not_ready: "Publish the branded HOD form before launching any new invitations.",
  template_not_approved: "The WhatsApp template is not approved yet.",
  wrong_sender: "The WhatsApp sender number does not match the academy campaign.",
  sender_not_configured: "WhatsApp sender is not configured.",
  meta_rejected: "Meta rejected the request. Check the template and sender in Meta.",
  meta_outcome_unknown: "Meta did not confirm the outcome. Do not repeat; refresh to check.",
  not_found: "Lead not found.",
};

export class AcademyApiError extends Error {
  constructor(public readonly reason: string, message: string) { super(message); this.name = "AcademyApiError"; }
}

export function currentUid() { return auth.currentUser?.uid ?? null; }

async function call(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const user = auth.currentUser;
  if (!user) throw new AcademyApiError("forbidden", "Boss login required.");
  const idToken = await user.getIdToken();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
      body: JSON.stringify(body), signal: ctrl.signal,
    });
  } catch {
    throw new AcademyApiError("network", "Network error. Check the connection and try again.");
  } finally { clearTimeout(t); }
  let json: Record<string, unknown> | null = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  if (res.ok && json?.ok) return json;
  const reason = typeof json?.reason === "string" ? json.reason : res.status === 403 ? "forbidden" : "error";
  throw new AcademyApiError(reason, REASONS[reason] || "Academy campaign service unavailable.");
}

const ZERO: AcademyCounts = { imported: 0, sent: 0, delivered: 0, read: 0, completed: 0, qualified: 0, advancePaid: 0, failed: 0, unknown: 0, optedOut: 0, sending: 0, pending: 0, awaitingDelivery: 0 };

export async function academyList(): Promise<AcademyListResult> {
  const j = await call({ action: "list" });
  return {
    campaign: (j.campaign as AcademyCampaign) || { state: "idle", templateStatus: "unknown" },
    leads: Array.isArray(j.leads) ? (j.leads as AcademyLead[]) : [],
    counts: { ...ZERO, ...((j.counts as Partial<AcademyCounts>) || {}) },
  };
}
export async function academyImport(filename: string, base64: string) {
  const j = await call({ action: "import", filename, base64, consentConfirmed: true });
  const r = (j.importReport || j) as Record<string, unknown>;
  return { added: Number(r.added) || 0, blocked: Number(r.blocked) || 0, duplicates: Number(r.duplicates) || 0, invalid: Number(r.invalid) || 0 };
}
export async function academyTemplateStatus(): Promise<string> {
  const j = await call({ action: "template_status" });
  return String(j.templateStatus || "unknown");
}
export async function academyStart() { await call({ action: "start", confirmLaunch: true }); }
export async function academyPause() { await call({ action: "pause" }); }
export async function academyFollowUp(leadId: string, followUp: FollowUp) { await call({ action: "follow_up", leadId, followUp }); }
export type ExportScope = "all" | "qualified" | "completed";
export async function academyExport(scope: ExportScope) {
  const j = await call({ action: "export", scope });
  return { filename: String(j.filename || "academy-leads.xlsx"), base64: String(j.base64 || ""), mimeType: String(j.mimeType || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") };
}
export interface AcademyChat { phone: string; lastInboundAtMs: number | null; replyWindowOpen: boolean; optedOut: boolean }
export async function academyChat(leadId: string): Promise<AcademyChat> {
  const j = await call({ action: "chat", leadId });
  return {
    phone: String(j.phone || ""),
    lastInboundAtMs: typeof j.lastInboundAtMs === "number" ? j.lastInboundAtMs : null,
    replyWindowOpen: j.replyWindowOpen === true,
    optedOut: j.optedOut === true,
  };
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result || ""); resolve(s.slice(s.indexOf(",") + 1)); };
    r.onerror = () => reject(new Error("Could not read file."));
    r.readAsDataURL(file);
  });
}

export const TEMPLATE_PREVIEW = "Hi {{1}}, *you’ve been selected to join HOD DJ Academy’s priority waitlist!*\n\nThank you for expressing your interest in learning to DJ with us.\n\nLearn DJing in *12 weeks* with experienced DJs and hands-on practice at *HOD, Koramangala, Bengaluru.*\n\n*Early-bird course fees start at ₹50,000.*\n\nTell us how soon you’d like to join and whether you’re ready to pay a booking advance if the batch suits you.\n\nTap below to complete your details. Our admissions team will contact you with batch information and next steps.\n\n*This invitation does not confirm admission or reserve a seat.*\nReply STOP to opt out.";
export const SCOPED_TEMPLATE_PREVIEW = TEMPLATE_PREVIEW.replace("Reply STOP to opt out.", "Reply STOP to stop HOD DJ Academy updates.");
export const TEMPLATE_CTA = "Join the waitlist";

export const CATEGORY_LABEL: Record<string, string> = { priority: "Priority", ready: "Ready", needs_discussion: "Needs discussion", exploring: "Exploring" };
export const JOINING_LABEL: Record<string, string> = { immediately: "Immediately", week: "Within a week", exploring: "Just exploring" };
export const ADVANCE_LABEL: Record<string, string> = { yes: "Ready to pay advance", no: "No advance yet" };
export const isQualified = (c?: string) => c === "priority" || c === "ready";
export const human = (s?: string) => (s || "").replace(/_/g, " ");
