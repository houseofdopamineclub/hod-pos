'use strict';

/**
 * Headless Chromium through the Indian residential proxy. SortMyScene and
 * BookMyShow sit behind Cloudflare, which blocks data-centre IPs and plain
 * HTTP clients, so their APIs are called from inside a real page.
 *
 * On Firebase the browser comes from @sparticuz/chromium; in the sandbox set
 * CHROMIUM_PATH.
 */

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

/** "http://user:pass@host:port" → playwright proxy, with a fresh sticky session tag. */
function parseProxy(url, sessionTag) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { throw new Error('proxy_missing'); }
  if (!u.hostname || !u.port) throw new Error('proxy_missing');
  let password = decodeURIComponent(u.password || '');
  if (sessionTag) {
    password = /_session-[A-Za-z0-9]+/.test(password)
      ? password.replace(/_session-[A-Za-z0-9]+/, '_session-' + sessionTag)
      : password;
  }
  return { server: `${u.protocol}//${u.hostname}:${u.port}`, username: decodeURIComponent(u.username || ''), password };
}

async function launch({ proxyUrl, sessionTag }) {
  const { chromium } = require('playwright-core');
  let executablePath = process.env.CHROMIUM_PATH;
  let args = ['--no-sandbox', '--disable-blink-features=AutomationControlled'];
  if (!executablePath) {
    // Makes @sparticuz/chromium unpack its own system libraries (libnss3 etc.)
    // so the browser never depends on what the Firebase base image ships.
    // Sandbox-verified: playwright-core 1.47 + @sparticuz/chromium 131.
    if (!process.env.AWS_LAMBDA_JS_RUNTIME) process.env.AWS_LAMBDA_JS_RUNTIME = 'nodejs22.x';
    const sparticuz = require('@sparticuz/chromium');
    executablePath = await sparticuz.executablePath();
    // --single-process crashes as soon as a second page opens/closes under
    // Playwright (sandbox-verified); --enable-automation flags us as a bot.
    args = [...sparticuz.args.filter(a => a !== '--single-process' && a !== '--enable-automation'),
      '--disable-blink-features=AutomationControlled'];
  }
  const browser = await chromium.launch({ executablePath, args, headless: true, proxy: parseProxy(proxyUrl, sessionTag) });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 }, locale: 'en-IN', timezoneId: 'Asia/Kolkata', userAgent: UA,
  });
  await context.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });
  return { browser, context };
}

/**
 * Re-encodes an image as JPEG inside the browser (no native image library on
 * Firebase). `fit` "cover" crops to exactly w×h; "inside" only shrinks.
 */
async function toJpeg(context, bytes, { w, h, fit = 'inside', quality = 0.88 }) {
  const page = await context.newPage();
  try {
    const b64 = await page.evaluate(async ({ src, w, h, fit, quality }) => {
      const img = new Image();
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('image_decode_failed')); img.src = src; });
      let cw, ch, sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (fit === 'cover') {
        cw = w; ch = h;
        const scale = Math.max(w / img.width, h / img.height);
        sw = w / scale; sh = h / scale; sx = (img.width - sw) / 2; sy = (img.height - sh) / 2;
      } else {
        const scale = Math.min(1, w / img.width, h / img.height);
        cw = Math.round(img.width * scale); ch = Math.round(img.height * scale);
      }
      const c = document.createElement('canvas'); c.width = cw; c.height = ch;
      const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, cw, ch);
      g.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
      return c.toDataURL('image/jpeg', quality).split(',')[1];
    }, { src: 'data:image/*;base64,' + Buffer.from(bytes).toString('base64'), w, h, fit, quality });
    return Buffer.from(b64, 'base64');
  } finally { await page.close().catch(() => {}); }
}

/** Shrinks until the JPEG is under maxBytes (BookMyShow allows 1 MB). */
async function jpegUnder(context, bytes, opts, maxBytes) {
  for (const quality of [0.9, 0.82, 0.74, 0.65, 0.55]) {
    const out = await toJpeg(context, bytes, { ...opts, quality });
    if (out.length <= maxBytes) return out;
  }
  throw new Error('image_too_large');
}

/** Random-enough sticky session id so each run gets its own Indian IP. */
function sessionTag(prefix) {
  return (prefix + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36)).replace(/[^a-z0-9]/gi, '').slice(0, 16);
}

module.exports = { launch, parseProxy, sessionTag, toJpeg, jpegUnder, UA };
