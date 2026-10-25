import { useEffect, useState } from "react";
import {
  PLATFORMS, generateListingText, getListingSettings, isDone, listEventEverywhere, previewListings,
  saveListingSettings, saveListingText, sendListingSummary,
  type BmsGroup, type BmsPrices, type ListingEvent, type PlatformResult,
} from "@/lib/event-listing";
import { C, box, button, chip, fieldLabel, input, sectionTitle } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";

// Boss-only listing bot: pick a month → check/edit the AI text per event →
// "List on all platforms". The server lists each event on HighApe,
// SortMyScene, BookMyShow and Eventbrite (skipping any that already have it)
// and WhatsApps one summary with the links.

const card = box();
const IMAGE_LABEL: Record<string, string> = {
  square: "1 1", highape: "HIGHAPE", bmsH: "BMS H", bmsV: "BMS V", instaPost: "INSTA POST", instaStory: "INSTA STORY",
};
const STATE: Record<string, { label: string; bg: string }> = {
  live: { label: "LIVE", bg: C.mint },
  listed: { label: "SUBMITTED (HighApe review)", bg: C.mint },
  review: { label: "WAITING FOR BMS APPROVAL", bg: C.cream },
  existing: { label: "ALREADY LISTED", bg: C.sky },
  failed: { label: "FAILED", bg: "#FFC2C2" },
  needs_otp: { label: "NEEDS OTP", bg: "#FFC2C2" },
  rejected: { label: "BMS ASKED FOR CHANGES", bg: "#FFC2C2" },
};

function thisMonth() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 7);
}

function prettyDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

function StatusChip({ r }: { r?: PlatformResult }) {
  if (!r) return <span style={chip("#fff")}>NOT LISTED</span>;
  const s = STATE[r.state] || { label: r.state.toUpperCase(), bg: "#fff" };
  return (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <span style={chip(s.bg)}>{s.label}</span>
      {r.url && <a href={r.url} target="_blank" rel="noreferrer" style={{ fontWeight: 800, fontSize: 12, color: "#000" }}>open ↗</a>}
      {r.error && <span style={{ fontSize: 12, color: C.red, fontWeight: 700 }}>{r.error}</span>}
    </span>
  );
}

type Text = { title: string; description: string; dirty: boolean };

export default function EventListings() {
  const [month, setMonth] = useState(thisMonth());
  const [prices, setPrices] = useState<BmsPrices | null>(null);
  const [events, setEvents] = useState<ListingEvent[] | null>(null);
  const [texts, setTexts] = useState<Record<string, Text>>({});
  const [busy, setBusy] = useState<string>("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [driveFolder, setDriveFolder] = useState("");

  const key = (e: { eventId: string; date: string }) => `${e.date}_${e.eventId}`;

  useEffect(() => {
    getListingSettings().then(r => setPrices(r.settings.bmsPrices)).catch(e => setError(e.message));
  }, []);

  async function load(refreshDrive = false) {
    setBusy("load"); setError(""); setNotice("");
    try {
      const r = await previewListings(month, refreshDrive);
      setEvents(r.events);
      setDriveFolder(r.driveFolder);
      setTexts(Object.fromEntries(r.events.map(e => [key(e), {
        title: e.draft?.title ?? "", description: e.draft?.description ?? "", dirty: false,
      }])));
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  useEffect(() => { setEvents(null); }, [month]);

  const patchText = (k: string, p: Partial<Text>) => setTexts(t => ({ ...t, [k]: { ...t[k], ...p } }));
  const patchEvent = (k: string, p: Partial<ListingEvent>) =>
    setEvents(list => (list ? list.map(e => (key(e) === k ? { ...e, ...p } : e)) : list));

  async function savePrices() {
    setBusy("prices"); setError(""); setNotice("");
    try {
      if (!prices) return;
      const r = await saveListingSettings({ bmsPrices: prices });
      setPrices(r.settings.bmsPrices);
      setNotice("BookMyShow prices saved.");
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function generate(e: ListingEvent) {
    const k = key(e);
    setBusy("gen:" + k); setError("");
    try {
      const r = await generateListingText(e.eventId, e.date);
      patchText(k, { title: r.draft.title, description: r.draft.description, dirty: false });
      patchEvent(k, { draft: r.draft });
      if (r.draft.by !== "ai") setNotice("AI was busy, so a standard text was used. Please edit it.");
    } catch (err: any) { setError(err.message); } finally { setBusy(""); }
  }

  async function saveText(e: ListingEvent): Promise<boolean> {
    const k = key(e);
    const t = texts[k];
    if (!t) return false;
    if (!t.dirty && e.draft) return true;
    try {
      const r = await saveListingText(e.eventId, e.date, t.title, t.description);
      patchText(k, { dirty: false });
      patchEvent(k, { draft: r.draft });
      return true;
    } catch (err: any) { setError(`${e.title}: ${err.message}`); return false; }
  }

  async function listOne(e: ListingEvent): Promise<boolean> {
    const k = key(e);
    if (!(await saveText(e))) return false;
    setBusy("list:" + k);
    try {
      const r = await listEventEverywhere(e.eventId, e.date);
      patchEvent(k, { record: r.record });
      return true;
    } catch (err: any) { setError(`${e.title}: ${err.message}`); return false; }
  }

  const pending = (events || []).filter(e => !e.past && !PLATFORMS.every(p => isDone(e.record?.platforms[p.key])));

  async function listAll() {
    const ready = pending.filter(e => (texts[key(e)]?.description || "").trim().length >= 40);
    const noText = pending.length - ready.length;
    if (!ready.length) { setError("Write or generate the description for at least one event first."); return; }
    const ok = await metaConfirm({
      title: `List ${ready.length} event${ready.length > 1 ? "s" : ""} on all platforms?`,
      lines: [
        "HighApe, SortMyScene, BookMyShow and Eventbrite. Platforms that already have the event are skipped.",
        "Each event takes about 1–2 minutes. Keep this page open.",
        ...(noText ? [`${noText} event(s) without a description will be skipped.`] : []),
      ],
      okLabel: "List now", tone: "publish",
    });
    if (!ok) return;
    setError(""); setNotice("");
    let done = 0;
    for (const e of ready) {
      setProgress(`Listing ${done + 1} of ${ready.length}: ${e.title}…`);
      await listOne(e);
      done++;
    }
    setProgress("Sending the WhatsApp summary…");
    try {
      const s = await sendListingSummary(month);
      setNotice(s.sent ? "Done. Summary sent on WhatsApp." :
        s.reason === "whatsapp_window_closed"
          ? "Done. WhatsApp summary not delivered: send any message to the HOD WhatsApp number first, then press Send summary."
          : "Done. The WhatsApp summary could not be sent; the results are shown below.");
    } catch (err: any) { setError(err.message); }
    setProgress(""); setBusy("");
  }

  async function summaryOnly() {
    setBusy("notify"); setError(""); setNotice("");
    try {
      const s = await sendListingSummary(month);
      setNotice(s.sent ? "Summary sent on WhatsApp." : s.reason === "nothing_listed" ? "Nothing listed this month yet." : "WhatsApp summary could not be sent.");
    } catch (err: any) { setError(err.message); } finally { setBusy(""); }
  }

  const running = busy !== "" || progress !== "";

  return (
    <div>
      <div style={card}>
        <h2 style={sectionTitle}>📝 List events on HighApe · SortMyScene · BookMyShow · Eventbrite</h2>
        <p style={{ margin: "6px 0 12px", fontSize: 13, fontWeight: 600 }}>
          All tickets are free guestlist (Stag / Couple / Ladies, 100 each, 8 PM–1 AM) with
          <b> COVER CHARGES APPLICABLE AT VENUE</b> on every listing. Images come from the month's Drive folder
          (set on the Meta Ads tab).
        </p>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label>
            <span style={fieldLabel}>Month</span>
            <input type="month" value={month} onChange={e => setMonth(e.target.value)} style={input} disabled={running} />
          </label>
          <button style={button(C.yellow)} onClick={() => load(false)} disabled={running}>{busy === "load" ? "Loading…" : "Show events"}</button>
          {events && <button style={button("#fff", "sm")} onClick={() => load(true)} disabled={running}>Re-check Drive</button>}
        </div>
        {events && !driveFolder && <p style={{ color: C.amber, fontWeight: 800, fontSize: 13 }}>No Drive folder is set for this month (Meta Ads tab), so no images can be used.</p>}
      </div>

      <div style={box(C.cream)}>
        <h3 style={{ ...sectionTitle, fontSize: 16 }}>BookMyShow ticket prices</h3>
        <p style={{ margin: "4px 0 10px", fontSize: 13, fontWeight: 600 }}>
          BookMyShow does not accept free tickets, so it sells Stag and Couple at these prices (above ₹100).
          Ladies are not listed there. Set everything to 0 to skip BookMyShow.
        </p>
        {prices && (
          <div style={{ display: "grid", gap: 8 }}>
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
      {progress && <div style={box(C.sky, 3)}><b>⏳ {progress}</b></div>}

      {events && (
        <div style={{ ...box(C.pink), display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <b style={{ flex: 1, minWidth: 200 }}>{events.length} event(s) · {pending.length} still to list</b>
          <button style={button(C.green, "lg")} onClick={listAll} disabled={running || !pending.length}>🚀 List on all platforms</button>
          <button style={button("#fff", "sm")} onClick={summaryOnly} disabled={running}>Send WhatsApp summary</button>
        </div>
      )}

      {events?.length === 0 && <div style={card}><b>No published events in this month.</b></div>}

      {events?.map(e => {
        const k = key(e);
        const t = texts[k] || { title: "", description: "", dirty: false };
        const missing = PLATFORMS.filter(p => e.missing[p.key] && !isDone(e.record?.platforms[p.key]));
        return (
          <div key={k} style={{ ...card, opacity: e.past ? 0.6 : 1 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <div>
                <div style={{ fontWeight: 900, fontSize: 13 }}>{prettyDate(e.date)}{e.past ? " · past" : ""}</div>
                <div style={{ fontWeight: 900, fontSize: 18 }}>{e.title}{e.dj ? ` — ${e.dj}` : ""}</div>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "flex-start" }}>
                {Object.keys(IMAGE_LABEL).map(s => (
                  <span key={s} title={e.images[s] || "missing"} style={chip(e.images[s] ? C.mint : "#eee")}>{e.images[s] ? "✓" : "✗"} {IMAGE_LABEL[s]}</span>
                ))}
              </div>
            </div>

            {missing.length > 0 && (
              <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 12, color: C.amber, fontWeight: 700 }}>
                {missing.map(p => <li key={p.key}>{p.label}: {e.missing[p.key]}</li>)}
              </ul>
            )}

            {!e.past && (
              <div style={{ marginTop: 12 }}>
                <label style={{ display: "block", marginBottom: 8 }}>
                  <span style={fieldLabel}>Listing title</span>
                  <input value={t.title} maxLength={90} style={{ ...input, width: "100%" }}
                    onChange={ev => patchText(k, { title: ev.target.value, dirty: true })} placeholder="Press ✨ Write with AI" />
                </label>
                <label style={{ display: "block" }}>
                  <span style={fieldLabel}>Description (cover-charge line, date, time and venue are added automatically)</span>
                  <textarea value={t.description} rows={7} style={{ ...input, width: "100%", fontWeight: 500, lineHeight: 1.45 }}
                    onChange={ev => patchText(k, { description: ev.target.value, dirty: true })} />
                </label>
                <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                  <button style={button(C.blue, "sm")} onClick={() => generate(e)} disabled={running}>
                    {busy === "gen:" + k ? "Writing…" : t.description ? "✨ Rewrite with AI" : "✨ Write with AI"}
                  </button>
                  {t.dirty && <button style={button(C.yellow, "sm")} onClick={async () => { setBusy("save:" + k); await saveText(e); setBusy(""); }} disabled={running}>Save text</button>}
                  <button style={button(C.green, "sm")} disabled={running || t.description.trim().length < 40 || PLATFORMS.every(p => isDone(e.record?.platforms[p.key]))}
                    onClick={async () => { setError(""); await listOne(e); setBusy(""); }}>
                    {busy === "list:" + k ? "Listing… (1–2 min)" : "List this event"}
                  </button>
                </div>
              </div>
            )}

            <div style={{ marginTop: 12, display: "grid", gap: 6 }}>
              {PLATFORMS.map(p => (
                <div key={p.key} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <b style={{ width: 110, fontSize: 13 }}>{p.label}</b>
                  <StatusChip r={e.record?.platforms[p.key]} />
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
