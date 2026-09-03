import { collection, documentId, getDocsFromServer, query, where } from "firebase/firestore";
import { db } from "./firebase";
import { HOD_MENU_ITEMS } from "./hod-menu";
import { isHodItemTobacco } from "./firestore-hod";
import { GST_NIGHT_SCHEMA, fetchGstRangeCached, nightSettledAtMs, type GstDepartmentKey } from "./gst-engine";
import { SUMMARY_SCHEMA, getVenueSalesCached, venueNightSettledAtMs } from "./venue-sales";
import { getOperationalNightStr } from "./utils-pos";

const HISTORY_DAYS = 62;
const CHUNK_DAYS = 14;
const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
const foodNames = new Set(HOD_MENU_ITEMS.filter((item) => item.group === "food").map((item) => norm(item.name)));
const menuInfo = new Map(HOD_MENU_ITEMS.map((item) => [norm(item.name), { group: item.group, isAlcohol: item.isAlcohol }]));
const isFood = (item: { n: string; t?: string }) => item.t ? item.t === "food" : foodNames.has(norm(item.n || ""));
const classifyDepartment = (item: { n: string; t?: string; alc?: boolean }): GstDepartmentKey => {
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
  await Promise.all([
    getVenueSalesCached(start, end, today, foodNames),
    fetchGstRangeCached(start, end, isFood, { publishShared: true, classifyDepartment }),
  ]);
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
    if (!venue || !gst || Number(venue._schema) !== SUMMARY_SCHEMA || Number(gst._schema) !== GST_NIGHT_SCHEMA) return true;
    if (now >= venueNightSettledAtMs(night)
      && (venue._provisional === true || timestampMs(venue._computedAt) < venueNightSettledAtMs(night))) return true;
    if (now >= nightSettledAtMs(night)
      && (gst._provisional === true || timestampMs(gst._at) < nightSettledAtMs(night))) return true;
    return false;
  });
}

export async function prepareOwnerSalesHistory(
  onProgress?: (progress: OwnerHistoryProgress) => void,
): Promise<OwnerHistoryResult> {
  const end = getOperationalNightStr();
  const start = shiftNight(end, -(HISTORY_DAYS - 1));
  const nights = listNights(start, end);
  onProgress?.({ completed: 0, total: nights.length, message: "Checking shared owner summaries…" });
  const initialMissing = await findMissingSummaries(nights);

  for (let offset = 0; offset < initialMissing.length; offset += CHUNK_DAYS) {
    const chunk = initialMissing.slice(offset, offset + CHUNK_DAYS);
    onProgress?.({ completed: nights.length - initialMissing.length + offset, total: nights.length, message: `Repairing ${chunk[0]} to ${chunk[chunk.length - 1]}…` });
    await publishOwnerSalesRange(chunk[0], chunk[chunk.length - 1]);
    onProgress?.({ completed: Math.min(nights.length - initialMissing.length + offset + chunk.length, nights.length), total: nights.length, message: "Publishing verified summaries…" });
  }

  // Always refresh tonight immediately; this is the moving row owners care
  // about, and it then stays warm on the three-minute card timer.
  await refreshCurrentOwnerSales();
  const missing = await findMissingSummaries(nights);
  return { start, end, ready: nights.length - missing.length, total: nights.length, missing };
}

export async function refreshCurrentOwnerSales(): Promise<void> {
  const today = getOperationalNightStr();
  await publishOwnerSalesRange(today, today);
}