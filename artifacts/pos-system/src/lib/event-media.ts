import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
} from "firebase/firestore";
import type { DocumentData, QueryDocumentSnapshot, QuerySnapshot } from "firebase/firestore";
import {
  deleteObject,
  getDownloadURL,
  ref as storageRef,
  uploadBytesResumable,
} from "firebase/storage";
import { auth, db, storage } from "./firebase";
import {
  EVENT_MUSIC_MAX_SECONDS,
  EVENT_MUSIC_MIN_SECONDS,
  EVENT_REEL_MAX_SECONDS,
  EVENT_MUSIC_PATH_RE,
  normalizeEventMedia,
  validateEventMusic,
  validateEventReel,
  validateEventReels,
  type EventMusicSelection,
  type EventMusicTrack,
  type EventReel,
} from "./event-media-contract";
export {
  EVENT_MEDIA_STORAGE_BUCKET,
  EVENT_MUSIC_MAX_SECONDS,
  EVENT_MUSIC_MIN_SECONDS,
  EVENT_REEL_MAX_SECONDS,
  EVENT_REELS_MAX,
  EVENT_MUSIC_PATH_RE,
  EVENT_REEL_PATH_RE,
  normalizeEventMedia,
  validateEventMusic,
  validateEventReel,
  validateEventReels,
} from "./event-media-contract";
export type { EventMusicSelection, EventMusicTrack, EventReel } from "./event-media-contract";

const EVENT_MUSIC_TRACKS_COL = "eventMusicTracks";

export const EVENT_MUSIC_MAX_BYTES = 20 * 1024 * 1024;
export const EVENT_REEL_MAX_BYTES = 50 * 1024 * 1024;

function randomUuid(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  // This fallback is only for older WebViews. It is still an unguessable
  // enough object name for Storage; no document identifier is trusted for ACL.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    .replace(/[^a-z0-9-]/gi, "");
}

function assertUploadFile(file: File, kind: "music" | "reel"): void {
  if (!file || typeof file !== "object"
      || typeof file.size !== "number" || !Number.isFinite(file.size)
      || typeof file.name !== "string" || typeof file.type !== "string") {
    throw new Error(kind === "music" ? "invalid_event_music_file" : "invalid_event_reel_file");
  }
  const lowerName = file.name.toLowerCase();
  const expectedType = kind === "music" ? "audio/mpeg" : "video/mp4";
  const expectedExt = kind === "music" ? ".mp3" : ".mp4";
  const maxBytes = kind === "music" ? EVENT_MUSIC_MAX_BYTES : EVENT_REEL_MAX_BYTES;
  if (file.size <= 0 || file.size > maxBytes) {
    throw new Error(kind === "music" ? "event_music_file_size" : "event_reel_file_size");
  }
  if (file.type.toLowerCase() !== expectedType || !lowerName.endsWith(expectedExt)) {
    throw new Error(kind === "music" ? "event_music_file_type" : "event_reel_file_type");
  }
}

/**
 * Ask the browser's actual media decoder for metadata. A filename/MIME check
 * alone is not enough: corrupt MP3/MP4 files must not enter the library.
 */
async function decodedDuration(file: File, kind: "music" | "reel"): Promise<number> {
  const urlApi = globalThis.URL;
  if (typeof document === "undefined" || !urlApi
      || typeof urlApi.createObjectURL !== "function") {
    throw new Error(kind === "music"
      ? "event_music_browser_decoder_required"
      : "event_reel_browser_decoder_required");
  }

  const element = document.createElement(kind === "music" ? "audio" : "video");
  const mime = kind === "music" ? "audio/mpeg" : "video/mp4";
  if (typeof element.canPlayType === "function" && !element.canPlayType(mime)) {
    throw new Error(kind === "music" ? "event_music_not_decodable" : "event_reel_not_decodable");
  }
  element.preload = "metadata";
  const objectUrl = urlApi.createObjectURL(file);
  try {
    return await new Promise<number>((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        callback();
      };
      element.onloadedmetadata = () => {
        const duration = Number(element.duration);
        const max = kind === "music" ? EVENT_MUSIC_MAX_SECONDS : EVENT_REEL_MAX_SECONDS;
        const min = kind === "music" ? EVENT_MUSIC_MIN_SECONDS : 0;
        if (!Number.isFinite(duration) || duration < min || duration > max) {
          finish(() => reject(new Error(kind === "music"
            ? "event_music_duration"
            : "event_reel_duration")));
          return;
        }
        finish(() => resolve(duration));
      };
      element.onerror = () => finish(() => reject(new Error(kind === "music"
        ? "event_music_not_decodable"
        : "event_reel_not_decodable")));
      element.src = objectUrl;
      // Explicit load is needed by Safari and several Android WebViews.
      element.load();
    });
  } finally {
    if (typeof urlApi.revokeObjectURL === "function") urlApi.revokeObjectURL(objectUrl);
    element.removeAttribute("src");
    element.load();
  }
}

/**
 * Diagnostic only: never grants access, changes claims, or prints credentials.
 * These are client observations, not proof of what Storage evaluated.
 */
async function describeMediaUploadDenial(uploadUid: string | null): Promise<string> {
  const user = auth.currentUser;
  if ((user?.uid ?? null) !== uploadUid) return "session=changed";
  if (!user) return "session=missing";
  if (user.isAnonymous) return "session=anonymous";
  let claims: Record<string, unknown>;
  try {
    claims = (await user.getIdTokenResult()).claims;
  } catch {
    return "credential=unavailable";
  }
  const owner = claims.email === "houseofdopamineclub@gmail.com"
    && claims.email_verified === true;
  const identity = typeof claims.staffId === "string" && claims.staffId === user.uid;
  const version = Number.isInteger(claims.authVersion);
  const manager = claims.mgr === true || claims.boss === true
    || ["admin", "manager"].includes(String(claims.role))
    || (Array.isArray(claims.roles)
      && claims.roles.some(role => role === "admin" || role === "manager"));
  const facts = [
    `sameApp=${auth.app === storage.app ? "yes" : "no"}`,
    `owner=${owner ? "yes" : "no"}`,
    `identity=${identity ? "match" : "mismatch"}`,
    `version=${version ? "integer" : "invalid"}`,
    `manager=${manager ? "yes" : "no"}`,
  ];
  // Only bounded, server-authoritative reads; never fetch another staff record.
  const [roster, library] = await Promise.all([
    identity ? getDocFromServer(doc(db, "posStaff", user.uid)).then(snapshot => {
      if (!snapshot.exists()) return "missing";
      const data = snapshot.data();
      if (!Object.hasOwn(data, "active")) return "active-field-missing";
      if (data.active === false) return "inactive";
      return data.authVersion === claims.authVersion ? "match" : "version-mismatch";
    }).catch(() => "unavailable") : Promise.resolve("not-checked"),
    getDocsFromServer(query(collection(db, EVENT_MUSIC_TRACKS_COL), limit(1)))
      .then(() => "allowed")
      .catch(() => "unavailable"),
  ]);
  if ((auth.currentUser?.uid ?? null) !== uploadUid) return "session=changed";
  return [...facts, `roster=${roster}`, `library=${library}`].join("; ");
}

async function mediaUploadError(error: unknown, uploadUid: string | null): Promise<unknown> {
  if ((error as { code?: string } | null)?.code !== "storage/unauthorized") return error;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const summary = await Promise.race([
      describeMediaUploadDenial(uploadUid).catch(() => "diagnostic=unavailable"),
      new Promise<string>(resolve => {
        timer = setTimeout(() => resolve("diagnostic=timed-out"), 6000);
      }),
    ]);
    return Object.assign(
      new Error(`Music/reel upload denied by Firebase Storage. Media check v1: ${summary}.`),
      { code: "storage/unauthorized" },
    );
  } finally {
    clearTimeout(timer);
  }
}

function uploadWithProgress(
  path: string,
  file: File,
  contentType: string,
  onProgress?: (n: number) => void,
): Promise<void> {
  const objectRef = storageRef(storage, path);
  const uploadUid = auth.currentUser?.uid ?? null;
  return new Promise<void>((resolve, reject) => {
    const task = uploadBytesResumable(objectRef, file, { contentType });
    task.on(
      "state_changed",
      (snapshot) => {
        const percent = snapshot.totalBytes > 0
          ? Math.min(100, Math.round(snapshot.bytesTransferred / snapshot.totalBytes * 100))
          : 0;
        onProgress?.(percent);
      },
      (error) => { void mediaUploadError(error, uploadUid).then(reject, reject); },
      resolve,
    );
  });
}

/**
 * Read the manager-only track library from the server in bounded pages.
 * A server read is deliberate: an offline cache must never be used to select
 * stale track metadata for a new event.
 */
export async function listEventMusicTracks(): Promise<EventMusicTrack[]> {
  const pageSize = 50;
  const tracks: EventMusicTrack[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  for (;;) {
    const base = query(
      collection(db, EVENT_MUSIC_TRACKS_COL),
      orderBy("createdAt", "desc"),
      limit(pageSize),
    );
    const page: QuerySnapshot<DocumentData> = cursor
      ? await getDocsFromServer(query(
        collection(db, EVENT_MUSIC_TRACKS_COL),
        orderBy("createdAt", "desc"),
        startAfter(cursor),
        limit(pageSize),
      ))
      : await getDocsFromServer(base);
    for (const snapshot of page.docs) {
      const data = snapshot.data() as Record<string, unknown>;
      const track = {
        id: snapshot.id,
        title: data.title,
        url: data.url,
        storagePath: data.storagePath,
        durationSec: data.durationSec,
      };
      if (validateEventMusic({
        trackId: track.id,
        title: track.title,
        url: track.url,
        durationSec: track.durationSec,
        startSec: 0,
        clipSeconds: 10,
      }) && typeof track.title === "string" && typeof track.url === "string"
          && typeof track.storagePath === "string"
           && typeof track.durationSec === "number"
           && Number.isFinite(track.durationSec)
          && EVENT_MUSIC_PATH_RE.test(track.storagePath)) {
        tracks.push(track as EventMusicTrack);
      }
    }
    if (page.docs.length < pageSize) break;
    cursor = page.docs[page.docs.length - 1] || null;
    if (!cursor) break;
  }
  return tracks;
}

/** Upload, verify, and persist one manager-owned MP3 library track. */
export async function uploadEventMusic(
  file: File,
  title: string,
  onProgress?: (n: number) => void,
): Promise<EventMusicTrack> {
  assertUploadFile(file, "music");
  const cleanTitle = String(title || "").trim();
  if (!cleanTitle || cleanTitle.length > 200) throw new Error("invalid_event_music_title");
  const durationSec = await decodedDuration(file, "music");
  const id = randomUuid();
  const path = `event-music/${id}.mp3`;
  const objectRef = storageRef(storage, path);
  try {
    await uploadWithProgress(path, file, "audio/mpeg", onProgress);
    const url = await getDownloadURL(objectRef);
    const track: EventMusicTrack = {
      id,
      title: cleanTitle,
      url,
      storagePath: path,
      durationSec,
    };
    if (!validateEventMusic({
      trackId: track.id,
      title: track.title,
      url: track.url,
      durationSec: track.durationSec,
      startSec: 0,
      clipSeconds: 10,
    })) throw new Error("invalid_event_music");
    await setDoc(doc(db, EVENT_MUSIC_TRACKS_COL, id), {
      title: track.title,
      url: track.url,
      storagePath: track.storagePath,
      durationSec: track.durationSec,
      createdAt: serverTimestamp(),
    });
    onProgress?.(100);
    return track;
  } catch (error) {
    // A track without its catalogue document is unreachable and must not
    // become an orphaned public Storage object.
    await deleteObject(objectRef).catch(() => undefined);
    throw error;
  }
}

function reelTitle(file: File): string {
  const stem = file.name.replace(/\.mp4$/i, "").trim();
  const clean = stem.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 200).trim();
  if (!clean) throw new Error("invalid_event_reel_title");
  return clean;
}

/** Upload and verify one public event reel. Reels have no library document. */
export async function uploadEventReel(
  file: File,
  onProgress?: (n: number) => void,
): Promise<EventReel> {
  assertUploadFile(file, "reel");
  const durationSec = await decodedDuration(file, "reel");
  const id = randomUuid();
  const path = `event-reels/${id}.mp4`;
  const objectRef = storageRef(storage, path);
  try {
    await uploadWithProgress(path, file, "video/mp4", onProgress);
    const url = await getDownloadURL(objectRef);
    const reel: EventReel = {
      id,
      url,
      title: reelTitle(file),
      durationSec,
      storagePath: path,
    };
    if (!validateEventReel(reel)) throw new Error("invalid_event_reel");
    onProgress?.(100);
    return reel;
  } catch (error) {
    await deleteObject(objectRef).catch(() => undefined);
    throw error;
  }
}
