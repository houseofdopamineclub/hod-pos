import { useState, useEffect, useCallback } from "react";
import { centeredConfirm, centeredAlert } from "@/lib/centered-ui";
import {
  serverGetBotInstructions,
  serverSaveBotInstructionsDraft,
  serverPublishBotInstructions,
  serverListBotInstructionVersions,
  serverRollbackBotInstructions,
  type BotInstructionState,
  type BotInstructionVersion
} from "@/lib/staff-auth";

const inpStyle: React.CSSProperties = {
  width: "100%", padding: 12, border: "2px solid #000",
  background: "#fff", color: "#000", fontSize: 14, boxSizing: "border-box",
  fontFamily: "var(--app-font-mono)",
  resize: "vertical",
  minHeight: "240px",
  lineHeight: "1.5"
};

export function BotInstructionsAdmin() {
  const [state, setState] = useState<BotInstructionState | null>(null);
  const [history, setHistory] = useState<BotInstructionVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  const [draftText, setDraftText] = useState("");
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [rollingBack, setRollingBack] = useState<number | null>(null);
  
  const [viewHistory, setViewHistory] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, hist] = await Promise.all([
        serverGetBotInstructions(),
        serverListBotInstructionVersions(10)
      ]);
      setState(st);
      setHistory(hist);
      setDraftText(st.draftText || "");
    } catch (e: any) {
      setError(e.message || "Failed to load instructions");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSaveDraft = async () => {
    setSaving(true);
    try {
      const st = await serverSaveBotInstructionsDraft(draftText);
      setState(st);
      setDraftText(st.draftText);
    } catch (e: any) {
      await centeredAlert("ERROR", e.message || "Failed to save draft", "error", true);
    } finally {
      setSaving(false);
    }
  };

  const handlePublish = async () => {
    if (!(await centeredConfirm("PUBLISH INSTRUCTIONS", "Deploy these instructions to the bot? This will go live to all customers in up to 5 minutes.", "PUBLISH", "CANCEL", true))) return;
    setPublishing(true);
    try {
      const { data, unchanged } = await serverPublishBotInstructions();
      setState(data);
      setDraftText(data.draftText);
      if (unchanged) {
         await centeredAlert("NO CHANGES", "Draft was identical to published. No new version created.", "info", true);
      } else {
         const hist = await serverListBotInstructionVersions(10);
         setHistory(hist);
         await centeredAlert("PUBLISHED", "New bot instructions are now live.", "success", true);
      }
    } catch (e: any) {
      await centeredAlert("ERROR", e.message || "Failed to publish", "error", true);
    } finally {
      setPublishing(false);
    }
  };

  const handleRollback = async (version: number) => {
    if (!(await centeredConfirm("ROLLBACK INSTRUCTIONS", `Roll back to version ${version}? This will overwrite your current draft AND publish immediately.`, "ROLLBACK", "CANCEL", true))) return;
    setRollingBack(version);
    try {
      const st = await serverRollbackBotInstructions(version);
      setState(st);
      setDraftText(st.draftText);
      const hist = await serverListBotInstructionVersions(10);
      setHistory(hist);
      await centeredAlert("ROLLED BACK", `Successfully rolled back to version ${version}.`, "success", true);
    } catch (e: any) {
      await centeredAlert("ERROR", e.message || "Failed to rollback", "error", true);
    } finally {
      setRollingBack(null);
    }
  };

  const draftDiffersFromPublished = state?.draftText !== state?.publishedText;
  const hasUnsavedChanges = draftText !== state?.draftText;

  if (loading) {
    return (
      <div style={{ background: "#fff", border: "2px solid #000", padding: 40, marginBottom: 24, textAlign: "center", fontWeight: 700, fontSize: 14 }}>
        LOADING SYSTEM INSTRUCTIONS...
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ background: "#FFF0EE", border: "2px solid #EF4444", padding: 20, marginBottom: 24, boxShadow: "4px 4px 0px rgba(239,68,68,0.2)" }}>
        <div style={{ color: "#EF4444", fontWeight: 900, marginBottom: 10, fontSize: 14 }}>ERROR LOADING INSTRUCTIONS</div>
        <div style={{ fontSize: 13, marginBottom: 16, color: "#333" }}>{error}</div>
        <button onClick={load} style={{ padding: "8px 16px", background: "#fff", border: "2px solid #EF4444", color: "#EF4444", fontWeight: 700, cursor: "pointer", fontSize: 12, boxShadow: "2px 2px 0px rgba(239,68,68,0.2)" }}>RETRY</button>
      </div>
    );
  }

  return (
    <div style={{ background: "#fff", border: "2px solid #000", padding: 20, marginBottom: 24, boxShadow: "4px 4px 0px #000" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <h3 style={{ margin: 0, fontSize: 16, color: "#000", fontWeight: 900, textTransform: "uppercase" }}>
          SYSTEM INSTRUCTIONS
        </h3>
        <button onClick={() => setViewHistory(!viewHistory)} style={{
          padding: "6px 12px", border: "2px solid #000", background: viewHistory ? "#000" : "#fff",
          color: viewHistory ? "#fff" : "#000", fontWeight: 700, cursor: "pointer", fontSize: 11,
          boxShadow: viewHistory ? "none" : "2px 2px 0px #000"
        }}>
          {viewHistory ? "HIDE HISTORY" : "VIEW HISTORY"}
        </button>
      </div>

      <div style={{ background: "#FFFBEB", border: "1px solid #F2C744", padding: 12, marginBottom: 16, fontSize: 12, color: "#000", lineHeight: 1.5 }}>
        <strong>NOTICE:</strong> Published changes may take up to five minutes to propagate. Core booking, payment, and security rules cannot be overridden by these instructions.
      </div>

      {!viewHistory ? (
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginBottom: 6 }}>
            <label style={{ fontSize: 11, color: "#555", fontWeight: 700, textTransform: "uppercase" }}>DRAFT INSTRUCTIONS</label>
            <span style={{ fontSize: 11, color: draftText.length > 12000 ? "#EF4444" : "#555", fontWeight: 700 }}>
              {draftText.length.toLocaleString()} / 12,000
            </span>
          </div>
          <textarea
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            style={inpStyle}
            placeholder="Enter core system instructions for the bot here..."
            disabled={saving || publishing}
          />

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 16, flexWrap: "wrap", gap: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: hasUnsavedChanges ? "#B83227" : (draftDiffersFromPublished ? "#B83227" : "#22C55E") }}>
              {hasUnsavedChanges ? "STATUS: UNSAVED CHANGES" : (draftDiffersFromPublished ? "STATUS: DRAFT DIFFERS FROM PUBLISHED" : "STATUS: PUBLISHED IS UP TO DATE")}
            </div>
            
            <div style={{ display: "flex", gap: 10 }}>
              <button 
                onClick={handleSaveDraft} 
                disabled={saving || !hasUnsavedChanges || publishing} 
                style={{
                  padding: "10px 16px", border: "2px solid #000", background: (!hasUnsavedChanges || saving || publishing) ? "#E5E5E5" : "#F4F4F0",
                  color: (!hasUnsavedChanges || saving || publishing) ? "#888" : "#000", fontWeight: 900, cursor: (!hasUnsavedChanges || saving || publishing) ? "not-allowed" : "pointer", fontSize: 13,
                  boxShadow: (!hasUnsavedChanges || saving || publishing) ? "none" : "2px 2px 0px #000",
                }}>
                {saving ? "SAVING..." : "SAVE DRAFT"}
              </button>
              
              <button 
                onClick={handlePublish} 
                disabled={publishing || saving || hasUnsavedChanges} 
                style={{
                  padding: "10px 16px", border: "2px solid #000", background: (publishing || saving || hasUnsavedChanges) ? "#E5E5E5" : "#F2C744",
                  color: (publishing || saving || hasUnsavedChanges) ? "#888" : "#000", fontWeight: 900, cursor: (publishing || saving || hasUnsavedChanges) ? "not-allowed" : "pointer", fontSize: 13,
                  boxShadow: (publishing || saving || hasUnsavedChanges) ? "none" : "3px 3px 0px #000",
                }}>
                {publishing ? "PUBLISHING..." : "PUBLISH TO LIVE"}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div>
          <div style={{ fontSize: 11, color: "#555", fontWeight: 700, textTransform: "uppercase", marginBottom: 12 }}>
            RECENT VERSIONS
          </div>
          {history.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", color: "#888", border: "1px dashed #ccc", fontSize: 13 }}>
              NO PUBLISHED VERSIONS YET
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {history.map((ver) => (
                <div key={ver.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px", border: "1px solid #E5E5E5", background: "#FAFAFA" }}>
                  <div>
                    <div style={{ fontWeight: 900, fontSize: 13, color: "#000" }}>VERSION {ver.version}</div>
                    <div style={{ fontSize: 11, color: "#555", marginTop: 4 }}>
                      {ver.createdAt ? new Date(ver.createdAt).toLocaleString() : "Unknown date"} 
                      {ver.createdBy ? ` BY ${ver.createdBy.name}` : ""}
                      {ver.action === "rollback" && ver.sourceVersion && ` (ROLLBACK TO V${ver.sourceVersion})`}
                    </div>
                  </div>
                  <div>
                    <button
                      onClick={() => handleRollback(ver.version)}
                      disabled={rollingBack === ver.version || ver.version === state?.publishedVersion}
                      style={{
                        padding: "6px 12px", border: "2px solid #000", 
                        background: (rollingBack === ver.version || ver.version === state?.publishedVersion) ? "#E5E5E5" : "#fff",
                        color: (rollingBack === ver.version || ver.version === state?.publishedVersion) ? "#888" : "#000", 
                        fontWeight: 700, cursor: (rollingBack === ver.version || ver.version === state?.publishedVersion) ? "not-allowed" : "pointer", fontSize: 11,
                        boxShadow: (rollingBack === ver.version || ver.version === state?.publishedVersion) ? "none" : "2px 2px 0px #000"
                      }}
                    >
                      {rollingBack === ver.version ? "ROLLING BACK..." : (ver.version === state?.publishedVersion ? "CURRENT LIVE" : "ROLLBACK")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
