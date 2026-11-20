import { useEffect, useState } from "react";
import {
  metadataPreview, saveUploadMetadata, saveYoutubeSettings, youtubeConnectUrl, youtubeDisconnect, youtubeRetry, youtubeStatus, youtubeUploadNext,
  type Reel, type YoutubeSettings, type YoutubeStatus,
} from "@/lib/youtube-shorts";
import { C, box, button, chip, fieldLabel, input, sectionTitle, shadow } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import YouTubeDeviceUpload from "./YouTubeDeviceUpload";
import YouTubeSeoReview from "./YouTubeSeoReview";

// Boss-only YouTube Shorts bot, in the same Gumroad layout as the Meta Ads and
// Listings tabs. Reels come from ONE Drive folder. Every day at 6 PM the server
// uploads at most one: a reel named with a date ("31 OCT") goes up a few days
// before that event, otherwise the next undated reel.

const card = box();

const STATUS: Record<Reel["status"], { label: string; bg: string }> = {
  uploaded: { label: "ON YOUTUBE", bg: C.mint },
  uploading: { label: "UPLOADING…", bg: C.sky },
  due: { label: "NEXT UP", bg: C.yellow },
  scheduled: { label: "SCHEDULED", bg: C.sky },
  waiting: { label: "IN QUEUE", bg: "#fff" },
  missed: { label: "EVENT PASSED", bg: "#E8E8E4" },
  failed: { label: "FAILED", bg: "#FFC2C2" },
  stuck: { label: "CHECK YOUTUBE", bg: "#FFC2C2" },
};

const fmt = (iso: string | null) => {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
};

export default function YouTubeShorts() {
  const [st, setSt] = useState<YoutubeStatus | null>(null);
  const [form, setForm] = useState<YoutubeSettings>({ folderUrl: "", enabled: false, daysBefore: 2 });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [edit, setEdit] = useState<{ fileId: string; title: string; context: string } | null>(null);
  const [preview, setPreview] = useState<Record<string, { title: string; description: string; missingContext?: boolean }>>({});
  const [view, setView] = useState<"all" | "todo" | "done">("todo");

  async function load(refresh = false) {
    setBusy(refresh ? "refresh" : "load"); setError("");
    try {
      const s = await youtubeStatus(refresh);
      setSt(s); setForm(s.settings);
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  useEffect(() => {
    load();
    // After the Google tab closes, the owner comes back here: refresh the connection.
    const onFocus = () => { if (document.visibilityState === "visible") youtubeStatus().then(s => setSt(s)).catch(() => {}); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  async function connect() {
    setError(""); setNotice("");
    // Open the tab now (inside the click) so the browser doesn't block it.
    const tab = window.open("about:blank", "_blank");
    try {
      const { url } = await youtubeConnectUrl();
      if (tab) tab.location.href = url; else window.location.href = url;
      setNotice("Finish the Google sign-in in the new tab, then come back here.");
    } catch (e: any) { tab?.close(); setError(e.message); }
  }

  async function save() {
    setBusy("save"); setError(""); setNotice("");
    try {
      const s = await saveYoutubeSettings(form);
      setSt(s); setForm(s.settings);
      setNotice(s.settings.enabled ? "Saved. The bot uploads one reel every day at 6 PM." : "Saved. Automatic uploads are OFF.");
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function uploadNow() {
    const next = st?.reels.find(r => r.fileId === st.next);
    if (!next) return;
    const ok = await metaConfirm({
      title: "Upload this reel to YouTube now?",
      lines: [
        `Public title: “${preview[next.fileId]?.title || next.proposedTitle || next.title || next.name}”`,
        `File: ${next.name}${next.date ? ` — for ${fmt(next.date)}` : ""}`,
        ...(next.missingContext ? ["The bot has few details for this reel. Add them with Edit text first if you can."] : []),
        "Takes about a minute. Keep this page open."],
      okLabel: "Upload now", tone: "publish",
    });
    if (!ok) return;
    setBusy("upload"); setError(""); setNotice("");
    try {
      const r = await youtubeUploadNext();
      setNotice(r.uploaded ? `Uploaded: ${r.uploaded.title}` : "Nothing to upload right now.");
      await load();
    } catch (e: any) { setError(e.message); await load(); } finally { setBusy(""); }
  }

  async function saveMeta() {
    if (!edit) return;
    if (edit.title.trim().length > 100) { setError("Title can be at most 100 characters."); return; }
    setBusy("meta"); setError(""); setNotice("");
    try {
      const r = await saveUploadMetadata(edit.fileId, edit.title.trim(), edit.context.trim());
      setPreview(p => ({ ...p, [edit.fileId]: { title: r.text.title, description: r.text.description, missingContext: r.missingContext } }));
      setNotice("Saved. This text will be used when the reel goes up.");
      setEdit(null);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function previewReel(r: Reel) {
    setBusy("prev:" + r.fileId); setError("");
    try {
      const p = await metadataPreview({ name: r.name, fileId: r.fileId });
      setPreview(x => ({ ...x, [r.fileId]: { title: p.text.title, description: p.text.description, missingContext: p.missingContext } }));
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function retry(r: Reel) {
    setBusy("retry"); setError("");
    try { setSt(await youtubeRetry(r.fileId)); } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function disconnect() {
    const ok = await metaConfirm({ title: "Disconnect YouTube?", lines: ["The bot stops uploading until you connect again."], okLabel: "Disconnect", tone: "publish" });
    if (!ok) return;
    setBusy("disc");
    try { await youtubeDisconnect(); await load(); } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  const running = busy !== "";
  const conn = st?.connection;
  const reels = st?.reels || [];
  const count = (s: Reel["status"][]) => reels.filter(r => s.includes(r.status)).length;
  // "Still to upload" also holds reels that need a look (failed / cut off / uploading now).
  const TODO: Reel["status"][] = ["due", "scheduled", "waiting", "uploading", "failed", "stuck"];
  const shown = reels.filter(r => view === "all" || (view === "done" ? r.status === "uploaded" : TODO.includes(r.status)));
  const anyPrivate = reels.some(r => r.status === "uploaded" && r.privacy === "private")
    || (st?.device || []).some(v => v.privacy === "private" && !(v.publishAt && Date.parse(v.publishAt) > Date.now()));

  return (
    <div>
      {error && <div style={box("#FFC2C2", 3)} role="alert"><b>{error}</b></div>}
      {notice && <div style={box(C.mint, 3)}><b>{notice}</b></div>}

      <div style={{ ...card, background: conn && !conn.broken ? C.mint : C.cream }}>
        <h2 style={sectionTitle}>Connect the HOD YouTube channel</h2>
        {!st ? <p style={{ fontWeight: 700 }}>{busy === "load" ? "Loading…" : ""}</p>
          : !st.setUp ? (
            <p style={{ fontWeight: 700, fontSize: 14 }}>⚠ The server isn't set up for YouTube yet. Finish the Google Cloud setup steps first.</p>
          ) : conn && !conn.broken ? (
            <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
              <span style={chip(C.green)}>● Connected</span>
              <b style={{ fontSize: 16 }}>{conn.channelTitle || "YouTube channel"}</b>
              <a href={`https://www.youtube.com/channel/${conn.channelId}/shorts`} target="_blank" rel="noreferrer" style={{ fontWeight: 900, color: "#000" }}>open ↗</a>
              <span style={{ flex: 1 }} />
              <button style={button("#fff", "sm")} onClick={connect} disabled={running}>Reconnect</button>
              <button style={button("#fff", "sm")} onClick={disconnect} disabled={running}>Disconnect</button>
            </div>
          ) : (
            <div style={{ marginTop: 10 }}>
              <p style={{ margin: "0 0 12px", fontWeight: 600, fontSize: 14 }}>
                {conn?.broken ? "⚠ Google logged the bot out. Connect again." : "Sign in with the Google account that owns the HOD channel and allow uploads. No password is stored."}
              </p>
              <button style={button(C.yellow, "lg")} onClick={connect} disabled={running}>▶ Connect YouTube</button>
            </div>
          )}
      </div>

      <YouTubeDeviceUpload connected={!!conn && !conn.broken} onUploaded={() => load()} />

      <YouTubeSeoReview connected={!!conn && !conn.broken} />

      <div style={card}>
        <h2 style={sectionTitle}>Drive reels folder (1 a day, automatic)</h2>
        <p style={{ margin: "6px 0 12px", fontSize: 13, fontWeight: 600 }}>
          Put reels in one Drive folder (shared “Anyone with the link”). Name a reel or its folder with the event date, e.g.
          <b> 31 OCT</b>, and it goes up a few days before that night. Reels without a date go up one by one on free days.
        </p>
        <div style={{ display: "grid", gap: 12 }}>
          <label>
            <span style={fieldLabel}>Reels Drive folder link</span>
            <input value={form.folderUrl} onChange={e => setForm(f => ({ ...f, folderUrl: e.target.value }))} style={{ ...input, width: "100%" }}
              placeholder="https://drive.google.com/drive/folders/…" disabled={running} />
          </label>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label>
              <span style={fieldLabel}>Days before the event</span>
              <input type="number" min={0} max={10} value={form.daysBefore} style={{ ...input, width: 110 }} disabled={running}
                onChange={e => setForm(f => ({ ...f, daysBefore: Math.max(0, Math.min(10, Math.floor(Number(e.target.value) || 0))) }))} />
            </label>
            <label style={{ ...button(form.enabled ? C.green : "#fff"), cursor: "pointer" }}>
              <input type="checkbox" checked={form.enabled} disabled={running} style={{ width: 18, height: 18, accentColor: "#000" }}
                onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))} />
              Auto-upload 1 reel daily at 6 PM
            </label>
            <button style={button(C.yellow)} onClick={save} disabled={running}>{busy === "save" ? "Saving…" : "Save"}</button>
          </div>
        </div>
      </div>

      {st && st.settings.folderUrl && (
        <>
          <h3 style={{ ...sectionTitle, margin: "28px 0 14px" }}>Reels in the Drive folder</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 18 }}>
            <Stat bg={C.yellow} label="Reels in folder" value={reels.length} active={view === "all"} onClick={() => setView("all")} />
            <Stat bg={C.blue} label="Still to upload" value={count(TODO)} active={view === "todo"} onClick={() => setView("todo")} />
            <Stat bg={C.mint} label="On YouTube" value={count(["uploaded"])} active={view === "done"} onClick={() => setView("done")} />
          </div>
          {anyPrivate && (
            <div style={box(C.cream, 3)}>
              <b>⚠ YouTube keeps the bot's uploads PRIVATE until it approves the bot (a free review, 1–3 weeks).</b>
              <div style={{ fontSize: 13, fontWeight: 600, marginTop: 4 }}>Meanwhile, open each one in the YouTube app → Edit → Visibility → Public.</div>
            </div>
          )}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
            <button style={button(C.green, "lg")} onClick={uploadNow} disabled={running || !st.next || !conn || conn.broken}>
              {busy === "upload" ? "Uploading… (about 1 min)" : "⬆ Upload next reel now"}
            </button>
            <button style={button("#fff")} onClick={() => load(true)} disabled={running}>{busy === "refresh" ? "Checking…" : "↻ Re-check Drive"}</button>
          </div>
          {shown.length === 0 && (
            <div style={card}><b>{reels.length === 0 ? "No videos found in this folder yet."
              : view === "todo" ? "Nothing left to upload — every reel is on YouTube. ✅"
              : view === "done" ? "No reel from this folder is on YouTube yet." : ""}</b></div>
          )}
          {shown.map(r => {
            // Whatever the green button would upload next is shown as NEXT UP.
            const s = r.fileId === st.next ? STATUS.due : STATUS[r.status];
            return (
              <div key={r.fileId} style={{ ...box(r.fileId === st.next ? C.cream : "#fff", r.fileId === st.next ? 5 : 3), display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ fontWeight: 900, fontSize: 15, wordBreak: "break-word" }}>{r.title || preview[r.fileId]?.title || r.proposedTitle || r.name}</div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6, alignItems: "center" }}>
                    <span style={chip(s.bg)}>{s.label}</span>
                    {r.date && <span style={chip(C.yellow)}>EVENT {fmt(r.date).toUpperCase()}</span>}
                    {r.status === "scheduled" && r.dueDate && <span style={{ fontSize: 12, fontWeight: 800 }}>goes up {fmt(r.dueDate)}, 6 PM</span>}
                    {r.status === "uploaded" && r.privacy === "private" && <span style={chip("#fff")}>PRIVATE</span>}
                    {r.missingContext && r.status !== "uploaded" && <span style={chip(C.cream)}>NEEDS DETAILS</span>}
                    <span style={{ fontSize: 12, color: "#555", fontWeight: 700 }}>file: {r.name}</span>
                  </div>
                  {r.error && r.status !== "uploaded" && <div style={{ fontSize: 12, color: C.red, fontWeight: 800, marginTop: 4 }}>Last try: {r.error}{r.fails ? ` (${r.fails}×)` : ""}</div>}
                  {edit?.fileId === r.fileId && (
                    <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
                      <label><span style={fieldLabel}>Public title (exact, max 100; empty = bot writes one)</span>
                        <input value={edit.title} maxLength={100} style={{ ...input, width: "100%" }} disabled={running}
                          onChange={e => setEdit({ ...edit, title: e.target.value })} data-testid={`input-reel-title-${r.fileId}`} /></label>
                      <label><span style={fieldLabel}>What is this reel? (night, artist, offer; you confirm it, nothing is matched by date)</span>
                        <textarea value={edit.context} rows={2} style={{ ...input, width: "100%", fontSize: 14 }} disabled={running}
                          onChange={e => setEdit({ ...edit, context: e.target.value })} data-testid={`input-reel-context-${r.fileId}`} /></label>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button style={button(C.yellow, "sm")} onClick={saveMeta} disabled={running} data-testid={`button-reel-save-${r.fileId}`}>{busy === "meta" ? "Saving…" : "Save and refresh text"}</button>
                        <button style={button("#fff", "sm")} onClick={() => setEdit(null)} disabled={running}>Cancel</button>
                      </div>
                    </div>
                  )}
                  {preview[r.fileId]?.description && edit?.fileId !== r.fileId && r.status !== "uploaded" && (
                    <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: "pre-wrap", marginTop: 6, maxHeight: 80, overflow: "auto" }}>{preview[r.fileId].description}</div>
                  )}
                  {r.status === "stuck" && <div style={{ fontSize: 12, fontWeight: 800, marginTop: 4 }}>The upload was cut off. Check YouTube Studio first — if it's not there, press Retry.</div>}
                </div>
                {r.status !== "uploaded" && r.status !== "uploading" && edit?.fileId !== r.fileId && (
                  <button style={button("#fff", "sm")} disabled={running} data-testid={`button-reel-edit-${r.fileId}`}
                    onClick={() => { setPreview(x => { const n = { ...x }; delete n[r.fileId]; return n; }); setEdit({ fileId: r.fileId, title: r.ownerTitle ?? r.title ?? "", context: r.context ?? "" }); }}>Edit text</button>
                )}
                {r.status !== "uploaded" && r.status !== "uploading" && edit?.fileId !== r.fileId && (
                  <button style={button("#fff", "sm")} disabled={running} onClick={() => previewReel(r)} data-testid={`button-reel-preview-${r.fileId}`}>
                    {busy === "prev:" + r.fileId ? "Checking…" : "Preview text"}</button>
                )}
                {r.url && <a href={r.url} target="_blank" rel="noreferrer" style={{ ...button("#fff", "sm"), boxShadow: shadow(2) }}>Watch ↗</a>}
                {(r.status === "failed" || r.status === "stuck") && <button style={button("#fff", "sm")} onClick={() => retry(r)} disabled={running}>Retry</button>}
              </div>
            );
          })}
        </>
      )}

      {st && st.device.length > 0 && (
        <>
          <h3 style={{ ...sectionTitle, margin: "28px 0 14px" }}>Uploaded from phone / computer</h3>
          {st.device.map(v => {
            const scheduled = v.publishAt && Date.parse(v.publishAt) > Date.now();
            return (
              <div key={v.videoId} style={{ ...box("#fff", 3), display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ fontWeight: 900, fontSize: 15, wordBreak: "break-word" }}>{v.title || v.name}</div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6, alignItems: "center" }}>
                    {scheduled
                      ? <span style={chip(C.sky)}>GOES PUBLIC {new Date(v.publishAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).toUpperCase()}</span>
                      : <span style={chip(C.mint)}>ON YOUTUBE</span>}
                    {!scheduled && v.privacy === "private" && <span style={chip("#fff")}>PRIVATE</span>}
                    <span style={{ fontSize: 12, color: "#555", fontWeight: 700 }}>{v.name}</span>
                  </div>
                </div>
                <a href={v.url} target="_blank" rel="noreferrer" style={{ ...button("#fff", "sm"), boxShadow: shadow(2) }}>Watch ↗</a>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

/** A count tile that is also a filter button; the pressed one sinks in. */
function Stat({ bg, label, value, active, onClick }: { bg: string; label: string; value: number; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      style={{
        background: bg, border: active ? "3px solid #000" : "2px solid #000", borderRadius: 10, padding: "12px 14px",
        boxShadow: active ? "none" : shadow(4), transform: active ? "translate(4px, 4px)" : "none",
        textAlign: "left", cursor: "pointer", font: "inherit", color: "#000", transition: "transform .1s, box-shadow .1s",
      }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase" }}>{label}</span>
        {active && <span style={{ fontSize: 10, fontWeight: 900, background: "#000", color: "#fff", borderRadius: 999, padding: "2px 8px" }}>SHOWING</span>}
      </div>
      <div style={{ fontSize: 26, fontWeight: 900, lineHeight: 1.15 }}>{value}</div>
    </button>
  );
}
