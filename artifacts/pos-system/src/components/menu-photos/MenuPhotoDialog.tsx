import { useEffect, useRef, useState } from "react";
import { prepareMenuPhoto, uploadMenuPhoto } from "@/lib/menu-photos";
import type { VenueMenuItem } from "@/lib/venue-menu";
import type { MenuPhotoFit } from "@/lib/menu-photo-model";
import PhotoModalShell, { INK, PINK, TEAL, ORANGE, RED, btn } from "./PhotoModalShell";

interface Props {
  item: VenueMenuItem;
  categoryName: string;
  onClose: () => void;
  /** Called after upload succeeds — caller writes the DRAFT only. */
  onApply: (url: string, fit: MenuPhotoFit) => void;
  /** Clears draft photo fields only; never deletes the stored image. */
  onRemove: () => void;
}

const clamp = (v: number) => Math.max(0, Math.min(100, v));

export default function MenuPhotoDialog({ item, categoryName, onClose, onApply, onRemove }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [fit, setFit] = useState<MenuPhotoFit>(item.imageFit || "cover");
  const [pos, setPos] = useState({ x: 50, y: 50 });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!f.type.startsWith("image/")) { setErr("That file is not an image."); return; }
    setErr("");
    setFile(f);
    setPos({ x: 50, y: 50 });
    setPreview(URL.createObjectURL(f));
  };

  const shownSrc = preview || item.imageUrl || null;
  const canDrag = !!preview && fit === "cover";

  const onPointerDown = (e: React.PointerEvent) => {
    if (!canDrag) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, x: pos.x, y: pos.y };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const d = drag.current;
    // Dragging right reveals more of the left side → object-position x decreases.
    setPos({ x: clamp(d.x - (e.clientX - d.px) / 2.4), y: clamp(d.y - (e.clientY - d.py) / 2.4) });
  };
  const endDrag = () => { drag.current = null; };

  const save = async () => {
    if (!file || busy) return;
    setBusy(true); setErr("");
    try {
      const blob = await prepareMenuPhoto(file, { fit, x: pos.x / 100, y: pos.y / 100 });
      const url = await uploadMenuPhoto(blob);
      onApply(url, fit);
    } catch (e: unknown) {
      setErr(`Upload failed: ${(e as Error)?.message || e}. Nothing changed — try again.`);
      setBusy(false);
    }
  };

  const tile = (size: number, testId: string) => (
    <div data-testid={testId} style={{ width: size, height: size, flexShrink: 0, border: `2px solid ${INK}`, borderRadius: 10, overflow: "hidden", background: "#F4F4F0", display: "flex", alignItems: "center", justifyContent: "center" }}>
      {shownSrc
        ? <img src={shownSrc} alt="" width={size} height={size} decoding="async" draggable={false}
            style={{ width: "100%", height: "100%", objectFit: fit, objectPosition: preview ? `${pos.x}% ${pos.y}%` : "50% 50%", background: fit === "contain" ? "#fff" : undefined, pointerEvents: "none", userSelect: "none" }} />
        : <span style={{ fontSize: 11, fontWeight: 800, color: "#6B6B63", textTransform: "uppercase" }}>No photo</span>}
    </div>
  );

  return (
    <PhotoModalShell
      testId="dialog-menu-photo"
      title={item.imageUrl ? "Change photo" : "Add photo"}
      subtitle={`${item.n} · ${categoryName} · ₹${item.p}`}
      onClose={onClose}
      closeDisabled={busy}
      footer={<>
        {item.imageUrl && !preview && !confirmRemove && (
          <button data-testid="button-photo-remove" style={{ ...btn(ORANGE), marginRight: "auto" }} disabled={busy} onClick={() => setConfirmRemove(true)}>Remove photo</button>
        )}
        {confirmRemove && (
          <div style={{ marginRight: "auto", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: RED }}>Remove from draft?</span>
            <button data-testid="button-photo-remove-confirm" style={btn(RED, "#fff")} onClick={onRemove}>Yes, remove</button>
            <button data-testid="button-photo-remove-cancel" style={btn("#fff")} onClick={() => setConfirmRemove(false)}>Keep</button>
          </div>
        )}
        <button data-testid="button-photo-pick" style={btn(PINK, INK, busy)} disabled={busy} onClick={() => inputRef.current?.click()}>
          {shownSrc ? "Choose another" : "Choose image"}
        </button>
        <button data-testid="button-photo-save" style={btn(TEAL, "#fff", !file || busy)} disabled={!file || busy} onClick={() => void save()}>
          {busy ? "Uploading…" : "Use this photo"}
        </button>
      </>}>
      <input ref={inputRef} type="file" accept="image/*" hidden data-testid="input-photo-file"
        onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
        <div
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files?.[0]); }}
          style={{ cursor: canDrag ? "grab" : "default", touchAction: canDrag ? "none" : "auto" }}>
          {tile(220, "preview-photo-large")}
          <div style={{ fontSize: 11, fontWeight: 700, color: "#3D3D3D", marginTop: 6, maxWidth: 220 }}>
            {canDrag ? "Drag the photo to reposition the crop." : preview ? "FIT shows the whole image — no crop." : "Drop an image here or tap Choose image."}
          </div>
        </div>

        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 6 }}>Framing</div>
          <div style={{ display: "flex", gap: 6, marginBottom: 14 }}>
            {(["cover", "contain"] as MenuPhotoFit[]).map((f) => (
              <button key={f} data-testid={`button-fit-${f}`} disabled={busy} onClick={() => setFit(f)}
                style={{ ...btn(fit === f ? INK : "#fff", fit === f ? "#fff" : INK), flex: 1 }}>
                {f === "cover" ? "Crop to fill" : "Fit whole"}
              </button>
            ))}
          </div>
          {canDrag && (
            <button data-testid="button-photo-recenter" style={{ ...btn("#fff"), width: "100%", marginBottom: 14 }} onClick={() => setPos({ x: 50, y: 50 })}>Re-centre</button>
          )}

          <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 6 }}>On the customer menu</div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, background: "#fff", border: `2px solid ${INK}`, borderRadius: 12, padding: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 800, textTransform: "uppercase", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.n}</div>
              <div style={{ fontSize: 13, fontWeight: 900, marginTop: 4 }}>₹{item.p}</div>
              <div style={{ marginTop: 6, display: "inline-flex", alignItems: "center", minHeight: 32, padding: "0 14px", background: INK, color: PINK, fontWeight: 900, fontSize: 11, borderRadius: 8 }}>ADD +</div>
            </div>
            {tile(84, "preview-photo-row")}
          </div>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#3D3D3D", marginTop: 10 }}>
            Saved to the draft only. Customers see it after you tap PUBLISH.
          </div>
        </div>
      </div>
      {err && <div data-testid="text-photo-error" style={{ marginTop: 12, padding: "8px 10px", border: `2px solid ${INK}`, background: RED, color: "#fff", fontWeight: 800, fontSize: 12, borderRadius: 8 }}>{err}</div>}
    </PhotoModalShell>
  );
}
