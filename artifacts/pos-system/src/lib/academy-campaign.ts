// HOD DJ Academy campaign admin client — external Firebase function.
import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";

const ENDPOINT = `${HOD_API_BASE}/academyCampaignAdmin`;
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
export interface SelectedTemplate { id: string; name: string; body: string; button?: { type: string; text: string; url?: string; phone?: string } | null; category?: string; status?: string }
export interface AcademyCampaign {
  id?: string; name?: string; selectedTemplateId?: string | null; selectedTemplate?: SelectedTemplate | null;
  state: string; templateStatus: string; lastError?: string | null;
  importReport?: { added?: number; blocked?: number; previouslyContacted?: number; duplicates?: number; invalid?: number } | null;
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
  template_not_approved: "This template is not approved by Meta (checked again just now).",
  wrong_sender: "The WhatsApp sender number does not match the academy campaign.",
  sender_not_configured: "WhatsApp sender is not configured.",
  meta_rejected: "Meta rejected the request. Check the template and sender in Meta.",
  meta_outcome_unknown: "Meta did not confirm the outcome. Do not repeat; refresh to check.",
  not_found: "Not found.",
  preview_required: "Open a launch preview first. Launch now needs a fresh preview.",
  preview_expired: "The launch preview expired. Open a new preview.",
  template_not_selectable: "Only approved Marketing templates with the academy button can be selected.",
  rate_limited: "Too many test sends. Wait a little and try again.",
  invalid_template: "The template is not valid. Check body, examples and button.",
  name_taken: "A campaign with this name already exists.",
  template_invalid: "The template is not valid.",
  academy_opted_out: "This person opted out of HOD DJ Academy messages. Do not contact them.",
  invitation_expired: "This lead's form invitation has expired, so the Academy button cannot be sent.",
  followup_rate_limited: "A template follow-up was already sent to this person in the last 24 hours. Wait before sending another.",
  template_immutable: "This template cannot be changed. Edit it as a new version.",
  template_capacity: "Template limit reached. Remove unused drafts in Meta or contact support.",
  template_not_selected: "Select an approved template for this campaign before launching.",
  test_confirmation_required: "Confirm the test number is your own before sending.",
  test_already_reserved: "This test request is already in progress or used. Check your phone before sending a new test.",
  recipient_opted_out: "That number has opted out. Nothing was sent.",
  academy_marketing_required: "Only an approved Marketing template with the Academy button can be used for this campaign.",
  launch_confirmation_required: "Launch must be confirmed explicitly.",
  launch_preview_expired: "The launch preview expired. Open a new preview.",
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
  let msg = REASONS[reason] || "Academy campaign service unavailable.";
  if (reason === "template_invalid" && typeof json?.detail === "string" && json.detail.trim()) msg = `${msg} ${json.detail.trim().slice(0, 300)}`;
  throw new AcademyApiError(reason, msg);
}

const ZERO: AcademyCounts = { imported: 0, sent: 0, delivered: 0, read: 0, completed: 0, qualified: 0, advancePaid: 0, failed: 0, unknown: 0, optedOut: 0, sending: 0, pending: 0, awaitingDelivery: 0 };

export const DEFAULT_CAMPAIGN_ID = "hod-dj-academy-waitlist";
const cid = (campaignId?: string) => campaignId || DEFAULT_CAMPAIGN_ID;

export async function academyList(campaignId?: string): Promise<AcademyListResult> {
  const j = await call({ action: "list", campaignId: cid(campaignId) });
  return {
    campaign: (j.campaign as AcademyCampaign) || { state: "idle", templateStatus: "unknown" },
    leads: Array.isArray(j.leads) ? (j.leads as AcademyLead[]) : [],
    counts: { ...ZERO, ...((j.counts as Partial<AcademyCounts>) || {}) },
  };
}
export async function academyImport(filename: string, base64: string, campaignId?: string) {
  const j = await call({ action: "import", filename, base64, consentConfirmed: true, campaignId: cid(campaignId) });
  const r = (j.importReport || j) as Record<string, unknown>;
  return { added: Number(r.added) || 0, blocked: Number(r.blocked) || 0, previouslyContacted: Number(r.previouslyContacted) || 0, duplicates: Number(r.duplicates) || 0, invalid: Number(r.invalid) || 0 };
}
export async function academyTemplateStatus(campaignId?: string): Promise<string> {
  const j = await call({ action: "template_status", campaignId: cid(campaignId) });
  return String(j.templateStatus || "unknown");
}
/** Legacy start; server now requires previewId. Prefer academyStartWithPreview. */
export async function academyStart(campaignId?: string, previewId?: string) { await call({ action: "start", confirmLaunch: true, campaignId: cid(campaignId), ...(previewId ? { previewId } : {}) }); }
export async function academyPause(campaignId?: string) { await call({ action: "pause", campaignId: cid(campaignId) }); }
export async function academyFollowUp(leadId: string, followUp: FollowUp, campaignId?: string) { await call({ action: "follow_up", leadId, followUp, campaignId: cid(campaignId) }); }
export type ExportScope = "all" | "qualified" | "completed";
export async function academyExport(scope: ExportScope, campaignId?: string) {
  const j = await call({ action: "export", scope, campaignId: cid(campaignId) });
  return { filename: String(j.filename || "academy-leads.xlsx"), base64: String(j.base64 || ""), mimeType: String(j.mimeType || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") };
}
export interface AcademyChat { phone: string; lastInboundAtMs: number | null; replyWindowOpen: boolean; optedOut: boolean }
export async function academyChat(leadId: string, campaignId?: string): Promise<AcademyChat> {
  const j = await call({ action: "chat", leadId, campaignId: cid(campaignId) });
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

// ---------- Workspace: templates + named campaigns ----------
export type TemplateCategory = "MARKETING" | "UTILITY" | "AUTHENTICATION";
export type ButtonType = "NONE" | "ACADEMY" | "URL" | "PHONE";
export type TemplateStatus = "DRAFT" | "SUBMITTING" | "PENDING" | "APPROVED" | "REJECTED" | "PAUSED" | "DISABLED" | "SUBMISSION_UNKNOWN";
export interface Draft {
  label: string; category: TemplateCategory; language: "en"; body: string; examples: string[];
  button: { type: ButtonType; text: string; url?: string; phone?: string };
  utilityConfirmed: boolean; securityRecommendation: boolean; expiryMinutes: number;
}
export interface Template extends Draft {
  id: string; name: string; status: TemplateStatus; actualCategory?: string | null; reason?: string | null;
  metaId?: string | null; createdAtMs?: number; versionOf?: string | null; matches?: boolean;
}
export interface CampaignSummary { id: string; name: string; selectedTemplateId?: string | null; state?: string; [k: string]: unknown }
export interface Workspace { templates: Template[]; campaigns: CampaignSummary[]; sender: string; defaultDraft: Draft }
export interface LaunchPreview {
  previewId: string; campaignName: string; templateName: string; templateBody: string; buttonText: string; sender: string;
  eligible: number; blocked: number; alreadyContacted: number; failed: number; unknown: number; expiresAtMs: number;
}
export interface TestResult { state: "sent" | "failed" | "unknown"; errorCode?: string; messageId?: string }

export async function academyWorkspace(action: string, payload: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return call({ action, ...payload });
}
export async function getWorkspace(): Promise<Workspace> {
  const j = await academyWorkspace("workspace");
  return {
    templates: Array.isArray(j.templates) ? (j.templates as Template[]) : [],
    campaigns: Array.isArray(j.campaigns) ? (j.campaigns as CampaignSummary[]) : [],
    sender: String(j.sender || ""), defaultDraft: j.defaultDraft as Draft,
  };
}
export async function createCampaign(name: string) { const j = await academyWorkspace("campaign_create", { name }); return String(j.campaignId || ""); }
export async function saveTemplate(draft: Draft, versionOf?: string) { const j = await academyWorkspace("templates_save", { draft, ...(versionOf ? { versionOf } : {}) }); return j.template as Template; }
export async function submitTemplate(templateId: string) { const j = await academyWorkspace("templates_submit", { templateId }); return j.template as Template; }
export async function refreshTemplateStatus(templateId: string) { const j = await academyWorkspace("templates_status", { templateId }); return j.template as Template; }
export async function selectTemplate(templateId: string, campaignId: string) { await academyWorkspace("template_select", { templateId, campaignId }); }
export async function testTemplate(templateId: string, phone: string, requestId: string): Promise<TestResult> {
  const j = await academyWorkspace("templates_test", { templateId, phone, confirmOwnNumber: true, requestId });
  return { state: (j.state as TestResult["state"]) || "unknown", errorCode: j.errorCode ? String(j.errorCode) : undefined, messageId: j.messageId ? String(j.messageId) : undefined };
}
export async function launchPreview(campaignId: string) { return (await academyWorkspace("launch_preview", { campaignId })) as unknown as LaunchPreview; }
export async function startWithPreview(campaignId: string, previewId: string) { await academyWorkspace("start", { campaignId, confirmLaunch: true, previewId }); }

/** Plain-language failure groups (display only). */
export type FailureGroup = "meta_restricted" | "undeliverable" | "temporary" | "unknown" | "other";
export const FAILURE_GROUP_LABEL: Record<FailureGroup, string> = {
  meta_restricted: "Meta restriction", undeliverable: "Undeliverable number", temporary: "Temporary problem", unknown: "Outcome unknown", other: "Other error",
};
export function failureGroup(l: AcademyLead): FailureGroup | null {
  const s = (l.state || "").toLowerCase(), d = (l.deliveryStatus || "").toLowerCase();
  if (s === "unknown" || d === "unknown") return "unknown";
  if (s !== "failed" && d !== "failed") return null;
  const c = String(l.errorCode || "") + " " + String(l.errorMessage || "").toLowerCase();
  if (/131049|131050|131026|368|130497|restrict|ecosystem|limit/.test(c)) return /131026/.test(c) ? "undeliverable" : "meta_restricted";
  if (/131026|1013|not.*whatsapp|undeliver|invalid/.test(c)) return "undeliverable";
  if (/131000|131016|130429|131048|temporar|timeout|throttl|rate/.test(c)) return "temporary";
  return "other";
}

// ---------- Academy inbox (1:1 follow-ups) ----------
export interface InboxLead {
  name: string; email: string; phone: string; joining?: string; advance?: string; category?: string;
  followUp?: FollowUp; submittedAtMs?: number; campaignId?: string; campaignName?: string;
}
export async function inboxLead(phone: string): Promise<InboxLead | null> {
  const j = await academyWorkspace("inbox_lead", { phone });
  return (j.lead as InboxLead) || null;
}
export async function inboxTemplates(phone: string): Promise<{ templates: Template[]; blocked: boolean }> {
  const j = await academyWorkspace("inbox_templates", { phone });
  const list = Array.isArray(j.templates) ? (j.templates as Template[]) : [];
  return { templates: list.filter(t => t.status === "APPROVED" && t.category !== "AUTHENTICATION" && t.actualCategory !== "AUTHENTICATION"), blocked: j.blocked === true };
}
export async function inboxTemplateSend(phone: string, templateId: string, values: string[], requestId: string): Promise<TestResult> {
  const j = await academyWorkspace("inbox_template_send", { phone, templateId, values, requestId, confirmSend: true });
  return { state: (j.state as TestResult["state"]) || "unknown", errorCode: j.errorCode ? String(j.errorCode) : undefined, messageId: j.messageId ? String(j.messageId) : undefined };
}
