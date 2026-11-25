import { useEffect, useMemo, useRef, useState } from "react";
import { fmtSecs, istToday, storyRequest, type PromoEvent, type Track } from "@/lib/story-studio";
import StoryMusicLibrary, { usePlayer, WaveCrop } from "./StoryMusicLibrary";

const MAX_FILES = 15;
const isVideo = (f: File) => /^video\//.test(f.type) || /\.mov$/i.test(f.name);
const mimeOf = (f: File) => f.type || (/\.mov$/i.test(f.name) ? "video/quicktime" : "");
const sizeLabel = (n: number) => n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
const fmtDay = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }); };
type Sound = "music" | "mix" | "clip";

/**
 * Camera photos (often 15-35 MB, 8K) are shrunk in the browser to a 2400 px JPEG before upload.
 * The video is 1080x1920, so nothing visible is lost, uploads are faster and the server stays light.
 */
async function shrinkPhoto(f: File): Promise<File> {
  if (f.size < 2.5 * 1024 * 1024) return f;
  const bmp = await createImageBitmap(f, { imageOrientation: "from-image" } as ImageBitmapOptions);
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.9));
  if (!blob) throw new Error(`${f.name} could not be prepared. Try exporting it as JPG.`);
  return new File([blob], f.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
}

function videoLength(f: File): Promise<number> {
  return new Promise((resolve) => {
    const v = document.createElement("video"), url = URL.createObjectURL(f);
    const done = (d: number) => { URL.revokeObjectURL(url); resolve(d); };
    v.preload = "metadata"; v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : 10); v.onerror = () => done(10);
    v.src = url;
  });
}
/** Same length rule as the renderer: 15–30 s depending on how much footage there is. */
const promoLength = (lens: number[], photos: number) => Math.max(15, Math.min(30, 6 + (lens.reduce((n, d) => n + Math.min(d, 20), 0) + photos * 2.2) * .85));

export default function StoryPromoMaker({ onCreated }: { onCreated: (batchId: string, date: string) => void }) {
  const [events, setEvents] = useState<PromoEvent[]>([]);
  const [mode, setMode] = useState<"listed" | "custom">("listed");
  const [eventId, setEventId] = useState("");
  const [custom, setCustom] = useState({ title: "", date: istToday(), time: "", artist: "" });
  const [title, setTitle] = useState(""); const [artistName, setArtistName] = useState(""); const [time, setTime] = useState("");
  const [text, setText] = useState(""); const [direction, setDirection] = useState("");
  const [files, setFiles] = useState<File[]>([]); const [lens, setLens] = useState<number[]>([]);
  const [artist, setArtist] = useState<File | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [trackId, setTrackId] = useState("auto");
  const [start, setStart] = useState<number | null>(null);
  const [sound, setSound] = useState<Sound>("music");
  const [rights, setRights] = useState(false);
  const [showLib, setShowLib] = useState(false);
  const [busy, setBusy] = useState(""); const [err, setErr] = useState(""); const [msg, setMsg] = useState("");
  const { playing, pos, play } = usePlayer();
  // Files already uploaded in this session: a retry after an error reuses them instead of uploading again.
  const sent = useRef(new Map<File, { id: string; at: number }>());

  useEffect(() => {
    storyRequest<{ events: PromoEvent[] }>("promoEvents").then((r) => setEvents(r.events || [])).catch(() => setEvents([]));
    storyRequest<{ tracks: Track[] }>("musicList").then((r) => setTracks(r.tracks || [])).catch(() => undefined);
  }, []);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(""), 12000); return () => clearTimeout(t); }, [msg]);
  const ev = events.find((e) => e.id === eventId);
  // Picking an event autofills the editable fields.
  useEffect(() => { if (ev) { setArtistName(ev.artist); setTime(ev.time); setTitle(""); } }, [eventId]);

  const ready = tracks.filter((t) => t.state === "ready");
  const track = ready.find((t) => t.id === trackId) || null;
  useEffect(() => { setStart(track ? track.suggestedStart : null); }, [trackId, track?.id]);
  useEffect(() => { if (trackId === "none") setSound("clip"); }, [trackId]);
  const length = promoLength(lens.filter((_, i) => isVideo(files[i])), files.filter((f) => !isVideo(f)).length);

  const addFiles = async (list: FileList | null) => {
    setErr(""); setMsg("");
    const picked = Array.from(list || []);
    const problems: string[] = [], ok: File[] = [];
    setBusy("Preparing files...");
    for (const f of picked) {
      if (!/^(video\/(mp4|quicktime)|image\/(jpeg|png))$/.test(mimeOf(f))) { problems.push(`${f.name}: use MP4, MOV, JPG or PNG`); continue; }
      if (isVideo(f)) { if (f.size > 180 * 1024 * 1024) problems.push(`${f.name}: video is ${sizeLabel(f.size)}, the limit is 180 MB (trim or export at 1080p)`); else ok.push(f); continue; }
      try { const small = await shrinkPhoto(f); if (small.size > 12 * 1024 * 1024) problems.push(`${f.name}: photo is too large`); else ok.push(small); }
      catch (e) { problems.push((e as Error).message); }
    }
    setBusy("");
    const room = ok.slice(0, MAX_FILES - files.length);
    if (ok.length > room.length) problems.push(`Only ${MAX_FILES} files per promo; ${ok.length - room.length} were left out`);
    if (problems.length) setErr(problems.join(" · "));
    const d = await Promise.all(room.map((f) => isVideo(f) ? videoLength(f) : Promise.resolve(0)));
    setFiles((cur) => [...cur, ...room]); setLens((cur) => [...cur, ...d]);
  };
  const eventOk = mode === "listed" ? !!eventId : !!custom.date && custom.date >= istToday() && !!(custom.title.trim() || custom.artist.trim());

  async function upload(file: File) {
    const done = sent.current.get(file);
    if (done && Date.now() - done.at < 50 * 60000) return done.id;
    const r = await storyRequest<{ id: string; url: string }>("uploadStart", {
      purpose: "creative", date: istToday(), mime: mimeOf(file), size: file.size, instruction: "", rightsConfirmed: true, preserveAudio: false,
    });
    const res = await fetch(r.url, { method: "PUT", headers: { "Content-Type": mimeOf(file) }, body: file });
    if (!res.ok) throw new Error(`${file.name} did not upload. Check the connection and try again.`);
    await storyRequest("uploadFinish", { id: r.id });
    sent.current.set(file, { id: r.id, at: Date.now() });
    return r.id;
  }
  async function create() {
    setErr(""); setMsg("");
    const requestId = crypto.randomUUID();
    try {
      const ids: string[] = [];
      const all = [...files, ...(artist ? [artist] : [])];
      for (const [i, f] of files.entries()) { setBusy(`Uploading ${i + 1} of ${all.length}...`); ids.push(await upload(f)); }
      let artistId = "";
      if (artist) { setBusy(`Uploading ${all.length} of ${all.length}...`); artistId = await upload(artist); }
      setBusy("Making the promo...");
      const body: Record<string, unknown> = { ids, ...(artistId ? { artistId } : {}), requestId, direction: direction.trim(), text: text.trim(),
        trackId: trackId, sound, ...(track && start != null ? { musicStart: start } : {}) };
      if (mode === "listed") Object.assign(body, { eventId, title: title.trim(), artist: artistName.trim(), time: time.trim() });
      else body.custom = { ...custom, title: custom.title.trim() || title.trim(), artist: custom.artist.trim(), time: custom.time.trim(), text: text.trim() };
      let out: { batchId: string; date: string } | null = null;
      for (let i = 0; i < 3 && !out; i++) {
        try { out = await storyRequest<{ batchId: string; date: string }>("createPromo", body); }
        catch (e) { if (i === 2 || !/network/i.test((e as Error).message)) throw e; }
      }
      sent.current.clear();
      setFiles([]); setLens([]); setArtist(null); setText(""); setDirection(""); setRights(false); setTitle("");
      setMsg("Promo received. It is shown above while it builds (about 2 minutes), then goes to review.");
      if (out) onCreated(out.batchId, out.date || istToday());
    } catch (e) {
      const kept = sent.current.size;
      setErr((e as Error).message + (kept ? ` (${kept} file${kept > 1 ? "s" : ""} already uploaded will not be sent again.)` : ""));
    }
    finally { setBusy(""); }
  }

  const blocker = !eventOk ? (mode === "listed" ? "choose the event in step 1" : "give the custom event a title or artist and a date from today")
    : !files.length ? "add clips or photos in step 2" : !rights ? "tick the permission box" : "";
  const soundOpts: [Sound, string][] = [["music", "Music only"], ["mix", "Music + clip sound low"], ["clip", "Clip sound only"]];
  return (
    <section className="ss-box ss-upl" data-testid="panel-promo-maker">
      <div className="ss-upl-head"><strong>Promo video maker</strong><span className="ss-chip ss-chip-y">15–30 s · 9:16</span></div>

      <div className="ss-promo-step"><b>1 · Event</b>
        <div className="ss-tabs" role="tablist">
          <button role="tab" className="ss-tab" aria-selected={mode === "listed"} onClick={() => setMode("listed")} data-testid="tab-promo-listed">Listed event</button>
          <button role="tab" className="ss-tab" aria-selected={mode === "custom"} onClick={() => setMode("custom")} data-testid="tab-promo-custom">Custom event</button>
        </div>
        {mode === "listed" ? (
          <>
            <select className="ss-in" value={eventId} onChange={(e) => setEventId(e.target.value)} data-testid="select-promo-event">
              <option value="">{events.length ? "Choose an event" : "No upcoming listed events"}</option>
              {events.map((e) => <option key={e.id} value={e.id}>{fmtDay(e.date)} · {e.title}</option>)}
            </select>
            {ev && (
              <div className="ss-row">
                <label className="ss-lbl" style={{ flex: 1, minWidth: 140 }}>Artist<input className="ss-in" value={artistName} maxLength={40} onChange={(e) => setArtistName(e.target.value)} data-testid="input-promo-artist" /></label>
                <label className="ss-lbl" style={{ width: 120 }}>Time<input className="ss-in" value={time} maxLength={16} onChange={(e) => setTime(e.target.value)} data-testid="input-promo-time" /></label>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="ss-row">
              <label className="ss-lbl" style={{ flex: 1, minWidth: 160 }}>Title<input className="ss-in" value={custom.title} maxLength={40} onChange={(e) => setCustom({ ...custom, title: e.target.value })} data-testid="input-custom-title" /></label>
              <label className="ss-lbl" style={{ flex: 1, minWidth: 140 }}>Artist<input className="ss-in" value={custom.artist} maxLength={40} onChange={(e) => setCustom({ ...custom, artist: e.target.value })} data-testid="input-custom-artist" /></label>
            </div>
            <div className="ss-row">
              <label className="ss-lbl">Date<input className="ss-in" type="date" min={istToday()} value={custom.date} onChange={(e) => setCustom({ ...custom, date: e.target.value })} data-testid="input-custom-date" /></label>
              <label className="ss-lbl" style={{ width: 120 }}>Time<input className="ss-in" placeholder="9 PM" value={custom.time} maxLength={16} onChange={(e) => setCustom({ ...custom, time: e.target.value })} data-testid="input-custom-time" /></label>
            </div>
            <div className="ss-meta">Used for this video only. It is not added to hodclub.in.</div>
          </>
        )}
      </div>

      <div className="ss-promo-step"><b>2 · Footage</b>
        <label className="ss-file" data-testid="label-promo-files">
          <input type="file" multiple accept="video/mp4,video/quicktime,.mov,image/jpeg,image/png" disabled={!!busy || files.length >= MAX_FILES} onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} data-testid="input-promo-files" />
          <span>{files.length ? `Add more clips or photos (${files.length}/${MAX_FILES})` : `Raw clips and photos, up to ${MAX_FILES} (MP4 / MOV / JPG / PNG)`}</span>
        </label>
        {files.length > 0 && (
          <ul className="ss-flist">{files.map((f, i) => (
            <li key={i}><span className="ss-chip">{isVideo(f) ? `Video ${lens[i] ? fmtSecs(lens[i]) : ""}` : "Photo"}</span><span className="nm">{f.name}</span><small>{sizeLabel(f.size)}</small>
              <button className="ss-btn sm" disabled={!!busy} onClick={() => { setFiles(files.filter((_, j) => j !== i)); setLens(lens.filter((_, j) => j !== i)); }} aria-label={`Remove ${f.name}`}>Remove</button></li>))}
          </ul>
        )}
        <label className="ss-file ss-file-sm" data-testid="label-promo-artist">
          <input type="file" accept="image/jpeg,image/png" disabled={!!busy} onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; try { setArtist(await shrinkPhoto(f)); } catch (x) { setErr((x as Error).message); } }} data-testid="input-promo-artist-photo" />
          <span>{artist ? `Artist photo: ${artist.name}` : mode === "listed" && ev?.hasPoster ? "Artist photo (optional, else the event poster is used)" : "Artist photo (optional)"}</span>
        </label>
        {artist && <button className="ss-btn sm" style={{ alignSelf: "flex-start" }} onClick={() => setArtist(null)}>Remove artist photo</button>}
        {files.length > 0 && <div className="ss-meta">This footage makes about a {Math.round(length)}-second promo.</div>}
      </div>

      <div className="ss-promo-step"><b>3 · Words</b>
        {mode === "listed" && <input className="ss-in" placeholder="Title (optional, auto-written from the event)" value={title} maxLength={40} onChange={(e) => setTitle(e.target.value)} data-testid="input-promo-title" />}
        <textarea className="ss-in" rows={2} maxLength={200} placeholder="Your lines (optional, one per line, used exactly). Leave empty for bold auto lines." value={text} onChange={(e) => setText(e.target.value)} data-testid="input-promo-text" />
        <textarea className="ss-in" rows={2} maxLength={400} placeholder="Direction (optional): e.g. use a techno track, keep it fast" value={direction} onChange={(e) => setDirection(e.target.value)} data-testid="input-promo-direction" />
      </div>

      <div className="ss-promo-step"><b>4 · Music</b>
        <select className="ss-in" value={trackId} onChange={(e) => setTrackId(e.target.value)} data-testid="select-promo-track">
          <option value="auto">Auto-pick ({ready.length ? "from your direction or a fresh track" : "library empty"})</option>
          <option value="none">No music</option>
          {ready.map((t) => <option key={t.id} value={t.id}>{t.name}{t.moods.length ? ` · ${t.moods.join(", ")}` : ""}{t.safeForAds ? " · ads-safe" : ""}</option>)}
        </select>
        {track && start != null && (
          <>
            <WaveCrop track={track} start={start} length={length} onChange={setStart} playPos={playing === track.id ? pos : undefined} />
            <div className="ss-row">
              <button className="ss-btn sm dark" onClick={() => play(track.id, start, start + length).catch((e) => setErr((e as Error).message))} data-testid="button-preview-crop">{playing === track.id ? "Stop" : "Play this part"}</button>
              <span className="ss-meta">From {fmtSecs(start)} to {fmtSecs(start + Math.min(length, track.duration))} · starts 4 beats before the drop by default · drag to move · fades in and out</span>
              <button className="ss-btn sm" onClick={() => setStart(track.suggestedStart)}>Reset to drop</button>
            </div>
          </>
        )}
        <div className="ss-row" role="radiogroup" aria-label="Sound">
          {soundOpts.map(([v, l]) => <button key={v} role="radio" aria-checked={sound === v} className="ss-tab" aria-selected={sound === v} disabled={v !== "clip" && trackId === "none"} onClick={() => setSound(v)} data-testid={`radio-sound-${v}`}>{l}</button>)}
        </div>
        <button className="ss-btn sm" style={{ alignSelf: "flex-start" }} onClick={() => setShowLib(!showLib)} data-testid="button-toggle-library">{showLib ? "Hide music library" : "Open music library"}</button>
        {showLib && <StoryMusicLibrary onChanged={setTracks} />}
      </div>

      <label className="ss-check"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} data-testid="check-promo-rights" />HOD has permission to use these clips and photos.</label>
      <div className="ss-meta">Every promo downloads both with music and without music once approved.</div>
      {err && <div className="ss-err" data-testid="text-promo-error"><span>{err}</span></div>}
      {msg && !files.length && <div className="ss-ok" data-testid="text-promo-status">{msg}</div>}
      {busy && <div className="ss-ok" role="status" data-testid="text-promo-busy"><b>{busy}</b> Keep this page open until the promo appears above.</div>}
      {!busy && blocker && <div className="ss-meta" data-testid="text-promo-blocker">To make the promo: {blocker}</div>}
      <div className="ss-row"><button className="ss-btn pink" disabled={!!busy || !!blocker} onClick={create} data-testid="button-create-promo">{busy || "Make promo video"}</button></div>
    </section>
  );
}
