// 🆕 2026-06-02 (Khushi) — SHARED door table config + real-time occupancy.
// Extracted from DoorMode.tsx so BOTH the door table-picker (NewTableBookingModal)
// AND the WAITLIST "ASSIGN A TABLE" picker (WaitlistView) read from ONE source —
// no drift between the two pickers (a table edited here updates both).
//
// 🔴 Authoritative floor layout per Khushi:
//   GROUND: C1-C6 + Square (CSQ1) + 2 VVIP (CVIP1/2)
//   FIRST / DINING: all FD* (FD13 excluded — phantom)
//   SMOKING ZONE: SMK* (SMK3 excluded — phantom)
//   ROOFTOP: T1-T11 + TVIP1-7 + TEX1
// Plus flexible "PROXY N" tables per floor (floor-unique ids GR-PX1… so
// availability never collides across floors; DISPLAY label is just "PROXY N").
// Proxies live ONLY in the door/waitlist picker — NOT in tables-config — so
// Captain/Admin floor plans are untouched.
// 🆕 2026-07-06 (Khushi) — proxies extended 3 → 10 per floor, shown as a
// ROLLING WINDOW: always 3 FREE proxies visible + every booked one (PROXY 1
// booked → 1,2,3,4 …), all 10 unlock when every real table on the floor is
// red. See doorVisibleProxySet below.
import { ALL_TABLES } from "./tables-config.ts";
import type { HodTableReservation } from "./firestore-hod.ts";

const _px = (code: string) => Array.from({ length: 10 }, (_, i) => `${code}-PX${i + 1}`);

export const DOOR_TABLE_OPTIONS = [
  { floor: "ground",  label: "Ground",        tables: ["C1","C2","C3","C4","C5","C6","CSQ1","CVIP1","CVIP2", ..._px("GR")] },
  { floor: "dining",  label: "First / Dining", tables: ["FD1","FD2","FD3","FD4","FD5","FD6","FD7","FD8","FD9","FD10","FD11","FD12","FD14","FD15","FD16","FD17","FD18", ..._px("FD")] },
  { floor: "smoking", label: "Smoking Zone",   tables: ["SMK1","SMK2","SMK4","SMK5","SMK6","SMK7","SMK8", ..._px("SM")] },
  { floor: "rooftop", label: "Rooftop",        tables: ["T1","T2","T3","T4","T5","T6","T7","T8","T9","T10","T11","TVIP1","TVIP2","TVIP3","TVIP4","TVIP5","TVIP6","TVIP7","TEX1", ..._px("RF")] },
];

// 🆕 2026-07-06 (Khushi v2) — ROLLING WINDOW: the picker always shows this many
// FREE (green) proxies, plus every booked one.
export const DOOR_PROXY_ALWAYS = 3;

/**
 * Shared per-floor proxy visibility — ROLLING WINDOW of 3 free proxies
 * (Khushi 2026-07-06 v2, replaces "PROXY 1-3 always"). Feed it the floor's
 * rows ({ id, occupied, keep? }) and it returns the SET of ids to render:
 *   • every real table — always;
 *   • every OCCUPIED proxy, and keep=true (current/selected in a reassign
 *     flow) — a live booking must never vanish;
 *   • plus the LOWEST-numbered FREE proxies until 3 free ones are visible
 *     (PROXY 1 booked → show 1(red),2,3,4; 1+2 booked → 1,2,3,4,5 … hard cap
 *     at PROXY 10 — once 8/9/10 are booked nothing more appears);
 *   • when ALL real tables on the floor are red, ALL 10 proxies unlock.
 * Fail-open: a floor with no real tables shows everything.
 */
export function doorVisibleProxySet(
  rows: Array<{ id: string; occupied: boolean; keep?: boolean }>
): Set<string> {
  const real = rows.filter((r) => !doorProxyLabel(r.id));
  const allRealRed = real.length === 0 || real.every((r) => r.occupied);
  const out = new Set<string>();
  const proxies: Array<{ id: string; n: number; occupied: boolean; keep?: boolean }> = [];
  for (const r of rows) {
    const m = r.id.match(/-PX(\d+)$/);
    if (!m) { out.add(r.id); continue; }
    proxies.push({ id: r.id, n: parseInt(m[1], 10), occupied: r.occupied, keep: r.keep });
  }
  proxies.sort((a, b) => a.n - b.n);
  // Two passes so a FREE kept proxy (e.g. the selected PROXY 10 in a reassign
  // flow) counts INSIDE the 3-free window instead of ballooning it to 4:
  // pass 1 admits every occupied/keep proxy (free keeps consume window slots),
  // pass 2 fills the remaining slots with the lowest-numbered free proxies.
  let freeShown = 0;
  for (const p of proxies) {
    if (allRealRed || p.occupied || p.keep) {
      out.add(p.id);
      if (!p.occupied) freeShown++;
    }
  }
  for (const p of proxies) {
    if (out.has(p.id)) continue;
    if (freeShown >= DOOR_PROXY_ALWAYS) break;
    out.add(p.id);
    freeShown++;
  }
  return out;
}

// proxy id → friendly display label ("PROXY 1" …). A door table id is a proxy
// iff it ends in "-PX<n>".
export function doorProxyLabel(id: string): string | null {
  const m = id.match(/-PX(\d+)$/);
  return m ? `PROXY ${m[1]}` : null;
}

// Capacity lookup for the door table grid. Proxies return 0 → flexible (Captain
// assigns the real seats). Falls back to 0 for any unknown id.
export function doorTableCapacity(id: string): number {
  if (doorProxyLabel(id)) return 0;
  return ALL_TABLES.find((t) => t.id === id)?.capacity ?? 0;
}

// floor + label for a given door table id (from DOOR_TABLE_OPTIONS).
export function doorFloorForTable(id: string): { floor: string; label: string } | null {
  for (const g of DOOR_TABLE_OPTIONS) {
    if (g.tables.includes(id)) return { floor: g.floor, label: g.label };
  }
  return null;
}

// Time-aware occupancy — mirrors CaptainMode.tsx so a table booked for an
// unrelated slot (e.g. 7pm dinner) doesn't block a fresh 11pm booking on the
// same table. A table frees ONLY when RELEASED (the reservation doc is deleted),
// not when the bill is merely paid/settled — a settled guest can still be seated.
export const DOOR_SLOT_MINUTES = 120;
export const DOOR_SLOT_LEAD_IN_MIN = 30;

export function doorParseClockToMinutes(t?: string): number | null {
  if (!t) return null;
  const s = String(t).trim();
  const m = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  if (Number.isNaN(h) || Number.isNaN(mm)) return null;
  const ampm = m[3]?.toUpperCase();
  if (ampm === "PM" && h < 12) h += 12;
  if (ampm === "AM" && h === 12) h = 0;
  return h * 60 + mm;
}

export function doorNowMinutesIST(): number {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

/**
 * 🆕 2026-06-07 (Khushi) — CANONICAL "is the bill truly settled?" gate.
 * A table-cover booking PREPAID online carries `paymentStatus:"paid"` from the
 * COVER deposit while its FOOD TAB is still OPEN and the guest keeps ordering.
 * `markTablePaid` is the SOLE writer of `paymentMode` / `paidAt`, so a table is
 * genuinely SETTLED (free / lock ordering/editing/reassign/occupancy) ONLY once
 * one of those stamps is present.
 *
 * This lives in `door-tables.ts` — a LOW-LEVEL, dependency-safe lib (it only
 * TYPE-imports `firestore-hod`) — so `firestore-hod.ts` (`isTableBillSettled`)
 * and `kot-bill-tally.ts` can both reuse ONE rule with no circular import and no
 * drift between copies.
 */
export function isTableReservationSettled(
  data: { paymentStatus?: string; paymentMode?: string; paidAt?: string } | null | undefined
): boolean {
  return !!data && data.paymentStatus === "paid" && (!!data.paymentMode || !!data.paidAt);
}

export function doorTableOccupantAt(
  tableId: string, targetMin: number, reservations: HodTableReservation[]
): HodTableReservation | null {
  for (const r of reservations) {
    if (r.tableId !== tableId) continue;
    // 🔴 2026-06-08 (Khushi) — OCCUPANCY = "is the table RELEASED?", NOT "is the
    // bill settled?". `releaseTable` DELETES the tableReservations doc, so a doc
    // that is still PRESENT (today's date-scoped list) means the table has NOT
    // been released and the guest is still physically seated — settling the bill
    // (markTablePaid sets paidAt/paymentMode) does NOT free the table; only the
    // captain tapping RELEASE TABLE does. The old `if (isTableReservationSettled
    // (r)) continue;` skip wrongly freed a paid-but-not-released seated guest, so
    // Door's "new table booking" picker showed an occupied table (e.g. FD5) as
    // AVAILABLE. The time-window below already stops an unrelated earlier/later
    // slot from blocking a fresh booking.
    // 🔴 2026-06-08 (Khushi) — ACTIVE occupancy ignores the scheduled-time window.
    // A guest who has physically ARRIVED (actualArrivalTime set) or already has a
    // running tab (tabRounds) is seated NOW and holds the table until RELEASE,
    // regardless of what their booked arrivalTime says. Bug seen live: FD2 was
    // booked for 20:30 but the guest arrived early at 17:53 with a ₹477 open tab;
    // a fresh 17:55 booking fell BEFORE the 20:30 window, so the picker wrongly
    // showed the occupied FD2 as free. The window below is ONLY for not-yet-
    // arrived future/earlier reservations that don't actually conflict.
    const seatedNow = !!r.actualArrivalTime || (r.tabRounds?.length ?? 0) > 0;
    if (seatedNow) return r;
    const start = doorParseClockToMinutes(r.arrivalTime);
    if (start == null) return r;
    const winStart = start - DOOR_SLOT_LEAD_IN_MIN;
    const winEnd   = start + DOOR_SLOT_MINUTES;
    if (targetMin >= winStart && targetMin <= winEnd) return r;
  }
  return null;
}
