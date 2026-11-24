import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./story-studio.css";
import StoryPromoUpload from "./StoryPromoUpload";
import {
  DEFAULT_SETTINGS, REVIEW_URL_PREFIX, dropMedia, istToday, storyMedia, storyRequest,
  type Batch, type SourceScan, type Story, type StorySettings, type StudioStatus,
} from "@/lib/story-studio";

type Tab = "review" | "approved" | "posted" | "all";
const TABS: [Tab, string][] = [["review", "To review"], ["approved", "Approved"], ["posted", "Posted"], ["all", "All"]];
const STATUS_LABEL: Record<Story["status"], string> = { draft: "To review", approved: "Approved", rejected: "Rejected", changes_requested: "Changes requested", marked_posted: "Marked posted", publishing: "Publishing", published: "Published", publish_unknown: "Check Instagram" };
const inTab = (s: Story, t: Tab) => t === "all" ? true : t === "review" ? s.status === "draft" || s.status === "changes_requested" : t === "approved" ? s.status === "approved" || s.status === "publishing" || s.status === "publish_unknown" : s.status === "marked_posted" || s.status === "published";
const QUARTERS = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);
const fmtDate = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }); };

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export default function StoryStudio() {
  const [date, setDate] = useState(istToday());
  const [status, setStatus] = useState<StudioStatus | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [tab, setTab] = useState<Tab>("review");
  const [count, setCount] = useState(7);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewer, setViewer] = useState<Story | null>(null);
  const [editing, setEditing] = useState<Story | null>(null);
  const [share, setShare] = useState<{ url: string; expiresAt: number } | null>(null);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [ig, setIg] = useState<{ ready: boolean; reason?: string; username?: string } | null>(null);
  const [publishIds, setPublishIds] = useState<string[] | null>(null);
  const seq = useRef(0);
  const dateRef = useRef(date);
  dateRef.current = date;

  const load = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true); setError("");
    try {
      const r = await storyRequest<StudioStatus>("status", { date });
      if (my !== seq.current) return;
      setStatus(r); setBatch(r.batch); setCount(r.settings?.count || 7); setSelected(new Set()); setShare(null);
    } catch (e) { if (my === seq.current) setError((e as Error).message); }
    finally { if (my === seq.current) setLoading(false); }
  }, [date]);
  useEffect(() => { load(); }, [load]);
  const igConfigured = !!status?.instagramConfigured;
  useEffect(() => {
    if (!igConfigured) { setIg(null); return; }
    storyRequest<{ instagram: { ready: boolean; reason?: string; username?: string } }>("instagramAccount").then((r) => setIg(r.instagram)).catch(() => setIg({ ready: false, reason: "Instagram account could not be verified." }));
  }, [igConfigured]);

  const refreshBatch = useCallback(async (id: string) => {
    const my = seq.current; const forDate = dateRef.current;
    const r = await storyRequest<{ batch: Batch }>("batch", { batchId: id });
    if (my !== seq.current || forDate !== dateRef.current) return;
    setBatch(r.batch);
  }, []);

  // Poll: 5s while building, 30s otherwise (only while tab visible).
  const batchId = batch?.id; const bStatus = batch?.status;
  useEffect(() => {
    if (!batchId) return;
    const building = bStatus === "queued" || bStatus === "generating";
    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      refreshBatch(batchId).catch(() => undefined);
    }, building || busy === "publish" ? 5000 : 30000);
    return () => clearInterval(t);
  }, [batchId, bStatus, refreshBatch, busy]);

  const expired = !!batch && batch.date < istToday();
  const canMutate = !!batch && batch.status === "ready" && !expired && !busy;
  const stories = batch?.stories || [];

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label); setError(""); setNotice("");
    try { await fn(); }
    catch (e) {
      const msg = (e as Error).message;
      if (/revision|conflict|stale|changed/i.test(msg) && batch) {
        setError(`${msg} The batch was reloaded with the latest version.`);
        refreshBatch(batch.id).catch(() => undefined);
      } else setError(msg);
    } finally { setBusy(""); }
  }

  const mutateBatch = (label: string, action: string, fields: Record<string, unknown>, ok?: string) => batch && run(label, async () => {
    const r = await storyRequest<{ batch: Batch }>(action, { batchId: batch.id, revision: batch.revision, ...fields });
    setBatch(r.batch); if (ok) setNotice(ok);
  });

  const generate = () => run("generate", async () => {
    const r = await storyRequest<{ batchId: string }>("generate", { date, count });
    setShare(null); setSelected(new Set());
    await refreshBatch(r.batchId);
    setNotice("Batch queued. Stories appear here as soon as they are built.");
  });

  const decide = (ids: string[], decision: "approved" | "rejected" | "changes_requested", note?: string) =>
    mutateBatch("decide", "decide", { ids, decision, ...(note ? { note } : {}) }, ids.length > 1 ? `${ids.length} stories updated.` : undefined)?.then(() => setSelected(new Set()));

  const move = (id: string, dir: -1 | 1) => {
    if (!batch) return;
    const ids = batch.stories.map((s) => s.id); const i = ids.indexOf(id); const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    mutateBatch("reorder", "reorder", { ids });
  };

  const counts = useMemo(() => Object.fromEntries(TABS.map(([t]) => [t, stories.filter((s) => inTab(s, t)).length])) as Record<Tab, number>, [stories]);
  const visible = stories.filter((s) => inTab(s, tab));
  const selectable = visible.filter((s) => s.status === "draft" || s.status === "changes_requested");

  return (
    <div className="ss" data-testid="page-story-studio">
      <section className="ss-box ss-hero">
        <div className="ss-brand">
          <img src="/story-studio-logo.png" alt="HOD" />
          <div><h2>Story Studio</h2><p>Daily Instagram Stories, approved on your phone.</p></div>
        </div>
        <div className="ss-row">
          <label className="ss-lbl">Date<input className="ss-in" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} data-testid="input-date" /></label>
          <label className="ss-lbl">Stories<select className="ss-in" value={count} onChange={(e) => setCount(Number(e.target.value))} data-testid="select-count">{[5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
          <button className="ss-btn pink" style={{ alignSelf: "flex-end" }} disabled={!!busy || loading || date < istToday() || bStatus === "queued" || bStatus === "generating"} onClick={generate} data-testid="button-generate">
            {busy === "generate" ? "Queuing..." : batch ? "Generate new batch" : "Generate batch"}
          </button>
        </div>
      </section>

      <div className="ss-notice" data-testid="text-manual-notice">
        {ig?.ready
          ? <><b>Publishing to @{ig.username}.</b> Approval alone never posts. Publish needs a second confirm and sends only approved Stories. Music and link stickers cannot be added by the API: download those Stories and post from the app.</>
          : <><b>Manual publishing.</b> {ig?.reason || "Instagram publishing is not set up."} Download approved Stories and share them from the HOD Instagram app. "Marked posted" is staff confirmation.</>}
      </div>

      {error && <div className="ss-err" data-testid="text-error"><span>{error}</span><button className="ss-btn sm" onClick={load}>Refresh status</button></div>}
      {notice && <div className="ss-ok" data-testid="text-notice">{notice}</div>}
      {status?.schedule?.status === "failed" && <div className="ss-err">Daily preparation for {status.schedule.date} failed: {status.schedule.error || "check source setup"}. No automatic retry will send duplicate notifications. Correct the setup and generate a batch manually.</div>}

      {loading && !status ? (
        <div className="ss-grid">{[0, 1, 2].map((i) => <div key={i} className="ss-card"><div className="ss-media ss-skel" /><div className="ss-body"><div className="ss-skel" style={{ height: 14, borderRadius: 4 }} /></div></div>)}</div>
      ) : !batch ? (
        status && <div className="ss-empty" data-testid="empty-batch"><h3>No batch for {fmtDate(date)}</h3><p>{date < istToday() ? "This date has passed. Past batches are read-only and none was created." : "Choose how many Stories you want and press Generate. Creatives are built from HOD templates, published events and authorised Drive media."}</p></div>
      ) : (
        <>
          <BatchBar batch={batch} expired={expired} busy={busy} share={share} setShare={setShare} run={run} onNotify={() => setNotifyOpen(true)} notifyReady={!!status?.settings.notifyEnabled} setNotice={setNotice} />
          {batch.warnings?.length > 0 && <div className="ss-warn">{batch.warnings.map((w, i) => <div key={i}>{w}</div>)}</div>}
          {batch.status === "failed" ? (
            <div className="ss-err" data-testid="status-failed"><span>Generation failed: {batch.error || "unknown error"}. Nothing was published.</span><button className="ss-btn pink sm" disabled={!!busy || expired} onClick={generate}>Regenerate batch</button></div>
          ) : batch.status !== "ready" && !stories.some((x) => x.revising) ? (
            <div className="ss-empty" data-testid="status-generating"><h3>{batch.status === "queued" ? "Queued" : "Building Stories"}</h3><p>Checking every 5 seconds. You can leave this page; the batch keeps building.</p></div>
          ) : (
            <>
              <div className="ss-row" style={{ justifyContent: "space-between" }}>
                <div className="ss-tabs" role="tablist">{TABS.map(([t, l]) => <button key={t} role="tab" className="ss-tab" aria-selected={tab === t} onClick={() => { setTab(t); setSelected(new Set()); }} data-testid={`tab-${t}`}>{l}<span>{counts[t]}</span></button>)}</div>
                {selectable.length > 0 && !expired && (
                  <div className="ss-row">
                    <button className="ss-btn sm" onClick={() => setSelected(selected.size === selectable.length ? new Set() : new Set(selectable.map((s) => s.id)))} data-testid="button-select-all">{selected.size === selectable.length ? "Clear" : "Select all"}</button>
                    <button className="ss-btn ok sm" disabled={!selected.size || !canMutate} onClick={() => decide([...selected], "approved")} data-testid="button-bulk-approve">Approve selected ({selected.size})</button>
                  </div>
                )}
                {ig?.ready && stories.some((s) => s.status === "approved") && !expired && (
                  <button className="ss-btn dark sm" disabled={!canMutate} onClick={() => setPublishIds(stories.filter((s) => s.status === "approved").map((s) => s.id))} data-testid="button-publish-approved">Publish approved...</button>
                )}
              </div>
              {visible.length === 0 ? (
                <div className="ss-empty"><h3>{tab === "review" ? "All reviewed" : tab === "approved" ? "Nothing approved yet" : tab === "posted" ? "Nothing marked posted" : "No stories"}</h3><p>{tab === "review" ? "Every Story in this batch has a decision." : "Stories land here as they move through review."}</p></div>
              ) : (
                <div className="ss-grid">
                  {visible.map((s) => {
                    const idx = stories.indexOf(s);
                    return <StoryCard key={s.id} s={s} pos={idx} total={stories.length} batch={batch} canMutate={canMutate}
                      selected={selected.has(s.id)} onSelect={(v) => { const n = new Set(selected); if (v) n.add(s.id); else n.delete(s.id); setSelected(n); }}
                      onView={() => setViewer(s)} onEdit={() => setEditing(s)} onMove={(d) => move(s.id, d)}
                      onDecide={(d, note) => decide([s.id], d, note)}
                      onPosted={() => mutateBatch("posted", "markPosted", { id: s.id }, "Marked posted by staff.")}
                      onRequest={(note) => { dropMedia(batch.id, s.id); mutateBatch("request", "requestChange", { id: s.id, note }, "Request received. Supported edits rebuild this Story only; anything else is listed as not applied."); }}
                      onResolve={(outcome) => mutateBatch("resolve", "resolvePublish", { id: s.id, outcome }, outcome === "posted" ? "Recorded as live on Instagram." : "Cleared. You can publish again.")}
                      onRestore={() => { dropMedia(batch.id, s.id); mutateBatch("restore", "restoreOriginal", { id: s.id }, "Original restored. Approve it again when ready."); }}
                      setError={setError} setNotice={setNotice} />;
                  })}
                </div>
              )}
            </>
          )}
        </>
      )}

      {status && <History history={status.history} onPick={setDate} current={date} />}
      {status && <SettingsPanel initial={status.settings} sources={status.sources} onSaved={(s) => setStatus({ ...status, settings: s })} />}

      {viewer && batch && <Viewer s={viewer} batch={batch} onClose={() => setViewer(null)} />}
      {editing && batch && <EditDialog s={editing} onClose={() => setEditing(null)} onSave={(title, body) => run("revise", async () => {
        const r = await storyRequest<{ batchId: string }>("revise", { batchId: batch.id, revision: batch.revision, id: editing.id, title, body });
        dropMedia(batch.id, editing.id); setEditing(null);
        await refreshBatch(r.batchId);
        setNotice("Replacement queued. The edited Story needs a fresh approval.");
      })} busy={busy === "revise"} />}
      {publishIds && batch && <PublishDialog stories={stories.filter((s) => publishIds.includes(s.id))} busy={busy === "publish"} onClose={() => setPublishIds(null)} onConfirm={(ids) => run("publish", async () => {
        let current = batch;
        const results: {id: string; state: string; error?: string}[] = [];
        for (const id of ids) {
          const r = await storyRequest<{ batch: Batch; results: { id: string; state: string; error?: string }[] }>("publish", { batchId: current.id, revision: current.revision, ids: [id], confirm: true });
          current = r.batch; results.push(...r.results); setBatch(current);
        }
        setPublishIds(null);
        const ok = results.filter((x) => x.state === "success").length, bad = results.filter((x) => x.state !== "success");
        if (bad.length) setError(`${ok} published. ${bad.map((x) => x.error).join(" ")}`); else setNotice(`${ok} Stor${ok === 1 ? "y" : "ies"} published to Instagram.`);
      })} />}
      {notifyOpen && batch && status && <NotifyDialog reviewers={status.settings.reviewers.filter((r) => r.consent).length} busy={busy === "notify"} onClose={() => setNotifyOpen(false)} onSend={() => run("notify", async () => {
        const r = await storyRequest<{ results: { recipient: string; status: string }[] }>("notify", { batchId: batch.id });
        setNotifyOpen(false);
        setNotice(`WhatsApp: ${r.results.map((x) => `${x.recipient} ${x.status}`).join(", ") || "no recipients"}.`);
      })} />}
    </div>
  );
}

function BatchBar({ batch, expired, busy, share, setShare, run, onNotify, notifyReady, setNotice }: {
  batch: Batch; expired: boolean; busy: string; share: { url: string; expiresAt: number } | null;
  setShare: (s: { url: string; expiresAt: number } | null) => void; run: (l: string, fn: () => Promise<void>) => void;
  onNotify: () => void; notifyReady: boolean; setNotice: (s: string) => void;
}) {
  const [copyFail, setCopyFail] = useState(false);
  const ready = batch.status === "ready" && !expired;
  return (
    <div className="ss-box" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="ss-row" style={{ justifyContent: "space-between" }}>
        <div className="ss-row">
          <span className="ss-chip st-approved" style={{ background: expired ? "#ddd" : undefined }} data-testid="status-batch">{expired ? "Expired" : batch.status}</span>
          <strong style={{ fontSize: 14 }}>{fmtDate(batch.date)}</strong>
          <span className="ss-meta">rev {batch.revision} · {batch.stories.length} stories · built {new Date(batch.createdAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</span>
        </div>
        <div className="ss-row">
          <button className="ss-btn sm" disabled={!ready || !!busy} onClick={() => run("share", async () => { const r = await storyRequest<{ url: string; expiresAt: number }>("share", { batchId: batch.id }); setShare(r); setCopyFail(false); setNotice("New review link created. All earlier links stopped working."); })} data-testid="button-share">{busy === "share" ? "Creating..." : "New review link"}</button>
          <button className="ss-btn bad sm" disabled={!!busy || expired} onClick={() => run("revoke", async () => { await storyRequest("revoke", { batchId: batch.id }); setShare(null); setNotice("All review links for this batch are revoked."); })} data-testid="button-revoke">Revoke links</button>
          <button className="ss-btn dark sm" disabled={!ready || !!busy || !notifyReady} title={notifyReady ? "" : "Enable WhatsApp notifications in Settings first"} onClick={onNotify} data-testid="button-notify">Send WhatsApp</button>
        </div>
      </div>
      {expired && <div className="ss-meta">This date has passed in IST. The batch is read-only.</div>}
      {share && (
        <div className="ss-row" style={{ alignItems: "stretch" }}>
          <div className="ss-copy" style={{ flex: 1 }} data-testid="text-share-url">{share.url}</div>
          <button className="ss-btn pink sm" onClick={async () => setCopyFail(!(await copyText(share.url)))} data-testid="button-copy-share">Copy</button>
          <span className="ss-meta" style={{ alignSelf: "center" }}>Expires {new Date(share.expiresAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{copyFail ? " · copy blocked, select the text" : ""}</span>
        </div>
      )}
    </div>
  );
}

function useMediaUrl(batch: Batch, s: Story, enabled = true) {
  const [url, setUrl] = useState(""); const [err, setErr] = useState("");
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!enabled || !s.assetPath || s.revising) return;
    let live = true; setErr("");
    storyMedia(batch.id, s.id, batch.revision).then((m) => live && setUrl(m.url)).catch((e) => live && setErr((e as Error).message));
    return () => { live = false; };
  }, [batch.id, batch.status, batch.revision, s.id, s.assetPath, enabled, nonce]);
  const retry = () => { dropMedia(batch.id, s.id); setUrl(""); setNonce((n) => n + 1); };
  return { url, err, retry };
}

function Media({ batch, s, full }: { batch: Batch; s: Story; full?: boolean }) {
  const { url, err, retry } = useMediaUrl(batch, s);
  const tried = useRef(false);
  const onErr = () => { if (!tried.current) { tried.current = true; retry(); } };
  if (s.revising || (!s.assetPath && batch.status !== "ready")) return <div className="ph">Rebuilding...</div>;
  if (err) return <div className="ph">Media unavailable. <button className="ss-btn sm" onClick={(e) => { e.stopPropagation(); retry(); }}>Retry</button></div>;
  if (!url) return <div className="ss-skel" style={{ position: "absolute", inset: 0 }} />;
  return s.type === "video"
    ? <video src={url} muted playsInline loop autoPlay={full} controls={full} preload="metadata" onError={onErr} />
    : <img src={url} alt={s.title} loading="lazy" onError={onErr} />;
}

function StoryCard({ onResolve, s, pos, total, batch, canMutate, selected, onSelect, onView, onEdit, onMove, onDecide, onPosted, onRequest, onRestore, setError, setNotice }: {
  s: Story; pos: number; total: number; batch: Batch; canMutate: boolean; selected: boolean; onResolve: (o: "posted" | "not_posted" | "check") => void;
  onSelect: (v: boolean) => void; onView: () => void; onEdit: () => void; onMove: (d: -1 | 1) => void;
  onDecide: (d: "approved" | "rejected" | "changes_requested", note?: string) => void; onPosted: () => void; onRequest: (note: string) => void; onRestore: () => void;
  setError: (s: string) => void; setNotice: (s: string) => void;
}) {
  const [note, setNote] = useState(""); const [asking, setAsking] = useState(false);
  const [confirmPost, setConfirmPost] = useState(false);
  const [linkFail, setLinkFail] = useState(false);
  const pending = (s.status === "draft" || s.status === "changes_requested") && !s.revising;
  const download = async () => {
    try {
      const m = await storyMedia(batch.id, s.id, batch.revision, true);
      const a = document.createElement("a"); a.href = m.url; a.download = m.filename; a.rel = "noopener noreferrer"; a.target = "_self";
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <article className={`ss-card${selected ? " sel" : ""}`} data-testid={`card-story-${s.id}`}>
      <button className="ss-media" onClick={onView} aria-label={`Open ${s.title} full screen`}>
        <Media batch={batch} s={s} />
        <span className="ss-pos">{pos + 1}</span>
        <span className="ss-kind">{s.kind} · {s.type}</span>
      </button>
      <div className="ss-body">
        <div className="ss-row" style={{ justifyContent: "space-between" }}>
          <span className={`ss-chip st-${s.status}`} data-testid={`status-story-${s.id}`}>{STATUS_LABEL[s.status]}</span>
          {pending && canMutate && <label className="ss-check"><input type="checkbox" checked={selected} onChange={(e) => onSelect(e.target.checked)} data-testid={`check-select-${s.id}`} />Select</label>}
        </div>
        <h3>{s.title}</h3>
        <p>{s.body}</p>
        {s.eventTitle && <div className="ss-meta">{s.eventTitle}{s.eventDate ? ` · ${s.eventDate}` : ""}</div>}
        <div className="ss-meta">Source: {s.sourceLabel}{s.sourceLinks?.map((l, i) => <span key={i}> · <a href={l} target="_blank" rel="noopener noreferrer">link {i + 1}</a></span>)} · Audio: none</div>
        {s.renderError && <div className="ss-err" data-testid={`render-error-${s.id}`}><span>{s.renderError}</span></div>}
        {s.status === "publishing" && <div className="ss-ok" data-testid={`publishing-${s.id}`}>Publishing to Instagram. Do not retry.</div>}
        {s.status === "published" && <div className="ss-ok" data-testid={`published-${s.id}`}>Published to Instagram{s.publish?.mediaId ? ` · media ${s.publish.mediaId}` : ""}.</div>}
        {s.publish?.state === "error" && s.status === "approved" && <div className="ss-err"><span>Last publish failed: {s.publish.error}</span></div>}
        {s.status === "publish_unknown" && (
          <div className="ss-warn" data-testid={`publish-unknown-${s.id}`}>
            <div>{s.publish?.error || "Instagram did not confirm. Open Instagram and check before doing anything else."}</div>
            <div className="ss-row" style={{ marginTop: 6 }}>
              <button className="ss-btn sm" disabled={!canMutate} onClick={() => onResolve("check")}>Check status with Instagram</button>
              <button className="ss-btn dark sm" disabled={!canMutate} onClick={() => onResolve("posted")}>It is live</button>
              <button className="ss-btn sm" disabled={!canMutate} onClick={() => onResolve("not_posted")}>Not on Instagram</button>
            </div>
          </div>
        )}
        {s.revising && <div className="ss-ok" data-testid={`status-revising-${s.id}`}>Rebuilding this Story from the request. Checking every 5 seconds.</div>}
        {s.lastRequest && s.lastRequest.state !== "restored" ? (
          <div className="ss-box" style={{ padding: 8, background: "#fff", fontSize: 12 }} data-testid={`request-${s.id}`}>
            <div><b>Request:</b> {s.lastRequest.note}</div>
            {s.lastRequest.summary && <div className="ss-meta">{s.lastRequest.summary}</div>}
            {s.lastRequest.applied?.map((a, i) => <div key={"a" + i} style={{ color: "#0a6a55" }}>Applied: {a}</div>)}
            {s.lastRequest.unsupported?.map((a, i) => <div key={"u" + i} style={{ color: "#a3261a" }}>Not applied, needs a person: {a}</div>)}
          </div>
        ) : s.note && <div className="ss-warn" style={{ padding: "6px 8px" }}>Note: {s.note}</div>}
        {s.original && (
          <div className="ss-box" style={{ padding: 8, fontSize: 12 }} data-testid={`original-${s.id}`}>
            <div className="ss-meta">Compare: original</div><b>{s.original.title}</b><div>{s.original.body}</div>
            {(s.original.title !== s.title || s.original.body !== s.body) && <><div className="ss-meta" style={{ marginTop: 6 }}>Now</div><b>{s.title}</b><div>{s.body}</div></>}
            <button className="ss-btn sm" style={{ marginTop: 6 }} disabled={!canMutate} onClick={onRestore} data-testid={`button-restore-${s.id}`}>Restore original</button>
          </div>
        )}

        {s.status === "approved" && (
          <div className="ss-box" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 6, background: "#fff" }}>
            <ol className="ss-steps">
              <li>Download the Story to this phone.</li>
              <li>Instagram: new Story, pick the file.</li>
              <li>{s.audio === "original" ? "The promo keeps its original audio." : "Add music in Instagram if wanted."}</li>
              {s.eventUrl && <li>Add a Link sticker with the exact URL below.</li>}
              <li>Share, then press Marked posted.</li>
            </ol>
            {s.eventUrl && <div className="ss-copy">{s.eventUrl}</div>}
            <div className="ss-row">
              <button className="ss-btn pink sm" onClick={download} data-testid={`button-download-${s.id}`}>Download</button>
              {s.eventUrl && <button className="ss-btn sm" onClick={async () => { const ok = await copyText(s.eventUrl); setLinkFail(!ok); if (ok) setNotice("Event link copied."); }}>Copy link</button>}
            </div>
            {linkFail && <div className="ss-meta">Clipboard blocked. Select the link text above.</div>}
            {!confirmPost ? <button className="ss-btn dark sm" disabled={!canMutate} onClick={() => setConfirmPost(true)} data-testid={`button-posted-${s.id}`}>Marked posted...</button> : (
              <div className="ss-row"><span className="ss-meta">Shared on Instagram?</span><button className="ss-btn dark sm" disabled={!canMutate} onClick={() => { setConfirmPost(false); onPosted(); }}>Yes, mark posted</button><button className="ss-btn sm" onClick={() => setConfirmPost(false)}>Cancel</button></div>
            )}
          </div>
        )}
        {(s.status === "marked_posted" || s.status === "published") && <button className="ss-btn sm" onClick={download}>Download again</button>}

        {pending && (
          asking ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <textarea className="ss-in" rows={2} placeholder="Describe the change: punchier headline, shorter body, editorial layout..." value={note} onChange={(e) => setNote(e.target.value)} data-testid={`input-note-${s.id}`} />
              <div className="ss-row"><button className="ss-btn sm" disabled={!canMutate || !note.trim()} onClick={() => { onRequest(note.trim()); setAsking(false); setNote(""); }} data-testid={`button-send-request-${s.id}`}>Send request</button><button className="ss-btn sm" onClick={() => setAsking(false)}>Cancel</button></div>
            </div>
          ) : (
            <div className="ss-row">
              <button className="ss-btn ok sm" disabled={!canMutate} onClick={() => onDecide("approved")} data-testid={`button-approve-${s.id}`}>Approve</button>
              <button className="ss-btn bad sm" disabled={!canMutate} onClick={() => onDecide("rejected")} data-testid={`button-reject-${s.id}`}>Reject</button>
              <button className="ss-btn sm" disabled={!canMutate} onClick={() => setAsking(true)} data-testid={`button-changes-${s.id}`}>Changes</button>
            </div>
          )
        )}
        <div className="ss-row" style={{ marginTop: "auto", borderTop: "1.5px solid #ddd", paddingTop: 8 }}>
          <button className="ss-btn sm" disabled={!canMutate || pos === 0} onClick={() => onMove(-1)} aria-label="Move up" data-testid={`button-up-${s.id}`}>Up</button>
          <button className="ss-btn sm" disabled={!canMutate || pos === total - 1} onClick={() => onMove(1)} aria-label="Move down" data-testid={`button-down-${s.id}`}>Down</button>
          <button className="ss-btn sm" disabled={!canMutate || s.revising || ["marked_posted", "published", "publishing", "publish_unknown"].includes(s.status)} onClick={onEdit} data-testid={`button-edit-${s.id}`}>Edit text</button>
          {s.status === "rejected" && <button className="ss-btn sm" disabled={!canMutate} onClick={() => onDecide("approved")}>Approve anyway</button>}
        </div>
      </div>
    </article>
  );
}

function Viewer({ s, batch, onClose }: { s: Story; batch: Batch; onClose: () => void }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  return (
    <div className="ss-modal" onClick={onClose} role="dialog" aria-modal="true" data-testid="dialog-viewer">
      <div className="in" onClick={(e) => e.stopPropagation()}>
        <div style={{ position: "relative", minHeight: 300, display: "flex", justifyContent: "center" }}><Media batch={batch} s={s} full /></div>
        <div className="ss-row" style={{ justifyContent: "space-between", color: "#F4F4F0" }}><strong>{s.title}</strong><button className="ss-btn pink sm" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

function EditDialog({ s, onClose, onSave, busy }: { s: Story; onClose: () => void; onSave: (t: string, b: string) => void; busy: boolean }) {
  const [title, setTitle] = useState(s.title); const [body, setBody] = useState(s.body);
  return (
    <div className="ss-modal" role="dialog" aria-modal="true">
      <div className="ss-dialog">
        <h3>Edit Story text</h3>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label className="ss-lbl">Title<input className="ss-in" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} data-testid="input-edit-title" /></label>
          <label className="ss-lbl">Body<textarea className="ss-in" rows={4} value={body} maxLength={280} onChange={(e) => setBody(e.target.value)} data-testid="input-edit-body" /></label>
          <div className="ss-meta">Event name, date, time and link stay fixed. Saving queues a rebuilt creative. Its approval resets — it must be reviewed again.</div>
          <div className="ss-row"><button className="ss-btn pink" disabled={busy || !title.trim() || (title === s.title && body === s.body)} onClick={() => onSave(title.trim(), body.trim())} data-testid="button-save-edit">{busy ? "Queuing..." : "Queue replacement"}</button><button className="ss-btn" onClick={onClose}>Cancel</button></div>
        </div>
      </div>
    </div>
  );
}

function PublishDialog({ stories, busy, onClose, onConfirm }: { stories: Story[]; busy: boolean; onClose: () => void; onConfirm: (ids: string[]) => void }) {
  const [ids, setIds] = useState<string[]>(stories.map((s) => s.id)); const [ok, setOk] = useState(false);
  const needsApp = stories.filter((s) => ids.includes(s.id) && (s.eventUrl || s.audio === "original"));
  return (
    <div className="ss-modal" role="dialog" aria-modal="true" data-testid="dialog-publish">
      <div className="ss-dialog">
        <h3>Publish to Instagram</h3>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {stories.map((s) => <label key={s.id} className="ss-check"><input type="checkbox" disabled={busy} checked={ids.includes(s.id)} onChange={(e) => setIds(e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id))} />{s.title} — {STATUS_LABEL[s.status]}</label>)}
        </div>
        {needsApp.length > 0 && <p className="ss-meta">{needsApp.length} selected Stor{needsApp.length === 1 ? "y has" : "ies have"} an event link. The API cannot add link stickers or music; for those, download and post from the app instead.</p>}
        <label className="ss-check" style={{ marginTop: 8 }}><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} data-testid="check-confirm-publish" />Post {ids.length} Stor{ids.length === 1 ? "y" : "ies"} publicly now.</label>
        <div className="ss-row" style={{ marginTop: 12 }}><button className="ss-btn dark" disabled={!ok || busy || !ids.length} onClick={() => onConfirm(ids)} data-testid="button-confirm-publish">{busy ? "Publishing..." : "Publish"}</button><button className="ss-btn" disabled={busy} onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  );
}

function NotifyDialog({ reviewers, busy, onClose, onSend }: { reviewers: number; busy: boolean; onClose: () => void; onSend: () => void }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="ss-modal" role="dialog" aria-modal="true">
      <div className="ss-dialog">
        <h3>Send review on WhatsApp</h3>
        <p className="ss-meta" style={{ marginTop: 0 }}>Sends the approved template with a fresh review link to {reviewers} opted-in reviewer{reviewers === 1 ? "" : "s"}. Earlier review links stop working.</p>
        <label className="ss-check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} data-testid="check-confirm-notify" />I confirm sending this WhatsApp message now.</label>
        <div className="ss-row" style={{ marginTop: 12 }}><button className="ss-btn dark" disabled={!ok || busy || !reviewers} onClick={onSend} data-testid="button-confirm-notify">{busy ? "Sending..." : "Send"}</button><button className="ss-btn" onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  );
}

function History({ history, onPick, current }: { history: StudioStatus["history"]; onPick: (d: string) => void; current: string }) {
  if (!history?.length) return null;
  return (
    <div className="ss-row"><span className="ss-meta">Recent:</span>{history.map((h) => <button key={h.id} className="ss-tab" aria-selected={h.date === current} onClick={() => onPick(h.date)}>{fmtDate(h.date)}<span>{h.status}</span></button>)}</div>
  );
}

function SettingsPanel({ initial, sources: initSources, onSaved }: { initial: StorySettings; sources: SourceScan | null; onSaved: (s: StorySettings) => void }) {
  const [s, setS] = useState<StorySettings>({ ...DEFAULT_SETTINGS, ...initial });
  const [sources, setSources] = useState<SourceScan | null>(initSources);
  const [busy, setBusy] = useState(""); const [err, setErr] = useState(""); const [msg, setMsg] = useState("");
  const set = <K extends keyof StorySettings>(k: K, v: StorySettings[K]) => setS((p) => ({ ...p, [k]: v }));
  const videos = (sources?.files || []).filter((f) => f.mimeType.startsWith("video/"));
  const consented = s.reviewers.filter((r) => r.consent).length;
  const canNotify = s.templateConfirmed && consented > 0 && !!s.wabaId.trim() && !!s.templateName.trim();
  const save = async () => {
    setBusy("save"); setErr(""); setMsg("");
    try {
      const out = { ...s, notifyEnabled: s.notifyEnabled && canNotify, approvedClipIds: [] };
      const r = await storyRequest<{ settings: StorySettings }>("saveSettings", { settings: out });
      setS({ ...DEFAULT_SETTINGS, ...r.settings }); onSaved(r.settings); setMsg("Settings saved.");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(""); }
  };
  const importFile = async (file: File | undefined) => {
    setErr(""); setMsg("");
    if (!file) return;
    try {
      if (file.size > 200_000) throw new Error("Setup file is too large.");
      const raw = JSON.parse(await file.text());
      const src = raw && typeof raw === "object" ? (raw.settings && typeof raw.settings === "object" ? raw.settings : raw) : null;
      if (!src) throw new Error("Setup file must be a JSON object.");
      const str = (v: unknown, d: string) => typeof v === "string" ? v.trim() : d;
      const reviewers = Array.isArray(src.reviewers) ? src.reviewers.map((r: unknown) => typeof r === "string" ? r : (r as { phone?: unknown })?.phone).filter((p: unknown): p is string => typeof p === "string" && /^\+?\d{8,15}$/.test(p.replace(/[\s-]/g, ""))).map((p: string) => ({ phone: p.replace(/[\s-]/g, ""), consent: false })) : s.reviewers;
      const at = str(src.prepareAt, s.prepareAt);
      const count = Number(src.count);
      // Import only fills the draft. Every confirmation and switch stays off until the owner ticks it and saves.
      setS((p) => ({ ...p,
        prepareAt: QUARTERS.includes(at) ? at : p.prepareAt,
        count: count >= 5 && count <= 9 ? Math.round(count) : p.count,
        reviewers, templateName: str(src.templateName, p.templateName), templateLanguage: str(src.templateLanguage, p.templateLanguage),
        wabaId: str(src.wabaId, p.wabaId), footageFolder: str(src.footageFolder, p.footageFolder),
        enabled: false, notifyEnabled: false, templateConfirmed: false, rightsConfirmed: false, approvedClipIds: [],
      }));
      setMsg(`Loaded ${file.name}. Nothing is saved yet: review time, reviewer consent and confirmations, then press Save settings.`);
    } catch (e) { setErr(`Could not import setup: ${(e as Error).message}`); }
  };
  const scan = async () => {
    setBusy("scan"); setErr("");
    try { const r = await storyRequest<{ sources: SourceScan }>("scanSources"); setSources(r.sources); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(""); }
  };
  return (
    <details className="ss-box" data-testid="panel-settings">
      <summary className="ss-sum">{initial.rightsConfirmed ? "Setup saved. Open to change reviewers, rights or schedule" : "One-time setup: media rights, reviewers, daily time"}</summary>
      <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 12 }}>
        {err && <div className="ss-err">{err}</div>}{msg && <div className="ss-ok">{msg}</div>}
        <div className="ss-set">
          <div className="ss-box" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <strong>Daily preparation</strong>
            <label className="ss-check"><input type="checkbox" checked={s.enabled} onChange={(e) => set("enabled", e.target.checked)} data-testid="check-enabled" />I want a batch prepared automatically every day (Asia/Kolkata). Nothing is posted; it only waits for review.</label>
            <div className="ss-row">
              <label className="ss-lbl">Time (IST)<select className="ss-in" value={s.prepareAt} onChange={(e) => set("prepareAt", e.target.value)} data-testid="select-prepare-at">{QUARTERS.map((q) => <option key={q}>{q}</option>)}</select></label>
              <label className="ss-lbl">Stories / day<select className="ss-in" value={s.count} onChange={(e) => set("count", Number(e.target.value))}>{[5, 6, 7, 8, 9].map((n) => <option key={n}>{n}</option>)}</select></label>
            </div>
            <div className="ss-meta">Events, HOD photo-led education, one promo or montage, and a trend Story only when fresh cited references exist.</div>
          </div>

        </div>

        <div className="ss-box" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <strong>Media rights (one-time)</strong>
          <StoryPromoUpload />
          <div className="ss-meta">Every generation re-scans Drive. With rights confirmed, Story Studio picks one video per batch: the exact-dated promo for an upcoming event (only when that day has one event and one promo), otherwise a 2-3 source montage of undated HOD crowd or venue footage and photos. Dated videos from other days are never used. Undated venue photos become education backgrounds. Drive audio is muted.</div>
          <label className="ss-check"><input type="checkbox" checked={s.rightsConfirmed} onChange={(e) => set("rightsConfirmed", e.target.checked)} data-testid="check-rights" />I confirm HOD owns or is licensed to use the photos and videos in these Drive folders, including the people shown.</label>
          {sources && <div className="ss-meta">{videos.length} video{videos.length === 1 ? "" : "s"} and {(sources.files || []).filter((f) => f.mimeType.startsWith("image/")).length} images found in the last scan.</div>}
        </div>

        <div className="ss-box" style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="box-reviewers">
          <strong>Reviewers</strong>
          <div className="ss-meta">The two requested reviewer numbers. Nobody is messaged until their opt-in is ticked here and the WhatsApp template is confirmed under Advanced.</div>
          <div className="ss-lbl">Reviewers</div>
          {s.reviewers.length === 0 && <div className="ss-meta">No reviewers yet.</div>}
          {s.reviewers.map((r, i) => (
            <div key={i} className="ss-row">
              <span className="ss-copy" style={{ userSelect: "text" }}>{r.phone}</span>
              <label className="ss-check"><input type="checkbox" checked={r.consent} onChange={(e) => set("reviewers", s.reviewers.map((x, j) => j === i ? { ...x, consent: e.target.checked } : x))} />Opted in</label>
              
            </div>
          ))}
        </div>

        <details className="ss-box" data-testid="panel-advanced">
          <summary className="ss-sum">Advanced configuration</summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 10 }}>
        <div className="ss-row">
          <label className="ss-btn sm" data-testid="button-import-setup">Import setup JSON<input type="file" accept="application/json,.json" hidden onChange={(e) => { importFile(e.target.files?.[0]); e.target.value = ""; }} data-testid="input-import-setup" /></label>
          <span className="ss-meta">Loads a release setup file into this form only. Switches, consent and confirmations stay off until you tick them and save.</span>
        </div>
          <div className="ss-box" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <strong>Sources</strong>
            <label className="ss-lbl">Footage folder (Drive URL or ID)<input className="ss-in" value={s.footageFolder} onChange={(e) => set("footageFolder", e.target.value)} placeholder="Blank uses existing POS event folders" data-testid="input-footage-folder" /></label>
            <button className="ss-btn sm" disabled={!!busy} onClick={scan} data-testid="button-scan">{busy === "scan" ? "Scanning... can take a minute" : "Scan sources"}</button>
            {sources && <>
              {sources.folders.map((f, i) => <div key={i} className="ss-meta">{f.label} · <a href={f.url} target="_blank" rel="noopener noreferrer">open</a></div>)}
              {sources.warnings.map((w, i) => <div key={i} className="ss-warn" style={{ padding: "5px 8px" }}>{w}</div>)}
            </>}
          </div>
        <div className="ss-box" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <strong>WhatsApp review notification</strong>
          <ol className="ss-steps">
            <li>In Meta WhatsApp Manager create a Utility template named <b>{s.templateName || "hod_story_review_ready"}</b>, language <b>{s.templateLanguage || "en"}</b>.</li>
            <li>Body with exactly two variables: {"{{1}}"} = date, {"{{2}}"} = story count.</li>
            <li>One URL button, type Dynamic, base URL <span className="ss-copy">{REVIEW_URL_PREFIX}</span> followed by {"{{1}}"} (the review token is appended at send time).</li>
            <li>Wait for Meta approval, then confirm below. Only add numbers that have opted in to receive these messages.</li>
          </ol>
          <div className="ss-set">
            <label className="ss-lbl">Template name<input className="ss-in" value={s.templateName} onChange={(e) => set("templateName", e.target.value)} /></label>
            <label className="ss-lbl">Language<input className="ss-in" value={s.templateLanguage} onChange={(e) => set("templateLanguage", e.target.value)} /></label>
            <label className="ss-lbl">WABA ID<input className="ss-in" value={s.wabaId} onChange={(e) => set("wabaId", e.target.value)} inputMode="numeric" /></label>
          </div>
          <label className="ss-check"><input type="checkbox" checked={s.templateConfirmed} onChange={(e) => set("templateConfirmed", e.target.checked)} data-testid="check-template" />Meta has approved this template exactly as described.</label>
          <label className="ss-check"><input type="checkbox" disabled={!canNotify} checked={s.notifyEnabled && canNotify} onChange={(e) => set("notifyEnabled", e.target.checked)} data-testid="check-notify" />I confirm every ticked reviewer opted in and the template is Meta-approved. Send the review link on WhatsApp when a daily batch is ready{!canNotify ? " (needs approved template, WABA ID and an opted-in reviewer)" : ""}.</label>
        </div>

          </div>
        </details>

        <div className="ss-row"><button className="ss-btn pink" disabled={!!busy || !QUARTERS.includes(s.prepareAt)} onClick={save} data-testid="button-save-settings">{busy === "save" ? "Saving..." : "Save settings"}</button></div>
      </div>
    </details>
  );
}
