import { useState } from "react";
import { istToday, storyRequest } from "@/lib/story-studio";

export default function StoryPromoUpload() {
  const [date, setDate] = useState(istToday());
  const [events, setEvents] = useState<{id:string; title:string; date:string}[]>([]);
  const [eventId, setEventId] = useState("");
  const [checked, setChecked] = useState(false);
  const [rights, setRights] = useState(false);
  const [audio, setAudio] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function refresh() {
    setBusy(true); setMessage(""); setChecked(false);
    try {
      const scan = await storyRequest<{sources:{files:{name:string;mimeType:string}[];warnings:string[]}}>("scanSources", {date});
      const r = await storyRequest<{events: typeof events}>("uploadEvents", {date});
      setEvents(r.events.filter(e=>e.date >= istToday())); setEventId(""); setChecked(true);
      setMessage(`Drive refreshed: ${scan.sources.files.filter(f=>f.mimeType.startsWith("video/")).map(f=>f.name).join(", ") || "No videos found"}. Select existing clips below first. If your promo is still missing, upload it here. ${scan.sources.warnings.join(" ")}`);
    } catch(e) { setMessage((e as Error).message); }
    finally { setBusy(false); }
  }
  async function upload(file?:File) {
    if (!file) return;
    setBusy(true); setMessage("");
    try {
      const r = await storyRequest<{id:string;url:string}>("uploadStart", {eventId, mime:file.type,size:file.size,rightsConfirmed:rights,preserveAudio:audio});
      const response = await fetch(r.url,{method:"PUT",headers:{"Content-Type":file.type},body:file});
      if (!response.ok) throw new Error("Video upload failed. Refresh Drive before trying again.");
      await storyRequest("uploadFinish",{id:r.id});
      setMessage("Promo saved for this event. Generate a new batch for its date to use it.");
    } catch(e) {setMessage((e as Error).message);}
    finally {setBusy(false);}
  }
  return <div className="ss-box">
    <strong>Missing a promo video?</strong>
    <p className="ss-meta">Check Drive first. Uploaded videos stay linked to their selected event, never a different night.</p>
    <div className="ss-row"><input className="ss-in" type="date" value={date} min={istToday()} onChange={e=>{setDate(e.target.value);setChecked(false);}}/>
      <button className="ss-btn" disabled={busy} onClick={refresh}>{busy?"Working…":"Refresh Drive and check again"}</button></div>
    {message && <p role="status" className="ss-meta">{message}</p>}
    {checked && <div style={{display:"grid",gap:10}}>
      <select className="ss-in" value={eventId} onChange={e=>setEventId(e.target.value)}><option value="">Choose the promo's event</option>{events.map(e=><option key={e.id} value={e.id}>{e.date} · {e.title}</option>)}</select>
      <label className="ss-check"><input type="checkbox" checked={rights} onChange={e=>setRights(e.target.checked)}/>HOD has permission to use this footage and the people shown.</label>
      <label className="ss-check"><input type="checkbox" checked={audio} onChange={e=>setAudio(e.target.checked)}/>Keep original audio: I confirm HOD has music rights for this use. Otherwise mute it.</label>
      <label className="ss-lbl">Upload missing promo · MP4/MOV · maximum 180 MB<input type="file" accept="video/mp4,video/quicktime,.mov" disabled={busy||!eventId||!rights} onChange={e=>{upload(e.target.files?.[0]);e.target.value="";}}/></label>
    </div>}
  </div>;
}
