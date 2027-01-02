import { useEffect, useState } from "react";
import { subscribeToPeakPricing, baseMenuPricesFor, ensurePeakPricingWarm } from "./firestore";
import { isPeakActive, peakPrice, type PeakPricingConfig } from "./peak-pricing";
import { serverNow, startServerClock } from "./server-clock";

// 🆕 2026-12-09 (owner — PEAK PRICE) — used ONLY by the three ordering
// pickers (Bar wallet overlay, Captain Add Order, Captain Edit Order). Reports,
// NC and every other menu reader keep using the plain effective menu, so
// Sales Report / GST / NC numbers are untouched. Re-evaluated every 30 s on
// SERVER time so Captain and Bar switch together.
export interface PeakState {
  active: boolean;
  pct: number;
  cfg: PeakPricingConfig | null;
  /** Price to charge for a line whose current (post-discount) price is `p`.
   *  Hikes only undiscounted lines (p is exactly a base menu price). */
  priceFor: (name: string, p: number) => number;
}

export function usePeakPricing(disabled?: boolean): PeakState {
  const [cfg, setCfg] = useState<PeakPricingConfig | null>(null);
  const [now, setNow] = useState<number>(() => serverNow());
  useEffect(() => {
    startServerClock();
    ensurePeakPricingWarm();
    return subscribeToPeakPricing(setCfg);
  }, []);
  useEffect(() => {
    const iv = setInterval(() => setNow(serverNow()), 30000);
    return () => clearInterval(iv);
  }, []);
  const active = !disabled && isPeakActive(cfg, now);
  const pct = active && cfg ? cfg.pct : 0;
  const priceFor = (name: string, p: number): number => {
    if (!active || !cfg) return p;
    // Both the plain menu key and the configured order line are fixed-price.
    if (/^Signature Combo (?:[1-4]$|₹[\d,]+(?: \(#[1-4]\))?(?: \/ |$))/i.test(name.trim())) return p;
    // Re-check at the exact moment of use (button tap), not just the last tick.
    if (!isPeakActive(cfg, serverNow())) return p;
    const bases = baseMenuPricesFor(name);
    if (!bases.some((b) => Math.abs(b - p) < 0.005)) return p; // discounted / unknown → never hike
    return peakPrice(p, cfg.pct);
  };
  return { active, pct, cfg, priceFor };
}
