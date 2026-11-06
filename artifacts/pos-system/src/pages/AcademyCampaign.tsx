import { useEffect, useMemo, useRef, useState } from "react";
import { useStaff } from "@/lib/staff-context";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import {
  academyExport, academyFollowUp, academyImport, academyList, academyPause, academyStart,
  academyTemplateStatus, fileToBase64, currentUid, CATEGORY_LABEL, JOINING_LABEL, ADVANCE_LABEL, isQualified, human, FOLLOW_UPS, TEMPLATE_CTA, TEMPLATE_PREVIEW,
  type AcademyCounts, type AcademyListResult, type FollowUp,
} from "@/lib/academy-campaign";

const MAX_BYTES = 2 * 1024 * 1024;
type Filter = keyof AcademyCounts | "all";

const TILES: { key: keyof AcademyCounts; label: string; bg: string }[] = [
  { key: "imported", label: "Imported", bg: "#FFFFFF" },
  { key: "sent", label: "Sent", bg: "#90A8ED" },
  { key: "delivered", label: "Delivered", bg: "#C4F1F9" },
  { key: "read", label: "Read", bg: "#FFF9C4" },
  { key: "completed", label: "Form done", bg: "#FF90E8" },
  { key: "qualified", label: "Qualified", bg: "#23A094" },
  { key: "advancePaid", label: "Advance paid", bg: "#F2C744" },
  { key: "failed", label: "Failed", bg: "#FFB4A8" },
  { key: "unknown", label: "Unknown", bg: "#E0D6FF" },
  { key: "optedOut", label: "Opted out", bg: "#D9D9D2" },
];

const FU_LABEL: Record<FollowUp, string> = { not_contacted: "Not contacted", contacted: "Contacted", advance_paid: "Advance paid", enrolled: "Enrolled" };
const btn = "border-2 border-black px-3 py-2 text-xs font-black uppercase shadow-[2px_2px_0_#000] transition-transform hover:-translate-y-px active:translate-y-px active:shadow-none disabled:opacity-50 disabled:pointer-events-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";

function matches(f: Filter, l: AcademyListResult["leads"][number]) {
  const d = (l.deliveryStatus || "").toLowerCase(), s = (l.state || "").toLowerCase();
  switch (f) {
    case "all": case "imported": return true;
    case "sent": return !!l.sentAtMs;
    case "delivered": return ["delivered", "read"].includes(d);
    case "read": return d === "read";
    case "completed": return !!l.submittedAtMs;
    case "qualified": return isQualified(l.category);
    case "advancePaid": return l.followUp === "advance_paid";
    case "failed": return s === "failed" || d === "failed";
    case "unknown": return d === "unknown" || s === "unknown";
    case "optedOut": return s === "opted_out" || d === "opted_out";
  }
}

function download(filename: string, base64: string, mimeType: string) {
  const bin = atob(base64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AcademyCampaign() {
  const { currentStaff } = useStaff();
  const staffId = currentStaff?.id;
  const [data, setData] = useState<AcademyListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [report, setReport] = useState<{ added: number; duplicates: number; invalid: number } | null>(null);
  const [confirmLaunch, setConfirmLaunch] = useState(false);
  const [launchAck, setLaunchAck] = useState(false);
  const [fuWarned, setFuWarned] = useState(false);
  const reqRef = useRef(0); const mounted = useRef(true);
  const uidRef = useRef<string | null>(currentUid());
  const staffRef = useRef(staffId); staffRef.current = staffId;
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; reqRef.current++; }; }, []);
  type Ident = { sid: string | undefined; uid: string | null };
  const ident = (): Ident => ({ sid: staffRef.current, uid: currentUid() });
  const live = (id: Ident, req?: number) => mounted.current && !!id.uid && staffRef.current === id.sid && currentUid() === id.uid && uidRef.current === id.uid && (req === undefined || reqRef.current === req);
  const clearAll = () => {
    reqRef.current++;
    setData(null); setReport(null); setFile(null); setConsent(false); setConfirmLaunch(false); setNotice(""); setError(""); setBusy(null); setLoading(false);
    if (fileInput.current) fileInput.current.value = "";
  };
  useEffect(() => onAuthStateChanged(auth, u => {
    const uid = u?.uid ?? null;
    if (uid !== uidRef.current) { uidRef.current = uid; clearAll(); if (uid && staffRef.current) void load(); }
  }), []);

  const load = async () => {
    const req = ++reqRef.current; const sid = ident();
    setLoading(true); setError("");
    try { const r = await academyList(); if (live(sid, req)) setData(r); }
    catch (e) { if (live(sid, req)) setError(e instanceof Error ? e.message : "Could not load campaign."); }
    finally { if (live(sid, req)) setLoading(false); }
  };

  useEffect(() => {
    clearAll();
    if (staffId && currentUid()) void load();
  }, [staffId]);

  // fn returns an "apply" callback that runs ONLY after identity is re-checked.
  const run = async (key: string, fn: () => Promise<() => string | void>) => {
    if (busy) return; const sid = ident();
    setBusy(key); setError(""); setNotice("");
    try {
      const apply = await fn();
      if (!live(sid)) return;
      const msg = apply(); if (msg) setNotice(msg);
      await load();
    } catch (e) { if (live(sid)) setError(e instanceof Error ? e.message : "Action failed."); }
    finally { if (live(sid)) setBusy(null); }
  };

  const doImport = () => run("import", async () => {
    if (!file) return () => undefined;
    if (file.size > MAX_BYTES) throw new Error("File is larger than 2 MB.");
    const r = await academyImport(file.name, await fileToBase64(file));
    return () => { setReport(r); setFile(null); setConsent(false); if (fileInput.current) fileInput.current.value = ""; return "Import finished."; };
  });
  const doExport = (key: string, q: boolean) => run(key, async () => {
    const r = await academyExport(q);
    return () => { download(r.filename, r.base64, r.mimeType); return q ? "Qualified export downloaded." : "Full export downloaded."; };
  });

  const counts = data?.counts; const campaign = data?.campaign;
  const leads = useMemo(() => (data?.leads || []).filter(l => matches(filter, l)), [data, filter]);
  const recipients = (data?.leads || []).filter(l => l.state === "pending").length;
  const running = (campaign?.state || "").toLowerCase() === "running";
  const approved = (campaign?.templateStatus || "").toUpperCase() === "APPROVED";

  return (
    <div className="flex-1 min-h-0 overflow-y-auto max-w-7xl w-full mx-auto bg-[#F4F4F0] md:bg-transparent" data-testid="page-academy-campaign">
      <div className="flex flex-col gap-4 p-3 md:p-0 pb-10">
        <header className="border-2 border-black bg-[#FF90E8] p-4 shadow-[4px_4px_0_#000] flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.2em]">Admissions · Meta leads to waitlist</p>
            <h2 className="text-2xl md:text-3xl font-black uppercase leading-none mt-1">HOD DJ Academy</h2>
            <p className="text-xs font-bold mt-2 max-w-xl">One list for every Meta interest lead. Invite, qualify and track follow-ups here instead of on scattered spreadsheets.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="border-2 border-black bg-white px-2 py-1 text-[11px] font-black uppercase" data-testid="status-campaign-state">Campaign: {campaign?.state || "—"}</span>
            <span className={`border-2 border-black px-2 py-1 text-[11px] font-black uppercase ${approved ? "bg-[#23A094] text-white" : "bg-[#FFF9C4]"}`} data-testid="status-template">Template: {campaign?.templateStatus || "—"}</span>
            <button className={`${btn} bg-white`} onClick={() => void load()} disabled={loading} data-testid="button-refresh-academy">{loading ? "Loading…" : "Refresh"}</button>
          </div>
        </header>

        {error && <div role="alert" className="border-2 border-[#B83227] bg-[#FFF0F0] p-3 text-xs font-bold text-[#B83227] flex justify-between gap-2" data-testid="error-academy">{error}<button className="underline font-black uppercase" onClick={() => void load()}>Retry</button></div>}
        {notice && <p role="status" className="border-2 border-black bg-[#C4F1F9] p-2 text-xs font-bold" data-testid="status-academy-notice">{notice}</p>}
        {campaign?.lastError && <p className="border-2 border-black bg-[#FFF9C4] p-2 text-xs font-bold" data-testid="text-last-error">Last campaign error: {campaign.lastError}</p>}

        <section aria-label="Lead counts" className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {TILES.map(t => {
            const active = filter === t.key;
            return (
              <button key={t.key} onClick={() => setFilter(active ? "all" : t.key)} aria-pressed={active}
                className={`border-2 border-black p-3 text-left transition-transform focus-visible:outline focus-visible:outline-2 focus-visible:outline-black ${active ? "-translate-x-[2px] -translate-y-[2px] shadow-[4px_4px_0_#000]" : "shadow-[2px_2px_0_#000] hover:-translate-y-px"}`}
                style={{ background: t.bg }} data-testid={`tile-count-${t.key}`}>
                {counts ? <span className="block text-2xl md:text-3xl font-black tabular-nums" data-testid={`text-count-${t.key}`}>{counts[t.key]}</span>
                  : <span className="block h-8 w-12 bg-black/10 animate-pulse" />}
                <span className="block text-[10px] font-black uppercase tracking-wider mt-1">{t.label}</span>
              </button>
            );
          })}
        </section>
        {(counts?.unknown || 0) > 0 && <p className="border-2 border-black bg-[#E0D6FF] p-2 text-xs font-bold">Unknown means we cannot confirm whether WhatsApp sent the message. These are never retried automatically. Check with the lead before contacting again.</p>}

        <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
          <section className="border-2 border-black bg-white shadow-[4px_4px_0_#000]">
            <h3 className="border-b-2 border-black bg-[#F2C744] px-3 py-2 text-sm font-black uppercase">1 · Import Meta leads</h3>
            <div className="p-3 flex flex-col gap-3">
              <label className="text-xs font-bold" htmlFor="academy-file">Meta lead export (CSV or ZIP, max 2 MB)</label>
              <input id="academy-file" ref={fileInput} type="file" accept=".csv,.zip,text/csv,application/zip"
                onChange={e => { const f = e.target.files?.[0] || null; setFile(f); setReport(null); if (f && f.size > MAX_BYTES) setError("File is larger than 2 MB."); }}
                className="text-xs font-bold file:mr-3 file:border-2 file:border-black file:bg-[#FF90E8] file:px-3 file:py-1.5 file:font-black file:uppercase" data-testid="input-academy-file" />
              <label className="flex items-start gap-2 text-xs font-bold">
                <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-0.5 h-4 w-4 accent-black" data-testid="checkbox-import-consent" />
                I confirm these people submitted HOD DJ Academy interest via Meta and agreed to be contacted on WhatsApp.
              </label>
              <button className={`${btn} bg-black text-white self-start`} disabled={!file || !consent || file.size > MAX_BYTES || !!busy} onClick={() => void doImport()} data-testid="button-import">{busy === "import" ? "Importing…" : "Import leads"}</button>
              {report && (
                <div className="grid grid-cols-3 gap-2" data-testid="panel-import-report">
                  {([["Added", report.added, "#23A094"], ["Duplicates", report.duplicates, "#FFF9C4"], ["Invalid", report.invalid, "#FFB4A8"]] as const).map(([l, v, c]) => (
                    <div key={l} className="border-2 border-black p-2" style={{ background: c }}><span className="block text-xl font-black">{v}</span><span className="text-[10px] font-black uppercase">{l}</span></div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="border-2 border-black bg-white shadow-[4px_4px_0_#000]">
            <h3 className="border-b-2 border-black bg-[#90A8ED] px-3 py-2 text-sm font-black uppercase">2 · WhatsApp invite</h3>
            <div className="p-3 flex flex-col gap-3">
              <div className="border-2 border-black bg-[#DCF8C6] p-3 text-xs font-medium leading-relaxed" data-testid="text-template-preview">
                {TEMPLATE_PREVIEW}
                <div className="mt-2 border-t border-black/30 pt-2 text-center font-black text-[#075E54]">{TEMPLATE_CTA}</div>
              </div>
              <p className="border-2 border-black bg-[#F4F4F0] p-2 text-[11px] font-bold" data-testid="text-routing-note">Replies from academy leads are routed to admissions with the venue bot paused, so they never get venue auto-replies. Answer them from WhatsApp Inbox.</p>
              <div className="flex flex-wrap gap-2">
                <button className={`${btn} bg-white`} disabled={!!busy} onClick={() => void run("tpl", async () => { const t = await academyTemplateStatus(); return () => `Template status: ${t}`; })} data-testid="button-template-status">{busy === "tpl" ? "Checking…" : "Check Meta status"}</button>
                {running
                  ? <button className={`${btn} bg-[#FFB4A8]`} disabled={!!busy} onClick={() => void run("pause", async () => { await academyPause(); return () => "Campaign paused. Any message already dispatched may still finish."; })} data-testid="button-pause">{busy === "pause" ? "Pausing…" : "Pause sending"}</button>
                  : <button className={`${btn} bg-[#FF90E8]`} disabled={!!busy || !data} onClick={() => { setConfirmLaunch(true); setLaunchAck(false); }} data-testid="button-launch">Launch…</button>}
              </div>
              {confirmLaunch && !running && (
                <div role="dialog" aria-label="Confirm launch" className="border-2 border-black bg-[#FFF9C4] p-3 text-xs font-bold flex flex-col gap-2" data-testid="panel-confirm-launch">
                  <p className="text-sm font-black">Send to {recipients} pending lead{recipients === 1 ? "" : "s"}?</p>
                  <p>Each is a paid WhatsApp marketing message billed by Meta. Only pending leads are sent. Failed, unknown, sent and opted-out leads are never resent automatically.</p>
                  <p>Pause stops new sends, but any message already dispatched may still finish.</p>
                  {!approved && <p className="text-[#B83227]">Template is not marked approved. The server may refuse to start.</p>}
                  <label className="flex items-center gap-2"><input type="checkbox" checked={launchAck} onChange={e => setLaunchAck(e.target.checked)} className="h-4 w-4 accent-black" data-testid="checkbox-launch-ack" />I understand these are paid marketing messages.</label>
                  <div className="flex gap-2">
                    <button className={`${btn} bg-black text-white`} disabled={!launchAck || !!busy} onClick={() => void run("start", async () => { await academyStart(); return () => { setConfirmLaunch(false); return "Campaign started."; }; })} data-testid="button-confirm-launch">{busy === "start" ? "Starting…" : "Confirm launch"}</button>
                    <button className={`${btn} bg-white`} onClick={() => setConfirmLaunch(false)} data-testid="button-cancel-launch">Cancel</button>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>

        <section className="border-2 border-black bg-white shadow-[4px_4px_0_#000]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-black bg-[#C4F1F9] px-3 py-2">
            <h3 className="text-sm font-black uppercase">3 · Leads {filter !== "all" && <span className="ml-1 border border-black bg-white px-1 text-[10px]">{TILES.find(t => t.key === filter)?.label} <button onClick={() => setFilter("all")} aria-label="Clear filter" className="ml-1">×</button></span>} <span className="text-xs">({leads.length})</span></h3>
            <div className="flex flex-wrap gap-2">
              <button className={`${btn} bg-white py-1`} disabled={!!busy} onClick={() => void doExport("x1", true)} data-testid="button-export-qualified">{busy === "x1" ? "Exporting…" : "Export qualified .xlsx"}</button>
              <button className={`${btn} bg-white py-1`} disabled={!!busy} onClick={() => void doExport("x2", false)} data-testid="button-export-all">{busy === "x2" ? "Exporting…" : "Export all"}</button>
            </div>
          </div>
          {!fuWarned && <p className="border-b-2 border-black bg-[#FFF9C4] px-3 py-2 text-xs font-bold">Follow-up status is manual tracking only. Marking "Advance paid" does not collect or verify any payment. <button className="underline font-black" onClick={() => setFuWarned(true)}>Got it</button></p>}
          <div className="p-3">
            {loading && !data && <div className="flex flex-col gap-2">{[0, 1, 2].map(i => <div key={i} className="h-14 border-2 border-black/20 bg-black/5 animate-pulse" />)}</div>}
            {data && leads.length === 0 && (
              <div className="border-2 border-dashed border-black p-6 text-center" data-testid="status-leads-empty">
                <p className="text-sm font-black uppercase">{data.leads.length ? "No leads in this view" : "No leads yet"}</p>
                <p className="text-xs font-bold mt-1">{data.leads.length ? "Tap another count or clear the filter." : "Import a Meta lead export above to start the waitlist."}</p>
              </div>
            )}
            <ul className="flex flex-col gap-2">
              {leads.map(l => (
                <li key={l.id} className="border-2 border-black p-3 text-xs grid gap-2 md:grid-cols-[1.4fr_1fr_1fr_auto] md:items-center bg-[#F4F4F0]" data-testid={`row-lead-${l.id}`}>
                  <div className="min-w-0">
                    <p className="font-black truncate">{l.name || "Unnamed"}</p>
                    <p className="font-medium break-all">{l.phone}{l.email ? ` · ${l.email}` : ""}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <span className="border border-black bg-white px-1 font-black uppercase">{human(l.deliveryStatus || l.state) || "pending"}</span>
                    {l.category && <span className={`border border-black px-1 font-black uppercase ${isQualified(l.category) ? "bg-[#23A094] text-white" : "bg-[#FF90E8]"}`}>{CATEGORY_LABEL[l.category] || human(l.category)}</span>}
                  </div>
                  <div className="font-bold">{l.submittedAtMs ? <>Joining: {JOINING_LABEL[l.joining || ""] || "—"} · {ADVANCE_LABEL[l.advance || ""] || "Advance: —"}</> : <span className="opacity-60">Form not submitted</span>}</div>
                  <label className="flex flex-col gap-0.5">
                    <span className="sr-only">Follow-up for {l.name}</span>
                    <select value={l.followUp || "not_contacted"} disabled={!!busy}
                      onChange={e => { const v = e.target.value as FollowUp; void run(`fu-${l.id}`, async () => { await academyFollowUp(l.id, v); return () => `${l.name || "Lead"} marked ${FU_LABEL[v]}.`; }); }}
                      className="border-2 border-black bg-white px-2 py-1.5 font-black uppercase text-[11px]" data-testid={`select-followup-${l.id}`}>
                      {FOLLOW_UPS.map(f => <option key={f} value={f}>{FU_LABEL[f]}</option>)}
                    </select>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </div>
  );
}
