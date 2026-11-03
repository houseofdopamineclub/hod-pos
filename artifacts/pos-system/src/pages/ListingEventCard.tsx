import { useState } from "react";
import { PLATFORMS, isDone, type ListingEvent, type PlatformResult } from "@/lib/event-listing";
import { C, box, button, chip, fieldLabel, input, shadow } from "./meta-ui";

// One event on the Listings page, in the same Gumroad card layout as the Meta
// Ads tab: tick to include, poster, date chip, Drive files, a collapsed
// "LISTING TEXT" dropdown and the per-platform status.

export type ListingText = { title: string; description: string; dirty: boolean };
export type CardMessage = { kind: "ok" | "error" | "warn" | "info"; text: string };

const IMAGE_LABEL: Record<string, string> = {
  square: "1:1", highape: "HighApe", bmsH: "BMS H", bmsV: "BMS V", instaPost: "Insta post", instaStory: "Story",
};
const STATE: Record<string, { label: string; bg: string }> = {
  live: { label: "LIVE", bg: C.mint },
  listed: { label: "SUBMITTED", bg: C.mint },
  review: { label: "BMS REVIEW", bg: C.cream },
  existing: { label: "ALREADY THERE", bg: C.sky },
  failed: { label: "FAILED", bg: "#FFC2C2" },
  needs_otp: { label: "NEEDS OTP", bg: "#FFC2C2" },
  rejected: { label: "BMS CHANGES", bg: "#FFC2C2" },
};

const fmtDate = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).toUpperCase();
};

export const fullyListed = (e: ListingEvent) => PLATFORMS.every(p =>
  isDone(e.record?.platforms[p.key]) && !["needs_attention", "rejected"].includes(e.record?.platforms[p.key]?.state || ""));

function Platform({ label, r }: { label: string; r?: PlatformResult }) {
  const s = r ? STATE[r.state] || { label: r.state.toUpperCase(), bg: "#fff" } : { label: "NOT LISTED", bg: "#fff" };
  return (
    <div style={{ background: s.bg, border: "2px solid #000", borderRadius: 8, padding: "8px 10px", boxShadow: shadow(2), minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase" }}>{label}</div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <b style={{ fontSize: 13 }}>{s.label}</b>
        {r?.url && <a href={r.url} target="_blank" rel="noreferrer" style={{ fontWeight: 900, fontSize: 12, color: "#000" }}>open ↗</a>}
      </div>
      {r?.error && <div style={{ fontSize: 11, color: C.red, fontWeight: 700, marginTop: 2, wordBreak: "break-word" }}>{r.error}</div>}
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
    <div style={{ border: "2px solid #000", borderRadius: 10, background: C.sky, overflow: "hidden" }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", background: "transparent", border: 0, cursor: "pointer", textAlign: "left", color: "#000" }}>
        <span style={{ fontSize: 18 }}>📝</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontWeight: 900, fontSize: 13 }}>
            LISTING TEXT
            {!has && <span style={{ ...chip(C.yellow), fontSize: 10, padding: "0 6px", marginLeft: 6 }}>NOT WRITTEN</span>}
            {text.dirty && <span style={{ ...chip(C.yellow), fontSize: 10, padding: "0 6px", marginLeft: 6 }}>UNSAVED</span>}
          </span>
          <span style={{ display: "block", fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {text.title || "(no title yet — press ✨ Write with AI)"}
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
              {aiBusy ? "Writing…" : has ? "✨ Rewrite with AI" : "✨ Write with AI"}
            </button>
            {text.dirty && <button type="button" style={button(C.green, "sm")} onClick={onSave} disabled={busy}>Save text</button>}
          </div>
        </div>
      )}
    </div>
  );
}

export default function ListingEventCard({
  e, text, selected, busy, working, message, onSelect, onText, onSave, onAi, onList, onRetryBms,
}: {
  e: ListingEvent;
  text: ListingText;
  selected: boolean;
  busy: boolean; // something else is running: disable actions
  working: "" | "ai" | "list";
  message: CardMessage[];
  onSelect: (v: boolean) => void;
  onText: (p: Partial<ListingText>) => void;
  onSave: () => void;
  onAi: () => void;
  onList: () => void;
  onRetryBms: () => void;
}) {
  const done = fullyListed(e);
  const pickable = !e.past && !done;
  const tone = done ? C.mint : e.past ? "#E8E8E4" : "#fff";
  const missing = PLATFORMS.filter(p => e.missing[p.key] && !isDone(e.record?.platforms[p.key]));
  const fileChip = (ok: boolean, label: string, title: string) => (
    <span key={label} title={title} style={{ ...chip(ok ? "#fff" : "#EDEDED"), fontSize: 11, color: ok ? "#000" : "#777" }}>{ok ? "✓" : "✗"} {label}</span>
  );

  return (
    <div style={{ ...box(tone, selected ? 5 : 3), opacity: e.past ? 0.7 : pickable && !selected ? 0.85 : 1, transition: "opacity .15s" }}>
      <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
        {pickable && (
          <input type="checkbox" aria-label={`Include ${e.title}`} checked={selected} onChange={ev => onSelect(ev.target.checked)}
            style={{ width: 26, height: 26, marginTop: 6, accentColor: "#000", cursor: "pointer", flexShrink: 0 }} />
        )}
        {e.poster
          ? <img src={e.poster} alt="" width={96} height={96} style={{ border: "2px solid #000", borderRadius: 8, objectFit: "cover", boxShadow: shadow(3), flexShrink: 0 }} />
          : <div style={{ width: 96, height: 96, border: "2px dashed #000", borderRadius: 8, display: "grid", placeItems: "center", fontSize: 12, fontWeight: 800, textAlign: "center", flexShrink: 0 }}>No poster</div>}
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={chip(C.yellow)}>{fmtDate(e.date)}</span>
            {done && <span style={chip(C.green)}>● Listed everywhere</span>}
            {e.past && <span style={chip("#ddd")}>Finished</span>}
          </div>
          <div style={{ fontWeight: 900, fontSize: 19, margin: "8px 0", lineHeight: 1.2 }}>{e.title}{e.dj ? ` — ${e.dj}` : ""}</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {Object.keys(IMAGE_LABEL).map(s => fileChip(!!e.images[s], IMAGE_LABEL[s], e.images[s] || "missing in Drive"))}
          </div>
          {!e.past && missing.map(p => <div key={p.key} style={{ fontSize: 13, fontWeight: 700, color: C.amber, marginTop: 6 }}>⚠ {p.label}: {e.missing[p.key]}</div>)}
        </div>
      </div>

      {!e.past && !done && (
        <div style={{ marginTop: 16 }}>
          <TextDropdown text={text} busy={busy} aiBusy={working === "ai"} onChange={onText} onSave={onSave} onAi={onAi} />
        </div>
      )}

      <div style={{ marginTop: 14, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10 }}>
        {PLATFORMS.map(p => <Platform key={p.key} label={p.label} r={e.record?.platforms[p.key]} />)}
      </div>

      {pickable && (
        <div style={{ marginTop: 14, display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "flex-end", minWidth: 0 }}>
          {["failed", "needs_otp"].includes(e.record?.platforms.bookmyshow?.state || "") &&
            <button type="button" style={{ ...button(C.yellow), flex: "1 1 220px", maxWidth: "100%", whiteSpace: "normal" }} disabled={busy} onClick={onRetryBms}>Retry BookMyShow only</button>}
          <button type="button" style={{ ...button(C.green, "lg"), flex: "1 1 220px", justifyContent: "center", maxWidth: 360 }} disabled={busy} onClick={onList}>
            {working === "list" ? "Listing… (1–2 min)" : working === "ai" ? "Writing text…" : "🚀 List this event"}
          </button>
        </div>
      )}

      {message.map((m, i) => (
        <div key={i} role={m.kind === "error" ? "alert" : undefined}
          style={{ marginTop: 10, fontWeight: 800, padding: "8px 12px", border: "2px solid #000", borderRadius: 8,
            background: m.kind === "error" ? "#FFD6DC" : m.kind === "warn" ? C.cream : m.kind === "info" ? C.sky : C.mint }}>
          {m.kind === "warn" ? "⚠ " : m.kind === "ok" ? "✅ " : m.kind === "info" ? "⏳ " : "❌ "}{m.text}
        </div>
      ))}
    </div>
  );
}
