// 👥 GUEST RELATION — Boss Mode tab (2026-08-04, owner spec)
// "All name and contact numbers at ONE place" — mirrors the data already shown
// in Boss → Wallets / Tables, but stripped to name + phone for guest-relations
// outreach. Sub-tabs:
//   1. 🍽 TABLES        — in-house table bookings of the night
//   2. 💳 COVERS        — cover wallets activated at the door
//   3. 📋 GUESTLIST     — guestlist entries of the night
//   4. 🔁 REGULARS      — visited MORE THAN TWICE in the last 90 nights (counter)
//   5. 💰 TOP 20        — highest billing guests of the night (tables + wallets)
//   6. 🛵 AGGREGATORS   — Zomato / Swiggy / EazyDiner arrivals
//   7. 🎟 ENTRY ONLY    — entry-pass guests
// One-shot SERVER reads on open + night change — NO listeners (read-cost rule:
// boss-review surface, not a live board). Rows dedupe by 10-digit phone.
import { useEffect, useMemo, useState } from "react";
import { collection, query, where, getDocsFromServer, orderBy, limit, startAfter, documentId, type QueryDocumentSnapshot } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { fetchEntryOnlyBookingsForRange } from "@/lib/firestore-hod";
import { getOperationalNightStr } from "@/lib/utils-pos";
import GuestDirectory from "./GuestDirectory";
import ReviewRequestsPanel from "./ReviewRequestsPanel";

const SHADOW = "3px 3px 0px #000";
const BOX: React.CSSProperties = { border: "2px solid #000", background: "#fff" };

// Night window = night date 12:00 PM IST → +24h (same as Audit/GST).
function nightStartMs(night: string): number {
  return new Date(`${night}T12:00:00+05:30`).getTime();
}
const digits10 = (v: unknown): string => String(v ?? "").replace(/\D/g, "").slice(-10);
const fmtPhone = (p: string): string => (p.length === 10 ? `${p.slice(0, 5)} ${p.slice(5)}` : p || "—");

interface GuestRow {
  name: string; phone: string;
  /** extra column per tab: table id / wallet ₹ / visit count / bill ₹ / platform / event */
  extra?: string;
  /** numeric sort key when relevant (bill ₹, visit count) */
  sortVal?: number;
}

type SubTab = "tables" | "covers" | "guestlist" | "corporate" | "regulars" | "top20" | "aggregators" | "entryonly";
const TABS: Array<{ id: SubTab; label: string; extraHead: string }> = [
  { id: "tables",      label: "🍽 TABLES",       extraHead: "TABLE" },
  { id: "covers",      label: "💳 COVERS",       extraHead: "WALLET" },
  { id: "guestlist",   label: "📋 GUESTLIST",    extraHead: "EVENT" },
  { id: "corporate",   label: "🏢 CORPORATE",    extraHead: "GROUP SIZE" },
  { id: "regulars",    label: "🔁 REGULARS",     extraHead: "VISITS (90 NIGHTS)" },
  { id: "top20",       label: "💰 TOP 20",       extraHead: "BILLED" },
  { id: "aggregators", label: "🛵 AGGREGATORS",  extraHead: "PLATFORM" },
  { id: "entryonly",   label: "🎟 ENTRY ONLY",   extraHead: "PAID" },
];

// A cover row belongs in GUEST RELATION → COVERS only when it is a REAL guest
// wallet — matching the Reports → Wallets/Guestlist logic (2026-08-05 owner:
// "cover shows 13, report says 1"):
//   • drop WALKIN-* bar shells & source "walk-in" (owner: no name/number → out)
//   • drop table-booking covers (tableId/tableType/bookMode "tables")
//   • drop ghost shells with no identity (no name AND no phone)
function isRealGuestCover(c: Record<string, unknown>, name: string, phone: string): boolean {
  const src = String(c.source || "").toLowerCase();
  if (src === "walk-in" || src === "walkin") return false;
  if (/^WALKIN[-_ ]?\d*$/i.test(name)) return false;
  if (c.tableId || c.tableType || String(c.bookMode || "") === "tables") return false;
  if (!phone && !name) return false;
  return true;
}

// Dedupe by phone (rows without a phone dedupe by slug name); keeps first,
// merges the highest sortVal so Top-20/Regulars never lose the bigger number.
function dedupe(rows: GuestRow[]): GuestRow[] {
  const seen = new Map<string, GuestRow>();
  for (const r of rows) {
    const key = r.phone || `n:${r.name.trim().toLowerCase()}`;
    const prev = seen.get(key);
    if (!prev) seen.set(key, r);
    else if ((r.sortVal || 0) > (prev.sortVal || 0)) seen.set(key, { ...r, name: prev.name || r.name });
  }
  return [...seen.values()];
}

const AGG_NAMES: Record<string, string> = { zomato: "ZOMATO", swiggy: "SWIGGY", eazydiner: "EAZYDINER", easydiner: "EAZYDINER", dineout: "DINEOUT" };
function aggOf(r: Record<string, unknown>): string {
  const a = String(r.aggregator || r.source || "").toLowerCase().trim();
  if (!a || a === "inhouse" || a === "inhouse_cover" || a === "guestlist" || a === "walkin") return "";
  return AGG_NAMES[a] || (a.includes("zomato") ? "ZOMATO" : a.includes("swiggy") ? "SWIGGY" : a.includes("eazy") || a.includes("easy") ? "EAZYDINER" : a.toUpperCase());
}

interface NightData { tables: GuestRow[]; covers: GuestRow[]; guestlist: GuestRow[]; corporate: GuestRow[]; top20: GuestRow[]; aggregators: GuestRow[]; entryonly: GuestRow[] }
const EMPTY_NIGHT: NightData = { tables: [], covers: [], guestlist: [], corporate: [], top20: [], aggregators: [], entryonly: [] };

// Corporate = a group of MORE THAN 15 people (owner spec 2026-08-05).
const CORPORATE_MIN_GUESTS = 15;

async function loadNight(night: string): Promise<NightData> {
  const startMs = nightStartMs(night);
  // Owner 2026-08-05: "only tonight data from 12:00pm to next day 2:00am" —
  // the service window is noon IST → 2:00 AM next day (14 h).
  const endMs = startMs + 14 * 3600_000;

  // reservations — live + archived (released tables move to tableHistory)
  const resRows: Array<Record<string, unknown>> = [];
  for (const col of ["tableReservations", "tableHistory"]) {
    try {
      const snap = await getDocsFromServer(query(collection(db, col), where("date", "==", night)));
      snap.forEach((d) => resRows.push(d.data() as Record<string, unknown>));
    } catch { /* fail-open per source */ }
  }
  const [coverSnap, glDocs, entryBookings] = await Promise.all([
    getDocsFromServer(query(collection(db, "covers"), where("date", "==", night), limit(2000))).catch(() => null),
    // guestlist docs carry no night field — fetch the WHOLE collection in
    // pages (1000/doc-id cursor) so no night's entries are silently missing,
    // then filter by check-in/join time below. 50-page safety valve.
    (async () => {
      const docs: Array<Record<string, unknown>> = [];
      let cursor: QueryDocumentSnapshot<Record<string, unknown>, Record<string, unknown>> | null = null;
      for (let page = 0; page < 50; page++) {
        const q0: ReturnType<typeof query> = cursor
          ? query(collection(db, "guestlist"), orderBy(documentId()), startAfter(cursor), limit(1000))
          : query(collection(db, "guestlist"), orderBy(documentId()), limit(1000));
        const snap = await getDocsFromServer(q0);
        snap.forEach((d) => docs.push(d.data() as Record<string, unknown>));
        if (snap.docs.length < 1000) break;
        cursor = snap.docs[snap.docs.length - 1] as QueryDocumentSnapshot<Record<string, unknown>, Record<string, unknown>>;
      }
      return docs;
    })().catch(() => [] as Array<Record<string, unknown>>),
    fetchEntryOnlyBookingsForRange(night, night).catch(() => []),
  ]);
  // Bookings of the night (for CORPORATE group-size scan).
  const bookingSnap = await getDocsFromServer(
    query(collection(db, "bookings"), where("date", "==", night), limit(2000)),
  ).catch(() => null);

  const tables: GuestRow[] = []; const aggregators: GuestRow[] = []; const billedByGuest: GuestRow[] = [];
  const corporate: GuestRow[] = [];
  for (const r of resRows) {
    const name = String(r.customerName || "").trim();
    const phone = digits10(r.phone);
    if (!name && !phone) continue;
    const billed = Math.round(Number(r.amountPaid) || Number(r.tabTotal) || 0);
    const agg = aggOf(r);
    const row: GuestRow = { name: name || "—", phone, extra: String(r.tableId || ""), sortVal: billed };
    if (agg) aggregators.push({ ...row, extra: agg });
    else tables.push(row);
    // TOP 20 = REAL MONEY ONLY (owner 2026-08-05: "exclude owner-owned/NC/
    // BILL DUE/complimentary — only guests who PAID via cash/card/upi/wallet").
    // amountPaid is the collected tender; NC / BILL DUE / comp settles leave it
    // 0 so they drop out. Belt-and-braces: also skip NC-ish payment modes.
    const pm = String(r.paymentMode || "").toUpperCase();
    const paid = Math.round(Number(r.amountPaid) || 0);
    const isNoRevenue = pm.includes("NC") || pm.includes("DUE") || pm.includes("OWNER") || pm.includes("COMP");
    if (paid > 0 && !isNoRevenue) {
      billedByGuest.push({ name: row.name, phone, extra: `₹${paid.toLocaleString("en-IN")}`, sortVal: paid });
    }
    const party = Number(r.partySize) || 0;
    if (party > CORPORATE_MIN_GUESTS) {
      corporate.push({ name: row.name, phone, extra: `${party} guests · ${String(r.tableId || "table")}`, sortVal: party });
    }
  }
  bookingSnap?.forEach((d) => {
    const b = d.data() as Record<string, unknown>;
    const guests = Number(b.guests) || 0;
    if (guests <= CORPORATE_MIN_GUESTS) return;
    const name = String(b.name || "").trim();
    const phone = digits10(b.phone);
    if (!name && !phone) return;
    corporate.push({ name: name || "—", phone, extra: `${guests} guests · booking`, sortVal: guests });
  });

  const covers: GuestRow[] = [];
  coverSnap?.forEach((d) => {
    const c = d.data() as Record<string, unknown>;
    const name = String(c.name || "").trim();
    const phone = digits10(c.phone);
    if (!isRealGuestCover(c, name, phone)) return;
    // Night window (noon → 2 AM): a cover activated OUTSIDE the window is a
    // stray from another service; keep un-activated pre-booked covers (their
    // `date` already matches the night).
    const actMs = new Date(String(c.activatedAt || "")).getTime();
    if (!Number.isNaN(actMs) && !(actMs >= startMs && actMs < endMs)) return;
    const used = Math.round(Number(c.coverUsed) || 0);
    const activated = Math.round(Number(c.coverActivated) || 0);
    covers.push({ name: name || "—", phone, extra: `₹${(activated || used).toLocaleString("en-IN")}`, sortVal: used });
    // TOP 20 = REAL MONEY the guest put in: cover activation money (already
    // includes top-ups) + direct payments collected at the bar. A free/NC/comp
    // wallet that only redeems (coverUsed>0 but nothing collected) drops out.
    const paidIn = activated + Math.round(Number(c.directPaidTotal) || 0);
    if (paidIn > 0 && !/^WALKIN[-_ ]?\d*$/i.test(name)) {
      billedByGuest.push({ name: name || "—", phone, extra: `₹${paidIn.toLocaleString("en-IN")}`, sortVal: paidIn });
    }
  });

  const guestlist: GuestRow[] = [];
  for (const g of glDocs) {
    const t = new Date(String(g.entryTime || g.joinedAt || "")).getTime();
    if (!(t >= startMs && t < endMs)) continue;
    const name = String(g.name || "").trim();
    const phone = digits10(g.phone);
    if (!name && !phone) continue;
    guestlist.push({ name: name || "—", phone, extra: String(g.eventTitle || "") });
  }

  const entryonly: GuestRow[] = entryBookings.map((b) => ({
    name: String(b.name || "—").trim() || "—",
    phone: digits10(b.phone),
    extra: `₹${Math.round(Number(b.total) || Number((b as unknown as Record<string, unknown>).entryFee) || 0).toLocaleString("en-IN")}`,
  }));

  const top20 = dedupe(billedByGuest).sort((a, b) => (b.sortVal || 0) - (a.sortVal || 0)).slice(0, 20)
    .map((r) => ({ ...r, extra: `₹${Math.round(r.sortVal || 0).toLocaleString("en-IN")}` }));

  return {
    tables: dedupe(tables), covers: dedupe(covers), guestlist: dedupe(guestlist), corporate: dedupe(corporate),
    top20, aggregators: dedupe(aggregators), entryonly: dedupe(entryonly),
  };
}

// REGULARS — visited MORE THAN TWICE (≥3 distinct nights) in the last 90
// nights, counted across tables (live+archived) and covers by phone number.
// Range reads on `date` (single-field, no composite index needed); loaded on
// demand — it is the one heavy scan on this page.
async function loadRegulars(endNight: string): Promise<GuestRow[]> {
  const end = new Date(`${endNight}T12:00:00+05:30`);
  const start = new Date(end.getTime() - 89 * 24 * 3600_000);
  const startNight = start.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const byPhone = new Map<string, { name: string; nights: Set<string>; last: string }>();
  const add = (name: string, phoneRaw: unknown, night: string) => {
    const phone = digits10(phoneRaw);
    if (phone.length !== 10 || !night) return; // phone is the identity — skip phoneless rows
    const e = byPhone.get(phone) || { name, nights: new Set<string>(), last: "" };
    if (name && (!e.name || e.name === "—")) e.name = name;
    e.nights.add(night);
    if (night > e.last) e.last = night;
    byPhone.set(phone, e);
  };
  for (const col of ["tableReservations", "tableHistory"]) {
    try {
      const snap = await getDocsFromServer(query(
        collection(db, col), where("date", ">=", startNight), where("date", "<=", endNight), orderBy("date"),
      ));
      snap.forEach((d) => {
        const r = d.data() as Record<string, unknown>;
        add(String(r.customerName || "").trim(), r.phone, String(r.date || ""));
      });
    } catch { /* fail-open per source */ }
  }
  try {
    const snap = await getDocsFromServer(query(
      collection(db, "covers"), where("date", ">=", startNight), where("date", "<=", endNight), orderBy("date"),
    ));
    snap.forEach((d) => {
      const c = d.data() as Record<string, unknown>;
      add(String(c.name || "").trim(), c.phone, String(c.date || ""));
    });
  } catch { /* fail-open */ }
  return [...byPhone.entries()]
    .filter(([, e]) => e.nights.size > 2)
    .map(([phone, e]) => ({
      name: e.name || "—", phone,
      extra: `${e.nights.size} visits · last ${e.last}`, sortVal: e.nights.size,
    }))
    .sort((a, b) => (b.sortVal || 0) - (a.sortVal || 0));
}

export default function GuestRelationPage() {
  const [directory, setDirectory] = useState(true);
  return <div className="max-w-5xl">
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <h1 className="font-black text-xl mr-auto">GUEST RELATION</h1>
      {['All contacts','Night reports'].map((title,i)=><button key={title} aria-pressed={directory===(i===0)} onClick={()=>setDirectory(i===0)} className="px-4 py-2 font-black uppercase text-xs" style={{...BOX,boxShadow:SHADOW,background:directory===(i===0)?'#FF90E8':'white'}}>{title}</button>)}
    </div>
    {directory ? <GuestDirectory/> : <NightReports/>}
  </div>;
}

function NightReports() {
  const tonight = getOperationalNightStr();
  const [night, setNight] = useState(tonight);
  const [sub, setSub] = useState<SubTab>("tables");
  const [data, setData] = useState<NightData>(EMPTY_NIGHT);
  const [regulars, setRegulars] = useState<GuestRow[] | null>(null); // null = not loaded yet
  const [loading, setLoading] = useState(false);
  const [regLoading, setRegLoading] = useState(false);
  const [copied, setCopied] = useState("");

  useEffect(() => {
    let dead = false;
    setLoading(true);
    loadNight(night).then((d) => { if (!dead) { setData(d); setLoading(false); } })
      .catch(() => { if (!dead) { setData(EMPTY_NIGHT); setLoading(false); } });
    return () => { dead = true; };
  }, [night]);

  // Regulars: heavy 90-night scan — load once on first open (per session).
  useEffect(() => {
    if (sub !== "regulars" || regulars !== null || regLoading) return;
    setRegLoading(true);
    loadRegulars(tonight).then((r) => { setRegulars(r); setRegLoading(false); })
      .catch(() => { setRegulars([]); setRegLoading(false); });
  }, [sub, regulars, regLoading, tonight]);

  const rows: GuestRow[] = useMemo(() => {
    if (sub === "regulars") return regulars || [];
    return data[sub];
  }, [sub, data, regulars]);

  const tabMeta = TABS.find((t) => t.id === sub)!;
  const busy = loading || (sub === "regulars" && regLoading);

  const copyPhone = (p: string) => {
    if (!p) return;
    void navigator.clipboard?.writeText(p).then(() => {
      setCopied(p); setTimeout(() => setCopied(""), 1200);
    });
  };

  const downloadCsv = () => {
    const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const L: string[] = [];
    L.push(`GUEST RELATION — ${tabMeta.label.replace(/^\S+\s/, "")} — ${sub === "regulars" ? "last 90 nights" : `night ${night}`}`);
    L.push(["NAME", "PHONE", tabMeta.extraHead].map(esc).join(","));
    rows.forEach((r) => L.push([r.name, r.phone || "", r.extra || ""].map(esc).join(",")));
    const blob = new Blob(["\uFEFF" + L.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `HOD-GUESTS-${sub.toUpperCase()}-${sub === "regulars" ? "90-NIGHTS" : night}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="max-w-5xl">
      {/* header — night picker + download */}
      <div className="p-4 mb-4 flex flex-wrap items-center gap-3" style={{ ...BOX, background: "#F4F4F0", boxShadow: SHADOW }}>
        <div>
          <div className="text-lg font-black">👥 GUEST RELATION</div>
          <div className="text-xs font-medium" style={{ color: "#444" }}>
            Every guest name + contact in one place — tap a number to copy it, or download the list as CSV.
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-xs font-black">NIGHT</span>
          <input type="date" value={night} max={tonight} onChange={(e) => e.target.value && setNight(e.target.value)}
            className="px-2 py-1 text-sm font-bold" style={BOX} />
          <button onClick={downloadCsv} disabled={busy || rows.length === 0}
            className="px-4 py-1.5 text-sm font-black"
            style={{ ...BOX, background: busy || rows.length === 0 ? "#ddd" : "#FFC900", boxShadow: SHADOW, cursor: "pointer" }}>
            ⬇ Download CSV
          </button>
        </div>
      </div>

      <ReviewRequestsPanel night={night} />

      {/* sub-tabs */}
      <div className="flex flex-wrap gap-2 mb-4">
        {TABS.map((t) => {
          const n = t.id === "regulars" ? (regulars?.length ?? "…") : data[t.id].length;
          const active = sub === t.id;
          return (
            <button key={t.id} onClick={() => setSub(t.id)}
              className="px-3 py-1.5 text-sm font-black"
              style={{ ...BOX, background: active ? "#FF90E8" : "#fff",
                boxShadow: active ? SHADOW : "2px 2px 0px #000",
                transform: active ? "translate(-1px,-1px)" : "none", cursor: "pointer" }}>
              {t.label} <span className="ml-1 px-1.5" style={{ background: "#000", color: "#fff", fontSize: 11 }}>{loading ? "…" : n}</span>
            </button>
          );
        })}
      </div>

      {sub === "regulars" && (
        <div className="text-xs font-bold mb-2" style={{ color: "#666" }}>
          🔁 Guests who visited MORE THAN TWICE in the last 90 nights (tables + wallets, counted by phone number). Ignores the night picker.
        </div>
      )}
      {sub === "aggregators" && (
        <div className="text-xs font-bold mb-2" style={{ color: "#666" }}>
          🛵 Zomato / Swiggy usually mask the guest&apos;s real number — rows show whatever the booking captured.
        </div>
      )}

      {/* table */}
      <div style={{ ...BOX, boxShadow: SHADOW, overflow: "hidden" }}>
        <table className="w-full text-sm" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "#000", color: "#fff" }}>
              <th className="text-left px-3 py-2 font-black" style={{ width: 44 }}>#</th>
              <th className="text-left px-3 py-2 font-black">NAME</th>
              <th className="text-left px-3 py-2 font-black">PHONE</th>
              <th className="text-left px-3 py-2 font-black">{tabMeta.extraHead}</th>
            </tr>
          </thead>
          <tbody>
            {busy && (
              <tr><td colSpan={4} className="px-3 py-6 text-center font-black">⏳ Loading{sub === "regulars" ? " 90 nights of visits (one-time)…" : "…"}</td></tr>
            )}
            {!busy && rows.length === 0 && (
              <tr><td colSpan={4} className="px-3 py-6 text-center font-bold" style={{ color: "#888" }}>No guests here for this night.</td></tr>
            )}
            {!busy && rows.map((r, i) => (
              <tr key={i} style={{ borderTop: "2px solid #000", background: i % 2 ? "#F4F4F0" : "#fff" }}>
                <td className="px-3 py-2 font-bold" style={{ color: "#888" }}>{i + 1}</td>
                <td className="px-3 py-2 font-black">{r.name}</td>
                <td className="px-3 py-2">
                  {r.phone ? (
                    <button onClick={() => copyPhone(r.phone)} title="Tap to copy"
                      className="font-black px-2 py-0.5"
                      style={{ ...BOX, background: copied === r.phone ? "#23A094" : "#fff", color: copied === r.phone ? "#fff" : "#000", boxShadow: "2px 2px 0px #000", cursor: "pointer" }}>
                      {copied === r.phone ? "✓ COPIED" : `📞 ${fmtPhone(r.phone)}`}
                    </button>
                  ) : <i style={{ color: "#999" }}>no number</i>}
                </td>
                <td className="px-3 py-2 font-bold">{r.extra || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="text-[11px] font-bold mt-3" style={{ color: "#888" }}>
        Duplicates are merged by phone number. Data mirrors Boss → Tables / Wallets — nothing new is written.
      </div>
    </div>
  );
}
