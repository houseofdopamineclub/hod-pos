'use strict';

/**
 * Lists ONE event on every platform that does not have it yet.
 * A platform is skipped when our record already has it, or when the
 * platform already shows an HOD event on the same date (HOD runs one event a
 * night, so a same-date listing means the owner or the bot already did it).
 * Every platform runs independently: one failure never blocks the others.
 */

const content = require('./content');
const browserLib = require('./browser');
const highape = require('./platforms/highape');
const sms = require('./platforms/sortmyscene');
const bms = require('./platforms/bookmyshow');
const eventbrite = require('./platforms/eventbrite');
const skillbox = require('./platforms/skillbox');

const PLATFORMS = ['highape', 'sortmyscene', 'bookmyshow', 'eventbrite', 'skillbox'];
const DONE = new Set(['listed', 'review', 'live', 'existing', 'rejected', 'needs_attention']);

function sameDate(list, date) {
  return (list || []).find(e => e && e.date === date) || null;
}

// BookMyShow: a same-date event only counts as this listing when its name
// matches. The owner keeps separate weekly recurring events (e.g. "Tempo
// Tuesday") on the same nights; those must never block the dated listing.
function bmsSameName(name, title) {
  const n = content.normName(name);
  if (!n) return false;
  return n === content.normName(title) || n === content.normName(bms.bmsText(content.bmsTitle(title)));
}
// Rows linked to such a weekly event by the older same-date rule: no draft
// of ours, and a provider name that is not this listing's title.
function bmsLinkedElsewhere(row, title) {
  return !!(row && !row.draftId && row.name && title && !bmsSameName(row.name, title));
}

function failure(error) {
  const msg = String(error && error.message || error || 'failed');
  return { state: 'failed', step: (error && error.step) || '', error: content.shortError(msg) };
}

// Read retries only: do not replay a creation whose response may have been lost.
async function readWithRetry(read, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  for (let attempt = 0; ; attempt++) {
    try { return await read(); }
    catch (error) {
      const code = Number(error.response?.status || error.code || error.status);
      const temporary = code === 429 || code >= 500 && code <= 599 ||
        ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(error.code) ||
        /\b(?:429|50[0-9])\b/.test(String(error.message));
      if (!temporary || attempt >= 2) throw error;
      await sleep(500 * 2 ** attempt);
    }
  }
}

/**
 * listing: { date, title, description, artists[] }
 * record:  existing per-platform results (from Firestore)
 * deps:    { creds:{email,password,bmsMobile,proxyUrl,eventbriteToken}, downloadImage(slot)→bytes|null, now() }
 */
async function listEvent(listing, record, deps) {
  const results = {};
  const todo = PLATFORMS.filter(p => (!deps.onlyPlatform || p === deps.onlyPlatform) &&
    (!deps.platforms || deps.platforms.includes(p)) && !(record && record[p] && DONE.has(record[p].state) &&
      !(p === 'bookmyshow' && bmsLinkedElsewhere(record[p], listing.title))));
  if (!todo.length) return results;
  const at = () => new Date(deps.now()).toISOString();

  // Raw Drive bytes, downloaded once.
  const raw = {};
  const needed = new Set(todo.flatMap(p => ({
    highape: ['square', 'highape'], sortmyscene: ['square', 'highape', 'instaPost', 'instaStory'],
    bookmyshow: ['bmsH', 'bmsV'], eventbrite: ['bmsH', 'square'],
    skillbox: ['instaPost', 'square', 'highape'],
  })[p]));
  for (const slot of needed) {
    try { raw[slot] = await deps.downloadImage(slot); } catch { raw[slot] = null; }
  }

  let browser = null;
  let context = null;
  const needBrowser = todo.includes('sortmyscene') || todo.includes('bookmyshow') || todo.includes('skillbox');
  const imgs = {};
  try {
    if (needBrowser || raw.square || raw.highape) {
      ({ browser, context } = await browserLib.launch({ proxyUrl: deps.creds.proxyUrl, sessionTag: browserLib.sessionTag('hod') }));
      const sq = raw.highape || raw.square;
      const conv = async (bytes, opts, max) => {
        if (!bytes) return null;
        try { return max ? await browserLib.jpegUnder(context, bytes, opts, max) : await browserLib.toJpeg(context, bytes, opts); } catch { return null; }
      };
      imgs.highapeCover = await conv(sq, { w: 1080, h: 1080, fit: 'cover' }, 2 * 1024 * 1024);
      imgs.smsSquare = await conv(raw.square || raw.highape, { w: 1080, h: 1080, fit: 'cover' }, 900 * 1024);
      imgs.smsPost = await conv(raw.instaPost, { w: 1080, h: 1350, fit: 'cover' }, 900 * 1024);
      imgs.smsStory = await conv(raw.instaStory, { w: 1080, h: 1920, fit: 'cover' }, 1200 * 1024);
      imgs.bmsH = await conv(raw.bmsH, { w: 1920, h: 960, fit: 'cover' }, 1000 * 1000);
      imgs.bmsV = await conv(raw.bmsV, { w: 1000, h: 1500, fit: 'cover' }, 1000 * 1000);
      imgs.wide = await conv(raw.bmsH || raw.square, { w: 2160, h: 1080, fit: raw.bmsH ? 'cover' : 'inside' }, 4 * 1024 * 1024);
    }

    if (todo.includes('highape')) {
      try {
        const c = highape.makeClient();
        await c.login(deps.creds.email, deps.creds.password);
        const hit = sameDate(await readWithRetry(() => highape.listExisting(c)), listing.date);
        if (hit) results.highape = { state: ['publish', 'published', 'active', 'live'].includes(hit.status) ? 'live' : 'listed', id: String(hit.id), url: hit.url, name: hit.name, status: hit.status, at: at() };
        else {
          const r = await highape.createEvent(c, listing, { square: imgs.highapeCover || sq(raw) }, { test: !!deps.test });
          results.highape = { state: ['publish', 'published', 'active', 'live'].includes(r.status) ? 'live' : 'listed',
            id: String(r.id), url: r.url, status: r.status, note: 'HighApe reviews new events before they show.', at: at() };
        }
      } catch (e) { results.highape = { ...failure(e), at: at() }; }
    }

    if (todo.includes('eventbrite')) {
      try {
        const call = eventbrite.makeClient(deps.creds.eventbriteToken);
        const hit = sameDate(await readWithRetry(() => eventbrite.listExisting(call)), listing.date);
        if (hit) results.eventbrite = { state: 'existing', status: hit.status, id: hit.id, url: hit.url, name: hit.name, at: at() };
        else {
          const r = await eventbrite.createEvent(call, listing, { wide: imgs.wide || raw.bmsH || raw.square }, { test: !!deps.test });
          results.eventbrite = { state: 'live', id: r.id, url: r.url, at: at() };
        }
      } catch (e) { results.eventbrite = { ...failure(e), at: at() }; }
    }

    if (todo.includes('skillbox')) {
      try {
        const c = skillbox.makeClient();
        await c.login(deps.creds.password);
        const hit = sameDate(await readWithRetry(() => skillbox.listExisting(c)), listing.date);
        if (hit) results.skillbox = { state: 'existing', status: hit.published ? 'live' : 'draft', id: hit.id, url: hit.url, name: hit.name, at: at() };
        else {
          const cover = imgs.smsPost || imgs.smsSquare || raw.instaPost || raw.square || raw.highape;
          const r = await skillbox.createEvent(c, listing, { cover }, { test: !!deps.test });
          results.skillbox = { state: 'live', id: r.id, url: r.url, at: at() };
        }
      } catch (e) { results.skillbox = { ...failure(e), at: at() }; }
    }

    if (todo.includes('sortmyscene')) {
      try {
        const s = await sms.open(context);
        await s.login(deps.creds.email, deps.creds.password);
        const hit = sameDate((await readWithRetry(() => sms.listExisting(s))).filter(e => !e.draft), listing.date);
        if (hit) results.sortmyscene = { state: 'existing', status: 'live', id: hit.id, url: hit.url, name: hit.name, at: at() };
        else {
          const r = await sms.createEvent(s, listing, {
            square: imgs.smsSquare, squareMime: 'image/jpeg',
            instaPost: imgs.smsPost, instaPostMime: 'image/jpeg',
            instaStory: imgs.smsStory, instaStoryMime: 'image/jpeg',
          }, { test: !!deps.test });
          results.sortmyscene = { state: 'live', id: r.id, url: r.url, at: at() };
        }
        await s.page.close().catch(() => {});
      } catch (e) { results.sortmyscene = { ...failure(e), at: at() }; }
    }

    if (todo.includes('bookmyshow')) {
      results.bookmyshow = await listBms(context, listing, imgs, deps, at, record && record.bookmyshow);
    }
  } catch (e) {
    // Browser launch itself failed: mark the browser platforms, keep the rest.
    for (const p of todo) if (!results[p]) results[p] = { ...failure(e), at: at() };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
  return results;
}

function sq(raw) { return raw.highape || raw.square; }

async function listBms(context, listing, imgs, deps, at, prior) {
  let draftId = '';
  let session;
  if (!bms.validPrices(listing.bmsPrices)) {
    return { state: 'failed', step: 'price', error: 'Set BookMyShow prices (above ₹100) on the Listings page first.', at: at() };
  }
  try {
    session = await bms.open(context, deps.bmsAuth);
    const login = await session.login(deps.creds.bmsMobile, deps.creds.password);
    if (login.otp) return { state: 'needs_otp', error: 'BookMyShow asked for an OTP.', at: at() };
    const existing = await readWithRetry(() => bms.listExisting(session));
    // Any BookMyShow entry on this date (live, in review, on hold or the
    // owner's own draft) counts as already listed. The only exception is a
    // draft the bot itself left behind in a failed earlier attempt.
    for (const e of existing.filter(x => x.date === listing.date && bmsSameName(x.name, listing.title))) {
      if (!deps.test && e.status === 'draft') return { state: 'needs_attention',
        draftId: e.draftId, eventCode: e.eventCode, url: e.url || '',
        error: 'An existing BookMyShow draft was found for this date. Review/complete it in BookMyShow; it was not deleted or duplicated.', at: at() };
      if (!deps.test) return { state: ['active', 'live', 'published'].includes(String(e.status).toLowerCase()) ? 'live' : 'review',
        id: e.eventCode || e.draftId, draftId: e.draftId, eventCode: e.eventCode, url: e.url, name: e.name, status: e.status, at: at() };
    }
    const r = await bms.createDraft(session, listing, { bmsH: imgs.bmsH, bmsV: imgs.bmsV });
    draftId = r.draftId;
    if (deps.test) {
      // Sandbox test: never send a test event to BookMyShow's review team.
      const deleted = await bms.deleteDraft(session, r.draftId, r.eventCode);
      return { state: 'test_deleted', draftId: r.draftId, deleted, at: at() };
    }
    await bms.setStatus(session, r.draftId, 'review');
    return { state: 'review', draftId: r.draftId, eventCode: r.eventCode || '', url: '', note: 'Waiting for BookMyShow approval; the bot publishes it automatically.', at: at() };
  } catch (e) {
    return { ...failure(e), draftId, at: at() };
  } finally {
    if (session) await session.page.close().catch(() => {});
  }
}

/**
 * Checks BookMyShow drafts in review and publishes the approved ones.
 * rows: [{ key, draftId, eventCode }] → [{ key, state, url?, eventCode?, reason? }]
 */
// BMS status words vary by screen ("inactive", "READY TO PUBLISH", "readyToPublish").
const normStatus = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const READY = new Set(['inactive', 'readytopublish', 'approved', 'ready']);
const REJECTED = new Set(['onhold', 'rejected', 'editrequired', 'changesrequired']);
const LIVE = new Set(['active', 'live', 'published']);
const statusTools = require('./bms-status');

async function pollBms(rows, deps) {
  if (!rows.length) return [];
  const { browser, context } = await browserLib.launch({ proxyUrl: deps.creds.proxyUrl, sessionTag: browserLib.sessionTag('bmsp') });
  const out = [];
  try {
    const session = await bms.open(context, deps.bmsAuth);
    const login = await session.login(deps.creds.bmsMobile, deps.creds.password);
    if (login.otp) return rows.map(r => ({ key: r.key, state: 'needs_otp' }));
    // One call for the whole Drafts tab: after approval BMS may stop answering
    // the per-draft synopsis, but the list still shows status + ET code.
    let listed = new Map();
    if (deps.reconcile) {
      const existing = await bms.listExisting(session);
      for (const row of rows) {
        const matches = existing.filter(e => (row.draftId && row.draftId === e.draftId) ||
          (row.eventCode && row.eventCode === e.eventCode) ||
          (!row.draftId && !row.eventCode && row.data?.date === e.date && (!row.data?.title || bmsSameName(e.name, row.data.title))));
        const match = statusTools.mergeMatches(matches);
        if (match) {
          Object.assign(row, { draftId: match.draftId, eventCode: match.eventCode });
          listed.set(row.draftId || row.eventCode, match);
        }
      }
    }
    if (!deps.reconcile) try { listed = await bms.draftStatuses(session); } catch (e) { console.warn('[bmsPoll] draft list failed', content.shortError(e && e.message)); }
    for (const row of rows) {
      let status = '';
      try {
        if (!row.draftId && !row.eventCode) {
          out.push({ key: row.key, state: 'needs_attention', reason: 'No unique matching BookMyShow listing found. Check the provider dashboard.' });
          continue;
        }
        const syn = await bms.synopsis(session, row).catch(() => null);
        const meta = (syn && syn.meta) || {};
        const fromList = listed.get(row.draftId) || (row.eventCode && listed.get(row.eventCode)) || {};
        status = statusTools.effectiveStatus(fromList.status, meta.eventStatus || meta.status || (syn && syn.status));
        const code = meta.eventCode || fromList.eventCode || row.eventCode || '';
        if (!status) { out.push({ key: row.key, state: 'review', error: 'not_found' }); continue; }
        if (['past', 'ended', 'expired'].includes(status)) {
          out.push({ key: row.key, state: 'ended', draftId: row.draftId, eventCode: code, url: meta.eventUrl || fromList.url || '' });
        } else if (LIVE.has(status)) {
          out.push({ key: row.key, state: 'live', draftId: row.draftId, eventCode: code, url: meta.eventUrl || fromList.url || row.data?.platforms?.bookmyshow?.url || '' });
        } else if (READY.has(status) && deps.allowPublish === false) {
          out.push({ key: row.key, state: 'review', status, reason: status === 'inactive'
            ? 'BookMyShow reports inactive, which does not confirm approval. Publish approved events will ask BookMyShow to activate eligible events.'
            : 'Approved by BookMyShow. Click Publish approved BookMyShow events now.' });
        } else if (READY.has(status) && !(row.data?.date < deps.today)) {
          await bms.setStatus(session, code || row.draftId, 'active');
          const after = await bms.synopsis(session, { draftId: row.draftId, eventCode: code }).catch(() => null);
          const m2 = (after && after.meta) || {};
          const afterStatus = normStatus(m2.eventStatus || m2.status || after?.status);
          out.push({ key: row.key, state: LIVE.has(afterStatus) ? 'live' : 'review',
            status: afterStatus || status, draftId: row.draftId, eventCode: m2.eventCode || code,
            url: m2.eventUrl || fromList.url || '', publishRequested: true,
            reason: LIVE.has(afterStatus) ? '' : 'Publish request accepted; live status is not confirmed yet.' });
        } else if (REJECTED.has(status)) {
          out.push({ key: row.key, state: 'rejected', status, reason: content.shortError(rejectionReasons(syn && syn.moderation) || 'BookMyShow asked for changes.') });
        } else {
          out.push({ key: row.key, state: 'review', status });
        }
      } catch (e) {
        out.push({ key: row.key, state: 'review', status, error: content.shortError(e && e.message) });
      }
    }
    // One fresh provider-list read for the whole batch after accepted publishes.
    // The per-draft synopsis can remain stale after an event moves to Live.
    if (out.some(r => r.publishRequested && r.state !== 'live')) {
      try {
        const fresh = await bms.listExisting(session);
        for (const r of out.filter(x => x.publishRequested && x.state !== 'live')) {
          const match = statusTools.mergeMatches(fresh.filter(e =>
            (r.eventCode && e.eventCode === r.eventCode) || (r.draftId && e.draftId === r.draftId)));
          if (match && LIVE.has(normStatus(match.status))) Object.assign(r, {
            state: 'live', status: match.status, url: match.url || r.url, reason: '',
          });
        }
      } catch {
        for (const r of out.filter(x => x.publishRequested && x.state !== 'live'))
          r.reason = 'Publish request accepted, but the live-status confirmation failed. Refresh status; do not create another event.';
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  // Visible in Cloud Logs so a stuck "ready to publish" can be diagnosed.
  for (const r of out) console.log('[bmsPoll]', r.key, r.state, r.status || '', r.error || '');
  return out;
}

/** Collects BMS moderation rejectionReasons from anywhere in the object. */
function rejectionReasons(moderation) {
  const out = [];
  (function walk(x, depth) {
    if (!x || typeof x !== 'object' || depth > 6) return;
    if (Array.isArray(x.rejectionReasons)) {
      for (const r of x.rejectionReasons) out.push(typeof r === 'string' ? r : (r && (r.content || r.reason || r.label || r.text)) || '');
    }
    for (const v of Object.values(x)) walk(v, depth + 1);
  })(moderation, 0);
  return [...new Set(out.filter(Boolean))].join('; ');
}

async function verifyBmsOtp(otp, deps) {
  const { browser, context } = await browserLib.launch({ proxyUrl: deps.creds.proxyUrl, sessionTag: browserLib.sessionTag('hod') });
  try {
    const session = await bms.open(context, deps.bmsAuth);
    return await session.verifyOtp(otp);
  } finally { await browser.close(); }
}
module.exports = { PLATFORMS, DONE, listEvent, bmsSameName, bmsLinkedElsewhere, pollBms, sameDate, readWithRetry, verifyBmsOtp };
