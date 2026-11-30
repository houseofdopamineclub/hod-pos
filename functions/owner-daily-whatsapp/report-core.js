'use strict';

const VENUE_SCHEMA = 17;
const GST_SCHEMA = 20;
const SETTINGS_SCHEMA = 2;
const OWNER_TEMPLATE_NAME = 'hod_owner_morning_sales_v3';
const LEGACY_TEMPLATE_NAME = 'hod_owner_morning_sales';
const PREVIOUS_TEMPLATE_NAME = 'hod_owner_morning_sales_v2';
const LEGACY_TEMPLATE_NAMES = Object.freeze([
  LEGACY_TEMPLATE_NAME, PREVIOUS_TEMPLATE_NAME,
]);
const OWNER_TEMPLATE_LANGUAGE = 'en';
const TEMPLATE_PARAMETER_COUNT = 16;
const TEMPLATE_BODY = [
  '*HOD MORNING SALES REPORT*',
  '{{1}}',
  'Event: {{2}}',
  '',
  '*SALES*',
  'Gross sales: *{{3}}*',
  'Net sales: *{{4}}*',
  'Total Sales: (NET + ENTRY FEE + NOT REDEEMED)',
  '*{{5}}*',
  '',
  '*DISCOUNTS*',
  'Total discount given: *{{6}}*',
  'Swiggy: *{{7}}*',
  'Zomato: *{{8}}*',
  'EazyDiner: *{{9}}*',
  '',
  '*DOOR COLLECTIONS & GUESTS*',
  'Door covers: *{{10}}*',
  'Entry only: *{{11}}*',
  'REDEEMED: *{{12}}*',
  'NOT REDEEMED: *{{13}}*',
  'TOTAL GUEST COUNT: *{{14}}*',
  '',
  '*REPORT STATUS: {{15}}*',
  'Figures captured at *{{16}}*',
  'Not a final closing report.',
].join('\n');
const OWNER_TEMPLATE_BODY = TEMPLATE_BODY;
const OWNER_TEMPLATE_SAMPLE_PARAMS = Object.freeze([
  '15 September 2026 · Tuesday', 'Example Night',
  'Rs 11,000.00', 'Rs 10,000.00', 'Rs 11,500.00',
  'Rs 600.00', 'Rs 300.00', 'Rs 200.00', 'Rs 100.00',
  'Rs 2,000.00', 'Rs 1,000.00', 'Rs 1,500.00', 'Rs 500.00',
  '10', 'PROVISIONAL', '16 Sept 2026, 6:55 am IST',
]);
const DEFAULT_SETTINGS = Object.freeze({
  enabled: false, recipients: [], recipient: '', templateName: '', templateLanguage: '',
  recipientConsent: false, templateConfirmed: false,
});
const LABELS = [
  'Date', 'Event name', 'Gross sales', 'Net sales',
  'Total Sales', 'Total discount given', 'Swiggy', 'Zomato',
  'EazyDiner', 'Door covers', 'Entry only', 'Redeemed',
  'Not Redeemed', 'Total guest count', 'Report status', 'Source timestamp',
];
function previousNight(now) {
  return new Date(now + 330 * 60000 - 86400000).toISOString().slice(0, 10);
}
function millis(value) {
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  if (value && typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value === 'number') return value;
  return typeof value === 'string' ? Date.parse(value) : NaN;
}
function istTime(ms) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(ms)) + ' IST';
}
function cleanText(value, max = 180) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

/**
 * The UI permits the usual human-friendly spaces, parentheses and hyphens,
 * but the stored value and all provider requests are canonical E.164.
 * Deliberately do not guess a country code or accept local numbers.
 */
function normalizeRecipient(value) {
  return String(value || '').replace(/[\s()-]/g, '');
}

function storedRecipients(data) {
  const d = data || {};
  if (Array.isArray(d.recipients)) {
    return d.recipients
      .filter(row => row && typeof row === 'object')
      .map(row => ({
        phone: typeof row.phone === 'string' ? normalizeRecipient(row.phone) : '',
        consent: row.consent === true,
      }));
  }
  // Legacy singleton documents are intentionally projected, not rewritten,
  // until a Boss saves from the multi-recipient UI.
  if (Object.prototype.hasOwnProperty.call(d, 'recipient')
    || Object.prototype.hasOwnProperty.call(d, 'recipientConsent')) {
    return [{
      phone: typeof d.recipient === 'string' ? normalizeRecipient(d.recipient) : '',
      consent: d.recipientConsent === true,
    }];
  }
  return [];
}

function settingsView(data) {
  const d = data || {};
  const recipients = storedRecipients(d);
  const first = recipients[0] || { phone: '', consent: false };
  return {
    enabled: d.enabled === true,
    recipients,
    // These aliases are read-only compatibility fields for an older POS
    // bundle. New clients use recipients and schemaVersion on the response.
    recipient: first.phone,
    recipientConsent: first.consent,
    templateName: typeof d.templateName === 'string' ? d.templateName : '',
    templateLanguage: typeof d.templateLanguage === 'string' ? d.templateLanguage : '',
    templateConfirmed: d.templateConfirmed === true,
  };
}

function inputRecipients(input) {
  if (Array.isArray(input && input.recipients)) {
    return input.recipients.map(row => ({
      phone: normalizeRecipient(row && row.phone),
      consent: !!(row && row.consent === true),
    }));
  }
  if (input && typeof input.recipient === 'string') {
    return [{
      phone: normalizeRecipient(input.recipient),
      consent: input.recipientConsent === true,
    }];
  }
  return [];
}

function validateSettings(input) {
  if (!input || typeof input.enabled !== 'boolean') throw new Error('invalid_settings');
  const out = settingsView(input);
  const recipients = inputRecipients(input);
  if (recipients.length > 20) throw new Error('too_many_recipients');
  const seen = new Set();
  for (const recipient of recipients) {
    if (recipient.phone && !/^\+[1-9]\d{7,14}$/.test(recipient.phone)) {
      throw new Error('invalid_recipient');
    }
    if (!recipient.phone) {
      if (out.enabled) throw new Error('invalid_recipient');
      continue;
    }
    if (seen.has(recipient.phone)) throw new Error('duplicate_recipient');
    seen.add(recipient.phone);
  }
  out.recipients = recipients;
  out.recipient = recipients[0] ? recipients[0].phone : '';
  out.recipientConsent = recipients[0] ? recipients[0].consent : false;
  if (out.templateName && !/^[a-z][a-z0-9_]{0,127}$/.test(out.templateName)) throw new Error('invalid_template');
  if (out.templateLanguage && !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(out.templateLanguage)) throw new Error('invalid_language');
  // The old approved bodies have incompatible parameter orders/counts. Keep
  // them editable while disabled for migration, but never permit an enabled
  // save to leave either old sender active.
  if (out.enabled && LEGACY_TEMPLATE_NAMES.includes(out.templateName)) {
    throw new Error('template_update_required');
  }
  if (out.enabled && (!recipients.length || !recipients.some(row => row.consent)
    || !out.templateName || !out.templateLanguage || !out.templateConfirmed)) {
    throw new Error('setup_incomplete');
  }
  return out;
}
function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
function requiredNumbers(obj, keys) {
  return !!obj && keys.every(key => finite(obj[key]));
}
function platformDiscount(venue, platform) {
  const a = venue && venue.aggByPlatform && venue.aggByPlatform[platform];
  if (!requiredNumbers(a, ['gross', 'net'])) return NaN;
  if (a.disc !== undefined && (!finite(a.disc) || a.disc < 0)) return NaN;
  // Same explicitly supported legacy fallback as the Boss platform section.
  return a.disc || Math.max(0, a.gross - a.net);
}
function formatMoney(value) {
  return 'Rs ' + value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function formatTemplate(body, params) {
  return body.replace(/\{\{(\d+)\}\}/g, (_match, number) => params[Number(number) - 1]);
}
function renderTemplate(params) {
  if (!Array.isArray(params) || params.length !== TEMPLATE_PARAMETER_COUNT
    || params.some(value => typeof value !== 'string')) {
    throw new Error('invalid_report');
  }
  return formatTemplate(TEMPLATE_BODY, params);
}
function buildReport({ night, venue, gst, eventNames, now }) {
  const date = new Date(night + 'T12:00:00+05:30');
  const dateDay = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'long',
  }).format(date) + ' · ' + new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', weekday: 'long',
  }).format(date);
  const names = Array.isArray(eventNames) ? eventNames.map(x => cleanText(x, 100)).filter(Boolean) : [];
  const eventName = names.length ? cleanText([...new Set(names)].join(' / '), 500) : 'No published event found';
  const venueAt = millis(venue && (venue._computedAt || venue._at));
  const gstAt = millis(gst && (gst._at || gst._computedAt));
  const at = Math.min(venueAt, gstAt);
  const nightStart = Date.parse(night + 'T12:00:00+05:30');
  const discounts = ['swiggy', 'zomato', 'eazydiner'].map(key => platformDiscount(venue, key));
  const totalDiscount = discounts.every(finite)
    ? discounts.reduce((sum, value) => sum + value, 0)
    : NaN;
  // v17 only corrects tobacco classification; the allowlisted morning
  // aggregates have the same contract as v16 during staggered deployments.
  let ready = !!venue && !!gst && [16, VENUE_SCHEMA].includes(venue._schema) && gst._schema === GST_SCHEMA
    && Number.isFinite(at) && venueAt <= now + 60000 && gstAt <= now + 60000
    && at >= nightStart && now - at <= 86400000
    && requiredNumbers(venue, [
      'entryCollected', 'redeemed', 'notRedeemed', 'coverChargesAtDoor', 'guests',
    ])
    && Number.isInteger(venue.guests) && venue.guests >= 0
    && requiredNumbers(gst, ['invoiceCount']) && Number.isInteger(gst.invoiceCount) && gst.invoiceCount >= 0
    && discounts.every(finite) && finite(totalDiscount);
  let net, gross, fallback = false;
  if (ready && gst.invoiceCount > 0) {
    ready = requiredNumbers(gst, ['subtotal', 'discount', 'total']);
    if (ready) { net = gst.subtotal - gst.discount; gross = gst.total; }
  } else if (ready) {
    ready = requiredNumbers(venue, ['settledNet', 'settledTotal']);
    if (ready) {
      // Matches SalesTab's zero-invoice fallback without independently
      // interpreting any bills, bookings, tender or wallet documents.
      fallback = venue.settledNet > 0 || venue.settledTotal > 0;
      net = fallback ? venue.settledNet : 0;
      gross = fallback ? venue.settledTotal : 0;
    }
  }
  const combined = ready ? net + venue.entryCollected + venue.notRedeemed : NaN;
  if (ready && ![net, gross, combined, venue.redeemed].every(finite)) ready = false;
  const status = !ready ? 'NOT_READY' : now - at > 15 * 60000 ? 'STALE' : 'PROVISIONAL';
  const statusText = !ready
    ? 'REPORT NOT READY — valid same-night sales snapshots are missing. No closing totals supplied.'
    : fallback ? `${status} — Source: settled records (no GST invoices).` : status;
  const sourceTimestamp = ready ? istTime(at) : 'Not available';
  const figures = ready
    ? [
      gross, net, combined, totalDiscount, ...discounts,
      venue.coverChargesAtDoor, venue.entryCollected, venue.redeemed, venue.notRedeemed,
    ].map(formatMoney).concat(String(venue.guests))
    : Array(12).fill('Not available');
  const params = [dateDay, eventName, ...figures, statusText, sourceTimestamp];
  return {
    night, status, generatedAt: new Date(now).toISOString(),
    sourceUpdatedAt: ready ? new Date(at).toISOString() : null,
    params,
    text: renderTemplate(params),
  };
}
function templatePayload(settings, report) {
  if (settings && LEGACY_TEMPLATE_NAMES.includes(settings.templateName)) {
    throw new Error('template_update_required');
  }
  if (!report || report.params.length !== TEMPLATE_PARAMETER_COUNT) throw new Error('invalid_report');
  const recipient = settings && Array.isArray(settings.recipients)
    ? settings.recipients[0] && settings.recipients[0].phone
    : settings && settings.recipient;
  const normalized = normalizeRecipient(recipient);
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) throw new Error('invalid_recipient');
  return {
    messaging_product: 'whatsapp', to: normalized.slice(1), type: 'template',
    template: {
      name: settings.templateName, language: { code: settings.templateLanguage },
      components: [{ type: 'body', parameters: report.params.map(text => ({ type: 'text', text })) }],
    },
  };
}
module.exports = {
  VENUE_SCHEMA, GST_SCHEMA, SETTINGS_SCHEMA, OWNER_TEMPLATE_NAME,
  LEGACY_TEMPLATE_NAME, PREVIOUS_TEMPLATE_NAME, LEGACY_TEMPLATE_NAMES,
  OWNER_TEMPLATE_LANGUAGE, TEMPLATE_PARAMETER_COUNT, TEMPLATE_BODY,
  OWNER_TEMPLATE_BODY, OWNER_TEMPLATE_SAMPLE_PARAMS, DEFAULT_SETTINGS, LABELS,
  previousNight, normalizeRecipient, storedRecipients, settingsView, validateSettings,
  buildReport, formatTemplate, renderTemplate, templatePayload, platformDiscount, millis,
};