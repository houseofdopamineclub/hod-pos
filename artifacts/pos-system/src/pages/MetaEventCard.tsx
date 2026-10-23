import { useState } from "react";
import {
  adsManagerLink, deleteLive, deleteMetaTest, setLiveStatus,
  type EventOptions, type LiveRecord, type PlannedEvent, type TestRecord,
} from "@/lib/meta-ads";

// One event on the Meta review list: tick to include, fix the ad text with the
// pencil, adjust the post and reel budgets and the ad window, then publish.
// Once published the card shows the live campaign with Pause/Resume/Delete,
// which only ever touch the campaign this tool recorded for this event.

import { C, box, button, chip, fieldLabel, input, shadow } from "./meta-ui";

export const cardStyle = box();
const btn = button(C.pink, "sm");
const plain = button("#fff", "sm");
export const rupees = (n: number) => `₹${(Number.isFinite(n) ? n : 0).toLocaleString("en-IN")}`;
const IST = 5.5 * 3600 * 1000;
const WEEKEND = new Set([0, 5, 6]);

export function defaultOptions(e: PlannedEvent): EventOptions {
  const d = e.draft;
  return {
    postBudget: d?.postBudget ?? e.budget,
    reelBudget: e.reel ? (d?.reelBudget ?? e.reelBudget) : 0,
    startDaysBefore: d?.startDaysBefore ?? e.startDaysBefore,
    endTime: d?.endTime ?? e.endTime,
    reelAllDays: d?.reelAllDays ?? false,
    copy: d?.copy ?? e.copy,
  };
}

/** Ad window in UTC ms, mirroring the server: start at midnight N days before, stop on event night. */
export function adWindow(date: string, o: EventOptions) {
  const [y, m, d] = date.split("-").map(Number);
  const [h, min] = (o.endTime || "22:00").split(":").map(Number);
  const start = Math.max(Date.UTC(y, m - 1, d - o.startDaysBefore) - IST, Date.now());
  const end = Date.UTC(y, m - 1, d + (h < 12 ? 1 : 0), h, min) - IST;
  return { start, end };
}

function windowHasWeekend(start: number, end: number) {
  for (let t = start; t < end; t += 3600 * 1000) if (WEEKEND.has(new Date(t + IST).getUTCDay())) return true;
  return false;
}

const fmtDate = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });
};

const fmt = (ms: number) =>
  new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Total money this card would spend if published with these options. */
export function cardTotal(e: PlannedEvent, o: EventOptions) {
  const { start, end } = adWindow(e.date, o);
  const reelRuns = !!e.reel && o.reelBudget > 0 && (o.reelAllDays || windowHasWeekend(start, end));
  return (o.postBudget || 0) + (reelRuns ? o.reelBudget : 0);
}

export function optionProblems(o: EventOptions, date: string): string[] {
  const out: string[] = [];
  if (!Number.isInteger(o.postBudget) || o.postBudget < 100) out.push("Post budget must be at least ₹100.");
  if (!Number.isInteger(o.reelBudget) || (o.reelBudget !== 0 && o.reelBudget < 100)) out.push("Reel budget must be ₹0 or at least ₹100.");
  if (!o.copy.headline.trim() || !o.copy.primaryText.trim()) out.push("Headline and primary text can't be empty.");
  const { start, end } = adWindow(date, o);
  if (end <= start + 3600 * 1000) out.push("The ad window is already over or shorter than an hour.");
  return out;
}

type CopyKey = keyof EventOptions["copy"];
const COPY_FIELDS: { key: CopyKey; title: string; max: number; soft?: number; multiline?: boolean }[] = [
  { key: "headline", title: "Headline", max: 255, soft: 40 },
  { key: "primaryText", title: "Primary text", max: 2200, multiline: true },
  { key: "description", title: "Description", max: 255, soft: 30 },
];

function CopyField({ title, value, max, soft, multiline, onSave }: {
  title: string; value: string; max: number; soft?: number; multiline?: boolean; onSave: (v: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  return (
    <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 8, padding: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 6 }}>
        <span style={{ ...fieldLabel, marginBottom: 0 }}>{title}</span>
        {!editing && (
          <button type="button" aria-label={`Edit ${title.toLowerCase()}`} onClick={() => { setText(value); setEditing(true); }}
            style={button(C.yellow, "sm")}>✏️ Edit</button>
        )}
      </div>
      {editing ? (
        <div>
          <textarea value={text} maxLength={max} rows={multiline ? 12 : 2} onChange={ev => setText(ev.target.value)} autoFocus
            style={{ ...input, width: "100%", fontFamily: "inherit", fontWeight: 500 }} />
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
            <button type="button" style={button(C.green, "sm")} onClick={() => { onSave(text); setEditing(false); }}>Save</button>
            <button type="button" style={plain} onClick={() => setEditing(false)}>Cancel</button>
            <span style={{ fontSize: 12, fontWeight: 700, color: soft && text.length > soft ? C.amber : "#555" }}>
              {text.length}/{max}{soft && text.length > soft ? ` · over ${soft} may get cut off on phones` : ""}
            </span>
          </div>
        </div>
      ) : (
        <div style={{ whiteSpace: multiline ? "pre-wrap" : "normal", fontSize: 14, lineHeight: 1.5 }}>{value || <i style={{ color: "#888" }}>(empty)</i>}</div>
      )}
    </div>
  );
}

/** Collapsed by default so a long month list stays short; the headline peeks through. */
function AdText({ e, options, onCommit }: { e: PlannedEvent; options: EventOptions; onCommit: (o: EventOptions) => void }) {
  const [open, setOpen] = useState(false);
  const edited = JSON.stringify(options.copy) !== JSON.stringify(e.copy);
  return (
    <div style={{ border: "2px solid #000", borderRadius: 10, background: C.sky, overflow: "hidden" }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", background: "transparent", border: 0, cursor: "pointer", textAlign: "left", color: "#000" }}>
        <span style={{ fontSize: 18 }}>📝</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontWeight: 900, fontSize: 13 }}>AD TEXT {edited && <span style={{ ...chip(C.yellow), fontSize: 10, padding: "0 6px", marginLeft: 6 }}>EDITED</span>}</span>
          <span style={{ display: "block", fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{options.copy.headline || "(no headline)"}</span>
        </span>
        <span style={{ ...button("#fff", "sm"), boxShadow: shadow(2) }}>{open ? "Hide ▲" : "Show & edit ▼"}</span>
      </button>
      {open && (
        <div style={{ display: "grid", gap: 10, padding: "0 14px 14px" }}>
          {COPY_FIELDS.map(f => (
            <CopyField key={f.key + e.eventId} title={f.title} value={options.copy[f.key]} max={f.max} soft={f.soft} multiline={f.multiline}
              onSave={v => onCommit({ ...options, copy: { ...options.copy, [f.key]: v } })} />
          ))}
          {edited && (
            <div><button type="button" style={plain} onClick={() => onCommit({ ...options, copy: e.copy })}>↺ Reset text to original</button></div>
          )}
        </div>
      )}
    </div>
  );
}

function Tile({ bg, title, hint, children }: { bg: string; title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label style={{ background: bg, border: "2px solid #000", borderRadius: 10, padding: 12, boxShadow: shadow(3), display: "block" }}>
      <span style={fieldLabel}>{title}</span>
      {children}
      {hint && <span style={{ display: "block", fontSize: 11, fontWeight: 700, marginTop: 6 }}>{hint}</span>}
    </label>
  );
}

export default function MetaEventCard({
  e, options, selected, live, oldTest, publishing, message,
  onOptions, onCommit, onSelect, onPublish, onLive, onTestGone,
}: {
  e: PlannedEvent;
  options: EventOptions;
  selected: boolean;
  live: LiveRecord | null;
  oldTest: TestRecord | null;
  publishing: boolean;
  message: { kind: "ok" | "error" | "warn"; text: string }[];
  onOptions: (o: EventOptions) => void;
  onCommit: (o: EventOptions) => void;
  onSelect: (v: boolean) => void;
  onPublish: () => void;
  onLive: (r: LiveRecord | null) => void;
  onTestGone: () => void;
}) {
  const [busy, setBusy] = useState("");
  const [localMsg, setLocalMsg] = useState("");
  const ready = e.status === "ready";
  const { start, end } = adWindow(e.date, options);
  const weekend = windowHasWeekend(start, end);
  const problems = ready && !live ? optionProblems(options, e.date) : [];
  const setNum = (k: "postBudget" | "reelBudget" | "startDaysBefore") => (ev: React.ChangeEvent<HTMLInputElement>) =>
    onOptions({ ...options, [k]: ev.target.value === "" ? 0 : Math.trunc(Number(ev.target.value)) });

  async function changeStatus(status: "ACTIVE" | "PAUSED") {
    if (!live) return;
    if (status === "PAUSED" && !window.confirm(`Pause the ads for “${e.title}”? They stop spending until you resume.`)) return;
    setBusy(status); setLocalMsg("");
    try {
      const r = await setLiveStatus(live.eventId, live.date, status);
      if (r.changed) onLive({ ...live, status }); else setLocalMsg(r.error || "Meta refused the change.");
    } catch (err: any) { setLocalMsg(err.message); } finally { setBusy(""); }
  }
  async function remove() {
    if (!live || !window.confirm(`Delete the campaign for “${e.title}” from Meta? This cannot be undone.`)) return;
    setBusy("delete"); setLocalMsg("");
    try {
      const r = await deleteLive(live.eventId, live.date);
      if (r.deleted) onLive(null); else setLocalMsg(r.error || "Meta refused the delete.");
    } catch (err: any) { setLocalMsg(err.message); } finally { setBusy(""); }
  }
  async function removeTest() {
    if (!oldTest || !window.confirm("Delete the old paused test campaign for this event from Meta?")) return;
    setBusy("test");
    try {
      const r = await deleteMetaTest(oldTest.eventId, oldTest.date);
      if (r.deleted) onTestGone(); else setLocalMsg(r.error || "Meta refused the delete.");
    } catch (err: any) { setLocalMsg(err.message); } finally { setBusy(""); }
  }

  const tone = live ? (live.status === "PAUSED" ? C.cream : C.mint) : ready ? "#fff" : "#E8E8E4";
  const dim = ready && !live && !selected;
  const fileChip = (ok: boolean, text: string) => (
    <span style={{ ...chip(ok ? "#fff" : "#EDEDED"), fontSize: 11, color: ok ? "#000" : "#777" }}>{ok ? "✓" : "✗"} {text}</span>
  );

  return (
    <div style={{ ...box(tone, selected || live ? 5 : 3), opacity: ready || live ? (dim ? 0.7 : 1) : 0.75, transition: "opacity .15s" }}>
      <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
        {ready && !live && (
          <input type="checkbox" aria-label={`Include ${e.title}`} checked={selected} onChange={ev => onSelect(ev.target.checked)}
            style={{ width: 26, height: 26, marginTop: 6, accentColor: "#000", cursor: "pointer", flexShrink: 0 }} />
        )}
        {/* Drive files are private, so the website poster is the on-screen preview;
            the ad itself uses the Drive 1:1 / story / reel files. */}
        {e.poster
          ? <img src={e.poster} alt="" width={104} height={104} style={{ border: "2px solid #000", borderRadius: 8, objectFit: "cover", boxShadow: shadow(3), flexShrink: 0 }} />
          : <div style={{ width: 104, height: 104, border: "2px dashed #000", borderRadius: 8, display: "grid", placeItems: "center", fontSize: 12, fontWeight: 800, textAlign: "center", flexShrink: 0 }}>{e.post ? "Drive 1:1" : "No poster"}</div>}
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={chip(C.yellow)}>{e.day.toUpperCase()} · {fmtDate(e.date)}</span>
            {live && <span style={chip(live.status === "PAUSED" ? C.yellow : C.green)}>{live.status === "PAUSED" ? "⏸ Paused in Meta" : "● Live in Meta"}</span>}
            {!ready && !live && <span style={chip(e.status === "finished" ? "#ddd" : "#FFB3B3")}>{e.status === "finished" ? "Finished" : "No poster"}</span>}
          </div>
          <div style={{ fontWeight: 900, fontSize: 19, margin: "8px 0", lineHeight: 1.2 }}>{e.title}</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {fileChip(!!(e.post || e.poster), e.post ? "1:1 post" : "1:1 (website)")}
            {fileChip(!!e.story, "Story")}
            {fileChip(!!e.reel, "Reel")}
          </div>
          {e.warnings.map((w, i) => <div key={i} style={{ fontSize: 13, fontWeight: 700, color: C.amber, marginTop: 6 }}>⚠ {w}</div>)}
        </div>
        {ready && !live && (
          <div style={{ background: C.pink, border: "2px solid #000", borderRadius: 10, padding: "10px 14px", boxShadow: shadow(3), textAlign: "right" }}>
            <div style={{ fontSize: 11, fontWeight: 900 }}>SPENDS UP TO</div>
            <div style={{ fontSize: 24, fontWeight: 900 }}>{rupees(cardTotal(e, options))}</div>
          </div>
        )}
      </div>

      {live ? (
        <div style={{ marginTop: 16, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <span style={chip(C.pink)}>Post {rupees(live.budget)}</span>
            {live.reelAdsetId
              ? <span style={chip(C.blue)}>Reel {rupees(live.reelBudget)} · {live.reelDays.length === 7 ? "every day" : live.reelDays.map(d => d.toUpperCase()).join("/")}</span>
              : <span style={chip("#fff")}>No reel ad</span>}
            <span style={chip("#fff")}>{fmt(Date.parse(live.start))} → {fmt(Date.parse(live.end))}</span>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <a href={adsManagerLink(live.campaignId)} target="_blank" rel="noreferrer" style={button(C.blue)}>Open in Ads Manager ↗</a>
            {live.status === "PAUSED"
              ? <button type="button" style={button(C.green)} disabled={!!busy} onClick={() => changeStatus("ACTIVE")}>{busy === "ACTIVE" ? "Resuming…" : "▶ Resume"}</button>
              : <button type="button" style={button(C.yellow)} disabled={!!busy} onClick={() => changeStatus("PAUSED")}>{busy === "PAUSED" ? "Pausing…" : "⏸ Pause"}</button>}
            <button type="button" style={button("#fff")} disabled={!!busy} onClick={remove}>{busy === "delete" ? "Deleting…" : "🗑 Delete"}</button>
          </div>
          {live.warnings.map((w, i) => <div key={i} style={{ color: C.amber, fontWeight: 700, fontSize: 13 }}>⚠ {w}</div>)}
        </div>
      ) : ready && (
        <div style={{ marginTop: 16, display: "grid", gap: 14 }}>
          <AdText e={e} options={options} onCommit={onCommit} />

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            <Tile bg={C.pink} title="Post budget ₹">
              <input type="number" min={100} step={100} style={{ ...input, width: "100%" }} value={options.postBudget}
                onChange={setNum("postBudget")} onBlur={() => onCommit(options)} />
            </Tile>
            <Tile bg={C.blue} title="Reel budget ₹"
              hint={e.reel ? (options.reelAllDays ? "Runs every day" : "Runs Fri/Sat/Sun only") : "No reel video in this day's Drive folder"}>
              <input type="number" min={0} step={100} style={{ ...input, width: "100%", opacity: e.reel ? 1 : 0.5 }} value={e.reel ? options.reelBudget : 0}
                disabled={!e.reel} onChange={setNum("reelBudget")} onBlur={() => onCommit(options)} />
            </Tile>
            <Tile bg={C.yellow} title="Start ads (days before)">
              <input type="number" min={0} max={21} style={{ ...input, width: "100%" }} value={options.startDaysBefore}
                onChange={setNum("startDaysBefore")} onBlur={() => onCommit(options)} />
            </Tile>
            <Tile bg="#fff" title="Stop ads at (event night)">
              <input type="time" style={{ ...input, width: "100%" }} value={options.endTime}
                onChange={ev => onOptions({ ...options, endTime: ev.target.value })} onBlur={() => onCommit(options)} />
            </Tile>
          </div>

          {e.reel && (
            <label style={{ display: "flex", gap: 10, alignItems: "center", cursor: "pointer", background: options.reelAllDays ? C.blue : "#fff", border: "2px solid #000", borderRadius: 10, padding: "10px 12px", boxShadow: shadow(2) }}>
              <input type="checkbox" checked={options.reelAllDays} style={{ width: 20, height: 20, accentColor: "#000" }}
                onChange={ev => onCommit({ ...options, reelAllDays: ev.target.checked })} />
              <span style={{ fontSize: 14 }}><b>🔥 Reel every day</b> — for big-artist nights. Otherwise the reel runs Fri/Sat/Sun only.</span>
            </label>
          )}

          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
            <div style={{ fontSize: 14, fontWeight: 700 }}>
              🗓 {fmt(start)} → {fmt(end)}
              {e.reel && options.reelBudget > 0 && !options.reelAllDays && !weekend && (
                <div style={{ color: C.amber }}>⚠ No Fri/Sat/Sun in this window — the reel will be skipped unless you tick “Reel every day”.</div>
              )}
              {problems.map((p, i) => <div key={i} style={{ color: C.red }}>{p}</div>)}
            </div>
            <button type="button" style={button(C.green, "lg")} disabled={publishing || problems.length > 0} onClick={onPublish}>
              {publishing ? "Publishing… (up to 3 min)" : "🚀 Publish this event"}
            </button>
          </div>
        </div>
      )}
      {oldTest && (
        <div style={{ marginTop: 12, fontSize: 13, fontWeight: 700, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          Old paused test campaign from earlier still exists
          <button type="button" style={plain} disabled={!!busy} onClick={removeTest}>{busy === "test" ? "Deleting…" : "Delete test"}</button>
        </div>
      )}
      {message.map((m, i) => (
        <div key={i} role={m.kind === "error" ? "alert" : undefined}
          style={{ marginTop: 10, fontWeight: 800, padding: "8px 12px", border: "2px solid #000", borderRadius: 8,
            background: m.kind === "error" ? "#FFD6DC" : m.kind === "warn" ? C.cream : C.mint }}>
          {m.kind === "warn" ? "⚠ " : m.kind === "ok" ? "✅ " : "❌ "}{m.text}
        </div>
      ))}
      {localMsg && <div role="alert" style={{ marginTop: 10, color: C.red, fontWeight: 800 }}>{localMsg}</div>}
    </div>
  );
}
