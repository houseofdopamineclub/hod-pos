import { useEffect, useState } from "react";
import {
  pinterestConnectUrl, pinterestDisconnect, pinterestPinNext, pinterestRetry, pinterestStatus, savePinterestSettings,
  type PinterestStatus,
} from "@/lib/pinterest-pins";
import type { Reel } from "@/lib/youtube-shorts";
import { C, box, button, chip, fieldLabel, input, sectionTitle, shadow } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";

// Boss-only Pinterest video pins. Same reels folder and queue as the ▶ YouTube
// tab; at most one Pin a day at 7 PM on the board "HOD Nights", linking to hodclub.in.

const card = box();

const STATUS: Record<Reel["status"], { label: string; bg: string }> = {
  uploaded: { label: "PINNED", bg: C.mint },
  uploading: { label: "PINNING…", bg: C.sky },
  due: { label: "NEXT UP", bg: C.yellow },
  scheduled: { label: "SCHEDULED", bg: C.sky },
  waiting: { label: "IN QUEUE", bg: "#fff" },
  missed: { label: "EVENT PASSED", bg: "#E8E8E4" },
  failed: { label: "FAILED", bg: "#FFC2C2" },
  stuck: { label: "CHECK PINTEREST", bg: "#FFC2C2" },
};
const TODO: Reel["status"][] = ["due", "scheduled", "waiting", "uploading", "failed", "stuck"];

const fmt = (iso: string | null) => {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
};

export default function PinterestPins() {
  const [st, setSt] = useState<PinterestStatus | null>(null);
  const [form, setForm] = useState({ enabled: false, boardName: "HOD Nights" });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<"all" | "todo" | "done">("todo");

  async function load(refresh = false) {
    setBusy(refresh ? "refresh" : "load"); setError("");
    try {
      const s = await pinterestStatus(refresh);
      setSt(s); setForm({ enabled: s.settings.enabled, boardName: s.settings.boardName });
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  useEffect(() => {
    load();
    const onFocus = () => { if (document.visibilityState === "visible") pinterestStatus().then(s => setSt(s)).catch(() => {}); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  async function connect() {
    setError(""); setNotice("");
    const tab = window.open("about:blank", "_blank");
    try {
      const { url } = await pinterestConnectUrl();
      if (tab) tab.location.href = url; else window.location.href = url;
      setNotice("Finish the Pinterest sign-in in the new tab, then come back here.");
    } catch (e: any) { tab?.close(); setError(e.message); }
  }

  async function save() {
    setBusy("save"); setError(""); setNotice("");
    try {
      const s = await savePinterestSettings(form);
      setSt(s); setForm({ enabled: s.settings.enabled, boardName: s.settings.boardName });
      setNotice(s.settings.enabled ? "Saved. The bot pins one reel every day at 7 PM." : "Saved. Automatic Pins are OFF.");
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function pinNow() {
    const next = st?.reels.find(r => r.fileId === st.next);
    if (!next) return;
    const ok = await metaConfirm({
      title: "Pin this reel on Pinterest now?",
      lines: [`“${next.name}”${next.date ? ` — for ${fmt(next.date)}` : ""}`, `Board: ${st?.settings.boardName}. Takes 1–3 minutes. Keep this page open.`],
      okLabel: "📌 Pin now", tone: "publish",
    });
    if (!ok) return;
    setBusy("pin"); setError(""); setNotice("");
    try {
      const r = await pinterestPinNext();
      setNotice(r.pinned ? `Pinned: ${r.pinned.title}` : "Nothing to pin right now.");
      await load();
    } catch (e: any) { setError(e.message); await load(); } finally { setBusy(""); }
  }

  async function retry(r: Reel) {
    setBusy("retry"); setError("");
    try { setSt(await pinterestRetry(r.fileId)); } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function disconnect() {
    const ok = await metaConfirm({ title: "Disconnect Pinterest?", lines: ["The bot stops pinning until you connect again."], okLabel: "Disconnect", tone: "publish" });
    if (!ok) return;
    setBusy("disc");
    try { await pinterestDisconnect(); await load(); } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  const running = busy !== "";
  const conn = st?.connection;
  const reels = st?.reels || [];
  const count = (s: Reel["status"][]) => reels.filter(r => s.includes(r.status)).length;
  const shown = reels.filter(r => view === "all" || (view === "done" ? r.status === "uploaded" : TODO.includes(r.status)));

  return (
    <div>
      {error && <div style={box("#FFC2C2", 3)} role="alert"><b>{error}</b></div>}
      {notice && <div style={box(C.mint, 3)}><b>{notice}</b></div>}

      <div style={{ ...card, background: conn && !conn.broken ? C.mint : C.cream }}>
        <h2 style={sectionTitle}>Connect the HOD Pinterest account</h2>
        {!st ? <p style={{ fontWeight: 700 }}>{busy === "load" ? "Loading…" : ""}</p>
          : !st.setUp ? (
            <p style={{ fontWeight: 700, fontSize: 14 }}>⚠ The server isn't set up for Pinterest yet. Finish the Pinterest app setup steps first.</p>
          ) : conn && !conn.broken ? (
            <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
              <span style={chip(C.green)}>● Connected</span>
              <b style={{ fontSize: 16 }}>{conn.username || "Pinterest account"}</b>
              {conn.username && <a href={`https://www.pinterest.com/${conn.username}/`} target="_blank" rel="noreferrer" style={{ fontWeight: 900, color: "#000" }}>open ↗</a>}
              <span style={{ flex: 1 }} />
              <button style={button("#fff", "sm")} onClick={connect} disabled={running}>Reconnect</button>
              <button style={button("#fff", "sm")} onClick={disconnect} disabled={running}>Disconnect</button>
            </div>
          ) : (
            <div style={{ marginTop: 10 }}>
              <p style={{ margin: "0 0 12px", fontWeight: 600, fontSize: 14 }}>
                {conn?.broken ? "⚠ Pinterest logged the bot out. Connect again." : "Sign in with the HOD Pinterest business account and allow access. No password is stored."}
              </p>
              <button style={button(C.yellow, "lg")} onClick={connect} disabled={running}>📌 Connect Pinterest</button>
            </div>
          )}
      </div>

      <div style={card}>
        <h2 style={sectionTitle}>Daily Pin (1 a day, automatic)</h2>
        <p style={{ margin: "6px 0 12px", fontSize: 13, fontWeight: 600 }}>
          Uses the same Reels Drive folder and dates as the ▶ YouTube tab. Every Pin links to <b>hodclub.in</b>.
        </p>
        {st && !st.settings.folderUrl && <p style={{ color: C.amber, fontWeight: 800, fontSize: 13 }}>⚠ Set the Reels Drive folder on the ▶ YouTube tab first.</p>}
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label>
            <span style={fieldLabel}>Board name</span>
            <input value={form.boardName} maxLength={50} onChange={e => setForm(f => ({ ...f, boardName: e.target.value }))} style={{ ...input, width: 220 }} disabled={running} />
          </label>
          <label style={{ ...button(form.enabled ? C.green : "#fff"), cursor: "pointer" }}>
            <input type="checkbox" checked={form.enabled} disabled={running} style={{ width: 18, height: 18, accentColor: "#000" }}
              onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))} />
            Auto-pin 1 reel daily at 7 PM
          </label>
          <button style={button(C.yellow)} onClick={save} disabled={running}>{busy === "save" ? "Saving…" : "Save"}</button>
        </div>
      </div>

      {st && st.settings.folderUrl && (
        <>
          <h3 style={{ ...sectionTitle, margin: "28px 0 14px" }}>Reels in the Drive folder</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 18 }}>
            <Stat bg={C.yellow} label="Reels in folder" value={reels.length} active={view === "all"} onClick={() => setView("all")} />
            <Stat bg={C.blue} label="Still to pin" value={count(TODO)} active={view === "todo"} onClick={() => setView("todo")} />
            <Stat bg={C.mint} label="On Pinterest" value={count(["uploaded"])} active={view === "done"} onClick={() => setView("done")} />
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
            <button style={button(C.green, "lg")} onClick={pinNow} disabled={running || !st.next || !conn || conn.broken}>
              {busy === "pin" ? "Pinning… (1–3 min)" : "📌 Pin next reel now"}
            </button>
            <button style={button("#fff")} onClick={() => load(true)} disabled={running}>{busy === "refresh" ? "Checking…" : "↻ Re-check Drive"}</button>
          </div>
          {shown.length === 0 && (
            <div style={card}><b>{reels.length === 0 ? "No videos found in this folder yet."
              : view === "todo" ? "Nothing left to pin — every reel is on Pinterest. ✅"
              : view === "done" ? "No reel from this folder is on Pinterest yet." : ""}</b></div>
          )}
          {shown.map(r => {
            const s = r.fileId === st.next ? STATUS.due : STATUS[r.status];
            return (
              <div key={r.fileId} style={{ ...box(r.fileId === st.next ? C.cream : "#fff", r.fileId === st.next ? 5 : 3), display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontSize: 26 }}>📌</span>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ fontWeight: 900, fontSize: 15, wordBreak: "break-word" }}>{r.title || r.name}</div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6, alignItems: "center" }}>
                    <span style={chip(s.bg)}>{s.label}</span>
                    {r.date && <span style={chip(C.yellow)}>EVENT {fmt(r.date).toUpperCase()}</span>}
                    {r.status === "scheduled" && r.dueDate && <span style={{ fontSize: 12, fontWeight: 800 }}>goes up {fmt(r.dueDate)}, 7 PM</span>}
                    {r.title && <span style={{ fontSize: 12, color: "#555", fontWeight: 700 }}>{r.name}</span>}
                  </div>
                  {r.error && r.status !== "uploaded" && <div style={{ fontSize: 12, color: C.red, fontWeight: 800, marginTop: 4 }}>Last try: {r.error}{r.fails ? ` (${r.fails}×)` : ""}</div>}
                  {r.status === "stuck" && <div style={{ fontSize: 12, fontWeight: 800, marginTop: 4 }}>The Pin was cut off. Check the board first — if it's not there, press Retry.</div>}
                </div>
                {r.url && <a href={r.url} target="_blank" rel="noreferrer" style={{ ...button("#fff", "sm"), boxShadow: shadow(2) }}>View ↗</a>}
                {(r.status === "failed" || r.status === "stuck") && <button style={button("#fff", "sm")} onClick={() => retry(r)} disabled={running}>Retry</button>}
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
