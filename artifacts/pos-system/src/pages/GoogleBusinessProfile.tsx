import { useEffect, useRef, useState } from "react";
import { gbpRequest, type GbpStatus } from "@/lib/google-business";
import { C, box, button, chip, fieldLabel, input } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import { AutomationControls, ReviewSettings, retryRow, useGbpAutomation } from "./GoogleAutomationPanel";
import { CategoryCard, CheckRow, ErrorBox, FolderField, LocationRow, VideoSourceCard, when } from "./gbp-parts";
import { Block, CategoryBody } from "./gbp-dashboard";
import { automationStatus } from "@/lib/gbp-automation";

// Boss-only Google Business Profile page. Reads only: connect, pick location,
// link Drive folders, scan folder status. No posting or replies happen here.

type Folders = { food: string; ambience: string; people: string };
const KEYS = ["people", "food", "ambience"] as const;
const TITLES: Record<(typeof KEYS)[number], string> = { people: "People", food: "Food", ambience: "Ambience" };
const EMPTY: Folders = { food: "", ambience: "", people: "" };
const istDay = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const istMonth = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7);
const note: React.CSSProperties = { margin: "6px 0 0", fontSize: 13, fontWeight: 600 };

export default function GoogleBusinessProfile({ onOpenListings }: { onOpenListings?: () => void } = {}) {
  const [st, setSt] = useState<GbpStatus | null>(null);
  const [folders, setFolders] = useState<Folders>(EMPTY);
  const [month, setMonth] = useState(istMonth());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [manage, setManage] = useState<boolean | null>(null);
  const [tech, setTech] = useState(false);
  const [day, setDay] = useState(istDay());
  const monthInit = useRef(false);
  const a = useGbpAutomation();

  function apply(s: GbpStatus) {
    setSt(s); setFolders({ ...EMPTY, ...s.settings.folders });
    // Keep the saved report's month across reloads (once).
    if (!monthInit.current) { monthInit.current = true; if (s.report?.month) setMonth(s.report.month); }
  }

  async function run(key: string, fn: () => Promise<GbpStatus>, ok?: string) {
    setBusy(key); setError(""); setNotice("");
    try { apply(await fn()); if (ok) setNotice(ok); }
    catch (e: any) { setError(e?.message || "Request failed."); }
    finally { setBusy(""); }
  }

  useEffect(() => { run("load", () => gbpRequest("status")); }, []);

  async function connect() {
    setError(""); setNotice("");
    const tab = window.open("about:blank", "_blank");
    setBusy("connect");
    try {
      const { url } = await gbpRequest<{ url: string }>("connect");
      if (tab) tab.location.href = url; else window.location.href = url;
      setNotice("Finish the Google sign-in in the new tab, then come back and press Reload status.");
    } catch (e: any) { tab?.close(); setError(e?.message || "Could not start Google sign-in."); }
    finally { setBusy(""); }
  }

  async function disconnect() {
    const ok = await metaConfirm({
      title: "Disconnect Google Business Profile?",
      lines: ["Removes ONLY the Google Business Profile connection.", "YouTube, Pinterest and Listings stay connected. Folder links are kept."],
      okLabel: "Disconnect", tone: "danger",
    });
    if (!ok) return;
    run("disc", () => gbpRequest("disconnect"), "Google Business Profile disconnected.");
  }

  const running = busy !== "";
  const conn = st?.connection;
  const connected = !!conn && !conn.broken;
  const savedFolders = st?.settings.folders;
  const dirty = !!savedFolders && KEYS.some(k => (savedFolders[k] || "") !== folders[k]);
  const sharedFolder = st?.sharedEventFolders?.[month] || "";
  const report = !dirty && st?.report && st.report.month === month ? st.report : null;
  const byKey = (k: string) => report?.checks.find(c => c.key === k);
  const manageOpen = manage ?? (!!st && (!connected || !st.location));
  const dash = a.st?.dashboard;
  const lim = a.st?.dailyLimits;
  const cat = (k: string) => dash?.categories.find(c => c.key === k);
  const pubSub = a.st ? `Publishing ${a.st.publishingEnabled ? "enabled" : "paused"}${a.st.busyUntil > Date.now() ? " · a session is processing" : ""}` : undefined;
  const autoReady = !!a.st?.available && !a.unavailable;
  const pubOn = a.st?.publishingEnabled;
  const days = Array.from(new Set((dash?.history || []).map(h => h.day))).sort().reverse();
  const hp = (k: string) => ({ catKey: k, day, enabled: k === "reviews" ? a.st?.reviewsEnabled : pubOn });
  const rowProps = { canRetry: a.busy === "" && autoReady, retryingId: a.busy.startsWith("retry:") ? a.busy.slice(6) : "", onRetry: (id: string) => retryRow(a, id) };
  const canCheck = connected && !!st?.location && !dirty;

  if (!st) return (
    <div style={{ width: "100%", background: C.paper }}>
      <ErrorBox error={error} />
      <div style={box()}>
        {busy === "load" ? <div style={{ height: 60, background: "#EEE", borderRadius: 8 }} aria-label="Loading" />
          : <button style={button(C.yellow)} onClick={() => run("load", () => gbpRequest("status"))}>Retry</button>}
      </div>
    </div>
  );

  const ready = connected && !!st.location;
  const connLabel = !conn ? { t: "Not connected", bg: C.cream } : conn.broken ? { t: "Connection broken", bg: "#FFC2C2" } : !st.location ? { t: "Connected, no profile chosen", bg: C.cream } : { t: "Connected", bg: C.mint };

  return (
    <div style={{ width: "100%", background: C.paper }}>
      <ErrorBox error={error} />
      {notice && <div style={box(C.mint, 2)} role="status"><b>{notice}</b></div>}

      <Block id="profile" title="Google profile" sub={st.location ? st.location.title : "No HOD profile selected"}
        right={<><span data-testid="status-connection" style={chip(connLabel.bg)}>{connLabel.t}</span>
          <button data-testid="button-manage-connection" style={button("#fff", "sm")} onClick={() => setManage(!manageOpen)} aria-expanded={manageOpen}>{manageOpen ? "Hide connection" : "Manage connection"}</button></>}>
        <div style={{ fontSize: 12.5, fontWeight: 700, opacity: 0.8 }}>
          {conn ? `Saved since ${when(conn.connectedAt)}` : "No saved Google login"}
          {" · "}{report ? `Folders last checked ${when(report.at)}` : "Folders not checked for this month"}
        </div>
      {manageOpen && (
        <div style={{ borderTop: "2px dashed #000", marginTop: 14, paddingTop: 12 }}>
          <b style={{ fontSize: 15 }}>Manage connection</b>
          {!st.setUp && <p style={{ ...note, fontWeight: 800, color: C.amber }}>The server is not set up for Google Business Profile yet: the Firebase OAuth secret bindings are missing. Connecting will fail until they are added.</p>}
          <p style={note}>{conn?.broken ? "Google revoked or expired the connection. Connect again." : connected ? "Signed in with the Google account that manages HOD." : "Sign in with the Google account that manages the HOD listing. Read-only access."}</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
            <button style={button(connected ? "#fff" : C.yellow, "sm")} onClick={connect} disabled={running}>{busy === "connect" ? "Opening..." : connected ? "Reconnect" : "Connect Google"}</button>
            <button style={button("#fff", "sm")} onClick={() => run("refresh", () => gbpRequest("status"), "Status reloaded.")} disabled={running}>{busy === "refresh" ? "Reloading..." : "Reload status"}</button>
            <button style={button(C.blue, "sm")} disabled={running || !connected} onClick={() => run("discover", () => gbpRequest("discover"), "Locations refreshed from Google.")}>{busy === "discover" ? "Looking up..." : "Find locations"}</button>
            {conn && <button style={button("#fff", "sm")} onClick={disconnect} disabled={running}>{busy === "disc" ? "Disconnecting..." : "Disconnect"}</button>}
          </div>
          <p style={{ ...note, fontSize: 12 }}>{st.locationsCheckedAt ? `Locations last looked up ${when(st.locationsCheckedAt)}.` : "Locations not looked up yet."}</p>
          {st.locationsCheckedAt && st.locations.length === 0 && <p style={{ ...note, fontWeight: 800 }}>No locations found for this Google login. Check that it is an owner or manager of the HOD profile.</p>}
          {st.locations.length > 0 && (
            <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
              {st.locations.map(l => <LocationRow key={l.name} l={l} selected={st.location?.name === l.name} disabled={running || !connected}
                busy={busy === "sel:" + l.name} onSelect={() => run("sel:" + l.name, () => gbpRequest("selectLocation", { name: l.name }), `Selected ${l.title}.`)} />)}
            </div>
          )}
          {conn && conn.scopes.length > 0 && <div style={{ fontSize: 11, fontWeight: 600, marginTop: 10, wordBreak: "break-all", opacity: 0.7 }}>Scopes: {conn.scopes.join(", ")}</div>}
        </div>
      )}
      </Block>

      <div style={{ ...box("#fff", 2), display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
        <p style={{ ...note, flex: 1, minWidth: 220, margin: 0 }}>Six categories below, each with its own results and status. Source links and settings sit folded inside each block.</p>
        <label>
          <span style={fieldLabel}>Folder check month (IST)</span>
          <input data-testid="input-check-month" type="month" value={month} disabled={running} onChange={e => setMonth(e.target.value || istMonth())} style={{ ...input, width: 170, fontSize: 14 }} />
        </label>
        <button data-testid="button-check-folders" style={button(C.green, "sm")} disabled={running || !canCheck} onClick={() => run("check", () => gbpRequest("check", { month }), "Folder status refreshed.")}>
          {busy === "check" ? "Checking..." : "Refresh folder status"}
        </button>
      </div>
      {dirty && (
        <div style={{ ...box(C.cream, 2), display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <b style={{ flex: 1, fontSize: 13 }}>Unsaved folder link changes. Folder status is hidden until saved.</b>
          <button data-testid="button-save-folders" style={button(C.yellow, "sm")} disabled={running}
            onClick={() => run("save", () => gbpRequest("saveFolders", { folders: { food: folders.food.trim(), ambience: folders.ambience.trim(), people: folders.people.trim() } }), "Folder links saved.")}>
            {busy === "save" ? "Saving..." : "Save folders"}
          </button>
          <button style={button("#fff", "sm")} disabled={running} onClick={() => setFolders({ ...EMPTY, ...savedFolders })}>Discard</button>
        </div>
      )}

      <AutomationControls a={a} ready={ready} month={month} />

      {a.st && !dash && a.st.lastError && (
        <div role="alert" data-testid="text-gbp-last-error" style={{ border: "2px solid #000", borderRadius: 10, background: "#FFC9C9", boxShadow: "4px 4px 0 #000", padding: "14px 18px", margin: "0 0 22px" }}>
          <div style={{ fontSize: 11, fontWeight: 900, textTransform: "uppercase", letterSpacing: 0.8 }}>No saved results · last automation error</div>
          <div style={{ fontSize: 17, fontWeight: 900, marginTop: 4, wordBreak: "break-word" }}>{a.st.lastError}</div>
          <div style={{ fontSize: 12, fontWeight: 700, marginTop: 4 }}>Refresh results only re-reads the saved summary; it never posts or retries.</div>
        </div>
      )}

      <div style={{ ...box("#fff", 2), display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
        <p style={{ ...note, flex: 1, minWidth: 220, margin: 0 }}>Results day (IST). Each category shows what the 8 AM and 6 PM sessions actually recorded. Last {dash?.history?.length ?? 0} sessions kept.</p>
        <label>
          <span style={fieldLabel}>Results day</span>
          <input data-testid="input-history-day" type="date" value={day} max={istDay()} onChange={e => setDay(e.target.value || istDay())} style={{ ...input, width: 170, fontSize: 14 }} />
        </label>
        {days.slice(0, 5).map(d => <button key={d} data-testid={`button-day-${d}`} style={button(d === day ? C.pink : "#fff", "sm")} onClick={() => setDay(d)}>{d.slice(5)}</button>)}
      </div>

      {KEYS.map((k, i) => (
        <Block key={k} id={k} index={`0${i + 1}`} title={TITLES[k]} sub={pubSub}>
          <CategoryBody cat={cat(k)} dash={dash} {...hp(k)} allowance={lim ? `Up to ${lim[k]} per day` : undefined} {...rowProps}>
            <CategoryCard title="Drive source" check={byKey(k)}>
              <FolderField value={folders[k]} saved={savedFolders?.[k] || ""} disabled={running} onChange={v => setFolders(f => ({ ...f, [k]: v }))} />
            </CategoryCard>
          </CategoryBody>
        </Block>
      ))}
      <Block id="videos" index="04" title="Videos" sub={pubSub}>
        <CategoryBody cat={cat("videos")} dash={dash} {...hp("videos")} allowance={lim ? `Up to ${lim.videos} per day` : undefined}
          context={a.st && <span style={chip(a.st.videoUsesYoutube ? C.paper : C.pink)}>{a.st.videoUsesYoutube ? "Source inherited from YouTube" : "Source override"}</span>} {...rowProps}>
          <VideoSourceCard st={a.st} disabled={running} onSaved={() => a.run("refresh", automationStatus, "Video source saved.")} />
        </CategoryBody>
      </Block>
      <Block id="events" index="05" title="Event posts" sub={pubSub}>
        <CategoryBody cat={cat("events")} dash={dash} {...hp("events")} allowance={`Posted ${a.st?.eventLeadDays ?? 4} days ahead`} {...rowProps}
          banner={dash?.eventCheck && (
            <div data-testid="text-event-check" style={{ border: "2px solid #000", borderRadius: 8, background: dash.eventCheck.scanComplete ? "#fff" : C.cream, padding: "10px 12px", marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.6, opacity: 0.7 }}>Event check {when(dash.eventCheck.at)}{dash.eventCheck.scanComplete ? "" : " · incomplete"}</div>
              <div style={{ fontSize: 15, fontWeight: 800, marginTop: 3, wordBreak: "break-word" }}>{dash.eventCheck.detail || (dash.eventCheck.dueCount == null ? "Due events not known." : `${dash.eventCheck.dueCount} events due.`)}</div>
            </div>)}>
          <CategoryCard title="Event artwork source" check={byKey("eventFolder")}>
            <div>
              <span style={fieldLabel}>Listings folder for {month}</span>
              <div style={{ fontSize: 12, fontWeight: 600 }}>{sharedFolder ? "Uses the shared event artwork folder set in Listings." : "No Listings folder set for this month."}</div>
              {sharedFolder && <div style={{ fontSize: 12, wordBreak: "break-all", marginTop: 6 }}>{sharedFolder}</div>}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                {sharedFolder && <a href={sharedFolder} target="_blank" rel="noreferrer" style={button("#fff", "sm")}>Open folder</a>}
                {onOpenListings && <button style={button(C.pink, "sm")} onClick={onOpenListings}>{sharedFolder ? "Change in Listings" : "Set in Listings"}</button>}
              </div>
            </div>
          </CategoryCard>
        </CategoryBody>
      </Block>
      <Block id="reviews" index="06" title="Reviews" sub={a.st ? `Replies ${a.st.reviewsEnabled ? "enabled" : "paused"}${a.st.busyUntil > Date.now() ? " · a session is processing" : ""} · all history, 8 AM and 6 PM IST` : undefined}>
        <CategoryBody cat={cat("reviews")} dash={dash} {...hp("reviews")} {...rowProps}
          context={dash?.reviewCheck && <span style={chip(dash.reviewCheck.complete ? C.mint : C.cream)}>
            {`Checked ${when(dash.reviewCheck.at)}: ${dash.reviewCheck.scanned} scanned, ${dash.reviewCheck.remaining == null ? "remaining not known" : `${dash.reviewCheck.remaining} unanswered`}${dash.reviewCheck.complete ? "" : ", check incomplete"}`}</span>}>
          <ReviewSettings a={a} ready={ready} />
        </CategoryBody>
      </Block>

      {report && (
        <Block id="tech" title="Technical report" sub={`Folder scan ${report.month}`} right={<button style={button("#fff", "sm")} aria-expanded={tech} onClick={() => setTech(t => !t)}>{tech ? "Hide" : "Show"}</button>}>{tech && <>
          <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 10px" }}>Run {when(report.at)}. File names only, no downloads or previews.</p>
          {report.checks.length === 0 && <b>No checks returned.</b>}
          <div style={{ display: "grid", gap: 8 }}>{report.checks.map(c => <CheckRow key={c.key} c={c} />)}</div>
        </>}</Block>
      )}
    </div>
  );
}
