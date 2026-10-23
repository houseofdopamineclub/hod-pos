import { useState } from "react";
import {
  adsManagerLink, deleteLive, deleteMetaTest, setLiveStatus,
  type EventOptions, type LiveRecord, type PlannedEvent, type TestRecord,
} from "@/lib/meta-ads";

// One event on the Meta review list: tick to include, fix the ad text with the
// pencil, adjust the post and reel budgets and the ad window, then publish.
// Once published the card shows the live campaign with Pause/Resume/Delete,
// which only ever touch the campaign this tool recorded for this event.

const INK = "#000";
const PINK = "#FF90E8";
export const cardStyle: React.CSSProperties = { background: "#fff", border: "2px solid #000", borderRadius: 8, padding: 16, marginBottom: 14 };
const input: React.CSSProperties = { border: "2px solid #000", borderRadius: 6, padding: "6px 8px", fontSize: 14, background: "#fff", color: INK };
const btn: React.CSSProperties = { background: PINK, border: "2px solid #000", borderRadius: 8, padding: "6px 12px", fontWeight: 900, fontSize: 12, cursor: "pointer", color: INK, boxShadow: "2px 2px 0 #000" };
const plain: React.CSSProperties = { ...btn, background: "#fff" };
const label: React.CSSProperties = { fontSize: 11, fontWeight: 800, color: "#555", letterSpacing: 0.3 };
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
  { key: "headline", title: "HEADLINE", max: 255, soft: 40 },
  { key: "primaryText", title: "PRIMARY TEXT", max: 2200, multiline: true },
  { key: "description", title: "DESCRIPTION", max: 255, soft: 30 },
];

function CopyField({ title, value, max, soft, multiline, onSave }: {
  title: string; value: string; max: number; soft?: number; multiline?: boolean; onSave: (v: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={label}>{title}</span>
        {!editing && (
          <button type="button" aria-label={`Edit ${title.toLowerCase()}`} title="Edit"
            onClick={() => { setText(value); setEditing(true); }}
            style={{ border: "1.5px solid #000", borderRadius: 4, background: "#fff", cursor: "pointer", padding: "0 6px", fontSize: 13 }}>✏️</button>
        )}
      </div>
      {editing ? (
        <div>
          <textarea value={text} maxLength={max} rows={multiline ? 12 : 2} onChange={ev => setText(ev.target.value)}
            style={{ ...input, width: "100%", boxSizing: "border-box", fontFamily: "inherit", marginTop: 4 }} />
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
            <button type="button" style={btn} onClick={() => { onSave(text); setEditing(false); }}>Save</button>
            <button type="button" style={plain} onClick={() => setEditing(false)}>Cancel</button>
            <span style={{ fontSize: 12, color: soft && text.length > soft ? "#8A5A00" : "#555" }}>
              {text.length}/{max}{soft && text.length > soft ? ` · over ${soft} may get cut off on phones` : ""}
            </span>
          </div>
        </div>
      ) : (
        <div style={{ whiteSpace: multiline ? "pre-wrap" : "normal", marginTop: 2 }}>{value || <i style={{ color: "#888" }}>(empty)</i>}</div>
      )}
    </div>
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

  const tone = live ? (live.status === "PAUSED" ? "#FFF6C7" : "#E4FBEA") : ready ? (selected ? "#fff" : "#F4F4F0") : "#EDEDED";
  return (
    <div style={{ ...cardStyle, background: tone, opacity: ready || live ? 1 : 0.75 }}>
      <div style={{ display: "flex", gap: 14, alignItems: "flex-start", flexWrap: "wrap" }}>
        {ready && !live && (
          <input type="checkbox" aria-label={`Include ${e.title}`} checked={selected} onChange={ev => onSelect(ev.target.checked)}
            style={{ width: 22, height: 22, marginTop: 4, accentColor: "#000", cursor: "pointer" }} />
        )}
        {/* Drive files are private, so the website poster is the on-screen preview;
            the ad itself uses the Drive 1:1 / story / reel files listed below. */}
        {e.poster
          ? <img src={e.poster} alt="" width={120} height={120} style={{ border: "2px solid #000", borderRadius: 6, objectFit: "cover" }} />
          : <div style={{ width: 120, height: 120, border: "2px dashed #000", borderRadius: 6, display: "grid", placeItems: "center", fontSize: 12, textAlign: "center" }}>{e.post ? "Drive 1:1" : "No poster"}</div>}
        <div style={{ flex: 1, minWidth: 260 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <b style={{ fontSize: 16 }}>{e.date} · {e.day.toUpperCase()}</b>
            {live && <span style={{ background: live.status === "PAUSED" ? "#FFE08A" : "#B8F5C8", border: "1.5px solid #000", borderRadius: 4, padding: "1px 8px", fontSize: 12, fontWeight: 800 }}>{live.status === "PAUSED" ? "Paused in Meta" : "Live in Meta"}</span>}
            {!ready && !live && <span style={{ background: e.status === "finished" ? "#E5E5E5" : "#FFB3B3", border: "1.5px solid #000", borderRadius: 4, padding: "1px 8px", fontSize: 12, fontWeight: 800 }}>{e.status === "finished" ? "Finished" : "No poster"}</span>}
          </div>
          <div style={{ fontWeight: 700, margin: "2px 0 6px" }}>{e.title}</div>
          <div style={{ fontSize: 12, color: "#333", lineHeight: 1.5 }}>
            {e.post ? `1:1 “${e.post.name}”` : e.poster ? "1:1 from website poster" : ""}
            {e.story ? ` · story “${e.story.name}”` : ""}
            {e.reel ? ` · reel “${e.reel.name}”` : " · no reel in Drive"}
          </div>
          {e.warnings.map((w, i) => <div key={i} style={{ fontSize: 13, color: "#8A5A00", marginTop: 2 }}>⚠ {w}</div>)}
        </div>
      </div>

      {live ? (
        <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px dashed #000", fontSize: 13 }}>
          <div style={{ lineHeight: 1.6 }}>
            <b>Post ad set {rupees(live.budget)}</b>
            {live.reelAdsetId ? <> · <b>Reel ad set {rupees(live.reelBudget)}</b> ({live.reelDays.length === 7 ? "every day" : live.reelDays.map(d => d.toUpperCase()).join("/") + " only"})</> : " · no reel ad"}
            <div>{fmt(Date.parse(live.start))} → {fmt(Date.parse(live.end))}</div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
            <a href={adsManagerLink(live.campaignId)} target="_blank" rel="noreferrer" style={{ ...plain, textDecoration: "none" }}>Open in Ads Manager ↗</a>
            {live.status === "PAUSED"
              ? <button type="button" style={btn} disabled={!!busy} onClick={() => changeStatus("ACTIVE")}>{busy === "ACTIVE" ? "Resuming…" : "Resume"}</button>
              : <button type="button" style={plain} disabled={!!busy} onClick={() => changeStatus("PAUSED")}>{busy === "PAUSED" ? "Pausing…" : "Pause"}</button>}
            <button type="button" style={plain} disabled={!!busy} onClick={remove}>{busy === "delete" ? "Deleting…" : "Delete"}</button>
          </div>
          {live.warnings.map((w, i) => <div key={i} style={{ color: "#8A5A00", marginTop: 4 }}>⚠ {w}</div>)}
        </div>
      ) : ready && (
        <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px dashed #000", fontSize: 13 }}>
          <div style={{ background: "#F4F4F0", border: "1.5px solid #000", borderRadius: 6, padding: 10 }}>
            {COPY_FIELDS.map(f => (
              <CopyField key={f.key + e.eventId} title={f.title} value={options.copy[f.key]} max={f.max} soft={f.soft} multiline={f.multiline}
                onSave={v => onCommit({ ...options, copy: { ...options.copy, [f.key]: v } })} />
            ))}
            {JSON.stringify(options.copy) !== JSON.stringify(e.copy) ? (
              <button type="button" style={{ ...plain, fontSize: 11, padding: "3px 8px" }} onClick={() => onCommit({ ...options, copy: e.copy })}>Reset text to original</button>
            ) : null}
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "end", marginTop: 12 }}>
            <label>Post budget (lifetime) ₹<br />
              <input type="number" min={100} step={100} style={{ ...input, width: 110 }} value={options.postBudget}
                onChange={setNum("postBudget")} onBlur={() => onCommit(options)} /></label>
            {e.reel && (
              <label>Reel budget (lifetime) ₹<br />
                <input type="number" min={0} step={100} style={{ ...input, width: 110 }} value={options.reelBudget}
                  onChange={setNum("reelBudget")} onBlur={() => onCommit(options)} /></label>
            )}
            <label>Start ads (days before event)<br />
              <input type="number" min={0} max={21} style={{ ...input, width: 80 }} value={options.startDaysBefore}
                onChange={setNum("startDaysBefore")} onBlur={() => onCommit(options)} /></label>
            <label>Stop ads at (event night)<br />
              <input type="time" style={input} value={options.endTime}
                onChange={ev => onOptions({ ...options, endTime: ev.target.value })} onBlur={() => onCommit(options)} /></label>
          </div>
          {e.reel && (
            <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, cursor: "pointer" }}>
              <input type="checkbox" checked={options.reelAllDays} style={{ width: 18, height: 18, accentColor: "#000" }}
                onChange={ev => onCommit({ ...options, reelAllDays: ev.target.checked })} />
              <span><b>Reel every day</b> (big artist) — otherwise the reel runs Fri/Sat/Sun only</span>
            </label>
          )}
          <div style={{ marginTop: 8, lineHeight: 1.6 }}>
            Runs {fmt(start)} → {fmt(end)}
            {e.reel && options.reelBudget > 0 && !options.reelAllDays && !weekend && (
              <div style={{ color: "#8A5A00" }}>⚠ No Fri/Sat/Sun in this window — the reel will be skipped unless you tick “Reel every day”.</div>
            )}
            <div>This event spends up to <b>{rupees(cardTotal(e, options))}</b>.</div>
          </div>
          {problems.map((p, i) => <div key={i} style={{ color: "#B00020", fontWeight: 700 }}>{p}</div>)}
          <div style={{ marginTop: 10 }}>
            <button type="button" style={btn} disabled={publishing || problems.length > 0} onClick={onPublish}>
              {publishing ? "Publishing… (up to 3 min with a reel)" : "Publish this event"}
            </button>
          </div>
        </div>
      )}
      {oldTest && (
        <div style={{ marginTop: 8, fontSize: 12 }}>
          Old paused test campaign from earlier still exists ·{" "}
          <button type="button" style={{ ...plain, fontSize: 11, padding: "2px 8px" }} disabled={!!busy} onClick={removeTest}>{busy === "test" ? "Deleting…" : "Delete test"}</button>
        </div>
      )}
      {message.map((m, i) => (
        <div key={i} role={m.kind === "error" ? "alert" : undefined}
          style={{ marginTop: 6, fontWeight: 700, color: m.kind === "error" ? "#B00020" : m.kind === "warn" ? "#8A5A00" : "#0A7A2F" }}>
          {m.kind === "warn" ? "⚠ " : ""}{m.text}
        </div>
      ))}
      {localMsg && <div role="alert" style={{ marginTop: 6, color: "#B00020", fontWeight: 700 }}>{localMsg}</div>}
    </div>
  );
}
