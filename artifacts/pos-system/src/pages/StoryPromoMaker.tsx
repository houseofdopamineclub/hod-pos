import { useEffect, useRef, useState } from "react";
import { fmtSecs, istToday, storyRequest, type AiSpend, type PromoChat, type PromoEvent, type Track } from "@/lib/story-studio";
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

/** Small JPEG (base64, no prefix) so the Promo Bot can see what each attachment shows. */
async function thumbOf(f: File): Promise<string> {
  try {
    let src: CanvasImageSource, w: number, h: number, cleanup = () => {};
    if (isVideo(f)) {
      const v = document.createElement("video"), url = URL.createObjectURL(f);
      v.muted = true; v.preload = "auto"; v.src = url;
      await new Promise<void>((ok, bad) => { v.onloadeddata = () => ok(); v.onerror = () => bad(new Error("video")); setTimeout(() => bad(new Error("timeout")), 8000); });
      v.currentTime = Math.min(1.5, (v.duration || 2) / 2);
      await new Promise<void>((ok) => { v.onseeked = () => ok(); setTimeout(ok, 3000); });
      src = v; w = v.videoWidth; h = v.videoHeight; cleanup = () => URL.revokeObjectURL(url);
    } else { const b = await createImageBitmap(f); src = b; w = b.width; h = b.height; cleanup = () => b.close(); }
    const k = Math.min(1, 320 / Math.max(w, h)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height); cleanup();
    return c.toDataURL("image/jpeg", 0.7).split(",")[1] || "";
  } catch { return ""; }
}

const CHAT_KEY = "hod.promoBot.chat";
const EXAMPLES = ["Fast style, 20 seconds, start with the crowd clip, lines: For the first time in Bengaluru / 2 floors 1 night", "Cinematic, slow and classy, techno track, keep the artist card", "AI Santa DJing to open, then HOD crowd, girls, cocktails and champagne from Drive"];

export default function StoryPromoMaker({ onCreated }: { onCreated: (batchId: string, date: string) => void }) {
  const [events, setEvents] = useState<PromoEvent[]>([]);
  const [mode, setMode] = useState<"listed" | "custom">("listed");
  const [eventId, setEventId] = useState("");
  const [custom, setCustom] = useState({ title: "", date: istToday(), time: "", artist: "" });
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [files, setFiles] = useState<File[]>([]); const [lens, setLens] = useState<number[]>([]);
  const [artist, setArtist] = useState<File | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [trackId, setTrackId] = useState("auto");
  const [start, setStart] = useState<number | null>(null);
  const [sound, setSound] = useState<Sound>("music");
  const [rights, setRights] = useState(false);
  const [artistConsent, setArtistConsent] = useState(false);
  const [hostLook, setHostLook] = useState("");
  const [ai, setAi] = useState<AiSpend | null>(null);
  const [capDraft, setCapDraft] = useState("");
  const [more, setMore] = useState(false);
  const [showLib, setShowLib] = useState(false);
  const [chat, setChat] = useState<PromoChat | null>(null);
  const [chatId, setChatId] = useState(() => localStorage.getItem(CHAT_KEY) || crypto.randomUUID());
  const [busy, setBusy] = useState(""); const [err, setErr] = useState("");
  const { playing, pos, play } = usePlayer();
  // Files uploaded in this chat keep their id: later messages and versions reuse them.
  const sent = useRef(new Map<File, { id: string; at: number }>());
  const seen = useRef(new Set<string>());
  const thread = useRef<HTMLDivElement>(null);

  useEffect(() => {
    storyRequest<{ events: PromoEvent[] }>("promoEvents").then((r) => setEvents(r.events || [])).catch(() => setEvents([]));
    storyRequest<{ tracks: Track[] }>("musicList").then((r) => setTracks(r.tracks || [])).catch(() => undefined);
    storyRequest<{ ai: AiSpend }>("promoAiStatus").then((r) => { setAi(r.ai); setCapDraft(String(r.ai.capInr)); }).catch(() => undefined);
  }, []);
  // Re-open the last chat after a reload (the server keeps the thread and the uploaded files).
  useEffect(() => {
    localStorage.setItem(CHAT_KEY, chatId);
    storyRequest<{ chat: PromoChat }>("promoChatGet", { chatId }).then((r) => {
      const c = r.chat; setChat(c); setTitle(c.title);
      if (c.eventId) { setMode("listed"); setEventId(c.eventId); } else if (c.custom) { setMode("custom"); setCustom({ ...c.custom, time: c.custom.time || "" }); }
      setTrackId(c.settings?.trackId || "auto"); setSound((c.settings?.sound as Sound) || "music"); setRights(!!c.settings?.rights);
      setArtistConsent(!!c.settings?.artistConsent); setHostLook(c.settings?.hostLook || "");
      if (c.settings?.musicStart != null) setStart(c.settings.musicStart);
    }).catch(() => setChat(null));
  }, [chatId]);
  useEffect(() => { thread.current?.scrollTo({ top: thread.current.scrollHeight }); }, [chat?.messages.length]);
  const ev = events.find((e) => e.id === eventId);

  const ready = tracks.filter((t) => t.state === "ready");
  const track = ready.find((t) => t.id === trackId) || null;
  useEffect(() => { if (track && (start == null || start > track.duration)) setStart(track.suggestedStart); if (!track) setStart(null); }, [trackId, track?.id]);
  useEffect(() => { if (trackId === "none") setSound("clip"); }, [trackId]);
  const length = chat?.plan?.length || promoLength(lens.filter((_, i) => isVideo(files[i])), files.filter((f) => !isVideo(f)).length);
  const kept = chat?.items || [];
  const total = kept.length + files.length;

  const addFiles = async (list: FileList | null) => {
    setErr("");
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
    const room = ok.slice(0, Math.max(0, MAX_FILES - total));
    if (ok.length > room.length) problems.push(`Only ${MAX_FILES} files per promo; ${ok.length - room.length} were left out`);
    if (problems.length) setErr(problems.join(" · "));
    const d = await Promise.all(room.map((f) => isVideo(f) ? videoLength(f) : Promise.resolve(0)));
    setFiles((cur) => [...cur, ...room]); setLens((cur) => [...cur, ...d]);
  };
  async function addMusic(f: File | undefined) {
    if (!f) return;
    setErr("");
    if (!rights) { setMore(true); setErr("Tick the permission box in More settings before adding music."); return; }
    try {
      setBusy("Uploading music...");
      const r = await storyRequest<{ id: string; url: string }>("musicStart", { name: f.name, mime: mimeOf(f) || "audio/mpeg", size: f.size, rightsConfirmed: true });
      const res = await fetch(r.url, { method: "PUT", headers: { "Content-Type": mimeOf(f) || "audio/mpeg" }, body: f });
      if (!res.ok) throw new Error(`${f.name} did not upload. Check the connection and try again.`);
      setBusy("Analysing the track (tempo, drop)...");
      await storyRequest("musicFinish", { id: r.id });
      const list = await storyRequest<{ tracks: Track[] }>("musicList"); setTracks(list.tracks || []);
      setTrackId(r.id);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(""); }
  }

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

  async function send(text = prompt) {
    const message = text.trim();
    if (!message) return;
    setErr("");
    const requestId = crypto.randomUUID();
    try {
      const fresh: { id: string; name: string; video: boolean; duration: number }[] = [];
      const thumbs: { id: string; data: string }[] = [];
      const all = [...files, ...(artist ? [artist] : [])];
      for (const [i, f] of files.entries()) {
        setBusy(`Uploading ${i + 1} of ${all.length}...`);
        const id = await upload(f);
        fresh.push({ id, name: f.name, video: isVideo(f), duration: lens[i] || 0 });
        if (!seen.current.has(id)) { const data = await thumbOf(f); if (data) thumbs.push({ id, data }); }
      }
      let artistId = chat?.artist?.id || "";
      if (artist) { setBusy(`Uploading ${all.length} of ${all.length}...`); artistId = await upload(artist); }
      setBusy("Promo Bot is thinking...");
      const body: Record<string, unknown> = {
        chatId, requestId, message, title: title.trim(),
        files: [...kept.map((k) => ({ id: k.id, name: k.name, video: k.video, duration: k.duration })), ...fresh],
        ...(artistId ? { artistId, artistPhotoName: artist?.name || chat?.artist?.name || "" } : {}),
        settings: { trackId, sound, musicStart: track && start != null ? start : null, rights, artistConsent, hostLook: hostLook.trim() }, thumbs,
      };
      if (mode === "listed") { if (eventId) body.eventId = eventId; }
      else body.custom = { ...custom, title: custom.title.trim(), artist: custom.artist.trim(), time: custom.time.trim() };
      let out: { chat: PromoChat; batchId?: string; date?: string } | null = null;
      for (let i = 0; i < 3 && !out; i++) {
        try { out = await storyRequest<{ chat: PromoChat; batchId?: string; date?: string }>("promoChat", body); }
        catch (e) { if (i === 2 || !/network/i.test((e as Error).message)) throw e; }
      }
      if (!out) return;
      fresh.forEach((f) => seen.current.add(f.id));
      if (out.batchId) storyRequest<{ ai: AiSpend }>("promoAiStatus").then((r) => setAi(r.ai)).catch(() => undefined);
      setChat(out.chat); setPrompt(""); setFiles([]); setLens([]); setArtist(null); sent.current.clear();
      if (out.chat.eventId && out.chat.eventId !== eventId) { setMode("listed"); setEventId(out.chat.eventId); }
      if (out.batchId) onCreated(out.batchId, out.date || istToday());
    } catch (e) { setErr((e as Error).message + (sent.current.size ? " (Files already uploaded will not be sent again.)" : "")); }
    finally { setBusy(""); }
  }
  function newChat() {
    if (busy) return;
    setChat(null); setPrompt(""); setFiles([]); setLens([]); setArtist(null); setTitle(""); setEventId(""); setErr("");
    sent.current.clear(); seen.current.clear();
    setChatId(crypto.randomUUID());
  }
  const removeKept = (id: string) => setChat((c) => c ? { ...c, items: c.items.filter((k) => k.id !== id) } : c);

  const soundOpts: [Sound, string][] = [["music", "Music only"], ["mix", "Music + clip sound low"], ["clip", "Clip sound only"]];
  const planned = !!chat?.planShown;
  return (
    <section className="ss-box ss-upl" data-testid="panel-promo-maker">
      <div className="ss-upl-head"><strong>Promo Bot</strong><span className="ss-chip ss-chip-y">15–30 s · 9:16</span>
        {chat && <button className="ss-btn sm" style={{ marginLeft: "auto" }} disabled={!!busy} onClick={newChat} data-testid="button-promo-new">New promo</button>}</div>

      <div className="ss-row">
        <label className="ss-lbl" style={{ flex: 1, minWidth: 180 }}>Title
          <input className="ss-in" placeholder="Optional, e.g. Ashes" value={title} maxLength={40} onChange={(e) => setTitle(e.target.value)} data-testid="input-promo-title" /></label>
      </div>

      <div className="ss-promo-step"><b>Event</b>
        <div className="ss-tabs" role="tablist">
          <button role="tab" className="ss-tab" aria-selected={mode === "listed"} onClick={() => setMode("listed")} data-testid="tab-promo-listed">Listed event</button>
          <button role="tab" className="ss-tab" aria-selected={mode === "custom"} onClick={() => setMode("custom")} data-testid="tab-promo-custom">Custom event</button>
        </div>
        {mode === "listed" ? (
          <select className="ss-in" value={eventId} onChange={(e) => setEventId(e.target.value)} data-testid="select-promo-event">
            <option value="">{events.length ? "Choose, or name the event in your message" : "No upcoming listed events"}</option>
            {events.map((e) => <option key={e.id} value={e.id}>{fmtDay(e.date)} · {e.title}</option>)}
          </select>
        ) : (
          <>
            <div className="ss-row">
              <label className="ss-lbl" style={{ flex: 1, minWidth: 160 }}>Name<input className="ss-in" value={custom.title} maxLength={40} onChange={(e) => setCustom({ ...custom, title: e.target.value })} data-testid="input-custom-title" /></label>
              <label className="ss-lbl" style={{ flex: 1, minWidth: 140 }}>Artist<input className="ss-in" value={custom.artist} maxLength={40} onChange={(e) => setCustom({ ...custom, artist: e.target.value })} data-testid="input-custom-artist" /></label>
            </div>
            <div className="ss-row">
              <label className="ss-lbl">Date<input className="ss-in" type="date" min={istToday()} value={custom.date} onChange={(e) => setCustom({ ...custom, date: e.target.value })} data-testid="input-custom-date" /></label>
              <label className="ss-lbl" style={{ width: 120 }}>Time<input className="ss-in" placeholder="9 PM" value={custom.time} maxLength={16} onChange={(e) => setCustom({ ...custom, time: e.target.value })} data-testid="input-custom-time" /></label>
            </div>
            <div className="ss-meta">Used for this video only. It is not added to hodclub.in.</div>
          </>
        )}
        <div className="ss-meta">Date, time and booking details always come from the event, never from the bot.</div>
      </div>

      {chat && chat.messages.length > 0 && (
        <div className="ss-chat" ref={thread} aria-live="polite" data-testid="list-promo-chat">
          {chat.messages.map((m, i) => (
            <div key={i} className={`ss-msg ${m.role === "owner" ? "me" : "bot"}`} data-testid={`text-promo-msg-${i}`}>{m.text}</div>
          ))}
          {chat.versions.length > 0 && <div className="ss-meta">Versions made: {chat.versions.map((v) => `v${v.n}`).join(", ")} · each appears above and goes to review.</div>}
        </div>
      )}

      <div className="ss-prompt">
        <textarea className="ss-in" rows={4} maxLength={1500} disabled={!!busy}
          placeholder={chat?.versions.length ? "Ask for changes, e.g. text bigger, drop clip 3, slower" : `Tell the bot what you want. E.g. “${EXAMPLES[0]}”`}
          value={prompt} onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); }} data-testid="input-promo-prompt" />
        {(kept.length > 0 || files.length > 0 || artist || chat?.artist || track) && (
          <ul className="ss-flist">
            {kept.map((k, i) => (
              <li key={k.id}><span className="ss-chip">{i + 1} · {k.video ? `Video ${k.duration ? fmtSecs(k.duration) : ""}` : "Photo"}</span><span className="nm">{k.desc || k.name}</span>
                <button className="ss-btn sm" disabled={!!busy} onClick={() => removeKept(k.id)} aria-label={`Remove ${k.name}`}>Remove</button></li>))}
            {files.map((f, i) => (
              <li key={"n" + i}><span className="ss-chip">{kept.length + i + 1} · {isVideo(f) ? `Video ${lens[i] ? fmtSecs(lens[i]) : ""}` : "Photo"}</span><span className="nm">{f.name}</span><small>{sizeLabel(f.size)}</small>
                <button className="ss-btn sm" disabled={!!busy} onClick={() => { setFiles(files.filter((_, j) => j !== i)); setLens(lens.filter((_, j) => j !== i)); }} aria-label={`Remove ${f.name}`}>Remove</button></li>))}
            {(artist || chat?.artist) && <li><span className="ss-chip">Artist</span><span className="nm">{artist?.name || chat?.artist?.name}</span>
              {artist && <button className="ss-btn sm" disabled={!!busy} onClick={() => setArtist(null)}>Remove</button>}</li>}
            {track && <li><span className="ss-chip">Music</span><span className="nm">{track.name}</span><button className="ss-btn sm" disabled={!!busy} onClick={() => setTrackId("auto")}>Remove</button></li>}
          </ul>
        )}
        <div className="ss-row ss-attach">
          <label className="ss-btn sm" data-testid="label-promo-files">
            <input type="file" hidden multiple accept="video/mp4,video/quicktime,.mov,image/jpeg,image/png" disabled={!!busy || total >= MAX_FILES} onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} data-testid="input-promo-files" />
            + Clips / photos ({total}/{MAX_FILES})</label>
          <label className="ss-btn sm" data-testid="label-promo-artist">
            <input type="file" hidden accept="image/jpeg,image/png" disabled={!!busy} onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; try { setArtist(await shrinkPhoto(f)); } catch (x) { setErr((x as Error).message); } }} data-testid="input-promo-artist-photo" />
            + Artist photo</label>
          <label className="ss-btn sm" data-testid="label-promo-music">
            <input type="file" hidden accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,.mp3,.m4a,.wav" disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; addMusic(f); }} data-testid="input-promo-music" />
            + Music</label>
          <span style={{ flex: 1 }} />
          {planned && <button className="ss-btn sm dark" disabled={!!busy} onClick={() => send("make it")} data-testid="button-promo-make">Make it</button>}
          <button className="ss-btn pink" disabled={!!busy || !prompt.trim()} onClick={() => send()} data-testid="button-promo-send">{busy || "Send"}</button>
        </div>
        {!chat?.messages.length && <div className="ss-meta">The bot replies with a plan first (length, clip order, every line and when it shows, music, style, logo). Nothing is made until you say “make it”. Styles: Fast (quick cuts, red neon) or Cinematic (slow, handwritten neon).</div>}
        {ev?.hasPoster && !artist && !chat?.artist && <div className="ss-meta">No artist photo: the event poster is used for the artist card.</div>}
      </div>

      <div className="ss-promo-step">
        <button className="ss-more" aria-expanded={more} onClick={() => setMore(!more)} data-testid="button-promo-more">{more ? "▾" : "▸"} More settings</button>
        {more && (
          <>
            <label className="ss-lbl">Music
              <select className="ss-in" value={trackId} onChange={(e) => setTrackId(e.target.value)} data-testid="select-promo-track">
                <option value="auto">Auto-pick ({ready.length ? "from your message or a fresh track" : "library empty"})</option>
                <option value="none">No music</option>
                {ready.map((t) => <option key={t.id} value={t.id}>{t.name}{t.moods.length ? ` · ${t.moods.join(", ")}` : ""}{t.safeForAds ? " · ads-safe" : ""}</option>)}
              </select></label>
            {track && start != null && (
              <>
                <WaveCrop track={track} start={start} length={length} onChange={setStart} playPos={playing === track.id ? pos : undefined} />
                <div className="ss-row">
                  <button className="ss-btn sm dark" onClick={() => play(track.id, start, start + length).catch((e) => setErr((e as Error).message))} data-testid="button-preview-crop">{playing === track.id ? "Stop" : "Play this part"}</button>
                  <span className="ss-meta">From {fmtSecs(start)} to {fmtSecs(start + Math.min(length, track.duration))} · drag to move</span>
                  <button className="ss-btn sm" onClick={() => setStart(track.suggestedStart)}>Reset to drop</button>
                </div>
              </>
            )}
            <div className="ss-row" role="radiogroup" aria-label="Sound">
              {soundOpts.map(([v, l]) => <button key={v} role="radio" aria-checked={sound === v} className="ss-tab" aria-selected={sound === v} disabled={v !== "clip" && trackId === "none"} onClick={() => setSound(v)} data-testid={`radio-sound-${v}`}>{l}</button>)}
            </div>
            <button className="ss-btn sm" style={{ alignSelf: "flex-start" }} onClick={() => setShowLib(!showLib)} data-testid="button-toggle-library">{showLib ? "Hide music library" : "Open music library"}</button>
            {showLib && <StoryMusicLibrary onChanged={setTracks} />}
            <div className="ss-meta">The bot can also change the music when you ask in the chat. Every promo downloads both with and without music once approved.</div>
            <b style={{ marginTop: 8 }}>AI video shots</b>
            <div className="ss-meta" data-testid="text-ai-spend">{ai ? `This month: ₹${ai.spentInr} of ₹${ai.capInr} used (${ai.shots} AI shots). ` : ""}Each 8-second AI shot costs about ₹71 (₹106 for the talking host) on the HOD Google bill. AI shots are labelled “AI-generated scene” on screen.</div>
            <div className="ss-row">
              <label className="ss-lbl" style={{ width: 160 }}>Monthly AI limit (₹)
                <input className="ss-in" inputMode="numeric" value={capDraft} onChange={(e) => setCapDraft(e.target.value.replace(/[^0-9]/g, ""))} data-testid="input-ai-cap" /></label>
              <button className="ss-btn sm" style={{ alignSelf: "flex-end" }} disabled={!!busy || !capDraft || Number(capDraft) === ai?.capInr}
                onClick={() => storyRequest<{ ai: AiSpend }>("promoAiCap", { capInr: Number(capDraft) }).then((r) => { setAi(r.ai); setCapDraft(String(r.ai.capInr)); }).catch((e) => setErr((e as Error).message))} data-testid="button-save-ai-cap">Save limit</button>
            </div>
            <label className="ss-lbl">HOD host look (used for every talking-host shot)
              <input className="ss-in" maxLength={200} placeholder="Default: confident Indian woman, late twenties, sleek black outfit, gold earrings, warm smile" value={hostLook} onChange={(e) => setHostLook(e.target.value)} data-testid="input-host-look" /></label>
          </>
        )}
        <label className="ss-check"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} data-testid="check-promo-rights" />HOD has permission to use these clips, photos and music.</label>
        {(artist || chat?.artist) && <label className="ss-check"><input type="checkbox" checked={artistConsent} onChange={(e) => setArtistConsent(e.target.checked)} data-testid="check-artist-consent" />The artist approved animating their photo with AI.</label>}
      </div>

      {err && <div className="ss-err" data-testid="text-promo-error"><span>{err}</span></div>}
      {busy && <div className="ss-ok" role="status" data-testid="text-promo-busy"><b>{busy}</b> Keep this page open.</div>}
    </section>
  );
}
