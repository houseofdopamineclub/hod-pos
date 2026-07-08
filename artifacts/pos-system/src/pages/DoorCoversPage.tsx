import { useState, useEffect, useCallback } from "react";
import { Link } from "wouter";
import { ArrowLeft, Download, RefreshCw } from "lucide-react";
import { fetchCoversForRange, type HodCover } from "@/lib/firestore-hod";
import { getOperationalNightStr } from "@/lib/utils-pos";

function nightShift(base: string, days: number): string {
  const d = new Date(base + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function fmtTime(iso?: string): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString("en-IN", {
      hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata",
    });
  } catch { return "—"; }
}

function fmtDate(ymd?: string): string {
  if (!ymd) return "—";
  try {
    return new Date(ymd + "T12:00:00Z").toLocaleDateString("en-IN", {
      day: "2-digit", month: "short", year: "numeric",
    });
  } catch { return ymd; }
}

function coverAmt(c: HodCover): number {
  if ((c as any).voided) {
    const tx = [...((c as any).transactions || [])].reverse().find(
      (t: any) => String(t.type) === "void",
    ) as any;
    return Number(tx?.oldAmount) || Number(c.coverActivated) || 0;
  }
  return Number(c.coverActivated) || 0;
}

function prettyMode(c: HodCover): string {
  const pm = (c.paymentMethod || "").toLowerCase();
  if (pm === "split") {
    const s: any = (c as any).paymentSplit || {};
    const parts: string[] = [];
    if (s.cash)        parts.push(`Cash ₹${s.cash}`);
    if (s.card)        parts.push(`Card ₹${s.card}`);
    if (s.upi)         parts.push(`UPI ₹${s.upi}`);
    if (s.paid_online) parts.push(`Online ₹${s.paid_online}`);
    return parts.join(" + ") || "Split";
  }
  if (pm === "cash")        return "Cash";
  if (pm === "card")        return "Card";
  if (pm === "upi")         return "UPI";
  if (pm === "paid_online") return "Online (Prepaid)";
  return pm || "—";
}

function entryTypeLabel(c: HodCover): "Cover" | "Entry Only" {
  const et = String((c as any).entryType || "").toLowerCase();
  if (et === "entryonly" || et === "entry_only" || et === "only_entry") return "Entry Only";
  return "Cover";
}

function isVoided(c: HodCover): boolean {
  return (c as any).voided === true;
}

function voidInfo(c: HodCover): string {
  if (!isVoided(c)) return "";
  const by = String((c as any).voidedBy || "—");
  const at = fmtTime((c as any).voidedAt);
  const used = Number(c.coverUsed || 0);
  return `${used > 0 ? "FORCE VOID" : "VOIDED"} by ${by} at ${at}`;
}

export default function DoorCoversPage({ embedded = false }: { embedded?: boolean }) {
  const tonight = getOperationalNightStr();
  const [fromNight, setFromNight] = useState(tonight);
  const [toNight, setToNight] = useState(tonight);
  const [covers, setCovers] = useState<HodCover[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [downloading, setDownloading] = useState(false);

  const load = useCallback(async (from: string, to: string) => {
    setLoading(true); setError("");
    try {
      const rows = await fetchCoversForRange(from, to);
      setCovers(rows);
    } catch (e: any) { setError(e?.message || String(e)); }
    setLoading(false);
  }, []);

  useEffect(() => { load(fromNight, toNight); }, [fromNight, toNight, load]);

  const setPreset = (from: string, to: string) => { setFromNight(from); setToNight(to); };

  const displayed = covers
    .filter((c) => !c.isGuestList)
    .filter((c) => coverAmt(c) > 0 || isVoided(c))
    .filter((c) => {
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        (c.name || "").toLowerCase().includes(q) ||
        (c.phone || "").includes(q) ||
        (c.email || "").toLowerCase().includes(q) ||
        (c.ref || "").toLowerCase().includes(q) ||
        ((c as any).activatedBy || "").toLowerCase().includes(q) ||
        (c.eventTitle || "").toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      const ta = String((a as any).activatedAt || a.date || "");
      const tb = String((b as any).activatedAt || b.date || "");
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    });

  const activeCovers = displayed.filter((c) => !isVoided(c));
  const voidedCovers = displayed.filter(isVoided);
  const totalActive = activeCovers.reduce((s, c) => s + coverAmt(c), 0);
  const totalVoided = voidedCovers.reduce((s, c) => s + coverAmt(c), 0);

  const presetBtn = (label: string, from: string, to: string) => (
    <button key={label} onClick={() => setPreset(from, to)} style={{
      fontSize: 11, fontWeight: 700, padding: "4px 10px",
      border: "2px solid #000", cursor: "pointer", borderRadius: 4,
      background: fromNight === from && toNight === to ? "#000" : "#fff",
      color: fromNight === from && toNight === to ? "#fff" : "#000",
    }}>{label}</button>
  );

  const downloadCsv = async () => {
    if (downloading) return;
    const nights = Math.max(1, (new Date(toNight).getTime() - new Date(fromNight).getTime()) / 86400_000 + 1);
    if (nights > 95 && !confirm(`This is ~${Math.round(nights)} nights of data — it may take a moment. Continue?`)) return;
    setDownloading(true);
    try {
      const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const row = (cells: unknown[]) => cells.map(esc).join(",");
      const L: string[] = [];
      L.push("HOUSE OF DOPAMINE — DOOR COVERS REGISTER");
      L.push(row(["Period (operational nights)", `${fromNight} to ${toNight}`]));
      L.push(row(["Generated", new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })]));
      L.push(row(["Active covers", activeCovers.length, `Total collected ₹${totalActive.toLocaleString("en-IN")}`]));
      L.push(row(["Voided covers (excluded from sales)", voidedCovers.length, `₹${totalVoided.toLocaleString("en-IN")} voided`]));
      L.push("Note: Guestlist excluded (free entry). Voided covers are EXCLUDED from Sales and Cover Collected totals.");
      L.push("");
      L.push(row([
        "Date", "Event Name", "Time", "Entry Type",
        "Customer Name", "Email", "Phone",
        "Activated By", "Amount (₹)", "Payment Mode", "Group Size", "Void Status",
      ]));
      for (const c of displayed) {
        const activatedAt = String((c as any).activatedAt || "");
        const timeStr = activatedAt
          ? new Date(activatedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })
          : "—";
        L.push(row([
          fmtDate(c.date), c.eventTitle || "—", timeStr, entryTypeLabel(c),
          c.name || "—", c.email || "—", c.phone || "—",
          (c as any).activatedBy || "—",
          coverAmt(c), prettyMode(c),
          (c as any).groupSize || 1,
          voidInfo(c),
        ]));
      }
      if (displayed.length === 0) L.push("(no paid door cover records in this range)");
      const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `HOD_DoorCovers_${fromNight}_to_${toNight}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: any) {
      alert("Download failed: " + (e?.message || String(e)));
    } finally { setDownloading(false); }
  };

  return (
    <div style={{ color: "#000", fontFamily: "ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" }}>
      {!embedded && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
          <Link href="/" style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#000", textDecoration: "none", fontWeight: 700, border: "2px solid #000", padding: "6px 12px" }}>
            <ArrowLeft size={16} /> Back
          </Link>
          <h1 style={{ fontSize: 22, fontWeight: 900, margin: 0, color: "#000" }}>
            🚪 Door Covers
          </h1>
        </div>
      )}

      {/* Controls */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 14 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {presetBtn("Tonight", tonight, tonight)}
          {presetBtn("Yesterday", nightShift(tonight, -1), nightShift(tonight, -1))}
          {presetBtn("Last 7", nightShift(tonight, -6), tonight)}
          {presetBtn("Last 30", nightShift(tonight, -29), tonight)}
          {presetBtn("Last 90", nightShift(tonight, -89), tonight)}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, fontWeight: 700 }}>From</span>
          <input type="date" value={fromNight} onChange={(e) => setFromNight(e.target.value)}
            style={{ border: "2px solid #000", padding: "3px 6px", fontSize: 12, borderRadius: 4 }} />
          <span style={{ fontSize: 12, fontWeight: 700 }}>To</span>
          <input type="date" value={toNight} onChange={(e) => setToNight(e.target.value)}
            style={{ border: "2px solid #000", padding: "3px 6px", fontSize: 12, borderRadius: 4 }} />
        </div>
        <button onClick={() => load(fromNight, toNight)} disabled={loading}
          style={{ border: "2px solid #000", padding: "5px 10px", background: "#fff", cursor: "pointer", display: "flex", alignItems: "center", gap: 4, fontWeight: 700, fontSize: 12 }}>
          <RefreshCw size={12} /> Refresh
        </button>
        <button onClick={downloadCsv} disabled={downloading || loading}
          style={{ border: "2px solid #000", padding: "5px 12px", background: "#000", color: "#fff", cursor: "pointer", display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 12 }}>
          <Download size={12} /> {downloading ? "Downloading…" : "Download CSV"}
        </button>
      </div>

      {/* Search */}
      <input
        type="text" placeholder="Search by name, phone, email, event or door person…"
        value={search} onChange={(e) => setSearch(e.target.value)}
        style={{ width: "100%", border: "2px solid #000", padding: "7px 10px", fontSize: 13, marginBottom: 12, boxSizing: "border-box" }}
      />

      {/* Summary cards */}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ border: "2px solid #000", padding: "8px 14px", background: "#F9F9F3", minWidth: 100 }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: "#666", letterSpacing: 0.6 }}>ACTIVE COVERS</div>
          <div style={{ fontSize: 20, fontWeight: 900 }}>{activeCovers.length}</div>
        </div>
        <div style={{ border: "2px solid #000", padding: "8px 14px", background: "#F9F9F3", minWidth: 140 }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: "#666", letterSpacing: 0.6 }}>COVER COLLECTED</div>
          <div style={{ fontSize: 20, fontWeight: 900 }}>₹{totalActive.toLocaleString("en-IN")}</div>
        </div>
        {voidedCovers.length > 0 && (
          <div style={{ border: "2px solid #DC2626", padding: "8px 14px", background: "#FFF5F5", minWidth: 180 }}>
            <div style={{ fontSize: 10, fontWeight: 800, color: "#DC2626", letterSpacing: 0.6 }}>VOIDED (excluded from sales)</div>
            <div style={{ fontSize: 20, fontWeight: 900, color: "#DC2626" }}>
              {voidedCovers.length} · ₹{totalVoided.toLocaleString("en-IN")}
            </div>
          </div>
        )}
      </div>

      {error && (
        <div style={{ color: "#DC2626", fontWeight: 700, marginBottom: 12, padding: "8px 12px", background: "#FFF5F5", border: "2px solid #DC2626" }}>
          Error: {error}
        </div>
      )}
      {loading && <div style={{ color: "#666", marginBottom: 12, fontSize: 13 }}>Loading covers…</div>}

      {!loading && !error && displayed.length === 0 && (
        <div style={{ padding: 24, border: "2px dashed #000", textAlign: "center", color: "#666", fontSize: 14 }}>
          No paid door cover records found for this date range.<br />
          <span style={{ fontSize: 12 }}>Guestlist (free) is always excluded. Try widening the range.</span>
        </div>
      )}

      {displayed.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead>
              <tr style={{ background: "#000", color: "#fff" }}>
                {[
                  "Date", "Event", "Time", "Type",
                  "Name", "Email", "Phone",
                  "Activated By", "Amount", "Payment", "Group", "Void",
                ].map((h) => (
                  <th key={h} style={{
                    padding: "8px 10px", textAlign: "left", fontWeight: 800,
                    whiteSpace: "nowrap", borderRight: "1px solid #333",
                  }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {displayed.map((c, i) => {
                const voided = isVoided(c);
                const isEntry = entryTypeLabel(c) === "Entry Only";
                return (
                  <tr key={c.id || i} style={{
                    background: voided ? "#FFF0F0" : i % 2 === 0 ? "#FAFAFA" : "#fff",
                    borderBottom: "1px solid #E5E5E5",
                  }}>
                    <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>
                      {fmtDate(c.date)}
                    </td>
                    <td style={{ padding: "7px 10px", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}
                      title={c.eventTitle || ""}>
                      {c.eventTitle || <span style={{ color: "#999" }}>—</span>}
                    </td>
                    <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>
                      {fmtTime((c as any).activatedAt)}
                    </td>
                    <td style={{ padding: "7px 10px", borderRight: "1px solid #eee" }}>
                      <span style={{
                        fontSize: 10, fontWeight: 800, padding: "2px 7px", borderRadius: 3,
                        border: "1.5px solid #000",
                        background: isEntry ? "#EEF2FF" : "#F0FDF4",
                      }}>
                        {isEntry ? "ENTRY ONLY" : "COVER"}
                      </span>
                    </td>
                    <td style={{ padding: "7px 10px", fontWeight: 700, whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>
                      {c.name || "—"}
                    </td>
                    <td style={{ padding: "7px 10px", color: "#555", fontSize: 11, borderRight: "1px solid #eee" }}>
                      {c.email || <span style={{ color: "#bbb" }}>—</span>}
                    </td>
                    <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>
                      {c.phone || <span style={{ color: "#bbb" }}>—</span>}
                    </td>
                    <td style={{ padding: "7px 10px", whiteSpace: "nowrap", color: "#444", borderRight: "1px solid #eee" }}>
                      {(c as any).activatedBy || <span style={{ color: "#bbb" }}>—</span>}
                    </td>
                    <td style={{
                      padding: "7px 10px", fontWeight: 900, whiteSpace: "nowrap",
                      borderRight: "1px solid #eee",
                      color: voided ? "#DC2626" : "#000",
                      textDecoration: voided ? "line-through" : "none",
                    }}>
                      ₹{coverAmt(c).toLocaleString("en-IN")}
                    </td>
                    <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>
                      {prettyMode(c)}
                    </td>
                    <td style={{ padding: "7px 10px", textAlign: "center", borderRight: "1px solid #eee" }}>
                      {(c as any).groupSize || 1}
                    </td>
                    <td style={{ padding: "7px 10px", color: "#DC2626", fontWeight: 700, fontSize: 11, whiteSpace: "nowrap" }}>
                      {voidInfo(c)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ marginTop: 10, fontSize: 11, color: "#888" }}>
        {displayed.length} record{displayed.length !== 1 ? "s" : ""} ·{" "}
        Guestlist (free) excluded ·{" "}
        Voided covers shown in red — excluded from all sales totals
      </div>
    </div>
  );
}
