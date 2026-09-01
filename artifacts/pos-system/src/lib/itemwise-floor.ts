import { doorFloorForTable } from "./door-tables.ts";

type FloorSource = {
  floorLabel?: string | null;
  tableId?: string | null;
  tabletFloor?: string | null;
};

type HistoricalBill = FloorSource & {
  at: string;
  reservationId?: string;
};

type HistoricalKot = FloorSource & {
  at: string;
  reservationId?: string;
};

const NON_PHYSICAL_FLOORS = new Set([
  "wallet",
  "bar",
  "unknown",
  "unknown floor",
  "unknown floor ?",
]);

const tabletFloorLabel = (floor?: string | null): string => {
  if (floor === "ground") return "Ground";
  if (floor === "first") return "First / Dining";
  if (floor === "rooftop") return "Rooftop";
  return "";
};

/** Return only a physical venue floor. Wallet/BAR are payment/service labels,
 * never floors. Unknown table IDs deliberately do not default to First. */
export function physicalFloorLabel(source: FloorSource): string {
  const stored = String(source.floorLabel || "").trim();
  if (stored && !NON_PHYSICAL_FLOORS.has(stored.toLowerCase())) return stored;
  const tableFloor = doorFloorForTable(String(source.tableId || "").trim())?.label;
  return tableFloor || tabletFloorLabel(source.tabletFloor);
}

/** Recover legacy wallet invoice floors from KOTs already fetched by
 * fetchGstRange. Prefer the same reservation, then the same table, and choose
 * the nearest KOT at or before the bill. No extra Firestore reads are needed. */
export function resolveItemwiseBillFloor(
  bill: HistoricalBill,
  kots: HistoricalKot[],
): string {
  const direct = physicalFloorLabel(bill);
  if (direct) return direct;

  const billMs = Date.parse(bill.at);
  const candidates = kots
    .filter((kot) => {
      if (bill.reservationId && kot.reservationId === bill.reservationId) return true;
      return Boolean(bill.tableId && kot.tableId === bill.tableId);
    })
    .map((kot) => {
      const floor = physicalFloorLabel(kot);
      const kotMs = Date.parse(kot.at);
      const sameReservation = Boolean(bill.reservationId && kot.reservationId === bill.reservationId);
      const beforeBill = Number.isFinite(billMs) && Number.isFinite(kotMs) && kotMs <= billMs;
      const distance = Number.isFinite(billMs) && Number.isFinite(kotMs)
        ? Math.abs(billMs - kotMs)
        : Number.MAX_SAFE_INTEGER;
      return { floor, sameReservation, beforeBill, distance };
    })
    .filter((candidate) => candidate.floor)
    .sort((a, b) =>
      Number(b.sameReservation) - Number(a.sameReservation)
      || Number(b.beforeBill) - Number(a.beforeBill)
      || a.distance - b.distance);

  return candidates[0]?.floor || "Unknown";
}