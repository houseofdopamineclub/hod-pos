'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const publish = require('./publish');
const { buildAdSet, buildPostCreatives, buildCampaign, welcomeMessage, dateLabel } = publish.__test;

const EVENT = {
  eventId: 'nov7', title: 'Slay Squad Saturday', date: '2026-11-07', status: 'ready', budget: 3000, reelBudget: 2000, reelDays: ['fri', 'sat', 'sun'],
  start: '2026-11-04T00:00:00+05:30', end: '2026-11-07T22:00:00+05:30',
  ads: [{ kind: 'post', feed: { source: 'drive', fileId: 'feedfile', name: '1 1.jpg' }, story: { fileId: 'storyfile', name: 'INSTA STORY.jpg' } },
    { kind: 'reel', reel: { fileId: 'reelfile', name: 'reel.mp4', mimeType: 'video/mp4' } }],
};
const NOW = Date.parse('2026-10-23T01:00:00+05:30');

function fakeGraph({ failAt } = {}) {
  const calls = [];
  let n = 0;
  return {
    calls,
    async post(path, params) {
      calls.push(['POST', path, params]);
      if (failAt && path.endsWith(failAt)) throw new Error('Meta says no');
      if (path.endsWith('/adimages')) return { images: { x: { hash: 'h' + (++n) } } };
      return { id: String(1000 + (++n)) };
    },
    async postVideo(path) { calls.push(['VIDEO', path]); return { id: '9001' }; },
    async get(path, params) {
      calls.push(['GET', path, params]);
      if (path.endsWith('/previews')) return { data: [{ body: '<iframe>' }] };
      if (path === 'search') return { data: [{ key: '484124601441831', name: 'House of Dopamine - HOD', type: 'place' }] };
      return { status: { video_status: 'ready' } };
    },
    async del(id) { calls.push(['DELETE', id]); return { success: true }; },
  };
}
const deps = graph => ({
  graph, now: () => NOW, sleep: async () => {},
  downloadDrive: async id => new Uint8Array([1, 2, 3, id.length]),
  downloadUrl: async () => new Uint8Array([1]),
});

test('parts are built PAUSED, tagged, Sales + chat-optimised, 21+ within 21 km', () => {
  const c = buildCampaign(EVENT);
  assert.equal(c.status, 'PAUSED');
  assert.equal(c.objective, 'OUTCOME_SALES');
  assert.ok(c.name.startsWith('HOD ADS'));
  const reelSet = buildAdSet(EVENT, '1', NOW, undefined, { kind: 'reel', budget: 2000, days: ['fri', 'sat', 'sun'] });
  assert.equal(reelSet.lifetime_budget, 200000);
  assert.deepEqual(reelSet.pacing_type, ['day_parting']);
  assert.deepEqual(reelSet.adset_schedule[0].days, [0, 5, 6]);
  const everyDay = buildAdSet(EVENT, '1', NOW, undefined, { kind: 'reel', budget: 2000, days: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] });
  assert.equal(everyDay.adset_schedule, undefined);
  const a = buildAdSet(EVENT, '1', NOW);
  assert.equal(a.status, 'PAUSED');
  assert.equal(a.lifetime_budget, 300000);
  assert.deepEqual(a.promoted_object, { page_id: '484124601441831', whatsapp_phone_number: '+919686444906' });
  assert.equal(a.optimization_goal, 'CONVERSATIONS');
  assert.equal(a.destination_type, 'MESSAGING_INSTAGRAM_DIRECT_WHATSAPP');
  assert.deepEqual(a.ad_set_goal, { type: 0 });
  assert.equal(buildAdSet(EVENT, '1', NOW, undefined, { sales: false }).ad_set_goal, undefined);
  assert.equal(a.targeting.publisher_platforms, undefined); // Advantage+ placements, like the owner's demo
  assert.equal(a.targeting.targeting_automation.advantage_audience, 1);
  assert.equal(a.targeting.age_min, 21);
  assert.equal(a.targeting.geo_locations.custom_locations[0].radius, 21);
  assert.equal(a.end_time, Date.parse(EVENT.end) / 1000);
});

test('ad set never starts in the past and refuses a finished window', () => {
  const late = Date.parse('2026-11-05T00:00:00+05:30');
  assert.equal(buildAdSet(EVENT, '1', late).start_time, late / 1000 + 900);
  assert.throws(() => buildAdSet(EVENT, '1', Date.parse(EVENT.end)), /too short/);
});

test('post creative copies the owner demo: square poster, IG DM + WhatsApp, click-to-message, AI extras first', () => {
  const list = buildPostCreatives(EVENT, 'FEED');
  assert.deepEqual(list.map(c => c.variant), ['welcome-ai', 'welcome', 'plain-ai', 'plain']);
  for (const c of list) {
    assert.equal(c.params.object_story_spec.link_data.image_hash, 'FEED');
    assert.equal(c.params.asset_feed_spec.optimization_type, 'DOF_MESSAGING_DESTINATION');
    assert.equal(c.params.asset_feed_spec.additional_data.is_click_to_message, true);
    assert.deepEqual(c.params.asset_feed_spec.call_to_actions.map(x => x.value.app_destination), ['WHATSAPP', 'INSTAGRAM_DIRECT']);
    assert.equal(c.params.asset_feed_spec.images, undefined);
  }
  const ai = list[0].params.degrees_of_freedom_spec.creative_features_spec;
  for (const k of ['cv_transformation', 'image_animation', 'image_brightness_and_contrast', 'image_touchups', 'inline_comment', 'audio', 'adapt_to_placement', 'multi_photo_to_video']) assert.equal(ai[k].enroll_status, 'OPT_IN');
  for (const off of ['standard_enhancements', 'add_text_overlay', 'text_optimizations', 'enhance_cta']) assert.equal(ai[off], undefined);
  assert.deepEqual(list[0].params.contextual_multi_ads, { enroll_status: 'OPT_IN' });
  assert.equal(list[1].params.degrees_of_freedom_spec, undefined);
});

test('publish creates separate POST and REEL ad sets with their own budgets, then switches on last', async () => {
  const graph = fakeGraph();
  const out = await publish.publishEvent(EVENT, deps(graph));
  assert.deepEqual(out.ads.map(a => a.kind), ['post', 'reel']);
  const adsets = graph.calls.filter(c => c[0] === 'POST' && c[1].endsWith('/adsets')).map(c => c[2]);
  assert.deepEqual(adsets.map(a => [a.lifetime_budget, a.status]), [[300000, 'PAUSED'], [200000, 'PAUSED']]);
  assert.equal(adsets[0].adset_schedule, undefined);
  assert.deepEqual(adsets[1].adset_schedule[0].days, [0, 5, 6]);
  const ads = graph.calls.filter(c => c[1].endsWith('/ads'));
  assert.ok(ads.every(c => c[2].status === 'ACTIVE'));
  const switches = graph.calls.filter(c => c[0] === 'POST' && c[2] && c[2].status === 'ACTIVE' && !c[1].includes('/'));
  assert.deepEqual(switches.map(c => c[1]), [out.adsetId, out.reelAdsetId, out.campaignId]);
  assert.equal(graph.calls[graph.calls.length - 1][1], out.campaignId);
  assert.ok(!graph.calls.some(c => c[0] === 'DELETE'));
  // Images upload before any campaign exists.
  const firstCampaign = graph.calls.findIndex(c => c[1].endsWith('/campaigns'));
  assert.ok(graph.calls.slice(0, firstCampaign).every(c => c[1].endsWith('/adimages')));
});

test('a failure after the campaign exists deletes it; a reel failure is only a warning', async () => {
  const graph = fakeGraph({ failAt: '/adsets' });
  await assert.rejects(publish.publishEvent(EVENT, deps(graph)), e => e.step === 'adset');
  assert.ok(graph.calls.some(c => c[0] === 'DELETE'));

  const reelFail = fakeGraph();
  reelFail.postVideo = async () => { throw new Error('video too long'); };
  const out = await publish.publishEvent(EVENT, deps(reelFail));
  assert.deepEqual(out.ads.map(a => a.kind), ['post']);
  assert.equal(out.reelAdsetId, null);
  assert.match(out.warnings[0], /video too long/);

  const noReelBudget = fakeGraph();
  const o2 = await publish.publishEvent({ ...EVENT, reelBudget: 0 }, deps(noReelBudget));
  assert.deepEqual(o2.ads.map(a => a.kind), ['post']);
  assert.ok(!noReelBudget.calls.some(c => c[0] === 'VIDEO'));
});

test('events that are not ready are refused before touching Meta', async () => {
  const graph = fakeGraph();
  await assert.rejects(publish.publishEvent({ ...EVENT, status: 'no_budget' }, deps(graph)), /not ready/);
  assert.equal(graph.calls.length, 0);
});

test('graph client sends the token only in the header and JSON-encodes objects', async () => {
  const seen = [];
  const graph = publish.makeGraph('EAAsecrettoken1234567890', async (url, init) => {
    seen.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ id: '1' }) };
  });
  await graph.post('act_1/campaigns', { name: 'x', special_ad_categories: [], is_adset_budget_sharing_enabled: false });
  const body = seen[0].init.body;
  assert.equal(body.get('special_ad_categories'), '[]');
  assert.equal(body.get('is_adset_budget_sharing_enabled'), 'false');
  assert.ok(!seen[0].url.includes('EAAsecret'));
  assert.equal(seen[0].init.headers.Authorization, 'Bearer EAAsecrettoken1234567890');
  const failing = publish.makeGraph('t'.repeat(30), async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 100, message: 'Invalid parameter', error_user_title: 'Bad start', error_user_msg: 'Start must be future' } }) }));
  await assert.rejects(failing.post('x', {}), e => e.message === 'Bad start: Start must be future' && e.metaCode === 100);
});

test('ad set targets the "House of Dopamine - HOD" place with 21 km, ads track the website pixel only', async () => {
  const graph = fakeGraph();
  await publish.publishEvent(EVENT, deps(graph));
  const adset = graph.calls.find(c => c[0] === 'POST' && c[1].endsWith('/adsets'))[2];
  assert.deepEqual(adset.targeting.geo_locations.places, [{ key: '484124601441831', radius: 21, distance_unit: 'kilometer' }]);
  assert.equal(adset.targeting.geo_locations.custom_locations, undefined);
  const ad = graph.calls.find(c => c[1].endsWith('/ads'))[2];
  assert.deepEqual(ad.tracking_specs, [{ 'action.type': ['offsite_conversion'], fb_pixel: ['1533489350622092'] }]);
  assert.ok(!JSON.stringify(graph.calls).includes('app_custom_event'));
});

test('place lookup failure falls back to a pin with a warning; pixel refusal still creates the ad', async () => {
  const graph = fakeGraph();
  graph.get = async (path, params) => (path.endsWith('/previews') ? { data: [{ body: 'x' }] } : path === 'search' ? { data: [] } : path === '484124601441831' ? { location: { latitude: 12.93, longitude: 77.62 } } : { status: { video_status: 'ready' } });
  const realPost = graph.post;
  graph.post = async (path, params) => {
    if (path.endsWith('/ads') && params.tracking_specs) throw new Error('Invalid pixel');
    return realPost(path, params);
  };
  const out = await publish.publishEvent(EVENT, deps(graph));
  const adset = graph.calls.find(c => c[0] === 'POST' && c[1].endsWith('/adsets'))[2];
  assert.equal(adset.targeting.geo_locations.custom_locations[0].latitude, 12.93);
  assert.ok(out.warnings.some(w => /Page map pin/.test(w)));
  assert.ok(out.warnings.some(w => /Website pixel could not/.test(w)));
  assert.deepEqual(out.ads.map(a => a.kind), ['post', 'reel']);
});

test('venue place is copied from an existing manual ad set and saved for later months', async () => {
  const graph = fakeGraph();
  graph.get = async (path, params) => {
    if (path.endsWith('/adsets')) return { data: [
      { name: 'x', targeting: { geo_locations: { custom_locations: [{ latitude: 1, longitude: 2 }] } } },
      { name: 'OCT 24th sat', targeting: { geo_locations: { places: [{ key: 'PLACE123', name: 'House of Dopamine - HOD', radius: 21 }] } } },
    ] };
    return { data: [] };
  };
  let saved = null;
  const cache = { get: async () => saved, set: async v => { saved = v; } };
  const out = await publish.__test.resolveVenueGeo(graph, cache);
  assert.deepEqual(out.geo.places, [{ key: 'PLACE123', radius: 21, distance_unit: 'kilometer' }]);
  assert.equal(saved.key, 'PLACE123');
  graph.get = async () => { throw new Error('should use the saved place'); };
  const again = await publish.__test.resolveVenueGeo(graph, cache);
  assert.equal(again.geo.places[0].key, 'PLACE123');
});

test('ads open Instagram or WhatsApp only (no Messenger, no website), with an event chat opener', async () => {
  const graph = fakeGraph();
  await publish.publishEvent(EVENT, deps(graph));
  const creatives = graph.calls.filter(c => c[0] === 'POST' && c[1].endsWith('/adcreatives')).map(c => c[2]);
  assert.equal(creatives.length, 2);
  for (const cr of creatives) {
    const ctas = cr.asset_feed_spec.call_to_actions;
    assert.deepEqual(ctas.map(c => c.value.app_destination), ['WHATSAPP', 'INSTAGRAM_DIRECT']);
    assert.ok(!JSON.stringify(cr).includes('MESSENGER'));
    assert.ok(!JSON.stringify(cr).includes('hodclub.in/?event'));
  }
  assert.equal(creatives[1].asset_feed_spec.optimization_type, 'DOF_MESSAGING_DESTINATION');
  const opener = JSON.parse(creatives[1].object_story_spec.video_data.page_welcome_message);
  assert.deepEqual(opener.text_format.message.ice_breakers.map(i => i.title), [
    'I would like to book a table | 7th Nov',
    'I would like to book an event | 7th Nov',
  ]);
  assert.equal(JSON.parse(creatives[0].asset_feed_spec.additional_data.page_welcome_message).text_format.message.ice_breakers.length, 2);
});

test('with a story image the post ad puts the post in Feed and the story in Stories/Reels (Ads Manager format)', async () => {
  const list = buildPostCreatives(EVENT, 'FEED', 'STORY');
  assert.deepEqual(list.map(c => c.variant), ['placement-ai', 'placement', 'welcome-ai', 'welcome', 'plain-ai', 'plain']);
  const f = list[0].params.asset_feed_spec;
  assert.equal(f.optimization_type, 'PLACEMENT');
  assert.deepEqual(f.images.map(i => i.hash), ['FEED', 'STORY']);
  // Meta refuses this format unless BOTH chat buttons are listed.
  assert.deepEqual(f.call_to_actions.map(c => c.type), ['WHATSAPP_MESSAGE', 'INSTAGRAM_MESSAGE']);
  const story = f.asset_customization_rules.find(r => r.priority === 1);
  assert.equal(story.image_label.name, 'hod_story_img');
  assert.deepEqual(story.customization_spec.instagram_positions, ['story', 'reels']);
  assert.equal(f.asset_customization_rules.find(r => r.priority === 2).image_label.name, 'hod_feed_img');
  assert.equal(list[0].params.degrees_of_freedom_spec.creative_features_spec.multi_photo_to_video.enroll_status, 'OPT_IN');
  assert.equal(list[1].params.degrees_of_freedom_spec, undefined);
  assert.equal(buildPostCreatives(EVENT, 'FEED')[0].variant, 'welcome-ai');

  // If Meta refuses both placement versions, the square-only ad is used and the owner is told.
  const graph = fakeGraph();
  const realPost = graph.post;
  graph.post = async (path, params) => {
    if (path.endsWith('/adcreatives') && params.asset_feed_spec && params.asset_feed_spec.optimization_type === 'PLACEMENT') throw new Error('nope');
    return realPost(path, params);
  };
  const out = await publish.publishEvent(EVENT, deps(graph));
  assert.ok(out.warnings.some(w => /separate story image/.test(w)));
  const ok = await publish.publishEvent(EVENT, deps(fakeGraph()));
  assert.ok(!ok.warnings.some(w => /separate story image/.test(w)));
});

test('chat opener respects Meta limits and dates do not shift', () => {
  assert.equal(dateLabel('2026-11-07'), 'Sat 7 Nov');
  assert.equal(dateLabel('bad'), '');
  const { ordinalDate } = publish.__test;
  assert.deepEqual(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-11', '2026-10-12', '2026-10-13', '2026-10-21', '2026-10-22', '2026-10-28', '2026-10-31'].map(ordinalDate),
    ['1st Oct', '2nd Oct', '3rd Oct', '11th Oct', '12th Oct', '13th Oct', '21st Oct', '22nd Oct', '28th Oct', '31st Oct']);
  const long = JSON.parse(welcomeMessage({ title: 'X'.repeat(200), date: '2026-11-07' }));
  for (const ib of long.text_format.message.ice_breakers) assert.ok(ib.title.length <= 80);
  assert.ok(long.text_format.message.text.length <= 300);
});

test('if Meta refuses the AI extras, the ad is made without them and a warning says so', async () => {
  const graph = fakeGraph();
  const realPost = graph.post;
  graph.post = async (path, params) => {
    if (path.endsWith('/adcreatives') && params.degrees_of_freedom_spec) throw new Error('Invalid DOF');
    return realPost(path, params);
  };
  const out = await publish.publishEvent(EVENT, deps(graph));
  assert.deepEqual(out.ads.map(a => a.kind), ['post', 'reel']);
  assert.ok(out.warnings.some(w => /AI extras/.test(w)));
  assert.ok(!out.warnings.some(w => /chat opener/.test(w)));

  const none = fakeGraph({ failAt: '/adcreatives' });
  await assert.rejects(publish.publishEvent(EVENT, deps(none)), e => e.step === 'ad');
  assert.ok(none.calls.some(c => c[0] === 'DELETE'));
});

test('an unlinked WhatsApp number gives plain instructions and nothing is left behind', async () => {
  const graph = fakeGraph();
  const realPost = graph.post;
  graph.post = async (path, params) => {
    if (path.endsWith('/adsets')) throw new Error('The WhatsApp number is not connected to this Page');
    return realPost(path, params);
  };
  await assert.rejects(publish.publishEvent(EVENT, deps(graph)), e => e.step === 'adset' && /Linked accounts/.test(e.message));
  assert.ok(graph.calls.some(c => c[0] === 'DELETE'));
});

test('if Meta refuses all tracking on a chat ad, the ad is still created with a warning', async () => {
  const graph = fakeGraph();
  const realPost = graph.post;
  graph.post = async (path, params) => {
    if (path.endsWith('/ads') && params.tracking_specs) throw new Error('Tracking not allowed');
    return realPost(path, params);
  };
  const out = await publish.publishEvent(EVENT, deps(graph));
  assert.deepEqual(out.ads.map(a => a.kind), ['post', 'reel']);
  assert.equal(out.warnings.filter(w => w.startsWith('Website pixel')).length, 1);
});

test('an uploaded (Storage) reel is downloaded from Storage, not Drive', async () => {
  const graph = fakeGraph();
  const fromStorage = [];
  const ev = { ...EVENT, ads: [EVENT.ads[0], { kind: 'reel', reel: { source: 'storage', storagePath: 'event-reels/u1.mp4', name: 'u.mp4', mimeType: 'video/mp4' } }] };
  const out = await publish.publishEvent(ev, { ...deps(graph), downloadStorage: async p => { fromStorage.push(p); return new Uint8Array([9]); } });
  assert.deepEqual(fromStorage, ['event-reels/u1.mp4']);
  assert.deepEqual(out.ads.map(a => a.kind), ['post', 'reel']);
});

test('if Meta refuses a Sales chat ad set, the campaign is rebuilt as Engagement with a warning', async () => {
  const graph = fakeGraph();
  const realPost = graph.post;
  graph.post = async (path, params) => {
    if (path.endsWith('/adsets') && params.ad_set_goal) throw new Error('Objective not supported');
    return realPost(path, params);
  };
  const out = await publish.publishEvent(EVENT, deps(graph));
  const campaigns = graph.calls.filter(c => c[1].endsWith('/campaigns')).map(c => c[2].objective);
  assert.deepEqual(campaigns, ['OUTCOME_SALES', 'OUTCOME_ENGAGEMENT']);
  assert.ok(out.warnings.some(w => /created as Engagement/.test(w)));
  assert.deepEqual(out.ads.map(a => a.kind), ['post', 'reel']);
});

test('a post ad missing Feed/Stories is replaced by the next format; the final one is kept with a warning', async () => {
  const graph = fakeGraph();
  const creativeVariants = [];
  const realPost = graph.post;
  graph.post = async (path, params) => {
    if (path.endsWith('/adcreatives')) creativeVariants.push(params.degrees_of_freedom_spec ? 'ai' : 'no-ai');
    return realPost(path, params);
  };
  let firstAd = null;
  graph.get = async (path, params) => {
    graph.calls.push(['GET', path, params]);
    if (path.endsWith('/previews')) {
      const ad = path.split('/')[0];
      if (!firstAd) firstAd = ad;
      if (ad === firstAd && params.ad_format !== 'INSTAGRAM_REELS') return { data: [] };
      return { data: [{ body: '<iframe>' }] };
    }
    if (path === 'search') return { data: [{ key: 'P', name: 'House of Dopamine - HOD' }] };
    return { status: { video_status: 'ready' } };
  };
  const out = await publish.publishEvent(EVENT, deps(graph));
  assert.deepEqual(creativeVariants.slice(0, 2), ['ai', 'no-ai']);
  assert.ok(graph.calls.some(c => c[0] === 'DELETE' && c[1] === firstAd));
  assert.ok(out.warnings.some(w => /AI extras/.test(w)));
  assert.notEqual(out.ads[0].id, firstAd);
});

test('ad set read-back must keep Instagram + WhatsApp, else nothing is published', async () => {
  const graph = fakeGraph();
  const realGet = graph.get;
  graph.get = async (path, params) => (params && params.fields === 'destination_type,promoted_object'
    ? { destination_type: 'INSTAGRAM_DIRECT' } : realGet(path, params));
  await assert.rejects(publish.publishEvent(EVENT, deps(graph)), e => e.step === 'adset' && /INSTAGRAM_DIRECT/.test(e.message));
  assert.ok(graph.calls.some(c => c[0] === 'DELETE'));
});
