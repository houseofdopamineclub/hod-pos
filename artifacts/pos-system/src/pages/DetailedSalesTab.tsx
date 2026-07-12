// ─────────────────────────────────────────────────────────────────────────
//  📊 DETAILED SALES  —  Boss Mode Digitory "Live Dashboard" replica
// ─────────────────────────────────────────────────────────────────────────
//  DATA — fetches via fetchVenueRange(from, to). Single-night = the old
//  per-night view. Date range = aggregated totals (no RUNNING column, since
//  open tables only exist on tonight). Quick-select presets: Today, Last 7
//  days, This Month, Last Month.
// ─────────────────────────────────────────────────────────────────────────
import React, { useEffect, useMemo, useRef, useState } from "react";
import { getOperationalNightStr } from "@/lib/utils-pos";
import { useEffectiveMenu } from "@/lib/use-effective-menu";
import {
  fetchVenueRange, buildSalesTickets, buildRunningTickets, buildAccountSummary,
  type AccountSummary, type SalesTicketRow,
} from "@/lib/venue-sales";

const SHADOW_SM = "2px 2px 0px #000";
const SHADOW_MD = "4px 4px 0px #000";
const NUM_FONT = "'Space Grotesk', sans-serif";

const num = (v: unknown): number => { const n = Number(v); return isFinite(n) ? n : 0; };
const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface CountAmt { checks: number; amount: number; }

// ── Date-range helpers ─────────────────────────────────────────────────────
function nightStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function addDays(base: string, delta: number): string {
  const d = new Date(base + "T12:00:00");
  d.setDate(d.getDate() + delta);
  return nightStr(d);
}
function monthRange(offset: 0 | -1): { from: string; to: string } {
  const today = new Date();
  const y = today.getMonth() + offset < 0 ? today.getFullYear() - 1 : today.getFullYear();
  const m = (today.getMonth() + offset + 12) % 12;
  const from = `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const lastDay = new Date(y, m + 1, 0).getDate();
  const to = offset === 0
    ? getOperationalNightStr()                                // this month → up to tonight
    : `${y}-${String(m + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { from, to };
}

export default function DetailedSalesTab() {
  const MENU_ITEMS = useEffectiveMenu();
  const foodNames = useMemo(
    () => new Set((MENU_ITEMS as Array<{ group?: string; name?: string }>)
      .filter((m) => m.group === "food")
      .map((m) => String(m.name || "").toLowerCase().replace(/\s+/g, " ").trim())),
    [MENU_ITEMS],
  );

  const tonight = getOperationalNightStr();

  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [night, setNight] = useState(tonight);           // display label
  const [asOf, setAsOf] = useState("");
  const [closed, setClosed] = useState<AccountSummary | null>(null);
  const [running, setRunning] = useState<AccountSummary | null>(null);
  const [cons, setCons] = useState<AccountSummary | null>(null);
  const [nc, setNc] = useState<CountAmt>({ checks: 0, amount: 0 });
  const [voids, setVoids] = useState<CountAmt>({ checks: 0, amount: 0 });

  // Date range state (both default to tonight = single-night live view)
  const [rangeFrom, setRangeFrom] = useState(tonight);
  const [rangeTo, setRangeTo] = useState(tonight);
  const autoLoaded = useRef(false);

  const isTonight = rangeFrom === tonight && rangeTo === tonight;
  const isRange = rangeFrom !== rangeTo;

  const load = async (from?: string, to?: string) => {
    if (loading) return;
    autoLoaded.current = true;
    const f = from ?? rangeFrom;
    const t = to ?? rangeTo;
    const curTonight = getOperationalNightStr();
    const liveTonight = f === curTonight && t === curTonight;
    setLoading(true); setErr("");
    try {
      setNight(f === t ? f : `${f} → ${t}`);
      const raw = await fetchVenueRange(f, t);

      // Range-aware filter: keep tickets whose `night` is within [f, t].
      const inRange = (n: string) => !n || (n >= f && n <= t);
      const closedT: SalesTicketRow[] = buildSalesTickets(raw).filter((tk) => inRange(tk.night || ""));
      const runningT: SalesTicketRow[] = liveTonight
        ? buildRunningTickets(raw).filter((tk) => inRange(tk.night || ""))
        : [];

      setClosed(buildAccountSummary(closedT, foodNames));
      setRunning(liveTonight ? buildAccountSummary(runningT, foodNames) : null);
      setCons(buildAccountSummary([...closedT, ...runningT], foodNames));

      // ── NC: sum all nights within range ──
      let ncChecks = 0, ncAmount = 0;
      for (const d of raw.nc) {
        if (String((d as { status?: string }).status || "") === "voided") continue;
        const rounds = (d as { rounds?: Array<{ night?: string; total?: number; items?: Array<{ p?: number; qty?: number }> }> }).rounds;
        if (rounds && rounds.length) {
          const inRounds = rounds.filter((rd) => rd && inRange(rd.night || ""));
          if (inRounds.length === 0) continue;
          ncChecks += 1;
          for (const rd of inRounds) {
            ncAmount += num(rd.total) ||
              (rd.items || []).reduce((s, it) => s + num(it.p) * (num(it.qty) || 1), 0);
          }
        } else {
          const on = String((d as { operationalNight?: string }).operationalNight || "");
          if (!inRange(on)) continue;
          ncChecks += 1;
          const dd = d as { totalBill?: number | null; amountDue?: number; items?: Array<{ p?: number; qty?: number }> };
          ncAmount += num(dd.totalBill) || num(dd.amountDue) ||
            (dd.items || []).reduce((s, it) => s + num(it.p) * (num(it.qty) || 1), 0);
        }
      }
      setNc({ checks: ncChecks, amount: Math.round(ncAmount * 100) / 100 });

      // ── VOIDs ──
      let vChecks = 0, vAmt = 0;
      const addLog = (log: Array<{ kind?: string; valueLost?: number }> | undefined, kinds: string[]) => {
        for (const e of log || []) {
          if (e && kinds.includes(String(e.kind || ""))) { vChecks += 1; vAmt += num(e.valueLost); }
        }
      };
      for (const r of [...raw.reservations, ...raw.history]) {
        addLog((r as { voidLog?: Array<{ kind?: string; valueLost?: number }> }).voidLog, ["bill-void", "items-void"]);
      }
      for (const c of raw.covers) {
        const cc = c as { billVoided?: boolean; voidedBillTotal?: number; voidLog?: Array<{ kind?: string; valueLost?: number }> };
        if (cc.billVoided) { vChecks += 1; vAmt += num(cc.voidedBillTotal); }
        addLog(cc.voidLog, ["round-void"]);
      }
      setVoids({ checks: vChecks, amount: Math.round(vAmt * 100) / 100 });

      setAsOf(new Date().toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }));
    } catch {
      setErr("Could not load. Please tap REFRESH to try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (autoLoaded.current) return;
    if (MENU_ITEMS.length === 0) return;
    autoLoaded.current = true;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [MENU_ITEMS]);
  useEffect(() => {
    const id = setTimeout(() => {
      if (!autoLoaded.current) { autoLoaded.current = true; void load(); }
    }, 1200);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apply preset and immediately load
  const applyPreset = (f: string, t: string) => {
    setRangeFrom(f); setRangeTo(t);
    void load(f, t);
  };

  // ── main table rows ──
  const int = (v: number) => String(Math.round(v));
  type Col = AccountSummary | null;
  const cell = (s: Col, f: (a: AccountSummary) => string) => (s ? f(s) : "—");
  const mainRows: Array<{ label: string; bold?: boolean; shade?: boolean; c: string; r: string; t: string }> = (() => {
    const rows: Array<{ label: string; bold?: boolean; shade?: boolean; c: string; r: string; t: string }> = [];
    const push = (label: string, fn: (a: AccountSummary) => string, opts?: { bold?: boolean; shade?: boolean }) =>
      rows.push({ label, c: cell(closed, fn), r: cell(running, fn), t: cell(cons, fn), ...opts });
    push("CHECKS", (a) => int(a.orders));
    push("GUEST COUNT", (a) => int(a.guests));
    push("BASE PRICE", (a) => money(a.basePrice), { shade: true });
    push("DISCOUNT", (a) => money(a.discount), { shade: true });
    push("NET SALES", (a) => money(a.netSales));
    push("CHARGE", (a) => money(a.serviceCharge));
    push("TAX", (a) => money(a.tax));
    push("ROUND OFF", (a) => money(a.roundOff));
    push("TOTAL", (a) => money(a.total), { bold: true });
    push("TOTAL WITHOUT SERVICE CHARGE", (a) => money(a.total - a.serviceCharge));
    push("TIPS", () => money(0));
    push("APC", (a) => money(a.avgPerCover));
    rows.push({ label: "TOTAL NC CHECKS", c: int(nc.checks), r: "—", t: int(nc.checks) });
    rows.push({ label: "TOTAL NC AMOUNT", c: money(nc.amount), r: "—", t: money(nc.amount) });
    rows.push({ label: "TOTAL VOID CHECKS", c: int(voids.checks), r: "—", t: int(voids.checks) });
    rows.push({ label: "TOTAL VOID AMOUNT", c: money(voids.amount), r: "—", t: money(voids.amount) });
    return rows;
  })();

  const kpi = cons || closed;
  const strip: Array<{ label: string; value: string; color: string; sep?: string }> = [
    { label: "BASE PRICE", value: kpi ? money(kpi.basePrice) : "—", color: "#23A094" },
    { label: "DISCOUNT", value: kpi ? money(kpi.discount) : "—", color: "#7C3AED", sep: "−" },
    { label: "CHARGE", value: kpi ? money(kpi.serviceCharge) : "—", color: "#B58900", sep: "+" },
    { label: "TAX", value: kpi ? money(kpi.tax) : "—", color: "#DC2626", sep: "+" },
    { label: "TOTAL", value: kpi ? money(kpi.total) : "—", color: "#EA580C", sep: "=" },
  ];

  const DEPTS: Array<{ key: "food" | "liquor" | "nab" | "smoke"; label: string }> = [
    { key: "food", label: "FOOD" },
    { key: "liquor", label: "LIQUOR" },
    { key: "nab", label: "NAB" },
    { key: "smoke", label: "SMOKES" },
  ];

  const th: React.CSSProperties = {
    padding: "8px 12px", fontSize: 11, fontWeight: 800, letterSpacing: "0.06em",
    borderBottom: "2px solid #000", background: "#F4F4F0", textAlign: "right", whiteSpace: "nowrap",
  };
  const td: React.CSSProperties = {
    padding: "7px 12px", fontSize: 13, borderBottom: "1px solid #E5E5E0",
    textAlign: "right", fontFamily: NUM_FONT, whiteSpace: "nowrap",
  };

  const presetBtn = (label: string, f: string, t: string) => (
    <button
      key={label}
      onClick={() => applyPreset(f, t)}
      disabled={loading}
      style={{
        padding: "5px 10px", fontSize: 11, fontWeight: 800, cursor: loading ? "default" : "pointer",
        background: rangeFrom === f && rangeTo === t ? "#000" : "#fff",
        color: rangeFrom === f && rangeTo === t ? "#fff" : "#000",
        border: "2px solid #000", boxShadow: SHADOW_SM, whiteSpace: "nowrap",
      }}>
      {label}
    </button>
  );

  const thisMonth = monthRange(0);
  const lastMonth = monthRange(-1);
  const lastMonthLabel = new Date(lastMonth.from + "T12:00:00").toLocaleString("en-IN", { month: "short", year: "numeric" });
  const thisMonthLabel = new Date(thisMonth.from + "T12:00:00").toLocaleString("en-IN", { month: "short", year: "numeric" });

  return (
    <div className="max-w-5xl mx-auto flex flex-col gap-4">
      {/* ── Header ── */}
      <div style={{ background: "#fff", border: "2px solid #000", boxShadow: SHADOW_MD, padding: 12 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
          <div>
            <div className="text-lg font-black">📊 DETAILED SALES — LIVE DASHBOARD</div>
            <div className="text-xs font-bold" style={{ color: "#555" }}>
              {isRange ? `RANGE : ${night}` : `BUSINESS DATE : ${night}`}{" "}
              {isTonight ? (
                <span className="px-1.5 py-0.5 text-[10px] font-black"
                  style={{ background: "#23A094", color: "#fff", border: "1px solid #000" }}>OPEN</span>
              ) : isRange ? (
                <span className="px-1.5 py-0.5 text-[10px] font-black"
                  style={{ background: "#7C3AED", color: "#fff", border: "1px solid #000" }}>RANGE</span>
              ) : (
                <span className="px-1.5 py-0.5 text-[10px] font-black"
                  style={{ background: "#555", color: "#fff", border: "1px solid #000" }}>HISTORY</span>
              )}
            </div>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            {asOf && <span className="text-xs font-bold" style={{ color: "#555" }}>LAST UPDATED : {asOf}</span>}
            <button onClick={() => void load()} disabled={loading}
              className="px-3 py-1.5 text-sm font-black"
              style={{ background: loading ? "#ddd" : "#FF90E8", border: "2px solid #000", boxShadow: SHADOW_SM, cursor: loading ? "default" : "pointer" }}>
              {loading ? "LOADING…" : "🔄 REFRESH"}
            </button>
          </div>
        </div>

        {/* ── Date range pickers ── */}
        <div style={{ marginTop: 12, display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 10 }}>
          <label style={{ fontSize: 11, fontWeight: 800 }}>
            FROM
            <input type="date" value={rangeFrom} max={tonight}
              disabled={loading}
              onChange={(e) => { if (e.target.value) setRangeFrom(e.target.value); }}
              style={{ display: "block", marginTop: 3, padding: "6px 8px", fontFamily: "inherit", fontWeight: 700, fontSize: 13, border: "2px solid #000", boxShadow: SHADOW_SM, background: "#fff" }} />
          </label>
          <label style={{ fontSize: 11, fontWeight: 800 }}>
            TO
            <input type="date" value={rangeTo} min={rangeFrom} max={tonight}
              disabled={loading}
              onChange={(e) => { if (e.target.value) setRangeTo(e.target.value); }}
              style={{ display: "block", marginTop: 3, padding: "6px 8px", fontFamily: "inherit", fontWeight: 700, fontSize: 13, border: "2px solid #000", boxShadow: SHADOW_SM, background: "#fff" }} />
          </label>
          <button onClick={() => void load()} disabled={loading || (!rangeFrom || !rangeTo)}
            style={{ padding: "8px 16px", fontSize: 13, fontWeight: 900, cursor: loading ? "default" : "pointer", background: loading ? "#ddd" : "#F2C744", border: "2px solid #000", boxShadow: SHADOW_SM, marginBottom: 1 }}>
            Load
          </button>
        </div>

        {/* ── Quick-select presets ── */}
        <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", gap: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 800, alignSelf: "center", marginRight: 2 }}>Quick:</span>
          {presetBtn("Today", tonight, tonight)}
          {presetBtn("Yesterday", addDays(tonight, -1), addDays(tonight, -1))}
          {presetBtn("Last 7 Days", addDays(tonight, -6), tonight)}
          {presetBtn(`This Month (${thisMonthLabel})`, thisMonth.from, thisMonth.to)}
          {presetBtn(`Last Month (${lastMonthLabel})`, lastMonth.from, lastMonth.to)}
        </div>
      </div>

      {err && (
        <div className="p-3 text-sm font-bold"
          style={{ background: "#FEE2E2", border: "2px solid #000", boxShadow: SHADOW_SM }}>{err}</div>
      )}

      {/* ── KPI strip ── */}
      <div className="flex flex-wrap items-stretch gap-0 p-3"
        style={{ background: "#fff", border: "2px solid #000", boxShadow: SHADOW_MD }}>
        {strip.map((s, i) => (
          <React.Fragment key={s.label}>
            {i > 0 && (
              <div className="flex items-center px-2 sm:px-4 text-xl font-black" style={{ color: "#999" }}>
                {s.sep}
              </div>
            )}
            <div className="flex-1 min-w-[100px] text-center py-1">
              <div className="text-xl font-black" style={{ fontFamily: NUM_FONT, color: s.color }}>{s.value}</div>
              <div className="text-[10px] font-black tracking-wider" style={{ color: "#555" }}>{s.label}</div>
            </div>
          </React.Fragment>
        ))}
      </div>

      {/* ── Main CLOSED / RUNNING / CONSOLIDATED table ── */}
      <div style={{ background: "#fff", border: "2px solid #000", boxShadow: SHADOW_MD, overflowX: "auto" }}>
        <table className="w-full" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={{ ...th, textAlign: "left" }}></th>
              <th style={th}>CLOSED</th>
              {!isRange && <th style={th}>RUNNING</th>}
              <th style={th}>CONSOLIDATED</th>
            </tr>
          </thead>
          <tbody>
            {mainRows.map((r) => (
              <tr key={r.label} style={r.shade ? { background: "#FAFAF7" } : undefined}>
                <td style={{ ...td, textAlign: "left", fontFamily: "inherit", fontWeight: r.bold ? 900 : 700, fontSize: 12, letterSpacing: "0.04em" }}>
                  {r.label}
                </td>
                <td style={{ ...td, fontWeight: r.bold ? 900 : 500 }}>{r.c}</td>
                {!isRange && <td style={{ ...td, fontWeight: r.bold ? 900 : 500 }}>{r.r}</td>}
                <td style={{ ...td, fontWeight: r.bold ? 900 : 600 }}>{r.t}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ── DEPARTMENTS ── */}
      <div style={{ background: "#fff", border: "2px solid #000", boxShadow: SHADOW_MD, overflowX: "auto" }}>
        <table className="w-full" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={{ ...th, textAlign: "left" }} rowSpan={2}>DEPARTMENTS</th>
              <th style={{ ...th, textAlign: "center" }} colSpan={2}>CLOSED</th>
              {!isRange && <th style={{ ...th, textAlign: "center", borderLeft: "2px solid #000" }} colSpan={2}>RUNNING</th>}
              <th style={{ ...th, textAlign: "center", borderLeft: "2px solid #000" }} colSpan={2}>CONSOLIDATED</th>
            </tr>
            <tr>
              <th style={th}>COUNT</th>
              <th style={th}>NET SALES</th>
              {!isRange && <><th style={{ ...th, borderLeft: "2px solid #000" }}>COUNT</th><th style={th}>NET SALES</th></>}
              <th style={{ ...th, borderLeft: "2px solid #000" }}>COUNT</th>
              <th style={th}>NET SALES</th>
            </tr>
          </thead>
          <tbody>
            {DEPTS.map((d) => {
              const g = (s: AccountSummary | null) => s ? s.departments[d.key] : null;
              const cD = g(closed), rD = g(running), tD = g(cons);
              return (
                <tr key={d.key}>
                  <td style={{ ...td, textAlign: "left", fontFamily: "inherit", fontWeight: 700, fontSize: 12 }}>{d.label}</td>
                  <td style={td}>{cD ? int(cD.qty) : "—"}</td>
                  <td style={td}>{cD ? money(cD.net) : "—"}</td>
                  {!isRange && <>
                    <td style={{ ...td, borderLeft: "2px solid #000" }}>{rD ? int(rD.qty) : "—"}</td>
                    <td style={td}>{rD ? money(rD.net) : "—"}</td>
                  </>}
                  <td style={{ ...td, borderLeft: "2px solid #000" }}>{tD ? int(tD.qty) : "—"}</td>
                  <td style={td}>{tD ? money(tD.net) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="text-[11px] font-bold pb-6" style={{ color: "#666" }}>
        CLOSED = settled bills (same rows as the Sales Report CSV). RUNNING = unsettled TABLES only (bar is cash-and-carry — collected at punch, never "running") — only shown for tonight; past dates have no open tables.
        {isRange
          ? " Range mode shows aggregate CLOSED + CONSOLIDATED totals across all selected nights."
          : " CONSOLIDATED = closed + running together."}
        {" "}NC + VOIDS cover the selected date range. TIPS is always 0.00 (not captured as a tender).
      </div>
    </div>
  );
}
