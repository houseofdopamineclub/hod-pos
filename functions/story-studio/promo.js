'use strict';
// Promo video renderer: owner footage cut on the beat, kinetic text, HOD logo
// moments and an optional music bed. Executes a plan from promo-plan.js.
const path = require('node:path');
const fs = require('node:fs/promises');
const K = require('./concepts/kit');
const sharp = require('sharp');
const M = require('./motion');
const P = require('./promo-plan');
const { snap } = require('./music-analysis');
const { StudioError } = require('./core');

const { W, H, FPS, clamp, prog, out3, esc } = K;
const GOLD = '#f6b21b', CREAM = '#fbf5e8', INK = '#0d0a0b';
const FONTS = { anton: "Anton, 'DejaVu Sans', sans-serif", serif: "'Playfair Display', 'DejaVu Serif', serif", sans: "'DejaVu Sans', sans-serif" };
const MAX_CLIP = 120;
const ffmpeg = () => process.env.STORY_FFMPEG_PATH || require('ffmpeg-static');
const n3 = v => Number(v).toFixed(3);

// ---------- text measuring (real glyph widths, measured once per string) ----------
const widths = new Map();
async function measure(str, font, size, weight = 400, spacing = 0) {
  const key = [str, font, size, weight, spacing].join('|');
  if (widths.has(key)) return widths.get(key);
  const w = Math.ceil(size * String(str).length * 1.1 + 40);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${Math.ceil(size * 1.6)}"><text x="10" y="${size * 1.2}" font-family="${font}" font-size="${size}" font-weight="${weight}" letter-spacing="${spacing}" fill="#fff">${esc(str)}</text></svg>`;
  let width = size * String(str).length * .5;
  try { const { info } = await sharp(Buffer.from(svg)).trim({ threshold: 1 }).toBuffer({ resolveWithObject: true }); width = info.width; } catch { /* blank string */ }
  widths.set(key, width);
  return width;
}
async function fitSize(str, font, maxW, maxSize, minSize = 40, weight = 400, spacing = 0) {
  const w = await measure(str, font, 100, weight, spacing * 100 / maxSize);
  return Math.max(minSize, Math.min(maxSize, Math.floor(100 * maxW / Math.max(1, w))));
}
/** Greedy wrap into lines that fit maxW at `size`. */
/** Largest size (<= maxSize) whose real rendered width, letter-spacing included, fits maxW. */
async function fitReal(str, font, maxW, maxSize, minSize, weight = 400, spacing = 0) {
  let size = await fitSize(str, font, maxW, maxSize, minSize, weight);
  while (size > minSize && await measure(str, font, size, weight, spacing) > maxW) size = Math.max(minSize, Math.floor(size * .95));
  return size;
}
async function wrap(str, font, size, maxW, weight = 400, spacing = 0) {
  const out = []; let cur = '';
  for (const word of String(str).split(/\s+/).filter(Boolean)) {
    const next = cur ? cur + ' ' + word : word;
    if (cur && await measure(next, font, size, weight, spacing) > maxW) { out.push(cur); cur = word; } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

// ---------- look styles ----------
const STYLE = {
  punch: { font: FONTS.anton, weight: 400, accent: GOLD, spacing: 2 },
  glitch: { font: FONTS.anton, weight: 400, accent: '#ff3df2', spacing: 2 },
  luxe: { font: FONTS.serif, weight: 700, accent: GOLD, spacing: 6 },
  stack: { font: FONTS.anton, weight: 400, accent: GOLD, spacing: 1 },
};
// Neon styles reuse an existing look for the artist card and the HOD end card.
const BASE_LOOK = { fast: 'punch', cinematic: 'luxe' };
const NEON_STYLE = {
  fast: { font: FONTS.anton, weight: 400, fill: '#ff5252', glow: '#ff0a0a', y: 900, size: 112, spacing: 2, upper: true },
  cinematic: { font: K.F.script, weight: 700, fill: '#ffc46b', glow: '#ff7a00', y: 1390, size: 124, spacing: 1, upper: false },
};
// Fast: the text look changes from line to line and from promo to promo (owner, 30 Nov 2026:
// the Anniversary red line was for one video only). Each variant = colour, font, position, entrance.
const FAST_VARIANTS = [
  { name: 'red-neon', font: FONTS.anton, weight: 400, fill: '#ff5252', glow: '#ff0a0a', y: 900, size: 112, spacing: 2, upper: true, enter: 'flicker' },
  { name: 'pink-pop', font: FONTS.anton, weight: 400, fill: '#ffffff', glow: '#ff2bd6', y: 1430, size: 120, spacing: 3, upper: true, enter: 'punch' },
  { name: 'gold-script', font: K.F.script, weight: 700, fill: '#ffd27a', glow: '#ff8a00', y: 1360, size: 132, spacing: 1, upper: false, enter: 'wipe' },
  { name: 'ice-outline', font: FONTS.anton, weight: 400, fill: '#9ff6ff', glow: '#00c8ff', y: 1250, size: 118, spacing: 4, upper: true, enter: 'rise', outline: true },
  // Straight, never slanted: owner, 30 Nov 2026, disliked the tilted yellow line.
  { name: 'sun-slam', font: FONTS.anton, weight: 400, fill: '#ffe14d', glow: '#ff6a00', y: 1500, size: 116, spacing: 2, upper: true, enter: 'slam' },
  { name: 'white-split', font: FONTS.anton, weight: 400, fill: '#ffffff', glow: '#7a2bff', y: 980, size: 124, spacing: 2, upper: true, enter: 'split' },
];
/** Variant per caption: seeded shuffle, never the same look twice in a row. */
function fastVariants(n, seed) {
  const order = FAST_VARIANTS.map((v, k) => ({ v, k: rndAt(seed, k + 101) })).sort((a, b) => a.k - b.k).map(x => x.v);
  return Array.from({ length: n }, (_, k) => order[k % order.length]);
}
/** Caption sizes/wraps for neon styles (precomputed so frames stay synchronous). */
async function neonLayout(look, cues, scale = 1, seed = 1) {
  const capCues = cues.filter(c => c.type === 'caption');
  const vars = look === 'fast' ? fastVariants(capCues.length, seed) : capCues.map(() => NEON_STYLE[look]);
  const out = [];
  for (const [k, c] of capCues.entries()) {
    const st = vars[k];
    const txt = st.upper ? c.text.toUpperCase() : c.text;
    // A short line (an artist name, one word) goes big.
    const short = !c.when && txt.length <= 12;
    let size = Math.round(st.size * scale * (c.when ? .8 : short ? 1.6 : 1)), lines = await wrap(txt, st.font, size, 860, st.weight, st.spacing);
    while (lines.length > 3 && size > 48) { size -= 8; lines = await wrap(txt, st.font, size, 860, st.weight, st.spacing); }
    for (const l of lines) { const w = await measure(l, st.font, size, st.weight, st.spacing); if (w > 900) size = Math.floor(size * 900 / w); }
    out.push({ ...c, lines, size, st });
  }
  return out;
}
const glowFilter = (id, glow) => `<filter id="${id}" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur in="SourceAlpha" stdDeviation="18" result="s0"/><feFlood flood-color="#000" flood-opacity=".75"/><feComposite in2="s0" operator="in" result="sh"/>`
  + `<feGaussianBlur in="SourceAlpha" stdDeviation="6" result="b"/><feFlood flood-color="${glow}"/><feComposite in2="b" operator="in" result="g"/><feMerge><feMergeNode in="sh"/><feMergeNode in="g"/><feMergeNode in="g"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
/** Fast / Cinematic overlay: logo pinned top, neon caption per shot group; artist + end cards reuse the base look. */
function neonOverlay({ look, copy, caps, baseFrame, baseCues, plan, L, beat, seed }) {
  const cuts = plan.shots.map(s => s.startBeat * beat);
  const sub = look === 'fast' ? String(copy.title || '').slice(0, 30) : '';
  const glows = [...new Set([NEON_STYLE[look].glow, ...caps.map(c => c.st.glow)])];
  const gid = g => 'ng' + glows.indexOf(g);
  return t => {
    if (baseCues.some(c => t >= c.start && t < c.end)) return baseFrame(t);
    const cur = caps.find(c => t >= c.start && t < c.end);
    const subSt = cur ? cur.st : NEON_STYLE[look];
    let body = `<defs><radialGradient id="vg" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".6"/></radialGradient>`
      + glows.map(g => glowFilter(gid(g), g)).join('') + `</defs>`
      + `<rect width="${W}" height="${H}" fill="url(#vg)"/>`;
    if (look === 'fast') {
      // White flash on every cut.
      const c = cuts.find(x => x > 0 && t >= x && t < x + .08);
      if (c != null) body += `<rect width="${W}" height="${H}" fill="#fff" opacity="${n3(.18 * (1 - (t - c) / .08))}"/>`;
    }
    // Logo pinned top-centre for the whole promo (event name small underneath in Fast).
    body += `<image href="${L.corner}" x="${(W - 150) / 2}" y="96" width="150" height="150"/>`;
    if (sub) body += `<text x="${W / 2}" y="300" text-anchor="middle" font-family="${FONTS.anton}" font-size="38" letter-spacing="3" fill="${subSt.fill}" filter="url(#${gid(subSt.glow)})">${esc(sub.toUpperCase())}</text>`;
    for (const c of caps) {
      if (t < c.start || t >= c.end) continue;
      const st = c.st, dt = t - c.start, enter = look === 'cinematic' ? 'wipe' : st.enter;
      const hum = .94 + .06 * Math.sin(t * 23 + seed);
      const flick = enter === 'flicker' && dt < .24 ? ([1, 0, 1, .3, 1, 1][Math.floor(dt / .04)] ?? 1) : hum;
      const lh = c.size * (st.font === K.F.script ? 1.05 : .98), top = st.y - lh * c.lines.length / 2;
      const txt = (l, i, extra = '', fill = st.fill) => `<text x="${W / 2}" y="${n3(top + lh * (i + .8))}" text-anchor="middle" font-family="${st.font}" font-weight="${st.weight}" font-size="${c.size}" letter-spacing="${st.spacing}" `
        + (st.outline ? `fill="none" stroke="${fill}" stroke-width="${Math.max(3, c.size / 30).toFixed(1)}"` : `fill="${fill}"`) + ` filter="url(#${gid(st.glow)})" ${extra}>${esc(l)}</text>`;
      let g = '';
      c.lines.forEach((l, i) => {
        if (enter === 'split' && dt < .35) {
          const d = 30 * (1 - out3(clamp(dt / .35)));
          g += txt(l, i, `transform="translate(${n3(-d)} 0)" opacity=".8"`, '#00f0ff') + txt(l, i, `transform="translate(${n3(d)} 0)" opacity=".8"`, '#ff2bd6');
        }
        // Lines of a caption land one after another (staggered by 0.1 s).
        const li = clamp((dt - i * .1) / .25);
        if (enter === 'rise') g += `<g opacity="${n3(li)}" transform="translate(0 ${n3(60 * (1 - out3(li)))})">${txt(l, i)}</g>`;
        else g += txt(l, i);
      });
      const cy = top + lh * c.lines.length / 2;
      if (enter === 'wipe') {
        const p = K.inout(clamp(dt / .7));
        g = `<defs><clipPath id="wr"><rect x="0" y="${n3(top - 40)}" width="${n3(W * p)}" height="${n3(lh * c.lines.length + 120)}"/></clipPath></defs><g clip-path="url(#wr)">${g}</g>`;
      } else if (enter === 'punch' || enter === 'slam') {
        const p = out3(clamp(dt / (enter === 'slam' ? .14 : .2))), sc = (enter === 'slam' ? 2.1 : 1.5) - (enter === 'slam' ? 1.1 : .5) * p;
        const shake = enter === 'slam' && dt > .14 && dt < .34 ? Math.sin(dt * 90) * 10 * (1 - (dt - .14) / .2) : 0;
        g = `<g transform="translate(${n3(W / 2 + shake)} ${n3(cy)}) scale(${n3(sc)}) translate(${n3(-W / 2)} ${n3(-cy)})">${g}</g>`;
      }
      if (st.tilt) g = `<g transform="rotate(${st.tilt} ${W / 2} ${n3(cy)})">${g}</g>`;
      body += `<g opacity="${n3(flick * clamp((c.end - t) / .08) * (enter === 'flicker' || enter === 'wipe' ? 1 : clamp(dt / .05)))}">${g}</g>`;
    }
    return body;
  };
}
const rndAt = (seed, i) => { let s = (seed * 2654435761 + i * 40503) >>> 0; s ^= s >>> 13; s = Math.imul(s, 1274126177) >>> 0; return (s >>> 0) / 4294967296; };

/** One text line entering at `t0` in the look's style. p = entrance progress. */
function lineSvg(look, s, { text, x, y, size, fill, t, t0, idx = 0, anchor = 'middle', outline = false, seed = 1, spacing }) {
  const st = STYLE[look], sp = spacing ?? st.spacing;
  const dt = t - t0; if (dt < 0) return '';
  const base = (f, extra = '') => `<text x="${n3(x)}" y="${n3(y)}" text-anchor="${anchor}" font-family="${st.font}" font-weight="${st.weight}" font-size="${size}" letter-spacing="${sp}" ${outline ? `fill="none" stroke="${f}" stroke-width="${Math.max(2, size / 40).toFixed(1)}"` : `fill="${f}"`} ${extra}>${esc(text)}</text>`;
  if (look === 'punch') {
    const p = out3(clamp(dt / .18)), sc = 1.55 - .55 * p, op = clamp(dt / .05);
    return `<g opacity="${n3(op)}" transform="translate(${n3(x)} ${n3(y - size * .35)}) scale(${n3(sc)}) translate(${n3(-x)} ${n3(-(y - size * .35))})">${base(fill)}</g>`;
  }
  if (look === 'glitch') {
    const p = out3(clamp(dt / .3)), jitter = rndAt(seed, Math.floor(t * FPS)) < .07 ? 1 : 0;
    const d = 26 * (1 - p) + jitter * 9, op = clamp(dt / .04);
    const sl = jitter ? `transform="translate(${n3((rndAt(seed + 1, Math.floor(t * FPS)) - .5) * 24)} 0)"` : '';
    return `<g opacity="${n3(op)}" ${sl}>${base('#00f0ff', `transform="translate(${n3(-d)} 0)" opacity=".85"`)}${base('#ff2bd6', `transform="translate(${n3(d)} ${n3(d * .2)})" opacity=".85"`)}${base(fill)}</g>`;
  }
  if (look === 'luxe') {
    const p = K.inout(clamp(dt / .7)), ls = sp + 18 * (1 - p), op = clamp(dt / .3);
    const half = 560;
    return `<defs><clipPath id="c${idx}"><rect x="${n3(x - half * p)}" y="${n3(y - size * 1.1)}" width="${n3(2 * half * p)}" height="${n3(size * 1.5)}"/></clipPath></defs>`
      + `<g clip-path="url(#c${idx})" opacity="${n3(op)}"><text x="${n3(x)}" y="${n3(y)}" text-anchor="${anchor}" font-family="${st.font}" font-weight="${st.weight}" font-size="${size}" letter-spacing="${n3(ls)}" fill="${fill}">${esc(text)}</text></g>`;
  }
  // stack: slide in from alternating sides, alternate filled / outline
  const p = out3(clamp(dt / .28)), dir = idx % 2 ? 1 : -1;
  return `<g opacity="${n3(clamp(dt / .06))}" transform="translate(${n3(dir * 700 * (1 - p))} 0)">${base(fill)}</g>`;
}

/** Light sweep across the logo (masked by its silhouette). */
function logoSvg(L, x, y, size, t, t0, { glint = true, scaleIn = true, glintOnly = false } = {}) {
  const dt = t - t0; if (dt < 0) return '';
  const p = out3(clamp(dt / .28)), sc = scaleIn ? 1.3 - .3 * p : 1, op = clamp(dt / .12);
  const cx = x + size / 2, cy = y + size / 2;
  let g = '';
  if (glint) {
    const gp = clamp((dt - .35) / .7);
    if (gp > 0 && gp < 1) {
      const bx = x - size * .6 + gp * size * 2.2;
      g = `<g mask="url(#lm${size})"><rect x="${n3(bx)}" y="${n3(y - size * .2)}" width="${n3(size * .22)}" height="${n3(size * 1.4)}" fill="url(#gl)" transform="rotate(18 ${n3(bx)} ${n3(cy)})"/></g>`;
    }
  }
  if (glintOnly) return g ? `<defs><mask id="lm${size}"><image href="${L.mask}" x="${n3(x)}" y="${n3(y)}" width="${size}" height="${size}"/></mask></defs>` + g : '';
  return `<defs><linearGradient id="gl" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`
    + `<mask id="lm${size}"><image href="${L.mask}" x="${n3(x)}" y="${n3(y)}" width="${size}" height="${size}"/></mask></defs>`
    + `<g opacity="${n3(op)}" transform="translate(${n3(cx)} ${n3(cy)}) scale(${n3(sc)}) translate(${n3(-cx)} ${n3(-cy)})"><image href="${L.logo}" x="${n3(x)}" y="${n3(y)}" width="${size}" height="${size}"/>${g}</g>`;
}

/** Precompute every size/wrap so the per-frame function stays synchronous. */
async function layout(look, copy, cues, scale = 1) {
  // Safe width 880 of 1080 px (100 px margins), measured with the look's letter-spacing.
  // Animated entrances scale text up to ~5%, so scaled items fit a narrower box.
  const st = STYLE[look], f = st.font, wt = st.weight, sp = st.spacing, out = [];
  for (const c of cues) {
    if (c.type === 'hook') {
      const sizes = []; for (const w of c.words) sizes.push(await fitReal(w, f, 860, Math.round((look === 'luxe' ? 170 : 260) * scale), 60, wt, sp));
      out.push({ ...c, sizes });
    } else if (c.type === 'title' || c.type === 'line') {
      const big = c.type === 'title';
      let size = Math.round((big ? (look === 'luxe' ? 120 : 170) : (look === 'luxe' ? 78 : 104)) * scale);
      let lines = await wrap(c.text, f, size, 860, wt, sp);
      while (lines.length > (big ? 3 : 4) && size > 50) { size -= 10; lines = await wrap(c.text, f, size, 860, wt, sp); }
      for (const l of lines) { const w = await measure(l, f, size, wt, sp); if (w > 880) size = Math.floor(size * 880 / w); }
      const widthsArr = []; for (const l of lines) widthsArr.push(await measure(l, f, size, wt, sp));
      out.push({ ...c, size, lines, widths: widthsArr });
    } else if (c.type === 'when') {
      out.push({ ...c, size: await fitReal(c.text, f, 860, Math.round((look === 'luxe' ? 110 : 150) * scale), 50, wt, sp), subSize: c.sub ? await fitSize(c.sub, FONTS.sans, 700, 52, 28, 700, 6) : 0 });
    } else if (c.type === 'artist') {
      out.push({ ...c, size: await fitReal(c.text, f, 820, c.poster ? 220 : look === 'luxe' ? 190 : 300, 56, wt, sp) });
    } else if (c.type === 'end') {
      const artistLine = copy.artist && copy.artist !== copy.title && !copy.title.includes(copy.artist) ? copy.artist : '';
      out.push({ ...c, artistLine, artistSize: artistLine ? await fitReal(artistLine, FONTS.anton, 860, 76, 40, 400, 4) : 0,
        endTitle: copy.title, endTitleSize: await fitReal(copy.title, FONTS.anton, 860, 60, 34, 400, 3) });
    } else out.push(c);
  }
  return out;
}

/** The overlay frame function (SVG body) for time t. */
function overlay({ look, logoPlan, copy, cues, plan, L, beat, seed }) {
  const st = STYLE[look], accent = st.accent;
  const cuts = plan.shots.map(s => s.startBeat * beat);
  const midOn = t => cues.some(c => (c.type === 'logo' || c.type === 'end') && t >= c.start && t < c.end);
  const boldEnd = logoPlan.includes('bold-end');
  return t => {
    let body = `<defs><radialGradient id="vg" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".55"/></radialGradient>`
      + `<linearGradient id="bd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset=".5" stop-color="#000" stop-opacity="1"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient>`
      + `<linearGradient id="bt" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".6"/></linearGradient></defs>`
      + `<rect width="${W}" height="${H}" fill="url(#vg)"/>`;
    // Beat flashes on hard cuts (not in the calm luxe look).
    if (look !== 'luxe') {
      const c = cuts.find(x => x > 0 && t >= x && t < x + .1);
      if (c != null) body += `<rect width="${W}" height="${H}" fill="#fff" opacity="${n3(.28 * (1 - (t - c) / .1))}"/>`;
    }
    // Soft dark band behind text so it stays readable over bright footage.
    const band = (cy, h, t0) => `<rect y="${n3(cy - h / 2)}" width="${W}" height="${n3(h)}" fill="url(#bd)" opacity="${n3((look === 'luxe' ? .7 : .45) * clamp((t - t0) / .2))}"/>`;
    for (const c of cues) {
      if (t < c.start || t >= c.end) continue;
      const fade = clamp((c.end - t) / .1);
      let g = '';
      if (c.type === 'hook') {
        const n = c.words.length, total = c.sizes.reduce((a, b) => a + b * .98, 0);
        let y = 900 - total / 2;
        c.words.forEach((w, i) => {
          const t0 = c.start + i * beat * (look === 'luxe' ? 2 : 1);
          y += c.sizes[i] * .9;
          g += lineSvg(look, null, { text: w, x: W / 2, y, size: c.sizes[i], fill: i === n - 1 ? accent : CREAM, t, t0, idx: i, seed, outline: look === 'stack' && i % 2 === 0 });
          y += c.sizes[i] * .08;
          if (look === 'punch' && t >= t0 && t < t0 + .1) g += `<rect width="${W}" height="${H}" fill="#fff" opacity="${n3(.4 * (1 - (t - t0) / .1))}"/>`;
        });
      } else if (c.type === 'title' || c.type === 'line') {
        const lh = c.size * (look === 'luxe' ? 1.15 : 1.0), top = (c.type === 'title' ? 860 : 980) - lh * c.lines.length / 2;
        const step = Math.min(beat / 2, (c.end - c.start) / (c.lines.length + 2));
        g += band(top + lh * c.lines.length / 2, lh * c.lines.length + 260, c.start);
        c.lines.forEach((l, i) => {
          const y = top + lh * (i + .85), t0 = c.start + i * step;
          if (c.type === 'line' && look !== 'luxe' && t >= t0) {
            const bw = c.widths[i] + 56, bp = out3(clamp((t - t0) / .15));
            g += `<rect x="${n3(W / 2 - bw / 2)}" y="${n3(y - c.size * .92)}" width="${n3(bw * bp)}" height="${n3(c.size * 1.12)}" fill="${look === 'glitch' ? '#000' : i % 2 ? accent : INK}" opacity=".88"/>`;
          }
          const fill = c.type === 'line' && look !== 'luxe' && look !== 'glitch' && i % 2 ? INK : (c.type === 'title' && i === c.lines.length - 1 ? accent : CREAM);
          g += lineSvg(look, null, { text: l, x: W / 2, y, size: c.size, fill, t, t0, idx: 10 + i, seed, outline: look === 'stack' && c.type === 'title' && i % 2 === 1 });
        });
        if (look === 'luxe') { const p = K.inout(clamp((t - c.start) / .8)); g += `<rect x="${n3(W / 2 - 180 * p)}" y="${n3(top + lh * c.lines.length + 20)}" width="${n3(360 * p)}" height="3" fill="${GOLD}"/>`; }
      } else if (c.type === 'when') {
        const y = 900;
        g += band(y + 20, c.size + 300, c.start);
        g += lineSvg(look, null, { text: c.text, x: W / 2, y, size: c.size, fill: CREAM, t, t0: c.start, idx: 20, seed });
        if (c.sub) {
          const t1 = c.start + beat, p = out3(clamp((t - t1) / .2));
          if (p > 0) {
            const cw = c.sub.length * c.subSize * .72 + 80;
            g += `<g opacity="${n3(p)}" transform="translate(0 ${n3(30 * (1 - p))})"><rect x="${n3(W / 2 - cw / 2)}" y="${y + 50}" width="${n3(cw)}" height="${n3(c.subSize * 1.9)}" rx="${n3(c.subSize * .95)}" fill="${accent}"/>`
              + `<text x="${W / 2}" y="${n3(y + 50 + c.subSize * 1.3)}" text-anchor="middle" font-family="${FONTS.sans}" font-weight="700" font-size="${c.subSize}" letter-spacing="6" fill="${INK}">${esc(c.sub)}</text></g>`;
          }
        }
      } else if (c.type === 'artist') {
        const y = c.poster ? 1545 : 1430, p = clamp((t - c.start) / (c.end - c.start));
        g += `<rect y="${H - 760}" width="${W}" height="760" fill="url(#bt)"/>`;
        const kp = out3(clamp((t - c.start) / .4));
        g += `<text x="${W / 2}" y="${n3(y - c.size * .95)}" text-anchor="middle" font-family="${FONTS.sans}" font-weight="700" font-size="34" letter-spacing="${n3(18 - 8 * kp)}" fill="${accent}" opacity="${n3(kp)}">LIVE AT HOD</text>`;
        g += `<g transform="translate(${W / 2} ${y}) scale(${n3(1 + .05 * p)}) translate(${-W / 2} ${-y})">` + lineSvg(look, null, { text: c.text, x: W / 2, y, size: c.size, fill: CREAM, t, t0: c.start + .15, idx: 30, seed }) + '</g>';
      } else if (c.type === 'logo') {
        const pulse = 1 + .025 * Math.exp(-((t - c.start) % beat) / .12);
        const s = 620, x = (W - s) / 2, y = 900 - s / 2;
        if (t < c.start + .12) g += `<rect width="${W}" height="${H}" fill="#fff" opacity="${n3(.6 * (1 - (t - c.start) / .12))}"/>`;
        g += `<g transform="translate(${W / 2} 900) scale(${n3(pulse)}) translate(${-W / 2} -900)">${logoSvg(L, x, y, s, t, c.start)}</g>`;
      } else if (c.type === 'end') {
        // HOD end card: the logo is the hero (big, centred, glowing, with a light sweep);
        // event details sit small underneath so viewers remember it is HOD.
        const s = 600, lx = (W - s) / 2, ly = 380, cy = ly + s / 2;
        if (t < c.start + .1 && look !== 'luxe') g += `<rect width="${W}" height="${H}" fill="#fff" opacity="${n3(.45 * (1 - (t - c.start) / .1))}"/>`;
        const gp = out3(clamp((t - c.start) / .5)), breathe = .85 + .15 * Math.sin((t - c.start) * Math.PI * 2 / (beat * 4));
        g += `<defs><radialGradient id="halo"><stop offset="0" stop-color="${GOLD}" stop-opacity=".55"/><stop offset=".45" stop-color="${GOLD}" stop-opacity=".18"/><stop offset="1" stop-color="${GOLD}" stop-opacity="0"/></radialGradient></defs>`
          + `<circle cx="${W / 2}" cy="${n3(cy)}" r="${n3(s * .78)}" fill="url(#halo)" opacity="${n3(gp * breathe)}"/>`;
        g += logoSvg(L, lx, ly, s, t, c.start, { scaleIn: boldEnd });
        // A second sweep near the end keeps the logo catching the light.
        if (t > c.start + 1.6) g += logoSvg(L, lx, ly, s, t, c.start + 1.6, { scaleIn: false, glintOnly: true });
        let y = ly + s + 70;
        const t1 = c.start + beat * .75, rise = (p, i = 0) => n3(18 * (1 - p) + i);
        const pa = out3(clamp((t - t1) / .25));
        if (c.artistLine && pa > 0) { g += `<text x="${W / 2}" y="${n3(y + 64)}" transform="translate(0 ${rise(pa)})" text-anchor="middle" font-family="${FONTS.anton}" font-size="${c.artistSize || 76}" letter-spacing="4" fill="${CREAM}" opacity="${n3(pa)}">${esc(c.artistLine)}</text>`; }
        if (c.artistLine) y += 80;
        const pt = out3(clamp((t - t1 - .12) / .25));
        if (pt > 0) g += `<text x="${W / 2}" y="${n3(y + 52)}" transform="translate(0 ${rise(pt)})" text-anchor="middle" font-family="${FONTS.anton}" font-size="${c.endTitleSize}" letter-spacing="3" fill="${GOLD}" opacity="${n3(pt)}">${esc(c.endTitle)}</text>`;
        y += 108;
        const t2 = t1 + beat * .75, p2 = out3(clamp((t - t2) / .25));
        const when = copy.dateLabel + (copy.timeLabel ? '  ·  ' + copy.timeLabel.replace(' ONWARDS', '') : '');
        if (p2 > 0) g += `<text x="${W / 2}" y="${n3(y)}" text-anchor="middle" font-family="${FONTS.sans}" font-weight="700" font-size="34" letter-spacing="5" fill="${CREAM}" opacity="${n3(p2)}">${esc(when)}</text>`;
        const t3 = t2 + beat * .5, p3 = out3(clamp((t - t3) / .25));
        if (p3 > 0) {
          const pw = 470 * (.6 + .4 * p3);
          g += `<g opacity="${n3(p3)}"><rect x="${n3(W / 2 - pw / 2)}" y="${n3(y + 34)}" width="${n3(pw)}" height="72" rx="36" fill="${GOLD}"/>`
            + `<text x="${W / 2}" y="${n3(y + 81)}" text-anchor="middle" font-family="${FONTS.sans}" font-weight="700" font-size="28" letter-spacing="3" fill="${INK}">${esc(copy.cta)}</text>`
            + `<text x="${W / 2}" y="${n3(y + 154)}" text-anchor="middle" font-family="${FONTS.sans}" font-weight="700" font-size="22" letter-spacing="7" fill="${CREAM}" opacity=".8">${esc(copy.venue)}</text></g>`;
        }
      }
      body += fade < 1 ? `<g opacity="${n3(fade)}">${g}</g>` : g;
    }
    // Small classy corner mark, hidden while a big logo moment is on screen.
    if (!midOn(t)) body += `<image href="${L.corner}" x="52" y="236" width="118" height="118" opacity=".92"/>`;
    return body;
  };
}

// ---------- footage base ----------
const GRADE = {
  fast: 'eq=contrast=1.14:saturation=1.15:brightness=-0.03,colorbalance=rs=.08:gs=-.03:bs=-.03',
  cinematic: 'eq=contrast=1.08:saturation=0.85:gamma=0.95,colorbalance=rs=.04:bs=.05:rh=.05',
  punch: 'eq=contrast=1.1:saturation=1.2', glitch: 'eq=contrast=1.12:saturation=1.3',
  luxe: 'eq=contrast=1.05:saturation=0.92:gamma=0.97,colorbalance=rs=.05:bs=-.04', stack: 'eq=contrast=1.08:saturation=1.15',
};
function moveExpr(move, frames) {
  const mid = `x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
  if (move === 'punch') return `zoompan=z='1+0.11*exp(-on/5)+0.02*on/${frames}':${mid}:d=1:s=${W}x${H}:fps=${FPS}`;
  if (move === 'pull-left') return `zoompan=z='1.16-0.12*on/${frames}':x='(iw-iw/zoom)*0.25':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${FPS}`;
  if (move === 'pull-right') return `zoompan=z='1.16-0.12*on/${frames}':x='(iw-iw/zoom)*0.75':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${FPS}`;
  if (move === 'push') return `zoompan=z='1+0.12*on/${frames}':${mid}:d=1:s=${W}x${H}:fps=${FPS}`;
  return `zoompan=z='1+0.05*on/${frames}':${mid}:d=1:s=${W}x${H}:fps=${FPS}`;
}
/**
 * One shot -> one small segment. Shots are encoded one at a time (single decoder, capped
 * threads) because Cloud Functions /tmp lives in RAM: one ffmpeg graph with every clip open
 * at once exceeded 4 GB with phone 4K/HEVC footage.
 */
function shotArgs(s, look, out) {
  const frames = Math.max(1, Math.round(s.dur * FPS));
  const ins = s.video
    ? ['-ss', n3(s.start), '-t', n3(s.dur * s.speed + .2), '-i', s.path]
    : ['-loop', '1', '-framerate', String(FPS), '-t', n3(s.dur + .2), '-i', s.path];
  let c = s.video
    ? `setpts=(PTS-STARTPTS)/${s.speed},fps=${FPS},scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bilinear,crop=${W}:${H},setsar=1,${moveExpr(s.move, frames)}`
    : moveExpr(s.move, frames);
  c += `,trim=duration=${n3(s.dur)},setpts=PTS-STARTPTS,setsar=1,${GRADE[look]}`;
  if (s.dim) c += ',gblur=sigma=22,eq=brightness=-0.3:saturation=0.75';
  if (look === 'fast' && !s.dim) c += ',vignette=PI/5';
  if (look === 'glitch' && !s.dim) c += `,rgbashift=rh=-18:bh=18:enable='lt(t,0.1)'`;
  c += ',format=yuv420p';
  return ['-y', '-hide_banner', '-loglevel', 'error', '-threads', '2', ...ins, '-filter_threads', '1', '-vf', c, '-frames:v', String(frames), '-an', '-r', String(FPS),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-threads', '2', out];
}
/** Joins the shot segments without re-encoding (all share one encoder setup). */
async function baseVideo(shots, look, dir, out) {
  const segs = [];
  try {
    for (const [j, s] of shots.entries()) {
      const seg = path.join(dir, `seg${String(j).padStart(2, '0')}.mp4`);
      await M.run(shotArgs(s, look, seg), { timeout: 120000 });
      segs.push(seg);
    }
    const list = path.join(dir, 'segs.txt');
    await fs.writeFile(list, segs.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
    await M.run(['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out], { timeout: 120000 });
  } finally { await Promise.all(segs.map(f => fs.rm(f, { force: true }))); }
  return out;
}
/** Music bed, clip sound, or both. */
function audioArgs({ music, start, duration, clips, mode, out }) {
  const ins = [], parts = [];
  const voiced = mode === 'voice';
  if (voiced) clips = clips.map(c => ({ ...c, audio: !!c.voice }));
  if ((mode === 'music' || mode === 'mix' || voiced) && music) { ins.push('-ss', n3(start), '-t', n3(duration + .3), '-i', music); }
  if (voiced && !music) mode = 'clip';
  let clipLabel = '';
  if (mode === 'clip' || mode === 'mix' || mode === 'voice') {
    const base = ins.length ? 1 : 0, seg = [];
    clips.forEach((c, k) => {
      if (c.audio) ins.push('-ss', n3(c.start), '-t', n3(c.dur + .1), '-i', c.path);
      else ins.push('-f', 'lavfi', '-t', n3(c.dur + .1), '-i', 'anullsrc=r=44100:cl=stereo');
      seg.push(`[${base + k}:a]atrim=0:${n3(c.dur)},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[c${k}]`);
    });
    parts.push(...seg, clips.map((_, k) => `[c${k}]`).join('') + `concat=n=${clips.length}:v=0:a=1[clips]`);
    clipLabel = '[clips]';
  }
  const fades = `afade=t=in:d=0.04,afade=t=out:st=${n3(Math.max(0, duration - 1.6))}:d=1.6,alimiter=limit=0.9`;
  if (mode === 'music') parts.push(`[0:a]atrim=0:${n3(duration)},aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,${fades}[a]`);
  else if (mode === 'clip') parts.push(`${clipLabel}${fades}[a]`);
  else if (mode === 'voice') {
    // Duck the music to 20% while the host speaks.
    const spans = []; let t0 = 0; for (const c of clips) { if (c.voice) spans.push(`between(t,${n3(t0)},${n3(t0 + c.dur)})`); t0 += c.dur; }
    parts.push(`[0:a]atrim=0:${n3(duration)},aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume='if(${spans.join('+') || 0},0.2,1)':eval=frame[m]`,
      `[clips]volume=1.4[cq]`, `[m][cq]amix=inputs=2:normalize=0:duration=first,${fades}[a]`);
  } else parts.push(`[0:a]atrim=0:${n3(duration)},aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[m]`, `[clips]volume=0.35[cq]`, `[m][cq]amix=inputs=2:normalize=0:duration=first,${fades}[a]`);
  return ['-y', '-hide_banner', '-loglevel', 'error', ...ins, '-filter_complex', parts.join(';'), '-map', '[a]', '-t', n3(duration), '-c:a', 'aac', '-b:a', '192k', out];
}

async function logoAssets(logoPath) {
  const uri = b => 'data:image/png;base64,' + b.toString('base64');
  const big = await sharp(logoPath).resize(640, 640, { fit: 'contain', background: '#00000000' }).png().toBuffer();
  const mask = await sharp(big).ensureAlpha().composite([{ input: Buffer.from(`<svg width="640" height="640"><rect width="640" height="640" fill="#fff"/></svg>`), blend: 'in' }]).png().toBuffer();
  const corner = await sharp(logoPath).resize(160, 160, { fit: 'contain', background: '#00000000' }).png().toBuffer();
  return { logo: uri(big), mask: uri(mask), corner: uri(corner) };
}
/** Artist picture: an owner photo fills the frame; an event poster is shown whole over its own blur. */
async function artistStill(file, isPoster, out) {
  const w = Math.round(W * 1.5), h = Math.round(H * 1.5);
  if (!isPoster) { await sharp(file, { limitInputPixels: 2e8 }).rotate().resize(w, h, { fit: 'cover', position: 'attention' }).jpeg({ quality: 92 }).toFile(out); return out; }
  const bg = await sharp(file, { limitInputPixels: 2e8 }).rotate().resize(w, h, { fit: 'cover' }).blur(60).modulate({ brightness: .55, saturation: 1.2 }).png().toBuffer();
  const fg = await sharp(file, { limitInputPixels: 2e8 }).rotate().resize(Math.round(w * .84), Math.round(h * .55), { fit: 'inside' }).png().toBuffer();
  const m = await sharp(fg).metadata();
  await sharp(bg).composite([{ input: fg, left: Math.round((w - m.width) / 2), top: Math.round(h * .075) }]).jpeg({ quality: 92 }).toFile(out);
  return out;
}

/**
 * story.promo: { look, logo, copy, music: { start, bpm, firstBeat } | null, sound }
 * media: [{ path, video }]; artist: { path, poster } | null; musicPath: local file or null.
 * Returns { video (Buffer, with sound when any), silent (Buffer), thumbnail, facts }.
 */
async function renderPromo(story, { dir, media, artist, musicPath, logoPath, dropOriginals = false, tagger = null, order = null, hold = null }) {
  const pr = story.promo || {};
  if (!media?.length) throw new StudioError('Add at least one video or photo.');
  await fs.mkdir(dir, { recursive: true });
  const info = [];
  for (const [i, m] of media.entries()) {
    if (m.video) {
      const p = await M.probe(m.path);
      if (!p.duration) throw new StudioError('One of the uploaded videos could not be read.');
      // Only the first 2 minutes of long clips are used: analysing a 4-minute 4K/60 clip in full costs minutes.
      const duration = Math.min(p.duration, MAX_CLIP);
      info.push({ i, video: true, path: m.path, duration, audio: p.audio, ai: !!m.ai, voice: !!m.voice && p.audio, track: await M.lumaTrack(m.path, 4, duration < p.duration ? MAX_CLIP : 0) });
    } else {
      const still = path.join(dir, `p${i}.jpg`);
      await sharp(m.path, { limitInputPixels: 2e8 }).rotate().resize(Math.round(W * 1.5), Math.round(H * 1.5), { fit: 'cover', position: 'attention' }).jpeg({ quality: 92 }).toFile(still);
      // Camera originals can be 30 MB+; /tmp is RAM on Cloud Functions, so drop them once converted.
      if (dropOriginals) await fs.rm(m.path, { force: true });
      info.push({ i, video: false, path: still });
    }
  }
  const music = musicPath && pr.music ? pr.music : null;
  const beat = 60 / (music?.bpm || 124);
  const seed = P.hash(story.id + (story.eventDate || '') + (pr.look || ''));
  const look = pr.look || 'punch', neon = P.NEON.includes(look), scale = Math.max(.7, Math.min(1.5, Number(pr.textScale) || 1));
  const plan = P.timeline(info.map(x => ({ i: x.i, video: x.video, duration: x.duration, ...(x.ai ? { ai: true } : {}) })), { beat, look, logo: pr.logo, artist: !!artist, seed,
    pace: Number(pr.pace) || 0, order: order || (Array.isArray(pr.order) ? pr.order : null), length: Number(pr.length) || 0, hold });
  const cues = P.cues(plan, pr.copy, look).map(c => c.type === 'artist' ? { ...c, poster: !!artist?.poster } : c);
  // Party lines go on party footage: label each upload (AI, best-effort) and re-seat shots.
  let labels = null;
  try {
    const thumbs = [];
    for (const x of info) thumbs.push(await sharp(x.video ? await M.frameAt(x.path, Math.min(x.duration * .5, 8)) : x.path).resize(384, 384, { fit: 'inside' }).jpeg({ quality: 70 }).toBuffer());
    labels = await (tagger || require('./promo-tags').tag)(thumbs);
  } catch { labels = null; }
  labels = labels || require('./promo-tags').fallback(info);
  P.matchCaptions(plan, cues, Object.fromEntries(info.map((x, k) => [x.i, labels[k]])));
  // Resolve shots to concrete inputs; video shots take fresh windows of the real clip.
  const usedWin = new Map(), shots = [], clips = [];
  let artistPath = null;
  if (artist) artistPath = await artistStill(artist.path, artist.poster, path.join(dir, 'artist.jpg'));
  for (const s of plan.shots) {
    const dur = s.beats * beat;
    if (s.kind === 'artist') { shots.push({ dur, path: artistPath, video: false, move: 'push' }); clips.push({ dur, audio: false }); continue; }
    const m = info.find(x => x.i === s.source) || info[0];
    const dim = s.kind === 'logo' || s.kind === 'end';
    if (m.video) {
      const speed = (look === 'luxe' || look === 'cinematic') && !dim && dur >= 1.5 && m.duration > dur * 1.6 ? .7 : 1;
      const need = Math.min(m.duration - .05, dur * speed + .2);
      const avoid = usedWin.get(m.i) || [];
      // A talking host starts at the beginning of the line (lip-sync), not at the "best" lit window.
      const w = m.voice && !avoid.length && !dim ? { start: 0 } : M.bestWindow(m.track, m.duration, need, avoid, avoid.reduce((n, [a, b]) => n + b - a, 0) + need > m.duration);
      usedWin.set(m.i, [...avoid, [w.start, w.start + need]]);
      const talk = m.voice && !avoid.length && !dim;
      shots.push({ dur, path: m.path, video: true, start: w.start, speed: talk ? 1 : need < dur * speed ? need / dur : speed, move: dim ? 'drift' : talk ? 'drift' : s.move, dim, ai: m.ai });
      clips.push({ dur, path: m.path, start: w.start, audio: m.audio && (speed === 1 || talk) && !dim, voice: talk });
    } else {
      shots.push({ dur, path: m.path, video: false, move: dim ? 'push' : s.move, dim });
      clips.push({ dur, audio: false });
    }
  }
  const basePath = path.join(dir, 'promo-base.mp4');
  await baseVideo(shots, look, dir, basePath);
  const L = await logoAssets(logoPath);
  const silentPath = path.join(dir, 'promo-silent.mp4');
  let frame;
  if (neon) {
    const bl = BASE_LOOK[look], baseCues = cues.filter(c => c.type === 'artist' || c.type === 'end');
    const baseLay = await layout(bl, pr.copy, baseCues, scale);
    const baseFrame = overlay({ look: bl, logoPlan: 'classic-end', copy: pr.copy, cues: baseLay, plan, L, beat, seed });
    frame = neonOverlay({ look, copy: pr.copy, caps: await neonLayout(look, cues, scale, seed), baseFrame, baseCues, plan, L, beat, seed });
  } else frame = overlay({ look, logoPlan: pr.logo || 'bold-end', copy: pr.copy, cues: await layout(look, pr.copy, cues, scale), plan, L, beat, seed });
  // AI-generated shots are labelled on screen so they are never passed off as a real HOD night.
  const aiRanges = []; { let t0 = 0; for (const x of shots) { if (x.ai) aiRanges.push([t0, t0 + x.dur]); t0 += x.dur; } }
  if (aiRanges.length) {
    const inner = frame, pill = `<rect x="40" y="${H - 132}" width="292" height="46" rx="23" fill="#000" fill-opacity=".55"/><text x="186" y="${H - 101}" text-anchor="middle" font-family="${FONTS.sans}" font-weight="700" font-size="22" letter-spacing="2" fill="#fff">AI-GENERATED SCENE</text>`;
    frame = t => inner(t) + (aiRanges.some(([a, b]) => t >= a && t < b) ? pill : '');
  }
  await K.render({ outFile: silentPath, dur: plan.duration, base: { video: basePath }, audio: false, frame });
  const silent = await fs.readFile(silentPath);
  let mode = pr.sound || (music ? 'music' : 'none');
  if (!music && mode !== 'clip') mode = 'none';
  if (mode === 'clip' && !clips.some(c => c.audio)) mode = 'none';
  // The host's line is always heard: music ducks under it (other clip sound stays off unless mixed).
  if (clips.some(c => c.voice) && mode !== 'clip') mode = mode === 'mix' ? 'mix' : 'voice';
  let video = silent;
  if (mode !== 'none') {
    const a = path.join(dir, 'promo-audio.m4a'), final = path.join(dir, 'promo.mp4');
    await M.run(audioArgs({ music: musicPath, start: music ? snap(music.start || 0, music) : 0, duration: plan.duration, clips, mode, out: a }), { timeout: 180000 });
    await M.run(['-y', '-hide_banner', '-loglevel', 'error', '-i', silentPath, '-i', a, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'copy', '-shortest', '-movflags', '+faststart', final]);
    video = await fs.readFile(final);
  }
  let thumbnail = null;
  const endCue = cues.find(c => c.type === 'title' || c.type === 'caption') || cues[0];
  try { thumbnail = await sharp(await M.frameAt(silentPath, Math.min(plan.duration - .1, endCue.start + .6))).resize(540).jpeg({ quality: 82 }).toBuffer(); } catch { /* optional */ }
  return { video, silent: mode === 'none' ? null : silent, thumbnail,
    facts: { duration: plan.duration, bpm: +(60 / beat).toFixed(1), shots: shots.length, sound: mode, look, logo: neon ? 'pinned' : pr.logo } };
}

module.exports = { FAST_VARIANTS, fastVariants, neonOverlay, neonLayout, renderPromo, shotArgs, baseVideo, audioArgs, layout, overlay, logoAssets, measure };
