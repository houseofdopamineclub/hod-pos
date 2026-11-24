import { useEffect, useState } from "react";
import { istToday, storyRequest } from "@/lib/story-studio";

export default function StoryUploadCreate({ onCreated }: { onCreated: (batchId: string) => void }) {
  const [date, setDate] = useState(istToday());
  const [events, setEvents] = useState<{ id: string; title: string; date: string }[]>([]);
  const [eventId, setEventId] = useState("");
  const [file, setFile] = useState<File | null>(null);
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

  async function create() {
    if (!file) return;
    setErr(""); setMsg("");
    const requestId = crypto.randomUUID();
    try {
      setBusy("Uploading video...");
      const r = await storyRequest<{ id: string; url: string }>("uploadStart", {
        purpose: "creative", date, ...(eventId ? { eventId } : {}), mime: file.type, size: file.size,
        instruction: instruction.trim(), rightsConfirmed: true, preserveAudio: audio,
      });
      const res = await fetch(r.url, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!res.ok) throw new Error("Video upload failed. Check the connection and try again.");
      setBusy("Saving...");
      await storyRequest("uploadFinish", { id: r.id });
      setBusy("Creating Story...");
      let out: { batchId: string } | null = null;
      for (let i = 0; i < 3 && !out; i++) {
        try { out = await storyRequest<{ batchId: string }>("createUploaded", { id: r.id, requestId }); }
        catch (e) { if (i === 2 || !/network/i.test((e as Error).message)) throw e; }
      }
      setFile(null); setInstruction(""); setRights(false);
      setMsg("Story is being built. It appears below when ready.");
      if (out) onCreated(out.batchId);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(""); }
  }

  return (
    <section className="ss-box ss-upl" data-testid="panel-upload-create">
      <strong>Upload video, create a Story</strong>
      <div className="ss-row">
        <label className="ss-lbl">Date<input className="ss-in" type="date" min={istToday()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} data-testid="input-upload-date" /></label>
        <label className="ss-lbl" style={{ flex: 1, minWidth: 180 }}>Event (optional)<select className="ss-in" value={eventId} onChange={(e) => setEventId(e.target.value)} data-testid="select-upload-event"><option value="">No specific event</option>{events.map((ev) => <option key={ev.id} value={ev.id}>{ev.title}</option>)}</select></label>
      </div>
      <label className="ss-file" data-testid="label-upload-file">
        <input type="file" accept="video/mp4,video/quicktime,.mov" disabled={!!busy} onChange={(e) => { setFile(e.target.files?.[0] || null); e.target.value = ""; }} data-testid="input-upload-file" />
        <span>{file ? file.name : "Choose video (MP4 / MOV)"}</span>
      </label>
      <textarea className="ss-in" rows={2} maxLength={500} placeholder="Direction (optional): e.g. Headline 'Friday belongs to you', keep it fast" value={instruction} onChange={(e) => setInstruction(e.target.value)} data-testid="input-upload-instruction" />
      <label className="ss-check"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} data-testid="check-upload-rights" />HOD has permission to use this video.</label>
      <label className="ss-check"><input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} data-testid="check-upload-audio" />Keep original audio</label>
      {err && <div className="ss-err" data-testid="text-upload-error"><span>{err}</span></div>}
      {msg && <div className="ss-ok" data-testid="text-upload-status">{msg}</div>}
      <div className="ss-row"><button className="ss-btn pink" disabled={!!busy || !file || !rights || date < istToday()} onClick={create} data-testid="button-create-uploaded">{busy || "Create Story"}</button></div>
    </section>
  );
}
