'use strict';

const crypto = require('crypto');
const RECIPIENTS = ['919611111261', '919611111126', '919611111072', '919611111527'];
const PLATFORMS = ['bookmyshow', 'highape', 'sortmyscene', 'eventbrite', 'skillbox', 'district'];
const LABELS = ['BookMyShow', 'HighApe', 'SortMyScene', 'Eventbrite', 'SkillBox', 'District'];
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const live = (row, platform) => row && (platform !== 'district' || row.state === 'live') && (row.state === 'live' ||
  (platform === 'highape' && ['listed', 'existing'].includes(row.state)) ||
  (row.state === 'existing' && ['live', 'publish', 'published', 'active', 'public'].includes(row.status))) &&
  /^https:\/\//.test(row.url || '');

function messages(month, rows, max = 3800) {
  const chunks = [];
  // Preserve the original payload/fingerprint for already-public batches, so
  // this policy change does not resend an unchanged completed month's summary.
  const submissionOnly = rows.some(row => !live(row.platforms?.highape));
  let current = submissionOnly
    ? `HOD — event listing links — ${month}\nHighApe counts as listed on submission; its public review may still be pending.\n`
    : `HOD — all platforms live — ${month}\n`;
  for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    const date = new Date(row.date + 'T12:00:00Z').toLocaleDateString('en-IN',
      { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
    const block = `\n${date}\n${row.title}\n` +
      PLATFORMS.map((p, i) => `${LABELS[i]}: ${row.platforms[p].url}`).join('\n') + '\n';
    // Split at line boundaries rather than silently dropping events/links.
    for (const line of block.split('\n')) {
      if (line.length > max) throw new Error('listing_summary_link_too_long');
      if (current.length + line.length + 1 > max) { chunks.push(current); current = ''; }
      current += line + '\n';
    }
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

async function notify({ db, month, events, records, send, now = Date.now() }) {
  const byId = new Map(records.map(r => [r.eventId, r]));
  const rows = events.map(e => byId.get(e.id));
  if (!events.length || rows.some(r => !r || r.lockUntil > now ||
      !PLATFORMS.every(p => live(r.platforms?.[p], p)))) {
    return { sent: false, reason: 'awaiting_live', text: 'Some events are not confirmed live with links on every platform.' };
  }
  const config = await db.doc('private_event_listing/notifications').get();
  const settings = config.exists ? config.data() : {};
  const template = settings.templateName || 'hod_event_listing_summary';
  const chunks = messages(month, rows, template ? 900 : 3800);
  const fingerprint = hash(chunks);
  const failures = [];
  for (const to of RECIPIENTS) for (let i = 0; i < chunks.length; i++) {
    const ref = db.collection('private_event_listing_notifications').doc(hash([month, fingerprint, to, i]));
    let claimed = false;
    let previous;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      previous = snap.exists ? snap.data().state : null;
      // Unknown delivery is never blindly repeated. Definite failures may be
      // retried via a later manual check; provider idempotency is unavailable.
      if (previous && previous !== 'failed') return;
      claimed = true;
      tx.set(ref, { state: 'sending', month, part: i + 1, startedAt: now });
    });
    if (!claimed) {
      if (previous !== 'sent') failures.push({ part: i + 1, reason: 'delivery_unconfirmed' });
      continue;
    }
    let result;
    try { result = await send(`Part ${i + 1}/${chunks.length} | ${chunks[i]}`, to, template, settings.language || 'en'); }
    catch { result = { sent: false, reason: 'delivery_unconfirmed' }; }
    const state = result.sent ? 'sent' : result.reason === 'delivery_unconfirmed' ? 'unknown' : 'failed';
    await ref.set({ state, reason: result.reason || '', finishedAt: Date.now() }, { merge: true });
    if (!result.sent) failures.push({ part: i + 1, reason: result.reason });
  }
  return { sent: failures.length === 0, reason: failures[0]?.reason, failures, parts: chunks.length };
}

module.exports = { notify, messages, live, RECIPIENTS };
