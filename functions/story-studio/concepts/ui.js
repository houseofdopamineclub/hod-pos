'use strict';
// Shared drawing helpers and grounded event facts for concept Stories.
const K = require('./kit');
const { C, F, W, H, prog, out3, back, text } = K;

const rr = (x, y, w, h, r, fill, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`;
function pill(x, y, s, o = {}) {
  const size = o.size || 38, w = Math.round(String(s).length * size * (o.k || .62) + size * 1.4), h = Math.round(size * 1.9);
  const X = o.anchor === 'middle' ? x - w / 2 : x;
  return `<g opacity="${o.opacity ?? 1}">${rr(X, y, w, h, h / 2, o.bg || C.gold, o.stroke ? `stroke="${o.stroke}" stroke-width="3"` : '')}${text(s, X + w / 2, y + h * .66, { size, font: o.font || F.sans, weight: 700, fill: o.fg || C.ink, anchor: 'middle', spacing: o.spacing ?? 1 })}</g>`;
}
const pop = (t, a, d = .5) => back(prog(t, a, a + d));
const fadeIn = (t, a, d = .5) => out3(prog(t, a, a + d));
const scaleAt = (cx, cy, s) => `translate(${cx} ${cy}) scale(${Math.max(0.001, s)}) translate(${-cx} ${-cy})`;
const shade = (y0, y1, op = .85, col = '#000') => { const id = 'sh' + y0 + '_' + y1; return `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity="0"/><stop offset="1" stop-color="${col}" stop-opacity="${op}"/></linearGradient></defs><rect x="0" y="${y0}" width="${W}" height="${y1 - y0}" fill="url(#${id})"/>`; };
const topShade = (y1, op = .7) => `<defs><linearGradient id="ts" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="${op}"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient></defs><rect width="${W}" height="${y1}" fill="url(#ts)"/>`;
const star = (cx, cy, r, fill, rot = 0) => { let p = ''; for (let i = 0; i < 10; i++) { const a = Math.PI / 5 * i + rot, R = i % 2 ? r * .42 : r; p += `${(cx + R * Math.sin(a)).toFixed(1)},${(cy - R * Math.cos(a)).toFixed(1)} `; } return `<polygon points="${p}" fill="${fill}"/>`; };
const sparkle = (cx, cy, r, t, ph, fill = C.honey) => { const s = .4 + .6 * Math.abs(Math.sin(t * 2.2 + ph)); return `<g transform="${scaleAt(cx, cy, s)}"><path d="M${cx} ${cy - r} Q${cx} ${cy} ${cx + r} ${cy} Q${cx} ${cy} ${cx} ${cy + r} Q${cx} ${cy} ${cx - r} ${cy} Q${cx} ${cy} ${cx} ${cy - r}Z" fill="${fill}"/></g>`; };
const barcode = (x, y, w, h, seed, fill = C.ink) => { const r = K.rnd(seed); let s = '', cx = x; while (cx < x + w) { const bw = 2 + Math.floor(r() * 6); if (r() > .35) s += `<rect x="${cx}" y="${y}" width="${bw}" height="${h}" fill="${fill}"/>`; cx += bw + 2; } return s; };
const footer = (t, a, s = 'Guest list & tables · hodclub.in', o = {}) => pill(W / 2, (o.y || 1720) + (1 - fadeIn(t, a)) * 40, s, { anchor: 'middle', size: 36, opacity: fadeIn(t, a), ...o });
const tick = (x, y, p, col = C.ox, s = 1) => p > 0 ? `<path d="M${x} ${y} l${14 * s} ${16 * s} l${30 * s} ${-34 * s}" fill="none" stroke="${col}" stroke-width="${8 * s}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="80" stroke-dashoffset="${(80 * (1 - p)).toFixed(1)}"/>` : '';
const bg = (fill) => `<rect width="${W}" height="${H}" fill="${fill}"/>`;
const grad = (id, a, b, vertical = true) => `<defs><linearGradient id="${id}" x1="0" y1="0" x2="${vertical ? 0 : 1}" y2="${vertical ? 1 : 0}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#${id})"/>`;
/** Wrap text into lines of at most n characters (word boundary). */
function wrap(s, n) {
  const out = []; let line = '';
  for (const w of String(s).split(/\s+/).filter(Boolean)) {
    if ((line + ' ' + w).trim().length > n && line) { out.push(line); line = w; } else line = (line + ' ' + w).trim();
  }
  if (line) out.push(line);
  return out;
}

const WD = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const titleCase = s => String(s || '').toLowerCase().replace(/(^|[\s(/-])(\S)/g, (m, a, b) => a + b.toUpperCase()).replace(/\bDj\b/g, 'DJ').replace(/\bHod\b/g, 'HOD');
function dateParts(date) {
  const d = new Date(date + 'T00:00:00Z'), w = d.getUTCDay();
  return { wd: WD[w], day: DAY[w], n: d.getUTCDate(), mon: MON[d.getUTCMonth()], label: `${WD[w]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`, weekend: [0, 5, 6].includes(w) };
}
/** Grounded facts only: artist/theme parsed from the published title "ARTIST — THEME — Live at HOD". */
function eventInfo(e, batchDate) {
  const clean = String(e?.title || '').replace(/\s*[—–-]\s*Live at HOD\s*$/i, '').trim();
  const parts = clean.split(/\s+[—–]\s+/);
  const p = dateParts(e?.date || batchDate);
  const artist = titleCase(parts[0] || clean), theme = parts.length > 1 ? titleCase(parts.slice(1).join(' — ')) : '';
  const tonight = e?.date === batchDate;
  return { ...p, date: e?.date || batchDate, artist, theme, headline: theme || artist, tonight, when: tonight ? 'TONIGHT' : p.label,
    time: typeof e?.time === 'string' && /\d/.test(e.time) ? e.time.trim().slice(0, 20) : '', url: e?.id ? 'hodclub.in' : 'hodclub.in' };
}
module.exports = { rr, pill, pop, fadeIn, scaleAt, shade, topShade, star, sparkle, barcode, footer, tick, bg, grad, wrap, dateParts, eventInfo, titleCase, WD, DAY, MON };
