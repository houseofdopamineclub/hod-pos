'use strict';

/** Eventbrite official API (private token). No browser, no proxy. */

const content = require('../content');

const API = 'https://www.eventbriteapi.com/v3';
const ORG_ID = '2573650383441';
const VENUE_ID = '249903123';

class EventbriteError extends Error {
  constructor(step, message) { super(message); this.step = step; }
}

function makeClient(token, { fetchImpl = fetch } = {}) {
  if (!token || String(token).length < 10) throw new EventbriteError('login', 'Eventbrite token is missing.');
  return async function call(path, { method = 'GET', body } = {}) {
    const res = await fetchImpl(API + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text: text.slice(0, 300) };
  };
}

function fail(step, what, r) {
  const msg = r.json && (r.json.error_description || r.json.error) || r.text;
  return new EventbriteError(step, `Eventbrite ${what} failed (${r.status}): ${content.shortError(msg)}`);
}

async function uploadLogo(call, bytes) {
  const u = await call('/media/upload/?type=image-event-logo');
  if (u.status !== 200 || !u.json || !u.json.upload_url) throw fail('image', 'image upload', u);
  const form = new FormData();
  for (const [k, v] of Object.entries(u.json.upload_data || {})) form.append(k, v);
  form.append(u.json.file_parameter_name || 'file', new Blob([bytes], { type: 'image/jpeg' }), 'poster.jpg');
  const s3 = await fetch(u.json.upload_url, { method: 'POST', body: form });
  if (!s3.ok && s3.status !== 204) throw new EventbriteError('image', 'Eventbrite image storage refused the file (' + s3.status + ').');
  const done = await call('/media/upload/', { method: 'POST', body: { upload_token: u.json.upload_token } });
  if (done.status !== 200 || !done.json || !done.json.id) throw fail('image', 'image confirm', done);
  return done.json.id;
}

async function listExisting(call) {
  const out = [];
  let continuation = '';
  for (let page = 0; page < 10; page++) {
    const r = await call(`/organizations/${ORG_ID}/events/?status=all&order_by=start_desc&page_size=100${continuation ? '&continuation=' + continuation : ''}`);
    if (r.status !== 200 || !r.json) throw fail('list', 'event list', r);
    for (const e of r.json.events || []) {
      out.push({ id: e.id, name: (e.name && e.name.text) || '', date: String(e.start && e.start.local || '').slice(0, 10), status: e.status, url: e.url || '' });
    }
    const p = r.json.pagination || {};
    if (!p.has_more_items || !p.continuation) break;
    continuation = p.continuation;
  }
  return out;
}

/** Creates, fills and (unless test) publishes one event. */
async function createEvent(call, listing, images, { test = false } = {}) {
  // Owner decision (30 Nov 2026): this account cannot sell paid INR tickets, so it lists as ₹0 guestlist
  // with "COVER CHARGES APPLICABLE AT VENUE" (as in November). The shared paid prices are ignored here only.
  listing = guestlistOnly(listing);
  const start = new Date(Date.parse(`${listing.date}T20:00:00+05:30`)).toISOString().replace('.000Z', 'Z');
  const end = new Date(Date.parse(`${content.nextDay(listing.date)}T01:00:00+05:30`)).toISOString().replace('.000Z', 'Z');
  const logoId = images.wide || images.square ? await uploadLogo(call, images.wide || images.square) : null;
  const created = await call(`/organizations/${ORG_ID}/events/`, {
    method: 'POST',
    body: {
      event: {
        name: { html: content.esc(listing.title) },
        summary: ((content.tagline(listing) ? content.tagline(listing) + ' ' : '') + content.COVER_LINE + '.').slice(0, 139),
        start: { timezone: 'Asia/Kolkata', utc: start },
        end: { timezone: 'Asia/Kolkata', utc: end },
        currency: 'USD', // Eventbrite rejects INR; tickets are free so it never shows.
        venue_id: VENUE_ID, online_event: false, listed: !test, shareable: true,
        ...(logoId ? { logo_id: logoId } : {}),
      },
    },
  });
  if (created.status !== 200 || !created.json || !created.json.id) throw fail('create', 'event create', created);
  const id = created.json.id;
  try {
    const sc = await call(`/events/${id}/structured_content/1/`, {
      method: 'POST',
      body: {
        modules: [{ type: 'text', data: { body: { type: 'text', text: content.descriptionHtml(listing) + '<p><strong>Terms &amp; Conditions</strong></p>' + content.termsHtml(), alignment: 'left' } } }],
        publish: true, purpose: 'listing',
      },
    });
    if (sc.status !== 200) throw fail('description', 'description', sc);
    for (const t of content.TICKETS) {
      const tc = await call(`/events/${id}/ticket_classes/`, {
        method: 'POST',
        body: { ticket_class: { name: t.eventbrite, free: true, quantity_total: content.TICKET_QTY, description: content.COVER_LINE, maximum_quantity: 2 } },
      });
      if (tc.status !== 200) throw fail('tickets', 'ticket ' + t.eventbrite, tc);
    }
    if (!test) {
      const pub = await call(`/events/${id}/publish/`, { method: 'POST' });
      if (pub.status !== 200 || !pub.json || pub.json.published !== true) throw fail('publish', 'publish', pub);
    }
  } catch (error) {
    // Never leave a half-built Eventbrite draft behind.
    await call(`/events/${id}/`, { method: 'DELETE' }).catch(() => {});
    throw error;
  }
  return { id, url: created.json.url || '', status: test ? 'draft' : 'live' };
}

async function deleteEvent(call, id) {
  const r = await call(`/events/${encodeURIComponent(id)}/`, { method: 'DELETE' });
  return r.status === 200;
}

function guestlistOnly(listing) {
  const { ticketPrices, ...rest } = listing || {};
  return rest;
}

module.exports = { makeClient, createEvent, listExisting, deleteEvent, EventbriteError };
