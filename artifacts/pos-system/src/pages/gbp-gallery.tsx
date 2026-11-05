import { useEffect, useRef, useState } from "react";
import { C, button, chip } from "./meta-ui";
import { STRIP, CARD } from "./gbp-dashboard";
import { fetchGallery } from "@/lib/gbp-gallery";
import { FILTER_LABEL, canRetryItem, filtersFor, type GalleryCategory, type GalleryFilter, type GalleryItem, mergeItems } from "@/lib/gbp-gallery-model";

const TITLE: Record<GalleryCategory, string> = { people: "People", food: "Food", ambience: "Ambience", videos: "Videos", events: "Event posts" };
const STATE_BG: Record<string, string> = { found: "#fff", pending: C.cream, submitted: "#E8F0FF", processing: "#E8F0FF", live: C.mint, failed: "#FFC9C9" };
const stateLabel = (s: string, cat: GalleryCategory) => s === "processing" || s === "working" ? "Processing" : s === "submitted" ? "Submitted" : s === "live" && cat === "events" ? "Live" : s === "failed" || s === "rejected" ? "Failed" : s === "pending" || s === "retry" ? "Pending" : s === "unknown" ? "Not confirmed" : s === "skipped" ? "Skipped" : "Found";

export type GalleryTarget = { category: GalleryCategory; filter: GalleryFilter };

// Drive /file/d/{id}/ links become the Google preview embed; anything else gets an explicit open button only.
function driveEmbed(u: string | null): string | null {
  if (!u) return null;
  try { const x = new URL(u); const m = x.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,})(\/|$)/);
    return x.protocol === "https:" && x.hostname === "drive.google.com" && m ? `https://drive.google.com/file/d/${m[1]}/preview` : null; } catch { return null; }
}

export function GalleryDialog({ target, onClose, onRetry, retryingId, canRetry, fetchPage = fetchGallery }: {
  target: GalleryTarget; onClose: () => void; onRetry?: (id: string) => Promise<unknown> | void; retryingId?: string; canRetry?: boolean;
  fetchPage?: typeof fetchGallery;
}) {
  const [filter, setFilter] = useState<GalleryFilter>(target.filter);
  const [items, setItems] = useState<GalleryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [partial, setPartial] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [big, setBig] = useState<GalleryItem | null>(null);
  const [video, setVideo] = useState<GalleryItem | null>(null);
  const reqId = useRef(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<Element | null>(null);
  const onCloseRef = useRef(onClose); onCloseRef.current = onClose;
  const bigRef = useRef<unknown>(null); bigRef.current = big || video;
  const cat = target.category;

  async function load(f: GalleryFilter, c?: string) {
    const id = ++reqId.current;
    setLoading(true); setError("");
    if (!c) { setItems([]); setCursor(null); setPartial(false); }
    try {
      const page = await fetchPage(cat, f, c);
      if (id !== reqId.current) return; // stale
      setItems(prev => c ? mergeItems(prev, page.items) : page.items);
      setCursor(page.nextCursor); setPartial(page.partial);
    } catch {
      if (id === reqId.current) setError("Could not load this gallery right now.");
    } finally { if (id === reqId.current) setLoading(false); }
  }
  const loadRef = useRef(load); loadRef.current = load;
  useEffect(() => { loadRef.current(filter); }, [filter, cat]);
  useEffect(() => () => { reqId.current++; }, []);

  useEffect(() => {
    lastFocus.current = document.activeElement;
    dialogRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const prevOverflow = document.body.style.overflow; document.body.style.overflow = "hidden";
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") { e.preventDefault(); if (bigRef.current) { setBig(null); setVideo(null); } else onCloseRef.current(); return; }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const layer = (dialogRef.current.parentElement?.querySelector<HTMLElement>("[data-layer=top]")) || dialogRef.current;
      const f = Array.from(layer.querySelectorAll<HTMLElement>("button:not([disabled]),a[href],[tabindex]:not([tabindex='-1'])"));
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); document.body.style.overflow = prevOverflow; (lastFocus.current as HTMLElement | null)?.focus?.(); };
  }, []);

  useEffect(() => {
    const root = dialogRef.current?.parentElement;
    const top = root?.querySelector<HTMLElement>("[data-layer=top]");
    (top?.querySelector<HTMLElement>("a[href],button") || (!big && !video ? null : undefined))?.focus();
  }, [big, video]);

  const tabs = filtersFor(cat);
  return (
    <div data-testid="dialog-gallery" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(20,10,20,0.55)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "4vh 12px", overflowY: "auto" }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="gallery-title"
        style={{ width: "100%", maxWidth: 920, background: CARD, border: "2px solid #000", borderRadius: 10, boxShadow: "6px 6px 0 #000", overflow: "hidden" }}>
        <header style={{ background: STRIP, borderBottom: "2px solid #000", padding: "14px 18px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <h2 id="gallery-title" style={{ margin: 0, flex: 1, fontWeight: 900, fontSize: 22, letterSpacing: -0.5 }}>{TITLE[cat]} · {FILTER_LABEL[filter]}</h2>
          <button data-autofocus data-testid="button-close-gallery" style={button("#fff", "sm")} onClick={onClose} aria-label="Close gallery">Close</button>
        </header>
        <div role="tablist" aria-label="Filter" style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "12px 18px 0" }}>
          {tabs.map(t => <button key={t} role="tab" aria-selected={t === filter} data-testid={`tab-gallery-${t}`} style={button(t === filter ? C.pink : "#fff", "sm")} onClick={() => setFilter(t)}>{FILTER_LABEL[t]}</button>)}
        </div>
        <div style={{ padding: 18 }}>
          {filter === "submitted" && <p style={{ margin: "0 0 10px", fontSize: 12.5, fontWeight: 700 }}>Includes items Google is still processing. {cat === "events" ? "Live posts are listed under Live." : "Google does not confirm public visibility for photos and videos."}</p>}
          {partial && <p data-testid="text-gallery-partial" style={{ ...chip(C.cream), display: "inline-block", margin: "0 0 10px" }}>Partial list: some sources could not be read.</p>}
          {error && <div role="alert" style={{ border: "2px solid #000", borderRadius: 8, background: "#FFC9C9", padding: 12, marginBottom: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <b style={{ flex: 1 }}>{error}</b><button style={button("#fff", "sm")} onClick={() => load(filter, cursor && items.length ? cursor : undefined)}>Try again</button></div>}
          {!loading && !error && items.length === 0 && (
            <div data-testid="text-gallery-empty" style={{ border: "2px dashed #000", borderRadius: 8, padding: "28px 16px", textAlign: "center", background: "#fff" }}>
              <b style={{ fontSize: 16 }}>Nothing here.</b>
              <div style={{ fontSize: 12.5, fontWeight: 700, opacity: 0.7, marginTop: 4 }}>No {TITLE[cat].toLowerCase()} items are {FILTER_LABEL[filter].toLowerCase()} right now.</div>
            </div>)}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))", gap: 12 }}>
            {items.map(it => {
              const retry = !!onRetry && canRetryItem(it, filter);
              return (
                <figure key={it.id} data-testid={`gallery-item-${it.id}`} style={{ margin: 0, border: "2px solid #000", borderRadius: 8, background: "#fff", overflow: "hidden", display: "flex", flexDirection: "column" }}>
                  <button disabled={!it.preview} onClick={() => setBig(it)} aria-label={it.preview ? "View larger" : "No preview available"}
                    style={{ all: "unset", cursor: it.preview ? "zoom-in" : "default", aspectRatio: "1", display: "block", background: it.preview ? "#000" : C.paper, position: "relative" }}>
                    {it.preview ? <img src={it.preview} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                      : <span style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", fontSize: 12, fontWeight: 800, opacity: 0.6 }}>{it.kind === "video" ? "Video · no preview" : "No preview"}</span>}
                    {it.kind === "video" && it.preview && <span style={{ position: "absolute", left: 6, bottom: 6, ...chip("#fff"), fontSize: 10.5 }}>Video</span>}
                  </button>
                  <figcaption style={{ padding: 8, display: "grid", gap: 6, borderTop: "2px solid #000" }}>
                    <span style={{ ...chip(STATE_BG[it.state] || "#fff"), justifySelf: "start", fontSize: 11 }}>{stateLabel(it.state, cat)}</span>
                    {it.error && <span style={{ fontSize: 11.5, fontWeight: 700 }}>{it.error}</span>}
                    {(it.openUrl || retry) && <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {it.openUrl && (it.kind === "video"
                        ? <button data-testid={`button-watch-${it.id}`} style={button("#fff", "sm")} onClick={() => setVideo(it)}>Watch</button>
                        : <a href={it.openUrl} target="_blank" rel="noopener noreferrer" style={button("#fff", "sm")}>Open</a>)}
                      {retry && <button data-testid={`button-retry-${it.id}`} style={button(C.yellow, "sm")} disabled={!canRetry} onClick={async () => { await onRetry!(it.id); load(filter); }}>{retryingId === it.id ? "Retrying..." : "Retry"}</button>}
                    </div>}
                  </figcaption>
                </figure>);
            })}
            {loading && Array.from({ length: items.length ? 4 : 8 }, (_, i) => (
              <div key={"sk" + i} aria-hidden style={{ aspectRatio: "0.8", border: "2px solid #0003", borderRadius: 8, background: C.paper, animation: "gbpPulse 1.2s ease-in-out infinite alternate" }} />))}
          </div>
          {loading && <span role="status" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>Loading</span>}
          {cursor && !loading && !error && <div style={{ textAlign: "center", marginTop: 16 }}>
            <button data-testid="button-gallery-more" style={button(C.yellow, "sm")} onClick={() => load(filter, cursor)}>Load more</button></div>}
        </div>
      </div>
      {video && (() => { const emb = driveEmbed(video.openUrl); return (
        <div data-layer="top" role="dialog" aria-modal="true" aria-label="Video" onMouseDown={e => { if (e.target === e.currentTarget) setVideo(null); }}
          style={{ position: "fixed", inset: 0, zIndex: 1001, background: "rgba(0,0,0,0.82)", display: "grid", placeItems: "center", padding: 16 }}>
          <div style={{ width: "100%", maxWidth: 820, display: "grid", gap: 10 }}>
            {emb ? <iframe title="Google Drive video preview" src={emb} allow="autoplay; fullscreen" sandbox="allow-scripts allow-same-origin allow-popups"
              style={{ width: "100%", aspectRatio: "16/9", border: "2px solid #000", borderRadius: 8, background: "#111" }} />
              : <div style={{ background: CARD, border: "2px solid #000", borderRadius: 8, padding: 18, fontWeight: 800 }}>This video can only be viewed in Google.</div>}
            {emb && <p style={{ margin: 0, color: "#fff", fontSize: 12, fontWeight: 700 }}>Google preview. If it asks you to sign in or stays blank, open it in Drive.</p>}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <a data-autofocus href={video.openUrl || undefined} target="_blank" rel="noopener noreferrer" style={button(C.yellow, "sm")}>Open video in Drive</a>
              <button style={button("#fff", "sm")} onClick={() => setVideo(null)}>Close video</button>
            </div>
          </div>
        </div>); })()}
      {big?.preview && (
        <div data-layer="top" role="dialog" aria-modal="true" aria-label="Large preview" onMouseDown={() => setBig(null)}
          style={{ position: "fixed", inset: 0, zIndex: 1001, background: "rgba(0,0,0,0.82)", display: "grid", placeItems: "center", padding: 16 }}>
          <img src={big.preview} alt="" style={{ maxWidth: "100%", maxHeight: "86dvh", border: "2px solid #000", borderRadius: 8, background: "#fff" }} />
          <button style={{ ...button("#fff", "sm"), position: "fixed", top: 14, right: 14 }} onClick={() => setBig(null)}>Close preview</button>
        </div>)}
      <style>{`@keyframes gbpPulse{from{opacity:.45}to{opacity:1}}`}</style>
    </div>
  );
}
