import {LoyaltyPanel} from "./Loyalty";
import type {Loyalty} from "@/lib/club-promo";
// Boss → Messaging → HOD Club → Promos. WhatsApp promo dashboard (from 96864 44906 only).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addOptOuts, campaignDetail, firstName, FOOTER, getWorkspace, GROUP_LABEL, launch, launchPreview, pauseCampaign,
  previewAudience, refreshCustomers, refreshTemplates, resumeCampaign, saveTemplate, setPrice, STATE_LABEL, submitTemplate,
  testTemplate, uploadPromoMedia, MEDIA_RULES, type MediaKind, type AudienceFilter, type AudiencePreview, type ButtonType, type Group, type LaunchPreview, type Period,
  type PromoCampaign, type PromoDraft, type PromoTemplate, type PromoWorkspace,
} from "@/lib/club-promo";

type View = "send" | "campaigns" | "templates" | "settings";
const CARD = "bg-white border-2 border-black shadow-[4px_4px_0px_#000]";
const BTN = "border-2 border-black px-3 py-2 text-xs font-black uppercase shadow-[2px_2px_0px_#000] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none disabled:opacity-50";
const INPUT = "w-full border-2 border-black bg-white px-2 py-2 text-sm";
const LABEL = "block text-[11px] font-black uppercase tracking-wider mb-1";
const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
const when = (ms: number) => ms ? new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—";

function StatusBadge({ status }: { status: string }) {
  const colour = status === "APPROVED" ? "bg-[#23A094] text-white" : status === "REJECTED" || status === "DISABLED" ? "bg-[#E5484D] text-white"
    : status === "DRAFT" ? "bg-white" : "bg-[#F2C744]";
  const label = status === "PENDING" || status === "SUBMITTING" ? "Pending" : status === "SUBMISSION_UNKNOWN" ? "Check status" : status.toLowerCase();
  return <span className={`border-2 border-black px-2 py-0.5 text-[10px] font-black uppercase ${colour}`}>{label}</span>;
}

function Bubble({ body, button, name = "Priya", mediaKind, mediaSrc }: { body: string; button?: PromoDraft["button"]; name?: string; mediaKind?: MediaKind; mediaSrc?: string }) {
  return (
    <div className="bg-[#E7FFDB] border-2 border-black p-3 text-sm whitespace-pre-wrap max-w-sm" data-testid="promo-preview-bubble">
      {mediaKind && (mediaSrc
        ? (mediaKind === "VIDEO" ? <video src={mediaSrc} className="w-full mb-2 border border-black/20" muted controls playsInline />
          : <img src={mediaSrc} alt="" className="w-full mb-2 border border-black/20" />)
        : <div className="mb-2 h-24 border border-dashed border-black/40 flex items-center justify-center text-xs font-bold">{mediaKind === "VIDEO" ? "VIDEO" : "PHOTO"}</div>)}
      {body.replace(/\{\{1\}\}/g, firstName(name)) || "Your message…"}
      <div className="mt-2 text-xs text-gray-600">{FOOTER}</div>
      {button && button.type !== "NONE" && <div className="mt-2 border-t border-black/20 pt-2 text-center text-[#027EB5] font-bold">{button.text || "Button"}</div>}
    </div>
  );
}

export default function ClubPromos() {
  const [ws, setWs] = useState<PromoWorkspace | null>(null);
  const [view, setView] = useState<View>("send");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    try { setWs(await getWorkspace()); setError(""); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setError("");
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  };

  const s = ws?.sender;
  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[#F4F4F0] p-3 md:p-4" data-testid="club-promos">
      <div className={`${CARD} p-3 mb-3 flex flex-wrap gap-x-5 gap-y-2 items-center text-xs`}>
        <div><span className="font-black uppercase">From</span> 96864 44906</div>
        <div className="flex items-center gap-1"><span className="font-black uppercase">Quality</span>
          <span className={`border-2 border-black px-2 py-0.5 font-black ${s?.quality === "GREEN" ? "bg-[#23A094] text-white" : s?.quality ? "bg-[#E5484D] text-white" : "bg-white"}`} data-testid="text-sender-quality">
            {s?.error ? "Not set up" : s?.quality || "…"}</span></div>
        <div><span className="font-black uppercase">Today</span> {ws ? `${ws.daily.sentToday.toLocaleString("en-IN")} / ${ws.daily.cap.toLocaleString("en-IN")} daily limit` : "…"}</div>
        <div><span className="font-black uppercase">Customers</span> {ws ? ws.index.count.toLocaleString("en-IN") : "…"}
          <span className="text-gray-500"> · visits updated {ws?.index.builtAtMs ? when(ws.index.builtAtMs) : "never"}</span></div>
        <button className={`${BTN} bg-[#FF90E8] py-1`} disabled={!!busy || ws?.index.building}
          onClick={() => run("index", async () => { await refreshCustomers(); await load(); })} data-testid="button-refresh-customers">
          {busy === "index" || ws?.index.building ? "Refreshing… (2–5 min)" : "Refresh customer list"}</button>
      </div>
      {s && !s.error && s.quality !== "GREEN" && <div className="mb-3 border-2 border-black bg-[#E5484D] text-white p-3 text-sm font-bold">
        Number quality is {s.quality}. All sending is paused until Meta shows GREEN again.</div>}
      {error && <div className="mb-3 border-2 border-black bg-[#FFE1E1] p-3 text-sm font-bold" role="alert" data-testid="text-promo-error">{error}</div>}

      <div className="flex gap-2 mb-3 overflow-x-auto">
        {([["send", "New promo"], ["campaigns", "Sent promos"], ["templates", "Templates"], ["settings", "Opt-outs & cost"]] as [View, string][]).map(([id, label]) => (
          <button key={id} onClick={() => { setView(id); if (id === "send") void load(); }} className={`${BTN} whitespace-nowrap ${view === id ? "bg-black text-white" : "bg-white"}`} data-testid={`tab-promo-${id}`}>{label}</button>
        ))}
      </div>

      {!ws ? <div className={`${CARD} p-6 text-center font-bold`}>{error ? "Could not load." : "Loading…"}</div>
        : view === "send" ? <SendPanel ws={ws} onSent={() => { void load(); setView("campaigns"); }} onError={setError} />
        : view === "campaigns" ? <CampaignsPanel ws={ws} reload={load} onError={setError} />
        : view === "templates" ? <TemplatesPanel ws={ws} reload={load} onError={setError} />
        : <SettingsPanel ws={ws} reload={load} onError={setError} />}
    </div>
  );
}

function SendPanel({ ws, onSent, onError }: { ws: PromoWorkspace; onSent: () => void; onError: (m: string) => void }) {
  const approved = ws.templates.filter(t => t.status === "APPROVED" && t.matches !== false);
  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState(approved[0]?.id || "");
  const [mode, setMode] = useState<"customers" | "list">("customers");
  const [groups, setGroups] = useState<Group[]>([]);
  const [period, setPeriod] = useState<Period>("all");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [eventId, setEventId] = useState("");
  const [numbers, setNumbers] = useState("");
  const [count, setCount] = useState<AudiencePreview | null>(null);
  const [confirm, setConfirm] = useState<LaunchPreview | null>(null);
  const [busy, setBusy] = useState("");
  const [loyalty,setLoyalty]=useState<Loyalty>();
  const filter: AudienceFilter = useMemo(() => mode === "list" ? { mode, numbers }
    : { mode, groups, period,loyalty, ...(period === "range" ? { from, to } : {}), ...(eventId ? { eventId } : {}) }, [mode, numbers, groups, period, from, to, eventId,loyalty]);
  useEffect(() => { setCount(null);setConfirm(null); }, [filter]);
  useEffect(() => { if (!approved.some(t => t.id === templateId) && approved[0]) setTemplateId(approved[0].id); }, [approved, templateId]);
  const template = approved.find(t => t.id === templateId);
  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key); onError("");
    try { await fn(); } catch (e) { onError((e as Error).message); } finally { setBusy(""); }
  };
  const toggle = (g: Group) => setGroups(gs => gs.includes(g) ? gs.filter(x => x !== g) : [...gs, g]);
  const readFile = async (f: File | undefined) => { if (f) setNumbers(await f.text()); };

  return (
    <div className="grid gap-3 md:grid-cols-[1fr_340px]">
      <div className={`${CARD} p-4 space-y-4`}>
        <div><label className={LABEL}>Promo name (only you see this)</label>
          <input className={INPUT} value={name} onChange={e => setName(e.target.value)} placeholder="Example: Saturday ladies night" maxLength={80} data-testid="input-promo-name" /></div>
        <div><label className={LABEL}>Message</label>
          {!approved.length&&<p className="text-sm">You can preview your audience now. Approve a Marketing template in Templates before sending.</p>}
          <select className={INPUT} value={templateId} onChange={e => setTemplateId(e.target.value)} data-testid="select-promo-template">
            {approved.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select></div>
        <div>
          <p className="text-sm mb-3">Use only numbers with permission for HOD WhatsApp offers. Calls do not grant marketing permission. STOP always applies.</p>
          <fieldset disabled={!!busy}>
          <label className={LABEL}>Send to</label>
          <div className="flex gap-2 mb-3">
            {([["customers", "Our customers"], ["list", "Paste / upload numbers"]] as const).map(([id, l]) => (
              <button key={id} className={`${BTN} ${mode === id ? "bg-black text-white" : "bg-white"}`} onClick={() => setMode(id)} data-testid={`button-mode-${id}`}>{l}</button>))}
          </div>
          {mode === "customers" ? <div className="space-y-3">
            <fieldset disabled={!!busy}><LoyaltyPanel ws={ws} value={loyalty} set={setLoyalty}/></fieldset>
            <div>
              <div className="text-[11px] font-black uppercase mb-1">Who (none ticked = everyone)</div>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(GROUP_LABEL) as Group[]).filter(g=>ws.index.directoryVersion || ["ladies","couples","stags","tables","covers","chats"].includes(g)).map(g => (
                  <button key={g} onClick={() => toggle(g)} className={`${BTN} py-1 ${groups.includes(g) ? "bg-[#FF90E8]" : "bg-white"}`} data-testid={`button-group-${g}`}>
                    {groups.includes(g) ? "✓ " : ""}{GROUP_LABEL[g]} <span className="font-normal">({(ws.index.groups[g] || 0).toLocaleString("en-IN")})</span></button>))}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-black uppercase mb-1">{groups.some(g=>g==="answered"||g==="missed") ? "Latest call by selected type" : "Visit, booking or contact date"}</div>
              <div className="flex flex-wrap gap-2">
                {([["all", "Any time"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["range", "Pick dates"]] as [Period, string][]).map(([p, l]) => (
                  <button key={p} onClick={() => setPeriod(p)} className={`${BTN} py-1 ${period === p ? "bg-black text-white" : "bg-white"}`} data-testid={`button-period-${p}`}>{l}</button>))}
              </div>
              {period === "range" && <div className="flex gap-2 mt-2">
                <input type="date" className={INPUT} value={from} onChange={e => setFrom(e.target.value)} data-testid="input-from" />
                <input type="date" className={INPUT} value={to} onChange={e => setTo(e.target.value)} data-testid="input-to" /></div>}
            </div>
            <div><div className="text-[11px] font-black uppercase mb-1">Guests of one event (optional)</div>
              <select className={INPUT} value={eventId} onChange={e => { setEventId(e.target.value); if (e.target.value) setPeriod("all"); }} data-testid="select-event">
                <option value="">Any event</option>
                {ws.index.events.map(e => <option key={e.id} value={e.id}>{e.date} · {e.title} ({e.guests})</option>)}
              </select></div>
          </div> : <div className="space-y-2">
            <textarea className={`${INPUT} h-36 font-mono text-xs`} value={numbers} onChange={e => setNumbers(e.target.value)}
              placeholder={"One number per line, or comma separated\n98765 43210\n+91 91234 56789"} data-testid="input-numbers" />
            <input type="file" accept=".txt,.csv" onChange={e => void readFile(e.target.files?.[0])} className="text-xs" data-testid="input-numbers-file" />
          </div>}
          </fieldset>
        </div>
        <button className={`${BTN} bg-white w-full`} disabled={!!busy} onClick={() => act("count", async () => setCount(await previewAudience(filter)))} data-testid="button-check-count">
          {busy === "count" ? "Counting…" : "Check count & cost"}</button>
        {count && <div className="border-2 border-black bg-[#F4F4F0] p-3 text-sm space-y-1" data-testid="text-audience-count">
          <div className="text-2xl font-black">{count.willSend.toLocaleString("en-IN")} customers in preview</div>
          <div>Approx. cost <b>{inr(count.approxCostInr)}</b> <span className="text-gray-600">(≈₹{count.priceInr} each, Meta bills the exact amount)</span></div>
          <div className="text-gray-700">{count.optedOut} skipped (replied STOP){count.invalid ? ` · ${count.invalid} invalid numbers` : ""}{count.duplicates ? ` · ${count.duplicates} duplicates` : ""}</div>
          <div className="font-bold">Up to {count.todayCount.toLocaleString("en-IN")} today · {count.queuedCount.toLocaleString("en-IN")} queued for later</div>
          <div className="text-xs">{count.remaining.toLocaleString("en-IN")} of {count.dailyCap.toLocaleString("en-IN")} daily sends left. Confirm once; sending continues with POS closed.</div>
          {count.sample.length > 0 && <div className="text-xs text-gray-600">e.g. {count.sample.slice(0, 4).map(p => `${p.name || "—"} ${p.phone}`).join(" · ")}</div>}
        </div>}
        {count?.stats && <div className="text-xs">{count.matched} matched · {count.stats.permission > 0 && <>{count.stats.permission} inactive or invalid permissions · </>}{count.stats.recent} recently contacted · {count.stats.invalid} undeliverable
          {!!count.stats.venueCount && <div className="mt-1 font-bold">{count.stats.venueCount.toLocaleString("en-IN")} rely on permission collected outside WhatsApp signup. Confirm at Send.</div>}
          {mode === "customers" && loyalty?.nye && <div>{count.stats.booked} already booked · Estimated capacity through Dec 31: {count.stats.capacity} at current limit, before other campaigns.</div>}
        </div>}
        <button className={`${BTN} bg-[#FF90E8] w-full py-3 text-sm`} disabled={!!busy || name.trim().length < 2 || !templateId || (!count?.willSend || (mode === "customers" && !!loyalty && !ws.index.coverage))}
          onClick={() => act("review", async () => setConfirm(await launchPreview(name.trim(), templateId, filter)))} data-testid="button-review-send">
          {busy === "review" ? "Checking…" : "Review & send"}</button>
        {name.trim().length < 2 && <div className="text-xs text-gray-600 -mt-2">Give the promo a name first.</div>}
      </div>
      <div className="space-y-3">
        <div className={`${CARD} p-4`}><div className={LABEL}>Preview</div>{template && <Bubble body={template.body} button={template.button} mediaKind={template.media?.kind} mediaSrc={template.media?.url} />}</div>
        <div className={`${CARD} p-4 text-xs space-y-1`}>
          <div className="font-black uppercase">Safety rules (always on)</div>
          <div>• People who replied STOP are never sent to.</div>
          <div>• Nobody gets more than one promo in {ws.rules.skipRecentHours} hours.</div>
          <div>• Sends around the clock in batches of up to 100. Daily allowance resets at midnight IST.</div>
          <div>• Auto-pauses if quality drops, many fail, or many reply STOP.</div>
        </div>
      </div>
      {confirm && <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-3" role="dialog" aria-modal="true">
        <div className={`${CARD} p-4 w-full max-w-md max-h-[90vh] overflow-y-auto space-y-3`}>
          <div className="text-lg font-black uppercase">Send “{confirm.name}”?</div>
          <Bubble mediaKind={template?.media?.kind} mediaSrc={template?.media?.url} body={confirm.body.split("\n\n" + FOOTER)[0]} />
          <div className="text-sm space-y-1">
            <div><b>{confirm.willSend.toLocaleString("en-IN")}</b> people · approx. <b>{inr(confirm.approxCostInr)}</b></div>
            <div>{confirm.optedOut} opted-out numbers skipped · quality {confirm.quality}</div>
            <div>From 96864 44906 · up to {confirm.todayCount.toLocaleString("en-IN")} today · {confirm.queuedCount.toLocaleString("en-IN")} queued for later</div>
          </div>
          {!!confirm.venueCount && <p className="rounded border-2 border-black bg-[#FFF2C4] p-2 text-sm">
            <b>{confirm.venueCount.toLocaleString("en-IN")} without a WhatsApp signup.</b> By sending, I confirm HOD already obtained permission from these customers for WhatsApp offers. This applies only to this campaign.
          </p>}
          {confirm.cutoff && <p className="text-xs font-bold">Ends 31 Dec 2026 (IST). Any unsent messages expire then.</p>}
          <div className="flex gap-2">
            <button className={`${BTN} bg-white flex-1`} onClick={() => setConfirm(null)} disabled={!!busy} data-testid="button-cancel-send">Cancel</button>
            <button className={`${BTN} bg-[#FF90E8] flex-1`} disabled={!!busy} data-testid="button-confirm-send"
              onClick={() => act("send", async () => { await launch(confirm.previewId, !!confirm.venueCount); setConfirm(null); onSent(); })}>
              {busy === "send" ? "Starting…" : confirm.venueCount ? "Confirm permission & send" : "Send now"}</button>
          </div>
        </div>
      </div>}
    </div>
  );
}

function CampaignsPanel({ ws, reload, onError }: { ws: PromoWorkspace; reload: () => Promise<void>; onError: (m: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [failures, setFailures] = useState<{ phone: string; name: string; code: string }[]>([]);
  const [busy, setBusy] = useState("");
  const active = ws.campaigns.some(c => ["running", "preparing", "waiting"].includes(c.state));
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => void reload(), 20000);
    return () => window.clearInterval(t);
  }, [active, reload]);
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); onError("");
    try { await fn(); await reload(); } catch (e) { onError((e as Error).message); } finally { setBusy(""); }
  };
  const show = async (c: PromoCampaign) => {
    if (open === c.id) { setOpen(null); return; }
    setOpen(c.id); setFailures([]);
    try { setFailures((await campaignDetail(c.id)).failures); } catch (e) { onError((e as Error).message); }
  };
  if (!ws.campaigns.length) return <div className={`${CARD} p-4 text-sm`}>No promos sent yet.</div>;
  return (
    <div className="space-y-3">
      <button className={`${BTN} bg-white`} onClick={() => void reload()} data-testid="button-reload-campaigns">Refresh</button>
      {ws.campaigns.map(c => {
        const pct = c.total ? Math.min(100, Math.round(((c.sent + c.skipped) / c.total) * 100)) : 0;
        const stat = (label: string, v: number, sub?: string) => (
          <div className="border-2 border-black bg-white p-2 text-center"><div className="text-lg font-black">{v.toLocaleString("en-IN")}</div>
            <div className="text-[10px] font-black uppercase">{label}</div>{sub && <div className="text-[10px] text-gray-500">{sub}</div>}</div>);
        const rate = (v: number) => c.sent ? Math.round((v / c.sent) * 100) + "%" : "";
        return (
          <div key={c.id} className={`${CARD} p-4`} data-testid={`card-campaign-${c.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <div><div className="font-black">{c.name}</div><div className="text-xs text-gray-600">{c.templateLabel} · {when(c.createdAtMs)}</div></div>
              <div className="flex items-center gap-2">
                <span className={`border-2 border-black px-2 py-0.5 text-[10px] font-black uppercase ${c.state === "running" ? "bg-[#23A094] text-white" : c.state === "paused" ? "bg-[#E5484D] text-white" : c.state === "completed" ? "bg-white" : "bg-[#F2C744]"}`}>{STATE_LABEL[c.state] || c.state}</span>
                {["running", "waiting", "preparing"].includes(c.state) && <button className={`${BTN} bg-white py-1`} disabled={!!busy} onClick={() => act(c.id, () => pauseCampaign(c.id))} data-testid={`button-pause-${c.id}`}>Pause</button>}
                {["paused", "waiting"].includes(c.state) && <button className={`${BTN} bg-[#FF90E8] py-1`} disabled={!!busy} onClick={() => act(c.id, () => resumeCampaign(c.id))} data-testid={`button-resume-${c.id}`}>{c.state === "waiting" ? "Send now" : "Resume"}</button>}
              </div>
            </div>
            <div className="h-3 border-2 border-black bg-white mb-2"><div className="h-full bg-[#FF90E8]" style={{ width: pct + "%" }} /></div>
            <div className="text-xs mb-2">{c.sent + c.skipped} of {c.total} processed ({pct}%){c.state === "waiting" && c.resumeAtMs ? ` · continues ${when(c.resumeAtMs)}` : ""}</div>
            {c.lastError && <div className="border-2 border-black bg-[#FFF4CC] p-2 text-xs font-bold mb-2">{c.lastError}</div>}
            <div className="grid grid-cols-3 md:grid-cols-7 gap-2">
              {stat("Sent", c.sent)}{stat("Delivered", c.delivered, rate(c.delivered))}{stat("Read", c.read, rate(c.read))}
              {stat("Replied", c.replied, rate(c.replied))}{stat("Failed", c.failed, rate(c.failed))}{stat("STOP", c.optedOut)}{stat("Skipped", c.skipped)}
            </div>
            <button className="mt-2 text-xs font-bold underline" onClick={() => void show(c)} data-testid={`button-failures-${c.id}`}>{open === c.id ? "Hide failures" : "Show failures"}</button>
            {open === c.id && <div className="mt-2 text-xs space-y-1">
              {failures.length ? failures.map((f, i) => <div key={i}>{f.name || "—"} {f.phone} <span className="text-gray-500">code {f.code || "?"}</span></div>) : <div className="text-gray-500">No failures.</div>}
            </div>}
          </div>
        );
      })}
    </div>
  );
}

function TemplatesPanel({ ws, reload, onError }: { ws: PromoWorkspace; reload: () => Promise<void>; onError: (m: string) => void }) {
  const [draft, setDraft] = useState<PromoDraft>(ws.defaultDraft);
  const [busy, setBusy] = useState("");
  const [testFor, setTestFor] = useState<string | null>(null);
  const [testPhone, setTestPhone] = useState(""); const [testOwn, setTestOwn] = useState(false);
  const [note, setNote] = useState("");
  const [list, setList] = useState<PromoTemplate[]>(ws.templates);
  useEffect(() => setList(ws.templates), [ws.templates]);
  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key); onError(""); setNote("");
    try { await fn(); } catch (e) { onError((e as Error).message); } finally { setBusy(""); }
  };
  const usesName = /\{\{1\}\}/.test(draft.body);
  // Optional photo/video on top of the message (uploaded only when sending for approval).
  const [mediaKind, setMediaKind] = useState<MediaKind | null>(null);
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaSrc, setMediaSrc] = useState("");
  const [progress, setProgress] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (mediaSrc) URL.revokeObjectURL(mediaSrc); }, [mediaSrc]);
  const pickKind = (k: MediaKind | null) => {
    setMediaKind(k); setMediaFile(null); setMediaSrc("");
    if (k) setTimeout(() => fileRef.current?.click(), 0);
  };
  const pickFile = (f: File | undefined) => {
    if (!f || !mediaKind) return;
    const rule = MEDIA_RULES[mediaKind];
    if (!rule.types.includes((f.type || "").toLowerCase())) { onError(mediaKind === "VIDEO" ? "Choose an MP4 video." : "Choose a JPG or PNG photo."); return; }
    if (f.size > rule.maxBytes) { onError(`Too big. WhatsApp allows ${rule.hint}.`); return; }
    onError(""); setMediaFile(f); setMediaSrc(URL.createObjectURL(f));
  };
  const setButton = (patch: Partial<PromoDraft["button"]>) => setDraft(d => ({ ...d, button: { ...d.button, ...patch } }));
  return (
    <div className="grid gap-3 md:grid-cols-[1fr_1fr]">
      <div className={`${CARD} p-4 space-y-3`}>
        <div className="font-black uppercase">New template</div>
        <div><label className={LABEL}>Name</label><input className={INPUT} value={draft.label} maxLength={80} onChange={e => setDraft({ ...draft, label: e.target.value })} data-testid="input-template-label" /></div>
        <div><label className={LABEL}>Message — type {"{{1}}"} where the customer's first name goes</label>
          <textarea className={`${INPUT} h-44`} value={draft.body} maxLength={900} onChange={e => setDraft({ ...draft, body: e.target.value, examples: /\{\{1\}\}/.test(e.target.value) ? (draft.examples[0] ? draft.examples : ["Alex"]) : [] })} data-testid="input-template-body" />
          <div className="text-[11px] text-gray-600">“{FOOTER}” is added at the bottom automatically. *bold* works.</div></div>
        <div><label className={LABEL}>Button</label>
          <div className="flex gap-2 mb-2">
            {([["NONE", "No button"], ["URL", "Website link"], ["PHONE", "Call button"]] as [ButtonType, string][]).map(([t, l]) => (
              <button key={t} className={`${BTN} py-1 ${draft.button.type === t ? "bg-black text-white" : "bg-white"}`} onClick={() => setButton({ type: t, text: t === "PHONE" ? "Call HOD" : t === "URL" ? "Book now" : "" })} data-testid={`button-btn-${t}`}>{l}</button>))}
          </div>
          {draft.button.type !== "NONE" && <input className={`${INPUT} mb-2`} value={draft.button.text} maxLength={25} placeholder="Button label" onChange={e => setButton({ text: e.target.value })} data-testid="input-button-text" />}
          {draft.button.type === "URL" && <input className={INPUT} value={draft.button.url || ""} placeholder="https://hodclub.in/" onChange={e => setButton({ url: e.target.value })} data-testid="input-button-url" />}
          {draft.button.type === "PHONE" && <input className={INPUT} value={draft.button.phone || ""} placeholder="9686444906" onChange={e => setButton({ phone: e.target.value })} data-testid="input-button-phone" />}
        </div>
        <div><label className={LABEL}>Photo / video on top (optional)</label>
          <div className="flex gap-2 mb-2">
            {([[null, "None"], ["IMAGE", "Photo"], ["VIDEO", "Video"]] as [MediaKind | null, string][]).map(([k, l]) => (
              <button key={l} className={`${BTN} py-1 ${mediaKind === k ? "bg-black text-white" : "bg-white"}`} disabled={!!busy} onClick={() => pickKind(k)} data-testid={`button-media-${l.toLowerCase()}`}>{l}</button>))}
          </div>
          <input ref={fileRef} type="file" className="hidden" accept={mediaKind ? MEDIA_RULES[mediaKind].accept : ""} onChange={e => { pickFile(e.target.files?.[0]); e.target.value = ""; }} data-testid="input-media-file" />
          {mediaKind && <div className="text-[11px] text-gray-600 flex items-center gap-2 flex-wrap">
            <span>{mediaFile ? `${mediaFile.name} (${(mediaFile.size / 1048576).toFixed(1)} MB)` : MEDIA_RULES[mediaKind].hint}</span>
            <button className="font-bold underline" disabled={!!busy} onClick={() => fileRef.current?.click()} data-testid="button-media-choose">{mediaFile ? "Change" : "Choose file"}</button>
            {busy === "save" && mediaFile && progress < 100 && <span className="font-bold">Uploading {progress}%</span>}
          </div>}
        </div>
        <Bubble body={draft.body} button={draft.button} name={usesName ? "Priya" : ""} mediaKind={mediaKind || undefined} mediaSrc={mediaSrc} />
        <button className={`${BTN} bg-[#FF90E8] w-full`} disabled={!!busy || (!!mediaKind && !mediaFile)}
          onClick={() => act("save", async () => {
            setProgress(0);
            const media = mediaKind && mediaFile ? await uploadPromoMedia(mediaFile, mediaKind, setProgress) : undefined;
            const t = await saveTemplate({ ...draft, media });
            const sent = await submitTemplate(t.id);
            setNote(sent.status === "REJECTED" ? "Meta refused it. See the reason in the list." : "Sent to Meta for approval. Usually a few minutes to a few hours.");
            await reload();
          })} data-testid="button-send-approval">{busy === "save" ? "Sending…" : "Send for approval"}</button>
        {note && <div className="text-sm font-bold">{note}</div>}
      </div>
      <div className={`${CARD} p-4 space-y-3`}>
        <div className="flex items-center justify-between"><div className="font-black uppercase">Your templates</div>
          <button className={`${BTN} bg-white py-1`} disabled={!!busy} onClick={() => act("refresh", async () => { setList(await refreshTemplates()); await reload(); })} data-testid="button-refresh-templates">
            {busy === "refresh" ? "Checking…" : "Refresh status"}</button></div>
        {!list.length && <div className="text-sm text-gray-600">None yet.</div>}
        {list.map(t => (
          <div key={t.id} className="border-2 border-black p-3 bg-[#F4F4F0]" data-testid={`card-template-${t.id}`}>
            <div className="flex items-center justify-between gap-2 mb-1"><div className="font-bold">{t.label}</div><StatusBadge status={t.status} /></div>
            {t.media && <div className="text-[10px] font-black uppercase mb-1">{t.media.kind === "VIDEO" ? "With video" : "With photo"}{t.media.url && <> · <a className="underline" href={t.media.url} target="_blank" rel="noreferrer">view</a></>}</div>}
            <div className="text-xs whitespace-pre-wrap line-clamp-4">{t.body}</div>
            {t.reason && <div className="text-xs mt-1 text-[#B42318] font-bold">{t.reason}</div>}
            {t.status === "APPROVED" && t.actualCategory && t.actualCategory !== "MARKETING" && <div className="text-xs mt-1 font-bold">Meta changed the category to {t.actualCategory}; it cannot be used for promos.</div>}
            {t.status === "APPROVED" && <div className="mt-2">
              {testFor !== t.id ? <button className="text-xs font-bold underline" onClick={() => { setTestFor(t.id); setTestOwn(false); }}>Send a test to my phone</button>
                : <div className="space-y-2">
                  <input className={INPUT} value={testPhone} onChange={e => setTestPhone(e.target.value)} placeholder="Your mobile number" data-testid="input-test-phone" />
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={testOwn} onChange={e => setTestOwn(e.target.checked)} /> This is my own number</label>
                  <button className={`${BTN} bg-white`} disabled={!!busy || !testOwn} onClick={() => act("test", async () => {
                    const r = await testTemplate(t.id, testPhone); setNote(r.sent ? "Test sent." : "Meta did not confirm the test."); setTestFor(null);
                  })} data-testid="button-send-test">{busy === "test" ? "Sending…" : "Send test"}</button>
                </div>}
            </div>}
          </div>
        ))}
      </div>
    </div>
  );
}

function SettingsPanel({ ws, reload, onError }: { ws: PromoWorkspace; reload: () => Promise<void>; onError: (m: string) => void }) {
  const [numbers, setNumbers] = useState(""); const [price, setPriceValue] = useState(String(ws.priceInr));
  const [busy, setBusy] = useState(""); const [note, setNote] = useState("");
  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key); onError(""); setNote("");
    try { await fn(); } catch (e) { onError((e as Error).message); } finally { setBusy(""); }
  };
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className={`${CARD} p-4 space-y-2`}>
        <div className="font-black uppercase">Block numbers</div>
        <div className="text-xs text-gray-600">Anyone who replies STOP is blocked automatically. Add numbers here to block them by hand (e.g. staff, complaints).</div>
        <textarea className={`${INPUT} h-32 font-mono text-xs`} value={numbers} onChange={e => setNumbers(e.target.value)} placeholder="One number per line" data-testid="input-optout-numbers" />
        <button className={`${BTN} bg-white`} disabled={!!busy || !numbers.trim()} onClick={() => act("block", async () => {
          const r = await addOptOuts(numbers); setNote(`${r.added} numbers blocked.`); setNumbers("");
        })} data-testid="button-add-optouts">{busy === "block" ? "Saving…" : "Block these numbers"}</button>
      </div>
      <div className={`${CARD} p-4 space-y-2`}>
        <div className="font-black uppercase">Cost per message</div>
        <div className="text-xs text-gray-600">Used only for the approximate cost shown before sending. Check your Meta bill and adjust.</div>
        <div className="flex gap-2"><span className="self-center font-black">₹</span>
          <input className={INPUT} inputMode="decimal" value={price} onChange={e => setPriceValue(e.target.value)} data-testid="input-price" />
          <button className={`${BTN} bg-white`} disabled={!!busy} onClick={() => act("price", async () => { await setPrice(Number(price)); await reload(); setNote("Saved."); })} data-testid="button-save-price">Save</button></div>
      </div>
      {note && <div className="md:col-span-2 text-sm font-bold">{note}</div>}
    </div>
  );
}
