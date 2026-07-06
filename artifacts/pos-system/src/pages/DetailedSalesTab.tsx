// ─────────────────────────────────────────────────────────────────────────
//  📊 DETAILED SALES  —  Boss Mode Digitory "Live Dashboard" replica
// ─────────────────────────────────────────────────────────────────────────
//  Khushi (2026-07-03): exact copy of the Digitory Live Dashboard layout —
//  CLOSED / RUNNING / CONSOLIDATED columns over CHECKS, GUEST COUNT, BASE
//  PRICE, DISCOUNT, NET SALES, CHARGE, TAX, ROUND OFF, TOTAL, TOTAL WITHOUT
//  SERVICE CHARGE, TIPS, APC, NC and VOID rows + a DEPARTMENTS block.
//
//  DATA — one-shot fetchVenueRange for the SELECTED business date (default
//  tonight; 📅 calendar picks any past night — RUNNING is tonight-only). No
//  live listeners; the owner taps 🔄 REFRESH to update — idle Boss pays ZERO
//  reads:
//   • CLOSED       = buildSalesTickets (settled bills — the SAME rows the
//                    Sales Report CSV / Account Summary use, to the rupee).
//   • RUNNING      = buildRunningTickets (open tables + never-printed bar
//                    tabs, SC/GST estimated from items like the dashboard).
//   • CONSOLIDATED = closed ∪ running through the SAME buildAccountSummary.
//   • NC           = billDue docs with activity tonight (comp/billdue/owner).
//   • VOIDS        = voidLog (bill/items/round voids) + whole bar-bill voids.
//  TIPS is always 0.00 — HOD does not capture tips as a tender.
//  Fail-open everywhere; Gumroad theme.
// ─────────────────────────────────────────────────────────────────────────
import React, { useEffect, useMemo, useRef, useState } from "react";
import { getOperationalNightStr } from "@/lib/utils-pos";
import { useEffectiveMenu } from "@/lib/use-effective-menu";
import {
  fetchVenueRange, buildSalesTickets, buildRunningTickets, buildAccountSummary,
  type AccountSummary, type SalesTicketRow,
} from "@/lib/venue-sales";

// ── Gumroad theme tokens (match SalesTab / AdminPage) ──
const SHADOW_SM = "2px 2px 0px #000";
const SHADOW_MD = "4px 4px 0px #000";
const NUM_FONT = "'Space Grotesk', sans-serif";

const num = (v: unknown): number => { const n = Number(v); return isFinite(n) ? n : 0; };
const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface CountAmt { checks: number; amount: number; }

export default function DetailedSalesTab() {
  const MENU_ITEMS = useEffectiveMenu();
  const foodNames = useMemo(
    () => new Set((MENU_ITEMS as Array<{ group?: string; name?: string }>)
      .filter((m) => m.group === "food")
      .map((m) => String(m.name || "").toLowerCase().replace(/\s+/g, " ").trim())),
    [MENU_ITEMS],
  );

  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [night, setNight] = useState(() => getOperationalNightStr());
  const [asOf, setAsOf] = useState("");
  const [closed, setClosed] = useState<AccountSummary | null>(null);
  const [running, setRunning] = useState<AccountSummary | null>(null);
  const [cons, setCons] = useState<AccountSummary | null>(null);
  const [nc, setNc] = useState<CountAmt>({ checks: 0, amount: 0 });
  const [voids, setVoids] = useState<CountAmt>({ checks: 0, amount: 0 });
  // 🆕 calendar — null = live "tonight" mode; a date string = history mode.
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const autoLoaded = useRef(false);

  // 🆕 2026-07-07 (Khushi) — calendar: pass a target night to view ANY past
  // date. No target = tonight (recomputed at tap time — the tab may stay open
  // across the 7AM rollover).
  const load = async (target?: string) => {
    if (loading) return;
    autoLoaded.current = true;
    setLoading(true); setErr("");
    try {
      const tonight = getOperationalNightStr();
      const n = target || tonight;
      const isTonight = n === tonight;
      setNight(n);
      const raw = await fetchVenueRange(n, n);
      const closedT: SalesTicketRow[] = buildSalesTickets(raw).filter((t) => !t.night || t.night === n);
      // RUNNING only makes sense for TONIGHT — a past night has no open tables.
      const runningT: SalesTicketRow[] = isTonight
        ? buildRunningTickets(raw).filter((t) => !t.night || t.night === n)
        : [];
      setClosed(buildAccountSummary(closedT, foodNames));
      setRunning(isTonight ? buildAccountSummary(runningT, foodNames) : null);
      setCons(buildAccountSummary([...closedT, ...runningT], foodNames));

      // ── NC checks/amount TONIGHT (comp + bill-due + owner tabs) ──
      let ncChecks = 0, ncAmount = 0;
      for (const d of raw.nc) {
        if (String((d as { status?: string }).status || "") === "voided") continue;
        const rounds = (d as { rounds?: Array<{ night?: string; total?: number; items?: Array<{ p?: number; qty?: number }> }> }).rounds;
        if (rounds && rounds.length) {
          // persistent cross-day tab — count only rounds punched TONIGHT
          const tonight = rounds.filter((rd) => rd && rd.night === n);
          if (tonight.length === 0) continue;
          ncChecks += 1;
          for (const rd of tonight) {
            ncAmount += num(rd.total) ||
              (rd.items || []).reduce((s, it) => s + num(it.p) * (num(it.qty) || 1), 0);
          }
        } else {
          if (String((d as { operationalNight?: string }).operationalNight || "") !== n) continue;
          ncChecks += 1;
          // single-shot comp/owner docs — use the PERSISTED grand total so the
          // NC row mixes one money definition (comp totalBill = item value +
          // tax on the >₹1000 overage; owner totalBill = item price, no tax);
          // legacy rows without totalBill fall back to amountDue, then items.
          const dd = d as { totalBill?: number | null; amountDue?: number; items?: Array<{ p?: number; qty?: number }> };
          ncAmount += num(dd.totalBill) || num(dd.amountDue) ||
            (dd.items || []).reduce((s, it) => s + num(it.p) * (num(it.qty) || 1), 0);
        }
      }
      setNc({ checks: ncChecks, amount: Math.round(ncAmount * 100) / 100 });

      // ── VOID checks/amount TONIGHT (bill / items / round voids) ──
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

  // Auto-load once the menu is ready (food/liquor split needs it); 1.2s
  // fallback fires even if the menu never populates. Mirrors SalesTab.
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

  // ── main table rows ──
  const int = (v: number) => String(Math.round(v));
  type Col = AccountSummary | null;
  const cell = (s: Col, f: (a: AccountSummary) => string) => (s ? f(s) : "—");
  const mainRows: Array<{ label: string; bold?: boolean; shade?: boolean; c: string; r: string; t: string }> = (() => {
    const rows: Array<{ label: string; bold?: boolean; shade?: boolean; c: string; r: string; t: string }> = [];
    const push = (label: string, f: (a: AccountSummary) => string, opts?: { bold?: boolean; shade?: boolean }) =>
      rows.push({ label, c: cell(closed, f), r: cell(running, f), t: cell(cons, f), ...opts });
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
    // NC + VOID are tonight-wide figures — shown under CLOSED + CONSOLIDATED
    rows.push({ label: "TOTAL NC CHECKS", c: int(nc.checks), r: "—", t: int(nc.checks) });
    rows.push({ label: "TOTAL NC AMOUNT", c: money(nc.amount), r: "—", t: money(nc.amount) });
    rows.push({ label: "TOTAL VOID CHECKS", c: int(voids.checks), r: "—", t: int(voids.checks) });
    rows.push({ label: "TOTAL VOID AMOUNT", c: money(voids.amount), r: "—", t: money(voids.amount) });
    return rows;
  })();

  // ── KPI strip (consolidated, mirrors Digitory header) ──
  const kpi = cons || closed;
  const strip: Array<{ label: string; value: string; color: string; sep?: string }> = [
    { label: "BASE PRICE", value: kpi ? money(kpi.basePrice) : "—", color: "#23A094" },
    { label: "DISCOUNT", value: kpi ? money(kpi.discount) : "—", color: "#7C3AED", sep: "−" },
    { label: "CHARGE", value: kpi ? money(kpi.serviceCharge) : "—", color: "#B58900", sep: "+" },
    { label: "TAX", value: kpi ? money(kpi.tax) : "—", color: "#DC2626", sep: "+" },
    { label: "TOTAL", value: kpi ? money(kpi.total) : "—", color: "#EA580C", sep: "=" },
  ];

  // ── departments block ──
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

  return (
    <div className="max-w-5xl mx-auto flex flex-col gap-4">
      {/* header */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-3"
        style={{ background: "#fff", border: "2px solid #000", boxShadow: SHADOW_MD }}>
        <div>
          <div className="text-lg font-black">📊 DETAILED SALES — LIVE DASHBOARD</div>
          <div className="text-xs font-bold" style={{ color: "#555" }}>
            BUSINESS DATE : {night}{" "}
            {pickedDate ? (
              <span className="px-1.5 py-0.5 text-[10px] font-black"
                style={{ background: "#555", color: "#fff", border: "1px solid #000" }}>HISTORY</span>
            ) : (
              <span className="px-1.5 py-0.5 text-[10px] font-black"
                style={{ background: "#23A094", color: "#fff", border: "1px solid #000" }}>OPEN</span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {asOf && <span className="text-xs font-bold" style={{ color: "#555" }}>LAST UPDATED : {asOf}</span>}
          {/* 🆕 calendar — pick any past business date */}
          <input
            type="date"
            value={pickedDate || night}
            max={getOperationalNightStr()}
            disabled={loading}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return;
              if (v === getOperationalNightStr()) { setPickedDate(null); void load(); }
              else { setPickedDate(v); void load(v); }
            }}
            className="px-2 py-1.5 text-sm font-black"
            style={{ background: "#fff", border: "2px solid #000", boxShadow: SHADOW_SM, fontFamily: "inherit" }}
          />
          {pickedDate && (
            <button onClick={() => { setPickedDate(null); void load(); }} disabled={loading}
              className="px-3 py-1.5 text-sm font-black"
              style={{ background: loading ? "#ddd" : "#FFC900", border: "2px solid #000", boxShadow: SHADOW_SM }}>
              ↩ TODAY
            </button>
          )}
          <button onClick={() => void load(pickedDate || undefined)} disabled={loading}
            className="px-3 py-1.5 text-sm font-black"
            style={{ background: loading ? "#ddd" : "#FF90E8", border: "2px solid #000", boxShadow: SHADOW_SM }}>
            {loading ? "LOADING…" : "🔄 REFRESH"}
          </button>
        </div>
      </div>

      {err && (
        <div className="p-3 text-sm font-bold"
          style={{ background: "#FEE2E2", border: "2px solid #000", boxShadow: SHADOW_SM }}>{err}</div>
      )}

      {/* KPI strip — BASE − DISCOUNT + CHARGE + TAX = TOTAL */}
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

      {/* main CLOSED / RUNNING / CONSOLIDATED table */}
      <div style={{ background: "#fff", border: "2px solid #000", boxShadow: SHADOW_MD, overflowX: "auto" }}>
        <table className="w-full" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={{ ...th, textAlign: "left" }}></th>
              <th style={th}>CLOSED</th>
              <th style={th}>RUNNING</th>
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
                <td style={{ ...td, fontWeight: r.bold ? 900 : 500 }}>{r.r}</td>
                <td style={{ ...td, fontWeight: r.bold ? 900 : 600 }}>{r.t}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* DEPARTMENTS */}
      <div style={{ background: "#fff", border: "2px solid #000", boxShadow: SHADOW_MD, overflowX: "auto" }}>
        <table className="w-full" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={{ ...th, textAlign: "left" }} rowSpan={2}>DEPARTMENTS</th>
              <th style={{ ...th, textAlign: "center" }} colSpan={2}>CLOSED</th>
              <th style={{ ...th, textAlign: "center", borderLeft: "2px solid #000" }} colSpan={2}>RUNNING</th>
              <th style={{ ...th, textAlign: "center", borderLeft: "2px solid #000" }} colSpan={2}>CONSOLIDATED</th>
            </tr>
            <tr>
              <th style={th}>COUNT</th>
              <th style={th}>NET SALES</th>
              <th style={{ ...th, borderLeft: "2px solid #000" }}>COUNT</th>
              <th style={th}>NET SALES</th>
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
                  <td style={{ ...td, borderLeft: "2px solid #000" }}>{rD ? int(rD.qty) : "—"}</td>
                  <td style={td}>{rD ? money(rD.net) : "—"}</td>
                  <td style={{ ...td, borderLeft: "2px solid #000" }}>{tD ? int(tD.qty) : "—"}</td>
                  <td style={td}>{tD ? money(tD.net) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="text-[11px] font-bold pb-6" style={{ color: "#666" }}>
        CLOSED = settled bills (same rows as the Sales Report CSV). RUNNING = open tables + bar tabs
        not yet billed (SC/GST estimated from items — only shown for tonight; past dates have no
        running tables). CONSOLIDATED = both together. NC + VOIDS are for the selected night. TIPS is
        always 0.00 (not captured as a tender). Use the 📅 calendar to view any past business date —
        numbers refresh only when you pick a date or tap 🔄 REFRESH, nothing auto-polls.
      </div>
    </div>
  );
}
