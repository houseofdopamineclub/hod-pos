'use strict';
const a=require('./automation'),{ROOT,SetupError}=require('./core');
const value=s=>s.exists?s.data():{};
const ACTIONS=['gallery','automationStatus','toggleAutomation','runAutomation','scanAutomationQueue','previewGoogleReplies','saveGoogleReplyTemplates','retryGoogleActivity','saveGoogleVideoFolder'];
async function handle(db,b,deps,connect,apiFactory) {
  if(b.action==='automationStatus') return a.status(db);
  if(b.action==='gallery')return require('./gallery').gallery(db,b,connect,deps.fetch);
  const settings=value(await db.doc(ROOT+'/settings').get()), auth=value(await db.doc(ROOT+'/auth').get());
  if(b.action==='toggleAutomation') {
    if(!['publishing','reviews'].includes(b.kind)||typeof b.enabled!=='boolean') throw new SetupError('Choose publishing or reviews.');
    if(b.enabled) {
      if(b.acknowledgePublicPosting!==true||!settings.location||!auth.token||auth.broken) throw new SetupError('Connect and confirm HOD before enabling public posting.');
      if(b.kind==='publishing'&&(!Number.isFinite(settings.location.latitude)||!Number.isFinite(settings.location.longitude))) throw new SetupError('Confirm HOD coordinates before enabling photos.');
      await connect(); // Verify token refresh before reporting enabled.
    }
    await db.doc(a.CFG).set({[b.kind+'Enabled']:b.enabled,location:settings.location?.name||'',epoch:auth.epoch||'',
      ...(b.kind==='reviews'&&b.enabled?{reviewScope:'all'}:{}),
      ...(b.kind==='publishing'&&b.enabled?{publishingScope:'backlog-v2'}:{}),
      generation:require('node:crypto').randomUUID()},{merge:true});
  } else if(b.action==='saveGoogleVideoFolder') {
    const input=String(b.folderUrl||'').trim();
    const folder=input?'https://drive.google.com/drive/folders/'+require('./core').folderId(input):'';
    await db.doc(a.CFG).set({videoFolder:folder,publishingEnabled:false,generation:require('node:crypto').randomUUID()},{merge:true});
  } else if(b.action==='saveGoogleReplyTemplates') {
    const t=b.templates||{};
    for(const k of Object.keys(a.templates)) if(typeof t[k]!=='string'||!t[k].trim()||t[k].length>1200) throw new SetupError('Each reply template must contain 1–1,200 characters.');
    await db.doc(a.CFG).set({templates:Object.fromEntries(Object.keys(a.templates).map(k=>[k,t[k].trim()])),generation:require('node:crypto').randomUUID()},{merge:true});
  } else if(b.action==='retryGoogleActivity') {
    if(!/^[a-f0-9]{64}$/.test(b.id||'')) throw new SetupError('Invalid activity.');
    await db.runTransaction(async tx=>{
      const ref=db.collection(a.JOBS).doc(b.id),r=value(await tx.get(ref));
      if(r.state!=='failed') throw new SetupError('Only definitively failed work may be retried. Check uncertain outcomes on Google.');
      tx.set(ref,{state:'retry',at:deps.now(),detail:'Queued for a future enabled batch.'},{merge:true});
      if(r.kind==='video')tx.set(db.doc(a.CFG),{videoRetryFromStartAt:deps.now()},{merge:true});
    });
    await require('./dashboard').refresh(db,a.key,deps.now());
  } else {
    if(!settings.location||!auth.token) throw new SetupError('Connect and select HOD first.');
    if(b.action==='runAutomation') {
      if(!['publishing','reviews'].includes(b.kind)) throw new SetupError('Choose publishing or reviews.');
      await a.run(db,connect,b.kind,deps.now(),apiFactory);
    } else {
      const client=await connect();
      if(b.action==='scanAutomationQueue') await a.scan(db,client.get,settings,b.month,auth.epoch);
      if(b.action==='previewGoogleReplies') return a.preview(db,s=>client.get('https://mybusiness.googleapis.com/v4/'+settings.location.name+s),deps.now());
    }
  }
  return a.status(db);
}
module.exports={ACTIONS,handle};
