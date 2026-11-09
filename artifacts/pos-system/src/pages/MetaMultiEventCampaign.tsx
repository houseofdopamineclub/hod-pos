import { useEffect, useMemo, useState } from "react";
import {
  adsManagerLink, groupList, groupPreview, groupPublish, groupSave, liveTotalOf, setLiveStatus, uploadMetaReel,
  type EventOptions, type GroupLiveRecord, type GroupPreview, type MonthPlan, type MultiEventGroup, type PlannedEvent,
} from "@/lib/meta-ads";
import { defaultOptions, optionProblems, rupees } from "./meta-options";
import { C, box, button, chip, fieldLabel, input, sectionTitle } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";

// One reel promoting 2–6 real events of the selected month. Nothing is sent to
// Meta until the owner saves, reviews the current server preview and confirms.

const DEFAULT_TITLE = "HOD ANNIVERSARY WEEK";
const DEFAULT_INTRO = "HOD turns 2! Join our Anniversary Week celebrations.";
const IST = 330 * 60000;

const toLocal = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t + IST).toISOString().slice(0, 16) : "";
};
const toIso = (local: string) => (local ? `${local}:00+05:30` : "");
const fmt = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "(not set)";
};

/** Reel-only, campaign budget, messaging destination, exactly one uploaded reel. */
function force(o: EventOptions): EventOptions {
  const reel = o.reelUploads.find(r => r.enabled) ?? o.reelUploads[0];
  const reelUploads = reel ? [{ ...reel, enabled: true }] : [];
  return {
    ...o, destination: "messaging", budgetMode: "campaign", enablePost: false, postUpload: null,
    postBudget: Math.max(100, o.postBudget || 0), // Legacy validator; disabled post contributes zero.
    enableCarousel: false, carouselCards: [], enableReels: true, useDriveReel: false, reelUploads,
    reelUpload: reel ? { storagePath: reel.storagePath, name: reel.name } : null, reelAllDays: true,
  };
}

function blankGroup(plan: MonthPlan, first?: PlannedEvent): MultiEventGroup {
  const base = first ? defaultOptions(first) : null;
  const options = force(base ? { ...base, reelUploads: [], campaignBudget: Math.max(100, base.campaignBudget || 0) } : {
    postBudget: 0, reelBudget: 0, startDaysBefore: 7, endTime: "23:00", reelAllDays: true,
    copy: { headline: DEFAULT_TITLE, primaryText: DEFAULT_INTRO, description: "" },
    budgetMode: "campaign", campaignBudget: 1000, carouselBudget: 0, destination: "messaging",
    websiteUrl: "https://hodclub.in", enablePost: false, enableReels: true, enableCarousel: false,
    useDriveReel: false, reelUploads: [], carouselCards: [],
  });
  options.copy = { ...options.copy, headline: DEFAULT_TITLE, primaryText: DEFAULT_INTRO };
  return { month: plan.monthKey, title: DEFAULT_TITLE, intro: DEFAULT_INTRO, eventIds: [], startAt: "", endAt: "", options };
}

export default function MetaMultiEventCampaign({ plan }: { plan: MonthPlan }) {
  const today = new Date(Date.now() + IST).toISOString().slice(0, 10);
  const byId = useMemo(() => new Map(plan.events.map(e => [e.eventId, e])), [plan]);
  const selectable = plan.events.filter(e => e.status !== "finished" && e.date >= today);

  const [groups, setGroups] = useState<MultiEventGroup[]>([]);
  const [lives, setLives] = useState<GroupLiveRecord[]>([]);
  const [listState, setListState] = useState<"loading" | "ok" | "error">("loading");
  const [listError, setListError] = useState("");
  const [g, setG] = useState<MultiEventGroup | null>(null);
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState<GroupPreview | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "preview" | "publish" | "status" | "upload">("");
  const [pct, setPct] = useState(0);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  async function reload() {
    setListState("loading"); setListError("");
    try {
      const r = await groupList(plan.monthKey);
      setGroups(r.groups); setLives(r.live); setListState("ok");
    } catch (e: any) { setListError(e.message); setListState("error"); }
  }
  useEffect(() => { reload(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [plan.monthKey]);

  const edit = (p: Partial<MultiEventGroup>) => {
    setG(prev => (prev ? { ...prev, ...p } : prev)); setDirty(true); setPreview(null); setNote("");
  };
  const editOpt = (p: Partial<EventOptions>) => g && edit({ options: force({ ...g.options, ...p }) });

  const live = g?.id ? lives.find(l => l.groupId === g.id || l.eventId === g.id) ?? null : null;
  const readOnly = !!live;
  const reel = g?.options.reelUploads[0];
  const lastDate = g ? g.eventIds.map(id => byId.get(id)?.date ?? "").sort().pop() ?? "" : "";

  const problems: string[] = [];
  if (g) {
    if (g.eventIds.length < 2 || g.eventIds.length > 6) problems.push("Choose 2 to 6 events.");
    if (!g.title.trim() || g.title.length > 40) problems.push("Title is required (max 40 characters).");
    if (!g.intro.trim() || g.intro.length > 300) problems.push("Intro is required (max 300 characters).");
    const s = Date.parse(g.startAt), e = Date.parse(g.endAt);
    if (!Number.isFinite(s) || !Number.isFinite(e)) problems.push("Set both start and stop times.");
    else if (e <= s + 3600000) problems.push("Stop time must be at least an hour after start.");
    else if (e <= Date.now()) problems.push("Stop time is already over.");
    if (!reel) problems.push("Upload the reel.");
    const first = g.eventIds.map(id => byId.get(id)).find(Boolean);
    if (first) optionProblems({ ...first, reel: null }, g.options)
      .filter(p => !/ad window/i.test(p)).forEach(p => problems.push(p));
    else if (!Number.isInteger(g.options.campaignBudget) || g.options.campaignBudget < 100) problems.push("Campaign budget must be a whole number of at least ₹100.");
  }

  function startNew() {
    const first = selectable[0];
    setG(blankGroup(plan, first)); setDirty(true); setPreview(null); setErr(""); setNote("");
  }
  function open(x: MultiEventGroup) {
    setG({ ...x, options: force(x.options) }); setDirty(false); setPreview(null); setErr(""); setNote("");
  }

  async function save() {
    if (!g) return;
    setBusy("save"); setErr(""); setNote("");
    try {
      const r = await groupSave({ ...g, options: force(g.options) });
      setG({ ...r.group, options: force(r.group.options) }); setDirty(false); setPreview(null);
      setNote("Draft saved."); await reload();
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }
  async function runPreview() {
    if (!g?.id || dirty) return;
    setBusy("preview"); setErr("");
    try { setPreview((await groupPreview(g)).preview); } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }
  async function publish() {
    if (!g?.id || dirty || !preview) return;
    if (!(await metaConfirm({
      tone: "publish",
      title: `Publish "${g.title}" to Meta now?`,
      lines: [
        `One reel for ${preview.events.length} events: ${preview.events.map(e => e.title).join(", ")}.`,
        "Destination: WhatsApp + Instagram messages.",
        `Runs ${fmt(preview.start)} to ${fmt(preview.end)}.`,
        `Ads go LIVE immediately and can spend up to ${rupees(preview.totalBudget)} in total.`,
      ],
      okLabel: `Yes, publish ${rupees(preview.totalBudget)}`,
    }))) return;
    setBusy("publish"); setErr(""); setNote("");
    try {
      const r = await groupPublish(g);
      setG({ ...r.group, options: force(r.group.options) });
      if (r.live.state === "failed") setErr(`Meta refused at the ${r.live.step} step: ${r.live.error}`);
      else setNote(r.live.alreadyExisted ? "Already published earlier." : "Published. Ads are ON in Meta.");
      await reload();
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }
  async function changeStatus(status: "ACTIVE" | "PAUSED") {
    if (!live) return;
    if (status === "PAUSED" && !(await metaConfirm({ tone: "neutral", title: `Pause "${g?.title}"?`, lines: ["The reel stops spending until you press Resume."], okLabel: "Pause ads" }))) return;
    setBusy("status"); setErr(""); setNote("");
    try {
      const r = await setLiveStatus(live.eventId, live.date, status);
      if (!r.changed) setErr(r.error || "Meta refused the change.");
      else setNote(status === "PAUSED" ? "Campaign paused in Meta." : "Campaign resumed in Meta.");
      await reload();
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }
  async function upload(file: File) {
    setBusy("upload"); setPct(0); setErr("");
    try {
      const r = await uploadMetaReel(file, setPct);
      editOpt({ reelUploads: [{ storagePath: r.storagePath, name: r.name, url: r.url, enabled: true }] });
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }

  const toggle = (id: string, on: boolean) => {
    if (!g) return;
    const ids = on ? [...g.eventIds, id] : g.eventIds.filter(x => x !== id);
    if (ids.length > 6) return;
    edit({ eventIds: ids });
  };
  const icebreakers = g ? [`I would like to book a table | ${g.title}`, `I would like to book an event | ${g.title}`] : [];
  const msgBox = (bg: string) => ({ marginTop: 10, fontWeight: 800, padding: "8px 12px", border: "2px solid #000", borderRadius: 8, background: bg });

  return (
    <div style={{ ...box(C.sky), marginTop: 20 }} data-testid="section-multi-event">
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <div>
          <h3 style={sectionTitle}>Multi-event campaign · one reel</h3>
          <div style={{ fontSize: 13, fontWeight: 700 }}>One reel linked to 2–6 events of {plan.monthKey}. Destination: WhatsApp + Instagram messages.</div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" style={button("#fff", "sm")} disabled={listState === "loading"} onClick={reload} data-testid="button-group-reload">{listState === "loading" ? "Loading…" : "Reload list"}</button>
          <button type="button" style={button(C.yellow, "sm")} disabled={!!busy} onClick={startNew} data-testid="button-group-new">Create multi-event campaign</button>
        </div>
      </div>

      <div style={{ marginTop: 12 }} data-testid="list-groups">
        {listState === "error" && (
          <div role="alert" style={msgBox("#FFD6DC")}>Couldn't load saved multi-event campaigns: {listError}
            <button type="button" style={{ ...button("#fff", "sm"), marginLeft: 8 }} onClick={reload}>Retry</button></div>
        )}
        {listState === "ok" && groups.length === 0 && <div style={{ fontSize: 13, fontWeight: 700 }}>No saved multi-event campaigns for this month yet.</div>}
        {listState === "ok" && groups.length > 0 && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {groups.map(x => {
              const l = lives.find(r => r.groupId === x.id || r.eventId === x.id);
              return (
                <button key={x.id} type="button" style={button(g?.id === x.id ? C.green : "#fff", "sm")} disabled={!!busy} onClick={() => open(x)} data-testid={`button-group-open-${x.id}`}>
                  {x.title} · {x.eventIds.length} events · {l ? (l.status === "PAUSED" ? "Paused" : "Live") : "Draft"}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {g && (
        <div style={{ marginTop: 16, display: "grid", gap: 14 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
            <label><span style={fieldLabel}>Title ({g.title.length}/40)</span>
              <input style={{ ...input, width: "100%" }} maxLength={40} disabled={readOnly} value={g.title} onChange={e => edit({ title: e.target.value })} data-testid="input-group-title" /></label>
            <label><span style={fieldLabel}>Intro ({g.intro.length}/300)</span>
              <textarea style={{ ...input, width: "100%", fontFamily: "inherit" }} rows={2} maxLength={300} disabled={readOnly} value={g.intro} onChange={e => edit({ intro: e.target.value })} data-testid="input-group-intro" /></label>
          </div>

          <div>
            <span style={fieldLabel}>Events ({g.eventIds.length} of 2–6 selected)</span>
            {selectable.length === 0 && <div style={{ fontSize: 13, fontWeight: 700 }}>No upcoming events this month.</div>}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}>
              {selectable.map(e => {
                const on = g.eventIds.includes(e.eventId);
                return (
                  <label key={e.eventId} style={{ display: "flex", gap: 8, alignItems: "center", padding: 8, border: "2px solid #000", borderRadius: 8, background: on ? C.mint : "#fff", fontWeight: 700, fontSize: 13, cursor: readOnly ? "default" : "pointer" }}>
                    <input type="checkbox" checked={on} disabled={readOnly || (!on && g.eventIds.length >= 6)} onChange={ev => toggle(e.eventId, ev.target.checked)}
                      style={{ width: 18, height: 18, accentColor: "#000" }} data-testid={`toggle-group-event-${e.eventId}`} />
                    <span>{e.date} · {e.title}</span>
                  </label>
                );
              })}
            </div>
            {g.eventIds.filter(id => !selectable.some(e => e.eventId === id)).map(id => (
              <div key={id} style={{ fontSize: 13, fontWeight: 700, marginTop: 6 }}>
                Saved: {byId.get(id) ? `${byId.get(id)!.date} · ${byId.get(id)!.title} (past/finished)` : `event ${id} (not in this month's plan)`}
                {!readOnly && <button type="button" style={{ ...button("#fff", "sm"), marginLeft: 8 }} onClick={() => toggle(id, false)}>Remove</button>}
              </div>
            ))}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
            <label><span style={fieldLabel}>Start (IST)</span>
              <input type="datetime-local" style={{ ...input, width: "100%" }} disabled={readOnly} value={toLocal(g.startAt)} onChange={e => edit({ startAt: toIso(e.target.value) })} data-testid="input-group-start" /></label>
            <label><span style={fieldLabel}>Stop (IST)</span>
              <input type="datetime-local" style={{ ...input, width: "100%" }} disabled={readOnly} value={toLocal(g.endAt)} onChange={e => edit({ endAt: toIso(e.target.value) })} data-testid="input-group-end" /></label>
            <label><span style={fieldLabel}>Total campaign budget ₹ (min 100)</span>
              <input type="number" min={100} step={100} style={{ ...input, width: "100%", background: C.pink }} disabled={readOnly} value={g.options.campaignBudget}
                onChange={e => editOpt({ campaignBudget: e.target.value === "" ? 0 : Math.trunc(Number(e.target.value)) })} data-testid="input-group-budget" /></label>
          </div>
          {lastDate && <div style={{ fontSize: 12, fontWeight: 700 }}>Last selected event: {lastDate}</div>}

          <div style={{ border: "2px solid #000", borderRadius: 10, padding: 12, background: C.cream }}>
            <span style={fieldLabel}>Reel (uploaded once, used for all selected events)</span>
            {reel ? <div style={{ fontWeight: 800, fontSize: 13 }} data-testid="text-group-reel">Using: {reel.name}</div> : <div style={{ fontSize: 13 }}>No reel uploaded yet.</div>}
            {!readOnly && (
              <input type="file" accept=".mp4,.mov,video/mp4,video/quicktime" disabled={!!busy} style={{ marginTop: 8 }}
                onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} data-testid="input-group-reel" />
            )}
            {busy === "upload" && <div style={{ fontWeight: 800, marginTop: 6 }}>Uploading… {pct}%</div>}
          </div>

          <div style={{ display: "grid", gap: 10 }}>
            <label><span style={fieldLabel}>Headline ({g.options.copy.headline.length}/255)</span>
              <input style={{ ...input, width: "100%" }} maxLength={255} disabled={readOnly} value={g.options.copy.headline}
                onChange={e => editOpt({ copy: { ...g.options.copy, headline: e.target.value } })} data-testid="input-group-headline" /></label>
            <label><span style={fieldLabel}>Primary ad text ({g.options.copy.primaryText.length}/2200)</span>
              <textarea style={{ ...input, width: "100%", fontFamily: "inherit" }} rows={6} maxLength={2200} disabled={readOnly} value={g.options.copy.primaryText}
                onChange={e => editOpt({ copy: { ...g.options.copy, primaryText: e.target.value } })} data-testid="input-group-primary" /></label>
          </div>

          <div>
            <span style={fieldLabel}>Chat starters (icebreakers)</span>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {icebreakers.map(t => <span key={t} style={chip("#fff")}>{t}</span>)}
            </div>
          </div>

          {!readOnly && problems.map((p, i) => <div key={i} style={{ color: C.red, fontWeight: 800, fontSize: 13 }}>{p}</div>)}

          {!readOnly && (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button type="button" style={button("#fff")} disabled={!!busy || !dirty} onClick={save} data-testid="button-group-save">{busy === "save" ? "Saving…" : dirty ? "Save draft" : "Saved"}</button>
              <button type="button" style={button(C.blue)} disabled={!!busy || dirty || !g.id || problems.length > 0} onClick={runPreview} data-testid="button-group-preview">{busy === "preview" ? "Loading preview…" : "Server preview"}</button>
              <button type="button" style={button(C.green, "lg")} disabled={!!busy || dirty || !g.id || !preview || problems.length > 0} onClick={publish} data-testid="button-group-publish">
                {busy === "publish" ? "Publishing… (up to 3 min)" : preview ? `Publish · ${rupees(preview.totalBudget)}` : "Publish (review preview first)"}
              </button>
            </div>
          )}
          {!readOnly && dirty && <div style={{ fontSize: 13, fontWeight: 700 }}>Unsaved changes. Save, then load the server preview before publishing.</div>}

          {preview && !dirty && (
            <div style={{ ...box("#fff", 3) }} data-testid="panel-group-preview">
              <div style={{ fontWeight: 900, marginBottom: 6 }}>Server preview (read-only, nothing sent)</div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>{fmt(preview.start)} → {fmt(preview.end)} · total {rupees(preview.totalBudget)} · WhatsApp + Instagram messages</div>
              <ul style={{ margin: "8px 0", paddingLeft: 18 }}>
                {preview.events.map(e => <li key={e.id}>{e.date} · {e.title} · <a href={e.url} target="_blank" rel="noreferrer">{e.url}</a></li>)}
              </ul>
              <div style={{ fontSize: 12, fontWeight: 900 }}>Icebreakers</div>
              <ul style={{ margin: "4px 0 8px", paddingLeft: 18 }}>{preview.iceBreakers.map(t => <li key={t}>{t}</li>)}</ul>
              <div style={{ fontSize: 12, fontWeight: 900 }}>Bot reply: table</div>
              <pre style={{ whiteSpace: "pre-wrap", background: C.cream, padding: 8, border: "2px solid #000", borderRadius: 8, fontFamily: "inherit" }}>{preview.replyTable}</pre>
              <div style={{ fontSize: 12, fontWeight: 900 }}>Bot reply: ticket</div>
              <pre style={{ whiteSpace: "pre-wrap", background: C.cream, padding: 8, border: "2px solid #000", borderRadius: 8, fontFamily: "inherit" }}>{preview.replyTicket}</pre>
            </div>
          )}

          {live && (
            <div style={{ ...box(live.status === "PAUSED" ? C.cream : C.mint, 3), display: "grid", gap: 8 }} data-testid="panel-group-live">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <span style={chip(live.status === "PAUSED" ? C.yellow : C.green)}>{live.status === "PAUSED" ? "Paused in Meta" : "Live in Meta"}</span>
                <span style={chip(C.pink)}>Campaign budget {rupees(liveTotalOf(live))}</span>
                <span style={chip("#fff")}>WhatsApp + Instagram</span>
                <span style={chip("#fff")}>{fmt(live.start)} → {fmt(live.end)}</span>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <a href={adsManagerLink(live.campaignId)} target="_blank" rel="noreferrer" style={button(C.blue)} data-testid="link-group-ads-manager">Open in Ads Manager</a>
                {live.status === "PAUSED"
                  ? <button type="button" style={button(C.green)} disabled={!!busy} onClick={() => changeStatus("ACTIVE")} data-testid="button-group-resume">{busy === "status" ? "Resuming…" : "Resume"}</button>
                  : <button type="button" style={button(C.yellow)} disabled={!!busy} onClick={() => changeStatus("PAUSED")} data-testid="button-group-pause">{busy === "status" ? "Pausing…" : "Pause"}</button>}
              </div>
              {live.warnings.map((w, i) => <div key={i} style={{ color: C.amber, fontWeight: 700, fontSize: 13 }}>{w}</div>)}
            </div>
          )}
        </div>
      )}
      {err && <div role="alert" style={msgBox("#FFD6DC")}>{err}</div>}
      {note && !err && <div role="status" style={msgBox(C.mint)}>{note}</div>}
    </div>
  );
}
