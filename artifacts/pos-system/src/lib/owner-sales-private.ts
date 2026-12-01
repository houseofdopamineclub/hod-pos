import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";

const CF_BASE = HOD_API_BASE;
const TIMEOUT_MS = 15000;

export type OwnerSalesVenueSummary = {
  netSales: number; grossSales: number; tableNet: number; tableGross: number;
  barNet: number; barGross: number; openNet: number; openGross: number;
  openOrders: number; compNet: number; compGross: number; ncBillDueNet: number;
  settledOrders: number; settledGuests: number; settledBase: number; settledDiscount: number;
  settledNet: number; settledTotal: number; settledSC: number; settledTax: number;
  settledFood: number; settledDrink: number; serviceCharge: number; tax: number;
  discount: number; inhouseDiscount: number; aggregatorDiscount: number;
  foodSales: number; drinkSales: number; orders: number; guests: number;
  entryCollected: number; coverChargesAtDoor: number; recharges: number;
  redeemed: number; notRedeemed: number; walletOffBills: number;
  ncComp: number; ncDiscount: number; ncWaived: number; ncDue: number;
  ncOwner: number; ncLadies: number; ncBillDueBilled: number;
  ncBillDueOutstanding: number;
  pay: Record<"wallet" | "cash" | "card" | "upi" | "online" | "aggregator" | "comp" | "other", number>;
  aggByPlatform: Record<"zomato" | "swiggy" | "eazydiner" | "other", { gross: number; disc: number; net: number }>;
};

export type OwnerSalesGstSummary = {
  subtotal: number; discount: number; sc: number; cgst: number; sgst: number;
  taxable: number; exempt: number; roundOff: number; total: number;
  invoiceCount: number; food: number; drink: number;
  byMode: Record<string, number>;
  dept: Record<"FOOD" | "LIQUOR" | "NAB" | "SMOKE" | "Others", { qty: number; base: number; net: number }>;
};

export type OwnerSalesNight = {
  night: string;
  venue: OwnerSalesVenueSummary;
  gst: OwnerSalesGstSummary;
  provisional: boolean;
  stale: boolean;
};

export type OwnerSalesSummaryResponse = {
  ok: true;
  nights: OwnerSalesNight[];
  totals: { venue: OwnerSalesVenueSummary; gst: OwnerSalesGstSummary };
  missingNights: string[];
  rebuildingNights: string[];
  generatedAt: string;
};

export class OwnerSalesApiError extends Error {
  constructor(public status: number, public reason: string) {
    super(reason);
  }
}

async function post(path: string, body: Record<string, unknown>, bearer: string): Promise<Record<string, unknown>> {
  const ctrl = new AbortController();
  const timeout = window.setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${CF_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
    let json: Record<string, unknown> = {};
    try { json = await response.json() as Record<string, unknown>; } catch { /* uniform error below */ }
    if (!response.ok || json.ok !== true) {
      throw new OwnerSalesApiError(response.status, String(json.reason || "error"));
    }
    return json;
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function serverGetOwnerSalesLink(): Promise<{ active: boolean }> {
  const user = auth.currentUser;
  if (!user) throw new Error("Boss login required");
  const json = await post("/ownerSalesLinkAdmin", { action: "get" }, await user.getIdToken());
  return { active: json.active === true };
}

export async function serverChangeOwnerSalesLink(
  action: "create" | "rotate" | "revoke",
): Promise<{ active: boolean; token?: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error("Boss login required");
  const json = await post("/ownerSalesLinkAdmin", { action }, await user.getIdToken());
  return {
    active: json.active === true,
    token: typeof json.token === "string" ? json.token : undefined,
  };
}

export async function fetchPrivateOwnerSales(
  token: string,
  start: string,
  end: string,
): Promise<OwnerSalesSummaryResponse> {
  const json = await post("/ownerSalesSummary", { start, end }, token);
  return json as unknown as OwnerSalesSummaryResponse;
}