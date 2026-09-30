import { useEffect, useState } from "react";
import {
  monthlyRequest, MONTHLY_TEMPLATE_NAME,
  type MonthlySettings, type MonthlyPreview,
} from "@/lib/owner-monthly-whatsapp";

export default function MonthlyOwnerWhatsAppCard() {
  const [settings, setSettings] = useState<MonthlySettings | null>(null);
  const [preview, setPreview] = useState<MonthlyPreview | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [templateName, setTemplateName] = useState(MONTHLY_TEMPLATE_NAME);
  const [language, setLanguage] = useState("en");
  useEffect(() => {
    let active = true;
    void monthlyRequest({ action: "get" }).then(({ settings: row }) => {
      if (active && row) {
        setSettings(row);
        setTemplateName(row.templateName);
        setLanguage(row.templateLanguage);
        setConfirmed(row.templateConfirmed);
      }
    }).catch((e: unknown) => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, []);
  async function save(enabled: boolean) {
    if (!settings) return;
    if (enabled && (templateName !== MONTHLY_TEMPLATE_NAME || language !== "en" || !confirmed)) {
      setError("The separate Meta monthly template must be approved before enabling.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await monthlyRequest({
        action: "save", enabled, templateName, templateLanguage: language,
        templateConfirmed: enabled && confirmed, expectedRevision: settings.revision,
      });
      setSettings(result.settings || null);
      setNotice(enabled ? "Monthly schedule enabled. No message was sent now." : "Monthly schedule disabled; daily unchanged.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  async function showPreview() {
    setBusy(true); setError(""); setPreview(null);
    try { setPreview((await monthlyRequest({ action: "preview" })).preview || null); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <div style={{ marginTop: 17, padding: 14, border: "2px solid #000", borderRadius: 9, background: "#FFF9E8", fontSize: 12 }}>
    <strong style={{ fontSize: 15 }}>MONTH-END OWNER WHATSAPP — separate from daily</strong>
    <p>On the first morning of the month, the previous month’s operational-night snapshots are totalled. Missing or invalid nights prevent sending. Reports are labelled STALE, not final.</p>
    {settings ? <>
      <p><strong>Schedule: {settings.enabled ? "ENABLED" : "OFF"}</strong> · Uses opted-in daily report recipients only.</p>
      <label>Separate approved template name <input value={templateName}
        onChange={e => { setTemplateName(e.currentTarget.value); setConfirmed(false); }} /></label>
      <label> Language <input value={language}
        onChange={e => { setLanguage(e.currentTarget.value); setConfirmed(false); }} /></label>
      <p><label><input type="checkbox" checked={confirmed}
        onChange={e => setConfirmed(e.currentTarget.checked)} />
        I confirm Meta approved the exact separate monthly 16-parameter template.</label></p>
      <button type="button" disabled={busy} onClick={() => void showPreview()}>PREVIEW MONTH</button>{" "}
      <button type="button" disabled={busy || settings.enabled} onClick={() => void save(true)}>ENABLE MONTHLY</button>{" "}
      <button type="button" disabled={busy || !settings.enabled} onClick={() => void save(false)}>DISABLE MONTHLY</button>
    </> : <button type="button" onClick={() => { setError(""); void monthlyRequest({ action: "get" }).then(r => setSettings(r.settings || null)).catch(e => setError(String(e))); }}>RETRY MONTHLY SETTINGS</button>}
    {error ? <p role="alert" style={{ color: "#9F1B1B" }}>{error}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {preview ? <div role="status">
      <strong>{preview.month}: {preview.status}</strong>
      {preview.missing.length || preview.invalid.length ? <p>Not ready: {preview.missing.length} missing nights, {preview.invalid.length} invalid nights. No complete monthly message can be sent.</p> : null}
      <p>Oldest snapshot: {preview.sourceUpdatedAt || "Not available"}</p>
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{preview.text}</pre>
    </div> : null}
  </div>;
}