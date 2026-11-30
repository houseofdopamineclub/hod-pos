'use strict';
const functions=require('firebase-functions'), admin=require('firebase-admin');
const c=require('./core'), service=require('./service'), provider=require('./provider');
const SECRETS=['META_WHATSAPP_ACCESS_TOKEN','META_WHATSAPP_PHONE_NUMBER_ID','YOUTUBE_CLIENT_ID','YOUTUBE_CLIENT_SECRET'];
const options={timeoutSeconds:540,memory:'512MB',secrets:SECRETS};
async function boss(req,db) {
  const header=String(req.headers.authorization || '');
  if(!header.startsWith('Bearer ') || header.length>12000)return false;
  try {
    const t=await admin.auth().verifyIdToken(header.slice(7),true);
    if(t.uid!==t.staffId || !Number.isInteger(t.authVersion) ||
      !(t.boss===true || t.role==='admin' || t.roles?.includes('admin')))return false;
    const r=(await db.doc('posStaff/'+t.uid).get()).data();
    return !!r && r.active!==false && r.authVersion===t.authVersion &&
      (r.roles || [r.role]).includes('admin');
  }catch{return false;}
}
async function adminHandler(req,res) {
  res.set('Cache-Control','no-store');
  const origin=req.headers.origin;
  if(origin && origin!=='https://pos.hodclub.in')return res.sendStatus(403);
  if(origin)res.set('Access-Control-Allow-Origin',origin).set('Vary','Origin');
  res.set('Access-Control-Allow-Headers','Authorization, Content-Type').set('Access-Control-Allow-Methods','POST, OPTIONS');
  if(req.method==='OPTIONS')return res.sendStatus(204);
  if(req.method!=='POST')return res.sendStatus(405);
  const db=admin.firestore();
  if(!await boss(req,db))return res.status(403).json({ok:false,message:'Boss access required'});
  try {
    const b=req.body || {}, s=await service.settings(db);
    const night=c.date(b.night || c.addDays(c.istDate(Date.now()),-1));
    if(b.action==='save') {
      const next=service.validate(b.settings);
      const r=await service.readiness(db,next);
      if(next.enabled && (!provider.approved(r) || !r.google))throw new Error('Both exact templates must be approved as utility and Google reviews must be readable before enabling');
      await db.doc(service.CONFIG).set({...next,readiness:r,updatedAt:Date.now()},{merge:true});
    }else if(b.action==='verifyTemplates' || b.action==='submitTemplates') {
      if(!s.wabaId)throw new Error('Save the WhatsApp Business Account ID with review requests OFF before verifying or submitting templates. No templates were submitted.');
      const r=await service.readiness(db,s,b.action==='submitTemplates');
      await db.doc(service.CONFIG).set({readiness:r,...(!provider.approved(r)?{enabled:false}:{})},{merge:true});
      if(r.error)throw new Error(r.error);
    }else if(b.action==='suppress')await service.suppress(db,b.phone,b.kind);
    else if(b.action==='retry') {
      if(night<c.addDays(c.istDate(Date.now()),-7) || night>c.istDate(Date.now()))throw new Error('Retry is limited to the last seven days');
      await service.retry(db,night);
      await dispatch(db,night,false);
    }
    else if(b.action!=='status')throw new Error('Unknown action');
    return res.json(await service.status(db,night));
  }catch(e){return res.status(400).json({ok:false,error:'review_request_failed',message:e.message});}
}
async function lock(db,id,work) {
  const ref=db.doc('guest_review_locks/'+id), owner=require('node:crypto').randomUUID();
  const acquired=await db.runTransaction(async tx=>{
    const r=(await tx.get(ref)).data();
    if(r?.until>Date.now())return false;
    tx.set(ref,{owner,until:Date.now()+600000});return true;
  });
  if(!acquired)return;
  try {return await work();}finally {await db.runTransaction(async tx=>{
    if((await tx.get(ref)).data()?.owner===owner)tx.set(ref,{until:0},{merge:true});
  });}
}
async function dispatch(db,night,discover=true) {
  return lock(db,'dispatch',async()=>{
    const started=Date.now(),s=await service.settings(db);
    if(!s.enabled)return;
    const r=await service.readiness(db,s);
    await db.doc(service.CONFIG).set({readiness:r},{merge:true});
    if(!provider.approved(r) || !r.google) {
      await db.doc(service.CONFIG).set({enabled:false,pauseReason:'Template or Google readiness changed'},{merge:true});return;
    }
    if(discover)await service.seed(db,night,Date.now());
    const jobs=await db.collection(service.JOBS).where('night','==',night).limit(2001).get();
    if(jobs.size>2000)throw new Error('Night request limit exceeded');
    const queued=jobs.docs.filter(d=>d.data().status==='queued');
    // Small parallel groups bound throughput and allow time for final writes.
    for(let i=0;i<queued.length && Date.now()-started<440000;i+=4)
      await Promise.all(queued.slice(i,i+4).map(d=>service.sendOne(db,d.ref,s)));
  });
}
async function ownerReport(db,night) {
  return lock(db,'report-'+night,async()=>{
    const now=Date.now(),s=await service.settings(db);
    if(!s.enabled || now<c.ownerDue(night))return;
    const batch=await db.collection(service.JOBS).where('night','==',night).limit(2001).get();
    if(!batch.docs.some(d=>d.data().attemptedAt))return;
    const valid=service.validate(s);
    const r=await service.readiness(db,valid);
    if(!provider.approved(r) || !r.google) {
      await db.doc('guest_review_reports/'+night).set({status:'unavailable',text:'Google review counts or approved templates unavailable. No zero count was assumed.'},{merge:true});
      return;
    }
    const ref=db.doc('guest_review_reports/'+night), existing=(await ref.get()).data() || {};
    if(existing.status==='sent')return;
    let report=existing;
    if(!existing.params) {
      const firstAttempt=Math.min(...batch.docs.map(d=>d.data().attemptedAt).filter(t=>Number.isFinite(t)&&t>0));
      const counts=await require('./google').readCounts(db,night,now,firstAttempt);
      const content=c.report(night,counts,now);
      content.params[1]=new Date(firstAttempt).toLocaleString('en-IN',{day:'numeric',month:'long',hour:'numeric',minute:'2-digit',hour12:true,timeZone:'Asia/Kolkata'});
      content.text=c.OWNER_BODY.replace(/\{\{(\d+)\}\}/g,(_,i)=>content.params[Number(i)-1]);
      report={...content,counts,periodStart:firstAttempt,periodEnd:now,status:'ready',generatedAt:now};
      await ref.set(report,{merge:true});
    }
    // Separate per-owner claims prevent resends to owners already accepted.
    for(const owner of s.owners) {
      const claim=db.doc('guest_review_owner_receipts/'+night+'_'+c.hash(owner.phone));
      const send=await db.runTransaction(async tx=>{
        const current=(await tx.get(db.doc(service.CONFIG))).data();
        const prior=await tx.get(claim);
        if(!current?.enabled || prior.exists)return false;
        tx.set(claim,{phone:owner.phone,status:'sending',at:Date.now()});return true;
      });
      if(!send)continue;
      try {
        const id=await provider.send(owner.phone,c.OWNER_TEMPLATE,report.params);
        await claim.set({status:'accepted',messageId:id},{merge:true});
      }catch(e){await claim.set({status:e.uncertain?'uncertain':'failed',reason:e.message},{merge:true});}
    }
    const receipts=await Promise.all(s.owners.map(o=>db.doc('guest_review_owner_receipts/'+night+'_'+c.hash(o.phone)).get()));
    await ref.set({status:receipts.every(x=>x.data()?.status==='accepted')?'sent':'needs_attention'},{merge:true});
  });
}
async function linkHandler(req,res) {
  res.set('Cache-Control','no-store').set('Referrer-Policy','no-referrer').set('X-Robots-Tag','noindex, nofollow');
  if(!['GET','POST','HEAD'].includes(req.method))return res.sendStatus(405);
  const token=String(req.query.t || '');
  if(!/^[\w-]{32}$/.test(token))return res.sendStatus(404);
  const db=admin.firestore(),link=(await db.doc('guest_review_links/'+c.hash(token)).get()).data();
  if(!link || link.expiresAt<Date.now())return res.sendStatus(404);
  if(req.method==='HEAD')return res.sendStatus(200);
  try {
    await db.runTransaction(async tx=>{
      const ref=db.doc(service.JOBS+'/'+link.requestId),row=(await tx.get(ref)).data();
      if(row && !row.clickedAt)tx.set(ref,{clickedAt:Date.now()},{merge:true});
    });
  } catch {
    // Analytics must never prevent an otherwise valid review link opening.
    console.warn('Review link analytics unavailable');
  }
  return res.redirect(303,c.GOOGLE_URL);
}
exports.guestReviewAdmin=functions.region('asia-south1').runWith(options).https.onRequest(adminHandler);
exports.guestReviewLink=functions.region('asia-south1').https.onRequest(linkHandler);
exports.guestReviewDispatch=functions.region('asia-south1').runWith(options)
  .pubsub.schedule('0,20,40 2-8 * * *').timeZone('Asia/Kolkata').onRun(()=>dispatch(admin.firestore(),c.addDays(c.istDate(Date.now()),-1)));
exports.guestReviewOwnerReport=functions.region('asia-south1').runWith(options)
  .pubsub.schedule('0 12 * * *').timeZone('Asia/Kolkata').onRun(()=>ownerReport(admin.firestore(),c.addDays(c.istDate(Date.now()),-2)));
exports.__test={boss,adminHandler,dispatch,ownerReport,linkHandler,lock};
