import { useEffect, useMemo, useRef, useState } from "react";
import TemplateEditor, { RichText, varsIn } from "@/components/academy/TemplateEditor";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { useStaff } from "@/lib/staff-context";
import {
  academyChat, academyExport, academyFollowUp, academyImport, academyList, academyPause,
  academyTemplateStatus, fileToBase64, currentUid, CATEGORY_LABEL, JOINING_LABEL, ADVANCE_LABEL, isQualified, human,
  FOLLOW_UPS, DEFAULT_CAMPAIGN_ID, getWorkspace, selectTemplate, type Template, createCampaign, launchPreview, startWithPreview, failureGroup, FAILURE_GROUP_LABEL,
  type FailureGroup, type CampaignSummary, type LaunchPreview, type AcademyChat, type AcademyCounts, type AcademyLead, type AcademyListResult, type ExportScope, type FollowUp,
} from "@/lib/academy-campaign";

const MAX_BYTES = 2 * 1024 * 1024;
const PAGE_SIZE = 50;
type Filter = keyof AcademyCounts | "all";

const TILES: { key: keyof AcademyCounts; label: string; heading: string; bg: string }[] = [
  { key: "imported", label: "Imported", heading: "Imported leads", bg: "#FFFFFF" },
  { key: "pending", label: "Pending", heading: "Pending leads", bg: "#F4F4F0" },
  { key: "sending", label: "Sending", heading: "Sending now", bg: "#C4F1F9" },
  { key: "sent", label: "Sent", heading: "Sent invites", bg: "#90A8ED" },
  { key: "awaitingDelivery", label: "Awaiting delivery", heading: "Awaiting delivery", bg: "#DDE6FF" },
  { key: "delivered", label: "Delivered", heading: "Delivered invites", bg: "#B8F2E6" },
  { key: "read", label: "Read", heading: "Read invites", bg: "#FFF9C4" },
  { key: "completed", label: "Completed forms", heading: "Completed forms", bg: "#FF90E8" },
  { key: "qualified", label: "Qualified", heading: "Qualified leads", bg: "#23A094" },
  { key: "advancePaid", label: "Advance paid", heading: "Advance paid", bg: "#F2C744" },
  { key: "failed", label: "Failed", heading: "Failed sends", bg: "#FFB4A8" },
  { key: "unknown", label: "Unknown", heading: "Unknown outcome", bg: "#E0D6FF" },
  { key: "optedOut", label: "Academy opt-outs", heading: "Academy opt-outs", bg: "#D9D9D2" },
];

const FU_LABEL: Record<FollowUp, string> = { not_contacted: "Not contacted", contacted: "Contacted", advance_paid: "Advance paid", enrolled: "Enrolled" };
const btn = "border-2 border-black px-3 py-2 text-xs font-black uppercase shadow-[2px_2px_0_#000] transition-transform hover:-translate-y-px active:translate-y-px active:shadow-none disabled:opacity-50 disabled:pointer-events-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";

function matches(f: Filter, l: AcademyLead) {
  const d = (l.deliveryStatus || "").toLowerCase(), s = (l.state || "").toLowerCase();
  switch (f) {
    case "all": case "imported": return true;
    case "pending": return s === "pending";
    case "sending": return s === "sending";
    case "sent": return !!l.sentAtMs;
    case "awaitingDelivery": return !!l.sentAtMs && !["delivered", "read", "failed"].includes(d);
    case "delivered": return d === "delivered" || d === "read";
    case "read": return d === "read";
    case "completed": return !!l.submittedAtMs;
    case "qualified": return isQualified(l.category);
    case "advancePaid": return l.followUp === "advance_paid";
    case "failed": return s === "failed" || d === "failed";
    case "unknown": return s === "unknown" || d === "unknown";
    case "optedOut": return !!l.optedOut || s === "opted_out" || d === "opted_out";
  }
}

function download(filename: string, base64: string, mimeType: string) {
  const bin = atob(base64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type AcademyView = "leads" | "campaigns" | "templates";
const STEPS = ["Name", "Import", "Template", "Review", "Launch"];
interface Props {
  onOpenInbox: (phone: string) => void; view: AcademyView; campaignId: string; onCampaignChange: (id: string) => void;
  onOpenTemplates: () => void; onReturnToCampaign?: () => void;
}

export default function AcademyCampaign({ onOpenInbox, view, campaignId, onCampaignChange, onOpenTemplates, onReturnToCampaign }: Props) {
  const { currentStaff } = useStaff();
  const campRef = useRef(campaignId); campRef.current = campaignId;
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [step, setStep] = useState(0);
  const [pick, setPick] = useState<string | null>(null);
  const [pickAck, setPickAck] = useState(false);
  const [newName, setNewName] = useState("");
  const [preview, setPreview] = useState<LaunchPreview | null>(null);
  const [failGroup, setFailGroup] = useState<FailureGroup | "any">("any");
  const staffId = currentStaff?.id;
  const [data, setData] = useState<AcademyListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [report, setReport] = useState<{ added: number; duplicates: number; invalid: number; blocked?: number; previouslyContacted?: number } | null>(null);
  const [confirmLaunch, setConfirmLaunch] = useState(false);
  const [launchAck, setLaunchAck] = useState(false);
  const [fuWarned, setFuWarned] = useState(false);
  const [chat, setChat] = useState<{ leadId: string; info: AcademyChat } | null>(null);
  const reqRef = useRef(0); const mounted = useRef(true);
  const uidRef = useRef<string | null>(currentUid());
  const staffRef = useRef(staffId); staffRef.current = staffId;
  const fileInput = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLElement>(null);

  type Ident = { sid: string | undefined; uid: string | null; cid: string };
  const ident = (): Ident => ({ sid: staffRef.current, uid: currentUid(), cid: campRef.current });
  const live = (id: Ident, req?: number) => mounted.current && !!id.uid && staffRef.current === id.sid && currentUid() === id.uid && uidRef.current === id.uid && campRef.current === id.cid && (req === undefined || reqRef.current === req);

  const clearAll = () => {
    reqRef.current++;
    setData(null); setReport(null); setFile(null); setConsent(false); setConfirmLaunch(false); setNotice(""); setError("");
    setBusy(null); setLoading(false); setChat(null); setPage(0); setFilter("all"); setPreview(null); setFailGroup("any");
    if (fileInput.current) fileInput.current.value = "";
  };

  const loadCampaigns = async () => {
    const sid = ident();
    try { const w = await getWorkspace(); if (live(sid)) { setCampaigns(w.campaigns); setTemplates(w.templates); } } catch { /* list still usable with default */ }
  };
  const switchCampaign = (id: string) => {
    if (id === campRef.current) return;
    onCampaignChange(id); // parent owns the ID; the effect below reloads read-only data
  };
  const load = async () => {
    const req = ++reqRef.current; const sid = ident();
    setLoading(true); setError("");
    try {
      const r = await academyList(sid.cid);
      if (live(sid, req)) {
        setData(r);
        const saved = r.campaign.importReport;
        if (saved) setReport({added:saved.added || 0, blocked:saved.blocked || 0, previouslyContacted:saved.previouslyContacted || 0,
          duplicates:saved.duplicates || 0, invalid:saved.invalid || 0});
      }
    }
    catch (e) { if (live(sid, req)) setError(e instanceof Error ? e.message : "Could not load campaign."); }
    finally { if (live(sid, req)) setLoading(false); }
  };

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; reqRef.current++; }; }, []);
  useEffect(() => onAuthStateChanged(auth, u => {
    const uid = u?.uid ?? null;
    if (uid !== uidRef.current) { uidRef.current = uid; clearAll(); if (uid && staffRef.current) { void load(); void loadCampaigns(); } }
  }), []);
  useEffect(() => { clearAll(); if (staffId && currentUid()) { void load(); void loadCampaigns(); } }, [staffId]);
  const prevCamp = useRef(campaignId);
  useEffect(() => {
    if (prevCamp.current === campaignId) return; prevCamp.current = campaignId;
    clearAll(); setPick(null); setPickAck(false);
    if (staffRef.current && currentUid()) { void load(); void loadCampaigns(); } // read-only; never imports or sends
  }, [campaignId]);

  // Keep the page cream behind the campaign scroller while mounted (restored on leave).
  useEffect(() => {
    const html = document.documentElement, body = document.body;
    const ph = html.style.backgroundColor, pb = body.style.backgroundColor;
    html.style.backgroundColor = "#F4F4F0"; body.style.backgroundColor = "#F4F4F0";
    return () => { html.style.backgroundColor = ph; body.style.backgroundColor = pb; };
  }, []);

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

  const sid0 = () => campRef.current;
  const doImport = () => run("import", async () => {
    if (!file) return () => undefined;
    if (file.size > MAX_BYTES) throw new Error("File is larger than 2 MB.");
    const targetCampaign = sid0(), sourceFile = file, owner = ident();
    const encoded = await fileToBase64(sourceFile);
    if (!live(owner)) return () => undefined;
    const r = await academyImport(sourceFile.name, encoded, targetCampaign);
    return () => { setReport(r); setFile(null); setConsent(false); if (fileInput.current) fileInput.current.value = ""; return "Import finished."; };
  });
  const doExport = (scope: ExportScope) => run(`x-${scope}`, async () => {
    const r = await academyExport(scope, sid0());
    return () => { download(r.filename, r.base64, r.mimeType); return "Export downloaded."; };
  });
  // Chat lookup is read-only; no list reload, nothing is sent.
  const openChat = async (lead: AcademyLead) => {
    if (busy) return; const sid = ident();
    setBusy(`chat-${lead.id}`); setError(""); setChat(null);
    try { const info = await academyChat(lead.id, sid.cid); if (live(sid)) setChat({ leadId: lead.id, info }); }
    catch (e) { if (live(sid)) setError(e instanceof Error ? e.message : "Could not look up chat."); }
    finally { if (live(sid)) setBusy(null); }
  };

  const selectFilter = (f: Filter) => {
    setFilter(f); setPage(0);
    requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const counts = data?.counts; const campaign = data?.campaign;
  const filtered = useMemo(() => (data?.leads || []).filter(l => matches(filter, l) && (failGroup === "any" || failureGroup(l) === failGroup)), [data, filter, failGroup]);
  const groupCounts = useMemo(() => {
    const c: Record<FailureGroup, number> = { meta_restricted: 0, undeliverable: 0, temporary: 0, unknown: 0, other: 0 };
    (data?.leads || []).forEach(l => { const g = failureGroup(l); if (g) c[g]++; });
    return c;
  }, [data]);
  const selTpl = campaign?.selectedTemplate || null;
  const uidNow = currentUid();
  const campName = campaign?.name || campaigns.find(c => c.id === campaignId)?.name || campaignId;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);
  const visible = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  const running = (campaign?.state || "").toLowerCase() === "running";
  const approved = ((selTpl?.status || campaign?.templateStatus) || "").toUpperCase() === "APPROVED";
  const pickable = templates.filter(t => t.status === "APPROVED" && t.matches === true && t.actualCategory === "MARKETING" && t.button?.type === "ACADEMY" && varsIn(t.body || "").every(n => n <= 1));
  const tile = TILES.find(t => t.key === filter);
  const heading = filter === "all" ? "All leads" : tile?.heading || "Leads";

  return (
    <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overscroll-contain bg-[#F4F4F0] w-full" data-testid="page-academy-campaign">
      <div className="flex flex-col gap-4 p-3 md:p-0 pb-10 max-w-7xl w-full mx-auto">
        <header className="border-2 border-black bg-[#FF90E8] p-4 shadow-[4px_4px_0_#000] flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.2em]">Admissions · Meta leads to waitlist</p>
            <h2 className="text-2xl md:text-3xl font-black uppercase leading-none mt-1">HOD DJ Academy</h2>
            <p className="text-xs font-black uppercase mt-1" data-testid="text-campaign-name">Campaign: {campName}</p>
            <p className="text-xs font-bold mt-2 max-w-xl">One list for every Meta interest lead. Invite, qualify and track follow-ups here instead of on scattered spreadsheets.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="border-2 border-black bg-white px-2 py-1 text-[11px] font-black uppercase" data-testid="status-campaign-state">Campaign: {human(campaign?.state) || "—"}</span>
            <span className={`border-2 border-black px-2 py-1 text-[11px] font-black uppercase ${approved ? "bg-[#23A094] text-white" : "bg-[#FFF9C4]"}`} data-testid="status-template">Template: {selTpl?.status || campaign?.templateStatus || "—"}</span>
            <button className={`${btn} bg-white`} onClick={() => void load()} disabled={loading} data-testid="button-refresh-academy">{loading ? "Loading…" : "Refresh"}</button>
          </div>
        </header>

        {error && <div role="alert" className="border-2 border-[#B83227] bg-[#FFF0F0] p-3 text-xs font-bold text-[#B83227] flex justify-between gap-2" data-testid="error-academy">{error}<button className="underline font-black uppercase" onClick={() => void load()}>Retry</button></div>}
        {notice && <p role="status" className="border-2 border-black bg-[#C4F1F9] p-2 text-xs font-bold" data-testid="status-academy-notice">{notice}</p>}
        {campaign?.lastError && <p className="border-2 border-black bg-[#FFF9C4] p-2 text-xs font-bold" data-testid="text-last-error">Last campaign error: {campaign.lastError}</p>}

        {view === "campaigns" && <>
          <nav aria-label="Campaign steps" className="grid grid-cols-5 gap-1" data-testid="nav-campaign-steps">
            {STEPS.map((label, i) => (
              <button key={label} onClick={() => setStep(i)} aria-current={step === i ? "step" : undefined}
                className={`border-2 border-black px-1 py-2 text-[10px] md:text-xs font-black uppercase ${step === i ? "bg-black text-white" : i < step ? "bg-[#B8F2E6]" : "bg-white"}`} data-testid={`button-step-${i}`}>
                {i + 1}. {label}
              </button>
            ))}
          </nav>
          {step === 0 && <>
        <section aria-label="Campaigns" className="border-2 border-black bg-white shadow-[4px_4px_0_#000] p-3 flex flex-wrap items-end gap-3">
          <label className="text-xs font-black uppercase flex flex-col gap-1 min-w-[220px]">Campaign
            <select value={campaignId} disabled={!!busy} onChange={e => switchCampaign(e.target.value)} className="border-2 border-black bg-white px-2 py-1.5 font-black text-xs" data-testid="select-campaign">
              {!campaigns.some(c => c.id === DEFAULT_CAMPAIGN_ID) && <option value={DEFAULT_CAMPAIGN_ID}>HOD DJ Academy waitlist</option>}
              {campaigns.map(c => <option key={c.id} value={c.id}>{c.name || c.id}</option>)}
            </select>
          </label>
          <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); const n = newName.trim(); if (!n) return; void run("camp", async () => { const id = await createCampaign(n); return () => { setNewName(""); void loadCampaigns().then(() => switchCampaign(id)); return `Campaign "${n}" created. No leads imported and nothing sent.`; }; }); }}>
            <label className="text-xs font-black uppercase flex flex-col gap-1">New campaign name
              <input value={newName} maxLength={80} onChange={e => setNewName(e.target.value)} className="border-2 border-black bg-white px-2 py-1.5 text-xs font-bold" data-testid="input-new-campaign" /></label>
            <button type="submit" className={`${btn} bg-[#F2C744]`} disabled={!newName.trim() || !!busy} data-testid="button-create-campaign">{busy === "camp" ? "Creating…" : "Create campaign"}</button>
          </form>
          <p className="text-[11px] font-bold basis-full">Switching campaigns only changes what you see. It never imports, selects a template or sends.</p>
        </section>

          {campaigns.length > 0 && <ul className="grid gap-2 sm:grid-cols-2" data-testid="list-campaigns">
            {campaigns.map(c => (
              <li key={c.id}><button onClick={() => switchCampaign(c.id)} disabled={!!busy} aria-pressed={c.id === campaignId}
                className={`w-full text-left border-2 border-black p-2 text-xs ${c.id === campaignId ? "bg-[#FF90E8] shadow-[3px_3px_0_#000]" : "bg-white"}`} data-testid={`row-campaign-${c.id}`}>
                <span className="block font-black">{c.name || c.id}</span>
                <span className="block font-bold opacity-70">{human(String(c.state || "")) || "idle"}{c.selectedTemplateId ? " · template chosen" : " · no template"}</span>
              </button></li>
            ))}
          </ul>}
          </>}
          {step === 1 && <div className="flex flex-col gap-2">
          <section className="border-2 border-black bg-white shadow-[4px_4px_0_#000]">
            <h3 className="border-b-2 border-black bg-[#F2C744] px-3 py-2 text-sm font-black uppercase">Import Meta leads</h3>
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
                <div className="grid grid-cols-2 gap-2" data-testid="panel-import-report">
                  {([["Added", report.added, "#23A094"], ["Academy blocked — skipped", report.blocked || 0, "#D9D9D2"], ["Already contacted — skipped", report.previouslyContacted || 0, "#FFFFFF"], ["Duplicates", report.duplicates, "#FFF9C4"], ["Invalid", report.invalid, "#FFB4A8"]] as const).map(([l, v, c]) => (
                    <div key={l} className="border-2 border-black p-2" style={{ background: c }}><span className="block text-xl font-black">{v}</span><span className="text-[10px] font-black uppercase">{l}</span></div>
                  ))}
                </div>
              )}
            </div>
          </section>

          </div>}
          {step === 2 && <section className="border-2 border-black bg-white shadow-[4px_4px_0_#000]">
            <h3 className="border-b-2 border-black bg-[#90A8ED] px-3 py-2 text-sm font-black uppercase">Invite template for "{campName}"</h3>
            <div className="p-3 flex flex-col gap-3">
              {selTpl ? <>
                <p className="text-[11px] font-black uppercase" data-testid="text-selected-template">Selected: {selTpl.name} · {selTpl.category || "—"} · {selTpl.status || "—"}</p>
                <div className="border-2 border-black bg-[#DCF8C6] p-3 text-xs font-medium leading-relaxed break-words" data-testid="text-template-preview">
                  <RichText text={selTpl.body || ""} />
                  {selTpl.button && selTpl.button.type !== "NONE" && <div className="mt-2 border-t border-black/30 pt-2 text-center font-black text-[#075E54]">{selTpl.button.text}</div>}
                </div>
              </> : <p className="border-2 border-dashed border-black p-3 text-xs font-bold" data-testid="text-no-template">{data ? "No template selected for this campaign. Pick an approved Marketing template below." : "Loading template…"}</p>}

              <p className="text-xs font-black uppercase">Approved templates you can use</p>
              {pickable.length === 0 && <p className="border-2 border-dashed border-black p-3 text-xs font-bold">No approved Marketing template with the Academy button yet. Create one and submit it to Meta.</p>}
              <ul className="flex flex-col gap-2">
                {pickable.map(t => (
                  <li key={t.id} className={`border-2 border-black p-2 text-xs ${pick === t.id ? "bg-[#FFF9C4]" : "bg-[#F4F4F0]"}`}>
                    <label className="flex items-start gap-2 font-bold"><input type="radio" name="pick-template" checked={pick === t.id} onChange={() => { setPick(t.id); setPickAck(false); }} className="mt-0.5 accent-black" data-testid={`radio-template-${t.id}`} />
                      <span className="min-w-0"><span className="font-black">{t.label || t.name}</span>{t.id === campaign?.selectedTemplateId && <span className="ml-1 border border-black bg-black text-white px-1 text-[10px] font-black uppercase">Selected</span>}
                        <span className="block font-medium opacity-80 line-clamp-2">{t.body}</span></span></label>
                  </li>
                ))}
              </ul>
              {pick && pick !== campaign?.selectedTemplateId && <>
                <label className="flex items-start gap-2 text-xs font-bold"><input type="checkbox" checked={pickAck} onChange={e => setPickAck(e.target.checked)} className="mt-0.5 h-4 w-4 accent-black" data-testid="checkbox-pick-ack" />Future invites in "{campName}" use this template. Nothing is sent now.</label>
                <button className={`${btn} bg-[#23A094] text-white self-start`} disabled={!pickAck || !!busy} onClick={() => { const id = pick; void run("pick", async () => { await selectTemplate(id, sid0()); return () => { setPick(null); setPickAck(false); return "Template selected. No messages were sent."; }; }); }} data-testid="button-pick-template">{busy === "pick" ? "Selecting…" : "Use this template"}</button>
              </>}
              <button className={`${btn} bg-white self-start`} onClick={onOpenTemplates} data-testid="button-create-template">Create or edit templates</button>
            </div>
          </section>}
          {step === 3 && <section className="border-2 border-black bg-white shadow-[4px_4px_0_#000] p-3 flex flex-col gap-3" data-testid="panel-review">
            <h3 className="text-sm font-black uppercase">Review "{campName}"</h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {([["Imported", counts?.imported], ["Pending", counts?.pending], ["Sent", counts?.sent], ["Opt-outs", counts?.optedOut]] as const).map(([l, v]) => (
                <div key={l} className="border-2 border-black bg-[#F4F4F0] p-2"><span className="block text-xl font-black tabular-nums">{v ?? "—"}</span><span className="text-[10px] font-black uppercase">{l}</span></div>
              ))}
            </div>
            <p className="text-xs font-bold">Template: {selTpl ? `${selTpl.name} (${selTpl.status || "—"})` : "none selected"}</p>
            {!selTpl && <p className="text-xs font-bold text-[#B83227]">Pick a template in step 3 before launching.</p>}
            <p className="text-[11px] font-bold">The next step asks the server for a launch preview with the exact recipients and message. Nothing is sent until you confirm.</p>
          </section>}
          {step === 4 && <section className="border-2 border-black bg-white shadow-[4px_4px_0_#000]">
            <h3 className="border-b-2 border-black bg-[#FF90E8] px-3 py-2 text-sm font-black uppercase">Launch</h3>
            <div className="p-3 flex flex-col gap-3">
              <p className="border-2 border-black bg-[#F4F4F0] p-2 text-[11px] font-bold" data-testid="text-routing-note">Replies from academy leads are routed to admissions with the venue bot paused, so they never get venue auto-replies. Answer them from the DJ Academy inbox.</p>
              <div className="flex flex-wrap gap-2">
                <button className={`${btn} bg-white`} disabled={!!busy} onClick={() => void run("tpl", async () => { const t = await academyTemplateStatus(sid0()); return () => `Template status: ${t}`; })} data-testid="button-template-status">{busy === "tpl" ? "Checking…" : "Check Meta status"}</button>
                {running
                  ? <button className={`${btn} bg-[#FFB4A8]`} disabled={!!busy} onClick={() => void run("pause", async () => { await academyPause(sid0()); return () => "Campaign paused. Any message already dispatched may still finish."; })} data-testid="button-pause">{busy === "pause" ? "Pausing…" : "Pause sending"}</button>
                  : <button className={`${btn} bg-[#FF90E8]`} disabled={!!busy || !data} onClick={() => void run("preview", async () => { const p = await launchPreview(sid0()); return () => { setPreview(p); setConfirmLaunch(true); setLaunchAck(false); return undefined; }; })} data-testid="button-launch">{busy === "preview" ? "Preparing preview…" : "Preview launch…"}</button>}
              </div>
              {running && <p className="text-[11px] font-bold">Pause stops new sends. Any message already dispatched may still finish.</p>}
              {confirmLaunch && !running && preview && (
                <div role="dialog" aria-label="Confirm launch" className="border-2 border-black bg-[#FFF9C4] p-3 text-xs font-bold flex flex-col gap-2" data-testid="panel-confirm-launch">
                  <p className="text-sm font-black">Send to {preview.eligible} eligible lead{preview.eligible === 1 ? "" : "s"} in "{preview.campaignName}"?</p>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1" data-testid="panel-launch-breakdown">
                    {([["Will send", preview.eligible, "#23A094"], ["Blocked / opted out", preview.blocked, "#D9D9D2"], ["Already contacted", preview.alreadyContacted, "#FFFFFF"], ["Failed earlier", preview.failed, "#FFB4A8"], ["Unknown earlier", preview.unknown, "#E0D6FF"]] as const).map(([l, v, c]) => (
                      <div key={l} className="border-2 border-black p-1.5" style={{ background: c }}><span className="block text-lg font-black tabular-nums">{v}</span><span className="text-[10px] font-black uppercase">{l}</span></div>
                    ))}
                  </div>
                  <p>Template <span className="font-black">{preview.templateName}</span> from +{preview.sender}. Exact message:</p>
                  <div className="border-2 border-black bg-[#DCF8C6] p-3 font-medium leading-relaxed break-words" data-testid="text-launch-template">
                    <RichText text={preview.templateBody} />
                    {preview.buttonText && <div className="mt-2 border-t border-black/30 pt-2 text-center font-black text-[#075E54]">{preview.buttonText}</div>}
                  </div>
                  <p>Each is a paid WhatsApp marketing message billed by Meta. Failed, unknown, contacted and opted-out leads are never resent. Pause stops new sends, but any message already dispatched may still finish.</p>
                  <p>Preview valid until {new Date(preview.expiresAtMs).toLocaleTimeString("en-IN")}. After that, open a new preview.</p>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={launchAck} onChange={e => setLaunchAck(e.target.checked)} className="h-4 w-4 accent-black" data-testid="checkbox-launch-ack" />I understand these are paid marketing messages.</label>
                  <div className="flex gap-2">
                    <button className={`${btn} bg-black text-white`} disabled={!launchAck || !!busy || preview.eligible === 0} onClick={() => void run("start", async () => { await startWithPreview(sid0(), preview.previewId); return () => { setConfirmLaunch(false); setPreview(null); return "Campaign started."; }; })} data-testid="button-confirm-launch">{busy === "start" ? "Starting…" : "Confirm launch"}</button>
                    <button className={`${btn} bg-white`} onClick={() => { setConfirmLaunch(false); setPreview(null); }} data-testid="button-cancel-launch">Cancel</button>
                  </div>
                </div>
              )}

            </div>
          </section>}
          <div className="flex justify-between gap-2">
            <button className={`${btn} bg-white`} disabled={step === 0} onClick={() => setStep(step - 1)} data-testid="button-step-back">Back</button>
            {step < 4 && <button className={`${btn} bg-black text-white`} onClick={() => setStep(step + 1)} data-testid="button-step-next">Next: {STEPS[step + 1]}</button>}
          </div>
        </>}

        {view === "templates" && <>
          {onReturnToCampaign && <button className={`${btn} bg-[#F2C744] self-start`} onClick={onReturnToCampaign} data-testid="button-return-campaign">Return to campaign "{campName}"</button>}
        {staffId && uidNow && <TemplateEditor key={`${uidNow}-${staffId}-${campaignId}`} campaignId={campaignId} campaignName={campName}
          selectedTemplateId={campaign?.selectedTemplateId ?? (selTpl?.id || null)} onSelected={() => { void load(); void loadCampaigns(); }}
          isLive={() => mounted.current && staffRef.current === staffId && campRef.current === campaignId && currentUid() === uidNow && uidRef.current === uidNow} />}

        </>}

        {view === "leads" && <>
        <section aria-label="Lead counts" className="flex flex-col gap-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
            {TILES.map(t => {
              const active = filter === t.key;
              return (
                <button key={t.key} onClick={() => selectFilter(t.key)} aria-pressed={active}
                  className={`border-2 border-black p-3 text-left transition-transform focus-visible:outline focus-visible:outline-2 focus-visible:outline-black ${active ? "-translate-x-[2px] -translate-y-[2px] shadow-[4px_4px_0_#000] ring-2 ring-black" : "shadow-[2px_2px_0_#000] hover:-translate-y-px"}`}
                  style={{ background: t.bg }} data-testid={`tile-count-${t.key}`}>
                  {counts ? <span className="block text-2xl font-black tabular-nums" data-testid={`text-count-${t.key}`}>{counts[t.key]}</span>
                    : <span className="block h-8 w-12 bg-black/10 animate-pulse" />}
                  <span className="block text-[10px] font-black uppercase tracking-wider mt-1">{t.label}</span>
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button className={`${btn} ${filter === "all" ? "bg-black text-white" : "bg-white"}`} onClick={() => selectFilter("all")} aria-pressed={filter === "all"} data-testid="button-show-all">Show all leads</button>
            <p className="text-[11px] font-bold">Sent means Meta accepted the message; it can overlap with later delivery failures. Read is included in Delivered. Sending is in progress and is not the same as Unknown.</p>
          </div>
          {(counts?.unknown || 0) > 0 && <p className="border-2 border-black bg-[#E0D6FF] p-2 text-xs font-bold">Unknown means Meta did not confirm whether the message was sent. These are never retried automatically. Check with the lead before contacting again.</p>}
        </section>

        <section ref={resultsRef} className="border-2 border-black bg-white shadow-[4px_4px_0_#000] scroll-mt-3" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-black px-3 py-2" style={{ background: tile?.bg || "#C4F1F9" }}>
            <h3 className="text-sm font-black uppercase" data-testid="text-results-heading">{heading} — {filtered.length} {filtered.length === 1 ? "person" : "people"}</h3>
            <div className="flex flex-wrap gap-2">
              <button className={`${btn} bg-white py-1`} disabled={!!busy} onClick={() => void doExport("qualified")} data-testid="button-export-qualified">{busy === "x-qualified" ? "Exporting…" : "Export qualified"}</button>
              <button className={`${btn} bg-white py-1`} disabled={!!busy} onClick={() => void doExport("completed")} data-testid="button-export-completed">{busy === "x-completed" ? "Exporting…" : "Export completed forms"}</button>
              <button className={`${btn} bg-white py-1`} disabled={!!busy} onClick={() => void doExport("all")} data-testid="button-export-all">{busy === "x-all" ? "Exporting…" : "Export all"}</button>
            </div>
          </div>
          {(groupCounts.meta_restricted + groupCounts.undeliverable + groupCounts.temporary + groupCounts.unknown + groupCounts.other) > 0 && (
            <div className="border-b-2 border-black px-3 py-2 flex flex-wrap items-center gap-2 bg-[#FFF0F0]" data-testid="panel-failure-groups">
              <span className="text-[11px] font-black uppercase">Problems:</span>
              <button className={`${btn} py-1 ${failGroup === "any" ? "bg-black text-white" : "bg-white"}`} onClick={() => { setFailGroup("any"); setPage(0); }} data-testid="button-failgroup-any">Any</button>
              {(Object.keys(FAILURE_GROUP_LABEL) as FailureGroup[]).filter(g => groupCounts[g] > 0).map(g => (
                <button key={g} className={`${btn} py-1 ${failGroup === g ? "bg-black text-white" : "bg-white"}`} onClick={() => { setFailGroup(g); setPage(0); }} data-testid={`button-failgroup-${g}`}>{FAILURE_GROUP_LABEL[g]} ({groupCounts[g]})</button>
              ))}
              <span className="text-[11px] font-bold">Grouping is a plain-language guide. Nothing is retried automatically.</span>
            </div>
          )}
          {!fuWarned && <p className="border-b-2 border-black bg-[#FFF9C4] px-3 py-2 text-xs font-bold">Follow-up status is manual tracking only. Marking "Advance paid" does not collect or verify any payment. <button className="underline font-black" onClick={() => setFuWarned(true)}>Got it</button></p>}
          <div className="p-3">
            {loading && !data && <div className="flex flex-col gap-2">{[0, 1, 2].map(i => <div key={i} className="h-14 border-2 border-black/20 bg-black/5 animate-pulse" />)}</div>}
            {data && filtered.length === 0 && (
              <div className="border-2 border-dashed border-black p-6 text-center" data-testid="status-leads-empty">
                <p className="text-sm font-black uppercase">{data.leads.length ? "No one in this view" : "No leads yet"}</p>
                <p className="text-xs font-bold mt-1">{data.leads.length ? "Pick another count or show all leads." : "Import a Meta lead export in Campaigns to start the waitlist."}</p>
              </div>
            )}
            <ul className="flex flex-col gap-2">
              {visible.map(l => (
                <li key={l.id} className="border-2 border-black p-3 text-xs bg-[#F4F4F0]" data-testid={`row-lead-${l.id}`}>
                  <div className="grid gap-2 md:grid-cols-[1.4fr_1fr_1.2fr_auto] md:items-center">
                    <div className="min-w-0">
                      <p className="font-black truncate">{l.name || "Unnamed"}</p>
                      <p className="font-medium break-all">{l.phone}{l.email ? ` · ${l.email}` : ""}</p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <span className="border border-black bg-white px-1 font-black uppercase">{human(l.deliveryStatus || l.state) || "pending"}</span>
                      {l.category && <span className={`border border-black px-1 font-black uppercase ${isQualified(l.category) ? "bg-[#23A094] text-white" : "bg-[#FF90E8]"}`}>{CATEGORY_LABEL[l.category] || human(l.category)}</span>}
                    </div>
                    <div className="font-bold">{l.submittedAtMs ? <>Joining: {JOINING_LABEL[l.joining || ""] || "—"} · {ADVANCE_LABEL[l.advance || ""] || "Advance: —"}</> : <span className="opacity-60">Form not submitted</span>}</div>
                    <div className="flex flex-wrap gap-2 items-center">
                      <label>
                        <span className="sr-only">Follow-up for {l.name}</span>
                        <select value={l.followUp || "not_contacted"} disabled={!!busy}
                          onChange={e => { const v = e.target.value as FollowUp; void run(`fu-${l.id}`, async () => { await academyFollowUp(l.id, v, sid0()); return () => `${l.name || "Lead"} marked ${FU_LABEL[v]}.`; }); }}
                          className="border-2 border-black bg-white px-2 py-1.5 font-black uppercase text-[11px]" data-testid={`select-followup-${l.id}`}>
                          {FOLLOW_UPS.map(f => <option key={f} value={f}>{FU_LABEL[f]}</option>)}
                        </select>
                      </label>
                      <a href={`tel:+${l.phone.replace(/[^\d]/g, "")}`} className={`${btn} bg-white py-1.5`} data-testid={`link-call-${l.id}`}>Call</a>
                      <button className={`${btn} bg-[#DCF8C6] py-1.5`} disabled={!!busy} onClick={() => void openChat(l)} data-testid={`button-chat-${l.id}`}>{busy === `chat-${l.id}` ? "Checking…" : "Open WhatsApp chat"}</button>
                    </div>
                  </div>
                  {(l.errorCode || l.errorMessage) && (
                    <p className="mt-2 border-2 border-[#B83227] bg-[#FFF0F0] px-2 py-1 font-bold text-[#B83227] break-words" data-testid={`text-lead-error-${l.id}`}>
                      {failureGroup(l) && <span className="font-black uppercase mr-1">{FAILURE_GROUP_LABEL[failureGroup(l)!]} ·</span>}{l.errorCode && <span className="font-black uppercase mr-1">{human(l.errorCode)}:</span>}{l.errorMessage || "Send error"}
                    </p>
                  )}
                  {chat?.leadId === l.id && (
                    <div className="mt-2 border-2 border-black bg-white p-2 flex flex-wrap items-center gap-2" data-testid={`panel-chat-${l.id}`}>
                      {chat.info.optedOut
                        ? <span className="font-black text-[#B83227]">Opted out. Do not message this person.</span>
                        : chat.info.replyWindowOpen
                          ? <span className="font-black text-[#1B7A70]">Reply window open: a normal reply is allowed.</span>
                          : <span className="font-black">Reply window closed: an approved template is needed to message.</span>}
                      {!!chat.info.lastInboundAtMs && <span className="font-medium">Last message from lead {new Date(chat.info.lastInboundAtMs).toLocaleString("en-IN")}</span>}
                      <button className={`${btn} bg-[#23A094] text-white py-1 ml-auto`} disabled={!chat.info.phone} onClick={() => onOpenInbox(chat.info.phone)} data-testid={`button-open-inbox-${l.id}`}>Open in inbox</button>
                      <button className="text-xs font-black underline" onClick={() => setChat(null)}>Close</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {pages > 1 && (
              <nav className="mt-3 flex items-center justify-between gap-2" aria-label="Lead pages">
                <button className={`${btn} bg-white`} disabled={safePage === 0} onClick={() => { setPage(safePage - 1); resultsRef.current?.scrollIntoView({ block: "start" }); }} data-testid="button-page-prev">Previous</button>
                <span className="text-xs font-black" data-testid="text-page">Page {safePage + 1} of {pages}</span>
                <button className={`${btn} bg-white`} disabled={safePage >= pages - 1} onClick={() => { setPage(safePage + 1); resultsRef.current?.scrollIntoView({ block: "start" }); }} data-testid="button-page-next">Next</button>
              </nav>
            )}
          </div>
        </section>
        </>}
      </div>
    </div>
  );
}
