import { useCallback, useEffect, useRef, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { targetRequest, type TargetDashboard, type TargetMetric } from "@/lib/target-report-client";
import { getOperationalNightStr } from "@/lib/utils-pos";
import TargetGraphs, { type TargetGraph } from "./TargetGraphs";
import "./target-report.css";

type Dash = TargetDashboard & { graph?: TargetGraph | null; progress?: { remaining: number } | null };
type Held = { key: string; d: Dash; at: number };

const fmtVal = (v: number | null | undefined, unit: "money" | "count") => {
  if (v === null || v === undefined) return null;
  if (unit === "count") return Math.round(v).toLocaleString("en-IN");
  return "\u20B9" + Math.round(v / 100).toLocaleString("en-IN");
};
const fmtTime = (s: string | null) => s ? new Date(s).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : null;
const fmtNight = (n: string) => { const d = new Date(n + "T12:00:00"); return isNaN(d.getTime()) ? n : d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" }); };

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
        {ach !== null ? <span className="tr-pill" data-testid={`text-achievement-${m.key}`}>{ach.toFixed(1)}%</span> : <span className="tr-pill warn">No target</span>}
      </div>
      <div className="tr-big"><Val v={m.actual} unit={m.unit} id={`text-actual-${m.key}`} /></div>
      {pct !== null && (
        <div className="tr-bar" aria-hidden="true"><i style={{ transform: `scaleX(${pct})`, width: "100%" }} />{exp !== null && <em style={{ left: `${exp * 100}%` }} />}</div>
      )}
      <div className="tr-grid3">
        <div className="tr-cell"><span>Target</span><b><Val v={m.target} unit={m.unit} id={`text-target-${m.key}`} /></b></div>
        <div className="tr-cell"><span>Expected now</span><b>{!live ? <span className="tr-na">Night closed</span> : m.paceSamples < 1 ? <span className="tr-na">No pace yet</span> : <Val v={m.expected} unit={m.unit} id={`text-expected-${m.key}`} />}</b></div>
        <div className="tr-cell"><span>{live ? "Vs expected" : "Vs target"}</span><b className={(live ? gapNow : m.gap) === null ? "" : (live ? gapNow! : m.gap!) >= 0 ? "tr-pos" : "tr-neg"} data-testid={`text-gap-now-${m.key}`}>
          {live
            ? gapNow === null ? <span className="tr-na">Unavailable</span> : <>{signed(gapNow)}{pctNow !== null && <small> {pctNow >= 0 ? "+" : ""}{pctNow.toFixed(1)}%</small>}</>
            : m.gap === null ? <span className="tr-na">Unavailable</span> : <>{signed(m.gap)}{m.percentage !== null && <small> {m.percentage >= 0 ? "+" : ""}{m.percentage.toFixed(1)}%</small>}</>}
        </b></div>
      </div>
    </div>
  );
}

export default function TargetReport() {
  const [night, setNight] = useState(getOperationalNightStr());
  const [held, setHeld] = useState<Held | null>(null);
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const nightRef = useRef(night); nightRef.current = night;
  const gen = useRef(0); // bumps on every date/account change; responses from older generations are dropped
  const pending = useRef(false);
  const followCurrent = useRef(true);
  const lastUid = useRef<string | null | undefined>(undefined);

  const load = useCallback(() => {
    if (pending.current) return; // one queued request at a time
    pending.current = true;
    const run = async () => {
      pending.current = false;
      const g = gen.current, n = nightRef.current, uid = auth.currentUser?.uid ?? null;
      const fresh = () => g === gen.current && n === nightRef.current && (auth.currentUser?.uid ?? null) === uid;
      try {
        const d = await targetRequest<Dash>("dashboard", { night: n });
        if (!fresh() || d.night !== n) return;
        setHeld({ key: `${uid}|${n}`, d, at: Date.now() }); setStale(false); setError("");
      } catch (e: any) {
        if (!fresh()) return;
        setStale(true); setError(e?.message || "Dashboard unavailable");
      } finally { if (fresh()) setLoading(false); }
    };
    const p = chain.current.then(run, run);
    chain.current = p.catch(() => undefined);
  }, []);

  const reset = useCallback(() => { gen.current++; setHeld(null); setStale(false); setError(""); setLoading(true); load(); }, [load]);

  useEffect(() => { reset(); }, [night, reset]);
  useEffect(() => onAuthStateChanged(auth, (u) => {
    const uid = u?.uid ?? null;
    if (lastUid.current === undefined) { lastUid.current = uid; return; }
    if (uid === lastUid.current) return;
    lastUid.current = uid; reset();
  }), [reset]);
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      const cur = getOperationalNightStr();
      if (followCurrent.current && nightRef.current !== cur) { setNight(cur); return; }
      load();
    };
    const t = setInterval(tick, 60_000);
    const vis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); };
  }, [load]);

  const pickNight = (v: string) => { if (!v) return; followCurrent.current = v === getOperationalNightStr(); setNight(v); };
  const live = night === getOperationalNightStr();
  const uidNow = auth.currentUser?.uid ?? null;
  const data = held && held.key === `${uidNow}|${night}` ? held.d : null;
  const fmt = (v: number | null | undefined) => fmtVal(v, "money") ?? "Unavailable";
  const statusCls = data ? (/stale|error/i.test(data.status) ? "bad" : /provisional|building|incomplete|recovered/i.test(data.status) ? "warn" : "ok") : "";
  const mtdPct = data && data.month.actual !== null && data.month.targetToDate ? (data.month.actual / data.month.targetToDate) * 100 : null;
  const mtdBar = data && data.month.actual !== null && data.month.target ? Math.min(1, Math.max(0, data.month.actual / data.month.target)) : null;
  const mtdTick = data && data.month.targetToDate !== null && data.month.target ? Math.min(1, data.month.targetToDate / data.month.target) : null;

  return (
    <div className="tr" data-testid="page-target-report">
      <div className="tr-card">
        <div className="tr-head">
          <div>
            <h2 className="tr-title">{live ? "Tonight vs target" : "Night vs target"}</h2>
            <div className="tr-sub" data-testid="text-night-label">{fmtNight(night)}{live ? " / live" : ""}</div>
          </div>
          <input type="date" aria-label="Operational night" data-testid="input-night" className="tr-btn" value={night} max={getOperationalNightStr()} onChange={(e) => pickNight(e.target.value)} />
        </div>
        {data && <div className="tr-row" style={{ marginTop: 8 }}>
          <span className={`tr-pill ${statusCls}`} data-testid="status-report">{data.status}</span>
          {data.plan ? <span className="tr-pill pink" data-testid="text-benchmark">Benchmark {data.plan.benchmarkMonth}</span> : <span className="tr-pill warn" data-testid="text-benchmark">No benchmark</span>}
          <span className="tr-sub" data-testid="text-source-time">As of {fmtTime(data.sourceAt) ?? "unknown"}</span>
        </div>}
        {(data?.historyDetails || data?.plan?.recoveredHistory) && <div className="tr-sub" style={{ marginTop: 6 }} data-testid="text-history-basis">
          Recovered wallet history · existing saved POS net unchanged. Historical door splits and guest headcounts remain unavailable.
        </div>}
        {stale && data && <div className="tr-note bad" role="alert" style={{ marginTop: 8, marginBottom: 0 }} data-testid="status-stale">
          Stale: showing figures from {fmtTime(new Date(held!.at).toISOString())}. {error}
        </div>}
      </div>

      {loading && !data && <div className="tr-metrics" aria-busy="true">{[0, 1, 2, 3].map(i => <div key={i} className="tr-skel" />)}</div>}
      {error && !data && !loading && <div className="tr-note bad" role="alert" data-testid="status-error">{error} <button className="tr-btn" style={{ marginLeft: 8 }} onClick={() => { setLoading(true); load(); }} data-testid="button-retry">Retry</button></div>}

      {data && <div className={stale ? "tr-stale" : ""}>
        <div className="tr-metrics" style={{ marginBottom: 12 }}>{data.metrics.map(m => <MetricCard key={m.key} m={m} live={live} />)}</div>

        {data.progress && <div className="tr-card tr-remain" data-testid="card-remaining">
          <span className="tr-label">Still needed tonight</span>
          <b data-testid="text-remaining">{data.progress.remaining <= 0 ? "Target reached" : fmt(data.progress.remaining)}</b>
        </div>}

        {data.graph && <TargetGraphs graph={data.graph} night={data.night} />}

        <div className="tr-card" data-testid="card-month">
          <div className="tr-head">
            <h3 className="tr-title" style={{ fontSize: 13 }}>Month to date / {data.night.slice(0, 7)}</h3>
            {mtdPct !== null && <span className={`tr-pill ${mtdPct >= 100 ? "ok" : "warn"}`} data-testid="text-mtd-pace">{mtdPct.toFixed(1)}% of target to date</span>}
          </div>
          <div className="tr-big" style={{ marginTop: 4 }} data-testid="text-mtd-actual">{fmt(data.month.actual)}</div>
          {mtdBar !== null && <div className="tr-bar" aria-hidden="true"><i style={{ transform: `scaleX(${mtdBar})`, width: "100%" }} />{mtdTick !== null && <em style={{ left: `${mtdTick * 100}%` }} />}</div>}
          <div className="tr-grid3">
            <div className="tr-cell"><span>Target to date</span><b data-testid="text-mtd-target-to-date">{fmt(data.month.targetToDate)}</b></div>
            <div className="tr-cell"><span>Month target</span><b data-testid="text-mtd-target">{fmt(data.month.target)}</b></div>
            <div className="tr-cell"><span>Remaining</span><b data-testid="text-mtd-remaining">{fmt(data.month.remaining)}</b></div>
          </div>
          {data.month.missing.length > 0 && <div className="tr-sub" style={{ marginTop: 6 }} data-testid="text-mtd-missing">{data.month.missing.length} night{data.month.missing.length === 1 ? "" : "s"} not yet included</div>}
        </div>
      </div>}
    </div>
  );
}
