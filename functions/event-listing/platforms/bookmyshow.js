'use strict';

/**
 * BookMyShow DIY (diy.hostmyshow.com). Cloudflare blocks cloud IPs and
 * CF-challenges cross-origin preflights at random, so every call is a
 * SAME-ORIGIN fetch from a page on in.bookmyshow.com, through the Indian proxy.
 *
 * Flow: create-draft → submit for review (status "review") → BMS reviews
 * (usually a few hours) → poller publishes (status "active").
 */

const content = require('../content');
const bmsAuth = require('../bms-auth');

const ORIGIN = 'https://in.bookmyshow.com';
const BASE = '/api/le-diy';
const VENUE = {
  address: '36, 4th B Cross, 5th Block, Koramangala, Bengaluru, Karnataka 560095, India',
  hasActiveSession: false, isGstEdited: false, merchantId: 'BMSM000015250', region: 'Bengaluru', regionCode: 'BANG',
  stateCode: 'KT', stateName: 'Karnataka', venueCode: 'BHJJ', venueName: 'House Of Dopamine: Bengaluru',
};

class BmsError extends Error {
  constructor(step, message, extra) { super(message); this.step = step; Object.assign(this, extra || {}); }
}

async function open(context, auth) {
  const page = await context.newPage();
  // Any API URL gives us an in.bookmyshow.com document (it answers 400 JSON).
  await page.goto(ORIGIN + BASE + '/v1/masters/categories?limit=1', { waitUntil: 'domcontentloaded', timeout: 90000 });
  let token = '';
  async function api(path, { method = 'GET', body, form } = {}) {
    const result = await page.evaluate(async ({ url, method, body, form, token }) => {
      const headers = { Accept: 'application/json', 'x-bms-le-app-code': 'DIY', 'x-app-code': 'WEB' };
      if (token) headers.Authorization = 'Bearer ' + token;
      let payload;
      if (form) {
        payload = new FormData();
        for (const [k, v] of Object.entries(form)) {
          if (v && v.b64) {
            const bin = atob(v.b64); const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            payload.append(k, new Blob([arr], { type: v.type }), v.name);
          } else payload.append(k, v);
        }
      } else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      let r;
      for (let attempt = 0; attempt < (method === 'GET' ? 3 : 1); attempt++) {
        try { r = await fetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(25000) }); break; } catch (e) {
          if (method !== 'GET' || attempt === 2) return { status: 0, j: 'network_error' };
          await new Promise(res => setTimeout(res, 1500));
        }
      }
      const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t.slice(0, 300); }
      return { status: r.status, j };
    }, { url: BASE + path, method, body, form, token });
    if (result.status === 401 && token && auth) {
      token = '';
      await auth.save({ accessToken: '', tokenUntil: 0 });
    }
    return result;
  }
  return {
    page, api,
    verifyOtp: otp => bmsAuth.verify(api, otp, auth),
    async login(username, password) {
      const result = await bmsAuth.authenticate(api, username, password, auth);
      if (result.accessToken) token = result.accessToken;
      return { otp: !!result.otp };
    },
  };
}

function b64(bytes) { return Buffer.from(bytes).toString('base64'); }

async function upload(session, kind, bytes, title) {
  const r = await session.api('/diy-event-creation/manage/event/upload/banner/' + kind, {
    method: 'POST', form: { file: { b64: b64(bytes), type: 'image/jpeg', name: kind + '.jpeg' }, eventTitle: title },
  });
  if (r.status !== 200 || !r.j || !r.j.data) {
    throw new BmsError('image', 'BookMyShow ' + (kind === 'desktop' ? 'horizontal' : 'vertical') + ' banner upload failed (' + r.status + '): ' + content.shortError(r.j));
  }
  return r.j.data;
}

async function findArtists(session, names) {
  const out = [];
  for (const name of names || []) {
    const r = await session.api('/v1/masters/component/artists?searchKey=name&searchValue=' + encodeURIComponent(name));
    const list = (r.j && r.j.data && r.j.data.artists) || [];
    const want = content.normName(name);
    const hit = list.find(a => a && !a.exclude && content.normName(a.name || a.artistName) === want);
    if (hit) {
      const id = String(hit.artistID || hit.code || hit.id || '');
      if (id) out.push({ artistID: id, imageUrl: hit.imageUrl || `http://in.bmscdn.com/Artist/${id}.jpg`, name: hit.name || hit.artistName, roles: ['DJ'] });
    }
  }
  return out;
}

function istToUtcIso(date, hhmm) {
  return new Date(Date.parse(`${date}T${hhmm}:00+05:30`)).toISOString().replace('.000Z', 'Z');
}

/**
 * BookMyShow refuses ₹0 tickets (minimum above ₹100), so it sells paid STAG
 * and COUPLE tickets at the owner's day-of-week prices: { stag, couple } in
 * rupees. Ladies stay free, so there is no LADIES ticket on BookMyShow.
 */
const BMS_MIN_PRICE = 101;
const BMS_TICKETS = content.TICKETS.filter(t => t.key !== 'ladies');
function validPrices(prices) {
  const p = prices || {};
  return BMS_TICKETS.every(t => Number.isInteger(p[t.key]) && p[t.key] >= BMS_MIN_PRICE && p[t.key] <= 100000);
}

/**
 * BookMyShow's form only accepts A-Z a-z 0-9 whitespace and , . ( ) { } ~ [ ] < > ? ; : ' " ! @ # $ % ^ & * + - = _ /
 * (DIY web app regex). Anything else (– — ’ “ … ₹ | • emoji) makes the
 * description fail review, so convert or drop it.
 */
function bmsText(s) {
  return String(s == null ? '' : s)
    .replace(/[\u2013\u2014\u2012\u2212|•·]/g, '-')
    .replace(/[\u2018\u2019\u201A\u2032`]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u20B9\s*/g, 'Rs ')
    .replace(/[\u00D7]/g, 'x')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9,.(){}~\[\]<>?;:'"!@#$%^&*+\-=_\/\s]/g, '')
    .replace(/[ \t]{2,}/g, ' ');
}

/**
 * BookMyShow only auto-approves its own "Default Tnc" template, used exactly
 * as provided (2026-10-26 rejection: "Please add the default Terms &
 * Conditions text"). Read it from BookMyShow each time so it never goes stale.
 */
async function defaultTnc(session) {
  const r = await session.api('/v1/masters/tnc/all');
  const list = r.status === 200 && r.j && Array.isArray(r.j.data) ? r.j.data : [];
  const usable = list.filter(t => t && t.diyenbaled !== false);
  const pick = usable.find(t => /default/i.test(String(t.name || t.title || t.label || ''))) || usable[0];
  const code = pick && (pick.code || pick.templateCode || pick.id || pick._id);
  const text = pick && (pick.tnCDetails || pick.tncDetails || pick.content || pick.description || pick.value || pick.details || pick.text);
  if (!code || !text) throw new BmsError('tnc', 'Could not read BookMyShow\'s default Terms & Conditions (' + r.status + '): ' + content.shortError(r.j));
  return { templateCode: String(code), tnCDetails: String(text) };
}

function buildPayload(listing, { horizontal, vertical, artists, tnc }) {
  if (!validPrices(listing.bmsPrices)) throw new BmsError('price', 'BookMyShow needs ticket prices above ₹100.');
  const showTime = istToUtcIso(listing.date, '20:00');
  const fmt = { noContacts: true, paid: true };
  return {
    status: 'draft',
    isContentV2: true,
    eventDetails: {
      eventInfo: {
        type: { code: 'events', name: 'events' },
        eventTitle: bmsText(content.bmsTitle(listing.title)).trim(),
        category: [{ code: 'music-shows', name: 'Music Shows' }],
        subCategory: [{ code: 'club-gigs', name: 'Club Gigs' }],
        genre: ['bollywood', 'punjabi'],
        languages: [{ code: 'english', name: 'English' }],
      },
      eventDescription: { synopsis: bmsText(content.descriptionHtml(listing, fmt)), duration: 300, ageLimit: '21yrs +' },
      artistInfo: { artists },
    },
    eventPosters: {
      banners: { horizontalBanners: horizontal, verticalBanners: vertical, promotionalVideo: {} },
      gallery: { content: [], enabledSectionDescription: false, sectionDescription: '' },
    },
    additionalInfo: {
      faq: { enabled: false, faqDetails: '', isDefaultFaqEnabled: false, templateCode: '' },
      // Without BookMyShow's default template the event is sent back in review.
      tnC: tnc
        ? { enabled: true, isDefaultTnCEnabled: true, isDefaultTNCEnabled: true, templateCode: tnc.templateCode, tnCDetails: tnc.tnCDetails }
        : { enabled: true, isDefaultTnCEnabled: false, templateCode: '', tnCDetails: bmsText(content.termsOl(fmt)) },
      yskNote: { enabled: true, note: bmsText(content.COVER_LINE) },
    },
    venueInfo: [{
      ...VENUE,
      sessionInfo: [{
        sessionId: 0, showTime, status: true,
        ticketInfo: BMS_TICKETS.map(t => ({
          availableInventory: content.TICKET_QTY, price: listing.bmsPrices[t.key], status: true, ticketTypeCode: '', ticketTypeName: t.bms, totalInventory: content.TICKET_QTY,
        })),
      }],
    }],
    meta: { status: 'draft', isContentV2: true, region: 'BANG', validationState: VALIDATION_STATE },
  };
}

// The DIY web app sends its own form-validation map with every draft; Submit
// for review only works when every tab says completed (same as the owner's
// manually-created Halloween draft).
const done = { errors: {}, state: 'completed' };
const VALIDATION_STATE = {
  additionalInfo: { faq: done, skipped: false, tabIsValid: true, tnC: done, yskNote: done },
  eventDetails: { artistInfo: done, eventDescription: done, eventInfo: done, skipped: false, tabIsValid: true },
  eventPosters: { banners: done, gallery: done, skipped: false, tabIsValid: true },
  eventSchedule: { sessionInfo: done, skipped: false, tabIsValid: true },
  venueInfo: { skipped: false, tabIsValid: true, venues: done },
  venueTickets: { skipped: false, tabIsValid: true, ticketInfo: done },
};

/** Normalise an upload response into {desktop:[..], mobile:[..]} / [vertical]. */
function bannerSets(desktopUpload, verticalUpload, title) {
  // Upload answers look like {desktop:{link,name,size,fileType}, mobile:{...}}.
  const pick = x => ({ caption: title, name: x.name, size: x.size, url: x.url || x.link, fileType: x.fileType || 'jpeg' });
  const ok = x => x && (x.url || x.link);
  const d = desktopUpload || {};
  const desktop = [].concat(d.desktop || (ok(d) ? [d] : [])).filter(ok).map(pick);
  const mobile = [].concat(d.mobile || []).filter(ok).map(pick);
  const v = verticalUpload || {};
  const vertical = [].concat(v.webListing || v.weblisting || v.desktop || (ok(v) ? [v] : [])).filter(ok).map(pick);
  return { horizontal: { desktop, mobile }, vertical };
}

async function listExisting(session) {
  const out = [];
  for (const type of ['draft', 'live', 'past']) {
    for (let start = 0; start < 500; start += 50) {
      const r = await session.api(`/diy-event-creation/event-list?listType=${type}&start=${start}&limit=50&searchKey=`);
      const list = r.j && r.j.data && Array.isArray(r.j.data.list) ? r.j.data.list : null;
      if (r.status !== 200 || !list) throw new BmsError('list', 'Could not read BookMyShow events (' + r.status + ').');
      for (const e of list) {
        const t = Date.parse(e.startDateTime || '');
        out.push({
          id: e.eventCode || e.draftId, draftId: e.draftId || '', eventCode: e.eventCode || '', name: e.eventName || '',
          date: Number.isFinite(t) ? new Date(t + 330 * 60000).toISOString().slice(0, 10) : '', status: e.eventStatus || e.status || type,
          url: e.eventUrl || '',
        });
      }
      if (list.length < 50) break;
    }
  }
  return out;
}

/** Drafts tab only (1–2 calls): Map of draftId / ET code → {status, eventCode, url}. */
async function draftStatuses(session) {
  const out = new Map();
  for (let start = 0; start < 200; start += 50) {
    const r = await session.api(`/diy-event-creation/event-list?listType=draft&start=${start}&limit=50&searchKey=`);
    const list = r.j && r.j.data && Array.isArray(r.j.data.list) ? r.j.data.list : null;
    if (r.status !== 200 || !list) throw new BmsError('list', 'Could not read BookMyShow drafts (' + r.status + ').');
    for (const e of list) {
      const row = { status: e.status || e.eventStatus || '', eventCode: e.eventCode || '', url: e.eventUrl || '' };
      if (e.draftId) out.set(e.draftId, row);
      if (e.eventCode) out.set(e.eventCode, row);
    }
    if (list.length < 50) break;
  }
  return out;
}

async function createDraft(session, input, images) {
  const listing = { ...input, title: content.bmsTitle(input.title) };
  if (!images.bmsH || !images.bmsV) throw new BmsError('image', 'BookMyShow H and V banners are missing in Drive.');
  const d = await upload(session, 'desktop', images.bmsH, listing.title);
  const v = await upload(session, 'webListing', images.bmsV, listing.title);
  const { horizontal, vertical } = bannerSets(d, v, listing.title);
  if (!horizontal.desktop.length || !vertical.length) throw new BmsError('image', 'BookMyShow did not return banner links: ' + content.shortError({ d, v }));
  const artists = await findArtists(session, listing.artists);
  const tnc = await defaultTnc(session);
  const r = await session.api('/diy-event-creation/create-draft', { method: 'POST', body: { data: buildPayload(listing, { horizontal, vertical, artists, tnc }) } });
  const data = r.j && r.j.data;
  const draftId = data && (data.draftId || (data.meta && data.meta.draftId));
  if (r.status !== 200 || !draftId) throw new BmsError('create', 'BookMyShow refused the draft (' + r.status + '): ' + content.shortError(r.j));
  return { draftId, eventCode: (data && data.eventCode) || '', artistsMatched: artists.length };
}

async function setStatus(session, draftIdOrCode, status) {
  const r = await session.api('/diy-event-creation/update-event-status/' + encodeURIComponent(draftIdOrCode), { method: 'PUT', body: { status } });
  if (r.status !== 200) throw new BmsError('status', `BookMyShow refused "${status}" (${r.status}): ` + content.shortError(r.j));
  return r.j && r.j.data;
}

async function deleteDraft(session, draftId, eventCode = '') {
  const r = await session.api(`/diy-event-creation/delete-draft/${encodeURIComponent(draftId)}?eventCode=${encodeURIComponent(eventCode)}`, { method: 'DELETE' });
  return r.status === 200;
}

async function synopsis(session, { draftId, eventCode }) {
  const q = eventCode ? 'eventCode=' + encodeURIComponent(eventCode) : 'draftId=' + encodeURIComponent(draftId);
  const r = await session.api('/v1/diy-synopsis/manage/event/synopsis?' + q);
  return r.status === 200 && r.j ? r.j.data : null;
}

module.exports = { bmsText, defaultTnc, BMS_MIN_PRICE, BMS_TICKETS, validPrices, open, createDraft, draftStatuses, setStatus, deleteDraft, synopsis, listExisting, buildPayload, bannerSets, BmsError };
