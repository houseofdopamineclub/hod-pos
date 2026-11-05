// Pure gallery helpers (no imports) so they can be tested with node --experimental-strip-types.
export type GalleryCategory = "people" | "food" | "ambience" | "videos" | "events";
export type GalleryFilter = "found" | "pending" | "submitted" | "live" | "failed";
export type GalleryItem = { id: string; kind: "photo" | "video" | "event"; state: string; preview: string | null; openUrl: string | null; error?: string };
export type GalleryPage = { items: GalleryItem[]; nextCursor: string | null; partial: boolean };

export const PAGE_SIZE = 12;

export function filtersFor(cat: GalleryCategory): GalleryFilter[] {
  return cat === "events" ? ["found", "pending", "submitted", "live", "failed"] : ["found", "pending", "submitted", "failed"];
}

export const FILTER_LABEL: Record<GalleryFilter, string> = {
  found: "Found in source", pending: "Pending", submitted: "Submitted to Google", live: "Live", failed: "Failed",
};

// Only base64 raster data URLs are shown. Anything else (http links, svg, raw tokens) is treated as no preview.
export function safePreview(p: unknown): string | null {
  if (typeof p !== "string") return null;
  return /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=\s]+$/.test(p) ? p : null;
}

const OK_HOSTS = ["drive.google.com", "docs.google.com", "photos.google.com", "business.google.com", "www.google.com", "google.com", "www.youtube.com", "youtube.com", "youtu.be"];
export function safeOpenUrl(u: unknown): string | null {
  if (typeof u !== "string" || !u) return null;
  try { const x = new URL(u); return x.protocol === "https:" && OK_HOSTS.includes(x.hostname.toLowerCase()) ? x.href : null; } catch { return null; }
}

// Short, human failure reason only: first sentence, no URLs, ids, paths or stack traces, max 90 chars.
export function shortReason(e: unknown): string {
  if (typeof e !== "string" || !e.trim()) return "Upload failed";
  let s = e.split(/\r?\n/)[0].replace(/https?:\/\/\S+/g, "").replace(/\{.*\}/g, "").replace(/\S*[\/\\]\S*/g, "").replace(/\b[A-Za-z0-9_-]{24,}\b/g, "").replace(/\s+/g, " ").trim();
  s = s.split(/(?<=[.!?])\s/)[0];
  if (!s || /error:|exception|at\s+\w+\s*\(|status code|\d{3}\b/i.test(s) && s.length > 60) return "Upload failed";
  return s.length > 90 ? s.slice(0, 87).trimEnd() + "..." : s;
}

// Retry only definitively failed records whose id is a backend job hash (hex, 16-64 chars). Drive file ids never qualify.
export function canRetryItem(it: GalleryItem, filter: GalleryFilter): boolean {
  return filter === "failed" && it.state === "failed" && /^[a-f0-9]{16,64}$/.test(it.id);
}

export function normalizePage(raw: unknown): GalleryPage {
  const r = (raw || {}) as Partial<GalleryPage>;
  const items = Array.isArray(r.items) ? r.items.filter(i => i && typeof i.id === "string").map(i => ({
    id: i.id, kind: (["photo", "video", "event"].includes(i.kind) ? i.kind : "photo") as GalleryItem["kind"],
    state: String(i.state || ""), preview: safePreview(i.preview), openUrl: safeOpenUrl(i.openUrl),
    error: i.error ? shortReason(i.error) : undefined,
  })) : [];
  return { items, nextCursor: typeof r.nextCursor === "string" && r.nextCursor ? r.nextCursor : null, partial: !!r.partial };
}

// Appends a page, de-duplicating by id.
export function mergeItems(prev: GalleryItem[], next: GalleryItem[]): GalleryItem[] {
  const seen = new Set(prev.map(i => i.id));
  return prev.concat(next.filter(i => !seen.has(i.id) && (seen.add(i.id), true)));
}

export function countText(n: number | null | undefined, atLeast = false): string {
  return n == null ? "Not known" : `${n}${atLeast ? "+" : ""}`;
}
