import { useEffect, useRef, useState } from "react";
import type React from "react";
import type { ListingEvent } from "@/lib/event-listing";
import { districtAction, type DistrictStatus, type DistrictAuth } from "@/lib/district-listing";

// Compact, neutral District batch panel. Every call goes through districtAction.
// Auto-advance runs only while mounted and the batch is "running"; one action per step.

const S = {
  wrap: { border: "1px solid #999", borderRadius: 6, background: "#fafaf7", padding: 10, fontSize: 13, display: "grid", gap: 10 } as React.CSSProperties,
  btn: { border: "1px solid #666", borderRadius: 4, background: "#fff", padding: "4px 10px", fontSize: 12, fontWeight: 600, cursor: "pointer", color: "#111" } as React.CSSProperties,
  input: { border: "1px solid #888", borderRadius: 4, padding: "4px 8px", fontSize: 16, width: 120, background: "#fff", color: "#111" } as React.CSSProperties,
  row: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" } as React.CSSProperties,
  muted: { color: "#555", fontSize: 12 } as React.CSSProperties,
  th: { textAlign: "left", padding: "4px 6px", borderBottom: "1px solid #bbb", fontSize: 11, textTransform: "uppercase", color: "#444" } as React.CSSProperties,
  td: { padding: "4px 6px", borderBottom: "1px solid #e2e2e2", verticalAlign: "top" } as React.CSSProperties,
};

const ROW_LABEL: Record<string, string> = {
  queued: "Queued", draft: "Draft saved", ready: "Ready", review: "In review",
  awaiting_venue_approval: "Awaiting venue approval", live: "Live", rejected: "Rejected", error: "Failed — see reason", unknown: "Outcome unconfirmed", needs_attention: "Needs attention",
};
const BATCH_LABEL: Record<string, string> = {
  running: "Running", waiting_login: "Waiting for login code", completed: "Processing finished", needs_attention: "Some events need attention — see results below", cancelled: "Cancelled", expired: "Expired",
};
const HEX24 = /^[a-f0-9]{24}$/i;
const keyOf = (e: { eventId: string; date: string }) => `${e.date}_${e.eventId}`;

function authText(a: DistrictAuth) {
  if (a.reconnectRequired) return "Reconnect once for the updated listing flow";
  if (a.verified) return "Verified";
  if (a.expired) return "Expired";
  if (a.pending) return "Code requested";
  return "Not verified";
}

export default function DistrictListingPanel({ events }: { events: ListingEvent[] }) {
  const [status, setStatus] = useState<DistrictStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [otp, setOtp] = useState<{ publisher: string; partner: string }>({ publisher: "", partner: "" });
  const [auto, setAuto] = useState(false);
  const [confirm, setConfirm] = useState<"" | "submit" | "approve" | "cancel">("");
  const mounted = useRef(true);
  const autoRef = useRef(false);
  autoRef.current = auto;

  const upcoming = events.filter(e => !e.past);
  const chosen = upcoming.filter(e => picked[keyOf(e)] === true);
  const batch = status?.batch ?? null;
  const active = !!batch && (batch.status === "running" || batch.status === "waiting_login");

  async function run(name: string, action: string, data: Record<string, unknown> = {}) {
    setBusy(name); setError("");
    try {
      const s = await districtAction(action, data);
      if (mounted.current) setStatus(s);
      return s;
    } catch (e: any) {
      if (mounted.current) { setError(e?.message || "District request failed."); setAuto(false); }
      return null;
    } finally { if (mounted.current) setBusy(""); }
  }

  async function refresh() {
    setLoadError("");
    setBusy("status");
    try { const s = await districtAction("status"); if (mounted.current) setStatus(s); }
    catch (e: any) { if (mounted.current) setLoadError(e?.message || "Could not load District status."); }
    finally { if (mounted.current) setBusy(""); }
  }

  useEffect(() => { mounted.current = true; refresh(); return () => { mounted.current = false; }; }, []);

  // Auto-advance loop: one advance per step, only while running.
  useEffect(() => {
    if (!auto || busy || !batch) return;
    if (batch.status !== "running") { setAuto(false); return; }
    const t = setTimeout(() => {
      if (!mounted.current || !autoRef.current) return;
      run("advance", "advance", { batchId: batch.id });
    }, 1500);
    return () => clearTimeout(t);
  }, [auto, busy, batch]);

  async function start(m: "draft" | "submit") {
    setConfirm("");
    const s = await run("start", "start", { events: chosen.map(e => ({ eventId: e.eventId, date: e.date })), mode: m, approveVenue: m === "submit", useReference: true });
    if (s?.batch?.status === "running") setAuto(true);
  }

  async function verify(kind: "publisher" | "partner") {
    const code = otp[kind];
    const s = await run(`verify-${kind}`, "verifyOtp", { kind, otp: code });
    if (s?.batch?.status === "running") setAuto(true);
    setOtp(o => ({ ...o, [kind]: "" }));
  }

  const dis = !!busy;

  if (!status && busy === "status") return <div style={S.wrap} data-testid="district-loading"><span style={S.muted}>Loading District status…</span></div>;
  if (!status) return (
    <div style={S.wrap} data-testid="district-load-error">
      <span style={{ color: "#8a1c1c" }}>{loadError || "District status unavailable."}</span>
      <div><button style={S.btn} onClick={refresh} data-testid="button-district-retry">Retry</button></div>
    </div>
  );

  return (
    <div style={S.wrap} data-testid="district-panel">
      {/* Auth */}
      {(["publisher", "partner"] as const).map(kind => {
        const a = status[kind];
        const numeric = kind === "publisher";
        const valid = numeric ? /^\d{6}$/.test(otp[kind]) : /^[a-z0-9]{6}$/i.test(otp[kind]);
        return (
          <div key={kind} style={S.row}>
            <b style={{ width: 80, textTransform: "capitalize" }}>{kind}</b>
            <span data-testid={`status-district-${kind}`} style={S.muted}>{authText(a)}</span>
            {a.pending && a.alertSent === false && <span style={S.muted}>Check HOD email for the code. WhatsApp alert was not delivered.</span>}
            {a.verified && <button style={S.btn} disabled={dis} onClick={() => run(`otp-${kind}`, "requestOtp", { kind })}>Reconnect</button>}
            {!a.verified && <>
              <button style={S.btn} disabled={dis} onClick={() => run(`otp-${kind}`, "requestOtp", { kind })} data-testid={`button-request-${kind}`}>
                {busy === `otp-${kind}` ? "Requesting…" : "Request code"}
              </button>
              {a.pending && <>
                <input style={S.input} aria-label={`${kind} code`} autoComplete="one-time-code" maxLength={6}
                  inputMode={numeric ? "numeric" : "text"} value={otp[kind]} data-testid={`input-otp-${kind}`}
                  onChange={e => { const v = numeric ? e.target.value.replace(/\D/g, "") : e.target.value.replace(/[^a-z0-9]/gi, ""); setOtp(o => ({ ...o, [kind]: v.slice(0, 6) })); }} />
                <button style={S.btn} disabled={dis || !valid} onClick={() => verify(kind)} data-testid={`button-verify-${kind}`}>
                  {busy === `verify-${kind}` ? "Verifying…" : "Verify"}
                </button>
              </>}
            </>}
          </div>
        );
      })}

      {/* Start */}
      {!active && (
        <div style={{ display: "grid", gap: 6, borderTop: "1px solid #ddd", paddingTop: 8 }}>
          <span style={S.muted}>1. Select events from the list above ({upcoming.length}). Past events are excluded.</span>
          <span style={S.muted}>Select dates, then submit. Drafts, artwork, tickets and matching HOD approval are handled together. District decides when each event goes live.</span>
          <label style={S.row}><input type="checkbox" disabled={dis || !upcoming.length}
            checked={!!upcoming.length && chosen.length === upcoming.length}
            onChange={e => setPicked(Object.fromEntries(upcoming.map(v => [keyOf(v), e.target.checked])))} /> Select all dates</label>
          {upcoming.length === 0 ? <span style={S.muted} data-testid="text-district-empty">No upcoming events loaded. Use Show events above.</span> : (
            <div style={{ display: "grid", gap: 2, maxHeight: 180, overflowY: "auto" }}>
              {upcoming.map(e => {
                const k = keyOf(e);
                return <label key={k} style={{ ...S.row, gap: 6 }}>
                  <input type="checkbox" checked={picked[k] === true} disabled={dis} data-testid={`checkbox-district-${k}`}
                    onChange={ev => setPicked(p => ({ ...p, [k]: ev.target.checked }))} />
                  <span>{e.date} · {e.title}</span>
                </label>;
              })}
            </div>
          )}
          <div style={S.row}>
            <button style={{ ...S.btn, background: "#111", color: "#fff", padding: "10px 14px" }} disabled={dis || !chosen.length} data-testid="button-district-start"
              onClick={() => setConfirm("submit")}>
              {busy === "start" ? "Starting…" : `Submit selected to District (${chosen.length})`}
            </button>
          </div>
          <details><summary style={S.muted}>Optional: save drafts without submitting</summary>
            <button style={S.btn} disabled={dis || !chosen.length} onClick={() => start("draft")}>Save selected as drafts only</button><p style={S.muted}>Missing overview fields reuse the completed 11 November HOD listing settings. No submission or venue approval.</p>
          </details>
        </div>
      )}

      {confirm && (
        <div style={{ border: "1px solid #444", borderRadius: 4, padding: 8, background: "#fff" }} data-testid="district-confirm">
          <div style={{ marginBottom: 6 }}>
            {confirm === "submit" && `Submit ${chosen.length} selected event(s) and approve only matching HOD venue requests? Missing category, venue-guide, contact and saved payout selection will reuse your completed 11 November HOD listing. All events use Bollywood, Hip-Hop and Electronic, as instructed. Blank Instagram links use HOD's profile. Other manual settings are preserved. No contracts are signed or bank details changed. District decides when each event goes live. Login codes may be required.`}
            {confirm === "approve" && "Approve the events awaiting venue approval on District? This makes them eligible to go live."}
            {confirm === "cancel" && "Cancel this batch? Work already sent to District is not undone."}
          </div>
          <div style={S.row}>
            <button style={S.btn} disabled={dis} data-testid="button-confirm-yes" onClick={() => {
              if (confirm === "submit") start("submit");
              else if (batch) { const a = confirm; setConfirm(""); if (a === "cancel") setAuto(false); run(a, a, { batchId: batch.id }); }
            }}>Confirm</button>
            <button style={S.btn} onClick={() => setConfirm("")} data-testid="button-confirm-no">Back</button>
          </div>
        </div>
      )}

      {/* Batch */}
      {batch ? (
        <div style={{ display: "grid", gap: 6, borderTop: "1px solid #ddd", paddingTop: 8 }}>
          <div style={S.row}>
            <b data-testid="status-district-batch">{batch.status === "completed"
              ? batch.events.some(e => ["error", "unknown", "rejected", "needs_attention"].includes(e.state))
                ? `${batch.events.filter(e => ["error", "unknown", "rejected", "needs_attention"].includes(e.state)).length} event(s) need attention — see results below`
                : "Processing finished — see each event’s status below"
              : BATCH_LABEL[batch.status] || batch.status}</b>
            <span style={S.muted}>Mode: {batch.mode} · Expires {new Date(batch.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</span>
          </div>
          {auto && <span style={S.muted}>Progressing. Keep this panel open; it stops when closed or idle.</span>}
          {!auto && batch.status === "running" && <span style={S.muted}>Paused. Press Resume to continue this batch.</span>}
          {batch.status === "waiting_login" && <span style={S.muted}>Verify the requested login code above to continue. If paused after reloading, press Resume.</span>}
          <div style={S.row}>
            {active && !auto && <button style={S.btn} disabled={dis} data-testid="button-district-resume"
              onClick={async () => { const s = await run("advance", "advance", { batchId: batch.id }); if (s?.batch?.status === "running") setAuto(true); }}>
              {busy === "advance" ? "Resuming…" : "Resume"}</button>}
            {auto && <button style={S.btn} onClick={() => setAuto(false)} data-testid="button-district-pause">Pause</button>}
            <button style={S.btn} disabled={dis} onClick={() => run("check", "check", { batchId: batch.id })} data-testid="button-district-check">
              {busy === "check" ? "Checking…" : "Check District status"}</button>
            {batch.events.some(e => e.state === "awaiting_venue_approval") &&
              <button style={S.btn} disabled={dis} onClick={() => setConfirm("approve")} data-testid="button-district-approve">
                {busy === "approve" ? "Approving…" : "Approve…"}</button>}
            {active && <button style={S.btn} disabled={dis} onClick={() => setConfirm("cancel")} data-testid="button-district-cancel">Cancel batch</button>}
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead><tr><th style={S.th}>Date</th><th style={S.th}>Event</th><th style={S.th}>Stage</th><th style={S.th}>Price stag/couple</th><th style={S.th}>Link</th></tr></thead>
              <tbody>
                {batch.events.map(e => (
                  <tr key={keyOf(e)} data-testid={`row-district-${keyOf(e)}`}>
                    <td style={S.td}>{e.date}</td>
                    <td style={S.td}>{e.title}</td>
                    <td style={S.td}>
                      {ROW_LABEL[e.state] || e.state}
                      {e.message && <div style={{ color: e.state === "error" || e.state === "rejected" ? "#8a1c1c" : "#555" }}>{e.message}</div>}
                    </td>
                    <td style={S.td}>{e.prices ? `₹${e.prices.stag} / ₹${e.prices.couple}` : "—"}</td>
                    <td style={S.td}>{e.districtId && HEX24.test(e.districtId)
                      ? <a href={`https://publish.district.in/manage/${e.districtId}`} target="_blank" rel="noopener noreferrer">Publisher</a> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : <span style={S.muted} data-testid="text-district-nobatch">No District batch saved.</span>}

      {error && <div style={{ color: "#8a1c1c" }} role="alert" data-testid="text-district-error">{error}</div>}
      <div><button style={S.btn} disabled={dis} onClick={refresh} data-testid="button-district-refresh">{busy === "status" ? "Refreshing…" : "Refresh"}</button></div>
    </div>
  );
}
