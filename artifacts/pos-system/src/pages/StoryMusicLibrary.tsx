import { useEffect, useMemo, useRef, useState } from "react";
import { fmtSecs, storyRequest, type Track } from "@/lib/story-studio";

const AUDIO_TYPES = /^(audio\/(mpeg|mp3|mp4|x-m4a|m4a|aac|wav|x-wav|wave|vnd\.wave))$/;
const mimeOf = (f: File) => f.type || (/\.mp3$/i.test(f.name) ? "audio/mpeg" : /\.m4a$/i.test(f.name) ? "audio/mp4" : /\.wav$/i.test(f.name) ? "audio/wav" : "");

// One shared player so only one track plays at a time.
const player = typeof Audio !== "undefined" ? new Audio() : null;
const urlCache = new Map<string, { url: string; at: number }>();
async function trackUrl(id: string) {
  const hit = urlCache.get(id);
  if (hit && Date.now() - hit.at < 25 * 60000) return hit.url;
  const r = await storyRequest<{ url: string }>("musicPlay", { id });
  urlCache.set(id, { url: r.url, at: Date.now() });
  return r.url;
}
export function usePlayer() {
  const [playing, setPlaying] = useState("");
  const [pos, setPos] = useState(0);
  useEffect(() => {
    if (!player) return;
    const t = () => setPos(player.currentTime); const e = () => setPlaying("");
    player.addEventListener("timeupdate", t); player.addEventListener("ended", e); player.addEventListener("pause", e);
    return () => { player.removeEventListener("timeupdate", t); player.removeEventListener("ended", e); player.removeEventListener("pause", e); player.pause(); };
  }, []);
  const play = async (id: string, from = 0, until = 0) => {
    if (!player) return;
    if (playing === id) { player.pause(); return; }
    player.src = await trackUrl(id); player.currentTime = from;
    await player.play(); setPlaying(id);
    if (until > from) {
      const stop = () => { if (player.currentTime >= until) { player.pause(); player.removeEventListener("timeupdate", stop); } };
      player.addEventListener("timeupdate", stop);
    }
  };
  return { playing, pos, play };
}

/** Waveform with a draggable crop window; the start snaps to the beat grid. */
export function WaveCrop({ track, start, length, onChange, playPos }: { track: Track; start: number; length: number; onChange: (s: number) => void; playPos?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const dur = Math.max(1, track.duration), win = Math.min(length, dur);
  const snap = (s: number) => {
    const beat = 60 / (track.bpm || 124), k = Math.round((s - track.firstBeat) / beat);
    return Math.max(0, Math.min(dur - win, +(track.firstBeat + k * beat).toFixed(2)));
  };
  const drag = (e: React.PointerEvent) => {
    const el = ref.current; if (!el) return;
    el.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const at = (x: number) => onChange(snap(((x - rect.left) / rect.width) * dur - win / 2));
    at(e.clientX);
    const move = (ev: PointerEvent) => at(ev.clientX);
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up);
  };
  const key = (e: React.KeyboardEvent) => {
    const beat = 60 / (track.bpm || 124);
    if (e.key === "ArrowLeft") { e.preventDefault(); onChange(snap(start - 4 * beat)); }
    if (e.key === "ArrowRight") { e.preventDefault(); onChange(snap(start + 4 * beat)); }
  };
  return (
    <div className="ss-wave" ref={ref} onPointerDown={drag} onKeyDown={key} tabIndex={0} role="slider" aria-label="Music start" aria-valuemin={0} aria-valuemax={Math.round(dur)} aria-valuenow={Math.round(start)} data-testid={`wave-${track.id}`}>
      <div className="bars">{track.peaks.map((p, i) => <span key={i} style={{ height: `${Math.max(4, p)}%` }} />)}</div>
      <div className="win" style={{ left: `${(start / dur) * 100}%`, width: `${(win / dur) * 100}%` }}><span className="fade l" /><span className="fade r" /></div>
      <div className="drop" style={{ left: `${(track.drop / dur) * 100}%` }} title="Drop" />
      {playPos != null && playPos > 0 && <div className="head" style={{ left: `${(playPos / dur) * 100}%` }} />}
    </div>
  );
}

export default function StoryMusicLibrary({ onChanged }: { onChanged?: (tracks: Track[]) => void }) {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [moodsList, setMoodsList] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(""); const [err, setErr] = useState(""); const [msg, setMsg] = useState("");
  const [q, setQ] = useState(""); const [mood, setMood] = useState("");
  const [editing, setEditing] = useState<string>("");
  const [confirmDel, setConfirmDel] = useState("");
  const { playing, pos, play } = usePlayer();

  const load = async () => {
    const r = await storyRequest<{ tracks: Track[]; moods: string[] }>("musicList");
    setTracks(r.tracks); setMoodsList(r.moods || []); onChanged?.(r.tracks);
  };
  useEffect(() => { load().catch((e) => setErr((e as Error).message)); }, []);
  const set = (t: Track) => setTracks((cur) => { const next = (cur || []).map((x) => x.id === t.id ? t : x); onChanged?.(next); return next; });

  const addFiles = (list: FileList | null) => {
    setErr(""); setMsg("");
    const picked = Array.from(list || []);
    const bad = picked.filter((f) => !AUDIO_TYPES.test(mimeOf(f)) || f.size > 60 * 1024 * 1024);
    if (bad.length) setErr(`${bad.map((f) => f.name).join(", ")}: use MP3, M4A or WAV below 60 MB.`);
    setFiles((cur) => [...cur, ...picked.filter((f) => !bad.includes(f))].slice(0, 20));
  };
  async function upload() {
    setErr(""); setMsg("");
    let done = 0; const failed: string[] = [];
    for (const [i, f] of files.entries()) {
      setBusy(`Uploading ${i + 1} of ${files.length}...`);
      try {
        const r = await storyRequest<{ id: string; url: string }>("musicStart", { name: f.name, mime: mimeOf(f), size: f.size, rightsConfirmed: true });
        const res = await fetch(r.url, { method: "PUT", headers: { "Content-Type": mimeOf(f) }, body: f });
        if (!res.ok) throw new Error("upload failed");
        setBusy(`Analysing ${i + 1} of ${files.length} (tempo, drop, waveform)...`);
        await storyRequest("musicFinish", { id: r.id });
        done++;
      } catch (e) { failed.push(`${f.name}: ${(e as Error).message}`); }
    }
    setBusy(""); setFiles([]); setRights(false);
    await load().catch(() => undefined);
    if (failed.length) setErr(failed.join(" · "));
    if (done) setMsg(`${done} track${done === 1 ? "" : "s"} added.`);
  }

  const shown = useMemo(() => (tracks || []).filter((t) =>
    (!q || t.name.toLowerCase().includes(q.toLowerCase())) && (!mood || (mood === "ads" ? t.safeForAds : t.moods.includes(mood)))), [tracks, q, mood]);

  return (
    <section className="ss-box ss-upl" data-testid="panel-music">
      <div className="ss-upl-head"><strong>Music library</strong><span className="ss-chip ss-chip-y">{tracks?.length ?? 0} tracks</span></div>
      <label className="ss-file" data-testid="label-music-file">
        <input type="file" multiple accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,.mp3,.m4a,.wav" disabled={!!busy} onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} data-testid="input-music-file" />
        <span>{files.length ? `${files.length} file${files.length === 1 ? "" : "s"} chosen · add more` : "Add music (MP3 / M4A / WAV, several at once)"}</span>
      </label>
      {files.length > 0 && (
        <>
          <ul className="ss-flist">{files.map((f, i) => <li key={i}><span className="nm">{f.name}</span><small>{(f.size / 1024 / 1024).toFixed(1)} MB</small><button className="ss-btn sm" disabled={!!busy} onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button></li>)}</ul>
          <label className="ss-check"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} data-testid="check-music-rights" />HOD is responsible for using {files.length === 1 ? "this track" : "these tracks"}.</label>
          <div className="ss-row"><button className="ss-btn pink" disabled={!rights || !!busy} onClick={upload} data-testid="button-music-upload">{busy || `Upload ${files.length} track${files.length === 1 ? "" : "s"}`}</button></div>
        </>
      )}
      {busy && !files.length && <div className="ss-meta">{busy}</div>}
      {err && <div className="ss-err"><span>{err}</span></div>}
      {msg && <div className="ss-ok">{msg}</div>}
      {tracks && tracks.length > 0 && (
        <div className="ss-row">
          <input className="ss-in" style={{ flex: 1, minWidth: 160 }} placeholder="Search tracks" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-music-search" />
          <select className="ss-in" value={mood} onChange={(e) => setMood(e.target.value)} data-testid="select-music-mood">
            <option value="">All moods</option><option value="ads">Safe for ads</option>
            {moodsList.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
      )}
      {tracks === null ? <div className="ss-meta">Loading...</div> : tracks.length === 0 ? <div className="ss-meta">No music yet. Upload your own downloaded tracks above.</div> : (
        <div className="ss-tracks">
          {shown.map((t) => (
            <div key={t.id} className="ss-track" data-testid={`row-track-${t.id}`}>
              <div className="ss-row" style={{ justifyContent: "space-between" }}>
                <div className="ss-row" style={{ flex: 1, minWidth: 0 }}>
                  <button className="ss-btn sm dark" disabled={t.state !== "ready"} onClick={() => play(t.id, t.suggestedStart).catch((e) => setErr((e as Error).message))} aria-label={playing === t.id ? "Pause" : "Play"} data-testid={`button-play-${t.id}`}>{playing === t.id ? "Pause" : "Play"}</button>
                  <span className="nm" style={{ fontWeight: 900 }}>{t.name}</span>
                </div>
                <small className="ss-meta">{t.state === "ready" ? `${fmtSecs(t.duration)} · ${Math.round(t.bpm)} BPM · drop ${fmtSecs(t.drop)}` : t.state === "failed" ? t.error || "Could not analyse" : "Uploading..."}</small>
              </div>
              {t.state === "ready" && <div className="ss-mini-wave">{t.peaks.filter((_, i) => i % 4 === 0).map((p, i) => <span key={i} style={{ height: `${Math.max(6, p)}%`, background: playing === t.id && (i * 4 / 400) * t.duration <= pos ? "var(--pink)" : undefined }} />)}</div>}
              <div className="ss-row">
                {t.moods.map((m) => <span key={m} className="ss-chip">{m}</span>)}
                {t.safeForAds && <span className="ss-chip st-approved">Safe for ads</span>}
                <span style={{ flex: 1 }} />
                <button className="ss-btn sm" onClick={() => setEditing(editing === t.id ? "" : t.id)} data-testid={`button-edit-track-${t.id}`}>Edit</button>
                {confirmDel === t.id
                  ? <><button className="ss-btn bad sm" onClick={async () => { try { await storyRequest("musicDelete", { id: t.id }); setConfirmDel(""); await load(); } catch (e) { setErr((e as Error).message); } }} data-testid={`button-confirm-delete-${t.id}`}>Delete track</button><button className="ss-btn sm" onClick={() => setConfirmDel("")}>Keep</button></>
                  : <button className="ss-btn sm" onClick={() => setConfirmDel(t.id)} data-testid={`button-delete-track-${t.id}`}>Delete</button>}
              </div>
              {editing === t.id && <TrackEditor track={t} moods={moodsList} onSaved={(x) => { set(x); setEditing(""); }} onError={setErr} />}
            </div>
          ))}
          {!shown.length && <div className="ss-meta">No tracks match.</div>}
        </div>
      )}
    </section>
  );
}

function TrackEditor({ track, moods, onSaved, onError }: { track: Track; moods: string[]; onSaved: (t: Track) => void; onError: (s: string) => void }) {
  const [name, setName] = useState(track.name);
  const [picked, setPicked] = useState<string[]>(track.moods);
  const [ads, setAds] = useState(track.safeForAds);
  const [busy, setBusy] = useState(false);
  const toggle = (m: string) => setPicked(picked.includes(m) ? picked.filter((x) => x !== m) : [...picked, m].slice(0, 5));
  return (
    <div className="ss-box" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8, boxShadow: "none" }}>
      <label className="ss-lbl">Name<input className="ss-in" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} data-testid={`input-track-name-${track.id}`} /></label>
      <div className="ss-row">{moods.map((m) => <button key={m} type="button" className="ss-tab" aria-selected={picked.includes(m)} onClick={() => toggle(m)}>{m}</button>)}</div>
      <label className="ss-check"><input type="checkbox" checked={ads} onChange={(e) => setAds(e.target.checked)} data-testid={`check-track-ads-${track.id}`} />Safe for ads (label shown on promo downloads)</label>
      <div className="ss-row"><button className="ss-btn pink sm" disabled={busy || !name.trim()} onClick={async () => {
        setBusy(true);
        try { const r = await storyRequest<{ track: Track }>("musicUpdate", { id: track.id, name: name.trim(), moods: picked, safeForAds: ads }); onSaved(r.track); }
        catch (e) { onError((e as Error).message); } finally { setBusy(false); }
      }} data-testid={`button-save-track-${track.id}`}>{busy ? "Saving..." : "Save"}</button></div>
    </div>
  );
}
