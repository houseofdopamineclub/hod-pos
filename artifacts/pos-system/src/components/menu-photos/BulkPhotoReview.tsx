import { useEffect, useMemo, useRef, useState } from "react";
import { normalizePhotoName, prepareMenuPhoto, readPhotoZip, uploadMenuPhoto } from "@/lib/menu-photos";
import type { VenueMenuCategory } from "@/lib/venue-menu";
import {
  itemKey, listItemRefs, matchPhotoFiles, validateReview,
  type MenuPhotoFit, type PhotoMatchStatus,
} from "@/lib/menu-photo-model";
import PhotoModalShell, { INK, PINK, TEAL, ORANGE, RED, btn } from "./PhotoModalShell";

interface Props {
  tabLabel: string;
  draft: VenueMenuCategory[];
  onClose: () => void;
  /** Applies one uploaded photo to the DRAFT, located by category+name key. Returns false if the item vanished. */
  onApplyOne: (key: string, url: string, fit: MenuPhotoFit) => boolean;
}

interface Row {
  file: File;
  status: PhotoMatchStatus;
  target: string | null;
  candidates: string[];
  replace: boolean;
  thumb: string;
  result?: "done" | "failed" | "skipped";
  error?: string;
}

const STATUS_STYLE: Record<PhotoMatchStatus, { bg: string; label: string }> = {
  exact: { bg: TEAL, label: "Exact match" },
  ambiguous: { bg: "#F2C744", label: "Several items — pick one" },
  conflict: { bg: ORANGE, label: "Duplicate file — pick one" },
  unmatched: { bg: "#E8E8E2", label: "No match — pick or skip" },
};

export default function BulkPhotoReview({ tabLabel, draft, onClose, onApplyOne }: Props) {
  const [phase, setPhase] = useState<"pick" | "reading" | "review" | "uploading" | "done">("pick");
  const [rows, setRows] = useState<Row[]>([]);
  const [fit, setFit] = useState<MenuPhotoFit>("cover");
  const [err, setErr] = useState("");
  const [progress, setProgress] = useState(0);
  const cancelRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const thumbsRef = useRef<string[]>([]);

  useEffect(() => () => { thumbsRef.current.forEach((u) => URL.revokeObjectURL(u)); }, []);

  const refs = useMemo(() => listItemRefs(draft), [draft]);
  const photoKeys = useMemo(() => new Set(refs.filter((r) => r.hasPhoto).map((r) => itemKey(r.cat, r.n))), [refs]);
  const labelFor = (k: string) => { const r = refs.find((x) => itemKey(x.cat, x.n) === k); return r ? `${r.n} — ${r.cat}` : k; };

  const loadZip = async (f: File | undefined) => {
    if (!f) return;
    setErr(""); setPhase("reading");
    try {
      const files = await readPhotoZip(f);
      if (files.length === 0) { setErr("No images found in that ZIP."); setPhase("pick"); return; }
      const matched = matchPhotoFiles(files, draft, normalizePhotoName);
      const next = matched.map((m) => {
        const thumb = URL.createObjectURL(m.file);
        thumbsRef.current.push(thumb);
        return { ...m, replace: false, thumb };
      });
      setRows(next);
      setPhase("review");
    } catch (e: unknown) {
      setErr(`Couldn't read ZIP: ${(e as Error)?.message || e}`);
      setPhase("pick");
    }
  };

  const patch = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));

  const assigned = rows.filter((r) => r.target);
  const validation = validateReview(rows.map((r) => ({ target: r.target, replace: r.replace, fileName: r.file.name })), photoKeys);
  const counts = rows.reduce((a, r) => { a[r.status]++; return a; }, { exact: 0, ambiguous: 0, conflict: 0, unmatched: 0 } as Record<PhotoMatchStatus, number>);

  const start = async () => {
    if (!validation.ok || assigned.length === 0) return;
    cancelRef.current = false;
    setPhase("uploading"); setProgress(0);
    let n = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.target) continue;
      if (cancelRef.current) { patch(i, { result: "skipped" }); continue; }
      try {
        const blob = await prepareMenuPhoto(r.file, { fit });
        const url = await uploadMenuPhoto(blob);
        const ok = onApplyOne(r.target, url, fit);
        patch(i, ok ? { result: "done" } : { result: "failed", error: "Item no longer in draft (renamed/deleted?)" });
      } catch (e: unknown) {
        patch(i, { result: "failed", error: (e as Error)?.message || String(e) });
      }
      n++; setProgress(n);
    }
    setPhase("done");
  };

  const doneCount = rows.filter((r) => r.result === "done").length;
  const failCount = rows.filter((r) => r.result === "failed").length;
  const skipCount = rows.filter((r) => r.result === "skipped").length;
  const busy = phase === "uploading" || phase === "reading";

  const footer = (() => {
    if (phase === "review") return <>
      <span style={{ marginRight: "auto", fontSize: 12, fontWeight: 800, alignSelf: "center" }}>{assigned.length} of {rows.length} will upload</span>
      <button data-testid="button-bulk-cancel" style={btn("#fff")} onClick={onClose}>Cancel</button>
      <button data-testid="button-bulk-confirm" style={btn(TEAL, "#fff", !validation.ok || assigned.length === 0)} disabled={!validation.ok || assigned.length === 0} onClick={() => void start()}>
        Confirm & upload {assigned.length}
      </button>
    </>;
    if (phase === "uploading") return <>
      <span style={{ marginRight: "auto", fontSize: 12, fontWeight: 800, alignSelf: "center" }}>Uploading {progress} / {assigned.length}</span>
      <button data-testid="button-bulk-stop" style={btn(ORANGE)} onClick={() => { cancelRef.current = true; }}>Cancel remaining</button>
    </>;
    if (phase === "done") return <button data-testid="button-bulk-close" style={btn(PINK)} onClick={onClose}>Back to editor</button>;
    return null;
  })();

  return (
    <PhotoModalShell testId="dialog-bulk-photos" width={860} onClose={onClose} closeDisabled={busy}
      title={`Bulk photos — ${tabLabel} tab only`}
      subtitle="Matches against this tab's draft. Do one tab at a time: upload, PUBLISH, then switch tabs."
      footer={footer}>
      <input ref={inputRef} type="file" accept=".zip,application/zip" hidden data-testid="input-bulk-zip"
        onChange={(e) => { void loadZip(e.target.files?.[0]); e.target.value = ""; }} />

      {(phase === "pick" || phase === "reading") && (
        <div style={{ textAlign: "center", padding: "28px 12px", border: `2px dashed ${INK}`, borderRadius: 12, background: "#fff" }}>
          <div style={{ fontWeight: 900, fontSize: 14, textTransform: "uppercase" }}>Choose a ZIP of photos</div>
          <div style={{ fontSize: 12, fontWeight: 600, color: "#3D3D3D", margin: "8px auto 16px", maxWidth: 440 }}>
            Name each file exactly like the menu item, e.g. <b>Paneer Tikka.jpg</b>. Case, punctuation and extension are ignored. Nothing uploads until you confirm the review.
          </div>
          <button data-testid="button-bulk-pick" style={btn(PINK, INK, busy)} disabled={busy} onClick={() => inputRef.current?.click()}>
            {phase === "reading" ? "Reading ZIP…" : "Choose ZIP"}
          </button>
          {err && <div data-testid="text-bulk-error" style={{ marginTop: 12, color: RED, fontWeight: 800, fontSize: 12 }}>{err}</div>}
        </div>
      )}

      {phase !== "pick" && phase !== "reading" && (
        <>
          <div data-testid="text-bulk-total" style={{ fontSize: 12, fontWeight: 800, marginBottom: 8 }}>
            {rows.length} image{rows.length !== 1 ? "s" : ""} read from ZIP — every one is listed below, matched or not. Items on other tabs show as no match: reuse this same ZIP after switching tabs.
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10, alignItems: "center" }}>
            {(Object.keys(STATUS_STYLE) as PhotoMatchStatus[]).map((s) => (
              <span key={s} data-testid={`count-${s}`} style={{ fontSize: 11, fontWeight: 900, padding: "4px 8px", border: `2px solid ${INK}`, borderRadius: 6, background: STATUS_STYLE[s].bg, color: s === "exact" ? "#fff" : INK, textTransform: "uppercase" }}>
                {counts[s]} {s}
              </span>
            ))}
            <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
              {(["cover", "contain"] as MenuPhotoFit[]).map((f) => (
                <button key={f} data-testid={`button-bulk-fit-${f}`} disabled={phase !== "review"} onClick={() => setFit(f)}
                  style={{ ...btn(fit === f ? INK : "#fff", fit === f ? "#fff" : INK), minHeight: 36, padding: "6px 10px" }}>
                  {f === "cover" ? "Crop to fill" : "Fit whole"}
                </button>
              ))}
            </span>
          </div>

          {phase === "done" && (
            <div data-testid="text-bulk-summary" style={{ marginBottom: 10, padding: "10px 12px", border: `2px solid ${INK}`, borderRadius: 8, background: failCount ? "#FFE9E5" : "#E3F5F2", fontWeight: 800, fontSize: 13 }}>
              {doneCount} added to draft{failCount ? ` · ${failCount} failed` : ""}{skipCount ? ` · ${skipCount} cancelled` : ""}. Tap PUBLISH to make them live.
            </div>
          )}
          {phase === "review" && !validation.ok && (
            <div data-testid="text-bulk-validation" style={{ marginBottom: 10, padding: "8px 10px", border: `2px solid ${INK}`, borderRadius: 8, background: "#FFF3C4", fontSize: 12, fontWeight: 700 }}>
              {validation.errors.slice(0, 4).map((e) => <div key={e}>{e}</div>)}
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {rows.map((r, i) => {
              const st = STATUS_STYLE[r.status];
              const hasExisting = !!r.target && photoKeys.has(r.target);
              const options = r.candidates.length > 1 ? r.candidates : refs.map((x) => itemKey(x.cat, x.n));
              return (
                <div key={r.file.name + i} data-testid={`row-bulk-${i}`}
                  style={{ display: "flex", alignItems: "center", gap: 10, padding: 8, background: "#fff", border: `2px solid ${INK}`, borderRadius: 10, flexWrap: "wrap", opacity: !r.target && phase !== "review" ? 0.5 : 1 }}>
                  <img src={r.thumb} alt="" width={56} height={56} loading="lazy" decoding="async"
                    style={{ width: 56, height: 56, objectFit: fit, borderRadius: 8, border: `2px solid ${INK}`, background: "#F4F4F0", flexShrink: 0 }} />
                  <div style={{ flex: "1 1 160px", minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 800, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.file.name}</div>
                    <span style={{ display: "inline-block", marginTop: 4, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1.5px solid ${INK}`, borderRadius: 5, background: st.bg, color: r.status === "exact" ? "#fff" : INK, textTransform: "uppercase" }}>{st.label}</span>
                  </div>
                  <select data-testid={`select-bulk-target-${i}`} disabled={phase !== "review"} value={r.target || ""}
                    onChange={(e) => patch(i, { target: e.target.value || null, replace: false })}
                    style={{ flex: "2 1 220px", minHeight: 44, border: `2px solid ${INK}`, borderRadius: 8, padding: "0 8px", fontWeight: 700, fontSize: 13, background: "#fff" }}>
                    <option value="">— Skip this file —</option>
                    {options.map((k) => <option key={k} value={k}>{labelFor(k)}{photoKeys.has(k) ? " (has photo)" : ""}</option>)}
                  </select>
                  {hasExisting && phase === "review" && (
                    <label data-testid={`toggle-bulk-replace-${i}`} style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 44, padding: "0 10px", border: `2px solid ${INK}`, borderRadius: 8, background: r.replace ? PINK : "#fff", fontSize: 11, fontWeight: 900, textTransform: "uppercase", cursor: "pointer" }}>
                      <input type="checkbox" checked={r.replace} onChange={(e) => patch(i, { replace: e.target.checked })} style={{ width: 18, height: 18, accentColor: INK }} />
                      Replace existing
                    </label>
                  )}
                  {r.result && (
                    <span data-testid={`status-bulk-${i}`} title={r.error} style={{ fontSize: 11, fontWeight: 900, padding: "4px 8px", border: `2px solid ${INK}`, borderRadius: 6, textTransform: "uppercase", background: r.result === "done" ? TEAL : r.result === "failed" ? RED : "#E8E8E2", color: r.result === "skipped" ? INK : "#fff" }}>
                      {r.result === "done" ? "In draft" : r.result === "failed" ? `Failed${r.error ? `: ${r.error.slice(0, 40)}` : ""}` : "Cancelled"}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </PhotoModalShell>
  );
}
