import React, { useState, useRef, useEffect } from "react";
import { EventReel, uploadEventReel } from "../../lib/event-media";

const SHADOW_SM = "2px 2px 0px #000";
const btnPrimary = { padding: "7px 14px", fontSize: 12, fontWeight: 900, cursor: "pointer", background: "#FF90E8", color: "#000", border: "2px solid #000", boxShadow: SHADOW_SM };
const btnGhost = { padding: "7px 10px", fontSize: 11, fontWeight: 900, cursor: "pointer", background: "#fff", color: "#000", border: "2px solid #000", boxShadow: SHADOW_SM };
const btnDanger = { padding: "7px 10px", fontSize: 11, fontWeight: 900, cursor: "pointer", background: "#FF4D4D", color: "#fff", border: "2px solid #000", boxShadow: SHADOW_SM };

export function EventReelsEditor({
  reels, onChange, disabled, setBusy, notify
}: {
  reels: EventReel[];
  onChange: (r: EventReel[]) => void;
  disabled: boolean;
  setBusy: (b: string) => void;
  notify: (kind: "ok"|"err", title: string, msg: string) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);

  const getVideoDuration = (file: File): Promise<number> => new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    video.addEventListener("loadedmetadata", () => {
      resolve(video.duration);
      URL.revokeObjectURL(url);
    });
    video.addEventListener("error", () => {
      reject(new Error("Invalid video file"));
      URL.revokeObjectURL(url);
    });
    video.src = url;
  });

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    
    // reset input so same file can be selected again if it fails
    e.target.value = "";

    if (reels.length >= 5) {
      notify("err", "Limit reached", "Maximum 5 reels allowed per event.");
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      notify("err", "File too large", "MP4 must be under 50MB.");
      return;
    }
    
    try {
      const dur = await getVideoDuration(file);
      if (dur > 120) {
        notify("err", "Invalid duration", "Video must be under 2 minutes (120 seconds).");
        return;
      }
      
      setUploading(true);
      setBusy("upload-reel");
      setProgress(0);
      
      const newReel = await uploadEventReel(file, (p) => setProgress(p));
      if (!isMounted.current) return;
      onChange([...reels, newReel]);
      notify("ok", "Upload complete", "Reel added successfully.");
      
    } catch (err: any) {
      if (!isMounted.current) return;
      notify("err", "Upload failed", err.message || "Failed to process video.");
    } finally {
      if (isMounted.current) {
        setUploading(false);
        setBusy("");
        setProgress(0);
      }
    }
  };

  const removeReel = (id: string) => {
    onChange(reels.filter(r => r.id !== id));
  };

  const moveUp = (index: number) => {
    if (index === 0) return;
    const next = [...reels];
    [next[index - 1], next[index]] = [next[index], next[index - 1]];
    onChange(next);
  };

  const moveDown = (index: number) => {
    if (index === reels.length - 1) return;
    const next = [...reels];
    [next[index], next[index + 1]] = [next[index + 1], next[index]];
    onChange(next);
  };

  return (
    <div style={{ background: "#fff", border: "2px solid #000", padding: 16 }}>
      <div style={{ fontSize: 11, fontWeight: 900, textTransform: "uppercase", letterSpacing: 1, marginBottom: 12, color: "#555" }}>Video Reels (Max 5)</div>
      <div style={{ fontSize: 11, color: "#666", marginBottom: 16, lineHeight: 1.4 }}>
        Reels appear on the event page after the poster carousel. Upload vertical MP4 videos up to 50MB and 120s long.
      </div>
      
      {reels.length > 0 && (
        <div className="grid gap-4 mb-4 lg:grid-cols-2">
          {reels.map((r, i) => (
            <div key={r.id} style={{ border: "2px solid #000", background: "#000", display: "flex", flexDirection: "column" }}>
              <div style={{ position: "relative", paddingBottom: "177.77%" /* 16:9 vertical approx */ }}>
                 <video src={r.url} controls preload="metadata" style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", objectFit: "cover" }} />
                 <div style={{ position: "absolute", top: 4, left: 4, background: "#fff", color: "#000", fontSize: 10, fontWeight: 900, padding: "2px 6px", border: "1px solid #000" }}>#{i + 1}</div>
              </div>
              <div className="flex gap-2 p-2 bg-white border-t-2 border-black justify-between">
                 <div className="flex gap-1">
                   <button type="button" onClick={() => moveUp(i)} disabled={i === 0 || disabled} style={{ ...btnGhost, opacity: i === 0 ? 0.5 : 1 }}>↑</button>
                   <button type="button" onClick={() => moveDown(i)} disabled={i === reels.length - 1 || disabled} style={{ ...btnGhost, opacity: i === reels.length - 1 ? 0.5 : 1 }}>↓</button>
                 </div>
                 <button type="button" onClick={() => removeReel(r.id)} disabled={disabled} style={btnDanger}>Remove</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {uploading ? (
        <div style={{ background: "#F4F4F0", border: "2px solid #000", padding: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>Uploading reel... {progress}%</div>
          <div style={{ width: "100%", background: "#fff", height: 8, border: "1px solid #000" }}>
            <div style={{ width: `${progress}%`, background: "#FF90E8", height: "100%" }} />
          </div>
        </div>
      ) : (
        <div>
          {reels.length < 5 ? (
            <div style={{ position: "relative" }}>
               <input type="file" accept="video/mp4" onChange={handleFileSelect} disabled={disabled || uploading} style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer", width: "100%" }} />
               <div style={{ ...btnPrimary, width: "100%", textAlign: "center", pointerEvents: "none" }}>
                 + Upload Reel
               </div>
            </div>
          ) : (
            <div style={{ fontSize: 12, color: "#888", textAlign: "center", padding: 8, background: "#f9f9f9", border: "1px dashed #ccc" }}>
              Maximum 5 reels added. Remove one to add more.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
