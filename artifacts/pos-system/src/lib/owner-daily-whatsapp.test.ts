import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const clientSource = readFileSync(new URL("./owner-daily-whatsapp.ts", import.meta.url), "utf8");
const cardSource = readFileSync(new URL("../components/OwnerDailyWhatsAppCard.tsx", import.meta.url), "utf8");
const adminSource = readFileSync(new URL("../pages/AdminPage.tsx", import.meta.url), "utf8");

test("real client preserves capabilities through preview and enforces advertised owner limit", async () => {
  const settings = {
    revision: 3, enabled: false, recipients: [{ phone: "+919000000000", consent: true }],
    templateName: "hod_owner_morning_sales_v3", templateLanguage: "en", templateConfirmed: true,
  };
  const response = {
    ok: true, revision: 3, schemaVersion: 2, storageSchemaVersion: 2,
    capabilities: { multiRecipient: true, maxRecipients: 1 }, settings, lastRun: null,
  };
  const requests: Record<string, unknown>[] = [];
  const module = { exports: {} };
  const compiled = ts.transpileModule(clientSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(compiled, {
    module, exports: module.exports, AbortController, setTimeout, clearTimeout,
    require: (name: string) => {
      assert.equal(name, "./firebase");
      return { auth: { currentUser: { getIdToken: async () => "offline-fixture" } } };
    },
    fetch: async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      return { ok: true, status: 200, json: async () => body.action === "preview"
        ? { ok: true, schemaVersion: 2, preview: {
          night: "2026-09-15", text: "Fixture report", status: "PROVISIONAL",
          generatedAt: "2026-09-16T01:30:00Z", sourceUpdatedAt: null,
        } } : response };
    },
  });
  const client = module.exports as typeof import("./owner-daily-whatsapp");
  await client.serverGetOwnerDailyWhatsApp();
  await client.serverPreviewOwnerDailyWhatsApp(settings);
  await client.serverSaveOwnerDailyWhatsApp(settings);
  assert.deepEqual(requests.map(r => r.action), ["get", "preview", "save"]);
  assert.equal(requests[2].expectedRevision, 3);
  await assert.rejects(client.serverSaveOwnerDailyWhatsApp({
    ...settings, recipients: [...settings.recipients, { phone: "+919000000001", consent: true }],
  }), /at most 1 owners/);
  assert.equal(requests.length, 3);
});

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
  assert.match(clientSource, /recipients: OwnerDailyWhatsAppRecipient\[\]/);
  assert.match(clientSource, /legacy_client_unsupported/);
  assert.match(clientSource, /lastServerCapabilities/);
  assert.match(clientSource, /rawMaxRecipients > 0/);
  assert.match(clientSource, /schemaVersion === SETTINGS_SCHEMA_VERSION/);
  assert.match(clientSource, /expectedRevision: settings\.revision/);
  assert.match(clientSource, /LEGACY_OWNER_DAILY_WHATSAPP_TEMPLATE_NAME/);
  assert.match(clientSource, /PREVIOUS_OWNER_DAILY_WHATSAPP_TEMPLATE_NAME/);
  assert.match(clientSource, /16-parameter report/);
  assert.match(clientSource, /Template update required/);
  assert.doesNotMatch(cardSource, /localStorage/);
});

test("owner daily WhatsApp card is an initially collapsed, keyboard-accessible dropdown", () => {
  assert.match(cardSource, /useState\(true\)/);
  assert.match(cardSource, /aria-expanded=\{!collapsed\}/);
  assert.match(cardSource, /aria-controls="owner-daily-whatsapp-body"/);
  assert.match(cardSource, /hidden=\{collapsed\}/);
  assert.match(cardSource, /button-toggle-owner-daily-whatsapp/);
  assert.match(cardSource, /status-owner-daily-whatsapp-collapsed/);
  assert.match(cardSource, /settings_conflict/);
  assert.match(cardSource, /RELOAD CURRENT SETTINGS/);
  assert.match(cardSource, /OWNER_DAILY_WHATSAPP_TEMPLATE_NAME/);
  assert.match(cardSource, /templateConfirmed: false, enabled: false/);
});

test("daily card is mounted only for the authenticated admin sales surface", () => {
  assert.match(adminSource, /hasRole\("admin"\) && \(STAFF_AUTH_ENABLED \? \(/);
  assert.match(adminSource, /<OwnerDailyWhatsAppCard \/>/);
});