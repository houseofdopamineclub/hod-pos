'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const meta = require('./meta');

const TOKEN = 'EAAtesttokenvalue1234567890SECRET';

function fakeFetch(routes, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    const path = url.replace('https://graph.facebook.com/v23.0/', '').split('?')[0];
    const hit = routes[path];
    if (!hit) return { ok: false, status: 400, json: async () => ({ error: { code: 100, message: 'Unsupported get request.' } }) };
    return { ok: true, status: 200, json: async () => hit };
  };
}

const GOOD = {
  me: { id: '1', name: 'HODADS' },
  act_1177445106690305: {
    name: 'HOD', account_status: 1, currency: 'INR', timezone_name: 'Asia/Kolkata',
    spend_cap: '5000000', amount_spent: '1250050',
  },
  '484124601441831': { name: 'House of Dopamine - HOD' },
  'act_1177445106690305/instagram_accounts': { data: [{ id: '17841469589373100', username: 'hod_club' }] },
  '1533489350622092': { name: 'HOD CLUB webiste pixel', last_fired_time: '2026-10-22T18:00:00+0000' },
};

test('healthy connection is summarised in rupees with GET-only header auth', async () => {
  const calls = [];
  const out = await meta.checkConnection({ token: TOKEN, fetchImpl: fakeFetch(GOOD, calls) });
  assert.equal(out.connected, true);
  assert.equal(out.adAccount.spendLimit, 50000);
  assert.equal(out.adAccount.spentTowardsLimit, 12500.5);
  assert.equal(out.adAccount.remainingUnderLimit, 37499.5);
  assert.equal(out.instagram.username, 'hod_club');
  assert.equal(calls.length, 5);
  for (const c of calls) {
    assert.equal(c.init.method, 'GET');
    assert.ok(!c.url.includes(TOKEN));
    assert.equal(c.init.headers.Authorization, 'Bearer ' + TOKEN);
  }
  assert.ok(!JSON.stringify(out).includes(TOKEN));
});

test('no spending limit, a refused asset and a missing token are reported plainly', async () => {
  const routes = { ...GOOD, act_1177445106690305: { ...GOOD.act_1177445106690305, spend_cap: '0' } };
  delete routes['1533489350622092'];
  const out = await meta.checkConnection({ token: TOKEN, fetchImpl: fakeFetch(routes, []) });
  assert.equal(out.adAccount.spendLimit, null);
  assert.equal(out.pixel.ok, false);
  assert.equal(out.connected, false);
  assert.ok(!JSON.stringify(out).includes(TOKEN));
  assert.deepEqual(await meta.checkConnection({ token: '' }), { connected: false, reason: 'token_missing' });
});

test('disabled ad account is never reported as connected', async () => {
  const routes = { ...GOOD, act_1177445106690305: { ...GOOD.act_1177445106690305, account_status: 2 } };
  const out = await meta.checkConnection({ token: TOKEN, fetchImpl: fakeFetch(routes, []) });
  assert.equal(out.adAccount.status, 'disabled');
  assert.equal(out.connected, false);
});

test('Instagram falls back to the Page-linked account', async () => {
  const routes = { ...GOOD };
  delete routes['act_1177445106690305/instagram_accounts'];
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('instagram_business_account')) {
      calls.push(url);
      return { ok: true, status: 200, json: async () => ({ instagram_business_account: { id: '17841469589373100', username: 'hod_club' } }) };
    }
    return fakeFetch(routes, [])(url, init);
  };
  const out = await meta.checkConnection({ token: TOKEN, fetchImpl });
  assert.equal(out.instagram.username, 'hod_club');
  assert.equal(out.connected, true);
  assert.equal(calls.length, 1);
});
