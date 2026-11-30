'use strict';
// Bundle the licensed font so Cloud Functions and local previews render alike.
process.env.FONTCONFIG_PATH = require('node:path').join(__dirname, 'assets');
const sharp = require('sharp');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { StudioError } = require('./core');
const source = require('./sources');

const W = 1080;
const FORMATS = { story: { w: 1080, h: 1920 }, feed: { w: 1080, h: 1350 } };
const GOLD = '#f6b21b';
const FONT = "DejaVu Sans, sans-serif";
const esc = s => String(s ?? '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
const dims = story => FORMATS[story?.format === 'feed' ? 'feed' : 'story'];

// ---------- text fitting ----------
// DejaVu Sans Bold average advance ≈ 0.64em uppercase, 0.58em mixed. Conservative to never clip.
const advance = (t, upper) => [...String(t)].reduce((n, c) => n + (c === ' ' ? 0.32 : /[.,'’“”:;!|·]/.test(c) ? 0.36 : /[MW@]/.test(c) ? 0.92 : upper || /[A-Z0-9]/.test(c) ? 0.72 : 0.6), 0);
function wrap(text, size, maxWidth, upper) {
  const out = []; let cur = '';
  for (const word of String(text || '').trim().split(/\s+/).filter(Boolean)) {
    const next = cur ? cur + ' ' + word : word;
    if (cur && advance(next, upper) * size > maxWidth) { out.push(cur); cur = word; } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}
/** Largest size where text fits maxLines within maxWidth. Throws only if even minSize fails. */
function fit(text, { maxWidth, maxLines, maxSize, minSize = 26, upper = false }) {
  for (let size = maxSize; size >= minSize; size -= 2) {
    const l = wrap(text, size, maxWidth, upper);
    if (l.length <= maxLines && l.every(x => advance(x, upper) * size <= maxWidth)) return { size, lines: l };
  }
  throw new StudioError('Text is too long for the Story. Shorten the headline or explanation.');
}
// Back-compat helper (width = characters).
function lines(text, width = 26, max = 5) {
  const out = wrap(text, 1, width * 0.72, false);
  if (out.length > max) throw new StudioError('Text is too long for the Story. Shorten the headline or explanation.');
  return out;
}
function textSvg(f, x, y, { fill, weight = 700, anchor = 'start', lead = 1.08, spacing = 0, opacity = 1 }) {
  return f.lines.map((l, i) => `<text x="${x}" y="${Math.round(y + f.size * (0.82 + i * lead))}" text-anchor="${anchor}" fill="${fill}" fill-opacity="${opacity}" font-family="${FONT}" font-size="${f.size}" font-weight="${weight}" letter-spacing="${spacing}">${esc(l)}</text>`).join('');
}
const blockH = (f, lead = 1.08) => Math.round(f.size * (0.82 + (f.lines.length - 1) * lead) + f.size * 0.25);

// ---------- palette ----------
const hex = (r, g, b) => '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hsl(h, s, l) {
  h = ((h % 360) + 360) % 360; const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return hex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}
const seeded = s => [...String(s || 'hod')].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
/** Event-aware palette from the poster's dominant colour; falls back to a title-seeded hue. */
async function palette(poster, seed) {
  let h = seeded(seed) % 360, s = 0.55;
  if (poster) {
    try {
      const { dominant } = await sharp(poster).resize(64, 64, { fit: 'inside' }).stats();
      const [ph, ps] = rgb2hsl(dominant.r, dominant.g, dominant.b);
      if (ps > 0.12) { h = ph; s = Math.min(.75, Math.max(.4, ps)); }
    } catch { /* keep seeded */ }
  }
  return {
    hue: h,
    deep: hsl(h, s * .7, .08), ink: hsl(h, s * .6, .13), mid: hsl(h, s, .32),
    glow: hsl(h + 18, Math.min(.9, s + .2), .58), paper: hsl(h + 30, .38, .9),
    accent: Math.abs(((h - 42 + 540) % 360) - 180) > 150 ? hsl(h + 180, .7, .62) : GOLD,
    cream: '#f7f0e1'
  };
}

// ---------- shared pieces ----------
const grain = (w, h, o = .09) => `<filter id="gr"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 ${o} 0"/></filter><rect width="${w}" height="${h}" filter="url(#gr)"/>`;
const svgWrap = (w, h, body) => Buffer.from(`<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`);
function niceDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d))) return String(d || '');
  const t = new Date(d + 'T00:00:00Z');
  return t.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).toUpperCase().replace(',', '');
}
async function logoPng(logo, size) { return sharp(logo).resize(size, size, { fit: 'contain', background: '#00000000' }).png().toBuffer(); }
async function posterFit(poster, maxW, maxH, radius = 18) {
  const img = sharp(poster).rotate().resize(Math.max(1, Math.floor(maxW)), Math.max(1, Math.floor(maxH)), { fit: 'inside', withoutEnlargement: false });
  const buf = await img.png().toBuffer(); const m = await sharp(buf).metadata();
  const mask = svgWrap(m.width, m.height, `<rect width="${m.width}" height="${m.height}" rx="${radius}" fill="#fff"/>`);
  return { buf: await sharp(buf).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer(), w: m.width, h: m.height };
}
async function blurredBg(poster, w, h, tint, amount = .55) {
  const bg = await sharp(poster).rotate().resize(w, h, { fit: 'cover' }).blur(48).modulate({ saturation: 1.25 }).png().toBuffer();
  return sharp(bg).composite([{ input: svgWrap(w, h, `<rect width="${w}" height="${h}" fill="${tint}" fill-opacity="${amount}"/>`) }]).png().toBuffer();
}
const shadow = (x, y, w, h, r = 24) => `<filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="28"/></filter><rect x="${x + 6}" y="${y + 30}" width="${w}" height="${h}" rx="${r}" fill="#000" fill-opacity=".55" filter="url(#sh)"/>`;
function footer(story, p, w, y, ink, chip, chipInk) {
  const info = `${story.eventDate ? niceDate(story.eventDate) + '  ·  ' : ''}HOD KORAMANGALA  ·  21+`;
  return `<line x1="72" y1="${y}" x2="${w - 72}" y2="${y}" stroke="${ink}" stroke-opacity=".35"/>
  <text x="72" y="${y + 46}" fill="${ink}" font-family="${FONT}" font-size="24" letter-spacing="3">${esc(info)}</text>
  <rect x="72" y="${y + 74}" width="${w - 144}" height="84" rx="42" fill="${chip}"/>
  <text x="116" y="${y + 128}" fill="${chipInk}" font-family="${FONT}" font-size="30" font-weight="700" letter-spacing="4">BOOK TICKETS</text>
  <text x="${w - 116}" y="${y + 128}" text-anchor="end" fill="${chipInk}" font-family="${FONT}" font-size="28">hodclub.in  →</text>`;
}
const FOOT_H = 170;

// ---------- compositions ----------
/** A · MARQUEE: poster as a lit object floating over its own blurred glow. */
async function marquee(story, logo, poster, p) {
  const { w, h } = dims(story); const feed = h < 1500;
  const head = fit(story.title, { maxWidth: w - 144, maxLines: feed ? 2 : 3, maxSize: feed ? 64 : 84, minSize: 34, upper: true });
  const topY = feed ? 150 : 250, hh = blockH(head);
  const areaTop = topY + hh + 36, areaBot = h - FOOT_H - 70;
  const pf = await posterFit(poster, w - 160, areaBot - areaTop);
  const px = Math.round((w - pf.w) / 2), py = Math.round(areaTop + (areaBot - areaTop - pf.h) / 2);
  const bg = await blurredBg(poster, w, h, p.deep, .58);
  const svg = svgWrap(w, h, `<defs><linearGradient id="v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.deep}" stop-opacity=".85"/><stop offset=".35" stop-color="${p.deep}" stop-opacity="0"/><stop offset=".8" stop-color="${p.deep}" stop-opacity="0"/><stop offset="1" stop-color="${p.deep}" stop-opacity=".95"/></linearGradient></defs>
  <rect width="${w}" height="${h}" fill="url(#v)"/>${grain(w, h)}
  <text x="${w - 72}" y="${feed ? 92 : 168}" text-anchor="end" fill="${p.accent}" font-family="${FONT}" font-size="22" font-weight="700" letter-spacing="6">${esc(story.kicker || (story.eventDate ? niceDate(story.eventDate) : 'HOUSE OF DOPAMINE'))}</text>
  ${textSvg(head, 72, topY, { fill: p.cream })}
  ${shadow(px, py, pf.w, pf.h)}
  <rect x="${px - 10}" y="${py - 10}" width="${pf.w + 20}" height="${pf.h + 20}" rx="26" fill="none" stroke="${p.accent}" stroke-opacity=".7" stroke-width="2"/>
  ${footer(story, p, w, h - FOOT_H - 30, p.cream, p.accent, p.deep)}`);
  return sharp(bg).composite([{ input: svg }, { input: pf.buf, left: px, top: py }, { input: await logoPng(logo, feed ? 96 : 130), left: 56, top: feed ? 28 : 90 }]).png().toBuffer();
}
/** B · SPLIT: a solid colour slab with a giant conversational headline, poster tilted into it. */
async function split(story, logo, poster, p) {
  const { w, h } = dims(story); const feed = h < 1500;
  const slabH = Math.round(h * (feed ? .36 : .40));
  const head = fit(story.title, { maxWidth: w - 144, maxLines: 3, maxSize: feed ? 72 : 96, minSize: 36, upper: true });
  const pf = await posterFit(poster, w - 240, h - slabH - FOOT_H - 120 + (feed ? 0 : 40));
  const px = Math.round((w - pf.w) / 2) + 20, py = slabH - 40;
  const tilted = await sharp(pf.buf).rotate(-2.2, { background: '#00000000' }).png().toBuffer(); const tm = await sharp(tilted).metadata();
  const svg = svgWrap(w, h, `<rect width="${w}" height="${h}" fill="${p.ink}"/>
  <rect width="${w}" height="${slabH}" fill="${p.accent}"/>
  <path d="M0 ${slabH} Q ${w / 2} ${slabH + 70} ${w} ${slabH} L ${w} ${slabH - 1} L 0 ${slabH - 1}Z" fill="${p.accent}"/>
  ${Array.from({ length: 9 }, (_, i) => `<circle cx="${w / 2}" cy="${h * .72}" r="${180 + i * 90}" fill="none" stroke="${p.glow}" stroke-opacity="${.16 - i * .015}" stroke-width="2"/>`).join('')}
  ${grain(w, h, .07)}
  <text x="72" y="${feed ? 70 : 140}" fill="${p.deep}" font-family="${FONT}" font-size="22" font-weight="700" letter-spacing="6">${esc(story.kicker || 'HOUSE OF DOPAMINE · BENGALURU')}</text>
  ${textSvg(head, 72, Math.max(feed ? 100 : 180, slabH - blockH(head) - 70), { fill: p.deep })}
  ${shadow(px, py, pf.w, pf.h)}
  <circle cx="${w - (feed ? 96 : 110)}" cy="${(feed ? 14 : 70) + (feed ? 46 : 60)}" r="${feed ? 52 : 70}" fill="${p.deep}"/>
  ${footer(story, p, w, h - FOOT_H - 30, p.cream, p.cream, p.deep)}`);
  return sharp(svg).composite([{ input: tilted, left: Math.round(px - (tm.width - pf.w) / 2), top: Math.round(py - (tm.height - pf.h) / 2) },
    { input: await logoPng(logo, feed ? 92 : 120), left: w - (feed ? 96 : 110) - (feed ? 46 : 60), top: feed ? 14 : 70 }]).png().toBuffer();
}
/** C · TICKET: poster on a paper ticket with perforated stub carrying the date. */
async function ticket(story, logo, poster, p) {
  const { w, h } = dims(story); const feed = h < 1500;
  const head = fit(story.title, { maxWidth: w - 144, maxLines: feed ? 2 : 3, maxSize: feed ? 60 : 78, minSize: 32, upper: true });
  const topY = feed ? 140 : 300, hh = blockH(head);
  const tx = 60, ty = topY + hh + 40, tw = w - 120, stub = 150, th = h - ty - FOOT_H - 70;
  const pf = await posterFit(poster, tw - 60, th - stub - 60, 12);
  const px = Math.round(tx + (tw - pf.w) / 2), py = Math.round(ty + 30 + (th - stub - 60 - pf.h) / 2);
  const holes = Array.from({ length: Math.floor((tw - 60) / 36) }, (_, i) => `<circle cx="${tx + 48 + i * 36}" cy="${ty + th - stub}" r="6" fill="${p.ink}"/>`).join('');
  const sy = ty + th - stub;
  const svg = svgWrap(w, h, `<rect width="${w}" height="${h}" fill="${p.ink}"/>
  <defs><radialGradient id="r" cx=".5" cy=".55" r=".7"><stop offset="0" stop-color="${p.mid}"/><stop offset="1" stop-color="${p.ink}"/></radialGradient></defs>
  <rect width="${w}" height="${h}" fill="url(#r)"/>${grain(w, h, .1)}
  ${textSvg(head, 72, topY, { fill: p.cream })}
  ${shadow(tx, ty, tw, th, 28)}
  <rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="28" fill="${p.paper}"/>
  <circle cx="${tx}" cy="${sy}" r="24" fill="${p.ink}"/><circle cx="${tx + tw}" cy="${sy}" r="24" fill="${p.ink}"/>${holes}
  <text x="${tx + 44}" y="${sy + 62}" fill="${p.deep}" font-family="${FONT}" font-size="22" letter-spacing="5">MAKE PLANS · 21+</text>
  <text x="${tx + 44}" y="${sy + 112}" fill="${p.deep}" font-family="${FONT}" font-size="40" font-weight="700">${esc(niceDate(story.eventDate) || 'THIS WEEK')}</text>
  <text x="${tx + tw - 44}" y="${sy + 112}" text-anchor="end" fill="${p.mid}" font-family="${FONT}" font-size="26" font-weight="700" letter-spacing="3">№ ${String(seeded(story.id || story.title) % 9000 + 1000)}</text>
  ${footer(story, p, w, h - FOOT_H - 30, p.cream, p.accent, p.deep)}`);
  return sharp(svg).composite([{ input: pf.buf, left: px, top: py }, { input: await logoPng(logo, feed ? 96 : 150), left: w - (feed ? 96 : 150) - 50, top: feed ? 24 : 110 }]).png().toBuffer();
}
const POSTER_LAYOUTS = [marquee, split, ticket];

// ---------- education: "liner notes" with diagrams ----------
function diagram(title, x, y, w, h, c1, c2) {
  const t = String(title).toUpperCase();
  const bars = (n, f, col, ox = 0, oy = 0, bw = w) => Array.from({ length: n }, (_, i) => { const v = f(i / (n - 1)); const bh = Math.max(4, v * h); return `<rect x="${x + ox + i * bw / n}" y="${y + oy + (h - bh) / 2}" width="${bw / n * .58}" height="${bh}" rx="${bw / n * .29}" fill="${col}"/>`; }).join('');
  const label = (lx, ly, s, col, a = 'start') => `<text x="${lx}" y="${ly}" text-anchor="${a}" fill="${col}" font-family="${FONT}" font-size="24" font-weight="700" letter-spacing="4">${s}</text>`;
  if (t.includes('DROP')) return bars(48, v => v < .62 ? .08 + v * .7 * (0.6 + .4 * Math.sin(v * 60) ** 2) : .95 - (v - .62) * .3 * Math.abs(Math.sin(v * 40)), c1)
    + `<line x1="${x + w * .62}" y1="${y - 20}" x2="${x + w * .62}" y2="${y + h + 20}" stroke="${c2}" stroke-width="3" stroke-dasharray="8 8"/>` + label(x, y + h + 56, 'BUILD-UP', c1) + label(x + w * .64, y + h + 56, 'THE DROP', c2);
  if (t.includes('BEATMATCH')) { const row = (oy, off, col) => Array.from({ length: 16 }, (_, i) => `<rect x="${x + off + i * w / 16}" y="${y + oy}" width="${w / 16 * .5}" height="${h * .34}" rx="6" fill="${col}"/>`).join(''); return row(0, 0, c1) + row(h * .55, 0, c2) + label(x, y - 18, 'DECK A', c1) + label(x, y + h + 40, 'DECK B · SAME TEMPO, LOCKED', c2); }
  if (t.includes('MASHUP') || t.includes('REMIX')) return `<circle cx="${x + w * .36}" cy="${y + h / 2}" r="${h * .48}" fill="${c1}" fill-opacity=".75"/><circle cx="${x + w * .64}" cy="${y + h / 2}" r="${h * .48}" fill="${c2}" fill-opacity=".75"/>` + label(x + w * .22, y + h / 2 + 8, 'SONG A', '#1a1016', 'middle') + label(x + w * .78, y + h / 2 + 8, 'SONG B', '#1a1016', 'middle') + label(x + w / 2, y + h + 50, 'REMIX = ONE RECORDING REWORKED · MASHUP = BOTH', c1, 'middle');
  if (t.includes('BOLLYWOOD')) return bars(40, v => .3 + .25 * Math.sin(v * 9) ** 2, c1, 0, 0, w * .46) + bars(40, v => .2 + .75 * Math.abs(Math.sin(v * 22)), c2, w * .54, 0, w * .46) + label(x, y + h + 50, 'FILM ORIGINAL', c1) + label(x + w, y + h + 50, 'CLUB REWORK', c2, 'end');
  if (t.includes('HEARING')) return Array.from({ length: 6 }, (_, i) => `<path d="M ${x + w / 2 - 60 - i * 70} ${y + h / 2 - 40 - i * 22} Q ${x + w / 2 - 100 - i * 70} ${y + h / 2} ${x + w / 2 - 60 - i * 70} ${y + h / 2 + 40 + i * 22}" fill="none" stroke="${i < 3 ? c1 : c2}" stroke-width="6" stroke-linecap="round" stroke-opacity="${1 - i * .13}"/>`).join('') + `<circle cx="${x + w / 2 + 40}" cy="${y + h / 2}" r="${h * .36}" fill="none" stroke="${c1}" stroke-width="6"/>` + label(x + w / 2 + 40, y + h / 2 + 10, 'BREAK', c1, 'middle') + label(x + w, y + h + 50, 'STEP OUT · RESET · RETURN', c2, 'end');
  return Array.from({ length: 7 }, (_, i) => `<circle cx="${x + 60 + i * (w - 120) / 6}" cy="${y + h / 2}" r="${36 + (i % 2) * 10}" fill="none" stroke="${i % 3 ? c1 : c2}" stroke-width="5"/>`).join('') + label(x + w / 2, y + h + 50, 'ROOM TO MOVE · ASK FIRST · RESPECT A NO', c1, 'middle');
}
async function education(story, logo, p) {
  const { w, h } = dims(story); const feed = h < 1500; const light = story.style === 'editorial';
  const bg = light ? p.paper : p.deep, ink = light ? p.deep : p.cream, acc = light ? p.mid : p.accent;
  const head = fit(story.title, { maxWidth: w - 144, maxLines: 3, maxSize: feed ? 70 : 88, minSize: 36, upper: true });
  const body = fit(story.body, { maxWidth: w - 200, maxLines: feed ? 4 : 6, maxSize: feed ? 36 : 42, minSize: 26 });
  let y = feed ? 150 : 300; const parts = [];
  parts.push(`<text x="72" y="${y - 40}" fill="${acc}" font-family="${FONT}" font-size="22" font-weight="700" letter-spacing="6">HOD LINER NOTES · ${String((seeded(story.title) % 40) + 1).padStart(2, '0')}</text>`);
  parts.push(textSvg(head, 72, y, { fill: ink })); y += blockH(head) + (feed ? 40 : 80);
  const dh = feed ? 170 : 380; parts.push(diagram(story.title, 100, y, w - 200, dh, acc, light ? p.glow : p.glow)); y += dh + (feed ? 90 : 140);
  parts.push(`<rect x="72" y="${y - 10}" width="8" height="${blockH(body, 1.3) + 20}" fill="${acc}"/>`, textSvg(body, 112, y, { fill: ink, weight: 400, lead: 1.3 }));
  y += blockH(body, 1.3) + 40;
  if (y > h - FOOT_H - 40) throw new StudioError('Text is too long for the Story. Shorten the headline or explanation.');
  const big = `<text x="${w + 40}" y="${h - 260}" text-anchor="end" fill="${acc}" fill-opacity=".07" font-family="${FONT}" font-size="${feed ? 420 : 560}" font-weight="700">?</text>`;
  const svg = svgWrap(w, h, `<rect width="${w}" height="${h}" fill="${bg}"/>${big}${grain(w, h, light ? .06 : .1)}${parts.join('')}${footer(story, p, w, h - FOOT_H - 30, ink, ink, bg)}`);
  return sharp(svg).composite([{ input: await logoPng(logo, feed ? 90 : 120), left: w - (feed ? 90 : 120) - 50, top: feed ? 20 : 80 }]).png().toBuffer();
}

// Real HOD photo as a full-bleed background with brief copy over a dark gradient.
async function educationPhoto(story, logo, photo, p) {
  const { w, h } = dims(story); const feed = h < 1500;
  const head = fit(story.title, { maxWidth: w - 144, maxLines: 3, maxSize: feed ? 72 : 92, minSize: 36, upper: true });
  const body = fit(story.body, { maxWidth: w - 180, maxLines: feed ? 3 : 4, maxSize: feed ? 34 : 40, minSize: 26 });
  const bh = blockH(body, 1.3), hh = blockH(head);
  const yBody = h - FOOT_H - 90 - bh, yHead = yBody - 50 - hh;
  if (yHead < (feed ? 140 : 300)) throw new StudioError('Text is too long for the Story. Shorten the headline or explanation.');
  const bg = await sharp(photo).rotate().resize(w, h, { fit: 'cover', position: 'attention' }).modulate({ saturation: .85, brightness: .78 }).png().toBuffer();
  const svg = svgWrap(w, h, `<defs><linearGradient id="e" x1="0" y1="0" x2="0" y2="1"><stop offset=".25" stop-color="${p.deep}" stop-opacity="0"/><stop offset=".62" stop-color="${p.deep}" stop-opacity=".82"/><stop offset="1" stop-color="${p.deep}" stop-opacity=".97"/></linearGradient></defs>
  <rect width="${w}" height="${h}" fill="url(#e)"/>${grain(w, h, .08)}
  <text x="72" y="${yHead - 46}" fill="${p.accent}" font-family="${FONT}" font-size="22" font-weight="700" letter-spacing="6">HOD LINER NOTES</text>
  ${textSvg(head, 72, yHead, { fill: p.cream })}<rect x="72" y="${yBody - 10}" width="8" height="${bh + 20}" fill="${p.accent}"/>
  ${textSvg(body, 112, yBody, { fill: p.cream, weight: 400, lead: 1.3 })}${footer(story, p, w, h - FOOT_H - 30, p.cream, p.cream, p.deep)}`);
  return sharp(bg).composite([{ input: svg }, { input: await logoPng(logo, feed ? 90 : 120), left: w - (feed ? 90 : 120) - 50, top: feed ? 20 : 80 }]).png().toBuffer();
}

// ---------- chat creative (no poster) ----------
async function chat(story, logo, p) {
  const { w, h } = dims(story); const feed = h < 1500;
  const head = fit(story.title, { maxWidth: w - 144, maxLines: 2, maxSize: feed ? 64 : 80, minSize: 34, upper: true });
  let y = feed ? 140 : 280; const parts = [textSvg(head, 72, y, { fill: p.cream })]; y += blockH(head) + 60;
  const msgs = [['Riya', 'are we actually going out this week', 0], ['Arjun', 'only if someone books', 1], ['You', 'sending the HOD link now', 1], ['Riya', 'ok see you on the floor', 0]];
  for (const [who, text, me] of msgs.slice(0, feed ? 3 : 4)) {
    const f = fit(text, { maxWidth: 600, maxLines: 2, maxSize: 36, minSize: 28 }); const bh = blockH(f, 1.25) + 50, bw = Math.min(700, Math.max(...f.lines.map(l => advance(l) * f.size)) + 70);
    const x = me ? w - 72 - bw : 72;
    parts.push(`<text x="${me ? w - 90 : 90}" y="${y}" text-anchor="${me ? 'end' : 'start'}" fill="${p.accent}" font-family="${FONT}" font-size="20" letter-spacing="3">${esc(who.toUpperCase())}</text>`,
      `<rect x="${x}" y="${y + 14}" width="${bw}" height="${bh}" rx="34" fill="${me ? p.accent : p.mid}"/>`, textSvg(f, x + 35, y + 40, { fill: me ? p.deep : p.cream, weight: 400, lead: 1.25 }));
    y += bh + 70;
  }
  if (story.body) { const b = fit(story.body, { maxWidth: w - 144, maxLines: 3, maxSize: 32, minSize: 24 }); parts.push(textSvg(b, 72, Math.min(y, h - FOOT_H - 60 - blockH(b, 1.3)), { fill: p.cream, weight: 400, lead: 1.3, opacity: .8 })); }
  const svg = svgWrap(w, h, `<rect width="${w}" height="${h}" fill="${p.ink}"/>${grain(w, h)}${parts.join('')}${footer(story, p, w, h - FOOT_H - 30, p.cream, p.accent, p.deep)}`);
  return sharp(svg).composite([{ input: await logoPng(logo, feed ? 90 : 120), left: w - (feed ? 90 : 120) - 50, top: feed ? 20 : 80 }]).png().toBuffer();
}

// ---------- weekly 7-day collage ----------
function weekDays(story) {
  const evs = (story.weekEvents || []).filter(e => /^\d{4}-\d{2}-\d{2}$/.test(e.date)).sort((a, b) => a.date.localeCompare(b.date));
  const start = story.weekStart || evs[0]?.date || story.eventDate;
  if (!start) throw new StudioError('Weekly Story needs a start date.');
  return Array.from({ length: 7 }, (_, i) => { const d = new Date(Date.parse(start + 'T00:00:00Z') + i * 864e5).toISOString().slice(0, 10); return { date: d, events: evs.filter(e => e.date === d) }; });
}
async function weekly(story, logo, posterFor) {
  const { w, h } = dims(story); const feed = h < 1500;
  const days = weekDays(story);
  const firstPoster = await (async () => { for (const d of days) for (const e of d.events) { const b = await posterFor(e); if (b) return b; } return null; })();
  const p = await palette(firstPoster, story.title);
  const head = fit(story.title || 'THIS WEEK AT HOD', { maxWidth: w - 300, maxLines: 2, maxSize: feed ? 56 : 72, minSize: 30, upper: true });
  const top = (feed ? 60 : 150) + blockH(head) + 30, bottom = h - (feed ? 110 : 190), rowH = Math.floor((bottom - top) / 7);
  const parts = [], layers = [];
  for (const [i, d] of days.entries()) {
    const y = top + i * rowH, lab = niceDate(d.date).split(' ');
    parts.push(`<rect x="48" y="${y + 6}" width="${w - 96}" height="${rowH - 12}" rx="22" fill="${i % 2 ? p.ink : p.mid}" fill-opacity="${i % 2 ? .9 : .55}"/>`,
      `<text x="80" y="${y + rowH / 2 - 4}" fill="${p.accent}" font-family="${FONT}" font-size="${Math.min(34, rowH * .25)}" font-weight="700" letter-spacing="3">${esc(lab[0])}</text>`,
      `<text x="80" y="${y + rowH / 2 + Math.min(34, rowH * .25)}" fill="${p.cream}" font-family="${FONT}" font-size="${Math.min(24, rowH * .18)}" letter-spacing="2">${esc(lab.slice(1).join(' '))}</text>`);
    const tx = 230, avail = w - 96 - (tx - 48) - 24;
    if (!d.events.length) { parts.push(`<text x="${tx}" y="${y + rowH / 2 + 10}" fill="${p.cream}" fill-opacity=".5" font-family="${FONT}" font-size="26" letter-spacing="2">No announcement yet</text>`); continue; }
    const thumbH = rowH - 32, slot = avail / d.events.length;
    for (const [j, e] of d.events.entries()) {
      const x0 = tx + j * slot; const bytes = await posterFor(e); let thumbW = 0;
      if (bytes) { try { const pf = await posterFit(bytes, Math.min(thumbH * .9, slot * .4), thumbH, 10); layers.push({ input: pf.buf, left: Math.round(x0), top: Math.round(y + (rowH - pf.h) / 2) }); thumbW = pf.w + 18; } catch { /* unreadable poster: title only */ } }
      const tw = slot - thumbW - 16;
      let f; try { f = fit(e.title, { maxWidth: tw, maxLines: 2, maxSize: d.events.length > 1 ? 26 : 32, minSize: 16 }); } catch { f = { size: 16, lines: wrap(e.title, 16, tw).slice(0, 2) }; }
      parts.push(textSvg(f, x0 + thumbW, y + rowH / 2 - blockH(f) / 2, { fill: p.cream }));
    }
  }
  const svg = svgWrap(w, h, `<rect width="${w}" height="${h}" fill="${p.deep}"/>${grain(w, h)}
  <text x="72" y="${feed ? 44 : 120}" fill="${p.accent}" font-family="${FONT}" font-size="22" font-weight="700" letter-spacing="6">SEVEN NIGHTS · HOD KORAMANGALA</text>
  ${textSvg(head, 72, feed ? 60 : 150, { fill: p.cream })}${parts.join('')}
  <text x="72" y="${h - (feed ? 50 : 110)}" fill="${p.cream}" font-family="${FONT}" font-size="26" letter-spacing="3">21+ · BOOK AT</text>
  <text x="${w - 72}" y="${h - (feed ? 50 : 110)}" text-anchor="end" fill="${p.accent}" font-family="${FONT}" font-size="34" font-weight="700">hodclub.in</text>`);
  return sharp(svg).composite([...layers, { input: await logoPng(logo, feed ? 100 : 170), left: w - (feed ? 100 : 170) - 40, top: feed ? 10 : 40 }]).png().toBuffer();
}

/** Dispatch: chooses the composition. Pure; poster bytes supplied. */
async function compose(story, logo, poster, opts = {}) {
  const variant = Number.isInteger(story.creativeVariant) ? story.creativeVariant : seeded(story.id || story.title);
  if (story.kind === 'weekly') return weekly(story, logo, opts.posterFor || (async () => null));
  const p = await palette(poster, story.eventTitle || story.title);
  if (story.kind === 'education') return poster ? educationPhoto(story, logo, poster, p) : education(story, logo, p);
  if (!poster) return chat(story, logo, p);
  return POSTER_LAYOUTS[((variant % 3) + 3) % 3](story, logo, poster, p);
}
// Back-compat: artwork(story, logo, poster, overlay)
async function artwork(story, logo, poster, overlay = false) { return overlay ? videoOverlay(story, logo) : compose(story, logo, poster); }

/** Transparent overlay for video: top logo band + bottom gradient headline. */
async function videoOverlay(story, logo) {
  const { w, h } = dims(story); const p = await palette(null, story.eventTitle || story.title);
  const head = fit(story.title, { maxWidth: w - 144, maxLines: 3, maxSize: 66, minSize: 30, upper: true });
  const hh = blockH(head), y = h - FOOT_H - 70 - hh;
  const svg = svgWrap(w, h, `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.deep}" stop-opacity="0"/><stop offset="1" stop-color="${p.deep}" stop-opacity=".92"/></linearGradient>
  <linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.deep}" stop-opacity=".6"/><stop offset="1" stop-color="${p.deep}" stop-opacity="0"/></linearGradient></defs>
  <rect width="${w}" height="320" fill="url(#t)"/><rect y="${y - 200}" width="${w}" height="${h - y + 200}" fill="url(#g)"/>
  ${textSvg(head, 72, y, { fill: p.cream })}${footer(story, p, w, h - FOOT_H - 30, p.cream, p.accent, p.deep)}`);
  return sharp({ create: { width: w, height: h, channels: 4, background: '#00000000' } }).composite([{ input: svg }, { input: await logoPng(logo, 130), left: 56, top: h > 1500 ? 110 : 30 }]).png().toBuffer();
}

/** ffmpeg filter: full framing (fit inside) over a blurred fill — never crops the artist. */
function videoArgs(input, overlay, output, story) {
  const { w, h } = dims(story); const audio = story.preserveAudio === true || story.audio === 'original';
  return ['-y', '-i', input, '-i', overlay, '-filter_complex',
    `[0:v]split=2[a][b];[a]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=30:2,eq=brightness=-0.12:saturation=1.2[bg];` +
    `[b]scale=${w}:${h}:force_original_aspect_ratio=decrease,setsar=1[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2[base];[base][1:v]overlay=0:0,format=yuv420p[v]`,
    '-map', '[v]', ...(audio ? ['-map', '0:a?', '-c:a', 'aac', '-b:a', '160k'] : ['-an']),
    '-t', '12', '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-movflags', '+faststart', output];
}
/** One ffmpeg pass: 2-3 sources -> equal segments, full-bleed, concatenated, overlay, muted. */
function montageArgs(items, overlay, output, story, seg = 4) {
  const { w, h } = dims(story);
  if (!Array.isArray(items) || items.length < 2 || items.length > 3) throw new StudioError('Montage needs 2-3 sources.');
  const ins = items.flatMap(it => it.video ? ['-t', String(seg), '-i', it.path] : ['-loop', '1', '-framerate', '30', '-t', String(seg), '-i', it.path]);
  const chains = items.map((it, i) => `[${i}:v]trim=0:${seg},setpts=PTS-STARTPTS,scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=30,setsar=1,format=yuv420p[v${i}]`);
  const filter = chains.join(';') + ';' + items.map((_, i) => `[v${i}]`).join('') + `concat=n=${items.length}:v=1:a=0[cat];[cat][${items.length}:v]overlay=0:0,format=yuv420p[v]`;
  return ['-y', ...ins, '-i', overlay, '-filter_complex', filter, '-map', '[v]', '-an', '-t', String(seg * items.length),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-movflags', '+faststart', output];
}
/**
 * Owner multi-file upload: each clip/photo gets its own 3 s beat, then a split-screen
 * collage of the first 2–3 sources closes the Story. Overlay carries the HOD text.
 */
function collageArgs(items, overlay, output, seg = 3) {
  if (!Array.isArray(items) || items.length < 2 || items.length > 6) throw new StudioError('A collage needs 2-6 files.');
  const k = Math.min(3, items.length), th = Math.round(1920 / k / 2) * 2;
  const ins = items.flatMap(it => it.video ? ['-t', String(seg + .5), '-i', it.path] : ['-loop', '1', '-framerate', '30', '-t', String(seg + .5), '-i', it.path]);
  const parts = items.map((it, i) => {
    const norm = `[${i}:v]fps=30,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,format=yuv420p`;
    const zoom = it.video ? '' : `,zoompan=z='1+0.05*on/${seg * 30}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30`;
    return i < k ? `${norm}${zoom},split=2[s${i}][t${i}];[s${i}]trim=0:${seg},setpts=PTS-STARTPTS[v${i}];[t${i}]trim=0:${seg},setpts=PTS-STARTPTS,crop=1080:${th}[g${i}]`
      : `${norm}${zoom},trim=0:${seg},setpts=PTS-STARTPTS[v${i}]`;
  });
  const grid = `${Array.from({ length: k }, (_, i) => `[g${i}]`).join('')}vstack=inputs=${k}[grid]`;
  const filter = parts.join(';') + ';' + grid + ';' + items.map((_, i) => `[v${i}]`).join('') + `[grid]concat=n=${items.length + 1}:v=1:a=0[cat];[cat][${items.length}:v]overlay=0:0,format=yuv420p[v]`;
  return ['-y', ...ins, '-i', overlay, '-filter_complex', filter, '-map', '[v]', '-an', '-t', String(seg * (items.length + 1)),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-movflags', '+faststart', output];
}
async function command(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = ''; child.stderr.on('data', b => { stderr = (stderr + b).slice(-1000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), 180000);
    child.on('error', () => { clearTimeout(timer); reject(new StudioError('Video renderer could not start.')); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new StudioError('Video rendering failed. Check the source clip format.')); });
  });
}

// ---------- source loading ----------
async function driveBytes(db, src, video) {
  const api = await source.drive(db), fileId = src.id;
  const headers = src.resourceKey ? { 'X-Goog-Drive-Resource-Keys': fileId + '/' + src.resourceKey } : {};
  const info = await api.files.get({ fileId, fields: 'size,mimeType', supportsAllDrives: true }, { timeout: 15000, headers });
  if (video ? (!/^video\/(mp4|quicktime)$/.test(info.data.mimeType) || !Number(info.data.size) || Number(info.data.size) > 180 * 1024 * 1024)
    : (!/^image\/(?:jpeg|png|webp)$/.test(info.data.mimeType) || !Number(info.data.size) || Number(info.data.size) > 12 * 1024 * 1024))
    throw new StudioError(video ? 'Select an MP4/MOV clip below 180 MB.' : 'Drive Story artwork must be an image below 12 MB.');
  const data = await api.files.get({ fileId, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer', timeout: video ? 60000 : 30000, headers });
  return Buffer.from(data.data);
}
async function uploadBytes(bucket, src, video) {
  // Path validation (ownership/prefix) is enforced by the service before render.
  if (!bucket || typeof src.storagePath !== 'string' || !/^story-studio-uploads\/[a-f0-9-]{36}\/promo$/.test(src.storagePath)) throw new StudioError('Uploaded file is unavailable.');
  const [buf] = await bucket.file(src.storagePath).download();
  if (buf.length > (video ? 180 : 12) * 1024 * 1024) throw new StudioError('Uploaded file is too large.');
  return buf;
}
/** Streams an owner upload straight to disk (no whole-file Buffer; /tmp already costs RAM). */
async function uploadToFile(bucket, src, video, dest) {
  if (!bucket || typeof src.storagePath !== 'string' || !/^story-studio-uploads\/[a-f0-9-]{36}\/promo$/.test(src.storagePath)) throw new StudioError('Uploaded file is unavailable.');
  const file = bucket.file(src.storagePath);
  const [meta] = await file.getMetadata();
  if (Number(meta.size) > (video ? 180 : 12) * 1024 * 1024) throw new StudioError('Uploaded file is too large.');
  await file.download({ destination: dest });
  return dest;
}
// ---------- motion Stories (footage clip, People photo, conversation, weekly) ----------
const M = require('./motion');
const MS = require('./motion-stories');
const CLIP = { min: 4, max: 6, footage: 5, conversation: 8.2, upload: 10 };
/** Inspect real frames, then pick a lit, moving window; conversation avoids the footage window. */
async function clipBase(file, kind) {
  const info = await M.probe(file);
  if (!info.duration) throw new StudioError('Video rendering failed. Check the source clip format.');
  const track = await M.lumaTrack(file);
  const first = M.bestWindow(track, info.duration, Math.min(CLIP.footage, info.duration));
  if (kind === 'uploaded') {
    // Owner upload: a coherent 6-12 s excerpt of the real clip (whole clip if shorter).
    if (info.duration < CLIP.min) throw new StudioError('Uploaded clip is shorter than four seconds.');
    const win = M.bestWindow(track, info.duration, Math.min(CLIP.upload, info.duration));
    return { base: { type: 'video', path: file, start: win.start }, len: win.len, audio: info.audio, window: win, probe: info };
  }
  if (kind === 'footage' && first.len < CLIP.min) throw new StudioError('Archive clip is shorter than four seconds.');
  const win = kind === 'footage' ? first
    : M.bestWindow(track, info.duration, Math.min(CLIP.conversation, info.duration), info.duration >= first.len + CLIP.conversation ? [[first.start, first.start + first.len]] : []);
  return { base: { type: 'video', path: file, start: win.start }, len: win.len, audio: info.audio, window: win, probe: info };
}
/** Pure-ish: media already on disk/in memory. Returns bytes + honest render facts. */
async function motionStory(story, { logo, dir, videoPath, photo, posterFor, seed = '' }) {
  const { w, h } = dims(story);
  const next = story.eventDate ? { date: story.eventDate, title: story.eventTitle || story.title } : null;
  const ctx = { w, h, logo, next, seed, posterFor: posterFor || (async () => null) };
  let spec, facts = {};
  if (story.kind === 'weekly') {
    spec = await MS.weekly(story, ctx);
    if (story.format === 'feed' || story.type !== 'video') {
      const jpg = await sharp(await M.still(spec, spec.base.buf, spec.finalAt)).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer();
      return { buffer: jpg, mime: 'image/jpeg', extension: 'jpg', thumbnail: await sharp(jpg).resize(540).jpeg({ quality: 82 }).toBuffer(), facts: { kind: 'weekly-still' } };
    }
  } else if (story.kind === 'photo') {
    if (!photo) throw new StudioError('People photo is unavailable.');
    spec = await MS.photo(story, { ...ctx, photo, len: 6 });
    if (story.type !== 'video') {
      const jpg = await sharp(await M.still(spec, spec.base.buf, spec.finalAt)).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer();
      return { buffer: jpg, mime: 'image/jpeg', extension: 'jpg', thumbnail: await sharp(jpg).resize(540).jpeg({ quality: 82 }).toBuffer(), facts: { kind: 'photo-still' } };
    }
  } else if (story.kind === 'footage' && story.motion === 'uploaded') {
    if (!videoPath) throw new StudioError('Uploaded clip is unavailable.');
    const c = await clipBase(videoPath, 'uploaded');
    // Sound only when the owner explicitly asked to keep it; never auto-unmuted.
    spec = await MS.footage(story, { ...ctx, ...c, audio: story.preserveAudio === true && c.audio });
    facts = { window: c.window, sourceAudio: c.audio, sourceDuration: c.probe.duration, source: 'owner-upload' };
  } else if (story.kind === 'footage') {
    const c = await clipBase(videoPath, 'footage');
    spec = await MS.footage(story, { ...ctx, ...c });
    facts = { window: c.window, sourceAudio: c.audio, sourceDuration: c.probe.duration };
  } else if (story.kind === 'conversation') {
    if (videoPath) {
      const c = await clipBase(videoPath, 'conversation');
      spec = await MS.conversation(story, { ...ctx, ...c });
      facts = { window: c.window, sourceAudio: c.audio, sourceDuration: c.probe.duration };
    } else {
      if (!photo) throw new StudioError('Conversation background is unavailable.');
      spec = await MS.conversation(story, { ...ctx, base: { type: 'image', buf: await MS.photoBase(photo, w, h), drift: true }, audio: false });
    }
  } else throw new StudioError('Unsupported motion Story.');
  const out = await M.renderSpec(spec, dir, story.id || story.kind);
  let thumbnail = null;
  try { thumbnail = await sharp(await M.frameAt(out.output, M.thumbTime(spec))).resize(540).jpeg({ quality: 82 }).toBuffer(); } catch { /* optional */ }
  return { buffer: out.buffer, mime: 'video/mp4', extension: 'mp4', spec, thumbnail, facts: { ...facts, duration: spec.duration, audio: !!(spec.audio && spec.base.type === 'video') } };
}
const isMotion = story => ['photo', 'conversation'].includes(story.kind) || (story.kind === 'weekly' && story.weekEvents?.length > 0)
  || (story.kind === 'footage' && story.motion === 'archive' && story.source?.kind === 'drive')
  || (story.kind === 'footage' && story.motion === 'uploaded' && story.source?.kind === 'upload');

const CONCEPTS = require('./concepts/run');
/** Published menu photos live in the HOD Storage bucket (Firebase download URLs). */
async function menuBytes(bucket, url) {
  const u = new URL(url);
  const m = /^\/v0\/b\/(hod-tickets(?:\.firebasestorage\.app|\.appspot\.com))\/o\/([^/]+)$/.exec(u.pathname);
  if (u.protocol !== 'https:' || u.hostname !== 'firebasestorage.googleapis.com' || !m) throw new StudioError('Menu photo is not in the HOD Storage bucket.');
  if (bucket && bucket.name === m[1]) {
    const [buf] = await bucket.file(decodeURIComponent(m[2])).download();
    if (buf.length > 12 * 1024 * 1024) throw new StudioError('Menu photo is too large.');
    return buf;
  }
  return source.posterBytes(url);
}
function conceptDeps(db, dir, bucket, story) {
  const posters = new Map();
  const eventPoster = url => { if (!posters.has(url)) posters.set(url, source.posterBytes(url)); return posters.get(url); };
  return { dir, date: story.batchDate || story.eventDate,
    poster: src => src?.kind === 'drive-image' ? driveBytes(db, src, false) : eventPoster(src?.url),
    image: src => src.kind === 'menu' ? menuBytes(bucket, src.url) : driveBytes(db, src, false),
    video: async (src, file) => fs.writeFile(file, await driveBytes(db, src, true)),
    // Must return one label per frame (the window picker cuts only the DJ moments).
    performerCheck: frames => require('./performer-check').frameLabels(frames),
    girlsCheck: photos => require('./performer-check').girlsLabels(photos),
    eventPoster };
}
async function render(story, db, dir, bucket) {
  if (CONCEPTS.isConcept(story)) return CONCEPTS.renderConcept(story, conceptDeps(db, dir, bucket, story));
  const logo = await fs.readFile(path.join(__dirname, 'assets/logo.png'));
  const src = story.source || {};
  if (story.kind === 'promo' && src.kind === 'promo') return promoStory(story, dir, bucket, db);
  if (src.kind === 'upload-collage') {
    const items = [];
    for (const [i, it] of (src.items || []).slice(0, 6).entries()) {
      const p = path.join(dir, `u${i}.${it.video ? 'mp4' : 'png'}`);
      const raw = await uploadBytes(bucket, it, !!it.video);
      await fs.writeFile(p, it.video ? raw : await sharp(raw).rotate().resize(1080, 1920, { fit: 'cover' }).png().toBuffer());
      items.push({ path: p, video: !!it.video });
    }
    const frame = path.join(dir, 'overlay.png'), output = path.join(dir, 'collage.mp4');
    await fs.writeFile(frame, await videoOverlay(story, logo));
    await command(process.env.STORY_FFMPEG_PATH || require('ffmpeg-static'), collageArgs(items, frame, output));
    let thumbnail = null;
    try { thumbnail = await sharp(await M.frameAt(output, 1.5)).resize(540).jpeg({ quality: 82 }).toBuffer(); } catch { /* optional */ }
    return { buffer: await fs.readFile(output), mime: 'video/mp4', extension: 'mp4', thumbnail };
  }
  if (isMotion(story)) {
    const cache = new Map();
    const posterFor = async e => { if (!e.image) return null; if (!cache.has(e.image)) cache.set(e.image, source.posterBytes(e.image).catch(() => null)); return cache.get(e.image); };
    let videoPath, photo;
    if (src.kind === 'drive') { videoPath = path.join(dir, (story.id || 'clip') + '-src.mp4'); await fs.writeFile(videoPath, await driveBytes(db, src, true)); }
    else if (src.kind === 'drive-image') photo = await driveBytes(db, src, false);
    else if (src.kind === 'upload') { videoPath = path.join(dir, (story.id || 'upload') + '-src.mp4'); await fs.writeFile(videoPath, await uploadBytes(bucket, src, true)); }
    // Batch-varying seed: creativeVariant is randomised per batch; dates vary by day.
    const r = await motionStory(story, { logo, dir, videoPath, photo, posterFor, seed: [story.creativeVariant ?? '', story.eventDate || '', story.weekStart || ''].join('|') });
    return { buffer: r.buffer, mime: r.mime, extension: r.extension, thumbnail: r.thumbnail || null };
  }
  if (story.type !== 'video') {
    let poster = null;
    if (src.kind === 'poster') poster = await source.posterBytes(src.url);
    else if (src.kind === 'drive-image') poster = await driveBytes(db, src, false);
    else if (src.kind === 'upload') poster = await uploadBytes(bucket, src, false);
    const cache = new Map();
    const posterFor = async e => { if (!e.image) return null; if (!cache.has(e.image)) cache.set(e.image, source.posterBytes(e.image).catch(() => null)); return cache.get(e.image); };
    const png = await compose(story, logo, poster, { posterFor });
    const jpg = await sharp(png).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer();
    return { buffer: jpg, mime: 'image/jpeg', extension: 'jpg', thumbnail: await sharp(jpg).resize(540).jpeg({ quality: 82 }).toBuffer() };
  }
  if (src.kind === 'montage') {
    const items = [];
    for (const [i, it] of (src.items || []).slice(0, 3).entries()) {
      const p = path.join(dir, `m${i}.${it.video ? 'mp4' : 'png'}`);
      const raw = await driveBytes(db, it, it.video);
      await fs.writeFile(p, it.video ? raw : await sharp(raw).rotate().png().toBuffer());
      items.push({ path: p, video: it.video });
    }
    const frame = path.join(dir, 'overlay.png'), output = path.join(dir, 'montage.mp4');
    await fs.writeFile(frame, await videoOverlay(story, logo));
    await command(process.env.STORY_FFMPEG_PATH || require('ffmpeg-static'), montageArgs(items, frame, output, story));
    return { buffer: await fs.readFile(output), mime: 'video/mp4', extension: 'mp4' };
  }
  const bytes = src.kind === 'upload' ? await uploadBytes(bucket, src, true) : await driveBytes(db, src, true);
  const input = path.join(dir, 'input.mp4'), frame = path.join(dir, 'overlay.png'), output = path.join(dir, 'output.mp4');
  await fs.writeFile(input, bytes);
  await fs.writeFile(frame, await videoOverlay(story, logo));
  await command(process.env.STORY_FFMPEG_PATH || require('ffmpeg-static'), videoArgs(input, frame, output, story));
  return { buffer: await fs.readFile(output), mime: 'video/mp4', extension: 'mp4' };
}
/** Promo video: owner footage + artist picture + library track (see promo.js). */
/** First-frame picture for an AI shot, as 720x1280 JPEG base64. */
async function aiImage(db, bucket, ref, host) {
  let raw;
  if (ref.startsWith('upload:')) raw = await uploadBytes(bucket, { storagePath: ref.slice(7) }, false);
  else if (ref.startsWith('drive:')) { const [, id, resourceKey] = ref.split(':'); raw = await driveBytes(db, { id, resourceKey }, false); }
  else if (ref.startsWith('host:')) raw = await require('./ai-video').hostReference(db, bucket, host);
  else throw new StudioError('Unknown AI picture.');
  const data = await sharp(raw, { limitInputPixels: 2e8 }).rotate().resize(720, 1280, { fit: 'cover', position: 'attention' }).jpeg({ quality: 88 }).toBuffer();
  return { data: data.toString('base64'), mime: 'image/jpeg' };
}
async function promoStory(story, dir, bucket, db) {
  const src = story.source, pr = story.promo || {};
  const work = path.join(dir, 'promo-' + (story.id || 's'));
  await fs.mkdir(work, { recursive: true });
  const notes = [];
  // AI shots first: if Veo is still working this throws AiPending before any heavy download.
  const aiShots = Array.isArray(src.ai) ? src.ai : [];
  let aiOut = [];
  if (aiShots.length) {
    const images = {};
    for (const a of aiShots) {
      if (!a.imageRef || images[a.imageRef]) continue;
      try { images[a.imageRef] = await aiImage(db, bucket, a.imageRef, src.aiHost); } catch (e) { notes.push('AI picture unavailable: ' + (e.message || 'error') + '.'); }
    }
    aiOut = await require('./ai-video').ensure(db, bucket, aiShots, { images, host: src.aiHost });
    aiOut.forEach((o, k) => { if (o?.skipped) notes.push('AI shot ' + (k + 1) + ' skipped: ' + o.skipped); });
  }
  const media = [];
  for (const [i, it] of (src.items || []).slice(0, 15).entries()) {
    const p = path.join(work, `in${i}.${it.video ? 'mp4' : 'img'}`);
    await uploadToFile(bucket, it, !!it.video, p);
    media.push({ path: p, video: !!it.video });
  }
  const ownerIdx = media.map((_, i) => i);
  let driveIdx = [];
  if (Array.isArray(src.drive) && src.drive.length) {
    const PC = require('./performer-check');
    const small = b => sharp(b).resize(384, 384, { fit: 'inside' }).jpeg({ quality: 70 }).toBuffer();
    const got = await require('./promo-drive').load(src.drive, src.driveWant || {}, work, {
      download: async (c, dest) => { await fs.writeFile(dest, await driveBytes(db, c, c.video)); return dest; },
      probe: f => M.probe(f), remove: f => fs.rm(f, { force: true }),
      frame: async (f, t) => small(f.endsWith('.img') ? await fs.readFile(f) : await M.frameAt(f, t)),
      performer: frames => PC.frameLabels(frames), girls: photos => PC.girlsLabels(photos),
      tag: thumbs => require('./promo-tags').tag(thumbs),
      // 1080p proxy of up to 14 s from the middle of the clip; the original (often 4K, 100 MB+) is deleted.
      shrink: async (f, duration) => {
        const out = f.replace(/\.mp4$/, '') + '-p.mp4', len = Math.min(14, duration), start = Math.max(0, (duration - len) / 2);
        try {
          await M.run(['-y', '-hide_banner', '-loglevel', 'error', '-threads', '2', '-ss', start.toFixed(2), '-t', len.toFixed(2), '-i', f, '-an',
            '-vf', 'scale=1080:1920:force_original_aspect_ratio=increase:flags=bicubic,crop=1080:1920,setsar=1,fps=30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', out], { timeout: 120000 });
          await fs.rm(f, { force: true }); return out;
        } catch { await fs.rm(out, { force: true }); return f; }
      } });
    notes.push(...got.notes);
    driveIdx = got.media.map(m => { media.push({ path: m.path, video: m.video }); return media.length - 1; });
  }
  const aiIdx = [];
  for (const [k, o] of aiOut.entries()) {
    if (!o?.storagePath) continue;
    const p = path.join(work, `ai${k}.mp4`);
    await bucket.file(o.storagePath).download({ destination: p });
    media.push({ path: p, video: true, ai: true, voice: aiShots[k].kind === 'host' });
    aiIdx.push({ i: media.length - 1, at: aiShots[k].at || 'open', kind: aiShots[k].kind, line: aiShots[k].line || '' });
  }
  if (!media.length) throw new StudioError('No footage was available for this promo. ' + notes.join(' '));
  let order = null, hold = null;
  if (driveIdx.length || aiIdx.length) {
    const ownerOrder = Array.isArray(pr.order) && pr.order.length ? [...pr.order.filter(i => ownerIdx.includes(i)), ...ownerIdx.filter(i => !pr.order.includes(i))] : ownerIdx;
    order = require('./promo-drive').sequence({ owner: ownerOrder, drive: driveIdx, ai: aiIdx });
    hold = {};
    const base = pr.look === 'cinematic' ? 3.5 : 2.4;
    for (const a of aiIdx) hold[a.i] = a.kind === 'host' ? Math.min(8, Math.max(3, a.line.split(/\s+/).length / 2.6 + 1.2)) : src.fullAi ? Math.max(base, 24 / aiIdx.length) : base;
  }
  let artist = null;
  if (src.artist?.storagePath) {
    const p = path.join(work, 'artist.img'); await uploadToFile(bucket, src.artist, false, p); artist = { path: p, poster: false };
  } else if (src.artist?.posterUrl) {
    try { const p = path.join(work, 'poster.img'); await fs.writeFile(p, await source.posterBytes(src.artist.posterUrl)); artist = { path: p, poster: true }; }
    catch { artist = null; /* the promo still renders without the artist card */ }
  }
  let musicPath = null;
  if (src.track && pr.music) {
    if (!/^story-studio-music\/[a-f0-9-]{36}\/track$/.test(src.track.storagePath || '')) throw new StudioError('Promo track is invalid.');
    const [exists] = await bucket.file(src.track.storagePath).exists();
    if (!exists) throw new StudioError('The chosen track was deleted from the music library. Pick another track and make the promo again.');
    musicPath = path.join(work, 'track'); await bucket.file(src.track.storagePath).download({ destination: musicPath });
  }
  // Edit text / change requests rewrite title and body; the video follows them.
  const copy = { ...(pr.copy || {}) };
  if (story.title && story.title.toUpperCase() !== copy.title) copy.title = story.title.toUpperCase().slice(0, 60);
  if (copy.captions?.length) {
    // Fast/Cinematic: the Story text is one caption per line; an edited text replaces them.
    if (story.body && story.body !== copy.captions.join('\n')) copy.captions = story.body.split('\n').map(x => x.trim()).filter(Boolean).slice(0, 12);
  } else if (story.body && story.body !== (copy.lines || []).join(' ')) copy.lines = story.body.split(/(?<=[.!?])\s+/).map(x => x.trim().toUpperCase()).filter(Boolean).slice(0, 3);
  const r = await require('./promo').renderPromo({ ...story, promo: { ...pr, copy } }, { dir: work, media, artist, musicPath, logoPath: path.join(__dirname, 'assets/logo.png'), dropOriginals: true, order, hold });
  return { buffer: r.video, mime: 'video/mp4', extension: 'mp4', thumbnail: r.thumbnail, alt: r.silent,
    patch: { promoFacts: { ...r.facts, ...(aiIdx.length ? { aiShots: aiIdx.length } : {}), ...(driveIdx.length ? { driveShots: driveIdx.length } : {}) }, ...(notes.length ? { note: notes.join(' ').slice(0, 600) } : {}) } };
}
async function renderBatch(batch, db, bucket, heartbeat) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hod-story-'));
  try {
    const stories = [];
    for (const s of batch.stories) {
      await heartbeat();
      if (s.assetPath) { stories.push(s); continue; }
      let result;
      try { result = await render({ ...s, batchDate: batch.date }, db, dir, bucket); }
      catch (e) {
        if (e?.aiPending) throw e; // whole batch waits for Veo; nothing is lost
        // One failed Story never sinks the batch: fall back to its previous asset.
        const msg = e instanceof StudioError ? e.message : 'This Story could not be rebuilt.';
        const prev = s.previous?.assetPath || s.original?.assetPath || '';
        if (prev) stories.push({ ...s, ...s.previous, assetPath: prev, revising: false, status: 'draft', renderError: msg + ' Previous version kept.' });
        else stories.push({ ...s, revising: false, status: 'rejected', renderError: msg });
        continue;
      }
      const assetPath = `story-studio/${batch.id}/${batch.generation}/${s.id}.${result.extension}`;
      await bucket.file(assetPath).save(result.buffer, { resumable: false, metadata: { contentType: result.mime, cacheControl: 'private,max-age=0' } });
      let thumbnailPath;
      if (result.thumbnail) {
        thumbnailPath = `story-studio/${batch.id}/${batch.generation}/${s.id}-thumb.jpg`;
        try { await bucket.file(thumbnailPath).save(result.thumbnail, { resumable: false, metadata: { contentType: 'image/jpeg', cacheControl: 'private,max-age=0' } }); }
        catch { thumbnailPath = undefined; }
      }
      // Promos also keep a copy without music for download.
      let silentPath = '';
      if (result.alt) {
        silentPath = `story-studio/${batch.id}/${batch.generation}/${s.id}-nomusic.${result.extension}`;
        await bucket.file(silentPath).save(result.alt, { resumable: false, metadata: { contentType: result.mime, cacheControl: 'private,max-age=0' } });
      }
      stories.push({ ...s, ...(result.patch || {}), assetPath, ...(thumbnailPath ? { thumbnailPath } : {}), ...(s.kind === 'promo' ? { silentPath } : {}) });
    }
    return stories;
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
module.exports = { promoStory, collageArgs, menuBytes, conceptDeps, motionStory, clipBase, isMotion, CLIP, montageArgs, educationPhoto, renderBatch, render, artwork, compose, videoOverlay, videoArgs, command, palette, fit, lines, weekDays, FORMATS };
