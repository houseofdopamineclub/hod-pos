'use strict';
const test = require('node:test'); const assert = require('node:assert');
const ig = require('./instagram');
function memDb(doc) {
  let data = structuredClone(doc);
  const ref = {};
  return { ref, get: () => data, runTransaction: async fn => fn({ get: async () => ({ exists: true, data: () => structuredClone(data) }), set: (_, v) => { data = structuredClone(v); } }) };
}
const base = () => ({ revision: 1, status: 'ready', stories: [{ id: 'a', status: 'approved', assetPath: 'p', type: 'image' }, { id: 'b', status: 'draft', assetPath: 'q' }] });
const ok = calls => async (url, o) => { calls.push(url); return { ok: true, status: 200, json: async () => url.includes('/me?') ? { username: 'hod_club' } : url.endsWith('/me/media') ? { id: '111' } : url.includes('media_publish') ? { id: '999' } : { status_code: 'FINISHED' } }; };
test('publishes only approved stories with confirm and records media id', async () => {
  process.env[ig.TOKEN_ENV] = 'x'; const db = memDb(base()), calls = [];
  await assert.rejects(ig.publish({ db, ref: db.ref, signUrl: async () => 'u', fetchImpl: ok(calls) }, { ids: ['b'], confirm: true, revision: 1 }, 'u'), /approved/);
  await assert.rejects(ig.publish({ db, ref: db.ref, signUrl: async () => 'u', fetchImpl: ok(calls) }, { ids: ['a'], revision: 1 }, 'u'), /Confirm/);
  const r = await ig.publish({ db, ref: db.ref, signUrl: async () => 'u', fetchImpl: ok(calls), sleep: async () => {} }, { ids: ['a'], confirm: true, revision: 1 }, 'u');
  assert.equal(r[0].mediaId, '999'); assert.equal(db.get().stories[0].status, 'published');
  assert.ok(calls.every(c => c.startsWith('https://graph.instagram.com/')));
  await assert.rejects(ig.publish({ db, ref: db.ref, signUrl: async () => 'u', fetchImpl: ok(calls) }, { ids: ['a'], confirm: true, revision: db.get().revision }, 'u'), /approved/);
});
test('ambiguous publish is held, not retried', async () => {
  process.env[ig.TOKEN_ENV] = 'x'; const db = memDb(base()); let n = 0;
  const f = async url => { if (url.includes('media_publish')) { n++; throw new Error('net'); } return { ok: true, status: 200, json: async () => url.includes('/me?') ? { username: 'hod_club' } : url.endsWith('/me/media') ? { id: '1' } : { status_code: 'FINISHED' } }; };
  const r = await ig.publish({ db, ref: db.ref, signUrl: async () => 'u', fetchImpl: f, sleep: async () => {} }, { ids: ['a'], confirm: true, revision: 1 }, 'u');
  assert.equal(r[0].state, 'unknown'); assert.equal(n, 1); assert.equal(db.get().stories[0].status, 'publish_unknown');
});
test('unconfigured token blocks', async () => {
  delete process.env[ig.TOKEN_ENV]; const db = memDb(base());
  await assert.rejects(ig.publish({ db, ref: db.ref }, { ids: ['a'], confirm: true, revision: 1 }), /not configured/);
});
test('wrong account blocks publishing', async () => {
  process.env[ig.TOKEN_ENV] = 'x'; const db = memDb(base());
  const f = async () => ({ ok: true, status: 200, json: async () => ({ username: 'someone_else' }) });
  await assert.rejects(ig.publish({ db, ref: db.ref, signUrl: async () => 'u', fetchImpl: f }, { ids: ['a'], confirm: true, revision: 1 }, 'u'), /different account/);
  assert.equal(db.get().stories[0].status, 'approved');
});
test('expired batches cannot publish and missing final media id is ambiguous', async () => {
  process.env[ig.TOKEN_ENV] = 'x';
  const db = memDb({...base(), date:'2020-01-01'});
  await assert.rejects(ig.publish({db,ref:db.ref,fetchImpl:ok([])}, {ids:['a'],confirm:true,revision:1}), /expired/);
  const f = async url => ({ok:true,status:200,json:async()=>url.endsWith('/me/media')?{id:'1'}:url.includes('media_publish')?{}:{status_code:'FINISHED'}});
  await assert.rejects(ig.publishStory({mediaUrl:'u',fetchImpl:f}),e=>e.ambiguous===true);
  delete process.env[ig.TOKEN_ENV];
});
test('a lost publish response is reconciled without a second publish', async () => {
 process.env[ig.TOKEN_ENV]='x'; let posts=0, state='FINISHED';
 const f=async url=>{
  if(url.includes('media_publish')){posts++;state='PUBLISHED';throw Error('timeout');}
  return {ok:true,status:200,json:async()=>url.endsWith('/me/media')?{id:'123'}:{status_code:state}};
 };
 const out=await ig.publishStory({mediaUrl:'u',fetchImpl:f});
 assert.equal(out.confirmedByContainer,true);assert.equal(posts,1);
 delete process.env[ig.TOKEN_ENV];
});
test('creation failure is safe to retry; saved published container is verified read-only', async()=>{
 process.env[ig.TOKEN_ENV]='x';
 await assert.rejects(ig.publishStory({mediaUrl:'u',fetchImpl:async()=>{throw Error('network');}}),e=>e.ambiguous===false);
 const f=async url=>({ok:true,status:200,json:async()=>url.includes('/me?')?{username:'hod_club'}:{status_code:'PUBLISHED'}});
 assert.equal(await ig.checkOutcome({publish:{containerId:'123'}},f),'posted');
 assert.equal(await ig.checkOutcome({publish:{}},f),'not_posted');
 delete process.env[ig.TOKEN_ENV];
});
