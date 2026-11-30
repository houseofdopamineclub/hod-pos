const test=require('node:test'),assert=require('node:assert/strict'),c=require('./core'),rv=require('./revisions');
test('ambiguous Instagram posts cannot be changed or restored',()=>{
 const b={revision:1,stories:[{id:'s',status:'publish_unknown',original:{title:'a'}}]};
 assert.throws(()=>rv.applyRequest(b,{id:'s',revision:1,note:'change'},'boss',{edits:{title:'new'}}),/unpublished/);
 assert.throws(()=>rv.restore(b,{id:'s',revision:1}),/unconfirmed/);
});
test('dated promo filenames are not undated montage material',()=>{
 const files=[{id:'a',mimeType:'video/mp4',name:'Nov 7th vdj Shaan',path:'YouTube source footage'},
 {id:'b',mimeType:'video/mp4',name:'Promo reel.mp4',path:'YouTube source footage'}];
 assert.equal(c.selectMontage(files,{rightsConfirmed:true}).items.length,0);
});
test('Boss can configure additional opted-in reviewers, with strict number validation',()=>{
 assert.equal(c.settings({reviewers:[{phone:'919000000001',consent:true}]}).reviewers.length,1);
 assert.throws(()=>c.settings({reviewers:[{phone:'invalid',consent:true}]}),/country code/);
});
test('embedded promo audio is encoded; archive video stays muted',()=>{
 const render=require('./render');
 const promo=render.videoArgs('input','overlay','output',{audio:'original'});
 assert.ok(promo.includes('0:a?'));assert.ok(!promo.includes('-an'));
 assert.ok(render.videoArgs('input','overlay','output',{audio:'none'}).includes('-an'));
});
