import { useEffect, useState } from "react";
import { gbpRequest, type GbpCheck, type GbpLocation, type GbpStatus } from "@/lib/google-business";
import { C, box, button, chip, fieldLabel, input, sectionTitle } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";

// Boss-only, READ-ONLY Google Business Profile setup. No posting, replies or
// scheduling here: connect -> discover locations -> pick HOD -> run checks.

type Folders = { food: string; ambience: string; people: string };
const EMPTY: Folders = { food: "", ambience: "", people: "" };
const card = box();
const istMonth = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7);
const when = (ms: number | null | undefined) => ms ? new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "";
const STATE: Record<GbpCheck["state"], { label: string; bg: string }> = {
  passed: { label: "PASSED", bg: C.mint }, warning: { label: "WARNING", bg: C.cream }, failed: { label: "FAILED", bg: "#FFC2C2" },
};

export default function GoogleBusinessProfile() {
  const [st, setSt] = useState<GbpStatus | null>(null);
  const [folders, setFolders] = useState<Folders>(EMPTY);
  const [month, setMonth] = useState(istMonth());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function apply(s: GbpStatus) {
    setSt(s); setFolders({ ...EMPTY, ...s.settings.folders });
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
      setNotice("Finish the Google sign-in in the new tab, then come back and press Refresh connection.");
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
  const dirty = !!savedFolders && (["food", "ambience", "people"] as const).some(k => (savedFolders[k] || "") !== folders[k]);
  const sharedFolder = st?.sharedEventFolders?.[month] || "";
  const report = !dirty && st?.report && st.report.month === month ? st.report : null;
  const step = !connected ? 1 : !st?.locationsCheckedAt ? 2 : !st?.location ? 3 : 4;

  return (
    <div style={{ maxWidth: 960 }}>
      <div style={{ ...box(C.sky, 3), display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span style={chip("#fff")}>READ-ONLY SETUP</span>
        <span style={{ fontWeight: 700, fontSize: 13 }}>This stage only reads from Google. Nothing is posted, replied to or scheduled. No bot is live.</span>
      </div>
      {error && <div style={box("#FFC2C2", 3)} role="alert"><b style={{ wordBreak: "break-word" }}>{error}</b></div>}
      {notice && <div style={box(C.mint, 3)} role="status"><b>{notice}</b></div>}

      <ol style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, listStyle: "none", padding: 0, margin: "0 0 16px" }}>
        {["Connect Google", "Discover locations", "Select HOD", "Run read-only checks"].map((l, i) => (
          <li key={l} style={{ ...box(i + 1 < step ? C.mint : i + 1 === step ? C.yellow : "#fff", i + 1 === step ? 3 : 0), margin: 0, padding: "8px 12px", fontWeight: 900, fontSize: 12, textTransform: "uppercase" }}>
            {i + 1}. {l}{i + 1 < step ? " — done" : ""}
          </li>
        ))}
      </ol>

      {!st ? (
        <div style={card}>
          {busy === "load" ? <div style={{ height: 60, background: "#EEE", borderRadius: 8 }} aria-label="Loading" />
            : <button style={button(C.yellow)} onClick={() => run("load", () => gbpRequest("status"))}>Retry</button>}
        </div>
      ) : (
        <>
          <section style={{ ...card, background: connected ? C.mint : C.cream }}>
            <h2 style={sectionTitle}>1. Connect the HOD Google account</h2>
            {!st.setUp && <p style={{ fontWeight: 800, color: C.amber, fontSize: 14 }}>The server is not set up for Google Business Profile yet: the Firebase OAuth secret bindings are missing. Connecting will fail until they are added.</p>}
            {connected ? (
              <div style={{ marginTop: 10 }}>
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={chip(C.green)}>CONNECTED</span>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>since {when(conn!.connectedAt)}</span>
                </div>
                {conn!.scopes.length > 0 && <div style={{ fontSize: 12, fontWeight: 600, marginTop: 6, wordBreak: "break-all" }}>Scopes: {conn!.scopes.join(", ")}</div>}
              </div>
            ) : (
              <p style={{ margin: "10px 0 0", fontWeight: 600, fontSize: 14 }}>
                {conn?.broken ? "Google revoked or expired the connection. Connect again." : "Sign in with the Google account that manages the HOD listing. Read-only access only."}
              </p>
            )}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12 }}>
              <button style={button(connected ? "#fff" : C.yellow, connected ? "sm" : "lg")} onClick={connect} disabled={running}>{busy === "connect" ? "Opening…" : connected ? "Reconnect" : "Connect Google"}</button>
              <button style={button("#fff", connected ? "sm" : "lg")} onClick={() => run("refresh", () => gbpRequest("status"), "Connection status refreshed.")} disabled={running}>{busy === "refresh" ? "Refreshing…" : "Refresh connection"}</button>
              {conn && <button style={button("#fff", connected ? "sm" : "lg")} onClick={disconnect} disabled={running}>{busy === "disc" ? "Disconnecting…" : "Disconnect"}</button>}
            </div>
          </section>

          <section style={card}>
            <h2 style={sectionTitle}>2. Discover locations</h2>
            <p style={{ margin: "6px 0 12px", fontSize: 13, fontWeight: 600 }}>
              Reads the Google accounts and locations this login can see.{st.locationsCheckedAt ? ` Last looked up ${when(st.locationsCheckedAt)}.` : " Not looked up yet."}
            </p>
            <button style={button(C.blue)} disabled={running || !connected} onClick={() => run("discover", () => gbpRequest("discover"), "Locations refreshed from Google.")}>
              {busy === "discover" ? "Looking up…" : "Discover locations"}
            </button>
            {st.locationsCheckedAt && st.locations.length === 0 && <p style={{ fontWeight: 800, marginTop: 12 }}>No locations found for this Google login. Check that it is an owner or manager of the HOD profile.</p>}
          </section>

          {st.locations.length > 0 && (
            <section style={card}>
              <h2 style={sectionTitle}>3. Select the HOD location</h2>
              <p style={{ margin: "6px 0 12px", fontSize: 13, fontWeight: 600 }}>Pick explicitly. Google re-checks the location live before it is saved.</p>
              <div style={{ display: "grid", gap: 10 }}>
                {st.locations.map(l => <LocationRow key={l.name} l={l} selected={st.location?.name === l.name} disabled={running || !connected}
                  busy={busy === "sel:" + l.name}
                  onSelect={() => run("sel:" + l.name, () => gbpRequest("selectLocation", { name: l.name }), `Selected ${l.title}.`)} />)}
              </div>
            </section>
          )}

          <section style={card}>
            <h2 style={sectionTitle}>Private photo folders</h2>
            <p style={{ margin: "6px 0 12px", fontSize: 13, fontWeight: 600 }}>Google Drive folder links for each category. Leave empty if not used yet.</p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
              {(["food", "ambience", "people"] as const).map(k => (
                <label key={k}>
                  <span style={fieldLabel}>{k}</span>
                  <input value={folders[k]} placeholder="https://drive.google.com/drive/folders/…" disabled={running}
                    onChange={e => setFolders(f => ({ ...f, [k]: e.target.value }))} style={{ ...input, width: "100%", boxSizing: "border-box" }} />
                </label>
              ))}
            </div>
            <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 12, flexWrap: "wrap" }}>
              <button style={button(C.yellow)} disabled={running || !dirty}
                onClick={() => run("save", () => gbpRequest("saveFolders", { folders: { food: folders.food.trim(), ambience: folders.ambience.trim(), people: folders.people.trim() } }), "Folder links saved.")}>
                {busy === "save" ? "Saving…" : "Save folders"}
              </button>
              <span style={chip(dirty ? C.cream : C.mint)}>{dirty ? "UNSAVED CHANGES" : "SAVED"}</span>
              {dirty && <button style={button("#fff", "sm")} disabled={running} onClick={() => setFolders({ ...EMPTY, ...savedFolders })}>Discard</button>}
            </div>
          </section>

          <section style={{ ...card, background: step === 4 ? C.cream : "#fff" }}>
            <h2 style={sectionTitle}>4. Run read-only checks</h2>
            <p style={{ margin: "6px 0 12px", fontSize: 13, fontWeight: 600 }}>
              Reads reviews, coordinates, the private folders above and the shared Listings event artwork. It scans a limited sample of files only. Warnings flag things to look at; they are not a full content check. Nothing is written to Google.
            </p>
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "flex-end" }}>
              <label>
                <span style={fieldLabel}>Month (IST)</span>
                <input type="month" value={month} disabled={running} onChange={e => { setMonth(e.target.value || istMonth()); }} style={{ ...input, width: 180 }} />
              </label>
              <div style={{ minWidth: 0, flex: 1 }}>
                <span style={fieldLabel}>Shared event folder (from Listings)</span>
                <div style={{ fontSize: 13, fontWeight: 700, wordBreak: "break-all", padding: "8px 0" }}>
                  {sharedFolder ? <a href={sharedFolder} target="_blank" rel="noreferrer" style={{ color: "#000" }}>{sharedFolder}</a> : "None set for this month. Add it on the Listings tab."}
                </div>
              </div>
            </div>
            <button style={{ ...button(C.green, "lg"), marginTop: 12 }} disabled={running || !connected || !st.location || dirty}
              onClick={() => run("check", () => gbpRequest("check", { month }), "Checks finished.")}>
              {busy === "check" ? "Checking…" : "Run read-only checks"}
            </button>
            {(!connected || !st.location) && <p style={{ fontSize: 12, fontWeight: 800, marginTop: 8 }}>Connect and select the HOD location first.</p>}
            {dirty && <p style={{ fontSize: 12, fontWeight: 800, marginTop: 8, color: C.amber }}>Save or discard folder changes before running checks.</p>}
          </section>

          {report && (
            <section style={card}>
              <h2 style={sectionTitle}>Report for {report.month}</h2>
              <p style={{ fontSize: 12, fontWeight: 700, margin: "4px 0 12px" }}>Run {when(report.at)}. File names only — no downloads or previews.</p>
              {report.checks.length === 0 && <b>No checks returned.</b>}
              <div style={{ display: "grid", gap: 10 }}>{report.checks.map(c => <CheckRow key={c.key} c={c} />)}</div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function LocationRow({ l, selected, disabled, busy, onSelect }: { l: GbpLocation; selected: boolean; disabled: boolean; busy: boolean; onSelect: () => void }) {
  return (
    <div style={{ ...box(selected ? C.mint : "#fff", selected ? 3 : 0), margin: 0, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
      <div style={{ flex: 1, minWidth: 200 }}>
        <div style={{ fontWeight: 900, fontSize: 15 }}>{l.title}</div>
        <div style={{ fontSize: 13, fontWeight: 600 }}>{l.address || "No address on Google"}</div>
        <div style={{ fontSize: 12, fontWeight: 700, marginTop: 4, fontFamily: "ui-monospace,monospace" }}>
          {l.latitude != null && l.longitude != null ? `${l.latitude.toFixed(6)}, ${l.longitude.toFixed(6)}` : "No coordinates"}
          {l.mapsUrl && <> · <a href={l.mapsUrl} target="_blank" rel="noreferrer" style={{ color: "#000" }}>Maps</a></>}
        </div>
      </div>
      {selected ? <span style={chip(C.green)}>SELECTED</span>
        : <button style={button(C.pink, "sm")} disabled={disabled} onClick={onSelect}>{busy ? "Checking…" : "Select this location"}</button>}
    </div>
  );
}

function CheckRow({ c }: { c: GbpCheck }) {
  const [open, setOpen] = useState(false);
  const s = STATE[c.state];
  const n = (c.folders?.length || 0) + (c.files?.length || 0);
  return (
    <div style={{ ...box(s.bg, 0), margin: 0 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span style={chip("#fff")}>{s.label}</span>
        <b style={{ flex: 1, minWidth: 160 }}>{c.label}</b>
        {n > 0 && <button style={button("#fff", "sm")} aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? "Hide" : `Show ${n} item${n === 1 ? "" : "s"}`}</button>}
      </div>
      <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6, wordBreak: "break-word" }}>{c.detail}</div>
      {open && (
        <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 12, fontWeight: 600, wordBreak: "break-all" }}>
          {c.folders?.map(f => <li key={"d" + f.id}>Folder: {f.name} <span style={{ opacity: 0.6 }}>({f.id})</span></li>)}
          {c.files?.map(f => <li key={"f" + f.id}>{f.name} <span style={{ opacity: 0.6 }}>· {f.mimeType}</span></li>)}
        </ul>
      )}
    </div>
  );
}
