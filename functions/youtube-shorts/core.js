'use strict';

/**
 * YouTube Shorts bot — pure planning and text helpers (no Firebase, no network).
 *
 * Owner rules (2026-10-26):
 *  - Reels come from ONE Drive folder ("Reels"/"Promo"), set on the POS page.
 *  - At most one upload per day. A reel whose file or folder name carries a
 *    date ("31 OCT", "31-10", "2026-10-31") goes up a few days before that
 *    event; undated reels fill the days when nothing dated is due.
 */

const metaCore = require('../meta-ads/core');

const DAY_MS = 86400000;
const IST_MS = 330 * 60000;
const MAX_TITLE = 100; // YouTube hard limit
const MAX_FAILS = 3;
const HASHTAGS = '#HODClub #Bangalore #Koramangala #BangaloreNightlife #Shorts';
const GENERIC_TITLES = [
  'Inside HOD CLUB, Koramangala',
  'A Night at HOD CLUB, Bengaluru',
  'HOD CLUB Nights, Koramangala',
  'The HOD CLUB Experience, Bengaluru',
  'Weekend Energy at HOD CLUB',
];

const todayIst = nowMs => new Date(nowMs + IST_MS).toISOString().slice(0, 10);

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function monthKeysAround(iso) {
  const [y, m] = iso.split('-').map(Number);
  return [-1, 0, 1, 2].map(k => {
    const d = new Date(Date.UTC(y, m - 1 + k, 1));
    return d.toISOString().slice(0, 7);
  });
}

/**
 * Event date from a reel's file name or its folder name. Only dates from last
 * month to two months ahead count (folder names carry no year).
 */
function reelDate(file, today) {
  const stem = String(file.name || '').replace(/\.[a-z0-9]{2,5}$/i, '');
  for (const text of [stem, String(file.folderName || '')]) {
    for (const mk of monthKeysAround(today)) {
      const iso = metaCore.folderDate(text, mk);
      if (iso) return iso;
    }
  }
  return null;
}

const isVideo = f => /^video\//i.test(String(f && f.mimeType || ''));

/**
 * files:   Drive rows [{id, name, mimeType, folderName}]
 * uploads: {fileId: {state, fails, videoId, url, privacy, at, error}}
 * → { rows: [...all reels with status], next: row|null }
 *
 * status: uploaded | uploading | stuck | due | scheduled | waiting | missed | failed
 */
function plan({ files, uploads = {}, today, daysBefore = 2 }) {
  const rows = [];
  for (const f of files || []) {
    if (!isVideo(f) || typeof f.id !== 'string') continue;
    const up = uploads[f.id] || null;
    const date = reelDate(f, today);
    const dueDate = date ? addDays(date, -daysBefore) : null;
    let status;
    if (up && up.state === 'uploaded') status = 'uploaded';
    else if (up && up.state === 'uploading') status = 'uploading';
    else if (up && up.state === 'stuck') status = 'stuck';
    else if (up && up.state === 'failed' && (up.fails || 0) >= MAX_FAILS) status = 'failed';
    else if (date && today > date) status = 'missed';
    else if (date) status = today >= dueDate ? 'due' : 'scheduled';
    else status = 'waiting';
    rows.push({ fileId: f.id, name: f.name, folderName: f.folderName || '', date, dueDate, status, upload: up });
  }
  const dated = rows.filter(r => r.status === 'due').sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const undated = rows.filter(r => r.status === 'waiting').sort((a, b) => a.name.localeCompare(b.name));
  const next = dated[0] || undated[0] || null;
  const order = { uploading: 0, due: 1, stuck: 2, failed: 3, scheduled: 4, waiting: 5, uploaded: 6, missed: 7 };
  rows.sort((a, b) => (order[a.status] - order[b.status])
    || String(a.date || '9999').localeCompare(String(b.date || '9999')) || a.name.localeCompare(b.name));
  return { rows, next };
}

// YouTube refuses "<" and ">" in titles and descriptions.
const ytClean = s => String(s || '').replace(/[<>]/g, '').replace(/\*\*/g, '');

/** A human-written file name becomes the title; camera names do not. */
function titleFromName(name) {
  const stem = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/^copy of\s+/i, '');
  if (/^(img|vid|pxl|dsc|mov|mvi|gopr|untitled|screen ?recording|whatsapp video|video|reel|final|export)\b|^(img|vid|pxl|dsc|mvi)[_-]?\d/i.test(stem)) return '';
  const t = stem.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  return /[a-z]{3,}/i.test(t) && !/^\d/.test(t) ? t : '';
}

function fitTitle(base) {
  const tail = ' #Shorts';
  let t = ytClean(base).replace(/\s+/g, ' ').trim();
  if (t.length > MAX_TITLE - tail.length) {
    t = t.slice(0, MAX_TITLE - tail.length + 1);
    const sp = t.lastIndexOf(' ');
    t = (sp > 30 ? t.slice(0, sp) : t.slice(0, MAX_TITLE - tail.length)).replace(/[\s|,:–—-]+$/, '');
  }
  return t + tail;
}

/**
 * Title + description for one reel.
 * event: {title, dj, date} or null; draft: the owner's saved listing text
 * (POS → Listings) or null; index picks a generic title for undated reels.
 */
function videoText({ row, event, draft, index = 0 }) {
  const content = require('../event-listing/content');
  let title;
  let body;
  if (event) {
    title = (draft && draft.title) || `${event.title}${event.dj ? ' | ' + event.dj : ''} at HOD CLUB`;
    if (draft && draft.description && content.isTemplate(draft)) {
      body = content.richLines(draft).map(l => l.text).join('\n');
    } else {
      body = [
        event.title + (event.dj ? ' — ' + content.featuring(event.dj) : ''),
        '',
        'Date: ' + content.templateDate(event.date),
        'Time: ' + content.TEMPLATE_TIME,
        'Venue: ' + content.VENUE_LINE,
        '',
        content.COVER_LINE + '.',
        'Entry strictly 21+ only. Valid photo ID required.',
        '',
        'Book your guest list, tickets and tables at hodclub.in',
        'For VVIP table bookings and assistance, call ' + content.PHONE,
      ].join('\n');
    }
  } else {
    title = titleFromName(row.name) || GENERIC_TITLES[Math.abs(index) % GENERIC_TITLES.length];
    body = [
      'HOD CLUB (House Of Dopamine), Koramangala, Bengaluru.',
      '',
      'Venue: ' + content.VENUE_LINE,
      'Entry strictly 21+ only. Valid photo ID required.',
      '',
      'Book your guest list, tickets and tables at hodclub.in',
      'For VVIP table bookings and assistance, call ' + content.PHONE,
    ].join('\n');
  }
  return {
    title: fitTitle(title),
    description: ytClean(body + '\n\n' + HASHTAGS).slice(0, 4900),
    tags: ['HOD Club', 'House Of Dopamine', 'Bangalore nightlife', 'Koramangala', 'Bengaluru club', 'Shorts'],
  };
}

module.exports = { plan, reelDate, videoText, titleFromName, fitTitle, todayIst, addDays, MAX_FAILS, DAY_MS };
