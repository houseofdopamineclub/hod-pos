'use strict';
const crypto = require('crypto');
// Same server-only collection as listing settings. Never include this document
// in public settings/preview responses; never persist the OTP itself.
function store(db, notify = async () => ({ sent: false })) {
  const ref = db.doc('private_event_listing/bmsAuth');
  const key = () => {
    if (!process.env.LISTING_PASSWORD) throw new Error('Listing credentials are not configured.');
    return crypto.scryptSync(process.env.LISTING_PASSWORD, 'hod-bms-auth-v1', 32);
  };
  const decode = row => {
    if (!row?.sealed) return {};
    const [iv, tag, bytes] = row.sealed.split('.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(bytes, 'base64')), decipher.final()]).toString());
  };
  const save = data => db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() || {};
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const bytes = Buffer.concat([cipher.update(JSON.stringify({ ...decode(old), ...data })), cipher.final()]);
    tx.set(ref, { sealed: [iv, cipher.getAuthTag(), bytes].map(b => b.toString('base64')).join('.') }, { merge: true });
  });
  return {
    read: async () => decode((await ref.get()).data()),
    save,
    clear: () => ref.set({ sealed: null }, { merge: true }),
    async locked(fn) {
      const id = crypto.randomUUID();
      await db.runTransaction(async tx => {
        const row = (await tx.get(ref)).data() || {};
        if (row.lockUntil > Date.now()) throw new Error('BookMyShow authentication is busy. Retry shortly.');
        tx.set(ref, { lockId: id, lockUntil: Date.now() + 90000 }, { merge: true });
      });
      try { return await fn(); }
      finally {
        await db.runTransaction(async tx => {
          const row = (await tx.get(ref)).data() || {};
          if (row.lockId === id) tx.set(ref, { lockUntil: 0 }, { merge: true });
        });
      }
    },
    async alert() {
      let result;
      try { result = await notify('BookMyShow needs login verification. Open POS > Events > Listings and enter the code sent by BookMyShow. Do not share the code in WhatsApp.'); }
      catch { result = { sent: false, reason: 'delivery_unconfirmed' }; }
      await save({ alertSent: !!result.sent, alertReason: result.reason || '' });
    },
  };
}
async function authenticate(api, username, password, auth) {
  const run = async () => {
    const row = auth ? await auth.read() : {};
    if (row.accessToken && row.tokenUntil > Date.now()) return { accessToken: row.accessToken };
    // An expired challenge needs an explicit owner reset. Background polling
    // must not send a fresh SMS and WhatsApp alert every 30 minutes.
    if (row.mfaToken) return { otp: true };
    const response = await api('/v1/auth/token', { method: 'POST', body: { username, password, grantType: 'password' } });
    const token = response.j?.data?.accessToken;
    if (response.status === 200 && token) {
      if (auth) await auth.save({ accessToken: token, tokenUntil: Date.now() + 3600000, mfaToken: '', expiresAt: 0, attempts: 0 });
      return { accessToken: token };
    }
    if (response.status === 401 && response.j?.errors === 'mfa_required' && response.j.mfaToken) {
      if (!auth) return { otp: true };
      // Persist before requesting a challenge, so concurrent event jobs never
      // send repeated codes. Failures require an explicit owner reset.
      await auth.save({ accessToken: '', tokenUntil: 0, mfaToken: response.j.mfaToken,
        expiresAt: Date.now() + 15 * 60000, attempts: 0, challengeReady: false });
      const challenge = await api('/v1/auth/challenge', { method: 'POST', body: { mfaToken: response.j.mfaToken } });
      if (challenge.status !== 200) throw new Error('BookMyShow could not send the verification code. Reset verification in POS before retrying.');
      await auth.save({ challengeReady: true });
      await auth.alert();
      return { otp: true };
    }
    throw new Error(`BookMyShow login failed (${response.status}). Check credentials or retry later.`);
  };
  return auth ? auth.locked(run) : run();
}
async function verify(api, otp, auth) {
  if (!/^\d{4,8}$/.test(otp || '')) throw new Error('Enter the verification code sent by BookMyShow.');
  return auth.locked(async () => {
    const row = await auth.read();
    if (!row.mfaToken || !row.challengeReady || row.expiresAt <= Date.now()) throw new Error('Verification expired or unavailable. Reset verification, then retry BookMyShow.');
    if ((row.attempts || 0) >= 5) throw new Error('Too many verification attempts. Wait for expiry and request a new code.');
    await auth.save({ attempts: (row.attempts || 0) + 1 });
    const r = await api('/v1/auth/token', { method: 'POST',
      body: { grantType: 'mfa_otp', mfaToken: row.mfaToken, otp, isLoginWithOtp: true } });
    const token = r.j?.data?.accessToken;
    if (r.status !== 200 || !token) throw new Error('BookMyShow did not accept the code. Check it and try again.');
    await auth.save({ accessToken: token, tokenUntil: Date.now() + 3600000,
      mfaToken: '', expiresAt: 0, attempts: 0, challengeReady: false });
    return { verified: true };
  });
}
module.exports = { store, authenticate, verify };
