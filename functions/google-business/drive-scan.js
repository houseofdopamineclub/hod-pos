'use strict';
// Read-only discovery. Bounded pagination and traversal, never an upload queue.
const { folderId, monthKey, SetupError } = require('./core');
const FOLDER = 'application/vnd.google-apps.folder';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const FULL = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SCAN_VERSION = 2;

function period(name) {
  const text = String(name || '').toLowerCase();
  const year = text.match(/\b(20\d{2})\b/);
  const dated = text.match(/\b(20\d{2})[-_/ .](0?[1-9]|1[0-2])(?:\b|[-_/ .])/);
  if (dated) return { year: Number(dated[1]), month: Number(dated[2]) };
  const tokens = text.match(/[a-z]+/g) || [];
  const m = MONTHS.findIndex((short, i) => tokens.includes(short) || tokens.includes(FULL[i]) || (i === 8 && tokens.includes('sept')));
  return { year: year ? Number(year[1]) : null, month: m < 0 ? null : m + 1 };
}
function eligible(name, month) {
  const p = period(name);
  return (!p.year || p.year === Number(month.slice(0, 4))) && (!p.month || p.month === Number(month.slice(5)));
}
async function children(get, id, size = 100, pageToken = '') {
  const q = new URLSearchParams({ q: `'${id.replace(/['\\]/g, '')}' in parents and trashed = false`,
    fields: 'files(id,name,mimeType),nextPageToken', pageSize: String(size),
    supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', orderBy: 'folder,name' });
  if (pageToken) q.set('pageToken', pageToken);
  return get('https://www.googleapis.com/drive/v3/files?' + q);
}
async function scanFolder(get, link, month, { sharedMonth = false, maxRequests = 30, maxDepth = 6,
  deadlineMs = 55000, clock = Date.now } = {}) {
  if (!monthKey(month)) throw new SetupError('Choose a valid month.');
  const id = folderId(link), started = clock();
  const meta = await get(`https://www.googleapis.com/drive/v3/files/${id}?fields=id,name,mimeType,trashed&supportsAllDrives=true`);
  if (meta.trashed || meta.mimeType !== FOLDER) throw new SetupError('This link is not an accessible, active Drive folder.');
  const result = { imageCount: 0, scannedFolders: 0, folders: [], files: [], truncated: false,
    skippedFolders: 0, unsupportedFiles: 0, entries: 0, scanVersion: SCAN_VERSION, rootName: meta.name || 'Drive folder',
    monthOnlyFolders: false, errors: [] };
  // A Listings month mapping is authoritative for its root; nested explicit
  // different-month/year folders are still excluded.
  if (!sharedMonth && !eligible(meta.name, month)) {
    result.skippedFolders++;
    return result;
  }
  const queue = [{ id, path: '', depth: 0 }], visited = new Set(), fileIds = new Set();
  let requests = 0;
  while (queue.length) {
    if (requests >= maxRequests || clock() - started >= deadlineMs) { result.truncated = true; break; }
    const current = queue.shift();
    if (visited.has(current.id)) continue;
    visited.add(current.id); result.scannedFolders++;
    let pageToken = '';
    const seenTokens = new Set();
    do {
      if (requests >= maxRequests || clock() - started >= deadlineMs) { result.truncated = true; break; }
      requests++;
      let page;
      try { page = await children(get, current.id, 100, pageToken); }
      catch (e) {
        if (current.depth === 0) throw e;
        result.errors.push(e instanceof SetupError ? e.message : 'A nested folder could not be read.');
        result.truncated = true; break;
      }
      for (const f of page.files || []) {
        if (typeof f.id !== 'string' || typeof f.name !== 'string') continue;
        result.entries++;
        const path = current.path ? current.path + '/' + f.name : f.name;
        if (f.mimeType === FOLDER) {
          if (!eligible(f.name, month)) { result.skippedFolders++; continue; }
          const p = period(f.name);
          if (p.month && !p.year) result.monthOnlyFolders = true;
          if (result.folders.length < 40) result.folders.push({ id: f.id, name: path });
          if (current.depth < maxDepth) queue.push({ id: f.id, path, depth: current.depth + 1 });
          else result.truncated = true;
        } else if (['image/jpeg', 'image/png'].includes(f.mimeType)) {
          if (fileIds.has(f.id)) continue;
          fileIds.add(f.id); result.imageCount++;
          if (result.files.length < 60) result.files.push({ id: f.id, name: path, mimeType: f.mimeType });
        } else {
          // Includes Drive shortcuts: deliberately do not follow targets out of
          // the configured category/month tree.
          result.unsupportedFiles++;
        }
      }
      pageToken = page.nextPageToken || '';
      if (pageToken && seenTokens.has(pageToken)) { result.truncated = true; break; }
      seenTokens.add(pageToken);
    } while (pageToken);
    if (pageToken) break;
  }
  return result;
}
async function checkFolder(get, key, label, link, month, options = {}) {
  if (!link) return { key, label, state: 'warning', detail: 'No folder configured. Add it when ready.',
    imageCount: 0, scannedFolders: 0, truncated: false, scanVersion: SCAN_VERSION, folders: [], files: [] };
  const r = await scanFolder(get, link, month, options);
  const details = [`${r.rootName}: accessible. ${r.imageCount} JPG/PNG photo(s) found for ${month}, across ${r.scannedFolders} folder(s).`];
  if (!r.entries && !r.skippedFolders) details.push('Waiting for photos.');
  else if (!r.imageCount) details.push(r.truncated ? 'No matching photos found within the scan limits; this does not mean the folder is empty.' : 'No matching JPG/PNG photos found. Add photos to the selected month or an undated folder.');
  if (r.skippedFolders) details.push(`${r.skippedFolders} other-month/year folder(s) skipped.`);
  if (r.monthOnlyFolders) details.push('Month-only folder names are interpreted within the selected year; add a year to avoid ambiguity.');
  if (r.unsupportedFiles) details.push(`${r.unsupportedFiles} non-JPG/PNG file(s) or shortcuts skipped.`);
  if (r.truncated) details.push('Scan incomplete: a request, time, depth or access limit was reached.');
  if (r.errors.length) details.push(r.errors[0]);
  details.push('Only file metadata was read. Image content, geotags and Google publishing acceptance are not verified.');
  return { key, label, state: r.truncated || !r.imageCount ? 'warning' : 'passed',
    imageCount: r.imageCount, scannedFolders: r.scannedFolders, truncated: r.truncated, scanVersion: SCAN_VERSION,
    waitingForPhotos: !r.imageCount && !r.truncated && !r.unsupportedFiles,
    detail: details.join(' '), folders: r.folders, files: r.files };
}
module.exports = { children, checkFolder, scanFolder, period, eligible, SCAN_VERSION };
