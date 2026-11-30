'use strict';
const crypto = require('node:crypto');
const ORIGIN = 'https://accounts.zomato.com';
const CID = '2c4e3ed9-0308-4d16-a237-3a5c99f7e944';
function client(session = {}, fetchImpl = fetch) {
  const s = session;
  s.cookies ||= [];
  function cookiesFor(url) {
    const u = new URL(url);
    const scoped = s.cookies.filter(c => c.name !== 'cid' &&
      (c.hostOnly ? c.domain === u.hostname : u.hostname === c.domain || u.hostname.endsWith('.' + c.domain))
      && u.pathname.startsWith(c.path) && (!c.expires || c.expires > Date.now())).map(c => c.name + '=' + c.value);
    // Public OAuth client ID selects the new SDK on the merchant subdomains.
    // Do not forward host-only account session cookies across subdomains.
    return [...scoped, 'cid=' + CID].join('; ');
  }
  async function request(url, options = {}) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !['accounts.zomato.com', 'api.zomato.com', 'www.zomato.com'].includes(u.hostname))
      throw new Error('Unexpected District login destination.');
    const r = await fetchImpl(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(25000),
      headers: { Cookie: cookiesFor(url), ...options.headers } });
    for (const line of r.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';'), eq = pair.indexOf('=');
      const c = { name: pair.slice(0, eq), value: pair.slice(eq + 1), domain: u.hostname, hostOnly: true, path: '/' };
      for (const a of attrs) {
        const [name, ...rest] = a.trim().split('='), value = rest.join('=');
        if (name.toLowerCase() === 'domain') { c.domain = value.replace(/^\./, ''); c.hostOnly = false; }
        if (name.toLowerCase() === 'path') c.path = value;
        if (name.toLowerCase() === 'max-age') c.expires = Date.now() + Number(value) * 1000;
        if (name.toLowerCase() === 'expires' && !c.expires) c.expires = Date.parse(value);
      }
      if (!(u.hostname === c.domain || u.hostname.endsWith('.' + c.domain))) continue;
      s.cookies = s.cookies.filter(old => !(old.name === c.name && old.domain === c.domain && old.path === c.path));
      s.cookies.push(c);
    }
    if (r.status >= 400) throw new Error(`District partner request failed (${r.status}).`);
    return r;
  }
  async function form(path, fields) {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    const csrf = s.cookies.find(c => c.name === 'csrf')?.value || '';
    const r = await request(ORIGIN + path, { method: 'POST', body,
      headers: { Origin: ORIGIN, 'x-zomato-csrft': csrf } });
    return r.json();
  }
  async function follow(url) {
    for (let i = 0; i < 10; i++) {
      const u = new URL(url, ORIGIN);
      if (u.origin !== ORIGIN) throw new Error('Unexpected login redirect.');
      if (u.pathname === '/zoauth/callback') return u;
      const r = await request(u.href);
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) url = new URL(r.headers.get('location'), u).href;
      else return u;
    }
    throw new Error('Too many login redirects.');
  }
  return {
    async checkLogin() {
      const check = await (await request('https://www.zomato.com/restaurant-onboard-diy/check-auth')).json();
      return check.loggedIn === true;
    },
    async requestOtp(email) {
      s.verifier = crypto.randomBytes(32).toString('base64url');
      s.state = crypto.randomBytes(24).toString('base64url');
      for (const [name, value] of Object.entries({ zxcv: s.verifier, cid: CID, purl: 'https://www.zomato.com', callback: '' }))
        s.cookies.push({ name, value, domain: 'accounts.zomato.com', hostOnly: true, path: '/' });
      const query = new URLSearchParams({ client_id: CID, scope: 'offline openid', response_type: 'code',
        redirect_uri: ORIGIN + '/zoauth/callback', state: s.state,
        code_challenge: crypto.createHash('sha256').update(s.verifier).digest('base64url'), code_challenge_method: 'S256' });
      const page = await follow(ORIGIN + '/oauth2/auth?' + query);
      s.challenge = page.searchParams.get('login_challenge');
      if (!s.challenge) throw new Error('Partner login challenge unavailable.');
      const result = await form('/login/email', { email, csrf_token: s.cookies.find(c => c.name === 'csrf')?.value || '',
        lc: s.challenge, type: 'initiate', theme: 'MERCHANT_LOGIN_THEME' });
      if (!result.status) throw new Error('Partner could not send the code.');
      return s;
    },
    async verifyOtp(email, otp) {
      if (!/^[A-Za-z0-9]{6}$/.test(otp || '')) throw new Error('Enter the six-character partner code.');
      const result = await form('/login/email', { email, otp, lc: s.challenge, type: 'verify',
        csrf_token: s.cookies.find(c => c.name === 'csrf')?.value || '' });
      if (!result.status || !result.redirect_to) throw new Error('Partner did not accept the code.');
      let page = await follow(result.redirect_to);
      const challenge = page.searchParams.get('consent_challenge');
      if (challenge) {
        const consent = await form('/consent', { cc: challenge });
        if (!consent.status || !consent.redirect_to) throw new Error('Partner login consent failed.');
        page = await follow(consent.redirect_to);
      }
      if (page.pathname !== '/zoauth/callback' || page.searchParams.get('state') !== s.state)
        throw new Error('Partner login verification failed.');
      const cb = await form('/callback', Object.fromEntries(['code', 'state', 'scope'].map(k => [k, page.searchParams.get(k) || ''])));
      if (!cb.status) throw new Error('Partner login callback failed.');
      let check = await (await request('https://www.zomato.com/restaurant-onboard-diy/check-auth')).json();
      if (check.loggedIn !== true) {
        await form('/token/refresh', { cid: CID, callback: '' });
        check = await (await request('https://www.zomato.com/restaurant-onboard-diy/check-auth')).json();
      }
      if (check.loggedIn !== true) throw new Error('Partner session was not established.');
      return s;
    },
    async approve(id, restaurantId) {
      if (!/^[a-f0-9]{24}$/.test(id) || !/^\d+$/.test(String(restaurantId))) throw new Error('Invalid approval target.');
      const base = 'https://api.zomato.com/dining-gw/merchant/web/experiences/ed/';
      const options = data => ({ method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://www.zomato.com' }, body: JSON.stringify(data) });
      const review = await (await request(base + 'get-experience-details', options({ res_id: String(restaurantId), id }))).json();
      if (!review.experience_details) throw new Error('Partner cannot access this venue event.');
      await request(base + 'update-experience-status', options({ res_id: String(restaurantId), event_id: id, action: 'APPROVED' }));
      // Caller must read back from Publisher; HTTP success alone is not Live.
      return s;
    },
  };
}
module.exports = { client };
