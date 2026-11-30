'use strict';
const crypto = require('node:crypto');
function store(db, now = Date.now) {
  const ref = db.doc('private_event_listing/district');
  const key = () => {
    if (!process.env.LISTING_PASSWORD) throw new Error('Listing encryption is not configured.');
    return crypto.scryptSync(process.env.LISTING_PASSWORD, 'hod-district-v1', 32);
  };
  const decode = row => {
    if (!row?.sealed) return {};
    const [iv, tag, bytes] = row.sealed.split('.').map(v => Buffer.from(v, 'base64'));
    const c = crypto.createDecipheriv('aes-256-gcm', key(), iv); c.setAuthTag(tag);
    return JSON.parse(Buffer.concat([c.update(bytes), c.final()]).toString());
  };
  const read = async () => decode((await ref.get()).data());
  const save = async value => {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const bytes = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
    await ref.set({ sealed: [iv, c.getAuthTag(), bytes].map(v => v.toString('base64')).join('.') }, { merge: true });
  };
  return { read, save, async locked(fn) {
    const id = crypto.randomUUID();
    await db.runTransaction(async tx => {
      const row = (await tx.get(ref)).data() || {};
      if (row.lockUntil > now()) throw new Error('District is busy. Wait for the current operation.');
      tx.set(ref, { lockId: id, lockUntil: now() + 10 * 60000 }, { merge: true });
    });
    try { return await fn(); }
    finally { await db.runTransaction(async tx => {
      if ((await tx.get(ref)).data()?.lockId === id) tx.set(ref, { lockUntil: 0 }, { merge: true });
    }); }
  } };
}
module.exports = { store };
