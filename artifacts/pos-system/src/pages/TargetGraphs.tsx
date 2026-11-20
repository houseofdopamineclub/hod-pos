import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type GraphPoint = { minute: number; actual: number | null; expected: number | null };
export type GraphHour = { hour: number; actual: number | null; expected: number | null };
export type TargetGraph = { points: GraphPoint[]; hours: GraphHour[]; expectedSamples: number; reason: string | null };

const inr = (p: number | null | undefined) => p === null || p === undefined ? "No data" : "\u20B9" + Math.round(p / 100).toLocaleString("en-IN");
const inrShort = (p: number) => {
  const r = p / 100, a = Math.abs(r);
  if (a >= 1e7) return "\u20B9" + (r / 1e7).toFixed(1) + "Cr";
  if (a >= 1e5) return "\u20B9" + (r / 1e5).toFixed(1) + "L";
  if (a >= 1e3) return "\u20B9" + (r / 1e3).toFixed(0) + "K";
  return "\u20B9" + Math.round(r);
};
const clock = (minSinceNoon: number) => {
  const t = (12 * 60 + minSinceNoon) % 1440, h = Math.floor(t / 60), m = t % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
};
const signed = (p: number | null | undefined) => p === null || p === undefined ? "No data" : (p >= 0 ? "+" : "-") + inr(Math.abs(p));

const ACT = "#D8318F", EXP = "#1F1F1F";

export function weekdayName(night: string) {
  const d = new Date(night + "T12:00:00");
  return isNaN(d.getTime()) ? "same weekday" : d.toLocaleDateString("en-IN", { weekday: "long" });
}

function Tip({ active, payload, label, kind }: any) {
  if (!active || !payload?.length) return null;
  const title = kind === "hour" ? `${clock(label * 60)} - ${clock((label + 1) * 60)}` : clock(label);
  const f = kind === "hour" ? signed : inr;
  return (
    <div className="trg-tip">
      <b>{title}</b>
      {payload.map((p: any) => <div key={p.dataKey}><i style={{ background: p.color }} />{p.name}: {f(p.value)}</div>)}
    </div>
  );
}

export default function TargetGraphs({ graph, night }: { graph: TargetGraph; night: string }) {
  const day = weekdayName(night);
  const expName = graph.expectedSamples > 0 ? `Expected (${day} pace)` : "Expected";
  const hasPts = graph.points.some(p => p.actual !== null || p.expected !== null);
  const done = graph.hours.filter(h => h.actual !== null);
  const peak = done.length ? done.reduce((a, b) => (b.actual! > a.actual! ? b : a)) : null;
  const ticks = [0, 120, 240, 360, 480, 600, 720, 840, 960, 1080];
  return (
    <div className="tr-card trg" data-testid="card-graphs">
      <div className="tr-head">
        <h3 className="tr-title" style={{ fontSize: 13 }}>Owner sales through the night</h3>
        <span className="tr-sub" data-testid="text-graph-samples">{graph.expectedSamples > 0 ? `Expected from ${graph.expectedSamples} past ${day}${graph.expectedSamples === 1 ? "" : "s"}` : "No same-weekday pace yet"}</span>
      </div>
      {graph.reason && <div className="tr-sub" style={{ marginTop: 4 }} data-testid="text-graph-reason">{graph.reason}</div>}
      {!hasPts ? <div className="trg-empty" data-testid="text-graph-empty">No snapshots yet for this night</div> : <>
        <div className="trg-cap">Cumulative (net + entry + unredeemed)</div>
        <div className="trg-box" data-testid="chart-cumulative">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={graph.points} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="#e6e4dc" vertical={false} />
              <XAxis dataKey="minute" type="number" domain={[0, "dataMax"]} ticks={ticks} tickFormatter={clock} tick={{ fontSize: 10, fontWeight: 700 }} />
              <YAxis width={52} tickFormatter={inrShort} tick={{ fontSize: 10, fontWeight: 700 }} />
              <Tooltip content={<Tip kind="point" />} />
              <Legend wrapperStyle={{ fontSize: 11, fontWeight: 800 }} />
              <Line name="Actual" dataKey="actual" stroke={ACT} strokeWidth={3} dot={false} connectNulls={false} isAnimationActive={false} />
              <Line name={expName} dataKey="expected" stroke={EXP} strokeWidth={2} strokeDasharray="5 4" dot={false} connectNulls={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </>}
      {graph.hours.some(h => h.actual !== null || h.expected !== null) && <>
        <div className="tr-head" style={{ marginTop: 10 }}>
          <div className="trg-cap" style={{ margin: 0 }}>Change per hour (can be negative as unredeemed is used)</div>
          {peak && <span className="tr-pill pink" data-testid="text-peak-hour">Peak {clock(peak.hour * 60)} {signed(peak.actual)}</span>}
        </div>
        <div className="trg-box short" data-testid="chart-hourly">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={graph.hours} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="#e6e4dc" vertical={false} />
              <XAxis dataKey="hour" tickFormatter={(h: number) => clock(h * 60).slice(0, 2)} tick={{ fontSize: 10, fontWeight: 700 }} />
              <YAxis width={52} tickFormatter={inrShort} tick={{ fontSize: 10, fontWeight: 700 }} />
              <Tooltip content={<Tip kind="hour" />} cursor={{ fill: "#F4F4F0" }} />
              <Legend wrapperStyle={{ fontSize: 11, fontWeight: 800 }} />
              <Bar name="Actual change" dataKey="actual" fill={ACT} stroke="#000" strokeWidth={1} isAnimationActive={false} />
              <Bar name={graph.expectedSamples > 0 ? `Expected change (${day})` : "Expected change"} dataKey="expected" fill="#CFCBBE" stroke="#000" strokeWidth={1} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </>}
    </div>
  );
}
