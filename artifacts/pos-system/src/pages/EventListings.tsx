import { useEffect, useRef, useState } from "react";
import {
  PLATFORMS, generateListingText, getListingSettings, isDone, listEventEverywhere, previewListings,
  saveListingSettings, saveListingText, sendListingSummary,
  saveListingDriveFolder,
  checkListingStatus, saveListingNotificationTemplate,
  getBmsAuthStatus, verifyBmsOtp, resetBmsAuth,
  type BmsGroup, type BmsPrices, type ListingEvent,
} from "@/lib/event-listing";
import { C, box, button, fieldLabel, input, sectionTitle, shadow } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import ListingEventCard, { fullyListed, type CardMessage, type ListingText } from "./ListingEventCard";

// Boss-only listing bot, laid out like the Meta Ads tab: pick a month, tick
// events (or Select all), then "Publish selected". For each ticked event the
// page writes the text with AI if it has none, then the server lists it on
// HighApe, SortMyScene, BookMyShow and Eventbrite (skipping any that already
// have it). Two events run at a time; the page must stay open.

const card = box();
const PARALLEL = 2;

function thisMonth() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 7);
}

const keyOf = (e: { eventId: string; date: string }) => `${e.date}_${e.eventId}`;
const hasText = (t?: ListingText) => !!t && t.title.trim().length >= 3 && t.description.trim().length >= 40;

export default function EventListings() {
  const [month, setMonth] = useState(thisMonth());
  const [prices, setPrices] = useState<BmsPrices | null>(null);
  const [pricesOpen, setPricesOpen] = useState(false);
  const [events, setEvents] = useState<ListingEvent[] | null>(null);
  const [texts, setTexts] = useState<Record<string, ListingText>>({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  // Which tile is pressed: the work still to do is the default view.
  const [view, setView] = useState<"all" | "todo" | "done">("todo");
  const [working, setWorking] = useState<Record<string, "ai" | "list">>({});
  const [messages, setMessages] = useState<Record<string, CardMessage[]>>({});
  const [busy, setBusy] = useState("");
  const [batch, setBatch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [driveFolder, setDriveFolder] = useState("");
  const [driveInput, setDriveInput] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [templateLanguage, setTemplateLanguage] = useState("en");
  const [scannedAt, setScannedAt] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [authStatus, setAuthStatus] = useState("");
  const [bmsTemplate, setBmsTemplate] = useState("");
  const textsRef = useRef(texts);
  textsRef.current = texts;
  const stopRef = useRef(false);

  useEffect(() => {
    getListingSettings().then(r => {
      setPrices(r.settings.bmsPrices);
      setTemplateName(r.notificationTemplate?.templateName || "");
      setBmsTemplate(r.notificationTemplate?.bmsTemplateName || "");
      setTemplateLanguage(r.notificationTemplate?.language || "en");
      if (r.monitoring?.error) setNotice(`Monitoring needs attention: ${r.monitoring.error}. Use Check platform status.`);
    }).catch(e => setError(e.message));
  }, []);
  useEffect(() => { setEvents(null); setSelected({}); setMessages({}); setDriveInput(""); setDriveFolder(""); }, [month]);

  async function load(refreshDrive = false) {
    setBusy("load"); setError(""); setNotice(""); setBatch("");
    try {
      const r = await previewListings(month, refreshDrive);
      setEvents(r.events);
      setDriveFolder(r.driveFolder);
      setDriveInput(r.driveFolder);
      setScannedAt(r.scannedAt);
      setTexts(Object.fromEntries(r.events.map(e => [keyOf(e), {
        title: e.draft?.title ?? "", description: e.draft?.description ?? "", dirty: false,
      }])));
      setSelected(Object.fromEntries(r.events.filter(e => !e.past && !fullyListed(e)).map(e => [keyOf(e), true])));
      setMessages({});
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  const patchText = (k: string, p: Partial<ListingText>) => setTexts(t => ({ ...t, [k]: { ...t[k], ...p } }));
  async function saveDrive() {
    setBusy("drive"); setError("");
    try {
      await saveListingDriveFolder(month, driveInput.trim());
      await load(true);
    } catch (e: any) { setError(e.message); }
    finally { setBusy(""); }
  }
  const patchEvent = (k: string, p: Partial<ListingEvent>) =>
    setEvents(list => (list ? list.map(e => (keyOf(e) === k ? { ...e, ...p } : e)) : list));
  const say = (k: string, m: CardMessage | null) => setMessages(prev => ({ ...prev, [k]: m ? [m] : [] }));
  const setWork = (k: string, w: "" | "ai" | "list") => setWorking(prev => {
    const next = { ...prev };
    if (w) next[k] = w; else delete next[k];
    return next;
  });

  async function savePrices() {
    setBusy("prices"); setError(""); setNotice("");
    try {
      if (!prices) return;
      const r = await saveListingSettings({ bmsPrices: prices });
      setPrices(r.settings.bmsPrices);
      setNotice("BookMyShow prices saved.");
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  /** AI writes title + tagline into the owner's template (saved on the server). */
  async function writeAi(e: ListingEvent): Promise<boolean> {
    const k = keyOf(e);
    setWork(k, "ai");
    try {
      const r = await generateListingText(e.eventId, e.date);
      patchText(k, { title: r.draft.title, description: r.draft.description, dirty: false });
      textsRef.current = { ...textsRef.current, [k]: { title: r.draft.title, description: r.draft.description, dirty: false } };
      patchEvent(k, { draft: r.draft });
      say(k, r.draft.by === "ai" ? null : { kind: "warn", text: "AI was busy, so the standard template was used. Check the text." });
      return true;
    } catch (err: any) { say(k, { kind: "error", text: err.message }); return false; } finally { setWork(k, ""); }
  }

  async function saveText(e: ListingEvent): Promise<boolean> {
    const k = keyOf(e);
    const t = textsRef.current[k];
    if (!t) return false;
    if (!t.dirty && e.draft) return true;
    try {
      const r = await saveListingText(e.eventId, e.date, t.title, t.description);
      patchText(k, { dirty: false });
      patchEvent(k, { draft: r.draft });
      return true;
    } catch (err: any) { say(k, { kind: "error", text: err.message }); return false; }
  }

  /** Text first (AI if empty), then list on every platform still missing it. */
  async function processOne(e: ListingEvent, onlyPlatform?: "bookmyshow"): Promise<boolean> {
    const k = keyOf(e);
    if (!hasText(textsRef.current[k])) {
      say(k, { kind: "info", text: "Writing the text…" });
      if (!(await writeAi(e))) return false;
    } else if (!(await saveText(e))) return false;
    setWork(k, "list");
    say(k, { kind: "info", text: "Listing on all platforms… (1–2 min)" });
    try {
      const r = await listEventEverywhere(e.eventId, e.date, onlyPlatform);
      patchEvent(k, { record: r.record });
      const failed = PLATFORMS.filter(p => !isDone(r.record.platforms[p.key]));
      say(k, failed.length
        ? { kind: "warn", text: `${failed.map(p => p.label).join(", ")} not done — see below. Press List this event again to retry only those.` }
        : { kind: "ok", text: "Listed on all platforms." });
      setSelected(prev => ({ ...prev, [k]: failed.length > 0 }));
      return failed.length === 0;
    } catch (err: any) { say(k, { kind: "error", text: err.message }); return false; } finally { setWork(k, ""); }
  }

  // Past nights are done; only today and later are shown.
  const list = (events || []).filter(e => !e.past);
  const pickable = list.filter(e => !e.past && !fullyListed(e));
  const chosen = pickable.filter(e => selected[keyOf(e)]);
  const noText = chosen.filter(e => !hasText(texts[keyOf(e)]));
  const listedAll = list.filter(fullyListed).length;
  // A card that is being listed (or just reported back) stays in view until
  // the owner switches tile, so the result message is never hidden.
  const shown = list.filter(e => view === "all"
    || (view === "todo" ? !fullyListed(e) : fullyListed(e))
    || !!working[keyOf(e)] || (messages[keyOf(e)] || []).length > 0);
  const allOn = pickable.length > 0 && pickable.every(e => selected[keyOf(e)]);
  const anyWorking = Object.keys(working).length > 0;
  const running = busy !== "" || anyWorking;

  /** Runs `fn` over items, PARALLEL at a time, honouring "Stop". */
  async function pool(items: ListingEvent[], fn: (e: ListingEvent) => Promise<boolean>, label: string) {
    stopRef.current = false;
    let next = 0, ok = 0, bad = 0;
    const worker = async () => {
      while (!stopRef.current && next < items.length) {
        const e = items[next++];
        setBatch(`${label} ${Math.min(next, items.length)} of ${items.length}…`);
        if (await fn(e)) ok++; else bad++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
    return { ok, bad, stopped: stopRef.current && ok + bad < items.length };
  }

  async function writeSelected() {
    if (!noText.length) return;
    setBusy("batch"); setError(""); setNotice("");
    const r = await pool(noText, writeAi, "Writing text");
    setBatch(`Text written for ${r.ok} event${r.ok === 1 ? "" : "s"}${r.bad ? `, ${r.bad} failed` : ""}. Open “Listing text” on any card to check it.`);
    setBusy("");
  }

  async function publishSelected() {
    if (!chosen.length) return;
    const ok = await metaConfirm({
      title: `Publish ${chosen.length} event${chosen.length > 1 ? "s" : ""} on all platforms?`,
      lines: [
        "HighApe, SortMyScene, BookMyShow and Eventbrite. Platforms that already have the event are skipped.",
        ...(noText.length ? [`${noText.length} event(s) have no text yet — AI writes it first using your template.`] : []),
        `About 1–2 minutes per event, ${PARALLEL} at a time (≈ ${Math.max(1, Math.ceil(chosen.length / PARALLEL) * 2)} min). Keep this page open.`,
      ],
      okLabel: "🚀 Publish", tone: "publish",
    });
    if (!ok) return;
    setBusy("batch"); setError(""); setNotice("");
    const r = await pool(chosen, e => processOne(e), "Publishing");
    setBatch(`Finished: ${r.ok} fully listed${r.bad ? `, ${r.bad} need attention (see the cards)` : ""}${r.stopped ? " · stopped early" : ""}. Sending WhatsApp summary…`);
    try {
      const s = await sendListingSummary(month);
      setNotice(s.sent ? "Summary sent on WhatsApp." :
        s.reason === "awaiting_live" ? "Listing submissions saved. The completion summary waits until all events are confirmed live with links." :
        s.reason === "whatsapp_window_closed"
          ? "WhatsApp summary not delivered: send any message to the HOD WhatsApp number first, then press Send WhatsApp summary."
          : "The WhatsApp summary could not be sent; the results are on the cards.");
    } catch (err: any) { setError(err.message); }
    setBatch(b => b.replace(" Sending WhatsApp summary…", ""));
    setBusy("");
  }

  async function summaryOnly() {
    setBusy("notify"); setError(""); setNotice("");
    try {
      const s = await sendListingSummary(month);
      setNotice(s.sent ? "Completion summary accepted by WhatsApp for all four recipients." :
        s.reason === "awaiting_live" ? "Waiting: every event must be confirmed live with links on all five platforms." :
        s.reason === "nothing_listed" ? "Nothing listed this month yet." : `Summary not fully sent: ${s.reason || "delivery failed"}.`);
    } catch (err: any) { setError(err.message); } finally { setBusy(""); }
  }
  async function checkStatus() {
    setBusy("status"); setError("");
    try { await checkListingStatus(month); await load(); setNotice("Status check finished. Pending BookMyShow events remain monitored."); }
    catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }
  async function saveTemplate() {
    setBusy("template"); setError("");
    try { await saveListingNotificationTemplate(templateName.trim(), templateLanguage.trim()); setNotice("Template saved. It must be approved by Meta with one body text parameter."); }
    catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  return (
    <div>
      <div style={card}>
        <h2 style={sectionTitle}>1 · Pick the month</h2>
        <p style={{ margin: "6px 0 12px", fontSize: 13, fontWeight: 600 }}>
          Lists on <b>HighApe · SortMyScene · BookMyShow · Eventbrite</b>. Free guestlist (Stag / Couple / Ladies, 100 each) with
          <b> COVER CHARGES APPLICABLE AT VENUE</b> on every listing. Set the month's artwork folder below; Meta Ads shares this setting.
        </p>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label>
            <span style={fieldLabel}>Month</span>
            <input type="month" value={month} onChange={e => setMonth(e.target.value)} style={input} disabled={running} />
          </label>
          <button style={button(C.yellow)} onClick={() => load(false)} disabled={running}>{busy === "load" ? "Loading…" : "Show events"}</button>
          {events && <button style={button("#fff", "sm")} onClick={() => load(true)} disabled={running}>↻ Re-check Drive</button>}
          {events && <button style={button("#fff", "sm")} onClick={summaryOnly} disabled={running}>{busy === "notify" ? "Sending…" : "Send WhatsApp summary"}</button>}
          {events && <button style={button("#fff", "sm")} onClick={checkStatus} disabled={running}>Check platform status</button>}
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12, alignItems: "flex-end" }}>
          <label style={{ flex: 1, minWidth: 240 }}>
            <span style={fieldLabel}>Drive artwork folder for {month}</span>
            <input type="url" value={driveInput} onChange={e => setDriveInput(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/…" style={{ ...input, width: "100%" }} disabled={running} />
          </label>
          <button style={button(C.yellow)} disabled={running || !driveInput.trim()} onClick={saveDrive}>
            {busy === "drive" ? "Saving…" : "Save folder & load"}
          </button>
        </div>
        {events && !driveFolder && <p style={{ color: C.amber, fontWeight: 800, fontSize: 13 }}>Paste this month's Drive artwork folder above to load platform images.</p>}
        {events && driveFolder && <p style={{ fontSize: 13 }}>
          Artwork source: <a href={driveFolder} target="_blank" rel="noopener noreferrer">Open the configured Drive folder</a>.
          {scannedAt && <> Checked: {new Date(scannedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST.</>}
          {" "}Show events rechecks Drive automatically. Change the folder above if needed.
        </p>}
      </div>

      <details style={card}>
        <summary>BookMyShow login verification and retries</summary>
        <p>If a listing says OTP required, enter the code sent by BookMyShow here. A login in a different browser does not verify the bot's session.</p>
        <p>{authStatus}</p>
        <input aria-label="BookMyShow verification code" type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={8}
          style={input} value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, ""))} />
        <button style={button(C.yellow)} disabled={running || otp.length < 4} onClick={async () => {
          setBusy("otp"); setError("");
          try { await verifyBmsOtp(otp); setAuthStatus("Verified. Retry failed BookMyShow listings below."); }
          catch (e: any) { setError(e.message); } finally { setOtp(""); setBusy(""); }
        }}>Verify code</button>
        <button style={button("#fff", "sm")} disabled={running} onClick={async () => {
          try { const r = await getBmsAuthStatus(); setAuthStatus(r.verified ? "Bot login is verified." :
            r.expired ? "Verification expired. Reset expired login, then retry one BookMyShow event." :
            r.pending ? `Verification pending. WhatsApp alert: ${r.alertSent ? "accepted" : r.alertReason || "not sent"}.` :
            "No pending verification. Retry BookMyShow to start login."); } catch (e: any) { setError(e.message); }
        }}>Check login status</button>
        <button style={button("#fff", "sm")} disabled={running} onClick={async () => {
          setBusy("reset"); try { await resetBmsAuth(); setAuthStatus("Reset. Retry one BookMyShow listing to request a new login."); }
          catch (e: any) { setError(e.message); } finally { setBusy(""); }
        }}>Reset expired login</button>
        <button style={button(C.green)} disabled={running || !events} onClick={async () => {
          const failed = (events || []).filter(e => !e.past && ["failed", "needs_otp"].includes(e.record?.platforms.bookmyshow?.state || ""));
          setBusy("bms"); try { for (const e of failed) {
            await processOne(e, "bookmyshow");
            if ((await getBmsAuthStatus()).pending) { setAuthStatus("Verification is required. Verify the code before continuing."); break; }
          } } catch (e: any) { setError(e.message); } finally { setBusy(""); }
        }}>Retry failed BookMyShow events only</button>
        <p>For WhatsApp alerts outside the 24-hour window, save a separately approved OTP-action alert template with one body parameter (not the “listings live” template).</p>
        <input style={input} aria-label="BookMyShow alert template" value={bmsTemplate} onChange={e => setBmsTemplate(e.target.value)} placeholder="Approved alert template name" />
        <button style={button("#fff", "sm")} disabled={running || !bmsTemplate} onClick={async () => {
          try { await saveListingNotificationTemplate(bmsTemplate, templateLanguage, "bms"); setAuthStatus("Alert template saved."); }
          catch (e: any) { setError(e.message); }
        }}>Save alert template</button>
      </details>
      <details style={card}>
        <summary>Automatic completion WhatsApp setup</summary>
        <p>Sent only when every event is confirmed live with links on all five platforms, to the four configured managers.
          For delivery outside WhatsApp's 24-hour conversation window, enter an approved utility template with one body text parameter.</p>
        <label>Approved template name <input style={input} value={templateName} onChange={e => setTemplateName(e.target.value)} /></label>
        <label>Language <input style={input} value={templateLanguage} onChange={e => setTemplateLanguage(e.target.value)} /></label>
        <button style={button(C.yellow)} disabled={running || !templateName.trim()} onClick={saveTemplate}>Save template</button>
      </details>

      <div style={{ border: "2px solid #000", borderRadius: 10, background: C.cream, overflow: "hidden", marginBottom: 18, boxShadow: shadow(4) }}>
        <button type="button" aria-expanded={pricesOpen} onClick={() => setPricesOpen(o => !o)}
          style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", background: "transparent", border: 0, cursor: "pointer", textAlign: "left", color: "#000" }}>
          <span style={{ fontSize: 18 }}>🎟</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: "block", fontWeight: 900, fontSize: 14 }}>BOOKMYSHOW TICKET PRICES</span>
            {prices && <span style={{ display: "block", fontSize: 13 }}>
              Mon–Thu ₹{prices.monThu.stag}/₹{prices.monThu.couple} · Fri & Sun ₹{prices.friSun.stag}/₹{prices.friSun.couple} · Sat ₹{prices.sat.stag}/₹{prices.sat.couple}
            </span>}
          </span>
          <span style={{ ...button("#fff", "sm"), boxShadow: shadow(2) }}>{pricesOpen ? "Hide ▲" : "Edit ▼"}</span>
        </button>
        {pricesOpen && prices && (
          <div style={{ padding: "0 16px 16px", display: "grid", gap: 8 }}>
            <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>
              BookMyShow does not accept free tickets, so it sells Stag and Couple at these prices (above ₹100). Ladies are not listed there. All 0 = skip BookMyShow.
            </p>
            {(([["monThu", "Mon – Thu"], ["friSun", "Fri & Sun"], ["sat", "Saturday"]]) as [BmsGroup, string][]).map(([g, label]) => (
              <div key={g} style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                <b style={{ width: 90, fontSize: 13, paddingBottom: 10 }}>{label}</b>
                {(["stag", "couple"] as const).map(k => (
                  <label key={k}>
                    <span style={fieldLabel}>{k} ₹</span>
                    <input type="number" min={0} step={1} value={prices[g][k]} style={{ ...input, width: 110 }}
                      onChange={e => {
                        const v = Math.max(0, Math.floor(Number(e.target.value) || 0));
                        setPrices(p => (p ? { ...p, [g]: { ...p[g], [k]: v } } : p));
                      }} />
                  </label>
                ))}
              </div>
            ))}
            <div><button style={button(C.yellow, "sm")} onClick={savePrices} disabled={running}>{busy === "prices" ? "Saving…" : "Save prices"}</button></div>
          </div>
        )}
      </div>

      {error && <div style={box("#FFC2C2", 3)}><b>{error}</b></div>}
      {notice && <div style={box(C.mint, 3)}><b>{notice}</b></div>}

      {events && (
        <>
          <h3 style={{ ...sectionTitle, margin: "28px 0 14px" }}>2 · Tick events, then publish</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginBottom: 18 }}>
            <Stat bg={C.yellow} label="All upcoming events" value={String(list.length)} active={view === "all"} onClick={() => setView("all")} />
            <Stat bg={C.blue} label="Still to list" value={String(pickable.length)} active={view === "todo"} onClick={() => setView("todo")} />
            <Stat bg={C.mint} label="Listed everywhere" value={String(listedAll)} active={view === "done"} onClick={() => setView("done")} />
          </div>
          {pickable.length > 0 && view !== "done" && (
            <div style={{ marginBottom: 18 }}>
              <label style={{ ...button("#fff"), cursor: "pointer" }}>
                <input type="checkbox" checked={allOn} disabled={running} style={{ width: 18, height: 18, accentColor: "#000" }}
                  onChange={ev => setSelected(prev => ({ ...prev, ...Object.fromEntries(pickable.map(e => [keyOf(e), ev.target.checked])) }))} />
                Select all
              </label>
            </div>
          )}
          {shown.length === 0 && (
            <div style={card}><b>{list.length === 0 ? "No upcoming events in this month."
              : view === "todo" ? "Nothing left to list — every upcoming event is listed everywhere. ✅"
              : view === "done" ? "No event is listed on every platform yet." : ""}</b></div>
          )}
          {shown.map(e => {
            const k = keyOf(e);
            return (
              <ListingEventCard key={k} e={e} text={texts[k] || { title: "", description: "", dirty: false }}
                selected={!!selected[k]} busy={running} working={working[k] || ""} message={messages[k] || []}
                onSelect={v => setSelected(prev => ({ ...prev, [k]: v }))}
                onText={p => patchText(k, p)}
                onSave={async () => { setBusy("save"); if (await saveText(e)) say(k, { kind: "ok", text: "Text saved." }); setBusy(""); }}
                onAi={() => writeAi(e)}
                onList={async () => { setBusy("one"); await processOne(e); setBusy(""); }}
                onRetryBms={async () => { setBusy("one"); try { await processOne(e, "bookmyshow"); } finally { setBusy(""); } }} />
            );
          })}
          {pickable.length > 0 && view !== "done" && (
            <div style={{ ...box(C.yellow, 6), position: "sticky", bottom: 10, zIndex: 5 }}>
              <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
                <div>
                  <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6 }}>{chosen.length} EVENT{chosen.length === 1 ? "" : "S"} SELECTED</div>
                  <div style={{ fontWeight: 900, fontSize: 22, lineHeight: 1.15 }}>{noText.length ? `${noText.length} need text` : "Text ready"}</div>
                </div>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", flex: "1 1 260px", justifyContent: "flex-end" }}>
                  {noText.length > 0 && (
                    <button type="button" style={button(C.blue)} disabled={running} onClick={writeSelected}>✨ Write text for {noText.length}</button>
                  )}
                  <button type="button" style={{ ...button(C.green, "lg"), flex: "1 1 auto", justifyContent: "center" }} disabled={running || !chosen.length}
                    onClick={publishSelected}>🚀 Publish selected ({chosen.length})</button>
                  {busy === "batch" && (
                    <button type="button" style={button("#fff")} onClick={() => { stopRef.current = true; setBatch(b => b + " Stopping after the current ones…"); }}>Stop</button>
                  )}
                </div>
              </div>
              {batch && <div style={{ marginTop: 8, fontWeight: 800 }}>{busy === "batch" ? "⏳ " : ""}{batch}</div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** A count tile that is also a filter button; the pressed one sinks in. */
function Stat({ bg, label, value, active, onClick }: { bg: string; label: string; value: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      style={{
        background: bg, border: active ? "3px solid #000" : "2px solid #000", borderRadius: 10, padding: "12px 14px",
        boxShadow: active ? "none" : shadow(4), transform: active ? "translate(4px, 4px)" : "none",
        textAlign: "left", cursor: "pointer", font: "inherit", color: "#000", transition: "transform .1s, box-shadow .1s",
      }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase" }}>{label}</span>
        {active && <span style={{ fontSize: 10, fontWeight: 900, background: "#000", color: "#fff", borderRadius: 999, padding: "2px 8px" }}>SHOWING</span>}
      </div>
      <div style={{ fontSize: 26, fontWeight: 900, lineHeight: 1.15 }}>{value}</div>
    </button>
  );
}
