import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const clientSource = readFileSync(new URL("./owner-daily-whatsapp.ts", import.meta.url), "utf8");
const cardSource = readFileSync(new URL("../components/OwnerDailyWhatsAppCard.tsx", import.meta.url), "utf8");
const adminSource = readFileSync(new URL("../pages/AdminPage.tsx", import.meta.url), "utf8");

test("owner daily WhatsApp client keeps the deployed endpoint and bearer contract", () => {
  assert.match(clientSource, /ownerDailyWhatsAppAdmin/);
  assert.match(clientSource, /Authorization: `Bearer \$\{bearer\}`/);
  assert.match(clientSource, /action: "get"/);
  assert.match(clientSource, /action: "save"/);
  assert.match(clientSource, /action: "preview"/);
  assert.match(clientSource, /No fallback success was reported/);
});

test("owner daily WhatsApp card protects disabled drafts and remains read-only for preview", () => {
  assert.match(clientSource, /if \(!settings\.enabled\) return \[\]/);
  assert.match(clientSource, /isE164Recipient/);
  assert.match(cardSource, /DISABLE &amp; SAVE/);
  assert.match(cardSource, /PREVIEW \(NO SEND\)/);
  assert.doesNotMatch(cardSource, /localStorage/);
});

test("daily card is mounted only for the authenticated admin sales surface", () => {
  assert.match(adminSource, /hasRole\("admin"\) && \(STAFF_AUTH_ENABLED \? \(/);
  assert.match(adminSource, /<OwnerDailyWhatsAppCard \/>/);
});