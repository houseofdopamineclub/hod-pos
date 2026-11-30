'use strict';
// Historical evidence only. Never restores or activates live customer wallets.
const crypto = require('node:crypto');
const COLLECTION = 'owner_target_wallet_history';
function night(value) {
  const parsed = typeof value === 'number'
    ? new Date(Date.UTC(1899, 11, 30) + Math.round(value * 86400000)).toISOString().slice(0, 10)
    : String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed) || new Date(parsed + 'T00:00:00Z').toISOString().slice(0, 10) !== parsed)
    throw new Error('invalid_archive_date');
  return parsed;
}
function paise(value) {
  if (value === '' || value == null || (typeof value !== 'number' && typeof value !== 'string'))
    throw new Error('missing_archive_amount');
  const n = Number(value), p = Math.round(n * 100);
  if (!Number.isFinite(n) || !Number.isSafeInteger(p) || Math.abs(p / 100 - n) > 0.000001 || p < 0)
    throw new Error('invalid_archive_amount');
  return p;
}
function normalize(rows) {
  const unique = new Map();
  for (const row of rows) {
    const date = night(row.date), originalRef = String(row.docId || '').trim();
    if (!originalRef || originalRef.includes('/')) throw new Error('invalid_archive_reference');
    const value = {
      date, originalRef,
      activatedPaise: paise(row.coverActivated),
      balancePaise: paise(row.balance),
      recordedUsedPaise: paise(row.redeemed),
      // The old exporter used coverRecharged, not POS topUpTotal.
      // It does not establish original door collections or subsequent top-ups.
      initialDoorPaise: null, topUpsPaise: null, guestCount: null,
      provenance: 'google-sheets-wallets',
      version: 1,
    };
    const id = crypto.createHash('sha256').update(date + '|' + originalRef).digest('hex');
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const existing = unique.get(id);
    if (existing && existing.fingerprint !== fingerprint) throw new Error('conflicting_archive_wallet');
    unique.set(id, { id, ...value, fingerprint });
  }
  return [...unique.values()];
}
function summarize(rows) {
  const byNight = {};
  for (const r of normalize(rows)) {
    const n = byNight[r.date] ||= { records: 0, unredeemedPaise: 0, redeemedPaise: 0, loadedPaise: 0, counterMismatchRecords: 0,
      initialDoorPaise: null, guestCount: null, coverage: 'non-table-wallet-archive' };
    n.records++;
    if (r.activatedPaise > 0) {
      n.unredeemedPaise += r.balancePaise;
      n.loadedPaise += r.activatedPaise;
      n.redeemedPaise += Math.max(0, r.activatedPaise - r.balancePaise);
    }
    if (r.activatedPaise - r.recordedUsedPaise !== r.balancePaise) n.counterMismatchRecords++;
  }
  return byNight;
}
async function importEvidence(db, rows, { dryRun = true } = {}) {
  const normalized = normalize(rows);
  if (dryRun) return { records: normalized.length, written: 0, dryRun: true };
  let written = 0;
  // Per-chunk transactions make retries idempotent without overwriting
  // conflicting historical money. Only this dedicated evidence collection
  // can be touched; live covers/bookings/bills are never written.
  for (let i = 0; i < normalized.length; i += 100) {
    const chunk = normalized.slice(i, i + 100);
    written += await db.runTransaction(async tx => {
      const refs = chunk.map(r => db.doc(COLLECTION + '/' + r.id));
      const docs = await tx.getAll(...refs);
      for (let j = 0; j < docs.length; j++)
        if (docs[j].exists && docs[j].data().fingerprint !== chunk[j].fingerprint)
          throw new Error('stored_archive_conflict');
      let created = 0;
      for (let j = 0; j < docs.length; j++) if (!docs[j].exists) {
        const { id, ...value } = chunk[j];
        tx.create(refs[j], value); created++;
      }
      return created;
    });
  }
  return { records: normalized.length, written, dryRun: false };
}
module.exports = { COLLECTION, normalize, summarize, importEvidence };
