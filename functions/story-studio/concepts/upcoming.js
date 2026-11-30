'use strict';
// "UPCOMING EVENTS": today until Sunday, real published posters shown whole (owner, 28 Nov 2026).
// The format changes every day (side by side, flipbook loop, fanned cards, countdown, strips).
const K = require('./kit');
const U = require('./ui');
const { C, F, W, H, text, image, fit, prog, out3, inout, clamp } = K;
const { rr, pop, fadeIn, scaleAt, wrap } = U;
const Y = '#ffc900';

const FORMATS = ['side-by-side', 'flipbook', 'fan', 'countdown', 'strips'];
const STILL = new Set(['side-by-side', 'fan', 'strips']);
const isStill = f => STILL.has(f);
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const when = (e, today) => { const n = days(today, e.date); return n === 0 ? 'TONIGHT' : n === 1 ? 'TOMORROW' : e.info.wd + ' ' + e.info.n + ' ' + e.info.mon; };

async function prep(d, w, h) {
  return Promise.all(d.a.week.map(async e => ({ ...e, info: U.eventInfo(e, d.date), pic: e.poster ? await K.img(e.poster, w, h, { fit: 'inside' }) : null })));
}
const blank = (x, y, w, h, e) => `${rr(x, y, w, h, 0, C.ox)}${text(e.info.wd, x + w / 2, y + h / 2, { font: F.anton, size: Math.min(120, w / 3), fill: C.gold, anchor: 'middle' })}`;
const poster = (e, x, y, w, h) => e.pic ? image(e.pic, Math.round(x + (w - e.pic.w) / 2), Math.round(y + (h - e.pic.h) / 2), e.pic.w, e.pic.h) : blank(x, y, w, h, e);
const head = (fg = '#fff', acc = Y, y = 230) => `${text('UPCOMING', 540, y, { font: F.anton, size: 170, fill: fg, anchor: 'middle', spacing: 8 })}${text('EVENTS', 540, y + 150, { font: F.anton, size: 150, fill: acc, anchor: 'middle', spacing: 24 })}`;
const foot = (fill = '#fff') => text('Guest list & tables · hodclub.in', 540, 1850, { font: F.sans, size: 36, weight: 700, fill, anchor: 'middle' });

// Still: posters side by side in an adaptive grid.
async function sideBySide(d) {
  const n = d.a.week.length, cols = n === 1 ? 1 : n <= 4 ? 2 : 3, rows = Math.ceil(n / cols), gap = 30;
  const cw = Math.floor((W - 120 - (cols - 1) * gap) / cols), ch = Math.min(Math.round(cw * 1.25), Math.floor((1300 - (rows - 1) * 90) / rows) - 70);
  const list = await prep(d, cw, ch);
  let s = `<rect width="${W}" height="${H}" fill="${C.ink}"/><rect y="0" width="${W}" height="440" fill="${C.pink}"/>${head(C.ink, '#fff')}`;
  const top = 500 + Math.max(0, (1300 - rows * (ch + 90)) / 2);
  list.forEach((e, i) => {
    const r = Math.floor(i / cols), inRow = Math.min(cols, n - r * cols), x0 = (W - (inRow * cw + (inRow - 1) * gap)) / 2;
    const x = x0 + (i % cols) * (cw + gap), y = top + r * (ch + 90);
    s += `${rr(x, y, cw, 60, 0, Y)}${text(when(e, d.date), x + cw / 2, y + 45, { font: F.anton, size: Math.min(40, fit(when(e, d.date), cw - 20, 40, .55)), fill: C.ink, anchor: 'middle', spacing: 2 })}`;
    s += `${rr(x, y + 60, cw, ch, 0, '#000')}${poster(e, x, y + 60, cw, ch)}`;
  });
  return { dur: 1, still: true, frame: () => s + foot(C.pink) };
}
// Video: GIF-style loop, posters snap one after another with a stamp, three times round.
async function flipbook(d) {
  const list = await prep(d, 860, 1075), n = list.length, seg = .85, loops = n <= 2 ? 4 : n <= 4 ? 3 : 2, dur = Math.max(5, Math.min(12, n * seg * loops + .6));
  const frame = t => {
    const k = Math.floor(Math.max(0, t - .3) / seg) % n, local = (Math.max(0, t - .3) % seg) / seg, e = list[k];
    const bgc = [C.pink, Y, '#7ee0ff', '#b8ff6e'][k % 4];
    let s = `<rect width="${W}" height="${H}" fill="${bgc}"/>${text('UPCOMING EVENTS', 540, 200, { font: F.anton, size: 110, fill: C.ink, anchor: 'middle', spacing: 4 })}`;
    const sc = 1 + .06 * (1 - out3(clamp(local * 3)));
    s += `<g transform="${scaleAt(540, 900, sc)}">${rr(98, 318, 884, 1099, 0, '#000')}${poster(e, 110, 330, 860, 1075)}</g>`;
    s += `<g transform="rotate(-6 540 1560)">${rr(200, 1490, 680, 130, 14, C.ink)}${text(when(e, d.date), 540, 1580, { font: F.anton, size: fit(when(e, d.date), 620, 92, .5), fill: bgc, anchor: 'middle', spacing: 4 })}</g>`;
    s += list.map((_, i) => `<circle cx="${540 - (n - 1) * 24 + i * 48}" cy="1700" r="${i === k ? 14 : 9}" fill="${i === k ? C.ink : '#00000055'}"/>`).join('');
    return s + foot(C.ink);
  };
  return { dur, frame };
}
// Still: cards fanned like a hand, earliest on top.
async function fan(d) {
  const n = d.a.week.length, cw = n <= 4 ? 440 : 380, ch = Math.round(cw * 1.25), list = await prep(d, cw, ch);
  const spread = Math.min(36, 14 * (n - 1)), cx = 540, py = 1900;
  let s = `<defs><radialGradient id="fg" cx=".5" cy=".55" r=".7"><stop offset="0" stop-color="${C.ox}"/><stop offset="1" stop-color="${C.night}"/></radialGradient></defs><rect width="${W}" height="${H}" fill="url(#fg)"/>`;
  s += `${text('Upcoming', 540, 230, { font: F.script, size: 170, weight: 700, fill: C.pink, anchor: 'middle' })}${text('EVENTS AT HOD', 540, 350, { font: F.anton, size: 96, fill: C.cream, anchor: 'middle', spacing: 10 })}`;
  const order = list.map((e, i) => i).reverse();
  for (const i of order) {
    const e = list[i], f = n === 1 ? 0 : i / (n - 1) - .5, a = f * spread, x = cx - cw / 2 + f * Math.min(520, 250 * (n - 1)), y = 560 + Math.abs(f) * 60;
    s += `<g transform="rotate(${a.toFixed(2)} ${cx} ${py})">${rr(x - 14, y - 14, cw + 28, ch + 28, 16, '#fbf6ec')}${rr(x, y, cw, ch, 0, '#000')}${poster(e, x, y, cw, ch)}`;
    // Day sticker on the right edge, the part of each card the fan never covers.
    const lab = when(e, d.date), lw = Math.min(cw - 40, 40 + lab.length * 26);
    s += `<g transform="rotate(8 ${x + cw - lw / 2} ${y - 10})">${rr(x + cw - lw + 20, y - 50, lw, 74, 37, i === 0 ? C.pink : Y, 'stroke="#000" stroke-width="4"')}${text(lab, x + cw - lw / 2 + 20, y + 2, { font: F.anton, size: 44, fill: C.ink, anchor: 'middle', spacing: 2 })}</g></g>`;
  }
  return { dur: 1, still: true, frame: () => s + foot(C.honey) };
}
// Video: TONIGHT → TOMORROW → … each poster slides in under its countdown label, then all together.
async function countdown(d) {
  const list = await prep(d, 820, 1025), n = list.length, seg = 1.7, end = .6 + n * seg, dur = Math.min(14, end + 2.2);
  const thumbs = await prep(d, Math.min(300, Math.floor((W - 120 - (n - 1) * 20) / Math.min(n, 4))), 400);
  const frame = t => {
    let s = `<rect width="${W}" height="${H}" fill="#0b0b0f"/>`;
    if (t < end) {
      const k = Math.min(n - 1, Math.floor(Math.max(0, t - .6) / seg)), lt = Math.max(0, t - .6 - k * seg), e = list[k];
      s += text('UPCOMING EVENTS', 540, 170, { font: F.mono, size: 40, weight: 700, fill: '#888', anchor: 'middle', spacing: 8 });
      const lab = when(e, d.date), li = out3(clamp(lt / .4));
      s += `<g opacity="${li.toFixed(3)}" transform="translate(${((1 - li) * -200).toFixed(1)} 0)">${text(lab, 540, 330, { font: F.anton, size: fit(lab, 960, 170, .5), fill: k === 0 ? C.pink : Y, anchor: 'middle', spacing: 4 })}</g>`;
      const pi = out3(clamp((lt - .15) / .5)), po = inout(clamp((lt - seg + .3) / .3));
      s += `<g transform="translate(${((1 - pi) * 1100 - po * 1100).toFixed(1)} 0)">${poster(e, 130, 420, 820, 1025)}</g>`;
      s += `<g opacity="${fadeIn(lt, .4)}">${text(e.info.artist, 540, 1560, { font: F.serif, size: fit(e.info.artist, 940, 70, .5), weight: 700, fill: C.cream, anchor: 'middle' })}</g>`;
    } else {
      const a = t - end, cols = Math.min(n, 4), tw = thumbs[0].pic?.w || 300, rows = Math.ceil(n / cols);
      s += `<g opacity="${fadeIn(a, 0)}">${head('#fff', C.pink, 300)}</g>`;
      thumbs.forEach((e, i) => {
        const r = Math.floor(i / cols), inRow = Math.min(cols, n - r * cols), x0 = (W - (inRow * tw + (inRow - 1) * 20)) / 2, x = x0 + (i % cols) * (tw + 20), y = 560 + r * 520 + (rows === 1 ? 200 : 0);
        s += `<g transform="${scaleAt(x + tw / 2, y + 200, pop(a, .2 + i * .12))}">${poster(e, x, y, tw, 400)}${text(when(e, d.date), x + tw / 2, y + 460, { font: F.anton, size: fit(when(e, d.date), tw, 40, .55), fill: Y, anchor: 'middle', spacing: 2 })}</g>`;
      });
    }
    return s + foot('#fff');
  };
  return { dur, frame };
}
// Still: one bold strip per night (date block · poster · artist).
async function strips(d) {
  const n = d.a.week.length, sh = Math.min(n <= 2 ? 600 : 420, Math.floor(1340 / n) - 20), pw = Math.round(sh * .8), list = await prep(d, pw, sh);
  let s = `<rect width="${W}" height="${H}" fill="#f4f4f0"/>${text('UPCOMING', 60, 220, { font: F.anton, size: 150, fill: C.ink, spacing: 4 })}${text('EVENTS', 60, 360, { font: F.anton, size: 150, fill: C.pink, spacing: 4, extra: 'stroke="#000" stroke-width="5" paint-order="stroke"' })}`;
  const top = 430 + Math.max(0, (1340 - n * (sh + 20)) / 2);
  list.forEach((e, i) => {
    const y = top + i * (sh + 20), bc = [C.pink, Y, '#90e0ff', '#b8ff6e'][i % 4];
    s += `${rr(60, y, 960, sh, 0, bc, 'stroke="#000" stroke-width="4"')}${rr(60, y, 220, sh, 0, C.ink)}`;
    s += text(days(d.date, e.date) === 0 ? 'TONIGHT' : e.info.wd, 170, y + sh / 2 - (days(d.date, e.date) === 0 ? -14 : 6), { font: F.anton, size: days(d.date, e.date) === 0 ? 46 : Math.min(80, sh / 3), fill: bc, anchor: 'middle', spacing: 2 });
    if (days(d.date, e.date) !== 0) s += text(e.info.n + ' ' + e.info.mon, 170, y + sh / 2 + 56, { font: F.mono, size: 30, weight: 700, fill: '#fff', anchor: 'middle' });
    s += `${rr(300, y, pw, sh, 0, '#000')}${poster(e, 300, y, pw, sh)}`;
    const tx = 300 + pw + 30, tw = 1000 - tx, al = wrap(e.info.artist, Math.max(8, Math.floor(tw / 30))).slice(0, 2);
    al.forEach((l, k) => { s += text(l, tx, y + sh / 2 - (al.length - 1) * 30 + k * 60 + (e.info.theme ? -10 : 10), { font: F.anton, size: fit(l, tw, 54, .5), fill: C.ink, spacing: 1 }); });
    if (e.info.theme) s += text(e.info.theme, tx, y + sh / 2 + (al.length - 1) * 30 + 60, { font: F.serif, size: fit(e.info.theme, tw, 36, .5), weight: 700, fill: C.ink, extra: 'font-style="italic"' });
  });
  return { dur: 1, still: true, frame: () => s + `${rr(60, 1790, 960, 90, 0, C.ink)}${text('Guest list & tables · hodclub.in', 540, 1850, { font: F.sans, size: 36, weight: 700, fill: '#fff', anchor: 'middle' })}` };
}
const DRAW = { 'side-by-side': sideBySide, flipbook, fan, countdown, strips };
async function upcoming(story, d) { return (DRAW[story.upcomingFormat] || sideBySide)(d); }
module.exports = { upcoming, FORMATS, isStill };
