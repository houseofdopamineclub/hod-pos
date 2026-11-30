'use strict';

/**
 * SkillBox (skillboxes.com) DIY events. Plain HTTPS, no browser.
 * Every call mirrors what the SkillBox "Create Event" wizard posts; the
 * settings copy the owner's own first listing (Whiplash, 28 Oct 2026):
 * Guestlist type (free, no commission), Club Gigs category, free RSVP
 * STAG / COUPLE / LADIES tickets x100, "COVER CHARGES APPLICABLE AT VENUE".
 * The organiser (bank details) is saved on the account once by the owner and
 * SkillBox attaches it to every new event of this account automatically.
 */

const content = require('../content');

const API = 'https://www.skillboxes.com/servers/v3/api/';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const LOGIN_EMAIL = 'bookings.hodclub@gmail.com'; // houseofdopamineclub@ is Google-only on SkillBox
const EVENT_TYPE_GUESTLIST = 0;
const CATEGORY = 956;                    // Club Gigs
const SUB_CATEGORIES = [2214, 2215, 1769]; // DJ Night, Clubbing, Bollytech
const CITY = '1106620';                  // Bengaluru
const VENUE = {
  name: 'HOD - House Of Dopamine Brewery LLP',
  address: '36, 4th B Cross Rd, 5th Block, Koramangala, Bengaluru, Karnataka 560095, India',
  lat: '12.9336478', lng: '77.6148833',
};
const MAX_PER_ORDER = 9;

class SkillboxError extends Error {
  constructor(step, message) { super(message); this.step = step; }
}

function makeClient({ fetchImpl = fetch } = {}) {
  let token = '';
  let profileId = '';
  async function call(path, body, { form } = {}) {
    const headers = { Accept: 'application/json', 'User-Agent': UA, Origin: 'https://www.skillboxes.com', Referer: 'https://www.skillboxes.com/', deviceType: 'web', deviceName: 'web' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (!form) headers['Content-Type'] = 'application/json';
    const res = await fetchImpl(API + path, { method: 'POST', headers, body: form || JSON.stringify(body || {}) });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text: text.slice(0, 300) };
  }
  return {
    call,
    get profileId() { return profileId; },
    async login(password) {
      const r = await call('user-login', { email: LOGIN_EMAIL, phone_no_code: '+91', password: Buffer.from(String(password)).toString('base64') });
      const u = r.json && r.json.user;
      if (r.status !== 200 || !u || !u.token) throw new SkillboxError('login', 'SkillBox login failed (' + r.status + ').');
      token = u.token; profileId = String(u.profile_id || '');
    },
  };
}

const ok = r => r.status === 200 && r.json && r.json.success !== false && r.json.status !== false;
function must(r, step, what) {
  const msg = String((r.json && r.json.error && r.json.error.message) || '');
  if (/content detected/i.test(msg)) {
    throw new SkillboxError(step, 'SkillBox\'s automatic filter rejected the poster or text (' + msg.replace(/^Event could not be created:\s*/i, '') + '). Words on the poster (e.g. "TEA") can trigger it; try a poster without that text, or list this one by hand.');
  }
  if (!ok(r)) throw new SkillboxError(step, `SkillBox refused ${what} (${r.status}): ` + content.shortError(r.json || r.text));
  return r.json;
}

/** "2026-10-28","20:00" → "28-10-2026 20:00" (the wizard's date format). */
function sbDate(iso, time) {
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y} ${time}`;
}

/** Same date-time for tickets, wizard style: hours/minutes without padding. */
function sbTicketDate(iso, time) {
  const [y, m, d] = iso.split('-');
  const [hh, mm] = time.split(':');
  return `${d}-${m}-${y} ${parseInt(hh, 10)}:${parseInt(mm, 10)}`;
}

function descriptionHtml(listing) {
  let html = content.descriptionHtml(listing);
  // SkillBox caps plain text at 3500 characters.
  if (html.replace(/<[^>]+>/g, '').length > 3400) html = '<p>' + content.esc(content.descriptionText(listing).slice(0, 3400)) + '</p>';
  return html;
}

/** Upcoming + past events of this account → [{id, slug, name, date, published, url}]. */
async function listExisting(client) {
  const out = [];
  for (let page = 1; page <= 5; page++) {
    const r = await client.call('event-new/event-create', { opcode: 'event-manage', page });
    const j = must(r, 'list', 'the event list');
    for (const e of j.items || []) {
      const d = await client.call('create-diy/get-event-details-diy', { slug: e.id });
      const from = String((d.json && d.json.data && d.json.data.date_from) || '');
      out.push({
        id: e.id, slug: e.slug, name: e.event_display_name || e.event_name || '', date: from.slice(0, 10),
        published: Number(e.status) === 1 && Number(e.is_private) === 0, url: e.slug ? 'https://www.skillboxes.com/new_events/' + e.slug : '',
      });
    }
    if (!j.next) break;
  }
  return out;
}

async function uploadCover(client, bytes) {
  const form = new FormData();
  form.append('upload', new Blob([bytes], { type: 'image/jpeg' }), 'image.jpg');
  form.append('profile_id', client.profileId);
  form.append('path', 'temp/');
  const r = await client.call('file-upload', null, { form });
  const key = r.json && r.json.data && r.json.data.key;
  if (r.status !== 200 || !key) throw new SkillboxError('image', 'SkillBox image upload failed (' + r.status + '): ' + content.shortError(r.json || r.text));
  return key;
}

/**
 * images: { cover: jpeg bytes (4:5 or square) }
 * test: leaves the event unpublished (draft) on SkillBox.
 */
async function createEvent(client, listing, images, { test = false } = {}) {
  // Owner decision (30 Nov 2026): this account cannot sell paid INR tickets, so it lists as ₹0 guestlist
  // with "COVER CHARGES APPLICABLE AT VENUE" (as in November). The shared paid prices are ignored here only.
  listing = guestlistOnly(listing);
  if (!images.cover) throw new SkillboxError('image', 'No poster found for SkillBox.');
  const defaults = await client.call('create-diy/get-event-category', {});
  const terms = (defaults.json && defaults.json.default_tc) || content.termsHtml();

  // 1. Type, title, description, terms.
  const t = must(await client.call('create-diy/store-type-of-event', {
    event_display_name: listing.title, event_description: descriptionHtml(listing), event_terms: terms, event_type: EVENT_TYPE_GUESTLIST,
  }), 'create', 'the event');
  const slug = String(t.slug || (t.data && t.data.slug) || '');
  const eventId = String(t.eventId || t.event_id || (t.data && (t.data.eventId || t.data.event_id)) || '');
  if (!slug || !eventId) throw new SkillboxError('create', 'SkillBox did not return an event id: ' + content.shortError(t));

  // 2. Category, cover image, venue.
  const key = await uploadCover(client, images.cover);
  const cat = must(await client.call('create-diy/store-category-and-images', {
    slug, eventId, category_id: String(CATEGORY), sub_category_id: SUB_CATEGORIES.map(id => ({ id })),
    uploadEventImage_key: [{ id: key }], sequenceCover: [{ id: key, saveData: false }], youtube_url: '',
    venue_name: VENUE.name, is_existing: 0, user_id: '', profile_id: '', entityId: '', venueEventId: slug,
    address: VENUE.address, lat: VENUE.lat, lng: VENUE.lng, bio: '', uploadVenueImage_key: [], city: CITY,
  }), 'category', 'the category/cover');
  const venue = await client.call('event-new/event-create', {
    slug, opcode: 'store-event-venue', is_existing: 0, venue_name: VENUE.name, address: VENUE.address,
    lat: VENUE.lat, lng: VENUE.lng, bio: '', uploadVenueImage_key: '', city: CITY,
  });
  const v = venue.json || {};
  const entity = String(v.entity || v.entity_id || v.entityId || (v.data && (v.data.entity || v.data.entity_id || v.data.entityId)) ||
    cat.entity || cat.entity_id || cat.entityId || (cat.data && (cat.data.entity || cat.data.entity_id || cat.data.entityId)) || '');

  // 3. Date: 8 PM to 1 AM next day.
  must(await client.call('create-diy/store-event-date-diy', {
    eventId, date_from: sbDate(listing.date, '20:00'), date_to: sbDate(content.nextDay(listing.date), '01:00'), entity_id: entity,
  }), 'date', 'the date');

  // 4. Free guestlist tickets, on sale from now until the night ends.
  const now = new Date(Date.now() + 330 * 60000).toISOString();
  const saleFrom = sbTicketDate(now.slice(0, 10), now.slice(11, 16));
  const saleTo = sbTicketDate(content.nextDay(listing.date), '01:00');
  for (const tk of content.TICKETS) {
    must(await client.call('event-new/event-create', {
      slug, opcode: 'event-ticket-add', status: 'E', 'ticket-name': tk.sms, 'ticket-display-name': tk.sms,
      'date-from': saleFrom, 'date-to': saleTo, quantity: content.TICKET_QTY, price: 0, ticket_type: 'free',
      'ticket-id': '', 'ticket-event-id': '', is_free_ticket: 1, is_rsvp: 1, is_payment: 0,
      'gst-inc': 1, 'gst-type': '', gst_amount: 0, 'gst-apply': 0, 'gst-per': 0,
      quantity_restriction: '1', ticket_group_type: 0, ticket_per_order: 0, ticket_per_group: MAX_PER_ORDER,
      dynamic_ticket_id: '', is_restrict_quantity: 0, ticket_visible_type: 0,
      label_one: content.COVER_LINE, label_two: '',
    }), 'ticket', 'the ' + tk.sms + ' ticket');
  }

  // 5. Publish (the wizard's final "Publish" choice).
  must(await client.call('create-diy/change-status-of-event', { opcode: test ? 'unpublished' : 'published', eventId }), 'publish', 'publishing');

  const detail = await client.call('create-diy/get-event-details-diy', { slug: eventId });
  const d = (detail.json && detail.json.data) || {};
  const pub = d.event_slug || d.slug || slug;
  return { id: eventId, slug, url: pub ? 'https://www.skillboxes.com/new_events/' + pub : '', status: test ? 'draft' : 'live' };
}

function guestlistOnly(listing) {
  const { ticketPrices, ...rest } = listing || {};
  return rest;
}

module.exports = { makeClient, listExisting, createEvent, sbDate, sbTicketDate, descriptionHtml, LOGIN_EMAIL, SkillboxError };
