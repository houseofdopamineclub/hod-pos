/**
 * Pure preparation-report rules.  This file intentionally has no Firebase or
 * React dependency so the boundary cases can be tested with plain objects.
 */

export const DELAY_THRESHOLD_MS = 15 * 60 * 1000;
export const TWENTY_MINUTE_THRESHOLD_MS = 20 * 60 * 1000;
export const EXCEL_DAY_MS = 24 * 60 * 60 * 1000;

export type KitchenReportMetricState =
  | "completed"
  | "pending"
  | "voided"
  | "bulk-clear"
  | "invalid"
  | "unsupported";

export type KitchenReportDelayKey =
  | "delay-15-20"
  | "delay-over-20"
  | "not-delayed"
  | "pending-overdue"
  | "pending-current"
  | "excluded";

/** Deliberately loose at the pure boundary: Firestore Timestamp, Date, ISO
 * string, and serialised Timestamp values are all seen in real data. */
export interface KitchenPreparationSourceItem {
  id?: string;
  itemName?: unknown;
  itemType?: unknown;
  qty?: unknown;
  floorLabel?: unknown;
  station?: unknown;
  staff?: unknown;
  tableLabel?: unknown;
  kotId?: unknown;
  status?: unknown;
  firedAt?: unknown;
  readyAt?: unknown;
  readyBy?: unknown;
}

export interface KitchenPreparationReportRow {
  id: string;
  serviceDate: string;
  floor: string;
  station: string;
  captain: string;
  table: string;
  kotId: string;
  item: string;
  quantity: number;
  quantityValid: boolean;
  serviceDateExcel: number | null;
  kotTimestampExcel: number | null;
  bumpTimestampExcel: number | null;
  kotTimestampIST: string;
  bumpTimestampIST: string;
  durationMs: number | null;
  /** Excel stores a time duration as a fraction of one day. */
  durationExcelTime: number | null;
  chef: string;
  status: string;
  statusLabel: string;
  delayBand: string;
  delayKey: KitchenReportDelayKey;
  metricState: KitchenReportMetricState;
  pendingAgeMs: number | null;
  pendingCurrentAge: string;
}

export interface KitchenPreparationReportSummary {
  totalFoodRows: number;
  completedQty: number;
  completedRows: number;
  delayedDishQty: number;
  delayedRows: number;
  delayed15To20Qty: number;
  delayed15To20Rows: number;
  delayedOver20Qty: number;
  delayedOver20Rows: number;
  pendingOverdueQty: number;
  pendingOverdueRows: number;
  pendingQty: number;
  pendingRows: number;
  invalidRows: number;
  voidedRows: number;
  voidedQty: number;
  bulkClearRows: number;
  bulkClearQty: number;
  excludedRows: number;
  excludedQty: number;
}

export interface KitchenPreparationReport {
  rows: KitchenPreparationReportRow[];
  summary: KitchenPreparationReportSummary;
}

function asString(value: unknown, fallback: string): string {
  const text = String(value ?? "").trim();
  return text || fallback;
}

/**
 * Convert the timestamp shapes used by Firestore and by fixture data to
 * milliseconds.  A negative value is retained long enough for callers to
 * classify it as invalid rather than accidentally treating it as missing.
 */
export function timestampToMs(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "object") {
    const candidate = value as {
      toMillis?: () => number;
      toDate?: () => Date;
      seconds?: number;
      nanoseconds?: number;
    };
    if (typeof candidate.toMillis === "function") {
      try {
        const ms = candidate.toMillis();
        return Number.isFinite(ms) ? ms : null;
      } catch {
        return null;
      }
    }
    if (typeof candidate.toDate === "function") {
      try {
        const ms = candidate.toDate().getTime();
        return Number.isFinite(ms) ? ms : null;
      } catch {
        return null;
      }
    }
    if (typeof candidate.seconds === "number") {
      const ms = candidate.seconds * 1000 + (candidate.nanoseconds || 0) / 1e6;
      return Number.isFinite(ms) ? ms : null;
    }
  }
  return null;
}

function validTimestampMs(value: unknown): number | null {
  const ms = timestampToMs(value);
  return ms !== null && Number.isFinite(ms) && ms >= 0 ? ms : null;
}

interface IstParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

function istParts(ms: number): IstParts {
  const date = new Date(ms);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (name: string): number => Number(parts.find((p) => p.type === name)?.value || "0");
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour"),
    minute: part("minute"),
    second: part("second"),
    millisecond: Math.floor(ms % 1000),
  };
}

function formatIst(ms: number | null): string {
  if (ms === null) return "—";
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return "—";
  const p = istParts(ms);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}:${String(p.second).padStart(2, "0")}.${String(p.millisecond).padStart(3, "0")} IST`;
}

function excelSerialFromIstParts(parts: IstParts): number {
  // Excel date/time cells have no timezone.  Encode the IST wall-clock
  // components as the serial a user sees in an Indian-local workbook.
  return (Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    parts.millisecond,
  ) - Date.UTC(1899, 11, 30)) / EXCEL_DAY_MS;
}

function excelTimestampForIst(ms: number | null): number | null {
  return ms === null ? null : excelSerialFromIstParts(istParts(ms));
}

function serviceDateForMs(ms: number | null): string {
  if (ms === null) return "—";
  // The operational night is 07:00–07:00 IST, not the calendar date.
  const shifted = new Date(ms - 7 * 60 * 60 * 1000);
  const parts = istParts(shifted.getTime());
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function serviceDateExcelForMs(ms: number | null): number | null {
  if (ms === null) return null;
  const shifted = new Date(ms - 7 * 60 * 60 * 1000);
  const parts = istParts(shifted.getTime());
  return excelSerialFromIstParts({ ...parts, hour: 0, minute: 0, second: 0, millisecond: 0 });
}

function formatElapsed(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  const whole = Math.floor(ms);
  const hours = Math.floor(whole / 3_600_000);
  const minutes = Math.floor((whole % 3_600_000) / 60_000);
  const seconds = Math.floor((whole % 60_000) / 1000);
  const millis = whole % 1000;
  const prefix = hours ? `${hours}h ` : "";
  return `${prefix}${minutes}m ${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}s`;
}

function itemQuantity(value: unknown): { quantity: number; valid: boolean } {
  // KDS quantity is a dish count, not a free-form measure.  Treat a missing
  // value, zero, negative/fractional value, and non-number as invalid rather
  // than silently counting it as one dish.
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return { quantity: 0, valid: false };
  }
  return { quantity: value, valid: true };
}

function isBulkClear(readyBy: string): boolean {
  return readyBy.toUpperCase().includes("CLEAR ALL");
}

export function summarizeKitchenPreparationRows(
  rows: KitchenPreparationReportRow[],
): KitchenPreparationReportSummary {
  const summary: KitchenPreparationReportSummary = {
    totalFoodRows: rows.length,
    completedQty: 0,
    completedRows: 0,
    delayedDishQty: 0,
    delayedRows: 0,
    delayed15To20Qty: 0,
    delayed15To20Rows: 0,
    delayedOver20Qty: 0,
    delayedOver20Rows: 0,
    pendingOverdueQty: 0,
    pendingOverdueRows: 0,
    pendingQty: 0,
    pendingRows: 0,
    invalidRows: 0,
    voidedRows: 0,
    voidedQty: 0,
    bulkClearRows: 0,
    bulkClearQty: 0,
    excludedRows: 0,
    excludedQty: 0,
  };

  for (const row of rows) {
    if (row.metricState === "completed" && row.durationMs !== null) {
      summary.completedRows++;
      summary.completedQty += row.quantity;
      if (row.durationMs >= DELAY_THRESHOLD_MS) {
        summary.delayedRows++;
        summary.delayedDishQty += row.quantity;
        if (row.durationMs <= TWENTY_MINUTE_THRESHOLD_MS) {
          summary.delayed15To20Rows++;
          summary.delayed15To20Qty += row.quantity;
        } else {
          summary.delayedOver20Rows++;
          summary.delayedOver20Qty += row.quantity;
        }
      }
    } else if (row.metricState === "pending") {
      summary.pendingRows++;
      summary.pendingQty += row.quantity;
      if (row.delayKey === "pending-overdue") {
        summary.pendingOverdueRows++;
        summary.pendingOverdueQty += row.quantity;
      }
    } else if (row.metricState === "voided") {
      summary.voidedRows++;
      summary.voidedQty += row.quantity;
    } else if (row.metricState === "bulk-clear") {
      summary.bulkClearRows++;
      summary.bulkClearQty += row.quantity;
    } else {
      summary.invalidRows++;
    }
  }
  summary.excludedRows = summary.invalidRows + summary.voidedRows + summary.bulkClearRows;
  summary.excludedQty = rows.reduce(
    (total, row) =>
      row.metricState === "completed" || row.metricState === "pending"
        ? total
        : total + row.quantity,
    0,
  );
  return summary;
}

export function computeKitchenPreparationReport(
  items: KitchenPreparationSourceItem[],
  nowMs: number = Date.now(),
): KitchenPreparationReport {
  const rows: KitchenPreparationReportRow[] = [];
  for (const item of items) {
    // This is a second guard in addition to the Firestore query.  A caller
    // cannot accidentally put drink rows into food preparation metrics.
    if (String(item.itemType || "").toLowerCase() !== "food") continue;

    const firedRawMs = timestampToMs(item.firedAt);
    const readyRawMs = timestampToMs(item.readyAt);
    const firedMs = validTimestampMs(item.firedAt);
    const readyMs = validTimestampMs(item.readyAt);
    const quantityInfo = itemQuantity(item.qty);
    const quantity = quantityInfo.quantity;
    const rawStatus = asString(item.status, "unknown").toLowerCase();
    const statusLabel =
      rawStatus === "ready" ? "Ready"
      : rawStatus === "picked_up" ? "Picked up"
      : rawStatus === "pending" ? "Pending"
      : rawStatus === "voided" ? "Voided"
      : asString(item.status, "Unknown");
    const readyBy = asString(item.readyBy, "");
    const durationMs =
      firedMs !== null && readyMs !== null && readyMs >= firedMs
        ? readyMs - firedMs
        : null;
    const completed = rawStatus === "ready" || rawStatus === "picked_up";
    const validCompleted = completed && durationMs !== null && quantityInfo.valid;
    const pendingAgeMs =
      rawStatus === "pending" && firedMs !== null
        ? nowMs - firedMs
        : null;
    const validPending = rawStatus === "pending" && pendingAgeMs !== null && pendingAgeMs >= 0 && quantityInfo.valid;
    const invalidQuantity = !quantityInfo.valid;

    let metricState: KitchenReportMetricState;
    let delayKey: KitchenReportDelayKey;
    let delayBand: string;
    if (rawStatus === "voided") {
      metricState = "voided";
      delayKey = "excluded";
      delayBand = "Voided · excluded";
    } else if (isBulkClear(readyBy)) {
      metricState = "bulk-clear";
      delayKey = "excluded";
      delayBand = "Bulk clear · excluded";
    } else if (validCompleted) {
      metricState = "completed";
      if (durationMs! < DELAY_THRESHOLD_MS) {
        delayKey = "not-delayed";
        delayBand = "<15 min";
      } else if (durationMs! <= TWENTY_MINUTE_THRESHOLD_MS) {
        delayKey = "delay-15-20";
        delayBand = "15–20 min";
      } else {
        delayKey = "delay-over-20";
        delayBand = ">20 min";
      }
    } else if (validPending) {
      metricState = "pending";
      if (pendingAgeMs! >= DELAY_THRESHOLD_MS) {
        delayKey = "pending-overdue";
        delayBand = "Pending overdue (≥15 min)";
      } else {
        delayKey = "pending-current";
        delayBand = "Pending (<15 min)";
      }
    } else if (completed || rawStatus === "pending") {
      // Missing timestamps and negative durations are visible in the detail
      // sheet but never enter completed or pending metrics.
      metricState = "invalid";
      delayKey = "excluded";
      delayBand = invalidQuantity ? "Invalid quantity · excluded" : "Invalid timestamps · excluded";
    } else {
      metricState = "unsupported";
      delayKey = "excluded";
      delayBand = "Unsupported status · excluded";
    }

    rows.push({
      id: asString(item.id, "—"),
      serviceDate: serviceDateForMs(firedMs),
      floor: asString(item.floorLabel, "—"),
      station: asString(item.station, "main"),
      captain: asString(item.staff, "—"),
      table: asString(item.tableLabel, "—"),
      kotId: asString(item.kotId, "—"),
      item: asString(item.itemName, "—"),
      quantity,
      quantityValid: quantityInfo.valid,
      serviceDateExcel: serviceDateExcelForMs(firedMs),
      kotTimestampExcel: excelTimestampForIst(firedMs),
      bumpTimestampExcel: excelTimestampForIst(readyMs),
      kotTimestampIST: formatIst(firedMs),
      bumpTimestampIST: formatIst(readyMs),
      durationMs,
      durationExcelTime: durationMs === null ? null : durationMs / EXCEL_DAY_MS,
      chef: readyBy || "—",
      status: rawStatus,
      statusLabel,
      delayBand,
      delayKey,
      metricState,
      pendingAgeMs: validPending ? pendingAgeMs : null,
      pendingCurrentAge: validPending ? formatElapsed(pendingAgeMs) : "—",
    });
  }

  return { rows, summary: summarizeKitchenPreparationRows(rows) };
}
