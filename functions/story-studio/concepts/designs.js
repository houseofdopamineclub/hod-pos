'use strict';
// Approved core concept Stories (owner-approved samples, made data-driven).
// Each design: async (story, d) => { dur, frame(t) => svg, base?, audio? }
// d = { date, dp, ev, a } where a holds already-downloaded media buffers.
const sharp = require('sharp');
const K = require('./kit');
const U = require('./ui');
const { C, F, W, H, prog, out3, back, inout, clamp, text, image, words, hodMark, fit } = K;
const { rr, pill, pop, fadeIn, scaleAt, shade, topShade, star, sparkle, footer, wrap } = U;

/** Full poster, never cropped: fitted over a blurred fill of itself. */
async function posterStill(buf) {
  const bgBuf = await sharp(buf).rotate().resize(W, H, { fit: 'cover' }).blur(30).modulate({ brightness: .5 }).toBuffer();
  const fg = await sharp(buf).rotate().resize(W - 60, H - 120, { fit: 'inside' }).toBuffer();
  const m = await sharp(fg).metadata();
  return sharp(bgBuf).composite([{ input: fg, left: Math.round((W - m.width) / 2), top: Math.round((H - m.height) / 2) }]).jpeg({ quality: 92 }).toBuffer();
}

// ---------------------------------------------------------------- 6-second animated poster (calm motion, full sharpness)
// Motions rotate daily: slow zoom / gentle pan / glow pulse / slide-in reveal. Never shake.
const POSTER_MOTIONS = ['zoom', 'pan', 'glow', 'reveal'];
async function poster(story, d) {
  const { ev } = d;
  const label = ev.tonight ? 'TONIGHT' : 'THIS ' + ev.wd;
  const motion = POSTER_MOTIONS.includes(story.posterMotion) ? story.posterMotion : 'zoom';
  const frame = t => {
    const s1 = pop(t, 1.8);
    let s = '';
    if (motion === 'glow') {
      const g = (.18 + .14 * Math.sin(t * 2.1)).toFixed(3);
      s += `<defs><radialGradient id="gl" cx=".5" cy=".5" r=".6"><stop offset=".55" stop-color="${C.pink}" stop-opacity="0"/><stop offset="1" stop-color="${C.pink}" stop-opacity="${g}"/></radialGradient></defs><rect width="${W}" height="${H}" fill="url(#gl)"/>`;
    } else if (motion === 'reveal') {
      const r = inout(prog(t, .1, 1.3));
      s += `<rect x="${(r * W).toFixed(1)}" y="0" width="${W}" height="${H}" fill="${C.ink}"/><rect x="${(r * W - 18).toFixed(1)}" y="0" width="18" height="${H}" fill="${C.pink}" opacity="${(1 - prog(t, 1.2, 1.5)).toFixed(2)}"/>`;
    } else {
      const sw = prog(t, .6, 2.6), sx = -700 + sw * 2600;
      s += `<defs><linearGradient id="sweep" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".18"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><g transform="rotate(18 540 960)"><rect x="${sx}" y="-600" width="380" height="3200" fill="url(#sweep)"/></g>`;
    }
    s += `<g transform="${scaleAt(170, 960, s1)} rotate(-9 170 960)">${rr(20, 880, 300, 160, 18, C.pink)}${text(label, 170, 950, { font: F.anton, size: fit(label, 270, 62, .5), fill: C.ink, anchor: 'middle', spacing: 2 })}${text('guest list open', 170, 1010, { font: F.script, size: 44, fill: C.ink, anchor: 'middle', weight: 700 })}</g>`;
    return s;
  };
  return { dur: 6, frame, base: { imageBuf: await posterStill(d.a.poster), motion } };
}

// ---------------------------------------------------------------- venue footage, original audio
const VENUE_LINES = { 'AFTER DARK.': 'Koramangala,', 'TURN IT UP.': 'Tonight we', 'HEAR IT LOUD.': 'Live at HOD,', 'ONE MORE SONG.': 'Always,', 'THE NIGHT IS YOURS.': 'Koramangala,' };
// 10-12 s reel (owner, 30 Nov 2026): flash + punch on every cut, headline → ticker → end card, graded footage.
async function venue(story, d) {
  const { ev, a } = d, head = String(story.title || 'AFTER DARK.').toUpperCase(), pre = story.kicker || VENUE_LINES[head] || 'Koramangala,';
  const dur = Math.max(4, Math.min(12, a.video.len));
  const cuts = (a.video.cuts || []).filter(c => c > .3 && c < dur - .3);
  // An edited body replaces the theme line (event name, date and artist stay fixed).
  const sub = d.edits?.body ? d.edits.body.slice(0, 60) : ev.theme;
  const endAt = Math.max(dur * .55, dur - 3.8), when = ev.tonight ? 'TONIGHT' : ev.label;
  const full = `${when}  ·  LIVE AT HOD  ·  ${ev.artist.toUpperCase()}`, tick = full.length <= 44 ? full : `${when}  ·  LIVE AT HOD`;
  const frame = t => {
    const bar = 150 * (1 - inout(prog(t, 0, .9)));
    const hit = cuts.reduce((m, c) => Math.max(m, t >= c && t < c + .22 ? 1 - (t - c) / .22 : 0), 0);
    const hOut = inout(prog(t, endAt - .45, endAt)), endIn = out3(prog(t, endAt, endAt + .6));
    let s = `${topShade(760, .6)}${shade(1100, H, .9)}<rect width="${W}" height="${bar}" fill="#000"/><rect y="${H - bar}" width="${W}" height="${bar}" fill="#000"/>`;
    // Opening headline, pushed up and away before the end card.
    s += `<g opacity="${(1 - hOut).toFixed(3)}" transform="translate(0 ${(-120 * hOut).toFixed(1)})">`
      + `<g opacity="${fadeIn(t, .6)}" transform="translate(${(1 - fadeIn(t, .6)) * -60} 0)">${text(pre, 80, 330, { font: F.script, size: 130, weight: 700, fill: C.gold })}</g>`
      + `<g transform="${scaleAt(80, 470, 1 + .05 * hit)}">${words(head, 80, 500, t, 1.1, { size: fit(head, 920, 190, .5), spacing: 3 })}</g></g>`;
    // Mid ticker: date + live tag, slides in once the headline has landed.
    const tk = fadeIn(t, 2.2) * (1 - endIn);
    if (tk > .001) s += `<g opacity="${tk.toFixed(3)}" transform="translate(${((1 - fadeIn(t, 2.2)) * 80).toFixed(1)} 0)">${rr(80, 1560, 920, 92, 46, C.gold)}`
      + `<circle cx="134" cy="1606" r="13" fill="${C.red}" opacity="${(.4 + .6 * Math.abs(Math.sin(t * 4))).toFixed(2)}"/>`
      + `${text(tick, 168, 1620, { font: F.mono, size: fit(tick, 800, 34, .64, 20), weight: 700, fill: C.ink, spacing: 1 })}</g>`;
    // End card: darker grade, artist, theme, date, guest list.
    if (endIn > .001) {
      s += `<rect width="${W}" height="${H}" fill="#000" opacity="${(.38 * endIn).toFixed(3)}"/>`;
      s += `<g opacity="${endIn.toFixed(3)}">${text(when, 540, 760, { font: F.mono, size: 44, weight: 700, fill: C.honey, anchor: 'middle', spacing: 6 })}</g>`;
      s += words(ev.artist.toUpperCase(), 540, 920, t, endAt + .15, { size: fit(ev.artist, 940, 140, .52), spacing: 2, anchor: 'middle' });
      if (sub) s += `<g opacity="${fadeIn(t, endAt + .6)}">${text(sub, 540, 1030, { font: F.script, size: fit(sub, 900, 96, .45), weight: 700, fill: C.gold, anchor: 'middle' })}</g>`;
      s += `<g opacity="${fadeIn(t, endAt + .9)}">${rr(390, 1110, 300, 4, 2, C.pink)}${text('LIVE AT HOD · KORAMANGALA', 540, 1190, { font: F.mono, size: 30, weight: 700, fill: C.cream, anchor: 'middle', spacing: 4 })}</g>`;
      s += footer(t, endAt + 1.1);
    }
    s += hodMark(850, 150, .9, C.cream);
    if (hit > 0) s += `<rect width="${W}" height="${H}" fill="#fff" opacity="${(.32 * hit * hit).toFixed(3)}"/>`;
    return s;
  };
  return { dur, frame, base: { video: a.video.path, start: a.video.start, grade: 'eq=contrast=1.08:saturation=1.18:gamma=0.97,vignette=PI/5' }, audio: true, uses: ['title', 'body'] };
}

// ---------------------------------------------------------------- club photos + stickers
const CLUB_HEADS = [['Same crew.', 'NEW NIGHT.'], ['Your people,', 'OUR FLOOR.'], ['Proof of', 'GOOD TIMES.'], ['Weekend', 'EVIDENCE.']];
// 8 rotating layouts live in club.js.
const club = async (story, d) => ({ ...(await require('./club').club(story, d)), uses: ['title'] }); // club.js draws an edited title itself

// ---------------------------------------------------------------- weekly lineup (style rotates week to week)
async function weeklyCommon(d, w, h) {
  return Promise.all(d.a.week.map(async e => ({ ...e, info: U.eventInfo(e, d.date), pic: e.poster ? await K.img(e.poster, w, h, { position: 'north' }) : null })));
}
const weekHead = (t, d) => `${words('THE WEEK', 80, 250, t, .3, { size: 160, spacing: 4 })}<g opacity="${fadeIn(t, .9)}">${text('at HOD', 690, 250, { font: F.script, size: 110, weight: 700, fill: C.gold })}${text(d.weekLabel + '  ·  KORAMANGALA', 84, 340, { font: F.mono, size: 34, weight: 700, fill: C.honey, spacing: 2 })}</g>`;
const noPic = (x, y, w, h, e) => `${rr(x, y, w, h, 0, C.ox)}${text(e.info.wd, x + w / 2, y + h / 2, { font: F.anton, size: 90, fill: C.gold, anchor: 'middle' })}`;
async function weeklyFilm(story, d) {
  const list = await weeklyCommon(d, 470, 590);
  const FH = 680, top0 = 520, total = FH * list.length, dur = Math.max(7, Math.min(12.5, 3 + list.length * 1.6));
  const frame = t => {
    const off = inout(prog(t, 1.6, dur - 1.5)) * Math.max(0, total - (1650 - top0));
    const intro = (1 - out3(prog(t, 0, 1.2))) * 900;
    let s = `<rect width="${W}" height="${H}" fill="#0d0a0c"/><g transform="translate(0 ${intro})"><rect x="70" y="0" width="560" height="${H}" fill="#050405"/>`;
    for (let k = 0; k < 40; k++) { const y = ((k * 70 - off) % (H + 70) + H + 70) % (H + 70) - 35; s += rr(88, y, 28, 40, 6, '#2a2326') + rr(584, y, 28, 40, 6, '#2a2326'); }
    list.forEach((l, i) => {
      const y = top0 + i * FH - off; if (y < -FH || y > H) return;
      const focus = clamp(1 - Math.abs((y - 760) / 700));
      s += l.pic ? image(l.pic, 115, y, 470, 590) : noPic(115, y, 470, 590, l);
      s += `<g opacity="${(.35 + .65 * focus).toFixed(2)}" transform="translate(${(1 - focus) * 30} 0)">${text(l.info.wd + ' ' + l.info.n, 670, y + 120, { font: F.anton, size: 92, fill: focus > .6 ? C.gold : C.cream, spacing: 2 })}${wrap(l.info.artist, 14).slice(0, 2).map((ln, k) => text(ln, 670, y + 200 + k * 56, { font: F.serif, size: 48, weight: 700, fill: C.cream })).join('')}${l.info.theme ? text(l.info.theme, 670, y + 320, { font: F.script, size: fit(l.info.theme, 380, 50, .45), weight: 700, fill: C.pink }) : ''}</g>`;
    });
    s += `</g><rect width="${W}" height="420" fill="#0d0a0c"/>${weekHead(t, d)}<rect y="1680" width="${W}" height="240" fill="#0d0a0c"/>${footer(t, 1.4)}`;
    return s;
  };
  return { dur, frame };
}
async function weeklyGrid(story, d) {
  const n = d.a.week.length, cols = n <= 4 ? 2 : 3, rows = Math.ceil(n / cols);
  const cw = cols === 2 ? 440 : 290, ch = Math.round(Math.min(cw * 1.25, (1200 - (rows - 1) * 30) / rows - 70));
  const list = await weeklyCommon(d, cw, ch);
  const gx = (W - (cols * cw + (cols - 1) * 30)) / 2, dur = Math.max(7, 3.5 + n * .9);
  const frame = t => {
    let s = `<rect width="${W}" height="${H}" fill="${C.night}"/><circle cx="1000" cy="1700" r="520" fill="${C.wine}"/>`;
    s += weekHead(t, d);
    const hi = Math.floor(prog(t, 2 + n * .35, dur - .5) * n * .999);
    list.forEach((l, i) => {
      const x = gx + (i % cols) * (cw + 30), y = 440 + Math.floor(i / cols) * (ch + 100), e = pop(t, .8 + i * .35, .6), on = t > 2 + n * .35 && hi === i;
      s += `<g transform="${scaleAt(x + cw / 2, y + ch / 2, e * (on ? 1.06 : 1))}">${rr(x - 8, y - 8, cw + 16, ch + 76, 18, on ? C.gold : '#2a1a20')}${l.pic ? image(l.pic, x, y, cw, ch) : noPic(x, y, cw, ch, l)}${text(l.info.wd + ' ' + l.info.n, x + cw / 2, y + ch + 52, { font: F.anton, size: 40, fill: on ? C.ink : C.cream, anchor: 'middle', spacing: 2 })}</g>`;
    });
    s += footer(t, 1.6);
    return s;
  };
  return { dur, frame };
}
async function weeklyDeck(story, d) {
  const list = await weeklyCommon(d, 640, 800), n = list.length, seg = 1.5, dur = Math.max(6, 1.6 + n * seg + 1);
  const frame = t => {
    let s = `<rect width="${W}" height="${H}" fill="#140c10"/>` + weekHead(t, d);
    const k = Math.min(n - 1, Math.max(0, Math.floor((t - 1.2) / seg)));
    for (let i = Math.max(0, k - 1); i <= Math.min(n - 1, k + 1); i++) {
      const p = inout(clamp((t - 1.2 - i * seg) / .6)), out = inout(clamp((t - 1.2 - (i + 1) * seg + .3) / .6));
      if (p <= 0 || (out >= 1 && i < n - 1)) continue;
      const l = list[i], x = 220 + (1 - p) * 900 - (i < n - 1 ? out * 1100 : 0), rot = (1 - p) * 14 - out * 10;
      s += `<g transform="rotate(${rot.toFixed(2)} ${x + 320} 900)">${rr(x - 16, 440, 672, 1000, 24, '#fbf6ec')}${l.pic ? image(l.pic, x, 456, 640, 800) : noPic(x, 456, 640, 800, l)}${text(l.info.wd + ' ' + l.info.n + ' ' + l.info.mon, x + 320, 1330, { font: F.anton, size: 64, fill: C.ink, anchor: 'middle', spacing: 3 })}${text(l.info.artist, x + 320, 1400, { font: F.serif, size: fit(l.info.artist, 600, 46, .5), weight: 700, fill: C.ox, anchor: 'middle' })}</g>`;
    }
    s += `<g>${list.map((l, i) => `<circle cx="${540 - (n - 1) * 22 + i * 44}" cy="1530" r="${i === k ? 13 : 9}" fill="${i === k ? C.gold : '#5b4a50'}"/>`).join('')}</g>${footer(t, 1.4)}`;
    return s;
  };
  return { dur, frame };
}
const WEEKLY = { 'film-strip': weeklyFilm, 'grid-pop': weeklyGrid, 'card-deck': weeklyDeck };
async function weekly(story, d) { return (WEEKLY[story.weeklyStyle] || weeklyFilm)(story, d); }

// ---------------------------------------------------------------- education over a venue photo
const BG_SETS = [[C.wine, C.ox, C.pink], ['#14061f', '#3a0f4a', C.gold], ['#0d1220', '#1f2b55', C.pink], ['#1b0a08', '#5a1622', C.honey]];
function designedBg(t, key) {
  const k = [...String(key)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % BG_SETS.length, [a, b, acc] = BG_SETS[k];
  const drift = Math.sin(t * .4) * 40;
  let s = U.grad('lbg' + k, a, b);
  s += `<circle cx="${880 + drift}" cy="380" r="420" fill="${acc}" opacity=".16"/><circle cx="${140 - drift}" cy="1580" r="520" fill="${acc}" opacity=".12"/>`;
  for (let i = 0; i < 9; i++) s += `<rect x="${-200 + i * 170}" y="0" width="2" height="${H}" fill="#fff" opacity=".04" transform="rotate(14 540 960)"/>`;
  s += `<rect width="${W}" height="${H}" fill="#000" opacity=".25"/>`;
  return s;
}
async function lesson(story, d) {
  const L = story.lesson || {}, pts = (L.points || []).slice(0, 4), photo = d.a.photos?.[0] || null;
  const frame = t => {
    // Designed fallback background when no spare venue photo is left (Story is never skipped).
    let s = photo ? `<rect width="${W}" height="${H}" fill="#000" opacity=".58"/>` : designedBg(t, story.lesson?.topic || '');
    s += `<g opacity="${fadeIn(t, .2)}">${pill(80, 190, L.tag || 'HOD 101', { size: 34, bg: C.pink })}</g>`;
    s += words(story.title || L.title || '', 80, 400, t, .5, { font: F.serif, size: fit(story.title || L.title || '', 920, 100, .5), weight: 700 });
    const script = d.edits?.body ? d.edits.body.slice(0, 40) : L.script || '';
    s += `<g opacity="${fadeIn(t, 1.2)}" transform="translate(${(1 - fadeIn(t, 1.2)) * 40} 0)">${text(script, 90, 560, { font: F.script, size: fit(script, 900, 160, .42), weight: 700, fill: C.gold })}</g>`;
    s += `<rect x="80" y="615" width="${360 * out3(prog(t, 1.5, 2.3))}" height="6" fill="${C.gold}"/>`;
    if (L.paragraph) {
      wrap(L.paragraph, 34).slice(0, 8).forEach((ln, i) => { s += `<g opacity="${fadeIn(t, 2.2 + i * .35)}">${text(ln, 80, 800 + i * 76, { font: F.serif, size: 50, fill: C.cream })}</g>`; });
    } else pts.forEach(([x1, x2], i) => {
      const st = 2.3 + i * 1.5, e = fadeIn(t, st, .6), y = 800 + i * 230;
      s += `<g opacity="${e}" transform="translate(${(1 - e) * 80} 0)"><circle cx="135" cy="${y}" r="52" fill="none" stroke="${C.gold}" stroke-width="4"/>${text('0' + (i + 1), 135, y + 17, { font: F.anton, size: 48, fill: C.gold, anchor: 'middle' })}${text(x1, 220, y - 4, { font: F.sans, size: fit(x1, 800, 42, .6), weight: 700, fill: C.cream })}${text(x2, 220, y + 56, { font: F.serif, size: fit(x2, 800, 42, .5), fill: C.honey, extra: 'font-style="italic"' })}</g>`;
    });
    if (L.fine) s += `<g opacity="${fadeIn(t, 8)}">${text(L.fine, 540, 1870, { font: F.mono, size: 24, fill: '#cfc3c8', anchor: 'middle' })}</g>`;
    s += footer(t, 8.6, L.cta || 'Come see it for yourself · hodclub.in');
    return s;
  };
  return { dur: 11.5, frame, uses: ['title', 'body'], ...(photo ? { base: { imageBuf: photo, zoom: .07, grade: 'eq=saturation=1.15' } } : {}) };
}

// ---------------------------------------------------------------- ladies' complimentary wine
async function wine(story, d) {
  const frame = t => {
    let s = `${topShade(760, .75)}${shade(1300, H, .9)}`;
    s += `<g opacity="${fadeIn(t, .3)}" transform="translate(${(1 - fadeIn(t, .3)) * -50} 0)">${text('Ladies,', 80, 300, { font: F.script, size: 170, weight: 700, fill: C.pink })}</g>`;
    s += words('THIS ONE IS', 80, 430, t, 1, { size: 100, spacing: 3 }) + words('ON US.', 80, 560, t, 1.5, { size: 140, spacing: 3, fill: C.gold });
    s += `<g opacity="${fadeIn(t, 2.6)}">${text('Complimentary wine for ladies', 80, 1520, { font: F.serif, size: 58, weight: 700, fill: C.cream })}</g>`;
    s += `<g transform="${scaleAt(220, 1620, pop(t, 3.2))}">${pill(80, 1580, 'ALL DAY', { size: 44, bg: C.gold, font: F.anton, k: .55, spacing: 4 })}</g>`;
    s += `<g opacity="${fadeIn(t, 3.8)}">${text('at HOD Koramangala', 440, 1640, { font: F.script, size: 64, weight: 700, fill: C.honey })}${text('21+ only · Please drink responsibly', 540, 1870, { font: F.mono, size: 24, fill: '#cfc3c8', anchor: 'middle' })}</g>`;
    s += `${sparkle(860, 820, 30, t, 0, '#fff')}${sparkle(200, 1000, 22, t, 1.4, '#fff')}${sparkle(930, 1200, 18, t, 2.2, C.pink)}`;
    s += footer(t, 4.4, 'hodclub.in', { bg: C.pink, y: 1740 });
    return s;
  };
  return { dur: 8, frame, base: { imageBuf: d.a.wine, zoom: .07 } };
}

// ---------------------------------------------------------------- food carousel
async function food(story, d) {
  const items = d.a.foods.slice(0, 4);
  const pics = await Promise.all(items.map(f => K.img(f.buf, 760, 960)));
  const seg = 2.2, dur = Math.max(6, Math.min(9.5, items.length * seg + 1));
  const head = d.dp.weekend ? 'This weekend’s' : 'Tonight’s';
  const frame = t => {
    let s = `<rect width="${W}" height="${H}" fill="#f4efe6"/><rect y="1350" width="${W}" height="570" fill="${C.ox}"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(head, 80, 210, { font: F.script, size: 120, weight: 700, fill: C.ox })}${text('PLATES & POURS', 80, 330, { font: F.anton, size: 110, fill: C.ink, spacing: 3 })}</g>`;
    const pos = t / seg, i0 = Math.floor(pos), f = items.length > 1 ? inout(clamp((pos - i0 - .65) / .35)) : 0;
    for (let k = -1; k <= 1; k++) {
      const idx = ((i0 + k) % items.length + items.length) % items.length, off = k - f, x = 160 + off * 820, sc = 1 - Math.min(.15, Math.abs(off) * .15);
      if (x < -800 || x > W || (items.length === 1 && k)) continue;
      s += `<g transform="${scaleAt(x + 380, 900, sc)} rotate(${(off * 4).toFixed(2)} ${x + 380} 900)">${rr(x - 14, 406, 788, 988, 36, '#fff')}<clipPath id="c${k + 1}"><rect x="${x}" y="420" width="760" height="960" rx="28"/></clipPath><g clip-path="url(#c${k + 1})">${image(pics[idx], x, 420, 760, 960)}</g></g>`;
    }
    const cur = items[(Math.round(pos - .3) % items.length + items.length) % items.length];
    if (cur.name) s += text(cur.name.toUpperCase(), 540, 1520, { font: F.anton, size: fit(cur.name, 940, 86, .5), fill: C.cream, anchor: 'middle', spacing: 2 });
    s += text('on the HOD menu', 540, cur.name ? 1600 : 1540, { font: F.script, size: 64, weight: 700, fill: C.honey, anchor: 'middle' });
    s += footer(t, .8, 'Tables · hodclub.in', { bg: C.gold });
    return s;
  };
  return { dur, frame };
}

module.exports = { poster, venue, club, weekly, lesson, wine, food, posterStill, designedBg, POSTER_MOTIONS, WEEKLY: Object.keys(WEEKLY), CLUB_HEADS, VENUE_HEADS: Object.keys(VENUE_LINES) };
