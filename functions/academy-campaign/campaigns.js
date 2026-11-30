"use strict";
const crypto=require("node:crypto"),C=require("./core"),P=require("./template-policy");
const COLLECTION="privateAcademyCampaigns",CONTACTS="privateAcademyContacts";
function validId(id){return id===C.CAMPAIGN||/^ac_[a-f0-9]{24}$/.test(String(id));}
function attempted(l){return l&&l.state!=="pending"&&l.state!=="opted_out";}
function createCampaigns({db,now,templates}){
 async function campaigns(){
  const rows=await db.collection(COLLECTION).limit(101).get();
  if(rows.docs.length>100)throw Error("campaign_capacity");
  const list=rows.docs.map(d=>({id:d.id,name:d.data().name||(d.id===C.CAMPAIGN?"HOD DJ Academy — original campaign":d.id),state:d.data().state||"draft",selectedTemplateId:d.data().selectedTemplateId||(d.id===C.CAMPAIGN?"legacy":""),createdAtMs:d.data().createdAtMs||0}));
  if(!list.some(c=>c.id===C.CAMPAIGN))list.unshift({id:C.CAMPAIGN,name:"HOD DJ Academy — original campaign",state:"draft",selectedTemplateId:"legacy",createdAtMs:0});
  return list.sort((a,b)=>b.createdAtMs-a.createdAtMs);
 }
 async function create(name,caller){
  name=String(name||"").trim();if(name.length<2||name.length>100)throw Error("invalid_input");
  const existing=await campaigns();if(existing.length>=100)throw Error("campaign_capacity");
  const id="ac_"+crypto.randomBytes(12).toString("hex");
  await db.collection(COLLECTION).doc(id).create({name,state:"draft",createdAtMs:now(),createdBy:caller.uid,revision:0,importedCount:0});
  return {campaignId:id};
 }
 async function select(id,templateId,caller){
  const t=await templates.approved(templateId);if(!P.academyEligible(t))throw Error("academy_marketing_required");
  const ref=db.collection(COLLECTION).doc(id);
  await db.runTransaction(async tx=>{const c=await tx.get(ref);if(c.data()?.state==="running"||c.data()?.leaseUntilMs>now())throw Error("pause_before_import");
   tx.set(ref,{selectedTemplateId:t.id,selectedTemplate:t,revision:Number(c.data()?.revision||0)+1,selectedBy:caller.uid,selectedAtMs:now()},{merge:true});});
  return {};
 }
 async function audience(id){
  const [c,leads,opt,contacts,old]=await Promise.all([
   db.collection(COLLECTION).doc(id).get(),
   db.collection(COLLECTION).doc(id).collection("leads").limit(1001).get(),
   db.collection("privateAcademySuppression").limit(10001).get(),
   db.collection(CONTACTS).limit(10001).get(),
   db.collection(COLLECTION).doc(C.CAMPAIGN).collection("leads").limit(1001).get()]);
  if(leads.docs.length>1000||old.docs.length>1000||opt.docs.length>10000||contacts.docs.length>10000)throw Error("campaign_capacity");
  const suppressed=new Set(opt.docs.map(d=>d.id)),contacted=new Set(contacts.docs.map(d=>d.id));
  if(id!==C.CAMPAIGN)for(const d of old.docs)if(attempted(d.data()))contacted.add(d.id);
  let blocked=0,alreadyContacted=0,failed=0,unknown=0;const eligibleIds=[];
  for(const d of leads.docs){
   const l=d.data();if(l.state==="failed"||l.deliveryStatus==="failed")failed++;
   if(l.state==="unknown"||l.state==="dispatching")unknown++;
   if(suppressed.has(d.id)||l.state==="opted_out"){blocked++;continue;}
   if(l.state!=="pending"||contacted.has(d.id)){alreadyContacted++;continue;}eligibleIds.push(d.id);
  }
  const data=c.data()||{},selectedTemplateId=data.selectedTemplateId||(id===C.CAMPAIGN?"legacy":"");
  const fingerprint=C.hash(JSON.stringify({id,revision:data.revision||0,selectedTemplateId,eligibleIds:eligibleIds.sort(),blocked,alreadyContacted}));
  return {data,selectedTemplateId,fingerprint,eligible:eligibleIds.length,blocked,alreadyContacted,failed,unknown};
 }
 async function preview(id,caller){
  const a=await audience(id);if(!a.selectedTemplateId)throw Error("template_not_selected");
  const t=await templates.approved(a.selectedTemplateId);if(!P.academyEligible(t))throw Error("academy_marketing_required");
  const previewId=crypto.randomBytes(16).toString("hex"),expiresAtMs=now()+300000;
  await db.collection("privateAcademyPreviews").doc(previewId).create({campaignId:id,createdBy:caller.uid,expiresAtMs,fingerprint:a.fingerprint,templateId:t.id,templateName:t.name});
  return {previewId,expiresAtMs,campaignName:a.data.name||"HOD DJ Academy — original campaign",templateName:t.name,templateBody:t.body,buttonText:t.button.text,sender:C.SENDER,
   eligible:a.eligible,blocked:a.blocked,alreadyContacted:a.alreadyContacted,failed:a.failed,unknown:a.unknown};
 }
 return {campaigns,create,select,audience,preview};
}
module.exports={createCampaigns,validId,attempted,CONTACTS};
