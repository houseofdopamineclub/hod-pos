'use strict';
const {ROOT,SetupError}=require('./core');
const {key}=require('./automation');
const data=s=>s.exists?s.data():{};
const categories=['people','food','ambience','videos','events'];
const states={submitted:['submitted','processing'],live:['live'],failed:['failed','rejected']};
async function pendingEvents(db,loc,now=Date.now(),includeNext=false){
  const {day,eventPayload}=require('./automation');
  const evs=await db.collection('events').where('date','>=',day(now)).where('date','<=',day(now+(includeNext?35:4)*86400000)).orderBy('date').limit(61).get();
  const items=[],queues={},summary={eligible:0,live:0,submitted:0,attention:0,nextEligibleAt:null,nextEventDate:null};
  for(const d of evs.docs.slice(0,60)){
    const ev=d.data();if(ev.published===false)continue;
    if(ev.date>day(now+4*86400000)){
      const r=data(await db.collection(ROOT+'/jobs/items').doc(key(loc,'event',d.id)).get());
      if(r.state&&r.state!=='retry')continue;
      const at=Date.parse(ev.date+'T08:00:00+05:30')-4*86400000;
      try{if(!eventPayload(ev,'https://example.invalid/image.jpg',at))continue;}catch{continue;}
      if(!summary.nextEligibleAt||at<summary.nextEligibleAt){summary.nextEligibleAt=at;summary.nextEventDate=ev.date;}
      continue;
    }
    try{if(!eventPayload(ev,'https://example.invalid/image.jpg',now))continue;}catch{continue;}
    summary.eligible++;
    const jobId=key(loc,'event',d.id),r=data(await db.collection(ROOT+'/jobs/items').doc(jobId).get());
    if(r.state&&r.state!=='retry'){
      if(r.state==='live')summary.live++;
      else if(['submitted','processing'].includes(r.state))summary.submitted++;
      else summary.attention++;
      continue;
    }
    const month=ev.date.slice(0,7);
    if(!queues[month])queues[month]=data(await db.doc(ROOT+'/queues/items/'+month+'_eventFolder').get());
    const n=Number(ev.date.slice(8)),m=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'][Number(ev.date.slice(5,7))-1];
    const dated=(queues[month].posters||[]).filter(p=>p.path.split('/').slice(0,-1).some(v=>v.includes(ev.date)||new RegExp('(?:^|\\D)0?'+n+'(?:st|nd|rd|th)?[\\s._-]*'+m,'i').test(v)));
    const square=dated.filter(p=>/^(?:1[\s_-]*[x:]?[\s_-]*1|square)\.(?:jpg|jpeg|png)$/i.test(p.name));
    const matches=square.length?square:dated.filter(p=>/^insta(?:gram)?[\s_-]*post(?:[\s_.-]|$)/i.test(p.name));
    items.push({id:d.id,jobId,file:matches.length===1?matches[0]:null});
  }
  return {items,partial:evs.docs.length>60,summary};
}
function safeImageUrl(raw){
  try{const u=new URL(raw);return u.protocol==='https:'&&!u.username&&!u.password&&(
    u.hostname==='googleusercontent.com'||u.hostname.endsWith('.googleusercontent.com')||
    ['drive.google.com','lh3.google.com','firebasestorage.googleapis.com'].includes(u.hostname))?u:null;
  }catch{return null;}
}
// Never send OAuth tokens, Drive thumbnail URLs or signed storage URLs to a browser.
async function imageData(raw,client,fetchImpl=fetch){
  let u=safeImageUrl(raw);if(!u)return null;
  for(let redirects=0;redirects<3;redirects++){
    const headers=u.hostname==='firebasestorage.googleapis.com'?{}:{Authorization:'Bearer '+client.token};
    const r=await fetchImpl(u.href,{headers,redirect:'manual',signal:AbortSignal.timeout(7000)});
    if(r.status>=300&&r.status<400){u=safeImageUrl(new URL(r.headers.get('location')||'',u).href);if(!u)return null;continue;}
    if(!r.ok||!/^image\/(jpeg|png|webp)$/i.test(r.headers.get('content-type')?.split(';')[0]||''))return null;
    let size=0;const chunks=[];
    for await(const chunk of r.body){size+=chunk.length;if(size>3*1024*1024)return null;chunks.push(chunk);}
    const original=Buffer.concat(chunks);
    const mime=r.headers.get('content-type').split(';')[0].toLowerCase();
    if(size<=150000)return 'data:'+mime+';base64,'+original.toString('base64');
    const bytes=await require('sharp')(original,{limitInputPixels:12000000}).rotate()
      .resize({width:640,height:640,fit:'inside',withoutEnlargement:true}).jpeg({quality:75}).toBuffer();
    return 'data:image/jpeg;base64,'+bytes.toString('base64');
  }return null;
}
function failure(r){
  const t=String(r.detail||'');
  if(/30 seconds/i.test(t))return 'Video must be 30 seconds or shorter.';
  if(/720/i.test(t))return 'Video resolution is too low.';
  if(/square|1:1/i.test(t))return 'Use a square event poster.';
  if(/403|permission/i.test(t))return 'Google permission or content restriction.';
  return 'Upload failed. Check the source before retrying.';
}
async function gallery(db,b,connect,fetchImpl=fetch){
  if(!categories.includes(b.category)||!['found','pending',...Object.keys(states)].includes(b.filter)||
    b.filter==='live'&&b.category!=='events')throw new SetupError('Choose a valid gallery.');
  let offset=0;
  if(b.cursor){if(!/^\d{1,5}$/.test(b.cursor))throw new SetupError('Invalid gallery page.');offset=Number(b.cursor);}
  const [settings,snapshot,progress]=await Promise.all(['settings','dashboard','mediaProgress'].map(async p=>data(await db.doc(ROOT+'/'+p).get())));
  const loc=settings.location?.name;if(!loc)throw new SetupError('Confirm the HOD profile first.');
  const month=['people','videos'].includes(b.category)?progress[b.category+'Month']||'2026-09':new Date(Date.now()+19800000).toISOString().slice(0,7);
  const q=data(await db.doc(ROOT+'/queues/items/'+month+'_'+(b.category==='events'?'eventFolder':b.category)).get());
  const files=b.category==='events'?q.posters||[]:q.photos||[];
  const records=snapshot.location===loc?snapshot.records||{}:{};
  const kind=b.category==='videos'?'video':b.category==='events'?'event':'photo';
  let candidates;
  let eventPartial=false;
  if(b.filter==='pending'&&kind==='event'){const p=await pendingEvents(db,loc);candidates=p.items;eventPartial=p.partial;}
  else if(['found','pending'].includes(b.filter)){
    candidates=files.filter(f=>b.filter==='found'||!records[key(loc,kind,f.id)]||records[key(loc,kind,f.id)].state==='retry')
      .map(f=>({id:f.id,file:f,jobId:key(loc,kind,f.id)}));
  }else candidates=Object.entries(records).filter(([,r])=>r.category===b.category&&states[b.filter].includes(r.state))
    .sort((a,b)=>b[1].at-a[1].at||a[0].localeCompare(b[0])).map(([id])=>({id,jobId:id}));
  if(offset>10000)throw new SetupError('Gallery page exceeds the supported history.');
  const batch=candidates.slice(offset,offset+12),items=[];
  if(!batch.length)return {items,nextCursor:null,partial:!!snapshot.report?.truncated||!!q.pending?.length};
  const client=await connect();
  // Three thumbnails at a time, never an unbounded whole-folder download.
  async function item(candidate){
    const r=data(await db.collection(ROOT+'/jobs/items').doc(candidate.jobId).get());
    if(r.location&&r.location!==loc)return null;
    if(b.filter==='pending'&&r.state&&r.state!=='retry')return null;
    if(states[b.filter]&&!states[b.filter].includes(r.state))return null;
    let file=candidate.file;
    if(!file){
      const id=String(r.sourceUrl||'').match(/^https:\/\/drive\.google\.com\/file\/d\/([^/]+)\/view$/)?.[1]||
        (kind!=='event'?r.sourceId:null);
      file=id?{id}:files.find(f=>key(loc,kind,f.id)===candidate.jobId);
    }
    let preview=null,openUrl=null;
    try{
      if(file?.id){
        openUrl='https://drive.google.com/file/d/'+encodeURIComponent(file.id)+'/view';
        const f=await client.get('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(file.id)+'?fields=thumbnailLink&supportsAllDrives=true');
        preview=await imageData(f.thumbnailLink,client,fetchImpl);
      }
    }catch{/* Try the Google receipt thumbnail when the source is unavailable. */}
    try{
      if(!preview&&typeof r.providerName==='string'&&r.providerName.startsWith(loc+'/')&&
        /\/(?:media|localPosts)\/[^/]+$/.test(r.providerName)){
        const m=await client.get('https://mybusiness.googleapis.com/v4/'+r.providerName);
        preview=await imageData(m.thumbnailUrl||m.googleUrl||m.media?.[0]?.thumbnailUrl||m.media?.[0]?.googleUrl||m.media?.[0]?.sourceUrl,client,fetchImpl);
      }
    }catch{/* An unavailable preview is explicit; never fabricate an image or change posting state. */}
    return {id:candidate.id,kind,state:b.filter==='pending'?'pending':r.state||'found',preview,openUrl,
      ...(b.filter==='failed'?{error:failure(r)}:{})};
  }
  for(let i=0;i<batch.length;i+=3)items.push(...(await Promise.all(batch.slice(i,i+3).map(item))).filter(Boolean));
  return {items,nextCursor:offset+12<candidates.length?String(offset+12):null,
    partial:eventPartial||!!snapshot.report?.truncated||!!q.pending?.length};
}
module.exports={gallery,safeImageUrl,failure,pendingEvents};
