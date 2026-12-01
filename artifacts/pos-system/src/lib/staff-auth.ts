// ════════════════════════════════════════════════════════════════════════
// HOD — Server-side staff auth client (Path A, 2026-07-07)
//
// Talks to the `staffLogin` / `setStaffPin` cloud functions in the separate
// hod-tickets Firebase project (source: cloud-functions/staff-auth/).
//
// Production is always server-authenticated. VITE_STAFF_AUTH=1 is retained
// only so development can opt into the production flow; otherwise development
// may use its non-production roster fallback.
// ════════════════════════════════════════════════════════════════════════

import { signInWithCustomToken } from "firebase/auth";
import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";
import type { StaffMember } from "./types";
import type {
  HodBusinessEnquiry,
  HodBusinessEnquiryCursor,
  HodBusinessEnquiryStatus,
  StoredBillDoc,
} from "./firestore-hod";

const env = (import.meta as { env?: Record<string, string | boolean | undefined> }).env;
export const STAFF_AUTH_ENABLED: boolean =
  env?.DEV !== true || env?.VITE_STAFF_AUTH === "1";

const CF_BASE = HOD_API_BASE;
const TIMEOUT_MS = 15000;

export type StaffAuthFailure =
  | "bad_credentials"
  | "locked"
  | "invalid_input"
  | "network"
  | "service_unavailable"
  | "error";

export interface ServerLoginResult {
  ok: boolean;
  staff?: StaffMember;
  reason?: StaffAuthFailure;
  /** Seconds until the server lockout lifts (reason === "locked"). */
  retryAfterSec?: number;
}

type WireStaff = {
  id: string; name: string; role: string; roles?: string[];
  active?: boolean; canSettle?: boolean; canRedeem?: boolean;
  kdsAccess?: string; phone?: string;
  authVersion?: number;
  menuAccess?: boolean; eventsAccess?: boolean; canSettleBillDue?: boolean;
};

function toStaffMember(w: WireStaff): StaffMember {
  return {
    id: w.id,
    name: w.name,
    pin: "", // never present client-side under server auth
    role: (w.role || "hostess") as StaffMember["role"],
    roles: w.roles as StaffMember["roles"],
    active: w.active !== false,
    canSettle: w.canSettle === true,
    canRedeem: w.canRedeem === true,
    canWalletScan: w.canRedeem === true,
    kdsAccess: w.kdsAccess as StaffMember["kdsAccess"],
    phone: w.phone,
    menuAccess: w.menuAccess === true,
    eventsAccess: w.eventsAccess === true,
    canSettleBillDue: w.canSettleBillDue === true,
  } as StaffMember;
}

async function post(path: string, body: Record<string, unknown>, idToken?: string): Promise<{
  status: number;
  json: Record<string, unknown> | null;
}> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${CF_BASE}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    let json: Record<string, unknown> | null = null;
    try { json = (await res.json()) as Record<string, unknown>; } catch { /* non-JSON */ }
    return { status: res.status, json };
  } finally {
    clearTimeout(t);
  }
}

function failureFrom(status: number, json: Record<string, unknown> | null): ServerLoginResult {
  const reason = (json?.reason as StaffAuthFailure) || (status === 429 ? "locked" : "error");
  return {
    ok: false,
    reason: ["bad_credentials", "locked", "invalid_input", "service_unavailable", "error"].includes(reason)
      ? reason
      : "error",
    retryAfterSec: typeof json?.retryAfterSec === "number" ? (json.retryAfterSec as number) : undefined,
  };
}

/** Full login: EmpID + PIN → server check → Firebase custom-token session. */
export async function serverStaffLogin(empId: string, pin: string): Promise<ServerLoginResult> {
  try {
    const { status, json } = await post("/staffLogin", { empId, pin });
    if (!json?.ok || typeof json.token !== "string" || !json.staff) return failureFrom(status, json);
    await signInWithCustomToken(auth, json.token as string);
    return { ok: true, staff: toStaffMember(json.staff as WireStaff) };
  } catch {
    console.warn("[staff-auth] login request failed");
    return { ok: false, reason: "network" };
  }
}

/** Boss-tile PIN-only login (manager/admin roster staff only). */
export async function serverPinOnlyManagerLogin(pin: string): Promise<ServerLoginResult> {
  try {
    const { status, json } = await post("/staffLogin", { pin, pinOnlyManager: true });
    if (!json?.ok || typeof json.token !== "string" || !json.staff) return failureFrom(status, json);
    await signInWithCustomToken(auth, json.token as string);
    return { ok: true, staff: toStaffMember(json.staff as WireStaff) };
  } catch {
    console.warn("[staff-auth] pin-only login request failed");
    return { ok: false, reason: "network" };
  }
}

/** Re-verify the CURRENT staffer's PIN (idle unlock) — no session change. */
export async function serverVerifyPin(empId: string, pin: string): Promise<ServerLoginResult> {
  try {
    const { status, json } = await post("/staffLogin", { empId, pin, verifyOnly: true });
    if (!json?.ok || !json.staff) return failureFrom(status, json);
    return { ok: true, staff: toStaffMember(json.staff as WireStaff) };
  } catch {
    console.warn("[staff-auth] verification request failed");
    return { ok: false, reason: "network" };
  }
}

/** Manager-approval check (PIN only): venue Manager PIN OR any active
 *  manager/admin staffer's personal PIN. Returns who approved. */
export async function serverVerifyManagerPin(pin: string): Promise<ServerLoginResult> {
  try {
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : undefined;
    const { status, json } = await post("/staffLogin", { pin, requireManager: true }, idToken);
    if (!json?.ok || !json.staff) return failureFrom(status, json);
    const s = json.staff as { id: string; name: string; role: string };
    return { ok: true, staff: toStaffMember({ id: s.id, name: s.name, role: s.role, active: true }) };
  } catch {
    console.warn("[staff-auth] manager verification request failed");
    return { ok: false, reason: "network" };
  }
}

/** Staff-CRM: set/reset a staffer's PIN (server hashes it; never stored
 *  in plaintext anywhere). Caller must be a logged-in manager/boss. */
export async function serverSetStaffPin(targetEmpId: string, newPin: string): Promise<{ ok: boolean; reason?: StaffAuthFailure | "forbidden" }> {
  try {
    const user = auth.currentUser;
    if (!user) return { ok: false, reason: "error" };
    const idToken = await user.getIdToken();
    const { json } = await post("/setStaffPin", { targetEmpId, newPin }, idToken);
    if (json?.ok) return { ok: true };
    return { ok: false, reason: (json?.reason as StaffAuthFailure | "forbidden") || "error" };
  } catch {
    console.warn("[staff-auth] PIN update request failed");
    return { ok: false, reason: "network" };
  }
}

/** Owner-only rotation of the shared venue Manager approval PIN. The server
 * hashes and stores it in the staff secret vault; the browser never writes a
 * PIN hash to Firestore. */
export async function serverSetManagerPin(newPin: string): Promise<{ ok: boolean; reason?: StaffAuthFailure | "forbidden" }> {
  try {
    const user = auth.currentUser;
    if (!user) return { ok: false, reason: "forbidden" };
    const idToken = await user.getIdToken();
    const { json } = await post("/setManagerPin", { newPin }, idToken);
    if (json?.ok) return { ok: true };
    return { ok: false, reason: (json?.reason as StaffAuthFailure | "forbidden") || "error" };
  } catch {
    console.warn("[staff-auth] Manager PIN update request failed");
    return { ok: false, reason: "network" };
  }
}

export interface ServerWalletRedemption {
  walletRef: string;
  walletDocId?: string;
  walletName: string;
  walletPhone: string;
  amount: number;
  redeemedAt: string;
  redeemedBy: string;
  txId: string;
}

/** Permanent production path for Captain wallet redemption. The browser
 * supplies identifiers and the bill cap; Firebase verifies the signed staff
 * session and performs both ledger writes atomically with Admin SDK. */
export async function serverRedeemTableWallet(input: {
  reservationDocId: string;
  walletDocId: string;
  requested: number;
  billCap?: number;
}): Promise<{
  amountRedeemed: number;
  newWalletBalance: number;
  redemption: ServerWalletRedemption;
}> {
  const user = auth.currentUser;
  if (!user) throw new Error("Staff login required");
  const idToken = await user.getIdToken();
  const { status, json } = await post("/redeemTableWallet", input, idToken);
  if (status >= 200 && status < 300 && json?.ok
      && typeof json.amountRedeemed === "number"
      && typeof json.newWalletBalance === "number"
      && json.redemption && typeof json.redemption === "object") {
    return {
      amountRedeemed: json.amountRedeemed,
      newWalletBalance: json.newWalletBalance,
      redemption: json.redemption as unknown as ServerWalletRedemption,
    };
  }
  throw new Error(typeof json?.error === "string"
    ? json.error
    : json?.reason === "forbidden"
      ? "Wallet redemption access denied"
      : "Wallet redemption service unavailable");
}

export async function serverReleaseUnusedAllocatedTable(
  reservationDocId: string,
): Promise<{ tableId: string; releasedAt: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error("Staff login required");
  const idToken = await user.getIdToken();
  const { status, json } = await post(
    "/releaseUnusedAllocatedTable",
    { reservationDocId },
    idToken,
  );
  if (status >= 200 && status < 300 && json?.ok) {
    return {
      tableId: String(json.tableId || ""),
      releasedAt: String(json.releasedAt || ""),
    };
  }
  throw new Error(typeof json?.error === "string"
    ? json.error
    : json?.reason === "forbidden"
      ? "Empty-table release access denied"
      : "Table release service unavailable");
}

/** Boss Mode historical bill lookup. Financial bill/NC truth is read by the
 * Admin SDK after the signed staff session and live manager role are checked. */
export async function serverSearchPrintedBills(
  rawQuery: string,
  night?: string,
): Promise<StoredBillDoc[]> {
  const user = auth.currentUser;
  if (!user) throw new Error("Manager login required");
  const idToken = await user.getIdToken();
  const { status, json } = await post("/searchPrintedBills", {
    query: String(rawQuery || "").trim(),
    ...(night ? { night } : {}),
  }, idToken);
  if (status >= 200 && status < 300 && json?.ok && Array.isArray(json.bills)) {
    return json.bills as unknown as StoredBillDoc[];
  }
  throw new Error(status === 403
    ? "Boss bill search access denied"
    : typeof json?.error === "string"
      ? json.error
      : "Bill search service unavailable");
}

export async function serverManageStaff(
  operation: "create" | "update" | "delete",
  targetEmpId: string,
  profile?: Partial<StaffMember>,
): Promise<{ ok: boolean; result?: "created" | "existed" | "updated" | "deleted"; reason?: string }> {
  try {
    const user = auth.currentUser;
    if (!user) return { ok: false, reason: "forbidden" };
    const idToken = await user.getIdToken();
    const { json } = await post("/manageStaffAccess", {
      operation,
      targetEmpId,
      ...(profile ? { profile } : {}),
    }, idToken);
    return json?.ok
      ? { ok: true, result: json.result as "created" | "existed" | "updated" | "deleted" }
      : { ok: false, reason: String(json?.reason || "error") };
  } catch {
    console.warn("[staff-auth] roster update request failed");
    return { ok: false, reason: "network" };
  }
}

async function businessEnquiriesPost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const user = auth.currentUser;
  if (!user) throw new Error("Manager login required");
  const idToken = await user.getIdToken();
  const { status, json } = await post("/businessEnquiriesAdmin", body, idToken);
  if (!json?.ok) {
    if (status === 403) {
      throw new Error(String(body.action || "").startsWith("instructions_")
        ? "Boss access required"
        : "Manager access required");
    }
    const reason = typeof json?.reason === "string" ? json.reason : "";
    if (reason === "instructions_too_long") throw new Error("Instructions exceed 12,000 characters");
    if (reason === "instructions_unsafe") throw new Error("Instructions contain a blocked system or secret override");
    if (reason === "instructions_invalid") throw new Error("Instructions contain unsupported characters");
    if (reason === "instructions_version_not_found") throw new Error("That instruction version no longer exists");
    throw new Error(String(body.action || "").startsWith("instructions_")
      ? "Could not update Bot Instructions"
      : "Could not update DM enquiries");
  }
  return json;
}

export async function serverFetchBusinessEnquiriesPage(
  cursor: HodBusinessEnquiryCursor | null,
  pageSize = 50,
): Promise<{ data: HodBusinessEnquiry[]; nextCursor: HodBusinessEnquiryCursor | null }> {
  const json = await businessEnquiriesPost({ action: "list", cursor, pageSize });
  return {
    data: Array.isArray(json.data) ? json.data as HodBusinessEnquiry[] : [],
    nextCursor: json.nextCursor && typeof json.nextCursor === "object"
      ? json.nextCursor as unknown as HodBusinessEnquiryCursor
      : null,
  };
}

export async function serverUpdateBusinessEnquiryStatus(
  id: string,
  status: HodBusinessEnquiryStatus,
): Promise<void> {
  await businessEnquiriesPost({ action: "status", id, status });
}

export async function serverUpdateBusinessEnquiryNotes(
  id: string,
  staffNotes: string,
): Promise<void> {
  await businessEnquiriesPost({ action: "notes", id, staffNotes });
}

export interface BotInstructionActor {
  staffId: string;
  name: string;
  role: string;
}

export interface BotInstructionState {
  draftText: string;
  publishedText: string | null;
  draftVersion: number;
  publishedVersion: number | null;
  status: "draft" | "published";
  contentHash: string;
  updatedAt: string | null;
  updatedBy: BotInstructionActor | null;
  publishedAt: string | null;
  publishedBy: BotInstructionActor | null;
}

export interface BotInstructionVersion {
  id: string;
  version: number;
  text: string;
  contentHash: string;
  action: "publish" | "rollback";
  sourceVersion: number | null;
  createdAt: string | null;
  createdBy: BotInstructionActor | null;
}

export async function serverGetBotInstructions(): Promise<BotInstructionState> {
  const json = await businessEnquiriesPost({ action: "instructions_get" });
  return json.data as unknown as BotInstructionState;
}

export async function serverSaveBotInstructionsDraft(text: string): Promise<BotInstructionState> {
  const json = await businessEnquiriesPost({ action: "instructions_save_draft", text });
  return json.data as unknown as BotInstructionState;
}

export async function serverPublishBotInstructions(): Promise<{ data: BotInstructionState; unchanged: boolean }> {
  const json = await businessEnquiriesPost({ action: "instructions_publish" });
  return {
    data: json.data as unknown as BotInstructionState,
    unchanged: json.unchanged === true,
  };
}

export async function serverListBotInstructionVersions(pageSize = 20): Promise<BotInstructionVersion[]> {
  const json = await businessEnquiriesPost({ action: "instructions_history", pageSize });
  return Array.isArray(json.data) ? json.data as unknown as BotInstructionVersion[] : [];
}

export async function serverRollbackBotInstructions(version: number): Promise<BotInstructionState> {
  const json = await businessEnquiriesPost({ action: "instructions_rollback", version });
  return json.data as unknown as BotInstructionState;
}

export type InboxWorkspace = "club" | "academy";
export interface WhatsAppInboxCursor {
  atMs: number;
  id: string;
}

export interface BotInboundFailure {
  id: string;
  channel: "whatsapp" | "instagram";
  conversationKey: string;
  reason: string;
  atMs: number;
  unresolved: boolean;
  acknowledgedAtMs?: number;
}

export interface WhatsAppInboxConversation {
  id: string;
  conversationId: string;
  phone: string;
  profileName?: string;
  lastMessageText: string;
  lastMessageDirection: "inbound" | "outbound";
  lastActivityAt: string | null;
  lastActivityAtMs: number;
  lastInboundAt: string | null;
  lastInboundAtMs: number;
  unreadCount: number;
  botPaused: boolean;
  takeoverBy?: string;
  takeoverByName?: string;
  workspace?: InboxWorkspace;
  needsRouting?: boolean;
  replyWindowOpen?: boolean;
  replyWindowClosesAtMs?: number;
  academyBlocked?: boolean;
  academyQualified?: boolean;
  lastInboundMetaTimestampMs?: number;
  botFailure?: {
    id: string;
    reason: string;
    atMs: number;
    unresolved: boolean;
    acknowledgedAtMs?: number;
  };
}

export interface WhatsAppInboxMessage {
  id: string;
  direction: "inbound" | "outbound";
  senderType: "customer" | "bot" | "staff";
  type: "text" | "interactive" | "image" | "document";
  text: string;
  caption?: string;
  filename?: string;
  mimeType?: string;
  byteSize?: number;
  metaMediaId?: string;
  metaMessageId?: string;
  status: "received" | "uploading" | "uploaded" | "dispatching" | "retryable_failed" | "sent" | "delivered" | "read" | "failed";
  createdAt: string | null;
  createdAtMs: number;
  staffId?: string;
  staffName?: string;
  errorCode?: string;
  workspace?: InboxWorkspace | "review";
}

export class WhatsAppInboxApiError extends Error {
  constructor(public readonly reason: string, message: string) {
    super(message);
    this.name = "WhatsAppInboxApiError";
  }
}

async function whatsappInboxPost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const user = auth.currentUser;
  if (!user) throw new WhatsAppInboxApiError("forbidden", "Boss login required");
  const idToken = await user.getIdToken();
  const { status, json } = await post("/whatsappInboxAdmin", body, idToken);
  if (status >= 200 && status < 300 && json?.ok) return json;
  const reason = typeof json?.reason === "string" ? json.reason : "error";
  if (reason === "template_required") {
    throw new WhatsAppInboxApiError(reason, "The 24-hour WhatsApp reply window has closed. An approved template is required.");
  }
  if (reason === "forbidden") throw new WhatsAppInboxApiError(reason, "Boss access required");
  if (reason === "not_found") throw new WhatsAppInboxApiError(reason, "WhatsApp conversation not found");
  if (reason === "invalid_input") throw new WhatsAppInboxApiError(reason, "Invalid inbox request");
  if (reason === "invalid_attachment") throw new WhatsAppInboxApiError(reason, "Attachment is invalid, unsafe, or larger than 5 MiB");
  if (reason === "reply_status_unknown") throw new WhatsAppInboxApiError(reason, "Delivery status is unknown. Do not send again; refresh this conversation.");
  if (reason === "reply_in_progress") throw new WhatsAppInboxApiError(reason, "This reply is still being processed. Do not send again; refresh shortly.");
  if (reason === "academy_opted_out") throw new WhatsAppInboxApiError(reason, "This person opted out of HOD DJ Academy messages. Do not contact them.");
  if (reason === "wrong_workspace") throw new WhatsAppInboxApiError(reason, "This message belongs to another inbox. Refresh and try again.");
  if (reason === "reply_retryable") throw new WhatsAppInboxApiError(reason, "WhatsApp rejected the reply before delivery. You may correct it and try again.");
  throw new WhatsAppInboxApiError(reason, "WhatsApp inbox service unavailable");
}

export async function serverFetchWhatsAppConversations(
  cursor: WhatsAppInboxCursor | null = null,
  pageSize = 30,
  workspace: InboxWorkspace = "club",
): Promise<{ data: WhatsAppInboxConversation[]; nextCursor: WhatsAppInboxCursor | null }> {
  const json = await whatsappInboxPost({ action: "list", cursor, pageSize, workspace });
  return {
    data: Array.isArray(json.data) ? json.data as unknown as WhatsAppInboxConversation[] : [],
    nextCursor: json.nextCursor && typeof json.nextCursor === "object"
      ? json.nextCursor as unknown as WhatsAppInboxCursor
      : null,
  };
}

/** Exact Boss-authorised lookup for a campaign deep link, not a collection scan. */
export async function serverFetchWhatsAppConversation(conversationId: string, workspace: InboxWorkspace = "club"): Promise<WhatsAppInboxConversation> {
  const json = await whatsappInboxPost({ action: "conversation", conversationId, workspace });
  if (!json.data || typeof json.data !== "object") throw new WhatsAppInboxApiError("not_found", "Conversation not found");
  return json.data as unknown as WhatsAppInboxConversation;
}

export async function serverFetchWhatsAppMessages(
  conversationId: string,
  cursor: WhatsAppInboxCursor | null = null,
  pageSize = 50,
  workspace: InboxWorkspace = "club",
): Promise<{ data: WhatsAppInboxMessage[]; nextCursor: WhatsAppInboxCursor | null }> {
  const json = await whatsappInboxPost({
    action: "messages",
    conversationId,
    cursor,
    pageSize,
    workspace,
  });
  return {
    data: Array.isArray(json.data) ? json.data as unknown as WhatsAppInboxMessage[] : [],
    nextCursor: json.nextCursor && typeof json.nextCursor === "object"
      ? json.nextCursor as unknown as WhatsAppInboxCursor
      : null,
  };
}

export async function serverSendWhatsAppInboxReply(
  conversationId: string,
  text: string,
  requestKey = crypto.randomUUID(),
  attachment?: {
    filename: string;
    mimeType: string;
    base64: string;
  },
  workspace: InboxWorkspace = "club",
): Promise<{ messageId: string; metaMessageId: string }> {
  const json = await whatsappInboxPost({
    action: "reply",
    conversationId,
    text,
    requestKey,
    workspace,
    ...(attachment ? { attachment } : {}),
  });
  return {
    messageId: String(json.messageId || ""),
    metaMessageId: String(json.metaMessageId || ""),
  };
}

export async function serverTakeOverWhatsAppConversation(conversationId: string): Promise<void> {
  await whatsappInboxPost({ action: "takeover", conversationId });
}

export async function serverResumeWhatsAppBot(conversationId: string): Promise<void> {
  await whatsappInboxPost({ action: "resume", conversationId });
}

export async function serverMarkWhatsAppConversationRead(conversationId: string, workspace: InboxWorkspace = "club"): Promise<void> {
  await whatsappInboxPost({ action: "mark_read", conversationId, workspace });
}

/** Moves only the chosen messages; history stays, the bot is never resumed. */
export async function serverMoveWhatsAppMessages(conversationId: string, messageIds: string[], targetWorkspace: InboxWorkspace): Promise<void> {
  await whatsappInboxPost({ action: "move_messages", conversationId, messageIds, targetWorkspace });
}

export async function serverAcknowledgeWhatsAppBotFailure(conversationId: string, failureId: string): Promise<void> {
  await whatsappInboxPost({ action: "ack_bot_failure", conversationId, failureId });
}

export async function serverFetchBotInboundFailures(
  cursor: WhatsAppInboxCursor | null = null,
  pageSize = 30,
): Promise<{ data: BotInboundFailure[]; nextCursor: WhatsAppInboxCursor | null }> {
  const json = await whatsappInboxPost({ action: "bot_failures", cursor, pageSize });
  return {
    data: Array.isArray(json.data) ? json.data as unknown as BotInboundFailure[] : [],
    nextCursor: json.nextCursor && typeof json.nextCursor === "object"
      ? json.nextCursor as unknown as WhatsAppInboxCursor
      : null,
  };
}
