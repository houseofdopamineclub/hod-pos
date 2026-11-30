"use strict";
const crypto = require("node:crypto");
const C = require("./core");
const { workbook } = require("./excel");
const { projectLeads, totals, exportSelection } = require("./results");
const {createTemplates}=require("./templates");
const {createCampaigns,validId,attempted,CONTACTS}=require("./campaigns");
const P=require("./template-policy");
const W=require("./inbox-routing");
const {createInbox}=require("./inbox-service");
const COLLECTION = "privateAcademyCampaigns";
const SUPPRESSION = "privateAcademySuppression";
const TOKENS = "privateAcademyTokens";
const rank = s => ({ sent:1, delivered:2, read:3, failed:4 }[s] || 0);

function createService({ db, admin, fetchImpl = fetch, now = Date.now, env = process.env, campaignId=C.CAMPAIGN }) {
  if(!validId(campaignId))throw Error("invalid_input");
  const ref = db.collection(COLLECTION).doc(campaignId);
  const recipients = ref.collection("leads");
  const templates=createTemplates({db,meta,now,env});
  const campaigns=createCampaigns({db,now,templates});
  const inbox=createInbox({db,meta,templates,now,env});
  async function meta(path, body) {
    if (!env.WHATSAPP_TOKEN) throw new Error("sender_not_configured");
    let response;
    try {
      response = await fetchImpl(`https://graph.facebook.com/v21.0/${path}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "Content-Type":"application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20000),
      });
    } catch { throw Object.assign(new Error("meta_outcome_unknown"), { unknown: true }); }
    let data;
    try { data = await response.json(); } catch { throw Object.assign(new Error("meta_outcome_unknown"), { unknown: true }); }
    if (!response.ok || data.error) throw Object.assign(new Error("meta_rejected"), {
      code: Number(data.error?.code || response.status), unknown: response.status >= 500,
      providerDetail:String(data.error?.error_user_msg||data.error?.message||"")
        .replace(/\bEAA[A-Za-z0-9_-]+\b/g,"[redacted]")
        .replace(/access_token=[^&\s]+/gi,"access_token=[redacted]").slice(0,400),
    });
    return data;
  }
  async function templateStatus() {
    const c=(await ref.get()).data()||{},id=c.selectedTemplateId||(campaignId===C.CAMPAIGN?"legacy":"");
    if(!id)throw Error("template_not_selected");
    const {template}=await templates.status(id);
    await ref.set({templateName:template.name,templateStatus:template.status,templateMatches:template.matches===true,
      selectedTemplate:template,templateCheckedAtMs:now()},{merge:true});
    return {templateStatus:template.status,templateMatches:P.academyEligible(template),template};
  }
  async function boss(req) {
    const match = String(req.headers.authorization || "").match(/^Bearer (.+)$/);
    if (!match) return null;
    try {
      const c = await admin.auth().verifyIdToken(match[1]);
      if (typeof c.staffId !== "string" || c.uid !== c.staffId) return null;
      const snap = await db.collection("posStaff").doc(c.staffId).get(), row = snap.data();
      if (!snap.exists || row.active === false || !Number.isInteger(row.authVersion) || c.authVersion !== row.authVersion) return null;
      if (!(Array.isArray(row.roles) ? row.roles : [row.role]).includes("admin")) return null;
      if (c.boss !== true && !(Array.isArray(c.roles) ? c.roles : [c.role]).includes("admin")) return null;
      return c;
    } catch { return null; }
  }
  async function importLeads(body, caller) {
    if (body.consentConfirmed !== true) throw new Error("consent_required");
    const parsed = C.parseImport(String(body.filename || ""), body.base64);
    let added = 0, blocked = 0, previouslyContacted=0, duplicates = parsed.duplicates;
    for (let offset = 0; offset < parsed.leads.length; offset += 100) {
      const chunk = parsed.leads.slice(offset, offset + 100);
      const result = await db.runTransaction(async tx => {
        const campaign = await tx.get(ref);
        if (campaign.data()?.state === "running") throw new Error("pause_before_import");
        const refs = chunk.map(l => recipients.doc(C.hash(l.phone)));
        const saved = await Promise.all(refs.map(r => tx.get(r)));
        const suppressed = await Promise.all(chunk.map(l => tx.get(db.collection(SUPPRESSION).doc(C.hash(l.phone)))));
        const contacts=await Promise.all(refs.map(r=>tx.get(db.collection(CONTACTS).doc(r.id))));
        const originals=campaignId===C.CAMPAIGN?saved:await Promise.all(refs.map(r=>tx.get(db.collection(COLLECTION).doc(C.CAMPAIGN).collection("leads").doc(r.id))));
        let count = 0, excluded = 0, repeated = 0, contacted=0;
        chunk.forEach((lead, i) => {
          // Academy-wide blocklist survives new uploads and campaign IDs.
          // Never create another invitation token or reset an existing lead.
          if (suppressed[i].exists || saved[i].data()?.state === "opted_out") { excluded++; return; }
          if (saved[i].exists) { repeated++; return; }
          if(contacts[i].exists||attempted(originals[i].data())){contacted++;return;}
          const token = crypto.randomBytes(32).toString("hex"), at = now();
          tx.create(refs[i], { ...lead, token, state:"pending", followUp:"not_contacted",
            importedAtMs:at, consentConfirmedBy:caller.uid, consentConfirmedAtMs:at,
            consentSource:"Owner attested original Meta form permitted WhatsApp follow-up" });
          tx.create(db.collection(TOKENS).doc(C.hash(token)), { campaignId,leadId:refs[i].id, expiresAtMs:at + 90*86400000 });
          count++;
        });
        const total = Number(campaign.data()?.importedCount || 0) + count;
        if (total > 1000) throw new Error("campaign_capacity");
        tx.set(ref, { importedCount:total, state:campaign.data()?.state || "draft", revision:Number(campaign.data()?.revision||0)+1,updatedAtMs:now() }, { merge:true });
        return {count,excluded,repeated,contacted};
      });
      added += result.count; blocked += result.excluded; duplicates += result.repeated;previouslyContacted+=result.contacted;
    }
    const importReport = { added, blocked, previouslyContacted,duplicates, invalid:parsed.invalid };
    await ref.set({ importReport }, { merge:true });
    return importReport;
  }
  async function list() {
    const [campaign, snapshot, opted] = await Promise.all([ref.get(), recipients.limit(1000).get(), db.collection(SUPPRESSION).limit(5000).get()]);
    // Enrich older failures once from already-saved inbox receipts. No Meta
    // calls, no resend, no changes to delivery status or form answers.
    const oldFailures = snapshot.docs.filter(d => {
      const l=d.data(); return l.deliveryStatus==="failed" && !l.errorCode && !l.failureDetailsChecked && l.metaMessageId;
    });
    const enriched = new Map();
    for (let i=0;i<oldFailures.length;i+=10) {
      await Promise.all(oldFailures.slice(i,i+10).map(async d => {
        const l=d.data();
        const receipt=await db.collection("whatsappInboxConversations").doc(l.phone).collection("messages").doc(C.hash(l.metaMessageId)).get();
        const errorCode=String(receipt.data()?.errorCode || "").slice(0,80);
        enriched.set(d.id,{...l,errorCode});
        await d.ref.update({errorCode,failureDetailsChecked:true});
      }));
    }
    const suppressed = new Set(opted.docs.map(d => d.id));
    const c = campaign.data() || {};
    const leads = projectLeads(snapshot.docs.map(d=>({id:d.id,data:()=>enriched.get(d.id)||d.data()})),c,suppressed,now());
    const counts = totals(leads);
    return { campaign:{id:campaignId,name:c.name||"HOD DJ Academy — original campaign",
      selectedTemplateId:c.selectedTemplateId||(campaignId===C.CAMPAIGN?"legacy":""),
      selectedTemplate:c.selectedTemplate||(campaignId===C.CAMPAIGN?P.legacy():null),
      state:c.state || "draft", templateStatus:c.templateStatus || "NOT_CHECKED",
      lastError:c.lastError || "", importReport:c.importReport || null }, leads, counts };
  }
  async function chat(leadId) {
    if(!/^[a-f0-9]{64}$/.test(String(leadId || "")))throw new Error("invalid_input");
    const lead=await recipients.doc(leadId).get();
    if(!lead.exists)throw new Error("not_found");
    const phone=lead.data().phone;
    const [conversation,opt] = await Promise.all([
      db.collection("whatsappInboxConversations").doc(phone).get(),
      db.collection(SUPPRESSION).doc(C.hash(phone)).get()]);
    const lastInboundAtMs=Number(conversation.data()?.lastInboundMetaTimestampMs || 0),age=now()-lastInboundAtMs;
    return {phone,lastInboundAtMs,replyWindowOpen:lastInboundAtMs>0 && age>=0 && age<86400000,optedOut:opt.exists};
  }
  async function start(caller,previewId) {
    if(!/^[a-f0-9]{32}$/.test(String(previewId||"")))throw Error("launch_confirmation_required");
    const audience=await campaigns.audience(campaignId);
    if(!audience.eligible)throw Error("no_pending_recipients");
    const remaining=await recipients.where("state","==","pending").limit(1).get();
    if(remaining.empty)throw new Error("no_pending_recipients");
    // A newly approved branded template is not sufficient: the form route
    // must be deployed too. Never send a new batch to a missing/SPA fallback.
    try {
      const page=await fetchImpl(C.FORM_URL,{signal:AbortSignal.timeout(15000)});
      if(!page.ok || new URL(page.url).hostname!=="hodclub.in"
          || !(await page.text()).includes('name="hod-academy-version" content="2"')) throw new Error("form_not_ready");
    } catch { throw new Error("form_not_ready"); }
    const status = await templateStatus();
    if (status.templateStatus !== "APPROVED" || !status.templateMatches) throw new Error("template_not_approved");
    await db.runTransaction(async tx => {
      const c = await tx.get(ref);
      const previewRef=db.collection("privateAcademyPreviews").doc(previewId),preview=await tx.get(previewRef),p=preview.data();
      if(!p||p.usedAtMs||p.createdBy!==caller.uid||p.campaignId!==campaignId||p.expiresAtMs<now()||
        p.fingerprint!==audience.fingerprint||p.templateId!==status.template.id||p.templateName!==status.template.name||
        Number(c.data()?.revision||0)!==Number(audience.data.revision||0))throw Error("launch_preview_expired");
      if (Number(c.data()?.leaseUntilMs || 0) > now()) throw new Error("already_running");
      if (!c.data()?.importedCount) throw new Error("import_first");
      tx.set(ref, { state:"running", tick:crypto.randomUUID(), launchApprovedBy:caller.uid,
        launchApprovedAtMs:now(),launchTemplate:status.template,lastError:"", leaseUntilMs:0 }, { merge:true });
      tx.update(previewRef,{usedAtMs:now()});
    });
    return {};
  }
  async function submit(body, clientIp) {
    if (!/^[a-f0-9]{64}$/.test(String(body.token || ""))) throw new Error("invalid_invitation");
    const values = C.validateSubmission(body);
    if (clientIp) {
      // Stable hashed-IP bucket, no raw IP/phone in rate-limit records. The
      // window resets in-place; never creates a document for each submission.
      await db.runTransaction(async tx => {
        const rate = db.collection("privateAcademyRateLimits").doc(C.hash(clientIp));
        const saved = await tx.get(rate), current = saved.data() || {};
        const fresh = Number(current.until || 0) <= now();
        if (!fresh && current.count >= 100) throw new Error("rate_limited");
        tx.set(rate,{count:fresh ? 1 : Number(current.count || 0)+1,until:fresh ? now()+600000 : current.until});
      });
    }
    return db.runTransaction(async tx => {
      const token = await tx.get(db.collection(TOKENS).doc(C.hash(body.token)));
      if (!token.exists || token.data().expiresAtMs < now()) throw new Error("invalid_invitation");
      if(token.data().test){
        if(token.data().phone!==values.phone)throw Error("phone_mismatch");
        const testRef=db.collection("privateAcademyTests").doc(token.data().testId),test=await tx.get(testRef);
        if(!test.exists)throw Error("invalid_invitation");
        if(!test.data().testResponse)tx.update(testRef,{testResponse:values,testSubmittedAtMs:now()});
        return {category:test.data().testResponse?.category||values.category};
      }
      const targetCampaign=token.data().campaignId||C.CAMPAIGN;
      if(!validId(targetCampaign))throw Error("invalid_invitation");
      const leadRef = db.collection(COLLECTION).doc(targetCampaign).collection("leads").doc(token.data().leadId);
      const lead = await tx.get(leadRef);
      if (!lead.exists || lead.data().phone !== values.phone) throw new Error("phone_mismatch");
      if (lead.data().submittedAtMs) return { category:lead.data().category };
      tx.update(leadRef, { ...values, submittedAtMs:now(), admissionsConsentAtMs:now() });
      return { category:values.category };
    });
  }
  async function followUp(body, caller) {
    if (!/^[a-f0-9]{64}$/.test(String(body.leadId || "")) ||
        !["not_contacted","contacted","advance_paid","enrolled"].includes(body.followUp)) throw new Error("invalid_input");
    await recipients.doc(body.leadId).update({ followUp:body.followUp, followUpBy:caller.uid, followUpAtMs:now() });
    return {};
  }
  async function exportLeads(scope) {
    let { leads } = await list();
    scope=typeof scope==="boolean" ? (scope ? "qualified" : "all") : scope;
    leads=exportSelection(leads,scope);
    return { filename:`hod-dj-academy-${scope}-leads.xlsx`,
      mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", base64:workbook(leads).toString("base64") };
  }
  async function sendOne(leadRef, lease,template) {
    const initial = await leadRef.get();
    if (!initial.exists) return;
    const lead = initial.data(), summaryRef = db.collection("whatsappInboxConversations").doc(lead.phone);
    const suppression = db.collection(SUPPRESSION).doc(C.hash(lead.phone));
    const contactRef=db.collection(CONTACTS).doc(leadRef.id);
    const reserved = await db.runTransaction(async tx => {
      const [c,l,opt,conversation] = await Promise.all([tx.get(ref),tx.get(leadRef),tx.get(suppression),tx.get(summaryRef)]);
      const [contact,original]=await Promise.all([tx.get(contactRef),tx.get(db.collection(COLLECTION).doc(C.CAMPAIGN).collection("leads").doc(leadRef.id))]);
      if (c.data()?.state !== "running" || c.data()?.lease !== lease || c.data()?.leaseUntilMs < now() || l.data()?.state !== "pending") return false;
      if(c.data()?.launchTemplate?.name!==template.name)throw Error("launch_preview_expired");
      if (opt.exists || (conversation.data()?.lastMessageDirection === "inbound" && C.isStop(conversation.data()?.lastMessageText))) {
        tx.update(leadRef,{state:"opted_out"}); return false;
      }
      if(contact.exists||(campaignId!==C.CAMPAIGN&&attempted(original.data()))){tx.update(leadRef,{state:"already_contacted"});return false;}
      tx.create(contactRef,{campaignId,state:"dispatching",atMs:now()});
      tx.update(leadRef,{state:"dispatching",dispatchAtMs:now(),templateName:template.name,templateId:template.id});
      // Academy replies belong to admissions, not the venue booking bot. Fence
      // existing workers exactly like Boss takeover without releasing later.
      tx.set(summaryRef,{botPaused:true,fenceGeneration:Number(conversation.data()?.fenceGeneration || 0)+1,
        activeWorkspace:"academy",activeWorkspaceAtMs:now(),
        conversationId:lead.phone,phone:lead.phone,academyCampaignId:campaignId}, {merge:true});
      return true;
    });
    if (!reserved) return;
    let data;
    try {
      data = await meta(`${env.WHATSAPP_AUTOMATION_PHONE_ID}/messages`, {
        messaging_product:"whatsapp", to:lead.phone, type:"template",
        template:P.sendTemplate(template,P.variables(template.body).length?[lead.name.replace(/\s+/g," ").slice(0,60)||"there"]:[],lead.token),
      });
      if (!data.messages?.[0]?.id) throw Object.assign(new Error("meta_outcome_unknown"),{unknown:true});
    } catch (e) {
      await leadRef.update({ state:e.unknown ? "unknown" : "failed", errorCode:String(e.code || e.message), finishedAtMs:now() });
      // Account/template/rate-limit errors should stop the campaign, not burn
      // the entire list. Provider rejections are not automatically resent.
      if (e.unknown || [4,10,190,200,80007,130429,131047,131048,132001,132015,132016].includes(e.code)) {
        await ref.set({state:"paused",lastError:e.unknown ? "A send has an unknown outcome. Paused; no automatic resend." : `Meta rejected a send (${e.code}). Campaign paused.`},{merge:true});
      }
      return;
    }
    const metaId = data.messages[0].id, messageId = C.hash(metaId);
    const messageRef = summaryRef.collection("messages").doc(messageId);
    const orphanRef = summaryRef.collection("statusOrphans").doc(messageId);
    await db.runTransaction(async tx => {
      const orphan = await tx.get(orphanRef);
      const conversation=await tx.get(summaryRef);
      const status = rank(orphan.data()?.status) > rank("sent") ? orphan.data().status : "sent";
      const at = now();
      tx.set(messageRef, {workspace:"academy",direction:"outbound",senderType:"staff",type:"text",
        text:template.body.replace(/\{\{1\}\}/g,lead.name) + "\n"+template.button.text+": " + C.FORM_URL + "?t=" + lead.token,
        metaMessageId:metaId,status,createdAtMs:at,createdAt:admin.firestore.FieldValue.serverTimestamp(),
        academyCampaignId:campaignId,academyLeadId:leadRef.id,academyTemplateName:template.name});
      tx.set(summaryRef.collection("statusMap").doc(messageId),{messageId,createdAtMs:at,expiresAtMs:at+90*86400000});
      if (orphan.exists) tx.delete(orphanRef);
      tx.set(summaryRef,{lastMessageText:"HOD DJ Academy waitlist invitation",lastMessageDirection:"outbound",
        workspaceActivity:W.activity(conversation.data()||{},{text:"HOD DJ Academy waitlist invitation",direction:"outbound",createdAtMs:at,id:messageId},"academy"),
        lastActivityAtMs:at,lastActivityAt:admin.firestore.FieldValue.serverTimestamp()},{merge:true});
      tx.update(leadRef,{state:"sent",sentAtMs:at,metaMessageId:metaId,deliveryStatus:status});
      tx.set(contactRef,{state:"sent",metaMessageId:metaId},{merge:true});
    });
  }
  async function runTick(tick) {
    const lease = crypto.randomUUID();
    const acquired = await db.runTransaction(async tx => {
      const c = await tx.get(ref), data = c.data();
      if (!data || data.state !== "running" || data.tick !== tick || Number(data.leaseUntilMs || 0) > now()) return false;
      tx.update(ref,{lease,leaseUntilMs:now()+240000}); return true;
    });
    if (!acquired) return;
    try {
      const status = await templateStatus();
      if (status.templateStatus !== "APPROVED" || !status.templateMatches) throw new Error("template_not_approved");
      const batch = await recipients.where("state","==","pending").limit(5).get();
      for (const doc of batch.docs) {
        await sendOne(doc.ref,lease,status.template);
        await new Promise(resolve => setTimeout(resolve,1000));
      }
      const pending = await recipients.where("state","==","pending").limit(1).get();
      await db.runTransaction(async tx => {
        const current = await tx.get(ref);
        if (current.data()?.lease !== lease) return;
        tx.update(ref,{leaseUntilMs:0,state:current.data().state === "running" ? (pending.empty ? "completed" : "running") : current.data().state,
          tick:crypto.randomUUID(),lastBatchAtMs:now()});
      });
    } catch (error) {
      // A crash after Meta accepted a message leaves dispatching/unknown. It is
      // never eligible for another automatic send, even when the worker retries.
      await ref.set({state:"paused",leaseUntilMs:0,lastError:"Campaign paused: " + String(error.message || "processing_error").slice(0,100)},{merge:true});
    }
  }
  async function messageChanged(after, before) {
    if (!after) return;
    if (!validId(after.academyCampaignId) || !/^[a-f0-9]{64}$/.test(after.academyLeadId || "")) return;
    if (!rank(after.status) || (after.status === before?.status && after.errorCode === before?.errorCode)) return;
    const lref = db.collection(COLLECTION).doc(after.academyCampaignId).collection("leads").doc(after.academyLeadId);
    await db.runTransaction(async tx => {
      const lead = await tx.get(lref);
      if (lead.exists && rank(after.status) >= rank(lead.data().deliveryStatus)) tx.update(lref,{
        deliveryStatus:after.status,...(after.errorCode ? {errorCode:String(after.errorCode).slice(0,80),failureDetailsChecked:true} : {})});
    });
  }
  return { boss, importLeads, list, templateStatus, start, submit, followUp, exportLeads, runTick, messageChanged, chat,
    templates,
    inbox,workspace:async()=>({templates:[await templates.get("legacy"),...await templates.list()],campaigns:await campaigns.campaigns(),sender:C.SENDER,defaultDraft:P.defaultDraft}),
    createCampaign:(body,caller)=>campaigns.create(body.name,caller),
    selectTemplate:(body,caller)=>campaigns.select(campaignId,body.templateId,caller),
    launchPreview:caller=>campaigns.preview(campaignId,caller),
    pause:async () => { await ref.set({state:"paused"},{merge:true}); return {}; } };
}
module.exports = { createService, COLLECTION, SUPPRESSION, TOKENS, rank };
