'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const c=require('./core');
function harness() {
  const data=new Map(),db={doc(path){return {path,async get(){return {data:()=>data.get(path)};},
    async set(v,o){data.set(path,o?.merge?{...data.get(path),...v}:v);}};},
    async runTransaction(fn){return fn({get:r=>r.get(),set:(r,v,o)=>data.set(r.path,o?.merge?{...data.get(r.path),...v}:v)});}};
  let token={uid:'owner',staffId:'owner',authVersion:2,boss:true};
  const chain={runWith(){return this;},https:{onRequest:f=>f},
    pubsub:{schedule:()=>({timeZone:()=>({onRun:f=>f})})}};
  const exports={};
  vm.runInNewContext(fs.readFileSync(require.resolve('./handler'),'utf8'),{exports,
    require:name=>name==='firebase-functions'?{region:()=>chain}:name==='firebase-admin'?{
      auth:()=>({verifyIdToken:async()=>token}),firestore:()=>db}:require(name),
    Date,Math,Number,String,Set,Promise,console});
  return {api:exports.__test,db,data,setToken:v=>{token=v;}};
}
function response() {
  return {statusCode:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(n){this.statusCode=n;return this;},
    sendStatus(n){this.statusCode=n;return this;},json(v){this.body=v;return this;},
    type(v){this.mime=v;return this;},send(v){this.body=v;return this;},
    redirect(n,url){this.statusCode=n;this.location=url;return this;}};
}
test('review administration requires an active version-matching Boss roster record',async()=>{
  const {api,db,data,setToken}=harness(),req={headers:{authorization:'Bearer test'}};
  data.set('posStaff/owner',{active:true,authVersion:2,roles:['admin']});
  assert.equal(await api.boss(req,db),true);
  data.set('posStaff/owner',{active:false,authVersion:2,roles:['admin']});
  assert.equal(await api.boss(req,db),false);
  data.set('posStaff/owner',{active:true,authVersion:1,roles:['admin']});
  assert.equal(await api.boss(req,db),false);
  setToken({uid:'owner',staffId:'other',authVersion:2,boss:true});
  assert.equal(await api.boss(req,db),false);
  assert.equal(await api.boss({headers:{}},db),false);
});
test('cross-origin and unauthenticated requests cannot read guest data',async()=>{
  const {api}=harness();
  const denied=response();
  await api.adminHandler({method:'POST',headers:{origin:'https://other.example'},body:{action:'status'}},denied);
  assert.equal(denied.statusCode,403);
  const anonymous=response();
  await api.adminHandler({method:'POST',headers:{origin:'https://pos.hodclub.in'},body:{action:'status'}},anonymous);
  assert.equal(anonymous.statusCode,403);
});
test('preview GET does not count; Continue POST counts once and redirects only to the fixed Google URL',async()=>{
  const {api,data}=harness(),token='a'.repeat(32);
  data.set('guest_review_links/'+c.hash(token),{requestId:'night_person',expiresAt:Date.now()+100000});
  data.set('guest_review_requests/night_person',{name:'Guest'});
  const get=response();
  await api.linkHandler({method:'GET',query:{t:token}},get);
  assert.match(get.body,/Continue to Google/);
  assert.equal(data.get('guest_review_requests/night_person').clickedAt,undefined);
  const post=response();
  await api.linkHandler({method:'POST',query:{t:token}},post);
  assert.equal(post.statusCode,303);assert.equal(post.location,c.GOOGLE_URL);
  const first=data.get('guest_review_requests/night_person').clickedAt;
  await api.linkHandler({method:'POST',query:{t:token}},response());
  assert.equal(data.get('guest_review_requests/night_person').clickedAt,first);
  const invalid=response();
  await api.linkHandler({method:'GET',query:{t:'bad'}},invalid);
  assert.equal(invalid.statusCode,404);
});
