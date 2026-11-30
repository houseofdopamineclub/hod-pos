'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const c=require('./core'),service=require('./service'),provider=require('./provider');
test('party night sends next morning and owners after at least 24 hours',()=>{
  assert.equal(new Date(c.visitEnd('2026-11-01')).toISOString(),'2026-11-01T20:30:00.000Z');
  assert.equal(new Date(c.ownerDue('2026-11-01')).toISOString(),'2026-11-03T06:30:00.000Z');
  assert.equal(c.ownerDue('2026-11-01')-c.visitEnd('2026-11-01'),34*3600000);
  assert.equal(c.addDays('2026-12-31',1),'2027-01-01');
});
test('suppression, consent, attendance, running visits and cooldown are independent',()=>{
  const row={phone:'9999999999',walletSent:true,attended:true};
  assert.equal(c.eligibility(row,{},100),'');
  for(const [change,expected] of [
    [{walletSent:false},'Wallet'],[{attended:false},'Attendance'],
    [{cancelled:true},'Cancelled'],[{running:true},'running'],[{consent:false},'consent']])
    assert.match(c.eligibility({...row,...change},{},100),new RegExp(expected));
  assert.match(c.eligibility(row,{reviewed:true},100),/guest confirmed/);
  assert.match(c.eligibility(row,{optOut:true},100),/Opted out/);
  assert.match(c.eligibility(row,{lastAttemptAt:100},c.DAY),/cooldown/);
  assert.equal(c.eligibility(row,{lastAttemptAt:100},31*c.DAY),'');
});
test('counts distinguish provider acceptance, actual delivery, pending and failed',()=>{
  assert.deepEqual(c.summarize([
    {status:'accepted',attemptedAt:1},{status:'delivered',attemptedAt:1,sentAt:2,deliveredAt:3,clickedAt:4},
    {status:'failed',attemptedAt:1},{status:'uncertain',attemptedAt:1},{status:'skipped'}
  ]),{attempted:4,sent:1,delivered:1,failed:1,pending:2,clicked:1,skipped:1});
});
test('Google ratings dedupe by review ID and use creation time, not later edits',()=>{
  const rows=[
    {reviewId:'a',starRating:'FIVE',createTime:'2026-11-02T00:00:00Z'},
    {reviewId:'a',starRating:'FIVE',createTime:'2026-11-02T00:00:00Z'},
    {reviewId:'b',starRating:'ONE',createTime:'2026-10-02T00:00:00Z',updateTime:'2026-11-02T00:00:00Z'},
    {reviewId:'c',starRating:'THREE',createTime:'2026-11-02T01:00:00Z'}
  ];
  assert.deepEqual(c.countReviews(rows,Date.parse('2026-11-01'),Date.parse('2026-11-03')),{1:0,2:0,3:1,4:0,5:1,total:2});
});
test('enabled settings require five unique consented owners',()=>{
  const owners=Array.from({length:5},(_,i)=>({phone:'91999999999'+i,consent:true}));
  assert.throws(()=>service.validate({enabled:true,owners,consentConfirmed:false}),/permission/);
  assert.throws(()=>service.validate({enabled:true,owners:owners.slice(1),consentConfirmed:true}),/Five/);
  assert.equal(service.validate({enabled:true,owners,consentConfirmed:true}).owners.length,5);
  assert.throws(()=>service.validate({enabled:true,owners:[...owners.slice(0,4),owners[0]],consentConfirmed:true}),/distinct/);
});
test('only exact approved utility templates enable delivery',()=>{
  const r={guest:{status:'APPROVED',category:'UTILITY'},owner:{status:'APPROVED',category:'UTILITY'}};
  assert.equal(provider.approved(r),true);
  assert.equal(provider.approved({...r,guest:{status:'APPROVED',category:'MARKETING'}}),false);
  assert.equal(provider.approved({...r,guest:{status:'CONTENT_MISMATCH',category:'UTILITY'}}),false);
  const defs=provider.templates();
  assert.equal(defs[0].components[1].buttons[0].text,'Rate us on Google');
  assert.equal(defs[0].components[1].buttons[1].text,'Already reviewed');
});
test('owner report contains exact selected fields, no invented WhatsApp attribution',()=>{
  const report=c.report('2026-11-01',{total:54,5:21,4:30,3:2,2:0,1:1},c.ownerDue('2026-11-01'));
  assert.match(report.text,/5-star: 21/);assert.match(report.text,/New Google reviews during the reporting period: 54/);
  assert.doesNotMatch(report.text,/collected via WhatsApp|may include guests/);
});
function memory() {
  const data=new Map();
  const db={
    doc(path){return {id:path.split('/').at(-1),path,
      async get(){return {exists:data.has(path),data:()=>data.get(path)};},
      async set(value,opts){data.set(path,opts?.merge?{...data.get(path),...value}:value);}
    };},
    async runTransaction(fn){return fn({get:ref=>ref.get(),set:(ref,value,opts)=>{data.set(ref.path,opts?.merge?{...data.get(ref.path),...value}:value);}});}
  };
  return {db,data};
}
test('duplicate send is fenced and uncertain outcomes are never queued automatically',async()=>{
  const {db,data}=memory(),ref=db.doc('guest_review_requests/test');
  data.set(service.CONFIG,{enabled:true});
  data.set(ref.path,{status:'queued',phone:'919999999999',name:'Guest',night:'2026-11-01',walletSent:true,attended:true,token:'x'});
  const original=provider.send;let calls=0;
  provider.send=async()=>{calls++;const e=new Error('Uncertain');e.uncertain=true;throw e;};
  try{await service.sendOne(db,ref,{},100);await service.sendOne(db,ref,{},200);}
  finally{provider.send=original;}
  assert.equal(calls,1);assert.equal(data.get(ref.path).status,'uncertain');assert.equal(data.get(ref.path).retryable,false);
});
test('opt-out between queueing and sending prevents provider calls',async()=>{
  const {db,data}=memory(),ref=db.doc('guest_review_requests/test');
  data.set(service.CONFIG,{enabled:true});
  data.set(service.PEOPLE+'/'+c.hash('919999999999'),{optOut:true});
  data.set(ref.path,{status:'queued',phone:'919999999999',walletSent:true,attended:true});
  await service.sendOne(db,ref,{},100);
  assert.equal(data.get(ref.path).status,'skipped');
});
test('already-reviewed replies persist permanent suppression and STOP remains available to global handler',async()=>{
  const {db,data}=memory();const prior=process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  process.env.META_WHATSAPP_PHONE_NUMBER_ID='123';
  try {
    const consumed=await service.webhook(db,{entry:[{changes:[{value:{metadata:{phone_number_id:'123'},messages:[
      {id:'a',from:'919999999999',button:{payload:'HOD_REVIEWED'}},
      {id:'b',from:'919999999998',text:{body:'STOP'}}]}}]}]});
    assert.equal(consumed.has('a'),true);assert.equal(consumed.has('b'),false);
    assert.equal(data.get(service.PEOPLE+'/'+c.hash('919999999999')).reviewed,true);
    assert.equal(data.get(service.PEOPLE+'/'+c.hash('919999999998')).optOut,true);
  }finally{if(prior===undefined)delete process.env.META_WHATSAPP_PHONE_NUMBER_ID;else process.env.META_WHATSAPP_PHONE_NUMBER_ID=prior;}
});
test('an early delivery webhook survives the provider response and later sent updates cannot downgrade delivery',async()=>{
  const {db,data}=memory(),ref=db.doc('guest_review_requests/test');
  const prior=process.env.META_WHATSAPP_PHONE_NUMBER_ID,original=provider.send;
  process.env.META_WHATSAPP_PHONE_NUMBER_ID='123';
  data.set(service.CONFIG,{enabled:true});
  data.set(ref.path,{status:'queued',phone:'919999999999',walletSent:true,attended:true,name:'Guest',night:'2026-11-01',token:'x'});
  const body=status=>({entry:[{changes:[{value:{metadata:{phone_number_id:'123'},statuses:[
    {id:'meta1',status,timestamp:'1800000000',biz_opaque_callback_data:'hodreview:test'}]}}]}]});
  provider.send=async()=>{await service.webhook(db,body('delivered'));return 'meta1';};
  try{
    await service.sendOne(db,ref,{},100);
    assert.equal(data.get(ref.path).status,'delivered');
    await service.webhook(db,body('sent'));
    assert.equal(data.get(ref.path).status,'delivered');
    assert.ok(data.get(ref.path).deliveredAt);
  }finally{
    provider.send=original;
    if(prior===undefined)delete process.env.META_WHATSAPP_PHONE_NUMBER_ID;else process.env.META_WHATSAPP_PHONE_NUMBER_ID=prior;
  }
});
