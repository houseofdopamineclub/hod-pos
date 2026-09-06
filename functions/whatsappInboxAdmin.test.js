const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  boundedPageSize,
  validConversationId,
  withinFreeformWindow,
  cursorFrom,
  validMessageCursor,
  validRequestKey,
  manualReplyDecision,
  safeAttachmentFilename,
  decodeBase64,
  validateAttachment,
  MAX_ATTACHMENT_BYTES,
  crc32,
  outboxStageTransition,
} = require("./whatsappInboxAdmin");

test("inbox page sizes are bounded for low-read pagination", () => {
  assert.equal(boundedPageSize(undefined), 30);
  assert.equal(boundedPageSize(0), 1);
  assert.equal(boundedPageSize(500), 100);
  assert.equal(boundedPageSize(25), 25);
});

test("manual reply request keys and outbox decisions are idempotent", () => {
  assert.equal(validRequestKey("reply_key_123456"), true);
  assert.equal(validRequestKey("short"), false);
  assert.deepEqual(manualReplyDecision(null), { reserve: true });
  assert.equal(manualReplyDecision({ status: "sent", messageId: "m" }).duplicate, true);
  assert.equal(manualReplyDecision({ status: "dispatching" }).unknown, true);
  assert.deepEqual(manualReplyDecision({ status: "retryable_failed", messageId: "m" }), {
    reserve: true, retry: true, result: { status: "retryable_failed", messageId: "m" },
  });
  assert.deepEqual(manualReplyDecision(
    { status: "retryable_failed", payloadDigest: "original" }, "changed",
  ), { reserve: false, invalid: true });
});

test("attachment filenames and MIME types are strictly allowlisted", () => {
  assert.deepEqual(safeAttachmentFilename("floor plan.png"), { filename: "floor plan.png", extension: "png" });
  assert.equal(safeAttachmentFilename("../plan.png"), null);
  assert.equal(safeAttachmentFilename("payload.svg"), null);
  assert.equal(safeAttachmentFilename("run.exe"), null);
  assert.throws(() => validateAttachment({
    filename: "image.png", mimeType: "image/svg+xml", base64: Buffer.from("<svg/>").toString("base64"),
  }), /invalid_attachment/);
});

test("attachment decoder enforces canonical base64 and the five MiB limit", () => {
  assert.deepEqual(decodeBase64(Buffer.from("hello").toString("base64")), Buffer.from("hello"));
  assert.equal(decodeBase64("not base64!"), null);
  assert.equal(decodeBase64(Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64")), null);
});

test("attachment signatures must agree with extension and MIME", () => {
  const chunk = (type, data) => {
    const result = Buffer.alloc(12 + data.length); result.writeUInt32BE(data.length); result.write(type, 4); data.copy(result, 8);
    result.writeUInt32BE(crc32(result.subarray(4, 8 + data.length)), 8 + data.length); return result;
  };
  const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", Buffer.from([0,0,0,1,0,0,0,1,8,2,0,0,0])), chunk("IDAT", Buffer.alloc(0)), chunk("IEND", Buffer.alloc(0))]);
  const valid = validateAttachment({ filename: "photo.png", mimeType: "image/png", base64: png.toString("base64") });
  assert.equal(valid.messageType, "image");
  assert.equal(valid.byteSize, png.length);
  assert.throws(() => validateAttachment({
    filename: "photo.jpg", mimeType: "image/jpeg", base64: png.toString("base64"),
  }), /invalid_attachment/);
  assert.throws(() => validateAttachment({
    filename: "archive.png", mimeType: "image/png", base64: Buffer.from("PK\u0003\u0004").toString("base64"),
  }), /invalid_attachment/);
});

test("image validators reject trailing and polyglot bytes", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAAElFTkSuQmCC", "base64");
  assert.throws(() => validateAttachment({
    filename: "trailing.png", mimeType: "image/png", base64: Buffer.concat([png, Buffer.from("<script>")]).toString("base64"),
  }), /invalid_attachment/);
  assert.throws(() => validateAttachment({
    filename: "notes.txt", mimeType: "text/plain", base64: Buffer.from("hello").toString("base64"),
  }), /invalid_attachment/);
});

test("outbox stages make dispatch ambiguous failures non-retryable", () => {
  assert.equal(outboxStageTransition("uploading", "uploaded"), true);
  assert.equal(outboxStageTransition("uploaded", "dispatching"), true);
  assert.equal(outboxStageTransition("dispatching", "retryable_failed"), false);
  assert.equal(manualReplyDecision({ status: "dispatching" }).unknown, true);
  assert.equal(manualReplyDecision({ status: "retryable_failed" }).retry, true);
});

test("message cursors accept only generated document identifiers", () => {
  assert.equal(validMessageCursor({ atMs: 123, id: "a".repeat(64) }), true);
  assert.equal(validMessageCursor({ atMs: 123, id: "../messages" }), false);
  assert.equal(validMessageCursor({ atMs: "not-a-number", id: "a".repeat(64) }), false);
});

test("WhatsApp conversation IDs reject paths and malformed input", () => {
  assert.equal(validConversationId("919876543210"), true);
  assert.equal(validConversationId("919876543210/messages"), false);
  assert.equal(validConversationId("+919876543210"), false);
  assert.equal(validConversationId("123"), false);
});

test("freeform replies close exactly at the Meta 24-hour boundary", () => {
  const now = 200_000_000;
  assert.equal(withinFreeformWindow(now - 24 * 60 * 60 * 1000 + 1, now), true);
  assert.equal(withinFreeformWindow(now - 24 * 60 * 60 * 1000, now), false);
  assert.equal(withinFreeformWindow(0, now), false);
});

test("pagination cursors require bounded phone IDs and safe timestamps", () => {
  assert.deepEqual(cursorFrom({ atMs: 123, id: "919876543210" }), {
    atMs: 123,
    id: "919876543210",
  });
  assert.equal(cursorFrom({ atMs: -1, id: "919876543210" }), null);
  assert.equal(cursorFrom({ atMs: 1.2, id: "919876543210" }), null);
  assert.equal(cursorFrom({ atMs: 123, id: "../bad" }), null);
});

test("status callbacks are durably orphaned and reconciled after send persistence", () => {
  const source = fs.readFileSync(path.join(__dirname, "whatsappBot.js"), "utf8");
  assert.match(source, /collection\("statusOrphans"\)/);
  assert.match(source, /whatsappStatusRank\(status\.status\) >= whatsappStatusRank\(existingOrphan\.data\(\)\?\.status\)/);
  assert.match(source, /if \(orphan\?\.exists\) transaction\.delete\(orphan\.ref\)/);
  assert.match(source, /expiresAtMs: Date\.now\(\) \+ \(7 \* 24 \* 60 \* 60 \* 1000\)/);
});

test("customer conversation senders use only the automation phone secret", () => {
  const bot = fs.readFileSync(path.join(__dirname, "whatsappBot.js"), "utf8");
  const admin = fs.readFileSync(path.join(__dirname, "whatsappInboxAdmin.js"), "utf8");
  for (const source of [bot, admin]) {
    assert.match(source, /process\.env\.WHATSAPP_AUTOMATION_PHONE_ID/);
    assert.match(source, /["']WHATSAPP_AUTOMATION_PHONE_ID["']/);
    assert.doesNotMatch(source, /process\.env\.WHATSAPP_PHONE_ID/);
    assert.doesNotMatch(source, /["']WHATSAPP_PHONE_ID["']/);
    assert.doesNotMatch(source, /legacyCfg\(["']whatsapp["'],\s*["']phoneid["']\)/);
  }
  assert.match(bot, /WHATSAPP_AUTOMATION_PHONE_ID missing/);
  assert.match(admin, /WHATSAPP_AUTOMATION_PHONE_ID missing/);
});

test("operational WhatsApp senders never read the automation phone secret", () => {
  let root = __dirname;
  let canonical = fs.existsSync(path.join(__dirname, "public-reservations.js")) ? __dirname : null;
  while (!canonical && !fs.existsSync(path.join(root, "deliverables/HOD-VAPT-LIVE-FUNCTIONS-MERGED-20260903/functions"))) {
    const parent = path.dirname(root);
    assert.notEqual(parent, root, "workspace root containing canonical functions was not found");
    root = parent;
  }
  canonical ||= path.join(root, "deliverables/HOD-VAPT-LIVE-FUNCTIONS-MERGED-20260903/functions");
  for (const name of [
    "public-reservations.js",
    "managerOtp.js",
    "myBookingsLookup.js",
    "bookingRescueWebhook.js",
  ]) {
    const source = fs.readFileSync(path.join(canonical, name), "utf8");
    assert.doesNotMatch(source, /WHATSAPP_AUTOMATION_PHONE_ID/, `${name} must keep its operational sender`);
  }
});

test("post-send inbox reload replaces its cursor boundary with the same response", () => {
  const pagePath = ["../artifacts", "../../artifacts", "../../../artifacts", "../../../../artifacts"]
    .map(base => path.join(__dirname, `${base}/pos-system/src/pages/WhatsAppInboxPage.tsx`))
    .find(fs.existsSync);
  const page = fs.readFileSync(pagePath, "utf8");
  assert.match(page, /const reload = messageReloadState\(res\);/);
  assert.match(page, /setMsgCursor\(reload\.msgCursor\);\s+setHasMoreMsg\(reload\.hasMoreMsg\);/);
});