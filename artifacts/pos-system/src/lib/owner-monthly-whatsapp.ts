import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";

export const MONTHLY_TEMPLATE_NAME = "hod_owner_monthly_sales_v1";
export type MonthlySettings = {
  enabled: boolean;
  templateName: string;
  templateLanguage: string;
  templateConfirmed: boolean;
  revision: number;
};
export type MonthlyPreview = {
  month: string;
  status: string;
  missing: string[];
  invalid: string[];
  sourceUpdatedAt: string | null;
  text: string;
};
const endpoint = `${HOD_API_BASE}/ownerMonthlyWhatsAppAdmin`;
export async function monthlyRequest(body: Record<string, unknown>): Promise<{
  settings?: MonthlySettings; preview?: MonthlyPreview;
}> {
  const user = auth.currentUser;
  if (!user) throw new Error("Boss login required.");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
    const raw: unknown = await response.json();
    if (!raw || typeof raw !== "object") throw new Error("Invalid monthly endpoint response.");
    const row = raw as Record<string, unknown>;
    if (!response.ok || row.ok !== true) {
      throw new Error(`Monthly endpoint rejected request (${String(row.error || response.status)}). Nothing saved.`);
    }
    if (body.action === "preview") {
      const preview = row.preview as MonthlyPreview;
      if (!preview || typeof preview.text !== "string" || typeof preview.status !== "string"
        || !Array.isArray(preview.missing) || !Array.isArray(preview.invalid)) throw new Error("Invalid monthly preview.");
      return { preview };
    }
    const settings = row.settings as MonthlySettings;
    if (!settings || typeof settings.enabled !== "boolean"
      || !Number.isInteger(settings.revision) || typeof settings.templateConfirmed !== "boolean") {
      throw new Error("Invalid monthly settings response.");
    }
    return { settings };
  } finally {
    clearTimeout(timeout);
  }
}