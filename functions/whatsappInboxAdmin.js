const functions = require("firebase-functions");
const admin = require("firebase-admin");
const crypto = require("crypto");

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();
const REGION = "asia-south1";
const API_VERSION = "v21.0";
const CONVERSATIONS = "whatsappInboxConversations";
const ROSTER = "posStaff";
const WINDOW_MS = 24 * 60 * 60 * 1000;

function setCors(res) {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Cache-Control", "no-store");
}

function boundedPageSize(value, fallback = 30, maximum = 100) {
  const n = Number(value);
  if (!Number.isInteger(n)) return fallback;
  return Math.max(1, Math.min(maximum, n));
}

function validConversationId(value) {
  return /^\d{8,20}$/.test(String(value || ""));
}

function withinFreeformWindow(lastInboundAtMs, nowMs = Date.now()) {
  const age = nowMs - Number(lastInboundAtMs || 0);
  return age >= 0 && age < WINDOW_MS;
}

function cursorFrom(value) {
  if (!value || typeof value !== "object") return null;
  const atMs = Number(value.atMs);
  const id = String(value.id || "");
  return Number.isSafeInteger(atMs) && atMs >= 0 && validConversationId(id)
    ? { atMs, id }
    : null;
}

function validMessageCursor(value) {
  return value && typeof value === "object"
    && Number.isSafeInteger(Number(value.atMs))
    && Number(value.atMs) >= 0
    && /^[a-f0-9-]{32,64}$/.test(String(value.id || ""));
}
function validRequestKey(value) {
  return /^[A-Za-z0-9_-]{16,128}$/.test(String(value || ""));
}
function manualReplyDecision(existing) {
  if (!existing) return { reserve: true };
  if (existing.status === "sent") return { reserve: false, duplicate: true, result: existing };
  return { reserve: false, inProgress: existing.status === "sending", result: existing };
}

function timestampIso(value) {
  if (value && typeof value.toDate === "function") return value.toDate().toISOString();
  return null;
}

function documentDto(snap) {
  const data = snap.data() || {};
  const result = { id: snap.id, ...data };
  for (const key of ["createdAt", "updatedAt", "lastActivityAt", "lastInboundAt", "takeoverAt", "resumedAt"]) {
    if (key in result) result[key] = timestampIso(result[key]);
  }
  return result;
}

async function bossCaller(req) {
  const match = String(req.headers.authorization || "").match(/^Bearer (.+)$/);
  if (!match) return null;
  try {
    const claims = await admin.auth().verifyIdToken(match[1]);
    if (typeof claims.staffId !== "string" || claims.uid !== claims.staffId) return null;
    const roster = await db.collection(ROSTER).doc(claims.staffId).get();
    if (!roster.exists || roster.data().active === false) return null;
    const data = roster.data();
    const rosterVersion = Number.isInteger(data.authVersion) ? data.authVersion : null;
    if (rosterVersion === null || claims.authVersion !== rosterVersion) return null;
    const claimRoles = Array.isArray(claims.roles) ? claims.roles : [claims.role];
    const rosterRoles = Array.isArray(data.roles) ? data.roles : [data.role];
    if (claims.boss !== true && !claimRoles.includes("admin")) return null;
    if (!rosterRoles.includes("admin")) return null;
    return claims;
  } catch {
    return null;
  }
}

function metaConfig() {
  const token = process.env.WHATSAPP_TOKEN || "";
  const phoneId = process.env.WHATSAPP_PHONE_ID || "";
  return token && phoneId ? { token, phoneId } : null;
}

async function metaPost(config, payload) {
  const response = await fetch(
    `https://graph.facebook.com/${API_VERSION}/${config.phoneId}/messages`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error("WhatsApp provider rejected request"), { status: 502 });
  }
  return json;
}

async function listConversations(body) {
  const pageSize = boundedPageSize(body.pageSize);
  const cursor = body.cursor == null ? null : cursorFrom(body.cursor);
  if (body.cursor != null && !cursor) throw Object.assign(new Error("invalid_input"), { status: 400 });
  let query = db.collection(CONVERSATIONS)
    .orderBy("lastActivityAtMs", "desc")
    .orderBy(admin.firestore.FieldPath.documentId(), "desc");
  if (cursor) query = query.startAfter(cursor.atMs, cursor.id);
  const snapshot = await query.limit(pageSize + 1).get();
  const docs = snapshot.docs.slice(0, pageSize);
  const last = docs[docs.length - 1];
  return {
    data: docs.map(documentDto),
    nextCursor: snapshot.size > pageSize && last
      ? { atMs: Number(last.data().lastActivityAtMs || 0), id: last.id }
      : null,
  };
}

async function listMessages(body) {
  const conversationId = String(body.conversationId || "");
  if (!validConversationId(conversationId)) throw Object.assign(new Error("invalid_input"), { status: 400 });
  const pageSize = boundedPageSize(body.pageSize, 50, 100);
  if (body.cursor != null && !validMessageCursor(body.cursor)) {
    throw Object.assign(new Error("invalid_input"), { status: 400 });
  }
  let query = db.collection(CONVERSATIONS).doc(conversationId).collection("messages")
    .orderBy("createdAtMs", "desc")
    .orderBy(admin.firestore.FieldPath.documentId(), "desc");
  if (body.cursor) query = query.startAfter(Number(body.cursor.atMs), String(body.cursor.id));
  const snapshot = await query.limit(pageSize + 1).get();
  const docs = snapshot.docs.slice(0, pageSize);
  const last = docs[docs.length - 1];
  return {
    data: docs.map(documentDto),
    nextCursor: snapshot.size > pageSize && last
      ? { atMs: Number(last.data().createdAtMs || 0), id: last.id }
      : null,
  };
}

async function manualReply(body, caller) {
  const conversationId = String(body.conversationId || "");
  const text = String(body.text || "").trim();
  const requestKey = String(body.requestKey || "");
  if (!validConversationId(conversationId) || !text || text.length > 4096 || !validRequestKey(requestKey)) {
    throw Object.assign(new Error("invalid_input"), { status: 400 });
  }
  const summaryRef = db.collection(CONVERSATIONS).doc(conversationId);
  const requestId = crypto.createHash("sha256").update(requestKey).digest("hex");
  const outboxRef = summaryRef.collection("outbox").doc(`manual_${requestId}`);
  const messageRef = summaryRef.collection("messages").doc(`manual_${requestId}`);
  const reservation = await db.runTransaction(async (transaction) => {
    const [summary, existing] = await Promise.all([transaction.get(summaryRef), transaction.get(outboxRef)]);
    const decision = manualReplyDecision(existing.exists ? existing.data() : null);
    if (!decision.reserve) return decision;
    if (!summary.exists) throw Object.assign(new Error("not_found"), { status: 404 });
    // This is Meta's original user-message timestamp, not webhook receipt time.
    if (!withinFreeformWindow(summary.data().lastInboundMetaTimestampMs)) {
      throw Object.assign(new Error("template_required"), { status: 409 });
    }
    const nowMs = Date.now();
    const nextFenceGeneration = Number(summary.data().fenceGeneration || 0) + 1;
    const at = admin.firestore.FieldValue.serverTimestamp();
    transaction.create(outboxRef, {
      requestKey, messageId: messageRef.id, status: "sending", text,
      fenceGeneration: nextFenceGeneration, createdAt: at, createdAtMs: nowMs,
    });
    transaction.create(messageRef, {
      direction: "outbound", senderType: "staff", staffId: String(caller.staffId),
      staffName: String(caller.staffName || "").slice(0, 120), type: "text", text,
      status: "sending", requestKey, createdAt: at, createdAtMs: nowMs,
    });
    transaction.set(summaryRef, {
      botPaused: true, fenceGeneration: nextFenceGeneration,
      takeoverAt: at, takeoverBy: String(caller.staffId),
      takeoverByName: String(caller.staffName || "").slice(0, 120),
      lastMessageText: text.slice(0, 240), lastMessageDirection: "outbound",
      lastActivityAt: at, lastActivityAtMs: nowMs, updatedAt: at,
    }, { merge: true });
    transaction.delete(db.collection("botConversationLocks").doc(conversationId));
    return { reserve: true, messageId: messageRef.id, fenceGeneration: nextFenceGeneration };
  });
  if (!reservation.reserve) {
    if (reservation.duplicate) return {
      messageId: String(reservation.result.messageId), metaMessageId: String(reservation.result.metaMessageId || ""),
      duplicate: true,
    };
    throw Object.assign(new Error(reservation.inProgress ? "reply_in_progress" : "reply_failed"), { status: 409 });
  }
  const config = metaConfig();
  if (!config) throw Object.assign(new Error("service_unavailable"), { status: 503 });
  try {
    const response = await metaPost(config, {
      messaging_product: "whatsapp", recipient_type: "individual", to: conversationId,
      type: "text", text: { body: text, preview_url: true },
    });
    const metaMessageId = String(response?.messages?.[0]?.id || "");
    await db.runTransaction(async (transaction) => {
      const orphanRef = metaMessageId
        ? summaryRef.collection("statusOrphans").doc(crypto.createHash("sha256").update(metaMessageId).digest("hex"))
        : null;
      const orphan = orphanRef ? await transaction.get(orphanRef) : null;
      const ranks = { sent: 1, delivered: 2, read: 3, failed: 4 };
      const reconciledStatus = orphan?.exists && (ranks[orphan.data()?.status] || 0) > ranks.sent
        ? orphan.data().status : "sent";
      transaction.update(outboxRef, { status: "sent", metaMessageId, sentAt: admin.firestore.FieldValue.serverTimestamp() });
      transaction.update(messageRef, {
        status: reconciledStatus, metaMessageId, sentAt: admin.firestore.FieldValue.serverTimestamp(),
        ...(orphan?.exists ? { statusAtMs: Number(orphan.data()?.timestampMs || Date.now()),
          ...(orphan.data()?.errorCode ? { errorCode: orphan.data().errorCode } : {}) } : {}),
      });
      if (metaMessageId) transaction.set(summaryRef.collection("statusMap")
        .doc(crypto.createHash("sha256").update(metaMessageId).digest("hex")), {
        messageId: messageRef.id, createdAtMs: Date.now(), expiresAtMs: Date.now() + (90 * 24 * 60 * 60 * 1000),
      });
      if (orphan?.exists) transaction.delete(orphan.ref);
    });
    return { messageId: reservation.messageId, metaMessageId };
  } catch (error) {
    await db.runTransaction(async (transaction) => {
      transaction.update(outboxRef, { status: "failed", failedAt: admin.firestore.FieldValue.serverTimestamp() });
      transaction.update(messageRef, { status: "failed", failedAt: admin.firestore.FieldValue.serverTimestamp() });
    });
    throw error;
  }
}

async function setTakeover(body, caller, paused) {
  const conversationId = String(body.conversationId || "");
  if (!validConversationId(conversationId)) throw Object.assign(new Error("invalid_input"), { status: 400 });
  const summaryRef = db.collection(CONVERSATIONS).doc(conversationId);
  await db.runTransaction(async (transaction) => {
    const summary = await transaction.get(summaryRef);
    if (!summary.exists) throw Object.assign(new Error("not_found"), { status: 404 });
    const at = admin.firestore.FieldValue.serverTimestamp();
    transaction.set(summaryRef, paused ? {
      botPaused: true,
      fenceGeneration: Number(summary.data().fenceGeneration || 0) + 1,
      takeoverAt: at,
      takeoverBy: String(caller.staffId),
      takeoverByName: String(caller.staffName || "").slice(0, 120),
      updatedAt: at,
    } : {
      botPaused: false,
      resumedAt: at,
      resumedBy: String(caller.staffId),
      takeoverBy: admin.firestore.FieldValue.delete(),
      takeoverByName: admin.firestore.FieldValue.delete(),
      updatedAt: at,
    }, { merge: true });
    if (paused) transaction.delete(db.collection("botConversationLocks").doc(conversationId));
  });
  return { botPaused: paused };
}

async function markRead(body) {
  const conversationId = String(body.conversationId || "");
  if (!validConversationId(conversationId)) throw Object.assign(new Error("invalid_input"), { status: 400 });
  const ref = db.collection(CONVERSATIONS).doc(conversationId);
  const snapshot = await ref.get();
  if (!snapshot.exists) throw Object.assign(new Error("not_found"), { status: 404 });
  const metaMessageId = String(snapshot.data().lastInboundMetaMessageId || "");
  const config = metaConfig();
  if (metaMessageId && config) {
    await metaPost(config, {
      messaging_product: "whatsapp",
      status: "read",
      message_id: metaMessageId,
    });
  }
  await ref.set({
    unreadCount: 0,
    readAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
  return {};
}

const whatsappInboxAdmin = functions
  .runWith({ secrets: ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID"] })
  .region(REGION)
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ ok: false, reason: "invalid_input" });
    const caller = await bossCaller(req);
    if (!caller) return res.status(403).json({ ok: false, reason: "forbidden" });
    const body = req.body || {};
    try {
      let result;
      if (body.action === "list") result = await listConversations(body);
      else if (body.action === "messages") result = await listMessages(body);
      else if (body.action === "reply") result = await manualReply(body, caller);
      else if (body.action === "takeover") result = await setTakeover(body, caller, true);
      else if (body.action === "resume") result = await setTakeover(body, caller, false);
      else if (body.action === "mark_read") result = await markRead(body);
      else throw Object.assign(new Error("invalid_input"), { status: 400 });
      return res.json({ ok: true, ...result });
    } catch (error) {
      const status = Number(error?.status || 500);
      const reason = ["invalid_input", "not_found", "template_required", "service_unavailable"]
        .includes(String(error?.message)) ? String(error.message) : "error";
      functions.logger.error("whatsappInboxAdmin failed", { reason, status });
      return res.status(status).json({ ok: false, reason });
    }
  });

module.exports = {
  whatsappInboxAdmin,
  boundedPageSize,
  validConversationId,
  withinFreeformWindow,
  cursorFrom,
  validMessageCursor, validRequestKey, manualReplyDecision,
};