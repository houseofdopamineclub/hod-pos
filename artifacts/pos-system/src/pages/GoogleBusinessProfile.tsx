import { useEffect, useRef, useState } from "react";
import { gbpRequest, type GbpStatus } from "@/lib/google-business";
import { C, box, button, chip, fieldLabel, input, sectionTitle } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";
import { CategoryCard, CheckRow, Collapsible, FolderField, LocationRow, when } from "./gbp-parts";

// Boss-only Google Business Profile page. Reads only: connect, pick location,
// link Drive folders, scan folder status. No posting or replies happen here.

type Folders = { food: string; ambience: string; people: string };
const KEYS = ["food", "ambience", "people"] as const;
const TITLES: Record<(typeof KEYS)[number], string> = { food: "Food", ambience: "Property / Ambience", people: "People" };
const EMPTY: Folders = { food: "", ambience: "", people: "" };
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
  const monthInit = useRef(false);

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
  const canCheck = connected && !!st?.location && !dirty;

  if (!st) return (
    <div style={{ maxWidth: 960 }}>
      {error && <div style={box("#FFC2C2", 3)} role="alert"><b style={{ wordBreak: "break-word" }}>{error}</b></div>}
      <div style={box()}>
        {busy === "load" ? <div style={{ height: 60, background: "#EEE", borderRadius: 8 }} aria-label="Loading" />
          : <button style={button(C.yellow)} onClick={() => run("load", () => gbpRequest("status"))}>Retry</button>}
      </div>
    </div>
  );

  const connLabel = !conn ? { t: "Not connected", bg: C.cream } : conn.broken ? { t: "Connection broken", bg: "#FFC2C2" } : !st.location ? { t: "Connected, no profile chosen", bg: C.cream } : { t: "Connected", bg: C.mint };

  return (
    <div style={{ maxWidth: 960 }}>
      {error && <div style={box("#FFC2C2", 3)} role="alert"><b style={{ wordBreak: "break-word" }}>{error}</b></div>}
      {notice && <div style={box(C.mint, 3)} role="status"><b>{notice}</b></div>}

      {/* Compact connection status. A stored connection is not proof of live health. */}
      <section style={{ ...box("#fff", 3), display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <span style={chip(connLabel.bg)}>{connLabel.t}</span>
        <div style={{ flex: 1, minWidth: 200, fontSize: 13, fontWeight: 700 }}>
          {st.location ? st.location.title : "No HOD profile selected"}
          <div style={{ fontSize: 12, fontWeight: 600, opacity: 0.75 }}>
            {conn ? `Saved since ${when(conn.connectedAt)}` : "No saved Google login"}
            {" · "}{report ? `Folders last checked ${when(report.at)}` : "Folders not checked for this month"}
          </div>
        </div>
        <button style={button("#fff", "sm")} onClick={() => setManage(!manageOpen)} aria-expanded={manageOpen}>{manageOpen ? "Hide connection" : "Manage connection"}</button>
      </section>

      {manageOpen && (
        <section style={box(C.sky, 2)}>
          <h2 style={{ ...sectionTitle, fontSize: 17 }}>Manage connection</h2>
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
        </section>
      )}

      <section style={box("#fff", 3)}>
        <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 14 }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <h2 style={sectionTitle}>Photo sources</h2>
            <p style={note}>Google Drive folders HOD photos come from. Status is a quick file scan, not a content review.</p>
          </div>
          <label>
            <span style={fieldLabel}>Month (IST)</span>
            <input type="month" value={month} disabled={running} onChange={e => setMonth(e.target.value || istMonth())} style={{ ...input, width: 170, fontSize: 14 }} />
          </label>
          <button style={button(C.green)} disabled={running || !canCheck} onClick={() => run("check", () => gbpRequest("check", { month }), "Folder status refreshed.")}>
            {busy === "check" ? "Checking..." : "Refresh folder status"}
          </button>
        </div>
        {(!connected || !st.location) && <p style={{ ...note, fontWeight: 800, marginBottom: 10 }}>Connect Google and choose the HOD profile under Manage connection to check folders.</p>}

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14 }}>
          {KEYS.map(k => (
            <CategoryCard key={k} title={TITLES[k]} check={byKey(k)}>
              <FolderField value={folders[k]} saved={savedFolders?.[k] || ""} disabled={running} onChange={v => setFolders(f => ({ ...f, [k]: v }))} />
            </CategoryCard>
          ))}
          <CategoryCard title="Google Event posts" check={byKey("eventFolder")}>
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
        </div>

        {dirty ? (
          <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 14, flexWrap: "wrap" }}>
            <button style={button(C.yellow)} disabled={running}
              onClick={() => run("save", () => gbpRequest("saveFolders", { folders: { food: folders.food.trim(), ambience: folders.ambience.trim(), people: folders.people.trim() } }), "Folder links saved.")}>
              {busy === "save" ? "Saving..." : "Save folders"}
            </button>
            <button style={button("#fff", "sm")} disabled={running} onClick={() => setFolders({ ...EMPTY, ...savedFolders })}>Discard</button>
            <span style={{ fontSize: 12, fontWeight: 800, color: C.amber }}>Unsaved changes. Folder status is hidden until saved.</span>
          </div>
        ) : null}
      </section>

      <section style={{ ...box(C.paper, 0), display: "grid", gap: 8 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <span style={chip("#fff")}>Photo/Event automation: Not enabled</span>
          <span style={chip("#fff")}>Review replies: Not enabled</span>
        </div>
        <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>Nothing is posted to Google and no reviews are answered from here yet. This page only reads the profile and your folders.</p>
      </section>

      {report && (
        <Collapsible title={`Technical report (${report.month})`} open={tech} onToggle={() => setTech(t => !t)}>
          <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 10px" }}>Run {when(report.at)}. File names only, no downloads or previews.</p>
          {report.checks.length === 0 && <b>No checks returned.</b>}
          <div style={{ display: "grid", gap: 8 }}>{report.checks.map(c => <CheckRow key={c.key} c={c} />)}</div>
        </Collapsible>
      )}
    </div>
  );
}
