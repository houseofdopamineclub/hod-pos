import { auth } from "./firebase";
import { HOD_API_BASE } from "./hod-api";

export const OWNER_DAILY_WHATSAPP_ENDPOINT = `${HOD_API_BASE}/ownerDailyWhatsAppAdmin`;

const TIMEOUT_MS = 15_000;
const SETTINGS_SCHEMA_VERSION = 2;
export const OWNER_DAILY_WHATSAPP_TEMPLATE_NAME = "hod_owner_morning_sales_v3";
export const OWNER_DAILY_WHATSAPP_TEMPLATE_LANGUAGE = "en";
export const LEGACY_OWNER_DAILY_WHATSAPP_TEMPLATE_NAME = "hod_owner_morning_sales";
export const PREVIOUS_OWNER_DAILY_WHATSAPP_TEMPLATE_NAME = "hod_owner_morning_sales_v2";
export const LEGACY_OWNER_DAILY_WHATSAPP_TEMPLATE_NAMES = [
  LEGACY_OWNER_DAILY_WHATSAPP_TEMPLATE_NAME,
  PREVIOUS_OWNER_DAILY_WHATSAPP_TEMPLATE_NAME,
] as const;

export type OwnerDailyWhatsAppRecipient = {
  phone: string;
  consent: boolean;
};

export type OwnerDailyWhatsAppSettings = {
  enabled: boolean;
  recipients: OwnerDailyWhatsAppRecipient[];
  templateName: string;
  templateLanguage: string;
  templateConfirmed: boolean;
  revision: number;
};

export type OwnerDailyWhatsAppLastRun = {
  night: string;
  status: string;
  at: string;
  reportStatus?: string;
  recipients?: Array<{ phone: string; status: string; errorCode?: string }>;
  errorCode?: string;
};

export type OwnerDailyWhatsAppPreview = {
  night: string;
  text: string;
  status: string;
  generatedAt: string;
  sourceUpdatedAt: string | null;
};

export type OwnerDailyWhatsAppSettingsResponse = {
  schemaVersion: number;
  revision: number;
  storageSchemaVersion: number;
  capabilities: {
    multiRecipient: boolean;
    maxRecipients: number;
  };
  settings: OwnerDailyWhatsAppSettings;
  lastRun: OwnerDailyWhatsAppLastRun | null;
};

export class OwnerDailyWhatsAppApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "OwnerDailyWhatsAppApiError";
  }
}

export const DEFAULT_OWNER_DAILY_WHATSAPP_SETTINGS: OwnerDailyWhatsAppSettings = {
  enabled: false,
  recipients: [],
  templateName: "",
  templateLanguage: "",
  templateConfirmed: false,
  revision: 0,
};

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function protocolError(message: string): OwnerDailyWhatsAppApiError {
  return new OwnerDailyWhatsAppApiError("invalid_response", 200, message);
}

function parseSettings(value: unknown, schemaVersion: number): OwnerDailyWhatsAppSettings {
  if (!isRecord(value)
      || typeof value.enabled !== "boolean"
      || typeof value.templateName !== "string"
      || typeof value.templateLanguage !== "string"
      || typeof value.templateConfirmed !== "boolean") {
    throw protocolError("The owner daily WhatsApp endpoint returned invalid settings.");
  }
  let recipients: OwnerDailyWhatsAppRecipient[];
  if (Array.isArray(value.recipients)) {
    recipients = value.recipients.map((row) => {
      if (!isRecord(row) || typeof row.phone !== "string" || typeof row.consent !== "boolean") {
        throw protocolError("The owner daily WhatsApp endpoint returned invalid owner recipients.");
      }
      return { phone: row.phone, consent: row.consent };
    });
  } else if (typeof value.recipient === "string" && typeof value.recipientConsent === "boolean") {
    // The deployed singleton function is readable during rollout. It is
    // projected to one row, but never sent back to that endpoint as a list.
    recipients = [{ phone: value.recipient, consent: value.recipientConsent }];
  } else {
    throw protocolError("The owner daily WhatsApp endpoint returned invalid owner recipients.");
  }
  if (recipients.length > 20) {
    throw protocolError("The owner daily WhatsApp endpoint returned too many owner recipients.");
  }
  const revision = value.revision === undefined && schemaVersion < SETTINGS_SCHEMA_VERSION
    ? 0
    : value.revision;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 0) {
    throw protocolError("The owner daily WhatsApp endpoint returned invalid settings revision.");
  }
  return {
    enabled: value.enabled,
    recipients,
    templateName: value.templateName,
    templateLanguage: value.templateLanguage,
    templateConfirmed: value.templateConfirmed,
    revision,
  };
}

function parseLastRun(value: unknown): OwnerDailyWhatsAppLastRun | null {
  if (value === null) return null;
  if (!isRecord(value)
      || typeof value.night !== "string"
      || typeof value.status !== "string"
      || typeof value.at !== "string"
      || (value.reportStatus !== undefined && typeof value.reportStatus !== "string")
      || (value.recipients !== undefined && (!Array.isArray(value.recipients)
        || value.recipients.some((row) => !isRecord(row)
          || typeof row.phone !== "string"
          || typeof row.status !== "string"
          || (row.errorCode !== undefined && typeof row.errorCode !== "string"))))
      || (value.errorCode !== undefined && typeof value.errorCode !== "string")) {
    throw protocolError("The owner daily WhatsApp endpoint returned invalid run status.");
  }
  return {
    night: value.night,
    status: value.status,
    at: value.at,
    ...(value.reportStatus !== undefined ? { reportStatus: value.reportStatus } : {}),
    ...(value.recipients !== undefined
      ? {
        recipients: value.recipients.map((row) => ({
          phone: String((row as JsonRecord).phone),
          status: String((row as JsonRecord).status),
          ...((row as JsonRecord).errorCode !== undefined
            ? { errorCode: String((row as JsonRecord).errorCode) } : {}),
        })),
      }
      : {}),
    ...(value.errorCode !== undefined ? { errorCode: value.errorCode } : {}),
  };
}

function parseSettingsResponse(value: JsonRecord): OwnerDailyWhatsAppSettingsResponse {
  if (!("settings" in value) || !("lastRun" in value)) {
    throw protocolError("The owner daily WhatsApp endpoint returned an incomplete settings response.");
  }
  const schemaVersion = typeof value.schemaVersion === "number" ? value.schemaVersion : 1;
  const responseRevision = value.revision;
  const storageSchemaVersion = typeof value.storageSchemaVersion === "number"
    ? value.storageSchemaVersion
    : schemaVersion;
  const rawCapabilities = isRecord(value.capabilities) ? value.capabilities : null;
  const rawMaxRecipients = rawCapabilities?.maxRecipients;
  const capabilities = schemaVersion === SETTINGS_SCHEMA_VERSION
    && rawCapabilities?.multiRecipient === true
    && typeof rawMaxRecipients === "number"
    && Number.isInteger(rawMaxRecipients)
    && rawMaxRecipients > 0
    && rawMaxRecipients <= 20
    ? {
      multiRecipient: true,
      maxRecipients: rawMaxRecipients,
    }
    : { multiRecipient: false, maxRecipients: 1 };
  const settings = parseSettings(value.settings, schemaVersion);
  const revision = typeof responseRevision === "number" && Number.isInteger(responseRevision)
    ? responseRevision
    : settings.revision;
  if (revision !== settings.revision) {
    throw protocolError("The owner daily WhatsApp endpoint returned mismatched settings revision.");
  }
  return {
    schemaVersion,
    revision,
    storageSchemaVersion,
    capabilities,
    settings,
    lastRun: parseLastRun(value.lastRun),
  };
}

function parsePreview(value: unknown): OwnerDailyWhatsAppPreview {
  if (!isRecord(value)
      || typeof value.night !== "string"
      || typeof value.text !== "string"
      || typeof value.status !== "string"
      || typeof value.generatedAt !== "string"
      || (value.sourceUpdatedAt !== null && typeof value.sourceUpdatedAt !== "string")) {
    throw protocolError("The owner daily WhatsApp endpoint returned invalid preview data.");
  }
  return {
    night: value.night,
    text: value.text,
    status: value.status,
    generatedAt: value.generatedAt,
    sourceUpdatedAt: value.sourceUpdatedAt,
  };
}

function messageForApiError(code: string, status: number): string {
  if (code === "settings_conflict") {
    return "These settings changed in another Boss tab. Reload the current settings, review your edits, and save again.";
  }
  if (code === "legacy_client_unsupported" || code === "backend_upgrade_required") {
    return "The backend must be updated before this multi-recipient list can be saved. Update the backend first; no list was written.";
  }
  if (
    status === 404
    || status >= 500
    || status === 0
    || code === "network"
    || code === "timeout"
    || code === "not_found"
    || code === "function_not_found"
    || code === "service_unavailable"
  ) {
    return "The ownerDailyWhatsAppAdmin endpoint is not deployed or unavailable. No fallback success was reported.";
  }
  if (code === "forbidden" || status === 401 || status === 403) {
    return "The ownerDailyWhatsAppAdmin endpoint denied this Boss request.";
  }
  return `The ownerDailyWhatsAppAdmin endpoint rejected the request (${code}).`;
}

let lastServerSchemaVersion = 0;
let lastServerCapabilities = { multiRecipient: false, maxRecipients: 1 };

async function post(body: Record<string, unknown>): Promise<JsonRecord> {
  const user = auth.currentUser;
  if (!user) {
    throw new OwnerDailyWhatsAppApiError(
      "forbidden",
      401,
      "Boss login is required for ownerDailyWhatsAppAdmin.",
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  let json: unknown = null;
  try {
    const bearer = await user.getIdToken();
    response = await fetch(OWNER_DAILY_WHATSAPP_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
    try {
      json = await response.json();
    } catch {
      json = null;
    }
  } catch (error) {
    const code = error instanceof DOMException && error.name === "AbortError"
      ? "timeout"
      : "network";
    throw new OwnerDailyWhatsAppApiError(code, 0, messageForApiError(code, 0));
  } finally {
    clearTimeout(timeout);
  }

  const returnedCode = isRecord(json) && typeof json.error === "string"
    ? json.error
    : `http_${response.status}`;
  if (!response.ok || !isRecord(json) || json.ok !== true) {
    throw new OwnerDailyWhatsAppApiError(
      returnedCode,
      response.status,
      messageForApiError(returnedCode, response.status),
    );
  }
  // Only parsed settings responses establish capabilities. Preview has no
  // capability payload and must not invalidate a successful GET handshake.
  return json;
}

/**
 * E.164 is deliberately checked at the UI boundary as well as by the
 * function. A disabled draft may remain empty or incomplete so it can be
 * disabled and saved without losing the operator's draft.
 */
export function isE164Recipient(recipient: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(normalizeRecipient(recipient));
}

export function normalizeRecipient(recipient: string): string {
  return recipient.replace(/[\s()-]/g, "");
}

export function validateOwnerDailyWhatsAppSettings(
  settings: OwnerDailyWhatsAppSettings,
): string[] {
  if (!settings.enabled) return [];
  const errors: string[] = [];
  if (settings.recipients.length === 0) {
    errors.push("Add at least one WhatsApp owner before enabling the report.");
  }
  const seen = new Set<string>();
  settings.recipients.forEach((recipient, index) => {
    const normalized = normalizeRecipient(recipient.phone);
    if (!isE164Recipient(recipient.phone)) {
      errors.push(`Owner ${index + 1} must use E.164 format, for example +919876543210.`);
    } else if (seen.has(normalized)) {
      errors.push(`Owner ${index + 1} duplicates another WhatsApp number.`);
    } else {
      seen.add(normalized);
    }
    if (!recipient.consent) {
      errors.push(`Confirm WhatsApp opt-in for owner ${index + 1}.`);
    }
  });
  if (settings.recipients.length > 20) {
    errors.push("A maximum of 20 WhatsApp owners is supported.");
  }
  if (LEGACY_OWNER_DAILY_WHATSAPP_TEMPLATE_NAMES.includes(
    settings.templateName as typeof LEGACY_OWNER_DAILY_WHATSAPP_TEMPLATE_NAMES[number],
  )) {
    errors.push(`Template update required: use ${OWNER_DAILY_WHATSAPP_TEMPLATE_NAME} for the 16-parameter report.`);
  }
  if (!settings.templateConfirmed) {
    errors.push("Confirm that the approved template is ready for this use.");
  }
  return errors;
}

export async function serverGetOwnerDailyWhatsApp(): Promise<OwnerDailyWhatsAppSettingsResponse> {
  const json = await post({ action: "get" });
  const response = parseSettingsResponse(json);
  lastServerSchemaVersion = response.schemaVersion;
  lastServerCapabilities = response.capabilities;
  return response;
}

export async function serverSaveOwnerDailyWhatsApp(
  settings: OwnerDailyWhatsAppSettings,
  mode: "normal" | "disable" = "normal",
): Promise<OwnerDailyWhatsAppSettingsResponse> {
  if (lastServerSchemaVersion < SETTINGS_SCHEMA_VERSION) {
    throw new OwnerDailyWhatsAppApiError(
      "backend_upgrade_required",
      409,
      messageForApiError("backend_upgrade_required", 409),
    );
  }
  if (!lastServerCapabilities.multiRecipient || lastServerCapabilities.maxRecipients > 20) {
    throw new OwnerDailyWhatsAppApiError(
      "backend_upgrade_required",
      409,
      messageForApiError("backend_upgrade_required", 409),
    );
  }
  if (mode === "normal" && settings.recipients.length > lastServerCapabilities.maxRecipients) {
    throw new OwnerDailyWhatsAppApiError(
      "too_many_recipients", 400,
      `This backend supports at most ${lastServerCapabilities.maxRecipients} owners.`,
    );
  }
  const json = await post({
    action: "save",
    ...settings,
    ...(mode === "normal" ? { expectedRevision: settings.revision } : {}),
    ...(mode === "disable" ? { disableOnly: true } : {}),
  });
  const response = parseSettingsResponse(json);
  lastServerSchemaVersion = response.schemaVersion;
  lastServerCapabilities = response.capabilities;
  return response;
}

export async function serverPreviewOwnerDailyWhatsApp(
  settings: OwnerDailyWhatsAppSettings,
): Promise<OwnerDailyWhatsAppPreview> {
  const json = await post({ action: "preview", ...settings });
  if (!("preview" in json)) {
    throw protocolError("The owner daily WhatsApp endpoint returned an incomplete preview response.");
  }
  return parsePreview(json.preview);
}