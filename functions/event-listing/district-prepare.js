'use strict';
const p = require('./platforms/district-publisher');
const overview = require('./district-overview');
const { visibleText, cleanDescription, descriptionLines, prohibitedLine } = require('./district-content');
const VENUE = overview.VENUE;
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
function verify(e, expected) {
  const v = e.venues?.[0], s = v?.shows?.[0];
  const items = (s?.items_for_sale || []).flatMap(g => g.items || []);
  const price = expected.prices || p.prices(expected.date);
  const matches = (kind, count) => items.filter(t => t.price === price[kind] &&
    t.inventory_multiplier === count &&
    t.finite_amount_available === 100 &&
    t.services?.length === 1 && t.services[0].service_type === 'COVER_CHARGE' && t.services[0].price === price[kind]).length === 1;
  const start = Date.parse(`${expected.date}T${expected.startTime}:00+05:30`) / 1000;
  const endDate = p.buildDraftPayload({ title: expected.title, date: expected.date,
    startTime: expected.startTime, endTime: expected.endTime, slug: 'check' }).shows[0].end_date;
  const end = Date.parse(`${endDate}T${expected.endTime}:00+05:30`) / 1000;
  return e.name === expected.title && e.venues?.length === 1 && String(v.restaurant_id) === VENUE
    && v.shows.length === 1 && s.start_utc_timestamp === start && s.end_utc_timestamp === end
    && !!e.cover_image && !!e.horizontal_cover_image && !!visibleText(e.description)
    && items.length === 2 && matches('stag', 1) && matches('couple', 2);
}
function description(expected) {
  const text = cleanDescription(expected.description || '')
    .replace(/cover charges applicable at venue/gi, 'Cover is redeemable on food and beverages');
  const title = cleanDescription(expected.title);
  return `<p><strong>${escape(title || 'Live music at HOD')}</strong></p>` +
    (text ? `<p>${escape(text).replace(/\n/g, '<br>')}</p>` : '') +
    '<p>Experience live music and nightlife at HOD, with Bollywood, Hip-Hop and Electronic music. Enjoy the performances and spend an evening with friends.</p>';
}
async function prepare({ client, id, expected, ref, getImages, useReference = false }) {
  let e = await client.readDraft(id);
  // Never edit or resubmit a manually submitted, approved or live listing.
  if (e.event_state !== 'draft') return { event: e, ready: verify(e, expected) };
  if (e.name !== expected.title) throw new p.DistrictError('draft title changed — check Publisher');
  if ((e.venues || []).reduce((n, v) => n + (v.shows?.length || 0), 0) > 1)
    throw new p.DistrictError('multiple shows found — keep only the intended show in Publisher; nothing was changed');
  let reference;
  if (overview.missing(e).length) {
    if (!useReference) throw new p.DistrictError('overview incomplete — confirm reuse of the completed HOD listing settings');
    reference = await client.readDraft(overview.REFERENCE);
    overview.assertReference(reference);
    if (!overview.tags(e).length) {
      await client.saveCategories(id, overview.tags(reference));
      e = await client.readDraft(id);
    }
  }
  const extra = reference ? overview.fieldsFromReference(e, reference, expected) : {};
  const config = await client.guideConfig(e);
  Object.assign(extra, overview.contentDefaults({ ...e, ...extra }, config));
  let record = (await ref.get()).data() || {};
  const emptyShow = !(e.venues || []).some(v => v.shows?.some(s =>
    s.items_for_sale?.some(g => g.items?.length)));
  const useCoverBusiness = e.business_type === 'event' && emptyShow;
  if (useCoverBusiness && (record.stagId || record.coupleId))
    throw new p.DistrictError('unattached tickets require review before changing cover setup');
  if (!e.cover_image || !e.horizontal_cover_image) {
    const art = await getImages();
    if (!e.cover_image && !record.coverImage) { record.coverImage = await client.uploadImage(art.vertical, true); await ref.set({ coverImage: record.coverImage }, { merge: true }); }
    if (!e.horizontal_cover_image && !record.horizontalImage) { record.horizontalImage = await client.uploadImage(art.horizontal, false); await ref.set({ horizontalImage: record.horizontalImage }, { merge: true }); }
  }
  const legacy = `<p>${escape(expected.title)}</p><p>Join us at HOD, Koramangala, Bengaluru.</p>`;
  if (useCoverBusiness || Object.keys(extra).length || !visibleText(e.description) || e.description === legacy || !e.cover_image || !e.horizontal_cover_image || !e.brand_id) {
    await client.updateDraftDetails(id, {
      expectedRevision: e.__v, overview: extra, useCoverBusiness,
      brandId: overview.BRAND, categoryId: '539ff9f2e8883623584e8554', groupId: '539ff9f2e8883623584e8554',
      city: 'Bangalore', coverImage: record.coverImage || e.cover_image,
      horizontalImage: record.horizontalImage || e.horizontal_cover_image,
      description: description(expected), replaceLegacyDescription: e.description === legacy,
      venue: { restaurantId: VENUE, name: 'HOD - House Of Dopamine | Koramangala 7th Block, Bangalore',
        address: 'HOD, Koramangala, Bengaluru', geolocation: { latitude: 12.9339, longitude: 77.6149 } },
    });
    e = await client.readDraft(id);
  }
  if (useCoverBusiness && e.business_type !== 'dining_experiences')
    throw new p.DistrictError('cover-compatible listing type did not save — no tickets were created');
  const missing = overview.missing(e);
  if (missing.length) throw new p.DistrictError(`overview incomplete: ${missing.join(', ')} — open the existing draft`);
  if (overview.requiredGuideMissing(e, config).length)
    throw new p.DistrictError('required Event Guide answers missing — complete the existing draft in Publisher');
  if (Object.keys(overview.contentDefaults(e, config)).length)
    throw new p.DistrictError('Instagram or music genres did not save — nothing was submitted');
  if (!visibleText(e.description))
    throw new p.DistrictError('description did not save — nothing was submitted');
  if (descriptionLines(e.description).some(prohibitedLine))
    throw new p.DistrictError('description contains contact details, links, dates, times or prices prohibited by District — edit the existing description before submitting');
  const show = e.venues?.[0]?.shows?.[0];
  const dates = p.buildDraftPayload({ ...expected, slug: 'check' }).shows[0];
  if (e.venues?.length !== 1 || String(e.venues[0].restaurant_id) !== VENUE ||
      e.venues[0].shows?.length !== 1 ||
      show.start_utc_timestamp !== Date.parse(`${expected.date}T${expected.startTime}:00+05:30`) / 1000 ||
      show.end_utc_timestamp !== Date.parse(`${dates.end_date}T${expected.endTime}:00+05:30`) / 1000)
    throw new p.DistrictError('show date, time or venue differs — no tickets were created');
  const items = (e.venues?.[0]?.shows?.[0]?.items_for_sale || []).flatMap(g => g.items || []);
  if (items.length && !verify(e, expected)) {
    const price = expected.prices || p.prices(expected.date);
    throw new p.DistrictError(`existing tickets differ — require two Cover Charge tickets: STAG ₹${price.stag} admits 1, COUPLE ₹${price.couple} admits 2, inventory 100 each; no tickets were replaced`);
  }
  if (!items.length) {
    const ids = [];
    for (const kind of ['stag', 'couple']) {
      record = (await ref.get()).data() || {};
      if (record[kind + 'Attempted'] && !record[kind + 'Id'] && record[kind + 'Outcome'] !== 'rejected')
        throw new p.DistrictError('ticket creation outcome uncertain — check the existing draft');
      let itemId = record[kind + 'Id'];
      if (!itemId) {
        await ref.set({ [kind + 'Attempted']: true, [kind + 'Outcome']: 'unknown' }, { merge: true });
        try {
          itemId = await client.saveTicket(e, p.buildTicket({ eventId: id, date: expected.date, ticketPrices: expected.prices,
            endTimestamp: e.venues[0].shows[0].end_utc_timestamp, kind, generation: record.ticketGeneration || 0 }));
          await ref.set({ [kind + 'Id']: itemId, [kind + 'Outcome']: 'confirmed' }, { merge: true });
        } catch (error) {
          if (error instanceof p.DistrictError && [400, 401, 403, 404, 422].includes(error.status))
            await ref.set({ [kind + 'Outcome']: 'rejected', [kind + 'Status']: error.status }, { merge: true });
          // No response, timeout, conflict or malformed success stays uncertain.
          throw error;
        }
      }
      ids.push(itemId);
    }
    await client.attachTickets(e, ids);
  }
  e = await client.readDraft(id);
  if (!verify(e, expected) || overview.missing(e).length) throw new p.DistrictError('draft verification incomplete — nothing was submitted');
  return { event: e, ready: true };
}
async function image(context, bytes, w, h) {
  const page = await context.newPage();
  try {
    const encoded = await page.evaluate(async ({ data, w, h }) => {
      const img = new Image();
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('Artwork could not be decoded.')); img.src = 'data:image/*;base64,' + data; });
      const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
      const scale = Math.min(w / img.width, h / img.height);
      const dw = Math.round(img.width * scale), dh = Math.round(img.height * scale);
      ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
      return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
    }, { data: Buffer.from(bytes).toString('base64'), w, h });
    return Buffer.from(encoded, 'base64');
  } finally { await page.close(); }
}
module.exports = { prepare, verify, VENUE, image, description };
