type Arrival = Record<string, unknown>;
/** Count only explicit arrivals, merging records by stable IDs, never names/phones. */
export function countTargetArrivals(rows: Arrival[]): number | null {
  const groups: { ids: Set<string>; count: number | null; arrived: boolean }[] = [];
  for (const row of rows) {
    // An actual arrival is still a guest even if their payment is later voided
    // or refunded. Never use financial cancellation as an arrival filter.
    const ids = new Set(["id", "ref", "bookingId", "bookingRef", "coverRef", "reservationId"]
      .map(k => row[k]).filter((v): v is string => typeof v === "string" && v.trim().length > 0));
    const arrived = row.checkedIn === true || !!row.checkedInAt || !!row.actualArrivalTime;
    if (!ids.size) { if (arrived) return null; continue; }
    const n = row.checkedInCount ?? row.actualGuestCount ?? row.partySize ?? row.guests;
    const count = typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
    const matches = groups.filter(g => [...ids].some(id => g.ids.has(id)));
    const combined = { ids, arrived, count: arrived ? count : null };
    for (const old of matches) {
      old.ids.forEach(id => combined.ids.add(id));
      if (old.arrived && combined.arrived && old.count !== null && combined.count !== null && old.count !== combined.count) return null;
      combined.arrived ||= old.arrived;
      combined.count ??= old.count;
      groups.splice(groups.indexOf(old), 1);
    }
    groups.push(combined);
  }
  const arrived = groups.filter(g => g.arrived);
  return arrived.some(g => g.count === null) ? null : arrived.reduce((n, g) => n + g.count!, 0);
}
