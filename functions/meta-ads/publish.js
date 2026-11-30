'use strict';

/**
 * Publishes one event to Meta when the owner presses Publish. Ads are
 * click-to-message (owner, 2026-10-25): a tap opens a chat with HOD on
 * Instagram or WhatsApp (Meta picks per person), never Messenger or a website.
 *
 *   campaign (shared lifetime budget) → POST ad set → post ad
 *                                    → REEL ad set (optional day schedule) → reel ad
 * Everything is built PAUSED and switched ON only after every essential part
 * exists, so a half-built campaign can never spend. Payload builders are pure
 * so they can be unit-tested; network calls go through the injected `graph`.
 */

const { ASSETS } = require('./meta');

const GRAPH = 'https://graph.facebook.com/v23.0';
const GRAPH_VIDEO = 'https://graph-video.facebook.com/v23.0';
const TEST_TAG = 'HOD AUTO TEST';
const LIVE_TAG = 'HOD ADS';
const DAY_INDEX = Object.freeze({ sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 });
// House of Dopamine, 5th Block Koramangala, Bengaluru (owner: 21 km radius).
const VENUE = Object.freeze({ latitude: 12.9352, longitude: 77.6146, radiusKm: 21 });
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
// Owner, 2026-10-25: ads open Instagram Direct or WhatsApp (bot number), never Messenger.
const DESTINATION = 'MESSAGING_INSTAGRAM_DIRECT_WHATSAPP';
const WHATSAPP_NUMBER = '+919686444906';
const WA_LINK = 'https://api.whatsapp.com/send';
const IG_LINK = 'https://www.instagram.com';
const MESSAGE_CTAS = Object.freeze([
  { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP', link: WA_LINK } },
  { type: 'INSTAGRAM_MESSAGE', value: { app_destination: 'INSTAGRAM_DIRECT', link: IG_LINK } },
]);
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Owner's manual ads also track the "HOD POS" app's events (Ads Manager → Tracking → App events).
const VENUE_PLACE_QUERY = 'House of Dopamine';

class PublishError extends Error {
  constructor(step, message) {
    super(message);
    this.name = 'PublishError';
    this.step = step;
  }
}

function eventLink(eventId) {
  return 'https://hodclub.in/?event=' + encodeURIComponent(eventId);
}

/** Text comes from the plan (core.buildAdCopy) so the owner sees it before creating. */
function adCopy(event) {
  const c = event.copy || {};
  return {
    title: String(c.headline || event.title).slice(0, 80),
    body: String(c.primaryText || event.title).slice(0, 2000),
    description: String(c.description || '').slice(0, 80),
    link: eventLink(event.eventId),
  };
}

function baseName(event) {
  return `${LIVE_TAG} · ${event.date} · ${event.title}`.slice(0, 190);
}

function toUnix(iso) {
  return Math.floor(Date.parse(iso) / 1000);
}

/** Owner, 2026-10-25: Sales objective with message destinations (Engagement only as a refused-Sales fallback). */
function buildCampaign(event, objective = 'OUTCOME_SALES') {
  return {
    name: baseName(event),
    objective,
    status: 'PAUSED',
    buying_type: 'AUCTION',
    special_ad_categories: [],
    lifetime_budget: Math.round(Number(event.budget) + Number(event.reelBudget || 0)) * 100,
    bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
  };
}

/** Fallback geo: a 21 km pin around the venue (used only if the place lookup fails). */
function pinGeo(lat = VENUE.latitude, lng = VENUE.longitude) {
  return { custom_locations: [{ latitude: lat, longitude: lng, radius: VENUE.radiusKm, distance_unit: 'kilometer' }] };
}

function isVenuePlace(place) {
  return !!(place && place.key && /house of dopamine/i.test(String(place.name || '')));
}

function placeGeo(place) {
  return { places: [{ key: String(place.key), radius: VENUE.radiusKm, distance_unit: 'kilometer' }] };
}

/**
 * Same location as the owner's manual ad sets: the "House of Dopamine - HOD"
 * place + 21 km. Order: saved place → copy from an existing ad set in the
 * account → Meta place search → Page map pin → fixed pin. A found place is
 * saved so later months keep working after the manual campaigns end.
 */
async function resolveVenueGeo(graph, cache = null) {
  try {
    const saved = cache && await cache.get();
    if (isVenuePlace(saved)) return { geo: placeGeo(saved), label: saved.name };
  } catch { /* fall through */ }
  const found = async place => {
    try { if (cache) await cache.set({ key: String(place.key), name: String(place.name).slice(0, 120) }); } catch { /* best effort */ }
    return { geo: placeGeo(place), label: String(place.name) };
  };
  try {
    let after = '';
    for (let page = 0; page < 5; page++) {
      const params = { fields: 'name,targeting{geo_locations}', limit: '100' };
      if (after) params.after = after;
      const out = await graph.get(`${ASSETS.adAccount}/adsets`, params);
      for (const row of (out && Array.isArray(out.data) ? out.data : [])) {
        const places = row && row.targeting && row.targeting.geo_locations && row.targeting.geo_locations.places;
        const hit = Array.isArray(places) && places.find(isVenuePlace);
        if (hit) return found(hit);
      }
      after = out && out.paging && out.paging.next && out.paging.cursors && out.paging.cursors.after;
      if (!after) break;
    }
  } catch { /* fall through */ }
  for (const q of ['House of Dopamine - HOD', 'House of Dopamine']) {
    try {
      const out = await graph.get('search', { type: 'adgeolocation', location_types: '["place"]', q, limit: '10' });
      const hit = (out && Array.isArray(out.data) ? out.data : []).find(isVenuePlace);
      if (hit) return found(hit);
    } catch { /* fall through */ }
  }
  try {
    const page = await graph.get(ASSETS.page, { fields: 'location' });
    const loc = page && page.location;
    if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)) {
      return { geo: pinGeo(loc.latitude, loc.longitude), label: 'Page map pin', warning: 'Used the Page map pin; the "House of Dopamine - HOD" place was not found.' };
    }
  } catch { /* fall through */ }
  return { geo: pinGeo(), label: 'Koramangala pin', warning: 'Used a Koramangala map pin; the "House of Dopamine - HOD" place was not found.' };
}

/**
 * One ad set. Starts no earlier than ~15 minutes from now (Meta rejects past
 * starts). opts.kind 'post' | 'reel'; opts.days limits delivery to those
 * weekdays (account timezone) via day-parting, which needs a lifetime budget.
 */
function buildAdSet(event, campaignId, nowMs, geo = pinGeo(), opts = {}) {
  const kind = opts.kind || 'post';
  const start = Math.max(toUnix(event.start), Math.floor(nowMs / 1000) + 15 * 60);
  const end = toUnix(event.end);
  if (!(end > start + 3600)) throw new PublishError('adset', 'The ad window is too short or already over.');
  const days = Array.isArray(opts.days) ? [...new Set(opts.days.filter(d => d in DAY_INDEX))] : [];
  const schedule = days.length && days.length < 7
    ? {
      pacing_type: ['day_parting'],
      adset_schedule: [{ start_minute: 0, end_minute: 1440, days: days.map(d => DAY_INDEX[d]).sort(), timezone_type: 'ADVERTISER' }],
    }
    : {};
  return {
    name: baseName(event) + (kind === 'reel' ? ' · REEL' : ' · POST'),
    campaign_id: campaignId,
    status: 'PAUSED',
    ...schedule,
    start_time: start,
    end_time: end,
    billing_event: 'IMPRESSIONS',
    optimization_goal: 'CONVERSATIONS',
    destination_type: DESTINATION,
    promoted_object: { page_id: ASSETS.page, whatsapp_phone_number: WHATSAPP_NUMBER },
    // Customer life cycle strategy = "Get conversions from all audiences" (Sales only).
    ...(opts.sales === false ? {} : { ad_set_goal: { type: 0 } }),
    targeting: {
      geo_locations: { ...geo, location_types: ['home', 'recent'] },
      age_min: 21,
      age_max: 65,
      // Owner's DEMO ad (2026-10-25): Advantage+ placements (no placement list)
      // and Advantage+ audience on. Location and minimum age 21 stay hard limits.
      targeting_automation: { advantage_audience: 1 },
    },
  };
}

/** "Sat 7 Nov" from "2026-11-07" (calendar date, no timezone shift). */
function dateLabel(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/**
 * Chat opener (owner, 2026-10-25): two short tap-to-send buttons with the date only,
 * "I would like to book a table | 7th Nov" and "I would like to book an event | 7th Nov".
 * The WhatsApp/Instagram bot recognises exactly this shape (adStarterKind) and
 * finds the event by its date, so keep both sides in sync. Meta limit: button 80, greeting 300.
 */
function ordinalDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return '';
  const d = +m[3];
  const suffix = d % 100 >= 11 && d % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][d % 10] || 'th';
  return `${d}${suffix} ${MONTHS[+m[2] - 1]}`;
}

function iceBreakerTitle(lead, date) {
  return date ? `${lead} | ${date}` : lead;
}

function welcomeMessage(event) {
  const when = event.chatLabel ? "" : dateLabel(event.date);
  const title = String(event.title || 'HOD').replace(/\s+/g, ' ').trim();
  return JSON.stringify({
    type: 'VISUAL_EDITOR',
    version: 2,
    landing_screen_type: 'welcome_message',
    media_type: 'text',
    text_format: {
      customer_action_type: 'ice_breakers',
      message: {
        ice_breakers: [
          { title: iceBreakerTitle('I would like to book a table', event.chatLabel || ordinalDate(event.date)) },
          { title: iceBreakerTitle('I would like to book an event', event.chatLabel || ordinalDate(event.date)) },
        ],
        quick_replies: [],
        text: `Hi {{user_first_name}}! Thanks for your interest in ${title}${when ? ' on ' + when : ''} at HOD. Choose an option and tap Send.`.slice(0, 300),
      },
    },
    user_edit: false,
    surface: 'visual_editor_new',
  });
}

/** Instagram + WhatsApp destinations (must match the ad set's destination_type). */
function messagingFeed() {
  return { optimization_type: 'DOF_MESSAGING_DESTINATION', call_to_actions: MESSAGE_CTAS.map(c => ({ ...c, value: { ...c.value } })) };
}

/**
 * Meta AI extras, copied from the owner's hand-made DEMO COPY ad (2026-10-25)
 * plus music, placement fitting and AI video from the poster. Stories/Reels
 * get the square poster extended to full height by Meta's AI (cv_transformation),
 * exactly as in the demo. 'standard_enhancements' is deprecated in the API.
 */
const AI_EXTRAS = Object.freeze([
  'cv_transformation', 'image_animation', 'image_brightness_and_contrast', 'image_text_translation',
  'image_touchups', 'inline_comment', 'text_translation',
  'audio', 'adapt_to_placement', 'multi_photo_to_video', 'media_liquidity_animated_image',
]);
function aiExtras() {
  return { creative_features_spec: Object.fromEntries(AI_EXTRAS.map(k => [k, { enroll_status: 'OPT_IN' }])) };
}

/**
 * Post creative candidates, best first — same structure as the owner's demo
 * ad: one square poster, click-to-message to Instagram DM + WhatsApp,
 * Meta "multi ads" on. When there is a story image, the 'placement' versions
 * (post in Feed, story in Stories/Reels) are tried first.
 *   'placement-ai' / 'placement' — post + story image, event chat opener
 *   'welcome-ai' — event chat opener + AI extras
 *   'welcome'    — event chat opener, no AI extras
 *   'plain-ai' / 'plain' — Meta's default chat opener
 */
function buildPostCreatives(event, feedHash, storyHash = null) {
  const copy = adCopy(event);
  /**
   * Post in Feed, story image in Stories/Reels — the exact creative Ads Manager
   * saves when the owner presses "Change" on Stories (live-copied 2026-10-25).
   * Meta only accepts it from the API when BOTH chat buttons are listed.
   */
  const placed = withAi => {
    const L = name => [{ name }];
    return {
      name: baseName(event) + ' · POST',
      object_story_spec: { page_id: ASSETS.page, instagram_user_id: ASSETS.instagram },
      asset_feed_spec: {
        images: [{ hash: feedHash, adlabels: L('hod_feed_img') }, { hash: storyHash, adlabels: L('hod_story_img') }],
        bodies: [{ text: copy.body, adlabels: [...L('hod_feed_body'), ...L('hod_story_body')] }],
        titles: [{ text: copy.title, adlabels: [...L('hod_feed_title'), ...L('hod_story_title')] }],
        descriptions: [{ text: copy.description }],
        link_urls: [{ website_url: WA_LINK, display_url: '', adlabels: [...L('hod_feed_link'), ...L('hod_story_link')] }],
        call_to_actions: MESSAGE_CTAS.map(c => ({ ...c, value: { ...c.value } })),
        ad_formats: ['AUTOMATIC_FORMAT'],
        optimization_type: 'PLACEMENT',
        asset_customization_rules: [
          {
            customization_spec: {
              age_min: 13, age_max: 65,
              publisher_platforms: ['facebook', 'instagram', 'audience_network', 'whatsapp'],
              facebook_positions: ['story', 'facebook_reels'],
              instagram_positions: ['story', 'reels'],
              audience_network_positions: ['classic', 'rewarded_video'],
            },
            image_label: { name: 'hod_story_img' }, body_label: { name: 'hod_story_body' },
            title_label: { name: 'hod_story_title' }, link_url_label: { name: 'hod_story_link' }, priority: 1,
          },
          {
            customization_spec: { age_min: 13, age_max: 65 },
            image_label: { name: 'hod_feed_img' }, body_label: { name: 'hod_feed_body' },
            title_label: { name: 'hod_feed_title' }, link_url_label: { name: 'hod_feed_link' }, priority: 2,
          },
        ],
        additional_data: { multi_share_end_card: false, is_click_to_message: true, page_welcome_message: welcomeMessage(event) },
      },
      ...(withAi ? { degrees_of_freedom_spec: aiExtras(), contextual_multi_ads: { enroll_status: 'OPT_IN' } } : {}),
    };
  };
  const single = (withWelcome, withAi) => ({
    name: baseName(event) + ' · POST',
    object_story_spec: {
      page_id: ASSETS.page,
      instagram_user_id: ASSETS.instagram,
      link_data: {
        image_hash: feedHash, link: WA_LINK, message: copy.body, name: copy.title, description: copy.description,
        ...(withWelcome ? { page_welcome_message: welcomeMessage(event) } : {}),
        call_to_action: { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } },
      },
    },
    asset_feed_spec: { ...messagingFeed(), additional_data: { multi_share_end_card: false, is_click_to_message: true } },
    ...(withAi ? { degrees_of_freedom_spec: aiExtras(), contextual_multi_ads: { enroll_status: 'OPT_IN' } } : {}),
  });
  return [
    ...(storyHash ? [
      { variant: 'placement-ai', params: placed(true) },
      { variant: 'placement', params: placed(false) },
    ] : []),
    { variant: 'welcome-ai', params: single(true, true) },
    { variant: 'welcome', params: single(true, false) },
    { variant: 'plain-ai', params: single(false, true) },
    { variant: 'plain', params: single(false, false) },
  ];
}

/** Reel creative candidates: with the event chat opener, then Meta's default opener. */
function buildReelCreatives(event, videoId, thumbHash) {
  const copy = adCopy(event);
  const one = withWelcome => ({
    name: baseName(event) + ' · REEL',
    object_story_spec: {
      page_id: ASSETS.page,
      instagram_user_id: ASSETS.instagram,
      video_data: {
        video_id: videoId, image_hash: thumbHash, message: copy.body, title: copy.title, link_description: copy.description,
        ...(withWelcome ? { page_welcome_message: welcomeMessage(event) } : {}),
        call_to_action: { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP', link: WA_LINK } },
      },
    },
    asset_feed_spec: messagingFeed(),
  });
  return [{ variant: 'welcome', params: one(true) }, ...(event.chatLabel ? [] : [{ variant: 'plain', params: one(false) }])];
}

const NO_AI = 'Meta would not take the AI extras (touch-ups, music, animation) on this ad, so it runs with the poster exactly as uploaded.';
const NO_OPENER = 'Meta would not take the event chat opener, so chats start with Meta\'s default "Can I get more info on this?".';
const NO_STORY = 'Meta would not take the separate story image, so Stories/Reels show the post extended by Meta AI.';
const VARIANT_WARNINGS = Object.freeze({
  placement: [NO_AI],
  welcome: [NO_AI],
  'plain-ai': [NO_OPENER],
  plain: [NO_OPENER, NO_AI],
});


/** Tries creative candidates in order; the first Meta accepts wins. Throws the first error if none is accepted. */
async function createCreative(graph, result, candidates) {
  let firstError = null;
  for (const c of candidates) {
    try {
      const out = await graph.post(`${ASSETS.adAccount}/adcreatives`, c.params);
      if (c !== candidates[0]) for (const note of [].concat(VARIANT_WARNINGS[c.variant] || [])) if (!result.warnings.includes(note)) result.warnings.push(note);
      return out;
    } catch (error) {
      if (!firstError) firstError = error;
      if (/development mode/i.test(String(error && error.message || ''))) break;
    }
  }
  throw firstError;
}

/** Graph client: form-encoded POST/DELETE/GET with header auth. Never exposes the token. */
function makeGraph(token, fetchImpl = fetch) {
  async function send(method, base, path, params, timeoutMs = 60 * 1000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let url = `${base}/${path}`;
      const init = { method, headers: { Authorization: 'Bearer ' + token }, signal: controller.signal };
      if (params instanceof FormData) init.body = params;
      else if (params && method !== 'GET') {
        const form = new URLSearchParams();
        for (const [k, v] of Object.entries(params)) form.set(k, typeof v === 'string' ? v : JSON.stringify(v));
        init.body = form;
      } else if (params) url += '?' + new URLSearchParams(params).toString();
      const res = await fetchImpl(url, init);
      let body = null;
      try { body = await res.json(); } catch { body = null; }
      if (!res.ok || !body || body.error) {
        const e = body && body.error;
        const detail = [e && e.error_user_title, e && (e.error_user_msg || e.message)].filter(Boolean).join(': ');
        const err = new Error(String(detail || `Meta HTTP ${res.status}`).slice(0, 400));
        err.metaCode = e && e.code;
        err.metaSubcode = e && e.error_subcode;
        throw err;
      }
      return body;
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('Meta timed out.');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    post: (path, params) => send('POST', GRAPH, path, params),
    get: (path, params) => send('GET', GRAPH, path, params),
    del: path => send('DELETE', GRAPH, path, null),
    postVideo: (path, form) => send('POST', GRAPH_VIDEO, path, form, 240 * 1000),
  };
}

/** Website pixel only (owner, 2026-10-25: App events stay unticked — HOD has no store app). */
function trackingSpecs() {
  return [{ 'action.type': ['offsite_conversion'], fb_pixel: [ASSETS.pixel] }];
}

/** Website tracking is mandatory; never retry by stripping the pixel. */
async function createAd(graph, result, name, creativeId, adsetId) {
  const base = { name, adset_id: adsetId, creative: { creative_id: creativeId }, status: 'ACTIVE' };
  return await graph.post(`${ASSETS.adAccount}/ads`, { ...base, tracking_specs: trackingSpecs() });
}

/**
 * Creates a chat ad set. A WhatsApp-number problem gets plain instructions;
 * a refused life cycle strategy is retried without it and warned.
 */
async function createAdSet(graph, result, params) {
  const whatsappHelp = error => {
    const msg = String(error && error.message || '');
    return /whats ?app/i.test(msg)
      ? new PublishError('adset', 'Meta could not use WhatsApp +91 96864 44906 for chat ads. Link it to the HOD Facebook Page (Page settings → Linked accounts → WhatsApp) and publish again. Meta said: ' + msg.slice(0, 200))
      : null;
  };
  try {
    return await graph.post(`${ASSETS.adAccount}/adsets`, params);
  } catch (error) {
    const help = whatsappHelp(error);
    if (help) throw help;
    const msg = String(error && error.message || '');
    const goalRefused = params.ad_set_goal && ([1870252, 1870258, 1870261].includes(Number(error && error.metaSubcode)) || /ad_set_goal|life ?cycle/i.test(msg));
    if (!goalRefused) throw error;
    const { ad_set_goal: _drop, ...rest } = params;
    let out;
    try { out = await graph.post(`${ASSETS.adAccount}/adsets`, rest); } catch (again) { throw whatsappHelp(again) || again; }
    if (!result.warnings.some(w => w.startsWith('Customer life cycle'))) {
      result.warnings.push('Customer life cycle strategy could not be set by the tool — choose "Get conversions from all audiences" in Ads Manager.');
    }
    return out;
  }
}

/** Reads the ad set back: Meta must have kept Instagram + WhatsApp as the chat destinations. */
async function verifyAdSet(graph, adsetId) {
  let row;
  try { row = await graph.get(adsetId, { fields: 'destination_type,promoted_object' }); } catch { return; }
  const dt = row && row.destination_type;
  if (dt && dt !== DESTINATION) {
    throw new PublishError('adset', `Meta saved the chat destination as "${dt}" instead of Instagram + WhatsApp, so nothing was published. Send this message to support.`);
  }
}

// Placements the post ad must appear in (Meta preview formats).
const PLACEMENT_CHECKS = Object.freeze([
  ['Instagram Feed', 'INSTAGRAM_STANDARD'],
  ['Instagram Stories', 'INSTAGRAM_STORY'],
  ['Instagram Reels', 'INSTAGRAM_REELS'],
  ['Facebook Feed', 'MOBILE_FEED_STANDARD'],
  ['Facebook Stories', 'FACEBOOK_STORY_MOBILE'],
]);

/** Names of placements Meta cannot preview this ad in (i.e. where it would not run). */
async function missingPlacements(graph, adId) {
  const missing = [];
  for (const [label, format] of PLACEMENT_CHECKS) {
    try {
      const out = await graph.get(`${adId}/previews`, { ad_format: format });
      if (out && Array.isArray(out.data) && !out.data.some(d => d && d.body)) missing.push(label);
    } catch {
      missing.push(label);
    }
  }
  return missing;
}

async function uploadImage(graph, bytes, name) {
  if (bytes.length > MAX_IMAGE_BYTES) throw new PublishError('image', `"${name}" is larger than 30 MB.`);
  const out = await graph.post(`${ASSETS.adAccount}/adimages`, { bytes: Buffer.from(bytes).toString('base64'), name });
  const first = out && out.images && Object.values(out.images)[0];
  if (!first || !first.hash) throw new PublishError('image', `Meta did not accept "${name}".`);
  return first.hash;
}

async function uploadVideo(graph, bytes, name, mimeType) {
  if (bytes.length > MAX_VIDEO_BYTES) throw new PublishError('video', `"${name}" is larger than 200 MB.`);
  const form = new FormData();
  form.set('name', name);
  form.set('source', new Blob([bytes], { type: mimeType || 'video/mp4' }), name);
  const out = await graph.postVideo(`${ASSETS.adAccount}/advideos`, form);
  if (!out || !out.id) throw new PublishError('video', `Meta did not accept "${name}".`);
  return String(out.id);
}

async function waitForVideo(graph, videoId, { sleep, attempts = 24 }) {
  for (let i = 0; i < attempts; i++) {
    const v = await graph.get(videoId, { fields: 'status' });
    const s = v && v.status && v.status.video_status;
    if (s === 'ready') return true;
    if (s === 'error') return false;
    await sleep(5000);
  }
  return false;
}

/**
 * Publishes one event. On any failure before switch-on, the partly created
 * campaign is deleted so nothing half-built is left behind. A reel problem
 * only removes the reel ad set and is reported as a warning.
 * deps: { graph, downloadDrive(fileId) → Uint8Array, downloadStorage(path) → Uint8Array, downloadUrl(url) → Uint8Array, now, sleep, venueCache }
 */
async function publishEvent(event, deps) {
  if (event?.controlsVersion === 2) return require('./publish-controlled').publishControlled(event, deps, {
    ASSETS, WA_LINK, PublishError, adCopy, baseName, buildCampaign, buildAdSet, resolveVenueGeo,
    buildPostCreatives, buildReelCreatives, createCreative, createAd, createAdSet,
    uploadImage, uploadVideo, waitForVideo, welcomeMessage, messagingFeed,
  });
  if (!event || event.status !== 'ready') throw new PublishError('plan', 'This event is not ready in the plan.');
  const post = event.ads.find(a => a.kind === 'post');
  if (!post) throw new PublishError('plan', 'No post ad in the plan for this event.');
  const reel = event.ads.find(a => a.kind === 'reel') || null;
  const result = { campaignId: null, adsetId: null, reelAdsetId: null, ads: [], warnings: [...(event.warnings || [])] };
  const { graph } = deps;
  try {
    // Upload creatives first so a bad file never leaves an empty campaign.
    const feedBytes = post.feed.source === 'drive'
      ? await deps.downloadDrive(post.feed.fileId) : await deps.downloadUrl(post.feed.url);
    const feedHash = await uploadImage(graph, feedBytes, post.feed.name || 'feed.jpg');
    let storyHash = null; // story image: Stories/Reels of the post ad + reel thumbnail
    if (post.story) storyHash = await uploadImage(graph, await deps.downloadDrive(post.story.fileId), post.story.name);

    let sales = true;
    const campaign = await graph.post(`${ASSETS.adAccount}/campaigns`, buildCampaign(event));
    result.campaignId = String(campaign.id);
    const venue = await resolveVenueGeo(graph, deps.venueCache || null);
    if (venue.warning) result.warnings.push(venue.warning);
    let adset;
    try {
      adset = await createAdSet(graph, result, buildAdSet(event, result.campaignId, deps.now(), venue.geo, { kind: 'post', budget: event.budget }));
    } catch (error) {
      throw error;
    }
    result.adsetId = String(adset.id);
    await verifyAdSet(graph, result.adsetId);

    // Post ad: try each creative format; keep the first one Meta shows in every placement.
    const candidates = buildPostCreatives(event, feedHash, storyHash);
    let postAd = null;
    let firstError = null;
    for (let i = 0; i < candidates.length && !postAd; i++) {
      const c = candidates[i];
      let creative;
      try { creative = await graph.post(`${ASSETS.adAccount}/adcreatives`, c.params); } catch (error) {
        if (!firstError) firstError = error;
        if (/development mode/i.test(String(error && error.message || ''))) break;
        continue;
      }
      const ad = await createAd(graph, result, baseName(event) + ' · POST', String(creative.id), result.adsetId);
      let missing = await missingPlacements(graph, String(ad.id));
      if (missing.length === PLACEMENT_CHECKS.length) {
        // Every preview failed: the check itself is broken, not this ad. Keep it and say so.
        result.warnings.push('Could not check placements with Meta; please look at the ad preview in Ads Manager.');
        missing = [];
      }
      const last = i === candidates.length - 1;
      if (missing.length && !last) {
        try { await graph.del(String(ad.id)); } catch { /* the ad set is deleted with the campaign on failure */ }
        continue;
      }
      if (missing.length) result.warnings.push('Meta will not show this ad in: ' + missing.join(', ') + '.');
      if (i > 0) for (const note of [].concat(VARIANT_WARNINGS[c.variant] || [])) if (!result.warnings.includes(note)) result.warnings.push(note);
      if (storyHash && !c.variant.startsWith('placement')) result.warnings.push(NO_STORY);
      postAd = ad;
    }
    if (!postAd) throw firstError || new PublishError('ad', 'Meta did not accept any version of the post ad.');
    result.ads.push({ kind: 'post', id: String(postAd.id), budget: event.budget });

    if (reel && event.reelBudget > 0) {
      let reelAdset = null;
      try {
        const videoBytes = reel.reel.source === 'storage'
          ? await deps.downloadStorage(reel.reel.storagePath) : await deps.downloadDrive(reel.reel.fileId);
        const videoId = await uploadVideo(graph, videoBytes, reel.reel.name, reel.reel.mimeType);
        if (await waitForVideo(graph, videoId, deps)) {
          reelAdset = await createAdSet(graph, result, buildAdSet(event, result.campaignId, deps.now(), venue.geo, { kind: 'reel', budget: event.reelBudget, days: event.reelDays, sales }));
          const reelCreative = await createCreative(graph, result, buildReelCreatives(event, videoId, storyHash || feedHash));
          const reelAd = await createAd(graph, result, baseName(event) + ' · REEL', String(reelCreative.id), String(reelAdset.id));
          result.reelAdsetId = String(reelAdset.id);
          result.ads.push({ kind: 'reel', id: String(reelAd.id), budget: event.reelBudget });
        } else {
          result.warnings.push('The reel is still processing at Meta, so the reel ad set was not added. Publish it manually or retry later.');
        }
      } catch (error) {
        if (reelAdset && reelAdset.id) { try { await graph.del(String(reelAdset.id)); } catch { /* campaign stays; reported below */ } }
        result.warnings.push('Reel ad not created: ' + String(error && error.message || 'unknown error').slice(0, 300));
      }
    }

    // Switch on: ad sets first, campaign last, so delivery starts only once all is in place.
    for (const id of [result.adsetId, result.reelAdsetId].filter(Boolean)) await graph.post(id, { status: 'ACTIVE' });
    await graph.post(result.campaignId, { status: 'ACTIVE',
      lifetime_budget: Math.round(Number(event.budget) + (result.reelAdsetId ? Number(event.reelBudget || 0) : 0)) * 100 });
    return result;
  } catch (error) {
    if (result.campaignId) {
      try { await graph.del(result.campaignId); } catch { result.warnings.push('Cleanup failed; delete the campaign in Ads Manager.'); }
    }
    const step = error instanceof PublishError ? error.step : (result.adsetId ? 'ad' : result.campaignId ? 'adset' : 'campaign');
    const wrapped = new PublishError(step, String(error && error.message || 'Meta refused the request.').slice(0, 400));
    wrapped.cleanupWarnings = result.warnings;
    throw wrapped;
  }
}

module.exports = {
  TEST_TAG, LIVE_TAG, VENUE, PublishError, makeGraph, publishEvent,
  __test: { missingPlacements, verifyAdSet, resolveVenueGeo, trackingSpecs, buildCampaign, buildAdSet, buildPostCreatives, buildReelCreatives, welcomeMessage, dateLabel, ordinalDate, adCopy, uploadImage, waitForVideo },
};
