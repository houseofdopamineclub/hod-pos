// HOD Club WhatsApp promos — Boss-only client for the clubPromoAdmin Firebase function.
// Promos always go from 96864 44906; the server refuses any other sender.
import { auth } from "./firebase";

const ENDPOINT = "https://asia-south1-hod-tickets.cloudfunctions.net/clubPromoAdmin";

export type ButtonType = "NONE" | "URL" | "PHONE";
export type MediaKind = "IMAGE" | "VIDEO";
export interface PromoMedia { kind: MediaKind; storagePath: string; url?: string }
export interface PromoDraft {
  label: string; body: string; examples: string[];
  button: { type: ButtonType; text: string; url?: string; phone?: string };
  media?: PromoMedia;
}
export interface PromoTemplate extends PromoDraft {
  id: string; name: string; status: string; reason?: string; actualCategory?: string; matches?: boolean; createdAtMs: number;
}
export type Group = "ladies" | "couples" | "stags" | "tables" | "covers" | "chats" | "tickets" | "guestlist" | "entry" | "aggregators" | "walkins" | "waitlist" | "answered" | "missed" | "archive" | "corporate" | "express" | "billing";
export type Period = "all" | "30" | "90" | "range";
export type Loyalty={visits?:number;one?:boolean;total?:number;average?:number;single?:number;table?:number;tableGuest?:boolean;top?:number;inactive?:number;nye?:boolean;any?:boolean};
export type AudienceFilter =
  | { mode: "customers"; loyalty?:Loyalty; groups: Group[]; period: Period; from?: string; to?: string; eventId?: string }
  | { mode: "list"; numbers: string };
export interface PromoCampaign {
  id: string; name: string; state: string; templateLabel: string; total: number; sent: number; delivered: number; read: number;
  failed: number; replied: number; optedOut: number; skipped: number; lastError: string; createdAtMs: number; resumeAtMs: number; quality: string;
}
export interface SenderHealth { phoneNumber?: string; quality?: string; status?: string; limit?: string; healthy?: boolean; error?: string }
export interface PromoEvent { id: string; title: string; date: string; guests: number }
export interface PromoWorkspace {
  templates: PromoTemplate[]; campaigns: PromoCampaign[]; sender: SenderHealth;
  index: { directoryVersion?:number; loyaltyVersion?:number;coverage?:{status:string;attended:number;restored:number;conflicts:number;duplicates:number};count: number; builtAtMs: number; building: boolean; groups: Partial<Record<Group, number>>; events: PromoEvent[] };
  daily: { cap: number; sentToday: number }; priceInr: number; defaultDraft: PromoDraft;
  rules: { sendHours: string; skipRecentHours: number };
}
export interface AudiencePreview {
  stats?:{booked:number;recent:number;invalid:number;permission:number;venueCount?:number;capacity:number};
  matched: number; optedOut: number; invalid: number; duplicates: number; willSend: number; priceInr: number; approxCostInr: number;
  sample: { phone: string; name: string }[]; dailyCap: number; remaining:number; todayCount:number; queuedCount:number;
}
export interface LaunchPreview {
  previewId: string; venueCount?:number; cutoff?:string|null; name: string; templateLabel: string; body: string; willSend: number; optedOut: number;
  approxCostInr: number; priceInr: number; quality: string; dailyCap: number; remaining:number; todayCount:number; queuedCount:number;
}

const REASONS: Record<string, string> = {
  forbidden: "Boss login required.",
  invalid_input: "Something in the form is not valid.",
  template_invalid: "Template not valid.",
  template_immutable: "This template was already sent to Meta. Make a new one to change it.",
  template_capacity: "Too many templates saved.",
  template_not_approved: "Meta has not approved this template yet.",
  not_found: "Not found.",
  sender_not_configured: "WhatsApp promo number is not set up on the server.",
  wrong_sender: "Server is not using 96864 44906. Nothing was sent.",
  sender_unhealthy: "WhatsApp number quality is not GREEN. Sending is blocked to protect the number.",
  meta_rejected: "Meta refused the request.",
  meta_outcome_unknown: "Meta did not reply. Refresh before trying again.",
  rate_limited: "Too many test messages today.",
  test_confirmation_required: "Enter your own number and tick the box.",
  recipient_opted_out: "That number replied STOP. Nothing was sent.",
  permission_required:"Please review the eligible audience again.", nye_expired:"The 2026 NYE campaign has ended.",
  index_busy: "Customer list is already refreshing. Wait a few minutes.",
  index_missing: "Tap “Refresh customer list” first.",
  event_not_found: "That event is not in the customer list. Refresh the list.",
  audience_too_large: "More than 50,000 numbers. Narrow the selection.",
  no_recipients: "Nobody to send to with this selection.",
  launch_confirmation_required: "Confirm before sending.",
  launch_preview_expired: "The list changed or the check expired. Check again.",
  network: "Network error. Try again.",
};

export class PromoError extends Error {
  constructor(public readonly reason: string, message: string) { super(message); this.name = "PromoError"; }
}

async function call<T>(action: string, body: Record<string, unknown> = {}, timeoutMs = 60000): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new PromoError("forbidden", REASONS.forbidden);
  const idToken = await user.getIdToken();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST", signal: ctrl.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ action, ...body }),
    });
  } catch { throw new PromoError("network", REASONS.network); }
  finally { clearTimeout(t); }
  let json: Record<string, unknown> | null = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  if (res.ok && json?.ok) return json as T;
  const reason = typeof json?.reason === "string" ? json.reason : res.status === 403 ? "forbidden" : "error";
  const detail = typeof json?.detail === "string" ? " " + json.detail : "";
  throw new PromoError(reason, (REASONS[reason] || "Promo service unavailable.") + detail);
}

export const getWorkspace = () => call<PromoWorkspace>("workspace");
export const refreshTemplates = () => call<{ templates: PromoTemplate[] }>("templates_refresh").then(r => r.templates);
export const saveTemplate = (draft: PromoDraft) => call<{ template: PromoTemplate }>("template_save", { draft }).then(r => r.template);
export const submitTemplate = (templateId: string) => call<{ template: PromoTemplate }>("template_submit", { templateId }).then(r => r.template);
export const testTemplate = (templateId: string, phone: string) => call<{ sent: boolean }>("template_test", { templateId, phone, confirmOwnNumber: true });
export const refreshCustomers = () => call<{ count: number }>("index_refresh", {}, 540000);
export const previewAudience = (filter: AudienceFilter) => call<AudiencePreview>(filter.mode==="customers"&&filter.loyalty?"loyalty_preview":"audience_preview", { filter, includeVenue:true });
export const launchPreview = (name: string, templateId: string, filter: AudienceFilter) => call<LaunchPreview>(filter.mode==="customers"&&filter.loyalty?"loyalty_launch_preview":"launch_preview", { name, templateId, filter, includeVenue:true });
export const launch = (previewId: string, confirmVenuePermission=false) => call<{ campaignId: string }>("launch", { previewId, confirm: true, confirmVenuePermission }, 300000);
export const campaignDetail = (campaignId: string) =>
  call<{ campaign: PromoCampaign; failures: { phone: string; name: string; code: string }[] }>("campaign", { campaignId });
export const pauseCampaign = (campaignId: string) => call("pause", { campaignId });
export const resumeCampaign = (campaignId: string) => call("resume", { campaignId });
export const addOptOuts = (numbers: string) => call<{ added: number }>("optout_add", { numbers });
export const setPrice = (priceInr: number) => call("price_set", { priceInr });

/** WhatsApp limits: photo JPG/PNG up to 5 MB, video MP4 up to 16 MB. */
export const MEDIA_RULES: Record<MediaKind, { accept: string; types: string[]; maxBytes: number; hint: string }> = {
  IMAGE: { accept: "image/jpeg,image/png", types: ["image/jpeg", "image/png"], maxBytes: 5 * 1024 * 1024, hint: "JPG or PNG, up to 5 MB" },
  VIDEO: { accept: "video/mp4", types: ["video/mp4"], maxBytes: 16 * 1024 * 1024, hint: "MP4, up to 16 MB" },
};
export async function uploadPromoMedia(file: File, kind: MediaKind, onProgress: (percent: number) => void): Promise<PromoMedia> {
  const rule = MEDIA_RULES[kind], type = (file.type || "").toLowerCase();
  if (!rule.types.includes(type)) throw new PromoError("template_invalid", kind === "VIDEO" ? "Choose an MP4 video." : "Choose a JPG or PNG photo.");
  if (!file.size || file.size > rule.maxBytes) throw new PromoError("template_invalid", `Too big. WhatsApp allows ${rule.hint}.`);
  const s = await call<{ uploadUrl: string; storagePath: string }>("media_start", { mimeType: type, size: file.size, filename: file.name });
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", s.uploadUrl);
    xhr.setRequestHeader("Content-Type", type);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)); };
    xhr.onload = () => xhr.status === 200 || xhr.status === 201 ? resolve() : reject(new PromoError("network", `Upload did not finish (${xhr.status}). Try again.`));
    xhr.onerror = () => reject(new PromoError("network", "Upload interrupted. Check the connection and try again."));
    xhr.send(file);
  });
  return { kind, storagePath: s.storagePath };
}

export const FOOTER = "Reply STOP to stop HOD offers";
export const GROUP_LABEL: Record<Group, string> = {
  answered: "Answered calls", missed: "Missed calls", tickets: "Tickets", guestlist: "Guestlist", entry: "Entry only", aggregators: "Aggregators", walkins: "Walk-ins", waitlist: "Waitlist", archive: "Historical", corporate: "Corporate", express: "Express", billing: "Bill contacts",
  ladies: "Ladies", couples: "Couples", stags: "Stags", tables: "Table bookers", covers: "Walk-in covers", chats: "WhatsApp chats",
};
export const STATE_LABEL: Record<string, string> = {
  preparing: "Preparing", running: "Sending", waiting: "Waiting", paused: "Paused", completed: "Done",
};
export function firstName(name: string) {
  const n = name.replace(/[^\p{L}\p{M} .'-]/gu, " ").replace(/\s+/g, " ").trim().split(" ")[0] || "";
  return n.length >= 2 && n.length <= 30 ? n[0].toUpperCase() + n.slice(1).toLowerCase() : "there";
}

export interface GuestReport {scanned:Record<string,number>; missing:Record<string,number>; conflicts:Record<string,number>; gaps:number; unique:number; calls:number}
export interface DirectoryRow {phone:string;name:string;sources:Group[];last:number;first:number;status:string}
export interface GuestPage {total:number;count:number;counts:Record<string,number>;rows:DirectoryRow[];report:GuestReport|null;synced:number}
export type ArchiveContact = {phone:string;name:string};
export interface ArchiveReview {revision:string;added:number;existing:number;invalid:number;duplicates:number;conflicts:number}
export const guestList=(source:string,search:string,offset:number)=>call<GuestPage>('guest_list',{source,search,offset});
export const guestCalls=(phone:string)=>call<{total:number;calls:{at:number;result:string}[]}>('guest_calls',{phone});
export const guestImport=(rows:ArchiveContact[],revision?:string)=>call<ArchiveReview>('guest_import',{rows,confirm:!!revision,revision},300000);

export const guestAudit=()=>call<GuestReport>('guest_audit',{},540000);
