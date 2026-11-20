import { aggregateVenueSales, buildSalesTickets, fetchVenueRange } from "./venue-sales";
import { fetchGstRange, summarizeGstPerNight, GST_NIGHT_SCHEMA } from "./gst-engine";
import { foodNames, isFood, classifyDepartment } from "./owner-sales-backfill";
import { targetRequest } from "./target-report-client";
import { getOperationalNightStr } from "./utils-pos";
import { collection, getDocsFromServer, query, where, orderBy, limit } from "firebase/firestore";
import { db } from "./firebase";
import { countTargetArrivals } from "./target-arrivals";

const paise = (n: number) => {
  if (!Number.isFinite(n)) throw new Error("Invalid financial source");
  const result = Math.round(n * 100);
  if (!Number.isSafeInteger(result)) throw new Error("Financial value outside supported range");
  return result;
};
let active: Promise<void> | null = null;
export async function calculateTargetNight(night: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(night) || night > getOperationalNightStr()) throw new Error("Invalid operational night");
  const startedAt = Date.now();
  const raw = await fetchVenueRange(night, night, true);
  const firstCover = await getDocsFromServer(query(collection(db, "covers"), orderBy("date", "asc"), limit(1)));
  const coverHistoryStarts = firstCover.docs[0]?.data()?.date;
  const guestlist = await getDocsFromServer(query(collection(db, "guestlist"), where("date", "==", night)));
  const gst = await fetchGstRange(night, night, raw.nc);
  const venue = aggregateVenueSales(raw, foodNames).total;
  const net = gst.invoices.length ? gst.sum.subtotal - gst.sum.discount : venue.settledNet;
  const departments = summarizeGstPerNight(gst.invoices, gst.fillModeAmts, isFood, classifyDepartment)[night]?.dept;
  // Use the existing settled-ticket engine for in-house TABLES only, not
  // a residual that also includes bar-only business or unknown platforms.
  const inhouse = (r: { aggregator?: string; source?: string }) => {
    const source = String(r.aggregator || r.source || "").toLowerCase();
    return ["", "inhouse", "in-house", "corporate", "walkin", "walk-in"].includes(source);
  };
  const dining = buildSalesTickets({ reservations: raw.reservations.filter(inhouse),
    history: raw.history.filter(inhouse), covers: [], nc: [], bookings: [] })
    .reduce((sum, r) => sum + r.netSales, 0);
  const guests = countTargetArrivals([
    ...raw.reservations, ...raw.history, ...raw.covers, ...raw.bookings,
    ...guestlist.docs.map(d => ({ ...d.data(), id: d.id })),
  ] as unknown as Record<string, unknown>[]);
  const values = {
    net: paise(net), ownerTotal: paise(net + venue.entryCollected + venue.notRedeemed),
    covers: paise(venue.coverChargesAtDoor), entry: paise(venue.entryCollected),
    door: paise(venue.coverChargesAtDoor) + paise(venue.entryCollected),
    guests, dining: paise(dining), running: paise(venue.openNet),
    zomato: paise(venue.aggByPlatform.zomato.net), swiggy: paise(venue.aggByPlatform.swiggy.net),
    eazydiner: paise(venue.aggByPlatform.eazydiner.net),
    food: departments ? paise(departments.FOOD.net) : null,
    liquor: departments ? paise(departments.LIQUOR.net) : null,
    nab: departments ? paise(departments.NAB.net) : null,
    smoke: departments ? paise(departments.SMOKE.net) : null,
  };
  return { night, startedAt, sourceVersion: 1, values, diagnostics: {
    invoices: gst.invoices.length, covers: raw.covers.length, bookings: raw.bookings.length,
    gstSchemaVersion: GST_NIGHT_SCHEMA,
    auditGrandTotal: paise(gst.sum.total), auditNet: paise(gst.sum.subtotal-gst.sum.discount),
    tables: raw.reservations.length + raw.history.length,
    fundedTableWallets: [...raw.reservations, ...raw.history]
      .filter(r => Number((r as unknown as { coverActivated?: number }).coverActivated || 0) > 0).length,
    coverHistoryStarts: typeof coverHistoryStarts === "string" ? coverHistoryStarts : null,
    coverHistoryAvailable: typeof coverHistoryStarts === "string" && night >= coverHistoryStarts,
  } };
}
async function capture(night: string) {
  await targetRequest("publishNight", await calculateTargetNight(night));
}
export function refreshTargetNight(night: string): Promise<void> {
  if (active) return Promise.reject(new Error("A source refresh is already running"));
  active = capture(night).finally(() => { active = null; });
  return active;
}
export async function prepareTargetHistory(startMonth: string, onProgress: (text: string) => void): Promise<void> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth)) throw new Error("Choose a valid history month");
  const end = getOperationalNightStr();
  const dates: string[] = [];
  for (let date = new Date(startMonth + "-01T00:00:00Z"); date.toISOString().slice(0, 10) <= end; date.setUTCDate(date.getUTCDate() + 1)) {
    dates.push(date.toISOString().slice(0, 10));
    if (dates.length > 3660) throw new Error("History range exceeds ten years");
  }
  const failed: string[] = [];
  for (const [i, night] of dates.entries()) {
    onProgress(`Preparing ${night} (${i + 1}/${dates.length})`);
    try { await refreshTargetNight(night); } catch { failed.push(night); }
  }
  if (failed.length) throw new Error(`History incomplete: ${failed.join(", ")}. Target locking remains blocked.`);
}
