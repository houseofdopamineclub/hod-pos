'use strict';
const crypto = require('node:crypto');
const COLLECTION = 'retained_financial_history';
const SOURCES = new Set(['covers', 'tableReservations']);
const CREDENTIAL_KEYS = new Set(['walletSecret', 'accessToken', 'refreshToken',
  'sessionToken', 'password', 'pin', 'pinHash', 'otp', 'otpHash']);
function financialCopy(value) {
  if (Array.isArray(value)) return value.map(financialCopy);
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !CREDENTIAL_KEYS.has(key))
    .map(([key, child]) => [key, financialCopy(child)]));
}
async function retainBeforeRemoval(db, { source, id, eventId, eventTime, before, after }) {
  if (!SOURCES.has(source) || !id || !eventId) throw new Error('invalid_retention_event');
  if (!before) return { retained: false, reason: 'created' };
  if (after && before.date === after.date)
    return { retained: false, reason: 'ordinary_update' };
  const key = crypto.createHash('sha256').update(JSON.stringify([source, id, eventId])).digest('hex');
  const ref = db.collection(COLLECTION).doc(key);
  const row = {
    version: 1, sourceCollection: source, sourceId: id,
    sourceDate: typeof before.date === 'string' ? before.date : null,
    eventId, eventTime: eventTime || null,
    reason: after ? 'date_changed' : 'deleted',
    data: financialCopy(before),
  };
  const created = await db.runTransaction(async tx => {
    if ((await tx.get(ref)).exists) return false;
    tx.create(ref, row);
    return true;
  });
  return { retained: true, created };
}
module.exports = { COLLECTION, financialCopy, retainBeforeRemoval };
