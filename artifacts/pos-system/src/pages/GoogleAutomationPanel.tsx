import { useEffect, useRef, useState } from "react";
import {
  automationStatus, toggleAutomation, runAutomation, scanAutomationQueue, previewGoogleReplies,
  saveGoogleReplyTemplates, retryGoogleActivity,
  type AutomationKind, type GbpAutomationStatus, type GbpReviewPreview, type GbpSession,
} from "@/lib/gbp-automation";
import { C, button, chip, fieldLabel, input } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import { ErrorBox, when } from "./gbp-parts";
import { Block, Fold } from "./gbp-dashboard";

type T = GbpAutomationStatus["templates"];
const TONES = ["positive", "neutral", "negative"] as const;
const small: React.CSSProperties = { fontSize: 12.5, fontWeight: 600, margin: "4px 0 0" };

// Shared automation state. One read on mount; no polling. "Refresh results" re-reads the saved summary.
export function useGbpAutomation() {
  const [st, setSt] = useState<GbpAutomationStatus | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [unavailable, setUnavailable] = useState(false);

  async function run(key: string, fn: () => Promise<GbpAutomationStatus>, ok?: string | ((s: GbpAutomationStatus) => string)): Promise<void> {
    setBusy(key); setError(""); setNotice("");
    try {
      const s = await fn(); setSt(s); setUnavailable(false);
      if (ok) setNotice(typeof ok === "function" ? ok(s) : ok);
    } catch (e: any) { setError(e?.message || "Request failed."); if (key === "load") setUnavailable(true); }
    finally { setBusy(""); }
  }
  const runRef = useRef(run); runRef.current = run;
  useEffect(() => { runRef.current("load", automationStatus); }, []);
  return { st, busy, error, notice, unavailable, run, setError, setBusy };
}
export type GbpAuto = ReturnType<typeof useGbpAutomation>;

function sessionText(kind: AutomationKind, s: GbpSession | undefined, since: number) {
  if (!s || s.finishedAt < since) return "Run requested. No finished session summary is saved yet; press Refresh results shortly.";
  const parts = kind === "reviews"
    ? [`${s.replied} replied`, `${s.failed} failed`, `${s.skipped} skipped`]
    : [`${s.submitted} submitted`, `${s.live} live`, `${s.failed} failed`, `${s.skipped} skipped`];
  return `${kind === "publishing" ? "Publishing" : "Review"} session finished ${when(s.finishedAt)}: ${parts.join(", ")}.${s.error ? ` Error: ${s.error}` : ""}`;
}

export function AutomationControls({ a, ready, month }: { a: GbpAuto; ready: boolean; month: string }) {
  const { st, busy, run, unavailable } = a;
  const running = busy !== "";
  const avail = !!st?.available && !unavailable;
  const now = Date.now();

  async function toggle(kind: AutomationKind, enable: boolean) {
    if (enable) {
      const l = st?.dailyLimits;
      const ok = await metaConfirm({
        title: kind === "publishing" ? "Start public posting to Google?" : "Start public review replies?",
        lines: kind === "publishing"
          ? [`Two sessions daily at 8 AM and 6 PM IST. The morning session uses the full remaining daily allowance (${l ? `${l.people} people, ${l.food} food, ${l.ambience} ambience photos, ${l.videos} videos` : "per category limits"}); the evening session catches anything remaining or newly added.`,
             `Event posts go up ${st?.eventLeadDays ?? 4} days ahead. Everything is posted PUBLICLY on the HOD Google profile.`,
             "People photos work oldest month first; unfinished months carry over. You can pause any time; already-posted items stay live."]
          : [`ALL unanswered reviews, including older reviews, get PUBLIC replies from your templates at ${st?.reviewSchedule || "8 AM and 6 PM IST"}. Existing replies are preserved.`,
             `Up to ${st?.reviewBatch ?? 5} per batch, max ${st?.reviewSessionLimit ?? 50} per session; the rest continue next session.`,
             "Check the preview and templates in the Reviews block first. You can pause any time."],
        okLabel: "Start", tone: "danger",
      });
      if (!ok) return;
    }
    run("t:" + kind, () => toggleAutomation(kind, enable), `${kind === "publishing" ? "Publishing" : "Review replies"} ${enable ? "enabled" : "paused"}.`);
  }

  function runNow(kind: AutomationKind) {
    const since = Date.now();
    run("r:" + kind, () => runAutomation(kind), s => sessionText(kind, s.dashboard?.sessions?.[kind], since));
  }

  if (!st) return (
    <Block index="00" title="Automation" id="automation">
      {busy === "load" ? <div style={{ height: 48, background: C.paper, border: "2px solid #000", borderRadius: 8 }} aria-label="Loading" /> : <>
        <p style={small}>Cannot load automation status{a.error ? `: ${a.error}` : "."} Existing jobs may still be running. Restore the connection to check or pause them.</p>
        <button data-testid="button-retry-automation" style={{ ...button("#fff", "sm"), marginTop: 8 }} onClick={() => run("load", automationStatus)}>Retry</button>
      </>}
    </Block>
  );

  const dash = st.dashboard;
  const processing = st.busyUntil > now;
  const ctl = (kind: AutomationKind, on: boolean, label: string) => {
    const sess = dash?.sessions?.[kind];
    const badge = on ? { t: "Enabled", bg: C.mint } : { t: "Paused", bg: C.paper };
    return (
      <div style={{ border: "2px solid #000", borderRadius: 8, background: "#fff", padding: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <b style={{ fontSize: 15 }}>{label}</b> <span data-testid={`status-${kind}`} style={chip(badge.bg)}>{badge.t}</span>
          <p style={small}>{sess ? `Last session ${when(sess.finishedAt)}: ${kind === "reviews" ? `${sess.replied} replied` : `${sess.submitted} submitted, ${sess.live} live`}, ${sess.failed} failed, ${sess.skipped} skipped.${sess.error ? ` Error: ${sess.error}` : ""}` : "No session recorded yet."}</p>
        </div>
        <button data-testid={`button-toggle-${kind}`} style={button(on ? "#fff" : C.yellow, "sm")} disabled={(!on && running) || !avail || !ready} onClick={() => toggle(kind, !on)}>
          {busy === "t:" + kind ? "Saving..." : on ? "Pause" : "Start"}
        </button>
        <button data-testid={`button-run-${kind}`} style={button(C.blue, "sm")} disabled={running || !avail || !ready || !on} onClick={() => runNow(kind)}>
          {busy === "r:" + kind ? "Running..." : "Run now"}
        </button>
      </div>
    );
  };

  return (
    <Block index="00" title="Automation" id="automation"
      sub={dash ? `Results as of ${when(dash.at)}${dash.nextRun ? ` · next session ${when(dash.nextRun)}` : ""}` : "Sessions at 8 AM and 6 PM IST · no saved results yet"}
      right={<>{processing && <span data-testid="status-processing" style={chip(C.yellow)}>Session processing until {when(st.busyUntil)}</span>}<button data-testid="button-refresh-results" style={button("#fff", "sm")} disabled={running} onClick={() => run("refresh", automationStatus, "Results refreshed from the saved summary.")}>{busy === "refresh" ? "Refreshing..." : "Refresh results"}</button></>}>
      {a.error && <div style={{ marginBottom: 12 }}><ErrorBox error={a.error} lift={0} /></div>}
      {a.notice && <div role="status" data-testid="text-automation-notice" style={{ border: "2px solid #000", borderRadius: 8, background: C.mint, padding: 10, marginBottom: 12, fontWeight: 800, fontSize: 13 }}>{a.notice}</div>}
      {!avail && <p style={{ ...small, fontWeight: 800 }}>Automation status is unavailable. Restore the connection before changing controls.</p>}
      {!ready && <p style={{ ...small, fontWeight: 800 }}>Connect Google and choose the HOD profile to enable automation.</p>}
      <div style={{ display: "grid", gap: 10 }}>
        {ctl("publishing", st.publishingEnabled, "Photos, videos and event posts")}
        {ctl("reviews", st.reviewsEnabled, "Review replies")}
      </div>
      {dash?.policy && <p style={small}>{dash.policy}</p>}
      {st.lastError && <p style={{ ...small, color: "#B00" }}>Last error: {st.lastError}</p>}
      <Fold title="Technical details" testId="toggle-automation-tech">
        <p style={small}>Last run: {st.lastRun ? when(st.lastRun) : "never"}{processing ? ` · busy until ${when(st.busyUntil)}` : ""}</p>
        {dash?.coordinates && <p style={{ ...small, fontFamily: "ui-monospace,monospace" }}>Photo location {dash.coordinates.latitude.toFixed(6)}, {dash.coordinates.longitude.toFixed(6)}</p>}
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ ...small, flex: 1 }}>Manual source scan step for {month}. Sessions scan automatically; this only reads sources and never posts.</span>
          <button data-testid="button-scan-queue" style={button(C.green, "sm")} disabled={running || !avail || !ready} onClick={() => run("scan", () => scanAutomationQueue(month), "Scan step requested. Nothing was posted; press Refresh results to see the saved summary.")}>
            {busy === "scan" ? "Scanning..." : `Scan ${month}`}
          </button>
        </div>
      </Fold>
    </Block>
  );
}

export function retryRow(a: GbpAuto, id: string) {
  a.run("retry:" + id, () => retryGoogleActivity(id), "Retry queued for the next session.");
}

export function ReviewSettings({ a, ready }: { a: GbpAuto; ready: boolean }) {
  const { st, busy, run } = a;
  const [tpl, setTpl] = useState<T>(st?.templates || { positive: "", neutral: "", negative: "" });
  const [preview, setPreview] = useState<GbpReviewPreview | null>(null);
  const seen = useRef(st?.templates);
  useEffect(() => { if (st && st.templates !== seen.current) { seen.current = st.templates; setTpl(st.templates); } }, [st]);
  if (!st) return <p style={small}>Templates load with automation status.</p>;
  const running = busy !== "";
  const avail = st.available && !a.unavailable;
  const dirty = TONES.some(k => st.templates[k] !== tpl[k]);
  async function loadPreview() {
    a.setBusy("preview"); a.setError("");
    try { setPreview(await previewGoogleReplies()); } catch (e: any) { a.setError(e?.message || "Preview failed."); }
    finally { a.setBusy(""); }
  }
  return (
    <>
      <p style={small}>All unanswered reviews, including older ones, at {st.reviewSchedule || "8 AM and 6 PM IST"}. Up to {st.reviewBatch} per batch, {st.reviewSessionLimit} per session.</p>
      {TONES.map(k => (
        <label key={k}><span style={fieldLabel}>{k[0].toUpperCase() + k.slice(1)} template</span>
          <textarea data-testid={`input-template-${k}`} value={tpl[k]} disabled={running || !avail} rows={2} onChange={e => setTpl(t => ({ ...t, [k]: e.target.value }))}
            style={{ ...input, width: "100%", fontSize: 14, resize: "vertical" }} /></label>
      ))}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button data-testid="button-save-templates" style={button(C.yellow, "sm")} disabled={running || !dirty || !avail || TONES.some(k => !tpl[k].trim())}
          onClick={() => run("tpl", () => saveGoogleReplyTemplates({ positive: tpl.positive.trim(), neutral: tpl.neutral.trim(), negative: tpl.negative.trim() }), "Templates saved.")}>
          {busy === "tpl" ? "Saving..." : "Save templates"}</button>
        {dirty && <button style={button("#fff", "sm")} disabled={running} onClick={() => setTpl(st.templates)}>Discard</button>}
        <button data-testid="button-preview-replies" style={button(C.pink, "sm")} disabled={running || !avail || !ready} onClick={loadPreview}>{busy === "preview" ? "Loading..." : "Preview replies"}</button>
      </div>
      {preview && (
        <div style={{ display: "grid", gap: 8 }}>
          {preview.reviews.length === 0 && <p style={small}>No reviews waiting for a reply.</p>}
          {preview.reviews.map(r => (
            <div key={r.id} style={{ border: "2px solid #000", borderRadius: 8, background: "#fff", padding: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 800 }}>{r.stars} stars · {r.created}</div>
              <div style={{ fontSize: 13, marginTop: 4 }}>{r.text || "(no text)"}</div>
              <div style={{ fontSize: 13, fontWeight: 700, marginTop: 6 }}>Reply: {r.reply}</div>
            </div>
          ))}
          {preview.hasMore && <p style={small}>More reviews pending beyond this batch.</p>}
        </div>
      )}
    </>
  );
}
