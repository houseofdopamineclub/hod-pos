import { useRef, useState } from "react";
import {
  adsManagerLink, deleteLive, deleteMetaTest, setLiveStatus, liveTotalOf,
  type EventOptions, type LiveRecord, type PlannedEvent, type TestRecord,
} from "@/lib/meta-ads";
import { CarouselCards, ReelUploads } from "./MetaCreatives";
import MetaPostUpload from "./MetaPostUpload";
import {
  BUDGET_KEY, SET_LABEL, activeSets, adWindow, canPublish, cardTotal, optionProblems, reelCount, rupees, switchMode, syncLegacy,
  type SetKey,
} from "./meta-options";
export { adWindow, cardTotal, defaultOptions, optionProblems, rupees, canPublish, summaryLines } from "./meta-options";

// One event on the Meta review list: tick to include, fix the ad text with the
// pencil, adjust the post and reel budgets and the ad window, then publish.
// Once published the card shows the live campaign with Pause/Resume/Delete,
// which only ever touch the campaign this tool recorded for this event.

import { C, box, button, chip, fieldLabel, input, shadow } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";

export const cardStyle = box();
const btn = button(C.pink, "sm");
const plain = button("#fff", "sm");

const fmtDate = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });
};

const fmt = (ms: number) =>
  new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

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
    <div style={{ background: bg, border: "2px solid #000", borderRadius: 10, padding: 12, boxShadow: shadow(3) }}>
      <label style={{ display: "block" }}>
        <span style={fieldLabel}>{title}</span>
        {children}
      </label>
      {hint && <div style={{ fontSize: 11, fontWeight: 700, marginTop: 6 }}>{hint}</div>}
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
  // 🆕 2026-12-09 (owner) — every event is a SHORT card by default; the ▼
  // dropdown opens ad text / where people go / creatives / budget. Settings
  // live in the parent's options, so closing a card never loses them.
  const [expanded, setExpanded] = useState(false);
  const [localMsg, setLocalMsg] = useState("");
  const ready = canPublish(e, options);
  const editable = e.status !== "finished";
  const { start, end } = adWindow(e.date, options);
  const sets = activeSets(e, options);
  const hasReel = reelCount(e, options) > 0;
  const problems = editable && !live ? optionProblems(e, options) : [];
  const setNum = (k: "postBudget" | "reelBudget" | "carouselBudget" | "campaignBudget" | "startDaysBefore") => (ev: React.ChangeEvent<HTMLInputElement>) =>
    onOptions({ ...options, [k]: ev.target.value === "" ? 0 : Math.trunc(Number(ev.target.value)) });

  async function changeStatus(status: "ACTIVE" | "PAUSED") {
    if (!live) return;
    if (status === "PAUSED" && !(await metaConfirm({
      tone: "neutral",
      title: `Pause the ads for “${e.title}”?`,
      lines: ["They stop spending until you press Resume."],
      okLabel: "⏸️ Pause ads",
    }))) return;
    setBusy(status); setLocalMsg("");
    try {
      const r = await setLiveStatus(live.eventId, live.date, status);
      if (r.changed) onLive({ ...live, status }); else setLocalMsg(r.error || "Meta refused the change.");
    } catch (err: any) { setLocalMsg(err.message); } finally { setBusy(""); }
  }
  async function remove() {
    if (!live || !(await metaConfirm({
      tone: "danger",
      title: `Delete the campaign for “${e.title}”?`,
      lines: ["It is removed from Meta and the ads stop.", "This cannot be undone."],
      okLabel: "🗑️ Delete campaign",
    }))) return;
    setBusy("delete"); setLocalMsg("");
    try {
      const r = await deleteLive(live.eventId, live.date);
      if (r.deleted) {
        onLive(null);
        await metaConfirm({ title: "Campaign deleted", lines: [`“${e.title}” was removed from Meta.`],
          okLabel: "Done", hideCancel: true, tone: "neutral" });
      } else setLocalMsg(r.error || "Meta refused the delete.");
    } catch (err: any) { setLocalMsg(err.message); } finally { setBusy(""); }
  }
  async function removeTest() {
    if (!oldTest || !(await metaConfirm({
      tone: "danger",
      title: "Delete the old paused test campaign?",
      lines: ["Only the paused test campaign for this event is removed from Meta."],
      okLabel: "🗑️ Delete test",
    }))) return;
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
        {editable && !live && (
          <input type="checkbox" disabled={!ready} aria-label={`Include ${e.title}`} checked={selected} onChange={ev => onSelect(ev.target.checked)}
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
            {fileChip(hasReel, `Reels ${reelCount(e, options)}`)}
            {fileChip(options.carouselCards.length >= 2, `Carousel ${options.carouselCards.length}`)}
          </div>
          {e.warnings.map((w, i) => <div key={i} style={{ fontSize: 13, fontWeight: 700, color: C.amber, marginTop: 6 }}>⚠ {w}</div>)}
        </div>
        {editable && !live && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-end" }}>
            <div style={{ background: C.pink, border: "2px solid #000", borderRadius: 10, padding: "10px 14px", boxShadow: shadow(3), textAlign: "right" }}>
              <div style={{ fontSize: 11, fontWeight: 900 }}>SPENDS UP TO</div>
              <div style={{ fontSize: 24, fontWeight: 900 }}>{rupees(cardTotal(e, options))}</div>
            </div>
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(x => !x)} data-testid="button-toggle-event-card"
              style={{ ...button(expanded ? C.yellow : "#fff", "sm"), boxShadow: shadow(2) }}>
              {expanded ? "Close ▲" : "Ad text, creatives, budget ▼"}
            </button>
          </div>
        )}
      </div>
      {editable && !live && !expanded && problems.length > 0 && (
        <div style={{ marginTop: 8, fontSize: 12, fontWeight: 800, color: C.red }}>
          NEEDS SETUP: {problems[0]}{problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}
        </div>
      )}

      {live ? (
        <div style={{ marginTop: 16, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {live.budgetMode === "campaign"
              ? <span style={chip(C.pink)}>Campaign budget {rupees(liveTotalOf(live))}</span>
              : <span style={chip(C.pink)}>Base allowance {rupees(live.budget)}</span>}
            {live.destination && <span style={chip("#fff")}>{live.destination === "website" ? "Website visits" : "WhatsApp + Instagram"}</span>}
            {live.carouselAdsetId && <span style={chip(C.yellow)}>Carousel{live.budgetMode === "adset" && live.carouselBudget ? ` ${rupees(live.carouselBudget)}` : ""}</span>}
            {live.reelAdsetId
              ? <span style={chip(C.blue)}>Reel allowance {rupees(live.reelBudget)} · {live.reelDays.length === 7 ? "every day" : live.reelDays.map(d => d.toUpperCase()).join("/")}</span>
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
      ) : editable && expanded && (
        <div style={{ marginTop: 16, display: "grid", gap: 14 }}>
          <AdText e={e} options={options} onCommit={onCommit} />

          <Section title="Where people go">
            <Segmented value={options.destination} onChange={v => onCommit({ ...options, destination: v })} items={[
              ["messaging", "WhatsApp + Instagram", "Chats with HOD"],
              ["website", "Website", "Sales · Purchase conversions"],
            ]} testId="destination" />
            {options.destination === "website" && (
              <div style={{ marginTop: 8 }}>
                <input style={{ ...input, width: "100%" }} value={options.websiteUrl} placeholder="https://hodclub.in/..."
                  onChange={ev => onOptions({ ...options, websiteUrl: ev.target.value })} onBlur={() => onCommit(options)} data-testid="input-website-url" />
                <div style={{ fontSize: 11, fontWeight: 700, marginTop: 4 }}>Optimises for landing page views, not bookings. Must be an https://hodclub.in link.</div>
              </div>
            )}
          </Section>

          <Section title="Creatives">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
              <CreativeBox on={options.enablePost} label="1:1 post + story" onToggle={v => onCommit({ ...options, enablePost: v })}
                disabled={!(options.postUpload || e.post || e.poster)} testId="post">
                <div style={{ fontSize: 12, fontWeight: 700 }}>{options.postUpload ? "Uses your uploaded post." : e.post || e.poster ? "Uses the Drive / website poster." : "Upload a post below."}</div>
                <MetaPostUpload options={options} onCommit={onCommit} />
              </CreativeBox>
              <CreativeBox on={options.enableReels} label="Reels" onToggle={v => onCommit({ ...options, enableReels: v })} testId="reels">
                {e.reel && (
                  <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, fontWeight: 700, marginBottom: 6, cursor: "pointer" }}>
                    <input type="checkbox" checked={options.useDriveReel} style={{ width: 18, height: 18, accentColor: "#000" }}
                      onChange={ev => onCommit({ ...options, useDriveReel: ev.target.checked })} data-testid="toggle-drive-reel" />
                    Drive reel: {e.reel.name}
                  </label>
                )}
                <ReelUploads options={options} driveSelected={!!e.reel && options.useDriveReel} onCommit={o => onCommit(syncLegacy(o))} />
              </CreativeBox>
              <CreativeBox on={options.enableCarousel} label="Carousel" onToggle={v => onCommit({ ...options, enableCarousel: v })} testId="carousel">
                <CarouselCards options={options} onCommit={onCommit} />
              </CreativeBox>
            </div>
          </Section>

          <Section title="Budget">
            <Segmented value={options.budgetMode} onChange={v => onCommit(switchMode(e, options, v))} items={[
              ["campaign", "Campaign budget", "One total, Meta splits it"],
              ["adset", "Ad set budgets", "Fixed amount per creative"],
            ]} testId="budget-mode" />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginTop: 10 }}>
              {options.budgetMode === "campaign" ? (
                <Tile bg={C.pink} title="Total campaign budget ₹" hint={sets.length ? `Shared by ${sets.map(k => SET_LABEL[k]).join(", ")}` : "No creative on"}>
                  <input type="number" min={100} step={100} style={{ ...input, width: "100%" }} value={options.campaignBudget}
                    onChange={setNum("campaignBudget")} onBlur={() => onCommit(options)} data-testid="input-campaign-budget" />
                </Tile>
              ) : sets.length === 0 ? (
                <div style={{ fontSize: 13, fontWeight: 700 }}>Turn on a creative to set its budget.</div>
              ) : sets.map((k: SetKey) => (
                <Tile key={k} bg={k === "reels" ? C.blue : k === "carousel" ? C.yellow : C.pink} title={`${SET_LABEL[k]} budget ₹`}>
                  <input type="number" min={100} step={100} style={{ ...input, width: "100%" }} value={options[BUDGET_KEY[k]]}
                    onChange={setNum(BUDGET_KEY[k])} onBlur={() => onCommit(options)} data-testid={`input-budget-${k}`} />
                </Tile>
              ))}
            </div>
          </Section>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            <Tile bg={C.yellow} title="Start ads (days before)">
              <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                {(["days", "now"] as const).map(mode => <button key={mode} type="button"
                  style={button((options.startMode || "days") === mode ? C.pink : "#fff", "sm")}
                  aria-pressed={(options.startMode || "days") === mode}
                  onClick={() => onCommit({ ...options, startMode: mode })}>
                  {mode === "now" ? "Schedule now" : "Days before"}
                </button>)}
              </div>
              {options.startMode === "now" ? <div style={{ fontSize: 12 }}>Start after you publish and Meta approves. Stop time stays unchanged.</div> :
              <input type="number" min={0} max={21} style={{ ...input, width: "100%" }} value={options.startDaysBefore}
                onChange={setNum("startDaysBefore")} onBlur={() => onCommit(options)} />}
            </Tile>
            <Tile bg="#fff" title="Stop ads at (event night)">
              <input type="time" style={{ ...input, width: "100%" }} value={options.endTime}
                onChange={ev => onOptions({ ...options, endTime: ev.target.value })} onBlur={() => onCommit(options)} />
            </Tile>
          </div>

          {sets.includes("reels") && <div>Selected reels run throughout this event’s ad schedule. No weekday restrictions.</div>}

          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
            <div style={{ fontSize: 14, fontWeight: 700 }}>
              {fmt(start)} → {fmt(end)}
              {problems.map((p, i) => <div key={i} style={{ color: C.red }}>{p}</div>)}
            </div>
            <button type="button" style={{ ...button(C.green, "lg"), flex: "1 1 220px", justifyContent: "center", maxWidth: 360 }} disabled={publishing || problems.length > 0 || !ready} onClick={onPublish} data-testid="button-publish-event">
              {publishing ? "Publishing… (up to 3 min)" : "Publish this event"}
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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ border: "2px solid #000", borderRadius: 10, padding: 12, background: C.cream }}>
      <div style={{ ...fieldLabel, marginBottom: 8 }}>{title}</div>
      {children}
    </div>
  );
}

function Segmented<T extends string>({ value, items, onChange, testId }: {
  value: T; items: [T, string, string][]; onChange: (v: T) => void; testId: string;
}) {
  return (
    <div role="radiogroup" style={{ display: "grid", gridTemplateColumns: `repeat(${items.length}, 1fr)`, gap: 8 }}>
      {items.map(([v, label, sub]) => {
        const on = v === value;
        return (
          <button key={v} type="button" role="radio" aria-checked={on} onClick={() => onChange(v)} data-testid={`option-${testId}-${v}`}
            style={{ ...button(on ? C.green : "#fff", "sm"), flexDirection: "column", alignItems: "flex-start", textAlign: "left", boxShadow: on ? shadow(3) : "none" }}>
            <span style={{ fontWeight: 900 }}>{label}</span>
            <span style={{ fontSize: 11, fontWeight: 600 }}>{sub}</span>
          </button>
        );
      })}
    </div>
  );
}

function CreativeBox({ on, label, disabled, onToggle, testId, children }: {
  on: boolean; label: string; disabled?: boolean; onToggle: (v: boolean) => void; testId: string; children: React.ReactNode;
}) {
  return (
    <div style={{ border: "2px solid #000", borderRadius: 10, padding: 10, background: on && !disabled ? "#fff" : "#EDEDE8", boxShadow: on ? shadow(2) : "none" }}>
      <label style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 900, fontSize: 14, cursor: disabled ? "not-allowed" : "pointer", marginBottom: 8 }}>
        <input type="checkbox" checked={on && !disabled} disabled={disabled} onChange={ev => onToggle(ev.target.checked)}
          style={{ width: 20, height: 20, accentColor: "#000" }} data-testid={`toggle-creative-${testId}`} />
        {label}
        <span style={{ ...chip(on && !disabled ? C.green : "#fff"), fontSize: 10, padding: "0 6px", marginLeft: "auto" }}>{on && !disabled ? "ON" : "OFF"}</span>
      </label>
      <div style={{ opacity: on ? 1 : 0.6 }}>{children}</div>
    </div>
  );
}
