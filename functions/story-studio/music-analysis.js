'use strict';
// Track analysis from the real audio: tempo, beat grid, the drop and a waveform
// for the POS cropper. Pure DSP on decoded PCM (no external services).
const { spawn } = require('node:child_process');
const { StudioError } = require('./core');

const RATE = 11025, HOP = 256;
const ffmpeg = () => process.env.STORY_FFMPEG_PATH || require('ffmpeg-static');

function decode(file, maxSeconds = 600) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg(), ['-v', 'error', '-t', String(maxSeconds), '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; let size = 0;
    child.stdout.on('data', b => { out.push(b); size += b.length; });
    child.stderr.on('data', () => {});
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.on('error', () => { clearTimeout(timer); reject(new StudioError('Audio decoder could not start.')); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0 || size < RATE * 2 * 5) return reject(new StudioError('This audio file could not be read. Use an MP3, M4A or WAV of at least 5 seconds.'));
      const buf = Buffer.concat(out);
      resolve(new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)));
    });
  });
}

/** samples: Int16Array mono @ RATE. Returns { duration, bpm, firstBeat, drop, suggestedStart, peaks }. */
function analyse(samples) {
  const n = Math.floor(samples.length / HOP), energy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0; for (let k = i * HOP; k < (i + 1) * HOP; k++) s += samples[k] * samples[k];
    energy[i] = Math.log1p(Math.sqrt(s / HOP));
  }
  const onset = new Float64Array(n);
  for (let i = 1; i < n; i++) onset[i] = Math.max(0, energy[i] - energy[i - 1]);
  const fps = RATE / HOP;
  // Tempo: autocorrelation of the onset envelope, gently preferring club tempos (~124).
  let best = { score: -1, lag: 0 };
  const minLag = Math.floor(fps * 60 / 175), maxLag = Math.ceil(fps * 60 / 78);
  const span = Math.min(n, Math.floor(fps * 120));
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0; for (let i = lag; i < span; i++) s += onset[i] * onset[i - lag];
    const bpm = 60 * fps / lag, w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 124) / 0.6, 2));
    if (s * w > best.score) best = { score: s * w, lag };
  }
  // Refine the period with fractional lags around the best integer lag.
  // Each candidate period is scored at its best phase, so drift over a long track is penalised.
  let period = best.lag || fps * 60 / 124, phase = 0, top = -1;
  for (let l = Math.max(minLag, best.lag - 1); l <= best.lag + 1; l += 0.05) {
    for (let p = 0; p < l; p += 0.5) {
      let s = 0; for (let x = p; x < n; x += l) s += onset[Math.round(x)] || 0;
      if (s > top) { top = s; period = l; phase = p; }
    }
  }
  const beat = period / fps, firstBeat = phase / fps, duration = samples.length / RATE;
  // Drop: the beat where the next ~6 s gets much louder than the previous ~4 s.
  const rms = t => { const a = Math.max(0, Math.floor(t * fps)); return a < n ? energy[a] : 0; };
  const mean = (a, b) => { let s = 0, c = 0; for (let t = a; t < b; t += .25) { s += rms(t); c++; } return c ? s / c : 0; };
  let drop = firstBeat, dropScore = -Infinity;
  for (let t = firstBeat + Math.ceil((4 - firstBeat) / beat) * beat; t < Math.min(duration - 6, 240); t += beat) {
    const s = mean(t, t + 6) - mean(t - 4, t) + 1.5 * (mean(t, t + 1) - mean(t - 1, t));
    if (s > dropScore) { dropScore = s; drop = t; }
  }
  const suggestedStart = Math.max(0, drop - 4 * beat);
  const peaks = [], B = 400, per = Math.max(1, Math.floor(samples.length / B));
  let maxAll = 1; for (let i = 0; i < samples.length; i += 64) maxAll = Math.max(maxAll, Math.abs(samples[i]));
  for (let b = 0; b < B; b++) {
    let m = 0; for (let k = b * per; k < Math.min(samples.length, (b + 1) * per); k += 16) m = Math.max(m, Math.abs(samples[k]));
    peaks.push(Math.round(100 * m / maxAll));
  }
  return { duration: +duration.toFixed(2), bpm: +(60 / beat).toFixed(1), firstBeat: +firstBeat.toFixed(3),
    drop: +drop.toFixed(2), suggestedStart: +suggestedStart.toFixed(2), peaks };
}
/** Snap a chosen start (seconds) onto the track's beat grid. */
function snap(start, a) {
  const beat = 60 / (a.bpm || 124), k = Math.round((start - (a.firstBeat || 0)) / beat);
  return Math.max(0, +((a.firstBeat || 0) + k * beat).toFixed(3));
}
async function analyseFile(file) { return analyse(await decode(file)); }
module.exports = { analyse, analyseFile, decode, snap, RATE };
