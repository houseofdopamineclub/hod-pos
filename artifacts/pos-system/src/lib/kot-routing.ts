export type KotFloor = "ground" | "first" | "rooftop" | null;

/**
 * Drink routing is floor-first. The per-item rooftop-bar flag is deliberately
 * ignored outside rooftop tables so existing GF/FF service never changes.
 */
export function drinkDestinationForFloor(floor: KotFloor, isRooftopBarItem: boolean): string {
  if (floor === "ground") return "gf_bar";
  if (floor === "rooftop" && isRooftopBarItem) return "rt_bar";
  return "ff_bar";
}