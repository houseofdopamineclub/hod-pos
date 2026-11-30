'use strict';
const crypto=require('node:crypto');
const c=require('./core'), provider=require('./provider');
const {recipients}=require('./recipients');
const CONFIG='private_guest_reviews/settings', JOBS='guest_review_requests', PEOPLE='guest_review_people';
async function settings(db) {
  const value=(await db.doc(CONFIG).get()).data() || {};
  if(!value.owners) {
    const existing=(await db.doc('private_config/owner_daily_whatsapp').get()).data() || {};
    value.owners=(existing.recipients || []).slice(0,5).map(r=>({phone:r.phone,consent:false}));
  }
  return {enabled:false,consentConfirmed:false,wabaId:'',...value,guestTemplate:c.GUEST_TEMPLATE,ownerTemplate:c.OWNER_TEMPLATE};
}
async function readiness(db,s,create=false) {
  // Firestore merge writes preserve omitted nested fields. Explicitly clear an
  // earlier error on successful verification or the UI remains disabled.
  let r={guest:{status:'UNKNOWN',category:'UNKNOWN'},owner:{status:'UNKNOWN',category:'UNKNOWN'},google:false,error:''};
  try {Object.assign(r,await provider.verify(s,create));}catch(e){r.error=e.message;}
  try {
    const {readCounts}=require('./google');
    await readCounts(db,c.addDays(c.istDate(Date.now()),-2),Date.now());
    r.google=true;
  }catch {r.error=(r.error?r.error+'; ':'')+'Google reviews unavailable: verify the existing Google Business connection';}
  return r;
}
function validate(s) {
  if(typeof s?.enabled!=='boolean')throw new Error('Invalid settings');
  const owners=(s.owners || []).map(r=>({phone:c.phone(r.phone),consent:r.consent===true}));
  if(owners.length>5 || owners.some(r=>!r.phone) || new Set(owners.map(r=>r.phone)).size!==owners.length)throw new Error('Enter distinct valid owner numbers');
  if(s.enabled && (owners.length!==5 || owners.some(r=>!r.consent) || s.consentConfirmed!==true))
    throw new Error('Five consented owners and confirmed visit-follow-up permission are required');
  if(s.wabaId && !/^\d{5,30}$/.test(s.wabaId))throw new Error('Invalid Business Account ID');
  return {enabled:s.enabled,owners,consentConfirmed:s.consentConfirmed===true,wabaId:s.wabaId || ''};
}
async function suppress(db,phone,kind) {
  phone=c.phone(phone);
  if(!phone || !['reviewed','optOut'].includes(kind))throw new Error('Invalid suppression');
  await db.doc(PEOPLE+'/'+c.hash(phone)).set({phone,[kind]:true,updatedAt:Date.now()},{merge:true});
}
async function seed(db,night,now) {
  c.date(night);
  const candidates=await recipients(db,night);
  for(const row of candidates) {
    const id=night+'_'+c.hash(row.phone), ref=db.doc(JOBS+'/'+id);
    await db.runTransaction(async tx=>{
      const existing=(await tx.get(ref)).data();
      if(existing && !['deferred','skipped'].includes(existing.status))return;
      const person=(await tx.get(db.doc(PEOPLE+'/'+c.hash(row.phone)))).data() || {};
      const reason=c.eligibility(row,person,now);
      const token=crypto.randomBytes(24).toString('base64url');
      tx.set(ref,{...row,id,token,createdAt:existing?.createdAt || now,status:reason?(row.running?'deferred':'skipped'):'queued',reason});
      tx.set(db.doc('guest_review_links/'+c.hash(token)),{requestId:id,expiresAt:now+90*c.DAY});
    });
  }
}
async function sendOne(db,ref,s,now=Date.now()) {
  const claimed=await db.runTransaction(async tx=>{
    const current=(await tx.get(db.doc(CONFIG))).data() || {};
    const row=(await tx.get(ref)).data();
    if(!current.enabled || !row || row.status!=='queued')return null;
    const personRef=db.doc(PEOPLE+'/'+c.hash(row.phone)), person=(await tx.get(personRef)).data() || {};
    const globalStop=(await tx.get(db.doc('privateAcademySuppression/'+c.hash(row.phone)))).data();
    if(globalStop?.optedOutAtMs)person.optOut=true;
    const reason=c.eligibility(row,person,now);
    if(reason){tx.set(ref,{status:'skipped',reason},{merge:true});return null;}
    tx.set(personRef,{phone:row.phone,lastAttemptAt:now},{merge:true});
    tx.set(ref,{status:'sending',attemptedAt:now,attempts:(row.attempts || 0)+1},{merge:true});
    return row;
  });
  if(!claimed)return;
  try {
    const messageId=await provider.send(claimed.phone,c.GUEST_TEMPLATE,[claimed.name,c.pretty(claimed.night)],claimed.token,ref.id);
    await db.runTransaction(async tx=>{
      const receipt=await tx.get(db.doc('guest_review_status/'+c.hash(messageId)));
      const status=receipt.data() || {};
      tx.set(ref,{status:status.deliveredAt?'delivered':'accepted',messageId,acceptedAt:Date.now(),...status},{merge:true});
      tx.set(db.doc('guest_review_messages/'+c.hash(messageId)),{requestId:ref.id,phone:claimed.phone});
    });
  }catch(e) {
    await ref.set({status:e.uncertain?'uncertain':'failed',reason:e.message,
      retryable:!e.uncertain && e.transient===true,errorCode:String(e.code || 'unknown')},{merge:true});
  }
}
async function retry(db,night) {
  c.date(night);
  const rows=await db.collection(JOBS).where('night','==',night).limit(2001).get();
  if(rows.size>2000)throw new Error('Too many requests');
  for(const doc of rows.docs)await db.runTransaction(async tx=>{
    const row=(await tx.get(doc.ref)).data();
    if(row.status==='failed' && row.retryable && row.attempts<3) {
      // Cooldown belongs to this attempt, not a different visit. Preserve opt-outs.
      const personRef=db.doc(PEOPLE+'/'+c.hash(row.phone)), person=(await tx.get(personRef)).data() || {};
      if(person.lastAttemptAt!==row.attemptedAt || person.reviewed || person.optOut)return;
      tx.set(personRef,{lastAttemptAt:0},{merge:true});
      tx.set(doc.ref,{status:'queued',retryable:false},{merge:true});
    }
  });
}
async function webhook(db,body) {
  const consumed=new Set();
  for(const entry of body?.entry || [])for(const change of entry.changes || []) {
    const value=change.value || {};
    if(String(value.metadata?.phone_number_id)!==String(process.env.META_WHATSAPP_PHONE_NUMBER_ID))continue;
    for(const status of value.statuses || []) {
      if(!status.id)continue;
      const map=db.doc('guest_review_messages/'+c.hash(status.id));
      const receipt=db.doc('guest_review_status/'+c.hash(status.id));
      const at=Number(status.timestamp)*1000 || Date.now();
      await db.runTransaction(async tx=>{
        const target=(await tx.get(map)).data(), old=(await tx.get(receipt)).data() || {};
        const update={...old,updatedAt:Date.now()};
        if(status.status==='sent')update.sentAt=old.sentAt || at;
        if(status.status==='delivered' || status.status==='read') {
          update.sentAt=old.sentAt || at;update.deliveredAt=old.deliveredAt || at;update.status='delivered';
        }else if(status.status==='failed' && !old.deliveredAt){update.status='failed';update.reason='WhatsApp delivery failed';update.retryable=false;update.errorCode=String(status.errors?.[0]?.code || 'delivery');}
        // Only store early statuses in this module for the review template's
        // opaque callback marker, or for an already mapped review message.
        if(!target && !String(status.biz_opaque_callback_data || '').startsWith('hodreview:'))return;
        tx.set(receipt,update,{merge:true});
        if(target)tx.set(db.doc(JOBS+'/'+target.requestId),update,{merge:true});
      });
    }
    for(const message of value.messages || []) {
      const text=String(message.button?.payload || message.text?.body || '').trim();
      const reviewed=text==='HOD_REVIEWED' || /^already reviewed[.! ]*$/i.test(text);
      const stopped=/^(stop|unsubscribe|opt[\s-]?out|stop messages)[.! ]*$/i.test(text);
      if(reviewed || stopped) {
        await suppress(db,message.from,reviewed?'reviewed':'optOut');
        // STOP still reaches the existing inbox/global campaign opt-out handler.
        if(reviewed)consumed.add(message.id);
      }
    }
  }
  return consumed;
}
async function status(db,night) {
  c.date(night);
  const s=await settings(db);
  const [requests,report,people]=await Promise.all([
    db.collection(JOBS).where('night','==',night).limit(2001).get(),
    db.doc('guest_review_reports/'+night).get(),db.collection(PEOPLE).where('reviewed','==',true).limit(100).get()]);
  const rows=requests.docs.map(d=>{const r=d.data();return {id:d.id,name:r.name,phone:r.phone,status:r.status,reason:r.reason || '',attemptedAt:r.attemptedAt || null,sentAt:r.sentAt || null,deliveredAt:r.deliveredAt || null,clickedAt:r.clickedAt || null};});
  return {ok:true,settings:s,readiness:s.readiness || {guest:{status:'NOT_VERIFIED',category:'UNKNOWN'},owner:{status:'NOT_VERIFIED',category:'UNKNOWN'},google:false},
    summary:c.summarize(rows),rows,report:report.data() || null,
    suppressions:people.docs.map(d=>({id:d.id,phone:d.data().phone,reviewed:true,optOut:!!d.data().optOut}))};
}
module.exports={CONFIG,JOBS,PEOPLE,settings,validate,readiness,suppress,seed,sendOne,retry,webhook,status};
