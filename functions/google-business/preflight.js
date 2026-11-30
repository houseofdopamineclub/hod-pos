'use strict';
const { monthKey, SetupError } = require('./core');
const { getLocation } = require('./google');
const { children, checkFolder, SCAN_VERSION } = require('./drive-scan');
async function preflight({ get, location, settings, shared, month, now }) {
  if (!monthKey(month)) throw new SetupError('Choose a valid month.');
  const checks = [];
  const check = async (key, label, work) => {
    try { checks.push(await work()); }
    catch (e) { checks.push({ key, label, state: 'failed',
      detail: e instanceof SetupError ? e.message : 'This read-only check failed. Retry after checking access.' }); }
  };
  if (location) {
    await check('location', 'HOD profile and coordinates', async () => {
      const row = await getLocation(get, location.name);
      return { key: 'location', label: 'HOD profile and coordinates',
        state: row.latitude === null ? 'warning' : 'passed',
        detail: `${row.title} — ${row.address}. ${row.latitude === null ? 'Google did not return coordinates. Geotagging cannot be enabled until they are confirmed.' : `Google coordinates: ${row.latitude}, ${row.longitude}. Confirm these match HOD before automation.`}` };
    });
    for (const [key, label, fields] of [
      ['reviews', 'Google reviews (read access)', 'reviews?pageSize=1'],
      ['media', 'Google photo gallery (read access)', 'media?pageSize=1'],
      ['posts', 'Google Event posts (read access)', 'localPosts?pageSize=1'],
    ]) await check(key, label, async () => {
      await get(`https://mybusiness.googleapis.com/v4/${location.name}/${fields}`);
      return { key, label, state: 'passed', detail: 'Read access confirmed. No content was changed. This does not verify publishing permission or content eligibility.' };
    });
  } else checks.push({ key: 'location', label: 'HOD profile selection', state: 'warning', detail: 'Discover profiles and explicitly confirm the correct HOD location first.' });
  // Parallel category scans stay within the Function's timeout even when one
  // source is slow. Each scan has a fixed request/time/depth budget.
  await Promise.all([
    ...[['food', 'Food photos'], ['ambience', 'Property / Ambience photos'], ['people', 'People photos']].map(
      ([key, label]) => check(key, label, () => checkFolder(get, key, label, settings.folders[key], month))),
    check('eventFolder', 'Shared Listings artwork — ' + month,
      () => checkFolder(get, 'eventFolder', 'Shared Listings artwork — ' + month, shared[month] || '', month, { sharedMonth: true })),
  ]);
  return { at: now, month, checks, scanVersion: SCAN_VERSION, sharedSource: shared[month] || '' };
}
module.exports = { children, checkFolder, preflight };
