import { useRef, useState } from "react";
import { uploadCarouselImage, type EventOptions } from "@/lib/meta-ads";

export default function MetaPostUpload({ options, onCommit }: {
  options: EventOptions; onCommit: (o: EventOptions) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <div style={{ marginTop: 8 }}>
    {options.postUpload && <>
      <img src={options.postUpload.url} alt="Selected post" style={{ width: 100, height: 100, objectFit: "contain" }} />
      <div>{options.postUpload.name}</div>
      <button type="button" disabled={busy} onClick={() => onCommit({ ...options, postUpload: null })}>Use Drive poster instead</button>
    </>}
    <input ref={picker} type="file" accept="image/jpeg,image/png" hidden onChange={async e => {
      const file = e.target.files?.[0]; e.target.value = "";
      if (!file) return;
      setBusy(true); setError("");
      try { const postUpload = await uploadCarouselImage(file); onCommit({ ...options, postUpload, enablePost: true }); }
      catch (err) { setError(err instanceof Error ? err.message : "Post upload failed."); }
      finally { setBusy(false); }
    }} />
    <button type="button" disabled={busy} onClick={() => picker.current?.click()}>
      {busy ? "Uploading…" : "Upload square post"}
    </button>
    <div style={{ fontSize: 11 }}>Single JPG/PNG, up to 30 MB. Original quality; no carousel required.</div>
    {error && <p role="alert" style={{ color: "#b91c1c" }}>{error}</p>}
  </div>;
}
