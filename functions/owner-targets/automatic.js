'use strict';
const c=require('./core');
const crypto=require('crypto');
const source=()=>require('./accounting.cjs');
const NIGHT='owner_target_nights', STATE='private_config/owner_target_processing';
async function capture(db,night,now=Date.now()){
  const result=await source().calculateTargetNight(night);
  let historyDetails=null;
  if(result.diagnostics?.coverHistoryAvailable!==true){
    const recovered=await require('./historical-actuals').recover(db,result);
    result.values=recovered.values;historyDetails=recovered.details;
  }
  const values=c.validateValues(result.values);
  const row={version:c.VERSION,values,capturedAt:Date.now(),final:result.startedAt>=c.settledAt(night),source:'canonical-server',
    ...(historyDetails?{historyDetails}:{} )};
  await db.doc(`${NIGHT}/${night}`).set(row);
  const slot=c.slotAt(night,now);
  if(night===c.nightAt(now)&&slot>=0&&slot<96){
    // One observation per interval, retaining real capture time.
    const ref=db.doc(`${NIGHT}/${night}/pace/${slot}`);
    await db.runTransaction(async tx=>{if(!(await tx.get(ref)).exists)tx.create(ref,row);});
  }
  return row;
}
async function run(db,now=Date.now()){
  const ref=db.doc(STATE),owner=crypto.randomUUID();
  const acquired=await db.runTransaction(async tx=>{
    const row=(await tx.get(ref)).data();
    if(row?.leaseUntil>now)return false;
    tx.set(ref,{owner,leaseUntil:now+8*60000,lastStartedAt:now},{merge:true});return true;
  });
  if(!acquired)return {status:'busy'};
  let done=0,failed=[];
  try{
    const archiveImport=await require('./history-bootstrap').run(db);
    const today=c.nightAt(now);
    const oldest=await db.collection('covers').orderBy('date','asc').limit(1).get();
    const earliestLive=oldest.docs[0]?.data()?.date;
    if(typeof earliestLive!=='string'&&!archiveImport.available){
      await ref.set({blockedReason:'cover_history_unavailable'},{merge:true});
      return {status:'source_unavailable'};
    }
    const coverageStart=typeof earliestLive==='string'?earliestLive:today;
    await ref.set({blockedBefore:archiveImport.available?null:coverageStart,
      blockedReason:!archiveImport.available&&coverageStart>'2026-09-01'?'historical_cover_records_unavailable':null},{merge:true});
    const snap=await db.collection(NIGHT).where('__name__','>=','2026-09-01').where('__name__','<=',today).get();
    const rows=new Map(snap.docs.map(d=>[d.id,d.data()]));
    const wanted=[today,c.shift(today,-1),c.shift(today,-2)];
    for(let n='2026-09-01';n<=today;n=c.shift(n,1)){
      if(n<coverageStart&&!archiveImport.available)continue; // Never substitute zeros for an absent archive.
      const r=rows.get(n);
      if(!r||r.version!==c.VERSION||r.source!=='canonical-server'||(!r.final&&now>=c.settledAt(n)))wanted.push(n);
    }
    // Bounded work, each successful night independently persisted. Failed nights
    // rotate behind other work instead of starving the entire history.
    const state=(await ref.get()).data();
    const unique=[...new Set(wanted)].sort((a,b)=>{
      if(a===today)return -1;if(b===today)return 1;
      return Number(state?.failed?.includes(a)||false)-Number(state?.failed?.includes(b)||false);
    }).slice(0,6);
    for(const n of unique){try{await capture(db,n,now);done++;}catch{failed.push(n);}}
    return {status:'processed',done,failed};
  }finally{
    await db.runTransaction(async tx=>{if((await tx.get(ref)).data()?.owner===owner)
      tx.set(ref,{leaseUntil:0,lastFinishedAt:Date.now(),done,failed},{merge:true});});
  }
}
function paceDays(plan, night) {
  if (!plan) return [];
  const dates=c.days(plan.benchmarkMonth).filter(n=>n<night&&c.weekday(n)===c.weekday(night));
  // Closing totals cannot reconstruct old intraday balances. As genuine
  // observations accumulate, use matching weekdays, scaled to the fixed goal.
  for(let week=1;week<=12;week++)dates.push(c.shift(night,-7*week));
  return [...new Set(dates)].filter(n=>n>='2026-09-01');
}
async function graph(db,night,plan,now){
  const series=async n=>(await db.collection(`${NIGHT}/${n}/pace`).limit(97).get()).docs.map(d=>({...d.data(),slot:Number(d.id)}));
  const actual=await series(night);
  const base=paceDays(plan,night);
  const historical=await Promise.all(base.map(async n=>({rows:await series(n),final:(await db.doc(`${NIGHT}/${n}`).get()).data()})));
  const target=plan?.daily?.[night]?.sales;
  const bySlot=new Map(actual.map(r=>[r.slot,r]));
  const points=Array.from({length:96},(_,slot)=>{
    const samples=historical.flatMap(h=>{
      const row=h.rows.find(r=>r.slot===slot),total=c.metrics(h.final,'owner_total')?.sales,value=c.metrics(row,'owner_total')?.sales;
      return h.final?.final&&total>0&&Number.isFinite(value)?[value/total]:[];
    });
    return {minute:slot*15,actual:c.metrics(bySlot.get(slot),'owner_total')?.sales??null,
      expected:target!=null&&samples.length>=3?Math.round(target*samples.reduce((a,b)=>a+b,0)/samples.length):null};
  });
  const hours=Array.from({length:24},(_,hour)=>{
    const a=points[hour*4],b=points[(hour+1)*4];
    return {hour,actual:a?.actual!=null&&b?.actual!=null?b.actual-a.actual:null,
      expected:a?.expected!=null&&b?.expected!=null?b.expected-a.expected:null};
  });
  return {points,hours,expectedSamples:historical.filter(h=>h.rows.length&&h.final?.final).length,
    reason:points.some(p=>p.expected!==null)?'Observed same-weekday pace scaled to the benchmark target; hourly changes require both endpoints.':
      'Historical same-weekday wallet-balance observations are insufficient. Expected pace is unavailable; no curve is invented.'};
}
module.exports={capture,run,graph,paceDays};
