import { useEffect, useState } from "react";
import {
  automationStatus, toggleAutomation, runAutomation, scanAutomationQueue, previewGoogleReplies,
  saveGoogleReplyTemplates, retryGoogleActivity,
  type AutomationKind, type GbpAutomationStatus, type GbpReviewPreview,
} from "@/lib/gbp-automation";
import { C, box, button, chip, fieldLabel, input, sectionTitle } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import { when } from "./gbp-parts";

type T = GbpAutomationStatus["templates"];
const TONES = ["positive", "neutral", "negative"] as const;
const small: React.CSSProperties = { fontSize: 12, fontWeight: 600, margin: "4px 0 0" };

export default function GoogleAutomationPanel({ month, ready }: { month: string; ready: boolean }) {
  const [st, setSt] = useState<GbpAutomationStatus | null>(null);
  const [tpl, setTpl] = useState<T>({ positive: "", neutral: "", negative: "" });
  const [preview, setPreview] = useState<GbpReviewPreview | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [openAct, setOpenAct] = useState<string | null>(null);

  function apply(s: GbpAutomationStatus) { setSt(s); setTpl(s.templates); }

  async function run(key: string, fn: () => Promise<GbpAutomationStatus>, ok?: string) {
    setBusy(key); setError(""); setNotice("");
    try { apply(await fn()); setUnavailable(false); if (ok) setNotice(ok); }
    catch (e: any) { setError(e?.message || "Request failed."); if (key === "load") setUnavailable(true); }
    finally { setBusy(""); }
  }
  useEffect(() => { run("load", automationStatus); }, []);

  const running = busy !== "";
  const avail = !!st?.available && !unavailable;
  const dirty = !!st && TONES.some(k => st.templates[k] !== tpl[k]);

  async function toggle(kind: AutomationKind, enable: boolean) {
    if (enable) {
      const ok = await metaConfirm({
        title: kind === "publishing" ? "Start public posting to Google?" : "Start public review replies?",
        lines: kind === "publishing"
          ? [`Photos (max ${st?.dailyPhotos ?? 3} per day total) and events (${st?.eventLeadDays ?? 4} days ahead) will be posted PUBLICLY on the HOD Google profile.`, "You can pause at any time. Already-posted items stay live."]
          : [`Reviews from ${st?.reviewStart || "1 Sept 2026"} onward will get PUBLIC replies using your templates, max ${st?.reviewBatch ?? 5} per batch.`, "Check the preview and templates first. You can pause at any time."],
        okLabel: "Start", tone: "danger",
      });
      if (!ok) return;
    }
    run("t:" + kind, () => toggleAutomation(kind, enable), `${kind === "publishing" ? "Publishing" : "Review replies"} ${enable ? "started" : "paused"}.`);
  }

  async function loadPreview() {
    setBusy("preview"); setError("");
    try { setPreview(await previewGoogleReplies()); } catch (e: any) { setError(e?.message || "Preview failed."); }
    finally { setBusy(""); }
  }

  if (!st) return (
    <section style={box(C.paper, 2)}>
      <h2 style={{ ...sectionTitle, fontSize: 17 }}>Automation</h2>
      {busy === "load" ? <div style={{ height: 48, background: "#EEE", borderRadius: 8 }} aria-label="Loading" /> : <>
        <p style={small}>Cannot load automation status{error ? `: ${error}` : "."} Existing jobs may still be running. Restore the connection to check or pause them.</p>
        <button style={{ ...button("#fff", "sm"), marginTop: 8 }} onClick={() => run("load", automationStatus)}>Retry</button>
      </>}
    </section>
  );

  const q = st.queue;
  const ctl = (kind: AutomationKind, on: boolean, label: string, desc: string) => (
    <div style={{ ...box(on ? C.mint : "#fff", 0), margin: 0, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <div style={{ flex: 1, minWidth: 220 }}>
        <b>{label}</b> <span style={chip(on ? C.green : C.cream)}>{on ? "Running" : "Paused"}</span>
        <p style={small}>{desc}</p>
      </div>
      <button style={button(on ? "#fff" : C.yellow, "sm")} disabled={(!on && running) || !avail || !ready} onClick={() => toggle(kind, !on)}>
        {busy === "t:" + kind ? "Saving..." : on ? "Pause" : "Start"}
      </button>
      <button style={button(C.blue, "sm")} disabled={running || !avail || !ready || !on} onClick={() => run("r:" + kind, () => runAutomation(kind), "Run finished.")}>
        {busy === "r:" + kind ? "Running..." : "Run now"}
      </button>
    </div>
  );

  return (
    <section style={box("#fff", 3)}>
      <h2 style={sectionTitle}>Automation</h2>
      {!avail && <p style={{ ...small, fontWeight: 800, color: C.amber }}>Automation status is unavailable. Controls are disabled until the connection is restored.</p>}
      {!ready && <p style={{ ...small, fontWeight: 800 }}>Connect Google and choose the HOD profile first.</p>}
      {error && <div style={box("#FFC2C2", 0)} role="alert"><b style={{ wordBreak: "break-word" }}>{error}</b></div>}
      {notice && <div style={box(C.mint, 0)} role="status"><b>{notice}</b></div>}
      <p style={small}>Last run: {st.lastRun ? when(st.lastRun) : "never"}{st.busyUntil > Date.now() ? ` · busy until ${when(st.busyUntil)}` : ""}</p>
      {st.lastError && <p style={{ ...small, color: "#B00" }}>Last error: {st.lastError}</p>}

      <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
        {ctl("publishing", st.publishingEnabled, "Photo and event publishing", `Up to ${st.dailyPhotos} photos per day in total. Events posted ${st.eventLeadDays} days ahead.`)}
        {ctl("reviews", st.reviewsEnabled, "Review replies", `Reviews from ${st.reviewStart} onward. Max ${st.reviewBatch} per batch.`)}
      </div>

      <div style={{ ...box(C.paper, 0), marginTop: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <b>Queue</b> <span style={chip("#fff")}>{q.photos} photos</span> <span style={chip("#fff")}>{q.events} events</span>
          {q.scanPending && <span style={chip(C.cream)}>Scan in progress</span>}
          <p style={small}>{q.month ? `Queued month ${q.month}. ` : ""}{q.detail}</p>
        </div>
        <button style={button(C.green, "sm")} disabled={running || !avail || !ready} onClick={() => run("scan", () => scanAutomationQueue(month), "Queue scan step done.")}>
          {busy === "scan" ? "Scanning..." : q.scanPending && q.month === month ? `Continue scan (${month})` : `Scan queue for ${month}`}
        </button>
      </div>

      <h3 style={{ margin: "18px 0 6px", fontSize: 16, fontWeight: 900 }}>Reply templates</h3>
      <div style={{ display: "grid", gap: 10 }}>
        {TONES.map(k => (
          <label key={k}><span style={fieldLabel}>{k[0].toUpperCase() + k.slice(1)}</span>
            <textarea value={tpl[k]} disabled={running || !avail} rows={2} onChange={e => setTpl(t => ({ ...t, [k]: e.target.value }))}
              style={{ ...input, width: "100%", fontSize: 14, resize: "vertical" }} /></label>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        <button style={button(C.yellow, "sm")} disabled={running || !dirty || !avail || TONES.some(k => !tpl[k].trim())}
          onClick={() => run("tpl", () => saveGoogleReplyTemplates({ positive: tpl.positive.trim(), neutral: tpl.neutral.trim(), negative: tpl.negative.trim() }), "Templates saved.")}>
          {busy === "tpl" ? "Saving..." : "Save templates"}</button>
        {dirty && <button style={button("#fff", "sm")} disabled={running} onClick={() => setTpl(st.templates)}>Discard</button>}
        <button style={button(C.pink, "sm")} disabled={running || !avail || !ready} onClick={loadPreview}>{busy === "preview" ? "Loading..." : "Preview replies"}</button>
      </div>
      {preview && (
        <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
          {preview.reviews.length === 0 && <p style={small}>No reviews waiting for a reply.</p>}
          {preview.reviews.map(r => (
            <div key={r.id} style={{ ...box(C.paper, 0), margin: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 800 }}>{r.stars} stars · {r.created}</div>
              <div style={{ fontSize: 13, marginTop: 4 }}>{r.text || "(no text)"}</div>
              <div style={{ fontSize: 13, fontWeight: 700, marginTop: 6 }}>Reply: {r.reply}</div>
            </div>
          ))}
          {preview.hasMore && <p style={small}>More reviews pending beyond this batch.</p>}
        </div>
      )}

      <h3 style={{ margin: "18px 0 6px", fontSize: 16, fontWeight: 900 }}>Activity</h3>
      {st.activity.length === 0 && <p style={small}>No activity yet.</p>}
      <div style={{ display: "grid", gap: 6 }}>
        {st.activity.map(a => {
          const bg = a.state === "failed" ? "#FFC2C2" : a.state === "unknown" ? C.cream : "#fff";
          const open = openAct === a.id;
          return (
            <div key={a.id} style={{ ...box(bg, 0), margin: 0, padding: 10 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span style={chip("#fff")}>{a.kind}</span><span style={chip("#fff")}>{a.state}</span>
                <b style={{ flex: 1, minWidth: 140, wordBreak: "break-word" }}>{a.title}</b>
                <span style={{ fontSize: 12, fontWeight: 600 }}>{when(a.at)}</span>
                {(a.detail || a.reply || a.providerName) && <button style={button("#fff", "sm")} onClick={() => setOpenAct(open ? null : a.id)}>{open ? "Hide" : "Details"}</button>}
                {a.state === "failed" && <button style={button(C.yellow, "sm")} disabled={running || !avail}
                  onClick={() => run("retry:" + a.id, () => retryGoogleActivity(a.id), "Retry queued.")}>{busy === "retry:" + a.id ? "Retrying..." : "Retry"}</button>}
              </div>
              {a.state === "unknown" && <p style={small}>Outcome unknown. Check Google directly; not retried to avoid duplicates.</p>}
              {open && <div style={{ fontSize: 12, fontWeight: 600, marginTop: 6, wordBreak: "break-word" }}>
                {a.detail && <div>{a.detail}</div>}{a.reply && <div>Reply: {a.reply}</div>}{a.providerName && <div style={{ opacity: 0.6 }}>{a.providerName}</div>}
              </div>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
