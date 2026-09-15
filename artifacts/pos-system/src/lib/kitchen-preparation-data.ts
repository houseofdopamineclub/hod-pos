import {
  collection,
  documentId,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  startAfter,
  Timestamp,
  where,
} from "firebase/firestore";
import type { HodKDSItem } from "./firestore-hod";
import { db } from "./firebase";
import { timestampToMs } from "./kitchen-preparation-report";

const KDS_COL = "posKDSItems";
const PAGE_SIZE = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

function parseNight(night: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(night);
  if (!match) throw new Error("Kitchen report dates must use YYYY-MM-DD.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendarDay = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarDay.getUTCFullYear() !== year
    || calendarDay.getUTCMonth() !== month - 1
    || calendarDay.getUTCDate() !== day
  ) {
    throw new Error(`Invalid operational night: ${night}`);
  }
  return { year, month, day };
}

function nightStartMs(night: string): number {
  parseNight(night);
  const result = new Date(`${night}T07:00:00+05:30`).getTime();
  if (!Number.isFinite(result)) throw new Error(`Invalid operational night: ${night}`);
  return result;
}

function nextNight(night: string): string {
  const { year, month, day } = parseNight(night);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return [
    String(next.getUTCFullYear()).padStart(4, "0"),
    String(next.getUTCMonth() + 1).padStart(2, "0"),
    String(next.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function nightsBetween(from: string, to: string): string[] {
  const start = nightStartMs(from);
  const end = nightStartMs(nextNight(to));
  if (end <= start) throw new Error("Kitchen report end date must be on or after the start date.");
  const days = Math.round((end - start) / DAY_MS);
  if (days > 31) throw new Error("Kitchen report range is limited to 31 operational nights.");
  const nights: string[] = [];
  let current = from;
  for (let i = 0; i < days; i++) {
    nights.push(current);
    current = nextNight(current);
  }
  return nights;
}

function asKdsItem(docSnap: { id: string; data: () => Record<string, unknown> }): HodKDSItem {
  return { id: docSnap.id, ...(docSnap.data() as any) } as HodKDSItem;
}

function isFood(item: HodKDSItem): boolean {
  return String(item.itemType || "").toLowerCase() === "food";
}

/**
 * A row with a valid firedAt belongs to the report by its timestamp.  For a
 * missing/negative firedAt, opNight is the only trustworthy scope left and
 * keeps the row visible so the detail sheet can flag it as excluded.
 */
function belongsToRange(
  item: HodKDSItem,
  selectedNights: Set<string>,
  startMs: number,
  endMs: number,
): boolean {
  const firedAtMs = timestampToMs(item.firedAt);
  if (firedAtMs !== null && Number.isFinite(firedAtMs) && firedAtMs >= 0) {
    return firedAtMs >= startMs && firedAtMs < endMs;
  }
  return selectedNights.has(String(item.opNight || ""));
}

async function readAllByOpNight(night: string): Promise<HodKDSItem[]> {
  const rows: HodKDSItem[] = [];
  let cursor: any = null;
  for (;;) {
    const constraints: any[] = [
      where("opNight", "==", night),
      orderBy(documentId(), "asc"),
      limit(PAGE_SIZE),
    ];
    if (cursor) constraints.push(startAfter(cursor));
    const snap = await getDocsFromServer(query(collection(db, KDS_COL), ...constraints));
    snap.forEach((docSnap) => rows.push(asKdsItem(docSnap)));
    if (snap.size < PAGE_SIZE) break;
    const last = snap.docs[snap.docs.length - 1];
    if (!last) throw new Error("Kitchen report opNight pagination returned an empty page.");
    cursor = last;
  }
  return rows;
}

async function readAllByFiredAt(startMs: number, endMs: number): Promise<HodKDSItem[]> {
  const rows: HodKDSItem[] = [];
  let cursor: any = null;
  for (;;) {
    const constraints: any[] = [
      where("firedAt", ">=", Timestamp.fromMillis(startMs)),
      where("firedAt", "<", Timestamp.fromMillis(endMs)),
      orderBy("firedAt", "asc"),
      limit(PAGE_SIZE),
    ];
    if (cursor) constraints.push(startAfter(cursor));
    const snap = await getDocsFromServer(query(collection(db, KDS_COL), ...constraints));
    snap.forEach((docSnap) => rows.push(asKdsItem(docSnap)));
    if (snap.size < PAGE_SIZE) break;
    const last = snap.docs[snap.docs.length - 1];
    if (!last) throw new Error("Kitchen report firedAt pagination returned an empty page.");
    cursor = last;
  }
  return rows;
}

/**
 * Server-authoritative, uncapped preparation read.
 *
 * The firedAt range is the primary operational-night scope.  The opNight
 * equality reads are a deliberate union: they recover rows whose firedAt is
 * missing/negative (so a firedAt-only query would hide the very rows that
 * need exclusion flags).  Valid firedAt timestamps still win when deciding
 * whether a row belongs to the selected range, which contains known opNight
 * drift in older durable KDS mirrors.  IDs are deduplicated across both reads.
 */
export async function fetchKitchenPreparationKDSItems(
  fromDateInclusive: string,
  toDateInclusive: string,
): Promise<HodKDSItem[]> {
  const nights = nightsBetween(fromDateInclusive, toDateInclusive);
  const selectedNights = new Set(nights);
  const startMs = nightStartMs(fromDateInclusive);
  const endMs = nightStartMs(nextNight(toDateInclusive));
  const byId = new Map<string, HodKDSItem>();

  // Both query families are awaited as server reads.  A failure from either
  // family is surfaced to the UI so it cannot export an incomplete workbook.
  const opNightRows = (await Promise.all(nights.map(readAllByOpNight))).flat();
  const firedAtRows = await readAllByFiredAt(startMs, endMs);
  for (const item of [...opNightRows, ...firedAtRows]) {
    if (!item.id || !isFood(item)) continue;
    if (!belongsToRange(item, selectedNights, startMs, endMs)) continue;
    byId.set(item.id, item);
  }

  return Array.from(byId.values()).sort((a, b) => {
    const ta = timestampToMs(a.firedAt);
    const tb = timestampToMs(b.firedAt);
    return (ta ?? Number.MAX_SAFE_INTEGER) - (tb ?? Number.MAX_SAFE_INTEGER)
      || String(a.id).localeCompare(String(b.id));
  });
}
