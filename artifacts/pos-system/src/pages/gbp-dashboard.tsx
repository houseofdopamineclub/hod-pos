import { useState } from "react";
import { C, button, chip } from "./meta-ui";
import type { GbpDashCategory, GbpDashboard } from "@/lib/gbp-automation";
import { countText, type GalleryFilter } from "@/lib/gbp-gallery-model";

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

function Tile({ label, value, bg = "#fff", hint, onOpen, testId }: { label: string; value: string; bg?: string; hint?: string; onOpen?: () => void; testId?: string }) {
  const inner = <>
    <div style={{ fontSize: 10.5, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.6, opacity: 0.75 }}>{label}</div>
    <div style={{ fontFamily: mono, fontWeight: 900, fontSize: value === "Not known" ? 13 : 24, marginTop: 2 }}>{value}</div>
    {onOpen && <div style={{ fontSize: 10.5, fontWeight: 800, marginTop: 4, textDecoration: "underline" }}>View</div>}
  </>;
  const st: React.CSSProperties = { background: bg, border: "2px solid #000", borderRadius: 8, padding: "9px 11px", minWidth: 0, textAlign: "left", color: "#000", font: "inherit" };
  return onOpen
    ? <button data-testid={testId} title={hint} onClick={onOpen} className="gbp-tile" style={{ ...st, cursor: "pointer", boxShadow: "2px 2px 0 #000" }}>{inner}</button>
    : <div data-testid={testId} title={hint} style={st}>{inner}</div>;
}

export function CategoryBody({ cat, dash, allowance, context, banner, onOpen, children }: {
  cat: GbpDashCategory | undefined; dash: GbpDashboard | undefined; allowance?: string; context?: React.ReactNode; banner?: React.ReactNode;
  onOpen?: (f: GalleryFilter) => void; children?: React.ReactNode;
}) {
  const isReviews = cat?.key === "reviews";
  const isEvents = cat?.key === "events";
  const rc = dash?.reviewCheck;
  const pending = isReviews ? (rc?.complete ? rc.remaining : null) : cat?.pending ?? null;
  const k = cat?.key || "x";
  const open = (f: GalleryFilter) => onOpen ? () => onOpen(f) : undefined;
  const issue = (cat as (GbpDashCategory & { issue?: string }) | undefined)?.issue;
  return (
    <>
      <style>{`.gbp-tile{transition:transform .12s ease}.gbp-tile:hover{transform:translate(-1px,-1px)}.gbp-tile:active{transform:translate(1px,1px)}`}</style>
      {issue && <p role="status" style={{ background: "#FFF4C9", padding: 12, border: "2px solid #000", borderRadius: 8, margin: "0 0 12px", fontWeight: 700, fontSize: 13 }}>{/scan incomplete/i.test(issue)?"Source scan is still in progress.":/Waiting on/i.test(issue)?"An item needs attention before this category can continue.":"Check source access or upload requirements."}</p>}
      {(allowance || context) && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12, fontSize: 12.5, fontWeight: 700 }}>
        {allowance && <span style={chip("#fff")}>{allowance}</span>}
        {context}
      </div>}
      {banner}
      {isReviews && dash?.sessions?.reviews?.error && <p role="alert" style={{ background: "#FFC9C9", border: "2px solid #000", borderRadius: 8, padding: 12, fontWeight: 700 }}>
        Replies need attention: {dash.sessions.reviews.error}
      </p>}
      {!cat ? (
        <div style={{ border: "2px dashed #000", borderRadius: 8, padding: 14, fontWeight: 700, fontSize: 13, background: "#fff" }}>
          No saved results yet. Use Refresh results to load existing receipts.
        </div>
      ) : <>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10 }}>
          {isReviews ? <>
            <Tile testId="count-reviews-awaiting" label="Awaiting reply" value={countText(pending)} bg={C.cream} hint={rc?.complete ? undefined : "Review check incomplete"} />
            <Tile testId="count-reviews-replied" label="Replied today" value={countText(dash?.reviewsToday)} bg={C.mint} />
            <Tile testId="count-reviews-failed" label="Needs attention" value={countText(cat.failed)} bg={cat.failed ? "#FFC9C9" : "#fff"} hint="Failed or uncertain replies, never replaced with template text" />
          </> : <>
            <Tile testId={`count-${k}-found`} label="Found in source" value={countText(cat.discovered, !cat.scanComplete && cat.discovered != null)} onOpen={open("found")} hint={cat.scanComplete ? undefined : "Scan incomplete; at least this many"} />
            <Tile testId={`count-${k}-pending`} label="Pending" value={countText(cat.pending)} bg={C.cream} onOpen={open("pending")} />
            <Tile testId={`count-${k}-submitted`} label="Submitted to Google" value={countText(cat.submitted)} bg="#E8F0FF" onOpen={open("submitted")} hint="Includes items still processing" />
            {isEvents && <Tile testId={`count-${k}-live`} label="Live" value={countText(cat.live)} bg={C.mint} onOpen={open("live")} />}
            <Tile testId={`count-${k}-failed`} label="Failed" value={countText(cat.failed)} bg={cat.failed ? "#FFC9C9" : "#fff"} onOpen={open("failed")} />
          </>}
        </div>
        <div style={{ fontSize: 11.5, fontWeight: 700, marginTop: 8, opacity: 0.75 }}>
          {!isReviews && !cat.scanComplete ? " Source scan incomplete, counts are at least these." : ""}
          {!isReviews && !isEvents ? " Submitted includes processing; Google does not confirm public visibility." : ""}
          {cat.unknown ? ` ${cat.unknown} with unknown outcome; check Google directly.` : ""}
          {dash?.truncated ? " Totals are lower bounds." : ""}
        </div>
      </>}
      {children && <Fold title="Source and settings" testId={`toggle-settings-${k}`}>{children}</Fold>}
    </>
  );
}
