'use strict';
// Daily static image: 8 completely different layouts (owner, 28 Nov 2026). The event poster is
// always shown whole and untouched; layout, line and colours rotate so no two days look alike.
const K = require('./kit');
const U = require('./ui');
const { C, F, W, H, text, image, fit, esc } = K;
const { rr, wrap, barcode } = U;
const Y = '#ffc900';

const LAYOUTS = ['magazine', 'ticket', 'street', 'polaroid', 'newspaper', 'lockscreen', 'bigdate', 'gallery'];
// Never "the group chat already agreed" (owner found it repetitive).
const LINES = [
  'Your weekend plans just got cancelled. You’re coming here.', 'Dress like you have somewhere to be. You do.', 'Sleep is overrated. This isn’t.',
  'Same city. Better night.', 'Main character energy. Bring it.', 'You, tonight, HOD. Non-negotiable.', 'Tell your Monday self we said sorry.',
  'Cancel the takeaway. Get the table.', 'Your playlist called. It wants a real sound system.', 'Last seen: HOD dance floor.',
  'The night is young. So are your excuses.', 'Bring the friend who never says no.', 'One more song. Said everyone, every time.',
  'Good music. Bad decisions. Great stories.', 'Heels optional. Showing up isn’t.', 'This is your sign. Literally.',
  'Your couch will survive one night without you.', 'Less scrolling. More dancing.', 'Koramangala, we have plans.',
  'Rated 10/10 by people who stayed till close.', 'Outfit ready? Then so are we.', 'Make memories you’ll half remember.',
  'Phones down. Hands up.', 'Not a party unless the floor shakes.', 'We saved you a spot on the floor.',
  'Plot twist: you actually go out tonight.', 'Weeknight? Never heard of it.', 'Your best night this month is on this poster.',
  'Come for one drink. Stay for the encore.', 'Bass, lights, your people. Sorted.',
];
const at = (list, i) => list[((i ?? 0) % list.length + list.length) % list.length];
const footerText = 'Guest list & tables · hodclub.in';
const R = (n, seed) => K.rnd(seed * 7919 + n)();

/** Poster fitted inside w×h (never cropped). */
async function fitPoster(buf, w, h) { return K.img(buf, w, h, { fit: 'inside' }); }
const centred = (p, x, y, w, h) => ({ x: Math.round(x + (w - p.w) / 2), y: Math.round(y + (h - p.h) / 2) });

async function magazine(d, line) {
  const p = await fitPoster(d.a.poster, 860, 1075), o = centred(p, 110, 380, 860, 1075), L = wrap(line, 24).slice(0, 3);
  let s = `<rect width="${W}" height="${H}" fill="#f2ede4"/>`;
  s += text('HOD', 540, 330, { font: F.anton, size: 330, fill: C.red, anchor: 'middle', spacing: 18 });
  s += text(`ISSUE ${d.dp.n} · ${d.dp.day.toUpperCase()} ${d.dp.n} ${d.dp.mon} · KORAMANGALA`, 540, 365, { font: F.mono, size: 24, weight: 700, fill: C.ink, anchor: 'middle', spacing: 3 });
  s += `${rr(o.x - 4, o.y - 4, p.w + 8, p.h + 8, 0, C.ink)}${image(p, o.x, o.y, p.w, p.h)}`;
  s += `<g transform="rotate(-8 900 470)">${rr(780, 420, 250, 100, 50, Y, 'stroke="#000" stroke-width="4"')}${text('COVER STORY', 905, 482, { font: F.anton, size: 34, fill: C.ink, anchor: 'middle', spacing: 2 })}</g>`;
  L.forEach((l, i) => { s += text(l, 80, 1560 + i * 82, { font: F.serif, size: fit(l, 900, 72, .5), weight: 700, fill: C.ink, extra: 'font-style="italic"' }); });
  s += barcode(800, 1780, 200, 70, d.dp.n * 31, C.ink) + text(footerText, 80, 1830, { font: F.sans, size: 30, weight: 700, fill: C.red });
  return s;
}
async function ticket(d, line) {
  const p = await fitPoster(d.a.poster, 760, 950), o = centred(p, 160, 230, 760, 950), L = wrap(line.toUpperCase(), 24).slice(0, 3);
  let s = `<rect width="${W}" height="${H}" fill="${C.wine}"/>`;
  for (let i = 0; i < 14; i++) s += `<circle cx="${(i * 173) % W}" cy="${(i * 311) % H}" r="${120 + (i % 4) * 40}" fill="${C.ox}" opacity=".35"/>`;
  s += `<path d="M100 140 H980 V1290 a40 40 0 0 0 0 80 V1800 H100 V1370 a40 40 0 0 0 0 -80 Z" fill="#fbf3e2"/>`;
  for (let x = 160; x < 940; x += 34) s += `<rect x="${x}" y="1328" width="18" height="4" fill="#b9a98c"/>`;
  s += text('ADMIT ONE', 540, 205, { font: F.anton, size: 46, fill: C.ox, anchor: 'middle', spacing: 10 });
  s += image(p, o.x, o.y, p.w, p.h);
  s += text(d.ev.tonight ? 'TONIGHT' : d.dp.label, 160, 1250, { font: F.anton, size: 60, fill: C.ink, spacing: 2 }) + text('HOD · KORAMANGALA', 920, 1250, { font: F.mono, size: 26, weight: 700, fill: C.ox, anchor: 'end' });
  L.forEach((l, i) => { s += text(l, 540, 1460 + i * 76, { font: F.anton, size: fit(l, 780, 66, .5), fill: i === L.length - 1 ? C.red : C.ink, anchor: 'middle', spacing: 2 }); });
  s += barcode(300, 1660, 480, 70, d.dp.n * 17, C.ink) + text(footerText, 540, 1775, { font: F.sans, size: 28, weight: 700, fill: C.ox, anchor: 'middle' });
  return s;
}
async function street(d, line) {
  const p = await fitPoster(d.a.poster, 800, 1000), o = centred(p, 140, 260, 800, 1000), L = wrap(line.toUpperCase(), 18).slice(0, 3);
  let s = `<rect width="${W}" height="${H}" fill="#5e5853"/>`;
  for (let r = 0; r < 40; r++) for (let c = 0; c < 7; c++) { const x = c * 180 - (r % 2) * 90, y = r * 50; s += `<rect x="${x + 3}" y="${y + 3}" width="174" height="44" fill="${['#6b625b', '#57504a', '#625a53'][(r * 7 + c) % 3]}"/>`; }
  s += `<g transform="rotate(-2.5 540 760)">${rr(o.x - 14, o.y - 14, p.w + 28, p.h + 28, 0, '#efe9dc')}${image(p, o.x, o.y, p.w, p.h)}`;
  s += `<path d="M${o.x - 14} ${o.y + p.h * .55} L${o.x + p.w + 14} ${o.y + p.h * .48}" stroke="#fff" stroke-opacity=".25" stroke-width="3"/>`;
  s += `<rect x="${o.x + p.w / 2 - 70}" y="${o.y - 40}" width="140" height="50" fill="#e8dfb8" opacity=".85" transform="rotate(4 ${o.x + p.w / 2} ${o.y})"/></g>`;
  s += `<g transform="rotate(-4 540 1550)">${L.map((l, i) => text(l, 540, 1460 + i * 118, { font: F.anton, size: fit(l, 980, 112, .5), fill: i % 2 ? Y : C.pink, anchor: 'middle', spacing: 3, extra: 'stroke="#000" stroke-width="5" paint-order="stroke"' })).join('')}</g>`;
  s += `${rr(150, 1790, 780, 76, 8, '#000')}${text(footerText, 540, 1842, { font: F.sans, size: 32, weight: 700, fill: '#fff', anchor: 'middle' })}`;
  return s;
}
async function polaroid(d, line) {
  const p = await fitPoster(d.a.poster, 700, 875), L = wrap(line, 18).slice(0, 4);
  let s = `<rect width="${W}" height="${H}" fill="#b88a55"/>`;
  for (let i = 0; i < 900; i++) s += `<circle cx="${(R(i, 3) * W).toFixed(0)}" cy="${(R(i, 5) * H).toFixed(0)}" r="${(2 + R(i, 7) * 4).toFixed(1)}" fill="${R(i, 9) > .5 ? '#9a6f40' : '#cfa06a'}"/>`;
  const fx = 130, fy = 180, fw = p.w + 80, fh = p.h + 240;
  s += `<g transform="rotate(-3 540 700)">${rr(fx + 14, fy + 18, fw, fh, 4, '#000', 'opacity=".35"')}${rr(fx, fy, fw, fh, 4, '#fdfcf7')}${image(p, fx + 40, fy + 40, p.w, p.h)}`;
  s += text(d.ev.tonight ? 'tonight ♥' : d.dp.day + ' night', fx + fw / 2, fy + p.h + 160, { font: F.script, size: 84, weight: 700, fill: '#1d2a6b', anchor: 'middle' }) + `</g>`;
  s += `<circle cx="540" cy="200" r="26" fill="${C.red}"/><circle cx="532" cy="192" r="8" fill="#fff" opacity=".6"/>`;
  s += `<g transform="rotate(5 760 1580)">${rr(520, 1330, 480, 470, 6, '#ffe873')}${L.map((l, i) => text(l, 760, 1440 + i * 84, { font: F.script, size: fit(l, 430, 70, .42), weight: 700, fill: C.ink, anchor: 'middle' })).join('')}</g>`;
  s += `${rr(70, 1700, 420, 120, 10, C.ink)}${text('GUEST LIST', 280, 1752, { font: F.anton, size: 40, fill: Y, anchor: 'middle', spacing: 3 })}${text('hodclub.in', 280, 1800, { font: F.sans, size: 32, weight: 700, fill: '#fff', anchor: 'middle' })}`;
  return s;
}
async function newspaper(d, line) {
  const p = await fitPoster(d.a.poster, 600, 750), L = wrap(line.toUpperCase(), 20).slice(0, 3);
  let s = `<rect width="${W}" height="${H}" fill="#ece6d6"/>`;
  s += text('The HOD Times', 540, 190, { font: F.serif, size: 120, weight: 700, fill: C.ink, anchor: 'middle' });
  s += `<rect x="60" y="225" width="960" height="4" fill="${C.ink}"/><rect x="60" y="275" width="960" height="2" fill="${C.ink}"/>`;
  s += text(`${d.dp.day.toUpperCase()}, ${d.dp.n} ${d.dp.mon}`, 60, 262, { font: F.mono, size: 24, weight: 700, fill: C.ink }) + text('KORAMANGALA EDITION · LATE NIGHT', 1020, 262, { font: F.mono, size: 24, weight: 700, fill: C.ink, anchor: 'end' });
  L.forEach((l, i) => { s += text(l, 540, 390 + i * 104, { font: F.anton, size: fit(l, 960, 100, .5), fill: C.ink, anchor: 'middle', spacing: 1 }); });
  const top = 390 + L.length * 104;
  s += `${rr(60, top, p.w, p.h, 0, '#000')}${image(p, 60, top, p.w, p.h)}`;
  s += text('Pictured: ' + (d.ev.tonight ? 'tonight' : d.dp.day) + '’s lineup at HOD.', 60, top + p.h + 40, { font: F.serif, size: 26, fill: '#333', extra: 'font-style="italic"' });
  for (let i = 0; i < Math.floor(p.h / 34); i++) s += `<rect x="690" y="${top + 10 + i * 34}" width="${330 - (i % 5 === 4 ? 120 : (i * 37) % 40)}" height="12" fill="#b9b2a1"/>`;
  s += text('EXTRA! EXTRA!', 855, top - 20, { font: F.anton, size: 36, fill: C.red, anchor: 'middle', spacing: 2 });
  s += `<rect x="60" y="1780" width="960" height="2" fill="${C.ink}"/>${text(footerText.toUpperCase(), 540, 1840, { font: F.anton, size: 40, fill: C.ink, anchor: 'middle', spacing: 3 })}`;
  return s;
}
async function lockscreen(d, line) {
  const bgp = await K.img(d.a.poster, W, H, { blur: 40, modulate: { brightness: .55 } }), p = await fitPoster(d.a.poster, 820, 720);
  let s = image(bgp, 0, 0, W, H) + `<rect width="${W}" height="${H}" fill="#000" opacity=".25"/>`;
  s += text(`${d.dp.day}, ${d.dp.n} ${d.dp.mon[0] + d.dp.mon.slice(1).toLowerCase()}`, 540, 200, { font: F.sans, size: 40, weight: 700, fill: '#fff', anchor: 'middle' });
  s += text('9:41', 540, 400, { font: F.sans, size: 210, weight: 700, fill: '#fff', anchor: 'middle' });
  const card = (y, h, app, when, title, body) => `${rr(60, y, 960, h, 44, '#fff', 'opacity=".9"')}${rr(96, y + 34, 70, 70, 16, C.ink)}${text('HOD', 131, y + 80, { font: F.anton, size: 28, fill: C.gold, anchor: 'middle' })}${text(app, 190, y + 66, { font: F.sans, size: 30, weight: 700, fill: '#333' })}${text(when, 980, y + 66, { font: F.sans, size: 28, fill: '#666', anchor: 'end' })}${wrap(title, 34).slice(0, 2).map((l, i) => text(l, 190, y + 120 + i * 48, { font: F.sans, size: 38, weight: 700, fill: '#000' })).join('')}${body ? text(body, 190, y + 120 + Math.min(2, wrap(title, 34).length) * 48, { font: F.sans, size: 32, fill: '#333' }) : ''}`;
  s += card(500, 220, 'HOD', 'now', line, '');
  s += `${rr(60, 750, 960, p.h + 140, 44, '#fff', 'opacity=".9"')}${text((d.ev.tonight ? 'Tonight' : d.dp.day) + ' at HOD', 100, 815, { font: F.sans, size: 34, weight: 700, fill: '#000' })}${image(p, 60 + (960 - p.w) / 2, 850, p.w, p.h)}`;
  s += card(Math.min(1640, 760 + p.h + 160), 200, 'Guest list', '1m ago', 'Tables & guest list open', 'hodclub.in');
  s += `<rect x="390" y="1880" width="300" height="10" rx="5" fill="#fff"/>`;
  return s;
}
async function bigdate(d, line) {
  const p = await fitPoster(d.a.poster, 640, 800), L = wrap(line.toUpperCase(), 14).slice(0, 4);
  let s = `<rect width="${W}" height="${H}" fill="${C.ink}"/><rect width="${W}" height="820" fill="${Y}"/>`;
  s += text(String(d.dp.n), 50, 720, { font: F.anton, size: 640, fill: C.ink, spacing: -10 });
  s += text(d.dp.day.toUpperCase(), 1030, 160, { font: F.anton, size: fit(d.dp.day, 380, 90, .5), fill: C.ink, anchor: 'end', spacing: 2 }) + text(d.dp.mon, 1030, 270, { font: F.anton, size: 96, fill: C.red, anchor: 'end', spacing: 4 });
  if (d.ev.tonight) s += `${rr(760, 320, 260, 80, 40, C.ink)}${text('TONIGHT', 890, 375, { font: F.anton, size: 42, fill: Y, anchor: 'middle', spacing: 3 })}`;
  s += `${rr(380 - 10, 860 - 10, p.w + 20, p.h + 20, 0, Y)}${image(p, 380, 860, p.w, p.h)}`;
  L.forEach((l, i) => { s += text(l, 50, 940 + i * 110, { font: F.anton, size: fit(l, 300, 92, .5), fill: i === L.length - 1 ? C.pink : '#fff', spacing: 1 }); });
  s += text(footerText, 540, 1820, { font: F.sans, size: 36, weight: 700, fill: Y, anchor: 'middle' });
  return s;
}
async function gallery(d, line) {
  const p = await fitPoster(d.a.poster, 660, 825), o = centred(p, 210, 250, 660, 825), L = wrap(line, 34).slice(0, 2);
  let s = `<defs><radialGradient id="spot" cx=".5" cy=".3" r=".7"><stop offset="0" stop-color="#3b4a3f"/><stop offset="1" stop-color="#121813"/></radialGradient>`
    + `<linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f7d77a"/><stop offset=".5" stop-color="#a8761f"/><stop offset="1" stop-color="#f3c85a"/></linearGradient></defs>`;
  s += `<rect width="${W}" height="${H}" fill="url(#spot)"/><path d="M380 0 L700 0 L900 1300 L180 1300 Z" fill="#fff" opacity=".05"/>`;
  s += `${rr(o.x - 70, o.y - 70, p.w + 140, p.h + 140, 6, 'url(#gold)')}${rr(o.x - 42, o.y - 42, p.w + 84, p.h + 84, 2, '#6b4a12')}${rr(o.x - 34, o.y - 34, p.w + 68, p.h + 68, 0, '#f1ead8')}${image(p, o.x, o.y, p.w, p.h)}`;
  const py = o.y + p.h + 150;
  s += `${rr(200, py, 680, 300, 6, '#f4efe2')}${text(d.ev.headline || 'Tonight at HOD', 240, py + 70, { font: F.serif, size: fit(d.ev.headline || '', 600, 44, .5), weight: 700, fill: C.ink })}`;
  s += text(`HOD, Koramangala · ${d.dp.day} ${d.dp.n} ${d.dp.mon}`, 240, py + 115, { font: F.serif, size: 28, fill: '#555', extra: 'font-style="italic"' });
  L.forEach((l, i) => { s += text(l, 240, py + 180 + i * 46, { font: F.serif, size: fit(l, 600, 36, .48), fill: C.ink }); });
  s += text(footerText, 540, 1850, { font: F.sans, size: 32, weight: 700, fill: C.honey, anchor: 'middle' });
  return s;
}
const DRAW = { magazine, ticket, street, polaroid, newspaper, lockscreen, bigdate, gallery };

async function staticPoster(story, d) {
  // An edited headline replaces the rotating line (the poster itself stays untouched).
  const line = d.edits?.title || at(LINES, story.lineIndex);
  const layout = DRAW[story.staticLayout] ? story.staticLayout : null;
  if (!layout) return require('./offers').staticPoster(story, d); // batches made before the 8 layouts
  const body = await DRAW[layout](d, line);
  return { dur: 1, frame: () => body, still: true, uses: ['title'] };
}
module.exports = { staticPoster, LAYOUTS, LINES, esc };
