import MonthlyOwnerWhatsAppCard from "./MonthlyOwnerWhatsAppCard";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  DEFAULT_OWNER_DAILY_WHATSAPP_SETTINGS,
  OWNER_DAILY_WHATSAPP_TEMPLATE_LANGUAGE,
  OWNER_DAILY_WHATSAPP_TEMPLATE_NAME,
  OwnerDailyWhatsAppApiError,
  serverGetOwnerDailyWhatsApp,
  serverPreviewOwnerDailyWhatsApp,
  serverSaveOwnerDailyWhatsApp,
  validateOwnerDailyWhatsAppSettings,
  type OwnerDailyWhatsAppLastRun,
  type OwnerDailyWhatsAppPreview,
  type OwnerDailyWhatsAppRecipient,
  type OwnerDailyWhatsAppSettings,
} from "@/lib/owner-daily-whatsapp";

const SHADOW = "3px 3px 0 #000";
const MAX_RECIPIENTS = 20;

const INPUT_STYLE: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "9px 10px",
  border: "2px solid #000",
  borderRadius: 7,
  background: "#F4F4F0",
  color: "#000",
  fontSize: 13,
};

const LABEL_STYLE: CSSProperties = {
  display: "block",
  marginBottom: 5,
  fontSize: 11,
  fontWeight: 900,
  letterSpacing: 0.35,
  textTransform: "uppercase",
};

function sameSettings(
  left: OwnerDailyWhatsAppSettings,
  right: OwnerDailyWhatsAppSettings,
): boolean {
  return left.enabled === right.enabled
    && left.templateName === right.templateName
    && left.templateLanguage === right.templateLanguage
    && left.templateConfirmed === right.templateConfirmed
    && left.recipients.length === right.recipients.length
    && left.recipients.every((recipient, index) => {
      const other = right.recipients[index];
      return !!other && recipient.phone === other.phone && recipient.consent === other.consent;
    });
}

function errorMessage(error: unknown, action: string): string {
  if (error instanceof OwnerDailyWhatsAppApiError) {
    if (error.code === "backend_upgrade_required" || error.code === "legacy_client_unsupported") {
      return "Could not save the owner list. Update the backend first; no list was written.";
    }
    if (error.status === 404 || error.status >= 500 || error.status === 0 || error.code === "network"
        || error.code === "timeout" || error.code === "not_found"
        || error.code === "function_not_found" || error.code === "service_unavailable") {
      return `Could not ${action}. The ownerDailyWhatsAppAdmin endpoint is not deployed or unavailable; no fallback success was reported.`;
    }
    return `Could not ${action}. ${error.message} Error code: ${error.code}.`;
  }
  return `Could not ${action}. ${error instanceof Error ? error.message : "Unexpected endpoint error."}`;
}

function runLabel(lastRun: OwnerDailyWhatsAppLastRun): string {
  return lastRun.status.trim() || "unknown";
}

function blankRecipient(): OwnerDailyWhatsAppRecipient {
  return { phone: "", consent: false };
}

export default function OwnerDailyWhatsAppCard() {
  const [draft, setDraft] = useState<OwnerDailyWhatsAppSettings>(
    DEFAULT_OWNER_DAILY_WHATSAPP_SETTINGS,
  );
  const draftRef = useRef<OwnerDailyWhatsAppSettings>(DEFAULT_OWNER_DAILY_WHATSAPP_SETTINGS);
  const [savedSettings, setSavedSettings] = useState<OwnerDailyWhatsAppSettings | null>(null);
  const [lastRun, setLastRun] = useState<OwnerDailyWhatsAppLastRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [actionError, setActionError] = useState("");
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<OwnerDailyWhatsAppPreview | null>(null);
  const [schemaVersion, setSchemaVersion] = useState(0);
  const [storageSchemaVersion, setStorageSchemaVersion] = useState(2);
  const [multiRecipientCapable, setMultiRecipientCapable] = useState(false);
  const [recipientLimit, setRecipientLimit] = useState(MAX_RECIPIENTS);
  const [conflict, setConflict] = useState(false);
  const [collapsed, setCollapsed] = useState(true);
  const dirtyRef = useRef(false);
  const mountedRef = useRef(true);
  const previewRequestRef = useRef(0);

  const dirty = savedSettings !== null && !sameSettings(draft, savedSettings);

  const load = async () => {
    setLoading(true);
    setLoadError("");
    setActionError("");
    try {
      const result = await serverGetOwnerDailyWhatsApp();
      if (!mountedRef.current) return;
      setLastRun(result.lastRun);
      setSavedSettings(result.settings);
      setSchemaVersion(result.schemaVersion);
      setStorageSchemaVersion(result.storageSchemaVersion);
      setRecipientLimit(result.capabilities.maxRecipients);
      setMultiRecipientCapable(
        result.capabilities.multiRecipient && result.capabilities.maxRecipients <= MAX_RECIPIENTS,
      );
      // Do not clobber a field that the operator edited while the first read
      // was in flight. The server result remains visible as the saved baseline.
      if (!dirtyRef.current) {
        draftRef.current = result.settings;
        setDraft(result.settings);
      }
    } catch (error) {
      if (mountedRef.current) {
        setLoadError(errorMessage(error, "load owner daily WhatsApp settings"));
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
    // This card intentionally reads once per mounted Boss admin surface. It
    // does not poll and toggling the dropdown never causes a network request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeDraft = (patch: Partial<OwnerDailyWhatsAppSettings>) => {
    dirtyRef.current = true;
    setActionError("");
    setNotice("");
    setValidationErrors([]);
    setConflict(false);
    const templateChanged = patch.templateName !== undefined || patch.templateLanguage !== undefined;
    const safePatch = templateChanged
      ? { ...patch, templateConfirmed: false, enabled: false }
      : patch;
    setDraft((previous) => {
      const next = { ...previous, ...safePatch };
      draftRef.current = next;
      return next;
    });
  };

  const changeRecipient = (index: number, patch: Partial<OwnerDailyWhatsAppRecipient>) => {
    const recipients = draftRef.current.recipients.map((recipient, rowIndex) => (
      rowIndex === index ? { ...recipient, ...patch } : recipient
    ));
    changeDraft({ recipients });
  };

  const addRecipient = () => {
    if (draftRef.current.recipients.length >= recipientLimit) {
      setValidationErrors([`A maximum of ${recipientLimit} WhatsApp owners is supported.`]);
      return;
    }
    changeDraft({ recipients: [...draftRef.current.recipients, blankRecipient()] });
  };

  const removeRecipient = (index: number) => {
    changeDraft({
      recipients: draftRef.current.recipients.filter((_recipient, rowIndex) => rowIndex !== index),
    });
  };

  const saveSettings = async (
    settingsToSave: OwnerDailyWhatsAppSettings,
    mode: "normal" | "disable" = "normal",
  ) => {
    const errors = mode === "disable" ? [] : validateOwnerDailyWhatsAppSettings(settingsToSave);
    setValidationErrors(errors);
    setActionError("");
    setNotice("");
    if (errors.length > 0) return;

    const requestDraft = settingsToSave;
    setSaving(true);
    try {
      const result = await serverSaveOwnerDailyWhatsApp(requestDraft, mode);
      if (!mountedRef.current) return;
      setRecipientLimit(result.capabilities.maxRecipients);
      setLastRun(result.lastRun);
      setSavedSettings(result.settings);
      setSchemaVersion(result.schemaVersion);
      setStorageSchemaVersion(result.storageSchemaVersion);
      setMultiRecipientCapable(
        result.capabilities.multiRecipient && result.capabilities.maxRecipients <= MAX_RECIPIENTS,
      );
      // A fast operator may edit while the save is in flight. Never replace
      // those newer edits with the response to an older draft.
      if (sameSettings(draftRef.current, requestDraft)) {
        dirtyRef.current = false;
        draftRef.current = result.settings;
        setDraft(result.settings);
      } else {
        dirtyRef.current = true;
        // Preserve edits made during the request, but base the next save on
        // the revision we just successfully wrote.
        const rebased = { ...draftRef.current, revision: result.settings.revision };
        draftRef.current = rebased;
        setDraft(rebased);
      }
      if (requestDraft.enabled && !result.settings.enabled) {
        setNotice("Owners saved. The schedule was disabled during singleton migration; explicitly re-enable it after reviewing the list.");
      } else {
        setNotice("Owner daily WhatsApp settings saved by the endpoint.");
      }
      setPreview(null);
    } catch (error) {
      if (mountedRef.current) {
        setConflict(error instanceof OwnerDailyWhatsAppApiError && error.code === "settings_conflict");
        setActionError(errorMessage(error, "save owner daily WhatsApp settings"));
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const save = () => {
    void saveSettings(draftRef.current);
  };

  const disableAndSave = () => {
    const disabledDraft = { ...draftRef.current, enabled: false };
    dirtyRef.current = true;
    draftRef.current = disabledDraft;
    setDraft(disabledDraft);
    // The explicit disable route is intentionally allowed through malformed
    // drafts and cannot overwrite a valid recipient list.
    void saveSettings(disabledDraft, "disable");
  };

  const reloadCurrentSettings = () => {
    dirtyRef.current = false;
    setConflict(false);
    setActionError("");
    void load();
  };

  const previewMessage = () => {
    const requestId = previewRequestRef.current + 1;
    previewRequestRef.current = requestId;
    setPreviewing(true);
    setActionError("");
    setNotice("");
    void serverPreviewOwnerDailyWhatsApp(draftRef.current)
      .then((result) => {
        if (mountedRef.current && previewRequestRef.current === requestId) {
          setPreview(result);
        }
      })
      .catch((error: unknown) => {
        if (mountedRef.current && previewRequestRef.current === requestId) {
          setActionError(errorMessage(error, "generate the read-only preview"));
        }
      })
      .finally(() => {
        if (mountedRef.current && previewRequestRef.current === requestId) {
          setPreviewing(false);
        }
      });
  };

  const indicatorEnabled = savedSettings?.enabled ?? draft.enabled;
  const statusText = loading ? "LOADING" : loadError ? "UNAVAILABLE" : indicatorEnabled ? "ENABLED" : "DISABLED";
  const statusBackground = loading || loadError ? "#FFF4D6" : indicatorEnabled ? "#B7F4C0" : "#E8E8E8";
  const legacyBackend = schemaVersion < 2 || !multiRecipientCapable;
  const legacyStorage = storageSchemaVersion < 2;

  return (
    <section
      data-testid="card-owner-daily-whatsapp"
      style={{
        background: "#fff",
        border: "2px solid #000",
        borderRadius: 14,
        padding: 16,
        marginBottom: 18,
        boxShadow: SHADOW,
      }}
    >
      <button
        type="button"
        data-testid="button-toggle-owner-daily-whatsapp"
        aria-expanded={!collapsed}
        aria-controls="owner-daily-whatsapp-body"
        onClick={() => setCollapsed((value) => !value)}
        style={{
          appearance: "none",
          width: "100%",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 14,
          padding: 0,
          border: 0,
          background: "transparent",
          color: "#000",
          textAlign: "left",
          cursor: "pointer",
        }}
      >
        <span>
          <span style={{ display: "block", fontSize: 15, fontWeight: 950, letterSpacing: 0.5 }}>
            OWNER DAILY WHATSAPP
          </span>
          <span style={{ display: "block", fontSize: 12, fontWeight: 700, color: "#5F5F5F", marginTop: 5, maxWidth: 760 }}>
            Read-only preview and settings for the fixed 07:00 Asia/Kolkata run for the previous night.
          </span>
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <span
            data-testid="status-owner-daily-whatsapp-collapsed"
            role="status"
            aria-live="polite"
            style={{
              border: "2px solid #000",
              borderRadius: 999,
              padding: "5px 10px",
              fontSize: 11,
              fontWeight: 900,
              background: statusBackground,
            }}
          >
            {statusText}
            {lastRun ? ` · ${runLabel(lastRun)}` : ""}
          </span>
          <span aria-hidden="true" style={{ fontSize: 20, lineHeight: 1, fontWeight: 950 }}>
            {collapsed ? "⌄" : "⌃"}
          </span>
        </span>
      </button>

      <div id="owner-daily-whatsapp-body" hidden={collapsed}>
        {loadError ? (
          <div
            data-testid="status-owner-daily-whatsapp-load-error"
            role="alert"
            style={{ marginTop: 14, padding: 11, border: "2px solid #000", borderRadius: 9, background: "#FFD6D6", fontSize: 12, fontWeight: 800 }}
          >
            {loadError}
            <button
              type="button"
              data-testid="button-retry-owner-daily-whatsapp"
              onClick={() => { void load(); }}
              disabled={loading}
              style={{ marginLeft: 10, padding: "6px 10px", border: "2px solid #000", borderRadius: 7, background: "#fff", fontWeight: 900, cursor: loading ? "wait" : "pointer" }}
            >
              RETRY
            </button>
          </div>
        ) : null}

        {loading ? (
          <div style={{ marginTop: 14, fontSize: 12, fontWeight: 800 }} role="status">
            Loading saved settings from ownerDailyWhatsAppAdmin…
          </div>
        ) : null}

        {!loading && !loadError ? (
          <div style={{ marginTop: 16 }}>
            <div
              data-testid="status-owner-daily-whatsapp-template-upgrade"
              role="alert"
              style={{ marginBottom: 13, padding: 10, border: "2px solid #000", borderRadius: 8, background: "#FFF4D6", fontSize: 12, fontWeight: 800 }}
            >
              Use the approved 16-parameter template {OWNER_DAILY_WHATSAPP_TEMPLATE_NAME} ({OWNER_DAILY_WHATSAPP_TEMPLATE_LANGUAGE}) before enabling. Meta approval is managed separately; this card never approves it. The old v1/v2 templates cannot be enabled or sent.
            </div>
            {legacyBackend ? (
              <div
                data-testid="status-owner-daily-whatsapp-backend-upgrade"
                role="alert"
                style={{ marginBottom: 13, padding: 10, border: "2px solid #000", borderRadius: 8, background: "#FFF4D6", fontSize: 12, fontWeight: 800 }}
              >
                This backend is still the single-owner version. Update the backend first before saving a multi-owner list; no list will be written by this card.
              </div>
            ) : null}
            {legacyStorage && !legacyBackend ? (
              <div
                data-testid="status-owner-daily-whatsapp-migration"
                role="status"
                style={{ marginBottom: 13, padding: 10, border: "2px solid #000", borderRadius: 8, background: "#FFF4D6", fontSize: 12, fontWeight: 800 }}
              >
                The saved single owner is shown below. The first multi-owner save will disable the schedule and require an explicit re-enable.
              </div>
            ) : null}

            <div style={{ display: "grid", gap: 10 }}>
              {draft.recipients.map((recipient, index) => (
                <div
                  key={`owner-daily-recipient-${index}`}
                  data-testid={`owner-daily-whatsapp-recipient-${index}`}
                  style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 10, alignItems: "end", padding: 11, border: "2px solid #000", borderRadius: 9, background: "#F4F4F0" }}
                >
                  <div>
                    <label htmlFor={`owner-daily-whatsapp-recipient-${index}`} style={LABEL_STYLE}>
                      Owner {index + 1} WhatsApp phone
                    </label>
                    <input
                      id={`owner-daily-whatsapp-recipient-${index}`}
                      data-testid={`input-owner-daily-whatsapp-recipient-${index}`}
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={recipient.phone}
                      onChange={(event) => changeRecipient(index, { phone: event.currentTarget.value })}
                      aria-describedby={`owner-daily-whatsapp-recipient-help-${index}`}
                      style={INPUT_STYLE}
                    />
                    <label style={{ display: "flex", alignItems: "flex-start", gap: 8, marginTop: 9, fontSize: 12, fontWeight: 800 }}>
                      <input
                        data-testid={`checkbox-owner-daily-whatsapp-recipient-consent-${index}`}
                        type="checkbox"
                        checked={recipient.consent}
                        onChange={(event) => changeRecipient(index, { consent: event.currentTarget.checked })}
                        style={{ width: 17, height: 17, margin: 0, accentColor: "#FF90E8" }}
                      />
                      <span>Owner has opted in to receive this summary.</span>
                    </label>
                    <div id={`owner-daily-whatsapp-recipient-help-${index}`} style={{ marginTop: 5, color: "#555", fontSize: 11, fontWeight: 700 }}>
                      E.164 format, such as +919876543210.
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid={`button-remove-owner-daily-whatsapp-recipient-${index}`}
                    aria-label={`Remove owner ${index + 1}`}
                    onClick={() => removeRecipient(index)}
                    style={{ padding: "9px 11px", border: "2px solid #000", borderRadius: 7, background: "#fff", fontWeight: 900, cursor: "pointer" }}
                  >
                    REMOVE
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              data-testid="button-add-owner-daily-whatsapp-recipient"
              onClick={addRecipient}
              disabled={draft.recipients.length >= recipientLimit}
              style={{ marginTop: 10, padding: "9px 12px", border: "2px solid #000", borderRadius: 7, background: "#fff", fontWeight: 900, cursor: draft.recipients.length >= recipientLimit ? "not-allowed" : "pointer" }}
            >
              ADD OWNER ({draft.recipients.length}/{recipientLimit})
            </button>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 13, marginTop: 14 }}>
              <div>
                <label htmlFor="owner-daily-whatsapp-template-name" style={LABEL_STYLE}>Approved template name</label>
                <input
                  id="owner-daily-whatsapp-template-name"
                  data-testid="input-owner-daily-whatsapp-template-name"
                  type="text"
                  value={draft.templateName}
                  placeholder={OWNER_DAILY_WHATSAPP_TEMPLATE_NAME}
                  onChange={(event) => changeDraft({ templateName: event.currentTarget.value })}
                  style={INPUT_STYLE}
                />
              </div>
              <div>
                <label htmlFor="owner-daily-whatsapp-template-language" style={LABEL_STYLE}>Template language</label>
                <input
                  id="owner-daily-whatsapp-template-language"
                  data-testid="input-owner-daily-whatsapp-template-language"
                  type="text"
                  value={draft.templateLanguage}
                  placeholder={OWNER_DAILY_WHATSAPP_TEMPLATE_LANGUAGE}
                  onChange={(event) => changeDraft({ templateLanguage: event.currentTarget.value })}
                  style={INPUT_STYLE}
                />
              </div>
            </div>

            <div style={{ display: "grid", gap: 9, marginTop: 14 }}>
              <label style={{ display: "flex", alignItems: "flex-start", gap: 9, fontSize: 12, fontWeight: 800 }}>
                <input
                  data-testid="checkbox-owner-daily-whatsapp-enabled"
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(event) => changeDraft({ enabled: event.currentTarget.checked })}
                  style={{ width: 17, height: 17, margin: 0, accentColor: "#FF90E8" }}
                />
                <span>Enable the scheduled 07:00 Asia/Kolkata previous-night run.</span>
              </label>
              <label style={{ display: "flex", alignItems: "flex-start", gap: 9, fontSize: 12, fontWeight: 800 }}>
                <input
                  data-testid="checkbox-owner-daily-whatsapp-template-confirmed"
                  type="checkbox"
                  checked={draft.templateConfirmed}
                  onChange={(event) => changeDraft({ templateConfirmed: event.currentTarget.checked })}
                  style={{ width: 17, height: 17, margin: 0, accentColor: "#FF90E8" }}
                />
                <span>Approved WhatsApp template is manually confirmed for this message.</span>
              </label>
            </div>

            {validationErrors.length > 0 ? (
              <div data-testid="status-owner-daily-whatsapp-validation" role="alert" style={{ marginTop: 12, padding: 10, border: "2px solid #000", borderRadius: 8, background: "#FFF4D6", fontSize: 12, fontWeight: 800 }}>
                {validationErrors.map((error) => <div key={error}>{error}</div>)}
              </div>
            ) : null}

            <div style={{ display: "flex", gap: 9, flexWrap: "wrap", marginTop: 14 }}>
              <button
                type="button"
                data-testid="button-save-owner-daily-whatsapp"
                onClick={save}
                disabled={saving}
                style={{ padding: "10px 16px", border: "2px solid #000", borderRadius: 8, background: "#FF90E8", fontWeight: 900, cursor: saving ? "wait" : "pointer" }}
              >
                {saving ? "SAVING…" : "SAVE SETTINGS"}
              </button>
              {draft.enabled ? (
                <button
                  type="button"
                  data-testid="button-disable-owner-daily-whatsapp"
                  onClick={disableAndSave}
                  disabled={saving}
                  style={{ padding: "10px 16px", border: "2px solid #000", borderRadius: 8, background: "#fff", fontWeight: 900, cursor: saving ? "wait" : "pointer" }}
                >
                  DISABLE &amp; SAVE
                </button>
              ) : null}
              <button
                type="button"
                data-testid="button-preview-owner-daily-whatsapp"
                onClick={previewMessage}
                disabled={previewing}
                style={{ padding: "10px 16px", border: "2px solid #000", borderRadius: 8, background: "#fff", fontWeight: 900, cursor: previewing ? "wait" : "pointer" }}
              >
                {previewing ? "PREVIEWING…" : "PREVIEW (NO SEND)"}
              </button>
            </div>

            {dirty ? (
              <div data-testid="status-owner-daily-whatsapp-dirty" role="status" style={{ marginTop: 9, fontSize: 12, fontWeight: 900, color: "#8A3B00" }}>
                UNSAVED CHANGES
              </div>
            ) : null}
            {actionError ? (
              <div data-testid="status-owner-daily-whatsapp-error" role="alert" style={{ marginTop: 10, padding: 10, border: "2px solid #000", borderRadius: 8, background: "#FFD6D6", fontSize: 12, fontWeight: 800 }}>
                {actionError}
                {conflict ? (
                  <button
                    type="button"
                    data-testid="button-reload-owner-daily-whatsapp"
                    onClick={reloadCurrentSettings}
                    disabled={loading || saving}
                    style={{ display: "block", marginTop: 9, padding: "7px 10px", border: "2px solid #000", borderRadius: 7, background: "#fff", fontWeight: 900, cursor: loading || saving ? "wait" : "pointer" }}
                  >
                    RELOAD CURRENT SETTINGS
                  </button>
                ) : null}
              </div>
            ) : null}
            {notice ? (
              <div data-testid="status-owner-daily-whatsapp-notice" role="status" style={{ marginTop: 10, padding: 10, border: "2px solid #000", borderRadius: 8, background: "#B7F4C0", fontSize: 12, fontWeight: 800 }}>
                {notice}
              </div>
            ) : null}

            <div style={{ marginTop: 15, padding: 11, border: "2px solid #000", borderRadius: 9, background: "#F4F4F0", fontSize: 12, fontWeight: 700 }}>
              <div style={{ fontWeight: 950, letterSpacing: 0.3 }}>SALES SNAPSHOT SOURCE</div>
              <div style={{ marginTop: 5 }}>
                IMPORTANT: Existing Boss Sales snapshots provide the amounts. Missing data is sent as Not ready; stale snapshots are labelled with their actual timestamp. This is not a final closing claim.
              </div>
              <div style={{ marginTop: 5 }}>
                Combined = net + entry fee + not redeemed. Door covers are not added.
              </div>
            </div>

            {preview ? (
              <div data-testid="owner-daily-whatsapp-preview" style={{ marginTop: 15, padding: 11, border: "2px solid #000", borderRadius: 9, background: "#fff", fontSize: 12 }}>
                <div style={{ fontWeight: 950, letterSpacing: 0.3 }}>READ-ONLY PREVIEW</div>
                <dl style={{ margin: "8px 0 0", display: "grid", gridTemplateColumns: "minmax(125px, 0.4fr) minmax(0, 1fr)", gap: "5px 10px" }}>
                  <dt style={{ fontWeight: 900 }}>Night</dt><dd style={{ margin: 0 }}>{preview.night}</dd>
                  <dt style={{ fontWeight: 900 }}>Status</dt><dd style={{ margin: 0 }}>{preview.status}</dd>
                  <dt style={{ fontWeight: 900 }}>Generated at</dt><dd style={{ margin: 0, wordBreak: "break-word" }}>{preview.generatedAt}</dd>
                  <dt style={{ fontWeight: 900 }}>Source updated at</dt><dd style={{ margin: 0, wordBreak: "break-word" }}>{preview.sourceUpdatedAt ?? "Not available"}</dd>
                </dl>
                <div style={{ marginTop: 10, fontWeight: 900 }}>Message</div>
                <div style={{ marginTop: 5, padding: 9, border: "2px solid #000", borderRadius: 7, background: "#F4F4F0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                  {preview.text}
                </div>
                <div style={{ marginTop: 8, color: "#555", fontWeight: 700 }}>
                  Preview is read-only and does not send a WhatsApp message.
                </div>
              </div>
            ) : null}

            <div data-testid="owner-daily-whatsapp-last-run" style={{ marginTop: 15, padding: 11, border: "2px solid #000", borderRadius: 9, background: lastRun ? "#E8E8E8" : "#F4F4F0", fontSize: 12, fontWeight: 700 }}>
              <div style={{ fontWeight: 950, letterSpacing: 0.3 }}>LAST RUN</div>
              {lastRun ? (
                <>
                  <div style={{ marginTop: 5 }}>Night: {lastRun.night}</div>
                  <div>Run status: {runLabel(lastRun)}</div>
                  {lastRun.reportStatus ? <div>Report status: {lastRun.reportStatus}</div> : null}
                  <div>At: {lastRun.at}</div>
                  {lastRun.recipients?.map((recipient) => (
                    <div key={`${recipient.phone}-${recipient.status}`}>Owner {recipient.phone}: {recipient.status}</div>
                  ))}
                  {lastRun.errorCode ? <div>Error code: {lastRun.errorCode}</div> : null}
                  <div style={{ marginTop: 7, color: "#555" }}>
                    Accepted means WhatsApp accepted the message request. It is not a delivered or read confirmation.
                  </div>
                </>
              ) : (
                <div style={{ marginTop: 5 }}>No run recorded.</div>
              )}
            </div>
          </div>
        ) : null}
      </div>
      <MonthlyOwnerWhatsAppCard />
    </section>
  );
}