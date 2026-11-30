'use strict';
const { google } = require('googleapis');
const crypto = require('node:crypto');
const { StudioError, folderId } = require('./core');
const data = s => s.exists ? s.data() : {};
// Mirrors cloud-functions/google-business/core.js DEFAULT_FOLDERS (separate deployment; no cross-package import).
const GBP_DEFAULT_FOLDERS = {
  ambience: 'https://drive.google.com/drive/folders/1JYPQpfr2Ox5U3KXVj2rlw1KLLfkb2YwQ',
  people: 'https://drive.google.com/drive/folders/1-cQwHBk0PAqxjcHDnYSIHz_WYdaKOlB8',
};
/** Explicit setting wins, including an explicit blank (owner turned the source off). */
const gbpFolder = (gbp, key) => gbp.folders && Object.prototype.hasOwnProperty.call(gbp.folders, key) ? gbp.folders[key] : GBP_DEFAULT_FOLDERS[key];
async function drive(db) {
  // Reuse the existing authorised Google Business Drive connection read-only.
  const auth = data(await db.doc('private_google_business/auth').get());
  if (auth.token) {
    const secret = process.env.YOUTUBE_CLIENT_SECRET;
    if (!secret || !process.env.YOUTUBE_CLIENT_ID) throw new StudioError('Bind the existing Google OAuth secrets to Story Studio.', 503);
    const [iv, encrypted, tag] = auth.token.split('.').map(s => Buffer.from(s, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', crypto.createHash('sha256').update('hod-gbp-v1:' + secret).digest(), iv);
    decipher.setAuthTag(tag);
    const refreshToken = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString();
    const oauth = new google.auth.OAuth2(process.env.YOUTUBE_CLIENT_ID, secret);
    oauth.setCredentials({ refresh_token: refreshToken });
    return google.drive({ version: 'v3', auth: oauth });
  }
  // Same read-only runtime identity used by existing event/ads Drive imports.
  return google.drive({ version: 'v3', auth: new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/drive.readonly'] }) });
}
async function discover(db, settings, date, deps = {}) {
  const [ads, youtube, gbp] = await Promise.all(['private_meta_ads/settings', 'private_youtube/settings', 'private_google_business/settings'].map(p => db.doc(p).get().then(data)));
  // Owner-verified dated folders. Discover their actual month ancestor rather
  // than treating the recurring MON/TUE/... creative library as this calendar.
  const datedRoots = date.slice(0, 7) === '2026-11' ? [
    ['2026-11-28', 'https://drive.google.com/drive/folders/193MryrKzvZ9Kctp6Obs7bzCGM1j50WPo'],
    ['2026-11-29', 'https://drive.google.com/drive/folders/1lbCDlRT77CK3QRhqchIk9dsm0pNekmXx']
  ] : [];
  const api = deps.api || await drive(db);
  let calendarRoot = null;
  if (datedRoots.length && api.files.get) {
    try {
      let id = folderId(datedRoots[0][1]);
      for (let depth = 0; depth < 4 && id; depth++) {
        const { data: meta } = await api.files.get({ fileId: id, fields: 'id,name,parents', supportsAllDrives: true }, { timeout: 10000 });
        if (/nov(?:ember)?/i.test(meta.name || '') && !/\b\d{1,2}\s+nov/i.test(meta.name || '')) {
          calendarRoot = ['2026-11 event calendar', 'https://drive.google.com/drive/folders/' + id]; break;
        }
        id = meta.parents?.[0];
      }
    } catch { /* Direct verified day folders remain available if ancestry is private. */ }
  }
  const raw = [
    ...datedRoots.sort((a, b) => Number(b[0] === date) - Number(a[0] === date)),
    ...(calendarRoot ? [calendarRoot] : []),
    ['Monthly event artwork', ads.driveFolders?.[date.slice(0, 7)]],
    ['YouTube source footage', youtube.folderUrl],
    // F&B sits inside People; scanning it first labels food photos so they never appear as club photos.
    ['F&B', 'https://drive.google.com/drive/folders/1U5OBrwAQMZgTUak4Gt8X67LXt-B2vqBT'],
    ['People', gbpFolder(gbp, 'people')], ['Ambience', gbpFolder(gbp, 'ambience')],
    ['Story footage', settings.footageFolder]
  ];
  const folders = [], warnings = [];
  for (const [label, url] of raw) {
    if (!url || folders.some(f => f.url === url)) continue;
    try { folders.push({ label, url, id: folderId(url), resourceKey: new URL(url).searchParams.get('resourcekey') || '' }); }
    catch { warnings.push(label + ': configured link is not a supported Drive folder URL.'); }
  }
  if (!folders.length) return { folders: [], files: [], warnings: ['No existing Drive source found. Add a Story footage folder or configure the existing event/YouTube sources.'] };
  const files = [], seen = new Set();
  // Fair scan budget: each configured root gets its own share, so a large monthly
  // poster archive cannot starve People/Ambience. Inside a root, folders for the
  // requested month (or newest-looking names) are scanned first.
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const monthName = months[Number(date.slice(5, 7)) - 1], ym = date.slice(0, 7);
  const rank = name => {
    const n = String(name).toLowerCase(), day = require('./core').driveDate(n, ym);
    if (day) return day === date ? -2 : 1;
    if (new RegExp('week\\s*0?' + Math.ceil(Number(date.slice(8)) / 7) + '\\b').test(n)) return -1;
    return n.includes(ym) || n.startsWith(monthName) || new RegExp('\\b' + monthName).test(n) ? 0 : /\b20\d{2}\b/.test(n) && !n.includes(date.slice(0, 4)) ? 2 : 1;
  };
  const queues = folders.map((f, root) => [{ id: f.id, path: f.label, depth: 0, resourceKey: f.resourceKey, root }]);
  const perRoot = folders.map(() => ({ scanned: 0, files: 0 }));
  const folderShare = Math.max(4, Math.floor(40 / folders.length)), fileShare = Math.max(60, Math.floor(600 / folders.length));
  const queue = { get length() { return queues.reduce((n, q) => n + q.length, 0); } };
  const nextJob = () => {
    const order = queues.map((q, i) => i).filter(i => queues[i].length && perRoot[i].scanned < folderShare && perRoot[i].files < fileShare)
      .sort((a, b) => perRoot[a].scanned - perRoot[b].scanned);
    return order.length ? queues[order[0]].shift() : null;
  };
  let scanned = 0;
  const deadline = Date.now() + 90000;
  let f;
  while (scanned < 40 && files.length < 600 && Date.now() < deadline && (f = nextJob())) {
    if (seen.has(f.id)) continue;
    seen.add(f.id); scanned++; perRoot[f.root].scanned++;
    let pageToken; const children = [];
    do {
      let response;
      try {
        response = await api.files.list({ q: `'${f.id}' in parents and trashed=false`, pageSize: 100, pageToken,
          fields: 'nextPageToken,files(id,name,mimeType,size,resourceKey,imageMediaMetadata(width,height))', supportsAllDrives: true, includeItemsFromAllDrives: true },
        { timeout: 15000, ...(f.resourceKey ? { headers: { 'X-Goog-Drive-Resource-Keys': f.id + '/' + f.resourceKey } } : {}) });
      } catch { warnings.push(f.path + ': unavailable to the existing Drive connection.'); break; }
      for (const v of response.data.files || []) {
        if (v.mimeType === 'application/vnd.google-apps.folder') {
          if (f.depth < 4) children.push({ id: v.id, name: v.name, path: f.path + '/' + v.name, depth: f.depth + 1, resourceKey: v.resourceKey || '', root: f.root });
          else warnings.push(f.path + ': deeper folders were not scanned.');
        } else if (/^(image\/(?:jpeg|png|webp)|video\/(?:mp4|quicktime))$/.test(v.mimeType) && perRoot[f.root].files < fileShare) {
          if (!files.some(x => x.id === v.id)) { perRoot[f.root].files++; files.push({ id: v.id, name: v.name, mimeType: v.mimeType, path: f.path, size: Number(v.size || 0),
            resourceKey: v.resourceKey || '', width: Number(v.imageMediaMetadata?.width || 0), height: Number(v.imageMediaMetadata?.height || 0) }); }
        }
      }
      pageToken = response.data.nextPageToken;
    } while (pageToken && files.length < 600 && Date.now() < deadline);
    // Requested month first, then undated, then other years; stable by name.
    children.sort((a, b) => rank(a.name) - rank(b.name) || String(b.name).localeCompare(String(a.name)));
    queues[f.root].unshift(...children.filter(c => rank(c.name) <= 0));
    queues[f.root].push(...children.filter(c => rank(c.name) > 0));
  }
  if (queue.length || files.length >= 600 || Date.now() >= deadline) warnings.push('Scan limit reached; use a smaller curated footage folder for complete results.');
  const lib = await library(api, deps.library);
  warnings.push(...lib.warnings);
  const kept = files.slice(0, 600), ids = new Set(kept.map(x => x.id));
  return { folders, files: [...kept, ...lib.files.filter(x => !ids.has(x.id))], warnings };
}
/**
 * Curated HOD Drive library (sharp photos / clips picked from the owner's Drive), referenced
 * read-only by file id. A category is used only if the Story Studio Drive identity can read it.
 */
async function library(api, list) {
  const files = [], warnings = [];
  if (!api?.files?.get) return { files, warnings };
  let entries = list;
  if (!entries) { try { entries = require('./library.json').files || []; } catch { entries = []; } }
  const cats = [...new Set(entries.map(e => e.category))].filter(c => c !== 'Posters');
  for (const cat of cats) {
    const items = entries.filter(e => e.category === cat);
    let readable = false;
    for (const probe of items.slice(0, 2)) {
      try {
        await api.files.get({ fileId: probe.id, fields: 'id', supportsAllDrives: true }, { timeout: 10000, ...(probe.resourceKey ? { headers: { 'X-Goog-Drive-Resource-Keys': probe.id + '/' + probe.resourceKey } } : {}) });
        readable = true; break;
      } catch { /* try next */ }
    }
    if (!readable) { warnings.push('Curated library ' + cat + ': not shared with the Story Studio Drive account; skipped.'); continue; }
    for (const e of items) files.push({ id: e.id, name: e.name, mimeType: e.mimeType, path: 'Library/' + cat, size: Number(e.size || 0), resourceKey: e.resourceKey || '', width: e.width || 0, height: e.height || 0 });
  }
  return { files, warnings };
}
async function events(db, date) {
  const week = require('./creative').week(date);
  const end = [week.end, new Date(Date.parse(date) + 3 * 86400000).toISOString().slice(0, 10)].sort().pop();
  const snapshot = await db.collection('events').where('date', '>=', week.start).where('date', '<=', end).limit(100).get();
  return snapshot.docs.map(d => ({ ...d.data(), id: d.id })).filter(e => e.published === true && e.active !== false
    && e.status !== 'draft' && e.status !== 'cancelled' && typeof e.title === 'string' && typeof e.image === 'string');
}
async function posterBytes(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.hostname !== 'firebasestorage.googleapis.com'
    || !/^\/v0\/b\/hod-tickets(?:\.firebasestorage\.app|\.appspot\.com)\/o\//.test(u.pathname))
    throw new StudioError('Event poster is not in the approved HOD Storage bucket.');
  const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!r.ok || !/^image\/(jpeg|png|webp)/.test(r.headers.get('content-type') || '')) throw new StudioError('Event poster could not be read.');
  const chunks = []; let total = 0;
  for await (const chunk of r.body) {
    total += chunk.length;
    if (total > 12 * 1024 * 1024) throw new StudioError('Event poster is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
module.exports = { GBP_DEFAULT_FOLDERS, gbpFolder, discover, library, drive, events, posterBytes };
