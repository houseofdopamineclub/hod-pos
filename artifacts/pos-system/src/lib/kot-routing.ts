export type KotFloor = "ground" | "first" | "rooftop" | null;
export type BarPrintFloor = Exclude<KotFloor, null>;

export const BAR_PRINT_FLOORS: readonly BarPrintFloor[] = ["ground", "first", "rooftop"];

/**
 * Read the persisted cashier floor without allowing an arbitrary localStorage
 * value to become a printer destination. Older tablets used the same lowercase
 * values as the current selector, but accepting case differences keeps a
 * hand-migrated "Ground"/"First" setting intact and canonicalizes it on write.
 */
export function parseBarPrintFloor(value: unknown): BarPrintFloor | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return BAR_PRINT_FLOORS.includes(normalized as BarPrintFloor)
    ? normalized as BarPrintFloor
    : null;
}

/** UI fallback for an unset/invalid floor. The caller persists the result. */
export function normalizeBarPrintFloor(value: unknown): BarPrintFloor {
  return parseBarPrintFloor(value) || "ground";
}

/**
 * Cloud print-server destinations for a floor. Bill counter 2 remains an
 * opt-in policy in firestore-hod.ts; this helper only describes the existing
 * primary floor targets.
 */
export function printerDestinationForFloor(
  floor: KotFloor,
  kind: "bar" | "bill",
): string {
  const prefix = floor === "ground" ? "gf" : floor === "rooftop" ? "rt" : "ff";
  return `${prefix}_${kind}`;
}

/**
 * Drink routing is floor-first. The per-item rooftop-bar flag is deliberately
 * ignored outside rooftop tables so existing GF/FF service never changes.
 */
export function drinkDestinationForFloor(floor: KotFloor, isRooftopBarItem: boolean): string {
  if (floor === "rooftop" && isRooftopBarItem) return "rt_bar";
  if (floor === "rooftop") return "ff_bar";
  return printerDestinationForFloor(floor, "bar");
}