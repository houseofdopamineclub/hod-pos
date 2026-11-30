'use strict';
// Reusable motion engine: one ffmpeg pass composes a base (video clip or still)
// with timed PNG sprite layers that fade, slide and blink via overlay expressions.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { StudioError } = require('./core');

const FPS = 30;
const ffmpegPath = () => process.env.STORY_FFMPEG_PATH || require('ffmpeg-static');

function run(args, { stdout = false, allowFail = false, timeout = 240000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), args, { stdio: ['ignore', stdout ? 'pipe' : 'ignore', 'pipe'] });
    const out = []; let err = '';
    if (stdout) child.stdout.on('data', b => out.push(b));
    child.stderr.on('data', b => { err = (err + b).slice(-20000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('error', () => { clearTimeout(timer); reject(new StudioError('Video renderer could not start.')); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0 || allowFail) resolve({ out: Buffer.concat(out), err });
      else reject(new StudioError('Video rendering failed. Check the source clip format.'));
    });
  });
}

/** Duration, size and whether the clip really carries an audio stream. */
async function probe(file) {
  const { err } = await run(['-hide_banner', '-i', file], { allowFail: true });
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(err);
  const v = /Video:.*?(\d{2,5})x(\d{2,5})/.exec(err);
  return { duration: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, audio: /Stream #.*Audio:/.test(err),
    width: v ? +v[1] : 0, height: v ? +v[2] : 0 };
}

/** Per-sample brightness and motion, from tiny greyscale frames (inspects the real footage). */
async function lumaTrack(file, fps = 4, maxSeconds = 0) {
  const W = 9, H = 16;
  const { out } = await run(['-v', 'error', '-threads', '2', ...(maxSeconds ? ['-t', String(maxSeconds)] : []), '-i', file, '-vf', `fps=${fps},scale=${W}:${H}:flags=fast_bilinear,format=gray`, '-f', 'rawvideo', '-'], { stdout: true });
  const n = Math.floor(out.length / (W * H)), track = [];
  for (let i = 0; i < n; i++) {
    const f = out.subarray(i * W * H, (i + 1) * W * H);
    const luma = f.reduce((a, b) => a + b, 0) / f.length;
    const motion = i ? f.reduce((a, b, k) => a + Math.abs(b - out[(i - 1) * W * H + k]), 0) / f.length : 0;
    track.push({ t: i / fps, luma, motion });
  }
  return track;
}

/** Best contiguous window: lit, moving, no white flashes or near-black stretches. */
function bestWindow(track, duration, len, avoid = [], soft = false) {
  let best = null;
  for (let s = 0; s + len <= duration + 1e-6; s += 0.25) {
    const overlap = avoid.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, s + len) - Math.max(a, s)), 0);
    if (overlap && !soft) continue;
    const fr = track.filter(x => x.t >= s && x.t < s + len);
    if (!fr.length) continue;
    const mean = k => fr.reduce((a, x) => a + x[k], 0) / fr.length;
    // Hard cuts / flashes (huge frame difference, blown-out or black frames) read as glitches.
    const white = fr.filter(x => x.luma > 160).length / fr.length;
    const dark = fr.filter(x => x.luma < 22).length / fr.length;
    const flash = fr.filter(x => x.motion > 80).length / fr.length;
    const head = fr.slice(0, 3).some(x => x.motion > 60 || x.luma > 160 || x.luma < 22) ? .5 : 0;
    const score = Math.min(mean('luma'), 120) / 120 + Math.min(mean('motion'), 30) / 60 - 3 * white - 1.4 * dark - 1.5 * flash - head - overlap * .4;
    if (!best || score > best.score + 1e-9) best = { start: +s.toFixed(2), len, score: +score.toFixed(3) };
  }
  if (!best && avoid.length && !soft) return bestWindow(track, duration, len, avoid, true);
  if (!best) best = { start: 0, len: Math.min(len, duration), score: 0 };
  return best;
}

/** Layer: sprite (PNG buffer) placed at x,y, visible start..end, fading/sliding in. */
function layer(buf, x, y, start = 0, o = {}) {
  return { buf, x: Math.round(x), y: Math.round(y), start, end: o.end ?? Infinity, fade: o.fade ?? 0.45,
    fadeOut: o.fadeOut ?? 0.3, dx: o.dx || 0, dy: o.dy || 0, ease: o.ease ?? 0.7, enable: o.enable || '' };
}
const num = v => Number(v.toFixed(3));
function posExpr(base, delta, l) {
  if (!delta) return String(base);
  return `${base}+${delta}*pow(1-clip((t-${num(l.start)})/${num(l.ease)},0,1),3)`;
}

/** Build the single-pass ffmpeg command. layers must carry .file (written PNG). */
function motionArgs({ w, h, duration, base, layers, output, audio = false, grade = '' }) {
  const D = num(duration);
  const ins = base.type === 'video'
    ? ['-ss', String(base.start || 0), '-t', String(D), '-i', base.path]
    : ['-loop', '1', '-framerate', String(FPS), '-t', String(D), '-i', base.path];
  const drift = base.drift ? `scale=${Math.round(w * 1.06)}:${Math.round(h * 1.06)},crop=${w}:${h}:x='(iw-ow)/2*(1-t/${D})':y='(ih-oh)/2'` : '';
  const chain = [`[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}${drift ? ',' + drift : ''},fps=${FPS},setsar=1${grade ? ',' + grade : ''},format=yuv420p[b0]`];
  layers.forEach((l, i) => {
    // Decode each sprite once; the loop filter reuses that frame (low memory, low CPU).
    ins.push('-threads', '1', '-i', l.file);
    const fades = [l.fade > 0 ? `fade=t=in:st=${num(l.start)}:d=${num(l.fade)}:alpha=1` : '',
      Number.isFinite(l.end) && l.fadeOut > 0 ? `fade=t=out:st=${num(Math.max(l.start, l.end - l.fadeOut))}:d=${num(l.fadeOut)}:alpha=1` : ''].filter(Boolean);
    chain.push(`[${i + 1}:v]format=rgba,loop=loop=-1:size=1:start=0,setpts=N/${FPS}/TB,trim=duration=${D}${fades.length ? ',' + fades.join(',') : ''}[s${i}]`);
    const en = [`gte(t,${num(l.start)})`, Number.isFinite(l.end) ? `lt(t,${num(l.end)})` : '', l.enable].filter(Boolean).join('*');
    chain.push(`[b${i}][s${i}]overlay=x='${posExpr(l.x, l.dx, l)}':y='${posExpr(l.y, l.dy, l)}':enable='${en}':format=auto[b${i + 1}]`);
  });
  chain.push(`[b${layers.length}]format=yuv420p[v]`);
  const withAudio = audio && base.type === 'video';
  return ['-y', ...ins, '-filter_complex', chain.join(';'), '-map', '[v]',
    ...(withAudio ? ['-map', '0:a:0', '-af', `afade=t=in:d=0.25,afade=t=out:st=${num(Math.max(0, D - 0.7))}:d=0.7`, '-c:a', 'aac', '-b:a', '160k'] : ['-an']),
    '-t', String(D), '-r', String(FPS), '-c:v', 'libx264', '-threads', '4', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output];
}

/** Write sprites + base, render, return the MP4 bytes. */
async function renderSpec(spec, dir, name = 'motion') {
  await fs.mkdir(dir, { recursive: true });
  const layers = [];
  for (const [i, l] of spec.layers.entries()) { const file = path.join(dir, `${name}-l${i}.png`); await fs.writeFile(file, l.buf); layers.push({ ...l, file }); }
  let base = spec.base;
  if (base.type === 'image' && base.buf) { const file = path.join(dir, `${name}-base.png`); await fs.writeFile(file, base.buf); base = { ...base, path: file }; }
  const output = path.join(dir, `${name}.mp4`);
  await run(motionArgs({ ...spec, base, layers, output }));
  return { buffer: await fs.readFile(output), output };
}

/** Static frame of the same spec at time T (used for JPG companions and tests). */
// Default T is the spec's fully assembled moment (finalAt) — never Infinity, which
// used to drop every open-ended layer and produce a blank weekly feed.
async function still(spec, baseFrame, T) {
  if (!Number.isFinite(T)) T = Number.isFinite(spec.finalAt) ? spec.finalAt : Math.max(0, (spec.duration || 1) - .05);
  const vis = spec.layers.filter(l => l.start <= T && T < l.end && !l.enable);
  return sharp(baseFrame).resize(spec.w, spec.h, { fit: 'cover' })
    .composite(vis.map(l => ({ input: l.buf, left: Math.max(0, l.x), top: Math.max(0, l.y) }))).png().toBuffer();
}

/** Grab one frame of a rendered file (JPEG) at time t. */
/** Thumbnail moment: after the substantive content has animated in (not frame 0). */
const thumbTime = spec => Math.max(.5, Math.min((spec.duration || 1) - .1, Number.isFinite(spec.finalAt) ? spec.finalAt : spec.duration * .8));
async function frameAt(file, t) {
  const { out } = await run(['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'], { stdout: true });
  return out;
}

module.exports = { FPS, run, probe, lumaTrack, bestWindow, layer, motionArgs, renderSpec, still, frameAt, thumbTime };
