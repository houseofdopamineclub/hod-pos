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
  assert.equal(manualReplyDecision({ status: "sending" }).inProgress, true);
  assert.equal(manualReplyDecision({ status: "failed" }).reserve, false);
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