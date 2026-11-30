'use strict';

// Separate opt-in and run journal: the daily message and its settings are
// never changed by enabling or sending a monthly message.
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const crypto = require('crypto');
const daily = require('./report-core');
const { previousMonth, monthNights, monthReport, MONTHLY_TEMPLATE_NAME } = require('./monthly-core');
const { __test: { isBoss, sendTemplate } } = require('./handler');
const CONFIG = 'private_config/owner_monthly_whatsapp';
const DAILY_CONFIG = 'private_config/owner_daily_whatsapp';
const RUNS = 'owner_monthly_whatsapp_runs';
async function adminMonthly(req, res) {
  res.set('Cache-Control', 'no-store');
  res.set('Vary', 'Origin');
  const origin = req.headers.origin;
  if (origin && origin !== 'https://pos.hodclub.in') return res.status(403).json({ ok: false, error: 'forbidden_origin' });
  if (origin) res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  const db = admin.firestore();
  if (!(await isBoss(req, db))) return res.status(403).json({ ok: false, error: 'forbidden' });
  const action = req.body && req.body.action;
  if (!['get', 'save', 'preview'].includes(action)) return res.status(400).json({ ok: false, error: 'invalid_action' });
  const ref = db.doc(CONFIG);
  if (action === 'preview') {
    const month = previousMonth(Date.now());
    const snaps = await Promise.all(monthNights(month).map(async night => {
      const [v, g] = await Promise.all([db.doc(`daily_summaries/${night}`).get(), db.doc(`gst_night_summaries/${night}`).get()]);
      return { night, venue: v.exists ? v.data() : null, gst: g.exists ? g.data() : null };
    }));
    const { params, ...preview } = monthReport({ month, snapshots: snaps, now: Date.now() });
    return res.json({ ok: true, preview });
  }
  if (action === 'save') {
    const body = req.body;
    if (typeof body.enabled !== 'boolean' || !Number.isInteger(body.expectedRevision)
      || (body.enabled && (body.templateConfirmed !== true
        || body.templateName !== MONTHLY_TEMPLATE_NAME || body.templateLanguage !== 'en'))) {
      return res.status(400).json({ ok: false, error: 'invalid_monthly_settings' });
    }
    try {
      await db.runTransaction(async tx => {
        const [current, dailySnap] = await Promise.all([tx.get(ref), tx.get(db.doc(DAILY_CONFIG))]);
        const old = current.exists ? current.data() : {};
        if ((old.revision || 0) !== body.expectedRevision) throw new Error('settings_conflict');
        if (body.enabled) {
          if (!dailySnap.exists || dailySnap.data().enabled !== true
            || !monthSettings({ ...body, recipients: daily.storedRecipients(dailySnap.data()) })) {
            throw new Error('daily_recipients_not_ready');
          }
        }
        tx.set(ref, {
          enabled: body.enabled, templateName: MONTHLY_TEMPLATE_NAME, templateLanguage: 'en',
          templateConfirmed: body.enabled ? true : false,
          recipients: body.enabled ? daily.storedRecipients(dailySnap.data()) : (old.recipients || []),
          revision: body.expectedRevision + 1,
        }, { merge: true });
      });
    } catch (error) {
      return res.status(error.message === 'settings_conflict' ? 409 : 400)
        .json({ ok: false, error: error.message === 'settings_conflict' ? 'settings_conflict' : 'daily_recipients_not_ready' });
    }
  }
  const snap = await ref.get();
  const row = snap.exists ? snap.data() : {};
  return res.json({ ok: true, settings: {
    enabled: row.enabled === true, templateName: MONTHLY_TEMPLATE_NAME,
    templateLanguage: 'en', templateConfirmed: row.templateConfirmed === true,
    revision: row.revision || 0,
  } });
}

function monthSettings(row) {
  if (!row || row.enabled !== true || row.templateConfirmed !== true
    || row.templateName !== MONTHLY_TEMPLATE_NAME || row.templateLanguage !== 'en') return null;
  const recipients = daily.storedRecipients(row).filter(item => item.consent === true
    && /^\+[1-9]\d{7,14}$/.test(item.phone));
  if (!recipients.length || recipients.length > 20
    || new Set(recipients.map(item => item.phone)).size !== recipients.length) return null;
  return recipients;
}

async function runMonthly({ db, scheduledAt = Date.now(), now = Date.now(), send = sendTemplate }) {
  const month = previousMonth(scheduledAt);
  if (previousMonth(now) !== month) return { status: 'expired' };
  const ref = db.doc(`${RUNS}/${month}`);
  const configRef = db.doc(CONFIG);
  let config, recipients;
  const claimed = await db.runTransaction(async tx => {
    const [setting, existing, dailySetting] = await Promise.all([
      tx.get(configRef), tx.get(ref), tx.get(db.doc(DAILY_CONFIG)),
    ]);
    if (existing.exists || !setting.exists || !dailySetting.exists) return false;
    config = setting.data();
    recipients = monthSettings(config);
    if (!recipients) return false;
    // Monthly audience must remain a subset of the enabled, consented owner
    // list; the monthly toggle cannot create new unsanctioned destinations.
    const approved = daily.storedRecipients(dailySetting.data())
      .filter(item => item.consent).map(item => item.phone);
    if (!recipients.every(item => approved.includes(item.phone))) return false;
    tx.set(ref, {
      month, status: 'preparing', revision: config.revision || 0,
      at: new Date(now).toISOString(),
      recipients: Object.fromEntries(recipients.map(item => [
        crypto.createHash('sha256').update(item.phone).digest('hex'), { status: 'pending' },
      ])),
    });
    return true;
  });
  if (!claimed) return { status: 'skipped' };
  try {
    const nights = monthNights(month);
    const snaps = await Promise.all(nights.map(async night => {
      const [venue, gst] = await Promise.all([
        db.doc(`daily_summaries/${night}`).get(),
        db.doc(`gst_night_summaries/${night}`).get(),
      ]);
      return { night, venue: venue.exists ? venue.data() : null, gst: gst.exists ? gst.data() : null };
    }));
    const report = monthReport({ month, snapshots: snaps, now });
    if (report.status === 'NOT_READY') {
      await ref.set({ status: 'not_ready', missing: report.missing, invalid: report.invalid }, { merge: true });
      return { status: 'not_ready', missing: report.missing, invalid: report.invalid };
    }
    const outcomes = [];
    for (const item of recipients) {
      const key = crypto.createHash('sha256').update(item.phone).digest('hex');
      const allowed = await db.runTransaction(async tx => {
        const [settingsSnap, dailySnap, runSnap] = await Promise.all([
          tx.get(configRef), tx.get(db.doc(DAILY_CONFIG)), tx.get(ref),
        ]);
        const current = settingsSnap.exists ? settingsSnap.data() : null;
        const dailyRecipients = dailySnap.exists && dailySnap.data().enabled === true
          ? daily.storedRecipients(dailySnap.data()) : [];
        const states = runSnap.exists ? runSnap.data().recipients : null;
        if (!current || !monthSettings(current)
          || current.revision !== config.revision
          || !monthSettings(current).some(row => row.phone === item.phone)
          || !dailyRecipients.some(row => row.phone === item.phone && row.consent)
          || !states || !states[key] || states[key].status !== 'pending') return false;
        tx.set(ref, { recipients: { ...states, [key]: { status: 'dispatching' } } }, { merge: true });
        return true;
      });
      if (!allowed) { outcomes.push({ status: 'cancelled' }); continue; }
      let result;
      try {
        result = await send({ recipients: [item], recipient: item.phone,
          templateName: MONTHLY_TEMPLATE_NAME, templateLanguage: 'en' }, report);
      } catch {
        // Provider may have accepted before a timeout: no automatic replay.
        result = { status: 'unknown', errorCode: 'provider_response_uncertain' };
      }
      const status = result && ['accepted', 'failed', 'unknown'].includes(result.status)
        ? result.status : 'unknown';
      outcomes.push({ status });
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const states = snap.data().recipients || {};
        if (states[key] && states[key].status === 'dispatching') {
          tx.set(ref, { recipients: { ...states, [key]: { status,
            ...(result && result.errorCode ? { errorCode: result.errorCode } : {}),
          } } }, { merge: true });
        }
      });
    }
    const status = outcomes.every(row => row.status === 'accepted') ? 'accepted'
      : outcomes.some(row => row.status === 'unknown') ? 'unknown' : 'partial';
    await ref.set({ status, reportStatus: report.status, sourceUpdatedAt: report.sourceUpdatedAt }, { merge: true });
    return { status, month, reportStatus: report.status };
  } catch (error) {
    await ref.set({ status: 'unknown', errorCode: 'preparation_or_dispatch_failed' }, { merge: true });
    return { status: 'unknown' };
  }
}

const ownerMonthlyWhatsAppSchedule = functions.region('asia-south1')
  .runWith({ secrets: ['META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID'],
    timeoutSeconds: 120, maxInstances: 1 })
  .pubsub.schedule('0 7 1 * *').timeZone('Asia/Kolkata').retryConfig({ retryCount: 0 })
  .onRun(async context => runMonthly({ db: admin.firestore(),
    scheduledAt: context.timestamp ? Date.parse(context.timestamp) : Date.now() }));

const ownerMonthlyWhatsAppAdmin = functions.region('asia-south1').https.onRequest(adminMonthly);
module.exports = { runMonthly, monthSettings, ownerMonthlyWhatsAppSchedule, ownerMonthlyWhatsAppAdmin };