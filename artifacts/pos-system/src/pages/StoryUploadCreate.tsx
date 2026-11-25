import { useEffect, useState } from "react";
import { istToday, storyRequest } from "@/lib/story-studio";

const MAX_FILES = 6;
const isVideo = (f: File) => /^video\//.test(f.type) || /\.mov$/i.test(f.name);
const mimeOf = (f: File) => f.type || (/\.mov$/i.test(f.name) ? "video/quicktime" : "");
const sizeLabel = (n: number) => n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;

export default function StoryUploadCreate({ onCreated }: { onCreated: (batchId: string, date: string) => void }) {
  const [date, setDate] = useState(istToday());
  const [events, setEvents] = useState<{ id: string; title: string; date: string }[]>([]);
  const [eventId, setEventId] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [instruction, setInstruction] = useState("");
  const [rights, setRights] = useState(false);
  const [audio, setAudio] = useState(true);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => {
    let live = true; setEventId("");
    storyRequest<{ events: { id: string; title: string; date: string }[] }>("uploadEvents", { date })
      .then((r) => { if (live) setEvents(r.events || []); })
      .catch(() => { if (live) setEvents([]); });
    return () => { live = false; };
  }, [date]);
  // A finished-upload note must not linger once the owner starts something new.
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(""), 12000); return () => clearTimeout(t); }, [msg]);

  const addFiles = (list: FileList | null) => {
    setErr(""); setMsg("");
    const picked = Array.from(list || []);
    const bad = picked.find((f) => !/^(video\/(mp4|quicktime)|image\/(jpeg|png))$/.test(mimeOf(f)));
    if (bad) setErr(`${bad.name}: use MP4, MOV, JPG or PNG.`);
    const ok = picked.filter((f) => f !== bad && (isVideo(f) ? f.size <= 180 * 1024 * 1024 : f.size <= 12 * 1024 * 1024));
    if (ok.length < picked.length - (bad ? 1 : 0)) setErr("Videos must be under 180 MB and photos under 12 MB.");
    setFiles((cur) => [...cur, ...ok].slice(0, MAX_FILES));
  };
  const multi = files.length > 1;
  const photoOnly = files.length === 1 && !isVideo(files[0]);

  async function create() {
    if (!files.length || photoOnly) return;
    setErr(""); setMsg("");
    const requestId = crypto.randomUUID();
    try {
      const ids: string[] = [];
      for (const [i, file] of files.entries()) {
        setBusy(files.length > 1 ? `Uploading ${i + 1} of ${files.length}...` : "Uploading...");
        const r = await storyRequest<{ id: string; url: string }>("uploadStart", {
          purpose: "creative", date, ...(eventId ? { eventId } : {}), mime: mimeOf(file), size: file.size,
          instruction: instruction.trim(), rightsConfirmed: true, preserveAudio: !multi && audio,
        });
        const res = await fetch(r.url, { method: "PUT", headers: { "Content-Type": mimeOf(file) }, body: file });
        if (!res.ok) throw new Error(`${file.name} did not upload. Check the connection and try again.`);
        await storyRequest("uploadFinish", { id: r.id });
        ids.push(r.id);
      }
      setBusy("Creating Story...");
      let out: { batchId: string } | null = null;
      for (let i = 0; i < 3 && !out; i++) {
        try { out = await storyRequest<{ batchId: string }>("createUploaded", { id: ids[0], ...(ids.length > 1 ? { ids: ids.slice(1) } : {}), requestId }); }
        catch (e) { if (i === 2 || !/network/i.test((e as Error).message)) throw e; }
      }
      setFiles([]); setInstruction(""); setRights(false);
      setMsg(multi ? "Files received. The collage Story is shown above while it builds." : "Upload received. The Story is shown above while it builds.");
      if (out) onCreated(out.batchId, date);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(""); }
  }

  return (
    <section className="ss-box ss-upl" data-testid="panel-upload-create">
      <div className="ss-upl-head"><strong>Upload &amp; create a Story</strong><span className="ss-chip ss-chip-y">Up to {MAX_FILES} files</span></div>
      <div className="ss-row">
        <label className="ss-lbl">Date<input className="ss-in" type="date" min={istToday()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} data-testid="input-upload-date" /></label>
        <label className="ss-lbl" style={{ flex: 1, minWidth: 180 }}>Event (optional)<select className="ss-in" value={eventId} onChange={(e) => setEventId(e.target.value)} data-testid="select-upload-event"><option value="">No specific event</option>{events.map((ev) => <option key={ev.id} value={ev.id}>{ev.title}</option>)}</select></label>
      </div>
      <label className="ss-file" data-testid="label-upload-file">
        <input type="file" multiple accept="video/mp4,video/quicktime,.mov,image/jpeg,image/png" disabled={!!busy || files.length >= MAX_FILES} onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} data-testid="input-upload-file" />
        <span>{files.length ? "Add more files" : "Choose videos or photos (MP4 / MOV / JPG / PNG)"}</span>
      </label>
      {files.length > 0 && (
        <ul className="ss-flist" data-testid="list-upload-files">
          {files.map((f, i) => (
            <li key={i}><span className="ss-chip">{isVideo(f) ? "Video" : "Photo"}</span><span className="nm">{f.name}</span><small>{sizeLabel(f.size)}</small>
              <button className="ss-btn sm" disabled={!!busy} onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`} data-testid={`button-remove-file-${i}`}>Remove</button></li>
          ))}
        </ul>
      )}
      {multi && <div className="ss-meta">These {files.length} files become one collage Story (each file in turn, then a split-screen finish).</div>}
      {photoOnly && <div className="ss-meta">Add one more file to make a collage, or choose a video.</div>}
      <textarea className="ss-in" rows={2} maxLength={500} placeholder="Direction (optional): e.g. Headline 'Friday belongs to you', keep it fast" value={instruction} onChange={(e) => setInstruction(e.target.value)} data-testid="input-upload-instruction" />
      <label className="ss-check"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} data-testid="check-upload-rights" />HOD has permission to use {files.length > 1 ? "these files" : "this file"}.</label>
      {!multi && <label className="ss-check"><input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} data-testid="check-upload-audio" />Keep original audio</label>}
      {err && <div className="ss-err" data-testid="text-upload-error"><span>{err}</span></div>}
      {msg && !files.length && <div className="ss-ok" data-testid="text-upload-status">{msg}</div>}
      <div className="ss-row"><button className="ss-btn pink" disabled={!!busy || !files.length || photoOnly || !rights || date < istToday()} onClick={create} data-testid="button-create-uploaded">{busy || (multi ? "Create collage Story" : "Create Story")}</button></div>
    </section>
  );
}
