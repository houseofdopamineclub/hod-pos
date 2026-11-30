'use strict';
const crypto = require('node:crypto');
const { SetupError, isLocation } = require('./core');
const { eventPayload } = require('./automation');
function gpsJpeg(jpeg, latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude)>90 || Math.abs(longitude)>180)
    throw new SetupError('Valid confirmed Google coordinates are required.');
  const t = Buffer.alloc(140); t.write('II'); t.writeUInt16LE(42,2);t.writeUInt32LE(8,4);
  t.writeUInt16LE(1,8);t.writeUInt16LE(0x8825,10);t.writeUInt16LE(4,12);t.writeUInt32LE(1,14);t.writeUInt32LE(26,18);
  t.writeUInt16LE(5,26);
  const tag=(n,id,type,count,val)=>{let at=28+n*12;t.writeUInt16LE(id,at);t.writeUInt16LE(type,at+2);t.writeUInt32LE(count,at+4);t.writeUInt32LE(val,at+8);};
  tag(0,0,1,4,0x00000302);tag(1,1,2,2,latitude<0?83:78);tag(2,2,5,3,92);
  tag(3,3,2,2,longitude<0?87:69);tag(4,4,5,3,116);
  for(const [v,at] of [[latitude,92],[longitude,116]]) {
    const abs=Math.abs(v),deg=Math.floor(abs),min=Math.floor((abs-deg)*60),sec=Math.round(((abs-deg)*60-min)*60*1000000);
    [deg,min,sec].forEach((x,i)=>{t.writeUInt32LE(x,at+i*8);t.writeUInt32LE(i===2?1000000:1,at+i*8+4);});
  }
  const payload=Buffer.concat([Buffer.from('Exif\0\0'),t]), head=Buffer.alloc(4);
  head.writeUInt16BE(0xffe1);head.writeUInt16BE(payload.length+2,2);
  if(jpeg[0]!==255||jpeg[1]!==216) throw new SetupError('Expected a JPEG image.');
  return Buffer.concat([jpeg.subarray(0,2),head,payload,jpeg.subarray(2)]);
}
function api(token, loc, fence, { fetchImpl=fetch, bucket, db }={}) {
  if(!isLocation(loc)) throw new SetupError('Invalid profile.');
  const base='https://mybusiness.googleapis.com/v4/'+loc;
  const receipt=(value,field)=>{
    if(!value?.[field]){const e=new SetupError('Google returned no confirmation identity. Check Google manually before retrying.');e.ambiguous=true;throw e;}
    return value;
  };
  const send=async(url,method,body,publicWrite=false,contentType='application/json')=>{
    let response;
    try { response=await fetchImpl(url,{method,redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':contentType},
      body:Buffer.isBuffer(body)?body:JSON.stringify(body),signal:AbortSignal.timeout(45000)}); }
    catch { const e=new SetupError('Google request timed out or lost its response. Check Google before retrying.');e.ambiguous=publicWrite;throw e; }
    if(!response.ok) {
      const e=new SetupError(`Google returned HTTP ${response.status}. ${response.status===403?'Check profile permissions and Google content eligibility.':''}`);
      e.ambiguous=publicWrite && response.status>=500; throw e;
    }
    const result=await response.json().catch(()=>null);
    if(publicWrite && !result) {const e=new SetupError('Google accepted the request but returned no usable result. Check Google manually.');e.ambiguous=true;throw e;}
    return result||{};
  };
  const image=async(file,coords)=>{
    const r=await fetchImpl('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(file.id)+'?alt=media&supportsAllDrives=true',
      {headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(45000)});
    if(!r.ok) throw new SetupError('Could not download the selected Drive photo.');
    if(Number(r.headers.get('content-length'))>20*1024*1024) throw new SetupError('Photo exceeds 20 MB.');
    let size=0;const chunks=[];
    for await(const chunk of r.body){size+=chunk.length;if(size>20*1024*1024){await r.body.cancel?.().catch(()=>{});throw new SetupError('Photo exceeds 20 MB.');}chunks.push(chunk);}
    const sharp=require('sharp'),source=Buffer.concat(chunks),meta=await sharp(source,{limitInputPixels:40000000}).metadata();
    if(!['jpeg','png'].includes(meta.format)||meta.width<250||meta.height<250) throw new SetupError('Use JPG/PNG photos at least 250 × 250 pixels.');
    if(file.category==='eventFolder'&&Math.abs(meta.width/meta.height-1)>0.02) throw new SetupError('The chosen event poster is not square. Use the 1:1 poster, not a story.');
    const bytes=await sharp(source,{limitInputPixels:40000000}).rotate().resize({width:1800,height:1800,fit:'inside',withoutEnlargement:true}).jpeg({quality:90}).toBuffer();
    return coords?gpsJpeg(bytes,coords.latitude,coords.longitude):bytes;
  };
  return {
    video:async(file,coords)=>{
      const bytes=await require('./video').prepareVideo(fetchImpl,token,file,coords);
      if(db){
        const id=crypto.createHash('sha256').update(loc).update(bytes).digest('hex'),ref=db.doc('private_google_business/videoHashes/items/'+id);
        const fresh=await db.runTransaction(async tx=>{const old=await tx.get(ref);if(old.exists&&old.data().fileId!==file.id)return false;tx.set(ref,{fileId:file.id});return true;});
        if(!fresh)return {state:'skipped',detail:'Identical video content was already reserved or uploaded.'};
      }
      await fence('publishing');
      const ref=await send(base+'/media:startUpload','POST',{});
      if(!ref.resourceName)throw new SetupError('Google returned no video upload reference.');
      await send('https://mybusiness.googleapis.com/upload/v1/media/'+ref.resourceName.split('/').map(encodeURIComponent).join('/')+'?upload_type=media','POST',bytes,false,'video/mp4');
      await fence('publishing');
      const media=receipt(await send(base+'/media','POST',{mediaFormat:'VIDEO',locationAssociation:{category:'ADDITIONAL'},dataRef:{resourceName:ref.resourceName}},true),'name');
      return {state:'submitted',providerName:media.name,geo:{latitude:coords.latitude,longitude:coords.longitude,embedded:true},detail:'Video accepted by Google with HOD location metadata. Google processing and visibility are not guaranteed; metadata may be removed.'};
    },
    photo:async(file,coords)=>{
      const bytes=await image(file,coords);
      if(db) {
        const id=crypto.createHash('sha256').update(loc).update(bytes).digest('hex');
        const ref=db.doc('private_google_business/photoHashes/items/'+id);
        const fresh=await db.runTransaction(async tx=>{
          const old=await tx.get(ref);
          if(old.exists&&old.data().fileId!==file.id)return false;
          tx.set(ref,{fileId:file.id});return true;
        });
        if(!fresh)return {state:'skipped',detail:'Identical photo content was already reserved or uploaded. Duplicate skipped.'};
      }
      await fence('publishing');
      const ref=await send(base+'/media:startUpload','POST',{});
      if(!ref.resourceName) throw new SetupError('Google did not return an upload reference.');
      await send('https://mybusiness.googleapis.com/upload/v1/media/'+ref.resourceName.split('/').map(encodeURIComponent).join('/')+'?upload_type=media','POST',bytes,false,'image/jpeg');
      await fence('publishing');
      const media=await send(base+'/media','POST',{mediaFormat:'PHOTO',locationAssociation:{category:file.category==='food'?'FOOD_AND_DRINK':file.category==='ambience'?'INTERIOR':'ADDITIONAL'},dataRef:{resourceName:ref.resourceName}},true);
      receipt(media,'name');
      return {state:'submitted',providerName:media.name||'',geo:{latitude:coords.latitude,longitude:coords.longitude,embedded:true},detail:'Photo accepted by Google with venue GPS EXIF. Public visibility is subject to Google processing; Google may remove EXIF.'};
    },
    event:async(ev,file,now)=>{
      if(!eventPayload(ev,'https://example.invalid/poster.jpg',now)) return {state:'skipped',detail:'Event is not within the four-day publishing window or has already started.'};
      const bytes=await image(file);
      const path='google-business-event-posters/'+crypto.createHash('sha256').update(loc+ev.id).digest('hex')+'.jpg';
      const downloadToken=crypto.randomUUID();
      await bucket.file(path).save(bytes,{resumable:false,metadata:{contentType:'image/jpeg',metadata:{firebaseStorageDownloadTokens:downloadToken}}});
      const url='https://firebasestorage.googleapis.com/v0/b/'+bucket.name+'/o/'+encodeURIComponent(path)+'?alt=media&token='+downloadToken;
      await fence('publishing');
      const post=await send(base+'/localPosts','POST',eventPayload(ev,url,now),true);
      receipt(post,'name');
      return {state:post.state==='LIVE'?'live':post.state==='REJECTED'?'rejected':'processing',providerName:post.name||'',sourceUrl:'https://drive.google.com/file/d/'+encodeURIComponent(file.id)+'/view',detail:'Google Event post status: '+(post.state||'submitted')};
    },
    reply:async(name,comment)=>{
      if(!name.startsWith(loc+'/reviews/')||!/^accounts\/\d+\/locations\/\d+\/reviews\/[^/]+$/.test(name)) throw new SetupError('Invalid review identity.');
      await fence('reviews');
      return receipt(await send('https://mybusiness.googleapis.com/v4/'+name+'/reply','PUT',{comment},true),'comment');
    },
  };
}
module.exports={api,gpsJpeg};
