// 🆕 2026-07-17 (owner: MENU LOG) — Boss Mode tab listing every menu change
// from posAuditLog: publishes (with the per-item diff), price/discount sets,
// OOS toggles, kitchen routing. Read-only, on-demand (one fetch per LOAD —
// no standing listener cost), date-range filtered, CSV export.
import { useEffect, useMemo, useState } from "react";
import { collection, getDocs, orderBy, query, Timestamp, where } from "firebase/firestore";
import { db } from "@/lib/firebase";

const INK = "#000";
const PINK = "#FF90E8";

// Menu-related posAuditLog actions (client-side filter — the collection has
// no composite index on action+timestamp, and volume per range is tiny).
const isMenuAction = (a: string) => a.startsWith("menu_") || a.startsWith("venue_menu");

type Row = {
  id: string;
  at: number;
  action: string;
  staffName: string;
  staffRole: string;
  details: Record<string, unknown>;
};

const ACTION_LABELS: Record<string, string> = {
  venue_menu_published: "📢 MENU PUBLISHED",
  menu_discount_set: "💰 DISCOUNT SET",
  menu_out_of_stock: "🚫 OUT OF STOCK",
  menu_back_in_stock: "✅ BACK IN STOCK",
  menu_route_rooftop_kitchen: "🏙 → ROOFTOP KITCHEN",
  menu_route_main_kitchen: "🍳 → MAIN KITCHEN",
};

function fmtWhen(ms: number): string {
  return new Date(ms).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function detailSummary(r: Row): string {
  const d = r.details || {};
  if (r.action === "venue_menu_published") {
    const n = Number(d.changeCount ?? -1);
    const base = `${d.tabId || "?"} tab · ${d.itemCount ?? "?"} items`;
    if (n === 0) return `${base} · no item changes`;
    if (n > 0) return `${base} · ${n} change${n > 1 ? "s" : ""}${d.changesTruncated ? " (list truncated)" : ""}`;
    return base; // legacy rows without a diff
  }
  if (r.action === "menu_discount_set") {
    return `${d.discountPercent ?? "?"}%${d.bulk ? " · BULK (all items)" : ` · ${d.itemName || "?"}`}${d.reason ? ` · "${d.reason}"` : ""}`;
  }
  return String(d.itemName || "") || JSON.stringify(d).slice(0, 90);
}

export default function MenuLogTab() {
  const todayStr = new Date().toLocaleDateString("en-CA");
  const [from, setFrom] = useState(() => {
    const t = new Date(); t.setDate(t.getDate() - 7);
    return t.toLocaleDateString("en-CA");
  });
  const [to, setTo] = useState(todayStr);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const load = async () => {
    setLoading(true); setError("");
    try {
      const startMs = new Date(`${from}T00:00:00`).getTime();
      const endMs = new Date(`${to}T23:59:59.999`).getTime();
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) throw new Error("Bad date range");
      const q = query(
        collection(db, "posAuditLog"),
        where("timestamp", ">=", Timestamp.fromMillis(startMs)),
        where("timestamp", "<=", Timestamp.fromMillis(endMs)),
        orderBy("timestamp", "desc"),
      );
      const snap = await getDocs(q);
      const out: Row[] = [];
      snap.docs.forEach((d) => {
        const x = d.data() as Record<string, any>;
        const action = String(x.action || "");
        if (!isMenuAction(action)) return;
        out.push({
          id: d.id,
          at: x.timestamp?.toMillis?.() || 0,
          action,
          staffName: String(x.staffName || "?"),
          staffRole: String(x.staffRole || ""),
          details: (x.details || {}) as Record<string, unknown>,
        });
      });
      setRows(out);
      setExpanded(new Set());
    } catch (e: any) {
      setError(e?.message || String(e));
      setRows([]);
    }
    setLoading(false);
  };

  // Auto-load once on mount (last 7 days).
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    rows.forEach((r) => { c[r.action] = (c[r.action] || 0) + 1; });
    return c;
  }, [rows]);

  const downloadCsv = () => {
    const esc = (s: unknown) => `"${String(s ?? "").replace(/"/g, '""')}"`;
    const lines = ["When,Action,Staff,Role,Summary,Changes"];
    rows.forEach((r) => {
      const changes = Array.isArray(r.details.changes) ? (r.details.changes as string[]).join(" | ") : "";
      lines.push([esc(fmtWhen(r.at)), esc(ACTION_LABELS[r.action] || r.action), esc(r.staffName), esc(r.staffRole), esc(detailSummary(r)), esc(changes)].join(","));
    });
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `menu-log-${from}-to-${to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const btn: React.CSSProperties = { padding: "10px 16px", borderRadius: 10, border: `2px solid ${INK}`, background: "#fff", color: INK, fontWeight: 900, fontSize: 13, cursor: "pointer", letterSpacing: 0.4 };

  return (
    <div style={{ maxWidth: 980 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ fontWeight: 900, fontSize: 16 }}>📖 MENU LOG</div>
        <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)}
          style={{ padding: "8px 10px", border: `2px solid ${INK}`, borderRadius: 10, fontWeight: 700 }} />
        <span style={{ fontWeight: 900 }}>→</span>
        <input type="date" value={to} min={from} max={todayStr} onChange={(e) => setTo(e.target.value)}
          style={{ padding: "8px 10px", border: `2px solid ${INK}`, borderRadius: 10, fontWeight: 700 }} />
        <button style={{ ...btn, background: PINK }} disabled={loading} onClick={load}>{loading ? "LOADING…" : "LOAD"}</button>
        <button style={btn} disabled={rows.length === 0} onClick={downloadCsv}>⬇ CSV</button>
      </div>
      {error && (
        <div style={{ border: "2px solid #E11900", background: "#FFF0EE", color: "#E11900", borderRadius: 10, padding: "10px 14px", fontWeight: 800, marginBottom: 12 }}>
          ❌ Couldn't load the menu log: {error}
        </div>
      )}
      {!error && !loading && (
        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 12, opacity: 0.75 }}>
          {rows.length === 0
            ? "No menu changes in this range."
            : `${rows.length} menu change${rows.length > 1 ? "s" : ""} · ` +
              Object.entries(counts).map(([a, n]) => `${(ACTION_LABELS[a] || a).replace(/^[^ ]+ /, "")}: ${n}`).join(" · ")}
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {rows.map((r) => {
          const changes = Array.isArray(r.details.changes) ? (r.details.changes as string[]) : [];
          const isOpen = expanded.has(r.id);
          return (
            <div key={r.id} style={{ border: `2px solid ${INK}`, borderRadius: 12, background: "#fff", padding: "10px 14px" }}>
              <div
                style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap", cursor: changes.length > 0 ? "pointer" : "default" }}
                onClick={() => {
                  if (changes.length === 0) return;
                  setExpanded((prev) => { const n = new Set(prev); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; });
                }}
              >
                <span style={{ fontWeight: 900, fontSize: 13 }}>{ACTION_LABELS[r.action] || r.action}</span>
                <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.7 }}>{fmtWhen(r.at)}</span>
                <span style={{ fontSize: 12, fontWeight: 800 }}>{r.staffName}{r.staffRole ? ` · ${r.staffRole}` : ""}</span>
                <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.85 }}>{detailSummary(r)}</span>
                {changes.length > 0 && (
                  <span style={{ fontSize: 12, fontWeight: 900, color: "#B4008D" }}>{isOpen ? "▲ hide" : `▼ ${changes.length} item change${changes.length > 1 ? "s" : ""}`}</span>
                )}
              </div>
              {isOpen && changes.length > 0 && (
                <div style={{ marginTop: 8, borderTop: `2px solid ${INK}`, paddingTop: 8, display: "flex", flexDirection: "column", gap: 3 }}>
                  {changes.map((c, i) => (
                    <div key={i} style={{ fontSize: 12, fontWeight: 700, fontFamily: "ui-monospace, monospace" }}>{c}</div>
                  ))}
                  {r.details.changesTruncated ? <div style={{ fontSize: 11, fontWeight: 800, opacity: 0.6 }}>…list truncated at 60 entries</div> : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
