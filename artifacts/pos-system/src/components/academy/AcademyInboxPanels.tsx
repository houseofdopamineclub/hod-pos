import { useEffect, useRef, useState } from "react";
import { RichText, varsIn } from "@/components/academy/TemplateEditor";
import {
  inboxLead, inboxTemplates, inboxTemplateSend, CATEGORY_LABEL, JOINING_LABEL, ADVANCE_LABEL, human,
  type InboxLead, type Template, type TestResult,
} from "@/lib/academy-campaign";

const btn = "border-2 border-black px-3 py-2 text-xs font-black uppercase shadow-[2px_2px_0_#000] transition-transform hover:-translate-y-px active:translate-y-px active:shadow-none disabled:opacity-50 disabled:pointer-events-none";
const errMsg = (e: unknown, f: string) => (e instanceof Error ? e.message : f);
const uuid = () => crypto.randomUUID();

/** Guard captured once at mount; parents key these panels by identity + thread. */
function useGuard(isCurrent: () => boolean) {
  const mounted = useRef(false);
  const guard = useRef(isCurrent);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return () => mounted.current && guard.current();
}

export function AcademyLeadDetails({ phone, isCurrent }: { phone: string; isCurrent: () => boolean }) {
  const ok = useGuard(isCurrent);
  const [lead, setLead] = useState<InboxLead | null | undefined>(undefined);
  const [err, setErr] = useState("");
  const load = () => {
    setErr(""); setLead(undefined);
    inboxLead(phone).then(l => { if (ok()) setLead(l); }).catch(e => { if (ok()) setErr(errMsg(e, "Could not load lead.")); });
  };
  useEffect(load, []);
  return (
    <div className="flex flex-col gap-2 p-3 text-xs" data-testid="panel-lead-details">
      <p className="text-[10px] font-black uppercase tracking-[0.2em]">Lead details</p>
      {err && <p role="alert" className="border-2 border-[#B83227] bg-[#FFF0F0] p-2 font-bold text-[#B83227]">{err} <button className="underline font-black" onClick={load}>Retry</button></p>}
      {lead === undefined && !err && <div className="flex flex-col gap-2">{[0, 1, 2].map(i => <div key={i} className="h-6 bg-black/5 border-2 border-black/10 animate-pulse" />)}</div>}
      {lead === null && <p className="border-2 border-dashed border-black p-3 font-bold">No Academy lead record for this number. They may have messaged without filling the Meta form.</p>}
      {lead && <>
        <p className="text-base font-black" data-testid="text-lead-name">{lead.name || "Unnamed"}</p>
        <p className="font-bold break-all">+{lead.phone}{lead.email ? ` · ${lead.email}` : ""}</p>
        {lead.campaignName && <p className="font-bold">Campaign: <span className="font-black">{lead.campaignName}</span></p>}
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 border-2 border-black bg-[#F4F4F0] p-2">
          <dt className="font-black uppercase text-[10px]">Form</dt><dd className="font-bold">{lead.submittedAtMs ? new Date(lead.submittedAtMs).toLocaleString("en-IN") : "Not submitted"}</dd>
          <dt className="font-black uppercase text-[10px]">Joining</dt><dd className="font-bold">{JOINING_LABEL[lead.joining || ""] || "—"}</dd>
          <dt className="font-black uppercase text-[10px]">Advance</dt><dd className="font-bold">{ADVANCE_LABEL[lead.advance || ""] || "—"}</dd>
          <dt className="font-black uppercase text-[10px]">Category</dt><dd className="font-bold">{CATEGORY_LABEL[lead.category || ""] || human(lead.category) || "—"}</dd>
          <dt className="font-black uppercase text-[10px]">Follow-up</dt><dd className="font-bold">{human(lead.followUp) || "not contacted"}</dd>
        </dl>
        <a href={`tel:+${lead.phone.replace(/[^\d]/g, "")}`} className={`${btn} bg-white self-start`} data-testid="link-call-lead">Call</a>
      </>}
    </div>
  );
}

const fill = (body: string, values: string[]) => body.replace(/\{\{(\d+)\}\}/g, (m, n) => values[Number(n) - 1]?.trim() || m);

export function AcademyTemplateFollowUp({ phone, defaultName, isCurrent, onSent }: { phone: string; defaultName: string; isCurrent: () => boolean; onSent: () => void }) {
  const ok = useGuard(isCurrent);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ templates: Template[]; blocked: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [tplId, setTplId] = useState<string | null>(null);
  const [values, setValues] = useState<string[]>([]);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ fp: string; requestId: string; result?: TestResult } | null>(null);
  const [rateLocked, setRateLocked] = useState(false);

  const load = () => {
    setErr(""); setList(null);
    inboxTemplates(phone).then(r => { if (ok()) setList(r); }).catch(e => { if (ok()) setErr(errMsg(e, "Could not load templates.")); });
  };
  const tpl = list?.templates.find(t => t.id === tplId) || null;
  const vars = tpl ? varsIn(tpl.body || "") : [];
  const choose = (t: Template) => {
    setTplId(t.id); setAck(false);
    const n = varsIn(t.body || "").length;
    setValues(Array.from({ length: n }, (_, i) => (i === 0 ? defaultName : "")));
  };
  const fp = tpl ? `${tpl.id}|${values.join("\u0001")}` : "";
  const missing = vars.some((_, i) => !(values[i] || "").trim());
  const unresolved = pending && (!pending.result || pending.result.state === "unknown");
  const sameAsPending = !!pending && pending.fp === fp;

  const send = async () => {
    if (!tpl || busy) return;
    const requestId = sameAsPending && unresolved ? pending!.requestId : uuid();
    const key = fp;
    setPending({ fp: key, requestId }); setBusy(true); setErr("");
    try {
      const r = await inboxTemplateSend(phone, tpl.id, values.map(v => v.trim()), requestId);
      if (!ok()) return;
      setPending({ fp: key, requestId, result: r }); setAck(false);
      if (r.state === "sent") { setRateLocked(true); onSent(); }
    } catch (e) {
      if (!ok()) return;
      if ((e as { reason?: string })?.reason === "followup_rate_limited") setRateLocked(true);
      setErr(errMsg(e, "Send failed. The outcome may be unknown; check before retrying."));
    }
    finally { if (ok()) setBusy(false); }
  };

  if (!open) return (
    <button className={`${btn} bg-[#F2C744]`} onClick={() => { setOpen(true); if (!list) load(); }} data-testid="button-open-template-send">Send approved template</button>
  );

  return (
    <div className="border-2 border-black bg-[#FFFBEB] p-3 flex flex-col gap-2 text-xs max-h-[60vh] overflow-y-auto" data-testid="panel-template-send">
      <div className="flex items-center justify-between gap-2">
        <p className="font-black uppercase">Approved template follow-up</p>
        <button className="font-black underline" onClick={() => setOpen(false)} data-testid="button-close-template-send">Close</button>
      </div>
      {err && <p role="alert" className="border-2 border-[#B83227] bg-[#FFF0F0] p-2 font-bold text-[#B83227]" data-testid="error-template-send">{err}</p>}
      {!list && !err && <div className="h-10 bg-black/5 border-2 border-black/10 animate-pulse" />}
      {list?.blocked && <p className="border-2 border-black bg-[#D9D9D2] p-2 font-bold" data-testid="text-template-blocked">This person cannot receive Academy messages (opted out or blocked). Nothing can be sent.</p>}
      {list && !list.blocked && <>
        {list.templates.length === 0 && <p className="font-bold">No approved templates. Create one in DJ Academy, Templates.</p>}
        <div className="flex flex-col gap-1">
          {list.templates.map(t => (
            <label key={t.id} className={`flex items-start gap-2 border-2 border-black p-2 font-bold ${tplId === t.id ? "bg-[#FFF9C4]" : "bg-white"}`}>
              <input type="radio" name="inbox-template" checked={tplId === t.id} onChange={() => choose(t)} className="mt-0.5 accent-black" data-testid={`radio-inbox-template-${t.id}`} />
              <span className="min-w-0"><span className="font-black">{t.label || t.name}</span> <span className="border border-black px-1 text-[10px] uppercase">{t.actualCategory || t.category}</span></span>
            </label>
          ))}
        </div>
        {tpl && <>
          {vars.map((n, i) => (
            <label key={n} className="font-black uppercase text-[10px]">Value for {`{{${n}}}`}{i === 0 ? " (lead name)" : ""}
              <input value={values[i] || ""} onChange={e => { const v = [...values]; v[i] = e.target.value; setValues(v); setAck(false); }}
                className="mt-0.5 w-full border-2 border-black bg-white px-2 py-1.5 text-xs font-bold normal-case" data-testid={`input-template-value-${n}`} />
            </label>
          ))}
          <div className="border-2 border-black bg-[#DCF8C6] p-3 font-medium leading-relaxed break-words" data-testid="text-inbox-template-preview">
            <RichText text={fill(tpl.body || "", values)} />
            {tpl.button && tpl.button.type !== "NONE" && <div className="mt-2 border-t border-black/30 pt-2 text-center font-black text-[#075E54]">{tpl.button.text}</div>}
          </div>
          {missing && <p className="font-bold text-[#B83227]">Fill every value. Examples are never reused for a real customer.</p>}
          <label className="flex items-start gap-2 font-bold"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} className="mt-0.5 h-4 w-4 accent-black" data-testid="checkbox-template-send-ack" />
            Send this to +{phone}, a real customer (not a test). They agreed to hear from HOD DJ Academy. This is a paid WhatsApp message billed by Meta. One template follow-up per person per 24 hours.</label>
          {rateLocked && <p className="border-2 border-black bg-[#FFF9C4] p-2 font-bold" data-testid="text-rate-locked">A template follow-up already went to this person. Another can be sent 24 hours after it.</p>}
          {unresolved && pending && !sameAsPending && <p className="border-2 border-black bg-[#E0D6FF] p-2 font-bold">An earlier send has no confirmed outcome. Changing the message starts a separate send. Check the chat first.</p>}
          <button className={`${btn} bg-black text-white self-start`} disabled={!ack || missing || busy || rateLocked} onClick={() => void send()} data-testid="button-template-send">
            {busy ? "Sending…" : unresolved && sameAsPending ? "Retry same request" : "Send template"}
          </button>
        </>}
        {pending?.result && (
          <p className={`border-2 border-black p-2 font-bold ${pending.result.state === "sent" ? "bg-[#DCF8C6]" : pending.result.state === "failed" ? "bg-[#FFB4A8]" : "bg-[#E0D6FF]"}`} data-testid="status-template-send">
            {pending.result.state === "sent" && "Sent. It will appear in the chat shortly."}
            {pending.result.state === "failed" && `Failed${pending.result.errorCode ? ` (${pending.result.errorCode})` : ""}. Nothing was delivered.`}
            {pending.result.state === "unknown" && "Meta did not confirm. Do not resend blindly; refresh the chat. Retry uses the same request so it is not sent twice."}
          </p>
        )}
      </>}
    </div>
  );
}
