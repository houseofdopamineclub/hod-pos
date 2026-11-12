// Pure, dependency-free helpers for menu photos (no Firebase / DOM imports so
// they run under `node --test`). Upload/encoding lives in ./menu-photos.ts.
import type { VenueMenuCategory, VenueMenuItem } from "./venue-menu.ts";

export type MenuPhotoFit = "cover" | "contain";

export interface MenuItemRef {
  ci: number;
  ii: number;
  cat: string;
  n: string;
  hasPhoto: boolean;
}

export type PhotoMatchStatus = "exact" | "ambiguous" | "conflict" | "unmatched";

export interface PhotoMatchRow<F> {
  file: F;
  status: PhotoMatchStatus;
  /** Preselected target key ONLY for an exact, unique, non-conflicting match. */
  target: string | null;
  /** Candidate keys when the filename matched several items. */
  candidates: string[];
}

export const itemKey = (cat: string, n: string) => `${cat}\u0000${n}`;

export function listItemRefs(cats: VenueMenuCategory[]): MenuItemRef[] {
  const out: MenuItemRef[] = [];
  cats.forEach((c, ci) => c.items.forEach((it, ii) => out.push({ ci, ii, cat: c.cat, n: it.n, hasPhoto: !!it.imageUrl })));
  return out;
}

/**
 * Exact-name matching only. A file preselects a target iff its normalized
 * name equals exactly ONE item's normalized name AND no other file claims the
 * same item. Everything else needs a manual pick. No fuzzy matching.
 */
export function matchPhotoFiles<F extends { name: string }>(
  files: F[],
  cats: VenueMenuCategory[],
  normalize: (name: string) => string,
): PhotoMatchRow<F>[] {
  const byNorm = new Map<string, string[]>();
  for (const r of listItemRefs(cats)) {
    const k = normalize(r.n);
    if (!k) continue;
    const arr = byNorm.get(k) || [];
    arr.push(itemKey(r.cat, r.n));
    byNorm.set(k, arr);
  }
  const rows: PhotoMatchRow<F>[] = files.map((file) => {
    const hits = byNorm.get(normalize(file.name)) || [];
    if (hits.length === 1) return { file, status: "exact", target: hits[0], candidates: hits };
    if (hits.length > 1) return { file, status: "ambiguous", target: null, candidates: hits };
    return { file, status: "unmatched", target: null, candidates: [] };
  });
  const claims = new Map<string, number>();
  rows.forEach((r) => { if (r.target) claims.set(r.target, (claims.get(r.target) || 0) + 1); });
  return rows.map((r) => (r.target && (claims.get(r.target) || 0) > 1)
    ? { ...r, status: "conflict", target: null }
    : r);
}

export interface ReviewValidation {
  ok: boolean;
  errors: string[];
}

/** Assigned rows must target distinct items; replacing an existing photo needs explicit opt-in. */
export function validateReview(
  rows: { target: string | null; replace: boolean; fileName: string }[],
  photoKeys: Set<string>,
): ReviewValidation {
  const errors: string[] = [];
  const seen = new Map<string, string>();
  for (const r of rows) {
    if (!r.target) continue;
    const prev = seen.get(r.target);
    if (prev) errors.push(`${prev} and ${r.fileName} point at the same item.`);
    seen.set(r.target, r.fileName);
    if (photoKeys.has(r.target) && !r.replace) errors.push(`${r.fileName}: item already has a photo — tick REPLACE or pick another item.`);
  }
  return { ok: errors.length === 0, errors };
}

/** Sets ONLY the three photo fields; keeps an existing imageId stable across replacement. */
export function withPhoto(item: VenueMenuItem, url: string, fit: MenuPhotoFit, newId: () => string): VenueMenuItem {
  return { ...item, imageUrl: url, imageFit: fit, imageId: item.imageId || newId() };
}

/** Removes photo keys entirely (Firestore rejects `undefined` values). Never deletes the stored file. */
export function withoutPhoto(item: VenueMenuItem): VenueMenuItem {
  const { imageUrl: _u, imageFit: _f, imageId: _i, ...rest } = item;
  return rest;
}

/** Finds an item by category+name in the current draft (indices can shift during long uploads). */
export function locateItem(cats: VenueMenuCategory[], key: string): { ci: number; ii: number } | null {
  let found: { ci: number; ii: number } | null = null;
  for (let ci = 0; ci < cats.length; ci++) {
    for (let ii = 0; ii < cats[ci].items.length; ii++) {
      if (itemKey(cats[ci].cat, cats[ci].items[ii].n) === key) {
        if (found) return null; // Never attach to an arbitrary duplicate name.
        found = { ci, ii };
      }
    }
  }
  return found;
}

export function newPhotoId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// ── Concurrency guards ──────────────────────────────────────────────────
/** Key-order-independent JSON (Firestore may decode maps in a different key order than we wrote). */
export function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, val) => (val && typeof val === "object" && !Array.isArray(val))
    ? Object.keys(val).sort().reduce((o, k) => { o[k] = (val as Record<string, unknown>)[k]; return o; }, {} as Record<string, unknown>)
    : val);
}
export const sameJson = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

/**
 * A remote snapshot may replace the local draft ONLY when the draft is clean
 * (identical to the server version it was loaded from). Otherwise the draft is
 * kept and the snapshot is surfaced as a conflict. A snapshot equal to the
 * baseline (e.g. our own echo) is never a conflict.
 */
export function decideRemoteSnapshot(
  draft: VenueMenuCategory[],
  baseline: VenueMenuCategory[],
  incoming: VenueMenuCategory[],
): "adopt" | "ignore" | "conflict" {
  if (sameJson(incoming, baseline)) return "ignore";
  if (sameJson(draft, baseline)) return "adopt";
  return "conflict";
}

export interface PhotoTargetSnapshot {
  key: string;
  n: string;
  p: number;
  imageUrl: string;
  imageId: string;
}

export function snapshotPhotoTarget(cat: string, item: VenueMenuItem): PhotoTargetSnapshot {
  return { key: itemKey(cat, item.n), n: item.n, p: item.p, imageUrl: item.imageUrl || "", imageId: item.imageId || "" };
}

/** Re-locates the target by category+name and rejects if it changed while the dialog/upload was pending. */
export function resolvePhotoTarget(cats: VenueMenuCategory[], snap: PhotoTargetSnapshot): { ci: number; ii: number } | null {
  const loc = locateItem(cats, snap.key);
  if (!loc) return null;
  const it = cats[loc.ci].items[loc.ii];
  if (it.n !== snap.n || it.p !== snap.p || (it.imageUrl || "") !== snap.imageUrl || (it.imageId || "") !== snap.imageId) return null;
  return loc;
}
