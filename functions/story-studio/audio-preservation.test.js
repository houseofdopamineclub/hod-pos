const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process'),sharp=require('sharp'),render=require('./render');
test('rendered dated promo retains its embedded audio stream',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'hod-audio-'));
 try{
  const ffmpeg=process.env.STORY_FFMPEG_PATH||require('ffmpeg-static');
  const input=path.join(dir,'source.mp4'),overlay=path.join(dir,'overlay.png'),out=path.join(dir,'story.mp4');
  const made=spawnSync(ffmpeg,['-y','-f','lavfi','-i','color=c=red:s=320x240:r=30','-f','lavfi','-i','sine=frequency=440:sample_rate=44100','-t','1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',input]);
  assert.equal(made.status,0);
  await sharp({create:{width:1080,height:1920,channels:4,background:'#00000000'}}).png().toFile(overlay);
  await render.command(ffmpeg,render.videoArgs(input,overlay,out,{audio:'original'}));
  const info=spawnSync(ffmpeg,['-i',out],{encoding:'utf8'}).stderr;
  assert.match(info,/Audio: aac/);assert.match(info,/1080x1920/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
