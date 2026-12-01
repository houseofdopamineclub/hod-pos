import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";

export type TargetMetric = {
  key: string; label: string; unit: "money" | "count";
  actual: number | null; target: number | null; expected: number | null;
  gap: number | null; percentage: number | null; paceSamples: number;
};
export type TargetDashboard = {
  ok: true; night: string; generatedAt: string; sourceAt: string | null;
  status: string; warnings: string[];
  settings: { historyStart: string; metric: "owner_total" | "net"; confirmed: boolean; enabled: boolean; revision: number };
  template: { name: string; body: string; approved: boolean };
  plan: null | { month: string; benchmarkMonth: string; total: number; lockedAt: string; recoveredHistory?: boolean; pendingMonths?: string[] };
  historyDetails?: null | { netSource: string; netSourceAt?: string; historicalFieldsUnavailable: string[] };
  metrics: TargetMetric[];
  month: { target: number | null; actual: number | null; targetToDate: number | null; remaining: number | null; missing: string[] };
  missingHistory: string[];
  preview: string;
};
export async function targetRequest<T = TargetDashboard>(action: string, data: Record<string, unknown> = {}): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new Error("Boss sign-in required");
  const token = await user.getIdToken();
  const response = await fetch(`${HOD_API_BASE}/ownerTargetAdmin`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...data }), cache: "no-store",
    signal: AbortSignal.timeout(120_000),
  });
  const result = await response.json();
  if (!response.ok || result.ok !== true) throw new Error(result.error || "Target report unavailable");
  return result as T;
}
