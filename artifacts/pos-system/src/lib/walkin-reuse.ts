// 🚶 WALK-IN NUMBER REUSE — pure decision core (no firebase imports so the
// offline test harness can exercise it: node --experimental-strip-types).
//
// Context (2026-08-09, cashier collision): two cashiers on different tablets
// tapped WALK-IN seconds apart and BOTH received WALKIN-3 — the second tap saw
// the first's still-empty cover and "reclaimed" the number. Their two
// customers' orders then merged onto one bill. The reclaim rule (added
// 2026-06-24 to stop numbers climbing forever after abandoned taps) must
// therefore only fire for the SAME cashier's own abandoned number, or for a
// number that has sat empty long enough that nobody is actively using it.

/** A walk-in counts as EMPTY (reusable) only if it has NO order and NO money:
 *  no round carries items, no transactions, and every money field is ₹0.
 *  Conservative on purpose — ANY sign of activity makes it NOT empty, so a
 *  number with a real order/payment is never recycled. */
export function _isEmptyWalkin(d: Record<string, unknown> | undefined): boolean {
  if (!d) return false;
  const rounds = Array.isArray(d.tabRounds) ? (d.tabRounds as Array<{ items?: unknown[] }>) : [];
  const hasItems = rounds.some((r) => r && Array.isArray(r.items) && r.items.length > 0);
  const pend = d.pendingOrder as { items?: unknown[] } | undefined;
  const hasPending = !!pend && Array.isArray(pend.items) && pend.items.length > 0;
  const txns = Array.isArray(d.transactions) ? (d.transactions as unknown[]) : [];
  const money =
    (Number(d.coverBalance) || 0) + (Number(d.coverUsed) || 0) +
    (Number(d.coverPaid) || 0) + (Number(d.coverActivated) || 0) +
    (Number(d.topUpTotal) || 0) + (Number(d.pendingTopUp) || 0);
  return !hasItems && !hasPending && txns.length === 0 && money === 0;
}

/** An abandoned EMPTY walk-in may be reclaimed only by the cashier who created
 *  it, or by anyone once it has been idle for this long. */
export const WALKIN_REUSE_GRACE_MS = 10 * 60 * 1000;

/** May THIS cashier reclaim the most-recent (empty) walk-in number? */
export function _walkinReuseOk(
  d: Record<string, unknown> | undefined, staffName: string, nowMs: number,
): boolean {
  if (!_isEmptyWalkin(d)) return false;
  const creator = String((d as Record<string, unknown>).activatedBy || "").trim().toLowerCase();
  if (creator && creator === String(staffName || "").trim().toLowerCase()) return true;
  const createdAt = Date.parse(String((d as Record<string, unknown>).activatedAt || ""));
  return Number.isFinite(createdAt) && (nowMs - createdAt) >= WALKIN_REUSE_GRACE_MS;
}
