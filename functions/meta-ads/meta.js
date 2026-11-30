'use strict';

/**
 * Read-only Meta Graph API connection check for the ads autopilot.
 *
 * Only GET requests are made. The token is sent in the Authorization header
 * (never in a URL) and is never returned, logged or included in errors.
 * Each asset is checked independently so one missing permission does not hide
 * the status of the others.
 */

const GRAPH = 'https://graph.facebook.com/v23.0';
const TIMEOUT_MS = 10 * 1000;

// Owner-confirmed asset IDs (not secret). See Business Settings.
const ASSETS = Object.freeze({
  adAccount: 'act_1177445106690305',
  page: '484124601441831',
  instagram: '17841469589373100',
  pixel: '1533489350622092',
});

// Meta account_status codes → plain words.
const ACCOUNT_STATUS = Object.freeze({
  1: 'active', 2: 'disabled', 3: 'unsettled', 7: 'pending_risk_review', 8: 'pending_settlement',
  9: 'in_grace_period', 100: 'pending_closure', 101: 'closed', 201: 'any_active', 202: 'any_closed',
});

function cleanText(value, max = 120) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : '';
}

/** Meta returns money as strings in the account's minor unit (paise for INR). */
function rupees(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) / 100 : null;
}

function safeGraphError(body, status) {
  const e = body && body.error;
  return {
    ok: false,
    status,
    code: Number.isInteger(e && e.code) ? e.code : null,
    message: cleanText(e && e.message, 240) || 'Meta did not answer.',
  };
}

async function graphGet(fetchImpl, token, path, fields) {
  const url = `${GRAPH}/${path}?fields=${encodeURIComponent(fields)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token },
      signal: controller.signal,
    });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok || !body || body.error) return safeGraphError(body, res.status);
    return { ok: true, body };
  } catch (error) {
    return { ok: false, status: 0, code: null, message: error && error.name === 'AbortError' ? 'Meta timed out.' : 'Could not reach Meta.' };
  } finally {
    clearTimeout(timer);
  }
}

/** Returns an allowlisted summary; never contains the token. */
async function checkConnection({ token, fetchImpl = fetch }) {
  if (typeof token !== 'string' || token.trim().length < 20) {
    return { connected: false, reason: 'token_missing' };
  }
  const t = token.trim();
  const [me, account, page, instagram, pixel] = await Promise.all([
    graphGet(fetchImpl, t, 'me', 'id,name'),
    graphGet(fetchImpl, t, ASSETS.adAccount,
      'name,account_status,currency,timezone_name,spend_cap,amount_spent,balance,disable_reason'),
    graphGet(fetchImpl, t, ASSETS.page, 'name'),
    graphGet(fetchImpl, t, ASSETS.adAccount + '/instagram_accounts', 'id,username'),
    graphGet(fetchImpl, t, ASSETS.pixel, 'name,last_fired_time'),
  ]);

  const item = (result, map) => (result.ok ? { ok: true, ...map(result.body) } : { ok: false, error: result.message });
  const out = {
    systemUser: item(me, b => ({ name: cleanText(b.name) })),
    adAccount: item(account, b => {
      const cap = rupees(b.spend_cap);
      const spent = rupees(b.amount_spent);
      return {
        id: ASSETS.adAccount,
        name: cleanText(b.name),
        status: ACCOUNT_STATUS[b.account_status] || 'unknown',
        currency: cleanText(b.currency, 8),
        timezone: cleanText(b.timezone_name, 60),
        // spend_cap "0" means no limit is set.
        spendLimit: cap && cap > 0 ? cap : null,
        spentTowardsLimit: spent,
        remainingUnderLimit: cap && cap > 0 && spent !== null ? Math.max(0, Math.round((cap - spent) * 100) / 100) : null,
      };
    }),
    page: item(page, b => ({ id: ASSETS.page, name: cleanText(b.name) })),
    instagram: await (async () => {
      const rows = instagram.ok && Array.isArray(instagram.body.data) ? instagram.body.data : [];
      const match = rows.find(r => String(r && r.id) === ASSETS.instagram);
      if (match) return { ok: true, id: ASSETS.instagram, username: cleanText(match.username, 60) };
      // Fallback: the Instagram account linked to the Page (used for Page-backed ads).
      const viaPage = await graphGet(fetchImpl, t, ASSETS.page, 'instagram_business_account{id,username}');
      const ig = viaPage.ok && viaPage.body.instagram_business_account;
      if (ig && String(ig.id) === ASSETS.instagram) {
        return { ok: true, id: ASSETS.instagram, username: cleanText(ig.username, 60) };
      }
      return {
        ok: false,
        error: instagram.ok ? 'Instagram @hod_club is not linked to this ad account for HODADS.' : instagram.message,
      };
    })(),
    pixel: item(pixel, b => ({
      id: ASSETS.pixel,
      name: cleanText(b.name),
      lastFired: cleanText(b.last_fired_time, 40) || null,
    })),
  };
  out.connected = ['systemUser', 'adAccount', 'page', 'instagram', 'pixel'].every(k => out[k].ok);
  if (out.adAccount.ok && out.adAccount.status !== 'active') out.connected = false;
  return out;
}

module.exports = { checkConnection, ASSETS, __test: { rupees, graphGet } };
