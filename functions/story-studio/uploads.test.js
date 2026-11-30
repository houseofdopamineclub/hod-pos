const test = require('node:test'), assert = require('node:assert/strict');
const {begin,finish}=require('./uploads');
test('upload requires a recent Drive refresh before any bucket call',async()=>{
  const db={doc:()=>({get:async()=>({data:()=>({scannedAt:1})})})};
  await assert.rejects(begin(db,{}, {},'boss'),/Refresh Drive/);
});
test('upload finish rejects another owner before reading media',async()=>{
  const db={doc:()=>({get:async()=>({data:()=>({uid:'other',createdAt:Date.now()})})})};
  await assert.rejects(finish(db,{},'a'.repeat(36),'boss'),/another user/);
});
