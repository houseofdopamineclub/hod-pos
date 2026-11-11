// Google review requests — server-only (guestReviewAdmin). No Firestore reads here.
import { useEffect, useState } from "react";
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";
import { GUEST_MESSAGE, GUEST_TEMPLATE, OWNER_TEMPLATE, guestReviewRequest, type ReviewSettings, type ReviewStatus } from "@/lib/guest-review";

const SHADOW = "3px 3px 0px #000";
const BOX: React.CSSProperties = { border: "2px solid #000", background: "#fff" };
const btn = (bg: string, off = false): React.CSSProperties => ({ ...BOX, background: off ? "#ddd" : bg, boxShadow: "2px 2px 0px #000", cursor: off ? "not-allowed" : "pointer" });
const OWNER_COUNT = 5;

function padOwners(s: ReviewSettings): ReviewSettings {
  const owners = [...(s.owners || [])].slice(0, OWNER_COUNT);
  while (owners.length < OWNER_COUNT) owners.push({ phone: "", consent: false });
  return { ...s, owners };
}

function settingsKey(s: ReviewSettings | null | undefined) {
  if (!s) return "";
  return JSON.stringify({ wabaId: s.wabaId, enabled: s.enabled, consentConfirmed: s.consentConfirmed,
    owners: s.owners.filter(o => o.phone.trim()).map(o => ({ phone: o.phone.replace(/[\s-]/g, ""), consent: o.consent })) });
}

export default function ReviewRequestsPanel({ night }: { night: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ReviewStatus | null>(null);
  const [draft, setDraft] = useState<ReviewSettings | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [supPhone, setSupPhone] = useState("");

  const apply = (r: Partial<ReviewStatus>, saved = false) => {
    setData(d => ({ ...(d || {}), ...r } as ReviewStatus));
    if (r.settings) setDraft(current => saved || !current ? padOwners(r.settings!) : current);
  };

  async function run(name: string, body: Record<string, unknown>, ok?: string) {
    setBusy(name); setErr(""); setNote("");
    try {
      const r = await guestReviewRequest({ night, ...body });
      apply(r as Partial<ReviewStatus>, name === "save");
      if ((name === "verify" || name === "submit") && r.readiness?.error) throw new Error(r.readiness.error);
      if (ok) setNote(ok);
    } catch (e: any) {
      setErr(e?.message || "Request failed.");
      if (name === "verify" || name === "submit") {
        try { apply(await guestReviewRequest({ action: "status", night })); } catch { /* keep original error and draft */ }
      }
    }
    finally { setBusy(""); }
  }

  useEffect(() => { if (open) void run("status", { action: "status", night }); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, night]);

  const filled = draft?.owners.filter(o => o.phone.trim()) || [];
  const ownersOk = filled.length === OWNER_COUNT && filled.every(o => o.consent && /^\+?[1-9]\d{9,14}$/.test(o.phone.replace(/[\s-]/g, "")));
  const saveBlock = draft?.enabled && (!ownersOk || !draft.consentConfirmed) ? "Enabling needs exactly five consented owner numbers and explicit visit follow-up permission." : "";
  const sm = data?.summary;
  const rd = data?.readiness;
  const b = busy !== "";
  const unsaved = settingsKey(draft) !== settingsKey(data?.settings);
  const templatesBlocked = b || unsaved || !data?.settings?.wabaId;
  const canEnable = !!rd?.google && !rd.error && [rd.guest, rd.owner].every(t => t.status === "APPROVED" && t.category === "UTILITY");

  return (
    <div className="mb-4" style={{ ...BOX, boxShadow: SHADOW }} data-testid="panel-review-requests">
      <button onClick={() => setOpen(o => !o)} data-testid="button-toggle-reviews" aria-expanded={open}
        className="w-full flex items-center gap-3 px-4 py-2 text-left" style={{ background: "#F4F4F0", cursor: "pointer" }}>
        <span className="font-black text-sm flex-1">★ GOOGLE REVIEW REQUESTS
          <span className="ml-2 text-xs font-bold" style={{ color: "#444" }}>
            {data ? `${data.settings?.enabled ? "ON" : "OFF"} · night ${night}` : "WhatsApp follow-ups after each visit"}
          </span>
        </span>
        <span className="text-xs font-black px-2 py-0.5" style={btn("#fff")}>{open ? "Hide ▲" : "Open ▼"}</span>
      </button>
      {open && (
        <div className="p-4 grid gap-3 text-sm" style={{ borderTop: "2px solid #000" }}>
          <div className="text-xs font-bold" style={{ color: "#444" }}>
            Guests get one WhatsApp at 2:00 AM after their night. Owners get a report at 12:00 noon two calendar days after the party.
            Each number has a 30-day cooldown. "Reviewed" means the guest tapped Already reviewed — it is not verified with Google.
            Link clicks are not Google review completions.
          </div>
          {err && <div className="px-3 py-2 font-black" role="alert" data-testid="text-review-error" style={{ ...BOX, background: "#FFC2C2" }}>{err}
            <button className="ml-2 px-2 text-xs" style={btn("#fff")} onClick={() => run("status", { action: "status", night })} data-testid="button-review-retry-load">Retry</button></div>}
          {note && <div className="px-3 py-2 font-bold" data-testid="text-review-note" style={{ ...BOX, background: "#C9F2E9" }}>{note}</div>}
          {!data && busy === "status" && <div className="h-24" style={{ ...BOX, background: "#F4F4F0" }} />}

          {data && rd && (
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))" }}>
              {[["Guest template", GUEST_TEMPLATE, rd.guest], ["Owner template", OWNER_TEMPLATE, rd.owner]].map(([l, n, t]: any) => (
                <div key={l} className="px-3 py-2" style={BOX} data-testid={`status-template-${n}`}>
                  <div className="text-[11px] font-black">{l}</div>
                  <div className="font-mono text-xs">{n}</div>
                  <div className="font-black" style={{ color: t?.status === "APPROVED" ? "#1F7A3A" : "#B3261E" }}>{t?.status || "UNKNOWN"} <span className="text-xs font-bold" style={{ color: "#666" }}>{t?.category}</span></div>
                </div>
              ))}
              <div className="px-3 py-2" style={BOX} data-testid="status-google-link">
                <div className="text-[11px] font-black">Google review access</div>
                <div className="font-black" style={{ color: rd.google ? "#1F7A3A" : "#B3261E" }}>{rd.google ? "Verified" : "Not verified"}</div>
              </div>
              {rd.error && <div className="px-3 py-2 font-bold" style={{ ...BOX, background: "#FFE7A3" }}>{rd.error}</div>}
            </div>
          )}

          {data && (
            <div className="flex flex-wrap gap-2">
              {(unsaved || !data.settings?.wabaId) && <div className="w-full text-xs font-bold">Save settings with review requests OFF before verifying or submitting templates.</div>}
              <button disabled={templatesBlocked} style={btn("#fff", templatesBlocked)} className="px-3 py-1 text-xs font-black" data-testid="button-verify-templates"
                onClick={() => run("verify", { action: "verifyTemplates" }, "Template status refreshed from Meta. Nothing was created.")}>{busy === "verify" ? "Checking…" : "Verify templates"}</button>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <button disabled={templatesBlocked} style={btn("#FFC900", templatesBlocked)} className="px-3 py-1 text-xs font-black" data-testid="button-submit-templates">
                    {busy === "submit" ? "Submitting…" : "Submit templates to Meta"}
                  </button>
                </AlertDialogTrigger>
                <AlertDialogContent className="w-[calc(100%-2rem)] max-w-md rounded-none sm:rounded-none border-2 border-black bg-[#F4F4F0] text-black p-6" style={{ boxShadow: "6px 6px 0 #000" }}>
                  <span className="w-fit border-2 border-black bg-[#FF90E8] px-2 py-1 text-xs font-black">WHATSAPP SETUP</span>
                  <AlertDialogTitle className="text-xl font-black">Submit review templates?</AlertDialogTitle>
                  <AlertDialogDescription className="text-sm text-black">
                    This sends the guest review request and owner report templates to Meta for approval.
                    It does not send any messages to guests or owners. Messaging stays unavailable until all setup checks pass.
                  </AlertDialogDescription>
                  <AlertDialogFooter className="gap-3">
                    <AlertDialogCancel className="rounded-none border-2 border-black font-bold text-black" style={btn("#fff")}>Cancel</AlertDialogCancel>
                    <AlertDialogAction disabled={templatesBlocked} className="rounded-none border-2 border-black font-black text-black" style={btn("#FFC900", templatesBlocked)}
                      onClick={() => run("submit", { action: "submitTemplates" }, "Templates submitted or already present on Meta. Check their approval status below.")}>
                      Submit to Meta
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          )}

          {data && (
            <details className="px-3 py-2" style={BOX}>
              <summary className="font-black text-xs cursor-pointer" data-testid="toggle-guest-message">Approved guest message</summary>
              <p className="text-xs mt-2 font-medium">{GUEST_MESSAGE}</p>
              <p className="text-xs mt-1 font-bold">Buttons: Rate us on Google · Already reviewed</p>
              <p className="text-xs mt-1">A short Continue to Google page excludes automated link previews from click counts. Clicks are not completed Google reviews.</p>
            </details>
          )}

          {sm && (
            <div className="flex flex-wrap gap-1.5" data-testid="summary-review-night">
              {(["attempted", "sent", "delivered", "failed", "pending", "clicked", "skipped"] as const).map(k => (
                <span key={k} className="px-2 py-1 text-xs font-black" style={{ ...BOX, background: k === "failed" && sm[k] ? "#FFC2C2" : "#fff" }} data-testid={`text-summary-${k}`}>
                  {k.toUpperCase()} <span className="ml-1 px-1" style={{ background: "#000", color: "#fff" }}>{sm[k] ?? "—"}</span>
                </span>
              ))}
              <button disabled={b || !sm.failed} style={btn("#fff", b || !sm.failed)} className="px-2 py-1 text-xs font-black" data-testid="button-retry-failed"
                onClick={() => run("retry", { action: "retry", night }, "Retry requested. Only definite temporary failures are resent by the server.")}>{busy === "retry" ? "Retrying…" : "Retry transient failures"}</button>
            </div>
          )}

          {data && (
            <div style={{ ...BOX, maxHeight: 260, overflow: "auto" }}>
              <table className="w-full text-xs" style={{ borderCollapse: "collapse" }}>
                <thead><tr style={{ background: "#000", color: "#fff" }}>
                  {["NAME", "PHONE", "STATUS", "DELIVERED", "CLICKED"].map(h => <th key={h} className="text-left px-2 py-1 font-black">{h}</th>)}
                </tr></thead>
                <tbody>
                  {(data.rows || []).length === 0 && <tr><td colSpan={5} className="px-2 py-4 text-center font-bold" style={{ color: "#888" }}>No review requests for this night.</td></tr>}
                  {(data.rows || []).map((r, i) => (
                    <tr key={r.id} style={{ borderTop: "2px solid #000", background: i % 2 ? "#F4F4F0" : "#fff" }} data-testid={`row-review-${r.id}`}>
                      <td className="px-2 py-1 font-black">{r.name || "—"}</td>
                      <td className="px-2 py-1 font-mono">{r.phone}</td>
                      <td className="px-2 py-1 font-bold">{r.status}{r.reason && <span style={{ color: "#666" }}> · {r.reason}</span>}</td>
                      <td className="px-2 py-1">{r.deliveredAt ? new Date(r.deliveredAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"}</td>
                      <td className="px-2 py-1">{r.clickedAt ? new Date(r.clickedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data && (
            <div className="px-3 py-2" style={BOX} data-testid="panel-owner-report">
              <div className="font-black text-xs">OWNER REPORT</div>
              {data.report ? <>
                <div className="text-xs font-bold">Status: {data.report.status}</div>
                <pre className="text-xs whitespace-pre-wrap mt-1">{data.report.text}</pre>
              </> : <div className="text-xs font-bold" style={{ color: "#B3261E" }}>Report unavailable for this night (not generated yet, or not due until noon two days after).</div>}
            </div>
          )}

          {draft && (
            <fieldset disabled={b} className="px-3 py-3 grid gap-2" style={{ ...BOX, background: "#F4F4F0" }}>
              <div className="font-black text-xs">SETTINGS</div>
              {unsaved && <div className="text-xs font-bold">Unsaved changes — click Save settings below.</div>}
              <label className="text-xs font-black">WhatsApp Business Account ID (not secret)
                <input value={draft.wabaId} onChange={e => setDraft({ ...draft, wabaId: e.target.value.trim() })} data-testid="input-waba-id"
                  className="block mt-1 px-2 py-1 font-mono w-full max-w-xs" style={BOX} />
              </label>
              <div className="text-xs font-black">Owner report numbers (exactly five, each consented)</div>
              {draft.owners.map((o, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <input value={o.phone} placeholder="+919876543210" data-testid={`input-owner-phone-${i}`}
                    onChange={e => setDraft({ ...draft, owners: draft.owners.map((x, j) => j === i ? { ...x, phone: e.target.value } : x) })}
                    className="px-2 py-1 font-mono text-sm" style={{ ...BOX, width: 180 }} />
                  <label className="text-xs font-bold flex items-center gap-1">
                    <input type="checkbox" checked={o.consent} data-testid={`checkbox-owner-consent-${i}`}
                      onChange={e => setDraft({ ...draft, owners: draft.owners.map((x, j) => j === i ? { ...x, consent: e.target.checked } : x) })} />
                    Opted in to WhatsApp reports
                  </label>
                </div>
              ))}
              <label className="text-xs font-bold flex items-start gap-2">
                <input type="checkbox" checked={draft.consentConfirmed} data-testid="checkbox-consent-confirmed"
                  onChange={e => setDraft({ ...draft, consentConfirmed: e.target.checked })} />
                Guests gave explicit permission to receive visit follow-up messages on WhatsApp.
              </label>
              <label className="text-xs font-black flex items-center gap-2">
                <input type="checkbox" checked={draft.enabled} disabled={!draft.enabled && !canEnable} data-testid="checkbox-review-enabled"
                  onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />
                Enable review requests (available after Utility template approval and Google verification)
              </label>
              {saveBlock && <div className="text-xs font-black" style={{ color: "#B3261E" }}>{saveBlock}</div>}
              <div>
                <button disabled={b || !!saveBlock} style={btn("#FFC900", b || !!saveBlock)} className="px-4 py-1.5 text-sm font-black" data-testid="button-save-review-settings"
                  onClick={() => run("save", { action: "save", settings: { ...draft, owners: draft.owners.filter(o => o.phone.trim()).map(o => ({ phone: o.phone.replace(/[\s-]/g, ""), consent: o.consent })) } }, "Settings saved on the server.")}>
                  {busy === "save" ? "Saving…" : "Save settings"}</button>
              </div>
            </fieldset>
          )}

          {data && (
            <div className="px-3 py-3 grid gap-2" style={BOX}>
              <div className="font-black text-xs">SUPPRESSED NUMBERS (never removed automatically)</div>
              <div className="flex flex-wrap gap-2 items-center">
                <input value={supPhone} onChange={e => setSupPhone(e.target.value)} placeholder="+919876543210" data-testid="input-suppress-phone"
                  className="px-2 py-1 font-mono text-sm" style={{ ...BOX, width: 180 }} />
                {(["reviewed", "optOut"] as const).map(kind => (
                  <button key={kind} disabled={b || !supPhone.trim()} style={btn("#fff", b || !supPhone.trim())} className="px-2 py-1 text-xs font-black" data-testid={`button-suppress-${kind}`}
                    onClick={() => run(`sup-${kind}`, { action: "suppress", phone: supPhone.replace(/[\s-]/g, ""), kind }, "Number suppressed.").then(() => setSupPhone(""))}>
                    {kind === "reviewed" ? "Mark reviewed" : "Opt out"}</button>
                ))}
              </div>
              {(data.suppressions || []).length === 0 ? <div className="text-xs font-bold" style={{ color: "#888" }}>No suppressed numbers.</div> :
                <div className="flex flex-wrap gap-1.5">{data.suppressions.map(s => (
                  <span key={s.id} className="px-2 py-0.5 text-xs font-bold" style={BOX} data-testid={`text-suppression-${s.id}`}>
                    {s.phone} · {[s.reviewed && "reviewed", s.optOut && "opted out"].filter(Boolean).join(", ")}</span>))}</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
