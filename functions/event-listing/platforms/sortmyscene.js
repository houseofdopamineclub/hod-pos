'use strict';

/**
 * SortMyScene Business. Cloudflare blocks plain HTTP, so every call runs as
 * fetch() inside a real sortmyscene.com page (through the Indian proxy).
 * Payload mirrors the business site's own "Publish" (chunk addEvent call).
 */

const content = require('../content');

const ORIGIN = 'https://sortmyscene.com';
const CLUB = 'HOD - House Of Dopamine Brewery LLP';
const ACCOUNT = '67334f000f3d2669a7f852f4';
const COORDS = { lat: 12.9336478, long: 77.6148833, url: 'https://maps.google.com/?cid=16168132000102340812', place_id: 'ChIJDdRyNpIVrjsRzNi5Q2S-YOA' };
const CATEGORIES = ['Bollywood', 'BollyTech'];

class SmsError extends Error {
  constructor(step, message) { super(message); this.step = step; }
}

async function open(context) {
  const page = await context.newPage();
  await page.route(/\.(png|jpe?g|webp|gif|svg|woff2?|mp4)(\?|$)/, r => r.abort());
  await page.goto(ORIGIN + '/business/login', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('input[type=email]', { timeout: 60000 });
  let token = '';
  async function api(path, { method = 'GET', body } = {}) {
    return page.evaluate(async ({ path, method, body, token }) => {
      const headers = { Accept: 'application/json' };
      if (body) headers['Content-Type'] = 'application/json';
      if (token) headers.authorization = token;
      const r = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
      const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t.slice(0, 300); }
      return { status: r.status, j };
    }, { path, method, body, token });
  }
  return {
    page, api,
    async login(email, password) {
      const r = await api('/business/login', { method: 'POST', body: { email, password } });
      if (r.status !== 200 || !r.j || !r.j.token) throw new SmsError('login', 'SortMyScene login failed (' + r.status + ').');
      token = r.j.token;
    },
  };
}

function block(line, i, style) {
  const text = typeof line === 'string' ? line : line.text;
  const bold = typeof line === 'string' ? i === 0 && !style : line.bold;
  return {
    key: 'b' + i.toString(36) + Math.random().toString(36).slice(2, 6), text, type: style || 'unstyled', depth: 0,
    inlineStyleRanges: bold && text ? [{ offset: 0, length: text.length, style: 'BOLD' }] : [], entityRanges: [], data: {},
  };
}

function draftDoc(lines, style) {
  return { blocks: lines.map((t, i) => block(t, i, style)), entityMap: {} };
}

function dateString(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+).*$/, (_, w, dd, mm, yy) => `${w} ${mm} ${dd.padStart(2, '0')} ${yy}`);
}

function dataUrl(bytes, mime) {
  return `data:${mime || 'image/jpeg'};base64,` + Buffer.from(bytes).toString('base64');
}

function buildPayload(listing, images, { test }) {
  // Guestlist closes 10 PM IST on event night, like the owner's own listing.
  const expiry = Date.parse(`${listing.date}T22:00:00+05:30`);
  const tickets = content.TICKETS.map(t => ({
    schedule: { date: '', startTime: '', endTime: '', source: '' },
    extra_info: '', ticket_timing: content.COVER_LINE, hideCover: true,
    hidePriceComingSoon: false, hidePriceSoldOut: false, isActive: true, markComing: false, showTicket: true,
    showExpiry: false, activateAfterTicketID: null, onGround: false, expiryTime: expiry, taggedShow: 'default',
    ticketAdvance: 0, ticket_name: t.sms, ticket_price: listing.ticketPrices?.[t.key] || 0, maxQty: content.TICKET_QTY, maxQtyPerUser: 1,
    ticketType: t.smsType, userPerTable: 2, cover_amount: 0, ticketGST: 'cgst', ticketGSTPer: 18,
  }));
  return {
    contact: content.PHONE, code: '+91', deal: 'gl', artists: [], accountNumber: ACCOUNT,
    event_name: listing.title, event_category: CATEGORIES,
    date: dateString(listing.date), endDate: dateString(content.nextDay(listing.date)),
    club: CLUB, start_time: '08:00 PM', end_time: '01:00 AM', showEndTime: true,
    description: draftDoc(content.richLines(listing)),
    tickets,
    event_img: dataUrl(images.square, images.squareMime),
    insta_post: images.instaPost ? dataUrl(images.instaPost, images.instaPostMime) : '',
    insta_story: images.instaStory ? dataUrl(images.instaStory, images.instaStoryMime) : '',
    tableLayout: '', collaborators: [], paymentMode: 'Online', promoters: [], event_promoters: [],
    displayEvent: !test, repeatEveryWeek: false, inviteOnly: false, invitePayLater: false,
    purchaseMode: 'open', location: 'Bengaluru', coordinates: COORDS,
    offers: { blocks: [], entityMap: {} },
    tnc: draftDoc(content.TERMS, 'unordered-list-item'),
    faq: { blocks: [], entityMap: {} },
    hasOffers: false, coupons: [], draft: !!test, pixels: [], extraQuestionsV2: [],
  };
}

async function listExisting(session) {
  // "past-events" is the business's own full list (past AND upcoming);
  // "upcoming-events" returns the whole marketplace, so it is not used.
  const r = await session.api('/business/past-events');
  const list = r.j && Array.isArray(r.j.events) ? r.j.events : null;
  if (r.status !== 200 || !list) throw new SmsError('list', 'Could not read SortMyScene events (' + r.status + ').');
  return list.filter(e => e && e.club === CLUB).map(e => {
    const t = Date.parse(e.rawStartTime || e.raw_date || '');
    const ist = Number.isFinite(t) ? new Date(t + 330 * 60000).toISOString().slice(0, 10) : '';
    return { id: e._id, name: e.event_name || '', date: ist, draft: !!e.draft, url: e.event_url ? ORIGIN + '/events/' + e.event_url : '' };
  });
}

async function createEvent(session, listing, images, { test = false } = {}) {
  if (!images.square) throw new SmsError('image', 'No square poster found for SortMyScene.');
  const name = await session.api('/events/checkName', { method: 'POST', body: { event_name: listing.title } });
  if (name.j && name.j.error === 'Name unavailable') {
    throw new SmsError('name', 'SortMyScene already has an event with this exact name.');
  }
  const r = await session.api('/business/addEvent', { method: 'POST', body: buildPayload(listing, images, { test }) });
  if (r.status !== 200 || !r.j || r.j.message !== 'Success' || !r.j.event) {
    throw new SmsError('create', 'SortMyScene refused the event (' + r.status + '): ' + content.shortError(r.j));
  }
  return {
    id: r.j.event._id || '',
    url: r.j.event.event_url ? ORIGIN + '/events/' + r.j.event.event_url : '',
    status: test ? 'draft' : 'live',
  };
}

module.exports = { open, createEvent, listExisting, buildPayload, dateString, SmsError };
