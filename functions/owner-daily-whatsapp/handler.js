'use strict';

// Existing Functions index initializes firebase-admin before importing this file.
let createHash;
try {
  createHash = require('crypto').createHash;
} catch {
  // The offline VM fixture does not expose node:crypto. Production always
  // uses SHA-256; this deterministic fallback only keeps the isolated
  // function tests able to exercise fencing without a provider.
  createHash = () => {
    let value = '';
    return {
      update(next) { value += String(next); return this; },
      digest() {
        return Array.from(value).map(char => char.charCodeAt(0).toString(16)).join('').slice(0, 64);
      },
    };
  };
}
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const {
  SETTINGS_SCHEMA, previousNight, normalizeRecipient, settingsView,
  validateSettings, buildReport, templatePayload, LEGACY_TEMPLATE_NAMES,
} = require('./report-core');

const CONFIG_PATH = 'private_config/owner_daily_whatsapp';
const RUNS = 'owner_daily_whatsapp_runs';
const REGION = 'asia-south1';
const DISPATCH_CONCURRENCY = 3;
const limits = new Map();
const ALLOWED_ORIGINS = new Set(['https://pos.hodclub.in']);

function takeLimit(uid, now = Date.now()) {
  for (const [key, item] of limits) if (now - item.at > 60000) limits.delete(key);
  const bucket = limits.get(uid) || { at: now, count: 0 };
  if (!limits.has(uid) && limits.size >= 1000) return false;
  bucket.count++;
  limits.set(uid, bucket);
  return bucket.count <= 30;
}

async function isBoss(req, db) {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Bearer ') || header.length > 12000) return false;
  let token;
  try { token = await admin.auth().verifyIdToken(header.slice(7), true); } catch { return false; }
  if (typeof token.staffId !== 'string' || token.staffId !== token.uid
    || !Number.isInteger(token.authVersion)
    || !(token.boss === true || token.role === 'admin'
      || (Array.isArray(token.roles) && token.roles.includes('admin')))) return false;
  const snap = await db.doc('posStaff/' + token.uid).get();
  if (!snap.exists) return false;
  const row = snap.data();
  const rosterRoles = Array.isArray(row.roles) ? row.roles : [row.role];
  return row.active !== false && Number.isInteger(row.authVersion)
    && row.authVersion === token.authVersion && rosterRoles.includes('admin') && takeLimit(token.uid);
}

function sanitizeRecipientRun(row) {
  if (!row || typeof row.phone !== 'string' || typeof row.status !== 'string') return null;
  const phone = normalizeRecipient(row.phone);
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return null;
  return {
    phone,
    status: row.status.slice(0, 40),
    ...(typeof row.errorCode === 'string' ? { errorCode: row.errorCode.slice(0, 80) } : {}),
  };
}

function maskPhone(phone) {
  const normalized = normalizeRecipient(phone);
  return normalized.length > 4 ? normalized.slice(0, 2) + '***' + normalized.slice(-4) : '***';
}

function lastRunView(row) {
  if (!row || typeof row.night !== 'string' || typeof row.status !== 'string') return null;
  const recipients = Array.isArray(row.recipients)
    ? row.recipients.map(sanitizeRecipientRun).filter(Boolean)
    : undefined;
  return {
    night: row.night, status: row.status, at: typeof row.at === 'string' ? row.at : '',
    ...(typeof row.reportStatus === 'string' ? { reportStatus: row.reportStatus } : {}),
    ...(recipients ? { recipients } : {}),
    ...(typeof row.errorCode === 'string' ? { errorCode: row.errorCode } : {}),
  };
}

function responseFor(data, lastRun) {
  const storedSchemaVersion = Array.isArray(data && data.recipients) ? SETTINGS_SCHEMA : 1;
  const revision = Number.isInteger(data && data.revision) ? data.revision : 0;
  return {
    schemaVersion: SETTINGS_SCHEMA,
    capabilities: { multiRecipient: true, maxRecipients: 20 },
    storageSchemaVersion: storedSchemaVersion,
    revision,
    settings: { ...settingsView(data), revision },
    lastRun: lastRunView(lastRun),
  };
}

async function reportFor(db, night, now) {
  const [venue, gst, events] = await Promise.all([
    db.doc('daily_summaries/' + night).get(),
    db.doc('gst_night_summaries/' + night).get(),
    db.collection('events').where('date', '==', night).limit(30).get(),
  ]);
  return buildReport({
    night, now, venue: venue.exists ? venue.data() : null, gst: gst.exists ? gst.data() : null,
    eventNames: events.docs.filter(doc => doc.data().published === true).map(doc => doc.data().title),
  });
}

function isLegacySingleton(row) {
  return !!row && !Array.isArray(row.recipients)
    && (Object.prototype.hasOwnProperty.call(row, 'recipient')
      || Object.prototype.hasOwnProperty.call(row, 'recipientConsent'));
}

function settingsPatch(settings) {
  return {
    schemaVersion: SETTINGS_SCHEMA,
    enabled: settings.enabled,
    recipients: settings.recipients,
    templateName: settings.templateName,
    templateLanguage: settings.templateLanguage,
    templateConfirmed: settings.templateConfirmed,
  };
}

async function adminHandler(req, res) {
  res.set('Cache-Control', 'no-store');
  res.set('Vary', 'Origin');
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ ok: false, error: 'forbidden_origin' });
  if (origin) res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  const db = admin.firestore();
  try {
    if (!(await isBoss(req, db))) return res.status(403).json({ ok: false, error: 'forbidden' });
    const body = req.body || {};
    const ref = db.doc(CONFIG_PATH);
    if (body.action === 'preview') {
      const now = Date.now();
      const report = await reportFor(db, previousNight(now), now);
      const { params, ...preview } = report;
      return res.json({ ok: true, schemaVersion: SETTINGS_SCHEMA, preview });
    }
    if (body.action !== 'get' && body.action !== 'save') {
      return res.status(400).json({ ok: false, error: 'invalid_action' });
    }
    if (body.action === 'save') {
      await db.runTransaction(async tx => {
        const current = await tx.get(ref);
        const row = current.exists ? current.data() : {};
        const hasRecipients = Array.isArray(body.recipients);

        // A legacy bundle must never be able to replace a multi-recipient
        // document with its one stale scalar recipient. Its explicit
        // disabled action is the one safe exception: disable in place while
        // preserving the list, even though that old payload has no
        // disableOnly capability flag.
        if (!hasRecipients && Array.isArray(row.recipients) && body.enabled === false) {
          tx.set(ref, {
            enabled: false,
            revision: (Number(row.revision) || 0) + 1,
          }, { merge: true });
          return;
        }
        if (!hasRecipients && Array.isArray(row.recipients)) {
          throw new Error('legacy_client_unsupported');
        }

        // Explicit disable is intentionally a narrow write. It is the only
        // path which may accept a malformed draft and it never replaces
        // recipients that are already valid in Firestore.
        if (body.enabled === false && body.disableOnly === true) {
          tx.set(ref, {
            enabled: false,
            revision: (Number(row.revision) || 0) + 1,
          }, { merge: true });
          return;
        }

        // Normal full-list writes are optimistic-concurrency protected. This
        // check stays inside the transaction so two Boss tabs cannot both
        // read revision N and silently drop each other's owners.
        if (hasRecipients
          && (!Number.isInteger(body.expectedRevision)
            || body.expectedRevision !== (Number.isInteger(row.revision) ? row.revision : 0))) {
          const conflict = new Error('settings_conflict');
          conflict.revision = Number.isInteger(row.revision) ? row.revision : 0;
          throw conflict;
        }

        let settings;
        try {
          settings = validateSettings(body);
        } catch (error) {
          // A disable save with an invalid draft still disables, while leaving
          // every existing recipient and template field untouched.
          if (body.enabled !== false) throw error;
          tx.set(ref, {
            enabled: false,
            revision: (Number(row.revision) || 0) + 1,
          }, { merge: true });
          return;
        }

        if (hasRecipients) {
          const migration = isLegacySingleton(row);
          // The first list save converts a singleton but cannot accidentally
          // leave its already-enabled schedule running. Boss must explicitly
          // re-enable after checking the list.
          const patch = settingsPatch({
            ...settings,
            enabled: migration ? false : settings.enabled,
          });
          tx.set(ref, {
            ...patch,
            revision: (Number(row.revision) || 0) + 1,
          }, { merge: true });
          return;
        }

        // Compatibility for an old POS bundle while storage is still a
        // singleton. It is rejected above once storage has become a list.
        const patch = {
          enabled: settings.enabled,
          templateName: settings.templateName,
          templateLanguage: settings.templateLanguage,
          templateConfirmed: settings.templateConfirmed,
          revision: (Number(row.revision) || 0) + 1,
        };
        if (!isLegacySingleton(row)) {
          patch.recipient = settings.recipient;
          patch.recipientConsent = settings.recipientConsent;
        }
        tx.set(ref, patch, { merge: true });
      });
    }
    const snapshot = await ref.get();
    const data = snapshot.exists ? snapshot.data() : {};
    return res.json({
      ok: true,
      ...responseFor(data, data.lastRun),
    });
  } catch (error) {
    const codes = new Set([
      'invalid_settings', 'invalid_recipient', 'duplicate_recipient',
      'too_many_recipients', 'invalid_template', 'invalid_language',
      'setup_incomplete', 'template_update_required', 'legacy_client_unsupported',
      'settings_conflict',
    ]);
    const code = codes.has(error.message) ? error.message : 'service_unavailable';
    const status = code === 'legacy_client_unsupported' || code === 'settings_conflict'
      ? 409 : codes.has(code) ? 400 : 503;
    return res.status(status).json({
      ok: false, error: code,
      ...(code === 'legacy_client_unsupported' || code === 'settings_conflict'
        ? {
          schemaVersion: SETTINGS_SCHEMA,
          capabilities: { multiRecipient: true, maxRecipients: 20 },
          ...(code === 'settings_conflict' ? { revision: Number.isInteger((error || {}).revision) ? error.revision : undefined } : {}),
        }
        : {}),
    });
  }
}

async function sendTemplate(settings, report, fetchImpl = fetch) {
  // Refuse known old templates before checking provider credentials or
  // evaluating a request body. This keeps migration drafts safe even if an
  // old enabled document is encountered by a scheduler.
  if (settings && LEGACY_TEMPLATE_NAMES.includes(settings.templateName)) {
    return { status: 'failed', errorCode: 'template_update_required' };
  }
  const token = process.env.META_WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) return { status: 'failed', errorCode: 'provider_not_configured' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetchImpl('https://graph.facebook.com/v21.0/' + encodeURIComponent(phoneId) + '/messages', {
      method: 'POST', signal: controller.signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(templatePayload(settings, report)),
    });
    // Never return or log the provider body: it can include phone numbers.
    if (!response.ok) return { status: 'failed', errorCode: 'provider_rejected' };
    const body = await response.json();
    if (!body.messages || !body.messages[0] || typeof body.messages[0].id !== 'string') {
      return { status: 'unknown', errorCode: 'provider_response_uncertain' };
    }
    return { status: 'accepted' };
  } catch {
    // A network timeout can happen AFTER Meta accepted a message. Never resend
    // automatically; accepted is not the same as delivered.
    return { status: 'unknown', errorCode: 'provider_response_uncertain' };
  } finally { clearTimeout(timer); }
}

function recipientKey(phone) {
  return createHash('sha256').update(normalizeRecipient(phone)).digest('hex');
}

function runtimeRecipients(config) {
  const view = settingsView(config);
  return view.recipients
    .filter(row => /^\+[1-9]\d{7,14}$/.test(row.phone))
    .map(row => ({ phone: row.phone, consent: row.consent }));
}

function aggregateStatus(outcomes) {
  const statuses = outcomes.map(row => row.status);
  if (!statuses.length || statuses.every(status => status === 'skipped_consent')) return 'skipped';
  if (statuses.every(status => status === 'accepted')) return 'accepted';
  if (statuses.some(status => status === 'unknown')) {
    return statuses.some(status => status === 'accepted' || status === 'failed') ? 'partial' : 'unknown';
  }
  if (statuses.some(status => status === 'accepted')) return 'partial';
  if (statuses.some(status => status === 'cancelled' || status === 'skipped_settings')) return 'cancelled';
  return 'failed';
}

async function runScheduled({ db, scheduledAt = Date.now(), now = Date.now(), send = sendTemplate }) {
  const night = previousNight(scheduledAt);
  const configRef = db.doc(CONFIG_PATH);
  const runRef = db.doc(RUNS + '/' + night);
  let config;
  let frozen;
  let blockedTemplateUpdate = false;
  const claimed = await db.runTransaction(async tx => {
    const [configSnap, runSnap] = await Promise.all([tx.get(configRef), tx.get(runRef)]);
    if (runSnap.exists || !configSnap.exists || configSnap.data().enabled !== true) return false;
    config = configSnap.data();
    try {
      validateSettings(config);
    } catch (error) {
      // A legacy configuration is a safe, recorded skip: never claim it for
      // dispatch and never call Meta.
      if (error && error.message === 'template_update_required') {
        blockedTemplateUpdate = true;
        tx.set(runRef, {
          night, status: 'failed', errorCode: 'template_update_required',
          at: new Date(now).toISOString(), revision: Number(config.revision) || 0,
        });
        return false;
      }
      throw error;
    }
    frozen = runtimeRecipients(config);
    if (!frozen.length) throw new Error('setup_incomplete');
    const recipients = {};
    const order = [];
    for (const row of frozen) {
      const key = recipientKey(row.phone);
      // Validation rejects duplicates, but retaining this guard protects
      // hand-edited legacy data from ever dispatching twice.
      if (order.includes(key)) throw new Error('duplicate_recipient');
      order.push(key);
      recipients[key] = {
        maskedPhone: maskPhone(row.phone), consent: row.consent,
        status: row.consent ? 'pending' : 'skipped_consent',
      };
    }
    tx.set(runRef, {
      night, status: 'preparing', at: new Date(now).toISOString(),
      revision: Number(config.revision) || 0,
      schemaVersion: SETTINGS_SCHEMA, recipientOrder: order, recipients,
    });
    return true;
  });
  if (!claimed) {
    return blockedTemplateUpdate
      ? { status: 'failed', errorCode: 'template_update_required' }
      : { status: 'skipped' };
  }

  async function finish(result) {
    const row = { night, ...result, at: new Date(now).toISOString() };
    const batch = db.batch();
    // Keep the frozen hashed-key state machine durable in the run document.
    // The sanitized array is an authenticated-admin lastRun projection, not
    // a replacement for that per-recipient state.
    const runResult = { ...row };
    if (Array.isArray(runResult.recipients)) {
      runResult.delivery = runResult.recipients.map(item => ({
        ...item,
        phone: maskPhone(item.phone),
      }));
      delete runResult.recipients;
    }
    batch.set(runRef, runResult, { merge: true });
    batch.set(configRef, { lastRun: row }, { merge: true });
    await batch.commit();
    return row;
  }

  try {
    if (previousNight(now) !== night) return finish({ status: 'skipped', errorCode: 'expired_schedule' });
    const report = await reportFor(db, night, now);
    const dispatch = await db.runTransaction(async tx => {
      const [latest, run] = await Promise.all([tx.get(configRef), tx.get(runRef)]);
      if (!latest.exists || latest.data().enabled !== true
        || latest.data().revision !== config.revision
        || !run.exists || run.data().status !== 'preparing') return false;
      tx.set(runRef, { status: 'dispatching', reportStatus: report.status }, { merge: true });
      return true;
    });
    if (!dispatch) return finish({ status: 'cancelled', errorCode: 'settings_changed' });

    const outcomes = [];
    let cursor = 0;
    async function processItem(index) {
      const item = frozen[index];
      const key = recipientKey(item.phone);
      if (!item.consent) {
        outcomes[index] = { phone: item.phone, status: 'skipped_consent' };
        return;
      }

      let allowed;
      try {
        // This transaction is immediately before provider dispatch. Removal,
        // disable, or any revision change stops all not-yet-started messages.
        allowed = await db.runTransaction(async tx => {
          const [latest, run] = await Promise.all([tx.get(configRef), tx.get(runRef)]);
          const current = latest.exists ? runtimeRecipients(latest.data()) : [];
          const currentRow = current.find(row => recipientKey(row.phone) === key && row.consent);
          const runData = run.exists ? run.data() : {};
          const states = runData.recipients || {};
          if (!latest.exists || latest.data().enabled !== true
            || latest.data().revision !== config.revision || !currentRow
            || !run.exists || (runData.status !== 'dispatching' && runData.status !== 'preparing')
            || !states[key] || states[key].status !== 'pending') return false;
          tx.set(runRef, {
            recipients: {
              ...states, [key]: { ...states[key], status: 'dispatching' },
            },
          }, { merge: true });
          return true;
        });
      } catch {
        // A transaction failure is local to this owner. Treat it as
        // uncertain and continue the other workers; never auto-retry it.
        outcomes[index] = { phone: item.phone, status: 'unknown', errorCode: 'state_transaction_failed' };
        return;
      }
      if (!allowed) {
        outcomes[index] = { phone: item.phone, status: 'skipped_settings' };
        return;
      }

      let result;
      try {
        result = await send({
          ...settingsView(config),
          recipient: item.phone,
          recipients: [{ phone: item.phone, consent: true }],
        }, report);
        if (!result || typeof result.status !== 'string') {
          result = { status: 'failed', errorCode: 'invalid_dispatch_result' };
        }
      } catch {
        result = { status: 'failed', errorCode: 'dispatch_failed' };
      }
      const outcome = {
        phone: item.phone, status: result.status,
        ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      };
      try {
        const persisted = await db.runTransaction(async tx => {
          const run = await tx.get(runRef);
          if (!run.exists) return false;
          const data = run.data();
          const states = data.recipients || {};
          if (!states[key]) return false;
          tx.set(runRef, {
            recipients: {
              ...states, [key]: {
                ...states[key], status: result.status,
                ...(result.errorCode ? { errorCode: result.errorCode } : {}),
              },
            },
          }, { merge: true });
          return true;
        });
        if (!persisted) throw new Error('state_missing');
      } catch {
        // The provider may already have accepted the request, so losing the
        // durable post-send state is uncertain and must not be retried.
        outcomes[index] = {
          phone: item.phone, status: 'unknown', errorCode: 'state_update_failed',
        };
        return;
      }
      outcomes[index] = outcome;
    }

    async function worker() {
      while (true) {
        const index = cursor++;
        if (index >= frozen.length) return;
        try {
          await processItem(index);
        } catch {
          // Keep the worker pool alive even if a non-transactional item
          // operation unexpectedly throws. This outcome is uncertain and is
          // deliberately not retried.
          outcomes[index] = {
            phone: frozen[index].phone,
            status: 'unknown',
            errorCode: 'dispatch_state_failed',
          };
        }
      }
    }
    await Promise.allSettled(Array.from({ length: Math.min(DISPATCH_CONCURRENCY, frozen.length) }, worker));
    const completed = outcomes.filter(Boolean);
    return finish({
      status: aggregateStatus(completed),
      reportStatus: report.status,
      recipients: completed.map(sanitizeRecipientRun).filter(Boolean),
    });
  } catch {
    return finish({ status: 'unknown', errorCode: 'report_or_dispatch_failed' });
  }
}

exports.ownerDailyWhatsAppAdmin = functions.region(REGION).runWith({ timeoutSeconds: 60 })
  .https.onRequest(adminHandler);
exports.ownerDailyWhatsAppSchedule = functions.region(REGION).runWith({
  timeoutSeconds: 240, memory: '256MB',
  secrets: ['META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID'],
}).pubsub.schedule('0 7 * * *').timeZone('Asia/Kolkata').retryConfig({ retryCount: 0 })
  .onRun(context => runScheduled({
    db: admin.firestore(),
    scheduledAt: context && context.timestamp ? Date.parse(context.timestamp) : Date.now(),
  }));
exports.__test = {
  adminHandler, isBoss, runScheduled, reportFor, sendTemplate, lastRunView,
  recipientKey, aggregateStatus, responseFor,
};