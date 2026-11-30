"use strict";
const functions = require("firebase-functions");
const admin = require("firebase-admin");
const fs = require("node:fs");
const path = require("node:path");
const { createService, COLLECTION } = require("./service");
const { CAMPAIGN } = require("./core");
const {validId}=require("./campaigns");
if (!admin.apps.length) admin.initializeApp();
const service = createService({db:admin.firestore(),admin});
const region = functions.region("asia-south1");
const secured = region.runWith({timeoutSeconds:180,memory:"256MB",secrets:["WHATSAPP_TOKEN","WHATSAPP_AUTOMATION_PHONE_ID"]});
function headers(res) {
  res.set("Access-Control-Allow-Origin","*");
  res.set("Access-Control-Allow-Methods","POST, GET, OPTIONS");
  res.set("Access-Control-Allow-Headers","Content-Type, Authorization");
  res.set("Cache-Control","no-store");
  res.set("Referrer-Policy","no-referrer");
  res.set("X-Content-Type-Options","nosniff");
}
function error(res,e) {
  const reason = String(e.message || "");
  const allowed = ["invalid_input","invalid_form","invalid_invitation","phone_mismatch","consent_required","invalid_csv",
    "invalid_zip","csv_required","missing_columns","import_too_large","campaign_capacity","pause_before_import",
    "already_running","import_first","template_not_approved","sender_not_configured","wrong_sender","meta_rejected","meta_outcome_unknown","rate_limited","not_found","no_pending_recipients","form_not_ready",
    "template_invalid","template_immutable","template_not_selected","template_capacity","test_confirmation_required","test_already_reserved","recipient_opted_out","academy_marketing_required","launch_confirmation_required","launch_preview_expired",
    "academy_opted_out","invitation_expired","followup_rate_limited"];
  return res.status(allowed.includes(reason) ? 400 : 500).json({ok:false,reason:allowed.includes(reason) ? reason : "service_unavailable",
    ...(reason==="template_invalid"?{detail:String(e.detail||"").slice(0,300)}:{})});
}
exports.academyCampaignAdmin = secured.https.onRequest(async (req,res) => {
  headers(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ok:false,reason:"invalid_input"});
  const caller = await service.boss(req);
  if (!caller) return res.status(403).json({ok:false,reason:"forbidden"});
  try {
    const b = req.body || {}; let result;
    const selected=b.campaignId||CAMPAIGN;
    if(!validId(selected))throw Error("invalid_input");
    const scoped=selected===CAMPAIGN?service:createService({db:admin.firestore(),admin,campaignId:selected});
    if (b.action === "list") result = await scoped.list();
    else if (b.action === "import") result = await scoped.importLeads(b,caller);
    else if (b.action === "template_status") result = await scoped.templateStatus();
    else if (b.action === "start" && b.confirmLaunch === true) result = await scoped.start(caller,b.previewId);
    else if (b.action === "pause") result = await scoped.pause();
    else if (b.action === "follow_up") result = await scoped.followUp(b,caller);
    else if (b.action === "export") result = await scoped.exportLeads(b.scope || (b.qualifiedOnly === true ? "qualified" : "all"));
    else if (b.action === "chat") result = await scoped.chat(b.leadId);
    else if(b.action==="workspace")result=await scoped.workspace();
    else if(b.action==="campaign_create")result=await scoped.createCampaign(b,caller);
    else if(b.action==="template_select")result=await scoped.selectTemplate(b,caller);
    else if(b.action==="launch_preview")result=await scoped.launchPreview(caller);
    else if(b.action==="templates_save")result=await scoped.templates.save(b,caller);
    else if(b.action==="templates_submit")result=await scoped.templates.submit(b,caller);
    else if(b.action==="templates_status")result=await scoped.templates.status(b.templateId);
    else if(b.action==="templates_test")result=await scoped.templates.test(b,caller);
    else if(b.action==="inbox_lead")result=await scoped.inbox.lead(b);
    else if(b.action==="inbox_templates")result=await scoped.inbox.available(b);
    else if(b.action==="inbox_template_send")result=await scoped.inbox.send(b,caller);
    else throw new Error("invalid_input");
    return res.json({ok:true,...result});
  } catch(e) { return error(res,e); }
});
exports.academyWaitlist = region.runWith({timeoutSeconds:30,memory:"256MB",maxInstances:10}).https.onRequest(async (req,res) => {
  headers(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method === "GET") {
    res.set("Content-Security-Policy","default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.set("X-Robots-Tag","noindex, nofollow");
    return res.type("html").send(fs.readFileSync(path.join(__dirname,"waitlist.html"),"utf8"));
  }
  if (req.method !== "POST") return res.status(405).json({ok:false,reason:"invalid_input"});
  if (Number(req.headers["content-length"] || 0) > 10000) return res.status(413).json({ok:false,reason:"invalid_input"});
  try { return res.json({ok:true,...await service.submit(req.body || {},req.ip || "unknown")}); }
  catch(e) { return error(res,e); }
});
exports.academyCampaignWorker = secured.firestore.document(`${COLLECTION}/${CAMPAIGN}`).onWrite(async change => {
  const next = change.after.data(), before = change.before.data();
  if (next?.state === "running" && next.tick && next.tick !== before?.tick) await service.runTick(next.tick);
});
// Keep the existing trigger unchanged. New named campaigns use a separate
// function so deployment never needs to delete/recreate the old worker.
exports.academyCampaignNamedWorker = secured.firestore.document(`${COLLECTION}/{campaignId}`).onWrite(async (change,context) => {
  const id=context.params.campaignId;
  if(id===CAMPAIGN||!validId(id))return;
  const next=change.after.data(),before=change.before.data();
  if(next?.state==="running"&&next.tick&&next.tick!==before?.tick){
    await createService({db:admin.firestore(),admin,campaignId:id}).runTick(next.tick);
  }
});
exports.academyCampaignReceipts = region.firestore.document("whatsappInboxConversations/{phone}/messages/{message}").onWrite(async change => {
  await service.messageChanged(change.after.exists ? change.after.data() : null,change.before.data());
});
