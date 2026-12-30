import { hasReportProof, hasVenueProof } from "./report-integrity";
import { collection, documentId, getDocsFromServer, query, where } from "firebase/firestore";
import { db } from "./firebase";
import { HOD_MENU_ITEMS } from "./hod-menu";
import { isHodItemTobacco } from "./firestore-hod";
import { GST_NIGHT_SCHEMA, fetchGstRangeCached, nightSettledAtMs, type GstDepartmentKey } from "./gst-engine";
import { SUMMARY_SCHEMA, getVenueSalesCached, venueNightSettledAtMs } from "./venue-sales";
import { getOperationalNightStr } from "./utils-pos";

const HISTORY_DAYS = 62;
const MAX_NIGHT_ATTEMPTS = 3;
const BETWEEN_NIGHTS_MS = 250;
const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
export const foodNames = new Set(HOD_MENU_ITEMS.filter((item) => item.group === "food").map((item) => norm(item.name)));
const menuInfo = new Map(HOD_MENU_ITEMS.map((item) => [norm(item.name), { group: item.group, isAlcohol: item.isAlcohol }]));
export const isFood = (item: { n: string; t?: string }) => item.t ? item.t === "food" : foodNames.has(norm(item.n || ""));
export const classifyDepartment = (item: { n: string; t?: string; alc?: boolean }): GstDepartmentKey => {
  const name = item.n || "";
  const menu = menuInfo.get(norm(name));
  if (item.t === "food" || (item.t == null && (menu?.group === "food" || foodNames.has(norm(name))))) return "FOOD";
  if (isHodItemTobacco({ n: name })) return "SMOKE";
  if (item.alc === false || (item.alc == null && menu && !menu.isAlcohol)) return "NAB";
  return "LIQUOR";
};

function shiftNight(night: string, delta: number): string {
  const date = new Date(`${night}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

function listNights(start: string, end: string): string[] {
  const nights: string[] = [];
  for (let night = start; night <= end && nights.length < HISTORY_DAYS; night = shiftNight(night, 1)) nights.push(night);
  return nights;
}

function timestampMs(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value === "string") return Date.parse(value);
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") return value.toMillis();
  return NaN;
}

async function readRange(collectionName: string, start: string, end: string) {
  const snap = await getDocsFromServer(query(
    collection(db, collectionName),
    where(documentId(), ">=", start),
    where(documentId(), "<=", end),
  ));
  return new Map(snap.docs.map((entry) => [entry.id, entry.data() as Record<string, unknown>]));
}

export type OwnerHistoryProgress = { completed: number; total: number; message: string };
export type OwnerHistoryResult = { start: string; end: string; ready: number; total: number; missing: string[] };

export async function publishOwnerSalesRange(start: string, end: string): Promise<void> {
  const today = getOperationalNightStr();
  // Run both producers even when one fails. A rejected Venue request must not
  // prevent GST from being checkpointed (or vice versa); the shared docs are
  // the resumable checkpoint for the next pass.
  const results = await Promise.allSettled([
    getVenueSalesCached(start, end, today, foodNames),
    fetchGstRangeCached(start, end, isFood, { publishShared: true, classifyDepartment }),
  ]);
  const failed = results.flatMap((result, index) =>
    result.status === "rejected" ? [index === 0 ? "Venue" : "GST"] : []);
  if (failed.length) throw new Error(`${failed.join(" + ")} summary failed`);
}

async function findMissingSummaries(nights: string[]): Promise<string[]> {
  if (!nights.length) return [];
  const start = nights[0];
  const end = nights[nights.length - 1];
  const [venues, gsts] = await Promise.all([
    readRange("daily_summaries", start, end),
    readRange("gst_night_summaries", start, end),
  ]);
  const now = Date.now();
  return nights.filter((night) => {
    const venue = venues.get(night);
    const gst = gsts.get(night);
    if (!venue || !gst || !hasVenueProof(night,venue) || !hasReportProof(night,gst) || Number(venue._schema) !== SUMMARY_SCHEMA || Number(gst._schema) !== GST_NIGHT_SCHEMA) return true;
    if (now >= venueNightSettledAtMs(night)
      && (venue._provisional === true || timestampMs(venue._computedAt) < venueNightSettledAtMs(night))) return true;
    if (now >= nightSettledAtMs(night)
      && (gst._provisional === true || timestampMs(gst._at) < nightSettledAtMs(night))) return true;
    return false;
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

let activePreparation: Promise<OwnerHistoryResult> | null = null;

async function runOwnerSalesHistoryPreparation(
  onProgress?: (progress: OwnerHistoryProgress) => void,
): Promise<OwnerHistoryResult> {
  const end = getOperationalNightStr();
  const start = shiftNight(end, -(HISTORY_DAYS - 1));
  const nights = listNights(start, end);
  onProgress?.({ completed: 0, total: nights.length, message: "Checking shared owner summaries…" });
  const initialMissing = await findMissingSummaries(nights);
  let ready = nights.length - initialMissing.length;

  // Recent-first makes Today / Yesterday / Last 7 Days usable immediately.
  // Each night is an independent checkpoint: one heavy/corrupt/transient night
  // can never abort every later date as the old 14-night range job did.
  for (const night of [...initialMissing].reverse()) {
    let published = false;
    for (let attempt = 1; attempt <= MAX_NIGHT_ATTEMPTS && !published; attempt++) {
      onProgress?.({
        completed: ready,
        total: nights.length,
        message: `Repairing ${night}${attempt > 1 ? ` · retry ${attempt}/${MAX_NIGHT_ATTEMPTS}` : ""}…`,
      });
      try {
        await publishOwnerSalesRange(night, night);
        published = (await findMissingSummaries([night])).length === 0;
      } catch {
        published = false;
      }
      if (!published && attempt < MAX_NIGHT_ATTEMPTS) await sleep(600 * 2 ** (attempt - 1));
    }
    if (published) ready += 1;
    onProgress?.({
      completed: ready,
      total: nights.length,
      message: published ? `Verified ${night}. Continuing…` : `${night} deferred; continuing with other nights…`,
    });
    await sleep(BETWEEN_NIGHTS_MS);
  }

  // A failed current refresh must not discard the already-published history.
  try { await refreshCurrentOwnerSales(); } catch { /* next automatic pass retries */ }
  const missing = await findMissingSummaries(nights);
  return { start, end, ready: nights.length - missing.length, total: nights.length, missing };
}

export function prepareOwnerSalesHistory(
  onProgress?: (progress: OwnerHistoryProgress) => void,
): Promise<OwnerHistoryResult> {
  // Strict single-flight prevents mount, online, visibility, and timer retries
  // from multiplying the expensive raw Firestore scans.
  if (activePreparation) return activePreparation;
  activePreparation = runOwnerSalesHistoryPreparation(onProgress)
    .finally(() => { activePreparation = null; });
  return activePreparation;
}

export async function refreshCurrentOwnerSales(): Promise<void> {
  const today = getOperationalNightStr();
  await publishOwnerSalesRange(today, today);
}