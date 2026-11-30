'use strict';
// Rotating offer creatives: ladies' complimentary drinks (7 designs), food (6 layouts)
// and the daily static poster. Copy is sarcastic, bold and classy; never "wine".
const K = require('./kit');
const U = require('./ui');
const { C, F, W, H, prog, out3, inout, clamp, text, image, words, hodMark, fit } = K;
const { rr, pill, pop, fadeIn, scaleAt, shade, topShade, sparkle, footer, wrap, barcode } = U;
const Y = '#ffc900', PAPER = '#f4f4f0';

const OFFER = 'Complimentary drinks for ladies · All day';
const FINE = '21+ only · Please drink responsibly';
const LADIES_LINES = [
  ['Ladies, your drinks', 'are on us.', 'Your ex’s aren’t.'],
  ['Free drinks.', 'Expensive taste.', 'Pick both.'],
  ['We pour.', 'You slay.', 'No bill.'],
  ['The only thing you’ll', 'pay for tonight', 'is the cab.'],
  ['Your drinks:', 'on us.', 'Your decisions: on you.'],
  ['Dress up. Show up.', 'Drink up.', 'On the house.'],
  ['Cheaper than therapy.', 'Literally free.', 'Ladies, all day.'],
  ['Bring the girls.', 'Leave the wallet.', 'We’ve got the bar.'],
];
const DRINK_DESIGNS = ['pour', 'neon', 'ticket', 'girls', 'clink', 'text', 'vip'];
const lineOf = story => LADIES_LINES[((story.lineIndex ?? 0) % LADIES_LINES.length + LADIES_LINES.length) % LADIES_LINES.length];
const fine = (t, a, fill = '#cfc3c8') => `<g opacity="${fadeIn(t, a)}">${text(FINE, 540, 1880, { font: F.mono, size: 24, fill, anchor: 'middle' })}</g>`;
const offerPill = (t, a, y = 1560, o = {}) => `<g transform="${scaleAt(540, y + 40, pop(t, a))}">${pill(540, y, OFFER, { anchor: 'middle', size: 36, bg: o.bg || C.pink, fg: o.fg || C.ink, stroke: o.stroke })}</g>`;

async function drinks(story, d) {
  const L = lineOf(story), design = DRINK_DESIGNS.includes(story.design) ? story.design : 'pour', pic = d.a.drink;
  if (design === 'pour' || design === 'clink') {
    const frame = t => {
      let s = `${topShade(900, .8)}${shade(1150, H, .92)}`;
      if (design === 'pour') {
        s += `<g opacity="${fadeIn(t, .3)}">${text('Ladies,', 80, 280, { font: F.script, size: 150, weight: 700, fill: C.pink })}</g>`;
        s += words(L[0].toUpperCase(), 80, 420, t, .8, { size: fit(L[0], 920, 96, .5), spacing: 2 }) + words(L[1].toUpperCase(), 80, 540, t, 1.3, { size: fit(L[1], 920, 120, .5), spacing: 2, fill: C.gold });
        s += `<g opacity="${fadeIn(t, 2.2)}" transform="translate(${(1 - fadeIn(t, 2.2)) * -40} 0)">${text(L[2], 80, 1420, { font: F.serif, size: fit(L[2], 920, 76, .5), weight: 700, fill: C.cream, extra: 'font-style="italic"' })}</g>`;
      } else {
        s += `<g opacity="${fadeIn(t, .2)}">${text('“', 70, 400, { font: F.serif, size: 360, weight: 700, fill: C.pink })}</g>`;
        L.forEach((ln, i) => { s += `<g opacity="${fadeIn(t, .6 + i * .6)}">${text(ln, 90, 1180 + i * 108, { font: i === 2 ? F.script : F.serif, size: fit(ln, 900, i === 2 ? 110 : 86, .48), weight: 700, fill: i === 2 ? C.gold : C.cream })}</g>`; });
      }
      s += offerPill(t, 3) + fine(t, 3.4) + `${sparkle(900, 760, 26, t, 0, '#fff')}${sparkle(980, 1040, 18, t, 1.6, C.pink)}`;
      return s + `<g opacity="${fadeIn(t, 3.6)}">${hodMark(840, 1760, .9, C.gold)}</g>`;
    };
    return { dur: 8, frame, base: { imageBuf: pic, zoom: .06 } };
  }
  if (design === 'neon') {
    const frame = t => {
      const flick = t < 1.6 ? (Math.sin(t * 40) > .2 ? 1 : .25) : .9 + .1 * Math.sin(t * 3);
      let s = `<rect width="${W}" height="${H}" fill="#07030a" opacity=".55"/><defs><filter id="nb" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="14"/></filter></defs>`;
      const neon = (str, y, size, col) => `<g opacity="${flick.toFixed(2)}"><g filter="url(#nb)">${text(str, 540, y, { font: F.anton, size, fill: col, anchor: 'middle', spacing: 6 })}</g>${text(str, 540, y, { font: F.anton, size, fill: '#fff', anchor: 'middle', spacing: 6, extra: `stroke="${col}" stroke-width="5"` })}</g>`;
      s += neon('ON THE', 640, 170, C.pink) + neon('HOUSE', 830, 230, C.pink);
      s += `<g opacity="${fadeIn(t, 1.8)}">${text(L[0] + ' ' + L[1], 540, 1050, { font: F.serif, size: fit(L[0] + ' ' + L[1], 940, 64, .5), weight: 700, fill: C.cream, anchor: 'middle' })}${text(L[2], 540, 1160, { font: F.script, size: fit(L[2], 940, 100, .42), weight: 700, fill: C.gold, anchor: 'middle' })}</g>`;
      return s + offerPill(t, 2.8) + fine(t, 3.2);
    };
    return { dur: 7, frame, base: { imageBuf: pic, zoom: .05, grade: 'eq=brightness=-0.12:saturation=1.2' } };
  }
  if (design === 'ticket') {
    const rows = [['DRINKS (LADIES)', '₹0'], ['ATTITUDE', 'BYO'], ['GOOD MUSIC', 'INCL.'], ['BILL', 'WHAT BILL?']];
    const frame = t => {
      const drop = (1 - out3(prog(t, .2, 1.2))) * -1500;
      let s = `<rect width="${W}" height="${H}" fill="${C.pink}"/>${[0, 1, 2, 3, 4].map(i => `<circle cx="${i * 270}" cy="${(i % 2) * 1920}" r="260" fill="${Y}" opacity=".5"/>`).join('')}`;
      s += `<g transform="translate(0 ${drop.toFixed(1)}) rotate(${(-3 + Math.sin(t * .8) * .6).toFixed(2)} 540 960)">${rr(160, 300, 760, 1240, 6, PAPER, 'stroke="#000" stroke-width="4"')}`;
      s += text('HOD · KORAMANGALA', 540, 400, { font: F.mono, size: 34, weight: 700, fill: C.ink, anchor: 'middle', spacing: 3 }) + text('LADIES’ TAB', 540, 500, { font: F.anton, size: 90, fill: C.ink, anchor: 'middle', spacing: 3 });
      s += `<rect x="200" y="540" width="680" height="3" fill="#000"/>`;
      rows.forEach(([a, b], i) => { s += `<g opacity="${fadeIn(t, 1.2 + i * .35)}">${text(a, 210, 640 + i * 90, { font: F.mono, size: 34, weight: 700, fill: C.ink })}${text(b, 870, 640 + i * 90, { font: F.mono, size: 34, weight: 700, fill: C.ink, anchor: 'end' })}</g>`; });
      s += `<rect x="200" y="990" width="680" height="3" fill="#000" stroke-dasharray="12 8"/>`;
      s += `<g opacity="${fadeIn(t, 2.8)}">${text('TOTAL', 210, 1080, { font: F.anton, size: 70, fill: C.ink })}${text('₹0.00', 870, 1080, { font: F.anton, size: 70, fill: C.ink, anchor: 'end' })}</g>`;
      s += `<g opacity="${fadeIn(t, 3.2)}">${text(L.join(' '), 540, 1170, { font: F.serif, size: fit(L.join(' '), 680, 40, .5), weight: 700, fill: C.ox, anchor: 'middle', extra: 'font-style="italic"' })}</g>`;
      s += barcode(240, 1230, 600, 110, 7) + text('PAID BY HOD', 540, 1400, { font: F.mono, size: 30, weight: 700, fill: C.ink, anchor: 'middle', spacing: 6 }) + '</g>';
      s += `<g transform="${scaleAt(820, 1440, pop(t, 3.6))} rotate(-14 820 1440)"><circle cx="820" cy="1440" r="120" fill="${Y}" stroke="#000" stroke-width="4"/>${text('PAID', 820, 1460, { font: F.anton, size: 72, fill: C.ink, anchor: 'middle' })}</g>`;
      return s + offerPill(t, 3.9, 1640, { bg: '#000', fg: '#fff' }) + fine(t, 4.2, C.ink);
    };
    return { dur: 8, frame };
  }
  if (design === 'girls' || design === 'vip') {
    const ph = await K.img(pic, design === 'vip' ? 560 : 820, design === 'vip' ? 560 : 1000, { position: 'north' });
    const frame = t => {
      let s;
      if (design === 'girls') {
        s = `<rect width="${W}" height="${H}" fill="${PAPER}"/><rect x="0" y="0" width="${W}" height="520" fill="${Y}"/><rect x="0" y="518" width="${W}" height="4" fill="#000"/>`;
        s += `<g opacity="${fadeIn(t, .1)}">${text('GIRLS’ NIGHT', 80, 240, { font: F.anton, size: 150, fill: C.ink, spacing: 3 })}${text(L[0] + ' ' + L[1], 84, 340, { font: F.serif, size: fit(L[0] + ' ' + L[1], 920, 54, .5), weight: 700, fill: C.ink })}</g>`;
        const e = out3(prog(t, .5, 1.4)), r = -4 + Math.sin(t * .7);
        s += `<g transform="translate(0 ${((1 - e) * 1200).toFixed(1)}) rotate(${r.toFixed(2)} 540 1050)">${rr(110, 470, 860, 1160, 4, '#fff', 'stroke="#000" stroke-width="4"')}${image(ph, 130, 490, 820, 1000)}${text(L[2], 540, 1580, { font: F.script, size: fit(L[2], 800, 80, .42), weight: 700, fill: C.ox, anchor: 'middle' })}</g>`;
        s += `<g transform="${scaleAt(900, 470, pop(t, 2))} rotate(12 900 470)"><circle cx="900" cy="470" r="110" fill="${C.pink}" stroke="#000" stroke-width="4"/>${text('ON', 900, 455, { font: F.anton, size: 60, fill: C.ink, anchor: 'middle' })}${text('US', 900, 515, { font: F.anton, size: 60, fill: C.ink, anchor: 'middle' })}</g>`;
        return s + offerPill(t, 2.6, 1700, { bg: C.pink, stroke: '#000' }) + fine(t, 3, C.ink);
      }
      const sw = Math.sin(t * 1.4) * 3 * clamp(1 - prog(t, 5, 7));
      s = `<rect width="${W}" height="${H}" fill="#0b0709"/><circle cx="540" cy="900" r="600" fill="${C.ox}" opacity=".45"/>`;
      s += `<rect x="530" y="0" width="20" height="${(320 * out3(prog(t, 0, .8))).toFixed(0)}" fill="${C.pink}"/>`;
      s += `<g transform="rotate(${sw.toFixed(2)} 540 320) translate(0 ${((1 - out3(prog(t, .3, 1.2))) * -1400).toFixed(1)})">${rr(190, 320, 700, 1200, 40, Y, 'stroke="#000" stroke-width="5"')}${rr(470, 350, 140, 30, 15, '#000')}`;
      s += text('VIP', 540, 520, { font: F.anton, size: 150, fill: C.ink, anchor: 'middle', spacing: 10 }) + text('ALL-DAY PASS', 540, 590, { font: F.mono, size: 36, weight: 700, fill: C.ink, anchor: 'middle', spacing: 6 });
      s += `${rr(256, 630, 568, 568, 20, '#000')}${image(ph, 260, 634, 560, 560)}`;
      s += text('ACCESS: DRINKS ON THE HOUSE', 540, 1270, { font: F.mono, size: 30, weight: 700, fill: C.ink, anchor: 'middle' }) + text('HOLDER: YOU, OBVIOUSLY', 540, 1320, { font: F.mono, size: 30, weight: 700, fill: C.ink, anchor: 'middle' });
      s += barcode(280, 1370, 520, 90, 11) + '</g>';
      s += `<g opacity="${fadeIn(t, 2.4)}">${text(L[0] + ' ' + L[1], 540, 1630, { font: F.serif, size: fit(L[0] + ' ' + L[1], 940, 58, .5), weight: 700, fill: C.cream, anchor: 'middle' })}${text(L[2], 540, 1720, { font: F.script, size: fit(L[2], 940, 84, .42), weight: 700, fill: C.gold, anchor: 'middle' })}</g>`;
      return s + `<g opacity="${fadeIn(t, 3)}">${text(OFFER, 540, 1800, { font: F.sans, size: 32, weight: 700, fill: C.pink, anchor: 'middle' })}</g>` + fine(t, 3.2);
    };
    return { dur: 8, frame };
  }
  // 'text': bold type only, Gumroad colours.
  const frame = t => {
    let s = `<rect width="${W}" height="${H}" fill="${Y}"/>`;
    const blocks = [[L[0].toUpperCase(), '#000', '#fff', 360], [L[1].toUpperCase(), C.pink, C.ink, 620], [L[2], '#fff', C.ink, 880]];
    blocks.forEach(([str, bg, fg, y], i) => {
      const e = pop(t, .3 + i * .5, .5), size = fit(str, 860, i === 2 ? 74 : 104, i === 2 ? .5 : .52), w = Math.min(960, Math.round(str.length * size * (i === 2 ? .5 : .52) + 80));
      s += `<g transform="${scaleAt(540, y, e)} rotate(${[-2, 2, -1][i]} 540 ${y})">${rr(540 - w / 2 + 10, y - 110 + 10, w, 170, 10, '#000')}${rr(540 - w / 2, y - 110, w, 170, 10, bg, 'stroke="#000" stroke-width="4"')}${text(str, 540, y + 3, { font: i === 2 ? F.serif : F.anton, size, weight: 700, fill: fg, anchor: 'middle', spacing: i === 2 ? 0 : 2 })}</g>`;
    });
    s += `<g opacity="${fadeIn(t, 2)}">${text('Ladies,', 540, 1220, { font: F.script, size: 150, weight: 700, fill: C.ink, anchor: 'middle' })}${text('the bar is on us. All day.', 540, 1320, { font: F.serif, size: 60, weight: 700, fill: C.ink, anchor: 'middle' })}</g>`;
    return s + offerPill(t, 2.6, 1500, { bg: '#000', fg: '#fff' }) + `<g opacity="${fadeIn(t, 3)}">${hodMark(450, 1750, 1.2, C.ink)}</g>` + fine(t, 3.2, C.ink);
  };
  return { dur: 7, frame };
}

// ---------------------------------------------------------------- food (6 layouts, rotating headlines)
const FOOD_LAYOUTS = ['carousel', 'hero', 'collage', 'menu-card', 'chef', 'pairing'];
const FOOD_HEADS = [['Tonight’s', 'PLATES & POURS'], ['Come hungry,', 'LEAVE HAPPY.'], ['Dance first,', 'EAT AFTER.'], ['Fuel for the', 'DANCE FLOOR.'],
  ['Good food,', 'BETTER COMPANY.'], ['Plates worth', 'THE CALORIES.'], ['Made to', 'SHARE (OR NOT).'], ['Diet starts', 'MONDAY. MAYBE.']];
const headOf = story => FOOD_HEADS[((story.headIndex ?? 0) % FOOD_HEADS.length + FOOD_HEADS.length) % FOOD_HEADS.length];
const dishName = f => f?.name ? f.name.toUpperCase() : '';
async function food(story, d) {
  const layout = FOOD_LAYOUTS.includes(story.layout) ? story.layout : 'carousel', [h1, h2] = headOf(story), items = d.a.foods;
  if (layout === 'hero') {
    const f = items[0], frame = t => `${topShade(700, .75)}${shade(1150, H, .92)}<g opacity="${fadeIn(t, .3)}">${text(h1, 80, 300, { font: F.script, size: 130, weight: 700, fill: C.gold })}</g>${words(h2, 80, 440, t, .8, { size: fit(h2, 920, 130, .5), spacing: 3 })}`
      + (f.name ? `<g opacity="${fadeIn(t, 2)}">${text(dishName(f), 80, 1500, { font: F.anton, size: fit(f.name, 920, 96, .5), fill: C.cream, spacing: 2 })}${text('on the HOD menu', 84, 1580, { font: F.script, size: 64, weight: 700, fill: C.honey })}</g>` : '')
      + footer(t, 2.6, 'Tables · hodclub.in', { bg: C.gold });
    return { dur: 7, frame, base: { imageBuf: f.buf, zoom: .1 } };
  }
  if (layout === 'pairing') {
    const top = await K.img(items[0].buf, W, 900), bot = await K.img(d.a.drink, W, 1020);
    const frame = t => {
      const e1 = out3(prog(t, 0, .9)), e2 = out3(prog(t, .4, 1.3));
      let s = `<rect width="${W}" height="${H}" fill="#000"/><g transform="translate(${((1 - e1) * -W).toFixed(0)} 0)">${image(top, 0, 0, W, 900)}</g><g transform="translate(${((1 - e2) * W).toFixed(0)} 0)">${image(bot, 0, 900, W, 1020)}</g>`;
      s += `<rect y="894" width="${W}" height="12" fill="${C.pink}"/><g transform="${scaleAt(540, 900, pop(t, 1.4))}"><circle cx="540" cy="900" r="90" fill="${Y}" stroke="#000" stroke-width="5"/>${text('+', 540, 938, { font: F.anton, size: 120, fill: C.ink, anchor: 'middle' })}</g>`;
      s += `${topShade(420, .7)}<g opacity="${fadeIn(t, 1.8)}">${text(h1, 80, 190, { font: F.script, size: 100, weight: 700, fill: C.gold })}${text(h2, 80, 300, { font: F.anton, size: fit(h2, 920, 100, .5), fill: C.cream, spacing: 3 })}</g>`;
      s += shade(1500, H, .9) + `<g opacity="${fadeIn(t, 2.2)}">${text('Perfect pair', 80, 1650, { font: F.script, size: 90, weight: 700, fill: C.pink })}${items[0].name ? text(dishName(items[0]) + ' + A DRINK', 84, 1730, { font: F.anton, size: fit(items[0].name + ' + A DRINK', 920, 56, .5), fill: C.cream, spacing: 2 }) : ''}</g>`;
      return s + footer(t, 2.8, 'Tables · hodclub.in', { bg: C.gold, y: 1780 });
    };
    return { dur: 7, frame };
  }
  if (layout === 'chef') {
    const f = items[0], ph = await K.img(f.buf, 900, 1000);
    const frame = t => {
      let s = `<rect width="${W}" height="${H}" fill="#111"/>${rr(60, 360, 960, 1060, 8, PAPER)}<g transform="${scaleAt(540, 880, 1.04 - .04 * out3(prog(t, 0, 6)))}">${image(ph, 90, 390, 900, 1000)}</g>`;
      s += `<g opacity="${fadeIn(t, .2)}">${text(h1, 80, 190, { font: F.script, size: 100, weight: 700, fill: C.gold })}${text(h2, 80, 300, { font: F.anton, size: fit(h2, 920, 100, .5), fill: C.cream, spacing: 3 })}</g>`;
      const rot = -18 + Math.min(t, 6) * 3;
      s += `<g transform="${scaleAt(860, 460, pop(t, 1.2))} rotate(${rot.toFixed(1)} 860 460)"><circle cx="860" cy="460" r="150" fill="${C.red}"/><circle cx="860" cy="460" r="132" fill="none" stroke="#fff" stroke-width="4" stroke-dasharray="10 8"/>${text('CHEF’S', 860, 450, { font: F.anton, size: 64, fill: '#fff', anchor: 'middle' })}${text('PICK', 860, 515, { font: F.anton, size: 64, fill: '#fff', anchor: 'middle' })}</g>`;
      s += `<g opacity="${fadeIn(t, 2)}">${f.name ? text(dishName(f), 540, 1530, { font: F.anton, size: fit(f.name, 940, 90, .5), fill: C.cream, anchor: 'middle', spacing: 2 }) : ''}${text('trust the kitchen on this one', 540, 1610, { font: F.script, size: 64, weight: 700, fill: C.honey, anchor: 'middle' })}</g>`;
      return s + footer(t, 2.6, 'Tables · hodclub.in', { bg: C.gold });
    };
    return { dur: 7, frame };
  }
  if (layout === 'collage' || layout === 'menu-card') {
    const three = items.slice(0, 3);
    const pics = await Promise.all(three.map((f, i) => layout === 'collage' ? K.img(f.buf, i ? 440 : 900, i ? 520 : 640) : K.img(f.buf, 860, 620)));
    const frame = t => {
      let s;
      if (layout === 'collage') {
        s = `<rect width="${W}" height="${H}" fill="${C.ox}"/><circle cx="1000" cy="200" r="360" fill="${C.wine}"/>`;
        s += `<g opacity="${fadeIn(t, .1)}">${text(h1, 80, 200, { font: F.script, size: 110, weight: 700, fill: C.gold })}${text(h2, 80, 310, { font: F.anton, size: fit(h2, 920, 104, .5), fill: C.cream, spacing: 3 })}</g>`;
        const spots = [[90, 380, 900, 640, -2], [70, 1080, 440, 520, -5], [560, 1110, 440, 520, 4]];
        pics.forEach((p, i) => { const [x, y, w, h, r] = spots[i], e = out3(prog(t, .4 + i * .45, 1.1 + i * .45)); s += `<g opacity="${e.toFixed(2)}" transform="translate(0 ${((1 - e) * 160).toFixed(0)}) rotate(${r} ${x + w / 2} ${y + h / 2})">${rr(x - 14, y - 14, w + 28, h + 28, 4, PAPER)}${image(p, x, y, w, h)}</g>`; });
        const names = three.map(f => f.name).filter(Boolean).join(' · ');
        if (names) s += `<g opacity="${fadeIn(t, 2.2)}">${text(names.toUpperCase(), 540, 1720, { font: F.mono, size: fit(names, 940, 32, .62), weight: 700, fill: C.honey, anchor: 'middle' })}</g>`;
        return s + footer(t, 2.6, 'Tables · hodclub.in', { bg: C.gold, y: 1760 });
      }
      s = `<rect width="${W}" height="${H}" fill="${C.ink}"/>${rr(70, 120, 940, 1680, 18, PAPER, 'stroke="#000" stroke-width="4"')}`;
      s += `<g opacity="${fadeIn(t, .1)}">${text('HOD · MENU', 540, 220, { font: F.mono, size: 34, weight: 700, fill: C.ink, anchor: 'middle', spacing: 8 })}${text(h1 + ' ' + h2.toLowerCase(), 540, 310, { font: F.serif, size: fit(h1 + ' ' + h2, 860, 64, .5), weight: 700, fill: C.ox, anchor: 'middle', extra: 'font-style="italic"' })}</g>`;
      const seg = 2, k = Math.min(three.length - 1, Math.floor(t / seg)), f = clamp((t - k * seg) / .5);
      s += `<g opacity="${inout(f).toFixed(2)}">${image(pics[k], 110, 370, 860, 620)}</g>`;
      three.forEach((it, i) => { const on = i === k; s += `${text((on ? '▶ ' : '') + (it.name ? it.name.toUpperCase() : 'HOUSE SPECIAL ' + (i + 1)), 120, 1110 + i * 120, { font: F.anton, size: 60, fill: on ? C.red : C.ink, spacing: 2 })}<rect x="120" y="${1140 + i * 120}" width="840" height="2" fill="#000" opacity=".25"/>`; });
      s += `<g opacity="${fadeIn(t, 1)}">${text('ask your captain what’s fresh tonight', 540, 1560, { font: F.script, size: 58, weight: 700, fill: C.ox, anchor: 'middle' })}</g>`;
      return s + footer(t, 1.4, 'Tables · hodclub.in', { bg: C.pink, y: 1640 });
    };
    return { dur: layout === 'collage' ? 7 : Math.max(6, three.length * 2 + .5), frame };
  }
  // carousel
  const list = items.slice(0, 4), pics = await Promise.all(list.map(f => K.img(f.buf, 760, 960)));
  const seg = 2.2, dur = Math.max(6, Math.min(9.5, list.length * seg + 1));
  const frame = t => {
    let s = `<rect width="${W}" height="${H}" fill="#f4efe6"/><rect y="1350" width="${W}" height="570" fill="${C.ox}"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(h1, 80, 210, { font: F.script, size: 120, weight: 700, fill: C.ox })}${text(h2, 80, 330, { font: F.anton, size: fit(h2, 920, 110, .5), fill: C.ink, spacing: 3 })}</g>`;
    const pos = t / seg, i0 = Math.floor(pos), f = list.length > 1 ? inout(clamp((pos - i0 - .65) / .35)) : 0;
    for (let k = -1; k <= 1; k++) {
      const idx = ((i0 + k) % list.length + list.length) % list.length, off = k - f, x = 160 + off * 820, sc = 1 - Math.min(.15, Math.abs(off) * .15);
      if (x < -800 || x > W || (list.length === 1 && k)) continue;
      s += `<g transform="${scaleAt(x + 380, 900, sc)} rotate(${(off * 4).toFixed(2)} ${x + 380} 900)">${rr(x - 14, 406, 788, 988, 36, '#fff')}<clipPath id="c${k + 1}"><rect x="${x}" y="420" width="760" height="960" rx="28"/></clipPath><g clip-path="url(#c${k + 1})">${image(pics[idx], x, 420, 760, 960)}</g></g>`;
    }
    const cur = list[(Math.round(pos - .3) % list.length + list.length) % list.length];
    if (cur.name) s += text(dishName(cur), 540, 1520, { font: F.anton, size: fit(cur.name, 940, 86, .5), fill: C.cream, anchor: 'middle', spacing: 2 });
    s += text('on the HOD menu', 540, cur.name ? 1600 : 1540, { font: F.script, size: 64, weight: 700, fill: C.honey, anchor: 'middle' });
    return s + footer(t, .8, 'Tables · hodclub.in', { bg: C.gold });
  };
  return { dur, frame };
}

// ---------------------------------------------------------------- one static image per day: poster + bold line
const STATIC_LINES = ['Your weekend plans just got cancelled. You’re coming here.', 'Dress like you have somewhere to be. You do.', 'The group chat already agreed.',
  'Sleep is overrated. This isn’t.', 'Same city. Better night.', 'Main character energy. Bring it.', 'You, tonight, HOD. Non-negotiable.', 'Tell your Monday self we said sorry.'];
async function staticPoster(story, d) {
  // An edited headline replaces the rotating line (the poster itself stays untouched).
  const line = d.edits?.title || STATIC_LINES[((story.lineIndex ?? 0) % STATIC_LINES.length + STATIC_LINES.length) % STATIC_LINES.length];
  const sharp = require('sharp');
  const fg = await sharp(d.a.poster).rotate().resize(900, 1240, { fit: 'inside' }).jpeg({ quality: 94 }).toBuffer();
  const m = await sharp(fg).metadata(), pimg = { uri: 'data:image/jpeg;base64,' + fg.toString('base64'), w: m.width, h: m.height };
  const px = Math.round((W - m.width) / 2), py = 150 + Math.round((1240 - m.height) / 2), { ev } = d;
  const lines = wrap(line.toUpperCase(), 22).slice(0, 3);
  const frame = () => {
    let s = `<rect width="${W}" height="${H}" fill="${C.ink}"/><rect width="${W}" height="1460" fill="${C.pink}"/><rect y="1456" width="${W}" height="6" fill="#000"/>`;
    s += `${rr(px - 6 + 16, py - 6 + 16, m.width + 12, m.height + 12, 6, '#000')}${rr(px - 6, py - 6, m.width + 12, m.height + 12, 6, '#000')}${image(pimg, px, py, m.width, m.height)}`;
    s += `${rr(60, 50, 300, 70, 35, Y, 'stroke="#000" stroke-width="4"')}${text(ev.tonight ? 'TONIGHT' : ev.label, 210, 98, { font: F.anton, size: 40, fill: C.ink, anchor: 'middle', spacing: 2 })}`;
    lines.forEach((ln, i) => { s += text(ln, 540, 1560 + i * 92, { font: F.anton, size: fit(ln, 960, 84, .5), fill: i === lines.length - 1 ? Y : '#fff', anchor: 'middle', spacing: 2 }); });
    s += text('Guest list & tables · hodclub.in', 540, 1870, { font: F.sans, size: 34, weight: 700, fill: C.pink, anchor: 'middle' });
    return s;
  };
  return { dur: 1, frame, still: true, uses: ['title'] };
}

module.exports = { drinks, food, staticPoster, DRINK_DESIGNS, LADIES_LINES, FOOD_LAYOUTS, FOOD_HEADS, STATIC_LINES, OFFER };
