'use strict';
const {ROOT}=require('./core'),budget=require('./review-budget');
const data=s=>s.exists?s.data():{};
function priority(rows,now,since=now-86400000){
 const cutoff=since;
 return rows.sort((a,b)=>{
  const x=Date.parse(a.createTime),y=Date.parse(b.createTime);
  return (y>=cutoff)-(x>=cutoff)||(x>=cutoff?y-x:x-y);
 });
}
async function runReviews({db,loc,now,started,client,get,api,fence,write,key,eligible,session,cfg}){
 const A=ROOT+'/automation',jobs=ROOT+'/jobs/items';
 const page=token=>get('/reviews?pageSize=50&orderBy=updateTime%20desc'+(token?'&pageToken='+encodeURIComponent(token):''));
 let cursor=cfg.reviewScanCursor||'',complete=false,scanned=0;
 const all=new Map();
 // Always check the newest page even when resuming a bounded historical scan.
 const head=await page('');for(const r of head.reviews||[])all.set(r.name||r.reviewId,r);
 if(!cursor)cursor=head.nextPageToken||'';else complete=false;
 scanned=(head.reviews||[]).length;
 if(!cursor)complete=true;
 for(let n=1;cursor&&n<100&&Date.now()-started<80000;n++){
  let p;try{p=await page(cursor);}catch(e){if(e.status===400)await db.doc(A).set({reviewScanCursor:''},{merge:true});throw e;}
  for(const r of p.reviews||[])all.set(r.name||r.reviewId,r);
  scanned+=(p.reviews||[]).length;cursor=p.nextPageToken||'';
  if(!cursor)complete=!cfg.reviewScanCursor;
 }
 await db.doc(A).set({reviewScanCursor:cursor},{merge:true});
 // Freeze the priority boundary when catch-up begins: new unanswered reviews
 // must not fall behind years of history merely because a session was missed.
 const prioritySince=cfg.reviewPrioritySince||now-7*86400000;
 if(!cfg.reviewPrioritySince)await db.doc(A).set({reviewPrioritySince:prioritySince},{merge:true});
 const pending=priority([...all.values()].filter(r=>eligible(r,now)),now,prioritySince);
 let eventStart=null;
 if(pending.length)try{eventStart=await require('./review-policy').weekendEvent(db,now);}
 catch{console.warn('[reviews] Weekend event check unavailable; event invitation omitted.');}
 const slot=budget.refFor(db,loc,now);
 let attempts=0,consecutive=0,removed=0;
 for(const r of pending){
  if(session.replied>=100||attempts>=130||Date.now()-started>400000){session.note='Remaining reviews continue automatically at the next scheduled session.';break;}
  await fence('reviews');
  const name=r.name||loc+'/reviews/'+r.reviewId,ref=db.collection(jobs).doc(key(loc,'review',name));
  const prior=data(await ref.get()),day=new Date(now+19800000).toISOString().slice(0,10);
  if(prior.state==='failed'){
   if(/validation/i.test(prior.detail||'')&&(prior.reviewAttempts||0)>=3)continue;
   if(prior.retryDay===day&&(prior.retryCount||0)>=2)continue;
   await ref.set({state:'retry',retryDay:day,retryCount:prior.retryDay===day?(prior.retryCount||0)+1:1},{merge:true});
  }else if(prior.state&&prior.state!=='retry')continue;
  if(!await budget.claim(db,slot)){session.note='This slot’s allowance has been used. Remaining reviews continue at the next scheduled slot.';session.categories.reviews.reason=session.note;break;}
  const before=session.categories.reviews.items.length;
  await write('review',name,'Review '+r.starRating+' · '+r.createTime.slice(0,10),async()=>{
   const latest=await client.get('https://mybusiness.googleapis.com/v4/'+name);
   if(!eligible(latest,Date.now()))return {state:'skipped',detail:'Existing reply preserved.'};
   const reply=await (api.generateReply||((review)=>require('./review-ai').generate(db,loc,review,Date.now(),fetch,eventStart)))(latest);
   await fence('reviews');
   const latestAgain=await client.get('https://mybusiness.googleapis.com/v4/'+name);
   if(!eligible(latestAgain,Date.now()))return {state:'skipped',detail:'Existing reply preserved.'};
   await api.reply(name,reply);
   return {state:'replied',reply,providerName:name,detail:'Reply accepted by Google.'};
  });
  const items=session.categories.reviews.items;
  const result=items.length>before?items[items.length-1]:{state:'skipped'};
  await budget.finish(db,slot,result.state);
  attempts++;
  if(['replied','skipped'].includes(result.state)){removed++;consecutive=0;}
  else{
   consecutive++;
   if(consecutive>=3||/HTTP (400|401|403|404|429)|identity unavailable|daily AI limit/i.test(result.detail||'')){
    session.error=result.detail||'Repeated reply failures. This batch stopped safely.';
    await db.doc(A).set({lastError:session.error},{merge:true});break;
   }
  }
 }
 await db.doc(A).set({reviewCheck:{at:Date.now(),remaining:complete?Math.max(0,pending.length-removed):null,complete,scanned}},{merge:true});
}
module.exports={runReviews,priority};
