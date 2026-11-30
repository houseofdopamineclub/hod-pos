'use strict';
const crypto = require('node:crypto');
const { store } = require('./district-store');
const publisher = require('./platforms/district-publisher');
const partner = require('./district-partner');
const preparation = require('./district-prepare');
const EMAIL = 'houseofdopamineclub@gmail.com';
const TRIAL_SOURCE = 'ev_drive_260cdfb0775c08d1f3024648096ebb79817ecefda4b0df99';
const TRIAL_ID = '6af2fe0b58c0eee848ecfdf5';

function publicState(row, now) {
  const auth = value => ({ verified: !!value?.verified && value.until > now,
    pending: !!value?.pending, expired: !!value?.pending && value.expires <= now,
    alertSent: value?.alertSent ?? null });
  const batch = row.batch ? { ...row.batch } : null;
  if (batch?.status === 'completed' && batch.events.some(e => ['error', 'unknown', 'rejected', 'needs_attention'].includes(e.state))) batch.status = 'needs_attention';
  if (batch && batch.expiresAt <= now && ['running', 'waiting_login'].includes(batch.status)) batch.status = 'expired';
  const publisherAuth = auth(row.publisher);
  publisherAuth.reconnectRequired = publisherAuth.verified && !row.publisher?.session?.userId;
  return { publisher: publisherAuth, partner: auth(row.partner), batch, release: 'district-description-safe-20261111' };
}
function clock(s) {
  const m = String(s || '').trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
  if (!m) throw new Error('Event time is missing or invalid.');
  let h = Number(m[1]); const min = Number(m[2]);
  if (min > 59 || (m[3] ? h < 1 || h > 12 : h > 23)) throw new Error('Invalid event time.');
  if (m[3]) h = h % 12 + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}
function safeError(error) {
  if (error instanceof publisher.DistrictError) return error.message;
  // Our own known stops are safe and useful to show (owner saw only the generic line on 30 Nov 2026
  // when the real cause was missing artwork in the Drive day folder).
  if (error?.code === 'district_artwork_missing') return 'No "bookmyshow H" and "bookmyshow V" images found in the Drive day folder. Nothing was submitted.';
  if (['Draft is not ready.', 'Multiple matching District events require review.', 'Existing event has a different schedule. Review before creating.'].includes(error?.message)) return error.message;
  return 'District could not confirm this operation. Check the existing draft before retrying.';
}
async function handle({ db, body, uid, deps, notify }) {
  const now = deps.now || Date.now, vault = store(db, now);
  return vault.locked(async () => {
    const row = await vault.read();
    const save = () => vault.save(row);
    const client = () => publisher.makeClient({ session: row.publisher?.session });
    const requireBatch = (readOnly = false) => {
      if (!row.batch || body.batchId !== row.batch.id) throw new Error('Refresh District before continuing.');
      if (!readOnly && row.batch.expiresAt <= now()) throw new Error('This batch expired. Existing drafts are retained.');
      if (!readOnly && row.batch.status === 'cancelled') throw new Error('This batch was cancelled.');
      return row.batch;
    };
    switch (body.command) {
      case 'status': break;
      case 'requestOtp': {
        if (!['publisher', 'partner'].includes(body.kind)) throw new Error('Invalid login type.');
        const kind = body.kind;
        const prior = row[kind] || {};
        if (prior.requestedAt > now() - 60000 || prior.attempts >= 5 && prior.expires > now())
          throw new Error('Please wait before requesting another code.');
        row[kind] = { pending: true, requestedAt: now(), expires: now() + 10 * 60000, attempts: 0 };
        await save(); // Persist the send attempt before contacting the provider.
        row[kind].session = kind === 'publisher' ? (await publisher.makeClient().requestOtp(EMAIL)).session
          : await partner.client().requestOtp(EMAIL);
        await save();
        const sent = notify ? await notify('District needs a login code. Open POS > Events > Listings > District. Enter the code from HOD email in POS, not WhatsApp.').catch(() => ({ sent: false })) : { sent: false };
        row[kind].alertSent = !!sent?.sent; await save();
        break;
      }
      case 'verifyOtp': {
        const a = row[body.kind];
        if (!['publisher', 'partner'].includes(body.kind) || !a?.pending || a.expires <= now() || a.attempts >= 5)
          throw new Error('Request a new District login code.');
        if (!(body.kind === 'publisher' ? /^\d{6}$/ : /^[A-Za-z0-9]{6}$/).test(body.otp || '')) throw new Error('Enter the six-character login code.');
        a.attempts++; await save();
        if (body.kind === 'publisher') a.session = (await client().verifyOtp(EMAIL, body.otp)).session;
        else a.session = await partner.client(a.session).verifyOtp(EMAIL, body.otp);
        a.pending = false; a.verified = true; a.until = now() + 8 * 3600000;
        if (row.batch?.status === 'waiting_login' && row.batch.expiresAt > now() && row.publisher?.verified && row.publisher?.session?.userId) row.batch.status = 'running';
        await save();
        break;
      }
      case 'start': {
        if (!Array.isArray(body.events) || !body.events.length || body.events.length > 40)
          throw new Error('Select between 1 and 40 upcoming events.');
        if (!['draft', 'submit'].includes(body.mode)) throw new Error('Choose draft or submit.');
        if (row.batch && ['running', 'waiting_login'].includes(row.batch.status) && row.batch.expiresAt > now())
          throw new Error('Finish or cancel the current District batch first.');
        const seen = new Set(), events = [];
        for (const input of body.events) {
          if (!input || typeof input.eventId !== 'string' || input.eventId.includes('/') || input.eventId.length > 200)
            throw new Error('Invalid event selection.');
          if (seen.has(input.eventId)) continue;
          seen.add(input.eventId);
          const ev = await deps.readEvent(input.eventId, input.date);
          if (ev.date < new Date(now() + 330 * 60000).toISOString().slice(0, 10)) throw new Error('Past events cannot be listed.');
          const priceSettings = (await db.doc('private_event_listing/settings').get()).data() || {};
          const ticketPrices = require('./pricing').forDate(priceSettings, ev.date);
          if (ticketPrices.stag <= 0 || ticketPrices.couple <= 0) throw new Error('District cover tickets require positive prices.');
          const title = String(ev.title || ev.name || '').trim();
          const startTime = clock(ev.time), endTime = clock(ev.endTime);
          publisher.buildDraftPayload({ title, date: ev.date, startTime, endTime, slug: 'validation' });
          events.push({ eventId: input.eventId, date: ev.date, title, startTime, endTime, state: 'queued', prices: ticketPrices });
        }
        row.batch = { id: crypto.randomUUID(), status: 'running', mode: body.mode, approveVenue: body.mode === 'submit' && body.approveVenue === true, useReference: body.useReference === true, events,
          expiresAt: now() + 2 * 3600000, createdBy: uid };
        await save(); break;
      }
      case 'cancel': {
        requireBatch().status = 'cancelled'; await save(); break;
      }
      case 'advance': {
        const batch = requireBatch();
        if (!row.publisher?.verified || row.publisher.until <= now() || !row.publisher.session?.userId) {
          batch.status = 'waiting_login'; await save(); break;
        }
        const event = batch.events.find(e => e.state === 'queued');
        if (!event) {
          const pending = batch.approveVenue && batch.events.find(e => e.state === 'awaiting_venue_approval');
          if (pending) {
            if (!row.partner?.verified || row.partner.until <= now()) {
              batch.status = 'waiting_login'; await save(); break;
            }
            const current = await client().readDraft(pending.districtId);
            const source = await deps.readEvent(pending.eventId, pending.date);
            if (String(source.title || source.name || '').trim() !== pending.title ||
              clock(source.time) !== pending.startTime || clock(source.endTime) !== pending.endTime ||
              current.event_state !== 'in_review_from_restaurant' || !preparation.verify(current, pending)) {
              pending.state = 'unknown'; pending.message = 'Approval paused: provider details changed. Check status manually.';
            } else {
              // Fence before the provider write. A lost response must never
              // cause an unattended second approval on Resume.
              pending.state = 'unknown'; pending.message = 'Approval request outcome not confirmed.'; await save();
              await partner.client(row.partner.session).approve(pending.districtId, preparation.VENUE);
              pending.state = (await client().getEvent(pending.districtId)).state;
              if (pending.state === 'awaiting_venue_approval') pending.state = 'unknown';
              pending.message = 'HOD approval requested. District moderation may still be pending.';
            }
            batch.status = batch.events.some(e => e.state === 'awaiting_venue_approval') ? 'running' : 'completed';
          } else batch.status = 'completed';
          await save(); break;
        }
        batch.status = 'running';
        const ref = db.doc('private_district_listings/' + event.eventId);
        const record = (await ref.get()).data() || {};
        const c = client();
        try {
          const source = await deps.readEvent(event.eventId, event.date);
          if (String(source.title || source.name || '').trim() !== event.title || clock(source.time) !== event.startTime || clock(source.endTime) !== event.endTime) throw new publisher.DistrictError('source schedule or title changed — start a fresh selection');
          let id = record.districtId || (event.eventId === TRIAL_SOURCE ? TRIAL_ID : '');
          if (!id && !record.attempted) {
            const found = await c.findByName(event.title);
            if (found.length > 1) throw new Error('Multiple matching District events require review.');
            if (found.length === 1) {
              const existing = await c.readDraft(found[0].id);
              const start = existing.venues?.[0]?.shows?.[0]?.start_utc_timestamp;
              if (start !== Date.parse(`${event.date}T${event.startTime}:00+05:30`) / 1000)
                throw new Error('Existing event has a different schedule. Review before creating.');
              id = found[0].id;
            }
          }
          if (!id && record.attempted) {
            event.state = 'unknown'; event.message = 'Previous create outcome is uncertain. No duplicate was created.';
          } else {
            if (!id) {
              const slug = 'hod-' + event.date + '-' + crypto.createHash('sha256').update(event.eventId).digest('hex').slice(0, 16);
              await ref.set({ eventId: event.eventId, date: event.date, slug, attempted: true, attemptedAt: now() }, { merge: true });
              id = await c.createDraft({ title: event.title, date: event.date,
                startTime: clock(source.time), endTime: clock(source.endTime), slug });
              await ref.set({ districtId: id }, { merge: true });
            }
            event.districtId = id;
            if (record.submitOutcome === 'unknown' && (await c.readDraft(id)).event_state === 'draft')
              throw new publisher.DistrictError('previous submission outcome uncertain — check Publisher before retrying');
            const expected = { ...event, description: source.description || '' };
            const prepared = await preparation.prepare({ client: c, id, expected, ref,
              getImages: () => deps.getImages(source), useReference: batch.useReference });
            if (batch.mode === 'submit' && prepared.event.event_state === 'draft') {
              if (!prepared.ready) throw new Error('Draft is not ready.');
              if (record.submitOutcome === 'unknown') throw new publisher.DistrictError('previous submission outcome uncertain — check Publisher before retrying');
              await ref.set({ submitAttempted: true, submitOutcome: 'unknown' }, { merge: true });
              try {
                await c.submit(id);
                await ref.set({ submitOutcome: 'accepted' }, { merge: true });
              } catch (error) {
                // A definite validation rejection is safe to correct and retry
                // explicitly. Timeout/5xx/transport errors stay fenced.
                if (error instanceof publisher.DistrictError && error.status >= 400 && error.status < 500)
                  await ref.set({ submitOutcome: 'rejected' }, { merge: true });
                throw error;
              }
            }
            const summary = await c.getEvent(id);
            event.publicUrl = summary.state === 'live' ? summary.url || '' : '';
            event.state = summary.state === 'draft' && prepared.ready ? 'ready' : summary.state;
            event.message = event.state === 'ready' ? 'Draft verified. Not submitted.' : 'Provider status confirmed.';
            if (batch.mode === 'submit' && event.state === 'ready') { event.state = 'needs_attention'; event.message = 'District still shows a draft. Submission is not confirmed; check Publisher.'; }
            await ref.set({ districtId: id, state: summary.state, checkedAt: now() }, { merge: true });
          }
        } catch (error) {
          event.state = 'error'; event.message = safeError(error);
        }
        if (!batch.events.some(e => e.state === 'queued' || batch.approveVenue && e.state === 'awaiting_venue_approval'))
          batch.status = 'completed';
        await save(); break;
      }
      case 'check': {
        const batch = requireBatch(true);
        if (!row.publisher?.verified || row.publisher.until <= now()) throw new Error('Log in to District first.');
        for (const e of batch.events.filter(e => e.districtId)) {
          try { const summary = await client().getEvent(e.districtId); e.state = summary.state; e.publicUrl = summary.state === 'live' ? summary.url || '' : ''; e.message = 'Status checked. Nothing was submitted.'; }
          catch (error) { e.message = safeError(error); }
        }
        await save(); break;
      }
      case 'approve': {
        const batch = requireBatch();
        if (!row.partner?.verified || row.partner.until <= now()) throw new Error('Log in to the HOD partner account first.');
        if (!row.publisher?.verified || row.publisher.until <= now()) throw new Error('Log in to District Publisher first.');
        for (const e of batch.events.filter(e => e.districtId && e.state === 'awaiting_venue_approval')) {
          const source = await deps.readEvent(e.eventId, e.date);
          if (String(source.title || source.name || '').trim() !== e.title) throw new Error('Source event changed.');
          const current = await client().readDraft(e.districtId);
          if (current.event_state !== 'in_review_from_restaurant' || !preparation.verify(current, e))
            throw new Error('Approval stopped: event details do not match this batch.');
          e.state = 'unknown'; e.message = 'Approval request outcome not confirmed.'; await save();
          await partner.client(row.partner.session).approve(e.districtId, preparation.VENUE);
          e.state = (await client().getEvent(e.districtId)).state;
          e.message = 'HOD approval requested. District moderation may still be pending.';
          await save();
        }
        break;
      }
      default: throw new Error('This District operation is not enabled.');
    }
    // Project the latest batch into the common per-event listing records.
    // Never expose sessions or private provider responses to the event panel.
    if (row.batch && ['start', 'advance', 'check', 'approve', 'cancel'].includes(body.command)) {
      for (const e of row.batch.events) {
        const key = `${e.date}_${String(e.eventId).replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 140);
        await db.doc('private_event_listings/' + key).set({
          eventId: e.eventId, date: e.date, title: e.title,
          platforms: { district: {
            state: e.state === 'error' ? 'failed' : e.state,
            url: e.state === 'live' ? e.publicUrl || '' :
              /^[a-f0-9]{24}$/.test(e.districtId || '') ? `https://publish.district.in/manage/${e.districtId}` : '',
            note: e.message || '', error: ['error', 'unknown', 'needs_attention'].includes(e.state) ? e.message || '' : '',
            at: new Date(now()).toISOString(),
          } },
        }, { merge: true });
      }
    }
    return publicState(row, now());
  });
}
// Explicit, bounded read-only provider refresh across the selected month.
// The encrypted batch is a work queue, not the registry of all District events.
async function reconcile({ db, month, eventId, date, now = Date.now() }) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) throw new Error('Invalid month');
  const row = await store(db, () => now).read();
  if (!row.publisher?.verified || row.publisher.until <= now)
    return { checked: 0, error: 'Reconnect District to refresh its statuses.' };
  const client = publisher.makeClient({ session: row.publisher.session });
  const snap = await db.collection('private_district_listings')
    .where('date', '>=', month + '-01').where('date', '<=', month + '-31').limit(120).get();
  let checked = 0, failed = 0;
  for (const doc of snap.docs) {
    const r = doc.data(), sourceId = r.eventId || doc.id;
    if (eventId && (sourceId !== eventId || r.date !== date)) continue;
    if (!/^[a-f0-9]{24}$/.test(r.districtId || '')) continue;
    try {
      const summary = await client.getEvent(r.districtId);
      const key = `${r.date}_${String(sourceId).replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 140);
      const ref = db.doc('private_event_listings/' + key);
      const previous = (await ref.get()).data()?.platforms?.district;
      const pendingFailure = summary.state === 'ready' && previous?.error;
      await ref.set({ eventId: sourceId, date: r.date, platforms: { district: {
        state: summary.state,
        url: summary.state === 'live' ? summary.url || '' :
          `https://publish.district.in/manage/${r.districtId}`,
        note: pendingFailure || 'Status checked with District. Nothing was submitted.',
        error: pendingFailure || '', at: new Date(now).toISOString(),
      } } }, { merge: true });
      checked++;
    } catch { failed++; } // Keep the last known status on read failure.
  }
  return { checked, failed };
}
module.exports = { handle, publicState, clock, reconcile };
