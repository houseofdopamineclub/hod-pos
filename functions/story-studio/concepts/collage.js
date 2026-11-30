'use strict';
// Girls collage video (owner, 30 Nov 2026): 5-6 s, real HOD photos of women guests moving on the beat.
// Runs on the days without the ladies' drinks Story. 12 layouts x 3 motions x 4 palettes; the lineup
// never repeats a combination within 30 days or a layout within 7, and photos are not reused within 30.
const K = require('./kit');
const U = require('./ui');
const { C, F, W, H, prog, out3, inout, clamp, text, image, fit } = K;
const { rr, pop, fadeIn, scaleAt, star, sparkle, wrap } = U;

const LAYOUTS = ['photobooth', 'filmstrip', 'grid', 'polaroids', 'split', 'deck', 'bento', 'bubbles', 'diagonal', 'zine', 'cameraroll', 'spotlight'];
const MOTIONS = ['pop', 'slide', 'drop'];
const PALETTES = ['hot', 'night', 'lemon', 'lilac'];
const PAL = {
  hot: { bg: '#ff90e8', acc: '#ffc900', ink: '#1b1416', paper: '#ffffff', head: '#1b1416', script: '#7a0057' },
  night: { bg: '#120a0d', acc: '#ff90e8', ink: '#f6eedd', paper: '#f6eedd', head: '#f6eedd' },
  lemon: { bg: '#ffc900', acc: '#ff4f8b', ink: '#000000', paper: '#ffffff', head: '#000000', script: '#c2005e' },
  lilac: { bg: '#c9b6ff', acc: '#ff5a36', ink: '#120a0d', paper: '#fdfcf7', head: '#120a0d', script: '#4b1fa8' },
};
// Never about drinks (that offer has its own Wed/Thu Story).
const HEADS = [
  ['Girls’', 'NIGHT OUT.'], ['Main character', 'ENERGY.'], ['Bestie', 'APPROVED.'], ['Proof we', 'HAD FUN.'], ['Dressed up.', 'SHOWED UP.'],
  ['Your girls.', 'OUR FLOOR.'], ['Glam squad', 'ASSEMBLED.'], ['Too cute to', 'STAY HOME.'], ['Camera roll', 'GOALS.'], ['Plans with', 'THE GIRLS.'],
  ['Dance floor', 'DIVAS.'], ['Weekend', 'MOOD.'], ['She came.', 'SHE DANCED.'], ['Pretty little', 'CHAOS.'], ['Heels on.', 'VOLUME UP.'],
  ['Golden hour,', 'HOD HOUR.'], ['Girls just wanna', 'HAVE FUN.'], ['Squad', 'GOALS.'], ['Smile, you’re', 'AT HOD.'], ['The girls', 'ARE HERE.'],
  ['Ladies', 'FIRST.'], ['Saved by', 'THE BEAT.'], ['No bad', 'ANGLES.'], ['Sparkle', 'SEASON.'], ['Night out,', 'LOOKS IN.'],
  ['Queens of', 'KORAMANGALA.'], ['Tag your', 'BESTIE.'], ['Collect', 'MOMENTS.'], ['All glam,', 'NO DRAMA.'], ['Made for', 'THE FLOOR.'],
  ['Bring your', 'GIRL GANG.'], ['The prettiest', 'PLAN.'],
];
// Photos each layout needs (the renderer uses fewer only down to MIN).
const NEED = { photobooth: 4, filmstrip: 6, grid: 4, polaroids: 5, split: 3, deck: 5, bento: 4, bubbles: 5, diagonal: 4, zine: 4, cameraroll: 6, spotlight: 4 };
const MIN = 3, DUR = 5.6, BEAT = .42;
const at = (list, i) => list[((i ?? 0) % list.length + list.length) % list.length];

/** Entry transform for photo i under the chosen motion (beat-staggered). */
function enter(motion, t, i, cx, cy, delay = .25) {
  const a = delay + i * BEAT, p = out3(prog(t, a, a + .45));
  if (p <= 0) return null;
  if (motion === 'slide') return `translate(${((1 - p) * (i % 2 ? 1100 : -1100)).toFixed(1)} 0)`;
  if (motion === 'drop') return `translate(0 ${((1 - p) * -1500).toFixed(1)}) rotate(${((1 - p) * (i % 2 ? 14 : -14)).toFixed(2)} ${cx} ${cy})`;
  return scaleAt(cx, cy, pop(t, a, .45));
}
const wrapIn = (tr, body) => tr == null ? '' : `<g transform="${tr}">${body}</g>`;
/** Beat flash on each photo landing. */
const flash = (t, n, delay = .25) => { let f = 0; for (let i = 0; i < n; i++) { const a = delay + i * BEAT + .3; if (t >= a && t < a + .14) f = Math.max(f, 1 - (t - a) / .14); } return f ? `<rect width="${W}" height="${H}" fill="#fff" opacity="${(.22 * f).toFixed(3)}"/>` : ''; };
function head(h, pal, x, y, t, o = {}) {
  const anchor = o.anchor || 'start', size = o.size || 150, maxW = o.maxW || 920, p = fadeIn(t, o.at ?? .1, .5);
  return `<g opacity="${p.toFixed(3)}" transform="translate(0 ${((1 - p) * 30).toFixed(1)})">`
    + text(h[0], x, y, { font: F.script, size: fit(h[0], maxW, size * .62, .42), weight: 700, fill: o.scriptFill || pal.script || pal.acc, anchor, extra: o.stroke ? `stroke="${o.stroke}" stroke-width="4" paint-order="stroke"` : '' })
    + text(h[1], x, y + size * .95, { font: F.anton, size: fit(h[1], maxW, size, .5), fill: o.fill || pal.head, anchor, spacing: 3, extra: o.stroke ? `stroke="${o.stroke}" stroke-width="5" paint-order="stroke"` : '' })
    + '</g>';
}
const foot = (t, pal, o = {}) => {
  const p = fadeIn(t, o.at ?? 2.4), y = o.y || 1800;
  return `<g opacity="${p.toFixed(3)}">${rr(170, y - 52, 740, 76, 38, o.bg || pal.ink)}${text('Guest list & tables · hodclub.in', 540, y - 2, { font: F.sans, size: 32, weight: 700, fill: o.fg || pal.bg, anchor: 'middle' })}</g>`;
};
const tag = (t, pal, x, y, s, rot = -8) => `<g transform="${scaleAt(x, y, pop(t, 2, .5))} rotate(${rot} ${x} ${y})">${rr(x - 150, y - 44, 300, 80, 40, pal.acc, 'stroke="#000" stroke-width="4"')}${text(s, x, y + 12, { font: F.anton, size: fit(s, 260, 40, .55), fill: '#000', anchor: 'middle', spacing: 2 })}</g>`;
const clip = (id, inner) => `<defs><clipPath id="${id}">${inner}</clipPath></defs>`;

const L = {
  async photobooth(d, ps, pal, m, h) {
    const pics = await Promise.all(ps.slice(0, 4).map(b => K.img(b, 500, 310, { position: 'attention' })));
    return t => {
      let s = `<rect width="${W}" height="${H}" fill="${pal.bg}"/>${head(h, pal, 540, 190, t, { anchor: 'middle', size: 130 })}`;
      s += `<g transform="rotate(-4 540 1080)">${rr(270, 400, 540, 1380, 8, pal.paper, 'stroke="#000" stroke-width="4"')}`;
      pics.forEach((p, i) => { const y = 420 + i * 330; s += wrapIn(enter(m, t, i, 540, y + 155), `${rr(290, y, 500, 310, 0, '#000')}${image(p, 290, y, 500, 310)}`); });
      s += `${text('HOD · PHOTO BOOTH', 540, 1755, { font: F.mono, size: 26, weight: 700, fill: '#000', anchor: 'middle', spacing: 4 })}</g>${tag(t, pal, 880, 560, 'SAY CHEESE', 10)}`;
      return s + flash(t, pics.length) + foot(t, pal, { y: 1880 });
    };
  },
  async filmstrip(d, ps, pal, m, h) {
    const pics = await Promise.all(ps.slice(0, 6).map(b => K.img(b, 620, 470, { position: 'attention' })));
    const n = pics.length, FH = 540, total = n * FH;
    return t => {
      const off = inout(prog(t, .2, DUR - .4)) * Math.max(0, total - 1100) - 200 * (1 - out3(prog(t, 0, .6)));
      let s = `<rect width="${W}" height="${H}" fill="${pal.bg}"/><g transform="rotate(${m === 'slide' ? -3 : m === 'drop' ? 3 : 0} 540 960)"><rect x="190" y="-200" width="700" height="${H + 400}" fill="#0b0b0b"/>`;
      for (let k = 0; k < 44; k++) { const y = ((k * 60 - off) % (H + 400) + H + 400) % (H + 400) - 200; s += rr(206, y, 26, 34, 5, '#3a3a3a') + rr(848, y, 26, 34, 5, '#3a3a3a'); }
      pics.forEach((p, i) => { const y = 520 + i * FH - off; if (y < -500 || y > H) return; s += image(p, 230, y, 620, 470); });
      s += `</g><rect width="${W}" height="440" fill="${pal.bg}"/>${head(h, pal, 540, 190, t, { anchor: 'middle', size: 130 })}<rect y="1720" width="${W}" height="200" fill="${pal.bg}"/>`;
      return s + foot(t, pal, { at: 1.2 });
    };
  },
  async grid(d, ps, pal, m, h) {
    const pics = await Promise.all(ps.slice(0, 4).map(b => K.img(b, 460, 600, { position: 'attention' })));
    const pos = [[60, 460], [560, 460], [60, 1090], [560, 1090]];
    return t => {
      let s = `<rect width="${W}" height="${H}" fill="${pal.bg}"/>${head(h, pal, 70, 200, t, { size: 140 })}`;
      pics.forEach((p, i) => { const [x, y] = pos[i % 4]; s += wrapIn(enter(m, t, i, x + 230, y + 300), `${rr(x - 6, y - 6, 472, 612, 4, pal.ink)}${image(p, x, y, 460, 600)}`); });
      s += `${star(990, 430, 54, pal.acc, t * .6)}${sparkle(80, 1060, 30, t, 1, pal.acc)}`;
      return s + flash(t, pics.length) + foot(t, pal, { y: 1820 });
    };
  },
  async polaroids(d, ps, pal, m, h) {
    const pics = await Promise.all(ps.slice(0, 5).map(b => K.img(b, 400, 440, { position: 'attention' })));
    const spots = [[90, 470, -8], [560, 430, 7], [320, 820, -3], [80, 1170, 6], [560, 1150, -7]];
    return t => {
      let s = `<rect width="${W}" height="${H}" fill="${pal.bg}"/>${head(h, pal, 540, 190, t, { anchor: 'middle', size: 130 })}`;
      pics.forEach((p, i) => { const [x, y, r] = spots[i % 5], cx = x + 220, cy = y + 260;
        s += wrapIn(enter(m === 'pop' ? 'drop' : m, t, i, cx, cy), `<g transform="rotate(${r} ${cx} ${cy})">${rr(x + 10, y + 14, 440, 540, 4, '#000', 'opacity=".25"')}${rr(x, y, 440, 540, 4, pal.paper)}${image(p, x + 20, y + 20, 400, 440)}</g>`); });
      return s + flash(t, pics.length) + foot(t, pal, { y: 1850 });
    };
  },
  async split(d, ps, pal, m, h) {
    const pics = await Promise.all(ps.slice(0, 3).map(b => K.img(b, 360, 1920, { position: 'attention' })));
    return t => {
      let s = `<rect width="${W}" height="${H}" fill="#000"/>`;
      pics.forEach((p, i) => { const dir = i % 2 ? 1 : -1, pr = out3(prog(t, .1 + i * BEAT, .55 + i * BEAT));
        if (pr > 0) s += `<g transform="translate(0 ${((1 - pr) * dir * 1920).toFixed(1)})">${image(p, i * 360, 0, 360, 1920)}</g>`; });
      s += `<rect x="358" width="4" height="${H}" fill="${pal.acc}"/><rect x="718" width="4" height="${H}" fill="${pal.acc}"/>`;
      const b = fadeIn(t, 1.6, .4);
      s += `<g opacity="${b.toFixed(3)}">${rr(0, 760, W, 400, 0, pal.bg)}</g>${head(h, pal, 540, 900, t, { anchor: 'middle', size: 150, at: 1.8 })}`;
      return s + foot(t, pal, { y: 1820, bg: pal.bg, fg: pal.ink, at: 2.2 });
    };
  },
  async deck(d, ps, pal, m, h) {
    const pics = await Promise.all(ps.slice(0, 5).map(b => K.img(b, 720, 940, { position: 'attention' })));
    return t => {
      let s = `<rect width="${W}" height="${H}" fill="${pal.bg}"/>${head(h, pal, 540, 220, t, { anchor: 'middle', size: 140 })}`;
      pics.forEach((p, i) => { const r = (i % 2 ? 1 : -1) * (2 + i * 1.5);
        s += wrapIn(enter(m, t, i, 540, 1000, .2), `<g transform="rotate(${r} 540 1000)">${rr(160, 510, 760, 980, 10, pal.paper, 'stroke="#000" stroke-width="3"')}${image(p, 180, 530, 720, 940)}</g>`); });
      return s + flash(t, pics.length, .2) + tag(t, pal, 850, 1560, 'GIRLS’ NIGHT', -6) + foot(t, pal, { y: 1820 });
    };
  },
  async bento(d, ps, pal, m, h) {
    const big = await K.img(ps[0], 960, 900, { position: 'attention' });
    const small = await Promise.all(ps.slice(1, 4).map(b => K.img(b, 300, 420, { position: 'attention' })));
    return t => {
      let s = `<rect width="${W}" height="${H}" fill="${pal.bg}"/>${head(h, pal, 60, 190, t, { size: 130 })}`;
      s += wrapIn(enter(m, t, 0, 540, 860), `${rr(54, 404, 972, 912, 28, pal.ink)}<g clip-path="url(#bb)">${image(big, 60, 410, 960, 900)}</g>${clip('bb', rr(60, 410, 960, 900, 24, '#fff'))}`);
      small.forEach((p, i) => { const x = 60 + i * 330; s += wrapIn(enter(m, t, i + 1, x + 150, 1550), `${rr(x - 6, 1334, 312, 432, 24, pal.ink)}<g clip-path="url(#bs${i})">${image(p, x, 1340, 300, 420)}</g>${clip('bs' + i, rr(x, 1340, 300, 420, 20, '#fff'))}`); });
      return s + flash(t, small.length + 1) + `<g opacity="${fadeIn(t, 2.4)}">${text('hodclub.in · guest list & tables', 540, 1860, { font: F.sans, size: 32, weight: 700, fill: pal.ink, anchor: 'middle' })}</g>`;
    };
  },
  async bubbles(d, ps, pal, m, h) {
    const spec = [[330, 700, 250], [770, 620, 190], [760, 1060, 230], [300, 1210, 200], [560, 1450, 170]];
    const pics = await Promise.all(ps.slice(0, 5).map((b, i) => K.img(b, spec[i][2] * 2, spec[i][2] * 2, { position: 'attention' })));
    return t => {
      let s = `<rect width="${W}" height="${H}" fill="${pal.bg}"/>`;
      for (let k = 0; k < 14; k++) s += `<circle cx="${(k * 197) % W}" cy="${380 + (k * 263) % 1400}" r="${14 + (k % 3) * 10}" fill="${pal.acc}" opacity=".45"/>`;
      s += head(h, pal, 540, 210, t, { anchor: 'middle', size: 130 });
      pics.forEach((p, i) => { const [cx, cy, r] = spec[i];
        s += wrapIn(enter(m, t, i, cx, cy), `<circle cx="${cx}" cy="${cy}" r="${r + 12}" fill="${pal.paper}" stroke="#000" stroke-width="4"/>${clip('bc' + i, `<circle cx="${cx}" cy="${cy}" r="${r}"/>`)}<g clip-path="url(#bc${i})">${image(p, cx - r, cy - r, r * 2, r * 2)}</g>`); });
      return s + flash(t, pics.length) + foot(t, pal, { y: 1820 });
    };
  },
  async diagonal(d, ps, pal, m, h) {
    const pics = await Promise.all(ps.slice(0, 4).map(b => K.img(b, 1080, 1920, { position: 'attention' })));
    const n = pics.length, band = H / n, sk = 160;
    return t => {
      let s = `<rect width="${W}" height="${H}" fill="${pal.bg}"/>`;
      pics.forEach((p, i) => { const y0 = i * band, poly = `0,${y0 + sk / 2} ${W},${y0 - sk / 2} ${W},${y0 + band - sk / 2} 0,${y0 + band + sk / 2}`;
        const pr = out3(prog(t, .15 + i * BEAT, .6 + i * BEAT)); if (pr <= 0) return;
        s += `${clip('dg' + i, `<polygon points="${poly}"/>`)}<g transform="translate(${((1 - pr) * (i % 2 ? W : -W)).toFixed(1)} 0)"><g clip-path="url(#dg${i})">${image(p, 0, 0, W, H)}</g><polygon points="${poly}" fill="none" stroke="${pal.acc}" stroke-width="10"/></g>`; });
      const b = fadeIn(t, 1.9, .4);
      s += `<g opacity="${b.toFixed(3)}" transform="rotate(-6 540 960)">${rr(40, 790, 1000, 330, 0, pal.bg, 'stroke="#000" stroke-width="5"')}</g><g transform="rotate(-6 540 960)">${head(h, pal, 540, 920, t, { anchor: 'middle', size: 140, at: 2 })}</g>`;
      return s + foot(t, pal, { y: 1840, at: 2.4 });
    };
  },
  async zine(d, ps, pal, m, h) {
    const pics = await Promise.all(ps.slice(0, 4).map(b => K.img(b, 420, 470, { position: 'attention' })));
    const spots = [[80, 430, -5, 'cuties'], [580, 480, 6, 'iconic'], [100, 1090, 4, 'besties'], [570, 1140, -6, 'obsessed']];
    return t => {
      let s = `<rect width="${W}" height="${H}" fill="${pal.paper}"/>`;
      for (let y = 120; y < H; y += 64) s += `<rect x="0" y="${y}" width="${W}" height="2" fill="#9fc3e8" opacity=".5"/>`;
      s += `<rect x="120" width="3" height="${H}" fill="#f08a8a" opacity=".6"/>` + head(h, pal, 160, 200, t, { size: 130, fill: '#111', scriptFill: pal.acc === '#ffc900' ? '#d6338a' : pal.acc });
      pics.forEach((p, i) => { const [x, y, r, w] = spots[i], cx = x + 215, cy = y + 270;
        s += wrapIn(enter(m, t, i, cx, cy), `<g transform="rotate(${r} ${cx} ${cy})">${rr(x - 14, y - 14, 448, 584, 2, '#fff', 'stroke="#ddd" stroke-width="2"')}${image(p, x, y, 420, 470)}<rect x="${cx - 70}" y="${y - 34}" width="140" height="46" fill="#f3e7a8" opacity=".85" transform="rotate(${-r * 1.5} ${cx} ${y - 10})"/>`
          + `${text(w, cx, y + 540, { font: F.script, size: 58, weight: 700, fill: '#1d2a6b', anchor: 'middle' })}</g>`); });
      s += `${star(960, 380, 40, pal.acc, t)}${star(90, 1730, 34, pal.acc, -t)}`;
      return s + flash(t, pics.length) + foot(t, pal, { y: 1860, bg: '#111', fg: '#fff' });
    };
  },
  async cameraroll(d, ps, pal, m, h) {
    const tiles = await Promise.all(ps.slice(0, 6).map(b => K.img(b, 320, 320, { position: 'attention' })));
    const hero = await K.img(ps[0], 1080, 1920, { position: 'attention' });
    return t => {
      const open = inout(prog(t, 3.3, 3.9));
      let s = `<rect width="${W}" height="${H}" fill="#000"/>`;
      s += `${text('Recents', 60, 240, { font: F.sans, size: 64, weight: 700, fill: '#fff' })}${text(tiles.length + ' photos · HOD, Koramangala', 60, 300, { font: F.sans, size: 32, fill: '#9a9a9a' })}`;
      tiles.forEach((p, i) => { const x = 30 + (i % 3) * 345, y = 360 + Math.floor(i / 3) * 345;
        s += wrapIn(enter(m, t, i, x + 160, y + 160, .15), `${image(p, x, y, 330, 330)}${i === 0 ? `<rect x="${x + 270}" y="${y + 270}" width="44" height="44" rx="22" fill="${pal.acc}"/>` : ''}`); });
      s += `<g opacity="${fadeIn(t, 2.4)}">${rr(60, 1120, 960, 150, 30, '#1c1c1e')}${text('♥  Favourites: tonight at HOD', 100, 1212, { font: F.sans, size: 40, weight: 700, fill: '#fff' })}</g>`;
      if (open > 0) { const sc = .3 + .7 * open, x = 30 + (1 - open) * 0, y = 360 * (1 - open);
        s += `<g transform="translate(${x * (1 - open)} ${y}) scale(${sc}) translate(0 0)" opacity="${open.toFixed(3)}">${image(hero, 0, 0, W, H)}</g>`;
        s += `<g opacity="${open.toFixed(3)}"><rect width="${W}" height="${H}" fill="url(#crs)"/><defs><linearGradient id="crs" x1="0" y1="0" x2="0" y2="1"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".85"/></linearGradient></defs></g>`;
        s += head(h, { ...pal, head: '#fff' }, 70, 1450, t, { size: 140, at: 3.7, scriptFill: pal.acc });
      }
      return s + foot(t, pal, { y: 1840, at: 3.9, bg: pal.acc, fg: '#000' });
    };
  },
  async spotlight(d, ps, pal, m, h) {
    const pics = await Promise.all(ps.slice(0, 4).map(b => K.img(b, 940, 1500, { position: 'attention' })));
    const seg = (DUR - .3) / pics.length;
    return t => {
      const k = Math.min(pics.length - 1, Math.floor(t / seg)), lt = t - k * seg, z = 1 + .06 * (lt / seg);
      let s = `<rect width="${W}" height="${H}" fill="${pal.bg}"/>`;
      const tr = m === 'slide' ? `translate(${((1 - out3(clamp(lt / .25))) * 600).toFixed(1)} 0)` : m === 'drop' ? `translate(0 ${((1 - out3(clamp(lt / .25))) * -700).toFixed(1)})` : scaleAt(540, 960, .85 + .15 * out3(clamp(lt / .25)));
      s += `<g transform="${tr}">${rr(54, 124, 972, 1512, 6, pal.ink)}<g transform="${scaleAt(540, 880, z)}">${clip('sp', rr(70, 140, 940, 1480, 0, '#fff'))}<g clip-path="url(#sp)">${image(pics[k], 70, 140, 940, 1500)}</g></g></g>`;
      s += `${text(String(k + 1).padStart(2, '0') + ' / ' + String(pics.length).padStart(2, '0'), 980, 110, { font: F.mono, size: 30, weight: 700, fill: pal.ink, anchor: 'end' })}`;
      s += head(h, pal, 60, 1680, t, { size: 120, at: .2 });
      const f = lt < .12 && k > 0 ? 1 - lt / .12 : 0;
      return s + (f ? `<rect width="${W}" height="${H}" fill="#fff" opacity="${(.3 * f).toFixed(3)}"/>` : '') + foot(t, pal, { y: 1870, at: 1.5 });
    };
  },
};

async function collage(story, d) {
  const photos = d.a.photos || [];
  if (photos.length < MIN) throw new (require('../core').StudioError)('Fewer than ' + MIN + ' usable girls photos were found for the collage.');
  const layout = L[story.collageLayout] ? story.collageLayout : 'grid';
  const pal = PAL[story.collagePalette] || PAL.hot, motion = MOTIONS.includes(story.collageMotion) ? story.collageMotion : 'pop';
  const edited = d.edits?.title ? wrap(d.edits.title, 16) : null;
  const h = edited ? [edited.length > 1 ? edited[0] : '', (edited.length > 1 ? edited.slice(1).join(' ') : edited[0]).toUpperCase()] : at(HEADS, story.collageHead);
  // Layouts needing more photos than were found reuse the ones we have (never another category).
  const need = NEED[layout], ps = Array.from({ length: need }, (_, i) => photos[i % photos.length]);
  const frame = await L[layout](d, ps, pal, motion, h);
  return { dur: DUR, frame, uses: ['title'] };
}
module.exports = { collage, LAYOUTS, MOTIONS, PALETTES, HEADS, NEED, MIN };
