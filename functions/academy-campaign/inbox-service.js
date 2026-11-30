"use strict";
const C=require("./core"),P=require("./template-policy"),W=require("./inbox-routing"),{validId}=require("./campaigns");
function createInbox({db,meta,templates,now,env}){
 async function details(raw){
  const phone=C.phone(raw);if(!phone)throw Error("invalid_input");
  const hash=C.hash(phone),summary=(await db.collection("whatsappInboxConversations").doc(phone).get()).data()||{};
  const contact=(await db.collection("privateAcademyContacts").doc(hash).get()).data()||{};
  for(const campaignId of new Set([summary.academyCampaignId,contact.campaignId,C.CAMPAIGN].filter(validId))){
   const ref=db.collection("privateAcademyCampaigns").doc(campaignId),lead=(await ref.collection("leads").doc(hash).get()).data();
   if(lead){const campaign=(await ref.get()).data()||{};return {phone,lead,campaignId,campaignName:campaign.name||"HOD DJ Academy"};}
  }
  return {phone,lead:null};
 }
 async function lead(body){
  const d=await details(body.phone);if(!d.lead)return {lead:null};
  const safe={};for(const key of ["name","email","phone","joining","advance","category","followUp","submittedAtMs"])if(d.lead[key]!=null)safe[key]=d.lead[key];
  return {lead:{...safe,campaignId:d.campaignId,campaignName:d.campaignName}};
 }
 async function available(body){
  const d=await details(body.phone);
  const blocked=(await db.collection("privateAcademySuppression").doc(C.hash(d.phone)).get()).exists;
  let legacy=await templates.get("legacy");
  if(!blocked&&d.lead&&legacy.status==="NOT_CHECKED")legacy=(await templates.status("legacy")).template;
  const all=[legacy,...await templates.list()];
  return {blocked,templates:blocked||!d.lead?[]:all.filter(t=>t.status==="APPROVED"&&t.matches===true&&t.category!=="AUTHENTICATION"&&t.category===t.actualCategory)};
 }
 function result(d){return {state:d.state==="dispatching"?"unknown":d.state,messageId:d.messageId||"",errorCode:d.errorCode||""};}
 async function send(body,caller){
  const phone=C.phone(body.phone),values=body.values;
  if(!phone||body.confirmSend!==true||!/^[a-f0-9-]{32,36}$/i.test(body.requestId||"")||!Array.isArray(values)||values.length>5||values.some(v=>typeof v!=="string"||!v.trim()||v.length>1000||/[\u0000-\u0008]/.test(v)))throw Error("invalid_input");
  const id=C.hash(phone+":academy-followup:"+body.requestId),out=db.collection("privateAcademyFollowups").doc(id);
  const digest=C.hash(JSON.stringify([phone,body.templateId,values]));
  const previous=await out.get();
  if(previous.exists){if(previous.data().digest!==digest)throw Error("invalid_input");return result(previous.data());}
  const d=await details(phone);if(!d.lead)throw Error("not_found");
  const t=await templates.approved(body.templateId);
  if(t.category==="AUTHENTICATION"||t.category!==t.actualCategory||P.variables(t.body).length!==values.length)throw Error("template_invalid");
  if(t.button.type==="ACADEMY"){
   const token=d.lead.token&&(await db.collection("privateAcademyTokens").doc(C.hash(d.lead.token)).get()).data();
   if(!token||token.expiresAtMs<=now())throw Error("invitation_expired");
  }
  const ref=db.collection("whatsappInboxConversations").doc(phone),message=ref.collection("messages").doc(id);
  const limit=db.collection("privateAcademyFollowupLimits").doc(C.hash(phone));
  const text=t.body.replace(/\{\{(\d+)\}\}/g,(_,n)=>values[Number(n)-1]);
  let duplicate=null;
  await db.runTransaction(async tx=>{
   const [saved,blocked,r,s]=await Promise.all([tx.get(out),tx.get(db.collection("privateAcademySuppression").doc(C.hash(phone))),tx.get(limit),tx.get(ref)]);
   if(saved.exists){if(saved.data().digest!==digest)throw Error("invalid_input");duplicate=result(saved.data());return;}
   if(blocked.exists||d.lead.state==="opted_out")throw Error("academy_opted_out");
   if(Number(r.data()?.until||0)>now())throw Error("followup_rate_limited");
   tx.create(out,{state:"dispatching",digest,phone,templateId:t.id,createdBy:caller.uid,createdAtMs:now()});
   tx.set(limit,{until:now()+86400000});
   const m={workspace:"academy",direction:"outbound",senderType:"staff",staffId:caller.uid,type:"template",text,
    templateName:t.name,academyFollowup:true,status:"dispatching",createdAtMs:now()};
   tx.create(message,m);
   tx.set(ref,{phone,conversationId:phone,academyCampaignId:d.campaignId,botPaused:true,fenceGeneration:Number(s.data()?.fenceGeneration||0)+1,
    takeoverBy:caller.uid,activeWorkspace:"academy",activeWorkspaceAtMs:now(),
    lastActivityAtMs:now(),lastMessageDirection:"outbound",lastMessageText:text.slice(0,240),
    workspaceActivity:W.activity(s.data()||{},{...m,id},"academy")},{merge:true});
   tx.delete(db.collection("botConversationLocks").doc(phone));
  });
  if(duplicate)return duplicate;
  try{
   const response=await meta(`${env.WHATSAPP_AUTOMATION_PHONE_ID}/messages`,{messaging_product:"whatsapp",to:phone,type:"template",template:P.sendTemplate(t,values,d.lead.token)});
   const metaId=response.messages?.[0]?.id;if(!metaId)throw Object.assign(Error("meta_outcome_unknown"),{unknown:true});
   await db.runTransaction(async tx=>{
    const orphanRef=ref.collection("statusOrphans").doc(C.hash(metaId)),orphan=await tx.get(orphanRef);
    tx.update(out,{state:"sent",messageId:metaId});
    tx.update(message,{status:orphan.data()?.status||"sent",metaMessageId:metaId,...(orphan.data()?.errorCode?{errorCode:orphan.data().errorCode}:{})});
    tx.set(ref.collection("statusMap").doc(C.hash(metaId)),{messageId:id,createdAtMs:now(),expiresAtMs:now()+90*86400000});
    if(orphan.exists)tx.delete(orphanRef);
   });
   return {state:"sent",messageId:metaId};
  }catch(e){
   const state=e.unknown?"unknown":"failed",errorCode=String(e.code||e.message);
   // If acceptance happened but journaling failed, uncertainty must never retry.
   const finalState=e.code||e.unknown?state:"unknown";
   await out.update({state:finalState,errorCode});await message.update({status:finalState,errorCode});
   return {state:finalState,errorCode};
  }
 }
 return {lead,available,send};
}
module.exports={createInbox};
