import { useState } from "react";
import { adsManagerLink, createMetaTest, deleteMetaTest, type PlannedEvent, type TestRecord } from "@/lib/meta-ads";

// Creates ONE paused test campaign for an event so the owner can inspect it in
// Ads Manager. Everything is created PAUSED: no delivery, no spend. Delete
// removes only the campaign this tool recorded for this event.

const btn: React.CSSProperties = { background: "#FF90E8", border: "2px solid #000", borderRadius: 8, padding: "6px 12px", fontWeight: 900, fontSize: 12, cursor: "pointer", color: "#000", boxShadow: "2px 2px 0 #000" };
const plain: React.CSSProperties = { ...btn, background: "#fff" };

export default function MetaTestControls({ e, test, onTest }: { e: PlannedEvent; test: TestRecord | null; onTest: (t: TestRecord | null) => void }) {
  const [busy, setBusy] = useState<"" | "create" | "delete">("");
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);

  async function create() {
    if (!window.confirm(`Create a PAUSED test campaign in Meta for “${e.title}”?\n\nIt will not run or spend money until you switch it on in Ads Manager.`)) return;
    setBusy("create"); setError(""); setWarnings([]);
    try {
      const { test: t } = await createMetaTest(e.eventId, e.date);
      if (t.state === "failed") { setError(`Meta refused at the ${t.step} step: ${t.error}`); setWarnings(t.warnings); }
      else { onTest(t); setWarnings(t.warnings); }
    } catch (err: any) { setError(err.message); } finally { setBusy(""); }
  }

  async function remove() {
    if (!test || !window.confirm("Delete this test campaign from Meta?")) return;
    setBusy("delete"); setError("");
    try {
      const r = await deleteMetaTest(test.eventId, test.date);
      if (r.deleted) { onTest(null); setWarnings([]); } else setError(r.error || "Meta refused the delete.");
    } catch (err: any) { setError(err.message); } finally { setBusy(""); }
  }

  return (
    <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px dashed #000", fontSize: 13 }}>
      {test ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <b style={{ color: "#0A7A2F" }}>Paused test in Meta</b>
          <span>· {test.ads.map(a => a.kind === "post" ? "post ad" : "reel ad").join(" + ")}</span>
          <a href={adsManagerLink(test.campaignId)} target="_blank" rel="noreferrer" style={{ ...plain, textDecoration: "none" }}>Open in Ads Manager ↗</a>
          <button type="button" style={plain} disabled={!!busy} onClick={remove}>{busy === "delete" ? "Deleting…" : "Delete test"}</button>
        </div>
      ) : (
        <button type="button" style={btn} disabled={!!busy} onClick={create}>
          {busy === "create" ? "Creating in Meta… (up to 3 min with a reel)" : "Create paused test in Meta"}
        </button>
      )}
      {[...warnings, ...(test?.warnings ?? [])].filter((w, i, all) => all.indexOf(w) === i)
        .map((w, i) => <div key={i} style={{ color: "#8A5A00", marginTop: 4 }}>⚠ {w}</div>)}
      {error && <div role="alert" style={{ color: "#B00020", fontWeight: 700, marginTop: 4 }}>{error}</div>}
    </div>
  );
}
