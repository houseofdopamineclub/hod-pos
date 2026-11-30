'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),p=require('./pricing');
test('migrates legacy groups without resetting owner values',()=>{
  const migrated=p.settings({bmsPrices:{monThu:{stag:600,couple:1100}}});
  assert.equal(migrated.monday.stag,600);assert.equal(migrated.thursday.couple,1100);
  assert.equal(migrated.saturday.stag,1499);
});
test('each day edits independently and is selected by event date',()=>{
  const dayPrices=p.defaults();dayPrices.monday={stag:700,couple:1200};
  assert.equal(p.forDate({dayPrices},'2026-11-16').stag,700);
  assert.equal(p.forDate({dayPrices},'2026-11-17').stag,500);
  assert.equal(p.forDate({dayPrices},'2026-11-15').couple,1499);
  assert.throws(()=>p.forDate({},'2026-11-31'));
  assert.throws(()=>p.validate({dayPrices:{monday:{stag:1,couple:2}}}));
});
test('HighApe and SortMyScene receive the same saved STAG and COUPLE amounts',()=>{
  const listing={date:'2026-11-16',title:'Live at HOD',description:'Live music',ticketPrices:{stag:700,couple:1200}};
  const highape=require('./platforms/highape').buildPayload(listing,{coverUrl:'https://example.com/a.jpg',artists:[],status:'in_review'});
  assert.equal(highape.phases[0].tickets[0].price,700);
  assert.equal(highape.phases[0].tickets[1].price,1200);
  const sms=require('./platforms/sortmyscene').buildPayload(listing,{square:Buffer.from('poster')}, {test:true});
  const serialized=JSON.stringify(sms);
  assert.match(serialized,/"ticket_price":700/);assert.match(serialized,/"ticket_price":1200/);
});
test('District ticket creation uses the selected day snapshot instead of hard-coded weekday rates',()=>{
  const p=require('./platforms/district-publisher');
  const ticket=p.buildTicket({eventId:'6af433010f475e4db6f63c4c',date:'2026-11-16',kind:'couple',endTimestamp:1800000000,ticketPrices:{stag:700,couple:1200}});
  assert.equal(ticket.price,1200);assert.equal(ticket.services[0].price,1200);assert.equal(ticket.inventory_multiplier,2);
});
test('unsupported paid account paths fail before any provider event mutation',async()=>{
  const listing={date:'2026-11-16',ticketPrices:{stag:700,couple:1200}};
  const fail=()=>{throw new Error('Provider should not be called');};
  await assert.rejects(require('./platforms/eventbrite').createEvent(fail,listing,{}),/INR/);
  await assert.rejects(require('./platforms/skillbox').createEvent({call:fail},listing,{}),/paid-event setup/);
});
