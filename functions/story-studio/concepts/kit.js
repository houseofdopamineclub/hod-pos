'use strict';
// Frame-by-frame concept renderer. Each frame is an SVG (librsvg via sharp)
// piped as raw RGBA into ffmpeg. An optional base sits underneath: a still
// (Ken Burns / shake / zoom pulse) or a video that keeps its original audio.
const path = require('node:path');
// Fonts ship in ../assets (fonts.conf there uses a relative dir). Must be set before sharp loads.
if (!process.env.FONTCONFIG_PATH) process.env.FONTCONFIG_PATH = path.join(__dirname, '..', 'assets');
const sharp = require('sharp');
const { spawn } = require('node:child_process');

const W = 1080, H = 1920, FPS = 30;
const C = { night: '#120a0d', wine: '#2b0d15', ox: '#5a1622', gold: '#f6b21b', honey: '#f2cf7a', cream: '#f6eedd', pink: '#ff90e8', red: '#c3262c', ink: '#1b1416' };
const F = {
  anton: "Anton, 'DejaVu Sans', sans-serif",
  script: "'Dancing Script', cursive",
  serif: "'Playfair Display', 'DejaVu Serif', serif",
  sans: "'DejaVu Sans', sans-serif",
  mono: "'DejaVu Sans Mono', monospace",
};
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const prog = (t, a, b) => clamp((t - a) / (b - a));
const out3 = x => 1 - Math.pow(1 - x, 3);
const inout = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
const back = x => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const esc = s => String(s ?? '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
const rnd = seed => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

/** Pre-sized JPEG/PNG data URI (decoded once by sharp, embedded per frame). Keep embedded images small: full-frame images belong in `base`. */
async function img(file, w, h, o = {}) {
  let p = sharp(file).rotate();
  p = h ? p.resize(w, h, { fit: o.fit || 'cover', position: o.position || 'centre', background: '#00000000' }) : p.resize(w);
  if (o.blur) p = p.blur(o.blur);
  if (o.modulate) p = p.modulate(o.modulate);
  const png = !!o.png;
  const buf = await (png ? p.png() : p.jpeg({ quality: 86 })).toBuffer();
  const m = await sharp(buf).metadata();
  return { uri: `data:image/${png ? 'png' : 'jpeg'};base64,${buf.toString('base64')}`, w: m.width, h: m.height };
}
const image = (i, x, y, w, h, extra = '') => `<image href="${i.uri}" x="${x}" y="${y}" width="${w ?? i.w}" height="${h ?? i.h}" preserveAspectRatio="xMidYMid slice" ${extra}/>`;
const text = (s, x, y, o = {}) => `<text xml:space="preserve" x="${x}" y="${y}" font-family="${o.font || F.sans}" font-size="${o.size || 40}" font-weight="${o.weight || 400}" fill="${o.fill || C.cream}" ${o.anchor ? `text-anchor="${o.anchor}"` : ''} ${o.spacing != null ? `letter-spacing="${o.spacing}"` : ''} ${o.opacity != null ? `opacity="${o.opacity}"` : ''} ${o.extra || ''}>${esc(s)}</text>`;
/** Font size that keeps `s` inside maxW (approximate glyph width factor k). */
const fit = (s, maxW, max, k = .6, min = 22) => Math.max(min, Math.min(max, Math.floor(maxW / Math.max(1, String(s).length * k))));
/** Small HOD wordmark sticker. */
const hodMark = (x, y, s = 1, fill = C.gold) => `<g transform="translate(${x} ${y}) scale(${s})"><text x="0" y="0" font-family="${F.anton}" font-size="64" fill="${fill}" letter-spacing="4">HOD</text><text x="2" y="30" font-family="${F.sans}" font-size="17" fill="${fill}" letter-spacing="4" font-weight="700">KORAMANGALA</text></g>`;
/** Reveal text by words: per-word fade/slide. */
function words(str, x, y, t, start, o = {}) {
  const ws = String(str).split(' '); const step = o.step ?? .12; const size = o.size || 80;
  let out = `<text xml:space="preserve" x="${x}" y="${y}" font-family="${o.font || F.anton}" font-size="${size}" font-weight="${o.weight || 400}" fill="${o.fill || C.cream}" ${o.anchor ? `text-anchor="${o.anchor}"` : ''} letter-spacing="${o.spacing || 0}">`;
  ws.forEach((w, i) => { const p = out3(prog(t, start + i * step, start + i * step + .45)); out += `<tspan opacity="${p.toFixed(3)}" dy="0">${esc(w)}${i < ws.length - 1 ? ' ' : ''}</tspan>`; });
  const p0 = out3(prog(t, start, start + .5));
  return `<g transform="translate(0 ${((1 - p0) * 30).toFixed(1)})">${out}</text></g>`;
}
/** Typewriter: first n characters. */
const typed = (s, t, a, cps = 22) => s.slice(0, Math.max(0, Math.floor((t - a) * cps)));

/** ffmpeg motion for a still base. Expressions are single-quoted so commas are safe. */
function stillMotion(base, n) {
  const z = base.zoom ?? .08, mid = `iw/2-(iw/zoom/2)`, midY = `ih/2-(ih/zoom/2)`;
  // Smooth, shake-free poster motions (legacy 'shake'/'pulse' map to calm equivalents).
  if (base.motion === 'zoom' || base.motion === 'shake') return `zoompan=z='1+0.06*on/${n}':x='${mid}':y='${midY}':d=1`;
  if (base.motion === 'pan') return `zoompan=z='1.06':x='(iw-iw/zoom)*(0.15+0.7*on/${n})':y='${midY}':d=1`;
  if (base.motion === 'glow' || base.motion === 'pulse') return `zoompan=z='1.02+0.015*sin(2*PI*on/${FPS * 3})':x='${mid}':y='${midY}':d=1`;
  if (base.motion === 'reveal') return `zoompan=z='1.10-0.08*(1-pow(1-min(on/${FPS * 2},1),3))':x='${mid}':y='${midY}':d=1`;
  return `zoompan=z='1+${z}*on/${n}':x='${mid}':y='${midY}':d=1`;
}
function ffArgs({ dur, base, audio, outFile }) {
  const n = Math.round(dur * FPS);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-'];
  if (base && base.image) {
    args.push('-loop', '1', '-framerate', String(FPS), '-t', String(dur), '-i', base.image,
      '-filter_complex', `[1:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},${stillMotion(base, n)}:s=${W}x${H}:fps=${FPS}${base.grade ? ',' + base.grade : ''},setsar=1[b];[b][0:v]overlay=format=auto,format=yuv420p[v]`,
      '-map', '[v]', '-an');
  } else if (base && base.video) {
    args.push('-ss', String(base.start || 0), '-t', String(dur), '-i', base.video,
      '-filter_complex', `[1:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1${base.grade ? ',' + base.grade : ''}[b];[b][0:v]overlay=format=auto,format=yuv420p[v]`,
      '-map', '[v]', ...(audio ? ['-map', '1:a:0?', '-af', `afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, dur - .8).toFixed(2)}:d=0.8`, '-c:a', 'aac', '-b:a', '160k'] : ['-an']));
  } else args.push('-an');
  args.push('-t', String(dur), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outFile);
  return args;
}
const svgDoc = body => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${body}</svg>`;
const raster = svg => sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();

/**
 * Render frames → MP4. frame(t) returns the SVG body (W×H).
 * Frames rasterise concurrently (in order) and identical consecutive frames are reused.
 */
async function render({ name, outDir, outFile, dur, frame, base, audio = true, concurrency = 4 }) {
  outFile = outFile || path.join(outDir, name + '.mp4');
  const n = Math.round(dur * FPS);
  const ff = spawn(process.env.STORY_FFMPEG_PATH || require('ffmpeg-static'), ffArgs({ dur, base, audio, outFile }), { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '', closed = false; ff.stderr.on('data', d => { err += d; });
  const done = new Promise((res, rej) => ff.on('close', c => { closed = true; c === 0 ? res() : rej(new Error('ffmpeg ' + c + ' ' + err.slice(-800))); }));
  ff.stdin.on('error', () => { /* surfaced by `done` */ });
  const pending = []; let last = null, lastSvg = null;
  const queue = i => {
    const svg = frame(i / FPS);
    if (svg !== lastSvg) { lastSvg = svg; last = raster(svgDoc(svg)); }
    pending.push(last);
  };
  let next = 0;
  while (next < Math.min(n, concurrency)) queue(next++);
  for (let i = 0; i < n; i++) {
    const raw = await pending.shift();
    if (next < n) queue(next++);
    if (closed) break;
    if (!ff.stdin.write(raw)) await new Promise(r => ff.stdin.once('drain', r));
  }
  ff.stdin.end();
  await done;
  return outFile;
}
module.exports = { W, H, FPS, C, F, clamp, prog, out3, inout, back, esc, rnd, img, image, text, fit, hodMark, words, typed, render, ffArgs, stillMotion };
