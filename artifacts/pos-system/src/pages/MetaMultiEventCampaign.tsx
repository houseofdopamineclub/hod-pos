import { useEffect, useMemo, useRef, useState } from "react";
import {
  uploadCarouselImage, type CarouselImage, adsManagerLink, groupList, groupPreview, groupPublish, groupSave, liveTotalOf, setLiveStatus, uploadMetaReel,
  type EventOptions, type GroupLiveRecord, type MonthPlan, type MultiEventGroup, type PlannedEvent,
} from "@/lib/meta-ads";
import { defaultOptions, optionProblems, rupees } from "./meta-options";
import { C, box, button, chip, fieldLabel, input, sectionTitle } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";

// One campaign promoting 2–6 real events across calendar months. Nothing is sent to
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

/** Shared campaign budget and messaging destination; at most one uploaded reel. */
function force(o: EventOptions): EventOptions {
  const reel = o.reelUploads.find(r => r.enabled) ?? o.reelUploads[0];
  const reelUploads = reel ? [{ ...reel, enabled: true }] : [];
  return {
    ...o, destination: "messaging", budgetMode: "campaign",
    postBudget: Math.max(100, o.postBudget || 0), // Legacy validator; disabled post contributes zero.
    useDriveReel: false, reelUploads,
    reelUpload: reel ? { storagePath: reel.storagePath, name: reel.name } : null, reelAllDays: true,
  };
}

function blankGroup(plan: MonthPlan, first?: PlannedEvent): MultiEventGroup {
  const base = first ? defaultOptions(first) : null;
  const options = force(base ? { ...base, enableCarousel: false, carouselCards: [], enablePost: false, postUpload: null, enableReels: true, reelUploads: [], campaignBudget: Math.max(100, base.campaignBudget || 0) } : {
    postBudget: 0, reelBudget: 0, startDaysBefore: 7, endTime: "23:00", reelAllDays: true,
    copy: { headline: DEFAULT_TITLE, primaryText: DEFAULT_INTRO, description: "" },
    budgetMode: "campaign", campaignBudget: 1000, carouselBudget: 0, destination: "messaging",
    websiteUrl: "https://hodclub.in", enablePost: false, enableReels: true, enableCarousel: false,
    useDriveReel: false, reelUploads: [], carouselCards: [],
  });
  options.copy = { ...options.copy, headline: DEFAULT_TITLE, primaryText: DEFAULT_INTRO };
  return { month: plan.monthKey, title: DEFAULT_TITLE, intro: DEFAULT_INTRO, eventIds: [], startAt: "", endAt: "", options };
}

export default function MetaMultiEventCampaign({ plan, initialGroupId, onBack }: { plan: MonthPlan; initialGroupId?: string; onBack: () => void }) {
  const today = new Date(Date.now() + IST).toISOString().slice(0, 10);
  const [upcoming, setUpcoming] = useState<PlannedEvent[]>([]);
  const [filter, setFilter] = useState<"all" | "this" | "next">("all");
  const thisMonth = today.slice(0, 7);
  const nextMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1)).toISOString().slice(0, 7);
  const selectable = useMemo(() => upcoming.filter(e => e.status !== "finished" && e.date >= today)
    .sort((a,b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title)), [upcoming, today]);
  const byId = useMemo(() => new Map(selectable.map(e => [e.eventId, e])), [selectable]);
  const visible = selectable.filter(e => filter === "all" || e.date.startsWith(filter === "this" ? thisMonth : nextMonth));

  const [groups, setGroups] = useState<MultiEventGroup[]>([]);
  const [lives, setLives] = useState<GroupLiveRecord[]>([]);
  const [listState, setListState] = useState<"loading" | "ok" | "error">("loading");
  const [listError, setListError] = useState("");
  const [g, setG] = useState<MultiEventGroup | null>(null);
  const [dirty, setDirty] = useState(false);
  const [file, setFile] = useState<{ name: string; url: string } | null>(null);
  const [videoErr, setVideoErr] = useState(false);
  const openedInitial = useRef(false);
  // Local preview of the chosen file; revoke the object URL when replaced/unmounted.
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.url); }, [file]);
  const [busy, setBusy] = useState<"image" | "" | "save" | "preview" | "publish" | "status" | "upload">("");
  const [pct, setPct] = useState(0);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  async function reload() {
    setListState("loading"); setListError("");
    try {
      const r = await groupList(plan.monthKey);
      if (!r.groupCreatives || !Array.isArray(r.upcoming)) throw Error("Update the Firebase Meta Ads function first, then reload.");
      setUpcoming(r.upcoming);
      setGroups(r.groups); setLives(r.live); setListState("ok");
      if (!openedInitial.current && initialGroupId) {
        openedInitial.current = true;
        const x = r.groups.find(y => y.id === initialGroupId);
        if (x) open(x); else setErr("That saved campaign was not found for this month. Reload or pick it below.");
      }
    } catch (e: any) { setListError(e.message); setListState("error"); }
  }
  useEffect(() => { reload(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [plan.monthKey]);

  const edit = (p: Partial<MultiEventGroup>) => {
    setG(prev => (prev ? { ...prev, ...p } : prev)); setDirty(true); setNote("");
  };
  const editOpt = (p: Partial<EventOptions>) => {
    setG(prev => prev && ({ ...prev, options: force({ ...prev.options, ...p }) }));
    setDirty(true); setNote("");
  };

  const live = g?.id ? lives.find(l => l.groupId === g.id || l.eventId === g.id) ?? null : null;
  const readOnly = !!live;
  const reel = g?.options.reelUploads[0];
  const lastDate = g ? g.eventIds.map(id => byId.get(id)?.date ?? "").sort().pop() ?? "" : "";

  const problems: string[] = [];
  if (g) {
    if (g.eventIds.length < 2 || g.eventIds.length > 6) problems.push("Choose 2 to 6 events.");
    if (g.eventIds.some(id => !byId.has(id))) problems.push("Remove unavailable events before saving.");
    if (!g.title.trim() || g.title.length > 40) problems.push("Title is required (max 40 characters).");
    if (!g.intro.trim() || g.intro.length > 300) problems.push("Intro is required (max 300 characters).");
    const s = Date.parse(g.startAt), e = Date.parse(g.endAt);
    if (!Number.isFinite(s) || !Number.isFinite(e)) problems.push("Set both start and stop times.");
    else if (e <= s + 3600000) problems.push("Stop time must be at least an hour after start.");
    else if (e <= Date.now()) problems.push("Stop time is already over.");
    else if (lastDate && e > Date.parse(`${lastDate}T23:59:00+05:30`)) problems.push(`Stop by 11:59 PM IST on ${lastDate}.`);
    const o = g.options;
    if (o.enableReels && !reel) problems.push("Upload a reel or turn Reel off.");
    if (o.enablePost && !o.postUpload) problems.push("Upload a feed image.");
    if (o.enableStory && !o.storyUpload) problems.push("Upload a story image.");
    const first = g.eventIds.map(id => byId.get(id)).find(Boolean);
    if (first) optionProblems({ ...first, reel: null }, { ...o, enablePost: !!(o.enablePost || o.enableStory), postUpload: o.enablePost ? o.postUpload : o.storyUpload })
      .filter(p => !/ad window/i.test(p)).forEach(p => problems.push(p));
    else if (!Number.isInteger(g.options.campaignBudget) || g.options.campaignBudget < 100) problems.push("Campaign budget must be a whole number of at least ₹100.");
  }

  function startNew() {
    setFile(null); setVideoErr(false);
    setFilter("all");
    const first = plan.events.find(e => byId.has(e.eventId));
    setG(blankGroup(plan, first)); setDirty(true); setErr(""); setNote("");
  }
  function open(x: MultiEventGroup) {
    setFilter("all");
    setFile(null); setVideoErr(false);
    setG({ ...x, options: force(x.options) }); setDirty(false); setErr(""); setNote("");
  }

  async function save() {
    if (!g) return;
    setBusy("save"); setErr(""); setNote("");
    try {
      const r = await groupSave({ ...g, options: force(g.options) });
      setG({ ...r.group, options: force(r.group.options) }); setDirty(false);       setNote("Draft saved."); await reload();
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }
  async function publish() {
    if (!g?.id || dirty) return;
    // Read-only server validation first; nothing is sent to Meta here.
    setBusy("preview"); setErr(""); setNote("");
    let preview;
    try { preview = (await groupPreview(g)).preview; } catch (e: any) { setErr(e.message); setBusy(""); return; }
    setBusy("");
    if (!(await metaConfirm({
      tone: "publish",
      title: `Publish "${g.title}" to Meta now?`,
      lines: [
        `${formats(g.options).join(" + ")} for ${preview.events.length} events: ${preview.events.map(e => `${e.title} (${e.date})`).join(", ")}.`,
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
    if (status === "PAUSED" && !(await metaConfirm({ tone: "neutral", title: `Pause "${g?.title}"?`, lines: ["The campaign stops spending until you press Resume."], okLabel: "Pause ads" }))) return;
    setBusy("status"); setErr(""); setNote("");
    try {
      const r = await setLiveStatus(live.eventId, live.date, status);
      if (!r.changed) setErr(r.error || "Meta refused the change.");
      else setNote(status === "PAUSED" ? "Campaign paused in Meta." : "Campaign resumed in Meta.");
      await reload();
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }
  async function upload(f: File) {
    if (readOnly) return;
    setFile(prev => { if (prev) URL.revokeObjectURL(prev.url); return { name: f.name, url: URL.createObjectURL(f) }; });
    setVideoErr(false);
    setBusy("upload"); setPct(0); setErr("");
    const file = f;
    try {
      const r = await uploadMetaReel(file, setPct);
      editOpt({ reelUploads: [{ storagePath: r.storagePath, name: r.name, url: r.url, enabled: true }] });
    } catch (e: any) { setFile(null); setErr(`Reel upload failed. The saved reel has not changed. ${e.message}`); } finally { setBusy(""); }
  }

  const toggle = (id: string, on: boolean) => {
    if (!g) return;
    const ids = on ? [...g.eventIds, id] : g.eventIds.filter(x => x !== id);
    if (ids.length > 6) return;
    edit({ eventIds: ids });
  };
  const icebreakers = g ? [`I would like to book a table | ${g.title}`, `I would like to book an event | ${g.title}`] : [];
  async function back() {
    if (dirty && g && !readOnly && !(await metaConfirm({ tone: "neutral", title: "Leave without saving?", lines: ["Your unsaved changes to this multi-event campaign will be lost."], okLabel: "Leave" }))) return;
    onBack();
  }
  const reelSrc = file?.url ?? reel?.url ?? "";
  const msgBox = (bg: string) => ({ marginTop: 10, fontWeight: 800, padding: "8px 12px", border: "2px solid #000", borderRadius: 8, background: bg });

  return (
    <div style={{ ...box(C.sky), marginTop: 20 }} data-testid="section-multi-event">
      <button type="button" style={{ ...button("#fff"), marginBottom: 14 }} disabled={!!busy} onClick={back} data-testid="button-back-meta">&larr; Back to Meta Ads</button>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <div>
          <h2 style={{ ...sectionTitle, fontSize: 24 }}>Multi-event campaign</h2>
          <div style={{ fontSize: 13, fontWeight: 700 }}>One campaign for 2–6 upcoming events across months. WhatsApp + Instagram messages.</div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" style={button("#fff", "sm")} disabled={!!busy || listState === "loading"} onClick={reload} data-testid="button-group-reload">{listState === "loading" ? "Loading…" : "Reload list"}</button>
          <button type="button" style={button(C.yellow, "sm")} disabled={!!busy || listState !== "ok"} onClick={startNew} data-testid="button-group-new">New campaign</button>
        </div>
      </div>

      <div style={{ marginTop: 12 }} data-testid="list-groups">
        {listState === "error" && (
          <div role="alert" style={msgBox("#FFD6DC")}>Couldn't load saved multi-event campaigns: {listError}
            <button type="button" style={{ ...button("#fff", "sm"), marginLeft: 8 }} onClick={reload}>Retry</button></div>
        )}
        {listState === "ok" && groups.length === 0 && <div style={{ fontSize: 13, fontWeight: 700 }}>No saved campaigns for {plan.monthKey} yet.</div>}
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
          <div style={{ ...box(C.pink, 3), marginBottom: 0, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }} data-testid="panel-group-budget">
            <div>
              <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6 }}>TOTAL CAMPAIGN BUDGET</div>
              <div style={{ fontSize: 32, fontWeight: 900, lineHeight: 1.1 }} data-testid="text-group-budget">{rupees(live ? liveTotalOf(live) : g.options.campaignBudget)}</div>
              <div style={{ fontSize: 12, fontWeight: 700 }}>One budget shared by all {g.eventIds.length} selected events, not per event.</div>
            </div>
            <span style={chip(live ? (live.status === "PAUSED" ? C.yellow : C.green) : dirty ? "#fff" : C.mint)}>{live ? (live.status === "PAUSED" ? "Paused in Meta" : "Live in Meta") : dirty ? "Unsaved draft" : g.id ? "Saved draft" : "New draft"}</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
            <label><span style={fieldLabel}>Title ({g.title.length}/40)</span>
              <input style={{ ...input, width: "100%" }} maxLength={40} disabled={readOnly} value={g.title} onChange={e => edit({ title: e.target.value })} data-testid="input-group-title" /></label>
            <label><span style={fieldLabel}>Intro ({g.intro.length}/300)</span>
              <textarea style={{ ...input, width: "100%", fontFamily: "inherit" }} rows={2} maxLength={300} disabled={readOnly} value={g.intro} onChange={e => edit({ intro: e.target.value })} data-testid="input-group-intro" /></label>
          </div>

          <div>
            <span style={fieldLabel}>Events ({g.eventIds.length} of 2–6 selected)</span>
            <div role="group" aria-label="Filter event dates" style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "8px 0 12px" }}>
              {([ ["all", "All upcoming events"], ["this", "This month"], ["next", "Next month"] ] as const).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
                  style={button(filter === key ? C.yellow : "#fff", "sm")} data-testid={`filter-group-${key}`}>{label}</button>
              ))}
            </div>
            {g.eventIds.length > 0 && <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>
              Selected dates: {selectable.filter(e => g.eventIds.includes(e.eventId)).map(e => e.date).join(" · ") || "—"}
            </div>}
            {visible.length === 0 && <div style={{ fontSize: 13, fontWeight: 700 }}>No upcoming events in this view.</div>}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}>
              {visible.map(e => {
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
                Unavailable: {id} (finished or no longer published)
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
          {lastDate && <div style={{ fontSize: 12, fontWeight: 700 }}>Last selected event: {lastDate} · Draft filed under {g.month}</div>}

          <GroupArtwork options={g.options} locked={readOnly} busy={!!busy} change={editOpt}
            uploading={on => setBusy(on ? "image" : "")} error={setErr} />
          {g.options.enableReels && <div style={{ border: "2px solid #000", borderRadius: 10, padding: 12, background: C.cream }}>
            <span style={fieldLabel}>Reel (uploaded once, used for all selected events)</span>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              {!readOnly && (
                <label style={{ ...button(C.yellow, "lg"), cursor: busy ? "not-allowed" : "pointer", opacity: busy ? 0.6 : 1 }} data-testid="button-group-choose-reel">
                  {reel ? "Replace reel" : "Choose reel"}
                  <input type="file" accept=".mp4,.mov,video/mp4,video/quicktime" disabled={!!busy}
                    style={{ position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" }}
                    onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} data-testid="input-group-reel" />
                </label>
              )}
              <div style={{ fontWeight: 800, fontSize: 13, minWidth: 0, overflowWrap: "anywhere" }} data-testid="text-group-reel">
                {busy === "upload" ? `Uploading ${file?.name ?? ""}… ${pct}%` : reel ? `Using: ${reel.name}` : "No reel chosen yet."}
              </div>
            </div>
            {busy === "upload" && (
              <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Reel upload" style={{ marginTop: 8, height: 10, border: "2px solid #000", borderRadius: 6, background: "#fff", overflow: "hidden" }}>
                <div style={{ height: "100%", width: "100%", background: C.green, transform: `scaleX(${pct / 100})`, transformOrigin: "left", transition: "transform .2s" }} />
              </div>
            )}
            {readOnly && <div style={{ fontSize: 12, fontWeight: 700, marginTop: 6 }}>Published creatives are read-only.</div>}
            {reelSrc && (
              <video key={reelSrc} src={reelSrc} controls playsInline preload="metadata" onError={() => setVideoErr(true)} onLoadedData={() => setVideoErr(false)}
                style={{ display: "block", marginTop: 10, width: "100%", maxWidth: 260, aspectRatio: "9 / 16", background: "#111", border: "2px solid #000", borderRadius: 8 }} data-testid="video-group-reel" />
            )}
            {reelSrc && videoErr && <div style={{ fontSize: 12, fontWeight: 800, color: C.amber, marginTop: 6 }}>This browser can't play this video (common with some MOV/HEVC files). The upload is still fine for Meta.</div>}
          </div>}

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
              <button type="button" style={button("#fff")} disabled={!!busy || !dirty || listState !== "ok" || g.eventIds.some(id => !byId.has(id))} onClick={save} data-testid="button-group-save">{busy === "save" ? "Saving…" : dirty ? "Save draft" : "Saved"}</button>
              <button type="button" style={button(C.green, "lg")} disabled={!!busy || dirty || listState !== "ok" || !g.id || problems.length > 0} onClick={publish} data-testid="button-group-publish">
                {busy === "preview" ? "Checking…" : busy === "publish" ? "Publishing… (up to 3 min)" : `Publish · ${rupees(g.options.campaignBudget)}`}
              </button>
            </div>
          )}
          {!readOnly && dirty && <div style={{ fontSize: 13, fontWeight: 700 }}>Unsaved changes. Save the draft before publishing.</div>}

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

const choices = [
  ["enableReels", "Reel", "MP4 / MOV"], ["enablePost", "Insta post", "1:1 or 4:5"],
  ["enableStory", "Insta story", "9:16"], ["enableCarousel", "Carousel", "2–10 cards"],
] as const;
const formats = (o: EventOptions) => choices.filter(([key]) => o[key]).map(([key, name]) =>
  key === "enableCarousel" ? `${name} (${o.carouselCards.length} cards)` : name);

function GroupArtwork({options: o, locked, busy, change, uploading, error}: {
  options: EventOptions; locked: boolean; busy: boolean; change: (patch: Partial<EventOptions>) => void;
  uploading: (on: boolean) => void; error: (message: string) => void;
}) {
  const [progress, setProgress] = useState("");
  const cards = o.carouselCards;
  const disabled = locked || busy;
  type Slot = "postUpload" | "storyUpload" | "carouselCards";
  async function add(slot: Slot, files: File[]) {
    if (!files.length || disabled) return;
    const multi = slot === "carouselCards";
    if (multi && files.length + cards.length > 10) return error(`You can add ${10 - cards.length} more cards.`);
    uploading(true); error("");
    try {
      const images: CarouselImage[] = [];
      for (const file of files) {
        setProgress(`Uploading ${images.length + 1} of ${files.length} · ${file.name}`);
        const img = new Image();
        img.src = URL.createObjectURL(file);
        try {
          await img.decode();
          const ratio = img.naturalWidth / img.naturalHeight;
          const allowed = multi ? [1] : slot === "storyUpload" ? [9/16] : [1, 4/5];
          if (!allowed.some(r => Math.abs(ratio - r) < 0.01)) throw Error(`${file.name}: use ${multi ? "square" : slot === "storyUpload" ? "9:16" : "square or 4:5"} artwork.`);
        } finally { URL.revokeObjectURL(img.src); }
        images.push(await uploadCarouselImage(file));
      }
      change(multi ? {carouselCards: [...cards, ...images]} : {[slot]: images[0]});
    } catch (e: any) { error(`Upload failed. Previous artwork kept. ${e.message}`); }
    finally { uploading(false); setProgress(""); }
  }
  function choose(slot: Slot, title: string) {
    return !locked && <label style={{...button(C.yellow, "sm"), display:"inline-block", opacity:busy ? 0.5 : 1}}>
      {title}<input hidden type="file" disabled={disabled} multiple={slot === "carouselCards"} accept="image/jpeg,image/png"
        data-testid={`group-${slot}`} onChange={e => {const files = Array.from(e.target.files ?? []); e.target.value = ""; void add(slot, files);}} />
    </label>;
  }
  function move(i: number, step: number) {
    const next = [...cards];
    next.splice(i + step, 0, ...next.splice(i, 1)); change({carouselCards: next});
  }
  return <section style={{...box("#fff", 2), marginBottom:0, display:"grid", gap:12, minWidth:0}}>
    <div><div style={fieldLabel}>Ad formats</div><div style={{fontSize:13,fontWeight:700}}>Choose one or more. All formats share the campaign budget.</div></div>
    <div style={{display:"grid", gridTemplateColumns:"repeat(auto-fit,minmax(min(145px,100%),1fr))", gap:8}}>
      {choices.map(([key,title,hint]) => <label key={key} style={{background:o[key] ? C.mint : C.paper, padding:10, border:"2px solid", borderRadius:8, cursor:disabled ? "default" : "pointer"}}>
        <input type="checkbox" disabled={disabled} checked={!!o[key]} onChange={e => change({[key]:e.target.checked})} data-testid={`group-${key}`} style={{accentColor:"black"}} /> <strong>{title}</strong>
        <div style={{fontSize:12, marginTop:4, fontWeight:700}}>{hint}</div>
      </label>)}
    </div>
    {(o.enablePost || o.enableStory || o.enableCarousel) && <div style={{fontSize:13}}>JPG or PNG · Up to 30 MB per image. Only checked formats will run.</div>}
    <div style={{display:"flex",flexWrap:"wrap",gap:10}}>
      {([['postUpload',o.enablePost,'Feed · 1080 × 1080 or 1080 × 1350'],['storyUpload',o.enableStory,'Story · 1080 × 1920']] as const).map(([key,show,title])=>show &&
        <div key={key} style={{flex:"1 1 220px",minWidth:0,background:C.cream,border:"2px solid",padding:12,borderRadius:8}}>
          <div style={{fontWeight:800,marginBottom:10,fontSize:13}}>{title}</div>
          {o[key] && <div style={{overflowWrap:"anywhere",fontSize:13,marginBottom:10}}><img src={o[key]?.url} alt={title} style={{display:"block",maxWidth:"100%",maxHeight:190}}/>{o[key]?.name}</div>}
          {choose(key, `${o[key] ? "Replace" : "Choose"} ${key === "postUpload" ? "post" : "story"}`)}
        </div>)}
    </div>
    {o.enableCarousel && <div><div style={{fontWeight:800,fontSize:13,marginBottom:10}}>Carousel · {cards.length}/10 cards · 1080 × 1080 each</div>
      <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>{cards.map((card,i)=><div key={card.storagePath} style={{width:150, maxWidth:"100%", overflowWrap:"anywhere",fontSize:12,fontWeight:700, marginBottom:10}}>
        <img src={card.url} alt={`Card ${i+1}`} style={{width:"100%",aspectRatio:"1",objectFit:"contain",border:"2px solid",borderRadius:6}}/>
        <div>{i+1}. {card.name}</div>
        {!locked && <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:6}}>
          {[-1,1].map(step=><button key={step} type="button" style={button("#fff","sm")} disabled={busy || !cards[i+step]} aria-label={`Move card ${i+1} ${step<0?"earlier":"later"}`} onClick={()=>move(i,step)}>{step<0?"←":"→"}</button>)}
          <button type="button" disabled={busy} style={button(C.pink,"sm")} onClick={()=>change({carouselCards:cards.filter((_,j)=>j!==i)})}>Remove</button>
        </div>}
      </div>)}</div>{cards.length<10 && choose("carouselCards","Add cards")}
    </div>}
    {progress && <div role="status" style={{overflowWrap:"anywhere"}}>{progress}</div>}
  </section>;
}
