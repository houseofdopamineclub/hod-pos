'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const archive = require('./archive-source');
const STATE = 'private_config/owner_target_archive_import';
const NIGHTS = 'owner_target_archive_nights';

function readBundle(directory = __dirname) {
  const dataFile = path.join(directory, 'archive-data.json');
  const manifestFile = path.join(directory, 'archive-manifest.json');
  if (!fs.existsSync(dataFile) && !fs.existsSync(manifestFile)) return null;
  if (!fs.existsSync(dataFile) || !fs.existsSync(manifestFile)) throw new Error('incomplete_archive_bundle');
  const bytes = fs.readFileSync(dataFile);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  if (manifest.version !== 1 || manifest.sha256 !== digest) throw new Error('archive_bundle_hash_mismatch');
  const rows = JSON.parse(bytes);
  if (!Array.isArray(rows)) throw new Error('invalid_archive_bundle');
  const normalized = archive.normalize(rows);
  if (normalized.length !== manifest.records || rows.some(r => r.date < manifest.from || r.date > manifest.to))
    throw new Error('archive_bundle_coverage_mismatch');
  return { rows, digest, manifest, summaries: archive.summarize(rows) };
}

async function run(db, options = {}) {
  const bundle = readBundle(options.directory);
  if (!bundle) return { available: false, reason: 'archive_not_packaged' };
  const state = db.doc(STATE);
  const saved = (await state.get()).data();
  if (saved?.status === 'complete' && saved.sha256 === bundle.digest)
    return { available: true, imported: true, records: saved.records };
  await state.set({ status: 'importing', sha256: bundle.digest,
    records: bundle.manifest.records, startedAt: Date.now() }, { merge: true });
  try {
    const result = await archive.importEvidence(db, bundle.rows, { dryRun: false });
    // These are explicitly archive-only summaries, not certified sales,
    // targets or active wallet balances. No accounting cache is overwritten.
    const entries = Object.entries(bundle.summaries);
    for (let start = 0; start < entries.length; start += 100) {
      const batch = db.batch();
      for (const [night, summary] of entries.slice(start, start + 100))
        batch.set(db.doc(`${NIGHTS}/${night}`), {
          ...summary, night, sourceSha256: bundle.digest, version: 1,
          initialDoorPaise: null, rechargesPaise: null, guestCount: null,
        });
      await batch.commit();
    }
    await state.set({ status: 'complete', sha256: bundle.digest, records: result.records,
      from: bundle.manifest.from, to: bundle.manifest.to,
      completedAt: Date.now(), nightsWithRecords: entries.length }, { merge: true });
    return { available: true, imported: true, records: result.records };
  } catch (error) {
    await state.set({ status: 'failed', errorCode: 'archive_import_failed' }, { merge: true });
    throw error;
  }
}
module.exports = { readBundle, run, STATE, NIGHTS };
