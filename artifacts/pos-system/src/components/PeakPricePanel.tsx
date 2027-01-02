import { useEffect, useRef, useState } from "react";
import { subscribeToPeakPricing, savePeakPricing, logAudit } from "@/lib/firestore";
import {
  PEAK_MAX_PCT, peakWindow, isPeakActive, isPeakNight, fmtPeakTime, opNightOf, type PeakPricingConfig,
} from "@/lib/peak-pricing";
import { serverNow, startServerClock } from "@/lib/server-clock";
import { centeredConfirm } from "@/lib/centered-ui";
import type { StaffMember, MenuOverride } from "@/lib/types";

// 🆕 2026-12-09 (owner) — PEAK PRICE settings inside the Menu Editor.
// One price list for the customer wallet, Captain and Bar. Saving needs the
// Manager PIN and writes an audit-log row. OFF = everything behaves exactly
// as before.

const INK = "#000";
const DAY_LABELS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const DEFAULT_CFG: PeakPricingConfig = { enabled: false, days: [5, 6], dates: [], pct: 10, from: "23:00", till: "02:00" };

interface Props {
  currentStaff: StaffMember | null;
  overrides: Record<string, MenuOverride>;
  requireManagerPin: (reason: string) => Promise<boolean>;
  showNotice: (tone: "ok" | "warn" | "err", title: string, body: string) => void;
}

export default function PeakPricePanel({ currentStaff, overrides, requireManagerPin, showNotice }: Props) {
  const [live, setLive] = useState<PeakPricingConfig | null>(null);
  const [draft, setDraft] = useState<PeakPricingConfig>(DEFAULT_CFG);
  const [dirty, setDirtyState] = useState(false);
  const dirtyRef = useRef(false);
  const setDirty = (v: boolean) => { dirtyRef.current = v; setDirtyState(v); };
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newDate, setNewDate] = useState("");
  const [now, setNow] = useState(() => serverNow());

  useEffect(() => {
    startServerClock();
    return subscribeToPeakPricing((cfg) => {
      setLive(cfg);
      if (!dirtyRef.current) setDraft(cfg ? { ...DEFAULT_CFG, ...cfg } : DEFAULT_CFG);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const iv = setInterval(() => setNow(serverNow()), 30000);
    return () => clearInterval(iv);
  }, []);

  const edit = (patch: Partial<PeakPricingConfig>) => { setDraft((d) => ({ ...d, ...patch })); setDirty(true); };

  const runningNow = isPeakActive(live, now);
  const tonight = isPeakNight(live, now);
  const status = !live || !live.enabled
    ? "OFF"
    : runningNow
      ? `RUNNING NOW — +${live.pct}% TILL ${fmtPeakTime(live.till)}`
      : tonight
        ? `TONIGHT +${live.pct}% FROM ${fmtPeakTime(live.from)} TO ${fmtPeakTime(live.till)}`
        : `ON — +${live.pct}% ${fmtPeakTime(live.from)}–${fmtPeakTime(live.till)} ON CHOSEN NIGHTS`;

  const save = async () => {
    const pct = Number(draft.pct);
    if (!Number.isFinite(pct) || pct < 1 || pct > PEAK_MAX_PCT) {
      showNotice("err", "HIKE % NOT VALID", `Enter a hike between 1% and ${PEAK_MAX_PCT}%.`); return;
    }
    if (!peakWindow(draft)) {
      showNotice("err", "TIME NOT VALID", "FROM must be before TILL within the same night (night runs 7 AM → 7 AM). Example: FROM 23:00 TILL 02:00.");
      return;
    }
    if (draft.enabled && draft.days.length === 0 && draft.dates.length === 0) {
      showNotice("err", "PICK NIGHTS", "Choose at least one day or one date, or switch PEAK PRICE off."); return;
    }
    if (draft.enabled) {
      const discounted = Object.values(overrides).filter((o) => (o?.discountPercent || 0) > 0 || (o?.discountAmount || 0) > 0).length;
      if (discounted > 0 && !(await centeredConfirm(
        "DISCOUNTS ARE ON",
        `${discounted} item(s) have a discount (Happy Hour / bulk / item discount).\n\nPeak price and discounts never run together: those items keep their discount price and are NOT hiked.\n\nSave peak price anyway?`,
        "YES, SAVE", "CANCEL", true,
      ))) return;
    }
    const days = [...draft.days].sort();
    const dates = [...draft.dates].sort();
    const summary = draft.enabled
      ? `PEAK PRICE ON: +${pct}% ${fmtPeakTime(draft.from)}–${fmtPeakTime(draft.till)} on ${[...days.map((d) => DAY_LABELS[d]), ...dates].join(", ")}`
      : "PEAK PRICE OFF";
    if (!(await requireManagerPin(summary))) return;
    setSaving(true);
    try {
      const cfg: PeakPricingConfig = { enabled: draft.enabled, days, dates, pct: Math.round(pct * 100) / 100, from: draft.from, till: draft.till };
      await savePeakPricing(cfg, currentStaff?.name || "admin");
      if (currentStaff) {
        try {
          await logAudit({
            action: "peak_pricing_saved",
            staffId: currentStaff.id || "", staffName: currentStaff.name, staffRole: currentStaff.role,
            details: { ...cfg, before: live ? { ...live } : null },
          });
        } catch { /* audit is best-effort; the setting is saved */ }
      }
      setDirty(false);
      showNotice("ok", "PEAK PRICE SAVED", `${summary}\n\nCaptain, Bar and hodclub.in switch automatically on server time. Items already ordered keep their price.`);
    } catch (e: any) {
      showNotice("err", "NOT SAVED", String(e?.message || e));
    }
    setSaving(false);
  };

  const label: React.CSSProperties = { fontSize: 11, fontWeight: 900, letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 4 };
  const box: React.CSSProperties = { border: `2px solid ${INK}`, borderRadius: 6, padding: "6px 8px", fontWeight: 800, background: "#fff", color: INK };
  const todayNight = opNightOf(now).date;

  return (
    <div data-testid="peak-price-panel" className="mb-3" style={{ border: `2px solid ${INK}`, borderRadius: 8, background: runningNow ? "#FFE8A3" : "#fff" }}>
      <button
        data-testid="button-peak-toggle-panel"
        onClick={() => setOpen((o) => !o)}
        className="w-full text-left px-3 py-2"
        style={{ fontWeight: 900, letterSpacing: 0.4, textTransform: "uppercase", color: INK, display: "flex", justifyContent: "space-between", gap: 8 }}>
        <span>⚡ PEAK PRICE — {status}</span>
        <span>{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="px-3 pb-3" style={{ borderTop: `2px solid ${INK}` }}>
          <div className="flex items-center gap-3 mt-3 flex-wrap">
            <div style={label}>Peak price</div>
            {[true, false].map((v) => (
              <button key={String(v)} data-testid={`button-peak-${v ? "on" : "off"}`}
                onClick={() => edit({ enabled: v })}
                style={{ ...box, background: draft.enabled === v ? INK : "#fff", color: draft.enabled === v ? "#fff" : INK, minWidth: 60 }}>
                {v ? "ON" : "OFF"}
              </button>
            ))}
          </div>

          <div className="mt-3">
            <div style={label}>Nights (every week)</div>
            <div className="flex gap-2 flex-wrap">
              {DAY_LABELS.map((d, i) => {
                const on = draft.days.includes(i);
                return (
                  <button key={d} data-testid={`button-peak-day-${d}`}
                    onClick={() => edit({ days: on ? draft.days.filter((x) => x !== i) : [...draft.days, i] })}
                    style={{ ...box, background: on ? "#FF90E8" : "#fff", minWidth: 52 }}>{d}</button>
                );
              })}
            </div>
            <div style={{ fontSize: 11, marginTop: 4, color: "#444" }}>A night runs till 7 AM: SAT = Saturday night, including after midnight.</div>
          </div>

          <div className="mt-3">
            <div style={label}>Specific dates (night of)</div>
            <div className="flex gap-2 flex-wrap items-center">
              <input type="date" data-testid="input-peak-date" value={newDate} min={todayNight}
                onChange={(e) => setNewDate(e.target.value)} style={box} />
              <button data-testid="button-peak-add-date" style={{ ...box, background: "#F2C744" }}
                onClick={() => {
                  if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate)) return;
                  if (!draft.dates.includes(newDate)) edit({ dates: [...draft.dates, newDate].sort() });
                  setNewDate("");
                }}>+ ADD DATE</button>
              {draft.dates.map((d) => (
                <span key={d} style={{ ...box, display: "inline-flex", gap: 6, alignItems: "center", opacity: d < todayNight ? 0.5 : 1 }}>
                  {d}
                  <button aria-label={`remove ${d}`} onClick={() => edit({ dates: draft.dates.filter((x) => x !== d) })} style={{ fontWeight: 900 }}>✕</button>
                </span>
              ))}
            </div>
          </div>

          <div className="flex gap-4 mt-3 flex-wrap">
            <div>
              <div style={label}>Hike % (max {PEAK_MAX_PCT})</div>
              <input type="number" inputMode="decimal" min={1} max={PEAK_MAX_PCT} data-testid="input-peak-pct"
                value={String(draft.pct)} onChange={(e) => edit({ pct: Number(e.target.value) })}
                style={{ ...box, width: 90 }} />
            </div>
            <div>
              <div style={label}>From</div>
              <input type="time" data-testid="input-peak-from" value={draft.from} onChange={(e) => edit({ from: e.target.value })} style={box} />
            </div>
            <div>
              <div style={label}>Till</div>
              <input type="time" data-testid="input-peak-till" value={draft.till} onChange={(e) => edit({ till: e.target.value })} style={box} />
            </div>
          </div>

          <div style={{ fontSize: 12, marginTop: 10, lineHeight: 1.5, color: "#222" }}>
            • Applies to FOOD, LIQUOR, NAB and SMOKE on the wallet, Captain and Bar. Prices round to the nearest ₹5.<br />
            • An item keeps the price it had when it was ordered (ordered 10:59 PM = old price).<br />
            • Not applied to Swiggy/Zomato/aggregator tables or to items that already have a discount.<br />
            • Only the KOT shows "PEAK PRICE +X%". Customer bills omit the note. The public menu PDF does not change.
          </div>

          <div className="flex gap-2 mt-3">
            <button data-testid="button-peak-save" disabled={saving || !dirty} onClick={save}
              style={{ ...box, background: dirty ? "#23A094" : "#E5E5E5", color: dirty ? "#fff" : "#888", padding: "8px 16px", cursor: dirty ? "pointer" : "not-allowed" }}>
              {saving ? "SAVING…" : "SAVE (MANAGER PIN)"}
            </button>
            {dirty && (
              <button data-testid="button-peak-reset" onClick={() => { setDraft(live ? { ...DEFAULT_CFG, ...live } : DEFAULT_CFG); setDirty(false); }}
                style={{ ...box, padding: "8px 16px" }}>UNDO CHANGES</button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
