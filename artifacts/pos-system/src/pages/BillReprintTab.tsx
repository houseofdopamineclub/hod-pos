// ════════════════════════════════════════════════════════════════════════
// 🧾 BILL REPRINT — Boss Mode tab (owner request 2026-07-25)
// "A corporate booking 2 weeks ago — customer wants a copy of the bill."
// Search past printed bills by the invoice number on the paper
// (HOD/2026-27/00123, or just the tail digits like 123). Shows the full
// stored bill; MANAGER PIN required to reprint. The reprint is always
// stamped DUPLICATE so it can never pass as a fresh invoice.
// NOTE: bill prints before 2026-07-13 were purged — not findable here.
// ════════════════════════════════════════════════════════════════════════
import { useState } from "react";
import {
  searchPrintedBills, reprintStoredBill, type StoredBillDoc,
} from "@/lib/firestore-hod";
import { checkManagerPin } from "@/lib/manager-pin";
import { centeredTextPrompt, centeredAlert } from "@/lib/centered-ui";

const SHADOW_MD = "3px 3px 0px #000";
const SHADOW_SM = "2px 2px 0px #000";
const BOX: React.CSSProperties = { background: "#fff", border: "2px solid #000", color: "#000" };

function fmtWhen(b: StoredBillDoc): string {
  if (!b.createdAtMs) return b.time || "—";
  const d = new Date(b.createdAtMs);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
    + " " + d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

export default function BillReprintTab({ staffName }: { staffName: string }) {
  const [q, setQ] = useState("");
  const [day, setDay] = useState(""); // 📅 optional — list a specific night's NC bills
  const [busy, setBusy] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState("");
  const [bills, setBills] = useState<StoredBillDoc[]>([]);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [printedIds, setPrintedIds] = useState<Record<string, boolean>>({});

  const runSearch = async () => {
    const query = q.trim();
    if ((!query && !day) || busy) return;
    setBusy(true); setError(""); setSearched(false); setBills([]);
    try {
      const found = await searchPrintedBills(query, day || undefined);
      setBills(found);
      setSearched(true);
    } catch {
      setError("Search failed — check the connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const doReprint = async (b: StoredBillDoc) => {
    if (printingId) return;
    const pin = await centeredTextPrompt("REPRINT BILL", `🔒 MANAGER PIN REQUIRED\n\nREPRINT BILL ${b.billNumber || b.id}\n(${b.customerName || b.tableId} · ${inr(b.amounts.total)})\n\nENTER 4-DIGIT MANAGER PIN:`, { brutalist: true });
    if (!pin) return;
    if (!(await checkManagerPin(pin))) { await centeredAlert("WRONG PIN", "❌ WRONG MANAGER PIN.", "error", true); return; }
    // 🆕 2026-08-04 (owner) — a duplicate CANNOT print without a reason
    // (printBill refuses reasonless duplicates). Cancel/empty = no print.
    const reason = await centeredTextPrompt("REPRINT REASON", `🧾 REPRINT ${b.billNumber || b.id}\n\nWHY is a duplicate needed?\n(e.g. paper jam, customer copy, accountant copy)`, { brutalist: true });
    if (!reason || !reason.trim()) return;
    const approver = await centeredTextPrompt("APPROVED BY", "APPROVED BY (manager name):", { brutalist: true });
    if (approver === null) return;
    setPrintingId(b.id);
    try {
      const ok = await reprintStoredBill(b, staffName, reason.trim().slice(0, 200), (approver || "").trim().slice(0, 60));
      if (ok) setPrintedIds((m) => ({ ...m, [b.id]: true }));
      else await centeredAlert("PRINT FAILED", "❌ Print failed — check the printer and try again.", "error", true);
    } finally {
      setPrintingId(null);
    }
  };

  return (
    <div className="max-w-3xl">
      <div className="p-4 mb-4" style={{ ...BOX, background: "#F4F4F0", boxShadow: SHADOW_MD }}>
        <div className="text-sm font-black mb-1">🧾 REPRINT A PAST BILL</div>
        <div className="text-xs font-medium mb-3" style={{ color: "#444" }}>
          Type the bill number printed on the paper — full (HOD/2026-27/00123) or just the digits (123).
          <b> NC &amp; BILL DUE bills:</b> type the NC number, the guest&apos;s name, or just <b>NC</b> to list recent NC bills —
          or <b>pick a date</b> to list EVERY NC bill of that night (older days don&apos;t show in the recent list).
          Reprints are marked <b>DUPLICATE</b>. Bills before 13 Jul 2026 are not available.
        </div>
        <div className="flex gap-2 flex-wrap">
          <input
            type="text" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void runSearch(); }}
            placeholder="Bill number, NC number, guest name, or NC…"
            className="flex-1 px-4 py-2 text-sm font-bold"
            style={{ ...BOX, minWidth: 220 }}
          />
          <input
            type="date" value={day} onChange={(e) => setDay(e.target.value)}
            title="List every NC bill of this night"
            className="px-3 py-2 text-sm font-bold"
            style={BOX}
          />
          <button
            onClick={() => void runSearch()} disabled={busy || (!q.trim() && !day)}
            className="px-5 py-2 text-sm font-black"
            style={{ background: busy || (!q.trim() && !day) ? "#ddd" : "#FF90E8", border: "2px solid #000", color: "#000", boxShadow: SHADOW_SM }}>
            {busy ? "SEARCHING…" : "🔍 SEARCH"}
          </button>
        </div>
        {error && <div className="mt-2 text-xs font-bold" style={{ color: "#c00" }}>{error}</div>}
        {searched && bills.length === 0 && !error && (
          <div className="mt-2 text-xs font-bold">
            No bill found{q.trim() ? <> for “{q.trim()}”</> : null}{day ? <> on {day}</> : null}. Check the number/date — and note bills printed before 13 Jul 2026 can't be searched.
          </div>
        )}
      </div>

      {bills.map((b) => (
        <div key={b.id} className="p-4 mb-4" style={{ ...BOX, boxShadow: SHADOW_MD }}>
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <div className="text-base font-black">{b.billNumber || "(no serial)"}{b.isDuplicate && <span className="ml-2 text-xs font-black px-1.5 py-0.5" style={{ background: "#FFC900", border: "2px solid #000" }}>DUPLICATE PRINT</span>}</div>
              <div className="text-xs font-bold mt-0.5">
                {fmtWhen(b)} · Table {b.tableId}{b.floorLabel ? ` (${b.floorLabel})` : ""}
                {b.customerName ? ` · ${b.customerName}` : ""}{b.partySize ? ` · ${b.partySize} pax` : ""}
              </div>
              <div className="text-xs font-medium" style={{ color: "#444" }}>
                Printed by {b.staff || "—"}{b.paymentMethod ? ` · Paid via ${b.paymentMethod.toUpperCase()}` : ""}
              </div>
            </div>
            <button
              onClick={() => void doReprint(b)} disabled={printingId !== null}
              className="px-4 py-2 text-sm font-black"
              style={{ background: printedIds[b.id] ? "#23A094" : "#FF90E8", border: "2px solid #000", color: printedIds[b.id] ? "#fff" : "#000", boxShadow: SHADOW_SM }}>
              {printingId === b.id ? "PRINTING…" : printedIds[b.id] ? "✓ SENT TO PRINTER" : "🖨 PRINT BILL"}
            </button>
          </div>

          <table className="w-full mt-3 text-xs font-medium" style={{ borderTop: "2px solid #000" }}>
            <tbody>
              {b.items.map((it, i) => (
                <tr key={i} style={{ borderBottom: "1px solid #ddd" }}>
                  <td className="py-1 pr-2">{it.n}</td>
                  <td className="py-1 pr-2 text-right whitespace-nowrap">× {it.qty}</td>
                  <td className="py-1 text-right whitespace-nowrap">{inr(it.p * it.qty)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="mt-2 text-xs font-bold text-right space-y-0.5">
            <div>Subtotal: {inr(b.amounts.subtotal)}</div>
            {b.amounts.discount > 0 && <div>Discount{b.amounts.discountPct ? ` (${b.amounts.discountPct}%)` : ""}: −{inr(b.amounts.discount)}</div>}
            {b.amounts.serviceCharge > 0 && <div>Service Charge: {inr(b.amounts.serviceCharge)}</div>}
            {(b.amounts.cgst > 0 || b.amounts.sgst > 0) && <div>CGST {inr(b.amounts.cgst)} + SGST {inr(b.amounts.sgst)}</div>}
            <div className="text-sm font-black" style={{ borderTop: "2px solid #000", paddingTop: 2 }}>TOTAL: {inr(b.amounts.total)}</div>
            {b.tenders && (
              <div className="font-medium" style={{ color: "#444" }}>
                {b.tenders.map((t) => `${t.method.toUpperCase()} ${inr(t.amount)}`).join(" + ")}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
