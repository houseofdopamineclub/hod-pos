import { useEffect, useRef, useState } from "react";
import {
  PLATFORMS, generateListingText, getListingSettings, isDone, listEventEverywhere, previewListings,
  saveListingSettings, saveListingText, sendListingSummary,
  saveListingDriveFolder,
  checkListingStatus, publishApprovedBms,
  getBmsAuthStatus, verifyBmsOtp, resetBmsAuth,
  type BmsGroup, type BmsPrices, type ListingEvent,
} from "@/lib/event-listing";
import { C, box, button, fieldLabel, input, sectionTitle, shadow } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import DistrictListingPanel from "./DistrictListingPanel";
import ListingEventCard, { fullyListed, awaitingApproval, type CardMessage, type ListingText } from "./ListingEventCard";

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
  const [view, setView] = useState<"all" | "todo" | "done" | "past" | "attention">("all");
  const [working, setWorking] = useState<Record<string, "ai" | "list" | "bms">>({});
  const [messages, setMessages] = useState<Record<string, CardMessage[]>>({});
  const [busy, setBusy] = useState("");
  const [batch, setBatch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [statusDetails, setStatusDetails] = useState<{ platform: string; title: string; state: string; status: string; message: string }[]>([]);
  const [driveFolder, setDriveFolder] = useState("");
  const [driveInput, setDriveInput] = useState("");
  const [scannedAt, setScannedAt] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [authStatus, setAuthStatus] = useState("");
  const [needsOtp, setNeedsOtp] = useState(false);
  const [districtOpen, setDistrictOpen] = useState(false);
  const textsRef = useRef(texts);
  textsRef.current = texts;
  const stopRef = useRef(false);

  useEffect(() => {
    getListingSettings().then(r => {
      setPrices(r.settings.bmsPrices);
      if (r.monitoring?.error) setNotice(`Monitoring needs attention: ${r.monitoring.error}. Use Check platform status.`);
    }).catch(e => setError(e.message));
  }, []);
  useEffect(() => { setEvents(null); setSelected({}); setMessages({}); setDriveInput(""); setDriveFolder(""); }, [month]);

  async function load(refreshDrive = false) {
    setStatusDetails([]);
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
      const auth = await getBmsAuthStatus();
      setNeedsOtp(auth.pending);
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
  const setWork = (k: string, w: "" | "ai" | "list" | "bms") => setWorking(prev => {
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
    setWork(k, onlyPlatform ? "bms" : "list");
    say(k, { kind: "info", text: onlyPlatform ? "Retrying BookMyShow only… Other platforms will not be changed." : "Listing on platforms that still need submission… (1–2 min)" });
    try {
      const r = await listEventEverywhere(e.eventId, e.date, onlyPlatform);
      patchEvent(k, { record: r.record });
      if (r.record.platforms.bookmyshow?.state === "needs_otp") setNeedsOtp(true);
      const failed = PLATFORMS.filter(p => !isDone(r.record.platforms[p.key]));
      const scope = onlyPlatform ? "BookMyShow" : "Submission";
      say(k, failed.length
        ? { kind: "warn", text: `${failed.map(p => p.label).join(", ")} not done — see below. Press List this event again to retry only those.` }
        : { kind: "ok", text: fullyListed({ ...e, record: r.record }) ? "Complete on all platforms under your listing rules." : `${scope} complete. Some platforms still need approval or attention. Use Check status.` });
      setSelected(prev => ({ ...prev, [k]: failed.length > 0 }));
      return failed.length === 0;
    } catch (err: any) { say(k, { kind: "error", text: err.message }); return false; } finally { setWork(k, ""); }
  }

  // Past nights are done; only today and later are shown.
  const list = (events || []).filter(e => !e.past);
  const listedAll = list.filter(fullyListed).length;
  const waiting = list.filter(awaitingApproval).length;
  const attention = list.length - listedAll - waiting;
  const shown = view === "past" ? (events || []).filter(e => e.past) : list.filter(e => view === "all"
    || (view === "todo" ? awaitingApproval(e) : view === "attention" ? !fullyListed(e) && !awaitingApproval(e) : fullyListed(e)));
  const pickable = shown.filter(e => !e.past && PLATFORMS.some(p => !isDone(e.record?.platforms[p.key])));
  const chosen = pickable.filter(e => selected[keyOf(e)]);
  const noText = chosen.filter(e => !hasText(texts[keyOf(e)]));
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
        s.reason === "awaiting_live" ? "Summary waiting: all events need links, HighApe submitted, and the other four platforms live." :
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
  async function checkStatus(event?: ListingEvent) {
    setBusy("status"); setError("");
    try {
      const r = await checkListingStatus(month, event?.eventId, event?.date); await load(); setMessages({});
      setNotice(`Status check only — no publish requests sent. BookMyShow: ${r.bms.live || 0} confirmed live, ${r.bms.pending || 0} not confirmed live, ${r.bms.needsAttention || 0} need attention. HighApe: ${r.highape?.error || `${r.highape?.checked || 0} checked; successful submissions count LIVE in POS, irrespective of public review`}.`);
      setStatusDetails([...(r.bms.details || []).map(d => ({ ...d, platform: "BookMyShow" })), ...(r.highape?.details || []).map(d => ({ ...d, platform: "HighApe" }))]);
    }
    catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }
  async function publishApproved() {
    if (!window.confirm(`Check and publish approved BookMyShow events for ${month}? Already-live events are skipped. Other platforms will not be listed again.`)) return;
    setBusy("bmsPublish"); setError(""); setNotice("Checking BookMyShow approvals and publishing approved events…");
    try {
      const { bms } = await publishApprovedBms(month);
      await load();
      setNotice(`BookMyShow checked ${bms.checked} events. Publish requests sent: ${bms.publishRequested || 0}. Confirmed live: ${bms.live || 0}; already live: ${bms.alreadyLive || 0}; not yet confirmed live: ${bms.pending || 0}; errors/attention: ${bms.needsAttention || 0}. Details below.`);
      setStatusDetails((bms.details || []).map(d => ({ ...d, platform: "BookMyShow" })));
    } catch (err: any) { setError(err.message); setNotice(""); } finally { setBusy(""); }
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
          {events && <button style={button("#fff", "sm")} onClick={() => checkStatus()} disabled={running}>{busy === "status" ? "Refreshing status…" : "Refresh BMS / HighApe status"}</button>}
          {events && <button style={button(C.yellow, "sm")} onClick={publishApproved} disabled={running}>{busy === "bmsPublish" ? "Publishing approved BookMyShow events…" : "Publish approved BookMyShow events now"}</button>}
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

      <div style={{ ...card, padding: 12 }}>
        {needsOtp && <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <span>Enter the code sent by BookMyShow:</span>
        <input aria-label="BookMyShow verification code" type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={8}
          style={input} value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, ""))} />
        <button style={button(C.yellow)} disabled={running || otp.length < 4} onClick={async () => {
          setBusy("otp"); setError("");
          try { await verifyBmsOtp(otp); setNeedsOtp(false); setAuthStatus("Verified. Retry BookMyShow listings."); }
          catch (e: any) { setError(e.message); } finally { setOtp(""); setBusy(""); }
        }}>Verify code</button>
        <button style={button("#fff", "sm")} disabled={running} onClick={async () => {
          setBusy("reset"); try { await resetBmsAuth(); setNeedsOtp(false); setAuthStatus("Reset. Retry one BookMyShow event."); }
          catch (e: any) { setError(e.message); } finally { setBusy(""); }
        }}>Reset expired login</button>
        </div>}
        <button style={button(C.green)} disabled={running || !events} onClick={async () => {
          const failed = (events || []).filter(e => !e.past && ["failed", "needs_otp"].includes(e.record?.platforms.bookmyshow?.state || ""));
          setBusy("bms"); try { for (const e of failed) {
            await processOne(e, "bookmyshow");
            if ((await getBmsAuthStatus()).pending) { setNeedsOtp(true); setAuthStatus("Enter the BookMyShow code to continue."); break; }
          } } catch (e: any) { setError(e.message); } finally { setBusy(""); }
        }}>Retry BookMyShow event listing</button>
        {authStatus && <span style={{ marginLeft: 10, fontSize: 13 }}>{authStatus}</span>}
        <p style={{ margin: "8px 0 0", fontSize: 12 }}>Manager WhatsApp summary: automatic when every event has all links, HighApe is submitted, and the other four platforms are live.</p>
      </div>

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

      <details style={{ border: "1px solid #999", borderRadius: 6, background: "#fafaf7", marginBottom: 18, padding: "8px 10px" }}
        open={districtOpen} onToggle={e => setDistrictOpen((e.target as HTMLDetailsElement).open)}>
        <summary style={{ fontWeight: 700, fontSize: 13, cursor: "pointer" }} data-testid="toggle-district">District listing</summary>
        {districtOpen && <div style={{ marginTop: 8 }}><DistrictListingPanel events={events || []} /></div>}
      </details>

      {error && <div style={box("#FFC2C2", 3)}><b>{error}</b></div>}
      {notice && <div role="status" style={box(C.cream, 3)}><b>{notice}</b></div>}
      {statusDetails.length > 0 && <details style={{ ...card, marginTop: 10 }} open>
        <summary style={{ fontWeight: 800 }}>Provider results — {statusDetails.length} events checked</summary>
        <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
          {statusDetails.map((d,i) => <div key={i} style={{ borderTop: "1px solid #bbb", paddingTop: 8, fontSize: 12 }}>
            <strong>{d.platform} · {d.title}</strong>
            <div>{d.state === "live" ? "Confirmed LIVE" : d.message || `Result: ${d.state.replace(/_/g, " ")} — provider status: ${d.status || "not returned"}`}</div>
            {d.status && <small>Provider status: {d.status}</small>}
          </div>)}
        </div>
      </details>}

      {events && (
        <>
          <h3 style={{ ...sectionTitle, margin: "28px 0 14px" }}>2 · Tick events, then publish</h3>
          <p style={{ fontSize: 12 }}>HighApe counts LIVE on successful submission, even during provider review. Other platforms must be live.</p>
          {attention > 0 && <button type="button" style={button("#fff", "sm")} aria-pressed={view === "attention"} onClick={() => setView("attention")}>Not listed / needs attention ({attention})</button>}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginBottom: 18 }}>
            <Stat bg={C.yellow} label="Upcoming events" value={String(list.length)} active={view === "all"} onClick={() => setView("all")} />
            <Stat bg={C.pink} label="Awaiting approval" value={String(waiting)} active={view === "todo"} onClick={() => setView("todo")} />
            <Stat bg={C.mint} label="Live on all 5" value={String(listedAll)} active={view === "done"} onClick={() => setView("done")} />
            <Stat bg={C.blue} label="Past events" value={String((events || []).filter(e => e.past).length)} active={view === "past"} onClick={() => setView("past")} />
          </div>
          {pickable.length > 0 && view !== "done" && view !== "past" && (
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
              : view === "past" ? "No past events in this month."
              : view === "todo" ? "No events are awaiting approval. Check Not listed / needs attention for other unfinished events."
              : view === "done" ? "No events meet the all-platform completion rule yet: HighApe submitted and the other four live."
              : view === "attention" ? "No events need attention." : ""}</b></div>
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
                onCheckStatus={() => checkStatus(e)}
                onList={async () => { setBusy("one"); await processOne(e); setBusy(""); }}
                onRetryBms={async () => { setBusy("one"); try { await processOne(e, "bookmyshow"); } finally { setBusy(""); } }} />
            );
          })}
          {pickable.length > 0 && view !== "done" && view !== "past" && (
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
