'use strict';
const { COLLECTION, normalize } = require('./archive-source');

// Historical evidence is NOT an active wallet and never grants spending
// authority. In particular, missing records must not become a zero balance.
async function readHistoricalWallets(db, night) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(night) ||
      new Date(night + 'T00:00:00Z').toISOString().slice(0, 10) !== night)
    throw new Error('invalid_historical_night');
  const state = (await db.doc('private_config/owner_target_archive_import').get()).data();
  if (state?.status !== 'complete') return {
    night, records: 0, archivedUnusedPaise: null,
    initialDoorPaise: null, rechargesPaise: null, guests: null,
    coverage: 'archive_import_incomplete',
  };
  const expected = (await db.doc(`owner_target_archive_nights/${night}`).get()).data();
  const snapshot = await db.collection(COLLECTION).where('date', '==', night).get();
  if ((expected && (expected.sourceSha256 !== state.sha256 || expected.records !== snapshot.docs.length)) ||
      (!expected && snapshot.docs.length)) throw new Error('historical_wallet_coverage_mismatch');
  if (!snapshot.docs.length) return {
    night, records: 0, archivedUnusedPaise: null,
    initialDoorPaise: null, rechargesPaise: null, guests: null,
    coverage: 'unavailable',
  };
  let unused = 0;
  const identities = new Set();
  for (const doc of snapshot.docs) {
    const value = doc.data();
    if (value.date !== night || value.version !== 1 ||
        value.provenance !== 'google-sheets-wallets' ||
        !['activatedPaise', 'balancePaise', 'recordedUsedPaise']
          .every(key => Number.isSafeInteger(value[key]) && value[key] >= 0))
      throw new Error('invalid_historical_wallet');
    const [verified] = normalize([{
      date: value.date, docId: value.originalRef,
      coverActivated: value.activatedPaise / 100,
      balance: value.balancePaise / 100,
      redeemed: value.recordedUsedPaise / 100,
    }]);
    if (doc.id !== verified.id || value.fingerprint !== verified.fingerprint ||
        identities.has(verified.id)) throw new Error('historical_wallet_integrity_failed');
    identities.add(verified.id);
    if (value.activatedPaise > 0) unused += value.balancePaise;
  }
  if (!Number.isSafeInteger(unused)) throw new Error('historical_amount_overflow');
  if (unused !== expected.unredeemedPaise) throw new Error('historical_wallet_total_mismatch');
  return {
    night, records: identities.size, archivedUnusedPaise: unused,
    initialDoorPaise: null, rechargesPaise: null, guests: null,
    // A successful archive read does not establish table-wallet completeness.
    coverage: 'non-table-wallet-archive',
  };
}
module.exports = { readHistoricalWallets };
