'use strict';
const { folderId, monthKey, SetupError } = require('./core');
const { getLocation } = require('./google');
const FOLDER = 'application/vnd.google-apps.folder';

async function children(get, id, size = 30) {
  const q = new URLSearchParams({ q: `'${id}' in parents and trashed = false`,
    fields: 'files(id,name,mimeType),nextPageToken', pageSize: String(size),
    supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', orderBy: 'name' });
  return get('https://www.googleapis.com/drive/v3/files?' + q);
}
async function checkFolder(get, key, label, link) {
  if (!link) return { key, label, state: 'warning', detail: 'No folder configured. Add it when ready.', folders: [], files: [] };
  const id = folderId(link);
  const meta = await get(`https://www.googleapis.com/drive/v3/files/${id}?fields=id,name,mimeType,trashed&supportsAllDrives=true`);
  if (meta.trashed || meta.mimeType !== FOLDER) throw new SetupError('This link is not an accessible, active Drive folder.');
  const first = await children(get, id);
  const folders = (first.files || []).filter(r => r.mimeType === FOLDER);
  const files = (first.files || []).filter(r => r.mimeType !== FOLDER).slice(0, 30);
  // Inspect only a small sample, not the whole archive. Return the actual names.
  for (const sub of folders.slice(0, 3)) {
    const sample = await children(get, sub.id, 10);
    for (const f of sample.files || []) {
      if (f.mimeType !== FOLDER && files.length < 60)
        files.push({ ...f, name: `${sub.name}/${f.name}` });
    }
  }
  const photos = files.filter(f => ['image/jpeg', 'image/png'].includes(f.mimeType));
  const state = photos.length ? 'passed' : 'warning';
  return { key, label, state, folders: folders.map(f => ({ id: f.id, name: f.name })), files,
    detail: !first.files?.length ? `${meta.name}: accessible but empty. Waiting for photos.`
      : `${meta.name}: accessible. ${photos.length} JPG/PNG photo(s) found in a limited sample of the first 30 entries and up to 3 subfolders. ${first.nextPageToken ? 'More entries exist. ' : ''}This is not a full scan or an artwork/geotag validation.` };
}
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
  for (const [key, label] of [['food', 'Food photos'], ['ambience', 'Property / Ambience photos'], ['people', 'People photos']])
    await check(key, label, () => checkFolder(get, key, label, settings.folders[key]));
  await check('eventFolder', 'Shared Listings artwork — ' + month, () => checkFolder(get, 'eventFolder', 'Shared Listings artwork — ' + month, shared[month] || ''));
  return { at: now, month, checks };
}
module.exports = { children, checkFolder, preflight };
