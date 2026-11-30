const functions = require("firebase-functions");
const admin = require("firebase-admin");
const crypto = require("crypto");
const W = require("./academy-campaign/inbox-routing");

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();
const REGION = "asia-south1";
const API_VERSION = "v21.0";
const CONVERSATIONS = "whatsappInboxConversations";
const ROSTER = "posStaff";
const WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ATTACHMENT_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp"]);
const ATTACHMENT_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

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
  return Number(lastInboundAtMs)>0 && age >= 0 && age < WINDOW_MS;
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
function manualReplyDecision(existing, payloadDigest) {
  if (!existing) return { reserve: true };
  if (payloadDigest && existing.payloadDigest && existing.payloadDigest !== payloadDigest) {
    return { reserve: false, invalid: true };
  }
  if (existing.status === "sent") return { reserve: false, duplicate: true, result: existing };
  if (existing.status === "retryable_failed") return { reserve: true, retry: true, result: existing };
  return { reserve: false, unknown: true, result: existing };
}

function outboxStageTransition(current, next) {
  const allowed = { reserved: ["uploading", "dispatching"], uploading: ["uploaded", "retryable_failed"],
    uploaded: ["dispatching", "retryable_failed"], dispatching: ["sent"], sent: [], retryable_failed: ["uploading", "dispatching"] };
  return !!allowed[current]?.includes(next);
}

function safeAttachmentFilename(value) {
  const filename = String(value || "").normalize("NFKC");
  if (!filename || filename.length > 180 || filename === "." || filename === ".."
      || filename.includes("/") || filename.includes("\\")
      || /[\u0000-\u001f\u007f]/.test(filename)
      || !/^[\p{L}\p{N} _().,+-]+$/u.test(filename)) return null;
  const extension = filename.includes(".") ? filename.split(".").pop().toLowerCase() : "";
  return ATTACHMENT_EXTENSIONS.has(extension) ? { filename, extension } : null;
}

function decodeBase64(value) {
  const input = String(value || "");
  const paddingAt = input.indexOf("=");
  if (!input || input.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4
      || input.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(input)
      || (paddingAt >= 0 && (paddingAt < input.length - 2 || !/^={1,2}$/.test(input.slice(paddingAt))))) return null;
  const bytes = Buffer.from(input, "base64");
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES
      || bytes.toString("base64").replace(/=+$/, "") !== input.replace(/=+$/, "")) return null;
  return bytes;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ 0xffffffff) >>> 0;
}
function sanitizePng(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return null;
  let offset = 8; let seenIHDR = false; let seenIDAT = false; let seenIEND = false; const keep = [bytes.subarray(0, 8)];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset); const end = offset + 12 + length;
    if (end > bytes.length || length > MAX_ATTACHMENT_BYTES) return null;
    const type = bytes.subarray(offset + 4, offset + 8).toString("ascii"); const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (bytes.readUInt32BE(offset + 8 + length) !== crc32(Buffer.concat([Buffer.from(type), data]))) return null;
    if (type === "IHDR") { const width = bytes.readUInt32BE(offset + 8); const height = bytes.readUInt32BE(offset + 12); if (seenIHDR || length !== 13 || !width || !height || width > 10000 || height > 10000) return null; seenIHDR = true; keep.push(bytes.subarray(offset, end)); }
    else if (type === "PLTE") { if (!seenIHDR || seenIDAT) return null; keep.push(bytes.subarray(offset, end)); }
    else if (type === "IDAT") { if (!seenIHDR || seenIEND) return null; seenIDAT = true; keep.push(bytes.subarray(offset, end)); }
    else if (type === "IEND") { if (!seenIHDR || !seenIDAT || length !== 0 || end !== bytes.length) return null; seenIEND = true; keep.push(bytes.subarray(offset, end)); break; }
    else if (/^[A-Z]{4}$/.test(type)) return null;
    offset = end;
  }
  return seenIEND ? Buffer.concat(keep) : null;
}
function sanitizeWebp(bytes) {
  if (bytes.length < 20 || bytes.subarray(0,4).toString() !== "RIFF" || bytes.subarray(8,12).toString() !== "WEBP" || bytes.readUInt32LE(4) + 8 !== bytes.length) return null;
  let offset = 12; let image = false; const chunks = [];
  while (offset + 8 <= bytes.length) { const type = bytes.subarray(offset, offset + 4).toString("ascii"); const size = bytes.readUInt32LE(offset + 4); const end = offset + 8 + size + (size & 1); if (end > bytes.length) return null;
    if (!["VP8 ", "VP8L", "VP8X", "ALPH"].includes(type) || (type === "VP8X" && (bytes[offset + 8] & 0x2c))) return null;
    if ((type === "VP8 " || type === "VP8L") && image) return null; if (type === "VP8 " || type === "VP8L") image = true;
    chunks.push(bytes.subarray(offset, end)); offset = end;
  }
  if (offset !== bytes.length || !image) return null;
  const result = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), ...chunks]);
  result.writeUInt32LE(result.length - 8, 4);
  return result;
}
function sanitizeJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2; let frame = false; const output = [bytes.subarray(0, 2)];
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) return null; while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++]; if (marker === 0xd9) return frame && offset === bytes.length ? Buffer.concat([...output, Buffer.from([0xff, 0xd9])]) : null;
    if (marker === 0x00 || marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) return null;
    if (offset + 2 > bytes.length) return null; const length = bytes.readUInt16BE(offset); const end = offset + length; if (length < 2 || end > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xc3) { if (length < 8 || !bytes.readUInt16BE(offset + 3) || !bytes.readUInt16BE(offset + 5) || bytes.readUInt16BE(offset + 3) > 10000 || bytes.readUInt16BE(offset + 5) > 10000) return null; frame = true; }
    if (marker === 0xda) { if (!frame) return null; output.push(bytes.subarray(offset - 2, end)); offset = end;
      while (offset + 1 < bytes.length) { if (bytes[offset++] !== 0xff) continue; const next = bytes[offset++]; if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) continue; if (next === 0xd9) return offset === bytes.length ? Buffer.concat([...output, bytes.subarray(end, offset)]) : null; return null; } return null; }
    if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) output.push(bytes.subarray(offset - 2, end));
    offset = end;
  }
  return null;
}
function validateAttachment(input) {
  if (!input || typeof input !== "object") throw Object.assign(new Error("invalid_attachment"), { status: 400 });
  const safe = safeAttachmentFilename(input.filename);
  const suppliedMime = String(input.mimeType || "").toLowerCase().trim();
  const bytes = decodeBase64(input.base64);
  if (!safe || !ATTACHMENT_MIMES.has(suppliedMime) || !bytes) {
    throw Object.assign(new Error("invalid_attachment"), { status: 400 });
  }
  let sanitized;
  if ((safe.extension === "jpg" || safe.extension === "jpeg") && suppliedMime === "image/jpeg") sanitized = sanitizeJpeg(bytes);
  else if (safe.extension === "png" && suppliedMime === "image/png") sanitized = sanitizePng(bytes);
  else if (safe.extension === "webp" && suppliedMime === "image/webp") sanitized = sanitizeWebp(bytes);
  if (!sanitized) throw Object.assign(new Error("invalid_attachment"), { status: 400 });
  return { bytes: sanitized, filename: safe.filename, mimeType: suppliedMime, byteSize: sanitized.length, messageType: "image" };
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
  const phoneId = process.env.WHATSAPP_AUTOMATION_PHONE_ID || "";
  if (!phoneId) {
    functions.logger.error("WHATSAPP_AUTOMATION_PHONE_ID missing");
    throw Object.assign(new Error("service_unavailable"), { status: 503, retrySafe: true });
  }
  if (!token) {
    functions.logger.error("WHATSAPP_TOKEN missing");
    throw Object.assign(new Error("service_unavailable"), { status: 503, retrySafe: true });
  }
  return { token, phoneId };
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
    throw Object.assign(new Error("WhatsApp provider rejected request"), {
      status: 502, retrySafe: response.status >= 400 && response.status < 500,
    });
  }
  return json;
}

async function metaUpload(config, attachment) {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", attachment.mimeType);
  form.append("file", new Blob([attachment.bytes], { type: attachment.mimeType }), attachment.filename);
  const response = await fetch(
    `https://graph.facebook.com/${API_VERSION}/${config.phoneId}/media`,
    { method: "POST", headers: { Authorization: `Bearer ${config.token}` }, body: form },
  );
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json.id) {
    throw Object.assign(new Error("WhatsApp provider rejected media upload"), {
      status: 502, retrySafe: response.status >= 400 && response.status < 500,
    });
  }
  return String(json.id);
}

async function listConversations(body) {
  const scope=W.workspace(body.workspace);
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
  const projected=await Promise.all(docs.map(d=>conversationDto(d,scope)));
  return {
    data: projected.filter(Boolean),
    nextCursor: snapshot.size > pageSize && last
      ? { atMs: Number(last.data().lastActivityAtMs || 0), id: last.id }
      : null,
  };
}

async function listMessages(body) {
  const scope=W.workspace(body.workspace);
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
  const summary=(await db.collection(CONVERSATIONS).doc(conversationId).get()).data()||{};
  const docs = snapshot.docs.slice(0, pageSize);
  const last = docs[docs.length - 1];
  return {
    data: docs.map(d=>({...documentDto(d),workspace:W.messageWorkspace(d.data(),summary)})).filter(m=>W.matchesScope(scope,m.workspace)),
    nextCursor: snapshot.size > pageSize && last
      ? { atMs: Number(last.data().createdAtMs || 0), id: last.id }
      : null,
  };
}

// One-time projection of legacy activity; message documents remain unchanged.
// Older history is still cursor-paginated by listMessages, never deleted.
async function conversationDto(snap,scope) {
  let summary=snap.data()||{};
  if(!summary.workspaceProjectionVersion) {
    const recent=await snap.ref.collection("messages").orderBy("createdAtMs","desc").limit(100).get();
    let activity={...(summary.workspaceActivity||{})};
    for(const d of [...recent.docs].reverse())activity=W.activity({workspaceActivity:activity},{...d.data(),id:d.id},W.messageWorkspace(d.data(),summary));
    if(!recent.docs.length)activity=W.activity({}, {text:summary.lastMessageText,direction:summary.lastMessageDirection,createdAtMs:summary.lastActivityAtMs},W.messageWorkspace({text:summary.lastMessageText},summary));
    await db.runTransaction(async tx=>{
      const current=await tx.get(snap.ref);
      if(current.exists&&!current.data().workspaceProjectionVersion&&current.data().lastActivityAtMs===summary.lastActivityAtMs)
        tx.set(snap.ref,{workspaceActivity:activity,workspaceProjectionVersion:1},{merge:true});
    });
    summary={...summary,workspaceActivity:activity};
  }
  const scoped=W.scopedSummary(summary,scope);
  if(!scoped)return null;
  const suppressed=scope==="academy"&&(await db.collection("privateAcademySuppression").doc(crypto.createHash("sha256").update(snap.id).digest("hex")).get()).exists;
  let academyQualified=false;
  const campaign=String(summary.academyCampaignId||"hod-dj-academy-waitlist");
  if(scope==="academy"&&/^[a-z0-9_-]{1,100}$/.test(campaign)){
    const lead=(await db.collection("privateAcademyCampaigns").doc(campaign).collection("leads").doc(crypto.createHash("sha256").update(snap.id).digest("hex")).get()).data();
    academyQualified=!!lead?.submittedAtMs&&lead.advance==="yes"&&["immediately","week"].includes(lead.joining);
  }
  return {...documentDto(snap),...scoped,id:snap.id,academyBlocked:!!suppressed,academyQualified};
}

async function moveMessages(body,caller){
  const id=String(body.conversationId||""),scope=W.workspace(body.targetWorkspace),ids=body.messageIds;
  if(!validConversationId(id)||!Array.isArray(ids)||!ids.length||ids.length>25||ids.some(x=>!validMessageCursor({id:x,atMs:0})))throw Object.assign(Error("invalid_input"),{status:400});
  const ref=db.collection(CONVERSATIONS).doc(id);
  await db.runTransaction(async tx=>{
    const [summary,...messages]=await Promise.all([tx.get(ref),...ids.map(mid=>tx.get(ref.collection("messages").doc(mid)))]);
    if(!summary.exists||messages.some(d=>!d.exists))throw Object.assign(Error("not_found"),{status:404});
    for(const m of messages)tx.update(m.ref,{workspace:scope,routedBy:caller.staffId,routedAtMs:Date.now(),previousWorkspace:W.messageWorkspace(m.data(),summary.data())});
    // Clear only the cached projection. History is retained and rebuilt on read.
    const latest=messages.find(m=>m.data().direction==="inbound"&&m.data().metaMessageId===summary.data().lastInboundMetaMessageId);
    tx.update(ref,{workspaceActivity:admin.firestore.FieldValue.delete(),workspaceProjectionVersion:0,
      ...(latest?{activeWorkspace:scope,activeWorkspaceAtMs:Number(latest.data().metaTimestampMs||0),lastInboundWorkspace:scope}:{})});
  });
  return {};
}

// The list/messages DTO already returns botFailure on the inbox summary.
// Acknowledgement changes only the staff-visible alert, never replays a
// customer message or touches booking state.
async function acknowledgeBotFailure(body) {
  const conversationId = String(body.conversationId || "");
  const failureId = String(body.failureId || "");
  if (!/^[a-f0-9]{64}$/.test(failureId) || (conversationId && !validConversationId(conversationId))) {
    throw Object.assign(new Error("invalid_input"), { status: 400 });
  }
  const failureRef = db.collection("botInboundFailures").doc(failureId);
  const ref = conversationId ? db.collection(CONVERSATIONS).doc(conversationId) : null;
  await db.runTransaction(async (tx) => {
    const [failure, snap] = await Promise.all([tx.get(failureRef), ref ? tx.get(ref) : Promise.resolve(null)]);
    if (!failure.exists || (conversationId && (failure.data()?.conversationKey !== conversationId ||
      !snap.exists || snap.data()?.botFailure?.id !== failureId)) ||
      (!conversationId && failure.data()?.channel !== "instagram")) {
      throw Object.assign(new Error("not_found"), { status: 404 });
    }
    const acknowledgedAtMs = Date.now();
    tx.update(failureRef, { unresolved: false, acknowledgedAtMs });
    if (ref) tx.update(ref, { "botFailure.unresolved": false, "botFailure.acknowledgedAtMs": acknowledgedAtMs });
  });
  return { acknowledged: true };
}

async function listBotFailures(body) {
  const pageSize = boundedPageSize(body.pageSize, 30, 100);
  const cursor = body.cursor;
  if (cursor != null && (!Number.isSafeInteger(cursor.atMs) || cursor.atMs <= 0 ||
    !/^[a-f0-9]{64}$/.test(String(cursor.id || "")))) {
    throw Object.assign(new Error("invalid_input"), { status: 400 });
  }
  let query = db.collection("botInboundFailures")
    .orderBy("atMs", "desc").orderBy(admin.firestore.FieldPath.documentId(), "desc");
  if (cursor) query = query.startAfter(cursor.atMs, cursor.id);
  const snapshot = await query.limit(pageSize + 1).get();
  const docs = snapshot.docs.slice(0, pageSize);
  const last = docs[docs.length - 1];
  return {
    data: docs.map(documentDto),
    nextCursor: snapshot.size > pageSize && last ? { atMs: last.data().atMs, id: last.id } : null,
  };
}

async function manualReply(body, caller) {
  const scope=W.workspace(body.workspace);
  const conversationId = String(body.conversationId || "");
  const text = String(body.text || "").trim();
  const requestKey = String(body.requestKey || "");
  const attachment = body.attachment == null ? null : validateAttachment(body.attachment);
  if (!validConversationId(conversationId) || (!text && !attachment)
      || text.length > (attachment ? 1024 : 4096) || !validRequestKey(requestKey)) {
    throw Object.assign(new Error("invalid_input"), { status: 400 });
  }
  const messageType = attachment?.messageType || "text";
  const attachmentMetadata = attachment ? {
    filename: attachment.filename, mimeType: attachment.mimeType, byteSize: attachment.byteSize,
    ...(text ? { caption: text } : {}),
  } : {};
  const payloadDigest = crypto.createHash("sha256")
    .update(scope).update("\0").update(text).update("\0").update(messageType).update("\0")
    .update(attachment?.filename || "").update("\0").update(attachment?.mimeType || "").update("\0")
    .update(attachment?.bytes || Buffer.alloc(0)).digest("hex");
  const summaryRef = db.collection(CONVERSATIONS).doc(conversationId);
  const requestId = crypto.createHash("sha256").update(requestKey).digest("hex");
  const outboxRef = summaryRef.collection("outbox").doc(`manual_${requestId}`);
  const messageRef = summaryRef.collection("messages").doc(`manual_${requestId}`);
  const reservation = await db.runTransaction(async (transaction) => {
    const [summary, existing] = await Promise.all([transaction.get(summaryRef), transaction.get(outboxRef)]);
    const blocked=scope==="academy"?await transaction.get(db.collection("privateAcademySuppression").doc(crypto.createHash("sha256").update(conversationId).digest("hex"))):null;
    const decision = manualReplyDecision(existing.exists ? existing.data() : null, payloadDigest);
    if (decision.invalid) throw Object.assign(new Error("invalid_input"), { status: 400 });
    if (!decision.reserve) return decision;
    if (!summary.exists) throw Object.assign(new Error("not_found"), { status: 404 });
    if(blocked?.exists)throw Object.assign(Error("academy_opted_out"),{status:409});
    // This is Meta's original user-message timestamp, not webhook receipt time.
    if (!withinFreeformWindow(summary.data().lastInboundMetaTimestampMs)) {
      throw Object.assign(new Error("template_required"), { status: 409 });
    }
    const nowMs = Date.now();
    const nextFenceGeneration = Number(summary.data().fenceGeneration || 0) + 1;
    const at = admin.firestore.FieldValue.serverTimestamp();
    const outboxData = {
      requestKey, payloadDigest, messageId: messageRef.id, status: attachment ? "uploading" : "dispatching", text, type: messageType,
      ...attachmentMetadata,
      fenceGeneration: nextFenceGeneration, createdAt: at, createdAtMs: nowMs,
    };
    const messageData = {
      workspace:scope,
      direction: "outbound", senderType: "staff", staffId: String(caller.staffId),
      staffName: String(caller.staffName || "").slice(0, 120), type: messageType, text,
      ...attachmentMetadata, status: attachment ? "uploading" : "dispatching", requestKey, createdAt: at, createdAtMs: nowMs,
    };
    if (decision.retry) {
      transaction.set(outboxRef, { ...outboxData, retryAt: at }, { merge: true });
      transaction.set(messageRef, { ...messageData, retryAt: at }, { merge: true });
    } else {
      transaction.create(outboxRef, outboxData);
      transaction.create(messageRef, messageData);
    }
    transaction.set(summaryRef, {
      workspaceActivity:W.activity(summary.data(),{...messageData,id:messageRef.id},scope),
      activeWorkspace:scope,activeWorkspaceAtMs:nowMs,
      botPaused: true, fenceGeneration: nextFenceGeneration,
      takeoverAt: at, takeoverBy: String(caller.staffId),
      takeoverByName: String(caller.staffName || "").slice(0, 120),
      lastMessageText: (text || `📎 ${attachment.filename}`).slice(0, 240), lastMessageDirection: "outbound",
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
    throw Object.assign(new Error(reservation.unknown ? "reply_status_unknown" : "reply_in_progress"), { status: 409 });
  }
  try {
    const config = metaConfig();
    if (!config) throw Object.assign(new Error("service_unavailable"), { status: 503, retrySafe: true });
    let metaMediaId = "";
    if (attachment) {
      metaMediaId = await metaUpload(config, attachment);
      await db.runTransaction(async (transaction) => {
        transaction.update(outboxRef, { status: "uploaded", metaMediaId, uploadedAt: admin.firestore.FieldValue.serverTimestamp() });
        transaction.update(messageRef, { status: "uploaded", metaMediaId });
      });
      await db.runTransaction(async (transaction) => {
        transaction.update(outboxRef, { status: "dispatching", dispatchStartedAt: admin.firestore.FieldValue.serverTimestamp() });
        transaction.update(messageRef, { status: "dispatching" });
      });
    }
    const payload = {
      messaging_product: "whatsapp", recipient_type: "individual", to: conversationId,
      type: messageType,
      ...(attachment ? {
        [messageType]: {
          id: metaMediaId,
          ...(text ? { caption: text } : {}),
          ...(messageType === "document" ? { filename: attachment.filename } : {}),
        },
      } : { text: { body: text, preview_url: true } }),
    };
    const response = await metaPost(config, payload);
    const metaMessageId = String(response?.messages?.[0]?.id || "");
    if (!metaMessageId) throw Object.assign(new Error("WhatsApp provider returned no message ID"), { status: 502 });
    await db.runTransaction(async (transaction) => {
      const orphanRef = metaMessageId
        ? summaryRef.collection("statusOrphans").doc(crypto.createHash("sha256").update(metaMessageId).digest("hex"))
        : null;
      const orphan = orphanRef ? await transaction.get(orphanRef) : null;
      const ranks = { sent: 1, delivered: 2, read: 3, failed: 4 };
      const reconciledStatus = orphan?.exists && (ranks[orphan.data()?.status] || 0) > ranks.sent
        ? orphan.data().status : "sent";
      transaction.update(outboxRef, {
        status: "sent", metaMessageId, ...(metaMediaId ? { metaMediaId } : {}),
        sentAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      transaction.update(messageRef, {
        status: reconciledStatus, metaMessageId, ...(metaMediaId ? { metaMediaId } : {}),
        sentAt: admin.firestore.FieldValue.serverTimestamp(),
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
    if (error?.retrySafe) await db.runTransaction(async (transaction) => {
      transaction.update(outboxRef, { status: "retryable_failed", failedAt: admin.firestore.FieldValue.serverTimestamp() });
      transaction.update(messageRef, { status: "retryable_failed", failedAt: admin.firestore.FieldValue.serverTimestamp() });
    });
    if (error?.retrySafe) error.message = "reply_retryable";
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
  const scope=W.workspace(body.workspace);
  const conversationId = String(body.conversationId || "");
  if (!validConversationId(conversationId)) throw Object.assign(new Error("invalid_input"), { status: 400 });
  const ref = db.collection(CONVERSATIONS).doc(conversationId);
  const snapshot = await ref.get();
  if (!snapshot.exists) throw Object.assign(new Error("not_found"), { status: 404 });
  const metaMessageId = String(snapshot.data().lastInboundMetaMessageId || "");
  if (metaMessageId) {
    const config = metaConfig();
    await metaPost(config, {
      messaging_product: "whatsapp",
      status: "read",
      message_id: metaMessageId,
    });
  }
  await ref.set({
    workspaceReadAt:{[scope]:Date.now()},
    unreadCount: 0,
    readAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
  return {};
}

const whatsappInboxAdmin = functions
  .runWith({ secrets: ["WHATSAPP_TOKEN", "WHATSAPP_AUTOMATION_PHONE_ID"] })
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
      else if (body.action === "conversation") {
        if (!validConversationId(body.conversationId)) throw Object.assign(new Error("invalid_input"), {status:400});
        const snapshot = await db.collection(CONVERSATIONS).doc(String(body.conversationId)).get();
        if (!snapshot.exists) throw Object.assign(new Error("not_found"), {status:404});
        result = { data: await conversationDto(snapshot,W.workspace(body.workspace)) || {
          ...documentDto(snapshot),workspace:W.workspace(body.workspace),lastMessageText:"",
          ...W.replyWindow(snapshot.data()),academyBlocked:W.workspace(body.workspace)==="academy"&&(await db.collection("privateAcademySuppression").doc(crypto.createHash("sha256").update(snapshot.id).digest("hex")).get()).exists
        } };
      }
      else if (body.action === "messages") result = await listMessages(body);
      else if (body.action === "bot_failures") result = await listBotFailures(body);
      else if (body.action === "ack_bot_failure") result = await acknowledgeBotFailure(body);
      else if (body.action === "reply") result = await manualReply(body, caller);
      else if (body.action === "move_messages") result = await moveMessages(body,caller);
      else if (body.action === "takeover") result = await setTakeover(body, caller, true);
      else if (body.action === "resume") result = await setTakeover(body, caller, false);
      else if (body.action === "mark_read") result = await markRead(body);
      else throw Object.assign(new Error("invalid_input"), { status: 400 });
      return res.json({ ok: true, ...result });
    } catch (error) {
      const status = Number(error?.status || 500);
      const reason = ["invalid_input", "invalid_attachment", "not_found", "template_required", "service_unavailable",
        "reply_status_unknown", "reply_in_progress", "reply_retryable","academy_opted_out"]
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
  safeAttachmentFilename, decodeBase64, validateAttachment, MAX_ATTACHMENT_BYTES, crc32, outboxStageTransition,
};