'use strict';
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const execute=promisify(execFile);
const {SetupError}=require('./core');
function inspect(stderr){
  const duration=stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  const video=stderr.split('\n').find(s=>s.includes('Video:'))||'';
  const dimensions=video.match(/(?:,\s*)(\d{2,5})x(\d{2,5})(?:\s|,|\[)/);
  if(!duration||!dimensions)throw new SetupError('Video duration or dimensions could not be verified.');
  const seconds=+duration[1]*3600 + +duration[2]*60 + +duration[3];
  if(seconds<=0||seconds>30.05)throw new SetupError('Google Business videos must be at most 30 seconds. Upload a shorter clip.');
  if(Math.min(+dimensions[1],+dimensions[2])<720)throw new SetupError('Use a video at least 720 pixels on its shorter side.');
  if(!/Video:\s*h264\b/.test(video))throw new SetupError('Use an H.264 MP4/MOV video; other codecs are not automatically converted.');
  return {seconds,width:+dimensions[1],height:+dimensions[2]};
}
function isoLocation(coords){
  const {latitude:a,longitude:b}=coords;
  if(!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a)>90||Math.abs(b)>180)throw new SetupError('Confirm HOD coordinates before video posting.');
  const v=(n,d)=>(n<0?'-':'+')+Math.abs(n).toFixed(6).padStart(d+7,'0');
  return v(a,2)+v(b,3)+'/';
}
async function prepareVideo(fetchImpl,token,file,coords,binaryOverride){
  const response=await fetchImpl('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(file.id)+'?alt=media&supportsAllDrives=true',
    {headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(45000)});
  if(!response.ok)throw new SetupError('Could not download video from Drive.');
  const MAX=75*1024*1024;
  if(Number(response.headers.get('content-length'))>MAX)throw new SetupError('Google Business video exceeds 75 MB.');
  let size=0;const chunks=[];
  for await(const c of response.body){size+=c.length;if(size>MAX)throw new SetupError('Google Business video exceeds 75 MB.');chunks.push(c);}
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'hod-gbp-video-'));
  try{
    const input=path.join(dir,'input'),output=path.join(dir,'output.mp4'),binary=binaryOverride||require('ffmpeg-static');
    await fs.writeFile(input,Buffer.concat(chunks));
    let diagnostic='';
    try{const r=await execute(binary,['-hide_banner','-i',input],{timeout:15000,maxBuffer:1024*1024});diagnostic=r.stderr;}
    catch(e){if(e.killed)throw new SetupError('Video inspection timed out.');diagnostic=e.stderr||'';}
    inspect(diagnostic);
    const location=isoLocation(coords);
    await execute(binary,['-nostdin','-y','-i',input,'-map','0:v:0','-map','0:a:0?','-c:v','copy','-c:a','aac',
      '-metadata','location='+location,'-metadata','location-eng='+location,'-movflags','use_metadata_tags+faststart',output],
      {timeout:45000,maxBuffer:1024*1024}).catch(()=>{throw new SetupError('Video preparation failed. Use an H.264 MP4/MOV clip.');});
    const bytes=await fs.readFile(output);
    if(bytes.length>MAX)throw new SetupError('Prepared video exceeds 75 MB.');
    if(!bytes.includes(Buffer.from(location)))throw new SetupError('Video venue-location metadata could not be verified.');
    return bytes;
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
module.exports={prepareVideo,inspect,isoLocation};
