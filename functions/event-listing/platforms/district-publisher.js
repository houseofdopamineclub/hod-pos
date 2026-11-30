'use strict';

// Publisher transport. Never expose raw provider errors, contracts or sessions.
const crypto = require('node:crypto');
const { visibleText } = require('../district-content');
const BASE = 'https://api.edition.in/mgw/events/v1/';

const CHECK_MESSAGES = {
  ticket_business_type: 'District rejected cover tickets for the listing type. The empty draft needs the cover-compatible listing setup.',
  ticket_commercials: 'District rejected the ticket commercial fields. Check the organiser fee/commission settings in Publisher.',
  ticket_services: 'District rejected the cover-ticket service settings. Check that this event supports Cover Charge tickets.',
  ticket_inventory: 'District rejected the ticket inventory or admission count.',
  gst_rates: 'District flagged ticket tax validation. Review the ticket type in Publisher; cover-only tickets must not be assigned entry-ticket GST automatically.',
  draft_state: 'District requires a draft-state correction. Open the existing listing in Publisher.',
  brand_event_link: 'District requires the organiser-brand link to be completed.',
  contract: 'District requires a contract action. Review it in Publisher; no contract was signed automatically.',
  show_with_item: 'District requires valid tickets attached to the show.',
  payout_details: 'District requires payout details. Review them in Publisher.',
};
class DistrictError extends Error {
  constructor(step, status, failedCheck = '') {
    super(`District ${step} failed${status ? ` (${status})` : ''}.${CHECK_MESSAGES[failedCheck] ? ' ' + CHECK_MESSAGES[failedCheck] : ''}`);
    this.step = step;
    this.status = status || 0;
    this.failedCheck = Object.hasOwn(CHECK_MESSAGES, failedCheck) ? failedCheck : '';
  }
}

function makeClient({ fetchImpl = fetch, now = Date.now, session = null } = {}) {
  let auth = session;
  async function call(path, { method = 'GET', body, signed = true, userIdentity = false } = {}) {
    // Fixed-origin transport: do not accept approval-email URLs as API paths.
    if (!/^[a-zA-Z0-9/?=&._%-]+$/.test(path) || path.includes('..'))
      throw new DistrictError('invalid_path');
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (signed) {
      if (!auth?.api_key || !auth?.secret) throw new DistrictError('login_required');
      const date = new Date(now()).toUTCString();
      const signature = crypto.createHmac('sha1', auth.secret).update(`x-date: ${date}`).digest('base64');
      headers['x-date'] = date;
      headers.Authorization = `Hmac username="${auth.api_key}",algorithm="hmac-sha1",headers="x-date",signature="${signature}"`;
    }
    if (userIdentity) {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(auth?.userId || '')) throw new DistrictError('Publisher reconnect required to save categories');
      headers['x-user-id'] = auth.userId;
    }
    const base = path.startsWith('file_upload/') ? 'https://api.edition.in/merchant-events-gw/' : BASE;
    const res = await fetchImpl(base + path, {
      method, headers, redirect: 'error',
      signal: AbortSignal.timeout(25000),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      // Strict allowlist: never copy free-text errors or arbitrary response fields.
      let check = '';
      try {
        const body = await res.json();
        const value = body?.data?.failed_check;
        if (typeof value === 'string' && Object.hasOwn(CHECK_MESSAGES, value)) check = value;
        if (!check && ['item', 'item/upsert'].includes(path)) {
          const text = [body?.result, body?.message, body?.error?.message, ...(Array.isArray(body?.errors) ? body.errors.map(e => e?.message) : [])]
            .filter(v => typeof v === 'string').join(' ').slice(0, 8000);
          if (/services are not applicable for business_type/.test(text)) check = 'ticket_business_type';
          else if (/\b(convenience_fee_percentage|commission)\b/.test(text)) check = 'ticket_commercials';
          else if (/\b(services|service_type|redemption_type)\b/.test(text)) check = 'ticket_services';
          else if (/\b(finite_amount_available|inventory_multiplier)\b/.test(text)) check = 'ticket_inventory';
        }
      } catch {}
      const step = path.includes('submitForReview') ? 'submission'
        : path.startsWith('entity-tags-mapping') ? 'category save' : path.startsWith('item') ? 'ticket save' : path.startsWith('show/') ? 'ticket attachment'
        : path.startsWith('file_upload/') ? 'artwork' : path.startsWith('event/register') ? 'draft save'
        : path.startsWith('event/draft') ? 'draft creation' : 'request';
      throw new DistrictError(step, res.status, check);
    }
    let json;
    try { json = await res.json(); } catch { throw new DistrictError('invalid_response'); }
    return json;
  }
  return {
    async requestOtp(email) {
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        throw new DistrictError('invalid_email');
      const tracked = await call('track', { signed: false, method: 'POST', body: { device_id: 'InsiderSelfPubClient' } });
      if (!tracked.data?.api_key || !tracked.data?.secret) throw new DistrictError('session');
      auth = { api_key: tracked.data.api_key, secret: tracked.data.secret };
      await call('user/sendOTP', { method: 'POST', body: { key: 'email', value: email } });
      // Caller must encrypt this server-side; never return it in a POS response.
      return { session: auth };
    },
    async verifyOtp(email, otp) {
      if (!/^\d{6}$/.test(String(otp))) throw new DistrictError('invalid_otp');
      const r = await call('user/loginViaOTP', {
        method: 'POST', body: { key: 'email', value: email, otp, source: 'publisher' },
      });
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(String(r.user_id || ''))) throw new DistrictError('verification');
      auth.userId = String(r.user_id);
      return { verified: true, session: auth };
    },
    async getEvent(id) {
      if (!/^[a-f0-9]{24}$/.test(String(id))) throw new DistrictError('invalid_event_id');
      const r = await call(`event?id=${id}&isSummaryView=true&excludeItems=false`);
      if (r.data?._id !== id) throw new DistrictError('event_mismatch');
      return eventSummary(r.data);
    },
    async readDraft(id) {
      if (!/^[a-f0-9]{24}$/.test(String(id))) throw new DistrictError('invalid_event_id');
      const r = await call(`event?id=${id}&isSummaryView=true&excludeItems=false`);
      if (r.data?._id !== id) throw new DistrictError('event_mismatch');
      return r.data; // Server-only. Never include raw response in a POS response.
    },
    async findBySlug(slug) {
      if (!/^[a-z0-9-]{1,180}$/.test(slug)) throw new DistrictError('invalid_slug');
      const r = await call('event-search/search', { method: 'POST', body: { name: slug } });
      if (!Array.isArray(r.data?.events)) throw new DistrictError('search_failed');
      return r.data.events.filter(e => e.slug === slug).map(eventSummary);
    },
    async findByName(name) {
      // The search gateway rejects punctuation accepted in event titles.
      // Search a plain prefix, then match the full original title exactly.
      const query = String(name).match(/^[A-Za-z0-9 ]+/)?.[0].trim().split(/\s+/).slice(0, 2).join(' ');
      if (!query) throw new DistrictError('ambiguous_search');
      const r = await call('event-search/search', { method: 'POST', body: { name: query } });
      if (!Array.isArray(r.data?.events) || r.data.next_offset)
        throw new DistrictError('ambiguous_search');
      return r.data.events.filter(e => e.name === name).map(eventSummary);
    },
    async createDraft(input) {
      const r = await call('event/draft', { method: 'POST', body: buildDraftPayload(input) });
      if (r.result !== 'ok' || !/^[a-f0-9]{24}$/.test(r.data?.event_id || ''))
        throw new DistrictError('create_outcome_unconfirmed');
      return r.data.event_id;
    },
    async uploadImage(bytes, vertical) {
      if (!Buffer.isBuffer(bytes) || bytes.length < 100 || bytes.length > 10000000)
        throw new DistrictError('invalid_image');
      const spec = { service: 'events_publisher', usecase: vertical ? 'event_cover_image_vertical' : 'event_cover_image_horizontal' };
      const upload = await call('file_upload/presigned-url', { method: 'POST', body: spec });
      const u = upload.data || upload;
      const url = new URL(u.presigned_url);
      if (url.protocol !== 'https:' || !url.hostname.endsWith('.amazonaws.com'))
        throw new DistrictError('unsafe_upload_url');
      const headers = { 'Content-Type': 'image/jpeg' };
      for (const [key, value] of Object.entries(u.fields || {})) {
        if (key === 'Content-Disposition' || key.startsWith('x-amz-meta-')) headers[key] = value;
      }
      const result = await fetchImpl(url.href, { method: 'PUT', redirect: 'error',
        headers, body: bytes, signal: AbortSignal.timeout(60000) });
      if (!result.ok) throw new DistrictError('image_upload', result.status);
      const copied = await call('file_upload/copy-object', { method: 'POST',
        body: { ...spec, ephemeral_upload_id: u.ephemeral_upload_id, extension: 'jpg' } });
      const image = (copied.data || copied).cdn_url;
      if (typeof image !== 'string'
        || !/^https:\/\/(?:b\.zmtcdn\.com|cdn\.district\.in)\//.test(image))
        throw new DistrictError('image_confirmation');
      return image;
    },
    async updateDraftDetails(id, details) {
      if (!/^[a-f0-9]{24}$/.test(String(id))) throw new DistrictError('invalid_event_id');
      const before = await call(`event?id=${id}&isSummaryView=true&excludeItems=false`);
      const e = before.data;
      if (details.expectedRevision !== undefined && e?.__v !== details.expectedRevision) throw new DistrictError('draft changed during preparation — refresh before retrying');
      if (e?._id !== id || e.event_state !== 'draft' || !Number.isInteger(e.__v))
        throw new DistrictError('not_editable_draft');
      if (!/^[a-f0-9]{24}$/.test(details.brandId || '')
        || !/^\d+$/.test(String(details.venue?.restaurantId || ''))
        || !details.description || !details.city || !details.venue?.name)
        throw new DistrictError('invalid_draft_details');
      const { brand_details, ...preserved } = e;
      if (details.useCoverBusiness && (e.business_type !== 'event' ||
        (e.venues || []).some(v => v.shows?.some(s => s.items_for_sale?.some(g => g.items?.length)))))
        throw new DistrictError('cover setup can only change on an empty event draft');
      const payload = {
        ...preserved, // Preserve target-only manual edits and financial/contract state.
        ...details.overview,
        _id: id, __v: e.__v, name: e.name, slug: e.slug,
        event_state: 'draft', is_draft: true, is_publisher_api: true,
        event_type: e.event_type || 'physical', brand_id: e.brand_id || details.brandId,
        category_id: e.category_id || details.categoryId, group_id: e.group_id || details.groupId,
        city: e.city || details.city, business_type: details.useCoverBusiness ? 'dining_experiences' : e.business_type || 'dining_experiences',
        marquee_event_type: e.marquee_event_type || 'DIY',
        description: visibleText(e.description) && !details.replaceLegacyDescription ? e.description : details.description,
        cover_image: e.cover_image || details.coverImage,
        horizontal_cover_image: e.horizontal_cover_image || details.horizontalImage,
        venues: e.venues?.length ? e.venues.map(v => ({ ...v,
          name: v.name || details.venue.name, address: v.address || details.venue.address,
          city: v.city || details.city, restaurant_id: v.restaurant_id || String(details.venue.restaurantId),
          geolocation: v.geolocation || details.venue.geolocation, shows: [] })) : [{
          name: details.venue.name, address: details.venue.address,
          city: details.city, restaurant_id: String(details.venue.restaurantId),
          geolocation: details.venue.geolocation, shows: [],
        }],
        event_metadata: e.event_metadata || { is_cover_charge_enabled: true, is_cover_charge_redemption_disabled: false },
      };
      // Optimistic __v prevents overwriting a concurrent Publisher edit. Do not
      // retry 409 automatically; let the operator review changed content.
      const result = await call('event/register?isSummaryView=true', { method: 'POST', body: payload });
      if (result.result !== 'ok' || result.data?._id !== id)
        throw new DistrictError('save_outcome_unconfirmed');
      return eventSummary(result.data);
    },
    async saveCategories(id, categories) {
      const current = await this.readDraft(id);
      if (current.event_state !== 'draft') throw new DistrictError('not_editable_draft');
      const existing = require('../district-overview').tags(current);
      if (existing.length) return; // Preserve manually selected categories.
      const tags = categories.map(t => ({ _id: t._id, level: t.level, source: 'dashboard' }));
      if (!tags.length || tags.length > 4 || tags.some(t => !/^[a-f0-9]{24}$/.test(t._id) || ![0, 1].includes(t.level)))
        throw new DistrictError('invalid_categories');
      await call('entity-tags-mapping/upsert', { method: 'POST', userIdentity: true,
        body: { entity_id: id, entity_type: 'event', tags } });
      const saved = require('../district-overview').tags(await this.readDraft(id));
      if (!tags.every(t => saved.some(s => s._id === t._id && s.level === t.level)))
        throw new DistrictError('category save unconfirmed');
    },
    async guideConfig(event) {
      const roots = require('../district-overview').tags(event).filter(t => t.level === 0).map(t => t._id);
      if (!roots.length || roots.some(id => !/^[a-f0-9]{24}$/.test(id))) throw new DistrictError('invalid_categories');
      return call(`configurations/event-forms?tag_ids=${roots.join('%2C')}&event_id=${event._id}`);
    },
    async readBrand(id) {
      if (!/^[a-f0-9]{24}$/.test(id || '')) throw new DistrictError('invalid_brand');
      const brand = (await call(`brand/details/${id}`)).data;
      if (!brand || brand._id !== id) throw new DistrictError('ticket brand terms unavailable');
      return brand;
    },
    async saveTicket(event, ticket) {
      if (event.event_state !== 'draft') throw new DistrictError('not_editable_draft');
      // Match Publisher's getNewItemFromFormValues / Uet commercial fields.
      // Read the current brand terms, never infer them from a different event.
      const brand = await this.readBrand(event.brand_id);
      const lob = (brand.lines_of_business || []).find(x => x.type === event.business_type);
      const fee = event.should_set_cf_to_zero === true ? 0
        : Number.isFinite(lob?.convenience_fee_percentage) ? lob.convenience_fee_percentage
        : Number.isFinite(brand.convenience_fee_percentage) ? brand.convenience_fee_percentage : 0.025;
      const commercial = { convenience_fee_percentage: fee,
        commission: Number.isFinite(brand.commission_amount_percentage) ? brand.commission_amount_percentage : 0 };
      const show = event.venues?.[0]?.shows?.[0];
      if (event.venues?.length !== 1 || event.venues[0].shows.length !== 1 || !show?._id)
        throw new DistrictError('invalid_ticket_show');
      const r = await call('item', { method: 'POST', body: {
        ...ticket, ...commercial, show_id: show._id,
        parent: { parent_type: 'event', parent_id: event._id },
      } });
      // Publisher's own SDK consumes data._id; result="ok" is not part of
      // its save-item confirmation contract. Reject malformed IDs, not an
      // absent redundant result string.
      if (!/^[a-f0-9]{24}$/.test(r.data?._id || '')) throw new DistrictError('ticket_outcome_unconfirmed');
      const saved = r.data;
      if (saved.parent && (saved.parent.parent_id !== event._id || saved.parent.parent_type !== 'event') ||
          saved.show_id && saved.show_id !== event.venues[0].shows[0]._id ||
          saved.sku !== undefined && saved.sku !== ticket.sku ||
          saved.price !== undefined && saved.price !== ticket.price ||
          saved.inventory_multiplier !== undefined && saved.inventory_multiplier !== ticket.inventory_multiplier ||
          saved.services !== undefined && (saved.services.length !== 1 ||
            saved.services[0].service_type !== 'COVER_CHARGE' || saved.services[0].price !== ticket.price))
        throw new DistrictError('ticket_confirmation_mismatch');
      return r.data._id;
    },
    async attachTickets(event, ids) {
      if (event.event_state !== 'draft' || event.venues?.[0]?.shows?.length !== 1)
        throw new DistrictError('not_editable_draft');
      const s = event.venues[0].shows[0];
      const current = await this.readDraft(event._id);
      if (current.event_state !== 'draft') throw new DistrictError('not_editable_draft');
      const attached = current.venues?.flatMap(v => v.shows || []).find(x => x._id === s._id)
        ?.items_for_sale?.flatMap(g => g.items || []).map(t => t._id) || [];
      if (ids.every(id => attached.includes(id))) return;
      if (attached.some(id => !ids.includes(id))) throw new DistrictError('show tickets changed — nothing was replaced');
      const r = await call('show/upsert', { method: 'POST', body: {
        _id: s._id, event_id: event._id, date_string: s.date_string,
        start_utc_timestamp: s.start_utc_timestamp, end_utc_timestamp: s.end_utc_timestamp,
        is_hidden: false, seats_svg: '', sold_out: false,
        items_for_sale: [{ name: 'Tickets', item_group_type: 'ticket',
          items: ids, is_available: true, item_group_image: '', is_group_inventory_enabled: false }],
      } });
      if (r.result !== 'ok') throw new DistrictError('ticket_attachment_unconfirmed');
    },
    async submit(id) {
      if (!/^[a-f0-9]{24}$/.test(String(id))) throw new DistrictError('invalid_event_id');
      const r = await call(`event/${id}/submitForReview`, { method: 'POST' });
      if (r.result !== 'ok') throw new DistrictError('submission_unconfirmed');
    },
  };
}

function prices(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new DistrictError('invalid_date');
  const d = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== date)
    throw new DistrictError('invalid_date');
  const day = d.getUTCDay();
  return day === 6 ? { stag: 1499, couple: 1999 }
    : day === 0 || day === 5 ? { stag: 999, couple: 1499 }
      : { stag: 500, couple: 999 };
}

// District's dedicated draft route takes LOCAL date/time strings, not the UTC
// timestamps returned by its read API. It saves name/schedule only: additional
// venue, brand and ticket fields in that request are silently ignored.
function buildDraftPayload({ title, date, startTime, endTime, slug }) {
  prices(date); // Strict calendar-date validation.
  if (typeof title !== 'string' || !title.trim() || title.length > 150)
    throw new DistrictError('invalid_title');
  if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 180)
    throw new DistrictError('invalid_slug');
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!time.test(startTime) || !time.test(endTime) || startTime === endTime)
    throw new DistrictError('invalid_show_times');
  const end = new Date(`${date}T00:00:00Z`);
  if (endTime < startTime) end.setUTCDate(end.getUTCDate() + 1);
  return {
    name: title.trim(), slug, show_format: 'single',
    event_state: 'draft', is_draft: true,
    shows: [{
      start_date: date, end_date: end.toISOString().slice(0, 10),
      start_time: startTime, end_time: endTime,
    }],
  };
}

function buildTicket({ eventId, date, endTimestamp, kind, generation = 0, ticketPrices }) {
  if (!/^[a-f0-9]{24}$/.test(eventId) || !['stag', 'couple'].includes(kind)
    || !Number.isFinite(endTimestamp) || !Number.isInteger(generation) || generation < 0 || generation > 20) throw new DistrictError('invalid_ticket');
  const amount = (ticketPrices || prices(date))[kind];
  if (!Number.isInteger(amount) || amount <= 0 || amount > 100000) throw new DistrictError('invalid_cover_price');
  return {
    sku: crypto.createHash('sha256').update(`${eventId}:${kind}${generation ? ':replacement-'+generation : ''}`).digest('hex').slice(0, 32),
    name: kind === 'couple' ? 'COUPLE — Admission for two' : 'STAG — Admission for one',
    slug: kind, description: kind === 'couple' ? 'One ticket admits two people. Cover redeemable on food and beverages.' : 'Admits one person. Cover redeemable on food and beverages.',
    price: amount, prime_price: amount, services: [{ service_type: 'COVER_CHARGE', price: amount, redemption_type: 'single' }],
    inventory_multiplier: kind === 'couple' ? 2 : 1,
    finite_amount_available: 100, min_purchase_amount: 1, max_purchase_amount: 10,
    item_ttl: 600, item_state: 'available', is_available: true, is_hidden: false,
    item_type: 'digital', delivery_type: 'pickup', delivery_charges: 0,
    vendor: 'non_seated', availability_date: new Date((endTimestamp - 3600) * 1000).toISOString(),
    ticket_sales_end: { time: 1, type: 'hours', strategy: 'before_end' },
    needs_shipping_address: false, locked: false, cancellation_policy: 'none',
    hsn_code: '-', uqc_code: 'UTN', gst: [], gst_method: 'backcalculate_gst',
    tax_exemption: 'unspecified', restrictions: ['*'], item_params: [], inventory_params: [],
    addon_items: [], prerequisites: [], additional_info: '',
  };
}

function stateOf(event) {
  // Approval and review are distinct. Never infer live from is_active alone.
  const raw = String(event.event_state || '');
  if (raw === 'in_review_from_restaurant') return 'awaiting_venue_approval';
  if (raw === 'in_review') return 'review';
  if (raw === 'rejected' || raw === 'rejection_from_restaurant') return 'rejected';
  if (event.is_draft || raw === 'draft') return 'draft';
  if (raw === 'available' && event.is_active === true && event.is_searchable === true)
    return 'live';
  return 'needs_attention';
}

// Strict allowlist: raw provider objects contain private keys, contracts,
// contacts and payout fields and must never reach the browser or logs.
function eventSummary(e) {
  return {
    id: String(e._id || ''), name: String(e.name || ''),
    state: stateOf(e), status: String(e.event_state || ''),
    // Do not invent a public URL from a slug: resolve and verify it separately.
    url: '',
    venues: (e.venues || []).map(v => ({
      restaurantId: String(v.restaurant_id || ''), name: String(v.name || ''),
      shows: (v.shows || []).map(s => ({
        id: String(s._id || s.id || ''),
        start: Number(s.start_utc_timestamp), end: Number(s.end_utc_timestamp),
      })),
    })),
  };
}

function canApprove({ batch, event, restaurantId, now = Date.now() }) {
  if (!batch || batch.cancelled || batch.completed || !Number.isFinite(batch.expiresAt)
    || batch.expiresAt <= now) return false;
  const expected = (batch.events || []).find(e => e.districtId === event?.id);
  if (!expected || event.state !== 'awaiting_venue_approval') return false;
  if (!Array.isArray(event.venues) || event.venues.length !== 1
    || event.venues[0].restaurantId !== String(restaurantId)) return false;
  const shows = event.venues[0].shows;
  // Caller must also compare fetched tickets and terms before any approval.
  return Array.isArray(shows) && shows.length === 1 && shows[0].start === expected.start && shows[0].end === expected.end
    && event.name === expected.title;
}

module.exports = { makeClient, DistrictError, prices, buildDraftPayload, buildTicket, stateOf, eventSummary, canApprove };
