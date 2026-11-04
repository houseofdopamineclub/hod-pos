import { useEffect, useRef, useState } from "react";
import {
  automationStatus, toggleAutomation, runAutomation, scanAutomationQueue, previewGoogleReplies,
  saveGoogleReplyTemplates, retryGoogleActivity,
  type AutomationKind, type GbpAutomationStatus, type GbpReviewPreview,
} from "@/lib/gbp-automation";
import { C, box, button, chip, fieldLabel, input } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import { ErrorBox, PinkHead, when } from "./gbp-parts";

type T = GbpAutomationStatus["templates"];
const TONES = ["positive", "neutral", "negative"] as const;
const small: React.CSSProperties = { fontSize: 12, fontWeight: 600, margin: "4px 0 0" };

export default function GoogleAutomationPanel({ month, ready, refreshKey = 0, onStatus }: { month: string; ready: boolean; refreshKey?: number; onStatus?: (s: GbpAutomationStatus) => void }) {
  const onStatusRef = useRef(onStatus); onStatusRef.current = onStatus;
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<GbpAutomationStatus | null>(null);
  const [tpl, setTpl] = useState<T>({ positive: "", neutral: "", negative: "" });
  const [preview, setPreview] = useState<GbpReviewPreview | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [openAct, setOpenAct] = useState<string | null>(null);

  function apply(s: GbpAutomationStatus) { setSt(s); setTpl(s.templates); onStatusRef.current?.(s); }

  async function run(key: string, fn: () => Promise<GbpAutomationStatus>, ok?: string) {
    setBusy(key); setError(""); setNotice("");
    try { apply(await fn()); setUnavailable(false); if (ok) setNotice(ok); }
    catch (e: any) { setError(e?.message || "Request failed."); if (key === "load") setUnavailable(true); }
    finally { setBusy(""); }
  }
  useEffect(() => { run("load", automationStatus); }, []);
  useEffect(() => { if (refreshKey) automationStatus().then(apply).catch(() => {}); }, [refreshKey]);

  const running = busy !== "";
  const avail = !!st?.available && !unavailable;
  const dirty = !!st && TONES.some(k => st.templates[k] !== tpl[k]);

  async function toggle(kind: AutomationKind, enable: boolean) {
    if (enable) {
      const ok = await metaConfirm({
        title: kind === "publishing" ? "Start public posting to Google?" : "Start public review replies?",
        lines: kind === "publishing"
          ? [`Daily maximum ${st?.dailyLimits ? `${st.dailyLimits.people} people, ${st.dailyLimits.food} food, ${st.dailyLimits.ambience} ambience photos and ${st.dailyLimits.videos} videos` : "per category limits"}, plus events ${st?.eventLeadDays ?? 4} days ahead, will be posted PUBLICLY on the HOD Google profile.`, `People photos work through the monthly backlog from ${st?.peopleMonth || "Sept 2026"}; unfinished months carry over, nothing is dropped at month end.`, "You can pause at any time. Already-posted items stay live."]
          : [`ALL unanswered reviews, including older reviews, will get PUBLIC replies using your templates at ${st?.reviewSchedule || "8 AM and 6 PM IST"}. Existing replies will be preserved.`, `Up to ${st?.reviewBatch ?? 5} per batch, max ${st?.reviewSessionLimit ?? 50} per session; any more continue in the next session.`, "Check the preview and templates first. You can pause at any time."],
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
    <section style={box("#fff", 2)}>
      <PinkHead size={17}>Automation</PinkHead>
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

  const lim = st.dailyLimits;
  return (
    <section style={box("#fff", 2)}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <PinkHead>Automation</PinkHead>
        <span style={chip(st.publishingEnabled ? C.mint : C.paper)}>Publishing {st.publishingEnabled ? "enabled" : "paused"}</span>
        <span style={chip(st.reviewsEnabled ? C.mint : C.paper)}>Reviews {st.reviewsEnabled ? "enabled" : "paused"}</span>
        <button style={{ ...button("#fff", "sm"), marginLeft: "auto" }} aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? "Hide details" : "Show details"}</button>
      </div>
      <div style={{ ...box(C.paper, 0), margin: "12px 0 0", borderStyle: "solid" }}>
        <span style={fieldLabel}>People backlog</span>
        <b style={{ fontSize: 15 }}>Working on {st.peopleMonth || "Sept 2026"}</b>
        <p style={small}>Monthly People photos post oldest month first, from Sept 2026 onward. Unfinished months carry over at rollover; nothing is abandoned.</p>
      </div>
      {error && <div style={{ marginTop: 12 }}><ErrorBox error={error} lift={0} /></div>}
      {notice && <div style={{ ...box(C.mint, 0), marginTop: 12 }} role="status"><b>{notice}</b></div>}
      {!avail && <p style={{ ...small, fontWeight: 800 }}>Automation status is unavailable. Restore the connection before changing controls.</p>}
      {!ready && <p style={{ ...small, fontWeight: 800 }}>Connect Google and choose HOD to enable automation.</p>}
      {open && <>
      <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
        {ctl("publishing", st.publishingEnabled, "Photo, video and event publishing", lim ? `Per day: ${lim.people} people, ${lim.food} food, ${lim.ambience} ambience, ${lim.videos} videos. Events ${st.eventLeadDays} days ahead.` : `Up to ${st.dailyPhotos} photos per day. Events ${st.eventLeadDays} days ahead.`)}
        {ctl("reviews", st.reviewsEnabled, "Review replies", `All unanswered reviews, including older reviews, at ${st.reviewSchedule || "8 AM and 6 PM IST"}. Up to ${st.reviewBatch} per batch, session limit ${st.reviewSessionLimit}; the rest continue next session.`)}
      </div>
      <p style={small}>Last run: {st.lastRun ? when(st.lastRun) : "never"}{st.busyUntil > Date.now() ? ` · busy until ${when(st.busyUntil)}` : ""}</p>
      {st.lastError && <p style={{ ...small, color: "#B00" }}>Last error: {st.lastError}</p>}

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

      <div style={{ margin: "18px 0 6px" }}><PinkHead size={16}>Reply templates</PinkHead></div>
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

      <div style={{ margin: "18px 0 6px" }}><PinkHead size={16}>Activity</PinkHead></div>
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
      </>}
    </section>
  );
}
