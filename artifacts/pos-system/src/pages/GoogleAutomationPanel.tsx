import { useEffect, useRef, useState } from "react";
import {
  automationStatus, toggleAutomation, runAutomation, scanAutomationQueue,
  retryGoogleActivity,
  type AutomationKind, type GbpAutomationStatus, type GbpSession,
} from "@/lib/gbp-automation";
import { C, button, chip } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import { ErrorBox, when } from "./gbp-parts";
import { Block, Fold } from "./gbp-dashboard";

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
  return `${kind === "publishing" ? "Publishing" : "Review"} ${s.error || s.failed ? "run needs attention" : "run finished"}: ${parts.join(", ")}.${s.note ? ` ${s.note}` : ""}${s.error ? ` Error: ${s.error}` : ""}`;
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
          : [`ALL unanswered reviews, including older reviews, get PUBLIC AI-written replies (max 260 AI attempts/day, no generic fallback) at ${st?.reviewSchedule || "8 AM and 6 PM IST"}. Existing replies are preserved.`,
             `Up to 100 successful replies per slot, 200 per day. New reviews first, then older history; remaining work continues automatically next session.`,
             "Failed generations are skipped, never replaced with template text. You can pause any time."],
        okLabel: "Start", tone: "danger",
      });
      if (!ok) return;
    }
    run("t:" + kind, () => toggleAutomation(kind, enable), `${kind === "publishing" ? "Publishing" : "Review replies"} ${enable ? "enabled" : "paused"}.`);
  }

  function runNow(kind: AutomationKind) {
    const since = Date.now();
    run("r:" + kind, () => runAutomation(kind), s => {
      const receipt=s.dashboard?.sessions?.[kind];
      const text=sessionText(kind,receipt,since);
      if(receipt&&receipt.finishedAt>=since&&(receipt.failed>0||receipt.error))throw new Error(text);
      return text;
    });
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
    const badge = on ? { t: "Enabled", bg: C.mint } : { t: "Paused", bg: C.paper };
    return (
      <div style={{ border: "2px solid #000", borderRadius: 8, background: "#fff", padding: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <b style={{ fontSize: 15 }}>{label}</b> <span data-testid={`status-${kind}`} style={chip(badge.bg)}>{badge.t}</span>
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
      sub={`Sessions at 8 AM and 6 PM IST${dash?.nextRun ? ` · next ${when(dash.nextRun)}` : ""}`}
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
  return a.run("retry:" + id, () => retryGoogleActivity(id), "Retry queued for the next session.");
}

export function ReviewSettings({ a }: { a: GbpAuto; ready?: boolean }) {
  const { st } = a;
  if (!st) return <p style={small}>Reply settings load with automation status.</p>;
  return (
    <div data-testid="text-ai-replies" style={{ border: "2px solid #000", borderRadius: 8, background: C.pink, padding: "10px 12px" }}>
      <b style={{ fontSize: 14 }}>Replies are written by AI per review</b>
      <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12.5, fontWeight: 700 }}>
        <li>Up to 100 replies at 8 AM and 100 at 6 PM. New reviews first, then older unanswered reviews. No repeated clicks needed.</li>
        <li>Safety limit: 130 attempts per slot, 260 AI attempts per day. Failed service calls stop early; time limits may reduce the total.</li>
        <li>No web search. Each reply uses only the review itself.</li>
        <li>If generation fails, that review is not answered. No generic fallback text is ever posted.</li>
      </ul>
      <p style={{ ...small, marginTop: 6 }}>Schedule: {st.reviewSchedule || "8 AM and 6 PM IST"}, all unanswered reviews including older ones.</p>
    </div>
  );
}
