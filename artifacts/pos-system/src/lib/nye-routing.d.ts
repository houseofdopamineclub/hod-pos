import type { NyeRow } from "./nye-menu.js";
export function routeNyeLine<T extends Partial<NyeRow> | null>(
  item: T,
  rows: NyeRow[],
  published: unknown[],
): T & { nyeRouteSource?: string };
export function isConti(name: string): boolean;
