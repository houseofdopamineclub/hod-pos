"use strict";
const crypto=require("node:crypto"),C=require("./core"),P=require("./template-policy");
const TEMPLATES="privateAcademyTemplates";
function createTemplates({db,meta,now,env}){
 const templates=db.collection(TEMPLATES);
 function ref(id){if(!/^[a-f0-9]{32}$/.test(String(id)))throw Error("invalid_input");return templates.doc(id);}
 async function get(id){
  if(id==="legacy"){const cached=(await templates.doc("legacy").get()).data();return {...P.legacy(),...(cached?.name===C.TEMPLATE?cached:{})};}
  const d=await ref(id).get();if(!d.exists)throw Error("not_found");return {...d.data(),id:d.id};
 }
 async function sender(){
  const phones=await meta(`${C.WABA}/phone_numbers?fields=id,display_phone_number,platform_type`);
  if(!(phones.data||[]).some(p=>p.id===env.WHATSAPP_AUTOMATION_PHONE_ID&&C.phone(p.display_phone_number)===C.SENDER&&p.platform_type==="CLOUD_API"))throw Error("wrong_sender");
 }
 async function save(body,caller){
  const draft=P.validate(body.draft);
  if(body.versionOf)await get(body.versionOf);
  const id=crypto.randomBytes(16).toString("hex");
  const template={...draft,id,name:"hod_pos_"+id,status:"DRAFT",actualCategory:"",reason:"",createdAtMs:now(),createdBy:caller.uid,versionOf:body.versionOf||""};
  await ref(id).create(template);return {template};
 }
 async function status(id){
  const t=await get(id);
  if(t.status==="DRAFT")return {template:t};
  await sender();
  const response=await meta(`${C.WABA}/message_templates?name=${encodeURIComponent(t.name)}&fields=id,name,status,language,category,components,rejected_reason&limit=100`);
  const r=(response.data||[]).find(x=>x.name===t.name&&x.language===t.language);
  const update=r?{status:r.status,actualCategory:r.category||"",metaId:r.id,reason:String(r.rejected_reason||"").slice(0,500),matches:P.matches(t,r),checkedAtMs:now()}:
   {status:["SUBMITTING","SUBMISSION_UNKNOWN","PENDING"].includes(t.status)?"SUBMISSION_UNKNOWN":t.status==="REJECTED"?"REJECTED":"NOT_FOUND",
    reason:t.status==="REJECTED"&&t.reason?t.reason:"Meta has not returned this template. Do not submit a duplicate while the outcome is uncertain.",matches:false,checkedAtMs:now()};
  if(id!=="legacy")await ref(id).set(update,{merge:true});
  else await templates.doc("legacy").set({...P.legacy(),...update});
  return {template:{...t,...update}};
 }
 async function submit(body,caller){
  const id=body.templateId;if(id==="legacy")throw Error("template_immutable");
  await sender();
  let t;
  await db.runTransaction(async tx=>{
   const d=await tx.get(ref(id));if(!d.exists)throw Error("not_found");
   if(d.data().status!=="DRAFT")throw Error("template_immutable");
   t={...d.data(),id};P.validate(t);
   tx.update(ref(id),{status:"SUBMITTING",submittedBy:caller.uid,submittedAtMs:now()});
  });
  try{
   const r=await meta(`${C.WABA}/message_templates`,P.payload(t));
   await ref(id).update({status:r.status||"PENDING",metaId:r.id||"",actualCategory:r.category||"",reason:""});
  }catch(e){
   await ref(id).update({status:e.unknown?"SUBMISSION_UNKNOWN":"REJECTED",reason:e.unknown?"Submission outcome unknown. Refresh Meta status; do not resubmit.":`Meta rejected submission (${e.code||e.message}). ${e.providerDetail||"Create a corrected version."}`});
  }
  return {template:await get(id)};
 }
 async function approved(id){const {template}=await status(id);if(template.status!=="APPROVED"||!template.matches)throw Error("template_not_approved");return template;}
 async function list(){const q=await templates.limit(201).get();if(q.docs.length>=201)throw Error("template_capacity");return q.docs.filter(d=>d.id!=="legacy").map(d=>({...d.data(),id:d.id})).sort((a,b)=>b.createdAtMs-a.createdAtMs);}
 async function test(body,caller){
  const phone=C.phone(body.phone);
  if(!phone||body.confirmOwnNumber!==true||!/^[a-f0-9-]{32,36}$/i.test(body.requestId||""))throw Error("test_confirmation_required");
  const id=C.hash(caller.uid+":"+body.requestId),testRef=db.collection("privateAcademyTests").doc(id);
  const existing=await testRef.get();
  if(existing.exists)return {state:existing.data().state==="dispatching"?"unknown":existing.data().state,errorCode:existing.data().errorCode||"",messageId:existing.data().messageId||""};
  const t=await approved(body.templateId),rate=db.collection("privateAcademyTestLimits").doc(C.hash(caller.uid)),token=crypto.randomBytes(32).toString("hex");
  await db.runTransaction(async tx=>{
   const [again,suppressed,limit]=await Promise.all([tx.get(testRef),tx.get(db.collection("privateAcademySuppression").doc(C.hash(phone))),tx.get(rate)]);
   if(again.exists)throw Error("test_already_reserved");
   if(suppressed.exists)throw Error("recipient_opted_out");
   const r=limit.data()||{},fresh=Number(r.until||0)<=now();
   if(!fresh&&r.count>=5)throw Error("rate_limited");
   tx.set(rate,{count:fresh?1:r.count+1,until:fresh?now()+86400000:r.until});
   tx.create(testRef,{state:"dispatching",templateId:t.id,phone,createdAtMs:now(),createdBy:caller.uid});
   if(t.button.type==="ACADEMY")tx.create(db.collection("privateAcademyTokens").doc(C.hash(token)),{test:true,testId:id,phone,expiresAtMs:now()+86400000});
  });
  const values=t.category==="AUTHENTICATION"?[String(crypto.randomInt(100000,1000000))]:t.examples;
  try{
   const r=await meta(`${env.WHATSAPP_AUTOMATION_PHONE_ID}/messages`,{messaging_product:"whatsapp",to:phone,type:"template",template:P.sendTemplate(t,values,token)});
   if(!r.messages?.[0]?.id)throw Object.assign(Error("meta_outcome_unknown"),{unknown:true});
   const result={state:"sent",messageId:r.messages[0].id};await testRef.update(result);return result;
  }catch(e){const result={state:e.unknown?"unknown":"failed",errorCode:String(e.code||e.message)};await testRef.update(result);return result;}
 }
 return {get,save,submit,status,approved,list,test,sender};
}
module.exports={createTemplates,TEMPLATES};
