import { useEffect, useMemo, useRef, useState } from "react";
import {
  getMetaAdsSettings, previewMetaAdsMonth, saveMetaAdsSettings,
  listLive, liveTotalOf, publishEvent, saveEventDraft,
  adsManagerLink,
  type DriveScan, type EventOptions, type GroupLiveRecord, type LiveRecord, type TestRecord,
  type MetaAdsSettings, type MonthPlan, type WeekDay,
} from "@/lib/meta-ads";
import MetaConnectionCard from "./MetaConnectionCard";
import MetaMultiEventCampaign from "./MetaMultiEventCampaign";
import MetaEventCard, { canPublish, cardTotal, defaultOptions, optionProblems, rupees, summaryLines } from "./MetaEventCard";

// Boss-only Meta ads page. Nothing is automatic: Preview lists the month's
// events with their ad text, budgets and ad window; the owner fixes, ticks and
// presses Publish. Only then is a campaign created in Meta and switched ON.

import { C, box, button, fieldLabel, input, sectionTitle, shadow } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import { summarizeLive } from "@/lib/meta-live-summary";

const DAYS: WeekDay[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const card = box();

function nextMonthKey() {
  const now = new Date(Date.now() + 5.5 * 3600 * 1000);
  return now.toISOString().slice(0, 7);
}

export default function MetaAdsPlanner() {
  const [settings, setSettings] = useState<MetaAdsSettings | null>(null);
  const [month, setMonth] = useState(nextMonthKey());
  const [folder, setFolder] = useState("");
  const [plan, setPlan] = useState<MonthPlan | null>(null);
  const [busy, setBusy] = useState<"" | "load" | "save" | "preview" | "rescan">("load");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [planVersion, setPlanVersion] = useState(0);
  const [drive, setDrive] = useState<DriveScan>(null);
  // Multi-event screen replaces the event list (PlanView stays mounted, hidden, so single-event state survives).
  const [multi, setMulti] = useState<{ groupId?: string; n: number } | null>(null);
  const [liveVersion, setLiveVersion] = useState(0);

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
    setDrive(null);
    setMulti(null);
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

  async function preview(refreshDrive = false) {
    if (!(await save())) return;
    setBusy(refreshDrive ? "rescan" : "preview"); setNotice("");
    try {
      const r = await previewMetaAdsMonth(month, refreshDrive);
      setPlan(r.plan);
      setDrive(r.drive);
      setPlanVersion(v => v + 1);
    } catch (e: any) {
      setError(e.message);
    } finally { setBusy(""); }
  }


  if (busy === "load") return <div style={card}>Loading Meta ads…</div>;
  if (!settings) {
    return <div style={box("#FFD6DC")}><b>Meta ads unavailable.</b><div style={{ marginTop: 6 }}>{error}</div></div>;
  }

  return (
    <div style={{ maxWidth: 1000, margin: "0 auto" }}>
      <div style={{ ...box(C.green), marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <div><b>Available funds</b><div style={{ fontSize: 20, fontWeight: 900 }}>View balance in Meta</div>
          <div style={{ fontSize: 12 }}>Meta’s public API does not provide a documented prepaid balance. Spending limits are not available funds.</div></div>
        <a href="https://adsmanager.facebook.com/adsmanager/billing_hub/payment_settings/?act=1177445106690305"
          target="_blank" rel="noopener noreferrer" style={{ ...button(C.yellow), textDecoration: "none" }}>Add funds / View balance ↗</a>
      </div>
      <div style={{ ...box(C.pink, 6), display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", padding: "20px 22px" }}>
        <div style={{ fontSize: 40, lineHeight: 1 }}>📣</div>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontWeight: 900, fontSize: 28, letterSpacing: -0.6, lineHeight: 1.1 }}>Meta Ads</div>
          <div style={{ fontWeight: 700, fontSize: 14, marginTop: 4 }}>Pick a month → Preview → check each event → Publish. Nothing goes live until you press Publish.</div>
        </div>
      </div>

      <div style={box(C.yellow)}>
        <h3 style={{ ...sectionTitle, marginBottom: 14 }}>1 · Choose the month</h3>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "end" }}>
          <label><span style={fieldLabel}>Month</span><input type="month" style={input} value={month} onChange={e => setMonth(e.target.value)} /></label>
          <label style={{ flex: 1, minWidth: 260 }}><span style={fieldLabel}>Drive folder for this month (story + reel files)</span>
            <input style={{ ...input, width: "100%" }} placeholder="https://drive.google.com/drive/folders/…"
              value={folder} onChange={e => setFolder(e.target.value)} /></label>
        </div>
        <div style={{ display: "flex", gap: 12, marginTop: 16, flexWrap: "wrap" }}>
          <button type="button" style={button("#fff")} disabled={!!busy} onClick={save}>{busy === "save" ? "Saving…" : "💾 Save settings"}</button>
          <button type="button" style={button(C.blue, "lg")} disabled={!!busy} onClick={() => preview(false)}>{busy === "preview" ? "Loading…" : "👀 Preview events"}</button>
          {plan && drive && (
            <button type="button" style={button("#fff")} disabled={!!busy} onClick={() => preview(true)}>
              {busy === "rescan" ? "Checking Drive… (up to a minute)" : "🔄 Re-check Drive files"}
            </button>
          )}
        </div>
        {plan && drive && drive.scannedAt && (
          <div style={{ marginTop: 10, fontSize: 13, fontWeight: 700 }}>
            📁 Drive files checked {new Date(drive.scannedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
            {drive.fromCache ? " (saved list — press Re-check if you added new story/reel files since)" : " (just now)"}
          </div>
        )}
        {error && <div role="alert" style={{ marginTop: 12, color: C.red, fontWeight: 800 }}>{error}</div>}
        {notice && !error && <div style={{ marginTop: 12, fontWeight: 800 }}>✅ {notice}</div>}
      </div>

      <details style={{ ...box("#fff"), padding: 0 }}>
        <summary style={{ cursor: "pointer", padding: "16px 18px", fontWeight: 900, fontSize: 17, listStyle: "none", display: "flex", alignItems: "center", gap: 10 }}>
          ⚙️ Default budgets &amp; timing <span style={{ fontSize: 13, fontWeight: 700, color: "#555" }}>— prefills new cards · tap to open</span>
        </summary>
        <div style={{ padding: "0 18px 18px" }}>
          <p>New campaigns share one lifetime budget across post and reel ad sets. The base and reel allowance below are added together; Meta chooses the actual split. Existing campaigns are unchanged.</p>
          <span style={fieldLabel}>Base campaign budget by day (₹ lifetime)</span>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(88px, 1fr))", gap: 10 }}>
            {DAYS.map(d => (
              <label key={d} style={{ background: ["fri", "sat", "sun"].includes(d) ? C.pink : "#fff", border: "2px solid #000", borderRadius: 8, padding: 8, boxShadow: shadow(2) }}>
                <span style={{ ...fieldLabel, marginBottom: 4 }}>{d}</span>
                <input type="number" min={0} style={{ ...input, width: "100%", padding: "6px 8px" }} value={settings.budgets[d]}
                  onChange={e => patch({ budgets: { ...settings.budgets, [d]: Math.trunc(Number(e.target.value)) } })} />
              </label>
            ))}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginTop: 16 }}>
            <label><span style={fieldLabel}>Extra campaign allowance with reel (₹ lifetime)</span>
              <input type="number" min={0} style={{ ...input, width: "100%", background: C.sky }} value={settings.reelBudget}
                onChange={e => patch({ reelBudget: Math.trunc(Number(e.target.value)) })} /></label>
            <label><span style={fieldLabel}>Start ads (days before)</span>
              <input type="number" min={0} max={21} style={{ ...input, width: "100%" }} value={settings.startDaysBefore}
                onChange={e => patch({ startDaysBefore: Math.trunc(Number(e.target.value)) })} /></label>
            <label><span style={fieldLabel}>Stop ads at (event night)</span>
              <input type="time" style={{ ...input, width: "100%" }} value={settings.endTime} onChange={e => patch({ endTime: e.target.value })} /></label>
            <label><span style={fieldLabel}>Monthly limit (warning only)</span>
              <input type="number" min={1} style={{ ...input, width: "100%" }} value={settings.monthlyCap}
                onChange={e => patch({ monthlyCap: Math.trunc(Number(e.target.value)) })} /></label>
          </div>
          <div style={{ fontSize: 12, fontWeight: 700, marginTop: 8 }}>Selected reels run for the event’s full ad schedule, on any weekday.</div>
        </div>
      </details>

      <MetaConnectionCard />

      {plan && multi && (
        <MetaMultiEventCampaign key={`g${planVersion}-${multi.n}`} plan={plan} initialGroupId={multi.groupId}
          onBack={() => { setMulti(null); setLiveVersion(v => v + 1); }} />
      )}
      {plan && (
        <div hidden={!!multi} style={multi ? { display: "none" } : undefined}>
          <PlanView key={planVersion} plan={plan} refreshKey={liveVersion}
            onOpenMulti={groupId => { setMulti({ groupId, n: Date.now() }); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
        </div>
      )}
    </div>
  );
}

type Msg = { kind: "ok" | "error" | "warn"; text: string }[];

function PlanView({ plan: fullPlan, refreshKey, onOpenMulti }: { plan: MonthPlan; refreshKey: number; onOpenMulti: (groupId?: string) => void }) {
  // Hide finished/past-date events from this planner, not from stored history.
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const plan = useMemo(() => ({ ...fullPlan, events: fullPlan.events.filter(e =>
    e.status !== "finished" && e.date >= today) }), [fullPlan, today]);
  const keyOf = (e: { eventId: string; date: string }) => `${e.eventId}|${e.date}`;
  const [options, setOptions] = useState<Record<string, EventOptions>>(() =>
    Object.fromEntries(plan.events.map(e => [keyOf(e), defaultOptions(e)])));
  const [selected, setSelected] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(plan.events.map(e => { const o = defaultOptions(e); return [keyOf(e), e.status === "ready" && optionProblems(e, o).length === 0]; })));
  const [live, setLive] = useState<Record<string, LiveRecord>>({});
  const [groupLive, setGroupLive] = useState<GroupLiveRecord[]>([]);
  const [liveState, setLiveState] = useState<"loading" | "ok" | "error">("loading");
  const [liveError, setLiveError] = useState("");
  const [liveTick, setLiveTick] = useState(0);
  const [tests, setTests] = useState<Record<string, TestRecord>>({});
  const [publishing, setPublishing] = useState<Record<string, boolean>>({});
  const [messages, setMessages] = useState<Record<string, Msg>>({});
  const [batch, setBatch] = useState("");
  const [view, setView] = useState<"all" | "ready" | "live">("all");
  const stopRef = useRef(false);

  useEffect(() => {
    let alive = true;
    setLiveState("loading"); setLiveError("");
    listLive(plan.monthKey)
      .then(r => {
        if (!alive) return;
        const s = summarizeLive(r.live as GroupLiveRecord[], new Set(plan.events.map(keyOf)));
        setLive(s.singles);
        setGroupLive(s.groups);
        setTests(Object.fromEntries(r.tests.map(t => [keyOf(t), t])));
        setLiveState("ok");
      })
      .catch((e: Error) => { if (alive) { setLiveError(e.message); setLiveState("error"); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.monthKey, refreshKey, liveTick]);

  const byKey = useMemo(() => new Map(plan.events.map(e => [keyOf(e), e])), [plan]);
  const pickable = plan.events.filter(e => canPublish(e, options[keyOf(e)]) && !live[keyOf(e)]);
  const ready = pickable.filter(e => optionProblems(e, options[keyOf(e)]).length === 0);
  const visible = view === "live" ? plan.events.filter(e => !!live[keyOf(e)]) : view === "ready" ? ready : plan.events;
  const visiblePickable = pickable.filter(e => visible.includes(e));
  const chosen = visiblePickable.filter(e => selected[keyOf(e)]);
  const total = chosen.reduce((sum, e) => sum + cardTotal(e, options[keyOf(e)]), 0);
  // Singles are keyed per event; each multi-event campaign counts once (deduped by campaignId).
  const liveTotal = Object.values(live).reduce((sum, r) => sum + liveTotalOf(r), 0) + groupLive.reduce((sum, r) => sum + liveTotalOf(r), 0);
  const liveCount = Object.keys(live).length + groupLive.length;
  const titleOf = (id: string) => plan.events.find(e => e.eventId === id)?.title ?? fullPlan.events.find(e => e.eventId === id)?.title ?? id;
  const blocked = chosen.filter(e => optionProblems(e, options[keyOf(e)]).length > 0);

  const draftWrites = useRef<Record<string, Promise<unknown>>>({});
  const setMsg = (key: string, m: Msg) => setMessages(prev => ({ ...prev, [key]: m }));
  const commit = (key: string, o: EventOptions) => {
    setOptions(prev => ({ ...prev, [key]: o }));
    const e = byKey.get(key);
    // Incomplete creative selections remain saved drafts; serialize saves.
    if (e) draftWrites.current[key] = (draftWrites.current[key] || Promise.resolve())
      .catch(() => {}).then(() => saveEventDraft(e.eventId, e.date, o))
      .catch((err: Error) => setMsg(key, [{ kind: "error", text: `Draft not saved: ${err.message}` }]));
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
    if (!(await metaConfirm({
      tone: "publish",
      title: `Publish “${e.title}” to Meta now?`,
      lines: [...summaryLines(e, options[key]), `Ads go LIVE immediately and can spend up to ${rupees(cardTotal(e, options[key]))}.`],
      okLabel: "🚀 Yes, publish",
    }))) return;
    await publishOne(key);
  }

  async function publishSelected() {
    if (!chosen.length) return;
    if (!(await metaConfirm({
      tone: "publish",
      title: `Publish ${chosen.length} event${chosen.length > 1 ? "s" : ""} to Meta now?`,
      lines: [
        ...chosen.map(e => { const o = options[keyOf(e)]; const [b, d, c] = summaryLines(e, o); return `${e.title}: ${b.replace("Budget: ", "")} · ${d.replace("Destination: ", "")} · ${c.replace("Creatives: ", "")}`; }),
        `Ads go LIVE immediately and can spend up to ${rupees(total)} in total.`,
      ],
      okLabel: `🚀 Publish ${chosen.length}`,
    }))) return;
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

  const filtersDisabled = Object.values(publishing).some(Boolean);
  return (
    <>
      <h3 style={{ ...sectionTitle, margin: "28px 0 14px" }}>2 · Check each event, then publish</h3>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginBottom: 18 }}>
        <Stat disabled={filtersDisabled} bg={C.yellow} label="Events this month" value={String(plan.events.length)} active={view === "all"} onClick={() => setView("all")} />
        <Stat disabled={filtersDisabled} bg={C.blue} label="Ready to publish" value={String(ready.length)} active={view === "ready"} onClick={() => setView("ready")} />
        <Stat disabled={filtersDisabled} bg={C.mint} label="Already live" value={liveState === "loading" ? "…" : `${liveCount} · ${rupees(liveTotal)}`} active={view === "live"} onClick={() => setView("live")} />
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: -4, marginBottom: 18 }}>
        <button type="button" style={{ ...button(C.pink, "lg"), whiteSpace: "normal" }} disabled={filtersDisabled}
          onClick={() => onOpenMulti()} data-testid="button-open-multi">Multi-event campaign &rarr;</button>
      </div>
      {liveState === "error" && (
        <div role="alert" style={{ ...box("#FFD6DC", 3), display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }} data-testid="alert-live-error">
          <span style={{ fontWeight: 800 }}>Couldn't load live campaigns, so the Already live count may be wrong: {liveError}</span>
          <button type="button" style={button("#fff", "sm")} onClick={() => setLiveTick(t => t + 1)} data-testid="button-live-retry">Retry</button>
        </div>
      )}
      {view === "live" && groupLive.map(g => (
        <div key={g.campaignId || g.groupId} style={{ ...box(C.sky, 3), display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }} data-testid={`card-live-group-${g.groupId}`}>
          <div style={{ minWidth: 0, flex: "1 1 260px" }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, background: C.pink, border: "2px solid #000", borderRadius: 6, padding: "2px 6px" }}>MULTI-EVENT</span>
              <span style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6 }}>{g.status === "PAUSED" ? "PAUSED" : "LIVE"}</span>
            </div>
            <div style={{ fontWeight: 900, fontSize: 18, marginTop: 4 }}>{g.groupTitle || g.title}</div>
            <div style={{ fontSize: 13, fontWeight: 700 }}>One campaign · {(g.eventIds ?? []).length} events: {(g.eventIds ?? []).map(titleOf).join(", ")}</div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontWeight: 900, fontSize: 20 }}>{rupees(liveTotalOf(g))}</span>
            <a href={adsManagerLink(g.campaignId)} target="_blank" rel="noreferrer" style={button("#fff", "sm")}>Ads Manager</a>
            <button type="button" style={button(C.yellow, "sm")} onClick={() => onOpenMulti(g.groupId)} data-testid={`button-open-group-${g.groupId}`}>Open campaign</button>
          </div>
        </div>
      ))}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", marginBottom: 18 }}>
        {visiblePickable.length > 0 && (
          <label style={{ ...button("#fff"), cursor: "pointer" }}>
            <input type="checkbox" checked={visiblePickable.every(e => selected[keyOf(e)])} style={{ width: 18, height: 18, accentColor: "#000" }}
              onChange={ev => setSelected(prev => ({ ...prev, ...Object.fromEntries(visiblePickable.map(e => [keyOf(e), ev.target.checked])) }))} />
            Select all
          </label>
        )}
        {plan.driveWarnings.map((w, i) => <div key={i} style={{ flexBasis: "100%", color: C.amber, fontWeight: 700 }}>⚠ {w.message}</div>)}
      </div>
      {plan.events.length === 0 && <div style={card}>No events found for this month.</div>}
        {visible.length === 0 && !(view === "live" && groupLive.length > 0) && <div role="status" style={box("#fff")}>{view === "live" ? "No live Meta campaigns for these events." : view === "ready" ? "No events are ready to publish. Open Events this month to finish their setup." : "No upcoming events."}</div>}
        {visible.map(e => {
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
      {visiblePickable.length > 0 && (
        <div style={{ ...box(C.yellow, 6), position: "sticky", bottom: 10, zIndex: 5 }}>
          <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6 }}>{chosen.length} EVENT{chosen.length === 1 ? "" : "S"} SELECTED</div>
              <div style={{ fontWeight: 900, fontSize: 26, lineHeight: 1.1 }}>{rupees(total)}</div>
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", flex: "1 1 240px", justifyContent: "flex-end" }}>
            <button type="button" style={{ ...button(C.green, "lg"), flex: "1 1 auto", justifyContent: "center" }} disabled={!chosen.length || blocked.length > 0 || Object.values(publishing).some(Boolean)}
              onClick={publishSelected}>🚀 Publish selected ({chosen.length})</button>
            {Object.values(publishing).some(Boolean) && (
              <button type="button" style={button("#fff")} onClick={() => { stopRef.current = true; }}>Stop after this one</button>
            )}
            </div>
          </div>
          {total + liveTotal > plan.monthlyCap && (
            <div style={{ marginTop: 8, color: C.amber, fontWeight: 800 }}>
              Live {rupees(liveTotal)} + selected {rupees(total)} is over your monthly limit of {rupees(plan.monthlyCap)}. Make sure the ad account has enough prepaid funds.
            </div>
          )}
          {blocked.length > 0 && <div style={{ marginTop: 8, color: C.red, fontWeight: 800 }}>Fix the red notes on {blocked.length} selected card{blocked.length > 1 ? "s" : ""} first.</div>}
          {batch && <div style={{ marginTop: 8, fontWeight: 800 }}>{batch}</div>}
        </div>
      )}
    </>
  );
}

function Stat({ bg, label, value, active, onClick, disabled }: { bg: string; label: string; value: string; active: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" disabled={disabled} aria-pressed={active} onClick={onClick} style={{ cursor: disabled ? "wait" : "pointer", textAlign: "left", color: "#000", background: bg, border: `${active ? 3 : 2}px solid #000`, borderRadius: 10, padding: "12px 14px", boxShadow: shadow(4) }}>
      {active && <span style={{ float: "right", fontSize: 10, fontWeight: 900 }}>SHOWING</span>}
      <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase" }}>{label}</div>
      <div style={{ fontSize: 26, fontWeight: 900, lineHeight: 1.15 }}>{value}</div>
    </button>
  );
}
