'use strict';

/**
 * Pure Meta ads autopilot planner. No network, Firestore or Meta access.
 *
 * Phase 1 deliberately stops at a reviewed plan plus dry-run Meta payloads.
 * Nothing here can spend money; the Meta executor is a later, separate step.
 */

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
const OVER_BUDGET_RULES = Object.freeze(['weekends_first', 'scale_equal', 'date_order']);
const MONTHS = Object.freeze({
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8,
  sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
});
const MAX_RUPEES = 10000000;

const DEFAULT_SETTINGS = Object.freeze({
  version: 1,
  monthlyCap: 50000,
  budgets: Object.freeze({ mon: 3000, tue: 3000, wed: 1000, thu: 3000, fri: 3000, sat: 3000, sun: 3000 }),
  overBudgetRule: 'weekends_first',
  priorityDays: Object.freeze(['fri', 'sat']),
  reelDays: Object.freeze(['fri', 'sat', 'sun']),
  startDaysBefore: 3,
  endTime: '22:00',
  minEventBudget: 500,
  reelBudget: 3000,
  driveFolders: Object.freeze({}),
});

class PlanError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function fail(code, message) { throw new PlanError(code, message); }

function isMonthKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 2024 && year <= 2100;
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function wholeRupees(value, code, min = 0) {
  if (!Number.isInteger(value) || value < min || value > MAX_RUPEES) {
    fail(code, 'Enter a whole rupee amount between ' + min + ' and ' + MAX_RUPEES + '.');
  }
  return value;
}

function validateDriveFolderUrl(value) {
  if (typeof value !== 'string' || value.length > 600) fail('invalid_folder_url', 'Enter a valid Google Drive folder link.');
  let url;
  try { url = new URL(value.trim()); } catch { fail('invalid_folder_url', 'Enter a valid Google Drive folder link.'); }
  const match = url.pathname.match(/^\/(?:drive\/)?(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{10,100})\/?$/);
  if (url.protocol !== 'https:' || url.hostname !== 'drive.google.com' || !match) {
    fail('invalid_folder_url', 'Enter a valid Google Drive folder link.');
  }
  const resourceKey = url.searchParams.get('resourcekey') || '';
  if (resourceKey && !/^[A-Za-z0-9_-]{1,200}$/.test(resourceKey)) fail('invalid_folder_url', 'Enter a valid Google Drive folder link.');
  return { folderId: match[1], resourceKey, url: 'https://drive.google.com/drive/folders/' + match[1] + (resourceKey ? '?resourcekey=' + resourceKey : '') };
}

/** Strict settings validation. Unknown keys are dropped, never stored. */
function validateSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('invalid_settings', 'Settings are missing.');
  const budgets = {};
  for (const day of DAYS) {
    budgets[day] = wholeRupees(input.budgets && input.budgets[day], 'invalid_budget', 0);
  }
  const monthlyCap = wholeRupees(input.monthlyCap, 'invalid_monthly_cap', 1);
  if (!OVER_BUDGET_RULES.includes(input.overBudgetRule)) fail('invalid_rule', 'Choose an over-budget rule.');
  const dayList = (value, code) => {
    if (!Array.isArray(value) || value.length > 7 || value.some(d => !DAYS.includes(d))) fail(code, 'Choose valid days.');
    return DAYS.filter(d => value.includes(d));
  };
  const startDaysBefore = input.startDaysBefore;
  if (!Number.isInteger(startDaysBefore) || startDaysBefore < 0 || startDaysBefore > 21) {
    fail('invalid_start_days', 'Start ads between 0 and 21 days before the event.');
  }
  if (typeof input.endTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.endTime)) {
    fail('invalid_end_time', 'Enter the ad end time as HH:MM (24-hour).');
  }
  const minEventBudget = wholeRupees(input.minEventBudget, 'invalid_min_budget', 0);
  const reelBudget = wholeRupees(input.reelBudget === undefined ? DEFAULT_SETTINGS.reelBudget : input.reelBudget, 'invalid_budget', 0);
  const driveFolders = {};
  const folders = input.driveFolders || {};
  if (typeof folders !== 'object' || Array.isArray(folders) || Object.keys(folders).length > 36) {
    fail('invalid_folder_url', 'Too many Drive folders.');
  }
  for (const [month, url] of Object.entries(folders)) {
    if (!isMonthKey(month)) fail('invalid_month', 'Invalid month.');
    if (url === '' || url == null) continue;
    driveFolders[month] = validateDriveFolderUrl(url).url;
  }
  return {
    version: 1, monthlyCap, budgets, overBudgetRule: input.overBudgetRule,
    priorityDays: dayList(input.priorityDays, 'invalid_priority_days'),
    reelDays: dayList(input.reelDays, 'invalid_reel_days'),
    startDaysBefore, endTime: input.endTime, minEventBudget, reelBudget, driveFolders,
  };
}

function mergeSettings(stored) {
  if (!stored) return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  try {
    return validateSettings({ ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), ...stored });
  } catch {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }
}

/** UTC ms for a wall-clock IST date/time. */
function istMs(isoDate, hhmm = '00:00') {
  const [y, m, d] = isoDate.split('-').map(Number);
  const [h, min] = hhmm.split(':').map(Number);
  return Date.UTC(y, m - 1, d, h, min) - IST_OFFSET_MS;
}

function istDateOf(ms) {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function dayOf(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

function addDays(isoDate, days) {
  return istDateOf(istMs(isoDate) + days * DAY_MS);
}

function isoIst(ms) {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 19) + '+05:30';
}

/**
 * Parses event-folder names such as "21 SEPT MON", "7 Nov", "07-11" or
 * "2026-11-07". The year always comes from the selected plan month.
 */
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
function folderDate(name, monthKey) {
  if (typeof name !== 'string' || !isMonthKey(monthKey)) return null;
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const text = name.trim().toLowerCase();
  let day = null;
  let foundMonth = null;
  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) {
    if (Number(m[1]) !== year) return null;
    foundMonth = Number(m[2]); day = Number(m[3]);
  } else if ((m = text.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s._-]*([a-z]{3,9})\b/))) {
    const key = m[2] in MONTHS ? m[2] : m[2].slice(0, 3);
    const wd = WEEKDAYS.indexOf(m[2].slice(0, 3));
    if (!(key in MONTHS) && wd >= 0) {
      // "01 TUE" inside the month folder (December 2026 naming): the month comes from the plan
      // month, and the weekday must match that date so a wrong folder is never matched.
      day = Number(m[1]); foundMonth = month;
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if (!isIsoDate(iso) || new Date(iso + 'T00:00:00Z').getUTCDay() !== wd) return null;
    } else {
      if (!(key in MONTHS)) return null;
      day = Number(m[1]); foundMonth = MONTHS[key];
    }
  } else if ((m = text.match(/^(\d{1,2})[./-](\d{1,2})\b/))) {
    day = Number(m[1]); foundMonth = Number(m[2]);
  } else {
    return null;
  }
  if (foundMonth !== month) return null;
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : null;
}

const NON_STORY_EXPORTS = ['bookmyshow', 'bms', 'district', 'highape', 'insider', 'swiggy', 'sort my scene', 'led'];

// Feed poster names in preference order. The owner asked for the 1:1 export,
// so square names win over INSTA POST (which may be a 4:5 crop).
const POST_NAME_RANK = Object.freeze({ '1:1': 0, '1 1': 1, '1_1': 2, '11': 3, 'insta post': 4 });

/** Returns the creative kind for a Drive file: post, story, reel or null. */
function classifyCreative(name, mimeType) {
  if (typeof name !== 'string' || typeof mimeType !== 'string') return null;
  const raw = name.toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '').trim().replace(/\s+/g, ' ');
  const stem = raw.replace(/[_-]+/g, ' ');
  if (NON_STORY_EXPORTS.some(word => stem.includes(word))) return null;
  const mime = mimeType.toLowerCase();
  const story = /\bstory\b/.test(stem);
  if (mime.startsWith('video/')) return story ? 'story' : 'reel';
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) return null;
  if (story) return 'story';
  if (raw in POST_NAME_RANK) return 'post';
  return null;
}

function postRank(name) {
  const raw = String(name).toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '').trim().replace(/\s+/g, ' ');
  return raw in POST_NAME_RANK ? POST_NAME_RANK[raw] : 99;
}

function sizeOf(file) {
  const w = Number(file && file.width);
  const h = Number(file && file.height);
  return Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 ? { width: w, height: h } : {};
}

/**
 * files: [{ id, name, mimeType, folderName }]. Returns per-date creatives and
 * warnings; the first file wins deterministically and duplicates are reported.
 */
function matchCreatives(files, monthKey) {
  const byDate = {};
  const warnings = [];
  const sorted = [...(files || [])].sort((a, b) =>
    String(a.folderName).localeCompare(String(b.folderName)) || String(a.name).localeCompare(String(b.name)));
  for (const file of sorted) {
    const date = folderDate(file.folderName, monthKey);
    const kind = date && classifyCreative(file.name, file.mimeType);
    if (!kind) continue;
    const slot = byDate[date] || (byDate[date] = {});
    const ref = { fileId: file.id, name: file.name, mimeType: file.mimeType, folderName: file.folderName, ...sizeOf(file) };
    if (slot[kind]) {
      const better = kind === 'post' && postRank(file.name) < postRank(slot[kind].name);
      const tie = kind !== 'post' || postRank(file.name) === postRank(slot[kind].name);
      if (better) slot[kind] = ref;
      else if (tie) {
        warnings.push({ date, code: 'duplicate_' + kind, message: `More than one ${kind} file for ${date}; using "${slot[kind].name}".` });
      }
      continue;
    }
    slot[kind] = ref;
  }
  return { byDate, warnings };
}

/** Allocates whole-rupee budgets under the monthly cap. Input rows keep order. */
function allocateBudgets(rows, settings) {
  const cap = settings.monthlyCap;
  const total = rows.reduce((sum, r) => sum + r.baseBudget, 0);
  const out = rows.map(r => ({ ...r, budget: r.baseBudget, reduced: false }));
  if (total <= cap) return out;
  const scale = (list, available) => {
    const sum = list.reduce((s, r) => s + r.baseBudget, 0);
    if (sum === 0) return;
    const factor = Math.min(1, Math.max(0, available) / sum);
    for (const r of list) {
      r.budget = Math.floor(r.baseBudget * factor);
      r.reduced = r.budget < r.baseBudget;
    }
  };
  if (settings.overBudgetRule === 'scale_equal') {
    scale(out, cap);
  } else if (settings.overBudgetRule === 'date_order') {
    let left = cap;
    for (const r of [...out].sort((a, b) => a.date.localeCompare(b.date))) {
      r.budget = Math.min(r.baseBudget, left);
      r.reduced = r.budget < r.baseBudget;
      left -= r.budget;
    }
  } else {
    const priority = out.filter(r => settings.priorityDays.includes(r.day));
    const others = out.filter(r => !settings.priorityDays.includes(r.day));
    const prioritySum = priority.reduce((s, r) => s + r.baseBudget, 0);
    scale(priority, cap);
    scale(others, cap - Math.min(prioritySum, cap));
  }
  return out;
}

/** Contiguous [start,end) intervals inside the window on the given IST days. */
function dayIntervals(startMs, endMs, days) {
  const intervals = [];
  if (!(endMs > startMs) || !days.length) return intervals;
  let cursor = istMs(istDateOf(startMs));
  while (cursor < endMs) {
    const next = cursor + DAY_MS;
    if (days.includes(dayOf(istDateOf(cursor)))) {
      const s = Math.max(cursor, startMs);
      const e = Math.min(next, endMs);
      const last = intervals[intervals.length - 1];
      if (last && last.end === s) last.end = e;
      else if (e > s) intervals.push({ start: s, end: e });
    }
    cursor = next;
  }
  return intervals;
}

const VENUE_LINE = 'HOD Club, 36, 4th B Cross Rd, 5th Block, Koramangala, Bengaluru, Karnataka 560095';
const HELP_PHONE = '+91 96864 44906';

function str(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, max) : '';
}

/** "SAHIL — Halloween Hangover — Live at HOD" → "Halloween Hangover". */
function eventName(title, dj) {
  let parts = String(title || '').split(/\s+[—–-]\s+/).map(x => x.trim()).filter(Boolean);
  parts = parts.filter(x => !/^live at hod$/i.test(x));
  if (dj && parts.length > 1 && parts[0].toLowerCase() === String(dj).trim().toLowerCase()) parts = parts.slice(1);
  return parts.join(' — ') || String(title || 'Event');
}

/** "8:00 PM" → "8 PM"; anything unparseable falls back to 8 PM. */
function startTimeLabel(time) {
  const m = String(time || '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/i);
  if (!m) return '8 PM';
  return `${Number(m[1])}${m[2] && m[2] !== '00' ? ':' + m[2] : ''} ${m[3].toUpperCase()}M`;
}

function longDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const weekday = dt.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  const month = dt.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  return `${weekday}, ${d} ${month} ${y}`;
}

/** Opening vibe lines: the event description (first ~2 sentences), else a default. */
function vibeLines(description, name, dj, isoDate) {
  const text = str(description, 2000).replace(/\s+/g, ' ');
  if (text) {
    const sentences = text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || [text];
    let out = '';
    for (const s of sentences) {
      if ((out + s).length > 280) break;
      out += s;
    }
    return (out || text.slice(0, 277) + '…').trim();
  }
  const weekday = longDate(isoDate).split(',')[0];
  return `${name} takes over HOD this ${weekday}${dj ? ` with ${dj} on the decks` : ''}. Lights, loud music and a dancefloor that doesn't quit. 🔥`;
}

/** Owner-approved ad text layout (2026-10-23). */
function buildAdCopy(ev) {
  const dj = str(ev.dj || ev.artist, 80);
  const genre = str(ev.genre, 80);
  const name = eventName(ev.title, dj);
  const lines = [vibeLines(ev.description, name, dj, ev.date), ''];
  if (dj) lines.push(`🎧 ${dj}`);
  if (genre) lines.push(`🎶 ${genre}`);
  lines.push(`📅 ${longDate(ev.date)}`, `⏰ ${startTimeLabel(ev.time)} onwards`, `📍 ${VENUE_LINE}`, '',
    '🚗 Valet parking available | 21+ only',
    '⚠️ GUESTLIST CLOSES POST 9 PM — cover charges apply at the venue',
    '🎟️ Book tables and tickets at hodclub.in',
    `📞 For assistance: ${HELP_PHONE}`);
  const djTag = dj ? (/^dj\b/i.test(dj) ? dj : 'DJ ' + dj) : '';
  const headline = djTag ? `${djTag} LIVE AT HOD | ${name}` : `${name} AT HOD CLUB`;
  return {
    primaryText: lines.join('\n'),
    headline: headline.toUpperCase().slice(0, 80),
    description: 'Guestlist closes 9 PM · Book on hodclub.in',
  };
}

function eventPoster(event) {
  const images = Array.isArray(event.images) ? event.images : [];
  const url = typeof event.image === 'string' && event.image ? event.image : images.find(i => typeof i === 'string' && i);
  return typeof url === 'string' && /^https:\/\//.test(url) ? url : '';
}

/**
 * Builds the month plan. `events` are Firestore event docs; `creatives` is the
 * output of matchCreatives (or null when no Drive folder is configured).
 */
function buildMonthPlan({ monthKey, events, settings, creatives, nowMs = Date.now() }) {
  if (!isMonthKey(monthKey)) fail('invalid_month', 'Choose a valid month.');
  const rows = [];
  for (const ev of events || []) {
    if (!ev || ev.published === false || !isIsoDate(ev.date) || !ev.date.startsWith(monthKey)) continue;
    const day = dayOf(ev.date);
    rows.push({
      eventId: String(ev.id || ''), title: String(ev.title || ev.name || 'Event').slice(0, 160),
      date: ev.date, day, baseBudget: settings.budgets[day] || 0, poster: eventPoster(ev),
      copy: buildAdCopy({ ...ev, title: String(ev.title || ev.name || 'Event') }),
    });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  const endHour = Number(settings.endTime.slice(0, 2));
  for (const r of rows) {
    const endDate = endHour < 12 ? addDays(r.date, 1) : r.date;
    r.endMs = istMs(endDate, settings.endTime);
    r.startMs = istMs(addDays(r.date, -settings.startDaysBefore));
  }
  // Budgets are only prefilled from the weekday rules; the owner edits them
  // per event before publishing, so nothing is reduced or skipped here.
  const slots = (creatives && creatives.byDate) || {};
  const plan = rows.map(r => {
    const warnings = [];
    const slot = slots[r.date] || {};
    let status = 'ready';
    if (r.endMs <= nowMs) status = 'finished';
    else if (!slot.post && !r.poster) {
      status = 'missing_poster';
      warnings.push('No 1:1 poster in the Drive day folder or on the event.');
    }
    const startMs = Math.max(r.startMs, Math.min(nowMs, r.endMs));
    const reelIntervals = slot.reel ? dayIntervals(startMs, r.endMs, DAYS) : [];
    if (status === 'ready' || status === 'finished') {
      if (!creatives) warnings.push('No Drive folder linked for this month; using the website poster, post ad only.');
      else {
        if (!slot.post) warnings.push('No 1:1 file in the Drive day folder; using the website poster (lower quality).');
        else if (slot.post.width && slot.post.height) {
          const ratio = slot.post.width / slot.post.height;
          if (ratio < 0.95 || ratio > 1.05) warnings.push(`"${slot.post.name}" is ${slot.post.width}×${slot.post.height}, not square.`);
          if (Math.min(slot.post.width, slot.post.height) < 1080) warnings.push(`"${slot.post.name}" is below 1080 px; Meta may show it soft.`);
        }
        if (!slot.story) warnings.push('Story file missing in Drive; the post ad runs in Feed only.');
        if (slot.reel && !reelIntervals.length) warnings.push('Reel found, but the advertising window has ended.');
      }
    }
    const ads = [];
    if (status === 'ready') {
      const feed = slot.post ? { source: 'drive', ...slot.post } : { source: 'website', url: r.poster };
      ads.push({ kind: 'post', placements: slot.story ? ['feed', 'stories', 'reels'] : ['feed'], feed, story: slot.story || null });
      if (slot.reel && reelIntervals.length) {
        ads.push({ kind: 'reel', reel: slot.reel, activeWindows: reelIntervals.map(i => ({ start: isoIst(i.start), end: isoIst(i.end) })) });
      }
    }
    return {
      eventId: r.eventId, title: r.title, date: r.date, day: r.day, status,
      baseBudget: r.baseBudget, budget: status === 'ready' ? r.baseBudget : 0,
      reelBudget: status === 'ready' && slot.reel ? settings.reelBudget : 0,
      startDaysBefore: settings.startDaysBefore, endTime: settings.endTime,
      start: isoIst(startMs), end: isoIst(r.endMs), poster: r.poster, copy: r.copy,
      post: slot.post || null, story: slot.story || null, reel: slot.reel || null, ads, warnings,
    };
  });
  const planned = plan.reduce((s, p) => s + p.budget + p.reelBudget, 0);
  return {
    monthKey, monthlyCap: settings.monthlyCap, requested: planned, planned,
    remaining: settings.monthlyCap - planned, overBudget: planned > settings.monthlyCap,
    rule: settings.overBudgetRule, events: plan,
    driveWarnings: creatives ? creatives.warnings : [],
  };
}

const MIN_AD_BUDGET = 100;

function copyField(value, max, code, required) {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/[ \t]+\n/g, '\n').trim() : '';
  if ((required && !text) || text.length > max) fail(code, 'Check the ad text.');
  return text;
}

/** Per-event choices made on the review card (budgets, window, edited text). */
/** Reels uploaded from the POS land in the existing public event-reels Storage folder. */
const REEL_UPLOAD_RE = /^event-reels\/[A-Za-z0-9_-]+\.(mp4|mov)$/;

function validateEventOptions(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('invalid_event_options', 'Options are missing.');
  const postBudget = wholeRupees(input.postBudget, 'invalid_event_budget', input.budgetMode ? 0 : MIN_AD_BUDGET);
  const reelBudget = wholeRupees(input.reelBudget, 'invalid_event_budget', 0);
  if (reelBudget > 0 && reelBudget < MIN_AD_BUDGET) fail('invalid_event_budget', 'Reel budget must be 0 or at least ₹100.');
  const startDaysBefore = input.startDaysBefore;
  if (!Number.isInteger(startDaysBefore) || startDaysBefore < 0 || startDaysBefore > 21) fail('invalid_start_days', 'Start 0–21 days before.');
  if (typeof input.endTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.endTime)) fail('invalid_end_time', 'Enter HH:MM.');
  const c = input.copy || {};
  let reelUpload = null;
  if (input.reelUpload != null) {
    const u = input.reelUpload;
    if (!u || typeof u !== 'object' || typeof u.storagePath !== 'string' || !REEL_UPLOAD_RE.test(u.storagePath)) {
      fail('invalid_reel_upload', 'The uploaded reel is not valid.');
    }
    reelUpload = { storagePath: u.storagePath, name: String(u.name || 'reel.mp4').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200) || 'reel.mp4' };
  }
  const validated = {
    reelUpload,
    postBudget, reelBudget, startDaysBefore, endTime: input.endTime, reelAllDays: input.reelAllDays === true,
    copy: {
      headline: copyField(c.headline, 255, 'invalid_ad_text', true),
      primaryText: copyField(c.primaryText, 2200, 'invalid_ad_text', true),
      description: copyField(c.description, 255, 'invalid_ad_text', false),
    },
  };
  return input.budgetMode ? require('./controls').validate(input, validated) : validated;
}

/**
 * Turns a ready plan event + the owner's card choices into what Meta receives.
 * Post and reel get separate budgets; the reel only exists when there is a
 * reel file, a reel budget and at least one reel day inside the window.
 */
function buildPublishEvent(planEvent, options, settings, nowMs) {
  if (options?.budgetMode) return require('./controls').build(planEvent, options, settings, nowMs);
  if (!planEvent || planEvent.status !== 'ready') fail('test_event_not_ready', 'Not ready.');
  const o = validateEventOptions(options);
  const endHour = Number(o.endTime.slice(0, 2));
  const endMs = istMs(endHour < 12 ? addDays(planEvent.date, 1) : planEvent.date, o.endTime);
  const startMs = Math.max(istMs(addDays(planEvent.date, -o.startDaysBefore)), nowMs);
  if (!(endMs > startMs + 3600 * 1000)) fail('window_over', 'The ad window is too short or already over.');
  const reelDays = [...DAYS];
  const warnings = [];
  const post = planEvent.ads.find(a => a.kind === 'post');
  const ads = [post];
  // A reel uploaded on the card wins over the Drive reel (the owner chose it on purpose).
  const reelFile = o.reelUpload
    ? { source: 'storage', storagePath: o.reelUpload.storagePath, name: o.reelUpload.name, mimeType: o.reelUpload.storagePath.endsWith('.mov') ? 'video/quicktime' : 'video/mp4' }
    : planEvent.reel;
  if (reelFile && o.reelBudget > 0) {
    if (dayIntervals(startMs, endMs, reelDays).length) ads.push({ kind: 'reel', reel: reelFile });
    else warnings.push('Reel skipped: the ad window has no reel days.');
  }
  const hasReel = ads.length > 1;
  return {
    eventId: planEvent.eventId, title: planEvent.title, date: planEvent.date, status: 'ready',
    budget: o.postBudget, reelBudget: hasReel ? o.reelBudget : 0, reelDays: hasReel ? reelDays : [],
    start: isoIst(startMs), end: isoIst(endMs), copy: o.copy, ads, warnings,
  };
}

/**
 * Dry-run Meta Marketing API objects for one ready event. Only the parts this
 * plan owns are filled; objective, destination and targeting are confirmed
 * when the ad account is connected, so they are left explicit as pending.
 */
function metaDryRun(event) {
  if (!event || event.status !== 'ready') return null;
  const name = `HOD ${event.date} ${event.title}`.slice(0, 200);
  return {
    campaign: { name, status: 'PAUSED', special_ad_categories: [], objective: 'PENDING_CONNECTION',
      lifetime_budget: Math.round(Number(event.budget) + Number(event.reelBudget || 0)) * 100,
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP' },
    adset: {
      name, status: 'PAUSED',
      start_time: event.start, end_time: event.end,
      targeting: 'PENDING_CONNECTION', destination: 'PENDING_CONNECTION',
    },
    ads: event.ads.map(ad => ad.kind === 'post'
      ? {
        name: name + ' POST', status: 'ACTIVE',
        feedImage: ad.feed.source === 'drive' ? { driveFile: ad.feed.fileId } : { url: ad.feed.url },
        storyFile: ad.story && ad.story.fileId,
      }
      : { name: name + ' REEL', status: 'SCHEDULED_TOGGLE', reelFile: ad.reel.fileId, activeWindows: ad.activeWindows }),
  };
}

module.exports = {
  DAYS, DEFAULT_SETTINGS, OVER_BUDGET_RULES, PlanError, isMonthKey, isIsoDate,
  validateDriveFolderUrl, validateSettings, mergeSettings, istMs, dayOf, folderDate,
  classifyCreative, matchCreatives, allocateBudgets, dayIntervals, buildMonthPlan, metaDryRun,
  buildAdCopy, eventName, startTimeLabel, validateEventOptions, buildPublishEvent, MIN_AD_BUDGET,
};
