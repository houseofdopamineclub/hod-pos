export const GST_DEPARTMENT_KEYS = ["FOOD", "LIQUOR", "NAB", "SMOKE", "Others"] as const;
export type GstDepartmentKey = typeof GST_DEPARTMENT_KEYS[number];
export type GstDepartmentAmount = { qty: number; base: number; net: number };
export type GstDepartmentTotals = Record<GstDepartmentKey, GstDepartmentAmount>;

export type DepartmentLineItem = { n: string; p: number; qty: number; t?: string; alc?: boolean };
export type DepartmentClassifier = (item: { n: string; t?: string; alc?: boolean }) => GstDepartmentKey;

export function emptyDepartmentTotals(): GstDepartmentTotals {
  return Object.fromEntries(
    GST_DEPARTMENT_KEYS.map((key) => [key, { qty: 0, base: 0, net: 0 }]),
  ) as GstDepartmentTotals;
}

export function summarizeInvoiceDepartments(
  items: DepartmentLineItem[],
  subtotal: number,
  discount: number,
  classify: DepartmentClassifier,
): GstDepartmentTotals {
  const totals = emptyDepartmentTotals();
  const lines = items.map((item) => ({
    key: classify({ n: item.n || "", t: item.t, alc: item.alc }),
    qty: Number(item.qty) || 0,
    line: (Number(item.p) || 0) * (Number(item.qty) || 0),
  }));
  const itemBase = lines.reduce((sum, line) => sum + line.line, 0);
  const residual = (Number(subtotal) || 0) - itemBase;
  if (Math.abs(residual) > 0.005) lines.push({ key: "Others", qty: 0, line: residual });
  const allocatedBase = lines.reduce((sum, line) => sum + line.line, 0);
  if (allocatedBase === 0) return totals;
  for (const line of lines) {
    const target = totals[line.key];
    target.qty += line.qty;
    target.base += line.line;
    target.net += line.line - (Number(discount) || 0) * (line.line / allocatedBase);
  }
  return totals;
}

export function addDepartmentTotals(target: GstDepartmentTotals, source: GstDepartmentTotals): void {
  for (const key of GST_DEPARTMENT_KEYS) {
    target[key].qty += source[key].qty;
    target[key].base += source[key].base;
    target[key].net += source[key].net;
  }
}