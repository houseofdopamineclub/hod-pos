"use strict";
// HOD Club WhatsApp promos (Boss → Messaging → Promos).
// Sends ONLY from 96864 44906 (WHATSAPP_AUTOMATION_PHONE_ID). The operational
// sender 93536 87198 is rejected by the sender check in service.js.
const functions = require("firebase-functions/v1");
const admin = require("firebase-admin");
const { createService, CAMPAIGNS } = require("./service");
if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();

async function* scan(collection, fields) {
  let last = null;
  for (;;) {
    let q = db.collection(collection).select(...fields).orderBy(admin.firestore.FieldPath.documentId()).limit(2000);
    if (last) q = q.startAfter(last);
    const page = await q.get();
    if (page.empty) return;
    yield page.docs.map(d => ({ ...d.data(), __id: d.id }));
    last = page.docs[page.docs.length - 1];
    if (page.size < 2000) return;
  }
}
const service = createService({ db, admin, scan });
const region = functions.region("asia-south1");
const secrets = ["WHATSAPP_TOKEN", "WHATSAPP_AUTOMATION_PHONE_ID"];

const ERRORS = ["invalid_input", "template_invalid", "template_immutable", "template_capacity", "template_not_approved", "not_found",
  "sender_not_configured", "wrong_sender", "sender_unhealthy", "meta_rejected", "meta_outcome_unknown", "rate_limited",
  "test_confirmation_required", "recipient_opted_out", "index_busy", "index_missing", "event_not_found", "audience_too_large",
  "no_recipients", "launch_confirmation_required", "launch_preview_expired"];

exports.clubPromoAdmin = region.runWith({ timeoutSeconds: 540, memory: "1GB", secrets }).https.onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ ok: false, reason: "invalid_input" });
  const caller = await service.boss(req);
  if (!caller) return res.status(403).json({ ok: false, reason: "forbidden" });
  const b = req.body || {};
  try {
    let r;
    switch (b.action) {
      case "workspace": r = await service.workspace(); break;
      case "templates_refresh": r = { templates: await service.refreshTemplates() }; break;
      case "template_save": r = await service.saveTemplate(b, caller); break;
      case "template_submit": r = await service.submitTemplate(b, caller); break;
      case "template_status": r = { template: await service.templateStatus(b.templateId) }; break;
      case "template_test": r = await service.testTemplate(b, caller); break;
      case "index_refresh": r = await service.refreshIndex(caller); break;
      case "audience_preview": r = await service.preview(b); break;
      case "launch_preview": r = await service.launchPreview(b, caller); break;
      case "launch": r = await service.start(b, caller); break;
      case "campaign": r = await service.campaignDetail(b.campaignId); break;
      case "pause": case "resume": r = await service.setState(b.campaignId, b.action); break;
      case "optout_add": r = await service.addOptOuts(b.numbers); break;
      case "price_set": r = await service.setPrice(b.priceInr); break;
      default: throw Error("invalid_input");
    }
    return res.json({ ok: true, ...r });
  } catch (e) {
    const reason = ERRORS.includes(e.message) ? e.message : "service_unavailable";
    if (reason === "service_unavailable") console.error("[clubPromoAdmin]", b.action, e);
    return res.status(reason === "service_unavailable" ? 500 : 400).json({ ok: false, reason, ...(e.detail ? { detail: String(e.detail).slice(0, 300) } : {}) });
  }
});

exports.clubPromoWorker = region.runWith({ timeoutSeconds: 300, memory: "256MB", secrets, maxInstances: 3 })
  .firestore.document(`${CAMPAIGNS}/{campaignId}`).onWrite(async (change, ctx) => {
    const next = change.after.data(), before = change.before.data();
    if (next?.state === "running" && next.tick && next.tick !== before?.tick) await service.runTick(ctx.params.campaignId, next.tick);
  });

exports.clubPromoReceipts = region.runWith({ timeoutSeconds: 60, memory: "256MB" })
  .firestore.document("whatsappInboxConversations/{phone}/messages/{message}").onWrite(async (change, ctx) => {
    await service.messageChanged(change.after.exists ? change.after.data() : null, change.before.exists ? change.before.data() : null, ctx.params.phone);
  });

exports.clubPromoScheduler = region.runWith({ timeoutSeconds: 120, memory: "256MB" })
  .pubsub.schedule("every 15 minutes").timeZone("Asia/Kolkata").onRun(async () => { await service.scheduled(); });
