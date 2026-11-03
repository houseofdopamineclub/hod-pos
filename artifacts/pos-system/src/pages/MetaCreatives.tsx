import { useRef, useState } from "react";
import { getDownloadURL, ref as storageRef } from "firebase/storage";
import { storage } from "@/lib/firebase";
import { uploadMetaReel as uploadEventReel } from "@/lib/meta-ads";
import { uploadCarouselImage, type EventOptions } from "@/lib/meta-ads";
import { C, button, chip, shadow } from "./meta-ui";
import { REEL_UPLOADS_MAX, syncLegacy } from "./meta-options";

// Uploaded reels (many, each switchable) and carousel cards for one event.

const sm = button("#fff", "sm");

async function previewUrl(storagePath: string, url?: string) {
  return url || getDownloadURL(storageRef(storage, storagePath));
}

function Preview({ kind, src, onClose }: { kind: "video" | "image"; src: string; onClose: () => void }) {
  return (
    <div style={{ marginTop: 8, border: "2px solid #000", borderRadius: 8, padding: 8, background: "#fff", boxShadow: shadow(2) }}>
      {kind === "video"
        ? <video src={src} controls playsInline style={{ width: "100%", maxHeight: 360, borderRadius: 6, background: "#222" }} />
        : <img src={src} alt="" style={{ width: "100%", maxHeight: 360, objectFit: "contain", borderRadius: 6 }} />}
      <button type="button" style={{ ...sm, marginTop: 6 }} onClick={onClose}>Close preview</button>
    </div>
  );
}

export function ReelUploads({ options, onCommit, driveSelected = false }: { options: EventOptions; onCommit: (o: EventOptions) => void; driveSelected?: boolean }) {
  const controller = useRef<AbortController | null>(null);
  const latestOptions = useRef(options);
  latestOptions.current = options;
  const [notice, setNotice] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const list = options.reelUploads;
  const room = Math.max(0, REEL_UPLOADS_MAX - list.length - (driveSelected ? 1 : 0));

  async function pick(files: FileList | null) {
    if (!files?.length || controller.current) return;
    const batch = new AbortController();
    controller.current = batch;
    setNotice(""); setErrors([]);
    setStatus("Starting upload…");
    const chosen = Array.from(files);
    const errs: string[] = [];
    if (chosen.length > room) errs.push(`Only ${room} more reel${room === 1 ? "" : "s"} allowed (max ${REEL_UPLOADS_MAX}). Extra files skipped.`);
    for (const [i, file] of chosen.slice(0, Math.max(0, room)).entries()) {
      if (batch.signal.aborted) break;
      try {
        setStatus(`Starting reel ${i + 1}…`);
        const reel = await uploadEventReel(file, n => setStatus(`Uploading ${i + 1} of ${Math.min(chosen.length, room)}: ${Math.round(n)}%`), batch.signal);
        const next = syncLegacy({ ...latestOptions.current, enableReels: true,
          reelUploads: [...latestOptions.current.reelUploads, { storagePath: reel.storagePath, name: reel.name || file.name, url: reel.url, enabled: true }] });
        latestOptions.current = next;
        onCommit(next);
      } catch (err: any) {
        if (batch.signal.aborted) break;
        const code = String(err?.message || "");
        errs.push(`${file.name}: ${code || "Upload failed. Check your connection and retry."}`);
      }
    }
    if (batch.signal.aborted) setNotice("Upload cancelled. Completed reels kept; remaining files not uploaded.");
    controller.current = null;
    setErrors(errs); setStatus("");
    if (fileRef.current) fileRef.current.value = "";
  }

  const update = (i: number, patch: Partial<EventOptions["reelUploads"][number]> | null) => {
    const reelUploads = patch === null ? list.filter((_, j) => j !== i) : list.map((r, j) => (j === i ? { ...r, ...patch } : r));
    onCommit(syncLegacy({ ...options, reelUploads }));
  };
  async function show(i: number) {
    try { setPreview(await previewUrl(list[i].storagePath, list[i].url)); }
    catch { setErrors(["Couldn't load that reel for preview."]); }
  }

  return (
    <div style={{ display: "grid", gap: 6 }}>
      <input ref={fileRef} type="file" accept="video/mp4,video/quicktime,.mp4,.mov" multiple hidden onChange={ev => pick(ev.target.files)} data-testid="input-reel-files" />
      {list.map((r, i) => (
        <div key={r.storagePath} style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", opacity: r.enabled ? 1 : 0.55 }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer", flex: "1 1 160px", minWidth: 0 }}>
            <input type="checkbox" checked={r.enabled} onChange={ev => update(i, { enabled: ev.target.checked })} style={{ width: 18, height: 18, accentColor: "#000" }} data-testid={`toggle-reel-${i}`} />
            <span style={{ ...chip("#fff"), fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>{r.name}</span>
          </label>
          <button type="button" style={sm} onClick={() => show(i)} data-testid={`button-preview-reel-${i}`}>Preview</button>
          <button type="button" style={sm} disabled={!!status} onClick={() => update(i, null)} data-testid={`button-remove-reel-${i}`}>Remove</button>
        </div>
      ))}
      <button type="button" style={{ ...button(C.yellow, "sm"), justifyContent: "center" }} disabled={!!status || room <= 0}
        onClick={() => fileRef.current?.click()} data-testid="button-upload-reels">
        {status || (room <= 0 ? `Reel limit reached (${REEL_UPLOADS_MAX})` : "Upload reels — original quality")}
      </button>
      {!!status && <button type="button" style={sm} onClick={() => {
        controller.current?.abort();
        setStatus("Cancelling upload…");
      }}>Cancel upload</button>}
      {notice && <div role="status" style={{ fontSize: 12 }}>{notice}</div>}
      <div style={{ fontSize: 11 }}>Up to 6 reels per event including Drive. MP4 or MOV, up to 4 GB each. Original quality; Meta validates codecs and placement eligibility. Some MOV files may not preview in this browser.</div>
      {errors.map((m, i) => <div key={i} role="alert" style={{ fontSize: 12, fontWeight: 800, color: C.red }}>{m}</div>)}
      {preview && <Preview kind="video" src={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

export function CarouselCards({ options, onCommit }: { options: EventOptions; onCommit: (o: EventOptions) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const cards = options.carouselCards;
  const room = 10 - cards.length;

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    const chosen = Array.from(files);
    const errs: string[] = [];
    if (chosen.length > room) errs.push(`Only ${room} more card${room === 1 ? "" : "s"} allowed (max 10). Extra files skipped.`);
    let next = options;
    for (const [i, file] of chosen.slice(0, Math.max(0, room)).entries()) {
      setStatus(`Uploading card ${i + 1} of ${Math.min(chosen.length, room)}…`);
      try {
        const img = await uploadCarouselImage(file);
        next = { ...next, enableCarousel: true, carouselCards: [...next.carouselCards, img] };
        onCommit(next);
      } catch (err: any) { errs.push(`${file.name}: ${err?.message || "upload failed."}`); }
    }
    setErrors(errs); setStatus("");
    if (fileRef.current) fileRef.current.value = "";
  }
  const move = (i: number, d: -1 | 1) => {
    const list = [...cards];
    [list[i], list[i + d]] = [list[i + d], list[i]];
    onCommit({ ...options, carouselCards: list });
  };

  return (
    <div style={{ display: "grid", gap: 8 }}>
      <input ref={fileRef} type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" multiple hidden onChange={ev => pick(ev.target.files)} data-testid="input-carousel-files" />
      {cards.length > 0 && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {cards.map((c, i) => (
            <div key={c.storagePath} style={{ width: 96, border: "2px solid #000", borderRadius: 8, background: "#fff", padding: 4, boxShadow: shadow(2) }}>
              <button type="button" onClick={() => setPreview(c.url)} style={{ padding: 0, border: 0, background: "none", cursor: "zoom-in", display: "block", width: "100%" }} data-testid={`button-preview-card-${i}`}>
                <img src={c.url} alt={c.name} style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: 4, display: "block" }} />
              </button>
              <div style={{ fontSize: 10, fontWeight: 900, textAlign: "center", margin: "3px 0" }}>CARD {i + 1}</div>
              <div style={{ display: "flex", gap: 2, justifyContent: "space-between" }}>
                <button type="button" aria-label="Move left" style={{ ...sm, padding: "2px 6px" }} disabled={i === 0} onClick={() => move(i, -1)}>&lt;</button>
                <button type="button" aria-label="Remove card" style={{ ...sm, padding: "2px 6px" }} onClick={() => onCommit({ ...options, carouselCards: cards.filter((_, j) => j !== i) })} data-testid={`button-remove-card-${i}`}>x</button>
                <button type="button" aria-label="Move right" style={{ ...sm, padding: "2px 6px" }} disabled={i === cards.length - 1} onClick={() => move(i, 1)}>&gt;</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <button type="button" style={{ ...button(C.yellow, "sm"), justifyContent: "center" }} disabled={!!status || room <= 0}
        onClick={() => fileRef.current?.click()} data-testid="button-upload-carousel">
        {status || (room <= 0 ? "Card limit reached (10)" : "Add cards (JPG/PNG, 30 MB each)")}
      </button>
      <div style={{ fontSize: 11, fontWeight: 700 }}>{cards.length}/10 cards · needs at least 2</div>
      {errors.map((m, i) => <div key={i} role="alert" style={{ fontSize: 12, fontWeight: 800, color: C.red }}>{m}</div>)}
      {preview && <Preview kind="image" src={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
