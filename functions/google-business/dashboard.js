'use strict';
const {ROOT}=require('./core');
const data=s=>s.exists?s.data():{};
const keys=['people','food','ambience','videos','events','reviews'];
const labels=['People','Food','Property / Ambience','Videos','Event posts','Reviews'];
function nextRun(now){
  const shifted=new Date(now+19800000),day=shifted.toISOString().slice(0,10);
  for(const h of [8,18]){const t=Date.parse(`${day}T${String(h).padStart(2,'0')}:00:00+05:30`);if(t>now)return t;}
  return Date.parse(day+'T08:00:00+05:30')+86400000;
}
function category(r){return r.category||({video:'videos',event:'events',review:'reviews'}[r.kind])||'people';}
function describe(records,queues,loc,key,partial){
  return keys.map((k,i)=>{
    const rows=Object.entries(records).filter(([,r])=>category(r)===k).map(([id,r])=>({id,...r}));
    const q=queues[k],files=q?(k==='events'?q.posters||[]:q.photos||[]):[];
    const complete=!!q&&!q.pending?.length;
    const counts=s=>rows.filter(r=>s.includes(r.state)).length;
    const pending=complete&&!partial&&k!=='events'&&k!=='reviews'
      ?files.filter(f=>{const r=records[key(loc,k==='videos'?'video':'photo',f.id)];return !r||r.state==='retry';}).length:null;
    return {key:k,label:labels[i],month:q?.month||null,discovered:q?files.length:null,
      scanComplete:complete,pending,submitted:counts(['submitted','processing']),live:counts(['live','replied']),
      failed:counts(['failed','rejected']),unknown:counts(['unknown','working']),
      rows:rows.sort((a,b)=>b.at-a.at).slice(0,20)};
  });
}
async function refresh(db,key,now=Date.now()){
  const ref=db.doc(ROOT+'/dashboard'),old=data(await ref.get());
  const settings=data(await db.doc(ROOT+'/settings').get()),loc=settings.location?.name;
  if(!loc)return;
  const same=old.location===loc;
  const journal=same?{...(old.records||{})}:{};
  if(same)for(const c of old.report?.categories||[])for(const r of c.rows||[])journal[r.id]={...journal[r.id],...r,category:c.key};
  const changes=await db.collection(ROOT+'/jobs/items').where('at','>=',same&&old.historyImported?Math.max(0,(old.cursor||0)-300000):0).orderBy('at').limit(4001).get();
  if(!old.historyImported)await require('./history').legacy(db,changes.docs,now);
  for(const doc of changes.docs){const r=doc.data();if(r.location&&r.location!==loc)continue;journal[doc.id]={kind:r.kind||'',category:category(r),title:String(r.title||'').slice(0,240),state:r.state==='working'&&r.at<now-12*60000?'unknown':r.state||'unknown',detail:String(r.detail||'').slice(0,500),sourceUrl:r.sourceUrl||'',...(r.geo?{geo:r.geo}:{}),at:r.at||0};}
  const ordered=Object.entries(journal).sort((a,b)=>b[1].at-a[1].at);
  const truncated=!!old.truncated||ordered.length>4000||changes.docs.length>4000;
  const records=Object.fromEntries(ordered.slice(0,4000));
  const progress=data(await db.doc(ROOT+'/mediaProgress').get()),cfg=data(await db.doc(ROOT+'/automation').get());
  const month=new Date(now+19800000).toISOString().slice(0,7),queues={};
  for(const k of keys.filter(x=>x!=='reviews')){
    const m=['people','videos'].includes(k)?progress[k+'Month']||'2026-09':month;
    const q=await db.doc(ROOT+'/queues/items/'+m+'_'+(k==='events'?'eventFolder':k)).get();
    if(q.exists)queues[k]=q.data();
  }
  const coordinates={latitude:settings.location.latitude??null,longitude:settings.location.longitude??null};
  const today=new Date(now+19800000).toISOString().slice(0,10);
  const reviewsToday=Object.values(records).filter(r=>r.kind==='review'&&r.state==='replied'&&new Date(r.at+19800000).toISOString().slice(0,10)===today).length;
  const report={version:5,reviewsToday,at:now,nextRun:nextRun(now),policy:'8 AM and 6 PM IST. Reviews: up to 100 per slot; media limits remain daily.',coordinates,
    truncated,categories:describe(records,queues,loc,key,truncated),sessions:cfg.sessions||{},reviewCheck:cfg.reviewCheck||null,eventCheck:cfg.eventCheck||null};
  const eventPending=await require('./gallery').pendingEvents(db,loc,now,true);
  report.eventCheck={...(cfg.eventCheck||{}),...eventPending.summary,pending:eventPending.items.length,partial:eventPending.partial,at:now};
  await db.runTransaction(async tx=>{
    const latest=data(await tx.get(ref));
    if((latest.report?.at||0)>now)return;
    const merged={...(latest.location===loc?latest.records||{}:{}),...records};
    if(latest.location===loc)for(const c of latest.report?.categories||[])for(const r of c.rows||[]){
      if((merged[r.id]?.at||0)<=r.at)merged[r.id]={...r,category:c.key};
    }
    const kept=Object.fromEntries(Object.entries(merged).sort((a,b)=>b[1].at-a[1].at).slice(0,4000));
    report.categories=describe(kept,queues,loc,key,truncated);
    report.categories=report.categories.map(c=>({...c,issue:progress[c.key+'Error']||''}));
    report.categories.find(c=>c.key==='events').pending=eventPending.partial?null:eventPending.items.length;
    report.sessions={...(latest.report?.sessions||{}),...report.sessions};
    // Keep the index compact: full titles/details live only in the visible recent
    // rows, otherwise a few thousand reviews could exceed Firestore's 1 MiB cap.
    const compact=Object.fromEntries(Object.entries(kept).map(([id,r])=>[id,{category:category(r),state:r.state,at:r.at}]));
    tx.set(ref,{location:loc,historyImported:true,cursor:Math.max(old.cursor||0,latest.cursor||0,...changes.docs.map(d=>d.data().at||0)),records:compact,report});
  });
  return report;
}
module.exports={refresh,nextRun,describe,category};
