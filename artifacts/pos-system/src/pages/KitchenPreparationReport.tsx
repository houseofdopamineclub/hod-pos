import { useEffect, useMemo, useState } from "react";
import { fetchKitchenPreparationKDSItems } from "@/lib/kitchen-preparation-data";
import type { HodKDSItem } from "@/lib/firestore-hod";
import { getOperationalNightStr } from "@/lib/utils-pos";
import {
  computeKitchenPreparationReport,
  summarizeKitchenPreparationRows,
  type KitchenPreparationReportRow,
} from "@/lib/kitchen-preparation-report";
import { buildKitchenPreparationXlsx } from "@/lib/kitchen-preparation-xlsx";

type StatusFilter = "all" | "completed" | "pending" | "voided" | "excluded";
type DelayFilter =
  | "all"
  | "delay-15-20"
  | "delay-over-20"
  | "not-delayed"
  | "pending-overdue"
  | "pending-current"
  | "excluded";

const inputStyle: React.CSSProperties = {
  background: "#fff",
  color: "#000",
  border: "2px solid #000",
  borderRadius: 6,
  padding: "8px 9px",
  fontWeight: 700,
  minHeight: 38,
};

const cardStyle: React.CSSProperties = {
  background: "#fff",
  border: "2px solid #000",
  borderRadius: 8,
  padding: "12px 14px",
  boxShadow: "3px 3px 0 #000",
};

function dateDistanceInclusive(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return NaN;
  return Math.floor((end - start) / (24 * 60 * 60 * 1000)) + 1;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error || "Server read failed.");
}

function isCompletedRow(row: KitchenPreparationReportRow): boolean {
  return row.status === "ready" || row.status === "picked_up";
}

export default function KitchenPreparationReport() {
  const initialNight = getOperationalNightStr();
  const [fromDate, setFromDate] = useState(initialNight);
  const [toDate, setToDate] = useState(initialNight);
  const [items, setItems] = useState<HodKDSItem[]>([]);
  const [loadedRange, setLoadedRange] = useState<{ from: string; to: string } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [station, setStation] = useState("all");
  const [floor, setFloor] = useState("all");
  const [captain, setCaptain] = useState("all");
  const [chef, setChef] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [delay, setDelay] = useState<DelayFilter>("all");

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadReport = async () => {
    const days = dateDistanceInclusive(fromDate, toDate);
    if (!Number.isInteger(days) || days < 1 || days > 31) {
      setError("Choose a valid operational-night range of 1–31 days.");
      setLoadedRange(null);
      setItems([]);
      return;
    }
    setLoading(true);
    setError("");
    setLoadedRange(null);
    setItems([]);
    try {
      const rows = await fetchKitchenPreparationKDSItems(fromDate, toDate);
      setItems(rows);
      setLoadedRange({ from: fromDate, to: toDate });
    } catch (e) {
      // An export must never claim to be complete after a server read error.
      setItems([]);
      setError(`Server read failed — export blocked: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadReport();
    // The default report loads once. Date changes are intentionally explicit
    // via LOAD REPORT so a partially typed range cannot trigger reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const report = useMemo(
    () => computeKitchenPreparationReport(items, nowMs),
    [items, nowMs],
  );

  const options = useMemo(() => {
    const unique = (values: string[]) =>
      Array.from(new Set(values.filter((value) => value && value !== "—"))).sort((a, b) => a.localeCompare(b));
    return {
      stations: unique(report.rows.map((row) => row.station)),
      floors: unique(report.rows.map((row) => row.floor)),
      captains: unique(report.rows.map((row) => row.captain)),
      chefs: unique(report.rows.map((row) => row.chef)),
    };
  }, [report.rows]);

  const filteredRows = useMemo(() => report.rows.filter((row) => {
    const statusMatches =
      status === "all"
      || (status === "completed" && isCompletedRow(row))
      || (status === "pending" && row.status === "pending")
      || (status === "voided" && row.status === "voided")
      || (status === "excluded" && row.metricState !== "completed" && row.metricState !== "pending");
    const delayMatches = delay === "all" || row.delayKey === delay;
    return statusMatches
      && delayMatches
      && (station === "all" || row.station === station)
      && (floor === "all" || row.floor === floor)
      && (captain === "all" || row.captain === captain)
      && (chef === "all" || row.chef === chef);
  }), [report.rows, status, delay, station, floor, captain, chef]);

  const visibleSummary = useMemo(
    () => summarizeKitchenPreparationRows(filteredRows),
    [filteredRows],
  );

  const clearFilters = () => {
    setStation("all");
    setFloor("all");
    setCaptain("all");
    setChef("all");
    setStatus("all");
    setDelay("all");
  };

  const exportWorkbook = () => {
    if (!loadedRange || error || loading) return;
    const bytes = buildKitchenPreparationXlsx({
      fromDate: loadedRange.from,
      toDate: loadedRange.to,
      generatedAt: new Date().toISOString(),
      rows: filteredRows,
      summary: visibleSummary,
    });
    // Copy into a plain ArrayBuffer: TS's Uint8Array is ArrayBufferLike in
    // newer DOM typings, while Blob intentionally rejects SharedArrayBuffer.
    const blobBuffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(blobBuffer).set(bytes);
    const blob = new Blob([blobBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `kitchen-preparation-${loadedRange.from}-to-${loadedRange.to}.xlsx`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const metricCards = [
    { label: "Delayed dish quantity (SUM)", value: visibleSummary.delayedDishQty, sub: "e.g. 3 + 2 = 5 dishes · ≥15 min", color: "#FF90E8" },
    { label: "Delayed line rows", value: visibleSummary.delayedRows, sub: "KDS item-row count, not dish sum · ≥15 min", color: "#F2C744" },
    { label: "Completed dish quantity (SUM)", value: visibleSummary.completedQty, sub: "valid ready / picked up quantities", color: "#B7F7E8" },
    { label: "Pending overdue quantity", value: visibleSummary.pendingOverdueQty, sub: "current pending quantity · ≥15 min", color: "#FFB4A8" },
  ];

  return (
    <div style={{ color: "#000" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div>
          <h2 style={{ fontSize: 22, fontWeight: 950, letterSpacing: 0.5, margin: 0 }}>🍳 KITCHEN PREPARATION REPORT</h2>
          <div style={{ fontSize: 12, fontWeight: 700, color: "#555", marginTop: 4 }}>
            Operational nights are 07:00–07:00 IST · food KDS rows only · server read, every page
          </div>
        </div>
        <button
          onClick={exportWorkbook}
          disabled={!loadedRange || !!error || loading}
          style={{
            ...inputStyle,
            background: !loadedRange || !!error || loading ? "#ccc" : "#23A094",
            color: !loadedRange || !!error || loading ? "#555" : "#fff",
            cursor: !loadedRange || !!error || loading ? "not-allowed" : "pointer",
            boxShadow: "3px 3px 0 #000",
            padding: "9px 14px",
          }}
          title={error ? "Server read failed; reload before exporting." : "Download a real Excel workbook"}
        >
          ⬇ Download Excel (.xlsx)
        </button>
      </div>

      <section style={{ ...cardStyle, boxShadow: "none", marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "end", gap: 10, flexWrap: "wrap" }}>
          <label style={{ display: "grid", gap: 4, fontSize: 11, fontWeight: 900, textTransform: "uppercase" }}>
            From operational night
            <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: 11, fontWeight: 900, textTransform: "uppercase" }}>
            To operational night
            <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} style={inputStyle} />
          </label>
          <button
            onClick={() => void loadReport()}
            disabled={loading}
            style={{ ...inputStyle, background: loading ? "#ccc" : "#000", color: "#fff", cursor: loading ? "wait" : "pointer" }}
          >
            {loading ? "Reading server…" : "Load report"}
          </button>
          <div style={{ fontSize: 11, fontWeight: 800, color: "#555", maxWidth: 470 }}>
            Max 31 operational nights. Date range uses the existing 7am boundary, not calendar-midnight shifts.
          </div>
        </div>
        {error && (
          <div style={{ marginTop: 12, padding: "10px 12px", background: "#FFE0DB", border: "2px solid #DC341E", fontWeight: 900 }}>
            ⚠ {error}
          </div>
        )}
        {loadedRange && !error && (
          <div style={{ marginTop: 10, fontSize: 11, fontWeight: 800, color: "#16796D" }}>
            ✓ Complete server read: {items.length} food KDS row{items.length === 1 ? "" : "s"} · {loadedRange.from} → {loadedRange.to}
          </div>
        )}
      </section>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))", gap: 10, marginBottom: 14 }}>
        {metricCards.map((card) => (
          <div key={card.label} style={{ ...cardStyle, background: card.color }}>
            <div style={{ fontSize: 11, fontWeight: 950, textTransform: "uppercase", letterSpacing: 0.5 }}>{card.label}</div>
            <div style={{ fontSize: 34, fontWeight: 950, lineHeight: 1.1, marginTop: 5 }}>{card.value}</div>
            <div style={{ fontSize: 11, fontWeight: 800, marginTop: 4 }}>{card.sub}</div>
          </div>
        ))}
      </div>

      <div style={{ ...cardStyle, boxShadow: "none", marginBottom: 14 }}>
        <div style={{ fontSize: 11, fontWeight: 950, textTransform: "uppercase", marginBottom: 8 }}>Filters</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <label style={{ display: "grid", gap: 3, fontSize: 10, fontWeight: 900 }}>
            Station
            <select aria-label="Filter by station" value={station} onChange={(e) => setStation(e.target.value)} style={inputStyle}>
              <option value="all">All stations</option>
              {options.stations.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label style={{ display: "grid", gap: 3, fontSize: 10, fontWeight: 900 }}>
            Floor
            <select aria-label="Filter by floor" value={floor} onChange={(e) => setFloor(e.target.value)} style={inputStyle}>
              <option value="all">All floors</option>
              {options.floors.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label style={{ display: "grid", gap: 3, fontSize: 10, fontWeight: 900 }}>
            Captain / staff
            <select aria-label="Filter by captain or staff" value={captain} onChange={(e) => setCaptain(e.target.value)} style={inputStyle}>
              <option value="all">All captains / staff</option>
              {options.captains.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label style={{ display: "grid", gap: 3, fontSize: 10, fontWeight: 900 }}>
            Chef
            <select aria-label="Filter by chef" value={chef} onChange={(e) => setChef(e.target.value)} style={inputStyle}>
              <option value="all">All chefs</option>
              {options.chefs.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label style={{ display: "grid", gap: 3, fontSize: 10, fontWeight: 900 }}>
            Status
            <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)} style={inputStyle}>
              <option value="all">All statuses</option>
              <option value="completed">Completed (ready / picked up)</option>
              <option value="pending">Pending</option>
              <option value="voided">Voided</option>
              <option value="excluded">Excluded / invalid</option>
            </select>
          </label>
          <label style={{ display: "grid", gap: 3, fontSize: 10, fontWeight: 900 }}>
            Delay band
            <select aria-label="Filter by delay band" value={delay} onChange={(e) => setDelay(e.target.value as DelayFilter)} style={inputStyle}>
              <option value="all">All delay bands</option>
              <option value="delay-15-20">Delayed 15–20 min</option>
              <option value="delay-over-20">Delayed &gt;20 min</option>
              <option value="not-delayed">Completed &lt;15 min</option>
              <option value="pending-overdue">Pending overdue (≥15 min)</option>
              <option value="pending-current">Pending &lt;15 min</option>
              <option value="excluded">Excluded (invalid / void / bulk clear)</option>
            </select>
          </label>
          <button onClick={clearFilters} style={{ ...inputStyle, background: "#fff", cursor: "pointer" }}>Clear filters</button>
        </div>
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 10, fontSize: 11, fontWeight: 800, color: "#555" }}>
          <span>15–20 min: exact inclusive boundary</span>
          <span>&gt;20 min: strictly above 20:00.000</span>
          <span>Showing {filteredRows.length} of {report.rows.length} KDS line rows</span>
          <span>Excluded: {visibleSummary.invalidRows} invalid · {visibleSummary.voidedRows} voided · {visibleSummary.bulkClearRows} bulk clear</span>
        </div>
      </div>

      <div style={{ overflowX: "auto", background: "#fff", border: "2px solid #000", borderRadius: 8 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1320, fontSize: 12 }}>
          <thead>
            <tr style={{ background: "#000", color: "#fff", textAlign: "left" }}>
              {["Service date", "Floor", "Station", "Captain / staff", "Table", "KOT ID", "Item", "Qty", "KOT timestamp (IST)", "Bump timestamp (IST)", "Duration", "Chef", "Status", "Delay band"].map((header) => (
                <th key={header} style={{ padding: "9px 8px", whiteSpace: "nowrap" }}>{header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filteredRows.map((row) => (
              <tr key={row.id} style={{ borderTop: "1px solid #ccc", background: row.metricState === "completed" && row.delayKey !== "not-delayed" ? "#FFF4D6" : "#fff" }}>
                <td style={{ padding: "8px" }}>{row.serviceDate}</td>
                <td style={{ padding: "8px" }}>{row.floor}</td>
                <td style={{ padding: "8px" }}>{row.station}</td>
                <td style={{ padding: "8px" }}>{row.captain}</td>
                <td style={{ padding: "8px", fontWeight: 900 }}>{row.table}</td>
                <td style={{ padding: "8px", fontFamily: "monospace" }}>{row.kotId}</td>
                <td style={{ padding: "8px", fontWeight: 800 }}>{row.item}</td>
                <td style={{ padding: "8px", fontWeight: 900, textAlign: "right" }}>{row.quantity}</td>
                <td style={{ padding: "8px", whiteSpace: "nowrap" }}>{row.kotTimestampIST}</td>
                <td style={{ padding: "8px", whiteSpace: "nowrap" }}>{row.bumpTimestampIST}</td>
                <td style={{ padding: "8px", whiteSpace: "nowrap", fontFamily: "monospace" }}>{row.durationMs === null ? "—" : `${Math.floor(row.durationMs / 60000)}m ${String(Math.floor((row.durationMs % 60000) / 1000)).padStart(2, "0")}.${String(row.durationMs % 1000).padStart(3, "0")}s`}</td>
                <td style={{ padding: "8px" }}>{row.chef}</td>
                <td style={{ padding: "8px", whiteSpace: "nowrap" }}>{row.statusLabel}</td>
                <td style={{ padding: "8px", fontWeight: row.delayKey === "excluded" ? 800 : 900, whiteSpace: "nowrap" }}>{row.delayBand}</td>
              </tr>
            ))}
            {!loading && filteredRows.length === 0 && (
              <tr><td colSpan={14} style={{ padding: 36, textAlign: "center", fontWeight: 800, color: "#555" }}>{error ? "No report loaded." : "No KDS food rows match this view."}</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div style={{ marginTop: 12, fontSize: 11, lineHeight: 1.5, fontWeight: 700, color: "#555" }}>
        Note: this is a preparation report, not a historical audit. Recall cannot recover previous bump times, so the report only uses timestamps currently stored on each KDS row. Rows marked <b>Bulk clear</b> are excluded from completed/delay metrics.
      </div>
    </div>
  );
}
