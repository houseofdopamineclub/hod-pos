import { useState } from "react";
import { C, button, chip } from "./meta-ui";
import { when } from "./gbp-parts";
import type { GbpDashCategory, GbpDashRow, GbpDashboard, GbpGeo, GbpHistItem, GbpHistSession } from "@/lib/gbp-automation";

// Gumroad-style block: cream card, 2px black border, hard shadow, soft-pink heading strip on EVERY block.
export const STRIP = "#FFDCEF";
export const CARD = "#FFFDF6";
const mono = "ui-monospace,SFMono-Regular,Menlo,monospace";

export function Block({ index, title, sub, right, children, id }: {
  index?: string; title: string; sub?: React.ReactNode; right?: React.ReactNode; children?: React.ReactNode; id?: string;
}) {
  return (
    <section data-testid={id ? `block-${id}` : undefined} style={{ width: "100%", boxSizing: "border-box", background: CARD, border: "2px solid #000", borderRadius: 10, boxShadow: "4px 4px 0 #000", margin: "0 0 22px", overflow: "hidden" }}>
      <header style={{ background: STRIP, borderBottom: "2px solid #000", padding: "14px 18px", display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
        {index && <span style={{ fontFamily: mono, fontWeight: 900, fontSize: 13, border: "2px solid #000", background: CARD, borderRadius: 6, padding: "3px 7px" }}>{index}</span>}
        <div style={{ flex: 1, minWidth: 180 }}>
          <h2 style={{ margin: 0, fontWeight: 900, fontSize: 24, letterSpacing: -0.6, lineHeight: 1.1 }}>{title}</h2>
          {sub && <div style={{ fontSize: 12.5, fontWeight: 700, marginTop: 3, opacity: 0.75 }}>{sub}</div>}
        </div>
        {right && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>{right}</div>}
      </header>
      {children && <div style={{ padding: 18 }}>{children}</div>}
    </section>
  );
}

export function Fold({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ borderTop: "2px dashed #000", marginTop: 16, paddingTop: 12 }}>
      <button data-testid={testId} aria-expanded={open} onClick={() => setOpen(o => !o)}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontWeight: 900, fontSize: 14, color: "#000" }}>
        {open ? "−" : "+"} {title}
      </button>
      {open && <div style={{ marginTop: 12, display: "grid", gap: 12 }}>{children}</div>}
    </div>
  );
}

// Only https links on Google / Drive hosts are rendered as links.
export function safeUrl(u?: string): string | null {
  if (!u) return null;
  try {
    const x = new URL(u);
    if (x.protocol !== "https:") return null;
    const h = x.hostname.toLowerCase();
    const ok = ["drive.google.com", "docs.google.com", "photos.google.com", "business.google.com", "maps.google.com", "www.google.com", "google.com", "lh3.googleusercontent.com", "www.youtube.com", "youtube.com", "youtu.be"];
    return ok.includes(h) ? x.href : null;
  } catch { return null; }
}
function SourceLink({ url, testId }: { url?: string; testId: string }) {
  const s = safeUrl(url);
  if (!url) return null;
  if (!s) return <span style={{ fontSize: 11, fontWeight: 700, opacity: 0.6 }}>Source link hidden (not a Google link)</span>;
  return <a data-testid={testId} href={s} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, fontWeight: 800, color: "#000", textDecoration: "underline" }}>Open source</a>;
}
function GeoTag({ g }: { g?: GbpGeo }) {
  if (!g || g.embedded !== true) return null;
  return <span title="Location verified embedded during processing" style={{ ...chip(C.mint), fontFamily: mono, fontSize: 10.5 }}>GPS {g.latitude.toFixed(5)}, {g.longitude.toFixed(5)}</span>;
}

const fmt = (n: number | null | undefined, plus = false) => n == null ? "Not known" : `${n}${plus ? "+" : ""}`;

function Tile({ label, value, bg = "#fff", hint }: { label: string; value: string; bg?: string; hint?: string }) {
  return (
    <div title={hint} style={{ background: bg, border: "2px solid #000", borderRadius: 8, padding: "8px 10px", minWidth: 0 }}>
      <div style={{ fontSize: 10.5, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.6, opacity: 0.7 }}>{label}</div>
      <div style={{ fontFamily: mono, fontWeight: 900, fontSize: value === "Not known" ? 13 : 22, marginTop: 2 }}>{value}</div>
    </div>
  );
}

const MEDIA = new Set(["people", "food", "ambience", "videos"]);
function rowStyle(state: string, media: boolean) {
  const s = state.toLowerCase();
  if (s === "failed") return { bg: "#FFC9C9", label: "Failed" };
  if (s === "unknown") return { bg: C.cream, label: "Outcome unknown" };
  if (s === "retry") return { bg: C.cream, label: "Retry queued" };
  if (s === "rejected") return { bg: "#FFC9C9", label: "Rejected by Google" };
  if (s === "working" || s === "processing") return { bg: C.cream, label: "Processing — not confirmed live" };
  if (s === "live" || s === "replied" || s === "posted") return { bg: C.mint, label: s === "replied" ? "Replied" : "Live" };
  if (s === "submitted") return { bg: "#E8F0FF", label: media ? "Submitted, visibility unverified" : "Submitted" };
  if (s === "skipped") return { bg: C.paper, label: "Skipped" };
  return { bg: "#fff", label: state };
}

function Row({ r, media, canRetry, retrying, onRetry }: { r: GbpDashRow; media: boolean; canRetry: boolean; retrying: boolean; onRetry: (id: string) => void }) {
  const s = rowStyle(r.state, media);
  return (
    <li data-testid={`row-gbp-${r.id}`} style={{ listStyle: "none", borderBottom: "1px solid #0002", padding: "9px 0", display: "flex", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
      <span style={{ ...chip(s.bg), whiteSpace: "nowrap" }}>{s.label}</span>
      <div style={{ flex: 1, minWidth: 160 }}>
        <div style={{ fontWeight: 800, fontSize: 14, wordBreak: "break-word" }}>{r.title}</div>
        {r.detail && <div style={{ fontSize: 12, fontWeight: 600, opacity: 0.8, wordBreak: "break-word" }}>{r.detail}</div>}
        {(r.sourceUrl || r.geo) && <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 4 }}><SourceLink url={r.sourceUrl} testId={`link-source-${r.id}`} /><GeoTag g={r.geo} /></div>}
        {r.state === "unknown" && <div style={{ fontSize: 12, fontWeight: 700 }}>Check Google directly. Not retried automatically, to avoid duplicates.</div>}
      </div>
      <span style={{ fontFamily: mono, fontSize: 11.5, fontWeight: 700, opacity: 0.7 }}>{when(r.at)}</span>
      {r.state === "failed" && <button data-testid={`button-retry-${r.id}`} style={button(C.yellow, "sm")} disabled={!canRetry} onClick={() => onRetry(r.id)}>{retrying ? "Retrying..." : "Retry"}</button>}
    </li>
  );
}

const SLOTS = ["08:00", "18:00", "Manual", "Legacy"] as const;
const SLOT_LABEL: Record<string, string> = { "08:00": "8 AM session", "18:00": "6 PM session", Manual: "Manual run", Legacy: "Imported activity" };

function HistItem({ it, media }: { it: GbpHistItem; media: boolean }) {
  const s = rowStyle(it.state, media);
  return (
    <li data-testid={`hist-item-${it.id}`} style={{ listStyle: "none", borderTop: "1px solid #0002", padding: "7px 0", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-start" }}>
      <span style={{ ...chip(s.bg), whiteSpace: "nowrap", fontSize: 11 }}>{s.label}</span>
      <div style={{ flex: 1, minWidth: 140 }}>
        <div style={{ fontWeight: 800, fontSize: 13, wordBreak: "break-word" }}>{it.title}</div>
        {it.detail && <div style={{ fontSize: 11.5, fontWeight: 600, opacity: 0.8, wordBreak: "break-word" }}>{it.detail}</div>}
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 3 }}><SourceLink url={it.sourceUrl} testId={`link-hist-${it.id}`} /><GeoTag g={it.geo} /></div>
      </div>
      <span style={{ fontFamily: mono, fontSize: 11, fontWeight: 700, opacity: 0.7 }}>{when(it.at)}</span>
    </li>
  );
}

export function SessionResults({ catKey, history, day, enabled }: { catKey: string; history: GbpHistSession[] | undefined; day: string; enabled?: boolean }) {
  const isReviews = catKey === "reviews";
  const media = MEDIA.has(catKey);
  const kind = isReviews ? "reviews" : "publishing";
  const sessions = (history || []).filter(h => h.day === day && h.kind === kind);
  const box = { border: "2px solid #000", borderRadius: 8, background: "#fff", padding: "10px 12px", minWidth: 0 } as const;
  return (
    <div data-testid={`history-${catKey}`} style={{ marginBottom: 14 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
        <b style={{ fontSize: 13, textTransform: "uppercase", letterSpacing: 0.6 }}>Session results · {day}</b>
        {enabled !== undefined && <span style={chip(enabled ? C.mint : C.paper)}>{enabled ? "Automation enabled" : "Automation paused"}</span>}
        <span style={{ fontSize: 11.5, fontWeight: 700, opacity: 0.7 }}>Enabled means scheduled, not proof of upload. Proof is below.</span>
      </div>
      {!history ? (
        <div style={{ ...box, borderStyle: "dashed", fontSize: 13, fontWeight: 700 }}>Session history not available from the server yet.</div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 10 }}>
          {SLOTS.map(slot => {
            const ss = sessions.filter(x => x.slot === slot);
            if ((slot === "Manual" || slot === "Legacy") && ss.length === 0) return null;
            if (ss.length === 0) return (
              <div key={slot} data-testid={`hist-${catKey}-${slot}`} style={{ ...box, borderStyle: "dashed", background: C.paper }}>
                <div style={{ fontWeight: 900, fontSize: 14 }}>{SLOT_LABEL[slot]}</div>
                <div style={{ fontSize: 12.5, fontWeight: 800, marginTop: 4 }}>No recorded session</div>
                <div style={{ fontSize: 11.5, fontWeight: 600, opacity: 0.7 }}>Nothing saved for this slot. This is not the same as zero uploads.</div>
              </div>
            );
            return ss.map(x => {
              const c = x.categories[catKey as keyof typeof x.categories];
              const items = c?.items || [];
              return (
                <div key={x.id} data-testid={`hist-${catKey}-${x.id}`} style={{ ...box, background: x.error ? "#FFF0F0" : "#fff" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                    <b style={{ fontSize: 14 }}>{SLOT_LABEL[slot]}</b>
                    <span style={{ fontFamily: mono, fontSize: 11, fontWeight: 700, opacity: 0.7 }}>{when(x.startedAt)} → {x.finishedAt ? when(x.finishedAt) : "not finished"}</span>
                  </div>
                  {slot === "Legacy" && <div style={{ fontSize: 11.5, fontWeight: 700, opacity: 0.75, marginTop: 4 }}>Imported from earlier receipts. Item times are real; the original session (8 AM, 6 PM or manual) is not known.</div>}
                  {!c ? (
                    <div style={{ fontSize: 12.5, fontWeight: 800, marginTop: 6 }}>Session ran; this category was not processed.</div>
                  ) : (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6, fontFamily: mono, fontSize: 12, fontWeight: 800 }}>
                      {isReviews ? <span style={chip(C.mint)}>{c.replied} replied</span> : <>
                        <span style={chip("#E8F0FF")}>{c.submitted} submitted</span><span style={chip(C.mint)}>{c.live} live</span></>}
                      <span style={chip(c.failed ? "#FFC9C9" : "#fff")}>{c.failed} failed</span>
                      <span style={chip("#fff")}>{c.skipped} skipped</span>
                    </div>
                  )}
                  {c?.reason && <p style={{fontSize:12,fontWeight:700}}>{c.reason}</p>}
                  {x.error && <div role="alert" style={{ fontSize: 12, fontWeight: 800, color: "#B00", marginTop: 6, wordBreak: "break-word" }}>Session error: {x.error}</div>}
                  {c && (items.length === 0
                    ? <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.7, marginTop: 6 }}>Zero items recorded in this session.</div>
                    : <ul style={{ margin: "8px 0 0", padding: 0 }}>{items.map(it => <HistItem key={it.id} it={it} media={media} />)}</ul>)}
                </div>
              );
            });
          })}
        </div>
      )}
    </div>
  );
}

export function CategoryBody({ cat, dash, allowance, context, banner, canRetry, retryingId, onRetry, children, catKey, day, enabled }: {
  cat: GbpDashCategory | undefined; dash: GbpDashboard | undefined; allowance?: string; context?: React.ReactNode; banner?: React.ReactNode;
  catKey?: string; day?: string; enabled?: boolean;
  canRetry: boolean; retryingId: string; onRetry: (id: string) => void; children?: React.ReactNode;
}) {
  const [all, setAll] = useState(false);
  const media = !!cat && MEDIA.has(cat.key);
  const isReviews = cat?.key === "reviews";
  const rows = cat?.rows || [];
  const shown = all ? rows : rows.slice(0, 6);
  const isEvents = cat?.key === "events";
  const ev = dash?.eventCheck;
  const rc = dash?.reviewCheck;
  // Reviews: pending is never sent; use the saved review check only when it finished.
  const pending = isReviews ? (rc?.complete ? rc.remaining : null) : cat?.pending ?? null;
  return (
    <>
      {(cat as (GbpDashCategory & {issue?:string}) | undefined)?.issue && <p role="status" style={{background:"#FFF4C9",padding:12,border:"1px solid #000",borderRadius:6}}>{(cat as GbpDashCategory & {issue?:string}).issue}</p>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12, fontSize: 12.5, fontWeight: 700 }}>
        {allowance && <span style={chip("#fff")}>{allowance}</span>}
        {cat?.month && <span style={chip(C.cream)}>{cat.key === "people" ? `Backlog month ${cat.month}` : `Source month ${cat.month}`}</span>}
        {context}
      </div>
      {banner}
      {catKey && day && <SessionResults catKey={catKey} history={dash?.history} day={day} enabled={enabled} />}
      {!cat ? (
        <div style={{ border: "2px dashed #000", borderRadius: 8, padding: 14, fontWeight: 700, fontSize: 13, background: "#fff" }}>
          No saved results yet. Results appear here after the first automation session, then press Refresh results.
        </div>
      ) : <>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(112px,1fr))", gap: 8 }}>
          {isEvents && <Tile label="Events due" value={fmt(ev?.dueCount, !!ev && !ev.scanComplete && ev.dueCount != null)} bg={C.cream} hint="Events due for posting, from the last saved event check" />}
          {!isReviews && <Tile label={isEvents ? "Artwork files found" : "Found in source"} value={fmt(cat.discovered, !cat.scanComplete && cat.discovered != null)} hint={cat.scanComplete ? undefined : "Scan incomplete; at least this many"} />}
          <Tile label={isReviews ? "Awaiting reply" : "Waiting"} value={fmt(pending)} hint={isReviews && !rc?.complete ? "Review check incomplete; not known" : undefined} />
          {!isReviews && <Tile label="Submitted" value={fmt(cat.submitted)} bg="#E8F0FF" hint="Sent to Google; visibility unverified" />}
          <Tile label={isReviews ? "Replied by bot" : "Live confirmed"} value={fmt(cat.live)} bg={C.mint} />
          <Tile label="Failed" value={fmt(cat.failed)} bg={cat.failed ? "#FFC9C9" : "#fff"} />
          <Tile label="Unknown" value={fmt(cat.unknown)} bg={cat.unknown ? C.cream : "#fff"} />
        </div>
        <div style={{ fontSize: 11.5, fontWeight: 700, marginTop: 8, opacity: 0.75 }}>
          As of {when(dash?.at)}. Saved summary, not a live Google check.{!isReviews && !cat.scanComplete ? " Source scan incomplete." : ""}
          {media ? " Submitted media is not confirmed visible on Google." : ""}
          {media ? " Found/waiting cover the displayed source month; result totals cover tracked history." : ""}
          {dash?.truncated ? " History is capped, so totals are lower bounds (at least these)." : ""}
          {rows.length >= 20 ? " Showing the latest 20 items." : ""}
        </div>
        <ul style={{ margin: "12px 0 0", padding: 0 }}>
          {rows.length === 0 && <li style={{ listStyle: "none", fontSize: 13, fontWeight: 700, opacity: 0.7 }}>No items processed yet.</li>}
          {shown.map(r => <Row key={r.id} r={r} media={media} canRetry={canRetry} retrying={retryingId === r.id} onRetry={onRetry} />)}
        </ul>
        {rows.length > 6 && <button data-testid={`button-more-${cat.key}`} style={{ ...button("#fff", "sm"), marginTop: 10 }} onClick={() => setAll(a => !a)}>{all ? "Show fewer" : `Show all ${rows.length}`}</button>}
      </>}
      {children && <Fold title="Source and settings" testId={`toggle-settings-${cat?.key || "x"}`}>{children}</Fold>}
    </>
  );
}
