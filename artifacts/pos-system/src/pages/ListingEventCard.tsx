import { useState } from "react";
import { ALL_PLATFORMS, isDone, type ListingEvent, type PlatformResult } from "@/lib/event-listing";
import { isLiveResult, fullyListedEvent, awaitingApprovalEvent, districtNeedsRetry, platformSkipped } from "@/lib/listing-status";
import { C, box, button, chip, fieldLabel, input, shadow } from "./meta-ui";

// One event on the Listings page, in the same Gumroad card layout as the Meta
// Ads tab: tick to include, poster, date chip, Drive files, a collapsed
// "LISTING TEXT" dropdown and the per-platform status.

export type ListingText = { title: string; description: string; dirty: boolean };
export type CardMessage = { kind: "ok" | "error" | "warn" | "info"; text: string };

const IMAGE_LABEL: Record<string, string> = {
  square: "1:1", highape: "HighApe", bmsH: "BMS H", bmsV: "BMS V", instaPost: "Insta post", instaStory: "Story",
};
const STATE: Record<string, { label: string; tone: "live" | "wait" | "bad" | "plain" }> = {
  live: { label: "Live", tone: "live" },
  listed: { label: "Submitted", tone: "wait" },
  review: { label: "BMS review", tone: "wait" },
  existing: { label: "Already there", tone: "plain" },
  failed: { label: "Failed", tone: "bad" },
  ended: { label: "Ended", tone: "plain" },
  needs_otp: { label: "Needs OTP", tone: "bad" },
  needs_attention: { label: "Needs attention", tone: "bad" },
  rejected: { label: "Changes requested", tone: "bad" },
  awaiting_venue_approval: { label: "Awaiting venue approval", tone: "wait" },
  draft: { label: "Draft only - not submitted", tone: "bad" },
  ready: { label: "Draft only - not submitted", tone: "bad" },
  queued: { label: "Queued", tone: "wait" },
  error: { label: "Failed", tone: "bad" },
  unknown: { label: "Outcome unconfirmed", tone: "bad" },
};
const ERROR_STATES = ["failed", "needs_otp", "needs_attention", "rejected"];
const TONE_COLOR = { live: "#1F7A3A", wait: "#8A6A10", bad: C.red, plain: "#444" };

const fmtDate = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).toUpperCase();
};

export const isLive = isLiveResult;
export const fullyListed = fullyListedEvent;
export const awaitingApproval = awaitingApprovalEvent;

function Platform({ label, r, pick }: { label: string; r?: PlatformResult; pick?: { on: boolean; disabled: boolean; set: (v: boolean) => void } }) {
  const [open, setOpen] = useState(false);
  const live = isLive(r, label);
  const districtId = label === "District" ? (/\b([a-f0-9]{24})\b/i.exec(`${r?.note || ""} ${r?.url || ""}`)?.[1] || "") : "";
  const publisher = districtId && !/publish\.district\.in/.test(r?.url || "") ? `https://publish.district.in/manage/${districtId}` : "";
  const s = r ? { ...(STATE[r.state] || { label: r.state, tone: "plain" as const }) } : { label: "Not listed", tone: "plain" as const };
  if (r?.state === "review" && label !== "BookMyShow") s.label = "Under review";
  const showErr = !!r?.error && !live;
  const raw = String(r?.status || "").toLowerCase().replace(/[^a-z]/g, "");
  const approved = !live && ["approved","readytopublish","ready"].includes(raw) && label === "BookMyShow";
  if (approved) s.label = "Approved — not published";
  else if (!live && raw === "inactive" && label === "BookMyShow") s.label = "Not active — approval unconfirmed";
  return (
    <div data-testid={`status-platform-${label}`} style={{ borderTop: "1px solid #ddd", padding: "6px 0", minWidth: 0 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", minWidth: 0 }}>
        {pick
          ? <label style={{ fontWeight: 800, fontSize: 13, flex: "1 1 90px", minWidth: 0, display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
              <input type="checkbox" data-testid={`checkbox-event-platform-${label}`} checked={pick.on} disabled={pick.disabled}
                onChange={ev => pick.set(ev.target.checked)} style={{ width: 16, height: 16, accentColor: "#000" }} />{label}</label>
          : <span style={{ fontWeight: 800, fontSize: 13, flex: "1 1 90px", minWidth: 0 }}>{label}</span>}
        {live
          ? <span style={{ fontSize: 11, fontWeight: 900, color: TONE_COLOR.live, display: "inline-flex", alignItems: "center", gap: 4 }}>
              <span style={{ width: 7, height: 7, borderRadius: 9, background: TONE_COLOR.live }} />LIVE</span>
          : <span style={{ fontSize: 12, fontWeight: 700, color: TONE_COLOR[s.tone] }}>{s.label}</span>}
        {r?.url && <a href={r.url} target="_blank" rel="noreferrer" style={{ fontWeight: 700, fontSize: 12, color: "#000" }}>open</a>}
        {publisher && <a href={publisher} target="_blank" rel="noreferrer" data-testid="link-district-publisher" style={{ fontWeight: 700, fontSize: 12, color: "#000" }}>publisher</a>}
        {showErr && <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
          style={{ fontSize: 11, fontWeight: 700, background: "transparent", border: "1px solid #bbb", borderRadius: 6, padding: "1px 6px", cursor: "pointer" }}>
          {open ? "Hide" : "Details"}</button>}
      </div>
      {label === "HighApe" && live && r?.state !== "live" && <small>Counted LIVE on successful listing. HighApe status: {r?.status || "submitted"}; public approval not verified.</small>}
      {!live && r?.note && <div style={{ fontSize: 12, marginTop: 4 }}>{r.note}</div>}
      {live && !r?.url && <small>Live confirmed; public link not returned yet.</small>}
      {r?.checkedAt && <small style={{ display: "block", color: "#666" }}>Checked {new Date(r.checkedAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })} IST</small>}
      {showErr && open && <div style={{ fontSize: 11, color: C.red, fontWeight: 600, marginTop: 4, wordBreak: "break-word" }}>{r!.error}</div>}
    </div>
  );
}

/** Collapsed by default so 30 events stay short; the title peeks through. */
function TextDropdown({ text, busy, aiBusy, onChange, onSave, onAi }: {
  text: ListingText; busy: boolean; aiBusy: boolean;
  onChange: (p: Partial<ListingText>) => void; onSave: () => void; onAi: () => void;
}) {
  const [open, setOpen] = useState(false);
  const has = text.description.trim().length >= 40;
  return (
    <div style={{ border: "2px solid #000", borderRadius: 10, background: "#FAFAF7", overflow: "hidden" }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", background: "transparent", border: 0, cursor: "pointer", textAlign: "left", color: "#000" }}>
                <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontWeight: 900, fontSize: 13 }}>
            LISTING TEXT
            {!has && <span style={{ ...chip(C.yellow), fontSize: 10, padding: "0 6px", marginLeft: 6 }}>NOT WRITTEN</span>}
            {text.dirty && <span style={{ ...chip(C.yellow), fontSize: 10, padding: "0 6px", marginLeft: 6 }}>UNSAVED</span>}
          </span>
          <span style={{ display: "block", fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {text.title || "(no title yet — press Write with AI)"}
          </span>
        </span>
        <span style={{ ...button("#fff", "sm"), boxShadow: shadow(2) }}>{open ? "Hide ▲" : "Show & edit ▼"}</span>
      </button>
      {open && (
        <div style={{ display: "grid", gap: 10, padding: "0 14px 14px" }}>
          <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 8, padding: 12 }}>
            <span style={fieldLabel}>Listing title</span>
            <input value={text.title} maxLength={90} style={{ ...input, width: "100%" }} placeholder="Theme | Artist … at HOD CLUB"
              onChange={ev => onChange({ title: ev.target.value, dirty: true })} />
            <div style={{ fontSize: 11, fontWeight: 700, marginTop: 4, color: text.title.length > 50 ? C.amber : "#555" }}>
              {text.title.length}/90{text.title.length > 50 ? " · BookMyShow will use a shorter version (max 50)" : ""}
            </div>
          </div>
          <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 8, padding: 12 }}>
            <span style={fieldLabel}>Description (exactly what gets listed · **text** = bold)</span>
            <textarea value={text.description} rows={16} style={{ ...input, width: "100%", fontFamily: "inherit", fontWeight: 500, lineHeight: 1.45 }}
              onChange={ev => onChange({ description: ev.target.value, dirty: true })} />
            <div style={{ fontSize: 11, fontWeight: 700, marginTop: 4, color: "#555" }}>
              BookMyShow automatically drops the website and phone lines (it does not allow them).
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" style={button(C.blue, "sm")} onClick={onAi} disabled={busy}>
              {aiBusy ? "Writing…" : has ? "Rewrite with AI" : "Write with AI"}
            </button>
            {text.dirty && <button type="button" style={button(C.green, "sm")} onClick={onSave} disabled={busy}>Save text</button>}
          </div>
        </div>
      )}
    </div>
  );
}

export default function ListingEventCard({
  e, text, selected, busy, working, message, onSelect, onText, onSave, onAi, onList, onRetryBms, onCheckStatus, onRetryDistrict, picks, onPick, onRetrySelected,
}: {
  e: ListingEvent;
  text: ListingText;
  selected: boolean;
  busy: boolean; // something else is running: disable actions
  working: "" | "ai" | "list" | "bms" | "district";
  message: CardMessage[];
  onSelect: (v: boolean) => void;
  onText: (p: Partial<ListingText>) => void;
  onSave: () => void;
  onAi: () => void;
  onList: () => void;
  onRetryBms: () => void;
  onCheckStatus?: () => void;
  onRetryDistrict?: () => void;
  picks?: Partial<Record<string, boolean>>;
  onPick?: (key: string, v: boolean) => void;
  onRetrySelected?: () => void;
}) {
  const done = fullyListed(e);
  const pickable = !e.past && ALL_PLATFORMS.some(p => !isDone(e.record?.platforms[p.key]));
  const retryable = pickable ? ALL_PLATFORMS.filter(p => !platformSkipped(e.record?.platforms[p.key], p.key)) : [];
  const pickedCount = retryable.filter(p => picks?.[p.key]).length;
  const tone = e.past ? "#F1F1EE" : "#FCFCFA";
  const missing = ALL_PLATFORMS.filter(p => (e.missing as Record<string, string>)[p.key] && !isDone(e.record?.platforms[p.key]));
  const fileChip = (ok: boolean, label: string, title: string) => (
    <span key={label} title={title} style={{ ...chip(ok ? "#fff" : "#EDEDED"), fontSize: 11, color: ok ? "#000" : "#777" }}>{ok ? "" : "missing "}{label}</span>
  );

  return (
    <div style={{ ...box(tone, selected ? 3 : 2), opacity: e.past ? 0.7 : pickable && !selected ? 0.85 : 1, transition: "opacity .15s" }}>
      <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
        {pickable && (
          <input type="checkbox" aria-label={`Include ${e.title}`} checked={selected} onChange={ev => onSelect(ev.target.checked)}
            style={{ width: 26, height: 26, marginTop: 6, accentColor: "#000", cursor: "pointer", flexShrink: 0 }} />
        )}
        {e.poster
          ? <img src={e.poster} alt="" width={96} height={96} style={{ border: "2px solid #000", borderRadius: 8, objectFit: "cover", boxShadow: shadow(3), flexShrink: 0 }} />
          : <div style={{ width: 96, height: 96, border: "2px dashed #000", borderRadius: 8, display: "grid", placeItems: "center", fontSize: 12, fontWeight: 800, textAlign: "center", flexShrink: 0 }}>No poster</div>}
        <div style={{ flex: 1, minWidth: 0, flexBasis: 200 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={chip(C.yellow)}>{fmtDate(e.date)}</span>
            {done && <span style={chip("#fff")} data-testid="status-live-everywhere">Live everywhere</span>}
            {e.past && <span style={chip("#ddd")}>Finished</span>}
          </div>
          <div style={{ fontWeight: 900, fontSize: 19, margin: "8px 0", lineHeight: 1.2 }}>{e.title}{e.dj ? ` — ${e.dj}` : ""}</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {Object.keys(IMAGE_LABEL).map(s => fileChip(!!e.images[s], IMAGE_LABEL[s], e.images[s] || "missing in Drive"))}
          </div>
          {!e.past && missing.map(p => <div key={p.key} style={{ fontSize: 13, fontWeight: 700, color: C.amber, marginTop: 6 }}>{p.label}: {(e.missing as Record<string, string>)[p.key]}</div>)}
        </div>
      </div>

      {!e.past && !done && (
        <div style={{ marginTop: 16 }}>
          <TextDropdown text={text} busy={busy} aiBusy={working === "ai"} onChange={onText} onSave={onSave} onAi={onAi} />
        </div>
      )}

      <div style={{ marginTop: 12, minWidth: 0 }}>
        {ALL_PLATFORMS.map(p => <Platform key={p.key} label={p.label} r={e.record?.platforms[p.key]}
          pick={onPick && retryable.some(x => x.key === p.key) ? { on: !!picks?.[p.key], disabled: busy, set: v => onPick(p.key, v) } : undefined} />)}
      </div>

      {(pickable || onCheckStatus) && (
        <div style={{ marginTop: 14, display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "flex-end", minWidth: 0 }}>
          {["failed", "needs_otp"].includes(e.record?.platforms.bookmyshow?.state || "") &&
            pickable && <button type="button" data-testid="button-retry-bms" style={{ ...button("#fff", "sm"), maxWidth: "100%", whiteSpace: "normal" }} disabled={busy} onClick={onRetryBms}>
              {working === "bms" ? "Retrying BookMyShow…" : "Retry BookMyShow only"}</button>}
          {onRetryDistrict && districtNeedsRetry(e) && <button type="button" data-testid="button-retry-district" style={{ ...button("#fff", "sm"), maxWidth: "100%", whiteSpace: "normal" }} disabled={busy} onClick={onRetryDistrict}>
            {working === "district" ? "Submitting to District…" : "Retry District only"}</button>}
          {onRetrySelected && retryable.length > 0 && <button type="button" data-testid="button-retry-selected" style={{ ...button(C.yellow, "sm"), maxWidth: "100%", whiteSpace: "normal" }}
            disabled={busy || pickedCount === 0} onClick={onRetrySelected}>Retry selected ({pickedCount})</button>}
          {onCheckStatus && <button type="button" data-testid="button-check-status" style={{ ...button("#fff", "sm"), maxWidth: "100%" }} disabled={busy} onClick={onCheckStatus}>Check status</button>}
          {pickable && <button type="button" data-testid="button-list-event" style={{ ...button("#fff", "sm"), maxWidth: "100%", whiteSpace: "normal" }} disabled={busy} onClick={onList}>
            {working === "list" ? "Listing… (1–2 min)" : working === "ai" ? "Writing text…" : working === "bms" ? "Please wait…" : "List this event"}
          </button>}
        </div>
      )}

      {message.map((m, i) => (
        <div key={i} role={m.kind === "error" ? "alert" : undefined}
          style={{ marginTop: 10, fontWeight: 700, padding: "6px 10px", border: "1px solid #ccc", borderRadius: 8, fontSize: 13,
            background: "#fff", color: m.kind === "error" ? C.red : m.kind === "warn" ? C.amber : "#222" }}>
          {m.text}
        </div>
      ))}
    </div>
  );
}
