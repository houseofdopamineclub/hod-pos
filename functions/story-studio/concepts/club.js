'use strict';
// Club Photos Story: 8 layouts × 30 headings × 12 stickers × 10 tags × 4 footers.
// lineup.js rotates them with batch history so the Story looks different every day.
// All text is measured with the real fonts, so nothing overlaps or runs off the frame.
const sharp = require('sharp');
const K = require('./kit');
const U = require('./ui');
const { C, F, W, H, prog, out3, back, inout, clamp, text, image, hodMark, esc } = K;
const { rr, pop, fadeIn, scaleAt, star, sparkle, footer } = U;

const LAYOUTS = ['polaroids', 'filmstrip', 'hero', 'grid', 'booth', 'torn', 'flash', 'camera'];
const HEADS = [
  ['Same crew.', 'NEW NIGHT.'], ['Your people,', 'OUR FLOOR.'], ['Proof of', 'GOOD TIMES.'], ['Weekend', 'EVIDENCE.'],
  ['Caught', 'IN THE MOMENT.'], ['Last night', 'LOOKED LIKE THIS.'], ['No filter', 'NEEDED.'], ['Saved to', 'THE CAMERA ROLL.'],
  ['Hands up', 'IF YOU WERE HERE.'], ['Found:', 'YOUR NEW FAVOURITE NIGHT.'], ['Tag the one', 'WHO STARTED IT.'], ['Memories', 'MADE LOUD.'],
  ['Big nights,', 'BIGGER SMILES.'], ['This could be', 'YOU NEXT.'], ['Koramangala', 'AFTER DARK.'], ['The floor', 'REMEMBERS.'],
  ['Snapshots from', 'THE DANCE FLOOR.'], ['Pics or it', 'DIDN’T HAPPEN.'], ['Good music,', 'BETTER COMPANY.'], ['One more', 'PHOTO DUMP.'],
  ['Real people,', 'REAL NIGHTS.'], ['Where the', 'NIGHT TAKES YOU.'], ['Plans made,', 'PLANS KEPT.'], ['Unforgettable,', 'UNFILTERED.'],
  ['Your crew', 'LOOKS GOOD HERE.'], ['From the', 'HOD ARCHIVES.'], ['Lights low,', 'SPIRITS HIGH.'], ['Nights like', 'THESE.'],
  ['Seen at', 'HOD.'], ['Dance now,', 'SLEEP LATER.'],
];
const STICKERS = [
  ['DANCE', 'FLOOR', 'certified'], ['MAIN', 'CHARACTER', 'energy'], ['NO SLEEP', 'CLUB', 'member'], ['CREW', 'GOALS', 'unlocked'],
  ['GOOD', 'VIBES', 'only'], ['DJ', 'APPROVED', 'officially'], ['HOD', 'REGULAR', 'status'], ['FRONT', 'ROW', 'spirit'],
  ['BEST', 'NIGHT', 'so far'], ['PARTY', 'PROOF', 'attached'], ['ALL', 'NIGHT', 'long'], ['VIBE', 'CHECK', 'passed'],
];
const TAGS = ['your people, our floor', 'see you on the floor', 'bring the crew', 'made at HOD', 'the night is yours',
  'come as you are', 'stay for one more', 'you had to be there', 'next time, you', 'louder together'];
const FOOTERS = ['This week at HOD · hodclub.in', 'Guest list & tables · hodclub.in', 'Book your table · hodclub.in', 'See the lineup · hodclub.in'];
const at = (list, i) => list[((Number(i) || 0) % list.length + list.length) % list.length];

// ---------------------------------------------------------------- real text measurement
const widths = new Map();
async function measure(str, font, size, weight = 400, spacing = 0) {
  const key = [str, font, size, weight, spacing].join('|');
  if (widths.has(key)) return widths.get(key);
  const w = Math.ceil(size * String(str).length * 1.2 + 80);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${Math.ceil(size * 1.8)}"><text x="40" y="${size * 1.25}" font-family="${font}" font-size="${size}" font-weight="${weight}" letter-spacing="${spacing}" fill="#fff">${esc(str)}</text></svg>`;
  let width = size * String(str).length * .6;
  try { const { info } = await sharp(Buffer.from(svg)).trim({ threshold: 1 }).toBuffer({ resolveWithObject: true }); width = info.width; } catch { /* blank */ }
  widths.set(key, width);
  return width;
}
/** Largest size ≤ max whose measured width fits maxW. */
async function fitText(str, font, maxW, max, min = 20, weight = 400, spacing = 0) {
  if (!String(str).trim()) return min;
  const w = await measure(str, font, max, weight, spacing);
  let size = w <= maxW ? max : Math.max(min, Math.floor(max * maxW / w));
  while (size > min && await measure(str, font, size, weight, spacing) > maxW) size = Math.max(min, Math.floor(size * .94));
  return size;
}
// Heading widths per layout (used by the bounds test too).
const HEAD_W = { polaroids: 900, filmstrip: 900, hero: 920, grid: 940, booth: 940, torn: 900, flash: 900, camera: 940 };
async function prepHead(h, maxW, sa = 104, sb = 132) {
  return { a: h[0], b: h[1], sa: await fitText(h[0], F.script, maxW, sa, 36, 700), sb: await fitText(h[1], F.anton, maxW, sb, 40, 400, 3) };
}
async function prepSticker(s, r) {
  return { s, r, s1: await fitText(s[0], F.anton, r * 1.4, Math.round(r * .4), 18), s2: await fitText(s[1], F.anton, r * 1.5, Math.round(r * .4), 18),
    s3: await fitText(s[2], F.script, r * 1.3, Math.round(r * .27), 14, 700) };
}
async function prepTag(s, maxW = 520) {
  const size = await fitText(s, F.script, maxW - 70, 50, 26, 700);
  return { s, size, w: Math.min(maxW, Math.round(await measure(s, F.script, size, 700) + 70)) };
}

// ---------------------------------------------------------------- shared pieces
/** Script line + bold line. Returns svg; block spans y - .8·sa … y + sb + 8. */
function head(P, x, y, t, a0, o = {}) {
  const e = fadeIn(t, a0, .6), e2 = fadeIn(t, a0 + .25, .6), dx = o.anchor === 'middle' ? 0 : (1 - e) * -40;
  const top = P.a ? `<g opacity="${e.toFixed(3)}" transform="translate(${dx.toFixed(1)} 0)">${text(P.a, x, y, { font: F.script, size: P.sa, weight: 700, fill: o.ca || C.gold, anchor: o.anchor })}</g>` : '';
  const by = P.a ? y + P.sb + 8 : y + P.sb * .5;
  return top + `<g opacity="${e2.toFixed(3)}" transform="translate(0 ${((1 - e2) * 30).toFixed(1)})">${text(P.b, x, by, { font: F.anton, size: P.sb, fill: o.cb || C.cream, anchor: o.anchor, spacing: 3 })}</g>`;
}
function badge(B, cx, cy, t, a0, fill, ink, rot = 12) {
  const sc = pop(t, a0), wob = Math.sin(Math.min(t, 6) * 2) * 4, r = B.r;
  return `<g transform="${scaleAt(cx, cy, sc)} rotate(${(rot + wob).toFixed(2)} ${cx} ${cy})"><circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`
    + text(B.s[0], cx, cy - r * .1, { font: F.anton, size: B.s1, fill: ink, anchor: 'middle' })
    + text(B.s[1], cx, cy + r * .33, { font: F.anton, size: B.s2, fill: ink, anchor: 'middle' })
    + text(B.s[2], cx, cy + r * .64, { font: F.script, size: B.s3, weight: 700, fill: ink, anchor: 'middle' }) + '</g>';
}
function tag(T, cx, cy, t, a0, rot = -6, bg = C.cream, ink = C.ox) {
  return `<g transform="${scaleAt(cx, cy, pop(t, a0))} rotate(${rot} ${cx} ${cy})">${rr(cx - T.w / 2, cy - 52, T.w, 104, 14, bg)}${text(T.s, cx, cy + T.size * .3, { font: F.script, size: T.size, weight: 700, fill: ink, anchor: 'middle' })}</g>`;
}
const polaroid = (p, x, y, w, h, rot, dy = 0, pad = 20, bottom = 60) =>
  `<g transform="translate(0 ${dy.toFixed(1)}) rotate(${rot.toFixed(2)} ${x + w / 2} ${y + h / 2})">${rr(x + 8, y + 14, w, h, 6, '#000', 'opacity=".35"')}${rr(x, y, w, h, 6, '#fbf6ec')}${image(p, x + pad, y + pad, w - 2 * pad, h - pad - bottom)}</g>`;
const pics = (bufs, w, h, o) => Promise.all(bufs.slice(0, 4).map(b => K.img(b, w, h, { position: 'north', ...o })));

// ---------------------------------------------------------------- 8 layouts
const L = {};
// 1. Scattered polaroids drop in (the original design, tidied).
L.polaroids = async (bufs, x) => {
  const P = await prepHead(x.head, HEAD_W.polaroids, 100, 124), B = await prepSticker(x.sticker, 130), T = await prepTag(x.tag, 480);
  const ps = await pics(bufs, 440, 540), spots = [[90, 360, -7], [560, 440, 6], [70, 950, 5], [540, 1030, -5]];
  return { dur: 9, frame: t => {
    let s = `<rect width="${W}" height="${H}" fill="${C.wine}"/><circle cx="900" cy="250" r="380" fill="${C.ox}" opacity=".6"/><circle cx="120" cy="1650" r="420" fill="${C.ox}" opacity=".5"/>`;
    s += head(P, 80, 160, t, .1);
    ps.forEach((p, i) => { const a = .4 + i * .55, e = back(prog(t, a, a + .7)), [X, Y, r] = spots[i]; s += polaroid(p, X, Y, 480, 620, r + Math.sin(t * 1.3 + i) * 1.6 * clamp(1 - prog(t, 4, 5)), (1 - e) * -1400); });
    s += badge(B, 880, 950, t, 3, C.pink, C.ink) + `<g transform="${scaleAt(230, 920, pop(t, 3.5))}">${star(230, 920, 70, C.gold, Math.min(t, 6) * .6)}</g>`;
    s += tag(T, 310, 1630, t, 4) + `<g opacity="${fadeIn(t, 4.6)}">${hodMark(780, 1640, 1.1, C.gold)}</g>` + footer(t, 5.2, x.foot, { bg: C.cream });
    return s;
  } };
};
// 2. A film strip scrolls up through the frame.
L.filmstrip = async (bufs, x) => {
  const P = await prepHead(x.head, HEAD_W.filmstrip, 96, 120), B = await prepSticker(x.sticker, 115), T = await prepTag(x.tag, 460);
  const ps = await pics(bufs, 520, 390), FH = 450, total = FH * ps.length;
  return { dur: 9, frame: t => {
    const y0 = 1920 - inout(prog(t, .2, 7.8)) * (1920 - 380 + total - 1220);
    let s = `<rect width="${W}" height="${H}" fill="${C.night}"/><g transform="rotate(-4 540 960)"><rect x="250" y="${(y0 - 60).toFixed(1)}" width="580" height="${total + 120}" fill="#050405"/>`;
    for (let k = 0; k < Math.ceil((total + 120) / 60); k++) { const hy = (y0 - 40 + k * 60).toFixed(1); s += rr(262, hy, 22, 30, 4, '#3a2a2e') + rr(796, hy, 22, 30, 4, '#3a2a2e'); }
    ps.forEach((p, i) => { s += image(p, 280, y0 + i * FH, 520, 390); });
    s += `</g><rect width="${W}" height="360" fill="${C.night}"/><rect y="1590" width="${W}" height="330" fill="${C.night}"/>`;
    s += head(P, 80, 160, t, .1, { cb: C.gold, ca: C.pink });
    s += badge(B, 880, 1180, t, 2.6, C.gold, C.ink, -10) + sparkle(170, 700, 40, t, 0) + sparkle(930, 520, 30, t, 1.4, C.pink);
    s += tag(T, 310, 1640, t, 3.4, -4, C.pink, C.ink) + `<g opacity="${fadeIn(t, 4)}">${hodMark(800, 1650, 1, C.gold)}</g>` + footer(t, 4.6, x.foot, { y: 1740 });
    return s;
  } };
};
// 3. One big photo with three small ones underneath.
L.hero = async (bufs, x) => {
  const P = await prepHead(x.head, HEAD_W.hero, 96, 120), B = await prepSticker(x.sticker, 110), T = await prepTag(x.tag, 460);
  const big = await K.img(bufs[0], 1080, 1000, { position: 'attention' }), small = await pics(bufs.slice(1), 290, 290);
  return { dur: 8, frame: t => {
    const z = 1 + .06 * prog(t, 0, 8), e = out3(prog(t, 0, .9));
    let s = `<rect width="${W}" height="${H}" fill="${C.cream}"/><g opacity="${e.toFixed(3)}" transform="${scaleAt(540, 500, z)}">${image(big, 0, 0, 1080, 1000)}</g>`;
    s += U.shade(700, 1000, .45) + `<g opacity="${fadeIn(t, .6)}">${hodMark(60, 110, 1, C.cream)}</g>`;
    s += head(P, 70, 1120, t, .5, { ca: C.red, cb: C.ink });
    small.forEach((p, i) => { const a = 1.4 + i * .3, k = back(prog(t, a, a + .6)), X = 60 + i * 330; s += `<g transform="translate(0 ${((1 - k) * 500).toFixed(1)}) rotate(${[-3, 2, -2][i]} ${X + 155} 1505)">${rr(X, 1350, 310, 310, 8, '#fff', 'stroke="#1b1416" stroke-width="3"')}${image(p, X + 10, 1360, 290, 290)}</g>`; });
    s += badge(B, 910, 960, t, 2.6, C.gold, C.ink) + tag(T, 320, 860, t, 3.2, -5);
    s += footer(t, 3.8, x.foot, { bg: C.ink, fg: C.cream, y: 1730 });
    return s;
  } };
};
// 4. Tight 2×2 grid with a tilted headline band through the middle.
L.grid = async (bufs, x) => {
  const P = await prepHead(x.head, HEAD_W.grid, 80, 112), B = await prepSticker(x.sticker, 115), T = await prepTag(x.tag, 440);
  const ps = await pics(bufs, 535, 640), cells = [[0, 100], [545, 100], [0, 1010], [545, 1010]];
  const bh = Math.round(P.sa + P.sb + 70), by = 875 - bh / 2;
  return { dur: 8, frame: t => {
    let s = `<rect width="${W}" height="${H}" fill="${C.ink}"/>`;
    ps.forEach((p, i) => { const a = .1 + i * .25, k = out3(prog(t, a, a + .6)), [X, Y] = cells[i]; s += `<g opacity="${k.toFixed(3)}" transform="${scaleAt(X + 267, Y + 320, .85 + .15 * k)}">${image(p, X, Y, 535, 640)}</g>`; });
    const bw = inout(prog(t, 1.1, 1.8));
    s += `<g transform="rotate(-3 540 875)"><rect x="${(-40 + (1 - bw) * -1200).toFixed(1)}" y="${by}" width="1160" height="${bh}" fill="${C.gold}"/>`;
    s += head(P, 540, by + P.sa * .95 + 10, t, 1.6, { anchor: 'middle', ca: C.ox, cb: C.ink }) + '</g>';
    s += `<g opacity="${fadeIn(t, 2)}">${hodMark(850, 80, .9, C.cream)}</g>`;
    s += badge(B, 880, 1500, t, 2.6, C.pink, C.ink, 10) + tag(T, 300, 1560, t, 3.1, -5);
    s += footer(t, 3.6, x.foot, { bg: C.pink, y: 1740 });
    return s;
  } };
};
// 5. Photo-booth strip: four frames flash in one by one.
L.booth = async (bufs, x) => {
  const P = await prepHead(x.head, HEAD_W.booth, 96, 120), B = await prepSticker(x.sticker, 120), T = await prepTag(x.tag, 400);
  const ps = await pics(bufs, 380, 270);
  return { dur: 9, frame: t => {
    const e = back(prog(t, .5, 1.3));
    let s = `<rect width="${W}" height="${H}" fill="${C.pink}"/><circle cx="540" cy="1000" r="520" fill="#ffb3f0"/>`;
    s += head(P, 540, 170, t, .1, { anchor: 'middle', ca: C.ox, cb: C.ink });
    s += `<g transform="translate(0 ${((1 - e) * 1500).toFixed(1)}) rotate(4 540 1020)">${rr(338, 398, 424, 1290, 8, '#000', 'opacity=".25"')}${rr(330, 390, 420, 1290, 8, '#fff')}`;
    ps.forEach((p, i) => {
      const a = 1.4 + i * .8, on = t >= a, fl = 1 - prog(t, a, a + .35);
      s += rr(350, 410 + i * 300, 380, 270, 2, '#222');
      if (on) s += image(p, 350, 410 + i * 300, 380, 270) + (fl > 0 ? `<rect x="350" y="${410 + i * 300}" width="380" height="270" fill="#fff" opacity="${fl.toFixed(3)}"/>` : '');
    });
    s += text('HOD PHOTO BOOTH', 540, 1648, { font: F.mono, size: 24, weight: 700, fill: C.ink, anchor: 'middle', spacing: 3 }) + '</g>';
    s += badge(B, 190, 820, t, 4.8, C.gold, C.ink, -12) + `<g transform="${scaleAt(900, 640, pop(t, 5.2))}">${star(900, 640, 64, C.ink, Math.min(t, 6) * .5)}</g>`;
    s += tag(T, 830, 1430, t, 5.5, 6, C.ink, C.cream) + `<g opacity="${fadeIn(t, 5.8)}">${hodMark(60, 1660, 1, C.ink)}</g>`;
    s += footer(t, 6.1, x.foot, { bg: C.ink, fg: C.cream, y: 1740 });
    return s;
  } };
};
// 6. Torn-paper collage with tape.
function tornPoly(x, y, w, h, r, j) {
  const pts = [], n = 18;
  for (let i = 0; i < n; i++) pts.push([x + w * i / n, y + (r() - .5) * j]);
  for (let i = 0; i < n; i++) pts.push([x + w + (r() - .5) * j, y + h * i / n]);
  for (let i = n; i > 0; i--) pts.push([x + w * i / n, y + h + (r() - .5) * j]);
  for (let i = n; i > 0; i--) pts.push([x + (r() - .5) * j, y + h * i / n]);
  return pts.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ');
}
L.torn = async (bufs, x) => {
  const P = await prepHead(x.head, HEAD_W.torn, 100, 124), B = await prepSticker(x.sticker, 120), T = await prepTag(x.tag, 440);
  const box = [[60, 380, 500, 600, -4], [520, 520, 500, 600, 5], [70, 1010, 500, 560, 3], [500, 1060, 520, 540, -6]];
  const ps = await Promise.all(bufs.slice(0, 4).map((b, i) => K.img(b, box[i][2], box[i][3], { position: 'north' })));
  const r = K.rnd(7), polys = box.map(([X, Y, w, h]) => ({ paper: tornPoly(X - 16, Y - 16, w + 32, h + 32, r, 14), cut: tornPoly(X, Y, w, h, r, 10) }));
  return { dur: 9, frame: t => {
    let s = `<rect width="${W}" height="${H}" fill="#efe6d4"/><defs>${polys.map((p, i) => `<clipPath id="tc${i}"><polygon points="${p.cut}"/></clipPath>`).join('')}</defs>`;
    s += head(P, 80, 170, t, .1, { ca: C.red, cb: C.ink });
    box.forEach(([X, Y, w, h, rot], i) => {
      const a = .5 + i * .45, k = out3(prog(t, a, a + .7)), dx = (1 - k) * (i % 2 ? 1300 : -1300);
      s += `<g transform="translate(${dx.toFixed(1)} 0) rotate(${rot} ${X + w / 2} ${Y + h / 2})"><polygon points="${polys[i].paper}" fill="#fffaf0" stroke="#d8cdb6" stroke-width="2"/>`
        + `<g clip-path="url(#tc${i})">${image(ps[i], X, Y, w, h)}</g><rect x="${X + w / 2 - 80}" y="${Y - 34}" width="160" height="50" fill="${C.honey}" opacity=".75" transform="rotate(${i % 2 ? 6 : -6} ${X + w / 2} ${Y - 9})"/></g>`;
    });
    s += badge(B, 880, 990, t, 2.8, C.red, C.cream, 8) + tag(T, 320, 1640, t, 3.4, -5, C.ink, C.cream);
    s += `<g opacity="${fadeIn(t, 3.9)}">${hodMark(790, 1660, 1.05, C.ox)}</g>` + footer(t, 4.4, x.foot, { bg: C.ox, fg: C.cream, y: 1745 });
    return s;
  } };
};
// 7. Full-screen photos with white flash cuts.
L.flash = async (bufs, x) => {
  const P = await prepHead(x.head, HEAD_W.flash, 100, 130), B = await prepSticker(x.sticker, 120), T = await prepTag(x.tag, 480);
  const ps = await Promise.all(bufs.slice(0, 4).map(b => K.img(b, W, H, { position: 'attention' }))), seg = 2;
  return { dur: 9, frame: t => {
    const i = Math.min(ps.length - 1, Math.floor(t / seg)), lt = t - i * seg, z = 1 + .07 * clamp(lt / seg);
    let s = `<rect width="${W}" height="${H}" fill="#000"/><g transform="${scaleAt(540, 960, z)}">${image(ps[i], 0, 0, W, H)}</g>`;
    if (i > 0 && lt < .3) s += `<rect width="${W}" height="${H}" fill="#fff" opacity="${(1 - lt / .3).toFixed(3)}"/>`;
    s += U.topShade(420, .55) + U.shade(1050, H, .9);
    s += text(`0${i + 1} / 0${ps.length}`, 80, 140, { font: F.mono, size: 34, weight: 700, fill: C.cream, spacing: 3 }) + `<g opacity="${fadeIn(t, .3)}">${hodMark(800, 140, .9, C.gold)}</g>`;
    s += badge(B, 860, 360, t, 1.2, C.pink, C.ink) + tag(T, 330, 1200, t, 2.2, -4);
    s += head(P, 80, 1390, t, .4) + footer(t, 2.8, x.foot);
    return s;
  } };
};
// 8. Phone camera roll: grid, then each photo opens full screen.
L.camera = async (bufs, x) => {
  const P = await prepHead(x.head, HEAD_W.camera, 92, 116), B = await prepSticker(x.sticker, 110), T = await prepTag(x.tag, 420);
  const th = await pics(bufs, 300, 300), full = await pics(bufs, 650, 1100);
  const cells = [[225, 480], [545, 480], [225, 800], [545, 800]];
  return { dur: 9, frame: t => {
    let s = U.grad('cg', '#0d0a0c', C.wine) + head(P, 540, 150, t, .1, { anchor: 'middle' });
    const e = back(prog(t, .3, 1.1));
    s += `<g transform="translate(0 ${((1 - e) * 1400).toFixed(1)})">${rr(190, 330, 700, 1300, 70, '#000', 'stroke="#3a2a2e" stroke-width="6"')}${rr(215, 355, 650, 1250, 50, '#151012')}${rr(470, 372, 140, 26, 13, '#000')}`;
    s += text('Recents', 245, 445, { font: F.sans, size: 38, weight: 700, fill: C.cream }) + text('HOD · Koramangala', 835, 445, { font: F.sans, size: 22, weight: 700, fill: C.honey, anchor: 'end' });
    th.forEach((p, i) => { const [X, Y] = cells[i]; s += `<g opacity="${fadeIn(t, .9 + i * .15).toFixed(3)}">${image(p, X, Y, 310, 310)}</g>`; });
    const k = Math.floor((t - 2.4) / 1.5);
    if (t >= 2.4 && k < full.length) {
      const lt = t - 2.4 - k * 1.5, o = out3(prog(lt, 0, .35)), [X, Y] = cells[k];
      const x0 = X + (215 - X) * o, y0 = Y + (470 - Y) * o, w = 310 + (650 - 310) * o, h = 310 + (1110 - 310) * o;
      s += `<circle cx="${X + 155}" cy="${Y + 155}" r="${(30 + lt * 120).toFixed(1)}" fill="#fff" opacity="${(.5 * (1 - prog(lt, 0, .4))).toFixed(3)}"/>`;
      s += `<svg x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" viewBox="0 0 650 1100" preserveAspectRatio="xMidYMid slice">${image(full[k], 0, 0, 650, 1100)}</svg>`;
      s += `<g opacity="${o.toFixed(3)}">${text('♥', 800, 1540, { font: F.sans, size: 54, fill: C.pink, anchor: 'middle' })}</g>`;
    }
    s += '</g>' + badge(B, 930, 1460, t, 3.2, C.pink, C.ink) + tag(T, 250, 1560, t, 3.8, -6);
    s += footer(t, 4.4, x.foot, { bg: C.cream, y: 1730 });
    return s;
  } };
};

/** Story fields: clubLayout, clubHead, clubSticker, clubTag, clubFooter (older Stories: variant only). */
function choice(story) {
  const legacy = story.clubLayout == null;
  let h = at(HEADS, legacy ? (story.variant || 0) % 4 : story.clubHead);
  const own = typeof story.title === 'string' && story.title.trim() && story.title !== 'CLUB PHOTOS' && story.title.toUpperCase() !== (h[0] + ' ' + h[1]).toUpperCase();
  if (own) h = ['', story.title.trim().toUpperCase().slice(0, 40)];
  return { layout: LAYOUTS.includes(story.clubLayout) ? story.clubLayout : 'polaroids', head: h,
    sticker: at(STICKERS, legacy ? 0 : story.clubSticker), tag: at(TAGS, legacy ? 0 : story.clubTag), foot: at(FOOTERS, legacy ? 0 : story.clubFooter) };
}
async function club(story, d) {
  const x = choice(story);
  return L[x.layout](d.a.photos, x);
}
const headline = (i) => { const h = at(HEADS, i); return (h[0] + ' ' + h[1]).toUpperCase(); };
module.exports = { club, choice, headline, LAYOUTS, HEADS, STICKERS, TAGS, FOOTERS, HEAD_W, prepHead, measure, fitText };
