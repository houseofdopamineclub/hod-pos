import { useRef, useState } from "react";
import { uploadFromDevice } from "@/lib/youtube-shorts";
import { C, box, button, chip, fieldLabel, input, sectionTitle } from "./meta-ui";

// "Upload from phone / computer": pick up to 10 videos with +, choose
// "Now" or a date & time for each, then upload. Videos go straight from this
// device to YouTube; a scheduled one waits as private until its time.

const MAX_FILES = 10;

type Row = {
  id: string; file: File; title: string; when: "now" | "later"; at: string;
  state: "ready" | "uploading" | "done" | "error"; pct: number; msg: string; url: string;
};

const pad = (n: number) => String(n).padStart(2, "0");
function defaultAt(): string {
  const d = new Date(Date.now() + 24 * 3600000);
  d.setHours(18, 0, 0, 0);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const mb = (n: number) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

export default function YouTubeDeviceUpload({ connected, onUploaded }: { connected: boolean; onUploaded: () => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const [warn, setWarn] = useState("");
  const picker = useRef<HTMLInputElement>(null);

  const update = (id: string, patch: Partial<Row>) => setRows(rs => rs.map(r => (r.id === id ? { ...r, ...patch } : r)));

  function add(files: FileList | null) {
    if (!files) return;
    setWarn("");
    const pending = rows.filter(r => r.state !== "done");
    const room = MAX_FILES - pending.length;
    const picked = Array.from(files).filter(f => f.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(f.name));
    if (picked.length < files.length) setWarn("Only video files can be added.");
    if (picked.length > room) setWarn(`Up to ${MAX_FILES} videos at a time — the first ${Math.max(0, room)} were added.`);
    const now = Date.now();
    const next = picked.slice(0, Math.max(0, room)).map((file, i) => ({
      id: `${now}-${i}-${file.name}`, file, title: "", when: "now" as const, at: defaultAt(),
      state: "ready" as const, pct: 0, msg: "", url: "",
    }));
    setRows([...pending, ...next]);
    if (picker.current) picker.current.value = "";
  }

  async function uploadAll() {
    setRunning(true);
    let any = false;
    for (const r of rows.filter(x => x.state === "ready" || x.state === "error")) {
      let scheduleAt: number | null = null;
      if (r.when === "later") {
        scheduleAt = new Date(r.at).getTime();
        if (!Number.isFinite(scheduleAt) || scheduleAt < Date.now() + 10 * 60000) {
          update(r.id, { state: "error", msg: "Pick a time at least 10 minutes from now." });
          continue;
        }
      }
      update(r.id, { state: "uploading", pct: 0, msg: "" });
      try {
        const v = await uploadFromDevice(r.file, { title: r.title.trim(), scheduleAt }, pct => update(r.id, { pct }));
        any = true;
        update(r.id, { state: "done", pct: 100, url: v.url, title: v.title });
      } catch (e: any) {
        update(r.id, { state: "error", msg: e?.message || "Upload failed." });
        if (e?.code === "youtube_quota" || e?.code === "daily_limit") break;
      }
    }
    setRunning(false);
    if (any) onUploaded();
  }

  const waiting = rows.filter(r => r.state === "ready" || r.state === "error").length;

  return (
    <div style={box()}>
      <h2 style={sectionTitle}>Upload from phone / computer</h2>
      <p style={{ margin: "6px 0 12px", fontSize: 13, fontWeight: 600 }}>
        For reels that aren't in Drive. Add up to {MAX_FILES}, choose <b>Now</b> or a <b>date &amp; time</b> for each, then press Upload.
        Keep this page open until every bar is full.
      </p>
      <input ref={picker} type="file" accept="video/*" multiple style={{ display: "none" }} onChange={e => add(e.target.files)} />
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: rows.length ? 14 : 0 }}>
        <button style={button(C.pink)} onClick={() => picker.current?.click()} disabled={running || !connected}>＋ Add videos</button>
        {waiting > 0 && (
          <button style={button(C.green, "lg")} onClick={uploadAll} disabled={running || !connected}>
            {running ? "Uploading…" : `⬆ Upload ${waiting} video${waiting > 1 ? "s" : ""}`}
          </button>
        )}
        {!connected && <span style={{ fontWeight: 800, fontSize: 13, alignSelf: "center" }}>Connect YouTube first.</span>}
      </div>
      {warn && <div style={{ fontWeight: 800, fontSize: 13, color: C.amber, marginBottom: 10 }}>{warn}</div>}
      {rows.map(r => (
        <div key={r.id} style={{ ...box(r.state === "done" ? C.mint : r.state === "error" ? "#FFE3E3" : "#fff", 2), marginBottom: 10 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontSize: 20 }}>🎬</span>
            <b style={{ flex: 1, minWidth: 160, wordBreak: "break-word", fontSize: 14 }}>{r.file.name}</b>
            <span style={{ fontSize: 12, fontWeight: 700 }}>{mb(r.file.size)}</span>
            {r.state === "ready" && !running && (
              <button style={button("#fff", "sm")} onClick={() => setRows(rs => rs.filter(x => x.id !== r.id))}>Remove</button>
            )}
            {r.state === "done" && <span style={chip(C.green)}>{r.when === "later" ? "SCHEDULED" : "UPLOADED"}</span>}
            {r.url && <a href={r.url} target="_blank" rel="noreferrer" style={button("#fff", "sm")}>Watch ↗</a>}
          </div>
          {(r.state === "ready" || r.state === "error") && (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end", marginTop: 10 }}>
              <label style={{ flex: 1, minWidth: 200 }}>
                <span style={fieldLabel}>Title (optional — bot writes one if empty)</span>
                <input value={r.title} maxLength={90} disabled={running} style={{ ...input, width: "100%" }}
                  onChange={e => update(r.id, { title: e.target.value })} />
              </label>
              <div style={{ display: "flex", gap: 6 }}>
                {(["now", "later"] as const).map(w => (
                  <button key={w} disabled={running} onClick={() => update(r.id, { when: w })}
                    style={{ ...button(r.when === w ? C.yellow : "#fff", "sm"), boxShadow: r.when === w ? "2px 2px 0 #000" : "none" }}>
                    {w === "now" ? "Now" : "Pick time"}
                  </button>
                ))}
              </div>
              {r.when === "later" && (
                <input type="datetime-local" value={r.at} disabled={running} style={input}
                  onChange={e => update(r.id, { at: e.target.value })} />
              )}
            </div>
          )}
          {(r.state === "uploading" || r.state === "done") && (
            <div style={{ marginTop: 10, height: 14, border: "2px solid #000", borderRadius: 999, background: "#fff", overflow: "hidden" }}>
              <div style={{ width: `${r.pct}%`, height: "100%", background: r.state === "done" ? C.green : C.blue, transition: "width .3s" }} />
            </div>
          )}
          {r.state === "done" && r.title && <div style={{ fontSize: 12, fontWeight: 700, marginTop: 6 }}>{r.title}</div>}
          {r.msg && <div style={{ fontSize: 12, fontWeight: 800, color: C.red, marginTop: 6 }}>{r.msg}</div>}
        </div>
      ))}
    </div>
  );
}
