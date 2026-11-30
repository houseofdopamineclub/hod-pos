'use strict';
const {ROOT,hash}=require('./core');
const LIMITS={people:15,food:3,ambience:3,videos:2};
const val=s=>s.exists?s.data():{};
function nextMonth(m){const [y,n]=m.split('-').map(Number);return n===12?`${y+1}-01`:`${y}-${String(n+1).padStart(2,'0')}`;}
function fileDay(p){
  for(const part of p.path.split('/').slice(0,-1)){
    const iso=part.match(/\b\d{4}-\d{2}-(\d{2})\b/);
    const named=part.match(/(?:^|\s)(\d{1,2})(?:st|nd|rd|th)?(?:\s|[-_.])+(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i);
    const d=Number(iso?.[1]||named?.[1]);if(d>=1&&d<=31)return d;
  }return 99;
}
function ordered(files){return [...files].sort((a,b)=>fileDay(a)-fileDay(b)||a.path.localeCompare(b.path,'en',{numeric:true})||a.id.localeCompare(b.id));}
async function processMedia(ctx){
  const {db,get,settings,epoch,loc,now,started,scan,write,api,fence,key,day,acquired}=ctx;
  const ref=db.doc(ROOT+'/mediaProgress');
  let p=val(await ref.get());
  // Existing public-operation IDs are authoritative even if a progress checkpoint is lost.
  const today=day(now),current=today.slice(0,7);
  const quotas=db.doc(ROOT+'/mediaDays/items/'+hash(loc+today));
  let counts=val(await quotas.get());
  const cats=Object.keys(LIMITS),rotate=(p.turn||0)%cats.length;
  const order=[...cats.slice(rotate),...cats.slice(0,rotate)];
  let attempts=0;
  for(const category of order){
    const note=text=>{if(ctx.session?.categories[category])ctx.session.categories[category].reason=text;};
    if(category==='videos'&&/\(failed\)/.test(p.videosError||''))p.videosError='';
    if(Date.now()-started>240000)break;
    if((counts[category]||0)>=LIMITS[category]){note('Daily allowance already used; no additional upload attempted.');continue;}
    note('Source checked; no new eligible upload recorded.');
    p[category+'Error']='';
    let folder=(settings.folders||{})[category];
    if(category==='videos'){
      const yt=val(await db.doc('private_youtube/settings').get());
      folder=acquired.videoFolder||yt.folderUrl||'';
      if(!folder){note('No video source folder configured.');continue;}
    }
    const backlog=category==='people'||category==='videos';
    const source=hash((folder||'')+loc);
    if(p[category+'Source']!==source){
      p[category+'Source']=source;p[category+'Month']='2026-09';p[category+'Done']=[];
    }
    if(category==='videos'&&acquired.videoRetryFromStartAt&&p.videosRetrySeen!==acquired.videoRetryFromStartAt){
      p.videosMonth='2026-09';p.videosDone=[];p.videosRetrySeen=acquired.videoRetryFromStartAt;
    }
    let month=backlog?(p[category+'Month']||'2026-09'):current;
    let done=backlog?(p[category+'Done']||[]):[];
    // Up to three empty/completed months per invocation; never skip unprocessed media.
    for(let hops=0;hops<3&&month<=current;hops++){
      const scoped=category==='videos'?{...settings,folders:{...settings.folders,videos:folder}}:settings;
      let q;
      try{
        q=await scan(db,get,scoped,month,epoch,category,true);
        for(let pass=0;q.pending.length&&pass<3&&Date.now()-started<120000;pass++)
          q=await scan(db,get,scoped,month,epoch,category,true);
      }
      catch(e){note(e.message);p[category+'Error']=e.message;await db.doc(ROOT+'/automation').set({lastError:`${category}: ${e.message}`},{merge:true});break;}
      if(q.pending.length){p[category+'Error']='Inventory scan incomplete; saved progress continues in the next session.';note(p[category+'Error']);break;}
      note(`Source month ${month}: ${q.photos.length} files discovered. Existing receipts prevent repeat uploads.`);
      let blocked=false;
      for(const file of ordered(q.photos)){
        if(Date.now()-started>(category==='videos'?140000:240000)||(counts[category]||0)>=LIMITS[category]){blocked=true;break;}
        if(done.includes(file.id))continue;
        const kind=category==='videos'?'video':'photo';
        const prior=val(await db.collection(ROOT+'/jobs/items').doc(key(loc,kind,file.id)).get());
        if(['submitted','live','skipped'].includes(prior.state)){done.push(file.id);continue;}
        if(prior.state&&prior.state!=='retry'){
          if(category==='videos'&&prior.state==='failed'){
            // Keep the failed receipt, but do not block later files or months.
            if(!prior.sourceId)await db.collection(ROOT+'/jobs/items').doc(key(loc,kind,file.id)).set({
              sourceId:file.id,sourceUrl:'https://drive.google.com/file/d/'+encodeURIComponent(file.id)+'/view'
            },{merge:true});
            done.push(file.id);continue;
          }
          p[category+'Error']=`Waiting on "${file.path}" (${prior.state}). Check this item before later dated folders.`;
          await db.doc(ROOT+'/automation').set({lastError:`${category}: backlog is waiting on "${file.path}" (${prior.state}). Resolve this item before later dated folders.`},{merge:true});
          blocked=true;
          break;
        }
        await fence('publishing');
        const allowed=await db.runTransaction(async tx=>{
          const d=val(await tx.get(quotas));
          if((d[category]||0)>=LIMITS[category])return false;
          if(category==='videos'&&(d.videoAttempts||0)>=6)return false;
          tx.set(quotas,{[category]:(d[category]||0)+1,...(category==='videos'?{videoAttempts:(d.videoAttempts||0)+1}:{})},{merge:true});return true;
        });
        if(!allowed){blocked=true;break;}
        attempts++;counts[category]=(counts[category]||0)+1;
        const ok=await write(kind,file.id,file.path,()=>category==='videos'?api.video(file,settings.location):api.photo(file,settings.location),category);
        if(ok)done.push(file.id);else{
          const result=val(await db.collection(ROOT+'/jobs/items').doc(key(loc,kind,file.id)).get());
          if(category==='videos'&&result.state==='failed'){
            await db.runTransaction(async tx=>{
              const d=val(await tx.get(quotas));tx.set(quotas,{videos:Math.max(0,(d.videos||0)-1)},{merge:true});
            });
            counts.videos=Math.max(0,(counts.videos||0)-1);done.push(file.id);
            note('An unsuccessful video was retained under Failed; continuing with other videos.');
            continue;
          }
          blocked=true;break;
        }
      }
      p[category+'Month']=month;p[category+'Done']=done;
      await ref.set(p);
      if(!backlog||blocked)break;
      // Completed current month is revisited later to discover new additions.
      if(month===current)break;
      month=nextMonth(month);done=[];p[category+'Month']=month;p[category+'Done']=done;
      await ref.set(p);
    }
  }
  p.turn=(rotate+1)%cats.length;await ref.set(p);
}
module.exports={LIMITS,nextMonth,fileDay,ordered,processMedia};
