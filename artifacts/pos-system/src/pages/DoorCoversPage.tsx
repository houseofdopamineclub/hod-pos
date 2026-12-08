import { useState, useEffect, useCallback } from "react";
import { Link } from "wouter";
import { ArrowLeft, Download, RefreshCw } from "lucide-react";
import {
  fetchCoversForRange, fetchArchivedCoversForRange, fetchBookingsByRefs,
  type HodCover, type HodBooking,
} from "@/lib/firestore-hod";
import { getOperationalNightStr } from "@/lib/utils-pos";
import { centeredConfirm, centeredAlert } from "@/lib/centered-ui";

// ── Discriminated union so the table can render both row types ───────────────
type CoverRow  = { kind: "cover";  data: HodCover  };
type EntryRow  = { kind: "entry";  data: HodBooking };
type DisplayRow = CoverRow | EntryRow;

// ── Date / time helpers ──────────────────────────────────────────────────────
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

// ── Cover helpers ────────────────────────────────────────────────────────────
function coverAmt(c: HodCover): number {
  if ((c as any).voided) {
    const tx = [...((c as any).transactions || [])].reverse().find(
      (t: any) => String(t.type) === "void",
    ) as any;
    return Number(tx?.oldAmount) || Number(c.coverActivated) || 0;
  }
  return Number(c.coverActivated) || 0;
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

// ── Entry-only booking helpers ───────────────────────────────────────────────
/** The non-redeemable entry portion of an entry-only booking. */
function entryFeeAmt(b: HodBooking): number {
  const ef = Number((b as any).entryFee || 0);
  // entryFee field available → use it (excludes any optional cover wallet).
  // Fallback to total for pre-v3.336b bookings that didn't store entryFee.
  return ef > 0 ? ef : Number(b.total || 0);
}

function entryPayMode(b: HodBooking): string {
  const pid = String(b.paymentId || "");
  if (!pid) return "—";
  if (!pid.startsWith("cash_")) return "Online (Prepaid)";
  // Cash-at-door booking — look for stored paymentMethod / paymentSplit
  const pm = String((b as any).paymentMethod || "").toLowerCase();
  if (pm === "split") {
    const s: any = (b as any).paymentSplit || {};
    const parts: string[] = [];
    if (s.cash) parts.push(`Cash ₹${s.cash}`);
    if (s.card) parts.push(`Card ₹${s.card}`);
    if (s.upi)  parts.push(`UPI ₹${s.upi}`);
    return parts.join(" + ") || "Split";
  }
  if (pm === "upi")  return "UPI";
  if (pm === "card") return "Card";
  return "Cash";
}

function entryActivatedBy(b: HodBooking): string {
  return String(
    (b as any).checkedInBy || (b as any).staffName || (b as any).createdBy || "—"
  );
}

function entryMatchesSearch(b: HodBooking, q: string): boolean {
  if (!q) return true;
  return (
    (b.name || "").toLowerCase().includes(q) ||
    (b.phone || "").includes(q) ||
    (b.email || "").toLowerCase().includes(q) ||
    (b.ref || "").toLowerCase().includes(q) ||
    entryActivatedBy(b).toLowerCase().includes(q) ||
    (b.eventTitle || "").toLowerCase().includes(q)
  );
}

// ── Main component ───────────────────────────────────────────────────────────
export default function DoorCoversPage({ embedded = false }: { embedded?: boolean }) {
  const tonight = getOperationalNightStr();
  const [fromNight, setFromNight] = useState(tonight);
  const [toNight,   setToNight]   = useState(tonight);
  const [covers,       setCovers]       = useState<HodCover[]>([]);
  const [entryBookings, setEntryBookings] = useState<HodBooking[]>([]);
  const [loading,    setLoading]  = useState(false);
  const [error,      setError]    = useState("");
  const [search,     setSearch]   = useState("");
  const [downloading, setDownloading] = useState(false);

  const load = useCallback(async (from: string, to: string) => {
    setLoading(true); setError("");
    try {
      const rows = await fetchCoversForRange(from, to);
      setCovers(rows);
      // Derive entry-fee bookings from the cover docs themselves — using their
      // bookingId/ref to fetch the corresponding booking doc directly. This avoids
      // any date-field mismatch (cover stores activation date; booking stores event date).
      const refs = Array.from(
        new Set(rows.map((c) => String(c.bookingId || c.ref || "")).filter(Boolean))
      );
      const allBookings = await fetchBookingsByRefs(refs);
      // Keep only bookings that collected an entry fee (non-wallet, non-redeemable).
      const entryFeeBookings = allBookings.filter((b) => {
        const ef = Number((b as any).entryFee || 0);
        const et = String((b as any).entryType || "").toLowerCase();
        return ef > 0 || et === "entryonly" || et === "entry_only" || et === "only_entry";
      });
      setEntryBookings(entryFeeBookings);
    } catch (e: any) { setError(e?.message || String(e)); }
    setLoading(false);
  }, []);

  useEffect(() => { load(fromNight, toNight); }, [fromNight, toNight, load]);

  const setPreset = (from: string, to: string) => { setFromNight(from); setToNight(to); };

  // ── Build unified display list ─────────────────────────────────────────────
  const q = search.trim().toLowerCase();

  // Wallet covers: same filter as before (must have amount > 0 OR be voided)
  const coverRows: CoverRow[] = covers
    .filter((c) => !c.isGuestList)
    .filter((c) => coverAmt(c) > 0 || isVoided(c))
    .filter((c) => {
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
    .map((c) => ({ kind: "cover" as const, data: c }));

  // Entry-only booking rows: one row per booking, showing the entry-fee portion only.
  // Deduplicate against covers that already showed a wallet for this booking ref
  // (when entry + cover were both activated, the cover shows in coverRows; we show
  // the entry-fee portion separately here so it's visible in the report).
  const entryRows: EntryRow[] = entryBookings
    .filter((b) => entryMatchesSearch(b, q))
    .map((b) => ({ kind: "entry" as const, data: b }));

  // Sort: covers by activatedAt, entries by checkedInAt or date, merged chronologically
  const sortKey = (r: DisplayRow): string => {
    if (r.kind === "cover") {
      return String((r.data as any).activatedAt || r.data.date || "");
    }
    return String((r.data as any).checkedInAt || r.data.date || "");
  };
  const displayed: DisplayRow[] = [...coverRows, ...entryRows].sort((a, b) => {
    const ka = sortKey(a), kb = sortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  // ── Summary numbers ────────────────────────────────────────────────────────
  const activeCovers = coverRows.filter((r) => !isVoided(r.data));
  const voidedCovers = coverRows.filter((r) => isVoided(r.data));
  const totalCovers  = activeCovers.reduce((s, r) => s + coverAmt(r.data), 0);
  const totalVoided  = voidedCovers.reduce((s, r) => s + coverAmt(r.data), 0);
  const totalEntry   = entryRows.reduce((s, r) => s + entryFeeAmt(r.data), 0);

  // ── Preset buttons ─────────────────────────────────────────────────────────
  const presetBtn = (label: string, from: string, to: string) => (
    <button key={label} onClick={() => setPreset(from, to)} style={{
      fontSize: 11, fontWeight: 700, padding: "4px 10px",
      border: "2px solid #000", cursor: "pointer", borderRadius: 4,
      background: fromNight === from && toNight === to ? "#000" : "#fff",
      color: fromNight === from && toNight === to ? "#fff" : "#000",
    }}>{label}</button>
  );

  // ── CSV download ───────────────────────────────────────────────────────────
  const downloadCsv = async () => {
    if (downloading) return;
    const nights = Math.max(1, (new Date(toNight).getTime() - new Date(fromNight).getTime()) / 86400_000 + 1);
    if (nights > 95 && !(await centeredConfirm("LARGE EXPORT", `This is ~${Math.round(nights)} nights of data — it may take a moment. Continue?`, "YES", "CANCEL", true))) return;
    setDownloading(true);
    try {
      const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const row = (cells: unknown[]) => cells.map(esc).join(",");
      const L: string[] = [];
      L.push("HOUSE OF DOPAMINE — DOOR COVERS & ENTRY REGISTER");
      L.push(row(["Period (operational nights)", `${fromNight} to ${toNight}`]));
      L.push(row(["Generated", new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })]));
      L.push(row(["Active wallet covers", activeCovers.length, `Total collected ₹${totalCovers.toLocaleString("en-IN")}`]));
      L.push(row(["Entry-only fees", entryRows.length, `Total collected ₹${totalEntry.toLocaleString("en-IN")}`]));
      L.push(row(["Voided covers (excluded from sales)", voidedCovers.length, `₹${totalVoided.toLocaleString("en-IN")} voided`]));
      L.push("Note: Guestlist excluded (free entry). Entry-only amounts are NON-REDEEMABLE (door charge, not added to F&B wallet). Voided covers excluded from all sales totals.");
      L.push("");
      L.push(row([
        "Date", "Event Name", "Time", "Type",
        "Customer Name", "Email", "Phone",
        "Activated By", "Amount (₹)", "Payment Mode", "Group Size", "Void Status",
      ]));
      for (const r of displayed) {
        if (r.kind === "cover") {
          const c = r.data;
          const activatedAt = String((c as any).activatedAt || "");
          const timeStr = activatedAt
            ? new Date(activatedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })
            : "—";
          L.push(row([
            fmtDate(c.date), c.eventTitle || "—", timeStr, "COVER (redeemable wallet)",
            c.name || "—", c.email || "—", c.phone || "—",
            (c as any).activatedBy || "—",
            coverAmt(c), prettyMode(c),
            (c as any).groupSize || 1,
            voidInfo(c),
          ]));
        } else {
          const b = r.data;
          const checkedInAt = String((b as any).checkedInAt || "");
          const timeStr = checkedInAt
            ? new Date(checkedInAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })
            : "—";
          L.push(row([
            fmtDate(b.date), b.eventTitle || "—", timeStr, "ENTRY FEE (non-redeemable)",
            b.name || "—", b.email || "—", b.phone || "—",
            entryActivatedBy(b),
            entryFeeAmt(b), entryPayMode(b),
            (b as any).qty || (b as any).guests || 1,
            "",
          ]));
        }
      }
      if (displayed.length === 0) L.push("(no paid door records in this range)");
      const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `HOD_DoorCovers_${fromNight}_to_${toNight}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: any) {
      await centeredAlert("DOWNLOAD FAILED", "Download failed: " + (e?.message || String(e)), "error", true);
    } finally { setDownloading(false); }
  };

  // ── 🆕 2026-12-08 (auditor point 5) — MONTH COVER REPORT ───────────────────
  // One CSV for a whole month: a row per wallet (date, name, phone, paid, mode,
  // spent, unused), then per-day totals and the month total. Read-only.
  // Apr–5 Nov 2026 wallets the old 14-day cleanup moved to Google Sheets were
  // restored on 8 Dec 2026 into the read-only `coverArchive` collection; they
  // are merged in here (Source column says which store each row came from).
  const [month, setMonth] = useState(tonight.slice(0, 7));
  const [monthBusy, setMonthBusy] = useState(false);
  const downloadMonth = async () => {
    if (monthBusy || !/^\d{4}-\d{2}$/.test(month)) return;
    setMonthBusy(true);
    try {
      const [y, m] = month.split("-").map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const from = `${month}-01`, to = `${month}-${String(last).padStart(2, "0")}`;
      const [live, restored] = await Promise.all([fetchCoversForRange(from, to), fetchArchivedCoversForRange(from, to)]);
      const isRestored = (c: HodCover) => !!(c as { origin?: string }).origin;
      const rows = [...live, ...restored]
        // Force-voided wallets (money already spent) stay in — only untouched voids drop out.
        .filter((c) => !c.isGuestList && coverAmt(c) > 0 && (!isVoided(c) || Number(c.coverUsed || 0) > 0))
        .sort((a, b) => String(a.date || "").localeCompare(String(b.date || ""))
          || String((a as any).activatedAt || "").localeCompare(String((b as any).activatedAt || "")));
      const esc = (v: unknown) => { const t = v == null ? "" : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
      const row = (cells: unknown[]) => cells.map(esc).join(",");
      const r0 = (n: number) => Math.round(n);
      const paidOf = (c: HodCover) => coverAmt(c);
      const spentOf = (c: HodCover) => Math.max(0, Number(c.coverUsed || 0));
      const unusedOf = (c: HodCover) => isVoided(c) ? 0 : Math.max(0, Number(c.coverBalance ?? (paidOf(c) - spentOf(c))));
      const L: string[] = [];
      L.push("HOUSE OF DOPAMINE — MONTHLY COVER (WALLET) REPORT");
      L.push(row(["Month", month, "Nights", `${from} to ${to}`]));
      L.push(row(["Generated", new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })]));
      if (restored.length) L.push(row(["Note", `${restored.length} wallets restored from the old Google Sheets archive / 8 Dec 2026 repair are included (Source column). Archive rows show door cover + bar top-ups together as Paid.`]));
      L.push("Note: Paid = total loaded on the wallet (door cover + bar top-ups). Spent = used on food & drinks. Unused = balance left at expiry (2 AM). Guestlist and untouched voided wallets excluded.");
      L.push("");
      L.push(row(["Date", "Event", "Time", "Name", "Phone", "Paid (Rs)", "Mode", "Spent (Rs)", "Unused (Rs)", "Activated By", "Ref", "Source"]));
      const byDay = new Map<string, { n: number; paid: number; spent: number; unused: number }>();
      for (const c of rows) {
        const paid = paidOf(c), spent = spentOf(c), unused = unusedOf(c);
        const d = String(c.date || "");
        const agg = byDay.get(d) || { n: 0, paid: 0, spent: 0, unused: 0 };
        agg.n++; agg.paid += paid; agg.spent += spent; agg.unused += unused; byDay.set(d, agg);
        L.push(row([fmtDate(d), c.eventTitle || "", fmtTime((c as any).activatedAt), c.name || "", c.phone || "",
          r0(paid), prettyMode(c) + (isVoided(c) ? " (force-voided)" : ""), r0(spent), r0(unused), (c as any).activatedBy || "", c.ref || "",
          !isRestored(c) ? "Live database" : (c as { origin?: string }).origin === "sheets-archive" ? "Restored archive" : "Repair 8 Dec 2026"]));
      }
      if (!rows.length) L.push("(no paid wallets this month)");
      L.push("");
      L.push("DAILY TOTALS");
      L.push(row(["Date", "Wallets", "Paid (Rs)", "Spent (Rs)", "Unused (Rs)"]));
      const tot = { n: 0, paid: 0, spent: 0, unused: 0 };
      for (const [d, a] of [...byDay.entries()].sort(([x], [z]) => x.localeCompare(z))) {
        tot.n += a.n; tot.paid += a.paid; tot.spent += a.spent; tot.unused += a.unused;
        L.push(row([fmtDate(d), a.n, r0(a.paid), r0(a.spent), r0(a.unused)]));
      }
      L.push("");
      L.push(row(["MONTH TOTAL", tot.n, r0(tot.paid), r0(tot.spent), r0(tot.unused)]));
      const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `HOD_Covers_Month_${month}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: any) {
      await centeredAlert("DOWNLOAD FAILED", "Month report failed: " + (e?.message || String(e)), "error", true);
    } finally { setMonthBusy(false); }
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div style={{ color: "#000", fontFamily: "ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" }}>
      {!embedded && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
          <Link href="/" style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#000", textDecoration: "none", fontWeight: 700, border: "2px solid #000", padding: "6px 12px" }}>
            <ArrowLeft size={16} /> Back
          </Link>
          <h1 style={{ fontSize: 22, fontWeight: 900, margin: 0, color: "#000" }}>
            🚪 Door Covers &amp; Entry
          </h1>
        </div>
      )}

      {/* Controls */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 14 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {presetBtn("Tonight",   tonight,               tonight)}
          {presetBtn("Yesterday", nightShift(tonight,-1), nightShift(tonight,-1))}
          {presetBtn("Last 7",    nightShift(tonight,-6), tonight)}
          {presetBtn("Last 30",   nightShift(tonight,-29), tonight)}
          {presetBtn("Last 90",   nightShift(tonight,-89), tonight)}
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

      {/* 🆕 2026-12-08 — whole-month cover report */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 14, border: "2px solid #000", padding: "8px 10px", background: "#FFF9E6" }}>
        <span style={{ fontSize: 12, fontWeight: 900 }}>MONTH REPORT</span>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)}
          style={{ border: "2px solid #000", padding: "3px 6px", fontSize: 12, borderRadius: 4 }} />
        <button onClick={() => { void downloadMonth(); }} disabled={monthBusy} data-testid="button-download-cover-month"
          style={{ border: "2px solid #000", padding: "5px 12px", background: "#000", color: "#fff", cursor: "pointer", display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 12 }}>
          <Download size={12} /> {monthBusy ? "Building…" : "Download month (one file)"}
        </button>
        {month <= "2026-10" && <span style={{ fontSize: 11, fontWeight: 800, color: "#B3261E" }}>⚠ Sep/Oct 2026 and earlier are incomplete (archived to Sheets)</span>}
      </div>

      {/* Search */}
      <input
        type="text" placeholder="Search by name, phone, email, event or door person…"
        value={search} onChange={(e) => setSearch(e.target.value)}
        style={{ width: "100%", border: "2px solid #000", padding: "7px 10px", fontSize: 13, marginBottom: 12, boxSizing: "border-box" }}
      />

      {/* Summary tiles */}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ border: "2px solid #000", padding: "8px 14px", background: "#F9F9F3", minWidth: 120 }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: "#666", letterSpacing: 0.6 }}>WALLET COVERS</div>
          <div style={{ fontSize: 20, fontWeight: 900 }}>{activeCovers.length}</div>
          <div style={{ fontSize: 11, color: "#555" }}>₹{totalCovers.toLocaleString("en-IN")} collected</div>
        </div>
        <div style={{ border: "2px solid #4F46E5", padding: "8px 14px", background: "#EEF2FF", minWidth: 140 }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: "#4F46E5", letterSpacing: 0.6 }}>ENTRY FEE COLLECTED</div>
          <div style={{ fontSize: 20, fontWeight: 900, color: "#4F46E5" }}>{entryRows.length}</div>
          <div style={{ fontSize: 11, color: "#4F46E5" }}>₹{totalEntry.toLocaleString("en-IN")} · non-redeemable</div>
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
      {loading && <div style={{ color: "#666", marginBottom: 12, fontSize: 13 }}>Loading…</div>}

      {!loading && !error && displayed.length === 0 && (
        <div style={{ padding: 24, border: "2px dashed #000", textAlign: "center", color: "#666", fontSize: 14 }}>
          No paid door records found for this date range.<br />
          <span style={{ fontSize: 12 }}>Guestlist (free) always excluded. Try widening the range.</span>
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
                  "By", "Amount", "Payment", "Qty", "Void",
                ].map((h) => (
                  <th key={h} style={{
                    padding: "8px 10px", textAlign: "left", fontWeight: 800,
                    whiteSpace: "nowrap", borderRight: "1px solid #333",
                  }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {displayed.map((r, i) => {
                if (r.kind === "cover") {
                  const c = r.data;
                  const voided = isVoided(c);
                  return (
                    <tr key={`cover-${c.id || i}`} style={{
                      background: voided ? "#FFF0F0" : i % 2 === 0 ? "#FAFAFA" : "#fff",
                      borderBottom: "1px solid #E5E5E5",
                    }}>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>{fmtDate(c.date)}</td>
                      <td style={{ padding: "7px 10px", maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", borderRight: "1px solid #eee" }} title={c.eventTitle || ""}>
                        {c.eventTitle || <span style={{ color: "#999" }}>—</span>}
                      </td>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>{fmtTime((c as any).activatedAt)}</td>
                      <td style={{ padding: "7px 10px", borderRight: "1px solid #eee" }}>
                        <span style={{
                          fontSize: 10, fontWeight: 800, padding: "2px 7px", borderRadius: 3,
                          background: "#F0FDF4", border: "1.5px solid #16A34A", color: "#16A34A",
                        }}>
                          💳 COVER
                        </span>
                      </td>
                      <td style={{ padding: "7px 10px", fontWeight: 700, whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>{c.name || "—"}</td>
                      <td style={{ padding: "7px 10px", color: "#555", fontSize: 11, borderRight: "1px solid #eee" }}>{c.email || <span style={{ color: "#bbb" }}>—</span>}</td>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>{c.phone || <span style={{ color: "#bbb" }}>—</span>}</td>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", color: "#444", borderRight: "1px solid #eee" }}>{(c as any).activatedBy || <span style={{ color: "#bbb" }}>—</span>}</td>
                      <td style={{
                        padding: "7px 10px", fontWeight: 900, whiteSpace: "nowrap",
                        borderRight: "1px solid #eee",
                        color: voided ? "#DC2626" : "#16A34A",
                        textDecoration: voided ? "line-through" : "none",
                      }}>
                        ₹{coverAmt(c).toLocaleString("en-IN")}
                      </td>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>{prettyMode(c)}</td>
                      <td style={{ padding: "7px 10px", textAlign: "center", borderRight: "1px solid #eee" }}>{(c as any).groupSize || 1}</td>
                      <td style={{ padding: "7px 10px", color: "#DC2626", fontWeight: 700, fontSize: 11, whiteSpace: "nowrap" }}>{voidInfo(c)}</td>
                    </tr>
                  );
                } else {
                  const b = r.data;
                  return (
                    <tr key={`entry-${b.id || b.ref || i}`} style={{
                      background: i % 2 === 0 ? "#F5F3FF" : "#EEF2FF",
                      borderBottom: "1px solid #E5E5E5",
                    }}>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>{fmtDate(b.date)}</td>
                      <td style={{ padding: "7px 10px", maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", borderRight: "1px solid #eee" }} title={b.eventTitle || ""}>
                        {b.eventTitle || <span style={{ color: "#999" }}>—</span>}
                      </td>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>
                        {fmtTime((b as any).checkedInAt)}
                      </td>
                      <td style={{ padding: "7px 10px", borderRight: "1px solid #eee" }}>
                        <span style={{
                          fontSize: 10, fontWeight: 800, padding: "2px 7px", borderRadius: 3,
                          background: "#EEF2FF", border: "1.5px solid #4F46E5", color: "#4F46E5",
                        }}>
                          🎫 ENTRY FEE
                        </span>
                      </td>
                      <td style={{ padding: "7px 10px", fontWeight: 700, whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>{b.name || "—"}</td>
                      <td style={{ padding: "7px 10px", color: "#555", fontSize: 11, borderRight: "1px solid #eee" }}>{b.email || <span style={{ color: "#bbb" }}>—</span>}</td>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>{b.phone || <span style={{ color: "#bbb" }}>—</span>}</td>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", color: "#444", borderRight: "1px solid #eee" }}>{entryActivatedBy(b)}</td>
                      <td style={{
                        padding: "7px 10px", fontWeight: 900, whiteSpace: "nowrap",
                        color: "#4F46E5", borderRight: "1px solid #eee",
                      }}>
                        ₹{entryFeeAmt(b).toLocaleString("en-IN")}
                        <span style={{ fontSize: 9, fontWeight: 600, color: "#888", marginLeft: 4 }}>door</span>
                      </td>
                      <td style={{ padding: "7px 10px", whiteSpace: "nowrap", borderRight: "1px solid #eee" }}>{entryPayMode(b)}</td>
                      <td style={{ padding: "7px 10px", textAlign: "center", borderRight: "1px solid #eee" }}>
                        {(b as any).qty || (b as any).guests || 1}
                      </td>
                      <td style={{ padding: "7px 10px", color: "#888", fontSize: 11 }}>—</td>
                    </tr>
                  );
                }
              })}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ marginTop: 10, fontSize: 11, color: "#888" }}>
        {coverRows.length} wallet cover{coverRows.length !== 1 ? "s" : ""} ·{" "}
        {entryRows.length} entry fee{entryRows.length !== 1 ? "s" : ""} ·{" "}
        Guestlist (free) excluded ·{" "}
        <span style={{ background: "#EEF2FF", color: "#4F46E5", fontWeight: 700, padding: "1px 6px", borderRadius: 3 }}>Blue = entry fee · non-redeemable · not added to F&amp;B wallet</span>
        {" "}·{" "}
        Voided covers in red — excluded from all sales totals
      </div>
    </div>
  );
}
