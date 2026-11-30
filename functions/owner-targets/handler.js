'use strict';
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const c = require('./core');
const { __test: { isBoss } } = require('../owner-daily-whatsapp/handler');
const { settingsView, previousNight } = require('../owner-daily-whatsapp/report-core');
const crypto = require('crypto');
const CONFIG = 'private_config/owner_targets';
const NIGHTS = 'owner_target_nights';
const PLANS = 'owner_target_plans';
const defaults = { historyStart: '2026-09', metric: 'owner_total', confirmed: true, enabled: false, revision: 0 };
const settingsOf = row => ({ ...defaults, ...row, historyStart:'2026-09',metric:'owner_total',confirmed:true });

async function readHistory(db, start, end) {
  const snap = await db.collection(NIGHTS).where(admin.firestore.FieldPath.documentId(), '>=', start)
    .where(admin.firestore.FieldPath.documentId(), '<=', end).limit(3661).get();
  if (snap.size > 3660) throw new Error('history_range_too_large');
  return snap.docs.map(d => ({ ...d.data(), night: d.id }));
}
async function planCandidate(db, settings, month, now) {
  const rows = await readHistory(db, settings.historyStart + '-01', c.shift(month + '-01', -1));
  return c.preparePlan({ month, historyStart: settings.historyStart, metric: settings.metric,
    rows:rows.filter(r=>r.source==='canonical-server'), now });
}
async function dashboard(db, night, now = Date.now(), morning = false) {
  if (!c.validNight(night)) throw new Error('invalid_night');
  const [config, locked, current] = await Promise.all([
    db.doc(CONFIG).get(), db.doc(`${PLANS}/${night.slice(0, 7)}`).get(), db.doc(`${NIGHTS}/${night}`).get(),
  ]);
  const stored = config.exists ? config.data() : {};
  const settings = settingsOf(stored);
  let plan = locked.exists && locked.data().source==='canonical-server' ? locked.data() : null;
  let missingHistory = [];
  const reconsiderPending = plan?.pendingMonths?.length > 0
    && now - (plan.checkedAt || Date.parse(plan.lockedAt) || 0) >= 15 * 60000;
  if ((!plan || reconsiderPending) && settings.confirmed && c.validMonth(settings.historyStart)
    && night.slice(0, 7) === c.nightAt(now).slice(0, 7)) {
    const candidate = await planCandidate(db, settings, night.slice(0, 7), now);
    missingHistory = candidate.missing;
    // Missing later months do not remove a verified benchmark. Reconsider them
    // periodically as recovery completes, without lowering the existing goal.
    if (candidate.plan) {
      const ref = db.doc(`${PLANS}/${night.slice(0, 7)}`);
      plan = await db.runTransaction(async tx => {
        const existing = await tx.get(ref);
        if (existing.exists && existing.data().source==='canonical-server'
          && !reconsiderPending) return existing.data();
        const previous = existing.data();
        const selected = previous?.source === 'canonical-server' && previous.total > candidate.plan.total
          ? { ...previous, pendingMonths: candidate.plan.pendingMonths } : candidate.plan;
        const verified={...selected,source:'canonical-server',checkedAt:now};
        tx.set(ref, verified);
        return verified;
      });
    }
  }
  const row = current.exists && current.data().source==='canonical-server' ? current.data() : null;
  // Past-night display is an explicitly timestamped snapshot, not a live feed.
  // Keep the stricter expiry for live figures and unattended morning delivery.
  const stale = !row || (!row.final && (morning || night === c.nightAt(now))
    && now - row.capturedAt > (morning ? 24 * 3600000 : 5 * 60000));
  const values = !stale ? c.metrics(row, plan?.metric || settings.metric) : null;
  const slot = c.slotAt(night, now);
  const history = [];
  if (slot >= 0 && slot < 76 && night === c.nightAt(now)) {
    const previous = require('./automatic').paceDays(plan, night);
    const docs = previous.length ? await db.getAll(...previous.flatMap(n => [
      db.doc(`${NIGHTS}/${n}`), db.doc(`${NIGHTS}/${n}/pace/${slot}`),
    ])) : [];
    previous.forEach((_, i) => {
      const final = docs[i * 2].data(), sample = docs[i * 2 + 1].data();
      if (final?.final && final.version === c.VERSION && sample?.version === c.VERSION)
        history.push({ final: c.metrics(final, settings.metric), sample: c.metrics(sample, settings.metric) });
    });
  }
  const metrics = c.METRICS.map(([key, label, unit]) => {
    const actual = values?.[key] ?? null, target = plan?.daily?.[night]?.[key] ?? null;
    return { key, label, unit, actual, target, ...c.comparison(actual, target), ...c.pace(target, key, history) };
  });
  const dates = c.days(night.slice(0, 7)).filter(n => n <= night);
  const monthRows = await readHistory(db, dates[0], night);
  const map = new Map(monthRows.map(r => [r.night, r]));
  const missing = dates.filter(n => !map.has(n) || map.get(n).source!=='canonical-server' || !c.metrics(map.get(n), settings.metric)
    || (!map.get(n).final && now - map.get(n).capturedAt > 86400000));
  const actual = missing.length ? null : c.sum(dates.map(n => c.metrics(map.get(n), settings.metric)), 'sales');
  const targetToDate = plan ? dates.reduce((s, n) => s + plan.daily[n].sales, 0) : null;
  const month = { target: plan?.total ?? null, actual, targetToDate,
    remaining: actual === null || !plan ? null : Math.max(0, plan.total - actual), missing };
  const view = { ok: true, night, generatedAt: new Date(now).toISOString(),
    sourceAt: row ? new Date(row.capturedAt).toISOString() : null,
    status: stale ? 'UNAVAILABLE / STALE' : row.historyDetails ? 'RECOVERED HISTORY' : row.final ? 'RECONCILED' : now - row.capturedAt > 5 * 60000 ? 'STALE / PROVISIONAL' : 'PROVISIONAL',
    historyDetails: row?.historyDetails || null,
    warnings: ['Sales metric: ' + (settings.metric === 'net' ? 'Net sales' : 'Existing owner total: net + entry + unredeemed'),
      'Collections, departments and sales channels overlap; do not add their gaps.',
      'Live source refresh requires an authenticated Boss dashboard. Pace needs at least three same-weekday captures.',
      ...(!plan ? ['Monthly targets are not locked. Prepare complete history first.'] : [])],
    settings: { historyStart: settings.historyStart, metric: settings.metric, confirmed: settings.confirmed,
      enabled: settings.enabled, revision: settings.revision },
    template: { name: c.TEMPLATE, body: c.BODY, approved: stored.templateApproved === true },
    plan: plan ? { month: plan.month, benchmarkMonth: plan.benchmarkMonth, total: plan.total, lockedAt: plan.lockedAt,
      recoveredHistory: !!plan.recoveredHistory, pendingMonths: plan.pendingMonths || [] } : null,
    metrics, month, missingHistory, preview: '' };
  view.preview = c.render(c.reportParams(view));
  return view;
}
async function adminHandler(req, res) {
  res.set('Cache-Control', 'no-store');
  res.set('Vary', 'Origin');
  const origin = req.headers.origin;
  if (origin && origin !== 'https://pos.hodclub.in') return res.status(403).json({ ok: false, error: 'forbidden_origin' });
  if (origin) res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  const db = admin.firestore();
  if (!await isBoss(req, db)) return res.status(403).json({ ok: false, error: 'boss_required' });
  try {
    const b = req.body || {}, now = Date.now(), ref = db.doc(CONFIG);
    if (b.action === 'historicalWalletSummary')
      return res.json(await require('./venue-history').readRange(db, b.from, b.to));
    if (b.action === 'dashboard') {
      const night=b.night||c.nightAt(now);
      if(!c.validNight(night)||night<'2026-09-01'||night>c.nightAt(now))throw new Error('invalid_night');
      const existing=(await db.doc(`${NIGHTS}/${night}`).get()).data();
      if(!existing||existing.source!=='canonical-server'||(!existing.final&&now-existing.capturedAt>4*60000)){
        try{await require('./automatic').capture(db,night,now);}catch{/* preserve explicitly stale/unavailable status */}
      }
      const view=await dashboard(db,night,now);
      const plan=(await db.doc(`${PLANS}/${night.slice(0,7)}`).get()).data();
      view.graph=await require('./automatic').graph(db,night,plan?.source==='canonical-server'?plan:null,now);
      return res.json(view);
    }
    if (b.action === 'saveSettings') {
      if (!c.validMonth(b.historyStart) || b.historyStart >= c.nightAt(now).slice(0, 7)
        || !['owner_total', 'net'].includes(b.metric) || b.confirmed !== true)
        throw new Error('confirm_metric_and_history');
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref), current = settingsOf(snap.data());
        if (current.revision !== b.revision) throw new Error('settings_changed_reload');
        if (current.confirmed && (current.metric !== b.metric || current.historyStart !== b.historyStart))
          throw new Error('established_basis_cannot_change');
        tx.set(ref, { ...current, historyStart: b.historyStart, metric: b.metric, confirmed: true, revision: current.revision + 1 });
      });
    } else if (b.action === 'lockPlan') {
      const config = await ref.get(), settings = settingsOf(config.data());
      if (!settings.confirmed || !c.validMonth(b.month) || b.month !== c.nightAt(now).slice(0, 7)) throw new Error('invalid_plan_month');
      const result = await planCandidate(db, settings, b.month, now);
      if (!result.plan) return res.status(409).json({ ok: false, error: 'incomplete_history', missing: result.missing });
      await db.runTransaction(async tx => {
        const p = db.doc(`${PLANS}/${b.month}`);
        if (!(await tx.get(p)).exists) tx.create(p, result.plan);
      });
    } else if (b.action === 'publishNight') {
      throw new Error('upgrade_pos_client');
      /*
      if (!c.validNight(b.night) || b.night > c.nightAt(now) || b.sourceVersion !== c.VERSION
        || !Number.isFinite(b.startedAt) || now - b.startedAt > 120000 || b.startedAt > now + 1000) throw new Error('invalid_capture');
      const values = c.validateValues(b.values);
      const row = { version: c.VERSION, values, capturedAt: now, final: b.startedAt >= c.settledAt(b.night) };
      await db.doc(`${NIGHTS}/${b.night}`).set(row);
      const slot = c.slotAt(b.night, now);
      if (b.night === c.nightAt(now) && slot >= 0 && slot < 76) {
        const paceRef = db.doc(`${NIGHTS}/${b.night}/pace/${slot}`);
        await db.runTransaction(async tx => { if (!(await tx.get(paceRef)).exists) tx.create(paceRef, row); });
      }
      */
    } else if (b.action === 'verifyTemplate') {
      const approved = await verifyTemplate(db);
      await ref.set({ templateApproved: approved, templateVerifiedAt: now }, { merge: true });
      if (!approved) throw new Error('exact_template_not_approved');
    } else if (b.action === 'setEnabled') {
      if (typeof b.enabled !== 'boolean') throw new Error('invalid_enabled');
      const approved = b.enabled ? await verifyTemplate(db) : false;
      if (b.enabled && !approved) throw new Error('exact_template_not_approved');
      const owner = settingsView((await db.doc('private_config/owner_daily_whatsapp').get()).data());
      if (b.enabled && !owner.recipients.some(r => r.consent)) throw new Error('no_consented_recipients');
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref), current = settingsOf(snap.data());
        if (current.revision !== b.revision) throw new Error('settings_changed_reload');
        if (!current.confirmed) throw new Error('confirm_metric_and_history');
        tx.set(ref, { ...current, enabled: b.enabled, templateApproved: approved,
          templateVerifiedAt: now, revision: current.revision + 1 });
      });
    } else throw new Error('unknown_action');
    return res.json({ ok: true });
  } catch (e) {
    const known = /^[a-z_]+$/.test(e.message || '') ? e.message : 'target_report_unavailable';
    return res.status(400).json({ ok: false, error: known });
  }
}
async function verifyTemplate(db) {
  const row = (await db.doc('private_guest_reviews/settings').get()).data();
  const waba = String(row?.wabaId || '');
  const token = process.env.META_WHATSAPP_ACCESS_TOKEN;
  if (!/^\d+$/.test(waba) || !token) throw new Error('meta_not_configured');
  const response = await fetch(`https://graph.facebook.com/v25.0/${waba}/message_templates?name=${c.TEMPLATE}&fields=name,status,language,components`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error('template_status_unavailable');
  const data = await response.json();
  return (data.data || []).some(t => t.name === c.TEMPLATE && t.language === 'en' && t.status === 'APPROVED'
    && t.components?.find(x => x.type === 'BODY')?.text === c.BODY);
}
async function runScheduled(db, scheduledAt = Date.now(), now = Date.now()) {
  const night = previousNight(scheduledAt);
  if (previousNight(now) !== night) return { status: 'expired' };
  const settings = settingsOf((await db.doc(CONFIG).get()).data());
  if (!settings.enabled || !settings.confirmed || !settings.templateApproved) return { status: 'disabled' };
  if (!await verifyTemplate(db)) return { status: 'template_not_approved' };
  const month = night.slice(0, 7), planRef = db.doc(`${PLANS}/${month}`);
  if ((await planRef.get()).data()?.source!=='canonical-server') {
    const result = await planCandidate(db, settings, month, now);
    if (result.plan) await db.runTransaction(async tx => { if ((await tx.get(planRef)).data()?.source!=='canonical-server') tx.set(planRef, {...result.plan,source:'canonical-server'}); });
  }
  const view = await dashboard(db, night, now, true);
  const params = c.reportParams(view);
  const recipients = settingsView((await db.doc('private_config/owner_daily_whatsapp').get()).data()).recipients.filter(r => r.consent);
  const outcomes = [];
  for (const recipient of recipients) {
    const hash = crypto.createHash('sha256').update(recipient.phone).digest('hex');
    const claim = db.doc(`owner_target_runs/${night}_${hash}`);
    const acquired = await db.runTransaction(async tx => {
      const [existing, current, owners] = await Promise.all([tx.get(claim), tx.get(db.doc(CONFIG)), tx.get(db.doc('private_config/owner_daily_whatsapp'))]);
      if (existing.exists || !current.data()?.enabled || current.data()?.revision !== settings.revision
        || !settingsView(owners.data()).recipients.some(r => r.phone === recipient.phone && r.consent)) return false;
      tx.create(claim, { night, status: 'dispatching', at: now });
      return true;
    });
    if (!acquired) continue;
    let status = 'unknown';
    try {
      const token = process.env.META_WHATSAPP_ACCESS_TOKEN, sender = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
      if (!token || !/^\d+$/.test(sender || '')) throw new Error('provider_not_configured');
      const response = await fetch(`https://graph.facebook.com/v25.0/${sender}/messages`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: recipient.phone.replace(/^\+/, ''), type: 'template',
          template: { name: c.TEMPLATE, language: { code: 'en' },
            components: [{ type: 'body', parameters: params.map(text => ({ type: 'text', text })) }] } }),
        signal: AbortSignal.timeout(20000),
      });
      status = response.ok && (await response.json()).messages?.[0]?.id ? 'accepted' : response.ok ? 'unknown' : 'rejected';
    } catch { /* unknown outcomes are NEVER automatically retried */ }
    await claim.set({ status, finishedAt: Date.now(), reportStatus: view.status }, { merge: true });
    outcomes.push(status);
  }
  return { status: 'processed', outcomes };
}
const secrets = ['META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID'];
exports.ownerTargetAdmin = functions.region('asia-south1').runWith({ timeoutSeconds: 120, memory: '512MB', secrets }).https.onRequest(adminHandler);
exports.ownerTargetSchedule = functions.region('asia-south1').runWith({ timeoutSeconds: 540, memory: '512MB', secrets })
  .pubsub.schedule('0 7 * * *').timeZone('Asia/Kolkata').retryConfig({ retryCount: 0 })
  .onRun(ctx => runScheduled(admin.firestore(), ctx?.timestamp ? Date.parse(ctx.timestamp) : Date.now()));
exports.ownerTargetRefresh = functions.region('asia-south1').runWith({timeoutSeconds:420,memory:'1GB',maxInstances:1})
  .pubsub.schedule('every 2 minutes').timeZone('Asia/Kolkata').retryConfig({retryCount:0})
  .onRun(()=>require('./automatic').run(admin.firestore()));
exports.__test = { dashboard, planCandidate, adminHandler, verifyTemplate, runScheduled };
