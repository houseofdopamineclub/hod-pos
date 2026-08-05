// ⭐ REVIEWS — Boss Mode tab (2026-08-05, owner spec)
// The customer wallet has had a 4-category feedback form (Food / Ambience /
// Hygiene / Service, renderHodFeedbackForm on the customer site) writing to the
// `customerFeedback` collection since 2026-05-13 — but the POS never showed the
// results. This tab lists every review collected so far.
//
// Data shape (customer site payload):
//   ratings:{food,ambience,hygiene,service} 1–5 · avgRating · allFourPlus ·
//   rating (legacy rounded avg) · comment · bookingRef · orderTotal ·
//   submittedAt (ISO) · ua
// Older docs may only carry the legacy `rating` — we fail-open and show them.
//
// One-shot SERVER reads, paginated by documentId (orderBy on a data field
// would silently drop docs missing it — see ghost-staff lesson). Sorted
// newest-first client-side. NO listeners (boss review surface, read-cost rule).
import { useEffect, useMemo, useState } from "react";
import { collection, query, getDocsFromServer, orderBy, limit, startAfter, documentId, type QueryDocumentSnapshot } from "firebase/firestore";
import { db } from "@/lib/firebase";

const SHADOW = "3px 3px 0px #000";
const BOX: React.CSSProperties = { border: "2px solid #000", background: "#fff" };

interface ReviewRow {
  ts: number;             // submittedAt ms (0 when unparseable)
  when: string;           // display date+time IST
  food: number; ambience: number; hygiene: number; service: number;
  avg: number;
  happy: boolean;         // all four 4★+ → was offered the Google review CTA
  comment: string;
  bookingRef: string;
  orderTotal: number;
}

function stars(n: number): string {
  if (!n) return "—";
  return "★".repeat(Math.max(0, Math.min(5, Math.round(n))));
}

async function loadReviews(): Promise<ReviewRow[]> {
  const docs: Array<Record<string, unknown>> = [];
  let cursor: QueryDocumentSnapshot<Record<string, unknown>, Record<string, unknown>> | null = null;
  for (let page = 0; page < 50; page++) { // 50k safety valve
    const q0: ReturnType<typeof query> = cursor
      ? query(collection(db, "customerFeedback"), orderBy(documentId()), startAfter(cursor), limit(1000))
      : query(collection(db, "customerFeedback"), orderBy(documentId()), limit(1000));
    const snap = await getDocsFromServer(q0);
    snap.forEach((d) => docs.push(d.data() as Record<string, unknown>));
    if (snap.docs.length < 1000) break;
    cursor = snap.docs[snap.docs.length - 1] as QueryDocumentSnapshot<Record<string, unknown>, Record<string, unknown>>;
  }
  return docs.map((r) => {
    const ratings = (r.ratings || {}) as Record<string, unknown>;
    const food = Number(ratings.food) || 0;
    const ambience = Number(ratings.ambience) || 0;
    const hygiene = Number(ratings.hygiene) || 0;
    const service = Number(ratings.service) || 0;
    const legacy = Number(r.rating) || 0; // very old docs: single star value
    const avg = Number(r.avgRating) || (food ? Math.round(((food + ambience + hygiene + service) / 4) * 10) / 10 : legacy);
    const ts = new Date(String(r.submittedAt || "")).getTime();
    return {
      ts: Number.isNaN(ts) ? 0 : ts,
      when: Number.isNaN(ts) || !ts ? "—" : new Date(ts).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }),
      food: food || legacy, ambience, hygiene, service,
      avg,
      happy: Boolean(r.allFourPlus),
      comment: String(r.comment || "").trim(),
      bookingRef: String(r.bookingRef || ""),
      orderTotal: Math.round(Number(r.orderTotal) || 0),
    };
  }).sort((a, b) => b.ts - a.ts);
}

type Filter = "all" | "happy" | "unhappy" | "comments";

// IST calendar date (YYYY-MM-DD) of a review's timestamp — date filter compares these.
const istDay = (ts: number) => new Date(ts).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export default function ReviewsPage() {
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [err, setErr] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  // 🆕 2026-08-05 (owner) — date range. Blank = ALL DATES (every review ever).
  const todayIst = istDay(Date.now());
  const [dFrom, setDFrom] = useState("");
  const [dTo, setDTo] = useState("");

  useEffect(() => {
    let dead = false;
    loadReviews()
      .then((r) => { if (!dead) setRows(r); })
      .catch((e) => { if (!dead) { setRows([]); setErr(String((e as Error)?.message || e)); } });
    return () => { dead = true; };
  }, []);

  // date filter first (undated legacy rows only pass when no range is set —
  // they can't be placed on a calendar), then the category filter on top.
  const dated = useMemo(() => {
    const all = rows || [];
    let lo = dFrom, hi = dTo;
    if (lo && hi && lo > hi) { const t = lo; lo = hi; hi = t; }
    if (!lo && !hi) return all;
    return all.filter((r) => {
      if (!r.ts) return false;
      const d = istDay(r.ts);
      return (!lo || d >= lo) && (!hi || d <= hi);
    });
  }, [rows, dFrom, dTo]);

  const shown = useMemo(() => {
    const all = dated;
    if (filter === "happy") return all.filter((r) => r.happy);
    if (filter === "unhappy") return all.filter((r) => !r.happy);
    if (filter === "comments") return all.filter((r) => r.comment);
    return all;
  }, [dated, filter]);

  const summary = useMemo(() => {
    const all = dated;
    const rated = all.filter((r) => r.avg > 0);
    const avg = rated.length ? Math.round((rated.reduce((s, r) => s + r.avg, 0) / rated.length) * 10) / 10 : 0;
    return { total: all.length, avg, happy: all.filter((r) => r.happy).length, withComment: all.filter((r) => r.comment).length };
  }, [rows]);

  const downloadCsv = () => {
    const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const L: string[] = [];
    L.push("HOD CUSTOMER REVIEWS — all feedback collected via table wallets");
    L.push(["WHEN (IST)", "FOOD", "AMBIENCE", "HYGIENE", "SERVICE", "AVG", "SENT TO GOOGLE?", "COMMENT", "BOOKING REF", "BILL ₹"].map(esc).join(","));
    shown.forEach((r) => L.push([
      r.when, r.food || "", r.ambience || "", r.hygiene || "", r.service || "",
      r.avg || "", r.happy ? "YES" : "no", r.comment, r.bookingRef, r.orderTotal || "",
    ].map(esc).join(",")));
    const blob = new Blob(["\uFEFF" + L.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `HOD-REVIEWS-${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const busy = rows === null;
  const FILTERS: Array<{ id: Filter; label: string; n: number }> = [
    { id: "all", label: "ALL", n: dated.length },
    { id: "happy", label: "😀 4★+ (Google)", n: summary.happy },
    { id: "unhappy", label: "😐 Mixed / low", n: dated.length - summary.happy },
    { id: "comments", label: "💬 With comment", n: summary.withComment },
  ];
  const dateBtn = (label: string, from: string, to: string) => {
    const active = dFrom === from && dTo === to;
    return (
      <button key={label} onClick={() => { setDFrom(from); setDTo(to); }}
        className="px-3 py-1.5 text-sm font-black"
        style={{ ...BOX, background: active ? "#FFC900" : "#fff", boxShadow: "2px 2px 0px #000", cursor: "pointer" }}>
        {label}
      </button>
    );
  };
  const shiftDays = (n: number) => istDay(Date.now() - n * 86_400_000);

  return (
    <div className="max-w-5xl">
      {/* header */}
      <div className="p-4 mb-4 flex flex-wrap items-center gap-3" style={{ ...BOX, background: "#F4F4F0", boxShadow: SHADOW }}>
        <div>
          <div className="text-lg font-black">⭐ CUSTOMER REVIEWS</div>
          <div className="text-xs font-medium" style={{ color: "#444" }}>
            Every rating guests left on their table wallet — Food, Ambience, Hygiene, Service. Newest first.
          </div>
        </div>
        <div className="ml-auto flex items-center gap-3">
          <div className="text-sm font-black px-3 py-1.5" style={{ ...BOX, background: "#FFC900", boxShadow: "2px 2px 0px #000" }}>
            {busy ? "…" : `${summary.total} reviews · avg ${summary.avg || "—"}★`}
          </div>
          <button onClick={downloadCsv} disabled={busy || shown.length === 0}
            className="px-4 py-1.5 text-sm font-black"
            style={{ ...BOX, background: busy || shown.length === 0 ? "#ddd" : "#FFC900", boxShadow: SHADOW, cursor: "pointer" }}>
            ⬇ Download CSV
          </button>
        </div>
      </div>

      {/* 🆕 date range — blank pickers = every review ever collected */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {dateBtn("ALL DATES", "", "")}
        {dateBtn("TODAY", todayIst, todayIst)}
        {dateBtn("LAST 7 DAYS", shiftDays(6), todayIst)}
        {dateBtn("LAST 30 DAYS", shiftDays(29), todayIst)}
        <span className="text-sm font-black ml-1">From</span>
        <input type="date" value={dFrom} max={todayIst} onChange={(e) => setDFrom(e.target.value)}
          className="px-2 py-1 text-sm font-bold" style={{ ...BOX }} />
        <span className="text-sm font-black">to</span>
        <input type="date" value={dTo} max={todayIst} onChange={(e) => setDTo(e.target.value)}
          className="px-2 py-1 text-sm font-bold" style={{ ...BOX }} />
        {(dFrom || dTo) && (
          <button onClick={() => { setDFrom(""); setDTo(""); }} className="px-2 py-1 text-sm font-black"
            style={{ ...BOX, background: "#fff", cursor: "pointer" }}>✕ clear</button>
        )}
      </div>

      {/* filters */}
      <div className="flex flex-wrap gap-2 mb-4">
        {FILTERS.map((f) => {
          const active = filter === f.id;
          return (
            <button key={f.id} onClick={() => setFilter(f.id)}
              className="px-3 py-1.5 text-sm font-black"
              style={{ ...BOX, background: active ? "#FF90E8" : "#fff",
                boxShadow: active ? SHADOW : "2px 2px 0px #000",
                transform: active ? "translate(-1px,-1px)" : "none", cursor: "pointer" }}>
              {f.label} <span className="ml-1 px-1.5" style={{ background: "#000", color: "#fff", fontSize: 11 }}>{busy ? "…" : f.n}</span>
            </button>
          );
        })}
      </div>

      {err && (
        <div className="p-3 mb-4 text-sm font-black" style={{ ...BOX, background: "#FFDFDF" }}>
          ⚠️ Could not load reviews: {err}
        </div>
      )}

      {/* table */}
      <div style={{ ...BOX, boxShadow: SHADOW, overflow: "hidden" }}>
        <table className="w-full text-sm" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "#000", color: "#fff" }}>
              <th className="text-left px-3 py-2 font-black">WHEN</th>
              <th className="text-left px-2 py-2 font-black">🍽️</th>
              <th className="text-left px-2 py-2 font-black">✨</th>
              <th className="text-left px-2 py-2 font-black">🧼</th>
              <th className="text-left px-2 py-2 font-black">🛎️</th>
              <th className="text-left px-2 py-2 font-black">AVG</th>
              <th className="text-left px-3 py-2 font-black">COMMENT</th>
              <th className="text-left px-3 py-2 font-black">WALLET</th>
            </tr>
          </thead>
          <tbody>
            {busy && (
              <tr><td colSpan={8} className="px-3 py-6 text-center font-black">⏳ Loading all reviews…</td></tr>
            )}
            {!busy && shown.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-6 text-center font-bold" style={{ color: "#888" }}>No reviews here yet.</td></tr>
            )}
            {!busy && shown.map((r, i) => (
              <tr key={i} style={{ borderTop: "2px solid #000", background: r.happy ? (i % 2 ? "#F4F4F0" : "#fff") : "#FFF3D6" }}>
                <td className="px-3 py-2 font-bold whitespace-nowrap">{r.when}</td>
                <td className="px-2 py-2" title={`Food ${r.food}★`}>{stars(r.food)}</td>
                <td className="px-2 py-2" title={`Ambience ${r.ambience}★`}>{stars(r.ambience)}</td>
                <td className="px-2 py-2" title={`Hygiene ${r.hygiene}★`}>{stars(r.hygiene)}</td>
                <td className="px-2 py-2" title={`Service ${r.service}★`}>{stars(r.service)}</td>
                <td className="px-2 py-2 font-black">{r.avg || "—"}{r.happy ? " ✅" : ""}</td>
                <td className="px-3 py-2" style={{ maxWidth: 320, whiteSpace: "pre-wrap" }}>{r.comment || <i style={{ color: "#999" }}>—</i>}</td>
                <td className="px-3 py-2 font-bold" style={{ fontSize: 12 }}>{r.bookingRef || "—"}{r.orderTotal ? ` · ₹${r.orderTotal.toLocaleString("en-IN")}` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="text-[11px] font-bold mt-3" style={{ color: "#888" }}>
        Yellow rows = mixed/low ratings (guest was NOT sent to Google). ✅ = all four categories rated 4★ or more, so the guest saw the “Rate us on Google” button. Read-only — nothing is written.
      </div>
    </div>
  );
}
