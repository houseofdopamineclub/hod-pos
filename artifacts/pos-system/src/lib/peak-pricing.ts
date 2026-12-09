// 🆕 2026-12-09 (owner) — PEAK PRICE. Pure helpers, NO firebase imports, so
// the same rules can be unit-tested with `node --experimental-strip-types`.
// The Cloud Function (functions/peakPricing.js) and the customer wallet carry
// byte-for-byte JS mirrors of isPeakActive / peakPrice — change all three
// together.
//
// Config lives at Firestore venueMenu/peakPricing (public read, menu-manager
// write — same rule as the menu tabs). Window is in IST and belongs to the
// OPERATIONAL NIGHT (7 AM shift): "SAT 11 PM → 2 AM" means Saturday night
// running into Sunday morning. Days/dates are matched on that night.

export interface PeakPricingConfig {
  enabled: boolean;
  /** Operational-night weekdays, 0 = Sunday … 6 = Saturday. */
  days: number[];
  /** Extra operational nights, "YYYY-MM-DD". */
  dates: string[];
  /** Hike percent, 1–50. */
  pct: number;
  /** IST "HH:MM", start (inclusive). */
  from: string;
  /** IST "HH:MM", end (exclusive). */
  till: string;
  updatedAt?: string;
  updatedBy?: string;
}

export const PEAK_MAX_PCT = 50;
const IST_MS = 330 * 60000;
const SHIFT_MIN = 420; // 7 AM operational-night boundary

function hhmmToMin(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}
/** Minutes since 7 AM (0 … 1439) — so a window crossing midnight is one range. */
function nightMin(min: number): number { return (min - SHIFT_MIN + 1440) % 1440; }

/** Window [from, till) in night-minutes, or null when invalid. */
export function peakWindow(cfg: Pick<PeakPricingConfig, "from" | "till">): { from: number; till: number } | null {
  const f = hhmmToMin(cfg.from), t = hhmmToMin(cfg.till);
  if (f === null || t === null) return null;
  const fn = nightMin(f);
  let tn = nightMin(t);
  if (tn === 0) tn = 1440; // "till 07:00" = end of the night
  if (tn <= fn) return null;
  return { from: fn, till: tn };
}

export function validPeakPct(pct: unknown): boolean {
  const n = Number(pct);
  return Number.isFinite(n) && n >= 1 && n <= PEAK_MAX_PCT;
}

/** Operational night of an instant: { date: "YYYY-MM-DD", weekday 0–6 }. */
export function opNightOf(nowMs: number): { date: string; weekday: number } {
  const d = new Date(nowMs + IST_MS - SHIFT_MIN * 60000);
  const date = d.toISOString().slice(0, 10);
  return { date, weekday: d.getUTCDay() };
}

/** Is tonight (the operational night of nowMs) a peak night at all? */
export function isPeakNight(cfg: PeakPricingConfig | null | undefined, nowMs: number): boolean {
  if (!cfg || cfg.enabled !== true || !validPeakPct(cfg.pct) || !peakWindow(cfg)) return false;
  const n = opNightOf(nowMs);
  const days = Array.isArray(cfg.days) ? cfg.days : [];
  const dates = Array.isArray(cfg.dates) ? cfg.dates : [];
  return days.includes(n.weekday) || dates.includes(n.date);
}

/** Is the peak price running at this exact instant? */
export function isPeakActive(cfg: PeakPricingConfig | null | undefined, nowMs: number): boolean {
  if (!isPeakNight(cfg, nowMs)) return false;
  const w = peakWindow(cfg as PeakPricingConfig)!;
  const ist = new Date(nowMs + IST_MS);
  const nm = nightMin(ist.getUTCHours() * 60 + ist.getUTCMinutes());
  return nm >= w.from && nm < w.till;
}

/** Tonight is a peak night and the window has not started yet. */
export function isPeakUpcoming(cfg: PeakPricingConfig | null | undefined, nowMs: number): boolean {
  if (!isPeakNight(cfg, nowMs)) return false;
  const w = peakWindow(cfg as PeakPricingConfig)!;
  const ist = new Date(nowMs + IST_MS);
  return nightMin(ist.getUTCHours() * 60 + ist.getUTCMinutes()) < w.from;
}

/** Hiked menu price: base + pct, rounded to the nearest ₹5 (menu-style
 *  price; GST/SC are computed on top of it exactly as for any menu price).
 *  Never below base. */
export function peakPrice(base: number, pct: number): number {
  const b = Number(base);
  if (!Number.isFinite(b) || b <= 0 || !validPeakPct(pct)) return b;
  const hiked = Math.round((b * (1 + Number(pct) / 100)) / 5) * 5;
  return Math.max(b, hiked);
}

/** Display label, e.g. "11 PM". */
export function fmtPeakTime(hhmm: string): string {
  const m = hhmmToMin(hhmm);
  if (m === null) return hhmm;
  const h = Math.floor(m / 60), mi = m % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${mi ? ":" + String(mi).padStart(2, "0") : ""} ${h < 12 ? "AM" : "PM"}`;
}

/** Aggregator bookings (Swiggy/Zomato/etc.) never get peak prices. */
export function isAggregatorSourceForPeak(src: unknown): boolean {
  const s = String(src || "").toLowerCase().trim();
  if (!s || s === "inhouse" || s === "in-house" || s === "walkin" || s === "walk-in") return false;
  return /zomato|swiggy|dineout|scenes|eazydiner|magicpin|district|others|aggregator/.test(s);
}

export function sanitizePeakConfig(raw: unknown): PeakPricingConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  return {
    enabled: r.enabled === true,
    days: (Array.isArray(r.days) ? r.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
    dates: (Array.isArray(r.dates) ? r.dates : []).map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
    pct: Number(r.pct) || 0,
    from: String(r.from || ""),
    till: String(r.till || ""),
    updatedAt: r.updatedAt ? String(r.updatedAt) : undefined,
    updatedBy: r.updatedBy ? String(r.updatedBy) : undefined,
  };
}
