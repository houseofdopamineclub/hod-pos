import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bar, BarChart, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { getOperationalNightStr } from "@/lib/utils-pos";
import {
  fetchPrivateOwnerSales,
  OwnerSalesApiError,
  type OwnerSalesNight,
  type OwnerSalesSummaryResponse,
} from "@/lib/owner-sales-private";

const C = { ink: "#000", grey: "#676767", bg: "#F4F4F0", card: "#fff", accent: "#23A094", pink: "#FF90E8" };
const SHADOW = "2px 2px 0 #000";
const PAYMENT_COLORS: Record<string, string> = {
  Cash: "#23A094", Card: "#2563EB", UPI: "#7C3AED", Prepaid: "#F59E0B",
  Swiggy: "#F97316", Zomato: "#EF4444", EazyDiner: "#4C1D95",
  Magicpin: "#EC4899", "Bill Due": "#6B7280", "Other / unallocated": "#9CA3AF",
};
type Preset = "today" | "yesterday" | "week" | "month" | "lastmonth" | "custom";
type View = "venue" | "report";

const inr = (n: number) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`;
const money = (n: number) => (n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const parse = (night: string) => { const [y, m, d] = night.split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const fmt = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
const shiftDays = (night: string, delta: number) => { const dt = parse(night); dt.setDate(dt.getDate() + delta); return fmt(dt); };
const purgeLegacyPrivateCache = () => {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith("hod.privateSales.")) localStorage.removeItem(key);
    }
  } catch { /* storage disabled */ }
};

function rangeForPreset(preset: Preset, today: string) {
  const dt = parse(today);
  if (preset === "today") return { start: today, end: today };
  if (preset === "yesterday") { const night = shiftDays(today, -1); return { start: night, end: night }; }
  if (preset === "week") return { start: shiftDays(today, -6), end: today };
  if (preset === "month") return { start: `${today.slice(0, 7)}-01`, end: today };
  if (preset === "lastmonth") {
    const end = new Date(dt.getFullYear(), dt.getMonth(), 0);
    return { start: fmt(new Date(end.getFullYear(), end.getMonth(), 1)), end: fmt(end) };
  }
  return { start: today, end: today };
}

function Tile({ label, value, sub, accent }: { label: string; value: string; sub?: string; accent?: string }) {
  return (
    <div data-testid={`metric-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 13, padding: 15, boxShadow: SHADOW }}>
      <div style={{ color: C.grey, fontSize: 10.5, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase" }}>{label}</div>
      <div style={{ fontSize: 25, fontWeight: 950, color: accent || C.ink, marginTop: 5 }}>{value}</div>
      {sub ? <div style={{ color: C.grey, fontSize: 10.5, fontWeight: 700, marginTop: 4 }}>{sub}</div> : null}
    </div>
  );
}

function Section({ title, rows }: { title: string; rows: Array<[string, string, boolean?]> }) {
  return (
    <div style={{ background: C.card, border: `2px solid ${C.ink}`, borderRadius: 13, overflow: "hidden", boxShadow: SHADOW }}>
      <div style={{ padding: "10px 13px", background: C.bg, borderBottom: `2px solid ${C.ink}`, fontSize: 11.5, fontWeight: 950, letterSpacing: 0.7, textTransform: "uppercase" }}>{title}</div>
      {rows.map(([label, value, bold]) => (
        <div key={label} data-testid={`row-${title}-${label}`.toLowerCase().replace(/[^a-z0-9]+/g, "-")}
          style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "9px 13px", borderTop: "1px solid #E5E5E0", fontSize: 13, fontWeight: bold ? 950 : 700 }}>
          <span>{label}</span><span>{value}</span>
        </div>
      ))}
    </div>
  );
}

function FourColumnTable({ title, headers, rows, total }: {
  title: string;
  headers: [string, string, string, string];
  rows: Array<[string, string, string, string]>;
  total?: [string, string, string, string];
}) {
  return (
    <div style={{ background: C.card, border: "2px solid #000", borderRadius: 13, overflowX: "auto", boxShadow: SHADOW }}>
      <div style={{ padding: "10px 13px", background: C.bg, borderBottom: "2px solid #000", fontSize: 11.5, fontWeight: 950, letterSpacing: 0.7, textTransform: "uppercase" }}>{title}</div>
      <div style={{ minWidth: 610 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1.35fr repeat(3, 1fr)", gap: 8, padding: "9px 13px", fontSize: 10.5, fontWeight: 950, color: C.grey, textTransform: "uppercase" }}>
          {headers.map((header, index) => <span key={header} style={{ textAlign: index ? "right" : "left" }}>{header}</span>)}
        </div>
        {rows.map((row) => (
          <div key={row[0]} style={{ display: "grid", gridTemplateColumns: "1.35fr repeat(3, 1fr)", gap: 8, padding: "9px 13px", borderTop: "1px solid #E5E5E0", fontSize: 12.5, fontWeight: 750 }}>
            {row.map((value, index) => <span key={`${row[0]}-${index}`} style={{ textAlign: index ? "right" : "left" }}>{value}</span>)}
          </div>
        ))}
        {total ? (
          <div style={{ display: "grid", gridTemplateColumns: "1.35fr repeat(3, 1fr)", gap: 8, padding: "10px 13px", borderTop: "2px solid #000", fontSize: 12.5, fontWeight: 950 }}>
            {total.map((value, index) => <span key={`total-${index}`} style={{ textAlign: index ? "right" : "left" }}>{value}</span>)}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function effectiveTotals(nights: OwnerSalesNight[]) {
  return nights.reduce((total, row) => {
    const hasInvoices = row.gst.invoiceCount > 0;
    total.base += hasInvoices ? row.gst.subtotal : row.venue.settledBase;
    total.discount += hasInvoices ? row.gst.discount : row.venue.settledDiscount;
    total.net += hasInvoices ? row.gst.subtotal - row.gst.discount : row.venue.settledNet;
    total.gross += hasInvoices ? row.gst.total : row.venue.settledTotal;
    total.orders += hasInvoices ? row.gst.invoiceCount : row.venue.settledOrders;
    total.sc += hasInvoices ? row.gst.sc : row.venue.settledSC;
    total.tax += hasInvoices ? row.gst.cgst + row.gst.sgst : row.venue.settledTax;
    total.food += hasInvoices ? row.gst.food : row.venue.settledFood;
    total.drink += hasInvoices ? row.gst.drink : row.venue.settledDrink;
    return total;
  }, { base: 0, discount: 0, net: 0, gross: 0, orders: 0, sc: 0, tax: 0, food: 0, drink: 0 });
}

export default function OwnerSalesPage() {
  const token = useMemo(() => {
    const value = window.location.hash.replace(/^#/, "");
    // The bearer is accepted only from the fragment, copied to component
    // memory, then removed before any later navigation/referrer can expose it.
    if (window.location.hash) window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    return value;
  }, []);
  const today = useMemo(() => getOperationalNightStr(), []);
  const [view, setView] = useState<View>("venue");
  const [preset, setPreset] = useState<Preset>("today");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [data, setData] = useState<OwnerSalesSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [cacheNote, setCacheNote] = useState("");
  const mounted = useRef(true);

  useEffect(() => {
    purgeLegacyPrivateCache();
    const robots = document.createElement("meta");
    robots.name = "robots"; robots.content = "noindex,nofollow,noarchive";
    const referrer = document.createElement("meta");
    referrer.name = "referrer"; referrer.content = "no-referrer";
    document.head.append(robots, referrer);
    document.title = "Private Owner Sales · HOD";
    return () => { mounted.current = false; robots.remove(); referrer.remove(); };
  }, []);

  const applyPreset = (next: Preset) => {
    setPreset(next);
    if (next !== "custom") {
      const range = rangeForPreset(next, today);
      setStart(range.start); setEnd(range.end);
    }
  };

  const load = async () => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) { setError("This private link is missing or invalid."); return; }
    let s = start; let e = end;
    if (s > e) { const swap = s; s = e; e = swap; setStart(s); setEnd(e); }
    setLoading(true); setError("");
    try {
      const result = await fetchPrivateOwnerSales(token, s, e);
      if (!mounted.current) return;
      setData(result);
      setCacheNote(result.nights.some((night) => night.provisional)
        ? "Current figures are provisional and refresh every 3 minutes."
        : "Verified compact summaries.");
    } catch (cause) {
      if (!mounted.current) return;
      // Fail closed on EVERY failed validation/refresh. Private summaries are
      // deliberately never persisted, so an invalid/revoked/offline bearer
      // cannot recover figures from a previous browser session.
      setData(null);
      setCacheNote("");
      purgeLegacyPrivateCache();
      if (cause instanceof OwnerSalesApiError && cause.status === 401) {
        setError("This private link has expired or been revoked.");
      }
      else if (cause instanceof OwnerSalesApiError && cause.status === 429) setError("Too many refreshes. Please wait one minute and try again.");
      else setError("Could not load owner sales right now.");
    } finally {
      if (mounted.current) setLoading(false);
    }
  };

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const latestRange = useRef({ start, end, load });
  latestRange.current = { start, end, load };
  useEffect(() => {
    const id = window.setInterval(() => {
      if (latestRange.current.end >= today) void latestRange.current.load();
    }, 180_000);
    return () => window.clearInterval(id);
  }, [today]);

  const effective = useMemo(() => effectiveTotals(data?.nights || []), [data]);
  const venue = data?.totals.venue;
  const gst = data?.totals.gst;
  const missingCount = (data?.missingNights.length || 0) + (data?.rebuildingNights.length || 0);
  const hasReadyNights = Boolean(data?.nights.length);
  useEffect(() => {
    if (missingCount === 0) return;
    const id = window.setInterval(() => { void latestRange.current.load(); }, 15_000);
    return () => window.clearInterval(id);
  }, [missingCount]);
  const payRows = gst ? Object.entries(gst.byMode).filter(([label, amount]) => label !== "Other / unallocated" && Math.abs(amount) >= 0.5) : [];
  const payAllocated = payRows.reduce((sum, [, amount]) => sum + amount, 0);
  const payOther = gst ? gst.total - payAllocated : 0;
  const chartPayments = [...payRows.map(([name, value]) => ({ name, value })), ...(Math.abs(payOther) >= 0.5 ? [{ name: "Other / unallocated", value: payOther }] : [])];
  const dailyChart = (data?.nights || []).map((night) => {
    const totals = effectiveTotals([night]);
    return { night: night.night.slice(5), Net: Math.round(totals.net), Gross: Math.round(totals.gross) };
  });
  const aggregateRows = venue ? ([
    ["zomato", "Zomato"], ["swiggy", "Swiggy"], ["eazydiner", "EazyDiner"], ["other", "Other"],
  ] as const).map(([key, label]) => ({ key, label, ...(venue.aggByPlatform?.[key] || { gross: 0, disc: 0, net: 0 }) }))
    .filter((row) => Math.abs(row.gross) >= 0.5 || Math.abs(row.net) >= 0.5 || Math.abs(row.disc) >= 0.5) : [];
  const departmentOrder = ["FOOD", "LIQUOR", "NAB", "SMOKE", "Others"] as const;
  const departmentRows = gst ? departmentOrder.map((key) => ({ key, ...(gst.dept?.[key] || { qty: 0, base: 0, net: 0 }) }))
    .filter((row) => Math.abs(row.qty) >= 0.005 || Math.abs(row.base) >= 0.005 || Math.abs(row.net) >= 0.005) : [];
  const departmentTotal = departmentRows.reduce((sum, row) => ({
    qty: sum.qty + row.qty, base: sum.base + row.base, net: sum.net + row.net,
  }), { qty: 0, base: 0, net: 0 });

  return (
    <main style={{ minHeight: "100vh", background: C.bg, padding: "16px 14px 40px", fontFamily: "Inter, ui-sans-serif, system-ui", color: C.ink }}>
      <div style={{ maxWidth: 1240, margin: "0 auto" }}>
        <header style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap", marginBottom: 14 }}>
          <div>
            <div style={{ fontSize: 21, fontWeight: 950 }}>💰 HOD — PRIVATE OWNER SALES</div>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: C.grey, marginTop: 3 }}>View-only summaries · refreshes every 3 minutes · no customer or staff details</div>
          </div>
          <span data-testid="status-private-viewer" style={{ border: "2px solid #000", borderRadius: 999, padding: "5px 10px", fontSize: 11, fontWeight: 900, background: error ? "#FFD6D6" : "#B7F4C0" }}>
            {loading ? "REFRESHING…" : error ? "CHECK LINK" : "PRIVATE · VIEW ONLY"}
          </span>
        </header>

        <nav style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          {([["venue", "VENUE SALES"], ["report", "SALES REPORT"]] as const).map(([id, label]) => (
            <button key={id} data-testid={`button-view-${id}`} onClick={() => setView(id)}
              style={{ padding: "11px 16px", border: "2px solid #000", borderRadius: 9, background: view === id ? C.pink : C.card, fontWeight: 950, cursor: "pointer", boxShadow: view === id ? SHADOW : "none" }}>
              {label}
            </button>
          ))}
        </nav>

        <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 10 }}>
          {([["today", "TODAY"], ["yesterday", "YESTERDAY"], ["week", "LAST 7 DAYS"], ["month", "THIS MONTH"], ["lastmonth", "LAST MONTH"], ["custom", "CUSTOM"]] as const).map(([id, label]) => (
            <button key={id} data-testid={`button-range-${id}`} onClick={() => applyPreset(id)}
              style={{ padding: "8px 12px", border: "2px solid #000", borderRadius: 8, background: preset === id ? C.ink : C.card, color: preset === id ? "#fff" : C.ink, fontSize: 12, fontWeight: 900, cursor: "pointer" }}>
              {label}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 15 }}>
          <input data-testid="input-range-start" type="date" max={today} value={start} onChange={(event) => { setPreset("custom"); setStart(event.target.value); }}
            style={{ padding: "9px 10px", border: "2px solid #000", borderRadius: 8, background: C.card, fontWeight: 800 }} />
          <span style={{ fontWeight: 900 }}>→</span>
          <input data-testid="input-range-end" type="date" max={today} value={end} onChange={(event) => { setPreset("custom"); setEnd(event.target.value); }}
            style={{ padding: "9px 10px", border: "2px solid #000", borderRadius: 8, background: C.card, fontWeight: 800 }} />
          <button data-testid="button-load-private-sales" disabled={loading} onClick={() => { void load(); }}
            style={{ padding: "10px 18px", border: "2px solid #000", borderRadius: 8, background: loading ? "#aaa" : C.accent, color: "#fff", fontWeight: 950, cursor: loading ? "wait" : "pointer", boxShadow: SHADOW }}>
            {loading ? "LOADING…" : "LOAD"}
          </button>
        </div>

        {cacheNote && data ? <div data-testid="status-cache-note" style={{ fontSize: 11.5, fontWeight: 800, color: C.grey, marginBottom: 10 }}>{cacheNote}</div> : null}
        {error ? <div data-testid="status-private-sales-error" style={{ padding: 12, border: "2px solid #B3261E", borderRadius: 9, background: "#FFD6D6", color: "#7A1712", fontWeight: 850, marginBottom: 14 }}>{error}</div> : null}
        {missingCount > 0 ? (
          <div data-testid="status-private-sales-rebuilding" style={{ padding: 12, border: "2px solid #B45309", borderRadius: 9, background: "#FFF4D6", color: "#78350F", fontWeight: 800, marginBottom: 14 }}>
            {missingCount} night{missingCount === 1 ? "" : "s"} still preparing and will refresh automatically. Available nights are shown; private access never falls back to raw records.
          </div>
        ) : null}

        {!data && !error ? <div style={{ border: "2px dashed #000", borderRadius: 12, padding: 36, textAlign: "center", fontWeight: 800, color: C.grey }}>Loading compact sales summaries…</div> : null}

        {data && !hasReadyNights && missingCount > 0 ? (
          <div data-testid="status-private-sales-waiting" style={{ border: "2px dashed #000", borderRadius: 12, padding: 36, textAlign: "center", fontWeight: 850, color: C.grey }}>
            Preparing this range securely… This page checks again every 15 seconds. No incorrect zero totals will be shown.
          </div>
        ) : null}

        {data && hasReadyNights && venue && gst && view === "venue" ? (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 11, marginBottom: 16 }}>
              <Tile label="Base Price" value={inr(effective.base)} />
              <Tile label="Net Sales" value={inr(effective.net)} accent={C.accent} />
              <Tile label="Gross Sales" value={inr(effective.gross)} />
              <Tile label="Total Orders" value={String(Math.round(effective.orders))} />
              <Tile label="Total Guests" value={String(Math.round(venue.guests))} />
              <Tile label="Running Orders" value={inr(venue.openGross)} sub={`${venue.openOrders} open table${venue.openOrders === 1 ? "" : "s"}`} accent="#B45309" />
              <Tile label="Cover Charges at Door" value={inr(venue.coverChargesAtDoor)} />
              <Tile label="Recharges" value={inr(venue.recharges)} />
              <Tile label="Redeemed" value={inr(venue.redeemed)} />
              <Tile label="Not Redeemed" value={inr(venue.notRedeemed)} />
              <Tile label="Paid Entry" value={inr(venue.entryCollected)} />
              <Tile label="Discount" value={inr(effective.discount)} />
              <Tile label="Service Charge" value={inr(effective.sc)} />
              <Tile label="GST" value={inr(effective.tax)} />
              <Tile label="Food Sales" value={inr(effective.food)} />
              <Tile label="Drink Sales" value={inr(effective.drink)} />
              <Tile label="NC Comp Given" value={inr(venue.ncComp + venue.ncDiscount + venue.ncWaived)} sub={`Comp ${inr(venue.ncComp)} · Waived ${inr(venue.ncWaived)} · Disc ${inr(venue.ncDiscount)}`} accent="#B45309" />
              <Tile label="NC Due" value={inr(venue.ncDue)} sub="chargeable above ₹1000" />
              <Tile label="Total Earnings" value={inr(Math.round(effective.net) + Math.round(venue.entryCollected) + Math.round(venue.notRedeemed))}
                sub={`Net ${inr(effective.net)} + Paid Entry ${inr(venue.entryCollected)} + Not Redeemed ${inr(venue.notRedeemed)}`} accent={C.accent} />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: dailyChart.length > 1 ? "minmax(280px, 1fr) minmax(360px, 1.35fr)" : "minmax(280px, 1fr)", gap: 14, marginBottom: 16 }}>
              <div style={{ background: C.card, border: "2px solid #000", borderRadius: 13, padding: 14, boxShadow: SHADOW }}>
                <div style={{ fontSize: 12, fontWeight: 950, letterSpacing: 0.6, textTransform: "uppercase" }}>Payment Methods</div>
                <div style={{ fontSize: 10.5, fontWeight: 700, color: C.grey, marginTop: 2 }}>Per-invoice payment split matching the GST report.</div>
                {chartPayments.length ? (
                  <ResponsiveContainer width="100%" height={250}>
                    <PieChart>
                      <Pie data={chartPayments} dataKey="value" nameKey="name" innerRadius={52} outerRadius={88} paddingAngle={2} stroke="#000" strokeWidth={1.5}>
                        {chartPayments.map((row) => <Cell key={row.name} fill={PAYMENT_COLORS[row.name] || "#9CA3AF"} />)}
                      </Pie>
                      <Tooltip formatter={(value: number) => inr(value)} />
                      <Legend wrapperStyle={{ fontSize: 11, fontWeight: 750 }} />
                    </PieChart>
                  </ResponsiveContainer>
                ) : <div style={{ padding: 28, textAlign: "center", color: C.grey, fontWeight: 750 }}>No settled payments in this range.</div>}
                {chartPayments.map((row) => (
                  <div key={row.name} style={{ display: "flex", justifyContent: "space-between", padding: "7px 2px", borderTop: "1px solid #E5E5E0", fontSize: 12.5, fontWeight: 800 }}>
                    <span><i style={{ display: "inline-block", width: 10, height: 10, border: "1px solid #000", background: PAYMENT_COLORS[row.name] || "#9CA3AF", marginRight: 7 }} />{row.name}</span>
                    <span>{inr(row.value)}</span>
                  </div>
                ))}
                <div style={{ display: "flex", justifyContent: "space-between", padding: "9px 2px", borderTop: "2px solid #000", fontSize: 12.5, fontWeight: 950 }}>
                  <span>Total = Gross Sales</span><span style={{ color: C.accent }}>{inr(gst.total)}</span>
                </div>
                {venue.openOrders > 0 ? <div style={{ marginTop: 9, padding: 8, border: "2px solid #000", borderRadius: 8, background: "#FFF4D6", fontSize: 11.5, fontWeight: 800 }}>{inr(venue.openGross)} on {venue.openOrders} running tables is not included yet.</div> : null}
              </div>
              {dailyChart.length > 1 ? (
                <div style={{ background: C.card, border: "2px solid #000", borderRadius: 13, padding: 14, boxShadow: SHADOW }}>
                  <div style={{ fontSize: 12, fontWeight: 950, letterSpacing: 0.6, textTransform: "uppercase" }}>Daily Sales</div>
                  <ResponsiveContainer width="100%" height={310}>
                    <BarChart data={dailyChart}>
                      <XAxis dataKey="night" tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} tickFormatter={(value: number) => `₹${Math.round(value / 1000)}k`} />
                      <Tooltip formatter={(value: number) => inr(value)} />
                      <Legend wrapperStyle={{ fontSize: 11, fontWeight: 750 }} />
                      <Bar dataKey="Net" fill={C.accent} stroke="#000" strokeWidth={1} />
                      <Bar dataKey="Gross" fill={C.pink} stroke="#000" strokeWidth={1} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : null}
            </div>
            {aggregateRows.length ? (
              <div style={{ marginBottom: 16 }}>
                <FourColumnTable title="Aggregator Payments" headers={["Platform", "Gross (printed)", "Discount", "Net (received)"]}
                  rows={aggregateRows.map((row) => [row.label, inr(row.gross), inr(row.disc), inr(row.net)])}
                  total={["Total", inr(aggregateRows.reduce((sum, row) => sum + row.gross, 0)), inr(venue.aggregatorDiscount), inr(venue.pay.aggregator)]} />
              </div>
            ) : null}
            <div style={{ background: C.card, border: "2px solid #000", borderRadius: 12, overflowX: "auto", boxShadow: SHADOW }}>
              <table data-testid="table-private-sales-daily" style={{ width: "100%", borderCollapse: "collapse", minWidth: 720, fontSize: 12.5 }}>
                <thead><tr style={{ background: C.bg }}>{["Night", "Net", "Gross", "Orders", "Guests", "SC", "Tax", "Discount", "Recharges", "Not Redeemed", "Status"].map((head) => <th key={head} style={{ padding: 10, textAlign: head === "Night" ? "left" : "right", whiteSpace: "nowrap" }}>{head}</th>)}</tr></thead>
                <tbody>{data.nights.map((night) => {
                  const e = effectiveTotals([night]);
                  return <tr key={night.night} style={{ borderTop: "1px solid #ddd" }}>
                    <td style={{ padding: 10, fontWeight: 900 }}>{night.night}</td>
                    {[inr(e.net), inr(e.gross), String(e.orders), String(night.venue.guests), inr(e.sc), inr(e.tax), inr(e.discount), inr(night.venue.recharges), inr(night.venue.notRedeemed), night.provisional ? (night.stale ? "STALE" : "LIVE") : "VERIFIED"].map((value, index) => <td key={`${index}-${value}`} style={{ padding: 10, textAlign: "right", fontWeight: 750, whiteSpace: "nowrap" }}>{value}</td>)}
                  </tr>;
                })}</tbody>
              </table>
            </div>
          </>
        ) : null}

        {data && hasReadyNights && venue && gst && view === "report" ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 14 }}>
            <div style={{ display: "grid", gap: 14, alignContent: "start" }}>
              <Section title="Sales" rows={[
                ["Order Count", String(gst.invoiceCount)],
                ["Guest Count", String(Math.round(venue.settledGuests))],
                ["Base Price", money(gst.subtotal)],
                ["Discount", money(gst.discount)],
                ["Net Sales", money(gst.subtotal - gst.discount)],
                ["Service Charge", money(gst.sc)],
                ["Tax", money(gst.cgst + gst.sgst)],
                ["Round Off", money(gst.roundOff)],
                ["Total", money(gst.total), true],
                ["Tips", money(0)],
                ["Average Per Cover", venue.settledGuests ? money(gst.total / venue.settledGuests) : "—"],
              ]} />
              <Section title="Taxes" rows={[
                ["CGST - F&B", money(gst.cgst)],
                ["SGST - F&B", money(gst.sgst)],
                ["Total", money(gst.cgst + gst.sgst), true],
              ]} />
              <Section title="Discount Summary" rows={[
                ["Check Discount", money(0)],
                ["Item Discount", money(0)],
                ["Open Discount", money(gst.discount)],
                ["Total", money(gst.discount), true],
              ]} />
            </div>
            <div style={{ display: "grid", gap: 14, alignContent: "start" }}>
              <Section title="Payment Summary" rows={[
                ...payRows.map(([label, value]) => [label, money(value)] as [string, string]),
                ...(Math.abs(payOther) >= 0.5 ? [["Other / unallocated", money(payOther)] as [string, string]] : []),
                ["Total", money(gst.total), true],
              ]} />
              <Section title="Service Summary" rows={[
                ["Table · Orders", String(gst.invoiceCount)],
                ["Table · Total", money(gst.total)],
                ["Total", money(gst.total), true],
              ]} />
              <FourColumnTable title="Department Summary" headers={["Label", "Quantity", "Base Price", "Net Sales"]}
                rows={departmentRows.map((row) => [row.key, String(row.qty), money(row.base), money(row.net)])}
                total={["Total", String(departmentTotal.qty), money(departmentTotal.base), money(departmentTotal.net)]} />
            </div>
          </div>
        ) : null}
      </div>
    </main>
  );
}