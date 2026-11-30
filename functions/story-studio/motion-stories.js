'use strict';
// Motion creatives for HOD Stories: archive footage, People photo, imagined
// group-chat and the animated weekly collage. Builders are pure: they take
// bytes + facts and return a motion spec for motion.renderSpec().
const sharp = require('sharp');
const { layer } = require('./motion');
const R = () => require('./render');

const B = { night: '#140a0e', wine: '#2b0d15', ox: '#5a1622', gold: '#f6b21b', honey: '#f2cf7a', cream: '#f6eedd', red: '#b3261e', smoke: '#cdbfb0' };
const SERIF = 'DejaVu Serif, serif', SANS = 'DejaVu Sans, sans-serif';
// Bundled OFL faces (assets/): cursive script, bold condensed sans, elegant serif.
const FACES = {
  script: { key: 'script', font: "'Dancing Script', 'DejaVu Serif', cursive", weight: 700, upper: false, k: 1.0, scale: 1.14, lead: 1.08, spacing: 0 },
  sans: { key: 'sans', font: "Anton, 'DejaVu Sans', sans-serif", weight: 400, upper: true, k: .8, scale: 1.0, lead: 1.04, spacing: 2 },
  serif: { key: 'serif', font: "'Playfair Display', 'DejaVu Serif', serif", weight: 700, upper: false, k: 1.06, scale: .96, lead: 1.12, spacing: -1 },
};
const H = () => require('./creative-history');
const faceOf = (story, seed = 0) => FACES[story.fontVariant] || FACES[['script', 'sans', 'serif'][seed % 3]];
const layoutOf = (story, kind, seed = 0) => { const o = H().LOOKS[kind]; return o.includes(story.layoutVariant) ? story.layoutVariant : o[seed % o.length]; };
const fitFace = (text, o, f) => R().fit(f.upper ? String(text).toUpperCase() : text, { ...o, maxWidth: o.maxWidth / f.k, upper: f.upper });
const esc = s => String(s ?? '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
const svg = (w, h, body) => Buffer.from(`<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`);
const png = async (w, h, body) => sharp(svg(w, h, body)).png().toBuffer();
const seeded = s => [...String(s || 'hod')].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
const cleanTitle = t => String(t || '').replace(/\s*[—-]\s*Live at HOD\s*$/i, '').trim();
function dayParts(d) {
  const t = new Date(d + 'T00:00:00Z');
  const f = o => t.toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' }).toUpperCase();
  return { wd: f({ weekday: 'short' }), day: String(t.getUTCDate()), mon: f({ month: 'short' }) };
}
const dayLabel = d => { const p = dayParts(d); return `${p.wd} ${p.day} ${p.mon}`; };
// Serif glyphs run wider than the sans metrics in render.fit; compensate.
const fitSerif = (text, o) => R().fit(text, { ...o, maxWidth: o.maxWidth / 1.14 });
function fitSafe(text, o) {
  try { return R().fit(text, o); } catch {
    const words = String(text).split(/\s+/); const lines = []; let cur = '';
    for (const w of words) { const n = cur ? cur + ' ' + w : w; if (n.length * o.minSize * .62 > o.maxWidth && cur) { lines.push(cur); cur = w; } else cur = n; }
    if (cur) lines.push(cur);
    const out = lines.slice(0, o.maxLines); if (lines.length > o.maxLines) out[out.length - 1] = out[out.length - 1].replace(/\s*\S*$/, '') + '…';
    return { size: o.minSize, lines: out };
  }
}
const grain = (w, h, o = .07) => `<filter id="gr"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 ${o} 0"/></filter><rect width="${w}" height="${h}" filter="url(#gr)"/>`;
async function logo(bytes, size) { return sharp(bytes).resize(size, size, { fit: 'contain', background: '#00000000' }).png().toBuffer(); }
/** One line of text as a tight sprite. */
async function textSprite(text, { size, font = SANS, weight = 700, fill = B.cream, spacing = 0, w = 1000, pad = 8, anchor = 'start', opacity = 1 }) {
  const h = Math.round(size * 1.3) + pad * 2;
  const x = anchor === 'middle' ? w / 2 : anchor === 'end' ? w - pad : pad;
  return { buf: await png(w, h, `<text x="${x}" y="${Math.round(pad + size * 0.98)}" text-anchor="${anchor}" fill="${fill}" fill-opacity="${opacity}" font-family="${font}" font-size="${size}" font-weight="${weight}" letter-spacing="${spacing}">${esc(text)}</text>`), h };
}
async function rotated(buf, deg) {
  const r = await sharp(buf).rotate(deg, { background: '#00000000' }).png().toBuffer();
  const m = await sharp(r).metadata(); return { buf: r, w: m.width, h: m.height };
}
const shadowed = async (buf, blur = 26, spread = 40) => {
  const m = await sharp(buf).metadata(); const W = m.width + spread * 2, H = m.height + spread * 2;
  const alpha = await sharp(buf).extractChannel(3).toBuffer();
  const shadow = await sharp({ create: { width: m.width, height: m.height, channels: 3, background: '#000000' } }).joinChannel(alpha).png().toBuffer();
  const sh = await sharp({ create: { width: W, height: H, channels: 4, background: '#00000000' } }).composite([{ input: shadow, left: spread, top: spread + 18 }]).png().toBuffer();
  const soft = await sharp(sh).blur(blur).linear([1, 1, 1, .6], [0, 0, 0, 0]).png().toBuffer();
  return { buf: await sharp(soft).composite([{ input: buf, left: spread, top: spread }]).png().toBuffer(), w: W, h: H, pad: spread };
};

// ---------- copy banks (rotate across batches; never testimonials) ----------
const FOOTAGE_HOOKS = [['Koramangala,', 'after dark.'], ['Come for one song.', 'Stay for the set.'], ['Louder,', 'together.'], ['The week', 'finally exhales.'], ['Bring the noise.', 'Bring your people.']];
const PHOTO_HOOKS = [['Bring the ones', 'who dress up', 'for it.'], ['Same crew.', 'New night.'], ['Your people,', 'our dance floor.'], ['Dressed up.', 'Showing up.']];
const SCRIPTS = [
  { group: 'weekend committee', who: ['Tanvi', 'Kabir', 'Meher'], lines: [[0, 'ok who is actually free {day}'], [1, 'depends. what is the plan'], [2, '{artist} at HOD'], [-1, 'say less. sending the link'], [0, 'outfit call at 9']] },
  { group: 'no more next time', who: ['Ira', 'Dev', 'Zoya'], lines: [[1, 'are we doing this or are we "maybe"-ing again'], [0, 'HOD. {day}. no excuses'], [2, 'I already know what I am wearing'], [-1, 'booking for all of us'], [1, 'finally']] },
  { group: 'the usual suspects', who: ['Rhea', 'Arjun', 'Neel'], lines: [[0, 'plot twist: we leave the sofa this week'], [2, 'only if the music is good'], [-1, 'it is {artist}'], [1, 'ok I am in'], [0, 'see you on the floor']] },
  { group: 'birthday month crew', who: ['Sana', 'Vikram', 'Pia'], lines: [[2, 'need one proper night out'], [0, 'HOD is doing {artist} on {day}'], [1, 'front of the floor or nothing'], [-1, 'link in 2 min'], [2, 'this is why we keep you']] },
];
/** Reviewer-edited copy (Edit text / Changes) wins over rotating hooks. */
const edited = (story, k) => !!story.original && typeof story[k] === 'string' && story[k].trim() && story[k] !== story.original[k];
const editedLines = (story, maxLines = 3) => {
  if (!edited(story, 'title')) return null;
  try { return fitSerif(story.title, { maxWidth: 900, maxLines, maxSize: 104, minSize: 40 }).lines; }
  catch { return fitSafe(story.title, { maxWidth: 900, maxLines, maxSize: 60, minSize: 40 }).lines; }
};
const pick = (arr, seed) => arr[((seed % arr.length) + arr.length) % arr.length];

// ---------- shared overlays ----------
async function brandTop(ctx, t0 = 0.1, tag = '') {
  const { w } = ctx; const out = [];
  out.push(layer(await png(w, 420, `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${B.night}" stop-opacity=".82"/><stop offset="1" stop-color="${B.night}" stop-opacity="0"/></linearGradient></defs><rect width="${w}" height="420" fill="url(#g)"/>`), 0, 0, 0, { fade: .3 }));
  out.push(layer(await logo(ctx.logo, 132), 56, 70, t0, { dy: -24, fade: .5 }));
  if (tag) { const s = await textSprite(tag, { size: 20, fill: B.honey, spacing: 5, w: 620, anchor: 'end', opacity: .9 }); out.push(layer(s.buf, w - 56 - 620, 118, t0 + .3, { fade: .6 })); }
  return out;
}
async function goldFrame(ctx, t) {
  const { w, h } = ctx;
  return layer(await png(w, h, `<rect x="34" y="34" width="${w - 68}" height="${h - 68}" fill="none" stroke="${B.gold}" stroke-opacity=".55" stroke-width="2"/>
    <path d="M34 120 V34 H120 M${w - 120} 34 H${w - 34} V120 M34 ${h - 120} V${h - 34} H120 M${w - 120} ${h - 34} H${w - 34} V${h - 120}" fill="none" stroke="${B.gold}" stroke-width="5"/>`), 0, 0, t, { fade: .8 });
}
async function nextChip(ctx, next, y, t) {
  const { w } = ctx; const out = [];
  const title = cleanTitle(next.title);
  const tf = fitSafe(title, { maxWidth: w - 220, maxLines: 2, maxSize: 34, minSize: 24 });
  const lineH = Math.round(tf.size * 1.25), boxH = 96 + tf.lines.length * lineH;
  out.push(layer(await png(w, boxH + 8, `<line x1="72" y1="2" x2="${w - 72}" y2="2" stroke="${B.gold}" stroke-opacity=".6" stroke-width="2"/>
    <text x="72" y="56" fill="${B.gold}" font-family="${SANS}" font-size="24" font-weight="700" letter-spacing="6">NEXT AT HOD  ·  ${esc(dayLabel(next.date))}</text>
    ${tf.lines.map((l, i) => `<text x="72" y="${96 + i * lineH + tf.size * .2}" fill="${B.cream}" font-family="${SERIF}" font-size="${tf.size}" font-weight="700">${esc(l)}</text>`).join('')}`), 0, y, t, { dy: 30 }));
  return { layers: out, h: boxH };
}
async function ctaPill(ctx, y, t, label = 'BOOK AT hodclub.in') {
  const { w } = ctx; const pw = Math.min(w - 120, Math.round([...label].length * 30 * .74 + 120));
  return layer(await png(pw, 96, `<rect x="2" y="2" width="${pw - 4}" height="92" rx="46" fill="${B.gold}"/><text x="${pw / 2}" y="60" text-anchor="middle" fill="${B.night}" font-family="${SANS}" font-size="30" font-weight="700" letter-spacing="4">${esc(label)}</text>`), (w - pw) / 2, y, t, { dy: 40, fade: .4 });
}
async function serifStack(ctx, lines, { x = 72, y, size, t, gap = .22, color = B.cream, accentLast = true, face = FACES.serif, anchor = 'start' }) {
  const out = []; let yy = y; lines = lines.map(l => face.upper ? String(l).toUpperCase() : l); size = Math.round(size * face.scale);
  const maxW = anchor === 'middle' ? ctx.w - 120 : ctx.w - x - 40;
  for (const l of lines) { try { size = Math.min(size, fitFace(l, { maxWidth: maxW, maxLines: 1, maxSize: size, minSize: 40 }, face).size); } catch { size = 40; } }
  for (const [i, l] of lines.entries()) {
    const s = await textSprite(l, { size, font: face.font, weight: face.weight, fill: accentLast && i === lines.length - 1 ? B.gold : color, w: anchor === 'middle' ? ctx.w : ctx.w - x, spacing: face.spacing, anchor });
    out.push(layer(s.buf, anchor === 'middle' ? 0 : x - 8, yy, t + i * gap, { dy: 70, fade: .5, ease: .8 })); yy += Math.round(size * face.lead);
  }
  return { layers: out, bottom: yy };
}
const titleLines = story => { const t = cleanTitle(story.title || story.eventTitle); try { return fitSerif(t, { maxWidth: 900, maxLines: 3, maxSize: 96, minSize: 40 }).lines; } catch { return fitSafe(t, { maxWidth: 900, maxLines: 3, maxSize: 60, minSize: 40 }).lines; } };
const wash = async (w, h, from, to, a = .85, b = 0) => png(w, h, `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="${from}" stop-color="${B.night}" stop-opacity="${b}"/><stop offset="${to}" stop-color="${B.night}" stop-opacity="${a}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/>`);

// ---------- 1 · archive footage (single clip, original sound, 4-6 s) ----------
async function footage(story, ctx) {
  const { w, h } = ctx; const seed = seeded(story.id + (story.eventDate || '') + (ctx.seed || ''));
  const uploaded = story.motion === 'uploaded', face = faceOf(story, seed), lay = layoutOf(story, 'footage', seed);
  const hook = editedLines(story) || (uploaded || story.customCopy === true ? titleLines(story) : null) || story.hookLines || pick(FOOTAGE_HOOKS, seed);
  // Provenance label: archive clip vs a promo the owner uploaded for this event.
  const L = [...await brandTop(ctx, .05, uploaded ? 'EVENT PROMO · UPLOADED BY HOD' : 'ARCHIVE FOOTAGE · HOD')];
  const kickText = (edited(story, 'body') || (story.customCopy === true && story.body && story.body !== story.title)) ? story.body.toUpperCase().slice(0, 60) : uploaded && story.eventDate ? `${dayLabel(story.eventDate)} · HOD KORAMANGALA` : 'HOUSE OF DOPAMINE · KORAMANGALA';
  if (lay === 'centre-script') {
    L.push(layer(await png(w, h, `<defs><radialGradient id="r" cx=".5" cy=".42" r=".6"><stop offset="0" stop-color="${B.night}" stop-opacity=".62"/><stop offset="1" stop-color="${B.night}" stop-opacity=".25"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#r)"/>`), 0, 0, 0, { fade: .5 }));
    L.push(layer(await wash(w, 700, 0, 1, .95), 0, h - 700, 0, { fade: .4 }));
    const y0 = Math.round(h * .3);
    const kick = await textSprite(kickText, { size: 22, fill: B.honey, spacing: 7, w, anchor: 'middle' });
    L.push(layer(kick.buf, 0, y0 - 80, .35, { fade: .6 }));
    L.push(layer(await png(w, 4, `<rect x="${w / 2 - 90}" width="180" height="3" fill="${B.gold}"/>`), 0, y0 - 18, .3, { dx: -60 }));
    const st = await serifStack(ctx, hook, { y: y0, size: 112, t: .55, gap: .3, face, anchor: 'middle' });
    L.push(...st.layers, layer(await png(w, 4, `<rect x="${w / 2 - 90}" width="180" height="3" fill="${B.gold}"/>`), 0, st.bottom + 30, 1.4, { dx: 60 }));
  } else if (lay === 'side-rail') {
    L.push(layer(await wash(w, 1100, 0, 1, 0, .9), 0, 0, 0, { fade: .4 }), layer(await wash(w, 600, 0, 1, .95), 0, h - 600, 0, { fade: .4 }));
    L.push(layer(await png(14, h - 520, `<rect width="14" height="${h - 520}" fill="${B.gold}"/>`), 40, 300, .2, { dy: -200, fade: .3 }));
    const rail = await rotated((await textSprite(kickText, { size: 22, fill: B.honey, spacing: 8, w: 1100 })).buf, -90);
    L.push(layer(rail.buf, 60, 330, .5, { dy: 80, fade: .6 }));
    const st = await serifStack(ctx, hook, { x: 130, y: 330, size: 108, t: .55, gap: .28, face });
    L.push(...st.layers);
  } else {
    L.push(await goldFrame(ctx, .15), layer(await wash(w, 900, .45, 1, .95), 0, h - 900, 0, { fade: .4 }));
    const size = 104, stackTop = h - 300 - 160 - hook.length * size * 1.12;
    const kick = await textSprite(kickText, { size: 22, fill: B.honey, spacing: 7, w: 900 });
    L.push(layer(kick.buf, 64, stackTop - 60, .35, { dx: -40 }));
    L.push(...(await serifStack(ctx, hook, { y: stackTop, size, t: .55, gap: .28, face })).layers);
  }
  if (ctx.next && !uploaded) { const c = await nextChip(ctx, ctx.next, h - 330, 1.8); L.push(...c.layers); }
  L.push(await ctaPill({ ...ctx }, h - 150, 2.5));
  return { w, h, duration: ctx.len, base: ctx.base, layers: L, audio: ctx.audio, grade: 'eq=contrast=1.06:saturation=1.08', finalAt: Math.min(ctx.len - .2, 3.6) };
}

// ---------- 2 · People photo, uncropped print ----------
async function photoBase(photo, w, h) {
  const bg = await sharp(photo).rotate().resize(w, h, { fit: 'cover' }).blur(60).modulate({ brightness: .45, saturation: 1.1 }).png().toBuffer();
  return sharp(bg).composite([{ input: svg(w, h, `<defs><radialGradient id="r" cx=".5" cy=".45" r=".75"><stop offset="0" stop-color="${B.ox}" stop-opacity=".35"/><stop offset="1" stop-color="${B.night}" stop-opacity=".9"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#r)"/>${grain(w, h, .09)}`) }]).png().toBuffer();
}
async function print(photo, maxW, maxH, deg) {
  const img = await sharp(photo).rotate().resize(maxW, maxH, { fit: 'inside' }).png().toBuffer();
  const m = await sharp(img).metadata(); const bw = 16, W = m.width + bw * 2, H = m.height + bw * 2 + 54;
  const card = await sharp(svg(W, H, `<rect width="${W}" height="${H}" fill="${B.cream}"/>`)).composite([{ input: img, left: bw, top: bw },
    { input: svg(W, H, `<text x="${bw + 4}" y="${H - 20}" fill="${B.ox}" font-family="${SANS}" font-size="20" font-weight="700" letter-spacing="5">HOD · PEOPLE · KORAMANGALA</text><text x="${W - bw - 4}" y="${H - 20}" text-anchor="end" fill="${B.ox}" font-family="${SERIF}" font-size="22" font-weight="700">No. ${seeded(m.width + 'x' + m.height) % 900 + 100}</text>`) }]).png().toBuffer();
  const tape = await png(170, 50, `<rect width="170" height="50" fill="${B.gold}" fill-opacity=".82"/>`);
  const taped = await sharp({ create: { width: W + 60, height: H + 60, channels: 4, background: '#00000000' } })
    .composite([{ input: card, left: 30, top: 30 }, { input: await sharp(tape).rotate(-24, { background: '#00000000' }).png().toBuffer(), left: 0, top: 0 },
      { input: await sharp(tape).rotate(-24, { background: '#00000000' }).png().toBuffer(), left: W - 120, top: H - 150 }]).png().toBuffer();
  const sh = await shadowed(taped, 22, 40);
  return rotated(sh.buf, deg);
}
async function filmStrip(photo, maxW, maxH, deg) {
  const img = await sharp(photo).rotate().resize(maxW - 120, maxH - 40, { fit: 'inside' }).png().toBuffer();
  const m = await sharp(img).metadata(); const W = m.width + 120, Hh = m.height + 40;
  const holes = side => Array.from({ length: Math.floor(Hh / 46) }, (_, i) => `<rect x="${side}" y="${14 + i * 46}" width="26" height="22" rx="5" fill="${B.honey}" fill-opacity=".85"/>`).join('');
  const card = await sharp(svg(W, Hh, `<rect width="${W}" height="${Hh}" rx="10" fill="#0d0709"/>${holes(17)}${holes(W - 43)}`)).composite([{ input: img, left: 60, top: 20 }]).png().toBuffer();
  const sh = await shadowed(card, 22, 40); return rotated(sh.buf, deg);
}
async function photo(story, ctx) {
  const { w, h } = ctx; const seed = seeded(story.id + (ctx.seed || ''));
  const hook = editedLines(story) || story.hookLines || pick(PHOTO_HOOKS, seed);
  const face = faceOf(story, seed), lay = layoutOf(story, 'photo', seed);
  const cta = edited(story, 'body') ? story.body.toUpperCase().slice(0, 34) : 'FIND YOUR NIGHT · hodclub.in';
  const L = [...await brandTop(ctx, .05, 'FROM THE HOD ARCHIVE')];
  if (lay === 'full-bleed') {
    const bg = await sharp(ctx.photo).rotate().resize(w, h, { fit: 'cover', position: 'attention' }).modulate({ brightness: .86, saturation: 1.05 }).png().toBuffer();
    L.push(layer(await wash(w, 1000, .2, 1, .95), 0, h - 1000, 0, { fade: .4 }));
    const st = await serifStack(ctx, hook, { y: h - 330 - hook.length * 118, size: 104, t: .6, gap: .28, face });
    L.push(...st.layers, await ctaPill(ctx, h - 150, 2.1, cta));
    return { w, h, duration: ctx.len || 6, base: { type: 'image', buf: bg, drift: true }, layers: L, audio: false, finalAt: 3.4 };
  }
  const st = await serifStack(ctx, hook, { y: 270, size: 92, t: .35, gap: .25, face });
  L.push(...st.layers);
  const pr = lay === 'film-strip' ? await filmStrip(ctx.photo, w - 100, 820, seed % 2 ? -1.4 : 1.2) : await print(ctx.photo, w - 120, 760, seed % 2 ? -2.2 : 2);
  const py = Math.max(st.bottom + 10, 640) - 40;
  L.push(layer(pr.buf, Math.round((w - pr.w) / 2), py, 1.0, { dy: lay === 'film-strip' ? 0 : 140, dx: lay === 'film-strip' ? 400 : 0, fade: .6, ease: 1.0 }));
  const after = py + pr.h - 30;
  if (ctx.next && after < h - 360) { const c = await nextChip(ctx, ctx.next, Math.max(after, h - 380), 1.9); L.push(...c.layers); }
  L.push(await ctaPill(ctx, h - 150, 2.4, cta));
  return { w, h, duration: ctx.len || 6, base: { type: 'image', buf: await photoBase(ctx.photo, w, h), drift: true }, layers: L, audio: false, finalAt: 3.6 };
}

// ---------- 3 · imagined group conversation ----------
const THEMES = {
  'dusk-thread': { them: '#2a1419', themInk: B.cream, me: B.gold, meInk: B.night, name: B.honey, wash: .5 },
  'floating-cards': { them: B.cream, themInk: B.night, me: B.ox, meInk: B.cream, name: B.gold, wash: .35 },
  'split-reveal': { them: '#1f1a2e', themInk: B.cream, me: B.honey, meInk: B.night, name: B.honey, wash: .45 },
};
async function bubble(text, me, name, w, th = THEMES['dusk-thread']) {
  const f = fitSafe(text, { maxWidth: 680, maxLines: 3, maxSize: 42, minSize: 32 });
  const lh = Math.round(f.size * 1.28);
  const tw = Math.max(...f.lines.map(l => [...l].length * f.size * .56)) + 72;
  const bw = Math.min(w - 220, Math.max(220, Math.round(tw))), nameH = me ? 0 : 36, bh = f.lines.length * lh + 44;
  const H = bh + nameH + 6;
  const fill = me ? th.me : th.them, ink = me ? th.meInk : th.themInk;
  const body = `${me ? '' : `<text x="22" y="26" fill="${th.name}" font-family="${SANS}" font-size="22" font-weight="700" letter-spacing="2">${esc(name)}</text>`}
    <rect x="1" y="${nameH}" width="${bw}" height="${bh}" rx="34" fill="${fill}" fill-opacity="${me ? 1 : .93}" ${me ? '' : `stroke="${B.honey}" stroke-opacity=".25"`}/>
    ${f.lines.map((l, i) => `<text x="36" y="${nameH + 22 + (i + .78) * lh}" fill="${ink}" font-family="${SANS}" font-size="${f.size}" font-weight="${me ? 700 : 400}">${esc(l)}</text>`).join('')}`;
  return { buf: await png(bw + 4, H, body), w: bw + 4, h: H };
}
async function typing(me, phase, th = THEMES['dusk-thread']) {
  const fill = me ? th.me : th.them, dot = me ? th.meInk : th.themInk;
  return png(150, 76, `<rect x="1" y="1" width="146" height="72" rx="36" fill="${fill}" fill-opacity=".93"/>${[0, 1, 2].map(i => `<circle cx="${44 + i * 31}" cy="37" r="9" fill="${dot}" fill-opacity="${i === phase ? 1 : .35}"/>`).join('')}`);
}
async function conversation(story, ctx) {
  const { w, h } = ctx; const seed = seeded((story.id || '') + (story.eventDate || '') + (ctx.seed || ''));
  // story.script is persisted by creative.compose (fresh lines per batch); SCRIPTS remain a legacy fallback.
  const sc = story.script || pick(SCRIPTS, seed);
  const face = faceOf(story, seed), lay = layoutOf(story, 'conversation', seed), th = THEMES[lay];
  const next = ctx.next || { date: story.eventDate, title: story.eventTitle };
  const wd = dayParts(next.date).wd.toLowerCase();
  const day = { sat: 'saturday', sun: 'sunday', fri: 'friday' }[wd] || 'this ' + wd;
  const artist = cleanTitle(next.title).split(/\s+[—-]\s+/)[0].toLowerCase().replace(/(^|\s)\S/g, m => m.toUpperCase());
  const fill = s => s.replace(/\{day\}/g, day).replace(/\{artist\}/g, artist);
  const L = [];
  L.push(layer(await png(w, h, `<rect width="${w}" height="${h}" fill="${B.night}" fill-opacity="${th.wash}"/><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${B.night}" stop-opacity=".9"/><stop offset=".25" stop-color="${B.night}" stop-opacity=".15"/><stop offset=".7" stop-color="${B.night}" stop-opacity=".2"/><stop offset="1" stop-color="${B.night}" stop-opacity=".92"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/>`), 0, 0, 0, { fade: .5 }));
  const av = sc.who.map((n, i) => `<circle cx="${70 + i * 46}" cy="70" r="34" fill="${[B.gold, B.ox, B.honey][i]}" stroke="${B.night}" stroke-width="4"/><text x="${70 + i * 46}" y="81" text-anchor="middle" fill="${i === 1 ? B.cream : B.night}" font-family="${SANS}" font-size="28" font-weight="700">${esc(n[0])}</text>`).join('');
  const gname = fitSafe(sc.group, { maxWidth: 520, maxLines: 1, maxSize: 38, minSize: 26 }).lines[0];
  L.push(layer(await png(w - 96, 140, `<rect width="${w - 96}" height="140" rx="${lay === 'floating-cards' ? 70 : 36}" fill="#1c0d12" fill-opacity=".86" stroke="${B.gold}" stroke-opacity=".35"/>${av}
    <text x="232" y="66" fill="${B.cream}" font-family="${face.font}" font-size="${face.upper ? 34 : 40}" font-weight="${face.weight}">${esc(face.upper ? gname.toUpperCase() : gname)}</text>
    <text x="232" y="106" fill="${B.smoke}" font-family="${SANS}" font-size="22" letter-spacing="2">${sc.who.length + 1} people · typing…</text>`), 48, 200, .15, { dy: -40 }));
  const tag = await textSprite('IMAGINED CONVERSATION · NOT REAL MESSAGES', { size: 17, fill: B.smoke, spacing: 4, w: 700, anchor: 'end', opacity: .75 });
  L.push(layer(tag.buf, w - 48 - 700, 352, .4, { fade: .6 }));
  L.push(layer(await logo(ctx.logo, 110), w - 48 - 130, 214, .3, { fade: .5 }));
  let y = 420, t = .9; const step = 1.05;
  for (const [k, [who, text]] of sc.lines.entries()) {
    const me = who < 0; const b = await bubble(fill(text), me, me ? '' : sc.who[who], w, th);
    const stagger = lay === 'floating-cards' ? (k % 2 ? 60 : 0) : 0;
    const x = me ? w - 60 - b.w - stagger : 60 + stagger;
    const ty = y + (me ? 0 : 36);
    for (let p = 0; p < 3; p++) L.push(layer(await typing(me, p, th), me ? w - 60 - 150 - stagger : 60 + stagger, ty, t, { end: t + .55, fade: 0, fadeOut: 0, enable: `eq(mod(floor(t*7),3),${p})` }));
    L.push(layer(b.buf, x, y, t + .55, { dy: lay === 'floating-cards' ? 0 : 36, dx: lay === 'floating-cards' ? (me ? 80 : -80) : 0, fade: .22, ease: .35 }));
    y += b.h + 26; t += step;
  }
  const tf = fitFace(cleanTitle(next.title), { maxWidth: w - 240, maxLines: 2, maxSize: Math.round(48 * face.scale), minSize: 28 }, face);
  const p = dayParts(next.date), lineH = tf.size * 1.2, cardH = Math.round(220 + tf.lines.length * lineH);
  const label = edited(story, 'title') ? fitSafe(story.title.toUpperCase(), { maxWidth: 560, maxLines: 1, maxSize: 24, minSize: 18 }).lines[0] : 'THE PLAN';
  const foot = edited(story, 'body') ? fitSafe(story.body, { maxWidth: w - 200, maxLines: 1, maxSize: 22, minSize: 18 }).lines[0] : 'HOD KORAMANGALA · 21+ · hodclub.in';
  const cardFill = lay === 'floating-cards' ? B.cream : B.gold;
  const card = await png(w - 96, cardH, `<rect width="${w - 96}" height="${cardH}" rx="40" fill="${cardFill}"/>
    <text x="48" y="70" fill="${B.night}" font-family="${SANS}" font-size="24" font-weight="700" letter-spacing="6">${esc(label)}</text>
    <text x="${w - 96 - 48}" y="70" text-anchor="end" fill="${B.night}" font-family="${SANS}" font-size="24" font-weight="700" letter-spacing="6">${esc(p.wd + ' ' + p.day + ' ' + p.mon)}</text>
    ${tf.lines.map((l, i) => `<text x="48" y="${130 + (i + .8) * lineH}" fill="${B.night}" font-family="${face.font}" font-size="${tf.size}" font-weight="${face.weight}" letter-spacing="${face.spacing}">${esc(l)}</text>`).join('')}
    <text x="48" y="${cardH - 36}" fill="${B.ox}" font-family="${SANS}" font-size="${edited(story, 'body') ? 22 : 26}" font-weight="700" letter-spacing="3">${esc(foot)}</text>`);
  const reveal = t + .2;
  if (lay === 'split-reveal') {
    L.push(layer(await png(w, h, `<rect width="${w}" height="${h}" fill="${B.night}" fill-opacity=".72"/>`), 0, 0, reveal - .1, { fade: .4 }));
    L.push(layer(card, 48, Math.round((h - cardH) / 2), reveal, { dy: 0, dx: 0, fade: .45 }));
    const big = await textSprite(p.day, { size: 300, font: face.font, weight: face.weight, fill: B.gold, w, anchor: 'middle', opacity: .9 });
    L.push(layer(big.buf, 0, Math.round((h - cardH) / 2) - 380, reveal + .25, { dy: 60, fade: .4 }));
  } else L.push(layer(card, 48, h - 120 - cardH, reveal, { dy: 260, fade: .35, ease: .6 }));
  const duration = ctx.len || Math.max(7, +(reveal + 1.8).toFixed(2));
  return { w, h, duration, base: ctx.base, layers: L, audio: ctx.audio, grade: ctx.base.type === 'video' ? 'eq=brightness=-0.06:saturation=0.95' : '', finalAt: Math.min(duration - .15, reveal + 1.1) };
}

// ---------- 4 · weekly animated collage ----------
const SHAPES = ['arch', 'round', 'notch', 'pill'];
function shapePath(kind, w, h) {
  if (kind === 'arch') return `M0 ${h} V${w / 2} A${w / 2} ${w / 2} 0 0 1 ${w} ${w / 2} V${h} Z`;
  if (kind === 'pill') { const r = Math.min(w, h) / 2.4; return `M${r} 0 H${w - r} A${r} ${r} 0 0 1 ${w} ${r} V${h - r} A${r} ${r} 0 0 1 ${w - r} ${h} H${r} A${r} ${r} 0 0 1 0 ${h - r} V${r} A${r} ${r} 0 0 1 ${r} 0 Z`; }
  if (kind === 'bevel') { const c = Math.min(w, h) * .16; return `M${c} 0 H${w - c} L${w} ${c} V${h - c} L${w - c} ${h} H${c} L0 ${h - c} V${c} Z`; }
  if (kind === 'circle') return `M0 ${h / 2} A${w / 2} ${h / 2} 0 1 1 ${w} ${h / 2} A${w / 2} ${h / 2} 0 1 1 0 ${h / 2} Z`;
  if (kind === 'wave') { const a = Math.min(26, h * .06); return `M0 ${a} Q${w / 4} ${-a} ${w / 2} ${a} T${w} ${a} V${h - a} Q${w * .75} ${h + a} ${w / 2} ${h - a} T0 ${h - a} Z`; }
  if (kind === 'notch') { const n = 26; return `M0 0 H${w} V${h / 2 - n} A${n} ${n} 0 0 0 ${w} ${h / 2 + n} V${h} H0 V${h / 2 + n} A${n} ${n} 0 0 0 0 ${h / 2 - n} Z`; }
  return `M28 0 H${w - 28} Q${w} 0 ${w} 28 V${h - 28} Q${w} ${h} ${w - 28} ${h} H28 Q0 ${h} 0 ${h - 28} V28 Q0 0 28 0 Z`;
}
async function shaped(bytes, w, h, kind, position = 'centre') {
  const img = await sharp(bytes).rotate().resize(w, h, { fit: 'cover', position }).png().toBuffer();
  const d = shapePath(kind, w, h);
  return sharp(img).composite([{ input: svg(w, h, `<path d="${d}" fill="#fff"/>`), blend: 'dest-in' },
    { input: svg(w, h, `<path d="${d}" fill="none" stroke="${B.cream}" stroke-width="6"/>`) }]).png().toBuffer();
}
async function weeklyBase(w, h, poster) {
  const bg = poster ? await sharp(poster).resize(w, h, { fit: 'cover' }).blur(80).modulate({ brightness: .3, saturation: .9 }).png().toBuffer()
    : await png(w, h, `<rect width="${w}" height="${h}" fill="${B.night}"/>`);
  return sharp(bg).composite([{ input: svg(w, h, `<rect width="${w}" height="${h}" fill="${B.wine}" fill-opacity=".55"/>
    ${Array.from({ length: 7 }, (_, i) => `<circle cx="${w * .5}" cy="${h * .55}" r="${200 + i * 130}" fill="none" stroke="${B.gold}" stroke-opacity="${.09 - i * .011}" stroke-width="2"/>`).join('')}
    ${grain(w, h, .09)}`) }]).png().toBuffer();
}
async function dateBadge(date, d = 230) {
  const p = dayParts(date);
  return png(d, d, `<circle cx="${d / 2}" cy="${d / 2}" r="${d / 2 - 4}" fill="${B.gold}"/><circle cx="${d / 2}" cy="${d / 2}" r="${d / 2 - 16}" fill="none" stroke="${B.night}" stroke-opacity=".5" stroke-width="2"/>
    <text x="${d / 2}" y="${d * .32}" text-anchor="middle" fill="${B.night}" font-family="${SANS}" font-size="${d * .13}" font-weight="700" letter-spacing="4">${p.wd}</text>
    <text x="${d / 2}" y="${d * .66}" text-anchor="middle" fill="${B.night}" font-family="${SERIF}" font-size="${d * .38}" font-weight="700">${p.day}</text>
    <text x="${d / 2}" y="${d * .83}" text-anchor="middle" fill="${B.ox}" font-family="${SANS}" font-size="${d * .11}" font-weight="700" letter-spacing="4">${p.mon}</text>`);
}
function weekGrid(story) {
  const evs = (story.weekEvents || []).filter(e => /^\d{4}-\d{2}-\d{2}$/.test(e.date)).sort((a, b) => a.date.localeCompare(b.date));
  const start = story.weekStart || evs[0]?.date;
  return Array.from({ length: 7 }, (_, i) => { const d = new Date(Date.parse(start + 'T00:00:00Z') + i * 864e5).toISOString().slice(0, 10); return { date: d, events: evs.filter(e => e.date === d) }; });
}
async function weeklyTile(day, i, tw, th, posterFor, shapes = SHAPES, tilt = 1, face = FACES.serif) {
  const imgH = th - 104, kind = shapes[i % shapes.length]; const p = dayParts(day.date);
  const parts = []; const comp = [];
  if (day.events.length) {
    const e = day.events[0]; const bytes = await posterFor(e);
    if (bytes) comp.push({ input: await shaped(bytes, tw, imgH, kind, 'north'), left: 0, top: 0 });
    else parts.push(`<path d="${shapePath(kind, tw, imgH)}" fill="${B.ox}"/>`);
    const title = day.events.map(x => cleanTitle(x.title)).join(' + ');
    const f = fitSafe(title, { maxWidth: tw - 8, maxLines: 2, maxSize: 24, minSize: 18 });
    parts.push(...f.lines.map((l, k) => `<text x="4" y="${imgH + 74 + k * f.size * 1.15}" fill="${B.cream}" font-family="${SANS}" font-size="${f.size}" font-weight="700">${esc(l)}</text>`));
  } else {
    parts.push(`<path d="${shapePath(kind, tw, imgH)}" fill="${B.night}" fill-opacity=".55" stroke="${B.honey}" stroke-opacity=".6" stroke-width="3" stroke-dasharray="12 10"/>
      <text x="${tw / 2}" y="${imgH / 2 + 4}" text-anchor="middle" fill="${B.honey}" font-family="${face.font}" font-size="34" font-weight="700">${face.upper ? 'NOT YET' : 'Not yet'}</text>
      <text x="${tw / 2}" y="${imgH / 2 + 46}" text-anchor="middle" fill="${B.honey}" font-family="${face.font}" font-size="34" font-weight="700">${face.upper ? 'ANNOUNCED' : 'announced'}</text>`);
  }
  parts.push(`<rect x="0" y="${imgH + 12}" width="${tw}" height="2" fill="${B.gold}" fill-opacity=".5"/><text x="4" y="${imgH + 46}" fill="${B.gold}" font-family="${SANS}" font-size="30" font-weight="700" letter-spacing="3">${p.wd} ${p.day} <tspan fill="${B.honey}" font-size="22">${p.mon}</tspan></text>`);
  const base = await sharp(svg(tw, th, parts.join(''))).png().toBuffer();
  const tile = comp.length ? await sharp(base).composite(comp).png().toBuffer() : base;
  return rotated(tile, tilt * (i % 2 ? 2.4 : -2.2) * (i % 3 === 2 ? .5 : 1));
}
async function ladderRow(day, rw, rh, posterFor, kind, face) {
  const p = dayParts(day.date), comp = [], parts = [`<rect width="${rw}" height="${rh}" rx="${rh / 2.6}" fill="${day.events.length ? B.wine : B.night}" fill-opacity="${day.events.length ? .88 : .55}" stroke="${B.gold}" stroke-opacity="${day.events.length ? .5 : .25}" stroke-width="2"/>`];
  parts.push(`<text x="34" y="${rh * .44}" fill="${B.gold}" font-family="${SANS}" font-size="${Math.min(26, rh * .2)}" font-weight="700" letter-spacing="4">${p.wd}</text>
    <text x="34" y="${rh * .44 + Math.min(52, rh * .42)}" fill="${B.cream}" font-family="${face.font}" font-size="${Math.min(52, rh * .42)}" font-weight="${face.weight}">${p.day} <tspan font-size="${Math.min(22, rh * .18)}" font-family="${SANS}" fill="${B.honey}">${p.mon}</tspan></text>`);
  const ix = 200, ih = rh - 20, iw = Math.round(ih * 1.25);
  if (day.events.length) {
    const bytes = await posterFor(day.events[0]);
    if (bytes) comp.push({ input: await shaped(bytes, iw, ih, kind, 'north'), left: ix, top: 10 });
    else parts.push(`<path transform="translate(${ix},10)" d="${shapePath(kind, iw, ih)}" fill="${B.ox}"/>`);
    const f = fitSafe(day.events.map(x => cleanTitle(x.title)).join(' + '), { maxWidth: rw - ix - iw - 60, maxLines: 2, maxSize: Math.min(34, rh * .26), minSize: 18 });
    const y0 = rh / 2 - (f.lines.length * f.size * 1.15) / 2 + f.size * .85;
    parts.push(...f.lines.map((l, k) => `<text x="${ix + iw + 28}" y="${y0 + k * f.size * 1.15}" fill="${B.cream}" font-family="${SANS}" font-size="${f.size}" font-weight="700">${esc(l)}</text>`));
  } else parts.push(`<text x="${ix}" y="${rh / 2 + 10}" fill="${B.honey}" fill-opacity=".8" font-family="${SANS}" font-size="${Math.min(26, rh * .2)}" letter-spacing="3">NOT YET ANNOUNCED</text>`);
  return sharp(svg(rw, rh, parts.join(''))).composite(comp).png().toBuffer();
}
async function ctaTile(ctx, tw, th, feed, face) {
  const lg = await logo(ctx.logo, Math.round(Math.min(tw, th) * .36));
  const pick = face.upper ? 'PICK A NIGHT.' : 'Pick a night.';
  if (th < 170) return png(tw, th, `<rect width="${tw}" height="${th}" rx="${th / 2.6}" fill="${B.gold}"/>
    <text x="34" y="${th * .62}" fill="${B.night}" font-family="${face.font}" font-size="${Math.round(th * .38)}" font-weight="${face.weight}">${pick}</text>
    <text x="${tw - 34}" y="${th * .6}" text-anchor="end" fill="${B.ox}" font-family="${SANS}" font-size="${Math.round(th * .2)}" font-weight="700" letter-spacing="3">BOOK · hodclub.in · 21+</text>`);
  return sharp(svg(tw, th, `<rect width="${tw}" height="${th}" rx="30" fill="${B.gold}"/>
    <text x="28" y="${th * .55}" fill="${B.night}" font-family="${face.font}" font-size="${Math.round(Math.min(tw / 6.5, feed ? 40 : 50))}" font-weight="${face.weight}">${pick}</text>
    <text x="28" y="${th * .55 + (feed ? 40 : 52)}" fill="${B.ox}" font-family="${SANS}" font-size="${Math.round(Math.min(tw / 13, feed ? 22 : 28))}" font-weight="700" letter-spacing="3">BOOK · hodclub.in</text>
    <text x="28" y="${th - 28}" fill="${B.ox}" font-family="${SANS}" font-size="${feed ? 15 : 18}" letter-spacing="3">HOD KORAMANGALA · 21+</text>`)).composite([{ input: lg, left: tw - Math.round(Math.min(tw, th) * .36) - 18, top: 16 }]).png().toBuffer();
}
async function weekly(story, ctx) {
  const { w, h } = ctx; const feed = h < 1500; const days = weekGrid(story);
  const seed = seeded((story.weekStart || '') + (ctx.seed || ''));
  const face = faceOf(story, seed), lay = layoutOf(story, 'weekly', seed);
  const shapes = Array.isArray(story.shapeSet) && story.shapeSet.length ? story.shapeSet : H().SHAPESETS[seed % H().SHAPESETS.length];
  const firstEvent = days.find(d => d.events.length)?.events[0];
  const base = { type: 'image', buf: await weeklyBase(w, h, firstEvent ? await ctx.posterFor(firstEvent) : null) };
  const L = []; const range = `${dayParts(days[0].date).day} ${dayParts(days[0].date).mon} — ${dayParts(days[6].date).day} ${dayParts(days[6].date).mon}`;
  L.push(layer(await logo(ctx.logo, feed ? 92 : 120), w - (feed ? 92 : 120) - 48, feed ? 26 : 60, .1, { fade: .5 }));
  const kick = await textSprite(`SEVEN NIGHTS · ${range}`, { size: feed ? 20 : 22, fill: B.honey, spacing: 6, w: 800 });
  L.push(layer(kick.buf, 64, feed ? 40 : 96, .2, { dx: -40 }));
  const announced = days.flatMap(d => d.events.map(e => ({ ...e })));
  const headText = edited(story, 'title') ? story.title : null;
  const headFit = (txt, size) => { try { return fitFace(txt, { maxWidth: w - 300, maxLines: 1, maxSize: Math.round(size * face.scale), minSize: 34 }, face); } catch { return fitSafe(txt, { maxWidth: w - 300, maxLines: 1, maxSize: 40, minSize: 34 }); } };
  const head = async (txt, size) => { const f = headFit(txt, size); return textSprite(f.lines[0], { size: f.size, font: face.font, weight: face.weight, fill: B.cream, w: w - 100, spacing: face.spacing }); };
  const per = feed ? 0 : 1.3; let t = .55;
  if (!feed) {
    const hs = await head(headText || 'This week at HOD', 76);
    L.push(layer(hs.buf, 56, 150, .3, { end: .55 + announced.length * per + .1, dy: 50 }));
    for (const [i, e] of announced.entries()) {
      const bytes = await ctx.posterFor(e); const end = t + per + .05;
      const pw = 700, ph = 875, kind = shapes[i % shapes.length];
      const card = bytes ? await shaped(bytes, pw, ph, kind, 'north') : await png(pw, ph, `<path d="${shapePath(kind, pw, ph)}" fill="${B.ox}"/>`);
      const sh = await shadowed(card, 24, 50); const r = await rotated(sh.buf, i % 2 ? 3.2 : -3.2);
      L.push(layer(r.buf, (w - r.w) / 2, 270, t, { end, dx: i % 2 ? 320 : -320, dy: 60, fade: .25, ease: .5, fadeOut: .25 }));
      L.push(layer(await dateBadge(e.date), w - 300, 280, t + .2, { end, dy: -60, fade: .2, ease: .4, fadeOut: .25 }));
      const tf = fitSerif(cleanTitle(e.title), { maxWidth: w - 140, maxLines: 2, maxSize: 58, minSize: 34 });
      const tb = await png(w, 40 + tf.lines.length * tf.size * 1.2, tf.lines.map((l, k) => `<text x="${w / 2}" y="${(k + .9) * tf.size * 1.2}" text-anchor="middle" fill="${B.cream}" font-family="${SERIF}" font-size="${tf.size}" font-weight="700">${esc(l)}</text>`).join(''));
      L.push(layer(tb, 0, 1430, t + .3, { end, dy: 40, fade: .25, ease: .4, fadeOut: .25 }));
      const dl = await textSprite(dayLabel(e.date), { size: 30, fill: B.gold, spacing: 8, w, anchor: 'middle' });
      L.push(layer(dl.buf, 0, 1372, t + .25, { end, fade: .25, fadeOut: .25 }));
      t = end - .05;
    }
    const foot = await textSprite('HOD KORAMANGALA  ·  21+  ·  hodclub.in', { size: 26, fill: B.honey, spacing: 5, w, anchor: 'middle' });
    L.push(layer(foot.buf, 0, h - 150, .6, { end: t + .1 }));
  }
  // Phase B: the full week, composed per layoutVariant.
  const tB = t + .1;
  const glance = { 'shaped-collage': 'The week, at a glance.', 'night-ladder': 'Seven nights. Choose yours.', 'scatter-wall': 'Your week, pinned up.' }[lay];
  const h2 = await head(feed && headText ? headText : glance, feed ? 52 : 70);
  L.push(layer(h2.buf, 56, feed ? 74 : 150, tB, { dy: 40 }));
  const top = feed ? 170 : 290, bottom = h - (feed ? 30 : 70);
  let last = tB;
  if (lay === 'night-ladder') {
    const rh = Math.floor((bottom - top) / 8) - 10, rw = w - 108;
    for (const [k, d] of days.entries()) {
      const row = await ladderRow(d, rw, rh, ctx.posterFor, shapes[k % shapes.length], face);
      last = tB + .25 + k * .12; L.push(layer(row, 54, top + k * (rh + 10), last, { dx: k % 2 ? 260 : -260, fade: .3, ease: .5 }));
    }
    const cta = await ctaTile(ctx, rw, rh, true, face); last += .12;
    L.push(layer(cta, 54, top + 7 * (rh + 10), last, { dy: 80, fade: .3 }));
  } else {
    const cols = lay === 'scatter-wall' ? 3 : 2, rows = lay === 'scatter-wall' ? 3 : 4, gap = cols === 3 ? 26 : 42, rowH = (bottom - top) / rows;
    const tw = Math.round((w - 108 - gap * (cols - 1)) / cols), th = Math.round(rowH + (feed ? 4 : -4));
    const tiles = [...days.map((d, i) => ({ d, i })), { cta: true }];
    for (const [k, tl] of tiles.entries()) {
      const col = k % cols, row = Math.floor(k / cols);
      const jitter = cols === 3 ? ((seed >> k) % 3 - 1) * 14 : (col ? (feed ? 12 : 26) : 0);
      const x = 54 + col * (tw + gap), y = top + row * rowH + jitter;
      const spr = tl.cta ? await rotated(await ctaTile(ctx, tw, th - 20, feed || cols === 3, face), cols === 3 ? 2.5 : -1.6)
        : await weeklyTile(tl.d, tl.i, tw, th - 20, ctx.posterFor, shapes, cols === 3 ? 1.7 : 1, face);
      const sh = await shadowed(spr.buf, 18, 30);
      const lx = Math.min(w - sh.w, Math.max(0, x - sh.pad)), ly = Math.min(h - sh.h, Math.max(0, y - sh.pad));
      last = tB + .25 + k * .14;
      L.push(layer(sh.buf, lx, ly, last, cols === 3 ? { dy: -160, fade: .3, ease: .45 } : { dy: 120 + (k % 3) * 40, dx: col ? 90 : -90, fade: .3, ease: .55 }));
    }
    if (cols === 3) { const seal = await png(200, 200, `<circle cx="100" cy="100" r="92" fill="${B.ox}" stroke="${B.gold}" stroke-width="4"/><text x="100" y="96" text-anchor="middle" fill="${B.gold}" font-family="${face.font}" font-size="44" font-weight="${face.weight}">HOD</text><text x="100" y="134" text-anchor="middle" fill="${B.cream}" font-family="${SANS}" font-size="18" letter-spacing="3">21+ · BLR</text>`);
      L.push(layer(seal, 54 + 2 * (tw + gap) + (tw - 200) / 2, top + 2 * rowH + (rowH - 200) / 2, last + .2, { fade: .4 })); last += .2; }
  }
  const finalAt = +(last + 1.1).toFixed(2);
  const duration = feed ? 3 : +(finalAt + 1.5).toFixed(2);
  return { w, h, duration, base, layers: L, audio: false, finalAt };
}

module.exports = { FACES, THEMES, faceOf, layoutOf, edited, editedLines, B, SCRIPTS, FOOTAGE_HOOKS, PHOTO_HOOKS, footage, photo, conversation, weekly, weekGrid, cleanTitle, dayLabel, photoBase, weeklyBase };
