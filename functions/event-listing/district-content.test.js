'use strict';
require('node:test')('District description excludes contact, schedule, prices and redirects', () => {
  const assert = require('node:assert/strict');
  const { description } = require('./district-prepare');
  const text = description({ title: 'NIKITA — LIVE AT HOD', date: '2026-11-21', startTime: '20:00', endTime: '01:00',
    description: 'Featuring: NIKITA (Live)\nDate: Saturday, 21 Nov 2026\nTime: 8 PM onwards\nContact: +91 99999 88888\nBook your guest list at hodclub.in\nSTAG: ₹1499\nInstagram: @hod_club\n#nightlife\nValet parking available.' });
  assert.match(text, /NIKITA/);
  assert.match(text, /Valet parking/);
  assert.doesNotMatch(text, /99999|hodclub\.in|₹|1499|2026|8 PM|@hod|#nightlife/);
});
const test = require('node:test');
const assert = require('node:assert/strict');
const { visibleText } = require('./district-content');
const { contentDefaults } = require('./district-overview');
const { makeClient } = require('./platforms/district-publisher');
test('whitespace and empty rich text do not count as a description', () => {
  for (const value of ['', ' ', '\n\t', '<p><br></p>', '<div>&nbsp;</div>',
    '<span>&#160;&#x200B;</span>', '<!-- ignored -->', '\u200b', '<script>x</script>']) {
    assert.equal(visibleText(value), '');
  }
  assert.equal(visibleText('<p><strong>Live at HOD</strong></p>'), 'Live at HOD');
});
test('owner genre defaults and HOD Instagram fill gaps without replacing other guide fields', () => {
  const event = { components: [{ type: 'event_guide_v2', content: { icon_type_heading_subheading: [
    { type: 'dress_code', value: 'Manual dress code' },
  ] } }] };
  const config = { data: { event_guide_v2: [{ field_id: 'music_genre',
    options: ['bollywood', 'hip_hop', 'electronic'].map(value => ({ value })) }] } };
  const extra = contentDefaults(event, config);
  assert.equal(extra.instagram_link, 'https://www.instagram.com/hod_club/');
  const guide = extra.components[0].content.icon_type_heading_subheading;
  assert.deepEqual(guide.find(v => v.type === 'music_genre').value, ['bollywood', 'hip_hop', 'electronic']);
  assert.equal(guide[0].value, 'Manual dress code');
  assert.deepEqual(contentDefaults({ ...event, ...extra }, config), {});
  assert.throws(() => contentDefaults(event, { data: { event_guide_v2: [] } }), /options changed/);
});
test('save ticket accepts valid data ID without redundant result field; rejects mismatch', async () => {
  const event = { _id: 'a'.repeat(24), brand_id: 'd'.repeat(24), event_state: 'draft', venues: [{ shows: [{ _id: 'b'.repeat(24) }] }] };
  const ticket = { price: 500, sku: 'deterministic', inventory_multiplier: 1 };
  const client = data => makeClient({ session: { api_key: 'test', secret: 'test' },
    fetchImpl: async (url, opts) => {
      if (url.includes('brand/details/')) return { ok: true, json: async () => ({ data: { _id: event.brand_id, convenience_fee_percentage: 0.05 } }) };
      assert.equal(JSON.parse(opts.body).convenience_fee_percentage, 0.05);
      assert.equal(JSON.parse(opts.body).show_id, event.venues[0].shows[0]._id);
      return { ok: true, json: async () => ({ data }) };
    } });
  assert.equal(await client({ _id: 'c'.repeat(24) }).saveTicket(event, ticket), 'c'.repeat(24));
  await assert.rejects(client({ _id: 'c'.repeat(24), show_id: 'wrong' }).saveTicket(event, ticket), /mismatch/);
  await assert.rejects(client({ _id: 'not-an-id' }).saveTicket(event, ticket), /unconfirmed/);
});
test('register replaces whitespace description but preserves meaningful manual HTML', async () => {
  for (const description of [' ', '<p>&nbsp;</p>', '<p>Keep this manual copy</p>']) {
    const e = { _id: 'a'.repeat(24), __v: 1, name: 'HOD', slug: 'hod', event_state: 'draft', description };
    let posted;
    const c = makeClient({ session: { api_key: 'test', secret: 'test' }, fetchImpl: async (_url, opts) => {
      if (opts.method === 'POST') posted = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ result: 'ok', data: e }) };
    } });
    await c.updateDraftDetails(e._id, { brandId: 'b'.repeat(24), city: 'Bangalore',
      description: '<p>Complete verified event description</p>', venue: { restaurantId: '1', name: 'HOD' } });
    assert.equal(posted.description, visibleText(description) ? description : '<p>Complete verified event description</p>');
  }
});
test('ticket rejection exposes only allowlisted validation hints, not raw provider details', async () => {
  const event = { _id: 'a'.repeat(24), brand_id: 'b'.repeat(24), event_state: 'draft',
    business_type: 'dining_experiences', venues: [{ shows: [{ _id: 'c'.repeat(24) }] }] };
  const client = makeClient({ session: { api_key: 'test', secret: 'test' }, fetchImpl: async url =>
    url.includes('brand/details/') ? { ok: true, json: async () => ({ data: {
      _id: event.brand_id, lines_of_business: [{type:'dining_experiences',convenience_fee_percentage:0.025}],
    } }) } : {ok:false,status:400,json:async()=>({message:'convenience_fee_percentage invalid PRIVATE-RESPONSE'})} });
  await assert.rejects(client.saveTicket(event, {price:500}), e =>
    e.status === 400 && /commercial fields/.test(e.message) && !e.message.includes('PRIVATE-RESPONSE'));
});
test('actual provider result-envelope explains incompatible cover business type safely', async () => {
  const event={_id:'a'.repeat(24),brand_id:'b'.repeat(24),event_state:'draft',venues:[{shows:[{_id:'c'.repeat(24)}]}]};
  const client=makeClient({session:{api_key:'test',secret:'test'},fetchImpl:async url=>
    url.includes('brand/details/')?{ok:true,json:async()=>({data:{_id:event.brand_id}})}:
      {ok:false,status:400,json:async()=>({result:'item.services are not applicable for business_type: event',data:{private:'do not expose'}})}});
  await assert.rejects(client.saveTicket(event,{price:500}),e=>e.failedCheck==='ticket_business_type'&&!e.message.includes('do not expose'));
});
test('cover classification conversion only applies to empty drafts',async()=>{
  for(const populated of [false,true]){
    const e={_id:'a'.repeat(24),__v:2,event_state:'draft',business_type:'event',name:'HOD',
      venues:[{shows:[{items_for_sale:[{items:populated?[{_id:'c'.repeat(24)}]:[]}]}]}]};
    let posted;
    const c=makeClient({session:{api_key:'test',secret:'test'},fetchImpl:async(_url,opts)=>{
      if(opts.method==='POST')posted=JSON.parse(opts.body);
      return{ok:true,json:async()=>({result:'ok',data:e})};
    }});
    const run=()=>c.updateDraftDetails(e._id,{useCoverBusiness:true,expectedRevision:2,brandId:'b'.repeat(24),
      city:'Bangalore',description:'HOD show',venue:{restaurantId:'21568665',name:'HOD'}});
    if(populated){await assert.rejects(run(),/empty event draft/);assert.equal(posted,undefined);}
    else{await run();assert.equal(posted.business_type,'dining_experiences');assert.equal(posted.__v,2);}
  }
});
test('authorised replacement SKU remains stable but differs from retired ticket',()=>{
  const {buildTicket}=require('./platforms/district-publisher');
  const input={eventId:'a'.repeat(24),date:'2026-11-18',endTimestamp:1795030200,kind:'couple'};
  assert.notEqual(buildTicket(input).sku,buildTicket({...input,generation:1}).sku);
  assert.equal(buildTicket({...input,generation:1}).sku,buildTicket({...input,generation:1}).sku);
  assert.throws(()=>buildTicket({...input,generation:-1}),/invalid_ticket/);
});
