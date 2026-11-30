'use strict';
const { SetupError, SCOPES, locationView, isLocation } = require('./core');
const ORIGINS = new Set(['https://mybusiness.googleapis.com', 'https://mybusinessaccountmanagement.googleapis.com',
  'https://mybusinessbusinessinformation.googleapis.com', 'https://www.googleapis.com']);

// Deliberately GET-only. This preflight module has no Google publishing capability.
function reader(token, fetchImpl = fetch) {
  return async function get(url) {
    if (!ORIGINS.has(new URL(url).origin)) throw new SetupError('Unexpected Google API address.');
    let res;
    try { res = await fetchImpl(url, { method: 'GET', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(20000) }); }
    catch { throw new SetupError('Google did not respond. Try the read-only check again.', 502); }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reasons = JSON.stringify(body.error?.details || []) + JSON.stringify(body.error?.errors || []);
      if (res.status === 401) throw new SetupError('Google sign-in has expired. Connect Google again.', 401);
      if (/SERVICE_DISABLED|accessNotConfigured/.test(reasons))
        throw new SetupError('This Google API is not enabled for hod-tickets. Enable the API named in this check, then retry.', 403);
      if (res.status === 403) throw new SetupError('Google denied access. Check the connected account, permissions, API enablement and approved quota.', 403);
      if (res.status === 404) throw new SetupError('Not found or not shared with the connected Google account.', 404);
      if (res.status === 429) throw new SetupError('Google rate limit reached. Wait before checking again.', 429);
      throw new SetupError(`Google returned HTTP ${res.status}. No public changes were made.`, 502);
    }
    return body;
  };
}
async function tokenRequest(params, fetchImpl = fetch) {
  let response;
  try { response = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params), signal: AbortSignal.timeout(20000),
  }); } catch { throw new SetupError('Google sign-in request timed out. Try again.', 502); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token)
    throw new SetupError(data.error === 'invalid_grant' ? 'Google authorisation expired or was revoked. Connect Google again.' : 'Google could not authorise this connection. Check the OAuth client and return URL.', response.status === 400 ? 401 : 502);
  return data;
}
function validGrant(data) {
  return typeof data.refresh_token === 'string' && SCOPES.every(s => String(data.scope || '').split(' ').includes(s));
}
async function listAll(get, url, key, maxPages = 10) {
  const rows = []; let pageToken = '';
  for (let i = 0; i < maxPages; i++) {
    const u = new URL(url);
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const result = await get(u.href);
    rows.push(...(result[key] || []));
    if (!result.nextPageToken) return rows;
    pageToken = result.nextPageToken;
  }
  throw new SetupError('Google returned too many results for this bounded check. Nothing was selected automatically.');
}
async function discover(get) {
  const accounts = await listAll(get, 'https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20', 'accounts', 5);
  if (accounts.length > 30) throw new SetupError('More than 30 Google accounts were returned. Use the Google account that manages HOD directly.');
  const out = [];
  for (const account of accounts) {
    if (!/^accounts\/\d+$/.test(account.name)) continue;
    const fields = 'name,title,storefrontAddress,latlng,metadata';
    const rows = await listAll(get, `https://mybusinessbusinessinformation.googleapis.com/v1/${account.name}/locations?readMask=${fields}&pageSize=100`, 'locations', 5);
    out.push(...rows.map(row => locationView(account.name, row)));
  }
  return [...new Map(out.map(r => [r.name, r])).values()];
}
async function getLocation(get, name) {
  if (!isLocation(name)) throw new SetupError('Choose a Google business location from the list.');
  const [a, id, l, loc] = name.split('/');
  const data = await get(`https://mybusinessbusinessinformation.googleapis.com/v1/${l}/${loc}?readMask=name,title,storefrontAddress,latlng,metadata`);
  return locationView(`${a}/${id}`, data);
}
module.exports = { reader, tokenRequest, validGrant, discover, getLocation };
