import { useEffect, useMemo, useRef, useState } from "react";
import {
  getMetaAdsSettings, previewMetaAdsMonth, saveMetaAdsSettings,
  listLive, publishEvent, saveEventDraft,
  type EventOptions, type LiveRecord, type TestRecord,
  type MetaAdsSettings, type MonthPlan, type WeekDay,
} from "@/lib/meta-ads";
import MetaConnectionCard from "./MetaConnectionCard";
import MetaEventCard, { cardTotal, defaultOptions, optionProblems, rupees } from "./MetaEventCard";

// Boss-only Meta ads page. Nothing is automatic: Preview lists the month's
// events with their ad text, budgets and ad window; the owner fixes, ticks and
// presses Publish. Only then is a campaign created in Meta and switched ON.

const INK = "#000";
const PINK = "#FF90E8";
const DAYS: WeekDay[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

const card: React.CSSProperties = { background: "#fff", border: "2px solid #000", borderRadius: 8, padding: 16, marginBottom: 14 };
const input: React.CSSProperties = { border: "2px solid #000", borderRadius: 6, padding: "6px 8px", fontSize: 14, background: "#fff", color: INK };
const btn: React.CSSProperties = { background: PINK, border: "2px solid #000", borderRadius: 8, padding: "8px 14px", fontWeight: 900, fontSize: 13, cursor: "pointer", color: INK, boxShadow: "2px 2px 0 #000" };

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
  const [planVersion, setPlanVersion] = useState(0);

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
      setPlanVersion(v => v + 1);
    } catch (e: any) {
      setError(e.message);
    } finally { setBusy(""); }
  }

  const toggleReelDay = (day: WeekDay) => {
    if (!settings) return;
    const list = settings.reelDays;
    patch({ reelDays: list.includes(day) ? list.filter(d => d !== day) : [...list, day] });
  };

  if (busy === "load") return <div style={card}>Loading Meta ads planner…</div>;
  if (!settings) {
    return <div style={{ ...card, background: "#FFE0E0" }}><b>Meta ads planner unavailable.</b><div style={{ marginTop: 6 }}>{error}</div></div>;
  }

  return (
    <div>
      <MetaConnectionCard />

      <div style={card}>
        <h3 style={{ margin: "0 0 4px", fontWeight: 900 }}>Defaults for new cards</h3>
        <div style={{ fontSize: 13, color: "#555", marginBottom: 12 }}>These only prefill each event card. You can change any event before publishing.</div>
        <div style={{ fontWeight: 800, marginBottom: 6 }}>Post budget by day (₹ lifetime)</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "end" }}>
          {DAYS.map(d => (
            <label key={d}>{d.toUpperCase()}<br />
              <input type="number" min={0} style={{ ...input, width: 84 }} value={settings.budgets[d]}
                onChange={e => patch({ budgets: { ...settings.budgets, [d]: Math.trunc(Number(e.target.value)) } })} /></label>
          ))}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, marginTop: 14, alignItems: "end" }}>
          <label>Reel budget (₹ lifetime)<br />
            <input type="number" min={0} style={{ ...input, width: 100 }} value={settings.reelBudget}
              onChange={e => patch({ reelBudget: Math.trunc(Number(e.target.value)) })} /></label>
          <label>Start ads (days before event)<br />
            <input type="number" min={0} max={21} style={{ ...input, width: 80 }} value={settings.startDaysBefore}
              onChange={e => patch({ startDaysBefore: Math.trunc(Number(e.target.value)) })} /></label>
          <label>Stop ads at (event night)<br />
            <input type="time" style={input} value={settings.endTime} onChange={e => patch({ endTime: e.target.value })} /></label>
          <label>Monthly limit (warning only)<br />
            <input type="number" min={1} style={{ ...input, width: 120 }} value={settings.monthlyCap}
              onChange={e => patch({ monthlyCap: Math.trunc(Number(e.target.value)) })} /></label>
        </div>
        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <b style={{ minWidth: 150 }}>Reel ads run on</b>
          {DAYS.map(d => {
            const on = settings.reelDays.includes(d);
            return (
              <button key={d} type="button" aria-pressed={on} onClick={() => toggleReelDay(d)}
                style={{ ...input, cursor: "pointer", fontWeight: 800, background: on ? PINK : "#fff" }}>{d.toUpperCase()}</button>
            );
          })}
          <span style={{ fontSize: 12, color: "#555" }}>Tick “Reel every day” on a card for big-artist weekday nights.</span>
        </div>
      </div>

      <div style={card}>
        <h3 style={{ margin: "0 0 12px", fontWeight: 900 }}>Month plan</h3>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "end" }}>
          <label>Month<br /><input type="month" style={input} value={month} onChange={e => setMonth(e.target.value)} /></label>
          <label style={{ flex: 1, minWidth: 260 }}>Drive folder for this month (story + reel files)<br />
            <input style={{ ...input, width: "100%", boxSizing: "border-box" }} placeholder="https://drive.google.com/drive/folders/…"
              value={folder} onChange={e => setFolder(e.target.value)} /></label>
          <button type="button" style={btn} disabled={!!busy} onClick={save}>{busy === "save" ? "Saving…" : "Save settings"}</button>
          <button type="button" style={btn} disabled={!!busy} onClick={preview}>{busy === "preview" ? "Loading…" : "Preview"}</button>
        </div>
        {error && <div role="alert" style={{ marginTop: 10, color: "#B00020", fontWeight: 700 }}>{error}</div>}
        {notice && !error && <div style={{ marginTop: 10, fontWeight: 700 }}>{notice}</div>}
      </div>

      {plan && <PlanView key={planVersion} plan={plan} />}
    </div>
  );
}

type Msg = { kind: "ok" | "error" | "warn"; text: string }[];

function PlanView({ plan }: { plan: MonthPlan }) {
  const keyOf = (e: { eventId: string; date: string }) => `${e.eventId}|${e.date}`;
  const [options, setOptions] = useState<Record<string, EventOptions>>(() =>
    Object.fromEntries(plan.events.map(e => [keyOf(e), defaultOptions(e)])));
  const [selected, setSelected] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(plan.events.map(e => [keyOf(e), e.status === "ready" && defaultOptions(e).postBudget >= 100])));
  const [live, setLive] = useState<Record<string, LiveRecord>>({});
  const [tests, setTests] = useState<Record<string, TestRecord>>({});
  const [publishing, setPublishing] = useState<Record<string, boolean>>({});
  const [messages, setMessages] = useState<Record<string, Msg>>({});
  const [batch, setBatch] = useState("");
  const stopRef = useRef(false);

  useEffect(() => {
    let alive = true;
    listLive(plan.monthKey)
      .then(r => {
        if (!alive) return;
        setLive(Object.fromEntries(r.live.map(t => [keyOf(t), t])));
        setTests(Object.fromEntries(r.tests.map(t => [keyOf(t), t])));
      })
      .catch(() => { /* list is optional; publish still refuses duplicates server-side */ });
    return () => { alive = false; };
  }, [plan.monthKey]);

  const byKey = useMemo(() => new Map(plan.events.map(e => [keyOf(e), e])), [plan]);
  const pickable = plan.events.filter(e => e.status === "ready" && !live[keyOf(e)]);
  const chosen = pickable.filter(e => selected[keyOf(e)]);
  const total = chosen.reduce((sum, e) => sum + cardTotal(e, options[keyOf(e)]), 0);
  const liveTotal = Object.values(live).reduce((sum, r) => sum + r.budget + (r.reelAdsetId ? r.reelBudget : 0), 0);
  const blocked = chosen.filter(e => optionProblems(options[keyOf(e)], e.date).length > 0);

  const setMsg = (key: string, m: Msg) => setMessages(prev => ({ ...prev, [key]: m }));
  const commit = (key: string, o: EventOptions) => {
    setOptions(prev => ({ ...prev, [key]: o }));
    const e = byKey.get(key);
    // Best effort: remembers edits for the next Preview; invalid values are simply not saved yet.
    if (e && optionProblems(o, e.date).length === 0) saveEventDraft(e.eventId, e.date, o).catch(() => {});
  };

  async function publishOne(key: string): Promise<boolean> {
    const e = byKey.get(key);
    if (!e) return false;
    setPublishing(prev => ({ ...prev, [key]: true }));
    setMsg(key, []);
    try {
      const { live: r } = await publishEvent(e.eventId, e.date, options[key]);
      if (r.state === "failed") {
        setMsg(key, [{ kind: "error", text: `Meta refused at the ${r.step} step: ${r.error}` }, ...r.warnings.map(w => ({ kind: "warn" as const, text: w }))]);
        return false;
      }
      setLive(prev => ({ ...prev, [key]: r }));
      setMsg(key, [{ kind: "ok", text: r.alreadyExisted ? "Already published earlier." : "Published — ads are ON in Meta." }]);
      return true;
    } catch (err: any) {
      setMsg(key, [{ kind: "error", text: err.message }]);
      return false;
    } finally {
      setPublishing(prev => ({ ...prev, [key]: false }));
    }
  }

  async function publishSingle(key: string) {
    const e = byKey.get(key);
    if (!e) return;
    if (!window.confirm(`Publish “${e.title}” to Meta now?\n\nAds go LIVE and can spend up to ${rupees(cardTotal(e, options[key]))}.`)) return;
    await publishOne(key);
  }

  async function publishSelected() {
    if (!chosen.length) return;
    if (!window.confirm(`Publish ${chosen.length} event${chosen.length > 1 ? "s" : ""} to Meta now?\n\nAds go LIVE and can spend up to ${rupees(total)} in total.`)) return;
    stopRef.current = false;
    let done = 0;
    let failed = 0;
    for (const e of chosen) {
      if (stopRef.current) break;
      setBatch(`Publishing ${done + failed + 1} of ${chosen.length}: ${e.title}…`);
      if (await publishOne(keyOf(e))) done++; else failed++;
    }
    setBatch(`Finished: ${done} published${failed ? `, ${failed} failed — see the red messages below` : ""}.`);
  }

  const allOn = pickable.length > 0 && pickable.every(e => selected[keyOf(e)]);
  return (
    <>
      <div style={{ ...card, display: "flex", gap: 24, flexWrap: "wrap", alignItems: "center" }}>
        <Stat label="Events this month" value={String(plan.events.length)} />
        <Stat label="Ready to publish" value={String(pickable.length)} />
        <Stat label="Already live" value={`${Object.keys(live).length} · ${rupees(liveTotal)}`} />
        {pickable.length > 0 && (
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 800, cursor: "pointer" }}>
            <input type="checkbox" checked={allOn} style={{ width: 20, height: 20, accentColor: "#000" }}
              onChange={ev => setSelected(prev => ({ ...prev, ...Object.fromEntries(pickable.map(e => [keyOf(e), ev.target.checked])) }))} />
            Select all
          </label>
        )}
        {plan.driveWarnings.map((w, i) => <div key={i} style={{ flexBasis: "100%", color: "#8A5A00" }}>⚠ {w.message}</div>)}
      </div>
      {plan.events.length === 0 && <div style={card}>No events found for this month.</div>}
      {plan.events.map(e => {
        const key = keyOf(e);
        return (
          <MetaEventCard key={key} e={e} options={options[key]} selected={!!selected[key]} live={live[key] ?? null}
            oldTest={tests[key] ?? null} publishing={!!publishing[key]} message={messages[key] ?? []}
            onOptions={o => setOptions(prev => ({ ...prev, [key]: o }))}
            onCommit={o => commit(key, o)}
            onSelect={v => setSelected(prev => ({ ...prev, [key]: v }))}
            onPublish={() => publishSingle(key)}
            onLive={r => setLive(prev => { const next = { ...prev }; if (r) next[key] = r; else delete next[key]; return next; })}
            onTestGone={() => setTests(prev => { const next = { ...prev }; delete next[key]; return next; })} />
        );
      })}
      {pickable.length > 0 && (
        <div style={{ ...card, position: "sticky", bottom: 8, zIndex: 5, background: "#FFF6C7", boxShadow: "4px 4px 0 #000" }}>
          <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ fontWeight: 900, fontSize: 16 }}>
              {chosen.length} selected · {rupees(total)}
            </div>
            <button type="button" style={btn} disabled={!chosen.length || blocked.length > 0 || Object.values(publishing).some(Boolean)}
              onClick={publishSelected}>Publish selected ({chosen.length})</button>
            {Object.values(publishing).some(Boolean) && (
              <button type="button" style={{ ...btn, background: "#fff" }} onClick={() => { stopRef.current = true; }}>Stop after this one</button>
            )}
          </div>
          {total + liveTotal > plan.monthlyCap && (
            <div style={{ marginTop: 6, color: "#8A5A00", fontWeight: 700 }}>
              ⚠ Live {rupees(liveTotal)} + selected {rupees(total)} is over your monthly limit of {rupees(plan.monthlyCap)}. Make sure the ad account has enough prepaid funds.
            </div>
          )}
          {blocked.length > 0 && <div style={{ marginTop: 6, color: "#B00020", fontWeight: 700 }}>Fix the red notes on {blocked.length} selected card{blocked.length > 1 ? "s" : ""} first.</div>}
          {batch && <div style={{ marginTop: 6, fontWeight: 700 }}>{batch}</div>}
        </div>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div><div style={{ fontSize: 12, fontWeight: 700, color: "#555" }}>{label}</div><div style={{ fontSize: 22, fontWeight: 900 }}>{value}</div></div>;
}
