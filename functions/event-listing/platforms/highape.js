'use strict';

/**
 * HighApe Partners Studio. Plain HTTPS (no browser, no proxy needed).
 * The payload mirrors what partners.highape.com's own "Publish" button posts.
 */

const content = require('../content');

const API = 'https://api.highape.com/android/api/partners/';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const VENUE_ID = 4210;          // HOD - House Of Dopamine Brewery LLP
const ORGANISER_ID = 5382;      // HOD - House Of Dopamine
const CATEGORY_IDS = [1, 18, 439]; // DJ Night, Club, Bolly-Tech
const TICKET_QTY = 100;

class HighApeError extends Error {
  constructor(step, message) { super(message); this.step = step; }
}

function makeClient({ fetchImpl = fetch } = {}) {
  let token = '';
  async function call(path, { method = 'GET', body, form } = {}) {
    const headers = {
      Accept: 'application/json', 'User-Agent': UA,
      Origin: 'https://partners.highape.com', Referer: 'https://partners.highape.com/',
    };
    if (token) headers.Authorization = 'Bearer ' + token;
    let payload;
    if (form) payload = form;
    else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetchImpl(API + path.replace(/^\//, ''), { method, headers, body: payload });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text: text.slice(0, 400) };
  }
  return {
    call,
    async login(email, password) {
      const r = await call('login', { method: 'POST', body: { email, password } });
      if (r.status !== 200 || !r.json || !r.json.token) throw new HighApeError('login', 'HighApe login failed (' + r.status + ').');
      token = r.json.token;
    },
  };
}

async function uploadImage(client, bytes, name) {
  const form = new FormData();
  form.append('type', 'event');
  form.append('file', new Blob([bytes], { type: 'image/jpeg' }), name || 'cover.jpg');
  const r = await client.call('upload/image', { method: 'POST', form });
  if (r.status !== 200 || !r.json || !r.json.url) throw new HighApeError('image', 'HighApe image upload failed (' + r.status + ').');
  return r.json.url;
}

async function findArtists(client, names) {
  const ids = [];
  for (const name of names || []) {
    const r = await client.call('artists?name=' + encodeURIComponent(name));
    const list = Array.isArray(r.json) ? r.json : (r.json && (r.json.results || r.json.items || r.json.data)) || [];
    const want = content.normName(name);
    const hit = list.find(a => content.normName(a && a.name) === want);
    if (hit && Number.isInteger(hit.id)) ids.push({ id: hit.id });
  }
  return ids;
}

/** Upcoming + private events of this organiser, by normalised name and date. */
async function listExisting(client) {
  const out = [];
  for (const type of ['upcoming', 'past']) {
    for (let offset = 0; offset < 1000; offset += 100) {
    const r = await client.call(`events?limit=100&offset=${offset}&type=${type}&sort=date`);
    if (r.status && r.status !== 200) throw new Error(`HighApe event list failed (HTTP ${r.status}).`);
    const payload = r.json?.data || r.json;
    const list = Array.isArray(payload) ? payload : payload?.items || payload?.events;
    if (!Array.isArray(list)) throw new Error('HighApe event list returned an unexpected response.');
    for (const e of list) {
      const ev = e && (e.event || e);
      if (!ev) continue;
      out.push({
        id: ev.id ?? ev.event_id ?? e.id, name: ev.event_name || ev.name || '', date: String(ev.start_time || ev.start || '').slice(0, 10),
        status: ev.status || e.status || ev.event_status || '',
        url: ev.permalink ? (/^https:\/\//.test(ev.permalink) ? ev.permalink : 'https://highape.com/bangalore/events/' + ev.permalink.replace(/^\/+/, '')) : '',
      });
    }
    if (list.length < 100) break;
    }
  }
  return out;
}

function buildPayload(listing, { coverUrl, artists, status }) {
  const next = content.nextDay(listing.date);
  const end = `${next}T01:00:00+05:30`;
  const tickets = content.TICKETS.map((t, i) => ({
    client_id: i + 1, name: t.highape, price: listing.ticketPrices?.[t.key] || 0, no_tickets: 0, strike_price: 0, power: 'none', urgency: null, active: 1,
  }));
  return {
    id: null,
    name: listing.title,
    status,
    commission: 9,
    booking: 1,
    conv_fee: -5,
    note: content.COVER_LINE,
    urgency: null,
    description: content.descriptionHtml(listing),
    scale: 0, trusted: 0, apes_choice: 0, weekly: 0,
    venue: { id: VENUE_ID },
    images: [{ url: coverUrl, type: 'cover' }],
    tags: [],
    categories: CATEGORY_IDS.map(id => ({ id })),
    artists,
    organisers: [{ id: ORGANISER_ID, is_main: 1 }],
    phases: [{ name: 'Guestlist', power: 'none', urgency: null, priority: 1, active: 1, tickets }],
    modules: [{ name: 'Terms & Conditions', priority: 1, description: content.termsHtml(), images: [] }],
    timeslots: {
      slots: [{
        start_time: `${listing.date}T20:00:00+05:30`, end_time: end, booking_schedule_end: end,
        tickets: tickets.map(t => ({ ticket_client_id: t.client_id, no_tickets: TICKET_QTY })),
      }],
    },
  };
}

/**
 * Creates one event. `test: true` creates it as "private" (never shown to the
 * public) — HighApe has no organiser delete, so tests stay private.
 */
async function createEvent(client, listing, images, { test = false } = {}) {
  if (!images.square) throw new HighApeError('image', 'No square poster found for HighApe.');
  const coverUrl = await uploadImage(client, images.square, 'cover.jpg');
  const artists = await findArtists(client, listing.artists);
  const payload = buildPayload(listing, { coverUrl, artists, status: test ? 'private' : 'in_review' });
  const r = await client.call('events', { method: 'POST', body: payload });
  if (r.status < 200 || r.status >= 300 || !r.json || !r.json.id) {
    throw new HighApeError('create', 'HighApe refused the event (' + r.status + '): ' + content.shortError(r.json || r.text));
  }
  const city = r.json.venue && r.json.venue.city && (r.json.venue.city.permalink || r.json.venue.city.name);
  return {
    id: r.json.id,
    url: r.json.permalink ? `https://highape.com/${String(city || 'bangalore').toLowerCase()}/events/${r.json.permalink}` : '',
    status: test ? 'private' : String(r.json.status || 'in_review').toLowerCase(),
    artistsMatched: artists.length,
  };
}

module.exports = { makeClient, createEvent, listExisting, buildPayload, HighApeError };
