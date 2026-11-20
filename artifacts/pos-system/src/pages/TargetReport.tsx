import { useCallback, useEffect, useRef, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { targetRequest, type TargetDashboard, type TargetMetric } from "@/lib/target-report-client";
import { refreshTargetNight, prepareTargetHistory } from "@/lib/target-history";
import { getOperationalNightStr } from "@/lib/utils-pos";
import "./target-report.css";

const fmtVal = (v: number | null, unit: "money" | "count") => {
  if (v === null || v === undefined) return null;
  if (unit === "count") return Math.round(v).toLocaleString("en-IN");
  return "\u20B9" + (v / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 });
};
const fmtTime = (s: string | null) => s ? new Date(s).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : null;

function Val({ v, unit, id }: { v: number | null; unit: "money" | "count"; id: string }) {
  const f = fmtVal(v, unit);
  return f === null ? <span className="tr-na" data-testid={id}>Unavailable</span> : <span data-testid={id}>{f}</span>;
}

function MetricCard({ m, live }: { m: TargetMetric; live: boolean }) {
  const ach = m.actual !== null && m.target ? (m.actual / m.target) * 100 : null;
  const gapNow = live && m.actual !== null && m.expected ? m.actual - m.expected : null;
  const pctNow = gapNow !== null && m.expected ? (gapNow / m.expected) * 100 : null;
  const pct = ach !== null ? Math.min(1, Math.max(0, ach / 100)) : null;
  const exp = live && m.expected !== null && m.target ? Math.min(1, m.expected / m.target) : null;
  const signed = (v: number) => (v >= 0 ? "+" : "-") + fmtVal(Math.abs(v), m.unit);
  return (
    <div className="tr-metric" data-testid={`card-metric-${m.key}`}>
      <div className="tr-metric-top">
        <span className="tr-label">{m.label}</span>
        {ach !== null ? <span className="tr-pill" data-testid={`text-achievement-${m.key}`}>{ach.toFixed(1)}% achieved</span> : <span className="tr-pill warn">No target</span>}
      </div>
      <div className="tr-big"><Val v={m.actual} unit={m.unit} id={`text-actual-${m.key}`} /></div>
      <div className="tr-grid3">
        <div className="tr-cell"><span>Full night target</span><b><Val v={m.target} unit={m.unit} id={`text-target-${m.key}`} /></b></div>
        <div className="tr-cell"><span>Expected by now</span><b>{!live ? <span className="tr-na">No live pace</span> : m.paceSamples < 1 ? <span className="tr-na">Pace building</span> : <Val v={m.expected} unit={m.unit} id={`text-expected-${m.key}`} />}</b></div>
        <div className="tr-cell"><span>Vs expected now</span><b className={gapNow === null ? "" : gapNow >= 0 ? "tr-pos" : "tr-neg"} data-testid={`text-gap-now-${m.key}`}>{gapNow === null ? <span className="tr-na">{live ? "Unavailable" : "No live pace"}</span> : <>{signed(gapNow)}{pctNow !== null && <small> ({pctNow >= 0 ? "+" : ""}{pctNow.toFixed(1)}%)</small>}</>}</b></div>
      </div>
      <div className="tr-sub" style={{ marginTop: 4 }} data-testid={`text-gap-full-${m.key}`}>
        Vs full night: {m.gap === null ? "Unavailable" : signed(m.gap)}{m.gap !== null && m.percentage !== null ? ` (${m.percentage >= 0 ? "+" : ""}${m.percentage.toFixed(1)}%)` : ""}
      </div>
      {pct !== null && (
        <div className="tr-bar" aria-hidden="true"><i style={{ transform: `scaleX(${pct})`, width: "100%" }} />{exp !== null && <em style={{ left: `${exp * 100}%` }} />}</div>
      )}
      {live && m.paceSamples > 0 && m.paceSamples < 3 && <div className="tr-sub" style={{ marginTop: 4 }}>Pace from {m.paceSamples} past night{m.paceSamples === 1 ? "" : "s"} only</div>}
    </div>
  );
}

export default function TargetReport() {
  const [night, setNight] = useState(getOperationalNightStr());
  const [data, setData] = useState<TargetDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [progress, setProgress] = useState("");
  const [histStart, setHistStart] = useState("");
  const [metric, setMetric] = useState<"owner_total" | "net">("owner_total");
  const [confirmSetup, setConfirmSetup] = useState(false);
  const [confirmLock, setConfirmLock] = useState(false);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const busyRef = useRef(false);
  const nightRef = useRef(night); nightRef.current = night;
  const initFor = useRef<number | null>(null);

  const serial = useCallback(<T,>(fn: () => Promise<T>) => {
    const p = chain.current.then(fn, fn);
    chain.current = p.catch(() => undefined);
    return p;
  }, []);

  const inflight = useRef(false);
  const followCurrent = useRef(true);
  const lastUid = useRef<string | null | undefined>(undefined);

  const load = useCallback((withRefresh: boolean) => {
    if (inflight.current) return chain.current;
    inflight.current = true;
    return serial(async () => {
      const n = nightRef.current;
      const uid = auth.currentUser?.uid ?? null;
      const fresh = () => n === nightRef.current && (auth.currentUser?.uid ?? null) === uid;
      try {
        if (withRefresh && uid) await refreshTargetNight(n);
        const d = await targetRequest("dashboard", { night: n });
        if (!fresh()) return;
        setData(d); setError("");
        if (initFor.current !== d.settings.revision) {
          initFor.current = d.settings.revision;
          setHistStart(d.settings.historyStart || ""); setMetric(d.settings.metric || "owner_total");
        }
      } catch (e: any) { if (fresh()) { setData(null); setError(e?.message || "Target report unavailable"); } }
      finally {
        inflight.current = false;
        if (fresh()) setLoading(false);
        else void load(true); // A date/account change during the read must load its own data.
      }
    });
  }, [serial]);

  useEffect(() => { setLoading(true); setData(null); setError(""); load(true); }, [night, load]);
  useEffect(() => onAuthStateChanged(auth, (u) => {
    const uid = u?.uid ?? null;
    if (lastUid.current === undefined) { lastUid.current = uid; return; }
    if (uid === lastUid.current) return;
    lastUid.current = uid;
    setData(null); setError(""); initFor.current = null; setLoading(true); load(true);
  }), [load]);
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState !== "visible" || busyRef.current) return;
      const cur = getOperationalNightStr();
      if (followCurrent.current && nightRef.current !== cur) { setNight(cur); return; }
      load(nightRef.current === cur);
    }, 60_000);
    return () => clearInterval(t);
  }, [load]);
  const pickNight = (v: string) => { if (!v) return; followCurrent.current = v === getOperationalNightStr(); setNight(v); };
  const live = night === getOperationalNightStr();

  const run = async (name: string, fn: () => Promise<unknown>, done: string) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(name); setMsg(""); setProgress("");
    try { await serial(fn); setMsg(done); } catch (e: any) { setMsg("Failed: " + (e?.message || e)); }
    finally { busyRef.current = false; setBusy(null); await load(false); }
  };

  const s = data?.settings;
  const histMissing = (data?.missingHistory?.length || 0) > 0;
  const fmt = (v: number | null) => fmtVal(v, "money") ?? "Unavailable";

  return (
    <div className="tr" data-testid="page-target-report">
      <div className="tr-card">
        <div className="tr-head">
          <div><h2 className="tr-title">Tonight vs target</h2>
            <div className="tr-sub" data-testid="text-source-time">Source {fmtTime(data?.sourceAt ?? null) ?? "unavailable"} {data ? ` / generated ${fmtTime(data.generatedAt)}` : ""}</div></div>
          <div className="tr-row">
            <input type="date" aria-label="Operational night" data-testid="input-night" className="tr-btn" value={night} onChange={(e) => pickNight(e.target.value)} />
            <button className="tr-btn pink" data-testid="button-refresh-live" disabled={!!busy}
              onClick={() => run("refresh", () => refreshTargetNight(night), "Selected night's figures refreshed")}>{busy === "refresh" ? "Refreshing" : "Refresh figures"}</button>
          </div>
        </div>
        {data && <div className="tr-row" style={{ marginTop: 8 }}>
          <span className={`tr-pill ${/stale|error/i.test(data.status) ? "bad" : /provisional|building|incomplete/i.test(data.status) ? "warn" : "ok"}`} data-testid="status-report">{data.status}</span>
          {data.plan && <span className="tr-pill pink" data-testid="text-benchmark">Benchmark {data.plan.benchmarkMonth}</span>}
          {s && <span className="tr-pill">{s.metric === "owner_total" ? "Owner total" : "Net"}</span>}
        </div>}
        <div role="status" aria-live="polite">{msg && <div className={`tr-note ${msg.startsWith("Failed") ? "bad" : "info"}`} style={{ marginTop: 8, marginBottom: 0 }} data-testid="status-action">{msg}</div>}</div>
      </div>

      {loading && !data && <div className="tr-metrics" aria-busy="true">{[0, 1, 2, 3].map(i => <div key={i} className="tr-skel" />)}</div>}
      {error && !loading && <div className="tr-note bad" role="alert" data-testid="status-error">{error} <button className="tr-btn" style={{ marginLeft: 8 }} onClick={() => { setLoading(true); load(true); }} data-testid="button-retry">Retry</button></div>}

      {data && <>
        {data.warnings.map((w, i) => <div key={i} className="tr-note" data-testid={`text-warning-${i}`}>{w}</div>)}
        <div className="tr-note info">Figures depend on the nightly snapshot. If the snapshot has not run, actuals stay provisional.</div>
        {histMissing && <div className="tr-note" data-testid="text-missing-history">History incomplete: {data.missingHistory.join(", ")}. Targets may be unavailable until history is prepared.</div>}

        <div className="tr-metrics" style={{ marginBottom: 12 }}>{data.metrics.map(m => <MetricCard key={m.key} m={m} live={live} />)}</div>

        <div className="tr-card" data-testid="card-month">
          <h3 className="tr-title" style={{ fontSize: 13 }}>Month to date {data.night.slice(0, 7)}</h3>
          <dl className="tr-dl" style={{ marginTop: 6 }}>
            <dt>Month target</dt><dd>{fmt(data.month.target)}</dd>
            <dt>Target to date</dt><dd>{fmt(data.month.targetToDate)}</dd>
            <dt>Actual</dt><dd>{fmt(data.month.actual)}</dd>
            <dt>Remaining</dt><dd>{fmt(data.month.remaining)}</dd>
            {data.plan && <><dt>Highest benchmark</dt><dd>{data.plan.benchmarkMonth} ({fmt(data.plan.total)})</dd>
              <dt>Frozen</dt><dd>{fmtTime(data.plan.lockedAt)}</dd></>}
          </dl>
          {data.month.missing.length > 0 && <div className="tr-note" style={{ marginTop: 8 }}>Missing nights: {data.month.missing.join(", ")}</div>}
          {!data.plan && <div style={{ marginTop: 8 }}>
            {!confirmLock ? <button className="tr-btn dark" data-testid="button-freeze" disabled={!!busy || !s?.confirmed} onClick={() => setConfirmLock(true)}>Freeze targets</button> : <>
              <div className="tr-note">Freezing locks this month's benchmarks; they will not change afterward. {histMissing || data.month.missing.length ? "Incomplete history will block freezing." : ""}</div>
              <div className="tr-row">
                <button className="tr-btn dark" data-testid="button-confirm-freeze" disabled={!!busy}
                  onClick={() => { setConfirmLock(false); run("lock", () => targetRequest("lockPlan", { month: night.slice(0, 7) }), "Targets frozen"); }}>Confirm freeze</button>
                <button className="tr-btn" onClick={() => setConfirmLock(false)} data-testid="button-cancel-freeze">Cancel</button>
              </div></>}
          </div>}
        </div>

        <div className="tr-card" data-testid="card-setup">
          <h3 className="tr-title" style={{ fontSize: 13 }}>Setup</h3>
          <div className="tr-row" style={{ marginTop: 8, alignItems: "flex-end" }}>
            <label className="tr-field">History start<input type="month" value={histStart} onChange={e => setHistStart(e.target.value)} data-testid="input-history-start" /></label>
            <label className="tr-field">Metric<select value={metric} onChange={e => setMetric(e.target.value as "owner_total" | "net")} data-testid="select-metric">
              <option value="owner_total">Owner total (net + entry + unredeemed)</option><option value="net">Net</option></select></label>
          </div>
          <label className="tr-row" style={{ marginTop: 8, fontWeight: 700, fontSize: 12 }}>
            <input type="checkbox" checked={confirmSetup} onChange={e => setConfirmSetup(e.target.checked)} data-testid="checkbox-confirm-setup" /> I confirm these settings are correct
          </label>
          <div className="tr-row" style={{ marginTop: 8 }}>
            <button className="tr-btn pink" data-testid="button-save-settings" disabled={!!busy || !confirmSetup || !/^\d{4}-\d{2}$/.test(histStart)}
              onClick={() => run("save", () => targetRequest("saveSettings", { historyStart: histStart, metric, confirmed: true, revision: s?.revision ?? 0 }), "Settings saved").then(() => setConfirmSetup(false))}>Save settings</button>
            <button className="tr-btn" data-testid="button-prepare-history" disabled={!!busy || !s?.confirmed || !s.historyStart}
              onClick={() => run("prepare", () => prepareTargetHistory(s!.historyStart, (t: string) => setProgress(t)), "History prepared")}>{busy === "prepare" ? "Preparing" : "Prepare history"}</button>
          </div>
          {busy === "prepare" && <div className="tr-progress" role="status" aria-live="polite" data-testid="text-progress">{progress || "Starting"}</div>}
          {s && !s.confirmed && <div className="tr-note" style={{ marginTop: 8 }}>Settings not yet confirmed by the owner.</div>}
        </div>

        <div className="tr-card" data-testid="card-whatsapp">
          <div className="tr-head"><h3 className="tr-title" style={{ fontSize: 13 }}>WhatsApp summary</h3>
            <span className={`tr-pill ${data.template.approved ? "ok" : "warn"}`} data-testid="status-template">{data.template.approved ? "Approved" : "Not approved"}</span></div>
          <div className="tr-sub" style={{ marginTop: 6 }}>Template name</div>
          <div style={{ fontFamily: "Menlo, monospace", fontWeight: 700 }} data-testid="text-template-name">{data.template.name}</div>
          <div className="tr-sub" style={{ marginTop: 6 }}>Template body</div>
          <pre className="tr-pre" data-testid="text-template-body">{data.template.body}</pre>
          <div className="tr-sub" style={{ marginTop: 6 }}>Tonight preview</div>
          <pre className="tr-pre" data-testid="text-preview">{data.preview}</pre>
          <div className="tr-sub" style={{ marginTop: 6 }}>Recipients follow the existing morning report setup.</div>
          <div className="tr-row" style={{ marginTop: 8 }}>
            <button className="tr-btn" data-testid="button-verify-template" disabled={!!busy}
              onClick={() => run("verify", () => targetRequest("verifyTemplate"), "Template status checked")}>Check template status</button>
            <button className={`tr-btn ${s?.enabled ? "" : "pink"}`} data-testid="button-toggle-enabled" disabled={!!busy || !data.template.approved || !s?.confirmed}
              onClick={() => run("enable", () => targetRequest("setEnabled", { enabled: !s!.enabled, revision: s!.revision }), s!.enabled ? "Summary disabled" : "Summary enabled")}>{s?.enabled ? "Disable summary" : "Enable summary"}</button>
          </div>
        </div>
      </>}
    </div>
  );
}
