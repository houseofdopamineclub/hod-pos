// Independent of the snapshot layout consumed by the owner's server reports.
// A pre-fix snapshot has no proof that all of its input queries succeeded.
export const REPORT_PROOF = 1;
export const hasReportProof = (night: string, row: Record<string, unknown>) =>
  row._provisional !== true &&
  (night < "2026-07-14" || row._reportProof === REPORT_PROOF);

// Preserve already populated venue snapshots for historical wallets moved to
// Sheets. Rebuilding those nights can remove archived tender information.
export const hasVenueProof = (night: string, row: Record<string, unknown>) =>
  hasReportProof(night, row) ||
  (night <= "2026-11-05" &&
    row._provisional !== true &&
    Number(row.orders) > 0);

export function requireServerRows<
  T extends { metadata: { fromCache: boolean; hasPendingWrites: boolean } },
>(snap: T): T {
  if (snap.metadata.fromCache || snap.metadata.hasPendingWrites)
    throw Error("Sales records are not fully synced");
  return snap;
}

type Totals = {
  invoiceCount: number;
  subtotal: number;
  discount: number;
  total: number;
  sc: number;
  cgst: number;
  sgst: number;
  roundOff: number;
};
export function sameInvoiceTotals(a: Totals, b: Totals): boolean {
  return (
    a.invoiceCount === b.invoiceCount &&
    (
      [
        "subtotal",
        "discount",
        "total",
        "sc",
        "cgst",
        "sgst",
        "roundOff",
      ] as const
    ).every((k) => Math.round(a[k] * 100) === Math.round(b[k] * 100))
  );
}

const amount = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Compare each night before adding the range: opposite errors can cancel out.
export function salesDifference(
  night: string,
  venue: Totals,
  report: Totals,
): string | null {
  if (sameInvoiceTotals(venue, report)) return null;
  const details: string[] = [];
  const difference = (label: string, a: number, b: number) => {
    const delta = Math.round(b * 100) - Math.round(a * 100);
    if (delta)
      details.push(
        `${label}: ${amount(a)} vs ${amount(b)} (gap ${amount(Math.abs(delta) / 100)})`,
      );
  };
  difference(
    "Net",
    venue.subtotal - venue.discount,
    report.subtotal - report.discount,
  );
  difference("Gross", venue.total, report.total);
  if (venue.invoiceCount !== report.invoiceCount)
    details.push(`Invoices: ${venue.invoiceCount} vs ${report.invoiceCount}`);
  for (const [label, key] of [
    ["Base", "subtotal"],
    ["Discount", "discount"],
    ["Service charge", "sc"],
    ["CGST", "cgst"],
    ["SGST", "sgst"],
    ["Round off", "roundOff"],
  ] as const)
    difference(label, venue[key], report[key]);
  return `${night} — ${details.join(" · ")}`;
}
