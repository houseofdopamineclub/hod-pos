// Pure evidence matching. Never match a physical table name across parties.
export type AuditRound = {
  placedAt?: string; placedBy?: string; activatedAt?: string;
  roundTotal?: number; directPaid?: number;
  source?: string;
};
export function roundPunchLabel(round: AuditRound) {
  return round.placedBy || (/^customer_self_order(?:_bar)?$/.test(round.source || "") ? "Customer self-order" : "");
}
export function matchingBillRound(rounds: AuditRound[], at: string, total: number) {
  const matches = rounds.filter(r => {
    const delta = Date.parse(at) - Date.parse(r.activatedAt || r.placedAt || "");
    // Exported invoice timestamps may be truncated to whole seconds while
    // source rounds retain milliseconds. Allow only that sub-second loss.
    return delta > -1000 && delta <= 120000 && Math.abs(Number(r.roundTotal) - total) < 0.01;
  });
  return matches.length === 1 ? matches[0] : null;
}
export function evidencedWalletTender(
  round: AuditRound | null, total: number,
  tenders: Array<{ method: string; amount: number }>,
) {
  if (!round || tenders.some(t => /wallet|prepaid/i.test(t.method))) return tenders;
  const direct = Number(round.directPaid || 0);
  const paid = tenders.reduce((n, t) => n + t.amount, 0);
  if (!Number.isFinite(direct) || direct < 0 || direct > total ||
      Math.abs(direct - paid) > 0.01 || total <= direct) return tenders;
  return [{ method: "wallet", amount: Math.round((total - direct) * 100) / 100 }, ...tenders];
}
