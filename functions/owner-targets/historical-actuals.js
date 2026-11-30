'use strict';
const { readHistoricalWallets } = require('./historical-wallet-reader');
const { settledAt } = require('./core');
const crypto = require('node:crypto');
function timestamp(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  if (value?.toMillis) return value.toMillis();
  if (value?.toDate) return value.toDate().getTime();
  return NaN;
}
function money(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('historical_amount_unavailable');
  const p = Math.round(value * 100);
  if (!Number.isSafeInteger(p)) throw new Error('historical_amount_invalid');
  return p;
}
function sourceDigest(gst, venue) {
  return crypto.createHash('sha256').update(JSON.stringify({
    schema: gst._schema, authority: gst._settlementAuthority, at: timestamp(gst._at),
    subtotal: gst.subtotal, discount: gst.discount,
    departments: ['FOOD','LIQUOR','NAB','SMOKE'].map(key => gst.dept?.[key]?.net ?? null),
    entry: venue.entryCollected, venueAt: timestamp(venue._computedAt),
    provisional: venue._provisional === true,
  })).digest('hex');
}
async function recover(db, result) {
  const night = result.night;
  const [gstSnap, venueSnap, wallets] = await Promise.all([
    db.doc(`gst_night_summaries/${night}`).get(),
    db.doc(`daily_summaries/${night}`).get(),
    readHistoricalWallets(db, night),
  ]);
  const gst = gstSnap.data(), venue = venueSnap.data();
  if (!gst || !venue || gst._settlementAuthority !== 2 ||
      gst._schema !== result.diagnostics.gstSchemaVersion ||
      !Number.isSafeInteger(gst._schema) ||
      !(timestamp(gst._at) >= settledAt(night)) ||
      !(timestamp(venue._computedAt) >= settledAt(night)) ||
      venue._provisional === true ||
      wallets.archivedUnusedPaise === null)
    throw new Error('historical_source_incomplete');
  if (result.diagnostics.fundedTableWallets !== 0)
    throw new Error('historical_table_wallet_review_required');
  // Keep the approved saved POS/GST net untouched. This is not the separate
  // diagnostic deduplication result and never rewrites a GST/Audit cache.
  const net = money(gst.subtotal) - money(gst.discount);
  const entry = money(venue.entryCollected);
  const values = {
    ...result.values, net, entry,
    ownerTotal: net + entry + wallets.archivedUnusedPaise,
    covers: null, door: null, guests: null,
  };
  for (const [key, department] of [['food','FOOD'],['liquor','LIQUOR'],['nab','NAB'],['smoke','SMOKE']])
    values[key] = typeof gst.dept?.[department]?.net === 'number'
      ? money(gst.dept[department].net) : null;
  return { values, sourceDigest: sourceDigest(gst, venue), details: {
    netSource: 'existing-saved-pos-gst', walletSource: wallets.coverage,
    netSourceAt: new Date(timestamp(gst._at)).toISOString(),
    archivedWallets: wallets.records, unredeemedPaise: wallets.archivedUnusedPaise,
    historicalFieldsUnavailable: ['initial-door', 'recharges', 'guest-headcount'],
    note: 'Recovered wallet balances; existing saved GST net preserved. Audit-export net differences are not corrected here.',
  } };
}
module.exports = { recover, sourceDigest };
