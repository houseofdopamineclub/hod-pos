'use strict';
const crypto = require('node:crypto');
const ROOT = 'private_google_business';
const REDIRECT = 'https://asia-south1-hod-tickets.cloudfunctions.net/googleBusinessOAuth';
const SCOPES = ['https://www.googleapis.com/auth/business.manage', 'https://www.googleapis.com/auth/drive.readonly'];
const DEFAULT_FOLDERS = {
  food: 'https://drive.google.com/drive/folders/1lMttMjHedCft6zz0f64ylIp3AUYMPc4c',
  ambience: 'https://drive.google.com/drive/folders/1JYPQpfr2Ox5U3KXVj2rlw1KLLfkb2YwQ',
  people: 'https://drive.google.com/drive/folders/1-cQwHBk0PAqxjcHDnYSIHz_WYdaKOlB8',
};
class SetupError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const hash = v => crypto.createHash('sha256').update(v).digest('hex');
function folderId(value) {
  try {
    const u = new URL(value);
    const match = u.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{10,200})\/?$/);
    if (u.protocol !== 'https:' || u.hostname !== 'drive.google.com' || u.port || u.username || u.password || !match) throw 0;
    return match[1];
  } catch { throw new SetupError('Use a Google Drive folder link, not an individual file link.'); }
}
function folders(input) {
  if (!input || typeof input !== 'object') throw new SetupError('Enter the photo folder links.');
  return Object.fromEntries(Object.keys(DEFAULT_FOLDERS).map(k => {
    const value = String(input[k] || '').trim();
    return [k, value ? 'https://drive.google.com/drive/folders/' + folderId(value) : ''];
  }));
}
const isLocation = value => typeof value === 'string' && /^accounts\/[0-9]+\/locations\/[0-9]+$/.test(value);
const monthKey = value => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const isBossRow = (row, version) => !!row && row.active !== false && row.authVersion === version
  && (Array.isArray(row.roles) ? row.roles : [row.role]).includes('admin');
function locationView(account, row) {
  if (!/^accounts\/\d+$/.test(account) || !/^locations\/\d+$/.test(row.name || '')) throw new SetupError('Google returned an invalid location identifier.');
  const a = row.storefrontAddress || {};
  const lat = row.latlng?.latitude, lng = row.latlng?.longitude;
  const valid = typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  let mapsUrl = '';
  try {
    const u = new URL(row.metadata?.mapsUri || '');
    if (u.protocol === 'https:' && ['google.com', 'www.google.com', 'maps.google.com', 'maps.app.goo.gl'].includes(u.hostname)) mapsUrl = u.href;
  } catch {}
  return { name: account + '/' + row.name, title: String(row.title || '').slice(0, 240),
    address: [...(a.addressLines || []), a.locality, a.administrativeArea, a.postalCode, a.regionCode].filter(Boolean).join(', '),
    latitude: valid ? lat : null, longitude: valid ? lng : null, mapsUrl };
}
module.exports = { ROOT, REDIRECT, SCOPES, DEFAULT_FOLDERS, SetupError, hash, folderId, folders, isLocation, monthKey, isBossRow, locationView };
