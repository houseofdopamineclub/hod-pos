import { useState } from "react";
import { checkMetaConnection, type MetaConnection } from "@/lib/meta-ads";

// Read-only Meta connection check. It only reads names and limits from Meta;
// it cannot create ads, change settings or spend money.

const card: React.CSSProperties = { background: "#fff", border: "2px solid #000", borderRadius: 8, padding: 16, marginBottom: 14 };
const btn: React.CSSProperties = { background: "#FF90E8", border: "2px solid #000", borderRadius: 8, padding: "8px 14px", fontWeight: 900, fontSize: 13, cursor: "pointer", color: "#000", boxShadow: "2px 2px 0 #000" };
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function Row({ label, ok, children }: { label: string; ok: boolean; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 10, padding: "6px 0", borderTop: "1px solid #ddd", alignItems: "baseline" }}>
      <span aria-hidden style={{ width: 20 }}>{ok ? "✅" : "❌"}</span>
      <b style={{ minWidth: 110 }}>{label}</b>
      <span style={{ flex: 1 }}>{children}</span>
    </div>
  );
}

export default function MetaConnectionCard() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [meta, setMeta] = useState<MetaConnection | null>(null);

  async function run() {
    setBusy(true); setError("");
    try { setMeta((await checkMetaConnection()).meta); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <div style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0, fontWeight: 900 }}>Meta connection</h3>
        <button type="button" style={btn} disabled={busy} onClick={run}>{busy ? "Checking…" : "Check Meta connection"}</button>
      </div>
      <div style={{ fontSize: 12, marginTop: 4 }}>Read-only: this only reads from Meta. It never creates ads or spends money.</div>
      {error && <div role="alert" style={{ marginTop: 10, color: "#B00020", fontWeight: 700 }}>{error}</div>}
      {meta && !meta.connected && "reason" in meta && (
        <div role="alert" style={{ marginTop: 10, color: "#B00020", fontWeight: 700 }}>The Meta key isn't stored in Firebase yet.</div>
      )}
      {meta && "adAccount" in meta && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontWeight: 900, marginBottom: 6, color: meta.connected ? "#0A7A2F" : "#B00020" }}>
            {meta.connected ? "Connected — everything the autopilot needs is reachable." : "Not fully connected — see the ❌ rows."}
          </div>
          <Row label="Robot user" ok={meta.systemUser.ok}>{meta.systemUser.ok ? meta.systemUser.name : meta.systemUser.error}</Row>
          <Row label="Ad account" ok={meta.adAccount.ok && meta.adAccount.status === "active"}>
            {meta.adAccount.ok ? (
              <>
                {meta.adAccount.name} · {meta.adAccount.status} · {meta.adAccount.currency}
                <div style={{ marginTop: 2 }}>
                  {meta.adAccount.spendLimit === null
                    ? <b style={{ color: "#B00020" }}>No account spending limit set — set ₹50,000 in Billing → Payment settings.</b>
                    : <>Spending limit {inr(meta.adAccount.spendLimit)} · spent {inr(meta.adAccount.spentTowardsLimit ?? 0)} · left {inr(meta.adAccount.remainingUnderLimit ?? 0)}</>}
                </div>
              </>
            ) : meta.adAccount.error}
          </Row>
          <Row label="Facebook Page" ok={meta.page.ok}>{meta.page.ok ? meta.page.name : meta.page.error}</Row>
          <Row label="Instagram" ok={meta.instagram.ok}>{meta.instagram.ok ? "@" + meta.instagram.username : meta.instagram.error}</Row>
          <Row label="Pixel" ok={meta.pixel.ok}>
            {meta.pixel.ok ? <>{meta.pixel.name}{meta.pixel.lastFired ? ` · last activity ${when(meta.pixel.lastFired)}` : ""}</> : meta.pixel.error}
          </Row>
        </div>
      )}
    </div>
  );
}
