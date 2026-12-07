import { useState, useRef } from "react";
import {
  listDriveFolder,
  extractDriveFile,
  publishDriveItems,
  type DriveExtractResult,
  type DrivePublishItem,
} from "../../lib/event-drive";
import { applyDateEditToPrices } from "../../lib/event-drive-utils";

type ReviewItem = DriveExtractResult["item"] & {
  stagTouched?: boolean;
  coupleTouched?: boolean;
  failed?: boolean;
};

const SHADOW_SM = "2px 2px 0px #000";

const modalBackdrop: React.CSSProperties = {
  position: "fixed", inset: 0, zIndex: 99999, background: "rgba(0,0,0,.45)",
  display: "flex", alignItems: "center", justifyContent: "center", padding: 20,
};
const modalCard: React.CSSProperties = {
  width: "100%", maxWidth: 900, maxHeight: "90vh", background: "#fff", border: "2px solid #000",
  boxShadow: "6px 6px 0px #000", display: "flex", flexDirection: "column", overflow: "hidden",
};
const modalHeader: React.CSSProperties = {
  padding: "16px 20px", background: "#F4F4F0", borderBottom: "2px solid #000",
  fontWeight: 900, fontSize: 18, textTransform: "uppercase", letterSpacing: 0.5, color: "#000",
  display: "flex", justifyContent: "space-between", alignItems: "center"
};
const modalBody: React.CSSProperties = {
  padding: "20px", fontSize: 14, lineHeight: 1.5, color: "#000", overflowY: "auto", flex: 1,
};
const modalFooter: React.CSSProperties = {
  padding: "16px 20px", borderTop: "2px solid #000", display: "flex", justifyContent: "flex-end", gap: 12, background: "#F4F4F0",
};
const btnPrimary: React.CSSProperties = {
  padding: "9px 20px", fontSize: 13, fontWeight: 900, cursor: "pointer",
  background: "#FF90E8", color: "#000", border: "2px solid #000", boxShadow: SHADOW_SM, textTransform: "uppercase"
};
const btnGhost: React.CSSProperties = {
  padding: "9px 18px", fontSize: 13, fontWeight: 700, cursor: "pointer",
  background: "#fff", color: "#000", border: "2px solid #000", boxShadow: SHADOW_SM, textTransform: "uppercase"
};
const inputCls = "w-full px-3 py-2 text-sm outline-none";
const inpStyle: React.CSSProperties = {
  background: "#fff", border: "2px solid #000", color: "#000",
};

function isItemReady(it: ReviewItem) {
  if (it.duplicate || it.failed) return false;
  if (!it.title?.trim()) return false;
  if (!it.dj?.trim()) return false;
  if (!it.date || !/^\d{4}-\d{2}-\d{2}$/.test(it.date)) return false;
  const d = new Date(it.date);
  if (isNaN(d.getTime())) return false;
  if (!it.image) return false;
  if (!it.sourceKey) return false;
  if (it.stagPrice === null || !Number.isFinite(it.stagPrice) || !Number.isInteger(it.stagPrice) || it.stagPrice < 0) return false;
  if (it.couplePrice === null || !Number.isFinite(it.couplePrice) || !Number.isInteger(it.couplePrice) || it.couplePrice < 0) return false;
  return true;
}

export function DriveImportModal({ onClose, onDone }: { onClose: () => void, onDone: () => void }) {
  const [step, setStep] = useState<"input" | "extracting" | "review" | "publishing" | "done">("input");
  const [folderUrl, setFolderUrl] = useState("");
  const [error, setError] = useState("");
  const [folderIssues, setFolderIssues] = useState<{ folderPath: string; message: string }[]>([]);
  // Already-listed posters are skipped (owner, 7 Dec 2026): only new events are fetched.
  const [skipNote, setSkipNote] = useState<{ listed: number; remaining: number } | null>(null);
  const cancelRef = useRef(false);
  const publishInFlight = useRef(false);

  const [filesTotal, setFilesTotal] = useState(0);
  const [filesDone, setFilesDone] = useState(0);
  const [extractedItems, setExtractedItems] = useState<ReviewItem[]>([]);
  
  const [editedItems, setEditedItems] = useState<Record<string, ReviewItem>>({});
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [showConfirm, setShowConfirm] = useState(false);
  const [publishResults, setPublishResults] = useState<{ sourceKey: string; status: "published" | "duplicate" | "error"; error?: string }[]>([]);

  const setupReview = (items: ReviewItem[]) => {
    const edits: Record<string, ReviewItem> = {};
    const sel = new Set<string>();
    items.forEach(it => {
      edits[it.sourceKey] = { ...it };
      if (isItemReady(it) && it.warnings.length === 0) {
        sel.add(it.sourceKey);
      }
    });
    setEditedItems(edits);
    setSelectedKeys(sel);
    setStep("review");
  };

  const handleStart = async () => {
    if (!folderUrl.trim()) return setError("Please paste a Google Drive folder link.");
    setError("");
    setFolderIssues([]);
    setSkipNote(null);
    setStep("extracting");
    setFilesTotal(0);
    setFilesDone(0);
    cancelRef.current = false;
    setExtractedItems([]);
    setEditedItems({});
    setSelectedKeys(new Set());

    try {
      const listRes = await listDriveFolder(folderUrl);
      setFolderIssues(listRes.issues || []);
      let listedCount = Number(listRes.alreadyListed) || 0;
      const remaining = Number(listRes.remaining) || 0;
      setSkipNote({ listed: listedCount, remaining });
      if (!listRes.files.length) {
        setError(listedCount > 0
          ? `All ${listedCount} event(s) in this folder are already listed. Nothing new to import.`
          : "No event posters were selected. Check the folders listed below, then retry.");
        setStep("input");
        return;
      }
      setFilesTotal(listRes.files.length);
      
      const items: ReviewItem[] = [];
      for (let i = 0; i < listRes.files.length; i++) {
        if (cancelRef.current) break;
        const file = listRes.files[i];
        try {
          const exRes = await extractDriveFile(listRes.folderId, file.id);
          if (exRes.item.duplicate) {
            // Already listed on the website: leave it out of the review list.
            listedCount += 1;
            setSkipNote({ listed: listedCount, remaining });
          } else {
            items.push(exRes.item);
            setExtractedItems([...items]);
          }
        } catch (e: any) {
          items.push({
            sourceKey: file.id,
            fileId: file.id,
            fileName: file.name,
            image: "",
            title: "",
            dj: "",
            date: "",
            stagPrice: null,
            couplePrice: null,
            warnings: [e.message || String(e)],
            duplicate: false,
            failed: true,
          });
          setExtractedItems([...items]);
        }
        setFilesDone(i + 1);
      }
      
      if (cancelRef.current) {
        if (items.length > 0) {
          setupReview(items);
        } else {
          setStep("input");
        }
      } else if (!items.length && listedCount > 0) {
        setError(`All ${listedCount} event(s) found are already listed. Nothing new to import.`);
        setStep("input");
      } else {
        setupReview(items);
      }
    } catch (e: any) {
      setError(e.message || String(e));
      setStep("input");
    }
  };

  const handleEdit = (key: string, field: keyof ReviewItem, value: any) => {
    setEditedItems(prev => {
      const item = { ...prev[key] };
      if (field === "date") {
        return { ...prev, [key]: applyDateEditToPrices(item, value as string) };
      }
      (item as any)[field] = value;
      if (field === "stagPrice") item.stagTouched = true;
      if (field === "couplePrice") item.coupleTouched = true;
      return { ...prev, [key]: item };
    });
  };

  const resetDefaults = (key: string) => {
    setEditedItems(prev => {
      const item = { ...prev[key] };
      item.stagTouched = false;
      item.coupleTouched = false;
      return { ...prev, [key]: applyDateEditToPrices(item, item.date) };
    });
  };

  const toggleSelect = (key: string) => {
    const ready = isItemReady(editedItems[key]);
    if (!ready) return;
    setSelectedKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const canPublish = selectedKeys.size > 0 && Array.from(selectedKeys).every(k => isItemReady(editedItems[k]));

  const handlePublishClick = () => {
    if (!canPublish) return;
    setShowConfirm(true);
  };

  const confirmPublish = async () => {
    if (publishInFlight.current) return;
    publishInFlight.current = true;
    setShowConfirm(false);
    setStep("publishing");
    setError("");

    const payload: DrivePublishItem[] = Array.from(selectedKeys).map(key => {
      const it = editedItems[key];
      return {
        sourceKey: it.sourceKey,
        title: it.title.trim(),
        dj: it.dj.trim(),
        date: it.date,
        stagPrice: it.stagPrice as number,
        couplePrice: it.couplePrice as number,
      };
    });

    try {
      const res = await publishDriveItems(payload);
      setPublishResults(res.results);
      setStep("done");
    } catch (e: any) {
      setError(e.message || String(e));
      setStep("review");
    } finally {
      publishInFlight.current = false;
    }
  };

  return (
    <div style={modalBackdrop}>
      {showConfirm && (
        <div style={{ ...modalBackdrop, zIndex: 100000, padding: 40 }}>
          <div style={{ ...modalCard, maxWidth: 400, padding: 20 }}>
            <h3 style={{ fontSize: 18, fontWeight: 900, marginBottom: 12 }}>Confirm Publish</h3>
            <p style={{ marginBottom: 20 }}>Publish {selectedKeys.size} selected ready events?</p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 12 }}>
              <button onClick={() => setShowConfirm(false)} style={btnGhost}>Cancel</button>
              <button onClick={confirmPublish} style={btnPrimary}>Publish selected ready events</button>
            </div>
          </div>
        </div>
      )}

      <div style={modalCard}>
        <div style={modalHeader}>
          <span>Drive Import</span>
        </div>
        
        <div style={modalBody}>
          {folderIssues.length > 0 && (
            <div role="status" style={{ padding: 12, marginBottom: 16, border: "2px solid #000", background: "#fff3cd" }}>
              <strong>{folderIssues.length} folder(s) skipped — other events can continue.</strong>
              <ul>{folderIssues.map((issue, index) => (
                <li key={index}><strong>{issue.folderPath}</strong>: {issue.message}</li>
              ))}</ul>
              <p>Fix a skipped folder and import its link separately. Nothing in a skipped folder is published.</p>
            </div>
          )}
          {skipNote && (skipNote.listed > 0 || skipNote.remaining > 0) && (
            <div role="status" style={{ padding: 12, marginBottom: 16, border: "2px solid #000", background: "#E8F7EE", fontWeight: 600 }}>
              {skipNote.listed > 0 && <div>{skipNote.listed} event(s) already listed — skipped.</div>}
              {skipNote.remaining > 0 && <div>{skipNote.remaining} more new poster(s) in this folder. Publish these, then click Fetch Events again for the rest.</div>}
            </div>
          )}
          {error && (
            <div style={{ background: "#FF4D4D", color: "#fff", padding: 12, fontWeight: 700, marginBottom: 16, border: "2px solid #000", boxShadow: SHADOW_SM }}>
              {error}
            </div>
          )}

          {step === "input" && (
            <div>
              <p style={{ marginBottom: 12, fontWeight: 500 }}>Paste a month, week or individual event folder link shared with the importer service account. Put one INSTA POST.jpg or INSTA POST.png in each event folder. Story images and reels are not imported as event posters. Review the extracted titles, DJs and dates before publishing.</p>
              <input 
                type="text" 
                value={folderUrl} 
                onChange={(e) => setFolderUrl(e.target.value)} 
                placeholder="https://drive.google.com/drive/folders/..." 
                className={inputCls} 
                style={{ ...inpStyle, padding: 12 }} 
                autoFocus 
              />
            </div>
          )}

          {step === "extracting" && (
            <div style={{ textAlign: "center", padding: 40 }}>
              <div style={{ fontSize: 18, fontWeight: 900, marginBottom: 16 }}>Extracting {filesDone} / {filesTotal} files...</div>
              <div style={{ width: "100%", height: 16, background: "#F4F4F0", border: "2px solid #000", borderRadius: 8, overflow: "hidden" }}>
                <div style={{ height: "100%", background: "#FF90E8", width: `${filesTotal ? (filesDone / filesTotal) * 100 : 0}%`, transition: "width 0.2s" }} />
              </div>
              <button 
                onClick={() => { cancelRef.current = true; }} 
                style={{ ...btnGhost, marginTop: 24 }}
              >
                Cancel Extraction
              </button>
            </div>
          )}

          {step === "review" && (
            <div>
              <p style={{ marginBottom: 8, fontWeight: 500 }}>Review extracted details. Missing year/date/title/dj must be manually filled. Duplicates cannot be selected.</p>
              <div style={{ background: "#FFFBEB", border: "2px solid #F59E0B", padding: 12, marginBottom: 16, fontSize: 12, fontWeight: 600 }}>
                Existing cover semantics, redeemable cover, and existing other defaults will be automatically applied. Prices use India calendar date defaults.
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {extractedItems.map((orig) => {
                  const it = editedItems[orig.sourceKey];
                  if (!it) return null;
                  const isDup = it.duplicate;
                  const hasErr = it.warnings.length > 0;
                  const isReady = isItemReady(it);
                  const isSelected = selectedKeys.has(it.sourceKey);
                  const disabledInput = isDup || it.failed;
                  
                  return (
                    <div key={it.sourceKey} style={{ display: "flex", gap: 16, padding: 16, background: disabledInput ? "#F4F4F0" : "#fff", border: "2px solid #000", boxShadow: SHADOW_SM, opacity: disabledInput ? 0.6 : 1 }}>
                      <div style={{ flexShrink: 0, width: 30, display: "flex", alignItems: "center" }}>
                        <input 
                          type="checkbox" 
                          checked={isSelected} 
                          disabled={!isReady} 
                          onChange={() => toggleSelect(it.sourceKey)} 
                          style={{ width: 20, height: 20, cursor: !isReady ? "not-allowed" : "pointer" }}
                        />
                      </div>
                      <div style={{ flexShrink: 0, width: 80, height: 80, background: "#eee", border: "2px solid #000", overflow: "hidden" }}>
                        {it.image ? <img src={it.image} alt="poster" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <div style={{ padding: 8, fontSize: 10, color: "#888", textAlign: "center" }}>No image</div>}
                      </div>
                      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
                        <div style={{ fontSize: 12, fontWeight: 900, color: "#555" }}>
                          {it.fileName} {isDup && "(Duplicate)"} {it.failed && "(Failed)"}
                        </div>
                        <div style={{ display: "flex", gap: 8 }}>
                          <input type="text" placeholder="Title *" value={it.title} onChange={e => handleEdit(it.sourceKey, "title", e.target.value)} className={inputCls} style={{ ...inpStyle, flex: 2 }} disabled={disabledInput} />
                          <input type="date" value={it.date} onChange={e => handleEdit(it.sourceKey, "date", e.target.value)} className={inputCls} style={{ ...inpStyle, flex: 1 }} disabled={disabledInput} />
                        </div>
                        <div style={{ display: "flex", gap: 8 }}>
                          <input type="text" placeholder="DJ *" value={it.dj} onChange={e => handleEdit(it.sourceKey, "dj", e.target.value)} className={inputCls} style={{ ...inpStyle, flex: 2 }} disabled={disabledInput} />
                          <div style={{ display: "flex", alignItems: "center", gap: 4, flex: 1, flexWrap: "wrap" }}>
                            <span style={{ fontSize: 11, fontWeight: 700 }}>STAG</span>
                            <input type="number" value={it.stagPrice ?? ""} onChange={e => handleEdit(it.sourceKey, "stagPrice", e.target.value === "" ? null : Number(e.target.value))} className={inputCls} style={{ ...inpStyle, width: 60 }} disabled={disabledInput} min="0" step="1" />
                            <span style={{ fontSize: 11, fontWeight: 700 }}>CPL</span>
                            <input type="number" value={it.couplePrice ?? ""} onChange={e => handleEdit(it.sourceKey, "couplePrice", e.target.value === "" ? null : Number(e.target.value))} className={inputCls} style={{ ...inpStyle, width: 60 }} disabled={disabledInput} min="0" step="1" />
                            {(it.stagTouched || it.coupleTouched) && !disabledInput && (
                              <button onClick={() => resetDefaults(it.sourceKey)} style={{ fontSize: 10, padding: "2px 6px", cursor: "pointer", border: "1px solid #000", background: "#f4f4f0", fontWeight: 700 }} title="Reset to calendar defaults">↺</button>
                            )}
                          </div>
                        </div>
                        {hasErr && (
                          <div style={{ fontSize: 11, color: "#FF4D4D", fontWeight: 700 }}>
                            {it.warnings.join(" | ")}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {step === "publishing" && (
            <div style={{ textAlign: "center", padding: 40 }}>
              <div style={{ fontSize: 18, fontWeight: 900, marginBottom: 16 }}>Publishing {selectedKeys.size} events...</div>
            </div>
          )}

          {step === "done" && (
            <div>
              <p style={{ marginBottom: 16, fontWeight: 700, fontSize: 16 }}>Import Complete</p>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {publishResults.map((r, i) => (
                  <div key={i} style={{ padding: 12, background: r.status === "error" ? "#FFE5E5" : r.status === "duplicate" ? "#FFFBEB" : "#E8FFF5", border: "2px solid #000", fontSize: 13, fontWeight: 600 }}>
                    {r.sourceKey}: {r.status.toUpperCase()} {r.error && `- ${r.error}`}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div style={modalFooter}>
          {step === "input" && (
            <>
              <button onClick={onClose} style={btnGhost}>Cancel</button>
              <button onClick={handleStart} style={btnPrimary}>Fetch Events</button>
            </>
          )}
          {step === "review" && (
            <>
              <button onClick={onClose} style={btnGhost}>Cancel</button>
              <button onClick={handlePublishClick} disabled={!canPublish} style={{ ...btnPrimary, opacity: !canPublish ? 0.5 : 1 }}>
                Publish Selected ({selectedKeys.size})
              </button>
            </>
          )}
          {step === "done" && (
            <button onClick={() => { onDone(); onClose(); }} style={btnPrimary}>Close</button>
          )}
        </div>
      </div>
    </div>
  );
}
