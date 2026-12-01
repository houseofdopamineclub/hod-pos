/** Pure event media wire-contract types and validators.
 *
 * Keep this module dependency-free. The root test command executes these
 * tests directly with Node's strip-types loader, outside Vite and Firebase.
 */

export interface EventMusicTrack {
  id: string;
  title: string;
  url: string;
  storagePath: string;
  durationSec: number;
}

export interface EventMusicSelection {
  trackId: string;
  title: string;
  url: string;
  durationSec: number;
  startSec: number;
  clipSeconds: 10 | 15;
}

export interface EventReel {
  id: string;
  url: string;
  title: string;
  durationSec: number;
  storagePath: string;
}

export const EVENT_MUSIC_MIN_SECONDS = 10;
export const EVENT_MUSIC_MAX_SECONDS = 1200;
export const EVENT_REEL_MAX_SECONDS = 120;
export const EVENT_REELS_MAX = 5;

export const EVENT_MEDIA_STORAGE_BUCKET = "hod-tickets.firebasestorage.app";
const FIREBASE_DOWNLOAD_URL_RE = new RegExp(
  "^https://firebasestorage\\.googleapis\\.com/v0/b/"
  + EVENT_MEDIA_STORAGE_BUCKET.replace(/\./g, "\\.")
  + "/o/",
);
const SELF_HOSTED_UPLOAD_URL_RE = /^https:\/\/[a-z0-9.-]+\/uploads\//i;
const MUSIC_PATH_RE = /^event-music\/[A-Za-z0-9_-]+\.mp3$/;
const REEL_PATH_RE = /^event-reels\/[A-Za-z0-9_-]+\.mp4$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const expected = new Set(keys);
  const actual = Object.keys(value);
  return actual.length === expected.size && actual.every((key) => expected.has(key));
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function publicDownloadUrl(value: unknown): value is string {
  return typeof value === "string"
    && value.length <= 2048
    && (FIREBASE_DOWNLOAD_URL_RE.test(value) || SELF_HOSTED_UPLOAD_URL_RE.test(value));
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Validate the exact event.music wire contract. durationSec travels with
 * the selection, so the clip can be proven to end within the selected track.
 */
export function validateEventMusic(value: unknown): EventMusicSelection | null {
  if (value === null) return null;
  if (!isRecord(value) || !hasExactKeys(value, [
    "trackId", "title", "url", "durationSec", "startSec", "clipSeconds",
  ])) return null;

  const trackId = value.trackId;
  const title = value.title;
  const url = value.url;
  const durationSec = value.durationSec;
  const startSec = value.startSec;
  const clipSeconds = value.clipSeconds;
  if (!boundedString(trackId, 200) || !boundedString(title, 200)
      || !publicDownloadUrl(url)
      || !finiteNumber(durationSec) || durationSec < EVENT_MUSIC_MIN_SECONDS
      || durationSec > EVENT_MUSIC_MAX_SECONDS
      || !finiteNumber(startSec) || startSec < 0
      || (clipSeconds !== 10 && clipSeconds !== 15)
      || startSec + clipSeconds > durationSec) {
    return null;
  }
  return {
    trackId: trackId.trim(),
    title: title.trim(),
    url,
    durationSec,
    startSec,
    clipSeconds,
  };
}

export function validateEventReel(value: unknown): EventReel | null {
  if (!isRecord(value) || !hasExactKeys(value, [
    "id", "url", "title", "durationSec", "storagePath",
  ])) return null;
  const id = value.id;
  const url = value.url;
  const title = value.title;
  const durationSec = value.durationSec;
  const storagePath = value.storagePath;
  if (!boundedString(id, 200) || !publicDownloadUrl(url) || !boundedString(title, 200)
      || !finiteNumber(durationSec) || durationSec <= 0 || durationSec > EVENT_REEL_MAX_SECONDS
      || typeof storagePath !== "string" || !REEL_PATH_RE.test(storagePath)) {
    return null;
  }
  return {
    id: id.trim(),
    url,
    title: title.trim(),
    durationSec,
    storagePath,
  };
}

export function validateEventReels(value: unknown): EventReel[] | null {
  if (!Array.isArray(value) || value.length > EVENT_REELS_MAX) return null;
  const reels: EventReel[] = [];
  for (const item of value) {
    const reel = validateEventReel(item);
    if (!reel) return null;
    reels.push(reel);
  }
  return reels;
}

/** Undefined means unedited; null/[] are explicit clearing values. */
export function normalizeEventMedia(value: {
  music?: unknown;
  reels?: unknown;
}): { music: EventMusicSelection | null; reels: EventReel[] } {
  const music = value.music === undefined ? null : validateEventMusic(value.music);
  const reels = value.reels === undefined ? [] : validateEventReels(value.reels);
  if (value.music !== undefined && value.music !== null && !music) {
    throw new Error("invalid_event_music");
  }
  if (value.reels !== undefined && !reels) {
    throw new Error("invalid_event_reels");
  }
  return { music, reels: reels || [] };
}

export const EVENT_MUSIC_PATH_RE = MUSIC_PATH_RE;
export const EVENT_REEL_PATH_RE = REEL_PATH_RE;