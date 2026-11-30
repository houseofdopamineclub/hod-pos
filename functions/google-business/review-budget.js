'use strict';
const {ROOT,hash}=require('./core');
const data=s=>s.exists?s.data():{};
function refFor(db,loc,now){
 const d=new Date(now+19800000),slot=d.getUTCHours()<18?'08':'18';
 return db.doc(ROOT+'/reviewBudgets/items/'+hash(loc+d.toISOString().slice(0,10)+slot));
}
async function claim(db,ref){
 return db.runTransaction(async tx=>{
  const r=data(await tx.get(ref));
  if((r.charged||0)>=100||(r.attempts||0)>=130)return false;
  tx.set(ref,{...r,charged:(r.charged||0)+1,attempts:(r.attempts||0)+1});
  return true;
 });
}
async function finish(db,ref,state){
 await db.runTransaction(async tx=>{
  const r=data(await tx.get(ref)),release=['failed','skipped'].includes(state);
  tx.set(ref,{...r,charged:Math.max(0,(r.charged||0)-(release?1:0)),replied:(r.replied||0)+(state==='replied'?1:0)});
 });
}
module.exports={refFor,claim,finish};
