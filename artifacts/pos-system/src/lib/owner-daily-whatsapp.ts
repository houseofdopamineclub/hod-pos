import { auth } from "./firebase";

export const OWNER_DAILY_WHATSAPP_ENDPOINT =
  "https://asia-south1-hod-tickets.cloudfunctions.net/ownerDailyWhatsAppAdmin";

const TIMEOUT_MS = 15_000;

export type OwnerDailyWhatsAppSettings = {
  enabled: boolean;
  recipient: string;
  templateName: string;
  templateLanguage: string;
  recipientConsent: boolean;
  templateConfirmed: boolean;
};

export type OwnerDailyWhatsAppLastRun = {
  night: string;
  status: string;
  at: string;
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
  recipient: "",
  templateName: "",
  templateLanguage: "",
  recipientConsent: false,
  templateConfirmed: false,
};

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function protocolError(message: string): OwnerDailyWhatsAppApiError {
  return new OwnerDailyWhatsAppApiError("invalid_response", 200, message);
}

function parseSettings(value: unknown): OwnerDailyWhatsAppSettings {
  if (!isRecord(value)
      || typeof value.enabled !== "boolean"
      || typeof value.recipient !== "string"
      || typeof value.templateName !== "string"
      || typeof value.templateLanguage !== "string"
      || typeof value.recipientConsent !== "boolean"
      || typeof value.templateConfirmed !== "boolean") {
    throw protocolError("The owner daily WhatsApp endpoint returned invalid settings.");
  }
  return {
    enabled: value.enabled,
    recipient: value.recipient,
    templateName: value.templateName,
    templateLanguage: value.templateLanguage,
    recipientConsent: value.recipientConsent,
    templateConfirmed: value.templateConfirmed,
  };
}

function parseLastRun(value: unknown): OwnerDailyWhatsAppLastRun | null {
  if (value === null) return null;
  if (!isRecord(value)
      || typeof value.night !== "string"
      || typeof value.status !== "string"
      || typeof value.at !== "string"
      || (value.errorCode !== undefined && typeof value.errorCode !== "string")) {
    throw protocolError("The owner daily WhatsApp endpoint returned invalid run status.");
  }
  return {
    night: value.night,
    status: value.status,
    at: value.at,
    ...(value.errorCode !== undefined ? { errorCode: value.errorCode } : {}),
  };
}

function parseSettingsResponse(value: JsonRecord): OwnerDailyWhatsAppSettingsResponse {
  if (!("settings" in value) || !("lastRun" in value)) {
    throw protocolError("The owner daily WhatsApp endpoint returned an incomplete settings response.");
  }
  return {
    settings: parseSettings(value.settings),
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
  return json;
}

/**
 * E.164 is deliberately checked at the UI boundary as well as by the
 * function. A disabled draft may remain empty or incomplete so it can be
 * disabled and saved without losing the operator's draft.
 */
export function isE164Recipient(recipient: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(recipient);
}

export function validateOwnerDailyWhatsAppSettings(
  settings: OwnerDailyWhatsAppSettings,
): string[] {
  if (!settings.enabled) return [];
  const errors: string[] = [];
  if (!isE164Recipient(settings.recipient)) {
    errors.push("Recipient must be an E.164 number, for example +919876543210.");
  }
  if (!settings.recipientConsent) {
    errors.push("Confirm that the WhatsApp recipient has opted in.");
  }
  if (!settings.templateConfirmed) {
    errors.push("Confirm that the approved template is ready for this use.");
  }
  return errors;
}

export async function serverGetOwnerDailyWhatsApp(): Promise<OwnerDailyWhatsAppSettingsResponse> {
  const json = await post({ action: "get" });
  return parseSettingsResponse(json);
}

export async function serverSaveOwnerDailyWhatsApp(
  settings: OwnerDailyWhatsAppSettings,
): Promise<OwnerDailyWhatsAppSettingsResponse> {
  const json = await post({ action: "save", ...settings });
  return parseSettingsResponse(json);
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