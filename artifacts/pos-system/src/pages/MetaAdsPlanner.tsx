import { useEffect, useState } from "react";
import {
  getMetaAdsSettings, previewMetaAdsMonth, saveMetaAdsSettings,
  listMetaTests, type TestRecord,
  type MetaAdsSettings, type MonthPlan, type OverBudgetRule, type PlannedEvent, type WeekDay,
} from "@/lib/meta-ads";
import MetaConnectionCard from "./MetaConnectionCard";
import MetaTestControls from "./MetaTestControls";

// Boss-only Meta ads planner (phase 1). It plans budgets, schedules and
// creatives from published events + the month's Drive folder. The Meta
// connection check is read-only, so nothing here can create ads or spend money.

const INK = "#000";
const PINK = "#FF90E8";
const DAYS: WeekDay[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const RULES: { value: OverBudgetRule; label: string }[] = [
  { value: "weekends_first", label: "Keep priority days full, reduce the rest" },
  { value: "scale_equal", label: "Reduce every event equally" },
  { value: "date_order", label: "Fund in date order until money runs out" },
];
const STATUS: Record<PlannedEvent["status"], { label: string; bg: string }> = {
  ready: { label: "Ready", bg: "#B8F5C8" },
  finished: { label: "Finished", bg: "#E5E5E5" },
  missing_poster: { label: "No poster", bg: "#FFB3B3" },
  no_budget: { label: "₹0 budget", bg: "#FFE08A" },
  skipped_budget: { label: "Skipped — over limit", bg: "#FFB3B3" },
};

const card: React.CSSProperties = { background: "#fff", border: "2px solid #000", borderRadius: 8, padding: 16, marginBottom: 14 };
const input: React.CSSProperties = { border: "2px solid #000", borderRadius: 6, padding: "6px 8px", fontSize: 14, background: "#fff", color: INK };
const btn: React.CSSProperties = { background: PINK, border: "2px solid #000", borderRadius: 8, padding: "8px 14px", fontWeight: 900, fontSize: 13, cursor: "pointer", color: INK, boxShadow: "2px 2px 0 #000" };
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", weekday: "short", hour: "numeric", minute: "2-digit" });

function nextMonthKey() {
  const now = new Date(Date.now() + 5.5 * 3600 * 1000);
  return now.toISOString().slice(0, 7);
}

export default function MetaAdsPlanner() {
  const [settings, setSettings] = useState<MetaAdsSettings | null>(null);
  const [month, setMonth] = useState(nextMonthKey());
  const [folder, setFolder] = useState("");
  const [plan, setPlan] = useState<MonthPlan | null>(null);
  const [busy, setBusy] = useState<"" | "load" | "save" | "preview">("load");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let alive = true;
    getMetaAdsSettings()
      .then(r => { if (alive) setSettings(r.settings); })
      .catch(e => { if (alive) setError(e.message); })
      .finally(() => { if (alive) setBusy(""); });
    return () => { alive = false; };
  }, []);

  // Load the saved folder when the month changes or settings first arrive;
  // never overwrite what the Boss is typing while other fields are edited.
  const loaded = settings !== null;
  useEffect(() => {
    setFolder(settings?.driveFolders[month] ?? "");
    setPlan(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, loaded]);

  const patch = (p: Partial<MetaAdsSettings>) => setSettings(s => (s ? { ...s, ...p } : s));

  const withFolder = (s: MetaAdsSettings): MetaAdsSettings => {
    const driveFolders = { ...s.driveFolders };
    if (folder.trim()) driveFolders[month] = folder.trim();
    else delete driveFolders[month];
    return { ...s, driveFolders };
  };

  async function save(): Promise<boolean> {
    if (!settings) return false;
    setBusy("save"); setError(""); setNotice("");
    try {
      const r = await saveMetaAdsSettings(withFolder(settings));
      setSettings(r.settings);
      setNotice("Settings saved.");
      return true;
    } catch (e: any) {
      setError(e.message);
      return false;
    } finally { setBusy(""); }
  }

  async function preview() {
    if (!(await save())) return;
    setBusy("preview"); setNotice("");
    try {
      const r = await previewMetaAdsMonth(month);
      setPlan(r.plan);
    } catch (e: any) {
      setError(e.message);
    } finally { setBusy(""); }
  }

  const toggleDay = (key: "reelDays" | "priorityDays", day: WeekDay) => {
    if (!settings) return;
    const list = settings[key];
    patch({ [key]: list.includes(day) ? list.filter(d => d !== day) : [...list, day] } as Partial<MetaAdsSettings>);
  };

  if (busy === "load") return <div style={card}>Loading Meta ads planner…</div>;
  if (!settings) {
    return <div style={{ ...card, background: "#FFE0E0" }}><b>Meta ads planner unavailable.</b><div style={{ marginTop: 6 }}>{error}</div></div>;
  }

  return (
    <div>
      <div style={{ ...card, background: "#FFF6C7" }}>
        <b>Planning only — ads are not created automatically yet.</b> This page shows exactly which ads would be scheduled,
        with what budget and creatives. Nothing is sent to Meta and no money is spent.
      </div>

      <MetaConnectionCard />

      <div style={card}>
        <h3 style={{ margin: "0 0 12px", fontWeight: 900 }}>Budget rules</h3>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "end" }}>
          <label>Monthly limit<br />
            <input type="number" min={1} style={{ ...input, width: 120 }} value={settings.monthlyCap}
              onChange={e => patch({ monthlyCap: Math.trunc(Number(e.target.value)) })} /></label>
          {DAYS.map(d => (
            <label key={d}>{d.toUpperCase()}<br />
              <input type="number" min={0} style={{ ...input, width: 84 }} value={settings.budgets[d]}
                onChange={e => patch({ budgets: { ...settings.budgets, [d]: Math.trunc(Number(e.target.value)) } })} /></label>
          ))}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, marginTop: 14, alignItems: "end" }}>
          <label>If the month goes over the limit<br />
            <select style={input} value={settings.overBudgetRule}
              onChange={e => patch({ overBudgetRule: e.target.value as OverBudgetRule })}>
              {RULES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select></label>
          <label>Start ads (days before event)<br />
            <input type="number" min={0} max={21} style={{ ...input, width: 80 }} value={settings.startDaysBefore}
              onChange={e => patch({ startDaysBefore: Math.trunc(Number(e.target.value)) })} /></label>
          <label>Stop ads at (event night)<br />
            <input type="time" style={input} value={settings.endTime} onChange={e => patch({ endTime: e.target.value })} /></label>
          <label>Minimum per event<br />
            <input type="number" min={0} style={{ ...input, width: 100 }} value={settings.minEventBudget}
              onChange={e => patch({ minEventBudget: Math.trunc(Number(e.target.value)) })} /></label>
        </div>
        {(["priorityDays", "reelDays"] as const).map(key => (
          <div key={key} style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <b style={{ minWidth: 150 }}>{key === "reelDays" ? "Reel ads run on" : "Priority days"}</b>
            {DAYS.map(d => {
              const on = settings[key].includes(d);
              return (
                <button key={d} type="button" aria-pressed={on} onClick={() => toggleDay(key, d)}
                  style={{ ...input, cursor: "pointer", fontWeight: 800, background: on ? PINK : "#fff" }}>{d.toUpperCase()}</button>
              );
            })}
          </div>
        ))}
      </div>

      <div style={card}>
        <h3 style={{ margin: "0 0 12px", fontWeight: 900 }}>Month plan</h3>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "end" }}>
          <label>Month<br /><input type="month" style={input} value={month} onChange={e => setMonth(e.target.value)} /></label>
          <label style={{ flex: 1, minWidth: 260 }}>Drive folder for this month (story + reel files)<br />
            <input style={{ ...input, width: "100%", boxSizing: "border-box" }} placeholder="https://drive.google.com/drive/folders/…"
              value={folder} onChange={e => setFolder(e.target.value)} /></label>
          <button type="button" style={btn} disabled={!!busy} onClick={save}>{busy === "save" ? "Saving…" : "Save settings"}</button>
          <button type="button" style={btn} disabled={!!busy} onClick={preview}>{busy === "preview" ? "Planning…" : "Preview plan"}</button>
        </div>
        {error && <div role="alert" style={{ marginTop: 10, color: "#B00020", fontWeight: 700 }}>{error}</div>}
        {notice && !error && <div style={{ marginTop: 10, fontWeight: 700 }}>{notice}</div>}
      </div>

      {plan && <PlanView plan={plan} />}
    </div>
  );
}

function PlanView({ plan }: { plan: MonthPlan }) {
  const ready = plan.events.filter(e => e.status === "ready");
  const [tests, setTests] = useState<Record<string, TestRecord>>({});
  useEffect(() => {
    let alive = true;
    listMetaTests(plan.monthKey)
      .then(r => { if (alive) setTests(Object.fromEntries(r.tests.map(t => [`${t.eventId}|${t.date}`, t]))); })
      .catch(() => { /* the test list is optional; buttons still work */ });
    return () => { alive = false; };
  }, [plan.monthKey]);
  const setTest = (key: string, t: TestRecord | null) =>
    setTests(prev => { const next = { ...prev }; if (t) next[key] = t; else delete next[key]; return next; });
  return (
    <>
      <div style={{ ...card, display: "flex", gap: 24, flexWrap: "wrap" }}>
        <Stat label="Monthly limit" value={rupees(plan.monthlyCap)} />
        <Stat label="Planned spend" value={rupees(plan.planned)} />
        <Stat label="Left unallocated" value={rupees(plan.remaining)} />
        <Stat label="Events with ads" value={`${ready.length} / ${plan.events.length}`} />
        <Stat label="Reel ads" value={String(ready.filter(e => e.ads.some(a => a.kind === "reel")).length)} />
        {plan.overBudget && (
          <div style={{ flexBasis: "100%", fontWeight: 700, color: "#8A5A00" }}>
            Full budgets would cost {rupees(plan.requested)}, over your limit — reduced using “{RULES.find(r => r.value === plan.rule)?.label}”.
          </div>
        )}
        {plan.driveWarnings.map((w, i) => <div key={i} style={{ flexBasis: "100%", color: "#8A5A00" }}>⚠ {w.message}</div>)}
      </div>
      {plan.events.length === 0 && <div style={card}>No events found for this month.</div>}
      {plan.events.map(e => {
        const key = `${e.eventId}|${e.date}`;
        return <EventRow key={key} e={e} test={tests[key] ?? null} onTest={t => setTest(key, t)} />;
      })}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div><div style={{ fontSize: 12, fontWeight: 700, color: "#555" }}>{label}</div><div style={{ fontSize: 22, fontWeight: 900 }}>{value}</div></div>;
}

function EventRow({ e, test, onTest }: { e: PlannedEvent; test: TestRecord | null; onTest: (t: TestRecord | null) => void }) {
  const status = STATUS[e.status];
  const reel = e.ads.find(a => a.kind === "reel");
  const post = e.ads.find(a => a.kind === "post");
  return (
    <div style={{ ...card, display: "flex", gap: 14, alignItems: "flex-start", flexWrap: "wrap" }}>
      {/* Thumbnail only: Drive files are private, so the website poster is the
          on-screen preview even when the ad itself uses the Drive original. */}
      {e.poster
        ? <img src={e.poster} alt="" width={72} height={72} style={{ border: "2px solid #000", borderRadius: 6, objectFit: "cover" }} />
        : <div style={{ width: 72, height: 72, border: "2px dashed #000", borderRadius: 6, display: "grid", placeItems: "center", fontSize: 11, textAlign: "center" }}>{e.post ? "Drive 1:1" : "No poster"}</div>}
      <div style={{ flex: 1, minWidth: 220 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <b style={{ fontSize: 16 }}>{e.date} · {e.day.toUpperCase()}</b>
          <span style={{ background: status.bg, border: "1.5px solid #000", borderRadius: 4, padding: "1px 8px", fontSize: 12, fontWeight: 800 }}>{status.label}</span>
        </div>
        <div style={{ fontWeight: 700, margin: "2px 0 6px" }}>{e.title}</div>
        {e.status === "ready" && (
          <div style={{ fontSize: 13, lineHeight: 1.6 }}>
            <div><b>{rupees(e.budget)}</b> lifetime{e.budget < e.baseBudget ? ` (from ${rupees(e.baseBudget)})` : ""} · {fmtWhen(e.start)} → {fmtWhen(e.end)}</div>
            {post && post.kind === "post" && (
              <div>
                Post ad: {post.feed.source === "drive"
                  ? `“${post.feed.name}” from Drive${post.feed.width ? ` (${post.feed.width}×${post.feed.height})` : ""}`
                  : "website poster"}
                {e.story ? ` + story “${e.story.name}”` : ""} · {post.placements.join(", ")}
              </div>
            )}
            {reel && reel.kind === "reel" && e.reel && (
              <div>Reel ad: “{e.reel.name}” · on {reel.activeWindows.map(w => `${fmtWhen(w.start)} → ${fmtWhen(w.end)}`).join("; ")}</div>
            )}
          </div>
        )}
        {e.warnings.map((w, i) => <div key={i} style={{ fontSize: 13, color: "#8A5A00", marginTop: 2 }}>⚠ {w}</div>)}
        {(e.status === "ready" || test) && <MetaTestControls e={e} test={test} onTest={onTest} />}
      </div>
    </div>
  );
}
