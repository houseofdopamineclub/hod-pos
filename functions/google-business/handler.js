'use strict';
// Connection-only release: no photo/review/post mutations and no scheduler.
const crypto = require('node:crypto');
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const c = require('./core');
const google = require('./google');
const { preflight } = require('./preflight');
const { SCAN_VERSION } = require('./drive-scan');
const automationAdmin = require('./automation-admin');
const automation = require('./automation');
const publishing = require('./publishing');
const AUTH = c.ROOT + '/auth', SETTINGS = c.ROOT + '/settings', DISCOVERY = c.ROOT + '/discovery', REPORT = c.ROOT + '/report';
const SECRETS = ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'];
const esc = s => String(s).replace(/[&<>"']/g, v => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[v]));
const value = snap => snap.exists ? snap.data() || {} : {};
function clientCreds() {
  const id = String(process.env.YOUTUBE_CLIENT_ID || '').trim(), secret = String(process.env.YOUTUBE_CLIENT_SECRET || '').trim();
  if (!id || !secret) throw new c.SetupError('The existing YouTube OAuth client secrets are not bound to these new Firebase functions.', 503);
  return { id, secret };
}
// Tokens also encrypted at rest; they never enter browser responses or logs.
function seal(text, secret) {
  const iv = crypto.randomBytes(12), key = crypto.createHash('sha256').update('hod-gbp-v1:' + secret).digest();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  return [iv.toString('base64url'), Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}
function open(text, secret) {
  try {
    const [iv, data, tag] = text.split('.').map(s => Buffer.from(s, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', crypto.createHash('sha256').update('hod-gbp-v1:' + secret).digest(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch { throw new c.SetupError('This Google connection must be renewed. Connect Google again.', 401); }
}
async function isBoss(req, db) {
  const header = String(req.headers?.authorization || '');
  if (!header.startsWith('Bearer ') || header.length > 12000) return false;
  let token;
  try { token = await admin.auth().verifyIdToken(header.slice(7), true); } catch { return false; }
  if (!token || token.uid !== token.staffId || !Number.isInteger(token.authVersion) ||
    !(token.boss === true || token.role === 'admin' || token.roles?.includes('admin'))) return false;
  const row = value(await db.doc('posStaff/' + token.uid).get());
  return c.isBossRow(row, token.authVersion) ? token : false;
}
function dependencies(d = {}) {
  return { db: () => admin.firestore(), fetch, now: Date.now, clientCreds, isBoss, ...d };
}
async function snapshot(db, deps) {
  const [auth, settings, discovery, report, shared] = (await Promise.all(
    [AUTH, SETTINGS, DISCOVERY, REPORT, 'private_meta_ads/settings'].map(p => db.doc(p).get()))).map(value);
  let setUp = true; try { deps.clientCreds(); } catch { setUp = false; }
  const sameDiscovery = !!auth.epoch && discovery.epoch === auth.epoch;
  const sameReport = !!auth.epoch && report.epoch === auth.epoch && report.revision === (settings.revision || '') &&
    report.scanVersion === SCAN_VERSION && report.sharedSource === (shared.driveFolders?.[report.month] || '');
  return { mode: 'read_only', setUp,
    connection: auth.token ? { connectedAt: auth.connectedAt, broken: auth.broken === true, scopes: auth.scopes || [] } : null,
    settings: { folders: { ...c.DEFAULT_FOLDERS, ...settings.folders } },
    location: auth.token ? settings.location || null : null,
    locations: sameDiscovery ? discovery.locations || [] : [],
    locationsCheckedAt: sameDiscovery ? discovery.at || null : null,
    sharedEventFolders: shared.driveFolders || {},
    report: sameReport ? { at: report.at, month: report.month, checks: report.checks } : null };
}
async function connect(db, boss, deps) {
  const creds = deps.clientCreds(), state = crypto.randomBytes(32).toString('base64url'), verifier = crypto.randomBytes(48).toString('base64url');
  const stateId = c.hash(state);
  await db.runTransaction(async tx => {
    tx.set(db.doc(AUTH), { pending: stateId }, { merge: true });
    tx.set(db.doc(`${c.ROOT}/oauth/states/${stateId}`), {
      uid: boss.uid, version: boss.authVersion, verifier: seal(verifier, creds.secret), expiresAt: deps.now() + 15 * 60000,
    });
  });
  const params = new URLSearchParams({
    client_id: creds.id, redirect_uri: c.REDIRECT, response_type: 'code', scope: c.SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent select_account', state,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  return { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params };
}
async function connectedReader(db, deps) {
  const auth = value(await db.doc(AUTH).get());
  if (!auth.token) throw new c.SetupError('Connect Google first.', 409);
  const creds = deps.clientCreds();
  let result;
  try { result = await google.tokenRequest({
    grant_type: 'refresh_token', refresh_token: open(auth.token, creds.secret), client_id: creds.id, client_secret: creds.secret,
  }, deps.fetch); } catch (e) {
    if (e.status === 401) await db.runTransaction(async tx => {
      const current = value(await tx.get(db.doc(AUTH)));
      if (current.epoch === auth.epoch) tx.set(db.doc(AUTH), { broken: true }, { merge: true });
    });
    throw e;
  }
  return { get: google.reader(result.access_token, deps.fetch), epoch: auth.epoch, token: result.access_token };
}
async function rateLimit(db, uid, action, now) {
  const ref = db.doc(c.ROOT + '/limits/users/' + c.hash(uid + ':' + action));
  await db.runTransaction(async tx => {
    const last = value(await tx.get(ref));
    const delay = action === 'check' ? 30000 : 3000;
    if (now - (last.at || 0) < delay) throw new c.SetupError('Please wait a moment before repeating this check.', 429);
    tx.set(ref, { at: now });
  });
}
function cors(req, res) {
  res.set('Cache-Control', 'no-store'); res.set('Vary', 'Origin');
  const origin = req.headers?.origin;
  if (origin && origin !== 'https://pos.hodclub.in') { res.status(403).json({ ok: false, error: 'Use the official POS website.' }); return false; }
  if (origin) res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS'); return true;
}
function makeHandler(overrides = {}) {
  const deps = dependencies(overrides);
  return async (req, res) => {
    if (!cors(req, res)) return;
    if (req.method === 'OPTIONS') return res.status(204).send('');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST required.' });
    try {
      const db = deps.db(), boss = await deps.isBoss(req, db);
      if (!boss) throw new c.SetupError('Sign in as Boss to manage this connection.', 403);
      const b = req.body || {};
      if (![...automationAdmin.ACTIONS, 'status', 'connect', 'discover', 'selectLocation', 'saveFolders', 'check', 'disconnect'].includes(b.action))
        throw new c.SetupError('This release supports connection and read-only checks only.');
      if (b.action === 'status') return res.json({ ok: true, ...await snapshot(db, deps) });
      // The source card and controls load this read-only snapshot together.
      // Do not apply mutation cooldowns to independent status consumers.
      if (b.action === 'automationStatus') return res.json({ok:true,...await automation.status(db)});
      if (!(b.action === 'toggleAutomation' && b.enabled === false)) await rateLimit(db, boss.uid, b.action, deps.now());
      if (automationAdmin.ACTIONS.includes(b.action)) return res.json({ok:true,...await automationAdmin.handle(db,b,deps,
        ()=>connectedReader(db,deps), (token,loc,fence)=>publishing.api(token,loc,fence,{fetchImpl:deps.fetch,bucket:admin.storage().bucket(),db}))});
      if (b.action === 'connect') return res.json({ ok: true, ...await connect(db, boss, deps) });
      if (b.action === 'disconnect') {
        await db.runTransaction(async tx => {
          tx.set(db.doc(AUTH), { epoch: crypto.randomUUID(), pending: '' });
          tx.set(db.doc(automation.CFG), {publishingEnabled:false,reviewsEnabled:false,generation:crypto.randomUUID()}, {merge:true});
          tx.delete(db.doc(DISCOVERY)); tx.delete(db.doc(REPORT));
          tx.set(db.doc(SETTINGS), { location: null, revision: crypto.randomUUID() }, { merge: true });
        });
      } else if (b.action === 'saveFolders') {
        await db.doc(automation.CFG).set({publishingEnabled:false,generation:crypto.randomUUID()},{merge:true});
        await db.doc(SETTINGS).set({ folders: c.folders(b.folders), revision: crypto.randomUUID() }, { merge: true });
      } else {
        const { get, epoch } = await connectedReader(db, deps);
        if (b.action === 'discover') {
          const locations = await google.discover(get);
          await db.runTransaction(async tx => {
            const current = value(await tx.get(db.doc(AUTH)));
            if (current.epoch !== epoch || !current.token) throw new c.SetupError('Connection changed. Refresh and try again.', 409);
            tx.set(db.doc(DISCOVERY), { epoch, locations, at: deps.now() });
          });
        } else if (b.action === 'selectLocation') {
          if (!c.isLocation(b.name)) throw new c.SetupError('Select a business profile from the discovered list.');
          const discovery = value(await db.doc(DISCOVERY).get());
          if (discovery.epoch !== epoch || !discovery.locations?.some(r => r.name === b.name))
            throw new c.SetupError('Discover your profiles before selecting HOD.');
          const location = await google.getLocation(get, b.name);
          await db.doc(automation.CFG).set({publishingEnabled:false,reviewsEnabled:false,generation:crypto.randomUUID()},{merge:true});
          await db.runTransaction(async tx => {
            const current = value(await tx.get(db.doc(AUTH)));
            if (current.epoch !== epoch || !current.token) throw new c.SetupError('Connection changed. Refresh and try again.', 409);
            tx.set(db.doc(SETTINGS), { location, revision: crypto.randomUUID() }, { merge: true });
          });
        } else if (b.action === 'check') {
          const settings = value(await db.doc(SETTINGS).get());
          const shared = value(await db.doc('private_meta_ads/settings').get()).driveFolders || {};
          const report = await preflight({ get, location: settings.location,
            settings: { folders: { ...c.DEFAULT_FOLDERS, ...settings.folders } }, shared, month: b.month, now: deps.now() });
          await db.runTransaction(async tx => {
            const current = value(await tx.get(db.doc(AUTH))), latest = value(await tx.get(db.doc(SETTINGS)));
            if (current.epoch !== epoch || !current.token || latest.revision !== settings.revision)
              throw new c.SetupError('Settings or connection changed during the check. Please check again.', 409);
            tx.set(db.doc(REPORT), { ...report, epoch, revision: settings.revision || '' });
          });
        }
      }
      res.json({ ok: true, ...await snapshot(db, deps) });
    } catch (e) {
      res.status(e instanceof c.SetupError ? e.status : 500).json({ ok: false,
        error: e instanceof c.SetupError ? e.message : 'Setup check failed. No public changes were made. Try again.' });
    }
  };
}
function page(res, status, title, text) {
  res.status(status).set('Content-Type', 'text/html; charset=utf-8')
    .set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer')
    .set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
    .send(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title></head><body style="font-family:system-ui;padding:40px;background:#F4F4F0"><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="https://pos.hodclub.in/events">Return to POS Events</a></p><p>No photos, Event posts or review replies have been published.</p></body></html>`);
}
function makeOAuthHandler(overrides = {}) {
  const deps = dependencies(overrides);
  return async (req, res) => {
    if (req.method !== 'GET') return page(res, 405, 'GET required', 'Open this page through Connect Google in POS.');
    try {
      const state = req.query?.state, code = req.query?.code;
      if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state)) throw new c.SetupError('Missing or invalid sign-in session. Start again in POS.');
      const db = deps.db(), stateId = c.hash(state), ref = db.doc(`${c.ROOT}/oauth/states/${stateId}`);
      const saved = await db.runTransaction(async tx => {
        const s = value(await tx.get(ref)), a = value(await tx.get(db.doc(AUTH)));
        if (!s.uid || s.expiresAt < deps.now() || a.pending !== stateId) throw new c.SetupError('This sign-in link expired or was replaced. Start again in POS.');
        const staff = value(await tx.get(db.doc('posStaff/' + s.uid)));
        if (!c.isBossRow(staff, s.version)) throw new c.SetupError('The initiating Boss session is no longer authorised.', 403);
        tx.delete(ref); return s;
      });
      if (req.query?.error || typeof code !== 'string' || code.length > 4096)
        throw new c.SetupError('Google sign-in was cancelled or refused. No connection was changed.');
      const creds = deps.clientCreds();
      const result = await google.tokenRequest({ grant_type: 'authorization_code', code,
        code_verifier: open(saved.verifier, creds.secret), redirect_uri: c.REDIRECT, client_id: creds.id, client_secret: creds.secret }, deps.fetch);
      if (!google.validGrant(result)) throw new c.SetupError('Allow both Business Profile and read-only Drive access. Connect again and approve both permissions.');
      await db.runTransaction(async tx => {
        const current = value(await tx.get(db.doc(AUTH)));
        const staff = value(await tx.get(db.doc('posStaff/' + saved.uid)));
        if (current.pending !== stateId || !c.isBossRow(staff, saved.version))
          throw new c.SetupError('The sign-in session changed. Start again in POS.', 409);
        tx.set(db.doc(AUTH), { epoch: crypto.randomUUID(), pending: '', connectedAt: deps.now(),
          token: seal(result.refresh_token, creds.secret), scopes: c.SCOPES, broken: false });
        tx.set(db.doc(automation.CFG), {publishingEnabled:false,reviewsEnabled:false,generation:crypto.randomUUID()},{merge:true});
        tx.set(db.doc(SETTINGS), { location: null, revision: crypto.randomUUID() }, { merge: true });
        tx.delete(db.doc(REPORT)); tx.delete(db.doc(DISCOVERY));
      });
      page(res, 200, 'Google connected for verification', 'Return to Events, open Google My Business Profile, and press Refresh connection. Then discover and confirm HOD. Automation is not enabled.');
    } catch (e) { page(res, e instanceof c.SetupError ? e.status : 500, 'Google connection not completed',
      e instanceof c.SetupError ? e.message : 'Please return to POS and try connecting again.'); }
  };
}
exports.googleBusinessAdmin = functions.region('asia-south1').runWith({ timeoutSeconds: 540, memory: '1GB', secrets: SECRETS }).https.onRequest(makeHandler());
exports.googleBusinessOAuth = functions.region('asia-south1').runWith({ timeoutSeconds: 60, memory: '256MB', secrets: SECRETS }).https.onRequest(makeOAuthHandler());
exports.googleBusinessAutomation = functions.region('asia-south1').runWith({timeoutSeconds:540,memory:'1GB',secrets:SECRETS})
  .pubsub.schedule('0 8,18 * * *').timeZone('Asia/Kolkata').onRun(async()=>{
    const deps=dependencies(), db=deps.db();
    await automation.run(db,()=>connectedReader(db,deps),'publishing',deps.now(),
      (token,loc,fence)=>publishing.api(token,loc,fence,{bucket:admin.storage().bucket(),db}),true);
  });
exports.googleBusinessReviews = functions.region('asia-south1').runWith({timeoutSeconds:540,memory:'256MB',secrets:SECRETS})
  .pubsub.schedule('0 8,18 * * *').timeZone('Asia/Kolkata').onRun(async()=>{
    const deps=dependencies(),db=deps.db();
    await automation.run(db,()=>connectedReader(db,deps),'reviews',deps.now(),
      (token,loc,fence)=>publishing.api(token,loc,fence,{bucket:admin.storage().bucket(),db}),true);
  });
exports.__test = { makeHandler, makeOAuthHandler, snapshot, seal, open, isBoss, AUTH, SETTINGS, REPORT, DISCOVERY };
