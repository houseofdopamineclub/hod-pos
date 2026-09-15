import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  EventMusicTrack, EventMusicSelection,
  listEventMusicTracks, uploadEventMusic
} from "../../lib/event-media";

const SHADOW_SM = "2px 2px 0px #000";
const inputCls = "w-full px-3 py-2 text-sm outline-none";
const inpStyle: React.CSSProperties = { background: "#fff", border: "2px solid #000", color: "#000" };
const btnPrimary: React.CSSProperties = { padding: "7px 14px", fontSize: 12, fontWeight: 900, cursor: "pointer", background: "#FF90E8", color: "#000", border: "2px solid #000", boxShadow: SHADOW_SM };
const btnGhost: React.CSSProperties = { padding: "7px 14px", fontSize: 12, fontWeight: 700, cursor: "pointer", background: "#fff", color: "#000", border: "2px solid #000", boxShadow: SHADOW_SM };
const btnDanger: React.CSSProperties = { padding: "7px 14px", fontSize: 12, fontWeight: 900, cursor: "pointer", background: "#FF4D4D", color: "#fff", border: "2px solid #000", boxShadow: SHADOW_SM };

export function EventMusicEditor({
  music, onChange, disabled, setBusy, notify
}: {
  music?: EventMusicSelection | null;
  onChange: (m: EventMusicSelection | null) => void;
  disabled: boolean;
  setBusy: (b: string) => void;
  notify: (kind: "ok"|"err", title: string, msg: string) => void;
}) {
  const [mode, setMode] = useState<"view" | "library" | "editor" | "upload">("view");
  const [tracks, setTracks] = useState<EventMusicTrack[]>([]);
  const [loadingTracks, setLoadingTracks] = useState(false);
  const [search, setSearch] = useState("");
  
  // Upload state
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadRights, setUploadRights] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);

  // Editor state
  const [activeTrack, setActiveTrack] = useState<EventMusicTrack | null>(null);
  const [clipSeconds, setClipSeconds] = useState<10 | 15>(15);
  const [startSec, setStartSec] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playTimeout = useRef<NodeJS.Timeout | undefined>(undefined);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      clearTimeout(playTimeout.current);
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, []);

  useEffect(() => {
    if (mode === "library") {
      loadTracks();
    }
  }, [mode]);

  const loadTracks = async () => {
    setLoadingTracks(true);
    try {
      const res = await listEventMusicTracks();
      setTracks(res);
    } catch (e: any) {
      notify("err", "Failed to load tracks", e.message);
    }
    setLoadingTracks(false);
  };

  const getAudioDuration = (file: File): Promise<number> => new Promise((resolve, reject) => {
    const audio = document.createElement("audio");
    const url = URL.createObjectURL(file);
    audio.addEventListener("loadedmetadata", () => {
      resolve(audio.duration);
      URL.revokeObjectURL(url);
    });
    audio.addEventListener("error", () => {
      reject(new Error("Invalid audio file"));
      URL.revokeObjectURL(url);
    });
    audio.src = url;
  });

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      notify("err", "File too large", "MP3 must be under 20MB.");
      return;
    }
    try {
      const dur = await getAudioDuration(file);
      if (dur < 10 || dur > 1200) {
        notify("err", "Invalid duration", "Track must be between 10 seconds and 20 minutes.");
        return;
      }
      setUploadFile(file);
      if (!uploadTitle) {
        setUploadTitle(file.name.replace(/\.[^/.]+$/, ""));
      }
    } catch (err: any) {
      notify("err", "Invalid file", err.message);
    }
  };

  const handleUpload = async () => {
    if (!uploadFile) return;
    if (!uploadTitle.trim()) {
      notify("err", "Missing title", "Please provide a track title.");
      return;
    }
    if (!uploadRights) {
      notify("err", "Rights required", "You must confirm you have rights to use this audio.");
      return;
    }
    setUploading(true);
    setBusy("upload-music");
    try {
      const track = await uploadEventMusic(uploadFile, uploadTitle.trim(), (p) => setProgress(p));
      if (!isMounted.current) return;
      setTracks((prev) => [track, ...prev]);
      setMode("library");
      setUploadFile(null);
      setUploadTitle("");
      setUploadRights(false);
      setProgress(0);
      notify("ok", "Upload complete", "Track added to library.");
    } catch (e: any) {
      if (!isMounted.current) return;
      notify("err", "Upload failed", e.message);
    }
    if (isMounted.current) {
      setUploading(false);
      setBusy("");
    }
  };

  const openEditor = (track: EventMusicTrack) => {
    setActiveTrack(track);
    setStartSec(0);
    setClipSeconds(track.durationSec < 15 ? 10 : 15);
    setMode("editor");
    setBusy("unsaved-clip");
  };

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = startSec;
    }
    setPreviewing(false);
    clearTimeout(playTimeout.current);
  };

  const playPreview = () => {
    if (!audioRef.current || !activeTrack) return;
    audioRef.current.currentTime = startSec;
    audioRef.current.play().catch(e => console.warn(e));
    setPreviewing(true);
    clearTimeout(playTimeout.current);
    playTimeout.current = setTimeout(() => {
      stopPreview();
    }, clipSeconds * 1000);
  };

  const handleSaveSelection = () => {
    if (!activeTrack) return;
    
    // Validate final selection
    if (startSec < 0 || startSec + clipSeconds > activeTrack.durationSec) {
      notify("err", "Invalid clip", "Clip goes beyond track duration.");
      return;
    }
    
    stopPreview();
    onChange({
      trackId: activeTrack.id,
      title: activeTrack.title,
      url: activeTrack.url,
      durationSec: activeTrack.durationSec,
      startSec,
      clipSeconds
    });
    setMode("view");
    setBusy("");
  };

  const handleCancel = () => {
    stopPreview();
    setMode("view");
    setBusy("");
  };

  const filteredTracks = useMemo(() => {
    if (!search) return tracks;
    const q = search.toLowerCase();
    return tracks.filter(t => t.title.toLowerCase().includes(q));
  }, [tracks, search]);

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  if (mode === "library") {
    return (
      <div style={{ background: "#F4F4F0", border: "2px solid #000", padding: 16 }}>
        <div className="flex justify-between items-center mb-4">
          <div style={{ fontSize: 14, fontWeight: 900, textTransform: "uppercase" }}>Music Library</div>
          <button onClick={handleCancel} style={btnGhost}>Cancel</button>
        </div>
        <div className="flex gap-2 mb-4">
          <input type="text" placeholder="Search tracks..." value={search} onChange={e => setSearch(e.target.value)} className={inputCls} style={{ ...inpStyle, flex: 1 }} />
          <button onClick={() => setMode("upload")} style={btnPrimary}>+ Upload New</button>
        </div>
        
        {loadingTracks ? (
          <div style={{ padding: 20, textAlign: "center", fontSize: 12, color: "#666" }}>Loading tracks...</div>
        ) : filteredTracks.length === 0 ? (
          <div style={{ padding: 20, textAlign: "center", fontSize: 12, color: "#666", border: "2px dashed #ccc" }}>No tracks found. Upload one!</div>
        ) : (
          <div style={{ maxHeight: 300, overflowY: "auto", border: "2px solid #000", background: "#fff" }}>
            {filteredTracks.map(t => (
              <div key={t.id} className="flex justify-between items-center p-3 border-b-2 border-black last:border-b-0 hover:bg-gray-50">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>{t.title}</div>
                  <div style={{ fontSize: 11, color: "#666" }}>{formatTime(t.durationSec)}</div>
                </div>
                <button onClick={() => openEditor(t)} style={btnGhost}>Select</button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (mode === "upload") {
    return (
      <div style={{ background: "#F4F4F0", border: "2px solid #000", padding: 16 }}>
         <div className="flex justify-between items-center mb-4">
          <div style={{ fontSize: 14, fontWeight: 900, textTransform: "uppercase" }}>Upload Track</div>
          <button onClick={() => setMode("library")} disabled={uploading} style={btnGhost}>Back to Library</button>
        </div>
        
        <div className="space-y-4">
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 4 }}>MP3 File (Max 20MB)</label>
            <input type="file" accept="audio/mpeg,audio/mp3" onChange={handleFileSelect} disabled={uploading} style={{ width: "100%", padding: 8, border: "2px solid #000", background: "#fff", fontSize: 12 }} />
          </div>
          <div>
             <label style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 4 }}>Track Title *</label>
             <input type="text" value={uploadTitle} onChange={e => setUploadTitle(e.target.value)} disabled={uploading} className={inputCls} style={inpStyle} placeholder="e.g. Techno Intro" />
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
            <input type="checkbox" checked={uploadRights} onChange={e => setUploadRights(e.target.checked)} disabled={uploading} style={{ marginTop: 2 }} />
            <span>I confirm I have the necessary rights or licenses to use this audio for the event.</span>
          </label>
          
          {uploading ? (
            <div style={{ background: "#fff", border: "2px solid #000", padding: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>Uploading... {progress}%</div>
              <div style={{ width: "100%", background: "#eee", height: 8 }}>
                <div style={{ width: `${progress}%`, background: "#23A094", height: "100%" }} />
              </div>
            </div>
          ) : (
            <button onClick={handleUpload} disabled={!uploadFile || !uploadTitle.trim() || !uploadRights} style={{ ...btnPrimary, width: "100%" }}>
              Upload Track
            </button>
          )}
        </div>
      </div>
    );
  }

  if (mode === "editor" && activeTrack) {
    const maxStart = Math.max(0, activeTrack.durationSec - clipSeconds);
    return (
      <div style={{ background: "#F4F4F0", border: "2px solid #000", padding: 16 }}>
        <div className="flex justify-between items-center mb-4">
          <div style={{ fontSize: 14, fontWeight: 900, textTransform: "uppercase" }}>Select Clip</div>
          <button onClick={() => { stopPreview(); setMode("library"); setBusy(""); }} style={btnGhost}>Back</button>
        </div>
        
        <div style={{ background: "#fff", border: "2px solid #000", padding: 16, marginBottom: 16 }}>
          <div style={{ fontWeight: 900, fontSize: 15, marginBottom: 4 }}>{activeTrack.title}</div>
          <div style={{ fontSize: 12, color: "#666", marginBottom: 16 }}>Total duration: {formatTime(activeTrack.durationSec)}</div>
          
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", marginBottom: 8 }}>Clip Length</div>
            <div className="flex gap-2">
              <button 
                onClick={() => { setClipSeconds(10); setStartSec(Math.max(0, Math.min(startSec, activeTrack.durationSec - 10))); }} 
                style={{ ...btnGhost, background: clipSeconds === 10 ? "#FF90E8" : "#fff" }}
              >
                10 Seconds
              </button>
              <button 
                onClick={() => { setClipSeconds(15); setStartSec(Math.max(0, Math.min(startSec, activeTrack.durationSec - 15))); }} 
                style={{ ...btnGhost, background: clipSeconds === 15 ? "#FF90E8" : "#fff" }}
                disabled={activeTrack.durationSec < 15}
              >
                15 Seconds
              </button>
            </div>
          </div>
          
          <div style={{ marginBottom: 16 }}>
            <div className="flex justify-between" style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", marginBottom: 8 }}>
              <span>Start: {formatTime(startSec)}</span>
              <span>End: {formatTime(startSec + clipSeconds)}</span>
            </div>
            <input type="range" min={0} max={maxStart} step={1} value={startSec} onChange={e => {
              setStartSec(Math.max(0, Number(e.target.value)));
              if (previewing) stopPreview();
            }} style={{ width: "100%", cursor: "pointer" }} />
          </div>
          
          <audio 
            ref={audioRef} 
            src={activeTrack.url} 
            preload="auto" 
            onEnded={stopPreview}
            onTimeUpdate={() => {
              if (previewing && audioRef.current && audioRef.current.currentTime >= startSec + clipSeconds) {
                stopPreview();
              }
            }}
          />
          
          <div className="flex gap-2">
            {previewing ? (
               <button onClick={stopPreview} style={{ ...btnGhost, background: "#FFBE0B" }}>Stop Preview</button>
            ) : (
               <button onClick={playPreview} style={btnGhost}>Play Preview</button>
            )}
          </div>
        </div>
        
        <button onClick={handleSaveSelection} style={{ ...btnPrimary, width: "100%" }}>
          Confirm Selection
        </button>
      </div>
    );
  }

  // View mode
  return (
    <div style={{ background: "#fff", border: "2px solid #000", padding: 16 }}>
      <div style={{ fontSize: 11, fontWeight: 900, textTransform: "uppercase", letterSpacing: 1, marginBottom: 12, color: "#555" }}>Event Music</div>
      
      {music ? (
        <div style={{ background: "#F4F4F0", border: "2px solid #000", padding: 12 }}>
          <div className="flex justify-between items-start mb-2">
            <div>
              <div style={{ fontWeight: 900, fontSize: 14 }}>{music.title}</div>
              <div style={{ fontSize: 11, color: "#666" }}>Clip: {formatTime(music.startSec)} - {formatTime(music.startSec + music.clipSeconds)} ({music.clipSeconds}s)</div>
            </div>
            <button onClick={() => onChange(null)} style={btnDanger} title="Clear music">×</button>
          </div>
          <div className="flex gap-2 mt-3">
             <button onClick={() => {
                setMode("library");
             }} style={btnGhost}>Change Track</button>
          </div>
        </div>
      ) : (
        <div>
          <div style={{ fontSize: 12, color: "#666", marginBottom: 12 }}>No music selected for this event. Add a track to play on the event page.</div>
          <button onClick={() => setMode("library")} disabled={disabled} style={btnPrimary}>+ Choose Track</button>
        </div>
      )}
    </div>
  );
}
