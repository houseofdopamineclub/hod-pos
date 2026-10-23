// ════════════════════════════════════════════════════════════════════════
// 🛠 FIX PAYMENT MODE (2026-07-06, Khushi) — shared Bar/Captain tool to
// relabel HOW a settled payment was paid (cash/UPI/card) when staff picked
// the wrong tender. AMOUNT NEVER CHANGES. Covers BOTH:
//   • bar wallet recharges / walk-in collections (cover topup transactions)
//   • settled table bills (tableReservations + released tableHistory)
// Scope: TONIGHT + LAST NIGHT only. Gated by Manager WhatsApp OTP with the
// Manager PIN as the silent fallback (same pattern as captain discounts —
// fail-open: a network blip never blocks a present manager). Every fix
// stamps a fixed* trail on the doc + a posAuditLog row; fixing a PAST night
// also invalidates that night's daily_summaries cache so Boss→Sales
// recomputes the tender pie. Fetches are one-shot, on-demand only.
// Gumroad theme (white/black borders, #FF90E8 accents).
// ════════════════════════════════════════════════════════════════════════

import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchFixablePayments, fixCoverTopupMethod, fixTablePaymentMode, fixBarRoundPaymentMode,
  type FixablePayMethod, type FixableBaseMethod, type FixablePayRow,
} from "@/lib/firestore-hod";
import { logAudit } from "@/lib/firestore";
import { getOperationalNightStr } from "@/lib/utils-pos";
import { invalidateNightSummary } from "@/lib/venue-sales";
import {
  getManagerApprovalOtp, MANAGER_APPROVAL_WHATSAPP_OTP, verifyManagerDiscountOtp, clearManagerDiscountOtp,
} from "@/lib/manager-otp";
import { checkManagerPin } from "@/lib/manager-pin";

const METHOD_LABEL: Record<FixablePayMethod, string> = {
  cash: "💵 CASH", upi: "📱 UPI", card: "💳 CARD",
  zomato: "🍅 ZOMATO", "swiggy-dineout": "🛵 SWIGGY", eazydiner: "🍽 EAZYDINER",
};
const BASE_METHODS: FixableBaseMethod[] = ["cash", "upi", "card"];
// App tenders are TABLE-BILL only: cover recharges / bar rounds feed wallet-money
// aggregations that have no aggregator bucket (relabelling one to Zomato would
// corrupt the Sales Report tender split).
const AGG_METHODS: FixablePayMethod[] = ["zomato", "swiggy-dineout", "eazydiner"];
const isBaseMethod = (m: FixablePayMethod): m is FixableBaseMethod =>
  m === "cash" || m === "upi" || m === "card";

function prevNightOf(night: string): string {
  const [y, m, d] = night.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

function fmtTimeIST(iso: string): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true,
    });
  } catch { return ""; }
}

/** ₹ of a row regardless of its kind. */
function rowAmount(row: FixablePayRow): number {
  return row.kind === "table" ? row.amountPaid : row.amount;
}

/** Current single method of a row, or "" when it's a split (any target ok). */
function currentSingleMethod(row: FixablePayRow): string {
  if (row.kind === "cover" || row.kind === "barbill") {
    // 🆕 2026-07-23 — walk-in CASH & CARRY money is a `_direct` tx, not `_topup`.
    const m = row.txType.replace(/_(topup|direct)$/, "");
    return m === "split" ? "" : m;
  }
  if (row.paymentSplits && row.paymentSplits.length > 1) return "";
  const m = (row.paymentMode || "").toLowerCase();
  return m === "cash" || m === "upi" || m === "card" ? m : "";
}

function rowModeLabel(row: FixablePayRow): string {
  if (row.kind === "cover" || row.kind === "barbill") {
    if (row.txType === "split_topup" || row.txType === "split_direct") {
      const s = row.split || {};
      const parts: string[] = [];
      if (s.cash) parts.push(`Cash ₹${s.cash}`);
      if (s.upi) parts.push(`UPI ₹${s.upi}`);
      if (s.card) parts.push(`Card ₹${s.card}`);
      return `SPLIT (${parts.join(" + ") || "?"})`;
    }
    return row.txType.replace(/_(topup|direct)$/, "").toUpperCase();
  }
  if (row.paymentSplits && row.paymentSplits.length > 1) {
    return `SPLIT (${row.paymentSplits.map((s) => `${(s.method || "?").toUpperCase()} ₹${s.amount || 0}`).join(" + ")})`;
  }
  return (row.paymentMode || "?").toUpperCase();
}

export default function FixPaymentModal({ staffName, onClose }: {
  staffName: string; onClose: () => void;
}) {
  const tonight = getOperationalNightStr();
  const yesterday = prevNightOf(tonight);

  type Step = "search" | "confirm" | "approve" | "done";
  const [step, setStep] = useState<Step>("search");
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  const [partial, setPartial] = useState(false);
  const [rows, setRows] = useState<FixablePayRow[]>([]);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<FixablePayRow | null>(null);
  const [newMethod, setNewMethod] = useState<FixablePayMethod | null>(null);
  const [otpId, setOtpId] = useState<string | null>(null);
  const [otpSentTo, setOtpSentTo] = useState(0);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [doneMsg, setDoneMsg] = useState("");
  // One fetch per open; RETRY re-runs it. Guard against setState-after-close.
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = async () => {
    setLoading(true); setLoadErr(""); setPartial(false);
    try {
      const r = await fetchFixablePayments([tonight, yesterday]);
      if (alive.current) { setRows(r.rows); setPartial(r.partial); }
    } catch {
      if (alive.current) setLoadErr("Couldn't load settled payments — check the connection and retry.");
    } finally {
      if (alive.current) setLoading(false);
    }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((r) => {
      if (r.kind === "cover" || r.kind === "barbill") {
        return r.coverName.toLowerCase().includes(term)
          || r.coverPhone.includes(term)
          || r.coverRef.toLowerCase().includes(term)
          || r.staff.toLowerCase().includes(term)
          || (r.billNumber || "").toLowerCase().includes(term);
      }
      return r.tableId.toLowerCase().includes(term)
        || r.name.toLowerCase().includes(term)
        || r.phone.includes(term)
        || r.captainName.toLowerCase().includes(term)
        || (r.billNumber || "").toLowerCase().includes(term);
    });
  }, [rows, q]);

  const otpKey = sel
    ? `fixpay-${sel.kind === "table" ? sel.docId : sel.coverId + sel.txTimestamp}`
    : "fixpay";

  const beginApprove = async () => {
    if (!sel || !newMethod) return;
    setErr(""); setCode(""); setStep("approve"); setBusy(true);
    const res = await getManagerApprovalOtp({ by: staffName, tableId: otpKey });
    if (alive.current) {
      setOtpId(res.ok ? res.otpId : null);
      setOtpSentTo(res.ok ? res.sentTo : 0);
      setBusy(false);
    }
  };

  const applyFix = async () => {
    if (!sel || !newMethod || busy) return;
    const entered = code.trim();
    if (entered.length < 4) { setErr(MANAGER_APPROVAL_WHATSAPP_OTP ? "Enter the manager's WhatsApp code (or the Manager PIN)." : "Enter the Manager PIN."); return; }
    setBusy(true); setErr("");
    try {
      // PIN fallback FIRST — local, instant, always works for a present
      // manager (same order as the captain discount gate).
      let approvedVia = "";
      if (await checkManagerPin(entered)) approvedVia = "manager-pin";
      else if (otpId && await verifyManagerDiscountOtp(otpId, entered)) approvedVia = "whatsapp-otp";
      if (!approvedVia) {
        setErr(MANAGER_APPROVAL_WHATSAPP_OTP ? "❌ Code didn't match. Enter the WhatsApp OTP or the Manager PIN." : "❌ Wrong Manager PIN.");
        setBusy(false); setCode("");
        return;
      }
      const fromLabel = rowModeLabel(sel);
      if (sel.kind !== "table" && !isBaseMethod(newMethod)) {
        setErr("App tenders can only be set on table bills.");
        setBusy(false);
        return;
      }
      if (sel.kind === "cover") {
        if (!isBaseMethod(newMethod)) throw new Error("unreachable");
        await fixCoverTopupMethod({
          coverId: sel.coverId, txTimestamp: sel.txTimestamp, txType: sel.txType,
          newMethod, by: staffName,
        });
      } else if (sel.kind === "barbill") {
        // BAR cash & carry round bill — one atomic fix: the topup tx, the
        // cover's first-writer paymentMode/tenders (when they're this
        // round's), AND the posKOTs invoice the GST report reads.
        if (!isBaseMethod(newMethod)) throw new Error("unreachable");
        await fixBarRoundPaymentMode({
          coverId: sel.coverId, billNumber: sel.billNumber,
          txTimestamp: sel.txTimestamp, txType: sel.txType,
          newMethod, by: staffName,
        });
      } else {
        await fixTablePaymentMode({ docId: sel.docId, col: sel.col, newMethod, by: staffName });
      }
      clearManagerDiscountOtp(otpKey);
      // Audit trail — best-effort (the doc itself already carries fixed* stamps).
      try {
        await logAudit({
          action: "payment_mode_fixed",
          staffId: staffName, staffName, staffRole: "captain",
          ...(sel.kind === "table" ? { tableId: sel.tableId } : {}),
          details: {
            target: sel.kind,
            docId: sel.kind === "table" ? sel.docId : sel.coverId,
            ...(sel.kind === "table"
              ? { col: sel.col }
              : { ref: sel.coverRef, txTimestamp: sel.txTimestamp }),
            ...(sel.kind === "barbill" ? { billNumber: sel.billNumber } : {}),
            night: sel.night,
            amount: rowAmount(sel),
            from: fromLabel, to: newMethod, approvedVia,
          },
        });
      } catch { /* 🛟 audit is best-effort */ }
      // Past night → force Boss→Sales to recompute that night's tender pie.
      if (sel.night < tonight) await invalidateNightSummary(sel.night);
      const amt = rowAmount(sel);
      setDoneMsg(`₹${amt.toLocaleString("en-IN")} relabelled ${fromLabel} → ${METHOD_LABEL[newMethod].replace(/^\S+\s/, "")}${sel.night < tonight ? " (last night's report will recompute)" : ""}`);
      setStep("done");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't apply the fix — try again.");
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const S = {
    overlay: { position: "fixed" as const, inset: 0, background: "rgba(0,0,0,0.65)", zIndex: 4000, display: "flex", alignItems: "center", justifyContent: "center", padding: 14 },
    card: { width: "100%", maxWidth: 520, maxHeight: "88vh", overflowY: "auto" as const, background: "#fff", border: "3px solid #000", borderRadius: 16, padding: 18, fontFamily: "'Space Grotesk',sans-serif" },
    h: { fontSize: 17, fontWeight: 900 as const, color: "#000", marginBottom: 4 },
    sub: { fontSize: 12, fontWeight: 700 as const, color: "#6B6B6B", marginBottom: 12 },
    btn: (bg: string, fg = "#000") => ({ padding: "12px 16px", borderRadius: 10, background: bg, border: "2px solid #000", color: fg, fontSize: 13, fontWeight: 800 as const, cursor: "pointer" }),
    input: { width: "100%", padding: "12px 14px", borderRadius: 10, background: "#F4F4F0", border: "2px solid #000", color: "#000", fontSize: 14, outline: "none", boxSizing: "border-box" as const },
    err: { marginTop: 10, padding: "10px 12px", borderRadius: 10, background: "#FEE2E2", border: "2px solid #DC2626", color: "#991B1B", fontSize: 12, fontWeight: 800 as const },
  };

  return (
    <div style={S.overlay} onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div style={S.card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
          <div>
            <div style={S.h}>🛠 FIX PAYMENT MODE</div>
            <div style={S.sub}>Relabel HOW a settled payment was paid. Amount never changes. Tonight + last night only. Needs manager approval.</div>
          </div>
          <button onClick={onClose} disabled={busy} style={{ ...S.btn("#fff"), padding: "6px 12px" }}>✕</button>
        </div>

        {step === "search" && (
          <>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by bill no / name / phone / ref / table / staff" style={S.input} />
            {loading ? (
              <div style={{ padding: "26px 0", textAlign: "center", fontSize: 13, fontWeight: 800, color: "#6B6B6B" }}>Loading settled payments…</div>
            ) : loadErr ? (
              <>
                <div style={S.err}>{loadErr}</div>
                <button onClick={() => void load()} style={{ ...S.btn("#FF90E8"), width: "100%", marginTop: 10 }}>↻ RETRY</button>
              </>
            ) : partial && filtered.length === 0 ? (
              <>
                <div style={{ marginTop: 10, padding: "10px 12px", borderRadius: 10, background: "#FFF7CC", border: "2px solid #000", color: "#000", fontSize: 12, fontWeight: 800 }}>
                  ⚠️ Some payment records couldn't be loaded and nothing else was found — retry before concluding there's nothing to fix.
                </div>
                <button onClick={() => void load()} style={{ ...S.btn("#FF90E8"), width: "100%", marginTop: 10 }}>↻ RETRY</button>
              </>
            ) : filtered.length === 0 ? (
              <div style={{ padding: "26px 0", textAlign: "center", fontSize: 13, fontWeight: 700, color: "#6B6B6B" }}>
                No fixable payments found{q.trim() ? " for that search" : ""}.<br />
                <span style={{ fontSize: 11 }}>Online (Razorpay) top-ups and aggregator/comp settles can't be relabelled here.</span>
              </div>
            ) : (
              <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                {partial && (
                  <div style={{ padding: "8px 12px", borderRadius: 10, background: "#FFF7CC", border: "2px solid #000", color: "#000", fontSize: 11, fontWeight: 800 }}>
                    ⚠️ Some records couldn't be loaded — if the bill you need is missing, tap RETRY from a fresh open.
                  </div>
                )}
                {filtered.slice(0, 60).map((r) => {
                  const key = r.kind === "table" ? `t-${r.col}-${r.docId}`
                    : r.kind === "barbill" ? `b-${r.coverId}-${r.txTimestamp}`
                    : `c-${r.coverId}-${r.txTimestamp}`;
                  const isPast = r.night < tonight;
                  return (
                    <button key={key}
                      onClick={() => { setSel(r); setNewMethod(null); setErr(""); setStep("confirm"); }}
                      style={{ textAlign: "left", padding: "10px 12px", borderRadius: 10, background: "#F4F4F0", border: "2px solid #000", cursor: "pointer" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <span style={{ fontSize: 13, fontWeight: 900, color: "#000" }}>
                          {r.kind === "table"
                            ? `🍽 Table ${r.tableId}${r.name ? ` · ${r.name}` : ""}`
                            : `${r.kind === "barbill" ? "🧾" : "🍸"} ${r.coverName || r.coverRef}`}
                        </span>
                        <span style={{ fontSize: 13, fontWeight: 900, color: "#000" }}>₹{rowAmount(r).toLocaleString("en-IN")}</span>
                      </div>
                      {r.billNumber && (
                        <div style={{ fontSize: 11, fontWeight: 900, color: "#000", marginTop: 3 }}>
                          🧾 Bill {r.billNumber}
                        </div>
                      )}
                      <div style={{ fontSize: 11, fontWeight: 700, color: "#6B6B6B", marginTop: 3 }}>
                        {rowModeLabel(r)} · {fmtTimeIST(r.kind === "table" ? r.paidAt : r.txTimestamp)}
                        {isPast ? " · LAST NIGHT" : ""} · by {r.kind === "table" ? (r.captainName || "?") : (r.staff || "?")}
                        {r.kind === "table" ? " · table bill" : r.kind === "barbill" ? " · bar bill (cash & carry)"
                          : r.txType.endsWith("_direct") ? " · direct payment (walk-in bill)" : " · wallet recharge"}
                      </div>
                    </button>
                  );
                })}
                {filtered.length > 60 && (
                  <div style={{ fontSize: 11, fontWeight: 700, color: "#6B6B6B", textAlign: "center" }}>Showing first 60 — narrow the search.</div>
                )}
              </div>
            )}
          </>
        )}

        {step === "confirm" && sel && (
          <>
            <div style={{ padding: "12px 14px", borderRadius: 10, background: "#F4F4F0", border: "2px solid #000", marginBottom: 12 }}>
              <div style={{ fontSize: 14, fontWeight: 900, color: "#000" }}>
                {sel.kind === "table"
                  ? `🍽 Table ${sel.tableId}${sel.name ? ` · ${sel.name}` : ""}`
                  : `${sel.kind === "barbill" ? "🧾" : "🍸"} ${sel.coverName || sel.coverRef}`}
              </div>
              {sel.billNumber && (
                <div style={{ fontSize: 12, fontWeight: 900, color: "#000", marginTop: 4 }}>🧾 Bill {sel.billNumber}</div>
              )}
              <div style={{ fontSize: 12, fontWeight: 700, color: "#6B6B6B", marginTop: 4 }}>
                ₹{rowAmount(sel).toLocaleString("en-IN")} · currently {rowModeLabel(sel)}
                {sel.night < tonight ? " · LAST NIGHT" : " · TONIGHT"}
              </div>
            </div>
            <div style={{ fontSize: 12, fontWeight: 800, color: "#000", marginBottom: 8 }}>It was ACTUALLY paid by:</div>
            <div style={{ display: "flex", gap: 8 }}>
              {BASE_METHODS.map((m) => {
                const isCurrent = currentSingleMethod(sel) === m;
                const active = newMethod === m;
                return (
                  <button key={m} disabled={isCurrent}
                    onClick={() => { setNewMethod(m); setErr(""); }}
                    style={{ flex: 1, padding: "14px 8px", borderRadius: 10, border: "2px solid #000",
                      background: active ? "#000" : isCurrent ? "#E5E5E0" : "#fff",
                      color: active ? "#FF90E8" : isCurrent ? "#9A9A94" : "#000",
                      fontSize: 13, fontWeight: 900, cursor: isCurrent ? "not-allowed" : "pointer" }}>
                    {METHOD_LABEL[m]}{isCurrent ? " (current)" : ""}
                  </button>
                );
              })}
            </div>
            {/* 🆕 2026-07-31 (Khushi) — food-app tenders, TABLE BILLS only. */}
            {sel.kind === "table" && (
              <>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#6B6B6B", marginTop: 10, marginBottom: 6 }}>
                  …or the guest actually paid via a food app:
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {AGG_METHODS.map((m) => {
                    const active = newMethod === m;
                    return (
                      <button key={m}
                        onClick={() => { setNewMethod(m); setErr(""); }}
                        style={{ flex: 1, padding: "14px 8px", borderRadius: 10, border: "2px solid #000",
                          background: active ? "#000" : "#fff",
                          color: active ? "#FF90E8" : "#000",
                          fontSize: 13, fontWeight: 900, cursor: "pointer" }}>
                        {METHOD_LABEL[m]}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            <div style={{ fontSize: 11, fontWeight: 700, color: "#6B6B6B", marginTop: 8 }}>
              ⚠️ Only the label changes — the amount collected stays exactly the same.
            </div>
            {err && <div style={S.err}>{err}</div>}
            <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
              <button onClick={() => { setSel(null); setStep("search"); }} style={{ ...S.btn("#fff"), flex: 1 }}>← BACK</button>
              <button disabled={!newMethod} onClick={() => void beginApprove()}
                style={{ ...S.btn(newMethod ? "#FF90E8" : "#E5E5E0"), flex: 2, cursor: newMethod ? "pointer" : "not-allowed" }}>
                CONTINUE → MANAGER APPROVAL
              </button>
            </div>
          </>
        )}

        {step === "approve" && sel && newMethod && (
          <>
            <div style={{ padding: "12px 14px", borderRadius: 10, background: "#FFF7CC", border: "2px solid #000", marginBottom: 12, fontSize: 12, fontWeight: 800, color: "#000" }}>
              Relabel ₹{rowAmount(sel).toLocaleString("en-IN")}: {rowModeLabel(sel)} → {METHOD_LABEL[newMethod].replace(/^\S+\s/, "")}
            </div>
            <div style={{ fontSize: 12, fontWeight: 700, color: "#6B6B6B", marginBottom: 8 }}>
              {!MANAGER_APPROVAL_WHATSAPP_OTP ? "🔐 A present manager approves with the Manager PIN."
                : busy && !otpId ? "Sending WhatsApp code to the managers…"
                : otpId && otpSentTo > 0 ? `📲 A 6-digit code was WhatsApp'd to ${otpSentTo} manager phone${otpSentTo === 1 ? "" : "s"}. Enter it below — or a present manager can type the Manager PIN instead.`
                : "⚠️ WhatsApp code couldn't be sent right now — a present manager can approve with the Manager PIN."}
            </div>
            <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric" placeholder={MANAGER_APPROVAL_WHATSAPP_OTP ? "WhatsApp code or Manager PIN" : "Manager PIN"} autoFocus
              onKeyDown={(e) => e.key === "Enter" && void applyFix()} style={S.input} />
            {err && <div style={S.err}>{err}</div>}
            <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
              <button onClick={() => { setStep("confirm"); setErr(""); }} disabled={busy} style={{ ...S.btn("#fff"), flex: 1 }}>← BACK</button>
              <button onClick={() => void applyFix()} disabled={busy}
                style={{ ...S.btn("#23A094", "#fff"), flex: 2, opacity: busy ? 0.6 : 1 }}>
                {busy ? "APPLYING…" : "✅ APPROVE & FIX"}
              </button>
            </div>
          </>
        )}

        {step === "done" && (
          <>
            <div style={{ padding: "18px 14px", borderRadius: 10, background: "#DCFCE7", border: "2px solid #16A34A", textAlign: "center", marginBottom: 14 }}>
              <div style={{ fontSize: 15, fontWeight: 900, color: "#166534" }}>✅ PAYMENT MODE FIXED</div>
              <div style={{ fontSize: 12, fontWeight: 700, color: "#166534", marginTop: 6 }}>{doneMsg}</div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => { setSel(null); setNewMethod(null); setCode(""); setErr(""); setStep("search"); void load(); }}
                style={{ ...S.btn("#fff"), flex: 1 }}>FIX ANOTHER</button>
              <button onClick={onClose} style={{ ...S.btn("#FF90E8"), flex: 1 }}>DONE</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
