'use strict';
const c = require('./core');
// Source reads are bounded and must all succeed before dispatch. Never treat a
// partially cached/failed source as an empty night.
async function recipients(db,night) {
  const out=new Map();
  for (const collection of ['covers','tableReservations','tableHistory']) {
    const snap=await db.collection(collection).where('date','==',night).limit(2001).get();
    if(snap.size>2000)throw new Error('Night exceeds safe recipient limit');
    for(const doc of snap.docs) {
      const r=doc.data(), phone=c.phone(r.phoneDisplay || (r.phoneCC ? String(r.phoneCC)+String(r.phone || '') : r.phone || r.customerPhone));
      if(!phone)continue;
      const status=String(r.status || '').toLowerCase();
      const cancelled=['cancelled','canceled','no_show','noshow'].includes(status);
      const table=collection!=='covers';
      const attended=table ? !!(r.checkedIn || r.actualArrivalTime || r.checkedInAt || r.arrivedAt || r.paidAt || r.settledAt || r.tabRounds?.length)
        : !!(r.activatedAt || r.checkedIn || r.coverUsed>0 || r.directPaidTotal>0);
      const running=table && collection!=='tableHistory' && !cancelled && !r.paidAt && !r.paymentMode && !r.settledAt && !r.releasedAt && !['settled','released','completed','closed'].includes(status);
      const refs=[doc.id,r.bookingRef,r.ref,r.reservationId,r.walletToken,r.walletRef].filter(v=>typeof v==='string' && v.length<250 && !v.includes('/'));
      let walletSent=!!r.reviewWalletSentAt || ['sent_template','sent_text'].includes(r.notificationStatus);
      for(const ref of new Set(refs)) {
        const receipt=await db.doc('bookingNotificationClaims/'+c.hash(ref+'|whatsapp')).get();
        if(receipt.data()?.status==='sent') walletSent=true;
      }
      // A table's matching cover may hold the actual WhatsApp receipt.
      for(const ref of new Set(refs)) {
        if(table) {
          const cover=(await db.doc('covers/'+ref).get()).data();
          if(['sent_template','sent_text'].includes(cover?.notificationStatus))walletSent=true;
        }
      }
      const row={phone,name:String(r.name || r.customerName || 'Guest').slice(0,60),night,
        attended,cancelled,running,walletSent,consent:r.whatsappOptOut===true?false:undefined};
      if(row.consent===undefined)delete row.consent;
      const previous=out.get(phone);
      if(!previous)out.set(phone,row);
      else out.set(phone,{...previous,attended:previous.attended||attended,
        walletSent:previous.walletSent||walletSent,running:previous.running||running,
        cancelled:previous.cancelled&&cancelled,
        ...(row.consent===false?{consent:false}:{})});
    }
  }
  return [...out.values()];
}
module.exports={recipients};
