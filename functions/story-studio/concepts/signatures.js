'use strict';
// Weekday signature concepts: four per weekday, rotated so last week's never repeats.
// Facts come only from the published event (artist, theme, date). Fiction is labelled.
const sharp = require('sharp');
const K = require('./kit');
const U = require('./ui');
const { C, F, W, H, prog, out3, back, inout, clamp, text, image, typed, hodMark, fit } = K;
const { rr, pill, pop, fadeIn, scaleAt, shade, topShade, star, sparkle, barcode, footer, tick, bg, grad, wrap } = U;
const posterImg = (d, w, h) => K.img(d.a.poster, w, h, { position: 'north' });
const photoImg = (d, i, w, h) => K.img(d.a.photos[i % Math.max(1, d.a.photos.length)] || d.a.poster, w, h, { position: 'north' });
const blurBase = async (buf, b = .5) => sharp(buf).rotate().resize(540, 960, { fit: 'cover' }).blur(26).modulate({ brightness: b }).jpeg().toBuffer();
const dayWord = ev => ev.tonight ? 'tonight' : ev.day.toLowerCase();

// =============================================================== MONDAY
async function musicPlayer(story, d) {
  const { ev } = d, art = await posterImg(d, 720, 720);
  const frame = t => {
    const e = back(prog(t, .2, 1.1)), y0 = 260 + (1 - e) * 1400, p = clamp((t - 1.2) / 9), secs = Math.floor(p * 222);
    let s = `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day.toUpperCase() + ',', 80, 170, { font: F.anton, size: 96, fill: C.cream, spacing: 3 })}${text('on repeat', 560, 170, { font: F.script, size: 100, weight: 700, fill: C.pink })}</g>`;
    s += `<g transform="translate(0 ${y0 - 260})">${rr(60, 260, 960, 1380, 48, '#f6f1ea')}${image(art, 180, 340, 720, 720)}`;
    s += text('NOW PLAYING AT HOD', 180, 1130, { font: F.mono, size: 30, weight: 700, fill: '#8a6f78', spacing: 3 });
    for (let b = 0; b < 5; b++) { const h = 16 + 34 * Math.abs(Math.sin(t * 6 + b * 1.7)); s += rr(820 + b * 16, 1130 - h, 10, h, 3, C.ox); }
    s += `${text(ev.headline, 180, 1210, { font: F.serif, size: fit(ev.headline, 720, 66, .5), weight: 700, fill: C.ink })}${text(ev.theme ? ev.artist : 'Live at HOD', 180, 1270, { font: F.sans, size: fit(ev.artist, 720, 44, .6), fill: '#6b5960' })}`;
    s += `${rr(180, 1330, 720, 10, 5, '#d9cfd2')}${rr(180, 1330, 720 * p, 10, 5, C.ox)}<circle cx="${180 + 720 * p}" cy="1335" r="18" fill="${C.ox}"/>`;
    s += `${text(`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, 180, 1395, { font: F.mono, size: 30, fill: '#6b5960' })}${text('till late', 900, 1395, { font: F.mono, size: 30, fill: '#6b5960', anchor: 'end' })}`;
    s += `<polygon points="330,1490 330,1550 285,1520" fill="${C.ink}"/><rect x="275" y="1490" width="8" height="60" fill="${C.ink}"/><circle cx="540" cy="1520" r="66" fill="${C.ox}"/><rect x="518" y="1494" width="14" height="52" rx="3" fill="#fff"/><rect x="548" y="1494" width="14" height="52" rx="3" fill="#fff"/><polygon points="750,1490 750,1550 795,1520" fill="${C.ink}"/><rect x="797" y="1490" width="8" height="60" fill="${C.ink}"/></g>`;
    return s + footer(t, 2, `${ev.label} · HOD Koramangala · hodclub.in`, { bg: C.pink, size: 32 });
  };
  return { dur: 10, frame, base: { imageBuf: await blurBase(d.a.poster, .55), zoom: .04 } };
}
async function resetChecklist(story, d) {
  const { ev } = d;
  const items = ['Survive the inbox', 'Reply to the group chat', 'Drink some water', 'Plan something fun', `${ev.tonight ? 'Tonight' : ev.day}: ${ev.artist} at HOD`];
  const frame = t => {
    let s = bg('#fff4d6') + `<circle cx="980" cy="160" r="260" fill="${C.pink}" opacity=".35"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day.toUpperCase(), 80, 230, { font: F.anton, size: 150, fill: C.ink, spacing: 4 })}${text('reset checklist', 90, 330, { font: F.script, size: 96, weight: 700, fill: C.ox })}</g>`;
    s += rr(70, 420, 940, 1130, 30, '#fff', 'stroke="#1b1416" stroke-width="4"');
    items.forEach((it, i) => {
      const y = 560 + i * 190, a = 1 + i * 1.1, last = i === items.length - 1, e = fadeIn(t, a - .6);
      s += `<g opacity="${e}">${rr(120, y - 50, 80, 80, 14, last ? C.pink : '#fff', 'stroke="#1b1416" stroke-width="4"')}${tick(138, y - 12, out3(prog(t, a, a + .4)), C.ink, 1.3)}`;
      s += text(it, 240, y + 8, { font: last ? F.serif : F.sans, size: fit(it, 720, last ? 50 : 46, .55), weight: 700, fill: last ? C.ox : C.ink });
      if (!last && t > a + .4) s += `<line x1="240" y1="${y - 6}" x2="${240 + Math.min(720, it.length * 26) * out3(prog(t, a + .3, a + .7))}" y2="${y - 6}" stroke="${C.ink}" stroke-width="4"/>`;
      s += '</g>';
    });
    const st = pop(t, 7, .4);
    s += `<g transform="${scaleAt(780, 1460, 1 + (1 - st) * 1.4)} rotate(-10 780 1460)" opacity="${Math.min(1, st)}"><rect x="600" y="1400" width="360" height="120" rx="14" fill="none" stroke="${C.red}" stroke-width="7"/>${text('RESET COMPLETE', 780, 1478, { font: F.anton, size: 50, fill: C.red, anchor: 'middle', spacing: 2 })}</g>`;
    return s + footer(t, 7.4, `${ev.label} · hodclub.in`, { bg: C.ink, fg: '#fff' });
  };
  return { dur: 9.5, frame };
}
async function calendarInvite(story, d) {
  const { ev } = d, art = await posterImg(d, 840, 420);
  const rows = [['When', ev.label], ['Where', 'HOD, Koramangala'], ['Who', 'You + your people'], ['Notes', ev.artist]];
  const frame = t => {
    let s = grad('cal', '#e9e2ff', '#ffd9ef');
    s += `<g opacity="${fadeIn(t, 0)}">${text('New invite', 80, 200, { font: F.script, size: 110, weight: 700, fill: '#5b3fd1' })}${text('FOR ' + d.dp.day.toUpperCase(), 80, 290, { font: F.anton, size: 80, fill: C.ink, spacing: 4 })}</g>`;
    const e = back(prog(t, .4, 1.3));
    s += `<g transform="translate(0 ${(1 - e) * 1500})">${rr(60, 360, 960, 1240, 40, '#fff')}${image(art, 120, 420, 840, 420)}`;
    s += `${rr(120, 880, 16, 90, 8, '#5b3fd1')}${text(ev.headline + ' at HOD', 160, 945, { font: F.serif, size: fit(ev.headline + ' at HOD', 800, 60, .5), weight: 700, fill: C.ink })}`;
    rows.forEach(([k, v], i) => { const y = 1050 + i * 100, o = fadeIn(t, 1.5 + i * .3); s += `<g opacity="${o}">${text(k, 160, y, { font: F.sans, size: 32, fill: '#8a8490' })}${text(v, 360, y, { font: F.sans, size: fit(v, 600, 38, .6), weight: 700, fill: C.ink })}</g>`; });
    const tap = t > 4.6, going = t > 4.9;
    [['Yes', 220], ['Maybe', 540], ['No', 860]].forEach(([l, x], i) => {
      const on = going && i === 0;
      s += `<g transform="${scaleAt(x, 1500, tap && !going && i === 0 ? .92 : 1)}">${rr(x - 140, 1460, 280, 84, 42, on ? '#2e7d4f' : '#f1eef8', `stroke="${on ? '#2e7d4f' : '#d5cfe3'}" stroke-width="3"`)}${text(on ? 'Going ✓' : l, x, 1515, { font: F.sans, size: 36, weight: 700, fill: on ? '#fff' : C.ink, anchor: 'middle' })}</g>`;
    });
    const cx = 420 - 200 * out3(prog(t, 3.8, 4.6)), cy = 1700 - 180 * out3(prog(t, 3.8, 4.6));
    if (t > 3.6 && t < 5.6) s += `<circle cx="${cx}" cy="${cy}" r="${tap && t < 5.1 ? 34 : 24}" fill="#000" opacity=".25"/>`;
    s += '</g>';
    return s + footer(t, 5.4, 'RSVP · hodclub.in', { bg: '#5b3fd1', fg: '#fff', y: 1740 });
  };
  return { dur: 8.5, frame };
}
async function spinningRecord(story, d) {
  const { ev } = d, label = await K.img(d.a.poster, 300, 300, { position: 'north' });
  const frame = t => {
    let s = bg('#ff6b4a') + `<circle cx="540" cy="1000" r="640" fill="#ff8a5c"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text('Side A:', 80, 230, { font: F.script, size: 110, weight: 700, fill: '#fff' })}${text(d.dp.day.toUpperCase(), 80, 360, { font: F.anton, size: 150, fill: C.ink, spacing: 5 })}</g>`;
    const e = out3(prog(t, .3, 1.3)), rot = Math.max(0, t - 1) * 200, x = 540 + (1 - e) * -900;
    s += `<g transform="rotate(${rot.toFixed(1)} ${x} 1000)"><circle cx="${x}" cy="1000" r="420" fill="#111"/>`;
    for (let r = 200; r < 410; r += 26) s += `<circle cx="${x}" cy="1000" r="${r}" fill="none" stroke="#2b2b2b" stroke-width="3"/>`;
    s += `<clipPath id="lab"><circle cx="${x}" cy="1000" r="150"/></clipPath><g clip-path="url(#lab)">${image(label, x - 150, 850, 300, 300)}</g><circle cx="${x}" cy="1000" r="12" fill="#ff6b4a"/><path d="M${x - 300} 860 A340 340 0 0 1 ${x - 120} 690" stroke="#fff" stroke-opacity=".18" stroke-width="14" fill="none"/></g>`;
    const arm = -38 + 26 * out3(prog(t, 1.2, 2.2));
    s += `<g transform="rotate(${arm.toFixed(1)} 960 560)"><circle cx="960" cy="560" r="46" fill="#ddd"/><rect x="950" y="560" width="20" height="440" rx="10" fill="#ddd"/>${rr(930, 990, 60, 90, 10, '#bbb')}</g>`;
    s += `<g opacity="${fadeIn(t, 2.2)}">${text(ev.artist.toUpperCase(), 540, 1570, { font: F.anton, size: fit(ev.artist, 940, 100, .5), fill: '#fff', anchor: 'middle', spacing: 2 })}${text(ev.theme || 'Live at HOD', 540, 1650, { font: F.serif, size: 54, weight: 700, fill: C.ink, anchor: 'middle', extra: 'font-style="italic"' })}</g>`;
    return s + footer(t, 2.8, `${ev.label} · Put it on repeat · hodclub.in`, { bg: '#fff', size: 30 });
  };
  return { dur: 8, frame };
}

// =============================================================== TUESDAY
async function boardingPass(story, d) {
  const { ev } = d;
  const frame = t => {
    const e = back(prog(t, .3, 1.2)), Y = 330 + (1 - e) * 1500, plane = out3(prog(t, 1.4, 3.2));
    let s = grad('sky', '#1b1440', '#ff7aa8');
    for (let k = 0; k < 30; k++) { const r = K.rnd(k + 9); s += `<circle cx="${(r() * W).toFixed(0)}" cy="${(r() * 700).toFixed(0)}" r="${(1 + r() * 3).toFixed(1)}" fill="#fff" opacity="${(.3 + .5 * Math.abs(Math.sin(t * 2 + k))).toFixed(2)}"/>`; }
    s += `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day + ' flight', 80, 200, { font: F.script, size: 110, weight: 700, fill: '#fff' })}${text('NOW BOARDING', 80, 280, { font: F.anton, size: 64, fill: C.gold, spacing: 6 })}</g>`;
    s += `<g transform="translate(0 ${Y - 330})">${rr(80, 330, 920, 1080, 40, '#fffaf2')}${rr(80, 330, 920, 150, 40, C.ox)}<rect x="80" y="430" width="920" height="50" fill="${C.ox}"/>`;
    s += `${text('HOD AIR', 130, 425, { font: F.anton, size: 64, fill: C.gold, spacing: 4 })}${text('BOARDING PASS', 950, 420, { font: F.mono, size: 32, weight: 700, fill: C.cream, anchor: 'end', spacing: 3 })}`;
    s += `${text('FROM', 130, 560, { font: F.mono, size: 26, fill: '#8a7a70' })}${text('SOFA', 130, 660, { font: F.anton, size: 120, fill: C.ink })}${text('Home, sweet home', 130, 710, { font: F.sans, size: 30, fill: '#8a7a70' })}`;
    s += `${text('TO', 950, 560, { font: F.mono, size: 26, fill: '#8a7a70', anchor: 'end' })}${text('HOD', 950, 660, { font: F.anton, size: 120, fill: C.ox, anchor: 'end' })}${text('Koramangala', 950, 710, { font: F.sans, size: 30, fill: '#8a7a70', anchor: 'end' })}`;
    s += `<line x1="420" y1="625" x2="660" y2="625" stroke="#c9b9ad" stroke-width="4" stroke-dasharray="12 10"/><g transform="translate(${420 + plane * 220} 625)"><path d="M-22 0 L22 0 M8 -16 L22 0 L8 16 M-6 0 L-14 -22 M-6 0 L-14 22" stroke="${C.ox}" stroke-width="7" fill="none" stroke-linecap="round"/></g>`;
    const fields = [['PASSENGER', 'You + crew'], ['FLIGHT', ev.headline], ['DATE', ev.label], ['ON DECK', ev.artist], ['SEAT', 'Dance floor'], ['CLASS', 'Main character']];
    fields.forEach(([k, v], i) => { const x = 130 + (i % 2) * 440, y = 820 + Math.floor(i / 2) * 140, o = fadeIn(t, 1.6 + i * .2); s += `<g opacity="${o}">${text(k, x, y, { font: F.mono, size: 26, fill: '#8a7a70', spacing: 2 })}${text(v, x, y + 58, { font: F.serif, size: fit(v, 400, 50, .52), weight: 700, fill: C.ink })}</g>`; });
    s += `<line x1="110" y1="1225" x2="970" y2="1225" stroke="#c9b9ad" stroke-width="4" stroke-dasharray="4 12"/><circle cx="80" cy="1225" r="28" fill="#ff7aa8"/><circle cx="1000" cy="1225" r="28" fill="#ff7aa8"/>${barcode(130, 1270, 480, 100, 24)}`;
    const st = pop(t, 4.2, .4);
    s += `<g transform="${scaleAt(800, 1320, 1 + (1 - st) * 1.5)} rotate(-10 800 1320)" opacity="${st > 0 ? Math.min(1, st) * .9 : 0}"><rect x="640" y="1255" width="320" height="130" rx="16" fill="none" stroke="${C.red}" stroke-width="7"/>${text('CLEARED FOR', 800, 1310, { font: F.anton, size: 44, fill: C.red, anchor: 'middle', spacing: 3 })}${text('TAKE-OFF', 800, 1364, { font: F.anton, size: 44, fill: C.red, anchor: 'middle', spacing: 3 })}</g></g>`;
    return s + footer(t, 5, 'Check in at hodclub.in', { bg: '#fff' });
  };
  return { dur: 9, frame };
}
async function invitationCard(story, d) {
  const { ev } = d;
  const frame = t => {
    let s = bg('#2b0d15') + `<circle cx="540" cy="980" r="620" fill="${C.ox}" opacity=".6"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text('You’re', 540, 230, { font: F.script, size: 120, weight: 700, fill: C.honey, anchor: 'middle' })}${text('INVITED', 540, 360, { font: F.anton, size: 140, fill: C.cream, anchor: 'middle', spacing: 10 })}</g>`;
    const flap = inout(prog(t, 1, 1.8)), rise = out3(prog(t, 1.8, 3));
    // card rises out of the envelope
    s += `<g transform="translate(0 ${(1 - rise) * 420})">${rr(170, 560, 740, 900, 10, '#fbf4e6', `stroke="${C.gold}" stroke-width="6"`)}<rect x="200" y="590" width="680" height="840" fill="none" stroke="${C.gold}" stroke-width="2"/>`;
    s += `${text('HOD KORAMANGALA', 540, 680, { font: F.mono, size: 30, weight: 700, fill: C.ox, anchor: 'middle', spacing: 5 })}${text('requests the pleasure', 540, 770, { font: F.script, size: 64, weight: 700, fill: C.ink, anchor: 'middle' })}${text('of your company', 540, 840, { font: F.script, size: 64, weight: 700, fill: C.ink, anchor: 'middle' })}`;
    s += `${wrap(ev.artist.toUpperCase(), 16).slice(0, 2).map((l, i) => text(l, 540, 980 + i * 90, { font: F.anton, size: fit(l, 620, 90, .5), fill: C.ox, anchor: 'middle', spacing: 3 })).join('')}`;
    s += `${ev.theme ? text(ev.theme, 540, 1180, { font: F.serif, size: fit(ev.theme, 620, 52, .5), weight: 700, fill: C.ink, anchor: 'middle', extra: 'font-style="italic"' }) : ''}${text(ev.label, 540, 1270, { font: F.mono, size: 40, weight: 700, fill: C.ink, anchor: 'middle', spacing: 3 })}${text('RSVP · hodclub.in', 540, 1360, { font: F.sans, size: 32, fill: '#7a6a60', anchor: 'middle' })}</g>`;
    // envelope front
    s += `<path d="M120 1180 L540 1500 L960 1180 L960 1700 L120 1700Z" fill="#e6d3b5"/><path d="M120 1700 L540 1420 L960 1700Z" fill="#dcc5a2"/>`;
    s += `<g transform="translate(0 ${1180}) scale(1 ${(1 - 2 * flap).toFixed(3)}) translate(0 ${-1180})"><path d="M120 1180 L540 1460 L960 1180Z" fill="#d4bb93"/></g>`;
    const seal = pop(t, 3.4, .4);
    s += `<g transform="${scaleAt(540, 1560, seal)}"><circle cx="540" cy="1560" r="78" fill="${C.red}"/>${text('HOD', 540, 1580, { font: F.anton, size: 56, fill: C.honey, anchor: 'middle' })}</g>`;
    return s + footer(t, 4, `${ev.when} · hodclub.in`, { bg: C.gold, y: 1760 });
  };
  return { dur: 8, frame };
}
async function cinemaTicket(story, d) {
  const { ev } = d;
  const frame = t => {
    let s = bg('#16070b');
    for (let i = 0; i < 18; i++) s += `<circle cx="${40 + i * 60}" cy="90" r="14" fill="${(Math.floor(t * 6) + i) % 3 ? C.honey : '#5a3a1a'}"/><circle cx="${40 + i * 60}" cy="1840" r="14" fill="${(Math.floor(t * 6) + i + 1) % 3 ? C.honey : '#5a3a1a'}"/>`;
    s += `<g opacity="${fadeIn(t, .1)}">${text('NOW SHOWING', 540, 260, { font: F.anton, size: 120, fill: C.gold, anchor: 'middle', spacing: 8 })}${text(d.dp.day + ' night feature', 540, 350, { font: F.script, size: 76, weight: 700, fill: C.cream, anchor: 'middle' })}</g>`;
    const e = out3(prog(t, .5, 1.4)), tear = inout(prog(t, 5.2, 6));
    s += `<g transform="translate(${(1 - e) * -1200} 0) rotate(-4 540 1000)">`;
    s += `${rr(90, 560, 700, 820, 24, '#f7d36b')}${rr(110, 580, 660, 780, 18, 'none', `stroke="${C.ox}" stroke-width="4" stroke-dasharray="14 10"`)}`;
    s += `${text('ADMIT ONE', 440, 680, { font: F.anton, size: 84, fill: C.ox, anchor: 'middle', spacing: 6 })}${text('FEATURING', 440, 780, { font: F.mono, size: 28, weight: 700, fill: '#7a4a1a', anchor: 'middle', spacing: 4 })}`;
    s += wrap(ev.artist.toUpperCase(), 14).slice(0, 2).map((l, i) => text(l, 440, 870 + i * 84, { font: F.anton, size: fit(l, 600, 84, .5), fill: C.ink, anchor: 'middle', spacing: 2 })).join('');
    s += `${ev.theme ? text(ev.theme, 440, 1060, { font: F.serif, size: fit(ev.theme, 600, 50, .5), weight: 700, fill: C.ox, anchor: 'middle', extra: 'font-style="italic"' }) : ''}`;
    s += `${text('SCREEN: DANCE FLOOR', 440, 1170, { font: F.mono, size: 30, weight: 700, fill: C.ink, anchor: 'middle' })}${text(ev.label, 440, 1230, { font: F.mono, size: 30, weight: 700, fill: C.ink, anchor: 'middle' })}${barcode(240, 1270, 400, 70, 51, C.ox)}`;
    s += `<g transform="translate(${tear * 60} ${tear * 40}) rotate(${tear * 8} 890 970)">${rr(800, 560, 190, 820, 24, '#f7d36b')}<line x1="800" y1="580" x2="800" y2="1360" stroke="${C.ox}" stroke-width="4" stroke-dasharray="6 10"/>${text('HOD', 895, 990, { font: F.anton, size: 64, fill: C.ox, anchor: 'middle', extra: 'transform="rotate(-90 895 970)"' })}</g></g>`;
    return s + footer(t, 6, 'Grab your seat on the floor · hodclub.in', { bg: C.gold, size: 32, y: 1690 });
  };
  return { dur: 8.5, frame };
}
async function cabMap(story, d) {
  const { ev } = d;
  const path = 'M180 1180 L180 920 L460 920 L460 660 L760 660 L760 470 L880 470';
  const pts = [[180, 1180], [180, 920], [460, 920], [460, 660], [760, 660], [760, 470], [880, 470]];
  const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1])), total = seg.reduce((a, b) => a + b, 0);
  const at = f => { let L = f * total; for (let i = 0; i < seg.length; i++) { if (L <= seg[i]) { const k = L / seg[i]; return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k]; } L -= seg[i]; } return pts[pts.length - 1]; };
  const frame = t => {
    let s = bg('#eef0ea');
    for (let i = 0; i < 12; i++) s += `<rect x="${i * 100 - 20}" y="0" width="22" height="${H}" fill="#fff"/><rect x="0" y="${i * 140 + 40}" width="${W}" height="22" fill="#fff"/>`;
    s += `<rect x="560" y="760" width="300" height="220" rx="20" fill="#cfe8c9"/><rect x="80" y="300" width="260" height="300" rx="20" fill="#cfe8c9"/><path d="M0 1320 Q300 1250 540 1330 T1080 1300" stroke="#b9dcf0" stroke-width="40" fill="none"/>`;
    const f = inout(prog(t, 1, 5.2)), [cx, cy] = at(f);
    s += `<path d="${path}" stroke="#c8c8c8" stroke-width="18" fill="none" stroke-linejoin="round"/><path d="${path}" stroke="${C.ink}" stroke-width="18" fill="none" stroke-linejoin="round" stroke-dasharray="${total}" stroke-dashoffset="${(total * (1 - f)).toFixed(1)}"/>`;
    s += `<circle cx="180" cy="1180" r="22" fill="${C.ink}"/>${text('You', 210, 1230, { font: F.sans, size: 34, weight: 700, fill: C.ink })}`;
    const pin = pop(t, .6, .5);
    s += `<g transform="${scaleAt(880, 470, pin)}"><path d="M880 470 C830 400 830 340 880 330 C930 340 930 400 880 470Z" fill="${C.red}"/><circle cx="880" cy="370" r="18" fill="#fff"/></g>${text('HOD', 880, 300, { font: F.anton, size: 52, fill: C.red, anchor: 'middle' })}`;
    s += `<g transform="translate(${cx} ${cy})">${rr(-34, -22, 68, 44, 12, C.gold, 'stroke="#000" stroke-width="3"')}</g>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day + ' ride', 80, 170, { font: F.script, size: 100, weight: 700, fill: C.ox })}</g>`;
    const card = out3(prog(t, .2, 1));
    s += `<g transform="translate(0 ${(1 - card) * 600})">${rr(40, 1400, 1000, 480, 40, '#fff', 'stroke="#ddd" stroke-width="2"')}${rr(470, 1425, 140, 10, 5, '#ddd')}`;
    s += `${text(f < 1 ? 'Heading to the party' : 'You have arrived', 100, 1520, { font: F.sans, size: 52, weight: 700, fill: C.ink })}${text('Destination: HOD, Koramangala', 100, 1590, { font: F.sans, size: 36, fill: '#6b6b6b' })}`;
    s += `${text('Playing: ' + ev.artist, 100, 1660, { font: F.sans, size: fit('Playing: ' + ev.artist, 880, 36, .6), weight: 700, fill: C.ox })}${text(ev.when + ' · Plan your ride home too', 100, 1730, { font: F.sans, size: 32, fill: '#6b6b6b' })}`;
    s += `${rr(100, 1770, 880, 80, 40, f < 1 ? C.ink : '#2e7d4f')}${text(f < 1 ? 'On the way…' : 'Book your table · hodclub.in', 540, 1822, { font: F.sans, size: 34, weight: 700, fill: '#fff', anchor: 'middle' })}</g>`;
    return s;
  };
  return { dur: 8, frame };
}

// =============================================================== WEDNESDAY
async function conversation(story, d) {
  const { ev } = d, art = await posterImg(d, 300, 370);
  const msgs = [[0, 'Tanvi', `it is ${d.dp.day.toLowerCase()} and I need a reason`], [1, 'Kabir', `reason: ${ev.artist} at HOD ${dayWord(ev)}`], [-1, '', null], [2, 'Meher', ev.theme ? `${ev.theme}?? ok I am in` : 'ok I am in'], [-1, '', 'sorting the guest list on hodclub.in'], [0, 'Tanvi', 'see you on the floor']];
  const cols = ['#ffb3d9', '#ffd27a', '#9fe3c4'];
  const frame = t => {
    let s = `${bg('#0f0b14')}${rr(40, 120, 1000, 1570, 56, '#17121d')}`;
    s += `${rr(40, 120, 1000, 170, 56, '#221a2a')}<rect x="40" y="240" width="1000" height="50" fill="#221a2a"/><circle cx="130" cy="205" r="44" fill="${C.ox}"/>${text('M', 130, 222, { font: F.anton, size: 44, fill: C.gold, anchor: 'middle' })}${text('midweek escape committee', 200, 200, { font: F.sans, size: 40, weight: 700, fill: '#fff' })}${text('Tanvi, Kabir, Meher, You · imagined chat', 200, 248, { font: F.sans, size: 28, fill: '#a99bb3' })}`;
    let y = 330;
    msgs.forEach(([who, n, m], i) => {
      const a = .6 + i * 1.25, typing = t > a - .7 && t < a, e = out3(prog(t, a, a + .35)), mine = who === -1, img = m === null;
      const lines = img ? [] : wrap(m, 34).slice(0, 3), h = img ? 410 : 60 + lines.length * 52 + (mine ? 0 : 40);
      if (typing && !mine) { s += rr(100, y, 150, 80, 40, '#2c2334'); for (let k = 0; k < 3; k++) s += `<circle cx="${140 + k * 34}" cy="${y + 40}" r="10" fill="#a99bb3" opacity="${(.4 + .6 * Math.abs(Math.sin(t * 6 + k))).toFixed(2)}"/>`; }
      if (t >= a) {
        const bw = img ? 340 : Math.min(860, Math.max(...lines.map(l => l.length)) * 24 + 70), x = mine ? 990 - bw : 100;
        s += `<g opacity="${e}" transform="translate(0 ${(1 - e) * 30})">${rr(x, y, bw, h, 34, mine ? '#7a1f3d' : '#2c2334')}`;
        if (!mine) s += text(n, x + 34, y + 46, { font: F.sans, size: 28, weight: 700, fill: cols[who] });
        if (img) s += image(art, x + 20, y + 20, 300, 370);
        else lines.forEach((l, k) => { s += text(l, x + 34, y + (mine ? 66 : 100) + k * 52, { font: F.sans, size: 40, fill: '#fff' }); });
        s += '</g>';
      }
      if (t >= a - .7) y += (t >= a ? h : 80) + 26;
    });
    return s + footer(t, 7.8, `${ev.label} · hodclub.in`, { bg: C.pink });
  };
  return { dur: 10.5, frame };
}
async function poll(story, d) {
  const { ev } = d, base = await blurBase(d.a.photos[0] || d.a.poster, .45);
  const opts = ['Sofa. Again.', `${ev.artist} at HOD`];
  const frame = t => {
    let s = `<rect width="${W}" height="${H}" fill="#000" opacity=".25"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text('Midweek', 540, 300, { font: F.script, size: 130, weight: 700, fill: '#fff', anchor: 'middle' })}${text('QUICK POLL', 540, 420, { font: F.anton, size: 110, fill: C.gold, anchor: 'middle', spacing: 6 })}</g>`;
    const e = back(prog(t, .5, 1.3));
    s += `<g transform="${scaleAt(540, 960, e)}">${rr(110, 600, 860, 760, 40, '#fff')}${text(`What’s the plan for ${dayWord(ev)}?`, 540, 720, { font: F.sans, size: fit(`What’s the plan for ${dayWord(ev)}?`, 780, 48, .58), weight: 700, fill: C.ink, anchor: 'middle' })}`;
    const pick = t > 3.4, fill = out3(prog(t, 3.4, 4.2));
    opts.forEach((o, i) => {
      const y = 820 + i * 220, mine = i === 1;
      s += `${rr(170, y, 740, 150, 75, '#f1eef3')}`;
      if (mine && pick) s += rr(170, y, 740 * fill, 150, 75, C.pink);
      s += text(o, 540, y + 92, { font: F.sans, size: fit(o, 640, 48, .6), weight: 700, fill: C.ink, anchor: 'middle' });
      if (mine && pick) s += `<circle cx="850" cy="${y + 75}" r="34" fill="${C.ink}"/>${tick(832, y + 77, fill, '#fff', .8)}`;
    });
    s += text('imagined poll · for fun', 540, 1310, { font: F.mono, size: 24, fill: '#8a8490', anchor: 'middle' });
    const cx = 640 + 120 * out3(prog(t, 2.4, 3.3)), cy = 1500 - 390 * out3(prog(t, 2.4, 3.3));
    if (t > 2.2 && t < 4.4) s += `<circle cx="${cx}" cy="${cy}" r="${t > 3.3 && t < 3.6 ? 40 : 28}" fill="#000" opacity=".3"/>`;
    s += '</g>';
    const st = pop(t, 4.6, .4);
    s += `<g transform="${scaleAt(800, 1460, st)} rotate(8 800 1460)">${pill(800, 1420, 'obviously.', { anchor: 'middle', size: 44, bg: C.gold, font: F.serif })}</g>`;
    return s + footer(t, 5, `${ev.label} · hodclub.in`, { bg: '#fff' });
  };
  return { dur: 8, frame, base: { imageBuf: base, zoom: .04 } };
}
async function countdown(story, d) {
  const { ev } = d, days = Math.max(0, Math.round((Date.parse(ev.date) - Date.parse(d.date)) / 86400000));
  const week = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'], today = week.indexOf(d.dp.wd), target = week.indexOf(ev.wd);
  const frame = t => {
    let s = bg('#ffe45c') + `<circle cx="100" cy="1800" r="420" fill="#ffd21f"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text('Mid-week', 80, 220, { font: F.script, size: 120, weight: 700, fill: C.ink })}${text('COUNTDOWN', 80, 340, { font: F.anton, size: 130, fill: C.ox, spacing: 6 })}</g>`;
    const from = days + 3, v = Math.max(days, Math.round(from - (from - days) * out3(prog(t, .8, 3))));
    const flip = (t * 3) % 1;
    s += `${rr(140, 480, 800, 560, 40, C.ink)}<line x1="140" y1="760" x2="940" y2="760" stroke="#000" stroke-width="6"/>${text(String(v), 540, 900, { font: F.anton, size: 420, fill: '#fff', anchor: 'middle' })}`;
    if (t < 3) s += `<rect x="140" y="${480 + 280 * flip}" width="800" height="4" fill="#fff" opacity=".2"/>`;
    s += `<g opacity="${fadeIn(t, 3)}">${text(days === 0 ? 'DAYS. IT’S TONIGHT.' : days === 1 ? 'DAY TO GO' : 'DAYS TO GO', 540, 1130, { font: F.anton, size: 74, fill: C.ink, anchor: 'middle', spacing: 4 })}</g>`;
    week.forEach((w, i) => {
      const x = 120 + i * 140, on = i === target, past = i < today, e = pop(t, 3.2 + i * .1, .35);
      s += `<g transform="${scaleAt(x, 1290, e)}"><circle cx="${x}" cy="1290" r="56" fill="${on ? C.ox : past ? '#c9b200' : '#fff'}" stroke="${C.ink}" stroke-width="4"/>${text(w, x, 1302, { font: F.anton, size: 34, fill: on ? '#fff' : C.ink, anchor: 'middle' })}</g>`;
      if (past) s += `<line x1="${x - 40}" y1="1330" x2="${x + 40}" y2="1250" stroke="${C.ink}" stroke-width="6" opacity="${fadeIn(t, 3.6 + i * .1)}"/>`;
    });
    s += `<g opacity="${fadeIn(t, 4.2)}">${text(ev.artist, 540, 1490, { font: F.serif, size: fit(ev.artist, 920, 72, .5), weight: 700, fill: C.ink, anchor: 'middle' })}${text(ev.theme || 'Live at HOD', 540, 1570, { font: F.script, size: 64, weight: 700, fill: C.ox, anchor: 'middle' })}</g>`;
    return s + footer(t, 4.8, `${ev.label} · hodclub.in`, { bg: C.ink, fg: '#fff' });
  };
  return { dur: 8, frame };
}
async function thisOrThat(story, d) {
  const { ev } = d;
  const pairs = [['Sofa', 'Dance floor'], ['Early night', 'Late night'], ['Scrolling', 'Dancing'], ['Maybe', `HOD ${ev.tonight ? 'tonight' : ev.wd}`]];
  const frame = t => {
    let s = grad('tot', '#8ef0d0', '#7aa8ff');
    s += `<g opacity="${fadeIn(t, 0)}">${text('THIS', 300, 260, { font: F.anton, size: 150, fill: C.ink, anchor: 'middle', spacing: 6 })}${text('or', 540, 250, { font: F.script, size: 110, weight: 700, fill: '#fff', anchor: 'middle' })}${text('THAT', 780, 260, { font: F.anton, size: 150, fill: C.ink, anchor: 'middle', spacing: 6 })}</g>`;
    pairs.forEach(([a, b], i) => {
      const at = .7 + i * 1.2, y = 470 + i * 290, e = out3(prog(t, at, at + .5)), c = out3(prog(t, at + .6, at + 1.1));
      s += `<g opacity="${e}" transform="translate(${(1 - e) * 80} 0)">${rr(70, y, 440, 210, 30, '#fff')}${rr(570, y, 440, 210, 30, '#fff')}${text('vs', 540, y + 125, { font: F.script, size: 52, weight: 700, fill: C.ink, anchor: 'middle' })}`;
      s += `${text(a, 290, y + 125, { font: F.sans, size: fit(a, 380, 50, .6), weight: 700, fill: '#999', anchor: 'middle', extra: c > .5 ? 'text-decoration="line-through"' : '' })}${text(b, 790, y + 125, { font: F.sans, size: fit(b, 380, 50, .6), weight: 700, fill: C.ink, anchor: 'middle' })}`;
      if (c > 0) s += `<ellipse cx="790" cy="${y + 105}" rx="230" ry="118" fill="none" stroke="${C.red}" stroke-width="8" stroke-dasharray="1100" stroke-dashoffset="${(1100 * (1 - c)).toFixed(0)}" transform="rotate(-4 790 ${y + 105})"/>`;
      s += '</g>';
    });
    s += `<g opacity="${fadeIn(t, 5.6)}">${text(`${ev.artist} · ${ev.label}`, 540, 1650, { font: F.serif, size: fit(`${ev.artist} · ${ev.label}`, 940, 54, .5), weight: 700, fill: C.ink, anchor: 'middle' })}</g>`;
    return s + footer(t, 5.8, 'Easy choice · hodclub.in', { bg: C.ink, fg: '#fff', y: 1710 });
  };
  return { dur: 8.5, frame };
}

// =============================================================== THURSDAY
async function weather(story, d) {
  const { ev } = d;
  const frame = t => {
    let s = grad('wx', '#2a1b5e', '#7d2a6b');
    for (let k = 0; k < 26; k++) { const r = K.rnd(k * 3 + 1), x = r() * W, sp = 500 + r() * 400, y = ((r() * H + t * sp) % (H + 200)) - 100; s += `<text x="${x.toFixed(0)}" y="${y.toFixed(0)}" font-family="${F.sans}" font-size="${(30 + r() * 30).toFixed(0)}" fill="#fff" opacity=".18">${k % 2 ? '♪' : '♫'}</text>`; }
    s += `<g opacity="${fadeIn(t, .1)}">${text('Koramangala', 540, 260, { font: F.sans, size: 56, weight: 700, fill: '#fff', anchor: 'middle' })}${text(`${d.dp.day} forecast for ${ev.tonight ? 'tonight' : ev.day}`, 540, 320, { font: F.sans, size: 34, fill: '#d9cdf2', anchor: 'middle' })}</g>`;
    const n = Math.round(100 * out3(prog(t, .6, 2)));
    s += `${text(n + '%', 540, 640, { font: F.sans, size: 260, fill: '#fff', anchor: 'middle' })}<g opacity="${fadeIn(t, 1.6)}">${text('chance of bass', 540, 730, { font: F.script, size: 96, weight: 700, fill: C.honey, anchor: 'middle' })}</g>`;
    const fl = (Math.floor(t * 3) % 5 === 0 && t > 2) ? 1 : 0;
    s += `<g transform="translate(540 930)" opacity="${fadeIn(t, 1.2)}"><ellipse cx="-40" cy="0" rx="120" ry="70" fill="#e9e3f7"/><ellipse cx="50" cy="-30" rx="110" ry="90" fill="#f5f1ff"/><ellipse cx="0" cy="30" rx="170" ry="60" fill="#f5f1ff"/><polygon points="0,70 -40,170 0,160 -20,250 60,130 15,140 40,70" fill="${C.gold}"/></g><rect width="${W}" height="${H}" fill="#fff" opacity="${fl * .12}"/>`;
    s += `<g opacity="${fadeIn(t, 2.4)}">${rr(80, 1110, 920, 300, 36, '#ffffff22')}${text('THE NIGHT, HOUR BY HOUR', 120, 1170, { font: F.mono, size: 28, weight: 700, fill: '#d9cdf2', spacing: 2 })}`;
    [['Arrive', 40], ['Build', 70], ['Drop', 95], ['Peak', 100]].forEach(([l, v], i) => { const x = 175 + i * 230, b = out3(prog(t, 2.6 + i * .25, 3.4 + i * .25)); s += `${rr(x - 16, 1340 - 110 * v / 100 * b, 32, 110 * v / 100 * b, 8, C.pink)}${text(l, x, 1390, { font: F.sans, size: 30, fill: '#d9cdf2', anchor: 'middle' })}`; });
    s += `</g><g opacity="${fadeIn(t, 4)}">${text(`${ev.label}${ev.theme ? ' · ' + ev.theme.toUpperCase() : ''}`, 540, 1500, { font: F.anton, size: fit(`${ev.label} · ${ev.theme}`, 960, 60, .45), fill: '#fff', anchor: 'middle', spacing: 2 })}${text(ev.artist + ', live at HOD', 540, 1570, { font: F.serif, size: fit(ev.artist + ', live at HOD', 940, 48, .5), weight: 700, fill: C.honey, anchor: 'middle', extra: 'font-style="italic"' })}</g>`;
    return s + footer(t, 4.8, 'Plan ahead · hodclub.in', { bg: '#fff' });
  };
  return { dur: 9, frame };
}
async function notificationStack(story, d) {
  const { ev } = d, base = await blurBase(d.a.photos[0] || d.a.poster, .5);
  const notes = [['GROUP CHAT', 'the usual suspects', `so what’s the plan for ${dayWord(ev)}?`], ['CALENDAR', ev.label, `${ev.artist} at HOD`], ['REMINDER', 'now', 'Outfit check. Charge your phone.'], ['HOD', 'hodclub.in', 'Guest list and tables are open']];
  const frame = t => {
    let s = `<rect width="${W}" height="${H}" fill="#000" opacity=".2"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(`${d.dp.day}, ${d.dp.n} ${d.dp.mon[0] + d.dp.mon.slice(1).toLowerCase()}`, 540, 230, { font: F.sans, size: 44, weight: 700, fill: '#fff', anchor: 'middle' })}${text('9:41', 540, 470, { font: F.sans, size: 250, fill: '#fff', anchor: 'middle' })}</g>`;
    notes.forEach(([app, sub, msg], i) => {
      const at = .8 + i * 1.1, e = back(prog(t, at, at + .5)), y = 640 + i * 230;
      s += `<g opacity="${clamp(e)}" transform="translate(0 ${(1 - e) * -120}) ${scaleAt(540, y + 90, .9 + .1 * clamp(e))}">${rr(70, y, 940, 200, 40, '#ffffffe6')}${rr(110, y + 40, 70, 70, 18, i === 3 ? C.ox : [C.pink, '#5b3fd1', C.gold][i])}${text(app[0], 145, y + 90, { font: F.anton, size: 40, fill: '#fff', anchor: 'middle' })}`;
      s += `${text(app, 210, y + 70, { font: F.sans, size: 30, weight: 700, fill: '#6b6b6b', spacing: 1 })}${text(sub, 970, y + 70, { font: F.sans, size: 26, fill: '#8a8a8a', anchor: 'end' })}${text(msg, 210, y + 135, { font: F.sans, size: fit(msg, 760, 40, .58), weight: 700, fill: C.ink })}</g>`;
    });
    s += `<g opacity="${fadeIn(t, 5.4)}">${text('Your weekend is calling.', 540, 1640, { font: F.script, size: 84, weight: 700, fill: '#fff', anchor: 'middle' })}</g>`;
    return s + footer(t, 5.8, 'Tap in · hodclub.in', { bg: '#fff', y: 1740 });
  };
  return { dur: 8, frame, base: { imageBuf: base, zoom: .05 } };
}
async function incomingCall(story, d) {
  const { ev } = d, base = await blurBase(d.a.poster, .45);
  const frame = t => {
    const acc = t > 4.2, e = out3(prog(t, 4.2, 4.8));
    let s = `<rect width="${W}" height="${H}" fill="#000" opacity=".35"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(acc ? 'connected · 00:0' + Math.min(9, Math.floor(t - 4.2)) : 'incoming call…', 540, 300, { font: F.sans, size: 40, fill: '#ddd', anchor: 'middle' })}${text('The Weekend', 540, 420, { font: F.sans, size: 96, weight: 700, fill: '#fff', anchor: 'middle' })}${text('mobile · HOD Koramangala', 540, 490, { font: F.sans, size: 34, fill: '#ccc', anchor: 'middle' })}</g>`;
    for (let k = 0; k < 3; k++) { const p = ((t * .8 + k / 3) % 1); if (!acc) s += `<circle cx="540" cy="850" r="${170 + p * 200}" fill="none" stroke="#fff" stroke-width="4" opacity="${(1 - p) * .5}"/>`; }
    s += `<circle cx="540" cy="850" r="170" fill="${C.ox}"/>${hodMark(445, 860, 1.5, C.gold)}`;
    if (acc) s += `<g opacity="${e}">${rr(90, 1110, 900, 300, 36, '#ffffffe6')}${text('“Come through ' + dayWord(ev) + '.', 540, 1200, { font: F.serif, size: 50, weight: 700, fill: C.ink, anchor: 'middle' })}${text(ev.artist + ' is on.”', 540, 1270, { font: F.serif, size: fit(ev.artist + ' is on.”', 820, 50, .5), weight: 700, fill: C.ink, anchor: 'middle' })}${text(ev.label + ' · imagined call', 540, 1360, { font: F.mono, size: 28, fill: '#6b6b6b', anchor: 'middle' })}</g>`;
    const wig = acc ? 0 : Math.sin(t * 20) * 6 * (Math.floor(t * 2) % 2);
    s += `<g opacity="${1 - e}"><circle cx="280" cy="1560" r="90" fill="#e5484d"/><path d="M240 1570 q40 -30 80 0" stroke="#fff" stroke-width="14" fill="none" stroke-linecap="round"/>${text('Decline', 280, 1710, { font: F.sans, size: 34, fill: '#fff', anchor: 'middle' })}</g>`;
    s += `<g transform="rotate(${wig} 800 1560) ${scaleAt(800, 1560, acc ? 1 + e * .1 : t > 3.9 ? .9 : 1)}"><circle cx="800" cy="1560" r="90" fill="#30a46c"/><path d="M760 1550 q40 30 80 0" stroke="#fff" stroke-width="14" fill="none" stroke-linecap="round"/></g>${text(acc ? '' : 'Accept', 800, 1710, { font: F.sans, size: 34, fill: '#fff', anchor: 'middle' })}`;
    return s + (acc ? footer(t, 5, 'Pick up · hodclub.in', { bg: '#30a46c', fg: '#fff', y: 1760 }) : '');
  };
  return { dur: 8, frame, base: { imageBuf: base, zoom: .05 } };
}
async function horoscope(story, d) {
  const { ev } = d, signs = '♈♉♊♋♌♍♎♏♐♑♒♓';
  const lines = [`The stars line up for ${ev.tonight ? 'tonight' : ev.day}.`, 'Expect good music,', 'better company', `and ${ev.artist}.`];
  const frame = t => {
    let s = grad('hz', '#120a3a', '#4a1a6b');
    for (let k = 0; k < 60; k++) { const r = K.rnd(k + 77); s += `<circle cx="${(r() * W).toFixed(0)}" cy="${(r() * H).toFixed(0)}" r="${(1 + r() * 2.5).toFixed(1)}" fill="#fff" opacity="${(.2 + .7 * Math.abs(Math.sin(t * 1.5 + k))).toFixed(2)}"/>`; }
    s += `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day, 540, 220, { font: F.script, size: 110, weight: 700, fill: C.honey, anchor: 'middle' })}${text('HOROSCOPE', 540, 340, { font: F.anton, size: 120, fill: '#fff', anchor: 'middle', spacing: 10 })}${text('for every sign · just for fun', 540, 400, { font: F.mono, size: 28, fill: '#cdbff0', anchor: 'middle' })}</g>`;
    const rot = t * 12;
    s += `<g transform="rotate(${rot.toFixed(1)} 540 800)" opacity="${fadeIn(t, .4)}"><circle cx="540" cy="800" r="300" fill="none" stroke="${C.honey}" stroke-width="3"/><circle cx="540" cy="800" r="220" fill="none" stroke="${C.honey}" stroke-width="2" opacity=".6"/>`;
    [...signs].forEach((g, i) => { const a = i / 12 * Math.PI * 2; s += text(g, (540 + 262 * Math.sin(a)).toFixed(0), (816 - 262 * Math.cos(a)).toFixed(0), { font: F.sans, size: 44, fill: '#fff', anchor: 'middle' }); });
    s += `</g>${star(540, 800, 70, C.gold, t * .5)}`;
    lines.forEach((l, i) => { s += `<g opacity="${fadeIn(t, 1.6 + i * .6)}">${text(l, 540, 1240 + i * 80, { font: F.serif, size: fit(l, 940, 56, .5), weight: 700, fill: i === 3 ? C.honey : '#fff', anchor: 'middle' })}</g>`; });
    s += `<g opacity="${fadeIn(t, 4.4)}">${text('Lucky place: HOD Koramangala   ·   Lucky day: ' + ev.wd, 540, 1590, { font: F.mono, size: 28, weight: 700, fill: '#cdbff0', anchor: 'middle' })}</g>`;
    return s + footer(t, 4.8, `${ev.label} · hodclub.in`, { bg: C.honey });
  };
  return { dur: 8.5, frame };
}

// =============================================================== FRIDAY (weekend: dark + gold)
async function outOfOffice(story, d) {
  const { ev } = d, art = await posterImg(d, 380, 480);
  const subj = `Out of office: ${ev.tonight ? d.dp.day : ev.day} ${ev.n} ${ev.mon[0] + ev.mon.slice(1).toLowerCase()}`;
  const body = ['Hi all,', 'I will be unreachable tonight.', `Reason: ${ev.theme ? ev.theme + ' with' : 'a night out with'}`, `${ev.artist} at HOD.`, 'Urgent? Find me on the dance floor.'].map(l => l.length > 34 ? l.slice(0, 33) + '…' : l);
  const frame = t => {
    let s = `${bg('#efe9e1')}${text(d.dp.day.toUpperCase(), 80, 220, { font: F.anton, size: 150, fill: C.ink, spacing: 4 })}${text('auto-reply on', 600, 220, { font: F.script, size: 80, weight: 700, fill: C.ox })}`;
    s += `${rr(60, 300, 960, 860, 28, '#fff', 'stroke="#d8cfc4" stroke-width="3"')}${rr(60, 300, 960, 90, 28, '#2b2a33')}<rect x="60" y="350" width="960" height="40" fill="#2b2a33"/>${text('New message', 110, 360, { font: F.sans, size: 34, weight: 700, fill: '#fff' })}`;
    s += `${text('To', 110, 460, { font: F.sans, size: 32, fill: '#8a8490' })}${text('everyone@work', 190, 460, { font: F.sans, size: 34, fill: C.ink })}<line x1="100" y1="490" x2="980" y2="490" stroke="#eee"/>`;
    s += `${text('Subject', 110, 560, { font: F.sans, size: 32, fill: '#8a8490' })}${text(typed(subj, t, .6, 24), 240, 560, { font: F.sans, size: fit(subj, 730, 34, .6), weight: 700, fill: C.ink })}<line x1="100" y1="590" x2="980" y2="590" stroke="#eee"/>`;
    let a = 2;
    body.forEach((l, i) => { const v = typed(l, t, a, 30); s += text(v, 110, 680 + i * 62, { font: F.serif, size: 42, fill: C.ink }); if (v.length && v.length < l.length && Math.floor(t * 4) % 2) s += `<rect x="${110 + v.length * 21}" y="${645 + i * 62}" width="4" height="44" fill="${C.ox}"/>`; a += l.length / 30 + .15; });
    const press = t > 8.2 && t < 8.5 ? .94 : 1, sent = t >= 8.5;
    s += `<g transform="${scaleAt(880, 1070, press)}">${rr(760, 1035, 220, 80, 40, sent ? '#2e7d4f' : '#2563eb')}${text(sent ? 'Sent ✓' : 'Send', 870, 1088, { font: F.sans, size: 36, weight: 700, fill: '#fff', anchor: 'middle' })}</g>`;
    const cx = 700 + 180 * out3(prog(t, 7.4, 8.2)), cy = 950 + 120 * out3(prog(t, 7.4, 8.2));
    if (t > 7.2 && t < 9) s += `<path d="M${cx} ${cy} l0 54 l14 -12 l10 24 l10 -4 l-10 -24 l18 0 z" fill="#111" stroke="#fff" stroke-width="3"/>`;
    const p = back(prog(t, 8.8, 9.6));
    s += `<g transform="translate(0 ${(1 - p) * 900}) rotate(-4 540 1450)">${rr(330, 1200, 420, 520, 18, '#fff', 'stroke="#000" stroke-width="2"')}${image(art, 350, 1220, 380, 480)}</g>`;
    s += `<g opacity="${fadeIn(t, 9.4)}">${pill(110, 1260, 'Weekend loading', { size: 30, bg: C.pink, k: .6 })}${pill(700, 1700, 'hodclub.in', { size: 30, bg: C.gold })}</g>`;
    return s;
  };
  return { dur: 12, frame };
}
async function laptopClose(story, d) {
  const { ev } = d;
  const frame = t => {
    let s = bg('#0f0c0a') + `<circle cx="540" cy="1100" r="700" fill="#22160c"/>`;
    const mins = Math.min(60, Math.floor(prog(t, .5, 3) * 60)), clock = mins < 60 ? `5:${String(mins).padStart(2, '0')} PM` : '6:00 PM';
    s += `<g opacity="${fadeIn(t, 0)}">${text(clock, 540, 300, { font: F.mono, size: 150, weight: 700, fill: mins < 60 ? '#fff' : C.gold, anchor: 'middle' })}${text(d.dp.day, 540, 390, { font: F.script, size: 80, weight: 700, fill: C.honey, anchor: 'middle' })}</g>`;
    const close = inout(prog(t, 3.4, 4.4)), sy = Math.cos(close * Math.PI / 2);
    s += `<g transform="translate(0 1180) scale(1 ${sy.toFixed(3)}) translate(0 -1180)">${rr(200, 600, 680, 580, 26, '#2a2a2e')}${rr(230, 630, 620, 520, 10, '#e9edf3')}`;
    for (let r = 0; r < 8; r++) for (let c = 0; c < 5; c++) s += `<rect x="${250 + c * 120}" y="${660 + r * 60}" width="110" height="50" fill="${(r + c) % 4 ? '#fff' : '#d6e4ff'}" stroke="#c8d0dc"/>`;
    s += `${rr(330, 860, 420, 120, 16, '#fff', 'stroke="#888" stroke-width="2"')}${text('Close all tabs?', 540, 935, { font: F.sans, size: 38, weight: 700, fill: C.ink, anchor: 'middle' })}</g>`;
    s += `<path d="M120 1180 L960 1180 L1010 1240 L70 1240Z" fill="#3a3a40"/>`;
    s += `<g opacity="${fadeIn(t, 4.5)}">${text('LOGGED OFF.', 540, 1400, { font: F.anton, size: 130, fill: '#fff', anchor: 'middle', spacing: 6 })}${text('Logged on: the weekend', 540, 1490, { font: F.script, size: 76, weight: 700, fill: C.gold, anchor: 'middle' })}</g>`;
    s += `<g opacity="${fadeIn(t, 5.2)}">${text(`${ev.when} · ${ev.artist}`, 540, 1600, { font: F.serif, size: fit(`${ev.when} · ${ev.artist}`, 940, 54, .5), weight: 700, fill: C.cream, anchor: 'middle' })}</g>`;
    return s + footer(t, 5.6, 'Weekend starts at hodclub.in', { y: 1700 });
  };
  return { dur: 8, frame };
}
async function cassette(story, d) {
  const { ev } = d;
  const tracks = ['01  Leave the office', '02  The group chat says yes', `03  ${ev.artist}`, '04  One more song', '05  Same time next week'];
  const frame = t => {
    let s = bg('#140d08') + `<circle cx="900" cy="300" r="380" fill="#3a1d0c"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day + ' mix', 80, 220, { font: F.script, size: 120, weight: 700, fill: C.gold })}${text('SIDE A · HOD', 80, 310, { font: F.mono, size: 36, weight: 700, fill: C.honey, spacing: 4 })}</g>`;
    const e = back(prog(t, .3, 1.1));
    s += `<g transform="translate(0 ${(1 - e) * 1200}) rotate(-3 540 700)">${rr(110, 420, 860, 540, 30, '#2a2a2a')}${rr(150, 460, 780, 230, 14, '#f3e3c3')}<rect x="150" y="560" width="780" height="10" fill="${C.gold}"/><rect x="150" y="575" width="780" height="10" fill="${C.ox}"/>`;
    s += `${text(`${ev.label} — ${ev.headline}`.slice(0, 34), 540, 530, { font: F.script, size: 56, weight: 700, fill: C.ink, anchor: 'middle' })}${text('HOD KORAMANGALA', 540, 660, { font: F.mono, size: 30, weight: 700, fill: C.ox, anchor: 'middle', spacing: 4 })}`;
    s += `${rr(260, 730, 560, 150, 75, '#1a1a1a')}`;
    [400, 680].forEach((cx, i) => { const r = t * (i ? 220 : 200); s += `<circle cx="${cx}" cy="805" r="62" fill="#e9e2d0"/><g transform="rotate(${r.toFixed(0)} ${cx} 805)">${[0, 60, 120, 180, 240, 300].map(a => `<rect x="${cx - 6}" y="757" width="12" height="28" fill="#1a1a1a" transform="rotate(${a} ${cx} 805)"/>`).join('')}</g>`; });
    s += `${rr(330, 900, 420, 40, 8, '#1f1f1f')}</g>`;
    tracks.forEach((tr, i) => { s += `<g opacity="${fadeIn(t, 1.8 + i * .7)}">${text(typed(tr, t, 1.8 + i * .7, 30), 140, 1120 + i * 96, { font: F.mono, size: fit(tr, 820, 46, .62), weight: 700, fill: i === 2 ? C.gold : C.cream })}</g>`; });
    return s + footer(t, 5.6, `Press play ${dayWord(ev)} · hodclub.in`, { y: 1710 });
  };
  return { dur: 8.5, frame };
}
async function liftDown(story, d) {
  const { ev } = d, pic = await photoImg(d, 0, 700, 1100);
  const floors = ['5', '4', '3', '2', '1', 'PF'];
  const frame = t => {
    let s = bg('#1a1512');
    const f = Math.min(floors.length - 1, Math.floor(prog(t, .6, 3.6) * floors.length)), open = inout(prog(t, 3.9, 5));
    s += `${rr(330, 120, 420, 170, 20, '#0a0a0a', `stroke="${C.gold}" stroke-width="4"`)}${text(floors[f], 540, 245, { font: F.mono, size: 110, weight: 700, fill: f === floors.length - 1 ? C.gold : '#ff5533', anchor: 'middle' })}<polygon points="${t < 3.6 ? '700,170 730,220 670,220' : ''}" fill="#ff5533" transform="rotate(180 700 195)"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text('going down to the', 540, 370, { font: F.script, size: 70, weight: 700, fill: C.honey, anchor: 'middle' })}</g>`;
    s += `${rr(180, 440, 720, 1120, 8, '#000')}<clipPath id="door"><rect x="190" y="450" width="700" height="1100"/></clipPath><g clip-path="url(#door)">${image(pic, 190, 450, 700, 1100)}<rect x="190" y="450" width="700" height="1100" fill="#000" opacity=".25"/>`;
    s += `<g opacity="${fadeIn(t, 5)}">${text('PARTY', 540, 950, { font: F.anton, size: 170, fill: '#fff', anchor: 'middle', spacing: 10 })}${text('FLOOR', 540, 1120, { font: F.anton, size: 170, fill: C.gold, anchor: 'middle', spacing: 10 })}</g>`;
    const dw = 350 * (1 - open);
    s += `<rect x="190" y="450" width="${dw}" height="1100" fill="#8d8a86"/><rect x="${890 - dw}" y="450" width="${dw}" height="1100" fill="#9a9792"/><line x1="${190 + dw}" y1="450" x2="${190 + dw}" y2="1550" stroke="#5c5a57" stroke-width="4"/></g>`;
    s += `<g opacity="${fadeIn(t, 5.4)}">${text(`${ev.when} · ${ev.artist}`, 540, 1650, { font: F.serif, size: fit(`${ev.when} · ${ev.artist}`, 960, 54, .5), weight: 700, fill: C.cream, anchor: 'middle' })}</g>`;
    return s + footer(t, 5.8, 'Doors open · hodclub.in', { y: 1720 });
  };
  return { dur: 8.5, frame };
}

// =============================================================== SATURDAY
async function magazine(story, d) {
  const { ev } = d;
  const frame = t => {
    let s = `${topShade(620, .55)}${shade(1100, H, .9)}`;
    const m = out3(prog(t, .2, 1.2));
    s += `<g opacity="${m}" transform="translate(0 ${(1 - m) * -60})">${text('HOD', 540, 420, { font: F.serif, size: 380, weight: 700, fill: C.cream, anchor: 'middle', spacing: 10 })}</g>`;
    s += `<g opacity="${fadeIn(t, .9)}">${text(`THE ${d.dp.day.toUpperCase()} ISSUE`, 90, 500, { font: F.mono, size: 30, weight: 700, fill: C.gold, spacing: 4 })}${text(`${String(ev.n).padStart(2, '0')} ${ev.mon} · KORAMANGALA`, 990, 500, { font: F.mono, size: 26, fill: C.cream, anchor: 'end', spacing: 2 })}</g>`;
    s += `<g opacity="${fadeIn(t, 1.8)}" transform="translate(${(1 - fadeIn(t, 1.8)) * -60} 0)">${text('Exclusive', 90, 670, { font: F.script, size: 84, weight: 700, fill: C.pink })}${text(ev.artist.toUpperCase(), 90, 860, { font: F.anton, size: fit(ev.artist, 900, 160, .5), fill: '#fff', spacing: 6 })}${ev.theme ? text(ev.theme, 90, 930, { font: F.serif, size: 54, weight: 700, fill: C.cream, extra: 'font-style="italic"' }) : ''}</g>`;
    [['DRESS CODE', 'Dress like you mean it'], ['THE MOVE', 'Front of the floor'], ['INSIDE', 'Guest list → hodclub.in']].forEach(([k, v], i) => {
      const e = fadeIn(t, 3 + i * .6), y = 1320 + i * 130;
      s += `<g opacity="${e}" transform="translate(${(1 - e) * 60} 0)">${rr(90, y - 44, 8, 92, 2, C.gold)}${text(k, 120, y - 6, { font: F.mono, size: 28, weight: 700, fill: C.gold, spacing: 3 })}${text(v, 120, y + 46, { font: F.serif, size: 48, weight: 700, fill: '#fff' })}</g>`;
    });
    s += `<g opacity="${fadeIn(t, 5)}">${rr(810, 1640, 190, 140, 6, '#fff')}${barcode(825, 1655, 160, 90, 77)}${text('ISSUE ' + ev.n, 905, 1768, { font: F.mono, size: 20, fill: C.ink, anchor: 'middle' })}</g>`;
    s += `<g transform="${scaleAt(880, 1110, pop(t, 4.2))} rotate(10 880 1110)"><circle cx="880" cy="1110" r="110" fill="${C.gold}"/>${text(ev.wd, 880, 1100, { font: F.anton, size: 64, fill: C.ink, anchor: 'middle' })}${text(ev.time || 'LATE', 880, 1160, { font: F.anton, size: fit(ev.time || 'LATE', 180, 48, .5), fill: C.ink, anchor: 'middle' })}</g>`;
    return s;
  };
  return { dur: 9, frame, base: { imageBuf: d.a.photos[0] || d.a.poster, zoom: .06 } };
}
async function dressCheck(story, d) {
  const { ev } = d;
  const items = ['Something you feel great in', 'Shoes you can dance in', 'A little shine', 'Your favourite people', `${ev.when}: ${ev.artist}`];
  const frame = t => {
    let s = bg('#0c0907') + `<rect x="40" y="40" width="1000" height="1840" fill="none" stroke="${C.gold}" stroke-width="3"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day, 540, 230, { font: F.script, size: 120, weight: 700, fill: C.gold, anchor: 'middle' })}${text('DRESS CHECK', 540, 360, { font: F.anton, size: 130, fill: C.cream, anchor: 'middle', spacing: 8 })}${text('no rules, just vibes', 540, 430, { font: F.mono, size: 30, fill: C.honey, anchor: 'middle', spacing: 3 })}</g>`;
    items.forEach((it, i) => {
      const y = 620 + i * 200, a = 1 + i * .9, last = i === items.length - 1;
      s += `<g opacity="${fadeIn(t, a - .5)}">${rr(120, y - 55, 90, 90, 12, 'none', `stroke="${C.gold}" stroke-width="4"`)}${tick(140, y - 12, out3(prog(t, a, a + .4)), C.gold, 1.4)}${text(it, 250, y + 10, { font: last ? F.anton : F.serif, size: fit(it, 700, last ? 54 : 50, .52), weight: 700, fill: last ? C.gold : C.cream, spacing: last ? 2 : 0 })}</g>`;
    });
    s += `${sparkle(900, 560, 30, t, 0, C.gold)}${sparkle(160, 1650, 24, t, 1.2, C.gold)}`;
    return s + footer(t, 5.6, 'Ready? hodclub.in', { y: 1700 });
  };
  return { dur: 8, frame };
}
async function mirrorSelfie(story, d) {
  const { ev } = d, pic = await photoImg(d, 0, 640, 1000);
  const frame = t => {
    let s = bg('#120c0a') + `<ellipse cx="540" cy="960" rx="470" ry="760" fill="#2a1c14"/>`;
    s += `<ellipse cx="540" cy="900" rx="400" ry="640" fill="none" stroke="${C.gold}" stroke-width="16"/><clipPath id="mir"><ellipse cx="540" cy="900" rx="392" ry="632"/></clipPath><g clip-path="url(#mir)"><rect x="140" y="260" width="800" height="1280" fill="#000"/>`;
    const tilt = -4 + 3 * Math.sin(t * 1.2);
    s += `<g transform="rotate(${tilt.toFixed(2)} 540 900)">${rr(210, 380, 660, 1040, 50, '#111')}${image(pic, 220, 400, 640, 1000)}${rr(230, 410, 80, 30, 15, '#000')}</g>`;
    const flash = Math.max(0, 1 - Math.abs(t - 2.6) * 4);
    s += `<circle cx="660" cy="430" r="${60 + flash * 600}" fill="#fff" opacity="${(flash * .85).toFixed(2)}"/><path d="M200 300 L500 1500" stroke="#fff" stroke-width="40" opacity=".06"/></g>`;
    s += `<g opacity="${fadeIn(t, 3)}">${text(`getting ready for ${ev.artist}`.slice(0, 40), 540, 1680, { font: F.script, size: fit(`getting ready for ${ev.artist}`, 960, 70, .42), weight: 700, fill: C.gold, anchor: 'middle' })}</g>`;
    s += `<g opacity="${fadeIn(t, 3.4)}">${text(`${ev.when} · HOD`, 540, 1770, { font: F.anton, size: 60, fill: C.cream, anchor: 'middle', spacing: 4 })}</g>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text('MIRROR CHECK', 540, 160, { font: F.mono, size: 40, weight: 700, fill: C.honey, anchor: 'middle', spacing: 8 })}</g>`;
    return s + `<g opacity="${fadeIn(t, 4)}">${pill(540, 1810, 'hodclub.in', { anchor: 'middle', size: 30 })}</g>`;
  };
  return { dur: 7.5, frame };
}
async function guestList(story, d) {
  const { ev } = d;
  const names = ['Tanvi + 2', 'Kabir + 1', 'Meher', 'Zoya + 3', 'Arjun'];
  const frame = t => {
    let s = bg('#0d0907') + `<circle cx="540" cy="1000" r="680" fill="#1f150d"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text('Are you on the', 540, 200, { font: F.script, size: 90, weight: 700, fill: C.honey, anchor: 'middle' })}${text('GUEST LIST?', 540, 320, { font: F.anton, size: 130, fill: C.cream, anchor: 'middle', spacing: 6 })}</g>`;
    const e = back(prog(t, .3, 1.1));
    s += `<g transform="translate(0 ${(1 - e) * 1400}) rotate(2 540 1000)">${rr(140, 420, 800, 1200, 30, '#6b4a2b')}${rr(180, 470, 720, 1110, 10, '#fbf6ec')}${rr(400, 400, 280, 100, 20, '#b9b2a8')}`;
    s += `${text('GUEST LIST', 540, 590, { font: F.anton, size: 64, fill: C.ink, anchor: 'middle', spacing: 4 })}${text(`${ev.label} · ${ev.artist}`.slice(0, 40), 540, 650, { font: F.mono, size: 26, weight: 700, fill: C.ox, anchor: 'middle' })}`;
    names.forEach((n, i) => { const y = 760 + i * 120; s += `<line x1="230" y1="${y + 20}" x2="850" y2="${y + 20}" stroke="#d8cdbd" stroke-width="2"/><g opacity="${fadeIn(t, 1.2 + i * .2)}">${text(n, 250, y, { font: F.script, size: 58, weight: 700, fill: '#2a2a6b' })}${tick(780, y - 18, out3(prog(t, 1.5 + i * .2, 1.9 + i * .2)), '#2e7d4f', 1)}</g>`; });
    const yy = 760 + names.length * 120, w = typed('YOU + your crew', t, 3.2, 10);
    s += `<line x1="230" y1="${yy + 20}" x2="850" y2="${yy + 20}" stroke="#d8cdbd" stroke-width="2"/>${text(w, 250, yy, { font: F.script, size: 64, weight: 700, fill: C.red })}`;
    if (t > 3.2 && t < 5) s += `<g transform="translate(${250 + w.length * 28} ${yy - 40}) rotate(30)"><rect x="0" y="-8" width="160" height="16" rx="6" fill="${C.gold}"/><polygon points="160,-8 190,0 160,8" fill="#333"/></g>`;
    const st = pop(t, 5.1, .4);
    s += `<g transform="${scaleAt(720, yy - 20, 1 + (1 - st) * 1.2)}" opacity="${Math.min(1, st)}"><circle cx="720" cy="${yy - 20}" r="70" fill="none" stroke="${C.red}" stroke-width="6"/>${text('IN', 720, yy, { font: F.anton, size: 64, fill: C.red, anchor: 'middle' })}</g></g>`;
    return s + footer(t, 5.4, 'Get on the list · hodclub.in', { y: 1720 });
  };
  return { dur: 8, frame };
}

// =============================================================== SUNDAY
async function receipt(story, d) {
  const { ev } = d;
  const rows = [['HOD KORAMANGALA', '', 'c'], [`${d.dp.label} · RECEIPT #${d.dp.n}${d.dp.mon.slice(0, 1)}`, '', 'c'], ['-', '', 'd'], [`1x ${ev.artist}`.slice(0, 28), '', ''], [ev.theme ? `1x ${ev.theme}`.slice(0, 28) : '1x Live at HOD', '', ''], ['1x Last dance of the weekend', '', ''], ['2x Best friends', '', ''], ['1x Monday', 'postponed', ''], ['-', '', 'd'], ['TOTAL', 'WORTH IT', 'b'], ['-', '', 'd'], ['Thank you. Come again.', '', 'c'], ['hodclub.in', '', 'c']];
  const frame = t => {
    let s = `${bg('#1a0d12')}<circle cx="540" cy="960" r="700" fill="${C.wine}" opacity=".7"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day + ',', 80, 230, { font: F.script, size: 130, weight: 700, fill: C.gold })}${text('ITEMISED.', 1000, 230, { font: F.anton, size: 110, fill: C.cream, spacing: 4, anchor: 'end' })}</g>`;
    s += rr(120, 330, 840, 60, 30, '#000');
    const L = out3(prog(t, .6, 6.5)) * 1150;
    s += `<defs><clipPath id="paper"><rect x="140" y="360" width="800" height="${L.toFixed(1)}"/></clipPath></defs><g clip-path="url(#paper)">${rr(160, 360, 760, 1150, 4, '#fbf8f1')}`;
    let y = 470;
    rows.forEach(([a, b, k]) => {
      if (k === 'd') s += `<line x1="200" y1="${y - 14}" x2="880" y2="${y - 14}" stroke="#555" stroke-width="3" stroke-dasharray="10 8"/>`;
      else if (k === 'c') s += text(a, 540, y, { font: F.mono, size: fit(a, 680, 34, .6), weight: 700, fill: C.ink, anchor: 'middle' });
      else if (k === 'b') s += text(a, 200, y + 10, { font: F.anton, size: 64, fill: C.ink }) + text(b, 880, y + 10, { font: F.anton, size: 64, fill: C.ox, anchor: 'end' });
      else s += text(a, 200, y, { font: F.mono, size: 36, fill: C.ink }) + text(b, 880, y, { font: F.mono, size: 32, fill: C.ox, anchor: 'end' });
      y += k === 'b' ? 110 : k === 'd' ? 50 : 72;
    });
    s += `${barcode(260, y + 10, 560, 110, 29)}</g>`;
    const st = pop(t, 7, .4);
    s += `<g transform="${scaleAt(760, 1420, 1 + (1 - st) * 1.2)} rotate(-12 760 1420)" opacity="${Math.min(1, st)}"><circle cx="760" cy="1420" r="105" fill="#fbf8f1" fill-opacity=".85" stroke="${C.red}" stroke-width="8"/>${text('PAID IN', 760, 1410, { font: F.anton, size: 44, fill: C.red, anchor: 'middle' })}${text('MEMORIES', 760, 1460, { font: F.anton, size: 44, fill: C.red, anchor: 'middle' })}</g>`;
    return s + footer(t, 7.6, `${ev.when} · hodclub.in`, { size: 32 });
  };
  return { dur: 10, frame };
}
async function postcard(story, d) {
  const { ev } = d, pic = await photoImg(d, 0, 760, 500);
  const frame = t => {
    let s = bg('#1d1410') + `<circle cx="200" cy="300" r="420" fill="#3a2418"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text('Greetings from', 540, 210, { font: F.script, size: 100, weight: 700, fill: C.honey, anchor: 'middle' })}${text('HOD', 540, 380, { font: F.anton, size: 200, fill: C.gold, anchor: 'middle', spacing: 14 })}</g>`;
    const flip = inout(prog(t, 3, 4)), sx = Math.abs(Math.cos(flip * Math.PI)), backSide = flip > .5;
    s += `<g transform="translate(540 0) scale(${sx.toFixed(3)} 1) translate(-540 0) rotate(-3 540 1000)">${rr(120, 640, 840, 600, 12, '#fbf4e6', 'stroke="#d7c6a6" stroke-width="3"')}`;
    if (!backSide) s += `${image(pic, 160, 680, 760, 500)}${rr(160, 1100, 760, 80, 0, '#000', 'opacity=".45"')}${text('KORAMANGALA · BENGALURU', 540, 1155, { font: F.mono, size: 32, weight: 700, fill: '#fff', anchor: 'middle', spacing: 4 })}`;
    else {
      s += `<line x1="560" y1="680" x2="560" y2="1200" stroke="#cbb994" stroke-width="3"/>${rr(820, 680, 110, 130, 6, C.ox)}${text('HOD', 875, 760, { font: F.anton, size: 40, fill: C.gold, anchor: 'middle' })}<circle cx="780" cy="800" r="60" fill="none" stroke="#8a6f55" stroke-width="3" opacity=".7"/>`;
      ['Wish you were here.', `${ev.tonight ? 'Tonight' : ev.day}:`, ev.artist, 'Come find us.'].forEach((l, i) => { s += text(l, 170, 760 + i * 90, { font: F.script, size: fit(l, 370, 56, .42), weight: 700, fill: '#2a2a6b' }); });
      [`HOD Koramangala`, ev.label, 'hodclub.in'].forEach((l, i) => { s += `<line x1="600" y1="${960 + i * 80}" x2="920" y2="${960 + i * 80}" stroke="#cbb994" stroke-width="2"/>${text(l, 610, 950 + i * 80, { font: F.mono, size: 26, weight: 700, fill: C.ink })}`; });
    }
    s += '</g>';
    return s + footer(t, 5, `${ev.when} · hodclub.in`, { y: 1500 });
  };
  return { dur: 8, frame };
}
async function polaroidWall(story, d) {
  const { ev } = d, pics = await Promise.all([0, 1, 2, 3].map(i => photoImg(d, i, 360, 380)));
  const caps = ['the weekend', 'your people', 'one more song', `see you ${ev.tonight ? 'tonight' : ev.wd.toLowerCase()}`];
  const spots = [[90, 420, -6], [590, 380, 5], [110, 1000, 4], [600, 960, -5]];
  const frame = t => {
    let s = bg('#2a1d16');
    for (let i = 0; i < 14; i++) { const x = i * 80 + 20; s += `<circle cx="${x}" cy="${130 + 30 * Math.sin(i * .8)}" r="12" fill="${C.honey}" opacity="${(.4 + .6 * Math.abs(Math.sin(t * 2 + i))).toFixed(2)}"/>`; }
    s += `<path d="M0 120 Q540 200 1080 120" stroke="#5a4a3a" stroke-width="3" fill="none"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day + ' wall', 540, 300, { font: F.script, size: 100, weight: 700, fill: C.gold, anchor: 'middle' })}</g>`;
    pics.forEach((p, i) => {
      const [x, y, r] = spots[i], e = back(prog(t, .5 + i * .6, 1.1 + i * .6));
      s += `<g transform="${scaleAt(x + 200, y + 250, e)} rotate(${r} ${x + 200} ${y + 250})">${rr(x + 6, y + 10, 400, 500, 4, '#000', 'opacity=".4"')}${rr(x, y, 400, 500, 4, '#fbf8f1')}${image(p, x + 20, y + 20, 360, 380)}${text(caps[i], x + 200, y + 460, { font: F.script, size: fit(caps[i], 360, 46, .42), weight: 700, fill: C.ink, anchor: 'middle' })}<circle cx="${x + 200}" cy="${y + 8}" r="14" fill="${C.red}"/></g>`;
    });
    s += `<g opacity="${fadeIn(t, 3.4)}">${text(`${ev.when} · ${ev.artist}`, 540, 1640, { font: F.serif, size: fit(`${ev.when} · ${ev.artist}`, 960, 54, .5), weight: 700, fill: C.cream, anchor: 'middle' })}</g>`;
    return s + footer(t, 3.8, 'Add yours · hodclub.in', { y: 1720 });
  };
  return { dur: 8, frame };
}
async function sunsetClock(story, d) {
  const { ev } = d;
  const frame = t => {
    const p = inout(prog(t, .3, 5));
    const mix = (a, b) => { const h = x => [1, 3, 5].map(i => parseInt(x.slice(i, i + 2), 16)); const A = h(a), B = h(b); return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * p).toString(16).padStart(2, '0')).join(''); };
    let s = `<defs><linearGradient id="sun" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mix('#ff9a5a', '#0b0a2a')}"/><stop offset="1" stop-color="${mix('#ffd27a', '#5a1a4a')}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#sun)"/>`;
    for (let k = 0; k < 40; k++) { const r = K.rnd(k + 11); s += `<circle cx="${(r() * W).toFixed(0)}" cy="${(r() * 900).toFixed(0)}" r="${(1 + r() * 2).toFixed(1)}" fill="#fff" opacity="${(p * (.3 + .6 * r())).toFixed(2)}"/>`; }
    s += `<circle cx="540" cy="${(1000 + p * 500).toFixed(0)}" r="200" fill="#ffcf5a" opacity="${(1 - p * .7).toFixed(2)}"/><rect y="1250" width="${W}" height="670" fill="#140a14"/>`;
    for (let i = 0; i < 9; i++) s += `<rect x="${i * 130}" y="${1150 - (i % 3) * 60}" width="110" height="${200 + (i % 3) * 60}" fill="#140a14"/><rect x="${i * 130 + 30}" y="${1200 - (i % 3) * 60}" width="20" height="20" fill="${C.honey}" opacity="${p.toFixed(2)}"/>`;
    s += `<g opacity="${fadeIn(t, 0)}">${text(d.dp.day, 540, 230, { font: F.script, size: 130, weight: 700, fill: '#fff', anchor: 'middle' })}${text(p < .5 ? 'SUNSET' : 'AFTER DARK', 540, 360, { font: F.anton, size: 120, fill: '#fff', anchor: 'middle', spacing: 8 })}</g>`;
    const hr = 6 + p * 4, mn = (hr % 1) * 60;
    s += `<circle cx="540" cy="680" r="170" fill="#ffffffd0"/><circle cx="540" cy="680" r="170" fill="none" stroke="${C.ink}" stroke-width="8"/>${[...Array(12)].map((_, i) => `<rect x="536" y="520" width="8" height="24" fill="${C.ink}" transform="rotate(${i * 30} 540 680)"/>`).join('')}`;
    s += `<rect x="534" y="590" width="12" height="94" rx="6" fill="${C.ink}" transform="rotate(${(hr * 30).toFixed(1)} 540 680)"/><rect x="537" y="545" width="6" height="139" rx="3" fill="${C.ox}" transform="rotate(${(mn * 6).toFixed(1)} 540 680)"/><circle cx="540" cy="680" r="12" fill="${C.ink}"/>`;
    s += `<g opacity="${fadeIn(t, 4.6)}">${text(ev.artist, 540, 1450, { font: F.serif, size: fit(ev.artist, 940, 70, .5), weight: 700, fill: '#fff', anchor: 'middle' })}${text(`${ev.when} · HOD Koramangala`, 540, 1530, { font: F.mono, size: 34, weight: 700, fill: C.honey, anchor: 'middle', spacing: 2 })}</g>`;
    return s + footer(t, 5, 'Stay for the night · hodclub.in', { y: 1680 });
  };
  return { dur: 8, frame };
}

const SIGNATURES = {
  MON: { 'music-player': musicPlayer, 'reset-checklist': resetChecklist, 'calendar-invite': calendarInvite, 'spinning-record': spinningRecord },
  TUE: { 'boarding-pass': boardingPass, 'invitation-card': invitationCard, 'cinema-ticket': cinemaTicket, 'cab-map': cabMap },
  WED: { conversation, poll, countdown, 'this-or-that': thisOrThat },
  THU: { weather, 'notification-stack': notificationStack, 'incoming-call': incomingCall, horoscope },
  FRI: { 'out-of-office': outOfOffice, 'laptop-close': laptopClose, cassette, 'lift-party-floor': liftDown },
  SAT: { magazine, 'dress-check': dressCheck, 'mirror-selfie': mirrorSelfie, 'guest-list': guestList },
  SUN: { receipt, postcard, 'polaroid-wall': polaroidWall, 'sunset-clock': sunsetClock },
};
const { PHOTOS } = require('./keys');
function design(key) {
  for (const day of Object.values(SIGNATURES)) if (day[key]) return day[key];
  return null;
}
module.exports = { SIGNATURES, PHOTOS, design, KEYS: Object.fromEntries(Object.entries(SIGNATURES).map(([k, v]) => [k, Object.keys(v)])) };
