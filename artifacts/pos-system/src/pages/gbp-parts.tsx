import { useState } from "react";
import type { GbpCheck, GbpLocation } from "@/lib/google-business";
import { C, box, button, chip, fieldLabel, input } from "./meta-ui";

export const when = (ms: number | null | undefined) => ms ? new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "";

export type CatStatus = { label: "Photos found" | "Waiting for photos" | "Needs attention" | "Scan incomplete" | "Refresh required" | "Not checked"; bg: string; note: string };

// Readable files are NOT posting readiness. Labels only describe what the scan saw.
export function categoryStatus(c: GbpCheck | undefined): CatStatus {
  if (!c) return { label: "Not checked", bg: "#fff", note: "Run Refresh folder status to scan this folder." };
  if (c.state === "failed") return { label: "Needs attention", bg: "#FFC2C2", note: c.detail };
  if (c.scanVersion !== 2) return { label: "Refresh required", bg: C.cream, note: "This result came from an older, sample-only scan. Press Refresh folder status." };
  const n = c.imageCount ?? 0;
  if (c.truncated && n === 0) return { label: "Scan incomplete", bg: C.cream, note: c.detail || "The scan stopped before finding any photos. Some folders may be unreadable or too large." };
  if (n === 0 && c.waitingForPhotos) return { label: "Waiting for photos", bg: C.cream, note: "Folder accessible. Waiting for photos for the selected month." };
  if (n === 0) return c.state === "warning"
    ? { label: "Needs attention", bg: C.cream, note: c.detail }
    : { label: "Waiting for photos", bg: C.cream, note: c.detail };
  const cnt = `${n}${c.truncated ? "+" : ""} photo${n === 1 && !c.truncated ? "" : "s"} found`;
  if (c.state === "warning" || c.truncated) return { label: "Needs attention", bg: C.cream, note: `${cnt}${c.truncated ? ", but the scan was incomplete" : ""}. ${c.detail}` };
  return { label: "Photos found", bg: C.mint, note: `${cnt}. Not reviewed for posting.` };
}

export function CategoryCard({ title, check, children }: { title: string; check: GbpCheck | undefined; children: React.ReactNode }) {
  const s = categoryStatus(check);
  return (
    <section style={{ ...box("#fff", 3), margin: 0, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <h3 style={{ margin: 0, fontWeight: 900, fontSize: 17 }}>{title}</h3>
        <span style={chip(s.bg)}>{s.label}</span>
      </div>
      {s.note.length > 180 ? <details style={{ fontSize: 13, wordBreak: "break-word" }}>
        <summary style={{ cursor: "pointer", fontWeight: 700 }}>View scan details</summary>
        <p style={{ margin: "8px 0 0" }}>{s.note}</p>
      </details> : <div style={{ fontSize: 13, fontWeight: 600, wordBreak: "break-word", opacity: 0.85 }}>{s.note}</div>}
      {children}
    </section>
  );
}

export function FolderField({ value, saved, disabled, onChange }: { value: string; saved: string; disabled: boolean; onChange: (v: string) => void }) {
  return (
    <div>
      <label>
        <span style={fieldLabel}>Drive folder link</span>
        <input value={value} disabled={disabled} placeholder="https://drive.google.com/drive/folders/..." onChange={e => onChange(e.target.value)}
          style={{ ...input, width: "100%", fontSize: 14 }} />
      </label>
      {saved && <a href={saved} target="_blank" rel="noreferrer" style={{ ...button("#fff", "sm"), marginTop: 8 }}>Open folder</a>}
    </div>
  );
}

export function LocationRow({ l, selected, disabled, busy, onSelect }: { l: GbpLocation; selected: boolean; disabled: boolean; busy: boolean; onSelect: () => void }) {
  return (
    <div style={{ ...box(selected ? C.mint : "#fff", 0), margin: 0, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
      <div style={{ flex: 1, minWidth: 200 }}>
        <div style={{ fontWeight: 900, fontSize: 15 }}>{l.title}</div>
        <div style={{ fontSize: 13, fontWeight: 600 }}>{l.address || "No address on Google"}</div>
        <div style={{ fontSize: 12, fontWeight: 700, marginTop: 4, fontFamily: "ui-monospace,monospace" }}>
          {l.latitude != null && l.longitude != null ? `${l.latitude.toFixed(6)}, ${l.longitude.toFixed(6)}` : "No coordinates"}
          {l.mapsUrl && <> · <a href={l.mapsUrl} target="_blank" rel="noreferrer" style={{ color: "#000" }}>Maps</a></>}
        </div>
      </div>
      {selected ? <span style={chip(C.green)}>SELECTED</span>
        : <button style={button(C.pink, "sm")} disabled={disabled} onClick={onSelect}>{busy ? "Checking..." : "Use this location"}</button>}
    </div>
  );
}

const STATE: Record<GbpCheck["state"], { label: string; bg: string }> = {
  passed: { label: "PASSED", bg: C.mint }, warning: { label: "WARNING", bg: C.cream }, failed: { label: "FAILED", bg: "#FFC2C2" },
};

export function CheckRow({ c }: { c: GbpCheck }) {
  const [open, setOpen] = useState(false);
  const s = STATE[c.state];
  const n = (c.folders?.length || 0) + (c.files?.length || 0);
  return (
    <div style={{ ...box(s.bg, 0), margin: 0, padding: 10 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span style={chip("#fff")}>{s.label}</span>
        <b style={{ flex: 1, minWidth: 160 }}>{c.label}</b>
        {n > 0 && <button style={button("#fff", "sm")} aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? "Hide" : `Show ${n} item${n === 1 ? "" : "s"}`}</button>}
      </div>
      <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6, wordBreak: "break-word" }}>{c.detail}</div>
      {open && (
        <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 12, fontWeight: 600, wordBreak: "break-all" }}>
          {c.folders?.map(f => <li key={"d" + f.id}>Folder: {f.name} <span style={{ opacity: 0.6 }}>({f.id})</span></li>)}
          {c.files?.map(f => <li key={"f" + f.id}>{f.name} <span style={{ opacity: 0.6 }}>· {f.mimeType}</span></li>)}
        </ul>
      )}
    </div>
  );
}

export function Collapsible({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <section style={box("#fff", 2)}>
      <button onClick={onToggle} aria-expanded={open} style={{ ...button("#fff", "sm"), boxShadow: "none", border: "none", padding: 0, fontSize: 15 }}>
        {open ? "−" : "+"} {title}
      </button>
      {open && <div style={{ marginTop: 14 }}>{children}</div>}
    </section>
  );
}
