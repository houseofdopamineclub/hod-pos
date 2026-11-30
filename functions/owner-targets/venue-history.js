'use strict';
const c = require('./core');
async function readRange(db, from, to) {
  if (!c.validNight(from) || !c.validNight(to) || from > to ||
      from < '2026-09-01' || (Date.parse(to)-Date.parse(from))/86400000 > 92)
    throw new Error('invalid_history_range');
  const state = (await db.doc('private_config/owner_target_archive_import').get()).data();
  if (state?.status !== 'complete') throw new Error('history_restore_pending');
  const dates=[];
  for(let n=from;n<=to;n=c.shift(n,1))dates.push(n);
  const snapshots=await db.getAll(...dates.map(n=>db.doc(`owner_target_archive_nights/${n}`)));
  const nights={},missing=[];
  snapshots.forEach((snapshot,i)=>{
    const value=snapshot.data();
    if (!value) {missing.push(dates[i]);return;}
    if(value.sourceSha256!==state.sha256||!['unredeemedPaise','redeemedPaise','loadedPaise'].every(k=>Number.isSafeInteger(value[k])&&value[k]>=0))
      throw new Error('history_integrity_failed');
    nights[dates[i]]={unredeemed:value.unredeemedPaise,redeemed:value.redeemedPaise,loaded:value.loadedPaise};
  });
  return {ok:true,nights,missing,coverage:'non-table-wallet-archive'};
}
module.exports={readRange};
