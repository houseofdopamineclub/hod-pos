import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  getWorkspace, saveTemplate, submitTemplate, refreshTemplateStatus, selectTemplate, testTemplate,
  type Draft, type Template, type TemplateCategory, type ButtonType, type TestResult, type Workspace,
} from "@/lib/academy-campaign";

const btn = "border-2 border-black px-3 py-2 text-xs font-black uppercase shadow-[2px_2px_0_#000] transition-transform hover:-translate-y-px active:translate-y-px active:shadow-none disabled:opacity-50 disabled:pointer-events-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";
const field = "border-2 border-black bg-white px-2 py-1.5 text-xs font-bold w-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-black";

const STATUS_BG: Record<string, string> = {
  DRAFT: "#F4F4F0", SUBMITTING: "#C4F1F9", PENDING: "#FFF9C4", APPROVED: "#23A094", REJECTED: "#FFB4A8",
  PAUSED: "#D9D9D2", DISABLED: "#D9D9D2", SUBMISSION_UNKNOWN: "#E0D6FF",
};
const CATEGORY_HELP: Record<TemplateCategory, string> = {
  MARKETING: "Promotions, invitations and anything that encourages a lead to act. Only Marketing templates can be used for the Academy campaign. Meta makes the final category decision and may re-categorise a template.",
  UTILITY: "Only for a specific transaction or request the person already made (for example confirming a booking they placed). No promotional wording. Meta reviews and will reclassify it as Marketing if it promotes anything. Cannot launch the Academy campaign.",
  AUTHENTICATION: "One-time passcode messages only. Meta generates the body and a copy-code button; you only choose the security note and code expiry. Cannot launch the Academy campaign.",
};

/** Line breaks and *bold* only, rendered as React text. */
export function RichText({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  return <>{lines.map((line, i) => {
    const parts: ReactNode[] = []; const re = /\*([^*\n]+)\*/g; let last = 0; let m: RegExpExecArray | null; let k = 0;
    while ((m = re.exec(line))) {
      if (m.index > last) parts.push(line.slice(last, m.index));
      parts.push(<strong key={k++}>{m[1]}</strong>); last = m.index + m[0].length;
    }
    if (last < line.length) parts.push(line.slice(last));
    return <Fragment key={i}>{parts}{i < lines.length - 1 && <br />}</Fragment>;
  })}</>;
}

export function varsIn(body: string) {
  const out: number[] = []; const re = /\{\{(\d+)\}\}/g; let m: RegExpExecArray | null;
  while ((m = re.exec(body))) { const n = Number(m[1]); if (!out.includes(n)) out.push(n); }
  return out.sort((a, b) => a - b);
}

function validate(d: Draft): string[] {
  const e: string[] = [];
  if (!d.label.trim()) e.push("Give the template a label.");
  if (d.category === "AUTHENTICATION") {
    if (!(d.expiryMinutes >= 1 && d.expiryMinutes <= 90)) e.push("Code expiry must be 1 to 90 minutes.");
    return e;
  }
  if (!d.body.trim()) e.push("Body is required.");
  if (d.body.length > 1024) e.push("Body is longer than 1024 characters.");
  const v = varsIn(d.body);
  if (v.length > 5) e.push("Use at most 5 variables.");
  v.forEach((n, i) => { if (n !== i + 1) e.push("Variables must be numbered in order from {{1}} without gaps."); });
  v.forEach((_, i) => { if (!(d.examples[i] || "").trim()) e.push(`Add an example for {{${i + 1}}}.`); });
  if (/^\s*\{\{\d+\}\}|\{\{\d+\}\}\s*$/.test(d.body.trim()) && v.length) e.push("Body should not start or end with a variable (Meta rejects this).");
  const b = d.button;
  if (b.type !== "NONE" && !b.text.trim()) e.push("Button text is required.");
  if (b.text.length > 25) e.push("Button text must be 25 characters or fewer.");
  if (b.type === "URL" && !/^https:\/\/[^\s{}]+$/.test(b.url || "")) e.push("URL button needs a static https:// link (no variables).");
  if (b.type === "PHONE" && !/^\+?[1-9]\d{7,14}$/.test((b.phone || "").replace(/\s/g, ""))) e.push("Phone button needs an international number, digits only (e.g. 919686444906).");
  if (d.category === "UTILITY" && !d.utilityConfirmed) e.push("Confirm the Utility message relates to a specific transaction or request.");
  return e;
}

function fillExamples(body: string, ex: string[]) { return body.replace(/\{\{(\d+)\}\}/g, (_, n) => ex[Number(n) - 1] || `{{${n}}}`); }
const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
const errMsg = (e: unknown, f: string) => (e instanceof Error ? e.message : f);

export function PhonePreview({ body, buttonText, sender, auth }: { body: string; buttonText?: string; sender?: string; auth?: boolean }) {
  return (
    <div className="border-2 border-black bg-[#ECE5DD] p-3" data-testid="panel-phone-preview">
      {sender && <p className="text-[10px] font-black uppercase tracking-wider mb-2">From +{sender}</p>}
      <div className="max-w-[320px] bg-[#DCF8C6] border-2 border-black p-3 text-xs font-medium leading-relaxed break-words">
        {auth ? <p className="italic">Meta generates this message: "&lt;code&gt; is your verification code." with your chosen security note and expiry.</p> : <RichText text={body || " "} />}
        {buttonText && <div className="mt-2 border-t border-black/30 pt-2 text-center font-black text-[#075E54]">{buttonText}</div>}
      </div>
    </div>
  );
}

interface Props { campaignId: string; campaignName: string; selectedTemplateId?: string | null; onSelected: () => void; isLive: () => boolean }

export default function TemplateEditor({ campaignId, campaignName, selectedTemplateId, onSelected, isLive }: Props) {
  const [ws, setWs] = useState<Workspace | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState(""); const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<{ draft: Draft; versionOf?: string } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [testPhone, setTestPhone] = useState(""); const [ownAck, setOwnAck] = useState(false);
  const [test, setTest] = useState<{ templateId: string; requestId: string; phone: string; result?: TestResult } | null>(null);
  const [selectAck, setSelectAck] = useState(false);
  const isLiveRef = useRef(isLive); isLiveRef.current = isLive;
  const mountedRef = useRef(false);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const liveRef = useRef(() => mountedRef.current && isLiveRef.current());
  const [pollErr, setPollErr] = useState("");
  const polling = useRef(false);

  const load = async () => {
    setLoadErr("");
    try { const w = await getWorkspace(); if (liveRef.current()) setWs(w); }
    catch (e) { if (liveRef.current()) setLoadErr(errMsg(e, "Could not load templates.")); }
  };
  useEffect(() => { void load(); }, []);

  const templates = ws?.templates || [];
  const active = templates.find(t => t.id === activeId) || null;
  const patch = (t: Template) => setWs(w => w ? { ...w, templates: w.templates.some(x => x.id === t.id) ? w.templates.map(x => x.id === t.id ? t : x) : [t, ...w.templates] } : w);

  const act = async (key: string, fn: () => Promise<string | void>) => {
    if (busy) return; setBusy(key); setErr(""); setNotice("");
    try { const m = await fn(); if (liveRef.current() && m) setNotice(m); }
    catch (e) { if (liveRef.current()) setErr(errMsg(e, "Action failed.")); }
    finally { if (liveRef.current()) setBusy(null); }
  };

  // Free status polling while an open template is pending. No paid calls.
  const pendingOpen = active && (active.status === "PENDING" || active.status === "SUBMITTING");
  useEffect(() => {
    if (!pendingOpen || !active) return; const id = active.id;
    const tick = async () => {
      if (polling.current) return; polling.current = true;
      try { const tp = await refreshTemplateStatus(id); if (liveRef.current() && tp) { patch(tp); setPollErr(""); } }
      catch (e) { if (liveRef.current()) setPollErr(errMsg(e, "Status check failed.")); }
      finally { polling.current = false; }
    };
    const t = setInterval(() => void tick(), 30000);
    return () => clearInterval(t);
  }, [pendingOpen, active?.id]);

  const d = editing?.draft;
  const errors = useMemo(() => (d ? validate(d) : []), [d]);
  const setD = (p: Partial<Draft>) => setEditing(e => e ? { ...e, draft: { ...e.draft, ...p } } : e);
  const vars = d ? varsIn(d.body) : [];

  const selectable = (t: Template) => t.status === "APPROVED" && t.matches === true && t.actualCategory === "MARKETING" && t.button?.type === "ACADEMY" && varsIn(t.body || "").every(n => n <= 1);
  const whyNot = (t: Template) => t.status !== "APPROVED" ? "Not approved by Meta yet." : t.actualCategory !== "MARKETING" ? "Meta has not confirmed this as Marketing; only Marketing templates can launch the Academy campaign." : t.matches !== true ? "Meta's approved copy does not match this saved version." : t.button?.type !== "ACADEMY" ? "Needs the Academy form button." : "Body may only use {{1}} (lead name).";

  if (!ws) return (
    <section className="border-2 border-black bg-white shadow-[4px_4px_0_#000] p-3" data-testid="panel-templates">
      {loadErr ? <div role="alert" className="text-xs font-bold text-[#B83227] flex gap-2">{loadErr}<button className="underline font-black" onClick={() => void load()}>Retry</button></div>
        : <div className="flex flex-col gap-2">{[0, 1].map(i => <div key={i} className="h-10 bg-black/5 border-2 border-black/20 animate-pulse" />)}</div>}
    </section>
  );

  return (
    <section className="border-2 border-black bg-white shadow-[4px_4px_0_#000]" data-testid="panel-templates">
      <div className="border-b-2 border-black bg-[#C4F1F9] px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-black uppercase">Message templates</h3>
        <div className="flex gap-2">
          <button className={`${btn} bg-white py-1`} disabled={!!busy} onClick={() => void act("reload", async () => { await load(); })} data-testid="button-reload-templates">Reload</button>
          <button className={`${btn} bg-black text-white py-1`} disabled={!!busy} onClick={() => { setEditing({ draft: { ...ws.defaultDraft, examples: [...(ws.defaultDraft.examples || [])], button: { ...ws.defaultDraft.button } } }); setActiveId(null); }} data-testid="button-new-template">New template</button>
        </div>
      </div>
      {err && <p role="alert" className="border-b-2 border-black bg-[#FFF0F0] px-3 py-2 text-xs font-bold text-[#B83227]" data-testid="error-templates">{err}</p>}
      {notice && <p role="status" className="border-b-2 border-black bg-[#DCF8C6] px-3 py-2 text-xs font-bold" data-testid="status-templates-notice">{notice}</p>}

      <div className="grid gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <ul className="flex flex-col gap-2" data-testid="list-templates">
          {templates.length === 0 && <li className="border-2 border-dashed border-black p-4 text-xs font-bold text-center">No templates yet. Start from the approved owner copy with New template.</li>}
          {templates.map(t => {
            const sel = t.id === selectedTemplateId;
            return (
              <li key={t.id}>
                <button onClick={() => { setActiveId(t.id); setEditing(null); setOwnAck(false); setSelectAck(false); setPollErr(""); }} aria-pressed={activeId === t.id}
                  className={`w-full text-left border-2 border-black p-2 text-xs ${activeId === t.id ? "bg-[#FFF9C4] shadow-[3px_3px_0_#000]" : "bg-[#F4F4F0]"}`} data-testid={`row-template-${t.id}`}>
                  <span className="flex flex-wrap items-center gap-1">
                    <span className="font-black truncate">{t.label || t.name}</span>
                    <span className="border border-black px-1 font-black uppercase text-[10px]" style={{ background: STATUS_BG[t.status] || "#fff", color: t.status === "APPROVED" ? "#fff" : undefined }}>{t.status.replace(/_/g, " ")}</span>
                    <span className="border border-black bg-white px-1 font-black uppercase text-[10px]">{t.actualCategory || t.category}</span>
                    {sel && <span className="border border-black bg-black text-white px-1 font-black uppercase text-[10px]" data-testid={`status-selected-${t.id}`}>Selected for this campaign</span>}
                    {!sel && t.status === "APPROVED" && <span className="text-[10px] font-bold opacity-70">Approved, not selected</span>}
                  </span>
                  <span className="block mt-1 font-medium opacity-70 truncate">{t.name}{t.versionOf ? ` · version of ${t.versionOf}` : ""}</span>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="min-w-0">
          {!editing && !active && <div className="border-2 border-dashed border-black p-6 text-xs font-bold text-center">Pick a template to review, test or select. Approved templates are never changed; editing makes a new version.</div>}

          {!editing && active && (
            <div className="flex flex-col gap-3" data-testid="panel-template-detail">
              <PhonePreview body={fillExamples(active.body || "", active.examples || [])} buttonText={active.button?.type !== "NONE" ? active.button?.text : undefined} sender={ws.sender} auth={active.category === "AUTHENTICATION"} />
              {active.reason && <p className="border-2 border-[#B83227] bg-[#FFF0F0] p-2 text-xs font-bold text-[#B83227]">Meta: {active.reason}</p>}
              {active.status === "SUBMISSION_UNKNOWN" && <p className="border-2 border-black bg-[#E0D6FF] p-2 text-xs font-bold">Meta did not confirm the submission. Refresh status before submitting again.</p>}
              {active.actualCategory && active.actualCategory !== active.category && <p className="border-2 border-black bg-[#FFF9C4] p-2 text-xs font-bold">You chose {active.category}; Meta categorised it as {active.actualCategory}.</p>}
              <div className="flex flex-wrap gap-2">
                <button className={`${btn} bg-white`} disabled={!!busy} onClick={() => setEditing({ draft: { label: `${active.label || active.name} v2`, category: active.category, language: "en", body: active.body || "", examples: [...(active.examples || [])], button: { ...(active.button || { type: "NONE", text: "" }) }, utilityConfirmed: false, securityRecommendation: !!active.securityRecommendation, expiryMinutes: active.expiryMinutes || 10 }, versionOf: active.id })} data-testid="button-edit-copy">Edit as new version</button>
                {active.status === "DRAFT" && <button className={`${btn} bg-[#F2C744]`} disabled={!!busy} onClick={() => void act("submit", async () => { const t = await submitTemplate(active.id); if (liveRef.current()) patch(t); return `Submitted to Meta. Status: ${t.status}.`; })} data-testid="button-submit-template">{busy === "submit" ? "Submitting…" : "Submit to Meta"}</button>}
                {active.status !== "DRAFT" && <button className={`${btn} bg-white`} disabled={!!busy} onClick={() => void act("status", async () => { const t = await refreshTemplateStatus(active.id); if (liveRef.current()) patch(t); return `Status: ${t.status}.`; })} data-testid="button-refresh-template-status">{busy === "status" ? "Checking…" : "Refresh status"}</button>}
              </div>
              {pollErr && <p role="alert" className="border-2 border-[#B83227] bg-[#FFF0F0] p-2 text-xs font-bold text-[#B83227] flex gap-2" data-testid="error-template-poll">Last status check failed: {pollErr}<button className="underline font-black" disabled={!!busy} onClick={() => void act("status", async () => { const t = await refreshTemplateStatus(active.id); if (liveRef.current()) { patch(t); setPollErr(""); } return `Status: ${t.status}.`; })}>Retry</button></p>}
              {pendingOpen && <p className="text-[11px] font-bold">Checking Meta review status every 30 seconds while this is open. Approval never selects or sends anything automatically.</p>}

              <div className="border-2 border-black p-2 flex flex-col gap-2 bg-[#F4F4F0]">
                <p className="text-xs font-black uppercase">Use for "{campaignName}"</p>
                {active.id === selectedTemplateId ? <p className="text-xs font-bold" data-testid="text-already-selected">This template is selected for this campaign.</p>
                  : selectable(active) ? <>
                    <label className="flex items-start gap-2 text-xs font-bold"><input type="checkbox" checked={selectAck} onChange={e => setSelectAck(e.target.checked)} className="mt-0.5 h-4 w-4 accent-black" data-testid="checkbox-select-ack" />Future invites in this campaign use this template. Nothing is sent now.</label>
                    <button className={`${btn} bg-[#23A094] text-white self-start`} disabled={!selectAck || !!busy} onClick={() => void act("select", async () => { await selectTemplate(active.id, campaignId); if (liveRef.current()) { setSelectAck(false); onSelected(); } return "Template selected. No messages were sent."; })} data-testid="button-select-template">{busy === "select" ? "Selecting…" : "Select template"}</button>
                  </> : <p className="text-xs font-bold text-[#B83227]">Cannot select: {whyNot(active)}</p>}
              </div>

              {active.status === "APPROVED" && (
                <div className="border-2 border-black p-2 flex flex-col gap-2 bg-[#FFF9C4]" data-testid="panel-test-send">
                  <p className="text-xs font-black uppercase">Paid test send</p>
                  <p className="text-[11px] font-bold">Sends one real WhatsApp message, billed by Meta. Only use your own number. Test sends are rate-limited.</p>
                  <input className={field} inputMode="numeric" placeholder="Your number, e.g. 9198xxxxxxxx" value={testPhone} onChange={e => { setTestPhone(e.target.value.replace(/[^\d]/g, "")); setOwnAck(false); }} data-testid="input-test-phone" />
                  <label className="flex items-start gap-2 text-xs font-bold"><input type="checkbox" checked={ownAck} onChange={e => setOwnAck(e.target.checked)} className="mt-0.5 h-4 w-4 accent-black" data-testid="checkbox-own-number" />This is my own number and I accept the charge.</label>
                  {(() => {
                    const doSend = (templateId: string, phone: string, requestId: string) => act("test", async () => {
                      setTest({ templateId, requestId, phone }); setOwnAck(false);
                      const r = await testTemplate(templateId, phone, requestId);
                      if (liveRef.current()) setTest({ templateId, requestId, phone, result: r });
                      return undefined;
                    });
                    const open = test && (!test.result || test.result.state === "unknown");
                    return <div className="flex flex-col gap-2">
                      {open && test && <div className="border-2 border-black bg-[#E0D6FF] p-2 text-[11px] font-bold flex flex-wrap items-center gap-2" data-testid="panel-test-pending">
                        <span>Earlier test to +{test.phone} has no confirmed outcome. Check your phone first. Retrying reuses the same request, so it is not charged twice.</span>
                        <button className={`${btn} bg-white py-1`} disabled={!!busy} onClick={() => void doSend(test.templateId, test.phone, test.requestId)} data-testid="button-retry-test">Retry same request</button>
                      </div>}
                      <button className={`${btn} bg-black text-white self-start`} disabled={!ownAck || testPhone.length < 10 || !!busy} onClick={() => void doSend(active.id, testPhone, uuid())} data-testid="button-send-test">{busy === "test" ? "Sending…" : open ? "Send a new, separate test" : "Send one test"}</button>
                    </div>;
                  })()}
                  {test?.result && test.templateId === active.id && (
                    <p className={`text-xs font-bold border-2 border-black p-2 ${test.result.state === "sent" ? "bg-[#DCF8C6]" : test.result.state === "failed" ? "bg-[#FFB4A8]" : "bg-[#E0D6FF]"}`} data-testid="status-test-result">
                      {test.result.state === "sent" && `Sent. Message ID ${test.result.messageId || "—"}.`}
                      {test.result.state === "failed" && `Failed${test.result.errorCode ? ` (${test.result.errorCode})` : ""}.`}
                      {test.result.state === "unknown" && "Meta did not confirm. Check your phone before trying again. This is not retried automatically."}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {editing && d && (
            <div className="flex flex-col gap-3" data-testid="panel-template-form">
              {editing.versionOf && <p className="border-2 border-black bg-[#FFF9C4] p-2 text-xs font-bold">Saving creates a new version. The original stays unchanged and stays selected until you select the new one.</p>}
              <label className="text-xs font-black uppercase">Label<input className={field} value={d.label} onChange={e => setD({ label: e.target.value })} data-testid="input-template-label" /></label>
              <fieldset className="flex flex-col gap-1">
                <legend className="text-xs font-black uppercase">Category</legend>
                <div className="flex flex-wrap gap-2">
                  {(["MARKETING", "UTILITY", "AUTHENTICATION"] as TemplateCategory[]).map(c => (
                    <button key={c} type="button" aria-pressed={d.category === c} className={`${btn} py-1 ${d.category === c ? "bg-black text-white" : "bg-white"}`}
                      onClick={() => setD({ category: c, utilityConfirmed: false, ...(c === "AUTHENTICATION" ? { button: { type: "NONE", text: "" } } : {}) })} data-testid={`button-category-${c.toLowerCase()}`}>{c}</button>
                  ))}
                </div>
                <p className="text-[11px] font-bold">{CATEGORY_HELP[d.category]} No category bypasses opt-outs: people who replied STOP are never messaged.</p>
              </fieldset>
              <p className="text-[11px] font-bold">Language: English (only option in this version).</p>

              {d.category === "AUTHENTICATION" ? (
                <div className="flex flex-col gap-2 border-2 border-black p-2 bg-[#F4F4F0]">
                  <label className="flex items-center gap-2 text-xs font-bold"><input type="checkbox" checked={d.securityRecommendation} onChange={e => setD({ securityRecommendation: e.target.checked })} className="h-4 w-4 accent-black" data-testid="checkbox-security" />Add "For your security, do not share this code."</label>
                  <label className="text-xs font-black uppercase">Code expires after (minutes, 1 to 90)
                    <input type="number" min={1} max={90} className={field} value={d.expiryMinutes} onChange={e => setD({ expiryMinutes: Number(e.target.value) })} data-testid="input-expiry" /></label>
                  <p className="text-[11px] font-bold">This release supports one format only: a personal one-time code with a Copy code button. Other Meta authentication formats (one-tap, zero-tap) are not available here. The example is generated by the server.</p>
                </div>
              ) : (<>
                <label className="text-xs font-black uppercase">Body <span className="font-bold normal-case">({d.body.length}/1024) Use *bold* and {"{{1}}"} for the lead name.</span>
                  <textarea rows={10} className={`${field} font-medium leading-relaxed`} value={d.body} onChange={e => setD({ body: e.target.value })} data-testid="input-template-body" /></label>
                {vars.length > 0 && <div className="grid gap-2 sm:grid-cols-2">
                  {vars.map((n, i) => <label key={n} className="text-xs font-black uppercase">Example for {`{{${n}}}`}
                    <input className={field} value={d.examples[i] || ""} onChange={e => { const ex = [...d.examples]; ex[i] = e.target.value; setD({ examples: ex }); }} data-testid={`input-example-${n}`} /></label>)}
                </div>}
                <fieldset className="flex flex-col gap-2 border-2 border-black p-2">
                  <legend className="text-xs font-black uppercase px-1">Button</legend>
                  <div className="flex flex-wrap gap-2">
                    {(["NONE", "ACADEMY", "URL", "PHONE"] as ButtonType[]).map(t => (
                      <button key={t} type="button" aria-pressed={d.button.type === t} className={`${btn} py-1 ${d.button.type === t ? "bg-black text-white" : "bg-white"}`}
                        onClick={() => setD({ button: { type: t, text: t === "ACADEMY" ? (d.button.text || "Join the waitlist") : d.button.text } })} data-testid={`button-btntype-${t.toLowerCase()}`}>{t === "ACADEMY" ? "Academy form" : t === "NONE" ? "No button" : t === "URL" ? "Website" : "Call"}</button>
                    ))}
                  </div>
                  {d.button.type === "ACADEMY" && <p className="text-[11px] font-bold">Opens the HOD DJ Academy form with each lead's private link. The form itself is unchanged.</p>}
                  {d.button.type !== "NONE" && <label className="text-xs font-black uppercase">Button text<input maxLength={25} className={field} value={d.button.text} onChange={e => setD({ button: { ...d.button, text: e.target.value } })} data-testid="input-button-text" /></label>}
                  {d.button.type === "URL" && <label className="text-xs font-black uppercase">Static https link<input className={field} value={d.button.url || ""} onChange={e => setD({ button: { ...d.button, url: e.target.value.trim() } })} data-testid="input-button-url" /></label>}
                  {d.button.type === "PHONE" && <label className="text-xs font-black uppercase">Phone (international digits)<input inputMode="numeric" className={field} value={d.button.phone || ""} onChange={e => setD({ button: { ...d.button, phone: e.target.value.replace(/[^\d]/g, "") } })} data-testid="input-button-phone" /></label>}
                </fieldset>
                {d.category === "UTILITY" && <label className="flex items-start gap-2 text-xs font-bold border-2 border-black bg-[#FFF9C4] p-2"><input type="checkbox" checked={d.utilityConfirmed} onChange={e => setD({ utilityConfirmed: e.target.checked })} className="mt-0.5 h-4 w-4 accent-black" data-testid="checkbox-utility-confirm" />This message is about a specific transaction or request the person made, and contains no marketing.</label>}
              </>)}

              <PhonePreview body={fillExamples(d.body, d.examples)} buttonText={d.category === "AUTHENTICATION" ? "Copy code" : d.button.type !== "NONE" ? d.button.text : undefined} sender={ws.sender} auth={d.category === "AUTHENTICATION"} />
              {errors.length > 0 && <ul className="border-2 border-[#B83227] bg-[#FFF0F0] p-2 text-xs font-bold text-[#B83227] list-disc pl-6" data-testid="list-template-errors">{errors.map(e => <li key={e}>{e}</li>)}</ul>}
              <p className="text-[11px] font-bold opacity-70">These checks are a guide. The server and Meta make the final decision.</p>
              <div className="flex flex-wrap gap-2">
                <button className={`${btn} bg-black text-white`} disabled={errors.length > 0 || !!busy} onClick={() => void act("save", async () => {
                  const t = await saveTemplate(d, editing.versionOf); if (liveRef.current()) { patch(t); setEditing(null); setActiveId(t.id); }
                  return "Saved as draft. Submit to Meta when ready.";
                })} data-testid="button-save-template">{busy === "save" ? "Saving…" : "Save draft"}</button>
                <button className={`${btn} bg-white`} disabled={!!busy} onClick={() => setEditing(null)} data-testid="button-cancel-template">Cancel</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
