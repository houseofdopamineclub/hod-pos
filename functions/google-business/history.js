'use strict';
const {ROOT}=require('./core');
// Legacy receipts have timestamps but no reliable scheduler/run identity.
// Never invent an 8 AM session for the old :15 hourly publisher.
async function legacy(db,docs,now){
  const groups={};
  for(const d of docs){
    const r=d.data();if(r.sessionId||!r.at||r.at<now-30*86400000)continue;
    const day=new Date(r.at+19800000).toISOString().slice(0,10),kind=r.kind==='review'?'reviews':'publishing';
    const id='legacy-'+day+'-'+kind,c=r.category||({review:'reviews',event:'events',video:'videos'}[r.kind])||'people';
    const s=groups[id]||={id,day,kind,slot:'Legacy',startedAt:r.at,finishedAt:r.at,categories:{},error:'Imported receipts; original session identity and GPS verification were not recorded.'};
    s.startedAt=Math.min(s.startedAt,r.at);s.finishedAt=Math.max(s.finishedAt,r.at);
    const t=s.categories[c]||={submitted:0,live:0,replied:0,failed:0,skipped:0,items:[]};
    const m=['live','replied','skipped'].includes(r.state)?r.state:['submitted','processing'].includes(r.state)?'submitted':'failed';
    t[m]++;
    if(t.items.length<50)t.items.push({id:d.id,title:r.title||'Recorded item',state:r.state||'unknown',at:r.at,sourceUrl:r.sourceUrl||'',detail:r.detail||''});
  }
  for(const [id,s] of Object.entries(groups))await db.doc(ROOT+'/sessions/items/'+id).set(s);
}
module.exports={legacy};
