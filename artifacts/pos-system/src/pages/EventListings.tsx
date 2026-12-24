import { useEffect, useRef, useState } from "react";
import {
  PLATFORMS, generateListingText, getListingSettings, isDone, listEventEverywhere, previewListings,
  saveListingSettings, saveListingText, sendListingSummary,
  saveListingDriveFolder,
  checkListingStatus, publishApprovedBms,
  getBmsAuthStatus, verifyBmsOtp, resetBmsAuth,
  ALL_PLATFORMS, DAY_KEYS,
  type DayPrices, type ListingEvent, type PlatformKey, type AnyPlatformKey,
} from "@/lib/event-listing";
import { districtNeedsRetry, platformsToRun, selectedExisting, summaryText } from "@/lib/listing-status";
import { districtAction, type DistrictStatus } from "@/lib/district-listing";
import { C, box, button, fieldLabel, input, sectionTitle, shadow } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import ListingEventCard, { fullyListed, awaitingApproval, type CardMessage, type ListingText } from "./ListingEventCard";

// Boss-only listing bot, laid out like the Meta Ads tab: pick a month, tick
// events (or Select all), then "Publish selected". For each ticked event the
// page writes the text with AI if it has none, then the server lists it on
// HighApe, SortMyScene, BookMyShow and Eventbrite (skipping any that already
// have it). Two events run at a time; the page must stay open.

const card = box();
const PARALLEL = 2;
const DISTRICT_MAX_STEPS = 120;
const sleep = (ms: number) => new Promise(res => setTimeout(res, ms));
const districtActive = (d: DistrictStatus | null) => !!d?.batch && ["running", "waiting_login"].includes(d.batch.status);

function thisMonth() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 7);
}

const keyOf = (e: { eventId: string; date: string }) => `${e.date}_${e.eventId}`;
const hasText = (t?: ListingText) => !!t && t.title.trim().length >= 3 && t.description.trim().length >= 40;

export default function EventListings() {
  const [month, setMonth] = useState(thisMonth());
  const [prices, setPrices] = useState<DayPrices | null>(null);
  const [pricesOpen, setPricesOpen] = useState(false);
  const [events, setEvents] = useState<ListingEvent[] | null>(null);
  const [texts, setTexts] = useState<Record<string, ListingText>>({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  // Which tile is pressed: the work still to do is the default view.
  const [view, setView] = useState<"all" | "todo" | "done" | "past" | "attention">("all");
  const [working, setWorking] = useState<Record<string, "ai" | "list" | "bms" | "district">>({});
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
  const [platformsOn, setPlatformsOn] = useState<Record<AnyPlatformKey, boolean>>(
    Object.fromEntries(ALL_PLATFORMS.map(p => [p.key, true])) as Record<AnyPlatformKey, boolean>);
  const [district, setDistrict] = useState<DistrictStatus | null>(null);
  const [districtErr, setDistrictErr] = useState("");
  const [districtBusy, setDistrictBusy] = useState("");
  const [districtOtp, setDistrictOtp] = useState({ publisher: "", partner: "" });
  const [eventPicks, setEventPicks] = useState<Record<string, Partial<Record<AnyPlatformKey, boolean>>>>({});
  const [districtOpen, setDistrictOpen] = useState(false);
  const districtLoop = useRef(false);
  const mountedRef = useRef(true);
  const textsRef = useRef(texts);
  textsRef.current = texts;
  const stopRef = useRef(false);

  useEffect(() => {
    getListingSettings().then(r => {
      setPrices(r.settings.dayPrices ?? null);
      if (r.monitoring?.error) setNotice(`Monitoring needs attention: ${r.monitoring.error}. Use Check platform status.`);
    }).catch(e => setError(e.message));
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    districtAction("status").then(s => {
      if (!mountedRef.current) return;
      setDistrict(s);
      if (s.batch?.status === "running") void advanceDistrict(s.batch.id);
    }).catch(e => mountedRef.current && setDistrictErr(e?.message || "Could not load District status."));
    return () => { mountedRef.current = false; districtLoop.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { setEvents(null); setSelected({}); setMessages({}); setDriveInput(""); setDriveFolder(""); }, [month]);

  async function load(refreshDrive = false, preserveFeedback = false) {
    setStatusDetails([]);
    setBusy("load");
    if (!preserveFeedback) { setError(""); setNotice(""); setBatch(""); }
    try {
      const r = await previewListings(month, refreshDrive);
      if (!mountedRef.current) return;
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
  const setWork = (k: string, w: "" | "ai" | "list" | "bms" | "district") => setWorking(prev => {
    const next = { ...prev };
    if (w) next[k] = w; else delete next[k];
    return next;
  });

  /** Bounded sequential advance; one request at a time; stops on waiting_login / finish / unmount. */
  async function advanceDistrict(batchId: string) {
    if (districtLoop.current) return;
    districtLoop.current = true;
    try {
      for (let i = 0; i < DISTRICT_MAX_STEPS && mountedRef.current && districtLoop.current; i++) {
        const s = await districtAction("advance", { batchId });
        if (!mountedRef.current) return;
        setDistrict(s);
        if (s.batch?.status !== "running") break;
        await sleep(1500);
      }
    } catch (e: any) { if (mountedRef.current) setDistrictErr(e?.message || "District request failed."); }
    finally {
      districtLoop.current = false;
      if (mountedRef.current) {
        try {
          const r = await previewListings(month, false);
          if (mountedRef.current) setEvents(old => old?.map(e => ({
            ...e, record: r.events.find(n => keyOf(n) === keyOf(e))?.record || e.record,
          })) || old);
        } catch (e: any) { setDistrictErr(e.message || "Could not refresh District results."); }
      }
    }
  }
  async function districtRun(name: string, command: string, data: Record<string, unknown> = {}) {
    setDistrictBusy(name); setDistrictErr("");
    try { const s = await districtAction(command, data); if (mountedRef.current) setDistrict(s); return s; }
    catch (e: any) { if (mountedRef.current) setDistrictErr(e?.message || "District request failed."); return null; }
    finally { if (mountedRef.current) setDistrictBusy(""); }
  }
  async function verifyDistrict(kind: "publisher" | "partner") {
    const s = await districtRun(`verify-${kind}`, "verifyOtp", { kind, otp: districtOtp[kind] });
    setDistrictOtp(o => ({ ...o, [kind]: "" }));
    if (s?.batch?.status === "running") await advanceDistrict(s.batch.id);
    else if (s?.batch?.status === "waiting_login") {
      const n = await districtRun("advance", "advance", { batchId: s.batch.id });
      if (n?.batch?.status === "running") await advanceDistrict(n.batch.id);
    }
  }
  /** Same submit-only batch used by Publish selected, List this event and Retry District only. */
  async function submitDistrict(evs: ListingEvent[]): Promise<string> {
    if (!evs.length) return "";
    const cur = await districtAction("status").catch(() => district);
    if (cur) setDistrict(cur);
    if (districtActive(cur)) return "District batch already active - Resume it from the connection area.";
    const s = await districtAction("start", { events: evs.map(e => ({ eventId: e.eventId, date: e.date })), mode: "submit", approveVenue: true, useReference: true });
    setDistrict(s);
    if (s.batch?.status === "running") await advanceDistrict(s.batch.id);
    const st = await districtAction("status").then(x => { setDistrict(x); return x.batch?.status || ""; }).catch(() => "");
    return st === "waiting_login" ? "District waiting for a login code - verify it in the connection area to continue." : "District submission step finished - see the District row (review is not live).";
  }
  async function retryDistrictOne(e: ListingEvent) {
    const k = keyOf(e);
    setBusy("one"); setWork(k, "district"); say(k, { kind: "info", text: "Submitting to District only. Other platforms will not be changed." });
    try { say(k, { kind: "info", text: await submitDistrict([e]) }); await load(); }
    catch (err: any) { say(k, { kind: "error", text: err.message }); }
    finally { setWork(k, ""); setBusy(""); }
  }
  /** Runs only the given platforms for one event; LIVE / under-review platforms are already filtered out. */
  async function runPicked(e: ListingEvent, picked: Partial<Record<AnyPlatformKey, boolean>>) {
    const k = keyOf(e);
    const run = platformsToRun(e, picked);
    if (e.date === "2026-12-31" && !window.confirm("NYE · Check venue capacity before submitting. 200 ladies ₹1,500, 200 stags ₹3,000 and 200 couples ₹5,000 = 800 guests per supported platform. Eventbrite, SkillBox and SortMyScene require manual paid listing. Proceed?")) return;
    if (!run.existing.length && !run.district) { say(k, { kind: "info", text: "Nothing to send: picked platforms are already live or under review." }); return; }
    setBusy("one");
    try {
      if (run.existing.length) await processOne(e, undefined, run.existing);
      if (run.district) { setWork(k, "district"); const m = await submitDistrict([e]); say(k, { kind: "info", text: m }); await load(false, true); }
    } catch (err: any) { say(k, { kind: "error", text: err.message }); } finally { setWork(k, ""); setBusy(""); }
  }
  async function resumeDistrict() {
    if (!district?.batch) return;
    const s = await districtRun("advance", "advance", { batchId: district.batch.id });
    if (s?.batch?.status === "running") await advanceDistrict(s.batch.id);
    await load(false, true);
  }

  async function savePrices() {
    setBusy("prices"); setError(""); setNotice("");
    try {
      if (!prices) return;
      const r = await saveListingSettings({ dayPrices: prices });
      setPrices(r.settings.dayPrices ?? prices);
      setNotice("Default ticket prices saved. Existing listings were not changed.");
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
  async function processOne(e: ListingEvent, onlyPlatform?: "bookmyshow", only?: PlatformKey[]): Promise<boolean> {
    const k = keyOf(e);
    if (!hasText(textsRef.current[k])) {
      say(k, { kind: "info", text: "Writing the text…" });
      if (!(await writeAi(e))) return false;
    } else if (!(await saveText(e))) return false;
    setWork(k, onlyPlatform ? "bms" : "list");
    say(k, { kind: "info", text: onlyPlatform ? "Retrying BookMyShow only… Other platforms will not be changed." : "Listing on platforms that still need submission… (1–2 min)" });
    try {
      const r = await listEventEverywhere(e.eventId, e.date, onlyPlatform, only);
      patchEvent(k, { record: r.record });
      if (r.record.platforms.bookmyshow?.state === "needs_otp") setNeedsOtp(true);
      const failed = PLATFORMS.filter(p => (onlyPlatform ? p.key === onlyPlatform : !only || only.includes(p.key)) && !isDone(r.record.platforms[p.key]));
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
  const pickable = shown.filter(e => !e.past && ALL_PLATFORMS.some(p => !isDone(e.record?.platforms[p.key])));
  const chosen = pickable.filter(e => selected[keyOf(e)]);
  const noText = chosen.filter(e => !hasText(texts[keyOf(e)]));
  const allOn = pickable.length > 0 && pickable.every(e => selected[keyOf(e)]);
  const anyWorking = Object.keys(working).length > 0;
  const running = busy !== "" || anyWorking || districtBusy !== "";
  const existingOn = selectedExisting(platformsOn);
  const districtOn = platformsOn.district;
  const dActive = districtActive(district);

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
    if (!chosen.length || (!existingOn.length && !districtOn)) return;
    if (districtOn && dActive) { setError("A District batch is already active. Resume or check it before starting another."); return; }
    const names = [...PLATFORMS.filter(p => platformsOn[p.key]).map(p => p.label), ...(districtOn ? ["District"] : [])];
    const runs = chosen.map(e => ({ e, run: platformsToRun(e, platformsOn) }));
    const existingJobs = runs.filter(x => x.run.existing.length);
    const districtJobs = runs.filter(x => x.run.district).map(x => x.e);
    const skipped = runs.filter(x => !x.run.existing.length && !x.run.district).length;
    if (!existingJobs.length && !districtJobs.length) { setNotice("Nothing to send: every selected platform is already live or under review for these events."); return; }
    const ok = await metaConfirm({
      title: `Publish ${chosen.length} event${chosen.length > 1 ? "s" : ""}?`,
      lines: [
        ...(chosen.some(e => e.date === "2026-12-31") ? ["NYE: 200 ladies ₹1,500, 200 stags ₹3,000, 200 couples ₹5,000 per platform. Allow 800 guests per platform plus website capacity. Confirm capacity before submission. Eventbrite, SkillBox and SortMyScene need manual paid setup."] : []),
        `Platforms: ${names.join(", ")}. LIVE and under-review platforms are skipped; their IDs and statuses are kept.`,
        ...(existingJobs.length ? [`${existingJobs.length} event(s) go to ${PLATFORMS.filter(p => platformsOn[p.key]).map(p => p.label).join(", ") || "-"}.`] : []),
        ...(districtJobs.length ? [`${districtJobs.length} event(s) go to District.`] : []),
        ...(skipped ? [`${skipped} event(s) have nothing to send and are skipped.`] : []),
        ...(districtOn ? ["District: submits each event and approves only matching HOD venue requests. District decides when it goes live. Login codes may be required."] : []),
        ...(noText.length ? [`${noText.length} event(s) have no text yet - AI writes it first using your template.`] : []),
        `Keep this page open.`,
      ],
      okLabel: "Publish", tone: "publish",
    });
    if (!ok) return;
    setBusy("batch"); setError(""); setNotice("");
    let summary = "";
    if (existingJobs.length) {
      const only = new Map(existingJobs.map(x => [keyOf(x.e), x.run.existing]));
      const r = await pool(existingJobs.map(x => x.e), e => processOne(e, undefined, only.get(keyOf(e))), "Publishing");
      summary = `${r.ok} done${r.bad ? `, ${r.bad} need attention` : ""}${r.stopped ? " · stopped early" : ""}.`;
    }
    if (districtJobs.length && !stopRef.current) {
      setBatch(`District: submitting ${districtJobs.length} event${districtJobs.length === 1 ? "" : "s"} one at a time…`);
      try { summary += " " + await submitDistrict(districtJobs); }
      catch (err: any) { setDistrictErr(err.message); summary += " District could not start."; }
    }
    setBatch(`Finished: ${summary.trim()}`);
    try {
      const s = await sendListingSummary(month);
      setNotice(summaryText(s));
    } catch (err: any) { setError(`WhatsApp summary failed: ${err.message}`); }
    setBusy("");
    await load(false, true);
  }

  async function summaryOnly() {
    setBusy("notify"); setError(""); setNotice("");
    try {
      const s = await sendListingSummary(month);
      setNotice(summaryText(s));
    } catch (err: any) { setError(err.message); } finally { setBusy(""); }
  }
  async function checkStatus(event?: ListingEvent) {
    setBusy("status"); setError("");
    try {
      const r = await checkListingStatus(month, event?.eventId, event?.date);
      await load(); setMessages({});
      setNotice(`Status check only — no publish requests sent. BookMyShow: ${r.bms.live || 0} confirmed live, ${r.bms.pending || 0} not confirmed live, ${r.bms.needsAttention || 0} need attention. HighApe: ${r.highape?.error || `${r.highape?.checked || 0} checked; successful submissions count LIVE in POS, irrespective of public review`}. District: ${r.district ? `${r.district.checked} refreshed${r.district.failed ? `, ${r.district.failed} failed` : ""}${r.district.error ? ` (${r.district.error})` : ""}` : "not checked"}.`);
      if (r.district?.error) setDistrictErr(`District status refresh: ${r.district.error}`);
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
          Lists on <b>HighApe · SortMyScene · BookMyShow · Eventbrite · SkillBox · District</b>.
          Guestlist platforms use cover payable at the venue; BookMyShow uses its ticket prices and District uses paid cover tickets.
          Set the month's artwork folder below; Meta Ads shares this setting.
        </p>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label>
            <span style={fieldLabel}>Month</span>
            <input type="month" value={month} onChange={e => setMonth(e.target.value)} style={input} disabled={running} />
          </label>
          <button style={button(C.yellow)} onClick={() => load(false)} disabled={running}>{busy === "load" ? "Loading…" : "Show events"}</button>
          {events && <button style={button("#fff", "sm")} onClick={() => load(true)} disabled={running}>↻ Re-check Drive</button>}
          {events && <button style={button("#fff", "sm")} onClick={() => checkStatus()} disabled={running}>{busy === "status" ? "Refreshing status…" : "Refresh platform status"}</button>}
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
        {events && !driveFolder && <p style={{ color: C.amber, fontWeight: 800, fontSize: 13 }}>31 Dec and 1–3 Jan have dedicated artwork. For other dates, paste the month’s Drive folder above.</p>}
        {events && driveFolder && <p style={{ fontSize: 13 }}>
          Artwork source: <a href={driveFolder} target="_blank" rel="noopener noreferrer">Open the configured Drive folder</a>.
          {scannedAt && <> Checked: {new Date(scannedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST.</>}
          {" "}Show events rechecks Drive automatically. Change the folder above if needed.
        </p>}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12, marginBottom: 18 }}>
        <div data-testid="bms-connection" style={{ ...card, padding: 12, marginBottom: 0, display: "grid", gap: 8, fontSize: 13, alignContent: "start" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <b>BookMyShow</b>
            <span data-testid="status-bms-connection" style={{ fontWeight: 800, color: needsOtp ? C.red : "#1F7A3A" }}>{needsOtp ? "Code needed" : "Connected"}</span>
          </div>
          {needsOtp && <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <input aria-label="BookMyShow verification code" data-testid="input-otp-bms" type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={8}
              placeholder="Code" style={{ ...input, width: 110 }} value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, ""))} />
            <button style={button(C.yellow, "sm")} data-testid="button-verify-bms" disabled={running || otp.length < 4} onClick={async () => {
              setBusy("otp"); setError("");
              try { await verifyBmsOtp(otp); setNeedsOtp(false); setAuthStatus("Verified. Retry BookMyShow listings."); }
              catch (e: any) { setError(e.message); } finally { setOtp(""); setBusy(""); }
            }}>Verify</button>
            <button style={button("#fff", "sm")} data-testid="button-reset-bms" disabled={running} onClick={async () => {
              setBusy("reset"); try { await resetBmsAuth(); setNeedsOtp(false); setAuthStatus("Reset. Retry one BookMyShow event."); }
              catch (e: any) { setError(e.message); } finally { setBusy(""); }
            }}>Reset login</button>
          </div>}
          <div><button style={button("#fff", "sm")} data-testid="button-retry-bms-all" disabled={running || !events} onClick={async () => {
            const failed = (events || []).filter(e => !e.past && ["failed", "needs_otp"].includes(e.record?.platforms.bookmyshow?.state || ""));
            setBusy("bms"); try { for (const e of failed) {
              await processOne(e, "bookmyshow");
              if ((await getBmsAuthStatus()).pending) { setNeedsOtp(true); setAuthStatus("Enter the BookMyShow code to continue."); break; }
            } } catch (e: any) { setError(e.message); } finally { setBusy(""); }
          }}>Retry failed BookMyShow</button></div>
          {authStatus && <small>{authStatus}</small>}
        </div>

        <div data-testid="district-connection" style={{ ...card, padding: 12, marginBottom: 0, display: "grid", gap: 8, fontSize: 13, alignContent: "start" }}>
          {(() => {
            const needs = (k: "publisher" | "partner") => !!district && (!district[k].verified || district[k].reconnectRequired || district[k].expired);
            const anyNeeds = needs("publisher") || needs("partner");
            const open = districtOpen || anyNeeds;
            return <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <b>District</b>
                <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                  <span data-testid="status-district-connection" style={{ fontWeight: 800, color: !district ? "#444" : anyNeeds ? C.red : "#1F7A3A" }}>
                    {!district ? (districtErr ? "Unavailable" : "Loading…") : anyNeeds ? "Code needed" : "Connected"}</span>
                  {district && !anyNeeds && <button type="button" style={button("#fff", "sm")} data-testid="button-district-details" aria-expanded={districtOpen}
                    onClick={() => setDistrictOpen(o => !o)}>{districtOpen ? "Hide" : "Details"}</button>}
                </span>
              </div>
              {district && open && (["publisher", "partner"] as const).map(kind => {
                const a = district[kind];
                const numeric = kind === "publisher";
                const v = districtOtp[kind];
                const valid = numeric ? /^\d{6}$/.test(v) : /^[a-z0-9]{6}$/i.test(v);
                return <div key={kind} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <span style={{ width: 70, fontWeight: 700, textTransform: "capitalize" }}>{kind}</span>
                  <span data-testid={`status-district-${kind}`} style={{ flex: "1 1 90px" }}>{a.reconnectRequired ? "Reconnect needed" : a.verified ? "Verified" : a.expired ? "Expired" : a.pending ? "Code requested" : "Not verified"}</span>
                  <button style={button("#fff", "sm")} disabled={running} data-testid={`button-request-${kind}`}
                    onClick={() => districtRun(`otp-${kind}`, "requestOtp", { kind })}>{districtBusy === `otp-${kind}` ? "Requesting…" : a.verified ? "Reconnect" : "Request code"}</button>
                  {a.pending && !a.verified && <>
                    <input aria-label={`District ${kind} code`} data-testid={`input-otp-${kind}`} autoComplete="one-time-code" maxLength={6}
                      inputMode={numeric ? "numeric" : "text"} style={{ ...input, width: 100 }} value={v}
                      onChange={e => { const x = numeric ? e.target.value.replace(/\D/g, "") : e.target.value.replace(/[^a-z0-9]/gi, ""); setDistrictOtp(o => ({ ...o, [kind]: x.slice(0, 6) })); }} />
                    <button style={button(C.yellow, "sm")} disabled={running || !valid} data-testid={`button-verify-${kind}`} onClick={() => verifyDistrict(kind)}>Verify</button>
                  </>}
                  {a.pending && a.alertSent === false && <small style={{ width: "100%" }}>Check HOD email for the code.</small>}
                </div>;
              })}
              {district?.batch && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                {dActive && <button style={button("#fff", "sm")} disabled={running} data-testid="button-district-resume" onClick={resumeDistrict}>{districtBusy === "advance" ? "Resuming…" : "Resume"}</button>}
              </div>}
              {districtErr && <span role="alert" style={{ color: C.red, fontWeight: 700 }}>{districtErr}</span>}
            </>;
          })()}
        </div>
      </div>
      <p style={{ margin: "-8px 0 14px", fontSize: 12 }}>Manager WhatsApp summary: automatic when every event has all links, HighApe is submitted, and the other five platforms are live.</p>

      <div style={{ border: "2px solid #000", borderRadius: 10, background: C.cream, overflow: "hidden", marginBottom: 18, boxShadow: shadow(4) }}>
        <button type="button" aria-expanded={pricesOpen} onClick={() => setPricesOpen(o => !o)}
          style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", background: "transparent", border: 0, cursor: "pointer", textAlign: "left", color: "#000" }}>
          <span style={{ fontSize: 18 }}>🎟</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: "block", fontWeight: 900, fontSize: 14 }}>DEFAULT TICKET PRICES — ALL PLATFORMS</span>
            {prices && <span style={{ display: "block", fontSize: 13 }}>
              {DAY_KEYS.map(d => `${d.slice(0, 3).replace(/^./, c => c.toUpperCase())} ₹${prices[d]?.stag ?? 0}/₹${prices[d]?.couple ?? 0}`).join(" · ")}
            </span>}
          </span>
          <span style={{ ...button("#fff", "sm"), boxShadow: shadow(2) }}>{pricesOpen ? "Hide ▲" : "Edit ▼"}</span>
        </button>
        {pricesOpen && prices && (
          <div style={{ padding: "0 16px 16px", display: "grid", gap: 8 }}>
            <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>
              Stag / Couple prices per weekday, shared by every platform for new listings. Saving only changes future submissions — events already listed keep their current prices on each platform.
            </p>
            {DAY_KEYS.map(g => [g, g.replace(/^./, c => c.toUpperCase())] as const).map(([g, label]) => (
              <div key={g} style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                <b style={{ width: 90, fontSize: 13, paddingBottom: 10 }}>{label}</b>
                {(["stag", "couple"] as const).map(k => (
                  <label key={k}>
                    <span style={fieldLabel}>{k} ₹</span>
                    <input type="number" min={0} step={1} value={prices[g]?.[k] ?? 0} style={{ ...input, width: 110 }} data-testid={`input-price-${g}-${k}`}
                      onChange={e => {
                        const v = Math.max(0, Math.floor(Number(e.target.value) || 0));
                        setPrices(p => (p ? { ...p, [g]: { ...(p[g] ?? { stag: 0, couple: 0 }), [k]: v } } : p));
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
            <Stat bg={C.mint} label="Live on all 6" value={String(listedAll)} active={view === "done"} onClick={() => setView("done")} />
            <Stat bg={C.blue} label="Past events" value={String((events || []).filter(e => e.past).length)} active={view === "past"} onClick={() => setView("past")} />
          </div>
          {pickable.length > 0 && view !== "done" && view !== "past" && (
            <div style={{ marginBottom: 18, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <label style={{ ...button("#fff"), cursor: "pointer" }}>
                <input type="checkbox" checked={allOn} disabled={running} style={{ width: 18, height: 18, accentColor: "#000" }}
                  onChange={ev => setSelected(prev => ({ ...prev, ...Object.fromEntries(pickable.map(e => [keyOf(e), ev.target.checked])) }))} />
                Select all
              </label>
              <span style={{ fontSize: 12, fontWeight: 800 }}>Publish on:</span>
              {ALL_PLATFORMS.map(p => <label key={p.key} style={{ fontSize: 13, display: "inline-flex", gap: 4, alignItems: "center" }}>
                <input type="checkbox" data-testid={`checkbox-platform-${p.key}`} checked={platformsOn[p.key]} disabled={running}
                  onChange={ev => setPlatformsOn(prev => ({ ...prev, [p.key]: ev.target.checked }))} />{p.label}</label>)}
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
                onList={() => runPicked(e, platformsOn)}
                picks={eventPicks[k]}
                onPick={(p, v) => setEventPicks(prev => ({ ...prev, [k]: { ...prev[k], [p]: v } }))}
                onRetrySelected={() => runPicked(e, eventPicks[k] || {})}
                onRetryDistrict={dActive || !districtNeedsRetry(e) ? undefined : () => retryDistrictOne(e)}
                onRetryBms={async () => { setBusy("one"); try { await processOne(e, "bookmyshow"); } finally { setBusy(""); } }} />
            );
          })}
          {pickable.length > 0 && view !== "done" && view !== "past" && (
            <div data-testid="bar-publish" style={{ ...box(C.yellow, 3), padding: "8px 12px", marginBottom: 0, position: "sticky", bottom: 8, zIndex: 5 }}>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
                <div style={{ fontSize: 13, fontWeight: 800, minWidth: 0, flex: "1 1 220px" }}>
                  <span data-testid="text-selected-count">{chosen.length} event{chosen.length === 1 ? "" : "s"}</span>
                  {" on "}
                  <span data-testid="text-selected-platforms">{ALL_PLATFORMS.filter(p => platformsOn[p.key]).map(p => p.label).join(", ") || "no platform"}</span>
                  {noText.length > 0 && <span style={{ color: C.amber }}> · {noText.length} need text</span>}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {noText.length > 0 && (
                    <button type="button" style={button(C.blue, "sm")} disabled={running} onClick={writeSelected}>Write text ({noText.length})</button>
                  )}
                  <button type="button" style={button(C.green, "sm")} disabled={running || !chosen.length || (!existingOn.length && !districtOn) || (districtOn && dActive)}
                    onClick={publishSelected} data-testid="button-publish-selected">Publish selected ({chosen.length})</button>
                  {busy === "batch" && (
                    <button type="button" style={button("#fff", "sm")} onClick={() => { stopRef.current = true; setBatch(b => b + " Stopping after the current ones…"); }}>Stop</button>
                  )}
                </div>
              </div>
              {batch && <div style={{ marginTop: 4, fontWeight: 700, fontSize: 12 }}>{batch}</div>}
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
