'use strict';
const CONTACT='Please call or WhatsApp us at 96864 44906 with more details about the issue, your booking ID (if available), booking name, date and time of visit, and the phone number used for the booking. Please share these details privately, not here. Our team will review this and get back to you.';
function compose(review,result,eventStart,now=Date.now()){
 if(!['complaint','positive','neutral'].includes(result?.tone)||typeof result.reply!=='string')throw Error('AI reply did not pass validation; no reply posted.');
 const body=result.reply.trim();
 if(body.length<10||body.length>700||/https?:|www\.|[\w.+-]+@[\w.-]+\.\w+|(?:\d[\s()+.-]*){7,}|\b(refund|discount|voucher|coupon|complimentary|guarantee)\b|this weekend|upcoming|next weekend|booking details|phone number/i.test(body))
  throw Error('AI reply did not pass validation; no reply posted.');
 const complaint=['ONE','TWO','THREE'].includes(review.starRating)||result.tone==='complaint';
 if(complaint)return (/sorry|apolog|regret/i.test(body)?body:"We're sorry your experience fell short. "+body)+'\n\n'+CONTACT;
 if(result.tone==='positive')return body+'\n\n'+(Number.isFinite(eventStart)&&eventStart>now?
  "We have an event coming up this weekend that we think you'd enjoy, and we'd love to host you again!":
  "We'd love to host you again!");
 return body;
}
function eventTime(ev){
 if(ev.published!==true||ev.cancelled===true||/cancel/i.test(ev.status||''))return null;
 const m=String(ev.time||'').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
 if(!m||+m[2]>59||(m[3]?(+m[1]<1||+m[1]>12):+m[1]>23))return null;
 let h=+m[1];if(m[3])h=h%12+(/pm/i.test(m[3])?12:0);
 const at=Date.parse(`${ev.date}T${String(h).padStart(2,'0')}:${m[2]}:00+05:30`);
 return Number.isFinite(at)?at:null;
}
async function weekendEvent(db,now){
 const d=new Date(now+19800000),dow=d.getUTCDay();
 const start=new Date(d);start.setUTCDate(d.getUTCDate()+(dow>=5||dow===0?0:5-dow));
 const end=new Date(start);end.setUTCDate(start.getUTCDate()+(7-start.getUTCDay())%7);
 const rows=await db.collection('events').where('date','>=',start.toISOString().slice(0,10)).where('date','<=',end.toISOString().slice(0,10)).limit(30).get();
 const times=rows.docs.map(doc=>eventTime(doc.data())).filter(t=>t!==null&&t>now);
 return times.length?Math.max(...times):null;
}
module.exports={compose,weekendEvent,eventTime,CONTACT};
